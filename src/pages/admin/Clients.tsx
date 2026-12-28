import React, { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useLanguage } from '../../contexts/LanguageContext';
import { useApp } from '../../contexts/AppContext';
import { useToast } from '../../contexts/ToastContext';
import { Card } from '../../components/ui/Card';
import { ShareSubscription } from '../../components/ShareSubscription';
import { Modal } from '../../components/ui/Modal';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { Select } from '../../components/ui/Select';
import { Checkbox, Field, FormSection, Input } from '../../components/ui/FormField';
import { BulkUserActionType, ExpiryMode, SubscriptionPlan, UserStatus, VpnUser } from '../../types';
import { copyToClipboard } from '../../lib/clipboard';
import { localizeApiError } from '../../lib/errors';
import {
  buildSshUri,
  buildSubscriptionCard,
  downloadTextFile,
  formatBytes,
  formatDate,
  getDaysRemaining,
} from '../../lib/format';
import QRCode from 'react-qr-code';
import {
  Plus,
  Layers,
  Search,
  Copy,
  QrCode,
  Edit2,
  Trash2,
  Lock,
  Unlock,
  RotateCcw,
  CalendarPlus,
  RefreshCw,
  ShieldAlert,
  Check,
  Download,
  Link2,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  X,
  Sparkles,
  AlertTriangle,
  Loader2,
} from 'lucide-react';

const PAGE_SIZE = 25;

