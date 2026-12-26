import { isIP } from 'node:net';
import { getDb } from '../db';

// Session details are private to the signed-in account, never part of /sub/:token.
export function clientActivity(userId: number, serverIds: number[]) {
  const db = getDb();
  const threshold = Date.now() - 90_000;
  const nodes = db.prepare('SELECT id, sessions_checked_at, traffic_checked_at FROM servers WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify(serverIds));
  const fresh = (value: unknown) => Date.parse(String(value)) >= threshold;
  const connections = db.prepare(`
    SELECT s.client_ip, s.started_at, s.protocol, srv.name, srv.id, srv.sessions_checked_at
    FROM sessions s JOIN servers srv ON srv.id=s.server_id
    JOIN users u ON u.id=s.user_id AND u.username=s.username
    WHERE s.user_id=? ORDER BY s.started_at DESC
  `).all(userId).filter(row => serverIds.includes(Number(row.id)) && fresh(row.sessions_checked_at)).map(row => {
    const ip = String(row.client_ip).replace(/^::ffff:/i, '');
    return {
      serverName: row.name, protocol: row.protocol, startedAt: row.started_at,
      clientIp: isIP(ip) && ip !== '::1' && !ip.startsWith('127.') ? ip : null,
    };
  });
  return {
    activeSessions: connections.length, connections,
    sessionsIncomplete: nodes.length !== serverIds.length || nodes.some(n => !fresh(n.sessions_checked_at)),
    trafficIncomplete: nodes.length !== serverIds.length || nodes.some(n => !fresh(n.traffic_checked_at)),
  };
}
