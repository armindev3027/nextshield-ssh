import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, Copy, Loader2, RefreshCw, Terminal } from 'lucide-react';
import { useLanguage } from '../../contexts/LanguageContext';
import { useToast } from '../../contexts/ToastContext';
import { apiRequest } from '../../lib/api';
import { localizeApiError } from '../../lib/errors';
import { copyToClipboard } from '../../lib/clipboard';
import { Server } from '../../types';
import { Modal } from '../ui/Modal';

interface NodeLogsModalProps {
  server: Server | null;
  onClose: () => void;
}

const LOG_SERVICES = [
  { key: 'openssh', label: 'OpenSSH' },
  { key: 'dropbear', label: 'Dropbear' },
  { key: 'udpgw', label: 'UDPGW' },
  { key: 'ws', label: 'WebSocket' },
  { key: 'stunnel', label: 'Stunnel' },
  { key: 'fail2ban', label: 'Fail2ban' },
] as const;

export function NodeLogsModal({ server, onClose }: NodeLogsModalProps) {
  const { t, lang } = useLanguage();
  const { notify } = useToast();
  const fa = lang === 'fa';

  const [service, setService] = useState<string>('openssh');
  const [lines, setLines] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const requestSeqRef = useRef(0);
  const copyTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(copyTimerRef.current), []);

  const fetchLogs = useCallback(
    async (srv: Server, svc: string) => {
      const seq = ++requestSeqRef.current;
      setLoading(true);
      setError('');
      try {
        const res = await apiRequest<{ lines: string[] }>(
          `/api/servers/${srv.id}/logs?service=${encodeURIComponent(svc)}`
        );
        if (requestSeqRef.current !== seq) return;
        setLines(Array.isArray(res.lines) ? res.lines : []);
      } catch (err: any) {
        if (requestSeqRef.current !== seq) return;
        setLines([]);
        setError(
          localizeApiError(err?.message, err?.status, lang) ||
            (fa ? 'خواندن گزارش‌های سرویس ناموفق بود.' : 'Could not read service logs.')
        );
      } finally {
        if (requestSeqRef.current === seq) {
          setLoading(false);
        }
      }
    },
    [lang, fa]
  );

  useEffect(() => {
    if (!server) {
      requestSeqRef.current += 1;
      setLines([]);
      setLoading(false);
      setError('');
      setCopied(false);
      return;
    }
    setService('openssh');
    setCopied(false);
    setLines([]);
    setError('');
    void fetchLogs(server, 'openssh');
    return () => {
      requestSeqRef.current += 1;
    };
  }, [server, fetchLogs]);

  const handleSelectService = (nextService: string) => {
    if (!server || loading && service === nextService) return;
    setService(nextService);
    setCopied(false);
    setLines([]);
    setError('');
    void fetchLogs(server, nextService);
  };

  const handleCopyLogs = async () => {
    if (lines.length === 0) return;
    const ok = await copyToClipboard(lines.join('\n'));
    if (!ok) {
      notify(t('common.copyFailed'), 'error');
      return;
    }
    setCopied(true);
    window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800);
    notify(t('common.copied'));
  };

  const currentServiceLabel = LOG_SERVICES.find(item => item.key === service)?.label || service;

  return (
    <Modal
      isOpen={Boolean(server)}
      onClose={onClose}
      title={server ? `${t('servers.logs')} — ${server.name}` : ''}
      subtitle={
        server
          ? `${server.ip} · ${fa ? 'آخرین گزارش‌های سرویس انتخاب‌شده' : 'Recent log lines for the selected service'}`
          : ''
      }
      maxWidth="2xl"
      footer={
        <div className="flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="h-10 sm:h-9 px-4 sm:min-w-[100px] rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-sm font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-900 inline-flex items-center justify-center transition-colors"
          >
            {t('common.close')}
          </button>
        </div>
      }
    >
      {server && (
        <div className="space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div
              role="group"
              aria-label={fa ? 'انتخاب سرویس' : 'Choose service'}
              className="flex items-center gap-1 p-1 rounded-xl bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 overflow-x-auto max-w-full"
            >
              {LOG_SERVICES.map(svc => {
                const active = service === svc.key;
                return (
                  <button
                    key={svc.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => handleSelectService(svc.key)}
                    className={`h-9 px-3 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                      active
                        ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-zinc-50 shadow-2xs'
                        : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100'
                    }`}
                  >
                    {svc.label}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={lines.length === 0 || loading}
                onClick={() => void handleCopyLogs()}
                className="h-9 px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 disabled:opacity-50 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
              >
                {copied ? (
                  <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copied ? t('common.copied') : fa ? 'کپی گزارش' : 'Copy logs'}</span>
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={() => void fetchLogs(server, service)}
                className="h-9 px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 disabled:opacity-50 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span>{t('common.refresh')}</span>
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 bg-zinc-50 dark:bg-zinc-900/60 border-b border-zinc-200 dark:border-zinc-800 text-xs text-zinc-500 dark:text-zinc-400">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <Terminal className="w-3.5 h-3.5" />
                {currentServiceLabel}
              </span>
              {!loading && !error && (
                <span className="tabular-nums">
                  {new Intl.NumberFormat(fa ? 'fa-IR' : 'en-US').format(lines.length)}{' '}
                  {fa ? 'خط' : lines.length === 1 ? 'line' : 'lines'}
                </span>
              )}
            </div>

            <div
              dir="ltr"
              className="bg-zinc-950 text-zinc-200 p-4 font-mono text-xs h-72 sm:h-80 overflow-y-auto space-y-1.5 leading-relaxed"
            >
              {loading ? (
                <div className="h-full flex flex-col items-center justify-center gap-2 text-zinc-400" dir={fa ? 'rtl' : 'ltr'}>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <p>{fa ? 'در حال خواندن گزارش‌های سرویس...' : 'Reading service logs...'}</p>
                </div>
              ) : error ? (
                <div className="h-full flex flex-col items-center justify-center gap-2.5 text-center px-4" dir={fa ? 'rtl' : 'ltr'}>
                  <AlertTriangle className="w-5 h-5 text-rose-400" />
                  <p className="text-rose-300 max-w-md leading-relaxed">{error}</p>
                  <button
                    type="button"
                    onClick={() => void fetchLogs(server, service)}
                    className="h-8 px-3 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-200 text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>{fa ? 'تلاش دوباره' : 'Try again'}</span>
                  </button>
                </div>
              ) : lines.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center gap-2 text-zinc-400 text-center px-4" dir={fa ? 'rtl' : 'ltr'}>
                  <Terminal className="w-5 h-5" />
                  <p>{fa ? 'برای این سرویس هیچ خطی ثبت نشده است.' : 'No log entries returned for this service.'}</p>
                </div>
              ) : (
                lines.map((line, i) => (
                  <div key={i} className="whitespace-pre-wrap break-words text-emerald-400/90 select-all">
                    {line}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}
