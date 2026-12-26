import React, { useMemo, useState } from 'react';
import {
  Download,
  ExternalLink,
  Laptop,
  Smartphone,
  Terminal,
  Zap,
} from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';
import { Card } from './ui/Card';

type OsKey = 'android' | 'ios' | 'windows' | 'macos';

interface ClientAppItem {
  id: string;
  name: string;
  badgeEn?: string;
  badgeFa?: string;
  descEn: string;
  descFa: string;
  downloadUrl: string;
  deepLink?: (feedUrl: string, label: string) => string;
}

const APPS_BY_OS: Record<OsKey, ClientAppItem[]> = {
  android: [
    {
      id: 'netmod-android',
      name: 'NetMod Syna',
      badgeEn: 'Recommended',
      badgeFa: 'پیشنهادی',
      descEn: 'Imports Base64 subscription URLs, QR codes, ssh:// URIs, and WebSocket payloads.',
      descFa: 'پشتیبانی کامل از لینک سابسکریپشن Base64، اسکن QR، لینک ssh:// و WebSocket.',
      downloadUrl: 'https://play.google.com/store/apps/details?id=com.netmod.syna',
    },
    {
      id: 'http-custom',
      name: 'HTTP Custom',
      badgeEn: 'WS + UDPGW',
      badgeFa: 'WS + تماس/بازی',
      descEn: 'Ideal for WebSocket Payload, Dropbear, Stunnel TLS, and BadVPN UDPGW.',
      descFa: 'عالی برای اتصال با WebSocket Payload، پورت Dropbear، TLS و UDPGW.',
      downloadUrl: 'https://play.google.com/store/apps/details?id=xyz.easypro.httpcustom',
    },
    {
      id: 'npv-android',
      name: 'NPV Tunnel',
      badgeEn: 'Sub + QR',
      badgeFa: 'لینک اشتراک + QR',
      descEn: 'Clean multi-protocol client supporting SSH, QR import, and subscription feeds.',
      descFa: 'اپلیکیشن سریع با پشتیبانی از SSH، اسکن QR و لینک سابسکریپشن.',
      downloadUrl: 'https://play.google.com/store/apps/details?id=com.napsternetlabs.napsternetv',
    },
    {
      id: 'dark-tunnel',
      name: 'Dark Tunnel',
      badgeEn: 'SSH + TLS',
      badgeFa: 'SSH + TLS',
      descEn: 'Lightweight Android SSH client with WebSocket & Stunnel support.',
      descFa: 'کلاینت سبک اندروید با پشتیبانی از WebSocket و تانل TLS.',
      downloadUrl: 'https://play.google.com/store/apps/details?id=net.darktunnel.app',
    },
  ],
  ios: [
    {
      id: 'npv-ios',
      name: 'NPV Tunnel',
      badgeEn: 'Recommended',
      badgeFa: 'پیشنهادی',
      descEn: 'Native iOS SSH & subscription client with QR import and UDPGW support.',
      descFa: 'بهترین گزینه آیفون برای SSH با پشتیبانی از اسکن QR و لینک سابسکریپشن.',
      downloadUrl: 'https://apps.apple.com/app/npv-tunnel-v2ray-ssh-wireguard/id1629465476',
    },
    {
      id: 'streisand-ios',
      name: 'Streisand',
      badgeEn: '1-Click Import',
      badgeFa: 'افزودن یک‌کلیکی',
      descEn: 'Supports automatic 1-click subscription import directly from Safari.',
      descFa: 'پشتیبانی از افزودن خودکار لینک اشتراک با یک کلیک مستقیم از سافاری.',
      downloadUrl: 'https://apps.apple.com/app/streisand/id6446813697',
      deepLink: (feedUrl: string) => `streisand://import/${encodeURIComponent(feedUrl)}`,
    },
    {
      id: 'v2box-ios',
      name: 'V2Box',
      badgeEn: '1-Click Import',
      badgeFa: 'افزودن یک‌کلیکی',
      descEn: 'Clean iOS subscription client with instant 1-tap subscription deep-link.',
      descFa: 'کلاینت ساده آیفون با قابلیت افزودن مستقیم سابسکریپشن با یک کلیک.',
      downloadUrl: 'https://apps.apple.com/app/v2box-v2ray-client/id6443496088',
      deepLink: (feedUrl: string, label: string) =>
        `v2box://install-sub?url=${encodeURIComponent(feedUrl)}&name=${encodeURIComponent(label)}`,
    },
  ],
  windows: [
    {
      id: 'netmod-pc',
      name: 'NetMod PC',
      badgeEn: 'Recommended',
      badgeFa: 'پیشنهادی ویندوز',
      descEn: 'Full Windows SSH/WS/TLS tunnel client with direct URI & config import.',
      descFa: 'کلاینت کامل ویندوز برای SSH، WebSocket و TLS با قابلیت Import مستقیم.',
      downloadUrl: 'https://sourceforge.net/projects/netmodhttp/',
    },
    {
      id: 'termius-win',
      name: 'Termius',
      badgeEn: 'SSH Client',
      badgeFa: 'کلاینت SSH',
      descEn: 'Modern desktop SSH client for SOCKS5 port-forwarding across devices.',
      descFa: 'کلاینت مدرن دسکتاپ برای مدیریت تانل‌های SSH و SOCKS5.',
      downloadUrl: 'https://termius.com',
    },
  ],
  macos: [
    {
      id: 'termius-mac',
      name: 'Termius',
      badgeEn: 'macOS / Linux',
      badgeFa: 'مک / لینوکس',
      descEn: 'Clean GUI SSH client with saved hosts and SOCKS5 dynamic port forwarding.',
      descFa: 'کلاینت گرافیکی تمیز با قابلیت ذخیره سرورها و فوروارد SOCKS5.',
      downloadUrl: 'https://termius.com',
    },
  ],
};

