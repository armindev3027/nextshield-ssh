#!/usr/bin/env bash
# ==============================================================================
# NextShield SSH — Smart Ubuntu Installer & Full CLI Control Tool (`nextshield`)
# Supports Ubuntu 20.04 / 22.04 / 24.04 / 26.04 LTS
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

normalize_and_validate_domain() {
  local raw="${1:-}"
  raw="${raw#http://}"
  raw="${raw#https://}"
  raw="${raw%%/*}"
  raw="${raw%.}"
  raw="$(printf '%s' "${raw}" | tr '[:upper:]' '[:lower:]')"
  if [ -z "${raw}" ]; then
    echo ""
    return 0
  fi
  if ! [[ "${raw}" =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$ ]]; then
    echo "Error: Invalid domain name '${1}'. Provide a valid FQDN (e.g. panel.example.com)." >&2
    exit 1
  fi
  echo "${raw}"
}

INSTALL_DIR="$(resolve_install_dir)"
REPO_URL="${NEXTSHIELD_REPO_URL:-${NEXUS_REPO_URL:-https://github.com/armindev3027/nextshield-ssh.git}}"
PANEL_PORT="${NEXTSHIELD_PORT:-${NEXUS_PORT:-3000}}"
PANEL_DOMAIN="$(normalize_and_validate_domain "${NEXTSHIELD_DOMAIN:-${NEXUS_DOMAIN:-}}")"

REQ_SSH_PORT="${NEXTSHIELD_SSH_PORT:-${NEXUS_SSH_PORT:-}}"
REQ_DROPBEAR_PORT="${NEXTSHIELD_DROPBEAR_PORT:-${NEXUS_DROPBEAR_PORT:-}}"
REQ_WS_PORT="${NEXTSHIELD_WS_PORT:-${NEXUS_WS_PORT:-}}"
REQ_STUNNEL_PORT="${NEXTSHIELD_STUNNEL_PORT:-${NEXUS_STUNNEL_PORT:-}}"
REQ_UDPGW_PORT="${NEXTSHIELD_UDPGW_PORT:-${NEXUS_UDPGW_PORT:-}}"

