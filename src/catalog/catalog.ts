import { Injectable, NotFoundException } from '@nestjs/common';
import type { Pool } from 'pg';
import { AdminDatabase } from '../admin/database.js';
import { auditedMutation } from '../admin/mutation.js';
import * as v from '../admin/validation.js';
import { UpstreamPolicy } from '../sources/upstream-policy.js';
import { lockCoverage } from './coverage.js';
import { exactInteger } from './credit.js';
import { modelIdentifier } from './selection.js';

type Queryable=Pick<Pool,'query'>;

export async function one(db: Queryable, sql: string, args: unknown[]) {
  const {rows}=await db.query(sql,args);
  if (!rows.length) throw new NotFoundException();
  return rows[0];
}

export async function page(db: Queryable, sql: string, args: unknown[], query: unknown) {
  const bounds=v.page(v.object(query,['limit','offset']));
  const {rows}=await db.query(sql+` LIMIT $${args.length+1} OFFSET $${args.length+2}`,[...args,bounds.limit,bounds.offset]);
  return {data:rows,...bounds};
}

function code(value: unknown) {
  const name=v.text(value,64);
  if (!/^[A-Z0-9][A-Z0-9_-]*$/.test(name)) return v.invalid();
  return name;
}

function optional<T>(value: unknown, validate: (input:unknown)=>T) {
  return value===undefined ? null : validate(value);
}

function patch(value: unknown, fields: string[]) {
  const body=v.object(value,fields);
  if (!Object.keys(body).length) return v.invalid();
  return body;
}

const operationStatus=(value: unknown)=>v.enumeration(value,['ACTIVE','DISABLED']);
const description=(value: unknown)=>value===null || value===undefined ? null : v.text(value,2000);

const rightsSummary=`SELECT coalesce(jsonb_agg(jsonb_build_object(
  'productModelId',m.id,'publicModelId',m.public_model_id,'tariffId',t.id,'tariffVersion',t.version,
  'inputRateUnits',t.input_rate_units::text,'outputRateUnits',t.output_rate_units::text
) ORDER BY m.public_model_id),'[]'::jsonb)
FROM public.plan_version_models r JOIN public.product_models m ON m.id=r.product_model_id
JOIN public.model_tariffs t ON t.id=r.tariff_id WHERE r.plan_version_id=pv.id`;

@Injectable()
export class CatalogManagement {
  constructor(private readonly db: AdminDatabase, private readonly policy: UpstreamPolicy) {}

  private product(id: string) {
    return one(this.db.pool,'SELECT * FROM public.products WHERE id=$1',[v.uuid(id)]);
  }
  getProduct(id: string) { return this.product(id); }
  listProducts(query: unknown) {
    return page(this.db.pool,'SELECT * FROM public.products ORDER BY created_at DESC,id DESC',[],query);
  }

  createProduct(actor: string, input: unknown) {
    const b=v.object(input,['code','name','description','status']);
    const params=[code(b.code),v.text(b.name),description(b.description),optional(b.status,operationStatus) ?? 'ACTIVE'];
    return auditedMutation(this.db,actor,'PRODUCT_CREATE','product',async c=>{
      const row=await one(c,'INSERT INTO public.products(code,name,description,status) VALUES($1,$2,$3,$4) RETURNING *',params);
      return {id:row.id,result:row};
    });
  }

  updateProduct(actor: string, id: string, input: unknown) {
    const b=patch(input,['name','description','status']);
    const params=[v.uuid(id),optional(b.name,v.text),Object.hasOwn(b,'description'),description(b.description),optional(b.status,operationStatus)];
    return auditedMutation(this.db,actor,'PRODUCT_UPDATE','product',async c=>{
      await lockCoverage(c);
      const row=await one(c,`UPDATE public.products SET name=coalesce($2,name),
        description=CASE WHEN $3 THEN $4 ELSE description END,status=coalesce($5,status),updated_at=clock_timestamp()
        WHERE id=$1 RETURNING *`,params);
      return {id,result:row,metadata:{fields:Object.keys(b)}};
    });
  }

  private model(product: string, id: string) {
    return one(this.db.pool,'SELECT * FROM public.product_models WHERE product_id=$1 AND id=$2',[v.uuid(product),v.uuid(id)]);
  }
  async listModels(product: string, query: unknown) {
    await this.product(product);
    return page(this.db.pool,'SELECT * FROM public.product_models WHERE product_id=$1 ORDER BY created_at DESC,id DESC',[product],query);
  }

