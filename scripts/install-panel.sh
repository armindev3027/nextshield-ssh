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
OPS_SCRIPT="${INSTALL_DIR}/scripts/nextshield-ops.sh"
RELEASE_FILE="${INSTALL_DIR}/release.json"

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

ops_require() {
  if [ ! -f "${OPS_SCRIPT}" ]; then
    echo -e "${RED}[ERR]${NC} Missing operational helper ${OPS_SCRIPT}." >&2
    echo "      Reinstall or refresh this release with scripts/install-panel.sh." >&2
    return 1
  fi
}

release_summary() {
  if [ ! -f "${RELEASE_FILE}" ]; then
    printf 'unversioned'
    return 0
  fi
  node --no-warnings - "${RELEASE_FILE}" "${INSTALL_DIR}/.nextshield-install.json" <<'NODE' 2>/dev/null || printf 'unknown'
const fs = require('fs');
try {
  const rel = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  let mode = '';
  try {
    const meta = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
    if (meta.installMode) mode = `, ${meta.installMode}`;
  } catch {}
  process.stdout.write(`${rel.version || '?'} (${String(rel.commit || '?').slice(0, 12)}${mode})`);
} catch {
  process.stdout.write('unknown');
}
NODE
}

cmd_status() {
  load_env
  local load_avg mem_info disk_info bbr_state db_size
  load_avg="$(cut -d' ' -f1-3 /proc/loadavg 2>/dev/null || echo 'n/a')"
  mem_info="$(free -h 2>/dev/null | awk '/Mem:/ {print $3 " / " $2}' || echo 'n/a')"
  disk_info="$(df -h / 2>/dev/null | awk 'NR==2 {print $3 " / " $2 " (" $5 ")"}' || echo 'n/a')"
  bbr_state="$(sysctl -n net.ipv4.tcp_congestion_control 2>/dev/null || echo 'unknown')"
  if [ -f "${OPS_SCRIPT}" ]; then
    db_size="$(bash "${OPS_SCRIPT}" db-size "${DB_FILE}" 2>/dev/null || echo 'n/a')"
  else
    db_size="$(du -sh "${DB_FILE}" 2>/dev/null | awk '{print $1}' || echo '0B')"
  fi

  echo -e "${BOLD}=== NextShield SSH System Status ===${NC}"
  echo "  Release          : $(release_summary)"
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
  if curl -fsS --max-time 10 "http://127.0.0.1:${PANEL_PORT}/api/auth/status" 2>/dev/null | grep -q '"needsBootstrap"'; then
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
  ops_require || return 1
  local out
  if out="$(bash "${OPS_SCRIPT}" backup-sqlite "${DB_FILE}" "${BACKUP_DIR}" "${NEXTSHIELD_BACKUP_RETENTION:-14}")"; then
    echo -e "${GREEN}[OK]${NC} Verified SQLite snapshot created: ${out}"
    echo "     Contents: hot SQLite snapshot of the panel database only (no .env/vault secret; keep file private)."
  else
    echo -e "${RED}[ERR]${NC} Backup failed; no valid backup was reported." >&2
    return 1
  fi
}

reapply_node_stack() {
  if [ ! -f "${INSTALL_DIR}/scripts/setup-node.sh" ]; then
    echo -e "${YELLOW}[WARN]${NC} ${INSTALL_DIR}/scripts/setup-node.sh not found; skipping node stack re-apply."
    return 0
  fi
  load_env
  echo -e "${CYAN}[>] Re-applying local node tunnel/firewall stack (preserving the local Dropbear setting)...${NC}"
  bash "${INSTALL_DIR}/scripts/setup-node.sh" \
    --ssh-port "${NEXUS_SSH_PORT:-22}" \
    --dropbear-port "${NEXUS_DROPBEAR_PORT:-443}" \
    --ws-port "${NEXUS_WS_PORT:-80}" \
    --stunnel-port "${NEXUS_STUNNEL_PORT:-444}" \
    --udpgw-port "${NEXUS_UDPGW_PORT:-7300}" \
    --panel-port "${PANEL_PORT:-3000}"
}

cmd_update() {
  load_env
  local reapply_node=0
  case "${1:-}" in
    --reapply-node) reapply_node=1 ;;
    "") ;;
    *) echo -e "${RED}[ERR]${NC} Unknown update option: $1 (supported: --reapply-node)" >&2; return 1 ;;
  esac
  ops_require || return 1

  echo -e "${CYAN}[>] Running update (mandatory verified backup, staged release, health check, auto-rollback on failure)...${NC}"
  if ! bash "${OPS_SCRIPT}" update-panel --install-dir "${INSTALL_DIR}" --port "${PANEL_PORT}"; then
    echo -e "${RED}[ERR]${NC} Update failed; existing version was preserved or automatically rolled back." >&2
    return 1
  fi

  if [ -f "${INSTALL_DIR}/scripts/install-panel.sh" ]; then
    echo -e "${CYAN}[>] Refreshing NextShield CLI...${NC}"
    NEXTSHIELD_INSTALL_DIR="${INSTALL_DIR}" bash "${INSTALL_DIR}/scripts/install-panel.sh" --refresh-cli \
      || echo -e "${YELLOW}[WARN]${NC} CLI refresh failed; run scripts/install-panel.sh --refresh-cli manually." >&2
  fi

  local setup_cmd
  setup_cmd="bash ${INSTALL_DIR}/scripts/setup-node.sh --ssh-port ${NEXUS_SSH_PORT:-22} --dropbear-port ${NEXUS_DROPBEAR_PORT:-443} --ws-port ${NEXUS_WS_PORT:-80} --stunnel-port ${NEXUS_STUNNEL_PORT:-444} --udpgw-port ${NEXUS_UDPGW_PORT:-7300} --panel-port ${PANEL_PORT}"
  if [ "${reapply_node}" -eq 1 ]; then
    reapply_node_stack || echo -e "${YELLOW}[WARN]${NC} Node stack re-apply failed; inspect setup-node.sh output." >&2
  elif [ -f "${INSTALL_DIR}/scripts/setup-node.sh" ]; then
    if [ -t 0 ] && [ -t 1 ]; then
      read -rp "Re-apply local node tunnel/firewall stack (setup-node.sh) now? [y/N]: " reapply_ans
      if [[ "${reapply_ans}" =~ ^[Yy]$ ]]; then
        reapply_node_stack || echo -e "${YELLOW}[WARN]${NC} Node stack re-apply failed; inspect setup-node.sh output." >&2
      else
        echo -e "${YELLOW}[NOTE]${NC} Node tunnel/firewall scripts were NOT re-applied."
        echo "       Run when convenient: ${setup_cmd}"
        echo "       Or on a future update: nextshield update --reapply-node"
      fi
    else
      echo -e "${YELLOW}[NOTE]${NC} Non-interactive update: local node tunnel/firewall scripts were NOT re-applied."
      echo "       If this release changed node/protocol/firewall behavior, run:"
      echo "         nextshield update --reapply-node"
      echo "       Or directly:"
      echo "         ${setup_cmd}"
    fi
  fi
  echo -e "${GREEN}[OK]${NC} Update completed and verified healthy."
}

