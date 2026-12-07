#!/usr/bin/env bash
# ==============================================================================
# Nexus Connect — One-Line Ubuntu Installer & CLI Setup
# Supports Ubuntu 20.04 / 22.04 / 24.04 LTS
# ==============================================================================
set -euo pipefail

if [ "${EUID}" -ne 0 ]; then
  echo "Error: Please run this installer as root (sudo bash install-panel.sh)."
  exit 1
fi

INSTALL_DIR="/opt/nexus-connect"
REPO_URL="${NEXUS_REPO_URL:-}"
PANEL_PORT="${NEXUS_PORT:-3000}"
PANEL_DOMAIN="${NEXUS_DOMAIN:-}"

echo "[+] Installing Nexus Connect on Ubuntu..."

export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y curl git ca-certificates gnupg ufw openssl sqlite3

# 1. Install Node.js 22 LTS (required for built-in node:sqlite)
if ! command -v node >/dev/null 2>&1 || [ "$(node -v | cut -d'.' -f1 | tr -d 'v')" -lt 22 ]; then
  echo "[>] Installing Node.js 22 LTS..."
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

# 2. Prepare application directory
mkdir -p "${INSTALL_DIR}"
if [ -n "${REPO_URL}" ] && [ ! -d "${INSTALL_DIR}/.git" ]; then
  echo "[>] Cloning repository from ${REPO_URL}..."
  git clone "${REPO_URL}" "${INSTALL_DIR}"
elif [ "$(pwd)" != "${INSTALL_DIR}" ] && [ -f "./package.json" ]; then
  echo "[>] Copying local project files into ${INSTALL_DIR}..."
  cp -a ./. "${INSTALL_DIR}/"
fi

cd "${INSTALL_DIR}"
mkdir -p "${INSTALL_DIR}/data"

# 3. Detect public IP and select non-conflicting tunnel ports
SERVER_IP="$(curl -4 -fsS --max-time 5 https://ifconfig.me 2>/dev/null || hostname -I | awk '{print $1}')"
if [ -n "${PANEL_DOMAIN}" ]; then
  # Reserve 80/443 for Caddy Auto-HTTPS reverse proxy
  DROPBEAR_PORT="${NEXUS_DROPBEAR_PORT:-2222}"
  WS_PORT="${NEXUS_WS_PORT:-8080}"
  STUNNEL_PORT="${NEXUS_STUNNEL_PORT:-8443}"
else
  DROPBEAR_PORT="${NEXUS_DROPBEAR_PORT:-443}"
  WS_PORT="${NEXUS_WS_PORT:-80}"
  STUNNEL_PORT="${NEXUS_STUNNEL_PORT:-444}"
fi
UDPGW_PORT="${NEXUS_UDPGW_PORT:-7300}"

# 4. Generate secure environment file on first install
if [ ! -f "${INSTALL_DIR}/.env" ]; then
  VAULT_KEY="$(openssl rand -hex 32)"
  cat <<EOF > "${INSTALL_DIR}/.env"
NODE_ENV=production
PORT=${PANEL_PORT}
VAULT_SECRET=${VAULT_KEY}
NEXUS_ENABLE_HOST_EXEC=true
NEXUS_PUBLIC_IP=${SERVER_IP}
NEXUS_SSH_PORT=22
NEXUS_DROPBEAR_PORT=${DROPBEAR_PORT}
NEXUS_WS_PORT=${WS_PORT}
NEXUS_STUNNEL_PORT=${STUNNEL_PORT}
NEXUS_UDPGW_PORT=${UDPGW_PORT}
EOF
  chmod 600 "${INSTALL_DIR}/.env"
fi

# 5. Install dependencies & build production bundle
echo "[>] Building Nexus Connect production bundle..."
npm install
npm run build

# 6. Configure primary local Ubuntu node tunneling stack
if [ -f "${INSTALL_DIR}/scripts/setup-node.sh" ]; then
  echo "[>] Configuring primary Ubuntu host tunneling stack..."
  bash "${INSTALL_DIR}/scripts/setup-node.sh" \
    --ssh-port 22 \
    --dropbear-port "${DROPBEAR_PORT}" \
    --ws-port "${WS_PORT}" \
    --stunnel-port "${STUNNEL_PORT}" \
    --udpgw-port "${UDPGW_PORT}"
fi

# 6. Create systemd service for Nexus Connect
cat <<EOF > /etc/systemd/system/nexus-panel.service
[Unit]
Description=Nexus Connect SSH VPN Control Plane
After=network-online.target ssh.service
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${INSTALL_DIR}
EnvironmentFile=${INSTALL_DIR}/.env
ExecStart=/usr/bin/node ${INSTALL_DIR}/dist/server.cjs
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

