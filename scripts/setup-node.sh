#!/usr/bin/env bash
# ==============================================================================
# NextShield SSH — Production Ubuntu Node Setup Script (Ubuntu 20.04–26.04 LTS)
# Configures:
#   1. TCP BBR & kernel network throughput tuning
#   2. OpenSSH (Ubuntu 24.04 ssh.socket + sshd_config.d safe configuration)
#   3. Dropbear lightweight secondary SSH daemon (port-22 dpkg race safe)
#   4. BadVPN UDPGW (UDP over TCP for VoIP & gaming, non-root service user)
#   5. Hardened WebSocket-SSH proxy (HTTP Upgrade validation, pipelining, per-IP limits, non-root)
#   6. Stunnel4 TLS encrypted tunnel wrapper (with syslog client-IP logging)
#   7. Unified Fail2Ban protection across SSH, Dropbear, WS-SSH, and Stunnel (iptables-allports)
#   8. IPv4 + IPv6 isolation (with safe systemd-resolved DNS), kernel rate limits & NEXUS_QUOTA
#   9. NextShield Agent (OpenSSH 9.8+ sshd-session & Dropbear concurrency/expiry enforcement)
# ==============================================================================
set -euo pipefail

if [ "${EUID}" -ne 0 ]; then
  echo "Error: Please run as root." >&2
  exit 1
fi

SSH_PORT=auto
DROPBEAR_PORT=443
WS_PORT=80
STUNNEL_PORT=444
UDPGW_PORT=7300
ENABLE_DROPBEAR=0
DROPBEAR_EXPLICIT=0
ENABLE_WS=1
ENABLE_STUNNEL=1
ENABLE_UDPGW=1
PANEL_PORT="${NEXTSHIELD_PORT:-${NEXUS_PORT:-${PORT:-3000}}}"
ENROLL_URL="${NEXTSHIELD_ENROLL_URL:-}"
ENROLL_TOKEN="${NEXTSHIELD_ENROLL_TOKEN:-}"

parse_bool_flag() {
  case "${1:-1}" in
    1|true|TRUE|yes|YES|on|ON) echo "1" ;;
    0|false|FALSE|no|NO|off|OFF) echo "0" ;;
    *) echo "Error: Invalid boolean flag value '${1}'." >&2; exit 1 ;;
  esac
}

validate_port() {
  local name="$1" val="$2"
  if ! [[ "${val}" =~ ^[0-9]+$ ]] || [ "${val}" -lt 1 ] || [ "${val}" -gt 65535 ]; then
    echo "Error: Invalid port for ${name}: ${val}" >&2
    exit 1
  fi
}

detect_current_ssh_port() {
  local p=""
  if command -v ss >/dev/null 2>&1; then
    p="$(ss -H -tlpn 2>/dev/null | awk '/"sshd"/ {print $4}' | sed -nE 's/.*:([0-9]+)$/\1/p' | head -n 1 || true)"
  fi
  if [ -z "${p}" ] && command -v sshd >/dev/null 2>&1; then
    p="$(sshd -T 2>/dev/null | awk '/^port / {print $2; exit}' || true)"
  fi
  if [ -z "${p}" ]; then
    p="$(awk '/^[[:space:]]*Port[[:space:]]+[0-9]+/ {print $2; exit}' /etc/ssh/sshd_config /etc/ssh/sshd_config.d/*.conf 2>/dev/null || true)"
  fi
  if [[ "${p}" =~ ^[0-9]+$ ]] && [ "${p}" -ge 1 ] && [ "${p}" -le 65535 ]; then
    echo "${p}"
  else
    echo "22"
  fi
}

is_port_claimed_by_other_service() {
  local port="$1"
  local own_regex="$2"
  command -v ss >/dev/null 2>&1 || return 1
  local listeners
  listeners="$(ss -H -tlpn 2>/dev/null | awk -v p="${port}" '{addr=$4; sub(/^.*:/, "", addr); if (addr == p) print $0}')"
  [ -z "${listeners}" ] && return 1
  if [ -n "${own_regex}" ]; then
    if ! printf '%s\n' "${listeners}" | grep -qvE "${own_regex}"; then
      return 1
    fi
  fi
  return 0
}

is_port_in_list() {
  local port="$1"
  shift
  local item
  for item in "$@"; do
    [ "${item}" = "${port}" ] && return 0
  done
  return 1
}

resolve_service_port() {
  local label="$1"
  local preferred="$2"
  local own_regex="$3"
  local reserved_csv="$4"
  shift 4
  local reserved_arr=()
  IFS=',' read -r -a reserved_arr <<< "${reserved_csv}"

  if ! is_port_in_list "${preferred}" "${reserved_arr[@]}" && ! is_port_claimed_by_other_service "${preferred}" "${own_regex}"; then
    echo "${preferred}"
    return 0
  fi
  local candidate
  for candidate in "$@"; do
    if ! is_port_in_list "${candidate}" "${reserved_arr[@]}" && ! is_port_claimed_by_other_service "${candidate}" "${own_regex}"; then
      echo "[!] Port ${preferred} is already in use; automatically shifted ${label} to port ${candidate}." >&2
      echo "${candidate}"
      return 0
    fi
  done
  echo "${preferred}"
}

# Resolve the setting before package installation touches /etc/default/dropbear.
# Enrollment passes an explicit preference. Plain re-runs and CLI updates share
# this path, including older nodes whose ports file lacks an enable flag.
resolve_dropbear_setting() {
  local ports_file="$1" defaults_file="$2" state
  if [ "$DROPBEAR_EXPLICIT" = 1 ] || [ ! -f "$ports_file" ]; then
    return 0
  fi
  state="$(systemctl is-enabled dropbear.service 2>/dev/null || true)"
  case "$state" in
    enabled|enabled-runtime) ENABLE_DROPBEAR=1 ;;
    disabled|masked|masked-runtime) ENABLE_DROPBEAR=0 ;;
    *)
      if grep -Eq '^NO_START=0[[:space:]]*$' "$defaults_file" 2>/dev/null; then
        ENABLE_DROPBEAR=1
      elif grep -Eq '^NO_START=1[[:space:]]*$' "$defaults_file" 2>/dev/null; then
        ENABLE_DROPBEAR=0
      else
        echo "Cannot determine existing Dropbear setting. Specify --enable-dropbear 0 or 1." >&2
        return 1
      fi
      ;;
  esac
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --ssh-port) SSH_PORT="${2:?Missing value for $1}"; shift 2 ;;
    --dropbear-port) DROPBEAR_PORT="${2:?Missing value for $1}"; shift 2 ;;
    --ws-port) WS_PORT="${2:?Missing value for $1}"; shift 2 ;;
    --stunnel-port) STUNNEL_PORT="${2:?Missing value for $1}"; shift 2 ;;
    --udpgw-port) UDPGW_PORT="${2:?Missing value for $1}"; shift 2 ;;
    --enable-dropbear) DROPBEAR_EXPLICIT=1; ENABLE_DROPBEAR="$(parse_bool_flag "${2:?Missing value for $1}")"; shift 2 ;;
    --enable-ws) ENABLE_WS="$(parse_bool_flag "${2:?Missing value for $1}")"; shift 2 ;;
    --enable-stunnel) ENABLE_STUNNEL="$(parse_bool_flag "${2:?Missing value for $1}")"; shift 2 ;;
    --enable-udpgw) ENABLE_UDPGW="$(parse_bool_flag "${2:?Missing value for $1}")"; shift 2 ;;
    --panel-port) PANEL_PORT="${2:?Missing value for $1}"; shift 2 ;;
    --enroll-url) ENROLL_URL="${2:?Missing value for $1}"; shift 2 ;;
    --enroll-token) ENROLL_TOKEN="${2:?Missing value for $1}"; shift 2 ;;
    *) shift ;;
  esac
