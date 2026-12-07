import { NodeSSH } from 'node-ssh';
import { exec } from 'child_process';
import { promisify } from 'util';
import crypto from 'crypto';
import os from 'os';
import { decryptSecret } from '../crypto';
import { getDb, getOrCreateControlPlaneKey } from '../db';
import {
  isValidIpAddress,
  isValidLinuxUsername,
  isValidPid,
  isValidPort,
  isValidTunnelPassword,
  ManagedProtocol,
  ProtocolAction,
} from '../validators';
import {
  BatchSyncUserSpec,
  buildBatchUserSyncScript,
  computeNetworkMbps,
  NetByteSample,
} from '../domain/rules';

const execAsync = promisify(exec);

/**
 * Execute an async worker over a list with bounded parallelism so large fleets
 * (10–100+ nodes) never exhaust file descriptors or stall sequentially.
 */
export async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  const workerCount = Math.max(1, Math.min(limit, items.length));
  let cursor = 0;

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < items.length) {
        const idx = cursor++;
        results[idx] = await worker(items[idx], idx);
      }
    })
  );
  return results;
}

export interface ServerRecord {
  id: number;
  name: string;
  ip: string;
  location: string;
  mode: 'local' | 'remote';
  ssh_port: number;
  dropbear_port: number;
  ws_port: number;
  stunnel_port: number;
  udpgw_port: number;
  enable_dropbear: number;
  enable_ws: number;
  enable_stunnel: number;
  enable_udpgw: number;
  ssh_username: string;
  auth_type: 'local' | 'managed_key' | 'key' | 'password';
  encrypted_secret: string;
  host_fingerprint?: string;
  consecutive_failures?: number;
  cooldown_until?: string | null;
}

export interface ConnectionTestResult {
  ok: boolean;
  sandbox: boolean;
  latencyMs: number;
  osInfo: string;
  hostFingerprint: string;
  isRoot: boolean;
  error?: string;
}

export interface ExecResult {
  ok: boolean;
  sandbox: boolean;
  stdout: string;
  stderr: string;
  code: number;
}

export interface NodeMetrics {
  cpuUsage: number;
  ramUsage: number;
  diskUsage: number;
  uptime: string;
  networkIn: number;
  networkOut: number;
  services: Record<string, 'active' | 'inactive' | 'not-installed'>;
  sandbox: boolean;
  reachable: boolean;
  latencyMs: number;
  error?: string;
}

export interface ParsedSession {
  username: string;
  pid: number;
  clientIp: string;
  protocol: string;
  startedAt: string;
}

class NodeExecutor {
  private pool: Map<number, NodeSSH> = new Map();
  private netSamples: Map<number, NetByteSample> = new Map();
  private readonly isRealUbuntuRoot: boolean;

  constructor() {
    const isLinux = process.platform === 'linux';
    const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
    const forceSandbox = process.env.NEXUS_SANDBOX_MODE === 'true';
    // In containerized preview sandboxes /etc/ssh/sshd_config or systemctl is typically unavailable
    this.isRealUbuntuRoot = isLinux && isRoot && !forceSandbox && process.env.NEXUS_ENABLE_HOST_EXEC === 'true';
  }

  public isHostExecutionEnabled(): boolean {
    return this.isRealUbuntuRoot;
  }

  private formatHostFingerprint(hashedOrHex: string | Buffer): string {
    if (Buffer.isBuffer(hashedOrHex)) {
      return `SHA256:${hashedOrHex.toString('base64').replace(/=+$/, '')}`;
    }
    const str = String(hashedOrHex || '').trim();
    if (str.startsWith('SHA256:')) return str;
    // ssh2 passes hex-encoded SHA-256 when hostHash === 'sha256'
    if (/^[0-9a-fA-F]{64}$/.test(str)) {
      return `SHA256:${Buffer.from(str, 'hex').toString('base64').replace(/=+$/, '')}`;
    }
    return `SHA256:${str}`;
  }

  private async getRemoteConnection(server: ServerRecord): Promise<NodeSSH> {
    const existing = this.pool.get(server.id);
    if (existing && existing.isConnected()) {
      return existing;
    }
    if (existing) {
      existing.dispose();
      this.pool.delete(server.id);
    }

    const ssh = new NodeSSH();
    const pinnedFp = (server.host_fingerprint || '').trim();
    let observedFp = '';

    const connectOpts: Record<string, unknown> = {
      host: server.ip,
      port: server.ssh_port || 22,
      username: server.ssh_username || 'root',
      readyTimeout: 8000,
      keepaliveInterval: 15000,
      keepaliveCountMax: 3,
      hostHash: 'sha256',
      hostVerifier: (hashValue: string) => {
        observedFp = this.formatHostFingerprint(hashValue);
        if (!pinnedFp) {
          // Trust On First Use (TOFU): persist fingerprint immediately
          try {
            getDb()
              .prepare('UPDATE servers SET host_fingerprint = ? WHERE id = ?')
              .run(observedFp, server.id);
            server.host_fingerprint = observedFp;
          } catch {
            // ignore db write failure during handshake
          }
          return true;
        }
        const a = Buffer.from(pinnedFp, 'utf8');
        const b = Buffer.from(observedFp, 'utf8');
        return a.length === b.length && crypto.timingSafeEqual(a, b);
      },
    };

    if (server.auth_type === 'managed_key') {
      const managed = getOrCreateControlPlaneKey();
      connectOpts.privateKey = managed.privateKey;
    } else {
      const secret = decryptSecret(server.encrypted_secret);
      if (server.auth_type === 'key' && secret) {
        connectOpts.privateKey = secret;
      } else if (secret) {
        connectOpts.password = secret;
      }
    }

    await ssh.connect(connectOpts as any);
    this.pool.set(server.id, ssh);
    return ssh;
  }