install_cli() {
  local tmp_cli
  tmp_cli="$(mktemp /usr/local/bin/.nextshield.tmp.XXXXXX)"
  cat <<'CLIEOF' > "${tmp_cli}"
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
CADDY_SNIPPET="/etc/caddy/conf.d/nextshield.caddy"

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

unit_exists() {
  local load_state
  load_state="$(systemctl show -p LoadState --value "$1" 2>/dev/null || true)"
  [ -n "${load_state}" ] && [ "${load_state}" != "not-found" ]
}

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
  load_env
  local load_avg mem_info disk_info bbr_state db_size
  load_avg="$(cut -d' ' -f1-3 /proc/loadavg 2>/dev/null || echo 'n/a')"
  mem_info="$(free -h 2>/dev/null | awk '/Mem:/ {print $3 " / " $2}')"
  disk_info="$(df -h / 2>/dev/null | awk 'NR==2 {print $3 " / " $2 " (" $5 ")"}')"
  bbr_state="$(sysctl -n net.ipv4.tcp_congestion_control 2>/dev/null || echo 'unknown')"
  db_size="$(du -h "${DB_FILE}" 2>/dev/null | awk '{print $1}' || echo '0B')"

  echo -e "${BOLD}=== NextShield SSH System Status ===${NC}"
  printf "  %-16s : %b (Port %s)\n" "nexus-panel" "$(svc_badge nexus-panel)" "${PANEL_PORT}"
  if unit_exists caddy.service; then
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
      if systemctl is-enabled --quiet "${svc}" 2>/dev/null; then
        systemctl start "${svc}" 2>/dev/null || true
      fi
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
      if systemctl is-enabled --quiet "${svc}" 2>/dev/null; then
        systemctl restart "${svc}" 2>/dev/null || true
      fi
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
    sqlite3 "${DB_FILE}" "PRAGMA busy_timeout=5000; .backup '${out}'" >/dev/null 2>&1 || sqlite3 "${DB_FILE}" ".backup '${out}'" >/dev/null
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
  cd "${INSTALL_DIR}"
  if [ -n "$(git status --porcelain --untracked-files=no 2>/dev/null || true)" ]; then
    echo -e "${RED}[ERR]${NC} Tracked files in ${INSTALL_DIR} have local modifications:"
    git status --short --untracked-files=no
    echo "Commit, stash, or revert them (e.g. 'git checkout -- .') before running 'nextshield update'."
    return 1
  fi
  echo -e "${CYAN}[>] Creating automatic pre-update database backup...${NC}"
  cmd_backup || true
  echo -e "${CYAN}[>] Pulling latest changes from Git...${NC}"
  git pull --ff-only
  echo -e "${CYAN}[>] Installing dependencies & building...${NC}"
  if [ -f "${INSTALL_DIR}/package-lock.json" ]; then
    npm ci --no-audit --no-fund
  else
    npm install --no-audit --no-fund
  fi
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

  if [ -f "${DB_FILE}" ]; then
    local integrity
    integrity="$(sqlite3 "${DB_FILE}" "PRAGMA busy_timeout=5000; PRAGMA integrity_check;" 2>/dev/null | tail -n 1 || echo 'failed')"
    if [ "${integrity}" = "ok" ]; then
      echo -e "  [${GREEN}OK${NC}] SQLite database integrity verified"
    else
      echo -e "  [${RED}ERR${NC}] SQLite integrity issue: ${integrity}"
      issues=$((issues + 1))
    fi
  fi

  for svc in nexus-panel nexus-firewall dropbear badvpn nexus-ws stunnel4 fail2ban nexus-agent; do
    if unit_exists "${svc}.service"; then
      if ! systemctl is-enabled --quiet "${svc}" 2>/dev/null; then
        echo -e "  [${YELLOW}SKIP${NC}] Service ${svc} is disabled"
        continue
      fi
      if systemctl is-active --quiet "${svc}"; then
        echo -e "  [${GREEN}OK${NC}] Service ${svc} is running"
      else
        echo -e "  [${YELLOW}FIX${NC}] Service ${svc} was stopped — restarting..."
        systemctl restart "${svc}" 2>/dev/null || true
        issues=$((issues + 1))
      fi
    fi
  done

  if [ -x /usr/local/bin/nexus-firewall-restore.sh ]; then
    /usr/local/bin/nexus-firewall-restore.sh
    echo -e "  [${GREEN}OK${NC}] IPv4/IPv6 firewall isolation, rate-limit & quota chains verified"
  fi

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
    if [ -f "${CADDY_SNIPPET}" ]; then
      local snippet_bak="${CADDY_SNIPPET}.bak.$$"
      cp -a "${CADDY_SNIPPET}" "${snippet_bak}"
      sed -i "s|reverse_proxy 127.0.0.1:[0-9]*|reverse_proxy 127.0.0.1:${new_port}|g" "${CADDY_SNIPPET}"
      if command -v caddy >/dev/null 2>&1 && caddy validate --config /etc/caddy/Caddyfile >/dev/null 2>&1; then
        rm -f "${snippet_bak}"
        systemctl reload caddy 2>/dev/null || systemctl restart caddy 2>/dev/null || true
      else
        mv "${snippet_bak}" "${CADDY_SNIPPET}"
        echo -e "${RED}[ERR]${NC} Caddy validation failed after port update; rolled back ${CADDY_SNIPPET}."
        return 1
      fi
    elif [ -f /etc/caddy/Caddyfile ] && grep -q '^# Managed by NextShield SSH installer' /etc/caddy/Caddyfile; then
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
  load_env
  if [ ! -f "${DB_FILE}" ]; then
    echo -e "${RED}[ERR]${NC} Database file not found at ${DB_FILE}."
    return 1
  fi
  sqlite3 "${DB_FILE}" "PRAGMA busy_timeout=5000; DELETE FROM admins; DELETE FROM auth_sessions;"
  if [ -n "${ADMIN_PASSWORD:-}" ]; then
    echo -e "${YELLOW}[WARN]${NC} ADMIN_PASSWORD is set in ${ENV_FILE}, which overrides First-Run Web Setup!"
    if [ -t 0 ]; then
      read -rp "Remove ADMIN_USERNAME/ADMIN_PASSWORD from ${ENV_FILE} and restart panel to enable First-Run Setup? [y/N]: " rm_env_admin
      if [[ "${rm_env_admin}" =~ ^[Yy]$ ]]; then
        sed -i '/^ADMIN_USERNAME=/d; /^ADMIN_PASSWORD=/d' "${ENV_FILE}"
        chmod 600 "${ENV_FILE}"
        systemctl restart nexus-panel 2>/dev/null || true
        echo -e "${GREEN}[OK]${NC} Removed env admin override and restarted panel. Open the web panel for First-Run Setup."
        return 0
      fi
    fi
    echo -e "${YELLOW}[NOTE]${NC} To re-enable First-Run Web Setup, remove ADMIN_PASSWORD from ${ENV_FILE} and run: systemctl restart nexus-panel"
    return 0
  fi
  echo -e "${GREEN}[OK]${NC} Admin credentials reset. Open the web panel to create a new administrator."
}

