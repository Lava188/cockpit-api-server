import { CopyableValue, identifierField } from "../../components/IdentifierValue";
import { useState } from "react";
import { Alert, App, Button, Segmented, Tabs } from "antd";
import { Link, useParams, useSearchParams } from "react-router";
import { api, ApiError } from "../../api/client";
import { PageTitle } from "../../components/shared";
import { CatalogTable, QueryContent } from "../catalog/shared";
import { durationLabel } from "../catalog/terms";
import { label } from "../sources/data";
import { keyLink, subscriptionLink, useCommercePage, useCommerceRead, useCommerceRefresh, type Allocation, type Fulfillment, type Order, type Payment } from "./data";
import { CustomerLink, CustomerPicker, EffectiveAccess, lifecycleLabel, RecordDetails, RecordScope, State, when } from "./shared";

function orderPayment(order: Order) {
  if (order.internalGrant || order.reason === "COMPLIMENTARY_GRANT") return "No payment required";
  if (["FULFILLED", "PAID_PENDING_FULFILLMENT"].includes(order.status)) return "Paid";
  if (order.paymentFactCount || order.status === "PAYMENT_RECONCILIATION") return "Needs reconciliation";
  if (order.status === "EXPIRED") return "Expired";
  return "Unpaid";
}

function orderFulfillment(order: Order) {
  if (order.fulfillment) return "Fulfilled";
  if (order.reviewRequired || order.status === "PAYMENT_RECONCILIATION") return "Needs attention";
  if (["CANCELLED", "EXPIRED"].includes(order.status)) return "Cancelled";
  return "Pending";
}

const paymentFulfillment = (payment: Payment) => ({
  FULFILLED: "Fulfilled", REVIEW: "Needs attention", OUTSTANDING: "Pending",
})[payment.fulfillment];

const orderLink = (id: string) => `/orders/${id}`;
const paymentLink = (id: string) => `/orders/payments/${id}`;
const shortId = (id: string) => id.slice(0, 8);

const reasonLabels: Record<string, string> = {
  COMPLIMENTARY_GRANT: "Complimentary grant",
  INTERNAL_GRANT: "Owner-authorized internal grant",
  ADDITIONAL_PAYMENT: "Another verified payment is linked to this order.",
  PRICE_MISMATCH: "The recorded amount differs from the order.",
  CURRENCY_MISMATCH: "The recorded currency differs from the order.",
  PURCHASED_INTERVAL_ELAPSED: "The purchased validity interval has elapsed.",
  COMPATIBILITY_LOST: "The Source no longer satisfies the fulfillment conditions.",
};
const reasonText = (value: string) => reasonLabels[value] ?? label(value);

export function OrdersAndPayments() {
  const [params, setParams] = useSearchParams();
  return <>
    <PageTitle title="Orders & Payments" description="Review reservations, verified payment records and delivery outcomes." />
    <Alert type="info" showIcon title="Eligible Telegram checkout exceptions can be retried from the Telegram tab." />
    <CommerceTabs key={params.toString()} tab={params.get("tab") ?? undefined} view={params.get("view") ?? undefined}
      changeTab={tab => setParams(tab === "orders" ? {} : { tab }, { replace: true })} />
  </>;
}

export function CommerceTabs({ customerId, tab, view, changeTab }: {
  customerId?: string; tab?: string; view?: string; changeTab?: (value: string) => void;
}) {
  const [localTab, setLocalTab] = useState("orders");
  const requested = tab ?? localTab;
  const tabs = ["payments", "fulfillment", "reservations", ...(!customerId ? ["telegram"] : [])];
  return <Tabs destroyOnHidden className="commerce-tabs"
    activeKey={tabs.includes(requested) ? requested : "orders"}
    onChange={changeTab ?? setLocalTab} items={[
      { key: "orders", label: "Orders", children: <OrdersTable customerId={customerId} reconciliation={view === "reconciliation"} /> },
      { key: "payments", label: "Payments", children: <PaymentsTable customerId={customerId} /> },
      { key: "fulfillment", label: "Fulfillment", children: <FulfillmentTables customerId={customerId} outstanding={view === "outstanding"} /> },
      { key: "reservations", label: "Reservations", children: <OrdersTable key="reservations" customerId={customerId} reservations /> },
      ...(!customerId ? [{ key: "telegram", label: "Telegram", children: <TelegramCommerce /> }] : []),
    ]} />;
}

