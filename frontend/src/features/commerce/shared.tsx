import { useId, useRef, useState, type ReactNode } from "react";
import { Button, Descriptions, Drawer, Form, Select, Space, Tag } from "antd";
import { Link } from "react-router";
import { ErrorState } from "../../components/shared";
import { useDebouncedSearch, operatorTime } from "../catalog/shared";
import { label } from "../sources/data";
import { customerPath, useCommercePage, useCommerceRead, type Customer } from "./data";

export const when = (value: string | null) => value ? operatorTime(value) : "—";

export function State({ value }: { value: string }) {
  const color = ["Active", "Delivered", "Paid", "Allocated", "Acknowledged", "Fulfilled", "Completed"].includes(value) ? "success"
    : ["Failed", "Blocked"].includes(value) ? "error"
      : ["Revoked", "Expired", "Disabled", "Needs attention", "Quarantined", "Timeout", "Incomplete"].includes(value) ? "warning" : "default";
  return <Tag className="business-state" data-tone={color}>{value}</Tag>;
}
export const lifecycleLabel = (value?: string) => value === "PENDING_ACTIVATION" ? "Pending activation" : value ? label(value) : "Unavailable";
export const recordOptions = (values: string[]) => values.map(value => ({ value, label: lifecycleLabel(value) }));

export function RecordDetails({ fields }: { fields: [string, ReactNode][] }) {
  return <Descriptions size="small" bordered column={1} className="catalog-details"
    items={fields.map(([name, children]) => ({ key: name, label: name, children }))} />;
}

const accessReasons: Record<string, string> = {
  CUSTOMER_DISABLED: "Customer disabled",
  KEY_REVOKED: "API key revoked",
  KEY_EXPIRED: "API key expired",
  KEY_DISABLED: "API key disabled",
  KEY_UNAVAILABLE: "Package key unavailable",
  SUBSCRIPTION_INACTIVE: "Subscription inactive",
  SUBSCRIPTION_NOT_STARTED: "Subscription has not started",
  ALLOCATION_UNAVAILABLE: "Dedicated allocation unavailable",
  ASSIGNMENT_ENDED: "Assignment ended",
  SOURCE_INACTIVE: "Source inactive",
  GATEWAY_OFF: "Gateway execution off",
  NO_APPROVED_ENDPOINT: "No Gateway endpoint is approved",
  EXECUTION_SCOPE: "Gateway mode does not authorize this scope",
  ADMISSION_REQUIREMENTS: "Current Gateway admission requirements are unmet",
  NO_ELIGIBLE_SUBSCRIPTION: "No eligible subscription for this key",
  ACCOUNT_CHECK_REQUIRED: "Depends on the key, subscription and request",
  REQUEST_CHECK_REQUIRED: "Subject to Gateway admission for each request",
};

export function EffectiveAccess({ customerId, keyId, subscriptionId, fallback }: {
  customerId: string; keyId?: string | null; subscriptionId?: string; fallback?: string;
}) {
  const scope = new URLSearchParams();
  if (keyId) scope.set("keyId", keyId);
  if (subscriptionId) scope.set("subscriptionId", subscriptionId);
  const query = useCommerceRead<{ status: "BLOCKED" | "CONDITIONAL"; reason: string }>(
    `${customerPath(customerId)}/effective-access?${scope}`, true, 30_000);
  if (query.isError) return <>{fallback ?? "Unavailable"}</>;
  if (!query.data) return <span role="status">Checking access…</span>;
  const { status, reason } = query.data;
  if (status !== "BLOCKED" && status !== "CONDITIONAL") return <>Unavailable</>;
  return <>{status === "BLOCKED" ? "Blocked" : "Conditional"} · {accessReasons[reason] ?? "See Gateway policy"}</>;
}

export function CustomerLink({ id, name }: { id: string; name?: string }) {
  return <Link to={`/customers/${id}`}>{name ?? "View customer"}</Link>;
}

export function CustomerPicker({ value, change }: { value?: string; change: (value?: string) => void }) {
  const [search, setSearch] = useState("");
  const term = useDebouncedSearch(search);
  const query = useCommercePage<Customer>("/admin/customers", 1, { search: term || undefined });
  const [selected, setSelected] = useState<{ value: string; label: string }>();
  const options = query.data?.data.map(row => ({ value: row.id, label: row.name })) ?? [];
  if (selected && value === selected.value && !options.some(row => row.value === value)) options.unshift(selected);
  return <>
    <Select aria-label="Filter by customer" className="commerce-selector" placeholder="All customers"
      allowClear showSearch filterOption={false} value={value} onSearch={setSearch}
      loading={query.isFetching || term !== search.trim()} options={options}
      onChange={(id, option) => {
        setSelected(option && !Array.isArray(option) ? option : undefined);
        change(id);
      }}
      notFoundContent={query.isFetching ? "Searching customers…" : query.isError ? "Customer search unavailable" : "No matching customers"} />
    {query.isError && <ErrorState error={query.error} retry={() => void query.refetch()} />}
  </>;
}

export function RecordScope({ synthetic, internal, complimentary }: { synthetic: boolean; internal?: boolean; complimentary?: boolean }) {
  return <>
    {synthetic && <Tag color="warning">Synthetic fixture</Tag>}
    {internal && <Tag color="blue">Internal acceptance</Tag>}
    {complimentary && <Tag color="blue">Complimentary grant</Tag>}
  </>;
}

export function ActionDrawer<T extends object>({ title, initial, close, submit, children, action, danger, ready = true }: {
  title: string;
  initial?: T;
  close: () => void;
  submit: (values: T) => Promise<void>;
  children: ReactNode;
  action: string;
  danger?: boolean;
  ready?: boolean;
}) {
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState<unknown>();
  const formId = useId();
  return <Drawer open size={480} title={title} keyboard={!pending} closable={!pending}
    mask={{ closable: !pending }} onClose={() => { if (!inFlight.current) close(); }}>
    {error ? <ErrorState error={error} /> : null}
    <Form<T> name={formId} layout="vertical" requiredMark={false} initialValues={initial}
      disabled={pending} scrollToFirstError={{ focus: true }} onFinish={async values => {
        if (inFlight.current || !ready) return;
        inFlight.current = true;
        setPending(true);
        setError(undefined);
        try {
          await submit(values);
          close();
        } catch (failure) {
          setError(failure);
        } finally {
          inFlight.current = false;
          setPending(false);
        }
      }}>
      {children}
      <Space wrap>
        <Button type="primary" htmlType="submit" danger={danger} loading={pending} disabled={!ready}>{action}</Button>
        <Button disabled={pending} onClick={close}>Cancel</Button>
      </Space>
    </Form>
  </Drawer>;
}
