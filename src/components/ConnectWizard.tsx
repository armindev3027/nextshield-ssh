import React, { useState } from 'react';
import QRCode from 'react-qr-code';
import { Check, Copy, Download, ExternalLink, Laptop, Smartphone } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';

type Os = 'android' | 'ios' | 'windows' | 'macos';
type App = { name: string; url: string; open?: (url: string, label: string) => string };
const apps: Record<Os, App[]> = {
  android: [
    { name: 'NetMod', url: 'https://play.google.com/store/apps/details?id=com.netmod.syna' },
    { name: 'HTTP Custom', url: 'https://play.google.com/store/apps/details?id=xyz.easypro.httpcustom' },
    { name: 'NPV Tunnel', url: 'https://play.google.com/store/apps/details?id=com.napsternetlabs.napsternetv' },
    { name: 'Dark Tunnel', url: 'https://play.google.com/store/apps/details?id=net.darktunnel.app' },
  ],
  ios: [
    { name: 'Streisand', url: 'https://apps.apple.com/app/streisand/id6450534064',
      open: url => 'streisand://import/' + encodeURIComponent(url) },
    { name: 'V2Box', url: 'https://apps.apple.com/app/v2box-v2ray-client/id6446814690',
      open: (url, label) => 'v2box://install-sub?url=' + encodeURIComponent(url) + '&name=' + encodeURIComponent(label) },
    { name: 'NPV Tunnel', url: 'https://apps.apple.com/app/npv-tunnel/id1629465476' },
  ],
  windows: [
    { name: 'NetMod PC', url: 'https://sourceforge.net/projects/netmodhttp/' },
    { name: 'Termius', url: 'https://termius.com' },
  ],
  macos: [{ name: 'Termius', url: 'https://termius.com' }],
};

