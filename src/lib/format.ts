import { ClientPortalServer, Server, VpnUser } from '../types';

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export function formatDate(iso: string | null | undefined, lang: 'en' | 'fa'): string {
  if (!iso) return lang === 'fa' ? 'در انتظار اولین اتصال' : 'Awaiting first connect';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  try {
    return new Intl.DateTimeFormat(lang === 'fa' ? 'fa-IR' : 'en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

export function formatDateTime(iso: string | null | undefined, lang: 'en' | 'fa'): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  try {
    return new Intl.DateTimeFormat(lang === 'fa' ? 'fa-IR' : 'en-GB', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(d);
  } catch {
    return d.toLocaleString();
  }
}

export function getDaysRemaining(expiresAt: string | null | undefined): number | null {
  if (!expiresAt) return null;
  const diff = new Date(expiresAt).getTime() - Date.now();
  return Math.ceil(diff / (24 * 60 * 60 * 1000));
}

export function formatHostForUri(ip: string): string {
  const rawIp = ip.trim();
  if (rawIp.includes(':') && !(rawIp.startsWith('[') && rawIp.endsWith(']'))) {
    return `[${rawIp}]`;
  }
  return rawIp;
}

export function buildSshUri(
  user: Pick<VpnUser, 'username' | 'tunnelPassword'>,
  server: Pick<Server, 'ip' | 'sshPort' | 'name'>
): string {
  const pass = user.tunnelPassword || '';
  const cleanUser = user.username.trim();
  const host = formatHostForUri(server.ip);
  if (!cleanUser || !pass || !host) return '';
  return `ssh://${encodeURIComponent(cleanUser)}:${encodeURIComponent(pass)}@${host}:${server.sshPort}#${encodeURIComponent(server.name)}`;
}

export function buildSshCommand(username: string, ip: string, sshPort: number): string {
  const cleanUser = username.trim();
  const safeUser = /^[A-Za-z0-9._-]+$/.test(cleanUser)
    ? cleanUser
    : `'${cleanUser.replace(/'/g, `'\\''`)}'`;
  const host = formatHostForUri(ip);
  const safeHost = /^[A-Za-z0-9.:\[\]-]+$/.test(host)
    ? host
    : `'${host.replace(/'/g, `'\\''`)}'`;
  return `ssh -N -D 1080 -p ${Number(sshPort) || 22} ${safeUser}@${safeHost}`;
}

export function downloadTextFile(
  content: string,
  filename: string,
  mime = 'text/plain;charset=utf-8'
): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function buildWebSocketPayload(host: string): string {
  return `GET / HTTP/1.1[crlf]Host: ${host}[crlf]Upgrade: websocket[crlf]Connection: Upgrade[crlf][crlf]`;
}

export function buildSubscriptionCard(
  user: VpnUser,
  servers: Array<Server | ClientPortalServer>,
  lang: 'en' | 'fa'
): string {
  const quotaLabel = user.quotaBytes > 0 ? formatBytes(user.quotaBytes) : (lang === 'fa' ? 'نامحدود' : 'Unlimited');
  const expiryLabel =
    user.expiryMode === 'unlimited'
      ? lang === 'fa'
        ? 'بدون تاریخ انقضا (نامحدود)'
        : 'No expiration (Unlimited)'
      : user.expiryMode === 'first_connect' && !user.expiresAt
      ? lang === 'fa'
        ? `${user.expiryDays} روز پس از اولین اتصال`
        : `${user.expiryDays} days after first connect`
      : formatDate(user.expiresAt, lang);
  const devicesLabel =
    user.maxConnections > 0
      ? String(user.maxConnections)
      : lang === 'fa'
      ? 'نامحدود'
      : 'Unlimited';

  const serverLines = servers.map(s => {
    const ports: string[] = [`SSH: ${s.sshPort}`];
    if (s.enableDropbear) ports.push(`Dropbear: ${s.dropbearPort}`);
    if (s.enableWs) ports.push(`WS: ${s.wsPort}`);
    if (s.enableStunnel) ports.push(`TLS: ${s.stunnelPort}`);
    if (user.enableUdpGw && s.enableUdpGw) ports.push(`UDPGW: ${s.udpgwPort}`);
    const uri = buildSshUri(user, s);
    return `• ${s.name} (${s.ip})\n  ${ports.join(' | ')}${uri ? `\n  ${uri}` : ''}`;
  });

  if (lang === 'fa') {
    return [
      `مشخصات اشتراک تونل SSH`,
      `نام کاربری: ${user.username}`,
      `رمز عبور: ${user.tunnelPassword}`,
      `حجم کل: ${quotaLabel}`,
      `انقضا: ${expiryLabel}`,
      `حداکثر دستگاه همزمان: ${devicesLabel}`,
      ``,
      `سرورهای متصل:`,
      ...(serverLines.length > 0 ? serverLines : ['—']),
    ].join('\n');
  }

  return [
    `SSH Tunnel Account Details`,
    `Username: ${user.username}`,
    `Password: ${user.tunnelPassword}`,
    `Quota: ${quotaLabel}`,
    `Expiry: ${expiryLabel}`,
    `Max Devices: ${devicesLabel}`,
    ``,
    `Assigned Nodes:`,
    ...(serverLines.length > 0 ? serverLines : ['—']),
  ].join('\n');
}

export interface ConfigBundleNode {
  name: string;
  host: string;
  location: string;
  sshPort: number;
  dropbearPort: number | null;
  wsPort: number | null;
  stunnelPort: number | null;
  udpgwPort: number | null;
  customConfig?: string;
  sshUri: string | null;
}

/**
 * Generates a portable plain-text configuration bundle containing:
 * 1) Direct ssh:// import URIs (compatible with NetMod / NPV / V2Box)
 * 2) Credentials & active ports per node
 * 3) WebSocket Payload templates (for HTTP Custom / Dark Tunnel / NetMod)
 * 4) Ready-to-paste OpenSSH ~/.ssh/config entries for macOS / Linux / Windows
 */
export function buildClientConfigBundle(params: {
  brandName: string;
  username: string;
  tunnelPassword: string | null;
  base64FeedUrl?: string;
  nodes: ConfigBundleNode[];
}): string {
  const { brandName, username, tunnelPassword, base64FeedUrl, nodes } = params;
  const uris = nodes.map(n => n.sshUri).filter((u): u is string => Boolean(u && u.trim()));

  const lines: string[] = [
    `# ${brandName} — SSH Tunnel Configuration Bundle`,
    `# Username: ${username}`,
    ...(tunnelPassword ? [`# Password: ${tunnelPassword}`] : []),
    ...(base64FeedUrl ? [`# Subscription Feed (Base64): ${base64FeedUrl}`] : []),
    ``,
    `# === 1. Direct SSH Import URIs (NetMod / NPV / V2Box / Streisand) ===`,
    ...(uris.length > 0 ? uris : ['# (No active URIs available)']),
    ``,
    `# === 2. Node Details & WebSocket Payloads ===`,
  ];

  for (const n of nodes) {
    const ports = [
      `OpenSSH: ${n.sshPort}`,
      n.dropbearPort ? `Dropbear: ${n.dropbearPort}` : '',
      n.wsPort ? `WebSocket: ${n.wsPort}` : '',
      n.stunnelPort ? `Stunnel TLS: ${n.stunnelPort}` : '',
      n.udpgwPort ? `UDPGW: ${n.udpgwPort}` : '',
    ]
      .filter(Boolean)
      .join(' | ');
    lines.push(`# ${n.name} (${n.location}) -> ${n.host}`);
    lines.push(`#   Ports: ${ports}`);
    lines.push(`#   SOCKS5: ${buildSshCommand(username, n.host, n.sshPort)}`);
    if (n.wsPort) {
      lines.push(`#   WS Payload: ${buildWebSocketPayload(n.host)}`);
    }
    if (n.customConfig && n.customConfig.trim()) {
      lines.push(`#   Custom Config: ${n.customConfig.trim().replace(/\r?\n/g, ' ')}`);
    }
  }

  lines.push('', '# === 3. OpenSSH ~/.ssh/config Snippet (macOS / Linux / Windows) ===');
  nodes.forEach((n, idx) => {
    const alias =
      n.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || `node-${idx + 1}`;
    lines.push(
      `Host nextshield-${alias}`,
      `  HostName ${n.host}`,
      `  Port ${n.sshPort}`,
      `  User ${username}`,
      `  DynamicForward 127.0.0.1:1080`,
      `  ServerAliveInterval 30`,
      `  ServerAliveCountMax 3`,
      ``
    );
  });

  return lines.join('\n');
}
