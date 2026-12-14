import { Router } from 'express';
import { addSystemLog, getAllSettings, getDb, runInTransaction } from '../db';
import { isVaultSecretConfigured } from '../crypto';
import { isDisallowedRemoteHost, isValidHost, isValidIpAddress, isValidLinuxUsername, sanitizeText } from '../validators';
import { requireAdmin } from '../middleware/auth';
import { nodeExecutor, ServerRecord } from '../services/NodeExecutor';

const router = Router();

// Dashboard aggregated overview
router.get('/overview', requireAdmin, (_req, res) => {
  try {
    const db = getDb();
    const servers = db.prepare('SELECT id, name, status, cpu_usage, ram_usage, mode FROM servers').all() as any[];
    const users = db.prepare('SELECT id, username, name, quota_bytes, used_bytes, expires_at, expiry_mode, status FROM users').all() as any[];
    const sessionsCount = (db.prepare('SELECT COUNT(*) as cnt FROM sessions').get() as { cnt: number }).cnt;
    const errorLogsCount = (db.prepare("SELECT COUNT(*) as cnt FROM logs WHERE level = 'error'").get() as { cnt: number }).cnt;
    const pendingSyncCount = (db.prepare('SELECT COUNT(*) as cnt FROM node_sync_queue').get() as { cnt: number }).cnt;

    const now = Date.now();
    const threeDaysMs = 3 * 24 * 60 * 60 * 1000;

    let totalUsedBytes = 0;
    let totalQuotaBytes = 0;
    let activeUsers = 0;
    const expiringSoon: any[] = [];
    const nearQuota: any[] = [];

    for (const u of users) {
      totalUsedBytes += Number(u.used_bytes || 0);
      totalQuotaBytes += Number(u.quota_bytes || 0);
      const isExpired = u.expires_at && new Date(u.expires_at).getTime() <= now;
      const isOverQuota = u.quota_bytes > 0 && u.used_bytes >= u.quota_bytes;
      if (u.status === 'active' && !isExpired && !isOverQuota) activeUsers += 1;

      if (u.expires_at) {
        const diff = new Date(u.expires_at).getTime() - now;
        if (diff > 0 && diff <= threeDaysMs) {
          expiringSoon.push({
            id: u.id,
            username: u.username,
            name: u.name,
            expiresAt: u.expires_at,
          });
        }
      }

      if (u.quota_bytes > 0 && u.used_bytes / u.quota_bytes >= 0.8) {
        nearQuota.push({
          id: u.id,
          username: u.username,
          name: u.name,
          usedBytes: u.used_bytes,
          quotaBytes: u.quota_bytes,
        });
      }
    }

    res.json({
      hostExecutionEnabled: nodeExecutor.isHostExecutionEnabled(),
      vaultSecretConfigured: isVaultSecretConfigured(),
      pendingSyncCount,
      totalServers: servers.length,
      onlineServers: servers.filter(s => s.status === 'online').length,
      totalUsers: users.length,
      activeUsers,
      liveSessions: sessionsCount,
      recentErrors: errorLogsCount,
      totalUsedBytes,
      totalQuotaBytes,
      expiringSoon: expiringSoon.slice(0, 6),
      nearQuota: nearQuota.slice(0, 6),
    });
  } catch (err) {
    console.error('[GET /api/system/overview]', err);
    res.status(500).json({ error: 'Failed to load system overview' });
  }
});

// Audit logs
router.get('/logs', requireAdmin, (req, res) => {
  const db = getDb();
  const level = String(req.query.level || 'all');
  const rows =
    level === 'info' || level === 'warn' || level === 'error'
      ? db.prepare('SELECT * FROM logs WHERE level = ? ORDER BY id DESC LIMIT 200').all(level)
      : db.prepare('SELECT * FROM logs ORDER BY id DESC LIMIT 200').all();
  res.json(rows);
});

router.delete('/logs', requireAdmin, (_req, res) => {
  const db = getDb();
  db.exec('DELETE FROM logs');
  addSystemLog('info', 'system', 'Audit logs cleared by administrator.');
  res.json({ success: true });
});