cleanup_firewall_chains() {
  for bin in iptables ip6tables; do
    command -v "${bin}" >/dev/null 2>&1 || continue
    "${bin}" -D OUTPUT -m owner --gid-owner nexus-vpn --suppl-groups -j NEXUS_ISOLATE 2>/dev/null || true
    "${bin}" -D OUTPUT -m owner --gid-owner nexus-vpn -j NEXUS_ISOLATE 2>/dev/null || true
    "${bin}" -D OUTPUT -j NEXUS_QUOTA 2>/dev/null || true
    "${bin}" -D INPUT -j NEXUS_RATELIMIT 2>/dev/null || true
    for ch in NEXUS_ISOLATE NEXUS_QUOTA NEXUS_RATELIMIT; do
      "${bin}" -F "${ch}" 2>/dev/null || true
      "${bin}" -X "${ch}" 2>/dev/null || true
    done
  done
  if command -v netfilter-persistent >/dev/null 2>&1; then
    netfilter-persistent save >/dev/null 2>&1 || true
  elif [ -d /etc/iptables ]; then
    command -v iptables-save >/dev/null 2>&1 && iptables-save > /etc/iptables/rules.v4 2>/dev/null || true
    command -v ip6tables-save >/dev/null 2>&1 && ip6tables-save > /etc/iptables/rules.v6 2>/dev/null || true
  fi
}

