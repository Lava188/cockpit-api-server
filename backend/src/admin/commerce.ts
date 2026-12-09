import { Body, ConflictException, Controller, Get, Header, Injectable, Param, Post, Query, Req, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiKeysRepository } from '../api-keys/api-keys.module.js';
import { internalGatewayAllowed } from '../config.js';
import { UpstreamPolicy } from '../sources/upstream-policy.js';
import { AdminGuard, AdminTransportGuard, type AdminRequest } from './auth.js';
import { AdminDatabase } from './database.js';
import { AdminActionConflict, auditedMutation, businessError, TelegramRetryConflict } from './mutation.js';
import { telegramPollingHealth } from '../telegram/telegram-health.js';
import * as v from './validation.js';

@Injectable()
export class CommerceReads {
  constructor(private readonly db: AdminDatabase, private readonly policy: UpstreamPolicy,
    private readonly keys: ApiKeysRepository, private readonly config: ConfigService) {}

  private commercialEndpoints() {
    return this.policy.approvedPublicHttps();
  }

  private commercialReady() {
    if (this.config.get('GATEWAY_EXECUTION_MODE')!=='commercial') return false;
    return this.commercialEndpoints().length>0;
  }

  private requireCommercialReady() {
    if (!this.commercialReady()) throw new ServiceUnavailableException();
  }

  reserve(actor: string, input:unknown) {
    this.requireCommercialReady();
    const body=v.object(input,['customerId','planVersionId','operationReference']);
    const customer=v.uuid(body.customerId);
    const endpoints=this.commercialEndpoints();
    return auditedMutation(this.db,actor,'commerce.order.reserve','order',async c=>{
      const result=(await c.query('SELECT public.commerce_checkout_operational($1,$2,$3,$4) AS result',
        [customer,v.uuid(body.planVersionId),v.text(body.operationReference,128),endpoints])).rows[0].result;
      if (!result.orderId) throw new ConflictException(result.outcome);
      return {id:result.orderId,result,replayed:result.outcome==='REPLAY',metadata:{customerId:customer}};
    });
  }

  paymentAttempt(actor: string, order: string, input:unknown) {
    this.requireCommercialReady();
    const body=v.object(input,['customerId','claimGeneration','attemptId']);
    const customer=v.uuid(body.customerId),generation=v.uuid(body.claimGeneration),attempt=v.uuid(body.attemptId);
    v.uuid(order);
    return auditedMutation(this.db,actor,'commerce.payment.attempt','order',async c=>{
      const {rows}=await c.query('SELECT public.commerce_expose_operational($1,$2,$3,$4,$5) AS authorized',
        [customer,order,generation,attempt,this.commercialEndpoints()]);
      if (!rows[0].authorized) throw new ConflictException('Payment authorization unavailable');
      return {id:order,result:{orderId:order,claimGeneration:generation,attemptId:attempt},metadata:{customerId:customer,attemptId:attempt}};
    });
  }

  async verifyPayment(actor: string, order: string, input:unknown) {
    const body=v.object(input,['customerId','claimGeneration','attemptId','provider','merchantRealm','transactionId',
      'eventId','amount','currency','succeededAt','evidenceDigest']);
    const amount=v.text(body.amount,19);
    if (!/^(0|[1-9][0-9]{0,18})$/.test(amount) || BigInt(amount)>9223372036854775807n) return v.invalid();
    const args=[v.uuid(body.customerId),v.uuid(order),v.uuid(body.claimGeneration),v.uuid(body.attemptId),
      v.text(body.provider,64),v.text(body.merchantRealm,64),v.text(body.transactionId,128),v.text(body.eventId,128),
      amount,v.text(body.currency,3),v.date(body.succeededAt),v.text(body.evidenceDigest,64),actor];
    const payment=await auditedMutation(this.db,actor,'commerce.payment.verify','payment',async c=>{
      const result=(await c.query('SELECT public.commerce_verify_payment_operational($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) AS result',
        args)).rows[0].result;
      return {id:result.paymentId,result,replayed:result.replayed===true,metadata:{orderId:order,exception:result.exception}};
    });
    if (!payment.automaticFulfillment) return payment;
    if (!this.commercialReady()) return {...payment,fulfillment:{outcome:'OUTSTANDING'}};
    // Payment is already durable, including when fulfillment fails or its
    // acknowledgement is lost. A subsequent Owner retry uses the same fact.
    const fulfillment=await this.fulfill(actor,payment.paymentId,{}).catch(()=>(
      {outcome:'OUTSTANDING',reason:'FULFILLMENT_OUTCOME_UNCONFIRMED'}
    ));
    return {...payment,fulfillment};
  }

