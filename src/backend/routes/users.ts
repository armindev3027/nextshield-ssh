import { Router } from 'express';
import { addSystemLog, getDb } from '../db';
import {
  decryptSecret,
  encryptSecret,
  generateSafePassword,
  generateSecureToken,
  hashPassword,
} from '../crypto';
import {
  isValidIsoDate,
  isValidLinuxUsername,
  isValidTunnelPassword,
  sanitizeText,
} from '../validators';
import { requireAdmin } from '../middleware/auth';
import { ServerRecord } from '../services/NodeExecutor';
import { executeUserSyncAcrossServers } from '../services/SyncQueue';

const router = Router();

function getServersForGroup(groupId: number | null): ServerRecord[] {
  if (!groupId) return [];
  const db = getDb();
  const group = db.prepare('SELECT server_ids FROM groups WHERE id = ?').get(groupId) as
    | { server_ids: string }
    | undefined;
  if (!group) return [];
  const ids: number[] = JSON.parse(group.server_ids || '[]');
  if (ids.length === 0) return [];

  const all = db.prepare('SELECT * FROM servers').all() as unknown as ServerRecord[];
  return all.filter(s => ids.includes(s.id));
}

function computeEffectiveStatus(row: any): 'active' | 'disabled' | 'expired' | 'quota_exceeded' {
  if (row.status === 'disabled') return 'disabled';
  if (row.quota_bytes > 0 && row.used_bytes >= row.quota_bytes) return 'quota_exceeded';
  if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) return 'expired';
  return 'active';
}

function serializeUser(row: any, sessionCounts: Map<number, number>) {
  return {
    id: row.id,
    username: row.username,
    name: row.name,
    role: 'client' as const,
    tunnelPassword: decryptSecret(row.encrypted_tunnel_password),
    groupId: row.group_id,
    quotaBytes: row.quota_bytes,
    usedBytes: row.used_bytes,
    expiryMode: row.expiry_mode as 'fixed' | 'first_connect',
    expiryDays: row.expiry_days,
    expiresAt: row.expires_at,
    firstConnectedAt: row.first_connected_at,
    maxConnections: row.max_connections,
    enableUdpGw: Boolean(row.enable_udpgw),
    shellAccess: false,
    status: computeEffectiveStatus(row),
    note: row.note || '',
    subToken: row.sub_token,
    activeSessions: sessionCounts.get(row.id) || 0,
    createdAt: row.created_at,
  };
}

// Public subscription endpoint by unique unguessable token (for SSH clients & share links)
router.get('/sub/:token', (req, res) => {
  const token = String(req.params.token || '').trim();
  if (!/^[a-f0-9]{24,64}$/.test(token)) {
    res.status(404).json({ error: 'Subscription not found' });
    return;
  }

  const db = getDb();
  const user = db.prepare('SELECT * FROM users WHERE sub_token = ?').get(token) as any;
  if (!user) {
    res.status(404).json({ error: 'Subscription not found' });
    return;
  }

  const servers = getServersForGroup(user.group_id);
  const tunnelPassword = decryptSecret(user.encrypted_tunnel_password);

  res.json({
    username: user.username,
    name: user.name,
    status: computeEffectiveStatus(user),
    quotaBytes: user.quota_bytes,
    usedBytes: user.used_bytes,
    expiryMode: user.expiry_mode,
    expiryDays: user.expiry_days,
    expiresAt: user.expires_at,
    maxConnections: user.max_connections,
    nodes: servers.map(s => ({
      name: s.name,
      location: s.location,
      host: s.ip,
      sshPort: s.ssh_port,
      dropbearPort: s.enable_dropbear ? s.dropbear_port : null,
      wsPort: s.enable_ws ? s.ws_port : null,
      stunnelPort: s.enable_stunnel ? s.stunnel_port : null,
      udpgwPort: user.enable_udpgw && s.enable_udpgw ? s.udpgw_port : null,
      sshUri: `ssh://${encodeURIComponent(user.username)}:${encodeURIComponent(tunnelPassword)}@${s.ip}:${s.ssh_port}#${encodeURIComponent(s.name)}`,
    })),
  });
});

