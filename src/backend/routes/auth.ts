import { Router } from 'express';
import { addSystemLog, getAllSettings, getDb } from '../db';
import { decryptSecret, generateSecureToken, hashPassword, sha256Hex, verifyPassword } from '../crypto';
import { isValidAdminUsername, isValidPassword } from '../validators';
import {
  clearSessionCookie,
  loginRateLimit,
  requireAdmin,
  requireAuth,
  SESSION_TTL_SECONDS,
  setSessionCookie,
} from '../middleware/auth';
import crypto from 'crypto';

const router = Router();
// Precomputed dummy hash so unknown usernames undergo the same scrypt work as real accounts (mitigates timing enumeration)
const DUMMY_HASH = hashPassword('nexus-constant-time-pad-key');

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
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
  const settings = getAllSettings();

  res.json({
    needsBootstrap: !envAdmin && adminCount === 0,
    branding: {
      panelName: settings.panelName || 'Nexus Connect',
      panelSubtitle: settings.panelSubtitle || 'Secure Network Control Plane',
      panelNameFa: settings.panelNameFa || 'نکسوس کانکت',
      panelSubtitleFa: settings.panelSubtitleFa || 'سامانه مدیریت متمرکز شبکه',
      primaryColor: settings.primaryColor || '#10b981',
      defaultLanguage: (settings.defaultLanguage === 'en' ? 'en' : 'fa') as 'en' | 'fa',
    },
  });
});

// One-time atomic first-run admin claim route
router.post('/bootstrap', loginRateLimit, (req, res) => {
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
    const passwordHash = hashPassword(password);
    const now = new Date().toISOString();

    db.exec('BEGIN IMMEDIATE');
    const existingCount = (db.prepare('SELECT COUNT(*) as count FROM admins').get() as { count: number }).count;
    if (existingCount > 0) {
      db.exec('ROLLBACK');
      res.status(403).json({ error: 'Initialization is no longer available.' });
      return;
    }

    const result = db
      .prepare('INSERT INTO admins (username, password_hash, created_at) VALUES (?, ?, ?)')
      .run(cleanUser, passwordHash, now);
    db.exec('COMMIT');

    const adminId = Number(result.lastInsertRowid);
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
    try {
      getDb().exec('ROLLBACK');
    } catch {
      // ignore rollback errors
    }
    console.error('[Bootstrap Error]', err);
    res.status(500).json({ error: 'Could not initialize admin account.' });
  }
});

// Unified Admin + Client login (opaque error + constant-work fallback prevents account/role enumeration)
router.post('/login', loginRateLimit, (req, res) => {
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
    res.status(401).json({ error: 'Invalid credentials.' });
    return;
  }

  const cleanUser = username.trim();
  const db = getDb();

  // 1. Environment-configured admin takes precedence
  const envAdmin = getEnvAdminCredentials();
  if (envAdmin && cleanUser === envAdmin.username) {
    if (timingSafeStringEqual(password, envAdmin.password)) {
      const token = createAuthSession('admin', 0, cleanUser);
      setSessionCookie(req, res, token);
      addSystemLog('info', 'auth', `Admin '${cleanUser}' signed in.`);
      res.json({
        token,
        user: { id: 0, username: cleanUser, name: 'Administrator', role: 'admin' },
      });
      return;
    }
    verifyPassword(password, DUMMY_HASH);
    res.status(401).json({ error: 'Invalid credentials.' });
    return;
  }

  // 2. Database admin account
  const admin = db
    .prepare('SELECT id, username, password_hash FROM admins WHERE username = ?')
    .get(cleanUser) as { id: number; username: string; password_hash: string } | undefined;

  if (admin) {
    if (!verifyPassword(password, admin.password_hash)) {
      res.status(401).json({ error: 'Invalid credentials.' });
      return;
    }
    const token = createAuthSession('admin', admin.id, admin.username);
    setSessionCookie(req, res, token);
    addSystemLog('info', 'auth', `Admin '${admin.username}' signed in.`);
    res.json({
      token,
      user: { id: admin.id, username: admin.username, name: 'Administrator', role: 'admin' },
    });
    return;
  }

  // 3. Client portal account
  const client = db
    .prepare('SELECT * FROM users WHERE username = ?')
    .get(cleanUser) as any;

  if (client && verifyPassword(password, client.password_hash)) {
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

  // Constant-time padding when account does not exist
  if (!client) {
    verifyPassword(password, DUMMY_HASH);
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

  const group = client.group_id
    ? (db.prepare('SELECT * FROM groups WHERE id = ?').get(client.group_id) as any)
    : null;
  const serverIds: number[] = group ? JSON.parse(group.server_ids || '[]') : [];

  const allServers = db.prepare(`
    SELECT id, name, ip, location, mode, ssh_port, dropbear_port, ws_port, stunnel_port, udpgw_port,
           enable_dropbear, enable_ws, enable_stunnel, enable_udpgw, custom_config, status, latency_ms, services_status
    FROM servers
  `).all() as any[];

  const assignedServers = allServers
    .filter(s => serverIds.includes(s.id))
    .map(s => ({
      id: s.id,
      name: s.name,
      ip: s.ip,
      location: s.location,
      mode: s.mode,
      sshPort: s.ssh_port,
      dropbearPort: s.dropbear_port,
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
      servicesStatus: JSON.parse(s.services_status || '{}'),
    }));

  const announcements = db
    .prepare('SELECT * FROM announcements WHERE group_id = ? OR group_id = ? ORDER BY id DESC')
    .all('all', String(client.group_id ?? '')) as any[];

  res.json({
    role: 'client',
    user: {
      id: client.id,
      username: client.username,
      name: client.name,
      role: 'client',
      tunnelPassword: decryptSecret(client.encrypted_tunnel_password),
      groupId: client.group_id,
      groupName: group?.name || null,
      quotaBytes: client.quota_bytes,
      usedBytes: client.used_bytes,
      expiryMode: client.expiry_mode,
      expiryDays: client.expiry_days,
      expiresAt: client.expires_at,
      firstConnectedAt: client.first_connected_at,
      maxConnections: client.max_connections,
      enableUdpGw: Boolean(client.enable_udpgw),
      status: client.status,
      subToken: client.sub_token,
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
  });
});

// Admin password change (revokes all other active admin sessions automatically)
router.post('/change-password', requireAdmin, (req, res) => {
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

  if (!admin || !verifyPassword(String(currentPassword || ''), admin.password_hash)) {
    res.status(401).json({ error: 'Current password is incorrect.' });
    return;
  }

  db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), admin.id);
  db.prepare("DELETE FROM auth_sessions WHERE role = 'admin' AND subject_id = ? AND token != ?").run(
    admin.id,
    req.auth!.tokenHash
  );
  addSystemLog('info', 'auth', `Admin '${admin.username}' updated password and revoked other sessions.`);
  res.json({ success: true });
});

export default router;
