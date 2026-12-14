import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { identifierField } from "../../components/IdentifierValue";
import type { Page } from "../../api/contracts";
import { Pager } from "../../components/shared";
import { QueryContent } from "../catalog/shared";
import { keyLink, subscriptionLink, useCommerceRead } from "../commerce/data";
import { CustomerLink, EffectiveAccess, lifecycleLabel, RecordDetails, State, when } from "../commerce/shared";
import { PAGE_SIZE } from "../../providers/data";
import { label, type SourceRow } from "./data";

type AccessBlocker = "SUBSCRIPTION_INACTIVE" | "SUBSCRIPTION_NOT_STARTED" | "CUSTOMER_DISABLED"
  | "ASSIGNMENT_ENDED" | "SOURCE_INACTIVE" | "PACKAGE_KEY_INACTIVE";

interface SourceAllocation {
  allocationId: string;
  allocationState: "FULFILLED";
  assignmentEndedAt: string | null;
  fulfilledAt: string;
  internalGrant: boolean;
  grantOrigin?: "COMPLIMENTARY";
  syntheticOnly: boolean;
  customerId: string;
  customerName: string;
  subscriptionId: string;
  subscriptionLifecycle: string;
  startsAt: string | null;
  expiresAt: string | null;
  orderId: string;
  productId: string;
  productName: string;
  serviceTierName: string | null;
  planId: string;
  planName: string;
  planVersionId: string;
  version: number;
  keyId: string | null;
  keyLifecycle: string | null;
  accessBlocker: AccessBlocker | null;
}

const accessReasons: Record<AccessBlocker, string> = {
  SUBSCRIPTION_INACTIVE: "Bị chặn · gói đăng ký không hoạt động",
  SUBSCRIPTION_NOT_STARTED: "Bị chặn · gói đăng ký chưa bắt đầu",
  CUSTOMER_DISABLED: "Bị chặn · tài khoản khách hàng đã tắt",
  ASSIGNMENT_ENDED: "Bị chặn · lượt gán đã kết thúc",
  SOURCE_INACTIVE: "Bị chặn · nguồn không hoạt động",
  PACKAGE_KEY_INACTIVE: "Khóa API này bị chặn",
};

export function Allocations({ source, active }: { source: SourceRow; active: boolean }) {
  const [page, setPage] = useState(1);
  const path = `/admin/sources/${source.id}/allocations?limit=${PAGE_SIZE}&offset=${(page - 1) * PAGE_SIZE}`;
  const query = useCommerceRead<Page<SourceAllocation> & { gatewayExecutionOff: boolean }>(path, active);
  const { allowanceId, claim } = source.inventory;
  const sharedClaim = claim && claim.sourceId !== source.id ? claim : null;
  const sharedClaimFields: [string, ReactNode][] = sharedClaim ? [
    ["Nguồn được giữ hạn mức", <Link to={`/sources/${sharedClaim.sourceId}?tab=allocation`}>Xem nguồn dùng chung hạn mức này</Link>],
    identifierField("ID gói đăng ký giữ hạn mức", sharedClaim.entitlementId),
    ["Hạn của gói đăng ký giữ hạn mức", when(sharedClaim.expiresAt)],
    ["Thời điểm thu hồi gói giữ hạn mức", when(sharedClaim.revokedAt)],
  ] : [];
  return <>
    <section className="surface source-panel commerce-section">
      <h2>Gán nguồn</h2>
      <RecordDetails fields={[
        ["Trạng thái lượt gán", <State value={label(source.allocation_state)} />],
        ["Khách hàng được gán", source.customer_id
          ? <CustomerLink id={source.customer_id} name={source.customer_name ?? undefined} /> : source.customer_name ?? "Không có"],
      ]} />
    </section>
    <section className="surface source-panel commerce-section">
      <h2>Phân bổ riêng</h2>
      <QueryContent query={query}>{result => <>
        {result.total === 0 && <p>Chưa ghi nhận phân bổ riêng cho nguồn này.</p>}
        {result.total !== 0 && result.data.length === 0 && <p>Trang này chưa có phân bổ.</p>}
        {result.data.map(row => <AllocationRecord key={row.allocationId} row={row} gatewayExecutionOff={result.gatewayExecutionOff} />)}
        {(page > 1 || (result.total ?? result.data.length) > result.data.length) &&
          <Pager page={page} count={result.data.length} total={result.total} loading={query.isFetching}
            previous={() => setPage(page - 1)} next={() => setPage(page + 1)} />}
      </>}</QueryContent>
    </section>
    <section className="surface source-panel commerce-section">
      <h2>Hạn mức chuẩn</h2>
      <RecordDetails fields={[
        identifierField("ID hạn mức chuẩn", allowanceId, "Chưa xác định định danh"),
        ["Lượt giữ hạn mức", claim ? label(claim.state) : "Chưa ghi nhận lượt giữ hạn mức thương mại"],
        ...sharedClaimFields,
      ]} />
    </section>
  </>;
}

