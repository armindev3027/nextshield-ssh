import React, { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import QRCode from 'react-qr-code';
import { useLanguage } from '../contexts/LanguageContext';
import { useTheme } from '../contexts/ThemeContext';
import { useToast } from '../contexts/ToastContext';
import { applyPrimaryPalette, useApp } from '../contexts/AppContext';
import { apiRequest } from '../lib/api';
import { copyToClipboard } from '../lib/clipboard';
import { buildSshUri, buildWebSocketPayload, formatBytes, formatDate, getDaysRemaining } from '../lib/format';
import { Card, ProgressBar } from '../components/ui/Card';
import { PublicSubscriptionPayload } from '../types';
import subBackdrop from '../assets/images/nexus_sub_backdrop_1796674811160.jpg';
import {
  Shield,
  Copy,
  Check,
  QrCode,
  Bell,
  Sun,
  Moon,
  Languages,
  Terminal,
  Smartphone,
  Laptop,
  Link2,
  AlertTriangle,
  Wifi,
} from 'lucide-react';

type OsGuideTab = 'android' | 'ios' | 'desktop';

export function PublicSub() {
  const { token } = useParams<{ token: string }>();
  const { t, lang, toggleLanguage } = useLanguage();
  const { theme, toggleTheme } = useTheme();
  const { notify } = useToast();
  const { settings } = useApp();

  const [data, setData] = useState<PublicSubscriptionPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [imgFailed, setImgFailed] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [qrNodeId, setQrNodeId] = useState<number | null>(null);
  const [osTab, setOsTab] = useState<OsGuideTab>('android');

  // Ensure public subscription tokens are never indexed by search engines
  useEffect(() => {
    let meta = document.querySelector('meta[name="robots"]');
    const created = !meta;
    const prevContent = meta?.getAttribute('content') || '';
    if (!meta) {
      meta = document.createElement('meta');
      meta.setAttribute('name', 'robots');
      document.head.appendChild(meta);
    }
    meta.setAttribute('content', 'noindex, nofollow');
    return () => {
      if (created && meta?.parentNode) {
        meta.parentNode.removeChild(meta);
      } else if (meta && prevContent) {
        meta.setAttribute('content', prevContent);
      }
    };
  }, []);

  useEffect(() => {
    if (!token) {
      setError('Invalid token');
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    apiRequest<PublicSubscriptionPayload>(`/api/users/sub/${encodeURIComponent(token)}`, {
      skipAuth: true,
      silent: true,
    })
      .then(payload => {
        if (!cancelled) {
          setData(payload);
          if (payload.nodes.length === 1 && payload.status === 'active') {
            setQrNodeId(payload.nodes[0].id);
          }
        }
      })
      .catch(err => {
        if (!cancelled) {
          setError(err?.message || 'Not found');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [token]);

  const accentColor = data?.branding?.primaryColor || settings.primaryColor || '#10b981';

  useEffect(() => {
    applyPrimaryPalette(accentColor);
  }, [accentColor]);

  const copyText = async (text: string, id: string, sensitive = false, toastMessage?: string) => {
    if (sensitive && data?.status !== 'active') {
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
    window.setTimeout(() => setCopiedId(null), 1800);
  };

  const resolveNodeSshUri = (
    payload: Pick<PublicSubscriptionPayload, 'status' | 'username' | 'tunnelPassword'>,
    node: PublicSubscriptionPayload['nodes'][number]
  ): string | null => {
    if (payload.status !== 'active' || !node.sshUri) return null;
    if (payload.tunnelPassword !== null) {
      return buildSshUri(
        { username: payload.username, tunnelPassword: payload.tunnelPassword },
        { ip: node.host, sshPort: node.sshPort, name: node.name }
      );
    }
    return node.sshUri;
  };

  const base64FeedUrl = token
    ? `${window.location.origin}/api/users/sub/${encodeURIComponent(token)}?format=base64`
    : '';

  const buildPlainCredentialsCard = (payload: PublicSubscriptionPayload) => {
    const quotaText =
      payload.quotaBytes > 0
        ? `${formatBytes(payload.usedBytes)} / ${formatBytes(payload.quotaBytes)}`
        : `${formatBytes(payload.usedBytes)} / ${t('common.unlimited')}`;
    const header =
      lang === 'fa'
        ? [
            `مشخصات اشتراک ${payload.branding.panelNameFa || payload.branding.panelName}`,
            `نام: ${payload.name}`,
            `نام کاربری: ${payload.username}`,
            payload.tunnelPassword ? `رمز اتصال: ${payload.tunnelPassword}` : '',
            `حجم: ${quotaText}`,
            `انقضا: ${formatDate(payload.expiresAt, 'fa')}`,
            `حداکثر دستگاه: ${payload.maxConnections}`,
            '',
            'سرورها:',
          ]
        : [
            `${payload.branding.panelName} Subscription`,
            `Name: ${payload.name}`,
            `Username: ${payload.username}`,
            payload.tunnelPassword ? `Password: ${payload.tunnelPassword}` : '',
            `Quota: ${quotaText}`,
            `Expires: ${formatDate(payload.expiresAt, 'en')}`,
            `Max Devices: ${payload.maxConnections}`,
            '',
            'Nodes:',
          ];

    const nodeLines = payload.nodes.map(n => {
      const ports = [
        `SSH:${n.sshPort}`,
        n.dropbearPort ? `Dropbear:${n.dropbearPort}` : '',
        n.wsPort ? `WS:${n.wsPort}` : '',
        n.stunnelPort ? `TLS:${n.stunnelPort}` : '',
        n.udpgwPort ? `UDPGW:${n.udpgwPort}` : '',
      ]
        .filter(Boolean)
        .join(' | ');
      const nodeSshUri = resolveNodeSshUri(payload, n);
      return `- ${n.name} (${n.host}) -> ${ports}${nodeSshUri ? `\n  ${nodeSshUri}` : ''}`;
    });

    return [...header.filter(Boolean), ...nodeLines].join('\n');
  };

  const statusMeta = (status: PublicSubscriptionPayload['status']) => {
    switch (status) {
      case 'active':
        return { label: t('common.active'), cls: 'text-emerald-600 dark:text-emerald-400' };
      case 'expired':
        return { label: t('common.expired'), cls: 'text-rose-600 dark:text-rose-400' };
      case 'quota_exceeded':
        return { label: t('common.quotaExceeded'), cls: 'text-amber-600 dark:text-amber-400' };
      default:
        return { label: t('common.disabled'), cls: 'text-zinc-500 dark:text-zinc-400' };
    }
  };

  const brandName = data
    ? lang === 'fa'
      ? data.branding.panelNameFa || data.branding.panelName
      : data.branding.panelName
    : lang === 'fa'
    ? 'نکست‌شیلد SSH'
    : 'NextShield SSH';

  const brandSubtitle = data
    ? lang === 'fa'
      ? data.branding.panelSubtitleFa || data.branding.panelSubtitle
      : data.branding.panelSubtitle
    : t('sub.title');

  return (
    <div
      className="min-h-screen bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100"
      style={{ '--accent-color': accentColor } as React.CSSProperties}
    >
      {/* Architectural Header Banner */}
      <header className="relative overflow-hidden border-b border-zinc-200 dark:border-zinc-800 bg-zinc-950 text-zinc-50">
        {!imgFailed && (
          <img
            src={subBackdrop}
            alt=""
            aria-hidden="true"
            onError={() => setImgFailed(true)}
            className="absolute inset-0 w-full h-full object-cover opacity-35"
          />
        )}
        <div
          className="absolute inset-0 bg-gradient-to-b from-zinc-950/60 via-zinc-950/75 to-zinc-950"
          aria-hidden="true"
        />

        <div className="relative max-w-4xl mx-auto px-4 sm:px-6 py-6 sm:py-8">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 flex items-center justify-center shrink-0">
                <Shield className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <p className="text-base sm:text-lg font-bold tracking-tight text-white truncate">
                  {brandName}
                </p>
                <p className="text-xs text-zinc-400 truncate">{brandSubtitle}</p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={toggleLanguage}
                aria-label={t('common.switchLanguage')}
                className="h-9 px-3 rounded-lg border border-zinc-700/80 bg-zinc-900/70 hover:bg-zinc-800 text-zinc-200 text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
              >
                <Languages className="w-3.5 h-3.5" />
                <span>{lang === 'fa' ? 'EN' : 'فا'}</span>
              </button>
              <button
                type="button"
                onClick={toggleTheme}
                aria-label={theme === 'dark' ? t('common.lightMode') : t('common.darkMode')}
                title={theme === 'dark' ? t('common.lightMode') : t('common.darkMode')}
                className="w-9 h-9 rounded-lg border border-zinc-700/80 bg-zinc-900/70 hover:bg-zinc-800 text-zinc-200 inline-flex items-center justify-center transition-colors"
              >
                {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              </button>
            </div>
          </div>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
        {loading ? (
          <div className="space-y-4 animate-pulse">
            <div className="h-36 rounded-xl bg-zinc-200/70 dark:bg-zinc-900" />
            <div className="h-56 rounded-xl bg-zinc-200/70 dark:bg-zinc-900" />
          </div>
        ) : error || !data ? (
          <Card className="py-14 text-center space-y-3">
            <AlertTriangle className="w-8 h-8 text-amber-500 mx-auto" />
            <h1 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
              {t('sub.notFound')}
            </h1>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-sm mx-auto">
              {lang === 'fa'
                ? 'لطفاً از مدیر سرویس خود لینک اشتراک جدید دریافت کنید.'
                : 'Please request a valid subscription URL from your service administrator.'}
            </p>
          </Card>
        ) : (
          <>
            {/* Inactive Status Warning */}
            {data.status !== 'active' && (
              <div className="p-4 rounded-xl border border-rose-500/30 bg-rose-500/10 flex items-start gap-3 text-sm text-rose-700 dark:text-rose-300">
                <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
                <span className="leading-relaxed">{t('sub.inactiveBanner')}</span>
              </div>
            )}

            {/* Announcements */}
            {data.announcements.length > 0 && (
              <div className="space-y-2.5">
                {data.announcements.map(ann => (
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
                      <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                        {ann.title}
                      </h2>
                      <p className="text-xs text-zinc-600 dark:text-zinc-400 mt-1 leading-relaxed">
                        {ann.message}
                      </p>
                    </div>
                  </Card>
                ))}
              </div>
            )}

            {/* Account Metrics & 1-Click Actions */}
            {(() => {
              const isActive = data.status === 'active';
              const meta = statusMeta(data.status);
              const daysRem = getDaysRemaining(data.expiresAt);
              const usedGb = Number((data.usedBytes / (1024 * 1024 * 1024)).toFixed(2));
              const quotaGb = Number((data.quotaBytes / (1024 * 1024 * 1024)).toFixed(1));

              return (
                <>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <Card className="md:col-span-2 flex flex-col justify-between space-y-5">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2.5 flex-wrap">
                            <h1 className="text-lg font-bold tracking-tight text-zinc-950 dark:text-zinc-50">
                              {data.name}
                            </h1>
                            <span className={`text-xs font-semibold ${meta.cls}`}>
                              {meta.label}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-zinc-500 dark:text-zinc-400 mt-1">
                            <span dir="ltr" className="font-mono text-zinc-700 dark:text-zinc-300">
                              {data.username}
                            </span>
                            {isActive && data.tunnelPassword && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span dir="ltr" className="font-mono text-emerald-600 dark:text-emerald-400">
                                  {data.tunnelPassword}
                                </span>
                              </>
                            )}
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">
                              {t('sub.activeDevices')}: {data.activeSessions}/{data.maxConnections}
                            </span>
                          </div>
                        </div>

                        {isActive && (
                          <div className="grid grid-cols-1 sm:flex sm:items-center gap-2 w-full sm:w-auto">
                            <button
                              type="button"
                              onClick={() => copyText(base64FeedUrl, 'feed', true)}
                              className="h-9 px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
                            >
                              {copiedId === 'feed' ? <Check className="w-3.5 h-3.5" /> : <Link2 className="w-3.5 h-3.5" />}
                              <span>{t('sub.copyFeed')}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => copyText(buildPlainCredentialsCard(data), 'card', true)}
                              className="h-9 px-3.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
                            >
                              {copiedId === 'card' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                              <span>{t('sub.copyCard')}</span>
                            </button>
                          </div>
                        )}
                      </div>

                      <ProgressBar
                        label={t('client.usage')}
                        value={usedGb}
                        max={quotaGb > 0 ? quotaGb : Math.max(1, usedGb)}
                        secondaryLabel={
                          data.quotaBytes > 0
                            ? `${formatBytes(data.usedBytes)} / ${formatBytes(data.quotaBytes)}`
                            : `${formatBytes(data.usedBytes)} / ${t('common.unlimited')}`
                        }
                      />
                    </Card>

                    <Card className="flex flex-col justify-center items-center text-center py-6">
                      <div className="text-3xl font-bold font-mono tabular-nums text-zinc-950 dark:text-zinc-50">
                        {daysRem !== null ? Math.max(0, daysRem) : data.expiryDays}
                      </div>
                      <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1.5">
                        {daysRem !== null ? t('client.daysLeft') : t('client.awaiting')}
                      </p>
                      <p className="text-xs tabular-nums text-zinc-400 mt-2">
                        {data.expiresAt
                          ? formatDate(data.expiresAt, lang)
                          : `${data.expiryDays} ${t('common.days')}`}
                      </p>
                    </Card>
                  </div>

                  {/* Assigned Nodes */}
                  <section className="space-y-3.5">
                    <div className="flex items-center justify-between">
                      <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                        {t('client.nodes')} ({data.nodes.length})
                      </h2>
                      <span className="text-xs text-zinc-500 dark:text-zinc-400">
                        SSH · Dropbear · WS · TLS · UDPGW
                      </span>
                    </div>

                    {data.nodes.length === 0 ? (
                      <Card className="py-10 text-center text-sm text-zinc-500">
                        {lang === 'fa'
                          ? 'هنوز هیچ نودی به اشتراک شما متصل نشده است.'
                          : 'No nodes are currently assigned to this subscription.'}
                      </Card>
                    ) : (
                      <div className="space-y-4">
                        {data.nodes.map(node => {
                          const sshUri = resolveNodeSshUri(data, node);
                          const wsPayload = isActive && node.wsPort ? buildWebSocketPayload(node.host) : null;
                          const showQr = Boolean(sshUri) && qrNodeId === node.id;
                          const socksCmd = `ssh -N -D 1080 -p ${node.sshPort} ${data.username}@${node.host}`;

                          return (
                            <Card key={node.id} className="space-y-4">
                              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-zinc-200 dark:border-zinc-800">
                                <div className="min-w-0">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <h3 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
                                      {node.name}
                                    </h3>
                                    <span
                                      className={`text-xs font-medium inline-flex items-center gap-1 ${
                                        node.status === 'online'
                                          ? 'text-emerald-600 dark:text-emerald-400'
                                          : 'text-rose-600 dark:text-rose-400'
                                      }`}
                                    >
                                      <Wifi className="w-3 h-3" />
                                      <span>
                                        {node.status === 'online' ? t('common.online') : t('common.offline')}
                                      </span>
                                    </span>
                                    {node.latencyMs > 0 && node.status === 'online' && (
                                      <span dir="ltr" className="text-[11px] font-mono tabular-nums text-zinc-400">
                                        {node.latencyMs}ms
                                      </span>
                                    )}
                                  </div>
                                  <p className="text-xs font-mono text-zinc-500 mt-0.5" dir="ltr">
                                    {node.host} · {node.location}
                                  </p>
                                </div>

                                {isActive && sshUri && (
                                  <button
                                    type="button"
                                    onClick={() => setQrNodeId(showQr ? null : node.id)}
                                    className="h-9 px-3.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-800 dark:text-zinc-200 inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                                  >
                                    <QrCode className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                                    <span>{showQr ? t('client.hideQr') : t('client.showQr')}</span>
                                  </button>
                                )}
                              </div>

                              {/* Protocol Ports */}
                              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs font-mono tabular-nums" dir="ltr">
                                <div className="p-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950">
                                  <span className="text-zinc-500 block">OpenSSH</span>
                                  <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">:{node.sshPort}</span>
                                </div>
                                {node.dropbearPort && (
                                  <div className="p-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950">
                                    <span className="text-zinc-500 block">Dropbear</span>
                                    <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">:{node.dropbearPort}</span>
                                  </div>
                                )}
                                {node.wsPort && (
                                  <div className="p-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950">
                                    <span className="text-zinc-500 block">WebSocket</span>
                                    <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">:{node.wsPort}</span>
                                  </div>
                                )}
                                {node.stunnelPort && (
                                  <div className="p-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950">
                                    <span className="text-zinc-500 block">Stunnel TLS</span>
                                    <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">:{node.stunnelPort}</span>
                                  </div>
                                )}
                                {node.udpgwPort && (
                                  <div className="p-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950">
                                    <span className="text-zinc-500 block">UDPGW</span>
                                    <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">:{node.udpgwPort}</span>
                                  </div>
                                )}
                              </div>

                              {/* Active Credentials & QR */}
                              {isActive && (sshUri || wsPayload) && (
                                <>
                                  {showQr && sshUri && (
                                    <div className="flex justify-center p-4 bg-white rounded-xl border border-zinc-200 w-fit mx-auto">
                                      <QRCode value={sshUri} size={168} />
                                    </div>
                                  )}

                                  <div className="space-y-2">
                                    {sshUri && (
                                      <>
                                        <div className="flex items-center gap-2 p-2.5 rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800" dir="ltr">
                                          <code className="text-xs font-mono text-emerald-700 dark:text-emerald-400 truncate flex-1">
                                            {sshUri}
                                          </code>
                                          <button
                                            type="button"
                                            aria-label={t('common.copy')}
                                            onClick={() => copyText(sshUri, `uri-${node.id}`, true)}
                                            className="h-7 px-2.5 rounded-md bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-xs font-sans font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1 shrink-0"
                                          >
                                            {copiedId === `uri-${node.id}` ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                                            <span>URI</span>
                                          </button>
                                        </div>

                                        <div className="flex items-center gap-2 p-2.5 rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800" dir="ltr">
                                          <Terminal className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                                          <code className="text-xs font-mono text-zinc-700 dark:text-zinc-300 truncate flex-1">
                                            {socksCmd}
                                          </code>
                                          <button
                                            type="button"
                                            aria-label={t('sub.copyTerminal')}
                                            onClick={() => copyText(socksCmd, `cmd-${node.id}`, true)}
                                            className="h-7 px-2.5 rounded-md bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-xs font-sans font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1 shrink-0"
                                          >
                                            {copiedId === `cmd-${node.id}` ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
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
                                            onClick={() => copyText(wsPayload, `ws-${node.id}`, true, t('client.wsPayloadCopied'))}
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
                        })}
                      </div>
                    )}
                  </section>

                  {/* Quick OS Setup Guide */}
                  <Card className="space-y-4">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-zinc-200 dark:border-zinc-800">
                      <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                        {t('sub.guideTitle')}
                      </h2>
                      <div className="flex items-center gap-1 p-1 rounded-lg bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
                        {([
                          { key: 'android' as const, label: 'Android', icon: Smartphone },
                          { key: 'ios' as const, label: 'iOS', icon: Smartphone },
                          { key: 'desktop' as const, label: 'Windows / macOS', icon: Laptop },
                        ]).map(item => {
                          const Icon = item.icon;
                          const active = osTab === item.key;
                          return (
                            <button
                              key={item.key}
                              type="button"
                              onClick={() => setOsTab(item.key)}
                              className={`px-3 py-1 rounded-md text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                                active
                                  ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-zinc-50 shadow-2xs'
                                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100'
                              }`}
                            >
                              <Icon className="w-3.5 h-3.5" />
                              <span>{item.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {osTab === 'android' && (
                      <ol className="text-xs text-zinc-600 dark:text-zinc-300 space-y-2 list-decimal list-inside leading-relaxed">
                        {lang === 'fa' ? (
                          <>
                            <li>اپلیکیشن <strong>NetMod Syna</strong> یا <strong>HTTP Custom</strong> را از گوگل‌پلی نصب کنید.</li>
                            <li>دکمه «نمایش QR» سرور دلخواه را بزنید و کد را اسکن کنید، یا لینک <code className="font-mono" dir="ltr">ssh://</code> را کپی و در برنامه Import کنید.</li>
                            <li>برای تماس صوتی و بازی آنلاین، گزینه <strong>UDPGW</strong> را روی پورت نمایش‌داده‌شده (معمولاً <span className="font-mono">7300</span>) فعال کنید.</li>
                          </>
                        ) : (
                          <>
                            <li>Install <strong>NetMod Syna</strong> or <strong>HTTP Custom</strong> from Google Play.</li>
                            <li>Tap <strong>Show QR</strong> on your preferred node and scan it, or copy the <code className="font-mono">ssh://</code> URI and import from clipboard.</li>
                            <li>Enable <strong>UDPGW</strong> (default port <span className="font-mono">7300</span>) for voice calls and low-latency UDP traffic.</li>
                          </>
                        )}
                      </ol>
                    )}

                    {osTab === 'ios' && (
                      <ol className="text-xs text-zinc-600 dark:text-zinc-300 space-y-2 list-decimal list-inside leading-relaxed">
                        {lang === 'fa' ? (
                          <>
                            <li>اپلیکیشن <strong>NPV Tunnel (NapsternetV)</strong> را از اپ‌استور نصب کنید.</li>
                            <li>در بخش Configs گزینه <strong>Add SSH Config</strong> یا اسکن QR را انتخاب کنید و لینک سابسکریپشن یا QR سرور را وارد نمایید.</li>
                            <li>در صورت اختلال روی پورت ۲۲، از پورت جایگزین <strong>Dropbear</strong> یا <strong>Stunnel TLS</strong> استفاده کنید.</li>
                          </>
                        ) : (
                          <>
                            <li>Install <strong>NPV Tunnel (NapsternetV)</strong> from the App Store.</li>
                            <li>Open Configs, scan the node QR code, or import the Base64 subscription feed URL.</li>
                            <li>If port 22 is throttled on your carrier, switch to the node&apos;s <strong>Dropbear</strong> or <strong>Stunnel TLS</strong> port.</li>
                          </>
                        )}
                      </ol>
                    )}

                    {osTab === 'desktop' && (
                      <ol className="text-xs text-zinc-600 dark:text-zinc-300 space-y-2 list-decimal list-inside leading-relaxed">
                        {lang === 'fa' ? (
                          <>
                            <li>در ویندوز می‌توانید از <strong>NetMod PC</strong> استفاده کرده و لینک Base64 یا URI را مستقیماً وارد کنید.</li>
                            <li>در macOS و لینوکس (یا PowerShell ویندوز)، دستور <strong>SOCKS5</strong> هر سرور را در ترمینال اجرا کرده و رمز عبور خود را وارد نمایید.</li>
                            <li>پروکسی مرورگر یا سیستم را روی <code className="font-mono" dir="ltr">SOCKS5 127.0.0.1:1080</code> تنظیم کنید.</li>
                          </>
                        ) : (
                          <>
                            <li>On Windows, use <strong>NetMod PC</strong> and import the Base64 feed URL or node <code className="font-mono">ssh://</code> URI directly.</li>
                            <li>On macOS, Linux, or Windows Terminal, run the node&apos;s <strong>SOCKS5</strong> command and enter your tunnel password.</li>
                            <li>Point your browser or system proxy to <code className="font-mono">SOCKS5 127.0.0.1:1080</code>.</li>
                          </>
                        )}
                      </ol>
                    )}
                  </Card>
                </>
              );
            })()}
          </>
        )}
      </main>
    </div>
  );
}
