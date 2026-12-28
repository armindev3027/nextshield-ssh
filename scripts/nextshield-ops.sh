#!/usr/bin/env bash
# ==============================================================================
# NextShield SSH — Operational Reliability Helpers
# Used by install-panel.sh (embedded CLI) and release install/update workflows.
# Commands are invoked as: bash scripts/nextshield-ops.sh <command> [args...]
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RELEASE_TOOLS="${SCRIPT_DIR}/release-tools.mjs"
MIN_NODE_VERSION="22.5.0"
DEFAULT_HEALTH_RETRIES="${NEXTSHIELD_HEALTH_RETRIES:-60}"
DEFAULT_HEALTH_INTERVAL="${NEXTSHIELD_HEALTH_INTERVAL:-2}"

ops_info() { printf '[>] %s\n' "$*" >&2; }
ops_ok() { printf '[OK] %s\n' "$*" >&2; }
ops_warn() { printf '[WARN] %s\n' "$*" >&2; }
ops_err() { printf '[ERR] %s\n' "$*" >&2; }

node_bin() {
  local nb="${NODE_BIN:-$(command -v node 2>/dev/null || true)}"
  if [ -z "${nb}" ]; then
    ops_err "Node.js binary not found in PATH. Install Node.js 22 LTS (>= ${MIN_NODE_VERSION})."
    return 1
  fi
  printf '%s\n' "${nb}"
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

node_has_sqlite() {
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

validate_node_runtime() {
  local nb="${1:-$(node_bin)}" ver
  if [ ! -x "${nb}" ] && ! command -v "${nb}" >/dev/null 2>&1; then
    ops_err "Node.js binary '${nb}' is not executable."
    return 1
  fi
  ver="$("${nb}" -v 2>/dev/null || true)"
  if [ -z "${ver}" ]; then
    ops_err "Could not determine Node.js version from '${nb}'."
    return 1
  fi
  if ! version_ge "${ver}" "${MIN_NODE_VERSION}"; then
    ops_err "Node.js ${ver} is too old. NextShield SSH requires Node.js >= ${MIN_NODE_VERSION} (built-in node:sqlite)."
    ops_err "Install Node.js 22 LTS: curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs"
    return 1
  fi
  if ! node_has_sqlite "${nb}"; then
    ops_err "Node.js ${ver} does not provide a working built-in node:sqlite module."
    ops_err "Install/upgrade to Node.js 22 LTS from NodeSource or the official Node.js distribution."
    return 1
  fi
  return 0
}

format_bytes() {
  local bytes="${1:-0}"
  [[ "${bytes}" =~ ^[0-9]+$ ]] || bytes=0
  awk -v b="${bytes}" 'BEGIN {
    split("B KB MB GB TB", u, " ");
    i = 1;
    while (b >= 1024 && i < 5) { b = b / 1024; i++ }
    if (i == 1) printf "%.0f%s", b, u[i]; else printf "%.1f%s", b, u[i];
  }'
}

db_size_report() {
  local db="${1:-}" main=0 wal=0 shm=0 f bytes total
  if [ -z "${db}" ] || [ ! -f "${db}" ]; then
    printf '0B (database not found)\n'
    return 0
  fi
  for f in "${db}" "${db}-wal" "${db}-shm"; do
    [ -f "${f}" ] || continue
    bytes="$(stat -c %s "${f}" 2>/dev/null || echo 0)"
    [[ "${bytes}" =~ ^[0-9]+$ ]] || bytes=0
    case "${f}" in
      "${db}") main=$((main + bytes)) ;;
      "${db}-wal") wal=$((wal + bytes)) ;;
      "${db}-shm") shm=$((shm + bytes)) ;;
    esac
  done
  total=$((main + wal + shm))
  printf '%s (db %s, WAL %s%s)' "$(format_bytes "${total}")" "$(format_bytes "${main}")" "$(format_bytes "${wal}")" "$( [ "${shm}" -gt 0 ] && printf ', SHM %s' "$(format_bytes "${shm}")" || true )"
}

# ------------------------------------------------------------------------------
# Backup reliability
# ------------------------------------------------------------------------------
prune_backups() {
  local dir="${1:-}" keep="${2:-14}"
  [[ "${keep}" =~ ^[0-9]+$ ]] || keep=14
  if [ "${keep}" -lt 1 ]; then keep=1; fi
  [ -d "${dir}" ] || return 0
  find "${dir}" -maxdepth 1 -type f \( -name 'nextshield-db-*.sqlite' -o -name 'nexus-db-*.sqlite' \) -printf '%T@\t%p\n' 2>/dev/null \
    | sort -t $'\t' -k1,1nr \
    | awk -F '\t' -v keep="${keep}" 'NR > keep { print $2 }' \
    | while IFS= read -r old; do
        [ -n "${old}" ] || continue
        [ -f "${old}" ] || continue
        rm -f -- "${old}" "${old}-wal" "${old}-shm"
        ops_info "Pruned old backup: ${old}"
      done
  return 0
}

backup_sqlite() {
  local db="${1:-}" backup_dir="${2:-}" retention="${3:-14}"
  local nb source_bytes=0 f bytes avail_kb required_kb tmpdir tmp_out rc=0 ts final n=1
  if [ -z "${db}" ] || [ ! -f "${db}" ]; then
    ops_err "Database file not found at ${db}."
    return 1
  fi
  if [ -z "${backup_dir}" ]; then
    ops_err "Backup directory is required."
    return 1
  fi
  nb="$(node_bin)" || return 1
  if ! node_has_sqlite "${nb}"; then
    ops_err "node:sqlite is unavailable; cannot create a verified SQLite snapshot."
    return 1
  fi
  mkdir -p "${backup_dir}"
  chmod 700 "${backup_dir}" 2>/dev/null || true
  for f in "${db}" "${db}-wal"; do
    [ -f "${f}" ] || continue
    bytes="$(stat -c %s "${f}" 2>/dev/null || echo 0)"
    [[ "${bytes}" =~ ^[0-9]+$ ]] || bytes=0
    source_bytes=$((source_bytes + bytes))
  done
  required_kb=$(( (source_bytes * 115 + 99) / 100 / 1024 + 2048 ))
  avail_kb="$(df -Pk "${backup_dir}" 2>/dev/null | awk 'NR==2 { print $4 }' || true)"
  if ! [[ "${avail_kb}" =~ ^[0-9]+$ ]]; then
    ops_err "Unable to determine available disk space for ${backup_dir}."
    return 1
  fi
  if [ "${avail_kb}" -lt "${required_kb}" ]; then
    ops_err "Insufficient disk space for verified SQLite backup: need about $(( (required_kb + 1023) / 1024 )) MB, available $(( avail_kb / 1024 )) MB at ${backup_dir}."
    return 1
  fi
  tmpdir="$(mktemp -d "${backup_dir}/.nextshield-backup.XXXXXX")"
  chmod 700 "${tmpdir}"
  tmp_out="${tmpdir}/snapshot.sqlite"
  if ! ( umask 077; NODE_NO_WARNINGS=1 "${nb}" --no-warnings - "${db}" "${tmp_out}" <<'NODE'
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const [dbPath, outPath] = process.argv.slice(2);
let failed = false;
try {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA busy_timeout = 10000');
    const escaped = outPath.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escaped}'`);
  } finally {
    db.close();
  }
  if (!fs.existsSync(outPath) || fs.statSync(outPath).size === 0) {
    console.error('Snapshot output is missing or empty.');
    failed = true;
  } else {
    const snap = new DatabaseSync(outPath);
    try {
      const rows = snap.prepare('PRAGMA integrity_check').all();
      const value = rows.length === 1 ? Object.values(rows[0])[0] : '';
      if (value !== 'ok') {
        console.error('Backup PRAGMA integrity_check failed: ' + JSON.stringify(rows.slice(0, 5)));
        failed = true;
      }
    } finally {
      snap.close();
    }
  }
} catch (err) {
  console.error(err && err.message ? err.message : String(err));
  failed = true;
}
if (failed) {
  try { fs.rmSync(outPath, { force: true }); } catch {}
  process.exit(1);
}
NODE
  ); then
    rc=1
  fi
  if [ "${rc}" -ne 0 ] || [ ! -s "${tmp_out}" ]; then
    rm -rf "${tmpdir}"
    ops_err "SQLite snapshot failed or failed integrity verification for ${db}."
    return 1
  fi
  chmod 600 "${tmp_out}"
  ts="$(date +%Y%m%d-%H%M%S)"
  final="${backup_dir}/nextshield-db-${ts}.sqlite"
  while [ -e "${final}" ]; do
    final="${backup_dir}/nextshield-db-${ts}-${n}.sqlite"
    n=$((n + 1))
  done
  mv -f "${tmp_out}" "${final}"
  rmdir "${tmpdir}" 2>/dev/null || rm -rf "${tmpdir}"
  chmod 600 "${final}"
  # Re-verify the final file after the atomic move; never report success on invalid backup.
  if ! ( umask 077; NODE_NO_WARNINGS=1 "${nb}" --no-warnings - "${final}" <<'NODE'
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const file = process.argv[2];
let ok = false;
try {
  if (fs.existsSync(file) && fs.statSync(file).size > 0) {
    const db = new DatabaseSync(file);
    try {
      const rows = db.prepare('PRAGMA integrity_check').all();
      ok = rows.length === 1 && Object.values(rows[0])[0] === 'ok';
    } finally {
      db.close();
    }
  }
} catch (err) {
  console.error(err && err.message ? err.message : String(err));
}
process.exit(ok ? 0 : 1);
NODE
  ); then
    rm -f -- "${final}"
    ops_err "Final SQLite backup failed integrity verification; backup removed."
    return 1
  fi
  prune_backups "${backup_dir}" "${retention}" || true
  printf '%s\n' "${final}"
  return 0
}

