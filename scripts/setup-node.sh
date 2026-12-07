#!/usr/bin/env bash
# ==============================================================================
# Nexus Connect — Production Ubuntu Node Setup Script (Ubuntu 20.04 / 22.04 / 24.04)
# Configures:
#   1. TCP BBR & kernel network throughput tuning
#   2. OpenSSH (Ubuntu 24.04 ssh.socket + sshd_config.d safe configuration)
#   3. Dropbear lightweight secondary SSH daemon
#   4. BadVPN UDPGW (UDP over TCP for VoIP & gaming)
#   5. Hardened WebSocket-SSH proxy (idle timeout + max concurrency semaphore)
#   6. Stunnel4 TLS encrypted tunnel wrapper
#   7. Fail2Ban SSH brute-force protection
#   8. Loopback/RFC1918 isolation + boot-persistent NEXUS_QUOTA iptables rules
#   9. Nexus Agent (deduplicated multi-login concurrency & expiry enforcement)
# ==============================================================================
set -euo pipefail

if [ "${EUID}" -ne 0 ]; then
  echo "Error: Please run as root."
  exit 1
fi

SSH_PORT=22
DROPBEAR_PORT=443
WS_PORT=80
STUNNEL_PORT=444
UDPGW_PORT=7300

while [[ $# -gt 0 ]]; do
  case "$1" in
    --ssh-port) SSH_PORT="$2"; shift 2 ;;
    --dropbear-port) DROPBEAR_PORT="$2"; shift 2 ;;
    --ws-port) WS_PORT="$2"; shift 2 ;;
    --stunnel-port) STUNNEL_PORT="$2"; shift 2 ;;
    --udpgw-port) UDPGW_PORT="$2"; shift 2 ;;
    *) shift ;;
  esac
done

export DEBIAN_FRONTEND=noninteractive
echo "[+] Setting up hardened Ubuntu node for Nexus Connect..."

apt-get update -y
apt-get install -y \
  git curl cmake build-essential gcc g++ \
  dropbear stunnel4 fail2ban python3 iptables ufw openssl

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
EOF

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
DROPBEAR_EXTRA_ARGS="-w -g"
DROPBEAR_BANNER="/etc/nexus-panel/banner.txt"
EOF
if [ -d /etc/dropbear ]; then
  cat <<EOF > /etc/dropbear/dropbear.conf
DROPBEAR_PORT=${DROPBEAR_PORT}
DROPBEAR_EXTRA_ARGS="-w -g"
DROPBEAR_BANNER="/etc/nexus-panel/banner.txt"
EOF
fi
systemctl enable dropbear
systemctl restart dropbear || true

# 4. BadVPN UDPGW
echo "[>] Installing BadVPN UDPGW on 127.0.0.1:${UDPGW_PORT}..."
if [ ! -x /usr/local/bin/badvpn-udpgw ]; then
  rm -rf /usr/src/badvpn /usr/src/badvpn-build
  git clone --depth 1 https://github.com/ambrop72/badvpn.git /usr/src/badvpn
  mkdir -p /usr/src/badvpn-build
  cd /usr/src/badvpn-build
  cmake /usr/src/badvpn -DBUILD_NOTHING_BY_DEFAULT=1 -DBUILD_UDPGW=1
  make -j"$(nproc)" install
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
Description=Nexus WebSocket-SSH Tunnel Proxy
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
if [ ! -f /etc/stunnel/nexus.pem ]; then
  openssl req -new -x509 -days 3650 -nodes \
    -subj "/CN=nexus-tunnel" \
    -out /etc/stunnel/nexus.pem \
    -keyout /etc/stunnel/nexus.pem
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

# 8. Tunnel User Isolation & Boot-Persistent Quota Firewall Service
echo "[>] Configuring VPN user network isolation and persistent iptables quota chain..."
cat <<EOF > /usr/local/bin/nexus-firewall-restore.sh
#!/usr/bin/env bash
set -euo pipefail

UDPGW_PORT="${UDPGW_PORT}"

if ! command -v iptables >/dev/null 2>&1; then
  exit 0
fi

# A) Isolate nexus-vpn users from reaching localhost services (e.g. panel port 3000) & private RFC1918 networks
iptables -N NEXUS_ISOLATE 2>/dev/null || iptables -F NEXUS_ISOLATE
iptables -C OUTPUT -m owner --gid-owner nexus-vpn -j NEXUS_ISOLATE 2>/dev/null || \
  iptables -I OUTPUT 1 -m owner --gid-owner nexus-vpn -j NEXUS_ISOLATE

# Allow BadVPN UDPGW on loopback only
iptables -A NEXUS_ISOLATE -d 127.0.0.1/32 -p tcp --dport "\${UDPGW_PORT}" -j RETURN
# Block all other loopback, link-local, and RFC1918 destinations for tunnel accounts
iptables -A NEXUS_ISOLATE -d 127.0.0.0/8 -j REJECT
iptables -A NEXUS_ISOLATE -d 169.254.0.0/16 -j REJECT
iptables -A NEXUS_ISOLATE -d 10.0.0.0/8 -j REJECT
iptables -A NEXUS_ISOLATE -d 172.16.0.0/12 -j REJECT
iptables -A NEXUS_ISOLATE -d 192.168.0.0/16 -j REJECT
iptables -A NEXUS_ISOLATE -j RETURN

# B) Ensure NEXUS_QUOTA accounting chain & per-user UID rules survive reboots
iptables -N NEXUS_QUOTA 2>/dev/null || true
iptables -C OUTPUT -j NEXUS_QUOTA 2>/dev/null || iptables -I OUTPUT 2 -j NEXUS_QUOTA

