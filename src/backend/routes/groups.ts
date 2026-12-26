import { Router } from 'express';
import { addSystemLog, getDb, runInTransaction } from '../db';
import { tryDecryptSecret } from '../crypto';
import { sanitizeText, safeParseNumberArray } from '../validators';
import { requireAdmin } from '../middleware/auth';
import { BatchSyncUserSpec, computeGroupServerDiff, shouldUserBeLocked } from '../domain/rules';
import { ServerRecord } from '../services/NodeExecutor';
import {
  executeBatchUserSyncAcrossServers,
  executeUserSyncAcrossServers,
} from '../services/SyncQueue';

const router = Router();

function validateServerIds(rawIds: unknown): { ok: true; ids: number[] } | { ok: false; error: string } {
  if (!Array.isArray(rawIds)) {
    return { ok: false, error: 'serverIds must be an array.' };
  }
  const parsed: number[] = [];
  for (const item of rawIds) {
    const n = Number(item);
    if (!Number.isInteger(n) || n <= 0) {
      return { ok: false, error: 'All serverIds must be positive integers.' };
    }
    parsed.push(n);
  }
  const uniqueIds = Array.from(new Set(parsed));
  if (uniqueIds.length > 0) {
    const db = getDb();
    const placeholders = uniqueIds.map(() => '?').join(',');
    const found = db
      .prepare(`SELECT id FROM servers WHERE id IN (${placeholders})`)
      .all(...uniqueIds) as Array<{ id: number }>;
    if (found.length !== uniqueIds.length) {
      return { ok: false, error: 'One or more referenced servers do not exist.' };
    }
  }
  return { ok: true, ids: uniqueIds };
}

function serializeGroup(row: any) {
  return {
    id: row.id,
    name: row.name,
    description: row.description || '',
    serverIds: safeParseNumberArray(row.server_ids),
    createdAt: row.created_at,
  };
}

router.get('/', requireAdmin, (_req, res) => {
  try {
    const db = getDb();
    const rows = db.prepare('SELECT * FROM groups ORDER BY id ASC').all() as any[];
    res.json(rows.map(serializeGroup));
  } catch (err) {
    console.error('[GET /api/groups]', err);
    res.status(500).json({ error: 'Failed to load groups' });
  }
});

router.post('/', requireAdmin, (req, res) => {
  const { name, description = '', serverIds = [] } = req.body || {};
  const cleanName = sanitizeText(name, 80);
  if (!cleanName) {
    res.status(400).json({ error: 'Group name is required.' });
    return;
  }

  const check = validateServerIds(serverIds);
  if ('error' in check) {
    res.status(400).json({ error: check.error });
    return;
  }

  try {
    const db = getDb();
    const row = runInTransaction(() => {
      const result = db
        .prepare('INSERT INTO groups (name, description, server_ids, created_at) VALUES (?, ?, ?, ?)')
        .run(cleanName, sanitizeText(description, 200), JSON.stringify(check.ids), new Date().toISOString());
      return db.prepare('SELECT * FROM groups WHERE id = ?').get(Number(result.lastInsertRowid));
    });

    addSystemLog('info', 'groups', `Node group '${cleanName}' created.`);
    res.status(201).json({ group: serializeGroup(row) });
  } catch (err) {
    console.error('[POST /api/groups]', err);
    res.status(500).json({ error: 'Failed to create group' });
  }
});

