import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OPS = path.join(REPO_ROOT, 'scripts', 'nextshield-ops.sh').replace(/\\/g, '/');

function findBash() {
  const candidates = [
    process.env.NEXTSHIELD_TEST_BASH,
    'bash',
    'C:/Program Files/Git/bin/bash.exe',
    'C:/Program Files/Git/usr/bin/bash.exe',
  ].filter(Boolean);
  for (const candidate of candidates) {
    const res = spawnSync(candidate, ['-c', 'true'], { encoding: 'utf8' });
    if (!res.error && res.status === 0) return candidate;
  }
  return null;
}

const BASH = findBash();

function bash(script, args = [], opts = {}) {
  const res = spawnSync(BASH, [script, ...args], {
    encoding: 'utf8',
    cwd: REPO_ROOT,
    env: { ...process.env, ...(opts.env || {}) },
    timeout: opts.timeout || 60000,
  });
  return res;
}

function unixPath(p) {
  return p.replace(/\\/g, '/');
}

function nativeFromBashPath(p) {
  const value = String(p || '').trim();
  if (process.platform !== 'win32') return value;
  if (value.startsWith('/tmp/') || value === '/tmp') {
    return path.join(os.tmpdir(), value.slice('/tmp'.length).replace(/^\//, ''));
  }
  const m = /^\/([a-zA-Z])\/(.*)$/.exec(value);
  if (m) return `${m[1].toUpperCase()}:/${m[2].replace(/\//g, '\\')}`;
  return value;
}

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(root, rel, content) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

function createSqliteDb(dbPath, rows = 50) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const js = `
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(process.argv[1]);
db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS sample(id INTEGER PRIMARY KEY, v TEXT);');
for (let i = 0; i < ${rows}; i++) db.prepare('INSERT INTO sample(v) VALUES (?)').run('value-' + i + '-' + 'x'.repeat(40));
db.close();
`;
  const res = spawnSync(process.execPath, ['-e', js, unixPath(dbPath)], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
}

function createValidStage(stageDir) {
  writeFile(stageDir, 'dist/server.cjs', 'module.exports = {};\n');
  writeFile(stageDir, 'dist/public/index.html', '<!doctype html><title>NextShield</title>\n');
  writeFile(stageDir, 'scripts/install-panel.sh', '#!/usr/bin/env bash\necho ok\n');
  writeFile(stageDir, 'scripts/setup-node.sh', '#!/usr/bin/env bash\necho ok\n');
  writeFile(stageDir, 'scripts/nextshield-ops.sh', '#!/usr/bin/env bash\necho ok\n');
  writeFile(stageDir, 'scripts/release-tools.mjs', 'export {};\n');
  writeFile(stageDir, 'docs/quota-soft-cap.md', '# Quota soft cap\n');
  writeFile(stageDir, 'docs/dropbear-compatibility.md', '# Dropbear compatibility\n');
  writeFile(stageDir, 'package.json', JSON.stringify({
    name: 'nextshield-ssh',
    version: '1.0.0',
    engines: { node: '>=22.5.0' },
  }, null, 2) + '\n');
  writeFile(stageDir, 'package-lock.json', '{}\n');
  writeFile(stageDir, 'README.md', '# NextShield\n');
  writeFile(stageDir, 'LICENSE', 'MIT\n');
  for (const dep of ['express', 'dotenv', 'node-ssh']) {
    writeFile(stageDir, `node_modules/${dep}/package.json`, JSON.stringify({ name: dep, version: '1.0.0' }) + '\n');
  }
  writeFile(stageDir, 'release.json', JSON.stringify({
    schemaVersion: 1,
    name: 'nextshield-ssh',
    artifactFormat: 'nextshield-release-v1',
    version: '1.0.0',
    commit: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    builtAt: '2026-01-01T00:00:00.000Z',
    node: '>=22.5.0',
    minNodeVersion: '22.5.0',
    platform: 'linux',
    arch: 'x64',
  }, null, 2) + '\n');
}

test('backup creates verified 600-mode SQLite snapshot and handles unmatched legacy globs', { skip: !BASH }, () => {
  const dir = tmp('ns-ops-backup-');
  try {
    const dbPath = path.join(dir, 'data', 'database.sqlite');
    createSqliteDb(dbPath);
    const backups = path.join(dir, 'backups');
    const res = bash(OPS, ['backup-sqlite', unixPath(dbPath), unixPath(backups), '2']);
    assert.equal(res.status, 0, res.stderr);
    const snapshotRaw = res.stdout.trim().split(/\r?\n/).pop();
    const snapshot = nativeFromBashPath(snapshotRaw);
    assert.ok(fs.existsSync(snapshot), `snapshot missing: ${snapshotRaw}`);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(snapshot).mode & 0o777, 0o600);
      assert.equal(fs.statSync(backups).mode & 0o777, 0o700);
    }
    // Verify snapshot integrity + row count using node:sqlite.
    const verify = spawnSync(process.execPath, ['-e', `
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(process.argv[1], { readOnly: true });
const ok = db.prepare('PRAGMA integrity_check').get();
const cnt = db.prepare('SELECT COUNT(*) AS c FROM sample').get();
db.close();
if (Object.values(ok)[0] !== 'ok' || cnt.c < 1) process.exit(1);
`, unixPath(snapshot)], { encoding: 'utf8' });
    assert.equal(verify.status, 0, verify.stderr);

    // Retention with unmatched legacy glob (old bug exited non-zero under pipefail).
    const old1 = path.join(backups, 'nextshield-db-20200101-000000.sqlite');
    const old2 = path.join(backups, 'nexus-db-20200102-000000.sqlite');
    fs.writeFileSync(old1, 'old');
    fs.writeFileSync(old2, 'old');
    const oldTime = new Date('2020-01-01T00:00:00Z');
    fs.utimesSync(old1, oldTime, oldTime);
    fs.utimesSync(old2, oldTime, oldTime);
    const res2 = bash(OPS, ['backup-sqlite', unixPath(dbPath), unixPath(backups), '2']);
    assert.equal(res2.status, 0, res2.stderr);
    const remaining = fs.readdirSync(backups).filter((f) => /^(nextshield|nexus)-db-.*\.sqlite$/.test(f));
    assert.equal(remaining.length, 2, `expected 2 retained backups, got ${remaining.join(', ')}`);
    assert.equal(fs.existsSync(old1), false);
    assert.equal(fs.existsSync(old2), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('backup fails on corrupt database and records no success snapshot', { skip: !BASH }, () => {
  const dir = tmp('ns-ops-corrupt-');
  try {
    const dbPath = path.join(dir, 'data', 'database.sqlite');
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    fs.writeFileSync(dbPath, 'not a sqlite database');
    const backups = path.join(dir, 'backups');
    const res = bash(OPS, ['backup-sqlite', unixPath(dbPath), unixPath(backups), '3']);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /failed/i);
    const files = fs.existsSync(backups) ? fs.readdirSync(backups).filter((f) => f.endsWith('.sqlite')) : [];
    assert.deepEqual(files, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('db-size reports main DB plus WAL/SHM footprint', { skip: !BASH }, () => {
  const dir = tmp('ns-ops-dbsize-');
  try {
    const dbPath = path.join(dir, 'database.sqlite');
    fs.writeFileSync(dbPath, Buffer.alloc(1024));
    fs.writeFileSync(`${dbPath}-wal`, Buffer.alloc(3072));
    fs.writeFileSync(`${dbPath}-shm`, Buffer.alloc(0));
    const res = bash(OPS, ['db-size', unixPath(dbPath)]);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /4\.0KB/);
    assert.match(res.stdout, /db 1\.0KB/);
    assert.match(res.stdout, /WAL 3\.0KB/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('install-app atomically swaps app files, preserves env/data/backups, and rollback restores previous version', { skip: !BASH }, () => {
  const dir = tmp('ns-ops-app-');
  try {
    const stage = path.join(dir, 'stage');
    createValidStage(stage);
    const app = path.join(dir, 'install');
    writeFile(app, '.env', 'VAULT_SECRET=keep-this\n');
    writeFile(app, 'data/database.sqlite', 'preserve-db');
    writeFile(app, 'backups/user-backup.txt', 'preserve-backup');
    writeFile(app, 'dist/server.cjs', 'console.log("old version");\n');
    writeFile(app, 'release.json', '{"version":"0.9.0","commit":"9999999999999999999999999999999999999999"}\n');
    const envHashBefore = fs.readFileSync(path.join(app, '.env'), 'utf8');
    const dbBefore = fs.readFileSync(path.join(app, 'data/database.sqlite'), 'utf8');

    const res = bash(OPS, [
      'install-app',
      '--stage', unixPath(stage),
      '--install-dir', unixPath(app),
      '--mode', 'artifact',
      '--checksum', 'a'.repeat(64),
    ]);
    assert.equal(res.status, 0, res.stderr);
    const rollbackDirRaw = res.stdout.trim().split(/\r?\n/).pop();
    const rollbackDir = nativeFromBashPath(rollbackDirRaw);
    assert.ok(fs.existsSync(path.join(rollbackDir, 'app', 'dist', 'server.cjs')));
    assert.equal(fs.readFileSync(path.join(app, '.env'), 'utf8'), envHashBefore);
    assert.equal(fs.readFileSync(path.join(app, 'data', 'database.sqlite'), 'utf8'), dbBefore);
    assert.ok(fs.existsSync(path.join(app, 'backups', 'user-backup.txt')));
    assert.match(fs.readFileSync(path.join(app, 'release.json'), 'utf8'), /aaaaaaaaaaaaaaaa/);
    assert.equal(fs.readFileSync(path.join(app, 'dist', 'server.cjs'), 'utf8'), 'module.exports = {};\n');

    const rb = bash(OPS, ['rollback-app', '--install-dir', unixPath(app), '--rollback-dir', unixPath(rollbackDir)]);
    assert.equal(rb.status, 0, rb.stderr);
    assert.equal(fs.readFileSync(path.join(app, 'dist', 'server.cjs'), 'utf8'), 'console.log("old version");\n');
    assert.equal(fs.readFileSync(path.join(app, '.env'), 'utf8'), envHashBefore);
    assert.equal(fs.readFileSync(path.join(app, 'data', 'database.sqlite'), 'utf8'), dbBefore);
    assert.ok(fs.existsSync(path.join(app, 'backups', 'user-backup.txt')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('release artifact checksum mismatch is rejected before staging', { skip: !BASH }, () => {
  const dir = tmp('ns-ops-checksum-');
  try {
    const stageSrc = path.join(dir, 'srcstage');
    createValidStage(stageSrc);
    const tarPath = path.join(dir, 'artifact.tar.gz');
    const mk = spawnSync('tar', ['-czf', unixPath(tarPath), '-C', unixPath(stageSrc), '.'], { encoding: 'utf8', cwd: REPO_ROOT });
    if (mk.error || mk.status !== 0) {
      // Skip only when tar is unavailable in the host environment (CI/Linux and Git Bash have it).
      return;
    }
    const outStage = path.join(dir, 'outstage');
    fs.mkdirSync(outStage, { recursive: true });
    const res = bash(OPS, ['prepare-artifact-stage', unixPath(outStage), 'https://github.com/example/example.git'], {
      env: {
        NEXTSHIELD_USE_RELEASE: 'always',
        NEXTSHIELD_RELEASE_ARTIFACT: unixPath(tarPath),
        NEXTSHIELD_RELEASE_SHA256: '0'.repeat(64),
      },
    });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /integrity check FAILED/i);
    assert.deepEqual(fs.readdirSync(outStage), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Node repository setup runs completed downloads only, with stdin closed', { skip: !BASH }, () => {
  const source = fs.readFileSync(path.join(REPO_ROOT, 'scripts/install-panel.sh'), 'utf8').replaceAll('\r', '');
  const helper = source.match(/^setup_node_repository\(\) \(\n[\s\S]*?^\)$/m)?.[0];
  assert.ok(helper);
  assert.match(source, /^  setup_node_repository$/m);
  const script = [
    helper,
    'curl() { while [ "$1" != "-o" ]; do shift; done; echo "echo setup-ran" > "$2"; return "$FETCH_RC"; }',
    'setup_node_repository </dev/null',
  ].join('\n');
  for (const status of [0, 22]) {
    const result = spawnSync(BASH, ['-c', script], { encoding: 'utf8', env: { ...process.env, FETCH_RC: String(status) } });
    assert.equal(result.status === 0, status === 0, result.stderr);
    assert.equal(result.stdout.trim(), status === 0 ? 'setup-ran' : '');
  }
});

test('Dropbear defaults off on fresh install, re-apply preserves existing state, and shell scripts pass bash -n', { skip: !BASH }, () => {
  const setup = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'setup-node.sh'), 'utf8').replaceAll('\r', '');
  const installer = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'install-panel.sh'), 'utf8').replaceAll('\r', '');
  assert.match(setup, /^ENABLE_DROPBEAR=0$/m, 'setup-node.sh must default Dropbear off');
  assert.doesNotMatch(installer, /--enable-dropbear\s+/, 'panel must not override the managed node setting');
  const helper = setup.match(/^resolve_dropbear_setting\(\) \{[\s\S]*?^\}/m)?.[0];
  assert.ok(helper);
  assert.match(setup, /^resolve_dropbear_setting .*node-ports.env .*dropbear$/m);
  const script = [
    'set -eu',
    helper,
    'systemctl() { echo "$UNIT_STATE"; }',
    'resolve_dropbear_setting "$1" "$2"',
    'echo "$ENABLE_DROPBEAR"',
  ].join('\n');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-node-setting-'));
  try {
    const cases = [
      { name: 'fresh', files: {}, state: 'enabled', explicit: '', expected: '0' },
      { name: 'managed-enabled', files: { managed: 'DROPBEAR_PORT=2222\n', defaults: 'NO_START=1\n' }, state: 'enabled', explicit: '', expected: '1' },
      { name: 'managed-disabled', files: { managed: 'DROPBEAR_PORT=2222\n', defaults: 'NO_START=0\n' }, state: 'disabled', explicit: '', expected: '0' },
      { name: 'managed-unknown-default-active', files: { managed: 'DROPBEAR_PORT=2222\n', defaults: 'NO_START=0\n' }, state: 'unknown', explicit: '', expected: '1' },
      { name: 'managed-unknown-default-inactive', files: { managed: 'DROPBEAR_PORT=2222\n', defaults: 'NO_START=1\n' }, state: 'unknown', explicit: '', expected: '0' },
      { name: 'managed-unknown-ambiguous-defaults', files: { managed: 'DROPBEAR_PORT=2222\n', defaults: '# ambiguous\n' }, state: 'unknown', explicit: '', error: /Cannot determine existing Dropbear setting/ },
      { name: 'managed-unknown-no-defaults', files: { managed: 'DROPBEAR_PORT=2222\n' }, state: 'unknown', explicit: '', error: /Cannot determine existing Dropbear setting/ },
      { name: 'explicit-0-overrides-enabled', files: { managed: 'DROPBEAR_PORT=2222\n', defaults: 'NO_START=0\n' }, state: 'enabled', explicit: '0', expected: '0' },
      { name: 'explicit-1-overrides-disabled', files: { managed: 'DROPBEAR_PORT=2222\n', defaults: 'NO_START=1\n' }, state: 'disabled', explicit: '1', expected: '1' },
    ];
    for (const c of cases) {
      const caseDir = path.join(dir, c.name);
      fs.mkdirSync(caseDir, { recursive: true });
      for (const [file, content] of Object.entries(c.files)) {
        fs.writeFileSync(path.join(caseDir, file), content);
      }
      const result = spawnSync(BASH, ['-c', script, 'test', 'managed', 'defaults'], {
        cwd: caseDir, encoding: 'utf8',
        env: { ...process.env, UNIT_STATE: c.state, DROPBEAR_EXPLICIT: c.explicit ? '1' : '0', ENABLE_DROPBEAR: c.explicit || '0' },
      });
      if (c.error) {
        assert.notEqual(result.status, 0, `${c.name} should fail`);
        assert.match(result.stderr, c.error, `${c.name} stderr`);
      } else {
        assert.equal(result.status, 0, `${c.name}: ${result.stderr}`);
        assert.equal(result.stdout.trim(), c.expected, `${c.name} resolved setting`);
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  for (const rel of ['scripts/setup-node.sh', 'scripts/install-panel.sh']) {
    const res = spawnSync(BASH, ['-n', path.join(REPO_ROOT, rel)], { encoding: 'utf8' });
    assert.equal(res.status, 0, `${rel}: ${res.stderr}`);
  }
});

test('Conditional source update stops on npm install or build failure', { skip: !BASH }, () => {
  const helper = fs.readFileSync(OPS, 'utf8').replaceAll('\r', '').match(/^build_source_stage\(\) \{\n[\s\S]*?^\}$/m)?.[0];
  assert.ok(helper);
  const script = [
    helper,
    'node_bin() { echo node; }',
    'npm() { echo "$1"; [ "$1" != "$FAIL_ON" ]; }',
    'if build_source_stage "$PWD" local; then exit 10; fi',
  ].join('\n');
  for (const failure of ['ci', 'run']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nextshield-fail-'));
    try {
      fs.writeFileSync(path.join(dir, 'package-lock.json'), '{}');
      const result = spawnSync(BASH, ['-c', script], { cwd: dir, encoding: 'utf8', env: { ...process.env, FAIL_ON: failure } });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.stdout.trim().split(/\r?\n/), failure === 'ci' ? ['ci'] : ['ci', 'run']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});
