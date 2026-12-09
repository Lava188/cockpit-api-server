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
    <PageTitle title="Overview" description="Monitor commerce, inventory and Gateway execution." />
    <DateRange dates={dates} change={setDates} />
    <DataPanel title="Current state" query={query}>{({ business, runtime }) => <>
      <RuntimeSummary runtime={runtime} />
      <MetricStrip items={[
        { label: "Customers", value: formatNumber(business.customers), note: `Enabled accounts · ${formatNumber(business.activeCustomers)}`, href: "/customers" },
        { label: "Active subscriptions", value: formatNumber(business.activeSubscriptions),
          note: `${formatNumber(business.expiringSubscriptions)} expire within 7 days`, href: "/subscriptions" },
        { label: "Orders needing attention", value: formatNumber(business.ordersNeedingAttention),
          note: `${formatNumber(business.outstandingOrders)} with outstanding fulfillment`, href: "/orders?tab=fulfillment&view=outstanding" },
        { label: "Eligible Source inventory", value: formatNumber(business.eligibleAllowances),
          note: "Distinct available allowances", href: "/sources?eligible=true" },
      ]} />
      {business.sourceInventory.length > 0 && <div className="operations-inventory-bar" aria-hidden="true">
        {business.sourceInventory.map(item => <i key={item.status} data-status={item.status} style={{ flexGrow: item.count }} />)}
      </div>}
      <div className="operations-inventory">
        <span>Source administrative status</span>
        {business.sourceInventory.length
          ? business.sourceInventory.map(item => <Link key={item.status} to={`/sources?status=${item.status}`}>
            {human(item.status)} · {formatNumber(item.count)}</Link>)
          : <span className="metadata">No Sources recorded</span>}
      </div>
      <p className="metadata">As of {time(business.asOf)}</p>
    </>}</DataPanel>
    <DataPanel title="Selected date range" query={query}>{({ business, usage }) => {
      const { summary } = usage;
      const terminal = summary.completed + summary.unsuccessful;
      return <>
        <MetricStrip items={[
          { label: "Verified gross payments", value: business.revenue.length
            ? business.revenue.map(item => <span className="operations-currency" key={item.currency}>
              {formatNumber(item.amount)} {item.currency}</span>)
            : "No verified payments", note: "Commercial payments with no recorded exception", href: "/orders?tab=payments" },
          { label: "Execution attempts", value: formatNumber(summary.attempts),
            note: usage.protocols.length ? usage.protocols.map(item => `${item.bucket} ${formatNumber(item.attempts)}`).join(" · ") : "No protocol activity",
            href: `/usage?tab=history&${params}` },
          { label: "Completed / failed", value: `${formatNumber(summary.completed)} / ${formatNumber(summary.failed)}`,
            note: `${formatNumber(summary.cancelled)} cancelled · ${formatNumber(summary.pending)} pending` },
          { label: "Success rate", value: rate(summary.completed, terminal), note: `${summary.completed} completed out of ${terminal} terminal attempts` },
          { label: "Finalized tokens", value: formatNumber(summary.tokens),
            note: `Usage measured on ${formatNumber(summary.measured)} of ${formatNumber(summary.attempts)} attempts`, href: `/usage?${params}` },
        ]} />
        <div className="operations-columns">
          <Trend series={usage.series} range={range} metric="attempts" />
          <Trend series={usage.series} range={range} metric="tokens" />
        </div>
      </>;
    }}</DataPanel>
    <DataPanel title="Needs attention" query={query}>{({ business }) => <div className="operations-columns">
      <div><h3>Orders &amp; payments</h3>
        <p><Link to="/orders?tab=fulfillment&view=outstanding">{business.outstandingOrders} orders with outstanding fulfillment</Link></p>
        <p><Link to="/orders?view=reconciliation">{business.paymentReconciliation} orders with payment reconciliation evidence</Link></p>
        {business.orders.length > 0 && <ul className="operations-activity">{business.orders.map(order => <li key={order.id}>
          <Link to={`/orders/${order.id}`}>{order.customer_name}</Link>
          <span>{order.payment_exception ? "Payment exception" : human(order.status)}</span>
        </li>)}</ul>}
      </div>
      <div><h3>Expiring subscriptions</h3>
        {business.expiring.length ? <ul className="operations-activity">{business.expiring.map(row => <li key={row.id}>
          <Link to={`/subscriptions/${row.client_id}/${row.id}`}>{row.customer_name}</Link><span>{time(row.expires_at)}</span>
        </li>)}</ul> : <p className="metadata">No active subscriptions expire in the next 7 days.</p>}
        <Link to="/subscriptions?view=expiring">View expiring subscriptions</Link>
      </div>
      <div><h3>Recent Source problems</h3>
        {business.sourceProblems.length ? <ul className="operations-activity">{business.sourceProblems.map(row => <li key={row.id + row.discovery_issue}>
          <Link to={`/sources/${row.id}?tab=health`}>{row.name}</Link><span>{human(row.discovery_issue)} · {time(row.observed_at)}</span>
        </li>)}</ul> : <p className="metadata">No execution or discovery problems recorded in the last 24 hours.</p>}
        <Link to="/sources?needsReview=true">View Sources requiring owner review</Link>
      </div>
    </div>}</DataPanel>
    <DataPanel title="Recent administrator activity" query={activity}>{({ data }) => <>
      {data.length ? <ul className="operations-activity">{data.map(event => <li key={event.id}>
        <Link to={`/audit/${event.id}`}>{event.action}</Link>
        <span>{event.actor_name} · {time(event.created_at)}</span>
      </li>)}</ul> : <p className="metadata">No audit events in this range.</p>}
      <Link to={`/audit?${params}`}>View Audit Logs</Link>
    </>}</DataPanel>
  </>;
}
