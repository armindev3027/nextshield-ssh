import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';

import { createApiApp } from './app';
import { closeDb, getDb } from './db';
import { resetConfigCache } from './config';
import { encryptSecret, hashPasswordAsync, resetCryptoCache, tryDecryptSecret } from './crypto';
import { buildBatchUserSyncScript, formatLinuxAccountExpiry } from './domain/rules';
import { nodeExecutor } from './services/NodeExecutor';
import { processPendingSyncQueue, enqueueNodeSync } from './services/SyncQueue';
import { activateFirstConnections } from './services/FirstConnect';
import {
  resetPredictiveQuotaSamplingState,
  runHousekeepingTick,
  runPredictiveQuotaStep,
  setSchedulerTimingObserver,
  startScheduler,
  stopPredictiveTrafficSampler,
  stopScheduler,
  waitForPendingEnforcement,
  type SchedulerTimingEvent,
} from './services/Scheduler';
import {
  invalidateTrafficSampleState,
  nextTrafficSampleToken,
  recordTraffic,
} from './services/Traffic';

let tempDir = '';
let server: http.Server;
let baseUrl = '';
let adminCookie = '';
let adminBearer = '';
let originalEnv: Record<string, string | undefined> = {};

interface SimUser {
  password: string;
  expiresAt: string | null;
  maxConnections: number;
  quotaBytes: number;
  locked: boolean;
}

interface SimNode {
  online: boolean;
  users: Map<string, SimUser>;
  sessions: Array<{ username: string; pid: number; clientIp: string; protocol: string; startedAt: string }>;
}

let physicalNodes = new Map<string, SimNode>();
let networkCalls: Array<{
  kind: string;
  nodeKey: string;
  username?: string;
  usernames?: string[];
  locked?: boolean;
  at?: number;
}> = [];
let trafficHandlers = new Map<string, (srv: any, callIndex: number) => Promise<any> | any>();
let trafficCallCounts = new Map<string, number>();
let sessionHandlers = new Map<string, (srv: any) => Promise<any> | any>();
const originalExecutorMethods: Record<string, any> = {};

function nodeKeyForServer(serverRecord: any): string {
  return `${serverRecord.mode === 'local' ? 'local' : 'remote'}|${String(serverRecord.ip || '').trim().toLowerCase()}|${Number(serverRecord.ssh_port)}`;
}

function ensurePhysicalNode(ip: string, online = true, mode = 'remote', port = 22): SimNode {
  const key = `${mode}|${ip.toLowerCase()}|${port}`;
  let node = physicalNodes.get(key);
  if (!node) {
    node = { online, users: new Map(), sessions: [] };
    physicalNodes.set(key, node);
  } else {
    node.online = online;
  }
  return node;
}

function setNodeOnline(ip: string, online: boolean, mode = 'remote', port = 22): void {
  ensurePhysicalNode(ip, online, mode, port).online = online;
}

function getPhysicalNode(serverRecord: any): SimNode {
  const key = nodeKeyForServer(serverRecord);
  let node = physicalNodes.get(key);
  if (!node) {
    node = { online: true, users: new Map(), sessions: [] };
    physicalNodes.set(key, node);
  }
  return node;
}

function installNodeSimulator() {
  const methods = [
    'syncUser',
    'syncUsersBatch',
    'setUserLock',
    'deleteUser',
    'readLiveSessions',
    'collectUserTraffic',
    'collectMetrics',
    'killPid',
    'kickUserSessions',
  ] as const;
  for (const name of methods) {
    originalExecutorMethods[name] = (nodeExecutor as any)[name];
  }

  (nodeExecutor as any).syncUser = async (srv: any, params: any) => {
    const key = nodeKeyForServer(srv);
    const node = getPhysicalNode(srv);
    networkCalls.push({ kind: 'sync_user', nodeKey: key, username: params.username, locked: Boolean(params.locked), at: performance.now() });
    if (!node.online) {
      return { ok: false, sandbox: false, stdout: '', stderr: 'Simulated node offline', code: 1 };
    }
    node.users.set(params.username, {
      password: params.password,
      expiresAt: params.expiresAt,
      maxConnections: params.maxConnections,
      quotaBytes: params.quotaBytes,
      locked: Boolean(params.locked),
    });
    return { ok: true, sandbox: false, stdout: '', stderr: '', code: 0 };
  };

  (nodeExecutor as any).syncUsersBatch = async (srv: any, specs: any[]) => {
    const key = nodeKeyForServer(srv);
    const node = getPhysicalNode(srv);
    networkCalls.push({ kind: 'sync_batch', nodeKey: key, usernames: specs.map(s => s.username), at: performance.now() });
    if (!node.online) {
      return { ok: false, syncedCount: 0, failedCount: specs.length, sandbox: false, stderr: 'Simulated node offline' };
    }
    for (const spec of specs) {
      node.users.set(spec.username, {
        password: spec.password,
        expiresAt: spec.expiresAt,
        maxConnections: spec.maxConnections,
        quotaBytes: spec.quotaBytes,
        locked: Boolean(spec.locked),
      });
    }
    return { ok: true, syncedCount: specs.length, failedCount: 0, sandbox: false, stderr: '' };
  };

  (nodeExecutor as any).setUserLock = async (srv: any, username: string, locked: boolean) => {
    const key = nodeKeyForServer(srv);
    const node = getPhysicalNode(srv);
    networkCalls.push({ kind: 'set_lock', nodeKey: key, username, locked, at: performance.now() });
    if (!node.online) {
      return { ok: false, sandbox: false, stdout: '', stderr: 'Simulated node offline', code: 1 };
    }
    const existing = node.users.get(username);
    if (existing) existing.locked = locked;
    if (locked) {
      node.sessions = node.sessions.filter(s => s.username !== username);
    }
    return { ok: true, sandbox: false, stdout: '', stderr: '', code: 0 };
  };

  (nodeExecutor as any).deleteUser = async (srv: any, username: string) => {
    const key = nodeKeyForServer(srv);
    const node = getPhysicalNode(srv);
    networkCalls.push({ kind: 'delete_user', nodeKey: key, username, at: performance.now() });
    if (!node.online) {
      return { ok: false, sandbox: false, stdout: '', stderr: 'Simulated node offline', code: 1 };
    }
    node.users.delete(username);
    return { ok: true, sandbox: false, stdout: '', stderr: '', code: 0 };
  };

  (nodeExecutor as any).readLiveSessions = async (srv: any) => {
    const key = nodeKeyForServer(srv);
    networkCalls.push({ kind: 'sessions', nodeKey: key, at: performance.now() });
    const handler = sessionHandlers.get(key);
    if (handler) return await handler(srv);
    const node = getPhysicalNode(srv);
    if (!node.online) {
      return { sessions: [], sandbox: false, ok: false, error: 'Simulated node offline' };
    }
    return {
      sessions: node.sessions.map(s => ({ ...s })),
      sandbox: false,
      ok: true,
    };
  };

  (nodeExecutor as any).collectUserTraffic = async (srv: any) => {
    const key = nodeKeyForServer(srv);
    const callIndex = (trafficCallCounts.get(key) || 0) + 1;
    trafficCallCounts.set(key, callIndex);
    networkCalls.push({ kind: 'traffic', nodeKey: key, at: performance.now() });
    const handler = trafficHandlers.get(key);
    if (handler) return await handler(srv, callIndex);
    return null;
  };
  (nodeExecutor as any).collectMetrics = async (srv: any) => {
    const key = nodeKeyForServer(srv);
    networkCalls.push({ kind: 'metrics', nodeKey: key, at: performance.now() });
    const node = getPhysicalNode(srv);
    if (!node.online) {
      return {
        cpuUsage: 0,
        ramUsage: 0,
        diskUsage: 0,
        uptime: '',
        networkIn: 0,
        networkOut: 0,
        services: {},
        sandbox: false,
        reachable: false,
        latencyMs: 0,
        error: 'Simulated node offline',
      };
    }
    return {
      cpuUsage: 1,
      ramUsage: 1,
      diskUsage: 1,
      uptime: 'up',
      networkIn: 0,
      networkOut: 0,
      services: {},
      sandbox: false,
      reachable: true,
      latencyMs: 1,
    };
  };
  (nodeExecutor as any).killPid = async () => ({ ok: true, sandbox: false, stdout: '', stderr: '', code: 0 });
  (nodeExecutor as any).kickUserSessions = async () => ({ ok: true, killedCount: 0, sandbox: false });
}

function restoreNodeSimulator() {
  for (const [name, fn] of Object.entries(originalExecutorMethods)) {
    (nodeExecutor as any)[name] = fn;
  }
}

