import { clientActivity } from '../services/ClientActivity';
import { Router } from 'express';
import { addSystemLog, getAllSettings, getDb, getPublicBranding, runInTransaction } from '../db';
import {
  encryptSecret,
  generateSafePassword,
  generateSecureToken,
  hashPassword,
  hashPasswordAsync,
  sha256Hex,
  tryDecryptSecret,
  verifyPasswordAsync,
} from '../crypto';
import {
  computeEffectiveUserStatus,
  isDropbearOfferedForAccount,
  normalizeDropbearCompatStatus,
  shouldUserBeLocked,
} from '../domain/rules';
import {
  isValidAdminUsername,
  isValidPassword,
  isValidTunnelPassword,
  safeParseNumberArray,
  sanitizeSafeContactUrl,
} from '../validators';
import {
  clearSessionCookie,
  loginRateLimit,
  requireAdmin,
  requireAuth,
  SESSION_TTL_SECONDS,
  setSessionCookie,
} from '../middleware/auth';
import { serializePlan } from './plans';
import { nodeExecutor, ServerRecord } from '../services/NodeExecutor';
import { executeUserSyncAcrossServers } from '../services/SyncQueue';
import crypto from 'crypto';

const router = Router();
// Precomputed dummy hash so unknown usernames undergo the same scrypt work as real accounts (mitigates timing enumeration)
const DUMMY_HASH = hashPassword('nexus-constant-time-pad-key');

function timingSafeStringEqual(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const digestB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

function getEnvAdminCredentials(): { username: string; password: string } | null {
  const envPass = process.env.ADMIN_PASSWORD?.trim();
  if (!envPass) return null;
  const envUser = process.env.ADMIN_USERNAME?.trim() || 'admin';
  return { username: envUser, password: envPass };
}

function getAdminCount(): number {
  const db = getDb();
  const row = db.prepare('SELECT COUNT(*) as count FROM admins').get() as { count: number };
  return row?.count ?? 0;
}

function createAuthSession(role: 'admin' | 'client', subjectId: number, username: string): string {
  const db = getDb();
  const rawToken = generateSecureToken(32);
  const tokenHash = sha256Hex(rawToken);
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_TTL_SECONDS * 1000);
  db.prepare(
    'INSERT INTO auth_sessions (token, role, subject_id, username, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(tokenHash, role, subjectId, username, expires.toISOString(), now.toISOString());
  return rawToken;
}

// Public status endpoint for first-run bootstrap detection & branding only (zero internal stack disclosure)
router.get('/status', (_req, res) => {
  const envAdmin = getEnvAdminCredentials();
  const adminCount = getAdminCount();

  res.json({
    needsBootstrap: !envAdmin && adminCount === 0,
    branding: getPublicBranding(),
  });
});

// One-time atomic first-run admin claim route
router.post('/bootstrap', loginRateLimit, async (req, res) => {
  const envAdmin = getEnvAdminCredentials();
  if (envAdmin || getAdminCount() > 0) {
    res.status(403).json({ error: 'Initialization is no longer available.' });
    return;
  }

  const { username, password } = req.body || {};
  if (!isValidAdminUsername(username)) {
    res.status(400).json({ error: 'Username must be 3-32 alphanumeric characters.' });
    return;
  }
  if (!isValidPassword(password)) {
    res.status(400).json({ error: 'Password must be 6-64 visible ASCII characters.' });
    return;
  }

  try {
    const db = getDb();
    const cleanUser = username.trim();
    const passwordHash = await hashPasswordAsync(password);
    const now = new Date().toISOString();

    const adminId = runInTransaction(() => {
      const existingCount = (db.prepare('SELECT COUNT(*) as count FROM admins').get() as { count: number }).count;
      if (existingCount > 0) {
        return null;
      }

      const result = db
        .prepare('INSERT INTO admins (username, password_hash, created_at) VALUES (?, ?, ?)')
        .run(cleanUser, passwordHash, now);
      return Number(result.lastInsertRowid);
    });

    if (adminId === null) {
      res.status(403).json({ error: 'Initialization is no longer available.' });
      return;
    }

    const token = createAuthSession('admin', adminId, cleanUser);
    setSessionCookie(req, res, token);
    addSystemLog('info', 'auth', `Initial administrator account '${cleanUser}' claimed.`);

    res.status(201).json({
      token,
      user: {
        id: adminId,
        username: cleanUser,
        name: 'Administrator',
        role: 'admin',
      },
    });
  } catch (err) {
    console.error('[Bootstrap Error]', err);
    res.status(500).json({ error: 'Could not initialize admin account.' });
  }
});

// Unified Admin + Client login (opaque error + constant-work fallback prevents account/role enumeration)
router.post('/login', loginRateLimit, async (req, res) => {
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
    res.status(401).json({ error: 'Invalid credentials.' });
    return;
  }

  const cleanUser = username.trim();
  const db = getDb();
  let ranScrypt = false;

  // 1. Environment-configured admin takes precedence
  const envAdmin = getEnvAdminCredentials();
  if (envAdmin && timingSafeStringEqual(cleanUser.toLowerCase(), envAdmin.username.toLowerCase())) {
    const passMatches = timingSafeStringEqual(password, envAdmin.password);
    // Run constant scrypt work regardless of password match to eliminate timing oracle
    await verifyPasswordAsync(password, DUMMY_HASH);
    if (passMatches) {
      const token = createAuthSession('admin', 0, envAdmin.username);
      setSessionCookie(req, res, token);
      addSystemLog('info', 'auth', `Admin '${envAdmin.username}' signed in.`);
      res.json({
        token,
        user: { id: 0, username: envAdmin.username, name: 'Administrator', role: 'admin' },
      });
      return;
    }
    res.status(401).json({ error: 'Invalid credentials.' });
    return;
  }

  // 2. Database admin account
  const admin = db
    .prepare('SELECT id, username, password_hash FROM admins WHERE LOWER(username) = LOWER(?)')
    .get(cleanUser) as { id: number; username: string; password_hash: string } | undefined;

  if (admin) {
    ranScrypt = true;
    if (await verifyPasswordAsync(password, admin.password_hash)) {
      const token = createAuthSession('admin', admin.id, admin.username);
      setSessionCookie(req, res, token);
      addSystemLog('info', 'auth', `Admin '${admin.username}' signed in.`);
      res.json({
        token,
        user: { id: admin.id, username: admin.username, name: 'Administrator', role: 'admin' },
      });
      return;
    }
  }

  // 3. Client portal account (case-insensitive lookup; also handles any legacy admin/client username overlap)
  const client = db
    .prepare('SELECT * FROM users WHERE LOWER(username) = LOWER(?)')
    .get(cleanUser) as any;

  if (client) {
    ranScrypt = true;
    const passwordOk = await verifyPasswordAsync(password, client.password_hash);
    if (passwordOk) {
      const effectiveStatus = computeEffectiveUserStatus(client);
      if (effectiveStatus === 'disabled') {
        res.status(403).json({ error: 'Account is disabled.' });
        return;
      }
      const token = createAuthSession('client', client.id, client.username);
      setSessionCookie(req, res, token);
      res.json({
        token,
        user: {
          id: client.id,
          username: client.username,
          name: client.name,
          role: 'client',
        },
      });
      return;
    }
    res.status(401).json({ error: 'Invalid credentials.' });
    return;
  }

  // Constant-time padding when account does not exist
  if (!ranScrypt) {
    await verifyPasswordAsync(password, DUMMY_HASH);
  }
  res.status(401).json({ error: 'Invalid credentials.' });
});