cmd_rollback() {
  load_env
  ops_require || return 1
  echo -e "${CYAN}[>] Rolling back to the previous staged release...${NC}"
  if ! bash "${OPS_SCRIPT}" rollback-panel --install-dir "${INSTALL_DIR}" --port "${PANEL_PORT}"; then
    echo -e "${RED}[ERR]${NC} Rollback failed; inspect output above." >&2
    return 1
  fi
  if [ -f "${INSTALL_DIR}/scripts/install-panel.sh" ]; then
    NEXTSHIELD_INSTALL_DIR="${INSTALL_DIR}" bash "${INSTALL_DIR}/scripts/install-panel.sh" --refresh-cli \
      || echo -e "${YELLOW}[WARN]${NC} CLI refresh failed after rollback." >&2
  fi
  echo -e "${GREEN}[OK]${NC} Rollback completed and panel is healthy."
}

cmd_doctor() {
  load_env
  local issues=0
  echo -e "${BOLD}=== NextShield SSH Smart Doctor & Self-Heal ===${NC}"

  if [ -f "${OPS_SCRIPT}" ] && bash "${OPS_SCRIPT}" validate-node >/dev/null 2>&1; then
    echo -e "  [${GREEN}OK${NC}] Node.js version and built-in node:sqlite verified"
  else
    echo -e "  [${RED}ERR${NC}] Node.js >= 22.5.0 with working node:sqlite is required"
    issues=$((issues + 1))
  fi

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

  if curl -fsS --max-time 10 "http://127.0.0.1:${PANEL_PORT}/api/auth/status" 2>/dev/null | grep -q '"needsBootstrap"'; then
    echo -e "  [${GREEN}OK${NC}] Panel API responding on 127.0.0.1:${PANEL_PORT}"
  else
    echo -e "  [${RED}ERR${NC}] Panel API not responding on 127.0.0.1:${PANEL_PORT} (bounded 10s probe)"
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

list_vpn_os_users() {
  if [ -d /etc/nexus-panel/limits ]; then
    find /etc/nexus-panel/limits -maxdepth 1 -type f -name '*.json' -printf '%f\n' 2>/dev/null | sed 's/\.json$//' | sort | tr '\n' ' '
  fi
}

create_uninstall_backup() {
  ops_require || return 1
  local bundle
  echo -e "${CYAN}[>] Creating verified pre-uninstall backup bundle...${NC}"
  if ! bundle="$(bash "${OPS_SCRIPT}" create-uninstall-bundle --install-dir "${INSTALL_DIR}" --out-parent /root)"; then
    echo -e "${RED}[ERR]${NC} Verified backup failed; uninstall aborted before removing anything." >&2
    return 1
  fi
  UNINSTALL_BACKUP_BUNDLE="${bundle}"
  echo -e "${GREEN}[OK]${NC} Verified backup bundle: ${bundle}"
  echo "     Contains verified SQLite snapshot, .env, vault/data files, /etc/nexus-panel and NextShield config copies (mode 700)."
  return 0
}

reversible_cleanup() {
  local revert_ssh_flag="${1:-0}" assume_yes="${2:-0}"
  local backup_root="${UNINSTALL_BACKUP_BUNDLE:-}"

  echo -e "${CYAN}[>] Reversible cleanup: stopping/disabling NextShield services...${NC}"
  systemctl stop nexus-panel nexus-agent nexus-ws badvpn nexus-firewall dropbear stunnel4 2>/dev/null || true
  systemctl disable nexus-panel nexus-agent nexus-ws badvpn nexus-firewall 2>/dev/null || true

  # Remove ONLY NextShield's Caddy snippet (never delete user's /etc/caddy/Caddyfile arbitrarily)
  if [ -f "${CADDY_SNIPPET}" ]; then
    rm -f "${CADDY_SNIPPET}"
    systemctl reload caddy 2>/dev/null || true
    echo -e "${GREEN}[OK]${NC} Removed NextShield Caddy site snippet (${CADDY_SNIPPET}); copy retained in backup bundle."
  elif [ -f /etc/caddy/Caddyfile ] && grep -q '^# Managed by NextShield SSH installer' /etc/caddy/Caddyfile; then
    if [ -n "${backup_root}" ] && [ -d "${backup_root}/etc" ]; then
      mkdir -p "${backup_root}/etc/caddy"
      cp -a /etc/caddy/Caddyfile "${backup_root}/etc/caddy/Caddyfile" 2>/dev/null || true
    fi
    rm -f /etc/caddy/Caddyfile
    systemctl reload caddy 2>/dev/null || systemctl stop caddy 2>/dev/null || true
    echo -e "${GREEN}[OK]${NC} Removed legacy installer-managed Caddyfile (backed up in ${backup_root})."
  fi

  # Safeguard against SSH lockout if OpenSSH was moved off port 22
  local configured_ssh_port="22"
  if [ -f /etc/ssh/sshd_config.d/99-nexus.conf ]; then
    configured_ssh_port="$(awk '/^Port[[:space:]]+/ {print $2; exit}' /etc/ssh/sshd_config.d/99-nexus.conf 2>/dev/null || echo 22)"
  fi
  local revert_ssh="no"
  if [ "${configured_ssh_port}" = "22" ]; then
    revert_ssh="yes"
  fi
  if [ "${revert_ssh_flag}" -eq 1 ]; then
    revert_ssh="yes"
  fi
  if [ "${configured_ssh_port}" != "22" ] && [ "${revert_ssh}" = "no" ] && [ "${assume_yes}" -ne 1 ] && [ -t 0 ]; then
    echo -e "${YELLOW}[WARN]${NC} OpenSSH is currently configured on custom port ${configured_ssh_port}."
    echo "       Removing NextShield's SSH drop-in reverts OpenSSH to port 22 and can lock you out if port 22 is blocked."
    read -rp "Revert OpenSSH back to default port 22? [y/N]: " revert_ans
    if [[ "${revert_ans}" =~ ^[Yy]$ ]]; then
      revert_ssh="yes"
    fi
  fi

  rm -f /etc/ssh/sshd_config.d/98-nexus-security.conf
  if [ "${revert_ssh}" = "yes" ]; then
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

  # Remove Dropbear / Stunnel / Fail2Ban / sysctl panel drop-ins only (never touch user jail.local)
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
  cleanup_firewall_chains

  # Remove systemd units & helper scripts (CLI retained until irreversible purge)
  rm -f /etc/systemd/system/nexus-panel.service \
        /etc/systemd/system/nexus-agent.service \
        /etc/systemd/system/nexus-ws.service \
        /etc/systemd/system/badvpn.service \
        /etc/systemd/system/nexus-firewall.service \
        /usr/local/bin/nexus-ws-proxy.py \
        /usr/local/bin/nexus-agent.py \
        /usr/local/bin/nexus-firewall-restore.sh

  systemctl daemon-reload
  if [ "${revert_ssh}" = "yes" ] && command -v sshd >/dev/null 2>&1 && sshd -t 2>/dev/null; then
    systemctl restart ssh.socket 2>/dev/null || true
    systemctl restart ssh 2>/dev/null || systemctl restart sshd 2>/dev/null || true
  fi

  echo -e "${GREEN}[OK]${NC} Reversible cleanup complete."
  echo "Retained resources (not deleted by this step):"
  echo "  - Application directory: ${INSTALL_DIR} (database, .env, data/vault, backups, rollback snapshots)"
  echo "  - /etc/nexus-panel (limits metadata, banner, node-ports.env, quota.nft)"
  echo "  - VPN operating-system users (NOT deleted automatically): $(list_vpn_os_users)"
  echo "  - Unrelated services and configs (OpenSSH, main Caddyfile, other apps)"
  echo "  - Verified backup bundle: ${UNINSTALL_BACKUP_BUNDLE:-unknown}"
  echo "To delete VPN OS users manually (review first):"
  echo "  for u in \$(ls /etc/nexus-panel/limits/*.json 2>/dev/null | xargs -r -n1 basename | sed 's/\\.json$//'); do userdel \"\$u\"; done"
  echo "  rm -rf /etc/nexus-panel"
  return 0
}

irreversible_purge() {
  local backup_root="${UNINSTALL_BACKUP_BUNDLE:-}"
  if [ -z "${backup_root}" ] || [ ! -d "${backup_root}" ] || [ ! -f "${backup_root}/SHA256SUMS" ]; then
    echo -e "${RED}[ERR]${NC} Missing verified backup bundle; irreversible purge aborted." >&2
    return 1
  fi
  echo -e "${CYAN}[>] Irreversible purge: removing application directory and /etc/nexus-panel...${NC}"
  rm -rf "${INSTALL_DIR}"
  rm -rf /etc/nexus-panel
  rm -f /usr/local/bin/nextshield /usr/local/bin/nexus /usr/local/bin/nextshield-node /usr/local/bin/nexus-node
  echo -e "${GREEN}[OK]${NC} Application files removed."
  echo "Retained:"
  echo "  - Verified backup bundle: ${backup_root}"
  echo "  - VPN operating-system users (never deleted automatically)"
  echo "  - Unrelated services, OpenSSH access, and other applications"
  return 0
}

cmd_uninstall() {
  load_env
  local assume_yes=0 purge=0 revert_ssh_flag=0 cleanup_only=0
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --yes|-y) assume_yes=1; shift ;;
      --purge) purge=1; shift ;;
      --revert-ssh) revert_ssh_flag=1; shift ;;
      --cleanup|--keep-data) cleanup_only=1; shift ;;
      *) echo -e "${RED}[ERR]${NC} Unknown uninstall option: $1" >&2; return 2 ;;
    esac
  done

  echo -e "${BOLD}NextShield SSH uninstall plan${NC}"
  echo "  1) Create and verify a backup bundle under /root/nextshield-uninstall-backup-* (required)."
  echo "  2) Reversible cleanup: stop/disable NextShield services and remove only NextShield units/drop-ins."
  echo "  3) Retain: ${INSTALL_DIR} (database/.env/vault/backups), /etc/nexus-panel, VPN OS users, unrelated apps."
  echo "  4) Irreversible purge (only if --purge or explicit second confirmation): delete ${INSTALL_DIR} and /etc/nexus-panel."
  if [ "${assume_yes}" -ne 1 ]; then
    read -rp "Type YES to continue with verified backup + reversible cleanup: " confirm
    if [ "${confirm}" != "YES" ]; then
      echo "Uninstall cancelled."
      return 0
    fi
  fi

  if ! create_uninstall_backup; then
    return 1
  fi
  if ! reversible_cleanup "${revert_ssh_flag}" "${assume_yes}"; then
    return 1
  fi

  if [ "${cleanup_only}" -eq 1 ]; then
    echo "Cleanup-only mode complete; application data and OS users are retained."
    return 0
  fi

  if [ "${purge}" -eq 1 ]; then
    if [ "${assume_yes}" -ne 1 ]; then
      if [ -t 0 ] && [ -t 1 ]; then
        read -rp "Permanently delete ${INSTALL_DIR} and /etc/nexus-panel? Type PURGE to confirm: " purge_ans
        if [ "${purge_ans}" != "PURGE" ]; then
          echo "Irreversible purge cancelled; reversible cleanup remains applied."
          return 0
        fi
      else
        echo -e "${RED}[ERR]${NC} --purge requires --yes in non-interactive mode." >&2
        return 1
      fi
    fi
  elif [ -t 0 ] && [ -t 1 ]; then
    read -rp "Permanently delete ${INSTALL_DIR} and /etc/nexus-panel now? Type PURGE to confirm: " purge_ans
    if [ "${purge_ans}" = "PURGE" ]; then
      purge=1
    fi
  fi

  if [ "${purge}" -eq 1 ]; then
    if ! irreversible_purge; then
      return 1
    fi
    echo -e "${GREEN}[OK]${NC} NextShield SSH uninstalled (irreversible purge of app files)."
  else
    echo -e "${YELLOW}[NOTE]${NC} Reversible cleanup finished; ${INSTALL_DIR} and /etc/nexus-panel were retained."
    echo "       To permanently remove application files later: nextshield uninstall --purge --yes"
    echo "       Backups remain at ${UNINSTALL_BACKUP_BUNDLE}."
  fi
}

