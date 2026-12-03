import { identifierItem } from "../../components/IdentifierValue";
import { Alert, App, Button, Descriptions, Drawer, Form, Input, Select, Space, Table } from "antd";
import type { TableColumnsType } from "antd";
import type { UseQueryResult } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { Page, Product, TierRequirements } from "../../api/contracts";
import { ErrorState, Pager, StatusTag } from "../../components/shared";
import { text } from "../../text";
import { useCatalogMutation, useCatalogOptions } from "./queries";

export const activeStatuses = [{ value: "ACTIVE", label: "Active" }, { value: "DISABLED", label: "Disabled" }];
export const planStatuses = [{ value: "ACTIVE", label: "Active" }, { value: "RETIRED", label: "Retired" }];
export const utc = (value: string) => new Date(value).toISOString().replace("T", " ").slice(0, 19) + " UTC";

export function useDebouncedSearch(value: string) {
  const [term, setTerm] = useState(value.trim());
  useEffect(() => {
    const timer = setTimeout(() => setTerm(value.trim()), 300);
    return () => clearTimeout(timer);
  }, [value]);
  return term;
}

export function CatalogTable<T extends object>({ query, columns, page, setPage, empty, toolbar, width = 750, filtering = false, rowKey = "id" }: {
  query: UseQueryResult<Page<T>>;
  columns: TableColumnsType<T>;
  page: number;
  setPage: (value: number) => void;
  empty: string;
  toolbar?: ReactNode;
  width?: number;
  filtering?: boolean;
  rowKey?: string;
}) {
  const loading = query.isFetching || filtering;
  return (
    <section className="surface">
      <div className="toolbar">
        <Space wrap>{toolbar}</Space>
        <Button loading={loading} onClick={() => void query.refetch()}>Refresh</Button>
      </div>
      {query.isError ? <ErrorState error={query.error} retry={() => void query.refetch()} /> :
        <Table<T> rowKey={rowKey} size="small" pagination={false} scroll={{ x: width }}
          columns={columns} dataSource={query.data?.data ?? []} loading={loading}
          locale={{ emptyText: empty }} />}
      <Pager page={page} count={query.data?.data.length ?? 0} total={query.data?.total}
        loading={loading || query.isError}
        previous={() => setPage(page - 1)} next={() => setPage(page + 1)} />
    </section>
  );
}

export function QueryContent<T>({ query, children }: {
  query: UseQueryResult<T>;
  children: (data: T) => ReactNode;
}) {
  const failure = query.isError && <ErrorState error={query.error} retry={() => void query.refetch()} />;
  if (query.data === undefined) return failure || <p role="status">Loading…</p>;
  return <>{failure}{children(query.data)}</>;
}

export function EditorData<T>({ query, title, close, children }: {
  query: UseQueryResult<T>;
  title: string;
  close: () => void;
  children: (data: T) => ReactNode;
}) {
  return query.data !== undefined ? children(query.data) :
    <Drawer open title={title} size={480} onClose={close}>
      <QueryContent query={query}>{() => null}</QueryContent>
    </Drawer>;
}

export function CatalogEditor<T extends object>({ title, initial, children, close, request, ready = true, submitLabel = text.save }: {
  title: string;
  initial: T;
  children: ReactNode;
  close: () => void;
  request: (values: T) => Parameters<ReturnType<typeof useCatalogMutation>["mutateAsync"]>[0];
  ready?: boolean;
  submitLabel?: string;
}) {
  const { message } = App.useApp();
  const mutation = useCatalogMutation();
  const pending = useRef(false);
  const formId = useId();
  return (
    <Drawer open title={title} size={480} onClose={() => { if (!pending.current) close(); }}
      keyboard={!mutation.isPending} maskClosable={!mutation.isPending}>
      {mutation.isError && <ErrorState error={mutation.error} />}
      <Form<T> name={formId} layout="vertical" initialValues={initial} disabled={mutation.isPending} requiredMark={false}
        scrollToFirstError={{ focus: true }}
        onFinish={async (values) => {
          if (pending.current || !ready) return;
          pending.current = true;
          try {
            await mutation.mutateAsync(request(values));
            message.success("Catalog changes saved.");
            close();
          } catch {
            // The drawer renders the mutation error and keeps the submitted fields.
          } finally {
            pending.current = false;
          }
        }}>
        {children}
        <Space wrap>
          <Button type="primary" htmlType="submit" loading={mutation.isPending} disabled={!ready}>{submitLabel}</Button>
          <Button onClick={close}>{text.cancel}</Button>
        </Space>
      </Form>
    </Drawer>
  );
}

