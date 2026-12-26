import React, { useEffect, useState } from 'react';
import { Lock, RefreshCw } from 'lucide-react';
import { useLanguage } from '../../contexts/LanguageContext';
import { Server } from '../../types';
import { Modal } from '../ui/Modal';

const PROTOCOL_DEFS = [
  {
    key: 'openssh',
    label: 'OpenSSH',
    portKey: 'sshPort' as const,
    descEn: 'Primary hardened SSH daemon (ssh.socket compatible)',
    descFa: 'سرویس اصلی SSH (سازگار با ssh.socket اوبونتو ۲۴.۰۴)',
  },
  {
    key: 'dropbear',
    label: 'Dropbear',
    portKey: 'dropbearPort' as const,
    descEn: 'Lightweight secondary SSH tunnel server',
    descFa: 'سرور SSH سبک و سریع برای عبور از محدودیت پورت‌ها',
  },
  {
    key: 'udpgw',
    label: 'BadVPN UDPGW',
    portKey: 'udpgwPort' as const,
    descEn: 'UDP-over-TCP forwarding for voice calls & gaming',
    descFa: 'انتقال ترافیک UDP برای تماس صوتی و بازی آنلاین',
  },
  {
    key: 'ws',
    label: 'WebSocket-SSH',
    portKey: 'wsPort' as const,
    descEn: 'HTTP Upgrade WebSocket tunnel (CDN / HTTP Custom)',
    descFa: 'تونل SSH روی وب‌سوکت (مناسب CDN و HTTP Custom)',
  },
  {
    key: 'stunnel',
    label: 'Stunnel TLS',
    portKey: 'stunnelPort' as const,
    descEn: 'TLS encrypted SSH encapsulation',
    descFa: 'رمزنگاری لایه TLS روی ترافیک SSH',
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
  const [portInputs, setPortInputs] = useState<Record<string, number>>({});

  useEffect(() => {
    if (!server) return;
    setPortInputs({
      openssh: server.sshPort,
      dropbear: server.dropbearPort,
      udpgw: server.udpgwPort,
      ws: server.wsPort,
      stunnel: server.stunnelPort,
    });
  }, [server?.id]);

  return (
    <Modal
      isOpen={Boolean(server)}
      onClose={onClose}
      title={server ? `${t('servers.protocols')} — ${server.name}` : ''}
      subtitle={server?.ip}
      maxWidth="2xl"
    >
      {server && (
        <div className="divide-y divide-zinc-200 dark:divide-zinc-800">
          {PROTOCOL_DEFS.map(proto => {
            const state = (server.servicesStatus as any)?.[proto.key] || 'active';
            const isActive = state === 'active';
            return (
              <div
                key={proto.key}
                className="py-4 first:pt-0 last:pb-0 flex flex-col lg:flex-row lg:items-center justify-between gap-3.5"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2.5">
                    <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                      {proto.label}
                    </span>
                    <span
                      className={`text-xs font-medium ${
                        isActive ? 'text-emerald-600 dark:text-emerald-400' : 'text-zinc-500'
                      }`}
                    >
                      {isActive
                        ? t('common.active')
                        : state === 'inactive'
                        ? lang === 'fa'
                          ? 'غیرفعال'
                          : 'Inactive'
                        : state === 'not-installed'
                        ? lang === 'fa'
                          ? 'نصب نشده'
                          : 'Not installed'
                        : state}
                    </span>
                  </div>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                    {lang === 'fa' ? proto.descFa : proto.descEn}
                  </p>
                </div>

                <div className="grid grid-cols-2 sm:flex sm:items-center gap-2 shrink-0">
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    dir="ltr"
                    aria-label={`${proto.label} port`}
                    value={portInputs[proto.key] ?? server[proto.portKey]}
                    onChange={e =>
                      setPortInputs(prev => ({ ...prev, [proto.key]: Number(e.target.value) }))
                    }
                    className="h-9 sm:w-20 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-2.5 text-xs font-mono tabular-nums text-zinc-900 dark:text-zinc-100"
                  />
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() =>
                      onAction(proto.key, 'port', portInputs[proto.key] ?? server[proto.portKey])
                    }
                    className="h-9 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs font-medium whitespace-nowrap inline-flex items-center justify-center transition-colors"
                  >
                    {lang === 'fa' ? 'تغییر پورت' : 'Apply Port'}
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => onAction(proto.key, 'restart')}
                    className="h-9 px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-60 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>{lang === 'fa' ? 'ریستارت' : 'Restart'}</span>
                  </button>
                  {proto.key !== 'openssh' ? (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => onAction(proto.key, isActive ? 'stop' : 'start')}
                      className="h-9 min-w-[68px] px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-60 inline-flex items-center justify-center whitespace-nowrap transition-colors"
                    >
                      {isActive ? (lang === 'fa' ? 'توقف' : 'Stop') : lang === 'fa' ? 'شروع' : 'Start'}
                    </button>
                  ) : (
                    <span
                      className="h-9 min-w-[68px] px-2.5 rounded-lg border border-dashed border-zinc-200 dark:border-zinc-800 text-[11px] text-zinc-400 inline-flex items-center justify-center gap-1 whitespace-nowrap"
                      title={lang === 'fa' ? 'سرویس اصلی قابل توقف نیست' : 'Core daemon cannot be stopped'}
                    >
                      <Lock className="w-3 h-3" />
                      <span>{lang === 'fa' ? 'الزامی' : 'Core'}</span>
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Modal>
  );
}
