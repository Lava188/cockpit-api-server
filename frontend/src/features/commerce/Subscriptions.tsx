import { localMidnight } from "../../time";
import { identifierField } from "../../components/IdentifierValue";
import { useState } from "react";
import { Alert, App, Button, Form, Input, Select, Space } from "antd";
import { Link, useParams, useSearchParams } from "react-router";
import { api } from "../../api/client";
import type { Product, ServiceTier } from "../../api/contracts";
import { ErrorState, PageTitle } from "../../components/shared";
import { useCatalogOptions } from "../catalog/queries";
import { CatalogTable, QueryContent } from "../catalog/shared";
import { durationLabel } from "../catalog/terms";
import { label } from "../sources/data";
import { customerPath, keyLink, subscriptionLink, subscriptionPath, useCommercePage,
  useCommerceRead, useCommerceRefresh, type Subscription, type SubscriptionAllocation } from "./data";
import { ActionDrawer, CustomerLink, CustomerPicker, EffectiveAccess, lifecycleLabel, RecordDetails, recordOptions, RecordScope, State, when } from "./shared";

const conditions = recordOptions(["ACTIVE", "PENDING_ACTIVATION", "EXPIRED", "REVOKED", "EXHAUSTED"]);
const planHref = (row: Subscription) => `/catalog/plans/${row.plan_id}?versionId=${row.plan_version_id}`;
const price = (row: Subscription) => row.allocation?.internalGrant ? "Cấp nội bộ" : row.allocation?.grantOrigin === "COMPLIMENTARY" ? "Cấp miễn phí" : `${row.price_amount} ${row.currency}`;

export function Subscriptions() {
  const [params] = useSearchParams();
  const expiring = params.get("view") === "expiring";
  return <>
    <PageTitle title="Gói đăng ký" description="Xem gói, điều khoản đã mua và nguồn riêng của từng khách hàng." />
    <SubscriptionsPanel key={String(expiring)} expiring={expiring} />
  </>;
}

export function SubscriptionsPanel({ customerId, expiring }: { customerId?: string; expiring?: boolean }) {
  const [page, setPage] = useState(1);
  const [customer, setCustomer] = useState<string>();
  const [productId, setProduct] = useState<string>();
  const [tierId, setTier] = useState<string>();
  const [lifecycle, setLifecycle] = useState<string>();
  const [validOn, setValidOn] = useState("");
  const validAt = /^\d{4}-\d{2}-\d{2}$/.test(validOn) ? localMidnight(validOn) : undefined;
  const products = useCatalogOptions<Product>("products");
  const tiers = useCatalogOptions<ServiceTier>("service-tiers", { parent: productId, enabled: Boolean(productId) });
  const query = useCommercePage<Subscription>(customerId ? `${customerPath(customerId)}/entitlements` : "/admin/entitlements",
    page, { customerId: customer, productId, tierId, lifecycle, validAt, expiringSoon: expiring ? "true" : undefined });
  return <CatalogTable query={query} page={page} setPage={setPage} width={customerId ? 755 : 880}
    empty="Không có gói đăng ký phù hợp." toolbar={<>
      {expiring && <Link to="/subscriptions">Bỏ lọc gói sắp hết hạn</Link>}
      {!customerId && <CustomerPicker value={customer} change={value => { setCustomer(value); setPage(1); }} />}
      <Select aria-label="Lọc theo sản phẩm" className="commerce-selector" placeholder="Tất cả sản phẩm" allowClear showSearch
        optionFilterProp="label" value={productId} loading={products.isFetching}
        options={products.data?.map(row => ({ value: row.id, label: row.name }))}
        onChange={value => { setProduct(value); setTier(undefined); setPage(1); }} />
      {productId && <Select aria-label="Lọc theo cấp dịch vụ" className="commerce-selector" placeholder="Tất cả cấp dịch vụ" allowClear
        value={tierId} loading={tiers.isFetching} options={tiers.data?.map(row => ({ value: row.id, label: row.name }))}
        onChange={value => { setTier(value); setPage(1); }} />}
      <Select aria-label="Lọc theo trạng thái gói" className="catalog-status" placeholder="Tất cả trạng thái" allowClear
        value={lifecycle} options={conditions} onChange={value => { setLifecycle(value); setPage(1); }} />
      <label className="commerce-date">Có hiệu lực lúc 00:00
        <Input type="date" min="0001-01-01" max="9999-12-31" value={validOn}
          onChange={event => { setValidOn(event.target.value); setPage(1); }} />
      </label>
      {(products.isError || tiers.isError) && <ErrorState error={products.error ?? tiers.error}
        retry={() => { if (products.isError) void products.refetch(); if (tiers.isError) void tiers.refetch(); }} />}
    </>} columns={[
      ...(!customerId ? [{ title: "Khách hàng", render: (_: unknown, row: Subscription) => <CustomerLink id={row.client_id} name={row.customer_name} /> }] : []),
      { title: "Gói dịch vụ", render: (_, row) => <>
        <Link to={subscriptionLink(row.client_id, row.id)}>{row.plan_name}</Link>
        <div className="metadata">{row.product_name}{row.tier_name && ` · ${row.tier_name}`} · v{row.version}</div>
      </> },
      { title: "Điều khoản", render: (_, row) => <>{price(row)}<div className="metadata">{durationLabel(row.duration_seconds)}</div></> },
      { title: "Trạng thái", render: (_, row) => <State value={lifecycleLabel(row.lifecycle_condition)} /> },
      { title: "Có hiệu lực đến", render: (_, row) => when(row.expires_at) },
      { title: "Nguồn riêng", render: (_, row) => row.allocation
        ? <Link to={`/sources/${row.allocation.sourceId}?tab=allocation`}>{row.allocation.sourceName}</Link>
        : "Chưa phân bổ" },
    ]} />;
}

