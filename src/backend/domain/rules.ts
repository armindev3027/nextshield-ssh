import { isValidLinuxUsername, isValidTunnelPassword } from '../validators';

export type EffectiveUserStatus = 'active' | 'disabled' | 'expired' | 'quota_exceeded';

export interface UserStatusInput {
  status: string;
  quota_bytes: number;
  used_bytes: number;
  expires_at: string | null;
}

/**
 * Pure deterministic calculation of effective VPN user status.
 */
export function computeEffectiveUserStatus(
  row: UserStatusInput,
  nowMs: number = Date.now()
): EffectiveUserStatus {
  if (row.status === 'disabled') return 'disabled';
  if (row.quota_bytes > 0 && row.used_bytes >= row.quota_bytes) return 'quota_exceeded';
  if (row.expires_at && new Date(row.expires_at).getTime() <= nowMs) return 'expired';
  return 'active';
}

/**
 * Returns true whenever a user account must be locked on Linux nodes
 * (explicitly disabled, expired, or quota_exceeded).
 */
export function shouldUserBeLocked(
  row: UserStatusInput,
  nowMs: number = Date.now()
): boolean {
  return computeEffectiveUserStatus(row, nowMs) !== 'active';
}

/**
 * Reconcile the persisted DB `status` column with actual quota & expiry state.
 * Preserves explicit admin 'disabled' status; otherwise derives 'quota_exceeded',
 * 'expired', or 'active' so DB status never drifts after quota/expiry edits.
 */
export function reconcileStoredUserStatus(
  row: UserStatusInput,
  nowMs: number = Date.now()
): EffectiveUserStatus {
  return computeEffectiveUserStatus(row, nowMs);
}

export interface ClusterSessionItem {
  serverId: number;
  serverName: string;
  username: string;
  pid: number;
  clientIp: string;
  protocol: string;
  startedAt: string;
}

/**
 * Enforce maxConnections globally across the entire cluster (not just per-node).
 * Returns sessions to keep and excess sessions to terminate, preserving earliest PIDs first.
 */
export function evaluateClusterSessionLimits(
  sessions: ClusterSessionItem[],
  maxConnectionsByUser: Map<string, number>
): { kept: ClusterSessionItem[]; excess: ClusterSessionItem[] } {
  const counts = new Map<string, number>();
  const kept: ClusterSessionItem[] = [];
  const excess: ClusterSessionItem[] = [];

  for (const s of sessions) {
    const limit = maxConnectionsByUser.get(s.username);
    if (limit === undefined || limit <= 0) {
      kept.push(s);
      continue;
    }
    const nextCount = (counts.get(s.username) || 0) + 1;
    counts.set(s.username, nextCount);
    if (nextCount > limit) {
      excess.push(s);
    } else {
      kept.push(s);
    }
  }

  return { kept, excess };
}

export interface BatchSyncUserSpec {
  username: string;
  password: string;
  expiresAt: string | null;
  maxConnections: number;
  quotaBytes: number;
  locked: boolean;
}

const UTC_DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Linux `chage -E` only accepts a calendar date (YYYY-MM-DD) and locks the
 * account at the start of that calendar day (interpreted in UTC by prefixing
 * the command with TZ=UTC). The panel stores an exact UTC timestamp, so a
 * floor date cuts access early (e.g. a 15:00Z expiry locks at 00:00Z).
 *
 * We therefore use the smallest UTC calendar date that is NOT before the exact
 * expiry:
 *   - exact midnight UTC -> same date (chage locks at exactly that instant)
 *   - any later time     -> next UTC date (chage never cuts early)
 *
 * Exact-time enforcement is handled by the scheduler/nexus-agent, which lock
 * the account at `expiresAt` itself. Invalid non-null values never become
 * "unlimited" (-1); they throw so the sync fails/queues as unconfirmed instead
 * of silently extending access.
 */
