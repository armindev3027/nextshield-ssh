#!/usr/bin/env node
/**
 * NextShield SSH release artifact metadata & validation toolkit.
 *
 * Used by:
 *   - .github/workflows/release.yml (metadata + staging validation)
 *   - scripts/nextshield-ops.sh (install/update compatibility validation)
 *   - scripts/release-tools.test.mjs (regression tests)
 *
 * Release artifact layout (flat tar root):
 *   dist/public/**            built frontend (served strictly from dist/public)
 *   dist/server.cjs           bundled backend (never served statically)
 *   scripts/**                runtime install / node / ops scripts only
 *   docs/**                   user-facing limitation documentation
 *   node_modules/**           production-only runtime dependencies
 *   package.json, package-lock.json, release.json, README.md, LICENSE
 *
 * No .env, runtime databases, vault keys, private keys, backups, test
 * fixtures/leftovers or VCS data are allowed in a release artifact.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const RELEASE_SCHEMA_VERSION = 1;
export const RELEASE_NAME = 'nextshield-ssh';
export const RELEASE_FORMAT = 'nextshield-release-v1';
export const MIN_NODE_VERSION = '22.5.0';

export const STRICT_TOP_LEVEL_ENTRIES = new Set([
  'dist',
  'scripts',
  'docs',
  'node_modules',
  'package.json',
  'package-lock.json',
  'release.json',
  'README.md',
  'LICENSE',
]);

export const REQUIRED_FILES = [
  'dist/server.cjs',
  'dist/public/index.html',
  'scripts/install-panel.sh',
  'scripts/setup-node.sh',
  'scripts/nextshield-ops.sh',
  'scripts/release-tools.mjs',
  'docs/quota-soft-cap.md',
  'docs/dropbear-compatibility.md',
  'package.json',
  'release.json',
  'node_modules/express/package.json',
  'node_modules/dotenv/package.json',
  'node_modules/node-ssh/package.json',
];

const RUNTIME_DEPENDENCY_DIRS = ['express', 'dotenv', 'node-ssh'];

export function normalizeArch(raw) {
  const value = String(raw || '').toLowerCase();
  if (value === 'amd64' || value === 'x86_64' || value === 'x64') return 'x64';
  if (value === 'aarch64' || value === 'arm64') return 'arm64';
  if (value === 'armv7l' || value === 'arm') return 'arm';
  return value || 'unknown';
}

/** Compare dotted numeric versions (with optional leading "v" and prerelease suffix). */
export function isVersionAtLeast(have, need) {
  const parse = (v) =>
    String(v || '')
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((part) => {
        const m = /^\d+/.exec(part);
        return m ? Number(m[0]) : 0;
      });
  const a = parse(have);
  const b = parse(need);
  for (let i = 0; i < Math.max(a.length, b.length, 3); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x > y) return true;
    if (x < y) return false;
  }
  return true;
}

