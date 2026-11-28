// Internal component only. Intentionally no Injectable, Module, controller or production factory.
import type { Response as Downstream } from 'express';
import type { ProviderService } from '../provider/provider.module.js';
import type { SelectedSource } from '../sources/sources.module.js';
import { readJson, sanitizeJson } from '../provider/sanitize.js';
import { authoritativeJson, publicModelMetadata } from '../protocol/responses.js';
import { UsageObservation } from '../protocol/usage.js';
import { SseObserver } from './sse.js';
import type { ExecutionMonitoring, ExecutionOutcome, ExecutionStatus, OperationalReason } from './execution.js';

export interface ExecutionReference { requestId:string; executionId:string; }
export interface ClaimedDispatch extends ExecutionReference {
  observation?: {processId: string; dispatchId: string};
  deadline: number; source: SelectedSource; publicModel: string; upstreamModel: string;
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
  constructor(private readonly provider: ProviderService, private readonly authority: DispatchAuthority,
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
        {...body,model:dispatch.upstreamModel},dispatch.deadline);
      upstreamHttpStatus=upstream.status;
      if(!upstream.ok) {
        try {const data=authoritativeJson(await readJson(upstream,abort.signal),false);usage.observe(data.usage);lifecycleComplete=true;}
        catch {abort.signal.throwIfAborted();await upstream.body?.cancel().catch(()=>{});}
        status='failed';reason='UPSTREAM_FAILED';
        httpStatus=upstream.status===429 ? 429 : upstream.status>=400 && upstream.status<500 && ![401,403].includes(upstream.status) ? upstream.status : 502;
        res.status(httpStatus).json({error:{message:'Upstream request failed',type:'upstream_error'}});
      } else if(body.stream===true) {
        if(!upstream.body || !upstream.headers.get('content-type')?.includes('text/event-stream')) throw new Error('Invalid stream');
        res.status(200).set({'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform','X-Accel-Buffering':'no'});
        res.flushHeaders();httpStatus=200;
        const observer=new SseObserver(credential,dispatch.publicModel,true);
        let terminal: 'completed'|'failed'|'incomplete'|undefined;
        let terminalConflict=false;
        for await(const chunk of upstream.body) {
          abort.signal.throwIfAborted();
          const frames=observer.push(chunk);
          for(let i=0;i<frames.length;i++) {
            const observation=observer.frameObservations[i];
            if(observation.terminal) {
              usage.observe(observation.usage);
              if(terminal && terminal!==observation.outcome) terminalConflict=true;
              terminal=observation.outcome;
            }
            await writeFrame(res,frames[i],abort.signal);
          }
        }
        abort.signal.throwIfAborted();
        const cleanTail=observer.finish();
        lifecycleComplete=cleanTail && terminal!==undefined && !terminalConflict;
        status=!lifecycleComplete ? 'incomplete' : terminal!;
        reason=status==='completed' ? 'TERMINAL_COMPLETED' : status==='failed' ? 'UPSTREAM_FAILED'
          : terminal==='incomplete' ? 'UPSTREAM_INCOMPLETE' : 'STREAM_INCOMPLETE';
        if(!res.destroyed) res.end();
      } else {
        const raw=await readJson(upstream,abort.signal);
        abort.signal.throwIfAborted();
        const data=authoritativeJson(raw,true);
        usage.observe(data.usage);lifecycleComplete=true;
        status=data.status;httpStatus=upstream.status;
        reason=status==='completed' ? 'TERMINAL_COMPLETED' : status==='failed' ? 'UPSTREAM_FAILED' : 'UPSTREAM_INCOMPLETE';
        res.status(httpStatus).json(publicModelMetadata(sanitizeJson(raw,credential),dispatch.publicModel));
      }
    } catch {
      abort.abort();
      status=timedOut ? 'timeout' : signal?.aborted || res.destroyed ? 'cancelled' : res.headersSent ? 'incomplete' : 'failed';
      reason=status==='timeout' ? 'DEADLINE_EXCEEDED' : status==='cancelled' ? 'CLIENT_CANCELLED' : 'TRANSPORT_FAILED';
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
      durationMs:Math.max(0,Math.round(performance.now()-start)),reason,usage:usage.summary(lifecycleComplete)};
    // Monitoring failure cannot trigger a provider retry or a fake successful write.
    let monitoringDelivered=true;
    try {
      await this.monitoring.record(outcome,dispatch.observation && {...dispatch.observation,upstreamHttpStatus});
    } catch {monitoringDelivered=false;}
    return {outcome,monitoringDelivered};
  }
}
