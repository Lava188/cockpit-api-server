import { Body, Controller, Get, Injectable, Module, Post, Req, Res, BadRequestException, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Response } from 'express';
import { ProviderModule, ProviderService } from '../provider/provider.module.js';
import { SourcesModule } from '../sources/sources.module.js';
import { BillingService } from '../billing/billing.js';
import { DatabaseModule } from '../database/database.module.js';
import { publicModelMetadata, authoritativeJson } from '../billing/contract.js';
import { SseObserver } from './sse.js';
import { ApiKeysModule, ApiKeyGuard, type AuthRequest } from '../api-keys/api-keys.module.js';
import { UsageModule, type RequestStatus } from '../usage/usage.module.js';
import { SecurityModule, ClientRateGuard } from '../security/security.module.js';
import { readJson, sanitizeJson } from '../provider/sanitize.js';

@Injectable()
export class GatewayService {
  constructor(private readonly provider: ProviderService, private readonly config: ConfigService, private readonly billing: BillingService) {}
  async forward(path: 'models' | 'responses', req: AuthRequest, res: Response, body?: Record<string, unknown>) {
    if (path === 'models') { res.json(await this.billing.catalog(req.identity)); return; }
    const {admission,source,body:effective}=await this.billing.admit(req.identity,body!);
    const id=admission.request_id;
    res.setHeader('X-Request-Id',id);
    const started=performance.now();
    let status: RequestStatus = 'failed';
    let httpStatus = 502;
    let evidenceReady=true;
    const finish=(outcome:RequestStatus,http:number,duration:number)=>evidenceReady ? this.billing.finish(admission,outcome,http,duration) : Promise.resolve('PENDING');
    const abort = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; abort.abort(); }, Math.max(0,admission.execution_deadline.getTime()-Date.now()));
    const disconnect = () => { if (!res.writableEnded) abort.abort(); };
    res.on('close', disconnect);
    if (res.destroyed) abort.abort();
    try {
      abort.signal.throwIfAborted();
      const credential = this.provider.credential(source);
      const remaining=await this.billing.claim(admission);
      abort.signal.throwIfAborted();
      if(remaining<=0 || Date.now()>=admission.execution_deadline.getTime()) throw new Error('Execution expired');
      const upstream = await this.provider.request(source, credential, abort.signal, effective, admission.execution_deadline.getTime());
      if (!upstream.ok) {
        try {
          const failed=authoritativeJson(await readJson(upstream,abort.signal),false);
          if(failed.usage!==undefined) evidenceReady=await this.billing.observe(admission,failed.usage,'JSON');
        } catch { await upstream.body?.cancel().catch(()=>{}); }
        const status = upstream.status === 429 ? 429 : upstream.status >= 400 && upstream.status < 500 && ![401, 403].includes(upstream.status) ? upstream.status : 502;
        httpStatus = status;
        await finish( 'failed', httpStatus, Math.round(performance.now() - started));
        res.status(status).json({ error: { message: 'Upstream request failed', type: 'upstream_error' } });
        return;
      }
      if (body?.stream === true) {
        if (!upstream.headers.get('content-type')?.includes('text/event-stream') || !upstream.body) throw new Error('Invalid upstream stream');
        res.status(200).set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
        res.flushHeaders();
        httpStatus = 200;
        const observer = new SseObserver(credential,admission.public_model_id);
        for await (const chunk of upstream.body) {
          let processed=false;
          const finalizeKnown=async()=>{
            if(processed) return;processed=true;
            const known=observer.frameObservations.filter(o=>o.terminal);
            if(known.length) {
              evidenceReady=(await this.billing.observeMany(admission,known.map(o=>o.usage),'SSE')) && evidenceReady;
              await finish(observer.failed?'incomplete':'completed',200,Math.round(performance.now()-started));
            }
          };
          try {
            const frames=observer.push(chunk);
            for(let index=0;index<frames.length;index++) {
              if(observer.frameObservations[index].terminal) await finalizeKnown();
              if(!res.write(frames[index])) await new Promise<void>((resolve,reject)=>{
                const cleanup=()=>{res.off('drain',drained);abort.signal.removeEventListener('abort',aborted);};
                const drained=()=>{cleanup();resolve();};const aborted=()=>{cleanup();reject(new Error('Cancelled'));};
                res.once('drain',drained);abort.signal.addEventListener('abort',aborted,{once:true});if(abort.signal.aborted) aborted();
              });
            }
          } finally {await finalizeKnown();}
        }
        // EOF closes the observation lifecycle; a prior persistence failure forbids sealing.
        if(abort.signal.aborted) evidenceReady=false;
        else if(evidenceReady) await this.billing.completeEvidence(admission);
        // Unsealable evidence still needs execution metadata; SQL keeps ambiguous holds safe.
        status = observer.complete && !observer.failed ? 'completed' : 'incomplete';
        await finish( status, httpStatus, Math.round(performance.now() - started));
        if (!res.destroyed) res.end();
      } else {
        const raw=await readJson(upstream,abort.signal);
        const json = publicModelMetadata(sanitizeJson(raw, credential),admission.public_model_id);
        const data=authoritativeJson(raw,true);
        status=data.status;
        httpStatus = upstream.status;
        if(data.usage!==undefined) evidenceReady=await this.billing.observe(admission,data.usage,'JSON');
        const billingStatus=await finish( status, httpStatus, Math.round(performance.now() - started));
        res.setHeader('X-TNS-Billing-Status',billingStatus);
        res.status(upstream.status).json(json);
      }
    } catch {
      abort.abort();
      status = timedOut ? 'timeout' : res.destroyed ? 'cancelled' : res.headersSent ? 'incomplete' : 'failed';
      httpStatus = res.headersSent ? 200 : timedOut ? 504 : res.destroyed ? 499 : 502;
      try { await finish( status, httpStatus, Math.round(performance.now() - started)); }
      catch { console.error('Usage finalization failed; request remains incomplete'); }
      if (!res.headersSent && !res.destroyed) res.status(timedOut ? 504 : 502).json({ error: { message: timedOut ? 'Upstream request timed out' : 'Upstream unavailable', type: 'upstream_error' } });
      else if (!res.destroyed) res.destroy();
    } finally {
      clearTimeout(timer);
      res.off('close', disconnect);
    }
  }
}
@Controller('v1')
@UseGuards(ApiKeyGuard, ClientRateGuard)
export class GatewayController {
  constructor(private readonly gateway: GatewayService) {}
  @Get('models') catalog(@Req() req: AuthRequest, @Res() res: Response) { return this.gateway.forward('models', req, res); }
  @Post('responses') respond(@Req() req: AuthRequest, @Res() res: Response, @Body() body: Record<string, unknown>) {
    if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(body.model)) throw new BadRequestException('Model is not allowed');
    if (body.stream !== undefined && typeof body.stream !== 'boolean') throw new BadRequestException('stream must be boolean');
    return this.gateway.forward('responses', req, res, body);
  }
}
@Controller()
class HealthController { @Get('health') health() { return { status: 'ok' }; } }
@Module({ imports: [ProviderModule, ApiKeysModule, UsageModule, SecurityModule, SourcesModule, DatabaseModule], controllers: [GatewayController, HealthController], providers: [GatewayService, BillingService] })
export class GatewayModule {}
