import React, { useEffect, useRef, useState } from 'react';
import { useLanguage } from '../../contexts/LanguageContext';
import { useApp } from '../../contexts/AppContext';
import { useToast } from '../../contexts/ToastContext';
import { Card } from '../../components/ui/Card';
import { Modal } from '../../components/ui/Modal';
import { Select } from '../../components/ui/Select';
import { apiRequest } from '../../lib/api';
import { copyToClipboard } from '../../lib/clipboard';
import { formatDateTime } from '../../lib/format';
import { ControlPlaneKeyInfo, KeyRotationResult } from '../../types';
import {
  AlertTriangle,
  Save,
  Shield,
  Megaphone,
  Trash2,
  Download,
  Upload,
  KeyRound,
  Ban,
  Copy,
  RefreshCw,
  LogOut,
} from 'lucide-react';

type TabKey = 'general' | 'security' | 'announcements' | 'backup' | 'password';

const MAX_BACKUP_BYTES = 5 * 1024 * 1024;

const ACCENTS = [
  { name: 'Emerald', value: '#10b981', cls: 'bg-emerald-500' },
  { name: 'Blue', value: '#3b82f6', cls: 'bg-blue-500' },
  { name: 'Violet', value: '#8b5cf6', cls: 'bg-violet-500' },
  { name: 'Rose', value: '#f43f5e', cls: 'bg-rose-500' },
  { name: 'Amber', value: '#f59e0b', cls: 'bg-amber-500' },
];