cmd_uninstall() {
  load_env
  read -rp "Type YES to completely remove NextShield SSH: " confirm
  if [ "${confirm}" != "YES" ]; then
    echo "Uninstall cancelled."
    return 0
  fi

  local backup_root="/root/nextshield-uninstall-backup-$(date +%Y%m%d-%H%M%S)"
  mkdir -p "${backup_root}"
  chmod 700 "${backup_root}"

  echo -e "${CYAN}[>] Stopping and disabling NextShield SSH services...${NC}"
  systemctl stop nexus-panel nexus-agent nexus-ws badvpn nexus-firewall dropbear stunnel4 2>/dev/null || true
  systemctl disable nexus-panel nexus-agent nexus-ws badvpn nexus-firewall 2>/dev/null || true

  # Remove ONLY NextShield's Caddy snippet (never delete user's /etc/caddy/Caddyfile arbitrarily)
  if [ -f "${CADDY_SNIPPET}" ]; then
    cp -a "${CADDY_SNIPPET}" "${backup_root}/nextshield.caddy" 2>/dev/null || true
    rm -f "${CADDY_SNIPPET}"
    systemctl reload caddy 2>/dev/null || true
    echo -e "${GREEN}[OK]${NC} Removed NextShield Caddy site snippet (${CADDY_SNIPPET})."
  elif [ -f /etc/caddy/Caddyfile ] && grep -q '^# Managed by NextShield SSH installer' /etc/caddy/Caddyfile; then
    cp -a /etc/caddy/Caddyfile "${backup_root}/Caddyfile" 2>/dev/null || true
    rm -f /etc/caddy/Caddyfile
    systemctl reload caddy 2>/dev/null || systemctl stop caddy 2>/dev/null || true
    echo -e "${GREEN}[OK]${NC} Removed legacy installer-managed Caddyfile (backed up to ${backup_root})."
  fi

  # Safeguard against SSH lockout if OpenSSH was moved off port 22
  local configured_ssh_port="22"
  if [ -f /etc/ssh/sshd_config.d/99-nexus.conf ]; then
    configured_ssh_port="$(awk '/^Port[[:space:]]+/ {print $2; exit}' /etc/ssh/sshd_config.d/99-nexus.conf 2>/dev/null || echo 22)"
  fi
  local revert_ssh="yes"
  if [ -n "${configured_ssh_port}" ] && [ "${configured_ssh_port}" != "22" ]; then
    echo -e "${YELLOW}[WARN]${NC} OpenSSH is currently configured on custom port ${configured_ssh_port}."
    echo "       Removing NextShield's SSH drop-in reverts OpenSSH to port 22 and can lock you out if port 22 is blocked."
    revert_ssh="no"
    if [ -t 0 ]; then
      read -rp "Revert OpenSSH back to default port 22? [y/N]: " revert_ans
      if [[ "${revert_ans}" =~ ^[Yy]$ ]]; then
        revert_ssh="yes"
      fi
    fi
  fi

  rm -f /etc/ssh/sshd_config.d/98-nexus-security.conf
  if [ "${revert_ssh}" = "yes" ]; then
    [ -f /etc/ssh/sshd_config.d/99-nexus.conf ] && cp -a /etc/ssh/sshd_config.d/99-nexus.conf "${backup_root}/" 2>/dev/null || true
    rm -f /etc/ssh/sshd_config.d/99-nexus.conf
    rm -f /etc/systemd/system/ssh.socket.d/99-nextshield.conf /etc/systemd/system/ssh.socket.d/zz-nextshield.conf
    if [ -f /etc/systemd/system/ssh.socket.d/override.conf ] && grep -q '^ListenStream=' /etc/systemd/system/ssh.socket.d/override.conf; then
      rm -f /etc/systemd/system/ssh.socket.d/override.conf
    fi
    if [ "${configured_ssh_port}" != "22" ] && command -v ufw >/dev/null 2>&1; then
      ufw allow 22/tcp 2>/dev/null || true
    fi
  else
    echo -e "${YELLOW}[NOTE]${NC} Preserved /etc/ssh/sshd_config.d/99-nexus.conf and ssh.socket drop-in (SSH stays on port ${configured_ssh_port})."
  fi

  # Remove Dropbear / Stunnel4 / Fail2Ban / sysctl panel drop-ins only (never touch user jail.local)
  rm -f /etc/systemd/system/dropbear.service.d/99-nextshield.conf /etc/systemd/system/dropbear.service.d/override.conf
  rm -f /etc/stunnel/stunnel.conf /etc/stunnel/nexus.pem
  rm -f /etc/dropbear/dropbear.conf
  if [ -f /etc/default/dropbear ]; then
    sed -i 's/^NO_START=.*/NO_START=1/' /etc/default/dropbear || true
  fi
  rm -f /etc/fail2ban/jail.d/99-nextshield.conf \
        /etc/fail2ban/filter.d/nexus-ws.conf \
        /etc/fail2ban/filter.d/nexus-stunnel.conf
  systemctl restart fail2ban 2>/dev/null || true
  rm -f /etc/sysctl.d/99-nexus-bbr.conf

  nft delete table inet nextshield_rx 2>/dev/null || true
  # Clean NEXUS_ISOLATE / NEXUS_QUOTA / NEXUS_RATELIMIT chains
  cleanup_firewall_chains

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
  if [ "${revert_ssh}" = "yes" ] && command -v sshd >/dev/null 2>&1 && sshd -t 2>/dev/null; then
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

  echo -e "${GREEN}[OK]${NC} NextShield SSH removed cleanly (config backup: ${backup_root})."
}

