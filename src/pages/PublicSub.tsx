import React, { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useLanguage } from '../contexts/LanguageContext';
import { useTheme } from '../contexts/ThemeContext';
import { applyPrimaryPalette, useApp } from '../contexts/AppContext';
import { ApiError, apiRequest } from '../lib/api';
import { buildSshUri, formatBytes, formatDate } from '../lib/format';
import { Card } from '../components/ui/Card';
import { SubscriptionPanel } from '../components/SubscriptionPanel';
import type { PublicSubscriptionPayload } from '../types';
import { Shield, Sun, Moon, Languages, AlertTriangle, RefreshCw } from 'lucide-react';

export function PublicSub() {
  const { token } = useParams<{ token: string }>();
  return <PublicPage key={token} token={token} />;
}

function PublicPage({ token }: { token: string }) {
  const { t, lang, toggleLanguage } = useLanguage();
  const { theme, toggleTheme } = useTheme();
  const { settings } = useApp();
  const [data, setData] = useState<PublicSubscriptionPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const [retry, setRetry] = useState(0);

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
      setMissing(true);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setData(null);
    setLoading(true);
    setMissing(false);
    apiRequest<PublicSubscriptionPayload>(`/api/users/sub/${encodeURIComponent(token)}`, {
      skipAuth: true,
      silent: true,
    })
      .then(payload => {
        if (!cancelled) {
          setData(payload);
        }
      })
      .catch(err => {
        if (!cancelled) {
          setMissing(err instanceof ApiError && (err.status === 404 || err.status === 410));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [token, retry]);

  const accentColor = data?.branding?.primaryColor || settings.primaryColor || '#10b981';

  useEffect(() => {
    applyPrimaryPalette(accentColor);
  }, [accentColor]);

  const resolveNodeSshUri = (
    payload: Pick<PublicSubscriptionPayload, 'status' | 'username' | 'tunnelPassword'>,
    node: PublicSubscriptionPayload['nodes'][number]
  ): string | null => {
    if (payload.status !== 'active') return null;
    if (node.sshUri && node.sshUri.trim().length > 0) {
      return node.sshUri;
    }
    if (payload.tunnelPassword && payload.tunnelPassword.trim().length > 0) {
      const built = buildSshUri(
        { username: payload.username, tunnelPassword: payload.tunnelPassword },
        { ip: node.host, sshPort: node.sshPort, name: node.name }
      );
      return built || null;
    }
    return null;
  };

  const buildPlainCredentialsCard = (payload: PublicSubscriptionPayload) => {
    const quotaText =
      payload.quotaBytes > 0
        ? `${formatBytes(payload.usedBytes)} / ${formatBytes(payload.quotaBytes)}`
        : `${formatBytes(payload.usedBytes)} / ${t('common.unlimited')}`;
    const expiryText =
      payload.expiryMode === 'unlimited'
        ? t('sub.unlimitedExpiry')
        : payload.expiryMode === 'first_connect' && !payload.expiresAt
        ? `${payload.expiryDays} ${t('common.days')}`
        : formatDate(payload.expiresAt, lang);
    const devicesText =
      payload.maxConnections > 0 ? String(payload.maxConnections) : t('common.unlimited');
    const header =
      lang === 'fa'
        ? [
            `مشخصات اشتراک ${payload.branding.panelNameFa || payload.branding.panelName}`,
            `نام: ${payload.name}`,
            `نام کاربری: ${payload.username}`,
            payload.tunnelPassword ? `رمز اتصال: ${payload.tunnelPassword}` : '',
            `حجم: ${quotaText}`,
            `انقضا: ${expiryText}`,
            `حداکثر دستگاه: ${devicesText}`,
            '',
            'سرورها:',
          ]
        : [
            `${payload.branding.panelName} Subscription`,
            `Name: ${payload.name}`,
            `Username: ${payload.username}`,
            payload.tunnelPassword ? `Password: ${payload.tunnelPassword}` : '',
            `Quota: ${quotaText}`,
            `Expires: ${expiryText}`,
            `Max Devices: ${devicesText}`,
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

  const brandName = data
    ? lang === 'fa'
      ? data.branding.panelNameFa || data.branding.panelName
      : data.branding.panelName
    : lang === 'fa'
    ? 'نکست‌شیلد SSH'
    : 'NextShield SSH';

  const refresh = () => setRetry(n => n + 1);
  const icon = 'grid place-items-center min-w-10 h-10 rounded-xl hover:bg-zinc-100 dark:hover:bg-zinc-800 text-sm font-medium';

  return (
    <div className="min-h-screen bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100">
      <header className="border-b border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 min-h-16 flex items-center gap-2">
          <span className="size-9 shrink-0 grid place-items-center rounded-xl bg-emerald-700 text-white"><Shield className="size-5" /></span>
          <span className="font-bold text-sm sm:text-base truncate me-auto">{brandName}</span>
          <button className={icon} type="button" disabled={loading} onClick={refresh} aria-label={t('common.refresh')}><RefreshCw className="size-4" /></button>
          <button className={icon} type="button" onClick={toggleLanguage} aria-label={t('common.switchLanguage')}>
            <span className="flex items-center gap-1"><Languages className="size-4" />{lang === 'fa' ? 'EN' : 'فا'}</span>
          </button>
          <button className={icon} type="button" onClick={toggleTheme} aria-label={theme === 'dark' ? t('common.lightMode') : t('common.darkMode')}>
            {theme === 'dark' ? <Sun className="size-5" /> : <Moon className="size-5" />}
          </button>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 sm:px-6 py-4 sm:py-7 space-y-5">
        {loading ? (
          <div role="status" className="space-y-4 animate-pulse">
            <span className="sr-only">{lang === 'fa' ? 'در حال دریافت اشتراک' : 'Loading subscription'}</span>
            <div className="h-36 rounded-2xl bg-zinc-200 dark:bg-zinc-900" />
            <div className="h-64 rounded-2xl bg-zinc-200 dark:bg-zinc-900" />
          </div>
        ) : !data ? (
          <Card role="alert" className="py-14 text-center space-y-4">
            <AlertTriangle className="size-8 text-amber-500 mx-auto" />
            <h1 className="text-lg font-bold">{missing ? t('sub.notFound') : (lang === 'fa' ? 'دریافت اشتراک ممکن نشد' : 'Could not load subscription')}</h1>
            <p className="text-sm text-zinc-600 dark:text-zinc-400">
              {missing ? (lang === 'fa' ? 'از پشتیبانی لینک معتبر بگیرید.' : 'Ask your provider for a valid link.')
                : (lang === 'fa' ? 'اتصال اینترنت را بررسی کنید و کمی بعد دوباره تلاش کنید.' : 'Check your internet connection and try again shortly.')}
            </p>
            <button type="button" onClick={refresh} className="min-h-11 px-5 rounded-lg bg-emerald-700 text-white">{t('common.refresh')}</button>
          </Card>
        ) : (
          <SubscriptionPanel account={data} nodes={data.nodes.map(n => ({ ...n, sshUri: resolveNodeSshUri(data, n) }))}
            brand={brandName} token={token} announcements={data.announcements} buildCard={() => buildPlainCredentialsCard(data)} />
        )}
      </main>
    </div>
  );
}
