#!/usr/bin/env bash
# ==============================================================================
# NextShield SSH — Disposable Integration Reliability Tests
# Exercises backup, release install/update/rollback, uninstall safety and
# installer artifact path with fake systemd/apt shims in an isolated root env.
# Intended for disposable Ubuntu/Debian containers or CI runners (requires root).
# ==============================================================================
set -euo pipefail

if [ "${EUID:-$(id -u)}" -ne 0 ]; then
  echo "Run as root inside a disposable environment." >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
OPS="${REPO_ROOT}/scripts/nextshield-ops.sh"
INSTALLER="${REPO_ROOT}/scripts/install-panel.sh"
PKG_VERSION="$(node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).version)' "${REPO_ROOT}/package.json")"
TEST_TAG="v${PKG_VERSION}"

PASS_COUNT=0
FAIL_COUNT=0

pass() { PASS_COUNT=$((PASS_COUNT + 1)); printf '[PASS] %s\n' "$1"; }
fail() { FAIL_COUNT=$((FAIL_COUNT + 1)); printf '[FAIL] %s\n' "$1" >&2; }
assert_true() { if "$@"; then :; else fail "$2"; return 1; fi; }
assert_file() { if [ -f "$1" ]; then :; else fail "missing file: $1"; return 1; fi; }
assert_contains() {
  local file="$1" needle="$2" label="$3"
  if grep -qF -- "${needle}" "${file}"; then :; else fail "${label}: expected '${needle}' in ${file}"; sed -n '1,120p' "${file}" >&2 || true; return 1; fi
}

WORK="$(mktemp -d "${TMPDIR:-/tmp}/nextshield-reliability.XXXXXX")"
SHIM_DIR="${WORK}/bin"
STATE_DIR="${WORK}/systemd-state"
mkdir -p "${SHIM_DIR}" "${STATE_DIR}"
export NEXTSHIELD_TEST_STATE_DIR="${STATE_DIR}"
export NEXTSHIELD_HEALTH_RETRIES="${NEXTSHIELD_HEALTH_RETRIES:-5}"
export NEXTSHIELD_HEALTH_INTERVAL="${NEXTSHIELD_HEALTH_INTERVAL:-1}"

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

# ------------------------------- Shims ---------------------------------------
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
  [ -f "$pidfile" ] || return 0
  pid="$(cat "$pidfile")"
  kill "$pid" 2>/dev/null || true
  for _ in $(seq 1 30); do
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.1
  done
  kill -9 "$pid" 2>/dev/null || true
  rm -f "$pidfile"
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
chmod +x "${SHIM_DIR}/apt-get" "${SHIM_DIR}/ufw" "${SHIM_DIR}/systemctl"
export PATH="${SHIM_DIR}:${PATH}"

