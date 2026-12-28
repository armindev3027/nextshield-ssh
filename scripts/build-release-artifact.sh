#!/usr/bin/env bash
# ==============================================================================
# NextShield SSH — Reproducible Release Artifact Builder
# Stages dist/public + dist/server.cjs, scripts, production-only node_modules,
# release.json and writes a deterministic tar.gz + SHA-256 checksum.
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
OUT_DIR="${REPO_ROOT}/release-out"
TAG=""
COMMIT=""
ARCH=""
STAGE=""
KEEP_STAGE=0

usage() {
  echo "Usage: build-release-artifact.sh [--out-dir DIR] [--tag TAG] [--commit SHA] [--arch x64|arm64|arm]"
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --out-dir) OUT_DIR="${2:?Missing value for --out-dir}"; shift 2 ;;
    --tag) TAG="${2:?Missing value for --tag}"; shift 2 ;;
    --commit) COMMIT="${2:?Missing value for --commit}"; shift 2 ;;
    --arch) ARCH="${2:?Missing value for --arch}"; shift 2 ;;
    --stage) STAGE="${2:?Missing value for --stage}"; shift 2; KEEP_STAGE=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage >&2; exit 1 ;;
  esac
done

cd "${REPO_ROOT}"

if [ ! -f "${REPO_ROOT}/dist/server.cjs" ] || [ ! -f "${REPO_ROOT}/dist/public/index.html" ]; then
  echo "[ERR] Build outputs missing. Run 'npm run build' first." >&2
  exit 1
fi

VERSION="$(node -e 'process.stdout.write(require("./package.json").version)')"
if [ -z "${COMMIT}" ]; then
  COMMIT="${GITHUB_SHA:-$(git rev-parse HEAD 2>/dev/null || echo local)}"
fi
if [ -z "${TAG}" ]; then
  if [ -n "${GITHUB_REF_NAME:-}" ] && [[ "${GITHUB_REF_NAME}" == v* ]]; then
    TAG="${GITHUB_REF_NAME}"
  else
    TAG="v${VERSION}"
  fi
fi
if [ "${TAG}" = "v${VERSION}" ] || [ "${TAG}" = "${VERSION}" ]; then
  :
else
  echo "[ERR] Tag '${TAG}' does not match package.json version ${VERSION} (expected v${VERSION})." >&2
  exit 1
fi
case "${TAG}" in
  v*) ;;
  *) TAG="v${TAG}" ;;
esac

if [ -z "${ARCH}" ]; then
  case "$(uname -m)" in
    x86_64|amd64) ARCH="x64" ;;
    aarch64|arm64) ARCH="arm64" ;;
    armv7l|arm) ARCH="arm" ;;
    *) echo "[ERR] Unsupported build architecture: $(uname -m)" >&2; exit 1 ;;
  esac
fi
case "${ARCH}" in x64|arm64|arm) ;; *) echo "[ERR] Unsupported --arch: ${ARCH}" >&2; exit 1 ;; esac

if [ -z "${SOURCE_DATE_EPOCH:-}" ]; then
  SOURCE_DATE_EPOCH="$(git log -1 --format=%ct 2>/dev/null || date +%s)"
  export SOURCE_DATE_EPOCH
fi

WORK_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/nextshield-release-stage.XXXXXX")"
cleanup() {
  if [ "${KEEP_STAGE}" -eq 0 ]; then
    rm -rf "${WORK_ROOT}"
  fi
}
trap cleanup EXIT

if [ -z "${STAGE}" ]; then
  STAGE="${WORK_ROOT}/stage"
fi
mkdir -p "${STAGE}"
chmod 755 "${STAGE}"
# Ensure repeatable file modes regardless of caller umask.
umask 022

echo "[>] Installing production-only runtime dependencies (portable JS, no native build)..."
(
  cd "${STAGE}"
  cp "${REPO_ROOT}/package.json" "${REPO_ROOT}/package-lock.json" .
  npm ci --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund
)
# ssh2 npm package ships test fixtures (including public test key material); prune them.
rm -rf "${STAGE}/node_modules/ssh2/test"
find "${STAGE}/node_modules" -type d -name '.cache' -prune -exec rm -rf {} + 2>/dev/null || true