export function AdminSettings() {
  const { t, lang } = useLanguage();
  const {
    settings,
    servers,
    groups,
    announcements,
    bannedIps,
    updateSettings,
    createAnnouncement,
    deleteAnnouncement,
    blockIp,
    unbanIp,
    applySecurityPolicy,
    changeAdminPassword,
    logoutAllAdminSessions,
    exportBackup,
    restoreBackup,
  } = useApp();
  const { notify } = useToast();

  const [activeTab, setActiveTab] = useState<TabKey>('general');
  const [panelName, setPanelName] = useState(settings.panelName);
  const [panelSubtitle, setPanelSubtitle] = useState(settings.panelSubtitle);
  const [panelNameFa, setPanelNameFa] = useState(settings.panelNameFa);
  const [panelSubtitleFa, setPanelSubtitleFa] = useState(settings.panelSubtitleFa);
  const [primaryColor, setPrimaryColor] = useState(settings.primaryColor || '#10b981');
  const [defaultLanguage, setDefaultLanguage] = useState<'en' | 'fa'>(settings.defaultLanguage || 'fa');
  const [defaultMaxConnections, setDefaultMaxConnections] = useState<number>(settings.defaultMaxConnections || 2);
  const [sshBanner, setSshBanner] = useState(settings.sshBanner || '');
  const [renewalUrl, setRenewalUrl] = useState(settings.renewalUrl || '');

  const [antiBrute, setAntiBrute] = useState(settings.securityAntiBruteforce !== false);
  const [disableRootPass, setDisableRootPass] = useState(Boolean(settings.securityDisableRootPassword));
  const [blockTargetServer, setBlockTargetServer] = useState(String(servers[0]?.id || ''));
  const [blockIpInput, setBlockIpInput] = useState('');

  const [annTitle, setAnnTitle] = useState('');
  const [annMessage, setAnnMessage] = useState('');
  const [annType, setAnnType] = useState<'info' | 'warning' | 'danger'>('info');
  const [annGroup, setAnnGroup] = useState('all');

  const [curPass, setCurPass] = useState('');
  const [newPass, setNewPass] = useState('');
  const [confirmPass, setConfirmPass] = useState('');
  const [controlKey, setControlKey] = useState<ControlPlaneKeyInfo | null>(null);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [pendingBackup, setPendingBackup] = useState<{
    fileName: string;
    sizeBytes: number;
    data: unknown;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (activeTab === 'security' && !controlKey) {
      apiRequest<ControlPlaneKeyInfo>('/api/servers/control-key')
        .then(setControlKey)
        .catch(() => {});
    }
  }, [activeTab, controlKey]);

  useEffect(() => {
    setPanelName(settings.panelName);
    setPanelSubtitle(settings.panelSubtitle);
    setPanelNameFa(settings.panelNameFa);
    setPanelSubtitleFa(settings.panelSubtitleFa);
    setPrimaryColor(settings.primaryColor || '#10b981');
    setDefaultLanguage(settings.defaultLanguage || 'fa');
    setDefaultMaxConnections(settings.defaultMaxConnections || 2);
    setSshBanner(settings.sshBanner || '');
    setRenewalUrl(settings.renewalUrl || '');
    setAntiBrute(settings.securityAntiBruteforce !== false);
    setDisableRootPass(Boolean(settings.securityDisableRootPassword));
  }, [settings]);

  useEffect(() => {
    if (!blockTargetServer && servers.length > 0) {
      setBlockTargetServer(String(servers[0].id));
    }
  }, [servers, blockTargetServer]);

  const handleSaveGeneral = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await updateSettings({
        panelName,
        panelSubtitle,
        panelNameFa,
        panelSubtitleFa,
        primaryColor,
        defaultLanguage,
        defaultMaxConnections: Math.max(1, Math.min(50, Math.floor(Number(defaultMaxConnections) || 2))),
        sshBanner,
        renewalUrl: renewalUrl.trim(),
      });
      notify(lang === 'fa' ? 'تنظیمات عمومی ذخیره شد.' : 'General settings saved.');
    } catch (err: any) {
      notify(err?.message || 'Save failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleApplySecurity = async () => {
    setBusy(true);
    try {
      await applySecurityPolicy(antiBrute, disableRootPass);
      notify(lang === 'fa' ? 'سیاست امنیتی روی تمام نودها اعمال شد.' : 'Security policy applied across nodes.');
    } catch (err: any) {
      notify(err?.message || 'Failed to apply policy', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleRotateControlKey = async () => {
    setBusy(true);
    try {
      const next = await apiRequest<KeyRotationResult>('/api/servers/control-key/rotate', {
        method: 'POST',
      });
      setControlKey({ publicKey: next.publicKey, fingerprint: next.fingerprint });
      setConfirmRotate(false);
      const updatedCount = next.updatedNodes?.length || 0;
      const failedCount = next.failedNodes?.length || 0;
      notify(
        lang === 'fa'
          ? `کلید Ed25519 با موفقیت چرخش یافت (${updatedCount} نود به‌صورت خودکار بروزرسانی شد${failedCount > 0 ? `، ${failedCount} نود ناموفق` : ''}).`
          : `Ed25519 key rotated safely (${updatedCount} node(s) auto-updated${failedCount > 0 ? `, ${failedCount} failed` : ''}).`,
        failedCount > 0 ? 'info' : 'success'
      );
    } catch (err: any) {
      notify(err?.message || 'Key rotation failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleLogoutOtherDevices = async () => {
    setBusy(true);
    try {
      await logoutAllAdminSessions();
      notify(
        lang === 'fa'
          ? 'تمام نشست‌های مدیر در سایر دستگاه‌ها باطل شد.'
          : 'All administrator sessions on other devices have been revoked.'
      );
    } catch (err: any) {
      notify(err?.message || 'Failed to revoke sessions', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleBlockIp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!blockTargetServer || !blockIpInput.trim()) return;
    setBusy(true);
    try {
      await blockIp(Number(blockTargetServer), blockIpInput.trim());
      setBlockIpInput('');
      notify(lang === 'fa' ? 'آی‌پی با موفقیت مسدود شد.' : 'IP blocked on target node.');
    } catch (err: any) {
      notify(err?.message || 'Block failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await createAnnouncement({ title: annTitle, message: annMessage, type: annType, groupId: annGroup });
      setAnnTitle('');
      setAnnMessage('');
      setAnnType('info');
      notify(lang === 'fa' ? 'اعلان جدید منتشر شد.' : 'Announcement published.');
    } catch (err: any) {
      notify(err?.message || 'Failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadBackup = async () => {
    try {
      const data = await exportBackup();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `nextshield-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      notify(lang === 'fa' ? 'فایل بکاپ دانلود شد.' : 'Backup downloaded.');
    } catch (err: any) {
      notify(err?.message || 'Export failed', 'error');
    }
  };

  const handleRestoreFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      if (file.size > MAX_BACKUP_BYTES) {
        notify(
          lang === 'fa'
            ? 'حجم فایل بکاپ نباید بیشتر از ۵ مگابایت باشد.'
            : 'Backup file exceeds the 5 MB limit.',
          'error'
        );
        return;
      }
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(lang === 'fa' ? 'ساختار فایل بکاپ نامعتبر است.' : 'Invalid backup JSON structure.');
      }
      setPendingBackup({ fileName: file.name, sizeBytes: file.size, data: parsed });
    } catch (err: any) {
      notify(err?.message || (lang === 'fa' ? 'فایل بکاپ نامعتبر است.' : 'Invalid backup file'), 'error');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleConfirmRestore = async () => {
    if (!pendingBackup) return;
    setBusy(true);
    try {
      await restoreBackup(pendingBackup.data);
      setPendingBackup(null);
      notify(lang === 'fa' ? 'بکاپ با موفقیت بازیابی شد.' : 'Database backup restored.');
    } catch (err: any) {
      notify(err?.message || (lang === 'fa' ? 'بازیابی بکاپ ناموفق بود.' : 'Backup restore failed'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleCopyText = async (text: string) => {
    const ok = await copyToClipboard(text);
    if (ok) {
      notify(t('common.copied'));
    } else {
      notify(
        lang === 'fa'
          ? 'کپی خودکار در این مرورگر پشتیبانی نشد؛ لطفاً دستی کپی کنید.'
          : 'Clipboard access blocked; please copy manually.',
        'error'
      );
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPass !== confirmPass) {
      notify(t('auth.mismatch'), 'error');
      return;
    }
    setBusy(true);
    try {
      await changeAdminPassword(curPass, newPass);
      setCurPass('');
      setNewPass('');
      setConfirmPass('');
      notify(lang === 'fa' ? 'رمز عبور ادمین تغییر کرد.' : 'Admin password updated.');
    } catch (err: any) {
      notify(err?.message || 'Failed to update password', 'error');
    } finally {
      setBusy(false);
    }
  };

  const tabs: Array<{ key: TabKey; label: string }> = [
    { key: 'general', label: t('settings.tabGeneral') },
    { key: 'security', label: t('settings.tabSecurity') },
    { key: 'announcements', label: t('settings.tabAnnouncements') },
    { key: 'backup', label: t('settings.tabBackup') },
    { key: 'password', label: t('settings.tabPassword') },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold tracking-tight text-zinc-950 dark:text-zinc-50">
          {t('settings.title')}
        </h1>
        <p className="text-sm text-zinc-500 dark:text-zinc-400 mt-1">{t('settings.subtitle')}</p>
      </div>

      <div
        role="tablist"
        aria-label={t('settings.title')}
        className="flex items-center gap-1 border-b border-zinc-200 dark:border-zinc-800 overflow-x-auto"
      >
        {tabs.map(tab => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.key}
            onClick={() => setActiveTab(tab.key)}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${
              activeTab === tab.key
                ? 'border-emerald-600 text-zinc-950 dark:text-zinc-50'
                : 'border-transparent text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {activeTab === 'general' && (
        <Card className="max-w-2xl">
          <form onSubmit={handleSaveGeneral} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label htmlFor="settings-name-en" className="text-xs font-medium text-zinc-700 dark:text-zinc-300">{t('settings.nameEn')}</label>
                <input
                  id="settings-name-en"
                  type="text"
                  dir="ltr"
                  value={panelName}
                  onChange={e => setPanelName(e.target.value)}
                  placeholder="NextShield SSH"
                  className="w-full h-10 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="settings-name-fa" className="text-xs font-medium text-zinc-700 dark:text-zinc-300">{t('settings.nameFa')}</label>
                <input
                  id="settings-name-fa"
                  type="text"
                  dir="rtl"
                  value={panelNameFa}
                  onChange={e => setPanelNameFa(e.target.value)}
                  placeholder="نکست‌شیلد SSH"
                  className="w-full h-10 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label htmlFor="settings-subtitle-en" className="text-xs font-medium text-zinc-700 dark:text-zinc-300">{t('settings.subtitleEn')}</label>
                <input
                  id="settings-subtitle-en"
                  type="text"
                  dir="ltr"
                  value={panelSubtitle}
                  onChange={e => setPanelSubtitle(e.target.value)}
                  placeholder="Ubuntu SSH Tunnel & Node Control Plane"
                  className="w-full h-10 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="settings-subtitle-fa" className="text-xs font-medium text-zinc-700 dark:text-zinc-300">{t('settings.subtitleFa')}</label>
                <input
                  id="settings-subtitle-fa"
                  type="text"
                  dir="rtl"
                  value={panelSubtitleFa}
                  onChange={e => setPanelSubtitleFa(e.target.value)}
                  placeholder="پنل مدیریت متمرکز سرورها و تونل‌های SSH"
                  className="w-full h-10 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">{t('settings.primaryColor')}</span>
                <div className="flex items-center gap-2.5 pt-1">
                  {ACCENTS.map(c => (
                    <button
                      key={c.value}
                      type="button"
                      aria-label={c.name}
                      aria-pressed={primaryColor === c.value}
                      onClick={() => setPrimaryColor(c.value)}
                      className={`w-8 h-8 rounded-full ${c.cls} transition-transform ${
                        primaryColor === c.value ? 'ring-2 ring-offset-2 ring-zinc-500 dark:ring-offset-zinc-950 scale-110' : ''
                      }`}
                      title={c.name}
                    />
                  ))}
                </div>
              </div>
              <div className="space-y-1.5">
                <label htmlFor="settings-default-lang" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">{t('settings.defaultLang')}</label>
                <Select
                  id="settings-default-lang"
                  wrapperClassName="w-full"
                  className="h-10 bg-white dark:bg-zinc-950"
                  value={defaultLanguage}
                  onChange={e => setDefaultLanguage(e.target.value as 'en' | 'fa')}
                >
                  <option value="fa">فارسی (Persian)</option>
                  <option value="en">English</option>
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label htmlFor="settings-default-max-conn" className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  {lang === 'fa' ? 'سقف اتصال پیش‌فرض کاربران' : 'Default Max Connections per User'}
                </label>
                <input
                  id="settings-default-max-conn"
                  type="number"
                  min={1}
                  max={50}
                  dir="ltr"
                  value={defaultMaxConnections}
                  onChange={e => setDefaultMaxConnections(Number(e.target.value))}
                  className="w-full h-10 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono tabular-nums"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="settings-ssh-banner" className="text-xs font-medium text-zinc-700 dark:text-zinc-300">{t('settings.sshBanner')}</label>
                <input
                  id="settings-ssh-banner"
                  type="text"
                  dir="ltr"
                  value={sshBanner}
                  onChange={e => setSshBanner(e.target.value)}
                  className="w-full h-10 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="settings-renewal-url" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
                {lang === 'fa'
                  ? 'لینک پشتیبانی / تمدید و خرید بسته (اختیاری)'
                  : 'Support / Plan Renewal & Checkout Link (Optional)'}
              </label>
              <input
                id="settings-renewal-url"
                type="text"
                dir="ltr"
                value={renewalUrl}
                onChange={e => setRenewalUrl(e.target.value)}
                placeholder="https://t.me/your_support  or  @your_support"
                className="w-full h-10 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono"
              />
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                {lang === 'fa'
                  ? 'در داشبورد کاربران دکمه «درخواست تمدید / خرید» روی بسته‌های عمومی به این لینک (تلگرام، واتساپ یا درگاه پرداخت) متصل می‌شود.'
                  : 'Shown on the client portal renewal catalog when users request a plan renewal or upgrade.'}
              </p>
            </div>

            <div className="pt-2">
              <button
                type="submit"
                disabled={busy}
                className="h-9 px-5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium inline-flex items-center gap-2"
              >
                <Save className="w-4 h-4" />
                <span>{t('common.save')}</span>
              </button>
            </div>
          </form>
        </Card>
      )}

      {activeTab === 'security' && (
        <div className="space-y-6">
          <Card className="space-y-5">
            <div className="flex items-center gap-2 pb-3 border-b border-zinc-200 dark:border-zinc-800">
              <Shield className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                {t('settings.tabSecurity')}
              </h2>
            </div>

            <div className="divide-y divide-zinc-200 dark:divide-zinc-800">
              <label className="py-3.5 flex items-start justify-between gap-4 cursor-pointer">
                <div>
                  <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">{t('security.antiBrute')}</p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">{t('security.antiBruteDesc')}</p>
                </div>
                <input
                  type="checkbox"
                  checked={antiBrute}
                  onChange={e => setAntiBrute(e.target.checked)}
                  className="w-4 h-4 mt-1 rounded border-zinc-300 dark:border-zinc-700 text-emerald-600"
                />
              </label>

              <div className="py-3.5 space-y-2.5">
                <label className="flex items-start justify-between gap-4 cursor-pointer">
                  <div>
                    <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">{t('security.disableRootPass')}</p>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">{t('security.disableRootPassDesc')}</p>
                  </div>
                  <input
                    type="checkbox"
                    checked={disableRootPass}
                    onChange={e => setDisableRootPass(e.target.checked)}
                    className="w-4 h-4 mt-1 rounded border-zinc-300 dark:border-zinc-700 text-emerald-600"
                  />
                </label>
                {disableRootPass && servers.some(s => s.mode === 'remote' && s.authType === 'password') && (
                  <div className="flex items-start gap-2 p-2.5 rounded-lg border border-amber-500/35 bg-amber-500/10 text-xs text-amber-800 dark:text-amber-300 leading-relaxed">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>
                      {lang === 'fa'
                        ? 'هشدار: یک یا چند نود ریموت شما هنوز با «رمز عبور SSH» متصل هستند. اعمال این سیاست باعث قفل شدن دسترسی پنل به آن نودها می‌شود؛ ابتدا آن‌ها را به «کلید مدیریت‌شده Ed25519» تبدیل کنید.'
                        : 'Warning: One or more remote nodes still authenticate via SSH password. Applying this policy will lock the panel out of those nodes; switch them to Managed Ed25519 Key first.'}
                    </span>
                  </div>
                )}
              </div>

              <div className="py-3.5 flex items-start justify-between gap-4">
                <div>
                  <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100 flex flex-wrap items-center gap-1.5">
                    <span>{lang === 'fa' ? 'اجبار پوسته محدود' : 'Enforce Restricted Shell'}</span>
                    <code
                      dir="ltr"
                      className="inline-block font-mono text-xs px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300"
                    >
                      /usr/sbin/nologin
                    </code>
                  </p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">{t('security.noLoginDesc')}</p>
                </div>
                <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400 shrink-0">
                  {t('common.active')}
                </span>
              </div>
            </div>

            <button
              type="button"
              disabled={busy}
              onClick={handleApplySecurity}
              className="h-9 px-5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium"
            >
              {t('security.apply')}
            </button>
          </Card>

          <Card className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-zinc-200 dark:border-zinc-800">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  {lang === 'fa' ? 'کلید مدیریت‌شده Ed25519 پنل (اتصال نودها)' : 'Control-Plane Ed25519 SSH Key'}
                </h3>
              </div>
              {controlKey && (
                <span dir="ltr" className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                  {controlKey.fingerprint}
                </span>
              )}
            </div>

            <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
              {lang === 'fa'
                ? 'این کلید عمومی به‌صورت خودکار هنگام اتصال یک‌دستوری نودها روی سرور مقصد نصب می‌شود و کلید خصوصی آن با AES-256-GCM در دیتابیس قفل شده است.'
                : 'This public key is automatically installed during 1-command node enrollment. Its private key is encrypted at rest using AES-256-GCM.'}
            </p>

            <div
              dir="ltr"
              className="flex items-center gap-2 p-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950"
            >
              <code className="text-xs font-mono text-zinc-700 dark:text-zinc-300 flex-1 [overflow-wrap:anywhere] select-all">
                {controlKey?.publicKey ||
                  (lang === 'fa' ? 'در حال بارگذاری کلید عمومی Ed25519...' : 'Loading Ed25519 public key...')}
              </code>
              {controlKey && (
                <button
                  type="button"
                  onClick={() => void handleCopyText(controlKey.publicKey)}
                  className="w-8 h-8 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-700 dark:text-zinc-200 inline-flex items-center justify-center shrink-0 transition-colors"
                  title={t('common.copy')}
                  aria-label={t('common.copy')}
                >
                  <Copy className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              {confirmRotate ? (
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="text-xs text-amber-600 dark:text-amber-400">
                    {lang === 'fa'
                      ? 'کلید جدید به‌صورت دوفازه ابتدا روی نودهای در دسترس نصب و سپس کلید قبلی حذف می‌شود (نودهای آفلاین پس از آنلاین شدن نیاز به همگام‌سازی دستی کلید خواهند داشت). ادامه می‌دهید؟'
                      : 'Two-phase rotation installs the new key on reachable managed nodes before removing the old key (offline nodes will need manual key sync). Proceed?'}
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleRotateControlKey}
                    className="h-8.5 px-3.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>{t('common.confirm')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmRotate(false)}
                    className="h-8.5 px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 text-xs font-medium text-zinc-600 dark:text-zinc-300"
                  >
                    {t('common.cancel')}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmRotate(true)}
                  className="h-9 px-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-800 dark:text-zinc-200 text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>{lang === 'fa' ? 'چرخش کلید Ed25519' : 'Rotate Ed25519 Key'}</span>
                </button>
              )}
            </div>
          </Card>

          <Card className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-zinc-200 dark:border-zinc-800">
              <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                {t('security.bannedTitle')}
              </h3>
              <form onSubmit={handleBlockIp} className="grid grid-cols-1 sm:flex sm:items-center gap-2 w-full sm:w-auto">
                <Select
                  aria-label={t('sessions.node')}
                  value={blockTargetServer}
                  onChange={e => setBlockTargetServer(e.target.value)}
                  className="h-9 bg-white dark:bg-zinc-950 text-xs"
                >
                  {servers.map(s => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </Select>
                <input
                  type="text"
                  aria-label="IP address"
                  dir="ltr"
                  value={blockIpInput}
                  onChange={e => setBlockIpInput(e.target.value)}
                  placeholder="203.0.113.45"
                  className="h-9 sm:w-40 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-lg px-2.5 text-xs font-mono"
                />
                <button
                  type="submit"
                  disabled={busy}
                  className="h-9 px-3.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
                >
                  <Ban className="w-3.5 h-3.5" />
                  <span>{t('security.blockIp')}</span>
                </button>
              </form>
            </div>

            {bannedIps.length === 0 ? (
              <p className="text-xs text-zinc-500 dark:text-zinc-400 py-4">{t('security.bannedEmpty')}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-start text-sm">
                  <thead>
                    <tr className="border-b border-zinc-200 dark:border-zinc-800 text-xs text-zinc-500">
                      <th className="py-2 text-start">IP</th>
                      <th className="py-2 text-start">{t('sessions.node')}</th>
                      <th className="py-2 text-start">{lang === 'fa' ? 'تاریخ' : 'Date'}</th>
                      <th className="py-2 text-end"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                    {bannedIps.map(b => (
                      <tr key={b.id}>
                        <td className="py-2.5 font-mono text-xs" dir="ltr">{b.ip}</td>
                        <td className="py-2.5 text-xs text-zinc-600 dark:text-zinc-400">{b.serverName}</td>
                        <td className="py-2.5 text-xs tabular-nums text-zinc-500 whitespace-nowrap">
                          {formatDateTime(b.bannedAt, lang)}
                        </td>
                        <td className="py-2.5 text-end">
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await unbanIp(b.id);
                                notify(lang === 'fa' ? 'مسدودیت IP برداشته شد.' : 'IP unbanned.');
                              } catch (err: any) {
                                notify(
                                  err?.message || (lang === 'fa' ? 'رفع مسدودیت ناموفق بود.' : 'Unban failed'),
                                  'error'
                                );
                              }
                            }}
                            className="text-xs font-medium text-emerald-600 dark:text-emerald-400 hover:underline"
                          >
                            {t('security.unban')}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      )}

      {activeTab === 'announcements' && (
        <div className="space-y-6">
          <Card className="max-w-2xl">
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2 pb-3 mb-4 border-b border-zinc-200 dark:border-zinc-800">
              <Megaphone className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              <span>{t('settings.tabAnnouncements')}</span>
            </h2>

            <form onSubmit={handleCreateAnnouncement} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <input
                  required
                  type="text"
                  dir="auto"
                  aria-label={lang === 'fa' ? 'عنوان اعلان' : 'Announcement title'}
                  value={annTitle}
                  onChange={e => setAnnTitle(e.target.value)}
                  placeholder={lang === 'fa' ? 'عنوان اعلان' : 'Announcement title'}
                  className="h-10 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm"
                />
                <Select
                  aria-label={t('clients.group')}
                  wrapperClassName="w-full"
                  className="h-10 bg-white dark:bg-zinc-950"
                  value={annGroup}
                  onChange={e => setAnnGroup(e.target.value)}
                >
                  <option value="all">{t('common.all')}</option>
                  {groups.map(g => (
                    <option key={g.id} value={String(g.id)}>{g.name}</option>
                  ))}
                </Select>
              </div>

              <textarea
                required
                rows={3}
                dir="auto"
                aria-label={lang === 'fa' ? 'متن پیام' : 'Announcement message'}
                value={annMessage}
                onChange={e => setAnnMessage(e.target.value)}
                placeholder={lang === 'fa' ? 'متن پیام برای نمایش در پورتال کاربران...' : 'Message shown in client portal...'}
                className="w-full bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-lg p-3 text-sm"
              />

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-4 text-xs">
                  {(
                    [
                      { key: 'info' as const, en: 'Info', fa: 'اطلاع‌رسانی' },
                      { key: 'warning' as const, en: 'Warning', fa: 'هشدار' },
                      { key: 'danger' as const, en: 'Danger', fa: 'مهم / بحرانی' },
                    ]
                  ).map(tp => (
                    <label key={tp.key} className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="radio"
                        checked={annType === tp.key}
                        onChange={() => setAnnType(tp.key)}
                        className="text-emerald-600"
                      />
                      <span>{lang === 'fa' ? tp.fa : tp.en}</span>
                    </label>
                  ))}
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium"
                >
                  {lang === 'fa' ? 'انتشار اعلان' : 'Publish'}
                </button>
              </div>
            </form>
          </Card>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {announcements.map(ann => (
              <Card key={ann.id} className="flex flex-col justify-between gap-3">
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{ann.title}</h3>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await deleteAnnouncement(ann.id);
                          notify(lang === 'fa' ? 'اعلان حذف شد.' : 'Announcement removed.');
                        } catch (err: any) {
                          notify(
                            err?.message || (lang === 'fa' ? 'حذف اعلان ناموفق بود.' : 'Failed to remove announcement'),
                            'error'
                          );
                        }
                      }}
                      aria-label={t('common.delete')}
                      className="p-1 text-zinc-400 hover:text-rose-500 transition-colors"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                  <p className="text-xs text-zinc-600 dark:text-zinc-400 mt-1.5 leading-relaxed">
                    {ann.message}
                  </p>
                </div>
                <div className="text-xs text-zinc-500 flex items-center justify-between pt-2 border-t border-zinc-200 dark:border-zinc-800">
                  <span>
                    {ann.type === 'danger'
                      ? lang === 'fa'
                        ? 'مهم / بحرانی'
                        : 'Danger'
                      : ann.type === 'warning'
                      ? lang === 'fa'
                        ? 'هشدار'
                        : 'Warning'
                      : lang === 'fa'
                      ? 'اطلاع‌رسانی'
                      : 'Info'}{' '}
                    ·{' '}
                    {ann.groupId === 'all'
                      ? t('common.all')
                      : groups.find(g => String(g.id) === ann.groupId)?.name ||
                        `${lang === 'fa' ? 'گروه' : 'Pool'} #${ann.groupId}`}
                  </span>
                  <span className="tabular-nums">{formatDateTime(ann.createdAt, lang)}</span>
                </div>
              </Card>
            ))}
          </div>
        </div>
      )}

      {activeTab === 'backup' && (
        <Card className="max-w-2xl space-y-5">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {t('settings.tabBackup')}
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1 leading-relaxed">
              {t('settings.backupDesc')}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:flex sm:flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={handleDownloadBackup}
              className="h-9.5 sm:h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors"
            >
              <Download className="w-4 h-4" />
              <span>{t('settings.exportBtn')}</span>
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept="application/json"
              onChange={handleRestoreFile}
              className="hidden"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
              className="h-9.5 sm:h-9 px-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-sm font-medium text-zinc-800 dark:text-zinc-200 inline-flex items-center justify-center gap-2 transition-colors"
            >
              <Upload className="w-4 h-4" />
              <span>{t('settings.restoreBtn')}</span>
            </button>
          </div>
        </Card>
      )}

      {activeTab === 'password' && (
        <div className="space-y-5 max-w-md">
          <Card>
            <form onSubmit={handleChangePassword} className="space-y-4">
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2 pb-3 border-b border-zinc-200 dark:border-zinc-800">
                <KeyRound className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                <span>{t('settings.tabPassword')}</span>
              </h2>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  {lang === 'fa' ? 'رمز عبور فعلی' : 'Current Password'}
                </label>
                <input
                  required
                  type="password"
                  dir="ltr"
                  value={curPass}
                  onChange={e => setCurPass(e.target.value)}
                  className="w-full h-10 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  {lang === 'fa' ? 'رمز عبور جدید' : 'New Password'}
                </label>
                <input
                  required
                  minLength={6}
                  type="password"
                  dir="ltr"
                  value={newPass}
                  onChange={e => setNewPass(e.target.value)}
                  className="w-full h-10 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  {t('auth.confirmPassword')}
                </label>
                <input
                  required
                  minLength={6}
                  type="password"
                  dir="ltr"
                  value={confirmPass}
                  onChange={e => setConfirmPass(e.target.value)}
                  className="w-full h-10 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono"
                />
              </div>

              <button
                type="submit"
                disabled={busy}
                className="h-9 px-5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium"
              >
                {t('common.save')}
              </button>
            </form>
          </Card>

          <Card className="space-y-3">
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {t('settings.logoutOthers')}
            </h3>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
              {t('settings.logoutOthersDesc')}
            </p>
            <button
              type="button"
              disabled={busy}
              onClick={handleLogoutOtherDevices}
              className="h-9 px-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-800 dark:text-zinc-200 text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
            >
              <LogOut className="w-3.5 h-3.5 text-amber-500" />
              <span>{t('settings.logoutOthers')}</span>
            </button>
          </Card>
        </div>
      )}

      <Modal
        isOpen={Boolean(pendingBackup)}
        onClose={() => !busy && setPendingBackup(null)}
        title={t('settings.restoreBtn')}
        maxWidth="md"
        footer={
          pendingBackup ? (
            <div className="grid grid-cols-2 sm:flex sm:items-center sm:justify-end gap-2.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => setPendingBackup(null)}
                className="h-9.5 sm:h-9 px-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-sm font-medium text-zinc-700 dark:text-zinc-300 inline-flex items-center justify-center"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleConfirmRestore}
                className="h-9.5 sm:h-9 px-4 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-60 text-white text-sm font-medium inline-flex items-center justify-center"
              >
                {t('common.confirm')}
              </button>
            </div>
          ) : undefined
        }
      >
        {pendingBackup && (
          <div className="space-y-2 text-sm text-zinc-600 dark:text-zinc-300 leading-relaxed">
            <p className="font-mono text-xs text-zinc-900 dark:text-zinc-100 break-all" dir="ltr">
              {pendingBackup.fileName} ({(pendingBackup.sizeBytes / 1024).toFixed(1)} KB)
            </p>
            <p>
              {lang === 'fa'
                ? 'آیا از بازیابی این فایل بکاپ مطمئن هستید؟ اطلاعات فعلی کاربران، نودها، گروه‌ها و تنظیمات با داده‌های این بکاپ جایگزین می‌شوند.'
                : 'Restore this backup snapshot? Current users, nodes, pools, and settings will be overwritten with the contents of this file.'}
            </p>
          </div>
        )}
      </Modal>
    </div>
  );
}
