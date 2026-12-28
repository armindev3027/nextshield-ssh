export type NodeLockCommandStatus = 'applied' | 'failed' | 'unknown';
export type NodeSessionStopStatus = 'confirmed' | 'not_stopped' | 'unconfirmed' | 'unknown';
export type NodeReachability = 'reachable' | 'unreachable' | 'unknown';

/**
 * Per-node restriction outcome. Command success, stop confirmation and node
 * reachability are deliberately three separate fields: a successful
 * `usermod -L` / `pkill` command is NOT proof that client traffic stopped.
 */
export interface NodeRestrictionOutcome {
  serverId: number;
  serverName: string;
  reachability: NodeReachability;
  command: NodeLockCommandStatus;
  sessionsStopped: NodeSessionStopStatus;
  reasonCode: string;
  queued: boolean;
  lockResponseAt?: number;
  verifiedAt?: number;
}

export type RestrictionEnforcementStatus =
  | 'confirmed'
  | 'command_succeeded_stop_unconfirmed'
  | 'partial'
  | 'queued'
  | 'failed'
  | 'unknown'
  | 'not_assigned';

export interface RestrictionEnforcementSummary {
  status: RestrictionEnforcementStatus;
  confirmed: boolean;
  commandAppliedCount: number;
  stopConfirmedCount: number;
  queuedCount: number;
  failedCount: number;
  unknownNodeCount: number;
  totalNodes: number;
  reasonCode: string;
  outcomes: NodeRestrictionOutcome[];
}

export interface SessionProbeLike {
  ok?: boolean;
  sandbox?: boolean;
  sessions?: Array<{ username?: unknown; pid?: unknown }>;
  incomplete?: boolean;
  reliable?: boolean;
  warnings?: string[];
}

export interface SessionStopDecision {
  sessionsStopped: NodeSessionStopStatus;
  reasonCode: string;
}

/**
 * Derive stop confirmation strictly from a validated, reliable live probe.
 * Missing/invalid/incomplete probe data or a Dropbear mapping warning never
 * becomes "confirmed"; a DB row being absent is never used here at all.
 */
export function evaluateSessionStopFromProbe(
  probe: SessionProbeLike | null | undefined,
  username: string
): SessionStopDecision {
  if (!probe || probe.sandbox === true) {
    return { sessionsStopped: 'unknown', reasonCode: 'session_probe_unavailable' };
  }
  if (probe.ok !== true) {
    return { sessionsStopped: 'unknown', reasonCode: 'session_probe_failed' };
  }
  if (!Array.isArray(probe.sessions)) {
    return { sessionsStopped: 'unknown', reasonCode: 'invalid_session_probe_data' };
  }
  const warnings = Array.isArray(probe.warnings) ? probe.warnings.filter(w => typeof w === 'string') : [];
  const mappingUnreliable = warnings.some(w =>
    w === 'dropbear_worker_runs_as_root' ||
    w === 'dropbear_uid_mismatch' ||
    w === 'dropbear_auth_log_unavailable' ||
    w === 'dropbear_session_mapping_unmapped'
  );
  const invalidData = warnings.some(w =>
    w === 'invalid_probe_output' || w === 'dropbear_fallback_failed' || w === 'session_mapping_incomplete'
  );
  for (const session of probe.sessions) {
    if (
      !session ||
      typeof session.username !== 'string' ||
      !session.username ||
      !Number.isInteger(Number(session.pid)) ||
      Number(session.pid) <= 1
    ) {
      return { sessionsStopped: 'unknown', reasonCode: 'invalid_session_probe_data' };
    }
  }
  const stillActive = probe.sessions.some(s => s.username === username);
  if (probe.incomplete === true || probe.reliable === false) {
    if (mappingUnreliable) return { sessionsStopped: 'unknown', reasonCode: 'session_mapping_unreliable' };
    if (invalidData) return { sessionsStopped: 'unknown', reasonCode: 'session_probe_incomplete' };
    return { sessionsStopped: 'unknown', reasonCode: 'session_probe_incomplete' };
  }
  if (mappingUnreliable) {
    return { sessionsStopped: 'unknown', reasonCode: 'session_mapping_unreliable' };
  }
  if (invalidData) {
    return { sessionsStopped: 'unknown', reasonCode: 'session_probe_incomplete' };
  }
  if (stillActive) {
    return { sessionsStopped: 'not_stopped', reasonCode: 'sessions_still_active' };
  }
  return { sessionsStopped: 'confirmed', reasonCode: 'sessions_confirmed_stopped' };
}