export function CodeField({ code }: { code?: string }) {
  return code ? <Form.Item label="Code"><code>{code}</code></Form.Item> :
    <Form.Item name="code" label="Code" rules={[{ required: true }, {
      pattern: /^[A-Z0-9][A-Z0-9_-]{0,63}$/, message: "Use up to 64 uppercase letters, digits, underscores or hyphens. Start with a letter or digit.",
    }]}><Input maxLength={64} /></Form.Item>;
}

export function NameField() {
  return <Form.Item name="name" label="Name" rules={[{ required: true, whitespace: true }, { max: 200 }]}>
    <Input maxLength={200} />
  </Form.Item>;
}

export function DescriptionField() {
  return <Form.Item name="description" label="Description" rules={[{ max: 2000 }]}>
    <Input.TextArea rows={3} maxLength={2000} showCount />
  </Form.Item>;
}

export function StatusField({ plan = false }: { plan?: boolean }) {
  return <Form.Item name="status" label="Status" rules={[{ required: true }]}>
    <Select options={plan ? planStatuses : activeStatuses} />
  </Form.Item>;
}

export function NamedDetails({ record, primaryIdLabel, extra = [] }: {
  primaryIdLabel: string;
  record: { id: string; name: string; code: string; status: string; description?: string | null };
  extra?: { key: string; label: string; children: ReactNode }[];
}) {
  return <Descriptions className="catalog-details" size="small" bordered column={1} items={[
    identifierItem(primaryIdLabel, record.id),
    { key: "name", label: "Name", children: record.name },
    { key: "code", label: "Code", children: <code>{record.code}</code> },
    { key: "status", label: "Status", children: <StatusTag status={record.status} /> },
    ...(record.description === undefined ? [] : [{ key: "description", label: "Description", children: record.description || "—" }]),
    ...extra,
  ]} />;
}

export function RequirementsDetails({ requirements }: { requirements: TierRequirements }) {
  return <dl className="catalog-requirements">
    <dt>Required capabilities</dt><dd>{requirements.requiredCapabilities?.join(", ") || "None configured"}</dd>
    <dt>Usage allowance reference</dt><dd>{requirements.usageAllowanceRef || "—"}</dd>
    <dt>Reset policy reference</dt><dd>{requirements.resetPolicyRef || "—"}</dd>
  </dl>;
}

export const option = (row: { id: string; name: string; code: string }) => ({ value: row.id, label: `${row.name} (${row.code})` });

export function ProductScope({ value, change }: { value?: string; change: (value?: string) => void }) {
  const products = useCatalogOptions<Product>("products");
  return <div className="catalog-scope">
    <label htmlFor="catalog-product-scope">Product</label>
    <Select id="catalog-product-scope" value={value} onChange={change} allowClear showSearch
      optionFilterProp="label" className="catalog-selector" placeholder="Select a product"
      loading={products.isPending} options={products.data?.map(option)}
      notFoundContent={products.isPending ? "Loading products…" : "No products found"} />
    {products.isError && <ErrorState error={products.error} retry={() => void products.refetch()} />}
  </div>;
}

export function AvailabilityNote() {
  return <Alert showIcon type="warning" title="Status changes can affect availability for new sales." />;
}
