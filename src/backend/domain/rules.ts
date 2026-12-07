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
    if (limit === undefined) {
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
  ];

  for (const u of users) {
    if (!isValidLinuxUsername(u.username)) {
      throw new Error(`Invalid Linux username in batch: ${u.username}`);
    }
    if (!isValidTunnelPassword(u.password)) {
      throw new Error(`Invalid tunnel password in batch for ${u.username}`);
    }

    const user = u.username;
    const maxConn = Math.max(1, Math.min(100, Math.floor(u.maxConnections || 2)));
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
      `if [ "$HAS_IPT" -eq 1 ]; then U_UID=$(id -u ${user}); iptables -C NEXUS_QUOTA -m owner --uid-owner "$U_UID" -j RETURN 2>/dev/null || iptables -A NEXUS_QUOTA -m owner --uid-owner "$U_UID" -j RETURN; fi`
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

/**
 * Build standard Base64-encoded SSH URI subscription feed for clients (NetMod / NPV Tunnel / HTTP Custom).
 */
export function buildBase64SubscriptionFeed(
  username: string,
  password: string,
  nodes: Array<{ name: string; ip: string; sshPort: number }>
): string {
  const lines = nodes.map(
    n =>
      `ssh://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${n.ip}:${n.sshPort}#${encodeURIComponent(n.name)}`
  );
  return Buffer.from(lines.join('\n'), 'utf8').toString('base64');
}