# ------------------------------------------------------------------------------
# Release artifact validation & app staging
# ------------------------------------------------------------------------------
release_field() {
  local dir="${1:-}" field="${2:-}" file
  file="${dir}/release.json"
  [ -f "${file}" ] || return 1
  local nb
  nb="$(node_bin)" || return 1
  "${nb}" --no-warnings -e '
    const fs = require("fs");
    const obj = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const value = process.argv[2].split(".").reduce((acc, key) => (acc == null ? undefined : acc[key]), obj);
    if (value === undefined || value === null) process.exit(1);
    process.stdout.write(String(value));
  ' "${file}" "${field}"
}

meta_field() {
  local dir="${1:-}" field="${2:-}" file
  file="${dir}/.nextshield-install.json"
  [ -f "${file}" ] || return 1
  local nb
  nb="$(node_bin)" || return 1
  "${nb}" --no-warnings -e '
    const fs = require("fs");
    const obj = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const value = process.argv[2].split(".").reduce((acc, key) => (acc == null ? undefined : acc[key]), obj);
    if (value === undefined || value === null) process.exit(1);
    process.stdout.write(String(value));
  ' "${file}" "${field}"
}

verify_release_dir_internal() {
  local dir="${1:-}" mode="${2:-artifact}" nb
  shift 2 || true
  [ -d "${dir}" ] || { ops_err "Release directory not found: ${dir}"; return 1; }
  [ -f "${RELEASE_TOOLS}" ] || { ops_err "Missing release validation tool: ${RELEASE_TOOLS}"; return 1; }
  nb="$(node_bin)" || return 1
  local args=(verify-dir "${dir}" --mode "${mode}" --expected-node "$("${nb}" -v 2>/dev/null || true)")
  local arg
  while [ "$#" -gt 0 ]; do
    arg="$1"; shift
    args+=("${arg}")
  done
  if ! NODE_NO_WARNINGS=1 "${nb}" --no-warnings "${RELEASE_TOOLS}" "${args[@]}" >/dev/null; then
    ops_err "Release compatibility/integrity validation failed for ${dir}."
    return 1
  fi
  if ! NODE_NO_WARNINGS=1 "${nb}" --no-warnings --check "${dir}/dist/server.cjs" >/dev/null 2>&1; then
    ops_err "Staged backend bundle ${dir}/dist/server.cjs is not valid JavaScript."
    return 1
  fi
  return 0
}

write_install_metadata() {
  local install_dir="$1" mode="$2" checksum="$3" rollback_dir="$4" git_head="$5" entries_file="$6"
  local nb
  nb="$(node_bin)" || return 1
  "${nb}" --no-warnings - "${install_dir}/.nextshield-install.json" "${mode}" "${checksum}" "${install_dir}/release.json" "${rollback_dir}" "${git_head}" "${entries_file}" <<'NODE'
const fs = require('fs');
const [metaPath, mode, checksum, releasePath, rollbackDir, gitHead, entriesFile] = process.argv.slice(2);
const release = JSON.parse(fs.readFileSync(releasePath, 'utf8'));
const appEntries = fs.readFileSync(entriesFile, 'utf8').split('\n').filter(Boolean);
const meta = {
  schemaVersion: 1,
  installMode: mode,
  installedAt: new Date().toISOString(),
  checksum: checksum || null,
  gitHead: gitHead || null,
  release: {
    version: release.version,
    commit: release.commit,
    builtAt: release.builtAt,
    tag: release.tag || null,
    arch: release.arch,
  },
  appEntries,
  rollbackDir: rollbackDir || null,
};
fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + '\n', { mode: 0o600 });
NODE
}

