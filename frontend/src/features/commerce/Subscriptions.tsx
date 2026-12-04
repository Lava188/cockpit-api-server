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
const price = (row: Subscription) => row.allocation?.internalGrant ? "Internal grant" : row.allocation?.grantOrigin === "COMPLIMENTARY" ? "Complimentary grant" : `${row.price_amount} ${row.currency}`;

export function Subscriptions() {
  const [params] = useSearchParams();
  const expiring = params.get("view") === "expiring";
  return <>
    <PageTitle title="Subscriptions" description="Review each customer's package, purchased terms and dedicated Source." />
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
    empty="No subscriptions match this view." toolbar={<>
      {expiring && <Link to="/subscriptions">Clear expiring soon filter</Link>}
      {!customerId && <CustomerPicker value={customer} change={value => { setCustomer(value); setPage(1); }} />}
      <Select aria-label="Filter by product" className="commerce-selector" placeholder="All products" allowClear showSearch
        optionFilterProp="label" value={productId} loading={products.isFetching}
        options={products.data?.map(row => ({ value: row.id, label: row.name }))}
        onChange={value => { setProduct(value); setTier(undefined); setPage(1); }} />
      {productId && <Select aria-label="Filter by service tier" className="commerce-selector" placeholder="All service tiers" allowClear
        value={tierId} loading={tiers.isFetching} options={tiers.data?.map(row => ({ value: row.id, label: row.name }))}
        onChange={value => { setTier(value); setPage(1); }} />}
      <Select aria-label="Filter by subscription status" className="catalog-status" placeholder="All statuses" allowClear
        value={lifecycle} options={conditions} onChange={value => { setLifecycle(value); setPage(1); }} />
      <label className="commerce-date">Valid at 00:00
        <Input type="date" min="0001-01-01" max="9999-12-31" value={validOn}
          onChange={event => { setValidOn(event.target.value); setPage(1); }} />
      </label>
      {(products.isError || tiers.isError) && <ErrorState error={products.error ?? tiers.error}
        retry={() => { if (products.isError) void products.refetch(); if (tiers.isError) void tiers.refetch(); }} />}
    </>} columns={[
      ...(!customerId ? [{ title: "Customer", render: (_: unknown, row: Subscription) => <CustomerLink id={row.client_id} name={row.customer_name} /> }] : []),
      { title: "Package", render: (_, row) => <>
        <Link to={subscriptionLink(row.client_id, row.id)}>{row.plan_name}</Link>
        <div className="metadata">{row.product_name}{row.tier_name && ` · ${row.tier_name}`} · v{row.version}</div>
      </> },
      { title: "Terms", render: (_, row) => <>{price(row)}<div className="metadata">{durationLabel(row.duration_seconds)}</div></> },
      { title: "Status", render: (_, row) => <State value={lifecycleLabel(row.lifecycle_condition)} /> },
      { title: "Valid until", render: (_, row) => when(row.expires_at) },
      { title: "Dedicated Source", render: (_, row) => row.allocation
        ? <Link to={`/sources/${row.allocation.sourceId}?tab=allocation`}>{row.allocation.sourceName}</Link>
        : "No allocation" },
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
    <PageTitle title={row.plan_name} description={row.commercial_kind === "LEGACY_CREDIT" ? "Historical Credit entitlement" : "Subscription details"}
      action={<Link to={`/customers/${row.client_id}?tab=subscriptions`}>Customer subscriptions</Link>} />
    <section className="surface source-panel">
      {row.allocation && <RecordScope synthetic={row.allocation.syntheticOnly} internal={row.allocation.internalGrant}
        complimentary={row.allocation.grantOrigin === "COMPLIMENTARY"} />}
      {!row.customer_active && <Alert type="warning" showIcon title="Customer disabled. Their keys cannot authenticate." />}
      <RecordDetails fields={[
        identifierField("Entitlement ID", row.id),
        ["Customer", <CustomerLink id={row.client_id} name={row.customer_name} />],
        identifierField("Customer ID", row.client_id),
        ["Status", <State value={lifecycleLabel(row.lifecycle_condition)} />],
        ["Package key access", <EffectiveAccess customerId={row.client_id} subscriptionId={row.id} />],
        ["Product", <Link to={`/catalog/products/${row.product_id}`}>{row.product_name}</Link>],
        ["Purchased service tier", row.tier_name ?? "—"],
        ["Plan version", <Link to={planHref(row)}>{row.plan_name} · v{row.version}</Link>],
        identifierField("Plan Version ID", row.plan_version_id),
        row.allocation?.grantOrigin === "COMPLIMENTARY"
          ? ["Catalog amount", `${row.price_amount} ${row.currency}`]
          : ["Purchased amount", price(row)],
        ["Purchased duration", durationLabel(row.duration_seconds)],
        ["Starts", when(row.starts_at)],
        ["Activated", when(row.activated_at)],
        ["Valid until", when(row.expires_at)],
        ["Revoked", when(row.revoked_at)],
        ["Model access", row.model_access_policy === "INHERIT_SOURCE" ? "Inherited from the assigned Source" : <>
          Historical explicit rights
          {row.model_rights.length ? <ul>{row.model_rights.map(right => <li key={right.productModelId}><code>{right.publicModelId}</code></li>)}</ul>
            : <div>No explicit model rights recorded.</div>}
        </>],
      ]} />
      {row.lifecycle_condition !== "REVOKED" && <Button danger onClick={() => setRevoking(true)}>Revoke subscription</Button>}
    </section>
    <section className="surface source-panel commerce-section">
      <h2>Dedicated Source and delivery</h2>
      {row.allocation ? <SubscriptionSource allocation={row.allocation} /> : <p>No dedicated allocation is recorded for this entitlement.</p>}
    </section>
    {revoking && <ActionDrawer<{ reason: string }> title="Revoke subscription" action="Revoke subscription" danger close={() => setRevoking(false)}
      submit={async ({ reason }) => {
        await api.request(`${subscriptionPath(row.client_id, row.id)}/revoke`, { method: "POST", body: { reason: reason.trim() } });
        await refresh();
        message.success("Subscription revoked.");
      }}>
      <p>Revocation permanently ends access to this package. Its Source allowance remains allocated and other packages keep their own status.</p>
      <Form.Item label="Reason" name="reason" rules={[{ required: true, whitespace: true }, { max: 300 }]}>
        <Input.TextArea maxLength={300} rows={3} />
      </Form.Item>
    </ActionDrawer>}
  </>;
}

function SubscriptionSource({ allocation }: { allocation: SubscriptionAllocation }) {
  return <RecordDetails fields={[
    identifierField("Allocation ID", allocation.allocationId),
    ["Source", <Link to={`/sources/${allocation.sourceId}?tab=allocation`}>{allocation.sourceName}</Link>],
    identifierField("Source ID", allocation.sourceId),
    ["Source status", <State value={label(allocation.sourceStatus)} />],
    ["Source validity", when(allocation.sourceExpiresAt)],
    ["Allowance claim", <State value={label(allocation.claimState)} />],
    identifierField("Canonical Allowance ID", allocation.allowanceId),
    ["Assignment", allocation.assignmentEndedAt ? `Ended ${when(allocation.assignmentEndedAt)}` : "Current assignment"],
    ["Order", <Link to={`/orders/${allocation.orderId}`}>View order</Link>],
    identifierField("Order ID", allocation.orderId),
    ["Payment", allocation.paymentId ? <Link to={`/orders/payments/${allocation.paymentId}`}>View payment</Link> : "No payment recorded"],
    identifierField("Payment ID", allocation.paymentId),
    ["Restricted package key", <Link to={keyLink(allocation.customerId, allocation.keyId)}>View key · generation {allocation.generation}</Link>],
    ["Package key status", <State value={lifecycleLabel(allocation.keyLifecycle)} />],
    identifierField("Package Key ID", allocation.keyId),
    ["Key delivery", label(allocation.delivery)],
    ["Source checks", <Space orientation="vertical">
      <Link to={`/sources/${allocation.sourceId}?tab=models`}>Source discovery and Responses validation</Link>
      <Link to={`/sources/${allocation.sourceId}?tab=eligibility`}>Source eligibility and evidence</Link>
    </Space>],
  ]} />;
}
