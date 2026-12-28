import React, { useEffect, useRef, useState } from 'react';
import { useLanguage } from '../../contexts/LanguageContext';
import { useApp } from '../../contexts/AppContext';
import { useToast } from '../../contexts/ToastContext';
import { Card } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { Select } from '../../components/ui/Select';
import { Checkbox, Field, Input, Textarea } from '../../components/ui/FormField';
import { apiRequest } from '../../lib/api';
import { copyToClipboard } from '../../lib/clipboard';
import { downloadTextFile, formatDateTime } from '../../lib/format';
import { localizeApiError } from '../../lib/errors';
import { Announcement, ControlPlaneKeyInfo, KeyRotationResult } from '../../types';
import {
  Palette,
  AlertTriangle,
  Save,
  Shield,
  Megaphone,
  Trash2,
  Download,
  Upload,
  KeyRound,
  Ban,
  Check,
  Copy,
  RefreshCw,
  LogOut,
  Loader2,
} from 'lucide-react';

type TabKey = 'general' | 'security' | 'announcements' | 'backup' | 'password';

const MAX_BACKUP_BYTES = 5 * 1024 * 1024;

const ACCENTS = [
  { name: 'Emerald', value: '#10b981' },
  { name: 'Blue', value: '#3b82f6' },
  { name: 'Violet', value: '#8b5cf6' },
  { name: 'Rose', value: '#f43f5e' },
  { name: 'Amber', value: '#f59e0b' },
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
  const [defaultMaxConnections, setDefaultMaxConnections] = useState<number>(settings.defaultMaxConnections ?? 2);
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
  const [confirmLogoutOthers, setConfirmLogoutOthers] = useState(false);
  const [confirmDeleteAnnouncement, setConfirmDeleteAnnouncement] = useState<Announcement | null>(null);
  const [pendingBackup, setPendingBackup] = useState<{
    fileName: string;
    sizeBytes: number;
    data: unknown;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [keyCopied, setKeyCopied] = useState(false);
  const [blockIpError, setBlockIpError] = useState('');
  const [annErrors, setAnnErrors] = useState<{ title?: string; message?: string }>({});
  const [annSubmitError, setAnnSubmitError] = useState('');
  const [passErrors, setPassErrors] = useState<{ current?: string; next?: string; confirm?: string }>({});

  const fileInputRef = useRef<HTMLInputElement>(null);
  const keyCopyTimerRef = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(keyCopyTimerRef.current), []);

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
    setDefaultMaxConnections(settings.defaultMaxConnections ?? 2);
    setSshBanner(settings.sshBanner || '');
    setRenewalUrl(settings.renewalUrl || '');
    setAntiBrute(settings.securityAntiBruteforce !== false);
    setDisableRootPass(Boolean(settings.securityDisableRootPassword));
  }, [settings]);

  useEffect(() => {
    if (servers.length === 0) {
      if (blockTargetServer !== '') setBlockTargetServer('');
      return;
    }
    if (!blockTargetServer || !servers.some(s => String(s.id) === blockTargetServer)) {
      setBlockTargetServer(String(servers[0].id));
    }
  }, [servers, blockTargetServer]);

  const errorFallback = (fallbackFa: string, fallbackEn: string, err: any) =>
    localizeApiError(err?.message, err?.status, lang) || (lang === 'fa' ? fallbackFa : fallbackEn);

  const handleSaveGeneral = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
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
      notify(errorFallback('ذخیرهٔ تنظیمات ناموفق بود.', 'Save failed.', err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleApplySecurity = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await applySecurityPolicy(antiBrute, disableRootPass);
      notify(lang === 'fa' ? 'سیاست امنیتی روی تمام نودها اعمال شد.' : 'Security policy applied across nodes.');
    } catch (err: any) {
      notify(errorFallback('اعمال سیاست امنیتی ناموفق بود.', 'Failed to apply policy.', err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleRotateControlKey = async () => {
    if (busy) return;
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
      notify(errorFallback('چرخش کلید ناموفق بود.', 'Key rotation failed.', err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleLogoutOtherDevices = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await logoutAllAdminSessions();
      setConfirmLogoutOthers(false);
      notify(
        lang === 'fa'
          ? 'تمام نشست‌های مدیر در سایر دستگاه‌ها باطل شد.'
          : 'All administrator sessions on other devices have been revoked.'
      );
    } catch (err: any) {
      notify(errorFallback('خروج از سایر دستگاه‌ها ناموفق بود.', 'Failed to revoke sessions.', err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleBlockIp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!blockTargetServer) {
      setBlockIpError(lang === 'fa' ? 'ابتدا یک سرور اضافه کنید.' : 'Add a server first.');
      return;
    }
    if (!blockIpInput.trim()) {
      setBlockIpError(lang === 'fa' ? 'آدرس IP را وارد کنید.' : 'Enter an IP address.');
      return;
    }
    setBlockIpError('');
    setBusy(true);
    try {
      await blockIp(Number(blockTargetServer), blockIpInput.trim());
      setBlockIpInput('');
      notify(lang === 'fa' ? 'آی‌پی با موفقیت مسدود شد.' : 'IP blocked on target node.');
    } catch (err: any) {
      const message = errorFallback('مسدود کردن IP ناموفق بود.', 'Block failed.', err);
      setBlockIpError(message);
      notify(message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const errors: { title?: string; message?: string } = {};
    if (!annTitle.trim()) {
      errors.title = lang === 'fa' ? 'عنوان اعلان را وارد کنید.' : 'Enter an announcement title.';
    }
    if (!annMessage.trim()) {
      errors.message = lang === 'fa' ? 'متن پیام را وارد کنید.' : 'Enter the announcement message.';
    }
    setAnnErrors(errors);
    if (Object.keys(errors).length > 0) {
      document.getElementById(errors.title ? 'ann-title' : 'ann-message')?.focus();
      return;
    }
    setAnnSubmitError('');
    setBusy(true);
    try {
      await createAnnouncement({ title: annTitle.trim(), message: annMessage.trim(), type: annType, groupId: annGroup });
      setAnnTitle('');
      setAnnMessage('');
      setAnnType('info');
      notify(lang === 'fa' ? 'اعلان جدید منتشر شد.' : 'Announcement published.');
    } catch (err: any) {
      const message = errorFallback('انتشار اعلان ناموفق بود.', 'Failed to publish announcement.', err);
      setAnnSubmitError(message);
      notify(message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteAnnouncement = async () => {
    if (!confirmDeleteAnnouncement || busy) return;
    setBusy(true);
    try {
      await deleteAnnouncement(confirmDeleteAnnouncement.id);
      setConfirmDeleteAnnouncement(null);
      notify(lang === 'fa' ? 'اعلان حذف شد.' : 'Announcement removed.');
    } catch (err: any) {
      notify(errorFallback('حذف اعلان ناموفق بود.', 'Failed to remove announcement.', err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadBackup = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const data = await exportBackup();
      downloadTextFile(
        JSON.stringify(data, null, 2),
        `nextshield-backup-${new Date().toISOString().slice(0, 10)}.json`,
        'application/json'
      );
      notify(lang === 'fa' ? 'فایل بکاپ دانلود شد.' : 'Backup downloaded.');
    } catch (err: any) {
      notify(errorFallback('تهیهٔ خروجی بکاپ ناموفق بود.', 'Export failed.', err), 'error');
    } finally {
      setBusy(false);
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
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        notify(
          lang === 'fa'
            ? 'فایل انتخاب‌شده یک فایل JSON معتبر نیست.'
            : 'The selected file is not valid JSON.',
          'error'
        );
        return;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        notify(
          lang === 'fa' ? 'ساختار فایل بکاپ نامعتبر است.' : 'Invalid backup JSON structure.',
          'error'
        );
        return;
      }
      setPendingBackup({ fileName: file.name, sizeBytes: file.size, data: parsed });
    } catch (err: any) {
      notify(
        errorFallback('فایل بکاپ نامعتبر است.', 'Invalid backup file.', err),
        'error'
      );
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleConfirmRestore = async () => {
    if (!pendingBackup || busy) return;
    setBusy(true);
    try {
      const result = await restoreBackup(pendingBackup.data);
      setPendingBackup(null);
      if (result.sync && !result.sync.complete) {
        notify(fa
          ? 'داده‌ها بازیابی شدند. تعداد عملیات در انتظار همگام‌سازی با سرورها ' + result.sync.remaining + ' است.'
          : 'Data restored. Pending server sync operations: ' + result.sync.remaining, 'info');
        return;
      }
      if (result.warnings?.length) {
        notify(fa ? 'بازیابی با هشدار انجام شد. وضعیت سرورها را بررسی کنید.' : 'Restored with warnings. Review server status.', 'info');
        return;
      }
      notify(lang === 'fa' ? 'بکاپ با موفقیت بازیابی شد.' : 'Database backup restored.');
    } catch (err: any) {
      notify(errorFallback('بازیابی بکاپ ناموفق بود.', 'Backup restore failed.', err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleCopyControlKey = async (text: string) => {
    const ok = await copyToClipboard(text);
    if (!ok) {
      notify(
        lang === 'fa'
          ? 'کپی خودکار در این مرورگر پشتیبانی نشد؛ لطفاً دستی کپی کنید.'
          : 'Clipboard access blocked; please copy manually.',
        'error'
      );
      return;
    }
    setKeyCopied(true);
    window.clearTimeout(keyCopyTimerRef.current);
    keyCopyTimerRef.current = window.setTimeout(() => setKeyCopied(false), 1800);
    notify(t('common.copied'));
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const errors: { current?: string; next?: string; confirm?: string } = {};
    if (!curPass) {
      errors.current = lang === 'fa' ? 'رمز عبور فعلی را وارد کنید.' : 'Enter your current password.';
    }
    if (!/^[\x21-\x7e]{6,64}$/.test(newPass)) {
      errors.next =
        lang === 'fa'
          ? 'رمز عبور جدید باید ۶ تا ۶۴ کاراکتر انگلیسی بدون فاصله باشد.'
          : 'New password must be 6–64 visible ASCII characters without spaces.';
    }
    if (confirmPass !== newPass) {
      errors.confirm = lang === 'fa' ? 'تکرار رمز عبور با رمز جدید یکسان نیست.' : 'Passwords do not match.';
    }
    setPassErrors(errors);
    if (Object.keys(errors).length > 0) {
      document
        .getElementById(errors.current ? 'admin-pass-1' : errors.next ? 'admin-pass-2' : 'admin-pass-3')
        ?.focus();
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
      notify(errorFallback('تغییر رمز عبور ناموفق بود.', 'Failed to update password.', err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const fa = lang === 'fa';
  const tabs = [
    { key: 'general', icon: Palette, label: fa ? 'ظاهر و پیش‌فرض‌ها' : 'Appearance & defaults', hint: fa ? 'نام، رنگ، زبان و لینک تمدید' : 'Brand, language and renewal' },
    { key: 'announcements', icon: Megaphone, label: t('settings.tabAnnouncements'), hint: fa ? 'پیام به همه یا یک گروه' : 'Message all users or a group' },
    { key: 'password', icon: KeyRound, label: fa ? 'حساب مدیر' : 'Admin account', hint: fa ? 'رمز عبور و دستگاه‌های دیگر' : 'Password and other devices' },
    { key: 'security', icon: Shield, label: fa ? 'امنیت سرورها' : 'Server security', hint: fa ? 'سیاست دسترسی، کلید و آی‌پی' : 'Access, keys and IP controls' },
    { key: 'backup', icon: Download, label: fa ? 'پشتیبان و بازیابی' : 'Backup & restore', hint: fa ? 'خروجی داده‌ها و بازگردانی' : 'Export and recover data' },
  ] as const;
  const current = tabs.find(tab => tab.key === activeTab)!;
  const dirty = panelName !== settings.panelName || panelNameFa !== settings.panelNameFa ||
    panelSubtitle !== settings.panelSubtitle || panelSubtitleFa !== settings.panelSubtitleFa ||
    primaryColor !== settings.primaryColor || defaultLanguage !== settings.defaultLanguage ||
    defaultMaxConnections !== (settings.defaultMaxConnections ?? 2) || sshBanner !== (settings.sshBanner ?? '') ||
    renewalUrl !== (settings.renewalUrl ?? '');

  return (
    <div className="space-y-5">
      <section className="subscription-banner rounded-2xl p-5 sm:p-6 flex flex-wrap justify-between items-center gap-4">
        <div>
          <h1 className="font-bold text-xl sm:text-2xl">{fa ? 'تنظیمات پنل' : 'Panel settings'}</h1>
          <p className="mt-1 text-sm text-white/85">{current.hint}</p>
        </div>
        {dirty && <span role="status" className="text-sm text-amber-200">{fa ? 'تغییرات ظاهر و پیش‌فرض‌ها ذخیره نشده‌اند' : 'Appearance & defaults has unsaved changes'}</span>}
      </section>
      <div className="grid gap-5 xl:grid-cols-[14rem_minmax(0,1fr)] items-start">
        <nav className="hidden xl:grid gap-1 sticky top-0" aria-label={t('settings.title')}>
          {tabs.map(({key, label, icon: Icon, hint}) => (
            <button type="button" key={key} aria-pressed={key === activeTab} onClick={() => setActiveTab(key)}
              className="text-start rounded-xl flex p-3 gap-3 hover:bg-zinc-100 dark:hover:bg-zinc-800 aria-pressed:bg-emerald-500/10 aria-pressed:text-emerald-800 dark:aria-pressed:text-emerald-300">
              <Icon className="size-5 shrink-0 mt-0.5" />
              <span className="text-sm font-semibold">{label}<span className="block mt-1 text-xs font-normal text-zinc-600 dark:text-zinc-400">{hint}</span></span>
            </button>
          ))}
        </nav>
        <Select wrapperClassName="w-full xl:hidden" className="h-12" value={activeTab} aria-label={t('settings.title')}
          onChange={e => setActiveTab(e.target.value as TabKey)}>
          {tabs.map(tab => <option key={tab.key} value={tab.key}>{tab.label}</option>)}
        </Select>
        <div className="min-w-0">
      {activeTab === 'general' && (
        <Card className="p-4 sm:p-6">
          <form onSubmit={handleSaveGeneral} className="space-y-5">
            <div className="rounded-xl bg-zinc-50 dark:bg-zinc-950 flex flex-wrap items-center gap-3 p-4 border border-zinc-200 dark:border-zinc-800">
              <span className="size-11 grid place-items-center rounded-xl text-white" style={{backgroundColor:primaryColor}}><Shield /></span>
              <div className="min-w-0 flex-1 [overflow-wrap:anywhere]" dir={defaultLanguage === 'fa' ? 'rtl' : 'ltr'}>
                <strong>{defaultLanguage === 'fa' ? panelNameFa || panelName : panelName}</strong>
                <p className="text-sm text-zinc-600 dark:text-zinc-400">{defaultLanguage === 'fa' ? panelSubtitleFa || panelSubtitle : panelSubtitle}</p>
              </div>
              <span className="text-xs text-zinc-600 dark:text-zinc-400">{fa ? 'پیش‌نمایش' : 'Preview'}</span>
            </div>
            <h2 className="font-bold">{fa ? 'نام و ظاهر پنل' : 'Panel branding'}</h2>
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
                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  {ACCENTS.map(c => (
                    <button
                      key={c.value}
                      type="button"
                      aria-label={c.name}
                      aria-pressed={primaryColor === c.value}
                      onClick={() => setPrimaryColor(c.value)}
                      style={{ backgroundColor: c.value }} className={`w-8 h-8 rounded-full transition-transform ${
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

            <h2 className="pt-5 border-t border-zinc-200 dark:border-zinc-800 font-bold">{fa ? 'حساب‌های جدید و تمدید' : 'New accounts and renewal'}</h2>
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
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                {lang === 'fa'
                  ? 'در داشبورد کاربران دکمه «درخواست تمدید / خرید» روی بسته‌های عمومی به این لینک (تلگرام، واتساپ یا درگاه پرداخت) متصل می‌شود.'
                  : 'Shown on the client portal renewal catalog when users request a plan renewal or upgrade.'}
              </p>
            </div>

            <div className="sticky bottom-0 py-3 bg-white dark:bg-zinc-900 border-t border-zinc-200 dark:border-zinc-800">
              <button
                type="submit"
                disabled={busy}
                className="min-h-10 px-5 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-sm font-medium inline-flex items-center gap-2"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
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
              <Shield className="w-4 h-4 text-emerald-800 dark:text-emerald-300" />
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                {t('settings.tabSecurity')}
              </h2>
            </div>

            <div className="divide-y divide-zinc-200 dark:divide-zinc-800">
              <label htmlFor="security-anti-brute" className="py-3.5 flex items-start justify-between gap-4 cursor-pointer">
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-zinc-900 dark:text-zinc-100">{t('security.antiBrute')}</span>
                  <span className="block text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 leading-relaxed">{t('security.antiBruteDesc')}</span>
                </span>
                <Checkbox
                  id="security-anti-brute"
                  checked={antiBrute}
                  disabled={busy}
                  onChange={e => setAntiBrute(e.target.checked)}
                  className="mt-1"
                />
              </label>

              <div className="py-3.5 space-y-2.5">
                <label htmlFor="security-root-pass" className="flex items-start justify-between gap-4 cursor-pointer">
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-zinc-900 dark:text-zinc-100">{t('security.disableRootPass')}</span>
                    <span className="block text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 leading-relaxed">{t('security.disableRootPassDesc')}</span>
                  </span>
                  <Checkbox
                    id="security-root-pass"
                    checked={disableRootPass}
                    disabled={busy}
                    onChange={e => setDisableRootPass(e.target.checked)}
                    className="mt-1"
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
                <span className="text-xs font-medium text-emerald-800 dark:text-emerald-300 shrink-0">
                  {t('common.active')}
                </span>
              </div>
            </div>

            <button
              type="button"
              disabled={busy}
              onClick={handleApplySecurity}
              className="min-h-10 px-5 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-sm font-medium inline-flex items-center gap-2"
            >
              {busy && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{t('security.apply')}</span>
            </button>
          </Card>

          <Card className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-zinc-200 dark:border-zinc-800">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-emerald-800 dark:text-emerald-300" />
                <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  {lang === 'fa' ? 'کلید مدیریت‌شده Ed25519 پنل (اتصال نودها)' : 'Control-Plane Ed25519 SSH Key'}
                </h3>
              </div>
              {controlKey && (
                <span dir="ltr" className="text-xs font-mono text-zinc-500 dark:text-zinc-400">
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
                  onClick={() => void handleCopyControlKey(controlKey.publicKey)}
                  className="h-9 px-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-700 dark:text-zinc-200 text-xs font-medium inline-flex items-center justify-center gap-1.5 shrink-0 transition-colors"
                  title={keyCopied ? t('common.copied') : t('common.copy')}
                >
                  {keyCopied ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{keyCopied ? t('common.copied') : t('common.copy')}</span>
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmRotate(true)}
                className="min-h-10 px-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50 text-zinc-800 dark:text-zinc-200 text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{lang === 'fa' ? 'چرخش کلید Ed25519' : 'Rotate Ed25519 Key'}</span>
              </button>
            </div>
          </Card>

          <Card className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-zinc-200 dark:border-zinc-800">
              <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                {t('security.bannedTitle')}
              </h3>
              <form onSubmit={handleBlockIp} noValidate className="w-full sm:w-auto space-y-2">
                <div className="grid grid-cols-1 sm:flex sm:items-center gap-2">
                  <Select
                    aria-label={t('sessions.node')}
                    value={blockTargetServer}
                    onChange={e => {
                      setBlockTargetServer(e.target.value);
                      setBlockIpError('');
                    }}
                    wrapperClassName="w-full sm:w-auto"
                    className="h-10 sm:h-9 bg-white dark:bg-zinc-950 text-xs"
                  >
                    {servers.length === 0 && (
                      <option value="">{fa ? 'سروری اضافه نشده' : 'No servers added'}</option>
                    )}
                    {servers.map(s => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </Select>
                  <input
                    type="text"
                    aria-label={fa ? 'آدرس IP' : 'IP address'}
                    aria-invalid={Boolean(blockIpError)}
                    aria-describedby={blockIpError ? 'block-ip-error' : undefined}
                    dir="ltr"
                    value={blockIpInput}
                    onChange={e => {
                      setBlockIpInput(e.target.value);
                      if (blockIpError) setBlockIpError('');
                    }}
                    placeholder="203.0.113.45"
                    className="h-10 sm:h-9 sm:w-40 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-lg px-2.5 text-xs font-mono aria-[invalid=true]:border-rose-500"
                  />
                  <button
                    type="submit"
                    disabled={busy}
                    className="min-h-10 px-3.5 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-60 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
                  >
                    {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Ban className="w-3.5 h-3.5" />}
                    <span>{t('security.blockIp')}</span>
                  </button>
                </div>
                {blockIpError && (
                  <p id="block-ip-error" role="alert" className="text-xs text-rose-600 dark:text-rose-400">
                    {blockIpError}
                  </p>
                )}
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
                            className="text-xs font-medium text-emerald-800 dark:text-emerald-300 hover:underline"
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
          <Card className="p-4 sm:p-6">
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2 pb-3 mb-4 border-b border-zinc-200 dark:border-zinc-800">
              <Megaphone className="w-4 h-4 text-emerald-800 dark:text-emerald-300" />
              <span>{t('settings.tabAnnouncements')}</span>
            </h2>

            <form onSubmit={handleCreateAnnouncement} noValidate className="space-y-4">
              {annSubmitError && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-500/30 bg-rose-500/5 p-3 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2 leading-relaxed"
                >
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{annSubmitError}</span>
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <Field htmlFor="ann-title" label={fa ? 'عنوان اعلان' : 'Announcement title'} error={annErrors.title}>
                  <Input
                    id="ann-title"
                    type="text"
                    dir="auto"
                    value={annTitle}
                    aria-invalid={Boolean(annErrors.title)}
                    aria-describedby={annErrors.title ? 'ann-title-error' : undefined}
                    onChange={e => {
                      setAnnTitle(e.target.value);
                      if (annErrors.title) setAnnErrors(prev => ({ ...prev, title: undefined }));
                    }}
                    placeholder={fa ? 'مثلاً به‌روزرسانی سرویس' : 'e.g. Service maintenance notice'}
                  />
                </Field>
                <Field
                  htmlFor="ann-group"
                  label={fa ? 'مخاطبان اعلان' : 'Audience'}
                  hint={fa ? 'همهٔ کاربران یا فقط اعضای یک گروه سرور.' : 'All users, or only members of one server group.'}
                >
                  <Select
                    id="ann-group"
                    wrapperClassName="w-full"
                    className="h-10 bg-white dark:bg-zinc-950"
                    value={annGroup}
                    onChange={e => setAnnGroup(e.target.value)}
                  >
                    <option value="all">{fa ? 'همهٔ کاربران' : 'All users'}</option>
                    {groups.map(g => (
                      <option key={g.id} value={String(g.id)}>{g.name}</option>
                    ))}
                  </Select>
                </Field>
              </div>

              <Field htmlFor="ann-message" label={fa ? 'متن پیام' : 'Message'} error={annErrors.message}>
                <Textarea
                  id="ann-message"
                  rows={3}
                  dir="auto"
                  value={annMessage}
                  aria-invalid={Boolean(annErrors.message)}
                  aria-describedby={annErrors.message ? 'ann-message-error' : undefined}
                  onChange={e => {
                    setAnnMessage(e.target.value);
                    if (annErrors.message) setAnnErrors(prev => ({ ...prev, message: undefined }));
                  }}
                  placeholder={fa ? 'متن پیام برای نمایش در پورتال کاربران...' : 'Message shown in client portal...'}
                />
              </Field>

              <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
                <fieldset className="space-y-1.5">
                  <legend className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    {fa ? 'نوع اعلان' : 'Announcement type'}
                  </legend>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
                    {(
                      [
                        { key: 'info' as const, en: 'Info', fa: 'اطلاع‌رسانی' },
                        { key: 'warning' as const, en: 'Warning', fa: 'هشدار' },
                        { key: 'danger' as const, en: 'Danger', fa: 'مهم / بحرانی' },
                      ]
                    ).map(tp => (
                      <label key={tp.key} className="inline-flex items-center gap-1.5 cursor-pointer min-h-9">
                        <input
                          type="radio"
                          name="announcement-type"
                          checked={annType === tp.key}
                          onChange={() => setAnnType(tp.key)}
                          className="w-4 h-4 accent-emerald-600"
                        />
                        <span className="text-zinc-700 dark:text-zinc-300">{lang === 'fa' ? tp.fa : tp.en}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                <button
                  type="submit"
                  disabled={busy}
                  className="min-h-10 px-4 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-sm font-medium inline-flex items-center justify-center gap-2 shrink-0"
                >
                  {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>{lang === 'fa' ? 'انتشار اعلان' : 'Publish'}</span>
                </button>
              </div>
            </form>
          </Card>

          {announcements.length === 0 ? (
            <Card className="py-8 px-5 text-center">
              <p className="text-sm text-zinc-500 dark:text-zinc-400">
                {fa ? 'هنوز هیچ اعلانی منتشر نشده است.' : 'No announcements have been published yet.'}
              </p>
            </Card>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {announcements.map(ann => (
                <Card key={ann.id} className="flex flex-col justify-between gap-3 min-w-0">
                  <div className="min-w-0">
                    <div className="flex items-start justify-between gap-3">
                      <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 [overflow-wrap:anywhere]">{ann.title}</h3>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteAnnouncement(ann)}
                        aria-label={`${t('common.delete')} ${ann.title}`}
                        title={t('common.delete')}
                        className="w-9 h-9 -mt-1 -me-1 shrink-0 rounded-lg text-zinc-400 hover:text-rose-500 hover:bg-rose-500/10 inline-flex items-center justify-center transition-colors"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                    <p className="text-xs text-zinc-600 dark:text-zinc-400 mt-1.5 leading-relaxed [overflow-wrap:anywhere]">
                      {ann.message}
                    </p>
                  </div>
                  <div className="text-xs text-zinc-500 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 pt-2 border-t border-zinc-200 dark:border-zinc-800">
                    <span className="min-w-0 [overflow-wrap:anywhere]">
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
                    <span className="tabular-nums whitespace-nowrap">{formatDateTime(ann.createdAt, lang)}</span>
                  </div>
                </Card>
              ))}
            </div>
          )}
        </div>
      )}

      {activeTab === 'backup' && (
        <Card className="space-y-5">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {t('settings.tabBackup')}
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1 leading-relaxed">
              {t('settings.backupDesc')}
            </p>
          </div>

          <div className="grid gap-4">
            <div className="bg-zinc-50 dark:bg-zinc-950 rounded-xl p-4 space-y-3">
            <h3 className="font-semibold">{fa ? 'دریافت نسخهٔ پشتیبان' : 'Save a backup'}</h3>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleDownloadBackup()}
              className="h-10 px-4 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors"
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
              <span>{t('settings.exportBtn')}</span>
            </button>

            </div>
            <div className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-4 space-y-3">
            <h3 className="font-semibold">{fa ? 'بازیابی از فایل' : 'Restore from file'}</h3>
            <p className="text-sm leading-6">{fa ? 'پیش از جایگزینی داده‌ها، یک نسخهٔ پشتیبان بگیرید. فایل JSON تا ۵ مگابایت را انتخاب و سپس نتیجه را تأیید کنید.' : 'Back up current data before replacing it. Choose a JSON file up to 5 MB, then review and confirm.'}</p>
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
              className="h-9.5 sm:min-h-10 px-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-sm font-medium text-zinc-800 dark:text-zinc-200 inline-flex items-center justify-center gap-2 transition-colors"
            >
              <Upload className="w-4 h-4" />
              <span>{t('settings.restoreBtn')}</span>
            </button>
            </div>
          </div>
        </Card>
      )}

      {activeTab === 'password' && (
        <div className="space-y-5 max-w-xl">
          <Card>
            <form onSubmit={handleChangePassword} noValidate className="space-y-4">
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2 pb-3 border-b border-zinc-200 dark:border-zinc-800">
                <KeyRound className="w-4 h-4 text-emerald-800 dark:text-emerald-300" />
                <span>{t('settings.tabPassword')}</span>
              </h2>

              <Field htmlFor="admin-pass-1" label={lang === 'fa' ? 'رمز عبور فعلی' : 'Current Password'} error={passErrors.current}>
                <Input
                  id="admin-pass-1"
                  type="password"
                  autoComplete="current-password"
                  dir="ltr"
                  value={curPass}
                  aria-invalid={Boolean(passErrors.current)}
                  aria-describedby={passErrors.current ? 'admin-pass-1-error' : undefined}
                  onChange={e => {
                    setCurPass(e.target.value);
                    if (passErrors.current) setPassErrors(prev => ({ ...prev, current: undefined }));
                  }}
                  className="font-mono"
                />
              </Field>

              <Field
                htmlFor="admin-pass-2"
                label={lang === 'fa' ? 'رمز عبور جدید' : 'New Password'}
                error={passErrors.next}
                hint={
                  passErrors.next
                    ? undefined
                    : lang === 'fa'
                    ? '۶ تا ۶۴ کاراکتر انگلیسی بدون فاصله'
                    : '6–64 visible ASCII characters without spaces'
                }
              >
                <Input
                  id="admin-pass-2"
                  type="password"
                  autoComplete="new-password"
                  dir="ltr"
                  value={newPass}
                  aria-invalid={Boolean(passErrors.next)}
                  aria-describedby={passErrors.next ? 'admin-pass-2-error' : 'admin-pass-2-hint'}
                  onChange={e => {
                    setNewPass(e.target.value);
                    if (passErrors.next) setPassErrors(prev => ({ ...prev, next: undefined }));
                    if (passErrors.confirm) setPassErrors(prev => ({ ...prev, confirm: undefined }));
                  }}
                  className="font-mono"
                />
              </Field>

              <Field htmlFor="admin-pass-3" label={t('auth.confirmPassword')} error={passErrors.confirm}>
                <Input
                  id="admin-pass-3"
                  type="password"
                  autoComplete="new-password"
                  dir="ltr"
                  value={confirmPass}
                  aria-invalid={Boolean(passErrors.confirm)}
                  aria-describedby={passErrors.confirm ? 'admin-pass-3-error' : undefined}
                  onChange={e => {
                    setConfirmPass(e.target.value);
                    if (passErrors.confirm) setPassErrors(prev => ({ ...prev, confirm: undefined }));
                  }}
                  className="font-mono"
                />
              </Field>

              <button
                type="submit"
                disabled={busy}
                className="min-h-10 px-5 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-sm font-medium inline-flex items-center gap-2"
              >
                {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{t('common.save')}</span>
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
              onClick={() => setConfirmLogoutOthers(true)}
              className="min-h-10 px-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50 text-zinc-800 dark:text-zinc-200 text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
            >
              <LogOut className="w-3.5 h-3.5 text-amber-500" />
              <span>{t('settings.logoutOthers')}</span>
            </button>
          </Card>
        </div>
      )}

        </div>
      </div>

      <ConfirmDialog
        isOpen={confirmRotate}
        onClose={() => setConfirmRotate(false)}
        onConfirm={handleRotateControlKey}
        busy={busy}
        title={fa ? 'چرخش کلید مدیریت‌شده Ed25519؟' : 'Rotate the managed Ed25519 key?'}
        confirmLabel={fa ? 'چرخش کلید' : 'Rotate key'}
        tone="danger"
        icon={<RefreshCw className="w-4 h-4" />}
      >
        <p>
          {fa
            ? 'کلید جدید به‌صورت دوفازه ابتدا روی نودهای در دسترس نصب و سپس کلید قبلی حذف می‌شود (نودهای آفلاین پس از آنلاین شدن نیاز به همگام‌سازی دستی کلید خواهند داشت). ادامه می‌دهید؟'
            : 'Two-phase rotation installs the new key on reachable managed nodes before removing the old key (offline nodes will need manual key sync). Proceed?'}
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        isOpen={confirmLogoutOthers}
        onClose={() => setConfirmLogoutOthers(false)}
        onConfirm={handleLogoutOtherDevices}
        busy={busy}
        title={t('settings.logoutOthers')}
        confirmLabel={t('settings.logoutOthers')}
        tone="danger"
        icon={<LogOut className="w-4 h-4" />}
      >
        <p>{t('settings.logoutOthersDesc')}</p>
      </ConfirmDialog>

      <ConfirmDialog
        isOpen={Boolean(confirmDeleteAnnouncement)}
        onClose={() => setConfirmDeleteAnnouncement(null)}
        onConfirm={handleDeleteAnnouncement}
        busy={busy}
        title={fa ? 'حذف اعلان' : 'Delete announcement'}
        confirmLabel={t('common.delete')}
        tone="danger"
        icon={<Trash2 className="w-4 h-4" />}
      >
        {confirmDeleteAnnouncement && (
          <p>
            {fa
              ? `آیا از حذف اعلان «${confirmDeleteAnnouncement.title}» مطمئن هستید؟ این اعلان از پورتال کاربران حذف می‌شود.`
              : `Delete the announcement "${confirmDeleteAnnouncement.title}"? It will be removed from the client portal.`}
          </p>
        )}
      </ConfirmDialog>

      <ConfirmDialog
        isOpen={Boolean(pendingBackup)}
        onClose={() => setPendingBackup(null)}
        onConfirm={handleConfirmRestore}
        busy={busy}
        title={t('settings.restoreBtn')}
        confirmLabel={t('common.confirm')}
        tone="danger"
        icon={<Upload className="w-4 h-4" />}
      >
        {pendingBackup && (
          <div className="space-y-2">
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
      </ConfirmDialog>
    </div>
  );
}