install_app() {
  local stage="${1:-}" install_dir="${2:-}" mode="${3:-artifact}" checksum="${4:-}" git_head="${5:-}"
  local nb
  if [ -z "${stage}" ] || [ -z "${install_dir}" ]; then
    ops_err "install-app requires --stage and --install-dir."
    return 1
  fi
  case "${mode}" in artifact|source) ;; *) ops_err "Invalid install mode: ${mode}"; return 1 ;; esac
  [ -d "${stage}" ] || { ops_err "Stage directory not found: ${stage}"; return 1; }
  mkdir -p "${install_dir}"
  stage="$(cd "${stage}" && pwd)"
  install_dir="$(cd "${install_dir}" && pwd)"
  if [ "${stage}" = "${install_dir}" ]; then
    ops_err "Stage directory must be separate from install directory."
    return 1
  fi
  verify_release_dir_internal "${stage}" "${mode}" || return 1

  local -a new_entries=() filtered=()
  local e
  while IFS= read -r e; do
    [ -n "${e}" ] || continue
    case "${e}" in
      .env|.env.*|data|backups|.nextshield-install.json|.nextshield-stage.*) continue ;;
      .git)
        if [ "${mode}" = "source" ] && [ ! -e "${install_dir}/.git" ]; then
          new_entries+=("${e}")
        fi
        continue
        ;;
      *)
        new_entries+=("${e}")
        ;;
    esac
  done < <(find "${stage}" -mindepth 1 -maxdepth 1 -printf '%f\n' | sort)
  if [ "${#new_entries[@]}" -eq 0 ]; then
    ops_err "Stage directory ${stage} has no deployable application entries."
    return 1
  fi

  local -a old_entries=()
  declare -A old_seen=()
  local prev_name=""
  add_old_entry() {
    local name="$1"
    case "${name}" in
      ''|.|..|.env|.env.*|data|backups|.git|.nextshield-install.json|.nextshield-stage.*) return 0 ;;
    esac
    if [ -z "${old_seen[${name}]:-}" ] && [ -e "${install_dir}/${name}" ]; then
      old_seen["${name}"]=1
      old_entries+=("${name}")
    fi
  }
  if [ -f "${install_dir}/.nextshield-install.json" ]; then
    while IFS= read -r prev_name; do
      [ -n "${prev_name}" ] && add_old_entry "${prev_name}"
    done < <("$(node_bin)" --no-warnings -e '
      const fs = require("fs");
      const m = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      for (const name of (m.appEntries || [])) console.log(name);
    ' "${install_dir}/.nextshield-install.json" 2>/dev/null || true)
  fi
  for prev_name in dist scripts node_modules package.json package-lock.json release.json README.md LICENSE src public index.html vite.config.ts tsconfig.json .gitignore .gitattributes .dockerignore Dockerfile docker-compose.yml .github; do
    add_old_entry "${prev_name}"
  done
  for e in "${new_entries[@]}"; do add_old_entry "${e}"; done

  local rollback_dir=""
  local -a moved_old=() moved_new=()
  if [ "${#old_entries[@]}" -gt 0 ]; then
    mkdir -p "${install_dir}/backups"
    rollback_dir="${install_dir}/backups/rollback-$(date +%Y%m%d-%H%M%S)-$$"
    mkdir -p "${rollback_dir}/app"
    chmod 700 "${rollback_dir}" "${rollback_dir}/app" 2>/dev/null || true
    if [ -f "${install_dir}/.nextshield-install.json" ]; then
      cp -p "${install_dir}/.nextshield-install.json" "${rollback_dir}/install.json"
    fi
    for e in "${old_entries[@]}"; do
      if mv "${install_dir}/${e}" "${rollback_dir}/app/${e}"; then
        moved_old+=("${e}")
      else
        ops_err "Failed to move existing ${e} into rollback directory; restoring."
        for moved in "${moved_old[@]}"; do
          mv "${rollback_dir}/app/${moved}" "${install_dir}/${moved}" 2>/dev/null || true
        done
        rm -rf "${rollback_dir}"
        return 1
      fi
    done
    if [ ! -f "${rollback_dir}/install.json" ]; then
      cat > "${rollback_dir}/install.json" <<EOF
{
  "schemaVersion": 1,
  "installMode": "${mode}",
  "installedAt": null,
  "checksum": null,
  "gitHead": null,
  "release": null,
  "appEntries": [],
  "rollbackDir": null
}
EOF
      chmod 600 "${rollback_dir}/install.json"
    fi
  fi

  local failed=0
  for e in "${new_entries[@]}"; do
    if mv "${stage}/${e}" "${install_dir}/${e}"; then
      moved_new+=("${e}")
    else
      ops_err "Failed to move new ${e} into ${install_dir}; rolling back."
      failed=1
      break
    fi
  done
  if [ "${failed}" -eq 1 ]; then
    for moved in "${moved_new[@]}"; do
      mv "${install_dir}/${moved}" "${stage}/${moved}" 2>/dev/null || true
    done
    for moved in "${moved_old[@]}"; do
      mv "${rollback_dir}/app/${moved}" "${install_dir}/${moved}" 2>/dev/null || true
    done
    rm -rf "${rollback_dir}"
    return 1
  fi

  local entries_file
  entries_file="$(mktemp)"
  printf '%s\n' "${new_entries[@]}" > "${entries_file}"
  if ! write_install_metadata "${install_dir}" "${mode}" "${checksum}" "${rollback_dir}" "${git_head}" "${entries_file}"; then
    rm -f "${entries_file}"
    ops_err "Failed to write install metadata; rolling back."
    for moved in "${moved_new[@]}"; do
      mv "${install_dir}/${moved}" "${stage}/${moved}" 2>/dev/null || true
    done
    for moved in "${moved_old[@]}"; do
      mv "${rollback_dir}/app/${moved}" "${install_dir}/${moved}" 2>/dev/null || true
    done
    rm -rf "${rollback_dir}"
    return 1
  fi
  rm -f "${entries_file}"
  printf '%s\n' "${rollback_dir}"
  return 0
}

rollback_app() {
  local install_dir="${1:-}" rollback_dir="${2:-}"
  if [ -z "${install_dir}" ] || [ -z "${rollback_dir}" ]; then
    ops_err "rollback-app requires --install-dir and --rollback-dir."
    return 1
  fi
  [ -d "${install_dir}" ] || { ops_err "Install directory not found: ${install_dir}"; return 1; }
  [ -d "${rollback_dir}/app" ] || { ops_err "Rollback snapshot not found: ${rollback_dir}/app"; return 1; }
  install_dir="$(cd "${install_dir}" && pwd)"
  rollback_dir="$(cd "${rollback_dir}" && pwd)"

  local -a current_entries=() old_entries=() moved_current=() moved_old=()
  local e nb
  nb="$(node_bin)" || return 1
  if [ -f "${install_dir}/.nextshield-install.json" ]; then
    while IFS= read -r e; do
      [ -n "${e}" ] && current_entries+=("${e}")
    done < <("${nb}" --no-warnings -e '
      const fs = require("fs");
      const m = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      for (const name of (m.appEntries || [])) console.log(name);
    ' "${install_dir}/.nextshield-install.json" 2>/dev/null || true)
  fi
  while IFS= read -r e; do
    [ -n "${e}" ] || continue
    old_entries+=("${e}")
    case " ${current_entries[*]} " in *" ${e} "*) ;; *) current_entries+=("${e}") ;; esac
  done < <(find "${rollback_dir}/app" -mindepth 1 -maxdepth 1 -printf '%f\n' | sort)
  if [ "${#old_entries[@]}" -eq 0 ]; then
    ops_err "Rollback snapshot contains no application files: ${rollback_dir}/app"
    return 1
  fi

  local failed_dir="${rollback_dir}/failed-app-$(date +%Y%m%d-%H%M%S)-$$"
  mkdir -p "${failed_dir}"
  chmod 700 "${failed_dir}" 2>/dev/null || true
  for e in "${current_entries[@]}"; do
    case "${e}" in
      ''|.|..|.env|.env.*|data|backups|.git|.nextshield-install.json|.nextshield-stage.*) continue ;;
    esac
    if [ -e "${install_dir}/${e}" ]; then
      if mv "${install_dir}/${e}" "${failed_dir}/${e}"; then
        moved_current+=("${e}")
      else
        ops_err "Failed to move current ${e} aside during rollback."
        for moved in "${moved_current[@]}"; do
          mv "${failed_dir}/${moved}" "${install_dir}/${moved}" 2>/dev/null || true
        done
        rmdir "${failed_dir}" 2>/dev/null || true
        return 1
      fi
    fi
  done
  for e in "${old_entries[@]}"; do
    if mv "${rollback_dir}/app/${e}" "${install_dir}/${e}"; then
      moved_old+=("${e}")
    else
      ops_err "Failed to restore ${e} from rollback snapshot."
      for moved in "${moved_old[@]}"; do mv "${install_dir}/${moved}" "${rollback_dir}/app/${moved}" 2>/dev/null || true; done
      for moved in "${moved_current[@]}"; do mv "${failed_dir}/${moved}" "${install_dir}/${moved}" 2>/dev/null || true; done
      return 1
    fi
  done
  if [ -f "${rollback_dir}/install.json" ]; then
    cp -p "${rollback_dir}/install.json" "${install_dir}/.nextshield-install.json"
  elif [ -f "${install_dir}/release.json" ]; then
    local entries_file
    entries_file="$(mktemp)"
    printf '%s\n' "${old_entries[@]}" > "${entries_file}"
    write_install_metadata "${install_dir}" "source" "" "" "" "${entries_file}" || true
    rm -f "${entries_file}"
  fi
  chmod 600 "${install_dir}/.nextshield-install.json" 2>/dev/null || true
  rmdir "${rollback_dir}/app" 2>/dev/null || true
  ops_ok "Rolled back application files from ${rollback_dir} (displaced version kept in ${failed_dir})."
  if [ -f "${install_dir}/release.json" ]; then
    printf '%s\n' "$(release_field "${install_dir}" version || true)"
  fi
  return 0
}

