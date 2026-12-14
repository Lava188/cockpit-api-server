import { operatorTimeZone } from "../time";
import { Link } from "react-router";
import { PageTitle } from "../components/shared";
import type { Page } from "../api/contracts";
import { type Analytics, type AuditEvent, type Runtime, useOperationsRead } from "./operations/data";
import { DataPanel, DateRange, formatNumber, human, MetricStrip, rate, RuntimeSummary, time, Trend, useDateRange } from "./operations/shared";

interface OverviewResult {
  business: {
    asOf: string;
    customers: number;
    activeCustomers: number;
    activeSubscriptions: number;
    expiringSubscriptions: number;
    ordersNeedingAttention: number;
    paymentReconciliation: number;
    outstandingOrders: number;
    eligibleAllowances: number | null;
    revenue: { currency: string; amount: string; payments: number }[];
    sourceInventory: { status: string; count: number }[];
    orders: { id: string; customer_name: string; status: string; payment_exception: boolean; outstanding: boolean }[];
    expiring: { id: string; client_id: string; customer_name: string; expires_at: string }[];
    sourceProblems: { id: string; name: string; discovery_issue: string; observed_at: string }[];
  };
  usage: Analytics;
  runtime: Runtime;
}

export function Overview() {
  const { dates, setDates, range } = useDateRange();
  const params = new URLSearchParams(range);
  const query = useOperationsRead<OverviewResult>(`/admin/operations/overview?${params}&timeZone=${encodeURIComponent(operatorTimeZone)}`);
  const activity = useOperationsRead<Page<AuditEvent>>(`/admin/audit-logs?${params}&includeTotal=true&limit=5`);
  return <>
    <PageTitle title="Tổng quan" description="Theo dõi đơn hàng, kho nguồn và lượt chạy qua Gateway." />
    <DateRange dates={dates} change={setDates} />
    <DataPanel title="Tình trạng hiện tại" query={query}>{({ business, runtime }) => <>
      <RuntimeSummary runtime={runtime} />
      <MetricStrip items={[
        { label: "Khách hàng", value: formatNumber(business.customers), note: `Tài khoản đã bật · ${formatNumber(business.activeCustomers)}`, href: "/customers" },
        { label: "Gói đăng ký đang hoạt động", value: formatNumber(business.activeSubscriptions),
          note: `${formatNumber(business.expiringSubscriptions)} gói hết hạn trong 7 ngày`, href: "/subscriptions" },
        { label: "Đơn hàng cần xử lý", value: formatNumber(business.ordersNeedingAttention),
          note: `${formatNumber(business.outstandingOrders)} đơn đang chờ giao gói`, href: "/orders?tab=fulfillment&view=outstanding" },
        { label: "Kho nguồn đủ điều kiện", value: formatNumber(business.eligibleAllowances),
          note: "Số hạn mức khả dụng riêng biệt", href: "/sources?eligible=true" },
      ]} />
      {business.sourceInventory.length > 0 && <div className="operations-inventory-bar" aria-hidden="true">
        {business.sourceInventory.map(item => <i key={item.status} data-status={item.status} style={{ flexGrow: item.count }} />)}
      </div>}
      <div className="operations-inventory">
        <span>Trạng thái quản trị của nguồn</span>
        {business.sourceInventory.length
          ? business.sourceInventory.map(item => <Link key={item.status} to={`/sources?status=${item.status}`}>
            {human(item.status)} · {formatNumber(item.count)}</Link>)
          : <span className="metadata">Chưa ghi nhận nguồn</span>}
      </div>
      <p className="metadata">Cập nhật lúc {time(business.asOf)}</p>
    </>}</DataPanel>
    <DataPanel title="Theo khoảng ngày đã chọn" query={query}>{({ business, usage }) => {
      const { summary } = usage;
      const terminal = summary.completed + summary.unsuccessful;
      return <>
        <MetricStrip items={[
          { label: "Tổng thanh toán đã xác minh", value: business.revenue.length
            ? business.revenue.map(item => <span className="operations-currency" key={item.currency}>
              {formatNumber(item.amount)} {item.currency}</span>)
            : "Chưa có thanh toán đã xác minh", note: "Thanh toán thương mại chưa ghi nhận bất thường", href: "/orders?tab=payments" },
          { label: "Lượt thực thi", value: formatNumber(summary.attempts),
            note: usage.protocols.length ? usage.protocols.map(item => `${item.bucket} ${formatNumber(item.attempts)}`).join(" · ") : "Chưa có hoạt động theo giao thức",
            href: `/usage?tab=history&${params}` },
          { label: "Hoàn tất / thất bại", value: `${formatNumber(summary.completed)} / ${formatNumber(summary.failed)}`,
            note: `${formatNumber(summary.cancelled)} đã hủy · ${formatNumber(summary.pending)} đang chờ` },
          { label: "Tỷ lệ thành công", value: rate(summary.completed, terminal), note: `${summary.completed} lượt hoàn tất trên ${terminal} lượt đã kết thúc` },
          { label: "Token đã chốt", value: formatNumber(summary.tokens),
            note: `Đo được mức sử dụng ở ${formatNumber(summary.measured)} trên ${formatNumber(summary.attempts)} lượt`, href: `/usage?${params}` },
        ]} />
        <div className="operations-columns">
          <Trend series={usage.series} range={range} metric="attempts" />
          <Trend series={usage.series} range={range} metric="tokens" />
        </div>
      </>;
    }}</DataPanel>
    <DataPanel title="Cần xử lý" query={query}>{({ business }) => <div className="operations-columns">
      <div><h3>Đơn hàng &amp; thanh toán</h3>
        <p><Link to="/orders?tab=fulfillment&view=outstanding">{business.outstandingOrders} đơn đang chờ giao gói</Link></p>
        <p><Link to="/orders?view=reconciliation">{business.paymentReconciliation} đơn có dữ liệu cần đối soát thanh toán</Link></p>
        {business.orders.length > 0 && <ul className="operations-activity">{business.orders.map(order => <li key={order.id}>
          <Link to={`/orders/${order.id}`}>{order.customer_name}</Link>
          <span>{order.payment_exception ? "Thanh toán bất thường" : human(order.status)}</span>
        </li>)}</ul>}
      </div>
      <div><h3>Gói đăng ký sắp hết hạn</h3>
        {business.expiring.length ? <ul className="operations-activity">{business.expiring.map(row => <li key={row.id}>
          <Link to={`/subscriptions/${row.client_id}/${row.id}`}>{row.customer_name}</Link><span>{time(row.expires_at)}</span>
        </li>)}</ul> : <p className="metadata">Không có gói đăng ký đang hoạt động nào hết hạn trong 7 ngày tới.</p>}
        <Link to="/subscriptions?view=expiring">Xem gói sắp hết hạn</Link>
      </div>
      <div><h3>Sự cố nguồn gần đây</h3>
        {business.sourceProblems.length ? <ul className="operations-activity">{business.sourceProblems.map(row => <li key={row.id + row.discovery_issue}>
          <Link to={`/sources/${row.id}?tab=health`}>{row.name}</Link><span>{human(row.discovery_issue)} · {time(row.observed_at)}</span>
        </li>)}</ul> : <p className="metadata">Chưa ghi nhận lỗi thực thi hay dò mô hình trong 24 giờ qua.</p>}
        <Link to="/sources?needsReview=true">Xem nguồn cần chủ hệ thống rà soát</Link>
      </div>
    </div>}</DataPanel>
    <DataPanel title="Hoạt động quản trị gần đây" query={activity}>{({ data }) => <>
      {data.length ? <ul className="operations-activity">{data.map(event => <li key={event.id}>
        <Link to={`/audit/${event.id}`} title={event.action}>{human(event.action)}</Link>
        <span>{event.actor_name} · {time(event.created_at)}</span>
      </li>)}</ul> : <p className="metadata">Chưa có sự kiện quản trị trong khoảng ngày này.</p>}
      <Link to={`/audit?${params}`}>Xem nhật ký quản trị</Link>
    </>}</DataPanel>
  </>;
}
