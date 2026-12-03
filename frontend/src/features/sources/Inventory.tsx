import { useRef, useState } from "react";
import { Alert, App, Button, Descriptions, Drawer, Form, Input, Select, Space, Table, Tabs } from "antd";
import { useMutation } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { api, ApiError, sourceValidationMessage } from "../../api/client";
import type { Category, Page, Product, ServiceTier } from "../../api/contracts";
import { ErrorState, PageTitle, StatusTag } from "../../components/shared";
import { useCatalogOptions } from "../catalog/queries";
import { CatalogTable, option, QueryContent, useDebouncedSearch, utc } from "../catalog/shared";
import { Eligibility } from "./Eligibility";
import { LifecycleActions, SourceActionError, SourceNameField, SourceValidationModel, sourceOrigins } from "./Lifecycle";

import { label, useSourceRead, useSourceRefresh, type Discovery, type SourceRow } from "./data";
const origin = { MANUAL: "Manual", EXTERNAL_PURCHASED: "Externally purchased" };
const statusOptions = ["ACTIVE", "DISABLED", "EXHAUSTED", "EXPIRED", "INVALID"].map(value => ({ value, label: label(value) }));
const listSize = 20;

function allowanceStatus(row: SourceRow) {
  const { claim, allowanceId, profileId, reviewRequired, publicEligible, internalOnly } = row.inventory;
  if (claim) return label(claim.state);
  if (internalOnly) return "Internal only";
  if (!allowanceId) return "Identity unresolved";
  if (reviewRequired) return "Allowance review required";
  if (publicEligible) return "Eligible for a published plan";
  return profileId ? "Ineligible for published plans" : "Profile required";
}

export function SourceInventory({ suppliers = false }: { suppliers?: boolean }) {
  return <SourceList key={String(suppliers)} suppliers={suppliers} />;
}

function SourceList({ suppliers }: { suppliers: boolean }) {
  const [page, setPage] = useState(1);
  const [name, setName] = useState("");
  const [supplier, setSupplier] = useState("");
  const [sourceType, setSourceType] = useState<string>();
  const [status, setStatus] = useState<string>();
  const [productId, setProductId] = useState<string>();
  const [open, setOpen] = useState(false);
  const term = useDebouncedSearch(name);
  const reference = useDebouncedSearch(supplier);
  const params = new URLSearchParams({ limit: String(listSize), offset: String((page - 1) * listSize), includeTotal: "true" });
  for (const [key, value] of Object.entries({ name: term, supplierReference: reference,
    status, sourceType: suppliers ? "EXTERNAL_PURCHASED" : sourceType, productId })) {
    if (value) params.set(key, value);
  }
  const query = useSourceRead<Page<SourceRow>>(`/admin/sources?${params}`);
  const products = useCatalogOptions<Product>("products", { enabled: !suppliers });
  return <>
    <PageTitle title={suppliers ? "Suppliers" : "Source Inventory"}
      description={suppliers ? "Review supplier references recorded on externally purchased Sources."
        : "Import upstream credentials and review the dedicated allowances behind your subscription plans."}
      action={!suppliers && <Button type="primary" onClick={() => setOpen(true)}>Import Source</Button>} />
    <CatalogTable query={query} page={page} setPage={setPage} width={suppliers ? 750 : 1000}
      empty={suppliers ? "No externally purchased Sources match these filters." : "No Sources match these filters."}
      filtering={term !== name.trim() || reference !== supplier.trim()}
      toolbar={<>
        <Input aria-label="Search Source names" placeholder="Search Source names" value={name} maxLength={200} allowClear
          onChange={event => { setName(event.target.value); setPage(1); }} />
        {suppliers ? <Input aria-label="Supplier reference" placeholder="Exact supplier reference" value={supplier} maxLength={160}
          allowClear onChange={event => { setSupplier(event.target.value); setPage(1); }} /> : <>
          <Select aria-label="Filter by origin" className="catalog-selector" allowClear placeholder="All origins" options={sourceOrigins}
            value={sourceType} onChange={value => { setSourceType(value); setPage(1); }} />
          <Select aria-label="Filter by Source status" className="catalog-status" allowClear placeholder="All statuses" options={statusOptions}
            value={status} onChange={value => { setStatus(value); setPage(1); }} />
          <QueryContent query={products}>{rows => <Select aria-label="Filter by Product" className="catalog-selector" allowClear showSearch
            optionFilterProp="label" placeholder="All products" options={rows.map(option)} value={productId}
            onChange={value => { setProductId(value); setPage(1); }} />}</QueryContent>
        </>}
      </>}
      columns={[
        { title: "Source", render: (_, row) => <Link to={`/sources/${row.id}`}>{row.name}</Link> },
        { title: "Product / Tier", render: (_, row) => <>{row.inventory.productName ?? "Unspecified"}
          {row.inventory.tierName && <><br /><small>{row.inventory.tierName}</small></>}</> },
        ...(suppliers ? [] : [{ title: "Origin", render: (_: unknown, row: SourceRow) => origin[row.source_type] }]),
        { title: "Supplier reference", render: (_, row) => row.inventory.supplierReference ?? (row.source_type === "MANUAL" ? "—" : "Unspecified") },
        { title: "Source status", render: (_, row) => <StatusTag status={row.status} /> },
        { title: "Allowance", render: (_, row) => allowanceStatus(row) },
        ...(!suppliers ? [
          { title: "Valid until", render: (_: unknown, row: SourceRow) => row.expires_at ? utc(row.expires_at) : "Unspecified" },
          { title: "Discovery", render: (_: unknown, row: SourceRow) => discoveryLabel(row.inventory.discovery) },
        ] : []),
      ]} />
    {open && <ImportSource close={() => setOpen(false)} />}
  </>;
}

