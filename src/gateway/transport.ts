// Internal component only. Intentionally no Injectable, Module, controller or production factory.
import type { Response as Downstream } from 'express';
import type { ProviderService, TransportSource } from '../provider/provider.module.js';
import { readJson, sanitizeJson } from '../provider/sanitize.js';
import { authoritativeJson, outputBoundIssue, publicModelMetadata, safeReportedModel, safeResponsesError } from '../protocol/responses.js';
import { UsageObservation } from '../protocol/usage.js';
import { SseObserver } from './sse.js';
import type { ExecutionMonitoring, ExecutionOutcome, ExecutionStatus, OperationalReason } from './execution.js';

export interface ExecutionReference { requestId:string; executionId:string; }
export interface ClaimedDispatch extends ExecutionReference {
  observation?: {processId: string; dispatchId: string};
  deadline: number; source: TransportSource; publicModel: string; upstreamModel: string;
  acceptance?: Readonly<{outputCap: number; responseBytes: number; persistBeforeTerminal?: boolean}>;
}
/** Task 1.5.4 must implement this using committed admission + a single-use DB claim.
 * A structural type is NOT an authorization capability. There is deliberately no
 * production implementation. Synthetic component tests inject isolated authority.
 * claim must never replay a successful/uncertain claim or return caller-selected Sources.
 */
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
    const usage=new UsageObservation();
    const acceptance=dispatch.acceptance;
    const pendingTerminal: string[]=[];
    let requestFlushed=false;
    let supplierPhase:string|null=null;
    let reportedModel:string|null=null, protocolIssue:string|null=null;
    const observeSupplier=(value:unknown, credential:string)=>{
      if (!acceptance || !value || typeof value!=='object') return;
      reportedModel=safeReportedModel((value as {model?:unknown}).model,credential);
      protocolIssue ??= outputBoundIssue(value,acceptance.outputCap) ??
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
      const credential=this.provider.credential(dispatch.source);
      // One POST only. No retry/switch, regardless of upstream outcome or uncertainty.
      const upstream=await this.provider.request(dispatch.source,credential,abort.signal,
        {...body,model:dispatch.upstreamModel},dispatch.deadline,acceptance ? ()=>{requestFlushed=true;} : undefined);
      upstreamHttpStatus=upstream.status;
      if(!upstream.ok) {
        let publicError = safeResponsesError(undefined);
        try {
          const raw=await readJson(upstream,abort.signal,acceptance?.responseBytes);
          observeSupplier(raw,credential);
          if(acceptance?.persistBeforeTerminal) publicError=safeResponsesError((raw as {error?:unknown} | null)?.error);
          const data=authoritativeJson(raw,false);
          if(!acceptance || (raw as {object?:unknown} | null)?.object==='response') usage.observe(data.usage);
          lifecycleComplete=true;
        }
        catch {abort.signal.throwIfAborted();await upstream.body?.cancel().catch(()=>{});}
        status='failed';reason='UPSTREAM_FAILED';
        httpStatus=upstream.status===429 ? 429 : upstream.status>=400 && upstream.status<500 && ![401,403].includes(upstream.status) ? upstream.status : 502;
        res.status(httpStatus).json({error:publicError});
      } else if(body.stream===true) {
        if(!upstream.body || (acceptance ? upstream.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='text/event-stream'
          : !upstream.headers.get('content-type')?.includes('text/event-stream'))) {
          protocolIssue='SSE_CONTENT_TYPE';throw new Error('Invalid stream');
        }
        supplierPhase='SSE_FRAMING';
        res.status(200).set({'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform','X-Accel-Buffering':'no'});
        res.flushHeaders();httpStatus=200;
        const observer=new SseObserver(credential,dispatch.publicModel,true,!!acceptance,acceptance?.persistBeforeTerminal);
        let received=0;
        let terminal: 'completed'|'failed'|'incomplete'|undefined;
        let terminalConflict=false;
        for await(const chunk of upstream.body) {
          abort.signal.throwIfAborted();
          received+=chunk.length;
          if(acceptance && received>acceptance.responseBytes) {
            protocolIssue='RESPONSE_SIZE_LIMIT';throw new Error('Upstream body exceeds limit');
          }
          const frames=observer.push(chunk);
          for(let i=0;i<frames.length;i++) {
            const observation=observer.frameObservations[i];
            if(observation.terminal) {
              observeSupplier(observation.responseMetadata,credential);
              usage.observe(observation.usage);
              if(terminal && terminal!==observation.outcome) terminalConflict=true;
              terminal=observation.outcome;
            }
            if(acceptance?.persistBeforeTerminal && terminal) pendingTerminal.push(frames[i]);
            else await writeFrame(res,frames[i],abort.signal);
          }
        }
        abort.signal.throwIfAborted();
        const cleanTail=observer.finish();
        lifecycleComplete=cleanTail && terminal!==undefined && !terminalConflict;
        if(acceptance && !lifecycleComplete) protocolIssue ??= cleanTail ? 'SSE_TERMINAL' : 'SSE_FRAMING';
        status=!lifecycleComplete ? 'incomplete' : terminal!;
        reason=status==='completed' ? 'TERMINAL_COMPLETED' : status==='failed' ? 'UPSTREAM_FAILED'
          : terminal==='incomplete' ? 'UPSTREAM_INCOMPLETE' : 'STREAM_INCOMPLETE';
        if(!pendingTerminal.length && !res.destroyed) res.end();
      } else {
        if(acceptance && upstream.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json') {
          protocolIssue='JSON_CONTENT_TYPE';throw new Error('Invalid JSON MIME');
        }
        supplierPhase='JSON_BODY_INVALID';
        const raw=await readJson(upstream,abort.signal,acceptance?.responseBytes);
        abort.signal.throwIfAborted();
        observeSupplier(raw,credential);
        if(acceptance && (raw as {object?:unknown} | null)?.object!=='response') throw new Error('Invalid Responses envelope');
        const data=authoritativeJson(raw,true);
        usage.observe(data.usage);lifecycleComplete=true;
        status=data.status;httpStatus=upstream.status;
        reason=status==='completed' ? 'TERMINAL_COMPLETED' : status==='failed' ? 'UPSTREAM_FAILED' : 'UPSTREAM_INCOMPLETE';
        res.status(httpStatus).json(publicModelMetadata(sanitizeJson(raw,credential),dispatch.publicModel));
      }
    } catch (error) {
      abort.abort();
      status=timedOut ? 'timeout' : signal?.aborted || res.destroyed ? 'cancelled' : res.headersSent ? 'incomplete' : 'failed';
      reason=status==='timeout' ? 'DEADLINE_EXCEEDED' : status==='cancelled' ? 'CLIENT_CANCELLED' : 'TRANSPORT_FAILED';
      if(acceptance && reason==='TRANSPORT_FAILED') {
        protocolIssue ??= error instanceof Error && error.message==='Upstream body exceeds limit' ? 'RESPONSE_SIZE_LIMIT' : supplierPhase;
      }
      httpStatus=res.headersSent ? httpStatus : timedOut ? 504 : status==='cancelled' ? 499 : 502;
      lifecycleComplete=false;
      if(!res.headersSent && !res.destroyed) res.status(timedOut ? 504 : 502).json({error:{message:timedOut?'Upstream request timed out':'Upstream unavailable',type:'upstream_error'}});
      else if(!res.destroyed) res.destroy();
    } finally {
      clearTimeout(timer);signal?.removeEventListener('abort',cancel);res.off('close',close);
      // Cancel body/network resources even after bounded parsing or protocol rejection.
      abort.abort();
    }
    const outcome:ExecutionOutcome={requestId:reference.requestId,executionId:reference.executionId,status,httpStatus,
      durationMs:Math.max(0,Math.round(performance.now()-start)),reason,usage:usage.summary(lifecycleComplete),
      ...(acceptance && {supplierObservation:{reportedModel,issue:protocolIssue,
        requestFlushed:requestFlushed || upstreamHttpStatus!==null}})};
    // Monitoring failure cannot trigger a provider retry or a fake successful write.
    let monitoringDelivered=true;
    try {
      await this.monitoring.record(outcome,dispatch.observation && {...dispatch.observation,upstreamHttpStatus});
    } catch {monitoringDelivered=false;}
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
