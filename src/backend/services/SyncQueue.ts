import { addSystemLog, getDb } from '../db';
import { decryptSecret } from '../crypto';
import { BatchSyncUserSpec } from '../domain/rules';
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

function computeNextRetryIso(attempts: number): string {
  // Exponential backoff: 1m, 2m, 4m, 8m, capped at 15m
  const minutes = Math.min(15, Math.pow(2, Math.max(0, attempts - 1)));
  return new Date(Date.now() + minutes * 60 * 1000).toISOString();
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
  lastError: string
): void {
  try {
    const db = getDb();
    const nowIso = new Date().toISOString();
    const nextRetry = computeNextRetryIso(1);
    db.prepare(`
      INSERT INTO node_sync_queue (server_id, action, user_id, username, attempts, last_error, next_retry_at, created_at)
      VALUES (?, ?, ?, ?, 1, ?, ?, ?)
      ON CONFLICT(server_id, username) DO UPDATE SET
        action = excluded.action,
        user_id = excluded.user_id,
        attempts = node_sync_queue.attempts + 1,
        last_error = excluded.last_error,
        next_retry_at = excluded.next_retry_at
    `).run(serverId, action, userId, username, lastError.slice(0, 240), nextRetry, nowIso);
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
    .filter(g => (JSON.parse(g.server_ids || '[]') as number[]).includes(serverId))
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
 * Batches all 'sync_user' jobs on a node into single atomic SSH round-trips for speed.
 */
export async function processPendingSyncQueue(
  forceAll = false
): Promise<{ processed: number; succeeded: number; remaining: number }> {
  const db = getDb();
  const nowIso = new Date().toISOString();
  const rows = (
    forceAll
      ? db.prepare('SELECT * FROM node_sync_queue ORDER BY id ASC LIMIT 300').all()
      : db.prepare('SELECT * FROM node_sync_queue WHERE next_retry_at <= ? ORDER BY id ASC LIMIT 300').all(nowIso)
  ) as any[];

  if (rows.length === 0) {
    return { processed: 0, succeeded: 0, remaining: 0 };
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

    const syncJobs = jobs.filter(j => j.action === 'sync_user');
    const otherJobs = jobs.filter(j => j.action !== 'sync_user');

    // 1. Batch-replay all sync_user jobs on this node in minimal SSH round-trips
    if (syncJobs.length > 0) {
      const validSpecs: BatchSyncUserSpec[] = [];
      const validJobIds: number[] = [];

      for (const job of syncJobs) {
        const user = db.prepare('SELECT * FROM users WHERE username = ?').get(job.username) as any;
        if (!user) {
          db.prepare('DELETE FROM node_sync_queue WHERE id = ?').run(job.id);
          succeeded += 1;
          continue;
        }
        const pass = decryptSecret(user.encrypted_tunnel_password);
        if (!pass) {
          db.prepare('DELETE FROM node_sync_queue WHERE id = ?').run(job.id);
          continue;
        }
        validSpecs.push({
          username: user.username,
          password: pass,
          expiresAt: user.expires_at,
          maxConnections: user.max_connections,
          quotaBytes: user.quota_bytes,
          locked: user.status !== 'active',
        });
        validJobIds.push(job.id);
      }

      if (validSpecs.length > 0) {
        try {
          const batchRes = await nodeExecutor.syncUsersBatch(server, validSpecs);
          if (batchRes.ok) {
            const delStmt = db.prepare('DELETE FROM node_sync_queue WHERE id = ?');
            for (const id of validJobIds) {
              delStmt.run(id);
            }
            succeeded += validJobIds.length;
          } else {
            const updStmt = db.prepare(
              'UPDATE node_sync_queue SET attempts = attempts + 1, last_error = ?, next_retry_at = ? WHERE id = ?'
            );
            for (const job of syncJobs) {
              if (!validJobIds.includes(job.id)) continue;
              const nextAttempts = Number(job.attempts || 0) + 1;
              updStmt.run(
                (batchRes.stderr || 'Batch retry failed').slice(0, 240),
                computeNextRetryIso(nextAttempts),
                job.id
              );
            }
            return; // Node currently unreachable; skip remaining jobs this tick
          }
        } catch (err: any) {
          const updStmt = db.prepare(
            'UPDATE node_sync_queue SET attempts = attempts + 1, last_error = ?, next_retry_at = ? WHERE id = ?'
          );
          for (const job of syncJobs) {
            if (!validJobIds.includes(job.id)) continue;
            const nextAttempts = Number(job.attempts || 0) + 1;
            updStmt.run(
              String(err?.message || 'Unreachable').slice(0, 240),
              computeNextRetryIso(nextAttempts),
              job.id
            );
          }
          return;
        }
      }
    }

    // 2. Process delete_user / lock_user / unlock_user jobs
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
          const r = await nodeExecutor.setUserLock(server, user.username, job.action === 'lock_user');
          ok = r.ok;
          errText = r.stderr;
        }

        if (ok) {
          db.prepare('DELETE FROM node_sync_queue WHERE id = ?').run(job.id);
          succeeded += 1;
        } else {
          const nextAttempts = Number(job.attempts || 0) + 1;
          db.prepare('UPDATE node_sync_queue SET attempts = ?, last_error = ?, next_retry_at = ? WHERE id = ?').run(
            nextAttempts,
            (errText || 'Retry failed').slice(0, 240),
            computeNextRetryIso(nextAttempts),
            job.id
          );
          break;
        }
      } catch (err: any) {
        const nextAttempts = Number(job.attempts || 0) + 1;
        db.prepare('UPDATE node_sync_queue SET attempts = ?, last_error = ?, next_retry_at = ? WHERE id = ?').run(
          nextAttempts,
          String(err?.message || 'Unreachable').slice(0, 240),
          computeNextRetryIso(nextAttempts),
          job.id
        );
        break;
      }
    }
  });

  if (succeeded > 0) {
    addSystemLog('info', 'sync-queue', `Auto-synced ${succeeded} queued user operation(s) across recovered node(s).`);
  }

  const remaining = (db.prepare('SELECT COUNT(*) as cnt FROM node_sync_queue').get() as { cnt: number }).cnt;
  return { processed: rows.length, succeeded, remaining };
}
