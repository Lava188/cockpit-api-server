import { Button, Form, Input, Select, Table, Tabs } from "antd";
import { useLayoutEffect, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import type { Category, Page, Product, ServiceTier } from "../../api/contracts";
import { identifierItem } from "../../components/IdentifierValue";
import { PageTitle } from "../../components/shared";
import { operatorRange, operatorTimeZone, rangeDates } from "../../time";
import { CatalogTable, QueryContent, useDebouncedSearch } from "../catalog/shared";
import { type Customer, type KeyRecord, type Subscription } from "../commerce/data";
import { State } from "../commerce/shared";
import type { SourceRow } from "../sources/data";
import { type Analytics, type ExecutionDetail, type ExecutionRow, operationParams, useOperationsRead } from "./data";
import { EntityFilter, exactId } from "./EntityFilter";
import { DataPanel, DateRange, defaultDates, DetailSection, duration, formatNumber, human, MetricStrip, rate, time, Trend } from "./shared";

const statuses = ["started", "completed", "failed", "timeout", "incomplete", "cancelled"];
const scopes = ["COMMERCIAL", "INTERNAL", "SYNTHETIC"];

const unavailable = "Not recorded";
const field = (label: string, children: React.ReactNode) => ({ key: label, label, children: children ?? unavailable });

const relationship = (label: string, idLabel: string, id: string, to: string, name: string) =>
  field(label, <div className="execution-relationship">
    <Link to={to}>{name}</Link>
    {identifierItem(idLabel, id).children}
  </div>);

const idFields = ["customerId", "categoryId", "productId", "tierId", "subscriptionId", "sourceId", "apiKeyId"];
const focusedFields = ["from", "to", "model", "search", "protocol", "status", "provenance", ...idFields];

export function UsageAndExecutions() {
  const [location, setLocation] = useSearchParams();
  const latestParams = useRef(location);
  useLayoutEffect(() => { latestParams.current = location; }, [location]);
  const history = location.get("tab") === "history";
  const [page, setPage] = useState(1);
  const [advanced, setAdvanced] = useState(false);
  const [draftIds, setDraftIds] = useState<Record<string, string>>({});
  const filters = Object.fromEntries(focusedFields.map(name => [name, location.get(name) ?? undefined]));
  for (const field of idFields) if (!exactId.test(filters[field] ?? "")) filters[field] = undefined;
  const dates = rangeDates(location.get("from"), location.get("to")) ?? defaultDates();
  const range = operatorRange(dates);
  const term = useDebouncedSearch(filters.search ?? "");
  const model = useDebouncedSearch(filters.model ?? "");

  function update(fields: Record<string, string | undefined>) {
    const next = new URLSearchParams(latestParams.current);
    for (const [name, value] of Object.entries(fields)) {
      if (value) next.set(name, value);
      else next.delete(name);
    }
    latestParams.current = next;
    setLocation(next, { replace: true });
    setPage(1);
  }

  function change(name: string, value?: string) {
    const dependent: Record<string, string[]> = {
      customerId: ["subscriptionId", "apiKeyId"], categoryId: ["productId", "tierId", "subscriptionId"],
      productId: ["tierId", "subscriptionId"], tierId: ["subscriptionId"],
    };
    const cleared = dependent[name] ?? [];
    setDraftIds(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => key !== name && !cleared.includes(key))));
    update({ ...Object.fromEntries(cleared.map(field => [field, undefined])), [name]: value });
  }

  const params = operationParams({ ...filters, ...range, search: history ? term : undefined, model,
    timeZone: history ? undefined : operatorTimeZone });
  const enumSelect = (name: string, label: string, list: string[]) =>
    <Select aria-label={label} className="operations-select" placeholder={label} allowClear value={filters[name]}
      options={list.map(value => ({ value, label: name === "protocol" ? value : human(value) }))}
      onChange={value => change(name, value)} />;
  const idInput = (name: string, label: string) => {
    const value = draftIds[name] ?? filters[name] ?? "";
    const invalid = value !== "" && !exactId.test(value);
    return <Form.Item key={name} label={label} validateStatus={invalid ? "warning" : undefined}
      help={invalid ? "Enter a complete UUID to apply this filter." : undefined}>
      <Input aria-label={label} placeholder="Exact UUID" allowClear maxLength={36} value={value} onChange={event => {
        const next = event.target.value.trim();
        if (!next || exactId.test(next)) change(name, next);
        else {
          if (filters[name]) change(name);
          setDraftIds(previous => ({ ...previous, [name]: next }));
        }
      }} />
    </Form.Item>;
  };

  return <>
    <PageTitle title="Usage & Executions" description="Analyze subscription activity and inspect Gateway execution records." />
    <Tabs activeKey={history ? "history" : "analytics"} onChange={tab => update({ tab: tab === "history" ? tab : undefined })} items={[
      { key: "analytics", label: "Usage Analytics" },
      { key: "history", label: "Execution History" },
    ]} />
    <section className="surface operations-panel">
      <Form component="div" layout="vertical" className="operations-filters">
        <DateRange dates={dates} change={next => update(operatorRange(next))} />
        <Form.Item label="Customer"><EntityFilter<Customer> label="Customer" path="/admin/customers"
          value={filters.customerId} detailPath={filters.customerId && "/admin/customers/" + filters.customerId}
          name={row => row.name} change={value => change("customerId", value)} /></Form.Item>
        <Form.Item label="Category"><EntityFilter<Category> label="Category" path="/admin/categories"
          value={filters.categoryId} detailPath={filters.categoryId && "/admin/categories/" + filters.categoryId}
          name={row => row.name} change={value => change("categoryId", value)} /></Form.Item>
        <Form.Item label="Product"><EntityFilter<Product> key={filters.categoryId} label="Product" path="/admin/products"
          filters={{ categoryId: filters.categoryId }} value={filters.productId}
          detailPath={filters.productId && "/admin/products/" + filters.productId}
          name={row => row.name} change={value => change("productId", value)} /></Form.Item>
        {filters.productId && <Form.Item label="Service tier"><EntityFilter<ServiceTier> key={filters.productId}
          label="Service tier" path={`/admin/products/${filters.productId}/service-tiers`} value={filters.tierId}
          detailPath={filters.tierId && `/admin/products/${filters.productId}/service-tiers/${filters.tierId}`}
          name={row => row.name} change={value => change("tierId", value)} /></Form.Item>}
        <Form.Item label="Source"><EntityFilter<SourceRow> label="Source" path="/admin/sources" searchField="name"
          value={filters.sourceId} detailPath={filters.sourceId && "/admin/sources/" + filters.sourceId}
          name={row => row.name} change={value => change("sourceId", value)} /></Form.Item>
        <Form.Item label="Subscription"><EntityFilter<Subscription> label="Subscription" path="/admin/entitlements"
          filters={{ customerId: filters.customerId, productId: filters.productId, tierId: filters.tierId }}
          value={filters.subscriptionId} name={row => `${row.plan_name} ? ${row.customer_name} ? v${row.version} ? ${human(row.lifecycle_condition)}`}
          change={value => change("subscriptionId", value)} /></Form.Item>
        <Form.Item label="API key"><EntityFilter<KeyRecord> label="API key" path="/admin/api-keys"
          filters={{ customerId: filters.customerId }} value={filters.apiKeyId}
          name={row => `${row.label ?? human(row.policy_type) + " key"} ? ${row.customer_name} ? ${human(row.lifecycle_condition)}`}
          change={value => change("apiKeyId", value)} /></Form.Item>
        <Form.Item label="Protocol">{enumSelect("protocol", "All protocols", ["JSON", "SSE"])}</Form.Item>
        <Form.Item label="Execution status">{enumSelect("status", "All statuses", statuses)}</Form.Item>
        <Form.Item label="Activity scope">{enumSelect("provenance", "All activity", scopes)}</Form.Item>
        <Form.Item label="Requested model"><Input aria-label="Requested model" placeholder="Exact model ID" maxLength={200}
          allowClear value={filters.model ?? ""} onChange={event => change("model", event.target.value)} /></Form.Item>
        {history && <Form.Item label="Search history"><Input aria-label="Search history" placeholder="Customer, product, Source or model"
          maxLength={120} allowClear value={filters.search ?? ""} onChange={event => change("search", event.target.value)} /></Form.Item>}
        {advanced && idFields.map(name => idInput(name, (({ customerId: "Customer", categoryId: "Category",
          productId: "Product", tierId: "Service tier", subscriptionId: "Subscription", sourceId: "Source", apiKeyId: "API key" }) as Record<string, string>)[name] + " ID"))}
      </Form>
      <div className="catalog-actions">
        <Button onClick={() => { update(Object.fromEntries(focusedFields.map(field => [field, undefined]))); setDraftIds({}); }}>Reset filters</Button>
        <Button aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>{advanced ? "Hide exact IDs" : "Filter by exact ID"}</Button>
      </div>
    </section>
    {history ? <ExecutionHistory params={params} page={page} setPage={setPage} backSearch={location.toString()} />
      : <UsageAnalytics params={params} range={range} />}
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