async function readJson(res: Response): Promise<any> {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function api(routePath: string, opts: RequestInit & { auth?: boolean; json?: unknown } = {}): Promise<Response> {
  const { auth = true, json, headers: extraHeaders, ...rest } = opts;
  const headers = new Headers(extraHeaders || {});
  headers.set('X-Requested-With', 'NextShield');
  if (json !== undefined) headers.set('Content-Type', 'application/json');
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

function resetWorld(): void {
  const db = getDb();
  db.exec(`
    DELETE FROM node_sync_queue;
    DELETE FROM usage_checkpoints;
    DELETE FROM sessions;
    DELETE FROM banned_ips;
    DELETE FROM users;
    DELETE FROM groups;
    DELETE FROM servers;
    DELETE FROM plans;
    DELETE FROM announcements;
    DELETE FROM logs;
    DELETE FROM auth_sessions WHERE role = 'client';
  `);
  physicalNodes = new Map();
  networkCalls = [];
  trafficHandlers = new Map();
  trafficCallCounts = new Map();
  sessionHandlers = new Map();
  setSchedulerTimingObserver(null);
}

function addServer(id: number, name: string, ip: string, opts: { mode?: string; sshPort?: number; fingerprint?: string } = {}): void {
  getDb()
    .prepare(
      `INSERT INTO servers (id, name, ip, location, mode, ssh_port, auth_type, host_fingerprint, status, created_at)
       VALUES (?, ?, ?, 'Test', ?, ?, ?, ?, 'online', ?)`
    )
    .run(
      id,
      name,
      ip,
      opts.mode || 'remote',
      opts.sshPort || 22,
      opts.mode === 'local' ? 'local' : 'managed_key',
      opts.fingerprint || '',
      new Date().toISOString()
    );
}

function addGroup(id: number, name: string, serverIds: number[]): void {
  getDb()
    .prepare('INSERT INTO groups (id, name, description, server_ids, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, name, '', JSON.stringify(serverIds), new Date().toISOString());
}

function addUser(input: {
  id: number;
  username: string;
  groupId: number | null;
  password?: string;
  encryptedPassword?: string;
  quotaBytes?: number;
  usedBytes?: number;
  expiryMode?: string;
  expiryDays?: number;
  expiresAt?: string | null;
  firstConnectedAt?: string | null;
  maxConnections?: number;
  status?: string;
}): void {
  const now = new Date().toISOString();
  const password = input.password || 'UserPass#2026';
  getDb()
    .prepare(
      `INSERT INTO users (
        id, username, name, password_hash, encrypted_tunnel_password, group_id,
        quota_bytes, used_bytes, expiry_mode, expiry_days, expires_at, first_connected_at,
        max_connections, enable_udpgw, status, note, sub_token, sub_enabled, created_at
      ) VALUES (?, ?, ?, 'hash', ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, '', ?, 1, ?)`
    )
    .run(
      input.id,
      input.username,
      input.username,
      input.encryptedPassword ?? encryptSecret(password),
      input.groupId,
      input.quotaBytes ?? 0,
      input.usedBytes ?? 0,
      input.expiryMode ?? 'fixed',
      input.expiryDays ?? 30,
      input.expiresAt ?? null,
      input.firstConnectedAt ?? null,
      input.maxConnections ?? 2,
      input.status ?? 'active',
      crypto.randomBytes(16).toString('hex'),
      now
    );
}

function backupServer(
  id: number,
  name: string,
  ip: string,
  opts: { mode?: string; sshPort?: number; fingerprint?: string; status?: string } = {}
) {
  return {
    id,
    name,
    ip,
    location: 'Test',
    mode: opts.mode || 'remote',
    ssh_port: opts.sshPort || 22,
    dropbear_port: 443,
    ws_port: 80,
    stunnel_port: 444,
    udpgw_port: 7300,
    enable_dropbear: 1,
    enable_ws: 1,
    enable_stunnel: 1,
    enable_udpgw: 1,
    ssh_username: 'root',
    auth_type: opts.mode === 'local' ? 'local' : 'managed_key',
    encrypted_secret: '',
    host_fingerprint: opts.fingerprint || '',
    os_info: '',
    latency_ms: 1,
    custom_config: '',
    status: opts.status || 'online',
    services_status: '{}',
    stats_history: '[]',
    created_at: new Date().toISOString(),
  };
}

function backupGroup(id: number, name: string, serverIds: number[]) {
  return {
    id,
    name,
    description: '',
    server_ids: JSON.stringify(serverIds),
    created_at: new Date().toISOString(),
  };
}

function backupUser(input: {
  id: number;
  username: string;
  groupId: number | null;
  password?: string;
  encryptedPassword?: string;
  quotaBytes?: number;
  usedBytes?: number;
  expiryMode?: string;
  expiryDays?: number;
  expiresAt?: string | null;
  firstConnectedAt?: string | null;
  maxConnections?: number;
  status?: string;
}) {
  return {
    id: input.id,
    username: input.username,
    name: input.username,
    password_hash: 'hash',
    encrypted_tunnel_password: input.encryptedPassword ?? encryptSecret(input.password || 'UserPass#2026'),
    group_id: input.groupId,
    quota_bytes: input.quotaBytes ?? 0,
    used_bytes: input.usedBytes ?? 0,
    expiry_mode: input.expiryMode ?? 'fixed',
    expiry_days: input.expiryDays ?? 30,
    expires_at: input.expiresAt ?? null,
    first_connected_at: input.firstConnectedAt ?? null,
    max_connections: input.maxConnections ?? 2,
    enable_udpgw: 1,
    status: input.status ?? 'active',
    note: '',
    sub_token: crypto.randomBytes(16).toString('hex'),
    sub_enabled: 1,
    created_at: new Date().toISOString(),
  };
}

function makeBackup(servers: any[], groups: any[], users: any[], plans: any[] = []) {
  return {
    schemaVersion: 2,
    exportedAt: new Date().toISOString(),
    settings: [],
    servers,
    groups,
    users,
    plans,
    announcements: [],
  };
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

  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nextshield-reliability-'));
  process.env.NEXTSHIELD_DATA_DIR = tempDir;
  process.env.VAULT_SECRET = 'reliability-test-vault-secret-32chars!';
  process.env.NEXTSHIELD_SANDBOX_MODE = 'false';
  process.env.NEXTSHIELD_ENABLE_HOST_EXEC = 'false';

  resetConfigCache();
  resetCryptoCache();
  closeDb();
  installNodeSimulator();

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
  assert.equal(bootstrap.status, 201);
  const bootBody = await readJson(bootstrap);
  adminCookie = (bootstrap.headers.get('set-cookie') || '').split(';')[0];
  adminBearer = bootBody?.token || '';
  assert.ok(adminCookie || adminBearer);
});

after(async () => {
  restoreNodeSimulator();
  if (server) {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
  closeDb();
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetConfigCache();
  resetCryptoCache();
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
});

test('first-connect race activates exactly once, syncs exact expiry/limits, and ignores unlimited accounts', async () => {
  resetWorld();
  const nodeA = ensurePhysicalNode('203.0.113.10', true);
  ensurePhysicalNode('203.0.113.20', true);
  addServer(101, 'Node A', '203.0.113.10');
  addServer(102, 'Node B', '203.0.113.20');
  addGroup(201, 'Pool', [101, 102]);

  const quotaBytes = 123456789;
  addUser({
    id: 301,
    username: 'fc_user',
    groupId: 201,
    password: 'FirstPass#1',
    quotaBytes,
    expiryMode: 'first_connect',
    expiryDays: 2,
    expiresAt: null,
    maxConnections: 3,
    status: 'active',
  });
  nodeA.sessions.push({
    username: 'fc_user',
    pid: 1001,
    clientIp: '198.51.100.10',
    protocol: 'openssh',
    startedAt: new Date().toISOString(),
  });

  const [refreshRes] = await Promise.all([
    api('/api/sessions/refresh', { method: 'POST' }),
    runHousekeepingTick(),
    activateFirstConnections(['fc_user']),
  ]);
  assert.equal(refreshRes.status, 200);

  const db = getDb();
  const row = db.prepare('SELECT * FROM users WHERE username = ?').get('fc_user') as any;
  assert.ok(row.first_connected_at, 'first connection timestamp must be stored');
  assert.ok(row.expires_at, 'first connection must set expiry');
  assert.equal(
    new Date(row.expires_at).getTime() - new Date(row.first_connected_at).getTime(),
    2 * 24 * 60 * 60 * 1000,
    'expiry must be exactly expiry_days from first observation'
  );

  const activationLogs = (
    db.prepare("SELECT COUNT(*) AS c FROM logs WHERE message LIKE '%First connection detected for ''fc_user''%'").get() as {
      c: number;
    }
  ).c;
  assert.equal(activationLogs, 1, 'concurrent paths must only activate once');

  const nodeB = physicalNodes.get('remote|203.0.113.20|22')!;
  for (const simNode of [nodeA, nodeB]) {
    const applied = simNode.users.get('fc_user');
    assert.ok(applied, 'every allowed online node must receive activation state');
    assert.equal(applied.expiresAt, row.expires_at);
    assert.equal(applied.maxConnections, 3);
    assert.equal(applied.quotaBytes, quotaBytes);
    assert.equal(applied.locked, false);
  }
  const syncCallCount = networkCalls.filter(c => (c.kind === 'sync_user' && c.username === 'fc_user') || (c.kind === 'sync_batch' && c.usernames?.includes('fc_user'))).length;
  assert.equal(syncCallCount, 2, 'only the winning activation path pushes to the two allowed nodes');

  // Unlimited accounts must never start a first-connect timer or be altered.
  addUser({
    id: 302,
    username: 'fc_unlim',
    groupId: 201,
    password: 'UnlimPass#1',
    quotaBytes: 0,
    expiryMode: 'unlimited',
    expiryDays: 0,
    expiresAt: null,
    maxConnections: 0,
    status: 'active',
  });
  nodeA.sessions.push({
    username: 'fc_unlim',
    pid: 1002,
    clientIp: '198.51.100.11',
    protocol: 'openssh',
    startedAt: new Date().toISOString(),
  });
  await activateFirstConnections(['fc_unlim']);
  const unlim = db.prepare('SELECT * FROM users WHERE username = ?').get('fc_unlim') as any;
  assert.equal(unlim.first_connected_at, null);
  assert.equal(unlim.expires_at, null);
  assert.equal(networkCalls.some(c => c.username === 'fc_unlim'), false);
});

test('offline first-connect work is queued durable and replay never reactivates locked/expired/deleted accounts', async () => {
  resetWorld();
  const nodeA = ensurePhysicalNode('203.0.113.10', true);
  const nodeB = ensurePhysicalNode('203.0.113.20', false);
  addServer(101, 'Node A', '203.0.113.10');
  addServer(102, 'Node B', '203.0.113.20');
  addGroup(201, 'Pool', [101, 102]);

  addUser({
    id: 311,
    username: 'fc_off',
    groupId: 201,
    password: 'OffPass#1',
    quotaBytes: 5000,
    expiryMode: 'first_connect',
    expiryDays: 1,
    expiresAt: null,
    maxConnections: 1,
  });
  nodeA.sessions.push({
    username: 'fc_off',
    pid: 2001,
    clientIp: '198.51.100.20',
    protocol: 'openssh',
    startedAt: new Date().toISOString(),
  });

  const refresh = await api('/api/sessions/refresh', { method: 'POST' });
  assert.equal(refresh.status, 200);
  const db = getDb();
  const activated = db.prepare('SELECT * FROM users WHERE username = ?').get('fc_off') as any;
  assert.ok(activated.expires_at);
  assert.equal(nodeA.users.get('fc_off')?.locked, false);

  const queued = db
    .prepare('SELECT * FROM node_sync_queue WHERE server_id = 102 AND username = ?')
    .get('fc_off') as any;
  assert.ok(queued, 'offline node must receive a durable sync job');
  assert.equal(queued.action, 'sync_user');
  assert.equal(JSON.stringify(queued).includes('OffPass#1'), false, 'queue row must not store secrets');

  // While node B is still offline the account becomes disabled; replay must stay locked.
  db.prepare("UPDATE users SET status = 'disabled' WHERE username = 'fc_off'").run();
  nodeB.online = true;
  await processPendingSyncQueue(true);
  assert.equal(nodeB.users.get('fc_off')?.locked, true, 'queued replay must lock a disabled account');
  assert.equal(nodeB.users.get('fc_off')?.expiresAt, activated.expires_at);
  assert.equal(nodeB.users.get('fc_off')?.maxConnections, 1);
  assert.equal(nodeB.users.get('fc_off')?.quotaBytes, 5000);

  // Expired account pending sync stays locked on replay.
  addUser({
    id: 312,
    username: 'fc_exp',
    groupId: 201,
    password: 'ExpPass#1',
    quotaBytes: 100,
    expiryMode: 'first_connect',
    expiryDays: 1,
    expiresAt: null,
    maxConnections: 2,
  });
  nodeB.online = false;
  await activateFirstConnections(['fc_exp']);
  assert.ok((db.prepare('SELECT * FROM node_sync_queue WHERE server_id = 102 AND username = ?').get('fc_exp') as any));
  db.prepare("UPDATE users SET status = 'active', expires_at = '2020-01-01T00:00:00.000Z' WHERE username = 'fc_exp'").run();
  nodeB.online = true;
  await processPendingSyncQueue(true);
  assert.equal(nodeB.users.get('fc_exp')?.locked, true, 'expired account must not be unlocked by queue replay');

  // Deleted account: queued sync must be discarded, never recreating the Linux user.
  addUser({
    id: 313,
    username: 'fc_del',
    groupId: 201,
    password: 'DelPass#1',
    expiryMode: 'first_connect',
    expiryDays: 1,
    expiresAt: null,
  });
  nodeB.online = false;
  await activateFirstConnections(['fc_del']);
  assert.ok((db.prepare('SELECT * FROM node_sync_queue WHERE server_id = 102 AND username = ?').get('fc_del') as any));
  db.prepare("DELETE FROM users WHERE username = 'fc_del'").run();
  nodeB.online = true;
  await processPendingSyncQueue(true);
  assert.equal(nodeB.users.has('fc_del'), false, 'deleted account must not be recreated by queue replay');
  assert.equal(
    (db.prepare('SELECT COUNT(*) AS c FROM node_sync_queue').get() as { c: number }).c,
    0
  );
});

test('restore reconciles by real account/node identity, locks removed assignments, never deletes OS users, and is idempotent', async () => {
  resetWorld();
  const nodeA = ensurePhysicalNode('203.0.113.10', true);
  ensurePhysicalNode('203.0.113.20', true);
  addServer(10, 'Node A', '203.0.113.10');
  addServer(20, 'Node B', '203.0.113.20');
  addGroup(100, 'G A', [10]);
  addGroup(200, 'G B', [20]);

  const stayExpires = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString();
  const stayEncrypted = encryptSecret('StayPass#1');
  addUser({
    id: 50,
    username: 'vpn_move',
    groupId: 100,
    password: 'MovePass#1',
    quotaBytes: 1000,
    expiresAt: new Date(Date.now() + 20 * 24 * 60 * 60 * 1000).toISOString(),
    maxConnections: 2,
  });
  addUser({
    id: 51,
    username: 'vpn_old',
    groupId: 100,
    password: 'OldPass#1',
    quotaBytes: 1000,
    expiresAt: new Date(Date.now() + 20 * 24 * 60 * 60 * 1000).toISOString(),
    maxConnections: 2,
  });
  addUser({
    id: 52,
    username: 'vpn_stay',
    groupId: 100,
    password: 'StayPass#1',
    encryptedPassword: stayEncrypted,
    quotaBytes: 1000,
    expiresAt: stayExpires,
    maxConnections: 2,
  });
  for (const name of ['vpn_move', 'vpn_old', 'vpn_stay', 'unrelated_os']) {
    nodeA.users.set(name, {
      password: 'old',
      expiresAt: null,
      maxConnections: 2,
      quotaBytes: 1000,
      locked: false,
    });
  }
  networkCalls = [];

  const moveExpires = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString();
  const backup = makeBackup(
    [backupServer(1, 'Node A', '203.0.113.10'), backupServer(2, 'Node B', '203.0.113.20')],
    [backupGroup(1, 'G A', [1]), backupGroup(2, 'G B', [2])],
    [
      backupUser({
        id: 7,
        username: 'vpn_move',
        groupId: 2,
        password: 'NewMovePass#1',
        quotaBytes: 999999,
        expiresAt: moveExpires,
        expiryDays: 5,
        maxConnections: 5,
      }),
      backupUser({
        id: 8,
        username: 'vpn_stay',
        groupId: 1,
        password: 'StayPass#1',
        encryptedPassword: stayEncrypted,
        quotaBytes: 1000,
        expiresAt: stayExpires,
        maxConnections: 2,
      }),
    ]
  );

  const restoreRes = await api('/api/system/backup/restore', { method: 'POST', json: backup });
  assert.equal(restoreRes.status, 200);
  const restoreBody = await readJson(restoreRes);
  assert.deepEqual(restoreBody.restored, { servers: 2, users: 2, groups: 2 });
  assert.equal(restoreBody.sync.status, 'complete');
  assert.equal(restoreBody.sync.plannedJobs + restoreBody.sync.preservedJobs, restoreBody.sync.totalJobs);
  assert.equal(restoreBody.sync.remaining, 0);

  const db = getDb();
  const moved = db.prepare('SELECT * FROM users WHERE username = ?').get('vpn_move') as any;
  assert.equal(moved.id, 7);
  assert.equal(moved.group_id, 2);
  assert.equal(moved.max_connections, 5);
  assert.equal(moved.quota_bytes, 999999);

  const nodeB = physicalNodes.get('remote|203.0.113.20|22')!;
  assert.equal(nodeA.users.get('vpn_move')?.locked, true, 'user moved off node A must be restricted');
  assert.equal(nodeA.users.get('vpn_old')?.locked, true, 'removed account must be restricted');
  assert.equal(nodeA.users.get('vpn_stay')?.locked, false, 'unchanged account must not be touched');
  assert.equal(nodeA.users.get('unrelated_os')?.locked, false, 'unrelated OS users must not be touched');
  assert.equal(networkCalls.filter(c => c.kind === 'delete_user').length, 0, 'physical deletion must not be automatic');

  const appliedMove = nodeB.users.get('vpn_move');
  assert.ok(appliedMove);
  assert.equal(appliedMove.password, 'NewMovePass#1');
  assert.equal(appliedMove.expiresAt, moveExpires);
  assert.equal(appliedMove.maxConnections, 5);
  assert.equal(appliedMove.quotaBytes, 999999);
  assert.equal(appliedMove.locked, false);
  assert.equal(
    networkCalls.some(c => c.kind === 'sync_batch' && c.usernames?.includes('vpn_stay')),
    false,
    'unchanged account should not be re-synced'
  );

  assert.equal(JSON.stringify(restoreBody).includes('NewMovePass#1'), false);
  assert.equal(JSON.stringify(restoreBody).includes('StayPass#1'), false);
  const queueText = JSON.stringify(db.prepare('SELECT * FROM node_sync_queue').all());
  assert.equal(queueText.includes('NewMovePass#1'), false);

  const checkpointCount = (db.prepare('SELECT COUNT(*) AS c FROM usage_checkpoints').get() as { c: number }).c;
  assert.equal(checkpointCount, 6, 'baseline checkpoints must be 3 per assigned user/node');

  // Restoring the identical backup again must be a no-op and must not duplicate checkpoints/work.
  networkCalls = [];
  const secondRes = await api('/api/system/backup/restore', { method: 'POST', json: backup });
  assert.equal(secondRes.status, 200);
  const secondBody = await readJson(secondRes);
  assert.equal(secondBody.sync.plannedJobs, 0);
  assert.equal(secondBody.sync.totalJobs, 0);
  assert.equal(networkCalls.length, 0, 'identical restore must not trigger network writes');
  assert.equal(
    (db.prepare('SELECT COUNT(*) AS c FROM usage_checkpoints').get() as { c: number }).c,
    checkpointCount,
    'repeated restore must not duplicate usage checkpoints'
  );
});

test('restore preserves offline work across repeated restore and node ID changes, and replays latest locked state after restart', async () => {
  resetWorld();
  ensurePhysicalNode('203.0.113.10', true);
  const nodeB = ensurePhysicalNode('203.0.113.20', false);
  addServer(10, 'Node A', '203.0.113.10');
  addServer(20, 'Node B', '203.0.113.20');
  addGroup(100, 'G A', [10]);
  addUser({
    id: 50,
    username: 'vpn_off',
    groupId: 100,
    password: 'OldOffPass#1',
    quotaBytes: 500,
    expiresAt: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000).toISOString(),
    maxConnections: 2,
  });
  networkCalls = [];

  const offExpires = new Date(Date.now() + 4 * 24 * 60 * 60 * 1000).toISOString();
  const backup = makeBackup(
    [backupServer(1, 'Node A', '203.0.113.10'), backupServer(2, 'Node B', '203.0.113.20')],
    [backupGroup(1, 'G A', [1]), backupGroup(2, 'G B', [2])],
    [
      backupUser({
        id: 7,
        username: 'vpn_off',
        groupId: 2,
        password: 'NewOffPass#1',
        quotaBytes: 4000,
        expiresAt: offExpires,
        expiryDays: 4,
        maxConnections: 3,
      }),
    ]
  );

  const firstRes = await api('/api/system/backup/restore', { method: 'POST', json: backup });
  assert.equal(firstRes.status, 200);
  const firstBody = await readJson(firstRes);
  assert.equal(firstBody.restored.users, 1);
  assert.equal(firstBody.sync.status, 'pending');
  assert.ok(firstBody.sync.remaining >= 1);

  const db = getDb();
  let queueRows = db.prepare('SELECT * FROM node_sync_queue').all() as any[];
  assert.equal(queueRows.length, 1);
  assert.equal(queueRows[0].server_id, 2, 'queue must target the restored server id');
  assert.equal(queueRows[0].action, 'sync_user');
  assert.equal(JSON.stringify(queueRows[0]).includes('NewOffPass#1'), false);

  const deferredUntil = new Date(Date.now() + 120_000).toISOString();
  db.prepare('UPDATE node_sync_queue SET next_retry_at=? WHERE server_id=2').run(deferredUntil);
  // Restore again while still offline: pending work survives and is not duplicated.
  const secondRes = await api('/api/system/backup/restore', { method: 'POST', json: backup });
  assert.equal(secondRes.status, 200);
  const secondBody = await readJson(secondRes);
  assert.equal(secondBody.sync.preservedJobs, 1);
  assert.equal(secondBody.sync.processed, 0);
  assert.equal(db.prepare('SELECT next_retry_at FROM node_sync_queue WHERE server_id=2').get()?.next_retry_at, deferredUntil);
  assert.equal(secondBody.sync.plannedJobs, 0);
  assert.equal(secondBody.sync.status, 'pending');
  queueRows = db.prepare('SELECT * FROM node_sync_queue').all() as any[];
  assert.equal(queueRows.length, 1, 'pending queue job must not be duplicated or lost');
  assert.equal(queueRows[0].server_id, 2);

  // Account becomes disabled while node is offline; simulate process restart then retry.
  db.prepare("UPDATE users SET status = 'disabled' WHERE username = 'vpn_off'").run();
  closeDb();
  getDb();
  nodeB.online = true;
  const retryRes = await api('/api/servers/sync-queue/retry', { method: 'POST' });
  assert.equal(retryRes.status, 200);
  const retryBody = await readJson(retryRes);
  assert.ok(retryBody.succeeded >= 1);

  const after = getDb();
  assert.equal(
    (after.prepare('SELECT COUNT(*) AS c FROM node_sync_queue').get() as { c: number }).c,
    0
  );
  assert.equal(nodeB.users.get('vpn_off')?.locked, true, 'latest disabled state must lock account after restart retry');
  assert.equal(nodeB.users.get('vpn_off')?.expiresAt, offExpires);
  assert.equal(nodeB.users.get('vpn_off')?.maxConnections, 3);
  assert.equal(nodeB.users.get('vpn_off')?.quotaBytes, 4000);
  assert.equal(networkCalls.filter(c => c.kind === 'delete_user').length, 0);
});

test('restore transaction failure rolls back all data/checkpoints and performs no network calls', async () => {
  resetWorld();
  ensurePhysicalNode('203.0.113.10', true);
  addServer(10, 'Node A', '203.0.113.10');
  addGroup(100, 'G A', [10]);
  addUser({
    id: 50,
    username: 'vpn_tx',
    groupId: 100,
    password: 'TxPass#1',
    quotaBytes: 100,
    expiresAt: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString(),
    maxConnections: 2,
  });
  const db = getDb();
  db.prepare("INSERT INTO usage_checkpoints (server_id,user_id,source,boot,bytes) VALUES (10,50,'rx','old-boot',123)").run();
  networkCalls = [];

  const backup = makeBackup(
    [backupServer(1, 'Node A', '203.0.113.10')],
    [backupGroup(1, 'G A', [1])],
    [
      backupUser({
        id: 7,
        username: 'vpn_tx',
        groupId: 1,
        password: 'NewTxPass#1',
        quotaBytes: 200,
        expiresAt: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString(),
        expiryDays: 5,
        maxConnections: 4,
      }),
    ]
  );

  db.exec(`
    CREATE TRIGGER fail_restore_queue BEFORE INSERT ON node_sync_queue
    BEGIN
      SELECT RAISE(ABORT, 'simulated failure');
    END;
  `);

  const failedRes = await api('/api/system/backup/restore', { method: 'POST', json: backup });
  assert.equal(failedRes.status, 500);
  const failedBody = await readJson(failedRes);
  assert.ok(String(failedBody.error || '').includes('No changes were applied'));

  assert.ok((db.prepare('SELECT id FROM servers WHERE id = 10').get() as any));
  assert.equal(db.prepare('SELECT id FROM servers WHERE id = 1').get(), undefined);
  const oldUser = db.prepare('SELECT * FROM users WHERE id = 50').get() as any;
  assert.equal(oldUser.max_connections, 2);
  assert.equal(oldUser.quota_bytes, 100);
  assert.equal(tryDecryptSecret(oldUser.encrypted_tunnel_password).value, 'TxPass#1');
  assert.ok((db.prepare('SELECT id FROM groups WHERE id = 100').get() as any));
  const oldCheckpoint = db.prepare("SELECT * FROM usage_checkpoints WHERE server_id = 10 AND user_id = 50").get() as any;
  assert.equal(oldCheckpoint.boot, 'old-boot');
  assert.equal(oldCheckpoint.bytes, 123);
  assert.equal((db.prepare('SELECT COUNT(*) AS c FROM node_sync_queue').get() as { c: number }).c, 0);
  assert.equal(networkCalls.length, 0, 'failed transaction must never execute network operations');

  db.exec('DROP TRIGGER fail_restore_queue;');
  const retryRes = await api('/api/system/backup/restore', { method: 'POST', json: backup });
  assert.equal(retryRes.status, 200);
  const retryBody = await readJson(retryRes);
  assert.equal(retryBody.restored.users, 1);
  assert.equal(retryBody.sync.status, 'complete');
  assert.ok((db.prepare('SELECT id FROM servers WHERE id = 1').get() as any));
  const applied = db.prepare('SELECT * FROM users WHERE username = ?').get('vpn_tx') as any;
  assert.equal(applied.id, 7);
  assert.equal(applied.max_connections, 4);
});

test('restore blocks before mutation when a node/account cannot be safely reconciled and preserves pending work on node deletion', async () => {
  resetWorld();
  ensurePhysicalNode('203.0.113.10', true);
  addServer(10, 'Node A', '203.0.113.10');
  addGroup(100, 'G A', [10]);
  addUser({
    id: 50,
    username: 'vpn_guard',
    groupId: 100,
    password: 'GuardPass#1',
    expiresAt: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString(),
    maxConnections: 2,
  });
  const db = getDb();
  const future = new Date(Date.now() + 60 * 1000).toISOString();
  db.prepare(
    "INSERT INTO node_sync_queue (server_id, action, user_id, username, attempts, last_error, next_retry_at, created_at) VALUES (10, 'sync_user', 50, 'vpn_guard', 2, 'offline', ?, ?)"
  ).run(future, new Date().toISOString());
  networkCalls = [];

  // Backup omits Node A entirely: its managed account and pending job cannot be safely dropped.
  const missingNodeRes = await api('/api/system/backup/restore', {
    method: 'POST',
    json: makeBackup([], [], []),
  });
  assert.equal(missingNodeRes.status, 409);
  const missingNodeBody = await readJson(missingNodeRes);
  assert.ok(String(missingNodeBody.error || '').length > 0);
  assert.ok((db.prepare('SELECT id FROM servers WHERE id = 10').get() as any), 'data must not be replaced on blocker');
  assert.ok((db.prepare('SELECT id FROM users WHERE id = 50').get() as any));
  const queueAfterBlocked = db.prepare('SELECT * FROM node_sync_queue').all() as any[];
  assert.equal(queueAfterBlocked.length, 1);
  assert.equal(queueAfterBlocked[0].attempts, 2);
  assert.equal(queueAfterBlocked[0].last_error, 'offline');
  assert.equal(networkCalls.length, 0);

  // Ambiguous server identity: duplicate endpoints cannot be reconciled safely.
  resetWorld();
  addServer(10, 'Dup A', '198.51.100.10');
  addServer(11, 'Dup B', '198.51.100.10');
  addGroup(100, 'Dup Pool', [10, 11]);
  addUser({
    id: 50,
    username: 'vpn_dup',
    groupId: 100,
    password: 'DupPass#1',
    expiresAt: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString(),
    maxConnections: 2,
  });
  networkCalls = [];
  const ambiguousRes = await api('/api/system/backup/restore', {
    method: 'POST',
    json: makeBackup(
      [backupServer(1, 'Dup A', '198.51.100.10')],
      [backupGroup(1, 'Dup Pool', [1])],
      [backupUser({ id: 7, username: 'vpn_dup', groupId: 1, password: 'NewDupPass#1' })]
    ),
  });
  assert.equal(ambiguousRes.status, 409);
  const ambiguousBody = await readJson(ambiguousRes);
  assert.ok(/ambigu|determine|identity/i.test(String(ambiguousBody.error || '')));
  assert.ok((getDb().prepare('SELECT id FROM servers WHERE id = 10').get() as any));
  assert.equal(networkCalls.length, 0);

  // Deleting a node record must not cascade-delete durable pending work.
  resetWorld();
  addServer(10, 'Node A', '203.0.113.10');
  addGroup(100, 'G A', [10]);
  addUser({
    id: 50,
    username: 'vpn_delq',
    groupId: 100,
    password: 'DelQPass#1',
    expiresAt: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString(),
    maxConnections: 2,
  });
  getDb()
    .prepare(
      "INSERT INTO node_sync_queue (server_id, action, user_id, username, attempts, last_error, next_retry_at, created_at) VALUES (10, 'sync_user', 50, 'vpn_delq', 1, 'offline', ?, ?)"
    )
    .run(future, new Date().toISOString());
  const delRes = await api('/api/servers/10', { method: 'DELETE' });
  assert.equal(delRes.status, 200);
  assert.equal(getDb().prepare('SELECT id FROM servers WHERE id = 10').get(), undefined);
  assert.equal(
    (getDb().prepare('SELECT COUNT(*) AS c FROM node_sync_queue WHERE server_id = 10').get() as { c: number }).c,
    1,
    'pending sync work must survive node record deletion'
  );
});

test('restore applies unlimited and zero values exactly and locks restored expired/disabled accounts', async () => {
  resetWorld();
  const nodeA = ensurePhysicalNode('203.0.113.10', true);
  networkCalls = [];
  const past = '2020-01-01T00:00:00.000Z';
  const backup = makeBackup(
    [backupServer(1, 'Node A', '203.0.113.10')],
    [backupGroup(1, 'G A', [1])],
    [
      backupUser({
        id: 7,
        username: 'vpn_unlim',
        groupId: 1,
        password: 'UnlimPass#1',
        quotaBytes: 0,
        usedBytes: 0,
        expiryMode: 'unlimited',
        expiryDays: 0,
        expiresAt: null,
        maxConnections: 0,
        status: 'active',
      }),
      backupUser({
        id: 8,
        username: 'vpn_locked',
        groupId: 1,
        password: 'LockedPass#1',
        expiryMode: 'unlimited',
        expiryDays: 0,
        expiresAt: null,
        maxConnections: 0,
        status: 'disabled',
      }),
      backupUser({
        id: 9,
        username: 'vpn_expired',
        groupId: 1,
        password: 'ExpiredPass#1',
        expiresAt: past,
        expiryMode: 'fixed',
        expiryDays: 30,
        maxConnections: 2,
        status: 'active',
      }),
    ]
  );
  const res = await api('/api/system/backup/restore', { method: 'POST', json: backup });
  assert.equal(res.status, 200);
  const body = await readJson(res);
  assert.equal(body.sync.status, 'complete');

  const db = getDb();
  const unlimRow = db.prepare('SELECT * FROM users WHERE username = ?').get('vpn_unlim') as any;
  assert.equal(unlimRow.expiry_mode, 'unlimited');
  assert.equal(unlimRow.expiry_days, 0);
  assert.equal(unlimRow.expires_at, null);
  assert.equal(unlimRow.quota_bytes, 0);
  assert.equal(unlimRow.max_connections, 0);

  const unlimNode = nodeA.users.get('vpn_unlim');
  assert.ok(unlimNode);
  assert.equal(unlimNode.expiresAt, null);
  assert.equal(unlimNode.maxConnections, 0);
  assert.equal(unlimNode.quotaBytes, 0);
  assert.equal(unlimNode.locked, false);
  assert.equal(nodeA.users.get('vpn_locked')?.locked, true);
  assert.equal(nodeA.users.get('vpn_expired')?.locked, true);

  const script = buildBatchUserSyncScript([
    {
      username: 'vpn_unlim',
      password: 'UnlimPass#1',
      expiresAt: null,
      maxConnections: 0,
      quotaBytes: 0,
      locked: true,
    },
  ]);
  assert.ok(script.includes('chage -E -1 vpn_unlim'));
  assert.ok(script.indexOf('chpasswd') < script.indexOf('usermod -L vpn_unlim'));
});

test('first-connect commit requires durable sync jobs before any network attempt', async () => {
  resetWorld();
  const db = getDb();
  addServer(101, 'A', '203.0.113.10');
  addGroup(201, 'Pool', [101]);
  addUser({id:311, username:'fc_crash', groupId:201, expiryMode:'first_connect', expiryDays:1, expiresAt:null});
  db.exec("CREATE TEMP TRIGGER block_queue BEFORE INSERT ON node_sync_queue BEGIN SELECT RAISE(ABORT, 'test queue unavailable'); END");
  try {
    await assert.rejects(activateFirstConnections(['fc_crash']), /test queue unavailable/);
    assert.equal(db.prepare('SELECT first_connected_at FROM users WHERE id=311').get()?.first_connected_at, null);
    assert.equal(networkCalls.length, 0);
  } finally {
    db.exec('DROP TRIGGER block_queue');
  }
});

test('delayed jobs stay pending and moving pools prevents stale provisioning or unlock', async () => {
  resetWorld();
  const node = ensurePhysicalNode('203.0.113.10', true);
  addServer(101, 'A', '203.0.113.10');
  addGroup(201, 'Pool', [101]);
  addUser({id:311, username:'fc_move', groupId:201});
  enqueueNodeSync(101, 'sync_user', 311, 'fc_move', 'offline');
  const db = getDb();
  db.prepare("UPDATE node_sync_queue SET next_retry_at='2099-01-01T00:00:00.000Z'").run();
  assert.deepEqual(await processPendingSyncQueue(), {processed:0, succeeded:0, remaining:1});
  db.prepare("UPDATE groups SET server_ids='[]' WHERE id=201").run();
  await processPendingSyncQueue(true);
  assert.equal(node.users.has('fc_move'), false);
  enqueueNodeSync(101, 'unlock_user', 311, 'fc_move', 'offline');
  await processPendingSyncQueue(true);
  assert.equal(networkCalls.filter(c => c.kind === 'set_lock').length, 2);
  assert.equal(node.users.has('fc_move'), false);
});

test('queue completion cannot remove a newer operation for the same account', async () => {
  resetWorld();
  ensurePhysicalNode('203.0.113.10', true);
  addServer(101, 'A', '203.0.113.10');
  addGroup(201, 'Pool', [101]);
  addUser({id:311, username:'fc_change', groupId:201});
  enqueueNodeSync(101, 'sync_user', 311, 'fc_change', 'offline');
  const saved = nodeExecutor.syncUsersBatch;
  nodeExecutor.syncUsersBatch = async (...args) => {
    enqueueNodeSync(101,'lock_user',311,'fc_change','newer operation');
    return saved.apply(nodeExecutor,args);
  };
  try {
    await processPendingSyncQueue(true);
    assert.equal(getDb().prepare('SELECT action FROM node_sync_queue WHERE server_id=101').get()?.action, 'lock_user');
  } finally {
    nodeExecutor.syncUsersBatch = saved;
  }
});

async function waitForCondition(check: () => boolean, timeoutMs = 1500): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!check()) {
    if (performance.now() >= deadline) throw new Error('Timed out waiting for condition');
    await new Promise(r => setTimeout(r, 2));
  }
}

