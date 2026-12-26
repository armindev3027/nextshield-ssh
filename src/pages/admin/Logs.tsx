import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Filter,
  Info,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useLanguage } from '../../contexts/LanguageContext';
import { useApp } from '../../contexts/AppContext';
import { useToast } from '../../contexts/ToastContext';
import { formatDateTime } from '../../lib/format';
import { copyToClipboard } from '../../lib/clipboard';
import { localizeApiError } from '../../lib/errors';
import { Card } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { Select } from '../../components/ui/Select';
import type { AppLog } from '../../types';

const PAGE_SIZE = 20;

type LevelFilter = 'all' | AppLog['level'];

function interpolate(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, key) =>
    values[key] !== undefined ? String(values[key]) : `{${key}}`
  );
}

export function AdminLogs() {
  const { t, lang } = useLanguage();
  const { logs, clearLogs } = useApp();
  const { notify } = useToast();

  const [levelFilter, setLevelFilter] = useState<LevelFilter>('all');
  const [sourceFilter, setSourceFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [expandedIds, setExpandedIds] = useState<Set<number>>(() => new Set());
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [clearing, setClearing] = useState(false);

  const copyTimerRef = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(copyTimerRef.current), []);

  const fa = lang === 'fa';
  const numberFormatter = useMemo(
    () => new Intl.NumberFormat(fa ? 'fa-IR' : 'en-US'),
    [fa]
  );
  const formatNumber = (value: number) => numberFormatter.format(value);

  const counts = useMemo(() => {
    const next = { all: logs.length, info: 0, warn: 0, error: 0 };
    for (const log of logs) {
      if (log.level === 'info' || log.level === 'warn' || log.level === 'error') {
        next[log.level] += 1;
      }
    }
    return next;
  }, [logs]);

  const sources = useMemo(() => {
    const unique = new Map<string, number>();
    for (const log of logs) {
      const key = log.source || '';
      unique.set(key, (unique.get(key) ?? 0) + 1);
    }
    return Array.from(unique.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([value, count]) => ({ value, count }));
  }, [logs]);

  const normalizedQuery = search.trim().toLowerCase();

  const filtered = useMemo(() => {
    return logs.filter(log => {
      if (levelFilter !== 'all' && log.level !== levelFilter) return false;
      if (sourceFilter !== 'all' && (log.source || '') !== sourceFilter) return false;
      if (normalizedQuery) {
        const message = (log.message || '').toLowerCase();
        const source = (log.source || '').toLowerCase();
        return message.includes(normalizedQuery) || source.includes(normalizedQuery);
      }
      return true;
    });
  }, [logs, levelFilter, sourceFilter, normalizedQuery]);

  // Reset pagination whenever the effective filter changes.
  useEffect(() => {
    setPage(1);
  }, [levelFilter, sourceFilter, normalizedQuery]);

  // If the selected source disappears after refresh/clear, fall back to all sources.
  useEffect(() => {
    if (sourceFilter !== 'all' && !sources.some(src => src.value === sourceFilter)) {
      setSourceFilter('all');
    }
  }, [sources, sourceFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const startIndex = (safePage - 1) * PAGE_SIZE;
  const paginated = useMemo(
    () => filtered.slice(startIndex, startIndex + PAGE_SIZE),
    [filtered, startIndex]
  );

  const hasActiveFilters = levelFilter !== 'all' || sourceFilter !== 'all' || Boolean(normalizedQuery);

  const resetFilters = () => {
    setLevelFilter('all');
    setSourceFilter('all');
    setSearch('');
  };

  const toggleExpanded = (id: number) => {
    setExpandedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleCopyEntry = async (log: AppLog) => {
    const levelLabel =
      log.level === 'error'
        ? t('logs.levelError')
        : log.level === 'warn'
        ? t('logs.levelWarn')
        : t('logs.levelInfo');
    const timestamp = formatDateTime(log.timestamp, lang);
    const entry = `[${timestamp}] [${levelLabel}] [${log.source || '—'}]\n${log.message}`;
    const ok = await copyToClipboard(entry);
    if (!ok) {
      notify(t('common.copyFailed'), 'error');
      return;
    }
    setCopiedId(log.id);
    window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopiedId(null), 1800);
    notify(t('logs.copied'));
  };

  const handleClearLogs = async () => {
    if (clearing) return;
    setClearing(true);
    try {
      await clearLogs();
      setConfirmClearOpen(false);
      resetFilters();
      notify(t('logs.cleared'));
    } catch (err: any) {
      notify(localizeApiError(err?.message, undefined, lang) || t('logs.clearFailed'), 'error');
    } finally {
      setClearing(false);
    }
  };

  const filterCards: Array<{
    level: LevelFilter;
    label: string;
    count: number;
    icon: React.ReactNode;
    tone: string;
    activeTone: string;
  }> = [
    {
      level: 'all',
      label: t('logs.levelAll'),
      count: counts.all,
      icon: <Filter className="w-4 h-4" />,
      tone: 'text-zinc-600 dark:text-zinc-300',
      activeTone: 'border-zinc-900/20 dark:border-zinc-100/30 bg-zinc-100 dark:bg-zinc-800 text-zinc-950 dark:text-zinc-50',
    },
    {
      level: 'info',
      label: t('logs.levelInfo'),
      count: counts.info,
      icon: <Info className="w-4 h-4" />,
      tone: 'text-sky-700 dark:text-sky-400',
      activeTone: 'border-sky-500/40 bg-sky-500/10 text-sky-800 dark:text-sky-300',
    },
    {
      level: 'warn',
      label: t('logs.levelWarn'),
      count: counts.warn,
      icon: <AlertTriangle className="w-4 h-4" />,
      tone: 'text-amber-700 dark:text-amber-400',
      activeTone: 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300',
    },
    {
      level: 'error',
      label: t('logs.levelError'),
      count: counts.error,
      icon: <AlertCircle className="w-4 h-4" />,
      tone: 'text-rose-700 dark:text-rose-400',
      activeTone: 'border-rose-500/40 bg-rose-500/10 text-rose-800 dark:text-rose-300',
    },
  ];

  const levelMeta = (level: AppLog['level']) => {
    if (level === 'error') {
      return {
        label: t('logs.levelError'),
        icon: <AlertCircle className="w-4 h-4" />,
        badge: 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/25',
        iconWrap: 'bg-rose-500/10 text-rose-600 dark:text-rose-400',
      };
    }
    if (level === 'warn') {
      return {
        label: t('logs.levelWarn'),
        icon: <AlertTriangle className="w-4 h-4" />,
        badge: 'bg-amber-500/10 text-amber-800 dark:text-amber-300 border-amber-500/25',
        iconWrap: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
      };
    }
    return {
      label: t('logs.levelInfo'),
      icon: <Info className="w-4 h-4" />,
      badge: 'bg-sky-500/10 text-sky-800 dark:text-sky-300 border-sky-500/25',
      iconWrap: 'bg-sky-500/10 text-sky-600 dark:text-sky-400',
    };
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-xl font-bold tracking-tight text-zinc-950 dark:text-zinc-50">
            {t('logs.title')}
          </h1>
          <p className="text-sm text-zinc-500 dark:text-zinc-400 mt-1 max-w-2xl leading-relaxed">
            {t('logs.subtitle')}
          </p>
        </div>

        <button
          type="button"
          disabled={logs.length === 0 || clearing}
          onClick={() => setConfirmClearOpen(true)}
          className="h-10 sm:h-9 px-3.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-rose-50 dark:hover:bg-rose-950/30 text-rose-600 dark:text-rose-400 text-sm sm:text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          <Trash2 className="w-3.5 h-3.5" />
          <span>{t('logs.clear')}</span>
        </button>
      </div>

      {/* Summary counts double as accessible severity filters */}
      <div
        className="grid grid-cols-2 lg:grid-cols-4 gap-2.5"
        role="group"
        aria-label={fa ? 'فیلتر شدت گزارش‌ها' : 'Filter logs by severity'}
      >
        {filterCards.map(card => {
          const active = levelFilter === card.level;
          return (
            <button
              key={card.level}
              type="button"
              aria-pressed={active}
              onClick={() => setLevelFilter(card.level)}
              className={`min-w-0 rounded-xl border p-3.5 text-start transition-colors focus-visible:outline-none ${
                active
                  ? card.activeTone
                  : 'border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800/60'
              }`}
            >
              <span className="flex items-center justify-between gap-2">
                <span className={`inline-flex items-center gap-2 text-xs font-medium ${card.tone}`}>
                  {card.icon}
                  <span className="truncate">{card.label}</span>
                </span>
                <span className="text-lg font-bold tabular-nums text-zinc-950 dark:text-zinc-50">
                  {formatNumber(card.count)}
                </span>
              </span>
            </button>
          );
        })}
      </div>

      <Card className="p-3.5 sm:p-4 space-y-3">
        <div className="flex flex-col md:flex-row md:items-center gap-2.5">
          <div className="relative flex-1 min-w-0">
            <Search className="w-4 h-4 text-zinc-400 absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
            <input
              type="text"
              aria-label={t('logs.searchLabel')}
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder={t('logs.searchPlaceholder')}
              className="w-full h-10 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-lg ps-9 pe-9 text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label={t('logs.clearSearch')}
                className="absolute top-1/2 -translate-y-1/2 end-2.5 w-7 h-7 rounded-md inline-flex items-center justify-center text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 min-w-0">
            <Select
              aria-label={t('logs.sourceLabel')}
              value={sourceFilter}
              onChange={e => setSourceFilter(e.target.value)}
              wrapperClassName="flex-1 md:w-56 md:flex-none"
              className="h-10 text-xs font-medium"
            >
              <option value="all">
                {t('logs.sourceAll')} ({formatNumber(logs.length)})
              </option>
              {sources.map(src => (
                <option key={src.value || '__empty'} value={src.value}>
                  {src.value || '—'} ({formatNumber(src.count)})
                </option>
              ))}
            </Select>
          </div>
        </div>

        {/* Active filter indicators */}
        {hasActiveFilters && (
          <div className="flex flex-wrap items-center gap-2 pt-1" aria-label={t('logs.activeFilters')}>
            <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
              {t('logs.activeFilters')}:
            </span>
            {levelFilter !== 'all' && (
              <button
                type="button"
                onClick={() => setLevelFilter('all')}
                className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <span>
                  {levelFilter === 'info'
                    ? t('logs.levelInfo')
                    : levelFilter === 'warn'
                    ? t('logs.levelWarn')
                    : t('logs.levelError')}
                </span>
                <X className="w-3.5 h-3.5 text-zinc-400" />
                <span className="sr-only">{fa ? 'حذف فیلتر' : 'Remove filter'}</span>
              </button>
            )}
            {sourceFilter !== 'all' && (
              <button
                type="button"
                onClick={() => setSourceFilter('all')}
                className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 max-w-full"
              >
                <span className="truncate" dir="auto">
                  {sourceFilter || '—'}
                </span>
                <X className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                <span className="sr-only">{fa ? 'حذف فیلتر منبع' : 'Remove source filter'}</span>
              </button>
            )}
            {normalizedQuery && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 max-w-full"
              >
                <span className="truncate" dir="auto">
                  “{search.trim()}”
                </span>
                <X className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                <span className="sr-only">{t('logs.clearSearch')}</span>
              </button>
            )}
            <button
              type="button"
              onClick={resetFilters}
              className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-xs font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/10 ms-auto sm:ms-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>{t('logs.resetFilters')}</span>
            </button>
          </div>
        )}
      </Card>

      {/* Activity list */}
      {logs.length === 0 ? (
        <Card className="py-14 px-5 text-center space-y-3">
          <div className="w-11 h-11 rounded-full bg-zinc-100 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 flex items-center justify-center mx-auto text-zinc-500">
            <Info className="w-5 h-5" />
          </div>
          <div className="space-y-1 max-w-md mx-auto">
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {t('logs.emptyTitle')}
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
              {t('logs.emptyDesc')}
            </p>
          </div>
        </Card>
      ) : filtered.length === 0 ? (
        <Card className="py-14 px-5 text-center space-y-3">
          <div className="w-11 h-11 rounded-full bg-zinc-100 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 flex items-center justify-center mx-auto text-zinc-500">
            <Search className="w-5 h-5" />
          </div>
          <div className="space-y-1 max-w-md mx-auto">
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {t('logs.noResultsTitle')}
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
              {t('logs.noResultsDesc')}
            </p>
          </div>
          <button
            type="button"
            onClick={resetFilters}
            className="h-9 px-4 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium inline-flex items-center gap-1.5"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>{t('logs.resetFilters')}</span>
          </button>
        </Card>
      ) : (
        <Card className="p-0 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 sm:px-5 py-3 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/40 text-xs text-zinc-500 dark:text-zinc-400">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <Filter className="w-3.5 h-3.5" />
              {interpolate(t('logs.resultsCount'), { count: formatNumber(filtered.length) })}
            </span>
            {totalPages > 1 && (
              <span className="tabular-nums">
                {interpolate(t('logs.range'), {
                  from: formatNumber(startIndex + 1),
                  to: formatNumber(Math.min(startIndex + PAGE_SIZE, filtered.length)),
                  total: formatNumber(filtered.length),
                })}
              </span>
            )}
          </div>

          <ol className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {paginated.map(log => {
              const meta = levelMeta(log.level);
              const message = log.message || '';
              const isLong = message.length > 180 || message.split('\n').length > 3;
              const expanded = expandedIds.has(log.id);
              const copied = copiedId === log.id;
              const sourceLabel = log.source || '—';
              const dateTime = formatDateTime(log.timestamp, lang);

              return (
                <li key={log.id} className="px-4 sm:px-5 py-4">
                  <div className="flex items-start gap-3">
                    <span
                      className={`mt-0.5 w-8 h-8 rounded-lg inline-flex items-center justify-center shrink-0 ${meta.iconWrap}`}
                      aria-hidden="true"
                    >
                      {meta.icon}
                    </span>

                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                        <span
                          className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-semibold ${meta.badge}`}
                        >
                          {meta.label}
                        </span>
                        <span
                          dir="auto"
                          className="inline-flex items-center rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 px-2 py-0.5 text-[11px] font-medium text-zinc-600 dark:text-zinc-300 max-w-full truncate"
                        >
                          {sourceLabel}
                        </span>
                        <time
                          dateTime={log.timestamp}
                          className="text-xs text-zinc-500 dark:text-zinc-400 tabular-nums ms-auto whitespace-nowrap"
                        >
                          {dateTime}
                        </time>
                      </div>

                      <p
                        dir="auto"
                        className={`text-sm text-zinc-800 dark:text-zinc-100 leading-relaxed break-words [overflow-wrap:anywhere] ${
                          isLong && !expanded ? 'line-clamp-2' : 'whitespace-pre-wrap'
                        }`}
                      >
                        {message || '—'}
                      </p>

                      <div className="flex flex-wrap items-center gap-2 pt-0.5">
                        {isLong && (
                          <button
                            type="button"
                            onClick={() => toggleExpanded(log.id)}
                            aria-expanded={expanded}
                            className="h-8 px-2.5 rounded-lg text-xs font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/10 inline-flex items-center"
                          >
                            {expanded ? t('logs.showLess') : t('logs.showMore')}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleCopyEntry(log)}
                          aria-label={`${copied ? t('logs.copied') : t('logs.copyEntry')} · ${meta.label}`}
                          title={copied ? t('logs.copied') : t('logs.copyEntry')}
                          className="h-8 px-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1.5 ms-auto transition-colors"
                        >
                          {copied ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                          <span className="hidden sm:inline">
                            {copied ? t('logs.copied') : t('common.copy')}
                          </span>
                        </button>
                      </div>
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>

          {totalPages > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-5 py-3 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/40 text-xs text-zinc-500 dark:text-zinc-400">
              <span className="tabular-nums">
                {interpolate(t('logs.pageOf'), {
                  page: formatNumber(safePage),
                  total: formatNumber(totalPages),
                })}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setPage(Math.max(1, safePage - 1))}
                  className="h-9 px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 disabled:opacity-40 inline-flex items-center gap-1 text-zinc-700 dark:text-zinc-200 font-medium"
                >
                  <ChevronLeft className="w-3.5 h-3.5 rtl:rotate-180" />
                  <span>{t('logs.prevPage')}</span>
                </button>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage(Math.min(totalPages, safePage + 1))}
                  className="h-9 px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 disabled:opacity-40 inline-flex items-center gap-1 text-zinc-700 dark:text-zinc-200 font-medium"
                >
                  <span>{t('logs.nextPage')}</span>
                  <ChevronRight className="w-3.5 h-3.5 rtl:rotate-180" />
                </button>
              </div>
            </div>
          )}
        </Card>
      )}

      <ConfirmDialog
        isOpen={confirmClearOpen}
        onClose={() => setConfirmClearOpen(false)}
        onConfirm={handleClearLogs}
        busy={clearing}
        title={t('logs.clearConfirmTitle')}
        confirmLabel={t('logs.clearConfirmAction')}
        tone="danger"
        icon={<Trash2 className="w-4 h-4" />}
      >
        <p>
          {interpolate(t('logs.clearConfirmDesc'), { count: formatNumber(counts.all) })}
        </p>
      </ConfirmDialog>
    </div>
  );
}
