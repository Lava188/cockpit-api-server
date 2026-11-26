import { reservationEstimate } from '../billing/contract.js';
import { Inject, Injectable } from '@nestjs/common';
import { UpstreamPolicy } from '../sources/upstream-policy.js';
import { AdminDatabase } from '../admin/database.js';
import * as v from '../admin/validation.js';
import { chargeUnits, exactInteger, MAX_CREDIT_UNITS, type TokenCounts } from './credit.js';

type SelectionCost = {requiredUnits: bigint | string} | {tokens: TokenCounts; safetyMarginBps?: number};
export interface PackageSelectionInput {
  customerId: string;
  apiKeyId: string;
  publicModelId: string;
  cost: SelectionCost;
}

interface Candidate {
  key_valid: boolean;
  model_valid: boolean;
  entitlement_id: string | null;
  plan_version_id: string;
  product_id: string;
  product_model_id: string;
  tariff_id: string;
  input_rate_units: string;
  output_rate_units: string;
  available_units: string;
  source_id: string;
  assignment_id: string;
  upstream_model_id: string;
}

export function modelIdentifier(value: unknown): string {
  const model=v.text(value,200);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(model)) return v.invalid();
  return model;
}

@Injectable()
export class PackageSelectionService {
  constructor(@Inject(AdminDatabase) private readonly db: Pick<AdminDatabase,'pool'>, private readonly policy: UpstreamPolicy) {}

  async select(input: PackageSelectionInput) {
    const customer=v.uuid(input.customerId);
    const key=v.uuid(input.apiKeyId);
    const model=modelIdentifier(input.publicModelId);
    const fixed='requiredUnits' in input.cost ? exactInteger(input.cost.requiredUnits,1n) : undefined;
    const tokens='tokens' in input.cost ? {
      inputTokens:exactInteger(input.cost.tokens.inputTokens),outputTokens:exactInteger(input.cost.tokens.outputTokens)
    } : undefined;

    const {rows}=await this.db.pool.query<Candidate>(`
      WITH identity AS (
        SELECT k.client_id,k.preferred_entitlement_id,k.auto_switch
        FROM public.api_keys k JOIN public.clients c ON c.id=k.client_id
        WHERE c.id=$1 AND k.id=$2 AND c.active AND k.active AND k.revoked_at IS NULL
          AND (k.expires_at IS NULL OR k.expires_at>statement_timestamp())
      ), model AS (
        SELECT m.id,m.product_id FROM public.product_models m JOIN public.products p ON p.id=m.product_id
        WHERE m.public_model_id=$3 AND m.status='ACTIVE' AND p.status='ACTIVE'
      ), candidates AS (
        SELECT e.id AS entitlement_id,e.plan_version_id,m.product_id,m.id AS product_model_id,r.tariff_id,
          t.input_rate_units,t.output_rate_units,e.balance_units-e.reserved_units AS available_units,
          s.source_id,s.assignment_id,s.upstream_model_id,
          e.expires_at,e.created_at,e.id=i.preferred_entitlement_id AS preferred
        FROM identity i CROSS JOIN model m
        JOIN public.entitlements e ON e.client_id=i.client_id AND (i.auto_switch OR e.id=i.preferred_entitlement_id)
        JOIN public.plan_version_models r ON r.plan_version_id=e.plan_version_id AND r.product_model_id=m.id
        JOIN public.model_tariffs t ON t.id=r.tariff_id
        JOIN LATERAL (
          SELECT src.source_id,src.assignment_id,src.upstream_model_id
          FROM public.catalog_eligible_sources(i.client_id,statement_timestamp(),$5) src
          WHERE src.product_model_id=m.id
          ORDER BY CASE src.source_type WHEN 'MANUAL' THEN 0 ELSE 1 END,
            src.priority,src.assignment_created_at,src.assignment_id
          LIMIT 1
        ) s ON true
        WHERE e.status='ACTIVE' AND statement_timestamp()>=e.starts_at AND statement_timestamp()<e.expires_at
          AND e.balance_units-e.reserved_units>=coalesce($4::bigint,1)
      )
      SELECT EXISTS (SELECT 1 FROM identity) AS key_valid, EXISTS (SELECT 1 FROM model) AS model_valid, c.*
      FROM (SELECT 1) anchor LEFT JOIN candidates c ON true
      ORDER BY c.preferred DESC NULLS LAST,c.expires_at,c.created_at,c.entitlement_id
    `,[customer,key,model,fixed?.toString(),this.policy.approvedBaseUrls()]);
    if (!rows[0].key_valid) return {ok:false,reason:'KEY_INELIGIBLE'} as const;
    if (!rows[0].model_valid) return {ok:false,reason:'MODEL_UNAVAILABLE'} as const;

    for (const candidate of rows) {
      if (!candidate.entitlement_id) break;
      const estimate=tokens ? ('tokens' in input.cost && input.cost.safetyMarginBps!==undefined
        ? reservationEstimate(tokens.inputTokens,tokens.outputTokens,candidate.input_rate_units,candidate.output_rate_units,input.cost.safetyMarginBps)
        : chargeUnits(tokens,{inputRateUnits:candidate.input_rate_units,outputRateUnits:candidate.output_rate_units})) : fixed!;
      const requiredUnits=estimate===0n ? 1n : estimate;
      if (requiredUnits>MAX_CREDIT_UNITS || requiredUnits>BigInt(candidate.available_units)) continue;
      return {ok:true,entitlementId:candidate.entitlement_id,planVersionId:candidate.plan_version_id,
        productId:candidate.product_id,productModelId:candidate.product_model_id,tariffId:candidate.tariff_id,
        sourceId:candidate.source_id,assignmentId:candidate.assignment_id,upstreamModelId:candidate.upstream_model_id,
        requiredUnits:requiredUnits.toString()} as const;
    }
    return {ok:false,reason:'NO_ELIGIBLE_PACKAGE'} as const;
  }
}
