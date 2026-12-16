import { inventoryAvailability, inventoryState } from '../sources/inventory.js';
import { ConfigService } from '@nestjs/config';
import { internalGatewayAllowed } from '../config.js';
import { randomUUID } from 'node:crypto';
import { Injectable, NotFoundException, ConflictException, BadRequestException, ServiceUnavailableException, HttpException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AdminActionConflict, auditedMutation, businessError } from './mutation.js';
import { DatabaseService } from '../database/database.module.js';
import { AdminDatabase } from './database.js';
import { ApiKeysRepository } from '../api-keys/api-keys.module.js';
import { ClientsRepository } from '../clients/clients.module.js';
import { SourceAdminService } from '../sources/sources.module.js';
import { SourceCredentials } from '../sources/credentials.js';
import { expiryStates } from '../sources/operations.js';
import { UpstreamPolicy } from '../sources/upstream-policy.js';
import { observeModels } from '../sources/model-observation.js';
import { sourceDiscoveryError, SourceImportError, validateSourceCandidate } from '../sources/import-validation.js';
import { SourceOperations } from './source-operations.js';
import { SourceLifecycle } from './source-lifecycle.js';
import * as v from './validation.js';
import { auditColumns, auditJoin, auditOutcome } from './audit-reads.js';
import { ProcurementRefusal } from '../procurement/errors.js';
type SavedSource = {id:string;status:'SAVED';validation:{testedModel:string;validatedAt:string}|null};
type ManualSourceTarget = {baseUrl:string;provider:string;productId:string;supplierReference:string;saved:SavedSource|null};

const resolutionBlocks=['ALREADY_RESOLVED','LIVE_WORKER_LEASE','RELOOKUP_ACTIVE','JOB_NOT_RESOLVABLE','HOLD_NOT_HELD'];
function manualSourceError(error: unknown): never {
  if (error instanceof Error && error.message === 'Manual purchase slot is occupied')
    throw new ProcurementRefusal('PURCHASE_ORDINAL_OCCUPIED');
  if (error instanceof Error && error.message === 'Adapter policy unavailable')
    throw new ProcurementRefusal('ADAPTER_POLICY_UNAVAILABLE');
  // Task 3.9: goods received for a stuck procurement job.
  if (error instanceof Error && resolutionBlocks.includes(error.message)) throw new ProcurementRefusal(error.message);
  businessError(error);
}
const customerColumns="id,name,active,created_at,updated_at,CASE WHEN active THEN 'ACTIVE' ELSE 'DISABLED' END AS lifecycle_condition";
const keyCondition='public.admin_key_lifecycle(k.active,k.revoked_at,k.expires_at,statement_timestamp())';
const sourceColumns=`s.id,s.name,s.provider,s.base_url,s.source_type,s.assignment_mode,s.supported_models,s.status,s.expires_at,s.created_at,s.updated_at,
  a.id AS assignment_id,a.client_id AS customer_id,c.name AS customer_name,
  ${inventoryState('s','clock.as_of')}`;
const sourceJoin='FROM public.sources s LEFT JOIN public.source_assignments a ON a.source_id=s.id AND a.ended_at IS NULL LEFT JOIN public.clients c ON c.id=a.client_id CROSS JOIN clock';
class Filters {
  values:unknown[]=[];
  clauses:string[]=[];
  add(column:string,value:unknown,op='=') { this.values.push(value); this.clauses.push(`${column} ${op} $${this.values.length}`); }
  sql() { return this.clauses.length ? ' WHERE '+this.clauses.join(' AND ') : ''; }
  pagination(q:v.Input) { const p=v.page(q);this.values.push(p.limit,p.offset);return ` LIMIT $${this.values.length-1} OFFSET $${this.values.length}`; }
}
@Injectable()
export class AdminManagement {
  private activeDiscoveries=0;
  private readonly activeImports=new Set<string>();
  constructor(private readonly db:AdminDatabase,private readonly keys:ApiKeysRepository,private readonly clients:ClientsRepository,
    private readonly credentials:SourceCredentials,private readonly policy:UpstreamPolicy,private readonly operations:SourceOperations,
    private readonly config:ConfigService,private readonly gatewayDb:DatabaseService,private readonly lifecycle:SourceLifecycle) {}
  private sourceAdmin() { return new SourceAdminService(this.db.pool,this.policy); }
  private async customer(c:PoolClient,id:string,active=false) {
    const row=(await c.query(`SELECT ${customerColumns} FROM public.clients WHERE id=$1 FOR NO KEY UPDATE`,[v.uuid(id)])).rows[0];
    if (!row) throw new NotFoundException();
    if (active && !row.active) throw new AdminActionConflict('customer_disabled');
    return row;
  }

