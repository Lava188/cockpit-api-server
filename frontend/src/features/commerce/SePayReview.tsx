import { App, AutoComplete, Button, Form, Input, Segmented, Select, Space, Table, Tag } from "antd";
import { useEffect, useState, type ReactNode } from "react";
import type { TablePaginationConfig } from "antd";
import { Link } from "react-router";
import { api } from "../../api/client";
import type { Page } from "../../api/contracts";
import { CopyableValue } from "../../components/IdentifierValue";
import { ErrorState } from "../../components/shared";
import { useDebouncedSearch } from "../catalog/shared";
import { label, useSourceRead, type SourceRow } from "../sources/data";
import { useCommerceRead, useCommerceRefresh } from "./data";
import { ActionDrawer, State, when } from "./shared";

type ReviewOrder = {
  reference: string;
  channel: string;
  status: string;
  planName: string;
  amountVnd: string | number;
  createdAt: string;
  expiresAt: string;
  reason?: string | null;
};

type ReviewTransfer = {
  account: string;
  transactionId: string;
  reference?: string | null;
  amountVnd: string | number;
  occurredAt: string;
  receivedAt?: string | null;
  bankReference?: string | null;
  refundBankReference?: string | null;
  refundClaimedAt?: string | null;
  refundConfirmedAt?: string | null;
  refundClaimedBy?: string | null;
  refundClaimedByMe?: boolean | null;
  refundConfirmedBy?: string | null;
  refundAmountVnd?: string | null;
  refundPaidVnd?: string | null;
  refundReferences?: string[] | null;
  refundable?: boolean | null;
  conflict?: boolean | null;
  conflictDigest?: string | null;
  refundPayouts?: { reference: string; amountVnd: string; corrected?: boolean; revision?: number }[] | null;
  channel?: string | null;
  planName?: string | null;
  orderAmountVnd?: string | number | null;
  status: string;
  reason?: string | null;
};

type Summary = {
  attention?: number; openOrders?: number; refundedMatches?: number; pageSize?: number;
  refundPending: number; refundPendingVnd: string; refunded: number; refundedVnd: string;
};
type SourceRequest = { reference: string; planName: string; channel: "web" | "telegram"; amountVnd: string;
  createdAt: string; expiresAt: string };
type Review = { sourceRequests?: { rows: SourceRequest[]; total: number }; orders: ReviewOrder[]; transfers: ReviewTransfer[]; refunds?: ReviewTransfer[]; summary?: Summary };
type ReviewAction = { kind: "retry"; order: ReviewOrder } |
  { kind: "assign" | "refund-claim" | "refund-handover" | "refund-confirm" | "refund-correct" | "conflict-ack"; transfer: ReviewTransfer };
type View = "attention" | "refunding" | "refunded" | "orders";

const root = "/admin/sepay";
const orderPath = (reference: string) => `${root}/orders/${encodeURIComponent(reference)}`;
const amountFormatter = new Intl.NumberFormat("vi-VN");
function amount(value: string | number | null | undefined) {
  if (typeof value === "number" && !Number.isSafeInteger(value)) return "Không khả dụng";
  return /^\d+$/.test(String(value)) ? `${amountFormatter.format(BigInt(value!))} ₫` : "Không khả dụng";
}
const statusLabels: Record<string, string> = {
  awaiting_payment: "Chờ thanh toán",
  pending: "Chờ thanh toán",
  expired: "Hết hạn",
  paid: "Đã thanh toán",
  review: "Cần xử lý",
  unmatched: "Chưa khớp",
  fulfilled: "Đã giao gói",
  accepted: "Đã ghi nhận",
  refund_pending: "Đang chờ hoàn tiền",
  refunded: "Đã hoàn tiền",
};
// Plain-language causes so the operator does not need to know internal codes.
const reasonLabels: Record<string, string> = {
  AMOUNT_MISMATCH: "Sai số tiền",
  UNMATCHED_REFERENCE: "Không có mã đơn hợp lệ",
  LATE_PAYMENT: "Chuyển sau hạn thanh toán",
  BEFORE_CHECKOUT: "Chuyển trước khi tạo đơn",
  ADDITIONAL_PAYMENT: "Chuyển thêm vào đơn đã xử lý",
  BANK_SCOPE_MISMATCH: "Sai tài khoản nhận",
  REFUND_DECISION_REQUIRED: "Đã thu tiền nhưng chưa giao được gói",
  TRANSFER_ID_CONFLICT: "Trùng mã giao dịch nhưng khác nội dung",
  AUTO_BUY_IN_PROGRESS: "Đang tự mua key cho khách (tối đa 25 phút)",
  AUTO_BUY_AMOUNT_MISMATCH: "Tự mua: khách chuyển sai số tiền",
  AUTO_BUY_LATE_PAYMENT: "Tự mua: khách chuyển sau khi mã QR hết hạn",
  AUTO_BUY_TIMEOUT: "Tự mua: quá 25 phút chưa có key",
  AUTO_BUY_PRICE_ABOVE_LIMIT: "Tự mua: giá nguồn cao hơn mức trần",
  AUTO_BUY_QUOTE_FAILED: "Tự mua: không lấy được giá từ nguồn",
  AUTO_BUY_QUOTE_UNAVAILABLE: "Tự mua: không lấy được giá từ nguồn",
  AUTO_BUY_PURCHASE_REFUSED: "Tự mua: hệ thống không cho đặt mua",
  AUTO_BUY_SUPPLIER_DID_NOT_SELL: "Tự mua: nguồn không bán (hết hàng hoặc thiếu số dư)",
  AUTO_BUY_PURCHASE_NEEDS_CHECK: "Tự mua: lần mua cần kiểm tra tay",
  AUTO_BUY_KEY_UNUSABLE: "Tự mua: nguồn trả key không dùng được",
  AUTO_BUY_KEY_FAILED_CHECK: "Tự mua: key mua về không qua kiểm tra",
  AUTO_BUY_KEY_NOT_APPROVED: "Tự mua: key mua về không qua bước tự duyệt",
  AUTO_BUY_KEY_NOT_SELLABLE: "Tự mua: key mua về không đủ điều kiện bán",
  AUTO_BUY_RULE_OFF: "Tự mua: đã bị tắt trước khi kịp mua",
  AUTO_BUY_DAILY_LIMIT: "Tự mua: đã hết lượt trong ngày",
  AUTO_BUY_TOO_MANY_OPEN: "Tự mua: quá nhiều đơn cùng lúc",
};
const reasonText = (reason?: string | null) => reason ? reasonLabels[reason] ?? label(reason) : undefined;
const statusText = (status: string) => statusLabels[status.toLowerCase()] ?? label(status);
const channelText = (channel?: string | null) => channel
  ? ({ web: "Web", telegram: "Telegram" })[channel.toLowerCase()] ?? label(channel) : undefined;
