import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CalendarDays,
  Check,
  CheckCircle2,
  Copy,
  Database,
  ExternalLink,
  KeyRound,
  Link2,
  Link2Off,
  MonitorSmartphone,
  Package,
  RefreshCw,
  Shield,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { SubscriptionPanel } from '../../components/SubscriptionPanel';
import { useLanguage } from '../../contexts/LanguageContext';
import { useApp } from '../../contexts/AppContext';
import { useToast } from '../../contexts/ToastContext';
import { Card } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { Field, Input } from '../../components/ui/FormField';
import { copyToClipboard } from '../../lib/clipboard';
import { localizeApiError } from '../../lib/errors';
import {
  buildSshUri,
  buildSubscriptionCard,
  formatBytes,
  formatDate,
  getDaysRemaining,
} from '../../lib/format';
import { PlanCurrency, SubscriptionPlan } from '../../types';

function formatPlanPriceLabel(price: number, currency: PlanCurrency, lang: 'en' | 'fa'): string {
  if (!price || price <= 0) {
    return lang === 'fa' ? 'قیمت توافقی · تماس با پشتیبانی' : 'Price on request · Contact support';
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
  const [securityBusy, setSecurityBusy] = useState<string | null>(null);
  const [showPassForm, setShowPassForm] = useState(false);
  const [newTunnelPass, setNewTunnelPass] = useState('');
  const [passError, setPassError] = useState('');
  const [confirmRotateSubOpen, setConfirmRotateSubOpen] = useState(false);
  const [confirmPasswordOpen, setConfirmPasswordOpen] = useState(false);

  const copyTimerRef = useRef<number | undefined>(undefined);
  const portalRequestRef = useRef(false);
  useEffect(() => () => window.clearTimeout(copyTimerRef.current), []);

  useEffect(() => {
    if (!clientPortal && !portalRequestRef.current) {
      portalRequestRef.current = true;
      void refreshClientPortal()
        .catch(() => {})
        .finally(() => {
          portalRequestRef.current = false;
        });
    }
  }, [clientPortal, refreshClientPortal]);

  if (!clientPortal) {
    return (
      <div className="space-y-4 animate-pulse" aria-busy="true">
        <div className="h-28 rounded-2xl bg-zinc-100 dark:bg-zinc-900" />
        <div className="h-56 rounded-2xl bg-zinc-100 dark:bg-zinc-900" />
      </div>
    );
  }

  const { user, servers, announcements, availablePlans = [], renewalUrl = '' } = clientPortal;
  const fa = lang === 'fa';
  const subEnabled = user.subEnabled !== false;
  const isActive = user.status === 'active';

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
    window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopiedId(null), 1800);
    notify(toastMessage || t('common.copied'));
  };

  const brandName = lang === 'fa' ? settings.panelNameFa || settings.panelName : settings.panelName;
  const nodes = servers.map(srv => ({
    id: srv.id,
    name: srv.name,
    host: srv.ip,
    location: srv.location,
    sshPort: srv.sshPort,
    status: srv.status,
    latencyMs: srv.latencyMs ?? 0,
    dropbearPort: srv.enableDropbear && !srv.dropbearUnreliable ? srv.dropbearPort : null,
    dropbearUnreliable: Boolean(srv.dropbearUnreliable),
    dropbearCompat: srv.dropbearCompat,
    wsPort: srv.enableWs ? srv.wsPort : null,
    stunnelPort: srv.enableStunnel ? srv.stunnelPort : null,
    udpgwPort: user.enableUdpGw && srv.enableUdpGw ? srv.udpgwPort : null,
    customConfig: srv.customConfig,
    sshUri: isActive && user.tunnelPassword ? buildSshUri(user, srv) : null,
  }));

  // ---- Current subscription summary (used in renewal section) ----
  const unlimitedLabel = t('common.unlimited');
  const remainingQuota =
    user.quotaBytes === 0
      ? unlimitedLabel
      : formatBytes(Math.max(0, user.quotaBytes - (user.usedBytes || 0)));

  const daysLeft = getDaysRemaining(user.expiresAt);
  let validityValue = unlimitedLabel;
  let validityHint = fa ? 'بدون تاریخ انقضا' : 'No expiration';
  if (user.expiryMode === 'first_connect' && !user.expiresAt) {
    validityValue = `${user.expiryDays} ${fa ? 'روز' : user.expiryDays === 1 ? 'day' : 'days'}`;
    validityHint = fa ? 'از اولین اتصال' : 'Starts on first connection';
  } else if (user.expiryMode !== 'unlimited' && user.expiresAt) {
    if (daysLeft !== null && daysLeft > 0) {
      validityValue = `${daysLeft} ${fa ? 'روز' : daysLeft === 1 ? 'day' : 'days'}`;
      validityHint = formatDate(user.expiresAt, lang);
    } else {
      validityValue = fa ? 'منقضی شده' : 'Expired';
      validityHint = formatDate(user.expiresAt, lang);
    }
  } else if (user.expiryMode !== 'unlimited') {
    validityValue = `${user.expiryDays} ${fa ? 'روز' : user.expiryDays === 1 ? 'day' : 'days'}`;
  }

  const statusGuidance = (() => {
    if (user.status === 'expired') {
      return {
        tone: 'border-rose-500/30 bg-rose-500/5 text-rose-800 dark:text-rose-300',
        icon: <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />,
        title: fa ? 'اشتراک شما منقضی شده است' : 'Your subscription has expired',
        desc: fa
          ? 'برای فعال‌سازی مجدد، یکی از بسته‌های زیر را انتخاب کنید و درخواست تمدید را برای مدیر بفرستید. تا زمان فعال‌سازی، اتصال برقرار نمی‌شود.'
          : 'Choose a plan below and send a renewal request to your administrator. Connections stay disabled until it is reactivated.',
      };
    }
    if (user.status === 'quota_exceeded') {
      return {
        tone: 'border-amber-500/35 bg-amber-500/5 text-amber-900 dark:text-amber-300',
        icon: <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />,
        title: fa ? 'حجم مصرفی اشتراک تمام شده است' : 'Your data allowance is used up',
        desc: fa
          ? 'برای ادامه استفاده، یک بسته جدید یا ارتقا انتخاب کنید و درخواست را برای مدیر بفرستید.'
          : 'Choose a new or upgraded plan below and send the request to your administrator to continue.',
      };
    }
    if (user.status === 'disabled') {
      return {
        tone: 'border-rose-500/30 bg-rose-500/5 text-rose-800 dark:text-rose-300',
        icon: <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />,
        title: fa ? 'حساب شما مسدود شده است' : 'Your account is locked',
        desc: fa
          ? 'برای بررسی وضعیت و فعال‌سازی حساب با مدیر سامانه تماس بگیرید.'
          : 'Contact your administrator to review and reactivate your account.',
      };
    }
    return null;
  })();

  const planValidity = (plan: SubscriptionPlan) => {
    if (plan.expiryMode === 'unlimited') {
      return {
        value: fa ? 'بدون تاریخ انقضا' : 'No expiration',
        hint: fa ? 'بدون محدودیت زمانی' : 'No time limit',
      };
    }
    const days = plan.expiryDays;
    if (plan.expiryMode === 'first_connect') {
      return {
        value: `${days} ${fa ? 'روز' : days === 1 ? 'day' : 'days'}`,
        hint: fa ? 'شروع از اولین اتصال' : 'Starts on first connection',
      };
    }
    return {
      value: `${days} ${fa ? 'روز' : days === 1 ? 'day' : 'days'}`,
      hint: fa ? 'شروع از زمان فعال‌سازی' : 'Starts when activated',
    };
  };

  const handleRotateSub = async () => {
    if (securityBusy) return;
    setSecurityBusy('rotate-sub');
    try {
      await rotateMySub();
      setConfirmRotateSubOpen(false);
      notify(
        fa
          ? 'لینک قبلی فوراً باطل شد و لینک اشتراک جدید ساخته شد.'
          : 'Previous subscription link revoked and replaced with a new one.'
      );
    } catch (err: any) {
      notify(localizeApiError(err?.message, undefined, lang), 'error');
    } finally {
      setSecurityBusy(null);
    }
  };

  const handleRotatePassword = async () => {
    if (securityBusy) return;
    setSecurityBusy('rotate-pass');
    try {
      const res = await rotateMyPassword(newTunnelPass.trim() || undefined);
      setNewTunnelPass('');
      setPassError('');
      setShowPassForm(false);
      setConfirmPasswordOpen(false);
      notify(
        fa
          ? `رمز اتصال تغییر کرد (${res.kickedSessions} نشست فعال قطع شد). لطفاً کانفیگ جدید را در برنامه وارد کنید.`
          : `Tunnel password rotated (${res.kickedSessions} active session(s) kicked). Re-import your config.`
      );
    } catch (err: any) {
      setConfirmPasswordOpen(false);
      notify(localizeApiError(err?.message, undefined, lang), 'error');
    } finally {
      setSecurityBusy(null);
    }
  };

  const copyPlanRequest = (plan: SubscriptionPlan) => {
    const msg = fa
      ? `درخواست تمدید/ارتقا — نام کاربری: ${user.username} | بسته: ${plan.name}`
      : `Renewal request — Username: ${user.username} | Plan: ${plan.name}`;
    void copyText(
      msg,
      `renew-${plan.id}`,
      false,
      fa
        ? 'متن درخواست تمدید کپی شد؛ آن را برای پشتیبانی ارسال کنید.'
        : 'Renewal request text copied — send it to your administrator.'
    );
  };

  return (
    <div className="space-y-5">
      <SubscriptionPanel
        key={user.subToken + ':' + subEnabled + ':' + user.status}
        account={user}
        nodes={nodes}
        announcements={announcements}
        portal
        brand={brandName}
        token={subEnabled ? user.subToken : undefined}
        buildCard={() => buildSubscriptionCard(user, servers, lang)}
      />

      {/* Renewal & upgrade plans */}
      <section id="renewal" className="scroll-mt-20 space-y-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <Package className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
          <div className="min-w-0">
            <h2 className="text-base font-bold text-zinc-950 dark:text-zinc-50">
              {fa ? 'تمدید و ارتقای اشتراک' : 'Renew or upgrade'}
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 leading-relaxed">
              {fa
                ? 'وضعیت فعلی اشتراک را ببینید، بستهٔ مناسب را انتخاب کنید و درخواست تمدید یا ارتقا را برای مدیر بفرستید.'
                : 'Review your current subscription, compare available plans and send a renewal or upgrade request to your administrator.'}
            </p>
          </div>
        </div>

        <Card className="space-y-4">
          {/* Current subscription summary within renewal context */}
          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/50 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                <span
                  className={`w-2 h-2 rounded-full ${
                    isActive ? 'bg-emerald-500' : user.status === 'quota_exceeded' ? 'bg-amber-500' : 'bg-rose-500'
                  }`}
                  aria-hidden="true"
                />
                {fa ? 'اشتراک فعلی شما' : 'Your current subscription'}
              </span>
              <span
                className={`text-[11px] font-medium px-2 py-0.5 rounded-md ${
                  isActive
                    ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'bg-amber-500/10 text-amber-800 dark:text-amber-300'
                }`}
              >
                {isActive
                  ? fa
                    ? 'فعال'
                    : 'Active'
                  : user.status === 'quota_exceeded'
                  ? fa
                    ? 'اتمام حجم'
                    : 'Quota reached'
                  : user.status === 'expired'
                  ? fa
                    ? 'منقضی'
                    : 'Expired'
                  : fa
                  ? 'مسدود'
                  : 'Locked'}
              </span>
            </div>

            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3 text-xs">
              <div className="relative ps-6 min-w-0">
                <dt className="text-zinc-500 dark:text-zinc-400"><Database className="absolute start-0 top-0 size-4 text-zinc-400" />{fa ? 'حجم باقی‌مانده' : 'Data remaining'}</dt>
                  <dd className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 mt-0.5 tabular-nums [overflow-wrap:anywhere]">
                    <bdi>{remainingQuota}</bdi>
                  </dd>
              </div>
              <div className="relative ps-6 min-w-0">
                <dt className="text-zinc-500 dark:text-zinc-400"><CalendarDays className="absolute start-0 top-0 size-4 text-zinc-400" />{fa ? 'اعتبار باقی‌مانده' : 'Validity'}</dt>
                  <dd className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 mt-0.5 tabular-nums [overflow-wrap:anywhere]">
                    {validityValue}
                  </dd>
                  <dd className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">{validityHint}</dd>
              </div>
            </dl>
          </div>

          {statusGuidance && (
            <div role="status" className={`flex items-start gap-2.5 rounded-xl border p-3.5 text-xs leading-relaxed ${statusGuidance.tone}`}>
              {statusGuidance.icon}
              <div className="min-w-0">
                <p className="font-semibold">{statusGuidance.title}</p>
                <p className="mt-0.5 opacity-90">{statusGuidance.desc}</p>
              </div>
            </div>
          )}

          {availablePlans.length === 0 ? (
            <div className="rounded-xl border border-dashed border-zinc-200 dark:border-zinc-800 p-6 text-center space-y-3">
              <Package className="w-6 h-6 text-zinc-400 mx-auto" />
              <div className="space-y-1 max-w-md mx-auto">
                <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                  {fa ? 'هنوز بسته‌ای برای تمدید تعریف نشده است' : 'No renewal plans are available yet'}
                </p>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
                  {fa
                    ? 'برای تمدید یا ارتقای اشتراک با مدیر سامانه تماس بگیرید.'
                    : 'Contact your administrator to renew or upgrade your subscription.'}
                </p>
              </div>
              {renewalUrl && (
                <a
                  href={renewalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="h-9 px-3.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors"
                >
                  <span>{fa ? 'ارتباط با پشتیبانی / تمدید' : 'Contact / renew'}</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
              {availablePlans.map(plan => {
                const quotaText = plan.quotaBytes > 0 ? formatBytes(plan.quotaBytes) : unlimitedLabel;
                const validity = planValidity(plan);
                const devicesText =
                  plan.maxConnections > 0
                    ? `${plan.maxConnections} ${fa ? 'دستگاه هم‌زمان' : plan.maxConnections === 1 ? 'device' : 'devices'}`
                    : unlimitedLabel;
                const copied = copiedId === `renew-${plan.id}`;

                return (
                  <article
                    key={plan.id}
                    className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 flex flex-col gap-4 min-w-0"
                  >
                    <div className="space-y-1.5">
                      <h3 className="text-base font-semibold text-zinc-950 dark:text-zinc-50 [overflow-wrap:anywhere]">
                        {plan.name}
                      </h3>
                      <p className="text-sm font-bold text-emerald-700 dark:text-emerald-300 tabular-nums [overflow-wrap:anywhere]">
                        {formatPlanPriceLabel(plan.price, plan.currency, lang)}
                      </p>
                      {plan.description && (
                        <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed [overflow-wrap:anywhere]">
                          {plan.description}
                        </p>
                      )}
                    </div>

                    <dl className="divide-y divide-zinc-200 dark:divide-zinc-800 border-y border-zinc-200 dark:border-zinc-800 text-xs">
                      <div className="flex items-start justify-between gap-2 py-2.5">
                        <dt className="inline-flex items-center gap-2 text-zinc-500 dark:text-zinc-400 shrink-0">
                          <Database className="w-3.5 h-3.5" />
                          {fa ? 'حجم' : 'Data'}
                        </dt>
                        <dd className="font-semibold text-zinc-900 dark:text-zinc-100 text-end tabular-nums">
                          {quotaText === unlimitedLabel ? unlimitedLabel : <bdi>{quotaText}</bdi>}
                        </dd>
                      </div>
                      <div className="flex items-start justify-between gap-2 py-2.5">
                        <dt className="inline-flex items-center gap-2 text-zinc-500 dark:text-zinc-400 shrink-0">
                          <CalendarDays className="w-3.5 h-3.5" />
                          {fa ? 'اعتبار' : 'Validity'}
                        </dt>
                        <dd className="text-end min-w-0">
                          <span className="font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums block">
                            {validity.value}
                          </span>
                          <span className="text-[11px] text-zinc-500 dark:text-zinc-400">{validity.hint}</span>
                        </dd>
                      </div>
                      <div className="flex items-start justify-between gap-2 py-2.5">
                        <dt className="inline-flex items-center gap-2 text-zinc-500 dark:text-zinc-400 shrink-0">
                          <MonitorSmartphone className="w-3.5 h-3.5" />
                          {fa ? 'دستگاه‌ها' : 'Devices'}
                        </dt>
                        <dd className="font-semibold text-zinc-900 dark:text-zinc-100 text-end tabular-nums">
                          {devicesText}
                        </dd>
                      </div>
                    </dl>

                    <ul className="space-y-1.5 text-xs text-zinc-700 dark:text-zinc-300">
                      {plan.enableUdpGw ? (
                        <li className="flex items-center gap-2">
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                          <span>{fa ? 'پشتیبانی از تماس صوتی و بازی (UDPGW)' : 'Voice calls & gaming support (UDPGW)'}</span>
                        </li>
                      ) : (
                        <li className="flex items-center gap-2 text-zinc-500 dark:text-zinc-400">
                          <XCircle className="w-4 h-4 shrink-0" />
                          <span>{fa ? 'بدون UDPGW (تماس و بازی)' : 'No UDPGW (calls & gaming)'}</span>
                        </li>
                      )}
                    </ul>

                    <div className="mt-auto pt-1">
                      {renewalUrl ? (
                        <a
                          href={renewalUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="w-full h-10 px-3 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
                        >
                          <span>{fa ? 'درخواست تمدید / خرید' : 'Request renewal / buy'}</span>
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      ) : (
                        <button
                          type="button"
                          onClick={() => copyPlanRequest(plan)}
                          className="w-full h-10 px-3 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-xs font-semibold text-zinc-800 dark:text-zinc-200 inline-flex items-center justify-center gap-1.5 transition-colors"
                        >
                          {copied ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                          ) : (
                            <Copy className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                          )}
                          <span>
                            {copied
                              ? fa
                                ? 'درخواست کپی شد'
                                : 'Request copied'
                              : fa
                              ? 'کپی متن درخواست تمدید'
                              : 'Copy renewal request'}
                          </span>
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          <p className="text-[11px] text-zinc-500 dark:text-zinc-400 leading-relaxed">
            {renewalUrl
              ? fa
                ? 'پرداخت و فعال‌سازی توسط ارائه‌دهنده انجام می‌شود و در پنل پرداخت آنلاین فعال نیست. تمدید یا ارتقا فقط پس از تأیید مدیر روی حساب شما اعمال می‌شود.'
                : 'Payment and activation are handled by your provider; no online payment is processed in this panel. Your plan changes only after an administrator confirms it.'
              : fa
              ? 'در پنل پرداخت آنلاین فعال نیست. با کپی متن درخواست و ارسال آن به پشتیبانی، مدیر تمدید یا ارتقا را روی حساب شما اعمال می‌کند.'
              : 'No online payment is processed in this panel. Copy the request text and send it to support; an administrator will apply the renewal or upgrade to your account.'}
          </p>
        </Card>
      </section>

      {/* Account Security & Public Link Self-Control */}
      <Card id="security" className="space-y-4 scroll-mt-20">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-zinc-200 dark:border-zinc-800">
          <div className="flex items-start gap-2.5 min-w-0">
            <ShieldCheck className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base font-bold text-zinc-950 dark:text-zinc-50">
                  {fa ? 'امنیت حساب و کنترل لینک اشتراک' : 'Account Security & Subscription Link Control'}
                </h2>
                <span
                  className={`text-[11px] font-medium px-2 py-0.5 rounded-md ${
                    subEnabled
                      ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                      : 'bg-amber-500/10 text-amber-800 dark:text-amber-400'
                  }`}
                >
                  {subEnabled
                    ? fa
                      ? 'لینک عمومی فعال'
                      : 'Public Link Active'
                    : fa
                    ? 'لینک عمومی خاموش (محافظت‌شده)'
                    : 'Public Link Disabled'}
                </span>
              </div>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 leading-relaxed">
                {fa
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
                notify(
                  next
                    ? fa
                      ? 'لینک عمومی اشتراک فعال شد.'
                      : 'Public subscription link enabled.'
                    : fa
                    ? 'لینک عمومی اشتراک غیرفعال شد (اتصال VPN شما همچنان فعال می‌ماند).'
                    : 'Public subscription link disabled (your VPN tunnel stays active).'
                );
              } catch (err: any) {
                notify(localizeApiError(err?.message, undefined, lang), 'error');
              } finally {
                setSecurityBusy(null);
              }
            }}
            className="h-10 px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 disabled:opacity-50 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1.5 transition-colors"
          >
            {subEnabled ? (
              <Link2Off className="w-3.5 h-3.5 text-amber-500" />
            ) : (
              <Link2 className="w-3.5 h-3.5 text-emerald-500" />
            )}
            <span>
              {subEnabled
                ? fa
                  ? 'خاموش کردن لینک عمومی'
                  : 'Disable Public Link'
                : fa
                ? 'روشن کردن لینک عمومی'
                : 'Enable Public Link'}
            </span>
          </button>

          <button
            type="button"
            disabled={securityBusy !== null}
            onClick={() => setConfirmRotateSubOpen(true)}
            className="h-10 px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 disabled:opacity-50 text-xs font-medium text-amber-800 dark:text-amber-400 inline-flex items-center gap-1.5 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${securityBusy === 'rotate-sub' ? 'animate-spin' : ''}`} />
            <span>{fa ? 'ابطال و ساخت لینک جدید' : 'Revoke & Rotate Sub Link'}</span>
          </button>

          {isActive && (
            <button
              type="button"
              disabled={securityBusy !== null}
              onClick={() => {
                setPassError('');
                setShowPassForm(prev => !prev);
              }}
              aria-expanded={showPassForm}
              className={`h-10 px-3 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                showPassForm
                  ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-zinc-700 dark:text-zinc-200'
              }`}
            >
              <KeyRound className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
              <span>{fa ? 'تغییر رمز اتصال و قطع دستگاه‌ها' : 'Change Password & Kick Devices'}</span>
            </button>
          )}
        </div>

        {isActive && showPassForm && (
          <form
            noValidate
            onSubmit={e => {
              e.preventDefault();
              const trimmed = newTunnelPass.trim();
              if (trimmed && !/^[\x21-\x7e]{4,64}$/.test(trimmed)) {
                setPassError(
                  fa
                    ? 'رمز اتصال باید ۴ تا ۶۴ کاراکتر انگلیسی بدون فاصله باشد یا خالی بماند تا خودکار ساخته شود.'
                    : 'Password must be 4–64 visible ASCII characters without spaces, or leave it blank to auto-generate.'
                );
                return;
              }
              setPassError('');
              setConfirmPasswordOpen(true);
            }}
            className="p-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 flex flex-col sm:flex-row items-stretch sm:items-end gap-3"
          >
            <Field
              htmlFor="client-new-pass"
              label={
                fa
                  ? 'رمز اتصال جدید (خالی بگذارید تا خودکار تولید شود)'
                  : 'New Tunnel Password (leave blank to auto-generate)'
              }
              hint={
                fa
                  ? 'با تغییر رمز، همهٔ دستگاه‌های متصل قطع می‌شوند و باید تنظیمات جدید را وارد کنید.'
                  : 'Changing the password disconnects all active devices; you will need to re-import your settings.'
              }
              error={passError || undefined}
              className="flex-1"
            >
              <Input
                id="client-new-pass"
                type="text"
                dir="ltr"
                value={newTunnelPass}
                onChange={e => {
                  setNewTunnelPass(e.target.value);
                  if (passError) setPassError('');
                }}
                aria-invalid={Boolean(passError)}
                aria-describedby={passError ? 'client-new-pass-error' : 'client-new-pass-hint'}
                placeholder={fa ? 'حداقل ۴ کاراکتر انگلیسی بدون فاصله' : '4–64 visible ASCII chars'}
                className="h-10 font-mono"
              />
            </Field>
            <button
              type="submit"
              disabled={securityBusy !== null}
              className="h-10 px-4 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Shield className="w-3.5 h-3.5" />
              <span>{fa ? 'اعمال رمز جدید و قطع دستگاه‌ها' : 'Rotate & Kick Sessions'}</span>
            </button>
          </form>
        )}
      </Card>

      <ConfirmDialog
        isOpen={confirmRotateSubOpen}
        onClose={() => setConfirmRotateSubOpen(false)}
        onConfirm={handleRotateSub}
        busy={securityBusy === 'rotate-sub'}
        title={fa ? 'ابطال و ساخت لینک جدید؟' : 'Revoke and create a new link?'}
        confirmLabel={fa ? 'بله، لینک را عوض کن' : 'Yes, rotate link'}
        tone="danger"
        icon={<RefreshCw className="w-4 h-4" />}
      >
        <p>
          {fa
            ? 'لینک عمومی قبلی بلافاصله باطل می‌شود و دیگر کار نمی‌کند. اگر آن را با کسی به اشتراک گذاشته‌اید، باید لینک جدید را بفرستید. اتصال فعلی شما قطع نمی‌شود.'
            : 'Your previous public link will be revoked immediately and stop working. Anyone using it will need the new link. Your active tunnel connection is not affected.'}
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        isOpen={confirmPasswordOpen}
        onClose={() => setConfirmPasswordOpen(false)}
        onConfirm={handleRotatePassword}
        busy={securityBusy === 'rotate-pass'}
        title={fa ? 'تغییر رمز اتصال و قطع دستگاه‌ها؟' : 'Change password and kick devices?'}
        confirmLabel={fa ? 'تغییر رمز و قطع دستگاه‌ها' : 'Rotate password'}
        tone="danger"
        icon={<KeyRound className="w-4 h-4" />}
      >
        <p>
          {fa
            ? 'رمز اتصال جدید ساخته می‌شود و همهٔ دستگاه‌های متصل در همان لحظه قطع می‌شوند. پس از آن باید تنظیمات یا لینک اشتراک را دوباره در برنامه وارد کنید.'
            : 'A new tunnel password will be generated and all active devices will be disconnected immediately. You will need to re-import your settings or subscription link afterwards.'}
        </p>
      </ConfirmDialog>
    </div>
  );
}
