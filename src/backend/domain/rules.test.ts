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
  DEFAULT_PREDICTIVE_QUOTA_POLICY,
  effectivePredictiveRate,
  observationKey,
  planPredictiveQuotaPolls,
  type PredictiveAccountInput,
  type PredictiveObservationInput,
  type PredictiveServerInput,
} from './quotaPredictive';
import {
  buildBase64SubscriptionFeed,
  buildBatchUserSyncScript,
  computeEffectiveUserStatus,
  computeGroupServerDiff,
  computeNetworkMbps,
  DROPBEAR_PRIMARY_FALLBACK_MARKER,
  DROPBEAR_ROOT_WORKER_MARKER,
  evaluateClusterSessionLimits,
  evaluateDropbearCompatibility,
  formatLinuxAccountExpiry,
  isDropbearOfferedForAccount,
  isLimitedVpnAccount,
  normalizeDropbearCompatStatus,
  linuxExpiryDateStartMs,
  parseDropbearFallback,
  parseDropbearSessions,
  parsePrimarySessionProbe,
} from './rules';
import {
  evaluateSessionStopFromProbe,
  simulateQuotaTimeline,
  summarizeRestrictionEnforcement,
} from './enforcement';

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
  assert.ok(kp.privateKeyPem.includes('BEGIN OPENSSH PRIVATE KEY'));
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

  // maxConnections === 0 means unlimited — never kick any session
  const unlimLimits = new Map<string, number>([['alice', 0], ['bob', 0]]);
  const unlimResult = evaluateClusterSessionLimits(sessions, unlimLimits);
  assert.equal(unlimResult.kept.length, 4);
  assert.equal(unlimResult.excess.length, 0);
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
      maxConnections: 0,
      quotaBytes: 0,
      locked: true,
    },
  ]);

  assert.ok(script.includes('useradd -M -s /usr/sbin/nologin -g nexus-vpn vpn_alpha'));
  assert.ok(script.includes('usermod -L vpn_beta'));
  assert.ok(script.includes('chage -E -1 vpn_beta'));
  assert.ok(script.includes(Buffer.from(JSON.stringify({
    username: 'vpn_beta',
    maxConnections: 0,
    quotaBytes: 0,
    expiresAt: null,
    locked: true,
  }), 'utf8').toString('base64')));
  assert.ok(script.includes('| chpasswd'));
  assert.ok(script.includes('iptables -A NEXUS_QUOTA -m owner --uid-owner "$U_UID" -j RETURN'));
  assert.ok(script.includes('ip6tables -A NEXUS_QUOTA -m owner --uid-owner "$U_UID" -j RETURN'));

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
    { name: 'IPv6 Edge', ip: '2001:db8::1', sshPort: 22 },
    { name: 'Already Bracketed', ip: '[2001:db8::2]', sshPort: 443 },
  ]);
  const decoded = Buffer.from(feedB64, 'base64').toString('utf8');
  assert.equal(
    decoded,
    [
      'ssh://alice:p%40ss%231@203.0.113.10:22#DE%20Edge',
      'ssh://alice:p%40ss%231@[2001:db8::1]:22#IPv6%20Edge',
      'ssh://alice:p%40ss%231@[2001:db8::2]:443#Already%20Bracketed',
    ].join('\n')
  );
});