interface ImportFields {
  name: string;
  sourceType: keyof typeof origin;
  categoryId: string;
  productId: string;
  serviceTierId: string;
  supplierReference?: string;
  baseUrl: string;
  apiKey: string;
  expiry?: string;
  validationModel?: string;
}

function ImportSource({ close }: { close: () => void }) {
  const [form] = Form.useForm<ImportFields>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>();
  const [validationModels, setValidationModels] = useState<string[]>([]);
  const submitting = useRef(false);
  const category = Form.useWatch("categoryId", form);
  const product = Form.useWatch("productId", form);
  const type = Form.useWatch("sourceType", form);
  const navigate = useNavigate();
  const refresh = useSourceRefresh();
  const categories = useCatalogOptions<Category>("categories", { filters: { status: "ACTIVE" } });
  const products = useCatalogOptions<Product>("products", { enabled: Boolean(category), filters: { categoryId: category, status: "ACTIVE" } });
  const tiers = useCatalogOptions<ServiceTier>("service-tiers", { parent: product, enabled: Boolean(product), filters: { status: "ACTIVE" } });
  async function submit(values: ImportFields) {
    if (submitting.current) return;
    submitting.current = true;
    const { categoryId: _category, expiry, supplierReference, ...body } = values;
    setSaving(true);
    setError(undefined);
    try {
      const source = await api.request<{ status: "SAVED"; id: string } | { status: "MODEL_SELECTION_REQUIRED"; models: string[] }>(
        "/admin/sources/validate-and-save", { method: "POST", body: {
        ...body, ...(expiry && { expiresAt: new Date(expiry).toISOString() }),
        ...(values.sourceType === "EXTERNAL_PURCHASED" && supplierReference?.trim() && { supplierReference: supplierReference.trim() }),
      } });
      if (source.status === "MODEL_SELECTION_REQUIRED") {
        setValidationModels(source.models);
        return;
      }
      form.resetFields();
      void refresh();
      close();
      navigate(`/sources/${source.id}?tab=models`);
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === "source_validation_model_missing") {
        setValidationModels([]);
        form.setFieldValue("validationModel", undefined);
      }
      setError(failure);
    }
    finally {
      submitting.current = false;
      setSaving(false);
    }
  }
  return <Drawer open title="Import Source" size={500} onClose={saving ? undefined : close} closable={!saving} keyboard={!saving}
    footer={<Space><Button onClick={close} disabled={saving}>Cancel</Button>
      <Button type="primary" loading={saving} onClick={() => form.submit()}>Validate &amp; Save Source</Button></Space>}>
    <Form form={form} layout="vertical" initialValues={{ sourceType: "MANUAL" }} disabled={saving} onFinish={submit}
      onValuesChange={changes => {
        if ("baseUrl" in changes || "apiKey" in changes) {
          setValidationModels([]);
          form.setFieldValue("validationModel", undefined);
          setError(undefined);
        }
      }}>
      {error ? <SourceActionError error={error} close={close} /> : null}
      {saving && <p role="status">Validating the endpoint and model access…</p>}
      <Alert type="info" showIcon title="Validation runs one short AI response test and may consume upstream allowance. The Source is saved after the test succeeds." />
      <SourceNameField />
      <Form.Item name="sourceType" label="Origin" extra="Choose Manual for self-owned access. Manual inventory has allocation priority.">
        <Select options={sourceOrigins} />
      </Form.Item>
      {type === "EXTERNAL_PURCHASED" && <Form.Item name="supplierReference" label="Supplier reference" preserve={false}
        extra="Use a supplier name or purchase reference. Keep credentials in the API key field."><Input maxLength={160} /></Form.Item>}
      <QueryContent query={categories}>{rows => <Form.Item name="categoryId" label="Category" rules={[{ required: true }]}>
        <Select showSearch optionFilterProp="label" options={rows.map(option)} onChange={() => form.setFieldsValue({ productId: undefined, serviceTierId: undefined })} />
      </Form.Item>}</QueryContent>
      <Form.Item name="productId" label="Product" rules={[{ required: true }]}>
        <Select showSearch optionFilterProp="label" options={products.data?.map(option)} disabled={!category}
          loading={Boolean(category) && products.isFetching} onChange={() => form.setFieldValue("serviceTierId", undefined)} />
      </Form.Item>
      {products.isError && <ErrorState error={products.error} retry={() => void products.refetch()} />}
      <Form.Item name="serviceTierId" label="Service tier" rules={[{ required: true }]}>
        <Select showSearch optionFilterProp="label" options={tiers.data?.map(option)} disabled={!product} loading={Boolean(product) && tiers.isFetching} />
      </Form.Item>
      {tiers.isError && <ErrorState error={tiers.error} retry={() => void tiers.refetch()} />}
      <Form.Item name="baseUrl" label="Base URL" rules={[{ required: true, whitespace: true }]}
        extra="Enter the upstream API prefix, including /v1 when the provider uses it.">
        <Input maxLength={2048} inputMode="url" autoComplete="off" placeholder="https://provider.example/v1" />
      </Form.Item>
      <Form.Item name="apiKey" label="Upstream API key" rules={[{ required: true }]}>
        <Input type="password" autoComplete="new-password" maxLength={8192} />
      </Form.Item>
      <SourceValidationModel models={validationModels} />
      <Form.Item name="expiry" label="Declared validity (local time)" extra="Leave blank if unknown. Commercial eligibility requires verified validity."
        rules={[{ validator: (_, value) => !value || Number.isFinite(Date.parse(value)) ? Promise.resolve() : Promise.reject(new Error("Enter a valid date and time.")) }]}>
        <Input type="datetime-local" />
      </Form.Item>
      <p>Commercial eligibility requires an approved allowance and profile.</p>
    </Form>
  </Drawer>;
}

