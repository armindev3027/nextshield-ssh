import { currentObservationEpoch } from '../services/Traffic';
import { Router } from 'express';
import { getConfig } from '../config';
import { addSystemLog, getDb, runInTransaction } from '../db';
import { isValidPid, safeParseNumberArray } from '../validators';
import { requireAdmin } from '../middleware/auth';
import { ClusterSessionItem, evaluateClusterSessionLimits } from '../domain/rules';
import { nodeExecutor, runWithConcurrency, ServerRecord } from '../services/NodeExecutor';
import { activateFirstConnections } from '../services/FirstConnect';
import { sanitizeReasonCode } from '../services/Enforcement';

const router = Router();

function listSerializedSessions() {
  const db = getDb();
  const rows = db
    .prepare(`
      SELECT s.*, u.name as user_name, srv.name as server_name,
             srv.sessions_checked_at, srv.sessions_status, srv.sessions_reason
      FROM sessions s
      LEFT JOIN users u ON u.id = s.user_id
      LEFT JOIN servers srv ON srv.id = s.server_id
      ORDER BY s.started_at DESC
    `)
    .all() as any[];
  const freshThreshold = Date.now() - 90_000;
  const isFresh = (value: unknown) => {
    const ms = Date.parse(String(value || ''));
    return Number.isFinite(ms) && ms >= freshThreshold;
  };

  return rows.map(r => ({
    id: r.id,
    userId: r.user_id,
    username: r.username,
    userName: r.user_name || r.username,
    serverId: r.server_id,
    serverName: r.server_name || `Node #${r.server_id}`,
    clientIp: r.client_ip,
    pid: r.pid,
    protocol: r.protocol,
    startedAt: r.started_at,
    bytesUsed: r.bytes_used,
    stale: !isFresh(r.sessions_checked_at) || (r.sessions_status && r.sessions_status !== 'ok'),
    sessionsStatus: r.sessions_status || '',
    sessionsReason: r.sessions_reason || '',
  }));
}

function markServerSessionsIncomplete(serverId: number, reasonCode: string): void {
  const safe = sanitizeReasonCode(reasonCode, 'session_probe_incomplete');
  getDb()
    .prepare("UPDATE servers SET sessions_checked_at = NULL, sessions_status = 'incomplete', sessions_reason = ? WHERE id = ?")
    .run(safe, serverId);
}

// Strictly read-only session listing
router.get('/', requireAdmin, (_req, res) => {
  try {
    res.json(listSerializedSessions());
  } catch (err) {
    console.error('[GET /api/sessions]', err);
    res.status(500).json({ error: 'Failed to load sessions' });
  }
});