test('rules: parseDropbearSessions correlates live password/pubkey IPv4/IPv6 sessions and filters master/dead/root', () => {
  const psOutput = [
    '  100     1 dropbear',
    ' 1001   100 dropbear',
    ' 1002   100 dropbear',
    ' 1003   100 dropbear',
    ' 1004   100 sshd',
  ].join('\n');

  const authLogOutput = [
    "May 01 10:00:00 node dropbear[1001]: Password auth succeeded for 'vpn_alice' from 198.51.100.25:51234",
    "May 01 10:01:00 node dropbear[1002]: Pubkey auth succeeded for 'vpn_bob' from [2001:db8::42]:44110",
    "May 01 10:02:00 node dropbear[1003]: Password auth succeeded for 'root' from 203.0.113.9:33001",
    "May 01 10:03:00 node dropbear[9999]: Password auth succeeded for 'vpn_dead' from 203.0.113.77:22001",
    "May 01 10:04:00 node dropbear[100]: Password auth succeeded for 'vpn_master' from 203.0.113.88:22002",
  ].join('\n');

  const sessions = parseDropbearSessions(psOutput, authLogOutput);
  assert.deepEqual(sessions, [
    { pid: 1001, username: 'vpn_alice', clientIp: '198.51.100.25', protocol: 'dropbear' },
    { pid: 1002, username: 'vpn_bob', clientIp: '2001:db8::42', protocol: 'dropbear' },
  ]);
});

test('rules: Dropbear parsing handles duplicate PIDs, multiple connections per user, IPv6, and max-length usernames', () => {
  const longName = 'vpn_' + 'a'.repeat(28); // 32 chars, valid Linux username limit
  const tooLong = 'vpn_' + 'b'.repeat(29); // 33 chars, must be rejected
  const psOutput = [
    '  100     1 dropbear',
    ' 2001   100 dropbear',
    ' 2001   100 dropbear', // duplicate process row for the same PID
    ' 2002   100 dropbear',
    ' 2003   100 dropbear',
    ' 2004   100 dropbear',
    ' 2005   100 dropbear',
  ].join('\n');
  const authLogOutput = [
    `May 01 10:00:00 node dropbear[2001]: Password auth succeeded for '${longName}' from 198.51.100.1:1000`,
    "May 01 10:00:01 node dropbear[2001]: Pubkey auth succeeded for 'vpn_latest' from 2001:db8::1:1001",
    "May 01 10:00:02 node dropbear[2002]: Password auth succeeded for 'vpn_multi' from 198.51.100.2:2000",
    "May 01 10:00:03 node dropbear[2003]: Password auth succeeded for 'vpn_multi' from [2001:db8::2]:2001",
    `May 01 10:00:04 node dropbear[2004]: Password auth succeeded for '${longName}' from [2001:db8::3]:3000`,
    `May 01 10:00:05 node dropbear[2005]: Password auth succeeded for '${tooLong}' from 198.51.100.5:5000`,
  ].join('\n');
  const sessions = parseDropbearSessions(psOutput, authLogOutput);
  assert.deepEqual(sessions, [
    { pid: 2001, username: 'vpn_latest', clientIp: '2001:db8::1', protocol: 'dropbear' },
    { pid: 2002, username: 'vpn_multi', clientIp: '198.51.100.2', protocol: 'dropbear' },
    { pid: 2003, username: 'vpn_multi', clientIp: '2001:db8::2', protocol: 'dropbear' },
    { pid: 2004, username: longName, clientIp: '2001:db8::3', protocol: 'dropbear' },
  ]);
  assert.equal(sessions.filter(s => s.username === 'vpn_multi').length, 2, 'different PIDs for one user remain separate connections');
  assert.equal(sessions.some(s => s.username === tooLong), false);
});

