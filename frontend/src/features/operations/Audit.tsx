import { Button, Form, Input, Select } from "antd";
import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import type { Page } from "../../api/contracts";
import { identifierItem } from "../../components/IdentifierValue";
import { PageTitle } from "../../components/shared";
import { CatalogTable, QueryContent, useDebouncedSearch } from "../catalog/shared";
import { type AuditEvent, operationParams, useOperationsRead } from "./data";
import { DateRange, defaultDates, DetailSection, human, time, useDateRange } from "./shared";

import { EntityFilter, exactId as uuid } from "./EntityFilter";

const selectableTargets: Record<string, { path: string; searchField?: string }> = {
  customer: { path: "/admin/customers" },
  source: { path: "/admin/sources", searchField: "name" },
  product: { path: "/admin/products" },
  category: { path: "/admin/categories" },
};
const directPaths: Record<string, string> = {
  customer: "/customers", source: "/sources", order: "/orders", payment: "/orders/payments",
  plan: "/catalog/plans", product: "/catalog/products", category: "/catalog/categories",
};
const metadataLabels: Record<string, string> = {
  customerId: "ID khách hàng",
  orderId: "ID đơn hàng",
  sourceId: "ID nguồn",
  entitlementId: "ID quyền sử dụng",
  planVersionId: "ID phiên bản gói",
  profileId: "ID hồ sơ",
  allowanceId: "ID hạn mức",
  attemptId: "ID lần thử",
  credentialRevisionId: "ID phiên bản thông tin truy cập",
  operationId: "ID thao tác",
  caseId: "ID vụ việc",
  active: "Đang hoạt động",
  modelCount: "Số mô hình",
  previousAttempts: "Số lần thử trước",
  generation: "Lần cấp",
  upstreamHttpStatus: "Mã HTTP từ nhà cung cấp",
  internalScope: "Phạm vi nội bộ",
};
const filterFields = [
  { name: "action", label: "Hành động" },
  { name: "targetId", label: "ID đối tượng", id: true }, { name: "outcome", label: "Mã kết quả" },
];

function Entity({ event }: { event: AuditEvent }) {
  const { target_type, target_id, metadata } = event;
  const direct = directPaths[target_type];
  const customer = typeof metadata.customerId === "string" ? metadata.customerId : null;
  const source = typeof metadata.sourceId === "string" ? metadata.sourceId : null;
  const path = direct ? `${direct}/${target_id}`
    : target_type === "api_key" && customer ? `/keys/${customer}/${target_id}`
    : target_type === "entitlement" && customer ? `/subscriptions/${customer}/${target_id}`
    : target_type.startsWith("source_") && source ? `/sources/${source}` : null;
  return path ? <Link to={path}>{human(target_type)}</Link> : <>{human(target_type)}</>;
}