export function formatLinuxAccountExpiry(expiresAt: string | null | undefined): string {
  if (expiresAt === null || expiresAt === undefined || String(expiresAt).trim() === '') return '-1';
  const ms = Date.parse(String(expiresAt));
  if (!Number.isFinite(ms)) {
    throw new Error('Invalid expiry timestamp');
  }
  const flooredDay = Math.floor(ms / UTC_DAY_MS) * UTC_DAY_MS;
  const ceilingMs = ms === flooredDay ? ms : flooredDay + UTC_DAY_MS;
  return new Date(ceilingMs).toISOString().slice(0, 10);
}

/**
 * Determine the exact UTC instant at which chage's daily ceiling date starts.
 * Useful for tests and diagnostics; returns null for unlimited/invalid values.
 */
export function linuxExpiryDateStartMs(expiresAt: string | null | undefined): number | null {
  const flag = formatLinuxAccountExpiry(expiresAt);
  if (flag === '-1') return null;
  return Date.parse(flag + 'T00:00:00.000Z');
}

/**
 * Build a single atomic, injection-safe bash script that provisions or updates N users
 * in one SSH round-trip using a batched chpasswd payload and per-user metadata files.
 */
export function buildBatchUserSyncScript(users: BatchSyncUserSpec[]): string {
  if (users.length === 0) return 'true';

  const chpasswdLines: string[] = [];
  const createSteps: string[] = [];
  const applySteps: string[] = [];
  const steps: string[] = [
    'set -e',
    'getent group nexus-vpn >/dev/null || groupadd nexus-vpn',
    'mkdir -p /etc/nexus-panel/limits',
    'HAS_IPT=0; if command -v iptables >/dev/null 2>&1; then HAS_IPT=1; iptables -N NEXUS_QUOTA 2>/dev/null || true; iptables -C OUTPUT -j NEXUS_QUOTA 2>/dev/null || iptables -I OUTPUT 1 -j NEXUS_QUOTA; fi',
    'if command -v ip6tables >/dev/null 2>&1; then ip6tables -N NEXUS_QUOTA 2>/dev/null || true; ip6tables -C OUTPUT -j NEXUS_QUOTA 2>/dev/null || ip6tables -I OUTPUT 1 -j NEXUS_QUOTA 2>/dev/null || true; fi',
  ];

  for (const u of users) {
    if (!isValidLinuxUsername(u.username)) {
      throw new Error(`Invalid Linux username in batch: ${u.username}`);
    }
    if (!isValidTunnelPassword(u.password)) {
      throw new Error(`Invalid tunnel password in batch for ${u.username}`);
    }

    const user = u.username;
    const maxConn = Number.isFinite(u.maxConnections)
      ? Math.max(0, Math.min(100, Math.floor(u.maxConnections)))
      : 2;
    const quotaBytes = Math.max(0, Math.floor(u.quotaBytes || 0));
    const expireFlag = formatLinuxAccountExpiry(u.expiresAt);

    chpasswdLines.push(`${user}:${u.password}`);
    createSteps.push(
      `if ! id -u ${user} >/dev/null 2>&1; then useradd -M -s /usr/sbin/nologin -g nexus-vpn ${user}; else usermod -s /usr/sbin/nologin -g nexus-vpn ${user}; fi`
    );

    const metaB64 = Buffer.from(
      JSON.stringify({
        username: user,
        maxConnections: maxConn,
        quotaBytes,
        expiresAt: u.expiresAt,
        locked: u.locked,
      }),
      'utf8'
    ).toString('base64');

    applySteps.push(
      // chage interprets calendar dates in the invoking timezone. Pin UTC so the
      // ceiling date computed by formatLinuxAccountExpiry matches exact UTC expiry.
      `TZ=UTC chage -E ${expireFlag} ${user}`,
      u.locked
        ? `usermod -L ${user} && (pkill -9 -u ${user} || true)`
        : `usermod -U ${user} || true`,
      `printf '%s' '${metaB64}' | base64 -d > /etc/nexus-panel/limits/${user}.json`,
      `U_UID=$(id -u ${user})`,
      `if [ "$HAS_IPT" -eq 1 ]; then iptables -C NEXUS_QUOTA -m owner --uid-owner "$U_UID" -j RETURN 2>/dev/null || iptables -A NEXUS_QUOTA -m owner --uid-owner "$U_UID" -j RETURN; fi`,
      `if command -v ip6tables >/dev/null 2>&1; then ip6tables -C NEXUS_QUOTA -m owner --uid-owner "$U_UID" -j RETURN 2>/dev/null || ip6tables -A NEXUS_QUOTA -m owner --uid-owner "$U_UID" -j RETURN 2>/dev/null || true; fi`
    );
  }

  const chpasswdB64 = Buffer.from(`${chpasswdLines.join('\n')}\n`, 'utf8').toString('base64');
  // Apply password hashes before lock/expiry/metadata steps: chpasswd replaces the
  // shadow hash, so a lock applied earlier would otherwise be silently undone.
  steps.push(...createSteps);
  steps.push(`printf '%s' '${chpasswdB64}' | base64 -d | chpasswd`);
  steps.push(...applySteps);

  return steps.join(' && ');
}

