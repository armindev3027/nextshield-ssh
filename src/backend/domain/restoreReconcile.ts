import { shouldUserBeLocked } from './rules';
import { safeParseNumberArray } from '../validators';

export interface ReconcileServer {
  id: number;
  name: string;
  ip: string;
  mode: string;
  ssh_port: number;
  host_fingerprint?: string | null;
}

export interface ReconcileGroup {
  id: number;
  server_ids: string | number[];
}

export interface ReconcileUser {
  id: number;
  username: string;
  group_id: number | null;
  status: string;
  quota_bytes: number;
  used_bytes: number;
  expires_at: string | null;
  expiry_mode: string;
  expiry_days: number;
  first_connected_at: string | null;
  max_connections: number;
  encrypted_tunnel_password: string;
}

export interface ReconcileQueueJob {
  id?: number;
  server_id: number;
  action: string;
  username: string;
  attempts: number;
  last_error: string;
  next_retry_at: string;
  created_at: string;
}

export interface ReconcileDecision {
  restoredServerId: number;
  restoredServerName: string;
  restoredServerKey: string;
  username: string;
  action: 'sync_user' | 'lock_user';
  reason: string;
}

export interface PreservedQueueJob {
  restoredServerId: number;
  action: string;
  username: string;
  attempts: number;
  last_error: string;
  next_retry_at: string;
  created_at: string;
}

export interface RestorePlan {
  decisions: ReconcileDecision[];
  preservedJobs: PreservedQueueJob[];
  blockers: string[];
  warnings: string[];
  currentToRestoredServerId: Array<{ currentServerId: number; restoredServerId: number }>;
}

function normalizeEndpointPart(raw: unknown): string {
  return String(raw ?? '').trim().toLowerCase();
}

function endpointKey(server: ReconcileServer): string | null {
  const ip = normalizeEndpointPart(server.ip);
  const port = Number(server.ssh_port);
  const mode = server.mode === 'local' ? 'local' : 'remote';
  if (!ip || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return `${mode}|${ip}|${port}`;
}

function fingerprintKey(server: ReconcileServer): string | null {
  const fp = String(server.host_fingerprint ?? '').trim();
  if (!fp) return null;
  return fp;
}

function groupBy<T>(items: T[], keyOf: (item: T) => string | null): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    if (!key) continue;
    const list = map.get(key);
    if (list) list.push(item);
    else map.set(key, [item]);
  }
  return map;
}

function parseGroupServerIds(group: ReconcileGroup | undefined): number[] {
  if (!group) return [];
  return Array.from(new Set(safeParseNumberArray(group.server_ids)));
}

function isAccountLocked(user: ReconcileUser, nowMs: number): boolean {
  return (
    user.status !== 'active' ||
    shouldUserBeLocked(
      {
        status: user.status,
        quota_bytes: Number(user.quota_bytes || 0),
        used_bytes: Number(user.used_bytes || 0),
        expires_at: user.expires_at || null,
      },
      nowMs
    )
  );
}

function desiredNodeStateKey(user: ReconcileUser, nowMs: number): string {
  const locked = isAccountLocked(user, nowMs);
  return JSON.stringify([
    user.status,
    user.expiry_mode,
    user.expires_at || null,
    Number(user.max_connections ?? 2),
    Number(user.quota_bytes || 0),
    locked,
    String(user.encrypted_tunnel_password || ''),
  ]);
}