function detectDefaultOs(): OsKey {
  if (typeof navigator === 'undefined') return 'android';
  const ua = navigator.userAgent || '';
  if (/android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  if (/Win/i.test(ua)) return 'windows';
  if (/Mac|Linux/i.test(ua)) return 'macos';
  return 'android';
}

interface ClientAppsHubProps {
  isActive: boolean;
  base64FeedUrl: string;
  subscriptionLabel: string;
  onDownloadConfig?: () => void;
}

export function ClientAppsHub({
  isActive,
  base64FeedUrl,
  subscriptionLabel,
  onDownloadConfig,
}: ClientAppsHubProps) {
  const { t, lang } = useLanguage();
  const [osTab, setOsTab] = useState<OsKey>(() => detectDefaultOs());

  const apps = useMemo(() => APPS_BY_OS[osTab], [osTab]);

  return (
    <Card className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-zinc-200 dark:border-zinc-800">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            {t('sub.appsTitle')}
          </h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
            {t('sub.appsSubtitle')}
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 rounded-lg bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 overflow-x-auto">
          {(
            [
              { key: 'android' as const, label: 'Android', icon: Smartphone },
              { key: 'ios' as const, label: 'iOS', icon: Smartphone },
              { key: 'windows' as const, label: 'Windows', icon: Laptop },
              { key: 'macos' as const, label: 'macOS / Linux', icon: Terminal },
            ]
          ).map(item => {
            const Icon = item.icon;
            const active = osTab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setOsTab(item.key)}
                className={`px-2.5 py-1.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-zinc-50 shadow-2xs'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* App Cards Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {osTab === 'macos' && (
          <div className="p-3.5 rounded-xl border border-emerald-500/30 bg-emerald-500/5 flex flex-col justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  {lang === 'fa' ? 'ترمینال داخلی OpenSSH' : 'Built-in OpenSSH Terminal'}
                </span>
                <span className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shrink-0">
                  {lang === 'fa' ? 'بدون نیاز به نصب' : 'Zero Install'}
                </span>
              </div>
              <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
                {lang === 'fa'
                  ? 'کافی است دستور SOCKS5 هر سرور را در Terminal اجرا کنید یا فایل کانفیگ آماده را دانلود نمایید.'
                  : 'Run any node SOCKS5 command directly in Terminal, or download the ready OpenSSH config file.'}
              </p>
            </div>
            {isActive && onDownloadConfig && (
              <button
                type="button"
                onClick={onDownloadConfig}
                className="h-8.5 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors w-full sm:w-auto self-start"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{t('sub.downloadConfig')}</span>
              </button>
            )}
          </div>
        )}

        {apps.map(app => {
          const deepLinkHref =
            isActive && base64FeedUrl && app.deepLink
              ? app.deepLink(base64FeedUrl, subscriptionLabel)
              : null;

          return (
            <div
              key={app.id}
              className="p-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/70 flex flex-col justify-between gap-3"
            >
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    {app.name}
                  </span>
                  {(app.badgeFa || app.badgeEn) && (
                    <span className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-zinc-200/70 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 shrink-0">
                      {lang === 'fa' ? app.badgeFa : app.badgeEn}
                    </span>
                  )}
                </div>
                <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
                  {lang === 'fa' ? app.descFa : app.descEn}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {deepLinkHref && (
                  <a
                    href={deepLinkHref}
                    className="h-8 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
                  >
                    <Zap className="w-3.5 h-3.5" />
                    <span>{t('sub.openInApp')}</span>
                  </a>
                )}
                <a
                  href={app.downloadUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="h-8 px-3 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1.5 transition-colors"
                >
                  <Download className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span>{t('sub.downloadApp')}</span>
                  <ExternalLink className="w-3 h-3 text-zinc-400" />
                </a>
              </div>
            </div>
          );
        })}
      </div>

      {/* Concise 3-step Setup Instructions */}
      <div className="pt-2 border-t border-zinc-200/70 dark:border-zinc-800/70">
        {osTab === 'android' && (
          <ol className="text-xs text-zinc-600 dark:text-zinc-300 space-y-1.5 list-decimal list-inside leading-relaxed">
            {lang === 'fa' ? (
              <>
                <li>اپلیکیشن <strong>NetMod Syna</strong> یا <strong>HTTP Custom</strong> را از دکمه دانلود بالا نصب کنید.</li>
                <li>دکمه <strong>«QR کل اشتراک»</strong> را اسکن کنید یا <strong>«کپی لینک سابسکریپشن Base64»</strong> را در بخش Subscription برنامه Import نمایید.</li>
                <li>برای تماس صوتی و بازی آنلاین، <strong>UDPGW</strong> را روی پورت نمایش‌داده‌شده (معمولاً <span className="font-mono">7300</span>) فعال کنید.</li>
              </>
            ) : (
              <>
                <li>Install <strong>NetMod Syna</strong> or <strong>HTTP Custom</strong> using the download buttons above.</li>
                <li>Scan <strong>Subscription QR</strong> or paste the <strong>Base64 Feed URL</strong> into the app&apos;s subscription menu (or copy any single <code className="font-mono">ssh://</code> URI).</li>
                <li>Enable <strong>UDPGW</strong> (default <span className="font-mono">7300</span>) for voice calls and low-latency UDP traffic.</li>
              </>
            )}
          </ol>
        )}

        {osTab === 'ios' && (
          <ol className="text-xs text-zinc-600 dark:text-zinc-300 space-y-1.5 list-decimal list-inside leading-relaxed">
            {lang === 'fa' ? (
              <>
                <li><strong>NPV Tunnel</strong>، <strong>Streisand</strong> یا <strong>V2Box</strong> را از اپ‌استور نصب کنید.</li>
                <li>در Streisand و V2Box می‌توانید مستقیم روی <strong>«افزودن خودکار»</strong> بزنید؛ یا در NPV Tunnel کد <strong>QR کل اشتراک</strong> را اسکن کنید.</li>
                <li>در صورت اختلال روی پورت ۲۲، از پورت جایگزین <strong>Dropbear</strong> یا <strong>Stunnel TLS</strong> استفاده کنید.</li>
              </>
            ) : (
              <>
                <li>Install <strong>NPV Tunnel</strong>, <strong>Streisand</strong>, or <strong>V2Box</strong> from the App Store.</li>
                <li>Tap <strong>1-Click Open</strong> for Streisand/V2Box, or scan <strong>Subscription QR</strong> inside NPV Tunnel.</li>
                <li>If port 22 is throttled by your carrier, switch to the node&apos;s <strong>Dropbear</strong> or <strong>Stunnel TLS</strong> port.</li>
              </>
            )}
          </ol>
        )}

        {osTab === 'windows' && (
          <ol className="text-xs text-zinc-600 dark:text-zinc-300 space-y-1.5 list-decimal list-inside leading-relaxed">
            {lang === 'fa' ? (
              <>
                <li><strong>NetMod PC</strong> را دانلود و نصب کنید؛ سپس لینک <strong>Base64</strong> یا لینک <code className="font-mono" dir="ltr">ssh://</code> سرور را Import نمایید.</li>
                <li>یا بدون نصب برنامه، دستور <strong>SOCKS5</strong> هر سرور را در PowerShell اجرا کرده و رمز عبور تونل را وارد کنید.</li>
                <li>پروکسی مرورگر یا سیستم را روی <code className="font-mono" dir="ltr">SOCKS5 127.0.0.1:1080</code> تنظیم نمایید.</li>
              </>
            ) : (
              <>
                <li>Install <strong>NetMod PC</strong> and import the <strong>Base64 Feed URL</strong> or individual <code className="font-mono">ssh://</code> URIs.</li>
                <li>Alternatively, run the node&apos;s <strong>SOCKS5</strong> command in Windows Terminal / PowerShell and enter your tunnel password.</li>
                <li>Configure your browser or system proxy to <code className="font-mono">SOCKS5 127.0.0.1:1080</code>.</li>
              </>
            )}
          </ol>
        )}

        {osTab === 'macos' && (
          <ol className="text-xs text-zinc-600 dark:text-zinc-300 space-y-1.5 list-decimal list-inside leading-relaxed">
            {lang === 'fa' ? (
              <>
                <li>دستور <strong>SOCKS5</strong> سرور دلخواه را کپی کرده و در Terminal اجرا کنید و رمز اتصال را وارد نمایید.</li>
                <li>یا دکمه <strong>«دانلود کانفیگ»</strong> را بزنید تا بلوک آماده <code className="font-mono" dir="ltr">~/.ssh/config</code> را دریافت کنید.</li>
                <li>پروکسی سیستم یا مرورگر را روی <code className="font-mono" dir="ltr">SOCKS5 127.0.0.1:1080</code> بگذارید.</li>
              </>
            ) : (
              <>
                <li>Copy any node&apos;s <strong>SOCKS5</strong> command, run it in Terminal, and enter your tunnel password.</li>
                <li>Or click <strong>Download Config</strong> to save a ready-to-use <code className="font-mono">~/.ssh/config</code> snippet alongside all URIs.</li>
                <li>Point your system or browser proxy to <code className="font-mono">SOCKS5 127.0.0.1:1080</code>.</li>
              </>
            )}
          </ol>
        )}
      </div>
    </Card>
  );
}
