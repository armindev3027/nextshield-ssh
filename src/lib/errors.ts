export type UiLang = 'en' | 'fa';

const EXACT_ERROR_MAP: Array<{ match: RegExp; fa: string; en: string }> = [
  // Auth & Session
  {
    match: /invalid credentials|invalid username or password|authentication failed/i,
    fa: 'نام کاربری یا رمز عبور نادرست است.',
    en: 'Invalid username or password.',
  },
  {
    match: /too many login attempts|too many enrollment requests/i,
    fa: 'تعداد تلاش‌های شما بیش از حد مجاز بوده است. لطفاً چند دقیقه صبر کنید و دوباره امتحان کنید.',
    en: 'Too many attempts. Please wait a few minutes and try again.',
  },
  {
    match: /initialization is no longer available|admin account is already initialized/i,
    fa: 'راه‌اندازی اولیه قبلاً انجام شده و دیگر در دسترس نیست.',
    en: 'Initial setup is no longer available.',
  },
  {
    match: /authentication required|invalid session token|session expired/i,
    fa: 'نشست شما منقضی شده است. لطفاً دوباره وارد شوید.',
    en: 'Your session has expired. Please sign in again.',
  },
  {
    match: /administrator access required/i,
    fa: 'دسترسی به این بخش فقط برای مدیر امکان‌پذیر است.',
    en: 'Administrator access is required.',
  },
  {
    match: /current password is incorrect/i,
    fa: 'رمز عبور فعلی نادرست است.',
    en: 'Current password is incorrect.',
  },
  {
    match: /password cannot be changed/i,
    fa: 'تغییر رمز عبور در این حالت از طریق تنظیمات سرور کنترل می‌شود.',
    en: 'Password is managed externally by server configuration.',
  },
  {
    match: /username must be 3-32 alphanumeric/i,
    fa: 'نام کاربری باید بین ۳ تا ۳۲ کاراکتر انگلیسی و عدد باشد.',
    en: 'Username must be 3–32 English letters or numbers.',
  },
  {
    match: /new password must be 6-64|password must be 6-64/i,
    fa: 'رمز عبور باید بین ۶ تا ۶۴ کاراکتر انگلیسی بدون فاصله باشد.',
    en: 'Password must be 6–64 visible characters.',
  },
  {
    match: /could not initialize admin account/i,
    fa: 'ساخت حساب مدیر ناموفق بود. لطفاً دوباره تلاش کنید.',
    en: 'Could not initialize administrator account.',
  },

  // Users
  {
    match: /username already exists/i,
    fa: 'این نام کاربری قبلاً ثبت شده است. نام دیگری انتخاب کنید.',
    en: 'This username already exists.',
  },
  {
    match: /username must start with a lowercase letter/i,
    fa: 'نام کاربری باید با حرف کوچک انگلیسی شروع شود (۳ تا ۳۲ کاراکتر مجاز) و جزو نام‌های رزرو سیستم نباشد.',
    en: 'Username must start with a lowercase English letter (3–32 valid characters).',
  },
  {
    match: /password must be 4-64 visible ascii/i,
    fa: 'رمز اتصال باید بین ۴ تا ۶۴ کاراکتر انگلیسی و بدون فاصله باشد.',
    en: 'Password must be 4–64 visible characters without spaces.',
  },
  {
    match: /prefix must start with a lowercase/i,
    fa: 'پیشوند نام کاربری باید با حرف کوچک انگلیسی شروع شود.',
    en: 'Username prefix must start with a lowercase English letter.',
  },
  {
    match: /user not found|client account not found/i,
    fa: 'کاربر مورد نظر یافت نشد.',
    en: 'User account not found.',
  },
  {
    match: /invalid user id/i,
    fa: 'شناسه کاربر نامعتبر است.',
    en: 'Invalid user ID.',
  },
  {
    match: /failed to create user/i,
    fa: 'ساخت کاربر انجام نشد. لطفاً ورودی‌ها را بررسی کنید.',
    en: 'Failed to create user.',
  },

  // Servers, Nodes & Enrollment
  {
    match: /valid node name and ip|valid ip or hostname|valid node ip/i,
    fa: 'لطفاً نام نود و آدرس IP یا دامنه معتبر وارد کنید.',
    en: 'Please enter a valid node name and IP or hostname.',
  },
  {
    match: /node name is required/i,
    fa: 'وارد کردن نام نود الزامی است.',
    en: 'Node name is required.',
  },
  {
    match: /port numbers? must be|invalid port|valid ssh port/i,
    fa: 'شماره پورت باید عددی بین ۱ تا ۶۵۵۳۵ باشد.',
    en: 'Port numbers must be integers between 1 and 65535.',
  },
  {
    match: /invalid ssh host fingerprint/i,
    fa: 'فرمت اثرانگشت SSH سرور نامعتبر است.',
    en: 'Invalid SSH host fingerprint format.',
  },
  {
    match: /invalid panel url/i,
    fa: 'آدرس عمومی پنل معتبر نیست (باید با http یا https شروع شود).',
    en: 'Invalid panel URL (must start with http:// or https://).',
  },
  {
    match: /enrollment token expired|invalid enrollment token/i,
    fa: 'توکن اتصال منقضی شده یا قبلاً استفاده شده است.',
    en: 'Enrollment token has expired or was already used.',
  },
  {
    match: /server not found|target server not found/i,
    fa: 'سرور مورد نظر یافت نشد.',
    en: 'Server not found.',
  },
  {
    match: /invalid protocol or action/i,
    fa: 'پروتکل یا عملیات انتخاب‌شده نامعتبر است.',
    en: 'Invalid protocol or action.',
  },
  {
    match: /protocol command failed/i,
    fa: 'اجرای دستور روی سرویس پروتکل ناموفق بود.',
    en: 'Protocol operation failed.',
  },
  {
    match: /sync queue retry failed/i,
    fa: 'اجرای مجدد صف همگام‌سازی با خطا مواجه شد.',
    en: 'Sync queue retry failed.',
  },

  // Groups, Sessions, Security & Backup
  {
    match: /group name is required/i,
    fa: 'وارد کردن نام گروه الزامی است.',
    en: 'Group name is required.',
  },
  {
    match: /group not found/i,
    fa: 'گروه مورد نظر یافت نشد.',
    en: 'Node pool not found.',
  },
  {
    match: /session not found|invalid session pid/i,
    fa: 'نشست فعال مورد نظر یافت نشد.',
    en: 'Active session not found.',
  },
  {
    match: /title and message are required/i,
    fa: 'وارد کردن عنوان و متن پیام الزامی است.',
    en: 'Title and message are required.',
  },
  {
    match: /valid ipv4 or ipv6/i,
    fa: 'لطفاً یک آدرس IP معتبر (IPv4 یا IPv6) وارد کنید.',
    en: 'Please enter a valid IPv4 or IPv6 address.',
  },
  {
    match: /ban record not found/i,
    fa: 'رکورد مسدودسازی مورد نظر یافت نشد.',
    en: 'Ban record not found.',
  },
  {
    match: /invalid backup file|incompatible schema/i,
    fa: 'فایل بکاپ نامعتبر است یا ساختار آن پشتیبانی نمی‌شود.',
    en: 'Invalid or unsupported backup file.',
  },
  {
    match: /failed to restore backup/i,
    fa: 'بازیابی بکاپ با خطا مواجه شد. لطفاً سلامت فایل را بررسی کنید.',
    en: 'Failed to restore backup file.',
  },
  {
    match: /backup export failed/i,
    fa: 'تهیه خروجی بکاپ با خطا مواجه شد.',
    en: 'Backup export failed.',
  },
  {
    match: /invalid request payload/i,
    fa: 'داده‌های ارسالی نامعتبر هستند.',
    en: 'Invalid request payload.',
  },
  {
    match: /subscription not found/i,
    fa: 'اشتراک مورد نظر یافت نشد.',
    en: 'Subscription not found.',
  },

  // SSH / Network errors sanitized cleanly
  {
    match: /econnrefused|timed out|timeout|enotfound|ehostunreach|network|failed to fetch/i,
    fa: 'امکان برقراری ارتباط با سرور مقصد وجود ندارد. آدرس، پورت و فایروال را بررسی کنید.',
    en: 'Unable to reach target server. Check IP, port, and firewall.',
  },
  {
    match: /all configured authentication methods failed|authentication failed/i,
    fa: 'احراز هویت SSH روی سرور مقصد رد شد. کلید یا اطلاعات ورود را بررسی کنید.',
    en: 'SSH authentication was rejected by the remote host.',
  },
  {
    match: /handshake failed|host verification failed/i,
    fa: 'تایید اثرانگشت امنیتی سرور مقصد ناموفق بود (عدم تطابق Host Key).',
    en: 'SSH host key verification failed (fingerprint mismatch).',
  },
];

