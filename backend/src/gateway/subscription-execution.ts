import { createHash, randomUUID } from 'node:crypto';
import type { Response } from 'express';
import type { Pool, QueryResultRow } from 'pg';
import type { Identity } from '../api-keys/api-keys.module.js';
import type { ProviderService } from '../provider/provider.module.js';
import type { SelectedSource } from '../sources/sources.module.js';
import type { UpstreamPolicy } from '../sources/upstream-policy.js';
import type { OperationalTransportLimits } from './transport.js';
import { GatewayAccessError } from '../security/error.filter.js';
import type { ExecutionMonitoring } from './execution.js';
import { GatewayTransport, type ClaimedDispatch, type DispatchAuthority, type ExecutionReference } from './transport.js';

export function subscriptionModelList(rows: {id:string|null}[]) {
  return {
    object:'list',
    data:rows.map(({id})=>{
      if (id===null) throw new GatewayAccessError('source_model_list_unavailable');
      return {id,object:'model',created:0,owned_by:'shop-tns'};
    }),
  };
}

type RequestHandle = Readonly<ExecutionReference>;
interface AdmittedBody {
  serialized: string;
  digest: string;
  outputCap?: number;
}
interface DispatchRow extends QueryResultRow, SelectedSource {
  dispatch_id: string;
  deadline: Date;
  public_model: string;
  upstream_model: string;
}

class TransactionUnconfirmed extends Error {
  constructor() { super('Database transaction outcome unconfirmed'); }
}
export class DispatchDenied extends Error {}

export class SubscriptionExecution {
  private readonly processId=randomUUID();
  private readonly operations=new WeakMap<RequestHandle,AdmittedBody>();

  constructor(private readonly pool: Pick<Pool,'connect'>, private readonly provider: ProviderService,
    private readonly policy: UpstreamPolicy, private readonly monitoring: ExecutionMonitoring,
    private readonly timeoutMs: number, private readonly bodyLimit: number,
    private readonly operational?: Readonly<{internal: boolean; endpoints: () => string[]; transport: OperationalTransportLimits}>) {
    if (!Number.isInteger(timeoutMs) || timeoutMs<10 || timeoutMs>3600000 ||
        !Number.isInteger(bodyLimit) || bodyLimit<1024 || bodyLimit>10485760) {
      throw new RangeError('Invalid execution bounds');
    }
  }

  async admit(identity: Identity, input: Record<string,unknown>): Promise<RequestHandle|null> {
    const serialized=JSON.stringify(input);
    if (Buffer.byteLength(serialized)>this.bodyLimit) throw new RangeError('Execution request too large');
    const body: Record<string,unknown>=JSON.parse(serialized);
    const model=body.model;
    if (typeof model!=='string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(model) ||
        (body.stream!==undefined && typeof body.stream!=='boolean')) {
      throw new TypeError('Invalid execution request');
    }
    const digest=createHash('sha256').update(serialized).digest('hex');
    const ref=Object.freeze({requestId:randomUUID(),executionId:randomUUID()});
    const parameters=[ref.requestId,ref.executionId,this.processId,identity.clientId,identity.apiKeyId,model,
      digest,body.stream===true,this.timeoutMs,this.operational?.endpoints() ?? this.policy.approvedBaseUrls()];
    const sql=this.operational
      ? 'SELECT public.subscription_admit_bounded($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) AS admission'
      : 'SELECT public.subscription_admit_fixture($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS admission';
    // Reserve the serialization overhead of an injected scoped output cap.
    const bytesWithCap=Buffer.byteLength(serialized)+(body.max_output_tokens===undefined ? ',"max_output_tokens":8192'.length : 0);
    const argumentsFor=(replay: boolean)=>this.operational
      ? [...parameters,replay,this.operational.internal,bytesWithCap,body.max_output_tokens ?? null]
      : [...parameters,replay];
    let result: {admission:(ExecutionReference & {outputCap?:number;denied?: ConstructorParameters<typeof GatewayAccessError>[0]})|null}[];
    try {
      result=await this.committed(sql,argumentsFor(false));
    } catch (error) {
      if (!(error instanceof TransactionUnconfirmed)) throw error;
      // Read the same durable identity. This path cannot create a fresh admission.
      result=await this.committed(sql,argumentsFor(true));
    }
    const admission=result[0]?.admission;
    if (this.operational && admission?.denied) throw new GatewayAccessError(admission.denied);
    if (!admission || admission.requestId!==ref.requestId || admission.executionId!==ref.executionId) return null;
    this.operations.set(ref,{serialized,digest,outputCap:admission.outputCap});
    return ref;
  }

