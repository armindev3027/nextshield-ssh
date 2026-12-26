import React, { useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Edit2,
  Eye,
  EyeOff,
  Loader2,
  Package,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useApp } from '../../contexts/AppContext';
import { useLanguage } from '../../contexts/LanguageContext';
import { useToast } from '../../contexts/ToastContext';
import { Card } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { Modal } from '../../components/ui/Modal';
import { Select } from '../../components/ui/Select';
import { Checkbox, Field, FormSection, Input } from '../../components/ui/FormField';
import { localizeApiError } from '../../lib/errors';
import { formatBytes } from '../../lib/format';
import { ExpiryMode, PlanCurrency, SubscriptionPlan } from '../../types';

function formatPlanPrice(price: number, currency: PlanCurrency, lang: 'en' | 'fa'): string {
  if (!price || price <= 0) {
    return lang === 'fa' ? 'توافقی (تماس با ارائه‌دهنده)' : 'Contact provider';
  }
  const formatted = new Intl.NumberFormat(lang === 'fa' ? 'fa-IR' : 'en-US').format(price);
  if (currency === 'IRT') return lang === 'fa' ? `${formatted} تومان` : `${formatted} IRT`;
  if (currency === 'USD') return `$${formatted} USD`;
  if (currency === 'EUR') return `€${formatted} EUR`;
  return `${formatted} USDT`;
}

type PlanFieldErrors = Partial<
  Record<'name' | 'quotaGb' | 'expiryDays' | 'maxConnections' | 'price' | 'sortOrder', string>
>;

