# Dropbear compatibility decision (Stage 5A)

## Observed problem (isolated Ubuntu 24.04, Dropbear 2022.83)

Dropbear can keep an authenticated forwarding worker running as UID `0` (root) when a client uses direct TCP forwarding without running a shell session (for example `ssh -N -L ...`). In that configuration:

- Outbound sockets are owned by UID `0`, so `iptables -m owner --uid-owner <vpn_uid>` and nftables `meta skuid <vpn_uid>` attributes **zero** traffic to the VPN account.
- UID-based session probes cannot see the authenticated user's process. Mapping the root worker back to a user only through auth logs would attribute a **root system process** to a user and would issue `pkill`/`kill` against a root PID.
- A lock command (`usermod -L` + `pkill -u <user>`) can therefore succeed while the root-owned forwarding worker keeps delivering data to the client.

## Decision

1. **UID ownership is mandatory for account-level attribution.** A Dropbear session is attributed to a VPN user only when the live worker UID resolves to that user's account. Root-owned workers (UID 0) are never emitted as user sessions and their traffic is never charged to a user.
2. **Runtime capability detection.** The session probe emits a root-worker marker and requests the auth-log fallback; the fallback verifies `pid -> auth username -> process UID` using `/etc/passwd`. Evidence is classified by `evaluateDropbearCompatibility()`:
   - `reliable`: authenticated workers run under the matching user UID.
   - `unreliable` (`dropbear_worker_runs_as_root` or `dropbear_uid_mismatch`): account attribution/session mapping is not trustworthy.
   - `incomplete` (`dropbear_session_mapping_unmapped` or auth log unavailable): mapping is incomplete; never treated as confirmed.
3. **Reporting, not auto-remediation.** The result is stored on the node (`servers.dropbear_compat` / `dropbear_compat_reason`), logged once as a capability warning, and shown in the admin dashboard, Servers and Monitoring views. No active service, Dropbear configuration, firewall rule, or admin access is changed automatically, and no bulk root process operation is performed.
4. **No default recommendation when unreliable or unconfirmed.** While a node is `unreliable` or `incomplete`, its Dropbear port is omitted from the client portal and public subscription nodes (`dropbearUnreliable: true`). An **unknown/empty compatibility status is never treated as confirmed**: for limited accounts (quota/expiry/connection-limited) Dropbear is offered in the client UI and subscription outputs only when compatibility is confirmed `reliable`; fully unlimited accounts preserve the prior behavior while the status is still reported as `unknown`. Fresh installs default Dropbear **off** (`scripts/setup-node.sh` defaults `ENABLE_DROPBEAR=0`; the installer does not pass a Dropbear override, and re-apply/update preserves an existing managed node's current state using systemd/defaults detection with explicit `--enable-dropbear 0|1` available for an ambiguous/unknown state), and onboarding/forms default Dropbear off. Existing services, settings, admin access and firewall on the node remain untouched for the administrator to manage manually. The Panel explains in admin/client views that quota enforcement and disconnection may not be verifiable when attribution is unreliable or unconfirmed.
5. **Restriction confirmation is independent.** `lock_user` reports command success, live stop confirmation and node reachability separately. A successful `usermod -L` is never labelled `confirmed`; confirmation requires a reliable live probe after the command with no matching user session. Even a confirmed lock is not proof of an exact byte-level quota cap.

## Known limitation / open FAIL item

This change makes the limitation visible and prevents false confirmation, quota bypass via default recommendation, and root-process misattribution. It does **not** make Dropbear forwarding itself run under the VPN user's UID. A full fix requires an architecture change, for example:

- a per-user forwarding helper that drops privileges before opening sockets, or
- a proxy architecture where every tunneled connection is opened by a process owned by the authenticated VPN UID, and
- a reliable lock/kill path that verifies the process owner UID before signalling.

Until that architecture change is implemented and verified on a real isolated Ubuntu 24.04 node, the Dropbear compatibility acceptance item remains **FAIL / open**, and Dropbear is not recommended by default. This limitation is explicitly logged once per node as a capability warning (`source=capabilities`) and is intentionally not auto-remediated.

## فارسی

- **مشکل مشاهده‌شده:** در برخی نسخه‌های Dropbear (مثلاً Ubuntu 24.04 با Dropbear 2022.83) کارگر forwarding بدون شل ممکن است با UID `0` (root) اجرا شود. در این حالت انتساب ترافیک/نشست به حساب کاربری قابل اتکا نیست و ممکن است قفل حساب موفق اعلام شود ولی کارگر root به ارسال داده ادامه دهد.
- **تصمیم:** انتساب ترافیک/نشست فقط با UID کاربر مجاز است؛ کارگر root هرگز به کاربر نسبت داده نمی‌شود. قابلیت در زمان اجرا تشخیص داده می‌شود و وضعیت‌های `reliable`، `unreliable` و `incomplete` گزارش می‌شوند. وضعیت نامعلوم/خالی هرگز «تأییدشده» فرض نمی‌شود و Dropbear برای حساب‌های محدود فقط با وضعیت `reliable` ارائه می‌شود.
- **رفتار پیش‌فرض:** نصب تازه Dropbear را خاموش می‌گذارد (`ENABLE_DROPBEAR=0` در `scripts/setup-node.sh`)؛ نصب‌کننده گزینهٔ Dropbear را override نمی‌کند و اجرای مجدد/به‌روزرسانی وضعیت فعلی نود مدیریت‌شده را با تشخیص systemd/defaults (و امکان `--enable-dropbear 0|1` در حالت نامشخص) حفظ می‌کند. سرویس‌ها، تنظیمات، دسترسی‌ها و فایروال موجود خودکار تغییر نمی‌کنند.
- **مورد باز FAIL:** رفع کامل نیازمند تغییر معماری (helper با کاهش دسترسی یا پروکسی با مالکیت UID کاربر و مسیر قفل/قطع مبتنی بر UID) و آزمون روی نود واقعی ایزوله است.
- **آزمون‌ها:** `rules.test.ts` و `reliability.integration.test.ts` عدم تأیید وضعیت نامعلوم، پنهان‌شدن Dropbear نامطمئن از حساب‌های محدود، پیش‌فرض خاموش و تفکیک موفقیت فرمان قفل از تأیید توقف را پوشش می‌دهند.

## Tests

- `src/backend/domain/rules.test.ts`: strict fallback rejects root/mismatched workers; capability decision; expiry UTC ceiling; enforcement summary and probe validation; quota phase timeline.
- `src/backend/domain/rules.test.ts` (Stage 5E): empty/unknown status is never confirmed; limited accounts only receive Dropbear when `reliable`; install/default-off decisions.
- `src/backend/reliability.integration.test.ts`: root Dropbear worker is not attributed, node capability is persisted/logged/hidden from clients, unknown compatibility is hidden for limited accounts in public subscription and client portal while fully unlimited behavior is preserved, new-server/enrollment defaults keep Dropbear off, lock command success with live/invalid probe stays unconfirmed, and probe failures preserve last-known data.
