import {
  classifyTrafficErrors,
  currentObservationEpoch,
  getServerLastCompleteSampleAt,
  getTrafficRateObservation,
  markTrafficUnavailable,
  nextTrafficSampleToken,
  recordTraffic,
} from './Traffic';
import { getConfig } from '../config';
import {
  DEFAULT_PREDICTIVE_QUOTA_POLICY,
  observationKey,
  planPredictiveQuotaPolls,
  type PredictiveAccountInput,
  type PredictiveObservationInput,
  type PredictiveServerInput,
} from '../domain/quotaPredictive';
import { addSystemLog, getDb } from '../db';
import { ClusterSessionItem, evaluateClusterSessionLimits } from '../domain/rules';
import {
  summarizeRestrictionEnforcement,
  type NodeRestrictionOutcome,
  type RestrictionEnforcementSummary,
} from '../domain/enforcement';
import { safeParseJsonArray, safeParseNumberArray } from '../validators';
import { nodeExecutor, runWithConcurrency, ServerRecord } from './NodeExecutor';
import { executeUserSyncAcrossServers, processPendingSyncQueue } from './SyncQueue';
import { activateFirstConnections } from './FirstConnect';
import {
  logRestrictionOutcome,
  recordUserEnforcementState,
  sanitizeReasonCode,
} from './Enforcement';

let timer: NodeJS.Timeout | null = null;
let initialTimer: NodeJS.Timeout | null = null;
let nextMetricsAt = 0;
let pollingEpoch = currentObservationEpoch();
let sessionCyclePromise: Promise<void> | null = null;
let metricsCyclePromise: Promise<void> | null = null;
const trafficWarnings = new Map<number, string>();
const sessionWarnings = new Map<number, string>();
const dropbearWarnings = new Map<number, string>();
const trafficInFlight = new Map<number, Promise<void>>();
const pendingRestrictionTasks = new Set<Promise<void>>();
const activeRestrictionUsers = new Set<string>();

// Stage 5C experimental predictive sampling state (only used when the flag is on).
let predictiveSamplerActive = false;
let predictiveTimer: NodeJS.Timeout | null = null;
let predictiveNextBaseTickAt: number | null = null;
const predictiveMonitoredSinceByUser = new Map<string, number>();
const predictiveNodeExtraPolls = new Map<number, number[]>();
const predictiveNodeLastExtraPollAt = new Map<number, number>();
const lastTrafficPollStartedAtByServer = new Map<number, number>();
const PREDICTIVE_MAX_WAKE_MS = 1000;

const MAX_FLEET_CONCURRENCY = 6;

export type SchedulerTimingStage =
  | 'traffic_observed'
  | 'traffic_recorded'
  | 'restriction_decided'
  | 'enforcement_started'
  | 'enforcement_lock_response'
  | 'enforcement_node_confirmed'
  | 'enforcement_node_unconfirmed'
  | 'enforcement_pending'
  | 'enforcement_unconfirmed'
  | 'enforcement_confirmed';

export interface SchedulerTimingEvent {
  stage: SchedulerTimingStage;
  at: number;
  serverId?: number;
  username?: string;
}

let timingObserver: ((event: SchedulerTimingEvent) => void) | null = null;

/** Optional local diagnostics/test hook; no-op unless registered. */
export function setSchedulerTimingObserver(observer: ((event: SchedulerTimingEvent) => void) | null): void {
  timingObserver = observer;
}

function emitTiming(
  stage: SchedulerTimingStage,
  details: Omit<SchedulerTimingEvent, 'stage' | 'at'> = {},
  at: number = performance.now()
): void {
  if (!timingObserver) return;
  try {
    timingObserver({ stage, at, ...details });
  } catch {
    // A diagnostic observer must never affect enforcement.
  }
}

function computeCooldownIso(consecutiveFailures: number, nowMs: number): string {
  // Exponential circuit breaker: 2m -> 5m -> 10m
  const mins = consecutiveFailures <= 2 ? 2 : consecutiveFailures === 3 ? 5 : 10;
  return new Date(nowMs + mins * 60 * 1000).toISOString();
}

function trackRestrictionTask(task: Promise<void>): void {
  pendingRestrictionTasks.add(task);
  task.finally(() => {
    pendingRestrictionTasks.delete(task);
  });
}

