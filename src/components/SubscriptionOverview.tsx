import React from 'react';
import { CalendarDays, Database, MonitorSmartphone, Radio, ShieldCheck, ShieldAlert } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';
import { formatBytes, formatDate, formatDateTime, getDaysRemaining } from '../lib/format';
import type { AccountActivity, PublicSubscriptionPayload } from '../types';

export type AccountSummary = Omit<PublicSubscriptionPayload, 'branding' | 'announcements' | 'nodes' | 'activeSessions'> & AccountActivity;

export function SubscriptionOverview({ account, online, total }: {
  account: AccountSummary; online: number; total: number;
}) {
  const { t, lang } = useLanguage();
  const fa = lang === 'fa';
  const { name, status, quotaBytes, usedBytes, expiryMode, expiresAt, expiryDays, maxConnections, activeSessions } = account;
  const active = status === 'active';
  const StatusIcon = active ? ShieldCheck : ShieldAlert;
  const partial = account.sessionsIncomplete;
  const count = partial ? (activeSessions ? activeSessions + '+' : '—') : activeSessions;
  const deviceLimit = maxConnections === 0 ? '∞' : maxConnections;
  const unlimited = t('common.unlimited');
  const days = getDaysRemaining(expiresAt);
  const pending = expiryMode === 'first_connect' && !expiresAt;
  const remaining = days !== null && Number.isFinite(days) ? Math.max(0, days) : null;
  const duration = pending ? expiryDays : remaining;
  const validity = expiryMode === 'unlimited' ? unlimited : duration === null ? '—'
    : duration + ' ' + (fa ? 'روز' : duration === 1 ? 'day' : 'days');
  const validityHint = expiryMode === 'unlimited' ? (fa ? 'بدون انقضا' : 'No expiry')
    : pending ? (fa ? 'از اولین اتصال' : 'From first use') : expiresAt ? formatDate(expiresAt, lang) : '';
  return (
    <section className="subscription-banner rounded-2xl px-4 py-3 sm:px-7 sm:py-5 text-white">
      <div className="relative flex items-center justify-between flex-wrap gap-x-4 gap-y-2">
        <div className="flex items-center gap-2.5 flex-wrap min-w-0">
          <h1 className="text-lg sm:text-xl font-bold [overflow-wrap:anywhere]"><bdi>{name}</bdi></h1>
          <span className={'inline-flex items-center gap-1.5 text-xs font-semibold ' + (active ? 'text-teal-200' : 'text-amber-200')}>
            <StatusIcon className="size-4" />
            {active ? (fa ? 'اشتراک فعال' : 'Active plan') : t(status === 'quota_exceeded' ? 'common.quotaExceeded' : 'common.' + status)}
          </span>
        </div>
        {active && <a href={total ? '#servers' : '#availability'} className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-black/15 px-3 py-1.5 text-xs font-semibold hover:bg-white/15">
          <Radio className={'size-4 ' + (online ? 'text-teal-200' : 'text-amber-200')} />
          {fa ? online + ' از ' + total + ' سرور آنلاین' : online + ' of ' + total + (total === 1 ? ' server online' : ' servers online')}
        </a>}
      </div>
      <dl className="relative grid grid-cols-[1.15fr_1fr_1fr] sm:grid-cols-3 mt-3 sm:mt-4 border-t border-white/15 pt-3 sm:pt-4 text-xs">
        <div className="pe-2 sm:pe-6 [overflow-wrap:anywhere]">
          <dt className="flex items-center gap-2 text-slate-200"><Database className="size-4 hidden sm:block" />{fa ? 'حجم باقی‌مانده' : 'Data left'}</dt>
          <dd className="text-base sm:text-2xl font-bold my-1 tabular-nums"><bdi>{quotaBytes === 0 ? unlimited : formatBytes(Math.max(0, quotaBytes - usedBytes))}</bdi></dd>
          <dd className="text-slate-200"><bdi dir="ltr">{formatBytes(usedBytes)}</bdi> {fa ? 'مصرف' : 'used'}</dd>
        </div>
        <div className="px-2 sm:px-6 border-x border-white/15">
          <dt className="flex items-center gap-2 text-slate-200"><CalendarDays className="size-4 hidden sm:block" />{fa ? 'اعتبار' : 'Validity'}</dt>
          <dd className="text-base sm:text-2xl font-bold my-1 tabular-nums">{validity}</dd>
          <dd className="text-slate-200">{validityHint}</dd>
        </div>
        <div className="ps-2 sm:ps-6">
          <dt className="flex items-center gap-2 text-slate-200"><MonitorSmartphone className="size-4 hidden sm:block" />{fa ? 'اتصال‌ها' : 'Sessions'}</dt>
          <dd className="text-base sm:text-2xl font-bold my-1 tabular-nums"><bdi dir="ltr">{count === undefined ? deviceLimit : count + ' / ' + deviceLimit}</bdi></dd>
          <dd className="text-slate-200">{maxConnections === 0 ? unlimited : (fa ? 'سقف هم‌زمان' : 'Session limit')}</dd>
        </div>
      </dl>
      {quotaBytes > 0 && (
        <div className="mt-4 space-y-1.5">
          <div className="flex justify-between text-xs gap-2 flex-wrap">
            <span>{fa ? 'مصرف از کل سهمیه' : 'Data used'}</span>
            <bdi dir="ltr">{formatBytes(usedBytes)} / {formatBytes(quotaBytes)} · {(100 * usedBytes / quotaBytes).toFixed(1)}%</bdi>
          </div>
          {usedBytes > quotaBytes && (
            <p className="text-xs text-amber-200">
              {fa ? 'مصرف بیشتر از سهمیه' : 'Over quota'} · <bdi dir="ltr">{formatBytes(usedBytes - quotaBytes)}</bdi>
            </p>
          )}
          <div dir="ltr" role="meter" aria-label={fa ? 'مصرف حجم' : 'Data usage'} aria-valuenow={Math.min(usedBytes,quotaBytes)}
            aria-valuemin={0} aria-valuemax={quotaBytes} aria-valuetext={formatBytes(usedBytes)} className="h-2 overflow-hidden rounded-full bg-white/15">
            <div className={'h-full rounded-full ' + (usedBytes >= quotaBytes * .9 ? 'bg-amber-300' : 'bg-teal-300')}
              style={{width: Math.min(100, usedBytes / quotaBytes * 100) + '%'}} />
          </div>
        </div>
      )}
      {!active && account.enforcementStatus && account.enforcementStatus !== 'confirmed' && (
        <p role="status" className="mt-3 rounded-lg border border-amber-300/30 bg-black/15 px-3 py-2 text-xs leading-5 text-amber-100">
          {fa
            ? 'توقف اتصال روی همهٔ سرورها هنوز تأیید نشده است. اگر همچنان متصل هستید، به پشتیبانی اطلاع دهید.'
            : 'Account restriction is not yet confirmed on all servers; contact your administrator if your connection is still active.'}
        </p>
      )}
      {active && !account.connections && (partial || account.trafficIncomplete) && <p className="mt-3 text-sm text-amber-200">{fa ? 'آمار بعضی سرورها به‌روز نیست.' : 'Some server data is out of date.'}</p>}
      {active && account.connections && (
        <div className="mt-4 border-t border-white/15 pt-3 text-sm">
          {account.trafficIncomplete && <p role="status" className="text-amber-200 mb-2">
            {fa ? 'آمار مصرف یک یا چند سرور به‌روز نیست.' : 'Usage data is incomplete for one or more servers.'}
          </p>}
          {partial && <p className="text-amber-200 mb-2">{fa ? 'وضعیت بعضی سرورها مشخص نیست. فقط اتصال‌های تأییدشده نمایش داده می‌شوند.' : 'Some servers have not reported recently. Only confirmed sessions are listed.'}</p>}
          {account.connections.length ? (
            <details open>
              <summary className="py-1 font-semibold">{fa ? 'اتصال‌های فعلی حساب' : 'Current account sessions'} ({account.connections.length})</summary>
              <ul className="divide-y divide-white/10">
                {account.connections.map((row, i) => (
                  <li key={i} className="grid gap-x-3 gap-y-1 py-2 sm:grid-cols-[1fr_1fr_auto] items-center [overflow-wrap:anywhere]">
                    <span><bdi>{row.serverName}</bdi> · <bdi>{row.protocol.toLowerCase() === 'openssh' ? 'OpenSSH' : 'Dropbear'}</bdi></span>
                    {row.clientIp ? <bdi dir="ltr" className="select-all text-xs font-mono">{row.clientIp}</bdi>
                      : <span className="text-xs">{fa ? 'آی‌پی نامشخص' : 'Address unavailable'}</span>}
                    <span className="text-xs text-slate-200">{fa ? 'مشاهده از ' : 'First seen '}{formatDateTime(row.startedAt, lang)}</span>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-slate-200">{fa ? 'یک دستگاه می‌تواند چند اتصال داشته باشد.' : 'One device may have several sessions.'}</p>
            </details>
          ) : !partial && <p>{fa ? 'در آخرین بررسی، اتصالی ثبت نشده است.' : 'No sessions at the last check.'}</p>}
        </div>
      )}
    </section>
  );
}