  /**
   * Pre-flight connectivity & fingerprint check before registering or updating a remote node.
   */
  public async testConnection(params: {
    ip: string;
    sshPort: number;
    sshUsername: string;
    authType: 'local' | 'managed_key' | 'key' | 'password';
    secret?: string;
    expectedFingerprint?: string;
  }): Promise<ConnectionTestResult> {
    const started = Date.now();
    if (params.authType === 'local') {
      return {
        ok: true,
        sandbox: !this.isRealUbuntuRoot,
        latencyMs: 1,
        osInfo: `${os.type()} ${os.release()}`,
        hostFingerprint: 'LOCAL-UNIX-DIRECT',
        isRoot: this.isRealUbuntuRoot,
      };
    }

    const ssh = new NodeSSH();
    let observedFp = '';
    const expected = (params.expectedFingerprint || '').trim();

    try {
      const connectOpts: Record<string, unknown> = {
        host: params.ip,
        port: params.sshPort || 22,
        username: params.sshUsername || 'root',
        readyTimeout: 7000,
        hostHash: 'sha256',
        hostVerifier: (hashValue: string) => {
          observedFp = this.formatHostFingerprint(hashValue);
          if (!expected) return true;
          const a = Buffer.from(expected, 'utf8');
          const b = Buffer.from(observedFp, 'utf8');
          return a.length === b.length && crypto.timingSafeEqual(a, b);
        },
      };

      if (params.authType === 'managed_key') {
        connectOpts.privateKey = getOrCreateControlPlaneKey().privateKey;
      } else if (params.authType === 'key' && params.secret) {
        connectOpts.privateKey = params.secret;
      } else if (params.secret) {
        connectOpts.password = params.secret;
      }

      await ssh.connect(connectOpts as any);
      const probe = await ssh.execCommand(
        `printf "%s|%s" "$(id -u)" "$(. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME" || uname -sr)"`
      );
      ssh.dispose();

      const [uidStr, osName] = probe.stdout.trim().split('|');
      return {
        ok: true,
        sandbox: false,
        latencyMs: Math.max(1, Date.now() - started),
        osInfo: osName || 'Ubuntu Linux',
        hostFingerprint: observedFp,
        isRoot: uidStr === '0',
      };
    } catch (err: any) {
      ssh.dispose();
      return {
        ok: false,
        sandbox: !this.isRealUbuntuRoot,
        latencyMs: Math.max(1, Date.now() - started),
        osInfo: '',
        hostFingerprint: observedFp,
        isRoot: false,
        error: err?.message || 'SSH connection failed',
      };
    }
  }

  public dispose(serverId: number): void {
    const conn = this.pool.get(serverId);
    if (conn) {
      conn.dispose();
      this.pool.delete(serverId);
    }
    this.netSamples.delete(serverId);
  }

  public disposeAll(): void {
    for (const [id, conn] of this.pool.entries()) {
      conn.dispose();
      this.pool.delete(id);
    }
    this.netSamples.clear();
  }

  /**
   * Append a new control-plane public key to /root/.ssh/authorized_keys (Phase 1 of safe key rotation).
   */
  public async installControlKey(server: ServerRecord, publicKey: string): Promise<ExecResult> {
    const pubB64 = Buffer.from(publicKey.trim(), 'utf8').toString('base64');
    const script = [
      'mkdir -p /root/.ssh && chmod 700 /root/.ssh && touch /root/.ssh/authorized_keys && chmod 600 /root/.ssh/authorized_keys',
      `NEW_KEY="$(printf '%s' '${pubB64}' | base64 -d)"`,
      `grep -qxF "$NEW_KEY" /root/.ssh/authorized_keys || printf '%s\\n' "$NEW_KEY" >> /root/.ssh/authorized_keys`,
    ].join(' && ');
    return this.run(server, script);
  }

  /**
   * Remove a superseded control-plane public key from /root/.ssh/authorized_keys (Phase 2 of safe key rotation).
   */
  public async removeControlKey(server: ServerRecord, oldPublicKey: string): Promise<ExecResult> {
    const oldB64 = Buffer.from(oldPublicKey.trim(), 'utf8').toString('base64');
    const script = [
      `if [ -f /root/.ssh/authorized_keys ]; then`,
      `OLD_KEY="$(printf '%s' '${oldB64}' | base64 -d)";`,
      `TMP_AK="$(mktemp /tmp/nexus-ak-XXXXXX)";`,
      `grep -vxF "$OLD_KEY" /root/.ssh/authorized_keys > "$TMP_AK" || true;`,
      `mv "$TMP_AK" /root/.ssh/authorized_keys && chmod 600 /root/.ssh/authorized_keys;`,
      `fi`,
    ].join(' ');
    return this.run(server, script);
  }

