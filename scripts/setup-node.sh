#!/usr/bin/env bash
# ==============================================================================
# NextShield SSH — Production Ubuntu Node Setup Script (Ubuntu 20.04 / 22.04 / 24.04)
# Configures:
#   1. TCP BBR & kernel network throughput tuning
#   2. OpenSSH (Ubuntu 24.04 ssh.socket + sshd_config.d safe configuration)
#   3. Dropbear lightweight secondary SSH daemon (port-22 dpkg race safe)
#   4. BadVPN UDPGW (UDP over TCP for VoIP & gaming)
#   5. Hardened WebSocket-SSH proxy (idle timeout + max concurrency semaphore)
#   6. Stunnel4 TLS encrypted tunnel wrapper
#   7. Fail2Ban SSH brute-force protection
#   8. IPv4 + IPv6 loopback/private isolation & boot-persistent NEXUS_QUOTA rules
#   9. NextShield Agent (deduplicated multi-login concurrency & expiry enforcement)
# ==============================================================================
set -euo pipefail

if [ "${EUID}" -ne 0 ]; then
  echo "Error: Please run as root." >&2
  exit 1
fi

SSH_PORT=22
DROPBEAR_PORT=443
WS_PORT=80
STUNNEL_PORT=444
UDPGW_PORT=7300
PANEL_PORT="${NEXTSHIELD_PORT:-${NEXUS_PORT:-${PORT:-3000}}}"
ENROLL_URL="${NEXTSHIELD_ENROLL_URL:-}"
ENROLL_TOKEN="${NEXTSHIELD_ENROLL_TOKEN:-}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --ssh-port) SSH_PORT="${2:?Missing value for $1}"; shift 2 ;;
    --dropbear-port) DROPBEAR_PORT="${2:?Missing value for $1}"; shift 2 ;;
    --ws-port) WS_PORT="${2:?Missing value for $1}"; shift 2 ;;
    --stunnel-port) STUNNEL_PORT="${2:?Missing value for $1}"; shift 2 ;;
    --udpgw-port) UDPGW_PORT="${2:?Missing value for $1}"; shift 2 ;;
    --panel-port) PANEL_PORT="${2:?Missing value for $1}"; shift 2 ;;
    --enroll-url) ENROLL_URL="${2:?Missing value for $1}"; shift 2 ;;
    --enroll-token) ENROLL_TOKEN="${2:?Missing value for $1}"; shift 2 ;;
    *) shift ;;
  esac
done

export DEBIAN_FRONTEND=noninteractive
echo "[+] Setting up hardened Ubuntu node for NextShield SSH..."

# Prevent dpkg postinst from starting Dropbear on default port 22 (occupied by OpenSSH)
# before we write the configured DROPBEAR_PORT and systemd drop-in.
CREATED_POLICY_RC=0
cleanup_policy_rc() {
  if [ "${CREATED_POLICY_RC}" -eq 1 ] && [ -f /usr/sbin/policy-rc.d ]; then
    rm -f /usr/sbin/policy-rc.d
  fi
}
trap cleanup_policy_rc EXIT

if [ ! -e /etc/default/dropbear ]; then
  cat <<EOF > /etc/default/dropbear
NO_START=1
DROPBEAR_PORT=${DROPBEAR_PORT}
DROPBEAR_EXTRA_ARGS="-w -g"
EOF
elif grep -qE '^NO_START=' /etc/default/dropbear; then
  sed -i 's/^NO_START=.*/NO_START=1/' /etc/default/dropbear
else
  printf '\nNO_START=1\n' >> /etc/default/dropbear
fi

if [ ! -e /usr/sbin/policy-rc.d ]; then
  cat <<'EOF' > /usr/sbin/policy-rc.d
#!/bin/sh
exit 101
EOF
  chmod +x /usr/sbin/policy-rc.d
  CREATED_POLICY_RC=1
fi

apt-get update -y
apt-get install -y \
  git curl cmake build-essential gcc g++ \
  dropbear stunnel4 fail2ban python3 iptables ufw openssl

cleanup_policy_rc
CREATED_POLICY_RC=0

# 0. Kernel TCP BBR & high-concurrency socket tuning
echo "[>] Enabling TCP BBR congestion control and socket tuning..."
cat <<'EOF' > /etc/sysctl.d/99-nexus-bbr.conf
net.core.default_qdisc = fq
net.ipv4.tcp_congestion_control = bbr
net.core.somaxconn = 4096
net.ipv4.tcp_fastopen = 3
net.ipv4.tcp_tw_reuse = 1
net.ipv4.ip_local_port_range = 10240 65535
EOF
sysctl --system >/dev/null 2>&1 || true

