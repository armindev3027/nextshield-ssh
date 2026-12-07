# Nexus Connect — Ubuntu SSH VPN & Multi-Node Control Plane

<div align="center">

**A fast, self-hosted, security-hardened control plane for Ubuntu SSH VPN servers and multi-node fleets.**  
Built with **Node.js 22 (built-in `node:sqlite`)**, **Express**, **React 19**, and **Tailwind CSS** — zero native DB build dependencies, bilingual (**Persian RTL + Jalali** & **English LTR**), and Light/Dark themes.

[English](#key-features) · [راهنمای فارسی](#راهنمای-فارسی-نکسوس-کانکت)

</div>

---

## Key Features

- **1-Command Zero-Password Auto-Join for Remote Nodes**:
  - Generates a **15-minute, single-use, SHA-256-hashed enrollment token** directly from the panel.
  - Automatically installs the panel's **AES-256-GCM-encrypted Ed25519 SSH key**, configures all 5 tunnel protocols, pins the node's **SHA-256 SSH host key fingerprint** (MITM protection), and queues existing pool users onto the new node.
- **High-Scale Multi-Node Stability (10–100+ Nodes)**:
  - **Bounded Concurrency Worker Pool** (max 6 nodes in parallel) prevents socket/FD exhaustion.
  - **Per-Node Circuit Breakers** isolate unreachable/slow nodes automatically so fleet health checks never stall.
  - **Persistent Outbox Sync Queue** persists user create/update/lock/delete jobs against offline nodes and replays them automatically with exponential backoff once recovered.
  - **Pre-Flight SSH Connection Tester** verifies reachability, latency (`ms`), OS version, and host fingerprint before saving manual nodes.
- **Complete Ubuntu 20.04 / 22.04 / 24.04 Tunneling Stack**:
  - **OpenSSH** (safe `sshd_config.d` + Ubuntu 24.04 `ssh.socket` override with `sshd -t` pre-flight validation)
  - **Dropbear** lightweight secondary SSH daemon (Ubuntu 22.04 & 24.04 config-safe)
  - **BadVPN UDPGW** for UDP-over-TCP (voice calls & online gaming)
  - **WebSocket-SSH** lightweight HTTP upgrade tunnel wrapper
  - **Stunnel4 TLS** encrypted SSH encapsulation
- **Real User Limits & Self-Service Portal**:
  - Single & **Bulk User Generation** (up to 50 accounts at once)
  - Strict `/usr/sbin/nologin` shell enforcement (zero interactive shell access)
  - Real per-UID **Bandwidth Accounting** (`iptables` `NEXUS_QUOTA` chain) + one-click quota reset
  - **Fixed Duration** or **Start on First Connection** expiration policies
  - **Max Concurrent Connections** enforcement via `ss -tnp` + `nexus-agent`
  - Dedicated **Client Portal** with remaining bandwidth, days left, QR codes, `ssh://` URIs, and JSON subscription endpoint
- **Security & Portability**:
  - First-run admin bootstrap with `scrypt` password hashing, rate-limited auth, and Bearer sessions
  - Control-plane Ed25519 key viewer & rotation, Fail2Ban IP ban/unban, and live `journalctl` logs
  - One-click **JSON Backup Export & Atomic Restore**

---

## Quick Install on Ubuntu (20.04 / 22.04 / 24.04 LTS)

Run as `root` on a fresh Ubuntu VPS:

```bash
git clone https://github.com/<your-username>/nexus-connect.git /opt/nexus-connect
cd /opt/nexus-connect
sudo bash scripts/install-panel.sh
```

Enable **Automatic HTTPS (Caddy)** during install (automatically shifts Dropbear/WS/Stunnel off ports 80/443 so Caddy never conflicts):

```bash
sudo NEXUS_DOMAIN=panel.yourdomain.com bash scripts/install-panel.sh
```

After installation, run `nexus` anywhere in the terminal to open the built-in CLI menu (service status, live logs, port change, HTTPS setup, admin password reset, update, or uninstall).

---

## Joining Remote Ubuntu Nodes (Recommended: 1-Command Auto-Join)

1. Open **Nodes & Protocols → 1-Command Auto-Join** in the panel.
2. Enter the node name, region, target node pool, and desired ports.
3. Copy the generated single-use command and run it as `root` on your new Ubuntu VPS:

```bash
curl -fsSL "https://panel.yourdomain.com/api/servers/enroll/script/<single-use-token>" | sudo bash
```

The node installs all protocols, trusts the panel's Ed25519 public key, pins its own SSH host fingerprint, registers itself online, and starts syncing pool users automatically.

---

## Docker Deployment

```bash
cp .env.example .env
# Edit .env and set a random 32+ character VAULT_SECRET
docker compose up -d --build
```

Open `http://<server-ip>:3000` in your browser to create your initial administrator account.

---

## Local Development

Requires **Node.js 22.5+**:

```bash
npm install
npm run dev
```

---

<div dir="rtl">

## راهنمای فارسی (نکسوس کانکت)

**نکسوس کانکت** یک پنل تحت وب سبک، سریع و امن برای مدیریت سرورهای وی‌پی‌ان SSH روی اوبونتو (تک‌سروره محلی + مدیریت هم‌زمان ده‌ها نود ریموت) است.

### امکانات کلیدی
- **اتصال خودکار نود با یک دستور امن:** تولید توکن ۱۵ دقیقه‌ای و یک‌بارمصرف در پنل؛ نصب خودکار کلید `Ed25519`، راه‌اندازی هر ۵ پروتکل، پین کردن اثرانگشت SSH (محافظت در برابر حملات میانی) و همگام‌سازی خودکار کاربران گروه.
- **پایداری بالا در تعداد نودهای زیاد:** مدیریت صف هم‌زمانی (Worker Pool)، قطع‌کننده مدار (Circuit Breaker) برای ایزوله‌سازی نودهای آفلاین و **صف همگام‌سازی ماندگار** برای اعمال خودکار تغییرات پس از آنلاین شدن نودها.
- **پشتیبانی کامل از ۵ پروتکل تونل روی Ubuntu 20.04 / 22.04 / 24.04:** OpenSSH (سازگار با `ssh.socket` اوبونتو ۲۴.۰۴)، Dropbear، BadVPN UDPGW (تماس و بازی)، WebSocket-SSH و Stunnel TLS.
- **محدودیت‌های واقعی کاربران:** محاسبه حجم واقعی با `iptables`، انقضا از اولین اتصال، کنترل تعداد نشست هم‌زمان، ساخت دسته‌ای تا ۵۰ اکانت و پورتال اختصاصی کاربر با QR Code.
- **امنیت و بکاپ:** راه‌اندازی اولیه ادمین بدون رمز پیش‌فرض، Fail2Ban، چرخش کلید Ed25519 در تنظیمات، بکاپ/بازیابی یکپارچه JSON و منوی خط فرمان `nexus`.

### نصب سریع روی اوبونتو
</div>

```bash
git clone https://github.com/<your-username>/nexus-connect.git /opt/nexus-connect
cd /opt/nexus-connect
sudo bash scripts/install-panel.sh
```

<div dir="rtl">
برای فعال‌سازی خودکار گواهی SSL (از طریق Caddy):
</div>

```bash
sudo NEXUS_DOMAIN=panel.yourdomain.com bash scripts/install-panel.sh
```

<div dir="rtl">
پس از نصب، با اجرای دستور <code>nexus</code> در ترمینال سرور به منوی مدیریتی CLI (وضعیت سرویس، لاگ‌ها، تغییر پورت، SSL، ریست رمز ادمین و بروزرسانی) دسترسی خواهید داشت.
</div>

---

## License

Released under the [MIT License](./LICENSE).