  fulfill(actor: string, payment: string, input:unknown) {
    this.requireCommercialReady();
    v.object(input ?? {},[]);
    v.uuid(payment);
    const key=this.keys.generate();
    return auditedMutation(this.db,actor,'commerce.payment.fulfill','payment',async c=>{
      const result=(await c.query('SELECT public.commerce_fulfill_operational($1,$2,$3,$4) AS result',
        [payment,key.id,key.hash,this.commercialEndpoints()])).rows[0].result;
      return {id:payment,result:result.created ? {...result,apiKey:key.raw} : result,
        replayed:result.outcome==='FULFILLED' && !result.created,metadata:{outcome:result.outcome,entitlementId:result.entitlementId}};
    });
  }

  async complimentaryPreflight(customer: string, query: unknown) {
    const input=v.object(query,['planVersionId','search','limit','offset','selectedSourceId','strategy']);
    const {limit,offset}=v.page({...input,limit:input.limit ?? 30});
    const strategy=input.strategy===undefined ? 'manual' : v.enumeration(input.strategy,['automatic','manual']);
    const args=[v.uuid(customer),v.uuid(input.planVersionId),this.commercialEndpoints(),
      input.search===undefined ? null : v.text(input.search,120),strategy==='automatic' ? 0 : limit,offset,
      input.selectedSourceId===undefined ? null : v.uuid(input.selectedSourceId)];
    try {
      const {rows}=await this.db.pool.query('SELECT public.commerce_complimentary_preflight($1,$2,$3,$4,$5,$6,$7) AS result',args);
      return {...rows[0].result,gatewayMode:this.config.getOrThrow<string>('GATEWAY_EXECUTION_MODE')};
    } catch (error) { businessError(error); }
  }

  grantComplimentary(actor: string, customer: string, input: unknown) {
    const body=v.object(input,['planVersionId','sourceId','operationId','reason']);
    const customerId=v.uuid(customer), planVersionId=v.uuid(body.planVersionId), operationId=v.uuid(body.operationId);
    const sourceId=body.sourceId===undefined ? null : v.uuid(body.sourceId);
    const reason=v.text(body.reason,300);
    const key=this.keys.generate();
    return auditedMutation(this.db,actor,'commerce.complimentary.grant','entitlement',async c=>{
      const {rows}=await c.query('SELECT public.commerce_grant_complimentary($1,$2,$3,$4,$5,$6,$7,$8) AS result',
        [customerId,planVersionId,sourceId,operationId,reason,key.id,key.hash,this.commercialEndpoints()]);
      const result=rows[0].result;
      if (result.outcome==='CUSTOMER_DISABLED') throw new AdminActionConflict('grant_customer_disabled');
      if (result.outcome==='PACKAGE_UNAVAILABLE') throw new AdminActionConflict('grant_package_unavailable');
      if (result.outcome==='NO_ELIGIBLE_SOURCE')
        throw new AdminActionConflict(sourceId ? 'grant_selected_source_unavailable' : 'grant_source_unavailable');
      if (result.outcome!=='FULFILLED') throw new ConflictException('Grant unavailable');
      return {id:result.entitlementId,result:{...result,gatewayBaseUrl:this.config.get<string>('CUSTOMER_GATEWAY_BASE_URL') ?? null,
        ...(result.created && {apiKey:key.raw})},
        replayed:!result.created,metadata:{customerId,planVersionId,sourceId:result.sourceId,operationId,outcome:'FULFILLED'}};
    });
  }

