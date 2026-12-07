import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  decryptSecret,
  encryptSecret,
  generateEd25519SshKeyPair,
  getVaultKey,
  hashPassword,
  isVaultSecretConfigured,
  resetVaultKeyCache,
  verifyPassword,
} from '../crypto';
import {
  buildBase64SubscriptionFeed,
  buildBatchUserSyncScript,
  computeEffectiveUserStatus,
  computeGroupServerDiff,
  computeNetworkMbps,
  evaluateClusterSessionLimits,
} from './rules';

test('crypto: versioned v1 AES-256-GCM encrypt/decrypt round-trip & legacy 3-part backward compatibility', () => {
  const prevSecret = process.env.VAULT_SECRET;
  process.env.VAULT_SECRET = 'nexus-unit-test-vault-secret-32-chars!!';
  resetVaultKeyCache();

  try {
    assert.equal(isVaultSecretConfigured(), true);
    const key1 = getVaultKey();
    const key2 = getVaultKey();
    assert.strictEqual(key1, key2, 'Vault key should be cached across calls');

    const secret = 'Super$ecretTunnelPass#2026';
    const enc = encryptSecret(secret);
    assert.ok(enc.startsWith('v1:'), 'New ciphertexts must carry versioned v1: prefix');
    assert.equal(decryptSecret(enc), secret);

    // Simulate legacy 3-part (iv:tag:data) format encrypted with the same key
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key1, iv);
    const legacyData = Buffer.concat([cipher.update('legacy-secret-value', 'utf8'), cipher.final()]);
    const legacyTag = cipher.getAuthTag();
    const legacyPayload = `${iv.toString('hex')}:${legacyTag.toString('hex')}:${legacyData.toString('hex')}`;
    assert.equal(decryptSecret(legacyPayload), 'legacy-secret-value');

    // Tampered ciphertext must fail cleanly and return empty string
    assert.equal(decryptSecret(enc.slice(0, -2) + '00'), '');
  } finally {
    if (prevSecret === undefined) delete process.env.VAULT_SECRET;
    else process.env.VAULT_SECRET = prevSecret;
    resetVaultKeyCache();
  }
});

test('crypto: scrypt password hashing & Ed25519 keypair generation', () => {
  const hash = hashPassword('AdminPass!99');
  assert.equal(verifyPassword('AdminPass!99', hash), true);
  assert.equal(verifyPassword('WrongPass!99', hash), false);

  const kp = generateEd25519SshKeyPair('nexus-test');
  assert.ok(kp.privateKeyPem.includes('BEGIN PRIVATE KEY'));
  assert.ok(kp.publicKeyOpenSsh.startsWith('ssh-ed25519 '));
  assert.ok(kp.fingerprint.startsWith('SHA256:'));
});

test('rules: computeEffectiveUserStatus handles disabled, quota_exceeded, expired, and active', () => {
  const now = Date.parse('2026-06-01T12:00:00.000Z');
  assert.equal(
    computeEffectiveUserStatus(
      { status: 'disabled', quota_bytes: 0, used_bytes: 0, expires_at: null },
      now
    ),
    'disabled'
  );
  assert.equal(
    computeEffectiveUserStatus(
      { status: 'active', quota_bytes: 1000, used_bytes: 1000, expires_at: null },
      now
    ),
    'quota_exceeded'
  );
  assert.equal(
    computeEffectiveUserStatus(
      { status: 'active', quota_bytes: 0, used_bytes: 500, expires_at: '2026-06-01T11:59:59.000Z' },
      now
    ),
    'expired'
  );
  assert.equal(
    computeEffectiveUserStatus(
      { status: 'active', quota_bytes: 2000, used_bytes: 500, expires_at: '2026-06-02T00:00:00.000Z' },
      now
    ),
    'active'
  );
});

test('rules: evaluateClusterSessionLimits enforces global maxConnections across multiple nodes', () => {
  const sessions = [
    { serverId: 1, serverName: 'DE-1', username: 'alice', pid: 101, clientIp: '1.1.1.1', protocol: 'OpenSSH', startedAt: '2026-06-01T10:00:00Z' },
    { serverId: 2, serverName: 'NL-1', username: 'alice', pid: 202, clientIp: '1.1.1.2', protocol: 'OpenSSH', startedAt: '2026-06-01T10:01:00Z' },
    { serverId: 3, serverName: 'FR-1', username: 'alice', pid: 303, clientIp: '1.1.1.3', protocol: 'Dropbear', startedAt: '2026-06-01T10:02:00Z' },
    { serverId: 1, serverName: 'DE-1', username: 'bob', pid: 404, clientIp: '2.2.2.2', protocol: 'OpenSSH', startedAt: '2026-06-01T10:03:00Z' },
  ];
  const limits = new Map<string, number>([
    ['alice', 2],
    ['bob', 1],
  ]);

  const { kept, excess } = evaluateClusterSessionLimits(sessions, limits);
  assert.equal(kept.length, 3);
  assert.equal(excess.length, 1);
  assert.equal(excess[0].username, 'alice');
  assert.equal(excess[0].serverId, 3);
  assert.equal(excess[0].pid, 303);
});

test('rules: buildBatchUserSyncScript generates single atomic chpasswd script and rejects shell injection', () => {
  const script = buildBatchUserSyncScript([
    {
      username: 'vpn_alpha',
      password: 'AlphaPass#1',
      expiresAt: '2026-12-31T00:00:00.000Z',
      maxConnections: 2,
      quotaBytes: 50_000_000_000,
      locked: false,
    },
    {
      username: 'vpn_beta',
      password: 'BetaPass#2',
      expiresAt: null,
      maxConnections: 1,
      quotaBytes: 0,
      locked: true,
    },
  ]);

  assert.ok(script.includes('useradd -M -s /usr/sbin/nologin -G nexus-vpn vpn_alpha'));
  assert.ok(script.includes('usermod -L vpn_beta'));
  assert.ok(script.includes('| chpasswd'));

  // Injection attempt in username must throw
  assert.throws(() =>
    buildBatchUserSyncScript([
      {
        username: 'bad;rm -rf /',
        password: 'ValidPass123',
        expiresAt: null,
        maxConnections: 1,
        quotaBytes: 0,
        locked: false,
      },
    ])
  );
});

test('rules: computeGroupServerDiff, computeNetworkMbps, and buildBase64SubscriptionFeed', () => {
  const diff = computeGroupServerDiff([1, 2, 3], [2, 3, 4, 5]);
  assert.deepEqual(diff.added, [4, 5]);
  assert.deepEqual(diff.removed, [1]);

  // 10 MB over 8 seconds = 10 Mbps
  const speed = computeNetworkMbps(
    { rxBytes: 1_000_000, txBytes: 2_000_000, timestampMs: 1000 },
    { rxBytes: 11_000_000, txBytes: 7_000_000, timestampMs: 9000 }
  );
  assert.equal(speed.networkInMbps, 10);
  assert.equal(speed.networkOutMbps, 5);

  const feedB64 = buildBase64SubscriptionFeed('alice', 'p@ss#1', [
    { name: 'DE Edge', ip: '203.0.113.10', sshPort: 22 },
  ]);
  const decoded = Buffer.from(feedB64, 'base64').toString('utf8');
  assert.equal(decoded, 'ssh://alice:p%40ss%231@203.0.113.10:22#DE%20Edge');
});
