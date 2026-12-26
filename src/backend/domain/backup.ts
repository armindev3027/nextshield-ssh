import {
  isDisallowedRemoteHost,
  isValidFingerprint,
  isValidHost,
  isValidIsoDate,
  isValidLinuxUsername,
  isValidPort,
  parsePlanCurrency,
  parsePlanPrice,
  PlanCurrencyCode,
  sanitizeSafeContactUrl,
  sanitizeText,
} from '../validators';

/**
 * Internal cryptographic settings that must never be exported in backups or
 * overwritten through restore payloads.
 */
export const INTERNAL_SETTING_KEYS = new Set<string>([
  'controlPlanePublicKey',
  'controlPlanePrivateKeyEnc',
  'controlPlaneKeyFingerprint',
]);

const RESTORABLE_SETTING_VALIDATORS: Record<string, (val: string) => string | null> = {
  panelName: v => sanitizeText(v, 60) || 'NextShield SSH',
  panelSubtitle: v => sanitizeText(v, 120),
  panelNameFa: v => {
    const clean = sanitizeText(v, 60);
    return !clean || clean === 'نکسوس کانکت' ? 'نکست‌شیلد SSH' : clean;
  },
  panelSubtitleFa: v => sanitizeText(v, 120),
  primaryColor: v => (/^#[0-9a-fA-F]{6}$/.test(v.trim()) ? v.trim() : null),
  defaultLanguage: v => (v === 'en' || v === 'fa' ? v : null),
  securityAntiBruteforce: v => (v === 'true' || v === 'false' ? v : null),
  securityDisableRootPassword: v => (v === 'true' || v === 'false' ? v : null),
  securityEnforceNoLoginShell: v => (v === 'true' || v === 'false' ? v : null),
  defaultMaxConnections: v => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 50) return null;
    return String(n);
  },
  sshBanner: v => sanitizeText(v, 240),
  renewalUrl: v => {
    const trimmed = String(v || '').trim();
    if (!trimmed) return '';
    const clean = sanitizeSafeContactUrl(trimmed);
    return clean || null;
  },
};

export const RESTORABLE_SETTING_KEYS = new Set<string>(Object.keys(RESTORABLE_SETTING_VALIDATORS));

const VALID_AUTH_TYPES = new Set(['local', 'managed_key', 'key', 'password']);
const VALID_SERVER_STATUSES = new Set(['online', 'offline']);
const VALID_USER_STATUSES = new Set(['active', 'disabled', 'expired', 'quota_exceeded']);
const VALID_ANNOUNCEMENT_TYPES = new Set(['info', 'warning', 'danger']);
const VALID_SERVICE_STATES = new Set(['active', 'inactive', 'not-installed']);

export interface NormalizedBackupServer {
  id: number;
  name: string;
  ip: string;
  location: string;
  mode: 'local' | 'remote';
  ssh_port: number;
  dropbear_port: number;
  ws_port: number;
  stunnel_port: number;
  udpgw_port: number;
  enable_dropbear: number;
  enable_ws: number;
  enable_stunnel: number;
  enable_udpgw: number;
  ssh_username: string;
  auth_type: 'local' | 'managed_key' | 'key' | 'password';
  encrypted_secret: string;
  host_fingerprint: string;
  os_info: string;
  latency_ms: number;
  custom_config: string;
  status: 'online' | 'offline';
  services_status: string;
  stats_history: string;
  created_at: string;
}

export interface NormalizedBackupGroup {
  id: number;
  name: string;
  description: string;
  server_ids: string;
  created_at: string;
}

export interface NormalizedBackupUser {
  id: number;
  username: string;
  name: string;
  password_hash: string;
  encrypted_tunnel_password: string;
  group_id: number | null;
  quota_bytes: number;
  used_bytes: number;
  expiry_mode: 'fixed' | 'first_connect' | 'unlimited';
  expiry_days: number;
  expires_at: string | null;
  first_connected_at: string | null;
  max_connections: number;
  enable_udpgw: number;
  status: 'active' | 'disabled' | 'expired' | 'quota_exceeded';
  note: string;
  sub_token: string;
  sub_enabled: number;
  created_at: string;
}

export interface NormalizedBackupPlan {
  id: number;
  name: string;
  description: string;
  group_id: number | null;
  quota_bytes: number;
  expiry_mode: 'fixed' | 'first_connect' | 'unlimited';
  expiry_days: number;
  max_connections: number;
  enable_udpgw: number;
  price: number;
  currency: PlanCurrencyCode;
  is_public: number;
  is_active: number;
  sort_order: number;
  created_at: string;
}