function detectOs(): Os {
  if (typeof navigator === 'undefined') return 'android';
  const ua = navigator.userAgent;
  if (/android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/i.test(ua) || (/Mac/i.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
  if (/Win/i.test(ua)) return 'windows';
  return /Mac|Linux/i.test(ua) ? 'macos' : 'android';
}

function Step({ number, children }: { number: number; children: React.ReactNode }) {
  return (
    <li className="flex gap-3 relative before:absolute before:start-3.5 before:top-8 before:bottom-1 before:border-s before:border-zinc-200 dark:before:border-zinc-700 last:before:hidden pb-3 sm:pb-5 last:pb-0">
      <span aria-hidden className="size-7 shrink-0 grid place-items-center rounded-full font-bold bg-emerald-500/10 text-emerald-800 dark:text-emerald-300">{number}</span>
      <div className="min-w-0 flex-1 leading-7">{children}</div>
    </li>
  );
}

interface Props {
  feed: string;
  count: number;
  label: string;
  copied: boolean;
  onCopy: () => void;
}

export function ConnectWizard({ feed, count, label, copied, onCopy }: Props) {
  const { lang, t } = useLanguage();
  const fa = lang === 'fa';
  const [os, setOs] = useState(detectOs);
  const platforms: Record<Os, string> = {
    android: fa ? 'اندروید' : 'Android', ios: fa ? 'آیفون و آیپد' : 'iOS',
    windows: fa ? 'ویندوز' : 'Windows', macos: fa ? 'مک و لینوکس' : 'Mac / Linux',
  };
  const [app, ...others] = apps[os];
  const desktop = os === 'macos';
  const launch = app.open?.(feed, label);
  const linkStyle = 'inline-flex items-center gap-1.5 text-emerald-800 dark:text-emerald-300 font-semibold hover:underline underline-offset-4';
  const primary = 'min-h-11 px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white dark:bg-emerald-300 dark:text-zinc-950 dark:hover:bg-emerald-200 inline-flex justify-center items-center gap-2 font-semibold transition-colors';
  const copyLabel = fa ? (count === 1 ? 'کپی لینک سرور' : 'کپی لینک هر ' + count + ' سرور') : (count === 1 ? 'Copy server link' : 'Copy link for all ' + count + ' servers');
  return (
    <section className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 sm:p-6 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-bold">{fa ? 'اتصال در ۳ مرحله' : 'Connect in 3 steps'}</h2>
        <div role="group" aria-label={fa ? 'انتخاب دستگاه' : 'Device'} className="grid grid-cols-4 rounded-xl p-1 w-full sm:w-auto bg-zinc-100 dark:bg-zinc-950 text-xs sm:text-sm">
          {(Object.keys(platforms) as Os[]).map(key => {
            const Icon = key === 'android' || key === 'ios' ? Smartphone : Laptop;
            return <button key={key} type="button" aria-pressed={key === os} onClick={() => setOs(key)}
              className={'inline-flex items-center justify-center gap-1.5 min-h-10 px-1 sm:px-3 rounded-lg transition-colors ' + (key === os
                ? 'bg-white dark:bg-zinc-800 shadow-sm text-emerald-800 dark:text-emerald-300 font-bold'
                : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100')}>
              <Icon className="size-4 hidden lg:block" />{platforms[key]}
            </button>;
          })}
        </div>
      </div>
      <div key={os} className="grid md:grid-cols-[1fr_14rem] gap-3 sm:gap-5 mt-4 sm:mt-6 text-sm">
        <ol className="min-w-0">
          <Step number={1}>
            <div className="flex items-center flex-wrap gap-x-3">
              <h3 className="font-semibold">{fa ? 'برنامهٔ پیشنهادی' : 'Install the recommended app'}</h3>
              <a href={app.url} className={linkStyle} target="_blank" rel="noreferrer">
                <Download className="size-4" />{fa ? 'دانلود' : 'Get'} <bdi>{app.name}</bdi>
              </a>
            </div>
            {others.length > 0 && (
              <details className="text-xs text-zinc-600 dark:text-zinc-400">
                <summary className="w-fit py-2">{fa ? 'برنامه‌های دیگر' : 'Other apps'}</summary>
                <ul className="flex flex-wrap items-center gap-x-4">
                  {others.map(other => (
                    <li key={other.name} className="inline-flex gap-3">
                      <a href={other.url} target="_blank" rel="noreferrer" className="inline-flex gap-1 items-center py-2 hover:underline"><ExternalLink className="size-3.5" />{other.name}</a>
                      {other.open && <a className={linkStyle} href={other.open(feed, label)}>{fa ? 'افزودن به ' : 'Add to '}{other.name}</a>}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </Step>
          <Step number={2}>
            <h3 className="font-semibold">{desktop ? (fa ? 'مشخصات یک سرور را وارد کنید' : 'Enter one server manually') : (fa ? 'اشتراک را به برنامه اضافه کنید' : 'Add your subscription')}</h3>
            <p className="leading-6 text-zinc-600 dark:text-zinc-300">
              {desktop ? (fa ? 'در Termius یک Host بسازید. آدرس و درگاه را از «تنظیم دستی» و نام کاربری و رمز را از «مشخصات اتصال» بردارید.' : 'Create a Host in Termius. Use the address and port under Manual setup and the login under Connection details.')
                : launch ? (fa ? 'اگر برنامه باز نشد، لینک را در بخش اشتراک برنامه وارد کنید.' : 'If the app does not open, paste the link into its subscriptions section.')
                : (fa ? 'در ' + app.name + '، لینک را در بخش اشتراک (Subscription) وارد کنید.' : 'Copy the link and paste it under Subscriptions in ' + app.name + '.')}
            </p>
            <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-2 items-center">
              {desktop && <a className={primary} href="#servers">{fa ? 'انتخاب سرور' : 'Choose a server'}</a>}
              {launch && <a className={primary} href={launch}><ExternalLink className="size-4" />{fa ? 'افزودن به ' : 'Add to '}{app.name}</a>}
              <button type="button" className={launch || desktop ? linkStyle + ' min-h-10' : primary} onClick={onCopy}>
                {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
                {copied ? t('common.copied') : copyLabel}
              </button>
            </div>
          </Step>
          <Step number={3}>
            <h3 className="font-semibold">{desktop ? (fa ? 'پروکسی را تنظیم کنید' : 'Set up the proxy') : (fa ? 'یک سرور آنلاین را انتخاب کنید' : 'Select an online server')}</h3>
            <p className="leading-6 text-zinc-600 dark:text-zinc-300">
              {desktop ? (fa ? 'برای این سرور، انتقال پویای پورت را روی ۱۰۸۰ فعال کنید. در مرورگر، پروکسی SOCKS5 را روی 127.0.0.1 و همین پورت بگذارید.' : 'Start dynamic port forwarding on port 1080 for this host. Set your browser’s SOCKS5 proxy to 127.0.0.1 on that port.')
                : (fa ? 'روی اتصال (Connect) بزنید. اگر سروری ندیدید، از ' : 'Press Connect in the app. If subscriptions or servers are missing, use ')}
              {!desktop && <><a className={linkStyle} href="#servers">{fa ? 'تنظیم دستی سرور' : 'manual setup'}</a>{fa ? ' استفاده کنید.' : '.'}</>}
            </p>
          </Step>
        </ol>
        <figure className="flex md:flex-col items-center justify-center gap-3 md:gap-4 bg-zinc-50 dark:bg-zinc-950/60 rounded-xl p-3 md:p-5 md:text-center">
          <div className="bg-white rounded-xl p-3 md:p-4 shrink-0 w-[49%] max-w-44 md:w-full border border-zinc-200">
            <QRCode value={feed} size={156} className="w-full h-auto" title={fa ? 'کد افزودن اشتراک' : 'Subscription QR code'} />
          </div>
          <figcaption className="leading-6">
            <strong>{fa ? 'اتصال دستگاه دیگر' : 'Using another device?'}</strong>
            <p className="text-xs leading-5 text-zinc-600 dark:text-zinc-400">{fa ? 'این کد را در برنامهٔ سازگار با لینک اشتراک اسکن کنید.' : 'Scan in an app that accepts subscription links.'}</p>
            <span className="text-xs text-zinc-600 dark:text-zinc-400">{fa ? 'لینک و کد خصوصی‌اند.' : 'Keep the code and link private.'}</span>
          </figcaption>
        </figure>
      </div>
    </section>
  );
}
