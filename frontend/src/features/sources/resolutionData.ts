import { procurementErrors } from "../../api/client";
import { formatMoney } from "./SupplierCatalog";
import { sourceKey } from "./data";

export const resolutionKey = [sourceKey, "procurement", "resolutions"];
export const resolutionPath = (jobId: string) => "/admin/procurement/jobs/" + encodeURIComponent(jobId) + "/resolutions";
export const creditActionPath = (jobId: string) => "/admin/procurement/jobs/" + encodeURIComponent(jobId) + "/credit-actions";

export const actionInfo = {
  RELOOKUP: { label: "Tra lại ngay", help: "Hệ thống tra thêm 3 lần trong 15 phút bằng cùng mã đơn và không đặt đơn mới." },
  GOODS_RECEIVED: { label: "Đã nhận hàng", help: "Nhập ít nhất một mặt hàng đã nhận trước khi xác nhận. Nếu số tiền thực bị trừ bằng 0, hãy chọn loại bằng chứng khác mục Khác." },
  CHARGED_NO_GOODS: { label: "Bị trừ tiền nhưng không nhận hàng", help: "Nhập số tiền thực bị trừ lớn hơn 0 và chọn mã đơn, giao dịch hoặc số dư làm bằng chứng. Khoản giữ được quyết toán. Chủ hệ thống yêu cầu nhà cung cấp hoàn tiền ngoài hệ thống." },
  NOT_CHARGED: { label: "Không bị trừ tiền", help: "Dùng bằng chứng số dư. Số dư trước và sau phải bằng nhau và bạn phải xác nhận đã đối chiếu." },
};
export type ResolutionAction = keyof typeof actionInfo;
export const evidenceLabels = {
  SUPPLIER_ORDER: "Mã đơn nhà cung cấp", TRANSACTION: "Giao dịch", BALANCE: "Số dư", OTHER: "Khác",
};
export type EvidenceKind = keyof typeof evidenceLabels;

export type Block = "ALREADY_RESOLVED" | "LIVE_WORKER_LEASE" | "RELOOKUP_ACTIVE" | "JOB_NOT_RESOLVABLE" | "HOLD_NOT_HELD";
export const blockLabel = (block: Block) => procurementErrors["procurement_" + block.toLowerCase()];

interface Snapshot { availableMinor: string; observedAt: string }
export interface ResolutionJob {
  jobId: string; reference: string; state: string; reason: string | null;
  supplier: { id: string; code: string; name: string }; offer: { id: string; sku: string; name: string };
  supplierOrderId: string | null; quantity: number; heldMinor: string; chargedMinor: string | null; currency: string;
  holdCreatedAt: string; dispatchedAt: string; leaseUntil: string | null; relookupUntil: string | null; relookupLeft: number | null;
  linkedSources: number; deliveries: number;
  balances: { before: Snapshot | null; after: (Snapshot & { reflectsOrder: boolean }) | null };
  block: Block | null;
}
export interface ResolutionPage { items: ResolutionJob[]; totals: Record<string, string>; nextCursor: string | null }
export type CreditAction = "CREDIT_SETTLE" | "CREDIT_RELEASE" | "CREDIT_REFUND";
export interface ResolutionCoinState {
  nativeCurrency: string; nativeScale: number; state: "RESERVED" | "SETTLED" | "RELEASED" | null;
  held: boolean | null; label: "coin đang giữ" | null;
  openNativeMinor: string; openVndMinor: string; settledNativeMinor: string; settledVndMinor: string;
  refundedNativeMinor: string; refundedVndMinor: string; eligibleActions: CreditAction[];
  requests: { requestId: string; action: CreditAction; note: string; credit: unknown; actorId: string; createdAt: string }[];
}
export interface ResolutionDetail {
  coin?: ResolutionCoinState | null;
  job: ResolutionJob; outcome: string | null; eligibleActions: string[]; eligibleOrdinals: number[];
  linkedSources: { ordinal: number; sourceId: string; name: string; linkedAt: string }[];
  actions: { id: string; action: ResolutionAction; note: string; evidenceKind: EvidenceKind; evidenceRef: string;
    beforeMinor: string | null; afterMinor: string | null; chargeMinor: string | null; createdAt: string; actorId: string }[];
  lookupHistory: { recordedAt: string; kind: "CREATE" | "LOOKUP" | "DELIVERY" | "ERROR"; found: boolean | null;
    orderId: string | null; status: string | null; chargedMinor: string | null; reason: string | null; phase: string | null }[];
}

export function resolutionMoney(value: string | null, currency: string) {
  if (currency === "VND") return formatMoney(value, 0, "₫");
  // The queue contract supplies minor units and currencies, without a per-wallet scale.
  const scale = /^[A-Z]{3}$/.test(currency)
    ? new Intl.NumberFormat("vi-VN", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 0
    : 0;
  return formatMoney(value, scale, currency);
}