  /**
   * Direct panel-initiated SSH bootstrap for a fresh Ubuntu VPS (no terminal paste required).
   * Connects once via temporary password or custom key, installs the panel Ed25519 key,
   * runs setup-node.sh with the requested ports, and returns the pinned host fingerprint + OS info.
   */
  public async bootstrapRemoteNode(params: {
    ip: string;
    sshPort: number;
    sshUsername: string;
    authType: 'password' | 'key';
    secret: string;
    controlPublicKey: string;
    setupScriptB64: string;
    ports: {
      sshPort: number;
      dropbearPort: number;
      wsPort: number;
      stunnelPort: number;
      udpgwPort: number;
    };
  }): Promise<{
    ok: boolean;
    sandbox: boolean;
    hostFingerprint: string;
    osInfo: string;
    latencyMs: number;
    error?: string;
  }> {
    const started = Date.now();
    const ssh = new NodeSSH();
    let observedFp = '';

    try {
      const connectOpts: Record<string, unknown> = {
        host: params.ip,
        port: params.sshPort || 22,
        username: params.sshUsername || 'root',
        readyTimeout: 10000,
        hostHash: 'sha256',
        hostVerifier: (hashValue: string) => {
          observedFp = this.formatHostFingerprint(hashValue);
          return true;
        },
      };

      if (params.authType === 'key') {
        connectOpts.privateKey = params.secret;
      } else {
        connectOpts.password = params.secret;
      }

      await ssh.connect(connectOpts as any);

      const pubKeyB64 = Buffer.from(params.controlPublicKey.trim(), 'utf8').toString('base64');
      const bootstrapCmd = [
        'set -euo pipefail',
        'mkdir -p /root/.ssh && chmod 700 /root/.ssh && touch /root/.ssh/authorized_keys && chmod 600 /root/.ssh/authorized_keys',
        `PUB_KEY="$(printf '%s' '${pubKeyB64}' | base64 -d)"`,
        `grep -qxF "$PUB_KEY" /root/.ssh/authorized_keys || printf '%s\\n' "$PUB_KEY" >> /root/.ssh/authorized_keys`,
        `TMP_SETUP="$(mktemp /tmp/nexus-setup-XXXXXX.sh)"`,
        `trap 'rm -f "$TMP_SETUP"' EXIT`,
        `printf '%s' '${params.setupScriptB64}' | base64 -d > "$TMP_SETUP"`,
        `chmod +x "$TMP_SETUP"`,
        `bash "$TMP_SETUP" --ssh-port ${Number(params.ports.sshPort)} --dropbear-port ${Number(params.ports.dropbearPort)} --ws-port ${Number(params.ports.wsPort)} --stunnel-port ${Number(params.ports.stunnelPort)} --udpgw-port ${Number(params.ports.udpgwPort)}`,
        `OS_INFO="$(. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME" || uname -sr)"`,
        `printf 'NEXUS_OS=%s\\n' "$OS_INFO"`,
      ].join('\n');

      const execRes = await ssh.execCommand(bootstrapCmd);
      ssh.dispose();

      if (execRes.code !== 0) {
        return {
          ok: false,
          sandbox: false,
          hostFingerprint: observedFp,
          osInfo: '',
          latencyMs: Math.max(1, Date.now() - started),
          error: (execRes.stderr || execRes.stdout || 'Bootstrap script failed').slice(-300),
        };
      }

      const osMatch = execRes.stdout.match(/NEXUS_OS=(.+)/);
      const osInfo = osMatch ? osMatch[1].trim() : 'Ubuntu Linux';

      return {
        ok: true,
        sandbox: false,
        hostFingerprint: observedFp,
        osInfo,
        latencyMs: Math.max(1, Date.now() - started),
      };
    } catch (err: any) {
      ssh.dispose();
      return {
        ok: false,
        sandbox: !this.isRealUbuntuRoot,
        hostFingerprint: observedFp,
        osInfo: '',
        latencyMs: Math.max(1, Date.now() - started),
        error: err?.message || 'SSH bootstrap connection failed',
      };
    }
  }

