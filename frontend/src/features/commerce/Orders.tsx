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
import { SePayReview } from "./SePayReview";
import { SePayPlanPrices } from "./SePayPlanPrices";
import { SePayAutoBuy } from "./SePayAutoBuy";
import { CustomerLink, CustomerPicker, EffectiveAccess, lifecycleLabel, RecordDetails, RecordScope, State, when } from "./shared";

function orderPayment(order: Order) {
  if (order.internalGrant || order.reason === "COMPLIMENTARY_GRANT") return "Không cần thanh toán";
  if (["FULFILLED", "PAID_PENDING_FULFILLMENT"].includes(order.status)) return "Đã thanh toán";
  if (order.paymentFactCount || order.status === "PAYMENT_RECONCILIATION") return "Cần đối soát";
  if (order.status === "EXPIRED") return "Hết hạn";
  return "Chưa thanh toán";
}

function orderFulfillment(order: Order) {
  if (order.fulfillment) return "Đã giao gói";
  if (order.reviewRequired || order.status === "PAYMENT_RECONCILIATION") return "Cần xử lý";
  if (["CANCELLED", "EXPIRED"].includes(order.status)) return "Đã hủy";
  return "Đang chờ";
}

const paymentFulfillment = (payment: Payment) => ({
  FULFILLED: "Đã giao gói", REVIEW: "Cần xử lý", OUTSTANDING: "Đang chờ",
})[payment.fulfillment];

const orderLink = (id: string) => `/orders/${id}`;
const paymentLink = (id: string) => `/orders/payments/${id}`;
const shortId = (id: string) => id.slice(0, 8);

const reasonLabels: Record<string, string> = {
  COMPLIMENTARY_GRANT: "Cấp miễn phí",
  INTERNAL_GRANT: "Cấp nội bộ đã được chủ hệ thống phê duyệt",
  ADDITIONAL_PAYMENT: "Đơn này đã liên kết với một khoản thanh toán đã xác minh khác.",
  PRICE_MISMATCH: "Số tiền ghi nhận khác với đơn hàng.",
  CURRENCY_MISMATCH: "Đơn vị tiền ghi nhận khác với đơn hàng.",
  PURCHASED_INTERVAL_ELAPSED: "Thời hạn đã mua đã hết.",
  COMPATIBILITY_LOST: "Nguồn không còn đáp ứng điều kiện giao gói.",
};
const reasonText = (value: string) => reasonLabels[value] ?? label(value);

export function OrdersAndPayments() {
  const [params, setParams] = useSearchParams();
  return <>
    <PageTitle title="Đơn hàng & thanh toán" description="Xem giữ chỗ, thanh toán đã xác minh và kết quả giao gói." />
    <Alert type="info" showIcon title="Có thể thử lại các phiên thanh toán đủ điều kiện trong thẻ Telegram." />
    <CommerceTabs key={params.toString()} tab={params.get("tab") ?? undefined} view={params.get("view") ?? undefined}
      changeTab={tab => setParams(tab === "orders" ? {} : { tab }, { replace: true })} />
  </>;
}

