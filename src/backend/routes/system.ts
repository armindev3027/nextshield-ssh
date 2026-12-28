import { Router } from 'express';
import { addSystemLog, getAllSettings, getDb, getPublicBranding, runInTransaction } from '../db';
import { isVaultSecretConfigured, tryDecryptSecret } from '../crypto';
import { INTERNAL_SETTING_KEYS, validateAndNormalizeBackupPayload } from '../domain/backup';
import { buildRestoreReconcilePlan } from '../domain/restoreReconcile';
import { isValidIpAddress, sanitizeSafeContactUrl, sanitizeText } from '../validators';
import { requireAdmin } from '../middleware/auth';
import { nodeExecutor, ServerRecord } from '../services/NodeExecutor';
import { processPendingSyncQueue } from '../services/SyncQueue';
import { invalidateTrafficSampleState } from '../services/Traffic';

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
    const unconfirmedRestrictions = (
      db.prepare(
        "SELECT COUNT(*) as cnt FROM users WHERE enforcement_status != '' AND enforcement_status != 'confirmed'"
      ).get() as { cnt: number }
    ).cnt;
    const nodeCapabilityWarnings = (
      db.prepare(
        "SELECT COUNT(*) as cnt FROM servers WHERE dropbear_compat = 'unreliable' OR dropbear_compat = 'incomplete' OR (enable_dropbear = 1 AND (dropbear_compat IS NULL OR dropbear_compat = '' OR dropbear_compat = 'unknown'))"
      ).get() as { cnt: number }
    ).cnt;
    const incompleteNodeCounters = (
      db.prepare(
        "SELECT COUNT(*) as cnt FROM servers WHERE sessions_status = 'incomplete' OR traffic_status = 'incomplete'"
      ).get() as { cnt: number }
    ).cnt;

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
      unconfirmedRestrictions,
      nodeCapabilityWarnings,
      incompleteNodeCounters,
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
  const branding = getPublicBranding(raw);
  res.json({
    ...branding,
    securityAntiBruteforce: raw.securityAntiBruteforce !== 'false',
    securityDisableRootPassword: raw.securityDisableRootPassword === 'true',
    securityEnforceNoLoginShell: true,
    defaultMaxConnections: Number(raw.defaultMaxConnections || 2),
    sshBanner: raw.sshBanner || '',
    renewalUrl: raw.renewalUrl || '',
  });
});