router.put('/:id', requireAdmin, async (req, res) => {
  const groupId = Number(req.params.id);
  const db = getDb();
  const existing = db.prepare('SELECT * FROM groups WHERE id = ?').get(groupId) as any;
  if (!existing) {
    res.status(404).json({ error: 'Group not found' });
    return;
  }

  const { name, description, serverIds } = req.body || {};
  const cleanName = name !== undefined ? sanitizeText(name, 80) : existing.name;
  if (!cleanName) {
    res.status(400).json({ error: 'Group name is required.' });
    return;
  }
  const cleanDesc = description !== undefined ? sanitizeText(description, 200) : existing.description;
  const oldIds: number[] = safeParseNumberArray(existing.server_ids);

  let cleanIds = oldIds;
  if (serverIds !== undefined) {
    const check = validateServerIds(serverIds);
    if ('error' in check) {
      res.status(400).json({ error: check.error });
      return;
    }
    cleanIds = check.ids;
  }

  const { added, removed } = computeGroupServerDiff(oldIds, cleanIds);
  const syncData = runInTransaction(() => {
    db.prepare('UPDATE groups SET name = ?, description = ?, server_ids = ? WHERE id = ?').run(
      cleanName,
      cleanDesc,
      JSON.stringify(cleanIds),
      groupId
    );

    if (added.length === 0 && removed.length === 0) {
      return { poolUsers: [] as any[], addedServers: [] as ServerRecord[], removedServers: [] as ServerRecord[] };
    }

    const poolUsers = db.prepare('SELECT * FROM users WHERE group_id = ?').all(groupId) as any[];
    if (poolUsers.length === 0) {
      return { poolUsers: [] as any[], addedServers: [] as ServerRecord[], removedServers: [] as ServerRecord[] };
    }
    const allServers = db.prepare('SELECT * FROM servers').all() as unknown as ServerRecord[];
    return {
      poolUsers,
      addedServers: allServers.filter(s => added.includes(s.id)),
      removedServers: allServers.filter(s => removed.includes(s.id)),
    };
  });

  // Sync affected pool users onto added nodes and remove them from removed nodes
  if (syncData.poolUsers.length > 0) {
    if (syncData.addedServers.length > 0) {
      const batch: Array<{ userId: number; spec: BatchSyncUserSpec }> = [];
      for (const u of syncData.poolUsers) {
        const dec = tryDecryptSecret(u.encrypted_tunnel_password);
        if (!dec.ok || !dec.value) continue;
        batch.push({
          userId: u.id,
          spec: {
            username: u.username,
            password: dec.value,
            expiresAt: u.expires_at,
            maxConnections: u.max_connections,
            quotaBytes: u.quota_bytes,
            locked: shouldUserBeLocked(u),
          },
        });
      }
      await executeBatchUserSyncAcrossServers(syncData.addedServers, batch);
    }

    if (syncData.removedServers.length > 0) {
      for (const u of syncData.poolUsers) {
        await executeUserSyncAcrossServers(syncData.removedServers, 'delete_user', {
          userId: u.id,
          username: u.username,
        });
      }
    }
  }

  const row = db.prepare('SELECT * FROM groups WHERE id = ?').get(groupId);
  addSystemLog(
    'info',
    'groups',
    `Node group '${cleanName}' updated (+${added.length} / -${removed.length} nodes synced).`
  );
  res.json({ group: serializeGroup(row) });
});

router.delete('/:id', requireAdmin, async (req, res) => {
  const groupId = Number(req.params.id);
  const db = getDb();
  const existing = db.prepare('SELECT id, name, server_ids FROM groups WHERE id = ?').get(groupId) as any;
  if (!existing) {
    res.status(404).json({ error: 'Group not found' });
    return;
  }

  const oldIds: number[] = safeParseNumberArray(existing.server_ids);
  const poolUsers = db.prepare('SELECT id, username FROM users WHERE group_id = ?').all(groupId) as any[];

  if (oldIds.length > 0 && poolUsers.length > 0) {
    const allServers = db.prepare('SELECT * FROM servers').all() as unknown as ServerRecord[];
    const groupServers = allServers.filter(s => oldIds.includes(s.id));
    for (const u of poolUsers) {
      await executeUserSyncAcrossServers(groupServers, 'delete_user', {
        userId: u.id,
        username: u.username,
      });
    }
  }

  runInTransaction(() => {
    db.prepare('UPDATE users SET group_id = NULL WHERE group_id = ?').run(groupId);
    db.prepare('DELETE FROM groups WHERE id = ?').run(groupId);
  });
  addSystemLog('warn', 'groups', `Node group '${existing.name}' deleted (${poolUsers.length} user(s) detached).`);
  res.json({ success: true });
});

export default router;