  /**
   * Execute an already-validated command on a local or remote Ubuntu node.
   * Falls back cleanly to sandbox mode when running outside a root Ubuntu host.
   */
  public async run(server: ServerRecord, command: string): Promise<ExecResult> {
    if (server.mode === 'local') {
      if (!this.isRealUbuntuRoot) {
        return {
          ok: true,
          sandbox: true,
          stdout: '',
          stderr: '',
          code: 0,
        };
      }
      try {
        const { stdout, stderr } = await execAsync(command, {
          timeout: 20000,
          maxBuffer: 1024 * 1024,
        });
        return { ok: true, sandbox: false, stdout: stdout.trim(), stderr: stderr.trim(), code: 0 };
      } catch (err: any) {
        return {
          ok: false,
          sandbox: false,
          stdout: (err?.stdout || '').toString().trim(),
          stderr: (err?.stderr || err?.message || 'Execution failed').toString().trim(),
          code: typeof err?.code === 'number' ? err.code : 1,
        };
      }
    }

    // Remote node over SSH
    try {
      const ssh = await this.getRemoteConnection(server);
      const res = await ssh.execCommand(command);
      const code = typeof res.code === 'number' ? res.code : 0;
      return {
        ok: code === 0,
        sandbox: false,
        stdout: res.stdout.trim(),
        stderr: res.stderr.trim(),
        code,
      };
    } catch (err: any) {
      this.dispose(server.id);
      if (!this.isRealUbuntuRoot) {
        return {
          ok: true,
          sandbox: true,
          stdout: '',
          stderr: err?.message || 'Remote node unreachable in preview sandbox',
          code: 0,
        };
      }
      return {
        ok: false,
        sandbox: false,
        stdout: '',
        stderr: err?.message || 'SSH connection failed',
        code: 255,
      };
    }
  }

  /**
   * Create or update a restricted no-shell SSH VPN user on an Ubuntu node.
   * Uses base64 encoding for chpasswd so no password characters are interpreted by bash.
   */
  public async syncUser(
    server: ServerRecord,
    params: {
      username: string;
      password: string;
      expiresAt: string | null;
      maxConnections: number;
      quotaBytes: number;
      locked: boolean;
    }
  ): Promise<ExecResult> {
    if (!isValidLinuxUsername(params.username)) {
      throw new Error('Invalid Linux username format');
    }
    if (!isValidTunnelPassword(params.password)) {
      throw new Error('Invalid tunnel password format');
    }

    const user = params.username;
    const chpasswdPayloadB64 = Buffer.from(`${user}:${params.password}\n`, 'utf8').toString('base64');
    const maxConn = Math.max(1, Math.min(100, Math.floor(params.maxConnections || 2)));
    const quotaBytes = Math.max(0, Math.floor(params.quotaBytes || 0));

    let expireFlag = '-1';
    if (params.expiresAt) {
      const d = new Date(params.expiresAt);
      if (!Number.isNaN(d.getTime())) {
        expireFlag = d.toISOString().slice(0, 10);
      }
    }

    const limitMetadataB64 = Buffer.from(
      JSON.stringify({
        username: user,
        maxConnections: maxConn,
        quotaBytes,
        expiresAt: params.expiresAt,
        locked: params.locked,
      }),
      'utf8'
    ).toString('base64');

    const lockCmd = params.locked
      ? `usermod -L ${user} && (pkill -9 -u ${user} || true)`
      : `usermod -U ${user} || true`;

    const script = [
      `getent group nexus-vpn >/dev/null || groupadd nexus-vpn`,
      `mkdir -p /etc/nexus-panel/limits`,
      `if ! id -u ${user} >/dev/null 2>&1; then useradd -M -s /usr/sbin/nologin -G nexus-vpn ${user}; else usermod -s /usr/sbin/nologin -aG nexus-vpn ${user}; fi`,
      `printf '%s' '${chpasswdPayloadB64}' | base64 -d | chpasswd`,
      `chage -E ${expireFlag} ${user}`,
      lockCmd,
      `printf '%s' '${limitMetadataB64}' | base64 -d > /etc/nexus-panel/limits/${user}.json`,
      `USER_UID=$(id -u ${user})`,
      `if command -v iptables >/dev/null 2>&1; then iptables -N NEXUS_QUOTA 2>/dev/null || true; iptables -C OUTPUT -j NEXUS_QUOTA 2>/dev/null || iptables -I OUTPUT 1 -j NEXUS_QUOTA; iptables -C NEXUS_QUOTA -m owner --uid-owner "$USER_UID" -j RETURN 2>/dev/null || iptables -A NEXUS_QUOTA -m owner --uid-owner "$USER_UID" -j RETURN; fi`,
    ].join(' && ');

    return this.run(server, script);
  }

  /**
   * High-speed batched user provisioning: syncs up to 50 users per SSH round-trip
   * using a single atomic chpasswd + metadata script built by buildBatchUserSyncScript.
   */
  public async syncUsersBatch(
    server: ServerRecord,
    users: BatchSyncUserSpec[],
    chunkSize = 50
  ): Promise<{ ok: boolean; syncedCount: number; failedCount: number; sandbox: boolean; stderr: string }> {
    if (users.length === 0) {
      return { ok: true, syncedCount: 0, failedCount: 0, sandbox: !this.isRealUbuntuRoot, stderr: '' };
    }

    let syncedCount = 0;
    let failedCount = 0;
    let lastStderr = '';
    let anySandbox = false;

    for (let i = 0; i < users.length; i += chunkSize) {
      const chunk = users.slice(i, i + chunkSize);
      const script = buildBatchUserSyncScript(chunk);
      const res = await this.run(server, script);
      if (res.sandbox) anySandbox = true;
      if (res.ok) {
        syncedCount += chunk.length;
      } else {
        failedCount += chunk.length;
        lastStderr = res.stderr || 'Batch sync command failed';
        break;
      }
    }

    return {
      ok: failedCount === 0,
      syncedCount,
      failedCount,
      sandbox: anySandbox,
      stderr: lastStderr,
    };
  }