echo "[>] Staging dist (preserving dist/public vs dist/server.cjs separation), runtime scripts and docs..."
mkdir -p "${STAGE}/dist"
cp -a "${REPO_ROOT}/dist/public" "${STAGE}/dist/public"
cp -a "${REPO_ROOT}/dist/server.cjs" "${STAGE}/dist/server.cjs"
if [ -f "${REPO_ROOT}/dist/server.cjs.map" ]; then
  cp -a "${REPO_ROOT}/dist/server.cjs.map" "${STAGE}/dist/server.cjs.map"
fi
mkdir -p "${STAGE}/scripts" "${STAGE}/docs"
# Ship only runtime-required scripts; never package tests, benchmarks, or simulations.
for script_name in install-panel.sh setup-node.sh nextshield-ops.sh release-tools.mjs; do
  cp -a "${REPO_ROOT}/scripts/${script_name}" "${STAGE}/scripts/${script_name}"
done
find "${STAGE}/scripts" -type f -name '*.sh' -exec chmod 755 {} +
cp "${REPO_ROOT}/docs/quota-soft-cap.md" "${REPO_ROOT}/docs/dropbear-compatibility.md" "${STAGE}/docs/"
cp "${REPO_ROOT}/package.json" "${REPO_ROOT}/package-lock.json" "${STAGE}/"
cp "${REPO_ROOT}/README.md" "${REPO_ROOT}/LICENSE" "${STAGE}/"

node "${REPO_ROOT}/scripts/release-tools.mjs" metadata \
  --out "${STAGE}/release.json" \
  --commit "${COMMIT}" \
  --tag "${TAG}" \
  --platform linux \
  --arch "${ARCH}"

echo "[>] Validating staged release artifact..."
node "${REPO_ROOT}/scripts/release-tools.mjs" verify-dir "${STAGE}" \
  --mode artifact \
  --expect-version "${VERSION}" \
  --expect-tag "${TAG}" \
  --expect-commit "${COMMIT}" \
  --expect-arch "${ARCH}" \
  --expected-node "$(node -v)"

# Final safety check: no runtime data / secrets in staged artifact.
if find "${STAGE}" \( -name '.env' -o -name '.env.*' -o -name '.vault_secret' -o -name '*.sqlite' -o -name '*.sqlite-*' -o -name '*.db' -o -name '*.db-*' -o -name '*.pem' -o -name '*.key' \) -print -quit | grep -q .; then
  echo "[ERR] Forbidden secret/database/key file found in staged artifact." >&2
  exit 1
fi

mkdir -p "${OUT_DIR}"
ARTIFACT_NAME="nextshield-ssh-${TAG}-linux-${ARCH}.tar.gz"
ARTIFACT_PATH="${OUT_DIR}/${ARTIFACT_NAME}"
SUMS_PATH="${OUT_DIR}/${ARTIFACT_NAME}.sha256"
METADATA_PATH="${OUT_DIR}/nextshield-ssh-${TAG}-release.json"
cp "${STAGE}/release.json" "${METADATA_PATH}"

echo "[>] Writing deterministic archive ${ARTIFACT_PATH}..."
tar --sort=name \
    --mtime="@${SOURCE_DATE_EPOCH}" \
    --owner=0 --group=0 --numeric-owner \
    --format=gnu \
    -C "${STAGE}" -cf - . | gzip -n -9 > "${ARTIFACT_PATH}"
(
  cd "${OUT_DIR}"
  sha256sum "${ARTIFACT_NAME}" > "${ARTIFACT_NAME}.sha256"
)
chmod 644 "${ARTIFACT_PATH}" "${SUMS_PATH}" "${METADATA_PATH}"

echo "[OK] Release artifact ready:"
echo "     ARTIFACT=${ARTIFACT_PATH}"
echo "     CHECKSUM=${SUMS_PATH}"
echo "     METADATA=${METADATA_PATH}"
echo "     SHA256=$(awk '{print $1}' "${SUMS_PATH}")"
echo "     SIZE=$(du -h "${ARTIFACT_PATH}" | awk '{print $1}')"
