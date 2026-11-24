import { Body, Controller, Get, Injectable, Module, Post, Req, Res, BadRequestException, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Response } from 'express';
import { randomUUID } from 'node:crypto';
import { ProviderModule, ProviderService } from '../provider/provider.module.js';
import { SourcesModule, SourceSelectionService } from '../sources/sources.module.js';
import { SseObserver } from './sse.js';
import { ApiKeysModule, ApiKeyGuard, type AuthRequest } from '../api-keys/api-keys.module.js';
import { UsageModule, UsageRepository, type RequestStatus } from '../usage/usage.module.js';
import { SecurityModule, ClientRateGuard } from '../security/security.module.js';
import { readJson, sanitizeJson } from '../provider/sanitize.js';

@Injectable()
export class GatewayService {
  constructor(private readonly provider: ProviderService, private readonly config: ConfigService, private readonly usage: UsageRepository, private readonly sources: SourceSelectionService) {}
  async forward(path: 'models' | 'responses', req: AuthRequest, res: Response, body?: Record<string, unknown>) {
    if (path === 'models') { res.json(await this.sources.catalog(req.identity.clientId)); return; }
    const source = await this.sources.select(req.identity.clientId, body?.model as string);
    const credential = this.provider.credential(source);
    const id = randomUUID();
    res.setHeader('X-Request-Id', id);
    const started = performance.now();
    await this.usage.start(id, req.identity, `/v1/${path}`, body?.model, source);
    let status: RequestStatus = 'failed';
    let httpStatus = 502;
    let usage: unknown;
    const abort = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; abort.abort(); }, this.config.getOrThrow<number>('REQUEST_TIMEOUT_MS'));
    const disconnect = () => { if (!res.writableEnded) abort.abort(); };
    res.on('close', disconnect);
    if (res.destroyed) abort.abort();
    try {
      abort.signal.throwIfAborted();
      const upstream = await this.provider.request(source, credential, abort.signal, body!);
      if (!upstream.ok) {
        await upstream.body?.cancel();
        const status = upstream.status === 429 ? 429 : upstream.status >= 400 && upstream.status < 500 && ![401, 403].includes(upstream.status) ? upstream.status : 502;
        httpStatus = status;
        await this.usage.finish(id, 'failed', httpStatus, Math.round(performance.now() - started));
        res.status(status).json({ error: { message: 'Upstream request failed', type: 'upstream_error' } });
        return;
      }
      if (body?.stream === true) {
        if (!upstream.headers.get('content-type')?.includes('text/event-stream') || !upstream.body) throw new Error('Invalid upstream stream');
        res.status(200).set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
        res.flushHeaders();
        httpStatus = 200;
        const observer = new SseObserver(credential);
        for await (const chunk of upstream.body) {
          for (const frame of observer.push(chunk)) {
            if (!res.write(frame)) await new Promise<void>((resolve, reject) => {
              const cleanup = () => { res.off('drain', drained); abort.signal.removeEventListener('abort', aborted); };
              const drained = () => { cleanup(); resolve(); };
              const aborted = () => { cleanup(); reject(new Error('Cancelled')); };
              res.once('drain', drained);
              abort.signal.addEventListener('abort', aborted, { once: true });
              if (abort.signal.aborted) aborted();
            });
          }
        }
        status = observer.complete && !observer.failed ? 'completed' : 'incomplete';
        usage = status === 'completed' ? observer.usage : undefined;
        await this.usage.finish(id, status, httpStatus, Math.round(performance.now() - started), usage);
        if (!res.destroyed) res.end();
      } else {
        const json = sanitizeJson(await readJson(upstream, abort.signal), credential);
        const data = json as { usage?: unknown; status?: string };
        status = data.status === 'failed' ? 'failed' : data.status === 'incomplete' ? 'incomplete' : 'completed';
        httpStatus = upstream.status;
        usage = status === 'completed' ? data.usage : undefined;
        await this.usage.finish(id, status, httpStatus, Math.round(performance.now() - started), usage);
        res.status(upstream.status).json(json);
      }
    } catch {
      abort.abort();
      status = timedOut ? 'timeout' : res.destroyed ? 'cancelled' : res.headersSent ? 'incomplete' : 'failed';
      httpStatus = res.headersSent ? 200 : timedOut ? 504 : res.destroyed ? 499 : 502;
      try { await this.usage.finish(id, status, httpStatus, Math.round(performance.now() - started)); }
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
@Module({ imports: [ProviderModule, ApiKeysModule, UsageModule, SecurityModule, SourcesModule], controllers: [GatewayController, HealthController], providers: [GatewayService] })
export class GatewayModule {}
