import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { getConfig, resetConfigCache } from './config';
import {
  encryptSecret,
  generateEd25519SshKeyPair,
  getVaultKey,
  hashPasswordAsync,
  normalizeSshPrivateKey,
  resetCryptoCache,
  sha256Hex,
  tryDecryptSecret,
  verifyPasswordAsync,
} from './crypto';
import crypto from 'node:crypto';
import ssh2 from 'ssh2';
import { getDb } from './db';
import {
  requireAuth,
  SESSION_COOKIE_NAME,
  setSessionCookie,
} from './middleware/auth';
import { nodeExecutor, type ServerRecord } from './services/NodeExecutor';
import {
  isDisallowedRemoteHost,
  isPrivateOrLoopbackIp,
  isValidIpAddress,
} from './validators';

const ENV_KEYS = [
  'TRUST_PROXY',
  'PANEL_PUBLIC_URL',
  'COOKIE_SAME_SITE',
  'NEXTSHIELD_SANDBOX_MODE',
  'NEXUS_SANDBOX_MODE',
  'NEXTSHIELD_ENABLE_HOST_EXEC',
  'NEXUS_ENABLE_HOST_EXEC',
  'NEXTSHIELD_DATA_DIR',
  'NEXUS_DATA_DIR',
  'VAULT_SECRET',
] as const;

type EnvSnapshot = Record<(typeof ENV_KEYS)[number], string | undefined>;

function snapshotEnv(): EnvSnapshot {
  const snap = {} as EnvSnapshot;
  for (const k of ENV_KEYS) {
    snap[k] = process.env[k];
  }
  return snap;
}

function restoreEnv(snap: EnvSnapshot): void {
  for (const k of ENV_KEYS) {
    const val = snap[k];
    if (val === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = val;
    }
  }
  resetConfigCache();
  resetCryptoCache();
}

function clearManagedEnv(): void {
  for (const k of ENV_KEYS) {
    delete process.env[k];
  }
  resetConfigCache();
  resetCryptoCache();
}

function createMockReq(overrides: {
  method?: string;
  secure?: boolean;
  protocol?: string;
  headers?: Record<string, string | undefined>;
}): Request {
  const headers: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(overrides.headers ?? {})) {
    headers[k.toLowerCase()] = v;
  }
  return {
    method: overrides.method ?? 'POST',
    secure: overrides.secure ?? false,
    protocol: overrides.protocol ?? 'http',
    headers,
    get(name: string) {
      return headers[name.toLowerCase()];
    },
  } as unknown as Request;
}

function createMockRes() {
  const headers = new Map<string, string>();
  let statusCode = 200;
  let body: unknown = undefined;

  const res = {
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value);
      return res;
    },
    getHeader(name: string) {
      return headers.get(name.toLowerCase());
    },
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      body = payload;
      return res;
    },
  } as unknown as Response;

  return {
    res,
    getStatus: () => statusCode,
    getBody: () => body,
    getHeader: (name: string) => headers.get(name.toLowerCase()),
  };
}

