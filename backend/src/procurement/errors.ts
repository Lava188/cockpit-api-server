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
  // Task 3.10 connector profiles, bindings and native credit lots.
  'PROFILE_INVALID', 'CONNECTOR_SUPPLIER_MANUAL', 'CONNECTOR_PROFILE_EXISTS', 'CONNECTOR_REVISION_CONFLICT', 'CONNECTOR_REVISION_REVOKED', 'CONNECTOR_DIGEST_EXISTS',
  'CONNECTOR_DOCUMENT_INVALID', 'CONNECTOR_DOCUMENT_SECRET', 'CONNECTOR_DIGEST_INVALID', 'CONNECTOR_CAPABILITIES_INVALID',
  'CONNECTOR_HOSTS_INVALID', 'CONNECTOR_REVIEW_INVALID', 'CONNECTOR_READ_TEST_REQUIRED', 'CONNECTOR_READ_TEST_STALE',
  'CONNECTOR_READ_APPROVAL_REQUIRED', 'CONNECTOR_CREATE_UNSUPPORTED', 'CONNECTOR_CONFIRM_REQUIRED', 'CONNECTOR_EVIDENCE_REQUIRED',
  'CONNECTOR_NOT_APPROVED', 'CONNECTOR_READ_TEST_WORKER_ONLY', 'CONNECTOR_SECRET_REF_INVALID', 'CONNECTOR_ACCOUNT_MISMATCH',
  'CONNECTOR_BINDING_ACTIVE', 'CONNECTOR_BINDING_READ_ONLY', 'CONNECTOR_BINDING_REVOKED', 'CREDIT_NATIVE_INVALID', 'CREDIT_NATIVE_FIXED',
  'CREDIT_WALLET_NOT_NATIVE', 'CREDIT_TOPUP_INVALID', 'CREDIT_TOPUP_CONFLICT', 'CREDIT_CORRECTION_INVALID', 'CREDIT_NEGATIVE',
  'CREDIT_INSUFFICIENT', 'CREDIT_AMOUNT_INVALID', 'CREDIT_WALLET_MISMATCH', 'CREDIT_DEBIT_MISMATCH',
  // Task 3.10 W6: connection tests, coin valuation and manual coin purchases.
  'CONNECTOR_TEST_INVALID', 'CONNECTOR_TEST_ENVIRONMENT', 'CONNECTOR_TEST_UNSUPPORTED', 'CONNECTOR_TEST_RATE_LIMITED',
  'CREDIT_VALUATION_CHANGED',
  // Task 3.10 W6 follow-up: queued quotes and syncs, credit request idempotency, coin closes and refunds.
  'CREDIT_REQUEST_CONFLICT', 'CREDIT_NOT_HELD', 'CREDIT_REFUND_EXCEEDS', 'CREDIT_OVERRUN', 'CREDIT_JOB_CLOSED',
  'CREDIT_SETTLEMENT_MISMATCH', 'CREDIT_NOT_RESERVED',
  // Task 3.10 W6c (W8 review).
  'SENSITIVE_TEXT', 'CONNECTOR_DENOMINATION_MISMATCH', 'CONNECTOR_ALREADY_APPROVED', 'CREDENTIAL_ROTATED',
  'NATIVE_PRICE_CHANGED', 'NATIVE_TERMS_MISSING',
] as const;
export type ProcurementReason = typeof procurementReasons[number];

// Task 3.10 W6: short Vietnamese text sent with the code for refusals any job-creating Admin path can meet
// (batch purchase, manual queue). The Buyer path answers the Buyer through the Telegram bot's own text.
export const procurementRefusalMessages: Partial<Record<ProcurementReason, string>> = {
  CONNECTOR_BINDING_READ_ONLY: 'Kết nối chỉ có quyền đọc, không tạo được đơn mua',
  CONNECTOR_BINDING_REVOKED: 'Kết nối của tài khoản đã bị thu hồi',
  CONNECTOR_NOT_APPROVED: 'Phiên bản kết nối chưa được duyệt để mua',
  CREDIT_INSUFFICIENT: 'Không đủ coin đã nạp',
  CREDIT_VALUATION_CHANGED: 'Giá trị coin vừa thay đổi; hãy thử lại',
  EMERGENCY_CONNECTION_STOP: 'Đang dừng khẩn mọi kết nối',
  CONNECTOR_TEST_RATE_LIMITED: 'Quá nhiều yêu cầu; hãy thử lại sau',
  CREDIT_REQUEST_CONFLICT: 'Mã yêu cầu đã dùng cho nội dung khác',
  CREDIT_NOT_HELD: 'Đơn không còn coin đang giữ',
  CREDIT_REFUND_EXCEEDS: 'Số coin hoàn vượt số đã trừ',
  CREDIT_OVERRUN: 'Số coin bị trừ vượt số đang giữ',
  SENSITIVE_TEXT: 'Nội dung trông giống khoá bí mật — không lưu',
  CONNECTOR_DENOMINATION_MISMATCH: 'Đơn vị tiền của ví khác với hồ sơ kết nối',
  NATIVE_PRICE_CHANGED: 'Giá coin của nhà cung cấp đã đổi — cần duyệt lại',
};

export class ProcurementRefusal extends HttpException {
  readonly reason: ProcurementReason | 'PROCUREMENT_UNAVAILABLE';
  constructor(reason: unknown, status = 409) {
    const known = (procurementReasons as readonly string[]).includes(String(reason))
      ? reason as ProcurementReason : 'PROCUREMENT_UNAVAILABLE';
    super({ message: 'Procurement refused', reason: known }, status);
    this.reason = known;
  }
  get code() { return 'procurement_' + this.reason.toLowerCase(); }
  get publicMessage(): string | undefined {
    return this.reason === 'PROCUREMENT_UNAVAILABLE' ? undefined : procurementRefusalMessages[this.reason];
  }
}
