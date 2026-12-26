import { Link } from 'react-router-dom';
import { Server, Users, UserPlus, ArrowLeft, ArrowRight, Link2 } from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import { useLanguage } from '../contexts/LanguageContext';

export function FleetGuide() {
  const { servers, groups, users } = useApp();
  const { lang } = useLanguage();
  const isFa = lang === 'fa';
  const label = (fa: string, en: string) => (isFa ? fa : en);
  const Arrow = isFa ? ArrowLeft : ArrowRight;

  const totalServers = servers.length;
  const onlineIds = new Set(servers.filter(s => s.status === 'online').map(s => s.id));
  const onlineServers = onlineIds.size;
  const ready = new Set(groups.filter(g => g.serverIds.some(id => onlineIds.has(id))).map(g => g.id));
  const hasReadyGroup = ready.size > 0;
  const hasUsers = users.length > 0;
  const usersWithoutReadyGroup = users.filter(u => u.groupId === null || !ready.has(u.groupId)).length;
  const title = !hasUsers
    ? label('راه‌اندازی اولین اشتراک', 'Set up your first subscription')
    : label('نمای کلی شبکه', 'Network overview');

  type Step = 'servers' | 'groups' | 'users' | 'share';
  const next: Step = !onlineServers ? 'servers' : !hasReadyGroup ? 'groups'
    : !hasUsers || usersWithoutReadyGroup ? 'users' : 'share';

  const helper = (() => {
    if (totalServers === 0) return label('برای شروع، اولین سرور را اضافه کنید.', 'Add your first server to get started.');
    if (onlineServers === 0) return label('سرورهای آفلاین را بررسی کنید تا حداقل یکی آنلاین شود.', 'Check offline servers so at least one is online.');
    if (!hasReadyGroup) return label('حداقل یک سرور آنلاین به گروه اضافه کنید.', 'Create or edit an access group with an online server.');
    if (!hasUsers) return label('یک حساب بسازید، گروه را انتخاب کنید و لینک را آزمایش کنید.', 'Create your first user.');
    if (usersWithoutReadyGroup > 0) return label(usersWithoutReadyGroup + ' کاربر، سرور آنلاین ندارند. گروه آن‌ها را بررسی کنید.', usersWithoutReadyGroup + ' users have no online servers. Check their groups.');
    return label('در بخش کاربران، «ارسال لینک» را بزنید تا صفحهٔ اتصال را ببینید.', 'Choose “Share link” in Users to preview the connection page.');
  })();

  const serversHref = totalServers === 0 ? '/admin/servers?action=new' : '/admin/servers';
  const clientsHref = hasUsers ? '/admin/clients' : '/admin/clients?action=new';

  const stepBase =
    'flex items-center gap-2 rounded-xl px-3 min-h-11 py-2 text-sm transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-white/70';
  const stepActive = 'bg-white/15 ring-1 ring-white/40 font-semibold';
  const stepIdle = 'bg-white/5 hover:bg-white/10';

  return (
    <section className="subscription-banner rounded-2xl p-5 sm:p-6 text-white">
      <div className="relative flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="text-lg sm:text-xl font-bold leading-tight">{title}</h1>
        <p className="text-xs sm:text-sm text-white/80 leading-snug">{helper}</p>
      </div>

      <div className="relative mt-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
        {/* Servers */}
        <Link
          to={serversHref}
          className={`${stepBase} ${next === 'servers' ? stepActive : stepIdle}`}
        >
          <Server size={18} aria-hidden="true" className="shrink-0" />
          <span className="flex-1">
            {label('سرورها', 'Servers')}
            <span className="ms-1 text-white/90">
              {onlineServers}/{totalServers} {label('آنلاین', 'online')}
            </span>
          </span>
          {next === 'servers' && <Arrow size={18} aria-hidden="true" className="shrink-0" />}
        </Link>

        {/* Groups */}
        <Link
          to="/admin/groups"
          className={`${stepBase} ${next === 'groups' ? stepActive : stepIdle}`}
        >
          <Users size={18} aria-hidden="true" className="shrink-0" />
          <span className="flex-1">
            {label('گروه‌های سرور', 'Server groups')}
            <span className="ms-1 text-white/90">
              {ready.size}/{groups.length} {label('آماده', 'ready')}
            </span>
          </span>
          {next === 'groups' && <Arrow size={18} aria-hidden="true" className="shrink-0" />}
        </Link>

        {/* Users + share */}
        <Link
          to={clientsHref}
          className={`${stepBase} ${next === 'users' || next === 'share' ? stepActive : stepIdle}`}
        >
          {next === 'share' ? (
            <Link2 size={18} aria-hidden="true" className="shrink-0" />
          ) : (
            <UserPlus size={18} aria-hidden="true" className="shrink-0" />
          )}
          <span className="flex-1">
            {!hasUsers ? label('ساخت کاربر', 'Create user') : label('کاربران', 'Users') + ' · ' + users.length}
          </span>
          {(next === 'users' || next === 'share') && (
            <Arrow size={18} aria-hidden="true" className="shrink-0" />
          )}
        </Link>
      </div>
    </section>
  );
}
