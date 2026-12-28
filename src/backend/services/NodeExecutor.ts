import { trafficCommand, type TrafficSample } from './Traffic';
import { NodeSSH } from 'node-ssh';
import { exec } from 'child_process';
import { promisify } from 'util';
import crypto from 'crypto';
import os from 'os';
import { getConfig } from '../config';
import { normalizeSshPrivateKey, tryDecryptSecret } from '../crypto';
import { getDb, getOrCreateControlPlaneKey } from '../db';
import {
  isActionSupportedForProtocol,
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
  DROPBEAR_PRIMARY_FALLBACK_MARKER,
  DROPBEAR_ROOT_WORKER_MARKER,
  evaluateDropbearCompatibility,
  formatLinuxAccountExpiry,
  NetByteSample,
  parseDropbearFallback,
  parsePrimarySessionProbe,
  type DropbearCompatibilityDecision,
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
  status?: string;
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

export interface LiveSessionsResult {
  sessions: ParsedSession[];
  sandbox: boolean;
  ok: boolean;
  error?: string;
  incomplete: boolean;
  reliable: boolean;
  warnings: string[];
  dropbearCompatibility: DropbearCompatibilityDecision | null;
}

class NodeExecutor {
  private pool: Map<number, NodeSSH> = new Map();
  private connecting: Map<string, Promise<NodeSSH>> = new Map();
  private netSamples: Map<number, NetByteSample> = new Map();

  private isRealRoot(): boolean {
    const isLinux = process.platform === 'linux';
    const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
    return isLinux && isRoot;
  }

  public isHostExecutionEnabled(): boolean {
    const cfg = getConfig();
    return this.isRealRoot() && !cfg.sandboxMode && cfg.hostExecEnabled;
  }

  private formatHostFingerprint(hashedOrHex: string | Buffer): string {
    if (Buffer.isBuffer(hashedOrHex)) {
      return `SHA256:${hashedOrHex.toString('base64').replace(/=+$/, '')}`;
    }
    const str = String(hashedOrHex || '').trim();
    if (str.startsWith('SHA256:')) return `SHA256:${str.slice(7).replace(/=+$/, '')}`;
    // ssh2 passes hex-encoded SHA-256 when hostHash === 'sha256'
    if (/^[0-9a-fA-F]{64}$/.test(str)) {
      return `SHA256:${Buffer.from(str, 'hex').toString('base64').replace(/=+$/, '')}`;
    }
    return `SHA256:${str.replace(/=+$/, '')}`;
  }

  private verifyFingerprint(expectedRaw: string, hashValue: string | Buffer): { matched: boolean; observed: string } {
    const observed = this.formatHostFingerprint(hashValue);
    const expected = expectedRaw.trim();
    if (!expected) {
      return { matched: true, observed };
    }
    const normalizedExpected = this.formatHostFingerprint(expected);
    const a = Buffer.from(normalizedExpected, 'utf8');
    const b = Buffer.from(observed, 'utf8');
    return {
      matched: a.length === b.length && crypto.timingSafeEqual(a, b),
      observed,
    };
  }

  private async execSshWithTimeout(
    ssh: NodeSSH,
    command: string,
    timeoutMs: number
  ): Promise<{ stdout: string; stderr: string; code: number | null; timedOut: boolean }> {
    const effectiveTimeout = Math.max(1000, timeoutMs || 30000);
    let timer: NodeJS.Timeout | undefined;
    const execPromise = ssh.execCommand(command);
    // Prevent unhandled rejection if timeout fires first and connection is disposed
    execPromise.catch(() => {});
    try {
      return await Promise.race([
        execPromise.then(r => ({
          stdout: r.stdout,
          stderr: r.stderr,
          code: r.code,
          timedOut: false as const,
        })),
        new Promise<{ stdout: string; stderr: string; code: number | null; timedOut: true }>(resolve => {
          timer = setTimeout(() => {
            resolve({ stdout: '', stderr: 'SSH command timed out', code: 124, timedOut: true });
          }, effectiveTimeout);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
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

    const inFlightKey = String(server.id);
    const inFlight = this.connecting.get(inFlightKey);
    if (inFlight) {
      return inFlight;
    }

    const connectPromise = (async (): Promise<NodeSSH> => {
      const ssh = new NodeSSH();
      const pinnedFp = (server.host_fingerprint || '').trim();

      const connectOpts: Record<string, unknown> = {
        host: server.ip,
        port: server.ssh_port || 22,
        username: server.ssh_username || 'root',
        readyTimeout: 8000,
        keepaliveInterval: 15000,
        keepaliveCountMax: 3,
        hostHash: 'sha256',
        hostVerifier: (hashValue: string | Buffer) => {
          const { matched, observed } = this.verifyFingerprint(pinnedFp, hashValue);
          if (!pinnedFp) {
            // Trust On First Use (TOFU): persist fingerprint immediately
            try {
              getDb()
                .prepare('UPDATE servers SET host_fingerprint = ? WHERE id = ?')
                .run(observed, server.id);
              server.host_fingerprint = observed;
            } catch {
              // ignore db write failure during handshake
            }
          }
          return matched;
        },
      };

      if (server.auth_type === 'managed_key') {
        const managed = getOrCreateControlPlaneKey();
        connectOpts.privateKey = normalizeSshPrivateKey(managed.privateKey);
      } else {
        const dec = tryDecryptSecret(server.encrypted_secret);
        if (!dec.ok) {
          throw new Error(`Vault decryption failed for server '${server.name}' (#${server.id}); check VAULT_SECRET`);
        }
        if (!dec.value) {
          throw new Error(`Missing SSH credentials for server '${server.name}' (#${server.id})`);
        }
        if (server.auth_type === 'key') {
          connectOpts.privateKey = normalizeSshPrivateKey(dec.value);
        } else {
          connectOpts.password = dec.value;
        }
      }

      try {
        await ssh.connect(connectOpts as any);
        this.pool.set(server.id, ssh);
        return ssh;
      } catch (err) {
        ssh.dispose();
        throw err;
      } finally {
        this.connecting.delete(inFlightKey);
      }
    })();

    this.connecting.set(inFlightKey, connectPromise);
    return connectPromise;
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
    hostFingerprint?: string;
  }): Promise<ConnectionTestResult> {
    const started = Date.now();
    const cfg = getConfig();
    if (params.authType === 'local') {
      if (cfg.sandboxMode) {
        return {
          ok: true,
          sandbox: true,
          latencyMs: 1,
          osInfo: `${os.type()} ${os.release()}`,
          hostFingerprint: 'LOCAL-UNIX-DIRECT',
          isRoot: false,
        };
      }
      const hostExec = this.isHostExecutionEnabled();
      return {
        ok: hostExec,
        sandbox: false,
        latencyMs: 1,
        osInfo: `${os.type()} ${os.release()}`,
        hostFingerprint: 'LOCAL-UNIX-DIRECT',
        isRoot: this.isRealRoot(),
        ...(hostExec
          ? {}
          : { error: 'Local host execution disabled (requires Linux root and NEXTSHIELD_ENABLE_HOST_EXEC=true)' }),
      };
    }

    if (cfg.sandboxMode) {
      return {
        ok: true,
        sandbox: true,
        latencyMs: 1,
        osInfo: 'Ubuntu 24.04 LTS (Sandbox)',
        hostFingerprint: (params.hostFingerprint ?? params.expectedFingerprint ?? '').trim() || 'SHA256:SANDBOX-FINGERPRINT',
        isRoot: true,
      };
    }

    const ssh = new NodeSSH();
    let observedFp = '';
    const expected = (params.hostFingerprint ?? params.expectedFingerprint ?? '').trim();

    try {
      const connectOpts: Record<string, unknown> = {
        host: params.ip,
        port: params.sshPort || 22,
        username: params.sshUsername || 'root',
        readyTimeout: 7000,
        hostHash: 'sha256',
        hostVerifier: (hashValue: string | Buffer) => {
          const { matched, observed } = this.verifyFingerprint(expected, hashValue);
          observedFp = observed;
          return matched;
        },
      };

      if (params.authType === 'managed_key') {
        connectOpts.privateKey = normalizeSshPrivateKey(getOrCreateControlPlaneKey().privateKey);
      } else if (params.authType === 'key' && params.secret) {
        connectOpts.privateKey = normalizeSshPrivateKey(params.secret);
      } else if (params.secret) {
        connectOpts.password = params.secret;
      }

      await ssh.connect(connectOpts as any);
      const probe = await this.execSshWithTimeout(
        ssh,
        `printf "%s|%s" "$(id -u)" "$(. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME" || uname -sr)"`,
        cfg.sshCommandTimeoutMs
      );
      ssh.dispose();

      if (probe.timedOut) {
        return {
          ok: false,
          sandbox: false,
          latencyMs: Math.max(1, Date.now() - started),
          osInfo: '',
          hostFingerprint: observedFp,
          isRoot: false,
          error: 'SSH command timed out',
        };
      }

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
        sandbox: false,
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
    hostFingerprint?: string;
    expectedFingerprint?: string;
    ports: {
      sshPort: number;
      dropbearPort: number;
      wsPort: number;
      stunnelPort: number;
      udpgwPort: number;
    };
    protocols?: {
      enableDropbear: boolean;
      enableWs: boolean;
      enableStunnel: boolean;
      enableUdpGw: boolean;
    };
  }): Promise<{
    ok: boolean;
    sandbox: boolean;
    hostFingerprint: string;
    osInfo: string;
    latencyMs: number;
    effectivePorts?: {
      sshPort: number;
      dropbearPort: number;
      wsPort: number;
      stunnelPort: number;
      udpgwPort: number;
    };
    error?: string;
  }> {
    const started = Date.now();
    const cfg = getConfig();
    const expected = (params.hostFingerprint ?? params.expectedFingerprint ?? '').trim();

    if (cfg.sandboxMode) {
      return {
        ok: true,
        sandbox: true,
        hostFingerprint: expected || 'SHA256:SANDBOX-FINGERPRINT',
        osInfo: 'Ubuntu 24.04 LTS (Sandbox)',
        latencyMs: 1,
      };
    }

    const ssh = new NodeSSH();
    let observedFp = '';

    try {
      const connectOpts: Record<string, unknown> = {
        host: params.ip,
        port: params.sshPort || 22,
        username: params.sshUsername || 'root',
        readyTimeout: 15000,
        keepaliveInterval: 10000,
        keepaliveCountMax: 24,
        hostHash: 'sha256',
        hostVerifier: (hashValue: string | Buffer) => {
          const { matched, observed } = this.verifyFingerprint(expected, hashValue);
          observedFp = observed;
          return matched;
        },
      };

      if (params.authType === 'key') {
        connectOpts.privateKey = normalizeSshPrivateKey(params.secret);
      } else {
        connectOpts.password = params.secret;
      }

      await ssh.connect(connectOpts as any);

      const pubKeyB64 = Buffer.from(params.controlPublicKey.trim(), 'utf8').toString('base64');
      const protos = params.protocols ?? {
        enableDropbear: true,
        enableWs: true,
        enableStunnel: true,
        enableUdpGw: true,
      };
      const bootstrapCmd = [
        'set -euo pipefail',
        'mkdir -p /root/.ssh && chmod 700 /root/.ssh && touch /root/.ssh/authorized_keys && chmod 600 /root/.ssh/authorized_keys',
        `PUB_KEY="$(printf '%s' '${pubKeyB64}' | base64 -d)"`,
        `grep -qxF "$PUB_KEY" /root/.ssh/authorized_keys || printf '%s\\n' "$PUB_KEY" >> /root/.ssh/authorized_keys`,
        `TMP_SETUP="$(mktemp /tmp/nexus-setup-XXXXXX.sh)"`,
        `trap 'rm -f "$TMP_SETUP"' EXIT`,
        `printf '%s' '${params.setupScriptB64}' | base64 -d > "$TMP_SETUP"`,
        `chmod +x "$TMP_SETUP"`,
        `bash "$TMP_SETUP" --ssh-port ${Number(params.ports.sshPort)} --dropbear-port ${Number(params.ports.dropbearPort)} --ws-port ${Number(params.ports.wsPort)} --stunnel-port ${Number(params.ports.stunnelPort)} --udpgw-port ${Number(params.ports.udpgwPort)} --enable-dropbear ${protos.enableDropbear ? 1 : 0} --enable-ws ${protos.enableWs ? 1 : 0} --enable-stunnel ${protos.enableStunnel ? 1 : 0} --enable-udpgw ${protos.enableUdpGw ? 1 : 0}`,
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

      const portsMatch = execRes.stdout.match(
        /NEXTSHIELD_EFFECTIVE_PORTS\s+ssh=(\d+)\s+dropbear=(\d+)\s+ws=(\d+)\s+stunnel=(\d+)\s+udpgw=(\d+)/
      );
      const effectivePorts = portsMatch
        ? {
            sshPort: Number(portsMatch[1]),
            dropbearPort: Number(portsMatch[2]),
            wsPort: Number(portsMatch[3]),
            stunnelPort: Number(portsMatch[4]),
            udpgwPort: Number(portsMatch[5]),
          }
        : undefined;

      return {
        ok: true,
        sandbox: false,
        hostFingerprint: observedFp,
        osInfo,
        latencyMs: Math.max(1, Date.now() - started),
        effectivePorts,
      };
    } catch (err: any) {
      ssh.dispose();
      return {
        ok: false,
        sandbox: false,
        hostFingerprint: observedFp,
        osInfo: '',
        latencyMs: Math.max(1, Date.now() - started),
        error: err?.message || 'SSH bootstrap connection failed',
      };
    }
  }

  /**
   * Execute an already-validated command on a local or remote Ubuntu node.
   * Only simulates sandbox output when config.sandboxMode === true.
   */
  public async run(server: ServerRecord, command: string): Promise<ExecResult> {
    const cfg = getConfig();

    if (server.mode === 'local') {
      if (cfg.sandboxMode) {
        return {
          ok: true,
          sandbox: true,
          stdout: '',
          stderr: '',
          code: 0,
        };
      }
      if (!this.isHostExecutionEnabled()) {
        return {
          ok: false,
          sandbox: false,
          stdout: '',
          stderr: 'Local host execution disabled (requires Linux root and NEXTSHIELD_ENABLE_HOST_EXEC=true)',
          code: 1,
        };
      }
      try {
        const { stdout, stderr } = await execAsync(command, {
          timeout: cfg.sshCommandTimeoutMs || 30000,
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

    if (cfg.sandboxMode) {
      return {
        ok: true,
        sandbox: true,
        stdout: '',
        stderr: '',
        code: 0,
      };
    }

    // Remote node over SSH
    try {
      const ssh = await this.getRemoteConnection(server);
      const res = await this.execSshWithTimeout(ssh, command, cfg.sshCommandTimeoutMs);
      if (res.timedOut) {
        this.dispose(server.id);
        return {
          ok: false,
          sandbox: false,
          stdout: '',
          stderr: 'SSH command timed out',
          code: 124,
        };
      }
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
    const maxConn = Number.isFinite(params.maxConnections)
      ? Math.max(0, Math.min(100, Math.floor(params.maxConnections)))
      : 2;
    const quotaBytes = Math.max(0, Math.floor(params.quotaBytes || 0));

    const expireFlag = formatLinuxAccountExpiry(params.expiresAt);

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
      `if ! id -u ${user} >/dev/null 2>&1; then useradd -M -s /usr/sbin/nologin -g nexus-vpn ${user}; else usermod -s /usr/sbin/nologin -g nexus-vpn ${user}; fi`,
      `printf '%s' '${chpasswdPayloadB64}' | base64 -d | chpasswd`,
      `TZ=UTC chage -E ${expireFlag} ${user}`,
      lockCmd,
      `printf '%s' '${limitMetadataB64}' | base64 -d > /etc/nexus-panel/limits/${user}.json`,
      `USER_UID=$(id -u ${user})`,
      `if command -v iptables >/dev/null 2>&1; then iptables -N NEXUS_QUOTA 2>/dev/null || true; iptables -C OUTPUT -j NEXUS_QUOTA 2>/dev/null || iptables -I OUTPUT 1 -j NEXUS_QUOTA; iptables -C NEXUS_QUOTA -m owner --uid-owner "$USER_UID" -j RETURN 2>/dev/null || iptables -A NEXUS_QUOTA -m owner --uid-owner "$USER_UID" -j RETURN; fi`,
      `if command -v ip6tables >/dev/null 2>&1; then ip6tables -N NEXUS_QUOTA 2>/dev/null || true; ip6tables -C OUTPUT -j NEXUS_QUOTA 2>/dev/null || ip6tables -I OUTPUT 1 -j NEXUS_QUOTA 2>/dev/null || true; ip6tables -C NEXUS_QUOTA -m owner --uid-owner "$USER_UID" -j RETURN 2>/dev/null || ip6tables -A NEXUS_QUOTA -m owner --uid-owner "$USER_UID" -j RETURN 2>/dev/null || true; fi`,
    ].join(' && ');

    return this.run(server, script + '\nresult=$?; ' + trafficCommand(true) + '; exit "$result"');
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
      return { ok: true, syncedCount: 0, failedCount: 0, sandbox: getConfig().sandboxMode, stderr: '' };
    }

    let syncedCount = 0;
    let failedCount = 0;
    let lastStderr = '';
    let anySandbox = false;

    for (let i = 0; i < users.length; i += chunkSize) {
      const chunk = users.slice(i, i + chunkSize);
      const script = buildBatchUserSyncScript(chunk);
      const res = await this.run(server, script + '\nresult=$?; ' + trafficCommand(true) + '; exit "$result"');
      if (res.sandbox) anySandbox = true;
      if (res.ok) {
        syncedCount += chunk.length;
      } else {
        failedCount = users.length - syncedCount;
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
      `  USER_UID=$(id -u ${username})`,
      `  loginctl terminate-user ${username} 2>/dev/null || true`,
      `  pkill -9 -u ${username} || true`,
      `  if command -v iptables >/dev/null 2>&1; then iptables -D NEXUS_QUOTA -m owner --uid-owner "$USER_UID" -j RETURN 2>/dev/null || true; fi`,
      `  if command -v ip6tables >/dev/null 2>&1; then ip6tables -D NEXUS_QUOTA -m owner --uid-owner "$USER_UID" -j RETURN 2>/dev/null || true; fi`,
      `  userdel -f ${username} || true`,
      `fi`,
      `rm -f /etc/nexus-panel/limits/${username}.json`,
    ].join('\n');
    return this.run(server, script + '\nresult=$?; ' + trafficCommand(true) + '; exit "$result"');
  }

  public async setUserLock(server: ServerRecord, username: string, locked: boolean): Promise<ExecResult> {
    if (!isValidLinuxUsername(username)) {
      throw new Error('Invalid Linux username format');
    }
    // Always apply usermod first; then atomically sync /etc/nexus-panel/limits/<user>.json (fault-tolerant on corrupt JSON)
    const pyUpdateLock = [
      `python3 - /etc/nexus-panel/limits/${username}.json ${locked ? '1' : '0'} ${username} <<'PY'`,
      'import json, os, sys',
      'p, v, u = sys.argv[1], (sys.argv[2] == "1"), sys.argv[3]',
      'd = {"username": u}',
      'try:',
      '    if os.path.isfile(p):',
      '        with open(p, "r", encoding="utf-8") as rf:',
      '            d = json.load(rf)',
      'except Exception:',
      '    pass',
      'd["locked"] = v',
      'tmp = p + ".tmp"',
      'with open(tmp, "w", encoding="utf-8") as wf:',
      '    json.dump(d, wf)',
      'os.replace(tmp, p)',
      'PY',
    ].join('\n');
    const pyB64 = Buffer.from(pyUpdateLock, 'utf8').toString('base64');
    const syncMeta = `mkdir -p /etc/nexus-panel/limits && (printf '%s' '${pyB64}' | base64 -d | bash || true)`;
    const cmd = locked
      ? `(if id -u ${username} >/dev/null 2>&1; then usermod -L ${username} && (pkill -9 -u ${username} || true); fi); RC=$?; ${syncMeta}; exit $RC`
      : `(if id -u ${username} >/dev/null 2>&1; then usermod -U ${username}; fi); RC=$?; ${syncMeta}; exit $RC`;
    return this.run(server, cmd);
  }

  public async killPid(server: ServerRecord, pid: number): Promise<ExecResult> {
    if (!isValidPid(pid)) {
      throw new Error('Invalid PID');
    }
    return this.run(server, `kill -9 ${pid}`);
  }

  /**
   * Immediately terminate all live OpenSSH and Dropbear tunnel processes for a specific user
   * directly on the target OS (does not rely on stale cached session tables).
   */
  public async kickUserSessions(
    server: ServerRecord,
    username: string
  ): Promise<{ ok: boolean; killedCount: number; sandbox: boolean }> {
    if (!isValidLinuxUsername(username)) {
      throw new Error('Invalid Linux username format');
    }
    const pyScript = [
      'import json, os, signal, subprocess, sys',
      'target = sys.argv[1]',
      'killed = set()',
      'if os.path.isfile("/usr/local/bin/nexus-agent.py"):',
      '    try:',
      '        raw = subprocess.check_output(["python3", "/usr/local/bin/nexus-agent.py", "--sessions"], text=True, stderr=subprocess.DEVNULL)',
      '        for row in json.loads(raw or "[]"):',
      '            pid = row.get("pid")',
      '            if row.get("username") == target and isinstance(pid, int) and pid > 1:',
      '                try:',
      '                    os.kill(pid, signal.SIGKILL)',
      '                    killed.add(pid)',
      '                except ProcessLookupError:',
      '                    pass',
      '    except Exception:',
      '        pass',
      'try:',
      '    out = subprocess.check_output(["pgrep", "-u", target], text=True, stderr=subprocess.DEVNULL)',
      '    for tok in out.split():',
      '        pid = int(tok)',
      '        if pid > 1 and pid not in killed:',
      '            try:',
      '                os.kill(pid, signal.SIGKILL)',
      '                killed.add(pid)',
      '            except ProcessLookupError:',
      '                pass',
      'except Exception:',
      '    pass',
      'print(len(killed))',
    ].join('\n');
    const pyB64 = Buffer.from(pyScript, 'utf8').toString('base64');
    const res = await this.run(server, `printf '%s' '${pyB64}' | base64 -d | python3 - ${username}`);
    if (res.sandbox) {
      return { ok: true, killedCount: 0, sandbox: true };
    }
    const count = parseInt((res.stdout || '').trim().split('\n').pop() || '0', 10);
    return {
      ok: res.ok,
      killedCount: Number.isFinite(count) && count > 0 ? count : 0,
      sandbox: false,
    };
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

    const cfg = getConfig();
    if (cfg.sandboxMode) {
      // Read real local Node process/host OS telemetry only when explicitly running in sandboxMode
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
        latencyMs: 1,
      };
    }

    const started = Date.now();
    const res = await this.run(server, probeCmd);
    const latencyMs = Math.max(1, Date.now() - started);

    if (!res.ok || !res.stdout) {
      const errMsg = res.stderr || (!res.stdout ? 'Metrics probe returned empty output' : 'SSH unreachable');
      console.error(`[NodeExecutor] collectMetrics failed for ${server.name} (${server.ip}): ${errMsg}`);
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
        error: errMsg,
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

  public async readLiveSessions(server: ServerRecord): Promise<LiveSessionsResult> {
    // Parse active OpenSSH (sshd: / OpenSSH 9.8+ & 10.x sshd-session:) user sessions using UID->pwd lookup
    // so usernames longer than 8 chars are never truncated by `ps -eo user=`.
    // Process + socket data is sufficient in the common case; Dropbear auth logs are
    // only requested as a fallback when a live worker has no peer address/info OR
    // when a Dropbear worker is still root-owned (which may be a pre-auth worker or
    // an authenticated forwarding worker that never dropped privileges).
    const pyScript = [
      'import pwd, re, shutil, subprocess',
      'ps = subprocess.check_output(["ps", "-eo", "pid=,ppid=,uid=,args="], text=True, stderr=subprocess.DEVNULL)',
      'ss_out = subprocess.check_output(["ss", "-tnp"], text=True, stderr=subprocess.DEVNULL) if shutil.which("ss") else ""',
      'ip_by_pid = {}',
      `ports = {${Number(server.ssh_port) || 22}, ${Number(server.dropbear_port) || 0}}`,
      'for line in ss_out.splitlines():',
      '    m = re.search(r"ESTAB\\s+\\d+\\s+\\d+\\s+\\S+\\s+(\\S+):\\d+\\s+", line)',
      '    if not m:',
      '        continue',
      '    if int(line.split()[3].rsplit(":", 1)[1]) not in ports:',
      '        continue',
      '    peer_ip = m.group(1).strip("[]")',
      '    for pid_hit in re.findall(r"pid=(\\d+)", line):',
      '        ip_by_pid[pid_hit] = peer_ip',
      'seen = set()',
      'fallback = False',
      'for line in ps.splitlines():',
      '    parts = line.strip().split(None, 3)',
      '    if len(parts) < 4:',
      '        continue',
      '    pid, ppid, uid_s, args = parts',
      '    try:',
      '        ppid_i = int(ppid)',
      '        pid_i = int(pid)',
      '    except Exception:',
      '        continue',
      '    is_dropbear = args.split(None, 1)[0].rsplit("/", 1)[-1] == "dropbear" and ppid_i > 1',
      '    is_openssh = args.startswith(("sshd:", "sshd-session:"))',
      '    if not is_dropbear and not is_openssh:',
      '        continue',
      '    try:',
      '        uid = int(uid_s)',
      '    except Exception:',
      '        if is_dropbear:',
      '            fallback = True',
      '        continue',
      '    if is_dropbear:',
      '        if uid == 0:',
      '            # NEVER attribute a root-owned Dropbear worker to a VPN user.',
      '            print(' + JSON.stringify(DROPBEAR_ROOT_WORKER_MARKER) + ')',
      '            fallback = True',
      '            continue',
      '        try:',
      '            usr = pwd.getpwuid(uid).pw_name',
      '        except Exception:',
      '            fallback = True',
      '            continue',
      '        if usr == "root":',
      '            fallback = True',
      '            continue',
      '        peer = ip_by_pid.get(pid) or ""',
      '        if not peer:',
      '            fallback = True',
      '        print(f"{pid}|{usr}|{peer}|dropbear")',
      '    elif is_openssh:',
      '        if uid == 0:',
      '            continue',
      '        try:',
      '            usr = pwd.getpwuid(uid).pw_name',
      '        except Exception:',
      '            continue',
      '        if usr == "root":',
      '            continue',
      '        if "[priv]" in args or "[net]" in args:',
      '            continue',
      '        peer = ip_by_pid.get(pid) or ip_by_pid.get(ppid) or ""',
      '        key = (usr, ppid, "openssh")',
      '        if key in seen:',
      '            continue',
      '        seen.add(key)',
      '        print(f"{pid}|{usr}|{peer}|openssh")',
      `if fallback: print(${JSON.stringify(DROPBEAR_PRIMARY_FALLBACK_MARKER)})`,
    ].join('\n');
    const pyB64 = Buffer.from(pyScript, 'utf8').toString('base64');
    const cmd = `printf '%s' '${pyB64}' | base64 -d | python3 -`;

    const res = await this.run(server, cmd);
    if (res.sandbox) {
      return {
        sessions: [],
        sandbox: true,
        ok: true,
        incomplete: false,
        reliable: false,
        warnings: [],
        dropbearCompatibility: null,
      };
    }
    if (!res.ok) {
      return {
        sessions: [],
        sandbox: false,
        ok: false,
        error: res.stderr || 'Failed to read live sessions',
        incomplete: true,
        reliable: false,
        warnings: ['session_probe_failed'],
        dropbearCompatibility: null,
      };
    }

    const nowIso = new Date().toISOString();
    const probe = parsePrimarySessionProbe(res.stdout);
    const warnings = [...probe.warnings];
    let incomplete = probe.invalidLines > 0;
    let reliable = probe.invalidLines === 0;
    let dropbearCompatibility: DropbearCompatibilityDecision | null = null;
    const sessions: ParsedSession[] = probe.sessions.map(s => ({
      username: s.username,
      pid: s.pid,
      clientIp: s.clientIp,
      protocol: s.protocol,
      startedAt: nowIso,
    }));

    if (!probe.needsDropbearFallback && probe.sessions.some(s => s.protocol === 'dropbear')) {
      // UID-based Dropbear sessions with complete socket data are positive evidence
      // that account-level attribution is working on this node.
      dropbearCompatibility = evaluateDropbearCompatibility({});
    }

    if (probe.needsDropbearFallback) {
      const SEP_PS = '===NEXUS_DROPBEAR_PS===';
      const SEP_LOG = '===NEXUS_DROPBEAR_LOG===';
      const SEP_PASSWD = '===NEXUS_DROPBEAR_PASSWD===';
      const fallbackCmd = [
        `printf '\\n${SEP_PS}\\n'`,
        `ps -eo pid=,ppid=,uid=,comm= 2>/dev/null || true`,
        `printf '\\n${SEP_LOG}\\n'`,
        `DB_LOG=$(journalctl -u dropbear -n 2000 --no-pager 2>/dev/null | grep -i "auth succeeded" | tail -n 400 || true); if [ -z "$DB_LOG" ]; then tail -n 2000 /var/log/auth.log 2>/dev/null | grep -i "dropbear.*auth succeeded" | tail -n 400 || true; else printf '%s\\n' "$DB_LOG"; fi`,
        `printf '\\n${SEP_PASSWD}\\n'`,
        `getent passwd 2>/dev/null | cut -d: -f1,3 || true`,
      ].join('; ');
      const fbRes = await this.run(server, fallbackCmd);
      if (fbRes.sandbox === false && fbRes.ok) {
        const out = fbRes.stdout || '';
        const section = (startMarker: string, endMarker?: string) => {
          const start = out.indexOf(startMarker);
          if (start < 0) return '';
          const afterStart = out.slice(start + startMarker.length);
          if (!endMarker) return afterStart;
          const end = afterStart.indexOf(endMarker);
          return end < 0 ? afterStart : afterStart.slice(0, end);
        };
        const psOutput = section(SEP_PS, SEP_LOG);
        const authLogOutput = section(SEP_LOG, SEP_PASSWD);
        const passwdOutput = section(SEP_PASSWD);
        const fallback = parseDropbearFallback(psOutput, authLogOutput, passwdOutput);
        const byPid = new Map(sessions.map(s => [s.pid, s]));
        for (const dbSess of fallback.sessions) {
          const existing = byPid.get(dbSess.pid);
          if (existing) {
            // Keep the live process UID username; only fill a missing address when
            // the PID still belongs to the same user (guards against PID reuse).
            if (existing.protocol === 'dropbear' && existing.username === dbSess.username && !existing.clientIp) {
              existing.clientIp = dbSess.clientIp;
            }
            continue;
          }
          const added: ParsedSession = {
            username: dbSess.username,
            pid: dbSess.pid,
            clientIp: dbSess.clientIp || '',
            protocol: 'dropbear',
            startedAt: nowIso,
          };
          sessions.push(added);
          byPid.set(added.pid, added);
        }
        const hadDropbearEvidence =
          fallback.authenticatedWorkers > 0 ||
          fallback.sessions.length > 0 ||
          fallback.rootWorkers > 0 ||
          fallback.uidMismatchWorkers > 0 ||
          fallback.unmappedWorkers > 0 ||
          probe.sessions.some(s => s.protocol === 'dropbear');
        if (hadDropbearEvidence) {
          dropbearCompatibility = evaluateDropbearCompatibility({
            rootWorkers: fallback.rootWorkers,
            uidMismatchWorkers: fallback.uidMismatchWorkers,
            unmappedWorkers: fallback.unmappedWorkers,
          });
          if (fallback.rootWorkers > 0) warnings.push('dropbear_worker_runs_as_root');
          if (fallback.uidMismatchWorkers > 0) warnings.push('dropbear_uid_mismatch');
          if (fallback.unmappedWorkers > 0) warnings.push('dropbear_session_mapping_unmapped');
          if (dropbearCompatibility.status !== 'reliable') {
            incomplete = true;
            reliable = false;
          }
        }
      } else {
        warnings.push('dropbear_fallback_failed');
        incomplete = true;
        reliable = false;
        if (probe.rootDropbearWorkers > 0) warnings.push('dropbear_worker_runs_as_root');
      }
    }

    const uniqueWarnings = Array.from(new Set(warnings));
    return {
      sessions,
      sandbox: false,
      ok: true,
      incomplete,
      reliable: reliable && !incomplete,
      warnings: uniqueWarnings,
      dropbearCompatibility,
    };
  }

  public async collectUserTraffic(server: ServerRecord): Promise<TrafficSample | null> {
    const res = await this.run(server, trafficCommand(false));
    if (res.sandbox) return null;
    if (!res.ok) throw Error('Traffic collection failed');
    return JSON.parse(res.stdout) as TrafficSample;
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
    if (!isActionSupportedForProtocol(protocol, action)) {
      return {
        ok: false,
        sandbox: false,
        stdout: '',
        stderr: `Unsupported action '${action}' for protocol '${protocol}'.`,
        code: 1,
      };
    }
    if (action === 'port' && !isValidPort(port)) {
      throw new Error('Invalid port number');
    }

    if (protocol === 'openssh') {
      if (action === 'port' && port) {
        const sshdConfB64 = Buffer.from(
          [
            `Port ${port}`,
            'AllowTcpForwarding yes',
            'GatewayPorts no',
            'TCPKeepAlive yes',
            'ClientAliveInterval 60',
            'ClientAliveCountMax 3',
            'MaxAuthTries 3',
            'LoginGraceTime 20',
            'MaxStartups 100:30:500',
            'MaxSessions 100',
            '',
            'Match Group nexus-vpn',
            '    AllowTcpForwarding yes',
            '    X11Forwarding no',
            '    AllowAgentForwarding no',
            '    PermitTTY no',
            '',
            'Match all',
            '',
          ].join('\n'),
          'utf8'
        ).toString('base64');
        const script = [
          `mkdir -p /etc/ssh/sshd_config.d /etc/systemd/system/ssh.socket.d`,
          `printf '%s' '${sshdConfB64}' | base64 -d > /etc/ssh/sshd_config.d/99-nexus.conf`,
          `rm -f /etc/systemd/system/ssh.socket.d/override.conf /etc/systemd/system/ssh.socket.d/99-nextshield.conf`,
          `if [ -d /proc/sys/net/ipv6 ]; then printf '# Managed by NextShield SSH\\n[Socket]\\nListenStream=\\nListenStream=0.0.0.0:%d\\nListenStream=[::]:%d\\n' ${port} ${port} > /etc/systemd/system/ssh.socket.d/zz-nextshield.conf; else printf '# Managed by NextShield SSH\\n[Socket]\\nListenStream=\\nListenStream=0.0.0.0:%d\\n' ${port} > /etc/systemd/system/ssh.socket.d/zz-nextshield.conf; fi`,
          `sshd -t`,
          `if [ -f /etc/systemd/system/nexus-ws.service ]; then sed -i -E "s/--target (127\\.0\\.0\\.1:)?[0-9]+/--target ${port}/g" /etc/systemd/system/nexus-ws.service; fi`,
          `if [ -f /etc/stunnel/stunnel.conf ]; then sed -i 's/^connect = 127\\.0\\.0\\.1:.*/connect = 127.0.0.1:${port}/' /etc/stunnel/stunnel.conf; fi`,
          `if [ -f /etc/fail2ban/jail.d/99-nextshield.conf ]; then sed -i '/^\\[sshd\\]/,/^\\[/{s/^port = .*/port = ${port}/}' /etc/fail2ban/jail.d/99-nextshield.conf; fi`,
          `if [ -f /etc/fail2ban/jail.local ]; then sed -i '/^\\[sshd\\]/,/^\\[/{s/^port = .*/port = ${port}/}' /etc/fail2ban/jail.local; fi`,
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
          `SVC_USER="root"; if id -u nextshield-svc >/dev/null 2>&1; then SVC_USER="nextshield-svc"; fi`,
          `cat <<EOF > /etc/systemd/system/badvpn.service`,
          `[Unit]`,
          `Description=BadVPN UDPGW Service`,
          `After=network.target`,
          `[Service]`,
          `ExecStart=/usr/local/bin/badvpn-udpgw --listen-addr 127.0.0.1:${port} --max-clients 1000 --max-connections-for-client 10`,
          `Restart=always`,
          `LimitNOFILE=65535`,
          `User=\${SVC_USER}`,
          `NoNewPrivileges=true`,
          `ProtectSystem=strict`,
          `ProtectHome=true`,
          `PrivateTmp=true`,
          `[Install]`,
          `WantedBy=multi-user.target`,
          `EOF`,
          `if [ -f /usr/local/bin/nexus-firewall-restore.sh ]; then sed -i 's/^UDPGW_PORT=.*/UDPGW_PORT="${port}"/' /usr/local/bin/nexus-firewall-restore.sh && /usr/local/bin/nexus-firewall-restore.sh; fi`,
          `systemctl daemon-reload && systemctl enable badvpn && systemctl restart badvpn`,
        ].join('\n');
        return this.run(server, script);
      }
      if (action === 'start' || action === 'stop' || action === 'restart') {
        return this.run(server, `systemctl ${action} badvpn`);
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
          `if [ -f /etc/stunnel/stunnel.conf ]; then sed -i 's/^accept = .*/accept = 0.0.0.0:${port}/' /etc/stunnel/stunnel.conf; fi`,
          `systemctl restart stunnel4`,
          `if command -v ufw >/dev/null 2>&1; then ufw allow ${port}/tcp || true; fi`,
        ].join(' && ');
        return this.run(server, script);
      }
      if (action === 'start' || action === 'stop' || action === 'restart') {
        return this.run(server, `systemctl ${action} stunnel4`);
      }
    }

    return {
      ok: false,
      sandbox: false,
      stdout: '',
      stderr: `Unsupported action '${action}' for protocol '${protocol}'.`,
      code: 1,
    };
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
    if (res.sandbox) {
      const ts = new Date().toISOString();
      return [
        `${ts} ${server.name} ${unit}: Service listener active (mode: ${server.mode})`,
        `${ts} ${server.name} ${unit}: Tunnel forwarding enabled · nologin shell policy enforced`,
        `${ts} ${server.name} ${unit}: Quota & concurrency watcher synced with control plane`,
      ];
    }
    if (!res.ok) {
      return res.stderr ? [`Error reading logs: ${res.stderr}`] : [];
    }
    return res.stdout ? res.stdout.split('\n').filter(Boolean) : [];
  }

  public async banIp(server: ServerRecord, ip: string): Promise<ExecResult> {
    if (!isValidIpAddress(ip)) {
      throw new Error('Invalid IP address');
    }
    return this.run(server, `fail2ban-client set sshd banip ${ip.trim()}`);
  }

  public async unbanIp(server: ServerRecord, ip: string): Promise<ExecResult> {
    if (!isValidIpAddress(ip)) {
      throw new Error('Invalid IP address');
    }
    const cleanIp = ip.trim();
    const res = await this.run(server, `fail2ban-client unban ${cleanIp}`);
    if (!res.ok && /not banned/i.test(`${res.stdout} ${res.stderr}`)) {
      return { ...res, ok: true, code: 0 };
    }
    return res;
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