# Helper: build a synthetic valid release artifact (uses real repo scripts).
make_artifact() {
  local out_dir="$1" tag="$2" commit="$3"
  local stage
  stage="$(mktemp -d)"
  mkdir -p "${stage}/dist/public" "${stage}/scripts" "${stage}/docs" "${stage}/node_modules"
  cp -a "${REPO_ROOT}/scripts/." "${stage}/scripts/"
  cp "${REPO_ROOT}/docs/quota-soft-cap.md" "${REPO_ROOT}/docs/dropbear-compatibility.md" "${stage}/docs/"
  cat > "${stage}/scripts/setup-node.sh" <<'EOF'
#!/usr/bin/env bash
echo "[test-shim] setup-node skipped"
exit 0
EOF
  chmod 755 "${stage}/scripts/setup-node.sh"
  cp "${REPO_ROOT}/package.json" "${stage}/package.json"
  printf '{}\n' > "${stage}/package-lock.json"
  printf '# NextShield SHA\n' > "${stage}/README.md"
  printf 'MIT\n' > "${stage}/LICENSE"
  for dep in express dotenv node-ssh; do
    mkdir -p "${stage}/node_modules/${dep}"
    printf '{"name":"%s","version":"0.0.0"}\n' "${dep}" > "${stage}/node_modules/${dep}/package.json"
  done
  cat > "${stage}/dist/server.cjs" <<'EOF'
const http = require('http');
const fs = require('fs');
const path = require('path');
let commit = '';
try {
  commit = String(JSON.parse(fs.readFileSync(path.join(process.cwd(), 'release.json'), 'utf8')).commit || '');
} catch {}
const bad = commit.startsWith('bad');
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';
const server = http.createServer((req, res) => {
  if (req.url === '/api/auth/status') {
    if (bad) {
      res.writeHead(503, { 'Content-Type': 'text/plain' });
      res.end('unhealthy test release');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ needsBootstrap: true, branding: { panelName: 'NextShield SSH' } }));
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end('<!doctype html><title>NextShield test</title>');
});
server.listen(port, host);
process.on('SIGTERM', () => server.close(() => process.exit(0)));
EOF
  printf '<!doctype html><title>NextShield Test</title>\n' > "${stage}/dist/public/index.html"
  node "${REPO_ROOT}/scripts/release-tools.mjs" metadata --out "${stage}/release.json" \
    --commit "${commit}" --tag "${tag}" --built-at "2026-01-01T00:00:00.000Z" --platform linux --arch x64 >/dev/null
  node "${REPO_ROOT}/scripts/release-tools.mjs" verify-dir "${stage}" --mode artifact \
    --expect-tag "${tag}" --expect-commit "${commit}" --expect-arch x64 --expected-node "$(node -v)" >/dev/null
  mkdir -p "${out_dir}"
  local name="nextshield-ssh-${tag}-linux-x64.tar.gz"
  tar -czf "${out_dir}/${name}" -C "${stage}" .
  ( cd "${out_dir}" && sha256sum "${name}" > "${name}.sha256" )
  rm -rf "${stage}"
  sha256sum "${out_dir}/${name}" | awk '{print $1}'
}

create_test_db() {
  local db="$1"
  mkdir -p "$(dirname "${db}")"
  node - "${db}" <<'NODE'
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(process.argv[2]);
db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS sample(id INTEGER PRIMARY KEY, v TEXT);');
db.exec("CREATE TABLE IF NOT EXISTS servers (id INTEGER PRIMARY KEY AUTOINCREMENT, mode TEXT, ssh_port INTEGER, dropbear_port INTEGER, ws_port INTEGER, stunnel_port INTEGER, udpgw_port INTEGER);");
db.prepare("INSERT INTO servers(mode, ssh_port, dropbear_port, ws_port, stunnel_port, udpgw_port) VALUES ('local', 22, 443, 80, 444, 7300)").run();
db.prepare('INSERT INTO sample(v) VALUES (?)').run('integrity-test-row');
db.close();
NODE
}

echo "=== 1. Backup reliability, WAL size reporting, permissions, disk failure ==="
BT="${WORK}/backup-test"
mkdir -p "${BT}/data"
create_test_db "${BT}/data/database.sqlite"
OP_DB_BACKUP="$(bash "${OPS}" backup-sqlite "${BT}/data/database.sqlite" "${BT}/backups" 2)"
assert_file "${OP_DB_BACKUP}"
[ "$(stat -c %a "${OP_DB_BACKUP}")" = "600" ] && pass "backup snapshot mode is 600" || fail "backup snapshot mode is not 600"
[ "$(stat -c %a "${BT}/backups")" = "700" ] && pass "backup directory mode is 700" || fail "backup directory mode is not 700"
node - "${OP_DB_BACKUP}" <<'NODE'
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(process.argv[2]);
const ok = db.prepare('PRAGMA integrity_check').get();
const cnt = db.prepare('SELECT COUNT(*) AS c FROM sample').get();
db.close();
if (Object.values(ok)[0] !== 'ok' || cnt.c < 1) process.exit(1);
NODE
pass "backup snapshot integrity and rows verified"

# Retention + missing legacy glob (regression D5)
for i in 1 2 3; do sleep 1.05; bash "${OPS}" backup-sqlite "${BT}/data/database.sqlite" "${BT}/backups" 2 >/dev/null 2>&1; done
count="$(find "${BT}/backups" -maxdepth 1 -type f -name 'nextshield-db-*.sqlite' | wc -l | tr -d ' ')"
[ "${count}" = "2" ] && pass "retention keeps configured count with unmatched legacy glob" || fail "retention count was ${count}, expected 2"