// List all VPN users (Admin)
router.get('/', requireAdmin, (_req, res) => {
  try {
    const db = getDb();
    const rows = db.prepare('SELECT * FROM users ORDER BY id DESC').all() as any[];
    const sessRows = db
      .prepare('SELECT user_id, COUNT(*) as cnt FROM sessions GROUP BY user_id')
      .all() as Array<{ user_id: number; cnt: number }>;
    const counts = new Map<number, number>();
    for (const r of sessRows) counts.set(r.user_id, r.cnt);

    res.json(rows.map(r => serializeUser(r, counts)));
  } catch (err) {
    console.error('[GET /api/users]', err);
    res.status(500).json({ error: 'Failed to load users' });
  }
});

// Create a single VPN user & sync across all nodes in selected group
router.post('/', requireAdmin, async (req, res) => {
  const {
    name,
    username,
    password,
    groupId,
    quotaGb = 50,
    expiryMode = 'fixed',
    expiryDays = 30,
    maxConnections = 2,
    enableUdpGw = true,
    note = '',
  } = req.body || {};

  const cleanUsername = String(username || '').trim().toLowerCase();
  const cleanPassword = String(password || '').trim() || generateSafePassword(10);
  const cleanName = sanitizeText(name || cleanUsername, 80);

  if (!isValidLinuxUsername(cleanUsername)) {
    res.status(400).json({
      error: 'Username must start with a lowercase letter, be 3-32 chars (a-z, 0-9, _, -), and not be a reserved system account.',
    });
    return;
  }
  if (!isValidTunnelPassword(cleanPassword)) {
    res.status(400).json({ error: 'Password must be 4-64 visible ASCII characters without spaces.' });
    return;
  }

  const parsedQuotaGb = Math.max(0, Number(quotaGb) || 0);
  const quotaBytes = Math.round(parsedQuotaGb * 1024 * 1024 * 1024);
  const parsedDays = Math.max(1, Math.min(3650, Math.floor(Number(expiryDays) || 30)));
  const parsedMaxConn = Math.max(1, Math.min(100, Math.floor(Number(maxConnections) || 2)));
  const mode = expiryMode === 'first_connect' ? 'first_connect' : 'fixed';
  const expiresAt = mode === 'fixed'
    ? new Date(Date.now() + parsedDays * 24 * 60 * 60 * 1000).toISOString()
    : null;
  const parsedGroupId = groupId ? Number(groupId) : null;

  try {
    const db = getDb();
    const now = new Date().toISOString();
    const subToken = generateSecureToken(16);

    const insert = db.prepare(`
      INSERT INTO users (
        username, name, password_hash, encrypted_tunnel_password, group_id,
        quota_bytes, used_bytes, expiry_mode, expiry_days, expires_at,
        max_connections, enable_udpgw, status, note, sub_token, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, 'active', ?, ?, ?)
    `);

    const result = insert.run(
      cleanUsername,
      cleanName,
      hashPassword(cleanPassword),
      encryptSecret(cleanPassword),
      parsedGroupId,
      quotaBytes,
      mode,
      parsedDays,
      expiresAt,
      parsedMaxConn,
      enableUdpGw ? 1 : 0,
      sanitizeText(note, 200),
      subToken,
      now
    );

    const userId = Number(result.lastInsertRowid);
    const servers = getServersForGroup(parsedGroupId);
    const { okCount, queuedCount } = await executeUserSyncAcrossServers(servers, 'sync_user', {
      userId,
      username: cleanUsername,
      password: cleanPassword,
      expiresAt,
      maxConnections: parsedMaxConn,
      quotaBytes,
      locked: false,
    });

    addSystemLog(
      queuedCount > 0 ? 'warn' : 'info',
      'users',
      `User '${cleanUsername}' created (${okCount}/${servers.length} synced${queuedCount > 0 ? `, ${queuedCount} queued for retry` : ''}).`
    );

    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    res.status(201).json({
      user: serializeUser(row, new Map()),
      syncedCount: okCount,
      queuedCount,
    });
  } catch (err: any) {
    if (String(err?.message || '').includes('UNIQUE')) {
      res.status(409).json({ error: 'Username already exists.' });
      return;
    }
    console.error('[POST /api/users]', err);
    res.status(500).json({ error: 'Failed to create user.' });
  }
});