# ------------------------------------------------------------------------------
# Memory/disk preflight helpers (used by update-panel and source builds)
# ------------------------------------------------------------------------------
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
  # Docker/container cgroup v2: finite memory.max implies swap.max applies to this host/container.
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
    ops_err "Unable to determine free disk space for ${label} at ${path}."
    return 1
  fi
  if [ "${avail}" -lt "${min_mb}" ]; then
    ops_err "Insufficient free disk space for ${label}: ${avail} MB available, at least ${min_mb} MB required at ${path}."
    return 1
  fi
  return 0
}

# Ensures enough effective memory / swap for a source build. Echoes the heap limit in MB.
ensure_source_build_ready() {
  local target_path="$1"
  local min_disk_mb="${2:-2048}"
  local ram swap total avail required_before
  ram="$(effective_ram_mb)"
  swap="$(swap_total_mb)"
  total=$((ram + swap))
  if [ "${ram}" -lt 256 ]; then
    ops_err "Detected only ${ram} MB RAM. Use a prebuilt release artifact (requires >= 256 MB RAM) or a host with more memory."
    return 1
  fi
  if [ "${ram}" -lt 1024 ] && [ "${swap}" -eq 0 ]; then
    [ -f /swapfile ] || required_before=$((min_disk_mb + 1024))
    avail="$(available_disk_mb "${target_path}" || echo 0)"
    if [ ! -f /swapfile ] && [ "${avail}" -lt "${required_before}" ]; then
      ops_err "Source build needs ${required_before} MB free disk (${min_disk_mb} MB build + 1024 MB swap); only ${avail} MB available."
      ops_err "Use the prebuilt release artifact or free disk space."
      return 1
    fi
    if [ ! -f /swapfile ]; then
      ops_info "Low-memory host detected (${ram} MB RAM); creating 1 GB swapfile for the source build."
      if ! fallocate -l 1G /swapfile 2>/dev/null; then
        dd if=/dev/zero of=/swapfile bs=1M count=1024 status=none
      fi
      chmod 600 /swapfile
      mkswap /swapfile >/dev/null 2>&1 || true
      if ! swapon /swapfile 2>/dev/null; then
        ops_warn "Could not enable swapfile (container or restricted kernel?); continuing with available memory."
        rm -f /swapfile
      else
        grep -q '^/swapfile ' /etc/fstab 2>/dev/null || echo '/swapfile none swap sw 0 0' >> /etc/fstab
        swap="$(swap_total_mb)"
        total=$((ram + swap))
      fi
    else
      grep -q '^/swapfile ' /etc/fstab 2>/dev/null || true
      swap="$(swap_total_mb)"
      total=$((ram + swap))
    fi
  fi
  if [ "${total}" -lt 1024 ]; then
    ops_err "Source build needs at least 1024 MB total memory (RAM + swap); detected ${ram} MB RAM + ${swap} MB swap."
    ops_err "Use the prebuilt release artifact or configure at least 1 GB swap."
    return 1
  fi
  check_disk_space "${target_path}" "${min_disk_mb}" "source build" || return 1
  if [ "${total}" -lt 2048 ]; then
    echo "512"
  else
    echo "1024"
  fi
  return 0
}

