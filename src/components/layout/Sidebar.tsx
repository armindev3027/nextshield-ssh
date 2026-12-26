import React from 'react';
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

const NAV_ITEMS = [
  { path: '/admin', label: 'nav.dashboard', icon: LayoutDashboard },
  { path: '/admin/clients', label: 'nav.clients', icon: Users },
  { path: '/admin/plans', label: 'nav.plans', icon: Package },
  { path: '/admin/servers', label: 'nav.servers', icon: Server },
  { path: '/admin/groups', label: 'nav.groups', icon: Layers },
  { path: '/admin/sessions', label: 'nav.sessions', icon: Radio },
  { path: '/admin/monitoring', label: 'nav.monitoring', icon: Activity },
  { path: '/admin/logs', label: 'nav.logs', icon: Terminal },
  { path: '/admin/settings', label: 'nav.settings', icon: Settings },
];

export function Sidebar({ isOpen, onClose }: SidebarProps) {
  const { t, isRtl, lang } = useLanguage();
  const { logout, settings, currentUser } = useApp();
  const location = useLocation();
  const navigate = useNavigate();

  const handleLogout = async () => {
    await logout();
    navigate('/');
  };

  const brandName =
    lang === 'fa' ? settings.panelNameFa || settings.panelName : settings.panelName;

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
        } z-50 w-64 border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 flex flex-col transition-transform duration-200 lg:translate-x-0 lg:static shrink-0 ${
          isOpen ? 'translate-x-0' : isRtl ? 'translate-x-full' : '-translate-x-full'
        }`}
      >
        <div className="h-14 flex items-center justify-between px-5 border-b border-zinc-200 dark:border-zinc-800 shrink-0">
          <Link to="/admin" className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-emerald-600 text-white flex items-center justify-center shrink-0">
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

        <nav className="flex-1 py-4 px-3 space-y-0.5 overflow-y-auto">
          {NAV_ITEMS.map(item => {
            const Icon = item.icon;
            const active = location.pathname === item.path;
            return (
              <Link
                key={item.path}
                to={item.path}
                onClick={onClose}
                className={`flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-white dark:bg-zinc-900 text-zinc-950 dark:text-zinc-50 border border-zinc-200 dark:border-zinc-800 shadow-2xs'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100 hover:bg-zinc-200/50 dark:hover:bg-zinc-900/60 border border-transparent'
                }`}
              >
                <Icon
                  className={`w-4 h-4 shrink-0 ${
                    active ? 'text-emerald-600 dark:text-emerald-400' : 'text-zinc-400 dark:text-zinc-500'
                  }`}
                />
                <span className="truncate">{t(item.label)}</span>
              </Link>
            );
          })}
        </nav>

        <div className="p-3 border-t border-zinc-200 dark:border-zinc-800 shrink-0 space-y-2">
          <div className="px-3 py-1.5 flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
            <span className="font-mono truncate">{currentUser?.username || 'admin'}</span>
            <span>{t('common.adminRole')}</span>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            className="flex items-center gap-2.5 w-full px-3 py-2 rounded-lg text-sm font-medium text-zinc-600 dark:text-zinc-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/5 transition-colors whitespace-nowrap"
          >
            <LogOut className="w-4 h-4 shrink-0" />
            <span>{t('nav.logout')}</span>
          </button>
        </div>
      </aside>
    </>
  );
}