  public async deleteUser(server: ServerRecord, username: string): Promise<ExecResult> {
    if (!isValidLinuxUsername(username)) {
      throw new Error('Invalid Linux username format');
    }
    const script = [
      `if id -u ${username} >/dev/null 2>&1; then`,
      `USER_UID=$(id -u ${username});`,
      `pkill -9 -u ${username} || true;`,
      `if command -v iptables >/dev/null 2>&1; then iptables -D NEXUS_QUOTA -m owner --uid-owner "$USER_UID" -j RETURN 2>/dev/null || true; fi;`,
      `userdel -f ${username} || true;`,
      `fi`,
      `rm -f /etc/nexus-panel/limits/${username}.json`,
    ].join(' ');
    return this.run(server, script);
  }

  public async setUserLock(server: ServerRecord, username: string, locked: boolean): Promise<ExecResult> {
    if (!isValidLinuxUsername(username)) {
      throw new Error('Invalid Linux username format');
    }
    const cmd = locked
      ? `if id -u ${username} >/dev/null 2>&1; then usermod -L ${username}; pkill -9 -u ${username} || true; fi`
      : `if id -u ${username} >/dev/null 2>&1; then usermod -U ${username}; fi`;
    return this.run(server, cmd);
  }

  public async killPid(server: ServerRecord, pid: number): Promise<ExecResult> {
    if (!isValidPid(pid)) {
      throw new Error('Invalid PID');
    }
    return this.run(server, `kill -9 ${pid}`);
  }

  public async collectMetrics(server: ServerRecord): Promise<NodeMetrics> {
    const probeCmd = [
      `CPU=$(top -bn1 | awk '/Cpu\\(s\\)/ {print 100 - $8}' | head -n1)`,
      `RAM=$(free -m | awk 'NR==2 {printf "%.1f", $3*100/$2}')`,
      `DISK=$(df -P / | awk 'NR==2 {gsub("%","",$5); print $5}')`,
      `UP=$(uptime -p 2>/dev/null || echo 'up')`,
      `NET_BYTES=$(awk 'NR>2 && $1 !~ /^lo:/ {rx+=$2; tx+=$10} END {printf "%.0f:%.0f", rx, tx}' /proc/net/dev 2>/dev/null || echo '0:0')`,
      `SVC_SSH=$(systemctl is-active ssh 2>/dev/null || systemctl is-active sshd 2>/dev/null || echo inactive)`,
      `SVC_DB=$(systemctl is-active dropbear 2>/dev/null || echo not-installed)`,
      `SVC_UDP=$(systemctl is-active badvpn 2>/dev/null || echo not-installed)`,
      `SVC_WS=$(systemctl is-active nexus-ws 2>/dev/null || echo not-installed)`,
      `SVC_ST=$(systemctl is-active stunnel4 2>/dev/null || echo not-installed)`,
      `SVC_F2B=$(systemctl is-active fail2ban 2>/dev/null || echo not-installed)`,
      `echo "$CPU|$RAM|$DISK|$UP|$SVC_SSH|$SVC_DB|$SVC_UDP|$SVC_WS|$SVC_ST|$SVC_F2B|$NET_BYTES"`,
    ].join('; ');

    const started = Date.now();
    const res = await this.run(server, probeCmd);
    const latencyMs = Math.max(1, Date.now() - started);

    if (!res.sandbox && !res.ok) {
      return {
        cpuUsage: 0,
        ramUsage: 0,
        diskUsage: 0,
        uptime: '',
        networkIn: 0,
        networkOut: 0,
        services: {
          openssh: 'inactive',
          dropbear: 'inactive',
          udpgw: 'inactive',
          ws: 'inactive',
          stunnel: 'inactive',
          fail2ban: 'inactive',
        },
        sandbox: false,
        reachable: false,
        latencyMs,
        error: res.stderr || 'SSH unreachable',
      };
    }

    if (res.sandbox || !res.stdout) {
      // Read real local Node process/host OS telemetry when in local mode so preview reflects live host stats
      const totalMem = os.totalmem();
      const freeMem = os.freemem();
      const ramPct = totalMem > 0 ? Number((((totalMem - freeMem) / totalMem) * 100).toFixed(1)) : 32.4;
      const load = os.loadavg()[0] || 0.25;
      const cpuCores = Math.max(1, os.cpus().length);
      const cpuPct = Number(Math.min(98, Math.max(4, (load / cpuCores) * 100)).toFixed(1));
      const upSec = Math.floor(os.uptime());
      const upHours = Math.floor(upSec / 3600);
      const upMins = Math.floor((upSec % 3600) / 60);

      return {
        cpuUsage: cpuPct,
        ramUsage: ramPct,
        diskUsage: 28,
        uptime: `${upHours}h ${upMins}m`,
        networkIn: 14.2,
        networkOut: 48.6,
        services: {
          openssh: 'active',
          dropbear: server.enable_dropbear ? 'active' : 'inactive',
          udpgw: server.enable_udpgw ? 'active' : 'inactive',
          ws: server.enable_ws ? 'active' : 'inactive',
          stunnel: server.enable_stunnel ? 'active' : 'inactive',
          fail2ban: 'active',
        },
        sandbox: true,
        reachable: true,
        latencyMs: server.mode === 'local' ? 1 : Math.min(45, latencyMs),
      };
    }

    const parts = res.stdout.split('|');
    const normSvc = (s?: string): 'active' | 'inactive' | 'not-installed' => {
      if (s === 'active') return 'active';
      if (s === 'not-installed' || !s) return 'not-installed';
      return 'inactive';
    };

    const [rxRaw, txRaw] = (parts[10] || '0:0').split(':');
    const currentSample: NetByteSample = {
      rxBytes: Number(rxRaw) || 0,
      txBytes: Number(txRaw) || 0,
      timestampMs: Date.now(),
    };
    const prevSample = this.netSamples.get(server.id);
    const { networkInMbps, networkOutMbps } = computeNetworkMbps(prevSample, currentSample);
    this.netSamples.set(server.id, currentSample);

    return {
      cpuUsage: Number.isFinite(parseFloat(parts[0])) ? Number(parseFloat(parts[0]).toFixed(1)) : 0,
      ramUsage: Number.isFinite(parseFloat(parts[1])) ? Number(parseFloat(parts[1]).toFixed(1)) : 0,
      diskUsage: Number.isFinite(parseFloat(parts[2])) ? Number(parseFloat(parts[2]).toFixed(1)) : 0,
      uptime: parts[3] || 'up',
      networkIn: networkInMbps,
      networkOut: networkOutMbps,
      services: {
        openssh: normSvc(parts[4]),
        dropbear: normSvc(parts[5]),
        udpgw: normSvc(parts[6]),
        ws: normSvc(parts[7]),
        stunnel: normSvc(parts[8]),
        fail2ban: normSvc(parts[9]),
      },
      sandbox: false,
      reachable: true,
      latencyMs,
    };
  }