type TelegramCheckout = {
  id: string; planName: string; planVersionId: string; amount: string; durationSeconds: number;
  customerId: string | null; customerName: string | null; sourceId: string; sourceName: string;
  orderStatus: string; claimState: string; invoiceState: string; paymentState: string;
  requiresReview: boolean; chargeId: string | null; paymentDeadline: string;
  approvalConfirmedAt: string | null; eventTime: string | null;
  environment?: string; refundState?: string | null;
  reference?: string; fulfillmentState?: string; fulfillmentAttempts?: number; fulfillmentReason?: string | null;
  lastFulfillmentAttemptAt?: string | null; nextFulfillmentAttemptAt?: string | null; fulfilledAt?: string | null;
  subscriptionId?: string | null; allowanceId?: string | null; allocationId?: string | null; assignmentId?: string | null;
  keyId?: string | null; deliveryGeneration?: number | null; deliveryState?: string;
  deliveryAttemptedAt?: string | null; deliveryResolvedAt?: string | null; retryToken?: string | null;
};
const telegramDeliveryLabels: Record<string, string> = {
  NOT_STARTED: "Not started",
  PENDING: "Pending",
  SENDING: "Send attempt open",
  TELEGRAM_ACCEPTED: "Accepted by Telegram",
  FAILED: "Telegram rejected the send",
  UNCERTAIN: "Send outcome uncertain",
  RECOVERY_REQUIRED: "Credential recovery required",
};
type TelegramObservation = {
  id: string; checkoutId: string | null; chargeId: string; environment: string; recordedAt: string;
  eventKey: string; amount: string; currency: string; disposition: string; buyerId: string | null;
  eventTime: string; botId: string;
};

function TelegramCommerce() {
  const [view, setView] = useState<"Checkouts" | "Payment evidence" | "Notifications" | "Pilot status">("Checkouts");
  return <>
    <Segmented aria-label="Telegram commerce view" value={view} options={["Checkouts", "Payment evidence", "Notifications", "Pilot status"]} onChange={setView} />
    {view === "Checkouts" && <TelegramCheckoutTable />}
    {view === "Payment evidence" && <TelegramObservationTable />}
    {view === "Notifications" && <TelegramNotificationTable />}
    {view === "Pilot status" && <TelegramPilotStatus />}
  </>;
}