/**
 * Compute added and removed server IDs when a node pool membership changes.
 */
export function computeGroupServerDiff(
  previousServerIds: number[],
  nextServerIds: number[]
): { added: number[]; removed: number[] } {
  const prevSet = new Set(previousServerIds);
  const nextSet = new Set(nextServerIds);
  const added = nextServerIds.filter(id => !prevSet.has(id));
  const removed = previousServerIds.filter(id => !nextSet.has(id));
  return { added, removed };
}

export interface NetByteSample {
  rxBytes: number;
  txBytes: number;
  timestampMs: number;
}

/**
 * Compute real ingress/egress network throughput in Mbps from two cumulative /proc/net/dev byte counters.
 */
export function computeNetworkMbps(
  previous: NetByteSample | undefined,
  current: NetByteSample
): { networkInMbps: number; networkOutMbps: number } {
  if (!previous) return { networkInMbps: 0, networkOutMbps: 0 };
  const elapsedSec = (current.timestampMs - previous.timestampMs) / 1000;
  if (elapsedSec <= 0.1) return { networkInMbps: 0, networkOutMbps: 0 };

  const rxDelta = Math.max(0, current.rxBytes - previous.rxBytes);
  const txDelta = Math.max(0, current.txBytes - previous.txBytes);

  const inMbps = Number(((rxDelta * 8) / (elapsedSec * 1_000_000)).toFixed(2));
  const outMbps = Number(((txDelta * 8) / (elapsedSec * 1_000_000)).toFixed(2));
  return { networkInMbps: inMbps, networkOutMbps: outMbps };
}

export function formatUriHost(ip: string): string {
  const trimmed = ip.trim();
  if (trimmed.includes(':') && !(trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    return `[${trimmed}]`;
  }
  return trimmed;
}

/**
 * Build a single RFC-compliant ssh:// URI (bracketing IPv6 hosts).
 * Returns null if credentials or host are missing/empty.
 */
export function buildSshUri(
  username: string,
  password: string,
  ip: string,
  sshPort: number,
  name: string
): string | null {
  const cleanUser = username.trim();
  const cleanHost = ip.trim();
  if (!cleanUser || !password || !cleanHost) return null;
  return `ssh://${encodeURIComponent(cleanUser)}:${encodeURIComponent(password)}@${formatUriHost(cleanHost)}:${sshPort}#${encodeURIComponent(name)}`;
}

/**
 * Build standard Base64-encoded SSH URI subscription feed for clients (NetMod / NPV Tunnel / HTTP Custom).
 */
export function buildBase64SubscriptionFeed(
  username: string,
  password: string,
  nodes: Array<{ name: string; ip: string; sshPort: number }>
): string {
  const lines = nodes
    .map(n => buildSshUri(username, password, n.ip, n.sshPort, n.name))
    .filter((uri): uri is string => uri !== null);
  return Buffer.from(lines.join('\n'), 'utf8').toString('base64');
}

export interface ParsedDropbearSession {
  pid: number;
  username: string;
  clientIp: string;
  protocol: 'dropbear';
}

const DROPBEAR_AUTH_LINE_RE =
  /dropbear\[(\d+)\]:\s*(?:password|pubkey)\s+auth succeeded for '([^']+)' from (\[?[0-9a-fA-F:.]+\]?):(\d+)/i;

