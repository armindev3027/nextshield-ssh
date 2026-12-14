#!/usr/bin/env bash
# ==============================================================================
# NextShield SSH — Smart Ubuntu Installer & Full CLI Control Tool (`nextshield`)
# Supports Ubuntu 20.04 / 22.04 / 24.04 LTS
# ==============================================================================
set -euo pipefail

if [ "${EUID}" -ne 0 ]; then
  echo "Error: Please run this installer as root (sudo bash install-panel.sh)." >&2
  exit 1
fi

resolve_install_dir() {
  if [ -n "${NEXTSHIELD_INSTALL_DIR:-}" ]; then
    echo "${NEXTSHIELD_INSTALL_DIR}"
  elif [ -d /opt/nexus-connect ] && [ ! -d /opt/nextshield-ssh ]; then
    echo "/opt/nexus-connect"
  else
    echo "/opt/nextshield-ssh"
  fi
}

INSTALL_DIR="$(resolve_install_dir)"
REPO_URL="${NEXTSHIELD_REPO_URL:-${NEXUS_REPO_URL:-https://github.com/armindev3027/nextshield-ssh.git}}"
PANEL_PORT="${NEXTSHIELD_PORT:-${NEXUS_PORT:-3000}}"
PANEL_DOMAIN="${NEXTSHIELD_DOMAIN:-${NEXUS_DOMAIN:-}}"

REQ_SSH_PORT="${NEXTSHIELD_SSH_PORT:-${NEXUS_SSH_PORT:-}}"
REQ_DROPBEAR_PORT="${NEXTSHIELD_DROPBEAR_PORT:-${NEXUS_DROPBEAR_PORT:-}}"
REQ_WS_PORT="${NEXTSHIELD_WS_PORT:-${NEXUS_WS_PORT:-}}"
REQ_STUNNEL_PORT="${NEXTSHIELD_STUNNEL_PORT:-${NEXUS_STUNNEL_PORT:-}}"
REQ_UDPGW_PORT="${NEXTSHIELD_UDPGW_PORT:-${NEXUS_UDPGW_PORT:-}}"

