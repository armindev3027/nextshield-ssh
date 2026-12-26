import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLanguage } from '../../contexts/LanguageContext';
import { useApp } from '../../contexts/AppContext';
import { useToast } from '../../contexts/ToastContext';
import { Card } from '../../components/ui/Card';
import { Select } from '../../components/ui/Select';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import { Server as ServerIcon, Activity, RefreshCw, Plus } from 'lucide-react';

export function AdminMonitoring() {
  const { t, lang } = useLanguage();
  const { servers, settings, probeServer } = useApp();
  const { notify } = useToast();
  const navigate = useNavigate();
  const [selectedServer, setSelectedServer] = useState<string>('all');
  const [probingId, setProbingId] = useState<number | null>(null);

  const accentColor = settings.primaryColor || '#10b981';

  const filtered =
    selectedServer === 'all'
      ? servers
      : servers.filter(s => String(s.id) === selectedServer);

  const handleProbe = async (id: number) => {
    setProbingId(id);
    try {
      await probeServer(id);
      notify(lang === 'fa' ? 'نمونه‌برداری زنده ثبت شد.' : 'Live telemetry captured.');
    } catch (err: any) {
      notify(err?.message || 'Probe failed', 'error');
    } finally {
      setProbingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-zinc-950 dark:text-zinc-50">
            {t('monitoring.title')}
          </h1>
          <p className="text-sm text-zinc-500 dark:text-zinc-400 mt-1">{t('monitoring.subtitle')}</p>
        </div>

        <Select
          aria-label={t('sessions.node')}
          value={selectedServer}
          onChange={e => setSelectedServer(e.target.value)}
          className="h-9 text-zinc-800 dark:text-zinc-200"
        >
          <option value="all">{t('common.all')}</option>
          {servers.map(s => (
            <option key={s.id} value={String(s.id)}>
              {s.name} ({s.ip})
            </option>
          ))}
        </Select>
      </div>

      {servers.length === 0 ? (
        <Card className="py-12 text-center space-y-3">
          <div className="w-10 h-10 rounded-full bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 flex items-center justify-center mx-auto text-zinc-500">
            <ServerIcon className="w-5 h-5" />
          </div>
          <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
            {lang === 'fa' ? 'هنوز هیچ نودی برای مانیتورینگ ثبت نشده است.' : 'No nodes registered for telemetry yet.'}
          </p>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-md mx-auto">
            {lang === 'fa'
              ? 'اولین سرور اوبونتوی خود را اضافه کنید تا آمار لحظه‌ای پردازنده، رم و ترافیک شبکه نمایش داده شود.'
              : 'Add or auto-deploy your first Ubuntu node to inspect live CPU, RAM, and network bandwidth charts.'}
          </p>
          <div>
            <button
              type="button"
              onClick={() => navigate('/admin/servers?action=new')}
              className="h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium inline-flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{t('dashboard.addNode')}</span>
            </button>
          </div>
        </Card>
      ) : (
        <div className="space-y-5">
          {filtered.map(srv => {
            const hasNetworkSeries =
              Array.isArray(srv.statsHistory) &&
              srv.statsHistory.some(
                pt => typeof pt.networkIn === 'number' || typeof pt.networkOut === 'number'
              );

            return (
              <Card key={srv.id} className="p-0 overflow-hidden">
                <div className="px-6 py-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="p-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-emerald-600 dark:text-emerald-400 shrink-0">
                      <ServerIcon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50 truncate">
                        {srv.name}
                      </h3>
                      <p className="text-xs font-mono text-zinc-500 dark:text-zinc-400">
                        {srv.ip} · {srv.uptime || 'online'}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-6">
                    <div className="flex items-center gap-5 text-xs font-mono tabular-nums">
                      <div>
                        <span className="text-zinc-500 block">CPU</span>
                        <span className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                          {srv.cpuUsage.toFixed(1)}%
                        </span>
                      </div>
                      <div>
                        <span className="text-zinc-500 block">RAM</span>
                        <span className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                          {srv.ramUsage.toFixed(1)}%
                        </span>
                      </div>
                      <div>
                        <span className="text-zinc-500 block">{lang === 'fa' ? 'دیسک' : 'Disk'}</span>
                        <span className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                          {(srv.diskUsage || 0).toFixed(0)}%
                        </span>
                      </div>
                      {(typeof srv.networkIn === 'number' || typeof srv.networkOut === 'number') && (
                        <div>
                          <span className="text-zinc-500 block">{lang === 'fa' ? 'شبکه' : 'Net (Mbps)'}</span>
                          <span dir="ltr" className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                            ↓{(srv.networkIn || 0).toFixed(1)} ↑{(srv.networkOut || 0).toFixed(1)}
                          </span>
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => handleProbe(srv.id)}
                      disabled={probingId === srv.id}
                      className="h-8 px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1.5"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${probingId === srv.id ? 'animate-spin' : ''}`} />
                      <span>{t('servers.probe')}</span>
                    </button>
                  </div>
                </div>

                <div className="p-6">
                  {srv.statsHistory && srv.statsHistory.length > 0 ? (
                    <div className={`grid grid-cols-1 ${hasNetworkSeries ? 'lg:grid-cols-2' : ''} gap-6`}>
                      <div className="space-y-2">
                        <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                          {lang === 'fa' ? 'پردازنده و رم (%)' : 'CPU & RAM (%)'}
                        </p>
                        <div className="h-60">
                          <ResponsiveContainer width="100%" height="100%">
                            <LineChart data={srv.statsHistory} margin={{ top: 5, right: 16, bottom: 5, left: -16 }}>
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
                        <div className="space-y-2">
                          <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                            {lang === 'fa' ? 'پهنای باند شبکه (Mbps)' : 'Network Bandwidth (Mbps)'}
                          </p>
                          <div className="h-60">
                            <ResponsiveContainer width="100%" height="100%">
                              <LineChart data={srv.statsHistory} margin={{ top: 5, right: 16, bottom: 5, left: -16 }}>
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
                                <Line
                                  type="monotone"
                                  name={lang === 'fa' ? 'ورودی (Mbps)' : 'In (Mbps)'}
                                  dataKey="networkIn"
                                  stroke={accentColor}
                                  strokeWidth={2}
                                  dot={false}
                                />
                                <Line
                                  type="monotone"
                                  name={lang === 'fa' ? 'خروجی (Mbps)' : 'Out (Mbps)'}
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
                    <div className="h-60 flex flex-col items-center justify-center text-zinc-500 text-xs">
                      <Activity className="w-6 h-6 mb-2 opacity-30" />
                      <span>{lang === 'fa' ? 'هنوز داده‌ای ثبت نشده است.' : 'No telemetry points captured yet.'}</span>
                    </div>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