  grantInternal(actor: string, customer: string, input:unknown) {
    if (!internalGatewayAllowed({host:this.config.get('HOST'),nodeEnv:this.config.get('NODE_ENV')}) ||
      this.config.get('GATEWAY_EXECUTION_MODE')==='commercial') throw new ServiceUnavailableException();
    const body=v.object(input,['planVersionId','sourceId','operationReference','reason','authorization']);
    const reason=v.text(body.reason,300),source=v.uuid(body.sourceId),planVersion=v.uuid(body.planVersionId);
    const authorization=body.authorization===undefined ? undefined : this.realAuthorization(body.authorization);
    const key=this.keys.generate();
    const endpoints=authorization ? this.commercialEndpoints() : this.policy.approvedMockLoopback();
    const parameters=[v.uuid(customer),planVersion,source,v.text(body.operationReference,128),actor,key.id,key.hash,endpoints];
    return auditedMutation(this.db,actor,'commerce.internal.grant','entitlement',async c=>{
      const {rows}=authorization
        ? await c.query('SELECT public.commerce_grant_internal_real($1,$2,$3,$4,$5,$6,$7,$8,$9) AS result',[...parameters,authorization])
        : await c.query('SELECT public.commerce_grant_internal($1,$2,$3,$4,$5,$6,$7,$8) AS result',parameters);
      const result=rows[0].result;
      return {id:result.entitlementId,result:result.created ? {...result,apiKey:key.raw} : result,
        replayed:!result.created,metadata:{customerId:customer,sourceId:source,planVersionId:planVersion,reason,
          internalScope:authorization ? 'REAL_HTTPS' : 'SYNTHETIC_LOOPBACK'}};
    });
  }

  private realAuthorization(raw: unknown) {
    const input=v.object(raw,['purpose','evidenceDigest','ownerAuthorization','baseUrl','credentialRevisionId','productModelId',
      'upstreamModelId','expiresAt','maxPosts','requestBytes','maxOutputTokens']);
    const baseUrl=v.text(input.baseUrl,2048);
    if ((input.evidenceDigest===undefined)===(input.ownerAuthorization===undefined)) return v.invalid();
    const evidenceDigest=input.evidenceDigest===undefined ? undefined : v.text(input.evidenceDigest,64);
    const ownerAuthorization=input.ownerAuthorization===undefined ? undefined : this.ownerAuthorization(input.ownerAuthorization);
    const upstreamModelId=v.text(input.upstreamModelId,200);
    if (!this.commercialEndpoints().includes(baseUrl) || (evidenceDigest!==undefined && !/^[a-f0-9]{64}$/.test(evidenceDigest)) ||
        !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(upstreamModelId)) return v.invalid();
    // Only the Owner-attested path can omit a Product Model. SQL checks the immutable version policy.
    const productModelId=input.productModelId===undefined && ownerAuthorization ? undefined : v.uuid(input.productModelId);
    return {
      purpose:v.enumeration(input.purpose,['OWNER_INTEGRATION_ACCEPTANCE']),baseUrl,evidenceDigest,ownerAuthorization,upstreamModelId,
      credentialRevisionId:v.uuid(input.credentialRevisionId),productModelId,
      expiresAt:v.date(input.expiresAt),
      maxPosts:v.integer(input.maxPosts,0,1,32),requestBytes:v.integer(input.requestBytes,0,1024,1048576),
      maxOutputTokens:v.integer(input.maxOutputTokens,0,1,8192),
    };
  }

  private ownerAuthorization(raw: unknown) {
    const input=v.object(raw,['basis','reference','permitsInternalGateway','capabilities','permitsModelDiscovery']);
    const reference=v.text(input.reference,128);
    const capabilities=input.capabilities;
    if (input.permitsInternalGateway!==true || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(reference) ||
        !Array.isArray(capabilities) || capabilities.length>32 || new Set(capabilities).size!==capabilities.length ||
        !capabilities.includes('responses') || !capabilities.every(capability=>typeof capability==='string' && /^[a-z][a-z0-9_-]{0,63}$/.test(capability))) return v.invalid();
    return {basis:v.enumeration(input.basis,['SUPPLIER_PERMISSION','APPLICABLE_TERMS','OWNER_CONTROLLED_UPSTREAM']),
      reference,permitsInternalGateway:true,capabilities:[...capabilities].sort(),
      permitsModelDiscovery:input.permitsModelDiscovery===undefined ? false : v.boolean(input.permitsModelDiscovery)};
  }

  reissue(actor: string,customer: string,entitlement: string,input: unknown) {
    const body=v.object(input,['expectedGeneration','operationId']);
    const mode=this.config.get('GATEWAY_EXECUTION_MODE');
    const allowInternal=mode!=='commercial' &&
      internalGatewayAllowed({host:this.config.get('HOST'),nodeEnv:this.config.get('NODE_ENV')});
    const endpoints=[...this.commercialEndpoints(),...(allowInternal ? this.policy.approvedMockLoopback() : [])];
    const key=this.keys.generate();
    const parameters=[v.uuid(customer),v.uuid(entitlement),v.integer(body.expectedGeneration,0,1,2147483646),
      v.uuid(body.operationId),key.id,key.hash,endpoints,allowInternal];
    return auditedMutation(this.db,actor,'commerce.key.reissue','api_key',async c=>{
      const {rows}=await c.query('SELECT public.commerce_reissue_key_operational($1,$2,$3,$4,$5,$6,$7,$8) AS result',parameters);
      const result=rows[0].result;
      return {id:result.keyId,result:result.created ? {...result,apiKey:key.raw} : result,
        replayed:!result.created,metadata:{entitlementId:entitlement,generation:result.generation}};
    });
  }