export function AuditLogs() {
  const [params] = useSearchParams();
  const dates = useDateRange(params);
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [advanced, setAdvanced] = useState(false);
  const target = selectableTargets[filters.targetType];
  const raw = operationParams(filters).toString();
  const settled = useDebouncedSearch(raw);
  const search = new URLSearchParams(settled);
  const change = (name: string, value?: string) => {
    setFilters(previous => ({ ...previous, ...(name === "targetType" ? { targetId: "" } : {}), [name]: value ?? "" }));
    setPage(1);
  };
  const invalid = filterFields.filter(field => field.id && filters[field.name] && !uuid.test(filters[field.name]));
  for (const field of filterFields) if (field.id && !uuid.test(search.get(field.name) ?? "")) search.delete(field.name);
  for (const [key, value] of Object.entries({ ...dates.range, includeTotal: "true", limit: "20", offset: String((page - 1) * 20) }))
    search.set(key, value);
  const query = useOperationsRead<Page<AuditEvent>>(`/admin/audit-logs?${search}`);
  return <>
    <PageTitle title="Nhật ký quản trị" description="Xem hoạt động quản trị đã ghi nhận và các bản ghi nghiệp vụ liên quan." />
    <section className="surface operations-panel">
      <Form component="div" layout="vertical" className="operations-filters">
        <DateRange dates={dates.dates} change={range => { dates.setDates(range); setPage(1); }} />
        <Form.Item label="Người thực hiện"><EntityFilter<{ id: string; name: string }> label="Người thực hiện" path="/admin/audit-actors"
          value={filters.adminId} name={row => row.name} change={value => change("adminId", value)} /></Form.Item>
        <Form.Item label="Loại đối tượng">{advanced ? <Input aria-label="Loại đối tượng" allowClear value={filters.targetType ?? ""}
          onChange={event => change("targetType", event.target.value)} /> :
          <Select aria-label="Loại đối tượng" placeholder="Tất cả loại đối tượng" allowClear value={filters.targetType || undefined}
            options={Object.keys(selectableTargets).map(value => ({ value, label: human(value) }))}
            onChange={value => change("targetType", value)} />}</Form.Item>
        {target && <Form.Item label={human(filters.targetType)}><EntityFilter<{ id: string; name: string }> key={filters.targetType}
          label={human(filters.targetType)} path={target.path} searchField={target.searchField}
          value={uuid.test(filters.targetId ?? "") ? filters.targetId : undefined}
          detailPath={uuid.test(filters.targetId ?? "") ? target.path + "/" + filters.targetId : undefined}
          name={row => row.name} change={value => change("targetId", value)} /></Form.Item>}
        {filterFields.filter(field => advanced || !field.id).map(field => <Form.Item key={field.name} label={field.label}
          validateStatus={invalid.includes(field) ? "warning" : undefined}
          help={invalid.includes(field) ? "Nhập UUID đầy đủ để áp dụng bộ lọc." : undefined}>
          <Input aria-label={field.label} placeholder={field.id ? "UUID chính xác" : "Khớp chính xác"}
            allowClear maxLength={field.id ? 36 : 200} value={filters[field.name] ?? ""}
            onChange={event => change(field.name, event.target.value.trimStart())} />
        </Form.Item>)}
      </Form>
      <div className="catalog-actions">
        <Button onClick={() => { setFilters({}); dates.setDates(defaultDates()); setPage(1); }}>Đặt lại bộ lọc</Button>
        <Button aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>{advanced ? "Ẩn bộ lọc nâng cao" : "Bộ lọc nâng cao"}</Button>
      </div>
    </section>
    <CatalogTable query={query} page={page} setPage={setPage} width={810} filtering={raw !== settled}
      empty="Không có sự kiện quản trị phù hợp với khoảng ngày và bộ lọc." columns={[
        { title: "Thời điểm", render: (_, row) => <Link to={`/audit/${row.id}`}>{time(row.created_at)}</Link> },
        { title: "Người thực hiện", dataIndex: "actor_name" },
        { title: "Hành động", render: (_, row) => <span title={row.action}>{human(row.action)}</span> },
        { title: "Đối tượng", render: (_, row) => <Entity event={row} /> },
        { title: "Kết quả", render: (_, row) => human(row.outcome ?? row.reason) },
      ]} />
  </>;
}

export function AuditRecord() {
  const { auditId } = useParams();
  const query = useOperationsRead<AuditEvent>(`/admin/audit-logs/${auditId}`);
  const field = (label: string, children: React.ReactNode) => ({ key: label, label, children });
  return <>
    <PageTitle title="Sự kiện quản trị" description="Xem người thực hiện, bản ghi liên quan và kết quả đã ghi nhận."
      action={<Link to="/audit">Quay lại nhật ký quản trị</Link>} />
    <QueryContent query={query}>{event => <div className="operations-columns">
      <DetailSection title="Chi tiết sự kiện" items={[
        identifierItem("ID sự kiện", event.id), field("Thời điểm", time(event.created_at)),
        field("Người thực hiện", event.actor_name), identifierItem("ID người thực hiện", event.admin_id),
        field("Hành động", <span title={event.action}>{human(event.action)}</span>), field("Đối tượng", <Entity event={event} />), identifierItem("ID đối tượng", event.target_id),
        field("Kết quả ghi nhận", human(event.outcome)), field("Lý do ghi nhận", human(event.reason)),
      ]} />
      <DetailSection title="Siêu dữ liệu đã ghi nhận" items={
        Object.keys(event.metadata).length ? Object.entries(event.metadata).map(([key, value]) => {
          const label = metadataLabels[key] ?? key;
          return typeof value === "string" && uuid.test(value)
            ? identifierItem(label, value)
            : field(label, typeof value === "boolean" ? value ? "Có" : "Không" : typeof value === "string" ? human(value) : value);
        }) : [field("Siêu dữ liệu", "Chưa ghi nhận siêu dữ liệu hiển thị cho người vận hành.")]
      } />
    </div>}</QueryContent>
  </>;
}