export function getActiveUiLang(): UiLang {
  if (typeof document !== 'undefined' && document.documentElement.lang === 'en') {
    return 'en';
  }
  return 'fa';
}

/**
 * Translate and sanitize backend/network errors into natural Persian or English,
 * preventing raw technical/internal server errors from leaking to the UI.
 */
export function localizeApiError(rawMessage: string, status?: number, lang: UiLang = getActiveUiLang()): string {
  const text = String(rawMessage || '').trim();

  for (const rule of EXACT_ERROR_MAP) {
    if (rule.match.test(text)) {
      return lang === 'fa' ? rule.fa : rule.en;
    }
  }

  if (status === 401) {
    return lang === 'fa'
      ? 'اطلاعات ورود نادرست است یا نشست شما منقضی شده است.'
      : 'Invalid credentials or expired session.';
  }
  if (status === 403) {
    return lang === 'fa'
      ? 'شما مجوز انجام این عملیات را ندارید.'
      : 'You do not have permission to perform this action.';
  }
  if (status === 404) {
    return lang === 'fa' ? 'مورد درخواستی یافت نشد.' : 'Requested resource was not found.';
  }
  if (status === 429) {
    return lang === 'fa'
      ? 'تعداد درخواست‌ها بیش از حد مجاز است. لطفاً کمی صبر کنید.'
      : 'Too many requests. Please wait a moment.';
  }
  if (status && status >= 500) {
    return lang === 'fa'
      ? 'خطایی در پردازش درخواست رخ داد. لطفاً لحظاتی بعد دوباره تلاش کنید.'
      : 'Something went wrong while processing your request. Please try again.';
  }

  // Fallback for unknown errors: never expose raw stack/SQL/internal English strings in Persian mode
  if (lang === 'fa') {
    const hasPersian = /[\u0600-\u06FF]/.test(text);
    return hasPersian ? text : 'انجام عملیات با خطا مواجه شد. لطفاً ورودی‌ها را بررسی کرده و دوباره تلاش کنید.';
  }

  return text || 'Request could not be completed. Please try again.';
}
