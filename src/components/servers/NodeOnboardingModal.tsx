import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  Radio,
  ShieldCheck,
  SlidersHorizontal,
  Zap,
} from 'lucide-react';
import { useLanguage } from '../../contexts/LanguageContext';
import { useToast } from '../../contexts/ToastContext';
import { apiRequest } from '../../lib/api';
import { copyToClipboard } from '../../lib/clipboard';
import { EnrollmentStatusResponse, EnrollmentTokenResponse, NodeGroup } from '../../types';
import { Modal } from '../ui/Modal';
import { Select } from '../ui/Select';

interface NodeOnboardingModalProps {
  isOpen: boolean;
  onClose: () => void;
  groups: NodeGroup[];
  onCompleted: () => Promise<void>;
}

const REGION_PRESETS = ['Germany', 'Netherlands', 'Finland', 'France', 'United States', 'Turkey'];

function isLocalhostOrigin(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    return ['localhost', '127.0.0.1', '[::1]', '::1'].includes(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function NodeOnboardingModal({
  isOpen,
  onClose,
  groups,
  onCompleted,
}: NodeOnboardingModalProps) {
  const { t, lang } = useLanguage();
  const { notify } = useToast();

  const [tab, setTab] = useState<'auto_join' | 'direct_ssh'>('auto_join');
  const [showAutoAdvanced, setShowAutoAdvanced] = useState(false);
  const [showDirectAdvanced, setShowDirectAdvanced] = useState(false);
  const autoAdvRef = useRef<HTMLDivElement>(null);
  const directAdvRef = useRef<HTMLDivElement>(null);

  const defaultOrigin = typeof window !== 'undefined' ? window.location.origin : '';

  const [enrollForm, setEnrollForm] = useState({
    name: '',
    location: 'Germany',
    groupId: '',
    sshPort: 0,
    dropbearPort: 443,
    wsPort: 80,
    stunnelPort: 444,
    udpgwPort: 7300,
    enableDropbear: true,
    enableWs: true,
    enableStunnel: true,
    enableUdpGw: true,
    panelUrl: defaultOrigin,
  });
  const [enrollResult, setEnrollResult] = useState<EnrollmentTokenResponse | null>(null);
  const [enrollPollState, setEnrollPollState] = useState<EnrollmentStatusResponse | null>(null);
  const [enrollLoading, setEnrollLoading] = useState(false);

  const [directForm, setDirectForm] = useState({
    name: '',
    ip: '',
    sshPort: 22,
    targetSshPort: 22,
    sshUsername: 'root',
    authType: 'password' as 'password' | 'key',
    secret: '',
    location: 'Germany',
    groupId: '',
    dropbearPort: 443,
    wsPort: 80,
    stunnelPort: 444,
    udpgwPort: 7300,
    enableDropbear: true,
    enableWs: true,
    enableStunnel: true,
    enableUdpGw: true,
  });
  const [directDeploying, setDirectDeploying] = useState(false);

  // Reset form cleanly only when the modal transitions from closed -> open
  const prevOpenRef = useRef(false);
  useEffect(() => {
    const justOpened = isOpen && !prevOpenRef.current;
    prevOpenRef.current = isOpen;
    if (!justOpened) return;
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const defaultPool = groups[0] ? String(groups[0].id) : '';
    setTab('auto_join');
    setEnrollResult(null);
    setEnrollPollState(null);
    setShowAutoAdvanced(false);
    setShowDirectAdvanced(false);
    setEnrollForm({
      name: '',
      location: 'Germany',
      groupId: defaultPool,
      sshPort: 0,
      dropbearPort: 443,
      wsPort: 80,
      stunnelPort: 444,
      udpgwPort: 7300,
      enableDropbear: true,
      enableWs: true,
      enableStunnel: true,
      enableUdpGw: true,
      panelUrl: origin,
    });
    setDirectForm({
      name: '',
      ip: '',
      sshPort: 22,
      targetSshPort: 22,
      sshUsername: 'root',
      authType: 'password',
      secret: '',
      location: 'Germany',
      groupId: defaultPool,
      dropbearPort: 443,
      wsPort: 80,
      stunnelPort: 444,
      udpgwPort: 7300,
      enableDropbear: true,
      enableWs: true,
      enableStunnel: true,
      enableUdpGw: true,
    });
  }, [isOpen, groups]);

  // Live 3-second polling while waiting for 1-command enrollment callback
  useEffect(() => {
    if (!isOpen || tab !== 'auto_join' || !enrollResult) return;
    if (enrollPollState?.status === 'enrolled' || enrollPollState?.status === 'expired') return;

    let cancelled = false;
    const poll = async () => {
      try {
        const res = await apiRequest<EnrollmentStatusResponse>(
          `/api/servers/enroll/status/${encodeURIComponent(enrollResult.token)}`,
          { silent: true }
        );
        if (cancelled) return;
        setEnrollPollState(res);
        if (res.status === 'enrolled') {
          await onCompleted();
          notify(
            lang === 'fa'
              ? `نود ${res.server?.name || ''} با موفقیت به پنل متصل شد.`
              : `Node ${res.server?.name || ''} joined and verified automatically.`
          );
        }
      } catch {
        // Keep polling on transient network hiccup
      }
    };

    const timer = window.setInterval(poll, 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isOpen, tab, enrollResult, enrollPollState?.status, onCompleted, notify, lang]);

  const scrollIntoViewSmooth = (ref: React.RefObject<HTMLDivElement | null>) => {
    window.setTimeout(() => {
      ref.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 40);
  };

  const handleCopyCommand = async (text: string) => {
    const ok = await copyToClipboard(text);
    if (ok) {
      notify(t('common.copied'));
    } else {
      notify(t('common.copyFailed'), 'error');
    }
  };

  const handleGenerateToken = async (e: React.FormEvent) => {
    e.preventDefault();
    setEnrollLoading(true);
    try {
      const res = await apiRequest<EnrollmentTokenResponse>('/api/servers/enroll/token', {
        method: 'POST',
        body: {
          name: enrollForm.name.trim(),
          location: enrollForm.location.trim() || 'Global',
          groupId: enrollForm.groupId ? Number(enrollForm.groupId) : null,
          sshPort: Number(enrollForm.sshPort),
          dropbearPort: Number(enrollForm.dropbearPort),
          wsPort: Number(enrollForm.wsPort),
          stunnelPort: Number(enrollForm.stunnelPort),
          udpgwPort: Number(enrollForm.udpgwPort),
          enableDropbear: enrollForm.enableDropbear,
          enableWs: enrollForm.enableWs,
          enableStunnel: enrollForm.enableStunnel,
          enableUdpGw: enrollForm.enableUdpGw,
          panelUrl: enrollForm.panelUrl.trim(),
        },
      });
      setEnrollResult(res);
      setEnrollPollState({ status: 'pending' });
      notify(lang === 'fa' ? 'دستور یک‌بارمصرف اتصال نود ساخته شد.' : 'Single-use auto-join command generated.');
    } catch (err: any) {
      notify(err?.message || 'Failed to generate enrollment command', 'error');
    } finally {
      setEnrollLoading(false);
    }
  };

  const handleDirectDeploy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!directForm.secret.trim()) {
      notify(
        lang === 'fa'
          ? 'وارد کردن رمز عبور یا کلید خصوصی موقت SSH الزامی است.'
          : 'Temporary SSH password or private key is required.',
        'error'
      );
      return;
    }
    setDirectDeploying(true);
    try {
      await apiRequest('/api/servers/bootstrap-ssh', {
        method: 'POST',
        body: {
          name: directForm.name.trim(),
          ip: directForm.ip.trim(),
          sshPort: Number(directForm.sshPort),
          targetSshPort: Number(directForm.targetSshPort || directForm.sshPort),
          sshUsername: directForm.sshUsername.trim() || 'root',
          authType: directForm.authType,
          secret: directForm.secret,
          location: directForm.location.trim() || 'Remote',
          groupId: directForm.groupId ? Number(directForm.groupId) : null,
          dropbearPort: Number(directForm.dropbearPort),
          wsPort: Number(directForm.wsPort),
          stunnelPort: Number(directForm.stunnelPort),
          udpgwPort: Number(directForm.udpgwPort),
          enableDropbear: directForm.enableDropbear,
          enableWs: directForm.enableWs,
          enableStunnel: directForm.enableStunnel,
          enableUdpGw: directForm.enableUdpGw,
        },
      });
      await onCompleted();
      onClose();
      notify(
        lang === 'fa'
          ? 'کلید Ed25519 نصب شد و نود با پروتکل‌های انتخاب‌شده به پنل اضافه شد.'
          : 'Ed25519 key installed and node deployed automatically.'
      );
    } catch (err: any) {
      notify(err?.message || 'Direct SSH deployment failed', 'error');
    } finally {
      setDirectDeploying(false);
    }
  };

  const localhostCallback = isLocalhostOrigin(enrollForm.panelUrl);

  const autoEnabledCount =
    1 +
    (enrollForm.enableDropbear ? 1 : 0) +
    (enrollForm.enableWs ? 1 : 0) +
    (enrollForm.enableStunnel ? 1 : 0) +
    (enrollForm.enableUdpGw ? 1 : 0);

  const directEnabledCount =
    1 +
    (directForm.enableDropbear ? 1 : 0) +
    (directForm.enableWs ? 1 : 0) +
    (directForm.enableStunnel ? 1 : 0) +
    (directForm.enableUdpGw ? 1 : 0);

  const renderProtocolPortGrid = <
    T extends {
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
  >(
    state: T,
    setState: React.Dispatch<React.SetStateAction<T>>,
    sshKey: 'sshPort' | 'targetSshPort',
    idPrefix: string
  ) => (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
      {/* OpenSSH — always required; Auto (0) preserves existing node SSH port in 1-command mode */}
      <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border border-emerald-500/30 bg-emerald-500/5">
        <div className="min-w-0">
          <label htmlFor={`${idPrefix}-ssh`} className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 block">
            {sshKey === 'targetSshPort'
              ? lang === 'fa'
                ? 'OpenSSH مقصد'
                : 'Target SSH'
              : 'OpenSSH'}
          </label>
          <span className="text-[10px] text-emerald-600 dark:text-emerald-400">
            {sshKey === 'sshPort' && Number(state[sshKey]) === 0
              ? lang === 'fa'
                ? 'حفظ پورت فعلی سرور'
                : 'Keep current port'
              : lang === 'fa'
              ? 'الزامی'
              : 'Required'}
          </span>
        </div>
        {sshKey === 'sshPort' ? (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                setState(prev => ({
                  ...prev,
                  [sshKey]: Number(prev[sshKey]) === 0 ? 22 : 0,
                }))
              }
              className={`h-8 px-2 rounded-md border text-[11px] font-medium transition-colors whitespace-nowrap ${
                Number(state[sshKey]) === 0
                  ? 'border-emerald-500 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-400'
              }`}
            >
              {lang === 'fa' ? 'خودکار' : 'Auto'}
            </button>
            {Number(state[sshKey]) !== 0 && (
              <input
                id={`${idPrefix}-ssh`}
                type="number"
                min={1}
                max={65535}
                dir="ltr"
                value={state[sshKey] ?? 22}
                onChange={e => setState(prev => ({ ...prev, [sshKey]: Number(e.target.value) }))}
                className="w-18 h-8 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-md px-2 text-xs font-mono tabular-nums text-center"
              />
            )}
          </div>
        ) : (
          <input
            id={`${idPrefix}-ssh`}
            type="number"
            min={1}
            max={65535}
            dir="ltr"
            value={state[sshKey] ?? 22}
            onChange={e => setState(prev => ({ ...prev, [sshKey]: Number(e.target.value) }))}
            className="w-20 h-8 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-md px-2 text-xs font-mono tabular-nums text-center"
          />
        )}
      </div>

      {(
        [
          {
            flag: 'enableDropbear' as const,
            port: 'dropbearPort' as const,
            label: 'Dropbear',
          },
          {
            flag: 'enableWs' as const,
            port: 'wsPort' as const,
            label: 'WebSocket',
          },
          {
            flag: 'enableStunnel' as const,
            port: 'stunnelPort' as const,
            label: 'Stunnel TLS',
          },
          {
            flag: 'enableUdpGw' as const,
            port: 'udpgwPort' as const,
            label: 'UDPGW',
          },
        ] as const
      ).map(item => {
        const checked = state[item.flag];
        return (
          <div
            key={item.flag}
            className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg border transition-colors ${
              checked
                ? 'border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950'
                : 'border-zinc-200/60 dark:border-zinc-800/60 bg-zinc-50/50 dark:bg-zinc-900/40 opacity-65'
            }`}
          >
            <label className="flex items-center gap-2 cursor-pointer min-w-0">
              <input
                type="checkbox"
                checked={checked}
                onChange={e => setState(prev => ({ ...prev, [item.flag]: e.target.checked }))}
                className="w-4 h-4 rounded border-zinc-300 dark:border-zinc-700 text-emerald-600 focus:ring-emerald-500 shrink-0"
              />
              <span className="text-xs font-medium text-zinc-800 dark:text-zinc-200 truncate">
                {item.label}
              </span>
            </label>
            <input
              id={`${idPrefix}-${item.port}`}
              aria-label={`${item.label} port`}
              type="number"
              min={1}
              max={65535}
              dir="ltr"
              disabled={!checked}
              value={state[item.port]}
              onChange={e => setState(prev => ({ ...prev, [item.port]: Number(e.target.value) }))}
              className="w-20 h-8 bg-white dark:bg-zinc-900 disabled:opacity-50 border border-zinc-200 dark:border-zinc-800 rounded-md px-2 text-xs font-mono tabular-nums text-center"
            />
          </div>
        );
      })}
    </div>
  );

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={lang === 'fa' ? 'اتصال سریع نود اوبونتو' : 'Connect Ubuntu Node'}
      subtitle={
        lang === 'fa'
          ? 'راه‌اندازی امن و خودکار با کلید Ed25519 و پین شدن اثرانگشت SSH — بدون تنظیمات پیچیده'
          : 'Zero-friction Ed25519 key enrollment, MITM fingerprint pinning, and automatic tunnel setup'
      }
      maxWidth="2xl"
      footer={
        tab === 'direct_ssh' ? (
          <div className="grid grid-cols-2 sm:flex sm:items-center sm:justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="h-9.5 sm:h-9 px-4 sm:min-w-[104px] rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-sm font-medium text-zinc-700 dark:text-zinc-300 inline-flex items-center justify-center"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              form="nextshield-direct-ssh-form"
              disabled={directDeploying}
              className="h-9.5 sm:h-9 px-5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <Zap className={`w-4 h-4 ${directDeploying ? 'animate-pulse' : ''}`} />
              <span>{directDeploying ? t('servers.directSshDeploying') : t('servers.directSshSubmit')}</span>
            </button>
          </div>
        ) : enrollResult ? (
          <div className="grid grid-cols-2 sm:flex sm:items-center sm:justify-end gap-2.5">
            <button
              type="button"
              onClick={() => {
                setEnrollResult(null);
                setEnrollPollState(null);
              }}
              className="h-9.5 sm:h-9 px-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-sm font-medium text-zinc-700 dark:text-zinc-300 inline-flex items-center justify-center whitespace-nowrap"
            >
              {lang === 'fa' ? 'ساخت دستور جدید' : 'New Command'}
            </button>
            <button
              type="button"
              onClick={async () => {
                await onCompleted();
                onClose();
              }}
              className="h-9.5 sm:h-9 px-5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <Check className="w-4 h-4" />
              <span>
                {enrollPollState?.status === 'enrolled'
                  ? t('common.confirm')
                  : lang === 'fa'
                  ? 'بروزرسانی و بستن'
                  : 'Refresh & Close'}
              </span>
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:flex sm:items-center sm:justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="h-9.5 sm:h-9 px-4 sm:min-w-[104px] rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-sm font-medium text-zinc-700 dark:text-zinc-300 inline-flex items-center justify-center"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              form="nextshield-autojoin-form"
              disabled={enrollLoading}
              className="h-9.5 sm:h-9 px-5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <Zap className="w-4 h-4" />
              <span>{lang === 'fa' ? 'تولید دستور یک‌بارمصرف' : 'Generate Join Command'}</span>
            </button>
          </div>
        )
      }
    >
      <div className="space-y-4">
        {/* 2-Tab Switcher */}
        <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
          <button
            type="button"
            onClick={() => setTab('auto_join')}
            className={`h-8.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap px-2 truncate ${
              tab === 'auto_join'
                ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-zinc-50 shadow-2xs'
                : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100'
            }`}
          >
            {t('servers.tabAutoJoin')}
          </button>
          <button
            type="button"
            onClick={() => setTab('direct_ssh')}
            className={`h-8.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap px-2 truncate ${
              tab === 'direct_ssh'
                ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-zinc-50 shadow-2xs'
                : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100'
            }`}
          >
            {t('servers.tabDirectSsh')}
          </button>
        </div>

        {tab === 'auto_join' ? (
          !enrollResult ? (
            <form id="nextshield-autojoin-form" onSubmit={handleGenerateToken} className="space-y-4">
              {/* Simple 3-field quick path */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="space-y-1.5">
                  <label htmlFor="enroll-name" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
                    {t('servers.name')}
                  </label>
                  <input
                    id="enroll-name"
                    required
                    type="text"
                    dir="auto"
                    value={enrollForm.name}
                    onChange={e => setEnrollForm(prev => ({ ...prev, name: e.target.value }))}
                    placeholder={lang === 'fa' ? 'مثلاً آلمان ۱ — فرانکفورت' : 'Frankfurt Edge 01'}
                    className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm text-zinc-900 dark:text-zinc-100"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="enroll-group" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
                    {lang === 'fa' ? 'گروه سرورها' : 'Node Pool'}
                  </label>
                  <Select
                    id="enroll-group"
                    wrapperClassName="w-full"
                    className="h-10"
                    value={enrollForm.groupId}
                    onChange={e => setEnrollForm(prev => ({ ...prev, groupId: e.target.value }))}
                  >
                    <option value="">{lang === 'fa' ? 'بدون گروه (تخصیص بعدی)' : 'None (Assign later)'}</option>
                    {groups.map(g => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </Select>
                </div>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="enroll-location" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
                  {t('servers.location')}
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    id="enroll-location"
                    required
                    type="text"
                    dir="auto"
                    value={enrollForm.location}
                    onChange={e => setEnrollForm(prev => ({ ...prev, location: e.target.value }))}
                    placeholder="Germany"
                    className="w-full sm:w-48 h-9.5 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm text-zinc-900 dark:text-zinc-100 shrink-0"
                  />
                  <div className="flex flex-wrap items-center gap-1.5">
                    {REGION_PRESETS.map(region => (
                      <button
                        key={region}
                        type="button"
                        onClick={() => setEnrollForm(prev => ({ ...prev, location: region }))}
                        className={`h-8 px-2.5 rounded-md border text-xs transition-colors ${
                          enrollForm.location === region
                            ? 'border-emerald-500 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 font-medium'
                            : 'border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60 text-zinc-600 dark:text-zinc-400 hover:border-zinc-300 dark:hover:border-zinc-700'
                        }`}
                      >
                        {region}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Surface Panel Public URL automatically ONLY when accessed via localhost */}
              {localhostCallback && (
                <div className="rounded-lg border border-amber-500/35 bg-amber-500/5 p-3 space-y-2">
                  <div className="flex items-start gap-2 text-xs text-amber-800 dark:text-amber-300">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>
                      {lang === 'fa'
                        ? 'پنل روی آدرس محلی (localhost) باز شده است. برای اتصال نود ریموت از اینترنت، IP یا دامنه عمومی پنل را وارد کنید:'
                        : 'Panel is opened on localhost. Enter a public IP or domain reachable by the remote VPS:'}
                    </span>
                  </div>
                  <input
                    required
                    type="url"
                    dir="ltr"
                    aria-label={lang === 'fa' ? 'آدرس عمومی پنل' : 'Panel Public URL'}
                    value={enrollForm.panelUrl}
                    onChange={e => setEnrollForm(prev => ({ ...prev, panelUrl: e.target.value }))}
                    placeholder="https://panel.example.com"
                    className="w-full h-9.5 bg-white dark:bg-zinc-950 border border-amber-500/35 rounded-lg px-3 text-sm font-mono text-zinc-900 dark:text-zinc-100"
                  />
                </div>
              )}

              {/* Collapsible Advanced: Protocols, Ports & Callback URL */}
              <div className="rounded-lg border border-zinc-200 dark:border-zinc-800">
                <button
                  type="button"
                  aria-expanded={showAutoAdvanced}
                  onClick={() => {
                    const next = !showAutoAdvanced;
                    setShowAutoAdvanced(next);
                    if (next) scrollIntoViewSmooth(autoAdvRef);
                  }}
                  className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-900/60 rounded-lg transition-colors"
                >
                  <span className="inline-flex items-center gap-2">
                    <SlidersHorizontal className="w-3.5 h-3.5 text-emerald-500" />
                    <span>
                      {lang === 'fa'
                        ? `تنظیمات پیشرفته پروتکل‌ها و پورت‌ها (${autoEnabledCount}/۵ فعال)`
                        : `Advanced Protocols, Ports & URL (${autoEnabledCount}/5 enabled)`}
                    </span>
                  </span>
                  <ChevronDown
                    className={`w-4 h-4 text-zinc-400 transition-transform ${showAutoAdvanced ? 'rotate-180' : ''}`}
                  />
                </button>

                {showAutoAdvanced && (
                  <div
                    ref={autoAdvRef}
                    className="px-3.5 pb-3.5 pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-3"
                  >
                    {renderProtocolPortGrid(enrollForm, setEnrollForm, 'sshPort', 'enroll')}

                    {!localhostCallback && (
                      <div className="space-y-1">
                        <label
                          htmlFor="enroll-panel-url"
                          className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block"
                        >
                          {lang === 'fa' ? 'آدرس عمومی پنل (اختیاری — تشخیص خودکار)' : 'Panel Callback URL (auto-detected)'}
                        </label>
                        <input
                          id="enroll-panel-url"
                          required
                          type="url"
                          dir="ltr"
                          value={enrollForm.panelUrl}
                          onChange={e => setEnrollForm(prev => ({ ...prev, panelUrl: e.target.value }))}
                          placeholder="https://panel.example.com"
                          className="w-full h-9 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-xs font-mono text-zinc-900 dark:text-zinc-100"
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/70 p-3 text-xs text-zinc-600 dark:text-zinc-400 flex items-start gap-2.5 leading-relaxed">
                <ShieldCheck className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                <span>
                  {lang === 'fa'
                    ? 'بدون نیاز به رمز عبور روت یا کپی دستی کلید! پورت فعلی SSH سرور به‌طور خودکار حفظ می‌شود و پورت‌های اشغال‌شده (مثل ۴۴۳/۸۰) هوشمندانه جابه‌جا می‌شوند.'
                    : 'No root password or manual key copy needed. Automatically preserves the node’s current SSH port and shifts any busy ports (e.g. 443/80) without disrupting existing services.'}
                </span>
              </div>
            </form>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                <span className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 font-medium">
                  <Clock className="w-3.5 h-3.5" />
                  {lang === 'fa' ? 'اعتبار یک‌بارمصرف: ۱۵ دقیقه' : 'Single-use token valid for 15 minutes'}
                </span>
                <span dir="ltr" className="font-mono text-[11px] truncate max-w-[260px]">
                  {enrollResult.controlKeyFingerprint}
                </span>
              </div>

              {enrollPollState?.status === 'enrolled' ? (
                <div className="p-4 rounded-xl border border-emerald-500/40 bg-emerald-500/10 space-y-2">
                  <div className="flex items-center gap-2 text-sm font-semibold text-emerald-700 dark:text-emerald-300">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>{t('servers.nodeJoined')}</span>
                  </div>
                  {enrollPollState.server && (
                    <div
                      className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono text-zinc-700 dark:text-zinc-200"
                      dir="ltr"
                    >
                      <span>{enrollPollState.server.name}</span>
                      <span>·</span>
                      <span>{enrollPollState.server.ip}</span>
                      {enrollPollState.server.osInfo && (
                        <>
                          <span>·</span>
                          <span>{enrollPollState.server.osInfo}</span>
                        </>
                      )}
                    </div>
                  )}
                </div>
              ) : enrollPollState?.status === 'expired' ? (
                <div className="p-3 rounded-lg border border-rose-500/30 bg-rose-500/10 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{t('servers.tokenExpired')}</span>
                </div>
              ) : (
                <div className="p-3 rounded-lg border border-emerald-500/25 bg-emerald-500/5 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
                  <Radio className="w-4 h-4 shrink-0 animate-pulse" />
                  <span>{t('servers.waitingNode')}</span>
                </div>
              )}

              <p className="text-sm text-zinc-600 dark:text-zinc-400 leading-relaxed">
                {lang === 'fa'
                  ? 'این یک دستور را در ترمینال سرور اوبونتو (20.04–26.04 LTS) اجرا کنید تا نود به‌صورت خودکار به پنل متصل شود:'
                  : 'Run this single command on your Ubuntu 20.04–26.04 LTS VPS as root to complete automatic enrollment:'}
              </p>

              <div className="flex items-center gap-2 p-3.5 rounded-lg bg-zinc-950 border border-zinc-800" dir="ltr">
                <code className="text-xs font-mono text-emerald-400 flex-1 [overflow-wrap:anywhere] leading-relaxed select-all">
                  {enrollResult.command}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopyCommand(enrollResult.command)}
                  className="w-9 h-9 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 inline-flex items-center justify-center shrink-0 transition-colors"
                  title={t('common.copy')}
                  aria-label={t('common.copy')}
                >
                  <Copy className="w-4 h-4" />
                </button>
              </div>
            </div>
          )
        ) : (
          /* Tab 2: Direct SSH Auto-Deploy */
          <form id="nextshield-direct-ssh-form" onSubmit={handleDirectDeploy} className="space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="space-y-1.5">
                <label htmlFor="direct-name" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
                  {t('servers.name')}
                </label>
                <input
                  id="direct-name"
                  required
                  type="text"
                  dir="auto"
                  value={directForm.name}
                  onChange={e => setDirectForm(prev => ({ ...prev, name: e.target.value }))}
                  placeholder={lang === 'fa' ? 'مثلاً هلند ۱ — آمستردام' : 'Amsterdam Edge 01'}
                  className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="direct-ip" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
                  {t('servers.ip')}
                </label>
                <input
                  id="direct-ip"
                  required
                  type="text"
                  dir="ltr"
                  value={directForm.ip}
                  onChange={e => setDirectForm(prev => ({ ...prev, ip: e.target.value }))}
                  placeholder="203.0.113.20"
                  className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1.5">
                <label htmlFor="direct-user" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
                  {t('servers.sshUser')}
                </label>
                <input
                  id="direct-user"
                  required
                  type="text"
                  dir="ltr"
                  value={directForm.sshUsername}
                  onChange={e => setDirectForm(prev => ({ ...prev, sshUsername: e.target.value }))}
                  className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="direct-ssh-port" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
                  {lang === 'fa' ? 'پورت فعلی SSH' : 'Current SSH Port'}
                </label>
                <input
                  id="direct-ssh-port"
                  required
                  type="number"
                  min={1}
                  max={65535}
                  dir="ltr"
                  value={directForm.sshPort}
                  onChange={e => {
                    const nextPort = Number(e.target.value);
                    setDirectForm(prev => ({
                      ...prev,
                      sshPort: nextPort,
                      targetSshPort: prev.targetSshPort === prev.sshPort ? nextPort : prev.targetSshPort,
                    }));
                  }}
                  className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono tabular-nums"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="direct-auth" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
                  {t('servers.authType')}
                </label>
                <Select
                  id="direct-auth"
                  wrapperClassName="w-full"
                  className="h-10"
                  value={directForm.authType}
                  onChange={e =>
                    setDirectForm(prev => ({ ...prev, authType: e.target.value as 'password' | 'key', secret: '' }))
                  }
                >
                  <option value="password">{t('servers.authPass')}</option>
                  <option value="key">{t('servers.authKey')}</option>
                </Select>
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="direct-secret" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
                {directForm.authType === 'password'
                  ? lang === 'fa'
                    ? 'رمز عبور موقت SSH (ذخیره نمی‌شود)'
                    : 'Temporary SSH Password (never stored)'
                  : t('servers.sshPrivateKey')}
              </label>
              {directForm.authType === 'key' ? (
                <textarea
                  id="direct-secret"
                  required
                  rows={3}
                  dir="ltr"
                  value={directForm.secret}
                  onChange={e => setDirectForm(prev => ({ ...prev, secret: e.target.value }))}
                  placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                  className="w-full bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg p-3 text-xs font-mono"
                />
              ) : (
                <input
                  id="direct-secret"
                  required
                  type="password"
                  dir="ltr"
                  value={directForm.secret}
                  onChange={e => setDirectForm(prev => ({ ...prev, secret: e.target.value }))}
                  className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono"
                />
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="space-y-1.5">
                <label htmlFor="direct-location" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
                  {t('servers.location')}
                </label>
                <input
                  id="direct-location"
                  required
                  type="text"
                  dir="auto"
                  value={directForm.location}
                  onChange={e => setDirectForm(prev => ({ ...prev, location: e.target.value }))}
                  className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="direct-group" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
                  {lang === 'fa' ? 'گروه سرورها' : 'Node Pool'}
                </label>
                <Select
                  id="direct-group"
                  wrapperClassName="w-full"
                  className="h-10"
                  value={directForm.groupId}
                  onChange={e => setDirectForm(prev => ({ ...prev, groupId: e.target.value }))}
                >
                  <option value="">{lang === 'fa' ? 'بدون گروه' : 'None'}</option>
                  {groups.map(g => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </Select>
              </div>
            </div>

            <div className="rounded-lg border border-zinc-200 dark:border-zinc-800">
              <button
                type="button"
                aria-expanded={showDirectAdvanced}
                onClick={() => {
                  const next = !showDirectAdvanced;
                  setShowDirectAdvanced(next);
                  if (next) scrollIntoViewSmooth(directAdvRef);
                }}
                className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-900/60 rounded-lg transition-colors"
              >
                <span className="inline-flex items-center gap-2">
                  <SlidersHorizontal className="w-3.5 h-3.5 text-emerald-500" />
                  <span>
                    {lang === 'fa'
                      ? `پروتکل‌ها و پورت‌های پیشرفته (${directEnabledCount}/۵ فعال)`
                      : `Advanced Protocols & Ports (${directEnabledCount}/5 enabled)`}
                  </span>
                </span>
                <ChevronDown
                  className={`w-4 h-4 text-zinc-400 transition-transform ${showDirectAdvanced ? 'rotate-180' : ''}`}
                />
              </button>
              {showDirectAdvanced && (
                <div ref={directAdvRef} className="px-3.5 pb-3.5 pt-3 border-t border-zinc-200 dark:border-zinc-800">
                  {renderProtocolPortGrid(directForm, setDirectForm, 'targetSshPort', 'direct')}
                </div>
              )}
            </div>

            <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/70 p-3 text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
              {lang === 'fa'
                ? 'پنل یک‌بار از طریق SSH متصل می‌شود، کلید Ed25519 خود را نصب می‌کند، پروتکل‌های انتخاب‌شده را راه‌اندازی می‌کند و بدون ذخیره رمز عبور، نود را به حالت کلید مدیریت‌شده تبدیل می‌کند.'
                : 'The panel connects once over SSH, installs its managed Ed25519 key, deploys the selected protocols, pins the host key, and discards your temporary password.'}
            </div>
          </form>
        )}
      </div>
    </Modal>
  );
}
