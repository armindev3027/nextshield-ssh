const purposes = {
  ssh: { fa: 'اتصال مستقیم و معمول', en: 'Standard direct connection' },
  dropbear: { fa: 'اتصال سبک (فقط با سازگاری تأییدشده؛ برای حساب‌های محدود پیش‌فرض پیشنهاد نمی‌شود)', en: 'Lightweight (only when compatibility is confirmed; not recommended by default for limited accounts)' },
  ws: { fa: 'برای برنامه‌های سازگار با وب‌سوکت', en: 'For WebSocket clients' },
  stunnel: { fa: 'اتصال با لایهٔ اضافهٔ TLS', en: 'Additional TLS layer' },
  udpgw: { fa: 'برای تماس و بازی در برنامه‌های سازگار', en: 'Calls and games in supported apps' },
};

export function protocolHint(key: keyof typeof purposes, lang: 'fa' | 'en') {
  return purposes[key][lang];
}
