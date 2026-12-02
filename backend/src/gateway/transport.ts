import type { Response as Downstream } from 'express';
import { UpstreamConnectionTimeout } from '../sources/upstream-policy.js';
import type { ProviderService, TransportSource } from '../provider/provider.module.js';
import { readJson, sanitizeJson } from '../provider/sanitize.js';
import { authoritativeJson, outputBoundIssue, publicModelMetadata, safeReportedModel, safeResponsesError } from '../protocol/responses.js';
import { UsageObservation } from '../protocol/usage.js';
import { SseObserver } from './sse.js';
import type { ExecutionMonitoring, ExecutionOutcome, ExecutionStatus, OperationalReason } from './execution.js';

export interface ExecutionReference { requestId:string; executionId:string; }
export interface OperationalTransportLimits {
  responseBytes: number;
  connectTimeoutMs: number;
  sseIdleTimeoutMs: number;
}
export interface ClaimedDispatch extends ExecutionReference {
  observation?: {processId: string; dispatchId: string};
  deadline: number; source: TransportSource; publicModel: string; upstreamModel: string;
  operational?: Readonly<OperationalTransportLimits>;
  acceptance?: Readonly<{outputCap: number; responseBytes: number; persistBeforeTerminal?: boolean}>;
}
/** Consumes exactly one committed dispatch intent and releases the selected credential. */
export interface DispatchAuthority { claim(reference: Readonly<ExecutionReference>): Promise<ClaimedDispatch>; }