install_cli() {
  cat <<'CLIEOF' > /usr/local/bin/nextshield
#!/usr/bin/env bash
set -euo pipefail

if [ -n "${NEXTSHIELD_INSTALL_DIR:-}" ]; then
  INSTALL_DIR="${NEXTSHIELD_INSTALL_DIR}"
elif [ -d /opt/nextshield-ssh ]; then
  INSTALL_DIR="/opt/nextshield-ssh"
elif [ -d /opt/nexus-connect ]; then
  INSTALL_DIR="/opt/nexus-connect"
else
  INSTALL_DIR="/opt/nextshield-ssh"
fi

ENV_FILE="${INSTALL_DIR}/.env"
DB_FILE="${INSTALL_DIR}/data/database.sqlite"
BACKUP_DIR="${INSTALL_DIR}/backups"

GREEN='\033[0;32m'
RED='\033[0;31m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
BOLD='\033[1m'
NC='\033[0m'

load_env() {
  PANEL_PORT=3000
  if [ -f "${ENV_FILE}" ]; then
    # shellcheck disable=SC1090
    source "${ENV_FILE}"
    PANEL_PORT="${PORT:-3000}"
  fi
}

svc_badge() {
  local svc="$1"
  if systemctl is-active --quiet "${svc}" 2>/dev/null; then
    printf "${GREEN}active${NC}"
  else
    printf "${RED}inactive${NC}"
  fi
}

cmd_status() {
  load_env
  local load_avg mem_info disk_info bbr_state db_size
  load_avg="$(cut -d' ' -f1-3 /proc/loadavg 2>/dev/null || echo 'n/a')"
  mem_info="$(free -h 2>/dev/null | awk '/Mem:/ {print $3 " / " $2}')"
  disk_info="$(df -h / 2>/dev/null | awk 'NR==2 {print $3 " / " $2 " (" $5 ")"}')"
  bbr_state="$(sysctl -n net.ipv4.tcp_congestion_control 2>/dev/null || echo 'unknown')"
  db_size="$(du -h "${DB_FILE}" 2>/dev/null | awk '{print $1}' || echo '0B')"

  echo -e "${BOLD}=== NextShield SSH System Status ===${NC}"
  printf "  %-16s : %b (Port %s)\n" "nexus-panel" "$(svc_badge nexus-panel)" "${PANEL_PORT}"
  if systemctl list-unit-files 2>/dev/null | grep -q '^caddy.service'; then
    printf "  %-16s : %b\n" "caddy (HTTPS)" "$(svc_badge caddy)"
  fi
  echo -e "${BOLD}--- Local Node Tunnel Services ---${NC}"
  for svc in ssh dropbear badvpn nexus-ws stunnel4 fail2ban nexus-agent nexus-firewall; do
    printf "  %-16s : %b\n" "${svc}" "$(svc_badge "${svc}")"
  done
  echo -e "${BOLD}--- Host Telemetry ---${NC}"
  echo "  Load Avg : ${load_avg}"
  echo "  Memory   : ${mem_info}"
  echo "  Disk (/) : ${disk_info}"
  echo "  TCP BBR  : ${bbr_state}"
  echo "  SQLite   : ${db_size}"
  if curl -fsS --max-time 3 "http://127.0.0.1:${PANEL_PORT}/api/auth/status" >/dev/null 2>&1; then
    echo -e "  API Ping : ${GREEN}OK (HTTP 200)${NC}"
  else
    echo -e "  API Ping : ${RED}UNREACHABLE${NC}"
  fi
}

cmd_start() {
  systemctl start nexus-panel
  if [ "${1:-}" = "all" ]; then
    for svc in dropbear badvpn nexus-ws stunnel4 fail2ban nexus-agent nexus-firewall; do
      systemctl start "${svc}" 2>/dev/null || true
    done
  fi
  echo -e "${GREEN}[OK]${NC} NextShield SSH started."
}

cmd_stop() {
  systemctl stop nexus-panel
  if [ "${1:-}" = "all" ]; then
    for svc in dropbear badvpn nexus-ws stunnel4 nexus-agent; do
      systemctl stop "${svc}" 2>/dev/null || true
    done
  fi
  echo -e "${YELLOW}[OK]${NC} NextShield SSH stopped."
}

cmd_restart() {
  systemctl restart nexus-panel
  if [ "${1:-}" = "all" ]; then
    for svc in dropbear badvpn nexus-ws stunnel4 fail2ban nexus-agent nexus-firewall; do
      systemctl restart "${svc}" 2>/dev/null || true
    done
  fi
  echo -e "${GREEN}[OK]${NC} NextShield SSH restarted."
}

cmd_logs() {
  local lines="${1:-100}"
  journalctl -u nexus-panel -f -n "${lines}"
}

cmd_backup() {
  mkdir -p "${BACKUP_DIR}"
  local ts out
  ts="$(date +%Y%m%d-%H%M%S)"
  out="${BACKUP_DIR}/nextshield-db-${ts}.sqlite"
  if [ -f "${DB_FILE}" ]; then
    sqlite3 "${DB_FILE}" ".backup '${out}'"
    chmod 600 "${out}"
    # Retain latest 14 backups automatically
    ls -1t "${BACKUP_DIR}"/nextshield-db-*.sqlite "${BACKUP_DIR}"/nexus-db-*.sqlite 2>/dev/null | tail -n +15 | xargs -r rm -f
    echo -e "${GREEN}[OK]${NC} Snapshot created: ${out}"
  else
    echo -e "${RED}[ERR]${NC} Database file not found at ${DB_FILE}."
    return 1
  fi
}

cmd_update() {
  load_env
  if [ ! -d "${INSTALL_DIR}/.git" ]; then
    echo -e "${RED}[ERR]${NC} ${INSTALL_DIR} is not a git repository. Cannot run git pull."
    return 1
  fi
  echo -e "${CYAN}[>] Creating automatic pre-update database backup...${NC}"
  cmd_backup || true
  cd "${INSTALL_DIR}"
  echo -e "${CYAN}[>] Pulling latest changes from Git...${NC}"
  git pull --ff-only
  echo -e "${CYAN}[>] Installing dependencies & building...${NC}"
  npm install
  npm run build

  if [ -f "${INSTALL_DIR}/scripts/install-panel.sh" ]; then
    echo -e "${CYAN}[>] Refreshing NextShield CLI...${NC}"
    NEXTSHIELD_INSTALL_DIR="${INSTALL_DIR}" bash "${INSTALL_DIR}/scripts/install-panel.sh" --refresh-cli
  fi

  systemctl restart nexus-panel
  sleep 2
  if curl -fsS --max-time 5 "http://127.0.0.1:${PANEL_PORT}/api/auth/status" >/dev/null 2>&1; then
    echo -e "${GREEN}[OK]${NC} NextShield SSH updated and verified healthy!"
  else
    echo -e "${RED}[WARN]${NC} Panel restarted but health probe did not respond yet. Check: nextshield logs"
  fi

  if [ -f "${INSTALL_DIR}/scripts/setup-node.sh" ]; then
    local setup_cmd
    setup_cmd="sudo bash ${INSTALL_DIR}/scripts/setup-node.sh --ssh-port ${NEXUS_SSH_PORT:-22} --dropbear-port ${NEXUS_DROPBEAR_PORT:-443} --ws-port ${NEXUS_WS_PORT:-80} --stunnel-port ${NEXUS_STUNNEL_PORT:-444} --udpgw-port ${NEXUS_UDPGW_PORT:-7300} --panel-port ${PANEL_PORT}"
    if [ -t 0 ]; then
      read -rp "Re-apply local node tunnel stack (setup-node.sh) now? [y/N]: " reapply_ans
      if [[ "${reapply_ans}" =~ ^[Yy]$ ]]; then
        bash "${INSTALL_DIR}/scripts/setup-node.sh" \
          --ssh-port "${NEXUS_SSH_PORT:-22}" \
          --dropbear-port "${NEXUS_DROPBEAR_PORT:-443}" \
          --ws-port "${NEXUS_WS_PORT:-80}" \
          --stunnel-port "${NEXUS_STUNNEL_PORT:-444}" \
          --udpgw-port "${NEXUS_UDPGW_PORT:-7300}" \
          --panel-port "${PANEL_PORT}"
      else
        echo -e "${YELLOW}[NOTE]${NC} If tunnel node scripts changed, re-run: ${setup_cmd}"
      fi
    else
      echo -e "${YELLOW}[NOTE]${NC} To apply updated node tunnel scripts, run: ${setup_cmd}"
    fi
  fi
}

cmd_doctor() {
  load_env
  local issues=0
  echo -e "${BOLD}=== NextShield SSH Smart Doctor & Self-Heal ===${NC}"

  # 1. Check .env & VAULT_SECRET
  if [ -f "${ENV_FILE}" ]; then
    chmod 600 "${ENV_FILE}"
    if grep -Eq '^VAULT_SECRET=.{16,}' "${ENV_FILE}"; then
      echo -e "  [${GREEN}OK${NC}] VAULT_SECRET configured (permissions 600)"
    else
      echo -e "  [${YELLOW}FIX${NC}] Missing VAULT_SECRET — generating strong 64-hex key..."
      echo "VAULT_SECRET=$(openssl rand -hex 32)" >> "${ENV_FILE}"
      issues=$((issues + 1))
    fi
  else
    echo -e "  [${RED}ERR${NC}] ${ENV_FILE} missing!"
    issues=$((issues + 1))
  fi

  # 2. SQLite integrity check
  if [ -f "${DB_FILE}" ]; then
    local integrity
    integrity="$(sqlite3 "${DB_FILE}" "PRAGMA integrity_check;" 2>/dev/null || echo 'failed')"
    if [ "${integrity}" = "ok" ]; then
      echo -e "  [${GREEN}OK${NC}] SQLite database integrity verified"
    else
      echo -e "  [${RED}ERR${NC}] SQLite integrity issue: ${integrity}"
      issues=$((issues + 1))
    fi
  fi

  # 3. Auto-heal crashed services
  for svc in nexus-panel nexus-firewall badvpn nexus-ws stunnel4 fail2ban nexus-agent; do
    if systemctl list-unit-files 2>/dev/null | grep -q "^${svc}.service"; then
      if systemctl is-active --quiet "${svc}"; then
        echo -e "  [${GREEN}OK${NC}] Service ${svc} is running"
      else
        echo -e "  [${YELLOW}FIX${NC}] Service ${svc} was stopped — restarting..."
        systemctl restart "${svc}" 2>/dev/null || true
        issues=$((issues + 1))
      fi
    fi
  done

  # 4. Restore isolation/quota iptables & ip6tables chains
  if [ -x /usr/local/bin/nexus-firewall-restore.sh ]; then
    /usr/local/bin/nexus-firewall-restore.sh
    echo -e "  [${GREEN}OK${NC}] IPv4/IPv6 firewall isolation & quota chains verified"
  fi

  # 5. API responsiveness
  if curl -fsS --max-time 4 "http://127.0.0.1:${PANEL_PORT}/api/auth/status" >/dev/null 2>&1; then
    echo -e "  [${GREEN}OK${NC}] Panel API responding on 127.0.0.1:${PANEL_PORT}"
  else
    echo -e "  [${RED}ERR${NC}] Panel API not responding on 127.0.0.1:${PANEL_PORT}"
    issues=$((issues + 1))
  fi

  echo "----------------------------------------------"
  if [ "${issues}" -eq 0 ]; then
    echo -e "${GREEN}All checks passed with zero issues.${NC}"
  else
    echo -e "${YELLOW}Completed with ${issues} auto-repaired/flagged item(s).${NC}"
  fi
}

cmd_port() {
  local new_port="${1:-}"
  if [ -z "${new_port}" ]; then
    read -rp "Enter new panel port (1024-65535): " new_port
  fi
  if [[ "${new_port}" =~ ^[0-9]+$ ]] && [ "${new_port}" -ge 1024 ] && [ "${new_port}" -le 65535 ]; then
    touch "${ENV_FILE}"
    chmod 600 "${ENV_FILE}"
    if grep -qE '^PORT=' "${ENV_FILE}"; then
      sed -i "s/^PORT=.*/PORT=${new_port}/" "${ENV_FILE}"
    else
      printf 'PORT=%s\n' "${new_port}" >> "${ENV_FILE}"
    fi
    if [ -f /etc/caddy/Caddyfile ]; then
      sed -i "s|reverse_proxy 127.0.0.1:[0-9]*|reverse_proxy 127.0.0.1:${new_port}|g" /etc/caddy/Caddyfile
      systemctl reload caddy 2>/dev/null || systemctl restart caddy 2>/dev/null || true
    fi
    if [ -f /usr/local/bin/nexus-firewall-restore.sh ]; then
      sed -i "s/^PANEL_PORT=.*/PANEL_PORT=\"${new_port}\"/" /usr/local/bin/nexus-firewall-restore.sh
      bash /usr/local/bin/nexus-firewall-restore.sh || true
    fi
    ufw allow "${new_port}/tcp" 2>/dev/null || true
    systemctl restart nexus-panel
    echo -e "${GREEN}[OK]${NC} Panel moved to port ${new_port}."
  else
    echo -e "${RED}[ERR]${NC} Invalid port."
    return 1
  fi
}

cmd_domain() {
  local dom="${1:-}"
  if [ -z "${dom}" ]; then
    read -rp "Enter domain pointing to this VPS (e.g. panel.example.com): " dom
  fi
  if [ -n "${dom}" ]; then
    NEXTSHIELD_INSTALL_DIR="${INSTALL_DIR}" NEXTSHIELD_DOMAIN="${dom}" bash "${INSTALL_DIR}/scripts/install-panel.sh"
  fi
}

cmd_reset_admin() {
  sqlite3 "${DB_FILE}" "DELETE FROM admins; DELETE FROM auth_sessions;"
  echo -e "${GREEN}[OK]${NC} Admin credentials reset. Open the web panel to create a new administrator."
}

cmd_uninstall() {
  read -rp "Type YES to completely remove NextShield SSH: " confirm
  if [ "${confirm}" != "YES" ]; then
    echo "Uninstall cancelled."
    return 0
  fi

  echo -e "${CYAN}[>] Stopping and disabling NextShield SSH services...${NC}"
  systemctl stop nexus-panel nexus-agent nexus-ws badvpn nexus-firewall dropbear stunnel4 2>/dev/null || true
  systemctl disable nexus-panel nexus-agent nexus-ws badvpn nexus-firewall 2>/dev/null || true

  # Remove Caddy site configuration only if managed by our installer
  if [ -f /etc/caddy/Caddyfile ] && grep -qE 'Managed by (NextShield SSH|Nexus Connect)|reverse_proxy 127\.0\.0\.1:' /etc/caddy/Caddyfile; then
    rm -f /etc/caddy/Caddyfile
    systemctl reload caddy 2>/dev/null || systemctl stop caddy 2>/dev/null || true
    echo -e "${GREEN}[OK]${NC} Removed installer-managed Caddy site configuration (/etc/caddy/Caddyfile)."
  fi

  # Remove OpenSSH drop-in & socket override safely, then verify & reload sshd
  rm -f /etc/ssh/sshd_config.d/99-nexus.conf /etc/ssh/sshd_config.d/98-nexus-security.conf
  rm -rf /etc/systemd/system/ssh.socket.d
  rm -rf /etc/systemd/system/dropbear.service.d

  # Remove Dropbear / Stunnel4 / Fail2Ban / sysctl panel configs
  rm -f /etc/stunnel/stunnel.conf /etc/stunnel/nexus.pem
  rm -f /etc/dropbear/dropbear.conf
  if [ -f /etc/default/dropbear ]; then
    sed -i 's/^NO_START=.*/NO_START=1/' /etc/default/dropbear || true
  fi
  if [ -f /etc/fail2ban/jail.local ] && grep -q '^\[sshd\]' /etc/fail2ban/jail.local; then
    rm -f /etc/fail2ban/jail.local
    systemctl restart fail2ban 2>/dev/null || true
  fi
  rm -f /etc/sysctl.d/99-nexus-bbr.conf

  # Remove systemd units & helper scripts
  rm -f /etc/systemd/system/nexus-panel.service \
        /etc/systemd/system/nexus-agent.service \
        /etc/systemd/system/nexus-ws.service \
        /etc/systemd/system/badvpn.service \
        /etc/systemd/system/nexus-firewall.service \
        /usr/local/bin/nexus-ws-proxy.py \
        /usr/local/bin/nexus-agent.py \
        /usr/local/bin/nexus-firewall-restore.sh \
        /usr/local/bin/nextshield \
        /usr/local/bin/nexus \
        /usr/local/bin/nextshield-node \
        /usr/local/bin/nexus-node

  systemctl daemon-reload
  if command -v sshd >/dev/null 2>&1 && sshd -t 2>/dev/null; then
    systemctl restart ssh.socket 2>/dev/null || true
    systemctl restart ssh 2>/dev/null || systemctl restart sshd 2>/dev/null || true
  fi

  rm -rf "${INSTALL_DIR}"

  if [ -d /etc/nexus-panel ]; then
    if [ -t 0 ]; then
      read -rp "Also remove /etc/nexus-panel/ (per-user limit metadata & banner)? [y/N]: " rm_etc
      if [[ "${rm_etc}" =~ ^[Yy]$ ]]; then
        rm -rf /etc/nexus-panel
        echo -e "${GREEN}[OK]${NC} Removed /etc/nexus-panel/."
      else
        echo -e "${YELLOW}[NOTE]${NC} Preserved /etc/nexus-panel/."
      fi
    else
      echo -e "${YELLOW}[NOTE]${NC} Preserved /etc/nexus-panel/ (remove manually if no longer needed)."
    fi
  fi

  echo -e "${GREEN}[OK]${NC} NextShield SSH removed cleanly."
}

show_help() {
  echo "Usage: nextshield [command]"
  echo ""
  echo "Commands:"
  echo "  (no args)        Open interactive terminal control menu"
  echo "  status           Show panel, tunnel services, and host health"
  echo "  start [all]      Start panel (or panel + all local tunnel services)"
  echo "  stop [all]       Stop panel (or panel + local tunnel services)"
  echo "  restart [all]    Restart panel (or panel + all local tunnel services)"
  echo "  logs [lines]     Stream live panel logs"
  echo "  update           Backup DB, git pull, rebuild, refresh CLI, and verify health"
  echo "  backup           Create a hot SQLite snapshot in ${BACKUP_DIR}"
  echo "  doctor           Run smart diagnostics and auto-repair crashed services"
  echo "  port [num]       Change panel port"
  echo "  domain [fqdn]    Configure domain & Auto-HTTPS (Caddy)"
  echo "  reset-admin      Re-enable First-Run admin account setup"
  echo "  uninstall        Remove NextShield SSH cleanly"
}

interactive_menu() {
  while true; do
    load_env
    echo ""
    echo -e "${BOLD}==================================================${NC}"
    echo -e "  ${CYAN}${BOLD}NextShield SSH — Control Plane CLI${NC}  [$(svc_badge nexus-panel)]"
    echo -e "${BOLD}==================================================${NC}"
    echo "  1) Status & Service Health      7) Smart Doctor (Self-Heal)"
    echo "  2) Start Panel                  8) Backup Database Snapshot"
    echo "  3) Stop Panel                   9) Update Panel (Safe + Backup)"
    echo "  4) Restart Panel (+ Services)  10) Change Panel Port"
    echo "  5) Live Panel Logs             11) Domain & Auto-HTTPS (Caddy)"
    echo "  6) Node CLI (nextshield-node)  12) Reset Admin Password"
    echo "  0) Exit                        99) Uninstall NextShield SSH"
    echo "=================================================="
    read -rp "Select an option: " choice
    echo ""
    case "${choice}" in
      1) cmd_status ;;
      2) cmd_start ;;
      3) cmd_stop ;;
      4) cmd_restart all ;;
      5) cmd_logs 80 ;;
      6) if command -v nextshield-node >/dev/null 2>&1; then nextshield-node; else echo "nextshield-node not installed."; fi ;;
      7) cmd_doctor ;;
      8) cmd_backup ;;
      9) cmd_update ;;
      10) cmd_port ;;
      11) cmd_domain ;;
      12) cmd_reset_admin ;;
      99) cmd_uninstall; exit 0 ;;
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
  start) cmd_start "${2:-}" ;;
  stop) cmd_stop "${2:-}" ;;
  restart) cmd_restart "${2:-}" ;;
  logs) cmd_logs "${2:-100}" ;;
  update) cmd_update ;;
  backup) cmd_backup ;;
  doctor) cmd_doctor ;;
  port) cmd_port "${2:-}" ;;
  domain) cmd_domain "${2:-}" ;;
  reset-admin) cmd_reset_admin ;;
  uninstall) cmd_uninstall ;;
  -h|--help|help) show_help ;;
  *) echo "Unknown command: $1"; show_help; exit 1 ;;
