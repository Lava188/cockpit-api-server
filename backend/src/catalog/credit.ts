import type { Pool } from 'pg';
import * as v from '../admin/validation.js';

export const MICROCREDITS_PER_CREDIT = 1_000_000n;
export const TOKENS_PER_RATE_UNIT = 1_000_000n;
export const MAX_CREDIT_UNITS = 9_223_372_036_854_775_807n;
const MIN_BIGINT = -MAX_CREDIT_UNITS - 1n;

export function exactInteger(value: unknown, min=0n): bigint {
  if (typeof value === 'string' && /^-?\d{1,19}$/.test(value)) value=BigInt(value);
  if (typeof value !== 'bigint' || value<min || value>MAX_CREDIT_UNITS) return v.invalid();
  return value;
}

export function adjustmentUnits(value: unknown) {
  const units=exactInteger(value,MIN_BIGINT);
  if (units===0n) return v.invalid();
  return units;
}

export interface TokenCounts { inputTokens: bigint | string; outputTokens: bigint | string }
export interface TariffRates { inputRateUnits: bigint | string; outputRateUnits: bigint | string }

export function chargeUnits(tokens: TokenCounts, rates: TariffRates): bigint {
  const numerator=exactInteger(tokens.inputTokens)*exactInteger(rates.inputRateUnits)
    +exactInteger(tokens.outputTokens)*exactInteger(rates.outputRateUnits);
  return (numerator+TOKENS_PER_RATE_UNIT-1n)/TOKENS_PER_RATE_UNIT;
}

export function calculateCharge(tokens: TokenCounts, rates: TariffRates): bigint {
  return exactInteger(chargeUnits(tokens,rates));
}

export interface CreditReservation {
  id: string;
  entitlement_id: string;
  plan_version_id: string;
  product_model_id: string;
  tariff_id: string;
  request_reference: string;
  reserved_units: string;
  settled_units: string | null;
  status: 'HELD' | 'SETTLED' | 'RELEASED';
  created_at: Date;
  settled_at: Date | null;
  released_at: Date | null;
}

/** Internal operations require a trusted connection. Neither application pool can execute them in Task 1.3. */
export class CreditEngine {
  constructor(private readonly pool: Pick<Pool,'query'>) {}

  reserveCredit(entitlementId: string, reference: string, productModelId: string, tariffId: string, requiredUnits: bigint | string) {
    return this.mutate('SELECT * FROM public.catalog_reserve($1,$2,$3,$4,$5)',[
      v.uuid(entitlementId),v.text(reference,128),v.uuid(productModelId),v.uuid(tariffId),exactInteger(requiredUnits,1n).toString()
    ]);
  }

  settleReservation(reference: string, chargedUnits: bigint | string) {
    return this.mutate('SELECT * FROM public.catalog_finish_reservation($1,$2,$3)',[
      v.text(reference,128),'SETTLED',exactInteger(chargedUnits).toString()
    ]);
  }

  releaseReservation(reference: string) {
    return this.mutate('SELECT * FROM public.catalog_finish_reservation($1,$2,$3)',[v.text(reference,128),'RELEASED',null]);
  }

  private async mutate(sql: string, params: (string | null)[]) {
    return (await this.pool.query<CreditReservation>(sql,params)).rows[0];
  }

  async checkLiveConsistency(entitlementId: string) {
    return (await this.pool.query<{linkage_matches:boolean; billing_states_match:boolean}>(`
      SELECT NOT EXISTS(SELECT 1 FROM public.api_requests a LEFT JOIN public.request_billing b ON b.request_id=a.id
        WHERE a.billing_status NOT IN ('LEGACY_UNBILLED','SUBSCRIPTION_NOT_APPLICABLE') AND b.request_id IS NULL AND a.client_id=(SELECT client_id FROM public.entitlements WHERE id=$1))
        AND NOT EXISTS(SELECT 1 FROM public.request_billing b
        LEFT JOIN public.credit_reservations r ON r.id=b.reservation_id
        LEFT JOIN public.api_requests a ON a.id=b.request_id
        WHERE b.entitlement_id=$1 AND (r.id IS NULL OR a.id IS NULL
          OR (r.entitlement_id,r.product_model_id,r.tariff_id,r.reserved_units,r.request_reference)
            IS DISTINCT FROM (b.entitlement_id,b.product_model_id,b.tariff_id,b.reserved_units,b.request_id::text))) AS linkage_matches,
        NOT EXISTS(SELECT 1 FROM public.request_billing b JOIN public.api_requests a ON a.id=b.request_id
          JOIN public.credit_reservations r ON r.id=b.reservation_id WHERE b.entitlement_id=$1 AND NOT coalesce((
            (a.billing_status IN ('RESERVED','RECONCILIATION_REQUIRED') AND r.status='HELD' AND b.finalized_at IS NULL)
            OR (a.billing_status='SETTLED' AND r.status='SETTLED' AND b.charged_units=r.settled_units AND b.finalized_at IS NOT NULL)
            OR (a.billing_status='RELEASED' AND r.status='RELEASED' AND b.charged_units=0 AND b.finalized_at IS NOT NULL)
          ),false)) AS billing_states_match
    `,[v.uuid(entitlementId)])).rows[0];
  }

  async checkConsistency(entitlementId: string) {
    return (await this.pool.query<{balance_matches:boolean; reservations_match:boolean}>(`
      SELECT e.balance_units=coalesce((SELECT sum(delta_units) FROM public.credit_ledger WHERE entitlement_id=e.id),0) AS balance_matches,
        e.reserved_units=coalesce((SELECT sum(reserved_units) FROM public.credit_reservations
          WHERE entitlement_id=e.id AND status='HELD'),0) AS reservations_match
      FROM public.entitlements e WHERE e.id=$1
    `,[v.uuid(entitlementId)])).rows[0] ?? null;
  }
}