// Whole VND as plain digits only. Separators are refused rather than guessed: "129,000" or "12900.0"
// could mean different amounts depending on the bank's display format.
function parseVnd(value?: string, allowZero = false) {
  const text = value?.trim() ?? "";
  if (!/^\d{1,16}$/.test(text)) return undefined;
  const parsed = BigInt(text);
  return parsed > 0n || (allowZero && parsed === 0n) ? parsed : undefined;
}
const remaining = (row: ReviewTransfer) =>
  BigInt(String(row.amountVnd)) - BigInt(/^\d+$/.test(row.refundPaidVnd ?? "") ? row.refundPaidVnd! : "0");
type Offsets = { attentionOffset: number; refundingOffset: number; refundedOffset: number };
const transferKey = (row: ReviewTransfer) => JSON.stringify([row.account, row.transactionId]);
const sameTransfer = (a: ReviewTransfer, b: ReviewTransfer) => a.account === b.account && a.transactionId === b.transactionId;
const awaitingPayment = (row: ReviewOrder) => ["pending", "awaiting_payment", "expired"].includes(row.status.toLowerCase());
const canRetry = (row: ReviewOrder) => row.status.toLowerCase() === "review" && !row.reason?.startsWith("AMOUNT_MISMATCH");
const needsReview = (row: ReviewTransfer) => ["review", "unmatched"].includes(row.status.toLowerCase());
const awaitingRefund = (row: ReviewTransfer) => row.status.toLowerCase() === "refund_pending";
// Only the admin who started a refund pays it out; anyone else must take it over explicitly.
const mineToPay = (row: ReviewTransfer) => awaitingRefund(row) && row.refundClaimedByMe === true;
// The claimant may correct a recorded payout, including one that wrongly completed the refund.
const canCorrect = (row: ReviewTransfer) => row.refundClaimedByMe === true && Boolean(row.refundPayouts?.length)
  && ["refund_pending", "refunded"].includes(row.status.toLowerCase());

function canClaimRefund(row: ReviewTransfer, orders: ReviewOrder[]) {
  // The server decides refund eligibility per transfer; older responses fall back to the local rule.
  if (typeof row.refundable === "boolean") return row.refundable;
  if (needsReview(row)) return true;
  return row.status.toLowerCase() === "accepted" &&
    orders.some(order => order.reference === row.reference && canRetry(order));
}

function difference(row: ReviewTransfer) {
  const expected = row.orderAmountVnd;
  if (!/^\d+$/.test(String(expected ?? "")) || !/^\d+$/.test(String(row.amountVnd))) return undefined;
  const delta = BigInt(row.amountVnd) - BigInt(expected!);
  if (delta === 0n) return undefined;
  return delta > 0n ? `Thừa ${amount(String(delta))}` : `Thiếu ${amount(String(-delta))}`;
}

function OrderCell({ row }: { row: ReviewTransfer }) {
  if (!row.reference) return <span className="sepay-muted">Chưa gắn với đơn</span>;
  return <div className="sepay-stack">
    <CopyableValue label="Mã đơn hàng SePay" value={row.reference} />
    {(row.planName || row.channel) && <span className="sepay-muted">
      {[row.planName, channelText(row.channel)].filter(Boolean).join(" · ")}
    </span>}
  </div>;
}

function AmountCell({ row }: { row: ReviewTransfer }) {
  const gap = difference(row);
  return <div className="sepay-stack">
    <strong className="sepay-amount">{amount(row.amountVnd)}</strong>
    {row.orderAmountVnd != null && <span className="sepay-muted">Đơn cần {amount(row.orderAmountVnd)}</span>}
    {gap && <Tag className="business-state" data-tone="warning">{gap}</Tag>}
  </div>;
}

function TransferCell({ row, refund }: { row: ReviewTransfer; refund?: boolean }) {
  return <div className="sepay-stack">
    <CopyableValue label="ID giao dịch" value={row.transactionId} />
    {row.bankReference && <span className="sepay-muted">Mã ngân hàng {row.bankReference}</span>}
    {refund && <span className="sepay-muted">Tài khoản nhận {row.account}</span>}
  </div>;
}

/** Received → refund started → refunded, with who did each step. */
function RefundTimeline({ row }: { row: ReviewTransfer }) {
  const steps: { done: boolean; title: string; detail: ReactNode }[] = [
    { done: true, title: "Nhận tiền", detail: when(row.receivedAt ?? row.occurredAt) },
    { done: Boolean(row.refundClaimedAt), title: "Bắt đầu hoàn",
      detail: row.refundClaimedAt ? `${when(row.refundClaimedAt)}${row.refundClaimedBy ? ` · ${row.refundClaimedBy}` : ""}` : "Chưa bắt đầu" },
    { done: Boolean(row.refundConfirmedAt), title: "Đã hoàn",
      detail: row.refundConfirmedAt ? `${when(row.refundConfirmedAt)}${row.refundConfirmedBy ? ` · ${row.refundConfirmedBy}` : ""}` : "Chờ xác nhận" },
  ];
  return <ol className="sepay-timeline" aria-label="Tiến trình hoàn tiền">
    {steps.map(step => <li key={step.title} data-done={step.done || undefined}>
      <strong>{step.title}</strong>
      <span>{step.detail}</span>
    </li>)}
  </ol>;
}