done

resolve_dropbear_setting /etc/nexus-panel/node-ports.env /etc/default/dropbear

if [ "${SSH_PORT}" = "auto" ] || [ "${SSH_PORT}" = "0" ]; then
  SSH_PORT="$(detect_current_ssh_port)"
  echo "[>] Auto-detected existing OpenSSH port: ${SSH_PORT}"
fi

validate_port "SSH_PORT" "${SSH_PORT}"
validate_port "DROPBEAR_PORT" "${DROPBEAR_PORT}"
validate_port "WS_PORT" "${WS_PORT}"
validate_port "STUNNEL_PORT" "${STUNNEL_PORT}"
validate_port "UDPGW_PORT" "${UDPGW_PORT}"

# Automatically shift enabled tunnel ports if occupied by another daemon (e.g. nginx, caddy, vpnserver)
RESERVED_PORTS="${SSH_PORT},${PANEL_PORT}"
if [ "${ENABLE_DROPBEAR}" -eq 1 ]; then
  DROPBEAR_PORT="$(resolve_service_port "Dropbear" "${DROPBEAR_PORT}" '"dropbear"' "${RESERVED_PORTS}" 2222 2223 2244 4430)"
  RESERVED_PORTS="${RESERVED_PORTS},${DROPBEAR_PORT}"
fi
if [ "${ENABLE_WS}" -eq 1 ]; then
  WS_MAIN_PID="$(systemctl show -p MainPID --value nexus-ws 2>/dev/null || echo 0)"
  WS_OWN_REGEX=""
  if [[ "${WS_MAIN_PID}" =~ ^[1-9][0-9]*$ ]]; then
    WS_OWN_REGEX="pid=${WS_MAIN_PID}(,|[^0-9]|$)"
  fi
  WS_PORT="$(resolve_service_port "WebSocket-SSH" "${WS_PORT}" "${WS_OWN_REGEX}" "${RESERVED_PORTS}" 8080 8081 8880 8888)"
  RESERVED_PORTS="${RESERVED_PORTS},${WS_PORT}"
fi
if [ "${ENABLE_STUNNEL}" -eq 1 ]; then
  STUNNEL_PORT="$(resolve_service_port "Stunnel TLS" "${STUNNEL_PORT}" '"stunnel4?"' "${RESERVED_PORTS}" 8443 8444 9443 4440)"
  RESERVED_PORTS="${RESERVED_PORTS},${STUNNEL_PORT}"
fi
if [ "${ENABLE_UDPGW}" -eq 1 ]; then
  UDPGW_PORT="$(resolve_service_port "BadVPN UDPGW" "${UDPGW_PORT}" '"badvpn-udpgw"' "${RESERVED_PORTS}" 7300 7301 7302 7310)"
  RESERVED_PORTS="${RESERVED_PORTS},${UDPGW_PORT}"
fi

export DEBIAN_FRONTEND=noninteractive
export NEEDRESTART_MODE=l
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

if [ -f /etc/default/dropbear ]; then
  if grep -qE '^NO_START=' /etc/default/dropbear; then
    sed -i 's/^NO_START=.*/NO_START=1/' /etc/default/dropbear
  else
    printf '\nNO_START=1\n' >> /etc/default/dropbear
  fi
fi

if [ ! -e /usr/sbin/policy-rc.d ]; then
  cat <<'EOF' > /usr/sbin/policy-rc.d
#!/bin/sh
exit 101
EOF
  chmod +x /usr/sbin/policy-rc.d
  CREATED_POLICY_RC=1
fi

REQUIRED_PKGS=(git curl dropbear stunnel4 fail2ban python3 python3-systemd iptables nftables ufw openssl)
if [ "${ENABLE_UDPGW}" -eq 1 ] && [ ! -x /usr/local/bin/badvpn-udpgw ]; then
  REQUIRED_PKGS+=(cmake build-essential gcc g++)
fi
MISSING_PKGS=()
for pkg in "${REQUIRED_PKGS[@]}"; do
  if [ "$(dpkg-query -W -f='${Status}' "${pkg}" 2>/dev/null || true)" != "install ok installed" ]; then
    MISSING_PKGS+=("${pkg}")
  fi
done
if [ "${#MISSING_PKGS[@]}" -gt 0 ]; then
  apt-get update -y </dev/null
  apt-get install -y \
    -o Dpkg::Options::="--force-confdef" \
    -o Dpkg::Options::="--force-confold" \
    "${MISSING_PKGS[@]}" </dev/null
else
  echo "[>] All required packages already installed — skipping apt."
fi

cleanup_policy_rc
CREATED_POLICY_RC=0

# Dedicated unprivileged system account for nexus-ws and badvpn daemons
if ! id -u nextshield-svc >/dev/null 2>&1; then
  useradd --system --no-create-home --shell /usr/sbin/nologin nextshield-svc
fi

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

# 2. OpenSSH Optimization & Hardening (Ubuntu 24.04 ssh.socket compatible)
echo "[>] Configuring OpenSSH on port ${SSH_PORT}..."
mkdir -p /etc/ssh/sshd_config.d
cat <<EOF > /etc/ssh/sshd_config.d/99-nexus.conf
Port ${SSH_PORT}
AllowTcpForwarding yes
GatewayPorts no
TCPKeepAlive yes
ClientAliveInterval 60
ClientAliveCountMax 3
MaxAuthTries 3
LoginGraceTime 20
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