function AllocationRecord({ row, gatewayExecutionOff }: { row: SourceAllocation; gatewayExecutionOff: boolean }) {
  const access = row.accessBlocker ? accessReasons[row.accessBlocker]
    : gatewayExecutionOff ? "Bị chặn · chức năng thực thi Gateway đang tắt"
    : undefined;
  return <RecordDetails fields={[
    identifierField("ID phân bổ", row.allocationId),
    ["Nguồn gốc phân bổ", row.internalGrant ? "Cấp nội bộ" : row.grantOrigin === "COMPLIMENTARY" ? "Cấp miễn phí" : row.syntheticOnly ? "Giao dịch mua thử" : "Giao dịch mua"],
    ["Trạng thái phân bổ", <State value={label(row.allocationState)} />],
    ["Giao gói lúc", when(row.fulfilledAt)],
    ["Lượt gán của phân bổ", row.assignmentEndedAt ? `Đã kết thúc ${when(row.assignmentEndedAt)}` : "Lượt gán hiện tại"],
    ["Khách hàng", <CustomerLink id={row.customerId} name={row.customerName} />],
    ["Gói đăng ký", <Link to={subscriptionLink(row.customerId, row.subscriptionId)}>Xem gói đăng ký</Link>],
    identifierField("ID gói đăng ký", row.subscriptionId),
    ["Trạng thái gói đăng ký", <State value={lifecycleLabel(row.subscriptionLifecycle)} />],
    ["Bắt đầu lúc", row.startsAt ? when(row.startsAt) : "Chưa ghi nhận"],
    ["Hết hạn lúc", row.expiresAt ? when(row.expiresAt) : "Chưa ghi nhận"],
    ["Sản phẩm", <Link to={`/catalog/products/${row.productId}`}>{row.productName}</Link>],
    ["Cấp dịch vụ", row.serviceTierName ?? "Chưa ghi nhận"],
    ["Phiên bản gói", <Link to={`/catalog/plans/${row.planId}?versionId=${row.planVersionId}`}>{row.planName} · v{row.version}</Link>],
    identifierField("ID phiên bản gói", row.planVersionId),
    ["Đơn hàng", <Link to={`/orders/${row.orderId}`}>Xem đơn hàng</Link>],
    identifierField("ID đơn hàng", row.orderId),
    ["Khóa API theo gói", row.keyId ? <Link to={keyLink(row.customerId, row.keyId)}>Xem khóa theo gói</Link> : "Chưa ghi nhận"],
    identifierField("ID khóa API", row.keyId),
    ["Trạng thái khóa API", row.keyLifecycle ? <State value={lifecycleLabel(row.keyLifecycle)} /> : "Không khả dụng"],
    ["Quyền truy cập hiện tại", <EffectiveAccess customerId={row.customerId} subscriptionId={row.subscriptionId} fallback={access} />],
  ]} />;
}