describe('config.ts', () => {
  let savedEnv: EnvSnapshot;

  beforeEach(() => {
    savedEnv = snapshotEnv();
    clearManagedEnv();
  });

  afterEach(() => {
    restoreEnv(savedEnv);
  });

  it('defaults trustProxy to false and parses valid values while rejecting invalid ones', () => {
    assert.equal(getConfig().trustProxy, false);

    process.env.TRUST_PROXY = 'loopback';
    resetConfigCache();
    assert.equal(getConfig().trustProxy, 'loopback');

    process.env.TRUST_PROXY = 'true';
    resetConfigCache();
    assert.equal(getConfig().trustProxy, 'loopback');

    process.env.TRUST_PROXY = '1';
    resetConfigCache();
    assert.equal(getConfig().trustProxy, 1);

    process.env.TRUST_PROXY = '2';
    resetConfigCache();
    assert.equal(getConfig().trustProxy, 2);

    for (const invalid of ['invalid', '0', '10', '-1', '1.5', 'all']) {
      process.env.TRUST_PROXY = invalid;
      resetConfigCache();
      assert.equal(getConfig().trustProxy, false, `Expected "${invalid}" to fall back to false`);
    }
  });

  it('gives NEXTSHIELD_* precedence over legacy NEXUS_* for sandboxMode, hostExecEnabled, and dataDir', () => {
    const legacyDir = path.join(os.tmpdir(), 'legacy-nexus-dir');
    const nextShieldDir = path.join(os.tmpdir(), 'nextshield-dir');

    // Legacy fallback works when NEXTSHIELD_* is unset
    process.env.NEXUS_SANDBOX_MODE = 'true';
    process.env.NEXUS_ENABLE_HOST_EXEC = 'true';
    process.env.NEXUS_DATA_DIR = legacyDir;
    resetConfigCache();
    assert.equal(getConfig().sandboxMode, true);
    assert.equal(getConfig().hostExecEnabled, true);
    assert.equal(getConfig().dataDir, path.resolve(legacyDir));

    // NEXTSHIELD_* overrides NEXUS_* even when false/different path
    process.env.NEXTSHIELD_SANDBOX_MODE = 'false';
    process.env.NEXTSHIELD_ENABLE_HOST_EXEC = 'false';
    process.env.NEXTSHIELD_DATA_DIR = nextShieldDir;
    resetConfigCache();
    assert.equal(getConfig().sandboxMode, false);
    assert.equal(getConfig().hostExecEnabled, false);
    assert.equal(getConfig().dataDir, path.resolve(nextShieldDir));
  });

  it('validates PANEL_PUBLIC_URL http/https origins and ignores invalid URLs', () => {
    process.env.PANEL_PUBLIC_URL = 'https://panel.example.com:8443/some/path?x=1';
    resetConfigCache();
    assert.equal(getConfig().publicUrl, 'https://panel.example.com:8443');

    process.env.PANEL_PUBLIC_URL = 'http://198.51.100.10:3000/';
    resetConfigCache();
    assert.equal(getConfig().publicUrl, 'http://198.51.100.10:3000');

    for (const invalid of ['not-a-url', 'ftp://panel.example.com', 'javascript:alert(1)']) {
      process.env.PANEL_PUBLIC_URL = invalid;
      resetConfigCache();
      assert.equal(getConfig().publicUrl, '', `Expected "${invalid}" to be ignored`);
    }
  });

  it('defaults COOKIE_SAME_SITE to lax and parses valid values safely', () => {
    assert.equal(getConfig().cookieSameSite, 'lax');

    process.env.COOKIE_SAME_SITE = 'Strict';
    resetConfigCache();
    assert.equal(getConfig().cookieSameSite, 'strict');

    process.env.COOKIE_SAME_SITE = 'none';
    resetConfigCache();
    assert.equal(getConfig().cookieSameSite, 'none');

    process.env.COOKIE_SAME_SITE = 'bogus';
    resetConfigCache();
    assert.equal(getConfig().cookieSameSite, 'lax');
  });
});