export function CommerceTabs({ customerId, tab, view, changeTab }: {
  customerId?: string; tab?: string; view?: string; changeTab?: (value: string) => void;
}) {
  const [localTab, setLocalTab] = useState("orders");
  const requested = tab ?? localTab;
  const tabs = ["payments", "fulfillment", "reservations", ...(!customerId ? ["telegram", "sepay"] : [])];
  return <Tabs destroyOnHidden className="commerce-tabs"
    activeKey={tabs.includes(requested) ? requested : "orders"}
    onChange={changeTab ?? setLocalTab} items={[
      { key: "orders", label: "Đơn hàng", children: <OrdersTable customerId={customerId} reconciliation={view === "reconciliation"} /> },
      { key: "payments", label: "Thanh toán", children: <PaymentsTable customerId={customerId} /> },
      { key: "fulfillment", label: "Giao gói", children: <FulfillmentTables customerId={customerId} outstanding={view === "outstanding"} /> },
      { key: "reservations", label: "Giữ chỗ", children: <OrdersTable key="reservations" customerId={customerId} reservations /> },
      ...(!customerId ? [
        { key: "telegram", label: "Telegram", children: <TelegramCommerce /> },
        { key: "sepay", label: "SePay", children: <><SePayReview /><SePayPlanPrices /><SePayAutoBuy /></> },
      ] : []),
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
  NOT_STARTED: "Chưa bắt đầu",
  PENDING: "Đang chờ",
  SENDING: "Đang gửi",
  TELEGRAM_ACCEPTED: "Telegram đã tiếp nhận",
  FAILED: "Telegram từ chối gửi",
  UNCERTAIN: "Chưa rõ kết quả gửi",
  RECOVERY_REQUIRED: "Cần khôi phục thông tin truy cập",
};
type TelegramObservation = {
  id: string; checkoutId: string | null; chargeId: string; environment: string; recordedAt: string;
  eventKey: string; amount: string; currency: string; disposition: string; buyerId: string | null;
  eventTime: string; botId: string;
};

function TelegramCommerce() {
  const [view, setView] = useState("checkouts");
  return <>
    <Segmented aria-label="Giao dịch Telegram" value={view} options={[
      { value: "checkouts", label: "Phiên thanh toán" },
      { value: "payment", label: "Bằng chứng thanh toán" },
      { value: "notifications", label: "Thông báo" },
      { value: "pilot", label: "Trạng thái thí điểm" },
    ]} onChange={setView} />
    {view === "checkouts" && <TelegramCheckoutTable />}
    {view === "payment" && <TelegramObservationTable />}
    {view === "notifications" && <TelegramNotificationTable />}
    {view === "pilot" && <TelegramPilotStatus />}
  </>;
}

function TelegramCheckoutTable() {
  const [page, setPage] = useState(1);
  const query = useCommercePage<TelegramCheckout>("/admin/telegram-commerce/checkouts", page);
  return <CatalogTable query={query} rowKey="id" page={page} setPage={setPage} width={1300}
    empty="Chưa ghi nhận phiên thanh toán Telegram." columns={[
      { title: "Phiên thanh toán", render: (_, row) => <>
        {["PAID_PENDING_FULFILLMENT", "FULFILLED"].includes(row.orderStatus)
          ? <Link to={orderLink(row.id)}>{row.planName}</Link> : row.planName}
        <div>{row.environment === "prod" ? "Thực tế có kiểm soát" : row.environment === "test" ? "Kiểm thử Telegram" : "Môi trường không khả dụng"}</div>
        {row.reference && <div><CopyableValue label="Mã tham chiếu đơn khách hàng" value={row.reference} /></div>}
        <div><CopyableValue label="ID phiên thanh toán" value={row.id} /></div>
        <div><CopyableValue label="ID phiên bản gói" value={row.planVersionId} /></div>
        <div>{row.amount} XTR · {durationLabel(row.durationSeconds)}</div>
        <div>Hạn thanh toán {when(row.paymentDeadline)}</div>
      </> },
      { title: "Khách hàng", render: (_, row) => row.customerId
        ? <CustomerLink id={row.customerId} name={row.customerName ?? undefined} /> : "Chưa liên kết người mua" },
      { title: "Lượt giữ hạn mức nguồn", render: (_, row) => <>
        <Link to={`/sources/${row.sourceId}`}>{row.sourceName}</Link>
        <div>{label(row.claimState)} · {label(row.orderStatus)}</div>
        {row.allowanceId && <div><CopyableValue label="ID hạn mức chuẩn" value={row.allowanceId} /></div>}
        {row.assignmentId && <div><CopyableValue label="ID lượt gán nguồn" value={row.assignmentId} /></div>}
        {row.allocationId && <div><CopyableValue label="ID phân bổ" value={row.allocationId} /></div>}
      </> },
      { title: "Hóa đơn và thanh toán", render: (_, row) => <>
        <div>{label(row.invoiceState)} · {label(row.paymentState)}</div>
        {row.requiresReview && <State value={["UNRESOLVED", "RECONCILIATION_REQUIRED"].includes(row.paymentState)
          ? "Cần đối soát" : "Cần xử lý"} />}
        {row.approvalConfirmedAt && <div>Đã xác nhận phê duyệt {when(row.approvalConfirmedAt)}</div>}
        {row.chargeId && <div><CopyableValue label="ID giao dịch Telegram" value={row.chargeId} /></div>}
        {row.eventTime && <div>Đã thanh toán {when(row.eventTime)}</div>}
        {row.refundState && <div>Hoàn tiền {label(row.refundState)}</div>}
        {row.environment === "prod" && ["VERIFIED_PAID", "VERIFIED_AWAITING_ASSOCIATION"].includes(row.paymentState) && !row.refundState && <TelegramRefundButton row={row} />}
      </> },
      { title: "Giao gói", render: (_, row) => <>
        <State value={row.fulfillmentState ? label(row.fulfillmentState) : "Không khả dụng"} />
        {row.fulfillmentAttempts ? <div>Lượt thử {row.fulfillmentAttempts}</div> : null}
        {row.lastFulfillmentAttemptAt && <div>Lần thử gần nhất {when(row.lastFulfillmentAttemptAt)}</div>}
        {row.nextFulfillmentAttemptAt && <div>Thử lại sau {when(row.nextFulfillmentAttemptAt)}</div>}
        {row.fulfillmentReason && row.fulfillmentState === "NEEDS_ATTENTION" && <div>{reasonText(row.fulfillmentReason)}</div>}
        {row.retryToken && <TelegramRetryButton orderId={row.id} reference={row.reference} retryToken={row.retryToken} />}
        {row.fulfilledAt && <div>{when(row.fulfilledAt)}</div>}
        {row.customerId && row.subscriptionId && <Link to={subscriptionLink(row.customerId, row.subscriptionId)}>Xem gói đăng ký</Link>}
      </> },
      { title: "Bàn giao thông tin truy cập", render: (_, row) => <>
        <State value={row.deliveryState ? telegramDeliveryLabels[row.deliveryState] ?? "Không khả dụng" : "Không khả dụng"} />
        {row.deliveryAttemptedAt && <div>Đã thử {when(row.deliveryAttemptedAt)}</div>}
        {row.deliveryResolvedAt && <div>Đã ghi nhận {when(row.deliveryResolvedAt)}</div>}
        {row.customerId && row.keyId && <Link to={keyLink(row.customerId, row.keyId)}>Xem khóa · lần cấp {row.deliveryGeneration}</Link>}
      </> },
    ]} />;
}

function TelegramRetryButton({ orderId, reference, retryToken }: { orderId:string; reference?:string; retryToken:string }) {
  const { modal, message } = App.useApp();
  const refresh = useCommerceRefresh();

  return <Button size="small" onClick={() => modal.confirm({
    title: "Thử giao lại gói cho đơn Telegram này?",
    content: `Tiến trình xử lý sẽ kiểm tra lại thanh toán và giao gói với hạn mức ban đầu nếu đủ điều kiện.${reference ? ` Đơn hàng ${reference}.` : ""}`,
    okText: "Lên lịch thử lại",
    onOk: async () => {
      try {
        await api.request(`/admin/telegram-commerce/checkouts/${encodeURIComponent(orderId)}/retry-fulfillment`,
          { method:"POST", body:{ retryToken } });
        void message.success("Đã lên lịch giao lại. Yêu cầu đã được lưu trong nhật ký quản trị.");
      } catch (error) {
        const reason = error instanceof ApiError ? error.message : undefined;
        void message.error(reason ?? "Không lên lịch giao lại được. Hãy kiểm tra trạng thái phiên thanh toán.");
      } finally {
        await refresh();
      }
    },
  })}>Thử giao lại gói</Button>;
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
  if (query.isPending) return <p role="status">Đang tải trạng thái thí điểm…</p>;
  if (query.isError || !query.data?.polling) return <Alert type="warning" title="Không xem được trạng thái thí điểm" />;
  const { polling, pilot, commercialGateway, intakeConfigured } = query.data;
  return <div>
    <div role="status">
      <p>Kiểm tra định kỳ {label(polling.state)}{polling.lastPollAt && ` · kiểm tra lần cuối ${when(polling.lastPollAt)}`}</p>
      <p>Tiếp nhận có kiểm soát {polling.controlledLive && polling.state === "HEALTHY" ? "đã bật"
        : intakeConfigured ? "đang tạm dừng hoặc không khả dụng" : "đã tắt"} · Gateway thương mại {commercialGateway ? "đã cấu hình" : "không khả dụng"}</p>
      {polling.lastEvidenceAt && <p>Bằng chứng ghi nhận gần nhất {when(polling.lastEvidenceAt)}</p>}
      {pilot ? <>
        <p>Phạm vi mua hàng {pilot.reserved ? "đã dùng" : "chưa dùng"} · Mỗi hóa đơn tối đa {pilot.maxStars} XTR</p>
        <p>Quét lịch sử {pilot.history ? label(pilot.history.state) + " · vị trí bắt đầu " + pilot.history.nextOffset
          + " · " + when(pilot.history.checkedAt) : "đang chờ"}</p>
        <p>Ghi nhận hoàn tiền {pilot.refundEvidenceCount} · Stars đã hoàn được xác minh {pilot.verifiedRefundXtr ?? "chưa có"}</p>
      </> : <p>Máy chủ này không hỗ trợ phạm vi thí điểm.</p>}
    </div>
    {pilot && <Button loading={requesting} disabled={Boolean(pilot.history?.requestedAt)} onClick={async () => {
      setRequesting(true);
      try {
        await api.request("/admin/telegram-commerce/history/recheck", {method: "POST"});
        void message.success("Đã lên lịch kiểm tra lại lịch sử.");
      } catch {
        void message.error("Không lên lịch kiểm tra lại lịch sử được.");
      } finally {
        setRequesting(false);
        await query.refetch();
      }
    }}>{pilot.history?.requestedAt ? "Đang chờ kiểm tra lại lịch sử" : "Kiểm tra lại lịch sử Stars"}</Button>}
  </div>;
}

function TelegramRefundButton({ row }: { row: TelegramCheckout }) {
  const { modal, message } = App.useApp();
  const refresh = useCommerceRefresh();
  return <Button size="small" danger onClick={() => modal.confirm({
    title: "Yêu cầu hoàn Stars cho đơn này?",
    content: `Đơn hàng ${row.reference ?? row.id} · ${row.amount} XTR. Quyền truy cập đã mua sẽ bị thu hồi khi yêu cầu được ghi nhận.`,
    okText: "Yêu cầu hoàn tiền và thu hồi quyền",
    okButtonProps: { danger: true },
    onOk: async () => {
      try {
        await api.request(`/admin/telegram-commerce/checkouts/${encodeURIComponent(row.id)}/refund`, {
          method: "POST", body: { confirmation: "REFUND_AND_REVOKE_ACCESS" },
        });
        void message.success("Đã ghi nhận yêu cầu hoàn tiền. Hãy theo dõi trạng thái hoàn tiền của đơn này.");
      } catch {
        void message.error("Chưa xác nhận được yêu cầu hoàn tiền. Hãy kiểm tra trạng thái đơn hiện tại trước khi thử lại.");
      } finally {
        await refresh();
      }
    },
  })}>Yêu cầu hoàn Stars</Button>;
}

type TelegramNotification = {
  id:string; orderId:string; reference:string; subscriptionId:string|null; environment:string;
  kind:string; state:string; attempts:number; dueAt:string; nextAttemptAt:string|null; reason:string|null;
};

function TelegramNotificationTable() {
  const [page,setPage] = useState(1);
  const query = useCommercePage<TelegramNotification>("/admin/telegram-commerce/notifications",page);
  return <CatalogTable query={query} rowKey="id" page={page} setPage={setPage} width={850}
    empty="Chưa ghi nhận thông báo Telegram." columns={[
      { title:"Thông báo", render:(_,row) => <>{label(row.kind)}<div>{label(row.environment)}</div></> },
      { title:"Đơn hàng", render:(_,row) => <>
        <CopyableValue label="Mã tham chiếu đơn khách hàng" value={row.reference} />
        <div><CopyableValue label="ID phiên thanh toán" value={row.orderId} /></div>
        {row.subscriptionId && <div><CopyableValue label="ID gói đăng ký" value={row.subscriptionId} /></div>}
      </> },
      { title:"Bàn giao", render:(_,row) => <>
        <State value={row.state === "ACCEPTED" ? "Telegram đã tiếp nhận" : label(row.state)} />
        <div>Lượt thử {row.attempts}</div>
        {row.reason && <div>{label(row.reason)}</div>}
      </> },
      { title:"Thời điểm", render:(_,row) => <>
        <div>Đến hạn {when(row.dueAt)}</div>
        {row.nextAttemptAt && row.attempts>0 && <div>Thử lại sau {when(row.nextAttemptAt)}</div>}
      </> },
    ]} />;
}

function TelegramObservationTable() {
  const [page, setPage] = useState(1);
  const query = useCommercePage<TelegramObservation>("/admin/telegram-commerce/observations", page);
  return <CatalogTable query={query} rowKey="id" page={page} setPage={setPage} width={1000}
    empty="Chưa ghi nhận bằng chứng thanh toán Telegram." columns={[
      { title: "Giao dịch Telegram", render: (_, row) => <>
        {row.chargeId ? <CopyableValue label="ID giao dịch Telegram" value={row.chargeId} /> : "Không khả dụng"}
        <div>{label(row.environment)} · Bot {row.botId}</div>
      </> },
      { title: "Phiên thanh toán", render: (_, row) => row.checkoutId
        ? <CopyableValue label="ID phiên thanh toán" value={row.checkoutId} /> : "Chưa khớp" },
      { title: "Bằng chứng", render: (_, row) => <>
        <State value={label(row.disposition)} />
        <div>{row.amount} {row.currency} · {row.eventKey}</div>
        {row.buyerId && <div>Người mua {row.buyerId}</div>}
      </> },
      { title: "Thời điểm", render: (_, row) => <>
        {/^[0-9]{1,11}$/.test(row.eventTime) && <div>Sự kiện {when(new Date(Number(row.eventTime) * 1000).toISOString())}</div>}
        <div>Đã ghi nhận {when(row.recordedAt)}</div>
      </> },
    ]} />;
}

function OrdersTable({ customerId, reservations, reconciliation }: { customerId?: string; reservations?: boolean; reconciliation?: boolean }) {
  const [page, setPage] = useState(1);
  const [customer, setCustomer] = useState<string>();
  const query = useCommercePage<Order>(reservations ? "/admin/inventory/reservations" : "/admin/orders", page,
    { customerId: customerId ?? customer, attention: reconciliation ? "payment-reconciliation" : undefined });
  return <CatalogTable query={query} rowKey="orderId" page={page} setPage={setPage} width={customerId ? 785 : 895}
    empty={reservations ? "Không có lượt giữ hạn mức đang được giữ chỗ hoặc cách ly." : "Không có đơn hàng phù hợp."}
    toolbar={!customerId && <>
      {reconciliation && <Link to="/orders">Bỏ lọc đối soát thanh toán</Link>}
      <CustomerPicker value={customer} change={value => { setCustomer(value); setPage(1); }} />
    </>}
    columns={[
      { title: "Đơn hàng", render: (_, row) => <>
        <Link to={orderLink(row.orderId)}>{row.planName ?? "Xem đơn hàng"} · {shortId(row.orderId)}</Link>
        <div><RecordScope synthetic={row.syntheticOnly} internal={row.internalGrant} complimentary={row.reason === "COMPLIMENTARY_GRANT"} /></div>
      </> },
      ...(!customerId ? [{ title: "Khách hàng", render: (_: unknown, row: Order) => <CustomerLink id={row.customerId} name={row.customerName} /> }] : []),
      { title: "Thanh toán", render: (_, row) => <State value={orderPayment(row)} /> },
      { title: "Giao gói", render: (_, row) => <State value={orderFulfillment(row)} /> },
      { title: "Lượt giữ hạn mức", render: (_, row) => <State value={label(row.claimState)} /> },
      { title: reservations ? "Hạn thanh toán" : "Ngày tạo", render: (_, row) => when(reservations ? row.paymentDeadline : row.createdAt) },
    ]} />;
}

function PaymentsTable({ customerId, orderId, obligations = false }: { customerId?: string; orderId?: string; obligations?: boolean }) {
  const [page, setPage] = useState(1);
  const [customer, setCustomer] = useState<string>();
  const query = useCommercePage<Payment>(obligations ? "/admin/fulfillment/obligations" : "/admin/payments", page, { customerId: customerId ?? customer, orderId });
  return <CatalogTable query={query} rowKey="paymentId" page={page} setPage={setPage} width={customerId ? 700 : 820}
    empty={obligations ? "Không có nghĩa vụ thanh toán tồn đọng trong mục này." : "Không có bản ghi thanh toán đã xác minh."}
    toolbar={!customerId && !orderId && <CustomerPicker value={customer} change={value => { setCustomer(value); setPage(1); }} />}
    columns={[
      { title: "Thanh toán", render: (_, row) => <>
        <Link to={paymentLink(row.paymentId)}>{row.provider} · {shortId(row.paymentId)}</Link>
        <div><RecordScope synthetic={row.syntheticOnly} /></div>
      </> },
      ...(!customerId ? [{ title: "Khách hàng", render: (_: unknown, row: Payment) => <CustomerLink id={row.customerId} name={row.customerName} /> }] : []),
      { title: "Số tiền ghi nhận", render: (_, row) => `${row.amount} ${row.currency}` },
      { title: "Đã xác minh", render: (_, row) => when(row.verifiedAt) },
      { title: "Giao gói", render: (_, row) => <>
        <State value={paymentFulfillment(row)} />
        {(row.reason || row.exception) && <div className="metadata">{reasonText(row.reason ?? row.exception!)}</div>}
      </> },
    ]} />;
}

function FulfillmentTables({ customerId, outstanding }: { customerId?: string; outstanding?: boolean }) {
  const [kind, setKind] = useState(outstanding ? "obligations" : "delivered");
  return <>
    <Segmented aria-label="Bản ghi giao gói" className="commerce-segment"
      value={kind} onChange={setKind} options={[{ value: "delivered", label: "Gói đã giao" }, { value: "obligations", label: "Nghĩa vụ tồn đọng" }]} />
    {kind === "delivered" ? <AllocationsTable customerId={customerId} /> : <PaymentsTable customerId={customerId} obligations />}
  </>;
}

function AllocationsTable({ customerId }: { customerId?: string }) {
  const [page, setPage] = useState(1);
  const [customer, setCustomer] = useState<string>();
  const query = useCommercePage<Allocation>("/admin/allocations", page, { customerId: customerId ?? customer });
  return <CatalogTable query={query} rowKey="allocationId" page={page} setPage={setPage} width={customerId ? 700 : 815}
    empty="Không có phân bổ đã giao trong mục này."
    toolbar={!customerId && <CustomerPicker value={customer} change={value => { setCustomer(value); setPage(1); }} />}
    columns={[
      { title: "Đơn hàng", render: (_, row) => <>
        <Link to={`${orderLink(row.orderId)}#fulfillment`}>Đơn hàng {shortId(row.orderId)}</Link>
        <div><RecordScope synthetic={row.syntheticOnly} internal={row.internalGrant} /></div>
      </> },
      ...(!customerId ? [{ title: "Khách hàng", render: (_: unknown, row: Allocation) => <CustomerLink id={row.customerId} name={row.customerName} /> }] : []),
      { title: "Nguồn", render: (_, row) => <Link to={`/sources/${row.sourceId}?tab=allocation`}>{row.sourceName ?? "Xem nguồn"}</Link> },
      { title: "Gói đăng ký", render: (_, row) => <Link to={subscriptionLink(row.customerId, row.entitlementId)}>Xem gói đăng ký</Link> },
      { title: "Đã giao gói", render: (_, row) => when(row.fulfilledAt) },
      { title: "Bàn giao khóa", render: (_, row) => <State value={row.telegramDeliveryState
        ? telegramDeliveryLabels[row.telegramDeliveryState] ?? "Không khả dụng" : label(row.delivery)} /> },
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
    <PageTitle title={`Đơn hàng ${shortId(order.orderId)}`} description={order.planName ?? "Thông tin đơn hàng và điều khoản đã mua"}
      action={<Link to="/orders">Quay lại đơn hàng</Link>} />
    <section className="surface source-panel">
      <RecordScope synthetic={order.syntheticOnly} internal={order.internalGrant} complimentary={order.reason === "COMPLIMENTARY_GRANT"} />
      {order.outstandingPaymentCount > 0 && <Alert showIcon type="warning"
        title={`${order.outstandingPaymentCount} khoản thanh toán đã xác minh cần giao gói hoặc rà soát.`} />}
      <RecordDetails fields={[
        identifierField("ID đơn hàng", order.orderId),
        ["Khách hàng", <CustomerLink id={order.customerId} name={order.customerName} />],
        identifierField("ID khách hàng", order.customerId),
        ["Phiên bản gói", <Link to={`/catalog/plans/${order.planId}?versionId=${order.planVersionId}`}>{order.planName ?? "Gói dịch vụ"} · v{order.version}</Link>],
        identifierField("ID phiên bản gói", order.planVersionId),
        identifierField("ID gói dịch vụ", order.planId),
        identifierField("ID sản phẩm", order.productId),
        identifierField("ID cấp dịch vụ", order.tierId),
        ["Giá trị đơn hàng", order.internalGrant ? "Cấp nội bộ" : order.reason === "COMPLIMENTARY_GRANT" ? "Cấp miễn phí" : `${order.priceAmount} ${order.currency}`],
        ["Thời hạn", durationLabel(order.durationSeconds)],
        ["Ngày tạo", when(order.createdAt)],
        ["Hạn thanh toán", (order.internalGrant || order.reason === "COMPLIMENTARY_GRANT") ? "Không áp dụng" : when(order.paymentDeadline)],
        ["Thanh toán", <State value={orderPayment(order)} />],
        ["Đã hết thời gian thanh toán", (order.internalGrant || order.reason === "COMPLIMENTARY_GRANT") ? "Không áp dụng" : when(order.paymentClosedAt)],
        ["Giao gói", <State value={orderFulfillment(order)} />],
        ["Lượt giữ hạn mức", <State value={label(order.claimState)} />],
        identifierField("ID hạn mức chuẩn", order.allowanceId),
        ["Nguồn được giữ hạn mức", <Link to={`/sources/${order.sourceId}?tab=allocation`}>Xem nguồn</Link>],
        identifierField("ID nguồn", order.sourceId),
        ["Lý do ghi nhận", order.reason ? reasonText(order.reason) : "—"],
      ]} />
    </section>
    <section className="surface source-panel commerce-section" id="fulfillment">
      <h2>Giao gói</h2>
      {order.fulfillment ? <FulfillmentDetails record={order.fulfillment} /> : <p>Chưa ghi nhận giao gói hoàn tất.</p>}
      {order.fulfillment && <QueryContent query={allocation}>{row => <RecordDetails fields={[
        ["Nguồn đã phân bổ", <Link to={`/sources/${row.sourceId}?tab=allocation`}>{row.sourceName ?? "Xem nguồn"}</Link>],
        identifierField("ID lượt gán", row.assignmentId),
      ]} />}</QueryContent>}
    </section>
    <div className="commerce-section">
      <h2>Bản ghi thanh toán</h2>
      <PaymentsTable customerId={order.customerId} orderId={order.orderId} />
    </div>
  </>;
}

function FulfillmentDetails({ record, showPayment = true }: { record: Fulfillment; showPayment?: boolean }) {
  const delivery = { ACKNOWLEDGED: "Đã xác nhận", REQUIRED: "Đang chờ xác nhận", UNCERTAIN: "Chưa rõ kết quả bàn giao" };
  return <RecordDetails fields={[
    identifierField("ID phân bổ", record.allocationId),
    ["Giao gói lúc", when(record.fulfilledAt)],
    ["Gói đăng ký", <Link to={subscriptionLink(record.customerId, record.entitlementId)}>Xem gói đăng ký</Link>],
    identifierField("ID quyền sử dụng", record.entitlementId),
    ["Thanh toán dùng để giao gói", record.paymentId ? <Link to={paymentLink(record.paymentId)}>Xem thanh toán</Link> : "Chưa ghi nhận thanh toán"],
    ...(showPayment ? [identifierField("ID thanh toán dùng để giao gói", record.paymentId)] : []),
    ["Trạng thái gói đăng ký", <State value={lifecycleLabel(record.subscriptionLifecycle)} />],
    ["Khóa giới hạn theo gói", <Link to={keyLink(record.customerId, record.keyId)}>Xem khóa · lần cấp {record.generation}</Link>],
    identifierField("ID khóa theo gói", record.keyId),
    ["Trạng thái khóa theo gói", <State value={lifecycleLabel(record.keyLifecycle)} />],
    ["Quyền truy cập của khóa theo gói", <EffectiveAccess customerId={record.customerId} subscriptionId={record.entitlementId} />],
    ["Bàn giao khóa", <State value={record.telegramDeliveryState
      ? telegramDeliveryLabels[record.telegramDeliveryState] ?? "Không khả dụng" : delivery[record.delivery]} />],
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
    <PageTitle title={`Thanh toán ${shortId(record.paymentId)}`} description="Bản ghi thanh toán đã xác minh và kết quả giao gói."
      action={<Link to="/orders?tab=payments">Quay lại thanh toán</Link>} />
    <section className="surface source-panel">
      {record.syntheticOnly && <Alert type="warning" showIcon title="Dữ liệu thanh toán thử, chưa nhận tiền thật." />}
      <RecordDetails fields={[
        identifierField("ID thanh toán", record.paymentId),
        ["Khách hàng", <CustomerLink id={record.customerId} name={record.customerName} />],
        ["Đơn hàng", <Link to={orderLink(record.orderId)}>Xem đơn hàng</Link>],
        identifierField("ID đơn hàng", record.orderId),
        ["Số tiền ghi nhận", `${record.amount} ${record.currency}`],
        ["Nhà cung cấp", record.provider],
        ["Phạm vi tài khoản người bán", record.merchantRealm],
        ["Xác minh", label(record.verificationMethod)],
        ["Thanh toán thành công", when(record.succeededAt)],
        ["Nhận bản ghi lúc", when(record.receivedAt)],
        ["Đã xác minh", when(record.verifiedAt)],
        ["Giao gói", <State value={paymentFulfillment(record)} />],
        ["Bất thường", record.exception ? reasonText(record.exception) : "—"],
        ["Lý do tồn đọng", record.reason ? reasonText(record.reason) : "—"],
        ["Lịch thử lại", when(record.nextRetryAt)],
      ]} />
      {record.fulfillment === "FULFILLED" && <QueryContent query={order}>{result =>
        result.fulfillment?.paymentId === record.paymentId ? <FulfillmentDetails record={result.fulfillment} showPayment={false} /> : null
      }</QueryContent>}
    </section>
  </>;
}
