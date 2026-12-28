import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLanguage } from '../../contexts/LanguageContext';
import { useApp } from '../../contexts/AppContext';
import { useToast } from '../../contexts/ToastContext';
import { Select } from '../../components/ui/Select';
import { dropbearAdminWarning, normalizeDropbearCompatStatus } from '../../lib/dropbear';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import { Server as ServerIcon, Activity, RefreshCw, Plus, WifiOff, Cpu, MemoryStick, HardDrive } from 'lucide-react';

export function AdminMonitoring() {
  const { t, lang } = useLanguage();
  const { servers, settings, probeServer } = useApp();
  const { notify } = useToast();
  const navigate = useNavigate();
  const [selectedServer, setSelectedServer] = useState<string>('all');
  const [probingId, setProbingId] = useState<number | null>(null);

  const isFa = lang === 'fa';
  const accentColor = settings.primaryColor || '#10b981';

  const filtered =
    selectedServer === 'all'
      ? servers
      : servers.filter(s => String(s.id) === selectedServer);

  const onlineCount = servers.filter(s => s.status === 'online').length;
  const offlineCount = servers.length - onlineCount;
  const online = servers.filter(s => s.status === 'online');
  const samples = online.filter(s => Number.isFinite(s.cpuUsage));
  const avgCpu = samples.length ? samples.reduce((sum, s) => sum + s.cpuUsage, 0) / samples.length : null;

  const handleProbe = async (id: number) => {
    setProbingId(id);
    try {
      await probeServer(id);
      notify(isFa ? 'نمونه‌برداری زنده ثبت شد.' : 'Live telemetry captured.');
    } catch (err: any) {
      notify(err?.message || 'Probe failed', 'error');
    } finally {
      setProbingId(null);
    }
  };

  const fmtTime = (iso?: string) => {
    if (!iso) return isFa ? 'نامشخص' : 'Unknown';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return isFa ? 'نامشخص' : 'Unknown';
    return d.toLocaleString(isFa ? 'fa-IR' : 'en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const Meter = ({ label, value, icon: Icon }: { label: string; value: number; icon: any }) => {
    const pct = Math.max(0, Math.min(100, value || 0));
    const tone = pct >= 85 ? 'bg-red-500' : pct >= 65 ? 'bg-amber-500' : 'bg-emerald-600 dark:bg-emerald-400';
    return (
      <div className="min-w-0">
        <div className="flex items-center justify-between gap-2 mb-1.5">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-600 dark:text-zinc-400">
            <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            {label}
          </span>
          <span className="text-sm font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
            {pct.toFixed(1)}%
          </span>
        </div>
        <div
          className="h-2 rounded-full bg-zinc-100 dark:bg-zinc-800 overflow-hidden"
          role="meter"
          aria-valuenow={Math.round(pct)}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={label}
        >
          <div className={`h-full rounded-full transition-all ${tone}`} style={{ width: `${pct}%` }} />
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-6">
      <section className="subscription-banner rounded-2xl p-5 sm:p-6 text-white">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-5">
          <div className="min-w-0 space-y-2">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight">{t('monitoring.title')}</h1>
            <p className="text-sm text-white/80 max-w-xl leading-relaxed">
              {isFa
                ? 'برای دریافت آمار تازه، «بررسی وضعیت» هر سرور را بزنید.'
                : 'Use Check status to refresh a server’s metrics.'}
            </p>
          </div>
          <dl className="grid grid-cols-3 gap-3 sm:gap-5 shrink-0">
            <div className="rounded-xl bg-white/10 px-3 py-2.5 min-w-0">
              <dt className="text-[11px] text-white/70 truncate">{isFa ? 'آنلاین' : 'Online'}</dt>
              <dd className="text-lg font-bold tabular-nums">{onlineCount}</dd>
            </div>
            <div className="rounded-xl bg-white/10 px-3 py-2.5 min-w-0">
              <dt className="text-[11px] text-white/70 truncate">{isFa ? 'آفلاین' : 'Offline'}</dt>
              <dd className="text-lg font-bold tabular-nums">{offlineCount}</dd>
            </div>
            <div className="rounded-xl bg-white/10 px-3 py-2.5 min-w-0">
              <dt className="text-[11px] text-white/70 truncate">{isFa ? 'CPU آنلاین‌ها' : 'Online CPU'}</dt>
              <dd className="text-lg font-bold tabular-nums">{avgCpu === null ? '—' : avgCpu.toFixed(0) + '%'}</dd>
            </div>
          </dl>
        </div>
      </section>

      <div className="flex flex-col sm:flex-row sm:items-center gap-3">
        <label className="text-sm font-medium text-zinc-700 dark:text-zinc-300" htmlFor="monitoring-server-select">
          {isFa ? 'انتخاب سرور' : 'Select server'}
        </label>
        <Select
          id="monitoring-server-select"
          wrapperClassName="w-full sm:w-72"
          value={selectedServer}
          onChange={e => setSelectedServer(e.target.value)}
          className="h-10 w-full sm:w-72 text-zinc-800 dark:text-zinc-200"
        >
          <option value="all">{t('common.all')}</option>
          {servers.map(s => (
            <option key={s.id} value={String(s.id)}>
              {s.name} ({'\u2066'}{s.ip}{'\u2069'})
            </option>
          ))}
        </Select>
      </div>

      {servers.length === 0 ? (
        <div className="bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-200 dark:border-zinc-800 py-12 px-6 text-center space-y-3">
          <div className="w-11 h-11 rounded-full bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 flex items-center justify-center mx-auto text-zinc-500">
            <ServerIcon className="w-5 h-5" aria-hidden="true" />
          </div>
          <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            {isFa ? 'هنوز هیچ نودی برای مانیتورینگ ثبت نشده است.' : 'No nodes registered for telemetry yet.'}
          </p>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-md mx-auto leading-relaxed">
            {isFa
              ? 'اولین سرور اوبونتوی خود را اضافه کنید تا آمار لحظه‌ای پردازنده، رم و ترافیک شبکه نمایش داده شود.'
              : 'Add or auto-deploy your first Ubuntu node to inspect live CPU, RAM, and network bandwidth charts.'}
          </p>
          <div className="pt-1">
            <button
              type="button"
              onClick={() => navigate('/admin/servers?action=new')}
              className="h-10 px-4 rounded-lg bg-emerald-700 hover:bg-emerald-600 dark:bg-emerald-600 dark:hover:bg-emerald-500 text-white text-sm font-medium inline-flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>{t('dashboard.addNode')}</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-5">
          {filtered.map(srv => {
            const isOnline = srv.status === 'online';
            const hasNetworkSeries =
              Array.isArray(srv.statsHistory) &&
              srv.statsHistory.some(
                pt => typeof pt.networkIn === 'number' || typeof pt.networkOut === 'number'
              );
            const hasNetNow = typeof srv.networkIn === 'number' || typeof srv.networkOut === 'number';

            return (
              <div
                key={srv.id}
                className="bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-200 dark:border-zinc-800 overflow-hidden"
              >
                <div className="px-4 sm:px-6 py-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="flex items-start gap-3 min-w-0">
                    <div className="p-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-emerald-700 dark:text-emerald-300 shrink-0">
                      <ServerIcon className="w-4 h-4" aria-hidden="true" />
                    </div>
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50 truncate max-w-full">
                          {srv.name}
                        </h3>
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium border ${
                            isOnline
                              ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                              : 'border-zinc-200 dark:border-zinc-700 bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400'
                          }`}
                        >
                          {!isOnline && <WifiOff className="w-3 h-3" aria-hidden="true" />}
                          {isOnline ? (isFa ? 'آنلاین' : 'Online') : (isFa ? 'آفلاین' : 'Offline')}
                        </span>
                      </div>
                      <p className="text-xs font-mono text-zinc-500 dark:text-zinc-400 break-all" dir="ltr">
                        {srv.ip}
                      </p>
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                        {isOnline && srv.uptime && <><bdi dir="ltr">{srv.uptime}</bdi> · </>}
                        {isFa ? 'آخرین بررسی' : 'Last check'} · {fmtTime(srv.lastCheckedAt)}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleProbe(srv.id)}
                    disabled={probingId !== null}
                    aria-busy={probingId === srv.id}
                    className="h-10 px-4 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 disabled:opacity-60 text-sm font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center justify-center gap-2 shrink-0"
                  >
                    <RefreshCw
                      className={`w-4 h-4 ${probingId === srv.id ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    <span>
                      {probingId === srv.id
                        ? isFa ? 'در حال نمونه‌برداری…' : 'Probing…'
                        : t('servers.probe')}
                    </span>
                  </button>
                </div>

                <div className="p-4 sm:p-6 space-y-6">
                  {!isOnline && <p className="text-sm text-amber-800 dark:text-amber-300">{isFa ? 'سرور آفلاین است. آمار زیر مربوط به آخرین نمونهٔ ثبت‌شده است.' : 'Offline server. These are previously recorded values.'}</p>}
                  {(srv.dropbearCompat === 'unreliable' ||
                    srv.dropbearCompat === 'incomplete' ||
                    (srv.enableDropbear && normalizeDropbearCompatStatus(srv.dropbearCompat) === 'unknown')) &&
                    (() => {
                      const warning = dropbearAdminWarning(srv.dropbearCompat, srv.dropbearCompatReason, isFa ? 'fa' : 'en');
                      return warning ? (
                        <p role="status" className="text-sm text-amber-800 dark:text-amber-300">
                          {warning}
                        </p>
                      ) : null;
                    })()}
                  {(srv.sessionsStatus === 'incomplete' || srv.trafficStatus === 'incomplete') && (
                    <p role="status" className="text-sm text-amber-800 dark:text-amber-300">
                      {isFa
                        ? `داده‌های ${[
                            srv.sessionsStatus === 'incomplete' ? `نشست (${srv.sessionsReason || 'نامشخص'})` : '',
                            srv.trafficStatus === 'incomplete' ? `مصرف (${srv.trafficReason || 'نامشخص'})` : '',
                          ].filter(Boolean).join('، ')} ناقص است؛ آخرین مقدار حفظ شده و صفر قطعی نیست.`
                        : `${[
                            srv.sessionsStatus === 'incomplete' ? `Session data (${srv.sessionsReason || 'unknown'})` : '',
                            srv.trafficStatus === 'incomplete' ? `usage data (${srv.trafficReason || 'unknown'})` : '',
                          ].filter(Boolean).join(' and ')} are incomplete; last known values were preserved and are not definite zero.`}
                    </p>
                  )}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <Meter label="CPU" value={srv.cpuUsage} icon={Cpu} />
                    <Meter label="RAM" value={srv.ramUsage} icon={MemoryStick} />
                    {typeof srv.diskUsage === 'number' && <Meter label={isFa ? 'دیسک' : 'Disk'} value={srv.diskUsage} icon={HardDrive} />}
                  </div>

                  {hasNetNow && (
                    <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-xs text-zinc-600 dark:text-zinc-400">
                      <span className="font-medium">{isFa ? 'شبکه (Mbps)' : 'Network (Mbps)'}</span>
                      <span dir="ltr" className="font-mono tabular-nums text-zinc-950 dark:text-zinc-50">
                        ↓ {(srv.networkIn || 0).toFixed(1)} · ↑ {(srv.networkOut || 0).toFixed(1)}
                      </span>
                    </div>
                  )}

                  {srv.statsHistory && srv.statsHistory.length > 0 ? (
                    <div className={`grid grid-cols-1 ${hasNetworkSeries ? 'lg:grid-cols-2' : ''} gap-6`}>
                      <div className="space-y-2 min-w-0">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
                            {isFa ? 'پردازنده و رم (%)' : 'CPU & RAM (%)'}
                          </p>
                          <div className="flex items-center gap-3 text-[11px] text-zinc-500 dark:text-zinc-400">
                            <span className="inline-flex items-center gap-1">
                              <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: accentColor }} />
                              CPU
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <span className="w-2.5 h-2.5 rounded-full bg-blue-500" />
                              RAM
                            </span>
                          </div>
                        </div>
                        <div className="h-56 sm:h-60">
                          <ResponsiveContainer width="100%" height="100%">
                            <LineChart data={srv.statsHistory} margin={{ top: 5, right: 12, bottom: 5, left: -18 }}>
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
                              <Line type="monotone" name="CPU (%)" dataKey="cpu" stroke={accentColor} strokeWidth={2} dot={false} />
                              <Line type="monotone" name="RAM (%)" dataKey="ram" stroke="#3b82f6" strokeWidth={2} dot={false} />
                            </LineChart>
                          </ResponsiveContainer>
                        </div>
                      </div>

                      {hasNetworkSeries && (
                        <div className="space-y-2 min-w-0">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
                              {isFa ? 'پهنای باند شبکه (Mbps)' : 'Network Bandwidth (Mbps)'}
                            </p>
                            <div className="flex items-center gap-3 text-[11px] text-zinc-500 dark:text-zinc-400">
                              <span className="inline-flex items-center gap-1">
                                <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: accentColor }} />
                                {isFa ? 'ورودی' : 'In'}
                              </span>
                              <span className="inline-flex items-center gap-1">
                                <span className="w-2.5 h-2.5 rounded-full bg-amber-500" />
                                {isFa ? 'خروجی' : 'Out'}
                              </span>
                            </div>
                          </div>
                          <div className="h-56 sm:h-60">
                            <ResponsiveContainer width="100%" height="100%">
                              <LineChart data={srv.statsHistory} margin={{ top: 5, right: 12, bottom: 5, left: -18 }}>
                                <CartesianGrid strokeDasharray="3 3" stroke="rgba(113,113,122,0.18)" vertical={false} />
                                <XAxis dataKey="time" stroke="#71717a" fontSize={11} tickLine={false} axisLine={false} />
                                <YAxis stroke="#71717a" fontSize={11} tickLine={false} axisLine={false} />
                                <Tooltip
                                  contentStyle={{
                                    backgroundColor: '#18181b',
                                    borderColor: '#27272a',
                                    borderRadius: '8px',
                                    fontSize: '12px',
                                    color: '#fafafa',
                                  }}
                                />
                                <Line isAnimationActive={false}
                                  type="monotone"
                                  name={isFa ? 'ورودی (Mbps)' : 'In (Mbps)'}
                                  dataKey="networkIn"
                                  stroke={accentColor}
                                  strokeWidth={2}
                                  dot={false}
                                />
                                <Line isAnimationActive={false}
                                  type="monotone"
                                  name={isFa ? 'خروجی (Mbps)' : 'Out (Mbps)'}
                                  dataKey="networkOut"
                                  stroke="#f59e0b"
                                  strokeWidth={2}
                                  dot={false}
                                />
                              </LineChart>
                            </ResponsiveContainer>
                          </div>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="h-56 sm:h-60 flex flex-col items-center justify-center text-zinc-500 dark:text-zinc-400 text-xs gap-2 rounded-xl border border-dashed border-zinc-200 dark:border-zinc-800">
                      <Activity className="w-6 h-6 opacity-40" aria-hidden="true" />
                      <span>{isFa ? 'هنوز داده‌ای ثبت نشده است.' : 'No telemetry points captured yet.'}</span>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