/**
 * Aggregate per-node outcomes. Only all-nodes-command-applied AND
 * all-nodes-stop-confirmed yields `confirmed`.
 */
export function summarizeRestrictionEnforcement(
  outcomes: NodeRestrictionOutcome[],
  assignedNodeCount: number = outcomes.length
): RestrictionEnforcementSummary {
  const list = outcomes || [];
  const totalNodes = Math.max(assignedNodeCount || 0, list.length);
  const commandAppliedCount = list.filter(o => o.command === 'applied').length;
  const stopConfirmedCount = list.filter(
    o => o.command === 'applied' && o.sessionsStopped === 'confirmed'
  ).length;
  const queuedCount = list.filter(o => o.queued).length;
  const failedCount = list.filter(o => o.command === 'failed').length;
  const unknownNodeCount = list.filter(
    o => o.reachability === 'unknown' || o.reachability === 'unreachable' || o.command === 'unknown' || o.sessionsStopped === 'unknown'
  ).length;

  if (totalNodes === 0 || list.length === 0) {
    return {
      status: 'not_assigned',
      confirmed: false,
      commandAppliedCount,
      stopConfirmedCount,
      queuedCount,
      failedCount,
      unknownNodeCount,
      totalNodes,
      reasonCode: 'no_assigned_nodes',
      outcomes: list,
    };
  }

  let status: RestrictionEnforcementStatus;
  let reasonCode: string;

  if (
    list.length === totalNodes &&
    commandAppliedCount === totalNodes &&
    stopConfirmedCount === totalNodes &&
    queuedCount === 0
  ) {
    status = 'confirmed';
    reasonCode = 'sessions_confirmed_stopped';
  } else if (commandAppliedCount === totalNodes) {
    status = 'command_succeeded_stop_unconfirmed';
    reasonCode =
      list.find(o => o.sessionsStopped !== 'confirmed')?.reasonCode || 'session_probe_unconfirmed';
  } else if (commandAppliedCount > 0) {
    status = 'partial';
    reasonCode =
      list.find(o => o.command !== 'applied')?.reasonCode || 'partial_node_enforcement';
  } else if (failedCount === totalNodes) {
    status = 'failed';
    reasonCode = list.find(o => o.command === 'failed')?.reasonCode || 'lock_command_failed';
  } else if (queuedCount === totalNodes) {
    status = 'queued';
    reasonCode = list.find(o => o.queued)?.reasonCode || 'node_status_unknown_queued';
  } else {
    status = 'unknown';
    reasonCode = list.find(o => o.reasonCode)?.reasonCode || 'enforcement_status_unknown';
  }

  return {
    status,
    confirmed: status === 'confirmed',
    commandAppliedCount,
    stopConfirmedCount,
    queuedCount,
    failedCount,
    unknownNodeCount,
    totalNodes,
    reasonCode,
    outcomes: list,
  };
}

export interface QuotaTimelineInput {
  rateBytesPerSec: number;
  quotaBytes: number;
  volumeBytes: number;
  samplePeriodMs: number;
  /** Stream start position relative to the sampling schedule (0 .. period). */
  startPhaseMs: number;
  sampleLatencyMs?: number;
  decisionLatencyMs?: number;
  lockResponseLatencyMs?: number;
  /** Delay between lock command response and the last client byte (propagation/verification). */
  lastByteAfterLockMs?: number;
  /** Optional independent stop-confirmation delay after lock response. */
  stopConfirmLatencyMs?: number;
  /** Set false to model an unconfirmed lock where the client keeps receiving full volume. */
  enforcementEffective?: boolean;
}