export function SubscriptionDetail() {
  const { customerId = "", subscriptionId = "" } = useParams();
  const query = useCommerceRead<Subscription & { model_rights: { productModelId: string; publicModelId: string }[] }>(
    subscriptionPath(customerId, subscriptionId));
  return <QueryContent query={query}>{row => <SubscriptionRecord key={row.id} row={row} />}</QueryContent>;
}

function SubscriptionRecord({ row }: { row: Subscription & { model_rights: { productModelId: string; publicModelId: string }[] } }) {
  const [revoking, setRevoking] = useState(false);
  const refresh = useCommerceRefresh();
  const { message } = App.useApp();
  return <>
    <PageTitle title={row.plan_name} description={row.commercial_kind === "LEGACY_CREDIT" ? "Quyền sử dụng Credit cũ" : "Chi tiết gói đăng ký"}
      action={<Link to={`/customers/${row.client_id}?tab=subscriptions`}>Gói đăng ký của khách hàng</Link>} />
    <section className="surface source-panel">
      {row.allocation && <RecordScope synthetic={row.allocation.syntheticOnly} internal={row.allocation.internalGrant}
        complimentary={row.allocation.grantOrigin === "COMPLIMENTARY"} />}
      {!row.customer_active && <Alert type="warning" showIcon title="Tài khoản khách hàng đã bị tắt. Các khóa của họ không thể xác thực." />}
      <RecordDetails fields={[
        identifierField("ID quyền sử dụng", row.id),
        ["Khách hàng", <CustomerLink id={row.client_id} name={row.customer_name} />],
        identifierField("ID khách hàng", row.client_id),
        ["Trạng thái", <State value={lifecycleLabel(row.lifecycle_condition)} />],
        ["Quyền truy cập của khóa theo gói", <EffectiveAccess customerId={row.client_id} subscriptionId={row.id} />],
        ["Sản phẩm", <Link to={`/catalog/products/${row.product_id}`}>{row.product_name}</Link>],
        ["Cấp dịch vụ đã mua", row.tier_name ?? "—"],
        ["Phiên bản gói", <Link to={planHref(row)}>{row.plan_name} · v{row.version}</Link>],
        identifierField("ID phiên bản gói", row.plan_version_id),
        row.allocation?.grantOrigin === "COMPLIMENTARY"
          ? ["Giá niêm yết", `${row.price_amount} ${row.currency}`]
          : ["Giá đã mua", price(row)],
        ["Thời hạn đã mua", durationLabel(row.duration_seconds)],
        ["Bắt đầu", when(row.starts_at)],
        ["Đã kích hoạt", when(row.activated_at)],
        ["Có hiệu lực đến", when(row.expires_at)],
        ["Đã thu hồi", when(row.revoked_at)],
        ["Quyền truy cập mô hình", row.model_access_policy === "INHERIT_SOURCE" ? "Kế thừa từ nguồn được gán" : <>
          Quyền mô hình được chỉ định trước đây
          {row.model_rights.length ? <ul>{row.model_rights.map(right => <li key={right.productModelId}><code>{right.publicModelId}</code></li>)}</ul>
            : <div>Chưa ghi nhận quyền mô hình được chỉ định.</div>}
        </>],
      ]} />
      {row.lifecycle_condition !== "REVOKED" && <Button danger onClick={() => setRevoking(true)}>Thu hồi gói đăng ký</Button>}
    </section>
    <section className="surface source-panel commerce-section">
      <h2>Nguồn riêng và bàn giao</h2>
      {row.allocation ? <SubscriptionSource allocation={row.allocation} /> : <p>Chưa ghi nhận phân bổ riêng cho quyền sử dụng này.</p>}
    </section>
    {revoking && <ActionDrawer<{ reason: string }> title="Thu hồi gói đăng ký" action="Thu hồi gói đăng ký" danger close={() => setRevoking(false)}
      submit={async ({ reason }) => {
        await api.request(`${subscriptionPath(row.client_id, row.id)}/revoke`, { method: "POST", body: { reason: reason.trim() } });
        await refresh();
        message.success("Đã thu hồi gói đăng ký.");
      }}>
      <p>Thu hồi sẽ chấm dứt vĩnh viễn quyền truy cập gói này. Hạn mức nguồn vẫn được phân bổ và các gói khác giữ nguyên trạng thái.</p>
      <Form.Item label="Lý do" name="reason" rules={[{ required: true, whitespace: true }, { max: 300 }]}>
        <Input.TextArea maxLength={300} rows={3} />
      </Form.Item>
    </ActionDrawer>}
  </>;
}

