import { BadRequestException, ConflictException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { internalGatewayAllowed } from '../config.js';
import { DatabaseService } from '../database/database.module.js';
import { SourceCredentials } from '../sources/credentials.js';
import { DuplicateSourceError, SourceImportError, validateSourceCandidate } from '../sources/import-validation.js';
import { UpstreamPolicy } from '../sources/upstream-policy.js';
import { AdminDatabase } from './database.js';
import { auditedMutation, businessError } from './mutation.js';
import * as v from './validation.js';

function version(value:unknown) {
  if (typeof value!=='string' || !/^\d{1,10}:[0-9a-f-]{36}$/.test(value)) return v.invalid();
  return value;
}

function model(value:unknown) {
  if (value===undefined) return undefined;
  if (typeof value!=='string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}(?![\s\S])/.test(value)) return v.invalid();
  return value;
}

function metadata(input:v.Input) {
  const fields:v.Input={};
  if (input.name!==undefined) fields.name=v.text(input.name);
  if (input.supplierReference!==undefined) fields.supplierReference=input.supplierReference===null ? null : v.text(input.supplierReference,160);
  if (input.sourceType!==undefined) fields.sourceType=v.enumeration(input.sourceType,['MANUAL','EXTERNAL_PURCHASED']);
  if (input.expiresAt!==undefined) fields.expiresAt=input.expiresAt===null ? null : v.date(input.expiresAt,true);
  for (const key of ['productId','serviceTierId']) {
    if (input[key]!==undefined) fields[key]=input[key]===null ? null : v.uuid(input[key]);
  }
  return fields;
}

@Injectable()
export class SourceLifecycle {
  private readonly active=new Set<string>();
  constructor(private readonly db:AdminDatabase,private readonly runtime:DatabaseService,
    private readonly credentials:SourceCredentials,private readonly policy:UpstreamPolicy,private readonly config:ConfigService) {}

  private allowMock() {
    return this.config.get('GATEWAY_EXECUTION_MODE')!=='commercial' &&
      internalGatewayAllowed({host:this.config.get('HOST'),nodeEnv:this.config.get('NODE_ENV')});
  }

  private canAttemptRevalidation(endpoint:string) {
    try {
      this.policy.validationBase(endpoint,this.allowMock());
      return true;
    } catch { return false; }
  }

  async assertUnique(fingerprint:string, excluded?:string) {
    const {rows:[row]}=await this.db.pool.query(`SELECT match.source,s.base_url
      FROM (SELECT public.source_find_duplicate($1,$2) AS source) match
      LEFT JOIN public.sources s ON s.id=(match.source->>'id')::uuid`,[fingerprint,excluded ?? null]);
    if (row.source) throw new DuplicateSourceError({...row.source,canEnable:row.source.canEnable && this.canAttemptRevalidation(row.base_url)});
  }

  async read(id:string) {
    const {rows:[row]}=await this.db.pool.query(`SELECT base_url,public.source_lifecycle_read(id) AS facts,
      public.source_can_restore_allocated(id,$2) AS can_restore FROM public.sources WHERE id=$1`,
      [v.uuid(id),this.policy.approvedPublicHttps()]);
    if (!row?.facts) throw new NotFoundException();
    if (!row.facts.enableBlocker && !this.canAttemptRevalidation(row.base_url)) row.facts.enableBlocker='ENDPOINT_UNSAFE';
    return {...row.facts,canRestoreAllocated:row.can_restore};
  }

  edit(actor:string,session:string,id:string,body:unknown) {
    const input=v.object(body,['version','name','supplierReference','sourceType','expiresAt','productId','serviceTierId',
      'baseUrl','apiKey','validationModel']);
    const sourceId=v.uuid(id),expected=version(input.version),fields=metadata(input);
    if (input.baseUrl!==undefined || input.apiKey!==undefined) {
      if (input.apiKey!==undefined && (typeof input.apiKey!=='string' || Buffer.byteLength(input.apiKey)>8192)) return v.invalid();
      return this.validate(actor,session,sourceId,expected,fields,false,model(input.validationModel),
        input.baseUrl===undefined ? undefined : v.text(input.baseUrl,2048),input.apiKey as string | undefined);
    }
    if (input.validationModel!==undefined || !Object.keys(fields).length) return v.invalid();
    return auditedMutation(this.db,actor,'source.edit','source',async client=>{
      await client.query('SELECT public.source_edit_metadata($1,$2,$3)',[sourceId,expected,fields]);
      return {id:sourceId,result:{id:sourceId,status:'SAVED'},metadata:{fields:Object.keys(fields)}};
    });
  }

  enable(actor:string,session:string,id:string,body:unknown) {
    const input=v.object(body,['version','validationModel']);
    return this.validate(actor,session,v.uuid(id),version(input.version),{},true,model(input.validationModel));
  }

  restoreAllocated(actor:string,id:string,body:unknown) {
    const sourceId=v.uuid(id),expected=version(v.object(body,['version']).version);
    return auditedMutation(this.db,actor,'source.restore','source',async client=>{
      await client.query('SELECT public.source_restore_allocated($1,$2,$3)',[sourceId,expected,this.policy.approvedPublicHttps()]);
      return {id:sourceId,result:{id:sourceId,status:'SAVED'}};
    });
  }

  remove(actor:string,id:string,body:unknown) {
    const sourceId=v.uuid(id),expected=version(v.object(body,['version']).version);
    return auditedMutation(this.db,actor,'source.delete','source',async client=>{
      await client.query('SELECT public.source_delete_disposable($1,$2)',[sourceId,expected]);
      return {id:sourceId,result:{id:sourceId}};
    });
  }

  private async validate(actor:string,session:string,id:string,expected:string,fields:v.Input,enabling:boolean,
    requested?:string,baseUrl?:string,apiKey?:string) {
    if (this.active.has(id) || this.active.size>=4) throw new HttpException('Validation is busy',429);
    this.active.add(id);
    try {
      const {rows:[connection]}=await this.runtime.pool.query('SELECT * FROM public.source_lifecycle_connection($1,$2,$3,$4)',
        [id,expected,session,enabling]).catch(businessError);
      if (!connection) throw new NotFoundException();
      const allowMock=this.allowMock();
      let endpoint:string;
      try { endpoint=this.policy.validationBase(baseUrl ?? connection.base_url,allowMock); }
      catch { throw new SourceImportError('source_endpoint_rejected'); }
      let raw:string,encrypted:ReturnType<SourceCredentials['encrypt']> | undefined;
      try {
        raw=apiKey ?? this.credentials.decrypt(connection);
        if (!enabling) encrypted=this.credentials.encrypt(raw,id);
      } catch { throw new SourceImportError('source_credential_rejected'); }
      if (endpoint.includes(raw) || Object.values(fields).some(value=>typeof value==='string' && value.includes(raw)))
        throw new BadRequestException();
      if (encrypted) await this.assertUnique(encrypted.fingerprint,id);
      const tested=await validateSourceCandidate(this.policy,endpoint,raw,allowMock,requested,
        apiKey===undefined && endpoint===connection.base_url ? connection.tested_model : undefined);
      if (tested.status==='MODEL_SELECTION_REQUIRED') return tested;
      try {
        return await auditedMutation(this.db,actor,enabling ? 'source.enable' : 'source.edit','source',async client=>{
          const {rows:[row]}=await client.query(`SELECT public.source_finish_lifecycle_validation(
            $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS validated_at`,
            [id,expected,enabling,fields,endpoint,encrypted?.credential,encrypted?.nonce,encrypted?.auth_tag,
              encrypted?.key_version,encrypted?.fingerprint,tested.models,tested.testedModel]);
          const validation={testedModel:tested.testedModel,validatedAt:row.validated_at};
          return {id,result:{id,status:'SAVED',validation},metadata:{validation,fields:Object.keys(fields)}};
        });
      } catch (error) {
        if (encrypted && error instanceof ConflictException) await this.assertUnique(encrypted.fingerprint,id);
        throw error;
      }
    } finally { this.active.delete(id); }
  }
}