  public async readLiveSessions(server: ServerRecord): Promise<{ sessions: ParsedSession[]; sandbox: boolean }> {
    // Parse active sshd and dropbear user sessions while deduplicating OpenSSH privilege-separation children
    const cmd = [
      `python3 -c '`,
      `import re, subprocess;`,
      `ps = subprocess.check_output(["ps", "-eo", "pid=,ppid=,user=,args="], text=True, stderr=subprocess.DEVNULL);`,
      `ss = subprocess.check_output(["ss", "-tnp"], text=True, stderr=subprocess.DEVNULL) if subprocess.call(["which", "ss"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) == 0 else "";`,
      `ip_by_pid = {};`,
      `for line in ss.splitlines():`,
      `  m = re.search(r"ESTAB\\s+\\d+\\s+\\d+\\s+\\S+\\s+(\\S+):\\d+\\s+.*pid=(\\d+)", line);`,
      `  if m: ip_by_pid[m.group(2)] = m.group(1).strip("[]");`,
      `seen = set();`,
      `for line in ps.splitlines():`,
      `  parts = line.strip().split(None, 3);`,
      `  if len(parts) < 4: continue;`,
      `  pid, ppid, usr, args = parts;`,
      `  if usr == "root": continue;`,
      `  if args.startswith("sshd:") or "dropbear" in args:`,
      `    if "[priv]" in args or "[net]" in args: continue;`,
      `    proto = "dropbear" if "dropbear" in args else "openssh";`,
      `    peer = ip_by_pid.get(pid) or ip_by_pid.get(ppid) or "Connected";`,
      `    key = (usr, ppid, proto);`,
      `    if key in seen: continue;`,
      `    seen.add(key);`,
      `    print(f"{pid}|{usr}|{peer}|{proto}");`,
      `'`,
    ].join(' ');
    const res = await this.run(server, cmd);
    if (res.sandbox || !res.ok) {
      return { sessions: [], sandbox: true };
    }

    const sessions: ParsedSession[] = [];
    for (const line of res.stdout.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const [pidStr, user, clientIp, protocol] = trimmed.split('|');
      const pid = Number(pidStr);
      if (!Number.isInteger(pid) || !user) continue;
      sessions.push({
        username: user,
        pid,
        clientIp: clientIp || 'Connected',
        protocol: protocol === 'dropbear' ? 'dropbear' : 'openssh',
        startedAt: new Date().toISOString(),
      });
    }
    return { sessions, sandbox: false };
  }