# Handle Ubuntu 24.04/26.04 systemd socket activation safely without pipefail/SIGPIPE
# Use zz-nextshield.conf (sorts after generator addresses.conf) and explicit 0.0.0.0 + [::]
# because Ubuntu ssh.socket sets BindIPv6Only=ipv6-only (bare ListenStream=PORT drops IPv4!).
SSH_SOCKET_LOAD="$(systemctl show -p LoadState --value ssh.socket 2>/dev/null || true)"
if [ -n "${SSH_SOCKET_LOAD}" ] && [ "${SSH_SOCKET_LOAD}" != "not-found" ]; then
  mkdir -p /etc/systemd/system/ssh.socket.d
  if [ -f /etc/systemd/system/ssh.socket.d/override.conf ] && grep -q '^ListenStream=' /etc/systemd/system/ssh.socket.d/override.conf; then
    rm -f /etc/systemd/system/ssh.socket.d/override.conf
  fi
  rm -f /etc/systemd/system/ssh.socket.d/99-nextshield.conf
  if [ -d /proc/sys/net/ipv6 ]; then
    cat <<EOF > /etc/systemd/system/ssh.socket.d/zz-nextshield.conf
# Managed by NextShield SSH
[Socket]
ListenStream=
ListenStream=0.0.0.0:${SSH_PORT}
ListenStream=[::]:${SSH_PORT}
EOF
  else
    cat <<EOF > /etc/systemd/system/ssh.socket.d/zz-nextshield.conf
# Managed by NextShield SSH
[Socket]
ListenStream=
ListenStream=0.0.0.0:${SSH_PORT}
EOF
  fi
fi

# Validate sshd configuration before restarting to prevent lockout
sshd -t
systemctl daemon-reload
if systemctl is-enabled ssh.socket >/dev/null 2>&1; then
  systemctl restart ssh.socket
fi
systemctl restart ssh || systemctl restart sshd

# 3. Dropbear Lightweight SSH Server (Ubuntu 20.04 / 22.04 / 24.04 compatible)
echo "[>] Configuring Dropbear (enabled=${ENABLE_DROPBEAR}, port=${DROPBEAR_PORT})..."
echo "Authorized SSH tunnel access only." > /etc/nexus-panel/banner.txt
DROPBEAR_NO_START=0
if [ "${ENABLE_DROPBEAR}" -eq 0 ]; then
  DROPBEAR_NO_START=1
fi
cat <<EOF > /etc/default/dropbear
NO_START=${DROPBEAR_NO_START}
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
cat <<EOF > /etc/systemd/system/dropbear.service.d/99-nextshield.conf
# Managed by NextShield SSH
[Service]
EnvironmentFile=-/etc/default/dropbear
EnvironmentFile=-/etc/dropbear/dropbear.conf
ExecStart=
ExecStart=${DROPBEAR_BIN} -EF -p \${DROPBEAR_PORT} \$DROPBEAR_EXTRA_ARGS
EOF
rm -f /etc/systemd/system/dropbear.service.d/override.conf

systemctl daemon-reload
if [ "${ENABLE_DROPBEAR}" -eq 1 ]; then
  systemctl enable dropbear
  systemctl restart dropbear
else
  systemctl disable --now dropbear 2>/dev/null || true
fi

# 4. BadVPN UDPGW (non-root nextshield-svc)
echo "[>] Installing BadVPN UDPGW (enabled=${ENABLE_UDPGW}, 127.0.0.1:${UDPGW_PORT})..."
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
    cmake /usr/src/badvpn -DCMAKE_POLICY_VERSION_MINIMUM=3.5 -DBUILD_NOTHING_BY_DEFAULT=1 -DBUILD_UDPGW=1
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
User=nextshield-svc
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
CapabilityBoundingSet=

[Install]
WantedBy=multi-user.target
EOF

# 5. Hardened WebSocket-SSH Proxy (strict Upgrade validation, pipelining, per-IP rate limits, Fail2Ban logging)
echo "[>] Configuring WebSocket-SSH proxy (enabled=${ENABLE_WS}, port=${WS_PORT})..."
cat <<'PYEOF' > /usr/local/bin/nexus-ws-proxy.py
#!/usr/bin/env python3
import argparse
import asyncio
import base64
import collections
import hashlib
import re
import sys
import time

MAX_HEADER_BYTES = 4096
HEADER_TIMEOUT_SEC = 10.0
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
REQUEST_LINE_RE = re.compile(r"^GET\s+\S+\s+HTTP/1\.[01]$", re.IGNORECASE)

RESPONSE_101_BASE = (
    "HTTP/1.1 101 Switching Protocols\r\n"
    "Upgrade: websocket\r\n"
    "Connection: Upgrade\r\n"
)
RESPONSE_400 = (
    b"HTTP/1.1 400 Bad Request\r\n"
    b"Connection: close\r\n"
    b"Content-Length: 0\r\n\r\n"
)
RESPONSE_426 = (
    b"HTTP/1.1 426 Upgrade Required\r\n"
    b"Upgrade: websocket\r\n"
    b"Connection: close\r\n"
    b"Content-Length: 0\r\n\r\n"
)
RESPONSE_429 = (
    b"HTTP/1.1 429 Too Many Requests\r\n"
    b"Connection: close\r\n"
    b"Content-Length: 0\r\n\r\n"
)


def log_event(event_name, client_ip, **fields):
    parts = [f"{event_name}", f"ip={client_ip}"]
    for k, v in fields.items():
        parts.append(f"{k}={v}")
    print(" ".join(parts), flush=True)


def parse_upgrade_request(raw_header_bytes):
    """
    Validate an HTTP/1.x WebSocket Upgrade request while preserving compatibility with
    raw-TCP SSH-over-WS clients (HTTP Custom / Dark Tunnel / NetMod) that omit Sec-WebSocket-Key.
    Returns (ok, reason, ws_key_or_none).
    """
    try:
        header_text = raw_header_bytes.decode("latin-1")
    except Exception:
        return False, "decode_error", None

    lines = header_text.split("\r\n")
    if not lines or not REQUEST_LINE_RE.match(lines[0].strip()):
        return False, "bad_request_line", None

    headers = {}
    for line in lines[1:]:
        if not line:
            continue
        if ":" not in line:
            return False, "malformed_header", None
        k, v = line.split(":", 1)
        key = k.strip().lower()
        val = v.strip()
        if key in headers:
            headers[key] = f"{headers[key]}, {val}"
        else:
            headers[key] = val

    upgrade_tokens = [t.strip().lower() for t in headers.get("upgrade", "").split(",") if t.strip()]
    conn_tokens = [t.strip().lower() for t in headers.get("connection", "").split(",") if t.strip()]

    if "websocket" not in upgrade_tokens:
        return False, "missing_upgrade_websocket", None
    if "upgrade" not in conn_tokens:
        return False, "missing_connection_upgrade", None

    ws_key = headers.get("sec-websocket-key")
    return True, "ok", ws_key


