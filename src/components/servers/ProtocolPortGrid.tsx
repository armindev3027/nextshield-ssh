import React from 'react';
import { protocolHint } from '../../lib/protocols';
import { Checkbox } from '../ui/FormField';

export interface ProtocolFields {
  sshPort?: number;
  targetSshPort?: number;
  dropbearPort: number;
  wsPort: number;
  stunnelPort: number;
  udpgwPort: number;
  enableDropbear: boolean;
  enableWs: boolean;
  enableStunnel: boolean;
  enableUdpGw: boolean;
}

interface ProtocolPortGridProps<T extends ProtocolFields> {
  state: T;
  setState: React.Dispatch<React.SetStateAction<T>>;
  sshKey: 'sshPort' | 'targetSshPort';
  idPrefix: string;
  lang: 'fa' | 'en';
  error?: string;
  autoSshPort?: boolean;
}

export function ProtocolPortGrid<T extends ProtocolFields>({
  state,
  setState,
  sshKey,
  idPrefix,
  lang,
  error,
  autoSshPort = false,
}: ProtocolPortGridProps<T>) {
  const fa = lang === 'fa';
  const protocols = [
    { flag: 'enableDropbear' as const, port: 'dropbearPort' as const, label: 'Dropbear', hintKey: 'dropbear' as const },
    { flag: 'enableWs' as const, port: 'wsPort' as const, label: 'WebSocket', hintKey: 'ws' as const },
    { flag: 'enableStunnel' as const, port: 'stunnelPort' as const, label: 'Stunnel TLS', hintKey: 'stunnel' as const },
    { flag: 'enableUdpGw' as const, port: 'udpgwPort' as const, label: 'UDPGW', hintKey: 'udpgw' as const },
  ] as const;
  const showAutoToggle = sshKey === 'sshPort' && autoSshPort;
  const sshPortValue = state[sshKey];

  return (
    <div className="space-y-2.5">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {/* OpenSSH — always required; Auto (0) preserves existing node SSH port in 1-command mode */}
        <div className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg border border-emerald-500/30 bg-emerald-500/5 min-w-0">
          <div className="min-w-0">
            <label
              htmlFor={showAutoToggle && Number(sshPortValue) === 0 ? undefined : `${idPrefix}-ssh`}
              className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 block"
            >
              {sshKey === 'targetSshPort' ? (fa ? 'OpenSSH مقصد' : 'Target OpenSSH') : 'OpenSSH'}
            </label>
            <span className="text-[11px] text-emerald-700 dark:text-emerald-400 leading-snug block">
              {showAutoToggle && Number(sshPortValue) === 0
                ? fa
                  ? 'پورت فعلی سرور حفظ می‌شود'
                  : 'Keeps the current server port'
                : fa
                ? 'الزامی · اتصال اصلی'
                : 'Required · primary connection'}
            </span>
          </div>
          {showAutoToggle ? (
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                aria-pressed={Number(sshPortValue) === 0}
                onClick={() =>
                  setState(prev => ({
                    ...prev,
                    [sshKey]: Number(prev[sshKey]) === 0 ? 22 : 0,
                  }))
                }
                className={`h-9 px-2 rounded-md border text-[11px] font-medium transition-colors whitespace-nowrap ${
                  Number(sshPortValue) === 0
                    ? 'border-emerald-500 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    : 'border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-400'
                }`}
              >
                {fa ? 'خودکار' : 'Auto'}
              </button>
              {Number(sshPortValue) !== 0 && (
                <input
                  id={`${idPrefix}-ssh`}
                  aria-label={fa ? 'پورت OpenSSH' : 'OpenSSH port'}
                  type="number"
                  min={1}
                  max={65535}
                  dir="ltr"
                  value={sshPortValue ?? 22}
                  onChange={e => setState(prev => ({ ...prev, [sshKey]: Number(e.target.value) }))}
                  className="w-18 h-9 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-md px-2 text-xs font-mono tabular-nums text-center"
                />
              )}
            </div>
          ) : (
            <input
              id={`${idPrefix}-ssh`}
              aria-label={fa ? 'پورت OpenSSH' : 'OpenSSH port'}
              type="number"
              min={1}
              max={65535}
              dir="ltr"
              value={sshPortValue ?? 22}
              onChange={e => setState(prev => ({ ...prev, [sshKey]: Number(e.target.value) }))}
              className="w-20 h-9 shrink-0 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-md px-2 text-xs font-mono tabular-nums text-center"
            />
          )}
        </div>

        {protocols.map(item => {
          const checked = state[item.flag];
          const portId = `${idPrefix}-${item.port}`;
          return (
            <div
              key={item.flag}
              className={`flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg border transition-colors min-w-0 ${
                checked
                  ? 'border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950'
                  : 'border-zinc-200/60 dark:border-zinc-800/60 bg-zinc-50/50 dark:bg-zinc-900/40 opacity-70'
              }`}
            >
              <div className="min-w-0">
                <label htmlFor={`${idPrefix}-${item.flag}`} className="flex items-center gap-2 cursor-pointer min-w-0">
                  <Checkbox
                    id={`${idPrefix}-${item.flag}`}
                    checked={checked}
                    onChange={e => setState(prev => ({ ...prev, [item.flag]: e.target.checked }))}
                  />
                  <span className="text-xs font-medium text-zinc-800 dark:text-zinc-200 truncate">
                    {item.label}
                  </span>
                </label>
                <span className="ms-6 mt-0.5 block text-[11px] text-zinc-500 dark:text-zinc-400 leading-snug">
                  {protocolHint(item.hintKey, lang)}
                </span>
              </div>
              <input
                id={portId}
                aria-label={`${item.label} ${fa ? 'پورت' : 'port'}`}
                type="number"
                min={1}
                max={65535}
                dir="ltr"
                disabled={!checked}
                value={state[item.port]}
                onChange={e => setState(prev => ({ ...prev, [item.port]: Number(e.target.value) }))}
                className="w-20 h-9 shrink-0 bg-white dark:bg-zinc-900 disabled:opacity-50 border border-zinc-200 dark:border-zinc-800 rounded-md px-2 text-xs font-mono tabular-nums text-center"
              />
            </div>
          );
        })}
      </div>
      {state.enableDropbear && (
        <p role="note" className="text-[11px] leading-relaxed text-amber-800 dark:text-amber-300">
          {fa
            ? 'Dropbear به‌صورت پیش‌فرض خاموش است و پس از اتصال بررسی می‌شود. اگر پردازش‌های تونل با UID کاربر اجرا نشوند، ممکن است سهمیه و قطع اتصال قابل تأیید نباشد؛ Dropbear برای حساب‌های محدود پیشنهاد نمی‌شود. سرویس‌ها، دسترسی‌های موجود و فایروال خودکار تغییر نمی‌کنند.'
            : 'Dropbear is off by default and verified after connection. If tunnel workers do not run under the user UID, quota enforcement and disconnection may not be verifiable; Dropbear is not recommended for limited accounts. Existing services, access and firewall are not changed automatically.'}
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-rose-600 dark:text-rose-400 leading-relaxed">
          {error}
        </p>
      )}
    </div>
  );
}