test('rules: primary session probe keeps missing addresses empty and only requests Dropbear auth-log fallback when needed', () => {
  const longName = 'vpn_' + 'c'.repeat(28);
  const complete = parsePrimarySessionProbe([
    `3001|${longName}|198.51.100.10|dropbear`,
    '3002|vpn_same|2001:db8::42|dropbear',
    '3003|vpn_same|[2001:db8::43]|dropbear',
    '3003|duplicate_ignored|198.51.100.99|dropbear',
    '3004|vpn_ssh||openssh',
    '3005|vpn_legacy|Connected|dropbear',
  ].join('\n'));
  assert.equal(complete.needsDropbearFallback, true, 'a legacy/empty Dropbear address asks for log fallback');
  assert.equal(complete.sessions.length, 5);
  assert.equal(complete.sessions.find(s => s.pid === 3001)?.username, longName);
  assert.equal(complete.sessions.filter(s => s.username === 'vpn_same').length, 2);
  assert.equal(complete.sessions.find(s => s.pid === 3003)?.clientIp, '2001:db8::43');
  assert.equal(complete.sessions.find(s => s.pid === 3004)?.clientIp, '');
  assert.equal(complete.sessions.find(s => s.pid === 3005)?.clientIp, '');
  assert.equal(complete.sessions.some(s => s.clientIp === 'Connected'), false);

  const normal = parsePrimarySessionProbe('4001|vpn_ok|203.0.113.5|dropbear\n4002|vpn_ok2||openssh');
  assert.equal(normal.needsDropbearFallback, false, 'OpenSSH without peer does not trigger Dropbear log fallback');
  const marker = parsePrimarySessionProbe(`4001|vpn_ok|203.0.113.5|dropbear\n${DROPBEAR_PRIMARY_FALLBACK_MARKER}`);
  assert.equal(marker.needsDropbearFallback, true, 'explicit marker triggers fallback even if all printed rows had addresses');
  const reversed = parsePrimarySessionProbe(`${DROPBEAR_PRIMARY_FALLBACK_MARKER}\n4001|vpn_ok|203.0.113.5|dropbear`);
  assert.equal(reversed.needsDropbearFallback, true);

  const rootWorker = parsePrimarySessionProbe(`${DROPBEAR_ROOT_WORKER_MARKER}\n4001|vpn_ok|203.0.113.5|dropbear`);
  assert.equal(rootWorker.rootDropbearWorkers, 1);
  assert.equal(rootWorker.needsDropbearFallback, true);
  assert.equal(rootWorker.sessions.length, 1, 'root marker must not become a user session');
});

test('rules: strict Dropbear fallback never attributes root/mismatched processes and capability decision is explicit', () => {
  const psOutput = [
    ' 5001 100 0 dropbear',
    ' 5002 100 1001 dropbear',
    ' 5003 100 1003 dropbear',
  ].join('\n');
  const authLog = [
    "May 01 10:00:00 node dropbear[5001]: Password auth succeeded for 'vpn_alice' from 198.51.100.1:1000",
    "May 01 10:00:01 node dropbear[5002]: Password auth succeeded for 'vpn_alice' from 198.51.100.2:1001",
    "May 01 10:00:02 node dropbear[5003]: Password auth succeeded for 'vpn_bob' from 198.51.100.3:1002",
  ].join('\n');
  const passwd = ['vpn_alice:1001', 'vpn_bob:1002'].join('\n');
  const parsed = parseDropbearFallback(psOutput, authLog, passwd);
  assert.equal(parsed.rootWorkers, 1, 'root-owned post-auth worker is counted, not emitted as a session');
  assert.equal(parsed.sessions.some(s => s.pid === 5001), false, 'root process must never be attributed to user');
  assert.equal(parsed.sessions.some(s => s.pid === 5002), true);
  assert.equal(parsed.sessions.some(s => s.pid === 5003), false, 'UID/username mismatch must be rejected');
  assert.equal(parsed.uidMismatchWorkers, 1);

  const rootDecision = evaluateDropbearCompatibility({ rootWorkers: 1 });
  assert.equal(rootDecision.status, 'unreliable');
  assert.equal(rootDecision.recommended, false);
  assert.equal(rootDecision.reasonCode, 'dropbear_worker_runs_as_root');
  const reliable = evaluateDropbearCompatibility({ rootWorkers: 0, uidMismatchWorkers: 0, unmappedWorkers: 0 });
  assert.equal(reliable.status, 'reliable');
  assert.equal(reliable.recommended, true);
  const incomplete = evaluateDropbearCompatibility({ unmappedWorkers: 1 });
  assert.equal(incomplete.status, 'incomplete');
  assert.equal(incomplete.recommended, false);
});