export async function writeFrame(res: Downstream, frame: string, signal: AbortSignal) {
  signal.throwIfAborted();
  if (res.write(frame)) return;
  await new Promise<void>((resolve,reject)=>{
    const cleanup=()=>{ res.off('drain',drained);res.off('close',closed);signal.removeEventListener('abort',aborted); };
    const drained=()=>{cleanup();resolve();};
    const aborted=()=>{cleanup();reject(new Error('Cancelled'));};
    const closed=()=>{cleanup();reject(new Error('Disconnected'));};
    res.once('drain',drained);res.once('close',closed);signal.addEventListener('abort',aborted,{once:true});
    if (signal.aborted || res.destroyed) aborted();
  });
}
export class GatewayTransport {
  constructor(private readonly provider: Pick<ProviderService, 'credential' | 'request'>, private readonly authority: DispatchAuthority,
    private readonly monitoring: ExecutionMonitoring) {}
  async forward(reference: ExecutionReference, body: Record<string,unknown>, res: Downstream, signal?: AbortSignal) {
    // Authority errors propagate before any credential read or provider POST.
    const dispatch=await this.authority.claim(reference);
    if (dispatch.requestId!==reference.requestId || dispatch.executionId!==reference.executionId
      || !Number.isFinite(dispatch.deadline)) throw new Error('Invalid dispatch');
    const start=performance.now();
    const abort=new AbortController();
    let timedOut=false, status:ExecutionStatus='failed',httpStatus=502;
    let upstreamHttpStatus:number|null=null;
    let reason:OperationalReason='TRANSPORT_FAILED',lifecycleComplete=false;
    const operational=dispatch.operational;
    const acceptance=dispatch.acceptance;
    const responseBytes=operational?.responseBytes ?? acceptance?.responseBytes;
    const persistentTerminal=!!operational || acceptance?.persistBeforeTerminal;
    const usage=new UsageObservation(!!operational);
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    const armIdle=()=>{
      if (!operational) return;
      clearTimeout(idleTimer);
      idleTimer=setTimeout(()=>{protocolIssue='SSE_IDLE_TIMEOUT';timedOut=true;abort.abort();},operational.sseIdleTimeoutMs);
    };
    const pendingTerminal: string[]=[];
    let requestFlushed=false;
    let supplierPhase:string|null=null;
    let reportedModel:string|null=null, protocolIssue:string|null=null;
    const observeSupplier=(value:unknown, credential:string)=>{
      if (!(operational || acceptance) || !value || typeof value!=='object') return;
      reportedModel=safeReportedModel((value as {model?:unknown}).model,credential);
      protocolIssue ??= (acceptance && outputBoundIssue(value,acceptance.outputCap)) ??
        (reportedModel && reportedModel!==dispatch.upstreamModel ? 'RESPONSE_MODEL_MISMATCH' : null);
    };
    const cancel=()=>abort.abort();
    const close=()=>{if(!res.writableEnded) abort.abort();};
    const timer=setTimeout(()=>{timedOut=true;abort.abort();},Math.max(0,dispatch.deadline-Date.now()));
    signal?.addEventListener('abort',cancel,{once:true});res.on('close',close);
    if(signal?.aborted || res.destroyed) abort.abort();
    try {
      abort.signal.throwIfAborted();
      if(Date.now()>=dispatch.deadline) {timedOut=true;throw new Error('Expired');}
      if(body.model!==dispatch.publicModel) throw new Error('Model mismatch');
      res.setHeader('X-Request-Id',dispatch.requestId);
      let credential: string;
      try { credential=this.provider.credential(dispatch.source); }
      catch (error) {
        if (operational) protocolIssue='SOURCE_CREDENTIAL_UNAVAILABLE';
        throw error;
      }
      // One POST only. No retry/switch, regardless of upstream outcome or uncertainty.
      const upstream=await this.provider.request(dispatch.source,credential,abort.signal,
        {...body,model:dispatch.upstreamModel},dispatch.deadline,operational || acceptance ? ()=>{requestFlushed=true;} : undefined,operational?.connectTimeoutMs);
      upstreamHttpStatus=upstream.status;
      if(!upstream.ok) {
        let publicError = safeResponsesError(undefined);
        try {
          const raw=await readJson(upstream,abort.signal,responseBytes);
          observeSupplier(raw,credential);
          if(persistentTerminal) publicError=safeResponsesError((raw as {error?:unknown} | null)?.error);
          const data=authoritativeJson(raw,false);
          if(!operational && (!acceptance || (raw as {object?:unknown} | null)?.object==='response')) usage.observe(data.usage);
          lifecycleComplete=true;
        }
        catch {abort.signal.throwIfAborted();await upstream.body?.cancel().catch(()=>{});}
        status='failed';reason='UPSTREAM_FAILED';
        httpStatus=upstream.status===429 ? 429 : upstream.status>=400 && upstream.status<500 && ![401,403].includes(upstream.status) ? upstream.status : 502;
        if (operational) {
          if (upstream.status===401 || upstream.status===403) {
            protocolIssue='SOURCE_CREDENTIAL_REJECTED';
            publicError={code:'source_credential_rejected',type:'upstream_error',message:'Upstream credential rejected'};
          } else if (upstream.status===429) {
            protocolIssue=publicError.code==='insufficient_quota' ? 'SUPPLIER_QUOTA_EXHAUSTED' : 'SUPPLIER_RATE_LIMIT';
            if (!publicError.code) publicError={code:'rate_limit_exceeded',type:'rate_limit_error',message:'Supplier rate limit reached'};
            const retryAfter=upstream.headers.get('retry-after');
            if (retryAfter) res.setHeader('Retry-After',retryAfter);
          } else {
            protocolIssue='SUPPLIER_HTTP_FAILURE';
            if (!publicError.code) publicError={...publicError,code:'supplier_http_failure'};
          }
          lifecycleComplete=false;
        }
        res.status(httpStatus).json({error:publicError});
      } else if(body.stream===true) {
        if(!upstream.body || (operational || acceptance ? upstream.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='text/event-stream'
          : !upstream.headers.get('content-type')?.includes('text/event-stream'))) {
          protocolIssue='SSE_CONTENT_TYPE';throw new Error('Invalid stream');
        }
        supplierPhase='SSE_FRAMING';
        res.status(200).set({'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform','X-Accel-Buffering':'no'});
        res.flushHeaders();httpStatus=200;
        const observer=new SseObserver(credential,dispatch.publicModel,true,!!(operational || acceptance),persistentTerminal);
        let received=0;
        let terminal: 'completed'|'failed'|'incomplete'|undefined;
        let terminalConflict=false;
        armIdle();
        for await(const chunk of upstream.body) {
          clearTimeout(idleTimer);
          abort.signal.throwIfAborted();
          received+=chunk.length;
          if(responseBytes!==undefined && received>responseBytes) {
            protocolIssue='RESPONSE_SIZE_LIMIT';throw new Error('Upstream body exceeds limit');
          }
          const frames=observer.push(chunk);
          for(let i=0;i<frames.length;i++) {
            const observation=observer.frameObservations[i];
            if(observation.terminal) {
              observeSupplier(observation.responseMetadata,credential);
              if (!operational || observation.outcome==='completed') usage.observe(observation.usage);
              if (operational && terminal) {protocolIssue='SSE_TERMINAL';throw new Error('Duplicate terminal');}
              if(terminal && terminal!==observation.outcome) terminalConflict=true;
              terminal=observation.outcome;
            }
            if (persistentTerminal && terminal) {
              if (!operational || observation.terminal || /(?:^|\n)data: \[DONE\]\s*$/.test(frames[i])) {
                if (operational && pendingTerminal.length>=2) {
                  protocolIssue='SSE_TERMINAL';throw new Error('Unexpected data after terminal');
                }
                pendingTerminal.push(frames[i]);
              } else if (frames[i].includes('data:')) {
                protocolIssue='SSE_TERMINAL';throw new Error('Unexpected data after terminal');
              }
            } else await writeFrame(res,frames[i],abort.signal);
          }
          armIdle();
        }
        clearTimeout(idleTimer);
        abort.signal.throwIfAborted();
        const cleanTail=observer.finish();
        lifecycleComplete=cleanTail && terminal!==undefined && !terminalConflict;
        if((operational || acceptance) && !lifecycleComplete) protocolIssue ??= cleanTail ? 'SSE_TERMINAL' : 'SSE_FRAMING';
        status=!lifecycleComplete ? 'incomplete' : terminal!;
        reason=status==='completed' ? 'TERMINAL_COMPLETED' : status==='failed' ? 'UPSTREAM_FAILED'
          : terminal==='incomplete' ? 'UPSTREAM_INCOMPLETE' : 'STREAM_INCOMPLETE';
        if(!pendingTerminal.length && !res.destroyed) {
          if (operational && !lifecycleComplete) res.destroy();
          else res.end();
        }
      } else {
        if((operational || acceptance) && upstream.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json') {
          protocolIssue='JSON_CONTENT_TYPE';throw new Error('Invalid JSON MIME');
        }
        supplierPhase='JSON_BODY_INVALID';
        const raw=await readJson(upstream,abort.signal,responseBytes);
        abort.signal.throwIfAborted();
        observeSupplier(raw,credential);
        if((operational || acceptance) && (raw as {object?:unknown} | null)?.object!=='response') throw new Error('Invalid Responses envelope');
        const data=authoritativeJson(raw,true);
        const envelope=raw as Record<string,unknown>;
        if (operational && !['completed','failed','incomplete'].includes(String(envelope.status)) &&
          !(envelope.status===undefined && data.status==='completed')) throw new Error('Invalid Responses terminal status');
        if (!operational || data.status==='completed') usage.observe(data.usage);
        lifecycleComplete=!operational || data.status==='completed';
        status=data.status;httpStatus=upstream.status;
        reason=status==='completed' ? 'TERMINAL_COMPLETED' : status==='failed' ? 'UPSTREAM_FAILED' : 'UPSTREAM_INCOMPLETE';
        const sanitized=publicModelMetadata(sanitizeJson(raw,credential),dispatch.publicModel);
        res.status(httpStatus).json(operational && data.status!=='completed'
          ? {...sanitized as object,error:envelope.error==null ? null : safeResponsesError(envelope.error)}
          : sanitized);
      }
    } catch (error) {
      abort.abort();
      if (error instanceof UpstreamConnectionTimeout) {
        timedOut=true;
        protocolIssue='CONNECT_TIMEOUT';
      }
      status=timedOut ? 'timeout' : signal?.aborted || res.destroyed ? 'cancelled' : res.headersSent ? 'incomplete' : 'failed';
      reason=status==='timeout' ? 'DEADLINE_EXCEEDED' : status==='cancelled' ? 'CLIENT_CANCELLED' : 'TRANSPORT_FAILED';
      if((operational || acceptance) && reason==='TRANSPORT_FAILED') {
        protocolIssue ??= error instanceof Error && error.message==='Upstream body exceeds limit' ? 'RESPONSE_SIZE_LIMIT' : supplierPhase;
        if (operational && !protocolIssue && upstreamHttpStatus===null) protocolIssue='UPSTREAM_OUTCOME_UNCONFIRMED';
      }
      httpStatus=res.headersSent ? httpStatus : timedOut ? 504 : status==='cancelled' ? 499 : 502;
      lifecycleComplete=false;
      if(!res.headersSent && !res.destroyed) res.status(timedOut ? 504 : 502).json({error:{
        message:timedOut?'Upstream request timed out':'Upstream unavailable',type:'upstream_error',
        ...(operational && {code:timedOut ? 'supplier_timeout'
          : protocolIssue==='SOURCE_CREDENTIAL_UNAVAILABLE' ? 'source_unavailable'
          : upstreamHttpStatus!==null ? 'supplier_protocol_failure' : 'supplier_unavailable'})
      }});
      else if(!res.destroyed) res.destroy();
    } finally {
      clearTimeout(timer);clearTimeout(idleTimer);signal?.removeEventListener('abort',cancel);res.off('close',close);
      // Cancel body/network resources even after bounded parsing or protocol rejection.
      abort.abort();
    }
    const outcome:ExecutionOutcome={requestId:reference.requestId,executionId:reference.executionId,status,httpStatus,
      durationMs:Math.max(0,Math.round(performance.now()-start)),reason,usage:usage.summary(lifecycleComplete),
      ...((operational || acceptance) && {supplierObservation:{reportedModel,issue:protocolIssue,
        requestFlushed:requestFlushed || upstreamHttpStatus!==null}})};
    // Monitoring failure cannot trigger a provider retry or a fake successful write.
    let monitoringDelivered=true;
    try {
      await this.monitoring.record(outcome,dispatch.observation && {...dispatch.observation,upstreamHttpStatus});
    } catch {monitoringDelivered=false;if (operational) console.warn('Operational execution persistence not confirmed');}
    if(pendingTerminal.length && !res.destroyed) {
      const releaseSignal=AbortSignal.any([
        AbortSignal.timeout(Math.max(0,dispatch.deadline-Date.now())), ...(signal ? [signal] : []),
      ]);
      if(monitoringDelivered && lifecycleComplete && Date.now()<dispatch.deadline) {
        try {
          for(const frame of pendingTerminal) await writeFrame(res,frame,releaseSignal);
          res.end();
        } catch {res.destroy();}
      } else res.destroy();
    }
    return {outcome,monitoringDelivered};
  }
}