def build_101_response(ws_key=None):
    resp = RESPONSE_101_BASE
    if ws_key:
        accept = base64.b64encode(
            hashlib.sha1((ws_key + WS_GUID).encode("ascii", errors="ignore")).digest()
        ).decode("ascii")
        resp += f"Sec-WebSocket-Accept: {accept}\r\n"
    return (resp + "\r\n").encode("ascii")


async def read_http_header(reader, max_bytes=MAX_HEADER_BYTES, timeout_sec=HEADER_TIMEOUT_SEC):
    buf = bytearray()
    deadline = time.monotonic() + timeout_sec
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return None, b"", "header_timeout"
        chunk = await asyncio.wait_for(reader.read(min(1024, max_bytes - len(buf) + 1)), timeout=remaining)
        if not chunk:
            return None, b"", "eof_before_header"
        buf.extend(chunk)
        sep = buf.find(b"\r\n\r\n")
        if sep != -1:
            return bytes(buf[:sep]), bytes(buf[sep + 4:]), "ok"
        if len(buf) > max_bytes:
            return None, b"", "header_too_large"


async def close_writer_safely(writer):
    if writer is None:
        return
    try:
        writer.close()
        await asyncio.wait_for(writer.wait_closed(), timeout=2.0)
    except Exception:
        pass


class PerIpGuard:
    def __init__(self, max_conns_per_ip=20, max_rate_per_ip=20, window_sec=60.0):
        self.max_conns_per_ip = max(1, max_conns_per_ip)
        self.max_rate_per_ip = max(1, max_rate_per_ip)
        self.window_sec = max(5.0, window_sec)
        self.active = collections.defaultdict(int)
        self.recent = collections.defaultdict(collections.deque)

    def try_acquire(self, ip):
        now = time.monotonic()
        dq = self.recent[ip]
        cutoff = now - self.window_sec
        while dq and dq[0] < cutoff:
            dq.popleft()
        if len(dq) >= self.max_rate_per_ip or self.active[ip] >= self.max_conns_per_ip:
            return False
        dq.append(now)
        self.active[ip] += 1
        return True

    def release(self, ip):
        if self.active.get(ip, 0) <= 1:
            self.active.pop(ip, None)
        else:
            self.active[ip] -= 1
        # Periodically prune stale idle buckets
        if len(self.recent) > 4096:
            cutoff = time.monotonic() - self.window_sec
            stale = [k for k, q in self.recent.items() if (not q or q[-1] < cutoff) and k not in self.active]
            for k in stale:
                self.recent.pop(k, None)


async def pipe_stream(reader, writer, idle_timeout):
    total = 0
    try:
        while True:
            data = await asyncio.wait_for(reader.read(16384), timeout=idle_timeout)
            if not data:
                break
            total += len(data)
            writer.write(data)
            await writer.drain()
    except Exception:
        pass
    return total


async def handle_client(c_reader, c_writer, target_host, target_port, sem, guard, idle_timeout):
    peer = c_writer.get_extra_info("peername")
    client_ip = peer[0] if isinstance(peer, (tuple, list)) and peer else "unknown"
    if client_ip.startswith("::ffff:"):
        client_ip = client_ip[7:]

    if sem.locked():
        await close_writer_safely(c_writer)
        return

    if not guard.try_acquire(client_ip):
        log_event("NEXUS_WS_RATELIMIT", client_ip)
        try:
            c_writer.write(RESPONSE_429)
            await asyncio.wait_for(c_writer.drain(), timeout=2.0)
        except Exception:
            pass
        await close_writer_safely(c_writer)
        return

    async with sem:
        s_writer = None
        started = time.monotonic()
        try:
            raw_hdr, leftover, hdr_status = await read_http_header(c_reader)
            if raw_hdr is None:
                if hdr_status != "eof_before_header":
                    log_event("NEXUS_WS_INVALID", client_ip, reason=hdr_status)
                    try:
                        c_writer.write(RESPONSE_400)
                        await asyncio.wait_for(c_writer.drain(), timeout=2.0)
                    except Exception:
                        pass
                return

            ok, reason, ws_key = parse_upgrade_request(raw_hdr)
            if not ok:
                log_event("NEXUS_WS_INVALID", client_ip, reason=reason)
                resp = RESPONSE_426 if reason.startswith("missing_") else RESPONSE_400
                try:
                    c_writer.write(resp)
                    await asyncio.wait_for(c_writer.drain(), timeout=2.0)
                except Exception:
                    pass
                return

            s_reader, s_writer = await asyncio.wait_for(
                asyncio.open_connection(target_host, target_port), timeout=10.0
            )
            c_writer.write(build_101_response(ws_key))
            await c_writer.drain()

            # Preserve any pipelined SSH banner/bytes sent right after HTTP Upgrade headers
            pipelined_rx = 0
            if leftover:
                pipelined_rx = len(leftover)
                s_writer.write(leftover)
                await s_writer.drain()

            t_c2s = asyncio.create_task(pipe_stream(c_reader, s_writer, idle_timeout))
            t_s2c = asyncio.create_task(pipe_stream(s_reader, c_writer, idle_timeout))
            done, pending = await asyncio.wait({t_c2s, t_s2c}, return_when=asyncio.FIRST_COMPLETED)
            backend_closed_first = t_s2c in done and t_c2s not in done

            for task in pending:
                task.cancel()
            await asyncio.gather(*pending, return_exceptions=True)

            rx_bytes = pipelined_rx + (t_c2s.result() if t_c2s.done() and not t_c2s.cancelled() else 0)
            tx_bytes = t_s2c.result() if t_s2c.done() and not t_s2c.cancelled() else 0
            duration = time.monotonic() - started

            # Flag rapid backend-terminated short sessions with client payload typical of SSH auth brute-force
            if backend_closed_first and rx_bytes > 0 and duration < 15.0 and (rx_bytes + tx_bytes) < 16384:
                log_event(
                    "NEXUS_WS_AUTH_CHURN",
                    client_ip,
                    duration=f"{duration:.2f}",
                    rx=rx_bytes,
                    tx=tx_bytes,
                )
        except Exception:
            pass
        finally:
            await close_writer_safely(s_writer)
            await close_writer_safely(c_writer)
            guard.release(client_ip)