  private async mutate<T>(adminId:string,action:string,targetType:string,run:(c:PoolClient)=>Promise<{id:string;result:T;metadata?:v.Input;replayed?:boolean}>) {
    try {
      return await auditedMutation(this.db,adminId,action,targetType,run);
    } catch(error) {
      if (error instanceof Error && /^(Source unavailable|Active assignment unavailable|Customer unavailable)$/.test(error.message)) throw new ConflictException('Resource unavailable');
      if (error instanceof Error && /^(Invalid source metadata|Invalid source expiration|Unsafe source URL|Source origin is not approved|Unsafe upstream destination|Invalid source credential)$/.test(error.message)) throw new BadRequestException();
      throw error;
    }
  }
  createCustomer(admin:string,body:unknown) {
    const b=v.object(body,['name']);const name=v.text(b.name);
    return this.mutate(admin,'customer.create','customer',async c=>{
      const id=await this.clients.create(c,name);
      return {id,result:(await c.query(`SELECT ${customerColumns} FROM public.clients WHERE id=$1`,[id])).rows[0]};
    });
  }
  async listCustomers(query:unknown) {
    const q=v.object(query,['search','active','limit','offset','includeTotal']);const f=new Filters();
    if(q.search!==undefined)f.add('name',`%${v.text(q.search)}%`,'ILIKE');
    if(q.active!==undefined)f.add('active',v.enumeration(q.active,['true','false'])==='true');
    const total=q.includeTotal===undefined ? false : v.enumeration(q.includeTotal,['true'])==='true';
    return this.list(`SELECT ${customerColumns} FROM public.clients`,f,q,undefined,total);
  }
  async getCustomer(id:string) {
    const row=(await this.db.pool.query(`SELECT ${customerColumns} FROM public.clients WHERE id=$1`,[v.uuid(id)])).rows[0];
    if (!row) throw new NotFoundException();return row;
  }
  updateCustomer(admin:string,id:string,body:unknown) {
    v.uuid(id);const b=v.object(body,['name','active']);if(!Object.keys(b).length)v.invalid();
    const name=b.name===undefined?undefined:v.text(b.name),active=b.active===undefined?undefined:v.boolean(b.active);
    return this.mutate(admin,'customer.update','customer',async c=>{
      await this.customer(c,id);
      const row=(await c.query(`UPDATE public.clients SET name=COALESCE($2,name),active=COALESCE($3,active),updated_at=now() WHERE id=$1 RETURNING ${customerColumns}`,[id,name,active])).rows[0];
      return {id,result:row,metadata:{fields:Object.keys(b),...(active===undefined?{}:{active})}};
    });
  }
  issueKey(admin:string,id:string,body:unknown) {
    v.uuid(id);const b=v.object(body,['label','expiresAt','entitlementId']);const label=b.label===undefined?null:v.text(b.label);
    const mode=this.config.get('GATEWAY_EXECUTION_MODE') ?? 'off';
    const expires=b.expiresAt===undefined?null:new Date(v.date(b.expiresAt,true));
    if (b.entitlementId!==undefined) {
      if (expires) return v.invalid();
      const entitlement=v.uuid(b.entitlementId);
      const key=this.keys.generate();
      const allowInternal=mode!=='commercial' &&
        internalGatewayAllowed({host:this.config.get('HOST'),nodeEnv:this.config.get('NODE_ENV')});
      const endpoints=this.policy.approvedEndpoints().flatMap(entry=>{
        if (entry.policy!=='PUBLIC_HTTPS' && !allowInternal) return [];
        try { return [this.policy.approve(entry.baseUrl)]; } catch { return []; }
      });
      return this.mutate(admin,'api_key.issue','api_key',async c=>{
        const {rows}=await c.query<{expires:Date}>('SELECT public.commerce_issue_restricted($1,$2,$3,$4,$5,$6,$7) AS expires',
          [id,entitlement,key.id,key.hash,label,endpoints,allowInternal]);
        return {id:key.id,result:{id:key.id,customerId:id,apiKey:key.raw,label,expiresAt:rows[0].expires,
          policy_type:'RESTRICTED',preferred_entitlement_id:entitlement,auto_switch:false,
          live_gateway_policy_enforced:mode!=='off'},metadata:{customerId:id,entitlementId:entitlement}};
      });
    }
    return this.mutate(admin,'api_key.issue','api_key',async c=>{
      await this.customer(c,id,true);const key=await this.keys.create(c,id,expires);
      await c.query('UPDATE public.api_keys SET label=$2 WHERE id=$1',[key.id,label]);
      return {id:key.id,result:{id:key.id,customerId:id,apiKey:key.raw,label,expiresAt:expires,policy_type:'UNIVERSAL',preferred_entitlement_id:null,auto_switch:true,live_gateway_policy_enforced:mode!=='off'},metadata:{customerId:id}};
    });
  }
  async listKeys(query:unknown,customerId?:string) {
    const q=v.object(query,['limit','offset','status','keyId','search',...(customerId?[]:['customerId'])]);
    if (customerId) await this.getCustomer(customerId);
    const f=new Filters();
    const customer=customerId ?? q.customerId;
    if (customer!==undefined) f.add('k.client_id',v.uuid(customer));
    if (q.keyId!==undefined) f.add('k.id',v.uuid(q.keyId));
    if (q.search!==undefined) {
      f.values.push(v.text(q.search,120));
      const term='$'+f.values.length;
      f.clauses.push(`(strpos(lower(c.name),lower(${term}))>0 OR strpos(lower(k.label),lower(${term}))>0)`);
    }
    if (q.status!==undefined) f.add(keyCondition,v.enumeration(q.status,['ACTIVE','EXPIRED','REVOKED','DISABLED']));
    const keys=await this.list(`SELECT k.id,k.client_id,k.label,k.active,k.expires_at,k.revoked_at,k.created_at,
      k.policy_type,k.preferred_entitlement_id,k.auto_switch,c.name AS customer_name,c.active AS customer_active,
      ${keyCondition} AS lifecycle_condition,public.commerce_is_package_key(k.client_id,k.id) AS package_key
      FROM public.api_keys k JOIN public.clients c ON c.id=k.client_id`,f,q,'k');
    const mode=this.config.get<string>('GATEWAY_EXECUTION_MODE') ?? 'off';
    return {...keys,data:keys.data.map(key=>({...key,gateway_mode:mode,live_gateway_policy_enforced:mode!=='off'}))};
  }
  revokeKey(admin:string,customerId:string,keyId:string,body:unknown) {
    v.uuid(customerId);v.uuid(keyId);v.object(body ?? {},[]);
    return this.mutate(admin,'api_key.revoke','api_key',async c=>{
      const row=(await c.query('UPDATE public.api_keys SET active=false,revoked_at=COALESCE(revoked_at,now()) WHERE id=$1 AND client_id=$2 RETURNING id',[keyId,customerId])).rows[0];
      if(!row)throw new NotFoundException();return {id:keyId,result:{ok:true},metadata:{customerId}};
    });
  }
  approvedEndpoints() { return {data:this.policy.approvedEndpoints()}; }
  private allowsMockDiscovery() {
    return this.config.get('GATEWAY_EXECUTION_MODE')!=='commercial' &&
      internalGatewayAllowed({host:this.config.get('HOST'),nodeEnv:this.config.get('NODE_ENV')});
  }
  importSource(admin:string,body:unknown) {
    // Preserve the exact-allowlisted legacy intake used by isolated acceptance tools.
    if (!internalGatewayAllowed({host:this.config.get('HOST'),nodeEnv:this.config.get('NODE_ENV')}))
      throw new ServiceUnavailableException();
    const input=v.source(body),id=randomUUID();
    let endpoint: string;
    let encrypted: ReturnType<SourceCredentials['encrypt']>;
    try {
      endpoint=this.policy.approve(input.baseUrl);
      encrypted=this.credentials.encrypt(input.apiKey,id);
    } catch { throw new BadRequestException('Invalid endpoint or credential'); }
    return this.mutate(admin,'source.import','source',async c=>{
      await c.query('SELECT public.source_import_unverified($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',[
        id,input.name,input.provider,endpoint,input.sourceType,input.models,input.expiresAt,input.inventoryPriority,
        encrypted.credential,encrypted.nonce,encrypted.auth_tag,encrypted.key_version,encrypted.fingerprint
      ]);
      if (input.productId || input.serviceTierId || input.supplierReference)
        await c.query('SELECT public.source_record_intake($1,$2,$3,$4)',[id,input.productId,input.serviceTierId,input.supplierReference]);
      return {id,result:{id,name:input.name,provider:input.provider,baseUrl:endpoint,sourceType:input.sourceType,
        models:input.models,expiresAt:input.expiresAt,inventoryPriority:input.inventoryPriority,
        status:'ACTIVE',verificationStatus:'IDENTITY_UNRESOLVED',preliminaryPublicInventoryEligible:false},
        metadata:{...(input.productId && {productId:input.productId}),...(input.serviceTierId && {serviceTierId:input.serviceTierId})}};
    });
  }