// Settings
router.get('/settings', requireAdmin, (_req, res) => {
  const raw = getAllSettings();
  res.json({
    panelName: raw.panelName || 'NextShield SSH',
    panelSubtitle: raw.panelSubtitle || 'Ubuntu SSH Tunnel & Node Control Plane',
    panelNameFa: raw.panelNameFa || 'نکسوس کانکت',
    panelSubtitleFa: raw.panelSubtitleFa || 'پنل مدیریت متمرکز سرورها و تونل‌های SSH',
    primaryColor: raw.primaryColor || '#10b981',
    defaultLanguage: raw.defaultLanguage === 'en' ? 'en' : 'fa',
    securityAntiBruteforce: raw.securityAntiBruteforce !== 'false',
    securityDisableRootPassword: raw.securityDisableRootPassword === 'true',
    securityEnforceNoLoginShell: true,
    defaultMaxConnections: Number(raw.defaultMaxConnections || 2),
    sshBanner: raw.sshBanner || '',
  });
});

router.put('/settings', requireAdmin, (req, res) => {
  const body = req.body || {};
  const allowedKeys: Record<string, string> = {
    panelName: sanitizeText(body.panelName, 60),
    panelSubtitle: sanitizeText(body.panelSubtitle, 120),
    panelNameFa: sanitizeText(body.panelNameFa, 60),
    panelSubtitleFa: sanitizeText(body.panelSubtitleFa, 120),
    primaryColor: /^#[0-9a-fA-F]{6}$/.test(String(body.primaryColor || '')) ? body.primaryColor : '#10b981',
    defaultLanguage: body.defaultLanguage === 'en' ? 'en' : 'fa',
    defaultMaxConnections: String(Math.max(1, Math.min(50, Math.floor(Number(body.defaultMaxConnections) || 2)))),
    sshBanner: sanitizeText(body.sshBanner, 240),
  };

  const db = getDb();
  const upsert = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  for (const [k, v] of Object.entries(allowedKeys)) {
    if (body[k] !== undefined) upsert.run(k, v);
  }

  addSystemLog('info', 'settings', 'Panel settings updated.');
  res.json({ success: true });
});

// Announcements
router.get('/announcements', requireAdmin, (_req, res) => {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM announcements ORDER BY id DESC').all() as any[];
  res.json(
    rows.map(r => ({
      id: r.id,
      title: r.title,
      message: r.message,
      type: r.type,
      groupId: r.group_id,
      createdAt: r.created_at,
    }))
  );
});

