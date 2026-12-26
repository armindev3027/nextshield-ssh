import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../contexts/AppContext';
import { useLanguage } from '../contexts/LanguageContext';
import { useToast } from '../contexts/ToastContext';
import {
  Activity,
  Download,
  FileText,
  Layers,
  LayoutDashboard,
  Package,
  Plus,
  Radio,
  Search,
  Server,
  Settings,
  Terminal,
  UserPlus,
  Users,
  X,
} from 'lucide-react';

interface CommandItem {
  id: string;
  section: 'actions' | 'pages' | 'users' | 'nodes';
  label: string;
  sublabel?: string;
  icon: React.ComponentType<{ className?: string }>;
  onSelect: () => void;
}

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
}

export function CommandPalette({ isOpen, onClose }: CommandPaletteProps) {
  const { users, servers, exportBackup } = useApp();
  const { t, lang } = useLanguage();
  const { notify } = useToast();
  const navigate = useNavigate();

  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setSelectedIndex(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [isOpen]);

  const items = useMemo<CommandItem[]>(() => {
    const q = query.trim().toLowerCase();
    const list: CommandItem[] = [];

    const quickActions: CommandItem[] = [
      {
        id: 'act-new-user',
        section: 'actions',
        label: t('dashboard.newUser'),
        sublabel: '/admin/clients',
        icon: UserPlus,
        onSelect: () => {
          navigate('/admin/clients?action=new');
          onClose();
        },
      },
      {
        id: 'act-bulk-users',
        section: 'actions',
        label: t('dashboard.bulkUsers'),
        sublabel: '/admin/clients',
        icon: Plus,
        onSelect: () => {
          navigate('/admin/clients?action=bulk');
          onClose();
        },
      },
      {
        id: 'act-connect-node',
        section: 'actions',
        label: t('servers.installCmd'),
        sublabel: '/admin/servers',
        icon: Terminal,
        onSelect: () => {
          navigate('/admin/servers?action=new');
          onClose();
        },
      },
      {
        id: 'act-backup',
        section: 'actions',
        label: t('dashboard.exportBackup'),
        sublabel: 'JSON',
        icon: Download,
        onSelect: async () => {
          onClose();
          try {
            const payload = await exportBackup();
            const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `nextshield-backup-${new Date().toISOString().slice(0, 10)}.json`;
            a.click();
            URL.revokeObjectURL(url);
            notify(lang === 'fa' ? 'فایل بکاپ دانلود شد' : 'Backup downloaded', 'success');
          } catch (err: any) {
            notify(err.message, 'error');
          }
        },
      },
    ];

    const pages: CommandItem[] = [
      { id: 'pg-dash', section: 'pages', label: t('nav.dashboard'), sublabel: '/admin', icon: LayoutDashboard, onSelect: () => { navigate('/admin'); onClose(); } },
      { id: 'pg-clients', section: 'pages', label: t('nav.clients'), sublabel: '/admin/clients', icon: Users, onSelect: () => { navigate('/admin/clients'); onClose(); } },
      { id: 'pg-plans', section: 'pages', label: t('nav.plans'), sublabel: '/admin/plans', icon: Package, onSelect: () => { navigate('/admin/plans'); onClose(); } },
      { id: 'pg-servers', section: 'pages', label: t('nav.servers'), sublabel: '/admin/servers', icon: Server, onSelect: () => { navigate('/admin/servers'); onClose(); } },
      { id: 'pg-groups', section: 'pages', label: t('nav.groups'), sublabel: '/admin/groups', icon: Layers, onSelect: () => { navigate('/admin/groups'); onClose(); } },
      { id: 'pg-sessions', section: 'pages', label: t('nav.sessions'), sublabel: '/admin/sessions', icon: Radio, onSelect: () => { navigate('/admin/sessions'); onClose(); } },
      { id: 'pg-mon', section: 'pages', label: t('nav.monitoring'), sublabel: '/admin/monitoring', icon: Activity, onSelect: () => { navigate('/admin/monitoring'); onClose(); } },
      { id: 'pg-logs', section: 'pages', label: t('nav.logs'), sublabel: '/admin/logs', icon: FileText, onSelect: () => { navigate('/admin/logs'); onClose(); } },
      { id: 'pg-settings', section: 'pages', label: t('nav.settings'), sublabel: '/admin/settings', icon: Settings, onSelect: () => { navigate('/admin/settings'); onClose(); } },
    ];

    const matchedActions = quickActions.filter(i => !q || i.label.toLowerCase().includes(q));
    const matchedPages = pages.filter(i => !q || i.label.toLowerCase().includes(q) || (i.sublabel || '').includes(q));

    const matchedUsers: CommandItem[] = users
      .filter(
        u =>
          !q ||
          u.username.toLowerCase().includes(q) ||
          u.name.toLowerCase().includes(q) ||
          (u.note || '').toLowerCase().includes(q)
      )
      .slice(0, q ? 8 : 4)
      .map(u => ({
        id: `usr-${u.id}`,
        section: 'users',
        label: `${u.name} (${u.username})`,
        sublabel: u.status,
        icon: Users,
        onSelect: () => {
          navigate(`/admin/clients?q=${encodeURIComponent(u.username)}`);
          onClose();
        },
      }));

    const matchedNodes: CommandItem[] = servers
      .filter(
        s =>
          !q ||
          s.name.toLowerCase().includes(q) ||
          s.ip.toLowerCase().includes(q) ||
          s.location.toLowerCase().includes(q)
      )
      .slice(0, q ? 6 : 3)
      .map(s => ({
        id: `srv-${s.id}`,
        section: 'nodes',
        label: s.name,
        sublabel: `${s.ip}:${s.sshPort} · ${s.status}`,
        icon: Server,
        onSelect: () => {
          navigate('/admin/servers');
          onClose();
        },
      }));

    list.push(...matchedActions, ...matchedUsers, ...matchedNodes, ...matchedPages);
    return list;
  }, [query, users, servers, t, lang, navigate, onClose, exportBackup, notify]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex(prev => (items.length > 0 ? (prev + 1) % items.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex(prev => (items.length > 0 ? (prev - 1 + items.length) % items.length : 0));
      } else if (e.key === 'Enter' && items[selectedIndex]) {
        e.preventDefault();
        items[selectedIndex].onSelect();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, items, selectedIndex, onClose]);

  if (!isOpen) return null;

  const sectionLabels: Record<CommandItem['section'], string> = {
    actions: t('cmd.actions'),
    users: t('cmd.users'),
    nodes: t('cmd.nodes'),
    pages: t('cmd.pages'),
  };

  let lastSection: CommandItem['section'] | null = null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] px-4 bg-zinc-950/60 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={t('cmd.trigger')}
    >
      <div
        className="w-full max-w-xl rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 shadow-2xl overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 px-4 h-13 border-b border-zinc-200 dark:border-zinc-800">
          <Search className="w-4 h-4 text-zinc-400 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={t('cmd.placeholder')}
            className="flex-1 bg-transparent text-sm text-zinc-900 dark:text-zinc-50 placeholder-zinc-400 focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.cancel')}
            className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-900"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-[380px] overflow-y-auto p-2 space-y-0.5">
          {items.length === 0 ? (
            <div className="py-10 text-center text-sm text-zinc-500">{t('cmd.noResults')}</div>
          ) : (
            items.map((item, idx) => {
              const showHeader = item.section !== lastSection;
              lastSection = item.section;
              const Icon = item.icon;
              const active = idx === selectedIndex;

              return (
                <React.Fragment key={item.id}>
                  {showHeader && (
                    <div className="px-2.5 pt-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                      {sectionLabels[item.section]}
                    </div>
                  )}
                  <button
                    type="button"
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={item.onSelect}
                    className={`w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-lg text-start text-sm transition-colors ${
                      active
                        ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                        : 'text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-900'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <Icon className="w-4 h-4 shrink-0 opacity-80" />
                      <span className="truncate font-medium">{item.label}</span>
                    </span>
                    {item.sublabel && (
                      <span
                        dir="ltr"
                        className="text-xs font-mono text-zinc-400 dark:text-zinc-500 shrink-0"
                      >
                        {item.sublabel}
                      </span>
                    )}
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>

        <div className="px-4 py-2 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50 flex items-center justify-between text-[11px] text-zinc-500">
          <span>↑↓ {lang === 'fa' ? 'جابه‌جایی' : 'Navigate'} · Enter {lang === 'fa' ? 'اجرا' : 'Select'}</span>
          <span dir="ltr" className="font-mono">ESC</span>
        </div>
      </div>
    </div>
  );
}