router.post('/logout', requireAuth, (req, res) => {
  const db = getDb();
  if (req.auth?.tokenHash) {
    db.prepare('DELETE FROM auth_sessions WHERE token = ?').run(req.auth.tokenHash);
  }
  clearSessionCookie(req, res);
  res.json({ success: true });
});

// Revoke all other sessions for the current administrator
router.post('/logout-all', requireAdmin, (req, res) => {
  const db = getDb();
  const result = db
    .prepare("DELETE FROM auth_sessions WHERE role = 'admin' AND subject_id = ? AND token != ?")
    .run(req.auth!.subjectId, req.auth!.tokenHash);
  addSystemLog('info', 'auth', `Admin '${req.auth!.username}' revoked ${result.changes} other session(s).`);
  res.json({ success: true, revoked: result.changes });
});

router.get('/client/activity', requireAuth, (req, res) => {
  if (req.auth?.role !== 'client') {
    res.status(403).json({ error: 'Client account access required.' });
    return;
  }
  const client = getDb().prepare(`SELECT u.*, g.server_ids FROM users u
    LEFT JOIN groups g ON g.id=u.group_id WHERE u.id=?`).get(req.auth.subjectId) as any;
  if (!client) {
    res.status(404).json({ error: 'Client account not found.' });
    return;
  }
  const status = computeEffectiveUserStatus(client);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ id: client.id, status, usedBytes: client.used_bytes, quotaBytes: client.quota_bytes,
    expiresAt: client.expires_at, firstConnectedAt: client.first_connected_at,
    enforcementStatus: client.enforcement_status || '',
    enforcementReason: client.enforcement_reason || '',
    enforcementConfirmedCount: Number(client.enforcement_confirmed_count || 0),
    enforcementTotalNodes: Number(client.enforcement_total_nodes || 0),
    ...clientActivity(client.id, status === 'active' ? safeParseNumberArray(client.server_ids) : []) });
});