export interface NormalizedBackupAnnouncement {
  title: string;
  message: string;
  type: 'info' | 'warning' | 'danger';
  group_id: string;
  created_at: string;
}

export interface NormalizedBackupPayload {
  servers: NormalizedBackupServer[];
  groups: NormalizedBackupGroup[];
  users: NormalizedBackupUser[];
  plans: NormalizedBackupPlan[];
  announcements: NormalizedBackupAnnouncement[];
  settings: Array<{ key: string; value: string }>;
}

function parseStrictPositiveInt(raw: unknown): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function parseStrictNonNegativeInt(raw: unknown, fallback = 0): number | null {
  if (raw === undefined || raw === null) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.floor(n);
}

function parseStrictServicesStatus(raw: unknown): { ok: true; serialized: string } | { ok: false } {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, serialized: '{}' };
  }
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { ok: false };
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false };
  }
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    const key = sanitizeText(k, 32);
    if (!key) continue;
    if (typeof v !== 'string' || !VALID_SERVICE_STATES.has(v)) {
      return { ok: false };
    }
    clean[key] = v;
  }
  return { ok: true, serialized: JSON.stringify(clean) };
}

function parseStrictStatsHistory(raw: unknown): { ok: true; serialized: string } | { ok: false } {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, serialized: '[]' };
  }
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { ok: false };
    }
  }
  if (!Array.isArray(parsed)) {
    return { ok: false };
  }
  const cleanPoints: Array<{ time: string; cpu: number; ram: number; networkIn: number; networkOut: number }> = [];
  for (const item of parsed.slice(-24)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false };
    }
    const p = item as Record<string, unknown>;
    const cpu = Number(p.cpu ?? 0);
    const ram = Number(p.ram ?? 0);
    const networkIn = Number(p.networkIn ?? 0);
    const networkOut = Number(p.networkOut ?? 0);
    if (![cpu, ram, networkIn, networkOut].every(Number.isFinite)) {
      return { ok: false };
    }
    cleanPoints.push({
      time: sanitizeText(String(p.time ?? ''), 24),
      cpu,
      ram,
      networkIn,
      networkOut,
    });
  }
  return { ok: true, serialized: JSON.stringify(cleanPoints) };
}

function parseStrictServerIdList(raw: unknown): { ok: true; ids: number[] } | { ok: false } {
  let parsed: unknown = raw;
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, ids: [] };
  }
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { ok: false };
    }
  }
  if (!Array.isArray(parsed)) {
    return { ok: false };
  }
  const ids: number[] = [];
  for (const item of parsed) {
    const id = parseStrictPositiveInt(item);
    if (id === null) return { ok: false };
    ids.push(id);
  }
  return { ok: true, ids: Array.from(new Set(ids)) };
}

/**
 * Pure validator and normalizer for schema v2 JSON backups.
 * Rejects malformed JSON columns, invalid hosts/ports/enums/FKs, duplicate IDs/usernames/tokens,
 * and strips internal cryptographic settings before touching SQLite.
 */