  createModel(actor: string, product: string, input: unknown) {
    const b=v.object(input,['publicModelId','protocol','status']);
    const params=[v.uuid(product),modelIdentifier(b.publicModelId),v.enumeration(b.protocol,['OPENAI_RESPONSES']),
      optional(b.status,operationStatus) ?? 'ACTIVE'];
    return auditedMutation(this.db,actor,'PRODUCT_MODEL_CREATE','product_model',async c=>{
      const row=await one(c,'INSERT INTO public.product_models(product_id,public_model_id,protocol,status) VALUES($1,$2,$3,$4) RETURNING *',params);
      return {id:row.id,result:row,metadata:{productId:product}};
    });
  }

  updateModel(actor: string, product: string, id: string, input: unknown) {
    const b=v.object(input,['status']);
    const params=[v.uuid(product),v.uuid(id),operationStatus(b.status)];
    return auditedMutation(this.db,actor,'PRODUCT_MODEL_UPDATE','product_model',async c=>{
      await lockCoverage(c);
      const row=await one(c,`UPDATE public.product_models SET status=$3,updated_at=clock_timestamp()
        WHERE product_id=$1 AND id=$2 RETURNING *`,params);
      return {id,result:row,metadata:{productId:product,status:b.status}};
    });
  }

  async listMappings(source: string, query: unknown) {
    await one(this.db.pool,'SELECT id FROM public.sources WHERE id=$1',[v.uuid(source)]);
    return page(this.db.pool,`SELECT m.*,pm.public_model_id FROM public.source_model_mappings m
      JOIN public.product_models pm ON pm.id=m.product_model_id
      WHERE m.source_id=$1 ORDER BY m.created_at DESC,m.product_model_id DESC`,[source],query);
  }

  createMapping(actor: string, source: string, input: unknown) {
    const b=v.object(input,['productModelId','upstreamModelId']);
    return this.mapping(actor,v.uuid(source),v.uuid(b.productModelId),modelIdentifier(b.upstreamModelId),true,true);
  }

  updateMapping(actor: string, source: string, model: string, input: unknown) {
    const b=patch(input,['upstreamModelId','active']);
    return this.mapping(actor,v.uuid(source),v.uuid(model),optional(b.upstreamModelId,modelIdentifier),optional(b.active,v.boolean),false);
  }

  private mapping(actor: string, source: string, model: string, upstream: string | null, active: boolean | null, create: boolean) {
    return auditedMutation(this.db,actor,create ? 'SOURCE_MODEL_MAPPING_CREATE' : 'SOURCE_MODEL_MAPPING_UPDATE','source',async c=>{
      await c.query('SELECT public.catalog_set_mapping($1,$2,$3,$4,$5,$6)',[
        source,model,upstream,active,create,this.policy.approvedBaseUrls()
      ]);
      const row=await one(c,'SELECT * FROM public.source_model_mappings WHERE source_id=$1 AND product_model_id=$2',[source,model]);
      return {id:source,result:row,metadata:{productModelId:model,active:row.active}};
    });
  }

  async listTariffs(product: string, model: string, query: unknown) {
    await this.model(product,model);
    return page(this.db.pool,'SELECT * FROM public.model_tariffs WHERE product_model_id=$1 ORDER BY version DESC',[model],query);
  }

  createTariff(actor: string, product: string, model: string, input: unknown) {
    const b=v.object(input,['version','inputRateUnits','outputRateUnits']);
    const args=[v.uuid(product),v.uuid(model),v.integer(b.version,0,1,2147483647),
      exactInteger(b.inputRateUnits).toString(),exactInteger(b.outputRateUnits).toString()];
    if (!args[2]) return v.invalid();
    return auditedMutation(this.db,actor,'MODEL_TARIFF_CREATE','model_tariff',async c=>{
      const row=await one(c,`INSERT INTO public.model_tariffs(product_model_id,version,input_rate_units,output_rate_units)
        SELECT id,$3,$4,$5 FROM public.product_models WHERE product_id=$1 AND id=$2 RETURNING *`,args);
      return {id:row.id,result:row,metadata:{productModelId:model,version:row.version}};
    });
  }

  getPlan(id: string) {
    return one(this.db.pool,`SELECT p.*,CASE WHEN p.status='ACTIVE' AND product.status='ACTIVE' THEN pv.id END AS current_version_id
      FROM public.plans p JOIN public.products product ON product.id=p.product_id
      LEFT JOIN public.plan_versions pv ON pv.plan_id=p.id AND pv.publication_status='PUBLISHED' WHERE p.id=$1`,[v.uuid(id)]);
  }

