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
  const trimmed = ip.trim();
  const ipv4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
  const ipv6 = /^[0-9a-fA-F:]{2,39}$/;
  return ipv4.test(trimmed) || (trimmed.includes(':') && ipv6.test(trimmed));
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

export type ManagedProtocol = 'openssh' | 'dropbear' | 'udpgw' | 'ws' | 'stunnel';
export type ProtocolAction = 'start' | 'stop' | 'restart' | 'install' | 'uninstall' | 'port';

const VALID_PROTOCOLS = new Set<ManagedProtocol>(['openssh', 'dropbear', 'udpgw', 'ws', 'stunnel']);
const VALID_ACTIONS = new Set<ProtocolAction>(['start', 'stop', 'restart', 'install', 'uninstall', 'port']);

export function isValidProtocol(p: unknown): p is ManagedProtocol {
  return typeof p === 'string' && VALID_PROTOCOLS.has(p as ManagedProtocol);
}

export function isValidProtocolAction(a: unknown): a is ProtocolAction {
  return typeof a === 'string' && VALID_ACTIONS.has(a as ProtocolAction);
}

export function sanitizeText(value: unknown, maxLen = 256): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').trim().slice(0, maxLen);
}
