import 'reflect-metadata';
import { BadRequestException, Body, Controller, ForbiddenException, Get, Inject, Module, Post, Query,
  Req, Res, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { Response } from 'express';
import { ApiKeyGuard, ApiKeysModule, type AuthRequest } from '../api-keys/api-keys.module.js';
import { validateConfig } from '../config.js';
import { configureHttpApp } from '../http-application.js';
import { ClientRateGuard, SecurityModule } from '../security/security.module.js';
import { SourceCredentials } from '../sources/credentials.js';
import { SmokeExecution, type SmokeBinding, type SmokePool } from './smoke-execution.js';

const evidenceOnly = Symbol('Smoke evidence-only mode');

@Controller()
@UseGuards(ApiKeyGuard, ClientRateGuard)
class SmokeController {
  constructor(private readonly execution: SmokeExecution, @Inject(evidenceOnly) private readonly readOnly: boolean) {}

  @Get('v1/models')
  models(@Req() req: AuthRequest) {
    return this.readOnly ? { object: 'list', data: [] } : this.execution.models(req.identity);
  }

  @Get('api/usage')
  usage(@Req() req: AuthRequest, @Query('limit') limit = '2') {
    if (limit !== '1' && limit !== '2') throw new BadRequestException();
    return this.execution.usage(req.identity, Number(limit));
  }

  @Post('v1/responses')
  async respond(@Req() req: AuthRequest, @Res() res: Response, @Body() body: unknown) {
    if (this.readOnly) throw new ServiceUnavailableException();
    const cancellation = new AbortController();
    const close = () => { if (!res.writableEnded) cancellation.abort(); };
    res.on('close', close);
    try {
      const result = await this.execution.respond(req.identity, body, res, cancellation.signal);
      if (result === 'invalid') throw new BadRequestException();
      if (result === 'denied' && !res.destroyed) throw new ForbiddenException();
    } finally {
      res.off('close', close);
    }
  }
}

export async function startSmokeGateway(options: {
  authUrl: string; authSecret: string; pool: SmokePool; binding: SmokeBinding;
  credentials: SourceCredentials; readOnly?: boolean;
}) {
  const auth = new URL(options.authUrl);
  if (auth.protocol !== 'postgresql:' || auth.hostname !== '127.0.0.1' || !auth.port ||
    auth.username !== 'gateway_runtime' || auth.pathname !== '/gateway_smoke_local' || auth.search || auth.hash) {
    throw new Error('Smoke authentication requires a disposable database');
  }
  const config = validateConfig({ DATABASE_URL: auth.href, API_KEY_HASH_SECRET: options.authSecret,
    BODY_LIMIT_BYTES: 1024, RATE_LIMIT_RPM: 120 });
  const execution = new SmokeExecution(options.pool, Object.freeze({ ...options.binding }), options.credentials);
  @Module({
    imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, validatePredefined: false,
      skipProcessEnv: true, load: [() => config] }), ApiKeysModule, SecurityModule],
    controllers: [SmokeController],
    providers: [{ provide: SmokeExecution, useValue: execution },
      { provide: evidenceOnly, useValue: options.readOnly ?? false }],
  })
  class SmokeModule {}
  const app = await NestFactory.create(SmokeModule, { bodyParser: false, logger: false, abortOnError: false });
  try {
    configureHttpApp(app);
    await app.listen(0, '127.0.0.1');
    return app;
  } catch (error) {
    await app.close();
    throw error;
  }
}
