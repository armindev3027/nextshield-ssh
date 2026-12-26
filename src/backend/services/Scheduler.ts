import { recordTraffic } from './Traffic';
import { addSystemLog, getDb } from '../db';
import { ClusterSessionItem, evaluateClusterSessionLimits } from '../domain/rules';
import { safeParseJsonArray, safeParseNumberArray } from '../validators';
import { nodeExecutor, runWithConcurrency, ServerRecord } from './NodeExecutor';
import { executeUserSyncAcrossServers, processPendingSyncQueue } from './SyncQueue';

let timer: NodeJS.Timeout | null = null;
let initialTimer: NodeJS.Timeout | null = null;
let tickInFlight = false;
let nextMetricsAt = 0;
const trafficWarnings = new Set<number>();

const MAX_FLEET_CONCURRENCY = 6;

function computeCooldownIso(consecutiveFailures: number): string {
  // Exponential circuit breaker: 2m -> 5m -> 10m
  const mins = consecutiveFailures <= 2 ? 2 : consecutiveFailures === 3 ? 5 : 10;
  return new Date(Date.now() + mins * 60 * 1000).toISOString();
}

async function runHousekeepingTick(): Promise<void> {
  if (tickInFlight) return;
  tickInFlight = true;

  try {
    const db = getDb();
    const nowIso = new Date().toISOString();
    const nowMs = Date.now();

    // 1. Purge expired auth sessions & expired enrollment tokens
    db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').run(nowIso);
    db.prepare('DELETE FROM node_enrollments WHERE expires_at <= ? AND used_at IS NULL').run(nowIso);

    const groups = db.prepare('SELECT id, server_ids FROM groups').all() as Array<{ id: number; server_ids: string }>;
    const servers = db.prepare('SELECT * FROM servers').all() as unknown as ServerRecord[];
    const serverMap = new Map<number, ServerRecord>();
    for (const s of servers) serverMap.set(s.id, s);

    // 2. Collect real iptables traffic bytes & active sessions across all nodes first
    const allUsers = db
      .prepare('SELECT id, username, expiry_mode, expiry_days, first_connected_at, max_connections FROM users')
      .all() as any[];
    const userByName = new Map<string, any>();
    const maxConnByUser = new Map<string, number>();
    for (const u of allUsers) {
      userByName.set(u.username, u);
      maxConnByUser.set(
        u.username,
        u.max_connections === null || u.max_connections === undefined ? 2 : Number(u.max_connections)
      );
    }

    const activePollServers = servers.filter(srv => {
      if (srv.mode === 'remote' && srv.cooldown_until && new Date(srv.cooldown_until).getTime() > nowMs) {
        return false; // Circuit breaker open: skip slow/unreachable node until cooldown expires
      }
      return true;
    });

    const polledSessionServers = new Set<number>();
    const clusterSessions: ClusterSessionItem[] = [];

    await runWithConcurrency(activePollServers, MAX_FLEET_CONCURRENCY, async srv => {
      if (srv.mode === 'local' && !nodeExecutor.isHostExecutionEnabled()) return;

      try {
        const sample = await nodeExecutor.collectUserTraffic(srv);
        if (sample) {
          recordTraffic(srv.id, sample);
          if (sample.errors.length) throw Error(sample.errors.join(' | '));
          trafficWarnings.delete(srv.id);
        }
      } catch (err) {
        console.error('[Scheduler] Traffic poll incomplete on server', srv.id, err);
        if (!trafficWarnings.has(srv.id)) {
          addSystemLog('warn', 'traffic', 'Incomplete usage counters on ' + srv.name + '. Check nftables and NEXUS_QUOTA.');
          trafficWarnings.add(srv.id);
        }
      }

      try {
        const sessRes = await nodeExecutor.readLiveSessions(srv);
        if (!sessRes.sandbox && sessRes.ok !== false) {
          polledSessionServers.add(srv.id);
          for (const s of sessRes.sessions) {
            clusterSessions.push({
              serverId: srv.id,
              serverName: srv.name,
              username: s.username,
              pid: s.pid,
              clientIp: s.clientIp,
              protocol: s.protocol,
              startedAt: s.startedAt,
            });
          }
        }
      } catch (err) {
        console.error(`[Scheduler] Session/traffic poll failed for '${srv.name}' (${srv.ip}):`, err);
      }
    });

    // Enforce maxConnections globally across the entire cluster (prevents multi-node limit bypass)
    if (polledSessionServers.size > 0) {
      // Preserve existing started_at for already-active sessions across polling ticks
      const existingSessionStarts = new Map<string, string>();
      const selSess = db.prepare('SELECT server_id, pid, username, started_at FROM sessions WHERE server_id = ?');
      for (const srvId of polledSessionServers) {
        const existingRows = selSess.all(srvId) as Array<{
          server_id: number;
          pid: number;
          username: string;
          started_at: string;
        }>;
        for (const r of existingRows) {
          if (r.started_at) {
            existingSessionStarts.set(`${r.server_id}-${r.pid}-${r.username}`, r.started_at);
          }
        }
      }

      for (const s of clusterSessions) {
        const priorStart = existingSessionStarts.get(`${s.serverId}-${s.pid}-${s.username}`);
        if (priorStart) {
          s.startedAt = priorStart;
        }
      }

      const { kept, excess } = evaluateClusterSessionLimits(clusterSessions, maxConnByUser);

      await runWithConcurrency(excess, MAX_FLEET_CONCURRENCY, async ex => {
        const srv = serverMap.get(ex.serverId);
        if (!srv) return;
        await nodeExecutor.killPid(srv, ex.pid);
        addSystemLog(
          'warn',
          'scheduler',
          `Auto-kicked cluster-excess session PID ${ex.pid} for '${ex.username}' on ${ex.serverName}.`
        );
      });

      const delSess = db.prepare('DELETE FROM sessions WHERE server_id = ?');
      for (const srvId of polledSessionServers) {
        delSess.run(srvId);
        db.prepare('UPDATE servers SET sessions_checked_at = ? WHERE id = ?').run(nowIso, srvId);
      }

      const insSess = db.prepare(`
        INSERT OR REPLACE INTO sessions (id, user_id, username, server_id, client_ip, pid, protocol, started_at, bytes_used)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)
      `);

      for (const s of kept) {
        const matched = userByName.get(s.username);
        if (matched && matched.expiry_mode === 'first_connect' && !matched.first_connected_at) {
          const expIso = new Date(Date.now() + matched.expiry_days * 24 * 60 * 60 * 1000).toISOString();
          db.prepare('UPDATE users SET first_connected_at = ?, expires_at = ? WHERE id = ?').run(nowIso, expIso, matched.id);
          matched.first_connected_at = nowIso;
          addSystemLog('info', 'scheduler', `Activated first-connect timer for '${s.username}' (expires ${expIso.slice(0, 10)}).`);
        }

        insSess.run(`${s.serverId}-${s.pid}`, matched?.id ?? null, s.username, s.serverId, s.clientIp, s.pid, s.protocol, s.startedAt);
      }
    }

    // 3. Auto-enforce expired & over-quota users (with persistent SyncQueue fallback)
    const expiredUsers = db
      .prepare("SELECT id, username, group_id FROM users WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at <= ?")
      .all(nowIso) as any[];

    const overQuotaUsers = db
      .prepare("SELECT id, username, group_id FROM users WHERE status = 'active' AND quota_bytes > 0 AND used_bytes >= quota_bytes")
      .all() as any[];

    const getGroupServers = (groupId: number | null): ServerRecord[] => {
      if (!groupId) return [];
      const grp = groups.find(g => g.id === groupId);
      if (!grp) return [];
      const ids = safeParseNumberArray(grp.server_ids);
      return ids.map(id => serverMap.get(id)).filter((s): s is ServerRecord => Boolean(s));
    };

    for (const u of expiredUsers) {
      db.prepare("UPDATE users SET status = 'expired' WHERE id = ?").run(u.id);
      await executeUserSyncAcrossServers(getGroupServers(u.group_id), 'lock_user', {
        userId: u.id,
        username: u.username,
      });
      addSystemLog('warn', 'scheduler', `User '${u.username}' automatically suspended (expired).`);
    }

    for (const u of overQuotaUsers) {
      db.prepare("UPDATE users SET status = 'quota_exceeded' WHERE id = ?").run(u.id);
      await executeUserSyncAcrossServers(getGroupServers(u.group_id), 'lock_user', {
        userId: u.id,
        username: u.username,
      });
      addSystemLog('warn', 'scheduler', `User '${u.username}' automatically suspended (quota reached).`);
    }

    // Refresh session and usage snapshots more often than fleet telemetry.
    if (nowMs < nextMetricsAt) return;
    nextMetricsAt = nowMs + 60_000;

    // 4. Collect rolling metrics & drive per-node circuit breakers in parallel (max 6 nodes at once)
    const label = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    await runWithConcurrency(activePollServers, MAX_FLEET_CONCURRENCY, async srv => {
      let metrics;
      try {
        metrics = await nodeExecutor.collectMetrics(srv);
      } catch (err: any) {
        metrics = {
          cpuUsage: 0,
          ramUsage: 0,
          diskUsage: 0,
          uptime: '',
          networkIn: 0,
          networkOut: 0,
          services: {},
          sandbox: false,
          reachable: false,
          latencyMs: 0,
          error: err?.message || 'Metrics probe failed',
        };
      }

      if (!metrics.reachable) {
        const failures = Number(srv.consecutive_failures || 0) + 1;
        const nextStatus = failures >= 3 ? 'offline' : 'online';
        const cooldownUntil = failures >= 2 ? computeCooldownIso(failures) : null;
        db.prepare(`
          UPDATE servers
          SET status = ?, consecutive_failures = ?, last_error = ?, latency_ms = ?, cooldown_until = ?, last_checked_at = ?
          WHERE id = ?
        `).run(
          nextStatus,
          failures,
          (metrics.error || 'SSH unreachable').slice(0, 200),
          metrics.latencyMs,
          cooldownUntil,
          nowIso,
          srv.id
        );
        if (failures === 3) {
          addSystemLog('error', 'nodes', `Node '${srv.name}' (${srv.ip}) marked offline after 3 failed health probes.`);
        }
        return;
      }

      const history = safeParseJsonArray<any>((srv as any).stats_history);
      history.push({
        time: label,
        cpu: metrics.cpuUsage,
        ram: metrics.ramUsage,
        networkIn: metrics.networkIn,
        networkOut: metrics.networkOut,
      });
      const trimmed = history.slice(-24);

      db.prepare(`
        UPDATE servers
        SET status = 'online', cpu_usage = ?, ram_usage = ?, disk_usage = ?, uptime = ?,
            network_in = ?, network_out = ?, services_status = ?, stats_history = ?,
            latency_ms = ?, consecutive_failures = 0, last_error = '', cooldown_until = NULL, last_checked_at = ?
        WHERE id = ?
      `).run(
        metrics.cpuUsage,
        metrics.ramUsage,
        metrics.diskUsage,
        metrics.uptime,
        metrics.networkIn,
        metrics.networkOut,
        JSON.stringify(metrics.services),
        JSON.stringify(trimmed),
        metrics.latencyMs,
        nowIso,
        srv.id
      );
    });

    // 5. Replay any queued user mutations for nodes that have recovered
    await processPendingSyncQueue(false);
  } catch (err) {
    console.error('[Scheduler Tick Error]', err);
  } finally {
    tickInFlight = false;
  }
}

export function startScheduler(): void {
  if (timer) return;
  nextMetricsAt = 0;
  initialTimer = setTimeout(() => {
    initialTimer = null;
    void runHousekeepingTick();
  }, 1500);
  timer = setInterval(() => {
    void runHousekeepingTick();
  }, 20_000);
}

export function stopScheduler(): void {
  if (initialTimer) {
    clearTimeout(initialTimer);
    initialTimer = null;
  }
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