esac
CLIEOF
  chmod +x /usr/local/bin/nextshield
  ln -sf /usr/local/bin/nextshield /usr/local/bin/nexus
}

if [ "${1:-}" = "--refresh-cli" ]; then
  install_cli
  echo "[OK] Refreshed /usr/local/bin/nextshield (and /usr/local/bin/nexus symlink)."
  exit 0
fi

is_port_busy() {
  local p="$1"
  ss -H -tuln 2>/dev/null | awk '{print $5}' | grep -Eq "(^|:)${p}$"
}

pick_free_port() {
  local preferred="$1"
  shift
  if ! is_port_busy "${preferred}"; then
    echo "${preferred}"
    return
  fi
  for candidate in "$@"; do
    if ! is_port_busy "${candidate}"; then
      echo "${candidate}"
      return
    fi
  done
  echo "${preferred}"
}

upsert_env() {
  local file="$1" key="$2" val="$3"
  touch "${file}"
  ENV_KEY="${key}" ENV_VAL="${val}" awk '
    BEGIN { k = ENVIRON["ENV_KEY"]; v = ENVIRON["ENV_VAL"]; found = 0 }
    index($0, k "=") == 1 { print k "=" v; found = 1; next }
    { print }
    END { if (!found) print k "=" v }
  ' "${file}" > "${file}.tmp" && mv "${file}.tmp" "${file}"
  chmod 600 "${file}"
}

