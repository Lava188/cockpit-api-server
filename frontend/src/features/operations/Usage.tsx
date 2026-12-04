import { Form, Input, Select, Table, Tabs } from "antd";
import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import type { Category, Page, Product, ServiceTier } from "../../api/contracts";
import { identifierItem } from "../../components/IdentifierValue";
import { PageTitle } from "../../components/shared";
import { useCatalogOptions } from "../catalog/queries";
import { CatalogTable, option, QueryContent, useDebouncedSearch } from "../catalog/shared";
import { CustomerPicker, State } from "../commerce/shared";
import { type Analytics, type ExecutionDetail, type ExecutionRow, operationParams, useOperationsRead } from "./data";
import { DataPanel, DateRange, DetailSection, formatNumber, human, MetricStrip, rate, time, Trend, useDateRange } from "./shared";

const statuses = ["started", "completed", "failed", "timeout", "incomplete", "cancelled"];
const scopes = ["COMMERCIAL", "INTERNAL", "SYNTHETIC"];
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const unavailable = "Not recorded";
const field = (label: string, children: React.ReactNode) => ({ key: label, label, children: children ?? unavailable });

export function UsageAndExecutions() {
  const [params, setParams] = useSearchParams();
  const history = params.get("tab") === "history";
  return <>
    <PageTitle title="Usage & Executions" description="Analyze subscription activity and inspect Gateway execution records." />
    <Tabs activeKey={history ? "history" : "analytics"} onChange={tab => {
      const next = new URLSearchParams(params);
      if (tab === "analytics") next.delete("tab");
      else next.set("tab", tab);
      setParams(next, { replace: true });
    }} items={[
      { key: "analytics", label: "Usage Analytics" },
      { key: "history", label: "Execution History" },
    ]} />
    <UsageView key={params.toString()} history={history} initialParams={params} />
  </>;
}

function UsageView({ history, initialParams }: { history: boolean; initialParams: URLSearchParams }) {
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState<Record<string, string | undefined>>(() => ({
    sourceId: initialParams.get("sourceId") ?? undefined,
  }));
  const change = (name: string, value?: string) => {
    setFilters(previous => ({ ...previous, [name]: value,
      ...(name === "categoryId" ? { productId: undefined, tierId: undefined } : {}),
      ...(name === "productId" ? { tierId: undefined } : {}),
    }));
    setPage(1);
  };
  const defaults = useDateRange(initialParams);
  const term = useDebouncedSearch(filters.search ?? "");
  const model = useDebouncedSearch(filters.model ?? "");
  const invalid = ["subscriptionId", "sourceId", "apiKeyId"].filter(name => filters[name] && !uuid.test(filters[name]!));
  const params = operationParams({
    ...defaults.range, ...filters, search: term, model,
    ...Object.fromEntries(invalid.map(name => [name, undefined])),
  });
  const categories = useCatalogOptions<Category>("categories");
  const products = useCatalogOptions<Product>("products", { filters: { categoryId: filters.categoryId } });
  const tiers = useCatalogOptions<ServiceTier>("service-tiers", { parent: filters.productId, enabled: Boolean(filters.productId) });
  const enumSelect = (name: string, label: string, list: string[]) =>
    <Select aria-label={label} className="operations-select" placeholder={label} allowClear value={filters[name]}
      options={list.map(value => ({ value, label: name === "protocol" ? value : human(value) }))}
      onChange={value => change(name, value)} />;
  const idInput = (name: string, label: string) => <Form.Item label={label}
    validateStatus={invalid.includes(name) ? "warning" : undefined}
    help={invalid.includes(name) ? "Enter a complete UUID to apply this filter." : undefined}>
    <Input aria-label={label} placeholder={label} allowClear maxLength={36} value={filters[name]}
      onChange={event => change(name, event.target.value.trim())} />
  </Form.Item>;
  return <>
    <section className="surface operations-panel">
      <Form component="div" layout="vertical" className="operations-filters">
        <DateRange dates={defaults.dates} change={dates => { defaults.setDates(dates); setPage(1); }} />
        <Form.Item label="Customer"><CustomerPicker value={filters.customerId} change={value => change("customerId", value)} /></Form.Item>
        <Form.Item label="Category"><QueryContent query={categories}>{rows =>
          <Select aria-label="Category" className="operations-select" placeholder="All categories" options={rows.map(option)}
            allowClear showSearch optionFilterProp="label" value={filters.categoryId} onChange={value => change("categoryId", value)} />
        }</QueryContent></Form.Item>
        <Form.Item label="Product"><QueryContent query={products}>{rows =>
          <Select aria-label="Product" className="operations-select" placeholder="All products" options={rows.map(option)}
            allowClear showSearch optionFilterProp="label" value={filters.productId} onChange={value => change("productId", value)} />
        }</QueryContent></Form.Item>
        {filters.productId && <Form.Item label="Service tier"><QueryContent query={tiers}>{rows =>
          <Select aria-label="Service tier" className="operations-select" placeholder="All tiers" options={rows.map(option)}
            allowClear showSearch optionFilterProp="label" value={filters.tierId} onChange={value => change("tierId", value)} />
        }</QueryContent></Form.Item>}
        <Form.Item label="Protocol">{enumSelect("protocol", "All protocols", ["JSON", "SSE"])}</Form.Item>
        <Form.Item label="Execution status">{enumSelect("status", "All statuses", statuses)}</Form.Item>
        <Form.Item label="Activity scope">{enumSelect("provenance", "All activity", scopes)}</Form.Item>
        <Form.Item label="Requested model"><Input aria-label="Requested model" placeholder="Exact model ID" maxLength={200}
          allowClear value={filters.model} onChange={event => change("model", event.target.value)} /></Form.Item>
        {idInput("subscriptionId", "Subscription ID")}
        {idInput("sourceId", "Source ID")}
        {idInput("apiKeyId", "API Key ID")}
        {history && <Form.Item label="Search history"><Input aria-label="Search history" placeholder="Customer, product, Source or model"
          maxLength={120} allowClear value={filters.search} onChange={event => change("search", event.target.value)} /></Form.Item>}
      </Form>
    </section>
    {history ? <ExecutionHistory params={params} page={page} setPage={setPage} />
      : <UsageAnalytics params={params} range={defaults.range} />}
  </>;
}