export interface QuotaTimelineResult {
  thresholdCrossedAtMs: number;
  sampleReceivedAtMs: number;
  decisionAtMs: number;
  lockResponseAtMs: number;
  stopConfirmedAtMs: number;
  lastByteAtMs: number;
  configuredRateBytesPerSec: number;
  measuredRateBytesPerSec: number;
  deliveredBytes: number;
  overshootBytes: number;
  overshootPercent: number;
  dataAfterLockResponseMs: number;
  bytesAfterLockResponse: number;
  dataAfterStopConfirmedMs: number;
}

/**
 * Pure timeline model used by the quota benchmark/report. It keeps every
 * required timestamp separate (threshold crossing, sample receipt, decision,
 * lock response, stop confirmation, last byte) and uses the production
 * sampling period supplied by the caller (never silently shortened).
 */
export function simulateQuotaTimeline(input: QuotaTimelineInput): QuotaTimelineResult {
  const rate = Math.max(1, Number(input.rateBytesPerSec) || 1);
  const quota = Math.max(0, Number(input.quotaBytes) || 0);
  const volume = Math.max(0, Number(input.volumeBytes) || 0);
  const period = Math.max(1, Number(input.samplePeriodMs) || 20_000);
  const phase = ((Number(input.startPhaseMs) || 0) % period + period) % period;
  const sampleLatency = Math.max(0, Number(input.sampleLatencyMs) || 0);
  const decisionLatency = Math.max(0, Number(input.decisionLatencyMs) || 0);
  const lockLatency = Math.max(0, Number(input.lockResponseLatencyMs) || 0);
  const stopConfirmLatency = Math.max(0, Number(input.stopConfirmLatencyMs) || 0);
  const lastByteAfterLock = Math.max(0, Number(input.lastByteAfterLockMs) || 0);

  const thresholdCrossedAtMs = quota > 0 ? (quota / rate) * 1000 : 0;
  // First scheduled sample observation at/after threshold crossing. The stream
  // starts at phase offset from the schedule: next sample is period - phase.
  const firstSampleAfterStartMs = period - phase;
  let sampleAt = firstSampleAfterStartMs;
  while (sampleAt + sampleLatency < thresholdCrossedAtMs) sampleAt += period;
  const sampleReceivedAtMs = sampleAt + sampleLatency;
  const decisionAtMs = sampleReceivedAtMs + decisionLatency;
  const lockResponseAtMs = decisionAtMs + lockLatency;
  const stopConfirmedAtMs = lockResponseAtMs + stopConfirmLatency;
  // If no propagation delay is supplied, an effective lock stops data at the
  // lock response (best case). A positive value models packets already in flight.
  const fullVolumeDurationMs = (volume / rate) * 1000;
  const lastByteAtMs =
    input.enforcementEffective === false
      ? fullVolumeDurationMs
      : Math.min(fullVolumeDurationMs, lockResponseAtMs + lastByteAfterLock);
  const deliveredBytes = Math.min(volume, Math.max(0, (lastByteAtMs / 1000) * rate));
  const overshootBytes = Math.max(0, deliveredBytes - quota);
  const bytesAfterLockResponse = Math.max(0, Math.max(0, (lastByteAtMs - lockResponseAtMs) / 1000) * rate);
  const dataAfterStopConfirmedMs = Math.max(0, lastByteAtMs - stopConfirmedAtMs);

  return {
    thresholdCrossedAtMs,
    sampleReceivedAtMs,
    decisionAtMs,
    lockResponseAtMs,
    stopConfirmedAtMs,
    lastByteAtMs,
    configuredRateBytesPerSec: rate,
    measuredRateBytesPerSec: lastByteAtMs > 0 ? (deliveredBytes / lastByteAtMs) * 1000 : 0,
    deliveredBytes,
    overshootBytes,
    overshootPercent: quota > 0 ? (overshootBytes / quota) * 100 : 0,
    dataAfterLockResponseMs: Math.max(0, lastByteAtMs - lockResponseAtMs),
    bytesAfterLockResponse,
    dataAfterStopConfirmedMs,
  };
}
