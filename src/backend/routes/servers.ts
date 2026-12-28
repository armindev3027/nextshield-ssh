import { Request, Router } from 'express';
import fs from 'fs';
import net from 'net';
import path from 'path';
import { getConfig } from '../config';
import {
  addSystemLog,
  getDb,
  getOrCreateControlPlaneKey,
  resolveValidGroupId,
  runInTransaction,
  saveControlPlaneKey,
} from '../db';
import {
  CONTROL_PLANE_KEY_COMMENT,
  encryptSecret,
  generateEd25519SshKeyPair,
  generateSecureToken,
  sha256Hex,
  tryDecryptSecret,
} from '../crypto';
import {
  isActionSupportedForProtocol,
  isDisallowedRemoteHost,
  isPrivateOrLoopbackIp,
  isValidFingerprint,
  isValidHost,
  isValidPort,
  isValidProtocol,
  isValidProtocolAction,
  safeParseJsonArray,
  safeParseJsonObject,
  safeParseNumberArray,
  sanitizeText,
} from '../validators';
import { createRateLimiter, requireAdmin } from '../middleware/auth';
import { BatchSyncUserSpec, shouldUserBeLocked } from '../domain/rules';
import { nodeExecutor, runWithConcurrency, ServerRecord } from '../services/NodeExecutor';
import {
  enqueuePoolUsersForNewServer,
  executeBatchUserSyncAcrossServers,
  processPendingSyncQueue,
} from '../services/SyncQueue';

const router = Router();

const enrollLimiter = createRateLimiter({
  maxRequests: 40,
  windowMs: 15 * 60 * 1000,
  message: 'Too many enrollment requests. Try again shortly.',
});

function isValidEnrollToken(token: unknown): token is string {
  return typeof token === 'string' && /^[a-f0-9]{48,128}$/.test(token);
}

function buildInitialServicesStatus(flags: {
  enableDropbear: boolean;
  enableWs: boolean;
  enableStunnel: boolean;
  enableUdpGw: boolean;
}): string {
  return JSON.stringify({
    openssh: 'active',
    dropbear: flags.enableDropbear ? 'active' : 'inactive',
    ws: flags.enableWs ? 'active' : 'inactive',
    stunnel: flags.enableStunnel ? 'active' : 'inactive',
    udpgw: flags.enableUdpGw ? 'active' : 'inactive',
    fail2ban: 'active',
  });
}

function resolvePublicOrigin(req: Request): string {
  const config = getConfig();
  if (config.publicUrl) {
    try {
      return new URL(config.publicUrl).origin;
    } catch {
      // fall through to request origin
    }
  }
  const proto = req.protocol === 'https' ? 'https' : 'http';
  const hostHeader = String((typeof req.get === 'function' ? req.get('host') : req.headers.host) || 'localhost:3000').trim();
  try {
    return new URL(`${proto}://${hostHeader}`).origin;
  } catch {
    return `${proto}://localhost:3000`;
  }
}

function normalizeClientIp(raw: string | undefined): string {
  return String(raw || '').trim().replace(/^::ffff:/i, '');
}

function extractBodySecret(body: Record<string, any> | undefined): string {
  if (!body) return '';
  for (const key of ['secret', 'privateKey', 'password'] as const) {
    const val = body[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val;
    }
  }
  return '';
}

function getPendingSyncMap(): Map<number, number> {
  const db = getDb();
  const rows = db
    .prepare('SELECT server_id, COUNT(*) as cnt FROM node_sync_queue GROUP BY server_id')
    .all() as Array<{ server_id: number; cnt: number }>;
  const map = new Map<number, number>();
  for (const r of rows) map.set(r.server_id, Number(r.cnt || 0));
  return map;
}

function serializeServer(row: any, pendingSyncCount = 0) {
  return {
    id: row.id,
    name: row.name,
    ip: row.ip,
    location: row.location || 'Primary',
    mode: row.mode as 'local' | 'remote',
    sshPort: row.ssh_port,
    dropbearPort: row.dropbear_port,
    wsPort: row.ws_port,
    stunnelPort: row.stunnel_port,
    udpgwPort: row.udpgw_port,
    enableDropbear: Boolean(row.enable_dropbear),
    enableWs: Boolean(row.enable_ws),
    enableStunnel: Boolean(row.enable_stunnel),
    enableUdpGw: Boolean(row.enable_udpgw),
    sshUsername: row.ssh_username,
    authType: row.auth_type as 'local' | 'managed_key' | 'key' | 'password',
    hasSecret: row.auth_type === 'managed_key' || Boolean(row.encrypted_secret),
    hostFingerprint: row.host_fingerprint || '',
    consecutiveFailures: Number(row.consecutive_failures || 0),
    lastError: row.last_error || '',
    latencyMs: Number(row.latency_ms || 0),
    osInfo: row.os_info || '',
    cooldownUntil: row.cooldown_until || null,
    pendingSyncCount,
    customConfig: row.custom_config || '',
    status: row.status as 'online' | 'offline',
    cpuUsage: Number(row.cpu_usage || 0),
    ramUsage: Number(row.ram_usage || 0),
    diskUsage: Number(row.disk_usage || 0),
    uptime: row.uptime || '',
    networkIn: Number(row.network_in || 0),
    networkOut: Number(row.network_out || 0),
    statsHistory: safeParseJsonArray(row.stats_history),
    servicesStatus: safeParseJsonObject(row.services_status),
    lastCheckedAt: row.last_checked_at,
    sessionsCheckedAt: row.sessions_checked_at || null,
    sessionsStatus: row.sessions_status || '',
    sessionsReason: row.sessions_reason || '',
    trafficCheckedAt: row.traffic_checked_at || null,
    trafficStatus: row.traffic_status || '',
    trafficReason: row.traffic_reason || '',
    dropbearCompat: row.dropbear_compat || '',
    dropbearCompatReason: row.dropbear_compat_reason || '',
    capabilitiesCheckedAt: row.capabilities_checked_at || null,
    createdAt: row.created_at,
  };
}

function loadSetupNodeScriptBase64(): string {
  const scriptPath = path.join(process.cwd(), 'scripts', 'setup-node.sh');
  const content = fs.readFileSync(scriptPath, 'utf8');
  return Buffer.from(content, 'utf8').toString('base64');
}

// ============================================================================
// Control-Plane Managed Ed25519 Key Endpoints
// ============================================================================
router.get('/control-key', requireAdmin, (_req, res) => {
  try {
    const key = getOrCreateControlPlaneKey();
    res.json({
      publicKey: key.publicKey,
      fingerprint: key.fingerprint,
    });
  } catch (err) {
    console.error('[GET /api/servers/control-key]', err);
    res.status(500).json({ error: 'Failed to load control-plane SSH key' });
  }
});

