import React, { useState } from 'react';
import { useLanguage } from '../../contexts/LanguageContext';
import { useApp } from '../../contexts/AppContext';
import { useToast } from '../../contexts/ToastContext';
import { Card } from '../../components/ui/Card';
import { Select } from '../../components/ui/Select';
import { formatDateTime } from '../../lib/format';
import { Power, RefreshCw } from 'lucide-react';

export function AdminSessions() {
  const { t, lang } = useLanguage();
  const { sessions, servers, refreshSessions, disconnectSession } = useApp();
  const { notify } = useToast();

  const [selectedServer, setSelectedServer] = useState<string>('all');
  const [refreshing, setRefreshing] = useState(false);

  const filtered =
    selectedServer === 'all'
      ? sessions
      : sessions.filter(s => String(s.serverId) === selectedServer);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await refreshSessions();
      notify(lang === 'fa' ? 'لیست نشست‌های زنده بروزرسانی شد.' : 'Live sessions synced.');
    } catch (err: any) {
      notify(err?.message || (lang === 'fa' ? 'بروزرسانی نشست‌ها ناموفق بود.' : 'Refresh failed'), 'error');
    } finally {
      setRefreshing(false);
    }
  };

  const handleDisconnect = async (sessionId: string) => {
    try {
      await disconnectSession(sessionId);
      notify(lang === 'fa' ? 'اتصال کاربر با موفقیت قطع شد.' : 'Session terminated.');
    } catch (err: any) {
      notify(err?.message || (lang === 'fa' ? 'قطع نشست ناموفق بود.' : 'Could not kill session'), 'error');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-zinc-950 dark:text-zinc-50">
            {t('sessions.title')}
          </h1>
          <p className="text-sm text-zinc-500 dark:text-zinc-400 mt-1">{t('sessions.subtitle')}</p>
        </div>

        <div className="grid grid-cols-2 sm:flex sm:items-center gap-2.5 w-full sm:w-auto shrink-0">
          <Select
            aria-label={t('sessions.node')}
            wrapperClassName="w-full sm:w-auto"
            value={selectedServer}
            onChange={e => setSelectedServer(e.target.value)}
            className="h-9.5 sm:h-9 text-zinc-800 dark:text-zinc-200"
          >
            <option value="all">{t('common.all')}</option>
            {servers.map(s => (
              <option key={s.id} value={String(s.id)}>
                {s.name}
              </option>
            ))}
          </Select>

          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            className="h-9.5 sm:h-9 px-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-sm font-medium text-zinc-800 dark:text-zinc-200 inline-flex items-center justify-center gap-2 whitespace-nowrap transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>{t('common.refresh')}</span>
          </button>
        </div>
      </div>

      <Card className="p-0 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-start border-collapse">
            <thead>
              <tr className="border-b border-zinc-200 dark:border-zinc-800 bg-zinc-100/60 dark:bg-zinc-900/90 text-xs font-medium text-zinc-500 dark:text-zinc-400">
                <th className="px-5 py-3 text-start">{t('sessions.user')}</th>
                <th className="px-5 py-3 text-start">{t('sessions.node')}</th>
                <th className="px-5 py-3 text-start">{t('sessions.ip')}</th>
                <th className="px-5 py-3 text-start">{t('sessions.protocol')}</th>
                <th className="px-5 py-3 text-start">{t('sessions.pid')}</th>
                <th className="px-5 py-3 text-start">{t('sessions.duration')}</th>
                <th className="px-5 py-3 text-end">{lang === 'fa' ? 'عملیات' : 'Action'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800 text-sm">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-5 py-12 text-center text-sm text-zinc-500 dark:text-zinc-400">
                    {t('sessions.empty')}
                  </td>
                </tr>
              ) : (
                filtered.map(s => (
                  <tr key={s.id} className="hover:bg-zinc-100/60 dark:hover:bg-zinc-800/40 transition-colors">
                    <td className="px-5 py-3.5">
                      <div className="font-medium text-zinc-900 dark:text-zinc-100">{s.userName}</div>
                      <div className="text-xs font-mono text-zinc-500">{s.username}</div>
                    </td>
                    <td className="px-5 py-3.5 text-xs text-zinc-700 dark:text-zinc-300">{s.serverName}</td>
                    <td className="px-5 py-3.5 text-xs font-mono tabular-nums text-zinc-600 dark:text-zinc-400" dir="ltr">
                      {s.clientIp}
                    </td>
                    <td className="px-5 py-3.5 text-xs font-mono text-zinc-600 dark:text-zinc-400">
                      {s.protocol}
                    </td>
                    <td className="px-5 py-3.5 text-xs font-mono tabular-nums text-zinc-600 dark:text-zinc-400">
                      {s.pid}
                    </td>
                    <td className="px-5 py-3.5 text-xs tabular-nums text-zinc-600 dark:text-zinc-400 whitespace-nowrap">
                      {formatDateTime(s.startedAt, lang)}
                    </td>
                    <td className="px-5 py-3.5 text-end">
                      <button
                        type="button"
                        onClick={() => handleDisconnect(s.id)}
                        className="h-8 px-3 rounded-lg border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
                      >
                        <Power className="w-3.5 h-3.5" />
                        <span>{t('sessions.disconnect')}</span>
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
