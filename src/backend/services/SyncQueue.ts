import { addSystemLog, getDb } from '../db';
import { tryDecryptSecret } from '../crypto';
import { BatchSyncUserSpec, shouldUserBeLocked } from '../domain/rules';
import { safeParseNumberArray } from '../validators';
import { nodeExecutor, runWithConcurrency, ServerRecord } from './NodeExecutor';

export type SyncAction = 'sync_user' | 'delete_user' | 'lock_user' | 'unlock_user';

export interface SyncUserPayload {
  userId?: number | null;
  username: string;
  password?: string;
  expiresAt?: string | null;
  maxConnections?: number;
  quotaBytes?: number;
  locked?: boolean;
}

const MAX_NODE_CONCURRENCY = 6;
export const MAX_SYNC_ATTEMPTS = 20;
const DEAD_LETTER_RETRY_ISO = '9999-12-31T23:59:59.999Z';

let activeQueuePromise: Promise<{ processed: number; succeeded: number; remaining: number }> | null = null;
let followUpPromise: Promise<{ processed: number; succeeded: number; remaining: number }> | null = null;
let followUpForceAll = false;

function computeNextRetryIso(attempts: number): string {
  // Exponential backoff: 1m, 2m, 4m, 8m, capped at 15m
  const minutes = Math.min(15, Math.pow(2, Math.max(0, attempts - 1)));
  return new Date(Date.now() + minutes * 60 * 1000).toISOString();
}

function markQueueJobFailed(
  db: ReturnType<typeof getDb>,
  job: { id: number; attempts: number; username: string; server_id: number; action: string },
  errorMessage: string
): void {
  const nextAttempts = Number(job.attempts || 0) + 1;
  const capped = nextAttempts >= MAX_SYNC_ATTEMPTS;
  const nextRetry = capped ? DEAD_LETTER_RETRY_ISO : computeNextRetryIso(nextAttempts);
  const cleanErr = (errorMessage || 'Sync failed').slice(0, 240);

  db.prepare('UPDATE node_sync_queue SET attempts = ?, last_error = ?, next_retry_at = ? WHERE id = ?').run(
    nextAttempts,
    cleanErr,
    nextRetry,
    job.id
  );

  if (capped) {
    addSystemLog(
      'error',
      'sync-queue',
      `Sync job #${job.id} (${job.action} for '${job.username}' on server #${job.server_id}) reached max attempts (${MAX_SYNC_ATTEMPTS}); auto-retry paused until manual retry.`
    );
  }
}

/**
 * Record a failed user sync job into SQLite so it automatically replays once the node recovers.
 * Deduplicated by (server_id, username) so the latest desired state always wins.
 */
export function enqueueNodeSync(
  serverId: number,
  action: SyncAction,
  userId: number | null,
  username: string,
  lastError: string,
  resetBackoff = false
): void {
  try {
    const db = getDb();
    const nowIso = new Date().toISOString();
    const cleanErr = lastError.slice(0, 240);

    const existing = db
      .prepare('SELECT id, action, attempts, next_retry_at FROM node_sync_queue WHERE server_id = ? AND username = ?')
      .get(serverId, username) as
      | { id: number; action: string; attempts: number; next_retry_at: string }
      | undefined;

    if (!existing) {
      const nextRetry = computeNextRetryIso(1);
      db.prepare(`
        INSERT INTO node_sync_queue (server_id, action, user_id, username, attempts, last_error, next_retry_at, created_at)
        VALUES (?, ?, ?, ?, 1, ?, ?, ?)
      `).run(serverId, action, userId, username, cleanErr, nextRetry, nowIso);
      return;
    }

    const sameAction = existing.action === action;
    const nextAttempts =
      resetBackoff || !sameAction ? 1 : Number(existing.attempts || 0) + 1;
    const candidateRetry =
      nextAttempts >= MAX_SYNC_ATTEMPTS ? DEAD_LETTER_RETRY_ISO : computeNextRetryIso(nextAttempts);

    let finalNextRetry = candidateRetry;
    if (sameAction && !resetBackoff) {
      const existingRetryMs = new Date(existing.next_retry_at).getTime();
      const candidateRetryMs = new Date(candidateRetry).getTime();
      if (!Number.isNaN(existingRetryMs) && existingRetryMs > candidateRetryMs) {
        finalNextRetry = existing.next_retry_at;
      }
    }

    db.prepare(`
      UPDATE node_sync_queue
      SET action = ?, user_id = ?, attempts = ?, last_error = ?, next_retry_at = ?
      WHERE id = ?
    `).run(action, userId, nextAttempts, cleanErr, finalNextRetry, existing.id);
  } catch (err) {
    console.error('[SyncQueue Enqueue Error]', err);
  }
}

