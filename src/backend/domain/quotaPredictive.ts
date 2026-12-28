/**
 * Pure predictive quota-sampling planner (Stage 5C, experimental).
 *
 * The production scheduler keeps the 20 s housekeeping cadence. When the
 * experimental predictive flag is enabled, this planner only asks for extra
 * traffic-only samples on nodes that carry a quota-limited account whose
 * projected crossing is close enough that the next base tick would be late.
 *
 * Rate assumptions (documented for the simulator and report):
 * - A positive observed per-node rate is used only after two complete samples
 *   with a positive time delta on the same boot, multiplied by
 *   `rateSafetyFactor`. A counter reset/boot change/zero observation yields
 *   `null` and falls back to the assumed rate.
 * - An unobserved node is NEVER treated as zero. Each unobserved/zero-rate
 *   assigned node is projected at `assumedRateBytesPerSecPerNode` multiplied
 *   by `rateSafetyFactor` to cover sudden starts.
 * - The remaining quota is reduced by the projected bytes since each node's
 *   last complete observation; a conservative latency margin is subtracted
 *   from the projected crossing time.
 * - Request budget is enforced per node: minimum spacing between extra polls,
 *   a rolling-window cap, single-flight handled by the caller, and at most one
 *   node request covers every account assigned to it.
 */
export interface PredictiveQuotaPolicy {
  samplePeriodMs: number;
  assumedRateBytesPerSecPerNode: number;
  rateSafetyFactor: number;
  latencyMarginMs: number;
  minExtraIntervalMs: number;
  maxExtraPollsPerNodePerWindow: number;
  budgetWindowMs: number;
}

export const DEFAULT_PREDICTIVE_QUOTA_POLICY: PredictiveQuotaPolicy = {
  samplePeriodMs: 20_000,
  assumedRateBytesPerSecPerNode: 204_800,
  rateSafetyFactor: 1.25,
  latencyMarginMs: 200,
  minExtraIntervalMs: 250,
  maxExtraPollsPerNodePerWindow: 8,
  budgetWindowMs: 20_000,
};

export interface PredictiveAccountInput {
  username: string;
  status: string;
  quotaBytes: number;
  usedBytes: number;
  assignedServerIds: number[];
}

export interface PredictiveObservationInput {
  observedAtMs: number | null;
  rateBytesPerSec: number | null;
  /** Prior complete sample counter total on the same boot, if known. */
  previousBytes?: number | null;
}

export interface PredictiveServerInput {
  id: number;
  /** False for offline/circuit-open/local-disabled nodes: never extra-polled. */
  pollable: boolean;
  lastExtraPollAtMs?: number | null;
  extraPollTimesMs?: number[];
  cooldownUntilMs?: number | null;
}

export interface PredictivePlanInput {
  nowMs: number;
  accounts: PredictiveAccountInput[];
  servers: PredictiveServerInput[];
  /** Key `${serverId}:${username}`. Missing entries mean unobserved, not zero. */
  observations: Map<string, PredictiveObservationInput>;
  /** Anchor used before the first observation of an account (pre-first-sample plan). */
  monitoredSinceByUser: Map<string, number>;
  policy?: Partial<PredictiveQuotaPolicy>;
  /** Base tick already covers any node due at or after this timestamp. */
  nextBaseTickAtMs?: number | null;
}

export interface PredictiveServerPlan {
  serverId: number;
  dueAtMs: number;
  accounts: string[];
  estimatedRateBytesPerSec: number;
}

export interface PredictivePlanResult {
  dueServerIds: number[];
  nextDueAtMs: number | null;
  serverPlans: PredictiveServerPlan[];
  effectivePolicy: PredictiveQuotaPolicy;
}

export function observationKey(serverId: number, username: string): string {
  return `${serverId}:${username}`;
}

function resolvePolicy(overrides?: Partial<PredictiveQuotaPolicy>): PredictiveQuotaPolicy {
  const merged = { ...DEFAULT_PREDICTIVE_QUOTA_POLICY, ...(overrides || {}) };
  const positive = (value: number, fallback: number) =>
    Number.isFinite(value) && value > 0 ? value : fallback;
  return {
    samplePeriodMs: positive(merged.samplePeriodMs, DEFAULT_PREDICTIVE_QUOTA_POLICY.samplePeriodMs),
    assumedRateBytesPerSecPerNode: positive(
      merged.assumedRateBytesPerSecPerNode,
      DEFAULT_PREDICTIVE_QUOTA_POLICY.assumedRateBytesPerSecPerNode
    ),
    rateSafetyFactor: positive(merged.rateSafetyFactor, DEFAULT_PREDICTIVE_QUOTA_POLICY.rateSafetyFactor),
    latencyMarginMs: Math.max(0, Number.isFinite(merged.latencyMarginMs) ? merged.latencyMarginMs : 0),
    minExtraIntervalMs: positive(merged.minExtraIntervalMs, DEFAULT_PREDICTIVE_QUOTA_POLICY.minExtraIntervalMs),
    maxExtraPollsPerNodePerWindow: positive(
      Math.floor(merged.maxExtraPollsPerNodePerWindow),
      DEFAULT_PREDICTIVE_QUOTA_POLICY.maxExtraPollsPerNodePerWindow
    ),
    budgetWindowMs: positive(merged.budgetWindowMs, DEFAULT_PREDICTIVE_QUOTA_POLICY.budgetWindowMs),
  };
}

