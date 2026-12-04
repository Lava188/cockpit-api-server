import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Pool, PoolClient } from 'pg';
import { AdminDatabase } from '../admin/database.js';
import { AdminActionConflict, auditedMutation, businessError } from '../admin/mutation.js';
import * as v from '../admin/validation.js';
import { one, page } from './catalog.js';
import { UpstreamPolicy } from '../sources/upstream-policy.js';
import { adjustmentUnits } from './credit.js';

const lifecycle=`public.admin_subscription_lifecycle(e.status,e.revoked_at,e.expires_at,
  e.commercial_kind='LEGACY_CREDIT' AND e.balance_units=0,statement_timestamp())`;
const relationshipColumns=`c.name AS customer_name,c.active AS customer_active,p.name AS product_name,pl.name AS plan_name,
  pv.tier_snapshot->>'name' AS tier_name,public.commerce_subscription_allocation(e.client_id,e.id) AS allocation`;
const entitlementJoins=`FROM public.entitlements e JOIN public.plan_versions pv ON pv.id=e.plan_version_id
  JOIN public.clients c ON c.id=e.client_id JOIN public.products p ON p.id=pv.product_id
  JOIN public.plans pl ON pl.id=pv.plan_id`;

const summary=`e.id,e.client_id,e.plan_version_id,e.commercial_kind,e.status,e.starts_at,e.expires_at,e.activated_at,e.revoked_at,
  e.commercial_kind='LEGACY_CREDIT' AS credit_applicable,
  CASE WHEN e.commercial_kind='SUBSCRIPTION' AND e.grant_actor IS NULL THEN 'ALLOCATED'
       WHEN e.commercial_kind='SUBSCRIPTION' THEN 'NOT_IMPLEMENTED' END AS source_allocation_status,
  CASE WHEN e.commercial_kind='LEGACY_CREDIT' THEN e.balance_units END AS balance_units,
  CASE WHEN e.commercial_kind='LEGACY_CREDIT' THEN e.reserved_units END AS reserved_units,
  CASE WHEN e.commercial_kind='LEGACY_CREDIT' THEN e.balance_units-e.reserved_units END AS available_units,
  pv.duration_seconds,pv.service_tier_id,pv.model_access_policy,pv.currency,e.grant_reference,e.created_at,
  ${lifecycle} AS lifecycle_condition,
  CASE WHEN e.commercial_kind='SUBSCRIPTION' THEN NULL
       WHEN e.status<>'ACTIVE' OR statement_timestamp()<e.starts_at OR e.expires_at<=statement_timestamp() THEN 'INELIGIBLE'
       WHEN e.balance_units=0 THEN 'NO_CREDIT'
       WHEN e.reserved_units=e.balance_units THEN 'FULLY_RESERVED'
       ELSE 'AVAILABLE' END AS credit_availability`;

@Injectable()
export class EntitlementManagement {
  constructor(private readonly db: AdminDatabase, private readonly policy: UpstreamPolicy, private readonly config: ConfigService) {}

  private detail(db: Pick<Pool,'query'>, client: string, entitlement: string) {
    return one(db,`SELECT ${summary},${relationshipColumns},pv.product_id,pv.plan_id,pv.version,pv.credit_units,pv.tier_snapshot,pv.price_amount,(
        SELECT coalesce(jsonb_agg(jsonb_build_object(
          'productModelId',m.id,'publicModelId',m.public_model_id,'tariffId',r.tariff_id,
          'hasSourceCoverage',CASE WHEN e.commercial_kind='LEGACY_CREDIT' THEN EXISTS (
            SELECT 1 FROM public.catalog_eligible_sources(e.client_id,statement_timestamp(),$3) s
            WHERE s.product_model_id=m.id
          ) END
        ) ORDER BY m.public_model_id),'[]'::jsonb)
        FROM public.plan_version_models r JOIN public.product_models m ON m.id=r.product_model_id
        WHERE r.plan_version_id=pv.id
      ) AS model_rights
      ${entitlementJoins}
      WHERE e.client_id=$1 AND e.id=$2`,[v.uuid(client),v.uuid(entitlement),this.policy.approvedBaseUrls()]);
  }

  get(client: string, entitlement: string) { return this.detail(this.db.pool,client,entitlement); }

