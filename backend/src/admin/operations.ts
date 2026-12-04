import { httpGatewayLimits, httpLimits } from '../http-application.js';
import { discoveryLimits } from '../sources/model-observation.js';
import { validationProbeLimits } from '../sources/import-validation.js';
import { Controller, Get, Injectable, Module, Param, Query, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createRequire } from 'node:module';
import { GatewayModule, OperationalGateway } from '../gateway/gateway.module.js';
import { SourceConnectionModule } from '../sources/source-connection.module.js';
import { UpstreamPolicy } from '../sources/upstream-policy.js';
import { AdminModule } from './admin.module.js';
import { AdminGuard, AdminTransportGuard } from './auth.js';
import { AdminDatabase } from './database.js';
import { businessError } from './mutation.js';
import * as v from './validation.js';

const packageVersion=(createRequire(import.meta.url)('../../package.json') as {version:string}).version;
const idFilters=['customerId','categoryId','productId','tierId','subscriptionId','sourceId','apiKeyId'];
const operatorTimeZones=['UTC','Asia/Ho_Chi_Minh'];
const enumFilters={
  protocol:['JSON','SSE'],
  status:['started','completed','failed','timeout','incomplete','cancelled'],
  provenance:['INTERNAL','SYNTHETIC','COMMERCIAL'],
};

@Injectable()
export class OperationsReads {
  constructor(private readonly db: AdminDatabase,private readonly config: ConfigService,
    private readonly gateway: OperationalGateway,private readonly policy: UpstreamPolicy) {}

  private async read(sql:string, parameters:unknown[]) {
    try { return (await this.db.pool.query(sql,parameters)).rows[0].result; }
    catch (error) { businessError(error); }
  }

  private executionRead(kind:string,id:string|null,from:string|null,to:string|null,filters:object,limit:number,offset:number) {
    return this.read('SELECT public.admin_operations_executions($1,$2,$3,$4,$5,$6,$7) AS result',
      [kind,id,from,to,JSON.stringify(filters),limit,offset]);
  }

  executions(kind:'history'|'analytics',query:unknown) {
    const input=v.object(query,['from','to','model','search',...Object.keys(enumFilters),...idFilters,
      ...(kind==='analytics' ? ['timeZone'] : []),
      ...(kind==='history' ? ['limit','offset'] : [])]);
    const {from,to}=v.operationalRange(input);
    const {limit,offset}=v.page(input);
    const filters: Record<string,string>={};
    for (const name of idFilters) if (input[name]!==undefined) filters[name]=v.uuid(input[name]);
    for (const [name,values] of Object.entries(enumFilters))
      if (input[name]!==undefined) filters[name]=v.enumeration(input[name],values);
    if (input.search!==undefined) filters.search=v.text(input.search,120);
    if (input.model!==undefined) filters.model=v.text(input.model);
    if (input.timeZone!==undefined) filters.timeZone=v.enumeration(input.timeZone,operatorTimeZones);
    return this.executionRead(kind,null,from,to,filters,limit,offset);
  }

  execution(id:string) {
    return this.executionRead('detail',v.uuid(id),null,null,{},1,0);
  }

  async overview(query:unknown) {
    const input=v.object(query,['from','to','timeZone']);
    const {from,to}=v.operationalRange(input);
    const timeZone=input.timeZone===undefined ? 'UTC' : v.enumeration(input.timeZone,operatorTimeZones);
    const [business,usage,runtime]=await Promise.all([
      this.read('SELECT public.admin_operations_overview($1,$2,$3) AS result',[from,to,this.policy.approvedPublicHttps()]),
      this.executionRead('analytics',null,from,to,{timeZone},1,0),
      this.gateway.runtimeStatus(),
    ]);
    return {business,usage,runtime,from,to};
  }

  async settings() {
    const concurrency=this.config.getOrThrow<number>('GATEWAY_MAX_CONCURRENT');
    const environment=this.config.get<unknown>('NODE_ENV');
    return {
      ...await this.gateway.runtimeStatus(),
      environment:typeof environment==='string' && ['development','test','production','staging'].includes(environment) ? environment : null,
      version:packageVersion,
      requestBytes:this.config.getOrThrow<number>('BODY_LIMIT_BYTES'),
      responseBytes:this.config.getOrThrow<number>('GATEWAY_RESPONSE_BYTES'),
      concurrentExecutions:concurrency,
      httpLimits,
      httpGatewayLimits:httpGatewayLimits(concurrency),
      discoveryLimits,
      validationProbeLimits,
      connectTimeoutMs:this.config.getOrThrow<number>('GATEWAY_CONNECT_TIMEOUT_MS'),
      requestTimeoutMs:this.config.getOrThrow<number>('REQUEST_TIMEOUT_MS'),
      sseIdleTimeoutMs:this.config.getOrThrow<number>('GATEWAY_SSE_IDLE_TIMEOUT_MS'),
      customerRequestsPerMinute:this.config.getOrThrow<number>('RATE_LIMIT_RPM'),
      adminLoginLimit:this.config.getOrThrow<number>('ADMIN_LOGIN_LIMIT'),
      adminIpLoginLimit:3*this.config.getOrThrow<number>('ADMIN_LOGIN_LIMIT'),
      modelDiscoveryFreshnessHours:24, // Matches the database Source discovery freshness rule.
    };
  }
}

@Controller('admin/operations')
@UseGuards(AdminTransportGuard,AdminGuard)
export class OperationsController {
  constructor(private readonly reads: OperationsReads) {}

  @Get('overview') overview(@Query() query:unknown) { return this.reads.overview(query); }
  @Get('usage') usage(@Query() query:unknown) { return this.reads.executions('analytics',query); }
  @Get('executions') executions(@Query() query:unknown) { return this.reads.executions('history',query); }
  @Get('executions/:executionId') execution(@Param('executionId') id:string) { return this.reads.execution(id); }
  @Get('settings') settings() { return this.reads.settings(); }
}

@Module({imports:[AdminModule,GatewayModule,SourceConnectionModule],
  providers:[OperationsReads],controllers:[OperationsController]})
export class OperationsModule {}
