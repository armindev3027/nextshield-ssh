# Quota enforcement: soft cap, default behavior, and Stage 5E decision

## English

### Deployment status and scope

This is an **experimental release** focused on small installs (1–100 accounts); tuning for 5,000 users is out of scope. Earlier isolated tests covered 100 synthetic accounts with **only 1 active account** — this is not a claim of support for 100 concurrent active users. Exact-to-the-second expiry also depends on a healthy `nexus-agent` on each node (plus the panel scheduler/sync queue for panel state); without it, Linux `chage -E` only enforces a daily UTC ceiling date and access may continue past the exact timestamp until the next UTC day boundary.

### Actual default behavior

- The production scheduler runs an initial housekeeping tick about **1.5
  seconds** after panel startup and then polls node usage counters on the normal
  **20-second** housekeeping cadence (subject to node health and single-flight
  protection).
- The experimental predictive sampling flag is **off by default**
  (`NEXTSHIELD_EXPERIMENTAL_QUOTA_PREDICTIVE_SAMPLING` unset/`false`). With the
  flag off, no extra sampling requests are sent; the panel issues the normal
  per-node traffic polls only.
- Usage comes from real IPv4/IPv6 owner counters and the dedicated nftables
  reply counter (`inet nextshield_rx`) plus `NEXUS_QUOTA`. Quota is based on
  network bytes, including protocol headers. Bytes that were never measured by
  an older build cannot be reconstructed.
- When a recorded sample reaches or exceeds the quota, the account transitions
  to `quota_exceeded`; the panel then sends lock/stop commands per node
  (`usermod -L`, terminating live sessions) and verifies stop with a separate
  live-session probe. A node that is offline or cannot be mapped reliably stays
  **unconfirmed/pending** instead of being reported as confirmed.
- The private client dashboard and admin APIs report real counter usage
  separately from client-side session observations; unverified data is marked
  stale rather than turned into definite zero.

### Why this is a soft cap

Quota enforcement is reactive: a sample must first observe usage at or above
the quota, then lock commands and live-stop verification run per node. Bytes
transferred between the last sample and actual process stop, plus bytes already
buffered/in flight after the lock response, can still reach the client.
Therefore:

- **A successful lock is not a guarantee of an exact byte-level cap**, and
  individual totals can overshoot the quota by a large margin — especially at
  higher rates (4×/16× of 204800 B/s), across two nodes, or when the first
  sample is late relative to the start phase.
- Stop confirmation is reported separately from overshoot bytes/percent.
- On an offline node or an unreliable Dropbear node (for example root-owned
  forwarding workers), quota attribution and/or disconnection may not be
  verifiable at all. See [dropbear-compatibility.md](dropbear-compatibility.md);
  the root cause remains an open FAIL item.

### Experimental predictive sampling and Stage 5E decision

When explicitly enabled, the experimental planner may issue extra traffic-only
polls before the next 20-second base tick. It enforces, per node:

- at most **8 extra requests** in any rolling **20-second** window,
- a **minimum 250 ms** interval between extra requests,
- coalescing of all accounts on the same node into one request,
- no extra polls for unlimited accounts or offline/cooldown/incomplete nodes.

Predictive sampling reduces detection latency in some scenarios, but it
increases control traffic and can waste requests on idle/near-quota accounts.
The result at high rates is highly sensitive to the assumed per-node rate: a
more conservative initial estimate reduced first-sample latency for a single
active high-rate stream in simulation, but it also increased idle wasted
requests, hurt sudden-start-after-idle behavior when idle polls exhausted the
budget, and could starve an active stream when many accounts shared a node.
Because no stable improvement was found across the small-install scenarios,
**the conservative initial-rate model was kept in the simulator only and was not
wired into the production scheduler**. Production keeps the current
experimental policy behind the default-off flag.

Simulation results are model-based and must not be mixed with the isolated real
OpenSSH benchmark; the real benchmark uses disposable containers and synthetic
accounts only and reports real panel counter usage and client received payload
bytes separately.

## فارسی

### وضعیت انتشار و دامنه

این نسخه یک **انتشار آزمایشی** با تمرکز روی نصب‌های کوچک (۱ تا ۱۰۰ حساب) است و بهینه‌سازی برای ۵۰۰۰ کاربر خارج از دامنه است. آزمایش‌های ایزولهٔ قبلی ۱۰۰ حساب مصنوعی داشتند که فقط **یک حساب فعال** بود؛ این عدد ادعای پشتیبانی از ۱۰۰ کاربر هم‌زمان فعال نیست. انقضای دقیق تا ثانیه هم به سلامت `nexus-agent` روی هر نود (و زمان‌بند/صف همگام‌سازی پنل برای وضعیت پنل) وابسته است؛ بدون آن، `chage -E` لینوکس فقط سقف تاریخ روزانهٔ UTC را اعمال می‌کند و دسترسی ممکن است تا مرز روز بعد UTC ادامه یابد.

### رفتار واقعی حالت پیش‌فرض

- زمان‌بند اصلی پنل حدود **۱.۵ ثانیه** پس از راه‌اندازی پنل یک تیک اولیه اجرا
  می‌کند و سپس شمارنده‌های مصرف هر نود را در چرخهٔ عادی **هر ۲۰ ثانیه** (با رعایت
  سلامت نود و جلوگیری از درخواست هم‌زمان تکراری) نمونه‌برداری می‌کند.
- پرچم آزمایشی نمونه‌برداری پیش‌نگر به‌صورت **پیش‌فرض خاموش** است
  (`NEXTSHIELD_EXPERIMENTAL_QUOTA_PREDICTIVE_SAMPLING` تنظیم نشده یا `false`).
  در این حالت هیچ درخواست اضافه‌ای ارسال نمی‌شود و فقط نمونه‌برداری عادی هر نود
  انجام می‌گیرد.
