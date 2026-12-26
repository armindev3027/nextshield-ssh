import React, { useMemo, useState } from 'react';
import { useLanguage } from '../../contexts/LanguageContext';
import { useApp } from '../../contexts/AppContext';
import { useToast } from '../../contexts/ToastContext';
import { formatDateTime } from '../../lib/format';
import { Search, Trash2 } from 'lucide-react';

export function AdminLogs() {
  const { t, lang } = useLanguage();
  const { logs, clearLogs } = useApp();
  const { notify } = useToast();

  const [levelFilter, setLevelFilter] = useState<'all' | 'info' | 'warn' | 'error'>('all');
  const [search, setSearch] = useState('');

  const filtered = useMemo(() => {
    return logs.filter(l => {
      if (levelFilter !== 'all' && l.level !== levelFilter) return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        return l.message.toLowerCase().includes(q) || l.source.toLowerCase().includes(q);
      }
      return true;
    });
  }, [logs, levelFilter, search]);

  return (
    <div className="space-y-5 flex flex-col min-h-[420px] lg:h-[calc(100vh-8.5rem)]">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 shrink-0">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-zinc-950 dark:text-zinc-50">
            {t('logs.title')}
          </h1>
          <p className="text-sm text-zinc-500 dark:text-zinc-400 mt-1">{t('logs.subtitle')}</p>
        </div>

        <button
          type="button"
          onClick={async () => {
            try {
              await clearLogs();
              notify(lang === 'fa' ? 'گزارش‌ها پاک شدند.' : 'Logs cleared.');
            } catch (err: any) {
              notify(err?.message || (lang === 'fa' ? 'خطا در پاک کردن گزارش‌ها.' : 'Failed to clear logs.'), 'error');
            }
          }}
          className="h-9 px-3.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-rose-50 dark:hover:bg-rose-950/30 text-rose-600 dark:text-rose-400 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
        >
          <Trash2 className="w-3.5 h-3.5" />
          <span>{t('logs.clear')}</span>
        </button>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-zinc-400 absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
          <input
            type="text"
            aria-label={t('logs.searchPlaceholder')}
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder={t('logs.searchPlaceholder')}
            className="w-full h-9 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg ps-9 pe-3 text-sm text-zinc-900 dark:text-zinc-100"
          />
        </div>

        <div className="flex items-center gap-1 p-1 rounded-lg bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
          {(['all', 'info', 'warn', 'error'] as const).map(lv => (
            <button
              key={lv}
              type="button"
              onClick={() => setLevelFilter(lv)}
              className={`px-3 py-1 rounded-md text-xs font-medium uppercase transition-colors ${
                levelFilter === lv
                  ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-zinc-50 shadow-2xs'
                  : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100'
              }`}
            >
              {lv === 'all' ? t('common.all') : lv}
            </button>
          ))}
        </div>
      </div>

      <div
        dir="ltr"
        className="flex-1 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-950 text-zinc-200 overflow-hidden flex flex-col font-mono text-xs"
      >
        <div className="px-4 py-2.5 border-b border-zinc-800 bg-zinc-900/90 flex items-center justify-between text-zinc-400">
          <span>system.audit.stream</span>
          <span className="tabular-nums" dir={lang === 'fa' ? 'rtl' : 'ltr'}>
            {filtered.length} {lang === 'fa' ? 'رکورد' : 'entries'}
          </span>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-1.5">
          {filtered.length === 0 ? (
            <p className="text-zinc-500 py-8 text-center" dir={lang === 'fa' ? 'rtl' : 'ltr'}>
              {lang === 'fa' ? 'هیچ گزارشی مطابق فیلتر شما یافت نشد.' : 'No log records match your filter.'}
            </p>
          ) : (
            filtered.map(log => (
              <div key={log.id} className="flex items-start gap-3 leading-relaxed">
                <span className="text-zinc-500 shrink-0 tabular-nums w-32">
                  {formatDateTime(log.timestamp, 'en')}
                </span>
                <span
                  className={`shrink-0 w-12 font-semibold ${
                    log.level === 'error'
                      ? 'text-rose-400'
                      : log.level === 'warn'
                      ? 'text-amber-400'
                      : 'text-emerald-400'
                  }`}
                >
                  {log.level.toUpperCase()}
                </span>
                <span className="text-zinc-500 shrink-0 w-20 truncate">{log.source}</span>
                <span className="text-zinc-200 break-words whitespace-pre-wrap">{log.message}</span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
