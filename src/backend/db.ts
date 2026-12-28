import { DatabaseSync } from 'node:sqlite';
import path from 'path';
import fs from 'fs';
import { getConfig } from './config';
import {
  CONTROL_PLANE_KEY_COMMENT,
  encryptSecret,
  generateEd25519SshKeyPair,
  tryDecryptSecret,
} from './crypto';

export const DEFAULT_BRANDING = {
  panelName: 'NextShield SSH',
  panelSubtitle: 'Ubuntu SSH Tunnel & Node Control Plane',
  panelNameFa: 'نکست‌شیلد SSH',
  panelSubtitleFa: 'پنل مدیریت متمرکز سرورها و تونل‌های SSH',
  primaryColor: '#10b981',
  defaultLanguage: 'fa' as 'en' | 'fa',
};

let dbInstance: DatabaseSync | null = null;

/** Close and reset the cached SQLite connection (used in tests and clean shutdown). */
export function closeDb(): void {
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      // ignore close errors
    }
    dbInstance = null;
  }
  transactionDepth = 0;
  logInsertCount = 0;
}

function tableHasColumn(db: DatabaseSync, table: string, column: string): boolean {
  try {
    const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    return rows.some(r => r.name === column);
  } catch {
    return false;
  }
}

function getTableCount(db: DatabaseSync, table: string): number {
  const row = db.prepare(`SELECT COUNT(*) as count FROM ${table}`).get() as { count: number };
  return row?.count ?? 0;
}

