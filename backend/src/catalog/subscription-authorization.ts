import type { Pool } from 'pg';
import type { Identity } from '../api-keys/api-keys.module.js';
import * as v from '../admin/validation.js';

export interface SubscriptionCandidate {
  customer_id: string; api_key_id: string; entitlement_id: string;
  plan_version_id: string; product_id: string; service_tier_id: string;
  product_model_id: string; public_model_id: string;
  expires_at: Date; created_at: Date; preferred: boolean;
}
/** Internal read-only discovery. Identity MUST originate from ApiKeyGuard.
 * SQL revalidation does not authenticate a bearer token or authorize execution.
 * Deliberately unregistered: Task 1.5.4 must provide admission and dispatch fencing.
 */
export class SubscriptionAuthorization {
  constructor(private readonly db: Pick<Pool,'query'>) {}
  async candidates(identity: Identity, requestedModel: string) {
    const customer=v.uuid(identity.clientId),key=v.uuid(identity.apiKeyId);
    if (typeof requestedModel!=='string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(requestedModel)) return v.invalid();
    const {rows}=await this.db.query<SubscriptionCandidate>(
      'SELECT * FROM public.subscription_candidates($1,$2,$3)',[customer,key,requestedModel]);
    return { executionAuthorized:false as const, candidates:rows };
  }
}
