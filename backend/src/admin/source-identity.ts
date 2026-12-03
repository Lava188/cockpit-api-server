import { Body, Controller, Get, HttpCode, Injectable, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { UpstreamPolicy } from '../sources/upstream-policy.js';
import { evaluateSourceCompatibility } from '../sources/compatibility.js';
import { AdminGuard, AdminTransportGuard, type AdminRequest } from './auth.js';
import { AdminDatabase } from './database.js';
import { auditedMutation, businessError } from './mutation.js';
import * as v from './validation.js';

const slug=/^[a-z][a-z0-9_-]{0,39}$/;
const resource=/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const allowanceReference=/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/;
const model=/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/;
const capability=/^[a-z][a-z0-9_.-]{0,63}$/;
const evidenceKinds=['IDENTITY','INDEPENDENCE','PRODUCT_TIER','MODEL_MAPPINGS','RESPONSES_PROTOCOL','AGENT_CAPABILITY','ALLOWANCE_RESET','SOURCE_VALIDITY','COMMERCIAL_AUTHORIZATION'];

function matches(value: unknown, pattern: RegExp): string {
  if (typeof value!=='string' || !pattern.test(value)) return v.invalid();
  return value;
}

function array<T>(value:unknown, min:number, max:number, validate:(item:unknown)=>T): T[] {
  if (!Array.isArray(value) || value.length<min || value.length>max) return v.invalid();
  return value.map(validate);
}

function optionalReference(value:unknown) {
  return value===undefined ? null : matches(value,allowanceReference);
}

@Injectable()
export class SourceIdentityManagement {
  constructor(private readonly db:AdminDatabase, private readonly endpointPolicy:UpstreamPolicy) {}

  associate(actor:string, id:string, input:unknown) {
    const sourceId=v.uuid(id);
    const b=v.object(input,['provider','realm','scopeType','accountExternalId','resourceExternalId','adapter','adapterVersion']);
    if (typeof b.adapterVersion!=='number') return v.invalid();
    const params=[sourceId,matches(b.provider,slug),matches(b.realm,slug),
      v.enumeration(b.scopeType,['ACCOUNT','ORGANIZATION','PROJECT','RESOURCE']),
      matches(b.accountExternalId,resource),matches(b.resourceExternalId,resource),matches(b.adapter,slug),
      v.integer(b.adapterVersion,0,1,1000000),actor];
    return auditedMutation(this.db,actor,'source.identity.associate','source',async c=>{
      const row=(await c.query<{result:{outcome:string;allowanceId:string;disputedAllowanceId?:string|null}}>(
        'SELECT public.source_associate_identity($1,$2,$3,$4,$5,$6,$7,$8,$9) AS result',params)).rows[0].result;
      return {id:sourceId,result:row,replayed:row.outcome==='EXISTING',metadata:{outcome:row.outcome,allowanceId:row.allowanceId,
        ...(row.disputedAllowanceId ? {disputedAllowanceId:row.disputedAllowanceId} : {})}};
    });
  }

  submitProfile(actor:string, id:string, input:unknown) {
    const sourceId=v.uuid(id);
    const b=v.object(input,['productId','planVersionIds','capabilities','usageAllowanceRef','resetPolicyRef','validUntil','mappings']);
    const mappings=array(b.mappings===undefined ? [] : b.mappings,0,200,value=>{
      const mapping=v.object(value,['productModelId','upstreamModelId','protocol']);
      v.enumeration(mapping.protocol,['OPENAI_RESPONSES']);
      return {id:v.uuid(mapping.productModelId),upstream:matches(mapping.upstreamModelId,model)};
    });
    const params=[sourceId,v.uuid(b.productId),array(b.planVersionIds,1,32,v.uuid),
      array(b.capabilities,0,32,item=>matches(item,capability)),optionalReference(b.usageAllowanceRef),
      optionalReference(b.resetPolicyRef),v.date(b.validUntil),mappings.map(m=>m.id),mappings.map(m=>m.upstream),actor];
    return auditedMutation(this.db,actor,'source.profile.declare','source_profile',async c=>{
      const profileId=(await c.query<{id:string}>(
        'SELECT public.source_submit_profile($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS id',params)).rows[0].id;
      return {id:profileId,result:{id:profileId,sourceId,status:'DECLARED'},metadata:{sourceId}};
    });
  }

  submitEvidence(actor:string, id:string, profile:string, input:unknown) {
    const sourceId=v.uuid(id),profileId=v.uuid(profile);
    const b=v.object(input,['kind','method','digest','observedAt','validUntil']);
    const kind=v.enumeration(b.kind,evidenceKinds);
    const params=[sourceId,profileId,kind,v.enumeration(b.method,['OWNER_REVIEW','SYNTHETIC_FIXTURE']),
      matches(b.digest,/^[a-f0-9]{64}$/),v.date(b.observedAt),v.date(b.validUntil),actor];
    return auditedMutation(this.db,actor,'source.evidence.submit','source_evidence',async c=>{
      const evidenceId=(await c.query<{id:string}>(
        'SELECT public.source_submit_evidence($1,$2,$3,$4,$5,$6,$7,$8) AS id',params)).rows[0].id;
      return {id:evidenceId,result:{id:evidenceId,profileId,kind,status:'DECLARED'},metadata:{sourceId,profileId,kind}};
    });
  }

  review(actor:string, id:string, profile:string, input:unknown) {
    const sourceId=v.uuid(id),profileId=v.uuid(profile);
    const b=v.object(input,['verdict','reason']);
    const verdict=v.enumeration(b.verdict,['APPROVED','SCOPE_REVIEWED','REJECTED']);
    const reason=v.enumeration(b.reason,verdict==='REJECTED' ? ['CONFLICT','INSUFFICIENT_EVIDENCE','INCORRECT_DECLARATION'] : ['REVIEWED']);
    return auditedMutation(this.db,actor,'source.profile.review','source_profile',async c=>{
      await c.query('SELECT public.source_review_profile($1,$2,$3,$4,$5)',[sourceId,profileId,verdict,reason,actor]);
      return {id:profileId,result:{id:profileId,sourceId,verdict,reason},metadata:{sourceId,verdict,reason}};
    });
  }

  async history(id:string, query:unknown) {
    const sourceId=v.uuid(id),{limit,offset}=v.page(v.object(query,['limit','offset']));
    try {
      return (await this.db.pool.query('SELECT public.source_profile_history($1,$2,$3) AS result',[sourceId,limit,offset])).rows[0].result;
    } catch(error) { businessError(error); }
  }

  async preview(id:string, version:string, query:unknown) {
    const sourceId=v.uuid(id),planVersionId=v.uuid(version);
    v.object(query,[]);
    const endpoints=this.endpointPolicy.approvedBaseUrls();
    try {
      const {validityOrder,...safe}=await this.db.transaction(c=>evaluateSourceCompatibility(c,sourceId,planVersionId,endpoints));
      return safe;
    } catch(error) { businessError(error); }
  }
}

@Controller('admin/sources/:sourceId')
@UseGuards(AdminTransportGuard,AdminGuard)
export class SourceIdentityController {
  constructor(private readonly service:SourceIdentityManagement) {}

  @Post('identity') @HttpCode(200)
  associate(@Req() request:AdminRequest,@Param('sourceId') id:string,@Body() input:unknown) {
    return this.service.associate(request.admin.id,id,input);
  }

  @Post('profiles')
  submitProfile(@Req() request:AdminRequest,@Param('sourceId') id:string,@Body() input:unknown) {
    return this.service.submitProfile(request.admin.id,id,input);
  }

  @Post('profiles/:profileId/evidence')
  submitEvidence(@Req() request:AdminRequest,@Param('sourceId') id:string,@Param('profileId') profile:string,@Body() input:unknown) {
    return this.service.submitEvidence(request.admin.id,id,profile,input);
  }

  @Post('profiles/:profileId/review') @HttpCode(200)
  review(@Req() request:AdminRequest,@Param('sourceId') id:string,@Param('profileId') profile:string,@Body() input:unknown) {
    return this.service.review(request.admin.id,id,profile,input);
  }

  @Get('profiles')
  history(@Param('sourceId') id:string,@Query() query:unknown) { return this.service.history(id,query); }

  @Get('compatibility/:planVersionId')
  preview(@Param('sourceId') id:string,@Param('planVersionId') version:string,@Query() query:unknown) {
    return this.service.preview(id,version,query);
  }
}