cmd_cleanup() {
  cmd_uninstall --cleanup "$@"
}

show_help() {
  echo "Usage: nextshield [command]"
  echo ""
  echo "Commands:"
  echo "  (no args)            Open interactive terminal control menu"
  echo "  status               Show release, panel, tunnel services, DB size (incl. WAL), and host health"
  echo "  start [all]          Start panel (or panel + enabled local tunnel services)"
  echo "  stop [all]           Stop panel (or panel + local tunnel services)"
  echo "  restart [all]        Restart panel (or panel + enabled local tunnel services)"
  echo "  logs [lines]         Stream live panel logs"
  echo "  backup               Create & verify a hot SQLite snapshot (retains latest 14)"
  echo "  update [--reapply-node]"
  echo "                       Verified backup, staged release/artifact, health check, auto-rollback"
  echo "  rollback             Restore the previous staged release with verified backup + health check"
  echo "  doctor               Run smart diagnostics and auto-repair crashed services"
  echo "  port [num]           Change panel port"
  echo "  domain [fqdn]        Configure domain & Auto-HTTPS (Caddy)"
  echo "  reset-admin          Re-enable First-Run admin account setup"
  echo "  cleanup [--yes]      Reversible service/config cleanup; keeps data, /etc/nexus-panel, and OS users"
  echo "  uninstall [--yes] [--purge] [--revert-ssh]"
  echo "                       Verified backup + staged cleanup; --purge deletes app files (never OS users)"
}

interactive_menu() {
  while true; do
    load_env
    echo ""
    echo -e "${BOLD}==================================================${NC}"
    echo -e "  ${CYAN}${BOLD}NextShield SSH — Control Plane CLI${NC}  [$(svc_badge nexus-panel)]"
    echo -e "  Release: $(release_summary)"
    echo -e "${BOLD}==================================================${NC}"
    echo "  1) Status & Service Health      7) Smart Doctor (Self-Heal)"
    echo "  2) Start Panel                  8) Backup Database Snapshot"
    echo "  3) Stop Panel                   9) Update Panel (Safe + Backup)"
    echo "  4) Restart Panel (+ Services)  10) Change Panel Port"
    echo "  5) Live Panel Logs             11) Domain & Auto-HTTPS (Caddy)"
    echo "  6) Node CLI (nextshield-node)  12) Reset Admin Password"
    echo "  0) Exit                        13) Rollback Last Update"
    echo "                                99) Uninstall NextShield SSH"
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
      13) cmd_rollback ;;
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
  backup) cmd_backup ;;
  update) cmd_update "${2:-}" ;;
  rollback) cmd_rollback ;;
  doctor) cmd_doctor ;;
  port) cmd_port "${2:-}" ;;
  domain) cmd_domain "${2:-}" ;;
  reset-admin) cmd_reset_admin ;;
  cleanup) shift || true; cmd_cleanup "$@" ;;
  uninstall) shift || true; cmd_uninstall "$@" ;;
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