function Metric({ title, value, detail, tone, onClick, active }: {
  title: string; value: ReactNode; detail: string; tone?: "warning" | "success" | "info"; onClick: () => void; active: boolean;
}) {
  return <button type="button" className="sepay-metric" data-tone={tone} aria-pressed={active} onClick={onClick}>
    <span>{title}</span>
    <strong>{value}</strong>
    <small>{detail}</small>
  </button>;
}

export function SePayReview() {
  const [offsets, setOffsets] = useState<Offsets>({ attentionOffset: 0, refundingOffset: 0, refundedOffset: 0 });
  const [search, setSearch] = useState("");
  const [sourcePage, setSourcePage] = useState(1);
  const refundSearch = useDebouncedSearch(search);
  const params = new URLSearchParams(Object.entries(offsets).filter(([, value]) => value > 0)
    .map(([key, value]) => [key, String(value)]));
  if (sourcePage > 1) params.set("sourceOffset", String((sourcePage - 1) * 50));
  if (refundSearch) params.set("refundSearch", refundSearch);
  const query = useCommerceRead<Review>(`${root}/review${params.size ? `?${params}` : ""}`);
  const [action, setAction] = useState<ReviewAction>();
  const [view, setView] = useState<View>();
  const review = query.data;
  const sourceRequests = review?.sourceRequests;
  const available = review && Array.isArray(review.orders) && Array.isArray(review.transfers);

  const transfers = available ? review.transfers : [];
  const orders = available ? review.orders : [];
  const refunds = available && Array.isArray(review.refunds) ? review.refunds : [];
  const attentionTransfers = transfers.filter(row => !awaitingRefund(row));
  const retryOrders = orders.filter(canRetry);
  const refunding = transfers.filter(awaitingRefund);
  const waitingOrders = orders.filter(awaitingPayment);
  const attentionCount = (review?.summary?.attention ?? attentionTransfers.length) + retryOrders.length;
  const refundingCount = review?.summary?.refundPending ?? refunding.length;
  const openOrders = review?.summary?.openOrders ?? orders.length;
  const refundingTotal = review?.summary?.refundPendingVnd
    ?? String(refunding.reduce((sum, row) => sum + BigInt(String(row.amountVnd)), 0n));
  const refundedTotal = review?.summary?.refundedVnd ?? "0";
  const refundedCount = review?.summary?.refunded ?? refunds.length;
  const current: View = view ?? (attentionCount ? "attention" : refunding.length ? "refunding" : "orders");
  const pageSize = review?.summary?.pageSize ?? 50;
  // Server-side paging per lane: the table asks for the page, the server returns only that slice.
  const paging = (lane: keyof Offsets, total: number): TablePaginationConfig => ({
    pageSize, total, showSizeChanger: false, hideOnSinglePage: true,
    current: Math.floor(offsets[lane] / pageSize) + 1,
    onChange: page => setOffsets(value => ({ ...value, [lane]: (page - 1) * pageSize })),
  });
  const refundedMatches = review?.summary?.refundedMatches ?? refundedCount;
  // When a lane shrinks (for example the last row of a page is resolved), move back to its last valid page.
  const attentionTotal = review?.summary?.attention;
  const refundingRows = review?.summary?.refundPending;
  const refundedTotalMatches = review?.summary?.refundedMatches;
  useEffect(() => {
    const last = (total?: number) => total === undefined ? undefined : Math.max(0, Math.ceil(total / pageSize) - 1) * pageSize;
    setOffsets(value => {
      const next = { ...value };
      const limits: [keyof Offsets, number | undefined][] = [["attentionOffset", last(attentionTotal)],
        ["refundingOffset", last(refundingRows)], ["refundedOffset", last(refundedTotalMatches)]];
      for (const [lane, max] of limits) if (max !== undefined && next[lane] > max) next[lane] = max;
      return limits.some(([lane]) => next[lane] !== value[lane]) ? next : value;
    });
  }, [attentionTotal, refundingRows, refundedTotalMatches, pageSize]);

  useEffect(() => {
    if (sourceRequests) setSourcePage(page => Math.min(page, Math.max(1, Math.ceil(sourceRequests.total / 50))));
  }, [sourceRequests]);

  const actions = (row: ReviewTransfer) => <Space wrap>
    {needsReview(row) && row.reason !== "AMOUNT_MISMATCH" && row.reason !== "ADDITIONAL_PAYMENT" && !row.reason?.startsWith("AUTO_BUY_") &&
      <Button size="small" onClick={() => setAction({ kind: "assign", transfer: row })}>Gắn với đơn</Button>}
    {canClaimRefund(row, orders) && <Button size="small" danger
      onClick={() => setAction({ kind: "refund-claim", transfer: row })}>Bắt đầu hoàn tiền</Button>}
    {mineToPay(row) && <Button size="small" type="primary" onClick={() => setAction({ kind: "refund-confirm", transfer: row })}>
      Xác nhận đã hoàn tiền
    </Button>}
    {canCorrect(row) && <Button size="small"
      onClick={() => setAction({ kind: "refund-correct", transfer: row })}>Sửa lần hoàn</Button>}
    {row.conflict && !canClaimRefund(row, orders) && <Button size="small"
      onClick={() => setAction({ kind: "conflict-ack", transfer: row })}>Đã kiểm tra</Button>}
    {awaitingRefund(row) && !mineToPay(row) && <>
      <Tag className="business-state" data-tone="warning">Đang do {row.refundClaimedBy ?? "admin khác"} xử lý</Tag>
      <Button size="small" onClick={() => setAction({ kind: "refund-handover", transfer: row })}>Nhận bàn giao</Button>
    </>}
  </Space>;
  // The orders list is capped server-side; say so instead of silently hiding rows.
  const capped = (shown: number, total: number) => shown < total &&
    <p className="sepay-hint" role="status">Đang hiện {shown}/{total} đơn gần nhất cần chú ý.</p>;

  return <section className="surface" aria-label="Đối soát SePay">
    <div className="toolbar">
      <h2>Đối soát SePay</h2>
      <Button loading={query.isFetching} onClick={() => void query.refetch()}>Làm mới</Button>
    </div>
    {query.isError ? <>
      <ErrorState error={query.error} retry={() => void query.refetch()} />
      {(refundSearch || Object.values(offsets).some(Boolean)) && <Button onClick={() => {
        setSearch("");
        setOffsets({ attentionOffset: 0, refundingOffset: 0, refundedOffset: 0 });
      }}>Xóa tìm kiếm và về trang đầu</Button>}
    </>
      : query.isPending ? <p role="status">Đang tải các đơn và giao dịch SePay…</p>
      : !available ? <p role="alert">Dữ liệu đối soát SePay không khả dụng.</p>
      : <>
        {sourceRequests && <section aria-label="Yêu cầu đang chờ nguồn">
          <h3>Yêu cầu đang chờ nguồn ({sourceRequests.total})</h3>
          <p className="sepay-hint">Mua tại <Link to="/suppliers#procurement-purchase">Nhà cung cấp</Link> hoặc bổ sung nguồn đã kiểm duyệt vào kho của gói.
            Khi khách kiểm tra đơn, hệ thống sẽ giữ nguồn đủ hạn rồi mới hiển thị thanh toán.</p>
          <Table<SourceRequest> rowKey="reference" size="middle" scroll={{ x: 800 }} dataSource={sourceRequests.rows}
            pagination={{ current: sourcePage, pageSize: 50, total: sourceRequests.total, showSizeChanger: false,
              hideOnSinglePage: true, onChange: setSourcePage }}
            locale={{ emptyText: "Không có yêu cầu đang chờ nguồn." }}
            columns={[
              { title: "Mã yêu cầu", dataIndex: "reference" },
              { title: "Gói", dataIndex: "planName" },
              { title: "Giá", render: (_, row) => amount(row.amountVnd) },
              { title: "Kênh", render: (_, row) => row.channel === "web" ? "Web" : "Telegram" },
              { title: "Nhận lúc", render: (_, row) => when(row.createdAt) },
              { title: "Hạn yêu cầu", render: (_, row) => when(row.expiresAt) },
            ]} />
        </section>}
        <div className="sepay-metrics" role="group" aria-label="Tổng quan đối soát SePay">
          <Metric title="Cần xử lý" value={attentionCount} tone={attentionCount ? "warning" : undefined}
            detail={attentionCount ? "Giao dịch hoặc đơn đang chờ quyết định" : "Không có việc tồn đọng"}
            active={current === "attention"} onClick={() => setView("attention")} />
          <Metric title="Đang hoàn tiền" value={refundingCount} tone={refundingCount ? "info" : undefined}
            detail={`Tổng ${amount(refundingTotal)} cần chuyển trả`}
            active={current === "refunding"} onClick={() => setView("refunding")} />
          <Metric title="Đã hoàn tiền" value={refundedCount} tone="success"
            detail={`Tổng ${amount(refundedTotal)} đã chuyển trả`}
            active={current === "refunded"} onClick={() => setView("refunded")} />
          <Metric title="Đơn chờ thanh toán" value={waitingOrders.length}
            detail="Đơn đang mở hoặc vừa hết hạn"
            active={current === "orders"} onClick={() => setView("orders")} />
        </div>

        <Segmented<View> aria-label="Nhóm đối soát SePay" className="commerce-segment" value={current} onChange={setView} options={[
          { value: "attention", label: `Cần xử lý (${attentionCount})` },
          { value: "refunding", label: `Đang hoàn tiền (${refundingCount})` },
          { value: "refunded", label: `Đã hoàn tiền (${refundedCount})` },
          { value: "orders", label: `Đơn hàng (${openOrders})` },
        ]} />

        {current === "attention" && <>
          <p className="sepay-hint">Giao dịch không tự cấp gói được. Kiểm tra lý do, rồi gắn với đúng đơn hoặc bắt đầu hoàn tiền.</p>

          <Table<ReviewTransfer> rowKey={transferKey} size="middle" scroll={{ x: 900 }} dataSource={attentionTransfers}
            pagination={paging("attentionOffset", review?.summary?.attention ?? attentionTransfers.length)}
            locale={{ emptyText: "Không có giao dịch cần xử lý." }}
            columns={[
              { title: "Lý do", render: (_, row) => <div className="sepay-stack">
                <State value={statusText(row.status)} />
                {reasonText(row.reason) && <strong>{reasonText(row.reason)}</strong>}
                {row.conflict && <Tag className="business-state" data-tone="warning">Cùng mã giao dịch, khác nội dung</Tag>}
              </div> },
              { title: "Số tiền nhận", render: (_, row) => <AmountCell row={row} /> },
              { title: "Đơn hàng", render: (_, row) => <OrderCell row={row} /> },
              { title: "Giao dịch", render: (_, row) => <TransferCell row={row} /> },
              { title: "Nhận lúc", render: (_, row) => when(row.receivedAt ?? row.occurredAt) },
              { title: "Thao tác", render: (_, row) => actions(row) },
            ]} />
          {retryOrders.length > 0 && <>
            <h3>Đơn đã thu tiền nhưng chưa giao gói</h3>
            <OrderTable rows={retryOrders} retry={order => setAction({ kind: "retry", order })} />
          </>}
        </>}

        {current === "refunding" && <>
          <p className="sepay-hint">Chỉ người đã bấm <strong>Bắt đầu hoàn tiền</strong> mới chuyển trả tiền cho khách. Sau khi ngân hàng báo thành công, bấm <strong>Xác nhận đã hoàn tiền</strong>, nhập đúng số tiền đã hoàn và mã giao dịch hoàn. Khách sẽ được báo ngay trên web và Telegram.</p>

          <Table<ReviewTransfer> rowKey={transferKey} size="middle" scroll={{ x: 960 }} dataSource={refunding}
            pagination={paging("refundingOffset", refundingCount)} locale={{ emptyText: "Không có khoản nào đang chờ hoàn." }}
            columns={[
              { title: "Cần hoàn", render: (_, row) => <div className="sepay-stack">
                <AmountCell row={row} />
                {row.refundPaidVnd && <span className="sepay-muted">Đã hoàn {amount(row.refundPaidVnd)} · còn {amount(String(remaining(row)))}</span>}
                {row.refundPayouts?.map(payout => <span key={payout.reference} className="sepay-muted">
                  {payout.reference}: {amount(payout.amountVnd)}{payout.corrected ? " (đã sửa)" : ""}
                </span>)}
              </div> },
              { title: "Đơn hàng", render: (_, row) => <OrderCell row={row} /> },
              { title: "Lý do", render: (_, row) => reasonText(row.reason) ?? "—" },
              { title: "Tiến trình", render: (_, row) => <RefundTimeline row={row} /> },
              { title: "Giao dịch gốc", render: (_, row) => <TransferCell row={row} refund /> },
              { title: "Thao tác", render: (_, row) => actions(row) },
            ]} />
        </>}

        {current === "refunded" && <>
          <div className="sepay-search">
            <Input.Search allowClear placeholder="Tìm theo mã đơn, mã giao dịch, mã hoàn tiền hoặc số tiền"
              aria-label="Tìm khoản đã hoàn" value={search} maxLength={128} onChange={event => {
                setSearch(event.target.value.replace(/[\p{Cc}\p{Cf}]/gu, ""));
                setOffsets(value => ({ ...value, refundedOffset: 0 }));
              }} />
          </div>
          <Table<ReviewTransfer> rowKey={transferKey} size="middle" scroll={{ x: 960 }} dataSource={refunds}
            pagination={paging("refundedOffset", refundedMatches)} loading={query.isFetching}
            locale={{ emptyText: refundSearch ? "Không tìm thấy khoản hoàn phù hợp." : "Chưa có khoản nào được hoàn." }}
            columns={[
              { title: "Đã hoàn", render: (_, row) => <div className="sepay-stack">
                <State value="Đã hoàn tiền" />
                <strong className="sepay-amount">{amount(row.refundAmountVnd ?? row.amountVnd)}</strong>
              </div> },
              { title: "Mã hoàn tiền", render: (_, row) => {
                const references = row.refundReferences?.length ? row.refundReferences
                  : row.refundBankReference ? [row.refundBankReference] : [];
                return references.length ? <div className="sepay-stack">
                  {references.map(value => <CopyableValue key={value} label="Mã tham chiếu hoàn tiền" value={value} />)}
                </div> : "—";
              } },
              { title: "Đơn hàng", render: (_, row) => <OrderCell row={row} /> },
              { title: "Lý do", render: (_, row) => reasonText(row.reason) ?? "—" },
              { title: "Tiến trình", render: (_, row) => <RefundTimeline row={row} /> },
              { title: "Giao dịch gốc", render: (_, row) => <TransferCell row={row} refund /> },
              { title: "Thao tác", render: (_, row) => canCorrect(row) && <Button size="small"
                onClick={() => setAction({ kind: "refund-correct", transfer: row })}>Sửa lần hoàn</Button> },
            ]} />
        </>}

        {current === "orders" && capped(orders.length, openOrders)}
        {current === "orders" && <OrderTable rows={orders} retry={order => setAction({ kind: "retry", order })} />}
        {action && <ReconciliationAction action={action} review={review} close={() => setAction(undefined)} />}
      </>}
  </section>;
}

