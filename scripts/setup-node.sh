#!/usr/bin/env bash
# ==============================================================================
# Nexus Connect — Ubuntu Node Setup Script (Ubuntu 20.04 / 22.04 / 24.04 LTS)
# Configures:
#   1. OpenSSH (Ubuntu 24.04 ssh.socket + sshd_config.d safe configuration)
#   2. Dropbear lightweight secondary SSH daemon
#   3. BadVPN UDPGW (UDP over TCP for VoIP & gaming)
#   4. WebSocket-SSH lightweight tunnel proxy
#   5. Stunnel4 TLS encrypted tunnel wrapper
#   6. Fail2Ban SSH brute-force protection
#   7. Nexus Agent (multi-login concurrency & expiry enforcement daemon)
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
echo "[+] Setting up Ubuntu node for Nexus Connect..."

apt-get update -y
apt-get install -y \
  git curl cmake build-essential gcc g++ \
  dropbear stunnel4 fail2ban python3 iptables ufw openssl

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
User=root

[Install]
WantedBy=multi-user.target
EOF

# 5. Lightweight WebSocket-SSH Proxy (Python3 asyncio)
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

async def pipe(reader, writer):
    try:
        while True:
            data = await reader.read(16384)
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

async def handle_client(c_reader, c_writer, target_host, target_port):
    try:
        header = await asyncio.wait_for(c_reader.read(4096), timeout=10)
        if not header:
            c_writer.close()
            return
        c_writer.write(RESPONSE)
        await c_writer.drain()
        s_reader, s_writer = await asyncio.open_connection(target_host, target_port)
        await asyncio.gather(pipe(c_reader, s_writer), pipe(s_reader, c_writer))
    except Exception:
        try:
            c_writer.close()
        except Exception:
            pass

async def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=80)
    parser.add_argument("--target", type=int, default=22)
    args = parser.parse_args()
    server = await asyncio.start_server(
        lambda r, w: handle_client(r, w, "127.0.0.1", args.target),
        "0.0.0.0",
        args.port,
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
ExecStart=/usr/bin/python3 /usr/local/bin/nexus-ws-proxy.py --port ${WS_PORT} --target ${SSH_PORT}
Restart=always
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

# 8. Nexus Concurrency & Quota Enforcement Agent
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
            ["ps", "-eo", "pid=,user=,args="], text=True, stderr=subprocess.DEVNULL
        )
    except Exception:
        return

    user_pids = {}
    for line in ps_out.splitlines():
        parts = line.strip().split(None, 2)
        if len(parts) < 3:
            continue
        pid_s, usr, cmd = parts
        if usr == "root":
            continue
        if cmd.startswith("sshd:") or "dropbear" in cmd:
            try:
                user_pids.setdefault(usr, []).append(int(pid_s))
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

        pids = sorted(user_pids.get(user, []))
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

# Enable & start all node services
systemctl daemon-reload
for svc in badvpn nexus-ws stunnel4 fail2ban nexus-agent; do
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
echo "[OK] Ubuntu Node Setup Complete!"
echo "     OpenSSH        : ${SSH_PORT}"
echo "     Dropbear       : ${DROPBEAR_PORT}"
echo "     WebSocket-SSH  : ${WS_PORT}"
echo "     Stunnel TLS    : ${STUNNEL_PORT}"
echo "     BadVPN UDPGW   : 127.0.0.1:${UDPGW_PORT}"
echo "     Fail2Ban/Agent : Active"
echo "======================================================================"
