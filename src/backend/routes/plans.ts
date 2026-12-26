import { Router } from 'express';
import { addSystemLog, getDb, resolveValidGroupId } from '../db';
import { requireAdmin } from '../middleware/auth';
import {
  parseExpiryMode,
  parseMaxConnections,
  parsePlanCurrency,
  parsePlanPrice,
  parseQuotaGb,
  PlanCurrencyCode,
  sanitizeText,
  UserExpiryMode,
} from '../validators';

const router = Router();

export function serializePlan(row: any) {
  return {
    id: Number(row.id),
    name: String(row.name || ''),
    description: String(row.description || ''),
    groupId: row.group_id === null || row.group_id === undefined ? null : Number(row.group_id),
    quotaBytes: Number(row.quota_bytes || 0),
    expiryMode: (row.expiry_mode || 'fixed') as UserExpiryMode,
    expiryDays: Number(row.expiry_days || 0),
    maxConnections: Number(row.max_connections ?? 2),
    enableUdpGw: Boolean(row.enable_udpgw),
    price: Number(row.price || 0),
    currency: (row.currency || 'IRT') as PlanCurrencyCode,
    isPublic: Boolean(row.is_public),
    isActive: Boolean(row.is_active),
    sortOrder: Number(row.sort_order || 0),
    createdAt: String(row.created_at || ''),
  };
}

// List all subscription plans (Admin)
router.get('/', requireAdmin, (_req, res) => {
  try {
    const db = getDb();
    const rows = db.prepare('SELECT * FROM plans ORDER BY sort_order ASC, id ASC').all() as any[];
    res.json(rows.map(serializePlan));
  } catch (err) {
    console.error('[GET /api/plans]', err);
    res.status(500).json({ error: 'Failed to load subscription plans.' });
  }
});

