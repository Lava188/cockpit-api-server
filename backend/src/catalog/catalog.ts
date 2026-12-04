import { randomUUID } from 'node:crypto';
import { ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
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

// Keep accepted legacy codes addressable while ordinary creation uses names.
function catalogCode(value: unknown) {
  return value===undefined ? randomUUID().toUpperCase() : code(value);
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

type ListFilter = readonly [field: string, predicate: (parameter: string) => string, validate: (value: unknown) => string];
const searchFilter: ListFilter = ['search', p =>
  `(code ILIKE ${p} ESCAPE '!' OR name ILIKE ${p} ESCAPE '!' OR description ILIKE ${p} ESCAPE '!')`,
  value => {
    const search=v.text(value,200);
    if (search.includes('\0')) return v.invalid();
    return '%' + search.replace(/[!%_]/g,'!$&') + '%';
  }];
const statusFilter: ListFilter = ['status', p => `status=${p}`, operationStatus];

function catalogPage(db: Queryable, select: string, where: string[], args: unknown[], query: unknown,
  filters: ListFilter[] = [], order = 'created_at DESC,id DESC') {
  const input=v.object(query,['limit','offset','includeTotal',...filters.map(([field])=>field)]);
  const bounds=v.page(input);
  const includeTotal=input.includeTotal === undefined ? false : v.enumeration(input.includeTotal,['true']) === 'true';
  for (const [field,predicate,validate] of filters) {
    if (input[field] === undefined) continue;
    args.push(validate(input[field]));
    where.push(predicate(`$${args.length}`));
  }
  const filtered=select+(where.length ? ' WHERE '+where.join(' AND ') : '');
  if (!includeTotal) return page(db,`${filtered} ORDER BY ${order}`,args,bounds);
  const slice=`LIMIT $${args.length+1} OFFSET $${args.length+2}`;
  // A single snapshot keeps counts and rows consistent, including offsets beyond the last row.
  return db.query(`WITH filtered AS NOT MATERIALIZED (${filtered})
    SELECT page_rows.*, totals.result_total
    FROM (SELECT count(*) AS result_total FROM filtered) totals
    LEFT JOIN (SELECT * FROM filtered ORDER BY ${order} ${slice}) page_rows ON true
    ORDER BY ${order}`,[...args,bounds.limit,bounds.offset]).then(({rows})=>({
    data:rows.filter(row=>row.id!==null).map(({result_total,...row})=>row),
    ...bounds,
    total:Number(rows[0].result_total),
  }));
}

function duration(value: unknown) {
  return v.integer(value,0,1,315360000) || v.invalid();
}

function tierRequirements(value: unknown) {
  const input=v.object(value,['requiredCapabilities','usageAllowanceRef','resetPolicyRef']);
  const requirements: v.Input={};
  for (const key of ['usageAllowanceRef','resetPolicyRef']) {
    if (input[key]!==undefined) requirements[key]=v.text(input[key],160);
  }
  const capabilities=input.requiredCapabilities;
  if (capabilities!==undefined) {
    if (!Array.isArray(capabilities) || capabilities.length>32 || new Set(capabilities).size!==capabilities.length
      || capabilities.some(item=>typeof item!=='string' || !/^[a-z][a-z0-9_.-]{0,63}$/.test(item))) return v.invalid();
    requirements.requiredCapabilities=capabilities;
  }
  return JSON.stringify(requirements);
}

const rightsSummary=`SELECT coalesce(jsonb_agg(jsonb_build_object(
  'productModelId',m.id,'publicModelId',m.public_model_id,'tariffId',t.id,'tariffVersion',t.version,
  'inputRateUnits',t.input_rate_units::text,'outputRateUnits',t.output_rate_units::text
) ORDER BY m.public_model_id),'[]'::jsonb)
FROM public.plan_version_models r JOIN public.product_models m ON m.id=r.product_model_id
LEFT JOIN public.model_tariffs t ON t.id=r.tariff_id WHERE r.plan_version_id=pv.id`;

const planSummary=(includePublication=false)=>`SELECT p.*,${includePublication
  ? 'pv.id AS published_version_id,pv.version AS published_version,pv.currency AS published_currency,' : ''}
  CASE WHEN p.commercial_kind='SUBSCRIPTION' AND p.status='ACTIVE'
  AND product.status='ACTIVE' AND category.status='ACTIVE' AND tier.status='ACTIVE'
  AND public.subscription_models_available(pv.id,p.product_id) THEN pv.id END AS current_version_id
  FROM public.plans p JOIN public.products product ON product.id=p.product_id
  LEFT JOIN public.categories category ON category.id=product.category_id
  LEFT JOIN public.service_tiers tier ON tier.id=p.service_tier_id
  LEFT JOIN public.plan_versions pv ON pv.plan_id=p.id AND pv.publication_status='PUBLISHED'`;

@Injectable()
export class CatalogManagement {
  constructor(private readonly db: AdminDatabase, private readonly policy: UpstreamPolicy) {}

  getCategory(id: string) {
    return one(this.db.pool,'SELECT * FROM public.categories WHERE id=$1',[v.uuid(id)]);
  }
  listCategories(query: unknown) {
    return catalogPage(this.db.pool,'SELECT * FROM public.categories',[],[],query,[searchFilter,statusFilter]);
  }
  createCategory(actor: string, input: unknown) {
    const b=v.object(input,['code','name','description','status']);
    const args=[optional(b.code,code),v.text(b.name),description(b.description),optional(b.status,operationStatus) ?? 'ACTIVE'];
    return auditedMutation(this.db,actor,'CATEGORY_CREATE','category',async c=>{
      const row=await one(c,'INSERT INTO public.categories(code,name,description,status) VALUES($1,$2,$3,$4) RETURNING *',args);
      return {id:row.id,result:row};
    });
  }
  updateCategory(actor: string, id: string, input: unknown) {
    const b=patch(input,['name','description','status']);
    const args=[v.uuid(id),optional(b.name,v.text),Object.hasOwn(b,'description'),description(b.description),optional(b.status,operationStatus)];
    return auditedMutation(this.db,actor,'CATEGORY_UPDATE','category',async c=>{
      await lockCoverage(c);
      const row=await one(c,`UPDATE public.categories SET name=coalesce($2,name),description=CASE WHEN $3 THEN $4 ELSE description END,
        status=coalesce($5,status),updated_at=clock_timestamp() WHERE id=$1 RETURNING *`,args);
      return {id,result:row,metadata:{fields:Object.keys(b)}};
    });
  }

  private product(id: string) {
    return one(this.db.pool,'SELECT * FROM public.products WHERE id=$1',[v.uuid(id)]);
  }
  getProduct(id: string) { return this.product(id); }
  listProducts(query: unknown) {
    return catalogPage(this.db.pool,'SELECT * FROM public.products',[],[],query,[searchFilter,statusFilter,
      ['categoryId',p=>`category_id=${p}`,v.uuid]]);
  }

  createProduct(actor: string, input: unknown) {
    const b=v.object(input,['categoryId','code','name','description','status']);
    const params=[v.uuid(b.categoryId),optional(b.code,code),v.text(b.name),description(b.description),optional(b.status,operationStatus) ?? 'ACTIVE'];
    return auditedMutation(this.db,actor,'PRODUCT_CREATE','product',async c=>{
      const {id}=await one(c,'SELECT public.subscription_create_product($1,$2,$3,$4,$5) AS id',params);
      return {id,result:await one(c,'SELECT * FROM public.products WHERE id=$1',[id])};
    });
  }

  updateProduct(actor: string, id: string, input: unknown) {
    const b=patch(input,['categoryId','name','description','status']);
    const params=[v.uuid(id),optional(b.name,v.text),Object.hasOwn(b,'description'),description(b.description),
      optional(b.status,operationStatus),optional(b.categoryId,v.uuid)];
    return auditedMutation(this.db,actor,'PRODUCT_UPDATE','product',async c=>{
      await lockCoverage(c);
      const row=await one(c,`UPDATE public.products SET name=coalesce($2,name),
        description=CASE WHEN $3 THEN $4 ELSE description END,status=coalesce($5,status),
        category_id=coalesce($6,category_id),updated_at=clock_timestamp()
        WHERE id=$1 RETURNING *`,params);
      return {id,result:row,metadata:{fields:Object.keys(b)}};
    });
  }

  getTier(product: string, id: string) {
    return one(this.db.pool,'SELECT * FROM public.service_tiers WHERE product_id=$1 AND id=$2',[v.uuid(product),v.uuid(id)]);
  }
  async listTiers(product: string, query: unknown) {
    await this.product(product);
    return catalogPage(this.db.pool,'SELECT * FROM public.service_tiers',['product_id=$1'],[product],query,[statusFilter,searchFilter]);
  }
  createTier(actor: string, product: string, input: unknown) {
    const b=v.object(input,['code','name','description','requirements']);
    const args=[v.uuid(product),optional(b.code,code),v.text(b.name),description(b.description),tierRequirements(b.requirements===undefined ? {} : b.requirements)];
    return auditedMutation(this.db,actor,'SERVICE_TIER_CREATE','service_tier',async c=>{
      const {id}=await one(c,'SELECT public.subscription_create_tier($1,$2,$3,$4,$5) AS id',args);
      return {id,result:await one(c,'SELECT * FROM public.service_tiers WHERE id=$1',[id]),metadata:{productId:product}};
    });
  }
  updateTier(actor: string, product: string, id: string, input: unknown) {
    const b=patch(input,['name','description','status','requirements']);
    const args=[v.uuid(product),v.uuid(id),optional(b.name,v.text),Object.hasOwn(b,'description'),description(b.description),
      optional(b.status,operationStatus),optional(b.requirements,tierRequirements)];
    return auditedMutation(this.db,actor,'SERVICE_TIER_UPDATE','service_tier',async c=>{
      await lockCoverage(c);
      const row=await one(c,`UPDATE public.service_tiers SET name=coalesce($3,name),description=CASE WHEN $4 THEN $5 ELSE description END,
        status=coalesce($6,status),requirements=coalesce($7,requirements),updated_at=clock_timestamp()
        WHERE product_id=$1 AND id=$2 RETURNING *`,args);
      return {id,result:row,metadata:{productId:product,fields:Object.keys(b)}};
    });
  }

  private model(product: string, id: string) {
    return one(this.db.pool,'SELECT * FROM public.product_models WHERE product_id=$1 AND id=$2',[v.uuid(product),v.uuid(id)]);
  }
  async listModels(product: string, query: unknown) {
    await this.product(product);
    return catalogPage(this.db.pool,'SELECT * FROM public.product_models',['product_id=$1'],[product],query,[statusFilter]);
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
    throw new ServiceUnavailableException();
  }

  updateMapping(actor: string, source: string, model: string, input: unknown) {
    throw new ServiceUnavailableException();
  }

  private mapping(actor: string, source: string, model: string, upstream: string | null, active: boolean | null, create: boolean) {
    throw new ServiceUnavailableException();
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
    return one(this.db.pool,`${planSummary(true)} WHERE p.id=$1`,[v.uuid(id)]);
  }

  async listPlans(product: string, query: unknown) {
    await this.product(product);
    const input=v.object(query,['limit','offset','includeTotal','serviceTierId','status','commercialKind','code','search']);
    // Preserve the legacy plan projection unless the caller opts into the dashboard read.
    return catalogPage(this.db.pool,planSummary(input.includeTotal==='true'),['p.product_id=$1'],[product],input,[
      ['search',p=>`p.name ILIKE ${p} ESCAPE '!'`,searchFilter[2]],
      ['code',p=>`p.code=${p}`,code],
      ['serviceTierId',p=>`p.service_tier_id=${p}`,v.uuid],
      ['status',p=>`p.status=${p}`,value=>v.enumeration(value,['ACTIVE','RETIRED'])],
      ['commercialKind',p=>`p.commercial_kind=${p}`,value=>v.enumeration(value,['SUBSCRIPTION','LEGACY_CREDIT'])],
    ]);
  }

  createPlan(actor: string, product: string, input: unknown) {
    const b=v.object(input,['serviceTierId','durationSeconds','code','name']);
    const params=[v.uuid(product),v.uuid(b.serviceTierId),catalogCode(b.code),v.text(b.name),duration(b.durationSeconds)];
    return auditedMutation(this.db,actor,'PLAN_CREATE','plan',async c=>{
      const {id}=await one(c,'SELECT public.subscription_create_plan($1,$2,$3,$4,$5) AS id',params);
      return {id,result:await one(c,'SELECT * FROM public.plans WHERE id=$1',[id]),metadata:{productId:product}};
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
    return catalogPage(this.db.pool,`SELECT pv.*,(${rightsSummary}) AS model_rights FROM public.plan_versions pv`,
      ['pv.plan_id=$1',"pv.publication_status<>'DRAFT'"],[plan],query,[],'version DESC');
  }

  publishVersion(actor: string, plan: string, input: unknown) {
    const b=v.object(input,['serviceTierId','durationSeconds','priceAmount','currency','modelRights','modelAccessPolicy','initialOnly']);
    const initialOnly=b.initialOnly===undefined ? false : v.boolean(b.initialOnly);
    const price=exactInteger(b.priceAmount).toString();
    const currency=v.enumeration(b.currency,['XTR']);
    const modelAccessPolicy=b.modelAccessPolicy===undefined
      ? (b.modelRights===undefined ? 'INHERIT_SOURCE' : 'EXPLICIT_MODEL_RIGHTS')
      : v.enumeration(b.modelAccessPolicy,['INHERIT_SOURCE','EXPLICIT_MODEL_RIGHTS']);
    let rights: string[] | null=null;
    if (modelAccessPolicy==='EXPLICIT_MODEL_RIGHTS') {
      if (!Array.isArray(b.modelRights) || !b.modelRights.length || b.modelRights.length>200) return v.invalid();
      rights=b.modelRights.map(item=>v.uuid(v.object(item,['productModelId']).productModelId).toLowerCase());
      if (new Set(rights).size!==rights.length) return v.invalid();
    } else if (b.modelRights!==undefined) return v.invalid();
    const params=[v.uuid(plan),v.uuid(b.serviceTierId),duration(b.durationSeconds),price,currency,rights];
    return auditedMutation(this.db,actor,'PLAN_VERSION_PUBLISH','plan_version',async c=>{
      if (initialOnly) {
        // Take the publication function's transaction lock before reading version history.
        // A concurrent publisher cannot slip between the check and the write.
        await c.query('SELECT pg_catalog.pg_advisory_xact_lock(725190133)');
        const {rows:[history]}=await c.query('SELECT EXISTS (SELECT 1 FROM public.plan_versions WHERE plan_id=$1) AS exists',[params[0]]);
        if (history.exists) throw new ConflictException('Plan already has version history');
      }
      const {id}=await one(c,'SELECT public.subscription_publish_plan($1,$2,$3,$4,$5,$6) AS id',params);
      return {id,result:await this.version(c,plan,id),metadata:{planId:plan,modelAccessPolicy,modelCount:rights?.length ?? 0}};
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