/**
 * Projected per-node rate used for planning; unknown is assumed, never zero.
 * A positive observed rate (from two complete samples on the same boot) is
 * used with the safety factor. Unobserved, reset or zero-observed rates fall
 * back to the documented per-node assumption so a later sudden start is still
 * covered.
 */
export function effectivePredictiveRate(
  observation: PredictiveObservationInput | undefined,
  policy: PredictiveQuotaPolicy = DEFAULT_PREDICTIVE_QUOTA_POLICY
): number {
  const observed = observation?.rateBytesPerSec;
  const hasObservedRate = typeof observed === 'number' && Number.isFinite(observed) && observed > 0;
  if (!hasObservedRate) return policy.assumedRateBytesPerSecPerNode * policy.rateSafetyFactor;
  const previous = observation?.previousBytes;
  // A positive sample whose previous sample was zero (or unknown) is a sudden
  // start after idle: the average rate since the idle sample underestimates the
  // current rate, so never trust it below the assumed per-node rate.
  const base =
    previous !== null && previous !== undefined && previous > 0
      ? (observed as number)
      : Math.max(observed as number, policy.assumedRateBytesPerSecPerNode);
  return base * policy.rateSafetyFactor;
}

export function planPredictiveQuotaPolls(input: PredictivePlanInput): PredictivePlanResult {
  const policy = resolvePolicy(input.policy);
  const serverById = new Map<number, PredictiveServerInput>();
  for (const server of input.servers) serverById.set(server.id, server);

  const dueAtByServer = new Map<number, PredictiveServerPlan>();

  for (const account of input.accounts) {
    if (account.status !== 'active') continue;
    if (!Number.isFinite(account.quotaBytes) || account.quotaBytes <= 0) continue;
    if (!Number.isFinite(account.usedBytes) || account.usedBytes >= account.quotaBytes) continue;

    const assigned = account.assignedServerIds.filter(id => serverById.has(id));
    if (assigned.length === 0) continue;

    let sumRate = 0;
    let estimatedUsed = account.usedBytes;
    const monitoredSince = input.monitoredSinceByUser.get(account.username) ?? input.nowMs;

    for (const serverId of assigned) {
      const observation = input.observations.get(observationKey(serverId, account.username));
      const rate = effectivePredictiveRate(observation, policy);
      sumRate += rate;
      const observedAt = observation?.observedAtMs ?? monitoredSince;
      const elapsedMs = Math.max(0, input.nowMs - observedAt);
      estimatedUsed += (rate * elapsedMs) / 1000;
    }
    if (sumRate <= 0) continue;

    const remainingBytes = account.quotaBytes - estimatedUsed;
    const rawDelayMs = remainingBytes <= 0 ? 0 : (remainingBytes / sumRate) * 1000 - policy.latencyMarginMs;
    const rawDueAtMs = input.nowMs + Math.max(0, rawDelayMs);

    for (const serverId of assigned) {
      const server = serverById.get(serverId)!;
      if (!server.pollable) continue;
      if (server.cooldownUntilMs != null && server.cooldownUntilMs > input.nowMs) {
        // Circuit breaker open: do not add pressure; the base tick skips it too.
        continue;
      }
      const recent = (server.extraPollTimesMs || []).filter(t => t > input.nowMs - policy.budgetWindowMs);
      let earliestAllowedMs = input.nowMs;
      if (server.lastExtraPollAtMs != null) {
        earliestAllowedMs = Math.max(earliestAllowedMs, server.lastExtraPollAtMs + policy.minExtraIntervalMs);
      }
      if (recent.length >= policy.maxExtraPollsPerNodePerWindow) {
        const oldest = Math.min(...recent);
        earliestAllowedMs = Math.max(earliestAllowedMs, oldest + policy.budgetWindowMs);
      }
      let dueAtMs = Math.max(rawDueAtMs, earliestAllowedMs);
      if (input.nextBaseTickAtMs != null && dueAtMs >= input.nextBaseTickAtMs) continue;
      if (dueAtMs > input.nowMs + policy.samplePeriodMs) continue;

      const existing = dueAtByServer.get(serverId);
      if (!existing || dueAtMs < existing.dueAtMs) {
        dueAtByServer.set(serverId, {
          serverId,
          dueAtMs,
          accounts: existing ? Array.from(new Set([...existing.accounts, account.username])) : [account.username],
          estimatedRateBytesPerSec: sumRate,
        });
      } else if (dueAtMs === existing.dueAtMs) {
        existing.accounts = Array.from(new Set([...existing.accounts, account.username]));
      }
    }
  }

  const serverPlans = Array.from(dueAtByServer.values()).sort((a, b) => a.dueAtMs - b.dueAtMs || a.serverId - b.serverId);
  const dueServerIds = serverPlans.filter(p => p.dueAtMs <= input.nowMs).map(p => p.serverId);
  const futureDue = serverPlans.map(p => p.dueAtMs).filter(t => t > input.nowMs);
  const nextDueAtMs = futureDue.length > 0 ? Math.min(...futureDue) : null;
  return { dueServerIds, nextDueAtMs, serverPlans, effectivePolicy: policy };
}