function seedNodeUser(ip: string, username: string, locked = false, port = 22): void {
  const key = `remote|${ip.toLowerCase()}|${port}`;
  const node = physicalNodes.get(key) || ensurePhysicalNode(ip, true, 'remote', port);
  node.users.set(username, {
    password: 'UserPass#2026',
    expiresAt: null,
    maxConnections: 2,
    quotaBytes: 0,
    locked,
  });
}

test('quota: slow node does not delay healthy node record/decision/lock, next tick still polls healthy node, and timing stages stay ordered', async () => {
  resetWorld();
  const nodeA = ensurePhysicalNode('203.0.113.30', true);
  const nodeB = ensurePhysicalNode('203.0.113.31', true);
  addServer(301, 'Quota A', '203.0.113.30');
  addServer(302, 'Quota B', '203.0.113.31');
  addGroup(401, 'Quota Pool', [301, 302]);
  const fixedNow = Date.parse('2026-12-27T10:00:00.000Z');
  addUser({
    id: 501,
    username: 'quota_slow',
    groupId: 401,
    password: 'QuotaPass#1',
    quotaBytes: 5000,
    expiresAt: new Date(fixedNow + 86_400_000).toISOString(),
    maxConnections: 2,
  });
  seedNodeUser('203.0.113.30', 'quota_slow');
  seedNodeUser('203.0.113.31', 'quota_slow');

  let releaseTrafficB!: () => void;
  const trafficBGate = new Promise<void>(resolve => { releaseTrafficB = resolve; });
  let releaseLockB!: () => void;
  const lockBGate = new Promise<void>(resolve => { releaseLockB = resolve; });
  let observedA = 0;
  let observedB = 0;

  trafficHandlers.set('remote|203.0.113.30|22', async () => {
    observedA = performance.now();
    return { boot: 'qq-a', counters: { rx: { quota_slow: 6000 } }, errors: [] };
  });
  trafficHandlers.set('remote|203.0.113.31|22', async () => {
    await trafficBGate;
    observedB = performance.now();
    return { boot: 'qq-b', counters: { rx: { quota_slow: 0 } }, errors: [] };
  });

  const simSetLock = nodeExecutor.setUserLock;
  let lockAStarted = 0;
  let lockAConfirmed = 0;
  let lockBConfirmed = false;
  nodeExecutor.setUserLock = async (srv: any, username: string, locked: boolean) => {
    if (srv.id === 301) {
      lockAStarted = performance.now();
      const res = await simSetLock.call(nodeExecutor, srv, username, locked);
      lockAConfirmed = performance.now();
      return res;
    }
    await lockBGate;
    const res = await simSetLock.call(nodeExecutor, srv, username, locked);
    if (srv.id === 302) lockBConfirmed = true;
    return res;
  };

  const timing: SchedulerTimingEvent[] = [];
  setSchedulerTimingObserver(event => timing.push(event));
  const tick1 = runHousekeepingTick(fixedNow);
  let tick2: Promise<void> | null = null;
  try {
    await waitForCondition(() => lockAConfirmed > 0, 1000);
    assert.equal(lockBConfirmed, false, 'slow node lock must still be pending');
    assert.equal(nodeA.users.get('quota_slow')?.locked, true, 'healthy node lock must confirm while slow node is pending');
    const db = getDb();
    assert.equal((db.prepare("SELECT status FROM users WHERE username='quota_slow'").get() as any).status, 'quota_exceeded');
    assert.equal(
      (db.prepare('SELECT traffic_checked_at FROM servers WHERE id=301').get() as any).traffic_checked_at,
      new Date(fixedNow).toISOString(),
      'controlled clock is used for fresh traffic timestamp'
    );
    assert.equal((db.prepare('SELECT traffic_checked_at FROM servers WHERE id=302').get() as any).traffic_checked_at, null);
    assert.ok(lockAStarted >= observedA, 'execution cannot start before usage observation');

    // A second tick while the first node B poll is still in flight must still poll healthy node A,
    // skip/coalesce slow node B, and never double-charge the duplicate counters.
    tick2 = runHousekeepingTick(fixedNow + 20_000);
    await waitForCondition(() => (trafficCallCounts.get('remote|203.0.113.30|22') || 0) >= 2, 1000);
    assert.equal(trafficCallCounts.get('remote|203.0.113.30|22'), 2);
    assert.equal(trafficCallCounts.get('remote|203.0.113.31|22'), 1, 'slow node poll is single-flight');

    releaseTrafficB();
    releaseLockB();
    await Promise.all([tick1, tick2]);
    await waitForPendingEnforcement();

    assert.equal(lockBConfirmed, true);
    assert.equal(nodeB.users.get('quota_slow')?.locked, true);
    assert.equal(observedB >= observedA, true);
    assert.equal(
      (db.prepare("SELECT used_bytes FROM users WHERE username='quota_slow'").get() as any).used_bytes,
      6000,
      'duplicate/zero samples and overlapping ticks must not double-charge'
    );
    const restrictedStages = timing
      .filter(e => e.username === 'quota_slow' || e.serverId === 301)
      .map(e => e.stage);
    assert.deepEqual(restrictedStages.slice(0, 4), [
      'traffic_observed',
      'traffic_recorded',
      'restriction_decided',
      'enforcement_started',
    ]);
    assert.ok(timing.some(e => e.stage === 'enforcement_confirmed' && e.username === 'quota_slow'));
    const recordedAt = timing.find(e => e.stage === 'traffic_recorded' && e.serverId === 301)!.at;
    const decidedAt = timing.find(e => e.stage === 'restriction_decided' && e.username === 'quota_slow')!.at;
    assert.ok(decidedAt >= recordedAt, 'decision happens after the sample is committed');
    assert.equal(networkCalls.filter(c => c.kind === 'set_lock' && c.username === 'quota_slow').length, 2, 'exactly one lock per node');
  } finally {
    releaseTrafficB();
    releaseLockB();
    nodeExecutor.setUserLock = simSetLock;
    setSchedulerTimingObserver(null);
    await Promise.allSettled([tick1, tick2].filter(Boolean));
    await waitForPendingEnforcement().catch(() => {});
  }
});