async def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=80)
    parser.add_argument("--target", type=int, default=22)
    parser.add_argument("--max-conns", type=int, default=2000)
    parser.add_argument("--max-conns-per-ip", type=int, default=20)
    parser.add_argument("--max-rate-per-ip", type=int, default=20)
    parser.add_argument("--idle-timeout", type=int, default=300)
    args = parser.parse_args()

    sem = asyncio.Semaphore(max(50, args.max_conns))
    guard = PerIpGuard(
        max_conns_per_ip=args.max_conns_per_ip,
        max_rate_per_ip=args.max_rate_per_ip,
        window_sec=60.0,
    )
    server = await asyncio.start_server(
        lambda r, w: handle_client(r, w, "127.0.0.1", args.target, sem, guard, args.idle_timeout),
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
ExecStart=/usr/bin/python3 /usr/local/bin/nexus-ws-proxy.py --port ${WS_PORT} --target ${SSH_PORT} --max-conns 2000 --max-conns-per-ip 20 --max-rate-per-ip 20 --idle-timeout 300
Restart=always
LimitNOFILE=65535
User=nextshield-svc
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF

# 6. Stunnel4 TLS Wrapper (with real client IP logging to syslog/journald)
echo "[>] Configuring Stunnel4 TLS (enabled=${ENABLE_STUNNEL}, port=${STUNNEL_PORT})..."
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
syslog = yes
debug = notice
socket = a:SO_REUSEADDR=1
socket = l:TCP_NODELAY=1
socket = r:TCP_NODELAY=1

[nexus-ssh-tls]
accept = 0.0.0.0:${STUNNEL_PORT}
connect = 127.0.0.1:${SSH_PORT}
EOF

if [ -f /etc/default/stunnel4 ]; then
  sed -i "s/^ENABLED=.*/ENABLED=${ENABLE_STUNNEL}/" /etc/default/stunnel4
fi

# 7. Unified Fail2Ban Protection (dedicated jail.d drop-in, never overwrites jail.local)
echo "[>] Configuring Fail2Ban across all enabled tunnel services..."
mkdir -p /etc/fail2ban/filter.d /etc/fail2ban/jail.d

cat <<'F2BWSEOF' > /etc/fail2ban/filter.d/nexus-ws.conf
# Managed by NextShield SSH
[Definition]
failregex = NEXUS_WS_(?:INVALID|RATELIMIT|AUTH_CHURN)\s+ip=<HOST>\b
ignoreregex =
F2BWSEOF

cat <<'F2BSTEOF' > /etc/fail2ban/filter.d/nexus-stunnel.conf
# Managed by NextShield SSH
[Definition]
failregex = Service \[nexus-ssh-tls\] accepted connection from (?:::ffff:)?<HOST>:\d+
            SSL_accept:.*from (?:::ffff:)?<HOST>:\d+
ignoreregex =
F2BSTEOF

F2B_DROPBEAR_ENABLED="false"
F2B_WS_ENABLED="false"
F2B_STUNNEL_ENABLED="false"
[ "${ENABLE_DROPBEAR}" -eq 1 ] && F2B_DROPBEAR_ENABLED="true"
[ "${ENABLE_WS}" -eq 1 ] && F2B_WS_ENABLED="true"
[ "${ENABLE_STUNNEL}" -eq 1 ] && F2B_STUNNEL_ENABLED="true"

cat <<EOF > /etc/fail2ban/jail.d/99-nextshield.conf
# Managed by NextShield SSH
[DEFAULT]
backend = systemd
banaction = iptables-allports
banaction_allports = iptables-allports

[sshd]
enabled = true
port = ${SSH_PORT}
maxretry = 5
bantime = 3600
findtime = 600

[dropbear]
enabled = ${F2B_DROPBEAR_ENABLED}
port = ${DROPBEAR_PORT}
journalmatch = _SYSTEMD_UNIT=dropbear.service
maxretry = 5
bantime = 3600
findtime = 600

[nexus-ws]
enabled = ${F2B_WS_ENABLED}
filter = nexus-ws
journalmatch = _SYSTEMD_UNIT=nexus-ws.service
maxretry = 8
bantime = 3600
findtime = 300

[nexus-stunnel]
enabled = ${F2B_STUNNEL_ENABLED}
filter = nexus-stunnel
journalmatch = _SYSTEMD_UNIT=stunnel4.service
maxretry = 20
bantime = 3600
findtime = 60
EOF

# 8. Tunnel User Isolation (IPv4 + IPv6 with safe local DNS), Kernel Rate-Limit & Persistent Quota Rules
echo "[>] Configuring IPv4/IPv6 VPN user isolation, kernel rate limits, and persistent iptables quota chains..."
cat <<EOF > /usr/local/bin/nexus-firewall-restore.sh
#!/usr/bin/env bash
set -euo pipefail

UDPGW_PORT="${UDPGW_PORT}"
PANEL_PORT="${PANEL_PORT}"
DROPBEAR_PORT="${DROPBEAR_PORT}"
WS_PORT="${WS_PORT}"
STUNNEL_PORT="${STUNNEL_PORT}"
ENABLE_UDPGW="${ENABLE_UDPGW}"
ENABLE_DROPBEAR="${ENABLE_DROPBEAR}"
ENABLE_WS="${ENABLE_WS}"
ENABLE_STUNNEL="${ENABLE_STUNNEL}"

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

allow_resolv_dns_v4() {
  # Always allow systemd-resolved local stub listeners (Ubuntu 20.04/22.04/24.04) on DNS port 53 only
  iptables -A NEXUS_ISOLATE -d 127.0.0.53/32 -p udp --dport 53 -j RETURN
  iptables -A NEXUS_ISOLATE -d 127.0.0.53/32 -p tcp --dport 53 -j RETURN
  iptables -A NEXUS_ISOLATE -d 127.0.0.54/32 -p udp --dport 53 -j RETURN
  iptables -A NEXUS_ISOLATE -d 127.0.0.54/32 -p tcp --dport 53 -j RETURN
  if [ -r /etc/resolv.conf ]; then
    while read -r kw ip _; do
      [ "\$kw" = "nameserver" ] || continue
      if [[ "\$ip" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}\$ ]] && [ "\$ip" != "127.0.0.53" ] && [ "\$ip" != "127.0.0.54" ]; then
        iptables -A NEXUS_ISOLATE -d "\${ip}/32" -p udp --dport 53 -j RETURN 2>/dev/null || true
        iptables -A NEXUS_ISOLATE -d "\${ip}/32" -p tcp --dport 53 -j RETURN 2>/dev/null || true
      fi
    done < /etc/resolv.conf
  fi
}

allow_resolv_dns_v6() {
  if [ -r /etc/resolv.conf ]; then
    while read -r kw ip _; do
      [ "\$kw" = "nameserver" ] || continue
      if [[ "\$ip" == *:* ]]; then
        ip6tables -A NEXUS_ISOLATE -d "\${ip}/128" -p udp --dport 53 -j RETURN 2>/dev/null || true
        ip6tables -A NEXUS_ISOLATE -d "\${ip}/128" -p tcp --dport 53 -j RETURN 2>/dev/null || true
      fi
    done < /etc/resolv.conf
  fi
}

