import React, { useRef, useState } from 'react';
import { useLanguage } from '../../contexts/LanguageContext';
import { useApp } from '../../contexts/AppContext';
import { useToast } from '../../contexts/ToastContext';
import { Card } from '../../components/ui/Card';
import { Modal } from '../../components/ui/Modal';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { Checkbox, Field, FormSection, Input } from '../../components/ui/FormField';
import { localizeApiError } from '../../lib/errors';
import { NodeGroup } from '../../types';
import { Plus, Layers, Server as ServerIcon, Trash2, Edit2, Check, Loader2, AlertTriangle } from 'lucide-react';

export function AdminGroups() {
  const { t, lang } = useLanguage();
  const { groups, servers, users, createGroup, updateGroup, deleteGroup } = useApp();
  const { notify } = useToast();
  const fa = lang === 'fa';

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<NodeGroup | null>(null);
  const [confirmDeleteGroup, setConfirmDeleteGroup] = useState<NodeGroup | null>(null);
  const [deletingGroup, setDeletingGroup] = useState(false);
  const [formData, setFormData] = useState<{ name: string; description: string; serverIds: number[] }>({
    name: '',
    description: '',
    serverIds: [],
  });
  const [nameError, setNameError] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const nameInputRef = useRef<HTMLInputElement>(null);

  const openAdd = () => {
    setEditingGroup(null);
    setNameError('');
    setSubmitError('');
    setFormData({ name: '', description: '', serverIds: servers.length ? [servers[0].id] : [] });
    setIsModalOpen(true);
  };

  const openEdit = (grp: NodeGroup) => {
    setEditingGroup(grp);
    setNameError('');
    setSubmitError('');
    setFormData({ name: grp.name, description: grp.description || '', serverIds: grp.serverIds });
    setIsModalOpen(true);
  };

  const toggleServer = (serverId: number) => {
    setFormData(prev => ({
      ...prev,
      serverIds: prev.serverIds.includes(serverId)
        ? prev.serverIds.filter(id => id !== serverId)
        : [...prev.serverIds, serverId],
    }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (!formData.name.trim()) {
      setNameError(fa ? 'نام گروه را وارد کنید.' : 'Enter a group name.');
      nameInputRef.current?.focus();
      return;
    }
    setNameError('');
    setSubmitError('');
    setSubmitting(true);
    try {
      const payload = {
        name: formData.name.trim(),
        description: formData.description.trim(),
        serverIds: formData.serverIds,
      };
      if (editingGroup) {
        await updateGroup(editingGroup.id, payload);
        notify(fa ? 'گروه سرور بروزرسانی شد.' : 'Node pool updated.');
      } else {
        await createGroup(payload);
        notify(fa ? 'گروه سرور جدید ساخته شد.' : 'Node pool created.');
      }
      setIsModalOpen(false);
    } catch (err: any) {
      const message =
        localizeApiError(err?.message, err?.status, lang) ||
        (fa ? 'ذخیرهٔ گروه ناموفق بود.' : 'Operation failed.');
      setSubmitError(message);
      notify(message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteGroup = async () => {
    if (!confirmDeleteGroup || deletingGroup) return;
    setDeletingGroup(true);
    try {
      await deleteGroup(confirmDeleteGroup.id);
      setConfirmDeleteGroup(null);
      notify(fa ? 'گروه حذف شد.' : 'Node pool deleted.');
    } catch (err: any) {
      notify(
        localizeApiError(err?.message, err?.status, lang) ||
          (fa ? 'حذف گروه ناموفق بود.' : 'Delete failed'),
        'error'
      );
    } finally {
      setDeletingGroup(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-xl font-bold tracking-tight text-zinc-950 dark:text-zinc-50">
            {t('groups.title')}
          </h1>
          <p className="text-sm text-zinc-500 dark:text-zinc-400 mt-1 leading-relaxed">{t('groups.subtitle')}</p>
        </div>
        <button
          type="button"
          onClick={openAdd}
          className="h-10 sm:h-9 px-4 w-full sm:w-auto rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-medium inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 transition-colors"
        >
          <Plus className="w-4 h-4" />
          <span>{t('groups.add')}</span>
        </button>
      </div>

      {groups.length === 0 ? (
        <Card className="py-12 px-5 text-center">
          <div className="w-11 h-11 rounded-full bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 flex items-center justify-center mx-auto text-zinc-500">
            <Layers className="w-5 h-5" />
          </div>
          <p className="mt-3 text-sm font-medium text-zinc-900 dark:text-zinc-100">
            {fa ? 'هنوز گروه سروری نساخته‌اید' : 'No server groups yet'}
          </p>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed max-w-md mx-auto">
            {fa
              ? 'هر گروه مشخص می‌کند کاربرانش به کدام سرورها وصل شوند. یک گروه بسازید، سرورها را انتخاب کنید و سپس در فرم ساخت کاربر آن را به کاربر بدهید.'
              : 'Each group defines which servers its users can connect through. Create a group, pick its servers, then assign it when creating users.'}
          </p>
          <button
            type="button"
            onClick={openAdd}
            className="mt-4 h-10 px-4 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium inline-flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{t('groups.add')}</span>
          </button>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {groups.map(group => {
            const assignedServers = servers.filter(s => group.serverIds.includes(s.id));
            const assignedUsers = users.filter(u => u.groupId === group.id).length;

            return (
              <Card key={group.id} className="flex flex-col justify-between space-y-4 min-w-0">
                <div className="min-w-0">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                      <div className="p-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-emerald-700 dark:text-emerald-400 shrink-0">
                        <Layers className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-base font-semibold text-zinc-950 dark:text-zinc-50 [overflow-wrap:anywhere]">
                          {group.name}
                        </h3>
                        <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                          <span className="font-mono tabular-nums">{assignedUsers}</span>{' '}
                          {fa ? 'کاربر' : 'users'} ·{' '}
                          <span className="font-mono tabular-nums">{assignedServers.length}</span>{' '}
                          {fa ? 'سرور' : 'servers'}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => openEdit(group)}
                        className="w-9 h-9 rounded-lg inline-flex items-center justify-center text-zinc-500 hover:text-zinc-950 dark:hover:text-zinc-50 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-colors"
                        title={t('common.edit')}
                        aria-label={`${t('common.edit')} ${group.name}`}
                      >
                        <Edit2 className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteGroup(group)}
                        className="w-9 h-9 rounded-lg inline-flex items-center justify-center text-rose-500 hover:bg-rose-500/10 transition-colors"
                        title={t('common.delete')}
                        aria-label={`${t('common.delete')} ${group.name}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {group.description && (
                    <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-3 leading-relaxed [overflow-wrap:anywhere]">
                      {group.description}
                    </p>
                  )}
                </div>

                <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-2">
                  {assignedServers.length === 0 ? (
                    <p className="text-xs text-amber-800 dark:text-amber-300 leading-relaxed">
                      {fa
                        ? 'کاربران این گروه هنوز سروری برای اتصال ندارند. از ویرایش گروه، حداقل یک سرور اضافه کنید.'
                        : 'Users in this group have no servers to connect to. Edit the group to add at least one server.'}
                    </p>
                  ) : (
                    assignedServers.map(s => (
                      <div key={s.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs py-1">
                        <span className="flex items-center gap-2 text-zinc-800 dark:text-zinc-200 min-w-0">
                          <ServerIcon className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                          <span className="truncate max-w-full">{s.name}</span>
                        </span>
                        <span
                          className={
                            s.status === 'online'
                              ? 'text-emerald-700 dark:text-emerald-300 whitespace-nowrap'
                              : 'text-rose-700 dark:text-rose-400 whitespace-nowrap'
                          }
                        >
                          {s.status === 'online' ? t('common.online') : t('common.offline')}
                        </span>
                        <span className="font-mono text-zinc-500 dark:text-zinc-400 [overflow-wrap:anywhere]" dir="ltr">
                          {s.ip}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <Modal
        isOpen={isModalOpen}
        onClose={() => {
          if (!submitting) setIsModalOpen(false);
        }}
        title={editingGroup ? t('groups.edit') : t('groups.add')}
        subtitle={
          fa
            ? 'گروه مشخص می‌کند کاربران به کدام سرورها وصل شوند.'
            : 'A group decides which servers its users can connect through.'
        }
        maxWidth="lg"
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
              form="nextshield-group-form"
              disabled={submitting}
              className="h-10 sm:h-9 px-5 sm:min-w-[132px] rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-colors"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
              <span>{submitting ? (fa ? 'در حال ذخیره...' : 'Saving...') : t('common.save')}</span>
            </button>
          </div>
        }
      >
        <form id="nextshield-group-form" noValidate onSubmit={handleSubmit} className="space-y-5">
          <FormSection title={fa ? 'مشخصات گروه' : 'Group details'}>
            <Field htmlFor="group-name" label={t('groups.name')} error={nameError}>
              <Input
                ref={nameInputRef}
                id="group-name"
                type="text"
                dir="auto"
                value={formData.name}
                aria-invalid={Boolean(nameError)}
                aria-describedby={nameError ? 'group-name-error' : undefined}
                onChange={e => {
                  setFormData(prev => ({ ...prev, name: e.target.value }));
                  if (nameError) setNameError('');
                }}
                placeholder={fa ? 'مثلاً پلن اروپا ویژه' : 'e.g. EU Low-Latency Pool'}
              />
            </Field>

            <Field
              htmlFor="group-description"
              label={t('groups.description')}
              hint={fa ? 'اختیاری؛ فقط برای مدیریت داخلی شما نمایش داده می‌شود.' : 'Optional; shown to administrators only.'}
            >
              <Input
                id="group-description"
                type="text"
                dir="auto"
                value={formData.description}
                aria-describedby="group-description-hint"
                onChange={e => setFormData(prev => ({ ...prev, description: e.target.value }))}
                placeholder={fa ? 'مثلاً سرورهای آلمان برای کاربران ویژه' : 'e.g. Germany nodes for premium users'}
              />
            </Field>
          </FormSection>

          <FormSection
            title={
              <span className="inline-flex items-center gap-2">
                <span>{t('groups.nodes')}</span>
                <span className="text-xs font-normal text-zinc-500 dark:text-zinc-400">
                  ({new Intl.NumberFormat(fa ? 'fa-IR' : 'en-US').format(formData.serverIds.length)}/
                  {new Intl.NumberFormat(fa ? 'fa-IR' : 'en-US').format(servers.length)}{' '}
                  {fa ? 'انتخاب‌شده' : 'selected'})
                </span>
              </span>
            }
            description={
              fa
                ? 'کاربران این گروه می‌توانند از طریق این سرورها وصل شوند. اگر هیچ سروری انتخاب نکنید، کاربران قادر به اتصال نخواهند بود.'
                : 'Users in this group can connect through these servers. With none selected, those users cannot connect.'
            }
          >
            {servers.length === 0 ? (
              <div className="rounded-xl border border-dashed border-zinc-200 dark:border-zinc-800 p-4 text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
                {fa
                  ? 'هنوز سروری اضافه نشده است. ابتدا از صفحهٔ سرورها یک سرور اضافه کنید تا بتوانید آن را به این گروه بدهید.'
                  : 'No servers have been added yet. Add a server first, then assign it to this group.'}
              </div>
            ) : (
              <div className="divide-y divide-zinc-200 dark:divide-zinc-800 border border-zinc-200 dark:border-zinc-800 rounded-xl max-h-64 overflow-y-auto">
                {servers.map(srv => {
                  const checked = formData.serverIds.includes(srv.id);
                  return (
                    <label
                      key={srv.id}
                      className={`flex items-center justify-between gap-3 px-3.5 py-3 cursor-pointer transition-colors ${
                        checked ? 'bg-emerald-500/5' : 'hover:bg-zinc-50 dark:hover:bg-zinc-900/60'
                      }`}
                    >
                      <span className="flex items-center gap-3 min-w-0">
                        <Checkbox checked={checked} onChange={() => toggleServer(srv.id)} />
                        <span className="min-w-0">
                          <span className="block text-sm font-medium text-zinc-900 dark:text-zinc-100 truncate">
                            {srv.name}
                          </span>
                          <span className="block text-xs font-mono text-zinc-500 [overflow-wrap:anywhere]">
                            {srv.ip} · {srv.location}
                          </span>
                        </span>
                      </span>
                      <span
                        className={`text-xs font-medium whitespace-nowrap shrink-0 ${
                          srv.status === 'online'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-rose-700 dark:text-rose-400'
                        }`}
                      >
                        {srv.status === 'online' ? t('common.online') : t('common.offline')}
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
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

      <ConfirmDialog
        isOpen={Boolean(confirmDeleteGroup)}
        onClose={() => setConfirmDeleteGroup(null)}
        onConfirm={handleDeleteGroup}
        busy={deletingGroup}
        title={fa ? 'حذف گروه سرور' : 'Delete server group'}
        confirmLabel={t('common.delete')}
        tone="danger"
        icon={<Trash2 className="w-4 h-4" />}
      >
        {confirmDeleteGroup && (
          <p>
            {fa
              ? `آیا از حذف گروه «${confirmDeleteGroup.name}» مطمئن هستید؟ کاربران و سرورهای عضو این گروه بدون گروه خواهند شد.`
              : `Delete group "${confirmDeleteGroup.name}"? Assigned users and servers will be detached from this group.`}
          </p>
        )}
      </ConfirmDialog>
    </div>
  );
}