function SubscriptionSource({ allocation }: { allocation: SubscriptionAllocation }) {
  return <RecordDetails fields={[
    identifierField("ID phân bổ", allocation.allocationId),
    ["Nguồn", <Link to={`/sources/${allocation.sourceId}?tab=allocation`}>{allocation.sourceName}</Link>],
    identifierField("ID nguồn", allocation.sourceId),
    ["Trạng thái nguồn", <State value={label(allocation.sourceStatus)} />],
    ["Hiệu lực nguồn", when(allocation.sourceExpiresAt)],
    ["Lượt giữ hạn mức", <State value={label(allocation.claimState)} />],
    identifierField("ID hạn mức chuẩn", allocation.allowanceId),
    ["Lượt gán", allocation.assignmentEndedAt ? `Đã kết thúc ${when(allocation.assignmentEndedAt)}` : "Lượt gán hiện tại"],
    ["Đơn hàng", <Link to={`/orders/${allocation.orderId}`}>Xem đơn hàng</Link>],
    identifierField("ID đơn hàng", allocation.orderId),
    ["Thanh toán", allocation.paymentId ? <Link to={`/orders/payments/${allocation.paymentId}`}>Xem thanh toán</Link> : "Chưa ghi nhận thanh toán"],
    identifierField("ID thanh toán", allocation.paymentId),
    ["Khóa giới hạn theo gói", <Link to={keyLink(allocation.customerId, allocation.keyId)}>Xem khóa · lần cấp {allocation.generation}</Link>],
    ["Trạng thái khóa theo gói", <State value={lifecycleLabel(allocation.keyLifecycle)} />],
    identifierField("ID khóa theo gói", allocation.keyId),
    ["Bàn giao khóa", label(allocation.delivery)],
    ["Kiểm tra nguồn", <Space orientation="vertical">
      <Link to={`/sources/${allocation.sourceId}?tab=models`}>Dò mô hình và xác thực Responses</Link>
      <Link to={`/sources/${allocation.sourceId}?tab=eligibility`}>Điều kiện và bằng chứng của nguồn</Link>
    </Space>],
  ]} />;
}