test('traffic: concurrent nodes sum exactly; duplicate/stale samples ignored; zero reset, boot change, usage reset, and partial error stay accurate', () => {
  resetWorld();
  addServer(311, 'Traffic A', '203.0.113.40');
  addServer(312, 'Traffic B', '203.0.113.41');
  addGroup(411, 'Traffic Pool', [311, 312]);
  addUser({ id: 511, username: 'tr_u1', groupId: 411, quotaBytes: 0 });
  addUser({ id: 512, username: 'tr_u2', groupId: 411, quotaBytes: 500 });
  const db = getDb();
  const used = (username: string) =>
    Number((db.prepare('SELECT used_bytes FROM users WHERE username = ?').get(username) as any).used_bytes);
  const checkpoint = (serverId: number, username: string, source = 'rx') => {
    const userId = (db.prepare('SELECT id FROM users WHERE username = ?').get(username) as any).id;
    return db
      .prepare('SELECT boot, bytes FROM usage_checkpoints WHERE server_id = ? AND user_id = ? AND source = ?')
      .get(serverId, userId, source) as any;
  };

  const tokenA1 = nextTrafficSampleToken(311);
  const tokenB1 = nextTrafficSampleToken(312);
  recordTraffic(311, { boot: 't-a', counters: { rx: { tr_u1: 1000, tr_u2: 300 } }, errors: [] }, tokenA1);
  recordTraffic(312, { boot: 't-b', counters: { rx: { tr_u1: 500, tr_u2: 100 } }, errors: [] }, tokenB1);
  assert.equal(used('tr_u1'), 1500);
  assert.equal(used('tr_u2'), 400);

  const tokenA2 = nextTrafficSampleToken(311);
  recordTraffic(311, { boot: 't-a', counters: { rx: { tr_u1: 1000, tr_u2: 300 } }, errors: [] }, tokenA2);
  assert.equal(used('tr_u1'), 1500, 'duplicate poll with no counter movement is not charged again');
  assert.equal(used('tr_u2'), 400);

  const stale = recordTraffic(311, { boot: 't-a', counters: { rx: { tr_u1: 999999, tr_u2: 999999 } }, errors: [] }, tokenA1);
  assert.equal(stale.applied, false, 'older in-flight token is rejected after a newer sample was accepted');
  assert.equal(used('tr_u1'), 1500);
  assert.equal(used('tr_u2'), 400);

  // Counter reset to zero on a node without a boot change must save zero and charge the next cycle in full.
  const tokenA3 = nextTrafficSampleToken(311);
  recordTraffic(311, { boot: 't-a', counters: { rx: { tr_u1: 1000, tr_u2: 0 } }, errors: [] }, tokenA3);
  assert.equal(used('tr_u2'), 400);
  assert.equal(checkpoint(311, 'tr_u2').bytes, 0, 'zero checkpoint must be persisted');
  const tokenA4 = nextTrafficSampleToken(311);
  recordTraffic(311, { boot: 't-a', counters: { rx: { tr_u1: 1000, tr_u2: 150 } }, errors: [] }, tokenA4);
  assert.equal(used('tr_u2'), 550, 'bytes after a counter reset are charged from zero, not subtracted from the old checkpoint');
  assert.equal(checkpoint(311, 'tr_u2').bytes, 150);

  // Boot ID change bills the new boot's absolute counters once, then deltas normally.
  const tokenB2 = nextTrafficSampleToken(312);
  recordTraffic(312, { boot: 't-b2', counters: { rx: { tr_u1: 200, tr_u2: 50 } }, errors: [] }, tokenB2);
  assert.equal(used('tr_u1'), 1700);
  assert.equal(used('tr_u2'), 600);
  const tokenB3 = nextTrafficSampleToken(312);
  recordTraffic(312, { boot: 't-b2', counters: { rx: { tr_u1: 260, tr_u2: 60 } }, errors: [] }, tokenB3);
  assert.equal(used('tr_u1'), 1760);
  assert.equal(used('tr_u2'), 610);

  // Admin usage reset zeroes panel totals but checkpoints remain, so only new bytes are charged.
  db.prepare("UPDATE users SET used_bytes = 0 WHERE username = 'tr_u2'").run();
  const tokenA5 = nextTrafficSampleToken(311);
  recordTraffic(311, { boot: 't-a', counters: { rx: { tr_u2: 200 } }, errors: [] }, tokenA5);
  assert.equal(used('tr_u2'), 50, 'reset usage does not re-charge historical counter bytes');

  // Partial collection error: available counter is recorded, freshness is cleared, and recovery does not re-charge.
  const tokenA6 = nextTrafficSampleToken(311);
  const partial = recordTraffic(
    311,
    { boot: 't-a', counters: { tx4: { tr_u2: 80 } }, errors: ['rx unavailable'] },
    { ...tokenA6, nowMs: Date.parse('2026-12-27T11:00:00.000Z') }
  );
  assert.equal(partial.applied, true);
  assert.equal(partial.checkedAt, null);
  assert.equal(used('tr_u2'), 130);
  assert.equal((db.prepare('SELECT traffic_checked_at FROM servers WHERE id = 311').get() as any).traffic_checked_at, null);
  const tokenA7 = nextTrafficSampleToken(311);
  const recovered = recordTraffic(
    311,
    { boot: 't-a', counters: { rx: { tr_u2: 200 }, tx4: { tr_u2: 80 } }, errors: [] },
    { ...tokenA7, nowMs: Date.parse('2026-12-27T11:01:00.000Z') }
  );
  assert.equal(recovered.checkedAt, '2026-12-27T11:01:00.000Z');
  assert.equal(used('tr_u2'), 130, 'recovered missing counter reconciles from its old checkpoint without double-charge');
  const tokenA8 = nextTrafficSampleToken(311);
  recordTraffic(311, { boot: 't-a', counters: { rx: { tr_u2: 250 }, tx4: { tr_u2: 80 } }, errors: [] }, tokenA8);
  assert.equal(used('tr_u2'), 180);
});

test('scheduler: concurrent ticks lock over-quota/expired accounts exactly once and never lock unlimited or multi-node-correct users', async () => {
  resetWorld();
  const nodeA = ensurePhysicalNode('203.0.113.50', true);
  const nodeB = ensurePhysicalNode('203.0.113.51', true);
  addServer(321, 'Lock A', '203.0.113.50');
  addServer(322, 'Lock B', '203.0.113.51');
  addGroup(421, 'Lock Pool', [321, 322]);
  const fixedNow = Date.parse('2026-12-27T12:00:00.000Z');
  addUser({
    id: 521,
    username: 'lk_over',
    groupId: 421,
    quotaBytes: 1000,
    usedBytes: 0,
    expiresAt: new Date(fixedNow + 86_400_000).toISOString(),
  });
  addUser({
    id: 522,
    username: 'lk_unlim',
    groupId: 421,
    quotaBytes: 0,
    usedBytes: 0,
    expiryMode: 'unlimited',
    expiryDays: 0,
    expiresAt: null,
  });
  addUser({
    id: 523,
    username: 'lk_exp',
    groupId: 421,
    quotaBytes: 0,
    usedBytes: 0,
    expiresAt: new Date(fixedNow - 1000).toISOString(),
  });
  for (const node of [nodeA, nodeB]) {
    for (const username of ['lk_over', 'lk_unlim', 'lk_exp']) {
      seedNodeUser(node === nodeA ? '203.0.113.50' : '203.0.113.51', username);
    }
  }
  trafficHandlers.set('remote|203.0.113.50|22', async () => ({
    boot: 'lk-a',
    counters: { rx: { lk_over: 2000, lk_unlim: 999_999 } },
    errors: [],
  }));
  trafficHandlers.set('remote|203.0.113.51|22', async () => ({
    boot: 'lk-b',
    counters: { rx: { lk_over: 0, lk_unlim: 888_888 } },
    errors: [],
  }));

  await Promise.all([runHousekeepingTick(fixedNow), runHousekeepingTick(fixedNow)]);
  await waitForPendingEnforcement();
  const db = getDb();
  assert.equal((db.prepare("SELECT status FROM users WHERE username='lk_over'").get() as any).status, 'quota_exceeded');
  assert.equal((db.prepare("SELECT status FROM users WHERE username='lk_exp'").get() as any).status, 'expired');
  assert.equal((db.prepare("SELECT status FROM users WHERE username='lk_unlim'").get() as any).status, 'active');
  assert.equal(nodeA.users.get('lk_over')?.locked, true);
  assert.equal(nodeB.users.get('lk_over')?.locked, true);
  assert.equal(nodeA.users.get('lk_exp')?.locked, true);
  assert.equal(nodeB.users.get('lk_exp')?.locked, true);
  assert.equal(nodeA.users.get('lk_unlim')?.locked, false);
  assert.equal(nodeB.users.get('lk_unlim')?.locked, false);
  assert.equal((db.prepare("SELECT used_bytes FROM users WHERE username='lk_over'").get() as any).used_bytes, 2000);
  assert.equal((db.prepare("SELECT used_bytes FROM users WHERE username='lk_unlim'").get() as any).used_bytes, 1_888_887);

  const locks = () => networkCalls.filter(c => c.kind === 'set_lock');
  assert.equal(locks().filter(c => c.username === 'lk_over').length, 2, 'one lock call per node for quota exhaustion');
  assert.equal(locks().filter(c => c.username === 'lk_exp').length, 2, 'one lock call per node for expiry');
  assert.equal(locks().filter(c => c.username === 'lk_unlim').length, 0);
  const before = locks().length;
  await runHousekeepingTick(fixedNow + 20_000);
  await waitForPendingEnforcement();
  assert.equal(locks().length, before, 'already-restricted accounts must not be locked repeatedly');
});

test('offline node: stale session/traffic stats become incomplete, lock is queued once, and recovery replays without double-charge', async () => {
  resetWorld();
  const nodeA = ensurePhysicalNode('203.0.113.60', true);
  const nodeB = ensurePhysicalNode('203.0.113.61', false);
  addServer(331, 'Rec A', '203.0.113.60');
  addServer(332, 'Rec B', '203.0.113.61');
  addGroup(431, 'Rec Pool', [331, 332]);
  const fixedNow = Date.parse('2026-12-27T13:00:00.000Z');
  addUser({
    id: 531,
    username: 'rec_user',
    groupId: 431,
    quotaBytes: 1000,
    expiresAt: new Date(fixedNow + 86_400_000).toISOString(),
  });
  seedNodeUser('203.0.113.60', 'rec_user');
  seedNodeUser('203.0.113.61', 'rec_user');

  const db = getDb();
  const oldIso = new Date(fixedNow - 1000).toISOString();
  db.prepare('UPDATE servers SET sessions_checked_at = ?, traffic_checked_at = ? WHERE id = 332').run(oldIso, oldIso);
  db.prepare(
    "INSERT INTO sessions (id,user_id,username,server_id,client_ip,pid,protocol,started_at) VALUES (?,?,?,?,?,?,?,?)"
  ).run('stale-b', 531, 'rec_user', 332, '198.51.100.9', 9001, 'dropbear', oldIso);

  trafficHandlers.set('remote|203.0.113.60|22', async (_srv, callIndex) => {
    if (callIndex === 1) return { boot: 'rec-a', counters: { rx: { rec_user: 1200 } }, errors: [] };
    if (callIndex === 2) return { boot: 'rec-a', counters: { tx4: { rec_user: 50 } }, errors: ['rx unavailable'] };
    return { boot: 'rec-a', counters: { rx: { rec_user: 1200 }, tx4: { rec_user: 50 } }, errors: [] };
  });
  trafficHandlers.set('remote|203.0.113.61|22', async () => {
    throw Error('Simulated offline collection');
  });

  const stages: string[] = [];
  setSchedulerTimingObserver(event => {
    if (event.username === 'rec_user') stages.push(event.stage);
  });
  try {
    await runHousekeepingTick(fixedNow);
    await waitForPendingEnforcement();
  } finally {
    setSchedulerTimingObserver(null);
  }
  assert.ok(stages.includes('enforcement_pending'));
  assert.ok(!stages.includes('enforcement_confirmed'));
  assert.equal((db.prepare("SELECT status FROM users WHERE username='rec_user'").get() as any).status, 'quota_exceeded');
  assert.equal(nodeA.users.get('rec_user')?.locked, true);
  assert.equal(nodeB.users.get('rec_user')?.locked, false);
  assert.equal((db.prepare("SELECT used_bytes FROM users WHERE username='rec_user'").get() as any).used_bytes, 1200);
  assert.equal((db.prepare('SELECT traffic_checked_at FROM servers WHERE id = 331').get() as any).traffic_checked_at, new Date(fixedNow).toISOString());
  assert.equal((db.prepare('SELECT traffic_checked_at FROM servers WHERE id = 332').get() as any).traffic_checked_at, null);
  assert.equal((db.prepare('SELECT sessions_checked_at FROM servers WHERE id = 332').get() as any).sessions_checked_at, null);
  const offlineServer = db.prepare('SELECT sessions_status, sessions_reason FROM servers WHERE id = 332').get() as any;
  assert.equal(offlineServer.sessions_status, 'incomplete');
  assert.equal(
    (db.prepare('SELECT COUNT(*) AS c FROM sessions WHERE server_id = 332').get() as any).c,
    1,
    'probe failure must preserve last-known session rows and not turn into zero definite connections'
  );
  assert.equal((db.prepare("SELECT enforcement_status FROM users WHERE username='rec_user'").get() as any).enforcement_status, 'partial');
  const queued = db.prepare("SELECT * FROM node_sync_queue WHERE server_id = 332 AND username = 'rec_user'").get() as any;
  assert.equal(queued?.action, 'lock_user');
  assert.equal(queued?.attempts, 1);
  const lockCallsAfterFirst = networkCalls.filter(c => c.kind === 'set_lock' && c.username === 'rec_user').length;

  // Partial collection on A keeps freshness incomplete, records the available counter, and does not re-lock.
  await runHousekeepingTick(fixedNow + 20_000);
  await waitForPendingEnforcement();
  assert.equal((db.prepare("SELECT used_bytes FROM users WHERE username='rec_user'").get() as any).used_bytes, 1250);
  assert.equal((db.prepare('SELECT traffic_checked_at FROM servers WHERE id = 331').get() as any).traffic_checked_at, null);
  assert.equal(networkCalls.filter(c => c.kind === 'set_lock' && c.username === 'rec_user').length, lockCallsAfterFirst);

  // Node B recovers; durable queue replays one lock and never unlocks.
  nodeB.online = true;
  const beforeReplayLocksB = networkCalls.filter(c => c.kind === 'set_lock' && c.nodeKey === 'remote|203.0.113.61|22').length;
  const replay = await processPendingSyncQueue(true);
  assert.ok(replay.succeeded >= 1);
  assert.equal(nodeB.users.get('rec_user')?.locked, true);
  const recovered = db.prepare("SELECT * FROM users WHERE username='rec_user'").get()!;
  assert.equal(recovered.enforcement_total_nodes, 2);
  assert.equal(recovered.enforcement_confirmed_count, 2);
  assert.equal(networkCalls.filter(c => c.kind === 'set_lock' && c.nodeKey === 'remote|203.0.113.61|22').length, beforeReplayLocksB + 1);
  assert.equal((db.prepare('SELECT COUNT(*) AS c FROM node_sync_queue').get() as any).c, 0);

  // Complete sample restores freshness without double-charging.
  await runHousekeepingTick(fixedNow + 40_000);
  await waitForPendingEnforcement();
  assert.equal((db.prepare("SELECT used_bytes FROM users WHERE username='rec_user'").get() as any).used_bytes, 1250);
  assert.equal(
    (db.prepare('SELECT traffic_checked_at FROM servers WHERE id = 331').get() as any).traffic_checked_at,
    new Date(fixedNow + 40_000).toISOString()
  );
});

test('backup restore baseline ignores stale pre-restore sample and historical node counters', async () => {
  resetWorld();
  ensurePhysicalNode('203.0.113.70', true);
  addServer(1, 'Restore Node', '203.0.113.70');
  addGroup(1, 'Restore Group', [1]);
  const fixedNow = Date.parse('2026-12-27T14:00:00.000Z');
  const expiresAt = new Date(fixedNow + 86_400_000).toISOString();
  addUser({
    id: 1,
    username: 'rest_user',
    groupId: 1,
    password: 'RestPass#1',
    quotaBytes: 10000,
    usedBytes: 5000,
    expiresAt,
  });
  const db = getDb();
  const encrypted = (db.prepare('SELECT encrypted_tunnel_password FROM users WHERE id = 1').get() as any).encrypted_tunnel_password;
  const preRestoreToken = nextTrafficSampleToken(1);
  const backup = makeBackup(
    [backupServer(1, 'Restore Node', '203.0.113.70')],
    [backupGroup(1, 'Restore Group', [1])],
    [
      backupUser({
        id: 1,
        username: 'rest_user',
        groupId: 1,
        password: 'RestPass#1',
        encryptedPassword: encrypted,
        quotaBytes: 10000,
        usedBytes: 5000,
        expiresAt,
        expiryDays: 30,
        maxConnections: 2,
      }),
    ]
  );
  const restoreRes = await api('/api/system/backup/restore', { method: 'POST', json: backup });
  assert.equal(restoreRes.status, 200);
  const baseline = db
    .prepare("SELECT boot, bytes FROM usage_checkpoints WHERE server_id = 1 AND user_id = 1 AND source = 'rx'")
    .get() as any;
  assert.equal(baseline.boot, 'baseline');
  assert.equal(baseline.bytes, 0);

  const stale = recordTraffic(
    1,
    { boot: 'old-boot', counters: { rx: { rest_user: 99_999 } }, errors: [] },
    preRestoreToken
  );
  assert.equal(stale.applied, false, 'pre-restore in-flight sample must be rejected by the restore epoch');
  assert.equal((db.prepare('SELECT used_bytes FROM users WHERE id = 1').get() as any).used_bytes, 5000);
  assert.equal(
    (db.prepare("SELECT boot FROM usage_checkpoints WHERE server_id = 1 AND user_id = 1 AND source = 'rx'").get() as any).boot,
    'baseline'
  );

  const post1 = nextTrafficSampleToken(1);
  recordTraffic(1, { boot: 'new-boot', counters: { rx: { rest_user: 99_999 } }, errors: [] }, post1);
  assert.equal((db.prepare('SELECT used_bytes FROM users WHERE id = 1').get() as any).used_bytes, 5000, 'first post-restore sample consumes baseline without recharge');
  const post2 = nextTrafficSampleToken(1);
  recordTraffic(1, { boot: 'new-boot', counters: { rx: { rest_user: 100_500 } }, errors: [] }, post2);
  assert.equal((db.prepare('SELECT used_bytes FROM users WHERE id = 1').get() as any).used_bytes, 5501, 'only new post-restore traffic is billed');
  // Predictive sampling after restore uses fresh observations/epoch and only bills new bytes.
  const previousFlag = process.env.NEXTSHIELD_EXPERIMENTAL_QUOTA_PREDICTIVE_SAMPLING;
  process.env.NEXTSHIELD_EXPERIMENTAL_QUOTA_PREDICTIVE_SAMPLING = 'true';
  resetConfigCache();
  try {
    resetPredictiveQuotaSamplingState();
    trafficHandlers.set('remote|203.0.113.70|22', () => ({
      boot: 'new-boot',
      counters: { rx: { rest_user: 101_000 } },
      errors: [],
    }));
    await runPredictiveQuotaStep(fixedNow + 1_000);
    assert.equal(
      (db.prepare('SELECT used_bytes FROM users WHERE id = 1').get() as any).used_bytes,
      6001,
      'post-restore predictive sample charges only the 500 new bytes'
    );
  } finally {
    if (previousFlag === undefined) delete process.env.NEXTSHIELD_EXPERIMENTAL_QUOTA_PREDICTIVE_SAMPLING;
    else process.env.NEXTSHIELD_EXPERIMENTAL_QUOTA_PREDICTIVE_SAMPLING = previousFlag;
    resetConfigCache();
  }
  // Keep the exported invalidation helper referenced for tests that simulate restore outside HTTP.
  invalidateTrafficSampleState();
});

