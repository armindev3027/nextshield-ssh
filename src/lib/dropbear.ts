export type DropbearCompatStatus = 'reliable' | 'unreliable' | 'incomplete' | 'unknown';

/** Empty/never-probed compatibility values are unknown, not confirmed reliable. */
export function normalizeDropbearCompatStatus(raw: unknown): DropbearCompatStatus {
  const value = String(raw ?? '').trim().toLowerCase();
  if (value === 'reliable' || value === 'unreliable' || value === 'incomplete') return value;
  return 'unknown';
}

export function dropbearAdminWarning(
  statusRaw: unknown,
  reason: string | undefined,
  lang: 'fa' | 'en'
): string | null {
  const status = normalizeDropbearCompatStatus(statusRaw);
  if (status === 'reliable') return null;
  const suffix = reason ? ` (${reason})` : '';
  if (lang === 'fa') {
    if (status === 'unknown') {
      return 'سازگاری Dropbear هنوز بررسی و تأیید نشده است (وضعیت نامعلوم). تا تأیید انتساب ترافیک و نشست به حساب، ممکن است سهمیه و قطع اتصال قابل تأیید نباشد و Dropbear برای حساب‌های محدود پیشنهاد نمی‌شود. سرویس‌ها، دسترسی‌های موجود و فایروال خودکار تغییر نکرده‌اند.';
    }
    return `سازگاری Dropbear: ${status}${suffix}. انتساب ترافیک و نشست به حساب مطمئن نیست؛ ممکن است سهمیه و قطع اتصال قابل تأیید نباشد. این روش برای حساب‌های محدود پیشنهاد نمی‌شود و سرویس، دسترسی‌های موجود یا فایروال خودکار تغییر نکرده‌اند؛ در صورت نیاز سرویس را دستی مدیریت کنید.`;
  }
  if (status === 'unknown') {
    return 'Dropbear compatibility has not been verified yet (unknown). Until account-level traffic/session attribution is confirmed, quota enforcement and disconnection may not be verifiable and Dropbear is not recommended for limited accounts. Existing services, access and firewall were not changed automatically.';
  }
  return `Dropbear compatibility: ${status}${suffix}. Account-level traffic/session attribution is unreliable; quota enforcement and disconnection may not be verifiable. This method is not recommended for limited accounts, and existing services, access and firewall were not changed automatically; manage the service manually if needed.`;
}

export function dropbearClientNotice(statusRaw: unknown, lang: 'fa' | 'en'): string {
  const status = normalizeDropbearCompatStatus(statusRaw);
  if (lang === 'fa') {
    if (status === 'unknown') {
      return 'سازگاری Dropbear این نود هنوز تأیید نشده؛ بنابراین برای حساب‌های محدود به‌صورت پیش‌فرض ارائه نشده است.';
    }
    if (status === 'incomplete') {
      return 'وضعیت Dropbear این نود نامعلوم/ناقص است؛ برای حساب‌های محدود به‌صورت پیش‌فرض ارائه نشده و ممکن است سهمیه یا قطع اتصال قابل تأیید نباشد.';
    }
    return 'روش Dropbear این نود به‌دلیل نامطمئن بودن انتساب ترافیک و نشست به حساب، برای حساب‌های محدود به‌صورت پیش‌فرض ارائه نشده و ممکن است سهمیه یا قطع اتصال قابل تأیید نباشد.';
  }
  if (status === 'unknown') {
    return 'Dropbear compatibility on this node has not been confirmed, so it is not offered by default for limited accounts.';
  }
  if (status === 'incomplete') {
    return 'Dropbear compatibility on this node is incomplete/unknown; it is not offered by default for limited accounts and quota or disconnection may not be verifiable.';
  }
  return 'Dropbear is not offered by default for limited accounts on this node because account-level traffic/session attribution is unreliable and quota or disconnection may not be verifiable.';
}
