import React, { useMemo, useState } from 'react';
import { useLanguage } from '../../contexts/LanguageContext';
import { useApp } from '../../contexts/AppContext';
import { useToast } from '../../contexts/ToastContext';
import { Card } from '../../components/ui/Card';
import { Select } from '../../components/ui/Select';
import { Modal } from '../../components/ui/Modal';
import { formatDateTime } from '../../lib/format';
import { Power, RefreshCw, Search, X, Users, Server, Activity } from 'lucide-react';

export function AdminSessions() {
  const { t, lang } = useLanguage();
  const { sessions, servers, refreshSessions, disconnectSession } = useApp();
  const { notify } = useToast();
  const isFa = lang === 'fa';

  const [selectedServer, setSelectedServer] = useState<string>('all');
  const [query, setQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [pending, setPending] = useState<{ id: string; userName: string; username: string; serverName: string; clientIp: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sessions.filter(s => {
      if (selectedServer !== 'all' && String(s.serverId) !== selectedServer) return false;
      if (!q) return true;
      return [s.userName, s.username, s.clientIp, s.serverName].some(value => value?.toLowerCase().includes(q));
    });
  }, [sessions, selectedServer, query]);

  const activeServers = useMemo(() => new Set(sessions.map(s => String(s.serverId))).size, [sessions]);
  const hasFilter = selectedServer !== 'all' || query.trim() !== '';
  const incompleteServers = useMemo(
    () => servers.filter(s => s.sessionsStatus === 'incomplete' || s.sessionsReason),
    [servers]
  );
  const hasStaleSessions = useMemo(() => sessions.some(s => s.stale), [sessions]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await refreshSessions();
      notify(isFa ? 'لیست نشست‌های زنده بروزرسانی شد.' : 'Live sessions synced.');
    } catch (err: any) {
      notify(err?.message || (isFa ? 'بروزرسانی نشست‌ها ناموفق بود.' : 'Refresh failed'), 'error');
    } finally {
      setRefreshing(false);
    }
  };

  const confirmDisconnect = async () => {
    if (!pending) return;
    setBusy(true);
    try {
      await disconnectSession(pending.id);
      notify(isFa ? 'اتصال کاربر با موفقیت قطع شد.' : 'Session terminated.');
      setPending(null);
    } catch (err: any) {
      notify(err?.message || (isFa ? 'قطع نشست ناموفق بود.' : 'Could not kill session'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const clearFilters = () => { setQuery(''); setSelectedServer('all'); };

  return (
    <div className="space-y-6">
      <section className="subscription-banner rounded-2xl p-5 sm:p-6 text-white">
        <div className="flex flex-col gap-4">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight">{t('sessions.title')}</h1>
              <p className="text-sm text-white/80 mt-1 max-w-2xl">
                {isFa ? 'نشست‌های زنده کاربران را ببینید و در صورت نیاز اتصال را قطع کنید.' : 'Monitor live user sessions and disconnect when needed.'}
              </p>
            </div>
            <button
              type="button"
              onClick={handleRefresh}
              disabled={refreshing}
              className="h-10 px-4 rounded-lg bg-white/15 hover:bg-white/25 border border-white/25 text-sm font-medium inline-flex items-center justify-center gap-2 whitespace-nowrap transition-colors shrink-0"
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
              <span>{t('common.refresh')}</span>
            </button>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div className="rounded-xl bg-white/10 border border-white/15 px-3 py-2.5">
              <div className="flex items-center gap-1.5 text-[11px] text-white/75"><Activity className="w-3.5 h-3.5" /><span>{isFa ? 'نشست‌های زنده' : 'Live sessions'}</span></div>
              <div className="text-lg font-bold tabular-nums mt-0.5">{sessions.length}</div>
            </div>
            <div className="rounded-xl bg-white/10 border border-white/15 px-3 py-2.5">
              <div className="flex items-center gap-1.5 text-[11px] text-white/75"><Users className="w-3.5 h-3.5" /><span>{isFa ? 'کاربران' : 'Users'}</span></div>
              <div className="text-lg font-bold tabular-nums mt-0.5">{new Set(sessions.map(s => s.username)).size}</div>
            </div>
            <div className="rounded-xl bg-white/10 border border-white/15 px-3 py-2.5">
              <div className="flex items-center gap-1.5 text-[11px] text-white/75"><Server className="w-3.5 h-3.5" /><span>{isFa ? 'سرورهای فعال' : 'Active servers'}</span></div>
              <div className="text-lg font-bold tabular-nums mt-0.5">{activeServers}</div>
            </div>
          </div>
        </div>
      </section>

      {(incompleteServers.length > 0 || hasStaleSessions) && (
        <div role="status" className="flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/5 px-4 py-3 text-xs leading-relaxed text-amber-800 dark:text-amber-300">
          <Activity className="w-4 h-4 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-semibold">
              {isFa
                ? 'وضعیت نشست‌ها برای برخی نودها ناقص یا قدیمی است؛ نبود ردیف در پایگاه داده به معنی قطع قطعی اتصال نیست.'
                : 'Session data is incomplete or stale for some nodes; absence of a row in the database is not proof that a connection stopped.'}
            </p>
            {incompleteServers.length > 0 && (
              <p>
                {isFa ? 'نودهای ناقص: ' : 'Incomplete nodes: '}
                {incompleteServers
                  .map(s => `${s.name}${s.sessionsReason ? ` (${s.sessionsReason})` : ''}`)
                  .join(' · ')}
              </p>
            )}
          </div>
        </div>
      )}

      <Card className="p-4 sm:p-5">
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1 min-w-0">
            <Search className="w-4 h-4 absolute top-1/2 -translate-y-1/2 start-3 text-zinc-400 pointer-events-none" />
            <input
              type="search"
              value={query}
              onChange={e => setQuery(e.target.value)}
              aria-label={isFa ? 'جستجوی کاربر، آی‌پی یا سرور' : 'Search user, IP or server'}
              placeholder={isFa ? 'جستجوی نام کاربری، آی‌پی یا سرور…' : 'Search username, IP or server…'}
              className="w-full h-10 ps-9 pe-9 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/40"
            />
            {query && (
              <button type="button" onClick={() => setQuery('')} aria-label={isFa ? 'پاک کردن جستجو' : 'Clear search'} className="absolute top-1/2 -translate-y-1/2 end-2 h-7 w-7 rounded-md inline-flex items-center justify-center text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200">
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
          <Select
            aria-label={t('sessions.node')}
            wrapperClassName="w-full sm:w-56 shrink-0"
            value={selectedServer}
            onChange={e => setSelectedServer(e.target.value)}
            className="h-10 text-zinc-800 dark:text-zinc-200"
          >
            <option value="all">{t('common.all')}</option>
            {servers.map(s => (
              <option key={s.id} value={String(s.id)}>{s.name}</option>
            ))}
          </Select>
        </div>
        <div className="mt-3 flex items-center justify-between gap-3 text-xs text-zinc-500 dark:text-zinc-400">
          <span className="tabular-nums">
            {isFa ? `${filtered.length} از ${sessions.length} نشست` : `${filtered.length} of ${sessions.length} sessions`}
          </span>
          {hasFilter && (
            <button type="button" onClick={clearFilters} className="text-emerald-700 dark:text-emerald-300 font-medium hover:underline">
              {isFa ? 'حذف فیلترها' : 'Clear filters'}
            </button>
          )}
        </div>
      </Card>

      <Card className="p-0 overflow-hidden">
        {filtered.length === 0 ? (
          <div className="px-5 py-14 text-center">
            <div className="mx-auto w-11 h-11 rounded-full bg-zinc-100 dark:bg-zinc-800 inline-flex items-center justify-center text-zinc-400">
              <Users className="w-5 h-5" />
            </div>
            <p className="mt-3 text-sm font-medium text-zinc-800 dark:text-zinc-200">{t('sessions.empty')}</p>
            {hasFilter && (
              <button type="button" onClick={clearFilters} className="mt-3 h-10 px-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-sm font-medium text-emerald-700 dark:text-emerald-300 hover:bg-zinc-50 dark:hover:bg-zinc-800">
                {isFa ? 'نمایش همه نشست‌ها' : 'Show all sessions'}
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="hidden xl:block overflow-x-auto">
              <table className="w-full text-start border-collapse">
                <thead>
                  <tr className="border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60 text-xs font-medium text-zinc-500 dark:text-zinc-400">
                    <th className="px-5 py-3 text-start">{t('sessions.user')}</th>
                    <th className="px-5 py-3 text-start">{t('sessions.node')}</th>
                    <th className="px-5 py-3 text-start">{t('sessions.ip')}</th>
                    <th className="px-5 py-3 text-start">{t('sessions.protocol')}</th>
                    <th className="px-5 py-3 text-start">{t('sessions.pid')}</th>
                    <th className="px-5 py-3 text-start">{isFa ? 'شروع اتصال' : 'Started'}</th>
                    <th className="px-5 py-3 text-end">{isFa ? 'عملیات' : 'Action'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800 text-sm">
                  {filtered.map(s => (
                    <tr key={s.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-800/40 transition-colors">
                      <td className="px-5 py-3.5 max-w-[220px]">
                        <div className="font-medium text-zinc-900 dark:text-zinc-100 truncate">{s.userName}</div>
                        <div className="text-xs font-mono text-zinc-500 truncate" dir="ltr">{s.username}</div>
                      </td>
                      <td className="px-5 py-3.5 text-xs text-zinc-700 dark:text-zinc-300 max-w-[160px] truncate">{s.serverName}</td>
                      <td className="px-5 py-3.5 text-xs font-mono tabular-nums text-zinc-600 dark:text-zinc-400 max-w-[180px] [overflow-wrap:anywhere] select-all" dir="ltr">{s.clientIp}</td>
                      <td className="px-5 py-3.5 text-xs font-mono text-zinc-600 dark:text-zinc-400">{s.protocol}</td>
                      <td className="px-5 py-3.5 text-xs font-mono tabular-nums text-zinc-600 dark:text-zinc-400">{s.pid}</td>
                      <td className="px-5 py-3.5 text-xs tabular-nums text-zinc-600 dark:text-zinc-400 whitespace-nowrap">
                        {formatDateTime(s.startedAt, lang)}
                        {s.stale && (
                          <span className="ms-1.5 text-[10px] font-medium text-amber-800 dark:text-amber-300">
                            {isFa ? 'قدیمی' : 'stale'}
                          </span>
                        )}
                      </td>
                      <td className="px-5 py-3.5 text-end">
                        <button
                          type="button"
                          onClick={() => setPending({ id: s.id, userName: s.userName, username: s.username, serverName: s.serverName, clientIp: s.clientIp })}
                          className="h-10 px-3 rounded-lg border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 text-rose-800 dark:text-rose-300 text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
                        >
                          <Power className="w-3.5 h-3.5" />
                          <span>{t('sessions.disconnect')}</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <ul className="xl:hidden divide-y divide-zinc-200 dark:divide-zinc-800">
              {filtered.map(s => (
                <li key={s.id} className="p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-medium text-zinc-900 dark:text-zinc-100 truncate">{s.userName}</div>
                      <div className="text-xs font-mono text-zinc-500 truncate" dir="ltr">{s.username}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setPending({ id: s.id, userName: s.userName, username: s.username, serverName: s.serverName, clientIp: s.clientIp })}
                      className="h-10 px-3 rounded-lg border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 text-rose-800 dark:text-rose-300 text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      <Power className="w-3.5 h-3.5" />
                      <span>{t('sessions.disconnect')}</span>
                    </button>
                  </div>
                  <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
                    <div className="min-w-0"><dt className="text-zinc-500 dark:text-zinc-400">{t('sessions.node')}</dt><dd className="text-zinc-800 dark:text-zinc-200 truncate">{s.serverName}</dd></div>
                    <div className="min-w-0"><dt className="text-zinc-500 dark:text-zinc-400">{t('sessions.ip')}</dt><dd className="font-mono tabular-nums text-zinc-800 dark:text-zinc-200 [overflow-wrap:anywhere] select-all" dir="ltr">{s.clientIp}</dd></div>
                    <div className="min-w-0"><dt className="text-zinc-500 dark:text-zinc-400">{t('sessions.protocol')}</dt><dd className="font-mono text-zinc-800 dark:text-zinc-200">{s.protocol}</dd></div>
                    <div className="min-w-0"><dt className="text-zinc-500 dark:text-zinc-400">{t('sessions.pid')}</dt><dd className="font-mono tabular-nums text-zinc-800 dark:text-zinc-200">{s.pid}</dd></div>
                    <div className="col-span-2 min-w-0"><dt className="text-zinc-500 dark:text-zinc-400">{isFa ? 'شروع اتصال' : 'Started'}</dt><dd className="tabular-nums text-zinc-800 dark:text-zinc-200">{formatDateTime(s.startedAt, lang)}</dd></div>
                  </dl>
                </li>
              ))}
            </ul>
          </>
        )}
      </Card>

      <Modal
        isOpen={!!pending}
        onClose={() => !busy && setPending(null)}
        title={isFa ? 'قطع اتصال نشست' : 'Disconnect session'}
      >
        {pending && (
          <div className="space-y-4">
            <p className="text-sm text-zinc-600 dark:text-zinc-300">
              {isFa ? 'آیا از قطع اتصال این کاربر مطمئن هستید؟ این عملیات قابل بازگشت نیست.' : 'Are you sure you want to disconnect this user? This cannot be undone.'}
            </p>
            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60 p-3 text-sm space-y-1.5">
              <div className="flex justify-between gap-3"><span className="text-zinc-500 dark:text-zinc-400">{t('sessions.user')}</span><span className="font-medium text-zinc-900 dark:text-zinc-100 truncate">{pending.userName}</span></div>
              <div className="flex justify-between gap-3"><span className="text-zinc-500 dark:text-zinc-400">{isFa ? 'نام کاربری' : 'Username'}</span><span className="font-mono text-zinc-800 dark:text-zinc-200 truncate" dir="ltr">{pending.username}</span></div>
              <div className="flex justify-between gap-3"><span className="text-zinc-500 dark:text-zinc-400">{t('sessions.node')}</span><span className="font-medium text-zinc-900 dark:text-zinc-100 truncate">{pending.serverName}</span></div>
              <div className="flex justify-between gap-3"><span>{t('sessions.ip')}</span><bdi dir="ltr" className="font-mono [overflow-wrap:anywhere]">{pending.clientIp}</bdi></div>
            </div>
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
              <button type="button" onClick={() => setPending(null)} disabled={busy} className="h-10 px-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-sm font-medium text-zinc-800 dark:text-zinc-200 hover:bg-zinc-50 dark:hover:bg-zinc-800">
                {isFa ? 'انصراف' : 'Cancel'}
              </button>
              <button type="button" onClick={confirmDisconnect} disabled={busy} className="h-10 px-4 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-sm font-medium inline-flex items-center justify-center gap-2 disabled:opacity-60">
                <Power className="w-4 h-4" />
                <span>{t('sessions.disconnect')}</span>
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
