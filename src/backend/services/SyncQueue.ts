import { addSystemLog, getDb } from '../db';
import { tryDecryptSecret } from '../crypto';
import {
  evaluateSessionStopFromProbe,
  summarizeRestrictionEnforcement,
  type NodeRestrictionOutcome,
  type RestrictionEnforcementSummary,
} from '../domain/enforcement';
import { BatchSyncUserSpec, shouldUserBeLocked } from '../domain/rules';
import { safeParseNumberArray } from '../validators';
import { nodeExecutor, runWithConcurrency, ServerRecord } from './NodeExecutor';
import {
  logRestrictionOutcome,
  recordUserEnforcementState,
  sanitizeReasonCode,
  verifyLockStopOnNode,
} from './Enforcement';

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

async function verifyBatchLockedUsers(
  server: ServerRecord,
  lockedUsers: Array<{ username: string; userId?: number | null }>,
  actionLabel: 'manual' | 'queue'
): Promise<void> {
  if (lockedUsers.length === 0) return;
  let probe: Awaited<ReturnType<typeof nodeExecutor.readLiveSessions>> | null = null;
  try {
    probe = await nodeExecutor.readLiveSessions(server);
  } catch {
    probe = null;
  }
  for (const lockedUser of lockedUsers) {
    const decision = evaluateSessionStopFromProbe(probe, lockedUser.username);
    const summary = summarizeRestrictionEnforcement(
      [
        {
          serverId: server.id,
          serverName: server.name,
          reachability: 'reachable',
          command: 'applied',
          sessionsStopped: decision.sessionsStopped,
          reasonCode: sanitizeReasonCode(decision.reasonCode),
          queued: false,
          verifiedAt: performance.now(),
        },
      ],
      1
    );
    const combined = recordUserEnforcementState(lockedUser.username, summary, lockedUser.userId, true, true);
    if (!combined.confirmed) {
      logRestrictionOutcome(lockedUser.username, actionLabel, combined);
    }
  }
}

function sanitizeQueueError(errorMessage: string): string {
  return String(errorMessage || 'Sync failed')
    .replace(/\s+/g, ' ')
    .replace(/(?:echo|printf)\s+'[A-Za-z0-9+/=]{16,}'/gi, '[redacted]')
    .replace(/[A-Za-z0-9+/]{60,}={0,2}/g, '[redacted]')
    .slice(0, 240);
}

let activeQueuePromise: Promise<{ processed: number; succeeded: number; remaining: number }> | null = null;
let followUpPromise: Promise<{ processed: number; succeeded: number; remaining: number }> | null = null;
let followUpForceAll = false;

// Serialize mutations for the same (node, account) pair so a slow queued sync/unlock
// cannot finish after a newer quota/disable lock and overwrite it on the node.
const accountWriteLocks = new Map<string, Promise<void>>();

function accountLockKey(serverId: number, username: string): string {
  return `${serverId}\u0000${username}`;
}

async function withAccountLocks<T>(
  serverId: number,
  usernames: string[],
  fn: () => Promise<T>
): Promise<T> {
  const uniqueNames = Array.from(new Set(usernames)).sort();
  const acquired: Array<{ key: string; tail: Promise<void>; release: () => void }> = [];
  for (const username of uniqueNames) {
    const key = accountLockKey(serverId, username);
    const previous = accountWriteLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const tail = previous.then(() => gate);
    accountWriteLocks.set(key, tail);
    await previous;
    acquired.push({ key, tail, release });
  }
  try {
    return await fn();
  } finally {
    for (let i = acquired.length - 1; i >= 0; i--) {
      const entry = acquired[i];
      entry.release();
      if (accountWriteLocks.get(entry.key) === entry.tail) {
        accountWriteLocks.delete(entry.key);
      }
    }
  }
}