  async validateAndSaveSource(admin:string,body:unknown) {
    const manual=body && typeof body==='object' && ('manualPurchaseId' in body || 'procurementJobId' in body || 'itemOrdinal' in body)
      ? v.object(body,['manualPurchaseId','procurementJobId','itemOrdinal','apiKey','name','expiresAt','validationModel','inventoryPriority'])
      : undefined;
    if (manual && (manual.manualPurchaseId===undefined)===(manual.procurementJobId===undefined)) return v.invalid();
    // A manual purchase slot, or (Task 3.9) a delivered item of a stuck procurement job resolved by the Admin.
    const job=manual?.procurementJobId!==undefined;
    const purchase=manual ? {id:v.uuid(job ? manual.procurementJobId : manual.manualPurchaseId),
      ordinal:v.integer(manual.itemOrdinal,0,1,1000)} : undefined;
    const targetSql=job ? 'procurement_job_source_target' : 'procurement_manual_source_target';
    const importSql=job ? 'procurement_import_job_source' : 'procurement_import_manual_source';
    if (manual && typeof manual.itemOrdinal!=='number') return v.invalid();
    const ordinary=manual ? undefined : v.source(body,true);
    const apiKey=manual ? manual.apiKey : ordinary?.apiKey;
    if (typeof apiKey!=='string' || Buffer.byteLength(apiKey)>8192) return v.invalid();
    const id=randomUUID();
    let encrypted:ReturnType<SourceCredentials['encrypt']>;
    try { encrypted=this.credentials.encrypt(apiKey,id); }
    catch { throw new BadRequestException(); }
    const readTarget=async ():Promise<ManualSourceTarget|undefined> => {
      if (!purchase) return;
      const {rows:[row]}=await this.db.pool.query(`SELECT public.${targetSql}($1,$2,$3,$4) AS result`,
        [admin,purchase.id,purchase.ordinal,encrypted.fingerprint]).catch(manualSourceError);
      return row.result;
    };
    const target=await readTarget();
    const input=ordinary ?? v.source({apiKey,name:manual?.name,expiresAt:manual?.expiresAt,
      validationModel:manual?.validationModel,inventoryPriority:manual?.inventoryPriority,
      baseUrl:target?.baseUrl,provider:target?.provider,productId:target?.productId,
      supplierReference:target?.supplierReference,sourceType:'EXTERNAL_PURCHASED'},true);
    if ([input.baseUrl,input.name,input.provider,input.supplierReference].some(value=>value?.includes(input.apiKey)) ||
        (input.supplierReference && input.sourceType!=='EXTERNAL_PURCHASED')) throw new BadRequestException();
    if (target?.saved) return target.saved;
    if (this.activeImports.has(encrypted.fingerprint) || this.activeImports.size>=4) throw new HttpException('Validation is busy',429);
    this.activeImports.add(encrypted.fingerprint);
    try {
      await this.lifecycle.assertUnique(encrypted.fingerprint);
      const allowMock=this.allowsMockDiscovery();
      let endpoint:string;
      try { endpoint=this.policy.validationBase(input.baseUrl,allowMock); }
      catch { throw new SourceImportError('source_endpoint_rejected'); }
      const discovery=await validateSourceCandidate(this.policy,endpoint,input.apiKey,allowMock,input.validationModel);
      if (discovery.status==='MODEL_SELECTION_REQUIRED') return discovery;
      const {testedModel}=discovery;
      return await this.mutate(admin,'source.import','source',async c=>{
        if (purchase) {
          const {rows:[row]}=await c.query(`SELECT public.${importSql}(
            $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) AS outcome`,[
            admin,purchase.id,purchase.ordinal,id,input.name,endpoint,input.expiresAt,input.inventoryPriority,
            encrypted.credential,encrypted.nonce,encrypted.auth_tag,encrypted.key_version,encrypted.fingerprint,
            discovery.models,testedModel,
          ]).catch(manualSourceError);
          const {result,replayed}=row.outcome;
          return {id:result.id,result,replayed,metadata:{validation:result.validation,modelCount:discovery.models.length,
            ...(job ? {procurementJobId:purchase.id} : {manualPurchaseId:purchase.id}),itemOrdinal:purchase.ordinal}};
        }
        const {rows:[row]}=await c.query(`SELECT public.source_import_validated(
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) AS validated_at`,[
          id,input.name,input.provider,endpoint,input.sourceType,input.expiresAt,input.inventoryPriority,
          encrypted.credential,encrypted.nonce,encrypted.auth_tag,encrypted.key_version,encrypted.fingerprint,
          input.productId,input.serviceTierId,input.supplierReference,discovery.models,testedModel,
        ]);
        const validation={testedModel,validatedAt:row.validated_at};
        return {id,result:{id,status:'SAVED',validation},metadata:{validation,modelCount:discovery.models.length}};
      });
    } catch (error) {
      if (purchase && (error instanceof ConflictException || error instanceof SourceImportError && error.code==='source_already_imported')) {
        const replay=await readTarget();
        if (replay?.saved) return replay.saved;
      }
      if (error instanceof ConflictException) await this.lifecycle.assertUnique(encrypted.fingerprint);
      throw error;
    } finally { this.activeImports.delete(encrypted.fingerprint); }
  }