# ------------------------------------------------------------------------------
# Release download / staging
# ------------------------------------------------------------------------------
normalize_arch() {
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

download_url() {
  local url="$1" dest="$2"
  if [ -f "${url}" ]; then
    cp -f "${url}" "${dest}"
  else
    curl -fsSL --retry 2 --connect-timeout 15 --max-time 600 -o "${dest}" "${url}"
  fi
}

prepare_artifact_stage() {
  # Args: STAGE REPO_URL. Sets globals RELEASE_CHECKSUM_VALUE, RELEASE_TAG_VALUE.
  # Returns 0 on success, 1 when auto mode may fall back to source build, 2 on hard failure.
  local stage="$1" repo_url="${2:-https://github.com/armindev3027/nextshield-ssh.git}"
  local use_release="${NEXTSHIELD_USE_RELEASE:-auto}"
  local arch artifact_url="" sum_url="" tag="" explicit=0 artifact_file="" tmpdir nb expected actual
  arch="$(normalize_arch)"
  nb="$(node_bin)" || return 2
  tmpdir="$(mktemp -d)"
  chmod 700 "${tmpdir}"
  cleanup_tmp() { rm -rf "${tmpdir}"; }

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
    slug="$(github_slug_from_url "${repo_url}" || true)"
    if [ -z "${slug}" ]; then
      ops_warn "Repository URL is not a GitHub repository; prebuilt release lookup skipped."
      cleanup_tmp
      if [ "${use_release}" = "always" ]; then return 2; fi
      return 1
    fi
    local api_json="${tmpdir}/latest.json"
    if ! curl -fsSL --connect-timeout 15 --max-time 30 -o "${api_json}" "https://api.github.com/repos/${slug}/releases/latest" 2>/dev/null; then
      ops_info "No published GitHub release artifact available for ${slug}; will use source build."
      cleanup_tmp
      if [ "${use_release}" = "always" ]; then
        ops_err "NEXTSHIELD_USE_RELEASE=always but latest release could not be fetched."
        return 2
      fi
      return 1
    fi
    local resolved
    resolved="$("${nb}" --no-warnings - "${api_json}" "${arch}" <<'NODE' || true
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
      ops_info "Latest GitHub release has no artifact for linux/${arch}; will use source build."
      cleanup_tmp
      if [ "${use_release}" = "always" ]; then
        ops_err "NEXTSHIELD_USE_RELEASE=always but no linux/${arch} release asset was found."
        return 2
      fi
      return 1
    fi
    IFS=$'\t' read -r artifact_url sum_url tag <<< "${resolved}"
  fi

  if [ -n "${artifact_url}" ]; then
    artifact_file="${tmpdir}/release.tar.gz"
    if ! download_url "${artifact_url}" "${artifact_file}" 2>"${tmpdir}/download.err"; then
      if [ "${explicit}" -eq 1 ] || [ "${use_release}" = "always" ]; then
        ops_err "Failed to download release artifact from ${artifact_url}: $(cat "${tmpdir}/download.err" 2>/dev/null || true)"
        cleanup_tmp
        return 2
      fi
      ops_info "Release artifact download failed; will use source build."
      cleanup_tmp
      return 1
    fi
    if [ -n "${tag}" ] && [ -z "${NEXTSHIELD_RELEASE_TAG:-}" ]; then :; fi
  else
    local slug
    slug="$(github_slug_from_url "${repo_url}" || true)"
    if [ -z "${slug}" ]; then
      ops_err "Cannot build release URL: repository is not on GitHub."
      cleanup_tmp
      return 2
    fi
    local name="nextshield-ssh-${tag}-linux-${arch}.tar.gz"
    artifact_url="https://github.com/${slug}/releases/download/${tag}/${name}"
    sum_url="https://github.com/${slug}/releases/download/${tag}/${name}.sha256"
    artifact_file="${tmpdir}/release.tar.gz"
    if ! download_url "${artifact_url}" "${artifact_file}" 2>"${tmpdir}/download.err"; then
      ops_err "Failed to download release artifact ${artifact_url}: $(cat "${tmpdir}/download.err" 2>/dev/null || true)"
      cleanup_tmp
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
      if ! download_url "${source_sum_url}" "${sum_file}" 2>/dev/null; then
        ops_err "Release checksum file could not be downloaded for ${artifact_url}."
        cleanup_tmp
        if [ "${explicit}" -eq 1 ] || [ "${use_release}" = "always" ]; then return 2; fi
        return 1
      fi
    fi
    if [ ! -s "${sum_file}" ]; then
      ops_err "Release checksum is missing; refusing unverified artifact."
      cleanup_tmp
      if [ "${explicit}" -eq 1 ] || [ "${use_release}" = "always" ]; then return 2; fi
      return 1
    fi
    expected="$(awk '{ print $1 }' "${sum_file}" | head -n 1 | tr -d '\r')"
  fi
  expected="$(printf '%s' "${expected}" | tr -d '[:space:]')"
  if ! [[ "${expected}" =~ ^[0-9a-fA-F]{64}$ ]]; then
    ops_err "Release checksum is not a valid SHA-256 hex digest: ${expected:-<empty>}"
    cleanup_tmp
    return 2
  fi
  actual="$(sha256sum "${artifact_file}" | awk '{ print $1 }')"
  expected="$(printf '%s' "${expected}" | tr 'A-F' 'a-f')"
  if [ "${actual}" != "${expected}" ]; then
    ops_err "Release artifact integrity check FAILED (expected ${expected}, got ${actual})."
    ops_err "Refusing to install an artifact that does not match its SHA-256 checksum."
    cleanup_tmp
    return 2
  fi

  if ! tar -tzf "${artifact_file}" > "${tmpdir}/entries.txt" 2>/dev/null; then
    ops_err "Release artifact is not a valid tar.gz archive."
    cleanup_tmp
    return 2
  fi
  if grep -Eq '(^/|(^|/)\.\.(/|$))' "${tmpdir}/entries.txt"; then
    ops_err "Release artifact contains unsafe absolute or parent-traversal paths."
    cleanup_tmp
    return 2
  fi
  if ! tar -tvzf "${artifact_file}" > "${tmpdir}/verbose.txt" 2>/dev/null; then
    ops_err "Release artifact listing failed."
    cleanup_tmp
    return 2
  fi
  if grep -Eq '^l.* -> (/|\.\./\.\.)' "${tmpdir}/verbose.txt"; then
    ops_err "Release artifact contains unsafe symlink targets."
    cleanup_tmp
    return 2
  fi
  if ! tar --no-same-owner -xzf "${artifact_file}" -C "${stage}"; then
    ops_err "Failed to extract release artifact."
    cleanup_tmp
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
  if ! verify_release_dir_internal "${stage}" artifact "${expect_args[@]}"; then
    ops_err "Release artifact failed compatibility validation and was not installed."
    cleanup_tmp
    return 2
  fi
  RELEASE_CHECKSUM_VALUE="${actual}"
  RELEASE_TAG_VALUE="${tag}"
  cleanup_tmp
  return 0
}

prepare_source_update_stage() {
  # Args: INSTALL_DIR STAGE. Sets globals SOURCE_GIT_TARGET, SOURCE_OLD_GIT_HEAD.
  local install_dir="$1" stage="$2"
  local target ref branch current_head nb
  if ! git -C "${install_dir}" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    ops_err "${install_dir} is not a git checkout and no prebuilt release artifact is available."
    ops_err "Provide NEXTSHIELD_RELEASE_URL / NEXTSHIELD_RELEASE_ARTIFACT or reinstall with install-panel.sh."
    return 1
  fi
  if [ -n "$(git -C "${install_dir}" status --porcelain --untracked-files=no 2>/dev/null || true)" ]; then
    ops_err "Tracked files in ${install_dir} have local modifications:"
    git -C "${install_dir}" status --short --untracked-files=no >&2 || true
    ops_err "Commit, stash, or revert them before running 'nextshield update'."
    return 1
  fi
  git -C "${install_dir}" fetch --tags --prune origin >&2 || { ops_err "git fetch failed."; return 1; }
  current_head="$(git -C "${install_dir}" rev-parse HEAD 2>/dev/null || true)"
  if [ -n "${NEXTSHIELD_UPDATE_REF:-}" ]; then
    target="$(git -C "${install_dir}" rev-parse "${NEXTSHIELD_UPDATE_REF}^{commit}" 2>/dev/null || true)"
  else
    ref="$(git -C "${install_dir}" rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null || true)"
    if [ -z "${ref}" ]; then
      branch="$(git -C "${install_dir}" symbolic-ref --short HEAD 2>/dev/null || true)"
      for candidate in "origin/${branch}" origin/main origin/master; do
        if git -C "${install_dir}" rev-parse --verify "${candidate}^{commit}" >/dev/null 2>&1; then
          ref="${candidate}"
          break
        fi
      done
    fi
    if [ -z "${ref}" ]; then
      ops_err "Could not determine an upstream branch for source update. Set NEXTSHIELD_UPDATE_REF."
      return 1
    fi
    target="$(git -C "${install_dir}" rev-parse "${ref}^{commit}" 2>/dev/null || true)"
  fi
  if [ -z "${target}" ]; then
    ops_err "Could not resolve target update commit in ${install_dir}."
    return 1
  fi
  if [ "${target}" = "${current_head}" ]; then
    SOURCE_GIT_TARGET="${target}"
    SOURCE_OLD_GIT_HEAD="${current_head}"
    SOURCE_NOOP=1
    return 0
  fi
  if ! git -C "${install_dir}" show "${target}:package.json" 2>/dev/null | node --no-warnings -e '
    const fs = require("fs");
    const text = fs.readFileSync(0, "utf8");
    const pkg = JSON.parse(text);
    if (pkg.name !== "nextshield-ssh") process.exit(1);
  '; then
    ops_err "Target commit ${target} does not look like the nextshield-ssh project; refusing source update."
    return 1
  fi
  for required in server.ts scripts/setup-node.sh scripts/install-panel.sh src/backend/app.ts; do
    if ! git -C "${install_dir}" cat-file -e "${target}:${required}" 2>/dev/null; then
      ops_err "Target commit ${target} is missing required project file ${required}."
      return 1
    fi
  done
  if ! git -C "${install_dir}" archive "${target}" | tar -x -C "${stage}"; then
    ops_err "Failed to extract target source commit ${target}."
    return 1
  fi
  SOURCE_GIT_TARGET="${target}"
  SOURCE_OLD_GIT_HEAD="${current_head}"
  SOURCE_NOOP=0
  return 0
}

build_source_stage() {
  local stage="$1" commit="$2" git_dir="${3:-}" heap_mb nb
  nb="$(node_bin)" || return 1
  heap_mb="${SOURCE_BUILD_HEAP_MB:-512}"
  (
    cd "${stage}" || exit 1
    export NODE_OPTIONS="--max-old-space-size=${heap_mb}"
    if [ -f package-lock.json ]; then
      npm ci --no-audit --no-fund || exit 1
    else
      npm install --no-audit --no-fund || exit 1
    fi
    npm run build
  ) || return 1
  prune_stage_test_fixtures() {
    local stage="$1"
    # ssh2's npm package ships test fixtures with sample private keys; never deploy them.
    rm -rf "${stage}/node_modules/ssh2/test"
  }
  prune_stage_test_fixtures "${stage}" || return 1
  if [ -n "${git_dir}" ] && [ -d "${git_dir}/.git" ] && [ "${commit}" = "local" ]; then
    commit="$(git -C "${git_dir}" rev-parse HEAD 2>/dev/null || echo local)"
  fi
  NODE_NO_WARNINGS=1 "${nb}" --no-warnings "${stage}/scripts/release-tools.mjs" metadata --out "${stage}/release.json" --commit "${commit}" --platform linux --arch "$(normalize_arch)" >/dev/null || return 1
  return 0
}

# ------------------------------------------------------------------------------
# Health check with bounded retries
# ------------------------------------------------------------------------------
wait_health() {
  local port="${1:-3000}" retries="${2:-${DEFAULT_HEALTH_RETRIES}}" interval="${3:-${DEFAULT_HEALTH_INTERVAL}}" i=1
  if ! [[ "${retries}" =~ ^[0-9]+$ ]] || [ "${retries}" -lt 1 ]; then retries=60; fi
  if ! [[ "${interval}" =~ ^[0-9]+$ ]] || [ "${interval}" -lt 1 ]; then interval=2; fi
  while [ "${i}" -le "${retries}" ]; do
    if curl -fsS --max-time 5 "http://127.0.0.1:${port}/api/auth/status" 2>/dev/null | grep -q '"needsBootstrap"'; then
      return 0
    fi
    if [ "${i}" -eq 1 ] || [ $((i % 5)) -eq 0 ]; then
      ops_info "Waiting for panel health on 127.0.0.1:${port} (attempt ${i}/${retries})..."
    fi
    sleep "${interval}"
    i=$((i + 1))
  done
  return 1
}

hash_if_exists() {
  local file="$1"
  if [ -f "${file}" ]; then sha256sum "${file}" | awk '{ print $1 }'; else printf 'absent\n'; fi
}

# ------------------------------------------------------------------------------
# Update / rollback orchestration
# ------------------------------------------------------------------------------
update_panel() {
  local install_dir="" port="3000"
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --install-dir) install_dir="${2:?Missing value for --install-dir}"; shift 2 ;;
      --port) port="${2:?Missing value for --port}"; shift 2 ;;
      *) ops_err "Unknown update-panel argument: $1"; return 2 ;;
    esac
  done
  [ -n "${install_dir}" ] || { ops_err "--install-dir is required."; return 2; }
  install_dir="$(cd "${install_dir}" && pwd)"
  local nb stage="" mode="" checksum="" git_head="" old_git_head="" source_target="" rollback_dir="" backup_file=""
  local env_hash_before vault_hash_before db_hash_before="" noop=0 rc=0
  nb="$(node_bin)" || return 1
  validate_node_runtime "${nb}" || return 1
  [ -f "${install_dir}/dist/server.cjs" ] || { ops_err "Existing application bundle not found at ${install_dir}/dist/server.cjs."; return 1; }
  check_disk_space "${install_dir}" "${NEXTSHIELD_MIN_DISK_MB:-512}" "panel update" || return 1
  env_hash_before="$(hash_if_exists "${install_dir}/.env")"
  vault_hash_before="$(hash_if_exists "${install_dir}/data/.vault_secret")"

  stage="$(mktemp -d "${install_dir}/.nextshield-stage.XXXXXX")"
  chmod 700 "${stage}"
  cleanup_stage() { [ -n "${stage}" ] && rm -rf "${stage}"; stage=""; }

  mode=""
  if [ "${NEXTSHIELD_USE_RELEASE:-auto}" != "never" ]; then
    set +e
    prepare_artifact_stage "${stage}" "${NEXTSHIELD_REPO_URL:-${NEXUS_REPO_URL:-https://github.com/armindev3027/nextshield-ssh.git}}"
    rc=$?
    set -e
    if [ "${rc}" -eq 0 ]; then
      mode="artifact"
      checksum="${RELEASE_CHECKSUM_VALUE}"
    elif [ "${rc}" -eq 2 ]; then
      cleanup_stage
      return 1
    else
      mode="source"
      cleanup_stage
      stage="$(mktemp -d "${install_dir}/.nextshield-stage.XXXXXX")"
      chmod 700 "${stage}"
    fi
  else
    mode="source"
  fi

  if [ "${mode}" = "source" ]; then
    local heap
    heap="$(ensure_source_build_ready "${install_dir}" "${NEXTSHIELD_SOURCE_MIN_DISK_MB:-2048}")" || { cleanup_stage; return 1; }
    SOURCE_BUILD_HEAP_MB="${NEXTSHIELD_BUILD_HEAP_MB:-${heap}}"
    prepare_source_update_stage "${install_dir}" "${stage}" || { cleanup_stage; return 1; }
    if [ "${SOURCE_NOOP:-0}" = "1" ]; then
      cleanup_stage
      ops_ok "Source checkout is already at ${SOURCE_GIT_TARGET:-current HEAD}; no rebuild is required."
      return 0
    fi
    source_target="${SOURCE_GIT_TARGET}"
    old_git_head="${SOURCE_OLD_GIT_HEAD}"
    ops_info "Building staged source release at ${source_target} (heap limit ${SOURCE_BUILD_HEAP_MB} MB)..."
    if ! build_source_stage "${stage}" "${source_target}" "${install_dir}"; then
      cleanup_stage
      ops_err "Source build failed; current installation was not modified."
      return 1
    fi
    if ! verify_release_dir_internal "${stage}" source; then
      cleanup_stage
      ops_err "Built source release failed validation; current installation was not modified."
      return 1
    fi
    git_head="${source_target}"
  else
    ops_info "Staged prebuilt release artifact (checksum ${checksum:0:12}...); validating..."
    if ! verify_release_dir_internal "${stage}" artifact; then
      cleanup_stage
      return 1
    fi
  fi

  local new_version new_commit
  new_version="$(release_field "${stage}" version || echo unknown)"
  new_commit="$(release_field "${stage}" commit || echo unknown)"

  local db_file="${install_dir}/data/database.sqlite"
  if [ ! -f "${db_file}" ]; then
    cleanup_stage
    ops_err "Database file not found at ${db_file}; refusing to update an incomplete installation."
    return 1
  fi
  ops_info "Creating mandatory verified pre-update SQLite backup..."
  if ! backup_file="$(backup_sqlite "${db_file}" "${install_dir}/backups" "${NEXTSHIELD_BACKUP_RETENTION:-14}")"; then
    cleanup_stage
    ops_err "Pre-update backup failed. Update aborted; existing installation was not modified."
    return 1
  fi
  ops_ok "Pre-update backup verified: ${backup_file}"
  db_hash_before="$(hash_if_exists "${db_file}")"

  local was_active=0
  if systemctl is-active --quiet nexus-panel 2>/dev/null; then was_active=1; fi
  ops_info "Stopping nexus-panel for atomic release switch..."
  if ! systemctl stop nexus-panel 2>/dev/null; then
    cleanup_stage
    ops_err "Failed to stop nexus-panel; update aborted before switching files."
    return 1
  fi

  set +e
  rollback_dir="$(install_app "${stage}" "${install_dir}" "${mode}" "${checksum}" "${git_head}")"
  rc=$?
  set -e
  if [ "${rc}" -ne 0 ]; then
    cleanup_stage
    ops_warn "Release activation failed; restoring previous service state."
    if [ "${was_active}" -eq 1 ]; then systemctl start nexus-panel 2>/dev/null || true; fi
    ops_err "Update failed before switching to the new version."
    return 1
  fi

  local failed_update=0
  if [ "$(hash_if_exists "${install_dir}/.env")" != "${env_hash_before}" ] || [ "$(hash_if_exists "${install_dir}/data/.vault_secret")" != "${vault_hash_before}" ]; then
    ops_err "Environment or vault data changed during release switch; rolling back."
    failed_update=1
  fi
  if [ "${failed_update}" -eq 0 ] && [ "${mode}" = "source" ] && [ -n "${git_head}" ]; then
    if ! git -C "${install_dir}" reset --hard "${git_head}" >/dev/null 2>&1; then
      ops_err "Failed to align git checkout with staged source release; rolling back."
      failed_update=1
    fi
  fi
  if [ "${failed_update}" -eq 0 ]; then
    ops_info "Starting nexus-panel and waiting for health..."
    if ! systemctl start nexus-panel 2>/dev/null || ! wait_health "${port}"; then
      ops_err "New release failed health check; rolling back automatically."
      failed_update=1
    fi
  fi

  if [ "${failed_update}" -eq 1 ]; then
    systemctl stop nexus-panel 2>/dev/null || true
    if [ -n "${rollback_dir}" ] && [ -d "${rollback_dir}/app" ]; then
      rollback_app "${install_dir}" "${rollback_dir}" >/dev/null || ops_err "Rollback file restore reported an error."
    fi
    if [ "${mode}" = "source" ] && [ -n "${old_git_head}" ]; then
      git -C "${install_dir}" reset --hard "${old_git_head}" >/dev/null 2>&1 || true
    fi
    if [ "${was_active}" -eq 1 ]; then
      systemctl start nexus-panel 2>/dev/null || true
      if wait_health "${port}" 30 "${DEFAULT_HEALTH_INTERVAL}"; then
        ops_warn "Previous release restored and healthy."
      else
        ops_warn "Previous release restored but health check did not pass yet. Check: nextshield logs"
      fi
    fi
    cleanup_stage
    ops_err "Update failed and was rolled back. Database backup: ${backup_file}"
    return 1
  fi

  cleanup_stage
  local rollback_note="${rollback_dir:-none}"
  ops_ok "Updated NextShield SSH to ${new_version} (${new_commit:0:12}) via ${mode}."
  printf 'backup=%s\nrollback=%s\nmode=%s\nversion=%s\ncommit=%s\n' "${backup_file}" "${rollback_note}" "${mode}" "${new_version}" "${new_commit}"
  return 0
}