export function AdminPlans() {
  const { t, lang } = useLanguage();
  const { plans, groups, createPlan, updatePlan, deletePlan } = useApp();
  const { notify } = useToast();
  const fa = lang === 'fa';

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingPlan, setEditingPlan] = useState<SubscriptionPlan | null>(null);
  const [confirmDeletePlan, setConfirmDeletePlan] = useState<SubscriptionPlan | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [formErrors, setFormErrors] = useState<PlanFieldErrors>({});
  const [submitError, setSubmitError] = useState('');
  const nameInputRef = useRef<HTMLInputElement>(null);

  const [formData, setFormData] = useState({
    name: '',
    description: '',
    groupId: '',
    quotaGb: 50,
    expiryMode: 'fixed' as ExpiryMode,
    expiryDays: 30,
    maxConnections: 2,
    enableUdpGw: true,
    price: 0,
    currency: 'IRT' as PlanCurrency,
    isPublic: true,
    isActive: true,
    sortOrder: 50,
  });

  const openAdd = () => {
    setEditingPlan(null);
    setFormErrors({});
    setSubmitError('');
    setFormData({
      name: '',
      description: '',
      groupId: groups[0] ? String(groups[0].id) : '',
      quotaGb: 50,
      expiryMode: 'fixed',
      expiryDays: 30,
      maxConnections: 2,
      enableUdpGw: true,
      price: 0,
      currency: 'IRT',
      isPublic: true,
      isActive: true,
      sortOrder: (plans.length + 1) * 10,
    });
    setIsModalOpen(true);
  };

  const openEdit = (plan: SubscriptionPlan) => {
    setEditingPlan(plan);
    setFormErrors({});
    setSubmitError('');
    setFormData({
      name: plan.name,
      description: plan.description || '',
      groupId: plan.groupId ? String(plan.groupId) : '',
      quotaGb: Number((plan.quotaBytes / (1024 * 1024 * 1024)).toFixed(2)),
      expiryMode: plan.expiryMode,
      expiryDays: plan.expiryMode === 'unlimited' ? 0 : Math.max(1, plan.expiryDays || 30),
      maxConnections: plan.maxConnections,
      enableUdpGw: plan.enableUdpGw,
      price: plan.price || 0,
      currency: plan.currency || 'IRT',
      isPublic: plan.isPublic,
      isActive: plan.isActive,
      sortOrder: plan.sortOrder || 0,
    });
    setIsModalOpen(true);
  };

  const clearFieldError = (key: keyof PlanFieldErrors) => {
    setFormErrors(prev => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const validatePlanForm = (): PlanFieldErrors => {
    const errors: PlanFieldErrors = {};
    if (!formData.name.trim()) {
      errors.name = fa ? 'نام بسته را وارد کنید.' : 'Enter a plan name.';
    }
    const quota = Number(formData.quotaGb);
    if (!Number.isFinite(quota) || quota < 0 || quota > 1_000_000) {
      errors.quotaGb = fa
        ? 'حجم باید عددی بین ۰ (نامحدود) تا ۱٬۰۰۰٬۰۰۰ گیگابایت باشد.'
        : 'Allowance must be between 0 (unlimited) and 1,000,000 GB.';
    }
    if (formData.expiryMode !== 'unlimited') {
      const days = Number(formData.expiryDays);
      if (!Number.isInteger(days) || days < 1 || days > 3650) {
        errors.expiryDays = fa
          ? 'مدت اعتبار باید عدد صحیح بین ۱ تا ۳۶۵۰ روز باشد.'
          : 'Validity must be a whole number of days between 1 and 3650.';
      }
    }
    const maxConn = Number(formData.maxConnections);
    if (!Number.isInteger(maxConn) || maxConn < 0 || maxConn > 100) {
      errors.maxConnections = fa
        ? 'تعداد دستگاه باید عدد صحیح بین ۰ (نامحدود) تا ۱۰۰ باشد.'
        : 'Devices must be a whole number between 0 (unlimited) and 100.';
    }
    const price = Number(formData.price);
    if (!Number.isFinite(price) || price < 0 || price > 1_000_000_000) {
      errors.price = fa ? 'قیمت باید صفر یا عددی مثبت باشد.' : 'Price must be zero or a positive number.';
    }
    const sortOrder = Number(formData.sortOrder);
    if (!Number.isFinite(sortOrder) || sortOrder < 0 || sortOrder > 9999) {
      errors.sortOrder = fa ? 'ترتیب نمایش باید بین ۰ تا ۹۹۹۹ باشد.' : 'Display order must be between 0 and 9999.';
    }
    return errors;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const errors = validatePlanForm();
    setFormErrors(errors);
    if (Object.keys(errors).length > 0) {
      if (errors.name) nameInputRef.current?.focus();
      return;
    }
    setSubmitError('');
    setSubmitting(true);
    try {
      const payload = {
        name: formData.name.trim(),
        description: formData.description.trim(),
        groupId: formData.groupId ? Number(formData.groupId) : null,
        quotaGb: Number(formData.quotaGb),
        expiryMode: formData.expiryMode,
        expiryDays: formData.expiryMode === 'unlimited' ? 0 : Math.max(1, Number(formData.expiryDays) || 30),
        maxConnections: Number(formData.maxConnections),
        enableUdpGw: formData.enableUdpGw,
        price: Number(formData.price) || 0,
        currency: formData.currency,
        isPublic: formData.isPublic,
        isActive: formData.isActive,
        sortOrder: Number(formData.sortOrder) || 0,
      };
      if (editingPlan) {
        await updatePlan(editingPlan.id, payload);
        notify(fa ? 'بسته اشتراک بروزرسانی شد.' : 'Subscription plan updated.');
      } else {
        await createPlan(payload);
        notify(fa ? 'بسته اشتراک جدید ساخته شد.' : 'Subscription plan created.');
      }
      if (!editingPlan) setFilter('all');
      setIsModalOpen(false);
    } catch (err: any) {
      const message =
        localizeApiError(err?.message, err?.status, lang) ||
        (fa ? 'ذخیرهٔ بسته ناموفق بود.' : 'Failed to save plan.');
      setSubmitError(message);
      notify(message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickToggle = async (plan: SubscriptionPlan, field: 'isActive' | 'isPublic') => {
    if (busyId !== null) return;
    setBusyId(plan.id);
    try {
      await updatePlan(plan.id, { [field]: !plan[field] });
      notify(fa ? 'وضعیت بسته بروزرسانی شد.' : 'Plan visibility updated.');
    } catch (err: any) {
      notify(localizeApiError(err?.message, err?.status, lang), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDeletePlan || submitting) return;
    setSubmitting(true);
    try {
      await deletePlan(confirmDeletePlan.id);
      notify(fa ? 'بسته حذف شد.' : 'Plan deleted.');
      setConfirmDeletePlan(null);
    } catch (err: any) {
      notify(localizeApiError(err?.message, err?.status, lang), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const [filter, setFilter] = useState<'all' | 'public' | 'private' | 'inactive'>('all');
  const counts = {
    all: plans.length,
    public: plans.filter(p => p.isActive && p.isPublic).length,
    private: plans.filter(p => p.isActive && !p.isPublic).length,
    inactive: plans.filter(p => !p.isActive).length,
  };
  const visiblePlans = plans.filter(p =>
    filter === 'all' ? true : filter === 'public' ? p.isActive && p.isPublic : filter === 'private' ? p.isActive && !p.isPublic : !p.isActive
  );
  const filters: { key: typeof filter; label: string }[] = [
    { key: 'all', label: fa ? 'همه' : 'All' },
    { key: 'public', label: fa ? 'عمومی' : 'Public' },
    { key: 'private', label: fa ? 'خصوصی' : 'Private' },
    { key: 'inactive', label: fa ? 'غیرفعال' : 'Inactive' },
  ];

  const expiryModeHint =
    formData.expiryMode === 'unlimited'
      ? fa
        ? 'این بسته هیچ تاریخ انقضایی ندارد و تا زمانی که مدیر آن را غیرفعال نکند فعال می‌ماند.'
        : 'This plan never expires and stays active until an administrator deactivates it.'
      : formData.expiryMode === 'first_connect'
      ? fa
        ? 'شمارش زمان اعتبار از اولین اتصال کاربر شروع می‌شود.'
        : 'The validity countdown starts when the user connects for the first time.'
      : fa
      ? 'شمارش زمان اعتبار از زمان ساخت یا فعال‌سازی حساب شروع می‌شود.'
      : 'The validity countdown starts when the account is created or activated.';

  return (
    <div className="space-y-6">
      <section className="subscription-banner rounded-2xl p-5 sm:p-6 text-white bg-gradient-to-br from-emerald-700 via-emerald-800 to-zinc-900">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="min-w-0 space-y-1.5">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight break-words">{fa ? 'بسته‌های اشتراک' : 'Subscription plans'}</h1>
            <p className="text-sm text-emerald-50/90 leading-relaxed max-w-xl break-words">
              {fa
                ? 'فقط بسته‌های فعال و عمومی در صفحهٔ تمدید دیده می‌شوند.'
                : 'Only active public plans appear on the renewal page.'}
            </p>
          </div>
          <button
            type="button"
            onClick={openAdd}
            className="h-10 px-4 w-full sm:w-auto rounded-xl bg-white text-emerald-800 hover:bg-emerald-50 text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>{t('plans.add')}</span>
          </button>
        </div>
      </section>

      <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2" role="group" aria-label={fa ? 'فیلتر بسته‌ها' : 'Filter plans'}>
        {filters.map(f => (
          <button
            key={f.key}
            type="button"
            aria-pressed={filter === f.key}
            onClick={() => setFilter(f.key)}
            className={`min-h-10 justify-center px-2 sm:px-4 rounded-xl text-sm font-medium inline-flex items-center gap-2 border transition-colors ${
              filter === f.key
                ? 'bg-emerald-700 dark:bg-emerald-300 text-white dark:text-zinc-950 border-emerald-700 dark:border-emerald-300'
                : 'bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 border-zinc-200 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-800'
            }`}
          >
            <span>{f.label}</span>
            <span className="text-[11px] tabular-nums opacity-80">{new Intl.NumberFormat(fa ? 'fa-IR' : 'en-US').format(counts[f.key])}</span>
          </button>
        ))}
      </div>

      {visiblePlans.length === 0 ? (
        <Card className="py-12 text-center rounded-2xl border-zinc-200 dark:border-zinc-800">
          <div className="w-11 h-11 rounded-full bg-zinc-100 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 flex items-center justify-center mx-auto text-zinc-500">
            <Package className="w-5 h-5" />
          </div>
          <p className="mt-3 text-sm text-zinc-500 dark:text-zinc-400">
            {plans.length ? (fa ? 'هیچ بسته‌ای در این دسته نیست.' : 'No plans in this category.') : t('plans.empty')}
          </p>
          <button
            type="button"
            onClick={plans.length ? () => setFilter('all') : openAdd}
            className="mt-3 h-10 px-4 rounded-xl bg-emerald-700 hover:bg-emerald-600 text-white text-sm font-medium inline-flex items-center gap-1.5"
          >
            {plans.length ? (fa ? 'نمایش همه' : 'Show all') : t('plans.add')}
          </button>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {visiblePlans.map(plan => {
            const grp = groups.find(g => g.id === plan.groupId);
            const quotaLabel = plan.quotaBytes > 0 ? formatBytes(plan.quotaBytes) : t('common.unlimited');
            const expiryLabel =
              plan.expiryMode === 'unlimited'
                ? t('sub.unlimitedExpiry')
                : plan.expiryMode === 'first_connect'
                ? `${plan.expiryDays} ${t('common.days')} · ${fa ? 'از اولین اتصال' : 'from first connect'}`
                : `${plan.expiryDays} ${t('common.days')}`;
            const connLabel = plan.maxConnections > 0 ? `${plan.maxConnections} ${fa ? 'دستگاه' : 'devices'}` : t('common.unlimited');
            const busy = busyId !== null;

            return (
              <article
                key={plan.id}
                className={`flex flex-col rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 overflow-hidden transition-opacity min-w-0 ${
                  !plan.isActive ? 'border-dashed' : ''
                }`}
              >
                <div className="p-5 space-y-3.5 flex-1 min-w-0">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                      <div className="p-2 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-emerald-700 dark:text-emerald-300 shrink-0">
                        <Package className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-base font-semibold text-zinc-950 dark:text-zinc-50 break-words">{plan.name}</h3>
                        <p className="text-sm font-semibold text-emerald-700 dark:text-emerald-300 mt-0.5 tabular-nums break-words">
                          {formatPlanPrice(plan.price, plan.currency, lang)}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-col items-end gap-1 shrink-0">
                      <span className={`text-[11px] font-medium px-2 py-0.5 rounded-md whitespace-nowrap ${
                        plan.isActive ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'bg-zinc-200/70 dark:bg-zinc-800 text-zinc-500'
                      }`}>
                        {plan.isActive ? t('common.active') : fa ? 'غیرفعال' : 'Inactive'}
                      </span>
                      <span className={`text-[11px] font-medium px-2 py-0.5 rounded-md whitespace-nowrap ${
                        plan.isPublic ? 'bg-sky-500/10 text-sky-700 dark:text-sky-300' : 'bg-zinc-200/70 dark:bg-zinc-800 text-zinc-500'
                      }`}>
                        {plan.isPublic ? (fa ? 'عمومی' : 'Public') : (fa ? 'خصوصی' : 'Private')}
                      </span>
                    </div>
                  </div>

                  {plan.description && (
                    <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed break-words">{plan.description}</p>
                  )}

                  <dl className="grid grid-cols-2 gap-2 text-xs">
                    {[
                      { label: fa ? 'حجم' : 'Allowance', value: quotaLabel },
                      { label: fa ? 'اعتبار' : 'Validity', value: expiryLabel },
                      { label: fa ? 'دستگاه‌ها' : 'Devices', value: connLabel },
                      { label: t('clients.group'), value: grp?.name || (fa ? 'انتخابی' : 'Any Pool') },
                    ].map(item => (
                      <div key={item.label} className="p-2.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 min-w-0">
                        <dt className="text-[11px] text-zinc-500 truncate">{item.label}</dt>
                        <dd className="font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums [overflow-wrap:anywhere]"><bdi>{item.value}</bdi></dd>
                      </div>
                    ))}
                  </dl>

                  <div className="flex items-center gap-2 text-[11px] text-zinc-500">
                    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border ${
                      plan.enableUdpGw
                        ? 'border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                        : 'border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400'
                    }`}>
                      {plan.enableUdpGw ? <Check className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                      <span>{fa ? (plan.enableUdpGw ? 'تماس و بازی (UDP)' : 'بدون UDP') : (plan.enableUdpGw ? 'Calls & games (UDP)' : 'UDP off')}</span>
                    </span>
                  </div>
                </div>

                <div className="px-5 py-3 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-950/40 space-y-2">
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleQuickToggle(plan, 'isPublic')}
                      className="h-10 px-2 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                    >
                      {plan.isPublic ? <Eye className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" /> : <EyeOff className="w-3.5 h-3.5" />}
                      <span>{plan.isPublic ? (fa ? 'خصوصی کردن' : 'Make private') : (fa ? 'عمومی کردن' : 'Make public')}</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleQuickToggle(plan, 'isActive')}
                      className="h-10 px-2 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                    >
                      <Sparkles className={`w-3.5 h-3.5 ${plan.isActive ? 'text-emerald-700 dark:text-emerald-300' : 'text-zinc-400'}`} />
                      <span>{plan.isActive ? (fa ? 'غیرفعال کردن' : 'Deactivate') : (fa ? 'فعال کردن' : 'Activate')}</span>
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-1.5">
                    <button
                      type="button"
                      onClick={() => openEdit(plan)}
                      aria-label={`${t('common.edit')} ${plan.name}`}
                      title={t('common.edit')}
                      className="px-3 min-h-10 gap-2 text-xs font-medium rounded-xl inline-flex items-center justify-center text-zinc-500 hover:text-zinc-950 dark:hover:text-zinc-50 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-colors"
                    >
                      <Edit2 className="w-4 h-4" />{t('common.edit')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeletePlan(plan)}
                      aria-label={`${t('common.delete')} ${plan.name}`}
                      title={t('common.delete')}
                      className="px-3 min-h-10 gap-2 text-xs font-medium rounded-xl inline-flex items-center justify-center text-rose-700 dark:text-rose-300 hover:bg-rose-500/10 transition-colors"
                    >
                      <Trash2 className="w-4 h-4" />{t('common.delete')}
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Add / Edit Plan Modal */}
      <Modal
        isOpen={isModalOpen}
        onClose={() => {
          if (!submitting) setIsModalOpen(false);
        }}
        title={editingPlan ? t('plans.edit') : t('plans.add')}
        subtitle={
          fa
            ? 'بسته‌ها در فرم ساخت کاربر به‌صورت آماده و در داشبورد کاربر برای تمدید نمایش داده می‌شوند.'
            : 'Plans appear as quick presets when creating users and in the client renewal catalog.'
        }
        maxWidth="xl"
        footer={
          <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2.5">
            <button
              type="button"
              disabled={submitting}
              onClick={() => setIsModalOpen(false)}
              className="h-10 sm:h-9 px-4 sm:min-w-[104px] rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-sm font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-900 disabled:opacity-50 inline-flex items-center justify-center transition-colors"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              form="nextshield-plan-form"
              disabled={submitting}
              className="h-10 sm:h-9 px-5 sm:min-w-[132px] rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-colors"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
              <span>{submitting ? (fa ? 'در حال ذخیره...' : 'Saving...') : t('common.save')}</span>
            </button>
          </div>
        }
      >
        <form id="nextshield-plan-form" noValidate onSubmit={handleSubmit} className="space-y-5">
          <FormSection
            title={fa ? '۱. معرفی بسته' : '1. Plan overview'}
            description={
              fa
                ? 'نام، توضیح کوتاه و گروه سرورها که کاربران این بسته به آن دسترسی می‌گیرند.'
                : 'The plan name, short description and the server group its users can access.'
            }
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <Field htmlFor="plan-name" label={t('plans.name')} error={formErrors.name}>
                <Input
                  ref={nameInputRef}
                  id="plan-name"
                  type="text"
                  dir="auto"
                  value={formData.name}
                  aria-invalid={Boolean(formErrors.name)}
                  aria-describedby={formErrors.name ? 'plan-name-error' : undefined}
                  onChange={e => {
                    setFormData(prev => ({ ...prev, name: e.target.value }));
                    clearFieldError('name');
                  }}
                  placeholder={fa ? 'مثلاً: بسته ویژه ۱ ماهه · ۱۰۰ گیگ' : 'e.g. Pro 1 Month · 100 GB'}
                />
              </Field>

              <Field
                htmlFor="plan-group"
                label={t('clients.group')}
                hint={
                  fa
                    ? 'اگر «انتخابی هنگام ساخت کاربر» باشد، هنگام ساخت کاربر گروه مشخص می‌شود.'
                    : 'If set to select at provisioning, the group is chosen when creating a user.'
                }
              >
                <Select
                  id="plan-group"
                  wrapperClassName="w-full"
                  className="h-10"
                  value={formData.groupId}
                  onChange={e => setFormData(prev => ({ ...prev, groupId: e.target.value }))}
                >
                  <option value="">{fa ? 'انتخابی هنگام ساخت کاربر' : 'Select at provisioning'}</option>
                  {groups.map(g => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>

            <Field
              htmlFor="plan-desc"
              label={fa ? 'توضیح کوتاه بسته (اختیاری)' : 'Short description (optional)'}
              hint={
                fa
                  ? 'در صفحهٔ کاربر زیر نام بسته نمایش داده می‌شود؛ ساده و قابل فهم بنویسید.'
                  : 'Shown under the plan name on the client page; keep it simple and clear.'
              }
            >
              <Input
                id="plan-desc"
                type="text"
                dir="auto"
                value={formData.description}
                aria-describedby="plan-desc-hint"
                onChange={e => setFormData(prev => ({ ...prev, description: e.target.value }))}
                placeholder={fa ? 'مناسب استریم، ترید و استفاده روزمره' : 'Ideal for daily browsing, calls, and streaming'}
              />
            </Field>
          </FormSection>

          <FormSection
            title={fa ? '۲. حجم، اعتبار و دستگاه‌ها' : '2. Allowance, validity and devices'}
            description={
              fa
                ? 'مقدار صفر به معنی نامحدود است؛ برای مثال حجم ۰ یعنی بدون سقف مصرف.'
                : 'Zero means unlimited. For example, an allowance of 0 means no data cap.'
            }
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <Field
                htmlFor="plan-quota"
                label={t('clients.quota')}
                error={formErrors.quotaGb}
                hint={
                  formErrors.quotaGb
                    ? undefined
                    : Number(formData.quotaGb) === 0
                    ? fa
                      ? '۰ وارد شده است: حجم نامحدود خواهد بود.'
                      : '0 entered: data allowance will be unlimited.'
                    : fa
                    ? 'مقدار ۰ را وارد کنید تا حجم نامحدود شود.'
                    : 'Enter 0 to make the allowance unlimited.'
                }
              >
                <Input
                  id="plan-quota"
                  min={0}
                  step="any"
                  type="number"
                  dir="ltr"
                  value={formData.quotaGb}
                  aria-invalid={Boolean(formErrors.quotaGb)}
                  aria-describedby={formErrors.quotaGb ? 'plan-quota-error' : 'plan-quota-hint'}
                  onChange={e => {
                    setFormData(prev => ({ ...prev, quotaGb: Number(e.target.value) }));
                    clearFieldError('quotaGb');
                  }}
                  className="font-mono tabular-nums"
                />
              </Field>

              <Field
                htmlFor="plan-max-conn"
                label={t('clients.connections')}
                error={formErrors.maxConnections}
                hint={
                  formErrors.maxConnections
                    ? undefined
                    : Number(formData.maxConnections) === 0
                    ? fa
                      ? '۰ وارد شده است: تعداد دستگاه‌ها نامحدود خواهد بود.'
                      : '0 entered: concurrent devices will be unlimited.'
                    : fa
                    ? 'مقدار ۰ را وارد کنید تا تعداد دستگاه‌ها نامحدود شود.'
                    : 'Enter 0 to allow unlimited concurrent devices.'
                }
              >
                <Input
                  id="plan-max-conn"
                  min={0}
                  max={100}
                  type="number"
                  dir="ltr"
                  value={formData.maxConnections}
                  aria-invalid={Boolean(formErrors.maxConnections)}
                  aria-describedby={formErrors.maxConnections ? 'plan-max-conn-error' : 'plan-max-conn-hint'}
                  onChange={e => {
                    setFormData(prev => ({ ...prev, maxConnections: Number(e.target.value) }));
                    clearFieldError('maxConnections');
                  }}
                  className="font-mono tabular-nums"
                />
              </Field>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <Field
                htmlFor="plan-expiry-mode"
                label={t('clients.expiryMode')}
                hint={expiryModeHint}
              >
                <Select
                  id="plan-expiry-mode"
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
                    clearFieldError('expiryDays');
                  }}
                >
                  <option value="fixed">{t('clients.expiryFixed')}</option>
                  <option value="first_connect">{t('clients.expiryFirstConnect')}</option>
                  <option value="unlimited">{t('clients.expiryUnlimited')}</option>
                </Select>
              </Field>

              <Field
                htmlFor="plan-days"
                label={t('clients.expiresDays')}
                error={formErrors.expiryDays}
                hint={
                  formData.expiryMode === 'unlimited'
                    ? fa
                      ? 'برای بستهٔ بدون انقضا نیازی به وارد کردن روز نیست.'
                      : 'Not needed for a plan with no expiration.'
                    : fa
                    ? 'مدت اعتبار از ۱ تا ۳۶۵۰ روز.'
                    : 'Validity duration from 1 to 3650 days.'
                }
              >
                <Input
                  id="plan-days"
                  disabled={formData.expiryMode === 'unlimited'}
                  min={formData.expiryMode === 'unlimited' ? 0 : 1}
                  max={3650}
                  type="number"
                  dir="ltr"
                  placeholder={formData.expiryMode === 'unlimited' ? '∞' : '30'}
                  value={formData.expiryMode === 'unlimited' ? '' : formData.expiryDays}
                  aria-invalid={Boolean(formErrors.expiryDays)}
                  aria-describedby={formErrors.expiryDays ? 'plan-days-error' : 'plan-days-hint'}
                  onChange={e => {
                    setFormData(prev => ({ ...prev, expiryDays: Number(e.target.value) }));
                    clearFieldError('expiryDays');
                  }}
                  className="font-mono tabular-nums"
                />
              </Field>
            </div>
          </FormSection>

          <FormSection
            title={fa ? '۳. قیمت و تنظیمات نمایش' : '3. Pricing and visibility'}
            description={
              fa
                ? 'قیمت ۰ به معنی «رایگان» نیست؛ در صفحهٔ کاربر به‌صورت «تماس با پشتیبانی» نمایش داده می‌شود.'
                : 'A price of 0 does not mean free; it is shown as “contact support” on the client page.'
            }
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <Field
                htmlFor="plan-price"
                label={t('plans.price')}
                error={formErrors.price}
                hint={
                  formErrors.price
                    ? undefined
                    : Number(formData.price) === 0
                    ? fa
                      ? '۰ = بدون قیمت ثابت (توافقی / تماس با ارائه‌دهنده)'
                      : '0 = no fixed price (contact provider)'
                    : undefined
                }
              >
                <Input
                  id="plan-price"
                  min={0}
                  step="any"
                  type="number"
                  dir="ltr"
                  value={formData.price}
                  aria-invalid={Boolean(formErrors.price)}
                  aria-describedby={
                    formErrors.price
                      ? 'plan-price-error'
                      : Number(formData.price) === 0
                      ? 'plan-price-hint'
                      : undefined
                  }
                  onChange={e => {
                    setFormData(prev => ({ ...prev, price: Number(e.target.value) }));
                    clearFieldError('price');
                  }}
                  className="font-mono tabular-nums"
                />
              </Field>

              <Field htmlFor="plan-currency" label={t('plans.currency')}>
                <Select
                  id="plan-currency"
                  wrapperClassName="w-full"
                  className="h-10"
                  value={formData.currency}
                  onChange={e => setFormData(prev => ({ ...prev, currency: e.target.value as PlanCurrency }))}
                >
                  <option value="IRT">{fa ? 'تومان (IRT)' : 'IRT (Toman)'}</option>
                  <option value="USD">USD ($)</option>
                  <option value="USDT">USDT (Tether)</option>
                  <option value="EUR">EUR (€)</option>
                </Select>
              </Field>
            </div>

            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 divide-y divide-zinc-200 dark:divide-zinc-800">
              <label htmlFor="plan-udp" className="flex items-start justify-between gap-3 p-3 cursor-pointer">
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-zinc-800 dark:text-zinc-200">{t('clients.udp')}</span>
                  <span className="block text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 leading-relaxed">
                    {fa
                      ? 'اگر فعال باشد، کاربران این بسته می‌توانند در برنامه‌های سازگار تماس صوتی و بازی داشته باشند.'
                      : 'When enabled, users on this plan can make voice calls and play games in supported apps.'}
                  </span>
                </span>
                <Checkbox
                  id="plan-udp"
                  checked={formData.enableUdpGw}
                  onChange={e => setFormData(prev => ({ ...prev, enableUdpGw: e.target.checked }))}
                  className="mt-1"
                />
              </label>

              <label htmlFor="plan-public" className="flex items-start justify-between gap-3 p-3 cursor-pointer">
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-zinc-800 dark:text-zinc-200">
                    {fa ? 'نمایش در صفحهٔ تمدید کاربران' : 'Show in the client renewal catalog'}
                  </span>
                  <span className="block text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 leading-relaxed">
                    {fa
                      ? 'فقط بسته‌های فعال و عمومی به کاربران نشان داده می‌شوند.'
                      : 'Only active public plans are shown to users for renewal.'}
                  </span>
                </span>
                <Checkbox
                  id="plan-public"
                  checked={formData.isPublic}
                  onChange={e => setFormData(prev => ({ ...prev, isPublic: e.target.checked }))}
                  className="mt-1"
                />
              </label>

              <label htmlFor="plan-active" className="flex items-start justify-between gap-3 p-3 cursor-pointer">
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-zinc-800 dark:text-zinc-200">
                    {fa ? 'فعال (در دسترس برای انتخاب سریع)' : 'Active (available in quick presets)'}
                  </span>
                  <span className="block text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 leading-relaxed">
                    {fa
                      ? 'بسته‌های غیرفعال در فرم ساخت کاربر پیشنهاد نمی‌شوند.'
                      : 'Inactive plans are not offered as presets when creating users.'}
                  </span>
                </span>
                <Checkbox
                  id="plan-active"
                  checked={formData.isActive}
                  onChange={e => setFormData(prev => ({ ...prev, isActive: e.target.checked }))}
                  className="mt-1"
                />
              </label>
            </div>

            <details className="rounded-xl border border-zinc-200 dark:border-zinc-800 group">
              <summary className="flex items-center justify-between gap-2 px-3.5 py-3 cursor-pointer list-none [&::-webkit-details-marker]:hidden text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                <span>{fa ? 'تنظیمات پیشرفته (ترتیب نمایش)' : 'Advanced settings (display order)'}</span>
                <ChevronDown className="w-4 h-4 text-zinc-400 transition-transform group-open:rotate-180" />
              </summary>
              <div className="px-3.5 pb-3.5 pt-1 border-t border-zinc-200 dark:border-zinc-800">
                <Field
                  htmlFor="plan-sort"
                  label={fa ? 'ترتیب نمایش' : 'Display Order'}
                  error={formErrors.sortOrder}
                  hint={
                    formErrors.sortOrder
                      ? undefined
                      : fa
                      ? 'عدد کوچک‌تر زودتر نمایش داده می‌شود.'
                      : 'Smaller numbers appear first.'
                  }
                >
                  <Input
                    id="plan-sort"
                    type="number"
                    min={0}
                    max={9999}
                    dir="ltr"
                    value={formData.sortOrder}
                    aria-invalid={Boolean(formErrors.sortOrder)}
                    aria-describedby={formErrors.sortOrder ? 'plan-sort-error' : 'plan-sort-hint'}
                    onChange={e => {
                      setFormData(prev => ({ ...prev, sortOrder: Number(e.target.value) }));
                      clearFieldError('sortOrder');
                    }}
                    className="font-mono tabular-nums sm:max-w-48"
                  />
                </Field>
              </div>
            </details>
          </FormSection>

          {submitError && (
            <div
              role="alert"
              className="rounded-xl border border-rose-500/30 bg-rose-500/5 p-3 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2 leading-relaxed"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{submitError}</span>
            </div>
          )}
        </form>
      </Modal>

      {/* Delete Confirmation Modal */}
      <ConfirmDialog
        isOpen={Boolean(confirmDeletePlan)}
        onClose={() => setConfirmDeletePlan(null)}
        onConfirm={handleConfirmDelete}
        busy={submitting}
        title={fa ? 'حذف بسته اشتراک' : 'Delete subscription plan'}
        confirmLabel={t('common.delete')}
        tone="danger"
        icon={<Trash2 className="w-4 h-4" />}
      >
        <p>
          {fa
            ? `آیا از حذف بسته «${confirmDeletePlan?.name || ''}» مطمئن هستید؟ این عمل روی اشتراک کاربران فعلی تأثیری نمی‌گذارد.`
            : `Delete plan "${confirmDeletePlan?.name || ''}"? Existing user accounts will not be affected.`}
        </p>
      </ConfirmDialog>
    </div>
  );
}
