import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useLanguage } from '../../contexts/LanguageContext';
import { useApp } from '../../contexts/AppContext';
import { useToast } from '../../contexts/ToastContext';
import { Card, ProgressBar } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { NodeOnboardingModal } from '../../components/servers/NodeOnboardingModal';
import { ManualNodeFormPayload, NodeFormModal } from '../../components/servers/NodeFormModal';
import { NodeProtocolsModal } from '../../components/servers/NodeProtocolsModal';
import { NodeLogsModal } from '../../components/servers/NodeLogsModal';
import { Link } from 'react-router-dom';
import { protocolHint } from '../../lib/protocols';
import { dropbearAdminWarning, normalizeDropbearCompatStatus } from '../../lib/dropbear';
import { apiRequest } from '../../lib/api';
import { localizeApiError } from '../../lib/errors';
import { ControlPlaneKeyInfo, Server } from '../../types';
import {
  Activity,
  AlertTriangle,
  Edit2,
  Loader2,
  Plus,
  RefreshCw,
  Server as ServerIcon,
  ShieldCheck,
  Sliders,
  Terminal,
  Trash2,
  Users,
  Zap,
} from 'lucide-react';

export function AdminServers() {
  const { t, lang } = useLanguage();
  const {
    servers,
    groups,
    users,
    createServer,
    updateServer,
    deleteServer,
    probeServer,
    manageProtocol,
    syncServerUsers,
    refreshAllAdminData,
  } = useApp();
  const { notify } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();

  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingServer, setEditingServer] = useState<Server | null>(null);
  const [confirmDeleteServer, setConfirmDeleteServer] = useState<Server | null>(null);
  const [protocolServer, setProtocolServer] = useState<Server | null>(null);
  const [logsServer, setLogsServer] = useState<Server | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [cardBusy, setCardBusy] = useState<string | null>(null);
  const [deletingServer, setDeletingServer] = useState(false);
  const [controlKey, setControlKey] = useState<ControlPlaneKeyInfo | null>(null);

  const onlineCount = servers.filter(s => s.status === 'online').length;
  const usersByGroup = useMemo(() => {
    const counts = new Map<number, number>();
    for (const user of users) {
      if (user.groupId !== null) counts.set(user.groupId, (counts.get(user.groupId) ?? 0) + 1);
    }
    return counts;
  }, [users]);

  const totalPendingSync = useMemo(
    () => servers.reduce((acc, s) => acc + (s.pendingSyncCount || 0), 0),
    [servers]
  );

  const loadControlKey = async () => {
    try {
      const key = await apiRequest<ControlPlaneKeyInfo>('/api/servers/control-key');
      setControlKey(key);
    } catch {
      // Ignore silent load errors
    }
  };

  useEffect(() => {
    if (searchParams.get('action') === 'new') {
      setOnboardingOpen(true);
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  const activeProtocolServer = protocolServer
    ? servers.find(s => s.id === protocolServer.id) || protocolServer
    : null;

  const openAddManual = () => {
    setEditingServer(null);
    setIsFormOpen(true);
    void loadControlKey();
  };

  const openEditManual = (srv: Server) => {
    setEditingServer(srv);
    setIsFormOpen(true);
    void loadControlKey();
  };

  const openManualFromOnboarding = () => {
    setOnboardingOpen(false);
    openAddManual();
  };

  const handleProbeServer = async (srv: Server) => {
    if (cardBusy) return;
    setCardBusy(`${srv.id}:probe`);
    try {
      await probeServer(srv.id);
      notify(lang === 'fa' ? 'آمار سرور بروزرسانی شد.' : 'Node telemetry refreshed.');
    } catch (err: any) {
      notify(
        localizeApiError(err?.message, err?.status, lang) ||
          (lang === 'fa' ? 'بررسی وضعیت سرور ناموفق بود.' : 'Probe failed'),
        'error'
      );
    } finally {
      setCardBusy(null);
    }
  };

  const handleSyncServerUsers = async (srv: Server) => {
    if (cardBusy) return;
    setCardBusy(`${srv.id}:sync`);
    try {
      const r = await syncServerUsers(srv.id);
      notify(
        r.failed > 0
          ? lang === 'fa'
            ? `${r.synced} کاربر همگام‌سازی شد و ${r.failed} مورد در صف انتظار قرار گرفت.`
            : `Synced ${r.synced} user(s); ${r.failed} queued for retry.`
          : lang === 'fa'
          ? `${r.synced} کاربر روی نود همگام‌سازی شد.`
          : `Synced ${r.synced} user(s) onto node.`,
        r.failed > 0 ? 'info' : 'success'
      );
    } catch (err: any) {
      notify(
        localizeApiError(err?.message, err?.status, lang) ||
          (lang === 'fa' ? 'همگام‌سازی کاربران ناموفق بود.' : 'Sync failed'),
        'error'
      );
    } finally {
      setCardBusy(null);
    }
  };

  const handleDeleteServer = async () => {
    if (!confirmDeleteServer || deletingServer) return;
    setDeletingServer(true);
    try {
      await deleteServer(confirmDeleteServer.id);
      setConfirmDeleteServer(null);
      notify(lang === 'fa' ? 'نود با موفقیت حذف شد.' : 'Node removed.');
    } catch (err: any) {
      notify(
        localizeApiError(err?.message, err?.status, lang) ||
          (lang === 'fa' ? 'حذف نود ناموفق بود.' : 'Delete failed'),
        'error'
      );
    } finally {
      setDeletingServer(false);
    }
  };

  const handleSaveManualNode = async (payload: ManualNodeFormPayload, editingId?: number) => {
    if (editingId) {
      await updateServer(editingId, payload);
      notify(lang === 'fa' ? 'تنظیمات نود بروزرسانی شد.' : 'Node configuration updated.');
    } else {
      await createServer(payload);
      notify(lang === 'fa' ? 'نود جدید با موفقیت اضافه شد.' : 'Node added successfully.');
    }
  };

  const handleRetrySyncQueue = async () => {
    setBusyAction('retry-queue');
    try {
      const res = await apiRequest<{ processed: number; succeeded: number; remaining: number }>(
        '/api/servers/sync-queue/retry',
        { method: 'POST' }
      );
      await refreshAllAdminData();
      notify(
        lang === 'fa'
          ? `${res.succeeded} عملیات صف همگام‌سازی شد (${res.remaining} باقی‌مانده).`
          : `Replayed ${res.succeeded} queued operation(s) (${res.remaining} remaining).`,
        res.remaining > 0 ? 'info' : 'success'
      );
    } catch (err: any) {
      notify(
        localizeApiError(err?.message, err?.status, lang) ||
          (lang === 'fa' ? 'تلاش مجدد همگام‌سازی ناموفق بود.' : 'Queue retry failed'),
        'error'
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleProtocolAction = async (protocol: string, action: string, port?: number) => {
    if (!activeProtocolServer || busyAction) return;
    setBusyAction(`${protocol}:${action}`);
    try {
      const res = await manageProtocol(activeProtocolServer.id, protocol, action, port);
      notify(
        res.success
          ? lang === 'fa'
            ? `عملیات ${protocol} با موفقیت انجام شد.`
            : `${protocol} action applied.`
          : localizeApiError(res.output || 'Protocol command failed', undefined, lang),
        res.success ? 'success' : 'error'
      );
    } catch (err: any) {
      notify(
        localizeApiError(err?.message, err?.status, lang) ||
          (lang === 'fa' ? 'عملیات پروتکل ناموفق بود.' : 'Protocol error'),
        'error'
      );
    } finally {
      setBusyAction(null);
    }
  };

  const formatAuthBadge = (srv: Server) => {
    if (srv.mode === 'local') return lang === 'fa' ? 'سرور محلی اوبونتو' : 'Local Ubuntu';
    if (srv.authType === 'managed_key') return lang === 'fa' ? 'کلید Ed25519 پنل' : 'Managed Ed25519';
    if (srv.authType === 'key') return lang === 'fa' ? 'کلید SSH اختصاصی' : 'SSH Key';
    return lang === 'fa' ? 'رمز عبور SSH' : 'SSH Password';
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-zinc-950 dark:text-zinc-50">
            {t('servers.title')}
          </h1>
          <p className="text-sm text-zinc-500 dark:text-zinc-400 mt-1">{t('servers.subtitle')}</p>
        </div>
        <div className="grid grid-cols-1 sm:flex sm:items-center gap-2.5 w-full sm:w-auto shrink-0">
          <button
            type="button"
            onClick={openAddManual}
            className="h-10 sm:h-9 px-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-zinc-800 dark:text-zinc-200 text-sm font-medium inline-flex items-center justify-center gap-2 whitespace-nowrap transition-colors"
          >
            <Plus className="w-4 h-4 text-zinc-500 shrink-0" />
            <span>{t('servers.addManual')}</span>
          </button>
          <button
            type="button"
            onClick={() => setOnboardingOpen(true)}
            className="h-10 sm:h-9 px-4 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-medium inline-flex items-center justify-center gap-2 whitespace-nowrap transition-colors"
          >
            <Zap className="w-4 h-4 shrink-0" />
            <span>{t('servers.installCmd')}</span>
            <span className="text-xs font-medium bg-zinc-950/40 text-white px-1.5 py-0.5 rounded whitespace-nowrap">
              {lang === 'fa' ? 'پیشنهادی' : 'Recommended'}
            </span>
          </button>
        </div>
      </div>

      <dl className="grid grid-cols-3 gap-3 sm:gap-6 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-4 sm:px-6 py-4">
        {[
          { title: lang === 'fa' ? 'کل سرورها' : 'All servers', value: servers.length, color: 'bg-zinc-400' },
          { title: t('common.online'), value: onlineCount, color: 'bg-teal-500' },
          { title: t('common.offline'), value: servers.length - onlineCount, color: 'bg-rose-500' },
        ].map(metric => (
          <div key={metric.title} className="flex flex-wrap items-center justify-between gap-2 border-zinc-200 dark:border-zinc-800 not-first:border-s not-first:ps-3 sm:not-first:ps-6">
            <dt className="text-sm inline-flex items-center gap-2"><span className={'size-2 rounded-full ' + metric.color} />{metric.title}</dt>
            <dd className="font-bold tabular-nums text-xl sm:text-2xl">{metric.value}</dd>
          </div>
        ))}
      </dl>

      {/* Pending Outbox Sync Queue Banner */}
      {totalPendingSync > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-lg border border-amber-500/30 bg-amber-500/5 text-sm">
          <div className="flex items-center gap-2.5 text-amber-800 dark:text-amber-300">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              {lang === 'fa'
                ? `${totalPendingSync} عملیات همگام‌سازی کاربر در صف انتظار بازیابی نودها قرار دارد (به‌صورت خودکار مجدداً اجرا می‌شود).`
                : `${totalPendingSync} queued user sync operation(s) waiting for node recovery (auto-replayed every minute).`}
            </span>
          </div>
          <button
            type="button"
            disabled={busyAction === 'retry-queue'}
            onClick={handleRetrySyncQueue}
            className="h-8.5 px-3.5 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-60 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busyAction === 'retry-queue' ? 'animate-spin' : ''}`} />
            <span>{t('servers.retryQueue')}</span>
          </button>
        </div>
      )}

      {servers.length === 0 ? (
        <Card className="py-12 text-center space-y-4">
          <div className="w-11 h-11 rounded-full bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 flex items-center justify-center mx-auto text-zinc-500">
            <ServerIcon className="w-5 h-5" />
          </div>
          <div className="space-y-1 max-w-md mx-auto">
            <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
              {lang === 'fa' ? 'هنوز هیچ نودی به پنل متصل نشده است.' : 'No Ubuntu nodes connected yet.'}
            </p>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
              {lang === 'fa'
                ? 'ساده‌ترین راه، اجرای یک دستور روی سرور اوبونتو است تا پنل خودش کلید امن را نصب و سرور را متصل کند. اگر ترجیح می‌دهید اطلاعات SSH را خودتان وارد کنید، از «اتصال مستقیم» یا «افزودن دستی» استفاده کنید.'
                : 'The easiest way is running one command on your Ubuntu server so the panel installs its secure key and connects automatically. You can also use direct SSH or add a server manually.'}
            </p>
          </div>
          <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-center gap-2.5 max-w-md mx-auto">
            <button
              type="button"
              onClick={() => setOnboardingOpen(true)}
              className="h-10 px-4 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors"
            >
              <Zap className="w-3.5 h-3.5" />
              <span>{t('servers.installCmd')}</span>
            </button>
            <button
              type="button"
              onClick={openAddManual}
              className="h-10 px-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-zinc-800 dark:text-zinc-200 text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{t('servers.addManual')}</span>
            </button>
          </div>
        </Card>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
          {servers.map(srv => {
            const pools = groups.filter(g => g.serverIds.includes(srv.id));
            const assignedUsers = pools.reduce((total, group) => total + (usersByGroup.get(group.id) ?? 0), 0);
            const portChips = [
              { label: 'SSH', hint: protocolHint('ssh', lang), port: srv.sshPort },
              ...(srv.enableDropbear ? [{ label: 'Dropbear', hint: protocolHint('dropbear', lang), port: srv.dropbearPort }] : []),
              ...(srv.enableWs ? [{ label: 'WS', hint: protocolHint('ws', lang), port: srv.wsPort }] : []),
              ...(srv.enableStunnel ? [{ label: 'TLS', hint: protocolHint('stunnel', lang), port: srv.stunnelPort }] : []),
              ...(srv.enableUdpGw ? [{ label: 'UDPGW', hint: protocolHint('udpgw', lang), port: srv.udpgwPort }] : []),
            ];

            return (
              <Card key={srv.id} className="space-y-4 min-w-0">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="flex items-start gap-3 min-w-0">
                    <div className="p-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-zinc-600 dark:text-zinc-300 shrink-0">
                      <ServerIcon className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-base font-semibold text-zinc-950 dark:text-zinc-50 truncate">
                          {srv.name}
                        </h3>
                        <span
                          className={`text-xs font-medium ${
                            srv.status === 'online'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-rose-700 dark:text-rose-400'
                          }`}
                        >
                          {srv.status === 'online' ? t('common.online') : t('common.offline')}
                        </span>
                        {srv.hostFingerprint && (
                          <span
                            title={`${t('servers.pinnedHost')}: ${srv.hostFingerprint}`}
                            className="text-emerald-700 dark:text-emerald-400 inline-flex items-center"
                          >
                            <ShieldCheck className="w-3.5 h-3.5" />
                          </span>
                        )}
                        {typeof srv.latencyMs === 'number' && srv.latencyMs > 0 && srv.status === 'online' && (
                          <span dir="ltr" className="text-[11px] font-mono tabular-nums text-zinc-600 dark:text-zinc-400">
                            {srv.latencyMs}ms
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-zinc-500 dark:text-zinc-400 mt-1">
                        <span dir="ltr" className="font-mono tabular-nums [overflow-wrap:anywhere]">
                          {srv.ip}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{srv.location}</span>
                        <span aria-hidden="true">·</span>
                        <span>{formatAuthBadge(srv)}</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2 items-center text-xs">
                    <span className="inline-flex items-center gap-1.5 font-semibold"><Users className="size-4" />{assignedUsers} {lang === 'fa' ? 'کاربر' : 'assigned users'}</span>
                    <Link to="/admin/groups" className="rounded-lg px-2 py-1.5 bg-zinc-100 dark:bg-zinc-800 hover:underline [overflow-wrap:anywhere]">
                      {pools.length ? (lang === 'fa' ? 'گروه · ' : 'Groups · ') + pools.map(g => g.name).join(lang === 'fa' ? '، ' : ', ')
                        : (lang === 'fa' ? 'افزودن به گروه' : 'Assign to group')}
                    </Link>
                  </div>
                </div>

                {srv.status === 'offline' && srv.lastError && (
                  <div className="text-xs text-rose-700 dark:text-rose-400 bg-rose-500/5 border border-rose-500/20 rounded-lg px-3 py-2 flex items-center gap-2">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{localizeApiError(srv.lastError, undefined, lang)}</span>
                  </div>
                )}

                {(srv.dropbearCompat === 'unreliable' ||
                  srv.dropbearCompat === 'incomplete' ||
                  (srv.enableDropbear && normalizeDropbearCompatStatus(srv.dropbearCompat) === 'unknown')) &&
                  (() => {
                    const warning = dropbearAdminWarning(srv.dropbearCompat, srv.dropbearCompatReason, lang);
                    return warning ? (
                      <div className="text-xs text-amber-800 dark:text-amber-300 bg-amber-500/5 border border-amber-500/25 rounded-lg px-3 py-2 flex items-start gap-2 leading-relaxed">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span>{warning}</span>
                      </div>
                    ) : null;
                  })()}
                {(srv.sessionsStatus === 'incomplete' || srv.trafficStatus === 'incomplete') && (
                  <div className="text-xs text-amber-800 dark:text-amber-300 bg-amber-500/5 border border-amber-500/25 rounded-lg px-3 py-2 flex items-start gap-2 leading-relaxed">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>
                      {lang === 'fa'
                        ? `داده‌های ناقص نود: ${[
                            srv.sessionsStatus === 'incomplete' ? `نشست (${srv.sessionsReason || 'نامشخص'})` : '',
                            srv.trafficStatus === 'incomplete' ? `مصرف (${srv.trafficReason || 'نامشخص'})` : '',
                          ].filter(Boolean).join('، ')}. آخرین مقادیر حفظ شده‌اند و صفر قطعی گزارش نمی‌شوند.`
                        : `Incomplete node data: ${[
                            srv.sessionsStatus === 'incomplete' ? `sessions (${srv.sessionsReason || 'unknown'})` : '',
                            srv.trafficStatus === 'incomplete' ? `usage (${srv.trafficReason || 'unknown'})` : '',
                          ].filter(Boolean).join(', ')}. Last known values were preserved and are not reported as definite zero.`}
                    </span>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <ProgressBar label="CPU" value={srv.cpuUsage} max={100} secondaryLabel={`${srv.cpuUsage.toFixed(1)}%`} />
                  <ProgressBar label="RAM" value={srv.ramUsage} max={100} secondaryLabel={`${srv.ramUsage.toFixed(1)}%`} />
                  <ProgressBar
                    label={lang === 'fa' ? 'دیسک' : 'Disk'}
                    value={srv.diskUsage || 0}
                    max={100}
                    secondaryLabel={`${(srv.diskUsage || 0).toFixed(0)}%`}
                  />
                </div>

                {/* RTL-clean inline protocol port badges */}
                <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2.5 text-xs">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {portChips.map(chip => (
                      <span
                        key={chip.label}
                        title={chip.hint}
                        dir="ltr"
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-zinc-100 dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800 font-mono tabular-nums text-[11px] text-zinc-700 dark:text-zinc-300"
                      >
                        <span className="text-zinc-500 dark:text-zinc-400">{chip.label}:</span>
                        <span className="font-semibold">{chip.port}</span>
                      </span>
                    ))}
                  </div>

                  <div className="flex items-center gap-3">
                    {(srv.pendingSyncCount || 0) > 0 && (
                      <button
                        type="button"
                        onClick={handleRetrySyncQueue}
                        className="text-amber-800 dark:text-amber-400 font-medium hover:underline whitespace-nowrap"
                      >
                        {lang === 'fa'
                          ? `${srv.pendingSyncCount} در صف همگام‌سازی`
                          : `${srv.pendingSyncCount} queued`}
                      </button>
                    )}
                  </div>
                </div>
                <details className="text-xs text-zinc-600 dark:text-zinc-300">
                  <summary className="py-1.5">{lang === 'fa' ? 'کاربرد هر روش اتصال' : 'What each connection method does'}</summary>
                  {portChips.map(chip => <p key={chip.label} className="mt-2"><bdi>{chip.label}</bdi> · {chip.hint}</p>)}
                </details>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-4 border-t border-zinc-200 dark:border-zinc-800">
                  <button
                    type="button"
                    disabled={cardBusy !== null}
                    onClick={() => void handleProbeServer(srv)}
                    className="inline-flex gap-1.5 items-center justify-center rounded-lg min-h-10 px-3 text-xs font-medium transition-colors border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50 disabled:cursor-not-allowed"
                    title={t('servers.probe')}
                    aria-label={t('servers.probe')}
                  >
                    {cardBusy === `${srv.id}:probe` ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Activity className="w-4 h-4" />
                    )}
                    <span>
                      {cardBusy === `${srv.id}:probe`
                        ? lang === 'fa'
                          ? 'در حال بررسی...'
                          : 'Checking...'
                        : t('servers.probe')}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={cardBusy !== null}
                    onClick={() => void handleSyncServerUsers(srv)}
                    className="inline-flex gap-1.5 items-center justify-center rounded-lg min-h-10 px-3 text-xs font-medium transition-colors border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50 disabled:cursor-not-allowed"
                    title={t('servers.syncUsers')}
                    aria-label={t('servers.syncUsers')}
                  >
                    {cardBusy === `${srv.id}:sync` ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Users className="w-4 h-4" />
                    )}
                    <span>
                      {cardBusy === `${srv.id}:sync`
                        ? lang === 'fa'
                          ? 'در حال همگام‌سازی...'
                          : 'Syncing...'
                        : t('servers.syncUsers')}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={cardBusy !== null}
                    onClick={() => setProtocolServer(srv)}
                    className="inline-flex gap-1.5 items-center justify-center rounded-lg min-h-10 px-3 text-xs font-semibold transition-colors bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                    title={t('servers.protocols')}
                    aria-label={t('servers.protocols')}
                  >
                    <Sliders className="w-4 h-4" />{t('servers.protocols')}
                  </button>
                  <button
                    type="button"
                    disabled={cardBusy !== null}
                    onClick={() => setLogsServer(srv)}
                    className="inline-flex gap-1.5 items-center justify-center rounded-lg min-h-10 px-3 text-xs font-medium transition-colors border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50"
                    title={t('servers.logs')}
                    aria-label={t('servers.logs')}
                  >
                    <Terminal className="w-4 h-4" />{t('servers.logs')}
                  </button>
                  <button
                    type="button"
                    disabled={cardBusy !== null}
                    onClick={() => openEditManual(srv)}
                    className="inline-flex gap-1.5 items-center justify-center rounded-lg min-h-10 px-3 text-xs font-medium transition-colors border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50"
                    title={t('common.edit')}
                    aria-label={t('common.edit')}
                  >
                    <Edit2 className="w-4 h-4" />{t('common.edit')}
                  </button>
                  {srv.mode !== 'local' && (
                    <button
                      type="button"
                      disabled={cardBusy !== null}
                      onClick={() => setConfirmDeleteServer(srv)}
                      className="inline-flex gap-1.5 items-center justify-center rounded-lg min-h-10 px-3 text-xs font-medium transition-colors text-rose-700 dark:text-rose-400 hover:bg-rose-500/10 disabled:opacity-50"
                      title={t('common.delete')}
                      aria-label={t('common.delete')}
                    >
                      <Trash2 className="w-4 h-4" />{t('common.delete')}
                    </button>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Modular Modals */}
      <NodeOnboardingModal
        isOpen={onboardingOpen}
        onClose={() => setOnboardingOpen(false)}
        groups={groups}
        onCompleted={refreshAllAdminData}
        onOpenManual={openManualFromOnboarding}
      />

      <NodeFormModal
        isOpen={isFormOpen}
        editingServer={editingServer}
        controlKey={controlKey}
        onClose={() => setIsFormOpen(false)}
        onSave={handleSaveManualNode}
      />

      <NodeProtocolsModal
        server={activeProtocolServer}
        busyAction={busyAction}
        onClose={() => setProtocolServer(null)}
        onAction={handleProtocolAction}
      />

      <NodeLogsModal server={logsServer} onClose={() => setLogsServer(null)} />

      {/* Confirm Delete Node Modal */}
      <ConfirmDialog
        isOpen={Boolean(confirmDeleteServer)}
        onClose={() => setConfirmDeleteServer(null)}
        onConfirm={handleDeleteServer}
        busy={deletingServer}
        title={t('servers.deleteConfirmTitle')}
        confirmLabel={t('common.delete')}
        tone="danger"
        icon={<Trash2 className="w-4 h-4" />}
      >
        {confirmDeleteServer && (
          <div className="space-y-2">
            <p className="font-medium text-zinc-900 dark:text-zinc-100">
              {confirmDeleteServer.name} (<span dir="ltr" className="font-mono">{confirmDeleteServer.ip}</span>)
            </p>
            <p>{t('servers.deleteConfirmDesc')}</p>
          </div>
        )}
      </ConfirmDialog>
    </div>
  );
}
