import { getDb, runInTransaction } from '../db';
import { isValidLinuxUsername } from '../validators';

// Outbound socket ownership only works on OUTPUT. Track reply packets separately
// using conntrack IDs, without altering any packet marks, routes or verdicts.
export const trafficScript = String.raw`import fcntl, json, pwd, re, subprocess
from pathlib import Path

# Only manage our own table. No packet, routing or connection marks are changed.
table = 'inet nextshield_rx'
base = Path('/etc/nexus-panel')
base.mkdir(mode=0o755, exist_ok=True)
lock = open(base / '.quota.lock', 'a')
fcntl.flock(lock, fcntl.LOCK_EX)
users = {}
for entry in (base / 'limits').glob('*.json'):
    try:
        account = pwd.getpwnam(entry.stem)
    except KeyError:
        continue
    if account.pw_uid > 0 and re.fullmatch('[a-z][a-z0-9_-]{2,31}', entry.stem):
        users[account.pw_uid] = entry.stem

def run(*args, data=None):
    return subprocess.run(args, text=True, input=data, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, check=True, timeout=10).stdout

def incoming():
    exists = 'table ' + table in run('nft', 'list', 'tables').splitlines()
    counters = {}
    if exists:
        raw = run('nft', '-j', 'list', 'counters', 'table', *table.split())
        for item in json.loads(raw)['nftables']:
            c = item.get('counter')
            if c:
                counters[c['name']] = c['bytes']
    wanted = {'rx_' + str(uid) + '_' + name.encode().hex(): uid for uid, name in users.items()}
    if not exists or set(counters) != set(wanted) or not (base / "quota.nft").exists():
        prefix = 'table ' + table
        init = ['add ' + prefix,
                'add chain ' + table + ' outbound { type filter hook output priority 5; policy accept; }',
                'add chain ' + table + ' inbound { type filter hook input priority 5; policy accept; }']
        declarations, rules = {}, []
        # Use the connection ID plus both original ports to avoid tuple reuse.
        key = 'ct id . ct original proto-src . ct original proto-dst'
        for name, uid in wanted.items():
            declarations[name] = [
                f'add counter {table} {name}',
                f'add set {table} f{name} {{ typeof {key}; flags dynamic, timeout; timeout 1h; size 65536; }}']
            rules += [
                f'add rule {table} outbound meta skuid {uid} ct direction original update @f{name} {{ {key} }}',
                f'add rule {table} inbound ct direction reply {key} @f{name} counter name {name} return']
        # Keep the counters and flow sets of unchanged accounts across syncs.
        changes = ['flush chain ' + table + ' outbound', 'flush chain ' + table + ' inbound'] if exists else init
        for name in set(counters) - set(wanted):
            if not re.fullmatch('rx_[0-9]+_[0-9a-f]+', name):
                raise ValueError('Unexpected accounting object')
            changes += [f'delete set {table} f{name}', f'delete counter {table} {name}']
        for name in set(wanted) - set(counters):
            changes += declarations[name]
        run('nft', '-f', '-', data='\n'.join(changes + rules) + '\n')
        tmp = base / '.quota.nft.tmp'
        tmp.write_text('\n'.join(init + [line for block in declarations.values() for line in block] + rules) + '\n')
        tmp.replace(base / 'quota.nft')
    return {users[uid]: counters.get(name, 0) for name, uid in wanted.items()}

def outgoing(binary):
    run(binary, '-w', '3', '-C', 'OUTPUT', '-j', 'NEXUS_QUOTA')
    raw = run(binary, '-w', '3', '-L', 'NEXUS_QUOTA', '-v', '-n', '-x')
    found = {}
    for line in raw.splitlines():
        match = re.search(r'^\s*\d+\s+(\d+)\s+RETURN\s+.*owner UID match\s+(\d+)', line)
        if match:
            size, uid = map(int, match.groups())
            if uid in users:
                found[users[uid]] = size
    if len(found) != len(users):
        errors.append(binary + ': missing user counters')
    return found

errors, counters = [], {}
for key, reader in [('rx', incoming), ('tx4', lambda: outgoing('iptables')), ('tx6', lambda: outgoing('ip6tables'))]:
    if key != 'rx' and (sync_only or not users or (key == 'tx6' and not Path('/proc/sys/net/ipv6').exists())):
        continue
    try:
        counters[key] = reader()
    except (OSError, subprocess.SubprocessError, ValueError, KeyError) as exc:
        errors.append(key + ': ' + str(exc)[:160])
if not sync_only:
    print(json.dumps(dict(boot=Path('/proc/sys/kernel/random/boot_id').read_text().strip(), counters=counters, errors=errors)))`;