function UsageAnalytics({ params, range }: { params: URLSearchParams; range: { from: string; to: string } }) {
  const query = useOperationsRead<Analytics>(`/admin/operations/usage?${params}`);
  return <DataPanel title="Activity and token evidence" query={query}>{({ summary, series, protocols, provenance }) => <>
    <MetricStrip items={[
      { label: "Execution attempts", value: formatNumber(summary.attempts), note: `${summary.dispatched} dispatch intents committed` },
      { label: "Completed", value: formatNumber(summary.completed), note: `${summary.pending} still pending` },
      { label: "Failed", value: formatNumber(summary.failed), note: `${summary.cancelled} separately cancelled` },
      { label: "Success rate", value: rate(summary.completed, summary.completed + summary.unsuccessful),
        note: `${summary.completed} of ${summary.completed + summary.unsuccessful} terminal attempts` },
      { label: "Finalized tokens", value: formatNumber(summary.tokens), note: `Recorded on ${summary.measured} of ${summary.attempts} attempts` },
      { label: "Input tokens", value: formatNumber(summary.input), note: `Cached subset: ${formatNumber(summary.cached)} · ${summary.cached_measured} measured` },
      { label: "Output tokens", value: formatNumber(summary.output), note: `Reasoning subset: ${formatNumber(summary.reasoning)} · ${summary.reasoning_measured} measured` },
    ]} />
    <div className="operations-columns">
      <Trend series={series} range={range} metric="attempts" />
      <Trend series={series} range={range} metric="tokens" />
    </div>
    <div className="operations-columns">
      {([["By protocol", protocols], ["By activity scope", provenance]] as const).map(([title, rows]) => <section key={title} className="operations-panel">
        <h3>{title}</h3>
        <Table size="small" rowKey="bucket" pagination={false} dataSource={rows} locale={{ emptyText: "No matching attempts" }}
          columns={[
            { title: "Group", render: (_, row) => title === "By protocol" ? row.bucket : human(row.bucket) },
            { title: "Attempts", dataIndex: "attempts" }, { title: "Completed", dataIndex: "completed" },
            { title: "Failed", dataIndex: "failed" }, { title: "Tokens", render: (_, row) => formatNumber(row.tokens) },
          ]} />
      </section>)}
    </div>
  </>}</DataPanel>;
}