router.post('/control-key/rotate', requireAdmin, async (_req, res) => {
  try {
    const db = getDb();
    const oldKey = getOrCreateControlPlaneKey();
    const generated = generateEd25519SshKeyPair(CONTROL_PLANE_KEY_COMMENT);
    const managedNodes = db
      .prepare("SELECT * FROM servers WHERE mode = 'remote' AND auth_type = 'managed_key'")
      .all() as unknown as ServerRecord[];

    const updatedNodes: string[] = [];
    const failedNodes: string[] = [];

    // Phase 1: Install new public key onto all reachable managed_key remote nodes while old key is still active
    await runWithConcurrency(managedNodes, 6, async srv => {
      const r = await nodeExecutor.installControlKey(srv, generated.publicKeyOpenSsh);
      if (r.ok) {
        updatedNodes.push(srv.name);
      } else {
        failedNodes.push(srv.name);
      }
    });

    // Save the new keypair & drop existing SSH pool so subsequent connections authenticate with the new key
    const saved = saveControlPlaneKey(generated);
    nodeExecutor.disposeAll();

    // Phase 2: Remove the old public key from nodes that accepted the new key
    if (updatedNodes.length > 0 && oldKey.publicKey && oldKey.publicKey !== saved.publicKey) {
      const targetNodes = managedNodes.filter(n => updatedNodes.includes(n.name));
      await runWithConcurrency(targetNodes, 6, async srv => {
        await nodeExecutor.removeControlKey(srv, oldKey.publicKey);
      });
    }

    addSystemLog(
      failedNodes.length > 0 ? 'warn' : 'info',
      'security',
      `Control-plane Ed25519 SSH key rotated (${saved.fingerprint}). Propagated to ${updatedNodes.length}/${managedNodes.length} managed node(s).`
    );

    res.json({
      publicKey: saved.publicKey,
      fingerprint: saved.fingerprint,
      updatedNodes,
      failedNodes,
    });
  } catch (err) {
    console.error('[POST /api/servers/control-key/rotate]', err);
    res.status(500).json({ error: 'Failed to rotate control-plane SSH key' });
  }
});

// ============================================================================
// Pre-Flight SSH Connection Test (Verify Reachability, Root & Fingerprint)
// ============================================================================
router.post('/test-connection', requireAdmin, async (req, res) => {
  const {
    serverId,
    ip,
    sshPort = 22,
    sshUsername = 'root',
    authType = 'managed_key',
    secret = '',
    expectedFingerprint = '',
  } = req.body || {};

  const cleanIp = String(ip || '').trim();
  if (authType !== 'local' && (!isValidHost(cleanIp) || isDisallowedRemoteHost(cleanIp))) {
    res.status(400).json({ error: 'Valid public or private non-loopback IP/hostname is required.' });
    return;
  }
  if (!isValidPort(sshPort)) {
    res.status(400).json({ error: 'Valid SSH port (1-65535) is required.' });
    return;
  }

  let resolvedSecret = extractBodySecret(req.body) || String(secret || '');
  if (!resolvedSecret && serverId && (authType === 'key' || authType === 'password')) {
    const existing = getDb()
      .prepare('SELECT encrypted_secret FROM servers WHERE id = ?')
      .get(Number(serverId)) as { encrypted_secret?: string } | undefined;
    if (existing?.encrypted_secret) {
      const dec = tryDecryptSecret(existing.encrypted_secret);
      resolvedSecret = dec.ok ? dec.value : '';
    }
  }

  const safeAuth =
    authType === 'local'
      ? 'local'
      : authType === 'managed_key'
      ? 'managed_key'
      : authType === 'password'
      ? 'password'
      : 'key';

  if ((safeAuth === 'password' || safeAuth === 'key') && !resolvedSecret.trim()) {
    res.status(400).json({ error: 'SSH password or private key is required for this authentication mode.' });
    return;
  }

  const result = await nodeExecutor.testConnection({
    ip: cleanIp,
    sshPort: Number(sshPort),
    sshUsername: sanitizeText(sshUsername || 'root', 32),
    authType: safeAuth,
    secret: resolvedSecret,
    expectedFingerprint: String(expectedFingerprint || '').trim(),
  });

  res.json(result);
});

// ============================================================================
// Sync Queue Inspection & Immediate Replay
// ============================================================================
router.get('/sync-queue', requireAdmin, (_req, res) => {
  try {
    const db = getDb();
    const rows = db
      .prepare(`
        SELECT q.id, q.server_id, s.name as server_name, q.action, q.username,
               q.attempts, q.last_error, q.next_retry_at, q.created_at
        FROM node_sync_queue q
        LEFT JOIN servers s ON s.id = q.server_id
        ORDER BY q.id ASC
        LIMIT 200
      `)
      .all();
    res.json({ count: rows.length, items: rows });
  } catch (err) {
    console.error('[GET /api/servers/sync-queue]', err);
    res.status(500).json({ error: 'Failed to inspect sync queue' });
  }
});

router.post('/sync-queue/retry', requireAdmin, async (_req, res) => {
  try {
    const result = await processPendingSyncQueue(true);
    res.json(result);
  } catch (err) {
    console.error('[POST /api/servers/sync-queue/retry]', err);
    res.status(500).json({ error: 'Sync queue retry failed' });
  }
});

