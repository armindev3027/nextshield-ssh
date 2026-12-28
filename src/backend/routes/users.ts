import { clientActivity } from '../services/ClientActivity';
import { Router } from 'express';
import {
  addSystemLog,
  getAllSettings,
  getDb,
  getPublicBranding,
  resolveValidGroupId,
  runInTransaction,
} from '../db';
import {
  encryptSecret,
  generateSafePassword,
  generateSecureToken,
  hashPasswordAsync,
  tryDecryptSecret,
} from '../crypto';
import {
  isValidIsoDate,
  isValidLinuxUsername,
  isValidTunnelPassword,
  parseExpiryMode,
  parseMaxConnections,
  parseQuotaGb,
  safeParseNumberArray,
  sanitizeText,
  UserExpiryMode,
} from '../validators';
import { publicSubRateLimit, requireAdmin } from '../middleware/auth';
import {
  BatchSyncUserSpec,
  buildBase64SubscriptionFeed,
  buildSshUri,
  computeEffectiveUserStatus,
  isDropbearOfferedForAccount,
  normalizeDropbearCompatStatus,
  reconcileStoredUserStatus,
  shouldUserBeLocked,
} from '../domain/rules';
import { ServerRecord } from '../services/NodeExecutor';
import {
  executeBatchUserSyncAcrossServers,
  executeUserSyncAcrossServers,
} from '../services/SyncQueue';
import { logRestrictionOutcome, recordUserEnforcementState } from '../services/Enforcement';

const router = Router();

function getServersForGroup(groupId: number | null): ServerRecord[] {
  if (!groupId) return [];
  const db = getDb();
  const group = db.prepare('SELECT server_ids FROM groups WHERE id = ?').get(groupId) as
    | { server_ids: string }
    | undefined;
  if (!group) return [];
  const ids = safeParseNumberArray(group.server_ids);
  if (ids.length === 0) return [];

  const all = db.prepare('SELECT * FROM servers').all() as unknown as ServerRecord[];
  return all.filter(s => ids.includes(s.id));
}

function computeEffectiveStatus(row: any): 'active' | 'disabled' | 'expired' | 'quota_exceeded' {
  return computeEffectiveUserStatus(row);
}

function safeDecrypt(payload: string): string {
  const res = tryDecryptSecret(payload);
  return res.ok ? res.value : '';
}

function revokeClientAuthSessions(userId: number): void {
  const db = getDb();
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  db.prepare("DELETE FROM auth_sessions WHERE role = 'client' AND subject_id = ?").run(userId);
}

function isAdminUsername(username: string): boolean {
  const clean = username.trim().toLowerCase();
  const envUser = (process.env.ADMIN_USERNAME?.trim() || '').toLowerCase();
  if (envUser && clean === envUser) return true;
  if (process.env.ADMIN_PASSWORD?.trim() && clean === 'admin') return true;
  const db = getDb();
  const row = db
    .prepare('SELECT 1 FROM admins WHERE LOWER(username) = LOWER(?) LIMIT 1')
    .get(clean);
  return Boolean(row);
}

function serializeUser(row: any, sessionCounts: Map<number, number>) {
  return {
    id: row.id,
    username: row.username,
    name: row.name,
    role: 'client' as const,
    tunnelPassword: safeDecrypt(row.encrypted_tunnel_password),
    groupId: row.group_id,
    quotaBytes: row.quota_bytes,
    usedBytes: row.used_bytes,
    expiryMode: row.expiry_mode as UserExpiryMode,
    expiryDays: row.expiry_days,
    expiresAt: row.expires_at,
    firstConnectedAt: row.first_connected_at,
    maxConnections: row.max_connections,
    enableUdpGw: Boolean(row.enable_udpgw),
    shellAccess: false,
    status: computeEffectiveStatus(row),
    note: row.note || '',
    subToken: row.sub_token,
    subEnabled: row.sub_enabled === undefined ? true : Boolean(row.sub_enabled),
    activeSessions: sessionCounts.get(row.id) || 0,
    enforcementStatus: row.enforcement_status || '',
    enforcementReason: row.enforcement_reason || '',
    enforcementCheckedAt: row.enforcement_checked_at || null,
    enforcementConfirmedCount: Number(row.enforcement_confirmed_count || 0),
    enforcementTotalNodes: Number(row.enforcement_total_nodes || 0),
    createdAt: row.created_at,
  };
}

