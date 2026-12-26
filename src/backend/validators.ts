import net from 'net';

const RESERVED_LINUX_USERS = new Set([
  'root', 'daemon', 'bin', 'sys', 'sync', 'games', 'man', 'lp', 'mail',
  'news', 'uucp', 'proxy', 'www-data', 'backup', 'list', 'irc', 'gnats',
  'nobody', 'systemd-network', 'systemd-resolve', 'systemd-timesync',
  'messagebus', 'syslog', 'uuidd', 'tcpdump', 'tss', 'landscape', 'fwupd-refresh',
  'usbmux', 'sshd', 'ubuntu', 'admin', 'postgres', 'mysql', 'redis', 'caddy',
  'nginx', 'dropbear', 'stunnel4', 'polkitd', 'chrony', 'nexus',
]);

export function isValidLinuxUsername(username: unknown): username is string {
  if (typeof username !== 'string') return false;
  const trimmed = username.trim();
  if (!/^[a-z][a-z0-9_-]{2,31}$/.test(trimmed)) return false;
  if (RESERVED_LINUX_USERS.has(trimmed)) return false;
  return true;
}

export function isValidAdminUsername(username: unknown): username is string {
  if (typeof username !== 'string') return false;
  return /^[a-zA-Z0-9_.-]{3,32}$/.test(username.trim());
}

export function isValidPassword(password: unknown): password is string {
  if (typeof password !== 'string') return false;
  // Printable ASCII excluding whitespace/control chars; 6..64 chars
  return /^[\x21-\x7E]{6,64}$/.test(password);
}

export function isValidTunnelPassword(password: unknown): password is string {
  if (typeof password !== 'string') return false;
  return /^[\x21-\x7E]{4,64}$/.test(password);
}

export function isValidHost(host: unknown): host is string {
  if (typeof host !== 'string') return false;
  const trimmed = host.trim();
  if (trimmed.length === 0 || trimmed.length > 253) return false;
  // IPv4, IPv6, or valid hostname (no spaces or shell metacharacters)
  return /^[a-zA-Z0-9.:-]+$/.test(trimmed) && !trimmed.startsWith('-');
}

export function isValidIpAddress(ip: unknown): ip is string {
  if (typeof ip !== 'string') return false;
  return net.isIP(ip.trim()) !== 0;
}

function normalizeIpInput(raw: string): string {
  let s = raw.trim().toLowerCase();
  if (s.startsWith('[') && s.endsWith(']')) {
    s = s.slice(1, -1);
  }
  const zoneIdx = s.indexOf('%');
  if (zoneIdx !== -1) {
    s = s.slice(0, zoneIdx);
  }
  return s;
}

function isDisallowedIpv4Octets(a: number, b: number): boolean {
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 0) return true; // 0.0.0.0/8 unspecified / current network
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  return false;
}

function parseIpv6Hextets(addr: string): number[] | null {
  let normalized = addr;
  if (normalized.includes('.')) {
    const lastColon = normalized.lastIndexOf(':');
    if (lastColon === -1) return null;
    const ipv4Part = normalized.slice(lastColon + 1);
    if (!net.isIPv4(ipv4Part)) return null;
    const octets = ipv4Part.split('.').map(Number);
    const h1 = ((octets[0] << 8) | octets[1]) >>> 0;
    const h2 = ((octets[2] << 8) | octets[3]) >>> 0;
    normalized = `${normalized.slice(0, lastColon + 1)}${h1.toString(16)}:${h2.toString(16)}`;
  }

  const halves = normalized.split('::');
  if (halves.length > 2) return null;

  if (halves.length === 1) {
    const parts = halves[0].split(':');
    if (parts.length !== 8) return null;
    return parts.map(p => parseInt(p, 16));
  }

  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (missing < 0) return null;

  const hextets: number[] = [];
  for (const p of left) hextets.push(parseInt(p, 16));
  for (let i = 0; i < missing; i++) hextets.push(0);
  for (const p of right) hextets.push(parseInt(p, 16));
  return hextets;
}

/**
 * Returns true if the given IP is loopback, unspecified, link-local / cloud metadata,
 * or an IPv4-mapped IPv6 representation of those ranges.
 */