echo "======================================================================"
echo "  NextShield SSH — Smart Production Installer (Ubuntu 20.04–24.04)"
echo "======================================================================"

export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y curl git ca-certificates gnupg ufw openssl sqlite3 iproute2

# 1. Smart low-RAM guard: provision 1 GB swap if total RAM < 1024 MB and no swap exists
TOTAL_RAM_MB="$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo 2>/dev/null || echo 1024)"
SWAP_TOTAL_KB="$(awk '/SwapTotal/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)"
if [ "${TOTAL_RAM_MB}" -lt 1024 ] && [ "${SWAP_TOTAL_KB}" -eq 0 ] && [ ! -f /swapfile ]; then
  echo "[>] Low-RAM VPS detected (${TOTAL_RAM_MB}MB). Creating 1GB swapfile for reliable builds..."
  fallocate -l 1G /swapfile 2>/dev/null || dd if=/dev/zero of=/swapfile bs=1M count=1024 status=none
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile || true
  grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

# 2. Install Node.js 22 LTS (required for built-in node:sqlite)
if ! command -v node >/dev/null 2>&1 || [ "$(node -v | cut -d'.' -f1 | tr -d 'v')" -lt 22 ]; then
  echo "[>] Installing Node.js 22 LTS..."
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

NODE_BIN="$(command -v node)"
if [ -z "${NODE_BIN}" ]; then
  echo "Error: node binary not found in PATH after installation." >&2
  exit 1
