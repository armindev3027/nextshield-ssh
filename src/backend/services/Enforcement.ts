import { safeParseNumberArray } from '../validators';
import { addSystemLog, getDb } from '../db';
import { computeEffectiveUserStatus } from '../domain/rules';
import {
  evaluateSessionStopFromProbe,
  summarizeRestrictionEnforcement,
  type NodeRestrictionOutcome,
  type NodeSessionStopStatus,
  type RestrictionEnforcementSummary,
} from '../domain/enforcement';
import { nodeExecutor, ServerRecord } from './NodeExecutor';

export function sanitizeReasonCode(code: string, fallback = 'enforcement_status_unknown'): string {
  const value = String(code || '');
  return /^[a-z0-9_]{3,64}$/.test(value) ? value : fallback;
}

/**
 * Live post-lock verification on a single node. Never consults the panel
 * sessions table: absence of a DB row is not proof that a session stopped.
 */
export async function verifyLockStopOnNode(
  server: ServerRecord,
  username: string
): Promise<{ sessionsStopped: NodeSessionStopStatus; reasonCode: string; verifiedAt: number }> {
  try {
    const probe = await nodeExecutor.readLiveSessions(server);
    const decision = evaluateSessionStopFromProbe(probe, username);
    return {
      sessionsStopped: decision.sessionsStopped,
      reasonCode: sanitizeReasonCode(decision.reasonCode),
      verifiedAt: performance.now(),
    };
  } catch {
    return {
      sessionsStopped: 'unknown',
      reasonCode: 'session_probe_failed',
      verifiedAt: performance.now(),
    };
  }
}

export function recordUserEnforcementState(
  username: string,
  summary: RestrictionEnforcementSummary,
  userId?: number | null,
  mergeNode = false,
  skipIfActive = false
): RestrictionEnforcementSummary {
  try {
    const db = getDb();
    const user = db.prepare(`SELECT u.id, u.enforcement_nodes, u.status, u.quota_bytes, u.used_bytes,
      u.expires_at, g.server_ids
      FROM users u LEFT JOIN groups g ON g.id=u.group_id WHERE u.username=?`)
      .get(username) as any;
    if (!user || (userId != null && user.id !== userId)) return summarizeEmptyNoNodes();

    // An administrator may re-enable or reset an account while a slow node
    // response is still in flight. Never persist a stale scheduler restriction
    // snapshot for an account that is currently active.
    if (skipIfActive && computeEffectiveUserStatus(user) === 'active') {
      db.prepare(`
        UPDATE users SET enforcement_nodes='[]', enforcement_status='', enforcement_reason='',
          enforcement_checked_at=NULL, enforcement_confirmed_count=0, enforcement_total_nodes=0
        WHERE id=?
      `).run(user.id);
      return {
        ...summarizeEmptyNoNodes(),
        status: 'unknown',
        reasonCode: 'account_active_no_restriction',
      };
    }

    // A single-node retry must not erase the state of other assigned servers.
    // New fleet-wide decisions start a new snapshot, including failed commands.
    const assigned = new Set(safeParseNumberArray(user.server_ids));
    const results = new Map<number, NodeRestrictionOutcome>();
    if (mergeNode) {
      const previous: NodeRestrictionOutcome[] = JSON.parse(String(user.enforcement_nodes));
      for (const item of previous) {
        if (assigned.has(item.serverId)) results.set(item.serverId, item);
      }
    }
    for (const item of summary.outcomes) {
      if (assigned.has(item.serverId)) results.set(item.serverId, item);
    }
    for (const serverId of assigned) {
      if (results.has(serverId)) continue;
      results.set(serverId, {
        serverId, serverName: '', reachability: 'unknown', command: 'unknown',
        sessionsStopped: 'unknown', queued: false, reasonCode: 'node_outcome_missing',
      });
    }
    const outcomes = Array.from(results.values());
    const combined = summarizeRestrictionEnforcement(outcomes, assigned.size);
    db.prepare(`
      UPDATE users SET enforcement_status=?, enforcement_reason=?, enforcement_checked_at=?,
        enforcement_confirmed_count=?, enforcement_total_nodes=?, enforcement_nodes=?
      WHERE id=?
    `).run(combined.status, sanitizeReasonCode(combined.reasonCode), new Date().toISOString(),
      combined.stopConfirmedCount, combined.totalNodes, JSON.stringify(outcomes), user.id);
    return combined;
  } catch {
    // Never claim fleet-wide success when the stored node outcomes were unavailable.
    return { ...summary, confirmed: false, status: 'unknown', reasonCode: 'enforcement_state_unavailable' };
  }
}

/**
 * Admin-visible log line with explicit separation of command success, stop
 * confirmation and unknown node state. Reason is a safe code, never raw stderr.
 */
export function logRestrictionOutcome(
  username: string,
  action: 'quota' | 'expired' | 'manual' | 'queue',
  summary: RestrictionEnforcementSummary
): void {
  const reason = sanitizeReasonCode(summary.reasonCode);
  const level = summary.confirmed ? 'info' : 'warn';
  addSystemLog(
    level,
    'enforcement',
    `User '${username}' restriction (${action}): status=${summary.status}; ` +
      `lock_command=${summary.commandAppliedCount}/${summary.totalNodes}; ` +
      `sessions_stop_confirmed=${summary.stopConfirmedCount}/${summary.totalNodes}; ` +
      `queued=${summary.queuedCount}; unknown_nodes=${summary.unknownNodeCount}; reason=${reason}.`
  );
}

export function summarizeEmptyNoNodes(): RestrictionEnforcementSummary {
  return {
    status: 'not_assigned',
    confirmed: false,
    commandAppliedCount: 0,
    stopConfirmedCount: 0,
    queuedCount: 0,
    failedCount: 0,
    unknownNodeCount: 0,
    totalNodes: 0,
    reasonCode: 'no_assigned_nodes',
    outcomes: [],
  };
}
