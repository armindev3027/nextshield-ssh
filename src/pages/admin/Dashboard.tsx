import React from 'react';
import { useNavigate } from 'react-router-dom';
import { useLanguage } from '../../contexts/LanguageContext';
import { useApp } from '../../contexts/AppContext';
import { useToast } from '../../contexts/ToastContext';
import { Select } from '../../components/ui/Select';
import { FleetGuide } from '../../components/FleetGuide';
import { Card, ProgressBar } from '../../components/ui/Card';
import { formatBytes, formatDate } from '../../lib/format';
import {
  Server,
  Users,
  Radio,
  HardDrive,
  UserPlus,
  Layers,
  Plus,
  Download,
  AlertTriangle,
  Info,
} from 'lucide-react';
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from 'recharts';

export function AdminDashboard() {
  const { t, lang } = useLanguage();
  const { overview, servers, groups, settings, exportBackup } = useApp();
  const { notify } = useToast();
  const navigate = useNavigate();
  const accentColor = settings.primaryColor || '#10b981';

  const handleQuickBackup = async () => {
    try {
      const data = await exportBackup();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `nextshield-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      notify(lang === 'fa' ? 'فایل بکاپ با موفقیت دانلود شد.' : 'Backup file downloaded.');
    } catch (err: any) {
      notify(err?.message || 'Backup failed', 'error');
    }
  };

  const [serverId, setServerId] = React.useState<number | null>(null);
  const primaryServer = servers.find(s => s.id === serverId) ?? servers.find(s => s.status === 'online') ?? servers[0];
  const chartData = primaryServer?.statsHistory?.length ? primaryServer.statsHistory : [];

  const kpis = [
    {
      label: t('dashboard.totalServers'),
      value: overview ? `${overview.onlineServers} / ${overview.totalServers}` : `${servers.length}`,
      sub: lang === 'fa' ? 'از کل سرورها' : 'of all servers',
      icon: Server,
    },
    {
      label: t('dashboard.activeClients'),
      value: overview ? `${overview.activeUsers}` : '0',
      sub: overview ? `${t('dashboard.ofTotal')} ${overview.totalUsers}` : '0',
      icon: Users,
    },
    {
      label: t('dashboard.liveSessions'),
      value: overview ? `${overview.liveSessions}` : '0',
      sub: lang === 'fa' ? 'تونل متصل' : 'active tunnels',
      icon: Radio,
    },
    {
      label: t('dashboard.totalTraffic'),
      value: formatBytes(overview?.totalUsedBytes || 0),
      sub:
        overview && overview.totalQuotaBytes > 0
          ? `${t('dashboard.ofTotal')} ${formatBytes(overview.totalQuotaBytes)}`
          : t('common.unlimited'),
      icon: HardDrive,
    },
  ];

  return (
    <div className="space-y-6">
      {overview && !overview.hostExecutionEnabled && (
        <div className="flex items-start gap-3 px-4 py-3 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60 text-xs text-zinc-600 dark:text-zinc-400">
          <Info className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
          <span className="leading-relaxed">{t('dashboard.sandboxNotice')}</span>
        </div>
      )}

      {overview && overview.hostExecutionEnabled && overview.vaultSecretConfigured === false && (
        <div className="flex items-start gap-3 px-4 py-3 rounded-xl border border-amber-500/30 bg-amber-500/5 text-xs text-amber-800 dark:text-amber-300">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span className="leading-relaxed">
            {lang === 'fa'
              ? 'هشدار امنیتی پروداکشن: متغیر VAULT_SECRET در فایل .env تنظیم نشده است و کلید رمزنگاری روی دیسک ذخیره شده است. برای امنیت حداکثری، یک کلید ۳۲ بایتی در .env قرار دهید.'
              : 'Production security notice: VAULT_SECRET is not set in .env (using local disk fallback key). Configure a strong 32-byte VAULT_SECRET in .env for production hardening.'}
          </span>
        </div>
      )}

      {overview &&
        ((overview.unconfirmedRestrictions || 0) > 0 ||
          (overview.nodeCapabilityWarnings || 0) > 0 ||
          (overview.incompleteNodeCounters || 0) > 0) && (
          <div className="flex items-start gap-3 px-4 py-3 rounded-xl border border-rose-500/30 bg-rose-500/5 text-xs text-rose-800 dark:text-rose-300">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="space-y-1 leading-relaxed">
              {(overview.unconfirmedRestrictions || 0) > 0 && (
                <p>
                  {lang === 'fa'
                    ? `${overview.unconfirmedRestrictions} محدودیت کاربر تأییدنشده یا نامشخص است؛ موفقیت فرمان قفل به معنی توقف قطعی انتقال نیست. علت را در «کاربران» و «لاگ‌ها» ببینید.`
                    : `${overview.unconfirmedRestrictions} user restriction(s) are unconfirmed or unknown; lock command success is not proof that traffic stopped. Review reasons in Clients and Logs.`}
                </p>
              )}
              {(overview.nodeCapabilityWarnings || 0) > 0 && (
                <p>
                  {lang === 'fa'
                    ? `${overview.nodeCapabilityWarnings} نود هشدار یا وضعیت تأییدنشدهٔ سازگاری Dropbear دارند (انتساب ترافیک/نشست نامطمئن یا نامعلوم؛ ممکن است سهمیه و قطع اتصال قابل تأیید نباشد). سرویس، دسترسی‌ها و فایروال خودکار تغییر نکرده‌اند؛ در «سرورها» بررسی کنید.`
                    : `${overview.nodeCapabilityWarnings} node(s) have a Dropbear compatibility warning or unverified status (unreliable or unknown traffic/session attribution; quota or disconnection may not be verifiable). Services, access and firewall were not changed automatically; review in Servers.`}
                </p>
              )}
              {(overview.incompleteNodeCounters || 0) > 0 && (
                <p>
                  {lang === 'fa'
                    ? `${overview.incompleteNodeCounters} نود داده‌های ناقص مصرف/نشست دارند؛ آخرین مقادیر حفظ شده و به‌عنوان قطعی صفر گزارش نشده‌اند.`
                    : `${overview.incompleteNodeCounters} node(s) report incomplete usage/session data; last known values were preserved and are not reported as definite zero.`}
                </p>
              )}
            </div>
          </div>
        )}

      {overview && (overview.pendingSyncCount || 0) > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl border border-amber-500/30 bg-amber-500/5 text-xs text-amber-800 dark:text-amber-300">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              {lang === 'fa'
                ? `${overview.pendingSyncCount} عملیات همگام‌سازی کاربر در صف انتظار بازیابی نودها قرار دارد.`
                : `${overview.pendingSyncCount} queued user sync operation(s) awaiting node recovery.`}
            </span>
          </div>
          <button
            type="button"
            onClick={() => navigate('/admin/servers')}
            className="font-semibold underline whitespace-nowrap"
          >
            {t('nav.servers')}
          </button>
        </div>
      )}

      {overview && <FleetGuide />}

      {/* Top KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {kpis.map((item, idx) => {
          const Icon = item.icon;
          return (
            <Card key={idx} className="p-3 sm:p-5 flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">{item.label}</p>
                <p
                  dir="ltr"
                  className="text-lg sm:text-2xl font-bold tracking-tight text-zinc-950 dark:text-zinc-50 mt-2 tabular-nums inline-block"
                >
                  {item.value}
                </p>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">{item.sub}</p>
              </div>
              <div className="hidden sm:block p-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-zinc-600 dark:text-zinc-300 shrink-0">
                <Icon className="w-4 h-4" />
              </div>
            </Card>
          );
        })}
      </div>

      {/* Quick Action Bar */}
      <div className="flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          onClick={() => navigate('/admin/clients?action=new')}
          className="h-9.5 sm:h-9 px-4 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-medium transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap"
        >
          <UserPlus className="w-4 h-4 shrink-0" />
          <span>{t('dashboard.newUser')}</span>
        </button>
        <button
          type="button"
          onClick={() => navigate('/admin/clients?action=bulk')}
          className="h-9.5 sm:h-9 px-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-zinc-800 dark:text-zinc-200 text-sm font-medium transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap"
        >
          <Layers className="w-4 h-4 text-zinc-500 shrink-0" />
          <span>{t('dashboard.bulkUsers')}</span>
        </button>
        <button
          type="button"
          onClick={() => navigate('/admin/servers?action=new')}
          className="h-9.5 sm:h-9 px-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-zinc-800 dark:text-zinc-200 text-sm font-medium transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap"
        >
          <Plus className="w-4 h-4 text-zinc-500 shrink-0" />
          <span>{t('dashboard.addNode')}</span>
        </button>
        <button
          type="button"
          onClick={handleQuickBackup}
          className="h-9.5 sm:h-9 px-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-zinc-800 dark:text-zinc-200 text-sm font-medium transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap"
        >
          <Download className="w-4 h-4 text-zinc-500 shrink-0" />
          <span>{t('dashboard.exportBackup')}</span>
        </button>
      </div>

      {/* Main Split: Telemetry + Node Health */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        <Card className="lg:col-span-7 min-w-0 flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-zinc-200 dark:border-zinc-800">
            <div>
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                {t('dashboard.nodeHealth')}
              </h2>
              {primaryServer && (
                <Select aria-label={lang === 'fa' ? 'سرور نمودار' : 'Chart server'}
                  wrapperClassName="mt-2 w-48 max-w-full" className="h-10" value={primaryServer.id}
                  onChange={e => setServerId(Number(e.target.value))}>
                  {servers.map(s => <option key={s.id} value={s.id}>{s.name} · {s.status === 'online' ? t('common.online') : t('common.offline')}</option>)}
                </Select>
              )}
            </div>
            {primaryServer && (
              <div className="flex items-center gap-4 text-xs font-mono tabular-nums">
                <span className="text-emerald-700 dark:text-emerald-400">
                  CPU {primaryServer.cpuUsage.toFixed(1)}%
                </span>
                <span className="text-blue-600 dark:text-blue-400">
                  RAM {primaryServer.ramUsage.toFixed(1)}%
                </span>
              </div>
            )}
          </div>

          <div className="h-64 pt-4">
            {servers.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center gap-3">
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  {lang === 'fa'
                    ? 'هنوز هیچ سروری به کنترل‌پلین متصل نشده است.'
                    : 'No Ubuntu nodes connected yet.'}
                </p>
                <button
                  type="button"
                  onClick={() => navigate('/admin/servers?action=new')}
                  className="h-8.5 px-3.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium inline-flex items-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{t('dashboard.addNode')}</span>
                </button>
              </div>
            ) : chartData.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                  <defs>
                    <linearGradient id="cpuGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor={accentColor} stopOpacity={0.25} />
                      <stop offset="95%" stopColor={accentColor} stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="ramGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.2} />
                      <stop offset="95%" stopColor="#3b82f6" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(113,113,122,0.18)" vertical={false} />
                  <XAxis dataKey="time" stroke="#71717a" fontSize={11} tickLine={false} axisLine={false} />
                  <YAxis domain={[0, 100]} stroke="#71717a" fontSize={11} tickLine={false} axisLine={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#18181b',
                      borderColor: '#27272a',
                      borderRadius: '8px',
                      fontSize: '12px',
                      color: '#fafafa',
                    }}
                  />
                  <Area type="monotone" dataKey="cpu" name="CPU %" stroke={accentColor} fill="url(#cpuGrad)" strokeWidth={2} />
                  <Area type="monotone" dataKey="ram" name="RAM %" stroke="#3b82f6" fill="url(#ramGrad)" strokeWidth={2} />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-xs text-zinc-500">
                {lang === 'fa' ? 'در حال جمع‌آوری اولین نقاط نمودار...' : 'Collecting initial telemetry samples...'}
              </div>
            )}
          </div>
        </Card>

        <Card className="lg:col-span-5 flex flex-col">
          <div className="flex items-center justify-between pb-4 border-b border-zinc-200 dark:border-zinc-800">
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {t('nav.servers')}
            </h2>
            <button
              type="button"
              onClick={() => navigate('/admin/servers')}
              className="text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:underline"
            >
              {lang === 'fa' ? 'مدیریت همه' : 'Manage all'}
            </button>
          </div>
          <div className="divide-y divide-zinc-200 dark:divide-zinc-800 mt-1 max-h-80 overflow-y-auto pe-1">
            {servers.length === 0 ? (
              <div className="py-12 text-center space-y-2.5">
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  {lang === 'fa' ? 'اولین نود اوبونتوی خود را اضافه کنید.' : 'Add or deploy your first Ubuntu node.'}
                </p>
                <button
                  type="button"
                  onClick={() => navigate('/admin/servers?action=new')}
                  className="h-8 px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-800 dark:text-zinc-200 inline-flex items-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{t('dashboard.addNode')}</span>
                </button>
              </div>
            ) : (
              servers.map(srv => (
              <div key={srv.id} className="py-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2 text-sm">
                  <div className="min-w-0">
                    <button type="button" onClick={() => setServerId(srv.id)}
                      aria-pressed={srv.id === primaryServer?.id}
                      className="block max-w-full truncate text-start font-semibold hover:underline aria-pressed:text-emerald-700 dark:aria-pressed:text-emerald-300">
                      {srv.name}
                    </button>
                    <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400 break-words">
                      <bdi dir="ltr">{srv.ip}</bdi> · {groups.filter(g => g.serverIds.includes(srv.id)).map(g => g.name).join('، ') || (lang === 'fa' ? 'بدون گروه' : 'No group')}
                    </p>
                    <p dir="ltr" className="mt-1 text-xs text-zinc-500 dark:text-zinc-400" style={{ textAlign: lang === 'fa' ? 'right' : 'left' }}>
                      {['SSH', srv.enableDropbear && 'Dropbear', srv.enableWs && 'WS', srv.enableStunnel && 'TLS', srv.enableUdpGw && 'UDPGW'].filter(Boolean).join(' · ')}
                    </p>
                  </div>
                  <span
                    className={`text-xs font-medium shrink-0 ${
                      srv.status === 'online'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-rose-700 dark:text-rose-400'
                    }`}
                  >
                    {srv.status === 'online' ? t('common.online') : t('common.offline')}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <ProgressBar label="CPU" value={srv.cpuUsage} max={100} unit="%" secondaryLabel={`${srv.cpuUsage.toFixed(0)}%`} />
                  <ProgressBar label="RAM" value={srv.ramUsage} max={100} unit="%" secondaryLabel={`${srv.ramUsage.toFixed(0)}%`} />
                </div>
              </div>
              ))
            )}
          </div>
        </Card>
      </div>

      {/* Attention Watchlists: Expiring Soon & High Quota */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <div className="flex items-center justify-between pb-3 border-b border-zinc-200 dark:border-zinc-800">
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-500" />
              <span>{t('dashboard.expiringSoon')}</span>
            </h3>
            <span className="text-xs font-mono tabular-nums text-zinc-500">
              {overview?.expiringSoon.length || 0}
            </span>
          </div>
          <div className="mt-3 divide-y divide-zinc-200 dark:divide-zinc-800">
            {!overview || overview.expiringSoon.length === 0 ? (
              <p className="text-xs text-zinc-500 dark:text-zinc-400 py-4">{t('dashboard.noExpiring')}</p>
            ) : (
              overview.expiringSoon.map(u => (
                <div key={u.id} className="py-2.5 flex items-center justify-between text-sm">
                  <div>
                    <span className="font-medium text-zinc-900 dark:text-zinc-100">{u.name}</span>
                    <span className="text-xs font-mono text-zinc-500 ms-2">{u.username}</span>
                  </div>
                  <span className="text-xs font-medium tabular-nums text-amber-800 dark:text-amber-400">
                    {formatDate(u.expiresAt, lang)}
                  </span>
                </div>
              ))
            )}
          </div>
        </Card>

        <Card>
          <div className="flex items-center justify-between pb-3 border-b border-zinc-200 dark:border-zinc-800">
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {t('dashboard.nearQuota')}
            </h3>
            <span className="text-xs font-mono tabular-nums text-zinc-500">
              {overview?.nearQuota.length || 0}
            </span>
          </div>
          <div className="mt-3 divide-y divide-zinc-200 dark:divide-zinc-800">
            {!overview || overview.nearQuota.length === 0 ? (
              <p className="text-xs text-zinc-500 dark:text-zinc-400 py-4">{t('dashboard.noNearQuota')}</p>
            ) : (
              overview.nearQuota.map(u => (
                <div key={u.id} className="py-2.5 flex items-center justify-between text-sm">
                  <div>
                    <span className="font-medium text-zinc-900 dark:text-zinc-100">{u.name}</span>
                    <span className="text-xs font-mono text-zinc-500 ms-2">{u.username}</span>
                  </div>
                  <span className="text-xs font-mono tabular-nums text-rose-700 dark:text-rose-400">
                    {formatBytes(u.usedBytes)} / {formatBytes(u.quotaBytes)}
                  </span>
                </div>
              ))
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