export function clearNodeSyncEntry(serverId: number, username: string): void {
  try {
    getDb()
      .prepare('DELETE FROM node_sync_queue WHERE server_id = ? AND username = ?')
      .run(serverId, username);
  } catch {
    // ignore
  }
}

/**
 * Execute a user operation across multiple nodes with bounded concurrency (max 6 at once).
 * Any node that is temporarily offline or errors out is persisted into node_sync_queue.
 */
export async function executeUserSyncAcrossServers(
  servers: ServerRecord[],
  action: SyncAction,
  payload: SyncUserPayload
): Promise<{ okCount: number; queuedCount: number }> {
  if (servers.length === 0) return { okCount: 0, queuedCount: 0 };

  let okCount = 0;
  let queuedCount = 0;

  await runWithConcurrency(servers, MAX_NODE_CONCURRENCY, async srv => {
    try {
      let res;
      if (action === 'delete_user') {
        res = await nodeExecutor.deleteUser(srv, payload.username);
      } else if (action === 'lock_user') {
        res = await nodeExecutor.setUserLock(srv, payload.username, true);
      } else if (action === 'unlock_user') {
        res = await nodeExecutor.setUserLock(srv, payload.username, false);
      } else {
        if (!payload.password) {
          throw new Error('Missing tunnel password for sync');
        }
        res = await nodeExecutor.syncUser(srv, {
          username: payload.username,
          password: payload.password,
          expiresAt: payload.expiresAt ?? null,
          maxConnections: payload.maxConnections ?? 2,
          quotaBytes: payload.quotaBytes ?? 0,
          locked: Boolean(payload.locked),
        });
      }

      if (res.ok) {
        okCount += 1;
        clearNodeSyncEntry(srv.id, payload.username);
      } else {
        queuedCount += 1;
        enqueueNodeSync(srv.id, action, payload.userId ?? null, payload.username, res.stderr || 'Sync command failed');
      }
    } catch (err: any) {
      queuedCount += 1;
      enqueueNodeSync(srv.id, action, payload.userId ?? null, payload.username, err?.message || 'Node unreachable');
    }
  });

  return { okCount, queuedCount };
}

/**
 * High-speed batched sync of N users across M servers (50 users per SSH call per node, max 6 nodes in parallel).
 */
export async function executeBatchUserSyncAcrossServers(
  servers: ServerRecord[],
  users: Array<{ userId: number | null; spec: BatchSyncUserSpec }>
): Promise<{ okNodes: number; queuedJobs: number }> {
  if (servers.length === 0 || users.length === 0) {
    return { okNodes: 0, queuedJobs: 0 };
  }

  let okNodes = 0;
  let queuedJobs = 0;
  const specs = users.map(u => u.spec);

  await runWithConcurrency(servers, MAX_NODE_CONCURRENCY, async srv => {
    try {
      const res = await nodeExecutor.syncUsersBatch(srv, specs);
      if (res.ok) {
        okNodes += 1;
        for (const u of users) {
          clearNodeSyncEntry(srv.id, u.spec.username);
        }
      } else {
        for (const u of users) {
          queuedJobs += 1;
          enqueueNodeSync(srv.id, 'sync_user', u.userId, u.spec.username, res.stderr || 'Batch sync failed');
        }
      }
    } catch (err: any) {
      const msg = err?.message || 'Node unreachable';
      for (const u of users) {
        queuedJobs += 1;
        enqueueNodeSync(srv.id, 'sync_user', u.userId, u.spec.username, msg);
      }
    }
  });

  return { okNodes, queuedJobs };
}