function withAccountLock<T>(serverId: number, username: string, fn: () => Promise<T>): Promise<T> {
  return withAccountLocks(serverId, [username], fn);
}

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
  const cleanErr = sanitizeQueueError(errorMessage);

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
    const cleanErr = sanitizeQueueError(lastError);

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
      INSERT OR REPLACE INTO node_sync_queue
        (server_id, action, user_id, username, attempts, last_error, next_retry_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(serverId, action, userId, username, nextAttempts, cleanErr, finalNextRetry, nowIso);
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

export interface UserSyncExecutionResult {
  okCount: number;
  queuedCount: number;
  outcomes: NodeRestrictionOutcome[];
  enforcement?: RestrictionEnforcementSummary;
}

export interface UserSyncOptions {
  /** Fired immediately when the lock command response is received, before stop verification. */
  onNodeLockResponse?: (info: {
    serverId: number;
    serverName: string;
    at: number;
    command: NodeRestrictionOutcome['command'];
    queued: boolean;
  }) => void;
  /** Fired as soon as this node's live post-lock probe produces a stop decision. */
  onNodeLockVerified?: (info: {
    serverId: number;
    serverName: string;
    at: number;
    sessionsStopped: NodeRestrictionOutcome['sessionsStopped'];
    reasonCode: string;
  }) => void;
  /** Fired as soon as one node's final restriction outcome is known (success, failure or queued). */
  onNodeOutcome?: (outcome: NodeRestrictionOutcome) => void;
}

/**
 * Execute a user operation across multiple nodes with bounded concurrency (max 6 at once).
 * Any node that is temporarily offline or errors out is persisted into node_sync_queue.
 *
 * For lock_user, command success, live stop confirmation and node reachability are
 * reported as three separate concepts. A successful `usermod -L` is never treated
 * as proof that client traffic stopped; verification is a fresh live probe.
 */
export async function executeUserSyncAcrossServers(
  servers: ServerRecord[],
  action: SyncAction,
  payload: SyncUserPayload,
  options: UserSyncOptions = {}
): Promise<UserSyncExecutionResult> {
  if (servers.length === 0) {
    return {
      okCount: 0,
      queuedCount: 0,
      outcomes: [],
      ...(action === 'lock_user' ? { enforcement: summarizeRestrictionEnforcement([], 0) } : {}),
    };
  }

  let okCount = 0;
  let queuedCount = 0;
  const outcomes: NodeRestrictionOutcome[] = [];
  const outcomeByServer = new Map<number, NodeRestrictionOutcome>();

  await runWithConcurrency(servers, MAX_NODE_CONCURRENCY, async srv => {
    await withAccountLock(srv.id, payload.username, async () => {
      let res: any;
      let lockResponseAt = performance.now();
      try {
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
        lockResponseAt = performance.now();
        if (!res || typeof res.ok !== 'boolean') {
          throw Object.assign(new Error('Invalid node command response'), { invalidResponse: true });
        }
        if (res.ok) {
          okCount += 1;
          clearNodeSyncEntry(srv.id, payload.username);
          if (action === 'lock_user') {
            options.onNodeLockResponse?.({
              serverId: srv.id,
              serverName: srv.name,
              at: lockResponseAt,
              command: 'applied',
              queued: false,
            });
            const verify = await verifyLockStopOnNode(srv, payload.username);
            const verifiedReason = sanitizeReasonCode(verify.reasonCode);
            options.onNodeLockVerified?.({
              serverId: srv.id,
              serverName: srv.name,
              at: verify.verifiedAt,
              sessionsStopped: verify.sessionsStopped,
              reasonCode: verifiedReason,
            });
            const outcome: NodeRestrictionOutcome = {
              serverId: srv.id,
              serverName: srv.name,
              reachability: 'reachable',
              command: 'applied',
              sessionsStopped: verify.sessionsStopped,
              reasonCode: verifiedReason,
              queued: false,
              lockResponseAt,
              verifiedAt: verify.verifiedAt,
            };
            outcomeByServer.set(srv.id, outcome);
            options.onNodeOutcome?.(outcome);
          } else {
            const outcome: NodeRestrictionOutcome = {
              serverId: srv.id,
              serverName: srv.name,
              reachability: 'reachable',
              command: 'applied',
              sessionsStopped: 'unknown',
              reasonCode: action === 'delete_user' ? 'delete_command_applied' : 'sync_command_applied',
              queued: false,
              lockResponseAt,
            };
            outcomeByServer.set(srv.id, outcome);
            options.onNodeOutcome?.(outcome);
          }
        } else {
          queuedCount += 1;
          enqueueNodeSync(srv.id, action, payload.userId ?? null, payload.username, res.stderr || 'Sync command failed');
          const unreachable = res.code === 255 || res.code === 124;
          const reachability: NodeRestrictionOutcome['reachability'] = unreachable ? 'unreachable' : 'reachable';
          const reasonCode = unreachable ? 'node_unreachable_queued' : 'lock_command_failed_queued';
          if (action === 'lock_user') {
            options.onNodeLockResponse?.({
              serverId: srv.id,
              serverName: srv.name,
              at: lockResponseAt,
              command: 'failed',
              queued: true,
            });
          }
          const outcome: NodeRestrictionOutcome = {
            serverId: srv.id,
            serverName: srv.name,
            reachability,
            command: 'failed',
            sessionsStopped: 'unknown',
            reasonCode,
            queued: true,
            lockResponseAt,
          };
          outcomeByServer.set(srv.id, outcome);
          options.onNodeOutcome?.(outcome);
        }
      } catch (err: any) {
        queuedCount += 1;
        enqueueNodeSync(srv.id, action, payload.userId ?? null, payload.username, err?.message || 'Node unreachable');
        lockResponseAt = performance.now();
        if (action === 'lock_user') {
          options.onNodeLockResponse?.({
            serverId: srv.id,
            serverName: srv.name,
            at: lockResponseAt,
            command: 'unknown',
            queued: true,
          });
        }
        const outcome: NodeRestrictionOutcome = {
          serverId: srv.id,
          serverName: srv.name,
          reachability: 'unknown',
          command: 'unknown',
          sessionsStopped: 'unknown',
          reasonCode: err?.invalidResponse ? 'invalid_command_response_queued' : 'node_status_unknown_queued',
          queued: true,
          lockResponseAt,
        };
        outcomeByServer.set(srv.id, outcome);
        options.onNodeOutcome?.(outcome);
      }
    });
  });

  for (const srv of servers) {
    const outcome = outcomeByServer.get(srv.id);
    if (outcome) outcomes.push(outcome);
  }

  const result: UserSyncExecutionResult = { okCount, queuedCount, outcomes };
  if (action === 'lock_user') {
    result.enforcement = summarizeRestrictionEnforcement(outcomes, servers.length);
  }
  return result;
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
    await withAccountLocks(
      srv.id,
      specs.map(s => s.username),
      async () => {
        try {
          const res = await nodeExecutor.syncUsersBatch(srv, specs);
          if (res.ok) {
            okNodes += 1;
            const lockedUsers = users
              .filter(u => u.spec.locked)
              .map(u => ({ username: u.spec.username, userId: u.userId }));
            await verifyBatchLockedUsers(srv, lockedUsers, 'manual');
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
      }
    );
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

  const remainingCount = () => Number(db.prepare('SELECT count(*) AS cnt FROM node_sync_queue').get()!.cnt);
  // Orphaned jobs stay visible without consuming the entire 300-job processing window.
  const eligible = 'SELECT q.* FROM node_sync_queue q JOIN servers s ON s.id=q.server_id';
  const rows = (
    forceAll
      ? db.prepare(eligible + ' ORDER BY q.id ASC LIMIT 300').all()
      : db
          .prepare(eligible + ' WHERE q.attempts < ? AND q.next_retry_at <= ? AND (s.cooldown_until IS NULL OR s.cooldown_until <= ?) ORDER BY q.id ASC LIMIT 300')
          .all(MAX_SYNC_ATTEMPTS, nowIso, nowIso)
  ) as any[];

  if (rows.length === 0) {
    return { processed: 0, succeeded: 0, remaining: remainingCount() };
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
      // Keep pending work durable when a node record is deleted/restored with a new ID.
      // It must not be silently discarded; restore remaps jobs by node identity and an
      // admin can re-enroll the node to drain any remaining entries.
      return;
    }

    if (!forceAll && server.cooldown_until) {
      const cooldownMs = new Date(server.cooldown_until).getTime();
      if (!Number.isNaN(cooldownMs) && cooldownMs > nowMs) {
        return; // Respect node circuit-breaker cooldown during automatic queue ticks
      }
    }

    const membership = db.prepare('SELECT server_ids FROM groups WHERE id = ?');
    const assigned = (groupId: number | null) => groupId != null &&
      safeParseNumberArray(membership.get(groupId)?.server_ids).includes(serverId);
    const syncJobs = jobs.filter(j => j.action === 'sync_user');
    const otherJobs = jobs.filter(j => j.action !== 'sync_user');

    // 1. Batch-replay all sync_user jobs on this node in minimal SSH round-trips.
    // Hold (node, account) locks before reading DB state so a newer quota/disable
    // lock cannot be overwritten by a stale unlock or provisioning script.
    if (syncJobs.length > 0) {
      await withAccountLocks(
        serverId,
        syncJobs.map(j => j.username),
        async () => {
          const validSpecs: BatchSyncUserSpec[] = [];
          const validJobs: any[] = [];

          for (const job of syncJobs) {
            const user = db.prepare('SELECT * FROM users WHERE username = ?').get(job.username) as any;
            if (!user) {
              db.prepare('DELETE FROM node_sync_queue WHERE id = ?').run(job.id);
              succeeded += 1;
              continue;
            }
            if (!assigned(user.group_id)) {
              otherJobs.push({ ...job, action: 'lock_user' });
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
              locked: user.status !== 'active' || shouldUserBeLocked(user),
            });
            validJobs.push(job);
          }

          if (validSpecs.length > 0) {
            try {
              const batchRes = await nodeExecutor.syncUsersBatch(server, validSpecs);
              if (batchRes.ok) {
                const lockedUsers = validSpecs
                  .map((spec, index) => ({ spec, job: validJobs[index] }))
                  .filter(entry => entry.spec.locked)
                  .map(entry => ({ username: entry.spec.username, userId: entry.job.user_id }));
                await verifyBatchLockedUsers(server, lockedUsers, 'queue');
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
      );
    }

    // 2. Always process security-critical delete_user / lock_user / unlock_user jobs even if sync_user failed
    for (const job of otherJobs) {
      await withAccountLock(serverId, job.username, async () => {
        try {
          let ok = false;
          let errText = '';
          let lockVerification: Awaited<ReturnType<typeof verifyLockStopOnNode>> | null = null;

          if (job.action === 'delete_user') {
            const r = await nodeExecutor.deleteUser(server, job.username);
            ok = r.ok;
            errText = r.stderr;
          } else if (job.action === 'lock_user') {
            // Locking is a restriction only: it is safe and required even when the
            // panel account was deleted while the node was offline, and must never
            // recreate or unlock an account.
            const r = await nodeExecutor.setUserLock(server, job.username, true);
            ok = r.ok;
            errText = r.stderr;
            if (ok) {
              lockVerification = await verifyLockStopOnNode(server, job.username);
            }
          } else {
            const user = db.prepare('SELECT * FROM users WHERE username = ?').get(job.username) as any;
            if (!user) {
              // Never unlock/activate an account that no longer exists in the panel.
              db.prepare('DELETE FROM node_sync_queue WHERE id = ?').run(job.id);
              succeeded += 1;
              return;
            }
            // Re-check effective user state on replay so a stale queued unlock never unlocks a now-disabled/expired/over-quota user
            const effectiveLocked = !assigned(user.group_id) || user.status !== 'active' || shouldUserBeLocked(user);
            const r = await nodeExecutor.setUserLock(server, user.username, effectiveLocked);
            ok = r.ok;
            errText = r.stderr;
          }

          if (ok) {
            if (job.action === 'lock_user') {
              const verify = lockVerification || {
                sessionsStopped: 'unknown' as const,
                reasonCode: 'session_probe_unavailable',
                verifiedAt: performance.now(),
              };
              const summary = summarizeRestrictionEnforcement(
                [
                  {
                    serverId: server.id,
                    serverName: server.name,
                    reachability: 'reachable',
                    command: 'applied',
                    sessionsStopped: verify.sessionsStopped,
                    reasonCode: sanitizeReasonCode(verify.reasonCode),
                    queued: false,
                    verifiedAt: verify.verifiedAt,
                  },
                ],
                1
              );
              const combined = recordUserEnforcementState(job.username, summary, job.user_id, true, true);
              if (!combined.confirmed) {
                logRestrictionOutcome(job.username, 'queue', combined);
              }
            }
            db.prepare('DELETE FROM node_sync_queue WHERE id = ?').run(job.id);
            succeeded += 1;
          } else {
            markQueueJobFailed(db, job, errText || 'Retry failed');
          }
        } catch (err: any) {
          markQueueJobFailed(db, job, String(err?.message || 'Unreachable'));
        }
      });
    }
  });

  if (succeeded > 0) {
    addSystemLog('info', 'sync-queue', `Auto-synced ${succeeded} queued user operation(s) across recovered node(s).`);
  }

  const remaining = (db.prepare('SELECT COUNT(*) as cnt FROM node_sync_queue').get() as { cnt: number }).cnt;
  return { processed: rows.length, succeeded, remaining };
}
