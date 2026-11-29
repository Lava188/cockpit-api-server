import { createHash } from 'node:crypto';
import type { OperationalReason } from '../gateway/execution.js';

export const EXPIRY_WARNING_HOURS = 168;
export const OBSERVATION_FRESHNESS_HOURS = 24;
const freshnessMs = OBSERVATION_FRESHNESS_HOURS * 60 * 60 * 1000;

export const expiryStates = ['UNSPECIFIED', 'EXPIRED', 'EXPIRING_SOON', 'CURRENT'] as const;
export type ExpiryState = typeof expiryStates[number];

export function classifyOutcome(reason: string, upstreamStatus: number | null) {
  if (reason === 'DEADLINE_EXCEEDED') return 'TIMEOUT';
  if (reason === 'TERMINAL_COMPLETED' && upstreamStatus !== null && upstreamStatus >= 200 && upstreamStatus < 300) return 'SUCCESS';
  if (!['UPSTREAM_FAILED', 'UPSTREAM_INCOMPLETE', 'TRANSPORT_FAILED', 'STREAM_INCOMPLETE'].includes(reason)) return null;
  if (upstreamStatus === 401) return 'UPSTREAM_AUTHENTICATION';
  if (upstreamStatus === 403) return 'UPSTREAM_AUTHORIZATION';
  if (upstreamStatus === 429) return 'UPSTREAM_RATE_LIMIT';
  if (upstreamStatus !== null && upstreamStatus >= 500 && upstreamStatus <= 599) return 'UPSTREAM_SERVICE_ERROR';
  if (reason === 'UPSTREAM_FAILED' || reason === 'UPSTREAM_INCOMPLETE') return 'OTHER_UPSTREAM_OUTCOME';
  return 'TRANSPORT_OR_PROTOCOL_UNCERTAIN';
}

export const observationReasons = ['TERMINAL_COMPLETED', 'UPSTREAM_FAILED', 'UPSTREAM_INCOMPLETE',
  'STREAM_INCOMPLETE', 'TRANSPORT_FAILED', 'DEADLINE_EXCEEDED'] as const satisfies readonly OperationalReason[];

export function isFresh(observedAt: string, asOf: string) {
  const age = Date.parse(asOf) - Date.parse(observedAt);
  return age >= 0 && age < freshnessMs;
}

interface Evidence {
  id: string;
  adminId: string;
  recordedAt: string;
  observedAt: string;
  caseId: string;
  publicModel: string | null;
}

export type Observation = Evidence & { reason: OperationalReason; upstreamHttpStatus: number | null };
export type FaultReason = 'CREDENTIAL_REVOKED' | 'SCOPE_REVOKED';
export type Fault = Evidence & { reason: FaultReason };
export type DecisionSummary = { id: string; adminId: string; decision: string; reason: string; recordedAt: string; caseId: string | null };

export interface SourceOperationsFacts {
  id: string;
  expires_at: Date | null;
  expiry_state: ExpiryState;
  expiry_basis: string | null;
  revision: string | null;
  observation: Observation | null;
  fault: Fault | null;
  latest_decision: DecisionSummary | null;
}

function indicator(sourceId: string, code: string, ...basis: string[]) {
  return { code, reviewKey: createHash('sha256').update(JSON.stringify([sourceId, code, ...basis])).digest('hex'),
    needsReview: true };
}

export function projectOperations(facts: SourceOperationsFacts, asOf: string) {
  const { id, expiry_state: expiryState, expiry_basis: expiryBasis, revision, observation, fault } = facts;
  const evidence = fault ?? observation;
  const freshness = evidence ? isFresh(evidence.observedAt, asOf) ? 'FRESH' : 'STALE' : 'NONE';
  const signal = observation ? classifyOutcome(observation.reason, observation.upstreamHttpStatus) : null;
  let state: 'UNKNOWN' | 'HEALTHY' | 'DEGRADED' | 'CONFIRMED_FAULT' = 'UNKNOWN';
  if (freshness === 'FRESH') {
    if (fault) state = 'CONFIRMED_FAULT';
    else if (signal) state = signal === 'SUCCESS' ? 'HEALTHY' : 'DEGRADED';
  }
  const indicators: ReturnType<typeof indicator>[] = [];
  if (expiryBasis && (expiryState === 'EXPIRED' || expiryState === 'EXPIRING_SOON')) {
    indicators.push(indicator(id, `SOURCE_${expiryState}`, expiryBasis));
  }
  if (fault && revision) {
    indicators.push(indicator(id, 'CONFIRMED_ACCESS_FAULT', revision, fault.id));
  } else if (state === 'DEGRADED' && revision && observation) {
    const accessConcern = signal === 'UPSTREAM_AUTHENTICATION' || signal === 'UPSTREAM_AUTHORIZATION';
    indicators.push(indicator(id, accessConcern ? 'ACCESS_REVIEW' : 'TRANSIENT_REVIEW', revision, observation.id));
  }
  return {
    expiry: { state: expiryState, expiresAt: facts.expires_at, asOf },
    health: { state, freshness, signal: fault?.reason ?? signal, observedAt: evidence?.observedAt ?? null,
      provenance: evidence ? 'OWNER_REPORTED' : null, providerVerified: false,
      scope: evidence ? { kind: 'OBSERVED_WORKLOAD', publicModel: evidence.publicModel } : null },
    operations: { indicators, needsReview: indicators.some(item => item.needsReview) },
  };
}