apply_kernel_ratelimit() {
  local bin="\$1"
  "\${bin}" -N NEXUS_RATELIMIT 2>/dev/null || "\${bin}" -F NEXUS_RATELIMIT
  "\${bin}" -C INPUT -j NEXUS_RATELIMIT 2>/dev/null || "\${bin}" -I INPUT 1 -j NEXUS_RATELIMIT
  local pair tag rest enabled port
  for pair in "stun:\${ENABLE_STUNNEL}:\${STUNNEL_PORT}" "ws:\${ENABLE_WS}:\${WS_PORT}" "db:\${ENABLE_DROPBEAR}:\${DROPBEAR_PORT}"; do
    tag="\${pair%%:*}"
    rest="\${pair#*:}"
    enabled="\${rest%%:*}"
    port="\${rest#*:}"
    [ "\${enabled}" = "1" ] || continue
    # Hashlimit names stay <= 12 chars (kernel IFNAMSIZ-1 safe); 60/min + burst 90 tolerates mobile CGNAT
    "\${bin}" -A NEXUS_RATELIMIT -p tcp --dport "\${port}" -m conntrack --ctstate NEW \
      -m hashlimit --hashlimit-name "nx_\${tag}_rl" --hashlimit-mode srcip \
      --hashlimit-above 60/min --hashlimit-burst 90 -j DROP 2>/dev/null || true
  done
  "\${bin}" -A NEXUS_RATELIMIT -j RETURN
}

if command -v iptables >/dev/null 2>&1; then
  # A) IPv4: Isolate nexus-vpn users (both primary GID and legacy supplementary group members)
  iptables -N NEXUS_ISOLATE 2>/dev/null || iptables -F NEXUS_ISOLATE
  if iptables -C OUTPUT -m owner --gid-owner nexus-vpn --suppl-groups -j NEXUS_ISOLATE 2>/dev/null; then
    iptables -D OUTPUT -m owner --gid-owner nexus-vpn -j NEXUS_ISOLATE 2>/dev/null || true
  elif iptables -I OUTPUT 1 -m owner --gid-owner nexus-vpn --suppl-groups -j NEXUS_ISOLATE 2>/dev/null; then
    iptables -D OUTPUT -m owner --gid-owner nexus-vpn -j NEXUS_ISOLATE 2>/dev/null || true
  else
    iptables -C OUTPUT -m owner --gid-owner nexus-vpn -j NEXUS_ISOLATE 2>/dev/null || \
      iptables -I OUTPUT 1 -m owner --gid-owner nexus-vpn -j NEXUS_ISOLATE
  fi

  # Allow BadVPN UDPGW on loopback (when enabled) and strictly port 53 to configured DNS stubs/resolvers
  if [ "\${ENABLE_UDPGW}" = "1" ]; then
    iptables -A NEXUS_ISOLATE -d 127.0.0.1/32 -p tcp --dport "\${UDPGW_PORT}" -j RETURN
  fi
  allow_resolv_dns_v4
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

  # C) IPv4: Per-IP new-connection rate limit on Stunnel/WS/Dropbear
  apply_kernel_ratelimit iptables
fi

if command -v ip6tables >/dev/null 2>&1; then
  # D) IPv6: Mirror NEXUS_ISOLATE (both primary GID and legacy supplementary group members)
  ip6tables -N NEXUS_ISOLATE 2>/dev/null || ip6tables -F NEXUS_ISOLATE
  if ip6tables -C OUTPUT -m owner --gid-owner nexus-vpn --suppl-groups -j NEXUS_ISOLATE 2>/dev/null; then
    ip6tables -D OUTPUT -m owner --gid-owner nexus-vpn -j NEXUS_ISOLATE 2>/dev/null || true
  elif ip6tables -I OUTPUT 1 -m owner --gid-owner nexus-vpn --suppl-groups -j NEXUS_ISOLATE 2>/dev/null; then
    ip6tables -D OUTPUT -m owner --gid-owner nexus-vpn -j NEXUS_ISOLATE 2>/dev/null || true
  else
    ip6tables -C OUTPUT -m owner --gid-owner nexus-vpn -j NEXUS_ISOLATE 2>/dev/null || \
      ip6tables -I OUTPUT 1 -m owner --gid-owner nexus-vpn -j NEXUS_ISOLATE
  fi

  allow_resolv_dns_v6
  ip6tables -A NEXUS_ISOLATE -d ::1/128 -j REJECT
  ip6tables -A NEXUS_ISOLATE -d fc00::/7 -j REJECT
  ip6tables -A NEXUS_ISOLATE -d fe80::/10 -j REJECT
  if [ -n "\${PANEL_PORT}" ] && [ "\${PANEL_PORT}" != "80" ] && [ "\${PANEL_PORT}" != "443" ]; then
    ip6tables -A NEXUS_ISOLATE -p tcp --dport "\${PANEL_PORT}" -j REJECT
  fi
  ip6tables -A NEXUS_ISOLATE -j RETURN

  # E) IPv6: Mirror NEXUS_QUOTA accounting chain & per-user UID rules
  ip6tables -N NEXUS_QUOTA 2>/dev/null || true
  ip6tables -C OUTPUT -j NEXUS_QUOTA 2>/dev/null || ip6tables -I OUTPUT 2 -j NEXUS_QUOTA
  apply_uid_quota_rules ip6tables

  # F) IPv6: Per-IP new-connection rate limit
  apply_kernel_ratelimit ip6tables
fi

# Restore download tracking without replacing active counters on service restarts.
if [ -f /etc/nexus-panel/quota.nft ] && command -v nft >/dev/null 2>&1; then
  nft list table inet nextshield_rx >/dev/null 2>&1 || nft -f /etc/nexus-panel/quota.nft || echo "Download accounting unavailable" >&2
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

