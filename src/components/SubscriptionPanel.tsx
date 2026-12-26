import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, Bell, Check, ChevronDown, Copy, Download, ExternalLink, KeyRound } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';
import { useToast } from '../contexts/ToastContext';
import { copyToClipboard } from '../lib/clipboard';
import { buildClientConfigBundle, downloadTextFile } from '../lib/format';
import type { PublicSubscriptionPayload } from '../types';
import { Modal } from './ui/Modal';
import { ConnectWizard } from './ConnectWizard';
import { SubscriptionOverview, type AccountSummary } from './SubscriptionOverview';
import { NodeConnectionCard } from './NodeConnectionCard';

interface Props {
  account: AccountSummary;
  nodes: PublicSubscriptionPayload['nodes'];
  announcements: PublicSubscriptionPayload['announcements'];
  brand: string;
  token?: string;
  portal?: boolean;
  buildCard: () => string;
}

const panel = 'rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-xs';
const divider = 'divide-y divide-zinc-200 dark:divide-zinc-800';
const action = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-zinc-200 dark:border-zinc-700 px-3 text-sm font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800';
const summary = 'flex items-center gap-2 font-medium list-none min-h-12 py-2 [&::-webkit-details-marker]:hidden';

function ConnectionHelp({ udp }: { udp: boolean }) {
  const { lang } = useLanguage();
  const questions = lang === 'fa' ? [
    ['اگر وصل نشدم چه کنم؟', 'وضعیت اشتراک و تعداد دستگاه‌ها را بالای صفحه بررسی کنید. یک سرور آنلاین دیگر را امتحان کنید. اگر لینک پذیرفته نشد، در برنامه یک اتصال SSH بسازید و اطلاعات «تنظیم دستی» و «مشخصات اتصال» را وارد کنید.'],
    ['چرا چند سرور می‌بینم؟', 'این‌ها مسیرهای مختلف همین اشتراک‌اند. فقط یکی را انتخاب کنید. اگر کند بود، سرور دیگری را امتحان کنید.'],
    ['چرا تماس یا بازی کار نمی‌کند؟', udp ? 'در «تنظیم دستی» سروری را پیدا کنید که UDPGW دارد. اگر برنامه این گزینه را دارد، آن را با همان درگاه فعال کنید.' : 'ممکن است تماس یا بازی به UDP نیاز داشته باشد. برای بررسی دسترسی با پشتیبانی تماس بگیرید.'],
  ] : [
    ['What if I can’t connect?', 'Check your plan and device limit above. Try another online server. If import fails, create an SSH profile using Manual setup and Connection details.'],
    ['Why are there multiple servers?', 'They share the same plan. Choose one at a time and switch if it is slow.'],
    ['Why are calls or games not working?', udp ? 'Look for UDPGW in Manual setup. If your app supports it, enable it with the listed port.' : 'Some calls and games need UDP. Ask your provider about availability.'],
  ];
  return (
    <section>
      <h2 className="mb-3 text-base font-bold">{lang === 'fa' ? 'راهنمای اتصال' : 'Connection help'}</h2>
      <div className={panel + ' ' + divider + ' px-4 sm:px-6 text-sm'}>
        {questions.map(([q, a]) => (
          <details key={q} className="group">
            <summary className={summary}>{q}<ChevronDown className="size-4 ms-auto shrink-0 group-open:rotate-180" /></summary>
            <p className="pb-4 leading-7 text-zinc-600 dark:text-zinc-300">{a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

export function SubscriptionPanel({ account, nodes, announcements, brand, token, portal, buildCard }: Props) {
  const { t, lang } = useLanguage();
  const { notify } = useToast();
  const fa = lang === 'fa';
  const [qr, setQr] = useState<number | null>(null);
  const [copied, setCopied] = useState('');
  const [fallback, setFallback] = useState('');
  const [expanded, setExpanded] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const active = account.status === 'active';
  const online = nodes.filter(n => n.status === 'online').length;
  const feed = token && active ? window.location.origin + '/api/users/sub/' + encodeURIComponent(token) + '?format=base64' : '';
  const unavailable = !active ? (fa ? 'برای فعال‌سازی یا تمدید اشتراک با پشتیبانی تماس بگیرید.' : 'Contact your provider to renew or reactivate your plan.')
    : !nodes.length ? (fa ? 'هنوز سروری به اشتراک شما اختصاص داده نشده است. از پشتیبانی بخواهید گروه سرور را بررسی کند.' : 'No servers assigned. Ask your provider to check your server group.')
    : !account.tunnelPassword ? (fa ? 'رمز اتصال در دسترس نیست. از پشتیبانی رمز جدید بگیرید.' : 'Your connection password is missing. Ask your provider for a new one.')
    : !online ? (fa ? 'فعلاً همهٔ سرورها آفلاین‌اند. کمی بعد وضعیت را دوباره بررسی کنید.' : 'All servers are offline. Check again in a few minutes.')
    : !feed ? (fa ? 'لینک عمومی خاموش است. یک سرور را جداگانه کپی کنید یا لینک را در بخش امنیت حساب فعال کنید.' : 'The public link is off. Copy a single server below or enable the link in Account security.')
    : '';

  const copy = async (text: string, id: string, _sensitive = true, message?: string) => {
    if (!active || !text) return;
    if (!await copyToClipboard(text)) {
      setFallback(text);
      return;
    }
    window.clearTimeout(timer.current);
    setCopied(id);
    notify(message || t('common.copied'));
    timer.current = window.setTimeout(() => setCopied(''), 1800);
  };

  const download = () => {
    if (!active) return;
    const content = buildClientConfigBundle({
      brandName: brand, username: account.username, tunnelPassword: account.tunnelPassword, base64FeedUrl: feed, nodes,
    });
    downloadTextFile(content, 'nextshield-' + account.username + '-config.txt');
    notify(fa ? 'دانلود فایل تنظیمات شروع شد.' : 'Configuration download started.');
  };

  return (
    <>
      <SubscriptionOverview account={account} online={online} total={nodes.length} />
      {announcements.map(ann => (
        <aside key={ann.id} className={panel + ' flex items-start gap-3 p-4 text-sm [overflow-wrap:anywhere]'}>
          <Bell className={'size-4 mt-1 shrink-0 ' + (ann.type === 'danger' ? 'text-rose-500' : ann.type === 'warning' ? 'text-amber-500' : 'text-emerald-500')} />
          <div><h2 className="font-bold">{ann.title}</h2><p className="mt-1 leading-6">{ann.message}</p></div>
        </aside>
      ))}
      {unavailable ? (
        <div id="availability" role="status" className="flex items-start gap-3 border border-amber-500/30 bg-amber-500/10 rounded-2xl p-4 text-amber-900 dark:text-amber-200 text-sm leading-7">
          <AlertCircle className="size-5 mt-1 shrink-0" />
          <div>{unavailable}
            {portal && active && !feed && <a className="block font-bold underline" href="#security">{fa ? 'امنیت حساب' : 'Account security'}</a>}
            {active && !online && <button type="button" className="block py-1 font-bold underline" onClick={() => window.location.reload()}>{t('common.refresh')}</button>}
          </div>
        </div>
      ) : (
        <ConnectWizard feed={feed} count={nodes.length} label={brand + ' (' + account.username + ')'} copied={copied === 'feed'} onCopy={() => void copy(feed, 'feed')} />
      )}

      {active && nodes.length > 0 && (
        <section id="servers" className="scroll-mt-20">
          <div className="mb-3 flex items-center flex-wrap gap-2 justify-between">
            <h2 className="text-base font-bold">{fa ? 'سرورهای من' : 'My servers'} ({nodes.length})</h2>
            <span className="text-xs text-zinc-600 dark:text-zinc-400">{fa ? 'برای اتصال فقط یک سرور کافی است.' : 'You only need one server.'}</span>
          </div>
          <div className={panel + ' ' + divider}>
            {[...nodes].sort((a, b) => Number(b.status === 'online') - Number(a.status === 'online')).map(n => (
              <NodeConnectionCard key={n.id} node={n} username={account.username} isActive={active}
                sshUri={n.sshUri} showQr={qr === n.id} onToggleQr={() => setQr(qr === n.id ? null : n.id)}
                copiedId={copied} onCopy={copy} />
            ))}
          </div>
        </section>
      )}
      {active && (
        <details className={panel + ' group px-4 sm:px-6 text-sm'} onToggle={e => setExpanded(e.currentTarget.open)}>
          <summary className={summary}>
            <KeyRound className="size-4" />{fa ? 'مشخصات اتصال و دانلود تنظیمات' : 'Connection details and downloads'}
            <ChevronDown className="size-4 ms-auto shrink-0 group-open:rotate-180" />
          </summary>
          {expanded && (
            <div className="space-y-3 pb-5">
              <p className="text-xs text-zinc-600 dark:text-zinc-400">{fa ? 'کارت مشخصات و فایل تنظیمات شامل اطلاعات خصوصی شما هستند.' : 'The card and file contain private login details.'}</p>
              {[[fa ? 'نام کاربری' : 'Username', account.username], [fa ? 'رمز اتصال' : 'Password', account.tunnelPassword]].map(([title, value]) => value && (
                <div key={title} className="flex flex-wrap items-center gap-3 text-sm">
                  <span>{title}</span><code dir="ltr" className="select-all [overflow-wrap:anywhere]">{value}</code>
                  <button type="button" aria-label={t('common.copy') + ' ' + title} className={action + ' ms-auto'} onClick={() => void copy(value, title)}>
                    {copied === title ? <Check className="size-4" /> : <Copy className="size-4" />}{t('common.copy')}
                  </button>
                </div>
              ))}
              <div className="flex flex-wrap gap-2">
                <button type="button" className={action} onClick={() => void copy(buildCard(), 'card')}><Copy className="size-4" />{t('sub.copyCard')}</button>
                <button type="button" className={action} onClick={download}><Download className="size-4" />{fa ? 'دانلود تنظیمات' : 'Download settings'}</button>
                {portal && feed && <a target="_blank" rel="noreferrer" className={action} href={'/sub/' + encodeURIComponent(token)}><ExternalLink className="size-4" />{fa ? 'صفحهٔ اشتراک' : 'Subscription page'}</a>}
              </div>
            </div>
          )}
        </details>
      )}
      {active && nodes.length > 0 && <ConnectionHelp udp={nodes.some(n => !!n.udpgwPort)} />}
      {active && <Modal isOpen={!!fallback} onClose={() => setFallback('')} title={fa ? 'متن را دستی کپی کنید' : 'Copy manually'}>
        <textarea className="w-full rounded-lg p-3 text-sm bg-zinc-100 dark:bg-zinc-900" dir="ltr" readOnly rows={4}
          aria-label={t('common.copy')} onFocus={e => e.target.select()} value={fallback} />
      </Modal>}
    </>
  );
}