# Legacy nexus-db-* files are included in retention
touch -d '2020-01-01 00:00:00' "${BT}/backups/nexus-db-legacy.sqlite"
bash "${OPS}" backup-sqlite "${BT}/data/database.sqlite" "${BT}/backups" 2 >/dev/null 2>&1
[ ! -e "${BT}/backups/nexus-db-legacy.sqlite" ] && pass "legacy unmatched glob file is pruned without failure" || fail "legacy backup was not pruned"

# Corrupt DB must fail and never report success
printf 'this is not a sqlite database\n' > "${BT}/corrupt.sqlite"
if out="$(bash "${OPS}" backup-sqlite "${BT}/corrupt.sqlite" "${BT}/bad-backups" 2 2>"${BT}/corrupt.err")"; then
  fail "backup of corrupt database unexpectedly succeeded"
else
  pass "corrupt database backup fails"
fi
if find "${BT}/bad-backups" -maxdepth 1 -name 'nextshield-db-*.sqlite' 2>/dev/null | grep -q .; then
  fail "corrupt database left a backup file behind"
else
  pass "failed backup leaves no invalid snapshot"
fi
assert_contains "${BT}/corrupt.err" "failed" "corrupt DB message"

# Disk space failure via df shim
LOWBIN="${WORK}/lowdisk-bin"
mkdir -p "${LOWBIN}"
cat > "${LOWBIN}/df" <<'EOF'
#!/usr/bin/env bash
printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\n'
printf '/dev/fake 1024 1000 10 99%% /\n'
EOF
chmod +x "${LOWBIN}/df"
if PATH="${LOWBIN}:${PATH}" bash "${OPS}" backup-sqlite "${BT}/data/database.sqlite" "${BT}/lowdisk-backups" 2 2>"${BT}/lowdisk.err"; then
  fail "backup succeeded despite insufficient disk space"
else
  pass "insufficient disk space backup fails"
fi
assert_contains "${BT}/lowdisk.err" "Insufficient disk space" "disk shortage message"

# db-size includes WAL + SHM
SIZE_DIR="${WORK}/size-test"
mkdir -p "${SIZE_DIR}"
dd if=/dev/zero of="${SIZE_DIR}/database.sqlite" bs=1024 count=1 status=none
dd if=/dev/zero of="${SIZE_DIR}/database.sqlite-wal" bs=1024 count=3 status=none
: > "${SIZE_DIR}/database.sqlite-shm"
size_out="$(bash "${OPS}" db-size "${SIZE_DIR}/database.sqlite")"
case "${size_out}" in
  *"4.0KB"*"db 1.0KB"*"WAL 3.0KB"*) pass "db-size includes WAL in total (${size_out})" ;;
  *) fail "db-size output unexpected: ${size_out}" ;;
esac

echo "=== 2. Atomic install-app / rollback preservation ==="
ART_DIR="${WORK}/artifacts"
COMMIT_A="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
COMMIT_B="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
COMMIT_BAD="bad0000000000000000000000000000000000000"
# Build synthetic valid release artifacts with distinct filenames.
make_named_artifact() {
  local out_dir="$1" tag="$2" commit="$3" name="$4"
  local tmp_dir
  mkdir -p "${out_dir}"
  tmp_dir="$(mktemp -d)"
  make_artifact "${tmp_dir}" "${tag}" "${commit}" >/dev/null
  cp "${tmp_dir}/nextshield-ssh-${tag}-linux-x64.tar.gz" "${out_dir}/${name}.tar.gz"
  ( cd "${out_dir}" && sha256sum "${name}.tar.gz" > "${name}.tar.gz.sha256" )
  rm -rf "${tmp_dir}"
  sha256sum "${out_dir}/${name}.tar.gz" | awk '{print $1}'
}
SHA_A="$(make_named_artifact "${ART_DIR}" "${TEST_TAG}" "${COMMIT_A}" ns-a)"
SHA_B="$(make_named_artifact "${ART_DIR}" "${TEST_TAG}" "${COMMIT_B}" ns-b)"
SHA_BAD="$(make_named_artifact "${ART_DIR}" "${TEST_TAG}" "${COMMIT_BAD}" ns-bad)"
ARTIFACT_A="${ART_DIR}/ns-a.tar.gz"
ARTIFACT_B="${ART_DIR}/ns-b.tar.gz"
ARTIFACT_BAD="${ART_DIR}/ns-bad.tar.gz"

