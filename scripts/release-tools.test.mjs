import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  MIN_NODE_VERSION,
  isVersionAtLeast,
  normalizeArch,
  verifyArtifactDir,
  writeMetadata,
} from './release-tools.mjs';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(root, rel, content = 'placeholder\n') {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

function createValidArtifact(dir, overrides = {}) {
  writeFile(dir, 'dist/server.cjs', 'module.exports = {};\n');
  writeFile(dir, 'dist/public/index.html', '<!doctype html><title>NextShield</title>\n');
  writeFile(dir, 'scripts/install-panel.sh', '#!/usr/bin/env bash\necho ok\n');
  writeFile(dir, 'scripts/setup-node.sh', '#!/usr/bin/env bash\necho ok\n');
  writeFile(dir, 'scripts/nextshield-ops.sh', '#!/usr/bin/env bash\necho ok\n');
  writeFile(dir, 'scripts/release-tools.mjs', 'export {};\n');
  writeFile(dir, 'docs/quota-soft-cap.md', '# Quota soft cap\n');
  writeFile(dir, 'docs/dropbear-compatibility.md', '# Dropbear compatibility\n');
  writeFile(dir, 'package.json', JSON.stringify({
    name: 'nextshield-ssh',
    version: overrides.version || '1.0.0',
    engines: { node: '>=22.5.0' },
  }, null, 2) + '\n');
  writeFile(dir, 'package-lock.json', '{}\n');
  writeFile(dir, 'README.md', '# NextShield\n');
  writeFile(dir, 'LICENSE', 'MIT\n');
  for (const dep of ['express', 'dotenv', 'node-ssh']) {
    writeFile(dir, `node_modules/${dep}/package.json`, JSON.stringify({ name: dep, version: '1.0.0' }) + '\n');
  }
  const manifest = {
    schemaVersion: 1,
    name: 'nextshield-ssh',
    artifactFormat: 'nextshield-release-v1',
    version: overrides.version || '1.0.0',
    commit: overrides.commit || '6dcb6618967bc0854c227bb85d54c5f04dbd59ba',
    builtAt: '2026-12-27T00:00:00.000Z',
    node: '>=22.5.0',
    minNodeVersion: MIN_NODE_VERSION,
    platform: 'linux',
    arch: overrides.arch || 'x64',
  };
  if (overrides.tag) manifest.tag = overrides.tag;
  writeFile(dir, 'release.json', JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

test('release version comparison requires Node >= 22.5.0', () => {
  assert.equal(isVersionAtLeast('22.5.0', '22.5.0'), true);
  assert.equal(isVersionAtLeast('v22.5.0', '22.5.0'), true);
  assert.equal(isVersionAtLeast('22.24.0', '22.5.0'), true);
  assert.equal(isVersionAtLeast('22.4.9', '22.5.0'), false);
  assert.equal(isVersionAtLeast('22.0.0', '22.5.0'), false);
  assert.equal(isVersionAtLeast('20.19.0', '22.5.0'), false);
  assert.equal(isVersionAtLeast('24.0.0', '22.5.0'), true);
});

test('architecture normalization maps Ubuntu uname values', () => {
  assert.equal(normalizeArch('x86_64'), 'x64');
  assert.equal(normalizeArch('amd64'), 'x64');
  assert.equal(normalizeArch('aarch64'), 'arm64');
  assert.equal(normalizeArch('armv7l'), 'arm');
});

test('valid release artifact directory passes strict validation', () => {
  const dir = makeTempDir('ns-release-ok-');
  try {
    createValidArtifact(dir, { tag: 'v1.0.0' });
    const res = verifyArtifactDir(dir, {
      mode: 'artifact',
      expectVersion: 'v1.0.0',
      expectCommit: '6dcb6618967bc0854c227bb85d54c5f04dbd59ba',
      expectTag: 'v1.0.0',
      expectArch: 'x86_64',
      expectedNode: '22.24.0',
    });
    assert.deepEqual(res.errors, []);
    assert.equal(res.ok, true);
    assert.equal(res.manifest.version, '1.0.0');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('artifact validation rejects secrets, databases and unexpected top-level entries', () => {
  const cases = [
    ['.env', 'environment file'],
    ['.env.production', 'environment file'],
    ['data/database.sqlite', 'runtime data/backup directory'],
    ['backups/nextshield-db-1.sqlite', 'runtime data/backup directory'],
    ['dist/public/leak.sqlite', 'SQLite database file'],
    ['.vault_secret', 'vault secret file'],
    ['dist/public/server.key', 'private key / certificate file'],
    ['node_modules/some-pkg/test.pem', 'private key / certificate file'],
    ['src/backend/app.ts', 'Unexpected top-level entry'],
  ];
  for (const [rel, expectedFragment] of cases) {
    const dir = makeTempDir('ns-release-bad-');
    try {
      createValidArtifact(dir);
      if (rel === 'data/database.sqlite' || rel === 'backups/nextshield-db-1.sqlite') {
        writeFile(dir, rel, 'not-a-db');
      } else {
        writeFile(dir, rel, 'bad');
      }
      const res = verifyArtifactDir(dir, { mode: 'artifact' });
      assert.equal(res.ok, false, `expected ${rel} to be rejected`);
      assert.ok(
        res.errors.some((e) => e.toLowerCase().includes(expectedFragment.toLowerCase())),
        `expected error containing "${expectedFragment}" for ${rel}, got: ${JSON.stringify(res.errors)}`
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('artifact validation rejects missing outputs, version mismatches and architecture mismatches', () => {
  {
    const dir = makeTempDir('ns-release-missing-');
    try {
      createValidArtifact(dir);
      fs.rmSync(path.join(dir, 'dist/server.cjs'));
      const res = verifyArtifactDir(dir, { mode: 'artifact' });
      assert.equal(res.ok, false);
      assert.ok(res.errors.some((e) => e.includes('dist/server.cjs')));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  {
    const dir = makeTempDir('ns-release-version-');
    try {
      createValidArtifact(dir, { tag: 'v1.0.0' });
      const res = verifyArtifactDir(dir, { mode: 'artifact', expectVersion: '2.0.0' });
      assert.equal(res.ok, false);
      assert.ok(res.errors.some((e) => e.includes('Expected release version 2.0.0')));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  {
    const dir = makeTempDir('ns-release-arch-');
    try {
      createValidArtifact(dir, { arch: 'x64' });
      const res = verifyArtifactDir(dir, { mode: 'artifact', expectArch: 'arm64' });
      assert.equal(res.ok, false);
      assert.ok(res.errors.some((e) => e.includes('architecture x64 does not match host arm64')));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('source release stage allows git metadata but still rejects runtime secrets and databases', () => {
  const dir = makeTempDir('ns-release-source-');
  try {
    createValidArtifact(dir, { commit: 'local' });
    writeFile(dir, '.git/HEAD', 'ref: refs/heads/main\n');
    writeFile(dir, 'src/backend/app.ts', 'export {};\n');
    const res = verifyArtifactDir(dir, { mode: 'source' });
    assert.deepEqual(res.errors, []);
    assert.equal(res.ok, true);

    writeFile(dir, '.env', 'VAULT_SECRET=should-not-leak\n');
    const bad = verifyArtifactDir(dir, { mode: 'source' });
    assert.equal(bad.ok, false);
    assert.ok(bad.errors.some((e) => e.includes('Forbidden environment file')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('metadata generation is deterministic with explicit commit, tag and timestamp', () => {
  const dir = makeTempDir('ns-release-meta-');
  try {
    const out = path.join(dir, 'release.json');
    const meta = writeMetadata(out, {
      commit: 'abcdef1234567890abcdef1234567890abcdef12',
      tag: 'v1.2.3',
      builtAt: '2026-01-02T03:04:05.000Z',
      platform: 'linux',
      arch: 'arm64',
    });
    assert.equal(meta.version, JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')).version);
    assert.equal(meta.name, 'nextshield-ssh');
    assert.equal(meta.platform, 'linux');
    assert.equal(meta.arch, 'arm64');
    assert.equal(meta.tag, 'v1.2.3');
    assert.equal(meta.commit, 'abcdef1234567890abcdef1234567890abcdef12');
    assert.equal(meta.minNodeVersion, '22.5.0');
    assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), meta);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
