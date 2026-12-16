import { HttpException } from '@nestjs/common';

// QA-03: procurement refusals keep their reason through the Admin error filter as a fixed code.
// Only these internal codes ever reach the client; supplier text never does.
export const procurementReasons = [
  'QUOTE_MISMATCH', 'QUOTE_EXPIRED', 'REPLAY_MISMATCH', 'PURCHASES_STOPPED', 'EMERGENCY_CONNECTION_STOP',
  'PER_PURCHASE_CAP', 'BATCH_QUANTITY_CAP', 'PERIOD_CAP', 'DAILY_CAP', 'EXPOSURE_CAP', 'BUYER_EXPOSURE_CAP', 'UNSOLD_UNITS_CAP',
  'INSUFFICIENT_BALANCE', 'POLICY_MISSING', 'POLICY_REVOKED', 'POLICY_EXPIRED', 'OFFER_NOT_AUTHORIZED', 'SCOPE_MISMATCH',
  'ENVIRONMENT_REALM_MISMATCH', 'PROVIDER_POLICY_DISABLED', 'NOT_CANCELLABLE', 'CONNECTOR_NOT_CONFIGURED',
  'SUPPLIER_QUOTE_UNAVAILABLE',
  // Task 3.8 supplier catalog and manual purchases.
  'SUPPLIER_CODE_TAKEN', 'SUPPLIER_IDENTITY_IMMUTABLE', 'MANUAL_SUPPLIER', 'ACCOUNT_EXISTS', 'WALLET_CURRENCY_IMMUTABLE',
  'CATALOG_SYNC_OWNED', 'CATALOG_DUPLICATE_CODE', 'CATALOG_UNAVAILABLE', 'PLAN_VERSION_MISMATCH', 'ADAPTER_POLICY_UNAVAILABLE',
  'OFFER_EXISTS', 'OFFER_TEMPLATE_IMMUTABLE', 'CATALOG_PRICE_CHANGED', 'CURRENCY_MISMATCH', 'PURCHASE_TIME_OUT_OF_RANGE',
  'PAYMENT_REF_CONFLICT', 'SOURCE_ALREADY_LINKED', 'SOURCE_MISMATCH', 'PURCHASE_FULLY_LINKED',
  'SUPPLIER_CATALOG_UNAVAILABLE', 'CATALOG_SNAPSHOT_STALE', 'QUANTITY_OUT_OF_RANGE', 'PURCHASE_ORDINAL_OCCUPIED',
  'CATALOG_TERMS_CHANGED', 'SPEND_CURRENCY_FIXED',
  // Task 3.9 alerts, pilot allow-list and VND-only automatic purchase.
  'AUTO_WALLET_NOT_VND', 'ALERT_RECIPIENT_DISABLED', 'IDENTITY_FIXED',
  // Task 3.9 stuck-hold resolution.
  'ALREADY_RESOLVED', 'LIVE_WORKER_LEASE', 'RELOOKUP_ACTIVE', 'JOB_NOT_RESOLVABLE', 'HOLD_NOT_HELD',
  'RESOLUTION_REPLAY_MISMATCH', 'CHARGE_EVIDENCE_CONFLICT', 'BALANCE_EVIDENCE_REQUIRED', 'CHARGE_REQUIRED', 'GOODS_NOT_LINKED', 'GOODS_ALREADY_LINKED', 'SOURCE_VALIDATION_FAILED',
] as const;
export type ProcurementReason = typeof procurementReasons[number];

export class ProcurementRefusal extends HttpException {
  readonly reason: ProcurementReason | 'PROCUREMENT_UNAVAILABLE';
  constructor(reason: unknown, status = 409) {
    const known = (procurementReasons as readonly string[]).includes(String(reason))
      ? reason as ProcurementReason : 'PROCUREMENT_UNAVAILABLE';
    super({ message: 'Procurement refused', reason: known }, status);
    this.reason = known;
  }
  get code() { return 'procurement_' + this.reason.toLowerCase(); }
}
