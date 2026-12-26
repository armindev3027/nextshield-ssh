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

/**
 * Build a single atomic, injection-safe bash script that provisions or updates N users
 * in one SSH round-trip using a batched chpasswd payload and per-user metadata files.
 */
export function buildBatchUserSyncScript(users: BatchSyncUserSpec[]): string {
  if (users.length === 0) return 'true';

  const chpasswdLines: string[] = [];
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

    let expireFlag = '-1';
    if (u.expiresAt) {
      const d = new Date(u.expiresAt);
      if (!Number.isNaN(d.getTime())) {
        expireFlag = d.toISOString().slice(0, 10);
      }
    }

    chpasswdLines.push(`${user}:${u.password}`);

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

    steps.push(
      `if ! id -u ${user} >/dev/null 2>&1; then useradd -M -s /usr/sbin/nologin -G nexus-vpn ${user}; else usermod -s /usr/sbin/nologin -aG nexus-vpn ${user}; fi`,
      `chage -E ${expireFlag} ${user}`,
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
  steps.push(`printf '%s' '${chpasswdB64}' | base64 -d | chpasswd`);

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

/**
 * Correlate live Dropbear worker PIDs (`ppid > 1`, `comm === 'dropbear'`) with
 * recent Dropbear authentication logs to resolve real tunnel username and client IP.
 */
export function parseDropbearSessions(
  psOutput: string,
  authLogOutput: string
): ParsedDropbearSession[] {
  const livePids: number[] = [];
  const seenLivePids = new Set<number>();

  for (const line of psOutput.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length < 3) continue;
    const pid = Number(parts[0]);
    const ppid = Number(parts[1]);
    const comm = parts[2];
    if (!Number.isInteger(pid) || pid <= 1) continue;
    if (!Number.isInteger(ppid) || ppid <= 1) continue;
    if (comm !== 'dropbear') continue;
    if (!seenLivePids.has(pid)) {
      seenLivePids.add(pid);
      livePids.push(pid);
    }
  }

  if (livePids.length === 0) return [];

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
  for (const pid of livePids) {
    const auth = authByPid.get(pid);
    if (!auth) continue;
    if (auth.username === 'root' || !isValidLinuxUsername(auth.username)) continue;
    sessions.push({
      pid,
      username: auth.username,
      clientIp: auth.clientIp,
      protocol: 'dropbear',
    });
  }
  return sessions;
}