export function getDb(): DatabaseSync {
  if (dbInstance) return dbInstance;

  const dbDir = getConfig().dataDir;
  if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
  }

  const dbPath = path.join(dbDir, 'database.sqlite');
  dbInstance = new DatabaseSync(dbPath);
  dbInstance.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

  // Detect legacy prototype schema and migrate cleanly
  const hasOldUsers = tableHasColumn(dbInstance, 'users', 'password') && !tableHasColumn(dbInstance, 'users', 'password_hash');
  if (hasOldUsers) {
    dbInstance.exec('DROP TABLE IF EXISTS users; DROP TABLE IF EXISTS servers; DROP TABLE IF EXISTS groups;');
  }

  dbInstance.exec(`
    CREATE TABLE IF NOT EXISTS admins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS auth_sessions (
      token TEXT PRIMARY KEY,
      role TEXT NOT NULL,
      subject_id INTEGER NOT NULL,
      username TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS servers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      ip TEXT NOT NULL,
      location TEXT DEFAULT 'Primary',
      mode TEXT NOT NULL DEFAULT 'local',
      ssh_port INTEGER NOT NULL DEFAULT 22,
      dropbear_port INTEGER NOT NULL DEFAULT 443,
      ws_port INTEGER NOT NULL DEFAULT 80,
      stunnel_port INTEGER NOT NULL DEFAULT 444,
      udpgw_port INTEGER NOT NULL DEFAULT 7300,
      enable_dropbear INTEGER NOT NULL DEFAULT 0,
      enable_ws INTEGER NOT NULL DEFAULT 1,
      enable_stunnel INTEGER NOT NULL DEFAULT 1,
      enable_udpgw INTEGER NOT NULL DEFAULT 1,
      ssh_username TEXT NOT NULL DEFAULT 'root',
      auth_type TEXT NOT NULL DEFAULT 'local',
      encrypted_secret TEXT DEFAULT '',
      custom_config TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'online',
      cpu_usage REAL NOT NULL DEFAULT 0,
      ram_usage REAL NOT NULL DEFAULT 0,
      disk_usage REAL NOT NULL DEFAULT 0,
      uptime TEXT DEFAULT '',
      network_in REAL NOT NULL DEFAULT 0,
      network_out REAL NOT NULL DEFAULT 0,
      stats_history TEXT NOT NULL DEFAULT '[]',
      services_status TEXT NOT NULL DEFAULT '{}',
      last_checked_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS groups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      server_ids TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      encrypted_tunnel_password TEXT NOT NULL,
      group_id INTEGER,
      quota_bytes INTEGER NOT NULL DEFAULT 0,
      used_bytes INTEGER NOT NULL DEFAULT 0,
      expiry_mode TEXT NOT NULL DEFAULT 'fixed',
      expiry_days INTEGER NOT NULL DEFAULT 30,
      expires_at TEXT,
      first_connected_at TEXT,
      max_connections INTEGER NOT NULL DEFAULT 2,
      enable_udpgw INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'active',
      note TEXT DEFAULT '',
      sub_token TEXT UNIQUE NOT NULL,
      sub_enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      group_id INTEGER,
      quota_bytes INTEGER NOT NULL DEFAULT 0,
      expiry_mode TEXT NOT NULL DEFAULT 'fixed',
      expiry_days INTEGER NOT NULL DEFAULT 30,
      max_connections INTEGER NOT NULL DEFAULT 2,
      enable_udpgw INTEGER NOT NULL DEFAULT 1,
      price REAL NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'IRT',
      is_public INTEGER NOT NULL DEFAULT 1,
      is_active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS usage_checkpoints (
      server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      source TEXT NOT NULL,
      boot TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      PRIMARY KEY (server_id, user_id, source)
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id INTEGER,
      username TEXT NOT NULL,
      server_id INTEGER NOT NULL,
      client_ip TEXT NOT NULL,
      pid INTEGER NOT NULL,
      protocol TEXT NOT NULL DEFAULT 'openssh',
      started_at TEXT NOT NULL,
      bytes_used INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT NOT NULL,
      level TEXT NOT NULL DEFAULT 'info',
      source TEXT NOT NULL DEFAULT 'system',
      message TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS announcements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'info',
      group_id TEXT NOT NULL DEFAULT 'all',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS banned_ips (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      server_id INTEGER NOT NULL,
      ip TEXT NOT NULL,
      reason TEXT DEFAULT 'SSH brute-force protection',
      banned_at TEXT NOT NULL,
      UNIQUE(server_id, ip),
      FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS node_enrollments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token_hash TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      location TEXT NOT NULL DEFAULT 'Global',
      group_id INTEGER,
      ssh_port INTEGER NOT NULL DEFAULT 22,
      dropbear_port INTEGER NOT NULL DEFAULT 443,
      ws_port INTEGER NOT NULL DEFAULT 80,
      stunnel_port INTEGER NOT NULL DEFAULT 444,
      udpgw_port INTEGER NOT NULL DEFAULT 7300,
      enable_dropbear INTEGER NOT NULL DEFAULT 0,
      enable_ws INTEGER NOT NULL DEFAULT 1,
      enable_stunnel INTEGER NOT NULL DEFAULT 1,
      enable_udpgw INTEGER NOT NULL DEFAULT 1,
      panel_url TEXT NOT NULL DEFAULT '',
      expires_at TEXT NOT NULL,
      used_at TEXT,
      enrolled_server_id INTEGER,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS node_sync_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      server_id INTEGER NOT NULL,
      action TEXT NOT NULL,
      user_id INTEGER,
      username TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT NOT NULL DEFAULT '',
      next_retry_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(server_id, username)
    );
  `);

  // Keep pending sync work durable even if a node row is deleted or restored with a
  // different numeric ID. Older schemas declared ON DELETE CASCADE on this table.
  const syncQueueFks = dbInstance.prepare('PRAGMA foreign_key_list(node_sync_queue)').all() as Array<{
    table?: string;
  }>;
  if (syncQueueFks.some(fk => fk.table === 'servers')) {
    try {
      dbInstance.exec(`
        BEGIN IMMEDIATE;
        CREATE TABLE node_sync_queue_v2 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          server_id INTEGER NOT NULL,
          action TEXT NOT NULL,
          user_id INTEGER,
          username TEXT NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0,
          last_error TEXT NOT NULL DEFAULT '',
          next_retry_at TEXT NOT NULL,
          created_at TEXT NOT NULL,
          UNIQUE(server_id, username)
        );
        INSERT INTO node_sync_queue_v2 (id, server_id, action, user_id, username, attempts, last_error, next_retry_at, created_at)
          SELECT id, server_id, action, user_id, username, attempts, last_error, next_retry_at, created_at FROM node_sync_queue;
        DROP TABLE node_sync_queue;
        ALTER TABLE node_sync_queue_v2 RENAME TO node_sync_queue;
        COMMIT;
      `);
    } catch (err) {
      try {
        dbInstance.exec('ROLLBACK;');
      } catch {
        // ignore rollback failure
      }
      throw err;
    }
  }

  // Safe idempotent column migrations for multi-node health, latency, host key pinning & live enrollment status
  const serverColumnMigrations: Array<[string, string]> = [
    ['host_fingerprint', "TEXT NOT NULL DEFAULT ''"],
    ['consecutive_failures', 'INTEGER NOT NULL DEFAULT 0'],
    ['last_error', "TEXT NOT NULL DEFAULT ''"],
    ['latency_ms', 'INTEGER NOT NULL DEFAULT 0'],
    ['os_info', "TEXT NOT NULL DEFAULT ''"],
    ['cooldown_until', 'TEXT'],
    ['traffic_checked_at', 'TEXT'],
    ['sessions_checked_at', 'TEXT'],
    ['sessions_status', "TEXT NOT NULL DEFAULT ''"],
    ['sessions_reason', "TEXT NOT NULL DEFAULT ''"],
    ['traffic_status', "TEXT NOT NULL DEFAULT ''"],
    ['traffic_reason', "TEXT NOT NULL DEFAULT ''"],
    ['dropbear_compat', "TEXT NOT NULL DEFAULT ''"],
    ['dropbear_compat_reason', "TEXT NOT NULL DEFAULT ''"],
    ['capabilities_checked_at', 'TEXT'],
  ];
  for (const [col, def] of serverColumnMigrations) {
    if (!tableHasColumn(dbInstance, 'servers', col)) {
      dbInstance.exec(`ALTER TABLE servers ADD COLUMN ${col} ${def}`);
    }
  }

  const enrollmentColumnMigrations: Array<[string, string]> = [
    ['enrolled_server_id', 'INTEGER'],
    ['enable_dropbear', 'INTEGER NOT NULL DEFAULT 0'],
    ['enable_ws', 'INTEGER NOT NULL DEFAULT 1'],
    ['enable_stunnel', 'INTEGER NOT NULL DEFAULT 1'],
    ['enable_udpgw', 'INTEGER NOT NULL DEFAULT 1'],
    ['panel_url', "TEXT NOT NULL DEFAULT ''"],
  ];
  for (const [col, def] of enrollmentColumnMigrations) {
    if (!tableHasColumn(dbInstance, 'node_enrollments', col)) {
      dbInstance.exec(`ALTER TABLE node_enrollments ADD COLUMN ${col} ${def}`);
    }
  }

  const userColumnMigrations: Array<[string, string]> = [
    ['sub_enabled', 'INTEGER NOT NULL DEFAULT 1'],
    ['enforcement_nodes', "TEXT NOT NULL DEFAULT '[]'"],
    ['enforcement_status', "TEXT NOT NULL DEFAULT ''"],
    ['enforcement_reason', "TEXT NOT NULL DEFAULT ''"],
    ['enforcement_checked_at', 'TEXT'],
    ['enforcement_confirmed_count', 'INTEGER NOT NULL DEFAULT 0'],
    ['enforcement_total_nodes', 'INTEGER NOT NULL DEFAULT 0'],
  ];
  for (const [col, def] of userColumnMigrations) {
    if (!tableHasColumn(dbInstance, 'users', col)) {
      dbInstance.exec(`ALTER TABLE users ADD COLUMN ${col} ${def}`);
    }
  }

  // High-throughput production indexes
  dbInstance.exec(`
    CREATE TRIGGER IF NOT EXISTS reset_user_enforcement
    AFTER UPDATE OF status, group_id ON users
    WHEN NEW.status IS NOT OLD.status OR NEW.group_id IS NOT OLD.group_id
    BEGIN
      UPDATE users SET enforcement_nodes='[]', enforcement_status='', enforcement_reason='',
        enforcement_checked_at=NULL, enforcement_confirmed_count=0, enforcement_total_nodes=0
      WHERE id=NEW.id;
    END;
    CREATE TRIGGER IF NOT EXISTS reset_group_enforcement
    AFTER UPDATE OF server_ids ON groups WHEN NEW.server_ids IS NOT OLD.server_ids
    BEGIN
      UPDATE users SET enforcement_nodes='[]', enforcement_status='', enforcement_reason='',
        enforcement_checked_at=NULL, enforcement_confirmed_count=0, enforcement_total_nodes=0
      WHERE group_id=NEW.id;
    END;
    CREATE INDEX IF NOT EXISTS idx_users_group_id ON users(group_id);
    CREATE INDEX IF NOT EXISTS idx_users_status ON users(status);
    CREATE INDEX IF NOT EXISTS idx_users_expires_at ON users(expires_at);
    CREATE INDEX IF NOT EXISTS idx_plans_sort ON plans(sort_order, id);
    CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_server_id ON sessions(server_id);
    CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_auth_sessions_subject ON auth_sessions(role, subject_id);
    CREATE INDEX IF NOT EXISTS idx_sync_queue_retry ON node_sync_queue(next_retry_at);
    CREATE INDEX IF NOT EXISTS idx_enrollments_expires ON node_enrollments(expires_at);
  `);

  // Seed default panel settings cleanly if absent
  const defaultSettings: Record<string, string> = {
    panelName: DEFAULT_BRANDING.panelName,
    panelSubtitle: DEFAULT_BRANDING.panelSubtitle,
    panelNameFa: DEFAULT_BRANDING.panelNameFa,
    panelSubtitleFa: DEFAULT_BRANDING.panelSubtitleFa,
    primaryColor: DEFAULT_BRANDING.primaryColor,
    defaultLanguage: DEFAULT_BRANDING.defaultLanguage,
    securityAntiBruteforce: 'true',
    securityDisableRootPassword: 'false',
    securityEnforceNoLoginShell: 'true',
    defaultMaxConnections: '2',
    sshBanner: 'Authorized SSH tunnel connections only.',
    renewalUrl: '',
  };

  const upsertSetting = dbInstance.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(defaultSettings)) {
    upsertSetting.run(k, v);
  }
  // Upgrade untouched legacy Persian default brand name cleanly
  dbInstance
    .prepare("UPDATE settings SET value = ? WHERE key = 'panelNameFa' AND value = 'نکسوس کانکت'")
    .run(DEFAULT_BRANDING.panelNameFa);

  // Seed clean primary local Ubuntu node & default pool on fresh DB (zero personal data or hardcoded passwords)
  if (getTableCount(dbInstance, 'servers') === 0) {
    const now = new Date().toISOString();
    const defaultServices = JSON.stringify({
      openssh: 'active',
      dropbear: 'inactive',
      udpgw: 'active',
      ws: 'active',
      stunnel: 'active',
      fail2ban: 'active',
    });
    const insertSrv = dbInstance.prepare(`
      INSERT INTO servers (
        name, ip, location, mode, ssh_port, dropbear_port, ws_port, stunnel_port, udpgw_port,
        enable_dropbear, enable_ws, enable_stunnel, enable_udpgw,
        ssh_username, auth_type, encrypted_secret, status, services_status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const publicIp = (process.env.NEXUS_PUBLIC_IP || '').trim() || '127.0.0.1';
    const sshPort = Number(process.env.NEXUS_SSH_PORT) || 22;
    const dropbearPort = Number(process.env.NEXUS_DROPBEAR_PORT) || 443;
    const wsPort = Number(process.env.NEXUS_WS_PORT) || 80;
    const stunnelPort = Number(process.env.NEXUS_STUNNEL_PORT) || 444;
    const udpgwPort = Number(process.env.NEXUS_UDPGW_PORT) || 7300;

    const srvResult = insertSrv.run(
      'Primary Ubuntu Host',
      publicIp,
      'Local Host',
      'local',
      sshPort,
      dropbearPort,
      wsPort,
      stunnelPort,
      udpgwPort,
      0,
      1,
      1,
      1,
      'root',
      'local',
      '',
      'online',
      defaultServices,
      now
    );

    if (getTableCount(dbInstance, 'groups') === 0) {
      dbInstance.prepare(
        'INSERT INTO groups (name, description, server_ids, created_at) VALUES (?, ?, ?, ?)'
      ).run('Default Node Pool', 'Primary local Ubuntu server group', JSON.stringify([Number(srvResult.lastInsertRowid)]), now);
    }

    dbInstance.prepare(
      'INSERT INTO logs (timestamp, level, source, message) VALUES (?, ?, ?, ?)'
    ).run(now, 'info', 'system', 'NextShield SSH database initialized with Primary Ubuntu Host.');
  }

  // Seed starter subscription plans once on fresh/upgraded DB when none exist yet
  if (getTableCount(dbInstance, 'plans') === 0) {
    const now = new Date().toISOString();
    const firstGrp = dbInstance.prepare('SELECT id FROM groups ORDER BY id ASC LIMIT 1').get() as
      | { id: number }
      | undefined;
    const defaultGroupId = firstGrp?.id ?? null;
    const gb = 1024 * 1024 * 1024;
    const insPlan = dbInstance.prepare(`
      INSERT INTO plans (
        name, description, group_id, quota_bytes, expiry_mode, expiry_days,
        max_connections, enable_udpgw, price, currency, is_public, is_active, sort_order, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insPlan.run('تست ۲۴ ساعته · ۲ گیگ', 'حساب آزمایشی با شروع از اولین اتصال', defaultGroupId, 2 * gb, 'first_connect', 1, 1, 1, 0, 'IRT', 0, 1, 10, now);
    insPlan.run('بسته ۱ ماهه · ۵۰ گیگ', 'مناسب استفاده روزمره (۲ دستگاه همزمان)', defaultGroupId, 50 * gb, 'fixed', 30, 2, 1, 0, 'IRT', 1, 1, 20, now);
    insPlan.run('بسته ۳ ماهه · ۱۵۰ گیگ', 'به‌صرفه برای استفاده بلندمدت (۳ دستگاه)', defaultGroupId, 150 * gb, 'fixed', 90, 3, 1, 0, 'IRT', 1, 1, 30, now);
    insPlan.run('VIP · کاملاً نامحدود', 'حجم نامحدود، بدون تاریخ انقضا و دستگاه نامحدود', defaultGroupId, 0, 'unlimited', 0, 0, 1, 0, 'IRT', 1, 1, 40, now);
  }

  return dbInstance;
}

let transactionDepth = 0;

/**
 * Execute a synchronous database operation inside an immediate transaction,
 * using SQLite savepoints for nested calls.
 */
export function runInTransaction<T>(fn: () => T): T {
  const db = getDb();
  const isOutermost = transactionDepth === 0;
  const savepointName = `tx_sp_${transactionDepth}`;

  if (isOutermost) {
    db.exec('BEGIN IMMEDIATE');
  } else {
    db.exec(`SAVEPOINT ${savepointName}`);
  }
  transactionDepth += 1;

  try {
    const result = fn();
    if (isOutermost) {
      db.exec('COMMIT');
    } else {
      db.exec(`RELEASE SAVEPOINT ${savepointName}`);
    }
    return result;
  } catch (err) {
    try {
      if (isOutermost) {
        db.exec('ROLLBACK');
      } else {
        db.exec(`ROLLBACK TO SAVEPOINT ${savepointName}`);
        db.exec(`RELEASE SAVEPOINT ${savepointName}`);
      }
    } catch {
      // Ignore rollback errors if connection is already closed or rolled back
    }
    throw err;
  } finally {
    transactionDepth -= 1;
  }
}

let logInsertCount = 0;

export function addSystemLog(level: 'info' | 'warn' | 'error', source: string, message: string): void {
  try {
    const db = getDb();
    db.prepare('INSERT INTO logs (timestamp, level, source, message) VALUES (?, ?, ?, ?)').run(
      new Date().toISOString(),
      level,
      source,
      message
    );
    logInsertCount += 1;
    if (logInsertCount >= 50) {
      logInsertCount = 0;
      // Keep log table bounded to last 500 entries
      db.exec('DELETE FROM logs WHERE id NOT IN (SELECT id FROM logs ORDER BY id DESC LIMIT 500)');
    }
  } catch (err) {
    console.error('[Log Error]', err);
  }
}

export function getAllSettings(): Record<string, string> {
  const db = getDb();
  const rows = db.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>;
  const map: Record<string, string> = {};
  for (const r of rows) map[r.key] = r.value;
  return map;
}

export function getPublicBranding(raw?: Record<string, string>) {
  const settings = raw ?? getAllSettings();
  const rawFa = settings.panelNameFa;
  return {
    panelName: settings.panelName || DEFAULT_BRANDING.panelName,
    panelSubtitle: settings.panelSubtitle || DEFAULT_BRANDING.panelSubtitle,
    panelNameFa: !rawFa || rawFa === 'نکسوس کانکت' ? DEFAULT_BRANDING.panelNameFa : rawFa,
    panelSubtitleFa: settings.panelSubtitleFa || DEFAULT_BRANDING.panelSubtitleFa,
    primaryColor: settings.primaryColor || DEFAULT_BRANDING.primaryColor,
    defaultLanguage: (settings.defaultLanguage === 'en' ? 'en' : 'fa') as 'en' | 'fa',
  };
}

/**
 * Shared validator for optional node group IDs across user and server endpoints.
 */
export function resolveValidGroupId(
  rawGroupId: unknown
): { ok: true; groupId: number | null } | { ok: false } {
  if (rawGroupId === undefined || rawGroupId === null || rawGroupId === '') {
    return { ok: true, groupId: null };
  }
  const num = Number(rawGroupId);
  if (!Number.isInteger(num) || num <= 0) {
    return { ok: false };
  }
  const exists = getDb().prepare('SELECT id FROM groups WHERE id = ?').get(num);
  if (!exists) {
    return { ok: false };
  }
  return { ok: true, groupId: num };
}

export function getOrCreateControlPlaneKey(): {
  publicKey: string;
  privateKey: string;
  fingerprint: string;
} {
  const db = getDb();
  const rows = db
    .prepare(
      "SELECT key, value FROM settings WHERE key IN ('controlPlanePublicKey', 'controlPlanePrivateKeyEnc', 'controlPlaneKeyFingerprint')"
    )
    .all() as Array<{ key: string; value: string }>;
  const map = new Map(rows.map(r => [r.key, r.value]));

  const existingPub = map.get('controlPlanePublicKey');
  const existingPrivEnc = map.get('controlPlanePrivateKeyEnc');
  const existingFp = map.get('controlPlaneKeyFingerprint');

  if (existingPrivEnc) {
    const res = tryDecryptSecret(existingPrivEnc);
    if (!res.ok || !res.value) {
      throw new Error(
        'Cannot decrypt control-plane private key: VAULT_SECRET does not match the database\'s encrypted control-plane key.'
      );
    }
    if (existingPub && existingFp) {
      return { publicKey: existingPub, privateKey: res.value, fingerprint: existingFp };
    }
  }

  return rotateControlPlaneKey();
}

export function saveControlPlaneKey(generated: {
  publicKeyOpenSsh: string;
  privateKeyPem: string;
  fingerprint: string;
}): {
  publicKey: string;
  privateKey: string;
  fingerprint: string;
} {
  const db = getDb();
  const upsert = db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  );
  upsert.run('controlPlanePublicKey', generated.publicKeyOpenSsh);
  upsert.run('controlPlanePrivateKeyEnc', encryptSecret(generated.privateKeyPem));
  upsert.run('controlPlaneKeyFingerprint', generated.fingerprint);

  addSystemLog('info', 'security', `Control-plane Ed25519 key ready (${generated.fingerprint}).`);
  return {
    publicKey: generated.publicKeyOpenSsh,
    privateKey: generated.privateKeyPem,
    fingerprint: generated.fingerprint,
  };
}

export function rotateControlPlaneKey(): {
  publicKey: string;
  privateKey: string;
  fingerprint: string;
} {
  const generated = generateEd25519SshKeyPair(CONTROL_PLANE_KEY_COMMENT);
  return saveControlPlaneKey(generated);
}