export function findForbiddenPath(relPath) {
  const rel = String(relPath).replace(/\\/g, '/').replace(/^\.\//, '');
  const parts = rel.split('/');
  const base = parts[parts.length - 1] || '';

  if (rel === '.env' || (base.startsWith('.env.') && base !== '.env.example')) {
    return 'environment file';
  }
  if (base === '.vault_secret' || base === '.vault_secret.tmp') return 'vault secret file';
  if (/\.(sqlite3?|db)(?:-(wal|shm|journal))?$/i.test(base)) return 'SQLite database file';
  if (/\.(pem|key)$/i.test(base)) return 'private key / certificate file';
  if (/^id_(rsa|dsa|ecdsa|ed25519)$/i.test(base)) return 'SSH private key file';
  if (parts[0] === '.git') return 'VCS metadata';
  if (parts[0] === 'data' || parts[0] === 'backups') return 'runtime data/backup directory';
  return null;
}

function walkTree(rootDir, relDir, errors, opts) {
  const current = relDir ? path.join(rootDir, relDir) : rootDir;
  let entries;
  try {
    entries = fs.readdirSync(current, { withFileTypes: true });
  } catch (err) {
    errors.push(`Unable to read ${relDir || '.'}: ${err.message}`);
    return;
  }
  for (const entry of entries) {
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (opts.mode === 'source' && rel === '.git') continue;
    const full = path.join(rootDir, rel);
    let st;
    try {
      st = fs.lstatSync(full);
    } catch (err) {
      errors.push(`Unable to stat ${rel}: ${err.message}`);
      continue;
    }
    const forbidden = findForbiddenPath(rel);
    if (forbidden) {
      errors.push(`Forbidden ${forbidden} in release artifact: ${rel}`);
      continue;
    }
    if (st.isSymbolicLink()) {
      let target;
      try {
        target = fs.readlinkSync(full);
      } catch (err) {
        errors.push(`Unable to read symlink ${rel}: ${err.message}`);
        continue;
      }
      if (path.isAbsolute(target)) {
        errors.push(`Absolute symlink target is not allowed: ${rel} -> ${target}`);
        continue;
      }
      const resolved = path.resolve(path.dirname(full), target);
      const rootResolved = path.resolve(rootDir);
      if (resolved !== rootResolved && !resolved.startsWith(rootResolved + path.sep)) {
        errors.push(`Symlink escapes artifact root: ${rel} -> ${target}`);
      }
      continue;
    }
    if (st.isDirectory()) {
      walkTree(rootDir, rel, errors, opts);
    } else if (!st.isFile()) {
      errors.push(`Unsupported file type in release artifact: ${rel}`);
    }
  }
}

function readJsonFile(filePath, label, errors) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    errors.push(`Invalid or missing ${label}: ${err.message}`);
    return null;
  }
}

