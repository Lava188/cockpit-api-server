import { lockCoverage } from '../catalog/coverage.js';
import { inventoryAvailability, inventoryState } from '../sources/inventory.js';
import { Injectable, NotFoundException, ConflictException, BadRequestException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { auditedMutation } from './mutation.js';
import { AdminDatabase } from './database.js';
import { ApiKeysRepository } from '../api-keys/api-keys.module.js';
import { ClientsRepository } from '../clients/clients.module.js';
import { SourceAdminService } from '../sources/sources.module.js';
import { SourceCredentials } from '../sources/credentials.js';
import { UpstreamPolicy } from '../sources/upstream-policy.js';
import * as v from './validation.js';
const customerColumns='id,name,active,created_at,updated_at';
const keyColumns='id,client_id,label,active,expires_at,revoked_at,created_at,policy_type,preferred_entitlement_id,auto_switch,false AS live_gateway_policy_enforced';
const sourceColumns=`s.id,s.name,s.provider,s.base_url,s.source_type,s.assignment_mode,s.supported_models,s.status,s.expires_at,s.created_at,s.updated_at,
  a.id AS assignment_id,a.client_id AS customer_id,c.name AS customer_name,
  ${inventoryState()}`;
const sourceJoin='FROM public.sources s LEFT JOIN public.source_assignments a ON a.source_id=s.id AND a.ended_at IS NULL LEFT JOIN public.clients c ON c.id=a.client_id';
class Filters {
  values:unknown[]=[];
  clauses:string[]=[];
  add(column:string,value:unknown,op='=') { this.values.push(value); this.clauses.push(`${column} ${op} $${this.values.length}`); }
  sql() { return this.clauses.length ? ' WHERE '+this.clauses.join(' AND ') : ''; }
  pagination(q:v.Input) { const p=v.page(q);this.values.push(p.limit,p.offset);return ` LIMIT $${this.values.length-1} OFFSET $${this.values.length}`; }
}
@Injectable()
export class AdminManagement {
  constructor(private readonly db:AdminDatabase,private readonly keys:ApiKeysRepository,private readonly clients:ClientsRepository,
    private readonly credentials:SourceCredentials,private readonly policy:UpstreamPolicy) {}
  private sourceAdmin() { return new SourceAdminService(this.db.pool,this.credentials,this.policy); }
  private async customer(c:PoolClient,id:string,active=false) {
    const row=(await c.query(`SELECT ${customerColumns} FROM public.clients WHERE id=$1 FOR NO KEY UPDATE`,[v.uuid(id)])).rows[0];
    if (!row) throw new NotFoundException();
    if (active && !row.active) throw new ConflictException('Customer disabled');
    return row;
  }
  private async assignment(c:PoolClient,customerId:string,id:string) {
    const row=(await c.query('SELECT id FROM public.source_assignments WHERE id=$1 AND client_id=$2 AND ended_at IS NULL FOR UPDATE',[v.uuid(id),v.uuid(customerId)])).rows[0];
    if (!row) throw new NotFoundException();
    return row;
  }
  private async mutate<T>(adminId:string,action:string,targetType:string,run:(c:PoolClient)=>Promise<{id:string;result:T;metadata?:v.Input}>) {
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
    const q=v.object(query,['search','active','limit','offset']);const f=new Filters();
    if(q.search!==undefined)f.add('name',`%${v.text(q.search)}%`,'ILIKE');
    if(q.active!==undefined)f.add('active',v.enumeration(q.active,['true','false'])==='true');
    return this.list(`SELECT ${customerColumns} FROM public.clients`,f,q);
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
    v.uuid(id);const b=v.object(body,['label','expiresAt']);const label=b.label===undefined?null:v.text(b.label);
    const expires=b.expiresAt===undefined?null:new Date(v.date(b.expiresAt,true));
    return this.mutate(admin,'api_key.issue','api_key',async c=>{
      await this.customer(c,id,true);const key=await this.keys.create(c,id,expires);
      await c.query('UPDATE public.api_keys SET label=$2 WHERE id=$1',[key.id,label]);
      return {id:key.id,result:{id:key.id,customerId:id,apiKey:key.raw,label,expiresAt:expires,policy_type:'UNIVERSAL',preferred_entitlement_id:null,auto_switch:true,live_gateway_policy_enforced:false},metadata:{customerId:id}};
    });
  }
  async listKeys(id:string,query:unknown) {
    await this.getCustomer(id);const q=v.object(query,['limit','offset']);const f=new Filters();f.add('client_id',id);
    return this.list(`SELECT ${keyColumns} FROM public.api_keys`,f,q);
  }
  revokeKey(admin:string,customerId:string,keyId:string,body:unknown) {
    v.uuid(customerId);v.uuid(keyId);v.object(body ?? {},[]);
    return this.mutate(admin,'api_key.revoke','api_key',async c=>{
      const row=(await c.query('UPDATE public.api_keys SET active=false,revoked_at=COALESCE(revoked_at,now()) WHERE id=$1 AND client_id=$2 RETURNING id',[keyId,customerId])).rows[0];
      if(!row)throw new NotFoundException();return {id:keyId,result:{ok:true},metadata:{customerId}};
    });
  }
  approvedEndpoints() { return {data:this.policy.approvedEndpoints()}; }
  importSource(admin:string,body:unknown) {
    const input=v.source(body);this.approve(input.baseUrl);
    return this.mutate(admin,'source.import','source',async c=>{
      const source=await this.sourceAdmin().importSource(input,input.apiKey,c);
      return {id:source.id,result:source};
    });
  }
  private approve(base:string) { try { this.policy.approve(base); } catch { throw new BadRequestException(); } }
  async listSources(query:unknown) {
    const q=v.object(query,['name','provider','sourceType','model','status','assigned','available','limit','offset']);const f=new Filters();
    f.values.push(this.policy.approvedBaseUrls());
    if(q.name!==undefined)f.add('s.name',`%${v.text(q.name)}%`,'ILIKE');
    if(q.provider!==undefined)f.add('s.provider',v.text(q.provider));
    if(q.sourceType!==undefined)f.add('s.source_type',v.enumeration(q.sourceType,['MANUAL','EXTERNAL_PURCHASED']));
    if(q.model!==undefined)f.add('s.supported_models',[this.model(q.model)],'@>');
    if(q.status!==undefined)f.add('s.status',v.enumeration(q.status,['ACTIVE','DISABLED','EXHAUSTED','EXPIRED','INVALID']));
    if(q.assigned!==undefined)f.add('(a.id IS NOT NULL)',v.enumeration(q.assigned,['true','false'])==='true');
    if(q.available!==undefined)f.add(inventoryAvailability(),v.enumeration(q.available,['true','false'])==='true');
    return this.list(`SELECT ${sourceColumns} ${sourceJoin}`,f,q,'s');
  }
  async getSource(id:string) {
    const row=(await this.db.pool.query(`SELECT ${sourceColumns} ${sourceJoin} WHERE s.id=$2`,[this.policy.approvedBaseUrls(),v.uuid(id)])).rows[0];
    if(!row)throw new NotFoundException();return row;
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
    v.uuid(id);const b=v.object(body,['sourceId','priority']);const sourceId=v.uuid(b.sourceId),priority=v.priority(b.priority);
    return this.mutate(admin,'source.assign','assignment',async c=>{
      await this.customer(c,id,true);const result=await this.sourceAdmin().assign(id,sourceId,priority,`admin:${admin}`,c);
      return {id:result.id,result,metadata:{customerId:id,sourceId,priority}};
    });
  }
  importAndAssign(admin:string,id:string,body:unknown) {
    v.uuid(id);const input=v.source(body,true);this.approve(input.baseUrl);
    return this.mutate(admin,'source.import_and_assign','assignment',async c=>{
      await this.customer(c,id,true);
      const source=await this.sourceAdmin().importSource(input,input.apiKey,c);
      const result=await this.sourceAdmin().assign(id,source.id,input.priority,`admin:${admin}`,c);
      return {id:result.id,result:{sourceId:source.id,assignmentId:result.id},metadata:{customerId:id,sourceId:source.id}};
    });
  }
  replace(admin:string,id:string,assignmentId:string,body:unknown) {
    v.uuid(id);v.uuid(assignmentId);const b=v.object(body,['sourceId','priority']);const sourceId=v.uuid(b.sourceId),priority=v.priority(b.priority);
    return this.mutate(admin,'source.replace','assignment',async c=>{
      await lockCoverage(c);await this.customer(c,id,true);await this.assignment(c,id,assignmentId);
      const result=await this.sourceAdmin().replace(assignmentId,sourceId,priority,`admin:${admin}`,c);
      return {id:result.id,result,metadata:{customerId:id,sourceId,previousAssignmentId:assignmentId}};
    });
  }
  end(admin:string,id:string,assignmentId:string,body:unknown) {
    v.uuid(id);v.uuid(assignmentId);v.object(body ?? {},[]);
    return this.mutate(admin,'source.end','assignment',async c=>{
      await lockCoverage(c);await this.assignment(c,id,assignmentId);const result=await this.sourceAdmin().end(assignmentId,`admin:${admin}`,c);
      return {id:assignmentId,result,metadata:{customerId:id}};
    });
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
      b.entitlement_id,b.product_model_id,b.tariff_id,b.estimated_input_tokens,b.output_cap,b.reserved_units,b.actual_charge_units,b.charged_units,b.reason AS reconciliation_reason,r.billing_status,r.source_assignment_id,r.requested_model,r.endpoint,r.status,r.http_status,r.input_tokens,r.output_tokens,r.total_tokens,r.duration_ms,r.created_at,r.completed_at
      FROM public.api_requests r LEFT JOIN public.request_billing b ON b.request_id=r.id JOIN public.clients c ON c.id=r.client_id JOIN public.api_keys k ON k.id=r.api_key_id LEFT JOIN public.sources s ON s.id=r.source_id`,f,q,'r');
  }
  async audits(query:unknown) {
    const q=v.object(query,['action','adminId','targetType','targetId','from','to','limit','offset']);const f=new Filters();
    for(const [field,column] of [['action','action'],['targetType','target_type']])if(q[field]!==undefined)f.add(column,v.text(q[field]));
    for(const [field,column] of [['adminId','admin_id'],['targetId','target_id']])if(q[field]!==undefined)f.add(column,v.uuid(q[field]));
    const {from,to}=v.range(q);if(from)f.add('created_at',from,'>=');if(to)f.add('created_at',to,'<=');
    return this.list('SELECT id,admin_id,action,target_type,target_id,metadata,created_at FROM public.admin_audit_logs',f,q);
  }
  private async list(sql:string,f:Filters,q:v.Input,alias?:string) {
    const suffix=f.sql()+` ORDER BY ${alias?alias+'.':''}created_at DESC,${alias?alias+'.':''}id DESC`+f.pagination(q);
    return {data:(await this.db.pool.query(sql+suffix,f.values)).rows,...v.page(q)};
  }
}
