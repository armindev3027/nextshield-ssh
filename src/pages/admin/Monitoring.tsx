import React, { useState } from 'react';
import { useLanguage } from '../../contexts/LanguageContext';
import { useApp } from '../../contexts/AppContext';
import { useToast } from '../../contexts/ToastContext';
import { Card } from '../../components/ui/Card';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import { Server as ServerIcon, Activity, RefreshCw } from 'lucide-react';

export function AdminMonitoring() {
  const { t, lang } = useLanguage();
  const { servers, probeServer } = useApp();
  const { notify } = useToast();
  const [selectedServer, setSelectedServer] = useState<string>('all');
  const [probingId, setProbingId] = useState<number | null>(null);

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

        <select
          value={selectedServer}
          onChange={e => setSelectedServer(e.target.value)}
          className="h-9 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm text-zinc-800 dark:text-zinc-200"
        >
          <option value="all">{t('common.all')}</option>
          {servers.map(s => (
            <option key={s.id} value={String(s.id)}>
              {s.name} ({s.ip})
            </option>
          ))}
        </select>
      </div>

      <div className="space-y-5">
        {filtered.map(srv => (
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

              <div className="flex items-center gap-6">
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

            <div className="p-6 h-64">
              {srv.statsHistory && srv.statsHistory.length > 0 ? (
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
                    <Line type="monotone" name="CPU (%)" dataKey="cpu" stroke="#10b981" strokeWidth={2} dot={false} />
                    <Line type="monotone" name="RAM (%)" dataKey="ram" stroke="#3b82f6" strokeWidth={2} dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              ) : (
                <div className="h-full flex flex-col items-center justify-center text-zinc-500 text-xs">
                  <Activity className="w-6 h-6 mb-2 opacity-30" />
                  <span>{lang === 'fa' ? 'هنوز داده‌ای ثبت نشده است.' : 'No telemetry points captured yet.'}</span>
                </div>
              )}
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}
