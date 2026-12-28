import { recordTraffic } from './services/Traffic';
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createApiApp } from './app';
import { closeDb, getDb } from './db';
import { resetConfigCache } from './config';
import { resetCryptoCache } from './crypto';
import { validateAndNormalizeBackupPayload } from './domain/backup';
import { buildSshUri, reconcileStoredUserStatus, shouldUserBeLocked } from './domain/rules';
import { parseQuotaGb } from './validators';

let tempDir = '';
let server: http.Server;
let baseUrl = '';
let adminCookie = '';
let adminBearer = '';
let originalEnv: Record<string, string | undefined> = {};

function extractCookie(res: Response): string {
  const setCookie = res.headers.get('set-cookie');
  if (!setCookie) return '';
  return setCookie.split(';')[0];
}

async function api(
  routePath: string,
  opts: RequestInit & { auth?: boolean; json?: unknown } = {}
): Promise<Response> {
  const { auth = true, json, headers: extraHeaders, ...rest } = opts;
  const headers = new Headers(extraHeaders || {});
  headers.set('X-Requested-With', 'NextShield');

  if (json !== undefined) {
    headers.set('Content-Type', 'application/json');
  }
  if (auth) {
    if (adminCookie) headers.set('Cookie', adminCookie);
    if (adminBearer) headers.set('Authorization', `Bearer ${adminBearer}`);
  }

  return fetch(`${baseUrl}${routePath}`, {
    ...rest,
    headers,
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
}

async function readJson(res: Response): Promise<any> {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

before(async () => {
  originalEnv = {
    NEXTSHIELD_DATA_DIR: process.env.NEXTSHIELD_DATA_DIR,
    VAULT_SECRET: process.env.VAULT_SECRET,
    NEXTSHIELD_SANDBOX_MODE: process.env.NEXTSHIELD_SANDBOX_MODE,
    NEXTSHIELD_ENABLE_HOST_EXEC: process.env.NEXTSHIELD_ENABLE_HOST_EXEC,
    ADMIN_USERNAME: process.env.ADMIN_USERNAME,
    ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
  };

  delete process.env.ADMIN_USERNAME;
  delete process.env.ADMIN_PASSWORD;

  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nextshield-it-'));
  process.env.NEXTSHIELD_DATA_DIR = tempDir;
  process.env.VAULT_SECRET = 'integration-test-vault-secret-32chars!!';
  process.env.NEXTSHIELD_SANDBOX_MODE = 'false';
  process.env.NEXTSHIELD_ENABLE_HOST_EXEC = 'false';

  resetConfigCache();
  resetCryptoCache();
  closeDb();

  const app = createApiApp();
  server = http.createServer(app);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  baseUrl = `http://127.0.0.1:${addr.port}`;

  const bootstrap = await api('/api/auth/bootstrap', {
    method: 'POST',
    auth: false,
    json: { username: 'admin1', password: 'StrongPass#2026' },
  });
  assert.equal(bootstrap.status, 201, 'first bootstrap should create admin');
  const bootBody = await readJson(bootstrap);
  adminCookie = extractCookie(bootstrap);
  adminBearer = bootBody?.token || '';
  assert.ok(adminCookie || adminBearer, 'bootstrap should return session token');

  const secondBootstrap = await api('/api/auth/bootstrap', {
    method: 'POST',
    auth: false,
    json: { username: 'admin2', password: 'StrongPass#2026' },
  });
  assert.equal(secondBootstrap.status, 403, 'second bootstrap must be forbidden');
});

after(async () => {
  if (server) {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
  closeDb();

  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }

  resetConfigCache();
  resetCryptoCache();

  if (tempDir) {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('1. Branding, security headers & unknown API 404', async () => {
  const res = await api('/api/auth/status', { auth: false });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-frame-options'), 'DENY');

  const body = await readJson(res);
  assert.equal(body?.branding?.panelNameFa, 'نکست‌شیلد SSH');
  assert.equal(body?.branding?.primaryColor, '#10b981');

  const notFound = await api('/api/does-not-exist', { auth: false });
  assert.equal(notFound.status, 404);
});

test('2. H2: local loopback allowed, remote loopback blocked', async () => {
  const localRes = await api('/api/servers', {
    method: 'POST',
    json: { mode: 'local', ip: '127.0.0.1', name: 'Local Test' },
  });
  assert.equal(localRes.status, 201, 'local loopback server should be allowed');

  const remoteRes = await api('/api/servers', {
    method: 'POST',
    json: { mode: 'remote', ip: '127.0.0.1', authType: 'managed_key', name: 'Bad Remote' },
  });
  assert.equal(remoteRes.status, 400, 'remote loopback server must be rejected');
});

test('3. H8: remote empty secret rejected on POST, PUT auth switch, and test-connection', async () => {
  const emptySecretPost = await api('/api/servers', {
    method: 'POST',
    json: { mode: 'remote', ip: '203.0.113.10', authType: 'password', secret: '', name: 'No Secret' },
  });
  assert.equal(emptySecretPost.status, 400);

  const managedKeyPost = await api('/api/servers', {
    method: 'POST',
    json: { mode: 'remote', ip: '203.0.113.11', authType: 'managed_key', name: 'Managed Node' },
  });
  assert.equal(managedKeyPost.status, 201);
  const managedBody = await readJson(managedKeyPost);
  const serverId = Number(managedBody?.server?.id);
  assert.ok(Number.isInteger(serverId) && serverId > 0);

  const switchToPassword = await api(`/api/servers/${serverId}`, {
    method: 'PUT',
    json: { authType: 'password' },
  });
  assert.equal(switchToPassword.status, 400);

  // Switch to password WITH secret, then attempt switching to key WITHOUT new secret
  const setPasswordOk = await api(`/api/servers/${serverId}`, {
    method: 'PUT',
    json: { authType: 'password', secret: 'TempRootPass#123' },
  });
  assert.equal(setPasswordOk.status, 200);

  const switchPasswordToKeyWithoutSecret = await api(`/api/servers/${serverId}`, {
    method: 'PUT',
    json: { authType: 'key' },
  });
  assert.equal(switchPasswordToKeyWithoutSecret.status, 400);

  const testConn = await api('/api/servers/test-connection', {
    method: 'POST',
    json: { ip: '203.0.113.10', authType: 'password', secret: '' },
  });
  assert.equal(testConn.status, 400);
});

test('4. C1 + M2: enroll token validates groupId, persists protocol flags & panelUrl', async () => {
  const badGroup = await api('/api/servers/enroll/token', {
    method: 'POST',
    json: { name: 'Bad Group Node', groupId: 99999 },
  });
  assert.equal(badGroup.status, 400);

  const tokenRes = await api('/api/servers/enroll/token', {
    method: 'POST',
    json: {
      name: 'Edge DE',
      enableDropbear: false,
      enableWs: true,
      enableStunnel: false,
      enableUdpGw: true,
      panelUrl: 'https://panel.example.com',
    },
  });
  assert.equal(tokenRes.status, 201);
  const tokenBody = await readJson(tokenRes);
  const token = String(tokenBody?.token || '');
  assert.ok(token.length >= 48);

  const scriptRes = await api(`/api/servers/enroll/script/${encodeURIComponent(token)}`, {
    auth: false,
  });
  assert.equal(scriptRes.status, 200);
  const scriptText = await scriptRes.text();
  assert.ok(scriptText.includes('--ssh-port auto'));
  assert.ok(scriptText.includes('--enable-dropbear 0'));
  assert.ok(scriptText.includes('--enable-ws 1'));
  assert.ok(scriptText.includes('--enable-stunnel 0'));
  assert.ok(scriptText.includes('--enable-udpgw 1'));
  assert.ok(scriptText.includes('https://panel.example.com/api/servers/enroll/complete'));

  // Verify enrollment callback accepts auto-detected sshPort & shifted dropbearPort
  const completeRes = await api('/api/servers/enroll/complete', {
    method: 'POST',
    auth: false,
    json: {
      token,
      ip: '203.0.113.77',
      hostFingerprint: 'SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      osInfo: 'Ubuntu 26.04 LTS',
      sshPort: 7017,
      dropbearPort: 2222,
      wsPort: 8080,
      stunnelPort: 8443,
      udpgwPort: 7301,
    },
  });
  assert.equal(completeRes.status, 201);
  const statusRes = await api(`/api/servers/enroll/status/${encodeURIComponent(token)}`);
  const statusBody = await readJson(statusRes);
  assert.equal(statusBody?.status, 'enrolled');
  assert.equal(statusBody?.server?.sshPort, 7017);
  assert.equal(statusBody?.server?.dropbearPort, 2222);
  assert.equal(statusBody?.server?.wsPort, 8080);

  // Clean up enrolled test node so later tests have clean state
  if (statusBody?.server?.id) {
    await api(`/api/servers/${statusBody.server.id}`, { method: 'DELETE' });
  }

  const badBootstrap = await api('/api/servers/bootstrap-ssh', {
    method: 'POST',
    json: {
      name: 'Bad Boot',
      ip: '203.0.113.55',
      secret: 'RootPass#1',
      groupId: 99999,
    },
  });
  assert.equal(badBootstrap.status, 400);
});

test('5. H1: protocol actions reject fake install/uninstall & openssh stop, and never mutate DB on failure', async () => {
  // Fresh installs default Dropbear off; existing Dropbear-enabled nodes keep
  // their current service until an admin changes it. Enable it here only to
  // exercise protocol stop/port failure paths against a Dropbear-enabled node.
  const seededServer = getDb().prepare('SELECT enable_dropbear, services_status FROM servers WHERE id = 1').get() as any;
  assert.equal(seededServer.enable_dropbear, 0);
  assert.equal(JSON.parse(seededServer.services_status).dropbear, 'inactive');
  getDb()
    .prepare('UPDATE servers SET enable_dropbear = 1, services_status = ? WHERE id = 1')
    .run(JSON.stringify({ openssh: 'active', dropbear: 'active', udpgw: 'active', ws: 'active', stunnel: 'active', fail2ban: 'active' }));

  const installRes = await api('/api/servers/1/protocols', {
    method: 'POST',
    json: { protocol: 'dropbear', action: 'install' },
  });
  assert.equal(installRes.status, 400);

  const uninstallRes = await api('/api/servers/1/protocols', {
    method: 'POST',
    json: { protocol: 'ws', action: 'uninstall' },
  });
  assert.equal(uninstallRes.status, 400);

  const opensshStop = await api('/api/servers/1/protocols', {
    method: 'POST',
    json: { protocol: 'openssh', action: 'stop' },
  });
  assert.equal(opensshStop.status, 400);

  const dropbearStop = await api('/api/servers/1/protocols', {
    method: 'POST',
    json: { protocol: 'dropbear', action: 'stop' },
  });
  const stopBody = await readJson(dropbearStop);
  assert.equal(stopBody?.success, false);
  assert.equal(stopBody?.server?.servicesStatus?.dropbear, 'active');
  assert.equal(stopBody?.server?.enableDropbear, true);

  const dropbearPort = await api('/api/servers/1/protocols', {
    method: 'POST',
    json: { protocol: 'dropbear', action: 'port', port: 2299 },
  });
  const portBody = await readJson(dropbearPort);
  assert.equal(portBody?.success, false);
  assert.equal(portBody?.server?.dropbearPort, 443);
  getDb()
    .prepare('UPDATE servers SET enable_dropbear = 0, services_status = ? WHERE id = 1')
    .run(JSON.stringify({ openssh: 'active', dropbear: 'inactive', udpgw: 'active', ws: 'active', stunnel: 'active', fail2ban: 'active' }));
});

test('6. H6: negative/NaN quotaGb rejected on POST, bulk, and PUT', async () => {
  const negativePost = await api('/api/users', {
    method: 'POST',
    json: { username: 'neg_user', password: 'StrongPass#2026', quotaGb: -10 },
  });
  assert.equal(negativePost.status, 400);

  const nanPost = await api('/api/users', {
    method: 'POST',
    json: { username: 'nan_user', password: 'StrongPass#2026', quotaGb: 'notanumber' },
  });
  assert.equal(nanPost.status, 400);

  const negativeBulk = await api('/api/users/bulk', {
    method: 'POST',
    json: { prefix: 'blk', count: 2, quotaGb: -5 },
  });
  assert.equal(negativeBulk.status, 400);

  const validUser = await api('/api/users', {
    method: 'POST',
    json: { username: 'alice_test', password: 'StrongPass#2026', quotaGb: 10, groupId: 1 },
  });
  assert.equal(validUser.status, 201);
  const validBody = await readJson(validUser);
  const userId = Number(validBody?.user?.id);
  assert.ok(Number.isInteger(userId) && userId > 0);

  const negativePut = await api(`/api/users/${userId}`, {
    method: 'PUT',
    json: { quotaGb: -1 },
  });
  assert.equal(negativePut.status, 400);
});

test('7. H5 + M3 + M4 + M8: public subscription IPv6 brackets, primaryColor, customConfig, and Base64 feed', async () => {
  const ipv6ServerRes = await api('/api/servers', {
    method: 'POST',
    json: {
      mode: 'remote',
      ip: '2001:db8::42',
      authType: 'managed_key',
      name: 'IPv6 Edge',
      customConfig: 'SNI=cdn.example.com',
    },
  });
  assert.equal(ipv6ServerRes.status, 201);
  const ipv6ServerId = Number((await readJson(ipv6ServerRes))?.server?.id);

  const groupRes = await api('/api/groups', {
    method: 'POST',
    json: { name: 'IPv6 Pool', serverIds: [ipv6ServerId] },
  });
  assert.equal(groupRes.status, 201);
  const groupId = Number((await readJson(groupRes))?.group?.id);

  const userRes = await api('/api/users', {
    method: 'POST',
    json: {
      username: 'sub_user',
      password: 'StrongPass#2026',
      quotaGb: 10,
      groupId,
    },
  });
  assert.equal(userRes.status, 201);
  const subToken = String((await readJson(userRes))?.user?.subToken || '');
  assert.ok(subToken.length >= 24);

  const subRes = await api(`/api/users/sub/${encodeURIComponent(subToken)}`, { auth: false });
  assert.equal(subRes.status, 200);
  const subBody = await readJson(subRes);

  assert.equal(subBody?.branding?.primaryColor, '#10b981');
  assert.equal(subBody?.branding?.panelNameFa, 'نکست‌شیلد SSH');
  assert.equal(subBody?.nodes?.length, 1);
  assert.ok(String(subBody.nodes[0].sshUri || '').includes('@[2001:db8::42]:22'));
  assert.equal(subBody.nodes[0].customConfig, 'SNI=cdn.example.com');

  const b64Res = await api(`/api/users/sub/${encodeURIComponent(subToken)}?format=base64`, {
    auth: false,
  });
  assert.equal(b64Res.status, 200);
  const decoded = Buffer.from((await b64Res.text()).trim(), 'base64').toString('utf8');
  assert.ok(decoded.includes('@[2001:db8::42]:22'));
});

test('8. C3: reset-usage, extend, and bulk-action never unlock disabled/expired/over-quota users', async () => {
  const db = getDb();
  const alice = db
    .prepare('SELECT id FROM users WHERE username = ?')
    .get('alice_test') as { id: number };
  assert.ok(alice);

  // Disable alice and clear pending queue
  const toggleOff = await api(`/api/users/${alice.id}/toggle`, { method: 'POST' });
  assert.equal(toggleOff.status, 200);
  db.prepare('DELETE FROM node_sync_queue').run();

  const resetRes = await api(`/api/users/${alice.id}/reset-usage`, { method: 'POST' });
  assert.equal(resetRes.status, 200);
  assert.equal((await readJson(resetRes))?.user?.status, 'disabled');

  const unlockJobs = db
    .prepare("SELECT COUNT(*) AS c FROM node_sync_queue WHERE action = 'unlock_user'")
    .get() as { c: number };
  assert.equal(unlockJobs.c, 0, 'reset-usage must not queue unlock_user for disabled user');

  const extendDisabled = await api(`/api/users/${alice.id}/extend`, {
    method: 'POST',
    json: { days: 30 },
  });
  assert.equal(extendDisabled.status, 200);
  assert.equal((await readJson(extendDisabled))?.user?.status, 'disabled');

  // Create over-quota user
  const overQuotaRes = await api('/api/users', {
    method: 'POST',
    json: { username: 'quota_user', password: 'StrongPass#2026', quotaGb: 1, groupId: 1 },
  });
  assert.equal(overQuotaRes.status, 201);
  const overQuotaId = Number((await readJson(overQuotaRes))?.user?.id);

  db.prepare("UPDATE users SET used_bytes = quota_bytes, status = 'quota_exceeded' WHERE id = ?").run(overQuotaId);

  const extendOverQuota = await api(`/api/users/${overQuotaId}/extend`, {
    method: 'POST',
    json: { days: 30 },
  });
  assert.equal(extendOverQuota.status, 200);
  assert.equal((await readJson(extendOverQuota))?.user?.status, 'quota_exceeded');

  const bulkExtend = await api('/api/users/bulk-action', {
    method: 'POST',
    json: { action: 'extend', userIds: [overQuotaId], days: 30 },
  });
  assert.equal(bulkExtend.status, 200);
  const afterBulk = db.prepare('SELECT status FROM users WHERE id = ?').get(overQuotaId) as { status: string };
  assert.equal(afterBulk.status, 'quota_exceeded');
});

test('9. M9 + M11: fail2ban errors surface as 502 without false DB insert; sync-users queues failed syncs', async () => {
  const db = getDb();
  const banRes = await api('/api/system/security/bans', {
    method: 'POST',
    json: { serverId: 1, ip: '198.51.100.77', reason: 'Test ban' },
  });
  assert.equal(banRes.status, 502);
  const banCount = (db.prepare('SELECT COUNT(*) AS c FROM banned_ips').get() as { c: number }).c;
  assert.equal(banCount, 0);

  db.prepare('DELETE FROM node_sync_queue').run();
  const syncRes = await api('/api/servers/1/sync-users', { method: 'POST' });
  assert.equal(syncRes.status, 200);
  const syncBody = await readJson(syncRes);
  assert.ok(syncBody.queued > 0, 'failed sync-users must queue users into node_sync_queue');
  const queueRows = (db.prepare('SELECT COUNT(*) AS c FROM node_sync_queue WHERE server_id = 1').get() as { c: number }).c;
  assert.equal(queueRows, syncBody.queued);
});

test('10. C2: backup export excludes internal keys; restore validates JSON, preserves control key, wipes enrollments', async () => {
  const db = getDb();
  // Ensure control-plane keypair exists
  const keyRes = await api('/api/servers/control-key');
  assert.equal(keyRes.status, 200);
  const keyBefore = db
    .prepare("SELECT value FROM settings WHERE key = 'controlPlanePrivateKeyEnc'")
    .get() as { value: string };
  assert.ok(keyBefore?.value);

  const exportRes = await api('/api/system/backup/export');
  assert.equal(exportRes.status, 200);
  assert.ok((exportRes.headers.get('content-disposition') || '').includes('nextshield-backup-'));
  const exportBody = await readJson(exportRes);
  assert.equal(exportBody.schemaVersion, 2);
  assert.equal(
    exportBody.settings.some((s: any) => s.key === 'controlPlanePrivateKeyEnc'),
    false
  );

  // Reject malformed services_status JSON
  const badServices = await api('/api/system/backup/restore', {
    method: 'POST',
    json: {
      ...exportBody,
      servers: [{ ...exportBody.servers[0], services_status: '{NOT_VALID_JSON' }],
    },
  });
  assert.equal(badServices.status, 400);

  // Reject malformed group server_ids JSON
  const badGroups = await api('/api/system/backup/restore', {
    method: 'POST',
    json: {
      ...exportBody,
      groups: [{ ...exportBody.groups[0], server_ids: '{BAD_JSON' }],
    },
  });
  assert.equal(badGroups.status, 400);

  // Ensure an enrollment row exists before valid restore
  const enrollCountBefore = (db.prepare('SELECT COUNT(*) AS c FROM node_enrollments').get() as { c: number }).c;
  assert.ok(enrollCountBefore > 0);

  // Valid restore that attempts to inject a bogus controlPlanePrivateKeyEnc
  const restoreRes = await api('/api/system/backup/restore', {
    method: 'POST',
    json: {
      ...exportBody,
      settings: [
        ...exportBody.settings,
        { key: 'controlPlanePrivateKeyEnc', value: 'INJECTED-FAKE-KEY' },
      ],
    },
  });
  assert.equal(restoreRes.status, 200);

  const keyAfter = db
    .prepare("SELECT value FROM settings WHERE key = 'controlPlanePrivateKeyEnc'")
    .get() as { value: string };
  assert.equal(keyAfter.value, keyBefore.value, 'restore must never overwrite controlPlanePrivateKeyEnc');

  const enrollCountAfter = (db.prepare('SELECT COUNT(*) AS c FROM node_enrollments').get() as { c: number }).c;
  assert.equal(enrollCountAfter, 0, 'restore must wipe stale node_enrollments');

  // Panel endpoints stay healthy (no HTTP 500)
  assert.equal((await api('/api/servers')).status, 200);
  assert.equal((await api('/api/groups')).status, 200);
});

test('11. Pure domain unit checks (backup validator, buildSshUri, lock helpers, parseQuotaGb)', () => {
  assert.equal(buildSshUri('alice', '', '1.1.1.1', 22, 'Node'), null);
  assert.equal(
    buildSshUri('alice', 'p@ss', '2001:db8::1', 2222, 'EU Node'),
    'ssh://alice:p%40ss@[2001:db8::1]:2222#EU%20Node'
  );

  assert.equal(
    shouldUserBeLocked({ status: 'disabled', quota_bytes: 0, used_bytes: 0, expires_at: null }),
    true
  );
  assert.equal(
    reconcileStoredUserStatus({
      status: 'active',
      quota_bytes: 100,
      used_bytes: 100,
      expires_at: null,
    }),
    'quota_exceeded'
  );

  assert.equal(parseQuotaGb(-1).ok, false);
  assert.equal(parseQuotaGb('abc').ok, false);
  assert.deepEqual(parseQuotaGb(0), { ok: true, value: 0 });
  assert.deepEqual(parseQuotaGb('1.25'), { ok: true, value: 1.25 });

  const invalidBackup = validateAndNormalizeBackupPayload({
    schemaVersion: 2,
    servers: [{ id: 1, name: 'S1', ip: '127.0.0.1', mode: 'local', stats_history: [{ cpu: 'bad' }] }],
    groups: [],
    users: [],
  });
  assert.equal(invalidBackup.ok, false);
});

test('12. Unlimited expiry/devices lifecycle, client portal privacy, and backup round-trip', async () => {
  const db = getDb();

  // Reject negative or >100 maxConnections
  const badMaxConn = await api('/api/users', {
    method: 'POST',
    json: { username: 'bad_conn', password: 'StrongPass#2026', maxConnections: -1, groupId: 1 },
  });
  assert.equal(badMaxConn.status, 400);

  // Create fully unlimited VIP user (quota=0, expiryMode=unlimited, maxConnections=0)
  const vipRes = await api('/api/users', {
    method: 'POST',
    json: {
      name: 'VIP Unlimited',
      username: 'vip_unlim',
      password: 'VipPass#2026',
      groupId: 1,
      quotaGb: 0,
      expiryMode: 'unlimited',
      expiryDays: 0,
      maxConnections: 0,
      note: 'SECRET ADMIN INTERNAL NOTE',
    },
  });
  assert.equal(vipRes.status, 201);
  const vipUser = (await readJson(vipRes))?.user;
  assert.equal(vipUser.expiryMode, 'unlimited');
  assert.equal(vipUser.expiryDays, 0);
  assert.equal(vipUser.expiresAt, null);
  assert.equal(vipUser.quotaBytes, 0);
  assert.equal(vipUser.maxConnections, 0);
  assert.equal(vipUser.status, 'active');

  // Extend must preserve unlimited mode (never downgrade to 30-day fixed expiry)
  const extRes = await api(`/api/users/${vipUser.id}/extend`, { method: 'POST', json: { days: 30 } });
  assert.equal(extRes.status, 200);
  const extUser = (await readJson(extRes))?.user;
  assert.equal(extUser.expiryMode, 'unlimited');
  assert.equal(extUser.expiresAt, null);

  // Public subscription exposes unlimited headers & never leaks internal admin note
  const subRes = await api(`/api/users/sub/${vipUser.subToken}`, { auth: false });
  assert.equal(subRes.status, 200);
  assert.ok((subRes.headers.get('subscription-userinfo') || '').includes('total=0; expire=0'));
  const subBody = await readJson(subRes);
  assert.equal(subBody.expiryMode, 'unlimited');
  assert.equal(subBody.maxConnections, 0);
  assert.equal('note' in subBody, false);

  // Client login & /api/auth/me must strip internal admin fields and withhold servers when inactive
  const clientLogin = await api('/api/auth/login', {
    method: 'POST',
    auth: false,
    json: { username: 'vip_unlim', password: 'VipPass#2026' },
  });
  assert.equal(clientLogin.status, 200);
  const clientToken = (await readJson(clientLogin))?.token;
  assert.ok(clientToken);

  const observed = new Date().toISOString();
  db.prepare('UPDATE servers SET sessions_checked_at=?, traffic_checked_at=? WHERE id=1').run(observed, observed);
  const addSession = db.prepare('INSERT INTO sessions (id,user_id,username,server_id,client_ip,pid,protocol,started_at) VALUES (?,?,?,1,?,?,?,?)');
  addSession.run('test-vip', vipUser.id, 'vip_unlim', '2001:db8::123', 4321, 'openssh', observed);
  addSession.run('test-proxy', vipUser.id, 'vip_unlim', '127.0.0.1', 4322, 'dropbear', observed);
  addSession.run('test-other', null, 'other', '192.0.2.91', 4323, 'openssh', observed);
  const meRes = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${clientToken}` },
  });
  assert.equal(meRes.status, 200);
  const meBody = await meRes.json();
  assert.equal(meBody.user.expiryMode, 'unlimited');
  assert.equal(meBody.user.maxConnections, 0);
  assert.equal(meBody.user.activeSessions, 2);
  assert.deepEqual(meBody.user.connections.map((item: any) => item.clientIp).sort(), ['2001:db8::123', null]);
  assert.equal('pid' in meBody.user.connections[0], false);
  const activity = async () => (await fetch(baseUrl + '/api/auth/client/activity', {
    headers: { Authorization: 'Bearer ' + clientToken },
  })).json();
  const fresh = await activity();
  assert.equal(fresh.sessionsIncomplete, false);
  assert.equal(fresh.connections.length, 2);
  assert.equal('tunnelPassword' in fresh, false);
  db.prepare("UPDATE servers SET sessions_checked_at=NULL WHERE id=1").run();
  const stale = await activity();
  assert.equal(stale.sessionsIncomplete, true);
  assert.deepEqual(stale.connections, []);
  db.prepare("DELETE FROM sessions WHERE id IN ('test-vip','test-proxy','test-other')").run();
  assert.equal('note' in meBody.user, false);
  assert.ok(Array.isArray(meBody.servers));
  if (meBody.servers.length > 0) {
    assert.equal('servicesStatus' in meBody.servers[0], false);
    assert.equal('mode' in meBody.servers[0], false);
  }

  // Backup export + restore preserves unlimited user cleanly
  const expRes = await api('/api/system/backup/export');
  assert.equal(expRes.status, 200);
  const expPayload = await readJson(expRes);
  const norm = validateAndNormalizeBackupPayload(expPayload);
  assert.equal(norm.ok, true);

  // Expire user manually and verify /api/auth/me withholds servers & tunnelPassword
  db.prepare("UPDATE users SET expiry_mode = 'fixed', expiry_days = 30, expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(
    vipUser.id
  );
  const expiredMeRes = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${clientToken}` },
  });
  assert.equal(expiredMeRes.status, 200);
  const expiredMe = await expiredMeRes.json();
  assert.equal(expiredMe.user.status, 'expired');
  assert.equal(expiredMe.user.tunnelPassword, '');
  assert.deepEqual(expiredMe.servers, []);
});

test('13. Client login fix (case-insensitive & admin collision prevention), client self-service security, and Plans CRUD', async () => {
  const db = getDb();
  // 1. Creating a VPN user with the same username as a non-reserved admin (e.g. 'manager') must return 409
  db.prepare("INSERT OR IGNORE INTO admins (username, password_hash, created_at) VALUES ('manager', 'dummy', ?)").run(
    new Date().toISOString()
  );
  const collideRes = await api('/api/users', {
    method: 'POST',
    json: { username: 'manager', password: 'ClientPass#2026', groupId: 1 },
  });
  assert.equal(collideRes.status, 409);
  db.prepare("DELETE FROM admins WHERE username = 'manager'").run();

  // 2. Create a client and log in with uppercase username variant
  const createRes = await api('/api/users', {
    method: 'POST',
    json: { name: 'Self Secure', username: 'selfsec', password: 'InitPass#2026', groupId: 1 },
  });
  assert.equal(createRes.status, 201);
  const createdUser = (await readJson(createRes))?.user;
  assert.equal(createdUser.subEnabled, true);

  const loginRes = await api('/api/auth/login', {
    method: 'POST',
    auth: false,
    json: { username: 'SelfSec', password: 'InitPass#2026' },
  });
  assert.equal(loginRes.status, 200);
  const clientToken = (await readJson(loginRes))?.token;
  assert.ok(clientToken);

  // 3. Client disables public sub link -> /api/users/sub/:token returns 404
  const toggleOffRes = await fetch(`${baseUrl}/api/auth/client/toggle-sub`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${clientToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: false }),
  });
  assert.equal(toggleOffRes.status, 200);
  assert.equal((await toggleOffRes.json()).subEnabled, false);

  const blockedSub = await api(`/api/users/sub/${createdUser.subToken}`, { auth: false });
  assert.equal(blockedSub.status, 404);

  // 4. Client re-enables and rotates public sub link -> old token 404, new token 200
  const toggleOnRes = await fetch(`${baseUrl}/api/auth/client/toggle-sub`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${clientToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(toggleOnRes.status, 200);

  const rotSubRes = await fetch(`${baseUrl}/api/auth/client/rotate-sub`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${clientToken}` },
  });
  assert.equal(rotSubRes.status, 200);
  const newSubToken = (await rotSubRes.json()).subToken;
  assert.ok(newSubToken && newSubToken !== createdUser.subToken);
  assert.equal((await api(`/api/users/sub/${createdUser.subToken}`, { auth: false })).status, 404);
  assert.equal((await api(`/api/users/sub/${newSubToken}`, { auth: false })).status, 200);

  // 5. Client rotates tunnel password -> old password fails login, new password succeeds
  const rotPassRes = await fetch(`${baseUrl}/api/auth/client/rotate-password`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${clientToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ newPassword: 'RotatedPass#2026' }),
  });
  assert.equal(rotPassRes.status, 200);
  assert.equal((await rotPassRes.json()).tunnelPassword, 'RotatedPass#2026');

  const oldPassLogin = await api('/api/auth/login', {
    method: 'POST',
    auth: false,
    json: { username: 'selfsec', password: 'InitPass#2026' },
  });
  assert.equal(oldPassLogin.status, 401);

  const newPassLogin = await api('/api/auth/login', {
    method: 'POST',
    auth: false,
    json: { username: 'selfsec', password: 'RotatedPass#2026' },
  });
  assert.equal(newPassLogin.status, 200);

  // 6. Admin Plans CRUD & Client Portal catalog + renewalUrl + Backup round-trip
  const listPlansRes = await api('/api/plans');
  assert.equal(listPlansRes.status, 200);
  const seededPlans = await readJson(listPlansRes);
  assert.ok(Array.isArray(seededPlans) && seededPlans.length >= 4);

  const createPlanRes = await api('/api/plans', {
    method: 'POST',
    json: {
      name: 'Gold 100GB',
      description: 'Fast EU nodes',
      groupId: 1,
      quotaGb: 100,
      expiryMode: 'fixed',
      expiryDays: 30,
      maxConnections: 3,
      price: 250000,
      currency: 'IRT',
      isPublic: true,
      isActive: true,
    },
  });
  assert.equal(createPlanRes.status, 201);
  const goldPlan = await readJson(createPlanRes);
  assert.equal(goldPlan.name, 'Gold 100GB');
  assert.equal(goldPlan.price, 250000);

  // Set renewalUrl via settings (also reject unsafe javascript: URL)
  const badUrlRes = await api('/api/system/settings', {
    method: 'PUT',
    json: { renewalUrl: 'javascript:alert(1)' },
  });
  assert.equal(badUrlRes.status, 400);

  const goodUrlRes = await api('/api/system/settings', {
    method: 'PUT',
    json: { renewalUrl: '@nextshield_support' },
  });
  assert.equal(goodUrlRes.status, 200);

  // Client /api/auth/me exposes public plans & normalized https://t.me/ link
  const meRes = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${clientToken}` },
  });
  assert.equal(meRes.status, 200);
  const meData = await meRes.json();
  assert.equal(meData.renewalUrl, 'https://t.me/nextshield_support');
  assert.ok(meData.availablePlans.some((p: any) => p.id === goldPlan.id));

  // Backup export includes plans & passes strict backup validator
  const expRes = await api('/api/system/backup/export');
  assert.equal(expRes.status, 200);
  const expData = await readJson(expRes);
  assert.ok(Array.isArray(expData.plans) && expData.plans.some((p: any) => p.name === 'Gold 100GB'));
  const backupCheck = validateAndNormalizeBackupPayload(expData);
  assert.equal(backupCheck.ok, true, 'error' in backupCheck ? backupCheck.error : '');

  // Delete created plan cleanly
  const delPlanRes = await api(`/api/plans/${goldPlan.id}`, { method: 'DELETE' });
  assert.equal(delPlanRes.status, 200);
});

test('Usage combines independent counters, ignores duplicate polls and rolls back invalid samples', () => {
  const db = getDb();
  const user = db.prepare('SELECT id, username, used_bytes FROM users LIMIT 1').get()!;
  const name = String(user.username);
  const usage = () => Number(db.prepare('SELECT used_bytes FROM users WHERE id=?').get(user.id)!.used_bytes) - Number(user.used_bytes);
  const sample = {boot: 'first', counters: {rx: {[name]: 1000}, tx4: {[name]: 22}, tx6: {[name]: 8}}, errors: []};
  db.prepare("INSERT OR REPLACE INTO usage_checkpoints(server_id,user_id,source,boot,bytes) VALUES (1,?,'rx','baseline',0)").run(user.id);
  recordTraffic(1, {boot:'old', counters:{rx:{[name]:999999}}, errors:[]});
  assert.equal(usage(), 0, 'backup totals must not be re-charged');
  recordTraffic(1, {boot:'old', counters:{rx:{[name]:999999}}, errors:[]});
  assert.equal(usage(), 0);
  db.prepare('DELETE FROM usage_checkpoints WHERE server_id=1 AND user_id=?').run(user.id);
  recordTraffic(1, sample);
  recordTraffic(1, sample);
  assert.equal(usage(), 1030);
  recordTraffic(1, { ...sample, counters: {tx4: {[name]: 30}}, errors: ['rx unavailable'] });
  assert.equal(usage(), 1038);
  assert.throws(() => recordTraffic(1, {...sample, counters:{rx:{[name]:2000}, tx6:{[name]: -1}}}));
  assert.equal(usage(), 1038);
  recordTraffic(1, {...sample, counters:{rx:{[name]:2000}, tx6:{[name]: 2}}});
  assert.equal(usage(), 2040);
  recordTraffic(1, {...sample, boot:'second'});
  assert.equal(usage(), 3070);
});

test('settled usage agrees across SQLite, admin, signed-in client, activity and public subscription', async () => {
  const db = getDb();
  const username = 'usage_agreement';
  const password = 'LocalTest#2026';
  const created = await api('/api/users', {
    method: 'POST', json: { username, password, quotaGb: 1, groupId: 1 },
  });
  assert.equal(created.status, 201);
  const { user } = await readJson(created);
  const login = await api('/api/auth/login', { method: 'POST', auth: false, json: { username, password } });
  assert.equal(login.status, 200);
  const headers = { Authorization: 'Bearer ' + (await readJson(login)).token };
  const sample = { boot: 'usage-test', counters: { rx: { [username]: 1100000000 }, tx4: { [username]: 12345 } }, errors: [] };
  recordTraffic(1, sample);
  recordTraffic(1, sample);
  const [users, me, activity, sub] = await Promise.all([
    api('/api/users'), fetch(baseUrl + '/api/auth/me', { headers }),
    fetch(baseUrl + '/api/auth/client/activity', { headers }),
    api('/api/users/sub/' + user.subToken, { auth: false }),
  ]);
  for (const res of [users, me, activity, sub]) assert.equal(res.status, 200);
  const adminRow = (await readJson(users)).find((u: any) => u.id === user.id);
  const client = (await readJson(me)).user;
  const current = await readJson(activity);
  const publicPage = await readJson(sub);
  const stored = db.prepare('SELECT used_bytes FROM users WHERE id=?').get(user.id)!;
  assert.equal(stored.used_bytes, 1100012345);
  for (const item of [adminRow, client, current, publicPage]) {
    assert.equal(item.usedBytes, stored.used_bytes);
    assert.equal(item.status, 'quota_exceeded');
  }
  assert.equal('connections' in publicPage, false);
});
