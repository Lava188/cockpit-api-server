import type { Pool } from 'pg';

export const DEFAULT_EXPIRATION_POLL_MS = 5000;
const MAX_BATCH_SIZE = 100;
const STATEMENT_TIMEOUT_MS = 10000;

type Processor = (limit: number) => Promise<number>;
export interface ExpirationCycleStats {
  processed: number;
  orderFailures: number;
  metadataFailures: number;
  backoffDeferred: boolean;
}

/** Uses only a principal explicitly provisioned for the isolated fixture database. */
export function fixtureExpirationProcessor(pool: Pick<Pool,'connect'>,
  observe?: (stats: ExpirationCycleStats) => void): Processor {
  let nextDeferralLog=0;
  return async limit => {
    const client=await pool.connect();
    let committing=false;
    let discard=false;
    let stats: ExpirationCycleStats;
    try {
      await client.query('BEGIN');
      await client.query('SELECT set_config($1,$2,true)',['statement_timeout',String(STATEMENT_TIMEOUT_MS)]);
      const {rows}=await client.query<{processed:number}>('SELECT public.commerce_expire_fixture($1) AS processed',[limit]);
      const observation=await client.query<{stats:Omit<ExpirationCycleStats,'processed'>}>(
        "SELECT current_setting('commerce.expiration_cycle')::jsonb AS stats");
      stats={...observation.rows[0].stats,processed:rows[0].processed};
      committing=true;
      await client.query('COMMIT');
    } catch (error) {
      discard=committing;
      try { await client.query('ROLLBACK'); }
      catch { discard=true; }
      throw error;
    } finally { client.release(discard); }
    try {
      if (observe) observe(stats);
      else if (stats.processed || stats.orderFailures || stats.metadataFailures) {
        console.info('Reservation expiration cycle committed',stats);
      } else if (stats.backoffDeferred && Date.now()>=nextDeferralLog) {
        console.info('Reservation expiration deferred by retry backoff');
        nextDeferralLog=Date.now()+60000;
      }
    } catch { console.warn('Reservation expiration metrics unavailable'); }
    return stats.processed;
  };
}

/** Constructed explicitly by the isolated harness. It is not registered in the normal app. */
export class ReservationExpirationWorker {
  private timer?: ReturnType<typeof setTimeout>;
  private pending?: Promise<void>;
  private running=false;
  private readonly intervalMs: number;
  private readonly batchSize: number;

  constructor(private readonly process: Processor, options: {intervalMs?:number;batchSize?:number}={}) {
    this.intervalMs=options.intervalMs??DEFAULT_EXPIRATION_POLL_MS;
    this.batchSize=options.batchSize??25;
    if (!Number.isInteger(this.intervalMs) || this.intervalMs<100 || this.intervalMs>60000 ||
        !Number.isInteger(this.batchSize) || this.batchSize<1 || this.batchSize>MAX_BATCH_SIZE) {
      throw new RangeError('Invalid expiration worker options');
    }
  }

  start() {
    if (this.running || this.pending) return;
    this.running=true;
    this.schedule(0);
  }

  async stop() {
    this.running=false;
    clearTimeout(this.timer);
    this.timer=undefined;
    await this.pending;
  }

  private schedule(delay: number) {
    this.timer=setTimeout(()=>{
      this.timer=undefined;
      this.pending=Promise.resolve()
        .then(()=>this.process(this.batchSize))
        .then(()=>undefined,()=>{ console.warn('Reservation expiration cycle failed'); })
        .finally(()=>{
          this.pending=undefined;
          if (this.running) this.schedule(this.intervalMs);
        });
    },delay);
  }
}