export function trafficCommand(syncOnly: boolean) {
  const script = [syncOnly ? 'sync_only=True' : 'sync_only=False', trafficScript].join('\n');
  return "printf '%s' '" + Buffer.from(script).toString('base64') + "' | base64 -d | python3 -";
}

export interface TrafficSample {
  boot: string;
  counters: Partial<Record<'tx4' | 'tx6' | 'rx', Record<string, number>>>;
  errors: string[];
}

export interface TrafficRecordOptions {
  /** Monotonic per-node request token assigned by the scheduler before collection. */
  sequence?: number;
  /** Collection generation, bumped after a backup restore to reject pre-restore samples. */
  epoch?: number;
  nowMs?: number;
}

let sampleEpoch = 0;
const issuedSequenceByServer = new Map<number, number>();
const acceptedSequenceByServer = new Map<number, number>();

export interface TrafficRateObservation {
  observedAtMs: number;
  rateBytesPerSec: number | null;
  /** Counter total at the prior complete sample on the same boot (null if none). */
  previousBytes: number | null;
}

// In-memory only: after a panel restart rates are unknown and the predictive
// planner conservatively falls back to the assumed per-node rate.
const rateObservationsByServer = new Map<
  number,
  Map<
    string,
    {
      boot: string;
      totalBytes: number;
      previousBytes: number | null;
      observedAtMs: number;
      rateBytesPerSec: number | null;
    }
  >
>();
const lastCompleteSampleAtByServer = new Map<number, number>();

export function getTrafficRateObservation(
  serverId: number,
  username: string
): TrafficRateObservation | null {
  const entry = rateObservationsByServer.get(serverId)?.get(username);
  if (!entry) return null;
  return {
    observedAtMs: entry.observedAtMs,
    rateBytesPerSec: entry.rateBytesPerSec,
    previousBytes: entry.previousBytes,
  };
}

export function getServerLastCompleteSampleAt(serverId: number): number | null {
  return lastCompleteSampleAtByServer.get(serverId) ?? null;
}

// All node observations refer to the same database generation.
export function currentObservationEpoch(): number {
  return sampleEpoch;
}

/** Allocate a monotonic token before starting a traffic collection on a node. */
export function nextTrafficSampleToken(serverId: number): { sequence: number; epoch: number } {
  const sequence = (issuedSequenceByServer.get(serverId) || 0) + 1;
  issuedSequenceByServer.set(serverId, sequence);
  return { sequence, epoch: sampleEpoch };
}

/** Invalidate samples that were collected before a backup restore committed. */
export function invalidateTrafficSampleState(): void {
  sampleEpoch += 1;
  acceptedSequenceByServer.clear();
  rateObservationsByServer.clear();
  lastCompleteSampleAtByServer.clear();
}

export interface TrafficRecordResult {
  applied: boolean;
  checkedAt: string | null;
}