export function buildRestoreReconcilePlan(input: {
  nowMs?: number;
  currentServers: ReconcileServer[];
  currentGroups: ReconcileGroup[];
  currentUsers: ReconcileUser[];
  currentQueue: ReconcileQueueJob[];
  restoredServers: ReconcileServer[];
  restoredGroups: ReconcileGroup[];
  restoredUsers: ReconcileUser[];
}): RestorePlan {
  const nowMs = input.nowMs ?? Date.now();
  const warnings: string[] = [];
  const blockers: string[] = [];

  const currentServersById = new Map<number, ReconcileServer>();
  const restoredServersById = new Map<number, ReconcileServer>();
  for (const s of input.currentServers) currentServersById.set(Number(s.id), s);
  for (const s of input.restoredServers) restoredServersById.set(Number(s.id), s);

  const currentToRestored = new Map<number, number>();
  const restoredToCurrent = new Map<number, number>();
  const ambiguousCurrent = new Set<number>();
  const ambiguousRestored = new Set<number>();

  const matchServers = (cur: ReconcileServer, rst: ReconcileServer): void => {
    if (currentToRestored.has(cur.id) || restoredToCurrent.has(rst.id)) return;
    currentToRestored.set(cur.id, rst.id);
    restoredToCurrent.set(rst.id, cur.id);
  };

  for (const s of input.currentServers) {
    if (!endpointKey(s)) {
      ambiguousCurrent.add(Number(s.id));
      warnings.push(`Node '${s.name || '#' + s.id}' has an unknown identity (missing/invalid endpoint).`);
    }
  }
  for (const s of input.restoredServers) {
    if (!endpointKey(s)) {
      ambiguousRestored.add(Number(s.id));
      warnings.push(`Restored node '${s.name || '#' + s.id}' has an unknown identity (missing/invalid endpoint).`);
    }
  }

  const curByEndpoint = groupBy(
    input.currentServers.filter(s => endpointKey(s) && !ambiguousCurrent.has(Number(s.id))),
    endpointKey
  );
  const restByEndpoint = groupBy(
    input.restoredServers.filter(s => endpointKey(s) && !ambiguousRestored.has(Number(s.id))),
    endpointKey
  );

  for (const [key, curList] of curByEndpoint.entries()) {
    const restList = restByEndpoint.get(key);
    if (!restList) continue;

    if (curList.length === 1 && restList.length === 1) {
      const cur = curList[0];
      const rst = restList[0];
      const curFp = fingerprintKey(cur);
      const restFp = fingerprintKey(rst);
      if (curFp && restFp && curFp !== restFp) {
        warnings.push(
          `Node '${cur.name}' and restored node '${rst.name}' share the same endpoint but have different SSH host fingerprints; treating them as different nodes.`
        );
        continue;
      }
      matchServers(cur, rst);
      continue;
    }

    // Duplicate endpoints: only match entries whose pinned SSH fingerprint is unique.
    const curByFp = groupBy(curList.filter(s => fingerprintKey(s)), fingerprintKey);
    const restByFp = groupBy(restList.filter(s => fingerprintKey(s)), fingerprintKey);
    for (const [fp, fpCurList] of curByFp.entries()) {
      const fpRestList = restByFp.get(fp);
      if (fpCurList.length === 1 && fpRestList?.length === 1) {
        matchServers(fpCurList[0], fpRestList[0]);
      }
    }

    // Next safe tie-breaker for duplicate endpoints (e.g. two local entries):
    // a unique sanitized node name on each side.
    const nameKey = (s: ReconcileServer) => String(s.name || '').trim().toLowerCase() || null;
    const curByName = groupBy(
      curList.filter(s => !currentToRestored.has(s.id)),
      nameKey
    );
    const restByName = groupBy(
      restList.filter(s => !restoredToCurrent.has(s.id)),
      nameKey
    );
    for (const [name, nameCurList] of curByName.entries()) {
      const nameRestList = restByName.get(name);
      if (nameCurList.length === 1 && nameRestList?.length === 1) {
        matchServers(nameCurList[0], nameRestList[0]);
      }
    }
  }

  // Fallback: match remaining unique host fingerprints (e.g. node IP changed in backup).
  const unmatchedCurrentWithFp = input.currentServers.filter(
    s => !currentToRestored.has(s.id) && !ambiguousCurrent.has(s.id) && fingerprintKey(s)
  );
  const unmatchedRestoredWithFp = input.restoredServers.filter(
    s => !restoredToCurrent.has(s.id) && !ambiguousRestored.has(s.id) && fingerprintKey(s)
  );
  const curByFp = groupBy(unmatchedCurrentWithFp, fingerprintKey);
  const restByFp = groupBy(unmatchedRestoredWithFp, fingerprintKey);
  for (const [fp, curList] of curByFp.entries()) {
    const restList = restByFp.get(fp);
    if (curList.length === 1 && restList?.length === 1) {
      matchServers(curList[0], restList[0]);
    }
  }

  // Any leftover entry from a duplicate endpoint group has an ambiguous identity.
  for (const [key, curList] of curByEndpoint.entries()) {
    const restList = restByEndpoint.get(key) || [];
    if (curList.length > 1 || restList.length > 1) {
      for (const cur of curList) {
        if (!currentToRestored.has(cur.id)) {
          ambiguousCurrent.add(Number(cur.id));
          warnings.push(`Node '${cur.name}' has an ambiguous identity after restore.`);
        }
      }
      for (const rst of restList) {
        if (!restoredToCurrent.has(rst.id)) {
          ambiguousRestored.add(Number(rst.id));
          warnings.push(`Restored node '${rst.name}' has an ambiguous identity.`);
        }
      }
    }
  }

  const currentGroupsById = new Map<number, ReconcileGroup>();
  const restoredGroupsById = new Map<number, ReconcileGroup>();
  for (const g of input.currentGroups) currentGroupsById.set(Number(g.id), g);
  for (const g of input.restoredGroups) restoredGroupsById.set(Number(g.id), g);

  const currentUsersByName = new Map<string, ReconcileUser>();
  const restoredUsersByName = new Map<string, ReconcileUser>();
  for (const u of input.currentUsers) currentUsersByName.set(String(u.username), u);
  for (const u of input.restoredUsers) restoredUsersByName.set(String(u.username), u);

  const allowedCurrentServerIds = (user: ReconcileUser | undefined): Set<number> => {
    if (!user || !user.group_id) return new Set();
    const group = currentGroupsById.get(Number(user.group_id));
    return new Set(parseGroupServerIds(group).filter(id => currentServersById.has(id)));
  };
  const allowedRestoredServerIds = (user: ReconcileUser | undefined): Set<number> => {
    if (!user || !user.group_id) return new Set();
    const group = restoredGroupsById.get(Number(user.group_id));
    return new Set(parseGroupServerIds(group).filter(id => restoredServersById.has(id)));
  };

  const restoredAllowedByUsername = new Map<string, Set<number>>();
  for (const u of input.restoredUsers) {
    restoredAllowedByUsername.set(String(u.username), allowedRestoredServerIds(u));
  }

  const decisions = new Map<string, ReconcileDecision>();
  const addDecision = (decision: ReconcileDecision): void => {
    const key = `${decision.restoredServerId}|${decision.username}`;
    decisions.set(key, decision);
  };

  const allUsernames = new Set<string>([
    ...Array.from(currentUsersByName.keys()),
    ...Array.from(restoredUsersByName.keys()),
  ]);

  for (const username of allUsernames) {
    const curUser = currentUsersByName.get(username);
    const restUser = restoredUsersByName.get(username);
    const curAllowed = allowedCurrentServerIds(curUser);
    const restAllowed = allowedRestoredServerIds(restUser);

    if (restUser) {
      for (const restId of restAllowed) {
        const restSrv = restoredServersById.get(restId);
        if (!restSrv) continue;
        if (ambiguousRestored.has(restId)) {
          warnings.push(`Skipped sync for '${username}' on ambiguous restored node '${restSrv.name}'.`);
          continue;
        }
        const curId = restoredToCurrent.get(restId);
        const sameNodeWasAssigned = curId !== undefined && curAllowed.has(curId);
        let reason = '';
        if (!sameNodeWasAssigned) {
          reason = curUser ? 'assigned_after_restore' : 'new_account_after_restore';
        } else if (desiredNodeStateKey(curUser, nowMs) !== desiredNodeStateKey(restUser, nowMs)) {
          reason = 'account_state_changed';
        }
        if (reason) {
          addDecision({
            restoredServerId: restId,
            restoredServerName: restSrv.name,
            restoredServerKey: endpointKey(restSrv) || '',
            username,
            action: 'sync_user',
            reason,
          });
        }
      }
    }

    for (const curId of curAllowed) {
      const curSrv = currentServersById.get(curId);
      if (!curSrv) continue;
      const mappedRestId = currentToRestored.get(curId);
      if (mappedRestId === undefined) {
        if (ambiguousCurrent.has(curId)) {
          blockers.push(
            `Cannot safely determine node '${curSrv.name}' identity while reconciling managed account '${username}'. Resolve duplicate/unknown node identities before restoring.`
          );
        } else {
          blockers.push(
            `Node '${curSrv.name}' has managed account '${username}' but is not present in this backup. Add the node to the backup (or remove its accounts first) so access can be revoked safely.`
          );
        }
        continue;
      }

      const shouldKeepAccess = Boolean(restUser) && restAllowed.has(mappedRestId);
      if (!shouldKeepAccess) {
        addDecision({
          restoredServerId: mappedRestId,
          restoredServerName: restoredServersById.get(mappedRestId)?.name || curSrv.name,
          restoredServerKey: endpointKey(restoredServersById.get(mappedRestId) || curSrv) || '',
          username,
          action: 'lock_user',
          reason: restUser ? 'removed_from_node_after_restore' : 'account_removed_after_restore',
        });
      }
    }
  }

  // Preserve durable pending jobs across node ID changes. Jobs for nodes removed
  // from the backup or with unknown identity block the restore before any mutation.
  const preservedByKey = new Map<string, PreservedQueueJob>();
  for (const job of input.currentQueue) {
    const curSrv = currentServersById.get(Number(job.server_id));
    if (!curSrv) {
      blockers.push(
        `Pending sync job for '${job.username}' targets a missing/unknown node record (#${job.server_id}). Resolve that queue entry before restoring.`
      );
      continue;
    }
    const mappedRestId = currentToRestored.get(Number(job.server_id));
    if (mappedRestId === undefined) {
      blockers.push(
        `Node '${curSrv.name}' still has pending sync work for '${job.username}' but is not present in this backup. Keep the node in the backup until its queue is drained.`
      );
      continue;
    }
    const restUser = restoredUsersByName.get(String(job.username));
    const restAllowed = restoredAllowedByUsername.get(String(job.username)) || new Set<number>();
    const allowedOnNodeAfterRestore = Boolean(restUser) && restAllowed.has(mappedRestId);
    let action = String(job.action || 'sync_user');
    if (action === 'sync_user') {
      if (!allowedOnNodeAfterRestore) action = 'lock_user';
    } else if (action === 'lock_user' && restUser) {
      if (allowedOnNodeAfterRestore && !isAccountLocked(restUser, nowMs)) {
        action = 'sync_user';
      }
    } else if (action === 'unlock_user') {
      if (!allowedOnNodeAfterRestore || isAccountLocked(restUser!, nowMs)) {
        action = 'lock_user';
      }
    } else if (action === 'delete_user') {
      // Restore reconciliation only restricts access; never schedule physical
      // deletion of an OS account automatically.
      action = allowedOnNodeAfterRestore && !isAccountLocked(restUser!, nowMs) ? 'sync_user' : 'lock_user';
    }
    const key = `${mappedRestId}|${job.username}`;
    preservedByKey.set(key, {
      restoredServerId: mappedRestId,
      action,
      username: String(job.username),
      attempts: Number(job.attempts || 0),
      last_error: String(job.last_error || '')
        .replace(/[A-Za-z0-9+/]{60,}={0,2}/g, '[redacted]')
        .slice(0, 240),
      next_retry_at: job.next_retry_at || new Date(nowMs).toISOString(),
      created_at: job.created_at || new Date(nowMs).toISOString(),
    });
  }

  // Recomputed decisions replace stale pending work for the same node/account.
  for (const key of decisions.keys()) preservedByKey.delete(key);

  return {
    decisions: Array.from(decisions.values()),
    preservedJobs: Array.from(preservedByKey.values()),
    blockers: Array.from(new Set(blockers)),
    warnings: Array.from(new Set(warnings)),
    currentToRestoredServerId: Array.from(currentToRestored.entries()).map(([currentServerId, restoredServerId]) => ({
      currentServerId,
      restoredServerId,
    })),
  };
}