if [ -d /etc/nexus-panel/limits ]; then
  for f in /etc/nexus-panel/limits/*.json; do
    [ -e "\$f" ] || continue
    uname="\$(basename "\$f" .json)"
    if id -u "\$uname" >/dev/null 2>&1; then
      u_uid="\$(id -u "\$uname")"
      iptables -C NEXUS_QUOTA -m owner --uid-owner "\$u_uid" -j RETURN 2>/dev/null || \
        iptables -A NEXUS_QUOTA -m owner --uid-owner "\$u_uid" -j RETURN
    fi
  done
fi
EOF
chmod +x /usr/local/bin/nexus-firewall-restore.sh

cat <<EOF > /etc/systemd/system/nexus-firewall.service
[Unit]
Description=Nexus Connect Tunnel Isolation & Quota Firewall Restore
After=network.target

[Service]
Type=oneshot
ExecStart=/usr/local/bin/nexus-firewall-restore.sh
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
EOF

# 9. Nexus Concurrency & Quota Enforcement Agent (deduplicated OpenSSH privsep handling)
echo "[>] Installing Nexus Node Enforcement Agent..."
cat <<'AGENTEOF' > /usr/local/bin/nexus-agent.py
#!/usr/bin/env python3
import glob
import json
import os
import subprocess
import time
from datetime import datetime, timezone

LIMITS_DIR = "/etc/nexus-panel/limits"

def enforce_once():
    if not os.path.isdir(LIMITS_DIR):
        return
    try:
        ps_out = subprocess.check_output(
            ["ps", "-eo", "pid=,ppid=,user=,args="], text=True, stderr=subprocess.DEVNULL
        )
    except Exception:
        return

    user_sessions = {}
    seen_keys = set()
    for line in ps_out.splitlines():
        parts = line.strip().split(None, 3)
        if len(parts) < 4:
            continue
        pid_s, ppid_s, usr, cmd = parts
        if usr == "root":
            continue
        if cmd.startswith("sshd:") or "dropbear" in cmd:
            if "[priv]" in cmd or "[net]" in cmd:
                continue
            key = (usr, ppid_s)
            if key in seen_keys:
                continue
            seen_keys.add(key)
            try:
                user_sessions.setdefault(usr, []).append(int(pid_s))
            except ValueError:
                pass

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
    while True:
        enforce_once()
        time.sleep(15)
AGENTEOF
chmod +x /usr/local/bin/nexus-agent.py

cat <<EOF > /etc/systemd/system/nexus-agent.service
[Unit]
Description=Nexus Connect Per-User Concurrency & Expiry Agent
After=network.target

[Service]
ExecStart=/usr/bin/python3 /usr/local/bin/nexus-agent.py
Restart=always
User=root

[Install]
WantedBy=multi-user.target
EOF

# 10. Install interactive & subcommand 'nexus-node' CLI for every managed Ubuntu node
cat <<'NODECLIEOF' > /usr/local/bin/nexus-node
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

  echo -e "${BOLD}=== Nexus Ubuntu Node Status ===${NC}"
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
    echo -e "${GREEN}[OK]${NC} NEXUS_ISOLATE and NEXUS_QUOTA firewall rules restored."
  else
    echo -e "${RED}[ERR]${NC} Firewall restore script not found."
    return 1
  fi
}

cmd_doctor() {
  local issues=0
  echo -e "${BOLD}=== Nexus Node Smart Doctor ===${NC}"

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
    echo -e "  [${GREEN}OK${NC}] Isolation & quota iptables chains active"
  fi

  echo "----------------------------------------------"
  if [ "${issues}" -eq 0 ]; then
    echo -e "${GREEN}Node is completely healthy.${NC}"
  else
    echo -e "${YELLOW}Completed with ${issues} auto-repaired item(s).${NC}"
  fi
}

show_help() {
  echo "Usage: nexus-node [command]"
  echo "  (no args)        Interactive node management menu"
  echo "  status           Show tunnel daemons and node metrics"
  echo "  start            Start all tunnel services"
  echo "  stop             Stop tunnel services (keeps OpenSSH alive)"
  echo "  restart          Restart all tunnel services"
  echo "  logs [service]   Stream logs (default: nexus-ws)"
  echo "  sessions         List active VPN user tunnel sessions"
  echo "  firewall         Re-apply isolation & quota firewall chains"
  echo "  doctor           Self-diagnose and auto-restart failed services"
}

interactive_menu() {
  while true; do
    echo ""
    echo -e "${BOLD}==============================================${NC}"
    echo -e "  ${CYAN}${BOLD}Nexus Connect — Ubuntu Node CLI${NC}"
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
chmod +x /usr/local/bin/nexus-node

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

echo "======================================================================"
echo "[OK] Hardened Ubuntu Node Setup Complete!"
echo "     TCP BBR        : Enabled"
echo "     OpenSSH        : ${SSH_PORT}"
echo "     Dropbear       : ${DROPBEAR_PORT}"
echo "     WebSocket-SSH  : ${WS_PORT} (max 2000 conns, 300s idle timeout)"
echo "     Stunnel TLS    : ${STUNNEL_PORT}"
echo "     BadVPN UDPGW   : 127.0.0.1:${UDPGW_PORT}"
echo "     Isolation/Quota: Persistent systemd service active"
echo "     Fail2Ban/Agent : Active"
echo "     Node CLI Menu  : run 'nexus-node' anytime"
echo "======================================================================"