APP="${WORK}/app-test"
mkdir -p "${APP}/data" "${APP}/backups" "${APP}/scripts" "${APP}/dist"
printf 'VAULT_SECRET=test-secret-value-123456\n' > "${APP}/.env"
printf 'ENV\n' > "${APP}/.env"
printf 'DB-PRESERVE\n' > "${APP}/data/database.sqlite"
printf 'backup-preserve\n' > "${APP}/backups/preserve.txt"
printf 'console.log("old");\n' > "${APP}/dist/server.cjs"
printf '#!/usr/bin/env bash\nexit 0\n' > "${APP}/scripts/setup-node.sh"
printf '{"name":"nextshield-ssh","version":"0.9.0","engines":{"node":">=22.5.0"}}\n' > "${APP}/package.json"
printf '{"schemaVersion":1,"name":"nextshield-ssh","artifactFormat":"nextshield-release-v1","version":"0.9.0","commit":"1111111111111111111111111111111111111111","builtAt":"2026-01-01T00:00:00.000Z","node":">=22.5.0","minNodeVersion":"22.5.0","platform":"linux","arch":"x64"}\n' > "${APP}/release.json"
ENV_HASH_BEFORE="$(sha256sum "${APP}/.env" | awk '{print $1}')"
DB_HASH_BEFORE="$(sha256sum "${APP}/data/database.sqlite" | awk '{print $1}')"
STAGE_A="${WORK}/stage-a"
mkdir -p "${STAGE_A}"
tar -xzf "${ARTIFACT_A}" -C "${STAGE_A}"
ROLLBACK_DIR="$(bash "${OPS}" install-app --stage "${STAGE_A}" --install-dir "${APP}" --mode artifact --checksum "${SHA_A}" 2>"${WORK}/install-app.err")"
[ -d "${ROLLBACK_DIR}/app" ] && pass "install-app created rollback snapshot" || fail "install-app rollback snapshot missing"
assert_contains "${APP}/release.json" "\"commit\": \"${COMMIT_A}\"" "install-app release.json"
[ "$(sha256sum "${APP}/.env" | awk '{print $1}')" = "${ENV_HASH_BEFORE}" ] && pass ".env preserved across install-app" || fail ".env changed"
[ "$(sha256sum "${APP}/data/database.sqlite" | awk '{print $1}')" = "${DB_HASH_BEFORE}" ] && pass "data/database.sqlite preserved across install-app" || fail "database changed"
[ -f "${APP}/backups/preserve.txt" ] && pass "existing backups preserved across install-app" || fail "existing backups missing"
grep -q 'old' "${ROLLBACK_DIR}/app/dist/server.cjs" && pass "old app snapshot retained in rollback dir" || fail "old app missing from rollback dir"
bash "${OPS}" rollback-app --install-dir "${APP}" --rollback-dir "${ROLLBACK_DIR}" >/dev/null 2>&1
grep -q 'old' "${APP}/dist/server.cjs" && pass "rollback-app restored previous application files" || fail "rollback-app did not restore old files"
[ "$(sha256sum "${APP}/.env" | awk '{print $1}')" = "${ENV_HASH_BEFORE}" ] && pass ".env preserved across rollback-app" || fail ".env changed during rollback"
[ -f "${APP}/backups/preserve.txt" ] && pass "existing backups preserved across rollback-app" || fail "backups missing after rollback"

echo "=== 3. Installer artifact install, update, health rollback, rollback command ==="
PANEL="${WORK}/panel"
export NEXTSHIELD_INSTALL_DIR="${PANEL}"
export NEXTSHIELD_USE_RELEASE="always"
export NEXTSHIELD_RELEASE_ARTIFACT="${ARTIFACT_A}"
export NEXTSHIELD_RELEASE_SHA256="${SHA_A}"
if bash "${INSTALLER}" >"${WORK}/installer.log" 2>&1; then
  pass "install-panel artifact install succeeded under isolated shims"
