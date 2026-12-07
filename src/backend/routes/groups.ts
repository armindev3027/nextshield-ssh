import { Router } from 'express';
import { addSystemLog, getDb } from '../db';
import { sanitizeText } from '../validators';
import { requireAdmin } from '../middleware/auth';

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
    ? serverIds.map(Number).filter(n => Number.isInteger(n) && n > 0)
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

router.put('/:id', requireAdmin, (req, res) => {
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
  const cleanIds = Array.isArray(serverIds)
    ? serverIds.map(Number).filter(n => Number.isInteger(n) && n > 0)
    : JSON.parse(existing.server_ids || '[]');

  db.prepare('UPDATE groups SET name = ?, description = ?, server_ids = ? WHERE id = ?').run(
    cleanName,
    cleanDesc,
    JSON.stringify(cleanIds),
    groupId
  );

  const row = db.prepare('SELECT * FROM groups WHERE id = ?').get(groupId);
  addSystemLog('info', 'groups', `Node group '${cleanName}' updated.`);
  res.json({ group: serializeGroup(row) });
});

router.delete('/:id', requireAdmin, (req, res) => {
  const groupId = Number(req.params.id);
  const db = getDb();
  const existing = db.prepare('SELECT id, name FROM groups WHERE id = ?').get(groupId) as any;
  if (!existing) {
    res.status(404).json({ error: 'Group not found' });
    return;
  }

  db.prepare('UPDATE users SET group_id = NULL WHERE group_id = ?').run(groupId);
  db.prepare('DELETE FROM groups WHERE id = ?').run(groupId);
  addSystemLog('warn', 'groups', `Node group '${existing.name}' deleted.`);
  res.json({ success: true });
});

export default router;
