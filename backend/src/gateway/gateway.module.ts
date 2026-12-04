import { BadRequestException, Body, Controller, Get, Injectable, Module, OnApplicationBootstrap, OnModuleDestroy,
  Post, Req, Res, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import { ApiKeysModule, ApiKeyGuard, type AuthRequest } from '../api-keys/api-keys.module.js';
import { ReservationExpirationWorker } from '../commerce/expiration-worker.js';
import { DatabaseModule, DatabaseService } from '../database/database.module.js';
import { operationalResponsesBody } from '../protocol/native-agent.js';
import { ProviderService } from '../provider/provider.module.js';
import { GatewayAccessError } from '../security/error.filter.js';
import { SecurityModule, ClientRateGuard } from '../security/security.module.js';
import { SourceConnectionModule } from '../sources/source-connection.module.js';
import { SourceCredentials } from '../sources/credentials.js';
import { UpstreamPolicy } from '../sources/upstream-policy.js';
import { SubscriptionMonitoring } from '../usage/subscription-monitoring.js';
import { SubscriptionRecovery } from '../usage/subscription-recovery.js';
import { UsageModule } from '../usage/usage.module.js';
import { DispatchDenied, SubscriptionExecution, subscriptionModelList } from './subscription-execution.js';

@Injectable()
export class OperationalGateway implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly mode: string;
  private readonly internal: boolean;
  private readonly execution?: SubscriptionExecution;
  private readonly recovery: SubscriptionRecovery;
  private readonly expiration: ReservationExpirationWorker;
  private readonly active=new Set<Promise<void>>();
  private readonly shutdown=new AbortController();
  private readonly concurrent: number;
  private ready=false;
  private closing?: Promise<void>;

  constructor(config: ConfigService, private readonly db: DatabaseService, credentials: SourceCredentials,
    private readonly policy: UpstreamPolicy) {
    this.mode=config.getOrThrow<string>('GATEWAY_EXECUTION_MODE');
    this.internal=this.mode==='internal';
    this.concurrent=config.getOrThrow<number>('GATEWAY_MAX_CONCURRENT');
    if (this.mode!=='off') {
      this.execution=new SubscriptionExecution(db.pool,new ProviderService(credentials,policy),policy,new SubscriptionMonitoring(db.pool,true),
        config.getOrThrow<number>('REQUEST_TIMEOUT_MS'),config.getOrThrow<number>('BODY_LIMIT_BYTES'),{
          internal:this.internal,endpoints:()=>this.endpoints(),
          transport:{
            responseBytes:config.getOrThrow<number>('GATEWAY_RESPONSE_BYTES'),
            connectTimeoutMs:config.getOrThrow<number>('GATEWAY_CONNECT_TIMEOUT_MS'),
            sseIdleTimeoutMs:config.getOrThrow<number>('GATEWAY_SSE_IDLE_TIMEOUT_MS'),
          },
        });
    }
    this.recovery=new SubscriptionRecovery(db.pool,undefined,undefined,undefined,true);
    this.expiration=new ReservationExpirationWorker(async limit=>{
      const {rows}=await db.pool.query<{processed:number}>('SELECT public.commerce_expire_operational($1) AS processed',[limit]);
      return rows[0].processed;
    });
    db.setGatewayDrain(()=>this.onModuleDestroy());
  }

  onApplicationBootstrap() {
    if (this.mode!=='off') {
      this.ready=this.endpoints().length>0;
      if (!this.ready) console.warn('Operational Gateway has no approved endpoint for its execution mode');
    }
    // Metadata-only recovery and reservation expiry also run during maintenance.
    this.recovery.onApplicationBootstrap();
    this.expiration.start();
  }

  onModuleDestroy() {
    this.ready=false;
    this.shutdown.abort();
    return this.closing ??= Promise.allSettled([
      ...this.active,this.expiration.stop(),this.recovery.onModuleDestroy(),
    ]).then(()=>undefined);
  }

  async readiness() {
    this.requireReady();
    await this.db.pool.query('SELECT 1');
    return {status:'ready'};
  }

  async runtimeStatus() {
    const database=await this.db.pool.query('SELECT 1').then(()=> 'ok' as const, ()=> 'unavailable' as const);
    return {mode:this.mode,backend:'ok',database,readiness:this.ready && database==='ok' ? 'ready' : 'unavailable'};
  }

  async models(request: AuthRequest) {
    this.requireReady();
    const {clientId,apiKeyId}=request.identity;
    const {rows}=await this.db.pool.query<{id:string|null}>(
      'SELECT public.subscription_models_operational($1,$2,$3,$4) AS id',
      [clientId,apiKeyId,this.endpoints(),this.internal]);
    return subscriptionModelList(rows);
  }

  async respond(request: AuthRequest,response: Response,body: unknown) {
    const execution=this.requireReady();
    if (this.active.size>=this.concurrent) throw new GatewayAccessError('gateway_overloaded');
    if (!body || typeof body!=='object' || Array.isArray(body)) throw new BadRequestException();
    const work=this.forward(execution,request,response,operationalResponsesBody(body as Record<string,unknown>));
    this.active.add(work);
    try { await work; } finally { this.active.delete(work); }
  }

  private requireReady() {
    if (!this.ready || !this.execution) throw new GatewayAccessError('gateway_maintenance');
    return this.execution;
  }

  private endpoints() {
    const external=this.policy.approvedPublicHttps();
    return this.internal ? [...external,...this.policy.approvedMockLoopback()] : external;
  }

  private async forward(execution: SubscriptionExecution,request: AuthRequest,response: Response,body: Record<string,unknown>) {
    const disconnected=new AbortController();
    const close=()=>{ if (!response.writableEnded) disconnected.abort(); };
    response.on('close',close);
    if (response.destroyed) disconnected.abort();
    const signal=AbortSignal.any([disconnected.signal,this.shutdown.signal]);
    try {
      const reference=await execution.admit(request.identity,body).catch((error: unknown)=>{
        if (error instanceof RangeError) throw new GatewayAccessError('payload_too_large');
        throw error;
      });
      if (!reference) throw new GatewayAccessError('subscription_access_denied');
      await execution.forward(reference,response,signal);
    } catch (error) {
      if (disconnected.signal.aborted) return;
      if (error instanceof DispatchDenied) throw new GatewayAccessError('subscription_access_changed');
      if (this.shutdown.signal.aborted) throw new GatewayAccessError('gateway_maintenance');
      throw error;
    } finally { response.off('close',close); }
  }
}

@Controller('v1')
@UseGuards(ApiKeyGuard, ClientRateGuard)
export class GatewayController {
  constructor(private readonly gateway: OperationalGateway) {}

  @Get('models')
  catalog(@Req() request: AuthRequest) { return this.gateway.models(request); }

  @Post('responses')
  async respond(@Req() request: AuthRequest,@Res() response: Response,@Body() body: unknown) {
    await this.gateway.respond(request,response,body);
  }
}

@Controller()
class HealthController {
  constructor(private readonly gateway: OperationalGateway) {}

  @Get('health') get() { return {status:'ok'}; }
  @Get('ready') ready() { return this.gateway.readiness(); }
}

@Module({
  imports:[ApiKeysModule,DatabaseModule,UsageModule,SecurityModule,SourceConnectionModule],
  controllers:[GatewayController,HealthController],providers:[OperationalGateway],exports:[OperationalGateway],
})
export class GatewayModule {}