# 9. NextShield Concurrency & Quota Enforcement Agent (OpenSSH 9.8+ sshd-session & Dropbear aware)
echo "[>] Installing NextShield Node Enforcement Agent..."
cat <<'AGENTEOF' > /usr/local/bin/nexus-agent.py
#!/usr/bin/env python3
import glob
import json
import os
import pwd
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
    matched_lines = []
    try:
        log_text = subprocess.check_output(
            ["journalctl", "-u", "dropbear", "-n", "2000", "--no-pager"],
            text=True,
            stderr=subprocess.DEVNULL,
        )
        matched_lines = [ln for ln in log_text.splitlines() if "auth succeeded" in ln.lower()][-400:]
    except Exception:
        matched_lines = []

    if not matched_lines and os.path.isfile("/var/log/auth.log"):
        try:
            with open("/var/log/auth.log", "r", encoding="utf-8", errors="ignore") as f:
                tail = f.readlines()[-2000:]
            matched_lines = [ln for ln in tail if "dropbear" in ln.lower() and "auth succeeded" in ln.lower()][-400:]
        except Exception:
            matched_lines = []

    auth_by_pid = {}
    for line in matched_lines:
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
            ["ps", "-eo", "pid=,ppid=,uid=,comm=,args="],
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
        pid_s, ppid_s, uid_s, comm, cmd = parts
        try:
            pid = int(pid_s)
            ppid = int(ppid_s)
            uid = int(uid_s)
        except ValueError:
            continue

        if comm == "dropbear" and ppid != 1:
            # Keep the real process UID. A root-owned Dropbear worker must never
            # be attributed to a VPN account or killed as if it belonged to one.
            dropbear_workers.append((pid, uid))
            continue

        if uid == 0:
            continue
        try:
            usr = pwd.getpwuid(uid).pw_name
        except KeyError:
            continue
        if usr == "root":
            continue
        if cmd.startswith(("sshd:", "sshd-session:")):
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
        for pid, uid in dropbear_workers:
            if pid in seen_dropbear_pids:
                continue
            if uid == 0:
                # Pre-auth workers and authenticated forwarding workers that did
                # not drop privileges are excluded (FAIL-open visibility, never
                # misattributed to a user or root).
                continue
            try:
                username = pwd.getpwuid(uid).pw_name
            except KeyError:
                continue
            if not username or username == "root":
                continue
            auth = auth_by_pid.get(pid)
            client_ip = ""
            if auth:
                auth_user, client_ip = auth
                if auth_user != username:
                    # PID/username mismatch: do not attribute this process.
                    continue
            seen_dropbear_pids.add(pid)
            sessions.append({
                "pid": pid,
                "username": username,
                "clientIp": client_ip,
                "protocol": "dropbear",
            })

    return sessions


def parse_expiry(value):
    if not value:
        return None
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except Exception:
        return None


def enforce_once():
    if not os.path.isdir(LIMITS_DIR):
        return 15.0
    active_sessions = collect_active_sessions()

    user_sessions = {}
    for sess in active_sessions:
        user_sessions.setdefault(sess["username"], []).append(sess["pid"])

    now = datetime.now(timezone.utc)
    sleep_seconds = 15.0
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
            exp = parse_expiry(expires_at)
            if exp is not None:
                if exp.tzinfo is None:
                    exp = exp.replace(tzinfo=timezone.utc)
                if exp <= now:
                    locked = True
                else:
                    delta = (exp - now).total_seconds()
                    if delta > 0:
                        sleep_seconds = min(sleep_seconds, max(0.05, delta))

        pids = sorted(user_sessions.get(user, []))
        if locked:
            # Always lock the OS account at exact UTC expiry, even when there is
            # no active session right now, so a new login cannot slip in during
            # the chage daily-date grace window.
            subprocess.run(["usermod", "-L", user], stderr=subprocess.DEVNULL)
            for pid in pids:
                subprocess.run(["kill", "-9", str(pid)], stderr=subprocess.DEVNULL)
            continue

        raw_max_conn = cfg.get("maxConnections", 2)
        max_conn = int(raw_max_conn) if raw_max_conn is not None else 2
        if max_conn > 0 and len(pids) > max_conn:
            for extra_pid in pids[max_conn:]:
                subprocess.run(["kill", "-9", str(extra_pid)], stderr=subprocess.DEVNULL)
    return sleep_seconds


if __name__ == "__main__":
    if "--sessions" in sys.argv:
        print(json.dumps(collect_active_sessions()))
        sys.exit(0)
    while True:
        delay = enforce_once()
        time.sleep(delay)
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

# 10. Install interactive & subcommand 'nextshield-node' CLI (+ legacy 'nexus-node' symlink) atomically
TMP_NODE_CLI="$(mktemp /usr/local/bin/.nextshield-node.tmp.XXXXXX)"
cat <<'NODECLIEOF' > "${TMP_NODE_CLI}"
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
  elif ! systemctl is-enabled --quiet "${svc}" 2>/dev/null; then
    printf "${YELLOW}disabled${NC}"
  else
    printf "${RED}inactive${NC}"
  fi
}

cmd_status() {
  local load_avg mem_info bbr_state user_cnt
  load_avg="$(cut -d' ' -f1-3 /proc/loadavg 2>/dev/null || echo 'n/a')"
  mem_info="$(free -h 2>/dev/null | awk '/Mem:/ {print $3 " / " $2}' || echo 'n/a')"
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
    if systemctl is-enabled --quiet "${svc}" 2>/dev/null; then
      systemctl start "${svc}" 2>/dev/null || true
    fi
  done
  echo -e "${GREEN}[OK]${NC} Enabled node tunnel services started."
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
    if systemctl is-enabled --quiet "${svc}" 2>/dev/null; then
      systemctl restart "${svc}" 2>/dev/null || true
    fi
  done
  echo -e "${GREEN}[OK]${NC} Enabled node tunnel services restarted."
}

cmd_logs() {
  local target="${1:-nexus-ws}"
  journalctl -u "${target}" -f -n 80
}

cmd_sessions() {
  echo -e "${BOLD}=== Active Tunnel Sessions ===${NC}"
  if [ -x /usr/local/bin/nexus-agent.py ]; then
    python3 - <<'PY'
import json, subprocess
try:
    raw = subprocess.check_output(["/usr/local/bin/nexus-agent.py", "--sessions"], text=True, stderr=subprocess.DEVNULL)
    rows = json.loads(raw or "[]")
except Exception:
    rows = []
if not rows:
    print("  (no active tunnel sessions)")
else:
    for r in rows:
        print(f"  PID {str(r.get('pid','')):<7} | User {str(r.get('username','')):<16} | Proto {str(r.get('protocol','')):<8} | IP {r.get('clientIp') or 'Connected'}")
PY
  else
    echo "  nexus-agent.py not found."
  fi
}

cmd_firewall() {
  if [ -x /usr/local/bin/nexus-firewall-restore.sh ]; then
    /usr/local/bin/nexus-firewall-restore.sh
    echo -e "${GREEN}[OK]${NC} IPv4/IPv6 NEXUS_ISOLATE, NEXUS_RATELIMIT, and NEXUS_QUOTA rules restored."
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
    if ! systemctl is-enabled --quiet "${svc}" 2>/dev/null; then
      echo -e "  [${YELLOW}SKIP${NC}] ${svc} disabled by configuration"
      continue
    fi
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
    echo -e "  [${GREEN}OK${NC}] Isolation, rate-limit & quota iptables/ip6tables chains active"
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
  echo "  start            Start enabled tunnel services"
  echo "  stop             Stop tunnel services (keeps OpenSSH alive)"
  echo "  restart          Restart enabled tunnel services"
  echo "  logs [service]   Stream logs (default: nexus-ws)"
  echo "  sessions         List active VPN user tunnel sessions"
  echo "  firewall         Re-apply IPv4/IPv6 isolation, rate-limit & quota firewall chains"
  echo "  doctor           Self-diagnose and auto-restart failed services"
  echo ""
  echo "  Note: after a panel update (e.g. 'nextshield update'), re-run this stack with:"
  echo "        nextshield update --reapply-node"
  echo "  Non-interactive 'nextshield update' does NOT re-apply node scripts automatically."
}