// Bulk create VPN users
router.post('/bulk', requireAdmin, async (req, res) => {
  const {
    prefix = 'vpn',
    count = 5,
    groupId,
    quotaGb = 50,
    expiryMode = 'first_connect',
    expiryDays = 30,
    maxConnections = 2,
    enableUdpGw = true,
  } = req.body || {};

  const cleanPrefix = String(prefix || 'vpn').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 16) || 'vpn';
  if (!/^[a-z]/.test(cleanPrefix)) {
    res.status(400).json({ error: 'Prefix must start with a lowercase English letter.' });
    return;
  }
  const safeCount = Math.max(1, Math.min(50, Math.floor(Number(count) || 5)));
  const parsedQuotaGb = Math.max(0, Number(quotaGb) || 0);
  const quotaBytes = Math.round(parsedQuotaGb * 1024 * 1024 * 1024);
  const parsedDays = Math.max(1, Math.min(3650, Math.floor(Number(expiryDays) || 30)));
  const parsedMaxConn = Math.max(1, Math.min(100, Math.floor(Number(maxConnections) || 2)));
  const mode = expiryMode === 'first_connect' ? 'first_connect' : 'fixed';
  const expiresAt = mode === 'fixed'
    ? new Date(Date.now() + parsedDays * 24 * 60 * 60 * 1000).toISOString()
    : null;
  const parsedGroupId = groupId ? Number(groupId) : null;

  const db = getDb();
  const servers = getServersForGroup(parsedGroupId);
  const created: any[] = [];
  const now = new Date().toISOString();
  const baseStamp = Math.floor(Date.now() / 1000) % 10000;

  for (let i = 1; i <= safeCount; i++) {
    const uname = `${cleanPrefix}_${baseStamp}_${i}`;
    if (!isValidLinuxUsername(uname)) continue;
    const pass = generateSafePassword(10);
    const subToken = generateSecureToken(16);

    try {
      const result = db
        .prepare(`
          INSERT INTO users (
            username, name, password_hash, encrypted_tunnel_password, group_id,
            quota_bytes, used_bytes, expiry_mode, expiry_days, expires_at,
            max_connections, enable_udpgw, status, note, sub_token, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, 'active', ?, ?, ?)
        `)
        .run(
          uname,
          `${cleanPrefix.toUpperCase()} #${i}`,
          hashPassword(pass),
          encryptSecret(pass),
          parsedGroupId,
          quotaBytes,
          mode,
          parsedDays,
          expiresAt,
          parsedMaxConn,
          enableUdpGw ? 1 : 0,
          'Bulk generated',
          subToken,
          now
        );

      const userId = Number(result.lastInsertRowid);
      await executeUserSyncAcrossServers(servers, 'sync_user', {
        userId,
        username: uname,
        password: pass,
        expiresAt,
        maxConnections: parsedMaxConn,
        quotaBytes,
        locked: false,
      });

      const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
      created.push(serializeUser(row, new Map()));
    } catch {
      // Skip collisions silently
    }
  }

  addSystemLog('info', 'users', `Bulk created ${created.length} users with prefix '${cleanPrefix}'.`);
  res.status(201).json({ count: created.length, users: created });
});