show_help() {
  echo "Usage: nextshield [command]"
  echo ""
  echo "Commands:"
  echo "  (no args)        Open interactive terminal control menu"
  echo "  status           Show panel, tunnel services, and host health"
  echo "  start [all]      Start panel (or panel + enabled local tunnel services)"
  echo "  stop [all]       Stop panel (or panel + local tunnel services)"
  echo "  restart [all]    Restart panel (or panel + enabled local tunnel services)"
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
  chmod 755 "${tmp_cli}"
  mv -f "${tmp_cli}" /usr/local/bin/nextshield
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

sync_local_ports_in_sqlite() {
  local db_path="${INSTALL_DIR}/data/database.sqlite"
  if [ ! -f "${db_path}" ]; then
    return 0
  fi
  "${NODE_BIN}" -e '
    const { DatabaseSync } = require("node:sqlite");
    const [dbPath, sshP, dbP, wsP, stP, udpP] = process.argv.slice(1);
    const ports = [sshP, dbP, wsP, stP, udpP].map(Number);
    if (!ports.every(n => Number.isInteger(n) && n >= 1 && n <= 65535)) process.exit(1);
    const db = new DatabaseSync(dbPath);
    db.exec("PRAGMA busy_timeout = 5000");
    db.prepare(
      "UPDATE servers SET ssh_port = ?, dropbear_port = ?, ws_port = ?, stunnel_port = ?, udpgw_port = ? WHERE mode = '\''local'\''"
    ).run(...ports);
    db.close();
  ' "${db_path}" "${SSH_PORT}" "${DROPBEAR_PORT}" "${WS_PORT}" "${STUNNEL_PORT}" "${UDPGW_PORT}"
  echo "[OK] Synced local node ports into SQLite (${db_path})."
}

echo "======================================================================"
echo "  NextShield SSH — Smart Production Installer (Ubuntu 20.04–26.04 LTS)"
echo "======================================================================"

export DEBIAN_FRONTEND=noninteractive
export NEEDRESTART_MODE=l
apt-get update -y </dev/null
apt-get install -y \
  -o Dpkg::Options::="--force-confdef" \
  -o Dpkg::Options::="--force-confold" \
  curl git ca-certificates gnupg ufw openssl sqlite3 iproute2 </dev/null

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
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - </dev/null
  apt-get install -y \
    -o Dpkg::Options::="--force-confdef" \
    -o Dpkg::Options::="--force-confold" \
    nodejs </dev/null
fi

NODE_BIN="$(command -v node)"
if [ -z "${NODE_BIN}" ]; then
  echo "Error: node binary not found in PATH after installation." >&2
  exit 1
fi

# 3. Clone, update, or copy repository BEFORE creating data/backups inside INSTALL_DIR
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
elif [ -z "$(git -C "${INSTALL_DIR}" status --porcelain --untracked-files=no 2>/dev/null || true)" ]; then
  echo "[>] Syncing existing checkout in ${INSTALL_DIR}..."
  if ! git -C "${INSTALL_DIR}" pull --ff-only; then
    echo "[WARN] Could not fast-forward ${INSTALL_DIR}; continuing with existing checkout." >&2
  fi
fi

mkdir -p "${INSTALL_DIR}/data" "${INSTALL_DIR}/backups"
cd "${INSTALL_DIR}"

# 4. Detect public IP and smartly choose conflict-free ports
SERVER_IP="$(curl -4 -fsS --max-time 5 https://ifconfig.me 2>/dev/null || hostname -I | awk '{print $1}')"
ENV_FILE="${INSTALL_DIR}/.env"

if [ -f "${ENV_FILE}" ]; then
  # Respect existing configured ports on re-runs and persist any overrides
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
    upsert_env "${ENV_FILE}" "TRUST_PROXY" "loopback"
    upsert_env "${ENV_FILE}" "PANEL_PUBLIC_URL" "https://${PANEL_DOMAIN}"
  fi
  upsert_env "${ENV_FILE}" "PORT" "${PANEL_PORT}"
  upsert_env "${ENV_FILE}" "NEXUS_SSH_PORT" "${SSH_PORT}"
  upsert_env "${ENV_FILE}" "NEXUS_DROPBEAR_PORT" "${DROPBEAR_PORT}"
  upsert_env "${ENV_FILE}" "NEXUS_WS_PORT" "${WS_PORT}"
  upsert_env "${ENV_FILE}" "NEXUS_STUNNEL_PORT" "${STUNNEL_PORT}"
  upsert_env "${ENV_FILE}" "NEXUS_UDPGW_PORT" "${UDPGW_PORT}"
  upsert_env "${ENV_FILE}" "NEXTSHIELD_ENABLE_HOST_EXEC" "true"
else
  SSH_PORT="${REQ_SSH_PORT:-$(detect_current_ssh_port)}"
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

# 5. Install dependencies deterministically & build production bundle
echo "[>] Building NextShield SSH production bundle..."
if [ -f "${INSTALL_DIR}/package-lock.json" ]; then
  npm ci --no-audit --no-fund
else
  npm install --no-audit --no-fund
fi
npm run build

# 6. Configure primary local Ubuntu node tunneling stack & sync effective ports to .env and SQLite
if [ -f "${INSTALL_DIR}/scripts/setup-node.sh" ]; then
  echo "[>] Configuring primary Ubuntu host tunneling stack..."
  bash "${INSTALL_DIR}/scripts/setup-node.sh" \
    --ssh-port "${SSH_PORT}" \
    --dropbear-port "${DROPBEAR_PORT}" \
    --ws-port "${WS_PORT}" \
    --stunnel-port "${STUNNEL_PORT}" \
    --udpgw-port "${UDPGW_PORT}" \
    --panel-port "${PANEL_PORT}"
  if [ -f /etc/nexus-panel/node-ports.env ]; then
    # shellcheck disable=SC1091
    source /etc/nexus-panel/node-ports.env
    upsert_env "${ENV_FILE}" "NEXUS_SSH_PORT" "${SSH_PORT}"
    upsert_env "${ENV_FILE}" "NEXUS_DROPBEAR_PORT" "${DROPBEAR_PORT}"
    upsert_env "${ENV_FILE}" "NEXUS_WS_PORT" "${WS_PORT}"
    upsert_env "${ENV_FILE}" "NEXUS_STUNNEL_PORT" "${STUNNEL_PORT}"
    upsert_env "${ENV_FILE}" "NEXUS_UDPGW_PORT" "${UDPGW_PORT}"
  fi
fi
sync_local_ports_in_sqlite

# 7. Create systemd service for NextShield SSH
cat <<EOF > /etc/systemd/system/nexus-panel.service
[Unit]
Description=NextShield SSH VPN Control Plane
After=network-online.target ssh.service
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${INSTALL_DIR}
Environment=NODE_ENV=production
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

# 8. Optional Automatic HTTPS via modular Caddy snippet (/etc/caddy/conf.d/nextshield.caddy)
if [ -n "${PANEL_DOMAIN}" ]; then
  echo "[>] Configuring automatic HTTPS via Caddy for ${PANEL_DOMAIN}..."
  if ! command -v caddy >/dev/null 2>&1; then
    apt-get install -y \
      -o Dpkg::Options::="--force-confdef" \
      -o Dpkg::Options::="--force-confold" \
      debian-keyring debian-archive-keyring apt-transport-https </dev/null
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg --yes
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
    apt-get update -y </dev/null && apt-get install -y \
      -o Dpkg::Options::="--force-confdef" \
      -o Dpkg::Options::="--force-confold" \
      caddy </dev/null
  fi

  mkdir -p /etc/caddy/conf.d
  CADDY_BACKUP=""
  if [ -f /etc/caddy/Caddyfile ]; then
    CADDY_BACKUP="/etc/caddy/Caddyfile.nextshield.bak.$(date +%Y%m%d-%H%M%S)"
    cp -a /etc/caddy/Caddyfile "${CADDY_BACKUP}"
    if grep -q '^# Managed by NextShield SSH installer' /etc/caddy/Caddyfile; then
      printf '# NextShield SSH modular Caddy import\nimport /etc/caddy/conf.d/*.caddy\n' > /etc/caddy/Caddyfile
    elif ! grep -qF 'import /etc/caddy/conf.d/*.caddy' /etc/caddy/Caddyfile; then
      printf '\n# NextShield SSH modular site import\nimport /etc/caddy/conf.d/*.caddy\n' >> /etc/caddy/Caddyfile
    fi
  else
    printf '# NextShield SSH modular Caddy import\nimport /etc/caddy/conf.d/*.caddy\n' > /etc/caddy/Caddyfile
  fi

  cat <<EOF > /etc/caddy/conf.d/nextshield.caddy
# Managed by NextShield SSH
${PANEL_DOMAIN} {
    header {
        Strict-Transport-Security "max-age=31536000; includeSubDomains"
        X-Content-Type-Options "nosniff"
        Referrer-Policy "strict-origin-when-cross-origin"
        X-Frame-Options "DENY"
    }
    reverse_proxy 127.0.0.1:${PANEL_PORT}
}
EOF

  if ! caddy validate --config /etc/caddy/Caddyfile; then
    echo "Error: Caddy configuration validation failed; rolling back." >&2
    rm -f /etc/caddy/conf.d/nextshield.caddy
    [ -n "${CADDY_BACKUP}" ] && [ -f "${CADDY_BACKUP}" ] && mv "${CADDY_BACKUP}" /etc/caddy/Caddyfile
    exit 1
  fi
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