// Explicit admin-triggered live session sync across all nodes
router.post('/refresh', requireAdmin, async (_req, res) => {
  try {
    const db = getDb();
    const epoch = currentObservationEpoch();
    const allServers = db.prepare('SELECT * FROM servers').all() as unknown as ServerRecord[];
    const allowLocal = nodeExecutor.isHostExecutionEnabled() || getConfig().sandboxMode;
    const servers = allServers.filter(s => s.mode !== 'local' || allowLocal);

    if (servers.length > 0) {
      const serverMap = new Map<number, ServerRecord>(servers.map(s => [s.id, s]));
      const users = db
        .prepare('SELECT id, username, expiry_mode, expiry_days, first_connected_at, max_connections FROM users')
        .all() as any[];
      const userMap = new Map<string, any>();
      const maxConnByUser = new Map<string, number>();
      for (const u of users) {
        userMap.set(u.username, u);
        const mc = u.max_connections === null || u.max_connections === undefined || u.max_connections === '' ? 2 : Number(u.max_connections);
        maxConnByUser.set(u.username, Number.isFinite(mc) && mc >= 0 ? Math.floor(mc) : 2);
      }

      const polledServerIds: number[] = [];
      const clusterSessions: ClusterSessionItem[] = [];

      await runWithConcurrency(servers, 6, async server => {
        try {
          const result = await nodeExecutor.readLiveSessions(server);
          if (result.sandbox) return;
          if (result.dropbearCompatibility) {
            const reason = sanitizeReasonCode(result.dropbearCompatibility.reasonCode, 'dropbear_compatibility_unknown');
            db.prepare(
              'UPDATE servers SET dropbear_compat = ?, dropbear_compat_reason = ?, capabilities_checked_at = ? WHERE id = ?'
            ).run(result.dropbearCompatibility.status, reason, new Date().toISOString(), server.id);
            if (result.dropbearCompatibility.status !== 'reliable') {
              addSystemLog(
                'warn',
                'capabilities',
                `Dropbear compatibility on node '${server.name}' is ${result.dropbearCompatibility.status} (reason=${reason}). ` +
                  'Quota enforcement and disconnection may not be verifiable; Dropbear is not recommended by default and no service, access or firewall was changed automatically.'
              );
            }
          }
          if (result.ok === false) {
            markServerSessionsIncomplete(server.id, 'session_probe_failed');
            return;
          }
          const warnings = Array.isArray(result.warnings) ? result.warnings : [];
          if (result.incomplete === true || result.reliable === false || warnings.length > 0) {
            const reason = sanitizeReasonCode(warnings[0] || 'session_probe_incomplete', 'session_probe_incomplete');
            markServerSessionsIncomplete(server.id, reason);
            addSystemLog(
              'warn',
              'sessions',
              `Session probe incomplete on '${server.name}' (reason=${reason}). Last known sessions were kept and marked stale.`
            );
            return;
          }
          polledServerIds.push(server.id);
          for (const s of result.sessions) {
            clusterSessions.push({
              serverId: server.id,
              serverName: server.name,
              username: s.username,
              pid: s.pid,
              clientIp: s.clientIp,
              protocol: s.protocol,
              startedAt: s.startedAt,
            });
          }
        } catch (err) {
          console.error(`[POST /api/sessions/refresh] probe failed for '${server.name}':`, err);
          markServerSessionsIncomplete(server.id, 'session_probe_failed');
        }
      });

      if (epoch !== currentObservationEpoch()) return res.status(409).json({ error: 'Database restored. Refresh sessions again.' });
      if (polledServerIds.length > 0) {
        // Preserve existing started_at for already-active sessions across manual refresh
        const existingSessionStarts = new Map<string, string>();
        const placeholders = polledServerIds.map(() => '?').join(',');
        const existingRows = db
          .prepare(`SELECT server_id, pid, username, started_at FROM sessions WHERE server_id IN (${placeholders})`)
          .all(...polledServerIds) as Array<{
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
        for (const s of clusterSessions) {
          const priorStart = existingSessionStarts.get(`${s.serverId}-${s.pid}-${s.username}`);
          if (priorStart) s.startedAt = priorStart;
        }

        const { kept, excess } = evaluateClusterSessionLimits(clusterSessions, maxConnByUser);

        await runWithConcurrency(excess, 6, async ex => {
          if (epoch !== currentObservationEpoch()) return;
          const srv = serverMap.get(ex.serverId);
          if (!srv) return;
          await nodeExecutor.killPid(srv, ex.pid);
          addSystemLog(
            'warn',
            'sessions',
            `Auto-kicked extra session (PID ${ex.pid}) for '${ex.username}' on ${ex.serverName}.`
          );
        });

        if (epoch !== currentObservationEpoch()) return res.status(409).json({ error: 'Database restored. Refresh sessions again.' });
        runInTransaction(() => {
          const delStmt = db.prepare('DELETE FROM sessions WHERE server_id = ?');
          for (const srvId of polledServerIds) {
            delStmt.run(srvId);
            db.prepare(
              "UPDATE servers SET sessions_checked_at = ?, sessions_status = 'ok', sessions_reason = '' WHERE id = ?"
            ).run(new Date().toISOString(), srvId);
          }

          const insertSess = db.prepare(`
            INSERT OR REPLACE INTO sessions (id, user_id, username, server_id, client_ip, pid, protocol, started_at, bytes_used)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)
          `);

          for (const s of kept) {
            const matchedUser = userMap.get(s.username);
            insertSess.run(
              `${s.serverId}-${s.pid}`,
              matchedUser?.id ?? null,
              s.username,
              s.serverId,
              s.clientIp,
              s.pid,
              s.protocol,
              s.startedAt
            );
          }
        });

        if (kept.length > 0) {
          await activateFirstConnections(kept.map(s => s.username));
        }
      }
    }

    res.json(listSerializedSessions());
  } catch (err) {
    console.error('[POST /api/sessions/refresh]', err);
    res.status(500).json({ error: 'Failed to refresh sessions' });
  }
});

// Kill a specific session by ID
router.post('/:id/kill', requireAdmin, async (req, res) => {
  const sessionId = String(req.params.id || '').trim();
  const db = getDb();
  const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId) as any;

  if (!session) {
    res.status(404).json({ error: 'Session not found' });
    return;
  }

  if (!isValidPid(session.pid)) {
    res.status(400).json({ error: 'Invalid session PID' });
    return;
  }

  const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(session.server_id) as unknown as ServerRecord | undefined;
  if (server) {
    await nodeExecutor.killPid(server, Number(session.pid));
  }

  db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
  addSystemLog('info', 'sessions', `Disconnected session ${sessionId} (user '${session.username}', PID ${session.pid}).`);
  res.json({ success: true });
});

// Kick all sessions for a specific user (directly on assigned nodes + cached session PIDs)
router.post('/kick-user/:userId', requireAdmin, async (req, res) => {
  const userId = Number(req.params.userId);
  const db = getDb();
  const user = db.prepare('SELECT id, username, group_id FROM users WHERE id = ?').get(userId) as any;
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  const sessions = db.prepare('SELECT * FROM sessions WHERE user_id = ?').all(userId) as any[];
  const group = user.group_id
    ? (db.prepare('SELECT server_ids FROM groups WHERE id = ?').get(user.group_id) as { server_ids: string } | undefined)
    : undefined;
  const serverIds = group ? safeParseNumberArray(group.server_ids) : [];
  const allServers = db.prepare('SELECT * FROM servers').all() as unknown as ServerRecord[];
  const assignedServers = allServers.filter(s => serverIds.includes(s.id));

  let kicked = 0;
  const kickedServerIds = new Set<number>();
  await runWithConcurrency(assignedServers, 6, async srv => {
    kickedServerIds.add(srv.id);
    try {
      const r = await nodeExecutor.kickUserSessions(srv, user.username);
      kicked += r.killedCount;
    } catch {
      // Continue kicking remaining nodes
    }
  });
  for (const s of sessions) {
    if (kickedServerIds.has(s.server_id)) continue;
    const server = allServers.find(srv => srv.id === s.server_id);
    if (server && isValidPid(s.pid)) {
      const r = await nodeExecutor.killPid(server, Number(s.pid));
      if (r.ok) kicked += 1;
    }
  }
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  addSystemLog('info', 'sessions', `Disconnected all active sessions for '${user.username}' (terminated ${kicked} process(es)).`);
  res.json({ success: true, kicked: Math.max(kicked, sessions.length) });
});

export default router;
