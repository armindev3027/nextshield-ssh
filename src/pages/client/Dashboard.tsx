import React, { useEffect, useState } from 'react';
import QRCode from 'react-qr-code';
import { useLanguage } from '../../contexts/LanguageContext';
import { useApp } from '../../contexts/AppContext';
import { useToast } from '../../contexts/ToastContext';
import { Card, ProgressBar } from '../../components/ui/Card';
import { NodeConnectionCard } from '../../components/NodeConnectionCard';
import { ClientAppsHub } from '../../components/ClientAppsHub';
import { copyToClipboard } from '../../lib/clipboard';
import { localizeApiError } from '../../lib/errors';
import {
  buildClientConfigBundle,
  buildSshUri,
  buildSubscriptionCard,
  downloadTextFile,
  formatBytes,
  formatDate,
  getDaysRemaining,
} from '../../lib/format';
import { PlanCurrency } from '../../types';
import {
  Copy,
  Check,
  Shield,
  ShieldCheck,
  Bell,
  ExternalLink,
  QrCode,
  Download,
  RefreshCw,
  KeyRound,
  Link2,
  Link2Off,
  Package,
} from 'lucide-react';

function formatPlanPriceLabel(price: number, currency: PlanCurrency, lang: 'en' | 'fa'): string {
  if (!price || price <= 0) {
    return lang === 'fa' ? 'توافقی / تماس با پشتیبانی' : 'Contact Support';
  }
  const formatted = new Intl.NumberFormat(lang === 'fa' ? 'fa-IR' : 'en-US').format(price);
  if (currency === 'IRT') return lang === 'fa' ? `${formatted} تومان` : `${formatted} IRT`;
  if (currency === 'USD') return `$${formatted} USD`;
  if (currency === 'EUR') return `€${formatted} EUR`;
  return `${formatted} USDT`;
}

