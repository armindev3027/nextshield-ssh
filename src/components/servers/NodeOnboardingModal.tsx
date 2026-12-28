import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  KeyRound,
  Loader2,
  Radio,
  ShieldCheck,
  SlidersHorizontal,
  Terminal,
  Zap,
} from 'lucide-react';
import { useLanguage } from '../../contexts/LanguageContext';
import { useToast } from '../../contexts/ToastContext';
import { apiRequest } from '../../lib/api';
import { copyToClipboard } from '../../lib/clipboard';
import { localizeApiError } from '../../lib/errors';
import { EnrollmentStatusResponse, EnrollmentTokenResponse, NodeGroup } from '../../types';
import { Modal } from '../ui/Modal';
import { Select } from '../ui/Select';
import { Field, FormSection, Input, Textarea } from '../ui/FormField';
import { ProtocolPortGrid } from './ProtocolPortGrid';

interface NodeOnboardingModalProps {
  isOpen: boolean;
  onClose: () => void;
  groups: NodeGroup[];
  onCompleted: () => Promise<void>;
  onOpenManual?: () => void;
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

function isValidPortNumber(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= 65535;
}

function StepIndicator({ steps, current, label }: { steps: string[]; current: number; label: string }) {
  return (
    <ol aria-label={label} className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs">
      {steps.map((step, index) => {
        const number = index + 1;
        const active = number === current;
        const done = number < current;
        return (
          <li key={step} className="inline-flex items-center gap-2 min-w-0">
            <span
              className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
                done
                  ? 'bg-emerald-600 text-white'
                  : active
                  ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 ring-1 ring-emerald-500/40'
                  : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400'
              }`}
            >
              {done ? <Check className="w-3.5 h-3.5" /> : number}
            </span>
            <span
              className={`truncate ${
                active
                  ? 'font-semibold text-zinc-900 dark:text-zinc-100'
                  : 'text-zinc-500 dark:text-zinc-400'
              }`}
            >
              {step}
            </span>
            {index < steps.length - 1 && (
              <span aria-hidden="true" className="hidden sm:inline text-zinc-300 dark:text-zinc-700">
                /
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

type AutoFieldErrors = Partial<Record<'name' | 'location' | 'panelUrl' | 'ports', string>>;
type DirectFieldErrors = Partial<Record<'name' | 'ip' | 'sshUsername' | 'sshPort' | 'secret' | 'ports', string>>;

export function NodeOnboardingModal({
  isOpen,
  onClose,
  groups,
  onCompleted,
  onOpenManual,
}: NodeOnboardingModalProps) {
  const { t, lang } = useLanguage();
  const { notify } = useToast();
  const fa = lang === 'fa';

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
    enableDropbear: false,
    enableWs: true,
    enableStunnel: true,
    enableUdpGw: true,
    panelUrl: defaultOrigin,
  });
  const [enrollResult, setEnrollResult] = useState<EnrollmentTokenResponse | null>(null);
  const [enrollPollState, setEnrollPollState] = useState<EnrollmentStatusResponse | null>(null);
  const [enrollLoading, setEnrollLoading] = useState(false);
  const [autoErrors, setAutoErrors] = useState<AutoFieldErrors>({});
  const [autoError, setAutoError] = useState('');
  const [commandCopied, setCommandCopied] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const commandCopyTimerRef = useRef<number | undefined>(undefined);
  const enrolledHandledRef = useRef(false);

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
    enableDropbear: false,
    enableWs: true,
    enableStunnel: true,
    enableUdpGw: true,
  });
  const [directDeploying, setDirectDeploying] = useState(false);
  const [directErrors, setDirectErrors] = useState<DirectFieldErrors>({});
  const [directError, setDirectError] = useState('');

  useEffect(() => () => window.clearTimeout(commandCopyTimerRef.current), []);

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
    setAutoErrors({});
    setAutoError('');
    setDirectErrors({});
    setDirectError('');
    setCommandCopied(false);
    setFinishing(false);
    enrolledHandledRef.current = false;
    setEnrollForm({
      name: '',
      location: 'Germany',
      groupId: defaultPool,
      sshPort: 0,
      dropbearPort: 443,
      wsPort: 80,
      stunnelPort: 444,
      udpgwPort: 7300,
      enableDropbear: false,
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
      enableDropbear: false,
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
        if (res.status === 'enrolled' && !enrolledHandledRef.current) {
          enrolledHandledRef.current = true;
          notify(
            fa
              ? `نود ${res.server?.name || ''} با موفقیت به پنل متصل شد.`
              : `Node ${res.server?.name || ''} joined and verified automatically.`
          );
          try {
            await onCompleted();
          } catch {
            // The user can still refresh and close manually from the footer.
          }
        }
      } catch (err: any) {
        if (cancelled) return;
        // The status endpoint returns 404 for expired or unknown tokens.
        if (err?.status === 404) {
          setEnrollPollState({ status: 'expired' });
        }
        // Keep polling on transient network hiccups.
      }
    };

    const timer = window.setInterval(poll, 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isOpen, tab, enrollResult, enrollPollState?.status, onCompleted, notify, lang, fa]);

  const scrollIntoViewSmooth = (ref: React.RefObject<HTMLDivElement | null>) => {
    window.setTimeout(() => {
      ref.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 40);
  };

  const clearAutoError = (key: keyof AutoFieldErrors) => {
    setAutoErrors(prev => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const clearDirectError = (key: keyof DirectFieldErrors) => {
    setDirectErrors(prev => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const focusField = (id: string) => {
    window.setTimeout(() => {
      document.getElementById(id)?.focus();
    }, 0);
  };

  const handleCopyCommand = async (text: string) => {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCommandCopied(true);
      window.clearTimeout(commandCopyTimerRef.current);
      commandCopyTimerRef.current = window.setTimeout(() => setCommandCopied(false), 1800);
      notify(t('common.copied'));
    } else {
      notify(t('common.copyFailed'), 'error');
    }
  };

  const validateAutoForm = (): AutoFieldErrors => {
    const errors: AutoFieldErrors = {};
    if (!enrollForm.name.trim()) {
      errors.name = fa ? 'یک نام برای شناسایی سرور در پنل وارد کنید.' : 'Enter a name to identify this server in the panel.';
    }
    if (!enrollForm.location.trim()) {
      errors.location = fa ? 'موقعیت مکانی سرور را وارد کنید.' : 'Enter the server location.';
    }
    const panelUrl = enrollForm.panelUrl.trim();
    if (!panelUrl) {
      errors.panelUrl = fa
        ? 'آدرس عمومی پنل را وارد کنید تا سرور بتواند به آن وصل شود.'
        : 'Enter the panel public URL so the server can reach it.';
    } else {
      try {
        const parsed = new URL(panelUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          errors.panelUrl = fa
            ? 'آدرس پنل باید با http:// یا https:// شروع شود.'
            : 'Panel URL must start with http:// or https://.';
        }
      } catch {
        errors.panelUrl = fa
          ? 'آدرس پنل معتبر نیست؛ نمونه: https://panel.example.com'
          : 'Enter a valid URL, for example https://panel.example.com';
      }
    }
    const sshPortOk = Number(enrollForm.sshPort) === 0 || isValidPortNumber(Number(enrollForm.sshPort));
    const portsOk =
      sshPortOk &&
      [enrollForm.dropbearPort, enrollForm.wsPort, enrollForm.stunnelPort, enrollForm.udpgwPort].every(port =>
        isValidPortNumber(Number(port))
      );
    if (!portsOk) {
      errors.ports = fa
        ? 'شماره پورت‌ها باید عدد صحیح بین ۱ تا ۶۵۵۳۵ باشد.'
        : 'Port numbers must be whole numbers between 1 and 65535.';
    }
    return errors;
  };

  const handleGenerateToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (enrollLoading) return;
    setAutoError('');
    const errors = validateAutoForm();
    setAutoErrors(errors);
    if (Object.keys(errors).length > 0) {
      if (errors.ports || (errors.panelUrl && !isLocalhostOrigin(enrollForm.panelUrl))) {
        setShowAutoAdvanced(true);
      }
      const firstId = errors.name
        ? 'enroll-name'
        : errors.location
        ? 'enroll-location'
        : errors.panelUrl
        ? isLocalhostOrigin(enrollForm.panelUrl)
          ? 'enroll-panel-url-localhost'
          : 'enroll-panel-url'
        : '';
      if (firstId) focusField(firstId);
      return;
    }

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
      setCommandCopied(false);
      enrolledHandledRef.current = false;
      notify(fa ? 'دستور یک‌بارمصرف اتصال نود ساخته شد.' : 'Single-use auto-join command generated.');
    } catch (err: any) {
      const message =
        localizeApiError(err?.message, err?.status, lang) ||
        (fa ? 'ساخت دستور اتصال ناموفق بود.' : 'Failed to generate enrollment command.');
      setAutoError(message);
      notify(message, 'error');
    } finally {
      setEnrollLoading(false);
    }
  };

  const validateDirectForm = (): DirectFieldErrors => {
    const errors: DirectFieldErrors = {};
    if (!directForm.name.trim()) {
      errors.name = fa ? 'یک نام برای شناسایی سرور در پنل وارد کنید.' : 'Enter a name to identify this server in the panel.';
    }
    if (!directForm.ip.trim()) {
      errors.ip = fa ? 'آدرس IP یا نام دامنه سرور را وارد کنید.' : 'Enter the server IP address or hostname.';
    }
    if (!directForm.sshUsername.trim()) {
      errors.sshUsername = fa ? 'نام کاربری SSH را وارد کنید (معمولاً root).' : 'Enter the SSH username (usually root).';
    }
    if (!isValidPortNumber(Number(directForm.sshPort))) {
      errors.sshPort = fa ? 'پورت SSH باید بین ۱ تا ۶۵۵۳۵ باشد.' : 'SSH port must be between 1 and 65535.';
    }
    if (!directForm.secret.trim()) {
      errors.secret =
        directForm.authType === 'password'
          ? fa
            ? 'رمز عبور موقت SSH را وارد کنید.'
            : 'Enter the temporary SSH password.'
          : fa
          ? 'کلید خصوصی SSH را وارد کنید.'
          : 'Enter the SSH private key.';
    }
    const portsOk = [
      directForm.targetSshPort,
      directForm.dropbearPort,
      directForm.wsPort,
      directForm.stunnelPort,
      directForm.udpgwPort,
    ].every(port => isValidPortNumber(Number(port)));
    if (!portsOk) {
      errors.ports = fa
        ? 'شماره پورت‌ها باید عدد صحیح بین ۱ تا ۶۵۵۳۵ باشد.'
        : 'Port numbers must be whole numbers between 1 and 65535.';
    }
    return errors;
  };

  const handleDirectDeploy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (directDeploying) return;
    setDirectError('');
    const errors = validateDirectForm();
    setDirectErrors(errors);
    if (Object.keys(errors).length > 0) {
      if (errors.ports) setShowDirectAdvanced(true);
      const firstId = errors.name
        ? 'direct-name'
        : errors.ip
        ? 'direct-ip'
        : errors.sshUsername
        ? 'direct-user'
        : errors.sshPort
        ? 'direct-ssh-port'
        : errors.secret
        ? 'direct-secret'
        : '';
      if (firstId) focusField(firstId);
      return;
    }

    setDirectDeploying(true);
    let deployed = false;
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
      deployed = true;
    } catch (err: any) {
      const message =
        localizeApiError(err?.message, err?.status, lang) ||
        (fa ? 'استقرار مستقیم با SSH ناموفق بود.' : 'Direct SSH deployment failed.');
      setDirectError(message);
      notify(message, 'error');
      setDirectDeploying(false);
      return;
    }

    // The node is deployed at this point; a refresh failure must not be shown as a deploy failure.
    try {
      await onCompleted();
    } catch {
      // Parent refresh can be retried from the server list.
    }
    setDirectDeploying(false);
    onClose();
    if (deployed) {
      notify(
        fa
          ? 'کلید Ed25519 نصب شد و نود با پروتکل‌های انتخاب‌شده به پنل اضافه شد.'
          : 'Ed25519 key installed and node deployed automatically.'
      );
    }
  };

  const handleFinish = async () => {
    if (finishing) return;
    setFinishing(true);
    try {
      await onCompleted();
      onClose();
    } catch (err: any) {
      notify(
        localizeApiError(err?.message, err?.status, lang) ||
          (fa ? 'بروزرسانی اطلاعات ناموفق بود.' : 'Failed to refresh data.'),
        'error'
      );
    } finally {
      setFinishing(false);
    }
  };

  const handleNewCommand = () => {
    enrolledHandledRef.current = false;
    setEnrollResult(null);
    setEnrollPollState(null);
    setCommandCopied(false);
    setAutoError('');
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

  const primaryButtonClass =
    'h-10 sm:h-9 px-5 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors';
  const secondaryButtonClass =
    'h-10 sm:h-9 px-4 sm:min-w-[104px] rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-sm font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-900 inline-flex items-center justify-center whitespace-nowrap transition-colors';

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={fa ? 'اتصال سرور جدید' : 'Connect a new server'}
      subtitle={
        fa
          ? 'روش اتصال را انتخاب کنید؛ روش خودکار پیشنهادی است و نیازی به رمز عبور سرور ندارد.'
          : 'Choose how to connect. Automatic setup is recommended and never asks for your server password.'
      }
      maxWidth="2xl"
      footer={
        tab === 'direct_ssh' ? (
          <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2.5">
            <button type="button" onClick={onClose} disabled={directDeploying} className={secondaryButtonClass}>
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              form="nextshield-direct-ssh-form"
              disabled={directDeploying}
              className={primaryButtonClass}
            >
              {directDeploying ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Zap className="w-4 h-4" />
              )}
              <span>
                {directDeploying ? t('servers.directSshDeploying') : t('servers.directSshSubmit')}
              </span>
            </button>
          </div>
        ) : enrollResult ? (
          <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2.5">
            <button type="button" onClick={handleNewCommand} disabled={finishing} className={secondaryButtonClass}>
              {fa ? 'ساخت دستور جدید' : 'New Command'}
            </button>
            <button
              type="button"
              onClick={() => void handleFinish()}
              disabled={finishing}
              className={primaryButtonClass}
            >
              {finishing ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : enrollPollState?.status === 'enrolled' ? (
                <Check className="w-4 h-4" />
              ) : null}
              <span>
                {enrollPollState?.status === 'enrolled'
                  ? fa
                    ? 'تأیید و بستن'
                    : 'Done'
                  : fa
                  ? 'بروزرسانی و بستن'
                  : 'Refresh & Close'}
              </span>
            </button>
          </div>
        ) : (
          <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2.5">
            <button type="button" onClick={onClose} disabled={enrollLoading} className={secondaryButtonClass}>
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              form="nextshield-autojoin-form"
              disabled={enrollLoading}
              className={primaryButtonClass}
            >
              {enrollLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Zap className="w-4 h-4" />}
              <span>
                {enrollLoading
                  ? fa
                    ? 'در حال ساخت دستور...'
                    : 'Generating command...'
                  : fa
                  ? 'تولید دستور اتصال'
                  : 'Generate Join Command'}
              </span>
            </button>
          </div>
        )
      }
    >
      <div className="space-y-4">
        {/* Two onboarding choices explained in plain language */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5" role="group" aria-label={fa ? 'روش اتصال سرور' : 'Server connection method'}>
          <button
            type="button"
            aria-pressed={tab === 'auto_join'}
            onClick={() => {
              setTab('auto_join');
              setAutoError('');
            }}
            className={`text-start rounded-xl border p-3.5 transition-colors min-w-0 ${
              tab === 'auto_join'
                ? 'border-emerald-500/50 bg-emerald-500/5 ring-1 ring-emerald-500/20'
                : 'border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 hover:bg-zinc-50 dark:hover:bg-zinc-900/70'
            }`}
          >
            <span className="flex items-start justify-between gap-2">
              <span className="flex items-center gap-2 min-w-0">
                <Zap className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                  {fa ? 'اتصال خودکار با یک دستور' : 'Automatic setup with one command'}
                </span>
              </span>
              <span className="shrink-0 rounded-md bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100 px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap">
                {fa ? 'پیشنهادی' : 'Recommended'}
              </span>
            </span>
            <span className="mt-1.5 block text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
              {fa
                ? 'فقط یک دستور را روی سرور اجرا می‌کنید؛ پنل کلید امن را نصب و سرور را به‌صورت خودکار متصل می‌کند. نیازی به رمز عبور سرور نیست.'
                : 'Run one command on your server. The panel installs its secure key and connects the server automatically — no server password needed.'}
            </span>
          </button>

          <button
            type="button"
            aria-pressed={tab === 'direct_ssh'}
            onClick={() => {
              setTab('direct_ssh');
              setDirectError('');
            }}
            className={`text-start rounded-xl border p-3.5 transition-colors min-w-0 ${
              tab === 'direct_ssh'
                ? 'border-emerald-500/50 bg-emerald-500/5 ring-1 ring-emerald-500/20'
                : 'border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 hover:bg-zinc-50 dark:hover:bg-zinc-900/70'
            }`}
          >
            <span className="flex items-start justify-between gap-2">
              <span className="flex items-center gap-2 min-w-0">
                <Terminal className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                  {fa ? 'اتصال مستقیم پنل با SSH' : 'Panel connects via SSH'}
                </span>
              </span>
            </span>
            <span className="mt-1.5 block text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
              {fa
                ? 'آدرس، رمز عبور یا کلید موقت SSH را وارد می‌کنید؛ پنل خودش کلید مدیریت‌شده را نصب و سرور را راه‌اندازی می‌کند.'
                : 'Enter the server address and a temporary SSH password or key. The panel installs its managed key and sets up the server.'}
            </span>
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500 dark:text-zinc-400">
          <span>
            {fa
              ? 'می‌خواهید تنظیمات اتصال را خودتان وارد کنید؟ از روش «افزودن دستی» استفاده کنید.'
              : 'Prefer to enter connection settings yourself? Use the manual setup option.'}
          </span>
          {onOpenManual && (
            <button
              type="button"
              onClick={onOpenManual}
              className="font-semibold text-emerald-700 dark:text-emerald-300 hover:underline underline-offset-4"
            >
              {fa ? 'افزودن دستی' : 'Add manually'}
            </button>
          )}
        </div>

        {tab === 'auto_join' ? (
          !enrollResult ? (
            <form id="nextshield-autojoin-form" noValidate onSubmit={handleGenerateToken} className="space-y-4">
              <StepIndicator
                label={fa ? 'مراحل اتصال خودکار' : 'Automatic setup steps'}
                steps={[fa ? 'مشخصات سرور' : 'Server details', fa ? 'اجرای دستور' : 'Run command']}
                current={1}
              />

              <FormSection
                title={fa ? '۱. مشخصات سرور' : '1. Server details'}
                description={
                  fa
                    ? 'این اطلاعات فقط برای نمایش و دسته‌بندی سرور در پنل است و بعداً قابل ویرایش است.'
                    : 'These details identify and organize the server in the panel. You can edit them later.'
                }
              >
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <Field
                    htmlFor="enroll-name"
                    label={t('servers.name')}
                    error={autoErrors.name}
                    hint={
                      autoErrors.name
                        ? undefined
                        : fa
                        ? 'مثلاً «آلمان ۱ — فرانکفورت»'
                        : 'For example, “Frankfurt Edge 01”'
                    }
                  >
                    <Input
                      id="enroll-name"
                      type="text"
                      dir="auto"
                      value={enrollForm.name}
                      aria-invalid={Boolean(autoErrors.name)}
                      aria-describedby={autoErrors.name ? 'enroll-name-error' : 'enroll-name-hint'}
                      onChange={e => {
                        setEnrollForm(prev => ({ ...prev, name: e.target.value }));
                        clearAutoError('name');
                      }}
                      placeholder={fa ? 'مثلاً آلمان ۱ — فرانکفورت' : 'Frankfurt Edge 01'}
                    />
                  </Field>

                  <Field
                    htmlFor="enroll-group"
                    label={fa ? 'گروه سرورها' : 'Node Pool'}
                    hint={
                      fa
                        ? 'کاربران این گروه به این سرور دسترسی می‌گیرند. اگر مطمئن نیستید، بعداً هم می‌توانید گروه را تعیین کنید.'
                        : 'Users in this group can connect through this server. You can assign it later if unsure.'
                    }
                  >
                    <Select
                      id="enroll-group"
                      wrapperClassName="w-full"
                      className="h-10"
                      value={enrollForm.groupId}
                      onChange={e => setEnrollForm(prev => ({ ...prev, groupId: e.target.value }))}
                    >
                      <option value="">{fa ? 'بدون گروه (تخصیص بعدی)' : 'None (Assign later)'}</option>
                      {groups.map(g => (
                        <option key={g.id} value={g.id}>
                          {g.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </div>

                <Field
                  htmlFor="enroll-location"
                  label={t('servers.location')}
                  error={autoErrors.location}
                  hint={
                    autoErrors.location
                      ? undefined
                      : fa
                      ? 'برای اینکه کاربران بدانند سرور در کدام کشور است.'
                      : 'Shown to users so they know where the server is located.'
                  }
                >
                  <div className="flex flex-col sm:flex-row gap-2">
                    <Input
                      id="enroll-location"
                      type="text"
                      dir="auto"
                      value={enrollForm.location}
                      aria-invalid={Boolean(autoErrors.location)}
                      aria-describedby={autoErrors.location ? 'enroll-location-error' : 'enroll-location-hint'}
                      onChange={e => {
                        setEnrollForm(prev => ({ ...prev, location: e.target.value }));
                        clearAutoError('location');
                      }}
                      placeholder="Germany"
                      className="sm:w-48 shrink-0"
                    />
                    <div className="flex flex-wrap items-center gap-1.5">
                      {REGION_PRESETS.map(region => (
                        <button
                          key={region}
                          type="button"
                          aria-pressed={enrollForm.location === region}
                          onClick={() => {
                            setEnrollForm(prev => ({ ...prev, location: region }));
                            clearAutoError('location');
                          }}
                          className={`h-9 px-2.5 rounded-md border text-xs transition-colors ${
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
                </Field>
              </FormSection>

              {/* Surface Panel Public URL automatically ONLY when accessed via localhost */}
              {localhostCallback && (
                <div className="rounded-xl border border-amber-500/35 bg-amber-500/5 p-3.5 space-y-2.5">
                  <div className="flex items-start gap-2 text-xs text-amber-800 dark:text-amber-300 leading-relaxed">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>
                      {fa
                        ? 'پنل را روی آدرس محلی (localhost) باز کرده‌اید؛ سرور جدید نمی‌تواند به این آدرس وصل شود. آدرس عمومی پنل (IP یا دامنه) را وارد کنید:'
                        : 'You opened the panel on localhost, which a remote server cannot reach. Enter the public IP or domain of this panel:'}
                    </span>
                  </div>
                  <Field
                    htmlFor="enroll-panel-url-localhost"
                    label={fa ? 'آدرس عمومی پنل' : 'Panel public URL'}
                    error={autoErrors.panelUrl}
                    hint={
                      autoErrors.panelUrl
                        ? undefined
                        : fa
                        ? 'برای شروع کار با IP کافی است؛ نمونه: http://203.0.113.10:3000'
                        : 'An IP address works too, for example http://203.0.113.10:3000'
                    }
                  >
                    <Input
                      id="enroll-panel-url-localhost"
                      type="url"
                      dir="ltr"
                      value={enrollForm.panelUrl}
                      aria-invalid={Boolean(autoErrors.panelUrl)}
                      aria-describedby={
                        autoErrors.panelUrl
                          ? 'enroll-panel-url-localhost-error'
                          : 'enroll-panel-url-localhost-hint'
                      }
                      onChange={e => {
                        setEnrollForm(prev => ({ ...prev, panelUrl: e.target.value }));
                        clearAutoError('panelUrl');
                      }}
                      placeholder="https://panel.example.com"
                      className="font-mono text-xs"
                    />
                  </Field>
                </div>
              )}

              {/* Collapsible Advanced: Protocols, Ports & Callback URL */}
              <div className="rounded-xl border border-zinc-200 dark:border-zinc-800">
                <button
                  type="button"
                  aria-expanded={showAutoAdvanced}
                  onClick={() => {
                    const next = !showAutoAdvanced;
                    setShowAutoAdvanced(next);
                    if (next) scrollIntoViewSmooth(autoAdvRef);
                  }}
                  className="w-full flex items-center justify-between gap-2 px-3.5 py-3 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-900/60 rounded-xl transition-colors text-start"
                >
                  <span className="inline-flex items-center gap-2 min-w-0">
                    <SlidersHorizontal className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                    <span className="min-w-0">
                      <span className="block font-semibold text-zinc-800 dark:text-zinc-200">
                        {fa ? 'تنظیمات پیشرفته (اختیاری)' : 'Advanced settings (optional)'}
                      </span>
                      <span className="block text-[11px] font-normal text-zinc-500 dark:text-zinc-400 mt-0.5">
                        {fa
                          ? `پروتکل‌ها و پورت‌ها · ${autoEnabledCount} از ۵ فعال`
                          : `Protocols and ports · ${autoEnabledCount} of 5 enabled`}
                      </span>
                    </span>
                  </span>
                  <ChevronDown
                    className={`w-4 h-4 text-zinc-400 shrink-0 transition-transform ${showAutoAdvanced ? 'rotate-180' : ''}`}
                  />
                </button>

                {showAutoAdvanced && (
                  <div
                    ref={autoAdvRef}
                    className="px-3.5 pb-3.5 pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-3"
                  >
                    <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
                      {fa
                        ? 'بهتر است همین مقادیر پیش‌فرض بماند. اگر پورت ۴۴۳ یا ۸۰ روی سرور اشغال باشد، نصب‌کننده هوشمندانه پورت دیگری انتخاب می‌کند.'
                        : 'Leaving these at their defaults is best. If ports 443 or 80 are busy on the server, setup automatically picks a free port.'}
                    </p>
                    <ProtocolPortGrid
                      state={enrollForm}
                      setState={action => {
                        setEnrollForm(action);
                        clearAutoError('ports');
                      }}
                      sshKey="sshPort"
                      idPrefix="enroll"
                      lang={lang}
                      error={autoErrors.ports}
                    />

                    {!localhostCallback && (
                      <Field
                        htmlFor="enroll-panel-url"
                        label={fa ? 'آدرس عمومی پنل' : 'Panel callback URL'}
                        error={autoErrors.panelUrl}
                        hint={
                          autoErrors.panelUrl
                            ? undefined
                            : fa
                            ? 'به‌صورت خودکار از آدرس فعلی پنل تشخیص داده شده است. اگر پنل پشت پروکسی یا دامنهٔ دیگری است، آن را اینجا وارد کنید.'
                            : 'Detected automatically from your current panel address. Change it if the panel is behind another domain or proxy.'
                        }
                      >
                        <Input
                          id="enroll-panel-url"
                          type="url"
                          dir="ltr"
                          value={enrollForm.panelUrl}
                          aria-invalid={Boolean(autoErrors.panelUrl)}
                          aria-describedby={autoErrors.panelUrl ? 'enroll-panel-url-error' : 'enroll-panel-url-hint'}
                          onChange={e => {
                            setEnrollForm(prev => ({ ...prev, panelUrl: e.target.value }));
                            clearAutoError('panelUrl');
                          }}
                          placeholder="https://panel.example.com"
                          className="font-mono text-xs"
                        />
                      </Field>
                    )}
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/70 p-3.5 text-xs text-zinc-600 dark:text-zinc-400 flex items-start gap-2.5 leading-relaxed">
                <ShieldCheck className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                <span>
                  {fa
                    ? 'در این روش نیازی به رمز عبور روت یا کپی دستی کلید نیست. پورت فعلی SSH سرور حفظ می‌شود و اگر پورت‌هایی مثل ۴۴۳ یا ۸۰ اشغال باشند، به‌صورت خودکار جابه‌جا می‌شوند.'
                    : 'No root password or manual key copy is needed. The server keeps its current SSH port, and busy ports (such as 443 or 80) are moved automatically without disrupting existing services.'}
                </span>
              </div>

              {autoError && (
                <div role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/5 p-3 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2 leading-relaxed">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{autoError}</span>
                </div>
              )}
            </form>
          ) : (
            <div className="space-y-4">
              <StepIndicator
                label={fa ? 'مراحل اتصال خودکار' : 'Automatic setup steps'}
                steps={[fa ? 'مشخصات سرور' : 'Server details', fa ? 'اجرای دستور' : 'Run command']}
                current={2}
              />

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-medium">
                  <Clock className="w-3.5 h-3.5" />
                  {fa ? 'این دستور فقط یک بار و تا ۱۵ دقیقه معتبر است.' : 'Single-use token valid for 15 minutes.'}
                </span>
                <span
                  dir="ltr"
                  title={fa ? 'اثرانگشت کلید مدیریت‌شدهٔ پنل' : 'Control-plane managed key fingerprint'}
                  className="font-mono text-[11px] truncate max-w-[260px]"
                >
                  {enrollResult.controlKeyFingerprint}
                </span>
              </div>

              {enrollPollState?.status === 'enrolled' ? (
                <div role="status" className="p-4 rounded-xl border border-emerald-500/40 bg-emerald-500/10 space-y-2.5">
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
                  <p className="text-xs text-zinc-600 dark:text-zinc-300 leading-relaxed">
                    {fa
                      ? 'سرور به پنل اضافه شد. در مرحله بعد آن را به گروه سرورها اضافه کنید و حساب کاربری بسازید تا کاربران بتوانند وصل شوند.'
                      : 'The server is connected. Next, add it to a server group and create user accounts so people can connect.'}
                  </p>
                </div>
              ) : enrollPollState?.status === 'expired' ? (
                <div role="alert" className="p-3.5 rounded-xl border border-rose-500/30 bg-rose-500/5 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2 leading-relaxed">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold">{fa ? 'اعتبار دستور تمام شده است' : 'This command has expired'}</p>
                    <p className="mt-0.5">
                      {fa
                        ? 'این دستور دیگر کار نمی‌کند. دکمهٔ «ساخت دستور جدید» را بزنید تا یک دستور تازه ساخته شود.'
                        : 'It can no longer be used. Choose “New Command” to create a fresh one.'}
                    </p>
                  </div>
                </div>
              ) : (
                <div role="status" className="p-3.5 rounded-xl border border-emerald-500/25 bg-emerald-500/5 text-xs text-emerald-700 dark:text-emerald-300 flex items-start gap-2 leading-relaxed">
                  <Radio className="w-4 h-4 shrink-0 mt-0.5 animate-pulse" />
                  <div>
                    <p className="font-semibold">
                      {fa ? 'در انتظار اجرای دستور روی سرور' : 'Waiting for the command to run on the server'}
                    </p>
                    <p className="mt-0.5">
                      {fa
                        ? 'پس از اجرای دستور، این پنجره هر ۳ ثانیه بررسی می‌کند و به‌صورت خودکار موفقیت را نشان می‌دهد.'
                        : 'Once you run the command, this window checks every 3 seconds and shows success automatically.'}
                    </p>
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  {fa ? '۲. دستور را روی سرور اوبونتو اجرا کنید' : '2. Run this command on your Ubuntu server'}
                </h3>
                <p className="text-sm text-zinc-600 dark:text-zinc-400 leading-relaxed">
                  {fa
                    ? 'به ترمینال سرور اوبونتو (۲۰.۰۴ تا ۲۶.۰۴ LTS) با دسترسی root وصل شوید و این یک دستور را اجرا کنید:'
                    : 'Connect to your Ubuntu 20.04–26.04 LTS server as root and run this single command:'}
                </p>
              </div>

              <div className="flex items-start gap-2 p-3.5 rounded-xl bg-zinc-950 border border-zinc-800" dir="ltr">
                <code className="text-xs font-mono text-emerald-400 flex-1 min-w-0 [overflow-wrap:anywhere] leading-relaxed select-all">
                  {enrollResult.command}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopyCommand(enrollResult.command)}
                  aria-label={t('common.copy')}
                  title={commandCopied ? t('common.copied') : t('common.copy')}
                  className="h-9 px-2.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 inline-flex items-center justify-center gap-1.5 shrink-0 transition-colors text-xs font-medium"
                >
                  {commandCopied ? (
                    <Check className="w-4 h-4 text-emerald-400" />
                  ) : (
                    <Copy className="w-4 h-4" />
                  )}
                  <span className="hidden sm:inline">
                    {commandCopied ? t('common.copied') : fa ? 'کپی دستور' : 'Copy'}
                  </span>
                </button>
              </div>
            </div>
          )
        ) : (
          /* Tab 2: Direct SSH Auto-Deploy */
          <form id="nextshield-direct-ssh-form" noValidate onSubmit={handleDirectDeploy} className="space-y-4">
            <StepIndicator
              label={fa ? 'مراحل اتصال مستقیم' : 'Direct SSH setup steps'}
              steps={[fa ? 'مشخصات سرور' : 'Server details', fa ? 'اتصال SSH' : 'SSH access', fa ? 'استقرار' : 'Deploy']}
              current={1}
            />

            <FormSection
              title={fa ? '۱. مشخصات سرور' : '1. Server details'}
              description={
                fa
                  ? 'نام نمایشی، آدرس سرور، موقعیت و گروهی که این سرور به کاربرانش سرویس می‌دهد.'
                  : 'The display name, server address, location and the group whose users will connect through it.'
              }
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <Field
                  htmlFor="direct-name"
                  label={t('servers.name')}
                  error={directErrors.name}
                  hint={directErrors.name ? undefined : fa ? 'فقط برای نمایش در پنل' : 'Shown in the panel'}
                >
                  <Input
                    id="direct-name"
                    type="text"
                    dir="auto"
                    value={directForm.name}
                    aria-invalid={Boolean(directErrors.name)}
                    aria-describedby={directErrors.name ? 'direct-name-error' : 'direct-name-hint'}
                    onChange={e => {
                      setDirectForm(prev => ({ ...prev, name: e.target.value }));
                      clearDirectError('name');
                    }}
                    placeholder={fa ? 'مثلاً هلند ۱ — آمستردام' : 'Amsterdam Edge 01'}
                  />
                </Field>
                <Field
                  htmlFor="direct-ip"
                  label={t('servers.ip')}
                  error={directErrors.ip}
                  hint={
                    directErrors.ip
                      ? undefined
                      : fa
                      ? 'IP عمومی سرور (یا دامنه). آدرس‌های localhost و 127.0.0.1 مجاز نیستند.'
                      : 'Public IP address (or hostname). localhost and 127.0.0.1 are not allowed.'
                  }
                >
                  <Input
                    id="direct-ip"
                    type="text"
                    dir="ltr"
                    value={directForm.ip}
                    aria-invalid={Boolean(directErrors.ip)}
                    aria-describedby={directErrors.ip ? 'direct-ip-error' : 'direct-ip-hint'}
                    onChange={e => {
                      setDirectForm(prev => ({ ...prev, ip: e.target.value }));
                      clearDirectError('ip');
                    }}
                    placeholder="203.0.113.20"
                    className="font-mono"
                  />
                </Field>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <Field htmlFor="direct-location" label={t('servers.location')}>
                  <Input
                    id="direct-location"
                    type="text"
                    dir="auto"
                    value={directForm.location}
                    onChange={e => setDirectForm(prev => ({ ...prev, location: e.target.value }))}
                  />
                </Field>
                <Field
                  htmlFor="direct-group"
                  label={fa ? 'گروه سرورها' : 'Node Pool'}
                  hint={
                    fa
                      ? 'اگر الان انتخاب نکنید، بعداً از صفحهٔ گروه‌ها هم می‌توانید سرور را اضافه کنید.'
                      : 'If you skip this now, you can still add the server to a group later.'
                  }
                >
                  <Select
                    id="direct-group"
                    wrapperClassName="w-full"
                    className="h-10"
                    value={directForm.groupId}
                    onChange={e => setDirectForm(prev => ({ ...prev, groupId: e.target.value }))}
                  >
                    <option value="">{fa ? 'بدون گروه' : 'None'}</option>
                    {groups.map(g => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
            </FormSection>

            <FormSection
              title={fa ? '۲. اتصال موقت SSH' : '2. Temporary SSH access'}
              description={
                fa
                  ? 'پنل فقط یک بار با این اطلاعات به سرور وصل می‌شود تا کلید مدیریت‌شده را نصب کند. رمز عبور یا کلید خصوصی شما ذخیره نمی‌شود.'
                  : 'The panel connects once with these details to install its managed key. Your temporary password or private key is not stored.'
              }
            >
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                <Field
                  htmlFor="direct-user"
                  label={t('servers.sshUser')}
                  error={directErrors.sshUsername}
                  hint={directErrors.sshUsername ? undefined : fa ? 'معمولاً root' : 'Usually root'}
                >
                  <Input
                    id="direct-user"
                    type="text"
                    dir="ltr"
                    value={directForm.sshUsername}
                    aria-invalid={Boolean(directErrors.sshUsername)}
                    aria-describedby={directErrors.sshUsername ? 'direct-user-error' : 'direct-user-hint'}
                    onChange={e => {
                      setDirectForm(prev => ({ ...prev, sshUsername: e.target.value }));
                      clearDirectError('sshUsername');
                    }}
                    className="font-mono"
                  />
                </Field>
                <Field
                  htmlFor="direct-ssh-port"
                  label={fa ? 'پورت فعلی SSH' : 'Current SSH Port'}
                  error={directErrors.sshPort}
                  hint={
                    directErrors.sshPort ? undefined : fa ? 'پورت دسترسی فعلی سرور (پیش‌فرض ۲۲)' : 'Current server access port (default 22)'
                  }
                >
                  <Input
                    id="direct-ssh-port"
                    type="number"
                    min={1}
                    max={65535}
                    dir="ltr"
                    value={directForm.sshPort}
                    aria-invalid={Boolean(directErrors.sshPort)}
                    aria-describedby={directErrors.sshPort ? 'direct-ssh-port-error' : 'direct-ssh-port-hint'}
                    onChange={e => {
                      const nextPort = Number(e.target.value);
                      setDirectForm(prev => ({
                        ...prev,
                        sshPort: nextPort,
                        targetSshPort: prev.targetSshPort === prev.sshPort ? nextPort : prev.targetSshPort,
                      }));
                      clearDirectError('sshPort');
                    }}
                    className="font-mono tabular-nums"
                  />
                </Field>
                <Field
                  htmlFor="direct-auth"
                  label={t('servers.authType')}
                  hint={
                    directForm.authType === 'password'
                      ? fa
                        ? 'رمز عبور فعلی SSH؛ فقط برای همین اتصال استفاده می‌شود.'
                        : 'Current SSH password, used only for this connection.'
                      : fa
                      ? 'کلید خصوصی SSH؛ فقط برای همین اتصال استفاده می‌شود.'
                      : 'Private SSH key, used only for this connection.'
                  }
                >
                  <Select
                    id="direct-auth"
                    wrapperClassName="w-full"
                    className="h-10"
                    value={directForm.authType}
                    onChange={e => {
                      setDirectForm(prev => ({
                        ...prev,
                        authType: e.target.value as 'password' | 'key',
                        secret: '',
                      }));
                      clearDirectError('secret');
                    }}
                  >
                    <option value="password">{t('servers.authPass')}</option>
                    <option value="key">{t('servers.authKey')}</option>
                  </Select>
                </Field>
              </div>

              <Field
                htmlFor="direct-secret"
                label={
                  directForm.authType === 'password'
                    ? fa
                      ? 'رمز عبور موقت SSH'
                      : 'Temporary SSH password'
                    : t('servers.sshPrivateKey')
                }
                error={directErrors.secret}
                hint={
                  directErrors.secret
                    ? undefined
                    : fa
                    ? 'این مقدار رمزنگاری یا ذخیره نمی‌شود و بعد از استقرار دور انداخته می‌شود.'
                    : 'This value is never stored and is discarded after deployment.'
                }
              >
                {directForm.authType === 'key' ? (
                  <Textarea
                    id="direct-secret"
                    rows={3}
                    dir="ltr"
                    value={directForm.secret}
                    aria-invalid={Boolean(directErrors.secret)}
                    aria-describedby={directErrors.secret ? 'direct-secret-error' : 'direct-secret-hint'}
                    onChange={e => {
                      setDirectForm(prev => ({ ...prev, secret: e.target.value }));
                      clearDirectError('secret');
                    }}
                    placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                    className="font-mono text-xs"
                  />
                ) : (
                  <Input
                    id="direct-secret"
                    type="password"
                    dir="ltr"
                    autoComplete="off"
                    value={directForm.secret}
                    aria-invalid={Boolean(directErrors.secret)}
                    aria-describedby={directErrors.secret ? 'direct-secret-error' : 'direct-secret-hint'}
                    onChange={e => {
                      setDirectForm(prev => ({ ...prev, secret: e.target.value }));
                      clearDirectError('secret');
                    }}
                    className="font-mono"
                  />
                )}
              </Field>
            </FormSection>

            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800">
              <button
                type="button"
                aria-expanded={showDirectAdvanced}
                onClick={() => {
                  const next = !showDirectAdvanced;
                  setShowDirectAdvanced(next);
                  if (next) scrollIntoViewSmooth(directAdvRef);
                }}
                className="w-full flex items-center justify-between gap-2 px-3.5 py-3 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-900/60 rounded-xl transition-colors text-start"
              >
                <span className="inline-flex items-center gap-2 min-w-0">
                  <SlidersHorizontal className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                  <span className="min-w-0">
                    <span className="block font-semibold text-zinc-800 dark:text-zinc-200">
                      {fa ? 'تنظیمات پیشرفته (اختیاری)' : 'Advanced settings (optional)'}
                    </span>
                    <span className="block text-[11px] font-normal text-zinc-500 dark:text-zinc-400 mt-0.5">
                      {fa
                        ? `پروتکل‌ها و پورت‌ها · ${directEnabledCount} از ۵ فعال`
                        : `Protocols and ports · ${directEnabledCount} of 5 enabled`}
                    </span>
                  </span>
                </span>
                <ChevronDown
                  className={`w-4 h-4 text-zinc-400 shrink-0 transition-transform ${showDirectAdvanced ? 'rotate-180' : ''}`}
                />
              </button>
              {showDirectAdvanced && (
                <div ref={directAdvRef} className="px-3.5 pb-3.5 pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-3">
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
                    {fa
                      ? '«پورت فعلی SSH» برای اتصال اولیه استفاده می‌شود و «OpenSSH مقصد» پورتی است که سرور بعد از راه‌اندازی روی آن گوش می‌دهد. مقادیر پیش‌فرض معمولاً مناسب هستند.'
                      : '“Current SSH Port” is used for the first connection, while “Target OpenSSH” is the port the server listens on after setup. Defaults usually work well.'}
                  </p>
                  <ProtocolPortGrid
                    state={directForm}
                    setState={action => {
                      setDirectForm(action);
                      clearDirectError('ports');
                    }}
                    sshKey="targetSshPort"
                    idPrefix="direct"
                    lang={lang}
                    error={directErrors.ports}
                  />
                </div>
              )}
            </div>

            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/70 p-3.5 text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed flex items-start gap-2.5">
              <KeyRound className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
              <span>
                {fa
                  ? 'پنل یک بار از طریق SSH متصل می‌شود، کلید Ed25519 خود را نصب می‌کند، پروتکل‌های انتخاب‌شده را راه‌اندازی می‌کند و بدون ذخیرهٔ رمز عبور، سرور را به حالت تحت مدیریت پنل درمی‌آورد.'
                  : 'The panel connects once over SSH, installs its managed Ed25519 key, deploys the selected protocols, pins the host key, and discards your temporary password.'}
              </span>
            </div>

            {directError && (
              <div role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/5 p-3 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2 leading-relaxed">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{directError}</span>
              </div>
            )}
          </form>
        )}
      </div>
    </Modal>
  );
}
