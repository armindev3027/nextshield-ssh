import { addSystemLog, getDb, runInTransaction } from '../db';
import { processPendingSyncQueue } from './SyncQueue';

export interface FirstConnectActivation {
  userId: number;
  username: string;
  firstConnectedAt: string;
  expiresAt: string;
}

export interface FirstConnectResult {
  activated: FirstConnectActivation[];
  syncedCount: number;
  queuedCount: number;
}

/**
 * Record first-connect observations shared by the scheduler tick and the manual
 * session refresh. The database update is a single atomic conditional UPDATE so
 * concurrent paths can activate a first_connect account only once, and the exact
 * same expiry timestamp is then pushed through the regular sync/queue path.
 */
export async function activateFirstConnections(
  usernames: string[],
  nowMs: number = Date.now()
): Promise<FirstConnectResult> {
  const uniqueNames = Array.from(new Set((usernames || []).filter(u => typeof u === 'string' && u.length > 0)));
  if (uniqueNames.length === 0) {
    return { activated: [], syncedCount: 0, queuedCount: 0 };
  }

  const db = getDb();
  const nowIso = new Date(nowMs).toISOString();
  const activated: FirstConnectActivation[] = [];
  const targets: Array<[number, string]> = [];

  runInTransaction(() => {
    // If the process stops after commit, the next scheduler pass still has the work.
    const enqueue = db.prepare(`
      INSERT OR REPLACE INTO node_sync_queue (server_id, action, user_id, username, attempts, last_error, next_retry_at, created_at)
      SELECT s.id, 'sync_user', ?, ?, 0, '', ?, ? FROM servers s
      JOIN groups g ON g.id = ? WHERE s.id IN (SELECT value FROM json_each(g.server_ids))
      RETURNING server_id
    `);
    const findUser = db.prepare("SELECT id, group_id, expiry_days FROM users WHERE username=? AND expiry_mode='first_connect' AND first_connected_at IS NULL");
    const activate = db.prepare(`
      UPDATE users
      SET first_connected_at = ?, expires_at = ?
      WHERE id = ?
        AND expiry_mode = 'first_connect'
        AND first_connected_at IS NULL
        AND expires_at IS NULL
        AND status = 'active'
        AND (quota_bytes = 0 OR used_bytes < quota_bytes)
    `);

    for (const username of uniqueNames) {
      const user = findUser.get(username) as any;
      if (!user) continue; // Deleted or unknown account.
      const expiryDays = Number(user.expiry_days);
      if (!Number.isFinite(expiryDays) || expiryDays <= 0) continue;

      const expiresAt = new Date(nowMs + Math.floor(expiryDays) * 24 * 60 * 60 * 1000).toISOString();
      const result = activate.run(nowIso, expiresAt, user.id);
      if (Number(result.changes) !== 1) continue;

      const due = new Date().toISOString();
      const jobs = enqueue.all(user.id, username, due, due, user.group_id);
      for (const job of jobs) targets.push([Number(job.server_id), username]);
      activated.push({ userId: user.id, username, firstConnectedAt: nowIso, expiresAt });
    }
  });

  for (const item of activated) {
    addSystemLog('info', 'users', "First connection detected for '" + item.username +
      "'; expiry set to " + item.expiresAt.slice(0, 10) + '.');
  }
  if (!targets.length) return { activated, syncedCount: 0, queuedCount: 0 };
  await processPendingSyncQueue();
  const pending = db.prepare('SELECT 1 FROM node_sync_queue WHERE server_id=? AND username=?');
  const queuedCount = targets.filter(([id, username]) => pending.get(id, username)).length;
  return { activated, syncedCount: targets.length - queuedCount, queuedCount };
}