  async forward(ref: RequestHandle, response: Response, signal?: AbortSignal) {
    const operation=this.operations.get(ref);
    if (!operation) throw new Error('Execution ownership unavailable');
    this.operations.delete(ref);
    response.setHeader('X-Request-Id',ref.requestId);
    try {
      signal?.throwIfAborted();
      const authority: DispatchAuthority={claim:reference=>this.claim(reference,operation.digest)};
      const transport=new GatewayTransport(this.provider,authority,this.monitoring);
      const body: Record<string,unknown>=JSON.parse(operation.serialized);
      if (operation.outputCap!==undefined && body.max_output_tokens===undefined) body.max_output_tokens=operation.outputCap;
      return await transport.forward(ref,body,response,signal);
    } catch (error) {
      // A lost COMMIT acknowledgement leaves the decision to PostgreSQL recovery.
      if (error instanceof DispatchDenied || (signal?.aborted && !(error instanceof TransactionUnconfirmed))) {
        const cancelled=signal?.aborted;
        await this.monitoring.record({...ref,status:cancelled?'cancelled':'failed',
          reason:cancelled?'CANCELLED_BEFORE_DISPATCH':'DISPATCH_DENIED',httpStatus:null,durationMs:null,
          usage:{state:'incomplete',inputTokens:null,outputTokens:null,totalTokens:null}},
        {processId:this.processId,dispatchId:null,upstreamHttpStatus:null}).catch(()=>{});
      }
      throw error;
    }
  }

  private async claim(ref: Readonly<ExecutionReference>,digest: string): Promise<ClaimedDispatch> {
    const parameters=[ref.requestId,ref.executionId,this.processId,digest,this.operational?.endpoints() ?? this.policy.approvedBaseUrls()];
    const [envelope]=await this.committed<DispatchRow>(this.operational
      ? 'SELECT * FROM public.subscription_dispatch_operational($1,$2,$3,$4,$5,$6)'
      : 'SELECT * FROM public.subscription_dispatch_fixture($1,$2,$3,$4,$5)',
      this.operational ? [...parameters,this.operational.internal] : parameters);
    if (!envelope?.dispatch_id) throw new DispatchDenied('Dispatch unavailable');
    const deadline=envelope.deadline.getTime();
    if (!Number.isFinite(deadline) || Date.now()>=deadline || (!this.operational && !/^http:\/\/127[.]0[.]0[.]1:\d{1,5}\/[A-Za-z0-9/_-]+$/.test(envelope.base_url))) {
      throw new Error('Dispatch unavailable');
    }
    // Only this positive COMMIT can pass the encrypted envelope to ProviderService.
    return {...ref,deadline,operational:this.operational?.transport,observation:{processId:this.processId,dispatchId:envelope.dispatch_id},
      source:{id:envelope.id,base_url:envelope.base_url,
        credential:envelope.credential,nonce:envelope.nonce,
      auth_tag:envelope.auth_tag,key_version:envelope.key_version},publicModel:envelope.public_model,upstreamModel:envelope.upstream_model};
  }

  private async committed<Row extends QueryResultRow>(sql: string,parameters: unknown[]): Promise<Row[]> {
    const client=await this.pool.connect().catch(()=>{throw new Error('Execution database unavailable');});
    let committing=false;
    let discard=false;
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout='10s'");
      const {rows}=await client.query<Row>(sql,parameters);
      committing=true;
      await client.query('COMMIT');
      return rows;
    } catch {
      discard=committing;
      try {await client.query('ROLLBACK');} catch {discard=true;}
      if (committing) throw new TransactionUnconfirmed();
      throw new Error('Execution database operation failed');
    } finally {
      client.release(discard);
    }
  }
}