- مصرف از شمارنده‌های واقعی مالکیت IPv4/IPv6 و شمارندهٔ پاسخ nftables
  (`inet nextshield_rx`) به‌همراه `NEXUS_QUOTA` به‌دست می‌آید. حجم بر اساس
  بایت‌های شبکه شامل هدرهای پروتکل محاسبه می‌شود و بایت‌هایی که نسخه‌های قدیمی
  اندازه‌گیری نکرده‌اند قابل بازسازی نیستند.
- وقتی نمونهٔ ثبت‌شده به سهمیه برسد یا از آن عبور کند، وضعیت حساب
  `quota_exceeded` می‌شود؛ سپس پنل فرمان قفل/قطع را برای هر نود اجرا می‌کند
  (`usermod -L` و پایان دادن به نشست‌های زنده) و توقف را با یک بررسی جداگانهٔ
  نشست‌های زنده تأیید می‌کند. نود آفلاین یا نودی که انتساب آن قابل اتکا نیست
  به‌صورت **نامشخص/در انتظار** می‌ماند و «تأییدشده» گزارش نمی‌شود.
- پورتال خصوصی کاربر و APIهای مدیریت، مصرف واقعی شمارنده را جدا از مشاهدهٔ
  نشست‌های سمت کلاینت گزارش می‌کنند و دادهٔ تأییدنشده به‌جای صفر قطعی، کهنه
  علامت‌گذاری می‌شود.

### چرا این یک سقف نرم است

اعمال سهمیه واکنشی است: ابتدا باید یک نمونه مصرف را برابر یا بیشتر از سهمیه
ببیند، سپس فرمان قفل و بررسی توقف زنده برای هر نود اجرا شود. بایت‌هایی که بین
آخرین نمونه و توقف واقعی پردازش ردوبدل می‌شوند، به‌علاوهٔ بایت‌های بافرشده یا در
مسیر پس از پاسخ قفل، هنوز ممکن است به کلاینت برسند. بنابراین:

- **موفقیت فرمان قفل تضمین سقف دقیق بایتی نیست** و مصرف واقعی می‌تواند به‌ویژه
  در نرخ‌های بالاتر (۴ و ۱۶ برابر ۲۰۴۸۰۰ بایت‌برثانیه)، در دو نود، یا وقتی اولین
  نمونه نسبت به فاز شروع دیر می‌رسد، از سهمیه بسیار بیشتر شود.
- تأیید توقف جدا از درصد و بایت اضافه‌مصرف گزارش می‌شود.
- در نود آفلاین یا Dropbear نامطمئن (مثلاً پردازش‌های تونل با مالکیت root)،
  انتساب سهمیه و/یا قطع اتصال ممکن است اصلاً قابل تأیید نباشد. جزئیات در
  [dropbear-compatibility.md](dropbear-compatibility.md) آمده و ریشهٔ مشکل همچنان
  مورد باز (FAIL) است.

### نمونه‌برداری پیش‌نگر آزمایشی و تصمیم مرحلهٔ 5E

در صورت فعال‌سازی صریح، برنامه‌ریز آزمایشی ممکن است پیش از تیک عادی ۲۰ ثانیه‌ای
درخواست‌های اضافهٔ فقط-ترافیک بفرستد. برای هر نود این محدودیت‌ها اعمال می‌شود:

- حداکثر **۸ درخواست اضافه** در هر بازهٔ لغزان **۲۰ ثانیه‌ای**،
- فاصلهٔ حداقل **۲۵۰ میلی‌ثانیه** بین درخواست‌های اضافه،
- ادغام همهٔ حساب‌های یک نود در یک درخواست،
- عدم ارسال درخواست اضافه برای حساب‌های نامحدود یا نودهای آفلاین/در کول‌داون/ناقص.

نمونه‌برداری پیش‌نگر در برخی سناریوها تأخیر تشخیص را کم می‌کند، اما ترافیک
کنترل را افزایش می‌دهد و در حساب‌های بیکار یا نزدیک سهمیه درخواست هدر می‌دهد.
نتیجه در نرخ‌های بالا به‌شدت به فرض سرعت هر نود وابسته است: برآورد اولیهٔ
محافظه‌کارانه‌تر در شبیه‌ساز تأخیر اولین نمونه را برای یک جریان فعال پرسرعت
کم کرد، ولی در عوض درخواست‌های هدررفته در حالت بیکار را افزایش داد، در شروع
ناگهانی پس از بیکاری با تمام‌شدن بودجهٔ درخواست‌ها بدتر عمل کرد و در حضور چند
حساب روی یک نود می‌توانست جریان فعال را از بودجه محروم کند. چون بهبود پایدار
در سناریوهای نصب کوچک مشاهده نشد، **مدل برآورد اولیهٔ محافظه‌کارانه فقط در
شبیه‌ساز نگه داشته شد و به زمان‌بند اصلی اضافه نشد**. سیاست آزمایشی فعلی در
پروداکشن پشت همان پرچم خاموش‌به‌صورت‌پیش‌فرض باقی می‌ماند.

نتایج شبیه‌سازی مدل‌محور هستند و نباید با آزمون واقعی ایزولهٔ OpenSSH مخلوط
شوند؛ آزمون واقعی فقط با کانتینرهای موقت و حساب‌های مصنوعی انجام می‌شود و مصرف
واقعی شمارندهٔ پنل و بایت‌های دریافتی کلاینت را جداگانه گزارش می‌کند.
