import { HttpException } from '@nestjs/common';

// QA-03: procurement refusals keep their reason through the Admin error filter as a fixed code.
// Only these internal codes ever reach the client; supplier text never does.
export const procurementReasons = [
  'QUOTE_MISMATCH', 'QUOTE_EXPIRED', 'REPLAY_MISMATCH', 'PURCHASES_STOPPED', 'EMERGENCY_CONNECTION_STOP',
  'PER_PURCHASE_CAP', 'BATCH_QUANTITY_CAP', 'PERIOD_CAP', 'EXPOSURE_CAP', 'BUYER_EXPOSURE_CAP', 'UNSOLD_UNITS_CAP',
  'INSUFFICIENT_BALANCE', 'POLICY_MISSING', 'POLICY_REVOKED', 'POLICY_EXPIRED', 'OFFER_NOT_AUTHORIZED', 'SCOPE_MISMATCH',
  'ENVIRONMENT_REALM_MISMATCH', 'PROVIDER_POLICY_DISABLED', 'NOT_CANCELLABLE', 'CONNECTOR_NOT_CONFIGURED',
  'SUPPLIER_QUOTE_UNAVAILABLE',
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