export const DROPBEAR_PRIMARY_FALLBACK_MARKER = '===NEXUS_DROPBEAR_NEEDS_AUTH_LOG===';
export const DROPBEAR_ROOT_WORKER_MARKER = '===NEXUS_DROPBEAR_ROOT_WORKER===';

export interface PrimaryProbeSession {
  pid: number;
  username: string;
  clientIp: string;
  protocol: 'openssh' | 'dropbear';
}

export interface PrimaryProbeResult {
  sessions: PrimaryProbeSession[];
  needsDropbearFallback: boolean;
  rootDropbearWorkers: number;
  invalidLines: number;
  warnings: string[];
}

/**
 * Parse the primary process+socket probe emitted by NodeExecutor. A missing
 * peer address is kept empty (never fabricated as "Connected"), and any
 * Dropbear worker without socket data requests the auth-log fallback path.
 * Root-owned Dropbear workers are NEVER emitted as user sessions; they are
 * counted as evidence that UID-based attribution/session mapping is unreliable.
 */
export function parsePrimarySessionProbe(output: string): PrimaryProbeResult {
  const sessions: PrimaryProbeSession[] = [];
  const seenPids = new Set<number>();
  const warnings: string[] = [];
  let needsDropbearFallback = false;
  let rootDropbearWorkers = 0;
  let invalidLines = 0;

  for (const line of String(output || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed === DROPBEAR_PRIMARY_FALLBACK_MARKER) {
      needsDropbearFallback = true;
      continue;
    }
    if (trimmed === DROPBEAR_ROOT_WORKER_MARKER) {
      rootDropbearWorkers += 1;
      needsDropbearFallback = true;
      continue;
    }
    const fields = trimmed.split('|');
    if (fields.length !== 4) {
      invalidLines += 1;
      continue;
    }
    const [pidStr, username, rawIp, rawProtocol] = fields;
    const pid = Number(pidStr);
    if (!Number.isInteger(pid) || pid <= 1 || (rawProtocol !== 'openssh' && rawProtocol !== 'dropbear')) {
      invalidLines += 1;
      continue;
    }
    const protocol: 'openssh' | 'dropbear' = rawProtocol;
    if (!username) {
      if (protocol === 'dropbear') needsDropbearFallback = true;
      invalidLines += 1;
      continue;
    }
    if (!isValidLinuxUsername(username)) {
      invalidLines += 1;
      continue;
    }
    let clientIp = String(rawIp || '').trim();
    if (clientIp.startsWith('[') && clientIp.endsWith(']')) clientIp = clientIp.slice(1, -1);
    if (clientIp === 'Connected') clientIp = '';
    if (protocol === 'dropbear' && !clientIp) needsDropbearFallback = true;
    if (seenPids.has(pid)) continue;
    seenPids.add(pid);
    sessions.push({ pid, username, clientIp, protocol });
  }

  if (invalidLines > 0) warnings.push('invalid_probe_output');
  return { sessions, needsDropbearFallback, rootDropbearWorkers, invalidLines, warnings };
}

/**
 * Correlate live Dropbear worker PIDs (`ppid > 1`, `comm === 'dropbear'`) with
 * recent Dropbear authentication logs to resolve real tunnel username and client IP.
 * The fallback command includes the live process UID and a passwd user:uid map;
 * a worker that is root-owned or whose UID does not match the authenticated
 * username is never attributed to the user account.
 */
