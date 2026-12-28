import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  KeyRound,
  Loader2,
  PlugZap,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import { useLanguage } from '../../contexts/LanguageContext';
import { useToast } from '../../contexts/ToastContext';
import { apiRequest } from '../../lib/api';
import { copyToClipboard } from '../../lib/clipboard';
import { localizeApiError } from '../../lib/errors';
import { ConnectionTestResult, ControlPlaneKeyInfo, Server } from '../../types';
import { Modal } from '../ui/Modal';
import { Select } from '../ui/Select';
import { Field, FormSection, Input, Textarea } from '../ui/FormField';
import { ProtocolPortGrid } from './ProtocolPortGrid';

export type ManualNodeFormPayload = {
  name: string;
  ip: string;
  location: string;
  mode: 'local' | 'remote';
  authType: 'local' | 'managed_key' | 'key' | 'password';
  sshUsername: string;
  secret: string;
  hostFingerprint: string;
  sshPort: number;
  dropbearPort: number;
  wsPort: number;
  stunnelPort: number;
  udpgwPort: number;
  enableDropbear: boolean;
  enableWs: boolean;
  enableStunnel: boolean;
  enableUdpGw: boolean;
  customConfig: string;
};

interface NodeFormModalProps {
  isOpen: boolean;
  editingServer: Server | null;
  controlKey: ControlPlaneKeyInfo | null;
  onClose: () => void;
  onSave: (payload: ManualNodeFormPayload, editingId?: number) => Promise<void>;
}

type NodeFormErrors = Partial<
  Record<'name' | 'ip' | 'sshUsername' | 'secret' | 'ports', string>
>;

const EMPTY_FORM: ManualNodeFormPayload = {
  name: '',
  ip: '',
  location: 'Germany',
  mode: 'remote',
  authType: 'managed_key',
  sshUsername: 'root',
  secret: '',
  hostFingerprint: '',
  sshPort: 22,
  dropbearPort: 443,
  wsPort: 80,
  stunnelPort: 444,
  udpgwPort: 7300,
  enableDropbear: false,
  enableWs: true,
  enableStunnel: true,
  enableUdpGw: true,
  customConfig: '',
};

function isValidPortNumber(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= 65535;
}