test('slow queued sync cannot unlock or overwrite a newer quota lock on the same node', async () => {
  resetWorld();
  const nodeA = ensurePhysicalNode('203.0.113.80', true);
  addServer(341, 'Race A', '203.0.113.80');
  addGroup(441, 'Race Group', [341]);
  const fixedNow = Date.parse('2026-12-27T15:00:00.000Z');
  addUser({
    id: 541,
    username: 'race_user',
    groupId: 441,
    password: 'RacePass#1',
    quotaBytes: 1000,
    usedBytes: 0,
    expiresAt: new Date(fixedNow + 86_400_000).toISOString(),
  });
  seedNodeUser('203.0.113.80', 'race_user', true);
  enqueueNodeSync(341, 'sync_user', 541, 'race_user', 'offline');

  let releaseBatch!: () => void;
  const batchGate = new Promise<void>(resolve => { releaseBatch = resolve; });
  let batchEntered!: () => void;
  const batchStarted = new Promise<void>(resolve => { batchEntered = resolve; });
  const simBatch = nodeExecutor.syncUsersBatch;
  nodeExecutor.syncUsersBatch = async (srv: any, specs: any[]) => {
    batchEntered();
    await batchGate;
    return simBatch.call(nodeExecutor, srv, specs);
  };
  trafficHandlers.set('remote|203.0.113.80|22', async () => ({
    boot: 'race-boot',
    counters: { rx: { race_user: 1500 } },
    errors: [],
  }));

  let queuePromise: Promise<any> | null = null;
  let tickPromise: Promise<void> | null = null;
  try {
    queuePromise = processPendingSyncQueue(true);
    await batchStarted;
    tickPromise = runHousekeepingTick(fixedNow);
    await waitForCondition(
      () => (getDb().prepare("SELECT status FROM users WHERE username='race_user'").get() as any)?.status === 'quota_exceeded',
      1000
    );
    assert.equal(
      networkCalls.filter(c => c.kind === 'set_lock').length,
      0,
      'quota lock waits behind the in-flight sync for the same node/account'
    );
    releaseBatch();
    await queuePromise;
    await tickPromise;
    await waitForPendingEnforcement();
    assert.equal(nodeA.users.get('race_user')?.locked, true, 'newer quota lock must win over stale queued sync');
    assert.equal(networkCalls.filter(c => c.kind === 'set_lock').length, 1);
    const kinds = networkCalls.map(c => c.kind);
    assert.ok(kinds.lastIndexOf('sync_batch') < kinds.indexOf('set_lock'), 'lock executes after the older sync finishes');
    assert.equal((getDb().prepare('SELECT COUNT(*) AS c FROM node_sync_queue').get() as any).c, 0);
  } finally {
    releaseBatch();
    nodeExecutor.syncUsersBatch = simBatch;
    await Promise.allSettled([queuePromise, tickPromise].filter(Boolean));
    await waitForPendingEnforcement().catch(() => {});
  }
});

test('Dropbear live-session probe skips auth log with complete process/socket data and keeps fallback for missing info', async () => {
  resetWorld();
  const srv = {
    id: 999,
    name: 'Probe NC',
    ip: '203.0.113.90',
    location: 'Test',
    mode: 'remote',
    ssh_port: 22,
    dropbear_port: 443,
    ws_port: 80,
    stunnel_port: 444,
    udpgw_port: 7300,
    enable_dropbear: 1,
    enable_ws: 1,
    enable_stunnel: 1,
    enable_udpgw: 1,
    ssh_username: 'root',
    auth_type: 'managed_key',
    encrypted_secret: '',
  } as any;
  const originalRead = originalExecutorMethods.readLiveSessions;
  const originalRun = nodeExecutor.run;
  const calls: string[] = [];
  let outputs: string[] = [];
  nodeExecutor.run = async (_srv: any, cmd: string) => {
    calls.push(cmd);
    return { ok: true, sandbox: false, stdout: outputs.shift() ?? '', stderr: '', code: 0 };
  };
  try {
    const longName = 'vpn_' + 'a'.repeat(28);
    outputs = [[
      `1001|${longName}|198.51.100.7|dropbear`,
      '1002|vpn_same|2001:db8::42|dropbear',
      '1003|vpn_same|[2001:db8::99]|dropbear',
      '1001|duplicate_pid_ignored|198.51.100.8|dropbear',
      '1004|vpn_openssh||openssh',
    ].join('\n')];
    const normal = await originalRead.call(nodeExecutor, srv);
    assert.equal(normal.ok, true);
    assert.equal(calls.length, 1, 'normal process+socket probe uses one SSH request');
    assert.equal(/journalctl|\/var\/log\/auth\.log/.test(calls[0]), false, 'normal path must not read Dropbear auth logs');
    assert.equal(normal.sessions.length, 4);
    assert.equal(normal.sessions.find(s => s.pid === 1001)?.username, longName);
    assert.equal(normal.sessions.filter(s => s.username === 'vpn_same').length, 2);
    assert.equal(normal.sessions.find(s => s.pid === 1003)?.clientIp, '2001:db8::99');
    assert.equal(normal.sessions.find(s => s.pid === 1004)?.clientIp, '');
    assert.equal(normal.sessions.some(s => s.clientIp === 'Connected'), false);

    calls.length = 0;
    outputs = [
      `1001|${longName}||dropbear\n1002|vpn_same||dropbear`,
      [
        '===NEXUS_DROPBEAR_PS===',
        ' 1001 100 dropbear',
        ' 1002 100 dropbear',
        ' 1003 100 dropbear',
        ' 9999 100 dropbear',
        '===NEXUS_DROPBEAR_LOG===',
        `May 01 10:00:00 node dropbear[1001]: Password auth succeeded for '${longName}' from 2001:db8::42:44110`,
        "May 01 10:00:01 node dropbear[1002]: Pubkey auth succeeded for 'stale_pid_user' from 198.51.100.99:12345",
        "May 01 10:00:02 node dropbear[1003]: Password auth succeeded for 'vpn_fallback' from 198.51.100.100:5555",
      ].join('\n'),
    ];
    const fallback = await originalRead.call(nodeExecutor, srv);
    assert.equal(calls.length, 2, 'missing peer info triggers the auth-log fallback request');
    assert.equal(/journalctl|\/var\/log\/auth\.log/.test(calls[1]), true);
    assert.equal(fallback.sessions.find(s => s.pid === 1001)?.clientIp, '2001:db8::42');
    assert.equal(fallback.sessions.find(s => s.pid === 1002)?.clientIp, '', 'PID reused by a different auth user must not inherit stale IP');
    assert.equal(fallback.sessions.find(s => s.pid === 1003)?.username, 'vpn_fallback');
    assert.equal(fallback.sessions.find(s => s.pid === 1003)?.clientIp, '198.51.100.100');
    assert.equal(fallback.sessions.some(s => s.clientIp === 'Connected'), false);

    calls.length = 0;
    nodeExecutor.run = async (_srv: any, cmd: string) => {
      calls.push(cmd);
      return { ok: false, sandbox: false, stdout: '', stderr: 'SSH unreachable', code: 255 };
    };
    const offline = await originalRead.call(nodeExecutor, srv);
    assert.equal(offline.ok, false);
    assert.deepEqual(offline.sessions, []);
    assert.equal(calls.length, 1, 'offline node returns no fabricated sessions and does not request auth logs');
  } finally {
    nodeExecutor.run = originalRun;
  }
});


test('restriction: lock command success with unconfirmed session stop is reported separately (Scheduler, SyncQueue, logs, admin API)', async () => {
  resetWorld();
  const nodeA = ensurePhysicalNode('203.0.113.101', true);
  addServer(501, 'Restrict A', '203.0.113.101');
  addGroup(601, 'Restrict Pool', [501]);
  const fixedNow = Date.parse('2026-12-27T16:00:00.000Z');
  addUser({
    id: 701,
    username: 'stop_unconfirmed',
    groupId: 601,
    quotaBytes: 1000,
    expiresAt: new Date(fixedNow + 86_400_000).toISOString(),
  });
  seedNodeUser('203.0.113.101', 'stop_unconfirmed');
  nodeA.sessions.push({
    username: 'stop_unconfirmed',
    pid: 4242,
    clientIp: '198.51.100.44',
    protocol: 'openssh',
    startedAt: new Date(fixedNow).toISOString(),
  });
  trafficHandlers.set('remote|203.0.113.101|22', async () => ({
    boot: 'restrict-boot',
    counters: { rx: { stop_unconfirmed: 1500 } },
    errors: [],
  }));

  const simSetLock = nodeExecutor.setUserLock;
  nodeExecutor.setUserLock = async (srv: any, username: string, locked: boolean) => {
    const key = nodeKeyForServer(srv);
    networkCalls.push({ kind: 'set_lock', nodeKey: key, username, locked, at: performance.now() });
    const node = getPhysicalNode(srv);
    const existing = node.users.get(username);
    if (existing) existing.locked = locked;
    // Simulate a lock command succeeding while the transfer/session remains alive.
    return { ok: true, sandbox: false, stdout: '', stderr: '', code: 0 };
  };

  const stages: string[] = [];
  setSchedulerTimingObserver(e => {
    if (e.username === 'stop_unconfirmed' || e.serverId === 501) stages.push(e.stage);
  });
  try {
    await runHousekeepingTick(fixedNow);
    await waitForPendingEnforcement();
    const db = getDb();
    assert.equal((db.prepare("SELECT status FROM users WHERE username='stop_unconfirmed'").get() as any).status, 'quota_exceeded');
    const row = db.prepare("SELECT * FROM users WHERE username='stop_unconfirmed'").get() as any;
    assert.equal(row.enforcement_status, 'command_succeeded_stop_unconfirmed');
    assert.equal(row.enforcement_reason, 'sessions_still_active');
    assert.equal(row.enforcement_confirmed_count, 0);
    assert.equal(row.enforcement_total_nodes, 1);
    assert.ok(stages.includes('enforcement_started'));
    assert.ok(stages.includes('enforcement_lock_response'));
    assert.ok(stages.includes('enforcement_pending'));
    assert.ok(stages.includes('enforcement_unconfirmed'));
    assert.equal(stages.includes('enforcement_confirmed'), false, 'lock command success must not be labelled confirmed');

    const logRows = db.prepare("SELECT message, level FROM logs WHERE source='enforcement' ORDER BY id DESC").all() as any[];
    assert.ok(logRows.length >= 1);
    assert.ok(logRows[0].message.includes('lock_command=1/1'));
    assert.ok(logRows[0].message.includes('sessions_stop_confirmed=0/1'));
    assert.ok(logRows[0].message.includes('reason=sessions_still_active'));
    assert.equal(JSON.stringify(logRows).includes('UserPass#2026'), false);

    const usersRes = await api('/api/users');
    const usersBody = await readJson(usersRes);
    const apiUser = usersBody.find((u: any) => u.username === 'stop_unconfirmed');
    assert.equal(apiUser.enforcementStatus, 'command_succeeded_stop_unconfirmed');
    assert.equal(apiUser.enforcementReason, 'sessions_still_active');

    // Queued replay also separates command success from stop confirmation.
    addUser({ id: 702, username: 'replay_unconfirmed', groupId: 601, status: 'disabled' });
    seedNodeUser('203.0.113.101', 'replay_unconfirmed', true);
    nodeA.sessions.push({
      username: 'replay_unconfirmed',
      pid: 4243,
      clientIp: '198.51.100.45',
      protocol: 'openssh',
      startedAt: new Date(fixedNow).toISOString(),
    });
    enqueueNodeSync(501, 'lock_user', 702, 'replay_unconfirmed', 'offline');
    await processPendingSyncQueue(true);
    const replayRow = db.prepare("SELECT * FROM users WHERE username='replay_unconfirmed'").get() as any;
    assert.equal(replayRow.enforcement_status, 'command_succeeded_stop_unconfirmed');
    assert.equal(
      (db.prepare("SELECT COUNT(*) AS c FROM logs WHERE source='enforcement' AND message LIKE '%replay_unconfirmed%' AND message LIKE '%reason=sessions_still_active%'").get() as any).c,
      1
    );
  } finally {
    nodeExecutor.setUserLock = simSetLock;
    setSchedulerTimingObserver(null);
    await waitForPendingEnforcement().catch(() => {});
  }
});

test('restriction: probe failure/invalid data keeps last-known usage/sessions, marks incomplete, and never becomes zero or confirmed', async () => {
  resetWorld();
  ensurePhysicalNode('203.0.113.102', true);
  addServer(502, 'Probe Fail', '203.0.113.102');
  addGroup(602, 'Probe Pool', [502]);
  const fixedNow = Date.parse('2026-12-27T17:00:00.000Z');
  addUser({
    id: 703,
    username: 'probe_fail_user',
    groupId: 602,
    usedBytes: 777,
    quotaBytes: 1000,
    expiresAt: new Date(fixedNow - 1000).toISOString(),
  });
  const db = getDb();
  db.prepare(
    "INSERT INTO sessions (id,user_id,username,server_id,client_ip,pid,protocol,started_at) VALUES (?,?,?,?,?,?,?,?)"
  ).run('probe-old', 703, 'probe_fail_user', 502, '198.51.100.55', 9001, 'openssh', new Date(fixedNow - 5000).toISOString());
  db.prepare('UPDATE servers SET sessions_checked_at = ?, traffic_checked_at = ? WHERE id = 502').run(
    new Date(fixedNow - 1000).toISOString(),
    new Date(fixedNow - 1000).toISOString()
  );
  trafficHandlers.set('remote|203.0.113.102|22', async () => {
    throw Error('synthetic raw detail token=SHOULD_NOT_APPEAR');
  });
  sessionHandlers.set('remote|203.0.113.102|22', async () => ({
    sessions: [],
    sandbox: false,
    ok: false,
    error: 'raw ssh failure secret',
  }));

  await runHousekeepingTick(fixedNow);
  await waitForPendingEnforcement();
  assert.equal((db.prepare("SELECT used_bytes FROM users WHERE username='probe_fail_user'").get() as any).used_bytes, 777, 'probe error must not zero usage');
  assert.equal((db.prepare("SELECT COUNT(*) AS c FROM sessions WHERE id='probe-old'").get() as any).c, 1, 'probe error must not delete last-known sessions');
  const srv = db.prepare('SELECT * FROM servers WHERE id=502').get() as any;
  assert.equal(srv.traffic_checked_at, null);
  assert.equal(srv.traffic_status, 'incomplete');
  assert.equal(srv.traffic_reason, 'traffic_probe_failed');
  assert.equal(srv.sessions_checked_at, null);
  assert.equal(srv.sessions_status, 'incomplete');
  assert.equal(srv.sessions_reason, 'session_probe_failed');
  const logs = db.prepare('SELECT message FROM logs').all() as any[];
  const joinedLogs = logs.map(l => l.message).join('\n');
  assert.ok(joinedLogs.includes('traffic_probe_failed'));
  assert.ok(joinedLogs.includes('session_probe_failed'));
  assert.equal(joinedLogs.includes('SHOULD_NOT_APPEAR'), false);
  assert.equal(joinedLogs.includes('raw ssh failure secret'), false);

  // Invalid traffic snapshot shape is also incomplete, not zero.
  trafficHandlers.set('remote|203.0.113.102|22', async () => ({ bad: true }));
  await runHousekeepingTick(fixedNow + 20_000);
  assert.equal((db.prepare("SELECT used_bytes FROM users WHERE username='probe_fail_user'").get() as any).used_bytes, 777);
  assert.equal((db.prepare('SELECT traffic_reason FROM servers WHERE id=502').get() as any).traffic_reason, 'traffic_sample_invalid');

  // Lock command succeeds, but verification probe returns invalid/incomplete data.
  const simSetLock = nodeExecutor.setUserLock;
  nodeExecutor.setUserLock = async (srvArg: any, username: string) => {
    const node = getPhysicalNode(srvArg);
    const existing = node.users.get(username);
    if (existing) existing.locked = true;
    return { ok: true, sandbox: false, stdout: '', stderr: '', code: 0 };
  };
  sessionHandlers.set('remote|203.0.113.102|22', async () => ({
    sessions: [],
    sandbox: false,
    ok: true,
    incomplete: true,
    reliable: false,
    warnings: ['invalid_probe_output'],
  }));
  try {
    enqueueNodeSync(502, 'lock_user', 703, 'probe_fail_user', 'queued for test');
    await processPendingSyncQueue(true);
    const row = db.prepare("SELECT * FROM users WHERE username='probe_fail_user'").get() as any;
    assert.equal(row.enforcement_status, 'command_succeeded_stop_unconfirmed');
    assert.equal(row.enforcement_reason, 'session_probe_incomplete');
  } finally {
    nodeExecutor.setUserLock = simSetLock;
  }
});

test('Dropbear root-owned forwarding worker is detected as unreliable, never attributed, hidden from clients, and admin is notified', async () => {
  resetWorld();
  ensurePhysicalNode('203.0.113.103', true);
  addServer(503, 'Dropbear NC', '203.0.113.103');
  getDb().prepare('UPDATE servers SET enable_dropbear = 1, dropbear_port = 443 WHERE id = 503').run();
  addGroup(603, 'Dropbear Pool', [503]);
  addUser({ id: 704, username: 'db_user', groupId: 603 });
  const token = (getDb().prepare("SELECT sub_token FROM users WHERE id=704").get() as any).sub_token;

  const originalRun = nodeExecutor.run;
  const simRead = nodeExecutor.readLiveSessions;
  nodeExecutor.readLiveSessions = originalExecutorMethods.readLiveSessions;
  const outputs = [
    [
      '===NEXUS_DROPBEAR_ROOT_WORKER===',
      '===NEXUS_DROPBEAR_NEEDS_AUTH_LOG===',
    ].join('\n'),
    [
      '===NEXUS_DROPBEAR_PS===',
      '5001 100 0 dropbear',
      '===NEXUS_DROPBEAR_LOG===',
      "May 01 10:00:00 node dropbear[5001]: Password auth succeeded for 'db_user' from 203.0.113.9:43000",
      '===NEXUS_DROPBEAR_PASSWD===',
      'db_user:1001',
    ].join('\n'),
  ];
  const calls: string[] = [];
  nodeExecutor.run = async (_srv: any, cmd: string) => {
    calls.push(cmd);
    return { ok: true, sandbox: false, stdout: outputs.shift() ?? '', stderr: '', code: 0 };
  };
  try {
    const probe = await nodeExecutor.readLiveSessions(getDb().prepare('SELECT * FROM servers WHERE id=503').get() as any);
    assert.equal(probe.ok, true);
    assert.equal(probe.sessions.length, 0, 'root-owned Dropbear worker must never be emitted as a user session');
    assert.equal(probe.incomplete, true);
    assert.equal(probe.reliable, false);
    assert.ok(probe.warnings.includes('dropbear_worker_runs_as_root'));
    assert.equal(probe.dropbearCompatibility?.status, 'unreliable');
    assert.equal(probe.dropbearCompatibility?.recommended, false);

    outputs.push(
      '===NEXUS_DROPBEAR_ROOT_WORKER===\n===NEXUS_DROPBEAR_NEEDS_AUTH_LOG===',
      [
        '===NEXUS_DROPBEAR_PS===',
        '5001 100 0 dropbear',
        '===NEXUS_DROPBEAR_LOG===',
        "May 01 10:00:00 node dropbear[5001]: Password auth succeeded for 'db_user' from 203.0.113.9:43000",
        '===NEXUS_DROPBEAR_PASSWD===',
        'db_user:1001',
      ].join('\n')
    );
    const refresh = await api('/api/sessions/refresh', { method: 'POST' });
    assert.equal(refresh.status, 200);
    const db = getDb();
    const srv = db.prepare('SELECT * FROM servers WHERE id=503').get() as any;
    assert.equal(srv.dropbear_compat, 'unreliable');
    assert.equal(srv.dropbear_compat_reason, 'dropbear_worker_runs_as_root');
    assert.equal(srv.sessions_status, 'incomplete');
    assert.ok(
      (db.prepare("SELECT COUNT(*) AS c FROM logs WHERE source='capabilities' AND message LIKE '%Dropbear compatibility%unreliable%'").get() as any).c >= 1
    );
    assert.equal(calls.length, 4);
  } finally {
    nodeExecutor.run = originalRun;
    nodeExecutor.readLiveSessions = simRead;
  }

  const subRes = await api(`/api/users/sub/${encodeURIComponent(token)}`, { auth: false });
  assert.equal(subRes.status, 200);
  const subBody = await readJson(subRes);
  assert.equal(subBody.nodes[0].dropbearPort, null, 'unreliable Dropbear must not be offered to clients by default');
  assert.equal(subBody.nodes[0].dropbearUnreliable, true);
  const serversRes = await api('/api/servers');
  const serversBody = await readJson(serversRes);
  const s = serversBody.find((x: any) => x.id === 503);
  assert.equal(s.dropbearCompat, 'unreliable');
  assert.equal(s.dropbearCompatReason, 'dropbear_worker_runs_as_root');
});

