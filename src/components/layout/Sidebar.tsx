import React, { useEffect } from 'react';
import { useLanguage } from '../../contexts/LanguageContext';
import { useApp } from '../../contexts/AppContext';
import {
  LayoutDashboard,
  Activity,
  Server,
  Layers,
  Package,
  Users,
  Radio,
  Terminal,
  Settings,
  LogOut,
  Shield,
  X,
} from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';

interface SidebarProps {
  isOpen?: boolean;
  onClose?: () => void;
}

type BadgeKey = 'clients' | 'servers' | 'groups' | 'sessions';

const NAV_GROUPS: {
  heading: { fa: string; en: string };
  items: { path: string; label: string; icon: React.ComponentType<{ className?: string }>; badge?: BadgeKey }[];
}[] = [
  {
    heading: { fa: 'مدیریت کاربران', en: 'User management' },
    items: [
      { path: '/admin', label: 'nav.dashboard', icon: LayoutDashboard },
      { path: '/admin/clients', label: 'nav.clients', icon: Users, badge: 'clients' },
      { path: '/admin/plans', label: 'nav.plans', icon: Package },
    ],
  },
  {
    heading: { fa: 'زیرساخت و سرورها', en: 'Infrastructure & servers' },
    items: [
      { path: '/admin/servers', label: 'nav.servers', icon: Server, badge: 'servers' },
      { path: '/admin/groups', label: 'nav.groups', icon: Layers, badge: 'groups' },
      { path: '/admin/sessions', label: 'nav.sessions', icon: Radio, badge: 'sessions' },
    ],
  },
  {
    heading: { fa: 'سیستم', en: 'System' },
    items: [
      { path: '/admin/monitoring', label: 'nav.monitoring', icon: Activity },
      { path: '/admin/logs', label: 'nav.logs', icon: Terminal },
      { path: '/admin/settings', label: 'nav.settings', icon: Settings },
    ],
  },
];

export function Sidebar({ isOpen, onClose }: SidebarProps) {
  const { t, isRtl, lang } = useLanguage();
  const { logout, settings, currentUser, servers, users, groups, sessions } = useApp();
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const handleLogout = async () => {
    await logout();
    navigate('/');
  };

  const brandName =
    lang === 'fa' ? settings.panelNameFa || settings.panelName : settings.panelName;

  const onlineServers = servers.filter(s => s.status === 'online').length;
  const activeSessions = sessions.length;

  const badges: Record<BadgeKey, { text: string; title: string; ltr?: boolean }> = {
    clients: { text: String(users.length), title: t('nav.clients') },
    servers: {
      text: `${onlineServers}/${servers.length}`,
      title: `${t('common.online')} — ${onlineServers}/${servers.length}`,
      ltr: true,
    },
    groups: { text: String(groups.length), title: t('nav.groups') },
    sessions: { text: String(activeSessions), title: t('nav.sessions') },
  };

  return (
    <>
      {isOpen && (
        <div
          className="fixed inset-0 z-40 bg-zinc-950/60 backdrop-blur-[2px] lg:hidden"
          onClick={onClose}
        />
      )}

      <aside
        className={`fixed inset-y-0 ${
          isRtl ? 'right-0 border-l' : 'left-0 border-r'
        } z-50 w-64 border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 flex flex-col transition-transform duration-200 lg:translate-x-0 lg:static shrink-0 ${
          isOpen ? 'translate-x-0' : isRtl ? 'translate-x-full' : '-translate-x-full'
        } ${isOpen ? 'visible' : 'invisible lg:visible'}`}
      >
        <div className="h-14 flex items-center justify-between px-5 border-b border-zinc-200 dark:border-zinc-800 shrink-0">
          <Link to="/admin" className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-emerald-700 text-white flex items-center justify-center shrink-0">
              <Shield className="w-4 h-4" />
            </div>
            <span className="font-semibold text-sm tracking-tight text-zinc-900 dark:text-zinc-50 truncate whitespace-nowrap">
              {brandName}
            </span>
          </Link>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="lg:hidden p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors"
              aria-label={t('nav.closeMenu')}
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <nav className="flex-1 py-3 px-3 overflow-y-auto">
          {NAV_GROUPS.map(group => (
            <div key={group.heading.en} className="mb-3 last:mb-0">
              <div className="px-3 pt-1 pb-1.5 text-xs font-medium text-zinc-600 dark:text-zinc-400">
                {lang === 'fa' ? group.heading.fa : group.heading.en}
              </div>
              <div className="space-y-0.5">
                {group.items.map(item => {
                  const Icon = item.icon;
                  const active = location.pathname === item.path;
                  const badge = item.badge ? badges[item.badge] : null;
                  return (
                    <Link
                      key={item.path}
                      to={item.path}
                      onClick={onClose}
                      aria-current={active ? 'page' : undefined}
                      className={`h-10 flex items-center gap-3 px-3 rounded-lg text-sm transition-colors whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 ${
                        active
                          ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 font-bold'
                          : 'text-zinc-600 dark:text-zinc-400 font-medium hover:text-zinc-950 dark:hover:text-zinc-100 hover:bg-zinc-200/50 dark:hover:bg-zinc-900/60'
                      }`}
                    >
                      <Icon
                        className={`w-[18px] h-[18px] shrink-0 ${
                          active ? 'text-emerald-600 dark:text-emerald-400' : 'text-zinc-400 dark:text-zinc-500'
                        }`}
                      />
                      <span className="truncate flex-1">{t(item.label)}</span>
                      {badge && (
                        <span
                          title={badge.title}
                          dir={badge.ltr ? 'ltr' : undefined}
                          className="ml-auto shrink-0 rounded-md bg-zinc-200/70 dark:bg-zinc-800 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-zinc-600 dark:text-zinc-300"
                        >
                          {badge.text}
                        </span>
                      )}
                    </Link>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        <div className="p-3 border-t border-zinc-200 dark:border-zinc-800 shrink-0 space-y-2">
          <div className="px-3 py-1.5 flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
            <span className="font-mono truncate">{currentUser?.username || 'admin'}</span>
            <span>{t('common.adminRole')}</span>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            className="flex items-center gap-2.5 w-full px-3 py-2 rounded-lg text-sm font-medium text-zinc-600 dark:text-zinc-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/5 transition-colors whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60"
          >
            <LogOut className="w-4 h-4 shrink-0" />
            <span>{t('nav.logout')}</span>
          </button>
        </div>
      </aside>
    </>
  );
}
