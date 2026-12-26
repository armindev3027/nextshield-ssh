import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useLanguage } from '../../contexts/LanguageContext';
import { useApp } from '../../contexts/AppContext';
import { useToast } from '../../contexts/ToastContext';
import { Card, ProgressBar } from '../../components/ui/Card';
import { Modal } from '../../components/ui/Modal';
import { NodeOnboardingModal } from '../../components/servers/NodeOnboardingModal';
import { ManualNodeFormPayload, NodeFormModal } from '../../components/servers/NodeFormModal';
import { NodeProtocolsModal } from '../../components/servers/NodeProtocolsModal';
import { NodeLogsModal } from '../../components/servers/NodeLogsModal';
import { apiRequest } from '../../lib/api';
import { localizeApiError } from '../../lib/errors';
import { ControlPlaneKeyInfo, Server } from '../../types';
import {
  Activity,
  AlertTriangle,
  Edit2,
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
  const [controlKey, setControlKey] = useState<ControlPlaneKeyInfo | null>(null);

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
      notify(err?.message || 'Queue retry failed', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleProtocolAction = async (protocol: string, action: string, port?: number) => {
    if (!activeProtocolServer) return;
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
      notify(err?.message || 'Protocol error', 'error');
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
            className="h-9.5 sm:h-9 px-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-zinc-800 dark:text-zinc-200 text-sm font-medium inline-flex items-center justify-center gap-2 whitespace-nowrap transition-colors"
          >
            <Plus className="w-4 h-4 text-zinc-500 shrink-0" />
            <span>{t('servers.addManual')}</span>
          </button>
          <button
            type="button"
            onClick={() => setOnboardingOpen(true)}
            className="h-9.5 sm:h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium inline-flex items-center justify-center gap-2 whitespace-nowrap transition-colors"
          >
            <Zap className="w-4 h-4 shrink-0" />
            <span>{t('servers.installCmd')}</span>
          </button>
        </div>
      </div>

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
                ? 'با اتصال یک‌دستوری یا نصب مستقیم SSH اولین سرور اوبونتوی خود را اضافه کنید تا کاربران و پروتکل‌ها روی آن همگام شوند.'
                : 'Use 1-Command Auto-Join, Direct SSH Auto-Deploy, or add a node manually to begin provisioning tunnels.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={() => setOnboardingOpen(true)}
              className="h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
            >
              <Zap className="w-3.5 h-3.5" />
              <span>{t('servers.installCmd')}</span>
            </button>
            <button
              type="button"
              onClick={openAddManual}
              className="h-9 px-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-zinc-800 dark:text-zinc-200 text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{t('servers.addManual')}</span>
            </button>
          </div>
        </Card>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
          {servers.map(srv => {
            const portChips = [
              { label: 'SSH', port: srv.sshPort },
              ...(srv.enableDropbear ? [{ label: 'Dropbear', port: srv.dropbearPort }] : []),
              ...(srv.enableWs ? [{ label: 'WS', port: srv.wsPort }] : []),
              ...(srv.enableStunnel ? [{ label: 'TLS', port: srv.stunnelPort }] : []),
              ...(srv.enableUdpGw ? [{ label: 'UDPGW', port: srv.udpgwPort }] : []),
            ];

            return (
              <Card key={srv.id} className="space-y-5">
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
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {srv.status === 'online' ? t('common.online') : t('common.offline')}
                        </span>
                        {srv.hostFingerprint && (
                          <span
                            title={`${t('servers.pinnedHost')}: ${srv.hostFingerprint}`}
                            className="text-emerald-600 dark:text-emerald-400 inline-flex items-center"
                          >
                            <ShieldCheck className="w-3.5 h-3.5" />
                          </span>
                        )}
                        {typeof srv.latencyMs === 'number' && srv.latencyMs > 0 && srv.status === 'online' && (
                          <span dir="ltr" className="text-[11px] font-mono tabular-nums text-zinc-400">
                            {srv.latencyMs}ms
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-zinc-500 dark:text-zinc-400 mt-1">
                        <span dir="ltr" className="font-mono tabular-nums">
                          {srv.ip}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{srv.location}</span>
                        <span aria-hidden="true">·</span>
                        <span>{formatAuthBadge(srv)}</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await probeServer(srv.id);
                          notify(lang === 'fa' ? 'آمار سرور بروزرسانی شد.' : 'Node telemetry refreshed.');
                        } catch (err: any) {
                          notify(err?.message || 'Probe failed', 'error');
                        }
                      }}
                      className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-zinc-500 hover:text-zinc-950 dark:hover:text-zinc-50 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-colors"
                      title={t('servers.probe')}
                      aria-label={t('servers.probe')}
                    >
                      <Activity className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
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
                          notify(err?.message || 'Sync failed', 'error');
                        }
                      }}
                      className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-zinc-500 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-colors"
                      title={t('servers.syncUsers')}
                      aria-label={t('servers.syncUsers')}
                    >
                      <Users className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setProtocolServer(srv)}
                      className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-zinc-500 hover:text-zinc-950 dark:hover:text-zinc-50 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-colors"
                      title={t('servers.protocols')}
                      aria-label={t('servers.protocols')}
                    >
                      <Sliders className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setLogsServer(srv)}
                      className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-zinc-500 hover:text-zinc-950 dark:hover:text-zinc-50 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-colors"
                      title={t('servers.logs')}
                      aria-label={t('servers.logs')}
                    >
                      <Terminal className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditManual(srv)}
                      className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-zinc-500 hover:text-zinc-950 dark:hover:text-zinc-50 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-colors"
                      title={t('common.edit')}
                      aria-label={t('common.edit')}
                    >
                      <Edit2 className="w-4 h-4" />
                    </button>
                    {srv.mode !== 'local' && (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteServer(srv)}
                        className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-rose-500 hover:bg-rose-500/10 transition-colors"
                        title={t('common.delete')}
                        aria-label={t('common.delete')}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>

                {srv.status === 'offline' && srv.lastError && (
                  <div className="text-xs text-rose-600 dark:text-rose-400 bg-rose-500/5 border border-rose-500/20 rounded-lg px-3 py-2 flex items-center gap-2">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{localizeApiError(srv.lastError, undefined, lang)}</span>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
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
                        className="text-amber-600 dark:text-amber-400 font-medium hover:underline whitespace-nowrap"
                      >
                        {lang === 'fa'
                          ? `${srv.pendingSyncCount} در صف همگام‌سازی`
                          : `${srv.pendingSyncCount} queued`}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setProtocolServer(srv)}
                      className="text-emerald-600 dark:text-emerald-400 font-medium hover:underline whitespace-nowrap"
                    >
                      {t('servers.protocols')}
                    </button>
                  </div>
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
      <Modal
        isOpen={Boolean(confirmDeleteServer)}
        onClose={() => setConfirmDeleteServer(null)}
        title={t('servers.deleteConfirmTitle')}
        maxWidth="md"
        footer={
          confirmDeleteServer ? (
            <div className="grid grid-cols-2 sm:flex sm:items-center sm:justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setConfirmDeleteServer(null)}
                className="h-9.5 sm:h-9 px-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-sm font-medium text-zinc-700 dark:text-zinc-300 inline-flex items-center justify-center"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await deleteServer(confirmDeleteServer.id);
                    setConfirmDeleteServer(null);
                    notify(lang === 'fa' ? 'نود با موفقیت حذف شد.' : 'Node removed.');
                  } catch (err: any) {
                    notify(err?.message || 'Delete failed', 'error');
                  }
                }}
                className="h-9.5 sm:h-9 px-4 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-sm font-medium inline-flex items-center justify-center"
              >
                {t('common.delete')}
              </button>
            </div>
          ) : undefined
        }
      >
        {confirmDeleteServer && (
          <div className="space-y-2 text-sm text-zinc-600 dark:text-zinc-300 leading-relaxed">
            <p className="font-medium text-zinc-900 dark:text-zinc-100">
              {confirmDeleteServer.name} (<span dir="ltr" className="font-mono">{confirmDeleteServer.ip}</span>)
            </p>
            <p>{t('servers.deleteConfirmDesc')}</p>
          </div>
        )}
      </Modal>
    </div>
  );
}