function TelegramCheckoutTable() {
  const [page, setPage] = useState(1);
  const query = useCommercePage<TelegramCheckout>("/admin/telegram-commerce/checkouts", page);
  return <CatalogTable query={query} rowKey="id" page={page} setPage={setPage} width={1300}
    empty="No Telegram checkouts recorded." columns={[
      { title: "Checkout", render: (_, row) => <>
        {["PAID_PENDING_FULFILLMENT", "FULFILLED"].includes(row.orderStatus)
          ? <Link to={orderLink(row.id)}>{row.planName}</Link> : row.planName}
        <div>{row.environment === "prod" ? "Controlled live" : row.environment === "test" ? "Telegram test" : "Environment unavailable"}</div>
        {row.reference && <div><CopyableValue label="Customer order reference" value={row.reference} /></div>}
        <div><CopyableValue label="Checkout ID" value={row.id} /></div>
        <div><CopyableValue label="Plan Version ID" value={row.planVersionId} /></div>
        <div>{row.amount} XTR · {durationLabel(row.durationSeconds)}</div>
        <div>Payment deadline {when(row.paymentDeadline)}</div>
      </> },
      { title: "Customer", render: (_, row) => row.customerId
        ? <CustomerLink id={row.customerId} name={row.customerName ?? undefined} /> : "Buyer unlinked" },
      { title: "Source claim", render: (_, row) => <>
        <Link to={`/sources/${row.sourceId}`}>{row.sourceName}</Link>
        <div>{label(row.claimState)} · {label(row.orderStatus)}</div>
        {row.allowanceId && <div><CopyableValue label="Canonical allowance ID" value={row.allowanceId} /></div>}
        {row.assignmentId && <div><CopyableValue label="Source assignment ID" value={row.assignmentId} /></div>}
        {row.allocationId && <div><CopyableValue label="Allocation ID" value={row.allocationId} /></div>}
      </> },
      { title: "Invoice and payment", render: (_, row) => <>
        <div>{label(row.invoiceState)} · {label(row.paymentState)}</div>
        {row.requiresReview && <State value={["UNRESOLVED", "RECONCILIATION_REQUIRED"].includes(row.paymentState)
          ? "Needs reconciliation" : "Needs attention"} />}
        {row.approvalConfirmedAt && <div>Approval acknowledged {when(row.approvalConfirmedAt)}</div>}
        {row.chargeId && <div><CopyableValue label="Telegram charge ID" value={row.chargeId} /></div>}
        {row.eventTime && <div>Paid {when(row.eventTime)}</div>}
        {row.refundState && <div>Refund {label(row.refundState)}</div>}
        {row.environment === "prod" && ["VERIFIED_PAID", "VERIFIED_AWAITING_ASSOCIATION"].includes(row.paymentState) && !row.refundState && <TelegramRefundButton row={row} />}
      </> },
      { title: "Fulfillment", render: (_, row) => <>
        <State value={row.fulfillmentState ? label(row.fulfillmentState) : "Unavailable"} />
        {row.fulfillmentAttempts ? <div>Attempts {row.fulfillmentAttempts}</div> : null}
        {row.lastFulfillmentAttemptAt && <div>Last attempt {when(row.lastFulfillmentAttemptAt)}</div>}
        {row.nextFulfillmentAttemptAt && <div>Retry after {when(row.nextFulfillmentAttemptAt)}</div>}
        {row.fulfillmentReason && row.fulfillmentState === "NEEDS_ATTENTION" && <div>{reasonText(row.fulfillmentReason)}</div>}
        {row.retryToken && <TelegramRetryButton orderId={row.id} reference={row.reference} retryToken={row.retryToken} />}
        {row.fulfilledAt && <div>{when(row.fulfilledAt)}</div>}
        {row.customerId && row.subscriptionId && <Link to={subscriptionLink(row.customerId, row.subscriptionId)}>View subscription</Link>}
      </> },
      { title: "Credential delivery", render: (_, row) => <>
        <State value={row.deliveryState ? telegramDeliveryLabels[row.deliveryState] ?? "Unavailable" : "Unavailable"} />
        {row.deliveryAttemptedAt && <div>Attempted {when(row.deliveryAttemptedAt)}</div>}
        {row.deliveryResolvedAt && <div>Recorded {when(row.deliveryResolvedAt)}</div>}
        {row.customerId && row.keyId && <Link to={keyLink(row.customerId, row.keyId)}>View key · generation {row.deliveryGeneration}</Link>}
      </> },
    ]} />;
}

function TelegramRetryButton({ orderId, reference, retryToken }: { orderId:string; reference?:string; retryToken:string }) {
  const { modal, message } = App.useApp();
  const refresh = useCommerceRefresh();

  return <Button size="small" onClick={() => modal.confirm({
    title: "Retry fulfillment for this Telegram order?",
    content: `The worker will recheck payment and fulfill the original reserved allowance if eligible.${reference ? " Order " + reference + "." : ""}`,
    okText: "Schedule retry",
    onOk: async () => {
      try {
        await api.request(`/admin/telegram-commerce/checkouts/${encodeURIComponent(orderId)}/retry-fulfillment`,
          { method:"POST", body:{ retryToken } });
        void message.success("Fulfillment retry scheduled. The request is recorded in Audit.");
      } catch (error) {
        const reason = error instanceof ApiError ? error.message : undefined;
        void message.error(reason ?? "Could not schedule fulfillment retry. Review the current checkout status.");
      } finally {
        await refresh();
      }
    },
  })}>Retry fulfillment</Button>;
}