function ExecutionHistory({ params, page, setPage, backSearch }: { params: URLSearchParams; page: number; setPage: (page: number) => void; backSearch: string }) {
  const search = new URLSearchParams(params);
  search.set("limit", "20");
  search.set("offset", String((page - 1) * 20));
  const query = useOperationsRead<Page<ExecutionRow>>(`/admin/operations/executions?${search}`);
  return <CatalogTable query={query} page={page} setPage={setPage} rowKey="execution_id" width={910}
    empty="No executions match this range and filters." columns={[
      { title: "Admitted", render: (_, row) => <Link to={`/usage/executions/${row.execution_id}?${backSearch}`}>{time(row.admitted_at)}</Link> },
      { title: "Customer", render: (_, row) => <Link to={`/customers/${row.customer_id}`}>{row.customer_name}</Link> },
      { title: "Product", render: (_, row) => <Link to={`/subscriptions/${row.customer_id}/${row.subscription_id}`}>{row.product_name}</Link> },
      { title: "Source", render: (_, row) => <Link to={`/sources/${row.source_id}`}>{row.source_name}</Link> },
      { title: "Model", dataIndex: "requested_model" },
      { title: "Protocol", dataIndex: "protocol" },
      { title: "Status", render: (_, row) => <><State value={human(row.status)} /><div className="metadata">{human(row.provenance)}</div></> },
      { title: "Tokens", render: (_, row) => row.total_tokens == null ? unavailable : formatNumber(row.total_tokens) },
      { title: "Duration", render: (_, row) => duration(row.duration_ms) },
    ]} />;
}

