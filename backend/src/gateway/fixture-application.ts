import 'reflect-metadata';
import { BadRequestException, Body, Controller, ForbiddenException, Get, Inject, Module, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { Response } from 'express';
import type { Pool } from 'pg';
import { AdminModule } from '../admin/admin.module.js';
import { ApiKeyGuard, ApiKeysModule, type AuthRequest } from '../api-keys/api-keys.module.js';
import { validateConfig } from '../config.js';
import { configureHttpApp } from '../http-application.js';
import { ProviderModule, ProviderService } from '../provider/provider.module.js';
import { ClientRateGuard, SecurityModule } from '../security/security.module.js';
import { UpstreamPolicy } from '../sources/upstream-policy.js';
import { SubscriptionMonitoring } from '../usage/subscription-monitoring.js';
import { SubscriptionRecovery } from '../usage/subscription-recovery.js';
import { UsageModule } from '../usage/usage.module.js';
import { FixtureExecution } from './fixture-execution.js';
import { subscriptionModelList } from './subscription-execution.js';

const fixturePool=Symbol('Fixture database authority');

@Controller('v1')
@UseGuards(ApiKeyGuard, ClientRateGuard)
class FixtureGatewayController {
  constructor(private readonly execution: FixtureExecution, private readonly policy: UpstreamPolicy,
    @Inject(fixturePool) private readonly database: Pool) {}

  @Get('models')
  async models(@Req() request: AuthRequest) {
    const {clientId,apiKeyId}=request.identity;
    const {rows}=await this.database.query<{id:string|null}>(
      'SELECT public.subscription_models_fixture($1,$2,$3) AS id',[clientId,apiKeyId,this.policy.approvedBaseUrls()]);
    return subscriptionModelList(rows);
  }

  @Post('responses')
  async responses(@Req() request: AuthRequest,@Res() response: Response,@Body() body: unknown) {
    if (!body || typeof body!=='object' || Array.isArray(body)) throw new BadRequestException();
    const cancellation=new AbortController();
    const onClose=()=>{if (!response.writableEnded) cancellation.abort();};
    response.on('close',onClose);
    try {
      const reference=await this.execution.admit(request.identity,body as Record<string,unknown>).catch((error: unknown)=>{
        if (error instanceof TypeError || error instanceof RangeError) throw new BadRequestException();
        throw error;
      });
      if (!reference) throw new ForbiddenException();
      await this.execution.forward(reference,response,cancellation.signal);
    } finally {
      response.off('close',onClose);
    }
  }
}

/** Test-only construction. The supplied restricted fixture pool is owned by the caller. */
export async function createFixtureGateway(pool: Pool, {timeoutMs=10000,pollMs=5000,batch=25}={}) {
  @Module({
    imports:[ConfigModule.forRoot({isGlobal:true,validate:validateConfig}),AdminModule,ApiKeysModule,
      SecurityModule,UsageModule,ProviderModule],
    controllers:[FixtureGatewayController],
    providers:[
      {provide:fixturePool,useValue:pool},
      {provide:FixtureExecution,inject:[ProviderService,UpstreamPolicy,ConfigService],
        useFactory:(provider:ProviderService,policy:UpstreamPolicy,config:ConfigService)=>
          new FixtureExecution(pool,provider,policy,new SubscriptionMonitoring(pool),timeoutMs,
            config.getOrThrow<number>('BODY_LIMIT_BYTES'))},
      {provide:SubscriptionRecovery,useFactory:()=>new SubscriptionRecovery(pool,pollMs,batch)},
    ],
  })
  class FixtureGatewayModule {}
  const app=await NestFactory.create(FixtureGatewayModule,{bodyParser:false,logger:['error','warn']});
  return configureHttpApp(app);
}