function OrderTable({ rows, retry }: { rows: ReviewOrder[]; retry: (order: ReviewOrder) => void }) {
  return <Table<ReviewOrder> rowKey="reference" size="middle" scroll={{ x: 820 }} dataSource={rows}
    pagination={{ pageSize: 15, hideOnSinglePage: true }} locale={{ emptyText: "Không có đơn SePay đang mở." }}
    columns={[
      { title: "Đơn hàng", render: (_, row) => <div className="sepay-stack">
        <strong>{row.planName}</strong>
        <CopyableValue label="Mã đơn hàng SePay" value={row.reference} />
      </div> },
      { title: "Kênh", render: (_, row) => channelText(row.channel) },
      { title: "Số tiền", render: (_, row) => amount(row.amountVnd) },
      { title: "Trạng thái", render: (_, row) => <div className="sepay-stack">
        <State value={statusText(row.status)} />
        {reasonText(row.reason) && <span className="sepay-muted">{reasonText(row.reason)}</span>}
      </div> },
      { title: "Thời điểm", render: (_, row) => <div className="sepay-stack">
        <span>Tạo lúc {when(row.createdAt)}</span>
        <span className="sepay-muted">Hạn thanh toán {when(row.expiresAt)}</span>
      </div> },
      { title: "Thao tác", render: (_, row) => canRetry(row) && <Button size="small"
        onClick={() => retry(row)}>Thử giao lại gói</Button> },
    ]} />;
}

