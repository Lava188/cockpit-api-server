import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { json } from 'express';
import { SafeErrorFilter } from './security/error.filter.js';

export function configureHttpApp(app: INestApplication, { shutdownHooks = true } = {}) {
  app.use((_req: unknown, res: import('express').Response, next: () => void) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  const trustedProxy=app.get(ConfigService).get<string>('ADMIN_TRUST_PROXY');
  if (trustedProxy) app.getHttpAdapter().getInstance().set('trust proxy',trustedProxy.split(',').map(s=>s.trim()));
  app.use('/admin', json({ limit: 32768 }));
  app.use(json({ limit: app.get(ConfigService).getOrThrow<number>('BODY_LIMIT_BYTES') }));
  app.getHttpAdapter().getInstance().disable('x-powered-by');
  app.useGlobalFilters(new SafeErrorFilter());
  if (shutdownHooks) app.enableShutdownHooks();
  const server = app.getHttpServer();
  server.requestTimeout = 60000;
  server.headersTimeout = 15000;
  server.keepAliveTimeout = 5000;
  return app;
}