export function NodeFormModal({
  isOpen,
  editingServer,
  controlKey,
  onClose,
  onSave,
}: NodeFormModalProps) {
  const { t, lang } = useLanguage();
  const { notify } = useToast();
  const fa = lang === 'fa';

  const [saving, setSaving] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);
  const [testError, setTestError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [errors, setErrors] = useState<NodeFormErrors>({});
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [keyCopied, setKeyCopied] = useState(false);
  const advancedRef = useRef<HTMLDivElement>(null);
  const keyCopyTimerRef = useRef<number | undefined>(undefined);

  const [formData, setFormData] = useState<ManualNodeFormPayload>(EMPTY_FORM);

  useEffect(() => () => window.clearTimeout(keyCopyTimerRef.current), []);

  useEffect(() => {
    if (!isOpen) return;
    setTestResult(null);
    setTestError('');
    setSaveError('');
    setErrors({});
    setShowAdvanced(false);
    setKeyCopied(false);
    if (editingServer) {
      setFormData({
        name: editingServer.name,
        ip: editingServer.ip,
        location: editingServer.location,
        mode: editingServer.mode,
        authType: editingServer.authType || (editingServer.mode === 'local' ? 'local' : 'managed_key'),
        sshUsername: editingServer.sshUsername || 'root',
        secret: '',
        hostFingerprint: editingServer.hostFingerprint || '',
        sshPort: editingServer.sshPort,
        dropbearPort: editingServer.dropbearPort,
        wsPort: editingServer.wsPort,
        stunnelPort: editingServer.stunnelPort,
        udpgwPort: editingServer.udpgwPort,
        enableDropbear: editingServer.enableDropbear,
        enableWs: editingServer.enableWs,
        enableStunnel: editingServer.enableStunnel,
        enableUdpGw: editingServer.enableUdpGw,
        customConfig: editingServer.customConfig || '',
      });
    } else {
      setFormData(EMPTY_FORM);
    }
  }, [isOpen, editingServer]);

  const needsSecretInput =
    formData.mode === 'remote' && (formData.authType === 'key' || formData.authType === 'password');
  const canKeepExistingSecret = Boolean(
    editingServer &&
      editingServer.hasSecret &&
      editingServer.authType === formData.authType &&
      (editingServer.authType === 'key' || editingServer.authType === 'password')
  );
  const secretRequired = needsSecretInput && !canKeepExistingSecret;

  const enabledCount =
    1 +
    (formData.enableDropbear ? 1 : 0) +
    (formData.enableWs ? 1 : 0) +
    (formData.enableStunnel ? 1 : 0) +
    (formData.enableUdpGw ? 1 : 0);

  const clearError = (key: keyof NodeFormErrors) => {
    setErrors(prev => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const focusField = (id: string) => {
    window.setTimeout(() => document.getElementById(id)?.focus(), 0);
  };

  const validate = (): NodeFormErrors => {
    const next: NodeFormErrors = {};
    if (!formData.name.trim()) {
      next.name = fa ? 'یک نام برای شناسایی سرور در پنل وارد کنید.' : 'Enter a name to identify this server in the panel.';
    }
    if (!formData.ip.trim()) {
      next.ip = fa
        ? 'آدرس IP یا نام دامنه سرور را وارد کنید.'
        : 'Enter the server IP address or hostname.';
    }
    if (formData.mode === 'remote' && !formData.sshUsername.trim()) {
      next.sshUsername = fa ? 'نام کاربری SSH را وارد کنید (معمولاً root).' : 'Enter the SSH username (usually root).';
    }
    if (secretRequired && !formData.secret.trim()) {
      next.secret = fa
        ? 'رمز عبور یا کلید خصوصی SSH برای این روش احراز هویت الزامی است.'
        : 'SSH password or private key is required for this authentication mode.';
    }
    const ports = [
      formData.sshPort,
      formData.dropbearPort,
      formData.wsPort,
      formData.stunnelPort,
      formData.udpgwPort,
    ];
    if (!ports.every(port => isValidPortNumber(Number(port)))) {
      next.ports = fa
        ? 'شماره پورت‌ها باید عدد صحیح بین ۱ تا ۶۵۵۳۵ باشد.'
        : 'Port numbers must be whole numbers between 1 and 65535.';
    }
    return next;
  };

  const handleCopyKey = async (text: string) => {
    const ok = await copyToClipboard(text);
    if (ok) {
      setKeyCopied(true);
      window.clearTimeout(keyCopyTimerRef.current);
      keyCopyTimerRef.current = window.setTimeout(() => setKeyCopied(false), 1800);
    }
    notify(ok ? t('common.copied') : t('common.copyFailed'), ok ? 'success' : 'error');
  };

  const handlePreFlightTest = async () => {
    if (testingConn) return;
    setTestError('');
    const validationErrors = validate();
    // Testing a connection does not require the display name yet.
    delete validationErrors.name;
    // For a connection test, the secret is mandatory even if we can keep an existing one
    // when the backend can test with the stored secret via serverId.
    const canTestWithStoredSecret = Boolean(editingServer?.id && canKeepExistingSecret && !formData.secret.trim());
    if (needsSecretInput && !formData.secret.trim() && !canTestWithStoredSecret) {
      validationErrors.secret = fa
        ? 'برای تست اتصال، رمز عبور یا کلید خصوصی SSH را وارد کنید.'
        : 'Enter the SSH password or private key before testing.';
    }
    setErrors(validationErrors);
    const firstId = validationErrors.name
      ? 'manual-name'
      : validationErrors.ip
      ? 'manual-ip'
      : validationErrors.sshUsername
      ? 'manual-user'
      : validationErrors.secret
      ? 'manual-secret'
      : '';
    if (Object.keys(validationErrors).length > 0) {
      if (validationErrors.ports) setShowAdvanced(true);
      if (firstId) focusField(firstId);
      return;
    }

    setTestingConn(true);
    setTestResult(null);
    try {
      const res = await apiRequest<ConnectionTestResult>('/api/servers/test-connection', {
        method: 'POST',
        body: {
          serverId: editingServer?.id,
          ip: formData.ip.trim(),
          sshPort: formData.sshPort,
          sshUsername: formData.sshUsername,
          authType: formData.mode === 'local' ? 'local' : formData.authType,
          secret: formData.secret,
          expectedFingerprint: formData.hostFingerprint,
        },
      });
      setTestResult(res);
      if (res.ok && res.hostFingerprint && res.hostFingerprint !== 'LOCAL-UNIX-DIRECT') {
        setFormData(prev => ({ ...prev, hostFingerprint: res.hostFingerprint }));
      }
    } catch (err: any) {
      const message =
        localizeApiError(err?.message, err?.status, lang) ||
        (fa ? 'تست اتصال ناموفق بود.' : 'Connection test failed.');
      setTestError(message);
      notify(message, 'error');
    } finally {
      setTestingConn(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaveError('');
    const validationErrors = validate();
    setErrors(validationErrors);
    if (Object.keys(validationErrors).length > 0) {
      if (validationErrors.ports) setShowAdvanced(true);
      const firstId = validationErrors.name
        ? 'manual-name'
        : validationErrors.ip
        ? 'manual-ip'
        : validationErrors.sshUsername
        ? 'manual-user'
        : validationErrors.secret
        ? 'manual-secret'
        : '';
      if (firstId) focusField(firstId);
      return;
    }

    setSaving(true);
    try {
      await onSave(formData, editingServer?.id);
      onClose();
    } catch (err: any) {
      const message =
        localizeApiError(err?.message, err?.status, lang) ||
        (fa ? 'ذخیرهٔ سرور ناموفق بود.' : 'Save failed.');
      setSaveError(message);
      notify(message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const modeHint =
    formData.mode === 'local'
      ? fa
        ? 'پنل دستورات را مستقیم روی همین سرور اجرا می‌کند و به رمز SSH نیازی نیست.'
        : 'The panel runs commands directly on this host; no SSH password is needed.'
      : fa
      ? 'پنل از طریق SSH به سرور وصل می‌شود؛ برای نصب کلید مدیریت‌شده و مدیریت کاربران.'
      : 'The panel connects over SSH to manage users and deploy keys.';

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => {
        if (!saving) onClose();
      }}
      title={editingServer ? t('servers.edit') : t('servers.add')}
      subtitle={
        fa
          ? 'برای سرورهایی که می‌خواهید اطلاعات اتصال آن‌ها را خودتان وارد کنید.'
          : 'For servers where you want to enter the connection settings yourself.'
      }
      maxWidth="2xl"
      footer={
        <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="h-10 sm:h-9 px-4 sm:min-w-[104px] rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-sm font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-900 disabled:opacity-50 inline-flex items-center justify-center whitespace-nowrap transition-colors"
          >
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            form="nextshield-node-form"
            disabled={saving}
            className="h-10 sm:h-9 px-5 sm:min-w-[132px] rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
            <span>{saving ? (fa ? 'در حال ذخیره...' : 'Saving...') : t('common.save')}</span>
          </button>
        </div>
      }
    >
      <form id="nextshield-node-form" noValidate onSubmit={handleSubmit} className="space-y-5">
        <FormSection
          title={fa ? '۱. مشخصات اصلی' : '1. Basic details'}
          description={
            fa
              ? 'نام و آدرس سرور برای نمایش در پنل و اتصال کاربران استفاده می‌شود.'
              : 'The name and address shown in the panel and used by clients to connect.'
          }
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <Field
              htmlFor="manual-name"
              label={t('servers.name')}
              error={errors.name}
              hint={errors.name ? undefined : fa ? 'فقط برای نمایش در پنل' : 'Shown in the panel'}
            >
              <Input
                id="manual-name"
                type="text"
                dir="auto"
                value={formData.name}
                aria-invalid={Boolean(errors.name)}
                aria-describedby={errors.name ? 'manual-name-error' : 'manual-name-hint'}
                onChange={e => {
                  setFormData(prev => ({ ...prev, name: e.target.value }));
                  clearError('name');
                }}
                placeholder={fa ? 'مثلاً آلمان ۱ — فرانکفورت' : 'Frankfurt Edge 01'}
              />
            </Field>
            <Field
              htmlFor="manual-ip"
              label={t('servers.ip')}
              error={errors.ip}
              hint={
                errors.ip
                  ? undefined
                  : fa
                  ? 'IP عمومی سرور (یا دامنه). آدرس‌های localhost و 127.0.0.1 برای سرور ریموت مجاز نیستند.'
                  : 'Public IP (or hostname). localhost and 127.0.0.1 are not allowed for remote nodes.'
              }
            >
              <Input
                id="manual-ip"
                type="text"
                dir="ltr"
                value={formData.ip}
                aria-invalid={Boolean(errors.ip)}
                aria-describedby={errors.ip ? 'manual-ip-error' : 'manual-ip-hint'}
                onChange={e => {
                  setFormData(prev => ({ ...prev, ip: e.target.value }));
                  clearError('ip');
                }}
                placeholder="203.0.113.10"
                className="font-mono"
              />
            </Field>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <Field
              htmlFor="manual-location"
              label={t('servers.location')}
              hint={fa ? 'برای نمایش به کاربران' : 'Shown to users'}
            >
              <Input
                id="manual-location"
                type="text"
                dir="auto"
                value={formData.location}
                onChange={e => setFormData(prev => ({ ...prev, location: e.target.value }))}
                placeholder="Germany · EU"
              />
            </Field>
            <Field
              htmlFor="manual-mode"
              label={t('servers.mode')}
              hint={modeHint}
            >
              <Select
                id="manual-mode"
                wrapperClassName="w-full"
                className="h-10"
                value={formData.mode}
                onChange={e => {
                  const nextMode = e.target.value as 'local' | 'remote';
                  setFormData(prev => ({
                    ...prev,
                    mode: nextMode,
                    authType: nextMode === 'local' ? 'local' : 'managed_key',
                    secret: '',
                  }));
                  setTestResult(null);
                  setTestError('');
                  clearError('secret');
                  clearError('sshUsername');
                }}
              >
                <option value="local">{t('servers.modeLocal')}</option>
                <option value="remote">{t('servers.modeRemote')}</option>
              </Select>
            </Field>
          </div>
        </FormSection>

        {formData.mode === 'remote' ? (
          <FormSection
            title={fa ? '۲. اتصال SSH' : '2. SSH access'}
            description={
              fa
                ? 'روش احراز هویت را انتخاب کنید. قبل از ذخیره می‌توانید اتصال و اثرانگشت سرور را آزمایش کنید.'
                : 'Choose how the panel authenticates. You can test the connection and host fingerprint before saving.'
            }
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <Field
                htmlFor="manual-auth"
                label={t('servers.authType')}
                hint={
                  formData.authType === 'managed_key'
                    ? fa
                      ? 'کلید عمومی پنل را یک‌بار روی سرور قرار دهید. امن‌ترین روش برای مدیریت روزمره است.'
                      : 'Place the panel public key on the server once. Recommended for day-to-day management.'
                    : formData.authType === 'key'
                    ? fa
                      ? 'کلید خصوصی SSH خودتان؛ برای اتصال‌های بعدی ذخیره و رمزنگاری می‌شود.'
                      : 'Use your own private SSH key; it is stored encrypted for future connections.'
                    : fa
                    ? 'رمز عبور SSH؛ برای اتصال‌های بعدی ذخیره و رمزنگاری می‌شود.'
                    : 'Use an SSH password; it is stored encrypted for future connections.'
                }
              >
                <Select
                  id="manual-auth"
                  wrapperClassName="w-full"
                  className="h-10 bg-white dark:bg-zinc-950"
                  value={formData.authType}
                  onChange={e => {
                    setFormData(prev => ({
                      ...prev,
                      authType: e.target.value as 'managed_key' | 'key' | 'password',
                      secret: '',
                    }));
                    clearError('secret');
                  }}
                >
                  <option value="managed_key">{t('servers.authManaged')}</option>
                  <option value="key">{t('servers.authKey')}</option>
                  <option value="password">{t('servers.authPass')}</option>
                </Select>
              </Field>
              <Field
                htmlFor="manual-user"
                label={t('servers.sshUser')}
                error={errors.sshUsername}
                hint={errors.sshUsername ? undefined : fa ? 'معمولاً root' : 'Usually root'}
              >
                <Input
                  id="manual-user"
                  type="text"
                  dir="ltr"
                  value={formData.sshUsername}
                  aria-invalid={Boolean(errors.sshUsername)}
                  aria-describedby={errors.sshUsername ? 'manual-user-error' : 'manual-user-hint'}
                  onChange={e => {
                    setFormData(prev => ({ ...prev, sshUsername: e.target.value }));
                    clearError('sshUsername');
                  }}
                  className="font-mono bg-white dark:bg-zinc-950"
                />
              </Field>
            </div>

            {formData.authType === 'managed_key' ? (
              <div className="space-y-2 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300 inline-flex items-center gap-1.5">
                    <KeyRound className="w-3.5 h-3.5 text-emerald-500" />
                    {fa ? 'کلید عمومی Ed25519 پنل' : 'Control-Plane Ed25519 Public Key'}
                  </span>
                  {controlKey && (
                    <button
                      type="button"
                      onClick={() => void handleCopyKey(controlKey.publicKey)}
                      className="h-8 px-2.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1.5 transition-colors"
                    >
                      {keyCopied ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>{keyCopied ? t('common.copied') : fa ? 'کپی کلید' : 'Copy key'}</span>
                    </button>
                  )}
                </div>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
                  {fa
                    ? 'این کلید عمومی را روی سرور مقصد در فایل ‎~/.ssh/authorized_keys‎ قرار دهید تا پنل بتواند وارد شود.'
                    : 'Add this public key to ~/.ssh/authorized_keys on the target server so the panel can sign in.'}
                </p>
                <div
                  dir="ltr"
                  className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-3 py-2.5 text-[11px] font-mono text-zinc-600 dark:text-zinc-300 [overflow-wrap:anywhere] select-all"
                >
                  {controlKey?.publicKey ||
                    (fa ? 'در حال بارگذاری کلید Ed25519...' : 'Loading Ed25519 key...')}
                </div>
              </div>
            ) : (
              <Field
                htmlFor="manual-secret"
                label={
                  <>
                    {formData.authType === 'key' ? t('servers.sshPrivateKey') : t('servers.sshPassword')}
                    {canKeepExistingSecret && (
                      <span className="font-normal text-zinc-500 dark:text-zinc-400">
                        {' '}
                        ({fa ? 'خالی بگذارید تا مقدار ذخیره‌شده فعلی حفظ شود' : 'leave blank to keep the current encrypted secret'})
                      </span>
                    )}
                  </>
                }
                error={errors.secret}
                hint={
                  errors.secret
                    ? undefined
                    : canKeepExistingSecret
                    ? fa
                      ? 'مقدار قبلی رمزنگاری‌شده حفظ می‌شود مگر اینکه مقدار جدیدی وارد کنید.'
                      : 'The existing encrypted value is kept unless you enter a new one.'
                    : fa
                    ? 'برای اتصال‌های بعدی به‌صورت رمزنگاری‌شده ذخیره می‌شود.'
                    : 'Stored encrypted for future connections.'
                }
              >
                {formData.authType === 'key' ? (
                  <Textarea
                    id="manual-secret"
                    rows={3}
                    dir="ltr"
                    value={formData.secret}
                    aria-invalid={Boolean(errors.secret)}
                    aria-describedby={errors.secret ? 'manual-secret-error' : 'manual-secret-hint'}
                    onChange={e => {
                      setFormData(prev => ({ ...prev, secret: e.target.value }));
                      clearError('secret');
                    }}
                    placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                    className="font-mono text-xs bg-white dark:bg-zinc-950"
                  />
                ) : (
                  <Input
                    id="manual-secret"
                    type="password"
                    dir="ltr"
                    autoComplete="off"
                    value={formData.secret}
                    aria-invalid={Boolean(errors.secret)}
                    aria-describedby={errors.secret ? 'manual-secret-error' : 'manual-secret-hint'}
                    onChange={e => {
                      setFormData(prev => ({ ...prev, secret: e.target.value }));
                      clearError('secret');
                    }}
                    className="font-mono bg-white dark:bg-zinc-950"
                  />
                )}
              </Field>
            )}

            {/* Pre-flight SSH Connection Test */}
            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-xs text-zinc-600 dark:text-zinc-400 min-w-0 leading-relaxed">
                {testResult ? (
                  testResult.ok ? (
                    <span className="text-emerald-700 dark:text-emerald-300 inline-flex items-start gap-1.5 flex-wrap">
                      <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>
                        {fa ? 'اتصال برقرار شد' : 'Connected'}
                        {' · '}
                        <span dir="ltr" className="font-mono tabular-nums">
                          {testResult.latencyMs}ms
                        </span>
                        {testResult.osInfo ? ` · ${testResult.osInfo}` : ''}
                      </span>
                    </span>
                  ) : (
                    <span className="text-rose-700 dark:text-rose-300 inline-flex items-start gap-1.5">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span className="[overflow-wrap:anywhere]">
                        {localizeApiError(testResult.error || '', undefined, lang)}
                      </span>
                    </span>
                  )
                ) : testError ? (
                  <span className="text-rose-700 dark:text-rose-300 inline-flex items-start gap-1.5">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span className="[overflow-wrap:anywhere]">{testError}</span>
                  </span>
                ) : formData.hostFingerprint ? (
                  <span className="inline-flex items-start gap-1.5 text-emerald-700 dark:text-emerald-300">
                    <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>
                      {fa ? 'اثرانگشت هاست ثبت‌شده:' : 'Pinned host fingerprint:'}{' '}
                      <span dir="ltr" className="font-mono text-[11px] [overflow-wrap:anywhere]">
                        {formData.hostFingerprint}
                      </span>
                    </span>
                  </span>
                ) : (
                  <span>
                    {fa
                      ? 'قبل از ذخیره، اتصال SSH و اثرانگشت هاست را بررسی کنید. این کار اختیاری اما پیشنهادی است.'
                      : 'Before saving, test SSH reachability and pin the host fingerprint. This is optional but recommended.'}
                  </span>
                )}
              </div>
              <button
                type="button"
                disabled={testingConn || saving}
                onClick={handlePreFlightTest}
                className="h-9 px-3 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-60 text-xs font-medium text-zinc-800 dark:text-zinc-200 inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
              >
                {testingConn ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <PlugZap className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                )}
                <span>{testingConn ? t('servers.testingConn') : t('servers.testConn')}</span>
              </button>
            </div>
          </FormSection>
        ) : (
          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60 p-3.5 text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed flex items-start gap-2.5">
            <ShieldCheck className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
            <span>
              {fa
                ? 'حالت سرور محلی برای همین سرور اوبونتو است که پنل روی آن اجرا می‌شود. دستورات مستقیم اجرا می‌شوند و نیازی به اطلاعات SSH نیست.'
                : 'Local host mode is for the Ubuntu server running this panel. Commands run directly here and no SSH credentials are needed.'}
            </span>
          </div>
        )}

        {/* Optional technical settings under progressive disclosure */}
        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800">
          <button
            type="button"
            aria-expanded={showAdvanced}
            onClick={() => {
              const next = !showAdvanced;
              setShowAdvanced(next);
              if (next) {
                window.setTimeout(
                  () => advancedRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }),
                  40
                );
              }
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
                    ? `پروتکل‌ها، پورت‌ها و کانفیگ اضافی · ${enabledCount} از ۵ فعال`
                    : `Protocols, ports and extra config · ${enabledCount} of 5 enabled`}
                </span>
              </span>
            </span>
            <ChevronDown
              className={`w-4 h-4 text-zinc-400 shrink-0 transition-transform ${showAdvanced ? 'rotate-180' : ''}`}
            />
          </button>

          {showAdvanced && (
            <div
              ref={advancedRef}
              className="px-3.5 pb-3.5 pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-4"
            >
              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                  {t('servers.protocols')}
                </h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
                  {fa
                    ? 'OpenSSH همیشه فعال است. بقیه را فقط در صورت نیاز مشتریان فعال کنید؛ مقادیر پیش‌فرض معمولاً مناسب هستند.'
                    : 'OpenSSH is always enabled. Turn on others only if your users need them; defaults usually work well.'}
                </p>
                <ProtocolPortGrid
                  state={formData}
                  setState={action => {
                    setFormData(action);
                    clearError('ports');
                  }}
                  sshKey="sshPort"
                  idPrefix="manual"
                  lang={lang}
                  autoSshPort={false}
                  error={errors.ports}
                />
              </div>

              <Field
                htmlFor="manual-custom-cfg"
                label={t('servers.customConfig')}
                hint={
                  fa
                    ? 'لینک یا کانفیگ پشتیبان اختیاری که در صفحهٔ اتصال کاربران نمایش داده می‌شود.'
                    : 'Optional fallback link or client payload shown on the user connection page.'
                }
              >
                <Textarea
                  id="manual-custom-cfg"
                  rows={2}
                  dir="ltr"
                  value={formData.customConfig}
                  aria-describedby="manual-custom-cfg-hint"
                  onChange={e => setFormData(prev => ({ ...prev, customConfig: e.target.value }))}
                  placeholder={
                    fa
                      ? 'لینک یا کانفیگ پشتیبان اختیاری برای کلاینت'
                      : 'Optional fallback URI or client payload'
                  }
                  className="font-mono text-xs"
                />
              </Field>
            </div>
          )}
        </div>

        {saveError && (
          <div
            role="alert"
            className="rounded-xl border border-rose-500/30 bg-rose-500/5 p-3 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2 leading-relaxed"
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{saveError}</span>
          </div>
        )}
      </form>
    </Modal>
  );
}