# 1. Restricted shells & tunnel user group
for sh_path in /usr/sbin/nologin /bin/false; do
  if ! grep -qxF "${sh_path}" /etc/shells; then
    echo "${sh_path}" >> /etc/shells
  fi
done
getent group nexus-vpn >/dev/null || groupadd nexus-vpn
mkdir -p /etc/nexus-panel/limits

# 2. OpenSSH Optimization (Ubuntu 24.04 ssh.socket compatible)
echo "[>] Configuring OpenSSH on port ${SSH_PORT}..."
mkdir -p /etc/ssh/sshd_config.d
cat <<EOF > /etc/ssh/sshd_config.d/99-nexus.conf
Port ${SSH_PORT}
AllowTcpForwarding yes
GatewayPorts no
TCPKeepAlive yes
ClientAliveInterval 60
ClientAliveCountMax 3
MaxStartups 100:30:500
MaxSessions 100

Match Group nexus-vpn
    AllowTcpForwarding yes
    X11Forwarding no
    AllowAgentForwarding no
    PermitTTY no

Match all
EOF

# Ensure SSH host keys exist for SHA-256 fingerprint pinning
ssh-keygen -A >/dev/null 2>&1 || true

# Handle Ubuntu 24.04 systemd socket activation safely
if systemctl list-unit-files | grep -q "^ssh\.socket"; then
  mkdir -p /etc/systemd/system/ssh.socket.d
  cat <<EOF > /etc/systemd/system/ssh.socket.d/override.conf
[Socket]
ListenStream=
ListenStream=${SSH_PORT}
EOF
fi

# Validate sshd configuration before restarting to prevent lockout
sshd -t
systemctl daemon-reload
if systemctl is-enabled ssh.socket >/dev/null 2>&1; then
  systemctl restart ssh.socket
fi
systemctl restart ssh || systemctl restart sshd

# 3. Dropbear Lightweight SSH Server (Ubuntu 20.04 / 22.04 / 24.04 compatible)
echo "[>] Configuring Dropbear on port ${DROPBEAR_PORT}..."
echo "Authorized SSH tunnel access only." > /etc/nexus-panel/banner.txt
cat <<EOF > /etc/default/dropbear
NO_START=0
DROPBEAR_PORT=${DROPBEAR_PORT}
DROPBEAR_EXTRA_ARGS="-w -g -b /etc/nexus-panel/banner.txt"
DROPBEAR_BANNER="/etc/nexus-panel/banner.txt"
EOF

mkdir -p /etc/dropbear
cat <<EOF > /etc/dropbear/dropbear.conf
DROPBEAR_PORT=${DROPBEAR_PORT}
DROPBEAR_EXTRA_ARGS="-w -g -b /etc/nexus-panel/banner.txt"
DROPBEAR_BANNER="/etc/nexus-panel/banner.txt"
EOF

# Ensure systemd dropbear unit honors DROPBEAR_PORT across Ubuntu 20.04/22.04/24.04
# without hardcoding port so remote port changes via sed continue to apply cleanly.
DROPBEAR_BIN="$(command -v dropbear || echo /usr/sbin/dropbear)"
mkdir -p /etc/systemd/system/dropbear.service.d
cat <<EOF > /etc/systemd/system/dropbear.service.d/override.conf
[Service]
EnvironmentFile=-/etc/default/dropbear
EnvironmentFile=-/etc/dropbear/dropbear.conf
ExecStart=
ExecStart=${DROPBEAR_BIN} -EF -p \${DROPBEAR_PORT} \$DROPBEAR_EXTRA_ARGS
EOF

systemctl daemon-reload
systemctl enable dropbear
systemctl restart dropbear

# 4. BadVPN UDPGW
echo "[>] Installing BadVPN UDPGW on 127.0.0.1:${UDPGW_PORT}..."
BADVPN_REPO="https://github.com/ambrop72/badvpn.git"
BADVPN_COMMIT="07268f02706e78e282e19641b5d1d41e8e89bf31"
if [ ! -x /usr/local/bin/badvpn-udpgw ]; then
  rm -rf /usr/src/badvpn /usr/src/badvpn-build
  if ! (
    git clone --depth 1 "${BADVPN_REPO}" /usr/src/badvpn && \
    git -C /usr/src/badvpn fetch --depth 1 origin "${BADVPN_COMMIT}" && \
    git -C /usr/src/badvpn checkout --detach "${BADVPN_COMMIT}"
  ); then
    echo "[!] Pinned BadVPN fetch failed, falling back to shallow default branch..." >&2
    rm -rf /usr/src/badvpn
    git clone --depth 1 "${BADVPN_REPO}" /usr/src/badvpn || {
      echo "Error: Failed to clone BadVPN repository." >&2
      exit 1
    }
  fi
  mkdir -p /usr/src/badvpn-build
  (
    cd /usr/src/badvpn-build
    cmake /usr/src/badvpn -DBUILD_NOTHING_BY_DEFAULT=1 -DBUILD_UDPGW=1
    make -j"$(nproc)" install
  )
  if [ ! -x /usr/local/bin/badvpn-udpgw ]; then
    echo "Error: BadVPN UDPGW build succeeded but binary was not installed." >&2
    exit 1
  fi
