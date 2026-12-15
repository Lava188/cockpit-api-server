import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { json, raw } from 'express';
import { GatewayAccessError, SafeErrorFilter } from './security/error.filter.js';

export const httpLimits = { adminBodyBytes: 32768, requestMs: 60000, headersMs: 15000, keepAliveMs: 5000 } as const;
export const httpGatewayLimits = (concurrency: number) => ({ pendingResponses: 2*concurrency, connections: Math.max(128,16*concurrency) });

export function configureHttpApp(app: INestApplication, { shutdownHooks = true } = {}) {
  app.use((_req: unknown, res: import('express').Response, next: () => void) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  const trustedProxy=app.get(ConfigService).get<string>('ADMIN_TRUST_PROXY');
  if (trustedProxy) app.getHttpAdapter().getInstance().set('trust proxy',trustedProxy.split(',').map(s=>s.trim()));
  const config=app.get(ConfigService);
  const operational=['commercial','internal'].includes(config.get<string>('GATEWAY_EXECUTION_MODE') ?? 'off');
  if (operational) {
    const limit=httpGatewayLimits(config.getOrThrow<number>('GATEWAY_MAX_CONCURRENT')).pendingResponses;
    let pending=0;
    app.use('/v1/responses',(req:import('express').Request,res:import('express').Response,next:import('express').NextFunction)=>{
      if (req.method!=='POST') return next();
      if (pending>=limit) return next(new GatewayAccessError('gateway_overloaded'));
      pending++;
      const release=()=>{
        pending--;
        res.off('finish',release);
        res.off('close',release);
      };
      res.once('finish',release);
      res.once('close',release);
      next();
    });
  }
  app.use('/payments/sepay/webhook', raw({ type: 'application/json', limit: 16384, inflate: false }));
  app.use('/shop/api', json({ limit: 4096, inflate: false }));
  app.use('/admin', json({ limit: httpLimits.adminBodyBytes }));
  app.use(json({ limit: app.get(ConfigService).getOrThrow<number>('BODY_LIMIT_BYTES') }));
  app.getHttpAdapter().getInstance().disable('x-powered-by');
  app.useGlobalFilters(new SafeErrorFilter());
  if (shutdownHooks) app.enableShutdownHooks();
  const server = app.getHttpServer();
  if (operational) server.maxConnections = httpGatewayLimits(config.getOrThrow<number>('GATEWAY_MAX_CONCURRENT')).connections;
  server.requestTimeout = httpLimits.requestMs;
  server.headersTimeout = httpLimits.headersMs;
  server.keepAliveTimeout = httpLimits.keepAliveMs;
  return app;
}