interactive_menu() {
  while true; do
    echo ""
    echo -e "${BOLD}==============================================${NC}"
    echo -e "  ${CYAN}${BOLD}NextShield SSH — Ubuntu Node CLI${NC}"
    echo -e "${BOLD}==============================================${NC}"
    echo "  1) Node Status & Services"
    echo "  2) Start Enabled Tunnel Services"
    echo "  3) Stop Tunnel Services"
    echo "  4) Restart Enabled Tunnel Services"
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
chmod 755 "${TMP_NODE_CLI}"
mv -f "${TMP_NODE_CLI}" /usr/local/bin/nextshield-node
ln -sf /usr/local/bin/nextshield-node /usr/local/bin/nexus-node

# Enable & start core services; honor protocol enable flags for optional tunnel daemons
systemctl daemon-reload
for svc in nexus-firewall fail2ban nexus-agent; do
  systemctl enable "${svc}" || true
  systemctl restart "${svc}" || true
done

if [ "${ENABLE_UDPGW}" -eq 1 ]; then
  systemctl enable badvpn || true
  systemctl restart badvpn || true
else
  systemctl disable --now badvpn 2>/dev/null || true
fi

if [ "${ENABLE_WS}" -eq 1 ]; then
  systemctl enable nexus-ws || true
  systemctl restart nexus-ws || true
else
  systemctl disable --now nexus-ws 2>/dev/null || true
fi

if [ "${ENABLE_STUNNEL}" -eq 1 ]; then
  systemctl enable stunnel4 || true
  systemctl restart stunnel4 || true
else
  systemctl disable --now stunnel4 2>/dev/null || true
fi

# Firewall rules (open only enabled ports)
if command -v ufw >/dev/null 2>&1; then
  ufw allow "${SSH_PORT}/tcp" || true
  if [ "${ENABLE_DROPBEAR}" -eq 1 ]; then
    ufw allow "${DROPBEAR_PORT}/tcp" || true
  fi
  if [ "${ENABLE_WS}" -eq 1 ]; then
    ufw allow "${WS_PORT}/tcp" || true
  fi
  if [ "${ENABLE_STUNNEL}" -eq 1 ]; then
    ufw allow "${STUNNEL_PORT}/tcp" || true
  fi
fi

# Persist effective resolved ports for control-plane enrollment & panel sync
mkdir -p /etc/nexus-panel
cat <<EOF > /etc/nexus-panel/node-ports.env
SSH_PORT=${SSH_PORT}
DROPBEAR_PORT=${DROPBEAR_PORT}
WS_PORT=${WS_PORT}
STUNNEL_PORT=${STUNNEL_PORT}
UDPGW_PORT=${UDPGW_PORT}
EOF
chmod 644 /etc/nexus-panel/node-ports.env

# Collect node SHA-256 SSH host key fingerprint for MITM pinning
HOST_FP="$(ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub -E sha256 2>/dev/null | awk '{print $2}' || ssh-keygen -lf /etc/ssh/ssh_host_rsa_key.pub -E sha256 2>/dev/null | awk '{print $2}' || true)"

# Optional direct enrollment callback when --enroll-url & --enroll-token are provided
if [ -n "${ENROLL_URL}" ] && [ -n "${ENROLL_TOKEN}" ]; then
  PUBLIC_IP="$(curl -4fsS --max-time 6 https://api.ipify.org 2>/dev/null || curl -4fsS --max-time 6 https://ifconfig.me 2>/dev/null || hostname -I | awk '{print $1}')"
  OS_INFO="$(. /etc/os-release 2>/dev/null && echo "${PRETTY_NAME}" || uname -sr)"
  ENROLL_PAYLOAD="$(python3 -c 'import json,sys; print(json.dumps({"token":sys.argv[1],"ip":sys.argv[2],"hostFingerprint":sys.argv[3],"osInfo":sys.argv[4],"sshPort":int(sys.argv[5]),"dropbearPort":int(sys.argv[6]),"wsPort":int(sys.argv[7]),"stunnelPort":int(sys.argv[8]),"udpgwPort":int(sys.argv[9])}))' "${ENROLL_TOKEN}" "${PUBLIC_IP}" "${HOST_FP}" "${OS_INFO}" "${SSH_PORT}" "${DROPBEAR_PORT}" "${WS_PORT}" "${STUNNEL_PORT}" "${UDPGW_PORT}")"
  curl -fsSL -X POST "${ENROLL_URL}" -H "Content-Type: application/json" -d "${ENROLL_PAYLOAD}" >/dev/null
  echo "[OK] Node enrolled with control plane (${PUBLIC_IP}, pinned: ${HOST_FP:-TOFU})."
fi

echo "NEXTSHIELD_EFFECTIVE_PORTS ssh=${SSH_PORT} dropbear=${DROPBEAR_PORT} ws=${WS_PORT} stunnel=${STUNNEL_PORT} udpgw=${UDPGW_PORT}"

echo "======================================================================"
echo "[OK] Hardened Ubuntu Node Setup Complete!"
echo "     TCP BBR        : Enabled"
echo "     OpenSSH        : ${SSH_PORT} (MaxAuthTries=3, LoginGraceTime=20)"
echo "     Dropbear       : $([ "${ENABLE_DROPBEAR}" -eq 1 ] && echo "port ${DROPBEAR_PORT}" || echo "disabled")"
echo "     WebSocket-SSH  : $([ "${ENABLE_WS}" -eq 1 ] && echo "port ${WS_PORT} (non-root, Upgrade-validated)" || echo "disabled")"
echo "     Stunnel TLS    : $([ "${ENABLE_STUNNEL}" -eq 1 ] && echo "port ${STUNNEL_PORT} (Fail2Ban + hashlimit)" || echo "disabled")"
echo "     BadVPN UDPGW   : $([ "${ENABLE_UDPGW}" -eq 1 ] && echo "127.0.0.1:${UDPGW_PORT} (non-root)" || echo "disabled")"
echo "     Isolation/Quota: IPv4 + IPv6 persistent (safe local DNS 127.0.0.53/54)"
echo "     Host SSH Key   : ${HOST_FP:-unavailable}"
echo "     Fail2Ban/Agent : Active (systemd backend, iptables-allports)"
echo "     Node CLI Menu  : run 'nextshield-node' anytime"
echo "======================================================================"