// Update VPN user & sync changes to nodes
router.put('/:id', requireAdmin, async (req, res) => {
  const userId = Number(req.params.id);
  if (!Number.isInteger(userId)) {
    res.status(400).json({ error: 'Invalid user ID' });
    return;
  }

  const db = getDb();
  const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as any;
  if (!existing) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  const {
    name,
    password,
    groupId,
    quotaGb,
    expiryMode,
    expiryDays,
    expiresAt,
    maxConnections,
    enableUdpGw,
    status,
    note,
  } = req.body || {};

  const nextName = name !== undefined ? sanitizeText(name, 80) : existing.name;
  let nextPassword = decryptSecret(existing.encrypted_tunnel_password);
  let nextPasswordHash = existing.password_hash;
  let nextEncryptedPass = existing.encrypted_tunnel_password;

  if (typeof password === 'string' && password.trim().length > 0) {
    if (!isValidTunnelPassword(password.trim())) {
      res.status(400).json({ error: 'Password must be 4-64 visible ASCII characters without spaces.' });
      return;
    }
    nextPassword = password.trim();
    nextPasswordHash = hashPassword(nextPassword);
    nextEncryptedPass = encryptSecret(nextPassword);
  }

  const nextGroupId = groupId !== undefined ? (groupId ? Number(groupId) : null) : existing.group_id;
  const nextQuotaBytes =
    quotaGb !== undefined ? Math.round(Math.max(0, Number(quotaGb) || 0) * 1024 * 1024 * 1024) : existing.quota_bytes;
  const nextExpiryMode =
    expiryMode === 'first_connect' || expiryMode === 'fixed' ? expiryMode : existing.expiry_mode;
  const nextExpiryDays =
    expiryDays !== undefined
      ? Math.max(1, Math.min(3650, Math.floor(Number(expiryDays) || existing.expiry_days)))
      : existing.expiry_days;

  let nextExpiresAt: string | null = existing.expires_at;
  if (expiresAt !== undefined) {
    nextExpiresAt = expiresAt && isValidIsoDate(expiresAt) ? new Date(expiresAt).toISOString() : null;
  } else if (nextExpiryMode === 'fixed' && expiryDays !== undefined) {
    nextExpiresAt = new Date(Date.now() + nextExpiryDays * 24 * 60 * 60 * 1000).toISOString();
  } else if (nextExpiryMode === 'first_connect' && !existing.first_connected_at) {
    nextExpiresAt = null;
  }

  const nextMaxConn =
    maxConnections !== undefined
      ? Math.max(1, Math.min(100, Math.floor(Number(maxConnections) || 2)))
      : existing.max_connections;
  const nextUdp = enableUdpGw !== undefined ? (enableUdpGw ? 1 : 0) : existing.enable_udpgw;
  const nextStatus =
    status === 'active' || status === 'disabled' ? status : existing.status;
  const nextNote = note !== undefined ? sanitizeText(note, 200) : existing.note;

  db.prepare(`
    UPDATE users
    SET name = ?, password_hash = ?, encrypted_tunnel_password = ?, group_id = ?,
        quota_bytes = ?, expiry_mode = ?, expiry_days = ?, expires_at = ?,
        max_connections = ?, enable_udpgw = ?, status = ?, note = ?
    WHERE id = ?
  `).run(
    nextName,
    nextPasswordHash,
    nextEncryptedPass,
    nextGroupId,
    nextQuotaBytes,
    nextExpiryMode,
    nextExpiryDays,
    nextExpiresAt,
    nextMaxConn,
    nextUdp,
    nextStatus,
    nextNote,
    userId
  );

  // If group changed, remove user from servers that are no longer assigned
  const oldServers = getServersForGroup(existing.group_id);
  const newServers = getServersForGroup(nextGroupId);
  const newServerIds = new Set(newServers.map(s => s.id));
  const removedServers = oldServers.filter(s => !newServerIds.has(s.id));

  await executeUserSyncAcrossServers(removedServers, 'delete_user', {
    userId,
    username: existing.username,
  });
  await executeUserSyncAcrossServers(newServers, 'sync_user', {
    userId,
    username: existing.username,
    password: nextPassword,
    expiresAt: nextExpiresAt,
    maxConnections: nextMaxConn,
    quotaBytes: nextQuotaBytes,
    locked: nextStatus !== 'active',
  });

  addSystemLog('info', 'users', `User '${existing.username}' updated and synced across ${newServers.length} node(s).`);
  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  res.json({ user: serializeUser(updated, new Map()) });
});

