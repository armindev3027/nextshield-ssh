import { Server, VpnUser } from '../types';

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

export function buildSshUri(
  user: Pick<VpnUser, 'username' | 'tunnelPassword'>,
  server: Pick<Server, 'ip' | 'sshPort' | 'name'>
): string {
  const pass = user.tunnelPassword || '';
  const rawIp = server.ip.trim();
  const host =
    rawIp.includes(':') && !(rawIp.startsWith('[') && rawIp.endsWith(']'))
      ? `[${rawIp}]`
      : rawIp;
  return `ssh://${encodeURIComponent(user.username)}:${encodeURIComponent(pass)}@${host}:${server.sshPort}#${encodeURIComponent(server.name)}`;
}

export function buildWebSocketPayload(host: string): string {
  return `GET / HTTP/1.1[crlf]Host: ${host}[crlf]Upgrade: websocket[crlf]Connection: Upgrade[crlf][crlf]`;
}

export function buildSubscriptionCard(
  user: VpnUser,
  servers: Server[],
  lang: 'en' | 'fa'
): string {
  const quotaLabel = user.quotaBytes > 0 ? formatBytes(user.quotaBytes) : (lang === 'fa' ? 'نامحدود' : 'Unlimited');
  const expiryLabel =
    user.expiryMode === 'first_connect' && !user.expiresAt
      ? lang === 'fa'
        ? `${user.expiryDays} روز پس از اولین اتصال`
        : `${user.expiryDays} days after first connect`
      : formatDate(user.expiresAt, lang);

  const serverLines = servers.map(s => {
    const ports: string[] = [`SSH: ${s.sshPort}`];
    if (s.enableDropbear) ports.push(`Dropbear: ${s.dropbearPort}`);
    if (s.enableWs) ports.push(`WS: ${s.wsPort}`);
    if (s.enableStunnel) ports.push(`TLS: ${s.stunnelPort}`);
    if (user.enableUdpGw && s.enableUdpGw) ports.push(`UDPGW: ${s.udpgwPort}`);
    return `• ${s.name} (${s.ip})\n  ${ports.join(' | ')}\n  ${buildSshUri(user, s)}`;
  });

  if (lang === 'fa') {
    return [
      `مشخصات اشتراک تونل SSH`,
      `نام کاربری: ${user.username}`,
      `رمز عبور: ${user.tunnelPassword}`,
      `حجم کل: ${quotaLabel}`,
      `انقضا: ${expiryLabel}`,
      `حداکثر دستگاه همزمان: ${user.maxConnections}`,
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
    `Max Devices: ${user.maxConnections}`,
    ``,
    `Assigned Nodes:`,
    ...(serverLines.length > 0 ? serverLines : ['—']),
  ].join('\n');
}
