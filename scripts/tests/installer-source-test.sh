#!/usr/bin/env bash
# ==============================================================================
# NextShield SSH — Disposable Installer Source-Fallback & Wrong-Project Test
# Requires root in a disposable Linux environment with Node 22, npm, git.
# Run with a realistic memory limit (e.g. docker --memory=512m --memory-swap=1536m).
# ==============================================================================
set -euo pipefail

if [ "${EUID:-$(id -u)}" -ne 0 ]; then
  echo "Run as root inside a disposable environment." >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
INSTALLER="${REPO_ROOT}/scripts/install-panel.sh"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/nextshield-source-test.XXXXXX")"
SHIM_DIR="${WORK}/bin"
STATE_DIR="${WORK}/systemd-state"
VALID_REPO="${WORK}/source-valid"
UNRELATED="${WORK}/unrelated-project"
PANEL="${WORK}/panel"
mkdir -p "${SHIM_DIR}" "${STATE_DIR}" "${VALID_REPO}" "${UNRELATED}"
export NEXTSHIELD_TEST_STATE_DIR="${STATE_DIR}"
export NEXTSHIELD_TEST_VALID_REPO="${VALID_REPO}"

cleanup() {
  if [ -d "${STATE_DIR}" ]; then
    for pf in "${STATE_DIR}"/*.pid; do
      [ -f "${pf}" ] || continue
      kill "$(cat "${pf}")" 2>/dev/null || true
    done
  fi
  rm -rf "${WORK}"
}
trap cleanup EXIT

cat > "${SHIM_DIR}/apt-get" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
cat > "${SHIM_DIR}/ufw" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
cat > "${SHIM_DIR}/systemctl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
STATE="${NEXTSHIELD_TEST_STATE_DIR:?}"
mkdir -p "$STATE"
cmd="${1:-}"; shift || true
units=()
for arg in "$@"; do
  case "$arg" in
    --*|-p|LoadState|--value) ;;
    *) case "$arg" in *=*) ;; *) units+=("$arg") ;; esac ;;
  esac
done
start_unit() {
  local unit="$1"
  local unitfile="/etc/systemd/system/${unit}.service"
  [ -f "$unitfile" ] || return 0
  local workdir envfile execstart
  workdir="$(awk -F= '/^WorkingDirectory=/{print $2; exit}' "$unitfile")"
  envfile="$(awk -F= '/^EnvironmentFile=/{print $2; exit}' "$unitfile")"
  execstart="$(awk -F= '/^ExecStart=/{sub(/^ExecStart=/,""); print; exit}' "$unitfile")"
  [ -n "$execstart" ] || return 0
  (
    cd "${workdir:-/}"
    if [ -n "$envfile" ] && [ -f "$envfile" ]; then
      set -a
      # shellcheck disable=SC1090
      source "$envfile"
      set +a
    fi
    export NODE_ENV=production
    # shellcheck disable=SC2086
    exec $execstart
  ) >"$STATE/${unit}.log" 2>&1 &
  echo $! > "$STATE/${unit}.pid"
}
stop_unit() {
  local unit="$1"
  local pidfile="$STATE/${unit}.pid" pid
  [ -f "${pidfile}" ] || return 0
  pid="$(cat "${pidfile}")"
  kill "${pid}" 2>/dev/null || true
  for _ in $(seq 1 30); do kill -0 "${pid}" 2>/dev/null || break; sleep 0.1; done
  kill -9 "${pid}" 2>/dev/null || true
  rm -f "${pidfile}"
}
case "$cmd" in
  is-active)
    unit="${units[0]:-}"
    [ -f "$STATE/${unit}.pid" ] && kill -0 "$(cat "$STATE/${unit}.pid")" 2>/dev/null
    ;;
  is-enabled) exit 0 ;;
  start) for u in "${units[@]:-}"; do [ -n "${u:-}" ] && start_unit "$u"; done ;;
  stop) for u in "${units[@]:-}"; do [ -n "${u:-}" ] && stop_unit "$u"; done ;;
  restart) for u in "${units[@]:-}"; do [ -n "${u:-}" ] && { stop_unit "$u"; start_unit "$u"; }; done ;;
  enable|disable|daemon-reload|reload) exit 0 ;;
  show) echo "not-found"; exit 0 ;;
  *) exit 0 ;;
esac
EOF
cat > "${SHIM_DIR}/git" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [ "${1:-}" = "clone" ]; then
  dest="${@: -1}"
  mkdir -p "${dest}"
  cp -a "${NEXTSHIELD_TEST_VALID_REPO}/." "${dest}/"
  exit 0
fi
exec /usr/bin/git "$@"
EOF
chmod +x "${SHIM_DIR}/apt-get" "${SHIM_DIR}/ufw" "${SHIM_DIR}/systemctl" "${SHIM_DIR}/git"
export PATH="${SHIM_DIR}:${PATH}"

echo "[test] Preparing local valid source repository copy..."
tar -C "${REPO_ROOT}" \
  --exclude='./.git' \
  --exclude='./node_modules' \
  --exclude='./dist' \
  --exclude='./data' \
  --exclude='./backups' \
  --exclude='./.env' \
  --exclude='./.env.*' \
  --exclude='./*.sqlite*' \
  --exclude='./release.json' \
  --exclude='./release-out' \
  --exclude='./.nextshield-*' \
  -cf - . | tar -C "${VALID_REPO}" -xf -
cat > "${VALID_REPO}/scripts/setup-node.sh" <<'EOF'
#!/usr/bin/env bash
echo "[test-shim] setup-node skipped"
exit 0
EOF
chmod 755 "${VALID_REPO}/scripts/setup-node.sh"
git -C "${VALID_REPO}" init -q
git -C "${VALID_REPO}" add -A
git -C "${VALID_REPO}" -c user.email=test@example.com -c user.name=Test commit -qm "test source release"
EXPECTED_COMMIT="$(git -C "${VALID_REPO}" rev-parse HEAD)"

cat > "${UNRELATED}/package.json" <<'EOF'
{"name":"unrelated-project","version":"9.9.9","description":"Not NextShield"}
EOF
printf 'UNRELATED_MARKER\n' > "${UNRELATED}/UNRELATED_MARKER.txt"

echo "[test] Running installer from unrelated package.json directory using source fallback..."
cd "${UNRELATED}"
NEXTSHIELD_INSTALL_DIR="${PANEL}" \
NEXTSHIELD_USE_RELEASE="never" \
NEXTSHIELD_HEALTH_RETRIES="20" \
NEXTSHIELD_HEALTH_INTERVAL="1" \
  bash "${INSTALLER}" >"${WORK}/installer-source.log" 2>&1 || {
    echo "[FAIL] source fallback install failed" >&2
    cat "${WORK}/installer-source.log" >&2
    exit 1
  }

grep -qF "Ignoring unrelated local project" "${WORK}/installer-source.log"
grep -qF "Building staged source release (heap limit 512 MB)" "${WORK}/installer-source.log"
grep -qF "from staged source build" "${WORK}/installer-source.log"
[ ! -e "${PANEL}/UNRELATED_MARKER.txt" ]
[ -f "${PANEL}/release.json" ]
grep -qF "\"commit\": \"${EXPECTED_COMMIT}\"" "${PANEL}/release.json"
[ -f "${PANEL}/.env" ]
[ "$(stat -c %a "${PANEL}/.env")" = "600" ]
[ -f "${PANEL}/dist/server.cjs" ]
[ -f "${PANEL}/dist/public/index.html" ]
[ -f "${PANEL}/node_modules/express/package.json" ]
[ -f "${PANEL}/data/database.sqlite" ]
curl -fsS --max-time 5 "http://127.0.0.1:$(grep -E '^PORT=' "${PANEL}/.env" | cut -d= -f2)/api/auth/status" | grep -q needsBootstrap
echo "[PASS] Source fallback installed valid repo, ignored unrelated package.json, bounded heap (512 MB), health verified, commit ${EXPECTED_COMMIT:0:12}"
echo "=== Source Fallback Test: PASS ==="