# 7. Optional Automatic HTTPS via Caddy
if [ -n "${PANEL_DOMAIN}" ]; then
  echo "[>] Configuring automatic HTTPS via Caddy for ${PANEL_DOMAIN}..."
  apt-get install -y debian-keyring debian-archive-keyring apt-transport-https
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg --yes
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y && apt-get install -y caddy

  cat <<EOF > /etc/caddy/Caddyfile
${PANEL_DOMAIN} {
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

# 8. Install interactive 'nexus' CLI tool
cat <<'CLIEOF' > /usr/local/bin/nexus
#!/usr/bin/env bash
set -euo pipefail

INSTALL_DIR="/opt/nexus-connect"

show_menu() {
  echo "=============================================="
  echo "        Nexus Connect — Ubuntu CLI Menu       "
  echo "=============================================="
  echo "1) Panel Status & Service Health"
  echo "2) View Live Panel Logs"
  echo "3) Restart Panel Service"
  echo "4) Change Panel Port"
  echo "5) Configure Domain & Auto HTTPS (Caddy)"
  echo "6) Reset Admin Setup (Re-enable First-Run Claim)"
  echo "7) Update Panel from Git"
  echo "8) Uninstall Nexus Connect"
  echo "0) Exit"
  echo "=============================================="
  read -rp "Select an option [0-8]: " choice

  case "$choice" in
    1)
      systemctl status nexus-panel --no-pager || true
      echo "--- Tunnel Services ---"
      for svc in ssh dropbear badvpn nexus-ws stunnel4 fail2ban nexus-agent; do
        printf "%-14s : %s\n" "$svc" "$(systemctl is-active "$svc" 2>/dev/null || echo inactive)"
      done
      ;;
    2)
      journalctl -u nexus-panel -f -n 80
      ;;
    3)
      systemctl restart nexus-panel
      echo "[OK] nexus-panel restarted."
      ;;
    4)
      read -rp "Enter new port (1024-65535): " new_port
      if [[ "$new_port" =~ ^[0-9]+$ ]] && [ "$new_port" -ge 1024 ] && [ "$new_port" -le 65535 ]; then
        sed -i "s/^PORT=.*/PORT=${new_port}/" "${INSTALL_DIR}/.env"
        ufw allow "${new_port}/tcp" || true
        systemctl restart nexus-panel
        echo "[OK] Panel moved to port ${new_port}."
      else
        echo "[ERR] Invalid port."
      fi
      ;;
    5)
      read -rp "Enter your domain pointing to this VPS (e.g. panel.example.com): " dom
      if [ -n "$dom" ]; then
        PANEL_DOMAIN="$dom" bash "${INSTALL_DIR}/scripts/install-panel.sh"
      fi
      ;;
    6)
      sqlite3 "${INSTALL_DIR}/data/database.sqlite" "DELETE FROM admins; DELETE FROM auth_sessions;"
      echo "[OK] Admin credentials reset. Open the web panel to claim a new administrator password."
      ;;
    7)
      cd "${INSTALL_DIR}"
      git pull --ff-only
      npm install
      npm run build
      systemctl restart nexus-panel
      echo "[OK] Updated and restarted."
      ;;
    8)
      read -rp "Type YES to completely remove Nexus Connect: " confirm
      if [ "$confirm" = "YES" ]; then
        systemctl stop nexus-panel nexus-agent || true
        systemctl disable nexus-panel nexus-agent || true
        rm -f /etc/systemd/system/nexus-panel.service /etc/systemd/system/nexus-agent.service /usr/local/bin/nexus
        systemctl daemon-reload
        rm -rf "${INSTALL_DIR}"
        echo "[OK] Nexus Connect removed."
      fi
      ;;
    0) exit 0 ;;
    *) echo "Invalid option." ;;
  esac
}

show_menu
CLIEOF
chmod +x /usr/local/bin/nexus

SERVER_IP="$(curl -4 -fsS https://ifconfig.me 2>/dev/null || hostname -I | awk '{print $1}')"
echo "======================================================================"
echo "[OK] Nexus Connect installation complete!"
if [ -n "${PANEL_DOMAIN}" ]; then
  echo "     Panel URL : https://${PANEL_DOMAIN}"
else
  echo "     Panel URL : http://${SERVER_IP}:${PANEL_PORT}"
fi
echo "     CLI Menu  : run 'nexus' in your terminal anytime"
echo "     Next Step : Open the URL to complete First-Run Admin Setup"
echo "======================================================================"
