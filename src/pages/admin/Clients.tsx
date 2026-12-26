import React, { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useLanguage } from '../../contexts/LanguageContext';
import { useApp } from '../../contexts/AppContext';
import { useToast } from '../../contexts/ToastContext';
import { Card } from '../../components/ui/Card';
import { Modal } from '../../components/ui/Modal';
import { Select } from '../../components/ui/Select';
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
  ExternalLink,
  Link2,
  ChevronLeft,
  ChevronRight,
  X,
  Sparkles,
} from 'lucide-react';

const PAGE_SIZE = 25;

export function AdminClients() {
  const { t, lang } = useLanguage();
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

  const handleSaveUser = async (e: React.FormEvent) => {
    e.preventDefault();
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
        await createUser(payload);
        notify(lang === 'fa' ? 'کاربر جدید ساخته و روی سرورها همگام شد.' : 'User provisioned across assigned nodes.');
      }
      setIsUserModalOpen(false);
    } catch (err: any) {
      notify(localizeApiError(err?.message, undefined, lang), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleBulkSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await bulkCreateUsers({
        ...bulkForm,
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
      notify(localizeApiError(err?.message, undefined, lang), 'error');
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
    if (selectedIds.length === 0) return;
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
      notify(err?.message || 'Bulk action failed', 'error');
    } finally {
      setBulkBusy(false);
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
      notify(err?.message || 'Failed to rotate link', 'error');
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
        return { label: t('common.active'), cls: 'text-emerald-600 dark:text-emerald-400' };
      case 'disabled':
        return { label: t('common.disabled'), cls: 'text-zinc-500 dark:text-zinc-400' };
      case 'expired':
        return { label: t('common.expired'), cls: 'text-rose-600 dark:text-rose-400' };
      case 'quota_exceeded':
        return { label: t('common.quotaExceeded'), cls: 'text-amber-600 dark:text-amber-400' };
    }
  };

  const qrPublicUrl = qrUser ? `${window.location.origin}/sub/${qrUser.subToken}` : '';
  const qrFeedUrl = qrUser ? `${window.location.origin}/api/users/sub/${qrUser.subToken}?format=base64` : '';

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
            className="h-9.5 sm:h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap"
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
              <CalendarPlus className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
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
              <Lock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
              <span>{t('clients.bulkLock')}</span>
            </button>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => runBulkAction('unlock')}
              className="h-8 px-2.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-800 dark:text-zinc-200 inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
            >
              <Unlock className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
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
                  className="h-8 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium whitespace-nowrap"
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
                className="mt-3 h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium inline-flex items-center gap-1.5"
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
                        aria-label={`Select ${user.username}`}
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
                    <span className={`text-xs font-medium whitespace-nowrap shrink-0 ${meta.cls}`}>
                      {meta.label}
                    </span>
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

                  <div className="flex flex-wrap items-center justify-end gap-1 pt-1 border-t border-zinc-200/70 dark:border-zinc-800/70">
                    <button
                      type="button"
                      onClick={() => handleCopyCard(user)}
                      className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-zinc-500 hover:bg-zinc-200/70 dark:hover:bg-zinc-800"
                      aria-label={t('clients.copyCard')}
                    >
                      <Copy className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setQrUser(user)}
                      className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-zinc-500 hover:bg-zinc-200/70 dark:hover:bg-zinc-800"
                      aria-label={t('clients.qrConfig')}
                    >
                      <QrCode className="w-4 h-4" />
                    </button>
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
                      className="mt-3 h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium inline-flex items-center gap-1.5"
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
                          aria-label={`Select ${user.username}`}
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
                      </td>

                      <td className="px-2.5 py-3">
                        <div className="flex items-center justify-end gap-0.5">
                          <button
                            type="button"
                            onClick={() => handleCopyCard(user)}
                            className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-zinc-500 hover:text-zinc-950 dark:hover:text-zinc-50 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-colors"
                            title={t('clients.copyCard')}
                            aria-label={t('clients.copyCard')}
                          >
                            <Copy className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setQrUser(user)}
                            className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-zinc-500 hover:text-zinc-950 dark:hover:text-zinc-50 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-colors"
                            title={t('clients.qrConfig')}
                            aria-label={t('clients.qrConfig')}
                          >
                            <QrCode className="w-4 h-4" />
                          </button>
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
        onClose={() => setIsUserModalOpen(false)}
        title={editingUser ? t('clients.edit') : t('clients.add')}
        maxWidth="xl"
        footer={
          <div className="grid grid-cols-2 sm:flex sm:items-center sm:justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setIsUserModalOpen(false)}
              className="h-9.5 sm:h-9 px-4 sm:min-w-[104px] rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-sm font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-900 transition-colors inline-flex items-center justify-center"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              form="nextshield-user-form"
              disabled={submitting}
              className="h-9.5 sm:h-9 px-5 sm:min-w-[132px] rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-colors"
            >
              <Check className="w-4 h-4" />
              <span>{t('common.save')}</span>
            </button>
          </div>
        }
      >
        <form id="nextshield-user-form" onSubmit={handleSaveUser} className="space-y-4">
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
                  className="text-emerald-600 dark:text-emerald-400 hover:underline text-[11px]"
                >
                  {t('plans.manage')}
                </Link>
              </div>
              {activePlans.length > 0 && (
                <div className="grid grid-cols-2 gap-2">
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
                        onClick={() => applyPlanToSingle(plan)}
                        className={`px-3 py-2 rounded-lg border text-xs font-medium transition-colors text-center truncate ${
                          active
                            ? 'border-emerald-500 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                            : 'border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/70 text-zinc-700 dark:text-zinc-300 hover:border-zinc-300 dark:hover:border-zinc-700'
                        }`}
                      >
                        {plan.name}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
            <div className="space-y-1.5">
              <label htmlFor="client-name" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
                {t('clients.name')}
              </label>
              <input
                id="client-name"
                required
                type="text"
                value={formData.name}
                onChange={e => setFormData({ ...formData, name: e.target.value })}
                placeholder={lang === 'fa' ? 'مثلاً اشتراک نقره‌ای ۱' : 'e.g. Client Account 01'}
                className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="client-username" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
                {t('clients.username')}
              </label>
              <input
                id="client-username"
                required
                disabled={Boolean(editingUser)}
                type="text"
                dir="ltr"
                value={formData.username}
                onChange={e => setFormData({ ...formData, username: e.target.value.toLowerCase() })}
                placeholder="vpn_user01"
                className="w-full h-10 bg-white dark:bg-zinc-900 disabled:opacity-60 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="client-password" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
              {t('clients.password')}
            </label>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                id="client-password"
                type="text"
                dir={formData.password ? 'ltr' : 'auto'}
                value={formData.password}
                onChange={e => setFormData({ ...formData, password: e.target.value })}
                placeholder={lang === 'fa' ? 'خالی بگذارید تا خودکار ساخته شود' : 'Leave empty to auto-generate'}
                className={`flex-1 h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 ${
                  formData.password ? 'font-mono' : ''
                }`}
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
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
            <div className="space-y-1.5">
              <label htmlFor="client-group" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
                {t('clients.group')}
              </label>
              <Select
                id="client-group"
                wrapperClassName="w-full"
                className="h-10"
                value={formData.groupId}
                onChange={e => setFormData({ ...formData, groupId: e.target.value })}
              >
                <option value="">{lang === 'fa' ? 'بدون گروه' : 'Unassigned'}</option>
                {groups.map(g => (
                  <option key={g.id} value={g.id}>
                    {g.name} ({g.serverIds.length})
                  </option>
                ))}
              </Select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="client-expiry-mode" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
                {t('clients.expiryMode')}
              </label>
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
                  if (editingUser && nextMode !== editingUser.expiryMode) {
                    setExpiryDirty(true);
                  }
                }}
              >
                <option value="fixed">{t('clients.expiryFixed')}</option>
                <option value="first_connect">{t('clients.expiryFirstConnect')}</option>
                <option value="unlimited">{t('clients.expiryUnlimited')}</option>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="client-quota" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 whitespace-nowrap">
                  {t('clients.quota')}
                </label>
                <span className="text-[11px] text-zinc-400 whitespace-nowrap">
                  {lang === 'fa' ? '۰ = نامحدود' : '0 = unlim.'}
                </span>
              </div>
              <input
                id="client-quota"
                required
                min={0}
                step="any"
                type="number"
                dir="ltr"
                value={formData.quotaGb}
                onChange={e => setFormData({ ...formData, quotaGb: Number(e.target.value) })}
                className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono tabular-nums text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="client-expiry-days" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block whitespace-nowrap">
                {t('clients.expiresDays')}
              </label>
              <input
                id="client-expiry-days"
                required={formData.expiryMode !== 'unlimited'}
                disabled={formData.expiryMode === 'unlimited'}
                min={formData.expiryMode === 'unlimited' ? 0 : 1}
                max={3650}
                type="number"
                dir="ltr"
                placeholder={formData.expiryMode === 'unlimited' ? '∞' : '30'}
                value={formData.expiryMode === 'unlimited' ? '' : formData.expiryDays}
                onChange={e => {
                  setFormData({ ...formData, expiryDays: Number(e.target.value) });
                  setExpiryDirty(true);
                }}
                className="w-full h-10 bg-white dark:bg-zinc-900 disabled:opacity-50 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono tabular-nums text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="client-max-connections" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 whitespace-nowrap">
                  {t('clients.connections')}
                </label>
                <span className="text-[11px] text-zinc-400 whitespace-nowrap">
                  {lang === 'fa' ? '۰ = نامحدود' : '0 = unlim.'}
                </span>
              </div>
              <input
                id="client-max-connections"
                required
                min={0}
                max={100}
                type="number"
                dir="ltr"
                value={formData.maxConnections}
                onChange={e => setFormData({ ...formData, maxConnections: Number(e.target.value) })}
                className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono tabular-nums text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="client-note" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
              {t('clients.note')}
            </label>
            <input
              id="client-note"
              type="text"
              value={formData.note}
              onChange={e => setFormData({ ...formData, note: e.target.value })}
              className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
            />
          </div>

          <label className="flex items-center gap-2.5 cursor-pointer pt-0.5">
            <input
              type="checkbox"
              checked={formData.enableUdpGw}
              onChange={e => setFormData({ ...formData, enableUdpGw: e.target.checked })}
              className="w-4 h-4 rounded border-zinc-300 dark:border-zinc-700 text-emerald-600 focus:ring-emerald-500"
            />
            <span className="text-sm text-zinc-700 dark:text-zinc-300">{t('clients.udp')}</span>
          </label>

          <div className="flex items-start gap-2.5 p-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
            <ShieldAlert className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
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
        onClose={() => setIsBulkModalOpen(false)}
        title={t('clients.bulkTitle')}
        maxWidth="xl"
        footer={
          bulkCreated.length > 0 ? (
            <div className="flex flex-wrap items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setIsBulkModalOpen(false)}
                className="h-9 px-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-sm font-medium text-zinc-700 dark:text-zinc-300 inline-flex items-center justify-center"
              >
                {t('common.close')}
              </button>
              <button
                type="button"
                onClick={handleExportBulkCsv}
                className="h-9 px-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-zinc-800 dark:text-zinc-200 text-sm font-medium inline-flex items-center justify-center gap-1.5"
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
                className="h-9 px-5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5"
              >
                <Copy className="w-4 h-4" />
                <span>{t('common.copy')}</span>
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:flex sm:items-center sm:justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setIsBulkModalOpen(false)}
                className="h-9.5 sm:h-9 px-4 sm:min-w-[104px] rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-sm font-medium text-zinc-700 dark:text-zinc-300 inline-flex items-center justify-center"
              >
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                form="nextshield-bulk-form"
                disabled={submitting}
                className="h-9.5 sm:h-9 px-5 sm:min-w-[132px] rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5"
              >
                <Layers className="w-4 h-4" />
                <span>{t('clients.bulk')}</span>
              </button>
            </div>
          )
        }
      >
        {bulkCreated.length > 0 ? (
          <div className="space-y-4">
            <p className="text-sm text-emerald-600 dark:text-emerald-400 font-medium">
              {t('clients.bulkSuccess')}
            </p>
            <div className="max-h-72 overflow-y-auto rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 p-3 font-mono text-xs space-y-1.5" dir="ltr">
              {bulkCreated.map(u => (
                <div key={u.id} className="flex items-center justify-between py-1 border-b border-zinc-200/60 dark:border-zinc-800/60 last:border-0">
                  <span>{u.username}</span>
                  <span className="text-emerald-600 dark:text-emerald-400">{u.tunnelPassword}</span>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <form id="nextshield-bulk-form" onSubmit={handleBulkSubmit} className="space-y-4">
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
                    className="text-emerald-600 dark:text-emerald-400 hover:underline text-[11px]"
                  >
                    {t('plans.manage')}
                  </Link>
                </div>
                <div className="grid grid-cols-2 gap-2">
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
                        onClick={() => applyPlanToBulk(plan)}
                        className={`px-3 py-2 rounded-lg border text-xs font-medium transition-colors text-center truncate ${
                          active
                            ? 'border-emerald-500 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                            : 'border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/70 text-zinc-700 dark:text-zinc-300 hover:border-zinc-300 dark:hover:border-zinc-700'
                        }`}
                      >
                        {plan.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
              <div className="space-y-1.5">
                <label htmlFor="bulk-prefix" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">{t('clients.bulkPrefix')}</label>
                <input
                  id="bulk-prefix"
                  required
                  type="text"
                  dir="ltr"
                  value={bulkForm.prefix}
                  onChange={e => setBulkForm({ ...bulkForm, prefix: e.target.value.toLowerCase() })}
                  className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono text-zinc-900 dark:text-zinc-100"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="bulk-count" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">{t('clients.bulkCount')}</label>
                <input
                  id="bulk-count"
                  required
                  min={1}
                  max={50}
                  type="number"
                  dir="ltr"
                  value={bulkForm.count}
                  onChange={e => setBulkForm({ ...bulkForm, count: Number(e.target.value) })}
                  className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono tabular-nums text-zinc-900 dark:text-zinc-100"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
              <div className="space-y-1.5">
                <label htmlFor="bulk-group" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">{t('clients.group')}</label>
                <Select
                  id="bulk-group"
                  wrapperClassName="w-full"
                  className="h-10"
                  value={bulkForm.groupId}
                  onChange={e => setBulkForm({ ...bulkForm, groupId: e.target.value })}
                >
                  <option value="">{lang === 'fa' ? 'بدون گروه' : 'Unassigned'}</option>
                  {groups.map(g => (
                    <option key={g.id} value={g.id}>{g.name}</option>
                  ))}
                </Select>
              </div>
              <div className="space-y-1.5">
                <label htmlFor="bulk-expiry-mode" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">{t('clients.expiryMode')}</label>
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
                  }}
                >
                  <option value="first_connect">{t('clients.expiryFirstConnect')}</option>
                  <option value="fixed">{t('clients.expiryFixed')}</option>
                  <option value="unlimited">{t('clients.expiryUnlimited')}</option>
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="bulk-quota" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 whitespace-nowrap">{t('clients.quota')}</label>
                  <span className="text-[11px] text-zinc-400 whitespace-nowrap">{lang === 'fa' ? '۰ = نامحدود' : '0 = unlim.'}</span>
                </div>
                <input
                  id="bulk-quota"
                  required
                  min={0}
                  step="any"
                  type="number"
                  dir="ltr"
                  value={bulkForm.quotaGb}
                  onChange={e => setBulkForm({ ...bulkForm, quotaGb: Number(e.target.value) })}
                  className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono tabular-nums text-zinc-900 dark:text-zinc-100"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="bulk-expiry-days" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block whitespace-nowrap">{t('clients.expiresDays')}</label>
                <input
                  id="bulk-expiry-days"
                  required={bulkForm.expiryMode !== 'unlimited'}
                  disabled={bulkForm.expiryMode === 'unlimited'}
                  min={bulkForm.expiryMode === 'unlimited' ? 0 : 1}
                  max={3650}
                  type="number"
                  dir="ltr"
                  placeholder={bulkForm.expiryMode === 'unlimited' ? '∞' : '30'}
                  value={bulkForm.expiryMode === 'unlimited' ? '' : bulkForm.expiryDays}
                  onChange={e => setBulkForm({ ...bulkForm, expiryDays: Number(e.target.value) })}
                  className="w-full h-10 bg-white dark:bg-zinc-900 disabled:opacity-50 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono tabular-nums text-zinc-900 dark:text-zinc-100"
                />
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="bulk-max-connections" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 whitespace-nowrap">{t('clients.connections')}</label>
                  <span className="text-[11px] text-zinc-400 whitespace-nowrap">{lang === 'fa' ? '۰ = نامحدود' : '0 = unlim.'}</span>
                </div>
                <input
                  id="bulk-max-connections"
                  required
                  min={0}
                  max={100}
                  type="number"
                  dir="ltr"
                  value={bulkForm.maxConnections}
                  onChange={e => setBulkForm({ ...bulkForm, maxConnections: Number(e.target.value) })}
                  className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono tabular-nums text-zinc-900 dark:text-zinc-100"
                />
              </div>
            </div>

            <label className="flex items-center gap-2.5 cursor-pointer pt-0.5">
              <input
                type="checkbox"
                checked={bulkForm.enableUdpGw}
                onChange={e => setBulkForm({ ...bulkForm, enableUdpGw: e.target.checked })}
                className="w-4 h-4 rounded border-zinc-300 dark:border-zinc-700 text-emerald-600 focus:ring-emerald-500"
              />
              <span className="text-sm text-zinc-700 dark:text-zinc-300">{t('clients.udp')}</span>
            </label>
          </form>
        )}
      </Modal>

      {/* QR & SSH Connection URI + Public Subscription Link Modal */}
      <Modal
        isOpen={Boolean(qrUser)}
        onClose={() => setQrUser(null)}
        title={qrUser ? `${qrUser.name} (${qrUser.username})` : ''}
        subtitle={t('clients.qrConfig')}
        maxWidth="lg"
      >
        {qrUser && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2 p-3.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-xs font-mono" dir="ltr">
              <div className="truncate">
                <span className="text-zinc-500">User: </span>
                <span className="text-zinc-900 dark:text-zinc-100">{qrUser.username}</span>
                <span className="mx-3 text-zinc-400">·</span>
                <span className="text-zinc-500">Pass: </span>
                <span className="text-emerald-600 dark:text-emerald-400">{qrUser.tunnelPassword}</span>
              </div>
              <button
                type="button"
                onClick={() => handleCopyCard(qrUser)}
                className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-sans font-medium text-xs whitespace-nowrap"
              >
                {t('clients.copyCard')}
              </button>
            </div>

            {/* Public Subscription Page & Base64 App Feed */}
            <div className="p-3.5 rounded-lg border border-zinc-200 dark:border-zinc-800 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 inline-flex items-center gap-1.5">
                  <Link2 className="w-3.5 h-3.5 text-emerald-500" />
                  <span>{t('clients.publicLink')}</span>
                  {qrUser.subEnabled === false && (
                    <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-600 dark:text-rose-400">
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
                    className="text-xs font-medium text-amber-600 dark:text-amber-400 hover:underline inline-flex items-center gap-1 disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3 h-3 ${rotatingSub ? 'animate-spin' : ''}`} />
                    <span>{t('clients.rotateSub')}</span>
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-1.5 bg-zinc-100 dark:bg-zinc-900 p-2 rounded-lg border border-zinc-200 dark:border-zinc-800" dir="ltr">
                <code className="text-xs font-mono text-zinc-700 dark:text-zinc-300 truncate flex-1">
                  {qrPublicUrl}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopyText(qrPublicUrl)}
                  aria-label={t('common.copy')}
                  title={t('common.copy')}
                  className="p-1.5 rounded bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300"
                >
                  <Copy className="w-3.5 h-3.5" />
                </button>
                <a
                  href={`/sub/${qrUser.subToken}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={t('clients.publicLink')}
                  title={t('clients.publicLink')}
                  className="p-1.5 rounded bg-emerald-600 text-white"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>

              <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                <span>{t('client.base64Feed')}</span>
                <button
                  type="button"
                  onClick={() => void handleCopyText(qrFeedUrl)}
                  className="text-emerald-600 dark:text-emerald-400 hover:underline font-medium inline-flex items-center gap-1"
                >
                  <Copy className="w-3 h-3" />
                  <span>{t('common.copy')}</span>
                </button>
              </div>
            </div>

            {getAssignedServers(qrUser).length === 0 ? (
              <p className="text-sm text-zinc-500 text-center py-6">
                {lang === 'fa' ? 'هیچ سروری به گروه این کاربر تخصیص داده نشده است.' : 'No nodes assigned to this user pool.'}
              </p>
            ) : (
              <div className="space-y-4">
                {getAssignedServers(qrUser).map(srv => {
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
                            <QRCode value={uri} size={140} />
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
                        <p className="text-xs text-amber-600 dark:text-amber-400">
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
          </div>
        )}
      </Modal>

      {/* Confirm Single Delete Modal */}
      <Modal
        isOpen={Boolean(confirmDeleteUser)}
        onClose={() => setConfirmDeleteUser(null)}
        title={t('common.delete')}
        maxWidth="md"
        footer={
          confirmDeleteUser ? (
            <div className="grid grid-cols-2 sm:flex sm:items-center sm:justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setConfirmDeleteUser(null)}
                className="h-9.5 sm:h-9 px-4 sm:min-w-[100px] rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-sm font-medium text-zinc-700 dark:text-zinc-300 inline-flex items-center justify-center"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await deleteUser(confirmDeleteUser.id);
                    setConfirmDeleteUser(null);
                    notify(lang === 'fa' ? 'کاربر با موفقیت حذف شد.' : 'User deleted.');
                  } catch (err: any) {
                    notify(err?.message || 'Delete failed', 'error');
                  }
                }}
                className="h-9.5 sm:h-9 px-4 sm:min-w-[100px] rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-sm font-medium inline-flex items-center justify-center"
              >
                {t('common.delete')}
              </button>
            </div>
          ) : undefined
        }
      >
        {confirmDeleteUser && (
          <p className="text-sm text-zinc-600 dark:text-zinc-300 leading-relaxed">
            {lang === 'fa'
              ? `آیا از حذف کامل کاربر «${confirmDeleteUser.username}» از دیتابیس و تمام سرورهای لینوکسی مطمئن هستید؟`
              : `Permanently delete user "${confirmDeleteUser.username}" from the database and all assigned Ubuntu nodes?`}
          </p>
        )}
      </Modal>

      {/* Confirm Bulk Delete Modal */}
      <Modal
        isOpen={confirmBulkDelete}
        onClose={() => setConfirmBulkDelete(false)}
        title={t('clients.bulkDelete')}
        maxWidth="md"
        footer={
          <div className="grid grid-cols-2 sm:flex sm:items-center sm:justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setConfirmBulkDelete(false)}
              className="h-9.5 sm:h-9 px-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-sm font-medium text-zinc-700 dark:text-zinc-300 inline-flex items-center justify-center"
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => runBulkAction('delete')}
              className="h-9.5 sm:h-9 px-4 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-60 text-white text-sm font-medium inline-flex items-center justify-center"
            >
              {t('common.delete')}
            </button>
          </div>
        }
      >
        <p className="text-sm text-zinc-600 dark:text-zinc-300 leading-relaxed">
          {lang === 'fa'
            ? `آیا از حذف کامل ${selectedIds.length} کاربر انتخاب‌شده از دیتابیس و تمام نودهای لینوکسی مطمئن هستید؟ این عملیات قابل بازگشت نیست.`
            : `Permanently delete ${selectedIds.length} selected account(s) from the database and all assigned Ubuntu nodes? This cannot be undone.`}
        </p>
      </Modal>
    </div>
  );
}
