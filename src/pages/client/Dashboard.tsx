import React, { useEffect, useState } from 'react';
import { useLanguage } from '../../contexts/LanguageContext';
import { useApp } from '../../contexts/AppContext';
import { useToast } from '../../contexts/ToastContext';
import { Card, ProgressBar } from '../../components/ui/Card';
import { copyToClipboard } from '../../lib/clipboard';
import {
  buildSshUri,
  buildSubscriptionCard,
  buildWebSocketPayload,
  formatBytes,
  formatDate,
  getDaysRemaining,
} from '../../lib/format';
import QRCode from 'react-qr-code';
import { Copy, Check, QrCode, Shield, Bell, ExternalLink } from 'lucide-react';

const CLIENT_APPS = [
  { name: 'NetMod (Windows / Android)', url: 'https://github.com/NetMod-App' },
  { name: 'NapsternetV (iOS / Android)', url: 'https://napsternetv.com' },
  { name: 'HTTP Custom (Android)', url: 'https://play.google.com/store/apps/details?id=xyz.easypro.httpcustom' },
  { name: 'Termius (Desktop / Mobile)', url: 'https://termius.com' },
];

export function ClientDashboard() {
  const { t, lang } = useLanguage();
  const { clientPortal, refreshClientPortal } = useApp();
  const { notify } = useToast();

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [qrNodeId, setQrNodeId] = useState<number | null>(null);

  useEffect(() => {
    if (!clientPortal) {
      void refreshClientPortal();
    }
  }, [clientPortal, refreshClientPortal]);

  if (!clientPortal) {
    return (
      <div className="space-y-4 animate-pulse">
        <div className="h-28 rounded-xl bg-zinc-100 dark:bg-zinc-900" />
        <div className="h-56 rounded-xl bg-zinc-100 dark:bg-zinc-900" />
      </div>
    );
  }

  const { user, servers, announcements } = clientPortal;
  const daysRem = getDaysRemaining(user.expiresAt);
  const isActive = user.status === 'active';
  const usedGb = Number((user.usedBytes / (1024 * 1024 * 1024)).toFixed(2));
  const quotaGb = Number((user.quotaBytes / (1024 * 1024 * 1024)).toFixed(1));

  const copyText = async (text: string, id: string, sensitive = false, toastMessage?: string) => {
    if (sensitive && !isActive) {
      notify(t('client.copyInactiveDenied'), 'error');
      return;
    }
    const ok = await copyToClipboard(text);
    if (!ok) {
      notify(t('common.copyFailed'), 'error');
      return;
    }
    setCopiedId(id);
    notify(toastMessage || t('common.copied'));
    setTimeout(() => setCopiedId(null), 1800);
  };

  const publicSubPageUrl = `${window.location.origin}/sub/${user.subToken}`;
  const base64FeedUrl = `${window.location.origin}/api/users/sub/${user.subToken}?format=base64`;

  return (
    <div className="space-y-6">
      {!isActive && (
        <div className="p-4 rounded-xl border border-rose-500/30 bg-rose-500/10 flex items-center gap-3 text-sm text-rose-700 dark:text-rose-300">
          <Shield className="w-5 h-5 shrink-0" />
          <span>
            {user.status === 'expired'
              ? lang === 'fa'
                ? 'اعتبار اشتراک شما به پایان رسیده است. برای تمدید با پشتیبانی تماس بگیرید.'
                : 'Your subscription has expired. Please contact your administrator to renew.'
              : user.status === 'quota_exceeded'
              ? lang === 'fa'
                ? 'حجم مجاز اشتراک شما به پایان رسیده است.'
                : 'Your bandwidth quota has been reached.'
              : lang === 'fa'
              ? 'حساب شما به صورت موقت غیرفعال شده است.'
              : 'Your account is currently suspended.'}
          </span>
        </div>
      )}

      {announcements.length > 0 && (
        <div className="space-y-3">
          {announcements.map(ann => (
            <Card key={ann.id} className="p-4 flex items-start gap-3">
              <Bell
                className={`w-4 h-4 shrink-0 mt-0.5 ${
                  ann.type === 'danger'
                    ? 'text-rose-500'
                    : ann.type === 'warning'
                    ? 'text-amber-500'
                    : 'text-emerald-600 dark:text-emerald-400'
                }`}
              />
              <div>
                <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{ann.title}</h3>
                <p className="text-xs text-zinc-600 dark:text-zinc-400 mt-1 leading-relaxed">{ann.message}</p>
              </div>
            </Card>
          ))}
        </div>
      )}

      {/* Account Summary */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
        <Card className="md:col-span-2 flex flex-col justify-between space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="text-lg font-bold text-zinc-950 dark:text-zinc-50">{user.name}</h1>
              <p className="text-xs font-mono text-zinc-500 dark:text-zinc-400 mt-1" dir="ltr">
                {user.username} · {user.maxConnections} {t('client.maxDevices')} ·{' '}
                {user.groupName || t('client.standardPool')}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              {isActive && (
                <>
                  <button
                    type="button"
                    onClick={() => copyText(buildSubscriptionCard(user, servers, lang), 'card', true)}
                    className="h-9 px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
                  >
                    {copiedId === 'card' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{t('client.copyCard')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => copyText(base64FeedUrl, 'feed', true)}
                    className="h-9 px-3.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
                  >
                    {copiedId === 'feed' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{t('client.base64Feed')}</span>
                  </button>
                </>
              )}
              <a
                href={publicSubPageUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="h-9 px-3.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>{t('client.publicSubPage')}</span>
              </a>
            </div>
          </div>

          <ProgressBar
            label={t('client.usage')}
            value={usedGb}
            max={quotaGb > 0 ? quotaGb : Math.max(1, usedGb)}
            secondaryLabel={
              user.quotaBytes > 0
                ? `${formatBytes(user.usedBytes)} / ${formatBytes(user.quotaBytes)}`
                : `${formatBytes(user.usedBytes)} / ${t('common.unlimited')}`
            }
          />
        </Card>

        <Card className="flex flex-col justify-center items-center text-center">
          <div className="text-3xl font-bold font-mono tabular-nums text-zinc-950 dark:text-zinc-50">
            {daysRem !== null ? Math.max(0, daysRem) : user.expiryDays}
          </div>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1.5">
            {daysRem !== null ? t('client.daysLeft') : t('client.awaiting')}
          </p>
          <p className="text-xs tabular-nums text-zinc-400 mt-2">
            {formatDate(user.expiresAt, lang)}
          </p>
        </Card>
      </div>

      {/* Assigned Servers & Connection Details */}
      <div className="space-y-4">
        <h2 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
          {t('client.nodes')} ({servers.length})
        </h2>

        {servers.length === 0 ? (
          <Card className="py-10 text-center text-sm text-zinc-500">
            {lang === 'fa' ? 'هنوز هیچ سروری برای اشتراک شما تعریف نشده است.' : 'No servers assigned yet.'}
          </Card>
        ) : (
          servers.map(srv => {
            const sshCmd = `ssh -D 1080 -N -p ${srv.sshPort} ${user.username}@${srv.ip}`;
            const sshUri = isActive ? buildSshUri(user, srv) : '';
            const wsPayload = isActive && srv.enableWs && srv.wsPort ? buildWebSocketPayload(srv.ip) : null;
            const showQr = isActive && qrNodeId === srv.id;

            return (
              <Card key={srv.id} className={`space-y-5 ${!isActive ? 'opacity-60' : ''}`}>
                <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-zinc-200 dark:border-zinc-800">
                  <div>
                    <h3 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
                      {srv.name}
                    </h3>
                    <p className="text-xs font-mono text-zinc-500 mt-0.5" dir="ltr">
                      {srv.ip} · {srv.location}
                    </p>
                  </div>

                  {isActive && (
                    <button
                      type="button"
                      onClick={() => setQrNodeId(showQr ? null : srv.id)}
                      className="h-9 px-3.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-800 dark:text-zinc-200 inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
                    >
                      <QrCode className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      <span>{showQr ? t('client.hideQr') : t('client.showQr')}</span>
                    </button>
                  )}
                </div>

                {/* Ports Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs font-mono tabular-nums" dir="ltr">
                  <div className="p-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950">
                    <span className="text-zinc-500 block">OpenSSH</span>
                    <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">:{srv.sshPort}</span>
                  </div>
                  {srv.enableDropbear && (
                    <div className="p-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950">
                      <span className="text-zinc-500 block">Dropbear</span>
                      <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">:{srv.dropbearPort}</span>
                    </div>
                  )}
                  {srv.enableWs && (
                    <div className="p-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950">
                      <span className="text-zinc-500 block">WebSocket</span>
                      <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">:{srv.wsPort}</span>
                    </div>
                  )}
                  {srv.enableStunnel && (
                    <div className="p-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950">
                      <span className="text-zinc-500 block">Stunnel TLS</span>
                      <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">:{srv.stunnelPort}</span>
                    </div>
                  )}
                  {user.enableUdpGw && srv.enableUdpGw && (
                    <div className="p-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950">
                      <span className="text-zinc-500 block">UDPGW</span>
                      <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">:{srv.udpgwPort}</span>
                    </div>
                  )}
                </div>

                {isActive && (
                  <>
                    {showQr && (
                      <div className="flex justify-center p-4 bg-white rounded-xl border border-zinc-200 w-fit mx-auto">
                        <QRCode value={sshUri} size={160} />
                      </div>
                    )}

                    <div className="space-y-2.5">
                      <div className="flex items-center gap-2 p-2.5 rounded-lg bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800" dir="ltr">
                        <code className="text-xs font-mono text-emerald-700 dark:text-emerald-400 truncate flex-1">
                          {sshUri}
                        </code>
                        <button
                          type="button"
                          aria-label={t('common.copy')}
                          onClick={() => copyText(sshUri, `uri-${srv.id}`, true)}
                          className="p-1.5 rounded bg-zinc-100 dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 shrink-0"
                        >
                          {copiedId === `uri-${srv.id}` ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        </button>
                      </div>

                      <div className="flex items-center gap-2 p-2.5 rounded-lg bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800" dir="ltr">
                        <code className="text-xs font-mono text-zinc-700 dark:text-zinc-300 truncate flex-1">
                          {sshCmd}
                        </code>
                        <button
                          type="button"
                          aria-label={t('sub.copyTerminal')}
                          onClick={() => copyText(sshCmd, `cmd-${srv.id}`, true)}
                          className="p-1.5 rounded bg-zinc-100 dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 shrink-0"
                        >
                          {copiedId === `cmd-${srv.id}` ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        </button>
                      </div>

                      {wsPayload && (
                        <div className="p-2.5 rounded-lg bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 space-y-1.5">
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
                              onClick={() => copyText(wsPayload, `ws-${srv.id}`, true, t('client.wsPayloadCopied'))}
                              className="h-7 px-2.5 rounded-md bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1 shrink-0"
                            >
                              {copiedId === `ws-${srv.id}` ? (
                                <Check className="w-3.5 h-3.5 text-emerald-500" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                              <span>{t('client.copyWsPayload')}</span>
                            </button>
                          </div>
                          <code
                            dir="ltr"
                            className="block text-[11px] font-mono text-zinc-600 dark:text-zinc-300 break-all leading-relaxed select-all"
                          >
                            {wsPayload}
                          </code>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </Card>
            );
          })
        )}
      </div>

      {/* Recommended SSH Clients */}
      <Card className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            {t('client.appsTitle')}
          </h3>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">{t('client.appsDesc')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {CLIENT_APPS.map(app => (
            <a
              key={app.name}
              href={app.url}
              target="_blank"
              rel="noopener noreferrer"
              className="h-8 px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <span>{app.name}</span>
              <ExternalLink className="w-3 h-3 text-zinc-400" />
            </a>
          ))}
        </div>
      </Card>
    </div>
  );
}
