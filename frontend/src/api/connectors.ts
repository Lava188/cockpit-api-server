export const connectorsPath = "/admin/procurement/connectors";

export const connectorRefusals: Record<string, string> = {
  procurement_profile_invalid: "Cấu hình kết nối không hợp lệ",
  procurement_connector_supplier_manual: "Nhà cung cấp mua tay không dùng cấu hình kết nối",
  procurement_connector_profile_exists: "Nhà cung cấp đã có cấu hình; hãy thêm phiên bản mới",
  procurement_connector_revision_conflict: "Cấu hình vừa được người khác đổi; hãy tải lại",
  procurement_connector_digest_exists: "Nội dung này đã có ở một phiên bản trước",
  procurement_connector_document_invalid: "Tài liệu cấu hình không hợp lệ",
  procurement_connector_document_secret: "Tài liệu có vẻ chứa khóa bí mật; chỉ dùng tên tham chiếu",
  procurement_connector_digest_invalid: "Mã băm cấu hình không hợp lệ",
  procurement_connector_capabilities_invalid: "Danh sách khả năng không hợp lệ",
  procurement_connector_hosts_invalid: "Danh sách máy chủ không hợp lệ",
  procurement_connector_review_invalid: "Yêu cầu duyệt không hợp lệ",
  procurement_connector_read_test_required: "Cần một lần thử đọc thành công trước khi duyệt",
  procurement_connector_read_test_stale: "Lần thử đọc đã quá 7 ngày; hãy thử lại",
  procurement_connector_read_approval_required: "Cần duyệt quyền đọc trước khi duyệt quyền mua",
  procurement_connector_create_unsupported: "Phiên bản này không hỗ trợ tạo đơn",
  procurement_connector_confirm_required: "Cần xác nhận rõ ràng để duyệt quyền mua",
  procurement_connector_evidence_required: "Cần mã bằng chứng kiểm thử để duyệt quyền mua",
  procurement_connector_not_approved: "Phiên bản chưa được duyệt cho phạm vi và môi trường này",
  procurement_connector_read_test_worker_only: "Chỉ tiến trình mua mới ghi kết quả thử đọc thật",
  procurement_connector_secret_ref_invalid: "Tên tham chiếu khóa không hợp lệ",
  procurement_connector_account_mismatch: "Tài khoản không thuộc nhà cung cấp của cấu hình",
  procurement_connector_binding_active: "Tài khoản đang có kết nối; hãy thu hồi trước",
  procurement_connector_binding_read_only: "Kết nối chỉ có quyền đọc, không tạo được đơn mua",
  procurement_connector_binding_revoked: "Kết nối của tài khoản đã bị thu hồi",
  procurement_auto_wallet_not_vnd: "Ví kế toán phải là VND",
  procurement_credit_native_invalid: "Đơn vị coin không hợp lệ",
  procurement_credit_native_fixed: "Đơn vị coin của ví đã cố định",
  procurement_credit_wallet_not_native: "Ví chưa khai báo đơn vị coin",
  procurement_credit_topup_invalid: "Thông tin nạp không hợp lệ",
  procurement_credit_topup_conflict: "Mã nạp đã ghi với thông tin khác",
  procurement_credit_correction_invalid: "Điều chỉnh không hợp lệ",
  procurement_credit_negative: "Điều chỉnh làm số dư lô bị âm",
  procurement_credit_insufficient: "Không đủ coin đã nạp",
  procurement_credit_amount_invalid: "Số coin không hợp lệ",
  procurement_credit_wallet_mismatch: "Ví không thuộc nhà cung cấp của đơn mua tay",
  procurement_credit_debit_mismatch: "Đơn mua tay đã trừ coin với số khác",
  procurement_credit_request_conflict: "Mã yêu cầu đã dùng cho nội dung khác.",
  procurement_credit_not_held: "Đơn này không còn coin đang giữ để xử lý.",
  procurement_credit_overrun: "Số coin thực bị trừ vượt quá số coin đang giữ.",
  procurement_credit_refund_exceeds: "Số coin hoàn vượt quá số còn có thể hoàn cho đơn.",
  procurement_credit_settlement_mismatch: "Số coin không khớp với lần quyết toán trước.",
};