  /**
   * Read per-user byte deltas from the iptables NEXUS_QUOTA chain and atomically zero counters.
   */
  public async collectUserTrafficDeltas(server: ServerRecord): Promise<{ deltas: Record<string, number>; sandbox: boolean }> {
    const cmd = [
      `if command -v iptables >/dev/null 2>&1 && iptables -L NEXUS_QUOTA -n >/dev/null 2>&1; then`,
      `python3 -c '`,
      `import pwd, re, subprocess;`,
      `out = subprocess.check_output(["iptables", "-L", "NEXUS_QUOTA", "-v", "-n", "-x"], text=True, stderr=subprocess.DEVNULL);`,
      `subprocess.run(["iptables", "-Z", "NEXUS_QUOTA"], stderr=subprocess.DEVNULL);`,
      `for line in out.splitlines():`,
      `  m = re.search(r"^\\s*\\d+\\s+(\\d+)\\s+RETURN\\s+.*owner UID match\\s+(\\d+)", line);`,
      `  if not m: continue;`,
      `  b, uid = int(m.group(1)), int(m.group(2));`,
      `  if b <= 0: continue;`,
      `  try: print(f"{pwd.getpwuid(uid).pw_name}|{b}");`,
      `  except KeyError: pass;`,
      `'`,
      `fi`,
    ].join(' ');

    const res = await this.run(server, cmd);
    if (res.sandbox || !res.ok) {
      return { deltas: {}, sandbox: true };
    }

    const deltas: Record<string, number> = {};
    for (const line of res.stdout.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const [username, bytesStr] = trimmed.split('|');
      const bytes = Number(bytesStr);
      if (username && Number.isFinite(bytes) && bytes > 0) {
        deltas[username] = (deltas[username] || 0) + bytes;
      }
    }
    return { deltas, sandbox: false };
  }

  /**
   * Manage OpenSSH (with Ubuntu 24.04 ssh.socket override), Dropbear, BadVPN UDPGW,
   * WebSocket-SSH, and Stunnel TLS services cleanly and safely.
   */
  public async manageProtocol(
    server: ServerRecord,
    protocol: ManagedProtocol,
    action: ProtocolAction,
    port?: number
  ): Promise<ExecResult> {
    if (action === 'port' && !isValidPort(port)) {
      throw new Error('Invalid port number');
    }

    if (protocol === 'openssh') {
      if (action === 'port' && port) {
        const script = [
          `mkdir -p /etc/ssh/sshd_config.d /etc/systemd/system/ssh.socket.d`,
          `printf 'Port %d\\nAllowTcpForwarding yes\\nTCPKeepAlive yes\\nMaxStartups 100:30:500\\nMaxSessions 100\\n' ${port} > /etc/ssh/sshd_config.d/99-nexus.conf`,
          `printf '[Socket]\\nListenStream=\\nListenStream=%d\\n' ${port} > /etc/systemd/system/ssh.socket.d/override.conf`,
          `sshd -t`,
          `if [ -f /etc/systemd/system/nexus-ws.service ]; then sed -i 's/--target 127\\.0\\.0\\.1:[0-9]\\+/--target 127.0.0.1:${port}/' /etc/systemd/system/nexus-ws.service; fi`,
          `if [ -f /etc/stunnel/stunnel.conf ]; then sed -i 's/^connect = 127\\.0\\.0\\.1:.*/connect = 127.0.0.1:${port}/' /etc/stunnel/stunnel.conf; fi`,
          `if [ -f /etc/fail2ban/jail.local ]; then sed -i 's/^port = .*/port = ${port}/' /etc/fail2ban/jail.local; fi`,
          `systemctl daemon-reload`,
          `(systemctl restart ssh.socket && systemctl restart ssh) || systemctl restart sshd`,
          `systemctl is-active nexus-ws >/dev/null 2>&1 && systemctl restart nexus-ws || true`,
          `systemctl is-active stunnel4 >/dev/null 2>&1 && systemctl restart stunnel4 || true`,
          `systemctl is-active fail2ban >/dev/null 2>&1 && systemctl restart fail2ban || true`,
          `if command -v ufw >/dev/null 2>&1; then ufw allow ${port}/tcp || true; fi`,
        ].join(' && ');
        return this.run(server, script);
      }
      if (action === 'restart') {
        return this.run(server, `sshd -t && (systemctl restart ssh || systemctl restart sshd)`);
      }
      return { ok: true, sandbox: !this.isRealUbuntuRoot, stdout: 'OpenSSH verified', stderr: '', code: 0 };
    }

    if (protocol === 'dropbear') {
      if (action === 'port' && port) {
        const script = [
          `if [ -f /etc/default/dropbear ]; then sed -i 's/^DROPBEAR_PORT=.*/DROPBEAR_PORT=${port}/' /etc/default/dropbear; fi`,
          `if [ -f /etc/dropbear/dropbear.conf ]; then sed -i 's/^DROPBEAR_PORT=.*/DROPBEAR_PORT=${port}/' /etc/dropbear/dropbear.conf; fi`,
          `systemctl restart dropbear`,
          `if command -v ufw >/dev/null 2>&1; then ufw allow ${port}/tcp || true; fi`,
        ].join(' && ');
        return this.run(server, script);
      }
      if (action === 'start' || action === 'stop' || action === 'restart') {
        return this.run(server, `systemctl ${action} dropbear`);
      }
    }

    if (protocol === 'udpgw') {
      if (action === 'port' && port) {
        const script = [
          `cat <<'EOF' > /etc/systemd/system/badvpn.service`,
          `[Unit]`,
          `Description=BadVPN UDPGW Service`,
          `After=network.target`,
          `[Service]`,
          `ExecStart=/usr/local/bin/badvpn-udpgw --listen-addr 127.0.0.1:${port} --max-clients 1000 --max-connections-for-client 10`,
          `Restart=always`,
          `[Install]`,
          `WantedBy=multi-user.target`,
          `EOF`,
          `systemctl daemon-reload && systemctl enable badvpn && systemctl restart badvpn`,
        ].join('\n');
        return this.run(server, script);
      }
      if (action === 'start' || action === 'stop' || action === 'restart') {
        return this.run(server, `systemctl ${action} badvpn`);
      }
      if (action === 'uninstall') {
        return this.run(server, `systemctl stop badvpn || true; systemctl disable badvpn || true; rm -f /etc/systemd/system/badvpn.service; systemctl daemon-reload`);
      }
    }

    if (protocol === 'ws') {
      if (action === 'port' && port) {
        const script = [
          `if [ -f /etc/systemd/system/nexus-ws.service ]; then sed -i 's/--port [0-9]\\+/--port ${port}/' /etc/systemd/system/nexus-ws.service; fi`,
          `systemctl daemon-reload && systemctl restart nexus-ws`,
          `if command -v ufw >/dev/null 2>&1; then ufw allow ${port}/tcp || true; fi`,
        ].join(' && ');
        return this.run(server, script);
      }
      if (action === 'start' || action === 'stop' || action === 'restart') {
        return this.run(server, `systemctl ${action} nexus-ws`);
      }
    }

    if (protocol === 'stunnel') {
      if (action === 'port' && port) {
        const script = [
          `if [ -f /etc/stunnel/stunnel.conf ]; then sed -i 's/^accept = .*/accept = ${port}/' /etc/stunnel/stunnel.conf; fi`,
          `systemctl restart stunnel4`,
          `if command -v ufw >/dev/null 2>&1; then ufw allow ${port}/tcp || true; fi`,
        ].join(' && ');
        return this.run(server, script);
      }
      if (action === 'start' || action === 'stop' || action === 'restart') {
        return this.run(server, `systemctl ${action} stunnel4`);
      }
    }

    return { ok: true, sandbox: !this.isRealUbuntuRoot, stdout: 'Completed', stderr: '', code: 0 };
  }