router.put('/settings', requireAdmin, (req, res) => {
  const body = req.body || {};
  const rawRenewalUrl = body.renewalUrl !== undefined ? String(body.renewalUrl || '').trim() : undefined;
  if (rawRenewalUrl !== undefined && rawRenewalUrl !== '' && !sanitizeSafeContactUrl(rawRenewalUrl)) {
    res.status(400).json({ error: 'Renewal / support link must be a valid https://, http://, tg:// URL or @username.' });
    return;
  }
  const allowedKeys: Record<string, string> = {
    panelName: sanitizeText(body.panelName, 60),
    panelSubtitle: sanitizeText(body.panelSubtitle, 120),
    panelNameFa: sanitizeText(body.panelNameFa, 60),
    panelSubtitleFa: sanitizeText(body.panelSubtitleFa, 120),
    primaryColor: /^#[0-9a-fA-F]{6}$/.test(String(body.primaryColor || '')) ? body.primaryColor : '#10b981',
    defaultLanguage: body.defaultLanguage === 'en' ? 'en' : 'fa',
    defaultMaxConnections: String(Math.max(1, Math.min(50, Math.floor(Number(body.defaultMaxConnections) || 2)))),
    sshBanner: sanitizeText(body.sshBanner, 240),
    renewalUrl: rawRenewalUrl !== undefined ? sanitizeSafeContactUrl(rawRenewalUrl) : '',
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

  const cleanIp = ip.trim();
  const execRes = await nodeExecutor.banIp(server, cleanIp);
  if (!execRes.ok) {
    addSystemLog('error', 'security', `Failed to ban IP ${cleanIp} on ${server.name}: ${execRes.stderr || 'Command failed'}`);
    res.status(502).json({ error: execRes.stderr || 'Failed to apply IP ban on target node.' });
    return;
  }

  const now = new Date().toISOString();
  db.prepare('INSERT OR REPLACE INTO banned_ips (server_id, ip, reason, banned_at) VALUES (?, ?, ?, ?)').run(
    srvId,
    cleanIp,
    sanitizeText(reason, 120),
    now
  );
  addSystemLog('warn', 'security', `Blocked IP ${cleanIp} on ${server.name}.`);
  res.status(201).json({ success: true, sandbox: execRes.sandbox });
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
    const unbanRes = await nodeExecutor.unbanIp(server, ban.ip);
    if (!unbanRes.ok) {
      addSystemLog('error', 'security', `Failed to unban IP ${ban.ip} on ${server.name}: ${unbanRes.stderr || 'Command failed'}`);
      res.status(502).json({ error: unbanRes.stderr || 'Failed to unban IP on target node.' });
      return;
    }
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

// Export structured database backup (JSON — excludes internal cryptographic keys)
router.get('/backup/export', requireAdmin, (_req, res) => {
  try {
    const db = getDb();
    const allSettings = db.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>;
    const safeSettings = allSettings.filter(st => !INTERNAL_SETTING_KEYS.has(st.key));
    const payload = {
      schemaVersion: 2,
      exportedAt: new Date().toISOString(),
      settings: safeSettings,
      groups: db.prepare('SELECT * FROM groups').all(),
      servers: db.prepare('SELECT * FROM servers').all(),
      users: db.prepare('SELECT * FROM users').all(),
      plans: db.prepare('SELECT * FROM plans').all(),
      announcements: db.prepare('SELECT * FROM announcements').all(),
    };
    addSystemLog('info', 'backup', 'Administrator exported panel database backup.');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="nextshield-backup-${new Date().toISOString().slice(0, 10)}.json"`
    );
    res.json(payload);
  } catch (err) {
    console.error('[Backup Export]', err);
    res.status(500).json({ error: 'Backup export failed' });
  }
});

// Restore structured database backup atomically with strict schema & JSON validation
router.post('/backup/restore', requireAdmin, async (req, res) => {
  const validation = validateAndNormalizeBackupPayload(req.body);
  if ('error' in validation) {
    res.status(400).json({ error: validation.error });
    return;
  }
  const { servers, groups, users, plans, announcements, settings } = validation.data;

  const db = getDb();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  // Compute the difference between the live panel state and the restored snapshot
  // using real account/node identities, before touching any database row.
  const currentServers = db.prepare('SELECT * FROM servers').all() as unknown as ServerRecord[];
  const currentGroups = db.prepare('SELECT id, server_ids FROM groups').all() as any[];
  const currentUsers = db.prepare('SELECT * FROM users').all() as any[];
  const currentQueue = db.prepare('SELECT * FROM node_sync_queue ORDER BY id ASC').all() as any[];

  const plan = buildRestoreReconcilePlan({
    nowMs,
    currentServers,
    currentGroups,
    currentUsers,
    currentQueue,
    restoredServers: servers,
    restoredGroups: groups,
    restoredUsers: users,
  });

  if (plan.blockers.length > 0) {
    addSystemLog(
      'warn',
      'backup',
      `Backup restore stopped before replacing data: ${plan.blockers.length} unresolved node/account reconciliation issue(s).`
    );
    res.status(409).json({
      error: plan.blockers[0],
      blockers: plan.blockers,
      warnings: plan.warnings,
    });
    return;
  }

  const warnings = [...plan.warnings];
  const restoredUsersByName = new Map(users.map(u => [String(u.username), u]));
  for (const decision of plan.decisions) {
    if (decision.action === 'sync_user') {
      const restoredUser = restoredUsersByName.get(decision.username);
      const decrypted = restoredUser
        ? tryDecryptSecret(restoredUser.encrypted_tunnel_password)
        : { ok: false as const, value: '' };
      if (!restoredUser || !decrypted.ok || !decrypted.value) {
        warnings.push(
          `Queued pending sync for '${decision.username}' on node '${decision.restoredServerName}': restored tunnel password is missing or cannot be decrypted.`
        );
        continue;
      }
    }
  }

  // Every sync restriction/update decision is persisted in the same transaction as
  // the restore itself; network execution only starts after that transaction commits.
  const finalJobs = new Map<
    string,
    {
      restoredServerId: number;
      action: string;
      username: string;
      userId: number | null;
      attempts: number;
      lastError: string;
      nextRetryAt: string;
      createdAt: string;
    }
  >();
  for (const job of plan.preservedJobs) {
    finalJobs.set(`${job.restoredServerId}|${job.username}`, {
      restoredServerId: job.restoredServerId,
      action: job.action,
      username: job.username,
      userId: restoredUsersByName.get(job.username)?.id ?? null,
      attempts: job.attempts,
      lastError: String(job.last_error || '').slice(0, 240),
      nextRetryAt: job.next_retry_at,
      createdAt: job.created_at,
    });
  }
  for (const decision of plan.decisions) {
    finalJobs.set(`${decision.restoredServerId}|${decision.username}`, {
      restoredServerId: decision.restoredServerId,
      action: decision.action,
      username: decision.username,
      userId: restoredUsersByName.get(decision.username)?.id ?? null,
      attempts: 0,
      lastError: '',
      nextRetryAt: nowIso,
      createdAt: nowIso,
    });
  }

  try {
    runInTransaction(() => {
      db.exec(
        'DELETE FROM node_enrollments; DELETE FROM node_sync_queue; DELETE FROM usage_checkpoints; DELETE FROM banned_ips; DELETE FROM sessions; DELETE FROM plans; DELETE FROM users; DELETE FROM groups; DELETE FROM servers; DELETE FROM announcements;'
      );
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
          custom_config, status, services_status, stats_history, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const s of servers) {
        insSrv.run(
          s.id,
          s.name,
          s.ip,
          s.location,
          s.mode,
          s.ssh_port,
          s.dropbear_port,
          s.ws_port,
          s.stunnel_port,
          s.udpgw_port,
          s.enable_dropbear,
          s.enable_ws,
          s.enable_stunnel,
          s.enable_udpgw,
          s.ssh_username,
          s.auth_type,
          s.encrypted_secret,
          s.host_fingerprint,
          s.os_info,
          s.latency_ms,
          s.custom_config,
          s.status,
          s.services_status,
          s.stats_history,
          s.created_at
        );
      }

      const insGrp = db.prepare('INSERT INTO groups (id, name, description, server_ids, created_at) VALUES (?, ?, ?, ?, ?)');
      for (const g of groups) {
        insGrp.run(g.id, g.name, g.description, g.server_ids, g.created_at);
      }

      const insUser = db.prepare(`
        INSERT INTO users (
          id, username, name, password_hash, encrypted_tunnel_password, group_id,
          quota_bytes, used_bytes, expiry_mode, expiry_days, expires_at, first_connected_at,
          max_connections, enable_udpgw, status, note, sub_token, sub_enabled, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const u of users) {
        insUser.run(
          u.id,
          u.username,
          u.name,
          u.password_hash,
          u.encrypted_tunnel_password,
          u.group_id,
          u.quota_bytes,
          u.used_bytes,
          u.expiry_mode,
          u.expiry_days,
          u.expires_at,
          u.first_connected_at,
          u.max_connections,
          u.enable_udpgw,
          u.status,
          u.note,
          u.sub_token,
          u.sub_enabled,
          u.created_at
        );
      }

      const insPlan = db.prepare(`
        INSERT INTO plans (
          id, name, description, group_id, quota_bytes, expiry_mode, expiry_days,
          max_connections, enable_udpgw, price, currency, is_public, is_active, sort_order, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const p of plans) {
        insPlan.run(
          p.id,
          p.name,
          p.description,
          p.group_id,
          p.quota_bytes,
          p.expiry_mode,
          p.expiry_days,
          p.max_connections,
          p.enable_udpgw,
          p.price,
          p.currency,
          p.is_public,
          p.is_active,
          p.sort_order,
          p.created_at
        );
      }

      const insAnn = db.prepare('INSERT INTO announcements (title, message, type, group_id, created_at) VALUES (?, ?, ?, ?, ?)');
      for (const a of announcements) {
        insAnn.run(a.title, a.message, a.type, a.group_id, a.created_at);
      }

      // Do not re-charge historical node counters after restoring account totals.
      db.exec(`
        INSERT OR IGNORE INTO usage_checkpoints (server_id,user_id,source,boot,bytes)
        SELECT srv.id, u.id, sources.source, 'baseline', 0 FROM users u
        JOIN groups g ON g.id=u.group_id
        JOIN json_each(g.server_ids) ids
        JOIN servers srv ON srv.id=ids.value
        CROSS JOIN (SELECT 'rx' AS source UNION ALL SELECT 'tx4' UNION ALL SELECT 'tx6') sources
      `);

      const insQueue = db.prepare(`
        INSERT INTO node_sync_queue (server_id, action, user_id, username, attempts, last_error, next_retry_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const job of finalJobs.values()) {
        insQueue.run(
          job.restoredServerId,
          job.action,
          job.userId,
          job.username,
          job.attempts,
          job.lastError,
          job.nextRetryAt,
          job.createdAt
        );
      }

      const upsertSet = db.prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      );
      for (const st of settings) {
        upsertSet.run(st.key, st.value);
      }
    });

    nodeExecutor.disposeAll();
    invalidateTrafficSampleState();
    addSystemLog('warn', 'backup', `Restored backup (${servers.length} nodes, ${users.length} users).`);

    // Network reconciliation runs strictly after the restore transaction has committed.
    let syncReport: Record<string, unknown>;
    try {
      if (finalJobs.size > 0) {
        const syncResult = await processPendingSyncQueue(false);
        const remaining = syncResult.remaining;
        syncReport = {
          status: remaining === 0 ? 'complete' : 'pending',
          complete: remaining === 0,
          plannedJobs: plan.decisions.length,
          preservedJobs: plan.preservedJobs.length,
          totalJobs: finalJobs.size,
          processed: syncResult.processed,
          succeeded: syncResult.succeeded,
          remaining,
          warnings,
        };
      } else {
        syncReport = {
          status: 'complete',
          complete: true,
          plannedJobs: 0,
          preservedJobs: 0,
          totalJobs: 0,
          processed: 0,
          succeeded: 0,
          remaining: (db.prepare('SELECT COUNT(*) AS cnt FROM node_sync_queue').get() as { cnt: number }).cnt,
          warnings,
        };
      }
    } catch (syncErr: any) {
      console.error('[Backup Restore Sync]', syncErr);
      const remaining = (db.prepare('SELECT COUNT(*) AS cnt FROM node_sync_queue').get() as { cnt: number }).cnt;
      syncReport = {
        status: 'pending',
        complete: false,
        plannedJobs: plan.decisions.length,
        preservedJobs: plan.preservedJobs.length,
        totalJobs: finalJobs.size,
        processed: 0,
        succeeded: 0,
        remaining,
        warnings,
        error: 'Sync execution failed after restore; pending jobs remain queued for automatic retry.',
      };
    }

    addSystemLog(
      'info',
      'backup',
      `Post-restore sync status: ${String(syncReport.status)} (${String(syncReport.succeeded)} succeeded, ${String(syncReport.remaining)} remaining).`
    );

    res.json({
      success: true,
      restored: { servers: servers.length, users: users.length, groups: groups.length },
      sync: syncReport,
      warnings,
    });
  } catch (err) {
    console.error('[Backup Restore]', err);
    res.status(500).json({ error: 'Failed to restore backup. No changes were applied.' });
  }
});

export default router;