router.post('/announcements', requireAdmin, (req, res) => {
  const { title, message, type = 'info', groupId = 'all' } = req.body || {};
  const cleanTitle = sanitizeText(title, 120);
  const cleanMsg = sanitizeText(message, 600);
  if (!cleanTitle || !cleanMsg) {
    res.status(400).json({ error: 'Title and message are required.' });
    return;
  }
  const safeType = type === 'warning' || type === 'danger' ? type : 'info';
  const db = getDb();
  const now = new Date().toISOString();
  const result = db
    .prepare('INSERT INTO announcements (title, message, type, group_id, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(cleanTitle, cleanMsg, safeType, String(groupId || 'all'), now);

  res.status(201).json({
    announcement: {
      id: Number(result.lastInsertRowid),
      title: cleanTitle,
      message: cleanMsg,
      type: safeType,
      groupId: String(groupId || 'all'),
      createdAt: now,
    },
  });
});

router.delete('/announcements/:id', requireAdmin, (req, res) => {
  const db = getDb();
  db.prepare('DELETE FROM announcements WHERE id = ?').run(Number(req.params.id));
  res.json({ success: true });
});

// Security / Fail2Ban management
router.get('/security/bans', requireAdmin, (_req, res) => {
  const db = getDb();
  const rows = db
    .prepare(`
      SELECT b.*, s.name as server_name
      FROM banned_ips b
      LEFT JOIN servers s ON s.id = b.server_id
      ORDER BY b.id DESC
    `)
    .all() as any[];
  res.json(
    rows.map(r => ({
      id: r.id,
      serverId: r.server_id,
      serverName: r.server_name || `Node #${r.server_id}`,
      ip: r.ip,
      reason: r.reason,
      bannedAt: r.banned_at,
    }))
  );
});

router.post('/security/bans', requireAdmin, async (req, res) => {
  const { serverId, ip, reason = 'Manual block by admin' } = req.body || {};
  if (!isValidIpAddress(ip)) {
    res.status(400).json({ error: 'Valid IPv4 or IPv6 address is required.' });
    return;
  }
  const db = getDb();
  const srvId = Number(serverId);
  const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(srvId) as unknown as ServerRecord | undefined;
  if (!server) {
    res.status(404).json({ error: 'Target server not found.' });
    return;
  }

  await nodeExecutor.run(server, `fail2ban-client set sshd banip ${ip.trim()} || true`);
  const now = new Date().toISOString();
  db.prepare('INSERT OR REPLACE INTO banned_ips (server_id, ip, reason, banned_at) VALUES (?, ?, ?, ?)').run(
    srvId,
    ip.trim(),
    sanitizeText(reason, 120),
    now
  );
  addSystemLog('warn', 'security', `Blocked IP ${ip.trim()} on ${server.name}.`);
  res.status(201).json({ success: true });
});

router.delete('/security/bans/:id', requireAdmin, async (req, res) => {
  const banId = Number(req.params.id);
  const db = getDb();
  const ban = db.prepare('SELECT * FROM banned_ips WHERE id = ?').get(banId) as any;
  if (!ban) {
    res.status(404).json({ error: 'Ban record not found' });
    return;
  }
  const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(ban.server_id) as unknown as ServerRecord | undefined;
  if (server && isValidIpAddress(ban.ip)) {
    await nodeExecutor.unbanIp(server, ban.ip);
  }
  db.prepare('DELETE FROM banned_ips WHERE id = ?').run(banId);
  addSystemLog('info', 'security', `Unbanned IP ${ban.ip}.`);
  res.json({ success: true });
});

router.post('/security/apply', requireAdmin, async (req, res) => {
  const antiBruteforce = Boolean(req.body?.antiBruteforce);
  const disableRootPassword = Boolean(req.body?.disableRootPassword);

  const db = getDb();
  const upsert = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  upsert.run('securityAntiBruteforce', String(antiBruteforce));
  upsert.run('securityDisableRootPassword', String(disableRootPassword));

  const servers = db.prepare('SELECT * FROM servers').all() as unknown as ServerRecord[];
  const results = await Promise.all(
    servers.map(srv =>
      nodeExecutor.applySecurityPolicy(srv, { antiBruteforce, disableRootPassword })
    )
  );

  addSystemLog('info', 'security', `Applied SSH security policy across ${servers.length} node(s).`);
  res.json({ success: true, appliedCount: results.filter(r => r.ok).length });
});

// Export structured database backup (JSON)
router.get('/backup/export', requireAdmin, (_req, res) => {
  try {
    const db = getDb();
    const payload = {
      schemaVersion: 2,
      exportedAt: new Date().toISOString(),
      settings: db.prepare('SELECT key, value FROM settings').all(),
      groups: db.prepare('SELECT * FROM groups').all(),
      servers: db.prepare('SELECT * FROM servers').all(),
      users: db.prepare('SELECT * FROM users').all(),
      announcements: db.prepare('SELECT * FROM announcements').all(),
    };
    addSystemLog('info', 'backup', 'Administrator exported panel database backup.');
    res.setHeader('Content-Disposition', `attachment; filename="nexus-backup-${new Date().toISOString().slice(0, 10)}.json"`);
    res.json(payload);
  } catch (err) {
    console.error('[Backup Export]', err);
    res.status(500).json({ error: 'Backup export failed' });
  }
});

// Restore structured database backup atomically
router.post('/backup/restore', requireAdmin, (req, res) => {
  const backup = req.body;
  if (
    !backup ||
    typeof backup !== 'object' ||
    backup.schemaVersion !== 2 ||
    !Array.isArray(backup.servers) ||
    !Array.isArray(backup.groups) ||
    !Array.isArray(backup.users)
  ) {
    res.status(400).json({ error: 'Invalid backup file format or incompatible schema version.' });
    return;
  }

  for (const s of backup.servers) {
    if (!s || typeof s !== 'object') {
      res.status(400).json({ error: 'Invalid server entry in backup payload.' });
      return;
    }
    const cleanIp = sanitizeText(s.ip, 253);
    const isLocal = s.mode === 'local';
    if (!isValidHost(cleanIp) || (!isLocal && isDisallowedRemoteHost(cleanIp))) {
      res.status(400).json({ error: `Invalid or disallowed server host in backup: ${cleanIp || '(empty)'}` });
      return;
    }
  }

  for (const u of backup.users) {
    if (!u || typeof u !== 'object') {
      res.status(400).json({ error: 'Invalid user entry in backup payload.' });
      return;
    }
    const cleanUsername = sanitizeText(u.username, 32);
    if (!isValidLinuxUsername(cleanUsername)) {
      res.status(400).json({ error: `Invalid username in backup: ${cleanUsername || '(empty)'}` });
      return;
    }
  }

  const db = getDb();
  try {
    runInTransaction(() => {
      db.exec('DELETE FROM node_sync_queue; DELETE FROM banned_ips; DELETE FROM sessions; DELETE FROM users; DELETE FROM groups; DELETE FROM servers; DELETE FROM announcements;');
      if (req.auth?.tokenHash) {
        db.prepare('DELETE FROM auth_sessions WHERE token != ?').run(req.auth.tokenHash);
      } else {
        db.exec('DELETE FROM auth_sessions;');
      }

      const insSrv = db.prepare(`
        INSERT INTO servers (
          id, name, ip, location, mode, ssh_port, dropbear_port, ws_port, stunnel_port, udpgw_port,
          enable_dropbear, enable_ws, enable_stunnel, enable_udpgw,
          ssh_username, auth_type, encrypted_secret, host_fingerprint, os_info, latency_ms,
          custom_config, status, services_status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const s of backup.servers) {
        insSrv.run(
          Number(s.id),
          sanitizeText(s.name, 80),
          sanitizeText(s.ip, 253),
          sanitizeText(s.location || 'Primary', 40),
          s.mode === 'local' ? 'local' : 'remote',
          Number(s.ssh_port || 22),
          Number(s.dropbear_port || 443),
          Number(s.ws_port || 80),
          Number(s.stunnel_port || 444),
          Number(s.udpgw_port || 7300),
          s.enable_dropbear ? 1 : 0,
          s.enable_ws ? 1 : 0,
          s.enable_stunnel ? 1 : 0,
          s.enable_udpgw ? 1 : 0,
          sanitizeText(s.ssh_username || 'root', 32),
          s.auth_type || 'local',
          String(s.encrypted_secret || ''),
          sanitizeText(s.host_fingerprint || '', 120),
          sanitizeText(s.os_info || '', 100),
          Number(s.latency_ms || 0),
          sanitizeText(s.custom_config || '', 2000),
          s.status || 'online',
          typeof s.services_status === 'string' ? s.services_status : '{}',
          s.created_at || new Date().toISOString()
        );
      }

      const insGrp = db.prepare('INSERT INTO groups (id, name, description, server_ids, created_at) VALUES (?, ?, ?, ?, ?)');
      for (const g of backup.groups) {
        insGrp.run(
          Number(g.id),
          sanitizeText(g.name, 80),
          sanitizeText(g.description || '', 200),
          typeof g.server_ids === 'string' ? g.server_ids : JSON.stringify(g.server_ids || []),
          g.created_at || new Date().toISOString()
        );
      }

      const insUser = db.prepare(`
        INSERT INTO users (
          id, username, name, password_hash, encrypted_tunnel_password, group_id,
          quota_bytes, used_bytes, expiry_mode, expiry_days, expires_at, first_connected_at,
          max_connections, enable_udpgw, status, note, sub_token, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const u of backup.users) {
        insUser.run(
          Number(u.id),
          sanitizeText(u.username, 32),
          sanitizeText(u.name, 80),
          String(u.password_hash || ''),
          String(u.encrypted_tunnel_password || ''),
          u.group_id ? Number(u.group_id) : null,
          Number(u.quota_bytes || 0),
          Number(u.used_bytes || 0),
          u.expiry_mode === 'first_connect' ? 'first_connect' : 'fixed',
          Number(u.expiry_days || 30),
          u.expires_at || null,
          u.first_connected_at || null,
          Number(u.max_connections || 2),
          u.enable_udpgw ? 1 : 0,
          u.status || 'active',
          sanitizeText(u.note || '', 200),
          String(u.sub_token || ''),
          u.created_at || new Date().toISOString()
        );
      }

      if (Array.isArray(backup.announcements)) {
        const insAnn = db.prepare('INSERT INTO announcements (title, message, type, group_id, created_at) VALUES (?, ?, ?, ?, ?)');
        for (const a of backup.announcements) {
          insAnn.run(
            sanitizeText(a.title, 120),
            sanitizeText(a.message, 600),
            a.type || 'info',
            String(a.group_id || 'all'),
            a.created_at || new Date().toISOString()
          );
        }
      }

      if (Array.isArray(backup.settings)) {
        const upsertSet = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
        for (const st of backup.settings) {
          if (typeof st.key === 'string' && typeof st.value === 'string') {
            upsertSet.run(sanitizeText(st.key, 64), sanitizeText(st.value, 500));
          }
        }
      }
    });

    nodeExecutor.disposeAll();
    addSystemLog('warn', 'backup', `Restored backup (${backup.servers.length} nodes, ${backup.users.length} users).`);
    res.json({ success: true, restored: { servers: backup.servers.length, users: backup.users.length, groups: backup.groups.length } });
  } catch (err) {
    console.error('[Backup Restore]', err);
    res.status(500).json({ error: 'Failed to restore backup.' });
  }
});

export default router;
