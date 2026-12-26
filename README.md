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

## Key Features

- **1-Command Zero-Password Auto-Join for Remote Nodes**:
  - Generates a **15-minute, single-use, SHA-256-hashed enrollment token** directly from the panel.
  - Installs the panel's **AES-256-GCM-encrypted Ed25519 SSH key**, configures all 5 tunnel protocols, pins the node's **SHA-256 SSH host key fingerprint** (MITM protection), and syncs existing pool users onto the new node.
- **SSH Host-Key TOFU & Strict Fingerprint Pinning**:
  - Auto-Join pins the node's `SHA256:...` host-key fingerprint during enrollment. For manually added nodes, you can **pre-pin** an expected `SHA256:...` fingerprint (e.g., via `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on the target VPS) in the server settings or rely on **Trust On First Use (TOFU)**, which captures the fingerprint on first connection and strictly verifies it with constant-time comparison on every subsequent SSH session.
- **High-Scale Multi-Node Stability (10–100+ Nodes)**:
  - **Bounded Concurrency Worker Pool** prevents socket/FD exhaustion across large fleets.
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
  - **Connection visibility**: the private client dashboard reports observed sessions, server, protocol, address when available, and first observation time. One device can open multiple sessions. Proxy connections may obscure the address. Usage and session polls are scheduled every 20 seconds, subject to node health. Unconfirmed data is flagged after 90 seconds. Public subscription pages do not reveal individual client addresses.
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
nextshield status       # Show panel, tunnel services, API ping, and host telemetry
nextshield doctor       # Self-diagnose .env, SQLite integrity, services, and firewall chains
nextshield backup       # Create a hot SQLite snapshot (retains latest 14)
nextshield update       # Backup DB, git pull, rebuild, refresh CLI, and verify health
nextshield port 8440    # Change panel port (updates .env, Caddyfile, UFW, and restarts)
nextshield domain fqdn  # Configure/update domain & Caddy Auto-HTTPS
nextshield reset-admin  # Reset admin accounts to re-enable First-Run setup
nextshield uninstall    # Cleanly remove panel, systemd units, and tunnel configs

nextshield-node         # Interactive local node CLI (status, sessions, logs, firewall, doctor)
```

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

---

<div dir="rtl">

## راهنمای فارسی (نکست‌شیلد)

**نکست‌شیلد (NextShield SSH)** یک پنل کنترل تحت وب سبک، سریع و امن برای مدیریت سرورهای وی‌پی‌ان SSH روی اوبونتو (تک‌سروره محلی + مدیریت هم‌زمان ده‌ها نود ریموت) است.

### امکانات کلیدی
- **اتصال خودکار نود با یک دستور امن:** تولید توکن ۱۵ دقیقه‌ای و یک‌بارمصرف در پنل؛ نصب خودکار کلید `Ed25519`، راه‌اندازی هر ۵ پروتکل، پین کردن اثرانگشت SSH (محافظت در برابر حملات میانی) و همگام‌سازی خودکار کاربران گروه.
- **پایداری بالا در تعداد نودهای زیاد:** مدیریت صف هم‌زمانی (Worker Pool)، قطع‌کننده مدار (Circuit Breaker) برای ایزوله‌سازی نودهای آفلاین و **صف همگام‌سازی ماندگار** برای اعمال خودکار تغییرات پس از آنلاین شدن نودها.
- **پشتیبانی کامل از ۵ پروتکل تونل روی Ubuntu 20.04–26.04 LTS:** OpenSSH (سازگار با `ssh.socket` اوبونتو ۲۴.۰۴/۲۶.۰۴ و حفظ خودکار پورت فعلی SSH)، Dropbear، BadVPN UDPGW (تماس و بازی)، WebSocket-SSH و Stunnel TLS با جابه‌جایی هوشمند پورت‌های اشغال‌شده.
- **محدودیت‌های واقعی و ایزوله‌سازی IPv4 + IPv6:** محاسبه حجم واقعی با `iptables` و `ip6tables` (`NEXUS_QUOTA`)، مسدودسازی دسترسی کاربران تونل به شبکه داخلی و پورت پنل (`NEXUS_ISOLATE`)، انقضا از اولین اتصال، کنترل تعداد نشست هم‌زمان، ساخت دسته‌ای تا ۵۰ اکانت و پورتال اختصاصی کاربر با QR Code.
- **نکته استقرار با Docker:** نسخه Docker صرفاً **Control Plane** را برای مدیریت نودهای ریموت اجرا می‌کند؛ برای نصب کامل پنل + پروتکل‌های تونل روی سرور اوبونتو از اسکریپت نصب زیر استفاده کنید.

### نصب سریع روی اوبونتو (تک‌دستوری)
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