export function verifyArtifactDir(dir, opts = {}) {
  const mode = opts.mode === 'source' ? 'source' : 'artifact';
  const errors = [];
  const root = path.resolve(String(dir || ''));
  if (!dir || !fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    return { ok: false, errors: [`Release directory not found: ${dir}`], manifest: null };
  }

  const topEntries = fs.readdirSync(root).sort();
  if (mode === 'artifact') {
    for (const name of topEntries) {
      if (!STRICT_TOP_LEVEL_ENTRIES.has(name)) {
        errors.push(`Unexpected top-level entry in release artifact: ${name}`);
      }
    }
  } else {
    for (const name of topEntries) {
      if (name === '.env' || name === 'data' || name === 'backups' || name === '.vault_secret') {
        errors.push(`Forbidden runtime/secret entry in source release stage: ${name}`);
      }
    }
  }

  for (const rel of REQUIRED_FILES) {
    const full = path.join(root, rel);
    if (!fs.existsSync(full)) {
      errors.push(`Missing required release file: ${rel}`);
      continue;
    }
    try {
      const st = fs.statSync(full);
      if (!st.isFile() || st.size === 0) errors.push(`Required release file is empty or not a file: ${rel}`);
    } catch (err) {
      errors.push(`Unable to inspect required file ${rel}: ${err.message}`);
    }
  }

  const manifest = readJsonFile(path.join(root, 'release.json'), 'release.json', errors);
  const pkg = readJsonFile(path.join(root, 'package.json'), 'package.json', errors);

  if (manifest) {
    if (manifest.schemaVersion !== RELEASE_SCHEMA_VERSION) {
      errors.push(`Unsupported release schemaVersion: ${manifest.schemaVersion} (expected ${RELEASE_SCHEMA_VERSION})`);
    }
    if (manifest.name !== RELEASE_NAME) errors.push(`Unexpected release name: ${manifest.name}`);
    if (manifest.artifactFormat !== RELEASE_FORMAT) {
      errors.push(`Unsupported artifactFormat: ${manifest.artifactFormat}`);
    }
    if (typeof manifest.version !== 'string' || !manifest.version.trim()) {
      errors.push('release.json version is missing');
    }
    if (typeof manifest.commit !== 'string' || !manifest.commit.trim()) {
      errors.push('release.json commit is missing');
    } else if (mode === 'artifact' && !/^[0-9a-f]{7,40}$/i.test(manifest.commit)) {
      errors.push(`release.json commit is not a valid git SHA: ${manifest.commit}`);
    } else if (mode === 'source' && !(/^[0-9a-f]{7,40}$/i.test(manifest.commit) || manifest.commit === 'local')) {
      errors.push(`release.json commit is invalid for source build: ${manifest.commit}`);
    }
    if (typeof manifest.builtAt !== 'string' || Number.isNaN(Date.parse(manifest.builtAt))) {
      errors.push(`release.json builtAt is not a valid ISO timestamp: ${manifest.builtAt}`);
    }
    if (manifest.platform !== 'linux') {
      errors.push(`Release artifact platform must be linux (found ${manifest.platform})`);
    }
    if (normalizeArch(manifest.arch) !== manifest.arch || !['x64', 'arm64', 'arm'].includes(manifest.arch)) {
      errors.push(`Unsupported release architecture: ${manifest.arch}`);
    }
    if (manifest.minNodeVersion !== MIN_NODE_VERSION) {
      errors.push(`Unsupported minimum Node version metadata: ${manifest.minNodeVersion}`);
    }
    if (manifest.node !== pkg?.engines?.node) {
      errors.push(`release.json node requirement (${manifest.node}) does not match package.json engines (${pkg?.engines?.node})`);
    }
    if (typeof manifest.tag === 'string' && manifest.tag && !/^v?[0-9][0-9A-Za-z.+-]*$/.test(manifest.tag)) {
      errors.push(`release.json tag is invalid: ${manifest.tag}`);
    }
  }

  if (pkg) {
    if (pkg.name !== RELEASE_NAME) errors.push(`package.json name must be ${RELEASE_NAME} (found ${pkg.name})`);
    if (!pkg.version) errors.push('package.json version is missing');
    if (!pkg.engines || !pkg.engines.node) errors.push('package.json engines.node is missing');
    if (manifest && pkg.version && manifest.version && pkg.version !== manifest.version) {
      errors.push(`Version mismatch: package.json=${pkg.version} release.json=${manifest.version}`);
    }
  }

  for (const dep of RUNTIME_DEPENDENCY_DIRS) {
    const depPkg = path.join(root, 'node_modules', dep, 'package.json');
    if (!fs.existsSync(depPkg)) errors.push(`Missing production runtime dependency: node_modules/${dep}`);
  }

  walkTree(root, '', errors, { mode });

  if (opts.expectVersion && manifest?.version !== String(opts.expectVersion).replace(/^v/, '')) {
    errors.push(`Expected release version ${opts.expectVersion}, found ${manifest?.version}`);
  }
  if (opts.expectCommit && manifest?.commit !== opts.expectCommit) {
    errors.push(`Expected release commit ${opts.expectCommit}, found ${manifest?.commit}`);
  }
  if (opts.expectTag) {
    if (!manifest?.tag) errors.push(`Release manifest is missing tag (expected ${opts.expectTag})`);
    else if (manifest.tag !== opts.expectTag) {
      errors.push(`Expected release tag ${opts.expectTag}, found ${manifest.tag}`);
    }
  }
  if (opts.expectArch && manifest?.arch !== normalizeArch(opts.expectArch)) {
    errors.push(`Artifact architecture ${manifest?.arch} does not match host ${normalizeArch(opts.expectArch)}`);
  }
  if (opts.expectedNode && !isVersionAtLeast(opts.expectedNode, MIN_NODE_VERSION)) {
    errors.push(`Host Node.js ${opts.expectedNode} is older than required ${MIN_NODE_VERSION}`);
  }

  // Deduplicate error messages while preserving order.
  const uniqueErrors = [...new Set(errors)];
  return { ok: uniqueErrors.length === 0, errors: uniqueErrors, manifest: manifest || null };
}