function SourcePicker() {
  const [search, setSearch] = useState("");
  const [sourcePage, setSourcePage] = useState(1);
  const name = useDebouncedSearch(search);
  const params = new URLSearchParams({ limit: "20", offset: "0", status: "ACTIVE", eligible: "true" });
  if (name) params.set("name", name);
  const query = useSourceRead<Page<SourceRow>>(`/admin/sources?${params}`);
  const loading = query.isFetching || name !== search.trim();

  return <>
    <Form.Item name="sourceId" label="Nguồn thay thế (tùy chọn)"
      extra="Có thể tìm theo tên nguồn. Máy chủ sẽ kiểm tra nguồn đã chọn có đáp ứng điều kiện của đơn hay không.">
      <Select showSearch allowClear filterOption={false} placeholder="Dùng nguồn đã giữ cho đơn"
        onSearch={setSearch} loading={loading}
        options={query.isError ? [] : query.data?.data.map(row => ({ value: row.id, label: row.name }))}
        notFoundContent={loading ? "Đang tìm nguồn…" : query.isError ? "Không tải được kho nguồn" : "Không tìm thấy nguồn"} />
    </Form.Item>
    {query.isError && <ErrorState error={query.error} retry={() => void query.refetch()} />}
  </>;
}

type ActionFields = {
  sourceId?: string; reference?: string; providerReference?: string; refundedVnd?: string; payoutRevision?: number;
};
type PayoutLookup = { status: string; revision?: number; transactionId?: string; voided?: boolean };
/**
 * The lookup result the admin saw for one exact reference: `revision` is set when it is a void on another
 * transfer; `changed` means the server later reported something else, so the admin must re-enter the reference.
 */