  async listPlans(product: string, query: unknown) {
    await this.product(product);
    return page(this.db.pool,`SELECT p.*,CASE WHEN p.status='ACTIVE' AND product.status='ACTIVE' THEN pv.id END AS current_version_id
      FROM public.plans p JOIN public.products product ON product.id=p.product_id
      LEFT JOIN public.plan_versions pv ON pv.plan_id=p.id AND pv.publication_status='PUBLISHED'
      WHERE p.product_id=$1 ORDER BY p.created_at DESC,p.id DESC`,[product],query);
  }

  createPlan(actor: string, product: string, input: unknown) {
    const b=v.object(input,['code','name']);
    const params=[v.uuid(product),code(b.code),v.text(b.name)];
    return auditedMutation(this.db,actor,'PLAN_CREATE','plan',async c=>{
      const row=await one(c,'INSERT INTO public.plans(product_id,code,name) VALUES($1,$2,$3) RETURNING *',params);
      return {id:row.id,result:row,metadata:{productId:product}};
    });
  }

  updatePlan(actor: string, id: string, input: unknown) {
    const b=patch(input,['name','status']);
    const params=[v.uuid(id),optional(b.name,v.text),optional(b.status,value=>v.enumeration(value,['ACTIVE','RETIRED']))];
    return auditedMutation(this.db,actor,'PLAN_UPDATE','plan',async c=>{
      const row=await one(c,`UPDATE public.plans SET name=coalesce($2,name),status=coalesce($3,status),updated_at=clock_timestamp()
        WHERE id=$1 RETURNING *`,params);
      return {id,result:row,metadata:{fields:Object.keys(b)}};
    });
  }

  private version(db: Queryable, plan: string, id: string) {
    return one(db,`SELECT pv.*,(${rightsSummary}) AS model_rights
      FROM public.plan_versions pv WHERE pv.plan_id=$1 AND pv.id=$2 AND pv.publication_status<>'DRAFT'`,[v.uuid(plan),v.uuid(id)]);
  }
  getVersion(plan: string, id: string) { return this.version(this.db.pool,plan,id); }
  async listVersions(plan: string, query: unknown) {
    await this.getPlan(plan);
    return page(this.db.pool,`SELECT * FROM public.plan_versions
      WHERE plan_id=$1 AND publication_status<>'DRAFT' ORDER BY version DESC`,[plan],query);
  }

  publishVersion(actor: string, plan: string, input: unknown) {
    const b=v.object(input,['creditUnits','durationSeconds','priceAmount','currency','modelRights']);
    const credit=exactInteger(b.creditUnits,1n).toString(),price=exactInteger(b.priceAmount).toString();
    const duration=v.integer(b.durationSeconds,0,1,315360000);
    const currency=v.enumeration(b.currency,['XTR']);
    if (!duration || !Array.isArray(b.modelRights) || !b.modelRights.length || b.modelRights.length>200) return v.invalid();
    const rights=b.modelRights.map(item=>{
      const r=v.object(item,['productModelId','tariffId']);
      return {model:v.uuid(r.productModelId).toLowerCase(),tariff:v.uuid(r.tariffId)};
    });
    if (new Set(rights.map(r=>r.model)).size!==rights.length) return v.invalid();
    const params=[v.uuid(plan),credit,duration,price,currency,rights.map(r=>r.model),rights.map(r=>r.tariff)];
    return auditedMutation(this.db,actor,'PLAN_VERSION_PUBLISH','plan_version',async c=>{
      const {id}=await one(c,'SELECT public.catalog_publish_plan($1,$2,$3,$4,$5,$6,$7) AS id',params);
      return {id,result:await this.version(c,plan,id),metadata:{planId:plan,modelCount:rights.length}};
    });
  }

  retireVersion(actor: string, plan: string, id: string, input: unknown) {
    v.object(input ?? {},[]);
    return auditedMutation(this.db,actor,'PLAN_VERSION_RETIRE','plan_version',async c=>{
      const {changed}=await one(c,'SELECT public.catalog_retire_version($1,$2) AS changed',[v.uuid(plan),v.uuid(id)]);
      return {id,result:await this.version(c,plan,id),metadata:{planId:plan},replayed:!changed};
    });
  }
}