test('rules: exact UTC expiry maps to non-early Linux chage ceiling date across midnight, midday, first-connect and unlimited', () => {
  // Exact midnight UTC can use the same calendar date (chage -E date with TZ=UTC locks at 00:00 that day).
  assert.equal(formatLinuxAccountExpiry('2026-12-27T00:00:00.000Z'), '2026-12-27');
  assert.equal(linuxExpiryDateStartMs('2026-12-27T00:00:00.000Z'), Date.parse('2026-12-27T00:00:00.000Z'));
  // Midday UTC must use next calendar date so chage does not cut 15 hours early.
  assert.equal(formatLinuxAccountExpiry('2026-12-27T15:00:00.000Z'), '2026-12-28');
  assert.equal(formatLinuxAccountExpiry('2026-12-27T23:59:59.999Z'), '2026-12-28');
  assert.ok(linuxExpiryDateStartMs('2026-12-27T15:00:00.000Z')! > Date.parse('2026-12-27T15:00:00.000Z'));
  // Unlimited stays -1; invalid non-null never silently becomes unlimited.
  assert.equal(formatLinuxAccountExpiry(null), '-1');
  assert.equal(formatLinuxAccountExpiry(undefined), '-1');
  assert.throws(() => formatLinuxAccountExpiry('not-a-date'));

  // First-connect start computes exact UTC instant, and the OS ceiling date is never earlier.
  const start = Date.parse('2026-12-27T21:30:00.000Z');
  const firstConnectExpiry = new Date(start + 2 * 24 * 60 * 60 * 1000).toISOString();
  assert.equal(firstConnectExpiry, '2026-12-29T21:30:00.000Z');
  assert.equal(formatLinuxAccountExpiry(firstConnectExpiry), '2026-12-30');
  assert.ok(linuxExpiryDateStartMs(firstConnectExpiry)! > Date.parse(firstConnectExpiry));

  const batch = buildBatchUserSyncScript([
    { username: 'exp_user', password: 'Pass#1234', expiresAt: '2026-12-27T15:00:00.000Z', maxConnections: 1, quotaBytes: 0, locked: false },
    { username: 'mid_user', password: 'Pass#1234', expiresAt: '2026-12-27T00:00:00.000Z', maxConnections: 1, quotaBytes: 0, locked: false },
    { username: 'unlim_user', password: 'Pass#1234', expiresAt: null, maxConnections: 0, quotaBytes: 0, locked: false },
  ]);
  assert.ok(batch.includes('TZ=UTC chage -E 2026-12-28 exp_user'));
  assert.ok(batch.includes('TZ=UTC chage -E 2026-12-27 mid_user'));
  assert.ok(batch.includes('TZ=UTC chage -E -1 unlim_user'));
});

test('enforcement: command success, stop confirmation and unknown node are separate; invalid data stays unconfirmed', () => {
  const appliedButUnconfirmed = summarizeRestrictionEnforcement(
    [
      {
        serverId: 1,
        serverName: 'A',
        reachability: 'reachable',
        command: 'applied',
        sessionsStopped: 'not_stopped',
        reasonCode: 'sessions_still_active',
        queued: false,
      },
    ],
    1
  );
  assert.equal(appliedButUnconfirmed.status, 'command_succeeded_stop_unconfirmed');
  assert.equal(appliedButUnconfirmed.confirmed, false);
  assert.equal(appliedButUnconfirmed.commandAppliedCount, 1);
  assert.equal(appliedButUnconfirmed.stopConfirmedCount, 0);

  const unknownNode = summarizeRestrictionEnforcement(
    [
      {
        serverId: 2,
        serverName: 'B',
        reachability: 'unknown',
        command: 'unknown',
        sessionsStopped: 'unknown',
        reasonCode: 'node_status_unknown_queued',
        queued: true,
      },
    ],
    1
  );
  assert.equal(unknownNode.status, 'queued');
  assert.equal(unknownNode.unknownNodeCount, 1);

  assert.equal(evaluateSessionStopFromProbe(null, 'u').sessionsStopped, 'unknown');
  assert.equal(evaluateSessionStopFromProbe({ ok: false, sessions: [] }, 'u').sessionsStopped, 'unknown');
  assert.equal(
    evaluateSessionStopFromProbe({ sessions: [] }, 'u').sessionsStopped,
    'unknown',
    'missing ok status is not a successful probe'
  );
  assert.equal(
    evaluateSessionStopFromProbe({ ok: true, sessions: [], incomplete: true, warnings: ['dropbear_worker_runs_as_root'] }, 'u').sessionsStopped,
    'unknown',
    'unreliable probe must never confirm stop just because no session row is present'
  );
  assert.equal(
    evaluateSessionStopFromProbe({ ok: true, sessions: [{ username: 'u', pid: 123 }], incomplete: false }, 'u').sessionsStopped,
    'not_stopped'
  );
  assert.equal(
    evaluateSessionStopFromProbe({ ok: true, sessions: [], incomplete: false }, 'u').sessionsStopped,
    'confirmed'
  );
});