test('expiry: exact UTC boundary locks new login and kills existing session at midday and midnight; first-connect and unlimited stay exact', async () => {
  resetWorld();
  const nodeA = ensurePhysicalNode('203.0.113.104', true);
  addServer(504, 'Expiry A', '203.0.113.104');
  addGroup(604, 'Expiry Pool', [504]);
  const midday = Date.parse('2026-12-27T15:00:00.000Z');
  const midnight = Date.parse('2026-12-28T00:00:00.000Z');
  addUser({ id: 705, username: 'exp_mid', groupId: 604, expiresAt: '2026-12-27T15:00:00.000Z' });
  addUser({ id: 706, username: 'exp_midnight', groupId: 604, expiresAt: '2026-12-28T00:00:00.000Z' });
  addUser({ id: 707, username: 'exp_unlimited', groupId: 604, expiryMode: 'unlimited', expiryDays: 0, expiresAt: null });
  addUser({ id: 708, username: 'exp_fc', groupId: 604, expiryMode: 'first_connect', expiryDays: 1, expiresAt: null });
  for (const name of ['exp_mid', 'exp_midnight', 'exp_unlimited', 'exp_fc']) {
    seedNodeUser('203.0.113.104', name);
  }
  nodeA.sessions.push({
    username: 'exp_mid',
    pid: 8100,
    clientIp: '198.51.100.60',
    protocol: 'openssh',
    startedAt: new Date(midday - 10_000).toISOString(),
  });

  // First-connect starts at 15:00Z and must not be allowed to lock early or extend past exact expiry.
  await activateFirstConnections(['exp_fc'], midday);
  const fcRow = getDb().prepare("SELECT * FROM users WHERE username='exp_fc'").get() as any;
  assert.equal(fcRow.expires_at, '2026-12-28T15:00:00.000Z');
  assert.equal(formatLinuxAccountExpiry(fcRow.expires_at), '2026-12-29');
  assert.equal(formatLinuxAccountExpiry('2026-12-27T15:00:00.000Z'), '2026-12-28');
  assert.equal(formatLinuxAccountExpiry('2026-12-28T00:00:00.000Z'), '2026-12-28');

  // One ms before midday: active and OS lock command has not run (new login allowed).
  await runHousekeepingTick(midday - 1);
  await waitForPendingEnforcement();
  let db = getDb();
  assert.equal((db.prepare("SELECT status FROM users WHERE username='exp_mid'").get() as any).status, 'active');
  assert.equal(nodeA.users.get('exp_mid')?.locked, false);
  assert.equal(networkCalls.filter(c => c.kind === 'set_lock' && c.username === 'exp_mid').length, 0);

  // Exactly at midday: expired, locked (blocks new login), existing session removed/verified.
  await runHousekeepingTick(midday);
  await waitForPendingEnforcement();
  db = getDb();
  assert.equal((db.prepare("SELECT status FROM users WHERE username='exp_mid'").get() as any).status, 'expired');
  assert.equal(nodeA.users.get('exp_mid')?.locked, true);
  assert.equal(nodeA.sessions.some(s => s.username === 'exp_mid'), false, 'existing session must be killed at exact expiry');
  assert.equal((db.prepare("SELECT enforcement_status FROM users WHERE username='exp_mid'").get() as any).enforcement_status, 'confirmed');
  assert.equal((db.prepare("SELECT status FROM users WHERE username='exp_midnight'").get() as any).status, 'active');
  assert.equal(nodeA.users.get('exp_midnight')?.locked, false);
  assert.equal((db.prepare("SELECT status FROM users WHERE username='exp_unlimited'").get() as any).status, 'active');

  // Exactly at midnight UTC: midnight expiry locks; unlimited never locks; first-connect still before its own expiry.
  await runHousekeepingTick(midnight);
  await waitForPendingEnforcement();
  db = getDb();
  assert.equal((db.prepare("SELECT status FROM users WHERE username='exp_midnight'").get() as any).status, 'expired');
  assert.equal(nodeA.users.get('exp_midnight')?.locked, true);
  assert.equal((db.prepare("SELECT status FROM users WHERE username='exp_unlimited'").get() as any).status, 'active');
  assert.equal(nodeA.users.get('exp_unlimited')?.locked, false);
  assert.equal(networkCalls.some(c => c.kind === 'set_lock' && c.username === 'exp_unlimited'), false);

  // First-connect exact expiry boundary.
  await runHousekeepingTick(Date.parse('2026-12-28T15:00:00.000Z'));
  await waitForPendingEnforcement();
  db = getDb();
  assert.equal((db.prepare("SELECT status FROM users WHERE username='exp_fc'").get() as any).status, 'expired');
  assert.equal(nodeA.users.get('exp_fc')?.locked, true);
});

test('late failed polls from before restore cannot erase new node observations', async () => {
  resetWorld();
  const ip = '203.0.113.75';
  ensurePhysicalNode(ip, true);
  addServer(401, 'Reused ID', ip);
  const key = 'remote|' + ip + '|22';
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let entered = 0;
  trafficHandlers.set(key, async () => { entered++; await gate; throw Error('old sample'); });
  sessionHandlers.set(key, async () => {
    entered++;
    await gate;
    return { ok: false, sandbox: false, sessions: [] };
  });
  const tick = runHousekeepingTick();
  await new Promise(resolve => setImmediate(resolve));
  invalidateTrafficSampleState();
  const stamp = new Date().toISOString();
  const db = getDb();
  trafficHandlers.set(key, () => ({boot:'replacement', counters:{rx:{}}, errors:[]}));
  sessionHandlers.set(key, () => ({ok:true, sandbox:false, sessions:[]}));
  const replacement = runHousekeepingTick(Date.parse(stamp));
  await new Promise(resolve => setImmediate(resolve));
  const fresh = db.prepare('SELECT traffic_checked_at,sessions_checked_at FROM servers WHERE id=401').get()!;
  release();
  await replacement;
  assert.equal(fresh.traffic_checked_at, stamp);
  assert.equal(fresh.sessions_checked_at, stamp);
  await tick;
  assert.equal(entered, 2);
  const updated = db.prepare('SELECT traffic_checked_at, sessions_checked_at FROM servers WHERE id=401').get()!;
  assert.equal(updated.traffic_checked_at, stamp);
  assert.equal(updated.sessions_checked_at, stamp);
});

test('one successful replay does not confirm another server with a live session', async () => {
  resetWorld();
  const a = ensurePhysicalNode('203.0.113.121', true);
  ensurePhysicalNode('203.0.113.122', true);
  addServer(901, 'First', '203.0.113.121');
  addServer(902, 'Second', '203.0.113.122');
  addGroup(903, 'Pair', [901, 902]);
  addUser({id:904,username:'pair_user',groupId:903,status:'disabled'});
  a.sessions.push({username:'pair_user',pid:9101,clientIp:'192.0.2.4',protocol:'openssh',startedAt:new Date().toISOString()});
  // Keep the observation independent of the simulator's successful lock response.
  const stillLive = [...a.sessions];
  sessionHandlers.set('remote|203.0.113.121|22', () => ({ok:true,sandbox:false,sessions:stillLive}));
  for (const id of [901,902]) {
    enqueueNodeSync(id,'lock_user',904,'pair_user','waiting');
    await processPendingSyncQueue(true);
    if (id === 901) {
      const partial = getDb().prepare('SELECT * FROM users WHERE id=904').get()!;
      assert.equal(partial.enforcement_status, 'partial');
      assert.equal(partial.enforcement_reason, 'node_outcome_missing');
    }
  }
  const user = getDb().prepare('SELECT * FROM users WHERE id=904').get()!;
  assert.equal(user.enforcement_status,'command_succeeded_stop_unconfirmed');
  assert.equal(user.enforcement_confirmed_count,1);
  assert.equal(user.enforcement_total_nodes,2);
  getDb().exec("UPDATE users SET status='active' WHERE id=904");
  assert.equal(getDb().prepare('SELECT enforcement_status FROM users WHERE id=904').get()?.enforcement_status, '');
});

test('restriction: only one confirmed node is never confirmed overall; admin and client views expose unconfirmed status', async () => {
  resetWorld();
  const nodeB = ensurePhysicalNode('203.0.113.211', true);
  ensurePhysicalNode('203.0.113.210', true);
  addServer(711, 'Partial A', '203.0.113.210');
  addServer(712, 'Partial B', '203.0.113.211');
  addGroup(811, 'Partial Pool', [711, 712]);
  const fixedNow = Date.parse('2026-12-27T18:00:00.000Z');
  addUser({
    id: 811,
    username: 'partial_user',
    groupId: 811,
    password: 'Partial#2026',
    quotaBytes: 1000,
    usedBytes: 0,
    expiresAt: new Date(fixedNow + 86_400_000).toISOString(),
  });
  seedNodeUser('203.0.113.210', 'partial_user');
  seedNodeUser('203.0.113.211', 'partial_user');
  const liveOnB = [{
    username: 'partial_user',
    pid: 7777,
    clientIp: '198.51.100.77',
    protocol: 'openssh',
    startedAt: new Date(fixedNow).toISOString(),
  }];
  nodeB.sessions.push({ ...liveOnB[0] });
  sessionHandlers.set('remote|203.0.113.211|22', () => ({ ok: true, sandbox: false, sessions: liveOnB }));
  trafficHandlers.set('remote|203.0.113.210|22', () => ({ boot: 'p-a', counters: { rx: { partial_user: 600 } }, errors: [] }));
  trafficHandlers.set('remote|203.0.113.211|22', () => ({ boot: 'p-b', counters: { rx: { partial_user: 600 } }, errors: [] }));

  const timing: SchedulerTimingEvent[] = [];
  setSchedulerTimingObserver(e => timing.push(e));
  try {
    await runHousekeepingTick(fixedNow);
    await waitForPendingEnforcement();
  } finally {
    setSchedulerTimingObserver(null);
  }
  const db = getDb();
  const row = db.prepare("SELECT * FROM users WHERE username='partial_user'").get() as any;
  assert.equal(row.status, 'quota_exceeded');
  assert.equal(row.enforcement_status, 'command_succeeded_stop_unconfirmed');
  assert.notEqual(row.enforcement_status, 'confirmed');
  assert.equal(row.enforcement_reason, 'sessions_still_active');
  assert.equal(row.enforcement_confirmed_count, 1);
  assert.equal(row.enforcement_total_nodes, 2);
  assert.ok(timing.some(e => e.stage === 'enforcement_node_confirmed' && e.serverId === 711));
  assert.ok(timing.some(e => e.stage === 'enforcement_node_unconfirmed' && e.serverId === 712));
  assert.ok(timing.some(e => e.stage === 'enforcement_pending'));
  assert.equal(timing.some(e => e.stage === 'enforcement_confirmed'), false);

  const adminRes = await api('/api/users');
  const adminBody = await readJson(adminRes);
  const adminUser = adminBody.find((u: any) => u.username === 'partial_user');
  assert.equal(adminUser.enforcementStatus, 'command_succeeded_stop_unconfirmed');
  assert.equal(adminUser.enforcementReason, 'sessions_still_active');
  assert.equal(adminUser.enforcementConfirmedCount, 1);
  assert.equal(adminUser.enforcementTotalNodes, 2);

  getDb().prepare("UPDATE users SET password_hash=? WHERE username='partial_user'")
    .run(await hashPasswordAsync('Partial#2026'));
  const loginRes = await api('/api/auth/login', {
    method: 'POST',
    auth: false,
    json: { username: 'partial_user', password: 'Partial#2026' },
  });
  assert.equal(loginRes.status, 200);
  const loginBody = await readJson(loginRes);
  const meRes = await api('/api/auth/me', {
    auth: false,
    headers: { Authorization: `Bearer ${loginBody.token}` },
  });
  assert.equal(meRes.status, 200);
  const meBody = await readJson(meRes);
  assert.equal(meBody.user.enforcementStatus, 'command_succeeded_stop_unconfirmed');
  assert.equal(meBody.user.enforcementReason, 'sessions_still_active');
  assert.equal(meBody.user.enforcementConfirmedCount, 1);
  assert.equal(meBody.user.enforcementTotalNodes, 2);

  const subRes = await api(`/api/users/sub/${encodeURIComponent(row.sub_token)}`, { auth: false });
  const subBody = await readJson(subRes);
  assert.equal(subBody.enforcementStatus, 'command_succeeded_stop_unconfirmed');
  assert.equal(subBody.enforcementReason, 'sessions_still_active');
});

test('restriction: per-node outcome is persisted before slow second response and recovery after restart finishes only missing node', async () => {
  resetWorld();
  ensurePhysicalNode('203.0.113.220', true);
  const nodeB = ensurePhysicalNode('203.0.113.221', true);
  addServer(721, 'Restart A', '203.0.113.220');
  addServer(722, 'Restart B', '203.0.113.221');
  addGroup(821, 'Restart Pool', [721, 722]);
  const fixedNow = Date.parse('2026-12-27T18:30:00.000Z');
  addUser({
    id: 821,
    username: 'restart_user',
    groupId: 821,
    password: 'Restart#2026',
    quotaBytes: 1000,
    expiresAt: new Date(fixedNow + 86_400_000).toISOString(),
  });
  seedNodeUser('203.0.113.220', 'restart_user');
  seedNodeUser('203.0.113.221', 'restart_user');
  trafficHandlers.set('remote|203.0.113.220|22', () => ({ boot: 'r-a', counters: { rx: { restart_user: 600 } }, errors: [] }));
  trafficHandlers.set('remote|203.0.113.221|22', () => ({ boot: 'r-b', counters: { rx: { restart_user: 600 } }, errors: [] }));

  let releaseB!: () => void;
  const gateB = new Promise<void>(resolve => { releaseB = resolve; });
  sessionHandlers.set('remote|203.0.113.221|22', async () => {
    await gateB;
    return { ok: true, sandbox: false, sessions: [] };
  });
  const timing: SchedulerTimingEvent[] = [];
  setSchedulerTimingObserver(e => timing.push(e));
  let tickPromise: Promise<void> | null = null;
  try {
    tickPromise = runHousekeepingTick(fixedNow);
    await waitForCondition(() => {
      const row = getDb().prepare("SELECT enforcement_nodes FROM users WHERE username='restart_user'").get() as any;
      try {
        const nodes = JSON.parse(String(row?.enforcement_nodes || '[]'));
        return nodes.some((o: any) => o.serverId === 721 && o.sessionsStopped === 'confirmed');
      } catch {
        return false;
      }
    }, 2000);
    const db = getDb();
    const interim = db.prepare("SELECT * FROM users WHERE username='restart_user'").get() as any;
    assert.notEqual(interim.enforcement_status, 'confirmed');
    assert.equal(interim.enforcement_status, 'partial');
    assert.equal(interim.enforcement_confirmed_count, 1);
    assert.equal(interim.enforcement_total_nodes, 2);
    const interimNodes = JSON.parse(interim.enforcement_nodes);
    const outcomeB = interimNodes.find((o: any) => o.serverId === 722);
    assert.equal(outcomeB.reasonCode, 'enforcement_in_progress');
    assert.equal(timing.some(e => e.stage === 'enforcement_confirmed'), false);
    releaseB();
    await tickPromise;
    await waitForPendingEnforcement();
    const finalRow = db.prepare("SELECT * FROM users WHERE username='restart_user'").get() as any;
    assert.equal(finalRow.enforcement_status, 'confirmed');
    assert.equal(finalRow.enforcement_confirmed_count, 2);
    assert.equal(timing.filter(e => e.stage === 'enforcement_node_confirmed').length, 2);
    assert.ok(timing.some(e => e.stage === 'enforcement_confirmed'));
  } finally {
    releaseB();
    setSchedulerTimingObserver(null);
    if (tickPromise) await tickPromise.catch(() => {});
    await waitForPendingEnforcement().catch(() => {});
  }

  // Simulate a fresh panel process that only has the persisted partial snapshot
  // (node A confirmed, node B missing) and must finish without confirming early.
  resetWorld();
  const nodeA2 = ensurePhysicalNode('203.0.113.222', true);
  const nodeB2 = ensurePhysicalNode('203.0.113.223', true);
  addServer(723, 'Recover A', '203.0.113.222');
  addServer(724, 'Recover B', '203.0.113.223');
  addGroup(822, 'Recover Pool', [723, 724]);
  addUser({
    id: 822,
    username: 'recover_user',
    groupId: 822,
    quotaBytes: 1000,
    usedBytes: 1500,
    expiryMode: 'unlimited',
    expiryDays: 0,
    expiresAt: null,
    status: 'quota_exceeded',
  });
  const db2 = getDb();
  const persisted = [{
    serverId: 723,
    serverName: 'Recover A',
    reachability: 'reachable',
    command: 'applied',
    sessionsStopped: 'confirmed',
    reasonCode: 'sessions_confirmed_stopped',
    queued: false,
    verifiedAt: 1000,
  }, {
    serverId: 724,
    serverName: 'Recover B',
    reachability: 'unknown',
    command: 'unknown',
    sessionsStopped: 'unknown',
    reasonCode: 'node_outcome_missing',
    queued: false,
  }];
  db2.prepare(`UPDATE users SET enforcement_status='partial', enforcement_reason='node_outcome_missing',
    enforcement_confirmed_count=1, enforcement_total_nodes=2, enforcement_nodes=? WHERE id=822`)
    .run(JSON.stringify(persisted));
  seedNodeUser('203.0.113.222', 'recover_user', true);
  seedNodeUser('203.0.113.223', 'recover_user', false);
  const simSetLock = nodeExecutor.setUserLock;
  const lockCalls: Array<{ nodeKey: string; username: string }> = [];
  nodeExecutor.setUserLock = async (srv: any, username: string, locked: boolean) => {
    lockCalls.push({ nodeKey: nodeKeyForServer(srv), username });
    return simSetLock.call(nodeExecutor, srv, username, locked);
  };
  try {
    await runHousekeepingTick(Date.parse('2026-12-27T19:00:00.000Z'));
    await waitForPendingEnforcement();
    assert.deepEqual(lockCalls.map(c => c.nodeKey), ['remote|203.0.113.223|22'], 'confirmed node A must not be locked again');
    assert.equal(nodeA2.users.get('recover_user')?.locked, true);
    assert.equal(nodeB2.users.get('recover_user')?.locked, true);
    const recovered = db2.prepare("SELECT * FROM users WHERE id=822").get() as any;
    assert.equal(recovered.enforcement_status, 'confirmed');
    assert.equal(recovered.enforcement_confirmed_count, 2);
    assert.equal(recovered.enforcement_total_nodes, 2);
  } finally {
    nodeExecutor.setUserLock = simSetLock;
  }
});