type PilotStatus = {
  polling: { state: string; controlledLive: boolean; lastPollAt: string | null; lastEvidenceAt: string | null };
  commercialGateway: boolean; intakeConfigured: boolean;
  pilot: { maxStars: string; reserved: boolean; history: { state: string; nextOffset: number; checkedAt: string; requestedAt: string | null } | null;
    verifiedRefundXtr: string | null; refundEvidenceCount: number } | null;
};

function TelegramPilotStatus() {
  const query = useCommerceRead<PilotStatus>("/admin/telegram-commerce/pilot",true,15000);
  const { message } = App.useApp();
  const [requesting, setRequesting] = useState(false);
  if (query.isPending) return <p role="status">Loading pilot status…</p>;
  if (query.isError || !query.data?.polling) return <Alert type="warning" title="Pilot status unavailable" />;
  const { polling, pilot, commercialGateway, intakeConfigured } = query.data;
  return <div>
    <div role="status">
      <p>Polling {label(polling.state)}{polling.lastPollAt && " · last poll " + when(polling.lastPollAt)}</p>
      <p>Controlled intake {polling.controlledLive && polling.state === "HEALTHY" ? "enabled"
        : intakeConfigured ? "paused or unavailable" : "disabled"} · Commercial Gateway {commercialGateway ? "configured" : "unavailable"}</p>
      {polling.lastEvidenceAt && <p>Last committed evidence {when(polling.lastEvidenceAt)}</p>}
      {pilot ? <>
        <p>Purchase scope {pilot.reserved ? "used" : "unused"} · One invoice up to {pilot.maxStars} XTR</p>
        <p>History scan {pilot.history ? label(pilot.history.state) + " · offset " + pilot.history.nextOffset
          + " · " + when(pilot.history.checkedAt) : "pending"}</p>
        <p>Refund observations {pilot.refundEvidenceCount} · Verified refunded Stars {pilot.verifiedRefundXtr ?? "none"}</p>
      </> : <p>Pilot scope is unavailable on this Backend.</p>}
    </div>
    {pilot && <Button loading={requesting} disabled={Boolean(pilot.history?.requestedAt)} onClick={async () => {
      setRequesting(true);
      try {
        await api.request("/admin/telegram-commerce/history/recheck", {method: "POST"});
        void message.success("History recheck scheduled.");
      } catch {
        void message.error("Could not schedule a history recheck.");
      } finally {
        setRequesting(false);
        await query.refetch();
      }
    }}>{pilot.history?.requestedAt ? "History recheck queued" : "Recheck Stars history"}</Button>}
  </div>;
}

function TelegramRefundButton({ row }: { row: TelegramCheckout }) {
  const { modal, message } = App.useApp();
  const refresh = useCommerceRefresh();
  return <Button size="small" danger onClick={() => modal.confirm({
    title: "Request Stars refund for this order?",
    content: `Order ${row.reference ?? row.id} · ${row.amount} XTR. Purchased access will be revoked when the request is recorded.`,
    okText: "Request refund and revoke access",
    okButtonProps: { danger: true },
    onOk: async () => {
      try {
        await api.request(`/admin/telegram-commerce/checkouts/${encodeURIComponent(row.id)}/refund`, {
          method: "POST", body: { confirmation: "REFUND_AND_REVOKE_ACCESS" },
        });
        void message.success("Refund request recorded. Check the refund state in this order.");
      } catch {
        void message.error("Could not confirm the refund request. Check the current order state before retrying.");
      } finally {
        await refresh();
      }
    },
  })}>Request Stars refund</Button>;
}

