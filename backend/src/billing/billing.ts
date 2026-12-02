import { Injectable, OnModuleInit, OnModuleDestroy, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database/database.module.js';
import { PackageSelectionService } from '../catalog/selection.js';
import { UpstreamPolicy } from '../sources/upstream-policy.js';
import type { Identity } from '../api-keys/api-keys.module.js';
import type { SelectedSource } from '../sources/sources.module.js';
import type { RequestStatus } from '../usage/usage.module.js';
import { billableRequest, validatedUsage } from './contract.js';

export interface Admission {
  request_id:string; execution_id:string; execution_deadline:Date; source_id:string;
  assignment_id:string; public_model_id:string; upstream_model_id:string;
}
@Injectable()
export class BillingService implements OnModuleInit,OnModuleDestroy {
  private timer?:ReturnType<typeof setInterval>;
  private running?:Promise<unknown>;
  private readonly selection:PackageSelectionService;
  constructor(private readonly db:DatabaseService, private readonly policy:UpstreamPolicy, private readonly config:ConfigService) {
    this.selection=new PackageSelectionService(db,policy);
  }
  onModuleInit() {
    this.timer=setInterval(()=>{
      if(this.running) return;
      this.running=this.recover().catch(()=>console.error('Billing recovery failed')).finally(()=>{this.running=undefined;});
    },this.config.getOrThrow<number>('BILLING_RECOVERY_INTERVAL_MS'));
    this.timer.unref();
  }
  async onModuleDestroy() {clearInterval(this.timer);await this.running;}
  async recover() {const result=await this.db.pool.query('SELECT public.billing_recover($1) AS recovered',[this.config.getOrThrow<number>('BILLING_RECOVERY_BATCH')]);if(result.rows[0].recovered) console.log(JSON.stringify({event:'billing.recovery',recovered:result.rows[0].recovered}));return result;}
  async admit(identity:Identity,raw:Record<string,unknown>) {
    const effective=billableRequest(raw,this.config);
    const id=randomUUID(),execution=randomUUID();
    const selected=await this.selection.select({customerId:identity.clientId,apiKeyId:identity.apiKeyId,publicModelId:String(raw.model),cost:{tokens:effective,safetyMarginBps:effective.margin}});
    if(!selected.ok) {console.log(JSON.stringify({event:'billing.admission_denied',requestId:id,reason:selected.reason}));throw new ServiceUnavailableException('No eligible billing package');}
    const args=[id,identity.clientId,identity.apiKeyId,selected.entitlementId,selected.productModelId,selected.tariffId,selected.sourceId,selected.assignmentId,effective.inputTokens.toString(),effective.outputTokens.toString(),effective.margin,execution,this.config.getOrThrow<number>('REQUEST_TIMEOUT_MS'),this.policy.approvedBaseUrls()];
    let admission:Admission;
    try {
      admission=(await this.db.pool.query<Admission>('SELECT * FROM public.billing_admit($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)',args)).rows[0];
    } catch {
      // Resolve a possibly committed admission by its original server-generated identity.
      const persisted=await this.db.pool.query<Admission>('SELECT request_id,execution_id,execution_deadline,source_id,assignment_id,public_model_id,upstream_model_id FROM public.request_billing WHERE request_id=$1 AND execution_id=$2',[id,execution]);
      if(!persisted.rowCount) throw new ServiceUnavailableException('Billing admission unavailable');
      admission=persisted.rows[0];
    }
    console.log(JSON.stringify({event:'billing.admitted',requestId:id}));
    const source=(await this.db.pool.query<SelectedSource>('SELECT s.*,$2::uuid AS assignment_id FROM public.sources s WHERE id=$1',[admission.source_id,admission.assignment_id])).rows[0];
    return {admission,source,body:{...effective.body,model:admission.upstream_model_id}};
  }
  async catalog(identity:Identity) {
    // Snapshot only. No provider request or financial mutation.
    const {rows}=await this.db.pool.query(`SELECT DISTINCT m.public_model_id FROM public.api_keys k
      JOIN public.clients c ON c.id=k.client_id AND c.active
      JOIN public.entitlements e ON e.client_id=k.client_id AND (k.auto_switch OR e.id=k.preferred_entitlement_id)
      JOIN public.plan_version_models r ON r.plan_version_id=e.plan_version_id
      JOIN public.product_models m ON m.id=r.product_model_id AND m.status='ACTIVE'
      JOIN public.products p ON p.id=m.product_id AND p.status='ACTIVE'
      WHERE k.id=$1 AND k.client_id=$2 AND k.active AND k.revoked_at IS NULL
        AND (k.expires_at IS NULL OR k.expires_at>statement_timestamp())
        AND e.status='ACTIVE' AND e.starts_at<=statement_timestamp() AND e.expires_at>statement_timestamp()
        AND e.balance_units-e.reserved_units>=1
        AND EXISTS(SELECT 1 FROM public.catalog_eligible_sources(k.client_id,statement_timestamp(),$3) s WHERE s.product_model_id=m.id)
      ORDER BY m.public_model_id`,[identity.apiKeyId,identity.clientId,this.policy.approvedBaseUrls()]);
    return {object:'list',data:rows.map(r=>({id:r.public_model_id,object:'model',created:0,owned_by:'tns'}))};
  }
  async claim(b:Admission) {
    // A lost claim response is ambiguous: callers must never retry dispatch.
    const {rows}=await this.db.pool.query<{deadline:Date}>('SELECT public.billing_claim($1,$2) AS deadline',[b.request_id,b.execution_id]);
    const remaining=rows[0].deadline.getTime()-Date.now();
    if(remaining<=0) throw new Error('Execution expired');
    console.log(JSON.stringify({event:'billing.dispatch_intent',requestId:b.request_id}));
    return remaining;
  }
  async observe(b:Admission,usage:unknown,source:'JSON'|'SSE') {
    return this.observeMany(b,[usage],source);
  }
  async observeMany(b:Admission,observations:unknown[],source:'JSON'|'SSE') {
    const unique=new Map<string,{inputTokens:string;outputTokens:string}>();
    let incomplete=false;
    for(const observation of observations) {
      const validated=validatedUsage(observation);
      if(!validated) {incomplete=true;continue;}
      const key=validated.inputTokens+':'+validated.outputTokens;
      // Nine distinct candidates suffice to retain eight records and durable overflow/conflict flags.
      if(unique.size<9) unique.set(key,validated);
    }
    const values=[...unique.values()];
    try {
      const result=await this.db.pool.query<{recorded:boolean}>('SELECT public.billing_observe_batch($1,$2,$3,$4,$5,$6,$7) AS recorded',
        [b.request_id,b.execution_id,source,values.map(v=>v.inputTokens),values.map(v=>v.outputTokens),b.request_id,incomplete]);
      return result.rows[0].recorded;
    } catch { console.error('Billing evidence persistence failed; reservation retained');return false; }
  }
  async completeEvidence(b:Admission) {
    // Called only after normal SSE EOF and successful persistence of every observed candidate.
    try {
      const result=await this.db.pool.query<{ready:boolean}>('SELECT public.billing_complete_evidence($1,$2) AS ready',[b.request_id,b.execution_id]);
      return result.rows[0].ready;
    } catch {console.error('Billing evidence completion failed; reservation retained');return false;}
  }
  async finish(b:Admission,status:RequestStatus,http:number,duration:number,reason='USAGE_UNAVAILABLE') {
    try {const result=(await this.db.pool.query<{status:string}>('SELECT public.billing_finish($1,$2,$3,$4,$5) AS status',[b.request_id,status,http,duration,reason])).rows[0].status;console.log(JSON.stringify({event:'billing.finalized',requestId:b.request_id,billingStatus:result}));return result;}
    catch {console.error('Billing finalization failed; reservation retained for recovery');return 'PENDING';}
  }
}