test('enforcement: quota timeline models 3 start phases with separate stage times and reports overshoot bytes/percent', () => {
  const period = 20_000;
  const phases = [0, period / 3, (2 * period) / 3];
  const results = phases.map(startPhaseMs =>
    simulateQuotaTimeline({
      rateBytesPerSec: 204_800,
      quotaBytes: 5_368_709,
      volumeBytes: 10_485_760,
      samplePeriodMs: period,
      startPhaseMs,
      sampleLatencyMs: 0,
      decisionLatencyMs: 0,
      lockResponseLatencyMs: 0,
      stopConfirmLatencyMs: 0,
    })
  );
  for (const r of results) {
    assert.ok(r.thresholdCrossedAtMs <= r.sampleReceivedAtMs);
    assert.ok(r.sampleReceivedAtMs <= r.decisionAtMs);
    assert.ok(r.decisionAtMs <= r.lockResponseAtMs);
    assert.ok(r.lockResponseAtMs <= r.lastByteAtMs);
    assert.ok(r.overshootBytes >= 0);
    assert.ok(r.overshootPercent >= 0);
  }
  // Different phase offsets must produce different sampling/polling observations.
  assert.notEqual(Math.round(results[0].sampleReceivedAtMs), Math.round(results[1].sampleReceivedAtMs));
  assert.notEqual(Math.round(results[1].sampleReceivedAtMs), Math.round(results[2].sampleReceivedAtMs));
});