rollback_panel() {
  local install_dir="" port="3000" rollback_dir=""
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --install-dir) install_dir="${2:?Missing value for --install-dir}"; shift 2 ;;
      --port) port="${2:?Missing value for --port}"; shift 2 ;;
      --rollback-dir) rollback_dir="${2:?Missing value for --rollback-dir}"; shift 2 ;;
      *) ops_err "Unknown rollback-panel argument: $1"; return 2 ;;
    esac
  done
  [ -n "${install_dir}" ] || { ops_err "--install-dir is required."; return 2; }
  install_dir="$(cd "${install_dir}" && pwd)"
  local nb
  nb="$(node_bin)" || return 1
  validate_node_runtime "${nb}" || return 1
  check_disk_space "${install_dir}" "${NEXTSHIELD_MIN_DISK_MB:-512}" "panel rollback" || return 1
  if [ -z "${rollback_dir}" ]; then
    rollback_dir="$(meta_field "${install_dir}" rollbackDir 2>/dev/null || true)"
  fi
  if [ -z "${rollback_dir}" ] || [ ! -d "${rollback_dir}/app" ]; then
    ops_err "No rollback snapshot is available for ${install_dir}."
    return 1
  fi
  local db_file="${install_dir}/data/database.sqlite"
  if [ ! -f "${db_file}" ]; then
    ops_err "Database file not found at ${db_file}; refusing to roll back."
    return 1
  fi
  local backup_file
  ops_info "Creating verified pre-rollback SQLite backup..."
  if ! backup_file="$(backup_sqlite "${db_file}" "${install_dir}/backups" "${NEXTSHIELD_BACKUP_RETENTION:-14}")"; then
    ops_err "Pre-rollback backup failed. Rollback aborted; existing installation was not modified."
    return 1
  fi
  ops_ok "Pre-rollback backup verified: ${backup_file}"

  local was_active=0
  if systemctl is-active --quiet nexus-panel 2>/dev/null; then was_active=1; fi
  systemctl stop nexus-panel 2>/dev/null || true
  local git_head=""
  git_head="$(meta_field "${rollback_dir}" gitHead 2>/dev/null || true)"
  # Read old metadata from rollback dir before restore.
  if [ -f "${rollback_dir}/install.json" ]; then
    git_head="$(node --no-warnings -e '
      const fs = require("fs");
      try { const m = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); process.stdout.write(m.gitHead || ""); } catch {}
    ' "${rollback_dir}/install.json" 2>/dev/null || true)"
  fi
  if ! rollback_app "${install_dir}" "${rollback_dir}" >/dev/null; then
    ops_err "Rollback file restore failed."
    if [ "${was_active}" -eq 1 ]; then systemctl start nexus-panel 2>/dev/null || true; fi
    return 1
  fi
  if [ -n "${git_head}" ] && git -C "${install_dir}" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    git -C "${install_dir}" reset --hard "${git_head}" >/dev/null 2>&1 || ops_warn "Could not reset git checkout to ${git_head}; application files were restored."
  fi
  systemctl start nexus-panel 2>/dev/null || true
  if ! wait_health "${port}"; then
    ops_err "Rolled back files, but the panel did not pass health check. Check: nextshield logs"
    return 1
  fi
  local old_version
  old_version="$(release_field "${install_dir}" version || echo unknown)"
  ops_ok "Rolled back successfully to ${old_version}. Pre-rollback backup: ${backup_file}"
  return 0
}

