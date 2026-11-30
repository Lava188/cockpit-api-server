import type { UsageSummary } from '../protocol/usage.js';
export type ExecutionStatus = 'started' | 'completed' | 'failed' | 'incomplete' | 'cancelled' | 'timeout';
export type OperationalReason = 'TERMINAL_COMPLETED' | 'UPSTREAM_FAILED' | 'UPSTREAM_INCOMPLETE' | 'STREAM_INCOMPLETE'
  | 'CLIENT_CANCELLED' | 'DEADLINE_EXCEEDED' | 'TRANSPORT_FAILED' | 'CANCELLED_BEFORE_DISPATCH' | 'DISPATCH_DENIED';
export interface ExecutionOutcome {
  requestId: string; executionId: string; status: ExecutionStatus;
  httpStatus: number | null; durationMs: number | null; reason: OperationalReason; usage: UsageSummary;
  supplierObservation?: Readonly<{reportedModel: string | null; issue: string | null; requestFlushed: boolean}>;
}
export interface ObservationAuthority {
  processId: string;
  dispatchId: string | null;
  upstreamHttpStatus: number | null;
}
export interface ExecutionMonitoring {
  record(outcome: Readonly<ExecutionOutcome>, authority?: Readonly<ObservationAuthority>): Promise<void>;
}