// Returns current authenticated user profile (plus full portal snapshot for clients)
router.get('/me', requireAuth, (req, res) => {
  const auth = req.auth!;
  if (auth.role === 'admin') {
    res.json({
      role: 'admin',
      user: { id: auth.subjectId, username: auth.username, name: 'Administrator', role: 'admin' },
    });
    return;
  }

  const db = getDb();
  const client = db.prepare('SELECT * FROM users WHERE id = ?').get(auth.subjectId) as any;
  if (!client) {
    res.status(404).json({ error: 'Client account not found.' });
    return;
  }

  const effectiveStatus = computeEffectiveUserStatus(client);
  if (effectiveStatus === 'disabled') {
    db.prepare('DELETE FROM auth_sessions WHERE token = ?').run(auth.tokenHash);
    if (auth.viaCookie) clearSessionCookie(req, res);
    res.status(403).json({ error: 'Account is disabled.' });
    return;
  }

  let tunnelPassword = '';
  if (effectiveStatus === 'active') {
    const decrypted = tryDecryptSecret(client.encrypted_tunnel_password);
    tunnelPassword = decrypted.ok ? decrypted.value : '';
  }

  const group = client.group_id
    ? (db.prepare('SELECT * FROM groups WHERE id = ?').get(client.group_id) as any)
    : null;
  const serverIds: number[] = group ? safeParseNumberArray(group.server_ids) : [];

  const allServers = db.prepare(`
    SELECT id, name, ip, location, mode, ssh_port, dropbear_port, ws_port, stunnel_port, udpgw_port,
           enable_dropbear, enable_ws, enable_stunnel, enable_udpgw, custom_config, status, latency_ms,
           services_status, sessions_checked_at, traffic_checked_at, traffic_status, traffic_reason,
           sessions_status, sessions_reason, dropbear_compat, dropbear_compat_reason
    FROM servers
  `).all() as any[];

  const assignedServers =
    effectiveStatus === 'active'
      ? allServers
          .filter(s => serverIds.includes(s.id))
          .map(s => {
            const dropbearCompat = normalizeDropbearCompatStatus(s.dropbear_compat);
            const dropbearOffered =
              Boolean(s.enable_dropbear) && isDropbearOfferedForAccount(client, dropbearCompat);
            const dropbearUnreliable = Boolean(s.enable_dropbear) && !dropbearOffered;
            return {
              id: s.id,
              name: s.name,
              ip: s.ip,
              location: s.location,
              sshPort: s.ssh_port,
              dropbearPort: dropbearOffered ? s.dropbear_port : null,
              dropbearUnreliable,
              dropbearCompat,
              wsPort: s.ws_port,
              stunnelPort: s.stunnel_port,
              udpgwPort: s.udpgw_port,
              enableDropbear: Boolean(s.enable_dropbear),
              enableWs: Boolean(s.enable_ws),
              enableStunnel: Boolean(s.enable_stunnel),
              enableUdpGw: Boolean(s.enable_udpgw),
              customConfig: s.custom_config || '',
              status: s.status,
              latencyMs: Number(s.latency_ms || 0),
            };
          })
      : [];

  const announcements = db
    .prepare('SELECT * FROM announcements WHERE group_id = ? OR group_id = ? ORDER BY id DESC')
    .all('all', String(client.group_id ?? '')) as any[];

  const publicPlans = (
    db.prepare('SELECT * FROM plans WHERE is_active = 1 AND is_public = 1 ORDER BY sort_order ASC, id ASC').all() as any[]
  ).map(serializePlan);
  const rawSettings = getAllSettings();
  const renewalUrl = sanitizeSafeContactUrl(rawSettings.renewalUrl || '');

  res.json({
    role: 'client',
    user: {
      id: client.id,
      username: client.username,
      name: client.name,
      role: 'client',
      tunnelPassword,
      groupId: client.group_id,
      groupName: group?.name || null,
      quotaBytes: client.quota_bytes,
      usedBytes: client.used_bytes,
      ...clientActivity(client.id, effectiveStatus === 'active' ? serverIds : []),
      expiryMode: client.expiry_mode,
      expiryDays: client.expiry_days,
      expiresAt: client.expires_at,
      firstConnectedAt: client.first_connected_at,
      maxConnections: client.max_connections,
      enableUdpGw: Boolean(client.enable_udpgw),
      status: effectiveStatus,
      subToken: client.sub_token,
      subEnabled: client.sub_enabled === undefined ? true : Boolean(client.sub_enabled),
      enforcementStatus: client.enforcement_status || '',
      enforcementReason: client.enforcement_reason || '',
      enforcementCheckedAt: client.enforcement_checked_at || null,
      enforcementConfirmedCount: Number(client.enforcement_confirmed_count || 0),
      enforcementTotalNodes: Number(client.enforcement_total_nodes || 0),
    },
    servers: assignedServers,
    announcements: announcements.map(a => ({
      id: a.id,
      title: a.title,
      message: a.message,
      type: a.type,
      groupId: a.group_id,
      createdAt: a.created_at,
    })),
    availablePlans: publicPlans,
    renewalUrl,
  });
});

