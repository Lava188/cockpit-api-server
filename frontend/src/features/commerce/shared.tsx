import { useId, useRef, useState, type ReactNode } from "react";
import { Button, Descriptions, Drawer, Form, Select, Space, Tag } from "antd";
import { Link } from "react-router";
import { ErrorState } from "../../components/shared";
import { useDebouncedSearch, utc } from "../catalog/shared";
import { label } from "../sources/data";
import { useCommercePage, type Customer } from "./data";

export const when = (value: string | null) => value ? utc(value) : "—";

export function State({ value }: { value: string }) {
  const color = ["Active", "Delivered", "Paid", "Allocated", "Acknowledged"].includes(value) ? "success"
    : ["Revoked", "Expired", "Disabled", "Needs attention", "Quarantined"].includes(value) ? "warning" : "default";
  return <Tag color={color}>{value}</Tag>;
}
export const lifecycleLabel = (value: string) => value === "PENDING_ACTIVATION" ? "Pending activation" : label(value);
export const recordOptions = (values: string[]) => values.map(value => ({ value, label: lifecycleLabel(value) }));

export function RecordDetails({ fields }: { fields: [string, ReactNode][] }) {
  return <Descriptions size="small" bordered column={1} className="catalog-details"
    items={fields.map(([name, children]) => ({ key: name, label: name, children }))} />;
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

export function RecordScope({ synthetic, internal }: { synthetic: boolean; internal?: boolean }) {
  return <>
    {synthetic && <Tag color="warning">Synthetic fixture</Tag>}
    {internal && <Tag color="blue">Internal acceptance</Tag>}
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