// ============================================================================
// Zero-Friction 1-Command Auto-Join Node Enrollment
// ============================================================================
router.post('/enroll/token', requireAdmin, (req, res) => {
  const {
    name,
    location = 'Global',
    groupId = null,
    sshPort = 0,
    dropbearPort = 443,
    wsPort = 80,
    stunnelPort = 444,
    udpgwPort = 7300,
    enableDropbear = false,
    enableWs = true,
    enableStunnel = true,
    enableUdpGw = true,
    panelUrl = '',
  } = req.body || {};

  const cleanName = sanitizeText(name, 80);
  if (!cleanName) {
    res.status(400).json({ error: 'Node name is required.' });
    return;
  }

  // sshPort === 0 or 'auto' preserves the node's currently active SSH port safely
  const normalizedSshPort =
    sshPort === 0 || sshPort === '0' || sshPort === 'auto' ? 0 : Number(sshPort);
  const sshPortOk = normalizedSshPort === 0 || isValidPort(normalizedSshPort);
  const tunnelPorts = [dropbearPort, wsPort, stunnelPort, udpgwPort];
  if (!sshPortOk || !tunnelPorts.every(isValidPort)) {
    res.status(400).json({ error: 'All port numbers must be integers between 1 and 65535.' });
    return;
  }

  const groupCheck = resolveValidGroupId(groupId);
  if (!groupCheck.ok) {
    res.status(400).json({ error: 'Selected node group does not exist.' });
    return;
  }
  const parsedGroupId = groupCheck.groupId;

  const rawToken = generateSecureToken(32); // 64 hex chars
  const tokenHash = sha256Hex(rawToken);
  const nowIso = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

  // Optional custom panel public URL override (validated strictly as http/https origin)
  let origin = resolvePublicOrigin(req);
  let persistedPanelUrl = '';
  if (typeof panelUrl === 'string' && panelUrl.trim()) {
    try {
      const parsed = new URL(panelUrl.trim());
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        res.status(400).json({ error: 'Panel URL must use http or https.' });
        return;
      }
      origin = parsed.origin;
      persistedPanelUrl = parsed.origin;
    } catch {
      res.status(400).json({ error: 'Invalid panel URL format.' });
      return;
    }
  }

  const db = getDb();
  db.prepare(`
    INSERT INTO node_enrollments (
      token_hash, name, location, group_id,
      ssh_port, dropbear_port, ws_port, stunnel_port, udpgw_port,
      enable_dropbear, enable_ws, enable_stunnel, enable_udpgw, panel_url,
      expires_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    tokenHash,
    cleanName,
    sanitizeText(location, 40) || 'Global',
    parsedGroupId,
    normalizedSshPort,
    Number(dropbearPort),
    Number(wsPort),
    Number(stunnelPort),
    Number(udpgwPort),
    enableDropbear ? 1 : 0,
    enableWs ? 1 : 0,
    enableStunnel ? 1 : 0,
    enableUdpGw ? 1 : 0,
    persistedPanelUrl,
    expiresAt,
    nowIso
  );

  const key = getOrCreateControlPlaneKey();
  const scriptUrl = `${origin}/api/servers/enroll/script/${rawToken}`;
  const command = `curl -fsSL "${scriptUrl}" | sudo bash`;

  addSystemLog('info', 'nodes', `Issued 15-minute single-use auto-join token for node '${cleanName}'.`);

  res.status(201).json({
    token: rawToken,
    expiresAt,
    scriptUrl,
    command,
    controlKeyFingerprint: key.fingerprint,
  });
});

// Live status polling endpoint for the 1-Command Auto-Join onboarding modal
router.get('/enroll/status/:token', requireAdmin, (req, res) => {
  const token = String(req.params.token || '').trim();
  if (!isValidEnrollToken(token)) {
    res.status(400).json({ error: 'Invalid enrollment token.' });
    return;
  }

  const db = getDb();
  const row = db
    .prepare('SELECT * FROM node_enrollments WHERE token_hash = ?')
    .get(sha256Hex(token)) as any;

  if (!row) {
    res.status(404).json({ status: 'expired' });
    return;
  }

  if (row.used_at && row.enrolled_server_id) {
    const srv = db.prepare('SELECT * FROM servers WHERE id = ?').get(row.enrolled_server_id) as any;
    const pendingMap = getPendingSyncMap();
    res.json({
      status: 'enrolled',
      server: srv ? serializeServer(srv, pendingMap.get(srv.id) || 0) : null,
    });
    return;
  }

  if (new Date(row.expires_at).getTime() <= Date.now()) {
    res.json({ status: 'expired' });
    return;
  }

  res.json({
    status: 'pending',
    expiresAt: row.expires_at,
  });
});

// Direct SSH Auto-Deploy: connect from panel once via root password or key, install managed Ed25519 key & full stack
router.post('/bootstrap-ssh', requireAdmin, async (req, res) => {
  const {
    name,
    ip,
    location = 'Global',
    groupId = null,
    sshPort = 22,
    targetSshPort,
    sshUsername = 'root',
    authType = 'password',
    secret = '',
    dropbearPort = 443,
    wsPort = 80,
    stunnelPort = 444,
    udpgwPort = 7300,
    enableDropbear,
    enableWs = true,
    enableStunnel = true,
    enableUdpGw = true,
  } = req.body || {};

  const cleanName = sanitizeText(name, 80);
  const cleanIp = String(ip || '').trim();
  if (!cleanName || !isValidHost(cleanIp)) {
    res.status(400).json({ error: 'Valid node name and IP/hostname are required.' });
    return;
  }
  if (isDisallowedRemoteHost(cleanIp)) {
    res.status(400).json({ error: 'Loopback, link-local, and metadata hosts are not allowed for remote servers.' });
    return;
  }

  const finalSshPort = targetSshPort ? Number(targetSshPort) : Number(sshPort);
  const ports = [sshPort, finalSshPort, dropbearPort, wsPort, stunnelPort, udpgwPort];
  if (!ports.every(isValidPort)) {
    res.status(400).json({ error: 'All port numbers must be integers between 1 and 65535.' });
    return;
  }

  const groupCheck = resolveValidGroupId(groupId);
  if (!groupCheck.ok) {
    res.status(400).json({ error: 'Selected node group does not exist.' });
    return;
  }
  const parsedGroupId = groupCheck.groupId;

  const cleanSecret = String(secret || '').trim();
  if (!cleanSecret) {
    res.status(400).json({ error: 'Temporary root password or SSH private key is required.' });
    return;
  }

  // New nodes default Dropbear off; when re-bootstrapping an existing node,
  // preserve its current Dropbear flag unless the request explicitly sets it.
  const existingBootstrapServer = getDb()
    .prepare('SELECT enable_dropbear FROM servers WHERE ip = ?')
    .get(cleanIp) as { enable_dropbear?: number } | undefined;
  const protocolFlags = {
    enableDropbear:
      enableDropbear === undefined
        ? existingBootstrapServer
          ? Boolean(existingBootstrapServer.enable_dropbear)
          : false
        : Boolean(enableDropbear),
    enableWs: Boolean(enableWs),
    enableStunnel: Boolean(enableStunnel),
    enableUdpGw: Boolean(enableUdpGw),
  };

  const safeBootstrapAuth = authType === 'key' ? 'key' : 'password';
  const controlKey = getOrCreateControlPlaneKey();
  const setupScriptB64 = loadSetupNodeScriptBase64();

  const bootRes = await nodeExecutor.bootstrapRemoteNode({
    ip: cleanIp,
    sshPort: Number(sshPort),
    sshUsername: sanitizeText(sshUsername || 'root', 32),
    authType: safeBootstrapAuth,
    secret: cleanSecret,
    controlPublicKey: controlKey.publicKey,
    setupScriptB64,
    ports: {
      sshPort: finalSshPort,
      dropbearPort: Number(dropbearPort),
      wsPort: Number(wsPort),
      stunnelPort: Number(stunnelPort),
      udpgwPort: Number(udpgwPort),
    },
    protocols: protocolFlags,
  });

  if (!bootRes.ok) {
    res.status(422).json({
      error: bootRes.error || 'Direct SSH deployment failed. Verify credentials and root access.',
      hostFingerprint: bootRes.hostFingerprint,
      latencyMs: bootRes.latencyMs,
    });
    return;
  }

  const effectiveSshPort = bootRes.effectivePorts?.sshPort || finalSshPort;
  const effectiveDropbearPort = bootRes.effectivePorts?.dropbearPort || Number(dropbearPort);
  const effectiveWsPort = bootRes.effectivePorts?.wsPort || Number(wsPort);
  const effectiveStunnelPort = bootRes.effectivePorts?.stunnelPort || Number(stunnelPort);
  const effectiveUdpgwPort = bootRes.effectivePorts?.udpgwPort || Number(udpgwPort);

  const db = getDb();
  const nowIso = new Date().toISOString();
  const servicesStatusJson = buildInitialServicesStatus(protocolFlags);

  const { serverId, hadExisting } = runInTransaction(() => {
    const existing = db.prepare('SELECT id FROM servers WHERE ip = ?').get(cleanIp) as { id: number } | undefined;
    let id: number;

    if (existing) {
      id = existing.id;
      db.prepare(`
        UPDATE servers
        SET name = ?, location = ?, mode = 'remote',
            ssh_port = ?, dropbear_port = ?, ws_port = ?, stunnel_port = ?, udpgw_port = ?,
            enable_dropbear = ?, enable_ws = ?, enable_stunnel = ?, enable_udpgw = ?,
            ssh_username = 'root', auth_type = 'managed_key', encrypted_secret = '',
            host_fingerprint = ?, os_info = ?, status = 'online', latency_ms = ?,
            services_status = ?, consecutive_failures = 0, last_error = '', cooldown_until = NULL, last_checked_at = ?
        WHERE id = ?
      `).run(
        cleanName,
        sanitizeText(location, 40) || 'Global',
        effectiveSshPort,
        effectiveDropbearPort,
        effectiveWsPort,
        effectiveStunnelPort,
        effectiveUdpgwPort,
        protocolFlags.enableDropbear ? 1 : 0,
        protocolFlags.enableWs ? 1 : 0,
        protocolFlags.enableStunnel ? 1 : 0,
        protocolFlags.enableUdpGw ? 1 : 0,
        bootRes.hostFingerprint,
        sanitizeText(bootRes.osInfo || 'Ubuntu Linux', 100),
        bootRes.latencyMs,
        servicesStatusJson,
        nowIso,
        id
      );
    } else {
      const ins = db
        .prepare(`
          INSERT INTO servers (
            name, ip, location, mode, ssh_port, dropbear_port, ws_port, stunnel_port, udpgw_port,
            enable_dropbear, enable_ws, enable_stunnel, enable_udpgw,
            ssh_username, auth_type, encrypted_secret, host_fingerprint, os_info, latency_ms,
            custom_config, status, services_status, last_checked_at, created_at
          ) VALUES (?, ?, ?, 'remote', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'root', 'managed_key', '', ?, ?, ?, '', 'online', ?, ?, ?)
        `)
        .run(
          cleanName,
          cleanIp,
          sanitizeText(location, 40) || 'Global',
          effectiveSshPort,
          effectiveDropbearPort,
          effectiveWsPort,
          effectiveStunnelPort,
          effectiveUdpgwPort,
          protocolFlags.enableDropbear ? 1 : 0,
          protocolFlags.enableWs ? 1 : 0,
          protocolFlags.enableStunnel ? 1 : 0,
          protocolFlags.enableUdpGw ? 1 : 0,
          bootRes.hostFingerprint,
          sanitizeText(bootRes.osInfo || 'Ubuntu Linux', 100),
          bootRes.latencyMs,
          servicesStatusJson,
          nowIso,
          nowIso
        );
      id = Number(ins.lastInsertRowid);
    }

    if (parsedGroupId) {
      const grp = db
        .prepare('SELECT id, server_ids FROM groups WHERE id = ?')
        .get(parsedGroupId) as { id: number; server_ids: string } | undefined;
      if (grp) {
        const ids = safeParseNumberArray(grp.server_ids);
        if (!ids.includes(id)) {
          ids.push(id);
          db.prepare('UPDATE groups SET server_ids = ? WHERE id = ?').run(JSON.stringify(ids), grp.id);
        }
      }
    }

    return { serverId: id, hadExisting: Boolean(existing) };
  });

  if (hadExisting) {
    nodeExecutor.dispose(serverId);
  }

  const queuedUsers = enqueuePoolUsersForNewServer(serverId);
  if (queuedUsers > 0) {
    void processPendingSyncQueue(true);
  }

  addSystemLog(
    'info',
    'nodes',
    `Direct SSH deployed node '${cleanName}' (${cleanIp}, pinned: ${bootRes.hostFingerprint || 'TOFU'}, queued ${queuedUsers} user(s)).`
  );

  const pendingMap = getPendingSyncMap();
  const updated = db.prepare('SELECT * FROM servers WHERE id = ?').get(serverId);
  res.status(201).json({
    server: serializeServer(updated, pendingMap.get(serverId) || 0),
    queuedUsers,
  });
});

// Serves the hardened Ubuntu auto-join script (strictly gated by single-use unexpired token)
router.get('/enroll/script/:token', enrollLimiter, (req, res) => {
  const token = String(req.params.token || '').trim();
  if (!isValidEnrollToken(token)) {
    res.status(400).type('text/plain').send('echo "Invalid enrollment token." >&2; exit 1\n');
    return;
  }

  const db = getDb();
  const nowIso = new Date().toISOString();
  const enrollment = db
    .prepare('SELECT * FROM node_enrollments WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?')
    .get(sha256Hex(token), nowIso) as any;

  if (!enrollment) {
    res
      .status(404)
      .type('text/plain')
      .send('echo "Enrollment token expired or already used. Generate a new one in NextShield SSH." >&2; exit 1\n');
    return;
  }

  const key = getOrCreateControlPlaneKey();
  let origin = resolvePublicOrigin(req);
  if (typeof enrollment.panel_url === 'string' && enrollment.panel_url.trim()) {
    try {
      const parsedOrigin = new URL(enrollment.panel_url.trim());
      if (parsedOrigin.protocol === 'http:' || parsedOrigin.protocol === 'https:') {
        origin = parsedOrigin.origin;
      }
    } catch {
      // Fall back to verified request/config origin
    }
  }
  const setupScriptB64 = loadSetupNodeScriptBase64();
  const pubKeyB64 = Buffer.from(`${key.publicKey}\n`, 'utf8').toString('base64');
  const enDropbear = enrollment.enable_dropbear === 0 ? 0 : 1;
  const enWs = enrollment.enable_ws === 0 ? 0 : 1;
  const enStunnel = enrollment.enable_stunnel === 0 ? 0 : 1;
  const enUdpgw = enrollment.enable_udpgw === 0 ? 0 : 1;

  const sshPortArg = Number(enrollment.ssh_port) === 0 ? 'auto' : String(Number(enrollment.ssh_port));

  const script = `#!/usr/bin/env bash
set -euo pipefail

if [ "\${EUID}" -ne 0 ]; then
  echo "[NextShield SSH] Please run with sudo or as root." >&2
  exit 1
fi

echo "================================================================"
echo "  NextShield SSH — Automated Hardened Ubuntu Node Enrollment"
echo "  Control Key Fingerprint: ${key.fingerprint}"
echo "================================================================"

# 1. Install Control-Plane Ed25519 Public Key for Zero-Password Auth
echo "[1/4] Installing NextShield SSH Ed25519 SSH key..."
mkdir -p /root/.ssh
chmod 700 /root/.ssh
touch /root/.ssh/authorized_keys
chmod 600 /root/.ssh/authorized_keys
PUB_KEY="$(printf '%s' '${pubKeyB64}' | base64 -d)"
if ! grep -qxF "\${PUB_KEY}" /root/.ssh/authorized_keys; then
  printf '%s\\n' "\${PUB_KEY}" >> /root/.ssh/authorized_keys
fi

# 2. Provision Full Tunnel Stack (OpenSSH, Dropbear, BadVPN, WS-SSH, Stunnel, Fail2Ban)
echo "[2/4] Configuring Ubuntu tunnel protocols and security..."
TMP_SETUP="$(mktemp /tmp/nexus-setup-XXXXXX.sh)"
trap 'rm -f "\${TMP_SETUP}"' EXIT
printf '%s' '${setupScriptB64}' | base64 -d > "\${TMP_SETUP}"
chmod +x "\${TMP_SETUP}"
bash "\${TMP_SETUP}" \\
  --ssh-port ${sshPortArg} \\
  --dropbear-port ${Number(enrollment.dropbear_port)} \\
  --ws-port ${Number(enrollment.ws_port)} \\
  --stunnel-port ${Number(enrollment.stunnel_port)} \\
  --udpgw-port ${Number(enrollment.udpgw_port)} \\
  --enable-dropbear ${enDropbear} \\
  --enable-ws ${enWs} \\
  --enable-stunnel ${enStunnel} \\
  --enable-udpgw ${enUdpgw}

SSH_PORT=${Number(enrollment.ssh_port) || 22}
DROPBEAR_PORT=${Number(enrollment.dropbear_port)}
WS_PORT=${Number(enrollment.ws_port)}
STUNNEL_PORT=${Number(enrollment.stunnel_port)}
UDPGW_PORT=${Number(enrollment.udpgw_port)}
if [ -f /etc/nexus-panel/node-ports.env ]; then
  source /etc/nexus-panel/node-ports.env
fi

# 3. Gather Public IP, OS Version, and Host Ed25519 Fingerprint for MITM Pinning
echo "[3/4] Detecting public IP and SSH host key fingerprint..."
PUBLIC_IP="$(curl -4fsS --max-time 6 https://api.ipify.org 2>/dev/null || curl -4fsS --max-time 6 https://ifconfig.me 2>/dev/null || hostname -I | awk '{print $1}')"
HOST_FP="$(ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub -E sha256 2>/dev/null | awk '{print $2}' || ssh-keygen -lf /etc/ssh/ssh_host_rsa_key.pub -E sha256 2>/dev/null | awk '{print $2}' || true)"
OS_INFO="$(. /etc/os-release 2>/dev/null && echo "\${PRETTY_NAME}" || uname -sr)"

# 4. Complete Single-Use Registration Callback with Control Plane
echo "[4/4] Registering node (\${PUBLIC_IP}) with NextShield SSH control plane..."
PAYLOAD="$(python3 -c 'import json,sys; print(json.dumps({"token":sys.argv[1],"ip":sys.argv[2],"hostFingerprint":sys.argv[3],"osInfo":sys.argv[4],"sshPort":int(sys.argv[5]),"dropbearPort":int(sys.argv[6]),"wsPort":int(sys.argv[7]),"stunnelPort":int(sys.argv[8]),"udpgwPort":int(sys.argv[9])}))' '${token}' "\${PUBLIC_IP}" "\${HOST_FP}" "\${OS_INFO}" "\${SSH_PORT}" "\${DROPBEAR_PORT}" "\${WS_PORT}" "\${STUNNEL_PORT}" "\${UDPGW_PORT}")"

RESP="$(curl -fsSL -X POST "${origin}/api/servers/enroll/complete" \\
  -H "Content-Type: application/json" \\
  -d "\${PAYLOAD}")"

echo "================================================================"
echo "  Node enrolled successfully!"
echo "  IP:          \${PUBLIC_IP}"
echo "  SSH Port:    \${SSH_PORT}"
echo "  Fingerprint: \${HOST_FP}"
echo "  Response:    \${RESP}"
echo "================================================================"
`;

  res.setHeader('Cache-Control', 'no-store');
  res.type('text/x-shellscript').send(script);
});

// Callback called by the newly configured Ubuntu node to finalize enrollment
router.post('/enroll/complete', enrollLimiter, (req, res) => {
  const {
    token,
    ip,
    hostFingerprint = '',
    osInfo = '',
    sshPort: reportedSshPort,
    dropbearPort: reportedDropbearPort,
    wsPort: reportedWsPort,
    stunnelPort: reportedStunnelPort,
    udpgwPort: reportedUdpgwPort,
  } = req.body || {};

  if (!isValidEnrollToken(token)) {
    res.status(400).json({ error: 'Invalid enrollment token.' });
    return;
  }

  const cleanIp = String(ip || '').trim();
  if (!isValidHost(cleanIp) || isDisallowedRemoteHost(cleanIp)) {
    res.status(400).json({ error: 'Valid non-loopback node IP or hostname is required.' });
    return;
  }

  if (!isValidFingerprint(hostFingerprint)) {
    res.status(400).json({ error: 'Invalid SSH host fingerprint format.' });
    return;
  }

  const callerIp = normalizeClientIp(req.ip || req.socket.remoteAddress);
  const callerIsPublicV4 = net.isIPv4(callerIp) && !isPrivateOrLoopbackIp(callerIp);
  const reportedIsPublicV4 = net.isIPv4(cleanIp) && !isPrivateOrLoopbackIp(cleanIp);
  if (callerIsPublicV4 && reportedIsPublicV4 && callerIp !== cleanIp) {
    addSystemLog(
      'warn',
      'security',
      `Rejected enrollment callback from mismatched public IP ${callerIp} claiming node IP ${cleanIp}.`
    );
    res.status(403).json({ error: 'Enrollment source IP does not match reported node IP.' });
    return;
  }

  const db = getDb();
  const nowIso = new Date().toISOString();
  const tokenHash = sha256Hex(token);
  const cleanFp = String(hostFingerprint || '').trim();
  const cleanOs = sanitizeText(osInfo || 'Ubuntu Linux', 100);

  const txResult = runInTransaction(() => {
    // Atomically consume single-use token so concurrent replays cannot register twice
    const consume = db
      .prepare('UPDATE node_enrollments SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?')
      .run(nowIso, tokenHash, nowIso);

    if (consume.changes === 0) {
      return { found: false as const };
    }

    const enrollment = db
      .prepare('SELECT * FROM node_enrollments WHERE token_hash = ?')
      .get(tokenHash) as any;

    // Idempotent update if this IP was previously registered
    const existing = db.prepare('SELECT id FROM servers WHERE ip = ?').get(cleanIp) as { id: number } | undefined;
    let id: number;

    const enDropbear = enrollment.enable_dropbear === 0 ? 0 : 1;
    const enWs = enrollment.enable_ws === 0 ? 0 : 1;
    const enStunnel = enrollment.enable_stunnel === 0 ? 0 : 1;
    const enUdpgw = enrollment.enable_udpgw === 0 ? 0 : 1;
    const servicesStatusJson = buildInitialServicesStatus({
      enableDropbear: Boolean(enDropbear),
      enableWs: Boolean(enWs),
      enableStunnel: Boolean(enStunnel),
      enableUdpGw: Boolean(enUdpgw),
    });

    const finalSshPort = isValidPort(reportedSshPort)
      ? Number(reportedSshPort)
      : isValidPort(enrollment.ssh_port)
      ? Number(enrollment.ssh_port)
      : 22;
    const finalDropbearPort = isValidPort(reportedDropbearPort)
      ? Number(reportedDropbearPort)
      : Number(enrollment.dropbear_port);
    const finalWsPort = isValidPort(reportedWsPort)
      ? Number(reportedWsPort)
      : Number(enrollment.ws_port);
    const finalStunnelPort = isValidPort(reportedStunnelPort)
      ? Number(reportedStunnelPort)
      : Number(enrollment.stunnel_port);
    const finalUdpgwPort = isValidPort(reportedUdpgwPort)
      ? Number(reportedUdpgwPort)
      : Number(enrollment.udpgw_port);

    if (existing) {
      id = existing.id;
      db.prepare(`
        UPDATE servers
        SET name = ?, location = ?, mode = 'remote',
            ssh_port = ?, dropbear_port = ?, ws_port = ?, stunnel_port = ?, udpgw_port = ?,
            enable_dropbear = ?, enable_ws = ?, enable_stunnel = ?, enable_udpgw = ?,
            ssh_username = 'root', auth_type = 'managed_key', encrypted_secret = '',
            host_fingerprint = ?, os_info = ?, status = 'online', services_status = ?,
            consecutive_failures = 0, last_error = '', cooldown_until = NULL, last_checked_at = ?
        WHERE id = ?
      `).run(
        enrollment.name,
        enrollment.location || 'Global',
        finalSshPort,
        finalDropbearPort,
        finalWsPort,
        finalStunnelPort,
        finalUdpgwPort,
        enDropbear,
        enWs,
        enStunnel,
        enUdpgw,
        cleanFp,
        cleanOs,
        servicesStatusJson,
        nowIso,
        id
      );
    } else {
      const ins = db
        .prepare(`
          INSERT INTO servers (
            name, ip, location, mode, ssh_port, dropbear_port, ws_port, stunnel_port, udpgw_port,
            enable_dropbear, enable_ws, enable_stunnel, enable_udpgw,
            ssh_username, auth_type, encrypted_secret, host_fingerprint, os_info,
            custom_config, status, services_status, last_checked_at, created_at
          ) VALUES (?, ?, ?, 'remote', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'root', 'managed_key', '', ?, ?, '', 'online', ?, ?, ?)
        `)
        .run(
          enrollment.name,
          cleanIp,
          enrollment.location || 'Global',
          finalSshPort,
          finalDropbearPort,
          finalWsPort,
          finalStunnelPort,
          finalUdpgwPort,
          enDropbear,
          enWs,
          enStunnel,
          enUdpgw,
          cleanFp,
          cleanOs,
          servicesStatusJson,
          nowIso,
          nowIso
        );
      id = Number(ins.lastInsertRowid);
    }

    // Attach node to requested group (if provided)
    if (enrollment.group_id) {
      const grp = db
        .prepare('SELECT id, server_ids FROM groups WHERE id = ?')
        .get(enrollment.group_id) as { id: number; server_ids: string } | undefined;
      if (grp) {
        const ids = safeParseNumberArray(grp.server_ids);
        if (!ids.includes(id)) {
          ids.push(id);
          db.prepare('UPDATE groups SET server_ids = ? WHERE id = ?').run(JSON.stringify(ids), grp.id);
        }
      }
    }

    // Persist enrolled server ID on the token record so the live onboarding UI detects completion immediately
    db.prepare('UPDATE node_enrollments SET enrolled_server_id = ? WHERE token_hash = ?').run(id, tokenHash);

    return {
      found: true as const,
      serverId: id,
      hadExisting: Boolean(existing),
      enrollmentName: String(enrollment.name),
    };
  });

  if (!txResult.found) {
    res.status(404).json({ error: 'Enrollment token expired or already consumed.' });
    return;
  }

  const { serverId, hadExisting, enrollmentName } = txResult;
  if (hadExisting) {
    nodeExecutor.dispose(serverId);
  }

  // Enqueue existing pool users and start syncing them in background immediately
  const queuedUsers = enqueuePoolUsersForNewServer(serverId);
  if (queuedUsers > 0) {
    void processPendingSyncQueue(true);
  }

  // Trigger an immediate non-blocking telemetry probe so CPU/RAM/latency populate right away
  const newlyEnrolled = db.prepare('SELECT * FROM servers WHERE id = ?').get(serverId) as unknown as ServerRecord | undefined;
  if (newlyEnrolled) {
    void (async () => {
      try {
        const metrics = await nodeExecutor.collectMetrics(newlyEnrolled);
        if (metrics.reachable) {
          getDb()
            .prepare(`
              UPDATE servers
              SET status = 'online', cpu_usage = ?, ram_usage = ?, disk_usage = ?, uptime = ?,
                  network_in = ?, network_out = ?, services_status = ?, latency_ms = ?,
                  consecutive_failures = 0, last_error = '', last_checked_at = ?
              WHERE id = ?
            `)
            .run(
              metrics.cpuUsage,
              metrics.ramUsage,
              metrics.diskUsage,
              metrics.uptime,
              metrics.networkIn,
              metrics.networkOut,
              JSON.stringify(metrics.services),
              metrics.latencyMs,
              new Date().toISOString(),
              serverId
            );
        }
      } catch {
        // Regular scheduler will retry on next tick
      }
    })();
  }

  addSystemLog(
    'info',
    'nodes',
    `Auto-joined node '${enrollmentName}' (${cleanIp}, pinned: ${cleanFp ? 'yes' : 'TOFU'}, queued ${queuedUsers} user(s)).`
  );

  res.status(201).json({
    ok: true,
    serverId,
    queuedUsers,
  });
});

// ============================================================================
// Standard Node CRUD, Metrics Probe, Protocols & Logs
// ============================================================================
router.get('/', requireAdmin, (_req, res) => {
  try {
    const db = getDb();
    const rows = db.prepare('SELECT * FROM servers ORDER BY id ASC').all() as any[];
    const pendingMap = getPendingSyncMap();
    res.json(rows.map(r => serializeServer(r, pendingMap.get(r.id) || 0)));
  } catch (err) {
    console.error('[GET /api/servers]', err);
    res.status(500).json({ error: 'Failed to load servers' });
  }
});

// Add new server (local, managed Ed25519 key, custom SSH Key, or Password)
router.post('/', requireAdmin, async (req, res) => {
  const {
    name,
    ip,
    location = 'Global',
    mode = 'remote',
    sshPort = 22,
    dropbearPort = 443,
    wsPort = 80,
    stunnelPort = 444,
    udpgwPort = 7300,
    enableDropbear = false,
    enableWs = true,
    enableStunnel = true,
    enableUdpGw = true,
    sshUsername = 'root',
    authType = 'managed_key',
    secret = '',
    hostFingerprint = '',
    osInfo = '',
    customConfig = '',
  } = req.body || {};

  const cleanName = sanitizeText(name, 80);
  const cleanIp = String(ip || '').trim();
  if (!cleanName || !isValidHost(cleanIp)) {
    res.status(400).json({ error: 'Valid node name and IP/hostname are required.' });
    return;
  }

  const ports = [sshPort, dropbearPort, wsPort, stunnelPort, udpgwPort];
  if (!ports.every(isValidPort)) {
    res.status(400).json({ error: 'All port numbers must be integers between 1 and 65535.' });
    return;
  }

  if (!isValidFingerprint(hostFingerprint)) {
    res.status(400).json({ error: 'Invalid SSH host fingerprint format.' });
    return;
  }

  const safeMode = mode === 'local' ? 'local' : 'remote';
  if (safeMode === 'remote' && isDisallowedRemoteHost(cleanIp)) {
    res.status(400).json({ error: 'Loopback, link-local, and metadata hosts are not allowed for remote servers.' });
    return;
  }
  const safeAuth =
    safeMode === 'local'
      ? 'local'
      : authType === 'managed_key'
      ? 'managed_key'
      : authType === 'password'
      ? 'password'
      : 'key';
  const rawSecret = extractBodySecret(req.body) || String(secret || '');
  if (safeMode === 'remote' && (safeAuth === 'password' || safeAuth === 'key') && !rawSecret.trim()) {
    res.status(400).json({ error: 'SSH password or private key is required for this authentication mode.' });
    return;
  }
  const encrypted =
    safeMode === 'local' || safeAuth === 'managed_key' ? '' : encryptSecret(rawSecret);
  const now = new Date().toISOString();

  try {
    const db = getDb();
    const result = db
      .prepare(`
        INSERT INTO servers (
          name, ip, location, mode, ssh_port, dropbear_port, ws_port, stunnel_port, udpgw_port,
          enable_dropbear, enable_ws, enable_stunnel, enable_udpgw,
          ssh_username, auth_type, encrypted_secret, host_fingerprint, os_info, custom_config, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'online', ?)
      `)
      .run(
        cleanName,
        cleanIp,
        sanitizeText(location, 40),
        safeMode,
        Number(sshPort),
        Number(dropbearPort),
        Number(wsPort),
        Number(stunnelPort),
        Number(udpgwPort),
        enableDropbear ? 1 : 0,
        enableWs ? 1 : 0,
        enableStunnel ? 1 : 0,
        enableUdpGw ? 1 : 0,
        sanitizeText(sshUsername || 'root', 32),
        safeAuth,
        encrypted,
        String(hostFingerprint || '').trim(),
        sanitizeText(osInfo || '', 100),
        sanitizeText(customConfig, 2000),
        now
      );

    const serverId = Number(result.lastInsertRowid);
    const serverRow = db.prepare('SELECT * FROM servers WHERE id = ?').get(serverId) as unknown as ServerRecord;

    // Initial live metrics probe
    const metrics = await nodeExecutor.collectMetrics(serverRow);
    const point = {
      time: new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }),
      cpu: metrics.cpuUsage,
      ram: metrics.ramUsage,
      networkIn: metrics.networkIn,
      networkOut: metrics.networkOut,
    };

    db.prepare(`
      UPDATE servers
      SET status = ?, cpu_usage = ?, ram_usage = ?, disk_usage = ?, uptime = ?,
          network_in = ?, network_out = ?, services_status = ?, stats_history = ?,
          latency_ms = ?, last_error = ?, last_checked_at = ?
      WHERE id = ?
    `).run(
      metrics.reachable ? 'online' : 'offline',
      metrics.cpuUsage,
      metrics.ramUsage,
      metrics.diskUsage,
      metrics.uptime,
      metrics.networkIn,
      metrics.networkOut,
      JSON.stringify(metrics.services),
      JSON.stringify([point]),
      metrics.latencyMs,
      metrics.error || '',
      new Date().toISOString(),
      serverId
    );

    addSystemLog('info', 'nodes', `Node '${cleanName}' (${cleanIp}, ${safeAuth}) registered.`);
    const updated = db.prepare('SELECT * FROM servers WHERE id = ?').get(serverId);
    res.status(201).json({ server: serializeServer(updated, 0) });
  } catch (err) {
    console.error('[POST /api/servers]', err);
    res.status(500).json({ error: 'Failed to create server' });
  }
});

// Update node configuration
router.put('/:id', requireAdmin, (req, res) => {
  const serverId = Number(req.params.id);
  const db = getDb();
  const existing = db.prepare('SELECT * FROM servers WHERE id = ?').get(serverId) as any;
  if (!existing) {
    res.status(404).json({ error: 'Server not found' });
    return;
  }

  const body = req.body || {};
  const nextIp = body.ip !== undefined ? String(body.ip).trim() : existing.ip;
  if (!isValidHost(nextIp)) {
    res.status(400).json({ error: 'Invalid IP or hostname.' });
    return;
  }

  const nextMode = body.mode === 'local' || body.mode === 'remote' ? body.mode : existing.mode;
  if (nextMode === 'remote' && isDisallowedRemoteHost(nextIp)) {
    res.status(400).json({ error: 'Loopback, link-local, and metadata hosts are not allowed for remote servers.' });
    return;
  }

  const nextSshPort = body.sshPort !== undefined ? Number(body.sshPort) : existing.ssh_port;
  const nextDbPort = body.dropbearPort !== undefined ? Number(body.dropbearPort) : existing.dropbear_port;
  const nextWsPort = body.wsPort !== undefined ? Number(body.wsPort) : existing.ws_port;
  const nextStPort = body.stunnelPort !== undefined ? Number(body.stunnelPort) : existing.stunnel_port;
  const nextUdpPort = body.udpgwPort !== undefined ? Number(body.udpgwPort) : existing.udpgw_port;

  if (![nextSshPort, nextDbPort, nextWsPort, nextStPort, nextUdpPort].every(isValidPort)) {
    res.status(400).json({ error: 'Invalid port numbers.' });
    return;
  }

  if (body.hostFingerprint !== undefined && !isValidFingerprint(body.hostFingerprint)) {
    res.status(400).json({ error: 'Invalid SSH host fingerprint format.' });
    return;
  }

  const nextAuthType =
    nextMode === 'local'
      ? 'local'
      : body.authType === 'managed_key' || body.authType === 'password' || body.authType === 'key'
      ? body.authType
      : existing.auth_type;
  const suppliedSecret = extractBodySecret(body);
  const authTypeSwitched = nextAuthType !== existing.auth_type;
  const nextSecret =
    nextAuthType === 'local' || nextAuthType === 'managed_key'
      ? ''
      : suppliedSecret.length > 0
      ? encryptSecret(suppliedSecret)
      : authTypeSwitched
      ? ''
      : existing.encrypted_secret;
  if (nextMode === 'remote' && (nextAuthType === 'password' || nextAuthType === 'key') && !nextSecret) {
    res.status(400).json({ error: 'SSH password or private key is required for this authentication mode.' });
    return;
  }
  const nextFingerprint =
    body.hostFingerprint !== undefined
      ? String(body.hostFingerprint || '').trim()
      : nextIp !== existing.ip
      ? ''
      : existing.host_fingerprint || '';

  db.prepare(`
    UPDATE servers
    SET name = ?, ip = ?, location = ?, mode = ?,
        ssh_port = ?, dropbear_port = ?, ws_port = ?, stunnel_port = ?, udpgw_port = ?,
        enable_dropbear = ?, enable_ws = ?, enable_stunnel = ?, enable_udpgw = ?,
        ssh_username = ?, auth_type = ?, encrypted_secret = ?, host_fingerprint = ?,
        custom_config = ?, consecutive_failures = 0, cooldown_until = NULL
    WHERE id = ?
  `).run(
    body.name !== undefined ? sanitizeText(body.name, 80) : existing.name,
    nextIp,
    body.location !== undefined ? sanitizeText(body.location, 40) : existing.location,
    nextMode,
    nextSshPort,
    nextDbPort,
    nextWsPort,
    nextStPort,
    nextUdpPort,
    body.enableDropbear !== undefined ? (body.enableDropbear ? 1 : 0) : existing.enable_dropbear,
    body.enableWs !== undefined ? (body.enableWs ? 1 : 0) : existing.enable_ws,
    body.enableStunnel !== undefined ? (body.enableStunnel ? 1 : 0) : existing.enable_stunnel,
    body.enableUdpGw !== undefined ? (body.enableUdpGw ? 1 : 0) : existing.enable_udpgw,
    body.sshUsername !== undefined ? sanitizeText(body.sshUsername, 32) : existing.ssh_username,
    nextAuthType,
    nextSecret,
    nextFingerprint,
    body.customConfig !== undefined ? sanitizeText(body.customConfig, 2000) : existing.custom_config,
    serverId
  );

  nodeExecutor.dispose(serverId);
  addSystemLog('info', 'nodes', `Node '${body.name || existing.name}' configuration updated.`);
  const pendingMap = getPendingSyncMap();
  const updated = db.prepare('SELECT * FROM servers WHERE id = ?').get(serverId);
  res.json({ server: serializeServer(updated, pendingMap.get(serverId) || 0) });
});

// Delete node
router.delete('/:id', requireAdmin, (req, res) => {
  const serverId = Number(req.params.id);
  const db = getDb();
  const existing = db.prepare('SELECT id, name FROM servers WHERE id = ?').get(serverId) as any;
  if (!existing) {
    res.status(404).json({ error: 'Server not found' });
    return;
  }

  nodeExecutor.dispose(serverId);
  runInTransaction(() => {
    // Pending sync jobs are intentionally retained (no ON DELETE CASCADE): an admin
    // must not lose queued lock/sync work merely because a node record is removed.
    db.prepare('DELETE FROM servers WHERE id = ?').run(serverId);

    // Remove deleted server ID from any node groups
    const groups = db.prepare('SELECT id, server_ids FROM groups').all() as Array<{ id: number; server_ids: string }>;
    const updateGrp = db.prepare('UPDATE groups SET server_ids = ? WHERE id = ?');
    for (const g of groups) {
      const ids = safeParseNumberArray(g.server_ids);
      if (ids.includes(serverId)) {
        updateGrp.run(JSON.stringify(ids.filter(id => id !== serverId)), g.id);
      }
    }
  });

  addSystemLog('warn', 'nodes', `Node '${existing.name}' removed.`);
  res.json({ success: true });
});

// Probe live metrics for a node (also clears circuit breaker cooldown on success)
router.post('/:id/probe', requireAdmin, async (req, res) => {
  const serverId = Number(req.params.id);
  const db = getDb();
  const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(serverId) as unknown as ServerRecord | undefined;
  if (!server) {
    res.status(404).json({ error: 'Server not found' });
    return;
  }

  const metrics = await nodeExecutor.collectMetrics(server);
  const history = safeParseJsonArray<any>((server as any).stats_history);
  if (metrics.reachable) {
    history.push({
      time: new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }),
      cpu: metrics.cpuUsage,
      ram: metrics.ramUsage,
      networkIn: metrics.networkIn,
      networkOut: metrics.networkOut,
    });
  }
  const trimmed = history.slice(-24);

  db.prepare(`
    UPDATE servers
    SET status = ?, cpu_usage = ?, ram_usage = ?, disk_usage = ?, uptime = ?,
        network_in = ?, network_out = ?, services_status = ?, stats_history = ?,
        latency_ms = ?, consecutive_failures = ?, last_error = ?, cooldown_until = ?, last_checked_at = ?
    WHERE id = ?
  `).run(
    metrics.reachable ? 'online' : 'offline',
    metrics.cpuUsage,
    metrics.ramUsage,
    metrics.diskUsage,
    metrics.uptime,
    metrics.networkIn,
    metrics.networkOut,
    JSON.stringify(metrics.services),
    JSON.stringify(trimmed),
    metrics.latencyMs,
    metrics.reachable ? 0 : Number(server.consecutive_failures || 0) + 1,
    metrics.reachable ? '' : (metrics.error || 'Probe failed').slice(0, 200),
    null,
    new Date().toISOString(),
    serverId
  );

  const pendingMap = getPendingSyncMap();
  const updated = db.prepare('SELECT * FROM servers WHERE id = ?').get(serverId);
  res.json({ server: serializeServer(updated, pendingMap.get(serverId) || 0), sandbox: metrics.sandbox });
});

// Manage protocols on a node (OpenSSH, Dropbear, BadVPN UDPGW, WebSocket-SSH, Stunnel)
router.post('/:id/protocols', requireAdmin, async (req, res) => {
  const serverId = Number(req.params.id);
  const { protocol, action, port } = req.body || {};

  if (!isValidProtocol(protocol) || !isValidProtocolAction(action)) {
    res.status(400).json({ error: 'Invalid protocol or action.' });
    return;
  }
  if (!isActionSupportedForProtocol(protocol, action)) {
    res.status(400).json({ error: `Unsupported action '${action}' for protocol '${protocol}'.` });
    return;
  }
  if (action === 'port' && !isValidPort(port)) {
    res.status(400).json({ error: 'Invalid port number.' });
    return;
  }

  const db = getDb();
  const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(serverId) as any;
  if (!server) {
    res.status(404).json({ error: 'Server not found' });
    return;
  }

  try {
    const execRes = await nodeExecutor.manageProtocol(server, protocol, action, port ? Number(port) : undefined);

    if (execRes.ok) {
      const services = safeParseJsonObject(server.services_status);
      if (action === 'stop') {
        services[protocol] = 'inactive';
      } else if (action === 'start' || action === 'restart' || action === 'port') {
        services[protocol] = 'active';
      }

      const portColMap: Record<string, string> = {
        openssh: 'ssh_port',
        dropbear: 'dropbear_port',
        udpgw: 'udpgw_port',
        ws: 'ws_port',
        stunnel: 'stunnel_port',
      };
      const enableColMap: Record<string, string> = {
        dropbear: 'enable_dropbear',
        udpgw: 'enable_udpgw',
        ws: 'enable_ws',
        stunnel: 'enable_stunnel',
      };

      if (action === 'port' && port) {
        db.prepare(`UPDATE servers SET ${portColMap[protocol]} = ?, services_status = ? WHERE id = ?`).run(
          Number(port),
          JSON.stringify(services),
          serverId
        );
        if (protocol === 'openssh') {
          nodeExecutor.dispose(serverId);
        }
      } else if (enableColMap[protocol] && (action === 'stop' || action === 'start')) {
        db.prepare(`UPDATE servers SET ${enableColMap[protocol]} = ?, services_status = ? WHERE id = ?`).run(
          action === 'start' ? 1 : 0,
          JSON.stringify(services),
          serverId
        );
      } else {
        db.prepare('UPDATE servers SET services_status = ? WHERE id = ?').run(JSON.stringify(services), serverId);
        if (protocol === 'openssh' && action === 'restart') {
          nodeExecutor.dispose(serverId);
        }
      }
    }

    addSystemLog(
      execRes.ok ? 'info' : 'error',
      'protocols',
      `${server.name}: ${protocol} → ${action}${port ? ` (port ${port})` : ''} ${execRes.ok ? 'succeeded' : `failed: ${execRes.stderr || 'error'}`}${execRes.sandbox ? ' [sandbox]' : ''}`
    );

    const pendingMap = getPendingSyncMap();
    const updated = db.prepare('SELECT * FROM servers WHERE id = ?').get(serverId);
    res.json({
      success: execRes.ok,
      sandbox: execRes.sandbox,
      output: execRes.ok ? execRes.stdout || 'OK' : execRes.stderr || execRes.stdout || 'Command failed',
      server: serializeServer(updated, pendingMap.get(serverId) || 0),
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Protocol command failed' });
  }
});

// Live service logs for a node
router.get('/:id/logs', requireAdmin, async (req, res) => {
  const serverId = Number(req.params.id);
  const service = String(req.query.service || 'openssh');
  const validService = isValidProtocol(service) || service === 'fail2ban' ? service : 'openssh';

  const db = getDb();
  const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(serverId) as unknown as ServerRecord | undefined;
  if (!server) {
    res.status(404).json({ error: 'Server not found' });
    return;
  }

  const lines = await nodeExecutor.readServiceLogs(server, validService as any);
  res.json({ serverId, service: validService, lines });
});

// Sync all assigned users onto a specific node (with automatic persistent queue fallback)
router.post('/:id/sync-users', requireAdmin, async (req, res) => {
  const serverId = Number(req.params.id);
  const db = getDb();
  const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(serverId) as unknown as ServerRecord | undefined;
  if (!server) {
    res.status(404).json({ error: 'Server not found' });
    return;
  }

  const groups = db.prepare('SELECT id, server_ids FROM groups').all() as Array<{ id: number; server_ids: string }>;
  const matchedGroupIds = groups
    .filter(g => safeParseNumberArray(g.server_ids).includes(serverId))
    .map(g => g.id);

  if (matchedGroupIds.length === 0) {
    res.json({ synced: 0, failed: 0, queued: 0 });
    return;
  }

  const allUsers = db.prepare('SELECT * FROM users').all() as any[];
  const targetUsers = allUsers.filter(u => matchedGroupIds.includes(u.group_id));

  const batch: Array<{ userId: number; spec: BatchSyncUserSpec }> = [];
  for (const u of targetUsers) {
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

  const syncRes = await executeBatchUserSyncAcrossServers([server], batch);
  const synced = syncRes.okNodes > 0 ? batch.length : 0;
  const failed = syncRes.queuedJobs;

  addSystemLog(
    failed > 0 ? 'warn' : 'info',
    'nodes',
    `Batch-synced ${synced} user(s) onto '${server.name}'${failed > 0 ? ` (${failed} queued for retry)` : ''}.`
  );
  res.json({ synced, failed, queued: failed });
});

export default router;