fi

# 3. Clone or copy repository BEFORE creating data/backups inside INSTALL_DIR
if [ ! -d "${INSTALL_DIR}/.git" ]; then
  if [ "$(pwd)" != "${INSTALL_DIR}" ] && [ -f "./package.json" ] && [ -z "${NEXTSHIELD_REPO_URL:-${NEXUS_REPO_URL:-}}" ]; then
    echo "[>] Copying local project files into ${INSTALL_DIR}..."
    mkdir -p "${INSTALL_DIR}"
    cp -a ./. "${INSTALL_DIR}/"
  else
    echo "[>] Cloning repository from ${REPO_URL}..."
    if [ ! -d "${INSTALL_DIR}" ] || [ -z "$(ls -A "${INSTALL_DIR}" 2>/dev/null)" ]; then
      rm -rf "${INSTALL_DIR}"
      git clone "${REPO_URL}" "${INSTALL_DIR}"
    else
      TMP_CLONE="$(mktemp -d)"
      git clone "${REPO_URL}" "${TMP_CLONE}"
      cp -a "${TMP_CLONE}/." "${INSTALL_DIR}/"
      rm -rf "${TMP_CLONE}"
    fi
  fi
fi

mkdir -p "${INSTALL_DIR}/data" "${INSTALL_DIR}/backups"
cd "${INSTALL_DIR}"