// Quick lock/unlock toggle
router.post('/:id/toggle', requireAdmin, async (req, res) => {
  const userId = Number(req.params.id);
  const db = getDb();
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as any;
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  const nextStatus = user.status === 'disabled' ? 'active' : 'disabled';
  db.prepare('UPDATE users SET status = ? WHERE id = ?').run(nextStatus, userId);

  const servers = getServersForGroup(user.group_id);
  await executeUserSyncAcrossServers(
    servers,
    nextStatus === 'disabled' ? 'lock_user' : 'unlock_user',
    { userId, username: user.username }
  );

  if (nextStatus === 'disabled') {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  }

  addSystemLog('info', 'users', `User '${user.username}' ${nextStatus === 'disabled' ? 'locked' : 'unlocked'}.`);
  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  res.json({ user: serializeUser(updated, new Map()) });
});

// Reset bandwidth usage
router.post('/:id/reset-usage', requireAdmin, async (req, res) => {
  const userId = Number(req.params.id);
  const db = getDb();
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as any;
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  db.prepare("UPDATE users SET used_bytes = 0, status = CASE WHEN status = 'quota_exceeded' THEN 'active' ELSE status END WHERE id = ?").run(userId);
  const servers = getServersForGroup(user.group_id);
  await executeUserSyncAcrossServers(servers, 'unlock_user', { userId, username: user.username });

  addSystemLog('info', 'users', `Bandwidth usage reset for user '${user.username}'.`);
  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  res.json({ user: serializeUser(updated, new Map()) });
});

// Quick extend expiration by N days
router.post('/:id/extend', requireAdmin, async (req, res) => {
  const userId = Number(req.params.id);
  const addDays = Math.max(1, Math.min(365, Math.floor(Number(req.body?.days) || 30)));
  const db = getDb();
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as any;
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  const baseTime =
    user.expires_at && new Date(user.expires_at).getTime() > Date.now()
      ? new Date(user.expires_at).getTime()
      : Date.now();
  const nextExpires = new Date(baseTime + addDays * 24 * 60 * 60 * 1000).toISOString();

  db.prepare("UPDATE users SET expires_at = ?, expiry_mode = 'fixed', status = CASE WHEN status = 'expired' THEN 'active' ELSE status END WHERE id = ?").run(
    nextExpires,
    userId
  );

  const servers = getServersForGroup(user.group_id);
  const tunnelPass = decryptSecret(user.encrypted_tunnel_password);
  await executeUserSyncAcrossServers(servers, 'sync_user', {
    userId,
    username: user.username,
    password: tunnelPass,
    expiresAt: nextExpires,
    maxConnections: user.max_connections,
    quotaBytes: user.quota_bytes,
    locked: false,
  });

  addSystemLog('info', 'users', `Extended expiry for '${user.username}' by ${addDays} days.`);
  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  res.json({ user: serializeUser(updated, new Map()) });
});

// Delete user from all nodes & DB
router.delete('/:id', requireAdmin, async (req, res) => {
  const userId = Number(req.params.id);
  const db = getDb();
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as any;
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  const servers = getServersForGroup(user.group_id);
  await executeUserSyncAcrossServers(servers, 'delete_user', { userId, username: user.username });

  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM auth_sessions WHERE role = ? AND subject_id = ?').run('client', userId);
  db.prepare('DELETE FROM users WHERE id = ?').run(userId);

  addSystemLog('info', 'users', `User '${user.username}' deleted from database and ${servers.length} node(s).`);
  res.json({ success: true });
});

export default router;
