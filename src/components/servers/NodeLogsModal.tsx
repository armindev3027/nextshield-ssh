import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useLanguage } from '../../contexts/LanguageContext';
import { useToast } from '../../contexts/ToastContext';
import { apiRequest } from '../../lib/api';
import { localizeApiError } from '../../lib/errors';
import { Server } from '../../types';
import { Modal } from '../ui/Modal';

interface NodeLogsModalProps {
  server: Server | null;
  onClose: () => void;
}

const LOG_SERVICES = ['openssh', 'dropbear', 'udpgw', 'ws', 'stunnel', 'fail2ban'] as const;

export function NodeLogsModal({ server, onClose }: NodeLogsModalProps) {
  const { t, lang } = useLanguage();
  const { notify } = useToast();

  const [service, setService] = useState<string>('openssh');
  const [lines, setLines] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const requestSeqRef = useRef(0);

  const fetchLogs = useCallback(
    async (srv: Server, svc: string) => {
      const seq = ++requestSeqRef.current;
      setLoading(true);
      try {
        const res = await apiRequest<{ lines: string[] }>(
          `/api/servers/${srv.id}/logs?service=${encodeURIComponent(svc)}`
        );
        if (requestSeqRef.current !== seq) return;
        setLines(res.lines || []);
      } catch (err: any) {
        if (requestSeqRef.current !== seq) return;
        notify(localizeApiError(err?.message, undefined, lang), 'error');
      } finally {
        if (requestSeqRef.current === seq) {
          setLoading(false);
        }
      }
    },
    [lang, notify]
  );

  useEffect(() => {
    if (!server) {
      requestSeqRef.current += 1;
      setLines([]);
      setLoading(false);
      return;
    }
    setService('openssh');
    void fetchLogs(server, 'openssh');
    return () => {
      requestSeqRef.current += 1;
    };
  }, [server, fetchLogs]);

  return (
    <Modal
      isOpen={Boolean(server)}
      onClose={onClose}
      title={server ? `${t('servers.logs')} — ${server.name}` : ''}
      maxWidth="2xl"
    >
      {server && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1 p-1 rounded-lg bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 overflow-x-auto">
              {LOG_SERVICES.map(svc => (
                <button
                  key={svc}
                  type="button"
                  onClick={() => {
                    setService(svc);
                    void fetchLogs(server, svc);
                  }}
                  className={`px-2.5 py-1 rounded-md text-xs font-mono transition-colors ${
                    service === svc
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
              onClick={() => void fetchLogs(server, service)}
              className="h-8 px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 text-xs font-medium inline-flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>{t('common.refresh')}</span>
            </button>
          </div>

          <div
            dir="ltr"
            className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-950 text-zinc-200 p-4 font-mono text-xs h-72 overflow-y-auto space-y-1.5 leading-relaxed"
          >
            {loading ? (
              <p className="text-zinc-500" dir={lang === 'fa' ? 'rtl' : 'ltr'}>
                {lang === 'fa' ? 'در حال خواندن journalctl...' : 'Reading journalctl...'}
              </p>
            ) : lines.length === 0 ? (
              <p className="text-zinc-500" dir={lang === 'fa' ? 'rtl' : 'ltr'}>
                {lang === 'fa' ? 'هیچ لاگی برای این سرویس یافت نشد.' : 'No service log entries returned.'}
              </p>
            ) : (
              lines.map((line, i) => (
                <div key={i} className="whitespace-pre-wrap break-words text-emerald-400/90">
                  {line}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
