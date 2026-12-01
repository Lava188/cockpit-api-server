import type { Pool } from 'pg';
import type { ExecutionMonitoring, ExecutionOutcome, ObservationAuthority } from '../gateway/execution.js';

/** Each query is its own transaction. Replay uses the same immutable execution identity. */
export class SubscriptionMonitoring implements ExecutionMonitoring {
  constructor(private readonly pool: Pick<Pool,'query'>, private readonly operational=false) {}

  async record(outcome: Readonly<ExecutionOutcome>, authority?: Readonly<ObservationAuthority>) {
    if (!authority) throw new Error('Missing observation authority');
    const identity=[outcome.requestId,outcome.executionId,authority.processId];
    const usage=outcome.usage;
    const values=[...identity,authority.dispatchId,outcome.status,outcome.reason,authority.upstreamHttpStatus,
      outcome.durationMs,usage.state,usage.inputTokens,usage.outputTokens,usage.totalTokens];
    if (this.operational) {
      const observation=outcome.supplierObservation;
      await this.confirm('SELECT public.subscription_record_operational($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) AS saved',
        [...values,usage.cachedInputTokens ?? null,usage.reasoningOutputTokens ?? null,
          observation?.reportedModel ?? null,observation?.requestFlushed ?? null,observation?.issue ?? null]);
      await this.confirm('SELECT public.subscription_finalize_operational($1,$2,$3) AS saved',identity);
    } else {
      await this.confirm('SELECT public.subscription_record_fixture($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS saved',values);
      await this.confirm('SELECT public.subscription_finalize_fixture($1,$2,$3) AS saved',identity);
    }
  }

  private async confirm(sql: string, parameters: unknown[]) {
    // A second idempotent call resolves uncertain acknowledgement without rerunning transport.
    const run=()=>this.pool.query<{saved:boolean}>(sql,parameters);
    const result=await run().catch((error: unknown)=>{
      if (typeof error==='object' && error && 'code' in error && error.code==='23505') throw error;
      return run();
    });
    if (!result.rows[0]?.saved) throw new Error('Execution persistence not confirmed');
  }
}