  async inventory(id: string, query: unknown) {
    const plan=v.uuid(id);
    v.object(query,[]);
    const approved=this.policy.approvedBaseUrls();
    try {
      return (await this.db.pool.query('SELECT public.commerce_public_stock($1,$2) AS result',[plan,approved])).rows[0].result;
    } catch (error) { businessError(error); }
  }

  orders(query: unknown, blockingOnly=false) {
    const input=v.object(query,['limit','offset','customerId',...(blockingOnly ? [] : ['attention'])]);
    const {limit,offset}=v.page(input);
    const customer=input.customerId===undefined ? null : v.uuid(input.customerId);
    if (input.attention!==undefined) {
      v.enumeration(input.attention,['payment-reconciliation']);
      return this.reconciliation(limit,offset,customer);
    }
    return this.read(null,limit,offset,blockingOnly,customer);
  }

  private async reconciliation(limit:number,offset:number,customer:string|null) {
    try {
      return (await this.db.pool.query('SELECT public.admin_operations_attention_orders($1,$2,$3) AS result',
        [limit,offset,customer])).rows[0].result;
    } catch (error) { businessError(error); }
  }

  order(id: string, query: unknown) {
    v.object(query,[]);
    return this.read(v.uuid(id),1,0,false,null);
  }

  async telegram(kind: 'checkouts' | 'observations', query: unknown) {
    const {limit,offset}=v.page(v.object(query,['limit','offset']));
    try {
      if (kind === 'checkouts') {
        try {
          return (await this.db.pool.query('SELECT public.telegram_admin_checkouts($1,$2) AS result',[limit,offset])).rows[0].result;
        } catch (error) {
          if ((error as { code?: string }).code!=='42883') throw error;
        }
      }
      return (await this.db.pool.query('SELECT public.telegram_commerce_read($1,$2,$3) AS result',
        [kind,limit,offset])).rows[0].result;
    } catch (error) {
      if ((error as { code?: string }).code==='42883') throw new ServiceUnavailableException('Telegram commerce requires migration 042');
      businessError(error);
    }
  }

  async telegramNotifications(query: unknown) {
    const {limit,offset}=v.page(v.object(query,['limit','offset']));
    try {
      return (await this.db.pool.query('SELECT public.telegram_notification_read($1,$2) AS result',[limit,offset])).rows[0].result;
    } catch (error) {
      if ((error as { code?: string }).code==='42883') throw new ServiceUnavailableException('Telegram notifications require migration 044');
      businessError(error);
    }
  }

  async telegramPilotStatus() {
    try {
      const { rows } = await this.db.pool.query('SELECT public.telegram_pilot_status() AS result');
      return { polling: { ...telegramPollingHealth }, commercialGateway: this.commercialReady(),
        intakeConfigured: this.config.get<boolean>('TELEGRAM_CONTROLLED_LIVE_ENABLED') === true,
        pilot: rows[0].result };
    } catch (error) {
      if ((error as { code?: string }).code==='42883') throw new ServiceUnavailableException('Telegram pilot requires migration 047');
      throw error;
    }
  }

  async recheckTelegramHistory(actor: string) {
    return auditedMutation(this.db,actor,'commerce.telegram.history.recheck','plan_version',async client => {
      const { rows } = await client.query('SELECT public.telegram_request_history_recheck($1) AS id',[actor]);
      return { id:rows[0].id,result:{scheduled:true} };
    });
  }

  async requestTelegramRefund(actor: string, order: string, input: unknown) {
    const id = v.uuid(order);
    v.enumeration(v.object(input,['confirmation']).confirmation,['REFUND_AND_REVOKE_ACCESS']);
    return auditedMutation(this.db,actor,'commerce.telegram.refund.request','order',async client => {
      const { rows } = await client.query('SELECT public.telegram_request_refund($1,$2) AS result',[id,actor]);
      const result = rows[0].result;
      return { id,result,replayed:result.replayed,metadata:{ state: result.state } };
    });
  }