type VoidCheck = { reference: string; key: string; revision?: number; transactionId?: string; changed?: boolean; failed?: boolean };
type RefundResult = { status?: string; amountVnd?: string | number | null; refundPaidVnd?: string | null };
type Payout = NonNullable<ReviewTransfer["refundPayouts"]>[number];

/** Picks the payout to correct and pins the revision seen at that moment, so a later refetch cannot change what is replaced. */
function PayoutPicker({ payouts, value, onChange }: { payouts: Payout[]; value?: string; onChange?: (value: string) => void }) {
  const form = Form.useFormInstance<ActionFields>();
  return <Select value={value} options={payouts.map(payout => ({ value: payout.reference,
    label: `${payout.reference} · ${amount(payout.amountVnd)}` }))}
    onChange={(reference: string) => {
      form.setFieldValue("payoutRevision", payouts.find(payout => payout.reference === reference)?.revision);
      onChange?.(reference);
    }} />;
}

function ReconciliationAction({ action, review, close }: { action: ReviewAction; review: Review; close: () => void }) {
  const refresh = useCommerceRefresh();
  const { message } = App.useApp();
  const [voidCheck, setVoidCheck] = useState<VoidCheck>();

  async function submit(path: string, body: object, success: string | ((result: RefundResult) => string)) {
    try {
      const result = await api.request<RefundResult>(path, { method: "POST", body });
      void message.success(typeof success === "string" ? success : success(result ?? {}));
    } finally {
      await refresh();
    }
  }

  if (action.kind === "retry") {
    const { order } = action;
    const current = review.orders.find(row => row.reference === order.reference);
    return <ActionDrawer<ActionFields> title="Thử giao lại gói SePay" action="Thử giao lại" close={close}
      ready={Boolean(current && canRetry(current))}
      submit={({ sourceId }) => submit(orderPath(order.reference) + "/retry", sourceId ? { sourceId } : {},
        "Đã ghi nhận yêu cầu thử giao lại gói.")}>
      <p>{order.planName} · {order.reference} · {amount(order.amountVnd)}</p>
      <SourcePicker />
    </ActionDrawer>;
  }

  const { transfer, kind } = action;
  const current = [...review.transfers, ...(review.refunds ?? [])].find(row => sameTransfer(row, transfer));
  const identity = { account: transfer.account, transactionId: transfer.transactionId };
  const confirming = kind === "refund-confirm";
  const assigning = kind === "assign";
  const handover = kind === "refund-handover";
  const acknowledging = kind === "conflict-ack";
  const correcting = kind === "refund-correct";
  const eligible = current && (assigning ? needsReview(current) : confirming ? mineToPay(current)
    : correcting ? canCorrect(current)
    : handover ? awaitingRefund(current) && !mineToPay(current)
    : acknowledging ? Boolean(current.conflict) : canClaimRefund(current, review.orders));
  const title = assigning ? "Gắn giao dịch với đơn hàng" : confirming ? "Ghi nhận khoản đã hoàn"
    : handover ? "Nhận bàn giao hoàn tiền" : acknowledging ? "Đánh dấu đã kiểm tra"
    : correcting ? "Sửa số tiền một lần hoàn" : "Bắt đầu hoàn tiền thủ công";
  const left = remaining(current ?? transfer);

  return <ActionDrawer<ActionFields> title={title} action={title} close={close} danger={!assigning}
    ready={Boolean(eligible)}
    submit={({ reference, providerReference, refundedVnd, payoutRevision }) => assigning
      ? submit(orderPath(reference!.trim()) + "/assign", identity, "Đã ghi nhận yêu cầu đối soát giao dịch.")
      : submit(`${root}/transfers/${kind}`, confirming || correcting
        ? { ...identity, providerReference: providerReference!.trim(), refundedVnd: String(parseVnd(refundedVnd, correcting)),
          ...(correcting ? { expectedRevision: payoutRevision }
            : voidCheck?.reference === providerReference?.trim() && voidCheck?.revision !== undefined
              ? { expectedRevision: voidCheck.revision } : {}) }
        : handover ? { ...identity, expectedClaimedAt: transfer.refundClaimedAt }
        : acknowledging ? { ...identity, conflictDigest: transfer.conflictDigest } : identity,
        // The toast follows what the server recorded, so a replayed request never claims a refund it did not complete.
        confirming ? confirmedText
          : correcting ? "Đã sửa số tiền của lần hoàn. Bản ghi trước vẫn được lưu lại."
          : handover ? "Bạn đã nhận bàn giao khoản hoàn này." : acknowledging ? "Đã đánh dấu đã kiểm tra."
          : "Bạn đã nhận xử lý khoản hoàn này. Chỉ bạn được xác nhận hoàn tiền.")}>
    <p>Giao dịch {transfer.transactionId} · Tài khoản {transfer.account} · {amount(transfer.amountVnd)}</p>
    {assigning ? <>
      <p>Kiểm tra số tiền và thông tin giao dịch trước khi gắn với đơn hàng.</p>
      <Form.Item name="reference" label="Mã đơn hàng SePay" rules={[{ required: true, whitespace: true, message: "Nhập mã đơn hàng." }]}>
        <AutoComplete maxLength={128} placeholder="Chọn hoặc nhập mã đơn hàng"
          options={review.orders.filter(row => awaitingPayment(row) && String(row.amountVnd) === String(transfer.amountVnd))
            .map(row => ({ value: row.reference, label: `${row.reference} · ${row.planName} · ${channelText(row.channel)}` }))}
          filterOption={(input, option) => Boolean(option?.label.toLowerCase().includes(input.toLowerCase()))} />
      </Form.Item>
    </> : confirming ? <>
      <p>Ghi nhận từng lần chuyển hoàn tại ngân hàng với đúng số tiền và mã tham chiếu của lần đó. Khoản này được tính là đã hoàn khi tổng các lần chuyển đủ {amount(String(transfer.amountVnd))}.</p>
      {current?.refundPaidVnd && <p>Đã ghi nhận {amount(current.refundPaidVnd)}. Còn lại <strong>{amount(String(left))}</strong>.</p>}
      <Form.Item name="refundedVnd" label="Số tiền của lần chuyển hoàn này (VND)"
        extra={<AmountHint max={left} />}
        rules={[{ required: true, whitespace: true, message: "Nhập số tiền đã hoàn." }, {
          validator: (_, value?: string) => {
            if (!value?.trim()) return Promise.resolve();
            const parsed = parseVnd(value);
            if (parsed === undefined) return Promise.reject(new Error("Chỉ nhập chữ số, không dấu chấm hay dấu phẩy. Ví dụ: 129000."));
            return parsed <= left ? Promise.resolve() : Promise.reject(new Error(`Không được vượt quá ${amount(String(left))}.`));
          },
        }]}>
        <Input inputMode="numeric" autoComplete="off" maxLength={16} placeholder={String(left > 0n ? left : 0n)} />
      </Form.Item>
      <Form.Item name="providerReference" label="Mã tham chiếu giao dịch hoàn tiền"
        rules={[{ required: true, whitespace: true, message: "Nhập mã tham chiếu giao dịch hoàn tiền." }, {
          // Checked on submit only: the reference must have been looked up as typed, and not have changed since.
          validateTrigger: [],
          validator: (_, value?: string) => {
            if (!value?.trim()) return Promise.resolve();
            if (voidCheck?.reference !== value.trim()) return Promise.reject(new Error("Đang kiểm tra mã tham chiếu, bấm lại sau giây lát."));
            if (voidCheck.failed) return Promise.reject(new Error("Chưa tra được mã này. Bấm \"Thử tra lại\" bên dưới."));
            return voidCheck.changed
              ? Promise.reject(new Error("Mã này vừa thay đổi trên hệ thống. Bấm \"Kiểm tra lại\" để xem thông tin mới."))
              : Promise.resolve();
          },
        }]}>
        <Input maxLength={128} autoComplete="off" />
      </Form.Item>
      <VoidedLookup account={transfer.account} transactionId={transfer.transactionId} check={voidCheck} onCheck={setVoidCheck} />
    </> : correcting ? <>
      <p>Chọn lần hoàn bị ghi sai và nhập lại đúng số tiền ngân hàng đã chuyển. Nhập 0 nếu mã đó không phải là một lần hoàn hoặc bị ghi nhầm sang giao dịch khác; sau đó có thể ghi mã đó cho đúng giao dịch. Bản ghi cũ vẫn được giữ để đối chiếu.</p>
      {awaitingRefund(transfer) || <p><strong>Khoản này đang ở trạng thái đã hoàn.</strong> Nếu số tiền đúng nhỏ hơn số đã nhận, khoản sẽ mở lại thành "Đang hoàn tiền" và khách được báo lại khi hoàn đủ.</p>}
      <Form.Item name="providerReference" label="Mã tham chiếu của lần hoàn cần sửa" rules={[{ required: true, message: "Chọn lần hoàn." }]}>
        <PayoutPicker payouts={current?.refundPayouts ?? []} />
      </Form.Item>
      <Form.Item name="payoutRevision" hidden rules={[{ required: true, message: "Chọn lại lần hoàn." }]}><Input /></Form.Item>
      <Form.Item name="refundedVnd" label="Số tiền đúng (VND)" dependencies={["providerReference"]}
        extra={<AmountHint allowZero />}
        rules={[{ required: true, whitespace: true, message: "Nhập số tiền đúng." }, ({ getFieldValue }) => ({
          validator: (_, value?: string) => {
            if (!value?.trim()) return Promise.resolve();
            const parsed = parseVnd(value, true);
            if (parsed === undefined) return Promise.reject(new Error("Chỉ nhập chữ số, không dấu chấm hay dấu phẩy. Ví dụ: 90000."));
            const old = current?.refundPayouts?.find(payout => payout.reference === getFieldValue("providerReference"));
            const paid = current ? BigInt(String(current.amountVnd)) - remaining(current) : 0n;
            return paid - BigInt(old?.amountVnd ?? "0") + parsed <= BigInt(String(transfer.amountVnd)) ? Promise.resolve()
              : Promise.reject(new Error(`Tổng các lần hoàn không được vượt quá ${amount(String(transfer.amountVnd))}.`));
          },
        })]}>
        <Input inputMode="numeric" autoComplete="off" maxLength={16} />
      </Form.Item>
    </> : acknowledging ? <>
      <p>Ngân hàng đã gửi lại mã giao dịch này với nội dung khác. Đối chiếu sao kê ngân hàng; nếu giao dịch gốc là đúng, đánh dấu đã kiểm tra để bỏ khỏi danh sách cần xử lý. Thao tác được ghi lại.</p>
    </> : handover ? <>
      <p>Khoản này đang do <strong>{transfer.refundClaimedBy ?? "admin khác"}</strong> xử lý.</p>
      <p>Chỉ nhận bàn giao sau khi đã hỏi người đó và kiểm tra lịch sử ngân hàng để chắc chắn <strong>chưa có khoản hoàn nào được chuyển</strong>. Việc bàn giao được ghi lại.</p>
    </> : <p>Sau khi bấm, chỉ bạn được chuyển trả và xác nhận khoản này. Kiểm tra lịch sử ngân hàng trước khi chuyển tiền hoàn. Khi ngân hàng xác nhận, nhập số tiền và mã tham chiếu của giao dịch hoàn.</p>}
  </ActionDrawer>;
}