export function ClientDashboard() {
  const { t, lang } = useLanguage();
  const {
    clientPortal,
    settings,
    refreshClientPortal,
    toggleMySub,
    rotateMySub,
    rotateMyPassword,
  } = useApp();
  const { notify } = useToast();

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [qrNodeId, setQrNodeId] = useState<number | null>(null);
  const [showSubQr, setShowSubQr] = useState(false);
  const [securityBusy, setSecurityBusy] = useState<string | null>(null);
  const [showPassForm, setShowPassForm] = useState(false);
  const [newTunnelPass, setNewTunnelPass] = useState('');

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

  const { user, servers, announcements, availablePlans = [], renewalUrl = '' } = clientPortal;
  const subEnabled = user.subEnabled !== false;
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
  const brandName =
    lang === 'fa' ? settings.panelNameFa || settings.panelName : settings.panelName;

  const handleDownloadConfig = () => {
    const content = buildClientConfigBundle({
      brandName,
      username: user.username,
      tunnelPassword: isActive ? user.tunnelPassword : null,
      base64FeedUrl,
      nodes: servers.map(srv => ({
        name: srv.name,
        location: srv.location,
        host: srv.ip,
        sshPort: srv.sshPort,
        dropbearPort: srv.enableDropbear ? srv.dropbearPort : null,
        wsPort: srv.enableWs ? srv.wsPort : null,
        stunnelPort: srv.enableStunnel ? srv.stunnelPort : null,
        udpgwPort: user.enableUdpGw && srv.enableUdpGw ? srv.udpgwPort : null,
        customConfig: srv.customConfig,
        sshUri: isActive && user.tunnelPassword ? buildSshUri(user, srv) : null,
      })),
    });
    downloadTextFile(content, `nextshield-${user.username}-config.txt`);
    notify(lang === 'fa' ? 'فایل کانفیگ دانلود شد.' : 'Configuration bundle downloaded.');
  };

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
            <div className="min-w-0">
              <h1 className="text-lg font-bold text-zinc-950 dark:text-zinc-50">{user.name}</h1>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-zinc-500 dark:text-zinc-400 mt-1">
                <span dir="ltr" className="font-mono text-zinc-700 dark:text-zinc-300">
                  {user.username}
                </span>
                {isActive && user.tunnelPassword && (
                  <>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      onClick={() => copyText(user.tunnelPassword, 'pass', true)}
                      title={t('common.copy')}
                      className="inline-flex items-center gap-1 font-mono text-emerald-600 dark:text-emerald-400 hover:underline"
                    >
                      <span className="font-sans text-zinc-500 dark:text-zinc-400">
                        {t('client.tunnelPassword')}:
                      </span>
                      <span dir="ltr">{user.tunnelPassword}</span>
                      {copiedId === 'pass' ? (
                        <Check className="w-3 h-3" />
                      ) : (
                        <Copy className="w-3 h-3 opacity-70" />
                      )}
                    </button>
                  </>
                )}
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">
                  {user.maxConnections > 0
                    ? `${user.maxConnections} ${t('client.maxDevices')}`
                    : `${t('common.unlimited')} ${t('client.maxDevices')}`}
                </span>
                <span aria-hidden="true">·</span>
                <span>{user.groupName || t('client.standardPool')}</span>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              {isActive && (
                <>
                  {subEnabled && (
                    <>
                      <button
                        type="button"
                        onClick={() => copyText(base64FeedUrl, 'feed', true)}
                        className="h-9 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
                      >
                        {copiedId === 'feed' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{t('client.base64Feed')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowSubQr(prev => !prev)}
                        className={`h-9 px-3 rounded-lg border text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors ${
                          showSubQr
                            ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                            : 'border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-zinc-700 dark:text-zinc-200'
                        }`}
                      >
                        <QrCode className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        <span>{t('sub.scanSubQr')}</span>
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => copyText(buildSubscriptionCard(user, servers, lang), 'card', true)}
                    className="h-9 px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
                  >
                    {copiedId === 'card' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{t('client.copyCard')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadConfig}
                    className="h-9 px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
                  >
                    <Download className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                    <span>{t('sub.downloadConfig')}</span>
                  </button>
                </>
              )}
              {subEnabled && (
                <a
                  href={publicSubPageUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="h-9 px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>{t('client.publicSubPage')}</span>
                </a>
              )}
            </div>
          </div>

          {isActive && subEnabled && showSubQr && (
            <div className="p-4 rounded-xl border border-emerald-500/30 bg-emerald-500/5 flex flex-col sm:flex-row items-center gap-4">
              <div className="p-3 bg-white rounded-xl border border-zinc-200 shrink-0">
                <QRCode value={base64FeedUrl} size={148} />
              </div>
              <div className="space-y-2 text-center sm:text-start min-w-0 flex-1">
                <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  {t('sub.scanSubQr')}
                </p>
                <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
                  {t('sub.subQrHint')}
                </p>
                <code
                  dir="ltr"
                  className="block text-[11px] font-mono text-emerald-700 dark:text-emerald-400 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-lg px-2.5 py-1.5 [overflow-wrap:anywhere] select-all"
                >
                  {base64FeedUrl}
                </code>
              </div>
            </div>
          )}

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
            {user.expiryMode === 'unlimited'
              ? '∞'
              : daysRem !== null
              ? Math.max(0, daysRem)
              : user.expiryDays}
          </div>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1.5">
            {user.expiryMode === 'unlimited'
              ? t('sub.unlimitedExpiry')
              : daysRem !== null
              ? t('client.daysLeft')
              : t('client.awaiting')}
          </p>
          <p className="text-xs tabular-nums text-zinc-400 mt-2">
            {user.expiryMode === 'unlimited'
              ? t('common.unlimited')
              : formatDate(user.expiresAt, lang)}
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
            const sshUri = isActive && user.tunnelPassword ? buildSshUri(user, srv) : null;
            const showQr = Boolean(sshUri) && qrNodeId === srv.id;

            return (
              <NodeConnectionCard
                key={srv.id}
                node={{
                  id: srv.id,
                  name: srv.name,
                  location: srv.location,
                  host: srv.ip,
                  status: srv.status,
                  latencyMs: srv.latencyMs,
                  sshPort: srv.sshPort,
                  dropbearPort: srv.enableDropbear ? srv.dropbearPort : null,
                  wsPort: srv.enableWs ? srv.wsPort : null,
                  stunnelPort: srv.enableStunnel ? srv.stunnelPort : null,
                  udpgwPort: user.enableUdpGw && srv.enableUdpGw ? srv.udpgwPort : null,
                  customConfig: srv.customConfig,
                }}
                username={user.username}
                isActive={isActive}
                sshUri={sshUri}
                showQr={showQr}
                onToggleQr={() => setQrNodeId(showQr ? null : srv.id)}
                copiedId={copiedId}
                onCopy={copyText}
                showStatusBadge
              />
            );
          })
        )}
      </div>

      {/* Account Security & Public Link Self-Control */}
      <Card className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-zinc-200 dark:border-zinc-800">
          <div className="flex items-start gap-2.5 min-w-0">
            <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  {lang === 'fa' ? 'امنیت حساب و کنترل لینک اشتراک' : 'Account Security & Subscription Link Control'}
                </h2>
                <span
                  className={`text-[11px] font-medium px-2 py-0.5 rounded-md ${
                    subEnabled
                      ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                      : 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
                  }`}
                >
                  {subEnabled
                    ? lang === 'fa'
                      ? 'لینک عمومی فعال'
                      : 'Public Link Active'
                    : lang === 'fa'
                    ? 'لینک عمومی خاموش (محافظت‌شده)'
                    : 'Public Link Disabled'}
                </span>
              </div>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 leading-relaxed">
                {lang === 'fa'
                  ? 'اگر حس می‌کنید لینک اشتراک شما لو رفته، می‌توانید لینک عمومی را خاموش یا ابطال کنید و رمز اتصال را همراه با قطع همه دستگاه‌های فعال تغییر دهید.'
                  : 'Protect your account anytime: disable or revoke your public subscription URL, or rotate your tunnel password and kick all active devices.'}
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={securityBusy !== null}
            onClick={async () => {
              setSecurityBusy('toggle-sub');
              try {
                const next = await toggleMySub(!subEnabled);
                if (!next) setShowSubQr(false);
                notify(
                  next
                    ? lang === 'fa'
                      ? 'لینک عمومی اشتراک فعال شد.'
                      : 'Public subscription link enabled.'
                    : lang === 'fa'
                    ? 'لینک عمومی اشتراک غیرفعال شد (اتصال VPN شما همچنان فعال می‌ماند).'
                    : 'Public subscription link disabled (your VPN tunnel stays active).'
                );
              } catch (err: any) {
                notify(localizeApiError(err?.message, undefined, lang), 'error');
              } finally {
                setSecurityBusy(null);
              }
            }}
            className="h-9 px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 disabled:opacity-50 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1.5 transition-colors"
          >
            {subEnabled ? (
              <Link2Off className="w-3.5 h-3.5 text-amber-500" />
            ) : (
              <Link2 className="w-3.5 h-3.5 text-emerald-500" />
            )}
            <span>
              {subEnabled
                ? lang === 'fa'
                  ? 'خاموش کردن لینک عمومی'
                  : 'Disable Public Link'
                : lang === 'fa'
                ? 'روشن کردن لینک عمومی'
                : 'Enable Public Link'}
            </span>
          </button>

          <button
            type="button"
            disabled={securityBusy !== null}
            onClick={async () => {
              setSecurityBusy('rotate-sub');
              try {
                await rotateMySub();
                notify(
                  lang === 'fa'
                    ? 'لینک قبلی فوراً باطل شد و لینک اشتراک جدید ساخته شد.'
                    : 'Previous subscription link revoked and replaced with a new one.'
                );
              } catch (err: any) {
                notify(localizeApiError(err?.message, undefined, lang), 'error');
              } finally {
                setSecurityBusy(null);
              }
            }}
            className="h-9 px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 disabled:opacity-50 text-xs font-medium text-amber-600 dark:text-amber-400 inline-flex items-center gap-1.5 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${securityBusy === 'rotate-sub' ? 'animate-spin' : ''}`} />
            <span>
              {lang === 'fa' ? 'ابطال و ساخت لینک جدید' : 'Revoke & Rotate Sub Link'}
            </span>
          </button>

          {isActive && (
            <button
              type="button"
              disabled={securityBusy !== null}
              onClick={() => setShowPassForm(prev => !prev)}
              className={`h-9 px-3 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                showPassForm
                  ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-zinc-700 dark:text-zinc-200'
              }`}
            >
              <KeyRound className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>
                {lang === 'fa' ? 'تغییر رمز اتصال و قطع دستگاه‌ها' : 'Change Password & Kick Devices'}
              </span>
            </button>
          )}
        </div>

        {isActive && showPassForm && (
          <form
            onSubmit={async e => {
              e.preventDefault();
              setSecurityBusy('rotate-pass');
              try {
                const res = await rotateMyPassword(newTunnelPass.trim() || undefined);
                setNewTunnelPass('');
                setShowPassForm(false);
                notify(
                  lang === 'fa'
                    ? `رمز اتصال تغییر کرد (${res.kickedSessions} نشست فعال قطع شد). لطفاً کانفیگ جدید را در برنامه وارد کنید.`
                    : `Tunnel password rotated (${res.kickedSessions} active session(s) kicked). Re-import your config.`
                );
              } catch (err: any) {
                notify(localizeApiError(err?.message, undefined, lang), 'error');
              } finally {
                setSecurityBusy(null);
              }
            }}
            className="p-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 flex flex-col sm:flex-row items-stretch sm:items-end gap-3"
          >
            <div className="flex-1 space-y-1">
              <label htmlFor="client-new-pass" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
                {lang === 'fa'
                  ? 'رمز اتصال جدید (خالی بگذارید تا خودکار تولید شود)'
                  : 'New Tunnel Password (leave blank to auto-generate)'}
              </label>
              <input
                id="client-new-pass"
                type="text"
                dir="ltr"
                value={newTunnelPass}
                onChange={e => setNewTunnelPass(e.target.value)}
                placeholder={lang === 'fa' ? 'حداقل ۴ کاراکتر انگلیسی بدون فاصله' : '4-64 visible ASCII chars'}
                className="w-full h-9.5 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-xs font-mono"
              />
            </div>
            <button
              type="submit"
              disabled={securityBusy !== null}
              className="h-9.5 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Shield className="w-3.5 h-3.5" />
              <span>{lang === 'fa' ? 'اعمال رمز جدید و قطع دستگاه‌ها' : 'Rotate & Kick Sessions'}</span>
            </button>
          </form>
        )}
      </Card>

      {/* Renewal & Upgrade Plans Catalog (ready for self-service renew & purchase) */}
      {availablePlans.length > 0 && (
        <Card className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-zinc-200 dark:border-zinc-800">
            <div className="flex items-start gap-2.5">
              <Package className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              <div>
                <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  {lang === 'fa' ? 'بسته‌های اشتراک و تمدید' : 'Available Plans & Renewal'}
                </h2>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                  {lang === 'fa'
                    ? 'برای تمدید یا ارتقای اکانت خود، بسته دلخواه را انتخاب کنید.'
                    : 'Choose a plan below to renew or upgrade your subscription.'}
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {availablePlans.map(plan => {
              const quotaText =
                plan.quotaBytes > 0 ? formatBytes(plan.quotaBytes) : t('common.unlimited');
              const expiryText =
                plan.expiryMode === 'unlimited'
                  ? `${t('sub.unlimitedExpiry')} (∞)`
                  : `${plan.expiryDays} ${t('common.days')}`;
              const devicesText =
                plan.maxConnections > 0
                  ? `${plan.maxConnections} ${lang === 'fa' ? 'دستگاه' : 'devices'}`
                  : `${t('common.unlimited')} (∞)`;

              return (
                <div
                  key={plan.id}
                  className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/70 flex flex-col justify-between gap-3.5"
                >
                  <div className="space-y-2">
                    <div>
                      <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                        {plan.name}
                      </h3>
                      <p className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 mt-0.5 tabular-nums">
                        {formatPlanPriceLabel(plan.price, plan.currency, lang)}
                      </p>
                    </div>
                    {plan.description && (
                      <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
                        {plan.description}
                      </p>
                    )}
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-600 dark:text-zinc-300 pt-1">
                      <span className="px-2 py-0.5 rounded bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 tabular-nums">
                        {quotaText}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 tabular-nums">
                        {expiryText}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 tabular-nums">
                        {devicesText}
                      </span>
                    </div>
                  </div>

                  {renewalUrl ? (
                    <a
                      href={renewalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="h-8.5 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors"
                    >
                      <span>{lang === 'fa' ? 'درخواست تمدید / خرید' : 'Request Renewal / Buy'}</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        const msg =
                          lang === 'fa'
                            ? `درخواست تمدید/ارتقا — نام کاربری: ${user.username} | بسته: ${plan.name}`
                            : `Renewal request — Username: ${user.username} | Plan: ${plan.name}`;
                        void copyText(
                          msg,
                          `renew-${plan.id}`,
                          false,
                          lang === 'fa'
                            ? 'متن درخواست تمدید کپی شد؛ آن را برای پشتیبانی ارسال کنید.'
                            : 'Renewal request text copied — send it to your administrator.'
                        );
                      }}
                      className="h-8.5 px-3 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center justify-center gap-1.5 transition-colors"
                    >
                      {copiedId === `renew-${plan.id}` ? (
                        <Check className="w-3.5 h-3.5 text-emerald-500" />
                      ) : (
                        <Copy className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      )}
                      <span>{lang === 'fa' ? 'کپی درخواست تمدید' : 'Copy Renewal Request'}</span>
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {/* Client Apps & Quick Setup Hub */}
      <ClientAppsHub
        isActive={isActive}
        base64FeedUrl={subEnabled ? base64FeedUrl : ''}
        subscriptionLabel={`${brandName} (${user.username})`}
        onDownloadConfig={handleDownloadConfig}
      />
    </div>
  );
}
