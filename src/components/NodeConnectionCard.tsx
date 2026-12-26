import React from 'react';
import QRCode from 'react-qr-code';
import { Check, Copy, FileCode2, QrCode, Terminal, Wifi } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';
import { Card } from './ui/Card';
import { buildSshCommand, buildWebSocketPayload } from '../lib/format';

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
  showStatusBadge?: boolean;
}

/**
 * Shared client-facing node card used identically by both PublicSub (/sub/:token)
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
  showStatusBadge = false,
}: NodeConnectionCardProps) {
  const { t } = useLanguage();
  const safeUri = isActive && sshUri && sshUri.trim().length > 0 ? sshUri : null;
  const wsPayload = isActive && node.wsPort ? buildWebSocketPayload(node.host) : null;
  const customConfig = isActive && node.customConfig?.trim() ? node.customConfig.trim() : null;
  const socksCmd = buildSshCommand(username, node.host, node.sshPort);

  return (
    <Card className={`space-y-4 ${!isActive ? 'opacity-65' : ''}`}>
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-zinc-200 dark:border-zinc-800">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">{node.name}</h3>
            {showStatusBadge && node.status && (
              <span
                className={`text-xs font-medium inline-flex items-center gap-1 ${
                  node.status === 'online'
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                <Wifi className="w-3 h-3" />
                <span>{node.status === 'online' ? t('common.online') : t('common.offline')}</span>
              </span>
            )}
            {showStatusBadge &&
              typeof node.latencyMs === 'number' &&
              node.latencyMs > 0 &&
              node.status === 'online' && (
                <span dir="ltr" className="text-[11px] font-mono tabular-nums text-zinc-400">
                  {node.latencyMs}ms
                </span>
              )}
          </div>
          <p className="text-xs font-mono text-zinc-500 mt-0.5" dir="ltr">
            {node.host} · {node.location}
          </p>
        </div>

        {safeUri && (
          <button
            type="button"
            onClick={onToggleQr}
            className="h-9 px-3.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-800 dark:text-zinc-200 inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
          >
            <QrCode className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>{showQr ? t('client.hideQr') : t('client.showQr')}</span>
          </button>
        )}
      </div>

      {/* Protocol Ports Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs font-mono tabular-nums" dir="ltr">
        <div className="p-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950">
          <span className="text-zinc-500 block">OpenSSH</span>
          <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{node.sshPort}</span>
        </div>
        {node.dropbearPort && (
          <div className="p-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950">
            <span className="text-zinc-500 block">Dropbear</span>
            <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{node.dropbearPort}</span>
          </div>
        )}
        {node.wsPort && (
          <div className="p-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950">
            <span className="text-zinc-500 block">WebSocket</span>
            <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{node.wsPort}</span>
          </div>
        )}
        {node.stunnelPort && (
          <div className="p-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950">
            <span className="text-zinc-500 block">Stunnel TLS</span>
            <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{node.stunnelPort}</span>
          </div>
        )}
        {node.udpgwPort && (
          <div className="p-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950">
            <span className="text-zinc-500 block">UDPGW</span>
            <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{node.udpgwPort}</span>
          </div>
        )}
      </div>

      {/* Active Credentials, QR, SOCKS5, WS Payload & Custom Config */}
      {isActive && (safeUri || wsPayload || customConfig) && (
        <>
          {showQr && safeUri && (
            <div className="flex justify-center p-4 bg-white rounded-xl border border-zinc-200 w-fit mx-auto">
              <QRCode value={safeUri} size={164} />
            </div>
          )}

          <div className="space-y-2">
            {safeUri && (
              <>
                <div
                  className="flex items-center gap-2 p-2.5 rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800"
                  dir="ltr"
                >
                  <code className="text-xs font-mono text-emerald-700 dark:text-emerald-400 truncate flex-1">
                    {safeUri}
                  </code>
                  <button
                    type="button"
                    aria-label={t('common.copy')}
                    onClick={() => onCopy(safeUri, `uri-${node.id}`, true)}
                    className="h-7 px-2.5 rounded-md bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-xs font-sans font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1 shrink-0"
                  >
                    {copiedId === `uri-${node.id}` ? (
                      <Check className="w-3.5 h-3.5 text-emerald-500" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>URI</span>
                  </button>
                </div>

                <div
                  className="flex items-center gap-2 p-2.5 rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800"
                  dir="ltr"
                >
                  <Terminal className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                  <code className="text-xs font-mono text-zinc-700 dark:text-zinc-300 truncate flex-1">
                    {socksCmd}
                  </code>
                  <button
                    type="button"
                    aria-label={t('sub.copyTerminal')}
                    onClick={() => onCopy(socksCmd, `cmd-${node.id}`, true)}
                    className="h-7 px-2.5 rounded-md bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-xs font-sans font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1 shrink-0"
                  >
                    {copiedId === `cmd-${node.id}` ? (
                      <Check className="w-3.5 h-3.5 text-emerald-500" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>SOCKS5</span>
                  </button>
                </div>
              </>
            )}

            {wsPayload && (
              <div className="p-2.5 rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0 flex-wrap">
                    <span className="text-xs font-medium text-zinc-700 dark:text-zinc-200">
                      {t('client.wsPayload')}
                    </span>
                    <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                      {t('client.wsPayloadHint')}
                    </span>
                  </div>
                  <button
                    type="button"
                    aria-label={t('client.copyWsPayload')}
                    onClick={() => onCopy(wsPayload, `ws-${node.id}`, true, t('client.wsPayloadCopied'))}
                    className="h-7 px-2.5 rounded-md bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1 shrink-0"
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
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1.5">
                    <FileCode2 className="w-3.5 h-3.5 text-emerald-500" />
                    <span>{t('client.customConfig')}</span>
                  </span>
                  <button
                    type="button"
                    aria-label={t('common.copy')}
                    onClick={() => onCopy(customConfig, `cfg-${node.id}`, true)}
                    className="h-7 px-2.5 rounded-md bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1 shrink-0"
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
        </>
      )}
    </Card>
  );
}
