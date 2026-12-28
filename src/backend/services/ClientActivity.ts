import { isIP } from 'node:net';
import { getDb } from '../db';

// Session details are private to the signed-in account, never part of /sub/:token.
export function clientActivity(userId: number, serverIds: number[]) {
  const db = getDb();
  const threshold = Date.now() - 90_000;
  const nodes = db.prepare(
    'SELECT id, sessions_checked_at, traffic_checked_at, sessions_status, traffic_status FROM servers WHERE id IN (SELECT value FROM json_each(?))'
  ).all(JSON.stringify(serverIds)) as Array<any>;
  const fresh = (value: unknown) => {
    const ms = Date.parse(String(value));
    return Number.isFinite(ms) && ms >= threshold;
  };
  const sessionsOk = (n: any) => fresh(n.sessions_checked_at) && (!n.sessions_status || n.sessions_status === 'ok');
  const trafficOk = (n: any) => fresh(n.traffic_checked_at) && (!n.traffic_status || n.traffic_status === 'ok');
  const connections = db.prepare(`
    SELECT s.client_ip, s.started_at, s.protocol, srv.name, srv.id, srv.sessions_checked_at, srv.sessions_status
    FROM sessions s JOIN servers srv ON srv.id=s.server_id
    JOIN users u ON u.id=s.user_id AND u.username=s.username
    WHERE s.user_id=? ORDER BY s.started_at DESC
  `).all(userId).filter(row => serverIds.includes(Number(row.id)) && sessionsOk(row)).map(row => {
    const ip = String(row.client_ip).replace(/^::ffff:/i, '');
    return {
      serverName: row.name, protocol: row.protocol, startedAt: row.started_at,
      clientIp: isIP(ip) && ip !== '::1' && !ip.startsWith('127.') ? ip : null,
    };
  });
  return {
    activeSessions: connections.length, connections,
    sessionsIncomplete: nodes.length !== serverIds.length || nodes.some(n => !sessionsOk(n)),
    trafficIncomplete: nodes.length !== serverIds.length || nodes.some(n => !trafficOk(n)),
  };
}