  async list(query: unknown, client?: string) {
    const input=v.object(query,['limit','offset','productId','tierId','search','lifecycle','validAt','expiringSoon',...(client?[]:['customerId'])]);
    if (client) await one(this.db.pool,'SELECT id FROM public.clients WHERE id=$1',[v.uuid(client)]);
    const bounds=v.page(input);
    const filters: string[]=[];
    const args: unknown[]=[];
    const add=(predicate:(param:string)=>string,value:unknown)=>{
      args.push(value);
      filters.push(predicate('$'+args.length));
    };
    const customer=client ?? input.customerId;
    if (customer!==undefined) add(p=>`e.client_id=${p}`,v.uuid(customer));
    if (input.productId!==undefined) add(p=>`pv.product_id=${p}`,v.uuid(input.productId));
    if (input.tierId!==undefined) add(p=>`pv.service_tier_id=${p}`,v.uuid(input.tierId));
    if (input.search!==undefined) add(p=>`(strpos(lower(c.name),lower(${p}))>0 OR
      strpos(lower(pl.name),lower(${p}))>0 OR strpos(lower(p.name),lower(${p}))>0)`,v.text(input.search,120));
    if (input.expiringSoon!==undefined) {
      v.enumeration(input.expiringSoon,['true']);
      filters.push(`e.commercial_kind='SUBSCRIPTION' AND e.status='ACTIVE' AND e.revoked_at IS NULL
        AND e.starts_at<=statement_timestamp() AND e.expires_at>statement_timestamp()
        AND e.expires_at<=statement_timestamp()+interval '7 days'`);
    }
    if (input.lifecycle!==undefined) add(p=>`${lifecycle}=${p}`,
      v.enumeration(input.lifecycle,['ACTIVE','PENDING_ACTIVATION','REVOKED','EXPIRED','EXHAUSTED']));
    if (input.validAt!==undefined) add(p=>`e.starts_at<=${p} AND e.expires_at>${p}
      AND (e.revoked_at IS NULL OR e.revoked_at>${p})`,v.date(input.validAt));
    const where=filters.length ? ' WHERE '+filters.join(' AND ') : '';
    return page(this.db.pool,`SELECT ${summary},${relationshipColumns},pv.product_id,pv.plan_id,pv.version,pv.price_amount
      ${entitlementJoins}${where} ORDER BY e.created_at DESC,e.id DESC`,args,bounds);
  }

  async ledger(client: string, entitlement: string, query: unknown) {
    await one(this.db.pool,'SELECT id FROM public.entitlements WHERE client_id=$1 AND id=$2',[v.uuid(client),v.uuid(entitlement)]);
    return page(this.db.pool,`SELECT * FROM public.credit_ledger WHERE entitlement_id=$1 ORDER BY entry_no DESC`,[entitlement],query);
  }

  grant(actor: string, client: string, input: unknown) {
    throw new ServiceUnavailableException();
  }

  revoke(actor: string, client: string, entitlement: string, input: unknown) {
    const b=v.object(input,['reason']);
    const args=[v.uuid(client),v.uuid(entitlement),v.text(b.reason,300),actor];
    return this.mutate(async c=>{
      await c.query('SELECT public.catalog_revoke($1,$2,$3,$4)',args);
      return this.detail(c,client,entitlement);
    });
  }

  adjust(actor: string, client: string, entitlement: string, input: unknown) {
    const b=v.object(input,['operationReference','deltaUnits','reason']);
    const args=[v.uuid(client),v.uuid(entitlement),v.text(b.operationReference,128),adjustmentUnits(b.deltaUnits).toString(),
      v.text(b.reason,300),actor];
    return this.mutate(async c=>{
      const {id}=await one(c,'SELECT public.catalog_adjust($1,$2,$3,$4,$5,$6) AS id',args);
      return one(c,'SELECT * FROM public.credit_ledger WHERE id=$1',[id]);
    });
  }

  updatePolicy(actor: string, client: string, key: string, input: unknown) {
    const b=v.object(input,['policyType','preferredEntitlementId','autoSwitch']);
    const type=v.enumeration(b.policyType,['UNIVERSAL','RESTRICTED']);
    const preferred=b.preferredEntitlementId==null ? null : v.uuid(b.preferredEntitlementId);
    const auto=v.boolean(b.autoSwitch);
    if ((type==='RESTRICTED' && auto) || (!auto && !preferred)) return v.invalid();
    const args=[v.uuid(client),v.uuid(key),type,preferred,auto];
    return auditedMutation(this.db,actor,'API_KEY_POLICY_UPDATE','api_key',async c=>{
      await one(c,'SELECT id FROM public.api_keys WHERE client_id=$1 AND id=$2 FOR UPDATE',[client,key]);
      if (preferred && !(await c.query('SELECT id FROM public.entitlements WHERE client_id=$1 AND id=$2',[client,preferred])).rowCount) {
        throw new AdminActionConflict('entitlement_outside_customer');
      }
      const row=await one(c,`UPDATE public.api_keys SET policy_type=$3,preferred_entitlement_id=$4,auto_switch=$5
        WHERE client_id=$1 AND id=$2
        RETURNING id,client_id,policy_type,preferred_entitlement_id,auto_switch`,args);
      return {id:key,result:{...row,live_gateway_policy_enforced:(this.config.get('GATEWAY_EXECUTION_MODE') ?? 'off')!=='off'},metadata:{customerId:client,policyType:type,preferredEntitlementId:preferred,autoSwitch:auto}};
    });
  }

  private async mutate<T>(run: (c:PoolClient)=>Promise<T>) {
    try { return await this.db.transaction(run); }
    catch (error) { businessError(error); }
  }
}