version_ge() {
  local IFS=.
  local -a a b
  read -r -a a <<< "${1#v}"
  read -r -a b <<< "${2#v}"
  local i x y
  for i in 0 1 2; do
    x="${a[i]:-0}"; x="${x%%-*}"
    y="${b[i]:-0}"; y="${y%%-*}"
    [[ "${x}" =~ ^[0-9]+$ ]] || x=0
    [[ "${y}" =~ ^[0-9]+$ ]] || y=0
    if [ $((10#${x})) -gt $((10#${y})) ]; then return 0; fi
    if [ $((10#${x})) -lt $((10#${y})) ]; then return 1; fi
  done
  return 0
}

# Download completely before running. The installer itself may be reading from curl.
setup_node_repository() (
  local setup_file
  setup_file="$(mktemp)" || return 1
  trap 'rm -f -- "$setup_file"' EXIT
  curl -fsSL --retry 2 --connect-timeout 15 --max-time 120 -o "$setup_file" https://deb.nodesource.com/setup_22.x || return 1
  test -s "$setup_file" || return 1
  bash "$setup_file" </dev/null
)

node_has_sqlite_install() {
  local nb="$1"
  NODE_NO_WARNINGS=1 "${nb}" -e '
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE t(x INTEGER); INSERT INTO t VALUES (7);");
    const row = db.prepare("SELECT x FROM t").get();
    db.close();
    if (!row || row.x !== 7) process.exit(1);
  ' >/dev/null 2>&1
}

validate_node_install() {
  local nb="${1:-}" ver
  if [ -z "${nb}" ] || [ ! -x "${nb}" ]; then
    echo "[ERR] Node.js binary not found or not executable." >&2
    return 1
  fi
  ver="$("${nb}" -v 2>/dev/null || true)"
  if [ -z "${ver}" ] || ! version_ge "${ver}" "22.5.0"; then
    echo "[ERR] Node.js ${ver:-unknown} is too old. NextShield SSH requires Node.js >= 22.5.0." >&2
    echo "      Install Node.js 22 LTS: curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs" >&2
    return 1
  fi
  if ! node_has_sqlite_install "${nb}"; then
    echo "[ERR] Node.js ${ver} does not have a working built-in node:sqlite module." >&2
    echo "      Upgrade to Node.js 22 LTS from NodeSource or the official Node.js distribution." >&2
    return 1
  fi
  return 0
}

proc_mem_mb() {
  awk '/^MemTotal:/ { printf "%d", int($2/1024) }' /proc/meminfo 2>/dev/null || echo 0
}

cgroup_mem_limit_mb() {
  local raw=""
  if [ -r /sys/fs/cgroup/memory.max ]; then
    raw="$(cat /sys/fs/cgroup/memory.max 2>/dev/null || true)"
  elif [ -r /sys/fs/cgroup/memory/memory.limit_in_bytes ]; then
    raw="$(cat /sys/fs/cgroup/memory/memory.limit_in_bytes 2>/dev/null || true)"
  fi
  if [[ "${raw}" =~ ^[0-9]+$ ]] && [ "${raw}" -gt 0 ] && [ "${raw}" -lt 1125899906842624 ]; then
    echo $(( raw / 1024 / 1024 ))
  fi
}

effective_ram_mb() {
  local proc cg
  proc="$(proc_mem_mb)"
  cg="$(cgroup_mem_limit_mb || true)"
  if [ -n "${cg}" ] && [ "${cg}" -gt 0 ] && { [ "${proc}" -eq 0 ] || [ "${cg}" -lt "${proc}" ]; }; then
    echo "${cg}"
  else
    echo "${proc}"
  fi
}

swap_total_mb() {
  local raw=""
  if [ -r /sys/fs/cgroup/memory.max ]; then
    local memraw
    memraw="$(cat /sys/fs/cgroup/memory.max 2>/dev/null || true)"
    if [[ "${memraw}" =~ ^[0-9]+$ ]] && [ "${memraw}" -gt 0 ] && [ "${memraw}" -lt 1125899906842624 ] && [ -r /sys/fs/cgroup/memory.swap.max ]; then
      raw="$(cat /sys/fs/cgroup/memory.swap.max 2>/dev/null || true)"
      if [[ "${raw}" =~ ^[0-9]+$ ]] && [ "${raw}" -lt 1125899906842624 ]; then
        echo $(( raw / 1024 / 1024 ))
        return 0
      fi
    fi
  elif [ -r /sys/fs/cgroup/memory/memory.memsw.limit_in_bytes ]; then
    local memraw memsw
    memraw="$(cat /sys/fs/cgroup/memory/memory.limit_in_bytes 2>/dev/null || true)"
    memsw="$(cat /sys/fs/cgroup/memory/memory.memsw.limit_in_bytes 2>/dev/null || true)"
    if [[ "${memraw}" =~ ^[0-9]+$ ]] && [[ "${memsw}" =~ ^[0-9]+$ ]] && [ "${memsw}" -lt 1125899906842624 ] && [ "${memsw}" -gt "${memraw}" ]; then
      echo $(( (memsw - memraw) / 1024 / 1024 ))
      return 0
    fi
  fi
  local kb
  kb="$(awk '/^SwapTotal:/ { print $2 }' /proc/meminfo 2>/dev/null || echo 0)"
  [[ "${kb}" =~ ^[0-9]+$ ]] || kb=0
  echo $(( kb / 1024 ))
}

available_disk_mb() {
  local path="$1"
  while [ ! -e "${path}" ] && [ "${path}" != "/" ] && [ "${path}" != "." ]; do
    path="$(dirname "${path}")"
  done
  [ -e "${path}" ] || path="/"
  df -Pk "${path}" 2>/dev/null | awk 'NR==2 { printf "%d", int($4/1024) }'
}

check_disk_space() {
  local path="$1" min_mb="${2:-512}" label="${3:-installation}" avail
  avail="$(available_disk_mb "${path}" || true)"
  if ! [[ "${avail}" =~ ^[0-9]+$ ]]; then
    echo "[ERR] Unable to determine free disk space for ${label} at ${path}." >&2
    return 1
  fi
  if [ "${avail}" -lt "${min_mb}" ]; then
    echo "[ERR] Insufficient free disk space for ${label}: ${avail} MB available, at least ${min_mb} MB required at ${path}." >&2
    return 1
  fi
  return 0
}

installer_preflight_base() {
  local ram disk_path
  ram="$(effective_ram_mb)"
  if [ "${ram}" -lt 256 ]; then
    echo "[ERR] Detected only ${ram} MB RAM. NextShield SSH requires at least 256 MB RAM (prebuilt release) or 512 MB RAM + 1 GB swap (source build)." >&2
    return 1
  fi
  disk_path="$(dirname "${INSTALL_DIR}")"
  check_disk_space "${disk_path}" "${NEXTSHIELD_MIN_DISK_MB:-512}" "NextShield SSH installation" || return 1
  return 0
}

ensure_source_build_env() {
  local ram swap total avail required_before min_disk="${NEXTSHIELD_SOURCE_MIN_DISK_MB:-2048}"
  ram="$(effective_ram_mb)"
  swap="$(swap_total_mb)"
  total=$((ram + swap))
  if [ "${ram}" -lt 256 ]; then
    echo "[ERR] Detected only ${ram} MB RAM; source build is not safe. Use a prebuilt release artifact or a larger VPS." >&2
    return 1
  fi
  if [ "${ram}" -lt 1024 ] && [ "${swap}" -eq 0 ]; then
    if [ -f /swapfile ]; then
      echo "[WARN] /swapfile exists but is not enabled; attempting swapon..." >&2
      swapon /swapfile 2>/dev/null || true
      swap="$(swap_total_mb)"
      total=$((ram + swap))
    else
      required_before=$((min_disk + 1024))
      avail="$(available_disk_mb "${INSTALL_DIR}" || echo 0)"
      if [ "${avail}" -lt "${required_before}" ]; then
        echo "[ERR] Source build needs ${required_before} MB free disk (${min_disk} MB build + 1024 MB swap); only ${avail} MB available." >&2
        echo "      Use the prebuilt release artifact or free disk space." >&2
        return 1
      fi
      echo "[>] Low-RAM VPS detected (${ram} MB). Creating 1 GB swapfile for reliable source build..."
      if ! fallocate -l 1G /swapfile 2>/dev/null; then
        dd if=/dev/zero of=/swapfile bs=1M count=1024 status=none
      fi
      chmod 600 /swapfile
      mkswap /swapfile >/dev/null 2>&1 || true
      if ! swapon /swapfile 2>/dev/null; then
        echo "[WARN] Could not enable /swapfile (restricted container/kernel); removing unusable swapfile." >&2
        rm -f /swapfile
      else
        grep -q '^/swapfile ' /etc/fstab 2>/dev/null || echo '/swapfile none swap sw 0 0' >> /etc/fstab
        swap="$(swap_total_mb)"
        total=$((ram + swap))
      fi
    fi
  fi
  if [ "${total}" -lt 1024 ]; then
    echo "[ERR] Source build needs at least 1024 MB total memory (RAM + swap); detected ${ram} MB RAM + ${swap} MB swap." >&2
    echo "      Use the prebuilt release artifact or configure at least 1 GB swap." >&2
    return 1
  fi
  check_disk_space "${INSTALL_DIR}" "${min_disk}" "source build" || return 1
  if [ "${total}" -lt 2048 ]; then SOURCE_BUILD_HEAP_MB="512"; else SOURCE_BUILD_HEAP_MB="1024"; fi
  export SOURCE_BUILD_HEAP_MB
  return 0
}

normalize_arch_install() {
  case "$(uname -m 2>/dev/null || echo unknown)" in
    x86_64|amd64) echo "x64" ;;
    aarch64|arm64) echo "arm64" ;;
    armv7l|arm) echo "arm" ;;
    *) echo "unknown" ;;
  esac
}

github_slug_from_url() {
  local url="$1" slug
  slug="$(printf '%s' "${url}" | sed -E 's#^https?://github\.com/##; s#\.git$##; s#/$##')"
  case "${slug}" in
    */*) printf '%s\n' "${slug}" ;;
    *) return 1 ;;
  esac
}

download_url_install() {
  local url="$1" dest="$2"
  if [ -f "${url}" ]; then
    cp -f "${url}" "${dest}"
  else
    curl -fsSL --retry 2 --connect-timeout 15 --max-time 600 -o "${dest}" "${url}"
  fi
}

try_prepare_release_stage() {
  # Args: STAGE. Returns 0 success (sets RELEASE_CHECKSUM_VALUE / RELEASE_TAG_VALUE),
  # 1 when auto mode may fall back to source build, 2 on hard/integrity failure.
  local stage="$1"
  local use_release="${NEXTSHIELD_USE_RELEASE:-auto}"
  local arch artifact_url="" sum_url="" tag="" explicit=0 artifact_file="" tmpdir expected actual
  arch="$(normalize_arch_install)"
  tmpdir="$(mktemp -d)"
  chmod 700 "${tmpdir}"
  cleanup_release_tmp() { rm -rf "${tmpdir}"; }

  if [ -n "${NEXTSHIELD_RELEASE_ARTIFACT:-}" ]; then
    explicit=1
    artifact_url="${NEXTSHIELD_RELEASE_ARTIFACT}"
  elif [ -n "${NEXTSHIELD_RELEASE_URL:-}" ]; then
    explicit=1
    artifact_url="${NEXTSHIELD_RELEASE_URL}"
  elif [ -n "${NEXTSHIELD_RELEASE_TAG:-}" ]; then
    explicit=1
    tag="${NEXTSHIELD_RELEASE_TAG}"
  else
    local slug
    slug="$(github_slug_from_url "${REPO_URL}" || true)"
    if [ -z "${slug}" ]; then
      echo "[>] Repository URL is not GitHub; prebuilt release lookup skipped." >&2
      cleanup_release_tmp
      if [ "${use_release}" = "always" ]; then return 2; fi
      return 1
    fi
    local api_json="${tmpdir}/latest.json"
    if ! curl -fsSL --connect-timeout 15 --max-time 30 -o "${api_json}" "https://api.github.com/repos/${slug}/releases/latest" 2>/dev/null; then
      echo "[>] No published GitHub release artifact found for ${slug}; will use source build." >&2
      cleanup_release_tmp
      if [ "${use_release}" = "always" ]; then
        echo "[ERR] NEXTSHIELD_USE_RELEASE=always but latest GitHub release could not be fetched." >&2
        return 2
      fi
      return 1
    fi
    local resolved
    resolved="$("${NODE_BIN}" --no-warnings - "${api_json}" "${arch}" <<'NODE' || true
const fs = require('fs');
const data = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const arch = process.argv[3];
const assets = Array.isArray(data.assets) ? data.assets : [];
const re = new RegExp(`^nextshield-ssh-.+-linux-${arch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.tar\\.gz$`);
const asset = assets.find((a) => re.test(a.name));
const sum = asset && assets.find((a) => a.name === asset.name + '.sha256');
if (!asset || !sum) process.exit(1);
process.stdout.write(`${asset.browser_download_url}\t${sum.browser_download_url}\t${data.tag_name || ''}`);
NODE
)"
    if [ -z "${resolved}" ]; then
      echo "[>] Latest GitHub release has no artifact for linux/${arch}; will use source build." >&2
      cleanup_release_tmp
      if [ "${use_release}" = "always" ]; then
        echo "[ERR] NEXTSHIELD_USE_RELEASE=always but no linux/${arch} release asset was found." >&2
        return 2
      fi
      return 1
    fi
    IFS=$'\t' read -r artifact_url sum_url tag <<< "${resolved}"
  fi

  if [ -n "${artifact_url}" ]; then
    artifact_file="${tmpdir}/release.tar.gz"
    if ! download_url_install "${artifact_url}" "${artifact_file}" 2>"${tmpdir}/download.err"; then
      if [ "${explicit}" -eq 1 ] || [ "${use_release}" = "always" ]; then
        echo "[ERR] Failed to download release artifact from ${artifact_url}: $(cat "${tmpdir}/download.err" 2>/dev/null || true)" >&2
        cleanup_release_tmp
        return 2
      fi
      echo "[>] Release artifact download failed; will use source build." >&2
      cleanup_release_tmp
      return 1
    fi
  else
    local slug
    slug="$(github_slug_from_url "${REPO_URL}" || true)"
    if [ -z "${slug}" ]; then
      echo "[ERR] Cannot construct release URL: repository is not on GitHub." >&2
      cleanup_release_tmp
      return 2
    fi
    local name="nextshield-ssh-${tag}-linux-${arch}.tar.gz"
    artifact_url="https://github.com/${slug}/releases/download/${tag}/${name}"
    sum_url="https://github.com/${slug}/releases/download/${tag}/${name}.sha256"
    artifact_file="${tmpdir}/release.tar.gz"
    if ! download_url_install "${artifact_url}" "${artifact_file}" 2>"${tmpdir}/download.err"; then
      echo "[ERR] Failed to download release artifact ${artifact_url}: $(cat "${tmpdir}/download.err" 2>/dev/null || true)" >&2
      cleanup_release_tmp
      return 2
    fi
  fi

  if [ -n "${NEXTSHIELD_RELEASE_SHA256:-}" ]; then
    expected="${NEXTSHIELD_RELEASE_SHA256}"
  else
    local sum_file="${tmpdir}/release.tar.gz.sha256"
    local source_sum_url="${sum_url}"
    if [ -z "${source_sum_url}" ]; then
      if [ -f "${artifact_url}" ] || [ -f "${artifact_url}.sha256" ]; then
        if [ -f "${artifact_url}.sha256" ]; then cp -f "${artifact_url}.sha256" "${sum_file}"; source_sum_url=""; fi
      else
        source_sum_url="${artifact_url}.sha256"
      fi
    fi
    if [ -n "${source_sum_url}" ]; then
      if ! download_url_install "${source_sum_url}" "${sum_file}" 2>/dev/null; then
        echo "[ERR] Release checksum file could not be downloaded for ${artifact_url}." >&2
        cleanup_release_tmp
        if [ "${explicit}" -eq 1 ] || [ "${use_release}" = "always" ]; then return 2; fi
        return 1
      fi
    fi
    if [ ! -s "${sum_file}" ]; then
      echo "[ERR] Release checksum is missing; refusing unverified artifact." >&2
      cleanup_release_tmp
      if [ "${explicit}" -eq 1 ] || [ "${use_release}" = "always" ]; then return 2; fi
      return 1
    fi
    expected="$(awk '{ print $1 }' "${sum_file}" | head -n 1 | tr -d '\r')"
  fi
  expected="$(printf '%s' "${expected}" | tr -d '[:space:]')"
  if ! [[ "${expected}" =~ ^[0-9a-fA-F]{64}$ ]]; then
    echo "[ERR] Release checksum is not a valid SHA-256 digest: ${expected:-<empty>}" >&2
    cleanup_release_tmp
    return 2
  fi
  actual="$(sha256sum "${artifact_file}" | awk '{ print $1 }')"
  expected="$(printf '%s' "${expected}" | tr 'A-F' 'a-f')"
  if [ "${actual}" != "${expected}" ]; then
    echo "[ERR] Release artifact integrity check FAILED (expected ${expected}, got ${actual})." >&2
    echo "      Refusing to install an artifact that does not match its SHA-256 checksum." >&2
    cleanup_release_tmp
    return 2
  fi

  if ! tar -tzf "${artifact_file}" > "${tmpdir}/entries.txt" 2>/dev/null; then
    echo "[ERR] Release artifact is not a valid tar.gz archive." >&2
    cleanup_release_tmp
    return 2
  fi
  if grep -Eq '(^/|(^|/)\.\.(/|$))' "${tmpdir}/entries.txt"; then
    echo "[ERR] Release artifact contains unsafe absolute or parent-traversal paths." >&2
    cleanup_release_tmp
    return 2
  fi
  if ! tar -tvzf "${artifact_file}" > "${tmpdir}/verbose.txt" 2>/dev/null; then
    echo "[ERR] Release artifact listing failed." >&2
    cleanup_release_tmp
    return 2
  fi
  if grep -Eq '^l.* -> (/|\.\./\.\.)' "${tmpdir}/verbose.txt"; then
    echo "[ERR] Release artifact contains unsafe symlink targets." >&2
    cleanup_release_tmp
    return 2
  fi
  if ! tar --no-same-owner -xzf "${artifact_file}" -C "${stage}"; then
    echo "[ERR] Failed to extract release artifact." >&2
    cleanup_release_tmp
    return 2
  fi
  local -a expect_args=()
  if [ -n "${tag}" ]; then
    expect_args+=(--expect-tag "${tag}")
    local expect_ver="${NEXTSHIELD_RELEASE_VERSION:-${tag#v}}"
    [ -n "${expect_ver}" ] && expect_args+=(--expect-version "${expect_ver}")
  elif [ -n "${NEXTSHIELD_RELEASE_VERSION:-}" ]; then
    expect_args+=(--expect-version "${NEXTSHIELD_RELEASE_VERSION}")
  fi
  expect_args+=(--expect-arch "${arch}")
  if ! bash "${stage}/scripts/nextshield-ops.sh" verify-release --dir "${stage}" --mode artifact "${expect_args[@]}"; then
    echo "[ERR] Release artifact failed validation; not installed." >&2
    cleanup_release_tmp
    return 2
  fi
  RELEASE_CHECKSUM_VALUE="${actual}"
  RELEASE_TAG_VALUE="${tag}"
  cleanup_release_tmp
  return 0
}

is_nextshield_project_dir() {
  local dir="$1"
  [ -f "${dir}/package.json" ] || return 1
  [ -f "${dir}/server.ts" ] || return 1
  [ -f "${dir}/src/backend/app.ts" ] || return 1
  [ -f "${dir}/scripts/install-panel.sh" ] || return 1
  "${NODE_BIN}" --no-warnings - "${dir}/package.json" <<'NODE' >/dev/null 2>&1
const fs = require('fs');
const pkg = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
if (pkg.name !== 'nextshield-ssh') process.exit(1);
NODE
}

copy_local_project_to_stage() {
  local source_dir="$1" stage="$2"
  tar -C "${source_dir}" \
    --exclude='./.git' \
    --exclude='./node_modules' \
    --exclude='./dist' \
    --exclude='./data' \
    --exclude='./backups' \
    --exclude='./.env' \
    --exclude='./.env.*' \
    --exclude='./.vault_secret' \
    --exclude='./*.sqlite' \
    --exclude='./*.sqlite-*' \
    --exclude='./*.db' \
    --exclude='./*.db-*' \
    --exclude='./*.pem' \
    --exclude='./*.key' \
    --exclude='./release.json' \
    --exclude='./release-out' \
    --exclude='./coverage' \
    --exclude='./.nextshield-*' \
    -cf - . | tar -C "${stage}" -xf -
}

prepare_source_stage_install() {
  # Args: STAGE. Builds source in STAGE and sets INSTALLER_SOURCE_COMMIT,
  # INSTALLER_SOURCE_GIT_TARGET, INSTALLER_SOURCE_OLD_GIT_HEAD, INSTALLER_SOURCE_RESET_GIT.
  local stage="$1"
  local source_commit="local"
  INSTALLER_SOURCE_COMMIT=""
  INSTALLER_SOURCE_GIT_TARGET=""
  INSTALLER_SOURCE_OLD_GIT_HEAD=""
  INSTALLER_SOURCE_RESET_GIT=0

  if [ -d "${INSTALL_DIR}/.git" ] && git -C "${INSTALL_DIR}" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    echo "[>] Preparing staged source update from existing git checkout ${INSTALL_DIR}..."
    INSTALLER_SOURCE_OLD_GIT_HEAD="$(git -C "${INSTALL_DIR}" rev-parse HEAD 2>/dev/null || true)"
    git -C "${INSTALL_DIR}" fetch --tags --prune origin >&2 || { echo "[ERR] git fetch failed." >&2; return 1; }
    local target="" ref="" branch=""
    if [ -n "${NEXTSHIELD_UPDATE_REF:-}" ]; then
      target="$(git -C "${INSTALL_DIR}" rev-parse "${NEXTSHIELD_UPDATE_REF}^{commit}" 2>/dev/null || true)"
    else
      ref="$(git -C "${INSTALL_DIR}" rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null || true)"
      if [ -z "${ref}" ]; then
        branch="$(git -C "${INSTALL_DIR}" symbolic-ref --short HEAD 2>/dev/null || true)"
        for candidate in "origin/${branch}" origin/main origin/master; do
          if git -C "${INSTALL_DIR}" rev-parse --verify "${candidate}^{commit}" >/dev/null 2>&1; then ref="${candidate}"; break; fi
        done
      fi
      [ -n "${ref}" ] || { echo "[ERR] Could not determine upstream branch for source update." >&2; return 1; }
      target="$(git -C "${INSTALL_DIR}" rev-parse "${ref}^{commit}" 2>/dev/null || true)"
    fi
    [ -n "${target}" ] || { echo "[ERR] Could not resolve target source commit." >&2; return 1; }
    if ! git -C "${INSTALL_DIR}" show "${target}:package.json" 2>/dev/null | "${NODE_BIN}" --no-warnings -e '
      const fs = require("fs");
      const pkg = JSON.parse(fs.readFileSync(0, "utf8"));
      if (pkg.name !== "nextshield-ssh") process.exit(1);
    '; then
      echo "[ERR] Target commit ${target} is not the nextshield-ssh project; refusing." >&2
      return 1
    fi
    for req in server.ts scripts/setup-node.sh scripts/install-panel.sh src/backend/app.ts; do
      git -C "${INSTALL_DIR}" cat-file -e "${target}:${req}" 2>/dev/null || { echo "[ERR] Target commit missing ${req}." >&2; return 1; }
    done
    git -C "${INSTALL_DIR}" archive "${target}" | tar -x -C "${stage}" || { echo "[ERR] Failed to extract source commit ${target}." >&2; return 1; }
    source_commit="${target}"
    INSTALLER_SOURCE_GIT_TARGET="${target}"
    INSTALLER_SOURCE_RESET_GIT=1
  elif [ "$(pwd)" != "${INSTALL_DIR}" ] && [ -f "${PWD}/package.json" ] && [ -z "${NEXTSHIELD_REPO_URL:-${NEXUS_REPO_URL:-}}" ]; then
    if is_nextshield_project_dir "${PWD}"; then
      echo "[>] Copying validated local NextShield project into staging..."
      copy_local_project_to_stage "${PWD}" "${stage}" || return 1
      source_commit="$(git -C "${PWD}" rev-parse HEAD 2>/dev/null || echo local)"
    else
      echo "[WARN] Ignoring unrelated local project at ${PWD} (package.json is not nextshield-ssh); cloning ${REPO_URL} instead." >&2
      if ! git clone --depth 1 "${REPO_URL}" "${stage}" >&2; then
        echo "[ERR] Failed to clone ${REPO_URL}." >&2
        return 1
      fi
      if ! is_nextshield_project_dir "${stage}"; then
        echo "[ERR] Cloned repository ${REPO_URL} is not the nextshield-ssh project." >&2
        return 1
      fi
      source_commit="$(git -C "${stage}" rev-parse HEAD 2>/dev/null || echo local)"
    fi
  else
    echo "[>] Cloning repository from ${REPO_URL} into staging..."
    if ! git clone --depth 1 "${REPO_URL}" "${stage}" >&2; then
      echo "[ERR] Failed to clone ${REPO_URL}." >&2
      return 1
    fi
    if ! is_nextshield_project_dir "${stage}"; then
      echo "[ERR] Cloned repository ${REPO_URL} is not the nextshield-ssh project (package.json name check failed)." >&2
      return 1
    fi
    source_commit="$(git -C "${stage}" rev-parse HEAD 2>/dev/null || echo local)"
  fi

  echo "[>] Building staged source release (heap limit ${SOURCE_BUILD_HEAP_MB:-512} MB)..."
  (
    cd "${stage}" || exit 1
    export NODE_OPTIONS="--max-old-space-size=${SOURCE_BUILD_HEAP_MB:-512}"
    if [ -f package-lock.json ]; then
      npm ci --no-audit --no-fund || exit 1
    else
      npm install --no-audit --no-fund || exit 1
    fi
    npm run build
  ) || { echo "[ERR] Source build failed; existing installation was not modified." >&2; return 1; }
  # ssh2's npm package ships test fixtures with sample private keys; never install/deploy them.
  rm -rf "${stage}/node_modules/ssh2/test"
  NODE_NO_WARNINGS=1 "${NODE_BIN}" --no-warnings "${stage}/scripts/release-tools.mjs" metadata \
    --out "${stage}/release.json" --commit "${source_commit}" --platform linux --arch "$(normalize_arch_install)" >/dev/null || return 1
  bash "${stage}/scripts/nextshield-ops.sh" verify-release --dir "${stage}" --mode source \
    || { echo "[ERR] Built source release failed validation." >&2; return 1; }
  INSTALLER_SOURCE_COMMIT="${source_commit}"
  return 0
}

if [ "${1:-}" = "--check" ]; then
  echo "NextShield SSH installer preflight check"
  installer_preflight_base || exit 1
  echo "[OK] Effective RAM: $(effective_ram_mb) MB, swap: $(swap_total_mb) MB, free disk: $(available_disk_mb "$(dirname "${INSTALL_DIR}")") MB"
  echo "[INFO] Minimums: prebuilt artifact >= 256 MB RAM and >= 512 MB free disk; source build >= 1024 MB RAM+swap and >= 2048 MB free disk."
  if command -v node >/dev/null 2>&1; then
    if validate_node_install "$(command -v node)"; then
      echo "[OK] Node.js $(node -v) with built-in node:sqlite verified."
    else
      echo "[ERR] Installed Node.js is not compatible; installer would attempt to install Node.js 22 LTS." >&2
      exit 1
    fi
  else
    echo "[WARN] Node.js is not installed yet; installer would install Node.js 22 LTS."
  fi
  echo "[OK] Preflight passed."
  exit 0
fi

echo "======================================================================"
echo "  NextShield SSH — Smart Production Installer (Ubuntu 20.04–26.04 LTS)"
echo "======================================================================"

INSTALL_STAGE=""
cleanup_install_stage() {
  if [ -n "${INSTALL_STAGE}" ] && [ -d "${INSTALL_STAGE}" ]; then
    rm -rf "${INSTALL_STAGE}"
  fi
}
trap cleanup_install_stage EXIT

# 1. Preflight memory & disk checks before touching the system
installer_preflight_base
echo "[OK] Preflight: effective RAM $(effective_ram_mb) MB, swap $(swap_total_mb) MB, free disk $(available_disk_mb "$(dirname "${INSTALL_DIR}")") MB."

export DEBIAN_FRONTEND=noninteractive
export NEEDRESTART_MODE=l
apt-get update -y </dev/null
apt-get install -y \
  -o Dpkg::Options::="--force-confdef" \
  -o Dpkg::Options::="--force-confold" \
  curl git ca-certificates gnupg ufw openssl sqlite3 iproute2 </dev/null

# 2. Install/validate Node.js >= 22.5.0 with working built-in node:sqlite
NEED_NODE_INSTALL=0
if ! command -v node >/dev/null 2>&1; then
  NEED_NODE_INSTALL=1
else
  CURRENT_NODE_VERSION="$(node -v 2>/dev/null || echo v0.0.0)"
  if ! version_ge "${CURRENT_NODE_VERSION}" "22.5.0"; then
    NEED_NODE_INSTALL=1
  elif ! node_has_sqlite_install "$(command -v node)"; then
    NEED_NODE_INSTALL=1
  fi
fi
if [ "${NEED_NODE_INSTALL}" -eq 1 ]; then
  echo "[>] Installing Node.js 22 LTS..."
  setup_node_repository
  apt-get install -y \
    -o Dpkg::Options::="--force-confdef" \
    -o Dpkg::Options::="--force-confold" \
    nodejs </dev/null
fi

NODE_BIN="$(command -v node || true)"
if [ -z "${NODE_BIN}" ]; then
  echo "[ERR] Node.js binary not found in PATH after installation." >&2
  exit 1
fi
validate_node_install "${NODE_BIN}"
echo "[OK] Node.js $( "${NODE_BIN}" -v ) with built-in node:sqlite verified."

# 3. Install application release:
#    - Prefer verified prebuilt release artifact from GitHub Releases (no Vite build on the VPS).
#    - Fall back to a staged source build with memory/disk preflight and explicit heap limit.
mkdir -p "${INSTALL_DIR}"
INSTALL_STAGE="$(mktemp -d "${INSTALL_DIR}/.nextshield-stage.XXXXXX")"
chmod 700 "${INSTALL_STAGE}"
RELEASE_MODE=""
RELEASE_CHECKSUM_VALUE=""
RELEASE_TAG_VALUE=""

if [ "${NEXTSHIELD_USE_RELEASE:-auto}" != "never" ]; then
  set +e
  try_prepare_release_stage "${INSTALL_STAGE}"
  RELEASE_RC=$?
  set -e
  if [ "${RELEASE_RC}" -eq 0 ]; then
    RELEASE_MODE="artifact"
  elif [ "${RELEASE_RC}" -eq 2 ]; then
    echo "[ERR] Prebuilt release artifact installation failed; refusing to continue with an unverified artifact." >&2
    exit 1
  else
    echo "[>] Prebuilt release artifact unavailable; falling back to safe source build."
    rm -rf "${INSTALL_STAGE}"
    INSTALL_STAGE="$(mktemp -d "${INSTALL_DIR}/.nextshield-stage.XXXXXX")"
    chmod 700 "${INSTALL_STAGE}"
  fi
else
  rm -rf "${INSTALL_STAGE}"
  INSTALL_STAGE="$(mktemp -d "${INSTALL_DIR}/.nextshield-stage.XXXXXX")"
  chmod 700 "${INSTALL_STAGE}"
fi

if [ "${RELEASE_MODE}" = "artifact" ]; then
  STAGE_VERSION="$("${NODE_BIN}" --no-warnings -e 'const fs=require("fs");const m=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));process.stdout.write(String(m.version||""))' "${INSTALL_STAGE}/release.json")"
  STAGE_COMMIT="$("${NODE_BIN}" --no-warnings -e 'const fs=require("fs");const m=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));process.stdout.write(String(m.commit||""))' "${INSTALL_STAGE}/release.json")"
  SKIP_APP_INSTALL=0
  if [ -f "${INSTALL_DIR}/release.json" ] && [ -f "${INSTALL_DIR}/.nextshield-install.json" ]; then
    if "${NODE_BIN}" --no-warnings - "${INSTALL_DIR}/release.json" "${INSTALL_DIR}/.nextshield-install.json" "${STAGE_VERSION}" "${STAGE_COMMIT}" "${RELEASE_CHECKSUM_VALUE}" <<'NODE' >/dev/null 2>&1
const fs = require('fs');
const [relPath, metaPath, stageVersion, stageCommit, stageChecksum] = process.argv.slice(2);
const rel = JSON.parse(fs.readFileSync(relPath, 'utf8'));
const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
if (meta.installMode !== 'artifact') process.exit(1);
if (rel.version !== stageVersion || rel.commit !== stageCommit) process.exit(1);
if (!stageChecksum || meta.checksum !== stageChecksum) process.exit(1);
NODE
    then
      SKIP_APP_INSTALL=1
    fi
  fi
  if [ "${SKIP_APP_INSTALL}" -eq 1 ]; then
    echo "[OK] Release ${STAGE_VERSION} (${STAGE_COMMIT:0:12}) is already active in ${INSTALL_DIR}; refreshing runtime configuration and CLI only."
    rm -rf "${INSTALL_STAGE}"
    INSTALL_STAGE=""
  else
    echo "[>] Activating verified prebuilt release ${STAGE_VERSION} (${STAGE_COMMIT:0:12}, ${RELEASE_CHECKSUM_VALUE:0:12}...)."
    if ! PREVIOUS_ROLLBACK="$(bash "${INSTALL_STAGE}/scripts/nextshield-ops.sh" install-app \
      --stage "${INSTALL_STAGE}" \
      --install-dir "${INSTALL_DIR}" \
      --mode artifact \
      --checksum "${RELEASE_CHECKSUM_VALUE}")"; then
      echo "[ERR] Failed to activate release artifact." >&2
      exit 1
    fi
    if [ -n "${PREVIOUS_ROLLBACK}" ]; then
      echo "[OK] Previous application snapshot retained at ${PREVIOUS_ROLLBACK} for rollback."
    fi
    rm -rf "${INSTALL_STAGE}"
    INSTALL_STAGE=""
    echo "[OK] Installed NextShield SSH ${STAGE_VERSION} (${STAGE_COMMIT:0:12}) from verified release artifact."
  fi
else
  echo "[>] Preparing safe source build fallback..."
  ensure_source_build_env
  SOURCE_BUILD_HEAP_MB="${SOURCE_BUILD_HEAP_MB:-512}"
  if ! prepare_source_stage_install "${INSTALL_STAGE}"; then
    echo "[ERR] Source installation failed; existing installation was not modified." >&2
    exit 1
  fi
  if ! PREVIOUS_ROLLBACK="$(bash "${INSTALL_STAGE}/scripts/nextshield-ops.sh" install-app \
    --stage "${INSTALL_STAGE}" \
    --install-dir "${INSTALL_DIR}" \
    --mode source \
    --git-head "${INSTALLER_SOURCE_GIT_TARGET:-${INSTALLER_SOURCE_COMMIT:-}}")"; then
    echo "[ERR] Failed to activate staged source release." >&2
    exit 1
  fi
  if [ "${INSTALLER_SOURCE_RESET_GIT}" -eq 1 ] && [ -n "${INSTALLER_SOURCE_GIT_TARGET}" ]; then
    if ! git -C "${INSTALL_DIR}" reset --hard "${INSTALLER_SOURCE_GIT_TARGET}" >/dev/null 2>&1; then
      echo "[WARN] Could not align git checkout with staged source release; files were installed from staging." >&2
    fi
  fi
  if [ -n "${PREVIOUS_ROLLBACK}" ]; then
    echo "[OK] Previous application snapshot retained at ${PREVIOUS_ROLLBACK} for rollback."
  fi
  rm -rf "${INSTALL_STAGE}"
  INSTALL_STAGE=""
  SOURCE_VERSION="$("${NODE_BIN}" --no-warnings -e 'const fs=require("fs");const m=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));process.stdout.write(String(m.version||""))' "${INSTALL_DIR}/release.json")"
  SOURCE_COMMIT="$("${NODE_BIN}" --no-warnings -e 'const fs=require("fs");const m=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));process.stdout.write(String(m.commit||""))' "${INSTALL_DIR}/release.json")"
  echo "[OK] Installed NextShield SSH ${SOURCE_VERSION} (${SOURCE_COMMIT:0:12}) from staged source build."
fi

mkdir -p "${INSTALL_DIR}/data" "${INSTALL_DIR}/backups"
chmod 700 "${INSTALL_DIR}/data" "${INSTALL_DIR}/backups" 2>/dev/null || true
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
echo "[>] Waiting for panel health with bounded retries..."
if ! bash "${INSTALL_DIR}/scripts/nextshield-ops.sh" wait-health "${PANEL_PORT}"; then
  echo "[ERR] nexus-panel did not become healthy on 127.0.0.1:${PANEL_PORT} within bounded retries." >&2
  echo "      Inspect: journalctl -u nexus-panel -n 100 --no-pager" >&2
  exit 1
fi
echo "[OK] Panel health verified on 127.0.0.1:${PANEL_PORT}."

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