# 4. Detect public IP and smartly choose conflict-free ports
SERVER_IP="$(curl -4 -fsS --max-time 5 https://ifconfig.me 2>/dev/null || hostname -I | awk '{print $1}')"
ENV_FILE="${INSTALL_DIR}/.env"

if [ -f "${ENV_FILE}" ]; then
  # Respect existing configured ports on re-runs
  # shellcheck disable=SC1090
  source "${ENV_FILE}"
  PANEL_PORT="${NEXTSHIELD_PORT:-${NEXUS_PORT:-${PORT:-${PANEL_PORT}}}}"
  SSH_PORT="${REQ_SSH_PORT:-${NEXUS_SSH_PORT:-22}}"
  DROPBEAR_PORT="${REQ_DROPBEAR_PORT:-${NEXUS_DROPBEAR_PORT:-443}}"
  WS_PORT="${REQ_WS_PORT:-${NEXUS_WS_PORT:-80}}"
  STUNNEL_PORT="${REQ_STUNNEL_PORT:-${NEXUS_STUNNEL_PORT:-444}}"
  UDPGW_PORT="${REQ_UDPGW_PORT:-${NEXUS_UDPGW_PORT:-7300}}"

  if [ -n "${PANEL_DOMAIN}" ]; then
    # Shift any 80/443 bindings off so Caddy can bind 80/443 cleanly
    if [ "${PANEL_PORT}" = "80" ] || [ "${PANEL_PORT}" = "443" ]; then
      PANEL_PORT="$(pick_free_port 3000 3001 8440 8880)"
    fi
    if [ "${WS_PORT}" = "80" ] || [ "${WS_PORT}" = "443" ]; then
      WS_PORT="$(pick_free_port 8080 8081 8888)"
    fi
    if [ "${DROPBEAR_PORT}" = "443" ] || [ "${DROPBEAR_PORT}" = "80" ]; then
      DROPBEAR_PORT="$(pick_free_port 2222 2223 2244)"
    fi
    if [ "${STUNNEL_PORT}" = "443" ] || [ "${STUNNEL_PORT}" = "80" ]; then
      STUNNEL_PORT="$(pick_free_port 8443 8444 9443)"
    fi
    upsert_env "${ENV_FILE}" "PORT" "${PANEL_PORT}"
    upsert_env "${ENV_FILE}" "NEXUS_SSH_PORT" "${SSH_PORT}"
    upsert_env "${ENV_FILE}" "NEXUS_DROPBEAR_PORT" "${DROPBEAR_PORT}"
    upsert_env "${ENV_FILE}" "NEXUS_WS_PORT" "${WS_PORT}"
    upsert_env "${ENV_FILE}" "NEXUS_STUNNEL_PORT" "${STUNNEL_PORT}"
    upsert_env "${ENV_FILE}" "NEXUS_UDPGW_PORT" "${UDPGW_PORT}"
    upsert_env "${ENV_FILE}" "TRUST_PROXY" "loopback"
    upsert_env "${ENV_FILE}" "PANEL_PUBLIC_URL" "https://${PANEL_DOMAIN}"
  fi
  upsert_env "${ENV_FILE}" "NEXTSHIELD_ENABLE_HOST_EXEC" "true"