type TelegramNotification = {
  id:string; orderId:string; reference:string; subscriptionId:string|null; environment:string;
  kind:string; state:string; attempts:number; dueAt:string; nextAttemptAt:string|null; reason:string|null;
};

function TelegramNotificationTable() {
  const [page,setPage] = useState(1);
  const query = useCommercePage<TelegramNotification>("/admin/telegram-commerce/notifications",page);
  return <CatalogTable query={query} rowKey="id" page={page} setPage={setPage} width={850}
    empty="No Telegram notifications recorded." columns={[
      { title:"Notification", render:(_,row) => <>{label(row.kind)}<div>{label(row.environment)}</div></> },
      { title:"Order", render:(_,row) => <>
        <CopyableValue label="Customer order reference" value={row.reference} />
        <div><CopyableValue label="Checkout ID" value={row.orderId} /></div>
        {row.subscriptionId && <div><CopyableValue label="Subscription ID" value={row.subscriptionId} /></div>}
      </> },
      { title:"Delivery", render:(_,row) => <>
        <State value={row.state === "ACCEPTED" ? "Accepted by Telegram" : label(row.state)} />
        <div>Attempts {row.attempts}</div>
        {row.reason && <div>{label(row.reason)}</div>}
      </> },
      { title:"Timing", render:(_,row) => <>
        <div>Due {when(row.dueAt)}</div>
        {row.nextAttemptAt && row.attempts>0 && <div>Retry after {when(row.nextAttemptAt)}</div>}
      </> },
    ]} />;
}

function TelegramObservationTable() {
  const [page, setPage] = useState(1);
  const query = useCommercePage<TelegramObservation>("/admin/telegram-commerce/observations", page);
  return <CatalogTable query={query} rowKey="id" page={page} setPage={setPage} width={1000}
    empty="No Telegram payment evidence recorded." columns={[
      { title: "Telegram charge", render: (_, row) => <>
        {row.chargeId ? <CopyableValue label="Telegram charge ID" value={row.chargeId} /> : "Unavailable"}
        <div>{label(row.environment)} · Bot {row.botId}</div>
      </> },
      { title: "Checkout", render: (_, row) => row.checkoutId
        ? <CopyableValue label="Checkout ID" value={row.checkoutId} /> : "Unmatched" },
      { title: "Evidence", render: (_, row) => <>
        <State value={label(row.disposition)} />
        <div>{row.amount} {row.currency} · {row.eventKey}</div>
        {row.buyerId && <div>Buyer {row.buyerId}</div>}
      </> },
      { title: "Times", render: (_, row) => <>
        {/^[0-9]{1,11}$/.test(row.eventTime) && <div>Event {when(new Date(Number(row.eventTime) * 1000).toISOString())}</div>}
        <div>Recorded {when(row.recordedAt)}</div>
      </> },
    ]} />;
}

function OrdersTable({ customerId, reservations, reconciliation }: { customerId?: string; reservations?: boolean; reconciliation?: boolean }) {
  const [page, setPage] = useState(1);
  const [customer, setCustomer] = useState<string>();
  const query = useCommercePage<Order>(reservations ? "/admin/inventory/reservations" : "/admin/orders", page,
    { customerId: customerId ?? customer, attention: reconciliation ? "payment-reconciliation" : undefined });
  return <CatalogTable query={query} rowKey="orderId" page={page} setPage={setPage} width={customerId ? 785 : 895}
    empty={reservations ? "No reserved or quarantined claims in this view." : "No orders in this view."}
    toolbar={!customerId && <>
      {reconciliation && <Link to="/orders">Clear payment reconciliation filter</Link>}
      <CustomerPicker value={customer} change={value => { setCustomer(value); setPage(1); }} />
    </>}
    columns={[
      { title: "Order", render: (_, row) => <>
        <Link to={orderLink(row.orderId)}>{row.planName ?? "View order"} · {shortId(row.orderId)}</Link>
        <div><RecordScope synthetic={row.syntheticOnly} internal={row.internalGrant} complimentary={row.reason === "COMPLIMENTARY_GRANT"} /></div>
      </> },
      ...(!customerId ? [{ title: "Customer", render: (_: unknown, row: Order) => <CustomerLink id={row.customerId} name={row.customerName} /> }] : []),
      { title: "Payment", render: (_, row) => <State value={orderPayment(row)} /> },
      { title: "Fulfillment", render: (_, row) => <State value={orderFulfillment(row)} /> },
      { title: "Claim", render: (_, row) => <State value={label(row.claimState)} /> },
      { title: reservations ? "Payment deadline" : "Created", render: (_, row) => when(reservations ? row.paymentDeadline : row.createdAt) },
    ]} />;
}