export interface ProfileFieldError { path: string; message: string }
export class ProfileValidationError extends Error {
  constructor(public readonly fields: ProfileFieldError[]) {
    super("Cấu hình kết nối không hợp lệ.");
  }
}

export type Environment = "FIXTURE" | "SANDBOX" | "LIVE";
export type Scope = "READ" | "CREATE";
export type Operation = "catalog" | "balance" | "quote" | "create" | "lookup" | "deliveries" | "verify";
export interface Capabilities {
  catalog: boolean; balance: boolean; quote: "NATIVE" | "CATALOG_CEILING" | null;
  create: boolean; lookup: "REFERENCE" | "ORDER_ID" | null; deliveries: boolean; verify: boolean;
  createDeduplicates: boolean; idempotencyWindowSeconds: number; currency: string; minorScale: number;
}
export interface ConnectorSupplier {
  id: string; code: string; name: string; environment: Environment; purchaseMode: "API" | "MANUAL";
}
export interface Revision {
  id: string; revision: number; digest: string; createdAt: string; createdBy: string;
  capabilities: Capabilities; approvals: Record<Environment, { read: boolean; create: boolean }>;
}
export interface ConnectorList {
  items: { id: string; supplier: ConnectorSupplier; latest: Revision | null; activeBindings: number }[];
  suppliersWithoutProfile: Omit<ConnectorSupplier, "purchaseMode">[];
}
export interface Review {
  revisionId: string; environment: Environment; kind: "READ_TEST_PASSED" | "READ_TEST_FAILED" | "APPROVED" | "REVOKED";
  createdAt: string; scope: Scope | null;
}
export interface ConnectorAccount { id: string; label: string; walletId: string }
export interface ApprovalEligibility {
  environment: Environment;
  approveRead: { ok: boolean; reason: string | null };
  approveCreate: { ok: boolean; reason: string | null };
}
export interface ConnectorRevisionDetail extends Revision {
  document: object;
  eligibility?: ApprovalEligibility;
}
export interface ConnectorDetail {
  id: string; supplier: ConnectorSupplier; revisions: ConnectorRevisionDetail[];
  reviews: Review[]; accounts: ConnectorAccount[];
  bindings: { id: string; accountId: string; revisionId: string; revision: number; secretRef: string;
    scope: Scope; state: "ACTIVE" | "REVOKED" }[];
}

export interface CreditLot {
  id: string; topupRef: string; creditedAt: string; vndPaid: string; nativeCreditedMinor: string;
  vndPerUnit: string; remainingNativeMinor: string; remainingVnd: string;
}
export type Credit = { walletId: string; currency: string } & (
  | { native: null; lots: [] }
  | { native: { currency: string; scale: number }; lots: CreditLot[];
      totals: { topupCashVnd: string; correctionVnd: string; consumedCostVnd: string; reservedVnd: string;
        remainingVnd: string; reservedNativeMinor: string; remainingNativeMinor: string };
      reconciliation: { vndBalanced: boolean; nativeBalanced: boolean } }
);

export type TestKind = "CONNECTION" | "CATALOG_PREVIEW";
export type TestState = "QUEUED" | "RUNNING" | "PASSED" | "FAILED" | "EXPIRED";
export interface TestRequest {
  kind: TestKind; environment: Environment; accountId?: string; secretRef?: string;
}
export interface TestResult {
  testId: string; kind: TestKind; environment: Environment; state: TestState;
  summary: { operations: { operation: Operation; ok: boolean; reason: string | null; httpClass: string | null;
    itemCount: number | null; durationMs: number }[] } | null;
  preview: { rows: { code: string; title: string; category: string; unitMinor: string; currency: string; minorScale: number;
    minQuantity: number; maxQuantity: number; available: boolean }[]; errors: { code: string; message: string }[] } | null;
  createdAt: string; finishedAt: string | null;
}