function confirmedText(result: RefundResult) {
  if (result.status?.toLowerCase() === "refunded") return "Đã hoàn đủ. Khách sẽ được báo.";
  const due = /^\d+$/.test(String(result.amountVnd ?? "")) && /^\d+$/.test(String(result.refundPaidVnd ?? "0"))
    ? BigInt(String(result.amountVnd)) - BigInt(String(result.refundPaidVnd ?? "0")) : undefined;
  return due !== undefined && due > 0n ? `Đã ghi nhận. Còn ${amount(String(due))} cần hoàn.` : "Đã ghi nhận lần hoàn.";
}

/**
 * Looks up the reference exactly as typed. The first result for that reference is kept: if it is a void on
 * another transfer, its revision is sent, so the reference is taken over only while it is still that void.
 * Editing the reference drops the result at once; a later, different server answer marks it changed until the
 * admin explicitly re-checks it.
 */
function VoidedLookup({ account, transactionId, check, onCheck }: {
  account: string; transactionId: string; check?: VoidCheck; onCheck: (update: (current?: VoidCheck) => VoidCheck | undefined) => void;
}) {
  const raw = (Form.useWatch<string | undefined>("providerReference") ?? "").trim();
  const typed = useDebouncedSearch(raw);
  const settled = typed === raw && raw.length > 0 && raw.length <= 128;
  const lookup = useCommerceRead<PayoutLookup>(`${root}/payouts?${new URLSearchParams({ account, reference: typed })}`, settled);
  // The first result for a reference must come from a request made after it was entered (or re-checked),
  // never from an older cached answer shown while the fresh request is in flight.
  const [startedAt, setStartedAt] = useState(() => Date.now());
  useEffect(() => {
    setStartedAt(Date.now());
    onCheck(current => current?.reference === raw ? current : undefined);
  }, [raw, onCheck]);
  const fresh = lookup.isSuccess && !lookup.isFetching && lookup.dataUpdatedAt >= startedAt;
  const data = settled && lookup.isSuccess ? lookup.data : undefined;
  const failed = settled && lookup.isError && !lookup.isFetching;
  useEffect(() => {
    if (failed) {
      // A failed check blocks submit until retried; an already pinned answer stays as it is.
      onCheck(current => current?.reference === raw ? current : { reference: raw, key: "error", failed: true });
      return;
    }
    if (!data) return;
    const foreignVoid = Boolean(data.voided) && data.transactionId !== transactionId && data.revision !== undefined;
    const key = foreignVoid ? `void:${data.revision}:${data.transactionId}` : `none:${data.status}:${data.transactionId ?? ""}`;
    onCheck(current => {
      if (current?.reference !== raw || current.failed) {
        if (!fresh) return current?.reference === raw ? current : undefined;
        return foreignVoid ? { reference: raw, key, revision: data.revision, transactionId: data.transactionId } : { reference: raw, key };
      }
      // Keep the same object once decided, so this effect settles.
      return current.key === key || current.changed ? current : { ...current, changed: true };
    });
  }, [data, fresh, failed, raw, transactionId, onCheck, check]);
  const recheck = () => {
    setStartedAt(Date.now());
    onCheck(() => undefined);
    void lookup.refetch();
  };
  if (check?.reference !== raw) return null;
  if (check.failed) return <p className="sepay-muted">Chưa tra được mã này. Kiểm tra kết nối rồi thử lại.{" "}
    <Button size="small" onClick={recheck}>Thử tra lại</Button></p>;
  if (check.changed) return <p className="sepay-muted"><strong>Mã này vừa thay đổi trên hệ thống.</strong> Kiểm tra lại thông tin mới trước khi ghi nhận.{" "}
    <Button size="small" onClick={() => onCheck(() => undefined)}>Kiểm tra lại</Button></p>;
  // A later background check failed: keep the pinned answer (the server re-checks it), but say so and offer a retry.
  const stale = failed && <p className="sepay-muted">Lần kiểm tra lại mã gần nhất bị lỗi; thông tin dưới đây là của lần tra trước.{" "}
    <Button size="small" onClick={() => void lookup.refetch()}>Thử tra lại</Button></p>;
  return <>
    {stale}
    {check.revision !== undefined && <p className="sepay-muted">Mã này trước đây bị ghi nhầm cho giao dịch {check.transactionId} và đã được huỷ ở đó. Lần này sẽ ghi mã cho giao dịch hiện tại.</p>}
  </>;
}

/** Echo the typed amount back formatted, so the operator can catch a misplaced digit before attesting it. */
function AmountHint({ max, allowZero = false }: { max?: bigint; allowZero?: boolean }) {
  const typed = parseVnd(Form.useWatch<string | undefined>("refundedVnd"), allowZero);
  return <span>
    {max !== undefined && <>Tối đa {amount(String(max))}. </>}Chỉ nhập chữ số.
    {typed !== undefined && <> Bạn đang nhập: <strong>{amount(String(typed))}</strong>.</>}
  </span>;
}
