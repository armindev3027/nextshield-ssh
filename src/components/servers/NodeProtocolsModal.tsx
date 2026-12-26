import React, { useEffect, useState } from 'react';
import { Loader2, Lock, Play, RefreshCw, Square } from 'lucide-react';
import { useLanguage } from '../../contexts/LanguageContext';
import { Server } from '../../types';
import { Modal } from '../ui/Modal';

const PROTOCOL_DEFS = [
  {
    key: 'openssh',
    label: 'OpenSSH',
    portKey: 'sshPort' as const,
    descEn: 'Primary SSH service (required for all connections).',
    descFa: 'سرویس اصلی SSH (برای همهٔ اتصال‌ها الزامی است).',
  },
  {
    key: 'dropbear',
    label: 'Dropbear',
    portKey: 'dropbearPort' as const,
    descEn: 'Lightweight secondary SSH server for congested or restricted ports.',
    descFa: 'سرور SSH سبک و سریع برای عبور از محدودیت یا شلوغی پورت‌ها.',
  },
  {
    key: 'udpgw',
    label: 'BadVPN UDPGW',
    portKey: 'udpgwPort' as const,
    descEn: 'Forwards UDP traffic so voice calls and games work through the tunnel.',
    descFa: 'ترافیک UDP را منتقل می‌کند تا تماس صوتی و بازی آنلاین از طریق تونل کار کند.',
  },
  {
    key: 'ws',
    label: 'WebSocket-SSH',
    portKey: 'wsPort' as const,
    descEn: 'SSH over WebSocket for compatible apps (HTTP Custom, Dark Tunnel, CDN).',
    descFa: 'تونل SSH روی وب‌سوکت برای برنامه‌های سازگار (HTTP Custom، Dark Tunnel، CDN).',
  },
  {
    key: 'stunnel',
    label: 'Stunnel TLS',
    portKey: 'stunnelPort' as const,
    descEn: 'Adds a TLS layer around SSH traffic.',
    descFa: 'یک لایهٔ رمزنگاری TLS روی ترافیک SSH اضافه می‌کند.',
  },
] as const;

interface NodeProtocolsModalProps {
  server: Server | null;
  busyAction: string | null;
  onClose: () => void;
  onAction: (protocol: string, action: string, port?: number) => Promise<void>;
}