test('predictive quota planner: pre-first plan, unobserved rate is not zero, sudden start fallback, per-node coalescing and budget', () => {
  const policy = DEFAULT_PREDICTIVE_QUOTA_POLICY;
  const account = (username: string, servers: number[], quota = 5_368_709): PredictiveAccountInput => ({
    username,
    status: 'active',
    quotaBytes: quota,
    usedBytes: 0,
    assignedServerIds: servers,
  });
  const servers: PredictiveServerInput[] = [
    { id: 1, pollable: true },
    { id: 2, pollable: true },
  ];
  const emptyObs = new Map<string, PredictiveObservationInput>();
  const monitored = new Map<string, number>([['u1', 0]]);

  // Pre-first sample: two nodes with assumed rate => due before the 20 s base tick.
  const preFirst = planPredictiveQuotaPolls({
    nowMs: 0,
    accounts: [account('u1', [1, 2])],
    servers,
    observations: emptyObs,
    monitoredSinceByUser: monitored,
    nextBaseTickAtMs: 20_000,
  });
  assert.equal(preFirst.dueServerIds.length, 0);
  assert.ok(preFirst.nextDueAtMs !== null && preFirst.nextDueAtMs < 20_000);
  assert.ok(preFirst.nextDueAtMs! > 10_000, 'plan should be close to projected crossing minus margin');
  const dueNow = planPredictiveQuotaPolls({
    nowMs: preFirst.nextDueAtMs!,
    accounts: [account('u1', [1, 2])],
    servers,
    observations: emptyObs,
    monitoredSinceByUser: monitored,
  });
  assert.deepEqual(dueNow.dueServerIds.sort(), [1, 2]);

  // Unobserved single node is never projected as zero: rate equals assumed * safety.
  assert.equal(
    effectivePredictiveRate(undefined, policy),
    policy.assumedRateBytesPerSecPerNode * policy.rateSafetyFactor
  );
  const singleQuota = 1_000_000;
  const singleNode = planPredictiveQuotaPolls({
    nowMs: 0,
    accounts: [account('u1', [1], singleQuota)],
    servers: [servers[0]],
    observations: emptyObs,
    monitoredSinceByUser: monitored,
  });
  assert.ok(singleNode.nextDueAtMs !== null, 'unobserved rate must not make the plan never fire');
  assert.ok(
    Math.abs(
      singleNode.nextDueAtMs! -
        ((singleQuota / (policy.assumedRateBytesPerSecPerNode * policy.rateSafetyFactor)) * 1000 - policy.latencyMarginMs)
    ) < 1
  );

  // Sudden start after idle: positive average rate with previousBytes=0 cannot
  // drop below the assumed per-node rate. Observed steady rate is trusted.
  assert.equal(
    effectivePredictiveRate({ observedAtMs: 10_000, rateBytesPerSec: 1_000, previousBytes: 0 }, policy),
    policy.assumedRateBytesPerSecPerNode * policy.rateSafetyFactor
  );
  assert.equal(
    effectivePredictiveRate({ observedAtMs: 10_000, rateBytesPerSec: 20_000, previousBytes: 5_000 }, policy),
    20_000 * policy.rateSafetyFactor
  );

  // Multiple accounts on the same node produce ONE node plan/poll, not one per user.
  const multi = planPredictiveQuotaPolls({
    nowMs: 10_300,
    accounts: [account('u1', [1], singleQuota), account('u2', [1], singleQuota), account('u3', [1], singleQuota)],
    servers: [{ id: 1, pollable: true }],
    observations: emptyObs,
    monitoredSinceByUser: new Map([
      ['u1', 0],
      ['u2', 0],
      ['u3', 0],
    ]),
  });
  assert.deepEqual(multi.dueServerIds, [1]);
  assert.equal(multi.serverPlans.length, 1);
  assert.deepEqual(multi.serverPlans[0].accounts.sort(), ['u1', 'u2', 'u3']);

  // Rolling-window budget and minimum spacing bound extra polls per node.
  const capped = planPredictiveQuotaPolls({
    nowMs: 10_300,
    accounts: [account('u1', [1], singleQuota)],
    servers: [
      {
        id: 1,
        pollable: true,
        lastExtraPollAtMs: 10_300,
        extraPollTimesMs: [10_200],
      },
    ],
    observations: emptyObs,
    monitoredSinceByUser: monitored,
  });
  assert.equal(capped.dueServerIds.length, 0);
  assert.ok(capped.nextDueAtMs !== null && capped.nextDueAtMs >= 10_300 + policy.minExtraIntervalMs);

  const budgeted = planPredictiveQuotaPolls({
    nowMs: 10_300,
    accounts: [account('u1', [1], singleQuota)],
    servers: [
      {
        id: 1,
        pollable: true,
        lastExtraPollAtMs: 0,
        extraPollTimesMs: new Array(policy.maxExtraPollsPerNodePerWindow).fill(1_000),
      },
    ],
    observations: emptyObs,
    monitoredSinceByUser: monitored,
  });
  assert.equal(budgeted.dueServerIds.length, 0);
  assert.ok(budgeted.nextDueAtMs === null || budgeted.nextDueAtMs >= 1_000 + policy.budgetWindowMs);

  // Unlimited accounts and offline/cooldown nodes never receive extra polls.
  const unlimited = planPredictiveQuotaPolls({
    nowMs: 10_300,
    accounts: [account('u1', [1], 0)],
    servers: [{ id: 1, pollable: true }],
    observations: emptyObs,
    monitoredSinceByUser: monitored,
  });
  assert.equal(unlimited.dueServerIds.length, 0);
  assert.equal(unlimited.serverPlans.length, 0);
  const offline = planPredictiveQuotaPolls({
    nowMs: 10_300,
    accounts: [account('u1', [1], singleQuota)],
    servers: [{ id: 1, pollable: false }],
    observations: emptyObs,
    monitoredSinceByUser: monitored,
  });
  assert.equal(offline.dueServerIds.length, 0);
  assert.equal(offline.serverPlans.length, 0);
  const cooldown = planPredictiveQuotaPolls({
    nowMs: 10_300,
    accounts: [account('u1', [1], singleQuota)],
    servers: [{ id: 1, pollable: true, cooldownUntilMs: 30_000 }],
    observations: emptyObs,
    monitoredSinceByUser: monitored,
  });
  assert.equal(cooldown.dueServerIds.length, 0);
  assert.equal(cooldown.serverPlans.length, 0);

  // An observation newer than base-tick skip boundary is left for the base tick.
  const baseCovers = planPredictiveQuotaPolls({
    nowMs: 0,
    accounts: [account('u1', [1])],
    servers: [servers[0]],
    observations: new Map<string, PredictiveObservationInput>([
      [observationKey(1, 'u1'), { observedAtMs: 0, rateBytesPerSec: 1, previousBytes: 1 }],
    ]),
    monitoredSinceByUser: monitored,
    nextBaseTickAtMs: 5_000,
  });
  assert.equal(baseCovers.serverPlans.length, 0);
});

