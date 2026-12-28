# NextShield SSH — Tunnel & Multi-Node Control Plane

<div align="center">

**A fast, self-hosted, security-hardened control plane for Ubuntu SSH VPN servers and multi-node fleets.**  
Built with **Node.js 22 (built-in `node:sqlite`)**, **Express**, **React 19**, and **Tailwind CSS** — zero native DB build dependencies, bilingual (**Persian RTL + Jalali** & **English LTR**), and Light/Dark themes.

[Architecture](#architecture) · [Quick Install (Ubuntu)](#quick-install-on-ubuntu-2004--2204--2404-lts) · [Docker (Control Plane)](#docker-deployment-control-plane) · [CLI Reference](#cli-management) · [Environment Variables](#environment-variables) · [راهنمای فارسی](#راهنمای-فارسی-نکست‌شیلد)

</div>

---

## Architecture

NextShield SSH separates the **Control Plane** from the **Tunneling Nodes**:

- **Control Plane (Web UI + API + SQLite + Sync Queue)**: Manages administrators, user pools, quotas, expiration policies, SSH key vault, and orchestrates remote nodes over SSH using a bounded concurrency worker pool, per-node circuit breakers, and a persistent outbox sync queue.
- **Ubuntu Tunneling Nodes (`scripts/setup-node.sh`)**: Run **OpenSSH**, **Dropbear**, **BadVPN UDPGW**, **WebSocket-SSH**, **Stunnel4 TLS**, **Fail2Ban**, **NextShield Agent**, and **IPv4/IPv6 `iptables`/`ip6tables` isolation & quota chains** (`NEXUS_ISOLATE` and `NEXUS_QUOTA`). Automatically preserves custom SSH ports and shifts conflicting tunnel ports cleanly.

> **Deployment Mode Difference:**
> - **Ubuntu VPS Installer (`install-panel.sh`)**: Provisions the Control Plane **plus** the complete local Ubuntu node tunneling stack on the same host (and can also manage any number of remote nodes).
> - **Docker Compose**: Runs the **Control Plane only** (non-root `node` container) to orchestrate **remote Ubuntu SSH nodes** enrolled via 1-Command Auto-Join or SSH Bootstrap.

---

## Project Status & Scope (Experimental Release)

NextShield SSH is currently an **experimental release**, not a hardened exact-quota platform. Known limitations:

- **Quota is a soft cap** and can overshoot substantially at higher transfer rates (for example, 4× or 16× of the isolated benchmark baseline); a successful lock is not an exact byte cap. See [docs/quota-soft-cap.md](docs/quota-soft-cap.md).
- **Experimental predictive sampling is off by default** (`NEXTSHIELD_EXPERIMENTAL_QUOTA_PREDICTIVE_SAMPLING` unset/`false`). When enabled it increases control traffic, can waste polls on idle/near-quota accounts, and still cannot guarantee a hard byte limit.
- **Some Dropbear versions are incompatible** with per-account attribution/session mapping (for example root-owned forwarding workers). Unknown or incomplete compatibility is never treated as confirmed; see [docs/dropbear-compatibility.md](docs/dropbear-compatibility.md).
- **Exact-to-the-second expiry depends on a healthy `nexus-agent`** on each node (plus the panel scheduler/sync queue for panel state). If the agent is not running, Linux `chage -E` only enforces a daily UTC ceiling date, so access can continue past the exact timestamp until the next UTC day boundary.
- **Small-fleet focus (1–100 accounts):** earlier isolated tests covered 100 synthetic accounts with **only 1 active account**; do not read that as support for 100 concurrent active users. Optimization for 5,000 users is out of scope.

---

## Key Features

- **1-Command Zero-Password Auto-Join for Remote Nodes**:
  - Generates a **15-minute, single-use, SHA-256-hashed enrollment token** directly from the panel.
  - Installs the panel's **AES-256-GCM-encrypted Ed25519 SSH key**, configures all 5 tunnel protocols, pins the node's **SHA-256 SSH host key fingerprint** (MITM protection), and syncs existing pool users onto the new node.
- **SSH Host-Key TOFU & Strict Fingerprint Pinning**:
  - Auto-Join pins the node's `SHA256:...` host-key fingerprint during enrollment. For manually added nodes, you can **pre-pin** an expected `SHA256:...` fingerprint (e.g., via `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on the target VPS) in the server settings or rely on **Trust On First Use (TOFU)**, which captures the fingerprint on first connection and strictly verifies it with constant-time comparison on every subsequent SSH session.
- **Small-Fleet Multi-Node Stability (focused on 1–100 accounts; 5,000-user tuning is out of scope)**:
  - **Bounded Concurrency Worker Pool** limits concurrent node operations.
  - **Per-Node Circuit Breakers** isolate unreachable/slow nodes automatically so fleet health checks never stall.
  - **Persistent Outbox Sync Queue** replays pending user create/update/lock/delete jobs automatically with exponential backoff once offline nodes recover.
  - **Pre-Flight SSH Connection Tester** verifies reachability, latency (`ms`), OS version, and host fingerprint before saving manual nodes.
- **Complete Ubuntu 20.04 / 22.04 / 24.04 / 26.04 LTS Tunneling Stack**:
  - **OpenSSH** (safe `sshd_config.d` + Ubuntu 24.04 `ssh.socket` override with `sshd -t` validation)
  - **Dropbear** lightweight secondary SSH daemon (port-22 `dpkg` race-safe installer & systemd override)
  - **BadVPN UDPGW** for UDP-over-TCP (voice calls & online gaming)
  - **WebSocket-SSH** hardened Python `asyncio` proxy with concurrency cap & idle timeout, plus built-in WebSocket HTTP Upgrade payload generation for **HTTP Custom / Dark Tunnel** alongside Base64 `ssh://` subscription feeds and QR codes
  - **Stunnel4 TLS** encrypted SSH encapsulation with proper least-privilege certificate permissions
- **Hardened Security & Real User Limits**:
  - **IPv4 + IPv6 Network Isolation (`NEXUS_ISOLATE`)**: Blocks tunnel accounts (`nexus-vpn`) from reaching loopback (`127.0.0.0/8`, `::1/128`), link-local (`169.254.0.0/16`, `fe80::/10`), private RFC1918/ULA (`fc00::/7`) ranges, and the panel port.
  - **Real Per-UID Bandwidth Accounting (`NEXUS_QUOTA`)**: Outbound bytes come from IPv4/IPv6 owner counters. The dedicated nftables table `inet nextshield_rx` counts replies to user-owned connections. Quota is based on network bytes, including protocol headers. A file transfer will generally consume slightly more than its file size.
  - **Upgrading existing nodes**: ensure the `nftables` package and connection tracking are available on each Ubuntu node. Update the node setup script for boot-time restoration. The panel reconciles the accounting rules during sync and polling. Check system logs for incomplete counters. Previously unmeasured downloads cannot be reconstructed. The first poll after a backup restore establishes a baseline for restored accounts.
  - **Quota is a soft cap (actual default behavior):** Every node's usage counters are sampled on the normal **20-second** housekeeping cadence. Only after a sample observes usage at/above the quota does the panel lock the account and stop/verify live sessions per node. Bytes transferred between the last sample and actual stop — plus in-flight/buffered bytes after the lock response — can exceed the quota; overshoot can be large, especially at higher rates (4×/16× of the benchmark baseline), on multiple nodes, or with offline/unreliable nodes. **A successful lock is not a guarantee of an exact byte cap.** Offline nodes and unreliable Dropbear nodes may not confirm quota attribution or disconnection. **Experimental predictive sampling is off by default** (`NEXTSHIELD_EXPERIMENTAL_QUOTA_PREDICTIVE_SAMPLING` unset/`false`); when opted in, it permits at most **eight additional usage polls per eligible node in any rolling 20-second window** with a **250 ms** minimum interval, coalesces users on a node into one request, increases control traffic, can waste polls on idle/near-quota accounts, and still cannot guarantee a hard byte limit. Incomplete nodes wait for the regular poll before resuming extra sampling. Remove the setting or set it to `false` and restart to revert. See [docs/quota-soft-cap.md](docs/quota-soft-cap.md) and [docs/dropbear-compatibility.md](docs/dropbear-compatibility.md).
  - **Connection visibility**: the private client dashboard reports observed sessions, server, protocol, address when available, and first observation time. One device can open multiple sessions. Proxy connections may obscure the address. Usage and session polls are scheduled every 20 seconds, subject to node health. Unconfirmed data is flagged after 90 seconds. Public subscription pages do not reveal individual client addresses.
- **Dropbear compatibility decision**: account-level quota/session attribution requires Dropbear forwarding workers to run under the VPN user's UID. If workers run as root (observed on Ubuntu 24.04 Dropbear 2022.83 with shell-less TCP forwarding), the panel flags the node `unreliable`, never attributes root processes/traffic to users, hides/does not recommend Dropbear for limited accounts (unknown status is not treated as confirmed), defaults Dropbear off for fresh installs and new-node forms, and does not auto-change existing services, settings, access or firewall. Quota enforcement and disconnection may not be verifiable on such nodes; see [docs/dropbear-compatibility.md](docs/dropbear-compatibility.md). Full remediation requires an architecture change and remains an open FAIL item.
  - **Strict `/usr/sbin/nologin` Shell Enforcement**, **Fixed Duration** or **Start on First Connection** expiry, **Max Concurrent Connections** enforcement (`nextshield-agent`), and **Batch User Generation** (up to 50 accounts at once).
  - **First-Run Admin Bootstrap** with `scrypt` password hashing, rate-limited auth, HTTP-only sessions, Fail2Ban IP ban/unban, and atomic JSON backup/restore.

---

## Quick Install on Ubuntu (20.04 / 22.04 / 24.04 / 26.04 LTS)

Run the standalone one-line installer as `root` on a fresh Ubuntu VPS:

```bash
curl -fsSL https://raw.githubusercontent.com/armindev3027/nextshield-ssh/main/scripts/install-panel.sh | sudo bash
```

Enable **Automatic HTTPS (Caddy)** during install (automatically shifts Dropbear/WS/Stunnel off ports 80/443, configures `TRUST_PROXY=loopback`, and sets `PANEL_PUBLIC_URL`):

```bash
curl -fsSL https://raw.githubusercontent.com/armindev3027/nextshield-ssh/main/scripts/install-panel.sh | sudo NEXTSHIELD_DOMAIN=panel.yourdomain.com bash
```

### Release Artifacts, Low-Memory VPS & Source Build Fallback

The installer validates the host before changing anything (run `sudo bash scripts/install-panel.sh --check` to run preflight checks only):

- **Node.js requirement:** Node.js **>= 22.5.0** with a working built-in `node:sqlite` module. Older Node versions are upgraded automatically via NodeSource 22 LTS; missing `node:sqlite` produces an actionable error.
- **Prebuilt release artifact (default):** when a GitHub Release asset named `nextshield-ssh-<tag>-linux-<arch>.tar.gz` is available (published by `.github/workflows/release.yml`), the installer downloads it, verifies its **SHA-256 checksum**, validates `release.json` metadata/architecture/runtime compatibility, and installs it without running Vite/npm builds on the VPS. Artifact layout preserves `dist/public` and `dist/server.cjs` separation; it contains production-only runtime dependencies (`node_modules` with `express`, `dotenv`, `node-ssh`/`ssh2` only), runtime scripts, limitation docs and README, and **never** `.env`, `data/`, `backups/`, SQLite files, vault secrets, private keys, tests or benchmark leftovers. No secrets or runtime databases are packaged. A local preview artifact built from the working tree is not a published GitHub release.
- **Safe source-build fallback:** if no release asset exists for the host architecture/network, the installer clones the repository into a staging directory, checks memory/disk, creates 1 GB swap on low-RAM hosts when needed, sets a bounded V8 heap (`NODE_OPTIONS=--max-old-space-size=...`), builds, validates the staged release, then atomically activates only the application files (`.env`, `data/`, `backups/` and existing user data are never overwritten).
- **Minimum resources:**
  - Prebuilt artifact path: **>= 256 MB RAM** (512 MB recommended) and **>= 512 MB free disk**.
  - Source build fallback: **>= 256 MB RAM** and **>= 1024 MB total RAM+swap** (the installer creates 1 GB swap when needed) plus **>= 2048 MB free disk** (and room for swap on low-RAM hosts).
- **Useful installer environment overrides:**
  - `NEXTSHIELD_USE_RELEASE=auto|always|never` (default `auto`)
  - `NEXTSHIELD_RELEASE_TAG=v1.0.0`, `NEXTSHIELD_RELEASE_URL=...`, `NEXTSHIELD_RELEASE_ARTIFACT=/path/or/url`, `NEXTSHIELD_RELEASE_SHA256=<64-hex>` (pin checksum for stricter verification)
  - `NEXTSHIELD_BUILD_HEAP_MB=512`, `NEXTSHIELD_MIN_DISK_MB=512`, `NEXTSHIELD_SOURCE_MIN_DISK_MB=2048`
- **Local project safety:** running the installer inside an unrelated directory that merely contains `package.json` is rejected; the installer checks `package.json.name === "nextshield-ssh"` plus required project files and otherwise clones the configured repository instead of copying the wrong project.
- **Release identification:** installed releases include `${INSTALL_DIR}/release.json` (version, commit, tag, build timestamp, Node requirement, platform/arch) and `.nextshield-install.json` (install mode, checksum, app entries, rollback pointer). `nextshield status` displays the active release/commit/mode.

The experimental workflow publishes GitHub **prereleases** only. Push a tag matching the `package.json` version or select that existing tag in the Release Artifact workflow. It checks the tag, runs lint/tests/build, packages and verifies the runtime, and publishes the archive, SHA-256 checksum and metadata.

GitHub's latest release lookup skips prereleases. To install a published preview on Linux x64, replace `<tag>` with its actual tag (including the leading `v`). Pin both the installer and the archive. This command fails if the archive is unavailable instead of starting a source build.

```bash
TAG='<tag>'
curl -fsSL "https://raw.githubusercontent.com/armindev3027/nextshield-ssh/${TAG}/scripts/install-panel.sh" | sudo env NEXTSHIELD_USE_RELEASE=always NEXTSHIELD_RELEASE_TAG="${TAG}" bash
```

---

## Joining Remote Ubuntu Nodes (1-Command Auto-Join)

1. Open **Nodes & Protocols → 1-Command Auto-Join** in the panel.
2. Enter the node name, region, target node pool, and desired ports.
3. Run the generated single-use command as `root` on your new Ubuntu VPS:

```bash
curl -fsSL "https://panel.yourdomain.com/api/servers/enroll/script/<single-use-token>" | sudo bash
```

The node configures all tunnel protocols, trusts the panel's Ed25519 public key, pins its SHA-256 SSH host key fingerprint, registers online, and syncs pool users automatically.

---

## Docker Deployment (Control Plane)

> Docker runs the **Control Plane** for managing **remote Ubuntu SSH nodes** (host-level tunnel daemons are not started inside the container).

```bash
git clone https://github.com/armindev3027/nextshield-ssh.git
cd nextshield-ssh
cp .env.example .env
# Edit .env and set a random 64-hex VAULT_SECRET (`openssl rand -hex 32`)
docker compose up -d --build
```

Open `http://<server-ip>:3000` (or your configured `PORT`) in your browser to complete First-Run Admin Setup.

---

## CLI Management

After Ubuntu VPS installation, manage the control plane and local node using `nextshield` and `nextshield-node` (backward-compatible `nexus` and `nexus-node` symlinks are also installed):

```bash
nextshield              # Interactive control plane menu
nextshield status       # Show release, panel, tunnel services, API ping, DB size (including WAL), host telemetry
nextshield doctor       # Self-diagnose Node/node:sqlite, .env, SQLite integrity, services, and firewall chains
nextshield backup       # Create & verify a hot SQLite snapshot (retains latest 14; mode 600)
nextshield update       # Mandatory verified DB backup, staged artifact/source release, bounded health check, auto-rollback
nextshield update --reapply-node
                        # Same as update, then re-apply local node tunnel/firewall stack non-interactively
nextshield rollback     # Restore the previous staged release after making another verified DB backup
nextshield port 8440    # Change panel port (updates .env, Caddyfile, UFW, and restarts)
nextshield domain fqdn  # Configure/update domain & Caddy Auto-HTTPS
nextshield reset-admin  # Reset admin accounts to re-enable First-Run setup
nextshield cleanup [--yes] [--revert-ssh]
                        # Verified backup + reversible service/config cleanup; keeps data and OS users
nextshield uninstall [--yes] [--purge] [--revert-ssh]
                        # Verified backup + cleanup; --purge additionally deletes app files and /etc/nexus-panel

nextshield-node         # Interactive local node CLI (status, sessions, logs, firewall, doctor)
```

### Backup & Restore Formats (Exact Contents)

| Format | Created by | Contents | Excludes / notes |
| :--- | :--- | :--- | :--- |
| **SQLite hot snapshot** (`nextshield-db-<timestamp>.sqlite`) | `nextshield backup`, pre-update/pre-rollback backup, pre-uninstall bundle | Complete SQLite database snapshot created with SQLite `VACUUM INTO`, then verified with `PRAGMA integrity_check = ok`. Includes every table: `admins` (password hashes), `auth_sessions`, `servers` (including encrypted SSH credentials), `groups`, `users` (password hashes + encrypted tunnel passwords), `plans`, `announcements`, `settings`, `logs`, `sessions`, `node_enrollments`, `node_sync_queue`, `banned_ips`. File mode `600`, backup directory mode `700`; retention keeps the latest 14 matching `nextshield-db-*.sqlite` / legacy `nexus-db-*.sqlite`. | Does **not** contain `.env`, `data/.vault_secret`, node OS configs, or release files. Encrypted columns require the same `VAULT_SECRET`/vault secret to decrypt. Command fails (never reports success) if the snapshot is invalid, the DB is missing, or free disk space is insufficient. |
| **Web UI JSON backup** (`nextshield-backup-YYYY-MM-DD.json`, schema v2) | Admin panel Settings → Backup (or `GET /api/system/backup/export`) | `servers` (all columns incl. `encrypted_secret`), `groups`, `users` (incl. password hashes and encrypted tunnel passwords), `plans`, `announcements`, and safe `settings` excluding internal cryptographic keys (`controlPlanePublicKey`, `controlPlanePrivateKeyEnc`, `controlPlaneKeyFingerprint` are stripped). | **Admins and admin password hashes are NOT included** (restore preserves existing admins and active admin session). Sessions, node enrollments, sync queue and banned IPs are wiped/rebuilt on restore. Restore replaces DB rows only; it does **not** remove/re-sync OS users on nodes (manual node reconciliation/re-apply may be needed) and does not restore the vault secret. |
| **Pre-uninstall backup bundle** (`/root/nextshield-uninstall-backup-<timestamp>/`, mode `700`) | `nextshield uninstall` / `nextshield cleanup` (and `scripts/nextshield-ops.sh create-uninstall-bundle`) | `data/database.sqlite` (verified SQLite snapshot), other files from `${INSTALL_DIR}/data` such as `.vault_secret` (mode 600), `config/.env` (mode 600), `config/release.json`, `config/install.json`, copies of NextShield-owned `/etc/nexus-panel`, SSH/Dropbear/Stunnel/Fail2Ban/Caddy/systemd drop-ins and helper scripts under `etc/`, `MANIFEST.txt`, and `SHA256SUMS` verified after creation. | Contains secrets (`.env`, vault key) — keep private. Does not contain VPN OS users (they are never deleted automatically) or unrelated app data. Required before any destructive uninstall step; uninstall aborts if creation/verification fails. |

### Update, Rollback & Uninstall Safety

- **Update (`nextshield update`)** refuses to continue if the mandatory verified DB backup fails. It stages/validates the new release (prebuilt artifact preferred, safe source fallback) in a temporary directory before stopping the panel, preserves `.env`, `data/`, vault secret, backups and unrelated files, swaps only application entries, starts the panel, and waits with **bounded retries** (`NEXTSHIELD_HEALTH_RETRIES`, default 60 attempts; `NEXTSHIELD_HEALTH_INTERVAL`, default 2s). On failure/health timeout it automatically restores the previous application files and restarts the old release. The previous app snapshot is kept under `${INSTALL_DIR}/backups/rollback-*` and can be restored with `nextshield rollback`. Rollback restores application files and metadata (and the git checkout for source installs); database migrations are **not** automatically reversed—use the verified pre-update SQLite snapshot if you also need to restore database contents.
- **Node stack after update:** non-interactive updates do not silently re-apply node tunnel/firewall setup. They print the exact `setup-node.sh` command; use `nextshield update --reapply-node` to apply it automatically.
- **Uninstall is split into two stages:**
  1. **Reversible cleanup** (`nextshield cleanup` or the first stage of `nextshield uninstall`): requires a verified pre-uninstall backup bundle; stops/disables only NextShield services; removes only NextShield-owned systemd units/helper scripts/firewall chains/drop-ins and its Caddy snippet. It preserves `${INSTALL_DIR}` (DB, `.env`, `data/`, backups), `/etc/nexus-panel`, the CLI, and **all VPN operating-system users**. It preserves custom OpenSSH ports/drop-ins by default (only reverts when `--revert-ssh` is explicitly given or interactively confirmed), validates `sshd -t` before restarting SSH, and never touches OpenSSH itself or unrelated applications.
  2. **Irreversible purge** (`nextshield uninstall --purge`, or a separate interactive `PURGE` confirmation): only after the verified backup bundle exists, deletes `${INSTALL_DIR}`, `/etc/nexus-panel` and NextShield CLI files. It **never deletes operating-system users**; the cleanup output and `MANIFEST.txt` list retained VPN users and a manual cleanup command. The backup bundle under `/root/nextshield-uninstall-backup-*` is retained.
- **Database size in `nextshield status`** reports main DB + `-wal` + `-shm` combined, so WAL-buffered data is visible instead of showing a misleading 4 KB main file.

---

## Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `NODE_ENV` | `production` | Runtime mode (`production` serves built `dist/`, `development` attaches Vite middleware) |
| `PORT` | `3000` | HTTP server port for the control plane |
| `HOST` | `0.0.0.0` | Network interface bind address |
| `VAULT_SECRET` | *(auto-generated file fallback)* | Master secret (16+ chars, recommended 64 hex) for AES-256-GCM credential encryption |
| `TRUST_PROXY` | `false` | Express proxy trust (`false`, `loopback`, or integer hop count; set `loopback` behind Caddy/Nginx) |
| `PANEL_PUBLIC_URL` | `""` | Canonical public URL (`https://panel.example.com`) for enrollment scripts & subscription links |
| `COOKIE_SAME_SITE` | `lax` | Session cookie `SameSite` policy (`lax`, `strict`, `none`) |
| `NEXTSHIELD_DATA_DIR` | `./data` | Directory for SQLite database, control-plane SSH keys, and fallback vault key |
| `NEXTSHIELD_ENABLE_HOST_EXEC` | `false` | Enables local Ubuntu OS command execution (`true` on VPS install, `false` in Docker) |
| `NEXTSHIELD_SANDBOX_MODE` | `false` | Simulates SSH/OS operations without modifying host state (dev/demo only) |
| `NEXTSHIELD_SSH_TIMEOUT_MS` | `30000` | Remote SSH command timeout in ms (`5000`–`300000`) |
| `ADMIN_USERNAME` | `""` | Optional env-configured admin username (leave empty for First-Run Web Setup) |
| `ADMIN_PASSWORD` | `""` | Optional env-configured admin password (leave empty for First-Run Web Setup) |
| `NEXUS_PUBLIC_IP` | `127.0.0.1` | Public IP seeded for Primary Ubuntu Host on first DB initialization |
| `NEXUS_SSH_PORT` | `22` | OpenSSH port seeded on first DB initialization |
| `NEXUS_DROPBEAR_PORT` | `443` | Dropbear port seeded on first DB initialization |
| `NEXUS_WS_PORT` | `80` | WebSocket-SSH port seeded on first DB initialization |
| `NEXUS_STUNNEL_PORT` | `444` | Stunnel4 TLS port seeded on first DB initialization |
| `NEXUS_UDPGW_PORT` | `7300` | BadVPN UDPGW port seeded on first DB initialization |

---

## Local Development

Requires **Node.js 22.5+** (for built-in `node:sqlite`):

```bash
npm install
npm run dev
```

Frontend libraries are development/build-time dependencies; `npm ci --omit=dev` installs only backend runtime dependencies (`express`, `dotenv`, `node-ssh`/`ssh2`). Release artifacts include production-only `node_modules` and prune test fixtures (such as `ssh2/test`) so no key/test material or secrets are packaged.

---

<div dir="rtl">

## راهنمای فارسی (نکست‌شیلد)

**نکست‌شیلد (NextShield SSH)** یک پنل کنترل تحت وب سبک، سریع و امن برای مدیریت سرورهای وی‌پی‌ان SSH روی اوبونتو (تک‌سروره محلی + مدیریت چند نود ریموت برای ناوگان‌های کوچک) است.

### وضعیت انتشار آزمایشی و محدودیت‌ها
- این نسخه **انتشار آزمایشی** است، نه یک سامانهٔ سهمیهٔ سخت و دقیق. **سقف سهمیه نرم است** و موفقیت فرمان قفل تضمین سقف دقیق بایتی نیست؛ در نرخ‌های بالاتر (مثلاً ۴ یا ۱۶ برابر مبنای آزمون) اضافه‌مصرف می‌تواند بسیار زیاد باشد. جزئیات در `docs/quota-soft-cap.md`.
- **نمونه‌برداری پیش‌نگر آزمایشی پیش‌فرض خاموش است**؛ در صورت فعال‌سازی ترافیک کنترل را بیشتر می‌کند، در حالت بیکار/نزدیک سهمیه هدر می‌رود و باز هم سقف دقیق بایتی را تضمین نمی‌کند.
- **Dropbear در برخی نسخه‌ها با انتساب ترافیک/نشست سازگار نیست** (مثلاً کارگرهای forwarding با مالکیت root). وضعیت نامعلوم یا ناقص هرگز «تأییدشده» فرض نمی‌شود و Dropbear برای حساب‌های محدود پیشنهاد نمی‌شود. جزئیات در `docs/dropbear-compatibility.md`.
- **انقضای دقیق تا ثانیه** به سلامت `nexus-agent` روی هر نود (و زمان‌بند/صف همگام‌سازی پنل برای وضعیت پنل) وابسته است؛ اگر عامل اجرا نشود، `chage -E` لینوکس فقط سقف تاریخ روزانهٔ UTC را اعمال می‌کند و دسترسی ممکن است تا مرز روز بعد ادامه یابد.
- **تمرکز روی ناوگان کوچک (۱ تا ۱۰۰ حساب):** در آزمایش‌های ایزولهٔ قبلی ۱۰۰ حساب مصنوعی وجود داشت که فقط **یک حساب فعال** بود؛ این عدد ادعای پشتیبانی از ۱۰۰ کاربر هم‌زمان فعال نیست. بهینه‌سازی برای ۵۰۰۰ کاربر خارج از دامنه است.

### حداقل منابع
- مسیر آرتیفکت آماده: حداقل **۲۵۶ مگابایت RAM** (۵۱۲ مگابایت توصیه‌شده) و حداقل **۵۱۲ مگابایت دیسک آزاد**.
- ساخت از سورس: حداقل **۲۵۶ مگابایت RAM** و مجموع **RAM + swap حداقل ۱۰۲۴ مگابایت** (در صورت نیاز ۱ گیگابایت swap ساخته می‌شود) و حداقل **۲۰۴۸ مگابایت دیسک آزاد** (به‌علاوه فضای swap در میزبان کم‌حافظه).

### امکانات کلیدی
- **اتصال خودکار نود با یک دستور امن:** تولید توکن ۱۵ دقیقه‌ای و یک‌بارمصرف در پنل؛ نصب خودکار کلید `Ed25519`، راه‌اندازی هر ۵ پروتکل، پین کردن اثرانگشت SSH (محافظت در برابر حملات میانی) و همگام‌سازی خودکار کاربران گروه.
- **پایداری چندنودی برای ناوگان کوچک:** مدیریت صف هم‌زمانی محدود (Worker Pool)، قطع‌کننده مدار (Circuit Breaker) برای ایزوله‌سازی نودهای آفلاین و **صف همگام‌سازی ماندگار** برای اعمال خودکار تغییرات پس از آنلاین شدن نودها.
- **پشتیبانی کامل از ۵ پروتکل تونل روی Ubuntu 20.04–26.04 LTS:** OpenSSH (سازگار با `ssh.socket` اوبونتو ۲۴.۰۴/۲۶.۰۴ و حفظ خودکار پورت فعلی SSH)، Dropbear، BadVPN UDPGW (تماس و بازی)، WebSocket-SSH و Stunnel TLS با جابه‌جایی هوشمند پورت‌های اشغال‌شده.
- **سازگاری Dropbear و حساب‌های محدود:** سهمیه و نشست فقط وقتی قابل اتکاست که پردازش‌های تونل Dropbear با UID کاربر اجرا شوند. اگر کارگرهای Dropbear با root اجرا شوند، پنل نود را `unreliable` علامت می‌زند، ترافیک/نشست را به کاربر نسبت نمی‌دهد، ممکن است سهمیه و قطع اتصال قابل تأیید نباشد و Dropbear برای حساب‌های محدود پیشنهاد نمی‌شود. وضعیت نامعلوم/خالی هرگز «سازگار تأییدشده» فرض نمی‌شود. در نصب تازه و فرم‌های نود جدید Dropbear پیش‌فرض خاموش است؛ سرویس‌ها، تنظیمات، دسترسی‌ها و فایروال موجود خودکار تغییر نمی‌کنند. جزئیات در `docs/dropbear-compatibility.md` (مورد باز FAIL).
- **محدودیت‌های واقعی و ایزوله‌سازی IPv4 + IPv6:** محاسبه حجم واقعی با `iptables` و `ip6tables` (`NEXUS_QUOTA`)، مسدودسازی دسترسی کاربران تونل به شبکه داخلی و پورت پنل (`NEXUS_ISOLATE`)، انقضا از اولین اتصال، کنترل تعداد نشست هم‌زمان، ساخت دسته‌ای تا ۵۰ اکانت و پورتال اختصاصی کاربر با QR Code.
- **سقف نرم سهمیه و رفتار پیش‌فرض:** مصرف هر نود در چرخهٔ عادی **۲۰ ثانیه‌ای** نمونه‌برداری می‌شود و قفل/قطع و تأیید توقف فقط پس از مشاهدهٔ مصرف برابر یا بیشتر از سهمیه اجرا می‌شود؛ بنابراین بایت‌های بین آخرین نمونه و توقف واقعی (و بایت‌های در مسیر پس از پاسخ قفل) می‌توانند از سهمیه عبور کنند؛ اضافه‌مصرف به‌ویژه در نرخ‌های بالا (۴×/۱۶× مبنای آزمون)، چند نود، یا نود آفلاین/Dropbear نامطمئن می‌تواند زیاد باشد و **موفقیت قفل به معنی سقف دقیق بایتی نیست**. نمونه‌برداری پیش‌نگر آزمایشی به‌صورت **پیش‌فرض خاموش** است؛ در صورت فعال‌سازی حداکثر **۸ درخواست اضافه برای هر نود در هر بازهٔ لغزان ۲۰ ثانیه** با فاصلهٔ حداقل **۲۵۰ میلی‌ثانیه** دارد، درخواست کاربران یک نود را ادغام می‌کند، ترافیک کنترل را افزایش می‌دهد، در حالت بیکار/نزدیک سهمیه هدر می‌رود و باز هم سقف دقیق بایتی را تضمین نمی‌کند. جزئیات در `docs/quota-soft-cap.md` و `docs/dropbear-compatibility.md`.
- **نکته استقرار با Docker:** نسخه Docker صرفاً **Control Plane** را برای مدیریت نودهای ریموت اجرا می‌کند؛ برای نصب کامل پنل + پروتکل‌های تونل روی سرور اوبونتو از اسکریپت نصب زیر استفاده کنید.
- **نصب کم‌مصرف و آرتیفکت‌های انتشار:** نصب‌کننده ابتدا آرتیفکت آمادهٔ GitHub Release را با بررسی SHA-256 و `release.json` می‌نصب کند و در صورت نبود آن با بررسی RAM/دیسک، ساخت swap در صورت نیاز و محدودکردن heap به ساخت سورس امن برمی‌گردد. آرتیفکت فقط وابستگی‌های runtime، اسکریپت‌های لازم و مستندات محدودیت‌ها را دارد و فایل محیط، پایگاه داده، کلید، آزمون یا بنچمارک در آن نیست. حداقل نسخه Node.js `22.5.0` و وجود `node:sqlite` بررسی می‌شود؛ اجرای `install-panel.sh --check` فقط پیش‌بررسی محیط را انجام می‌دهد. آرتیفکت پیش‌نمایش محلی با نسخهٔ منتشرشده در GitHub یکی نیست.
- **بکاپ، بروزرسانی، بازیابی و حذف ایمن:** `nextshield backup` اسنپ‌شات SQLite را با `VACUUM INTO` می‌سازد، با `PRAGMA integrity_check` تأیید می‌کند (دسترسی فایل 600، نگهداری 14 نسخه) و در صورت خطا موفقیت گزارش نمی‌کند. این اسنپ‌شات `.env` و کلید مخزن را ندارد و برای رمزگشایی به همان `VAULT_SECRET` نیاز دارد. `nextshield update` قبل از تغییر نسخه بکاپ اجباری تأییدشده می‌گیرد، نسخه جدید را در staging اعتبارسنجی می‌کند، سلامت سرویس را با تلاش محدود بررسی می‌کند و در صورت خطا به‌صورت خودکار rollback می‌کند؛ `nextshield rollback` نیز نسخه قبلی را با بکاپ و بررسی سلامت بازمی‌گرداند (مهاجرت‌های پایگاه داده خودکار برعکس نمی‌شوند). بازیابی JSON فقط ردیف‌های پایگاه داده را جایگزین و کارهای قفل/همگام‌سازی لازم را دوباره برنامه‌ریزی می‌کند؛ حساب‌های سیستم‌عامل را حذف نمی‌کند، مدیران را در برنمی‌گیرد و کلید مخزن را بازیابی نمی‌کند. `nextshield uninstall` ابتدا بکاپ تأییدشده در `/root/nextshield-uninstall-backup-*` می‌سازد، پاک‌سازی برگشت‌پذیر را از حذف قطعی (`--purge`) جدا می‌کند و هیچ‌گاه کاربران سیستم‌عامل VPN یا سرویس‌های نامرتبط را حذف نمی‌کند. جزئیات دقیق محتوای هر فرمت بکاپ در بخش Backup & Restore Formats آمده است.

### نصب سریع روی اوبونتو (تک‌دستوری)
برای نصب بستهٔ آزمایشی منتشرشده روی Linux x64، در دستور زیر به‌جای `<tag>` نام کامل تگ گیت‌هاب را با حرف `v` وارد کنید. این دستور در صورت نبود بسته متوقف می‌شود. جست‌وجوی خودکار آخرین نسخه در گیت‌هاب، پیش‌انتشارها را شامل نمی‌شود.
</div>

```bash
TAG='<tag>'
curl -fsSL "https://raw.githubusercontent.com/armindev3027/nextshield-ssh/${TAG}/scripts/install-panel.sh" | sudo env NEXTSHIELD_USE_RELEASE=always NEXTSHIELD_RELEASE_TAG="${TAG}" bash
```

<div dir="rtl">
نصب عادی با امکان ساخت از سورس در صورت نبود بستهٔ پایدار
</div>

```bash
curl -fsSL https://raw.githubusercontent.com/armindev3027/nextshield-ssh/main/scripts/install-panel.sh | sudo bash
```

<div dir="rtl">
برای نصب با دامنه و فعال‌سازی خودکار گواهی SSL (از طریق Caddy):
</div>

```bash
curl -fsSL https://raw.githubusercontent.com/armindev3027/nextshield-ssh/main/scripts/install-panel.sh | sudo NEXTSHIELD_DOMAIN=panel.yourdomain.com bash
```

<div dir="rtl">
پس از نصب، با اجرای دستور <code>nextshield</code> (یا <code>nextshield-node</code>) در ترمینال سرور به منوی مدیریتی CLI (وضعیت سرویس، لاگ‌ها، عیب‌یابی هوشمند، تغییر پورت، SSL، ریست رمز ادمین و بروزرسانی) دسترسی خواهید داشت.
</div>

---

## License

Released under the [MIT License](./LICENSE).