export function ExecutionRecord() {
  const { executionId } = useParams();
  const [search] = useSearchParams();
  const back = new URLSearchParams(search);
  back.set("tab", "history");
  const query = useOperationsRead<ExecutionDetail>(`/admin/operations/executions/${executionId}`);
  return <>
    <PageTitle title="Execution detail" description="Inspect attribution, dispatch, outcome and token evidence."
      action={<Link to={"/usage?" + back}>Back to Execution History</Link>} />
    <QueryContent query={query}>{row => <>
      <div className="operations-columns">
        <DetailSection title="Attribution" items={[
          identifierItem("Execution ID", row.execution_id), identifierItem("Usage ID", row.usage_id),
          relationship("Customer", "Customer ID", row.customer_id, `/customers/${row.customer_id}`, row.customer_name),
          relationship("Subscription", "Subscription ID", row.subscription_id, `/subscriptions/${row.customer_id}/${row.subscription_id}`, row.product_name),
          relationship("Allocation", "Allocation ID", row.allocation_id, `/sources/${row.source_id}?tab=allocation`, "Source allocations"),
          identifierItem("Assignment ID", row.assignment_id),
          relationship("Source", "Source ID", row.source_id, `/sources/${row.source_id}`, row.source_name),
          identifierItem("Credential Revision ID", row.credential_revision_id),
          relationship("API key", "API Key ID", row.key_id, `/keys/${row.customer_id}/${row.key_id}`, "Key details"),
          relationship("Order", "Order ID", row.order_id, `/orders/${row.order_id}`, "Order details"),
          identifierItem("Plan Version ID", row.plan_version_id), field("Purchased tier", row.tier_name), field("Activity scope", human(row.provenance)),
        ]} />
        <DetailSection title="Execution lifecycle" items={[
          field("Status", <State value={human(row.status)} />), field("Persistence", human(row.persistence_state)),
          field("Protocol", row.protocol), field("Requested model", row.requested_model), field("Public model", row.public_model),
          field("Upstream model", row.upstream_model), field("Reported model", row.reported_model),
          field("Dispatch intent", row.intent_committed ? "Committed" : "No committed intent"),
          field("Admitted at", time(row.admitted_at)), field("Intent committed at", time(row.dispatched_at)),
          field("Completed at", time(row.completed_at)), field("Duration", duration(row.duration_ms)),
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