/**
 * Enqueue all existing users belonging to groups that contain a newly enrolled server.
 */
export function enqueuePoolUsersForNewServer(serverId: number): number {
  const db = getDb();
  const groups = db.prepare('SELECT id, server_ids FROM groups').all() as Array<{ id: number; server_ids: string }>;
  const matchedGroupIds = groups
    .filter(g => safeParseNumberArray(g.server_ids).includes(serverId))
    .map(g => g.id);

  if (matchedGroupIds.length === 0) return 0;

  const users = db.prepare('SELECT id, username, group_id FROM users').all() as any[];
  const nowIso = new Date().toISOString();
  const stmt = db.prepare(`
    INSERT INTO node_sync_queue (server_id, action, user_id, username, attempts, last_error, next_retry_at, created_at)
    VALUES (?, 'sync_user', ?, ?, 0, 'Initial node provisioning', ?, ?)
    ON CONFLICT(server_id, username) DO NOTHING
  `);

  let count = 0;
  for (const u of users) {
    if (matchedGroupIds.includes(u.group_id)) {
      stmt.run(serverId, u.id, u.username, nowIso, nowIso);
      count += 1;
    }
  }
  return count;
}

/**
 * Replay due jobs in node_sync_queue with bounded concurrency grouped by node.
 * Serialized by an in-process mutex so concurrent callers coalesce cleanly.
 */
export async function processPendingSyncQueue(
  forceAll = false
): Promise<{ processed: number; succeeded: number; remaining: number }> {
  if (activeQueuePromise) {
    followUpForceAll = followUpForceAll || forceAll;
    if (!followUpPromise) {
      followUpPromise = activeQueuePromise.then(
        () => {
          const nextForce = followUpForceAll;
          followUpForceAll = false;
          followUpPromise = null;
          return processPendingSyncQueue(nextForce);
        },
        () => {
          const nextForce = followUpForceAll;
          followUpForceAll = false;
          followUpPromise = null;
          return processPendingSyncQueue(nextForce);
        }
      );
    }
    return followUpPromise;
  }

  activeQueuePromise = runPendingSyncQueueOnce(forceAll).finally(() => {
    activeQueuePromise = null;
  });
  return activeQueuePromise;
}

