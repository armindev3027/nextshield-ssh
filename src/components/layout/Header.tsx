import React from 'react';
import { useLanguage } from '../../contexts/LanguageContext';
import { useTheme } from '../../contexts/ThemeContext';
import { useApp } from '../../contexts/AppContext';
import { Globe, Moon, Sun, Menu, LogOut, RefreshCw, Search } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';

interface HeaderProps {
  onMenuClick?: () => void;
  onOpenCommandPalette?: () => void;
  showLogout?: boolean;
  isClient?: boolean;
}

const ROUTE_BREADCRUMBS: Record<string, string> = {
  '/admin': 'nav.dashboard',
  '/admin/clients': 'nav.clients',
  '/admin/plans': 'nav.plans',
  '/admin/servers': 'nav.servers',
  '/admin/groups': 'nav.groups',
  '/admin/sessions': 'nav.sessions',
  '/admin/monitoring': 'nav.monitoring',
  '/admin/logs': 'nav.logs',
  '/admin/settings': 'nav.settings',
  '/client': 'client.portalTitle',
};

export function Header({ onMenuClick, onOpenCommandPalette, showLogout, isClient }: HeaderProps) {
  const { lang, setLang, t } = useLanguage();
  const { theme, toggleTheme } = useTheme();
  const { logout, settings, refreshAllAdminData, refreshClientPortal, dataLoading } = useApp();
  const location = useLocation();
  const navigate = useNavigate();

  const brandName =
    lang === 'fa' ? settings.panelNameFa || settings.panelName : settings.panelName;
  const pageKey = ROUTE_BREADCRUMBS[location.pathname] || 'nav.dashboard';

  const handleLogout = async () => {
    await logout();
    navigate('/');
  };

  const handleRefresh = async () => {
    if (isClient) {
      await refreshClientPortal();
    } else {
      await refreshAllAdminData();
    }
  };

  return (
    <header className="h-14 px-3 sm:px-4 md:px-6 border-b border-zinc-200 dark:border-zinc-800 bg-white/90 dark:bg-zinc-950/90 backdrop-blur-md flex items-center justify-between gap-2 sticky top-0 z-20 shrink-0">
      <div className="flex items-center gap-3 min-w-0">
        {onMenuClick && (
          <button
            type="button"
            onClick={onMenuClick}
            className="lg:hidden p-2 -ms-2 rounded-lg text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-900 transition-colors"
            aria-label={t('nav.openMenu')}
          >
            <Menu className="w-5 h-5" />
          </button>
        )}
        <nav aria-label={t('nav.breadcrumb')} className="flex items-center gap-2 text-sm min-w-0">
          <span className="text-zinc-500 dark:text-zinc-400 hidden sm:inline whitespace-nowrap">
            {brandName}
          </span>
          <span className="text-zinc-300 dark:text-zinc-700 hidden sm:inline">/</span>
          <span className="font-semibold text-zinc-900 dark:text-zinc-50 truncate whitespace-nowrap">
            {t(pageKey)}
          </span>
        </nav>
      </div>

      <div className="flex items-center gap-1 sm:gap-2 shrink-0">
        {onOpenCommandPalette && !isClient && (
          <button
            type="button"
            onClick={onOpenCommandPalette}
            aria-label={t('cmd.trigger')}
            className="h-10 px-2 sm:px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-500 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100 hover:border-zinc-300 dark:hover:border-zinc-700 transition-colors inline-flex items-center gap-2 text-xs whitespace-nowrap shrink-0"
          >
            <Search className="w-3.5 h-3.5" />
            <span className="hidden md:inline">{t('cmd.trigger')}</span>
            <kbd
              dir="ltr"
              className="hidden sm:inline-block px-1.5 py-0.5 text-[10px] font-mono rounded border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-500"
            >
              Ctrl K
            </kbd>
          </button>
        )}

        <button
          type="button"
          onClick={handleRefresh}
          disabled={dataLoading}
          className="h-10 px-2 sm:px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-zinc-50 hover:bg-zinc-50 dark:hover:bg-zinc-800 transition-colors inline-flex items-center justify-center gap-1.5 text-xs font-medium whitespace-nowrap shrink-0"
          title={t('common.refresh')}
          aria-label={t('common.refresh')}
        >
          <RefreshCw className={`w-3.5 h-3.5 ${dataLoading ? 'animate-spin' : ''}`} />
          <span className="hidden md:inline">{t('common.refresh')}</span>
        </button>

        <button
          type="button"
          onClick={toggleTheme}
          className="h-10 w-10 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-zinc-50 hover:bg-zinc-50 dark:hover:bg-zinc-800 transition-colors inline-flex items-center justify-center shrink-0"
          title={theme === 'dark' ? t('common.lightMode') : t('common.darkMode')}
          aria-label={theme === 'dark' ? t('common.lightMode') : t('common.darkMode')}
        >
          {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
        </button>

        <button
          type="button"
          onClick={() => setLang(lang === 'en' ? 'fa' : 'en')}
          aria-label={t('common.switchLanguage')}
          className="h-10 px-2 sm:px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-50 dark:hover:bg-zinc-800 transition-colors inline-flex items-center justify-center gap-1.5 text-xs font-medium whitespace-nowrap shrink-0"
        >
          <Globe className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
          <span>{lang === 'en' ? 'فارسی' : 'EN'}</span>
        </button>

        {showLogout && (
          <button
            type="button"
            onClick={handleLogout}
            aria-label={t('nav.logout')}
            className="h-10 px-2 sm:px-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors inline-flex items-center justify-center gap-1.5 text-xs font-medium whitespace-nowrap shrink-0"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{t('nav.logout')}</span>
          </button>
        )}
      </div>
    </header>
  );
}