else
  SSH_PORT="${REQ_SSH_PORT:-22}"
  if [ -z "${NEXTSHIELD_PORT:-${NEXUS_PORT:-}}" ]; then
    PANEL_PORT="$(pick_free_port 3000 3001 8440 8880)"
  fi
  if [ -n "${PANEL_DOMAIN}" ]; then
    # Reserve 80/443 for Caddy Auto-HTTPS reverse proxy
    DROPBEAR_PORT="${REQ_DROPBEAR_PORT:-$(pick_free_port 2222 2223 2244)}"
    WS_PORT="${REQ_WS_PORT:-$(pick_free_port 8080 8081 8888)}"
    STUNNEL_PORT="${REQ_STUNNEL_PORT:-$(pick_free_port 8443 8444 9443)}"
  else
    DROPBEAR_PORT="${REQ_DROPBEAR_PORT:-$(pick_free_port 443 2222 2244)}"
    WS_PORT="${REQ_WS_PORT:-$(pick_free_port 80 8080 8888)}"
    STUNNEL_PORT="${REQ_STUNNEL_PORT:-$(pick_free_port 444 8443 9443)}"
  fi
  UDPGW_PORT="${REQ_UDPGW_PORT:-$(pick_free_port 7300 7301 7302)}"

  VAULT_KEY="$(openssl rand -hex 32)"
  cat <<EOF > "${ENV_FILE}"