export function generateMetadataOptions(options = {}) {
  const repoRoot = options.repoRoot || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));

  let commit = options.commit || process.env.GITHUB_SHA || '';
  if (!commit) {
    try {
      commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      commit = 'local';
    }
  }

  let builtAt = options.builtAt;
  if (!builtAt && process.env.SOURCE_DATE_EPOCH) {
    const epoch = Number(process.env.SOURCE_DATE_EPOCH);
    if (Number.isFinite(epoch) && epoch > 0) builtAt = new Date(epoch * 1000).toISOString();
  }
  if (!builtAt) builtAt = new Date().toISOString();

  const tag = options.tag ?? (process.env.GITHUB_REF_NAME && /^v?\d/.test(process.env.GITHUB_REF_NAME) ? process.env.GITHUB_REF_NAME : undefined);

  const manifest = {
    schemaVersion: RELEASE_SCHEMA_VERSION,
    name: RELEASE_NAME,
    artifactFormat: RELEASE_FORMAT,
    version: pkg.version,
    commit,
    builtAt,
    node: pkg.engines?.node || `>=${MIN_NODE_VERSION}`,
    minNodeVersion: MIN_NODE_VERSION,
    platform: options.platform || process.platform,
    arch: normalizeArch(options.arch || process.arch),
  };
  if (tag) manifest.tag = tag;
  return { manifest, pkg };
}

export function writeMetadata(outPath, options = {}) {
  const { manifest } = generateMetadataOptions(options);
  const target = path.resolve(outPath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o644 });
  return manifest;
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    let read;
    while ((read = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const item = argv[i];
    if (item.startsWith('--')) {
      const key = item.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i++;
      }
    } else {
      args._.push(item);
    }
  }
  return args;
}

function main(argv) {
  const args = parseArgs(argv);
  const command = args._[0];

  if (command === 'metadata') {
    const out = args.out || 'release.json';
    const manifest = writeMetadata(out, {
      commit: typeof args.commit === 'string' ? args.commit : undefined,
      tag: typeof args.tag === 'string' ? args.tag : undefined,
      builtAt: typeof args['built-at'] === 'string' ? args['built-at'] : undefined,
      platform: typeof args.platform === 'string' ? args.platform : undefined,
      arch: typeof args.arch === 'string' ? args.arch : undefined,
    });
    console.log(`[OK] Wrote ${out} (${manifest.name} ${manifest.version} ${manifest.commit.slice(0, 12)} ${manifest.platform}/${manifest.arch})`);
    return 0;
  }

  if (command === 'verify-dir') {
    const dir = args.dir || args._[1];
    const result = verifyArtifactDir(dir, {
      mode: typeof args.mode === 'string' ? args.mode : 'artifact',
      expectVersion: typeof args['expect-version'] === 'string' ? args['expect-version'] : undefined,
      expectCommit: typeof args['expect-commit'] === 'string' ? args['expect-commit'] : undefined,
      expectTag: typeof args['expect-tag'] === 'string' ? args['expect-tag'] : undefined,
      expectArch: typeof args['expect-arch'] === 'string' ? args['expect-arch'] : undefined,
      expectedNode: typeof args['expected-node'] === 'string' ? args['expected-node'] : undefined,
    });
    if (!result.ok) {
      for (const err of result.errors) console.error(`[ERR] ${err}`);
      return 1;
    }
    const m = result.manifest;
    console.log(`[OK] Release ${m.version} (${m.commit.slice(0, 12)}, ${m.platform}/${m.arch}) verified in ${dir}`);
    return 0;
  }

  if (command === 'sha256') {
    const file = args._[1];
    if (!file || !fs.existsSync(file)) {
      console.error('[ERR] File not found for sha256.');
      return 1;
    }
    console.log(sha256File(file));
    return 0;
  }

  if (command === 'min-node') {
    console.log(MIN_NODE_VERSION);
    return 0;
  }

  console.error('Usage: release-tools.mjs <metadata --out FILE [--commit SHA] [--tag TAG] | verify-dir DIR [--mode artifact|source] [--expect-version V] [--expect-commit SHA] [--expect-tag TAG] [--expect-arch ARCH] | sha256 FILE | min-node>');
  return 2;
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  process.exitCode = main(process.argv.slice(2));
}