test('restriction: queue replay after panel restart confirms only when every node stop is verified', async () => {
  resetWorld();
  const nodeA = ensurePhysicalNode('203.0.113.230', true);
  const nodeB = ensurePhysicalNode('203.0.113.231', false);
  addServer(731, 'Queue A', '203.0.113.230');
  addServer(732, 'Queue B', '203.0.113.231');
  addGroup(831, 'Queue Pool', [731, 732]);
  const fixedNow = Date.parse('2026-12-27T19:30:00.000Z');
  addUser({
    id: 831,
    username: 'queue_restart',
    groupId: 831,
    quotaBytes: 1000,
    expiresAt: new Date(fixedNow + 86_400_000).toISOString(),
  });
  seedNodeUser('203.0.113.230', 'queue_restart');
  seedNodeUser('203.0.113.231', 'queue_restart');
  trafficHandlers.set('remote|203.0.113.230|22', () => ({ boot: 'q-a', counters: { rx: { queue_restart: 1500 } }, errors: [] }));
  trafficHandlers.set('remote|203.0.113.231|22', async () => {
    throw new Error('node B offline');
  });
  await runHousekeepingTick(fixedNow);
  await waitForPendingEnforcement();
  const db = getDb();
  let row = db.prepare("SELECT * FROM users WHERE username='queue_restart'").get() as any;
  assert.equal(row.enforcement_status, 'partial');
  assert.equal(row.enforcement_confirmed_count, 1);
  assert.equal(nodeA.users.get('queue_restart')?.locked, true);
  assert.equal(nodeB.users.get('queue_restart')?.locked, false);
  assert.ok(db.prepare("SELECT * FROM node_sync_queue WHERE server_id=732 AND username='queue_restart' AND action='lock_user'").get());

  closeDb();
  const reopened = getDb();
  nodeB.online = true;
  await processPendingSyncQueue(true);
  row = reopened.prepare("SELECT * FROM users WHERE username='queue_restart'").get() as any;
  assert.equal(row.enforcement_status, 'confirmed');
  assert.equal(row.enforcement_confirmed_count, 2);
  assert.equal(row.enforcement_total_nodes, 2);
  assert.equal(nodeB.users.get('queue_restart')?.locked, true);
});

test('restriction: group switch clears stale partial enforcement and locks only new assignment without false confirmation', async () => {
  resetWorld();
  const nodeA = ensurePhysicalNode('203.0.113.240', true);
  const nodeB = ensurePhysicalNode('203.0.113.241', true);
  const nodeC = ensurePhysicalNode('203.0.113.242', true);
  addServer(741, 'Group A', '203.0.113.240');
  addServer(742, 'Group B', '203.0.113.241');
  addServer(743, 'Group C', '203.0.113.242');
  addGroup(841, 'Old Group', [741, 742]);
  addGroup(842, 'New Group', [743]);
  addUser({
    id: 841,
    username: 'group_switch',
    groupId: 841,
    password: 'Group#2026',
    quotaBytes: 1000,
    usedBytes: 1500,
    expiryMode: 'unlimited',
    expiryDays: 0,
    expiresAt: null,
    status: 'quota_exceeded',
  });
  for (const ip of ['203.0.113.240', '203.0.113.241', '203.0.113.242']) seedNodeUser(ip, 'group_switch');
  const db = getDb();
  db.prepare(`UPDATE users SET enforcement_status='command_succeeded_stop_unconfirmed',
    enforcement_reason='sessions_still_active', enforcement_confirmed_count=1, enforcement_total_nodes=2,
    enforcement_nodes=? WHERE id=841`).run(JSON.stringify([
      { serverId: 741, serverName: 'Group A', reachability: 'reachable', command: 'applied', sessionsStopped: 'confirmed', reasonCode: 'sessions_confirmed_stopped', queued: false },
      { serverId: 742, serverName: 'Group B', reachability: 'reachable', command: 'applied', sessionsStopped: 'not_stopped', reasonCode: 'sessions_still_active', queued: false },
    ]));
  networkCalls = [];
  const res = await api('/api/users/841', { method: 'PUT', json: { groupId: 842 } });
  assert.equal(res.status, 200);
  const body = await readJson(res);
  assert.equal(body.user.status, 'quota_exceeded');
  assert.equal(body.user.enforcementStatus, '');
  const switched = db.prepare("SELECT * FROM users WHERE id=841").get() as any;
  assert.equal(switched.group_id, 842);
  assert.equal(switched.enforcement_status, '');
  assert.equal(switched.enforcement_nodes, '[]');
  assert.equal(nodeA.users.has('group_switch'), false);
  assert.equal(nodeB.users.has('group_switch'), false);
  assert.equal(nodeC.users.get('group_switch')?.locked, true);
  assert.equal(networkCalls.some(c => c.kind === 'set_lock'), false, 'group sync must not fabricate a confirmed lock result');
});

test('restriction: re-enable/reset-usage clears enforcement, unlocks nodes, and late in-flight outcome cannot overwrite active account', async () => {
  resetWorld();
  ensurePhysicalNode('203.0.113.250', true);
  addServer(751, 'Reenable A', '203.0.113.250');
  addGroup(851, 'Reenable Pool', [751]);
  const fixedNow = Date.parse('2026-12-27T20:00:00.000Z');
  addUser({
    id: 851,
    username: 'reenable_user',
    groupId: 851,
    password: 'Reenable#2026',
    quotaBytes: 1000,
    usedBytes: 0,
    expiresAt: new Date(fixedNow + 86_400_000).toISOString(),
  });
  seedNodeUser('203.0.113.250', 'reenable_user');
  trafficHandlers.set('remote|203.0.113.250|22', () => ({ boot: 're-boot', counters: { rx: { reenable_user: 1500 } }, errors: [] }));

  let releaseVerify!: () => void;
  const verifyGate = new Promise<void>(resolve => { releaseVerify = resolve; });
  sessionHandlers.set('remote|203.0.113.250|22', async () => {
    await verifyGate;
    return { ok: true, sandbox: false, sessions: [] };
  });
  let tickPromise: Promise<void> | null = null;
  try {
    tickPromise = runHousekeepingTick(fixedNow);
    await waitForCondition(
      () => networkCalls.some(c => c.kind === 'set_lock' && c.username === 'reenable_user'),
      2000
    );
    assert.equal(
      (getDb().prepare("SELECT status FROM users WHERE username='reenable_user'").get() as any).status,
      'quota_exceeded'
    );
    const resetPromise = api('/api/users/851/reset-usage', { method: 'POST' });
    await waitForCondition(
      () => (getDb().prepare("SELECT status, used_bytes FROM users WHERE username='reenable_user'").get() as any).status === 'active',
      2000
    );
    releaseVerify();
    await tickPromise;
    await waitForPendingEnforcement();
    const resetRes = await resetPromise;
    assert.equal(resetRes.status, 200);
    const db = getDb();
    const row = db.prepare("SELECT * FROM users WHERE username='reenable_user'").get() as any;
    assert.equal(row.status, 'active');
    assert.equal(row.used_bytes, 0);
    assert.equal(row.enforcement_status, '');
    assert.equal(row.enforcement_reason, '');
    assert.equal(row.enforcement_nodes, '[]');
    assert.equal(row.enforcement_confirmed_count, 0);
    assert.equal(row.enforcement_total_nodes, 0);
    assert.equal((physicalNodes.get('remote|203.0.113.250|22')!).users.get('reenable_user')?.locked, false);
    const adminRes = await api('/api/users');
    const adminUser = (await readJson(adminRes)).find((u: any) => u.username === 'reenable_user');
    assert.equal(adminUser.status, 'active');
    assert.equal(adminUser.enforcementStatus, '');
  } finally {
    releaseVerify();
    sessionHandlers.delete('remote|203.0.113.250|22');
    if (tickPromise) await tickPromise.catch(() => {});
    await waitForPendingEnforcement().catch(() => {});
  }
});

test('restriction: queued lock replay cannot overwrite enforcement history after account is re-enabled', async () => {
  resetWorld();
  const nodeA = ensurePhysicalNode('203.0.113.252', true);
  addServer(753, 'Queue Reenable', '203.0.113.252');
  addGroup(853, 'Queue Reenable Pool', [753]);
  addUser({
    id: 853,
    username: 'queue_reenable',
    groupId: 853,
    password: 'ReenableQ#2026',
    quotaBytes: 1000,
    usedBytes: 1500,
    expiryMode: 'unlimited',
    expiryDays: 0,
    expiresAt: null,
    status: 'quota_exceeded',
  });
  seedNodeUser('203.0.113.252', 'queue_reenable');
  enqueueNodeSync(753, 'lock_user', 853, 'queue_reenable', 'offline');

  let releaseVerify!: () => void;
  const verifyGate = new Promise<void>(resolve => { releaseVerify = resolve; });
  sessionHandlers.set('remote|203.0.113.252|22', async () => {
    await verifyGate;
    return { ok: true, sandbox: false, sessions: [] };
  });

  let queuePromise: Promise<any> | null = null;
  let resetPromise: Promise<Response> | null = null;
  try {
    queuePromise = processPendingSyncQueue(true);
    await waitForCondition(
      () => networkCalls.some(c => c.kind === 'sessions' && c.nodeKey === 'remote|203.0.113.252|22'),
      2000
    );
    resetPromise = api('/api/users/853/reset-usage', { method: 'POST' });
    await waitForCondition(
      () => (getDb().prepare("SELECT status FROM users WHERE username='queue_reenable'").get() as any)?.status === 'active',
      2000
    );
    releaseVerify();
    await queuePromise;
    const resetRes = await resetPromise;
    assert.equal(resetRes.status, 200);
    await waitForPendingEnforcement();
    const row = getDb().prepare("SELECT * FROM users WHERE username='queue_reenable'").get() as any;
    assert.equal(row.status, 'active');
    assert.equal(row.enforcement_status, '', 'late queued-lock verification must not create stale history for an active account');
    assert.equal(row.enforcement_reason, '');
    assert.equal(row.enforcement_nodes, '[]');
    assert.equal(nodeA.users.get('queue_reenable')?.locked, false);
  } finally {
    releaseVerify();
    sessionHandlers.delete('remote|203.0.113.252|22');
    await Promise.allSettled([queuePromise, resetPromise].filter(Boolean));
    await waitForPendingEnforcement().catch(() => {});
  }
});

test('Dropbear inconsistent config: lock command success stays unconfirmed and restriction status is visible to admin and client without fabricated success', async () => {
  resetWorld();
  ensurePhysicalNode('203.0.113.260', true);
  addServer(761, 'Dropbear Bad', '203.0.113.260');
  getDb().prepare("UPDATE servers SET enable_dropbear=1, dropbear_port=443, dropbear_compat='unreliable', dropbear_compat_reason='dropbear_worker_runs_as_root' WHERE id=761").run();
  addGroup(861, 'Dropbear Pool', [761]);
  const fixedNow = Date.parse('2026-12-27T20:30:00.000Z');
  addUser({
    id: 861,
    username: 'db_restrict',
    groupId: 861,
    password: 'DbRestrict#2026',
    quotaBytes: 1000,
    usedBytes: 0,
    expiresAt: new Date(fixedNow + 86_400_000).toISOString(),
  });
  seedNodeUser('203.0.113.260', 'db_restrict');
  trafficHandlers.set('remote|203.0.113.260|22', () => ({ boot: 'db-boot', counters: { rx: { db_restrict: 1500 } }, errors: [] }));
  sessionHandlers.set('remote|203.0.113.260|22', () => ({
    ok: true,
    sandbox: false,
    sessions: [],
    incomplete: true,
    reliable: false,
    warnings: ['dropbear_worker_runs_as_root'],
    dropbearCompatibility: {
      status: 'unreliable',
      recommended: false,
      reasonCode: 'dropbear_worker_runs_as_root',
    },
  }));

  await runHousekeepingTick(fixedNow);
  await waitForPendingEnforcement();
  const db = getDb();
  const row = db.prepare("SELECT * FROM users WHERE username='db_restrict'").get() as any;
  assert.equal(row.status, 'quota_exceeded');
  assert.equal(row.enforcement_status, 'command_succeeded_stop_unconfirmed');
  assert.equal(row.enforcement_reason, 'session_mapping_unreliable');
  assert.equal(row.enforcement_confirmed_count, 0);
  assert.equal(row.enforcement_total_nodes, 1);
  assert.notEqual(row.enforcement_status, 'confirmed');

  const adminRes = await api('/api/users');
  const adminUser = (await readJson(adminRes)).find((u: any) => u.username === 'db_restrict');
  assert.equal(adminUser.enforcementStatus, 'command_succeeded_stop_unconfirmed');
  assert.equal(adminUser.enforcementReason, 'session_mapping_unreliable');

  db.prepare("UPDATE users SET password_hash=? WHERE username='db_restrict'")
    .run(await hashPasswordAsync('DbRestrict#2026'));
  const loginRes = await api('/api/auth/login', {
    method: 'POST',
    auth: false,
    json: { username: 'db_restrict', password: 'DbRestrict#2026' },
  });
  assert.equal(loginRes.status, 200);
  const loginBody = await readJson(loginRes);
  const meRes = await api('/api/auth/me', {
    auth: false,
    headers: { Authorization: `Bearer ${loginBody.token}` },
  });
  const meBody = await readJson(meRes);
  assert.equal(meBody.user.status, 'quota_exceeded');
  assert.equal(meBody.user.enforcementStatus, 'command_succeeded_stop_unconfirmed');
  assert.equal(meBody.user.enforcementReason, 'session_mapping_unreliable');

  const subRes = await api(`/api/users/sub/${encodeURIComponent(row.sub_token)}`, { auth: false });
  const subBody = await readJson(subRes);
  assert.equal(subBody.enforcementStatus, 'command_succeeded_stop_unconfirmed');
  assert.equal(subBody.enforcementReason, 'session_mapping_unreliable');
  assert.equal(subBody.tunnelPassword, null, 'inactive account must not expose connection credentials');
  assert.equal(subBody.nodes.length, 0);
});