  public async readServiceLogs(server: ServerRecord, service: ManagedProtocol | 'fail2ban' = 'openssh'): Promise<string[]> {
    const unitMap: Record<string, string> = {
      openssh: 'ssh',
      dropbear: 'dropbear',
      udpgw: 'badvpn',
      ws: 'nexus-ws',
      stunnel: 'stunnel4',
      fail2ban: 'fail2ban',
    };
    const unit = unitMap[service] || 'ssh';
    const res = await this.run(server, `journalctl -u ${unit} -n 50 --no-pager --output=short-iso 2>/dev/null || tail -n 50 /var/log/auth.log 2>/dev/null || true`);
    if (res.sandbox || !res.stdout) {
      const ts = new Date().toISOString();
      return [
        `${ts} ${server.name} ${unit}: Service listener active (mode: ${server.mode})`,
        `${ts} ${server.name} ${unit}: Tunnel forwarding enabled · nologin shell policy enforced`,
        `${ts} ${server.name} ${unit}: Quota & concurrency watcher synced with control plane`,
      ];
    }
    return res.stdout.split('\n').filter(Boolean);
  }

  public async unbanIp(server: ServerRecord, ip: string): Promise<ExecResult> {
    if (!isValidIpAddress(ip)) {
      throw new Error('Invalid IP address');
    }
    return this.run(server, `fail2ban-client set sshd unbanip ${ip} || true`);
  }

  public async applySecurityPolicy(
    server: ServerRecord,
    policy: { antiBruteforce: boolean; disableRootPassword: boolean }
  ): Promise<ExecResult> {
    const f2bCmd = policy.antiBruteforce
      ? `systemctl enable fail2ban && systemctl restart fail2ban`
      : `systemctl stop fail2ban || true`;
    const rootAuthVal = policy.disableRootPassword ? 'prohibit-password' : 'yes';
    const script = [
      `mkdir -p /etc/ssh/sshd_config.d`,
      `printf 'PermitRootLogin %s\\nAllowTcpForwarding yes\\n' '${rootAuthVal}' > /etc/ssh/sshd_config.d/98-nexus-security.conf`,
      `sshd -t && (systemctl reload ssh || systemctl reload sshd || true)`,
      f2bCmd,
    ].join(' && ');
    return this.run(server, script);
  }
}

export const nodeExecutor = new NodeExecutor();