else
  fail "install-panel artifact install failed"
  cat "${WORK}/installer.log" >&2
  exit 1
fi
assert_contains "${WORK}/installer.log" "[OK] Installed NextShield SSH ${PKG_VERSION} (aaaaaaaaaaaa)" "installer install message"
assert_file "${PANEL}/release.json"
assert_file "${PANEL}/.env"
assert_file "${PANEL}/dist/server.cjs"
assert_file "${PANEL}/dist/public/index.html"
assert_file "${PANEL}/scripts/nextshield-ops.sh"
assert_file "/usr/local/bin/nextshield"
[ ! -e "${PANEL}/.git" ] && pass "artifact install did not clone VCS metadata" || fail ".git present in artifact install"
# Populate real DB + vault for update/uninstall tests
create_test_db "${PANEL}/data/database.sqlite"
printf '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n' > "${PANEL}/data/.vault_secret"
chmod 600 "${PANEL}/data/.vault_secret"
printf 'existing-backup-marker\n' > "${PANEL}/backups/marker.txt"
ENV_HASH="$(sha256sum "${PANEL}/.env" | awk '{print $1}')"
VAULT_HASH="$(sha256sum "${PANEL}/data/.vault_secret" | awk '{print $1}')"

# Re-running the same one-line installer command with the same release must be
# idempotent: it refreshes runtime config/CLI only, keeps data/env/backups and
# restarts a healthy panel without replacing application files again.
if bash "${INSTALLER}" >"${WORK}/installer-rerun.log" 2>&1; then
  pass "reinstall with the same artifact succeeds"
else
  fail "reinstall with the same artifact failed"
  cat "${WORK}/installer-rerun.log" >&2
  exit 1
fi
assert_contains "${WORK}/installer-rerun.log" "already active in ${PANEL}; refreshing runtime configuration and CLI only" "reinstall idempotent message"
[ "$(sha256sum "${PANEL}/.env" | awk '{print $1}')" = "${ENV_HASH}" ] && pass ".env preserved across reinstall" || fail ".env changed during reinstall"
[ "$(sha256sum "${PANEL}/data/.vault_secret" | awk '{print $1}')" = "${VAULT_HASH}" ] && pass "vault secret preserved across reinstall" || fail "vault secret changed during reinstall"
[ -f "${PANEL}/backups/marker.txt" ] && pass "existing backups preserved across reinstall" || fail "backups missing after reinstall"
if curl -fsS --max-time 5 "http://127.0.0.1:$(grep -E '^PORT=' "${PANEL}/.env" | cut -d= -f2)/api/auth/status" | grep -q needsBootstrap; then
  pass "panel healthy after reinstall"
else
  fail "panel not healthy after reinstall"
fi

sleep 1
if NEXTSHIELD_RELEASE_ARTIFACT="${ARTIFACT_B}" NEXTSHIELD_RELEASE_SHA256="${SHA_B}" \
   bash /usr/local/bin/nextshield update >"${WORK}/update-b.log" 2>&1; then
  pass "nextshield update artifact A->B succeeded with verified backup"
else
  fail "nextshield update A->B failed"
  cat "${WORK}/update-b.log" >&2
  exit 1
fi
assert_contains "${PANEL}/release.json" "\"commit\": \"${COMMIT_B}\"" "update B release"
assert_contains "${WORK}/update-b.log" "Updated NextShield SSH to ${PKG_VERSION}" "update B message"
[ "$(sha256sum "${PANEL}/.env" | awk '{print $1}')" = "${ENV_HASH}" ] && pass ".env preserved across update" || fail ".env changed during update"
[ "$(sha256sum "${PANEL}/data/.vault_secret" | awk '{print $1}')" = "${VAULT_HASH}" ] && pass "vault secret preserved across update" || fail "vault secret changed"
backup_count="$(find "${PANEL}/backups" -maxdepth 1 -type f -name 'nextshield-db-*.sqlite' | wc -l | tr -d ' ')"
[ "${backup_count}" -ge 1 ] && pass "pre-update verified SQLite backup created (${backup_count})" || fail "pre-update backup missing"
[ "$(stat -c %a "$(find "${PANEL}/backups" -maxdepth 1 -type f -name 'nextshield-db-*.sqlite' | head -n1)")" = "600" ] && pass "pre-update backup mode 600" || fail "pre-update backup mode unexpected"
node - "${PANEL}/data/database.sqlite" <<'NODE'
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(process.argv[2], { readOnly: true });
const ok = db.prepare('PRAGMA integrity_check').get();
const cnt = db.prepare('SELECT COUNT(*) AS c FROM sample').get();
db.close();
if (Object.values(ok)[0] !== 'ok' || cnt.c < 1) process.exit(1);
NODE
pass "database intact after update"
# status reports release and WAL-inclusive size
bash /usr/local/bin/nextshield status >"${WORK}/status.log" 2>&1 || true
assert_contains "${WORK}/status.log" "Release          : ${PKG_VERSION} (bbbbbbbbbbbb, artifact)" "status release"
assert_contains "${WORK}/status.log" "WAL" "status DB size includes WAL"

