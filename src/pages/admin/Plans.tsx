import React, { useState } from 'react';
import {
  Check,
  Edit2,
  Eye,
  EyeOff,
  Package,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useApp } from '../../contexts/AppContext';
import { useLanguage } from '../../contexts/LanguageContext';
import { useToast } from '../../contexts/ToastContext';
import { Card } from '../../components/ui/Card';
import { Modal } from '../../components/ui/Modal';
import { Select } from '../../components/ui/Select';
import { localizeApiError } from '../../lib/errors';
import { formatBytes } from '../../lib/format';
import { ExpiryMode, PlanCurrency, SubscriptionPlan } from '../../types';

function formatPlanPrice(price: number, currency: PlanCurrency, lang: 'en' | 'fa'): string {
  if (!price || price <= 0) {
    return lang === 'fa' ? 'توافقی / بدون قیمت' : 'Unpriced / Free';
  }
  const formatted = new Intl.NumberFormat(lang === 'fa' ? 'fa-IR' : 'en-US').format(price);
  if (currency === 'IRT') return lang === 'fa' ? `${formatted} تومان` : `${formatted} IRT`;
  if (currency === 'USD') return `$${formatted} USD`;
  if (currency === 'EUR') return `€${formatted} EUR`;
  return `${formatted} USDT`;
}