fi

cat <<EOF > /etc/systemd/system/badvpn.service
[Unit]
Description=BadVPN UDPGW Service
After=network.target

[Service]
ExecStart=/usr/local/bin/badvpn-udpgw --listen-addr 127.0.0.1:${UDPGW_PORT} --max-clients 1000 --max-connections-for-client 10
Restart=always
LimitNOFILE=65535
User=root

[Install]
WantedBy=multi-user.target
EOF

# 5. Hardened WebSocket-SSH Proxy (Python3 asyncio with concurrency cap & idle timeout)
echo "[>] Configuring WebSocket-SSH proxy on port ${WS_PORT}..."
cat <<'PYEOF' > /usr/local/bin/nexus-ws-proxy.py
#!/usr/bin/env python3
import argparse
import asyncio

RESPONSE = (
    b"HTTP/1.1 101 Switching Protocols\r\n"
    b"Upgrade: websocket\r\n"
    b"Connection: Upgrade\r\n\r\n"
)

async def pipe(reader, writer, idle_timeout):
    try:
        while True:
            data = await asyncio.wait_for(reader.read(16384), timeout=idle_timeout)
            if not data:
                break
            writer.write(data)
            await writer.drain()
    except Exception:
        pass
    finally:
        try:
            writer.close()
        except Exception:
            pass

async def handle_client(c_reader, c_writer, target_host, target_port, sem, idle_timeout):
    if sem.locked():
        try:
            c_writer.close()
        except Exception:
            pass
        return
    async with sem:
        s_writer = None
        try:
            header = await asyncio.wait_for(c_reader.read(4096), timeout=10)
            if not header:
                return
            c_writer.write(RESPONSE)
            await c_writer.drain()
            s_reader, s_writer = await asyncio.wait_for(
                asyncio.open_connection(target_host, target_port), timeout=10
            )
            await asyncio.gather(
                pipe(c_reader, s_writer, idle_timeout),
                pipe(s_reader, c_writer, idle_timeout),
            )
        except Exception:
            pass
        finally:
            for w in (c_writer, s_writer):
                if w is not None:
                    try:
                        w.close()
                    except Exception:
                        pass

async def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=80)
    parser.add_argument("--target", type=int, default=22)
    parser.add_argument("--max-conns", type=int, default=2000)
    parser.add_argument("--idle-timeout", type=int, default=300)
    args = parser.parse_args()
    sem = asyncio.Semaphore(max(50, args.max_conns))
    server = await asyncio.start_server(
        lambda r, w: handle_client(r, w, "127.0.0.1", args.target, sem, args.idle_timeout),
        "0.0.0.0",
        args.port,
        backlog=512,
    )
    async with server:
        await server.serve_forever()

if __name__ == "__main__":
    asyncio.run(main())
PYEOF
chmod +x /usr/local/bin/nexus-ws-proxy.py

cat <<EOF > /etc/systemd/system/nexus-ws.service
[Unit]
Description=NextShield WebSocket-SSH Tunnel Proxy
After=network.target ssh.service

[Service]
ExecStart=/usr/bin/python3 /usr/local/bin/nexus-ws-proxy.py --port ${WS_PORT} --target ${SSH_PORT} --max-conns 2000 --idle-timeout 300
Restart=always
LimitNOFILE=65535
User=root

[Install]
WantedBy=multi-user.target
EOF

# 6. Stunnel4 TLS Wrapper
echo "[>] Configuring Stunnel4 TLS on port ${STUNNEL_PORT}..."
mkdir -p /etc/stunnel /var/run/stunnel4
if [ ! -f /etc/stunnel/nexus.pem ]; then
  openssl req -new -x509 -days 3650 -nodes \
    -subj "/CN=nextshield-tunnel" \
    -out /etc/stunnel/nexus.pem \
    -keyout /etc/stunnel/nexus.pem
fi
if getent group stunnel4 >/dev/null 2>&1; then
  chown root:stunnel4 /etc/stunnel/nexus.pem
  chmod 640 /etc/stunnel/nexus.pem
  chown root:stunnel4 /var/run/stunnel4
  chmod 775 /var/run/stunnel4
