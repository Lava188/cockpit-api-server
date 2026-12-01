import type { Pool } from 'pg';

export class SubscriptionRecovery {
  private timer?: ReturnType<typeof setInterval>;
  private active?: Promise<number>;

  constructor(private readonly pool: Pick<Pool,'query'>, private readonly pollMs=5000,
    private readonly batch=25, private readonly report=(count: number)=>console.info('Execution recovery committed',count),
    private readonly operational=false) {
    if (!Number.isInteger(pollMs) || pollMs<100 || pollMs>60000 ||
        !Number.isInteger(batch) || batch<1 || batch>100) throw new RangeError('Invalid execution recovery bounds');
  }

  onApplicationBootstrap() {
    if (this.timer) return;
    const poll=()=>void this.runOnce().catch(()=>console.warn('Execution recovery unavailable'));
    this.timer=setInterval(poll,this.pollMs);
    this.timer.unref();
    poll();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    this.timer=undefined;
    await this.active?.catch(()=>{});
  }

  runOnce(): Promise<number> {
    return this.active ??= this.run().finally(()=>{this.active=undefined;});
  }

  private async run() {
    const {rows}=await this.pool.query<{id:string}>(
      this.operational ? 'SELECT public.subscription_recovery_candidates_operational($1) AS id' : 'SELECT public.subscription_recovery_candidates_fixture($1) AS id',[this.batch]);
    let committed=0;
    for (const {id} of rows) {
      try {
        const result=await this.pool.query<{applied:boolean}>(this.operational ? 'SELECT public.subscription_recover_operational($1) AS applied' : 'SELECT public.subscription_recover_fixture($1) AS applied',[id]);
        if (result.rows[0]?.applied) committed++;
      } catch {
        try {
          await this.pool.query(this.operational ? 'SELECT public.subscription_retry_operational($1)' : 'SELECT public.subscription_retry_fixture($1)',[id]);
        } catch {
          console.warn('Execution recovery retry could not be scheduled');
        }
      }
    }
    if (committed) this.report(committed);
    return committed;
  }
}