// Public subscription endpoint by unique unguessable token (JSON for web portal or Base64 for SSH apps)
router.get('/sub/:token', publicSubRateLimit, (req, res) => {
  const token = String(req.params.token || '').trim();
  if (!/^[a-f0-9]{24,64}$/.test(token)) {
    res.status(404).json({ error: 'Subscription not found' });
    return;
  }

  const db = getDb();
  const user = db.prepare('SELECT * FROM users WHERE sub_token = ?').get(token) as any;
  if (!user || user.sub_enabled === 0) {
    res.status(404).json({ error: 'Subscription not found' });
    return;
  }

  const effectiveStatus = computeEffectiveStatus(user);
  const isActive = effectiveStatus === 'active';
  const servers = isActive ? getServersForGroup(user.group_id) : [];
  const tunnelPassword = isActive ? safeDecrypt(user.encrypted_tunnel_password) : '';

  const expireUnix = user.expires_at ? Math.floor(new Date(user.expires_at).getTime() / 1000) : 0;
  res.setHeader(
    'Subscription-Userinfo',
    `upload=0; download=${Number(user.used_bytes || 0)}; total=${Number(user.quota_bytes || 0)}; expire=${expireUnix}`
  );
  res.setHeader('Cache-Control', 'no-store');

  const wantsBase64 =
    req.query.format === 'base64' ||
    (typeof req.headers.accept === 'string' &&
      req.headers.accept.includes('text/plain') &&
      !req.headers.accept.includes('application/json'));

  if (wantsBase64) {
    if (!isActive) {
      res.status(403).type('text/plain').send('');
      return;
    }
    const encoded = buildBase64SubscriptionFeed(
      user.username,
      tunnelPassword,
      servers.map(s => ({ name: s.name, ip: s.ip, sshPort: s.ssh_port }))
    );
    res.type('text/plain; charset=utf-8').send(encoded);
    return;
  }

  const settings = getAllSettings();
  const { activeSessions, sessionsIncomplete, trafficIncomplete } = clientActivity(user.id, servers.map(s => s.id));
  const announcements = db
    .prepare("SELECT id, title, message, type, created_at FROM announcements WHERE group_id = 'all' OR group_id = ? ORDER BY id DESC LIMIT 5")
    .all(String(user.group_id ?? '')) as any[];

  const branding = getPublicBranding(settings);
  const exposedPassword = isActive && tunnelPassword ? tunnelPassword : null;

  res.json({
    branding,
    username: user.username,
    name: user.name,
    status: effectiveStatus,
    tunnelPassword: exposedPassword,
    quotaBytes: user.quota_bytes,
    usedBytes: user.used_bytes,
    expiryMode: user.expiry_mode,
    expiryDays: user.expiry_days,
    expiresAt: user.expires_at,
    firstConnectedAt: user.first_connected_at,
    maxConnections: user.max_connections,
    activeSessions, sessionsIncomplete, trafficIncomplete,
    enforcementStatus: user.enforcement_status || '',
    enforcementReason: user.enforcement_reason || '',
    enforcementCheckedAt: user.enforcement_checked_at || null,
    enforcementConfirmedCount: Number(user.enforcement_confirmed_count || 0),
    enforcementTotalNodes: Number(user.enforcement_total_nodes || 0),
    announcements: announcements.map(a => ({
      id: a.id,
      title: a.title,
      message: a.message,
      type: a.type,
      createdAt: a.created_at,
    })),
    nodes: isActive
      ? servers.map(s => {
          const dropbearCompat = normalizeDropbearCompatStatus((s as any).dropbear_compat);
          const dropbearOffered =
            Boolean(s.enable_dropbear) && isDropbearOfferedForAccount(user, dropbearCompat);
          const dropbearUnreliable = Boolean(s.enable_dropbear) && !dropbearOffered;
          return {
          id: s.id,
          name: s.name,
          location: s.location,
          host: s.ip,
          status: (s as any).status || 'online',
          latencyMs: Number((s as any).latency_ms || 0),
          sshPort: s.ssh_port,
          dropbearPort: dropbearOffered ? s.dropbear_port : null,
          dropbearUnreliable,
          dropbearCompat,
          wsPort: s.enable_ws ? s.ws_port : null,
          stunnelPort: s.enable_stunnel ? s.stunnel_port : null,
          udpgwPort: user.enable_udpgw && s.enable_udpgw ? s.udpgw_port : null,
          customConfig: (s as any).custom_config || '',
          sshUri: exposedPassword
            ? buildSshUri(user.username, exposedPassword, s.ip, s.ssh_port, s.name)
            : null,
          };
        })
      : [],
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
  if (isAdminUsername(cleanUsername)) {
    res.status(409).json({
      error: 'This username is reserved by an administrator account. Choose a different username.',
    });
    return;
  }
  if (!isValidTunnelPassword(cleanPassword)) {
    res.status(400).json({ error: 'Password must be 4-64 visible ASCII characters without spaces.' });
    return;
  }

  const quotaCheck = parseQuotaGb(quotaGb, 50);
  if ('error' in quotaCheck) {
    res.status(400).json({ error: quotaCheck.error });
    return;
  }
  const quotaBytes = Math.round(quotaCheck.value * 1024 * 1024 * 1024);
  const mode = parseExpiryMode(expiryMode, 'fixed');
  const parsedDays =
    mode === 'unlimited' ? 0 : Math.max(1, Math.min(3650, Math.floor(Number(expiryDays) || 30)));
  const maxConnCheck = parseMaxConnections(maxConnections, 2);
  if ('error' in maxConnCheck) {
    res.status(400).json({ error: maxConnCheck.error });
    return;
  }
  const parsedMaxConn = maxConnCheck.value;
  const expiresAt = mode === 'fixed'
    ? new Date(Date.now() + parsedDays * 24 * 60 * 60 * 1000).toISOString()
    : null;
  const groupCheck = resolveValidGroupId(groupId);
  if (!groupCheck.ok) {
    res.status(400).json({ error: 'Selected node group does not exist.' });
    return;
  }
  const parsedGroupId = groupCheck.groupId;

  try {
    const db = getDb();
    const now = new Date().toISOString();
    const subToken = generateSecureToken(16);
    const passwordHash = await hashPasswordAsync(cleanPassword);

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
      passwordHash,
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
  const quotaCheck = parseQuotaGb(quotaGb, 50);
  if ('error' in quotaCheck) {
    res.status(400).json({ error: quotaCheck.error });
    return;
  }
  const quotaBytes = Math.round(quotaCheck.value * 1024 * 1024 * 1024);
  const mode = parseExpiryMode(expiryMode, 'first_connect');
  const parsedDays =
    mode === 'unlimited' ? 0 : Math.max(1, Math.min(3650, Math.floor(Number(expiryDays) || 30)));
  const maxConnCheck = parseMaxConnections(maxConnections, 2);
  if ('error' in maxConnCheck) {
    res.status(400).json({ error: maxConnCheck.error });
    return;
  }
  const parsedMaxConn = maxConnCheck.value;
  const expiresAt = mode === 'fixed'
    ? new Date(Date.now() + parsedDays * 24 * 60 * 60 * 1000).toISOString()
    : null;
  const groupCheck = resolveValidGroupId(groupId);
  if (!groupCheck.ok) {
    res.status(400).json({ error: 'Selected node group does not exist.' });
    return;
  }
  const parsedGroupId = groupCheck.groupId;

  const db = getDb();
  const servers = getServersForGroup(parsedGroupId);
  const created: any[] = [];
  const batchToSync: Array<{ userId: number; spec: BatchSyncUserSpec }> = [];
  const now = new Date().toISOString();
  const baseStamp = Math.floor(Date.now() / 1000) % 10000;

  const preparedUsers: Array<{
    uname: string;
    displayName: string;
    pass: string;
    passwordHash: string;
    encryptedPass: string;
    subToken: string;
  }> = [];

  for (let i = 1; i <= safeCount; i++) {
    const uname = `${cleanPrefix}_${baseStamp}_${i}`;
    if (!isValidLinuxUsername(uname) || isAdminUsername(uname)) continue;
    const pass = generateSafePassword(10);
    preparedUsers.push({
      uname,
      displayName: `${cleanPrefix.toUpperCase()} #${i}`,
      pass,
      passwordHash: await hashPasswordAsync(pass),
      encryptedPass: encryptSecret(pass),
      subToken: generateSecureToken(16),
    });
  }

  runInTransaction(() => {
    const insertStmt = db.prepare(`
      INSERT INTO users (
        username, name, password_hash, encrypted_tunnel_password, group_id,
        quota_bytes, used_bytes, expiry_mode, expiry_days, expires_at,
        max_connections, enable_udpgw, status, note, sub_token, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, 'active', ?, ?, ?)
    `);
    const selectStmt = db.prepare('SELECT * FROM users WHERE id = ?');

    for (const item of preparedUsers) {
      try {
        const result = insertStmt.run(
          item.uname,
          item.displayName,
          item.passwordHash,
          item.encryptedPass,
          parsedGroupId,
          quotaBytes,
          mode,
          parsedDays,
          expiresAt,
          parsedMaxConn,
          enableUdpGw ? 1 : 0,
          'Bulk generated',
          item.subToken,
          now
        );

        const userId = Number(result.lastInsertRowid);
        batchToSync.push({
          userId,
          spec: {
            username: item.uname,
            password: item.pass,
            expiresAt,
            maxConnections: parsedMaxConn,
            quotaBytes,
            locked: false,
          },
        });

        const row = selectStmt.get(userId);
        created.push(serializeUser(row, new Map()));
      } catch {
        // Skip collisions silently
      }
    }
  });

  // Push all newly created accounts to target nodes in a single batched SSH sync per node
  const syncResult = await executeBatchUserSyncAcrossServers(servers, batchToSync);

  addSystemLog(
    syncResult.queuedJobs > 0 ? 'warn' : 'info',
    'users',
    `Bulk created ${created.length} users with prefix '${cleanPrefix}' (batch-synced to ${syncResult.okNodes}/${servers.length} node(s)).`
  );
  res.status(201).json({ count: created.length, users: created, ...syncResult });
});

// High-speed multi-select bulk actions for managing dozens/hundreds of users at once
router.post('/bulk-action', requireAdmin, async (req, res) => {
  const { userIds, action, days = 30, groupId = null } = req.body || {};
  if (!Array.isArray(userIds) || userIds.length === 0) {
    res.status(400).json({ error: 'Select at least one user.' });
    return;
  }

  const allowedActions = ['extend', 'lock', 'unlock', 'reset_usage', 'change_group', 'delete'] as const;
  if (!allowedActions.includes(action)) {
    res.status(400).json({ error: 'Unsupported bulk action.' });
    return;
  }

  const cleanIds = Array.from(
    new Set(userIds.map(Number).filter(n => Number.isInteger(n) && n > 0))
  ).slice(0, 200);

  const db = getDb();
  const placeholders = cleanIds.map(() => '?').join(',');
  const users = db.prepare(`SELECT * FROM users WHERE id IN (${placeholders})`).all(...cleanIds) as any[];
  if (users.length === 0) {
    res.status(404).json({ error: 'No matching users found.' });
    return;
  }

  // Group sync payloads by serverId so we run minimal batched SSH operations
  const syncByServer = new Map<number, Array<{ userId: number; spec: BatchSyncUserSpec }>>();
  const deleteByServer = new Map<number, Array<{ userId: number; username: string }>>();
  const allServers = db.prepare('SELECT * FROM servers').all() as unknown as ServerRecord[];
  const serverById = new Map<number, ServerRecord>(allServers.map(s => [s.id, s]));

  const pushSync = (srvId: number, userId: number, spec: BatchSyncUserSpec) => {
    const list = syncByServer.get(srvId) || [];
    list.push({ userId, spec });
    syncByServer.set(srvId, list);
  };

  const pushDelete = (srvId: number, userId: number, username: string) => {
    const list = deleteByServer.get(srvId) || [];
    list.push({ userId, username });
    deleteByServer.set(srvId, list);
  };

  const addDays = Math.max(1, Math.min(365, Math.floor(Number(days) || 30)));
  let targetGroupId: number | null = null;
  if (action === 'change_group') {
    const groupCheck = resolveValidGroupId(groupId);
    if (!groupCheck.ok) {
      res.status(400).json({ error: 'Selected node group does not exist.' });
      return;
    }
    targetGroupId = groupCheck.groupId;
  }

  runInTransaction(() => {
    for (const u of users) {
      const oldServers = getServersForGroup(u.group_id);
      const pass = safeDecrypt(u.encrypted_tunnel_password);

      if (action === 'delete') {
        for (const s of oldServers) pushDelete(s.id, u.id, u.username);
        revokeClientAuthSessions(u.id);
        db.prepare('DELETE FROM users WHERE id = ?').run(u.id);
      } else if (action === 'lock' || action === 'unlock') {
        const nextStatus =
          action === 'lock'
            ? 'disabled'
            : reconcileStoredUserStatus({ ...u, status: 'active' });
        db.prepare('UPDATE users SET status = ? WHERE id = ?').run(nextStatus, u.id);
        if (action === 'lock') {
          revokeClientAuthSessions(u.id);
        }
        if (pass) {
          for (const s of oldServers) {
            pushSync(s.id, u.id, {
              username: u.username,
              password: pass,
              expiresAt: u.expires_at,
              maxConnections: u.max_connections,
              quotaBytes: u.quota_bytes,
              locked: nextStatus !== 'active',
            });
          }
        }
      } else if (action === 'reset_usage') {
        const nextStatus = reconcileStoredUserStatus({ ...u, used_bytes: 0 });
        db.prepare('UPDATE users SET used_bytes = 0, status = ? WHERE id = ?').run(nextStatus, u.id);
        if (pass) {
          for (const s of oldServers) {
            pushSync(s.id, u.id, {
              username: u.username,
              password: pass,
              expiresAt: u.expires_at,
              maxConnections: u.max_connections,
              quotaBytes: u.quota_bytes,
              locked: nextStatus !== 'active',
            });
          }
        }
      } else if (action === 'extend') {
        if (u.expiry_mode === 'unlimited') {
          continue; // Never downgrade an unlimited-expiry user to a fixed expiry via bulk extend
        }
        const baseTime =
          u.expires_at && new Date(u.expires_at).getTime() > Date.now()
            ? new Date(u.expires_at).getTime()
            : Date.now();
        const nextExpires = new Date(baseTime + addDays * 24 * 60 * 60 * 1000).toISOString();
        const nextStatus = reconcileStoredUserStatus({ ...u, expires_at: nextExpires });
        db.prepare("UPDATE users SET expires_at = ?, expiry_mode = 'fixed', status = ? WHERE id = ?").run(
          nextExpires,
          nextStatus,
          u.id
        );
        if (pass) {
          for (const s of oldServers) {
            pushSync(s.id, u.id, {
              username: u.username,
              password: pass,
              expiresAt: nextExpires,
              maxConnections: u.max_connections,
              quotaBytes: u.quota_bytes,
              locked: nextStatus !== 'active',
            });
          }
        }
      } else if (action === 'change_group') {
        db.prepare('UPDATE users SET group_id = ? WHERE id = ?').run(targetGroupId, u.id);
        const newServers = getServersForGroup(targetGroupId);
        const newIds = new Set(newServers.map(s => s.id));
        for (const s of oldServers) {
          if (!newIds.has(s.id)) pushDelete(s.id, u.id, u.username);
        }
        if (pass) {
          for (const s of newServers) {
            pushSync(s.id, u.id, {
              username: u.username,
              password: pass,
              expiresAt: u.expires_at,
              maxConnections: u.max_connections,
              quotaBytes: u.quota_bytes,
              locked: shouldUserBeLocked(u),
            });
          }
        }
      }
    }
  });

  // Execute batched syncs per server
  for (const [srvId, batch] of syncByServer.entries()) {
    const srv = serverById.get(srvId);
    if (srv) {
      await executeBatchUserSyncAcrossServers([srv], batch);
    }
  }

  // Execute deletes per server
  for (const [srvId, delList] of deleteByServer.entries()) {
    const srv = serverById.get(srvId);
    if (!srv) continue;
    for (const item of delList) {
      await executeUserSyncAcrossServers([srv], 'delete_user', {
        userId: item.userId,
        username: item.username,
      });
    }
  }

  addSystemLog('info', 'users', `Bulk action '${action}' applied to ${users.length} user(s).`);
  res.json({ success: true, affected: users.length });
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
    subEnabled,
  } = req.body || {};

  const nextName = name !== undefined ? sanitizeText(name, 80) : existing.name;
  let nextPassword = safeDecrypt(existing.encrypted_tunnel_password);
  let nextPasswordHash = existing.password_hash;
  let nextEncryptedPass = existing.encrypted_tunnel_password;

  if (typeof password === 'string' && password.trim().length > 0) {
    if (!isValidTunnelPassword(password.trim())) {
      res.status(400).json({ error: 'Password must be 4-64 visible ASCII characters without spaces.' });
      return;
    }
    nextPassword = password.trim();
    nextPasswordHash = await hashPasswordAsync(nextPassword);
    nextEncryptedPass = encryptSecret(nextPassword);
  }

  let nextGroupId: number | null = existing.group_id;
  if (groupId !== undefined) {
    const groupCheck = resolveValidGroupId(groupId);
    if (!groupCheck.ok) {
      res.status(400).json({ error: 'Selected node group does not exist.' });
      return;
    }
    nextGroupId = groupCheck.groupId;
  }
  let nextQuotaBytes: number = existing.quota_bytes;
  if (quotaGb !== undefined) {
    const quotaCheck = parseQuotaGb(quotaGb);
    if ('error' in quotaCheck) {
      res.status(400).json({ error: quotaCheck.error });
      return;
    }
    nextQuotaBytes = Math.round(quotaCheck.value * 1024 * 1024 * 1024);
  }
  const nextExpiryMode = parseExpiryMode(expiryMode, existing.expiry_mode as UserExpiryMode);
  const nextExpiryDays =
    nextExpiryMode === 'unlimited'
      ? 0
      : expiryDays !== undefined
      ? Math.max(1, Math.min(3650, Math.floor(Number(expiryDays) || existing.expiry_days || 30)))
      : Math.max(1, Number(existing.expiry_days) || 30);

  let nextExpiresAt: string | null = existing.expires_at;
  if (nextExpiryMode === 'unlimited') {
    nextExpiresAt = null;
  } else if (expiresAt !== undefined) {
    nextExpiresAt = expiresAt && isValidIsoDate(expiresAt) ? new Date(expiresAt).toISOString() : null;
  } else if (
    nextExpiryMode === 'fixed' &&
    ((expiryDays !== undefined && nextExpiryDays !== existing.expiry_days) ||
      existing.expiry_mode !== 'fixed')
  ) {
    nextExpiresAt = new Date(Date.now() + nextExpiryDays * 24 * 60 * 60 * 1000).toISOString();
  } else if (nextExpiryMode === 'first_connect' && !existing.first_connected_at) {
    nextExpiresAt = null;
  }

  let nextMaxConn: number = existing.max_connections;
  if (maxConnections !== undefined) {
    const maxConnCheck = parseMaxConnections(maxConnections);
    if ('error' in maxConnCheck) {
      res.status(400).json({ error: maxConnCheck.error });
      return;
    }
    nextMaxConn = maxConnCheck.value;
  }
  const nextUdp = enableUdpGw !== undefined ? (enableUdpGw ? 1 : 0) : existing.enable_udpgw;
  const baseStatus =
    status === 'active' || status === 'disabled'
      ? status
      : existing.status === 'disabled'
      ? 'disabled'
      : 'active';
  const nextStatus = reconcileStoredUserStatus({
    status: baseStatus,
    quota_bytes: nextQuotaBytes,
    used_bytes: existing.used_bytes,
    expires_at: nextExpiresAt,
  });
  const nextNote = note !== undefined ? sanitizeText(note, 200) : existing.note;
  const nextSubEnabled =
    subEnabled !== undefined ? (subEnabled ? 1 : 0) : existing.sub_enabled ?? 1;

  runInTransaction(() => {
    db.prepare(`
      UPDATE users
      SET name = ?, password_hash = ?, encrypted_tunnel_password = ?, group_id = ?,
          quota_bytes = ?, expiry_mode = ?, expiry_days = ?, expires_at = ?,
          max_connections = ?, enable_udpgw = ?, status = ?, note = ?, sub_enabled = ?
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
      nextSubEnabled,
      userId
    );

    if (nextStatus === 'disabled') {
      revokeClientAuthSessions(userId);
    }
  });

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

  const nextStatus =
    user.status === 'disabled'
      ? reconcileStoredUserStatus({ ...user, status: 'active' })
      : 'disabled';
  runInTransaction(() => {
    db.prepare('UPDATE users SET status = ? WHERE id = ?').run(nextStatus, userId);
    if (nextStatus === 'disabled') {
      revokeClientAuthSessions(userId);
    }
  });

  const servers = getServersForGroup(user.group_id);
  const shouldLock = nextStatus !== 'active';
  const syncResult = await executeUserSyncAcrossServers(
    servers,
    shouldLock ? 'lock_user' : 'unlock_user',
    { userId, username: user.username }
  );
  if (shouldLock && syncResult.enforcement) {
    syncResult.enforcement = recordUserEnforcementState(user.username, syncResult.enforcement, userId, false, true);
    logRestrictionOutcome(user.username, 'manual', syncResult.enforcement);
  }

  addSystemLog(
    syncResult.enforcement && !syncResult.enforcement.confirmed ? 'warn' : 'info',
    'users',
    `User '${user.username}' ${shouldLock ? 'locked' : 'unlocked'} (status: ${nextStatus}).`
  );
  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  res.json({
    user: serializeUser(updated, new Map()),
    syncedCount: syncResult.okCount,
    queuedCount: syncResult.queuedCount,
    ...(syncResult.enforcement ? { enforcement: syncResult.enforcement } : {}),
  });
});

// Reset bandwidth usage (never unlocks disabled or expired users)
router.post('/:id/reset-usage', requireAdmin, async (req, res) => {
  const userId = Number(req.params.id);
  const db = getDb();
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as any;
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  const nextStatus = reconcileStoredUserStatus({ ...user, used_bytes: 0 });
  db.prepare('UPDATE users SET used_bytes = 0, status = ? WHERE id = ?').run(nextStatus, userId);
  const servers = getServersForGroup(user.group_id);
  if (nextStatus === 'active') {
    await executeUserSyncAcrossServers(servers, 'unlock_user', { userId, username: user.username });
  }

  addSystemLog('info', 'users', `Bandwidth usage reset for user '${user.username}' (status: ${nextStatus}).`);
  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  res.json({ user: serializeUser(updated, new Map()) });
});

// Quick extend expiration by N days (preserves disabled and quota_exceeded locks)
router.post('/:id/extend', requireAdmin, async (req, res) => {
  const userId = Number(req.params.id);
  const addDays = Math.max(1, Math.min(365, Math.floor(Number(req.body?.days) || 30)));
  const db = getDb();
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as any;
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  if (user.expiry_mode === 'unlimited') {
    res.json({ user: serializeUser(user, new Map()) });
    return;
  }

  const baseTime =
    user.expires_at && new Date(user.expires_at).getTime() > Date.now()
      ? new Date(user.expires_at).getTime()
      : Date.now();
  const nextExpires = new Date(baseTime + addDays * 24 * 60 * 60 * 1000).toISOString();
  const nextStatus = reconcileStoredUserStatus({ ...user, expires_at: nextExpires });

  db.prepare("UPDATE users SET expires_at = ?, expiry_mode = 'fixed', status = ? WHERE id = ?").run(
    nextExpires,
    nextStatus,
    userId
  );

  const servers = getServersForGroup(user.group_id);
  const tunnelPass = safeDecrypt(user.encrypted_tunnel_password);
  await executeUserSyncAcrossServers(servers, 'sync_user', {
    userId,
    username: user.username,
    password: tunnelPass,
    expiresAt: nextExpires,
    maxConnections: user.max_connections,
    quotaBytes: user.quota_bytes,
    locked: nextStatus !== 'active',
  });

  addSystemLog('info', 'users', `Extended expiry for '${user.username}' by ${addDays} days (status: ${nextStatus}).`);
  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  res.json({ user: serializeUser(updated, new Map()) });
});

// Rotate / revoke public subscription token for a user
router.post('/:id/rotate-sub', requireAdmin, (req, res) => {
  const userId = Number(req.params.id);
  const db = getDb();
  const user = db.prepare('SELECT id, username FROM users WHERE id = ?').get(userId) as any;
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  const nextToken = generateSecureToken(16);
  db.prepare('UPDATE users SET sub_token = ? WHERE id = ?').run(nextToken, userId);
  addSystemLog('info', 'users', `Rotated public subscription link token for '${user.username}'.`);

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

  runInTransaction(() => {
    revokeClientAuthSessions(userId);
    db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  });

  addSystemLog('info', 'users', `User '${user.username}' deleted from database and ${servers.length} node(s).`);
  res.json({ success: true });
});

export default router;