NODE_ENV=production
PORT=${PANEL_PORT}
HOST=0.0.0.0
VAULT_SECRET=${VAULT_KEY}
NEXTSHIELD_ENABLE_HOST_EXEC=true
NEXUS_PUBLIC_IP=${SERVER_IP}
NEXUS_SSH_PORT=${SSH_PORT}
NEXUS_DROPBEAR_PORT=${DROPBEAR_PORT}
NEXUS_WS_PORT=${WS_PORT}
NEXUS_STUNNEL_PORT=${STUNNEL_PORT}
NEXUS_UDPGW_PORT=${UDPGW_PORT}
EOF
  if [ -n "${PANEL_DOMAIN}" ]; then
    upsert_env "${ENV_FILE}" "TRUST_PROXY" "loopback"
    upsert_env "${ENV_FILE}" "PANEL_PUBLIC_URL" "https://${PANEL_DOMAIN}"
  fi
  chmod 600 "${ENV_FILE}"
fi

# 5. Install dependencies & build production bundle
echo "[>] Building NextShield SSH production bundle..."
npm install
npm run build

# 6. Configure primary local Ubuntu node tunneling stack
if [ -f "${INSTALL_DIR}/scripts/setup-node.sh" ]; then
  echo "[>] Configuring primary Ubuntu host tunneling stack..."
  bash "${INSTALL_DIR}/scripts/setup-node.sh" \
    --ssh-port "${SSH_PORT}" \
    --dropbear-port "${DROPBEAR_PORT}" \
    --ws-port "${WS_PORT}" \
    --stunnel-port "${STUNNEL_PORT}" \
    --udpgw-port "${UDPGW_PORT}" \
    --panel-port "${PANEL_PORT}"
fi

# 7. Create systemd service for NextShield SSH
cat <<EOF > /etc/systemd/system/nexus-panel.service
[Unit]
Description=NextShield SSH VPN Control Plane
After=network-online.target ssh.service
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${INSTALL_DIR}
EnvironmentFile=${ENV_FILE}
ExecStart=${NODE_BIN} ${INSTALL_DIR}/dist/server.cjs
Restart=always
RestartSec=3
User=root
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable nexus-panel
systemctl restart nexus-panel

# 8. Optional Automatic HTTPS via Caddy
if [ -n "${PANEL_DOMAIN}" ]; then
  echo "[>] Configuring automatic HTTPS via Caddy for ${PANEL_DOMAIN}..."
  if ! command -v caddy >/dev/null 2>&1; then
    apt-get install -y debian-keyring debian-archive-keyring apt-transport-https
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg --yes
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
    apt-get update -y && apt-get install -y caddy
  fi

  cat <<EOF > /etc/caddy/Caddyfile
# Managed by NextShield SSH installer
${PANEL_DOMAIN} {
    header {
        Strict-Transport-Security "max-age=31536000; includeSubDomains"
        X-Content-Type-Options "nosniff"
        Referrer-Policy "strict-origin-when-cross-origin"
        X-Frame-Options "SAMEORIGIN"
    }
    reverse_proxy 127.0.0.1:${PANEL_PORT}
}
EOF
  systemctl enable caddy
  systemctl restart caddy
  ufw allow 80/tcp || true
  ufw allow 443/tcp || true
else
  ufw allow "${PANEL_PORT}/tcp" || true
fi

# 9. Install 'nextshield' CLI (+ backward-compatible 'nexus' symlink)
install_cli

SERVER_IP="$(curl -4 -fsS --max-time 5 https://ifconfig.me 2>/dev/null || hostname -I | awk '{print $1}')"
echo "======================================================================"
echo "[OK] NextShield SSH installation complete!"
if [ -n "${PANEL_DOMAIN}" ]; then
  echo "     Panel URL : https://${PANEL_DOMAIN}"
else
  echo "     Panel URL : http://${SERVER_IP}:${PANEL_PORT}"
fi
echo "     Panel CLI : run 'nextshield' (or 'nextshield status|start|stop|restart|update|doctor|backup')"
echo "     Node CLI  : run 'nextshield-node' (or 'nextshield-node status|restart|sessions|doctor')"
echo "     Next Step : Open the URL to complete First-Run Admin Setup"
echo "======================================================================"