# Minimal Debian/Ubuntu hosts may lack `free`; status must report n/a instead of exiting silently.
NOFREE_BIN="${WORK}/nofree-bin"
mkdir -p "${NOFREE_BIN}"
cat > "${NOFREE_BIN}/free" <<'EOF'
#!/usr/bin/env bash
exit 127
EOF
chmod +x "${NOFREE_BIN}/free"
if PATH="${NOFREE_BIN}:${PATH}" bash /usr/local/bin/nextshield status >"${WORK}/status-nofree.log" 2>&1; then
  pass "status succeeds when free is unavailable"
else
  fail "status failed when free is unavailable"
  cat "${WORK}/status-nofree.log" >&2
fi
assert_contains "${WORK}/status-nofree.log" "Release          : ${PKG_VERSION} (bbbbbbbbbbbb, artifact)" "status release without free"
assert_contains "${WORK}/status-nofree.log" "Memory   : n/a" "status memory fallback without free"

# Checksum mismatch abort
ROLLBACK_BEFORE="$(ls -1d "${PANEL}"/backups/rollback-* 2>/dev/null | wc -l | tr -d ' ')"
if NEXTSHIELD_RELEASE_ARTIFACT="${ARTIFACT_A}" NEXTSHIELD_RELEASE_SHA256="$(printf '0%.0s' $(seq 1 64))" \
   bash /usr/local/bin/nextshield update >"${WORK}/update-badsha.log" 2>&1; then
  fail "update with mismatched checksum succeeded"
else
  pass "update rejects mismatched SHA-256 checksum"
fi
assert_contains "${WORK}/update-badsha.log" "integrity check FAILED" "checksum failure message"
assert_contains "${PANEL}/release.json" "\"commit\": \"${COMMIT_B}\"" "release unchanged after checksum failure"
ROLLBACK_AFTER="$(ls -1d "${PANEL}"/backups/rollback-* 2>/dev/null | wc -l | tr -d ' ')"
[ "${ROLLBACK_BEFORE}" = "${ROLLBACK_AFTER}" ] && pass "checksum failure made no deployment changes" || fail "rollback dirs changed on checksum failure"

# Unhealthy release automatic rollback
sleep 1
if NEXTSHIELD_HEALTH_RETRIES=3 NEXTSHIELD_HEALTH_INTERVAL=1 \
   NEXTSHIELD_RELEASE_ARTIFACT="${ARTIFACT_BAD}" NEXTSHIELD_RELEASE_SHA256="${SHA_BAD}" \
   bash /usr/local/bin/nextshield update >"${WORK}/update-badhealth.log" 2>&1; then
  fail "unhealthy release update unexpectedly succeeded"
else
  pass "unhealthy release update fails"
fi
assert_contains "${WORK}/update-badhealth.log" "rolling back automatically" "auto rollback message"
assert_contains "${PANEL}/release.json" "\"commit\": \"${COMMIT_B}\"" "auto rollback restored healthy release B"
sleep 1
curl -fsS --max-time 5 "http://127.0.0.1:$(grep -E '^PORT=' "${PANEL}/.env" | cut -d= -f2)/api/auth/status" | grep -q needsBootstrap \
  && pass "old healthy release B serving after auto rollback" \
  || fail "service not healthy after auto rollback"