export function AdminClients() {
  const { t, lang } = useLanguage();
  const fa = lang === 'fa';
  const {
    users,
    groups,
    plans,
    servers,
    createUser,
    bulkCreateUsers,
    bulkUserAction,
    updateUser,
    toggleUser,
    resetUserUsage,
    extendUser,
    rotateUserSubToken,
    deleteUser,
  } = useApp();
  const { notify } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();

  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | UserStatus>('all');
  const [poolFilter, setPoolFilter] = useState<string>('all');
  const [page, setPage] = useState(1);

  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [bulkPoolId, setBulkPoolId] = useState<string>('');
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [rowBusyId, setRowBusyId] = useState<number | null>(null);

  const handleExtendUser = async (user: VpnUser) => {
    if (rowBusyId !== null) return;
    setRowBusyId(user.id);
    try {
      await extendUser(user.id, 30);
      notify(lang === 'fa' ? 'اعتبار کاربر ۳۰ روز تمدید شد.' : 'Extended by 30 days.');
    } catch (err: any) {
      notify(localizeApiError(err?.message, undefined, lang), 'error');
    } finally {
      setRowBusyId(null);
    }
  };

  const handleResetUserUsage = async (user: VpnUser) => {
    if (rowBusyId !== null) return;
    setRowBusyId(user.id);
    try {
      await resetUserUsage(user.id);
      notify(lang === 'fa' ? 'حجم مصرفی کاربر صفر شد.' : 'Usage reset to 0.');
    } catch (err: any) {
      notify(localizeApiError(err?.message, undefined, lang), 'error');
    } finally {
      setRowBusyId(null);
    }
  };

  const handleToggleUser = async (user: VpnUser) => {
    if (rowBusyId !== null) return;
    const wasDisabled = user.status === 'disabled';
    setRowBusyId(user.id);
    try {
      await toggleUser(user.id);
      notify(
        wasDisabled
          ? lang === 'fa'
            ? 'کاربر فعال شد.'
            : 'User unlocked.'
          : lang === 'fa'
          ? 'کاربر مسدود شد.'
          : 'User locked.'
      );
    } catch (err: any) {
      notify(localizeApiError(err?.message, undefined, lang), 'error');
    } finally {
      setRowBusyId(null);
    }
  };

  const [isUserModalOpen, setIsUserModalOpen] = useState(false);
  const [isBulkModalOpen, setIsBulkModalOpen] = useState(false);
  const [createdSync, setCreatedSync] = useState<{ syncedCount: number; queuedCount: number } | null>(null);
  const [qrUser, setQrUser] = useState<VpnUser | null>(null);
  const [rotatingSub, setRotatingSub] = useState(false);
  const [confirmDeleteUser, setConfirmDeleteUser] = useState<VpnUser | null>(null);
  const [editingUser, setEditingUser] = useState<VpnUser | null>(null);
  const [expiryDirty, setExpiryDirty] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [formData, setFormData] = useState({
    name: '',
    username: '',
    password: '',
    groupId: '',
    quotaGb: 50,
    expiryMode: 'fixed' as ExpiryMode,
    expiryDays: 30,
    maxConnections: 2,
    enableUdpGw: true,
    note: '',
  });
  const [userErrors, setUserErrors] = useState<
    Partial<Record<'name' | 'username' | 'password' | 'quotaGb' | 'expiryDays' | 'maxConnections', string>>
  >({});
  const [userSubmitError, setUserSubmitError] = useState('');
  const [deletingUserId, setDeletingUserId] = useState<number | null>(null);

  const [bulkForm, setBulkForm] = useState({
    prefix: 'sshuser',
    count: 5,
    groupId: '',
    quotaGb: 50,
    expiryMode: 'first_connect' as ExpiryMode,
    expiryDays: 30,
    maxConnections: 2,
    enableUdpGw: true,
  });
  const [bulkErrors, setBulkErrors] = useState<
    Partial<Record<'prefix' | 'count' | 'quotaGb' | 'expiryDays' | 'maxConnections', string>>
  >({});
  const [bulkSubmitError, setBulkSubmitError] = useState('');
  const [bulkCreated, setBulkCreated] = useState<VpnUser[]>([]);

  // Open modals or apply search via quick-action query params (including Ctrl+K)
  useEffect(() => {
    const action = searchParams.get('action');
    const qParam = searchParams.get('q');
    if (qParam !== null) {
      setQuery(qParam);
      setSearchParams({}, { replace: true });
      return;
    }
    if (action === 'new') {
      openAddModal();
      setSearchParams({}, { replace: true });
    } else if (action === 'bulk') {
      setBulkCreated([]);
      setBulkErrors({});
      setBulkSubmitError('');
      setBulkForm(prev => ({ ...prev, groupId: prev.groupId || String(groups[0]?.id || '') }));
      setIsBulkModalOpen(true);
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, groups]);

  // Reset pagination when filters change
  useEffect(() => {
    setPage(1);
  }, [query, statusFilter, poolFilter]);

  // Keep selectedIds synced with existing users
  useEffect(() => {
    const validIds = new Set(users.map(u => u.id));
    setSelectedIds(prev => prev.filter(id => validIds.has(id)));
  }, [users]);

  const generatePassword = () => {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789@#%-';
    let pass = '';
    for (let i = 0; i < 12; i++) {
      pass += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    setFormData(prev => ({ ...prev, password: pass }));
    setUserErrors(prev => {
      if (!prev.password) return prev;
      const next = { ...prev };
      delete next.password;
      return next;
    });
  };

  const activePlans = useMemo(() => plans.filter(p => p.isActive), [plans]);

  const applyPlanToSingle = (plan: SubscriptionPlan) => {
    setFormData(prev => ({
      ...prev,
      groupId: plan.groupId ? String(plan.groupId) : prev.groupId,
      quotaGb: Number((plan.quotaBytes / (1024 * 1024 * 1024)).toFixed(2)),
      expiryDays: plan.expiryMode === 'unlimited' ? 0 : Math.max(1, plan.expiryDays || 30),
      maxConnections: plan.maxConnections,
      expiryMode: plan.expiryMode,
      enableUdpGw: plan.enableUdpGw,
    }));
  };

  const applyPlanToBulk = (plan: SubscriptionPlan) => {
    setBulkForm(prev => ({
      ...prev,
      groupId: plan.groupId ? String(plan.groupId) : prev.groupId,
      quotaGb: Number((plan.quotaBytes / (1024 * 1024 * 1024)).toFixed(2)),
      expiryDays: plan.expiryMode === 'unlimited' ? 0 : Math.max(1, plan.expiryDays || 30),
      maxConnections: plan.maxConnections,
      expiryMode: plan.expiryMode,
      enableUdpGw: plan.enableUdpGw,
    }));
  };

  const openAddModal = () => {
    setEditingUser(null);
    setExpiryDirty(false);
    setUserErrors({});
    setUserSubmitError('');
    setFormData({
      name: '',
      username: '',
      password: '',
      groupId: String(groups[0]?.id || ''),
      quotaGb: 50,
      expiryMode: 'fixed',
      expiryDays: 30,
      maxConnections: 2,
      enableUdpGw: true,
      note: '',
    });
    setIsUserModalOpen(true);
  };

  const openEditModal = (u: VpnUser) => {
    setEditingUser(u);
    setExpiryDirty(false);
    setUserErrors({});
    setUserSubmitError('');
    const rem = getDaysRemaining(u.expiresAt);
    const daysLeft = u.expiryMode === 'unlimited' ? 30 : rem !== null ? Math.max(1, rem) : Math.max(1, u.expiryDays || 30);
    setFormData({
      name: u.name,
      username: u.username,
      password: u.tunnelPassword || '',
      groupId: u.groupId ? String(u.groupId) : '',
      quotaGb: Number((u.quotaBytes / (1024 * 1024 * 1024)).toFixed(2)),
      expiryMode: u.expiryMode,
      expiryDays: daysLeft,
      maxConnections: u.maxConnections,
      enableUdpGw: u.enableUdpGw,
      note: u.note || '',
    });
    setIsUserModalOpen(true);
  };

  const clearUserError = (
    key: 'name' | 'username' | 'password' | 'quotaGb' | 'expiryDays' | 'maxConnections'
  ) => {
    setUserErrors(prev => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const clearBulkError = (key: 'prefix' | 'count' | 'quotaGb' | 'expiryDays' | 'maxConnections') => {
    setBulkErrors(prev => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const focusById = (id: string) => {
    window.setTimeout(() => document.getElementById(id)?.focus(), 0);
  };

  const validateUserForm = () => {
    const errors: Partial<
      Record<'name' | 'username' | 'password' | 'quotaGb' | 'expiryDays' | 'maxConnections', string>
    > = {};
    if (!formData.name.trim()) {
      errors.name = lang === 'fa' ? 'نام نمایشی کاربر را وارد کنید.' : 'Enter a display name.';
    }
    if (!editingUser) {
      const uname = formData.username.trim().toLowerCase();
      if (!uname) {
        errors.username = lang === 'fa' ? 'نام کاربری لینوکس را وارد کنید.' : 'Enter a Linux username.';
      } else if (!/^[a-z][a-z0-9_-]{2,31}$/.test(uname)) {
        errors.username =
          lang === 'fa'
            ? 'نام کاربری باید با حرف کوچک انگلیسی شروع شود و ۳ تا ۳۲ کاراکتر شامل a-z، ۰-۹، _ یا - باشد.'
            : 'Username must start with a lowercase letter and be 3–32 characters (a-z, 0-9, _, -).';
      }
    }
    const pass = formData.password.trim();
    if (pass && !/^[\x21-\x7e]{4,64}$/.test(pass)) {
      errors.password =
        lang === 'fa'
          ? 'رمز اتصال باید ۴ تا ۶۴ کاراکتر انگلیسی بدون فاصله باشد.'
          : 'Password must be 4–64 visible ASCII characters without spaces.';
    }
    const quota = Number(formData.quotaGb);
    if (!Number.isFinite(quota) || quota < 0 || quota > 1_000_000) {
      errors.quotaGb =
        lang === 'fa'
          ? 'حجم باید عددی بین ۰ (نامحدود) تا ۱٬۰۰۰٬۰۰۰ گیگابایت باشد.'
          : 'Quota must be between 0 (unlimited) and 1,000,000 GB.';
    }
    if (formData.expiryMode !== 'unlimited') {
      const days = Number(formData.expiryDays);
      if (!Number.isInteger(days) || days < 1 || days > 3650) {
        errors.expiryDays =
          lang === 'fa'
            ? 'مدت اعتبار باید عدد صحیح بین ۱ تا ۳۶۵۰ روز باشد.'
            : 'Duration must be a whole number of days between 1 and 3650.';
      }
    }
    const maxConn = Number(formData.maxConnections);
    if (!Number.isInteger(maxConn) || maxConn < 0 || maxConn > 100) {
      errors.maxConnections =
        lang === 'fa'
          ? 'تعداد دستگاه باید عدد صحیح بین ۰ (نامحدود) تا ۱۰۰ باشد.'
          : 'Max devices must be a whole number between 0 (unlimited) and 100.';
    }
    return errors;
  };

  const handleSaveUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const errors = validateUserForm();
    setUserErrors(errors);
    if (Object.keys(errors).length > 0) {
      const firstId = errors.name
        ? 'client-name'
        : errors.username
        ? 'client-username'
        : errors.password
        ? 'client-password'
        : errors.quotaGb
        ? 'client-quota'
        : errors.expiryDays
        ? 'client-expiry-days'
        : 'client-max-connections';
      focusById(firstId);
      return;
    }
    setUserSubmitError('');
    setSubmitting(true);
    try {
      const payload: Record<string, unknown> = {
        name: formData.name.trim(),
        username: formData.username.trim().toLowerCase(),
        password: formData.password.trim(),
        groupId: formData.groupId ? Number(formData.groupId) : null,
        quotaGb: Number(formData.quotaGb),
        expiryMode: formData.expiryMode,
        maxConnections: Number(formData.maxConnections),
        enableUdpGw: formData.enableUdpGw,
        note: formData.note.trim(),
      };
      if (formData.expiryMode === 'unlimited') {
        payload.expiryDays = 0;
      } else if (!editingUser || expiryDirty || editingUser.expiryMode === 'unlimited') {
        payload.expiryDays = Math.max(1, Number(formData.expiryDays) || 30);
      }
      if (editingUser) {
        await updateUser(editingUser.id, payload);
        notify(lang === 'fa' ? 'تغییرات کاربر ذخیره و روی نودها اعمال شد.' : 'User updated and synced.');
      } else {
        const { user, syncedCount, queuedCount } = await createUser(payload);
        setCreatedSync({ syncedCount, queuedCount });
        setQrUser(user);
      }
      setIsUserModalOpen(false);
    } catch (err: any) {
      const raw = String(err?.rawMessage || err?.message || '');
      const message =
        localizeApiError(err?.message, err?.status, lang) ||
        (lang === 'fa' ? 'ذخیرهٔ کاربر ناموفق بود.' : 'Save failed.');
      if (/username/i.test(raw)) {
        setUserErrors(prev => ({ ...prev, username: message }));
        focusById('client-username');
      } else if (/password/i.test(raw)) {
        setUserErrors(prev => ({ ...prev, password: message }));
        focusById('client-password');
      } else if (/quota/i.test(raw)) {
        setUserErrors(prev => ({ ...prev, quotaGb: message }));
        focusById('client-quota');
      } else if (/max connections/i.test(raw)) {
        setUserErrors(prev => ({ ...prev, maxConnections: message }));
        focusById('client-max-connections');
      }
      setUserSubmitError(message);
      notify(message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const validateBulkForm = () => {
    const errors: Partial<
      Record<'prefix' | 'count' | 'quotaGb' | 'expiryDays' | 'maxConnections', string>
    > = {};
    const prefix = bulkForm.prefix.trim().toLowerCase();
    if (!prefix) {
      errors.prefix = lang === 'fa' ? 'پیشوند نام کاربری را وارد کنید.' : 'Enter a username prefix.';
    } else if (!/^[a-z][a-z0-9_-]{0,15}$/.test(prefix)) {
      errors.prefix =
        lang === 'fa'
          ? 'پیشوند باید با حرف کوچک انگلیسی شروع شود و حداکثر ۱۶ کاراکتر شامل a-z، ۰-۹، _ یا - باشد.'
          : 'Prefix must start with a lowercase letter and be up to 16 characters (a-z, 0-9, _, -).';
    }
    const count = Number(bulkForm.count);
    if (!Number.isInteger(count) || count < 1 || count > 50) {
      errors.count = lang === 'fa' ? 'تعداد حساب‌ها باید بین ۱ تا ۵۰ باشد.' : 'Number of accounts must be between 1 and 50.';
    }
    const quota = Number(bulkForm.quotaGb);
    if (!Number.isFinite(quota) || quota < 0 || quota > 1_000_000) {
      errors.quotaGb =
        lang === 'fa'
          ? 'حجم باید عددی بین ۰ (نامحدود) تا ۱٬۰۰۰٬۰۰۰ گیگابایت باشد.'
          : 'Quota must be between 0 (unlimited) and 1,000,000 GB.';
    }
    if (bulkForm.expiryMode !== 'unlimited') {
      const days = Number(bulkForm.expiryDays);
      if (!Number.isInteger(days) || days < 1 || days > 3650) {
        errors.expiryDays =
          lang === 'fa'
            ? 'مدت اعتبار باید عدد صحیح بین ۱ تا ۳۶۵۰ روز باشد.'
            : 'Duration must be a whole number of days between 1 and 3650.';
      }
    }
    const maxConn = Number(bulkForm.maxConnections);
    if (!Number.isInteger(maxConn) || maxConn < 0 || maxConn > 100) {
      errors.maxConnections =
        lang === 'fa'
          ? 'تعداد دستگاه باید عدد صحیح بین ۰ (نامحدود) تا ۱۰۰ باشد.'
          : 'Max devices must be a whole number between 0 (unlimited) and 100.';
    }
    return errors;
  };

  const handleBulkSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const errors = validateBulkForm();
    setBulkErrors(errors);
    if (Object.keys(errors).length > 0) {
      const firstId = errors.prefix
        ? 'bulk-prefix'
        : errors.count
        ? 'bulk-count'
        : errors.quotaGb
        ? 'bulk-quota'
        : errors.expiryDays
        ? 'bulk-expiry-days'
        : 'bulk-max-connections';
      focusById(firstId);
      return;
    }
    setBulkSubmitError('');
    setSubmitting(true);
    try {
      const res = await bulkCreateUsers({
        ...bulkForm,
        prefix: bulkForm.prefix.trim().toLowerCase(),
        expiryDays: bulkForm.expiryMode === 'unlimited' ? 0 : Math.max(1, Number(bulkForm.expiryDays) || 30),
        groupId: bulkForm.groupId ? Number(bulkForm.groupId) : null,
      });
      setBulkCreated(res.users);
      notify(
        lang === 'fa'
          ? `${res.count} کاربر با موفقیت ساخته شد.`
          : `${res.count} accounts created successfully.`
      );
    } catch (err: any) {
      const raw = String(err?.rawMessage || err?.message || '');
      const message =
        localizeApiError(err?.message, err?.status, lang) ||
        (lang === 'fa' ? 'ساخت دسته‌ای کاربران ناموفق بود.' : 'Bulk creation failed.');
      if (/prefix/i.test(raw)) {
        setBulkErrors(prev => ({ ...prev, prefix: message }));
        focusById('bulk-prefix');
      } else if (/quota/i.test(raw)) {
        setBulkErrors(prev => ({ ...prev, quotaGb: message }));
      } else if (/max connections/i.test(raw)) {
        setBulkErrors(prev => ({ ...prev, maxConnections: message }));
      }
      setBulkSubmitError(message);
      notify(message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleExportBulkCsv = () => {
    const header = 'username,password,quotaGb,expiryMode,expiryDays,maxConnections,subUrl';
    const rows = bulkCreated.map(u => {
      const quotaGb = u.quotaBytes > 0 ? (u.quotaBytes / (1024 * 1024 * 1024)).toFixed(2) : 'unlimited';
      const subUrl = `${window.location.origin}/sub/${u.subToken}`;
      return [
        u.username,
        u.tunnelPassword || '',
        quotaGb,
        u.expiryMode,
        u.expiryMode === 'unlimited' ? 'unlimited' : u.expiryDays,
        u.maxConnections > 0 ? u.maxConnections : 'unlimited',
        subUrl,
      ]
        .map(v => `"${String(v).replace(/"/g, '""')}"`)
        .join(',');
    });
    downloadTextFile(
      [header, ...rows].join('\n'),
      `nextshield-accounts-${new Date().toISOString().slice(0, 10)}.csv`,
      'text/csv;charset=utf-8;'
    );
    notify(lang === 'fa' ? 'فایل CSV ذخیره شد.' : 'CSV exported.');
  };

  const runBulkAction = async (
    action: BulkUserActionType,
    extra?: { days?: number; groupId?: number | null }
  ) => {
    if (selectedIds.length === 0 || bulkBusy) return;
    setBulkBusy(true);
    try {
      const res = await bulkUserAction({
        userIds: selectedIds,
        action,
        ...(extra || {}),
      });
      setSelectedIds([]);
      setConfirmBulkDelete(false);
      notify(
        lang === 'fa'
          ? `عملیات گروهی روی ${res.affected} کاربر اجرا و همگام‌سازی شد.`
          : `Bulk action applied to ${res.affected} account(s).`
      );
    } catch (err: any) {
      notify(
        localizeApiError(err?.message, err?.status, lang) ||
          (lang === 'fa' ? 'عملیات گروهی ناموفق بود.' : 'Bulk action failed'),
        'error'
      );
    } finally {
      setBulkBusy(false);
    }
  };

  const handleDeleteUser = async () => {
    if (!confirmDeleteUser || deletingUserId !== null) return;
    setDeletingUserId(confirmDeleteUser.id);
    try {
      await deleteUser(confirmDeleteUser.id);
      setConfirmDeleteUser(null);
      notify(lang === 'fa' ? 'کاربر با موفقیت حذف شد.' : 'User deleted.');
    } catch (err: any) {
      notify(
        localizeApiError(err?.message, err?.status, lang) ||
          (lang === 'fa' ? 'حذف کاربر ناموفق بود.' : 'Delete failed'),
        'error'
      );
    } finally {
      setDeletingUserId(null);
    }
  };

  const handleRotateSub = async (user: VpnUser) => {
    setRotatingSub(true);
    try {
      const res = await rotateUserSubToken(user.id);
      setQrUser(prev => (prev && prev.id === user.id ? { ...prev, subToken: res.subToken } : prev));
      notify(
        lang === 'fa'
          ? 'لینک اشتراک جدید ساخته شد و لینک قبلی بلافاصله باطل شد.'
          : 'Subscription link rotated. Previous link is now revoked.'
      );
    } catch (err: any) {
      notify(
        localizeApiError(err?.message, err?.status, lang) ||
          (lang === 'fa' ? 'تغییر لینک اشتراک ناموفق بود.' : 'Failed to rotate link'),
        'error'
      );
    } finally {
      setRotatingSub(false);
    }
  };

  const getAssignedServers = (u: VpnUser) => {
    const grp = groups.find(g => g.id === u.groupId);
    if (!grp) return [];
    return servers.filter(s => grp.serverIds.includes(s.id));
  };

  const handleCopyText = async (text: string, successMsg?: string) => {
    const ok = await copyToClipboard(text);
    if (ok) {
      notify(successMsg || t('common.copied'));
    } else {
      notify(
        lang === 'fa'
          ? 'کپی خودکار در این مرورگر پشتیبانی نشد؛ لطفاً دستی کپی کنید.'
          : 'Clipboard access blocked; please copy manually.',
        'error'
      );
    }
  };

  const handleCopyCard = (u: VpnUser) => {
    const assigned = getAssignedServers(u);
    const cardText = buildSubscriptionCard(u, assigned, lang);
    void handleCopyText(
      cardText,
      lang === 'fa' ? 'کارت اشتراک در کلیپ‌بورد کپی شد.' : 'Account card copied to clipboard.'
    );
  };

  const filteredUsers = useMemo(() => {
    return users.filter(u => {
      if (statusFilter !== 'all' && u.status !== statusFilter) return false;
      if (poolFilter !== 'all') {
        if (poolFilter === 'unassigned') {
          if (u.groupId !== null) return false;
        } else if (String(u.groupId) !== poolFilter) {
          return false;
        }
      }
      if (query.trim()) {
        const q = query.trim().toLowerCase();
        return (
          u.username.toLowerCase().includes(q) ||
          u.name.toLowerCase().includes(q) ||
          (u.note || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [users, statusFilter, poolFilter, query]);

  const totalPages = Math.max(1, Math.ceil(filteredUsers.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const paginatedUsers = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredUsers.slice(start, start + PAGE_SIZE);
  }, [filteredUsers, safePage]);

  const allVisibleSelected =
    paginatedUsers.length > 0 && paginatedUsers.every(u => selectedIds.includes(u.id));

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      const visibleSet = new Set(paginatedUsers.map(u => u.id));
      setSelectedIds(prev => prev.filter(id => !visibleSet.has(id)));
    } else {
      const next = new Set(selectedIds);
      for (const u of paginatedUsers) next.add(u.id);
      setSelectedIds(Array.from(next));
    }
  };

  const toggleSelectOne = (id: number) => {
    setSelectedIds(prev => (prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]));
  };

  const statusMeta = (status: UserStatus) => {
    switch (status) {
      case 'active':
        return { label: t('common.active'), cls: 'text-emerald-700 dark:text-emerald-400' };
      case 'disabled':
        return { label: t('common.disabled'), cls: 'text-zinc-500 dark:text-zinc-400' };
      case 'expired':
        return { label: t('common.expired'), cls: 'text-rose-700 dark:text-rose-400' };
      case 'quota_exceeded':
        return { label: t('common.quotaExceeded'), cls: 'text-amber-800 dark:text-amber-400' };
    }
  };

  const restrictionLabel = (user: VpnUser) => {
    if (!user.enforcementStatus || user.enforcementStatus === 'confirmed') return null;
    const statusText: Record<string, string> = {
      command_succeeded_stop_unconfirmed:
        lang === 'fa' ? 'قفل اعمال شد؛ توقف انتقال تأیید نشد' : 'Lock applied; transfer stop unconfirmed',
      partial: lang === 'fa' ? 'قفل فقط روی بخشی از نودها اعمال شد' : 'Lock applied on only some nodes',
      queued: lang === 'fa' ? 'قفل در صف / وضعیت نود نامشخص' : 'Lock queued / node status unknown',
      failed: lang === 'fa' ? 'فرمان قفل ناموفق' : 'Lock command failed',
      unknown: lang === 'fa' ? 'وضعیت اعمال قفل نامشخص' : 'Restriction status unknown',
      not_assigned: lang === 'fa' ? 'گروه/نودی اختصاص داده نشده' : 'No nodes assigned',
    };
    const label = statusText[user.enforcementStatus] || statusText.unknown;
    const total = user.enforcementTotalNodes ?? 0;
    const count = user.enforcementConfirmedCount ?? 0;
    if (total > 0 && user.enforcementStatus === 'command_succeeded_stop_unconfirmed') {
      return lang === 'fa'
        ? 'حساب قفل شد. قطع اتصال روی ' + count + ' از ' + total + ' سرور تأیید شد.'
        : 'Account locked. Stop confirmed on ' + count + ' of ' + total + ' servers.';
    }
    const progress = total > 0
      ? (lang === 'fa' ? 'توقف تأییدشده روی ' + count + ' از ' + total + ' سرور' : 'Stop confirmed on ' + count + ' of ' + total)
      : '';
    return [label, progress].filter(Boolean).join(' · ');
  };

  const assigned = qrUser ? getAssignedServers(qrUser) : [];
  const hasServers = groups.some(g => g.id === Number(formData.groupId) && g.serverIds.some(id => servers.some(s => s.id === id)));
  const shareButton = (user: VpnUser) => (
    <button type="button" onClick={() => { setCreatedSync(null); setQrUser(user); }}
      aria-label={t('share.action') + ' · ' + user.username}
      className="inline-flex shrink-0 items-center gap-1.5 h-9 px-3 rounded-lg bg-emerald-700 text-white hover:bg-emerald-800 dark:bg-emerald-300 dark:hover:bg-emerald-200 dark:text-zinc-950 font-semibold text-xs whitespace-nowrap">
      <QrCode className="size-4" />{t('share.action')}
    </button>
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-zinc-950 dark:text-zinc-50">
            {t('clients.title')}
          </h1>
          <p className="text-sm text-zinc-500 dark:text-zinc-400 mt-1">{t('clients.subtitle')}</p>
        </div>
        <div className="grid grid-cols-2 sm:flex sm:items-center gap-2.5 w-full sm:w-auto shrink-0">
          <button
            type="button"
            onClick={() => {
              setBulkCreated([]);
              setBulkErrors({});
              setBulkSubmitError('');
              setBulkForm(prev => ({ ...prev, groupId: prev.groupId || String(groups[0]?.id || '') }));
              setIsBulkModalOpen(true);
            }}
            className="h-9.5 sm:h-9 px-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-zinc-800 dark:text-zinc-200 text-sm font-medium transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap"
          >
            <Layers className="w-4 h-4 text-zinc-500 shrink-0" />
            <span>{t('clients.bulk')}</span>
          </button>
          <button
            type="button"
            onClick={openAddModal}
            className="h-9.5 sm:h-9 px-4 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-medium transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap"
          >
            <Plus className="w-4 h-4 shrink-0" />
            <span>{t('clients.add')}</span>
          </button>
        </div>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 flex-1">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-zinc-400 absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
            <input
              type="text"
              aria-label={t('clients.searchPlaceholder')}
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder={t('clients.searchPlaceholder')}
              className="w-full h-9 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg ps-9 pe-8 text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
            />
            {query && (
              <button
                type="button"
                aria-label={t('common.cancel')}
                onClick={() => setQuery('')}
                className="absolute top-1/2 -translate-y-1/2 end-2.5 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <Select
            aria-label={t('clients.group')}
            value={poolFilter}
            onChange={e => setPoolFilter(e.target.value)}
            wrapperClassName="w-full sm:w-auto sm:min-w-[160px]"
            className="h-9 text-xs font-medium text-zinc-700 dark:text-zinc-200"
          >
            <option value="all">{t('clients.allPools')}</option>
            <option value="unassigned">{lang === 'fa' ? 'بدون گروه' : 'Unassigned'}</option>
            {groups.map(g => (
              <option key={g.id} value={String(g.id)}>
                {g.name}
              </option>
            ))}
          </Select>
        </div>

        <div className="flex items-center gap-1 p-1 rounded-lg bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 overflow-x-auto">
          {(['all', 'active', 'expired', 'quota_exceeded', 'disabled'] as const).map(st => {
            const labelMap = {
              all: t('common.all'),
              active: t('common.active'),
              expired: t('common.expired'),
              quota_exceeded: t('common.quotaExceeded'),
              disabled: t('common.disabled'),
            };
            const active = statusFilter === st;
            return (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-zinc-50 shadow-2xs'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100'
                }`}
              >
                {labelMap[st]}
              </button>
            );
          })}
        </div>
      </div>

      {/* Inline Multi-Select Bulk Action Bar */}
      {selectedIds.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/5 dark:bg-emerald-500/10">
          <div className="flex items-center gap-2.5 text-xs font-medium text-emerald-800 dark:text-emerald-300">
            <span className="font-mono tabular-nums font-bold">{selectedIds.length}</span>
            <span>{t('clients.selectedCount')}</span>
            <button
              type="button"
              onClick={() => setSelectedIds([])}
              className="text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 underline ms-1"
            >
              {t('common.cancel')}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => runBulkAction('extend', { days: 30 })}
              className="h-8 px-2.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-800 dark:text-zinc-200 inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
            >
              <CalendarPlus className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
              <span>{t('clients.bulkExtend')}</span>
            </button>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => runBulkAction('reset_usage')}
              className="h-8 px-2.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-800 dark:text-zinc-200 inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
            >
              <RotateCcw className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
              <span>{t('clients.bulkReset')}</span>
            </button>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => runBulkAction('lock')}
              className="h-8 px-2.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-800 dark:text-zinc-200 inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
            >
              <Lock className="w-3.5 h-3.5 text-amber-800 dark:text-amber-400" />
              <span>{t('clients.bulkLock')}</span>
            </button>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => runBulkAction('unlock')}
              className="h-8 px-2.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-800 dark:text-zinc-200 inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
            >
              <Unlock className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
              <span>{t('clients.bulkUnlock')}</span>
            </button>

            <div className="inline-flex items-center gap-1">
              <Select
                aria-label={t('clients.bulkMovePool')}
                value={bulkPoolId}
                onChange={e => setBulkPoolId(e.target.value)}
                className="h-8 border-zinc-200 dark:border-zinc-700 text-xs text-zinc-800 dark:text-zinc-200"
              >
                <option value="">{t('clients.bulkMovePool')}...</option>
                <option value="none">{lang === 'fa' ? 'بدون گروه' : 'Unassigned'}</option>
                {groups.map(g => (
                  <option key={g.id} value={String(g.id)}>
                    {g.name}
                  </option>
                ))}
              </Select>
              {bulkPoolId && (
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={() =>
                    runBulkAction('change_group', {
                      groupId: bulkPoolId === 'none' ? null : Number(bulkPoolId),
                    }).then(() => setBulkPoolId(''))
                  }
                  className="h-8 px-2.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium whitespace-nowrap"
                >
                  {t('common.confirm')}
                </button>
              )}
            </div>

            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => setConfirmBulkDelete(true)}
              className="h-8 px-2.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{t('clients.bulkDelete')}</span>
            </button>
          </div>
        </div>
      )}

      {/* Users Table (Desktop) & Stacked Cards (Mobile) */}
      <Card className="p-0 overflow-hidden">
        {/* Mobile Stacked Cards */}
        <div className="md:hidden divide-y divide-zinc-200 dark:divide-zinc-800">
          {paginatedUsers.length === 0 ? (
            <div className="px-5 py-12 text-center">
              <p className="text-sm text-zinc-500 dark:text-zinc-400">{t('clients.empty')}</p>
              <button
                type="button"
                onClick={openAddModal}
                className="mt-3 h-9 px-4 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium inline-flex items-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{t('clients.add')}</span>
              </button>
            </div>
          ) : (
            paginatedUsers.map(user => {
              const grp = groups.find(g => g.id === user.groupId);
              const ratio = user.quotaBytes > 0 ? (user.usedBytes || 0) / user.quotaBytes : 0;
              const meta = statusMeta(user.status);
              const isSelected = selectedIds.includes(user.id);
              const isRowBusy = rowBusyId === user.id;
              return (
                <div
                  key={user.id}
                  className={`p-4 space-y-3 ${isSelected ? 'bg-emerald-500/5 dark:bg-emerald-500/10' : ''}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        aria-label={(lang === 'fa' ? 'انتخاب ' : 'Select ') + user.username}
                        checked={isSelected}
                        onChange={() => toggleSelectOne(user.id)}
                        className="w-4 h-4 mt-1 rounded border-zinc-300 dark:border-zinc-700 text-emerald-600 shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="font-medium text-sm text-zinc-950 dark:text-zinc-50 truncate">
                          {user.name}
                        </div>
                        <div className="text-xs text-zinc-500 dark:text-zinc-400 flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-0.5">
                          <span dir="ltr" className="font-mono">
                            {user.username}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{grp?.name || '—'}</span>
                        </div>
                      </div>
                    </div>
                    <div className="text-end shrink-0">
                      <span className={`text-xs font-medium whitespace-nowrap ${meta.cls}`}>
                        {meta.label}
                      </span>
                      {restrictionLabel(user) && (
                        <div className="mt-0.5 max-w-[150px] text-xs leading-5 text-amber-800 dark:text-amber-300 whitespace-normal [overflow-wrap:anywhere]">
                          {restrictionLabel(user)}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-600 dark:text-zinc-400">
                    <span dir="ltr" className="font-mono tabular-nums">
                      {formatBytes(user.usedBytes)} /{' '}
                      {user.quotaBytes > 0 ? formatBytes(user.quotaBytes) : t('common.unlimited')}
                    </span>
                    <span className="tabular-nums">
                      {user.expiryMode === 'unlimited'
                        ? `${t('sub.unlimitedExpiry')} (∞)`
                        : user.expiryMode === 'first_connect' && !user.expiresAt
                        ? `${user.expiryDays} ${t('common.days')}`
                        : formatDate(user.expiresAt, lang)}
                    </span>
                  </div>

                  {user.quotaBytes > 0 && (
                    <div className="w-full h-1.5 bg-zinc-200 dark:bg-zinc-800 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full ${
                          ratio >= 0.9 ? 'bg-rose-600' : ratio >= 0.75 ? 'bg-amber-500' : 'bg-emerald-600'
                        }`}
                        style={{ width: `${Math.min(100, ratio * 100)}%` }}
                      />
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-start gap-1 pt-2 border-t border-zinc-200/70 dark:border-zinc-800/70">
                    {shareButton(user)}
                    {user.expiryMode !== 'unlimited' && (
                      <button
                        type="button"
                        disabled={isRowBusy}
                        onClick={() => void handleExtendUser(user)}
                        className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-zinc-500 hover:text-emerald-600 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 disabled:opacity-50"
                        aria-label={t('clients.extend30')}
                      >
                        <CalendarPlus className="w-4 h-4" />
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={isRowBusy}
                      onClick={() => void handleToggleUser(user)}
                      className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-zinc-500 hover:text-amber-600 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 disabled:opacity-50"
                      aria-label={user.status === 'disabled' ? t('clients.unlock') : t('clients.lock')}
                    >
                      {user.status === 'disabled' ? <Unlock className="w-4 h-4" /> : <Lock className="w-4 h-4" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditModal(user)}
                      className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-zinc-500 hover:bg-zinc-200/70 dark:hover:bg-zinc-800"
                      aria-label={t('common.edit')}
                    >
                      <Edit2 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteUser(user)}
                      className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-rose-500 hover:bg-rose-500/10"
                      aria-label={t('common.delete')}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Desktop Table */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-start border-collapse">
            <thead>
              <tr className="border-b border-zinc-200 dark:border-zinc-800 bg-zinc-100/60 dark:bg-zinc-900/90 text-xs font-medium text-zinc-500 dark:text-zinc-400">
                <th className="ps-4 pe-2 py-3 w-10">
                  <input
                    type="checkbox"
                    aria-label={lang === 'fa' ? 'انتخاب همه' : 'Select all visible'}
                    checked={allVisibleSelected}
                    onChange={toggleSelectAllVisible}
                    className="w-4 h-4 rounded border-zinc-300 dark:border-zinc-700 text-emerald-600 focus:ring-emerald-500"
                  />
                </th>
                <th className="px-3 py-3 text-start">{t('clients.name')}</th>
                <th className="px-3 py-3 text-start whitespace-nowrap">{t('clients.group')}</th>
                <th className="px-3 py-3 text-start">{t('clients.quota').split('(')[0]}</th>
                <th className="px-3 py-3 text-start">{t('clients.expiryMode')}</th>
                <th className="px-3 py-3 text-start">{lang === 'fa' ? 'وضعیت' : 'Status'}</th>
                <th className="px-3 py-3 text-end">{lang === 'fa' ? 'عملیات' : 'Actions'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800 text-sm">
              {paginatedUsers.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-5 py-12 text-center">
                    <p className="text-sm text-zinc-500 dark:text-zinc-400">{t('clients.empty')}</p>
                    <button
                      type="button"
                      onClick={openAddModal}
                      className="mt-3 h-9 px-4 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium inline-flex items-center gap-1.5"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>{t('clients.add')}</span>
                    </button>
                  </td>
                </tr>
              ) : (
                paginatedUsers.map(user => {
                  const grp = groups.find(g => g.id === user.groupId);
                  const ratio = user.quotaBytes > 0 ? user.usedBytes / user.quotaBytes : 0;
                  const meta = statusMeta(user.status);
                  const daysRem = getDaysRemaining(user.expiresAt);
                  const isSelected = selectedIds.includes(user.id);

                  return (
                    <tr
                      key={user.id}
                      className={`transition-colors ${
                        isSelected
                          ? 'bg-emerald-500/5 dark:bg-emerald-500/10'
                          : 'hover:bg-zinc-100/60 dark:hover:bg-zinc-800/40'
                      }`}
                    >
                      <td className="ps-4 pe-2 py-3.5">
                        <input
                          type="checkbox"
                          aria-label={(lang === 'fa' ? 'انتخاب ' : 'Select ') + user.username}
                          checked={isSelected}
                          onChange={() => toggleSelectOne(user.id)}
                          className="w-4 h-4 rounded border-zinc-300 dark:border-zinc-700 text-emerald-600 focus:ring-emerald-500"
                        />
                      </td>

                      <td className="px-3 py-3">
                        <div className="font-medium text-zinc-950 dark:text-zinc-50 truncate max-w-[170px]">{user.name}</div>
                        <div className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 flex items-center gap-1.5 whitespace-nowrap">
                          <span className="font-mono" dir="ltr">{user.username}</span>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">
                            {user.activeSessions || 0}/{user.maxConnections > 0 ? user.maxConnections : '∞'}{' '}
                            {lang === 'fa' ? 'دستگاه' : 'conn'}
                          </span>
                        </div>
                      </td>

                      <td className="px-2.5 py-3 text-zinc-700 dark:text-zinc-300 text-xs whitespace-nowrap max-w-[140px] truncate" title={grp?.name || undefined}>
                        {grp?.name || '—'}
                      </td>

                      <td className="px-2.5 py-3">
                        <div dir="ltr" className="text-xs tabular-nums text-zinc-900 dark:text-zinc-100 inline-block whitespace-nowrap">
                          <span className="font-mono">{formatBytes(user.usedBytes)}</span>
                          {' / '}
                          {user.quotaBytes > 0 ? (
                            <span className="font-mono">{formatBytes(user.quotaBytes)}</span>
                          ) : (
                            <span>{t('common.unlimited')}</span>
                          )}
                        </div>
                        {user.quotaBytes > 0 && (
                          <div className="w-24 h-1.5 bg-zinc-200 dark:bg-zinc-800 rounded-full mt-1.5 overflow-hidden">
                            <div
                              className={`h-full rounded-full ${
                                ratio >= 0.9 ? 'bg-rose-600' : ratio >= 0.75 ? 'bg-amber-500' : 'bg-emerald-600'
                              }`}
                              style={{ width: `${Math.min(100, ratio * 100)}%` }}
                            />
                          </div>
                        )}
                      </td>

                      <td className="px-2.5 py-3 text-xs">
                        <div className="font-medium tabular-nums text-zinc-800 dark:text-zinc-200 whitespace-nowrap">
                          {user.expiryMode === 'unlimited'
                            ? `${t('sub.unlimitedExpiry')} (∞)`
                            : user.expiryMode === 'first_connect' && !user.expiresAt
                            ? `${user.expiryDays} ${t('common.days')} · ${lang === 'fa' ? 'اولین اتصال' : '1st connect'}`
                            : formatDate(user.expiresAt, lang)}
                        </div>
                        {user.expiryMode !== 'unlimited' && daysRem !== null && (
                          <div className="text-zinc-500 dark:text-zinc-400 mt-0.5 tabular-nums whitespace-nowrap">
                            {daysRem > 0
                              ? `${daysRem} ${t('common.days')}`
                              : lang === 'fa'
                              ? 'منقضی شده'
                              : 'Expired'}
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-3.5">
                        <span className={`text-xs font-medium whitespace-nowrap ${meta.cls}`}>{meta.label}</span>
                        {restrictionLabel(user) && (
                          <div className="mt-1 max-w-[190px] text-xs leading-5 text-amber-800 dark:text-amber-300 whitespace-normal [overflow-wrap:anywhere]">
                            {restrictionLabel(user)}
                          </div>
                        )}
                      </td>

                      <td className="px-2.5 py-3">
                        <div className="flex items-center justify-end gap-0.5">
                          {shareButton(user)}
                          <button
                            type="button"
                            disabled={rowBusyId === user.id || user.expiryMode === 'unlimited'}
                            onClick={() => void handleExtendUser(user)}
                            className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-zinc-500 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 disabled:opacity-35 transition-colors"
                            title={
                              user.expiryMode === 'unlimited'
                                ? t('sub.unlimitedExpiry')
                                : t('clients.extend30')
                            }
                            aria-label={t('clients.extend30')}
                          >
                            <CalendarPlus className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            disabled={rowBusyId === user.id}
                            onClick={() => void handleResetUserUsage(user)}
                            className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-zinc-500 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 disabled:opacity-50 transition-colors"
                            title={t('clients.resetUsage')}
                            aria-label={t('clients.resetUsage')}
                          >
                            <RotateCcw className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            disabled={rowBusyId === user.id}
                            onClick={() => void handleToggleUser(user)}
                            className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-zinc-500 hover:text-amber-600 dark:hover:text-amber-400 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 disabled:opacity-50 transition-colors"
                            title={user.status === 'disabled' ? t('clients.unlock') : t('clients.lock')}
                            aria-label={user.status === 'disabled' ? t('clients.unlock') : t('clients.lock')}
                          >
                            {user.status === 'disabled' ? (
                              <Unlock className="w-4 h-4" />
                            ) : (
                              <Lock className="w-4 h-4" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditModal(user)}
                            className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-zinc-500 hover:text-zinc-950 dark:hover:text-zinc-50 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-colors"
                            title={t('common.edit')}
                            aria-label={t('common.edit')}
                          >
                            <Edit2 className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteUser(user)}
                            className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-rose-500 hover:text-rose-600 hover:bg-rose-500/10 transition-colors"
                            title={t('common.delete')}
                            aria-label={t('common.delete')}
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        {filteredUsers.length > PAGE_SIZE && (
          <div className="flex items-center justify-between px-4 py-3 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50 text-xs text-zinc-500 dark:text-zinc-400">
            <span className="tabular-nums font-mono">
              {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, filteredUsers.length)} / {filteredUsers.length}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setPage(p => Math.max(1, p - 1))}
                className="h-8 px-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 disabled:opacity-40 inline-flex items-center gap-1 text-zinc-700 dark:text-zinc-200"
              >
                <ChevronLeft className="w-3.5 h-3.5 rtl:rotate-180" />
                <span>{t('clients.prevPage')}</span>
              </button>
              <span className="font-mono tabular-nums px-1">
                {safePage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                className="h-8 px-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 disabled:opacity-40 inline-flex items-center gap-1 text-zinc-700 dark:text-zinc-200"
              >
                <span>{t('clients.nextPage')}</span>
                <ChevronRight className="w-3.5 h-3.5 rtl:rotate-180" />
              </button>
            </div>
          </div>
        )}
      </Card>

            {/* Single User Create / Edit Modal */}
      <Modal
        isOpen={isUserModalOpen}
        onClose={() => {
          if (!submitting) setIsUserModalOpen(false);
        }}
        title={editingUser ? t('clients.edit') : t('clients.add')}
        subtitle={
          fa
            ? 'مشخصات حساب، دسترسی و محدودیت‌های مصرف را تنظیم کنید.'
            : 'Set account details, access and usage limits.'
        }
        maxWidth="xl"
        footer={
          <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2.5">
            <button
              type="button"
              disabled={submitting}
              onClick={() => setIsUserModalOpen(false)}
              className="h-10 sm:h-9 px-4 sm:min-w-[104px] rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-sm font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-900 disabled:opacity-50 transition-colors inline-flex items-center justify-center"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              form="nextshield-user-form"
              disabled={submitting}
              className="h-10 sm:h-9 px-5 sm:min-w-[132px] rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-colors"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
              <span>{submitting ? (fa ? 'در حال ذخیره...' : 'Saving...') : t('common.save')}</span>
            </button>
          </div>
        }
      >
        <form id="nextshield-user-form" noValidate onSubmit={handleSaveUser} className="space-y-5">
          {userSubmitError && (
            <div
              role="alert"
              className="rounded-xl border border-rose-500/30 bg-rose-500/5 p-3 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2 leading-relaxed"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{userSubmitError}</span>
            </div>
          )}

          {!editingUser && (
            <div className="space-y-2 pb-1">
              <div className="flex items-center justify-between gap-2 text-xs font-medium text-zinc-600 dark:text-zinc-400">
                <span className="inline-flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-emerald-500" />
                  <span>{t('clients.presets')}</span>
                </span>
                <Link
                  to="/admin/plans"
                  onClick={() => setIsUserModalOpen(false)}
                  className="text-emerald-700 dark:text-emerald-400 hover:underline text-[11px]"
                >
                  {t('plans.manage')}
                </Link>
              </div>
              {activePlans.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {activePlans.map(plan => {
                    const planGb = Number((plan.quotaBytes / (1024 * 1024 * 1024)).toFixed(2));
                    const active =
                      formData.quotaGb === planGb &&
                      formData.expiryDays === plan.expiryDays &&
                      formData.expiryMode === plan.expiryMode &&
                      formData.maxConnections === plan.maxConnections;
                    return (
                      <button
                        key={plan.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => applyPlanToSingle(plan)}
                        className={`px-3 py-2.5 rounded-lg border text-xs font-medium transition-colors text-start min-w-0 ${
                          active
                            ? 'border-emerald-500 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                            : 'border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/70 text-zinc-700 dark:text-zinc-300 hover:border-zinc-300 dark:hover:border-zinc-700'
                        }`}
                      >
                        <span className="block truncate">{plan.name}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <FormSection
            title={fa ? '۱. مشخصات حساب' : '1. Account details'}
            description={
              fa
                ? 'نام نمایشی و نام کاربری برای ورود کاربر استفاده می‌شود.'
                : 'The display name and username are used by the account owner to connect.'
            }
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <Field
                htmlFor="client-name"
                label={t('clients.name')}
                error={userErrors.name}
                hint={userErrors.name ? undefined : fa ? 'مثلاً «اشتراک نقره‌ای ۱»' : 'For example, “Client Account 01”'}
              >
                <Input
                  id="client-name"
                  type="text"
                  dir="auto"
                  value={formData.name}
                  aria-invalid={Boolean(userErrors.name)}
                  aria-describedby={userErrors.name ? 'client-name-error' : 'client-name-hint'}
                  onChange={e => {
                    setFormData(prev => ({ ...prev, name: e.target.value }));
                    clearUserError('name');
                  }}
                  placeholder={fa ? 'مثلاً اشتراک نقره‌ای ۱' : 'e.g. Client Account 01'}
                />
              </Field>

              <Field
                htmlFor="client-username"
                label={t('clients.username')}
                error={userErrors.username}
                hint={
                  editingUser
                    ? fa
                      ? 'نام کاربری لینوکس بعد از ساخت قابل تغییر نیست.'
                      : 'The Linux username cannot be changed after creation.'
                    : userErrors.username
                    ? undefined
                    : fa
                    ? 'با حرف کوچک انگلیسی شروع شود؛ ۳ تا ۳۲ کاراکتر شامل a-z، ۰-۹، _ یا -'
                    : 'Starts with a lowercase letter; 3–32 characters (a-z, 0-9, _, -)'
                }
              >
                <Input
                  id="client-username"
                  disabled={Boolean(editingUser)}
                  type="text"
                  dir="ltr"
                  value={formData.username}
                  aria-invalid={Boolean(userErrors.username)}
                  aria-describedby={userErrors.username ? 'client-username-error' : 'client-username-hint'}
                  onChange={e => {
                    setFormData(prev => ({ ...prev, username: e.target.value.toLowerCase() }));
                    clearUserError('username');
                  }}
                  placeholder="vpn_user01"
                  className="font-mono"
                />
              </Field>
            </div>

            <Field
              htmlFor="client-password"
              label={t('clients.password')}
              error={userErrors.password}
              hint={
                userErrors.password
                  ? undefined
                  : editingUser
                  ? fa
                    ? 'برای حفظ رمز فعلی، این کادر را خالی بگذارید.'
                    : 'Leave blank to keep the current password.'
                  : fa
                  ? 'اختیاری؛ اگر خالی بگذارید به‌صورت خودکار ساخته می‌شود.'
                  : 'Optional; leave blank to auto-generate.'
              }
            >
              <div className="flex flex-col sm:flex-row gap-2">
                <Input
                  id="client-password"
                  type="text"
                  dir={formData.password ? 'ltr' : 'auto'}
                  value={formData.password}
                  aria-invalid={Boolean(userErrors.password)}
                  aria-describedby={userErrors.password ? 'client-password-error' : 'client-password-hint'}
                  onChange={e => {
                    setFormData(prev => ({ ...prev, password: e.target.value }));
                    clearUserError('password');
                  }}
                  placeholder={editingUser ? (fa ? 'خالی = بدون تغییر رمز' : 'Leave blank to keep current') : fa ? 'خالی بگذارید تا خودکار ساخته شود' : 'Leave empty to auto-generate'}
                  className={formData.password ? 'font-mono' : ''}
                />
                <button
                  type="button"
                  onClick={generatePassword}
                  className="h-10 px-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center justify-center gap-1.5 shrink-0 transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>{t('clients.password.generate')}</span>
                </button>
              </div>
            </Field>
          </FormSection>

          <FormSection
            title={fa ? '۲. دسترسی و محدودیت‌ها' : '2. Access and limits'}
            description={
              fa
                ? 'گروه سرورها تعیین می‌کند کاربر به کدام سرورها وصل شود. مقدار ۰ در حجم یا تعداد دستگاه یعنی نامحدود.'
                : 'The server group decides which servers the user can reach. Zero for quota or devices means unlimited.'
            }
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <Field
                htmlFor="client-group"
                label={t('clients.group')}
                hint={
                  fa
                    ? 'سرورهای عضو این گروه در اختیار کاربر قرار می‌گیرند.'
                    : 'Servers in this group become available to the user.'
                }
              >
                <Select
                  id="client-group"
                  wrapperClassName="w-full"
                  className="h-10"
                  value={formData.groupId}
                  onChange={e => setFormData(prev => ({ ...prev, groupId: e.target.value }))}
                >
                  <option value="">{fa ? 'بدون گروه' : 'Unassigned'}</option>
                  {groups.map(g => (
                    <option key={g.id} value={g.id}>
                      {g.name} ({g.serverIds.length})
                    </option>
                  ))}
                </Select>
              </Field>

              <Field
                htmlFor="client-expiry-mode"
                label={t('clients.expiryMode')}
                hint={
                  formData.expiryMode === 'unlimited'
                    ? fa
                      ? 'این حساب هیچ تاریخ انقضایی ندارد.'
                      : 'This account never expires.'
                    : formData.expiryMode === 'first_connect'
                    ? fa
                      ? 'شمارش مدت اعتبار از اولین اتصال کاربر شروع می‌شود.'
                      : 'The validity countdown starts on the user’s first connection.'
                    : fa
                    ? 'شمارش مدت اعتبار از زمان فعال‌سازی حساب شروع می‌شود.'
                    : 'The validity countdown starts when the account is activated.'
                }
              >
                <Select
                  id="client-expiry-mode"
                  wrapperClassName="w-full"
                  className="h-10"
                  value={formData.expiryMode}
                  onChange={e => {
                    const nextMode = e.target.value as ExpiryMode;
                    setFormData(prev => ({
                      ...prev,
                      expiryMode: nextMode,
                      expiryDays: nextMode === 'unlimited' ? 0 : Math.max(1, prev.expiryDays || 30),
                    }));
                    clearUserError('expiryDays');
                    if (editingUser && nextMode !== editingUser.expiryMode) {
                      setExpiryDirty(true);
                    }
                  }}
                >
                  <option value="fixed">{t('clients.expiryFixed')}</option>
                  <option value="first_connect">{t('clients.expiryFirstConnect')}</option>
                  <option value="unlimited">{t('clients.expiryUnlimited')}</option>
                </Select>
              </Field>
            </div>

            {!hasServers && (
              <p role="status" className="text-xs leading-relaxed text-amber-800 dark:text-amber-300">
                {lang === 'fa' ? 'بدون گروه دارای سرور، حساب ساخته می‌شود اما امکان اتصال ندارد.' : 'Without a group containing servers, this account cannot connect.'}{' '}
                <Link to="/admin/groups" target="_blank" rel="noreferrer" className="underline font-medium">
                  {t('nav.groups')}
                </Link>
              </p>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 items-start">
              <Field
                htmlFor="client-quota"
                label={t('clients.quota')}
                error={userErrors.quotaGb}
                hint={
                  userErrors.quotaGb
                    ? undefined
                    : Number(formData.quotaGb) === 0
                    ? fa
                      ? '۰ = حجم نامحدود'
                      : '0 = unlimited data'
                    : fa
                    ? '۰ = نامحدود'
                    : '0 = unlimited'
                }
              >
                <Input
                  id="client-quota"
                  min={0}
                  step="any"
                  type="number"
                  dir="ltr"
                  value={formData.quotaGb}
                  aria-invalid={Boolean(userErrors.quotaGb)}
                  aria-describedby={userErrors.quotaGb ? 'client-quota-error' : 'client-quota-hint'}
                  onChange={e => {
                    setFormData(prev => ({ ...prev, quotaGb: Number(e.target.value) }));
                    clearUserError('quotaGb');
                  }}
                  className="font-mono tabular-nums"
                />
              </Field>

              <Field
                htmlFor="client-expiry-days"
                label={t('clients.expiresDays')}
                error={userErrors.expiryDays}
                hint={
                  formData.expiryMode === 'unlimited'
                    ? fa
                      ? 'برای حساب بدون انقضا لازم نیست.'
                      : 'Not needed for an unlimited account.'
                    : undefined
                }
              >
                <Input
                  id="client-expiry-days"
                  disabled={formData.expiryMode === 'unlimited'}
                  min={formData.expiryMode === 'unlimited' ? 0 : 1}
                  max={3650}
                  type="number"
                  dir="ltr"
                  placeholder={formData.expiryMode === 'unlimited' ? '∞' : '30'}
                  value={formData.expiryMode === 'unlimited' ? '' : formData.expiryDays}
                  aria-invalid={Boolean(userErrors.expiryDays)}
                  aria-describedby={
                    userErrors.expiryDays
                      ? 'client-expiry-days-error'
                      : formData.expiryMode === 'unlimited'
                      ? 'client-expiry-days-hint'
                      : undefined
                  }
                  onChange={e => {
                    setFormData(prev => ({ ...prev, expiryDays: Number(e.target.value) }));
                    setExpiryDirty(true);
                    clearUserError('expiryDays');
                  }}
                  className="font-mono tabular-nums"
                />
              </Field>

              <Field
                htmlFor="client-max-connections"
                label={t('clients.connections')}
                error={userErrors.maxConnections}
                hint={
                  userErrors.maxConnections
                    ? undefined
                    : Number(formData.maxConnections) === 0
                    ? fa
                      ? '۰ = تعداد دستگاه نامحدود'
                      : '0 = unlimited devices'
                    : fa
                    ? '۰ = نامحدود'
                    : '0 = unlimited'
                }
              >
                <Input
                  id="client-max-connections"
                  min={0}
                  max={100}
                  type="number"
                  dir="ltr"
                  value={formData.maxConnections}
                  aria-invalid={Boolean(userErrors.maxConnections)}
                  aria-describedby={
                    userErrors.maxConnections ? 'client-max-connections-error' : 'client-max-connections-hint'
                  }
                  onChange={e => {
                    setFormData(prev => ({ ...prev, maxConnections: Number(e.target.value) }));
                    clearUserError('maxConnections');
                  }}
                  className="font-mono tabular-nums"
                />
              </Field>
            </div>
          </FormSection>

          <details className="rounded-xl border border-zinc-200 dark:border-zinc-800 group">
            <summary className="flex items-center justify-between gap-2 px-3.5 py-3 cursor-pointer list-none [&::-webkit-details-marker]:hidden text-xs font-semibold text-zinc-700 dark:text-zinc-300">
              <span>
                {fa ? 'گزینه‌های اضافی (UDP و یادداشت داخلی)' : 'Additional options (UDP and internal note)'}
                <span className="ms-2 font-normal text-zinc-500 dark:text-zinc-400">
                  · {formData.enableUdpGw ? (fa ? 'UDPGW فعال' : 'UDPGW on') : fa ? 'UDPGW خاموش' : 'UDPGW off'}
                </span>
              </span>
              <ChevronDown className="w-4 h-4 text-zinc-400 transition-transform group-open:rotate-180 shrink-0" />
            </summary>
            <div className="px-3.5 pb-3.5 pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-3.5">
              <label htmlFor="client-udp" className="flex items-start gap-2.5 cursor-pointer">
                <Checkbox
                  id="client-udp"
                  checked={formData.enableUdpGw}
                  onChange={e => setFormData(prev => ({ ...prev, enableUdpGw: e.target.checked }))}
                  className="mt-0.5"
                />
                <span className="text-xs text-zinc-700 dark:text-zinc-300 leading-relaxed">
                  {t('clients.udp')}
                  <span className="block text-zinc-500 dark:text-zinc-400 mt-0.5">
                    {fa
                      ? 'برای تماس صوتی و بازی در برنامه‌های سازگار روی سرورهایی که UDPGW دارند.'
                      : 'For voice calls and games in supported apps on servers that offer UDPGW.'}
                  </span>
                </span>
              </label>

              <Field
                htmlFor="client-note"
                label={t('clients.note')}
                hint={fa ? 'فقط برای مدیران نمایش داده می‌شود و برای کاربر ارسال نمی‌شود.' : 'Visible to administrators only; never sent to the user.'}
              >
                <Input
                  id="client-note"
                  type="text"
                  dir="auto"
                  value={formData.note}
                  aria-describedby="client-note-hint"
                  onChange={e => setFormData(prev => ({ ...prev, note: e.target.value }))}
                />
              </Field>
            </div>
          </details>

          <div className="flex items-start gap-2.5 p-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
            <ShieldAlert className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
            <span>
              {lang === 'fa' ? (
                <>
                  تمام کاربران با پوسته محدود{' '}
                  <code dir="ltr" className="inline-block font-mono px-1 py-0.5 rounded bg-zinc-200/70 dark:bg-zinc-800">
                    /usr/sbin/nologin
                  </code>{' '}
                  ساخته می‌شوند و هیچ دسترسی ترمینالی به سرور ندارند.
                </>
              ) : (
                <>
                  Accounts are locked to{' '}
                  <code dir="ltr" className="inline-block font-mono px-1 py-0.5 rounded bg-zinc-200/70 dark:bg-zinc-800">
                    /usr/sbin/nologin
                  </code>{' '}
                  with zero interactive shell access.
                </>
              )}
            </span>
          </div>
        </form>
      </Modal>

      {/* Bulk Create Modal */}
      <Modal
        isOpen={isBulkModalOpen}
        onClose={() => {
          if (!submitting) setIsBulkModalOpen(false);
        }}
        title={t('clients.bulkTitle')}
        subtitle={
          fa
            ? 'چند حساب را یک‌جا با محدودیت‌های یکسان بسازید.'
            : 'Create several accounts at once with the same limits.'
        }
        maxWidth="xl"
        footer={
          bulkCreated.length > 0 ? (
            <div className="flex flex-col-reverse sm:flex-row sm:flex-wrap sm:items-center sm:justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setIsBulkModalOpen(false)}
                className="h-10 sm:h-9 px-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-sm font-medium text-zinc-700 dark:text-zinc-300 inline-flex items-center justify-center"
              >
                {t('common.close')}
              </button>
              <button
                type="button"
                onClick={handleExportBulkCsv}
                className="h-10 sm:h-9 px-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-zinc-800 dark:text-zinc-200 text-sm font-medium inline-flex items-center justify-center gap-1.5"
              >
                <Download className="w-4 h-4" />
                <span>{t('clients.exportCsv')}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const lines = bulkCreated.map(u => `${u.username}:${u.tunnelPassword}`).join('\n');
                  void handleCopyText(
                    lines,
                    lang === 'fa' ? 'لیست همه اکانت‌ها کپی شد.' : 'All credentials copied.'
                  );
                }}
                className="h-10 sm:h-9 px-5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5"
              >
                <Copy className="w-4 h-4" />
                <span>{t('common.copy')}</span>
              </button>
            </div>
          ) : (
            <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2.5">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setIsBulkModalOpen(false)}
                className="h-10 sm:h-9 px-4 sm:min-w-[104px] rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-sm font-medium text-zinc-700 dark:text-zinc-300 disabled:opacity-50 inline-flex items-center justify-center"
              >
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                form="nextshield-bulk-form"
                disabled={submitting}
                className="h-10 sm:h-9 px-5 sm:min-w-[132px] rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5"
              >
                {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Layers className="w-4 h-4" />}
                <span>{submitting ? (fa ? 'در حال ساخت...' : 'Creating...') : t('clients.bulk')}</span>
              </button>
            </div>
          )
        }
      >
        {bulkCreated.length > 0 ? (
          <div className="space-y-4">
            <div>
              <p className="text-sm text-emerald-700 dark:text-emerald-400 font-semibold">
                {t('clients.bulkSuccess')}
              </p>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1 leading-relaxed">
                {fa
                  ? 'این اطلاعات فقط تا بستن این پنجره نمایش داده می‌شوند؛ پیش از بستن، آن‌ها را کپی یا خروجی CSV بگیرید.'
                  : 'These credentials are only shown until you close this window. Copy them or export the CSV before closing.'}
              </p>
            </div>
            <div
              className="max-h-72 overflow-y-auto rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 p-3 font-mono text-xs space-y-1.5"
              dir="ltr"
            >
              {bulkCreated.map(u => (
                <div
                  key={u.id}
                  className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-1.5 border-b border-zinc-200/60 dark:border-zinc-800/60 last:border-0"
                >
                  <span className="break-all">{u.username}</span>
                  <span className="text-emerald-700 dark:text-emerald-400 break-all">{u.tunnelPassword}</span>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <form id="nextshield-bulk-form" noValidate onSubmit={handleBulkSubmit} className="space-y-5">
            {bulkSubmitError && (
              <div
                role="alert"
                className="rounded-xl border border-rose-500/30 bg-rose-500/5 p-3 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2 leading-relaxed"
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{bulkSubmitError}</span>
              </div>
            )}

            {activePlans.length > 0 && (
              <div className="space-y-2 pb-1">
                <div className="flex items-center justify-between gap-2 text-xs font-medium text-zinc-600 dark:text-zinc-400">
                  <span className="inline-flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-emerald-500" />
                    <span>{t('clients.presets')}</span>
                  </span>
                  <Link
                    to="/admin/plans"
                    onClick={() => setIsBulkModalOpen(false)}
                    className="text-emerald-700 dark:text-emerald-400 hover:underline text-[11px]"
                  >
                    {t('plans.manage')}
                  </Link>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {activePlans.map(plan => {
                    const planGb = Number((plan.quotaBytes / (1024 * 1024 * 1024)).toFixed(2));
                    const active =
                      bulkForm.quotaGb === planGb &&
                      bulkForm.expiryDays === plan.expiryDays &&
                      bulkForm.expiryMode === plan.expiryMode &&
                      bulkForm.maxConnections === plan.maxConnections;
                    return (
                      <button
                        key={plan.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => applyPlanToBulk(plan)}
                        className={`px-3 py-2.5 rounded-lg border text-xs font-medium transition-colors text-start min-w-0 ${
                          active
                            ? 'border-emerald-500 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                            : 'border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/70 text-zinc-700 dark:text-zinc-300 hover:border-zinc-300 dark:hover:border-zinc-700'
                        }`}
                      >
                        <span className="block truncate">{plan.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <FormSection
              title={fa ? '۱. نام‌گذاری و تعداد' : '1. Naming and count'}
              description={
                fa
                  ? 'نام کاربری هر حساب از پیشوند به‌همراه یک شناسهٔ یکتا ساخته می‌شود.'
                  : 'Each username is built from the prefix plus a unique suffix.'
              }
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <Field
                  htmlFor="bulk-prefix"
                  label={t('clients.bulkPrefix')}
                  error={bulkErrors.prefix}
                  hint={
                    bulkErrors.prefix
                      ? undefined
                      : fa
                      ? 'فقط حروف کوچک انگلیسی، عدد، _ یا -؛ حداکثر ۱۶ کاراکتر'
                      : 'Lowercase English letters, digits, _ or -; up to 16 characters'
                  }
                >
                  <Input
                    id="bulk-prefix"
                    type="text"
                    dir="ltr"
                    maxLength={16}
                    value={bulkForm.prefix}
                    aria-invalid={Boolean(bulkErrors.prefix)}
                    aria-describedby={bulkErrors.prefix ? 'bulk-prefix-error' : 'bulk-prefix-hint'}
                    onChange={e => {
                      setBulkForm(prev => ({ ...prev, prefix: e.target.value.toLowerCase() }));
                      clearBulkError('prefix');
                    }}
                    className="font-mono"
                  />
                </Field>
                <Field
                  htmlFor="bulk-count"
                  label={t('clients.bulkCount')}
                  error={bulkErrors.count}
                  hint={bulkErrors.count ? undefined : fa ? 'بین ۱ تا ۵۰ حساب' : 'Between 1 and 50 accounts'}
                >
                  <Input
                    id="bulk-count"
                    min={1}
                    max={50}
                    type="number"
                    dir="ltr"
                    value={bulkForm.count}
                    aria-invalid={Boolean(bulkErrors.count)}
                    aria-describedby={bulkErrors.count ? 'bulk-count-error' : 'bulk-count-hint'}
                    onChange={e => {
                      setBulkForm(prev => ({ ...prev, count: Number(e.target.value) }));
                      clearBulkError('count');
                    }}
                    className="font-mono tabular-nums"
                  />
                </Field>
              </div>
            </FormSection>

            <FormSection
              title={fa ? '۲. دسترسی و محدودیت‌ها' : '2. Access and limits'}
              description={
                fa
                  ? 'همهٔ حساب‌های این دسته تنظیمات گروه، حجم، اعتبار و دستگاه یکسانی می‌گیرند. مقدار ۰ یعنی نامحدود.'
                  : 'All accounts in this batch share the same group, quota, validity and device limit. Zero means unlimited.'
              }
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <Field htmlFor="bulk-group" label={t('clients.group')}>
                  <Select
                    id="bulk-group"
                    wrapperClassName="w-full"
                    className="h-10"
                    value={bulkForm.groupId}
                    onChange={e => setBulkForm(prev => ({ ...prev, groupId: e.target.value }))}
                  >
                    <option value="">{fa ? 'بدون گروه' : 'Unassigned'}</option>
                    {groups.map(g => (
                      <option key={g.id} value={g.id}>{g.name}</option>
                    ))}
                  </Select>
                </Field>
                <Field
                  htmlFor="bulk-expiry-mode"
                  label={t('clients.expiryMode')}
                  hint={
                    bulkForm.expiryMode === 'unlimited'
                      ? fa
                        ? 'این حساب‌ها هیچ تاریخ انقضایی ندارند.'
                        : 'These accounts never expire.'
                      : bulkForm.expiryMode === 'first_connect'
                      ? fa
                        ? 'شمارش اعتبار از اولین اتصال هر کاربر شروع می‌شود.'
                        : 'Validity starts on each user’s first connection.'
                      : fa
                      ? 'شمارش اعتبار از زمان ساخت حساب‌ها شروع می‌شود.'
                      : 'Validity starts when the accounts are created.'
                  }
                >
                  <Select
                    id="bulk-expiry-mode"
                    wrapperClassName="w-full"
                    className="h-10"
                    value={bulkForm.expiryMode}
                    onChange={e => {
                      const nextMode = e.target.value as ExpiryMode;
                      setBulkForm(prev => ({
                        ...prev,
                        expiryMode: nextMode,
                        expiryDays: nextMode === 'unlimited' ? 0 : Math.max(1, prev.expiryDays || 30),
                      }));
                      clearBulkError('expiryDays');
                    }}
                  >
                    <option value="first_connect">{t('clients.expiryFirstConnect')}</option>
                    <option value="fixed">{t('clients.expiryFixed')}</option>
                    <option value="unlimited">{t('clients.expiryUnlimited')}</option>
                  </Select>
                </Field>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 items-start">
                <Field
                  htmlFor="bulk-quota"
                  label={t('clients.quota')}
                  error={bulkErrors.quotaGb}
                  hint={
                    bulkErrors.quotaGb
                      ? undefined
                      : Number(bulkForm.quotaGb) === 0
                      ? fa
                        ? '۰ = حجم نامحدود'
                        : '0 = unlimited data'
                      : fa
                      ? '۰ = نامحدود'
                      : '0 = unlimited'
                  }
                >
                  <Input
                    id="bulk-quota"
                    min={0}
                    step="any"
                    type="number"
                    dir="ltr"
                    value={bulkForm.quotaGb}
                    aria-invalid={Boolean(bulkErrors.quotaGb)}
                    aria-describedby={bulkErrors.quotaGb ? 'bulk-quota-error' : 'bulk-quota-hint'}
                    onChange={e => {
                      setBulkForm(prev => ({ ...prev, quotaGb: Number(e.target.value) }));
                      clearBulkError('quotaGb');
                    }}
                    className="font-mono tabular-nums"
                  />
                </Field>
                <Field
                  htmlFor="bulk-expiry-days"
                  label={t('clients.expiresDays')}
                  error={bulkErrors.expiryDays}
                  hint={
                    bulkForm.expiryMode === 'unlimited'
                      ? fa
                        ? 'برای حساب بدون انقضا لازم نیست.'
                        : 'Not needed for unlimited accounts.'
                      : undefined
                  }
                >
                  <Input
                    id="bulk-expiry-days"
                    disabled={bulkForm.expiryMode === 'unlimited'}
                    min={bulkForm.expiryMode === 'unlimited' ? 0 : 1}
                    max={3650}
                    type="number"
                    dir="ltr"
                    placeholder={bulkForm.expiryMode === 'unlimited' ? '∞' : '30'}
                    value={bulkForm.expiryMode === 'unlimited' ? '' : bulkForm.expiryDays}
                    aria-invalid={Boolean(bulkErrors.expiryDays)}
                    aria-describedby={
                      bulkErrors.expiryDays
                        ? 'bulk-expiry-days-error'
                        : bulkForm.expiryMode === 'unlimited'
                        ? 'bulk-expiry-days-hint'
                        : undefined
                    }
                    onChange={e => {
                      setBulkForm(prev => ({ ...prev, expiryDays: Number(e.target.value) }));
                      clearBulkError('expiryDays');
                    }}
                    className="font-mono tabular-nums"
                  />
                </Field>
                <Field
                  htmlFor="bulk-max-connections"
                  label={t('clients.connections')}
                  error={bulkErrors.maxConnections}
                  hint={
                    bulkErrors.maxConnections
                      ? undefined
                      : Number(bulkForm.maxConnections) === 0
                      ? fa
                        ? '۰ = تعداد دستگاه نامحدود'
                        : '0 = unlimited devices'
                      : fa
                      ? '۰ = نامحدود'
                      : '0 = unlimited'
                  }
                >
                  <Input
                    id="bulk-max-connections"
                    min={0}
                    max={100}
                    type="number"
                    dir="ltr"
                    value={bulkForm.maxConnections}
                    aria-invalid={Boolean(bulkErrors.maxConnections)}
                    aria-describedby={
                      bulkErrors.maxConnections ? 'bulk-max-connections-error' : 'bulk-max-connections-hint'
                    }
                    onChange={e => {
                      setBulkForm(prev => ({ ...prev, maxConnections: Number(e.target.value) }));
                      clearBulkError('maxConnections');
                    }}
                    className="font-mono tabular-nums"
                  />
                </Field>
              </div>
            </FormSection>

            <label htmlFor="bulk-udp" className="flex items-start gap-2.5 cursor-pointer pt-0.5">
              <Checkbox
                id="bulk-udp"
                checked={bulkForm.enableUdpGw}
                onChange={e => setBulkForm(prev => ({ ...prev, enableUdpGw: e.target.checked }))}
                className="mt-0.5"
              />
              <span className="text-sm text-zinc-700 dark:text-zinc-300 leading-relaxed">
                {t('clients.udp')}
              </span>
            </label>
          </form>
        )}
      </Modal>

      <Modal isOpen={Boolean(qrUser)} onClose={() => setQrUser(null)}
        title={createdSync ? t('share.created') : t('share.title')}
        subtitle={qrUser ? qrUser.name + ' · ' + qrUser.username : ''} maxWidth="xl">
        {qrUser && (
          <div className="space-y-4">
            <ShareSubscription user={qrUser} created={createdSync} busy={rotatingSub}
              assignedCount={assigned.length} onlineCount={assigned.filter(s => s.status === 'online').length}
              onCopy={handleCopyText} />
            <div className="p-3.5 rounded-lg border border-zinc-200 dark:border-zinc-800 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 inline-flex items-center gap-1.5">
                  <Link2 className="w-3.5 h-3.5 text-emerald-500" />
                  <span>{t('clients.publicLink')}</span>
                  {qrUser.subEnabled === false && (
                    <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-700 dark:text-rose-400">
                      {lang === 'fa' ? 'غیرفعال' : 'Disabled'}
                    </span>
                  )}
                </span>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    disabled={rotatingSub}
                    onClick={async () => {
                      setRotatingSub(true);
                      try {
                        const nextVal = qrUser.subEnabled === false;
                        await updateUser(qrUser.id, { subEnabled: nextVal });
                        setQrUser(prev => (prev ? { ...prev, subEnabled: nextVal } : prev));
                        notify(
                          nextVal
                            ? lang === 'fa'
                              ? 'لینک عمومی اشتراک فعال شد.'
                              : 'Public subscription link enabled.'
                            : lang === 'fa'
                            ? 'لینک عمومی اشتراک غیرفعال شد.'
                            : 'Public subscription link disabled.'
                        );
                      } catch (err: any) {
                        notify(localizeApiError(err?.message, undefined, lang), 'error');
                      } finally {
                        setRotatingSub(false);
                      }
                    }}
                    className="text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:underline disabled:opacity-50"
                  >
                    {qrUser.subEnabled === false
                      ? lang === 'fa'
                        ? 'فعال‌سازی لینک'
                        : 'Enable Link'
                      : lang === 'fa'
                      ? 'غیرفعال‌سازی لینک'
                      : 'Disable Link'}
                  </button>
                  <button
                    type="button"
                    disabled={rotatingSub}
                    onClick={() => handleRotateSub(qrUser)}
                    className="text-xs font-medium text-amber-800 dark:text-amber-400 hover:underline inline-flex items-center gap-1 disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3 h-3 ${rotatingSub ? 'animate-spin' : ''}`} />
                    <span>{t('clients.rotateSub')}</span>
                  </button>
                </div>
              </div>

            </div>
            {qrUser.status === 'active' && (
              <details className="text-sm space-y-3">
                <summary className="py-2 font-semibold">{lang === 'fa' ? 'مشخصات دستی و کد هر سرور' : 'Manual details and server codes'}</summary>
                {qrUser.subEnabled !== false && qrUser.subToken && assigned.length > 0 && !rotatingSub && !(createdSync?.queuedCount && !createdSync.syncedCount) && (
                  <button type="button" className="py-2 font-semibold text-emerald-700 dark:text-emerald-300" onClick={() =>
                    void handleCopyText(window.location.origin + '/api/users/sub/' + encodeURIComponent(qrUser.subToken) + '?format=base64')}>
                    {lang === 'fa' ? 'کپی لینک مخصوص برنامه' : 'Copy app import link'}
                  </button>
                )}
                <div className="flex flex-wrap items-center justify-between gap-2 p-3.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-xs font-mono" dir="ltr">
                  <div className="select-all [overflow-wrap:anywhere]">
                    <span className="text-zinc-500">{lang === 'fa' ? 'نام کاربری ' : 'User '}</span>
                    <span className="text-zinc-900 dark:text-zinc-100">{qrUser.username}</span>
                    <span className="mx-3 text-zinc-400">·</span>
                    <span className="text-zinc-500">{lang === 'fa' ? 'رمز ' : 'Password '}</span>
                    <span className="text-emerald-700 dark:text-emerald-400">{qrUser.tunnelPassword}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopyCard(qrUser)}
                    className="px-2.5 py-1 rounded bg-emerald-700 hover:bg-emerald-800 text-white font-sans font-medium text-xs whitespace-nowrap"
                  >
                    {t('clients.copyCard')}
                  </button>
                </div>

                {assigned.length === 0 ? (
                  <p className="text-sm text-zinc-500 text-center py-6">
                    {lang === 'fa' ? 'هیچ سروری به گروه این کاربر تخصیص داده نشده است.' : 'No nodes assigned to this user pool.'}
                  </p>
                ) : (
                  <div className="space-y-4">
                    {assigned.map(srv => {
                      const uri = buildSshUri(qrUser, srv);
                      return (
                        <div key={srv.id} className="p-4 rounded-lg border border-zinc-200 dark:border-zinc-800 space-y-3">
                          <div className="flex items-center justify-between text-sm">
                            <span className="font-medium text-zinc-900 dark:text-zinc-100">{srv.name}</span>
                            <span className="text-xs font-mono text-zinc-500" dir="ltr">{srv.ip}:{srv.sshPort}</span>
                          </div>
                          {uri ? (
                            <>
                              <div className="flex justify-center bg-white p-3 rounded-lg w-fit mx-auto border border-zinc-200">
                                <QRCode title={srv.name} value={uri} size={140} />
                              </div>
                              <div className="flex items-center gap-2 bg-zinc-100 dark:bg-zinc-900 p-2 rounded-lg border border-zinc-200 dark:border-zinc-800" dir="ltr">
                                <code className="text-xs font-mono text-emerald-700 dark:text-emerald-400 truncate flex-1">
                                  {uri}
                                </code>
                                <button
                                  type="button"
                                  onClick={() => void handleCopyText(uri)}
                                  aria-label={t('common.copy')}
                                  title={t('common.copy')}
                                  className="p-1.5 rounded bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300"
                                >
                                  <Copy className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </>
                          ) : (
                            <p className="text-xs text-amber-800 dark:text-amber-400">
                              {lang === 'fa'
                                ? 'رمز تونل این کاربر در دسترس نیست؛ رمز جدید تنظیم کنید.'
                                : 'Tunnel password is unavailable; set a new password to generate QR.'}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </details>
            )}
          </div>
        )}
      </Modal>

            {/* Confirm Single Delete Modal */}
      <ConfirmDialog
        isOpen={Boolean(confirmDeleteUser)}
        onClose={() => setConfirmDeleteUser(null)}
        onConfirm={handleDeleteUser}
        busy={deletingUserId !== null}
        title={t('common.delete')}
        confirmLabel={t('common.delete')}
        tone="danger"
        icon={<Trash2 className="w-4 h-4" />}
      >
        {confirmDeleteUser && (
          <p>
            {lang === 'fa'
              ? `آیا از حذف کامل کاربر «${confirmDeleteUser.username}» از دیتابیس و تمام سرورهای لینوکسی مطمئن هستید؟`
              : `Permanently delete user "${confirmDeleteUser.username}" from the database and all assigned Ubuntu nodes?`}
          </p>
        )}
      </ConfirmDialog>

      {/* Confirm Bulk Delete Modal */}
      <ConfirmDialog
        isOpen={confirmBulkDelete}
        onClose={() => setConfirmBulkDelete(false)}
        onConfirm={() => runBulkAction('delete')}
        busy={bulkBusy}
        title={t('clients.bulkDelete')}
        confirmLabel={t('common.delete')}
        tone="danger"
        icon={<Trash2 className="w-4 h-4" />}
      >
        <p>
          {lang === 'fa'
            ? `آیا از حذف کامل ${new Intl.NumberFormat('fa-IR').format(selectedIds.length)} کاربر انتخاب‌شده از دیتابیس و تمام نودهای لینوکسی مطمئن هستید؟ این عملیات قابل بازگشت نیست.`
            : `Permanently delete ${selectedIds.length} selected account(s) from the database and all assigned Ubuntu nodes? This cannot be undone.`}
        </p>
      </ConfirmDialog>
    </div>
  );
}