# ------------------------------------------------------------------------------
# Uninstall safety: verified backup bundle
# ------------------------------------------------------------------------------
create_uninstall_backup() {
  local install_dir="" out_parent="/root" ts out tmpout
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --install-dir) install_dir="${2:?Missing value for --install-dir}"; shift 2 ;;
      --out-parent) out_parent="${2:?Missing value for --out-parent}"; shift 2 ;;
      *) ops_err "Unknown create-uninstall-bundle argument: $1"; return 2 ;;
    esac
  done
  [ -n "${install_dir}" ] || { ops_err "--install-dir is required."; return 2; }
  install_dir="$(cd "${install_dir}" && pwd)"
  ts="$(date +%Y%m%d-%H%M%S)"
  out="${out_parent}/nextshield-uninstall-backup-${ts}"
  local n=1
  while [ -e "${out}" ]; do out="${out_parent}/nextshield-uninstall-backup-${ts}-${n}"; n=$((n + 1)); done
  mkdir -p "${out}/config" "${out}/data" "${out}/db" "${out}/etc"
  chmod 700 "${out}" "${out}/config" "${out}/data" "${out}/db" "${out}/etc"

  local db="${install_dir}/data/database.sqlite"
  local snapshot="" db_note="No SQLite database was present at backup time."
  if [ -f "${db}" ]; then
    if ! snapshot="$(backup_sqlite "${db}" "${out}/db" 9999)"; then
      ops_err "Verified SQLite backup failed; uninstall aborted before removing anything."
      rm -rf "${out}"
      return 1
    fi
    if ! mv -f "${snapshot}" "${out}/data/database.sqlite"; then
      ops_err "Failed to place verified SQLite snapshot in backup bundle."
      rm -rf "${out}"
      return 1
    fi
    chmod 600 "${out}/data/database.sqlite"
    rmdir "${out}/db" 2>/dev/null || true
    db_note="Verified SQLite snapshot stored at data/database.sqlite (PRAGMA integrity_check = ok)."
  else
    rmdir "${out}/db" 2>/dev/null || true
  fi

  if [ -d "${install_dir}/data" ]; then
    while IFS= read -r -d '' f; do
      local base="${f##*/}"
      case "${base}" in
        database.sqlite|database.sqlite-wal|database.sqlite-shm|database.sqlite-journal) continue ;;
      esac
      cp -p "${f}" "${out}/data/${base}" || { ops_err "Failed to copy data file ${base}."; rm -rf "${out}"; return 1; }
      chmod 600 "${out}/data/${base}" 2>/dev/null || true
    done < <(find "${install_dir}/data" -maxdepth 1 -type f -print0 2>/dev/null)
  fi
  if [ -f "${install_dir}/.env" ]; then
    cp -p "${install_dir}/.env" "${out}/config/.env" || { ops_err "Failed to copy .env."; rm -rf "${out}"; return 1; }
    chmod 600 "${out}/config/.env"
  fi
  if [ -d "${install_dir}/backups" ]; then
    if ! cp -a "${install_dir}/backups" "${out}/backups"; then
      ops_err "Failed to copy existing backups directory into backup bundle."
      rm -rf "${out}"
      return 1
    fi
  fi
  if [ -f "${install_dir}/release.json" ]; then
    cp -p "${install_dir}/release.json" "${out}/config/release.json" 2>/dev/null || true
  fi
  if [ -f "${install_dir}/.nextshield-install.json" ]; then
    cp -p "${install_dir}/.nextshield-install.json" "${out}/config/install.json" 2>/dev/null || true
  fi

  # Copy NextShield-owned /etc config paths (whole paths, no secrets printed).
  local path rel dest
  for path in \
    /etc/nexus-panel \
    /etc/ssh/sshd_config.d/99-nexus.conf \
    /etc/ssh/sshd_config.d/98-nexus-security.conf \
    /etc/systemd/system/ssh.socket.d/99-nextshield.conf \
    /etc/systemd/system/ssh.socket.d/zz-nextshield.conf \
    /etc/systemd/system/ssh.socket.d/override.conf \
    /etc/systemd/system/nexus-panel.service \
    /etc/systemd/system/nexus-agent.service \
    /etc/systemd/system/nexus-ws.service \
    /etc/systemd/system/badvpn.service \
    /etc/systemd/system/nexus-firewall.service \
    /etc/systemd/system/dropbear.service.d/99-nextshield.conf \
    /etc/default/dropbear \
    /etc/dropbear/dropbear.conf \
    /etc/stunnel/stunnel.conf \
    /etc/stunnel/nexus.pem \
    /etc/fail2ban/jail.d/99-nextshield.conf \
    /etc/fail2ban/filter.d/nexus-ws.conf \
    /etc/fail2ban/filter.d/nexus-stunnel.conf \
    /etc/sysctl.d/99-nexus-bbr.conf \
    /etc/caddy/conf.d/nextshield.caddy \
    /usr/local/bin/nexus-ws-proxy.py \
    /usr/local/bin/nexus-agent.py \
    /usr/local/bin/nexus-firewall-restore.sh \
    /usr/local/bin/nextshield \
    /usr/local/bin/nextshield-node; do
    [ -e "${path}" ] || continue
    dest="${out}${path}"
    mkdir -p "$(dirname "${dest}")"
    cp -a "${path}" "${dest}" 2>/dev/null || true
  done

  local version="unknown"
  if [ -f "${install_dir}/release.json" ]; then
    version="$(release_field "${install_dir}" version 2>/dev/null || echo unknown)"
  fi
  local vpn_users=""
  if [ -d /etc/nexus-panel/limits ]; then
    vpn_users="$(find /etc/nexus-panel/limits -maxdepth 1 -type f -name '*.json' -printf '%f\n' 2>/dev/null | sed 's/\.json$//' | sort | tr '\n' ' ' || true)"
  fi
  cat > "${out}/MANIFEST.txt" <<EOF