test('Dropbear compatibility: unknown is not confirmed, limited accounts only get Dropbear when reliable, install/default-off decisions', () => {
  assert.equal(normalizeDropbearCompatStatus(''), 'unknown');
  assert.equal(normalizeDropbearCompatStatus(null), 'unknown');
  assert.equal(normalizeDropbearCompatStatus('weird'), 'unknown');
  assert.equal(normalizeDropbearCompatStatus('reliable'), 'reliable');
  assert.equal(normalizeDropbearCompatStatus('unreliable'), 'unreliable');
  assert.equal(normalizeDropbearCompatStatus('incomplete'), 'incomplete');

  const limitedByQuota = { quota_bytes: 1000, max_connections: 0, expiry_mode: 'unlimited' };
  const limitedByExpiry = { quota_bytes: 0, max_connections: 0, expiry_mode: 'fixed' };
  const limitedByConnections = { quota_bytes: 0, max_connections: 2, expiry_mode: 'unlimited' };
  const fullyUnlimited = { quota_bytes: 0, max_connections: 0, expiry_mode: 'unlimited' };
  assert.equal(isLimitedVpnAccount(limitedByQuota), true);
  assert.equal(isLimitedVpnAccount(limitedByExpiry), true);
  assert.equal(isLimitedVpnAccount(limitedByConnections), true);
  assert.equal(isLimitedVpnAccount(fullyUnlimited), false);

  for (const account of [limitedByQuota, limitedByExpiry, limitedByConnections]) {
    assert.equal(isDropbearOfferedForAccount(account, 'reliable'), true);
    assert.equal(isDropbearOfferedForAccount(account, 'unknown'), false, 'unknown must not be treated as confirmed');
    assert.equal(isDropbearOfferedForAccount(account, ''), false, 'empty status must not be treated as confirmed');
    assert.equal(isDropbearOfferedForAccount(account, 'incomplete'), false);
    assert.equal(isDropbearOfferedForAccount(account, 'unreliable'), false);
  }
  assert.equal(isDropbearOfferedForAccount(fullyUnlimited, 'reliable'), true);
  assert.equal(isDropbearOfferedForAccount(fullyUnlimited, 'unreliable'), false);
  assert.equal(isDropbearOfferedForAccount(fullyUnlimited, 'incomplete'), false);
  assert.equal(isDropbearOfferedForAccount(fullyUnlimited, 'unknown'), true);
});