// Create a subscription plan (Admin)
router.post('/', requireAdmin, (req, res) => {
  const {
    name,
    description = '',
    groupId = null,
    quotaGb = 50,
    expiryMode = 'fixed',
    expiryDays = 30,
    maxConnections = 2,
    enableUdpGw = true,
    price = 0,
    currency = 'IRT',
    isPublic = true,
    isActive = true,
    sortOrder = 50,
  } = req.body || {};

  const cleanName = sanitizeText(name, 80);
  if (!cleanName) {
    res.status(400).json({ error: 'Plan name is required.' });
    return;
  }

  const groupCheck = resolveValidGroupId(groupId);
  if (!groupCheck.ok) {
    res.status(400).json({ error: 'Selected node group does not exist.' });
    return;
  }

  const quotaCheck = parseQuotaGb(quotaGb, 50);
  if ('error' in quotaCheck) {
    res.status(400).json({ error: quotaCheck.error });
    return;
  }

  const mode = parseExpiryMode(expiryMode, 'fixed');
  const parsedDays =
    mode === 'unlimited' ? 0 : Math.max(1, Math.min(3650, Math.floor(Number(expiryDays) || 30)));

  const maxConnCheck = parseMaxConnections(maxConnections, 2);
  if ('error' in maxConnCheck) {
    res.status(400).json({ error: maxConnCheck.error });
    return;
  }

  const priceCheck = parsePlanPrice(price, 0);
  if ('error' in priceCheck) {
    res.status(400).json({ error: priceCheck.error });
    return;
  }

  const parsedCurrency = parsePlanCurrency(currency, 'IRT');
  const parsedSort = Math.max(0, Math.min(9999, Math.floor(Number(sortOrder) || 50)));
  const quotaBytes = Math.round(quotaCheck.value * 1024 * 1024 * 1024);

  try {
    const db = getDb();
    const now = new Date().toISOString();
    const result = db
      .prepare(
        `INSERT INTO plans (
          name, description, group_id, quota_bytes, expiry_mode, expiry_days,
          max_connections, enable_udpgw, price, currency, is_public, is_active, sort_order, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        cleanName,
        sanitizeText(description, 240),
        groupCheck.groupId,
        quotaBytes,
        mode,
        parsedDays,
        maxConnCheck.value,
        enableUdpGw ? 1 : 0,
        priceCheck.value,
        parsedCurrency,
        isPublic ? 1 : 0,
        isActive ? 1 : 0,
        parsedSort,
        now
      );

    const created = db.prepare('SELECT * FROM plans WHERE id = ?').get(Number(result.lastInsertRowid));
    addSystemLog('info', 'plans', `Subscription plan '${cleanName}' created.`);
    res.status(201).json(serializePlan(created));
  } catch (err) {
    console.error('[POST /api/plans]', err);
    res.status(500).json({ error: 'Failed to create subscription plan.' });
  }
});

// Update a subscription plan (Admin)
router.put('/:id', requireAdmin, (req, res) => {
  const planId = Number(req.params.id);
  if (!Number.isInteger(planId) || planId <= 0) {
    res.status(400).json({ error: 'Invalid plan ID.' });
    return;
  }

  const db = getDb();
  const existing = db.prepare('SELECT * FROM plans WHERE id = ?').get(planId) as any;
  if (!existing) {
    res.status(404).json({ error: 'Plan not found.' });
    return;
  }

  const body = req.body || {};
  const nextName = body.name !== undefined ? sanitizeText(body.name, 80) : existing.name;
  if (!nextName) {
    res.status(400).json({ error: 'Plan name is required.' });
    return;
  }

  let nextGroupId: number | null = existing.group_id;
  if (body.groupId !== undefined) {
    const groupCheck = resolveValidGroupId(body.groupId);
    if (!groupCheck.ok) {
      res.status(400).json({ error: 'Selected node group does not exist.' });
      return;
    }
    nextGroupId = groupCheck.groupId;
  }

  let nextQuotaBytes: number = existing.quota_bytes;
  if (body.quotaGb !== undefined) {
    const quotaCheck = parseQuotaGb(body.quotaGb);
    if ('error' in quotaCheck) {
      res.status(400).json({ error: quotaCheck.error });
      return;
    }
    nextQuotaBytes = Math.round(quotaCheck.value * 1024 * 1024 * 1024);
  }

  const nextMode = parseExpiryMode(body.expiryMode, existing.expiry_mode as UserExpiryMode);
  const nextDays =
    nextMode === 'unlimited'
      ? 0
      : body.expiryDays !== undefined
      ? Math.max(1, Math.min(3650, Math.floor(Number(body.expiryDays) || existing.expiry_days || 30)))
      : Math.max(1, Number(existing.expiry_days) || 30);

  let nextMaxConn: number = existing.max_connections;
  if (body.maxConnections !== undefined) {
    const maxConnCheck = parseMaxConnections(body.maxConnections);
    if ('error' in maxConnCheck) {
      res.status(400).json({ error: maxConnCheck.error });
      return;
    }
    nextMaxConn = maxConnCheck.value;
  }

  let nextPrice: number = existing.price;
  if (body.price !== undefined) {
    const priceCheck = parsePlanPrice(body.price);
    if ('error' in priceCheck) {
      res.status(400).json({ error: priceCheck.error });
      return;
    }
    nextPrice = priceCheck.value;
  }

  const nextCurrency =
    body.currency !== undefined
      ? parsePlanCurrency(body.currency, existing.currency as PlanCurrencyCode)
      : existing.currency;
  const nextDesc =
    body.description !== undefined ? sanitizeText(body.description, 240) : existing.description;
  const nextUdp = body.enableUdpGw !== undefined ? (body.enableUdpGw ? 1 : 0) : existing.enable_udpgw;
  const nextPublic = body.isPublic !== undefined ? (body.isPublic ? 1 : 0) : existing.is_public;
  const nextActive = body.isActive !== undefined ? (body.isActive ? 1 : 0) : existing.is_active;
  const nextSort =
    body.sortOrder !== undefined
      ? Math.max(0, Math.min(9999, Math.floor(Number(body.sortOrder) || 0)))
      : existing.sort_order;

  db.prepare(
    `UPDATE plans
     SET name = ?, description = ?, group_id = ?, quota_bytes = ?, expiry_mode = ?, expiry_days = ?,
         max_connections = ?, enable_udpgw = ?, price = ?, currency = ?, is_public = ?, is_active = ?, sort_order = ?
     WHERE id = ?`
  ).run(
    nextName,
    nextDesc,
    nextGroupId,
    nextQuotaBytes,
    nextMode,
    nextDays,
    nextMaxConn,
    nextUdp,
    nextPrice,
    nextCurrency,
    nextPublic,
    nextActive,
    nextSort,
    planId
  );

  const updated = db.prepare('SELECT * FROM plans WHERE id = ?').get(planId);
  addSystemLog('info', 'plans', `Subscription plan '${nextName}' updated.`);
  res.json(serializePlan(updated));
});

// Delete a subscription plan (Admin)
router.delete('/:id', requireAdmin, (req, res) => {
  const planId = Number(req.params.id);
  if (!Number.isInteger(planId) || planId <= 0) {
    res.status(400).json({ error: 'Invalid plan ID.' });
    return;
  }

  const db = getDb();
  const existing = db.prepare('SELECT id, name FROM plans WHERE id = ?').get(planId) as
    | { id: number; name: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Plan not found.' });
    return;
  }

  db.prepare('DELETE FROM plans WHERE id = ?').run(planId);
  addSystemLog('info', 'plans', `Subscription plan '${existing.name}' deleted.`);
  res.json({ success: true });
});

export default router;
