import { createHash, randomUUID } from 'node:crypto';
import type { Response } from 'express';
import type { Pool, QueryResultRow } from 'pg';
import type { Identity } from '../api-keys/api-keys.module.js';
import type { ProviderService } from '../provider/provider.module.js';
import type { SelectedSource } from '../sources/sources.module.js';
import type { UpstreamPolicy } from '../sources/upstream-policy.js';
import type { ExecutionMonitoring } from './execution.js';
import { GatewayTransport, type ClaimedDispatch, type DispatchAuthority, type ExecutionReference } from './transport.js';

type RequestHandle = Readonly<ExecutionReference>;
interface AdmittedBody {
  serialized: string;
  digest: string;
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
class DispatchDenied extends Error {}

/** Only the isolated harness constructs this component with explicitly granted fixture authority. */
export class FixtureExecution {
  private readonly processId=randomUUID();
  private readonly operations=new WeakMap<RequestHandle,AdmittedBody>();

  constructor(private readonly pool: Pick<Pool,'connect'>, private readonly provider: ProviderService,
    private readonly policy: UpstreamPolicy, private readonly monitoring: ExecutionMonitoring,
    private readonly timeoutMs: number, private readonly bodyLimit: number) {
    if (!Number.isInteger(timeoutMs) || timeoutMs<10 || timeoutMs>3600000 ||
        !Number.isInteger(bodyLimit) || bodyLimit<1024 || bodyLimit>10485760) {
      throw new RangeError('Invalid fixture execution bounds');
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
      digest,body.stream===true,this.timeoutMs,this.policy.approvedBaseUrls()];
    const sql='SELECT public.subscription_admit_fixture($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS admission';
    let result: {admission:ExecutionReference|null}[];
    try {
      result=await this.committed(sql,[...parameters,false]);
    } catch (error) {
      if (!(error instanceof TransactionUnconfirmed)) throw error;
      // Read the same durable identity. This path cannot create a fresh admission.
      result=await this.committed(sql,[...parameters,true]);
    }
    const admission=result[0]?.admission;
    if (!admission || admission.requestId!==ref.requestId || admission.executionId!==ref.executionId) return null;
    this.operations.set(ref,{serialized,digest});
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
      return await transport.forward(ref,JSON.parse(operation.serialized),response,signal);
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
    const [envelope]=await this.committed<DispatchRow>(
      'SELECT * FROM public.subscription_dispatch_fixture($1,$2,$3,$4,$5)',
      [ref.requestId,ref.executionId,this.processId,digest,this.policy.approvedBaseUrls()]);
    if (!envelope?.dispatch_id) throw new DispatchDenied('Dispatch unavailable');
    const deadline=envelope.deadline.getTime();
    if (!Number.isFinite(deadline) || Date.now()>=deadline || !/^http:\/\/127[.]0[.]0[.]1:\d{1,5}\/[A-Za-z0-9/_-]+$/.test(envelope.base_url)) {
      throw new Error('Dispatch unavailable');
    }
    // Only this positive COMMIT can pass the encrypted envelope to ProviderService.
    return {...ref,deadline,observation:{processId:this.processId,dispatchId:envelope.dispatch_id},
      source:{id:envelope.id,assignment_id:envelope.assignment_id,base_url:envelope.base_url,
      supported_models:envelope.supported_models,credential:envelope.credential,nonce:envelope.nonce,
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