async function runPendingSyncQueueOnce(
  forceAll: boolean
): Promise<{ processed: number; succeeded: number; remaining: number }> {
  const db = getDb();
  const nowIso = new Date().toISOString();
  const nowMs = Date.now();

  const rows = (
    forceAll
      ? db.prepare('SELECT * FROM node_sync_queue ORDER BY id ASC LIMIT 300').all()
      : db
          .prepare('SELECT * FROM node_sync_queue WHERE attempts < ? AND next_retry_at <= ? ORDER BY id ASC LIMIT 300')
          .all(MAX_SYNC_ATTEMPTS, nowIso)
  ) as any[];

  if (rows.length === 0) {
    return { processed: 0, succeeded: 0, remaining: 0 };
  }

  // Explicit admin retry resets attempts & next_retry_at so capped jobs can replay cleanly
  if (forceAll) {
    const resetStmt = db.prepare('UPDATE node_sync_queue SET attempts = 0, next_retry_at = ? WHERE id = ?');
    for (const r of rows) {
      resetStmt.run(nowIso, r.id);
      r.attempts = 0;
      r.next_retry_at = nowIso;
    }
  }

  const byServer = new Map<number, any[]>();
  for (const r of rows) {
    const list = byServer.get(r.server_id) || [];
    list.push(r);
    byServer.set(r.server_id, list);
  }

  let succeeded = 0;
  const serverEntries = Array.from(byServer.entries());

  await runWithConcurrency(serverEntries, MAX_NODE_CONCURRENCY, async ([serverId, jobs]) => {
    const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(serverId) as unknown as ServerRecord | undefined;
    if (!server) {
      db.prepare('DELETE FROM node_sync_queue WHERE server_id = ?').run(serverId);
      return;
    }

    if (!forceAll && server.cooldown_until) {
      const cooldownMs = new Date(server.cooldown_until).getTime();
      if (!Number.isNaN(cooldownMs) && cooldownMs > nowMs) {
        return; // Respect node circuit-breaker cooldown during automatic queue ticks
      }
    }

    const syncJobs = jobs.filter(j => j.action === 'sync_user');
    const otherJobs = jobs.filter(j => j.action !== 'sync_user');

    // 1. Batch-replay all sync_user jobs on this node in minimal SSH round-trips
    if (syncJobs.length > 0) {
      const validSpecs: BatchSyncUserSpec[] = [];
      const validJobs: any[] = [];

      for (const job of syncJobs) {
        const user = db.prepare('SELECT * FROM users WHERE username = ?').get(job.username) as any;
        if (!user) {
          db.prepare('DELETE FROM node_sync_queue WHERE id = ?').run(job.id);
          succeeded += 1;
          continue;
        }
        const dec = tryDecryptSecret(user.encrypted_tunnel_password);
        if (!dec.ok || !dec.value) {
          const errMsg = !dec.ok
            ? 'Vault decryption failed for tunnel password'
            : 'Missing tunnel password for user';
          markQueueJobFailed(db, job, errMsg);
          continue;
        }
        validSpecs.push({
          username: user.username,
          password: dec.value,
          expiresAt: user.expires_at,
          maxConnections: user.max_connections,
          quotaBytes: user.quota_bytes,
          locked: shouldUserBeLocked(user),
        });
        validJobs.push(job);
      }

      if (validSpecs.length > 0) {
        try {
          const batchRes = await nodeExecutor.syncUsersBatch(server, validSpecs);
          if (batchRes.ok) {
            const delStmt = db.prepare('DELETE FROM node_sync_queue WHERE id = ?');
            for (const job of validJobs) {
              delStmt.run(job.id);
            }
            succeeded += validJobs.length;
          } else {
            for (const job of validJobs) {
              markQueueJobFailed(db, job, batchRes.stderr || 'Batch retry failed');
            }
          }
        } catch (err: any) {
          for (const job of validJobs) {
            markQueueJobFailed(db, job, String(err?.message || 'Unreachable'));
          }
        }
      }
    }

    // 2. Always process security-critical delete_user / lock_user / unlock_user jobs even if sync_user failed
    for (const job of otherJobs) {
      try {
        let ok = false;
        let errText = '';

        if (job.action === 'delete_user') {
          const r = await nodeExecutor.deleteUser(server, job.username);
          ok = r.ok;
          errText = r.stderr;
        } else {
          const user = db.prepare('SELECT * FROM users WHERE username = ?').get(job.username) as any;
          if (!user) {
            db.prepare('DELETE FROM node_sync_queue WHERE id = ?').run(job.id);
            succeeded += 1;
            continue;
          }
          // Re-check effective user state on replay so a stale queued unlock never unlocks a now-disabled/expired/over-quota user
          const effectiveLocked = job.action === 'lock_user' ? true : shouldUserBeLocked(user);
          const r = await nodeExecutor.setUserLock(server, user.username, effectiveLocked);
          ok = r.ok;
          errText = r.stderr;
        }

        if (ok) {
          db.prepare('DELETE FROM node_sync_queue WHERE id = ?').run(job.id);
          succeeded += 1;
        } else {
          markQueueJobFailed(db, job, errText || 'Retry failed');
        }
      } catch (err: any) {
        markQueueJobFailed(db, job, String(err?.message || 'Unreachable'));
      }
    }
  });

  if (succeeded > 0) {
    addSystemLog('info', 'sync-queue', `Auto-synced ${succeeded} queued user operation(s) across recovered node(s).`);
  }

  const remaining = (db.prepare('SELECT COUNT(*) as cnt FROM node_sync_queue').get() as { cnt: number }).cnt;
  return { processed: rows.length, succeeded, remaining };
}
