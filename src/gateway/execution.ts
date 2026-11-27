import type { UsageSummary } from '../protocol/usage.js';
export type ExecutionStatus = 'started' | 'completed' | 'failed' | 'incomplete' | 'cancelled' | 'timeout';
export type OperationalReason = 'TERMINAL_COMPLETED' | 'UPSTREAM_FAILED' | 'UPSTREAM_INCOMPLETE' | 'STREAM_INCOMPLETE'
  | 'CLIENT_CANCELLED' | 'DEADLINE_EXCEEDED' | 'TRANSPORT_FAILED';
export interface ExecutionOutcome {
  requestId: string; executionId: string; status: ExecutionStatus;
  httpStatus: number; durationMs: number; reason: OperationalReason; usage: UsageSummary;
}
/** No active persistence implementation until dedicated allocation can be enforced. */
export interface ExecutionMonitoring { record(outcome: Readonly<ExecutionOutcome>): Promise<void>; }