# Rollback command B -> A
sleep 1
if bash /usr/local/bin/nextshield rollback >"${WORK}/rollback-cmd.log" 2>&1; then
  pass "nextshield rollback command succeeded"
else
  fail "nextshield rollback command failed"
  cat "${WORK}/rollback-cmd.log" >&2
fi
assert_contains "${PANEL}/release.json" "\"commit\": \"${COMMIT_A}\"" "rollback restored release A"
sleep 1
curl -fsS --max-time 5 "http://127.0.0.1:$(grep -E '^PORT=' "${PANEL}/.env" | cut -d= -f2)/api/auth/status" | grep -q needsBootstrap \
  && pass "service healthy on release A after rollback" \
  || fail "service not healthy after rollback command"

# Backup failure aborts update before stopping/switching (D5/D6)
cp "${PANEL}/data/database.sqlite" "${WORK}/db.good"
printf 'corrupt database content\n' > "${PANEL}/data/database.sqlite"
ROLLBACK_BEFORE="$(ls -1d "${PANEL}"/backups/rollback-* 2>/dev/null | wc -l | tr -d ' ')"
if NEXTSHIELD_RELEASE_ARTIFACT="${ARTIFACT_B}" NEXTSHIELD_RELEASE_SHA256="${SHA_B}" \
   bash /usr/local/bin/nextshield update >"${WORK}/update-backupfail.log" 2>&1; then
  fail "update continued after backup failure"
else
  pass "update aborts when mandatory backup fails"
fi
assert_contains "${WORK}/update-backupfail.log" "Pre-update backup failed" "backup failure message"
assert_contains "${PANEL}/release.json" "\"commit\": \"${COMMIT_A}\"" "release unchanged after backup failure"
ROLLBACK_AFTER="$(ls -1d "${PANEL}"/backups/rollback-* 2>/dev/null | wc -l | tr -d ' ')"
[ "${ROLLBACK_BEFORE}" = "${ROLLBACK_AFTER}" ] && pass "backup failure did not switch application files" || fail "files switched despite backup failure"
cp "${WORK}/db.good" "${PANEL}/data/database.sqlite"

echo "=== 4. Uninstall safety: verified backup, reversible cleanup, purge, OS users ==="
mkdir -p /etc/nexus-panel/limits
printf '{"username":"testvpn1"}\n' > /etc/nexus-panel/limits/testvpn1.json
mkdir -p /etc/ssh/sshd_config.d
printf 'Port 7017\n' > /etc/ssh/sshd_config.d/99-nexus.conf
printf 'Security\n' > /etc/ssh/sshd_config.d/98-nexus-security.conf
mkdir -p /etc/caddy
printf '# unrelated caddy config\n' > /etc/caddy/Caddyfile
OS_USER_CREATED=0
if command -v useradd >/dev/null 2>&1; then
  useradd -M -s /usr/sbin/nologin ns_test_vpn 2>/dev/null || true
  if id ns_test_vpn >/dev/null 2>&1; then OS_USER_CREATED=1; fi
fi

# Uninstall aborts before destructive steps when verified backup fails
BAD_UNINSTALL="${WORK}/bad-uninstall"
mkdir -p "${BAD_UNINSTALL}/data" "${BAD_UNINSTALL}/scripts"
cp -a "${PANEL}/scripts/." "${BAD_UNINSTALL}/scripts/"
printf 'PORT=39991\n' > "${BAD_UNINSTALL}/.env"
printf 'corrupt\n' > "${BAD_UNINSTALL}/data/database.sqlite"
printf 'keep-marker\n' > "${BAD_UNINSTALL}/marker.txt"
if NEXTSHIELD_INSTALL_DIR="${BAD_UNINSTALL}" bash /usr/local/bin/nextshield uninstall --yes >"${WORK}/uninstall-fail.log" 2>&1; then
  fail "uninstall succeeded without a valid backup"
else
  pass "uninstall aborts when verified backup fails"
fi
assert_file "${BAD_UNINSTALL}/marker.txt"
assert_contains "${WORK}/uninstall-fail.log" "aborted before removing anything" "uninstall backup failure message"

