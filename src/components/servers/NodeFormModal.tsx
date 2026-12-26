import React, { useEffect, useState } from 'react';
import { AlertTriangle, Check, Copy, KeyRound, PlugZap, ShieldCheck } from 'lucide-react';
import { useLanguage } from '../../contexts/LanguageContext';
import { useToast } from '../../contexts/ToastContext';
import { apiRequest } from '../../lib/api';
import { copyToClipboard } from '../../lib/clipboard';
import { localizeApiError } from '../../lib/errors';
import { ConnectionTestResult, ControlPlaneKeyInfo, Server } from '../../types';
import { Modal } from '../ui/Modal';
import { Select } from '../ui/Select';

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

export function NodeFormModal({
  isOpen,
  editingServer,
  controlKey,
  onClose,
  onSave,
}: NodeFormModalProps) {
  const { t, lang } = useLanguage();
  const { notify } = useToast();

  const [saving, setSaving] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);

  const [formData, setFormData] = useState<ManualNodeFormPayload>({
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
    enableDropbear: true,
    enableWs: true,
    enableStunnel: true,
    enableUdpGw: true,
    customConfig: '',
  });

  useEffect(() => {
    if (!isOpen) return;
    setTestResult(null);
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
      setFormData({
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
        enableDropbear: true,
        enableWs: true,
        enableStunnel: true,
        enableUdpGw: true,
        customConfig: '',
      });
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

  const handleCopyKey = async (text: string) => {
    const ok = await copyToClipboard(text);
    notify(ok ? t('common.copied') : t('common.copyFailed'), ok ? 'success' : 'error');
  };

  const handlePreFlightTest = async () => {
    if (formData.mode !== 'local' && !formData.ip.trim()) {
      notify(lang === 'fa' ? 'ابتدا آدرس IP یا دامنه سرور را وارد کنید.' : 'Enter node IP or hostname first.', 'error');
      return;
    }
    if (secretRequired && !formData.secret.trim()) {
      notify(
        lang === 'fa'
          ? 'برای تست اتصال، رمز عبور یا کلید خصوصی SSH را وارد کنید.'
          : 'Enter the SSH password or private key before testing.',
        'error'
      );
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
      notify(err?.message || 'Connection test failed', 'error');
    } finally {
      setTestingConn(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (secretRequired && !formData.secret.trim()) {
      notify(
        lang === 'fa'
          ? 'وارد کردن رمز عبور یا کلید خصوصی SSH برای این روش احراز هویت الزامی است.'
          : 'SSH password or private key is required for this authentication mode.',
        'error'
      );
      return;
    }
    setSaving(true);
    try {
      await onSave(formData, editingServer?.id);
      onClose();
    } catch (err: any) {
      notify(err?.message || 'Save failed', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={editingServer ? t('servers.edit') : t('servers.add')}
      maxWidth="2xl"
      footer={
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
            form="nextshield-node-form"
            disabled={saving}
            className="h-9.5 sm:h-9 px-5 sm:min-w-[132px] rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5"
          >
            <Check className="w-4 h-4" />
            <span>{t('common.save')}</span>
          </button>
        </div>
      }
    >
      <form id="nextshield-node-form" noValidate onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label htmlFor="manual-name" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
              {t('servers.name')}
            </label>
            <input
              id="manual-name"
              required
              type="text"
              dir="auto"
              value={formData.name}
              onChange={e => setFormData({ ...formData, name: e.target.value })}
              placeholder="Frankfurt Edge 01"
              className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm text-zinc-900 dark:text-zinc-100"
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="manual-ip" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
              {t('servers.ip')}
            </label>
            <input
              id="manual-ip"
              required
              type="text"
              dir="ltr"
              value={formData.ip}
              onChange={e => setFormData({ ...formData, ip: e.target.value })}
              placeholder="203.0.113.10"
              className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono text-zinc-900 dark:text-zinc-100"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label htmlFor="manual-location" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
              {t('servers.location')}
            </label>
            <input
              id="manual-location"
              required
              type="text"
              dir="auto"
              value={formData.location}
              onChange={e => setFormData({ ...formData, location: e.target.value })}
              placeholder="Germany · EU"
              className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm text-zinc-900 dark:text-zinc-100"
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="manual-mode" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
              {t('servers.mode')}
            </label>
            <Select
              id="manual-mode"
              wrapperClassName="w-full"
              className="h-10"
              value={formData.mode}
              onChange={e =>
                setFormData({
                  ...formData,
                  mode: e.target.value as 'local' | 'remote',
                  authType: e.target.value === 'local' ? 'local' : 'managed_key',
                  secret: '',
                })
              }
            >
              <option value="local">{t('servers.modeLocal')}</option>
              <option value="remote">{t('servers.modeRemote')}</option>
            </Select>
          </div>
        </div>

        {formData.mode === 'remote' && (
          <div className="p-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label htmlFor="manual-auth" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
                  {t('servers.authType')}
                </label>
                <Select
                  id="manual-auth"
                  wrapperClassName="w-full"
                  className="h-10 bg-white dark:bg-zinc-950"
                  value={formData.authType}
                  onChange={e =>
                    setFormData({
                      ...formData,
                      authType: e.target.value as 'managed_key' | 'key' | 'password',
                      secret: '',
                    })
                  }
                >
                  <option value="managed_key">{t('servers.authManaged')}</option>
                  <option value="key">{t('servers.authKey')}</option>
                  <option value="password">{t('servers.authPass')}</option>
                </Select>
              </div>
              <div className="space-y-1.5">
                <label htmlFor="manual-user" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
                  {t('servers.sshUser')}
                </label>
                <input
                  id="manual-user"
                  required
                  type="text"
                  dir="ltr"
                  value={formData.sshUsername}
                  onChange={e => setFormData({ ...formData, sshUsername: e.target.value })}
                  className="w-full h-10 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono text-zinc-900 dark:text-zinc-100"
                />
              </div>
            </div>

            {formData.authType === 'managed_key' ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300 inline-flex items-center gap-1.5">
                    <KeyRound className="w-3.5 h-3.5 text-emerald-500" />
                    {lang === 'fa' ? 'کلید عمومی Ed25519 پنل (کپی روی سرور مقصد)' : 'Control-Plane Ed25519 Public Key'}
                  </span>
                  {controlKey && (
                    <button
                      type="button"
                      onClick={() => void handleCopyKey(controlKey.publicKey)}
                      className="text-xs font-medium text-emerald-600 dark:text-emerald-400 hover:underline inline-flex items-center gap-1"
                    >
                      <Copy className="w-3 h-3" />
                      <span>{t('common.copy')}</span>
                    </button>
                  )}
                </div>
                <div
                  dir="ltr"
                  className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-3 py-2 text-[11px] font-mono text-zinc-600 dark:text-zinc-300 [overflow-wrap:anywhere] select-all"
                >
                  {controlKey?.publicKey ||
                    (lang === 'fa' ? 'در حال بارگذاری کلید Ed25519...' : 'Loading Ed25519 key...')}
                </div>
              </div>
            ) : (
              <div className="space-y-1.5">
                <label htmlFor="manual-secret" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
                  {formData.authType === 'key' ? t('servers.sshPrivateKey') : t('servers.sshPassword')}{' '}
                  {canKeepExistingSecret && (
                    <span className="text-zinc-400">
                      ({lang === 'fa' ? 'خالی = حفظ مقدار رمزنگاری‌شده فعلی' : 'empty = keep encrypted secret'})
                    </span>
                  )}
                </label>
                {formData.authType === 'key' ? (
                  <textarea
                    id="manual-secret"
                    required={secretRequired}
                    rows={3}
                    dir="ltr"
                    value={formData.secret}
                    onChange={e => setFormData({ ...formData, secret: e.target.value })}
                    placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                    className="w-full bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-lg p-3 text-xs font-mono text-zinc-900 dark:text-zinc-100"
                  />
                ) : (
                  <input
                    id="manual-secret"
                    required={secretRequired}
                    type="password"
                    dir="ltr"
                    value={formData.secret}
                    onChange={e => setFormData({ ...formData, secret: e.target.value })}
                    className="w-full h-10 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono text-zinc-900 dark:text-zinc-100"
                  />
                )}
              </div>
            )}

            {/* Pre-flight SSH Connection Test Strip */}
            <div className="pt-2 border-t border-zinc-200 dark:border-zinc-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="text-xs text-zinc-500 dark:text-zinc-400 min-w-0">
                {testResult ? (
                  testResult.ok ? (
                    <span className="text-emerald-600 dark:text-emerald-400 inline-flex items-center gap-1.5 flex-wrap">
                      <ShieldCheck className="w-4 h-4 shrink-0" />
                      <span>
                        {lang === 'fa' ? 'اتصال برقرار شد' : 'Connected'} ·{' '}
                        <span dir="ltr" className="font-mono tabular-nums">
                          {testResult.latencyMs}ms
                        </span>
                        {testResult.osInfo ? ` · ${testResult.osInfo}` : ''}
                      </span>
                    </span>
                  ) : (
                    <span className="text-rose-600 dark:text-rose-400 inline-flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span className="truncate">{localizeApiError(testResult.error || '', undefined, lang)}</span>
                    </span>
                  )
                ) : formData.hostFingerprint ? (
                  <span className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400">
                    <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                    <span dir="ltr" className="font-mono text-[11px] truncate">
                      {formData.hostFingerprint}
                    </span>
                  </span>
                ) : (
                  <span>
                    {lang === 'fa'
                      ? 'قبل از ذخیره، اتصال SSH و اثرانگشت هاست را بررسی کنید.'
                      : 'Verify SSH reachability and pin host fingerprint before saving.'}
                  </span>
                )}
              </div>
              <button
                type="button"
                disabled={testingConn}
                onClick={handlePreFlightTest}
                className="h-8.5 px-3 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-800 dark:text-zinc-200 inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
              >
                <PlugZap className={`w-3.5 h-3.5 text-emerald-500 ${testingConn ? 'animate-pulse' : ''}`} />
                <span>{testingConn ? t('servers.testingConn') : t('servers.testConn')}</span>
              </button>
            </div>
          </div>
        )}

        {/* Paired Protocol Toggles + Ports */}
        <div className="space-y-2">
          <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
            {t('servers.protocols')}
          </span>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border border-emerald-500/30 bg-emerald-500/5">
              <div>
                <label htmlFor="manual-port-ssh" className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 block">
                  OpenSSH
                </label>
                <span className="text-[10px] text-emerald-600 dark:text-emerald-400">
                  {lang === 'fa' ? 'الزامی' : 'Required'}
                </span>
              </div>
              <input
                id="manual-port-ssh"
                type="number"
                min={1}
                max={65535}
                dir="ltr"
                value={formData.sshPort}
                onChange={e => setFormData({ ...formData, sshPort: Number(e.target.value) })}
                className="w-20 h-8 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-md px-2 text-xs font-mono tabular-nums text-center"
              />
            </div>

            {(
              [
                { flag: 'enableDropbear' as const, port: 'dropbearPort' as const, label: 'Dropbear' },
                { flag: 'enableWs' as const, port: 'wsPort' as const, label: 'WebSocket' },
                { flag: 'enableStunnel' as const, port: 'stunnelPort' as const, label: 'Stunnel TLS' },
                { flag: 'enableUdpGw' as const, port: 'udpgwPort' as const, label: 'UDPGW' },
              ] as const
            ).map(item => {
              const checked = formData[item.flag];
              return (
                <div
                  key={item.flag}
                  className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg border transition-colors ${
                    checked
                      ? 'border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/60'
                      : 'border-zinc-200/60 dark:border-zinc-800/60 bg-zinc-50/30 dark:bg-zinc-900/30 opacity-65'
                  }`}
                >
                  <label className="flex items-center gap-2 cursor-pointer min-w-0">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={e => setFormData({ ...formData, [item.flag]: e.target.checked })}
                      className="w-4 h-4 rounded border-zinc-300 dark:border-zinc-700 text-emerald-600 focus:ring-emerald-500 shrink-0"
                    />
                    <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300 truncate">
                      {item.label}
                    </span>
                  </label>
                  <input
                    id={`manual-${item.port}`}
                    aria-label={`${item.label} port`}
                    type="number"
                    min={1}
                    max={65535}
                    dir="ltr"
                    disabled={!checked}
                    value={formData[item.port]}
                    onChange={e => setFormData({ ...formData, [item.port]: Number(e.target.value) })}
                    className="w-20 h-8 bg-white dark:bg-zinc-950 disabled:opacity-50 border border-zinc-200 dark:border-zinc-800 rounded-md px-2 text-xs font-mono tabular-nums text-center"
                  />
                </div>
              );
            })}
          </div>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="manual-custom-cfg" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
            {t('servers.customConfig')}
          </label>
          <textarea
            id="manual-custom-cfg"
            rows={2}
            dir="ltr"
            value={formData.customConfig}
            onChange={e => setFormData({ ...formData, customConfig: e.target.value })}
            placeholder={
              lang === 'fa'
                ? 'لینک یا کانفیگ پشتیبان اختیاری برای کلاینت'
                : 'Optional fallback URI or client payload'
            }
            className="w-full bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg p-3 text-xs font-mono text-zinc-900 dark:text-zinc-100"
          />
        </div>
      </form>
    </Modal>
  );
}
