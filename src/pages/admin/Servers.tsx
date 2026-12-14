import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useLanguage } from '../../contexts/LanguageContext';
import { useApp } from '../../contexts/AppContext';
import { useToast } from '../../contexts/ToastContext';
import { apiRequest } from '../../lib/api';
import { copyToClipboard } from '../../lib/clipboard';
import { localizeApiError } from '../../lib/errors';
import { Card, ProgressBar } from '../../components/ui/Card';
import { Modal } from '../../components/ui/Modal';
import {
  ConnectionTestResult,
  ControlPlaneKeyInfo,
  EnrollmentStatusResponse,
  EnrollmentTokenResponse,
  Server,
} from '../../types';
import {
  Plus,
  Server as ServerIcon,
  Edit2,
  Trash2,
  Terminal,
  Sliders,
  RefreshCw,
  Users,
  Check,
  Copy,
  Activity,
  Zap,
  ShieldCheck,
  KeyRound,
  AlertTriangle,
  PlugZap,
  Clock,
  CheckCircle2,
  Radio,
  ChevronDown,
} from 'lucide-react';

const PROTOCOL_DEFS = [
  { key: 'openssh', label: 'OpenSSH', portKey: 'sshPort' as const, descEn: 'Primary SSH tunnel (Ubuntu 24.04 socket-aware)', descFa: 'تونل اصلی OpenSSH (سازگار با اوبونتو ۲۴.۰۴)' },
  { key: 'dropbear', label: 'Dropbear', portKey: 'dropbearPort' as const, descEn: 'Lightweight secondary SSH daemon', descFa: 'سرویس سبک SSH روی پورت جایگزین' },
  { key: 'udpgw', label: 'BadVPN UDPGW', portKey: 'udpgwPort' as const, descEn: 'UDP over TCP for voice calls & gaming', descFa: 'پشتیبانی UDP برای تماس صوتی و بازی آنلاین' },
  { key: 'ws', label: 'WebSocket-SSH', portKey: 'wsPort' as const, descEn: 'HTTP/WS upgrade tunnel wrapper', descFa: 'تونل WebSocket برای عبور از محدودیت شبکه' },
  { key: 'stunnel', label: 'Stunnel TLS', portKey: 'stunnelPort' as const, descEn: 'SSL/TLS encrypted SSH encapsulation', descFa: 'پوشش رمزنگاری‌شده TLS روی تونل SSH' },
];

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

  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingServer, setEditingServer] = useState<Server | null>(null);
  const [confirmDeleteServer, setConfirmDeleteServer] = useState<Server | null>(null);
  const [protocolServer, setProtocolServer] = useState<Server | null>(null);
  const [logsServer, setLogsServer] = useState<Server | null>(null);
  const [logsService, setLogsService] = useState('openssh');
  const [logLines, setLogLines] = useState<string[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [portInputs, setPortInputs] = useState<Record<string, number>>({});
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Control-plane Ed25519 key & Pre-flight connection test state
  const [controlKey, setControlKey] = useState<ControlPlaneKeyInfo | null>(null);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);
  const [testingConn, setTestingConn] = useState(false);

  // 2-Tab Zero-Friction Onboarding Modal (1-Command Live Auto-Join + Direct SSH Deploy)
  const [autoJoinOpen, setAutoJoinOpen] = useState(false);
  const [onboardingTab, setOnboardingTab] = useState<'auto_join' | 'direct_ssh'>('auto_join');

  const [enrollForm, setEnrollForm] = useState({
    name: '',
    location: 'Frankfurt, DE',
    groupId: '' as string,
    sshPort: 22,
    dropbearPort: 443,
    wsPort: 80,
    stunnelPort: 444,
    udpgwPort: 7300,
    panelUrl: typeof window !== 'undefined' ? window.location.origin : '',
  });
  const [enrollResult, setEnrollResult] = useState<EnrollmentTokenResponse | null>(null);
  const [enrollPollState, setEnrollPollState] = useState<EnrollmentStatusResponse | null>(null);
  const [enrollLoading, setEnrollLoading] = useState(false);

  const [directSshForm, setDirectSshForm] = useState({
    name: '',
    ip: '',
    sshPort: 22,
    targetSshPort: 22,
    sshUsername: 'root',
    authType: 'password' as 'password' | 'key',
    secret: '',
    location: 'Germany',
    groupId: '' as string,
    dropbearPort: 443,
    wsPort: 80,
    stunnelPort: 444,
    udpgwPort: 7300,
  });
  const [directDeploying, setDirectDeploying] = useState(false);
  const [showDirectAdvancedPorts, setShowDirectAdvancedPorts] = useState(false);

  const [formData, setFormData] = useState({
    name: '',
    ip: '',
    location: 'Frankfurt, DE',
    mode: 'remote' as 'local' | 'remote',
    authType: 'managed_key' as 'local' | 'managed_key' | 'key' | 'password',
    sshUsername: 'root',
    secret: '',
    hostFingerprint: '',
    sshPort: 22,
    dropbearPort: 443,
    wsPort: 80,
    stunnelPort: 444,
    udpgwPort: 7300,
    enableDropbear: true,
    enableWs: true,
    enableStunnel: true,
    enableUdpGw: true,
    customConfig: '',
  });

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
      openAutoJoin();
      setSearchParams({}, { replace: true });
    }
  }, [searchParams]);

  // Live 3-second polling while waiting for 1-command enrollment callback
  useEffect(() => {
    if (!autoJoinOpen || onboardingTab !== 'auto_join' || !enrollResult) return;
    if (enrollPollState?.status === 'enrolled' || enrollPollState?.status === 'expired') return;

    let cancelled = false;
    const poll = async () => {
      try {
        const res = await apiRequest<EnrollmentStatusResponse>(
          `/api/servers/enroll/status/${encodeURIComponent(enrollResult.token)}`,
          { silent: true }
        );
        if (cancelled) return;
        setEnrollPollState(res);
        if (res.status === 'enrolled') {
          await refreshAllAdminData();
          notify(
            lang === 'fa'
              ? `نود ${res.server?.name || ''} با موفقیت به پنل متصل شد.`
              : `Node ${res.server?.name || ''} joined and verified automatically.`
          );
        }
      } catch {
        // Transient network hiccup; keep polling
      }
    };

    const timer = window.setInterval(poll, 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [autoJoinOpen, onboardingTab, enrollResult, enrollPollState?.status, refreshAllAdminData, notify, lang]);

  // Keep modal server reference synced with latest server list
  const activeProtocolServer = protocolServer
    ? servers.find(s => s.id === protocolServer.id) || protocolServer
    : null;

  const openAutoJoin = () => {
    setOnboardingTab('auto_join');
    setEnrollResult(null);
    setEnrollPollState(null);
    setEnrollForm({
      name: '',
      location: 'Germany',
      groupId: groups[0] ? String(groups[0].id) : '',
      sshPort: 22,
      dropbearPort: 443,
      wsPort: 80,
      stunnelPort: 444,
      udpgwPort: 7300,
      panelUrl: typeof window !== 'undefined' ? window.location.origin : '',
    });
    setDirectSshForm({
      name: '',
      ip: '',
      sshPort: 22,
      targetSshPort: 22,
      sshUsername: 'root',
      authType: 'password',
      secret: '',
      location: 'Germany',
      groupId: groups[0] ? String(groups[0].id) : '',
      dropbearPort: 443,
      wsPort: 80,
      stunnelPort: 444,
      udpgwPort: 7300,
    });
    setShowDirectAdvancedPorts(false);
    setAutoJoinOpen(true);
    void loadControlKey();
  };

  const openAdd = () => {
    setEditingServer(null);
    setTestResult(null);
    setFormData({
      name: '',
      ip: '',
      location: 'Germany',
      mode: 'remote',
      authType: 'managed_key',
      sshUsername: 'root',
      secret: '',
      hostFingerprint: '',
      sshPort: 22,
      dropbearPort: 443,
      wsPort: 80,
      stunnelPort: 444,
      udpgwPort: 7300,
      enableDropbear: true,
      enableWs: true,
      enableStunnel: true,
      enableUdpGw: true,
      customConfig: '',
    });
    setIsFormOpen(true);
    void loadControlKey();
  };

  const openEdit = (srv: Server) => {
    setEditingServer(srv);
    setTestResult(null);
    setFormData({
      name: srv.name,
      ip: srv.ip,
      location: srv.location,
      mode: srv.mode,
      authType: srv.authType || (srv.mode === 'local' ? 'local' : 'managed_key'),
      sshUsername: srv.sshUsername || 'root',
      secret: '',
      hostFingerprint: srv.hostFingerprint || '',
      sshPort: srv.sshPort,
      dropbearPort: srv.dropbearPort,
      wsPort: srv.wsPort,
      stunnelPort: srv.stunnelPort,
      udpgwPort: srv.udpgwPort,
      enableDropbear: srv.enableDropbear,
      enableWs: srv.enableWs,
      enableStunnel: srv.enableStunnel,
      enableUdpGw: srv.enableUdpGw,
      customConfig: srv.customConfig || '',
    });
    setIsFormOpen(true);
    void loadControlKey();
  };

  const openProtocols = (srv: Server) => {
    setProtocolServer(srv);
    setPortInputs({
      openssh: srv.sshPort,
      dropbear: srv.dropbearPort,
      udpgw: srv.udpgwPort,
      ws: srv.wsPort,
      stunnel: srv.stunnelPort,
    });
  };

  const fetchServerLogs = async (srv: Server, svc: string) => {
    setLogsLoading(true);
    try {
      const res = await apiRequest<{ lines: string[] }>(
        `/api/servers/${srv.id}/logs?service=${encodeURIComponent(svc)}`
      );
      setLogLines(res.lines || []);
    } catch (err: any) {
      notify(err?.message || 'Failed to read logs', 'error');
    } finally {
      setLogsLoading(false);
    }
  };

  const handlePreFlightTest = async () => {
    if (formData.mode !== 'local' && !formData.ip.trim()) {
      notify(lang === 'fa' ? 'ابتدا آدرس IP یا دامنه سرور را وارد کنید.' : 'Enter node IP or hostname first.', 'error');
      return;
    }
    setTestingConn(true);
    setTestResult(null);
    try {
      const res = await apiRequest<ConnectionTestResult>('/api/servers/test-connection', {
        method: 'POST',
        body: {
          serverId: editingServer?.id,
          ip: formData.ip.trim(),
          sshPort: formData.sshPort,
          sshUsername: formData.sshUsername,
          authType: formData.mode === 'local' ? 'local' : formData.authType,
          secret: formData.secret,
          expectedFingerprint: formData.hostFingerprint,
        },
      });
      setTestResult(res);
      if (res.ok && res.hostFingerprint && res.hostFingerprint !== 'LOCAL-UNIX-DIRECT') {
        setFormData(prev => ({ ...prev, hostFingerprint: res.hostFingerprint }));
      }
    } catch (err: any) {
      notify(err?.message || 'Connection test failed', 'error');
    } finally {
      setTestingConn(false);
    }
  };

  const handleGenerateEnrollToken = async (e: React.FormEvent) => {
    e.preventDefault();
    setEnrollLoading(true);
    try {
      const res = await apiRequest<EnrollmentTokenResponse>('/api/servers/enroll/token', {
        method: 'POST',
        body: {
          name: enrollForm.name,
          location: enrollForm.location,
          groupId: enrollForm.groupId ? Number(enrollForm.groupId) : null,
          sshPort: enrollForm.sshPort,
          dropbearPort: enrollForm.dropbearPort,
          wsPort: enrollForm.wsPort,
          stunnelPort: enrollForm.stunnelPort,
          udpgwPort: enrollForm.udpgwPort,
          panelUrl: enrollForm.panelUrl.trim(),
        },
      });
      setEnrollResult(res);
      setEnrollPollState({ status: 'pending' });
      notify(lang === 'fa' ? 'دستور یک‌بارمصرف اتصال نود ساخته شد.' : 'Single-use auto-join command generated.');
    } catch (err: any) {
      notify(err?.message || 'Failed to generate enrollment command', 'error');
    } finally {
      setEnrollLoading(false);
    }
  };

  const handleDirectSshBootstrap = async (e: React.FormEvent) => {
    e.preventDefault();
    setDirectDeploying(true);
    try {
      await apiRequest('/api/servers/bootstrap-ssh', {
        method: 'POST',
        body: {
          name: directSshForm.name.trim(),
          ip: directSshForm.ip.trim(),
          sshPort: Number(directSshForm.sshPort),
          targetSshPort: Number(directSshForm.targetSshPort || directSshForm.sshPort),
          sshUsername: directSshForm.sshUsername.trim() || 'root',
          authType: directSshForm.authType,
          secret: directSshForm.secret,
          location: directSshForm.location.trim() || 'Remote',
          groupId: directSshForm.groupId ? Number(directSshForm.groupId) : null,
          dropbearPort: Number(directSshForm.dropbearPort),
          wsPort: Number(directSshForm.wsPort),
          stunnelPort: Number(directSshForm.stunnelPort),
          udpgwPort: Number(directSshForm.udpgwPort),
        },
      });
      await refreshAllAdminData();
      setAutoJoinOpen(false);
      notify(
        lang === 'fa'
          ? 'کلید Ed25519 نصب شد و نود با تمام سرویس‌ها به پنل اضافه شد.'
          : 'Ed25519 key installed and node deployed automatically.'
      );
    } catch (err: any) {
      notify(err?.message || 'Direct SSH deployment failed', 'error');
    } finally {
      setDirectDeploying(false);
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

  const handleSaveServer = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyAction('save');
    try {
      if (editingServer) {
        await updateServer(editingServer.id, formData);
        notify(lang === 'fa' ? 'تنظیمات نود بروزرسانی شد.' : 'Node configuration updated.');
      } else {
        await createServer(formData);
        notify(lang === 'fa' ? 'نود جدید با موفقیت اضافه شد.' : 'Node added successfully.');
      }
      setIsFormOpen(false);
    } catch (err: any) {
      notify(err?.message || 'Save failed', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleProtocolAction = async (protocol: string, action: string, port?: number) => {
    if (!activeProtocolServer) return;
    const key = `${protocol}:${action}`;
    setBusyAction(key);
    try {
      const res = await manageProtocol(activeProtocolServer.id, protocol, action, port);
      notify(
        res.success
          ? lang === 'fa'
            ? `عملیات ${protocol} با موفقیت انجام شد.`
            : `${protocol} action applied.`
          : res.output || 'Command returned error',
        res.success ? 'success' : 'error'
      );
    } catch (err: any) {
      notify(err?.message || 'Protocol error', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyText = async (text: string) => {
    const ok = await copyToClipboard(text);
    if (ok) {
      notify(t('common.copied'));
    } else {
      notify(
        lang === 'fa'
          ? 'کپی خودکار در این مرورگر پشتیبانی نشد؛ لطفاً دستی کپی کنید.'
          : 'Clipboard access blocked; please copy manually.',
        'error'
      );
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
        <div className="grid grid-cols-2 sm:flex sm:items-center gap-2.5 w-full sm:w-auto shrink-0">
          <button
            type="button"
            onClick={openAdd}
            className="h-9.5 sm:h-9 px-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-zinc-800 dark:text-zinc-200 text-sm font-medium inline-flex items-center justify-center gap-2 whitespace-nowrap transition-colors"
          >
            <Plus className="w-4 h-4 text-zinc-500 shrink-0" />
            <span>{t('servers.addManual')}</span>
          </button>
          <button
            type="button"
            onClick={openAutoJoin}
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
              onClick={openAutoJoin}
              className="h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
            >
              <Zap className="w-3.5 h-3.5" />
              <span>{t('servers.installCmd')}</span>
            </button>
            <button
              type="button"
              onClick={openAdd}
              className="h-9 px-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-zinc-800 dark:text-zinc-200 text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{t('servers.addManual')}</span>
            </button>
          </div>
        </Card>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
          {servers.map(srv => (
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
                    <span dir="ltr" className="font-mono tabular-nums">{srv.ip}</span>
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
                        lang === 'fa'
                          ? `${r.synced} کاربر روی نود همگام‌سازی شد.`
                          : `Synced ${r.synced} user(s) onto node.`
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
                  onClick={() => openProtocols(srv)}
                  className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-zinc-500 hover:text-zinc-950 dark:hover:text-zinc-50 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-colors"
                  title={t('servers.protocols')}
                  aria-label={t('servers.protocols')}
                >
                  <Sliders className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setLogsServer(srv);
                    setLogsService('openssh');
                    void fetchServerLogs(srv, 'openssh');
                  }}
                  className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-zinc-500 hover:text-zinc-950 dark:hover:text-zinc-50 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-colors"
                  title={t('servers.logs')}
                  aria-label={t('servers.logs')}
                >
                  <Terminal className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => openEdit(srv)}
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

            {/* Clean unboxed protocol port summary */}
            <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono tabular-nums text-zinc-600 dark:text-zinc-400" dir="ltr">
                <span>SSH :{srv.sshPort}</span>
                {srv.enableDropbear && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>Dropbear :{srv.dropbearPort}</span>
                  </>
                )}
                {srv.enableWs && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>WS :{srv.wsPort}</span>
                  </>
                )}
                {srv.enableStunnel && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>TLS :{srv.stunnelPort}</span>
                  </>
                )}
                {srv.enableUdpGw && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>UDPGW :{srv.udpgwPort}</span>
                  </>
                )}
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
                  onClick={() => openProtocols(srv)}
                  className="text-emerald-600 dark:text-emerald-400 font-medium hover:underline whitespace-nowrap"
                >
                  {t('servers.protocols')}
                </button>
              </div>
            </div>
          </Card>
          ))}
        </div>
      )}

      {/* Zero-Friction Onboarding Modal: Tab 1 (Live 1-Command Auto-Join) + Tab 2 (Direct SSH Auto-Deploy) */}
      <Modal
        isOpen={autoJoinOpen}
        onClose={() => setAutoJoinOpen(false)}
        title={t('servers.installCmd')}
        subtitle={
          lang === 'fa'
            ? 'نصب خودکار کلید Ed25519، پین کردن اثرانگشت SSH، پیکربندی ۵ پروتکل و همگام‌سازی گروهی کاربران'
            : 'Installs managed Ed25519 key, pins SSH host fingerprint, deploys all 5 protocols, and batch-syncs pool users'
        }
        maxWidth="2xl"
        footer={
          onboardingTab === 'direct_ssh' ? (
            <div className="grid grid-cols-2 sm:flex sm:items-center sm:justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setAutoJoinOpen(false)}
                className="h-9.5 sm:h-9 px-4 sm:min-w-[104px] rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-sm font-medium text-zinc-700 dark:text-zinc-300 inline-flex items-center justify-center"
              >
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                form="nextshield-direct-ssh-form"
                disabled={directDeploying}
                className="h-9.5 sm:h-9 px-5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                <Zap className={`w-4 h-4 ${directDeploying ? 'animate-pulse' : ''}`} />
                <span>{directDeploying ? t('servers.directSshDeploying') : t('servers.directSshSubmit')}</span>
              </button>
            </div>
          ) : enrollResult ? (
            <div className="grid grid-cols-2 sm:flex sm:items-center sm:justify-end gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setEnrollResult(null);
                  setEnrollPollState(null);
                }}
                className="h-9.5 sm:h-9 px-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-sm font-medium text-zinc-700 dark:text-zinc-300 inline-flex items-center justify-center whitespace-nowrap"
              >
                {lang === 'fa' ? 'ساخت دستور جدید' : 'New Command'}
              </button>
              <button
                type="button"
                onClick={async () => {
                  await refreshAllAdminData();
                  setAutoJoinOpen(false);
                }}
                className="h-9.5 sm:h-9 px-5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                <Check className="w-4 h-4" />
                <span>{enrollPollState?.status === 'enrolled' ? t('common.confirm') : (lang === 'fa' ? 'بروزرسانی و بستن' : 'Refresh & Close')}</span>
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:flex sm:items-center sm:justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setAutoJoinOpen(false)}
                className="h-9.5 sm:h-9 px-4 sm:min-w-[104px] rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-sm font-medium text-zinc-700 dark:text-zinc-300 inline-flex items-center justify-center"
              >
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                form="nextshield-autojoin-form"
                disabled={enrollLoading}
                className="h-9.5 sm:h-9 px-5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                <Zap className="w-4 h-4" />
                <span>{lang === 'fa' ? 'تولید دستور یک‌بارمصرف' : 'Generate Join Command'}</span>
              </button>
            </div>
          )
        }
      >
        <div className="space-y-4">
          {/* 2-Tab Switcher */}
          <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
            <button
              type="button"
              onClick={() => setOnboardingTab('auto_join')}
              className={`h-8.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                onboardingTab === 'auto_join'
                  ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-zinc-50 shadow-2xs'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100'
              }`}
            >
              {t('servers.tabAutoJoin')}
            </button>
            <button
              type="button"
              onClick={() => setOnboardingTab('direct_ssh')}
              className={`h-8.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                onboardingTab === 'direct_ssh'
                  ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-zinc-50 shadow-2xs'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100'
              }`}
            >
              {t('servers.tabDirectSsh')}
            </button>
          </div>

          {onboardingTab === 'auto_join' ? (
            !enrollResult ? (
              <form id="nextshield-autojoin-form" onSubmit={handleGenerateEnrollToken} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">{t('servers.name')}</label>
                    <input
                      required
                      type="text"
                      value={enrollForm.name}
                      onChange={e => setEnrollForm({ ...enrollForm, name: e.target.value })}
                      placeholder={lang === 'fa' ? 'مثلاً آلمان ۲ — فرانکفورت' : 'Frankfurt Edge 02'}
                      className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm text-zinc-900 dark:text-zinc-100"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">{t('servers.location')}</label>
                    <input
                      required
                      type="text"
                      value={enrollForm.location}
                      onChange={e => setEnrollForm({ ...enrollForm, location: e.target.value })}
                      placeholder="Germany · EU"
                      className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm text-zinc-900 dark:text-zinc-100"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      {lang === 'fa' ? 'عضویت خودکار در گروه سرور' : 'Auto-Assign to Node Pool'}
                    </label>
                    <select
                      value={enrollForm.groupId}
                      onChange={e => setEnrollForm({ ...enrollForm, groupId: e.target.value })}
                      className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm text-zinc-900 dark:text-zinc-100"
                    >
                      <option value="">{lang === 'fa' ? 'بدون گروه (تخصیص دستی بعدی)' : 'None (Assign later)'}</option>
                      {groups.map(g => (
                        <option key={g.id} value={g.id}>
                          {g.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      {lang === 'fa' ? 'آدرس عمومی پنل (Callback URL)' : 'Panel Public URL (Callback)'}
                    </label>
                    <input
                      required
                      type="url"
                      dir="ltr"
                      value={enrollForm.panelUrl}
                      onChange={e => setEnrollForm({ ...enrollForm, panelUrl: e.target.value })}
                      placeholder="https://panel.example.com"
                      className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono text-zinc-900 dark:text-zinc-100"
                    />
                  </div>
                </div>

                <div className="space-y-2">
            <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
              {t('servers.protocols')}
            </span>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {(
                [
                  { key: 'enableDropbear' as const, label: 'Dropbear' },
                  { key: 'enableWs' as const, label: 'WebSocket' },
                  { key: 'enableStunnel' as const, label: 'Stunnel TLS' },
                  { key: 'enableUdpGw' as const, label: 'UDPGW' },
                ]
              ).map(toggle => (
                <label
                  key={toggle.key}
                  className="flex items-center gap-2 px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/60 cursor-pointer text-xs font-medium text-zinc-700 dark:text-zinc-300"
                >
                  <input
                    type="checkbox"
                    checked={formData[toggle.key]}
                    onChange={e => setFormData({ ...formData, [toggle.key]: e.target.checked })}
                    className="w-4 h-4 rounded border-zinc-300 dark:border-zinc-700 text-emerald-600 focus:ring-emerald-500"
                  />
                  <span>{toggle.label}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                  {[
                    { key: 'sshPort' as const, label: 'SSH' },
                    { key: 'dropbearPort' as const, label: 'Dropbear' },
                    { key: 'wsPort' as const, label: 'WebSocket' },
                    { key: 'stunnelPort' as const, label: 'Stunnel TLS' },
                    { key: 'udpgwPort' as const, label: 'UDPGW' },
                  ].map(p => (
                    <div key={p.key} className="space-y-1">
                      <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">{p.label}</label>
                      <input
                        type="number"
                        dir="ltr"
                        value={enrollForm[p.key]}
                        onChange={e => setEnrollForm({ ...enrollForm, [p.key]: Number(e.target.value) })}
                        className="w-full h-9 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-2.5 text-sm font-mono tabular-nums"
                      />
                    </div>
                  ))}
                </div>

                <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/70 p-3.5 text-xs text-zinc-600 dark:text-zinc-400 space-y-1.5 leading-relaxed">
                  <div className="flex items-center gap-2 font-medium text-zinc-900 dark:text-zinc-100">
                    <ShieldCheck className="w-4 h-4 text-emerald-500 shrink-0" />
                    <span>
                      {lang === 'fa'
                        ? 'بدون نیاز به رمز عبور روت یا کپی دستی کلید خصوصی'
                        : 'Zero password exchange & zero manual private-key copy-paste'}
                    </span>
                  </div>
                  <p>
                    {lang === 'fa'
                      ? 'توکن اتصال فقط ۱۵ دقیقه اعتبار دارد و بلافاصله پس از ثبت نود باطل می‌شود. این پنجره هر ۳ ثانیه وضعیت اتصال نود را به‌صورت زنده بررسی می‌کند.'
                      : 'The enrollment token expires in 15 minutes and burns atomically on first use. This window polls live every 3 seconds until the node completes setup.'}
                  </p>
                </div>
              </form>
            ) : (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                  <span className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 font-medium">
                    <Clock className="w-3.5 h-3.5" />
                    {lang === 'fa' ? 'اعتبار یک‌بارمصرف: ۱۵ دقیقه' : 'Single-use token valid for 15 minutes'}
                  </span>
                  <span dir="ltr" className="font-mono text-[11px] truncate max-w-[260px]">
                    {enrollResult.controlKeyFingerprint}
                  </span>
                </div>

                {/* Live Enrollment Polling Status Banner */}
                {enrollPollState?.status === 'enrolled' ? (
                  <div className="p-4 rounded-xl border border-emerald-500/40 bg-emerald-500/10 space-y-2">
                    <div className="flex items-center gap-2 text-sm font-semibold text-emerald-700 dark:text-emerald-300">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span>{t('servers.nodeJoined')}</span>
                    </div>
                    {enrollPollState.server && (
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono text-zinc-700 dark:text-zinc-200" dir="ltr">
                        <span>{enrollPollState.server.name}</span>
                        <span>·</span>
                        <span>{enrollPollState.server.ip}</span>
                        {enrollPollState.server.osInfo && (
                          <>
                            <span>·</span>
                            <span>{enrollPollState.server.osInfo}</span>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                ) : enrollPollState?.status === 'expired' ? (
                  <div className="p-3 rounded-lg border border-rose-500/30 bg-rose-500/10 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>{t('servers.tokenExpired')}</span>
                  </div>
                ) : (
                  <div className="p-3 rounded-lg border border-emerald-500/25 bg-emerald-500/5 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
                    <Radio className="w-4 h-4 shrink-0 animate-pulse" />
                    <span>{t('servers.waitingNode')}</span>
                  </div>
                )}

                <p className="text-sm text-zinc-600 dark:text-zinc-400 leading-relaxed">
                  {lang === 'fa'
                    ? 'این دستور را در ترمینال سرور اوبونتوی جدید (Ubuntu 20.04 / 22.04 / 24.04) اجرا کنید. پس از پایان اجرا، نود به‌صورت خودکار در پنل ثبت و آنلاین می‌شود:'
                    : 'Run this single command on your fresh Ubuntu 20.04–24.04 VPS as root. The node will install all tunnel services, pin its SSH fingerprint, and appear automatically:'}
                </p>

                <div className="flex items-center gap-2 p-3.5 rounded-lg bg-zinc-950 border border-zinc-800" dir="ltr">
                  <code className="text-xs font-mono text-emerald-400 flex-1 break-all leading-relaxed">
                    {enrollResult.command}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopyText(enrollResult.command)}
                    className="w-9 h-9 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 inline-flex items-center justify-center shrink-0 transition-colors"
                    title={t('common.copy')}
                    aria-label={t('common.copy')}
                  >
                    <Copy className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )
          ) : (
            /* Tab 2: Direct SSH Auto-Deploy (No Terminal Needed) */
            <form id="nextshield-direct-ssh-form" onSubmit={handleDirectSshBootstrap} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">{t('servers.name')}</label>
                  <input
                    required
                    type="text"
                    value={directSshForm.name}
                    onChange={e => setDirectSshForm({ ...directSshForm, name: e.target.value })}
                    placeholder={lang === 'fa' ? 'مثلاً هلند ۱ — آمستردام' : 'Amsterdam Edge 01'}
                    className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">{t('servers.ip')}</label>
                  <input
                    required
                    type="text"
                    dir="ltr"
                    value={directSshForm.ip}
                    onChange={e => setDirectSshForm({ ...directSshForm, ip: e.target.value })}
                    placeholder="203.0.113.20"
                    className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">{t('servers.sshUser')}</label>
                  <input
                    required
                    type="text"
                    dir="ltr"
                    value={directSshForm.sshUsername}
                    onChange={e => setDirectSshForm({ ...directSshForm, sshUsername: e.target.value })}
                    className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    {lang === 'fa' ? 'پورت فعلی SSH' : 'Current SSH Port'}
                  </label>
                  <input
                    required
                    type="number"
                    dir="ltr"
                    value={directSshForm.sshPort}
                    onChange={e => {
                      const nextPort = Number(e.target.value);
                      setDirectSshForm(prev => ({
                        ...prev,
                        sshPort: nextPort,
                        targetSshPort: prev.targetSshPort === prev.sshPort ? nextPort : prev.targetSshPort,
                      }));
                    }}
                    className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono tabular-nums"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">{t('servers.authType')}</label>
                  <select
                    value={directSshForm.authType}
                    onChange={e =>
                      setDirectSshForm({ ...directSshForm, authType: e.target.value as 'password' | 'key' })
                    }
                    className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm"
                  >
                    <option value="password">{t('servers.authPass')}</option>
                    <option value="key">{t('servers.authKey')}</option>
                  </select>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  {directSshForm.authType === 'password'
                    ? lang === 'fa'
                      ? 'رمز عبور موقت SSH (ذخیره نمی‌شود)'
                      : 'Temporary SSH Password (never stored)'
                    : t('servers.sshSecret')}
                </label>
                {directSshForm.authType === 'key' ? (
                  <textarea
                    required
                    rows={3}
                    dir="ltr"
                    value={directSshForm.secret}
                    onChange={e => setDirectSshForm({ ...directSshForm, secret: e.target.value })}
                    placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                    className="w-full bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg p-3 text-xs font-mono"
                  />
                ) : (
                  <input
                    required
                    type="password"
                    dir="ltr"
                    value={directSshForm.secret}
                    onChange={e => setDirectSshForm({ ...directSshForm, secret: e.target.value })}
                    className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono"
                  />
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">{t('servers.location')}</label>
                  <input
                    required
                    type="text"
                    value={directSshForm.location}
                    onChange={e => setDirectSshForm({ ...directSshForm, location: e.target.value })}
                    className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    {lang === 'fa' ? 'عضویت خودکار در گروه سرور' : 'Auto-Assign to Node Pool'}
                  </label>
                  <select
                    value={directSshForm.groupId}
                    onChange={e => setDirectSshForm({ ...directSshForm, groupId: e.target.value })}
                    className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm"
                  >
                    <option value="">{lang === 'fa' ? 'بدون گروه' : 'None'}</option>
                    {groups.map(g => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="rounded-lg border border-zinc-200 dark:border-zinc-800">
                <button
                  type="button"
                  onClick={() => setShowDirectAdvancedPorts(v => !v)}
                  aria-expanded={showDirectAdvancedPorts}
                  className="w-full flex items-center justify-between px-3.5 py-2.5 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-900/60 rounded-lg transition-colors"
                >
                  <span>
                    {lang === 'fa'
                      ? 'پورت‌های پیشرفته سرویس‌ها (اختیاری)'
                      : 'Advanced Ports (Optional)'}
                  </span>
                  <ChevronDown
                    className={`w-4 h-4 text-zinc-400 transition-transform ${
                      showDirectAdvancedPorts ? 'rotate-180' : ''
                    }`}
                  />
                </button>
                {showDirectAdvancedPorts && (
                  <div className="px-3.5 pb-3.5 pt-2 border-t border-zinc-200 dark:border-zinc-800 grid grid-cols-2 sm:grid-cols-5 gap-3">
                    {(
                      [
                        { key: 'targetSshPort' as const, label: lang === 'fa' ? 'SSH مقصد' : 'Target SSH' },
                        { key: 'dropbearPort' as const, label: 'Dropbear' },
                        { key: 'wsPort' as const, label: 'WebSocket' },
                        { key: 'stunnelPort' as const, label: 'Stunnel TLS' },
                        { key: 'udpgwPort' as const, label: 'UDPGW' },
                      ]
                    ).map(p => (
                      <div key={p.key} className="space-y-1">
                        <label
                          htmlFor={`direct-${p.key}`}
                          className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block"
                        >
                          {p.label}
                        </label>
                        <input
                          id={`direct-${p.key}`}
                          type="number"
                          min={1}
                          max={65535}
                          dir="ltr"
                          value={directSshForm[p.key]}
                          onChange={e =>
                            setDirectSshForm({ ...directSshForm, [p.key]: Number(e.target.value) })
                          }
                          className="w-full h-9 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-2.5 text-sm font-mono tabular-nums"
                        />
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/70 p-3 text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
                {lang === 'fa'
                  ? 'پنل یک‌بار از طریق SSH متصل می‌شود، کلید عمومی Ed25519 خود را نصب می‌کند، تمام سرویس‌های تونل (Dropbear, WS, Stunnel, UDPGW, BBR) را راه‌اندازی می‌کند و بدون ذخیره رمز عبور، نود را به حالت کلید مدیریت‌شده تبدیل می‌کند.'
                  : 'The panel connects once over SSH, installs its managed Ed25519 key, deploys the full Ubuntu tunnel stack (Dropbear, WS, Stunnel, UDPGW, BBR), pins the host key, and discards your temporary password.'}
              </div>
            </form>
          )}
        </div>
      </Modal>

      {/* Add / Edit Node Modal */}
      <Modal
        isOpen={isFormOpen}
        onClose={() => setIsFormOpen(false)}
        title={editingServer ? t('servers.edit') : t('servers.add')}
        maxWidth="2xl"
        footer={
          <div className="grid grid-cols-2 sm:flex sm:items-center sm:justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setIsFormOpen(false)}
              className="h-9.5 sm:h-9 px-4 sm:min-w-[104px] rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-sm font-medium text-zinc-700 dark:text-zinc-300 inline-flex items-center justify-center"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              form="nextshield-node-form"
              disabled={busyAction === 'save'}
              className="h-9.5 sm:h-9 px-5 sm:min-w-[132px] rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5"
            >
              <Check className="w-4 h-4" />
              <span>{t('common.save')}</span>
            </button>
          </div>
        }
      >
        <form id="nextshield-node-form" onSubmit={handleSaveServer} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">{t('servers.name')}</label>
              <input
                required
                type="text"
                value={formData.name}
                onChange={e => setFormData({ ...formData, name: e.target.value })}
                placeholder="Frankfurt Edge 01"
                className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm text-zinc-900 dark:text-zinc-100"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">{t('servers.ip')}</label>
              <input
                required
                type="text"
                dir="ltr"
                value={formData.ip}
                onChange={e => setFormData({ ...formData, ip: e.target.value })}
                placeholder="203.0.113.10"
                className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono text-zinc-900 dark:text-zinc-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">{t('servers.location')}</label>
              <input
                required
                type="text"
                value={formData.location}
                onChange={e => setFormData({ ...formData, location: e.target.value })}
                placeholder="Germany · EU"
                className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm text-zinc-900 dark:text-zinc-100"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">{t('servers.mode')}</label>
              <select
                value={formData.mode}
                onChange={e =>
                  setFormData({
                    ...formData,
                    mode: e.target.value as 'local' | 'remote',
                    authType: e.target.value === 'local' ? 'local' : 'managed_key',
                  })
                }
                className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm text-zinc-900 dark:text-zinc-100"
              >
                <option value="local">{t('servers.modeLocal')}</option>
                <option value="remote">{t('servers.modeRemote')}</option>
              </select>
            </div>
          </div>

          {formData.mode === 'remote' && (
            <div className="p-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">{t('servers.authType')}</label>
                  <select
                    value={formData.authType}
                    onChange={e =>
                      setFormData({
                        ...formData,
                        authType: e.target.value as 'managed_key' | 'key' | 'password',
                      })
                    }
                    className="w-full h-10 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm text-zinc-900 dark:text-zinc-100"
                  >
                    <option value="managed_key">{t('servers.authManaged')}</option>
                    <option value="key">{t('servers.authKey')}</option>
                    <option value="password">{t('servers.authPass')}</option>
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">{t('servers.sshUser')}</label>
                  <input
                    required
                    type="text"
                    dir="ltr"
                    value={formData.sshUsername}
                    onChange={e => setFormData({ ...formData, sshUsername: e.target.value })}
                    className="w-full h-10 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono text-zinc-900 dark:text-zinc-100"
                  />
                </div>
              </div>

              {formData.authType === 'managed_key' ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300 inline-flex items-center gap-1.5">
                      <KeyRound className="w-3.5 h-3.5 text-emerald-500" />
                      {lang === 'fa' ? 'کلید عمومی Ed25519 پنل (کپی روی سرور مقصد)' : 'Control-Plane Ed25519 Public Key'}
                    </span>
                    {controlKey && (
                      <button
                        type="button"
                        onClick={() => void handleCopyText(controlKey.publicKey)}
                        className="text-xs font-medium text-emerald-600 dark:text-emerald-400 hover:underline inline-flex items-center gap-1"
                      >
                        <Copy className="w-3 h-3" />
                        <span>{t('common.copy')}</span>
                      </button>
                    )}
                  </div>
                  <div
                    dir="ltr"
                    className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-3 py-2 text-[11px] font-mono text-zinc-600 dark:text-zinc-300 break-all select-all"
                  >
                    {controlKey?.publicKey ||
                      (lang === 'fa' ? 'در حال بارگذاری کلید Ed25519...' : 'Loading Ed25519 key...')}
                  </div>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    {t('servers.sshSecret')}{' '}
                    {editingServer?.hasSecret && (
                      <span className="text-zinc-400">
                        ({lang === 'fa' ? 'خالی = حفظ مقدار رمزنگاری‌شده فعلی' : 'empty = keep encrypted secret'})
                      </span>
                    )}
                  </label>
                  {formData.authType === 'key' ? (
                    <textarea
                      rows={3}
                      dir="ltr"
                      value={formData.secret}
                      onChange={e => setFormData({ ...formData, secret: e.target.value })}
                      placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                      className="w-full bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-lg p-3 text-xs font-mono text-zinc-900 dark:text-zinc-100"
                    />
                  ) : (
                    <input
                      type="password"
                      dir="ltr"
                      value={formData.secret}
                      onChange={e => setFormData({ ...formData, secret: e.target.value })}
                      className="w-full h-10 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono text-zinc-900 dark:text-zinc-100"
                    />
                  )}
                </div>
              )}

              {/* Pre-flight SSH Connection Test Strip */}
              <div className="pt-2 border-t border-zinc-200 dark:border-zinc-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="text-xs text-zinc-500 dark:text-zinc-400 min-w-0">
                  {testResult ? (
                    testResult.ok ? (
                      <span className="text-emerald-600 dark:text-emerald-400 inline-flex items-center gap-1.5 flex-wrap">
                        <ShieldCheck className="w-4 h-4 shrink-0" />
                        <span>
                          {lang === 'fa' ? 'اتصال برقرار شد' : 'Connected'} ·{' '}
                          <span dir="ltr" className="font-mono tabular-nums">{testResult.latencyMs}ms</span>
                          {testResult.osInfo ? ` · ${testResult.osInfo}` : ''}
                        </span>
                      </span>
                    ) : (
                      <span className="text-rose-600 dark:text-rose-400 inline-flex items-center gap-1.5">
                        <AlertTriangle className="w-4 h-4 shrink-0" />
                        <span className="truncate">{localizeApiError(testResult.error || '', undefined, lang)}</span>
                      </span>
                    )
                  ) : formData.hostFingerprint ? (
                    <span className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400">
                      <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                      <span dir="ltr" className="font-mono text-[11px] truncate">{formData.hostFingerprint}</span>
                    </span>
                  ) : (
                    <span>
                      {lang === 'fa'
                        ? 'قبل از ذخیره، اتصال SSH و اثرانگشت هاست را بررسی کنید.'
                        : 'Verify SSH reachability and pin host fingerprint before saving.'}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  disabled={testingConn}
                  onClick={handlePreFlightTest}
                  className="h-8.5 px-3 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-800 dark:text-zinc-200 inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
                >
                  <PlugZap className={`w-3.5 h-3.5 text-emerald-500 ${testingConn ? 'animate-pulse' : ''}`} />
                  <span>{testingConn ? t('servers.testingConn') : t('servers.testConn')}</span>
                </button>
              </div>
            </div>
          )}

          <div className="space-y-2">
            <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
              {t('servers.protocols')}
            </span>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {(
                [
                  { key: 'enableDropbear' as const, label: 'Dropbear' },
                  { key: 'enableWs' as const, label: 'WebSocket' },
                  { key: 'enableStunnel' as const, label: 'Stunnel TLS' },
                  { key: 'enableUdpGw' as const, label: 'UDPGW' },
                ]
              ).map(toggle => (
                <label
                  key={toggle.key}
                  className="flex items-center gap-2 px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/60 cursor-pointer text-xs font-medium text-zinc-700 dark:text-zinc-300"
                >
                  <input
                    type="checkbox"
                    checked={formData[toggle.key]}
                    onChange={e => setFormData({ ...formData, [toggle.key]: e.target.checked })}
                    className="w-4 h-4 rounded border-zinc-300 dark:border-zinc-700 text-emerald-600 focus:ring-emerald-500"
                  />
                  <span>{toggle.label}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">SSH</label>
              <input
                type="number"
                dir="ltr"
                value={formData.sshPort}
                onChange={e => setFormData({ ...formData, sshPort: Number(e.target.value) })}
                className="w-full h-9 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-2.5 text-sm font-mono tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">Dropbear</label>
              <input
                type="number"
                dir="ltr"
                value={formData.dropbearPort}
                onChange={e => setFormData({ ...formData, dropbearPort: Number(e.target.value) })}
                className="w-full h-9 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-2.5 text-sm font-mono tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">WebSocket</label>
              <input
                type="number"
                dir="ltr"
                value={formData.wsPort}
                onChange={e => setFormData({ ...formData, wsPort: Number(e.target.value) })}
                className="w-full h-9 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-2.5 text-sm font-mono tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">Stunnel TLS</label>
              <input
                type="number"
                dir="ltr"
                value={formData.stunnelPort}
                onChange={e => setFormData({ ...formData, stunnelPort: Number(e.target.value) })}
                className="w-full h-9 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-2.5 text-sm font-mono tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">UDPGW</label>
              <input
                type="number"
                dir="ltr"
                value={formData.udpgwPort}
                onChange={e => setFormData({ ...formData, udpgwPort: Number(e.target.value) })}
                className="w-full h-9 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-2.5 text-sm font-mono tabular-nums"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">{t('servers.customConfig')}</label>
            <textarea
              rows={2}
              dir="ltr"
              value={formData.customConfig}
              onChange={e => setFormData({ ...formData, customConfig: e.target.value })}
              placeholder={
                lang === 'fa'
                  ? 'لینک یا کانفیگ پشتیبان اختیاری برای کلاینت'
                  : 'Optional fallback URI or client payload'
              }
              className="w-full bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg p-3 text-xs font-mono text-zinc-900 dark:text-zinc-100"
            />
          </div>
        </form>
      </Modal>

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

      {/* Protocol & Port Control Modal */}
      <Modal
        isOpen={Boolean(activeProtocolServer)}
        onClose={() => setProtocolServer(null)}
        title={activeProtocolServer ? `${t('servers.protocols')} — ${activeProtocolServer.name}` : ''}
        subtitle={activeProtocolServer?.ip}
        maxWidth="2xl"
      >
        {activeProtocolServer && (
          <div className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {PROTOCOL_DEFS.map(proto => {
              const state = (activeProtocolServer.servicesStatus as any)?.[proto.key] || 'active';
              const isActive = state === 'active';
              return (
                <div key={proto.key} className="py-4 first:pt-0 last:pb-0 flex flex-col lg:flex-row lg:items-center justify-between gap-3.5">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2.5">
                      <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                        {proto.label}
                      </span>
                      <span
                        className={`text-xs font-medium ${
                          isActive ? 'text-emerald-600 dark:text-emerald-400' : 'text-zinc-500'
                        }`}
                      >
                        {isActive
                          ? t('common.active')
                          : state === 'inactive'
                          ? lang === 'fa'
                            ? 'غیرفعال'
                            : 'Inactive'
                          : state === 'not-installed'
                          ? lang === 'fa'
                            ? 'نصب نشده'
                            : 'Not installed'
                          : state}
                      </span>
                    </div>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                      {lang === 'fa' ? proto.descFa : proto.descEn}
                    </p>
                  </div>

                  <div className="grid grid-cols-2 sm:flex sm:items-center gap-2 shrink-0">
                    <input
                      type="number"
                      dir="ltr"
                      value={portInputs[proto.key] ?? activeProtocolServer[proto.portKey]}
                      onChange={e =>
                        setPortInputs(prev => ({ ...prev, [proto.key]: Number(e.target.value) }))
                      }
                      className="h-9 sm:w-20 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-2.5 text-xs font-mono tabular-nums text-zinc-900 dark:text-zinc-100"
                    />
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() =>
                        handleProtocolAction(
                          proto.key,
                          'port',
                          portInputs[proto.key] ?? activeProtocolServer[proto.portKey]
                        )
                      }
                      className="h-9 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium whitespace-nowrap inline-flex items-center justify-center transition-colors"
                    >
                      {lang === 'fa' ? 'تغییر پورت' : 'Apply Port'}
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => handleProtocolAction(proto.key, 'restart')}
                      className="h-9 px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>{lang === 'fa' ? 'ریستارت' : 'Restart'}</span>
                    </button>
                    {proto.key !== 'openssh' && (
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() =>
                          handleProtocolAction(proto.key, isActive ? 'stop' : 'start')
                        }
                        className="h-9 px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 inline-flex items-center justify-center whitespace-nowrap transition-colors"
                      >
                        {isActive ? (lang === 'fa' ? 'توقف' : 'Stop') : lang === 'fa' ? 'شروع' : 'Start'}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Modal>

      {/* Live Service Logs Modal */}
      <Modal
        isOpen={Boolean(logsServer)}
        onClose={() => setLogsServer(null)}
        title={logsServer ? `${t('servers.logs')} — ${logsServer.name}` : ''}
        maxWidth="2xl"
      >
        {logsServer && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1 p-1 rounded-lg bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 overflow-x-auto">
                {['openssh', 'dropbear', 'udpgw', 'ws', 'stunnel', 'fail2ban'].map(svc => (
                  <button
                    key={svc}
                    type="button"
                    onClick={() => {
                      setLogsService(svc);
                      void fetchServerLogs(logsServer, svc);
                    }}
                    className={`px-2.5 py-1 rounded-md text-xs font-mono transition-colors ${
                      logsService === svc
                        ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-zinc-50 shadow-2xs'
                        : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100'
                    }`}
                  >
                    {svc}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => fetchServerLogs(logsServer, logsService)}
                className="h-8 px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 text-xs font-medium inline-flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${logsLoading ? 'animate-spin' : ''}`} />
                <span>{t('common.refresh')}</span>
              </button>
            </div>

            <div
              dir="ltr"
              className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-950 text-zinc-200 p-4 font-mono text-xs h-72 overflow-y-auto space-y-1.5 leading-relaxed"
            >
              {logsLoading ? (
                <p className="text-zinc-500" dir={lang === 'fa' ? 'rtl' : 'ltr'}>
                  {lang === 'fa' ? 'در حال خواندن journalctl...' : 'Reading journalctl...'}
                </p>
              ) : logLines.length === 0 ? (
                <p className="text-zinc-500" dir={lang === 'fa' ? 'rtl' : 'ltr'}>
                  {lang === 'fa' ? 'هیچ لاگی برای این سرویس یافت نشد.' : 'No service log entries returned.'}
                </p>
              ) : (
                logLines.map((line, i) => (
                  <div key={i} className="break-all text-emerald-400/90">
                    {line}
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
