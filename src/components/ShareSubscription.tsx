import QRCode from 'react-qr-code';
import { Copy, ExternalLink, MessageSquare, QrCode } from 'lucide-react';
import type { VpnUser } from '../types';
import { useLanguage } from '../contexts/LanguageContext';

export function ShareSubscription(props: {
  user: VpnUser;
  assignedCount: number;
  onlineCount: number;
  created: { syncedCount: number; queuedCount: number } | null;
  busy: boolean;
  onCopy: (text: string) => void;
}) {
  const { user, assignedCount, onlineCount, created, busy, onCopy } = props;
  const { t, lang } = useLanguage();

  const subUrl = window.location.origin + '/sub/' + encodeURIComponent(user.subToken);
  const waitingForSync = created && created.syncedCount === 0 && created.queuedCount > 0;
  const blockedReason = busy ? t('share.blocked.busy')
    : user.subEnabled === false ? t('share.blocked.disabled')
    : !user.subToken ? t('share.blocked.noToken')
    : user.status !== 'active' ? t('share.blocked.inactive')
    : !assignedCount ? t('share.note.assignGroup')
    : waitingForSync
    ? (lang === 'fa' ? 'هنوز هیچ سروری همگام نشده است. پس از همگام‌سازی، از «ارسال لینک» در فهرست کاربران استفاده کنید.' : 'No server has synced yet. Use Share link in Users after sync completes.')
    : '';
  const readyMessage = t('share.message.intro') + '\n' + subUrl;

  const hasQueued = !!created && created.queuedCount > 0;

  return (
    <div className="space-y-3 text-sm text-zinc-800 dark:text-zinc-200">
      {created && (
        <div
          className={
            "rounded-lg border px-3 py-2 text-xs " +
            (hasQueued
              ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
              : "border-zinc-200 bg-zinc-50 text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800/60 dark:text-zinc-300")
          }
        >
          {t('share.created.synced')}: {created.syncedCount} · {t('share.created.queued')}: {created.queuedCount}
          {hasQueued && created.syncedCount > 0 && <p className="mt-1 leading-5">{lang === 'fa' ? 'اتصال فقط روی سرورهای همگام‌شده امکان‌پذیر است.' : 'Only synced servers can accept connections.'}</p>}
        </div>
      )}

      {!blockedReason && onlineCount === 0 && (
        <p role="status" className="rounded-lg bg-amber-500/10 px-3 py-2 text-sm leading-6 text-amber-900 dark:text-amber-200">{t('share.note.noOnline')}</p>
      )}

      {blockedReason ? (
        <p className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs text-zinc-600 dark:border-zinc-700 dark:bg-zinc-800/60 dark:text-zinc-400">
          {blockedReason}
        </p>
      ) : (
        <div className="flex flex-col gap-4 sm:flex-row-reverse sm:items-start">
          <figure className="flex shrink-0 flex-col items-center gap-2">
            <div className="rounded-xl bg-white p-4 border border-zinc-200">
              <QRCode value={subUrl} size={144} aria-label={t('share.qr.alt')} />
            </div>
            <figcaption className="text-xs text-zinc-500 dark:text-zinc-400">{t('share.qr.caption')}</figcaption>
          </figure>

          <div className="min-w-0 flex-1 space-y-2">
            <div
              dir="ltr"
              className="select-all break-all rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 font-mono text-xs text-zinc-800 dark:border-zinc-700 dark:bg-zinc-800/60 dark:text-zinc-200"
            >
              {subUrl}
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => onCopy(subUrl)}
                className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-emerald-700 px-3 text-sm font-medium text-white hover:bg-emerald-800"
              >
                <Copy className="h-4 w-4" />
                {t('share.copy.link')}
              </button>

              <a
                href={subUrl}
                target="_blank"
                rel="noreferrer noopener"
                className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-zinc-300 px-3 text-sm font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-600 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                <ExternalLink className="h-4 w-4" />
                {t('share.preview')}
              </a>

              <button
                type="button"
                onClick={() => onCopy(readyMessage)}
                className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-zinc-300 px-3 text-sm font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-600 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                <MessageSquare className="h-4 w-4" />
                {t('share.copy.message')}
              </button>
            </div>

            <p className="flex items-center gap-1 text-xs text-zinc-500 dark:text-zinc-400">
              <QrCode className="h-3.5 w-3.5" />
              {t('share.private.note')}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