export function validateAndNormalizeBackupPayload(
  backup: unknown
): { ok: true; data: NormalizedBackupPayload } | { ok: false; error: string } {
  if (!backup || typeof backup !== 'object' || Array.isArray(backup)) {
    return { ok: false, error: 'Invalid backup file format or incompatible schema version.' };
  }
  const b = backup as Record<string, unknown>;
  if (
    b.schemaVersion !== 2 ||
    !Array.isArray(b.servers) ||
    !Array.isArray(b.groups) ||
    !Array.isArray(b.users)
  ) {
    return { ok: false, error: 'Invalid backup file format or incompatible schema version.' };
  }

  const nowIso = new Date().toISOString();

  // 1. Validate servers
  const servers: NormalizedBackupServer[] = [];
  const serverIds = new Set<number>();

  for (const rawSrv of b.servers) {
    if (!rawSrv || typeof rawSrv !== 'object' || Array.isArray(rawSrv)) {
      return { ok: false, error: 'Invalid server entry in backup payload.' };
    }
    const s = rawSrv as Record<string, unknown>;
    const id = parseStrictPositiveInt(s.id);
    if (id === null || serverIds.has(id)) {
      return { ok: false, error: 'Backup contains invalid or duplicate server ID.' };
    }
    serverIds.add(id);

    const name = sanitizeText(s.name, 80);
    const ip = sanitizeText(s.ip, 253);
    if (!name) {
      return { ok: false, error: `Invalid server name for node #${id} in backup.` };
    }
    const modeRaw = s.mode === undefined ? 'remote' : s.mode;
    if (modeRaw !== 'local' && modeRaw !== 'remote') {
      return { ok: false, error: `Invalid server mode for node '${name}' in backup.` };
    }
    if (!isValidHost(ip) || (modeRaw !== 'local' && isDisallowedRemoteHost(ip))) {
      return { ok: false, error: `Invalid or disallowed server host in backup: ${ip || '(empty)'}` };
    }

    const sshPort = s.ssh_port !== undefined ? Number(s.ssh_port) : 22;
    const dropbearPort = s.dropbear_port !== undefined ? Number(s.dropbear_port) : 443;
    const wsPort = s.ws_port !== undefined ? Number(s.ws_port) : 80;
    const stunnelPort = s.stunnel_port !== undefined ? Number(s.stunnel_port) : 444;
    const udpgwPort = s.udpgw_port !== undefined ? Number(s.udpgw_port) : 7300;
    if (![sshPort, dropbearPort, wsPort, stunnelPort, udpgwPort].every(isValidPort)) {
      return { ok: false, error: `Invalid port number for node '${name}' in backup.` };
    }

    const authTypeRaw = s.auth_type === undefined ? (modeRaw === 'local' ? 'local' : 'managed_key') : s.auth_type;
    if (typeof authTypeRaw !== 'string' || !VALID_AUTH_TYPES.has(authTypeRaw)) {
      return { ok: false, error: `Invalid auth_type for node '${name}' in backup.` };
    }
    const statusRaw = s.status === undefined ? 'online' : s.status;
    if (typeof statusRaw !== 'string' || !VALID_SERVER_STATUSES.has(statusRaw)) {
      return { ok: false, error: `Invalid status for node '${name}' in backup.` };
    }

    const fp = typeof s.host_fingerprint === 'string' ? s.host_fingerprint.trim() : '';
    if (!isValidFingerprint(fp)) {
      return { ok: false, error: `Invalid SSH host fingerprint for node '${name}' in backup.` };
    }

    const servicesCheck = parseStrictServicesStatus(s.services_status);
    if (!servicesCheck.ok) {
      return { ok: false, error: `Invalid services_status JSON for node '${name}' in backup.` };
    }

    const statsCheck = parseStrictStatsHistory(s.stats_history);
    if (!statsCheck.ok) {
      return { ok: false, error: `Invalid stats_history JSON for node '${name}' in backup.` };
    }

    const latencyMs = parseStrictNonNegativeInt(s.latency_ms, 0);
    if (latencyMs === null) {
      return { ok: false, error: `Invalid latency_ms for node '${name}' in backup.` };
    }

    servers.push({
      id,
      name,
      ip,
      location: sanitizeText(s.location || 'Primary', 40) || 'Primary',
      mode: modeRaw,
      ssh_port: sshPort,
      dropbear_port: dropbearPort,
      ws_port: wsPort,
      stunnel_port: stunnelPort,
      udpgw_port: udpgwPort,
      enable_dropbear: s.enable_dropbear === undefined ? 1 : s.enable_dropbear ? 1 : 0,
      enable_ws: s.enable_ws === undefined ? 1 : s.enable_ws ? 1 : 0,
      enable_stunnel: s.enable_stunnel === undefined ? 1 : s.enable_stunnel ? 1 : 0,
      enable_udpgw: s.enable_udpgw === undefined ? 1 : s.enable_udpgw ? 1 : 0,
      ssh_username: sanitizeText(s.ssh_username || 'root', 32) || 'root',
      auth_type: authTypeRaw as NormalizedBackupServer['auth_type'],
      encrypted_secret: typeof s.encrypted_secret === 'string' ? s.encrypted_secret.slice(0, 8192) : '',
      host_fingerprint: fp,
      os_info: sanitizeText(s.os_info || '', 100),
      latency_ms: latencyMs,
      custom_config: sanitizeText(s.custom_config || '', 2000),
      status: statusRaw as NormalizedBackupServer['status'],
      services_status: servicesCheck.serialized,
      stats_history: statsCheck.serialized,
      created_at: isValidIsoDate(s.created_at) ? new Date(s.created_at).toISOString() : nowIso,
    });
  }

  // 2. Validate groups
  const groups: NormalizedBackupGroup[] = [];
  const groupIds = new Set<number>();

  for (const rawGrp of b.groups) {
    if (!rawGrp || typeof rawGrp !== 'object' || Array.isArray(rawGrp)) {
      return { ok: false, error: 'Invalid group entry in backup payload.' };
    }
    const g = rawGrp as Record<string, unknown>;
    const id = parseStrictPositiveInt(g.id);
    if (id === null || groupIds.has(id)) {
      return { ok: false, error: 'Backup contains invalid or duplicate group ID.' };
    }
    groupIds.add(id);

    const name = sanitizeText(g.name, 80);
    if (!name) {
      return { ok: false, error: `Invalid group name for group #${id} in backup.` };
    }

    const idsCheck = parseStrictServerIdList(g.server_ids);
    if (!idsCheck.ok) {
      return { ok: false, error: `Invalid server_ids JSON for group '${name}' in backup.` };
    }
    for (const refId of idsCheck.ids) {
      if (!serverIds.has(refId)) {
        return { ok: false, error: `Group '${name}' references unknown server ID #${refId} in backup.` };
      }
    }

    groups.push({
      id,
      name,
      description: sanitizeText(g.description || '', 200),
      server_ids: JSON.stringify(idsCheck.ids),
      created_at: isValidIsoDate(g.created_at) ? new Date(g.created_at).toISOString() : nowIso,
    });
  }

  // 3. Validate users
  const users: NormalizedBackupUser[] = [];
  const userIds = new Set<number>();
  const usernames = new Set<string>();
  const subTokens = new Set<string>();

  for (const rawUser of b.users) {
    if (!rawUser || typeof rawUser !== 'object' || Array.isArray(rawUser)) {
      return { ok: false, error: 'Invalid user entry in backup payload.' };
    }
    const u = rawUser as Record<string, unknown>;
    const id = parseStrictPositiveInt(u.id);
    if (id === null || userIds.has(id)) {
      return { ok: false, error: 'Backup contains invalid or duplicate user ID.' };
    }
    userIds.add(id);

    const cleanUsername = sanitizeText(u.username, 32);
    if (!isValidLinuxUsername(cleanUsername) || usernames.has(cleanUsername)) {
      return { ok: false, error: `Invalid or duplicate username in backup: ${cleanUsername || '(empty)'}` };
    }
    usernames.add(cleanUsername);

    const cleanSubToken = typeof u.sub_token === 'string' ? u.sub_token.trim() : '';
    if (!cleanSubToken || cleanSubToken.length > 128 || subTokens.has(cleanSubToken)) {
      return { ok: false, error: `Invalid or duplicate subscription token for user '${cleanUsername}' in backup.` };
    }
    subTokens.add(cleanSubToken);

    let groupId: number | null = null;
    if (u.group_id !== undefined && u.group_id !== null && u.group_id !== '') {
      const parsedGrp = parseStrictPositiveInt(u.group_id);
      if (parsedGrp === null || !groupIds.has(parsedGrp)) {
        return { ok: false, error: `User '${cleanUsername}' references unknown group ID in backup.` };
      }
      groupId = parsedGrp;
    }

    const quotaBytes = parseStrictNonNegativeInt(u.quota_bytes, 0);
    const usedBytes = parseStrictNonNegativeInt(u.used_bytes, 0);
    if (quotaBytes === null || usedBytes === null) {
      return { ok: false, error: `Invalid quota or usage bytes for user '${cleanUsername}' in backup.` };
    }

    const expiryModeRaw = u.expiry_mode === undefined ? 'fixed' : u.expiry_mode;
    if (expiryModeRaw !== 'fixed' && expiryModeRaw !== 'first_connect' && expiryModeRaw !== 'unlimited') {
      return { ok: false, error: `Invalid expiry_mode for user '${cleanUsername}' in backup.` };
    }

    const expiryDays =
      u.expiry_days === undefined ? (expiryModeRaw === 'unlimited' ? 0 : 30) : Number(u.expiry_days);
    const minExpiryDays = expiryModeRaw === 'unlimited' ? 0 : 1;
    if (!Number.isInteger(expiryDays) || expiryDays < minExpiryDays || expiryDays > 3650) {
      return { ok: false, error: `Invalid expiry_days for user '${cleanUsername}' in backup.` };
    }

    const maxConnections = u.max_connections === undefined ? 2 : Number(u.max_connections);
    if (!Number.isInteger(maxConnections) || maxConnections < 0 || maxConnections > 100) {
      return { ok: false, error: `Invalid max_connections for user '${cleanUsername}' in backup.` };
    }

    const statusRaw = u.status === undefined ? 'active' : u.status;
    if (typeof statusRaw !== 'string' || !VALID_USER_STATUSES.has(statusRaw)) {
      return { ok: false, error: `Invalid status for user '${cleanUsername}' in backup.` };
    }

    let expiresAt: string | null = null;
    if (u.expires_at !== undefined && u.expires_at !== null && u.expires_at !== '') {
      if (!isValidIsoDate(u.expires_at)) {
        return { ok: false, error: `Invalid expires_at date for user '${cleanUsername}' in backup.` };
      }
      expiresAt = new Date(u.expires_at).toISOString();
    }

    let firstConnectedAt: string | null = null;
    if (u.first_connected_at !== undefined && u.first_connected_at !== null && u.first_connected_at !== '') {
      if (!isValidIsoDate(u.first_connected_at)) {
        return { ok: false, error: `Invalid first_connected_at date for user '${cleanUsername}' in backup.` };
      }
      firstConnectedAt = new Date(u.first_connected_at).toISOString();
    }

    users.push({
      id,
      username: cleanUsername,
      name: sanitizeText(u.name || cleanUsername, 80) || cleanUsername,
      password_hash: typeof u.password_hash === 'string' ? u.password_hash.slice(0, 512) : '',
      encrypted_tunnel_password:
        typeof u.encrypted_tunnel_password === 'string' ? u.encrypted_tunnel_password.slice(0, 1024) : '',
      group_id: groupId,
      quota_bytes: quotaBytes,
      used_bytes: usedBytes,
      expiry_mode: expiryModeRaw,
      expiry_days: expiryDays,
      expires_at: expiresAt,
      first_connected_at: firstConnectedAt,
      max_connections: maxConnections,
      enable_udpgw: u.enable_udpgw === undefined ? 1 : u.enable_udpgw ? 1 : 0,
      status: statusRaw as NormalizedBackupUser['status'],
      note: sanitizeText(u.note || '', 200),
      sub_token: cleanSubToken,
      sub_enabled: u.sub_enabled === undefined ? 1 : u.sub_enabled ? 1 : 0,
      created_at: isValidIsoDate(u.created_at) ? new Date(u.created_at).toISOString() : nowIso,
    });
  }

  // 3b. Validate subscription plans (optional for backward compatibility with earlier backups)
  const plans: NormalizedBackupPlan[] = [];
  const planIds = new Set<number>();
  if (b.plans !== undefined) {
    if (!Array.isArray(b.plans)) {
      return { ok: false, error: 'Invalid plans array in backup payload.' };
    }
    for (const rawPlan of b.plans) {
      if (!rawPlan || typeof rawPlan !== 'object' || Array.isArray(rawPlan)) {
        return { ok: false, error: 'Invalid plan entry in backup payload.' };
      }
      const p = rawPlan as Record<string, unknown>;
      const pid = parseStrictPositiveInt(p.id);
      if (pid === null || planIds.has(pid)) {
        return { ok: false, error: 'Backup contains invalid or duplicate plan ID.' };
      }
      planIds.add(pid);

      const pname = sanitizeText(p.name, 80);
      if (!pname) {
        return { ok: false, error: `Invalid plan name for plan #${pid} in backup.` };
      }

      let planGroupId: number | null = null;
      if (p.group_id !== undefined && p.group_id !== null && p.group_id !== '') {
        const parsedGrp = parseStrictPositiveInt(p.group_id);
        if (parsedGrp === null || !groupIds.has(parsedGrp)) {
          return { ok: false, error: `Plan '${pname}' references unknown group ID in backup.` };
        }
        planGroupId = parsedGrp;
      }

      const planQuota = parseStrictNonNegativeInt(p.quota_bytes, 0);
      if (planQuota === null) {
        return { ok: false, error: `Invalid quota_bytes for plan '${pname}' in backup.` };
      }

      const planMode = p.expiry_mode === undefined ? 'fixed' : p.expiry_mode;
      if (planMode !== 'fixed' && planMode !== 'first_connect' && planMode !== 'unlimited') {
        return { ok: false, error: `Invalid expiry_mode for plan '${pname}' in backup.` };
      }

      const planDays = p.expiry_days === undefined ? (planMode === 'unlimited' ? 0 : 30) : Number(p.expiry_days);
      const minPlanDays = planMode === 'unlimited' ? 0 : 1;
      if (!Number.isInteger(planDays) || planDays < minPlanDays || planDays > 3650) {
        return { ok: false, error: `Invalid expiry_days for plan '${pname}' in backup.` };
      }

      const planMaxConn = p.max_connections === undefined ? 2 : Number(p.max_connections);
      if (!Number.isInteger(planMaxConn) || planMaxConn < 0 || planMaxConn > 100) {
        return { ok: false, error: `Invalid max_connections for plan '${pname}' in backup.` };
      }

      const priceCheck = parsePlanPrice(p.price, 0);
      if ('error' in priceCheck) {
        return { ok: false, error: `Invalid price for plan '${pname}' in backup.` };
      }

      const sortOrder = parseStrictNonNegativeInt(p.sort_order, 0);
      if (sortOrder === null) {
        return { ok: false, error: `Invalid sort_order for plan '${pname}' in backup.` };
      }

      plans.push({
        id: pid,
        name: pname,
        description: sanitizeText(p.description || '', 240),
        group_id: planGroupId,
        quota_bytes: planQuota,
        expiry_mode: planMode,
        expiry_days: planDays,
        max_connections: planMaxConn,
        enable_udpgw: p.enable_udpgw === undefined ? 1 : p.enable_udpgw ? 1 : 0,
        price: priceCheck.value,
        currency: parsePlanCurrency(p.currency, 'IRT'),
        is_public: p.is_public === undefined ? 1 : p.is_public ? 1 : 0,
        is_active: p.is_active === undefined ? 1 : p.is_active ? 1 : 0,
        sort_order: Math.min(9999, sortOrder),
        created_at: isValidIsoDate(p.created_at) ? new Date(p.created_at).toISOString() : nowIso,
      });
    }
  }

  // 4. Validate announcements (optional)
  const announcements: NormalizedBackupAnnouncement[] = [];
  if (b.announcements !== undefined) {
    if (!Array.isArray(b.announcements)) {
      return { ok: false, error: 'Invalid announcements array in backup payload.' };
    }
    for (const rawAnn of b.announcements) {
      if (!rawAnn || typeof rawAnn !== 'object' || Array.isArray(rawAnn)) {
        return { ok: false, error: 'Invalid announcement entry in backup payload.' };
      }
      const a = rawAnn as Record<string, unknown>;
      const title = sanitizeText(a.title, 120);
      const message = sanitizeText(a.message, 600);
      if (!title || !message) {
        return { ok: false, error: 'Announcement entries in backup must have title and message.' };
      }
      const typeRaw = a.type === undefined ? 'info' : a.type;
      if (typeof typeRaw !== 'string' || !VALID_ANNOUNCEMENT_TYPES.has(typeRaw)) {
        return { ok: false, error: 'Invalid announcement type in backup payload.' };
      }
      announcements.push({
        title,
        message,
        type: typeRaw as NormalizedBackupAnnouncement['type'],
        group_id: sanitizeText(String(a.group_id || 'all'), 32) || 'all',
        created_at: isValidIsoDate(a.created_at) ? new Date(a.created_at).toISOString() : nowIso,
      });
    }
  }

  // 5. Validate settings (strict allowlist; never allow overwriting internal control-plane keys)
  const settings: Array<{ key: string; value: string }> = [];
  if (b.settings !== undefined) {
    if (!Array.isArray(b.settings)) {
      return { ok: false, error: 'Invalid settings array in backup payload.' };
    }
    for (const rawSetting of b.settings) {
      if (!rawSetting || typeof rawSetting !== 'object' || Array.isArray(rawSetting)) {
        return { ok: false, error: 'Invalid setting entry in backup payload.' };
      }
      const st = rawSetting as Record<string, unknown>;
      if (typeof st.key !== 'string' || typeof st.value !== 'string') {
        return { ok: false, error: 'Invalid setting entry in backup payload.' };
      }
      const key = st.key.trim();
      if (INTERNAL_SETTING_KEYS.has(key) || !RESTORABLE_SETTING_KEYS.has(key)) {
        // Safely ignore internal cryptographic keys (for backward compatibility with older exports)
        // and unknown keys so restore can never inject or corrupt internal state.
        continue;
      }
      const validator = RESTORABLE_SETTING_VALIDATORS[key];
      const normalizedVal = validator(st.value);
      if (normalizedVal === null) {
        return { ok: false, error: `Invalid value for setting '${key}' in backup payload.` };
      }
      settings.push({ key, value: normalizedVal });
    }
  }

  return {
    ok: true,
    data: {
      servers,
      groups,
      users,
      plans,
      announcements,
      settings,
    },
  };
}