function discoveryLabel(observation: Discovery) {
  if (observation.status === "SUCCESS") return observation.modelCount ? `${observation.modelCount} reported` : "No models reported";
  return label(observation.status);
}

export function SourceDetail() {
  const { sourceId } = useParams();
  const pathname = `/admin/sources/${sourceId}`;
  const query = useSourceRead<SourceRow>(pathname);
  return <QueryContent query={query}>{source => <SourceRecord key={source.id} source={source} path={pathname} />}</QueryContent>;
}

function SourceRecord({ source, path }: { source: SourceRow; path: string }) {
  const refresh = useSourceRefresh();
  const { modal } = App.useApp();
  const disable = useMutation({ mutationFn: () => api.request(`${path}/disable`, { method: "POST", body: {} }), onSuccess: refresh });
  const { inventory } = source;
  const [params, setParams] = useSearchParams();
  const requestedTab = params.get("tab");
  return <>
    <PageTitle title={source.name} description="Review the Source connection, discovery and allowance."
      action={<Link to="/sources">Back to Source Inventory</Link>} />
    <Tabs activeKey={requestedTab && ["models", "eligibility", "allocation"].includes(requestedTab) ? requestedTab : "overview"}
      onChange={tab => setParams(tab === "overview" ? {} : { tab }, { replace: true })} items={[
      { key: "overview", label: "Overview", children: <section className="surface source-panel">
        <Descriptions column={1} items={[
          { key: "status", label: "Source status", children: <StatusTag status={source.status} /> },
          { key: "origin", label: "Origin", children: origin[source.source_type] },
          { key: "product", label: "Product", children: inventory.productName ?? "Unspecified" },
          { key: "tier", label: "Declared service tier", children: inventory.tierName ?? "Unspecified" },
          { key: "supplier", label: "Supplier reference", children: inventory.supplierReference ?? "Unspecified" },
          { key: "base", label: "Base URL", children: <code>{source.base_url}</code> },
          { key: "expires", label: "Declared validity", children: source.expires_at ? utc(source.expires_at) : "Unspecified" },
          { key: "id", label: "Source ID", children: <code>{source.id}</code> },
        ]} />
        <LifecycleActions source={source} path={path} />
        {disable.isError && <ErrorState error={disable.error} />}
        {source.status !== "DISABLED" && <Button danger loading={disable.isPending} onClick={() => modal.confirm({
          title: "Disable this Source?", content: source.allocation_state==="CURRENTLY_ASSIGNED" || inventory.claim?.state==="ALLOCATED"
            ? "This Source has an active assignment or allocated allowance. Disabling can interrupt customer access. Existing subscriptions and payment obligations remain recorded."
            : "New requests and allocations through this Source will be blocked. Existing subscriptions and payment obligations remain recorded.",
          okText: "Disable Source", okButtonProps: { danger: true }, onOk: () => disable.mutateAsync().then(() => undefined, () => undefined),
        })}>Disable Source</Button>}
      </section> },
      { key: "models", label: "Models", children: <Models source={source} path={path} /> },
      { key: "eligibility", label: "Eligibility & history", children: <Eligibility source={source} path={path} /> },
      { key: "allocation", label: "Allocation", children: <section className="surface source-panel">
        <Descriptions column={1} items={[
          { key: "allowance", label: "Canonical allowance", children: inventory.allowanceId ? <code>{inventory.allowanceId}</code> : "Identity unresolved" },
          { key: "claim", label: "Allowance claim", children: inventory.claim ? label(inventory.claim.state) : "No recorded claim" },
          { key: "assignment", label: "Source assignment", children: label(source.allocation_state) },
          ...(source.customer_name ? [{ key: "customer", label: "Assigned customer", children: source.customer_name }] : []),
          ...(inventory.claim?.entitlementId ? [{ key: "subscription", label: "Subscription ID", children: <code>{inventory.claim.entitlementId}</code> }] : []),
          ...(inventory.claim?.expiresAt ? [{ key: "expiry", label: "Subscription expiry", children: utc(inventory.claim.expiresAt) }] : []),
          ...(inventory.claim?.revokedAt ? [{ key: "revoked", label: "Subscription revoked", children: utc(inventory.claim.revokedAt) }] : []),
          ...(inventory.claim && inventory.claim.sourceId !== source.id ? [{ key: "claimed-source", label: "Claimed Source", children: <Link to={`/sources/${inventory.claim.sourceId}`}>View Source sharing this allowance</Link> }] : []),
        ]} />
      </section> },
    ]} />
  </>;
}

