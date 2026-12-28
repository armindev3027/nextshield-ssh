import React, { useState } from 'react';
import QRCode from 'react-qr-code';
import { Check, Copy, QrCode, Server } from 'lucide-react';
import { protocolHint } from '../lib/protocols';
import { useLanguage } from '../contexts/LanguageContext';
import { buildSshCommand, buildWebSocketPayload } from '../lib/format';
import { dropbearClientNotice } from '../lib/dropbear';

export interface ConnectionCardNode {
  id: number;
  name: string;
  location: string;
  host: string;
  status?: 'online' | 'offline';
  latencyMs?: number;
  sshPort: number;
  dropbearPort: number | null;
  wsPort: number | null;
  stunnelPort: number | null;
  udpgwPort: number | null;
  customConfig?: string;
  dropbearUnreliable?: boolean;
  dropbearCompat?: string;
}

interface NodeConnectionCardProps {
  node: ConnectionCardNode;
  username: string;
  isActive: boolean;
  sshUri: string | null;
  showQr: boolean;
  onToggleQr: () => void;
  copiedId: string | null;
  onCopy: (text: string, id: string, sensitive?: boolean, toastMessage?: string) => void;
}

/**
 * Shared client-facing node row used identically by both PublicSub (/sub/:token)
 * and ClientDashboard (/client), eliminating drift on IPv6 commands, empty-password
 * guards, WebSocket payloads, and customConfig blocks.
 */
