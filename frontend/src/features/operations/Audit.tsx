import { Form, Input } from "antd";
import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import type { Page } from "../../api/contracts";
import { identifierItem } from "../../components/IdentifierValue";
import { PageTitle } from "../../components/shared";
import { CatalogTable, QueryContent, useDebouncedSearch } from "../catalog/shared";
import { type AuditEvent, operationParams, useOperationsRead } from "./data";
import { DateRange, DetailSection, human, time, useDateRange } from "./shared";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const directPaths: Record<string, string> = {
  customer: "/customers", source: "/sources", order: "/orders", payment: "/orders/payments",
  plan: "/catalog/plans", product: "/catalog/products", category: "/catalog/categories",
};
const filterFields = [
  { name: "actor", label: "Actor display name" }, { name: "adminId", label: "Actor ID", id: true },
  { name: "action", label: "Action" }, { name: "targetType", label: "Entity type" },
  { name: "targetId", label: "Entity ID", id: true }, { name: "outcome", label: "Outcome code" },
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
  const raw = operationParams(filters).toString();
  const settled = useDebouncedSearch(raw);
  const search = new URLSearchParams(settled);
  const invalid = filterFields.filter(field => field.id && filters[field.name] && !uuid.test(filters[field.name]));
  for (const field of filterFields) if (field.id && !uuid.test(search.get(field.name) ?? "")) search.delete(field.name);
  for (const [key, value] of Object.entries({ ...dates.range, includeTotal: "true", limit: "20", offset: String((page - 1) * 20) }))
    search.set(key, value);
  const query = useOperationsRead<Page<AuditEvent>>(`/admin/audit-logs?${search}`);
  return <>
    <PageTitle title="Audit Logs" description="Review recorded administrator activity and related business records." />
    <section className="surface operations-panel">
      <Form component="div" layout="vertical" className="operations-filters">
        <DateRange dates={dates.dates} change={range => { dates.setDates(range); setPage(1); }} />
        {filterFields.map(field => <Form.Item key={field.name} label={field.label}
          validateStatus={invalid.includes(field) ? "warning" : undefined}
          help={invalid.includes(field) ? "Enter a complete UUID to apply this filter." : undefined}>
          <Input aria-label={field.label} placeholder={field.id ? "Exact UUID" : "Exact match"}
            allowClear maxLength={field.id ? 36 : 200} value={filters[field.name]}
            onChange={event => {
              setFilters({ ...filters, [field.name]: event.target.value.trimStart() });
              setPage(1);
            }} />
        </Form.Item>)}
      </Form>
    </section>
    <CatalogTable query={query} page={page} setPage={setPage} width={810} filtering={raw !== settled}
      empty="No audit events match this range and filters." columns={[
        { title: "Timestamp (UTC)", render: (_, row) => <Link to={`/audit/${row.id}`}>{time(row.created_at).replace(" UTC", "")}</Link> },
        { title: "Actor", dataIndex: "actor_name" },
        { title: "Action", dataIndex: "action" },
        { title: "Entity", render: (_, row) => <Entity event={row} /> },
        { title: "Outcome", render: (_, row) => human(row.outcome ?? row.reason) },
      ]} />
  </>;
}

export function AuditRecord() {
  const { auditId } = useParams();
  const query = useOperationsRead<AuditEvent>(`/admin/audit-logs/${auditId}`);
  const field = (label: string, children: React.ReactNode) => ({ key: label, label, children });
  return <>
    <PageTitle title="Audit event" description="Inspect the actor, related record and recorded outcome."
      action={<Link to="/audit">Back to Audit Logs</Link>} />
    <QueryContent query={query}>{event => <div className="operations-columns">
      <DetailSection title="Event details" items={[
        identifierItem("Event ID", event.id), field("Timestamp", time(event.created_at)),
        field("Actor", event.actor_name), identifierItem("Actor ID", event.admin_id),
        field("Action", event.action), field("Entity", <Entity event={event} />), identifierItem("Entity ID", event.target_id),
        field("Recorded outcome", human(event.outcome)), field("Recorded reason", human(event.reason)),
      ]} />
      <DetailSection title="Recorded metadata" items={
        Object.keys(event.metadata).length ? Object.entries(event.metadata).map(([key, value]) => {
          const label = human(key.replace(/([a-z])([A-Z])/g, "$1 $2"));
          return typeof value === "string" && uuid.test(value)
            ? identifierItem(label, value)
            : field(label, typeof value === "boolean" ? value ? "Yes" : "No" : value);
        }) : [field("Metadata", "No operator-visible metadata recorded.")]
      } />
    </div>}</QueryContent>
  </>;
}