export function isPrivateOrLoopbackIp(ip: string): boolean {
  if (typeof ip !== 'string') return false;
  const addr = normalizeIpInput(ip);
  if (!addr) return false;

  if (net.isIPv4(addr)) {
    const [a, b] = addr.split('.').map(Number);
    return isDisallowedIpv4Octets(a, b);
  }

  if (net.isIPv6(addr)) {
    const h = parseIpv6Hextets(addr);
    if (!h) return false;

    const isAllZero = h.every(v => v === 0);
    if (isAllZero) return true; // ::

    const isLoopbackV6 =
      h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 &&
      h[4] === 0 && h[5] === 0 && h[6] === 0 && h[7] === 1;
    if (isLoopbackV6) return true; // ::1

    if ((h[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local

    // IPv4-mapped IPv6 (::ffff:0:0/96)
    const isIpv4Mapped =
      h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff;
    if (isIpv4Mapped) {
      const a = (h[6] >> 8) & 0xff;
      const b = h[6] & 0xff;
      return isDisallowedIpv4Octets(a, b);
    }
  }

  return false;
}

/**
 * Returns true for hostnames/IPs that must not be targeted as remote SSH nodes
 * (localhost, *.localhost, loopback, unspecified, and link-local/metadata IPs).
 */
export function isDisallowedRemoteHost(host: string): boolean {
  if (typeof host !== 'string') return true;
  const normalized = host.trim().toLowerCase().replace(/\.+$/, '');
  if (!normalized) return true;
  if (normalized === 'localhost' || normalized.endsWith('.localhost')) {
    return true;
  }
  return isPrivateOrLoopbackIp(normalized);
}

export function isValidPort(port: unknown): port is number {
  const num = Number(port);
  return Number.isInteger(num) && num >= 1 && num <= 65535;
}

export function isValidPid(pid: unknown): pid is number {
  const num = Number(pid);
  return Number.isInteger(num) && num >= 2 && num <= 4194304;
}

export function isValidIsoDate(dateStr: unknown): dateStr is string {
  if (typeof dateStr !== 'string') return false;
  const d = new Date(dateStr);
  return !Number.isNaN(d.getTime());
}

export function isValidFingerprint(fp: unknown): boolean {
  if (!fp) return true;
  return typeof fp === 'string' && /^SHA256:[A-Za-z0-9+/=-]{20,80}$/.test(fp.trim());
}

export function parseQuotaGb(
  raw: unknown,
  defaultValue?: number
): { ok: true; value: number } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') {
    if (defaultValue !== undefined) return { ok: true, value: defaultValue };
    return { ok: false, error: 'Quota must be a non-negative number (0 for unlimited).' };
  }
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(num) || num < 0 || num > 1_000_000) {
    return { ok: false, error: 'Quota must be a non-negative number (0 for unlimited).' };
  }
  return { ok: true, value: num };
}

export type UserExpiryMode = 'fixed' | 'first_connect' | 'unlimited';

export function parseExpiryMode(raw: unknown, fallback: UserExpiryMode = 'fixed'): UserExpiryMode {
  if (raw === 'fixed' || raw === 'first_connect' || raw === 'unlimited') return raw;
  return fallback;
}

export function parseMaxConnections(
  raw: unknown,
  defaultValue?: number
): { ok: true; value: number } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') {
    if (defaultValue !== undefined) return { ok: true, value: defaultValue };
    return { ok: false, error: 'Max connections must be an integer between 0 (unlimited) and 100.' };
  }
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isInteger(num) || num < 0 || num > 100) {
    return { ok: false, error: 'Max connections must be an integer between 0 (unlimited) and 100.' };
  }
  return { ok: true, value: num };
}

export type PlanCurrencyCode = 'IRT' | 'USD' | 'EUR' | 'USDT';

export function parsePlanCurrency(raw: unknown, fallback: PlanCurrencyCode = 'IRT'): PlanCurrencyCode {
  const val = String(raw || '').trim().toUpperCase();
  if (val === 'IRT' || val === 'USD' || val === 'EUR' || val === 'USDT') return val;
  return fallback;
}

export function parsePlanPrice(
  raw: unknown,
  defaultValue = 0
): { ok: true; value: number } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: defaultValue };
  }
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(num) || num < 0 || num > 1_000_000_000) {
    return { ok: false, error: 'Plan price must be a non-negative number.' };
  }
  return { ok: true, value: Math.round(num * 100) / 100 };
}

export function sanitizeSafeContactUrl(raw: unknown): string {
  const str = String(raw || '').trim().slice(0, 300);
  if (!str) return '';
  if (/^@[A-Za-z0-9_]{3,64}$/.test(str)) {
    return `https://t.me/${str.slice(1)}`;
  }
  try {
    const parsed = new URL(str);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'tg:') {
      return parsed.toString();
    }
    return '';
  } catch {
    return '';
  }
}

export type ManagedProtocol = 'openssh' | 'dropbear' | 'udpgw' | 'ws' | 'stunnel';
export type ProtocolAction = 'start' | 'stop' | 'restart' | 'port';

const VALID_PROTOCOLS = new Set<ManagedProtocol>(['openssh', 'dropbear', 'udpgw', 'ws', 'stunnel']);
const VALID_ACTIONS = new Set<ProtocolAction>(['start', 'stop', 'restart', 'port']);
const OPENSSH_ACTIONS = new Set<ProtocolAction>(['restart', 'port']);

export function isValidProtocol(p: unknown): p is ManagedProtocol {
  return typeof p === 'string' && VALID_PROTOCOLS.has(p as ManagedProtocol);
}

export function isValidProtocolAction(a: unknown): a is ProtocolAction {
  return typeof a === 'string' && VALID_ACTIONS.has(a as ProtocolAction);
}

export function isActionSupportedForProtocol(protocol: ManagedProtocol, action: ProtocolAction): boolean {
  if (protocol === 'openssh') {
    return OPENSSH_ACTIONS.has(action);
  }
  return VALID_ACTIONS.has(action);
}

export function safeParseJsonObject<T extends Record<string, any> = Record<string, any>>(
  raw: unknown,
  fallback: T = {} as T
): T {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as T;
  }
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as T;
    }
    return fallback;
  } catch {
    return fallback;
  }
}

export function safeParseJsonArray<T = unknown>(raw: unknown): T[] {
  if (Array.isArray(raw)) return raw as T[];
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

export function safeParseNumberArray(raw: unknown): number[] {
  return safeParseJsonArray(raw)
    .map(Number)
    .filter(n => Number.isInteger(n) && n > 0);
}

export function sanitizeText(value: unknown, maxLen = 256): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').trim().slice(0, maxLen);
}