export function NodeConnectionCard({
  node,
  username,
  isActive,
  sshUri,
  showQr,
  onToggleQr,
  copiedId,
  onCopy,
}: NodeConnectionCardProps) {
  const { t, lang } = useLanguage();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const safeUri = isActive && sshUri && sshUri.trim().length > 0 ? sshUri : null;
  const wsPayload = isActive && node.wsPort ? buildWebSocketPayload(node.host) : null;
  const customConfig = isActive && node.customConfig?.trim() ? node.customConfig.trim() : null;
  const socksCmd = buildSshCommand(username, node.host, node.sshPort);
  const manualLabel = lang === 'fa' ? 'تنظیم دستی' : 'Manual setup';
  const copyLabel = node.status === 'offline'
    ? (lang === 'fa' ? 'کپی برای بعد' : 'Copy for later')
    : (lang === 'fa' ? 'کپی این سرور' : 'Copy server');
  const copied = copiedId === `uri-${node.id}`;

  const ports: Array<{ label: string; value: number | null; hint: string }> = [
    { label: 'OpenSSH', value: node.sshPort, hint: protocolHint('ssh', lang) },
    { label: 'Dropbear', value: node.dropbearPort, hint: protocolHint('dropbear', lang) },
    { label: 'WebSocket', value: node.wsPort, hint: protocolHint('ws', lang) },
    { label: 'Stunnel TLS', value: node.stunnelPort, hint: protocolHint('stunnel', lang) },
    { label: 'UDPGW', value: node.udpgwPort, hint: protocolHint('udpgw', lang) },
  ];

  return (
    <article className={`px-4 py-4 sm:px-6 ${!isActive ? 'opacity-65' : ''}`}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3 min-w-0">
          <span className="shrink-0 w-9 h-9 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400 inline-flex items-center justify-center">
            <Server className="w-4 h-4" />
          </span>
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50 [overflow-wrap:anywhere]"><bdi>{node.name}</bdi></h3>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">{node.location}</p>
            {node.status && (
              <span
                className={`mt-1 text-xs font-medium inline-flex items-center gap-1.5 ${
                  node.status === 'online'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-rose-700 dark:text-rose-400'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    node.status === 'online' ? 'bg-emerald-500' : 'bg-rose-500'
                  }`}
                />
                <span>{node.status === 'online' ? t('common.online') : t('common.offline')}</span>
                {node.status === 'online' && typeof node.latencyMs === 'number' && node.latencyMs > 0 && (
                  <bdi dir="ltr" className="text-xs font-mono tabular-nums text-zinc-600 dark:text-zinc-400">
                    {node.latencyMs}ms
                  </bdi>
                )}
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {safeUri && (
            <button
              type="button"
              onClick={onToggleQr}
              aria-label={(showQr ? t('client.hideQr') : t('client.showQr')) + ' · ' + node.name}
              aria-expanded={showQr}
              className="h-10 px-3.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-800 dark:text-zinc-200 inline-flex items-center gap-1.5 whitespace-nowrap transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
            >
              <QrCode className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>{showQr ? t('client.hideQr') : t('client.showQr')}</span>
            </button>
          )}
          {safeUri && (
            <button
              type="button"
              onClick={() => onCopy(safeUri, `uri-${node.id}`, true)}
              aria-label={copyLabel + ' · ' + node.name}
              className="h-10 px-3.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-800 dark:text-zinc-200 inline-flex items-center gap-1.5 whitespace-nowrap transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
            >
              {copied ? (
                <Check className="w-3.5 h-3.5 text-emerald-500" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{copied ? t('common.copied') : copyLabel}</span>
            </button>
          )}
        </div>
      </div>

      {showQr && safeUri && (
        <div className="mt-4 flex justify-center p-4 bg-white rounded-xl border border-zinc-200 dark:border-zinc-800 w-fit mx-auto">
          <QRCode title={node.name} value={safeUri} size={164} />
        </div>
      )}

      <details
        className="mt-2"
        onToggle={(e) => setDetailsOpen(e.currentTarget.open)}
      >
        <summary className="py-2 cursor-pointer text-sm font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-zinc-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 rounded">
          {manualLabel}
        </summary>

        {detailsOpen && (
          <div className="mt-3 space-y-3 text-sm">
            <p className="text-sm"><span>{lang === 'fa' ? 'آدرس سرور' : 'Server address'}</span> · <bdi dir="ltr" className="select-all font-mono [overflow-wrap:anywhere]">{node.host}</bdi></p>
            {node.dropbearUnreliable && (
              <p role="status" className="text-xs leading-relaxed text-amber-800 dark:text-amber-300">
                {dropbearClientNotice(node.dropbearCompat, lang)}
              </p>
            )}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs font-mono tabular-nums" dir="ltr">
              {ports
                .filter((p) => p.value)
                .map((p) => (
                  <div
                    key={p.label}
                    className="p-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950"
                  >
                    <span className="text-zinc-600 dark:text-zinc-400 block font-sans">{p.label}</span>
                    <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{p.value}</span>
                    <span dir="auto" className="mt-1 block text-xs font-sans text-zinc-600 dark:text-zinc-400">{p.hint}</span>
                  </div>
                ))}
            </div>

            {safeUri && (
              <div
                className="flex items-center gap-2 p-2.5 rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800"
                dir="ltr"
              >
                <code className="text-xs font-mono text-emerald-700 dark:text-emerald-400 [overflow-wrap:anywhere] select-all flex-1">
                  {safeUri}
                </code>
                <button
                  type="button"
                  aria-label={t('common.copy') + ' URI'}
                  onClick={() => onCopy(safeUri, `uri-${node.id}`, true)}
                  className="h-9 px-2.5 rounded-md bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-xs font-sans font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1 shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>URI</span>
                </button>
              </div>
            )}

            {safeUri && (
              <div
                className="flex items-center gap-2 p-2.5 rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800"
                dir="ltr"
              >
                <code className="text-xs font-mono text-zinc-700 dark:text-zinc-300 [overflow-wrap:anywhere] select-all flex-1">{socksCmd}</code>
                <button
                  type="button"
                  aria-label={t('sub.copyTerminal')}
                  onClick={() => onCopy(socksCmd, `cmd-${node.id}`, true)}
                  className="h-9 px-2.5 rounded-md bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-xs font-sans font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1 shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                >
                  {copiedId === `cmd-${node.id}` ? (
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>SOCKS5</span>
                </button>
              </div>
            )}

            {wsPayload && (
              <div className="p-2.5 rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-zinc-700 dark:text-zinc-200">
                    {t('client.wsPayload')}
                  </span>
                  <button
                    type="button"
                    aria-label={t('client.copyWsPayload')}
                    onClick={() => onCopy(wsPayload, `ws-${node.id}`, true, t('client.wsPayloadCopied'))}
                    className="h-9 px-2.5 rounded-md bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1 shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                  >
                    {copiedId === `ws-${node.id}` ? (
                      <Check className="w-3.5 h-3.5 text-emerald-500" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{t('client.copyWsPayload')}</span>
                  </button>
                </div>
                <code
                  dir="ltr"
                  className="block text-[11px] font-mono text-zinc-600 dark:text-zinc-300 [overflow-wrap:anywhere] leading-relaxed select-all"
                >
                  {wsPayload}
                </code>
              </div>
            )}

            {customConfig && (
              <div className="p-2.5 rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-zinc-700 dark:text-zinc-200">
                    {t('client.customConfig')}
                  </span>
                  <button
                    type="button"
                    aria-label={t('common.copy') + ' ' + t('client.customConfig')}
                    onClick={() => onCopy(customConfig, `cfg-${node.id}`, true)}
                    className="h-9 px-2.5 rounded-md bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1 shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                  >
                    {copiedId === `cfg-${node.id}` ? (
                      <Check className="w-3.5 h-3.5 text-emerald-500" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{t('common.copy')}</span>
                  </button>
                </div>
                <code
                  dir="ltr"
                  className="block text-[11px] font-mono text-zinc-600 dark:text-zinc-300 whitespace-pre-wrap [overflow-wrap:anywhere] leading-relaxed select-all"
                >
                  {customConfig}
                </code>
              </div>
            )}
          </div>
        )}
      </details>
    </article>
  );
}