// Client self-service: enable or disable public subscription link (/sub/:token)
router.post('/client/toggle-sub', requireAuth, (req, res) => {
  if (req.auth?.role !== 'client') {
    res.status(403).json({ error: 'Client account access required.' });
    return;
  }

  const db = getDb();
  const client = db.prepare('SELECT id, username, sub_enabled, status, quota_bytes, used_bytes, expires_at FROM users WHERE id = ?').get(
    req.auth.subjectId
  ) as any;
  if (!client) {
    res.status(404).json({ error: 'Client account not found.' });
    return;
  }
  if (computeEffectiveUserStatus(client) === 'disabled') {
    res.status(403).json({ error: 'Account is disabled.' });
    return;
  }

  const currentEnabled = client.sub_enabled === undefined ? true : Boolean(client.sub_enabled);
  const nextEnabled =
    typeof req.body?.enabled === 'boolean' ? req.body.enabled : !currentEnabled;

  db.prepare('UPDATE users SET sub_enabled = ? WHERE id = ?').run(nextEnabled ? 1 : 0, client.id);
  addSystemLog(
    'info',
    'auth',
    `Client '${client.username}' ${nextEnabled ? 'enabled' : 'disabled'} their public subscription link.`
  );
  res.json({ success: true, subEnabled: nextEnabled });
});

// Client self-service: immediately revoke old /sub/:token link and generate a new token
router.post('/client/rotate-sub', requireAuth, (req, res) => {
  if (req.auth?.role !== 'client') {
    res.status(403).json({ error: 'Client account access required.' });
    return;
  }

  const db = getDb();
  const client = db.prepare('SELECT id, username, status, quota_bytes, used_bytes, expires_at FROM users WHERE id = ?').get(
    req.auth.subjectId
  ) as any;
  if (!client) {
    res.status(404).json({ error: 'Client account not found.' });
    return;
  }
  if (computeEffectiveUserStatus(client) === 'disabled') {
    res.status(403).json({ error: 'Account is disabled.' });
    return;
  }

  const nextToken = generateSecureToken(16);
  db.prepare('UPDATE users SET sub_token = ? WHERE id = ?').run(nextToken, client.id);
  addSystemLog('info', 'auth', `Client '${client.username}' rotated their public subscription link.`);
  res.json({ success: true, subToken: nextToken });
});