  async retryTelegramFulfillment(actor: string, order: string, input: unknown) {
    const id = v.uuid(order);
    const token = v.uuid(v.object(input,['retryToken']).retryToken);
    const approved = this.commercialEndpoints();
    try {
      return await auditedMutation(this.db,actor,'commerce.telegram.fulfillment.retry','order',async client=>{
        const {rows} = await client.query('SELECT public.telegram_fulfillment_retry_request($1,$2,$3) AS result',
          [id,token,approved]);
        const result = rows[0].result;
        if (!result.scheduled) throw new TelegramRetryConflict(result.reason);
        return {id,result,metadata:{outcome:'RETRY_SCHEDULED',reason:result.previousReason,previousAttempts:result.previousAttempts}};
      });
    } catch (error) {
      if ((error as { code?: string }).code==='42883') throw new ServiceUnavailableException('Telegram fulfillment retry requires migration 044');
      throw error;
    }
  }

  async fulfillment(kind: 'payments'|'obligations'|'allocations', query: unknown, id?: string) {
    const detail=id!==undefined;
    const parsed=v.object(query,detail?[]:['limit','offset','customerId','orderId']);
    const {limit,offset}=detail?{limit:1,offset:0}:v.page(parsed);
    try {
      return (await this.db.pool.query('SELECT public.commerce_dashboard_fulfillment($1,$2,$3,$4,$5,$6) AS result',
        [kind,detail?v.uuid(id):null,limit,offset,
          parsed.customerId===undefined ? null : v.uuid(parsed.customerId),parsed.orderId===undefined ? null : v.uuid(parsed.orderId)])).rows[0].result;
    } catch (error) { businessError(error); }
  }

  async executions(query: unknown) {
    const {limit,offset}=v.page(v.object(query,['limit','offset']));
    try {
      return (await this.db.pool.query('SELECT public.subscription_executions_read($1,$2) AS result',[limit,offset])).rows[0].result;
    } catch (error) { businessError(error); }
  }

  async sourceAllocations(id: string, query: unknown) {
    const sourceId=v.uuid(id);
    const {limit,offset}=v.page(v.object(query,['limit','offset']));
    try {
      const {rows}=await this.db.pool.query('SELECT public.commerce_source_allocations($1,$2,$3) AS result',
        [sourceId,limit,offset]);
      return {...rows[0].result,gatewayExecutionOff:(this.config.get('GATEWAY_EXECUTION_MODE') ?? 'off')==='off'};
    } catch (error) { businessError(error); }
  }

  async effectiveAccess(customer: string, query: unknown) {
    const input=v.object(query,['keyId','subscriptionId']);
    const customerId=v.uuid(customer);
    const keyId=input.keyId===undefined ? null : v.uuid(input.keyId);
    const subscriptionId=input.subscriptionId===undefined ? null : v.uuid(input.subscriptionId);
    const mode=this.config.get<string>('GATEWAY_EXECUTION_MODE') ?? 'off';
    const approved=mode==='internal' ? [...this.commercialEndpoints(),...this.policy.approvedMockLoopback()]
      : mode==='commercial' ? this.commercialEndpoints() : [];
    try {
      return (await this.db.pool.query('SELECT public.admin_effective_access($1,$2,$3,$4,$5) AS result',
        [customerId,keyId,subscriptionId,mode,approved])).rows[0].result;
    } catch (error) { businessError(error); }
  }

  private async read(id: string|null, limit:number, offset:number, blockingOnly:boolean,customerId:string|null) {
    try {
      return (await this.db.pool.query('SELECT public.commerce_dashboard_orders($1,$2,$3,$4,$5) AS result',
        [id,limit,offset,blockingOnly,customerId])).rows[0].result;
    } catch (error) { businessError(error); }
  }
}

@Controller('admin')
@UseGuards(AdminTransportGuard,AdminGuard)
export class CommerceReadController {
  constructor(private readonly commerce: CommerceReads) {}

  @Get('customers/:customerId/effective-access')
  effectiveAccess(@Param('customerId') customer:string,@Query() query:unknown) {
    return this.commerce.effectiveAccess(customer,query);
  }

  @Get('plans/:planId/inventory')
  inventory(@Param('planId') id:string,@Query() query:unknown) { return this.commerce.inventory(id,query); }

  @Post('orders')
  reserve(@Req() request:AdminRequest,@Body() body:unknown) { return this.commerce.reserve(request.admin.id,body); }