function PaymentsTable({ customerId, orderId, obligations = false }: { customerId?: string; orderId?: string; obligations?: boolean }) {
  const [page, setPage] = useState(1);
  const [customer, setCustomer] = useState<string>();
  const query = useCommercePage<Payment>(obligations ? "/admin/fulfillment/obligations" : "/admin/payments", page, { customerId: customerId ?? customer, orderId });
  return <CatalogTable query={query} rowKey="paymentId" page={page} setPage={setPage} width={customerId ? 700 : 820}
    empty={obligations ? "No outstanding payment obligations in this view." : "No verified payment facts in this view."}
    toolbar={!customerId && !orderId && <CustomerPicker value={customer} change={value => { setCustomer(value); setPage(1); }} />}
    columns={[
      { title: "Payment", render: (_, row) => <>
        <Link to={paymentLink(row.paymentId)}>{row.provider} · {shortId(row.paymentId)}</Link>
        <div><RecordScope synthetic={row.syntheticOnly} /></div>
      </> },
      ...(!customerId ? [{ title: "Customer", render: (_: unknown, row: Payment) => <CustomerLink id={row.customerId} name={row.customerName} /> }] : []),
      { title: "Recorded amount", render: (_, row) => `${row.amount} ${row.currency}` },
      { title: "Verified", render: (_, row) => when(row.verifiedAt) },
      { title: "Fulfillment", render: (_, row) => <>
        <State value={paymentFulfillment(row)} />
        {(row.reason || row.exception) && <div className="metadata">{reasonText(row.reason ?? row.exception!)}</div>}
      </> },
    ]} />;
}

function FulfillmentTables({ customerId, outstanding }: { customerId?: string; outstanding?: boolean }) {
  const [kind, setKind] = useState(outstanding ? "obligations" : "delivered");
  return <>
    <Segmented aria-label="Fulfillment records" className="commerce-segment"
      value={kind} onChange={setKind} options={[{ value: "delivered", label: "Fulfilled packages" }, { value: "obligations", label: "Outstanding obligations" }]} />
    {kind === "delivered" ? <AllocationsTable customerId={customerId} /> : <PaymentsTable customerId={customerId} obligations />}
  </>;
}

function AllocationsTable({ customerId }: { customerId?: string }) {
  const [page, setPage] = useState(1);
  const [customer, setCustomer] = useState<string>();
  const query = useCommercePage<Allocation>("/admin/allocations", page, { customerId: customerId ?? customer });
  return <CatalogTable query={query} rowKey="allocationId" page={page} setPage={setPage} width={customerId ? 700 : 815}
    empty="No fulfilled allocations in this view."
    toolbar={!customerId && <CustomerPicker value={customer} change={value => { setCustomer(value); setPage(1); }} />}
    columns={[
      { title: "Order", render: (_, row) => <>
        <Link to={`${orderLink(row.orderId)}#fulfillment`}>Order {shortId(row.orderId)}</Link>
        <div><RecordScope synthetic={row.syntheticOnly} internal={row.internalGrant} /></div>
      </> },
      ...(!customerId ? [{ title: "Customer", render: (_: unknown, row: Allocation) => <CustomerLink id={row.customerId} name={row.customerName} /> }] : []),
      { title: "Source", render: (_, row) => <Link to={`/sources/${row.sourceId}?tab=allocation`}>{row.sourceName ?? "View Source"}</Link> },
      { title: "Subscription", render: (_, row) => <Link to={subscriptionLink(row.customerId, row.entitlementId)}>View subscription</Link> },
      { title: "Fulfilled", render: (_, row) => when(row.fulfilledAt) },
      { title: "Key delivery", render: (_, row) => <State value={row.telegramDeliveryState
        ? telegramDeliveryLabels[row.telegramDeliveryState] ?? "Unavailable" : label(row.delivery)} /> },
    ]} />;
}