  async listSources(query:unknown) {
    const q=v.object(query,['name','provider','sourceType','model','status','assigned','available','expiryState','needsReview',
      'productId','serviceTierId','supplierReference','eligible','includeTotal','limit','offset']);const f=new Filters();
    const endpoints=this.policy.approvedBaseUrls();
    f.values.push(endpoints);
    if(q.name!==undefined)f.add('s.name',`%${v.text(q.name)}%`,'ILIKE');
    if(q.provider!==undefined)f.add('s.provider',v.text(q.provider));
    if(q.sourceType!==undefined)f.add('s.source_type',v.enumeration(q.sourceType,['MANUAL','EXTERNAL_PURCHASED']));
    if(q.model!==undefined)f.add('s.supported_models',[this.model(q.model)],'@>');
    if(q.status!==undefined)f.add('s.status',v.enumeration(q.status,['ACTIVE','DISABLED','EXHAUSTED','EXPIRED','INVALID']));
    if(q.assigned!==undefined)f.add('(a.id IS NOT NULL)',v.enumeration(q.assigned,['true','false'])==='true');
    if(q.available!==undefined)f.add(inventoryAvailability('s','clock.as_of'),v.enumeration(q.available,['true','false'])==='true');
    if(q.eligible!==undefined) {
      f.values.push(this.policy.approvedPublicHttps());
      f.add(`(s.id IN (SELECT source_id FROM public.admin_operations_eligible_sources($${f.values.length})))`,
        v.enumeration(q.eligible,['true','false'])==='true');
    }
    if(q.productId!==undefined)f.add("(public.source_inventory_facts(s.id,false)->>'productId')::uuid",v.uuid(q.productId));
    if(q.serviceTierId!==undefined)f.add("(public.source_inventory_facts(s.id,false)->>'tierId')::uuid",v.uuid(q.serviceTierId));
    if(q.supplierReference!==undefined)f.add("public.source_inventory_facts(s.id,false)->>'supplierReference'",v.text(q.supplierReference,160));
    const expiry=q.expiryState===undefined ? null : v.enumeration(q.expiryState,[...expiryStates]);
    const needsReview=q.needsReview===undefined ? undefined : v.enumeration(q.needsReview,['true','false'])==='true';
    const total=q.includeTotal===undefined ? false : v.enumeration(q.includeTotal,['true','false'])==='true';
    return this.operations.list({sql:`SELECT ${sourceColumns} ${sourceJoin}${f.sql()}`,values:f.values,inventoryEndpoints:endpoints},
      v.page(q),expiry,needsReview,total);
  }
  async getSource(id:string) {
    const endpoints=this.policy.approvedBaseUrls();
    return this.operations.detail({sql:`SELECT ${sourceColumns},public.source_read_import_validation(s.id) AS "importValidation"
      ${sourceJoin} WHERE s.id=$2`,
      values:[endpoints,v.uuid(id)],inventoryEndpoints:endpoints});
  }
  async fetchSourceModels(admin:string,session:string,id:string,body:unknown) {
    v.object(body ?? {},[]);
    const sourceId=v.uuid(id), attempt=randomUUID();
    if (this.activeDiscoveries>=4) throw new HttpException('Discovery is busy',429);
    this.activeDiscoveries++;
    try {
      const allowMock=this.allowsMockDiscovery();
      const endpoints=[...this.policy.approvedPublicHttps(),...(allowMock ? this.policy.approvedMockLoopback() : [])];
      const {rows:[connection]}=await this.gatewayDb.pool.query('SELECT * FROM public.source_begin_import_model_observation($1,$2,$3,$4)',
        [sourceId,attempt,session,endpoints]).catch(businessError);
      if (!connection) throw new HttpException('Wait before refreshing this Source again',429);
      let result: Awaited<ReturnType<typeof observeModels>>={outcome:'TRANSPORT_UNAVAILABLE',models:null};
      try {
        const credential=this.credentials.decrypt(connection);
        result=await observeModels(this.policy,connection.base_url,credential,allowMock,connection.validation_only);
      } catch { /* Record a sanitized failure without exposing credential or transport details. */ }
      return await this.mutate(admin,'source.models.fetch','source',async c=>{
        const args=[sourceId,connection.revision,attempt,result.outcome,result.models];
        const {rows:[finished]}=await c.query('SELECT public.source_finish_model_observation($1,$2,$3,$4,$5) AS accepted',args);
        if (!finished.accepted) throw new ConflictException('Source changed during discovery');
        const {rows:[observation]}=await c.query("SELECT public.source_inventory_facts($1,true)->'discovery' AS discovery",[sourceId]);
        const diagnosticCode=sourceDiscoveryError(result);
        return {id:sourceId,result:{...observation.discovery,...(diagnosticCode && {diagnosticCode})},
          metadata:{outcome:result.outcome,modelCount:result.models?.length ?? null}};
      });
    } finally { this.activeDiscoveries--; }
  }
  remediateSource(admin:string,id:string,body:unknown) {
    const input=v.object(body,['credentialRevisionId','reason']);
    const reason=v.enumeration(input.reason,['UNVERIFIED_DECLARATIONS']);
    const revision=v.uuid(input.credentialRevisionId);
    return this.mutate(admin,'source.onboarding.remediate','source',async client=>{
      const {rows}=await client.query('SELECT public.source_remediate_internal_onboarding($1,$2,$3) AS result',[v.uuid(id),revision,admin]);
      return {id,result:rows[0].result,replayed:!rows[0].result.created,metadata:{reason,credentialRevisionId:revision}};
    });
  }
  async discoverSourceModel(admin:string,id:string,body:unknown) {
    if (!internalGatewayAllowed({host:this.config.get('HOST'),nodeEnv:this.config.get('NODE_ENV')}) ||
      this.config.get('GATEWAY_EXECUTION_MODE')!=='internal') throw new ServiceUnavailableException();
    const allocationId=v.uuid(v.object(body,['allocationId']).allocationId);
    const sourceId=v.uuid(id);
    const {rows:[connection]}=await this.gatewayDb.pool.query('SELECT * FROM public.source_claim_internal_discovery($1,$2,$3,$4)',
      [sourceId,allocationId,admin,this.policy.approvedPublicHttps()]).catch(businessError);
    if (!connection) throw new ConflictException('Model discovery is not authorized or was already attempted');
    let outcome='TRANSPORT_UNAVAILABLE',upstreamStatus:number|null=null;
    const remaining=Number(new Date(connection.deadline))-Date.now();
    if (remaining>0) {
      try {
        const credential=this.credentials.decrypt(connection);
        const response=await this.policy.discoverModels(connection.base_url,credential,AbortSignal.timeout(Math.min(remaining,5000)),
          metadata=>{ upstreamStatus=metadata.status; });
        if (!response.ok || !response.body || !/^application\/json\b/i.test(response.headers.get('content-type') ?? '')) {
          outcome=response.ok ? 'INVALID_MODEL_LIST' : 'UPSTREAM_REJECTED';
          await response.body?.cancel();
        } else {
          outcome='INVALID_MODEL_LIST';
          const reader=response.body.getReader(),chunks:Uint8Array[]=[];
          let bytes=0;
          try {
            while (true) {
              const {done,value}=await reader.read();
              if (done) break;
              bytes+=value.byteLength;
              if (bytes>262144) throw new Error('Model list exceeds the discovery limit');
              chunks.push(value);
            }
            const data:unknown=JSON.parse(Buffer.concat(chunks).toString('utf8')).data;
            if (Array.isArray(data)) outcome=data.some(entry=>entry?.id===connection.upstream_model) ? 'MODEL_OBSERVED' : 'MODEL_NOT_LISTED';
          } finally { await reader.cancel().catch(()=>{}); }
        }
      } catch { if (outcome==='TRANSPORT_UNAVAILABLE' && upstreamStatus!==null) outcome='UPSTREAM_REJECTED'; }
    }
    const {rows}=await this.gatewayDb.pool.query('SELECT public.source_finish_internal_discovery($1,$2,$3,$4) AS result',
      [allocationId,admin,outcome,upstreamStatus]).catch(businessError);
    return rows[0].result;
  }
  disableSource(admin:string,id:string,body:unknown) {
    v.uuid(id);v.object(body ?? {},[]);
    return this.mutate(admin,'source.disable','source',async c=>{
      if (!(await c.query('SELECT id FROM public.sources WHERE id=$1',[id])).rowCount) throw new NotFoundException();
      const result=await this.sourceAdmin().disable(id,c);return {id,result};
    });
  }
  async assignments(id:string,query:unknown) {
    await this.getCustomer(id);const q=v.object(query,['limit','offset']);const f=new Filters();f.add('a.client_id',id);
    return this.list(`SELECT a.id,a.client_id,a.source_id,a.priority,a.created_at,a.created_by,a.ended_at,a.ended_by,s.name AS source_name,s.supported_models,s.status AS source_status
      FROM public.source_assignments a JOIN public.sources s ON s.id=a.source_id`,f,q,'a');
  }
  assign(admin:string,id:string,body:unknown) {
    throw new ServiceUnavailableException();
  }
  importAndAssign(admin:string,id:string,body:unknown) {
    throw new ServiceUnavailableException();
  }
  replace(admin:string,id:string,assignmentId:string,body:unknown) {
    throw new ServiceUnavailableException();
  }
  end(admin:string,id:string,assignmentId:string,body:unknown) {
    throw new ServiceUnavailableException();
  }
  private model(value:unknown) { const model=v.text(value);if(!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(model))return v.invalid();return model; }
  async usage(query:unknown,customerId?:string) {
    const q=v.object(query,['customerId','apiKeyId','sourceId','assignmentId','model','status','from','to','limit','offset']);const f=new Filters();
    if(customerId) { await this.getCustomer(customerId);f.add('r.client_id',customerId); }
    for(const [field,column] of [['customerId','client_id'],['apiKeyId','api_key_id'],['sourceId','source_id'],['assignmentId','source_assignment_id']])if(q[field]!==undefined)f.add('r.'+column,v.uuid(q[field]));
    if(q.model!==undefined)f.add('r.requested_model',this.model(q.model));
    if(q.status!==undefined)f.add('r.status',v.enumeration(q.status,['started','completed','incomplete','failed','cancelled','timeout']));
    const {from,to}=v.range(q);if(from)f.add('r.created_at',from,'>=');if(to)f.add('r.created_at',to,'<=');
    return this.list(`SELECT r.id,r.client_id,c.name AS customer_name,r.api_key_id,k.label AS api_key_label,r.source_id,s.name AS source_name,s.provider AS source_provider,
      b.entitlement_id,b.product_model_id,b.tariff_id,b.estimated_input_tokens,b.output_cap,b.reserved_units,b.actual_charge_units,b.charged_units,b.reason AS reconciliation_reason,r.billing_status,r.source_assignment_id,r.requested_model,r.endpoint,r.status,r.http_status,r.input_tokens,r.output_tokens,r.total_tokens,r.duration_ms,r.created_at,r.completed_at,
      e.execution_id,e.entitlement_id AS subscription_id,e.allocation_id,e.plan_version_id,e.outcome_reason,e.usage_state,
      e.persistence_state,e.intent_committed,e.late_evidence,e.recovery_failures,e.retry_at,e.observed_outcome,
      e.internal_real,e.credential_revision_id,e.protocol,e.upstream_model,e.reported_model,e.upstream_http_status,
      e.cached_input_tokens,e.reasoning_output_tokens,e.dispatched_at,e.request_flushed,e.protocol_issue
      FROM public.api_requests r LEFT JOIN public.request_billing b ON b.request_id=r.id JOIN public.clients c ON c.id=r.client_id JOIN public.api_keys k ON k.id=r.api_key_id LEFT JOIN public.sources s ON s.id=r.source_id
      LEFT JOIN public.subscription_execution_usage e ON e.request_id=r.id`,f,q,'r');
  }
  async audits(query:unknown) {
    const q=v.object(query,['action','adminId','actor','targetType','targetId','outcome','from','to','limit','offset','includeTotal']);
    const f=new Filters();
    for(const [field,column] of [['action','a.action'],['targetType','a.target_type'],['outcome',auditOutcome]])
      if(q[field]!==undefined)f.add(column,v.text(q[field]));
    for(const [field,column] of [['adminId','a.admin_id'],['targetId','a.target_id']])
      if(q[field]!==undefined)f.add(column,v.uuid(q[field]));
    if(q.actor!==undefined)f.add('lower(u.display_name)',v.text(q.actor).toLowerCase());
    const total=q.includeTotal!==undefined && v.enumeration(q.includeTotal,['true','false'])==='true';
    const {from,to}=total ? v.operationalRange(q) : v.range(q);
    if(from)f.add('a.created_at',from,'>=');
    if(to)f.add('a.created_at',to,total ? '<' : '<=');
    return this.list(`SELECT ${auditColumns} ${auditJoin}`,f,q,undefined,total);
  }
  async auditActors(query:unknown) {
    const q=v.object(query,['search','limit','offset']);
    const {limit,offset}=v.page(q);
    const search=q.search===undefined ? null : v.text(q.search,120);
    const {rows}=await this.db.pool.query(`SELECT u.id,u.display_name AS name FROM public.admin_users u
      WHERE ($1::text IS NULL OR strpos(lower(u.display_name),lower($1))>0)
        AND EXISTS (SELECT 1 FROM public.admin_audit_logs a WHERE a.admin_id=u.id)
      ORDER BY u.display_name,u.id LIMIT $2 OFFSET $3`,[search,limit,offset]);
    return {data:rows,limit,offset};
  }
  async auditDetail(id:string) {
    const {rows:[result]}=await this.db.pool.query(`SELECT ${auditColumns} ${auditJoin} WHERE a.id=$1`,[v.uuid(id)]);
    if(!result) throw new NotFoundException();
    return result;
  }
  private async list(sql:string,f:Filters,q:v.Input,alias?:string,includeTotal=false) {
    const filtered=sql+f.sql();
    const order=` ORDER BY ${alias?alias+'.':''}created_at DESC,${alias?alias+'.':''}id DESC`;
    const pagination=f.pagination(q);
    const bounds=v.page(q);
    if (!includeTotal) {
      return {data:(await this.db.pool.query(filtered+order+pagination,f.values)).rows,...bounds};
    }
    // Count and page share a snapshot, including for an offset past the end.
    const {rows}=await this.db.pool.query(`WITH filtered AS NOT MATERIALIZED (${filtered})
      SELECT page_rows.*, totals.result_total
      FROM (SELECT count(*) AS result_total FROM filtered) totals
      LEFT JOIN (SELECT * FROM filtered${order}${pagination}) page_rows ON true${order}`,f.values);
    return {data:rows.filter(row=>row.id!==null).map(({result_total,...row})=>row),...bounds,total:Number(rows[0].result_total)};
  }
}
