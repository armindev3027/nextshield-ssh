import { Router } from 'express';
import { addSystemLog, getDb } from '../db';
import { isValidPid } from '../validators';
import { requireAdmin } from '../middleware/auth';
import { nodeExecutor, ServerRecord } from '../services/NodeExecutor';

const router = Router();

// Refresh and return live sessions across all nodes
router.get('/', requireAdmin, async (req, res) => {
  try {
    const db = getDb();
    const shouldRefresh = req.query.refresh !== 'false';

    if (shouldRefresh && nodeExecutor.isHostExecutionEnabled()) {
      const servers = db.prepare('SELECT * FROM servers').all() as unknown as ServerRecord[];
      const users = db.prepare('SELECT id, username, expiry_mode, expiry_days, first_connected_at, max_connections FROM users').all() as any[];
      const userMap = new Map<string, any>();
      for (const u of users) userMap.set(u.username, u);

      for (const server of servers) {
        const { sessions, sandbox } = await nodeExecutor.readLiveSessions(server);
        if (sandbox) continue;

        db.prepare('DELETE FROM sessions WHERE server_id = ?').run(server.id);
        const insertSess = db.prepare(`
          INSERT OR REPLACE INTO sessions (id, user_id, username, server_id, client_ip, pid, protocol, started_at, bytes_used)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)
        `);

        const countsByUser = new Map<string, number>();

        for (const s of sessions) {
          const matchedUser = userMap.get(s.username);
          const curCount = (countsByUser.get(s.username) || 0) + 1;
          countsByUser.set(s.username, curCount);

          // Enforce maxConnections live if user exceeds limit
          if (matchedUser && curCount > matchedUser.max_connections) {
            await nodeExecutor.killPid(server, s.pid);
            addSystemLog(
              'warn',
              'sessions',
              `Auto-kicked extra session (PID ${s.pid}) for '${s.username}' on ${server.name} (limit ${matchedUser.max_connections}).`
            );
            continue;
          }

          // Activate first_connect expiry timer on first observed connection
          if (matchedUser && matchedUser.expiry_mode === 'first_connect' && !matchedUser.first_connected_at) {
            const nowIso = new Date().toISOString();
            const expIso = new Date(Date.now() + matchedUser.expiry_days * 24 * 60 * 60 * 1000).toISOString();
            db.prepare('UPDATE users SET first_connected_at = ?, expires_at = ? WHERE id = ?').run(
              nowIso,
              expIso,
              matchedUser.id
            );
            matchedUser.first_connected_at = nowIso;
            addSystemLog('info', 'users', `First connection detected for '${s.username}'; expiry set to ${expIso.slice(0, 10)}.`);
          }

          insertSess.run(
            `${server.id}-${s.pid}`,
            matchedUser?.id ?? null,
            s.username,
            server.id,
            s.clientIp,
            s.pid,
            s.protocol,
            s.startedAt
          );
        }
      }
    }

    const rows = db
      .prepare(`
        SELECT s.*, u.name as user_name, srv.name as server_name
        FROM sessions s
        LEFT JOIN users u ON u.id = s.user_id
        LEFT JOIN servers srv ON srv.id = s.server_id
        ORDER BY s.started_at DESC
      `)
      .all() as any[];

    res.json(
      rows.map(r => ({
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
      }))
    );
  } catch (err) {
    console.error('[GET /api/sessions]', err);
    res.status(500).json({ error: 'Failed to load sessions' });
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

// Kick all sessions for a specific user
router.post('/kick-user/:userId', requireAdmin, async (req, res) => {
  const userId = Number(req.params.userId);
  const db = getDb();
  const user = db.prepare('SELECT id, username, group_id FROM users WHERE id = ?').get(userId) as any;
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  const sessions = db.prepare('SELECT * FROM sessions WHERE user_id = ?').all(userId) as any[];
  for (const s of sessions) {
    const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(s.server_id) as unknown as ServerRecord | undefined;
    if (server && isValidPid(s.pid)) {
      await nodeExecutor.killPid(server, Number(s.pid));
    }
  }
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  addSystemLog('info', 'sessions', `Disconnected all active sessions for '${user.username}'.`);
  res.json({ success: true, kicked: sessions.length });
});

export default router;
