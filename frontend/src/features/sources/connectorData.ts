import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import { connectorsPath, type ConnectorDetail, type Credit, type Environment, type Operation,
  type Review, type Revision } from "../../api/connectors";
import { sourceKey } from "./data";
import { formatMoney, toMinor } from "./SupplierCatalog";
import type { Account } from "./Procurement";

export const connectorKey = () => [sourceKey, api.sessionRevision(), "connectors"];
export const connectorPost = <T = unknown>(path: string, body: unknown, signal?: AbortSignal) =>
  api.request<T>(connectorsPath + path, { method: "POST", body, signal });
export const segment = encodeURIComponent;
export const walletPath = (id: string) => "/wallets/" + segment(id);

export function useConnectorRefresh() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: connectorKey() });
}
export function useConnectorDetail(id?: string) {
  return useQuery({
    queryKey: [...connectorKey(), "detail", id], enabled: Boolean(id),
    queryFn: ({ signal }) => api.request<ConnectorDetail>(connectorsPath + "/" + segment(id!), { signal }),
  });
}
export function useCredit(id: string) {
  return useQuery({
    queryKey: [...connectorKey(), "credit", id],
    queryFn: ({ signal }) => api.request<Credit>(connectorsPath + walletPath(id) + "/credit", { signal }),
  });
}
export function useConnectorAccounts() {
  return useQuery({
    queryKey: [...connectorKey(), "accounts"],
    queryFn: ({ signal }) => api.request<{ accounts: Account[] }>("/admin/procurement/overview?limit=1", { signal }),
  });
}

export const operations: Record<Operation, string> = {
  catalog: "Xem hàng", balance: "Số dư", quote: "Báo giá", create: "Mua tự động",
  lookup: "Tra đơn", deliveries: "Nhận hàng", verify: "Kiểm tra key",
};

export const secretRefPattern = /^[a-z][a-z0-9._-]{2,63}$/;
export const secretHelp = "Khoá thật đặt trong file trên máy chủ, ở đây chỉ ghi tên tham chiếu";
const secretValue = /sk_[a-z0-9]{8,}|bearer\s+\S+|-----BEGIN [A-Z ]*PRIVATE KEY-----/i;
const secretField = /^(secret|api[-_]?key|access[-_]?token|token|password|authorization|credential)$/i;
export const validSecretRef = (value: string) => secretRefPattern.test(value) && !secretValue.test(value);
export function hasSecret(document: unknown): boolean {
  if (typeof document === "string") return secretValue.test(document);
  if (!document || typeof document !== "object") return false;
  return Object.entries(document).some(([key, value]) => secretValue.test(key) ||
    (typeof value === "string" && secretField.test(key)) || hasSecret(value));
}
export const looksLikeSecret = (text: string) => secretValue.test(text) ||
  /"(secret|api[-_]?key|access[-_]?token|token|password|authorization|credential)"\s*:\s*"/i.test(text);

function matchingReviews(revision: Revision, environment: Environment, reviews: Review[]) {
  return reviews.filter(row => row.revisionId === revision.id && row.environment === environment);
}
export function recentPassed(revision: Revision, environment: Environment, reviews: Review[], now = Date.now()) {
  const latest = matchingReviews(revision, environment, reviews)
    .find(row => row.kind === "READ_TEST_PASSED" || row.kind === "READ_TEST_FAILED");
  if (latest?.kind !== "READ_TEST_PASSED") return false;
  const age = now - Date.parse(latest.createdAt);
  return age >= 0 && age <= 7 * 86400000;
}
export function revokedRead(revision: Revision, environment: Environment, reviews: Review[]) {
  return matchingReviews(revision, environment, reviews).find(row =>
    row.scope === "READ" && (row.kind === "REVOKED" || row.kind === "APPROVED"))?.kind === "REVOKED";
}
export function revisionStatus(revision: Revision, environment: Environment, reviews?: Review[]) {
  const approval = revision.approvals[environment];
  if (approval.create) return "Đã duyệt mua";
  if (approval.read) return "Đã duyệt đọc";
  if (!reviews) return "Chưa tải được trạng thái";
  if (revokedRead(revision, environment, reviews)) return "Đã thu hồi";
  const test = matchingReviews(revision, environment, reviews).find(row =>
    row.kind === "READ_TEST_PASSED" || row.kind === "READ_TEST_FAILED");
  return test?.kind === "READ_TEST_PASSED" ? "Đã kiểm tra" : "Nháp";
}

export function exactMoney(value: string | null | undefined, scale: number, currency: string) {
  if (typeof value !== "string" || !/^-?\d+$/.test(value) || value.length > 64 ||
      !Number.isInteger(scale) || scale < 0 || scale > 8) return "Chưa có dữ liệu";
  const [amount] = formatMoney(value, scale, "").trim().split(" ");
  const trimmed = scale ? amount.replace(/0+$/, "").replace(/,$/, "") : amount;
  return currency ? trimmed + " " + currency : trimmed;
}
export function signedMinor(value: string, scale: number, positive = false) {
  const input = value.trim();
  const negative = input.startsWith("-");
  const minor = toMinor(negative ? input.slice(1) : input, scale);
  if (minor === null || minor.length > 18 || (positive && (negative || minor === "0"))) return null;
  return negative && minor !== "0" ? "-" + minor : minor;
}
export function ratePreview(vnd: string, native: string, scale: number) {
  const paid = signedMinor(vnd, 0, true);
  const credited = signedMinor(native, scale, true);
  if (!paid || !credited) return null;
  const divisor = BigInt(credited);
  const scaled = BigInt(paid) * 10n ** BigInt(scale + 6);
  return exactMoney(((scaled + divisor / 2n) / divisor).toString(), 6, "đ");
}

export function decimalRate(value: string) {
  const parts = typeof value === "string" ? /^(\d{1,30})(?:\.(\d{1,6}))?$/.exec(value) : null;
  return exactMoney(parts ? parts[1] + (parts[2] ?? "").padEnd(6, "0") : null, 6, "đ");
}