function ExecutionHistory({ params, page, setPage }: { params: URLSearchParams; page: number; setPage: (page: number) => void }) {
  const search = new URLSearchParams(params);
  search.set("limit", "20");
  search.set("offset", String((page - 1) * 20));
  const query = useOperationsRead<Page<ExecutionRow>>(`/admin/operations/executions?${search}`);
  return <CatalogTable query={query} page={page} setPage={setPage} rowKey="execution_id" width={910}
    empty="No executions match this range and filters." columns={[
      { title: "Admitted (UTC)", render: (_, row) => <Link to={`/usage/executions/${row.execution_id}`}>{time(row.admitted_at).replace(" UTC", "")}</Link> },
      { title: "Customer", render: (_, row) => <Link to={`/customers/${row.customer_id}`}>{row.customer_name}</Link> },
      { title: "Product", render: (_, row) => <Link to={`/subscriptions/${row.customer_id}/${row.subscription_id}`}>{row.product_name}</Link> },
      { title: "Source", render: (_, row) => <Link to={`/sources/${row.source_id}`}>{row.source_name}</Link> },
      { title: "Model", dataIndex: "requested_model" },
      { title: "Protocol", dataIndex: "protocol" },
      { title: "Status", render: (_, row) => <><State value={human(row.status)} /><div className="metadata">{human(row.provenance)}</div></> },
      { title: "Tokens", render: (_, row) => row.total_tokens == null ? unavailable : formatNumber(row.total_tokens) },
      { title: "Duration", render: (_, row) => row.duration_ms == null ? unavailable : `${formatNumber(row.duration_ms)} ms` },
    ]} />;
}

export function ExecutionRecord() {
  const { executionId } = useParams();
  const query = useOperationsRead<ExecutionDetail>(`/admin/operations/executions/${executionId}`);
  return <>
    <PageTitle title="Execution detail" description="Inspect attribution, dispatch, outcome and token evidence."
      action={<Link to="/usage?tab=history">Back to Execution History</Link>} />
    <QueryContent query={query}>{row => <>
      <div className="operations-columns">
        <DetailSection title="Attribution" items={[
          identifierItem("Execution ID", row.execution_id), identifierItem("Usage ID", row.usage_id),
          identifierItem("Customer ID", row.customer_id), field("Customer", <Link to={`/customers/${row.customer_id}`}>{row.customer_name}</Link>),
          identifierItem("Subscription ID", row.subscription_id), field("Subscription", <Link to={`/subscriptions/${row.customer_id}/${row.subscription_id}`}>{row.product_name}</Link>),
          identifierItem("Allocation ID", row.allocation_id), field("Allocation", <Link to={`/sources/${row.source_id}?tab=allocation`}>Source allocations</Link>),
          identifierItem("Assignment ID", row.assignment_id),
          identifierItem("Source ID", row.source_id), field("Source", <Link to={`/sources/${row.source_id}`}>{row.source_name}</Link>),
          identifierItem("Credential Revision ID", row.credential_revision_id),
          identifierItem("API Key ID", row.key_id), field("API key", <Link to={`/keys/${row.customer_id}/${row.key_id}`}>Key details</Link>),
          identifierItem("Order ID", row.order_id), field("Order", <Link to={`/orders/${row.order_id}`}>Order details</Link>),
          identifierItem("Plan Version ID", row.plan_version_id), field("Purchased tier", row.tier_name), field("Activity scope", human(row.provenance)),
        ]} />
        <DetailSection title="Execution lifecycle" items={[
          field("Status", <State value={human(row.status)} />), field("Persistence", human(row.persistence_state)),
          field("Protocol", row.protocol), field("Requested model", row.requested_model), field("Public model", row.public_model),
          field("Upstream model", row.upstream_model), field("Reported model", row.reported_model),
          field("Dispatch intent", row.intent_committed ? "Committed" : "No committed intent"),
          field("Admitted at", time(row.admitted_at)), field("Intent committed at", time(row.dispatched_at)),
          field("Completed at", time(row.completed_at)), field("Duration", row.duration_ms == null ? null : `${row.duration_ms} ms`),
          field("Applied upstream HTTP status", row.upstream_http_status), field("Final reason", row.outcome_reason),
          field("Applied supplier signal", row.protocol_issue), field("Usage state", human(row.usage_state)),
        ]} />
      </div>
      <div className="operations-columns">
        <DetailSection title="Finalized token usage" items={[
          field("Total tokens", formatNumber(row.total_tokens)), field("Input tokens", formatNumber(row.input_tokens)),
          field("Output tokens", formatNumber(row.output_tokens)), field("Cached input subset", formatNumber(row.cached_input_tokens)),
          field("Reasoning output subset", formatNumber(row.reasoning_output_tokens)),
          field("Financial applicability", row.financial_applicable ? "Applicable" : "Non-financial subscription usage"),
        ]} />
        <DetailSection title="Observed outcome" items={[
          field("Recorded at", time(row.observation_at)), field("Status", human(row.observed_status)),
          field("Usage state", human(row.observed_usage_state)), field("Upstream HTTP status", row.observed_upstream_http_status),
          field("Reason", row.observed_reason), field("Supplier signal", row.observed_issue),
          field("Late evidence", row.observation_at ? row.late_evidence ? "Yes" : "No" : null),
        ]} />
      </div>
    </>}</QueryContent>
  </>;
}