export function AdminPlans() {
  const { t, lang } = useLanguage();
  const { plans, groups, createPlan, updatePlan, deletePlan } = useApp();
  const { notify } = useToast();

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingPlan, setEditingPlan] = useState<SubscriptionPlan | null>(null);
  const [confirmDeletePlan, setConfirmDeletePlan] = useState<SubscriptionPlan | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);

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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.name.trim()) {
      notify(lang === 'fa' ? 'وارد کردن نام بسته الزامی است.' : 'Plan name is required.', 'error');
      return;
    }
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
        notify(lang === 'fa' ? 'بسته اشتراک بروزرسانی شد.' : 'Subscription plan updated.');
      } else {
        await createPlan(payload);
        notify(lang === 'fa' ? 'بسته اشتراک جدید ساخته شد.' : 'Subscription plan created.');
      }
      setIsModalOpen(false);
    } catch (err: any) {
      notify(localizeApiError(err?.message, undefined, lang), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickToggle = async (plan: SubscriptionPlan, field: 'isActive' | 'isPublic') => {
    if (busyId !== null) return;
    setBusyId(plan.id);
    try {
      await updatePlan(plan.id, { [field]: !plan[field] });
      notify(lang === 'fa' ? 'وضعیت بسته بروزرسانی شد.' : 'Plan visibility updated.');
    } catch (err: any) {
      notify(localizeApiError(err?.message, undefined, lang), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDeletePlan) return;
    setSubmitting(true);
    try {
      await deletePlan(confirmDeletePlan.id);
      notify(lang === 'fa' ? 'بسته حذف شد.' : 'Plan deleted.');
      setConfirmDeletePlan(null);
    } catch (err: any) {
      notify(localizeApiError(err?.message, undefined, lang), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-zinc-950 dark:text-zinc-50">
            {t('plans.title')}
          </h1>
          <p className="text-sm text-zinc-500 dark:text-zinc-400 mt-1">{t('plans.subtitle')}</p>
        </div>
        <button
          type="button"
          onClick={openAdd}
          className="h-9.5 sm:h-9 px-4 w-full sm:w-auto rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 transition-colors"
        >
          <Plus className="w-4 h-4" />
          <span>{t('plans.add')}</span>
        </button>
      </div>

      {plans.length === 0 ? (
        <Card className="py-12 text-center">
          <p className="text-sm text-zinc-500 dark:text-zinc-400">{t('plans.empty')}</p>
          <button
            type="button"
            onClick={openAdd}
            className="mt-3 h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium inline-flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{t('plans.add')}</span>
          </button>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {plans.map(plan => {
            const grp = groups.find(g => g.id === plan.groupId);
            const quotaLabel =
              plan.quotaBytes > 0 ? formatBytes(plan.quotaBytes) : t('common.unlimited');
            const expiryLabel =
              plan.expiryMode === 'unlimited'
                ? `${t('sub.unlimitedExpiry')} (∞)`
                : plan.expiryMode === 'first_connect'
                ? `${plan.expiryDays} ${t('common.days')} · ${lang === 'fa' ? 'اولین اتصال' : '1st connect'}`
                : `${plan.expiryDays} ${t('common.days')}`;
            const connLabel =
              plan.maxConnections > 0
                ? `${plan.maxConnections} ${lang === 'fa' ? 'دستگاه' : 'devices'}`
                : `${t('common.unlimited')} (∞)`;

            return (
              <Card
                key={plan.id}
                className={`flex flex-col justify-between space-y-4 ${
                  !plan.isActive ? 'opacity-65' : ''
                }`}
              >
                <div className="space-y-3.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                      <div className="p-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-emerald-600 dark:text-emerald-400 shrink-0">
                        <Package className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-base font-semibold text-zinc-950 dark:text-zinc-50 truncate">
                          {plan.name}
                        </h3>
                        <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400 mt-0.5 tabular-nums">
                          {formatPlanPrice(plan.price, plan.currency, lang)}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-1.5 shrink-0">
                      <span
                        className={`text-[11px] font-medium px-2 py-0.5 rounded-md ${
                          plan.isActive
                            ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                            : 'bg-zinc-200/70 dark:bg-zinc-800 text-zinc-500'
                        }`}
                      >
                        {plan.isActive ? t('common.active') : lang === 'fa' ? 'غیرفعال' : 'Inactive'}
                      </span>
                      <span
                        className={`text-[11px] font-medium px-2 py-0.5 rounded-md ${
                          plan.isPublic
                            ? 'bg-sky-500/10 text-sky-600 dark:text-sky-400'
                            : 'bg-zinc-200/70 dark:bg-zinc-800 text-zinc-500'
                        }`}
                      >
                        {plan.isPublic
                          ? lang === 'fa'
                            ? 'قابل نمایش برای کاربر'
                            : 'Public'
                          : lang === 'fa'
                          ? 'داخلی ادمین'
                          : 'Admin Only'}
                      </span>
                    </div>
                  </div>

                  {plan.description && (
                    <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
                      {plan.description}
                    </p>
                  )}

                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div className="p-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950">
                      <span className="text-[11px] text-zinc-500 block">
                        {lang === 'fa' ? 'حجم' : 'Quota'}
                      </span>
                      <span className="font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
                        {quotaLabel}
                      </span>
                    </div>
                    <div className="p-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950">
                      <span className="text-[11px] text-zinc-500 block">
                        {lang === 'fa' ? 'اعتبار' : 'Duration'}
                      </span>
                      <span className="font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums truncate block">
                        {expiryLabel}
                      </span>
                    </div>
                    <div className="p-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950">
                      <span className="text-[11px] text-zinc-500 block">
                        {lang === 'fa' ? 'اتصال همزمان' : 'Devices'}
                      </span>
                      <span className="font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
                        {connLabel}
                      </span>
                    </div>
                    <div className="p-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950">
                      <span className="text-[11px] text-zinc-500 block">
                        {t('clients.group')}
                      </span>
                      <span className="font-semibold text-zinc-900 dark:text-zinc-100 truncate block">
                        {grp?.name || (lang === 'fa' ? 'انتخابی' : 'Any Pool')}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-3 border-t border-zinc-200 dark:border-zinc-800">
                  <button
                    type="button"
                    disabled={busyId === plan.id}
                    onClick={() => void handleQuickToggle(plan, 'isPublic')}
                    className="h-8 px-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-600 dark:text-zinc-300 inline-flex items-center gap-1.5 disabled:opacity-50"
                  >
                    {plan.isPublic ? <Eye className="w-3.5 h-3.5 text-sky-500" /> : <EyeOff className="w-3.5 h-3.5" />}
                    <span>
                      {plan.isPublic
                        ? lang === 'fa'
                          ? 'مخفی از کاربر'
                          : 'Hide from Clients'
                        : lang === 'fa'
                        ? 'نمایش به کاربر'
                        : 'Show to Clients'}
                    </span>
                  </button>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => openEdit(plan)}
                      aria-label={t('common.edit')}
                      title={t('common.edit')}
                      className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-zinc-500 hover:text-zinc-950 dark:hover:text-zinc-50 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-colors"
                    >
                      <Edit2 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeletePlan(plan)}
                      aria-label={t('common.delete')}
                      title={t('common.delete')}
                      className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-rose-500 hover:bg-rose-500/10 transition-colors"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Add / Edit Plan Modal */}
      <Modal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title={editingPlan ? t('plans.edit') : t('plans.add')}
        subtitle={
          lang === 'fa'
            ? 'بسته‌های ساخته‌شده در فرم ساخت کاربر به صورت تک‌کلیکی و در داشبورد کاربر برای تمدید نمایش داده می‌شوند.'
            : 'Plans power 1-click user provisioning presets and the client renewal catalog.'
        }
        maxWidth="xl"
        footer={
          <div className="grid grid-cols-2 sm:flex sm:items-center sm:justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setIsModalOpen(false)}
              className="h-9.5 sm:h-9 px-4 sm:min-w-[104px] rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-sm font-medium text-zinc-700 dark:text-zinc-300 inline-flex items-center justify-center"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              form="nextshield-plan-form"
              disabled={submitting}
              className="h-9.5 sm:h-9 px-5 sm:min-w-[132px] rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5"
            >
              <Check className="w-4 h-4" />
              <span>{t('common.save')}</span>
            </button>
          </div>
        }
      >
        <form id="nextshield-plan-form" onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="plan-name" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
                {t('plans.name')}
              </label>
              <input
                id="plan-name"
                required
                type="text"
                dir="auto"
                value={formData.name}
                onChange={e => setFormData({ ...formData, name: e.target.value })}
                placeholder={lang === 'fa' ? 'مثلاً: بسته ویژه ۱ ماهه · ۱۰۰ گیگ' : 'e.g. Pro 1 Month · 100 GB'}
                className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="plan-group" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
                {t('clients.group')}
              </label>
              <Select
                id="plan-group"
                wrapperClassName="w-full"
                className="h-10"
                value={formData.groupId}
                onChange={e => setFormData({ ...formData, groupId: e.target.value })}
              >
                <option value="">{lang === 'fa' ? 'انتخابی هنگام ساخت کاربر' : 'Select at provisioning'}</option>
                {groups.map(g => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="plan-desc" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
              {lang === 'fa' ? 'توضیح کوتاه بسته' : 'Short Description'}
            </label>
            <input
              id="plan-desc"
              type="text"
              dir="auto"
              value={formData.description}
              onChange={e => setFormData({ ...formData, description: e.target.value })}
              placeholder={lang === 'fa' ? 'مناسب استریم، ترید و استفاده روزمره' : 'Ideal for daily browsing, calls, and streaming'}
              className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
            <div className="space-y-1.5">
              <label htmlFor="plan-expiry-mode" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
                {t('clients.expiryMode')}
              </label>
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
                }}
              >
                <option value="fixed">{t('clients.expiryFixed')}</option>
                <option value="first_connect">{t('clients.expiryFirstConnect')}</option>
                <option value="unlimited">{t('clients.expiryUnlimited')}</option>
              </Select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="plan-sort" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
                {lang === 'fa' ? 'ترتیب نمایش' : 'Display Order'}
              </label>
              <input
                id="plan-sort"
                type="number"
                min={0}
                max={9999}
                dir="ltr"
                value={formData.sortOrder}
                onChange={e => setFormData({ ...formData, sortOrder: Number(e.target.value) })}
                className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="plan-quota" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 whitespace-nowrap">
                  {t('clients.quota')}
                </label>
                <span className="text-[11px] text-zinc-400">{lang === 'fa' ? '۰ = نامحدود' : '0 = unlim.'}</span>
              </div>
              <input
                id="plan-quota"
                required
                min={0}
                step="any"
                type="number"
                dir="ltr"
                value={formData.quotaGb}
                onChange={e => setFormData({ ...formData, quotaGb: Number(e.target.value) })}
                className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="plan-days" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block whitespace-nowrap">
                {t('clients.expiresDays')}
              </label>
              <input
                id="plan-days"
                required={formData.expiryMode !== 'unlimited'}
                disabled={formData.expiryMode === 'unlimited'}
                min={formData.expiryMode === 'unlimited' ? 0 : 1}
                max={3650}
                type="number"
                dir="ltr"
                placeholder={formData.expiryMode === 'unlimited' ? '∞' : '30'}
                value={formData.expiryMode === 'unlimited' ? '' : formData.expiryDays}
                onChange={e => setFormData({ ...formData, expiryDays: Number(e.target.value) })}
                className="w-full h-10 bg-white dark:bg-zinc-900 disabled:opacity-50 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="plan-max-conn" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 whitespace-nowrap">
                  {t('clients.connections')}
                </label>
                <span className="text-[11px] text-zinc-400">{lang === 'fa' ? '۰ = نامحدود' : '0 = unlim.'}</span>
              </div>
              <input
                id="plan-max-conn"
                required
                min={0}
                max={100}
                type="number"
                dir="ltr"
                value={formData.maxConnections}
                onChange={e => setFormData({ ...formData, maxConnections: Number(e.target.value) })}
                className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="plan-price" className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  {t('plans.price')}
                </label>
                <span className="text-[11px] text-zinc-400">{lang === 'fa' ? '۰ = بدون قیمت' : '0 = unpriced'}</span>
              </div>
              <input
                id="plan-price"
                min={0}
                step="any"
                type="number"
                dir="ltr"
                value={formData.price}
                onChange={e => setFormData({ ...formData, price: Number(e.target.value) })}
                className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm font-mono tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="plan-currency" className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">
                {t('plans.currency')}
              </label>
              <Select
                id="plan-currency"
                wrapperClassName="w-full"
                className="h-10"
                value={formData.currency}
                onChange={e => setFormData({ ...formData, currency: e.target.value as PlanCurrency })}
              >
                <option value="IRT">{lang === 'fa' ? 'تومان (IRT)' : 'IRT (Toman)'}</option>
                <option value="USD">USD ($)</option>
                <option value="USDT">USDT (Tether)</option>
                <option value="EUR">EUR (€)</option>
              </Select>
            </div>
          </div>

          <div className="space-y-2 pt-1">
            <label className="flex items-center gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={formData.enableUdpGw}
                onChange={e => setFormData({ ...formData, enableUdpGw: e.target.checked })}
                className="w-4 h-4 rounded border-zinc-300 dark:border-zinc-700 text-emerald-600 focus:ring-emerald-500"
              />
              <span className="text-sm text-zinc-700 dark:text-zinc-300">{t('clients.udp')}</span>
            </label>

            <label className="flex items-center gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={formData.isPublic}
                onChange={e => setFormData({ ...formData, isPublic: e.target.checked })}
                className="w-4 h-4 rounded border-zinc-300 dark:border-zinc-700 text-emerald-600 focus:ring-emerald-500"
              />
              <span className="text-sm text-zinc-700 dark:text-zinc-300">
                {lang === 'fa'
                  ? 'نمایش این بسته در داشبورد کاربر برای تمدید و خرید'
                  : 'Show this plan in the client renewal & purchase catalog'}
              </span>
            </label>

            <label className="flex items-center gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={formData.isActive}
                onChange={e => setFormData({ ...formData, isActive: e.target.checked })}
                className="w-4 h-4 rounded border-zinc-300 dark:border-zinc-700 text-emerald-600 focus:ring-emerald-500"
              />
              <span className="text-sm text-zinc-700 dark:text-zinc-300">
                {lang === 'fa' ? 'فعال (در دسترس برای انتخاب سریع)' : 'Active (available in quick presets)'}
              </span>
            </label>
          </div>
        </form>
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal
        isOpen={Boolean(confirmDeletePlan)}
        onClose={() => setConfirmDeletePlan(null)}
        title={lang === 'fa' ? 'حذف بسته اشتراک' : 'Delete Subscription Plan'}
        maxWidth="md"
        footer={
          <div className="grid grid-cols-2 sm:flex sm:items-center sm:justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setConfirmDeletePlan(null)}
              className="h-9.5 sm:h-9 px-4 rounded-lg border border-zinc-200 dark:border-zinc-800 text-sm font-medium text-zinc-700 dark:text-zinc-300"
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleConfirmDelete()}
              className="h-9.5 sm:h-9 px-4 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-60 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{t('common.delete')}</span>
            </button>
          </div>
        }
      >
        <p className="text-sm text-zinc-600 dark:text-zinc-300 leading-relaxed">
          {lang === 'fa'
            ? `آیا از حذف بسته «${confirmDeletePlan?.name}» مطمئن هستید؟ این عمل روی اشتراک کاربران فعلی تأثیری نمی‌گذارد.`
            : `Delete plan "${confirmDeletePlan?.name}"? Existing user accounts will not be affected.`}
        </p>
      </Modal>
    </div>
  );
}
