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

const unavailable = "Chưa ghi nhận";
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
      help={invalid ? "Nhập UUID đầy đủ để áp dụng bộ lọc." : undefined}>
      <Input aria-label={label} placeholder="UUID chính xác" allowClear maxLength={36} value={value} onChange={event => {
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
    <PageTitle title="Sử dụng & lượt chạy" description="Phân tích mức sử dụng gói đăng ký và kiểm tra bản ghi thực thi Gateway." />
    <Tabs activeKey={history ? "history" : "analytics"} onChange={tab => update({ tab: tab === "history" ? tab : undefined })} items={[
      { key: "analytics", label: "Phân tích sử dụng" },
      { key: "history", label: "Lịch sử thực thi" },
    ]} />
    <section className="surface operations-panel">
      <Form component="div" layout="vertical" className="operations-filters">
        <DateRange dates={dates} change={next => update(operatorRange(next))} />
        <Form.Item label="Khách hàng"><EntityFilter<Customer> label="Khách hàng" path="/admin/customers"
          value={filters.customerId} detailPath={filters.customerId && "/admin/customers/" + filters.customerId}
          name={row => row.name} change={value => change("customerId", value)} /></Form.Item>
        <Form.Item label="Danh mục"><EntityFilter<Category> label="Danh mục" path="/admin/categories"
          value={filters.categoryId} detailPath={filters.categoryId && "/admin/categories/" + filters.categoryId}
          name={row => row.name} change={value => change("categoryId", value)} /></Form.Item>
        <Form.Item label="Sản phẩm"><EntityFilter<Product> key={filters.categoryId} label="Sản phẩm" path="/admin/products"
          filters={{ categoryId: filters.categoryId }} value={filters.productId}
          detailPath={filters.productId && "/admin/products/" + filters.productId}
          name={row => row.name} change={value => change("productId", value)} /></Form.Item>
        {filters.productId && <Form.Item label="Cấp dịch vụ"><EntityFilter<ServiceTier> key={filters.productId}
          label="Cấp dịch vụ" path={`/admin/products/${filters.productId}/service-tiers`} value={filters.tierId}
          detailPath={filters.tierId && `/admin/products/${filters.productId}/service-tiers/${filters.tierId}`}
          name={row => row.name} change={value => change("tierId", value)} /></Form.Item>}
        <Form.Item label="Nguồn"><EntityFilter<SourceRow> label="Nguồn" path="/admin/sources" searchField="name"
          value={filters.sourceId} detailPath={filters.sourceId && "/admin/sources/" + filters.sourceId}
          name={row => row.name} change={value => change("sourceId", value)} /></Form.Item>
        <Form.Item label="Gói đăng ký"><EntityFilter<Subscription> label="Gói đăng ký" path="/admin/entitlements"
          filters={{ customerId: filters.customerId, productId: filters.productId, tierId: filters.tierId }}
          value={filters.subscriptionId} name={row => `${row.plan_name} · ${row.customer_name} · v${row.version} · ${human(row.lifecycle_condition)}`}
          change={value => change("subscriptionId", value)} /></Form.Item>
        <Form.Item label="Khóa API"><EntityFilter<KeyRecord> label="Khóa API" path="/admin/api-keys"
          filters={{ customerId: filters.customerId }} value={filters.apiKeyId}
          name={row => `${row.label ?? `Khóa ${human(row.policy_type).toLowerCase()}`} · ${row.customer_name} · ${human(row.lifecycle_condition)}`}
          change={value => change("apiKeyId", value)} /></Form.Item>
        <Form.Item label="Giao thức">{enumSelect("protocol", "Tất cả giao thức", ["JSON", "SSE"])}</Form.Item>
        <Form.Item label="Trạng thái thực thi">{enumSelect("status", "Tất cả trạng thái", statuses)}</Form.Item>
        <Form.Item label="Phạm vi hoạt động">{enumSelect("provenance", "Tất cả hoạt động", scopes)}</Form.Item>
        <Form.Item label="Mô hình được yêu cầu"><Input aria-label="Mô hình được yêu cầu" placeholder="ID mô hình chính xác" maxLength={200}
          allowClear value={filters.model ?? ""} onChange={event => change("model", event.target.value)} /></Form.Item>
        {history && <Form.Item label="Tìm trong lịch sử"><Input aria-label="Tìm trong lịch sử" placeholder="Khách hàng, sản phẩm, nguồn hoặc mô hình"
          maxLength={120} allowClear value={filters.search ?? ""} onChange={event => change("search", event.target.value)} /></Form.Item>}
        {advanced && idFields.map(name => idInput(name, (({ customerId: "Khách hàng", categoryId: "Danh mục",
          productId: "Sản phẩm", tierId: "Cấp dịch vụ", subscriptionId: "Gói đăng ký", sourceId: "Nguồn", apiKeyId: "Khóa API" }) as Record<string, string>)[name] + " ID"))}
      </Form>
      <div className="catalog-actions">
        <Button onClick={() => { update(Object.fromEntries(focusedFields.map(field => [field, undefined]))); setDraftIds({}); }}>Đặt lại bộ lọc</Button>
        <Button aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>{advanced ? "Ẩn bộ lọc theo ID" : "Lọc theo ID chính xác"}</Button>
      </div>
    </section>
    {history ? <ExecutionHistory params={params} page={page} setPage={setPage} backSearch={location.toString()} />
      : <UsageAnalytics params={params} range={range} />}
  </>;
}

function UsageAnalytics({ params, range }: { params: URLSearchParams; range: { from: string; to: string } }) {
  const query = useOperationsRead<Analytics>(`/admin/operations/usage?${params}`);
  return <DataPanel title="Hoạt động và số liệu token" query={query}>{({ summary, series, protocols, provenance }) => <>
    <MetricStrip items={[
      { label: "Lượt thực thi", value: formatNumber(summary.attempts), note: `${summary.dispatched} ý định gửi đã ghi nhận` },
      { label: "Hoàn tất", value: formatNumber(summary.completed), note: `${summary.pending} lượt đang chờ` },
      { label: "Thất bại", value: formatNumber(summary.failed), note: `${summary.cancelled} lượt đã hủy` },
      { label: "Tỷ lệ thành công", value: rate(summary.completed, summary.completed + summary.unsuccessful),
        note: `${summary.completed} trên ${summary.completed + summary.unsuccessful} lượt đã kết thúc` },
      { label: "Token đã chốt", value: formatNumber(summary.tokens), note: `Ghi nhận ở ${summary.measured} trên ${summary.attempts} lượt` },
      { label: "Token đầu vào", value: formatNumber(summary.input), note: `Trong bộ nhớ đệm ${formatNumber(summary.cached)} · ${summary.cached_measured} lượt được đo` },
      { label: "Token đầu ra", value: formatNumber(summary.output), note: `Token suy luận ${formatNumber(summary.reasoning)} · ${summary.reasoning_measured} lượt được đo` },
    ]} />
    <div className="operations-columns">
      <Trend series={series} range={range} metric="attempts" />
      <Trend series={series} range={range} metric="tokens" />
    </div>
    <div className="operations-columns">
      {([["Theo giao thức", protocols], ["Theo phạm vi hoạt động", provenance]] as const).map(([title, rows]) => <section key={title} className="operations-panel">
        <h3>{title}</h3>
        <Table size="small" rowKey="bucket" pagination={false} dataSource={rows} locale={{ emptyText: "Không có lượt thử phù hợp" }}
          columns={[
            { title: "Nhóm", render: (_, row) => title === "Theo giao thức" ? row.bucket : human(row.bucket) },
            { title: "Lượt thử", dataIndex: "attempts" }, { title: "Hoàn tất", dataIndex: "completed" },
            { title: "Thất bại", dataIndex: "failed" }, { title: "Token", render: (_, row) => formatNumber(row.tokens) },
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
    empty="Không có lượt thực thi phù hợp với khoảng ngày và bộ lọc." columns={[
      { title: "Đã tiếp nhận", render: (_, row) => <Link to={`/usage/executions/${row.execution_id}?${backSearch}`}>{time(row.admitted_at)}</Link> },
      { title: "Khách hàng", render: (_, row) => <Link to={`/customers/${row.customer_id}`}>{row.customer_name}</Link> },
      { title: "Sản phẩm", render: (_, row) => <Link to={`/subscriptions/${row.customer_id}/${row.subscription_id}`}>{row.product_name}</Link> },
      { title: "Nguồn", render: (_, row) => <Link to={`/sources/${row.source_id}`}>{row.source_name}</Link> },
      { title: "Mô hình", dataIndex: "requested_model" },
      { title: "Giao thức", dataIndex: "protocol" },
      { title: "Trạng thái", render: (_, row) => <><State value={human(row.status)} /><div className="metadata">{human(row.provenance)}</div></> },
      { title: "Token", render: (_, row) => row.total_tokens == null ? unavailable : formatNumber(row.total_tokens) },
      { title: "Thời hạn", render: (_, row) => duration(row.duration_ms) },
    ]} />;
}

export function ExecutionRecord() {
  const { executionId } = useParams();
  const [search] = useSearchParams();
  const back = new URLSearchParams(search);
  back.set("tab", "history");
  const query = useOperationsRead<ExecutionDetail>(`/admin/operations/executions/${executionId}`);
  return <>
    <PageTitle title="Chi tiết lượt thực thi" description="Xem liên kết nghiệp vụ, quá trình gửi yêu cầu, kết quả và số liệu token."
      action={<Link to={"/usage?" + back}>Quay lại lịch sử thực thi</Link>} />
    <QueryContent query={query}>{row => <>
      <div className="operations-columns">
        <DetailSection title="Liên kết nghiệp vụ" items={[
          identifierItem("ID lượt thực thi", row.execution_id), identifierItem("ID bản ghi sử dụng", row.usage_id),
          relationship("Khách hàng", "ID khách hàng", row.customer_id, `/customers/${row.customer_id}`, row.customer_name),
          relationship("Gói đăng ký", "ID gói đăng ký", row.subscription_id, `/subscriptions/${row.customer_id}/${row.subscription_id}`, row.product_name),
          relationship("Phân bổ", "ID phân bổ", row.allocation_id, `/sources/${row.source_id}?tab=allocation`, "Phân bổ nguồn"),
          identifierItem("ID lượt gán", row.assignment_id),
          relationship("Nguồn", "ID nguồn", row.source_id, `/sources/${row.source_id}`, row.source_name),
          identifierItem("ID phiên bản thông tin truy cập", row.credential_revision_id),
          relationship("Khóa API", "ID khóa API", row.key_id, `/keys/${row.customer_id}/${row.key_id}`, "Chi tiết khóa"),
          relationship("Đơn hàng", "ID đơn hàng", row.order_id, `/orders/${row.order_id}`, "Chi tiết đơn hàng"),
          identifierItem("ID phiên bản gói", row.plan_version_id), field("Cấp dịch vụ đã mua", row.tier_name), field("Phạm vi hoạt động", human(row.provenance)),
        ]} />
        <DetailSection title="Vòng đời thực thi" items={[
          field("Trạng thái", <State value={human(row.status)} />), field("Trạng thái lưu trữ", human(row.persistence_state)),
          field("Giao thức", row.protocol), field("Mô hình được yêu cầu", row.requested_model), field("Mô hình công khai", row.public_model),
          field("Mô hình nhà cung cấp", row.upstream_model), field("Mô hình được báo cáo", row.reported_model),
          field("Ý định gửi yêu cầu", row.intent_committed ? "Đã ghi nhận" : "Chưa ghi nhận ý định gửi"),
          field("Tiếp nhận lúc", time(row.admitted_at)), field("Ghi nhận ý định gửi lúc", time(row.dispatched_at)),
          field("Hoàn tất lúc", time(row.completed_at)), field("Thời hạn", duration(row.duration_ms)),
          field("Mã HTTP áp dụng từ nhà cung cấp", row.upstream_http_status), field("Lý do cuối cùng", row.outcome_reason && human(row.outcome_reason)),
          field("Tín hiệu nhà cung cấp đã áp dụng", row.protocol_issue && human(row.protocol_issue)), field("Trạng thái sử dụng", human(row.usage_state)),
        ]} />
      </div>
      <div className="operations-columns">
        <DetailSection title="Mức sử dụng token đã chốt" items={[
          field("Tổng token", formatNumber(row.total_tokens)), field("Token đầu vào", formatNumber(row.input_tokens)),
          field("Token đầu ra", formatNumber(row.output_tokens)), field("Token đầu vào từ bộ nhớ đệm", formatNumber(row.cached_input_tokens)),
          field("Token suy luận đầu ra", formatNumber(row.reasoning_output_tokens)),
          field("Áp dụng tài chính", row.financial_applicable ? "Có áp dụng" : "Mức sử dụng gói không tính tài chính"),
        ]} />
        <DetailSection title="Kết quả quan sát" items={[
          field("Ghi nhận lúc", time(row.observation_at)), field("Trạng thái", human(row.observed_status)),
          field("Trạng thái sử dụng", human(row.observed_usage_state)), field("Mã HTTP từ nhà cung cấp", row.observed_upstream_http_status),
          field("Lý do", row.observed_reason && human(row.observed_reason)), field("Tín hiệu nhà cung cấp", row.observed_issue && human(row.observed_issue)),
          field("Bằng chứng đến muộn", row.observation_at ? row.late_evidence ? "Có" : "Không" : null),
        ]} />
      </div>
    </>}</QueryContent>
  </>;
}
