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

// A lost SSH response or a failed SQLite write must not erase traffic.
// Commit each absolute counter and its billed delta in the same transaction.
export function recordTraffic(serverId: number, sample: TrafficSample) {
  const db = getDb();
  if (!sample?.boot || typeof sample.boot !== 'string' || !Array.isArray(sample.errors)) throw Error('Invalid traffic snapshot');
  const prior = db.prepare('SELECT boot, bytes FROM usage_checkpoints WHERE server_id = ? AND user_id = ? AND source = ?');
  const save = db.prepare('INSERT OR REPLACE INTO usage_checkpoints (server_id,user_id,source,boot,bytes) VALUES (?,?,?,?,?)');
  const lookup = db.prepare('SELECT id FROM users WHERE username = ?');
  const charge = db.prepare('UPDATE users SET used_bytes = used_bytes + ? WHERE id = ?');
  runInTransaction(() => {
    for (const [source, totals] of Object.entries(sample.counters)) {
      if (!['tx4', 'tx6', 'rx'].includes(source)) throw Error('Unexpected traffic source');
      for (const [username, bytes] of Object.entries(totals)) {
        if (!isValidLinuxUsername(username) || !Number.isSafeInteger(bytes) || bytes < 0) throw Error('Invalid traffic counter');
        const user = lookup.get(username);
        if (!user) continue;
        const last = prior.get(serverId, user.id, source) as { boot: string; bytes: number } | undefined;
        // Restored backups contain historical usage but no node-local checkpoints.
        const delta = last?.boot === 'baseline' ? 0 :
          last && last.boot === sample.boot && bytes >= last.bytes ? bytes - last.bytes : bytes;
        if (delta > 0) charge.run(delta, user.id);
        if (!last || last.boot !== sample.boot || delta) save.run(serverId, user.id, source, sample.boot, bytes);
      }
    }
    const completed = !sample.errors.length && sample.counters.rx;
    db.prepare('UPDATE servers SET traffic_checked_at = ? WHERE id = ?').run(completed ? new Date().toISOString() : null, serverId);
  });
}
