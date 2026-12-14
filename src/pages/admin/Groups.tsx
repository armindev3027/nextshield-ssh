import React, { useState } from 'react';
import { useLanguage } from '../../contexts/LanguageContext';
import { useApp } from '../../contexts/AppContext';
import { useToast } from '../../contexts/ToastContext';
import { Card } from '../../components/ui/Card';
import { Modal } from '../../components/ui/Modal';
import { NodeGroup } from '../../types';
import { Plus, Layers, Server as ServerIcon, Trash2, Edit2, Check } from 'lucide-react';

export function AdminGroups() {
  const { t, lang } = useLanguage();
  const { groups, servers, users, createGroup, updateGroup, deleteGroup } = useApp();
  const { notify } = useToast();

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<NodeGroup | null>(null);
  const [confirmDeleteGroup, setConfirmDeleteGroup] = useState<NodeGroup | null>(null);
  const [deletingGroup, setDeletingGroup] = useState(false);
  const [formData, setFormData] = useState<{ name: string; description: string; serverIds: number[] }>({
    name: '',
    description: '',
    serverIds: [],
  });
  const [submitting, setSubmitting] = useState(false);

  const openAdd = () => {
    setEditingGroup(null);
    setFormData({ name: '', description: '', serverIds: servers.length ? [servers[0].id] : [] });
    setIsModalOpen(true);
  };

  const openEdit = (grp: NodeGroup) => {
    setEditingGroup(grp);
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
    setSubmitting(true);
    try {
      if (editingGroup) {
        await updateGroup(editingGroup.id, formData);
        notify(lang === 'fa' ? 'گروه سرور بروزرسانی شد.' : 'Node pool updated.');
      } else {
        await createGroup(formData);
        notify(lang === 'fa' ? 'گروه سرور جدید ساخته شد.' : 'Node pool created.');
      }
      setIsModalOpen(false);
    } catch (err: any) {
      notify(err?.message || 'Operation failed', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-zinc-950 dark:text-zinc-50">
            {t('groups.title')}
          </h1>
          <p className="text-sm text-zinc-500 dark:text-zinc-400 mt-1">{t('groups.subtitle')}</p>
        </div>
        <button
          type="button"
          onClick={openAdd}
          className="h-9.5 sm:h-9 px-4 w-full sm:w-auto rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 transition-colors"
        >
          <Plus className="w-4 h-4" />
          <span>{t('groups.add')}</span>
        </button>
      </div>

      {groups.length === 0 ? (
        <Card className="py-12 text-center">
          <p className="text-sm text-zinc-500 dark:text-zinc-400">{t('groups.empty')}</p>
          <button
            type="button"
            onClick={openAdd}
            className="mt-3 h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium inline-flex items-center gap-1.5"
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
              <Card key={group.id} className="flex flex-col justify-between space-y-4">
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                      <div className="p-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-emerald-600 dark:text-emerald-400 shrink-0">
                        <Layers className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-base font-semibold text-zinc-950 dark:text-zinc-50 truncate">
                          {group.name}
                        </h3>
                        <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                          <span className="font-mono tabular-nums">{assignedUsers}</span>{' '}
                          {lang === 'fa' ? 'کاربر' : 'users'} ·{' '}
                          <span className="font-mono tabular-nums">{assignedServers.length}</span>{' '}
                          {lang === 'fa' ? 'نود' : 'nodes'}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => openEdit(group)}
                        className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-zinc-500 hover:text-zinc-950 dark:hover:text-zinc-50 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-colors"
                        title={t('common.edit')}
                      >
                        <Edit2 className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteGroup(group)}
                        className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-rose-500 hover:bg-rose-500/10 transition-colors"
                        title={t('common.delete')}
                        aria-label={t('common.delete')}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {group.description && (
                    <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-3 leading-relaxed">
                      {group.description}
                    </p>
                  )}
                </div>

                <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-2">
                  {assignedServers.length === 0 ? (
                    <p className="text-xs text-zinc-500 italic">
                      {lang === 'fa' ? 'هیچ نودی عضو این گروه نیست.' : 'No nodes assigned.'}
                    </p>
                  ) : (
                    assignedServers.map(s => (
                      <div key={s.id} className="flex items-center justify-between text-xs py-1">
                        <span className="flex items-center gap-2 text-zinc-800 dark:text-zinc-200 truncate">
                          <ServerIcon className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                          <span className="truncate">{s.name}</span>
                        </span>
                        <span className="font-mono text-zinc-500 shrink-0" dir="ltr">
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
        onClose={() => setIsModalOpen(false)}
        title={editingGroup ? t('groups.edit') : t('groups.add')}
        maxWidth="lg"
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
              form="nextshield-group-form"
              disabled={submitting}
              className="h-9.5 sm:h-9 px-5 sm:min-w-[132px] rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5"
            >
              <Check className="w-4 h-4" />
              <span>{t('common.save')}</span>
            </button>
          </div>
        }
      >
        <form id="nextshield-group-form" onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">{t('groups.name')}</label>
            <input
              required
              type="text"
              value={formData.name}
              onChange={e => setFormData({ ...formData, name: e.target.value })}
              placeholder={lang === 'fa' ? 'مثلاً پلن اروپا ویژه' : 'e.g. EU Low-Latency Pool'}
              className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm text-zinc-900 dark:text-zinc-100"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">{t('groups.description')}</label>
            <input
              type="text"
              value={formData.description}
              onChange={e => setFormData({ ...formData, description: e.target.value })}
              className="w-full h-10 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 text-sm text-zinc-900 dark:text-zinc-100"
            />
          </div>

          <div className="space-y-2">
            <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300 block">{t('groups.nodes')}</label>
            <div className="divide-y divide-zinc-200 dark:divide-zinc-800 border border-zinc-200 dark:border-zinc-800 rounded-lg max-h-56 overflow-y-auto">
              {servers.map(srv => {
                const checked = formData.serverIds.includes(srv.id);
                return (
                  <label
                    key={srv.id}
                    className={`flex items-center justify-between px-3.5 py-2.5 cursor-pointer transition-colors ${
                      checked ? 'bg-emerald-500/5' : 'hover:bg-zinc-50 dark:hover:bg-zinc-900'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleServer(srv.id)}
                        className="w-4 h-4 rounded border-zinc-300 dark:border-zinc-700 text-emerald-600 focus:ring-emerald-500"
                      />
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100 truncate">
                          {srv.name}
                        </p>
                        <p className="text-xs font-mono text-zinc-500">{srv.ip} · {srv.location}</p>
                      </div>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>
        </form>
      </Modal>

      <Modal
        isOpen={Boolean(confirmDeleteGroup)}
        onClose={() => !deletingGroup && setConfirmDeleteGroup(null)}
        title={t('common.delete')}
        maxWidth="md"
        footer={
          confirmDeleteGroup ? (
            <div className="grid grid-cols-2 sm:flex sm:items-center sm:justify-end gap-2.5">
              <button
                type="button"
                disabled={deletingGroup}
                onClick={() => setConfirmDeleteGroup(null)}
                className="h-9.5 sm:h-9 px-4 sm:min-w-[100px] rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-sm font-medium text-zinc-700 dark:text-zinc-300 inline-flex items-center justify-center"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                disabled={deletingGroup}
                onClick={async () => {
                  setDeletingGroup(true);
                  try {
                    await deleteGroup(confirmDeleteGroup.id);
                    setConfirmDeleteGroup(null);
                    notify(lang === 'fa' ? 'گروه حذف شد.' : 'Node pool deleted.');
                  } catch (err: any) {
                    notify(err?.message || (lang === 'fa' ? 'حذف گروه ناموفق بود.' : 'Delete failed'), 'error');
                  } finally {
                    setDeletingGroup(false);
                  }
                }}
                className="h-9.5 sm:h-9 px-4 sm:min-w-[100px] rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-60 text-white text-sm font-medium inline-flex items-center justify-center"
              >
                {t('common.delete')}
              </button>
            </div>
          ) : undefined
        }
      >
        {confirmDeleteGroup && (
          <p className="text-sm text-zinc-600 dark:text-zinc-300 leading-relaxed">
            {lang === 'fa'
              ? `آیا از حذف گروه «${confirmDeleteGroup.name}» مطمئن هستید؟ کاربران و نودهای عضو این گروه بدون گروه خواهند شد.`
              : `Delete node pool "${confirmDeleteGroup.name}"? Assigned users and nodes will be detached from this pool.`}
          </p>
        )}
      </Modal>
    </div>
  );
}