function Models({ source, path }: { source: SourceRow; path: string }) {
  const refresh = useSourceRefresh();
  const fetchModels = useMutation({ mutationFn: () => api.request<Discovery & { diagnosticCode?: string }>(`${path}/discovery`, { method: "POST", body: {} }),
    onSettled: refresh });
  const observation = source.inventory.discovery;
  const diagnostic = fetchModels.data?.observedAt === observation.observedAt
    ? sourceValidationMessage(fetchModels.data?.diagnosticCode) : undefined;
  const previous = observation.status !== "SUCCESS" && observation.successAt;
  return <section className="surface source-panel">
    <Space orientation="vertical" size="middle" style={{ width: "100%" }}>
      <Button type="primary" loading={fetchModels.isPending} disabled={source.status !== "ACTIVE" || source.inventory.internalOnly}
        onClick={() => fetchModels.mutate()}>Fetch Models</Button>
      {source.inventory.internalOnly && <Alert type="info" showIcon title="Internal Sources use their dedicated discovery authorization." />}
      <p>These identifiers come from the upstream model list. Capability, Responses protocol support and commercial authorization require separate review.</p>
      {source.importValidation && <p>Responses test passed for <code>{source.importValidation.testedModel}</code> on {utc(source.importValidation.validatedAt)}.</p>}
      {fetchModels.isError && <ErrorState error={fetchModels.error} />}
      <Alert type={["SUCCESS", "NEVER_DISCOVERED"].includes(observation.status) ? "info" : "warning"} showIcon
        title={diagnostic ?? discoveryLabel(observation)} description={observation.observedAt ? utc(observation.observedAt) : undefined} />
      {observation.models !== null && <>
        {previous && <div><h2>Previous successful observation</h2><p>{utc(previous)}</p></div>}
        <Table rowKey="id" size="small" dataSource={observation.models.map(id => ({ id }))}
          pagination={{ pageSize: 20, showSizeChanger: false, hideOnSinglePage: true }}
          columns={[{ title: "Model identifier", dataIndex: "id", render: id => <code>{id}</code> }]}
          locale={{ emptyText: "The upstream returned a successful empty list." }} />
      </>}
    </Space>
  </section>;
}
