import { Router } from 'express';
import { addSystemLog, getDb } from '../db';
import { decryptSecret } from '../crypto';
import { sanitizeText } from '../validators';
import { requireAdmin } from '../middleware/auth';
import { BatchSyncUserSpec, computeGroupServerDiff } from '../domain/rules';
import { ServerRecord } from '../services/NodeExecutor';
import {
  executeBatchUserSyncAcrossServers,
  executeUserSyncAcrossServers,
} from '../services/SyncQueue';

const router = Router();

function serializeGroup(row: any) {
  return {
    id: row.id,
    name: row.name,
    description: row.description || '',
    serverIds: JSON.parse(row.server_ids || '[]') as number[],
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

  const cleanIds = Array.isArray(serverIds)
    ? Array.from(new Set(serverIds.map(Number).filter(n => Number.isInteger(n) && n > 0)))
    : [];

  try {
    const db = getDb();
    const result = db
      .prepare('INSERT INTO groups (name, description, server_ids, created_at) VALUES (?, ?, ?, ?)')
      .run(cleanName, sanitizeText(description, 200), JSON.stringify(cleanIds), new Date().toISOString());

    const row = db.prepare('SELECT * FROM groups WHERE id = ?').get(Number(result.lastInsertRowid));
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
  const cleanDesc = description !== undefined ? sanitizeText(description, 200) : existing.description;
  const oldIds: number[] = JSON.parse(existing.server_ids || '[]');
  const cleanIds: number[] = Array.isArray(serverIds)
    ? Array.from(new Set(serverIds.map(Number).filter(n => Number.isInteger(n) && n > 0)))
    : oldIds;

  db.prepare('UPDATE groups SET name = ?, description = ?, server_ids = ? WHERE id = ?').run(
    cleanName,
    cleanDesc,
    JSON.stringify(cleanIds),
    groupId
  );

  // Sync affected pool users onto added nodes and remove them from removed nodes
  const { added, removed } = computeGroupServerDiff(oldIds, cleanIds);
  if (added.length > 0 || removed.length > 0) {
    const poolUsers = db.prepare('SELECT * FROM users WHERE group_id = ?').all(groupId) as any[];
    if (poolUsers.length > 0) {
      const allServers = db.prepare('SELECT * FROM servers').all() as unknown as ServerRecord[];
      const addedServers = allServers.filter(s => added.includes(s.id));
      const removedServers = allServers.filter(s => removed.includes(s.id));

      if (addedServers.length > 0) {
        const batch: Array<{ userId: number; spec: BatchSyncUserSpec }> = [];
        for (const u of poolUsers) {
          const pass = decryptSecret(u.encrypted_tunnel_password);
          if (!pass) continue;
          batch.push({
            userId: u.id,
            spec: {
              username: u.username,
              password: pass,
              expiresAt: u.expires_at,
              maxConnections: u.max_connections,
              quotaBytes: u.quota_bytes,
              locked: u.status !== 'active',
            },
          });
        }
        await executeBatchUserSyncAcrossServers(addedServers, batch);
      }

      if (removedServers.length > 0) {
        for (const u of poolUsers) {
          await executeUserSyncAcrossServers(removedServers, 'delete_user', {
            userId: u.id,
            username: u.username,
          });
        }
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

  const oldIds: number[] = JSON.parse(existing.server_ids || '[]');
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

  db.prepare('UPDATE users SET group_id = NULL WHERE group_id = ?').run(groupId);
  db.prepare('DELETE FROM groups WHERE id = ?').run(groupId);
  addSystemLog('warn', 'groups', `Node group '${existing.name}' deleted (${poolUsers.length} user(s) detached).`);
  res.json({ success: true });
});

export default router;