else
  chown root:root /etc/stunnel/nexus.pem
  chmod 600 /etc/stunnel/nexus.pem
fi

cat <<EOF > /etc/stunnel/stunnel.conf
cert = /etc/stunnel/nexus.pem
pid = /var/run/stunnel4/stunnel.pid
socket = a:SO_REUSEADDR=1
socket = l:TCP_NODELAY=1
socket = r:TCP_NODELAY=1

[nexus-ssh-tls]
accept = ${STUNNEL_PORT}
connect = 127.0.0.1:${SSH_PORT}
EOF

if [ -f /etc/default/stunnel4 ]; then
  sed -i 's/^ENABLED=.*/ENABLED=1/' /etc/default/stunnel4
fi

# 7. Fail2Ban SSH Protection
echo "[>] Configuring Fail2Ban..."
cat <<EOF > /etc/fail2ban/jail.local
[sshd]
enabled = true
port = ${SSH_PORT}
maxretry = 5
bantime = 3600
findtime = 600
EOF

# 8. Tunnel User Isolation (IPv4 + IPv6) & Boot-Persistent Quota Firewall Service
echo "[>] Configuring IPv4/IPv6 VPN user isolation and persistent iptables quota chains..."
cat <<EOF > /usr/local/bin/nexus-firewall-restore.sh
#!/usr/bin/env bash
set -euo pipefail

UDPGW_PORT="${UDPGW_PORT}"
PANEL_PORT="${PANEL_PORT}"