/** Test/shutdown helper: wait for background quota/expiry lock sync attempts started by the scheduler. */
export async function waitForPendingEnforcement(timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (pendingRestrictionTasks.size > 0) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw Error('Timed out waiting for pending enforcement');
    let timeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        Promise.allSettled(Array.from(pendingRestrictionTasks)),
        new Promise<void>((_, reject) => {
          timeout = setTimeout(() => reject(Error('Timed out waiting for pending enforcement')), remaining);
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }
}

/**
 * Mark a node's session list as stale/incomplete WITHOUT deleting last-known
 * rows. A probe failure must never look like "zero definite connections".
 */
function markSessionsUnavailable(serverId: number, reasonCode = 'session_probe_failed'): void {
  try {
    const db = getDb();
    const safeCode = sanitizeReasonCode(reasonCode, 'session_probe_failed');
    db.prepare(
      "UPDATE servers SET sessions_checked_at = NULL, sessions_status = 'incomplete', sessions_reason = ? WHERE id = ?"
    ).run(safeCode, serverId);
  } catch {
    // Best effort: never crash a scheduler tick on cleanup.
  }
}

function persistDropbearCapability(
  srv: ServerRecord,
  compatibility: NonNullable<Awaited<ReturnType<typeof nodeExecutor.readLiveSessions>>['dropbearCompatibility']>
): void {
  try {
    const db = getDb();
    const reason = sanitizeReasonCode(compatibility.reasonCode, 'dropbear_compatibility_unknown');
    const nowIso = new Date().toISOString();
    db.prepare(
      'UPDATE servers SET dropbear_compat = ?, dropbear_compat_reason = ?, capabilities_checked_at = ? WHERE id = ?'
    ).run(compatibility.status, reason, nowIso, srv.id);
    const previous = String((srv as any).dropbear_compat || '');
    const previousReason = String((srv as any).dropbear_compat_reason || '');
    if (
      compatibility.status !== 'reliable' &&
      (previous !== compatibility.status || previousReason !== reason || dropbearWarnings.get(srv.id) !== reason)
    ) {
      dropbearWarnings.set(srv.id, reason);
      addSystemLog(
        'warn',
        'capabilities',
        `Dropbear compatibility on node '${srv.name}' is ${compatibility.status} (reason=${reason}). ` +
          'Quota enforcement and disconnection may not be verifiable because account-level traffic/session attribution is unreliable. ' +
          'Dropbear is not recommended by default for limited accounts. ' +
          'Root cause (e.g. root-owned forwarding workers) remains unresolved; no service, access or firewall was changed automatically.'
      );
    } else if (compatibility.status === 'reliable') {
      dropbearWarnings.delete(srv.id);
    }
  } catch {
    // Capability persistence is diagnostic only.
  }
}

interface RestrictionCandidate {
  id: number;
  username: string;
  group_id: number | null;
  reason: 'expired' | 'quota' | 'queue';
}

function parseStoredOutcomes(raw: unknown): NodeRestrictionOutcome[] {
  try {
    const parsed = JSON.parse(String(raw || '[]'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function unknownRestrictionOutcomes(servers: ServerRecord[], reasonCode: string): NodeRestrictionOutcome[] {
  return servers.map(srv => ({
    serverId: srv.id,
    serverName: srv.name,
    reachability: 'unknown' as const,
    command: 'unknown' as const,
    sessionsStopped: 'unknown' as const,
    reasonCode,
    queued: false,
  }));
}

function transitionExpiredUsers(nowIso: string): RestrictionCandidate[] {
  const db = getDb();
  const rows = db
    .prepare("SELECT id, username, group_id FROM users WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at <= ?")
    .all(nowIso) as any[];
  const update = db.prepare(
    "UPDATE users SET status = 'expired' WHERE id = ? AND status = 'active' AND expires_at IS NOT NULL AND expires_at <= ?"
  );
  const transitioned: RestrictionCandidate[] = [];
  for (const row of rows) {
    if (Number(update.run(row.id, nowIso).changes) === 1) {
      emitTiming('restriction_decided', { username: row.username });
      transitioned.push({ id: row.id, username: row.username, group_id: row.group_id, reason: 'expired' });
    }
  }
  return transitioned;
}

function transitionOverQuotaUsers(usernames?: Iterable<string>): RestrictionCandidate[] {
  const db = getDb();
  const names = usernames ? Array.from(new Set(usernames)) : null;
  const selectOne = db.prepare(
    "SELECT id, username, group_id FROM users WHERE username = ? AND status = 'active' AND quota_bytes > 0 AND used_bytes >= quota_bytes"
  );
  const update = db.prepare(
    "UPDATE users SET status = 'quota_exceeded' WHERE id = ? AND status = 'active' AND quota_bytes > 0 AND used_bytes >= quota_bytes"
  );
  let rows: any[];
  if (names) {
    rows = [];
    for (const username of names) {
      const row = selectOne.get(username);
      if (row) rows.push(row);
    }
  } else {
    rows = db
      .prepare("SELECT id, username, group_id FROM users WHERE status = 'active' AND quota_bytes > 0 AND used_bytes >= quota_bytes")
      .all() as any[];
  }
  const transitioned: RestrictionCandidate[] = [];
  for (const row of rows) {
    if (Number(update.run(row.id).changes) === 1) {
      emitTiming('restriction_decided', { username: row.username });
      transitioned.push({ id: row.id, username: row.username, group_id: row.group_id, reason: 'quota' });
    }
  }
  return transitioned;
}

function launchRestrictionForServers(
  candidate: RestrictionCandidate,
  servers: ServerRecord[],
  recovery: boolean
): void {
  if (activeRestrictionUsers.has(candidate.username)) return;
  activeRestrictionUsers.add(candidate.username);

  // Persist a durable "in progress" snapshot before touching nodes. If the panel
  // process restarts between two node responses, the next tick can safely retry
  // only the still-missing nodes without ever confirming the whole account early.
  if (!recovery && servers.length > 0) {
    const initial = summarizeRestrictionEnforcement(
      unknownRestrictionOutcomes(servers, 'enforcement_in_progress'),
      servers.length
    );
    recordUserEnforcementState(candidate.username, initial, candidate.id, false, true);
  }

  const task = (async () => {
    emitTiming('enforcement_started', { username: candidate.username });
    let summary: RestrictionEnforcementSummary;
    try {
      const result = await executeUserSyncAcrossServers(
        servers,
        'lock_user',
        {
          userId: candidate.id,
          username: candidate.username,
        },
        {
          onNodeLockResponse: info => {
            emitTiming(
              'enforcement_lock_response',
              { serverId: info.serverId, username: candidate.username },
              info.at
            );
          },
          onNodeLockVerified: info => {
            emitTiming(
              info.sessionsStopped === 'confirmed'
                ? 'enforcement_node_confirmed'
                : 'enforcement_node_unconfirmed',
              { serverId: info.serverId, username: candidate.username },
              info.at
            );
          },
          onNodeOutcome: outcome => {
            const partial = summarizeRestrictionEnforcement([outcome], servers.length);
            recordUserEnforcementState(candidate.username, partial, candidate.id, true, true);
          },
        }
      );
      summary = result.enforcement || summarizeRestrictionEnforcement(result.outcomes, servers.length);
    } catch (err) {
      console.error('[Scheduler] Failed to push account restriction', candidate.username, err);
      summary = summarizeRestrictionEnforcement(
        unknownRestrictionOutcomes(servers, 'enforcement_error_unknown'),
        servers.length
      );
    }
    try {
      summary = recordUserEnforcementState(candidate.username, summary, candidate.id, recovery, true);
      const confirmed = summary.confirmed === true;
      emitTiming(confirmed ? 'enforcement_confirmed' : 'enforcement_pending', { username: candidate.username });
      if (
        !confirmed &&
        (summary.status === 'command_succeeded_stop_unconfirmed' ||
          summary.status === 'unknown' ||
          summary.status === 'failed')
      ) {
        emitTiming('enforcement_unconfirmed', { username: candidate.username });
      }
      logRestrictionOutcome(candidate.username, candidate.reason, summary);
    } finally {
      activeRestrictionUsers.delete(candidate.username);
    }
  })();
  trackRestrictionTask(task);
}

function launchRestrictions(
  candidates: RestrictionCandidate[],
  serversForGroup: (groupId: number | null) => ServerRecord[]
): void {
  for (const candidate of candidates) {
    if (activeRestrictionUsers.has(candidate.username)) continue;
    launchRestrictionForServers(candidate, serversForGroup(candidate.group_id), false);
  }
}

/**
 * After a process restart (or a missed node response), finish restrictions whose
 * stored per-node snapshot still has missing/in-progress outcomes. Nodes that
 * already have a queued lock job or a confirmed stop are not touched again.
 */
function recoverIncompleteRestrictions(
  serversForGroup: (groupId: number | null) => ServerRecord[]
): void {
  try {
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT id, username, group_id, status, enforcement_status, enforcement_nodes
         FROM users
         WHERE status != 'active'
           AND enforcement_status != 'confirmed'
           AND (enforcement_status != '' OR enforcement_nodes != '[]')`
      )
      .all() as any[];
    if (rows.length === 0) return;
    const queuedStmt = db.prepare(
      "SELECT server_id FROM node_sync_queue WHERE username = ? AND action = 'lock_user'"
    );
    for (const row of rows) {
      if (activeRestrictionUsers.has(row.username)) continue;
      const servers = serversForGroup(row.group_id);
      if (servers.length === 0) continue;
      const previous = new Map(
        parseStoredOutcomes(row.enforcement_nodes).map(item => [Number(item.serverId), item] as const)
      );
      const queuedServers = new Set(
        (queuedStmt.all(row.username) as Array<{ server_id: number }>).map(item => Number(item.server_id))
      );
      const targets = servers.filter(srv => {
        if (queuedServers.has(srv.id)) return false;
        const outcome = previous.get(srv.id);
        if (!outcome) return true;
        if (outcome.queued) return false;
        if (outcome.command === 'applied' && outcome.sessionsStopped === 'confirmed') return false;
        return (
          outcome.reasonCode === 'node_outcome_missing' ||
          outcome.reasonCode === 'enforcement_in_progress'
        );
      });
      if (targets.length === 0) continue;
      const reason = row.status === 'expired' ? 'expired' : row.status === 'quota_exceeded' ? 'quota' : 'queue';
      launchRestrictionForServers(
        { id: Number(row.id), username: row.username, group_id: row.group_id, reason },
        targets,
        true
      );
    }
  } catch {
    // Recovery is best effort and must never abort a housekeeping tick.
  }
}

function sampleUsernames(sample: { counters?: Partial<Record<string, Record<string, number>>> }): string[] {
  const names = new Set<string>();
  for (const totals of Object.values(sample.counters || {})) {
    if (!totals || typeof totals !== 'object') continue;
    for (const username of Object.keys(totals)) names.add(username);
  }
  return Array.from(names);
}

function startTrafficPoll(
  srv: ServerRecord,
  serversForGroup: (groupId: number | null) => ServerRecord[],
  nowMsOverride?: number
): Promise<void> {
  const existing = trafficInFlight.get(srv.id);
  if (existing) return existing;

  lastTrafficPollStartedAtByServer.set(srv.id, nowMsOverride ?? Date.now());
  const token = nextTrafficSampleToken(srv.id);
  const task = (async () => {
    try {
      const sample = await nodeExecutor.collectUserTraffic(srv);
      if (!sample) return;
      emitTiming('traffic_observed', { serverId: srv.id });
      const result = recordTraffic(srv.id, sample, {
        sequence: token.sequence,
        epoch: token.epoch,
        nowMs: nowMsOverride,
      });
      if (!result.applied) return; // Stale/out-of-order sample from an older request or pre-restore epoch.
      emitTiming('traffic_recorded', { serverId: srv.id });
      if (sample.errors.length || result.checkedAt === null) {
        if (sample.errors.length) {
          console.error('[Scheduler] Traffic poll incomplete on server', srv.id, sample.errors.join(' | '));
        }
        const reason = classifyTrafficErrors(sample.errors, sample.counters);
        if (trafficWarnings.get(srv.id) !== reason) {
          addSystemLog(
            'warn',
            'traffic',
            `Usage counters incomplete on '${srv.name}' (reason=${reason}). Last known usage was preserved; check nftables and NEXUS_QUOTA.`
          );
          trafficWarnings.set(srv.id, reason);
        }
      } else {
        trafficWarnings.delete(srv.id);
      }
      // Decide immediately from the just-committed totals instead of waiting for
      // session/metrics/other-node work in the same housekeeping tick.
      const candidates = transitionOverQuotaUsers(sampleUsernames(sample));
      launchRestrictions(candidates, serversForGroup);
    } catch (err: any) {
      if (token.epoch !== currentObservationEpoch()) return;
      console.error('[Scheduler] Traffic poll failed on server', srv.id, err);
      const message = String(err?.message || '');
      const reason =
        err instanceof SyntaxError || /invalid traffic|unexpected|json/i.test(message)
          ? 'traffic_sample_invalid'
          : 'traffic_probe_failed';
      markTrafficUnavailable(srv.id, reason);
      if (trafficWarnings.get(srv.id) !== reason) {
        addSystemLog(
          'warn',
          'traffic',
          `Usage sample unavailable on '${srv.name}' (reason=${reason}). Last known usage was preserved; check nftables and NEXUS_QUOTA.`
        );
        trafficWarnings.set(srv.id, reason);
      }
    }
  })();

  trafficInFlight.set(srv.id, task);
  task.finally(() => {
    if (trafficInFlight.get(srv.id) === task) trafficInFlight.delete(srv.id);
  });
  return task;
}

interface PredictiveContext {
  plan: ReturnType<typeof planPredictiveQuotaPolls>;
  activePollServers: ServerRecord[];
  serversForGroup: (groupId: number | null) => ServerRecord[];
}

function loadPredictiveContext(nowMs: number): PredictiveContext | null {
  const db = getDb();
  const groups = db.prepare('SELECT id, server_ids FROM groups').all() as Array<{ id: number; server_ids: string }>;
  const servers = db.prepare('SELECT * FROM servers').all() as unknown as (ServerRecord & { traffic_status?: string })[];
  const serverMap = new Map<number, ServerRecord>();
  for (const srv of servers) serverMap.set(srv.id, srv);
  const groupMap = new Map<number, number[]>();
  for (const grp of groups) groupMap.set(grp.id, safeParseNumberArray(grp.server_ids).filter(id => serverMap.has(id)));

  const activePollServers = servers.filter(srv => {
    if (srv.mode === 'remote' && srv.cooldown_until && new Date(srv.cooldown_until).getTime() > nowMs) {
      return false;
    }
    return true;
  });
  const activePollIds = new Set(activePollServers.map(srv => srv.id));
  const nowIso = new Date(nowMs).toISOString();

  const users = db
    .prepare("SELECT username, status, quota_bytes, used_bytes, group_id, expires_at, expiry_mode FROM users WHERE status = 'active' AND quota_bytes > 0 AND used_bytes < quota_bytes")
    .all() as any[];
  const accounts: PredictiveAccountInput[] = [];
  const currentUsernames = new Set<string>();
  for (const user of users) {
    if (user.expiry_mode !== 'unlimited' && user.expires_at && user.expires_at <= nowIso) continue;
    if (!user.group_id) continue;
    const assigned = groupMap.get(Number(user.group_id)) || [];
    if (assigned.length === 0) continue;
    currentUsernames.add(user.username);
    accounts.push({
      username: user.username,
      status: user.status,
      quotaBytes: Number(user.quota_bytes || 0),
      usedBytes: Number(user.used_bytes || 0),
      assignedServerIds: assigned,
    });
  }
  // Keep the pre-first-sample anchor only for current limited accounts.
  for (const username of Array.from(predictiveMonitoredSinceByUser.keys())) {
    if (!currentUsernames.has(username)) predictiveMonitoredSinceByUser.delete(username);
  }
  for (const account of accounts) {
    if (!predictiveMonitoredSinceByUser.has(account.username)) {
      predictiveMonitoredSinceByUser.set(account.username, nowMs);
    }
  }

  const observations = new Map<string, PredictiveObservationInput>();
  for (const account of accounts) {
    const accountEntries: Array<{ key: string; entry: PredictiveObservationInput }> = [];
    let latestObservedAt: number | null = null;
    for (const serverId of account.assignedServerIds) {
      const observed = getTrafficRateObservation(serverId, account.username);
      const lastComplete = getServerLastCompleteSampleAt(serverId);
      let entry: PredictiveObservationInput = { observedAtMs: null, rateBytesPerSec: null };
      if (observed && (lastComplete === null || observed.observedAtMs >= lastComplete)) {
        entry = {
          observedAtMs: observed.observedAtMs,
          rateBytesPerSec: observed.rateBytesPerSec,
          previousBytes: observed.previousBytes,
        };
      } else if (lastComplete !== null) {
        // A complete sample happened after this user's last entry (user absent
        // from counters): keep freshness but do not invent a zero rate.
        entry = { observedAtMs: lastComplete, rateBytesPerSec: null };
      }
      if (entry.observedAtMs !== null && (latestObservedAt === null || entry.observedAtMs > latestObservedAt)) {
        latestObservedAt = entry.observedAtMs;
      }
      accountEntries.push({ key: observationKey(serverId, account.username), entry });
    }
    // For an unreachable/unobserved assigned node, anchor elapsed projection to
    // the latest observation of any sibling node (or monitor start) so an
    // offline node does not accumulate unbounded projected usage and pressure.
    const fallbackAt =
      latestObservedAt === null
        ? predictiveMonitoredSinceByUser.get(account.username) ?? nowMs
        : Math.max(predictiveMonitoredSinceByUser.get(account.username) ?? nowMs, latestObservedAt);
    for (const item of accountEntries) {
      if (item.entry.observedAtMs === null) {
        item.entry = { observedAtMs: fallbackAt, rateBytesPerSec: null, previousBytes: null };
      }
      observations.set(item.key, item.entry);
    }
  }

  const policy = DEFAULT_PREDICTIVE_QUOTA_POLICY;
  const serverInputs: PredictiveServerInput[] = servers.map(srv => {
    const times = (predictiveNodeExtraPolls.get(srv.id) || []).filter(
      t => t > nowMs - policy.budgetWindowMs
    );
    if (times.length > 0) predictiveNodeExtraPolls.set(srv.id, times);
    else predictiveNodeExtraPolls.delete(srv.id);
    const cooldownMs = srv.cooldown_until ? new Date(srv.cooldown_until).getTime() : null;
    const localDisabled = srv.mode === 'local' && !nodeExecutor.isHostExecutionEnabled();
    const lastExtra = predictiveNodeLastExtraPollAt.get(srv.id) ?? null;
    const lastPoll = lastTrafficPollStartedAtByServer.get(srv.id) ?? null;
    return {
      id: srv.id,
      pollable:
        activePollIds.has(srv.id) &&
        !trafficInFlight.has(srv.id) &&
        srv.traffic_status !== 'incomplete' &&
        srv.status !== 'offline' &&
        Number(srv.consecutive_failures || 0) === 0 &&
        !localDisabled,
      lastExtraPollAtMs:
        lastExtra === null ? lastPoll : lastPoll === null ? lastExtra : Math.max(lastExtra, lastPoll),
      extraPollTimesMs: times,
      cooldownUntilMs: cooldownMs,
    };
  });

  const nextBaseTickAtMs =
    predictiveNextBaseTickAt && predictiveNextBaseTickAt > nowMs
      ? predictiveNextBaseTickAt
      : nowMs + policy.samplePeriodMs;
  const plan = planPredictiveQuotaPolls({
    nowMs,
    accounts,
    servers: serverInputs,
    observations,
    monitoredSinceByUser: predictiveMonitoredSinceByUser,
    policy,
    nextBaseTickAtMs,
  });
  const serversForGroup = (groupId: number | null): ServerRecord[] => {
    if (!groupId) return [];
    const ids = groupMap.get(groupId) || [];
    return ids.map(id => serverMap.get(id)).filter((s): s is ServerRecord => Boolean(s));
  };
  return { plan, activePollServers, serversForGroup };
}

function clearPredictiveTimer(): void {
  if (predictiveTimer) {
    clearTimeout(predictiveTimer);
    predictiveTimer = null;
  }
}

function clearPredictiveState(): void {
  clearPredictiveTimer();
  predictiveNextBaseTickAt = null;
  predictiveMonitoredSinceByUser.clear();
  predictiveNodeExtraPolls.clear();
  predictiveNodeLastExtraPollAt.clear();
  lastTrafficPollStartedAtByServer.clear();
}

/** Test/restore helper: forget in-memory predictive rate anchors and budgets. */
export function resetPredictiveQuotaSamplingState(): void {
  clearPredictiveState();
}

/** Diagnostic/benchmark helper: declare the next base-tick timestamp. */
export function setPredictiveNextBaseTickAtMs(atMs: number | null): void {
  predictiveNextBaseTickAt = atMs;
}

function scheduleNextPredictiveStep(): void {
  clearPredictiveTimer();
  if (!predictiveSamplerActive || !getConfig().experimentalQuotaPredictiveSampling) return;
  // Revisit busy nodes without spinning on already-due work.
  let delay = trafficInFlight.size ? DEFAULT_PREDICTIVE_QUOTA_POLICY.minExtraIntervalMs : PREDICTIVE_MAX_WAKE_MS;
  try {
    const nowMs = Date.now();
    const context = loadPredictiveContext(nowMs);
    if (context) {
      if (context.plan.dueServerIds.length > 0) {
        delay = 0;
      } else if (context.plan.nextDueAtMs !== null) {
        delay = Math.max(0, Math.min(delay, context.plan.nextDueAtMs - nowMs));
      }
    }
  } catch (err) {
    console.error('[Scheduler] Predictive plan scheduling failed:', err);
  }
  predictiveTimer = setTimeout(() => {
    predictiveTimer = null;
    void runPredictiveQuotaStep().catch(err =>
      console.error('[Scheduler] Predictive quota sampling step failed:', err)
    );
  }, delay);
  if (typeof predictiveTimer.unref === 'function') predictiveTimer.unref();
}

export function startPredictiveTrafficSampler(): void {
  if (!getConfig().experimentalQuotaPredictiveSampling) return;
  if (predictiveSamplerActive) {
    scheduleNextPredictiveStep();
    return;
  }
  predictiveSamplerActive = true;
  scheduleNextPredictiveStep();
}

export function stopPredictiveTrafficSampler(): void {
  predictiveSamplerActive = false;
  clearPredictiveState();
}

/**
 * One deterministic predictive sampling step. Only traffic requests are issued,
 * and only for due nodes; the base 20 s housekeeping cadence is untouched.
 */
export async function runPredictiveQuotaStep(nowMsOverride?: number): Promise<void> {
  if (!getConfig().experimentalQuotaPredictiveSampling) {
    clearPredictiveTimer();
    return;
  }
  // Reserve each node synchronously. A pending request on another node must
  // never prevent the next timer from dispatching fresh work.
  const nowMs = nowMsOverride ?? Date.now();
  const tasks: Promise<void>[] = [];
  try {
    const context = loadPredictiveContext(nowMs);
    if (!context) return;
    const activeById = new Map(context.activePollServers.map(srv => [srv.id, srv] as const));
    for (const serverId of context.plan.dueServerIds) {
      const srv = activeById.get(serverId);
      if (!srv || trafficInFlight.has(serverId)) continue;
      tasks.push(startTrafficPoll(srv, context.serversForGroup, nowMsOverride));
      // Anchor the budget after dispatch, never to the earlier planning timestamp.
      // startTrafficPoll reserves the node synchronously before the next turn.
      const dispatchedAt = nowMsOverride ?? Date.now();
      const times = predictiveNodeExtraPolls.get(serverId) ?? [];
      times.push(dispatchedAt);
      predictiveNodeExtraPolls.set(serverId, times);
      predictiveNodeLastExtraPollAt.set(serverId, dispatchedAt);
    }
  } finally {
    if (predictiveSamplerActive) scheduleNextPredictiveStep();
  }
  if (tasks.length) {
    await Promise.allSettled(tasks);
    if (predictiveSamplerActive) scheduleNextPredictiveStep();
  }
}

async function runSessionCycle(
  servers: ServerRecord[],
  groups: Array<{ id: number; server_ids: string }>,
  serverMap: Map<number, ServerRecord>,
  nowMs: number,
  nowIso: string
): Promise<void> {
  const db = getDb();
  const epoch = currentObservationEpoch();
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

  const polledSessionServers = new Set<number>();
  const clusterSessions: ClusterSessionItem[] = [];

  await runWithConcurrency(servers, MAX_FLEET_CONCURRENCY, async srv => {
    if (srv.mode === 'local' && !nodeExecutor.isHostExecutionEnabled()) return;
    try {
      const sessRes = await nodeExecutor.readLiveSessions(srv);
      if (epoch !== currentObservationEpoch()) return;
      if (sessRes.sandbox) return;
      if (sessRes.dropbearCompatibility) {
        persistDropbearCapability(srv, sessRes.dropbearCompatibility);
      }
      if (sessRes.ok === false) {
        markSessionsUnavailable(srv.id, 'session_probe_failed');
        return;
      }
      const warnings = Array.isArray(sessRes.warnings) ? sessRes.warnings : [];
      const incomplete = sessRes.incomplete === true || sessRes.reliable === false || warnings.length > 0;
      if (incomplete) {
        const reason = sanitizeReasonCode(warnings[0] || 'session_probe_incomplete', 'session_probe_incomplete');
        markSessionsUnavailable(srv.id, reason);
        if (sessionWarnings.get(srv.id) !== reason) {
          addSystemLog(
            'warn',
            'sessions',
            `Session probe incomplete on '${srv.name}' (reason=${reason}). Last known sessions were kept and marked stale.`
          );
          sessionWarnings.set(srv.id, reason);
        }
        return;
      }
      sessionWarnings.delete(srv.id);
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
    } catch (err) {
      if (epoch !== currentObservationEpoch()) return;
      console.error(`[Scheduler] Session poll failed for '${srv.name}' (${srv.ip}):`, err);
      markSessionsUnavailable(srv.id, 'session_probe_failed');
    }
  });

  if (epoch !== currentObservationEpoch() || polledSessionServers.size === 0) return;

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
    if (epoch !== currentObservationEpoch()) return;
    const srv = serverMap.get(ex.serverId);
    if (!srv) return;
    await nodeExecutor.killPid(srv, ex.pid);
    addSystemLog(
      'warn',
      'scheduler',
      `Auto-kicked cluster-excess session PID ${ex.pid} for '${ex.username}' on ${ex.serverName}.`
    );
  });

  if (epoch !== currentObservationEpoch()) return;
  const delSess = db.prepare('DELETE FROM sessions WHERE server_id = ?');
  for (const srvId of polledSessionServers) {
    delSess.run(srvId);
    db.prepare(
      "UPDATE servers SET sessions_checked_at = ?, sessions_status = 'ok', sessions_reason = '' WHERE id = ?"
    ).run(nowIso, srvId);
  }

  const insSess = db.prepare(`
    INSERT OR REPLACE INTO sessions (id, user_id, username, server_id, client_ip, pid, protocol, started_at, bytes_used)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)
  `);

  for (const s of kept) {
    const matched = userByName.get(s.username);
    insSess.run(`${s.serverId}-${s.pid}`, matched?.id ?? null, s.username, s.serverId, s.clientIp, s.pid, s.protocol, s.startedAt);
  }

  if (kept.length > 0) {
    await activateFirstConnections(kept.map(s => s.username), nowMs);
  }
}

function ensureSessionCycle(
  servers: ServerRecord[],
  groups: Array<{ id: number; server_ids: string }>,
  serverMap: Map<number, ServerRecord>,
  nowMs: number,
  nowIso: string
): Promise<void> {
  if (sessionCyclePromise) return sessionCyclePromise;
  const task = runSessionCycle(servers, groups, serverMap, nowMs, nowIso).finally(() => {
    if (sessionCyclePromise === task) sessionCyclePromise = null;
  });
  sessionCyclePromise = task;
  return task;
}

async function runMetricsCycle(
  servers: ServerRecord[],
  nowMs: number,
  nowIso: string
): Promise<void> {
  const db = getDb();
  const epoch = currentObservationEpoch();
  const label = new Date(nowMs).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  await runWithConcurrency(servers, MAX_FLEET_CONCURRENCY, async srv => {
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

    if (epoch !== currentObservationEpoch()) return;
    if (!metrics.reachable) {
      const failures = Number(srv.consecutive_failures || 0) + 1;
      const nextStatus = failures >= 3 ? 'offline' : 'online';
      const cooldownUntil = failures >= 2 ? computeCooldownIso(failures, nowMs) : null;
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
}

function ensureMetricsCycle(servers: ServerRecord[], nowMs: number, nowIso: string): Promise<void> {
  if (metricsCyclePromise) return metricsCyclePromise;
  const task = runMetricsCycle(servers, nowMs, nowIso).finally(() => {
    if (metricsCyclePromise === task) metricsCyclePromise = null;
  });
  metricsCyclePromise = task;
  return task;
}

export async function runHousekeepingTick(nowMsOverride?: number): Promise<void> {
  try {
    const db = getDb();
    // A restored server can reuse the ID of an unrelated outstanding poll.
    // Old tasks have epoch checks and only release their own promise references.
    if (pollingEpoch !== currentObservationEpoch()) {
      pollingEpoch = currentObservationEpoch();
      trafficInFlight.clear();
      trafficWarnings.clear();
      sessionWarnings.clear();
      dropbearWarnings.clear();
      metricsCyclePromise = sessionCyclePromise = null;
      nextMetricsAt = 0;
      clearPredictiveState();
    }
    const nowMs = nowMsOverride ?? Date.now();
    predictiveNextBaseTickAt = nowMs + 20_000;
    const nowIso = new Date(nowMs).toISOString();

    // 1. Purge expired auth sessions & expired enrollment tokens
    db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').run(nowIso);
    db.prepare('DELETE FROM node_enrollments WHERE expires_at <= ? AND used_at IS NULL').run(nowIso);

    const groups = db.prepare('SELECT id, server_ids FROM groups').all() as Array<{ id: number; server_ids: string }>;
    const servers = db.prepare('SELECT * FROM servers').all() as unknown as ServerRecord[];
    const serverMap = new Map<number, ServerRecord>();
    for (const s of servers) serverMap.set(s.id, s);

    const serversForGroup = (groupId: number | null): ServerRecord[] => {
      if (!groupId) return [];
      const grp = groups.find(g => g.id === groupId);
      if (!grp) return [];
      const ids = safeParseNumberArray(grp.server_ids);
      return ids.map(id => serverMap.get(id)).filter((s): s is ServerRecord => Boolean(s));
    };

    const activePollServers = servers.filter(srv => {
      if (srv.mode === 'remote' && srv.cooldown_until && new Date(srv.cooldown_until).getTime() > nowMs) {
        return false; // Circuit breaker open: skip slow/unreachable node until cooldown expires
      }
      return true;
    });

    // 2. Start every node's traffic collection independently. Each sample is recorded
    // and evaluated as soon as it arrives; a slow/offline node never gates healthy nodes.
    const trafficServers = activePollServers.filter(
      srv => srv.mode !== 'local' || nodeExecutor.isHostExecutionEnabled()
    );
    const trafficTasks = trafficServers.map(srv => startTrafficPoll(srv, serversForGroup, nowMsOverride));

    // 3. Session polling/limits and first-connect activation run in their own guarded
    // cycle, separate from per-node usage recording and quota decisions.
    const sessionTask =
      activePollServers.length > 0
        ? ensureSessionCycle(activePollServers, groups, serverMap, nowMs, nowIso)
        : Promise.resolve();

    // 4. Fast account-state transitions that do not depend on any node response.
    // Atomic conditional updates prevent duplicate decisions across concurrent ticks/samples.
    launchRestrictions(
      [...transitionExpiredUsers(nowIso), ...transitionOverQuotaUsers()],
      serversForGroup
    );
    recoverIncompleteRestrictions(serversForGroup);

    // 5. Metrics are still collected at fleet cadence, in a separate guarded cycle.
    let metricsTask: Promise<void> = Promise.resolve();
    if (nowMs >= nextMetricsAt) {
      nextMetricsAt = nowMs + 60_000;
      metricsTask = ensureMetricsCycle(activePollServers, nowMs, nowIso);
    }

    // 6. Replay any queued user mutations for nodes that have recovered.
    const queueTask = processPendingSyncQueue(false).catch(err => {
      console.error('[Scheduler] Sync queue replay failed:', err);
    });

    await Promise.allSettled([...trafficTasks, sessionTask, metricsTask, queueTask]);
  } catch (err) {
    console.error('[Scheduler Tick Error]', err);
  } finally {
    if (predictiveSamplerActive) scheduleNextPredictiveStep();
  }
}

export function startScheduler(): void {
  if (timer) return;
  nextMetricsAt = 0;
  predictiveNextBaseTickAt = Date.now() + 20_000;
  startPredictiveTrafficSampler();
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
  stopPredictiveTrafficSampler();
}