export function NodeProtocolsModal({
  server,
  busyAction,
  onClose,
  onAction,
}: NodeProtocolsModalProps) {
  const { t, lang } = useLanguage();
  const fa = lang === 'fa';
  const [portInputs, setPortInputs] = useState<Record<string, number>>({});
  const [portErrors, setPortErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!server) return;
    setPortInputs({
      openssh: server.sshPort,
      dropbear: server.dropbearPort,
      udpgw: server.udpgwPort,
      ws: server.wsPort,
      stunnel: server.stunnelPort,
    });
    setPortErrors({});
  }, [server?.id]);

  const handleApplyPort = (protocol: string, port: number) => {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      setPortErrors(prev => ({
        ...prev,
        [protocol]: fa
          ? 'شماره پورت باید عدد صحیح بین ۱ تا ۶۵۵۳۵ باشد.'
          : 'Port must be a whole number between 1 and 65535.',
      }));
      return;
    }
    setPortErrors(prev => {
      if (!prev[protocol]) return prev;
      const next = { ...prev };
      delete next[protocol];
      return next;
    });
    void onAction(protocol, 'port', port);
  };

  const statusLabel = (state: string) => {
    if (state === 'active') return t('common.active');
    if (state === 'inactive') return fa ? 'غیرفعال' : 'Inactive';
    if (state === 'not-installed') return fa ? 'نصب نشده' : 'Not installed';
    return state;
  };

  return (
    <Modal
      isOpen={Boolean(server)}
      onClose={() => {
        if (!busyAction) onClose();
      }}
      title={server ? `${t('servers.protocols')} — ${server.name}` : ''}
      subtitle={
        server
          ? `${server.ip} · ${fa ? 'تغییر پورت، ریستارت یا روشن/خاموش کردن سرویس‌ها' : 'Change ports, restart or start/stop services'}`
          : ''
      }
      maxWidth="2xl"
      footer={
        <div className="flex justify-end">
          <button
            type="button"
            disabled={Boolean(busyAction)}
            onClick={onClose}
            className="h-10 sm:h-9 px-4 sm:min-w-[100px] rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-sm font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-900 disabled:opacity-50 inline-flex items-center justify-center transition-colors"
          >
            {t('common.close')}
          </button>
        </div>
      }
    >
      {server && (
        <div className="space-y-4">
          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60 p-3 text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
            {fa
              ? 'بعد از تغییر پورت یا وضعیت، سرویس روی سرور به‌روزرسانی می‌شود. اگر پورت جدید با سرویس دیگری تداخل داشته باشد، تغییر ناموفق خواهد بود.'
              : 'Applying a port or status change updates the service on the server. If the new port conflicts with another service, the change will fail.'}
          </div>

          <div className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {PROTOCOL_DEFS.map(proto => {
              const state = String((server.servicesStatus as any)?.[proto.key] || 'active');
              const isActive = state === 'active';
              const currentPort = server[proto.portKey];
              const portValue = portInputs[proto.key] ?? currentPort;
              const isBusyForRow = Boolean(busyAction && busyAction.startsWith(`${proto.key}:`));
              const isApplyingPort = busyAction === `${proto.key}:port`;
              const isRestarting = busyAction === `${proto.key}:restart`;
              const isToggling = busyAction === `${proto.key}:stop` || busyAction === `${proto.key}:start`;
              const portId = `protocol-port-${server.id}-${proto.key}`;
              const error = portErrors[proto.key];

              return (
                <div key={proto.key} className="py-4 first:pt-0 last:pb-0 space-y-3">
                  <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                          {proto.label}
                        </h3>
                        <span
                          className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                            isActive
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-zinc-500 dark:text-zinc-400'
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            className={`w-1.5 h-1.5 rounded-full ${isActive ? 'bg-emerald-500' : 'bg-zinc-400'}`}
                          />
                          {statusLabel(state)}
                        </span>
                      </div>
                      <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1 leading-relaxed">
                        {fa ? proto.descFa : proto.descEn}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-end gap-2 shrink-0">
                      <div className="space-y-1">
                        <label
                          htmlFor={portId}
                          className="block text-[11px] font-medium text-zinc-500 dark:text-zinc-400"
                        >
                          {fa ? 'پورت' : 'Port'}
                        </label>
                        <input
                          id={portId}
                          type="number"
                          min={1}
                          max={65535}
                          dir="ltr"
                          value={portValue}
                          disabled={Boolean(busyAction)}
                          aria-invalid={Boolean(error)}
                          aria-describedby={error ? `${portId}-error` : undefined}
                          onChange={e => {
                            const value = Number(e.target.value);
                            setPortInputs(prev => ({ ...prev, [proto.key]: value }));
                            setPortErrors(prev => {
                              if (!prev[proto.key]) return prev;
                              const next = { ...prev };
                              delete next[proto.key];
                              return next;
                            });
                          }}
                          className="h-9 w-20 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-2.5 text-xs font-mono tabular-nums text-zinc-900 dark:text-zinc-100 disabled:opacity-60 aria-[invalid=true]:border-rose-500"
                        />
                      </div>
                      <button
                        type="button"
                        disabled={Boolean(busyAction)}
                        onClick={() => handleApplyPort(proto.key, portValue)}
                        className="h-9 px-3 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-xs font-medium whitespace-nowrap inline-flex items-center justify-center gap-1.5 transition-colors"
                      >
                        {isApplyingPort && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        <span>{fa ? 'تغییر پورت' : 'Apply Port'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(busyAction)}
                        onClick={() => void onAction(proto.key, 'restart')}
                        className="h-9 px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-60 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
                      >
                        {isRestarting ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="w-3.5 h-3.5" />
                        )}
                        <span>{fa ? 'ریستارت' : 'Restart'}</span>
                      </button>
                      {proto.key !== 'openssh' ? (
                        <button
                          type="button"
                          disabled={Boolean(busyAction)}
                          onClick={() => void onAction(proto.key, isActive ? 'stop' : 'start')}
                          className="h-9 min-w-[82px] px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-60 inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
                        >
                          {isToggling ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : isActive ? (
                            <Square className="w-3 h-3" />
                          ) : (
                            <Play className="w-3 h-3" />
                          )}
                          <span>
                            {isActive ? (fa ? 'توقف' : 'Stop') : fa ? 'شروع' : 'Start'}
                          </span>
                        </button>
                      ) : (
                        <span
                          className="h-9 min-w-[82px] px-2.5 rounded-lg border border-dashed border-zinc-200 dark:border-zinc-800 text-[11px] text-zinc-500 dark:text-zinc-400 inline-flex items-center justify-center gap-1 whitespace-nowrap"
                          title={fa ? 'سرویس اصلی قابل توقف نیست' : 'Core daemon cannot be stopped'}
                        >
                          <Lock className="w-3 h-3" />
                          <span>{fa ? 'الزامی' : 'Core'}</span>
                        </span>
                      )}
                    </div>
                  </div>
                  {error && (
                    <p id={`${portId}-error`} role="alert" className="text-xs text-rose-600 dark:text-rose-400">
                      {error}
                    </p>
                  )}
                  {isBusyForRow && (
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400 -mt-1">
                      {fa ? 'در حال اعمال تغییر روی سرور...' : 'Applying change on the server...'}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </Modal>
  );
}