export function parseDropbearFallback(
  psOutput: string,
  authLogOutput: string,
  passwdOutput = ''
): {
  sessions: ParsedDropbearSession[];
  rootWorkers: number;
  uidMismatchWorkers: number;
  unmappedWorkers: number;
  observedWorkers: number;
  authenticatedWorkers: number;
} {
  const uidByUser = new Map<string, number>();
  for (const line of String(passwdOutput || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [user, uidStr] = trimmed.split(':');
    const uid = Number(uidStr);
    if (user && Number.isInteger(uid) && uid >= 0) uidByUser.set(user, uid);
  }

  const liveWorkers = new Map<number, { uid: number | null }>();
  for (const line of psOutput.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length < 3) continue;
    const pid = Number(parts[0]);
    const ppid = Number(parts[1]);
    if (!Number.isInteger(pid) || pid <= 1) continue;
    if (!Number.isInteger(ppid) || ppid <= 1) continue;
    // Supported formats: "pid ppid comm" (legacy) and "pid ppid uid comm".
    const hasUid = parts.length >= 4 && /^\d+$/.test(parts[2]);
    const comm = hasUid ? parts[3] : parts[2];
    const uid = hasUid ? Number(parts[2]) : null;
    if (comm !== 'dropbear') continue;
    if (!liveWorkers.has(pid)) liveWorkers.set(pid, { uid });
  }

  if (liveWorkers.size === 0) {
    return {
      sessions: [],
      rootWorkers: 0,
      uidMismatchWorkers: 0,
      unmappedWorkers: 0,
      observedWorkers: 0,
      authenticatedWorkers: 0,
    };
  }

  const authByPid = new Map<number, { username: string; clientIp: string }>();
  for (const line of authLogOutput.split(/\r?\n/)) {
    const match = DROPBEAR_AUTH_LINE_RE.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    if (!Number.isInteger(pid) || pid <= 1) continue;
    const username = match[2].trim();
    let clientIp = match[3].trim();
    if (clientIp.startsWith('[') && clientIp.endsWith(']')) {
      clientIp = clientIp.slice(1, -1);
    }
    authByPid.set(pid, { username, clientIp });
  }

  const sessions: ParsedDropbearSession[] = [];
  let rootWorkers = 0;
  let uidMismatchWorkers = 0;
  let unmappedWorkers = 0;
  let authenticatedWorkers = 0;
  for (const [pid, info] of liveWorkers) {
    const auth = authByPid.get(pid);
    if (!auth) {
      // Pre-auth workers are normally root-owned and have no auth log yet.
      if (info.uid === 0) continue;
      unmappedWorkers += 1;
      continue;
    }
    if (auth.username === 'root' || !isValidLinuxUsername(auth.username)) continue;
    authenticatedWorkers += 1;
    if (info.uid === 0) {
      rootWorkers += 1;
      continue;
    }
    if (info.uid !== null) {
      const expectedUid = uidByUser.get(auth.username);
      if (expectedUid === undefined || info.uid !== expectedUid) {
        if (!uidByUser.size) {
          // No passwd map supplied; still refuse root but flag unknown mismatch risk.
          uidMismatchWorkers += 1;
          continue;
        }
        uidMismatchWorkers += 1;
        continue;
      }
    }
    sessions.push({
      pid,
      username: auth.username,
      clientIp: auth.clientIp,
      protocol: 'dropbear',
    });
  }
  return {
    sessions,
    rootWorkers,
    uidMismatchWorkers,
    unmappedWorkers,
    observedWorkers: liveWorkers.size,
    authenticatedWorkers,
  };
}

/** Backward-compatible array-only helper. */
export function parseDropbearSessions(
  psOutput: string,
  authLogOutput: string,
  passwdOutput = ''
): ParsedDropbearSession[] {
  return parseDropbearFallback(psOutput, authLogOutput, passwdOutput).sessions;
}

export type DropbearCompatStatus = 'reliable' | 'unreliable' | 'incomplete' | 'unknown';

/** An empty/never-probed compatibility value is unknown, never confirmed reliable. */
export function normalizeDropbearCompatStatus(raw: unknown): DropbearCompatStatus {
  const value = String(raw ?? '').trim().toLowerCase();
  if (value === 'reliable' || value === 'unreliable' || value === 'incomplete') return value;
  return 'unknown';
}

export interface LimitedAccountLike {
  quota_bytes?: number | null;
  max_connections?: number | null;
  expiry_mode?: string | null;
}