export function OrderDetail() {
  const { orderId = "" } = useParams();
  const query = useCommerceRead<Order>(`/admin/orders/${encodeURIComponent(orderId)}`);
  return <QueryContent query={query}>{order => <OrderRecord key={order.orderId} order={order} />}</QueryContent>;
}

function OrderRecord({ order }: { order: Order }) {
  const allocation = useCommerceRead<Allocation>(`/admin/orders/${order.orderId}/allocation`, Boolean(order.fulfillment));
  return <>
    <PageTitle title={`Order ${shortId(order.orderId)}`} description={order.planName ?? "Order records and purchased terms"}
      action={<Link to="/orders">Back to orders</Link>} />
    <section className="surface source-panel">
      <RecordScope synthetic={order.syntheticOnly} internal={order.internalGrant} complimentary={order.reason === "COMPLIMENTARY_GRANT"} />
      {order.outstandingPaymentCount > 0 && <Alert showIcon type="warning"
        title={`${order.outstandingPaymentCount} verified payment ${order.outstandingPaymentCount === 1 ? "fact requires" : "facts require"} fulfillment or review.`} />}
      <RecordDetails fields={[
        identifierField("Order ID", order.orderId),
        ["Customer", <CustomerLink id={order.customerId} name={order.customerName} />],
        identifierField("Customer ID", order.customerId),
        ["Plan version", <Link to={`/catalog/plans/${order.planId}?versionId=${order.planVersionId}`}>{order.planName ?? "Plan"} · v{order.version}</Link>],
        identifierField("Plan Version ID", order.planVersionId),
        identifierField("Plan ID", order.planId),
        identifierField("Product ID", order.productId),
        identifierField("Service Tier ID", order.tierId),
        ["Order amount", order.internalGrant ? "Internal grant" : order.reason === "COMPLIMENTARY_GRANT" ? "Complimentary grant" : `${order.priceAmount} ${order.currency}`],
        ["Duration", durationLabel(order.durationSeconds)],
        ["Created", when(order.createdAt)],
        ["Payment deadline", (order.internalGrant || order.reason === "COMPLIMENTARY_GRANT") ? "Not applicable" : when(order.paymentDeadline)],
        ["Payment", <State value={orderPayment(order)} />],
        ["Payment window closed", (order.internalGrant || order.reason === "COMPLIMENTARY_GRANT") ? "Not applicable" : when(order.paymentClosedAt)],
        ["Fulfillment", <State value={orderFulfillment(order)} />],
        ["Reservation claim", <State value={label(order.claimState)} />],
        identifierField("Canonical Allowance ID", order.allowanceId),
        ["Claimed Source", <Link to={`/sources/${order.sourceId}?tab=allocation`}>View Source</Link>],
        identifierField("Source ID", order.sourceId),
        ["Recorded reason", order.reason ? reasonText(order.reason) : "—"],
      ]} />
    </section>
    <section className="surface source-panel commerce-section" id="fulfillment">
      <h2>Fulfillment</h2>
      {order.fulfillment ? <FulfillmentDetails record={order.fulfillment} /> : <p>No completed fulfillment is recorded.</p>}
      {order.fulfillment && <QueryContent query={allocation}>{row => <RecordDetails fields={[
        ["Allocated Source", <Link to={`/sources/${row.sourceId}?tab=allocation`}>{row.sourceName ?? "View Source"}</Link>],
        identifierField("Assignment ID", row.assignmentId),
      ]} />}</QueryContent>}
    </section>
    <div className="commerce-section">
      <h2>Payment records</h2>
      <PaymentsTable customerId={order.customerId} orderId={order.orderId} />
    </div>
  </>;
}