# Reversible cleanup only
if bash /usr/local/bin/nextshield uninstall --yes >"${WORK}/uninstall-cleanup.log" 2>&1; then
  pass "reversible uninstall/cleanup succeeded"
else
  fail "reversible uninstall/cleanup failed"
  cat "${WORK}/uninstall-cleanup.log" >&2
fi
BUNDLE1="$(ls -1dt /root/nextshield-uninstall-backup-* 2>/dev/null | head -n1)"
[ -n "${BUNDLE1}" ] && [ -d "${BUNDLE1}" ] && pass "verified uninstall backup bundle created (${BUNDLE1})" || fail "uninstall backup bundle missing"
[ "$(stat -c %a "${BUNDLE1}")" = "700" ] && pass "uninstall backup bundle mode 700" || fail "uninstall bundle mode is not 700"
( cd "${BUNDLE1}" && sha256sum -c SHA256SUMS >/dev/null 2>&1 ) && pass "uninstall backup bundle checksums verify" || fail "bundle checksum verify failed"
node - "${BUNDLE1}/data/database.sqlite" <<'NODE'
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(process.argv[2], { readOnly: true });
const ok = db.prepare('PRAGMA integrity_check').get();
const cnt = db.prepare('SELECT COUNT(*) AS c FROM sample').get();
db.close();
if (Object.values(ok)[0] !== 'ok' || cnt.c < 1) process.exit(1);
NODE
pass "uninstall backup contains verified SQLite snapshot"
assert_file "${BUNDLE1}/config/.env"
assert_file "${BUNDLE1}/etc/nexus-panel/limits/testvpn1.json"
[ -d "${BUNDLE1}/backups" ] && pass "uninstall backup copies existing backups directory" || fail "existing backups not copied to bundle"
assert_file "${PANEL}/data/database.sqlite"
assert_file "${PANEL}/.env"
assert_file "/etc/nexus-panel/limits/testvpn1.json"
assert_file "/usr/local/bin/nextshield"
assert_file "/etc/ssh/sshd_config.d/99-nexus.conf"
grep -q 'Port 7017' /etc/ssh/sshd_config.d/99-nexus.conf && pass "custom OpenSSH port drop-in preserved by default" || fail "custom SSH drop-in changed"
grep -q 'unrelated caddy config' /etc/caddy/Caddyfile && pass "unrelated Caddyfile preserved" || fail "unrelated Caddyfile modified"
[ ! -e /etc/systemd/system/nexus-panel.service ] && pass "NextShield systemd unit removed by cleanup" || fail "unit still present after cleanup"
[ ! -e /etc/ssh/sshd_config.d/98-nexus-security.conf ] && pass "NextShield security drop-in removed" || fail "security drop-in still present"
if [ "${OS_USER_CREATED}" -eq 1 ]; then
  id ns_test_vpn >/dev/null 2>&1 && pass "VPN OS user retained after reversible cleanup" || fail "OS user deleted by cleanup"
fi

# Irreversible purge
if bash /usr/local/bin/nextshield uninstall --purge --yes >"${WORK}/uninstall-purge.log" 2>&1; then
  pass "irreversible uninstall purge succeeded"
else
  fail "irreversible uninstall purge failed"
  cat "${WORK}/uninstall-purge.log" >&2
fi
[ ! -d "${PANEL}" ] && pass "install directory removed by purge" || fail "install directory still present after purge"
[ ! -d /etc/nexus-panel ] && pass "/etc/nexus-panel removed by purge" || fail "/etc/nexus-panel still present after purge"
[ ! -e /usr/local/bin/nextshield ] && pass "NextShield CLI removed by purge" || fail "CLI still present after purge"
[ -d "${BUNDLE1}" ] && pass "uninstall backup bundle retained after purge" || fail "backup bundle deleted by purge"
if [ "${OS_USER_CREATED}" -eq 1 ]; then
  id ns_test_vpn >/dev/null 2>&1 && pass "VPN OS user not deleted automatically by purge" || fail "OS user deleted by purge"
fi

echo "=== Summary: PASS=${PASS_COUNT} FAIL=${FAIL_COUNT} ==="
[ "${FAIL_COUNT}" -eq 0 ]