// Client self-service: change or regenerate tunnel password, sync to nodes, and kick active sessions
router.post('/client/rotate-password', requireAuth, async (req, res) => {
  if (req.auth?.role !== 'client') {
    res.status(403).json({ error: 'Client account access required.' });
    return;
  }

  const db = getDb();
  const client = db.prepare('SELECT * FROM users WHERE id = ?').get(req.auth.subjectId) as any;
  if (!client) {
    res.status(404).json({ error: 'Client account not found.' });
    return;
  }
  const effectiveStatus = computeEffectiveUserStatus(client);
  if (effectiveStatus !== 'active') {
    res.status(403).json({
      error:
        effectiveStatus === 'disabled'
          ? 'Account is disabled.'
          : 'Subscription is inactive. Renew or reset quota before rotating credentials.',
    });
    return;
  }

  const rawNewPass = typeof req.body?.newPassword === 'string' ? req.body.newPassword.trim() : '';
  const nextPassword = rawNewPass || generateSafePassword(12);
  if (!isValidTunnelPassword(nextPassword)) {
    res.status(400).json({ error: 'Password must be 4-64 visible ASCII characters without spaces.' });
    return;
  }

  const nextHash = await hashPasswordAsync(nextPassword);
  const nextEncrypted = encryptSecret(nextPassword);
  let activeSessions: Array<{ id: string; server_id: number; pid: number }> = [];

  runInTransaction(() => {
    activeSessions = db
      .prepare('SELECT id, server_id, pid FROM sessions WHERE user_id = ?')
      .all(client.id) as Array<{ id: string; server_id: number; pid: number }>;
    db.prepare('UPDATE users SET password_hash = ?, encrypted_tunnel_password = ? WHERE id = ?').run(
      nextHash,
      nextEncrypted,
      client.id
    );
    // Revoke all other portal sessions for this client while keeping current session logged in
    db.prepare("DELETE FROM auth_sessions WHERE role = 'client' AND subject_id = ? AND token != ?").run(
      client.id,
      req.auth!.tokenHash
    );
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(client.id);
  });

  const group = client.group_id
    ? (db.prepare('SELECT server_ids FROM groups WHERE id = ?').get(client.group_id) as { server_ids: string } | undefined)
    : undefined;
  const serverIds = group ? safeParseNumberArray(group.server_ids) : [];
  const allServers = db.prepare('SELECT * FROM servers').all() as unknown as ServerRecord[];
  const assignedServers = allServers.filter(s => serverIds.includes(s.id));
  const serverById = new Map<number, ServerRecord>(allServers.map(s => [s.id, s]));

  // Sync the new password to nodes FIRST so disconnected devices cannot reconnect with the old password
  const { okCount, queuedCount } = await executeUserSyncAcrossServers(assignedServers, 'sync_user', {
    userId: client.id,
    username: client.username,
    password: nextPassword,
    expiresAt: client.expires_at,
    maxConnections: client.max_connections,
    quotaBytes: client.quota_bytes,
    locked: shouldUserBeLocked(client),
  });

  // Kick live OS tunnel processes (OpenSSH + Dropbear) across all assigned nodes immediately,
  // plus any cached session PIDs on previously assigned servers.
  let kickedCount = 0;
  const kickedServerIds = new Set<number>();
  for (const srv of assignedServers) {
    kickedServerIds.add(srv.id);
    try {
      const kickRes = await nodeExecutor.kickUserSessions(srv, client.username);
      kickedCount += kickRes.killedCount;
    } catch {
      // Ignore transient per-node kill failures; password is already rotated
    }
  }
  for (const sess of activeSessions) {
    if (kickedServerIds.has(sess.server_id)) continue;
    const srv = serverById.get(sess.server_id);
    if (!srv) continue;
    try {
      const kickRes = await nodeExecutor.killPid(srv, sess.pid);
      if (kickRes.ok) kickedCount += 1;
    } catch {
      // Ignore transient per-node kill failures; password is already rotated
    }
  }

  addSystemLog(
    queuedCount > 0 ? 'warn' : 'info',
    'auth',
    `Client '${client.username}' rotated tunnel password (${okCount}/${assignedServers.length} node(s) synced, ${kickedCount} session(s) terminated).`
  );
  res.json({
    success: true,
    tunnelPassword: nextPassword,
    kickedSessions: kickedCount,
    syncedNodes: okCount,
    queuedNodes: queuedCount,
  });
});

// Admin password change (revokes all other active admin sessions automatically)
router.post('/change-password', requireAdmin, async (req, res) => {
  if (getEnvAdminCredentials()) {
    res.status(400).json({ error: 'Password cannot be changed in this mode.' });
    return;
  }

  const { currentPassword, newPassword } = req.body || {};
  if (!isValidPassword(newPassword)) {
    res.status(400).json({ error: 'New password must be 6-64 visible ASCII characters.' });
    return;
  }

  const db = getDb();
  const admin = db
    .prepare('SELECT id, username, password_hash FROM admins WHERE id = ?')
    .get(req.auth!.subjectId) as { id: number; username: string; password_hash: string } | undefined;

  if (!admin || !(await verifyPasswordAsync(String(currentPassword || ''), admin.password_hash))) {
    res.status(401).json({ error: 'Current password is incorrect.' });
    return;
  }

  const nextHash = await hashPasswordAsync(newPassword);
  runInTransaction(() => {
    db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(nextHash, admin.id);
    db.prepare("DELETE FROM auth_sessions WHERE role = 'admin' AND subject_id = ? AND token != ?").run(
      admin.id,
      req.auth!.tokenHash
    );
  });
  addSystemLog('info', 'auth', `Admin '${admin.username}' updated password and revoked other sessions.`);
  res.json({ success: true });
});

export default router;