// A lost SSH response or a failed SQLite write must not erase traffic.
// Commit each absolute counter and its billed delta in the same transaction.
export function recordTraffic(
  serverId: number,
  sample: TrafficSample,
  options: TrafficRecordOptions = {}
): TrafficRecordResult {
  if (!sample?.boot || typeof sample.boot !== 'string' || !Array.isArray(sample.errors) || !sample.counters || typeof sample.counters !== 'object') {
    throw Error('Invalid traffic snapshot');
  }
  for (const [source, totals] of Object.entries(sample.counters)) {
    if (!['tx4', 'tx6', 'rx'].includes(source)) throw Error('Unexpected traffic source');
    if (!totals || typeof totals !== 'object') throw Error('Invalid traffic counter');
    for (const [username, bytes] of Object.entries(totals)) {
      if (!isValidLinuxUsername(username) || !Number.isSafeInteger(bytes) || bytes < 0) throw Error('Invalid traffic counter');
    }
  }

  if (options.epoch !== undefined && options.epoch !== sampleEpoch) {
    return { applied: false, checkedAt: null };
  }
  if (options.sequence !== undefined) {
    const lastSequence = acceptedSequenceByServer.get(serverId);
    if (lastSequence !== undefined && options.sequence <= lastSequence) {
      return { applied: false, checkedAt: null };
    }
  }

  const db = getDb();
  const prior = db.prepare('SELECT boot, bytes FROM usage_checkpoints WHERE server_id = ? AND user_id = ? AND source = ?');
  const save = db.prepare('INSERT OR REPLACE INTO usage_checkpoints (server_id,user_id,source,boot,bytes) VALUES (?,?,?,?,?)');
  const lookup = db.prepare('SELECT id FROM users WHERE username = ?');
  const charge = db.prepare('UPDATE users SET used_bytes = used_bytes + ? WHERE id = ?');
  const completed = !sample.errors.length && Boolean(sample.counters.rx);
  const checkedAt = completed ? new Date(options.nowMs ?? Date.now()).toISOString() : null;
  const trafficReason = completed ? '' : classifyTrafficErrors(sample.errors, sample.counters);

  runInTransaction(() => {
    for (const [source, totals] of Object.entries(sample.counters)) {
      for (const [username, bytes] of Object.entries(totals)) {
        const user = lookup.get(username);
        if (!user) continue;
        const last = prior.get(serverId, user.id, source) as { boot: string; bytes: number } | undefined;
        // Restored backups contain historical usage but no node-local checkpoints.
        const delta = last?.boot === 'baseline' ? 0 :
          last && last.boot === sample.boot && bytes >= last.bytes ? bytes - last.bytes : bytes;
        if (delta > 0) charge.run(delta, user.id);
        // Persist zero/rewound counters too: otherwise the next sample after a local
        // counter reset would incorrectly subtract the old higher checkpoint.
        if (!last || last.boot !== sample.boot || last.bytes !== bytes) {
          save.run(serverId, user.id, source, sample.boot, bytes);
        }
      }
    }
    db.prepare(
      "UPDATE servers SET traffic_checked_at = ?, traffic_status = ?, traffic_reason = ? WHERE id = ?"
    ).run(checkedAt, completed ? 'ok' : 'incomplete', trafficReason, serverId);
  });

  if (options.sequence !== undefined) {
    acceptedSequenceByServer.set(serverId, options.sequence);
  }

  if (completed) {
    const observedAtMs = options.nowMs ?? Date.now();
    lastCompleteSampleAtByServer.set(serverId, observedAtMs);
    let perUser = rateObservationsByServer.get(serverId);
    if (!perUser) {
      perUser = new Map();
      rateObservationsByServer.set(serverId, perUser);
    }
    const totalsByUser = new Map<string, number>();
    for (const [source, totals] of Object.entries(sample.counters)) {
      if (!totals) continue;
      for (const [username, bytes] of Object.entries(totals)) {
        if (typeof bytes !== 'number' || !Number.isFinite(bytes)) continue;
        if (source !== 'rx' && source !== 'tx4' && source !== 'tx6') continue;
        totalsByUser.set(username, (totalsByUser.get(username) || 0) + bytes);
      }
    }
    for (const [username, totalBytes] of totalsByUser) {
      const previous = perUser.get(username);
      let rateBytesPerSec: number | null = null;
      if (
        previous &&
        previous.boot === sample.boot &&
        observedAtMs > previous.observedAtMs &&
        totalBytes >= previous.totalBytes
      ) {
        rateBytesPerSec = ((totalBytes - previous.totalBytes) * 1000) / (observedAtMs - previous.observedAtMs);
      }
      perUser.set(username, {
        boot: sample.boot,
        totalBytes,
        previousBytes: previous && previous.boot === sample.boot ? previous.totalBytes : null,
        observedAtMs,
        rateBytesPerSec,
      });
    }
  }
  return { applied: true, checkedAt };
}

/** Convert raw probe errors to a short, non-sensitive status code. */
export function classifyTrafficErrors(
  errors: string[],
  counters?: TrafficSample['counters']
): string {
  const joined = (errors || []).join(' ').toLowerCase();
  if (joined.includes('rx')) return 'rx_counter_unavailable';
  if (joined.includes('tx4') || joined.includes('iptables')) return 'tx_ipv4_counter_unavailable';
  if (joined.includes('tx6') || joined.includes('ip6tables')) return 'tx_ipv6_counter_unavailable';
  if (joined.includes('timeout')) return 'traffic_probe_timeout';
  if (errors?.length) return 'traffic_counters_incomplete';
  if (!counters?.rx) return 'rx_counter_missing';
  return 'traffic_incomplete';
}

/**
 * Mark a node's usage snapshot as stale without erasing last known totals.
 * A failed/invalid probe never resets usage to zero; it only records an
 * incomplete status and a safe reason code.
 */
export function markTrafficUnavailable(serverId: number, reasonCode = 'traffic_probe_failed'): void {
  try {
    const safeCode = /^[a-z0-9_]{3,48}$/.test(reasonCode) ? reasonCode : 'traffic_probe_failed';
    getDb()
      .prepare("UPDATE servers SET traffic_checked_at = NULL, traffic_status = 'incomplete', traffic_reason = ? WHERE id = ?")
      .run(safeCode, serverId);
  } catch {
    // Best effort: a health/collection failure must not crash the scheduler.
  }
}