describe('crypto.ts', () => {
  let savedEnv: EnvSnapshot;
  let tempDir: string;

  beforeEach(() => {
    savedEnv = snapshotEnv();
    clearManagedEnv();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nextshield-crypto-'));
    process.env.NEXTSHIELD_DATA_DIR = tempDir;
    resetConfigCache();
  });

  afterEach(() => {
    restoreEnv(savedEnv);
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('throws an explicit Error when VAULT_SECRET is shorter than 16 characters', () => {
    process.env.VAULT_SECRET = 'short-secret-15';
    resetCryptoCache();
    assert.throws(() => getVaultKey(), /VAULT_SECRET must be at least 16 characters/);
  });

  it('persists .vault_secret in NEXTSHIELD_DATA_DIR when VAULT_SECRET is unset and decrypts after cache reset', () => {
    const plaintext = 'PersistedVaultSecret!2026';
    const ciphertext = encryptSecret(plaintext);
    const secretFile = path.join(tempDir, '.vault_secret');

    assert.equal(fs.existsSync(secretFile), true);
    const persisted = fs.readFileSync(secretFile, 'utf8').trim();
    assert.ok(persisted.length >= 16);

    resetCryptoCache();
    resetConfigCache();

    const decrypted = tryDecryptSecret(ciphertext);
    assert.deepEqual(decrypted, { ok: true, value: plaintext });
  });

  it('tryDecryptSecret handles empty input and tampered/wrong-key ciphertext without throwing', () => {
    assert.deepEqual(tryDecryptSecret(''), { ok: true, value: '' });
    assert.deepEqual(tryDecryptSecret(null), { ok: true, value: '' });
    assert.deepEqual(tryDecryptSecret(undefined), { ok: true, value: '' });

    process.env.VAULT_SECRET = 'first-vault-secret-at-least-32-chars!!';
    resetCryptoCache();
    const ciphertext = encryptSecret('SensitiveTunnelPassword');

    // Tampered auth tag/ciphertext
    const tampered = ciphertext.slice(0, -4) + 'dead';
    assert.deepEqual(tryDecryptSecret(tampered), { ok: false, value: '' });
    assert.deepEqual(tryDecryptSecret('malformed-without-colons'), { ok: false, value: '' });

    // Wrong key
    process.env.VAULT_SECRET = 'second-different-vault-secret-32chars!';
    resetCryptoCache();
    assert.deepEqual(tryDecryptSecret(ciphertext), { ok: false, value: '' });
  });

  it('hashPasswordAsync and verifyPasswordAsync round-trip succeeds for valid password and fails for wrong password', async () => {
    const hash = await hashPasswordAsync('StrongPass#2026');
    assert.equal(await verifyPasswordAsync('StrongPass#2026', hash), true);
    assert.equal(await verifyPasswordAsync('WrongPass#2026', hash), false);
    assert.equal(await verifyPasswordAsync('StrongPass#2026', 'invalid-hash'), false);
  });

  it('generateEd25519SshKeyPair and normalizeSshPrivateKey produce ssh2-parseable OpenSSH Ed25519 private keys with matching public key', () => {
    const kp = generateEd25519SshKeyPair();
    assert.ok(kp.privateKeyPem.startsWith('-----BEGIN OPENSSH PRIVATE KEY-----'));
    assert.ok(kp.publicKeyOpenSsh.endsWith(' nextshield-control-plane'));

    const parsed = ssh2.utils.parseKey(kp.privateKeyPem);
    assert.ok(!(parsed instanceof Error) && !Array.isArray(parsed), `Expected ssh2 to parse key: ${parsed}`);
    assert.equal(parsed.type, 'ssh-ed25519');
    const pubB64FromParsed = parsed.getPublicSSH().toString('base64');
    assert.equal(kp.publicKeyOpenSsh.split(' ')[1], pubB64FromParsed);

    // Also verify legacy PKCS#8 Ed25519 PEM converts cleanly for ssh2
    const legacy = crypto.generateKeyPairSync('ed25519');
    const pkcs8Pem = legacy.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const converted = normalizeSshPrivateKey(pkcs8Pem);
    const parsedLegacy = ssh2.utils.parseKey(converted);
    assert.ok(!(parsedLegacy instanceof Error) && !Array.isArray(parsedLegacy));
    assert.equal(parsedLegacy.type, 'ssh-ed25519');
  });
});

describe('validators.ts', () => {
  it('isValidIpAddress accepts valid IPv4/IPv6 and rejects invalid strings', () => {
    assert.equal(isValidIpAddress('1.1.1.1'), true);
    assert.equal(isValidIpAddress('8.8.8.8'), true);
    assert.equal(isValidIpAddress('2001:db8::1'), true);
    assert.equal(isValidIpAddress('::1'), true);

    assert.equal(isValidIpAddress('::::'), false);
    assert.equal(isValidIpAddress('999.1.1.1'), false);
    assert.equal(isValidIpAddress('not-an-ip'), false);
  });

  it('isPrivateOrLoopbackIp and isDisallowedRemoteHost block internal/loopback targets and allow public targets', () => {
    const blockedIps = ['127.0.0.1', '169.254.169.254', '::1', '::ffff:127.0.0.1', '0.0.0.0'];
    for (const ip of blockedIps) {
      assert.equal(isPrivateOrLoopbackIp(ip), true, `Expected isPrivateOrLoopbackIp("${ip}") === true`);
      assert.equal(isDisallowedRemoteHost(ip), true, `Expected isDisallowedRemoteHost("${ip}") === true`);
    }

    assert.equal(isDisallowedRemoteHost('localhost'), true);
    assert.equal(isDisallowedRemoteHost('LOCALHOST.'), true);
    assert.equal(isDisallowedRemoteHost('sub.localhost'), true);

    for (const allowed of ['1.1.1.1', '8.8.8.8', 'vpn.example.com']) {
      assert.equal(isPrivateOrLoopbackIp(allowed), false, `Expected isPrivateOrLoopbackIp("${allowed}") === false`);
      assert.equal(isDisallowedRemoteHost(allowed), false, `Expected isDisallowedRemoteHost("${allowed}") === false`);
    }
  });
});

describe('middleware/auth.ts', () => {
  let savedEnv: EnvSnapshot;
  let tempDir: string;
  let rawToken: string;

  before(() => {
    savedEnv = snapshotEnv();
    clearManagedEnv();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nextshield-auth-'));
    process.env.NEXTSHIELD_DATA_DIR = tempDir;
    process.env.VAULT_SECRET = 'auth-middleware-test-vault-secret-32!';
    resetConfigCache();
    resetCryptoCache();

    const db = getDb();
    rawToken = 'a'.repeat(32);
    const futureIso = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    db.prepare(
      'INSERT INTO auth_sessions (token, role, subject_id, username, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(sha256Hex(rawToken), 'admin', 1, 'admin', futureIso, new Date().toISOString());
  });

  after(() => {
    try {
      getDb().close();
    } catch {
      // Ignore if already closed
    }
    restoreEnv(savedEnv);
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  afterEach(() => {
    delete process.env.PANEL_PUBLIC_URL;
    delete process.env.COOKIE_SAME_SITE;
    resetConfigCache();
  });

  it('treats req.secure=false as non-HTTPS even when spoofed x-forwarded-proto: https is sent', () => {
    const spoofedReq = createMockReq({
      secure: false,
      headers: { 'x-forwarded-proto': 'https' },
    });
    const mockRes1 = createMockRes();
    setSessionCookie(spoofedReq, mockRes1.res, 'session-token-value');
    const spoofedCookie = mockRes1.getHeader('set-cookie') ?? '';
    assert.equal(spoofedCookie.includes('; Secure'), false);

    const secureReq = createMockReq({ secure: true });
    const mockRes2 = createMockRes();
    setSessionCookie(secureReq, mockRes2.res, 'session-token-value');
    const secureCookie = mockRes2.getHeader('set-cookie') ?? '';
    assert.equal(secureCookie.includes('; Secure'), true);
  });

  it('verifySameOriginForCookieMutation accepts same-origin and NextShield/NexusConnect headers and rejects cross-origin mutations', () => {
    const cookieHeader = `${SESSION_COOKIE_NAME}=${rawToken}`;

    // Custom header NextShield & NexusConnect accepted even without Origin
    for (const xrw of ['NextShield', 'NexusConnect']) {
      let nextCalled = false;
      const req = createMockReq({
        method: 'POST',
        headers: {
          cookie: cookieHeader,
          host: 'panel.example.com',
          'x-requested-with': xrw,
        },
      });
      const mockRes = createMockRes();
      requireAuth(req, mockRes.res, (() => {
        nextCalled = true;
      }) as NextFunction);
      assert.equal(nextCalled, true, `Expected X-Requested-With: ${xrw} to pass`);
    }

    // Valid same-origin Origin header accepted
    {
      let nextCalled = false;
      const req = createMockReq({
        method: 'POST',
        protocol: 'https',
        headers: {
          cookie: cookieHeader,
          host: 'panel.example.com',
          origin: 'https://panel.example.com',
        },
      });
      const mockRes = createMockRes();
      requireAuth(req, mockRes.res, (() => {
        nextCalled = true;
      }) as NextFunction);
      assert.equal(nextCalled, true, 'Expected matching Origin to pass');
    }

    // Valid same-origin Referer against PANEL_PUBLIC_URL accepted
    process.env.PANEL_PUBLIC_URL = 'https://vpn.example.com:8443/panel';
    resetConfigCache();
    {
      let nextCalled = false;
      const req = createMockReq({
        method: 'DELETE',
        headers: {
          cookie: cookieHeader,
          referer: 'https://vpn.example.com:8443/servers',
        },
      });
      const mockRes = createMockRes();
      requireAuth(req, mockRes.res, (() => {
        nextCalled = true;
      }) as NextFunction);
      assert.equal(nextCalled, true, 'Expected matching Referer against PANEL_PUBLIC_URL to pass');
    }

    // Mismatched cross-origin Origin rejected with 403
    {
      let nextCalled = false;
      const req = createMockReq({
        method: 'POST',
        headers: {
          cookie: cookieHeader,
          host: 'panel.example.com',
          origin: 'https://evil.attacker.example',
        },
      });
      const mockRes = createMockRes();
      requireAuth(req, mockRes.res, (() => {
        nextCalled = true;
      }) as NextFunction);
      assert.equal(nextCalled, false);
      assert.equal(mockRes.getStatus(), 403);
    }

    // Missing Origin/Referer/X-Requested-With on POST rejected with 403
    {
      let nextCalled = false;
      const req = createMockReq({
        method: 'POST',
        headers: {
          cookie: cookieHeader,
          host: 'panel.example.com',
        },
      });
      const mockRes = createMockRes();
      requireAuth(req, mockRes.res, (() => {
        nextCalled = true;
      }) as NextFunction);
      assert.equal(nextCalled, false);
      assert.equal(mockRes.getStatus(), 403);
    }
  });
});

describe('NodeExecutor.ts', () => {
  let savedEnv: EnvSnapshot;

  beforeEach(() => {
    savedEnv = snapshotEnv();
    clearManagedEnv();
    process.env.NEXTSHIELD_SANDBOX_MODE = 'false';
    process.env.NEXTSHIELD_ENABLE_HOST_EXEC = 'false';
    resetConfigCache();
  });

  afterEach(() => {
    restoreEnv(savedEnv);
  });

  it('returns ok=false and sandbox=false for local execution when sandboxMode=false and hostExecEnabled=false', async () => {
    assert.equal(nodeExecutor.isHostExecutionEnabled(), false);

    const localServer: ServerRecord = {
      id: 1,
      name: 'Local Host',
      ip: '127.0.0.1',
      location: 'Local',
      mode: 'local',
      ssh_port: 22,
      dropbear_port: 443,
      ws_port: 80,
      stunnel_port: 444,
      udpgw_port: 7300,
      enable_dropbear: 1,
      enable_ws: 1,
      enable_stunnel: 1,
      enable_udpgw: 1,
      ssh_username: 'root',
      auth_type: 'local',
      encrypted_secret: '',
    };

    const runRes = await nodeExecutor.run(localServer, 'echo should-not-run');
    assert.equal(runRes.ok, false);
    assert.equal(runRes.sandbox, false);

    const testRes = await nodeExecutor.testConnection({
      ip: '127.0.0.1',
      sshPort: 22,
      sshUsername: 'root',
      authType: 'local',
    });
    assert.equal(testRes.ok, false);
    assert.equal(testRes.sandbox, false);
  });
});