test('predictive sampling experimental flag: default off, traffic-only extra polls per node, coalescing concurrent steps, repeat/reset/restart', async () => {
  resetWorld();
  resetPredictiveQuotaSamplingState();
  stopPredictiveTrafficSampler();
  const fixedNow = Date.parse('2026-12-27T21:00:00.000Z');
  const prevFlag = process.env.NEXTSHIELD_EXPERIMENTAL_QUOTA_PREDICTIVE_SAMPLING;
  const setFlag = (on: boolean) => {
    if (on) process.env.NEXTSHIELD_EXPERIMENTAL_QUOTA_PREDICTIVE_SAMPLING = 'true';
    else delete process.env.NEXTSHIELD_EXPERIMENTAL_QUOTA_PREDICTIVE_SAMPLING;
    resetConfigCache();
  };
  try {
    addServer(771, 'Predict A', '203.0.113.271');
    addServer(772, 'Predict B', '203.0.113.272');
    addGroup(871, 'Predict Pool', [771, 772]);
    const expiresAt = new Date(fixedNow + 86_400_000).toISOString();
    addUser({ id: 871, username: 'pred_u1', groupId: 871, quotaBytes: 5_368_709, expiresAt });
    addUser({ id: 872, username: 'pred_u2', groupId: 871, quotaBytes: 5_368_709, expiresAt });
    addUser({ id: 873, username: 'pred_unlim', groupId: 871, quotaBytes: 0, expiryMode: 'unlimited', expiryDays: 0, expiresAt: null });
    for (const ip of ['203.0.113.271', '203.0.113.272']) {
      seedNodeUser(ip, 'pred_u1');
      seedNodeUser(ip, 'pred_u2');
      seedNodeUser(ip, 'pred_unlim');
    }

    let bytesA = 0;
    let bytesB = 0;
    let gate: Promise<void> | null = null;
    let gateUsed = false;
    let releaseGate = () => {};
    trafficHandlers.set('remote|203.0.113.271|22', async () => {
      if (gate && !gateUsed) {
        gateUsed = true;
        await gate;
      }
      return { boot: 'pred-boot', counters: { rx: { pred_u1: bytesA, pred_u2: bytesA, pred_unlim: 999_999 } }, errors: [] };
    });
    trafficHandlers.set('remote|203.0.113.272|22', async () => ({
      boot: 'pred-boot',
      counters: { rx: { pred_u1: bytesB, pred_u2: bytesB, pred_unlim: 888_888 } },
      errors: [],
    }));
    const db = getDb();
    const used = (username: string) =>
      Number((db.prepare('SELECT used_bytes FROM users WHERE username = ?').get(username) as any).used_bytes);
    const trafficCalls = (node?: string) =>
      networkCalls.filter(c => c.kind === 'traffic' && (node === undefined || c.nodeKey.includes(node))).length;

    // Default off: predictive step issues no traffic and no other requests.
    setFlag(false);
    await runHousekeepingTick(fixedNow);
    const callsBeforeOff = networkCalls.length;
    await runPredictiveQuotaStep(fixedNow + 12_000);
    assert.equal(networkCalls.length, callsBeforeOff, 'flag off must preserve base behavior with no extra requests');
    assert.equal(trafficCalls(), 2);
    assert.equal(used('pred_u1'), 0);

    // Enable experimentally: near-quota planning before first 20 s grid fires a traffic-only poll.
    setFlag(true);
    resetPredictiveQuotaSamplingState();
    bytesA = 12_000;
    bytesB = 4_000;
    const beforeExtra = networkCalls.length;
    await runPredictiveQuotaStep(fixedNow + 12_000);
    const extraCalls = networkCalls.slice(beforeExtra);
    assert.equal(extraCalls.length, 2, 'two assigned nodes poll once each; two users on each node share the request');
    assert.ok(extraCalls.every(c => c.kind === 'traffic'), 'extra sampling must only call traffic collection');
    assert.equal(extraCalls.filter(c => c.nodeKey.includes('203.0.113.271')).length, 1);
    assert.equal(extraCalls.filter(c => c.nodeKey.includes('203.0.113.272')).length, 1);
    assert.equal(used('pred_u1'), 16_000);
    assert.equal(used('pred_u2'), 16_000);
    assert.equal(used('pred_unlim'), 1_888_887, 'unlimited account traffic is recorded only via normal base sample');

    // Repeat sample with no counter movement: no double-charge.
    await runHousekeepingTick(fixedNow + 20_000);
    assert.equal(used('pred_u1'), 16_000, 'repeated sample with identical counters must not recharge');
    assert.equal(used('pred_unlim'), 1_888_887);

    // Admin usage reset: historical counters are not recharged; only new bytes count.
    db.prepare("UPDATE users SET used_bytes = 0 WHERE username = 'pred_u1'").run();
    bytesA = 18_000;
    await runHousekeepingTick(fixedNow + 40_000);
    assert.equal(used('pred_u1'), 6_000, 'reset usage keeps checkpoints and bills only new bytes');

    // Concurrent predictive steps and multiple accounts on one node stay single-flight/per-node.
    resetPredictiveQuotaSamplingState();
    db.prepare("UPDATE users SET quota_bytes = 5000000, used_bytes = 0 WHERE username IN ('pred_u1','pred_u2')").run();
    bytesA = 500_000;
    bytesB = 500_000;
    await runHousekeepingTick(fixedNow + 60_000); // base sets checkpoints to 500k, observations fresh
    const usedAfterBase = used('pred_u1');
    assert.equal(usedAfterBase, 978_000);
    db.prepare("UPDATE users SET quota_bytes = ? WHERE username IN ('pred_u1','pred_u2')").run(usedAfterBase + 100_000);
    bytesA = 500_100;
    let resolveGate!: () => void;
    gate = new Promise<void>(resolve => { resolveGate = resolve; });
    gateUsed = false;
    releaseGate = () => resolveGate();
    const tConcurrent = fixedNow + 65_000;
    const trafficBeforeConcurrent = trafficCalls('203.0.113.271');
    const p1 = runPredictiveQuotaStep(tConcurrent);
    const p2 = runPredictiveQuotaStep(tConcurrent);
    await new Promise(r => setTimeout(r, 20));
    assert.equal(
      trafficCalls('203.0.113.271') - trafficBeforeConcurrent,
      1,
      'concurrent steps and multiple users on the node coalesce into one traffic request'
    );
    gate = null;
    releaseGate();
    await Promise.all([p1, p2]);
    assert.equal(used('pred_u1'), 978_100);
    assert.equal(used('pred_u2'), 978_100);

    // Restart/epoch reset: in-memory rates/budgets reset; next sample bills only new bytes.
    invalidateTrafficSampleState();
    resetPredictiveQuotaSamplingState();
    bytesA = 500_600;
    bytesB = 500_000;
    await runHousekeepingTick(fixedNow + 80_000);
    assert.equal(used('pred_u1'), 978_600, 'restart does not recharge checkpointed bytes');
    assert.equal(used('pred_u2'), 978_600);

    // Turning the flag off again restores the previous no-extra behavior.
    setFlag(false);
    const callsBeforeFinalOff = networkCalls.length;
    await runPredictiveQuotaStep(fixedNow + 82_000);
    assert.equal(networkCalls.length, callsBeforeFinalOff);
  } finally {
    if (prevFlag === undefined) delete process.env.NEXTSHIELD_EXPERIMENTAL_QUOTA_PREDICTIVE_SAMPLING;
    else process.env.NEXTSHIELD_EXPERIMENTAL_QUOTA_PREDICTIVE_SAMPLING = prevFlag;
    resetConfigCache();
    resetPredictiveQuotaSamplingState();
    stopPredictiveTrafficSampler();
  }
});

test('predictive polls keep a healthy node moving while another is busy and pause on collection error', async () => {
  resetWorld();
  stopPredictiveTrafficSampler();
  invalidateTrafficSampleState();
  const flag = process.env.NEXTSHIELD_EXPERIMENTAL_QUOTA_PREDICTIVE_SAMPLING;
  process.env.NEXTSHIELD_EXPERIMENTAL_QUOTA_PREDICTIVE_SAMPLING = 'true';
  resetConfigCache();
  const now = Date.now();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let slow = 0;
  let healthy = 0;
  let first: Promise<void> | undefined;
  try {
    for (const id of [1, 2]) {
      addServer(900 + id, 'Node ' + id, '203.0.113.' + id);
      ensurePhysicalNode('203.0.113.' + id, true);
    }
    addGroup(903, 'Pair', [901, 902]);
    addUser({ id:904, username:'pred_pair', groupId:903, quotaBytes:10_000, expiryMode:'unlimited' });
    trafficHandlers.set('remote|203.0.113.1|22', async () => {
      slow++;
      await gate;
      return {boot:'A', counters:{rx:{pred_pair:1}}, errors:[]};
    });
    trafficHandlers.set('remote|203.0.113.2|22', async () => {
      healthy++;
      if (healthy === 2) throw Error('temporary test failure');
      return {boot:'B', counters:{rx:{pred_pair:1}}, errors:[]};
    });
    first = runPredictiveQuotaStep(now);
    await new Promise(resolve => setImmediate(resolve));
    const second = runPredictiveQuotaStep(now + 500);
    await new Promise(resolve => setImmediate(resolve));
    const beforeRelease = [slow, healthy];
    release();
    await Promise.all([first, second]);
    assert.deepEqual(beforeRelease, [1, 2]);
    await runPredictiveQuotaStep(now + 1000);
    assert.equal(healthy, 2, 'incomplete probe waits for the base tick');
    await runHousekeepingTick(now + 20_000);
    assert.equal(healthy, 3);
    await runPredictiveQuotaStep(now + 20_500);
    assert.equal(healthy, 4, 'successful base probe re-enables extra samples');
  } finally {
    release();
    await first;
    stopPredictiveTrafficSampler();
    if (flag === undefined) delete process.env.NEXTSHIELD_EXPERIMENTAL_QUOTA_PREDICTIVE_SAMPLING;
    else process.env.NEXTSHIELD_EXPERIMENTAL_QUOTA_PREDICTIVE_SAMPLING = flag;
    resetConfigCache();
  }
});

test('predictive scheduler real timers: healthy node keeps polling while slow node is in flight and never spins on a zero timer', async () => {
  resetWorld();
  stopScheduler();
  resetPredictiveQuotaSamplingState();
  invalidateTrafficSampleState();
  const flag = process.env.NEXTSHIELD_EXPERIMENTAL_QUOTA_PREDICTIVE_SAMPLING;
  process.env.NEXTSHIELD_EXPERIMENTAL_QUOTA_PREDICTIVE_SAMPLING = 'true';
  resetConfigCache();
  const realSetTimeout = global.setTimeout;
  const scheduledDelays: number[] = [];
  const healthyCalls: number[] = [];
  const slowCalls: number[] = [];
  try {
    addServer(950, 'Timer Healthy', '203.0.113.250');
    addServer(952, 'Timer Slow', '203.0.113.252');
    ensurePhysicalNode('203.0.113.250', true);
    ensurePhysicalNode('203.0.113.252', true);
    addGroup(953, 'Timer Pair', [950, 952]);
    addUser({
      id: 954,
      username: 'pred_timer',
      groupId: 953,
      quotaBytes: 10_000,
      usedBytes: 9_990,
      expiryMode: 'unlimited',
    });
    trafficHandlers.set('remote|203.0.113.250|22', async () => {
      healthyCalls.push(Date.now());
      return { boot: 'timer-boot', counters: { rx: { pred_timer: 0 } }, errors: [] };
    });
    trafficHandlers.set('remote|203.0.113.252|22', async () => {
      slowCalls.push(Date.now());
      await new Promise(resolve => realSetTimeout(resolve, 120));
      return { boot: 'timer-boot', counters: { rx: { pred_timer: 0 } }, errors: [] };
    });
    (global as any).setTimeout = (fn: (...args: any[]) => void, delay?: number, ...args: any[]) => {
      scheduledDelays.push(Number.isFinite(Number(delay)) ? Number(delay) : 0);
      return realSetTimeout(fn, delay, ...args);
    };
    const startedAt = Date.now();
    startScheduler();
    await new Promise(resolve => realSetTimeout(resolve, 1150));
    const healthyBeforeBaseTick = healthyCalls.length;
    const slowBeforeBaseTick = slowCalls.length;
    const firstHealthyAtMs = healthyCalls.length ? healthyCalls[0] - startedAt : null;
    const zeroDelayTimersWhileWaiting = scheduledDelays.filter(d => d === 0).length;
    await new Promise(resolve => realSetTimeout(resolve, 750));
    assert.ok(firstHealthyAtMs !== null && firstHealthyAtMs < 700, 'predictive timer must fire before the 1.5 s initial base tick');
    assert.ok(healthyBeforeBaseTick >= 2, 'healthy node must receive repeated extra polls through real timers');
    assert.ok(slowBeforeBaseTick >= 1, 'slow node is polled per node without blocking the healthy node');
    assert.ok(
      zeroDelayTimersWhileWaiting < 30,
      `slow node in flight must not cause a zero-delay timer spin (saw ${zeroDelayTimersWhileWaiting})`
    );
    assert.ok(
      networkCalls.some(c => c.kind === 'sessions'),
      'real scheduler must also reach its normal initial housekeeping tick'
    );
  } finally {
    stopScheduler();
    (global as any).setTimeout = realSetTimeout;
    stopPredictiveTrafficSampler();
    resetPredictiveQuotaSamplingState();
    if (flag === undefined) delete process.env.NEXTSHIELD_EXPERIMENTAL_QUOTA_PREDICTIVE_SAMPLING;
    else process.env.NEXTSHIELD_EXPERIMENTAL_QUOTA_PREDICTIVE_SAMPLING = flag;
    resetConfigCache();
  }
});

test('predictive budget uses dispatch time when planning crosses a millisecond boundary', async t => {
  resetWorld();
  stopPredictiveTrafficSampler();
  invalidateTrafficSampleState();
  const flag = process.env.NEXTSHIELD_EXPERIMENTAL_QUOTA_PREDICTIVE_SAMPLING;
  process.env.NEXTSHIELD_EXPERIMENTAL_QUOTA_PREDICTIVE_SAMPLING = 'true';
  resetConfigCache();
  const start = Date.now();
  let clock = start;
  const sent: number[] = [];
  try {
    addServer(901, 'Budget', '203.0.113.1');
    ensurePhysicalNode('203.0.113.1', true);
    addGroup(903, 'Solo', [901]);
    addUser({id:904, username:'pred_window', groupId:903, quotaBytes:1000, expiryMode:'unlimited'});
    t.mock.method(Date, 'now', () => clock);
    trafficHandlers.set('remote|203.0.113.1|22', () => {
      if (!sent.length) clock++;
      sent.push(clock);
      return {boot:'A', counters:{rx:{pred_window:0}}, errors:[]};
    });
    for (let i = 0; i < 8; i++) {
      clock = start + i * 500;
      await runPredictiveQuotaStep();
    }
    assert.equal(sent.length, 8);
    clock = start + 20_000;
    await runPredictiveQuotaStep();
    assert.equal(sent.length, 8, 'the first request is still inside the rolling window');
    clock++;
    await runPredictiveQuotaStep();
    assert.equal(sent.length, 9);
    assert.equal(sent[8] - sent[0], 20_000);
  } finally {
    stopPredictiveTrafficSampler();
    if (flag === undefined) delete process.env.NEXTSHIELD_EXPERIMENTAL_QUOTA_PREDICTIVE_SAMPLING;
    else process.env.NEXTSHIELD_EXPERIMENTAL_QUOTA_PREDICTIVE_SAMPLING = flag;
    resetConfigCache();
  }
});

test('Dropbear unknown compatibility is not treated as confirmed; limited accounts hide it until reliable; new node defaults are off', async () => {
  resetWorld();
  ensurePhysicalNode('203.0.113.110', true);
  addServer(510, 'Dropbear Unknown', '203.0.113.110');
  getDb()
    .prepare("UPDATE servers SET enable_dropbear = 1, dropbear_port = 443, dropbear_compat = '', dropbear_compat_reason = '' WHERE id = 510")
    .run();
  addGroup(610, 'Unknown Dropbear Pool', [510]);
  const future = new Date(Date.now() + 10 * 86_400_000).toISOString();
  addUser({
    id: 710,
    username: 'db_limited',
    groupId: 610,
    password: 'Limited#2026',
    quotaBytes: 1000,
    expiresAt: future,
    maxConnections: 2,
  });
  addUser({
    id: 711,
    username: 'db_unlimited',
    groupId: 610,
    password: 'Unlimited#2026',
    quotaBytes: 0,
    expiryMode: 'unlimited',
    expiryDays: 0,
    expiresAt: null,
    maxConnections: 0,
  });

  const limited = getDb().prepare('SELECT sub_token FROM users WHERE username = ?').get('db_limited') as any;
  const unlimited = getDb().prepare('SELECT sub_token FROM users WHERE username = ?').get('db_unlimited') as any;

  const subLimitedRes = await api(`/api/users/sub/${encodeURIComponent(limited.sub_token)}`, { auth: false });
  assert.equal(subLimitedRes.status, 200);
  const subLimited = await readJson(subLimitedRes);
  assert.equal(subLimited.nodes[0].dropbearPort, null, 'unknown compatibility must not be offered for limited accounts');
  assert.equal(subLimited.nodes[0].dropbearUnreliable, true);
  assert.equal(subLimited.nodes[0].dropbearCompat, 'unknown');

  const subUnlimitedRes = await api(`/api/users/sub/${encodeURIComponent(unlimited.sub_token)}`, { auth: false });
  const subUnlimited = await readJson(subUnlimitedRes);
  assert.equal(subUnlimited.nodes[0].dropbearPort, 443, 'fully unlimited accounts preserve prior unknown-status behavior');
  assert.equal(subUnlimited.nodes[0].dropbearUnreliable, false);
  assert.equal(subUnlimited.nodes[0].dropbearCompat, 'unknown');

  getDb().prepare("UPDATE users SET password_hash=? WHERE username='db_limited'").run(await hashPasswordAsync('Limited#2026'));
  const loginRes = await api('/api/auth/login', {
    method: 'POST',
    auth: false,
    json: { username: 'db_limited', password: 'Limited#2026' },
  });
  assert.equal(loginRes.status, 200);
  const loginBody = await readJson(loginRes);
  const meRes = await api('/api/auth/me', {
    auth: false,
    headers: { Authorization: `Bearer ${loginBody.token}` },
  });
  const meBody = await readJson(meRes);
  const meNode = meBody.servers.find((s: any) => s.id === 510);
  assert.equal(meNode.dropbearPort, null);
  assert.equal(meNode.dropbearUnreliable, true);
  assert.equal(meNode.dropbearCompat, 'unknown');

  // Once compatibility is confirmed reliable, limited accounts may see Dropbear.
  getDb().prepare("UPDATE servers SET dropbear_compat = 'reliable' WHERE id = 510").run();
  const reliableSub = await readJson(await api(`/api/users/sub/${encodeURIComponent(limited.sub_token)}`, { auth: false }));
  assert.equal(reliableSub.nodes[0].dropbearPort, 443);
  assert.equal(reliableSub.nodes[0].dropbearUnreliable, false);
  assert.equal(reliableSub.nodes[0].dropbearCompat, 'reliable');

  // New-node API defaults: no requested Dropbear means off.
  addServer(511, 'Default Off Node', '203.0.113.111');
  addGroup(611, 'Default Off Pool', [511]);
  getDb().prepare("UPDATE servers SET enable_dropbear = 0 WHERE id = 511").run();
  const createServerRes = await api('/api/servers', {
    method: 'POST',
    json: { mode: 'remote', ip: '203.0.113.112', authType: 'managed_key', name: 'New Default Off Node' },
  });
  assert.equal(createServerRes.status, 201);
  const createServerBody = await readJson(createServerRes);
  assert.equal(createServerBody.server.enableDropbear, false, 'POST /api/servers must default Dropbear off');

  const tokenRes = await api('/api/servers/enroll/token', {
    method: 'POST',
    json: { name: 'Enroll Default Off', groupId: 611 },
  });
  assert.equal(tokenRes.status, 201);
  const tokenBody = await readJson(tokenRes);
  const scriptRes = await api(`/api/servers/enroll/script/${encodeURIComponent(tokenBody.token)}`, { auth: false });
  const scriptText = await scriptRes.text();
  assert.ok(scriptText.includes('--enable-dropbear 0'), 'enrollment script must default Dropbear off');
  const enrollmentRow = getDb()
    .prepare('SELECT enable_dropbear FROM node_enrollments ORDER BY rowid DESC LIMIT 1')
    .get() as any;
  assert.equal(enrollmentRow.enable_dropbear, 0);
});