  @Post('orders/:orderId/payment-attempt')
  authorize(@Req() request:AdminRequest,@Param('orderId') id:string,@Body() body:unknown) {
    return this.commerce.paymentAttempt(request.admin.id,id,body);
  }

  @Post('orders/:orderId/verified-payments')
  verify(@Req() request:AdminRequest,@Param('orderId') id:string,@Body() body:unknown) {
    return this.commerce.verifyPayment(request.admin.id,id,body);
  }

  @Post('payments/:paymentId/fulfill')
  fulfill(@Req() request:AdminRequest,@Param('paymentId') id:string,@Body() body:unknown) {
    return this.commerce.fulfill(request.admin.id,id,body);
  }

  @Post('customers/:customerId/internal-subscription-grants')
  grant(@Req() request:AdminRequest,@Param('customerId') id:string,@Body() body:unknown) {
    return this.commerce.grantInternal(request.admin.id,id,body);
  }

  @Post('customers/:customerId/entitlements/:entitlementId/reissue-key')
  reissue(@Req() request:AdminRequest,@Param('customerId') customer:string,@Param('entitlementId') entitlement:string,
    @Body() body:unknown) { return this.commerce.reissue(request.admin.id,customer,entitlement,body); }

  @Get('orders')
  orders(@Query() query:unknown) { return this.commerce.orders(query); }

  @Get('orders/:orderId')
  order(@Param('orderId') id:string,@Query() query:unknown) { return this.commerce.order(id,query); }

  @Get('telegram-commerce/checkouts')
  telegramCheckouts(@Query() query:unknown) { return this.commerce.telegram('checkouts',query); }

  @Get('telegram-commerce/observations')
  telegramObservations(@Query() query:unknown) { return this.commerce.telegram('observations',query); }

  @Get('telegram-commerce/notifications')
  telegramNotifications(@Query() query:unknown) { return this.commerce.telegramNotifications(query); }

  @Get('telegram-commerce/pilot')
  telegramPilotStatus() { return this.commerce.telegramPilotStatus(); }

  @Post('telegram-commerce/history/recheck')
  recheckTelegramHistory(@Req() request:AdminRequest) {
    return this.commerce.recheckTelegramHistory(request.admin.id);
  }

  @Post('telegram-commerce/checkouts/:orderId/refund')
  requestTelegramRefund(@Req() request:AdminRequest,@Param('orderId') id:string,@Body() body:unknown) {
    return this.commerce.requestTelegramRefund(request.admin.id,id,body);
  }

  @Post('telegram-commerce/checkouts/:orderId/retry-fulfillment')
  retryTelegramFulfillment(@Req() request:AdminRequest,@Param('orderId') id:string,@Body() body:unknown) {
    return this.commerce.retryTelegramFulfillment(request.admin.id,id,body);
  }

  @Get('inventory/reservations')
  reservations(@Query() query:unknown) { return this.commerce.orders(query,true); }

  @Get('executions')
  executions(@Query() query:unknown) { return this.commerce.executions(query); }

  @Get('payments')
  payments(@Query() query:unknown) { return this.commerce.fulfillment('payments',query); }

  @Get('payments/:paymentId')
  payment(@Param('paymentId') id:string,@Query() query:unknown) { return this.commerce.fulfillment('payments',query,id); }

  @Get('fulfillment/obligations')
  obligations(@Query() query:unknown) { return this.commerce.fulfillment('obligations',query); }

  @Get('allocations')
  allocations(@Query() query:unknown) { return this.commerce.fulfillment('allocations',query); }

  @Get('sources/:sourceId/allocations')
  sourceAllocations(@Param('sourceId') id:string,@Query() query:unknown) { return this.commerce.sourceAllocations(id,query); }

  @Get('orders/:orderId/allocation')
  allocation(@Param('orderId') id:string,@Query() query:unknown) { return this.commerce.fulfillment('allocations',query,id); }

  @Get('customers/:customerId/complimentary-subscription-grants/preflight')
  complimentaryPreflight(@Param('customerId') customer:string,@Query() query:unknown) {
    return this.commerce.complimentaryPreflight(customer,query);
  }

  @Post('customers/:customerId/complimentary-subscription-grants')
  @Header('Cache-Control','no-store')
  complimentaryGrant(@Req() request:AdminRequest,@Param('customerId') customer:string,@Body() body:unknown) {
    return this.commerce.grantComplimentary(request.admin.id,customer,body);
  }
}