NextShield SSH pre-uninstall backup
Created: $(date -u +%Y-%m-%dT%H:%M:%SZ)
Install directory: ${install_dir}
Release version: ${version}
${db_note}

Contents:
- data/database.sqlite: verified hot SQLite snapshot (all panel tables, including admin password hashes, encrypted credentials, users, servers, groups, plans, settings, logs; encrypted values still require .env VAULT_SECRET / data/.vault_secret)
- data/.vault_secret and other runtime data files from ${install_dir}/data (permissions restricted to 600)
- config/.env: environment configuration including VAULT_SECRET (secret; keep private)
- config/release.json and config/install.json: release metadata
- backups/: existing ${install_dir}/backups directory (SQLite snapshots and rollback app snapshots)
- etc/nexus-panel, /etc NextShield-owned drop-ins, and usr/local/bin helper scripts: copies of configuration present at backup time
- SHA256SUMS: checksums of every file in this bundle

Retained VPN operating-system users (NOT deleted automatically): ${vpn_users:-none detected}
Unrelated services/configs (OpenSSH itself, Caddy main Caddyfile, SoftEther, other apps) are not modified by NextShield uninstall.
EOF
  chmod 600 "${out}/MANIFEST.txt"
  ( cd "${out}" && find . -type f ! -name 'SHA256SUMS' -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS )
  chmod 600 "${out}/SHA256SUMS"
  if ! ( cd "${out}" && sha256sum -c SHA256SUMS >/dev/null 2>&1 ); then
    ops_err "Backup bundle checksum verification failed; uninstall aborted."
    rm -rf "${out}"
    return 1
  fi
  if [ -f "${out}/data/database.sqlite" ]; then
    if ! NODE_NO_WARNINGS=1 "$(node_bin)" --no-warnings - "${out}/data/database.sqlite" <<'NODE'
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const file = process.argv[2];
let ok = false;
try {
  if (fs.existsSync(file) && fs.statSync(file).size > 0) {
    const db = new DatabaseSync(file);
    try {
      const rows = db.prepare('PRAGMA integrity_check').all();
      ok = rows.length === 1 && Object.values(rows[0])[0] === 'ok';
    } finally { db.close(); }
  }
} catch {}
process.exit(ok ? 0 : 1);
NODE
    then
      ops_err "Backup SQLite snapshot failed final integrity verification; uninstall aborted."
      rm -rf "${out}"
      return 1
    fi
  fi
  chmod 700 "${out}"
  printf '%s\n' "${out}"
  return 0
}

# ------------------------------------------------------------------------------
# Dispatch
# ------------------------------------------------------------------------------
main() {
  local cmd="${1:-}"
  [ "$#" -gt 0 ] && shift
  case "${cmd}" in
    validate-node)
      validate_node_runtime "${1:-$(node_bin)}"
      ;;
    node-has-sqlite)
      node_has_sqlite "$(node_bin)"
      ;;
    db-size)
      db_size_report "${1:-}"
      ;;
    backup-sqlite)
      backup_sqlite "${1:-}" "${2:-}" "${3:-14}"
      ;;
    prune-backups)
      prune_backups "${1:-}" "${2:-14}"
      ;;
    release-field)
      release_field "${1:-}" "${2:-}"
      ;;
    meta-field)
      meta_field "${1:-}" "${2:-}"
      ;;
    verify-release)
      local dir="" mode="artifact"
      local -a extra=()
      while [ "$#" -gt 0 ]; do
        case "$1" in
          --dir) dir="${2:?Missing value for --dir}"; shift 2 ;;
          --mode) mode="${2:?Missing value for --mode}"; shift 2 ;;
          --expect-version|--expect-commit|--expect-tag|--expect-arch) extra+=("$1" "${2:?Missing value for $1}"); shift 2 ;;
          *) ops_err "Unknown verify-release argument: $1"; return 2 ;;
        esac
      done
      verify_release_dir_internal "${dir}" "${mode}" "${extra[@]}"
      ;;
    install-app)
      local stage="" install_dir="" mode="artifact" checksum="" git_head=""
      while [ "$#" -gt 0 ]; do
        case "$1" in
          --stage) stage="${2:?Missing value for --stage}"; shift 2 ;;
          --install-dir) install_dir="${2:?Missing value for --install-dir}"; shift 2 ;;
          --mode) mode="${2:?Missing value for --mode}"; shift 2 ;;
          --checksum) checksum="${2:-}"; shift 2 ;;
          --git-head) git_head="${2:-}"; shift 2 ;;
          *) ops_err "Unknown install-app argument: $1"; return 2 ;;
        esac
      done
      install_app "${stage}" "${install_dir}" "${mode}" "${checksum}" "${git_head}"
      ;;
    rollback-app)
      local install_dir="" rollback_dir=""
      while [ "$#" -gt 0 ]; do
        case "$1" in
          --install-dir) install_dir="${2:?Missing value for --install-dir}"; shift 2 ;;
          --rollback-dir) rollback_dir="${2:?Missing value for --rollback-dir}"; shift 2 ;;
          *) ops_err "Unknown rollback-app argument: $1"; return 2 ;;
        esac
      done
      rollback_app "${install_dir}" "${rollback_dir}"
      ;;
    wait-health)
      wait_health "${1:-3000}" "${2:-${DEFAULT_HEALTH_RETRIES}}" "${3:-${DEFAULT_HEALTH_INTERVAL}}"
      ;;
    update-panel)
      update_panel "$@"
      ;;
    rollback-panel)
      rollback_panel "$@"
      ;;
    create-uninstall-bundle)
      create_uninstall_backup "$@"
      ;;
    prepare-artifact-stage)
      local stage="${1:-}" repo="${2:-https://github.com/armindev3027/nextshield-ssh.git}"
      [ -n "${stage}" ] || { ops_err "Stage directory required."; return 2; }
      prepare_artifact_stage "${stage}" "${repo}"
      ;;
    *)
      ops_err "Unknown ops command: ${cmd}"
      echo "Usage: nextshield-ops.sh <validate-node|node-has-sqlite|db-size|backup-sqlite|prune-backups|release-field|meta-field|verify-release|install-app|rollback-app|wait-health|update-panel|rollback-panel|create-uninstall-bundle|prepare-artifact-stage> [args]" >&2
      return 2
      ;;
  esac
}

main "$@"