/**
 * A restricted account whose quota/expiry/connection limits depend on reliable
 * account-level attribution and stop verification. Only fully unlimited
 * accounts (quota=0, max_connections=0, expiry_mode=unlimited) are not limited.
 */
export function isLimitedVpnAccount(account: LimitedAccountLike): boolean {
  const quota = Number(account?.quota_bytes || 0);
  if (Number.isFinite(quota) && quota > 0) return true;
  const expiryMode = String(account?.expiry_mode ?? 'fixed').trim().toLowerCase();
  if (expiryMode !== 'unlimited') return true;
  const maxConn =
    account?.max_connections === null || account?.max_connections === undefined
      ? 2
      : Number(account.max_connections);
  return !Number.isFinite(maxConn) || maxConn > 0;
}

/**
 * User-facing recommendation decision for Dropbear.
 * - Only `reliable` is treated as confirmed compatibility.
 * - For limited accounts, unknown/incomplete/unreliable are not offered.
 * - For fully unlimited accounts, explicit unreliable/incomplete remain hidden;
 *   unknown preserves the prior behavior while still being reported as unknown.
 */
export function isDropbearOfferedForAccount(
  account: LimitedAccountLike,
  compatStatus: unknown
): boolean {
  const status = normalizeDropbearCompatStatus(compatStatus);
  if (status === 'reliable') return true;
  if (status === 'unknown') return !isLimitedVpnAccount(account);
  return false;
}

export interface DropbearCapabilityEvidence {
  rootWorkers?: number;
  uidMismatchWorkers?: number;
  unmappedWorkers?: number;
  authLogUnavailable?: boolean;
}

export interface DropbearCompatibilityDecision {
  status: 'reliable' | 'unreliable' | 'incomplete';
  trafficAttribution: 'reliable' | 'unreliable' | 'unknown';
  sessionMapping: 'reliable' | 'unreliable' | 'unknown';
  recommended: boolean;
  reasonCode: string;
}

/**
 * Documented, testable Dropbear compatibility decision.
 *
 * Account-level quota accounting relies on the tunnel process running with the
 * VPN user's own UID (`meta skuid` / `iptables owner`), and session visibility
 * relies on mapping the same UID to the authenticated account. When a Dropbear
 * configuration leaves authenticated forwarding workers running as root, all
 * traffic is owned by UID 0 and cannot be attributed to any VPN user safely;
 * mapping those workers back to users via auth logs would also attribute a
 * root system process to a user and must not be done. In that case Dropbear is
 * reported as unreliable, not recommended by default, and no service/admin
 * setting is changed automatically.
 */
export function evaluateDropbearCompatibility(
  evidence: DropbearCapabilityEvidence
): DropbearCompatibilityDecision {
  const rootWorkers = Math.max(0, Number(evidence.rootWorkers || 0));
  const uidMismatch = Math.max(0, Number(evidence.uidMismatchWorkers || 0));
  const unmapped = Math.max(0, Number(evidence.unmappedWorkers || 0));
  if (rootWorkers > 0) {
    return {
      status: 'unreliable',
      trafficAttribution: 'unreliable',
      sessionMapping: 'unreliable',
      recommended: false,
      reasonCode: 'dropbear_worker_runs_as_root',
    };
  }
  if (uidMismatch > 0) {
    return {
      status: 'unreliable',
      trafficAttribution: 'unknown',
      sessionMapping: 'unreliable',
      recommended: false,
      reasonCode: 'dropbear_uid_mismatch',
    };
  }
  if (unmapped > 0 || evidence.authLogUnavailable) {
    return {
      status: 'incomplete',
      trafficAttribution: 'unknown',
      sessionMapping: 'unknown',
      recommended: false,
      reasonCode: unmapped > 0 ? 'dropbear_session_mapping_unmapped' : 'dropbear_auth_log_unavailable',
    };
  }
  return {
    status: 'reliable',
    trafficAttribution: 'reliable',
    sessionMapping: 'reliable',
    recommended: true,
    reasonCode: 'dropbear_uid_attribution_ok',
  };
}