function FulfillmentDetails({ record, showPayment = true }: { record: Fulfillment; showPayment?: boolean }) {
  const delivery = { ACKNOWLEDGED: "Acknowledged", REQUIRED: "Acknowledgement pending", UNCERTAIN: "Delivery uncertain" };
  return <RecordDetails fields={[
    identifierField("Allocation ID", record.allocationId),
    ["Fulfilled at", when(record.fulfilledAt)],
    ["Subscription", <Link to={subscriptionLink(record.customerId, record.entitlementId)}>View subscription</Link>],
    identifierField("Entitlement ID", record.entitlementId),
    ["Payment used for fulfillment", record.paymentId ? <Link to={paymentLink(record.paymentId)}>View payment</Link> : "No payment recorded"],
    ...(showPayment ? [identifierField("Payment ID used for fulfillment", record.paymentId)] : []),
    ["Subscription status", <State value={lifecycleLabel(record.subscriptionLifecycle)} />],
    ["Restricted package key", <Link to={keyLink(record.customerId, record.keyId)}>View key · generation {record.generation}</Link>],
    identifierField("Package Key ID", record.keyId),
    ["Package key status", <State value={lifecycleLabel(record.keyLifecycle)} />],
    ["Package key access", <EffectiveAccess customerId={record.customerId} subscriptionId={record.entitlementId} />],
    ["Key delivery", <State value={record.telegramDeliveryState
      ? telegramDeliveryLabels[record.telegramDeliveryState] ?? "Unavailable" : delivery[record.delivery]} />],
  ]} />;
}

export function PaymentDetail() {
  const { paymentId = "" } = useParams();
  const query = useCommerceRead<Payment>(`/admin/payments/${encodeURIComponent(paymentId)}`);
  return <QueryContent query={query}>{payment => <PaymentRecord record={payment} />}</QueryContent>;
}

function PaymentRecord({ record }: { record: Payment }) {
  const order = useCommerceRead<Order>(`/admin/orders/${record.orderId}`, record.fulfillment === "FULFILLED");
  return <>
    <PageTitle title={`Payment ${shortId(record.paymentId)}`} description="Verified payment fact and fulfillment outcome."
      action={<Link to="/orders?tab=payments">Back to payments</Link>} />
    <section className="surface source-panel">
      {record.syntheticOnly && <Alert type="warning" showIcon title="Synthetic payment fixture. No real money was received." />}
      <RecordDetails fields={[
        identifierField("Payment ID", record.paymentId),
        ["Customer", <CustomerLink id={record.customerId} name={record.customerName} />],
        ["Order", <Link to={orderLink(record.orderId)}>View order</Link>],
        identifierField("Order ID", record.orderId),
        ["Recorded amount", `${record.amount} ${record.currency}`],
        ["Provider", record.provider],
        ["Merchant realm", record.merchantRealm],
        ["Verification", label(record.verificationMethod)],
        ["Payment succeeded", when(record.succeededAt)],
        ["Fact received", when(record.receivedAt)],
        ["Verified", when(record.verifiedAt)],
        ["Fulfillment", <State value={paymentFulfillment(record)} />],
        ["Exception", record.exception ? reasonText(record.exception) : "—"],
        ["Outstanding reason", record.reason ? reasonText(record.reason) : "—"],
        ["Scheduled retry", when(record.nextRetryAt)],
      ]} />
      {record.fulfillment === "FULFILLED" && <QueryContent query={order}>{result =>
        result.fulfillment?.paymentId === record.paymentId ? <FulfillmentDetails record={result.fulfillment} showPayment={false} /> : null
      }</QueryContent>}
    </section>
  </>;
}