apply_uid_quota_rules() {
  local bin="\$1"
  if [ -d /etc/nexus-panel/limits ]; then
    for f in /etc/nexus-panel/limits/*.json; do
      [ -e "\$f" ] || continue
      local uname u_uid
      uname="\$(basename "\$f" .json)"
      if id -u "\$uname" >/dev/null 2>&1; then
        u_uid="\$(id -u "\$uname")"
        "\${bin}" -C NEXUS_QUOTA -m owner --uid-owner "\$u_uid" -j RETURN 2>/dev/null || \
          "\${bin}" -A NEXUS_QUOTA -m owner --uid-owner "\$u_uid" -j RETURN
      fi
    done
  fi
}

if command -v iptables >/dev/null 2>&1; then
  # A) IPv4: Isolate nexus-vpn users from loopback, link-local, RFC1918 & panel port
  iptables -N NEXUS_ISOLATE 2>/dev/null || iptables -F NEXUS_ISOLATE
  iptables -C OUTPUT -m owner --gid-owner nexus-vpn -j NEXUS_ISOLATE 2>/dev/null || \
    iptables -I OUTPUT 1 -m owner --gid-owner nexus-vpn -j NEXUS_ISOLATE

  # Allow BadVPN UDPGW on loopback only
  iptables -A NEXUS_ISOLATE -d 127.0.0.1/32 -p tcp --dport "\${UDPGW_PORT}" -j RETURN
  iptables -A NEXUS_ISOLATE -d 127.0.0.0/8 -j REJECT
  iptables -A NEXUS_ISOLATE -d 169.254.0.0/16 -j REJECT
  iptables -A NEXUS_ISOLATE -d 10.0.0.0/8 -j REJECT
  iptables -A NEXUS_ISOLATE -d 172.16.0.0/12 -j REJECT
  iptables -A NEXUS_ISOLATE -d 192.168.0.0/16 -j REJECT
  if [ -n "\${PANEL_PORT}" ] && [ "\${PANEL_PORT}" != "80" ] && [ "\${PANEL_PORT}" != "443" ]; then
    iptables -A NEXUS_ISOLATE -p tcp --dport "\${PANEL_PORT}" -j REJECT
  fi
  iptables -A NEXUS_ISOLATE -j RETURN

  # B) IPv4: NEXUS_QUOTA accounting chain & per-user UID rules
  iptables -N NEXUS_QUOTA 2>/dev/null || true
  iptables -C OUTPUT -j NEXUS_QUOTA 2>/dev/null || iptables -I OUTPUT 2 -j NEXUS_QUOTA
  apply_uid_quota_rules iptables
fi

if command -v ip6tables >/dev/null 2>&1; then
  # C) IPv6: Mirror NEXUS_ISOLATE to prevent IPv6 loopback/ULA/link-local/panel bypass
  ip6tables -N NEXUS_ISOLATE 2>/dev/null || ip6tables -F NEXUS_ISOLATE
  ip6tables -C OUTPUT -m owner --gid-owner nexus-vpn -j NEXUS_ISOLATE 2>/dev/null || \
    ip6tables -I OUTPUT 1 -m owner --gid-owner nexus-vpn -j NEXUS_ISOLATE

  ip6tables -A NEXUS_ISOLATE -d ::1/128 -j REJECT
  ip6tables -A NEXUS_ISOLATE -d fc00::/7 -j REJECT
  ip6tables -A NEXUS_ISOLATE -d fe80::/10 -j REJECT
  if [ -n "\${PANEL_PORT}" ] && [ "\${PANEL_PORT}" != "80" ] && [ "\${PANEL_PORT}" != "443" ]; then
    ip6tables -A NEXUS_ISOLATE -p tcp --dport "\${PANEL_PORT}" -j REJECT
  fi
  ip6tables -A NEXUS_ISOLATE -j RETURN

  # D) IPv6: Mirror NEXUS_QUOTA accounting chain & per-user UID rules
  ip6tables -N NEXUS_QUOTA 2>/dev/null || true
  ip6tables -C OUTPUT -j NEXUS_QUOTA 2>/dev/null || ip6tables -I OUTPUT 2 -j NEXUS_QUOTA
  apply_uid_quota_rules ip6tables
fi

# Persist rules when netfilter-persistent or /etc/iptables is present
if command -v netfilter-persistent >/dev/null 2>&1; then
  netfilter-persistent save >/dev/null 2>&1 || true
elif [ -d /etc/iptables ]; then
  command -v iptables-save >/dev/null 2>&1 && iptables-save > /etc/iptables/rules.v4 2>/dev/null || true
  command -v ip6tables-save >/dev/null 2>&1 && ip6tables-save > /etc/iptables/rules.v6 2>/dev/null || true
fi
EOF
chmod +x /usr/local/bin/nexus-firewall-restore.sh

cat <<EOF > /etc/systemd/system/nexus-firewall.service
[Unit]
Description=NextShield SSH Tunnel Isolation & Quota Firewall Restore
After=network.target

[Service]
Type=oneshot
ExecStart=/usr/local/bin/nexus-firewall-restore.sh
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
EOF

# 9. NextShield Concurrency & Quota Enforcement Agent (deduplicated OpenSSH privsep handling)
echo "[>] Installing NextShield Node Enforcement Agent..."
cat <<'AGENTEOF' > /usr/local/bin/nexus-agent.py
#!/usr/bin/env python3
import glob
import json
import os
import re
import subprocess
import sys
import time
from datetime import datetime, timezone

LIMITS_DIR = "/etc/nexus-panel/limits"
DROPBEAR_AUTH_RE = re.compile(
    r"dropbear\[(\d+)\]:\s*(?:password|pubkey)\s+auth succeeded for '([^']+)' from (\[?[0-9a-fA-F:.]+\]?):(\d+)",
    re.IGNORECASE,
)


def read_dropbear_auth_map():
    log_text = ""
    try:
        log_text = subprocess.check_output(
            ["journalctl", "-u", "dropbear", "-n", "400", "--no-pager"],
            text=True,
            stderr=subprocess.DEVNULL,
        )
    except Exception:
        log_text = ""

    if not DROPBEAR_AUTH_RE.search(log_text) and os.path.isfile("/var/log/auth.log"):
        try:
            with open("/var/log/auth.log", "r", encoding="utf-8", errors="ignore") as f:
                lines = f.readlines()[-400:]
            log_text = "".join(lines)
        except Exception:
            log_text = ""

    auth_by_pid = {}
    for line in log_text.splitlines():
        m = DROPBEAR_AUTH_RE.search(line)
        if not m:
            continue
        try:
            pid = int(m.group(1))
        except ValueError:
            continue
        username = m.group(2).strip()
        client_ip = m.group(3).strip().strip("[]")
        auth_by_pid[pid] = (username, client_ip)
    return auth_by_pid


def collect_active_sessions():
    try:
        ps_out = subprocess.check_output(
            ["ps", "-eo", "pid=,ppid=,user=,comm=,args="],
            text=True,
            stderr=subprocess.DEVNULL,
        )
    except Exception:
        return []

    sessions = []
    seen_openssh = set()
    dropbear_workers = []

    for line in ps_out.splitlines():
        parts = line.strip().split(None, 4)
        if len(parts) < 5:
            continue
        pid_s, ppid_s, usr, comm, cmd = parts
        try:
            pid = int(pid_s)
            ppid = int(ppid_s)
        except ValueError:
            continue

        if comm == "dropbear" and ppid != 1:
            dropbear_workers.append(pid)
            continue

        if usr == "root":
            continue
        if cmd.startswith("sshd:"):
            if "[priv]" in cmd or "[net]" in cmd:
                continue
            key = (usr, ppid_s)
            if key in seen_openssh:
                continue
            seen_openssh.add(key)
            sessions.append({
                "pid": pid,
                "username": usr,
                "clientIp": "",
                "protocol": "openssh",
            })

    if dropbear_workers:
        auth_by_pid = read_dropbear_auth_map()
        seen_dropbear_pids = set()
        for pid in dropbear_workers:
            if pid in seen_dropbear_pids:
                continue
            auth = auth_by_pid.get(pid)
            if not auth:
                continue
            username, client_ip = auth
            if not username or username == "root":
                continue
            seen_dropbear_pids.add(pid)
            sessions.append({
                "pid": pid,
                "username": username,
                "clientIp": client_ip,
                "protocol": "dropbear",
            })

    return sessions


def enforce_once():
    if not os.path.isdir(LIMITS_DIR):
        return
    active_sessions = collect_active_sessions()

    user_sessions = {}
    for sess in active_sessions:
        user_sessions.setdefault(sess["username"], []).append(sess["pid"])

    now = datetime.now(timezone.utc)
    for path in glob.glob(os.path.join(LIMITS_DIR, "*.json")):
        try:
            with open(path, "r", encoding="utf-8") as f:
                cfg = json.load(f)
        except Exception:
            continue

        user = cfg.get("username")
        if not user:
            continue

        locked = bool(cfg.get("locked", False))
        expires_at = cfg.get("expiresAt")
        if expires_at:
            try:
                exp = datetime.fromisoformat(expires_at.replace("Z", "+00:00"))
                if exp <= now:
                    locked = True
            except Exception:
                pass

        pids = sorted(user_sessions.get(user, []))
        if locked and pids:
            subprocess.run(["usermod", "-L", user], stderr=subprocess.DEVNULL)
            for pid in pids:
                subprocess.run(["kill", "-9", str(pid)], stderr=subprocess.DEVNULL)
            continue

        max_conn = int(cfg.get("maxConnections", 2) or 2)
        if len(pids) > max_conn:
            for extra_pid in pids[max_conn:]:
                subprocess.run(["kill", "-9", str(extra_pid)], stderr=subprocess.DEVNULL)

if __name__ == "__main__":
    if "--sessions" in sys.argv:
        print(json.dumps(collect_active_sessions()))
        sys.exit(0)
    while True:
        enforce_once()
        time.sleep(15)
AGENTEOF
chmod +x /usr/local/bin/nexus-agent.py

cat <<EOF > /etc/systemd/system/nexus-agent.service
[Unit]
Description=NextShield SSH Per-User Concurrency & Expiry Agent
After=network.target

[Service]
ExecStart=/usr/bin/python3 /usr/local/bin/nexus-agent.py
Restart=always
User=root

[Install]
WantedBy=multi-user.target
EOF

# 10. Install interactive & subcommand 'nextshield-node' CLI (+ legacy 'nexus-node' symlink)
cat <<'NODECLIEOF' > /usr/local/bin/nextshield-node
#!/usr/bin/env bash
set -euo pipefail

GREEN='\033[0;32m'
RED='\033[0;31m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
BOLD='\033[1m'
NC='\033[0m'

NODE_SERVICES=(dropbear badvpn nexus-ws stunnel4 fail2ban nexus-agent nexus-firewall)

svc_badge() {
  local svc="$1"
  if systemctl is-active --quiet "${svc}" 2>/dev/null; then
    printf "${GREEN}active${NC}"
  else
    printf "${RED}inactive${NC}"
  fi
}

cmd_status() {
  local load_avg mem_info bbr_state user_cnt
  load_avg="$(cut -d' ' -f1-3 /proc/loadavg 2>/dev/null || echo 'n/a')"
  mem_info="$(free -h 2>/dev/null | awk '/Mem:/ {print $3 " / " $2}')"
  bbr_state="$(sysctl -n net.ipv4.tcp_congestion_control 2>/dev/null || echo 'unknown')"
  user_cnt="$(find /etc/nexus-panel/limits -maxdepth 1 -name '*.json' 2>/dev/null | wc -l | tr -d ' ')"

  echo -e "${BOLD}=== NextShield Ubuntu Node Status ===${NC}"
  printf "  %-16s : %b\n" "openssh (ssh)" "$(svc_badge ssh)"
  for svc in "${NODE_SERVICES[@]}"; do
    printf "  %-16s : %b\n" "${svc}" "$(svc_badge "${svc}")"
  done
  echo -e "${BOLD}--- Node Telemetry ---${NC}"
  echo "  Load Avg   : ${load_avg}"
  echo "  Memory     : ${mem_info}"
  echo "  TCP BBR    : ${bbr_state}"
  echo "  VPN Users  : ${user_cnt}"
}

cmd_start() {
  for svc in "${NODE_SERVICES[@]}"; do
    systemctl start "${svc}" 2>/dev/null || true
  done
  echo -e "${GREEN}[OK]${NC} All node tunnel services started."
}

cmd_stop() {
  # Intentionally keep OpenSSH running so root SSH access is never lost
  for svc in dropbear badvpn nexus-ws stunnel4 nexus-agent; do
    systemctl stop "${svc}" 2>/dev/null || true
  done
  echo -e "${YELLOW}[OK]${NC} Tunnel services stopped (OpenSSH kept active for remote access)."
}

cmd_restart() {
  for svc in "${NODE_SERVICES[@]}"; do
    systemctl restart "${svc}" 2>/dev/null || true
  done
  echo -e "${GREEN}[OK]${NC} All node tunnel services restarted."
}

cmd_logs() {
  local target="${1:-nexus-ws}"
  journalctl -u "${target}" -f -n 80
}

cmd_sessions() {
  echo -e "${BOLD}=== Active Tunnel Sessions ===${NC}"
  ps -eo pid=,ppid=,user=,etime=,args= | awk '$3 != "root" && ($5 ~ /^sshd:/ || $5 ~ /dropbear/) && $0 !~ /\[priv\]/ && $0 !~ /\[net\]/ {printf "  PID %-7s | User %-16s | Up %-10s | %s\n", $1, $3, $4, $5}' || true
}

cmd_firewall() {
  if [ -x /usr/local/bin/nexus-firewall-restore.sh ]; then
    /usr/local/bin/nexus-firewall-restore.sh
    echo -e "${GREEN}[OK]${NC} IPv4/IPv6 NEXUS_ISOLATE and NEXUS_QUOTA firewall rules restored."
  else
    echo -e "${RED}[ERR]${NC} Firewall restore script not found."
    return 1
  fi
}

cmd_doctor() {
  local issues=0
  echo -e "${BOLD}=== NextShield Node Smart Doctor ===${NC}"

  if [ "$(sysctl -n net.ipv4.tcp_congestion_control 2>/dev/null || true)" = "bbr" ]; then
    echo -e "  [${GREEN}OK${NC}] TCP BBR active"
  else
    echo -e "  [${YELLOW}FIX${NC}] Re-applying sysctl TCP BBR..."
    sysctl --system >/dev/null 2>&1 || true
    issues=$((issues + 1))
  fi

  for svc in "${NODE_SERVICES[@]}"; do
    if systemctl is-active --quiet "${svc}" 2>/dev/null; then
      echo -e "  [${GREEN}OK${NC}] ${svc} running"
    else
      echo -e "  [${YELLOW}FIX${NC}] ${svc} inactive — restarting..."
      systemctl restart "${svc}" 2>/dev/null || true
      issues=$((issues + 1))
    fi
  done

  if [ -x /usr/local/bin/nexus-firewall-restore.sh ]; then
    /usr/local/bin/nexus-firewall-restore.sh
    echo -e "  [${GREEN}OK${NC}] Isolation & quota iptables/ip6tables chains active"
  fi

  echo "----------------------------------------------"
  if [ "${issues}" -eq 0 ]; then
    echo -e "${GREEN}Node is completely healthy.${NC}"
  else
    echo -e "${YELLOW}Completed with ${issues} auto-repaired item(s).${NC}"
  fi
}

show_help() {
  echo "Usage: nextshield-node [command]"
  echo "  (no args)        Interactive node management menu"
  echo "  status           Show tunnel daemons and node metrics"
  echo "  start            Start all tunnel services"
  echo "  stop             Stop tunnel services (keeps OpenSSH alive)"
  echo "  restart          Restart all tunnel services"
  echo "  logs [service]   Stream logs (default: nexus-ws)"
  echo "  sessions         List active VPN user tunnel sessions"
  echo "  firewall         Re-apply IPv4/IPv6 isolation & quota firewall chains"
  echo "  doctor           Self-diagnose and auto-restart failed services"
}

interactive_menu() {
  while true; do
    echo ""
    echo -e "${BOLD}==============================================${NC}"
    echo -e "  ${CYAN}${BOLD}NextShield SSH — Ubuntu Node CLI${NC}"
    echo -e "${BOLD}==============================================${NC}"
    echo "  1) Node Status & Services"
    echo "  2) Start All Tunnel Services"
    echo "  3) Stop Tunnel Services"
    echo "  4) Restart All Tunnel Services"
    echo "  5) Live Active Sessions"
    echo "  6) View Service Logs (WS / Dropbear / Agent)"
    echo "  7) Restore Isolation & Quota Firewall"
    echo "  8) Smart Doctor (Auto-Repair)"
    echo "  0) Exit"
    echo "=============================================="
    read -rp "Select an option [0-8]: " choice
    echo ""
    case "${choice}" in
      1) cmd_status ;;
      2) cmd_start ;;
      3) cmd_stop ;;
      4) cmd_restart ;;
      5) cmd_sessions ;;
      6)
        read -rp "Service [nexus-ws|dropbear|stunnel4|badvpn|fail2ban|nexus-agent|ssh]: " svc_name
        cmd_logs "${svc_name:-nexus-ws}"
        ;;
      7) cmd_firewall ;;
      8) cmd_doctor ;;
      0) exit 0 ;;
      *) echo -e "${RED}Invalid option.${NC}" ;;
    esac
    echo ""
    read -rp "Press Enter to return to menu..." _ || true
  done
}

case "${1:-}" in
  "") interactive_menu ;;
  status) cmd_status ;;
  start) cmd_start ;;
  stop) cmd_stop ;;
  restart) cmd_restart ;;
  logs) cmd_logs "${2:-nexus-ws}" ;;
  sessions) cmd_sessions ;;
  firewall) cmd_firewall ;;
  doctor) cmd_doctor ;;
  -h|--help|help) show_help ;;
  *) echo "Unknown command: $1"; show_help; exit 1 ;;
esac
NODECLIEOF
chmod +x /usr/local/bin/nextshield-node
ln -sf /usr/local/bin/nextshield-node /usr/local/bin/nexus-node

# Enable & start all node services
systemctl daemon-reload
for svc in nexus-firewall badvpn nexus-ws stunnel4 fail2ban nexus-agent; do
  systemctl enable "${svc}" || true
  systemctl restart "${svc}" || true
done

# Firewall rules
if command -v ufw >/dev/null 2>&1; then
  ufw allow "${SSH_PORT}/tcp" || true
  ufw allow "${DROPBEAR_PORT}/tcp" || true
  ufw allow "${WS_PORT}/tcp" || true
  ufw allow "${STUNNEL_PORT}/tcp" || true
fi

# Collect node SHA-256 SSH host key fingerprint for MITM pinning
HOST_FP="$(ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub -E sha256 2>/dev/null | awk '{print $2}' || ssh-keygen -lf /etc/ssh/ssh_host_rsa_key.pub -E sha256 2>/dev/null | awk '{print $2}' || true)"

# Optional direct enrollment callback when --enroll-url & --enroll-token are provided
if [ -n "${ENROLL_URL}" ] && [ -n "${ENROLL_TOKEN}" ]; then
  PUBLIC_IP="$(curl -4fsS --max-time 6 https://api.ipify.org 2>/dev/null || curl -4fsS --max-time 6 https://ifconfig.me 2>/dev/null || hostname -I | awk '{print $1}')"
  OS_INFO="$(. /etc/os-release 2>/dev/null && echo "${PRETTY_NAME}" || uname -sr)"
  ENROLL_PAYLOAD="$(python3 -c 'import json,sys; print(json.dumps({"token":sys.argv[1],"ip":sys.argv[2],"hostFingerprint":sys.argv[3],"osInfo":sys.argv[4]}))' "${ENROLL_TOKEN}" "${PUBLIC_IP}" "${HOST_FP}" "${OS_INFO}")"
  curl -fsSL -X POST "${ENROLL_URL}" -H "Content-Type: application/json" -d "${ENROLL_PAYLOAD}" >/dev/null
  echo "[OK] Node enrolled with control plane (${PUBLIC_IP}, pinned: ${HOST_FP:-TOFU})."
fi

echo "======================================================================"
echo "[OK] Hardened Ubuntu Node Setup Complete!"
echo "     TCP BBR        : Enabled"
echo "     OpenSSH        : ${SSH_PORT}"
echo "     Dropbear       : ${DROPBEAR_PORT}"
echo "     WebSocket-SSH  : ${WS_PORT} (max 2000 conns, 300s idle timeout)"
echo "     Stunnel TLS    : ${STUNNEL_PORT}"
echo "     BadVPN UDPGW   : 127.0.0.1:${UDPGW_PORT}"
echo "     Isolation/Quota: IPv4 + IPv6 persistent systemd service active"
echo "     Host SSH Key   : ${HOST_FP:-unavailable}"
echo "     Fail2Ban/Agent : Active"
echo "     Node CLI Menu  : run 'nextshield-node' anytime"
echo "======================================================================"
