import { useCommerceRefresh } from "../commerce/data";
import { parseOperatorTime } from "../../time";
import { identifierItem } from "../../components/IdentifierValue";
import { useRef, useState } from "react";
import { Alert, App, Button, Descriptions, Drawer, Form, Input, Select, Space, Table, Tabs } from "antd";
import { useMutation } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { api, ApiError, sourceValidationMessage } from "../../api/client";
import type { Category, Page, Product, ServiceTier } from "../../api/contracts";
import { ErrorState, PageTitle, StatusTag } from "../../components/shared";
import { useCatalogOptions } from "../catalog/queries";
import { CatalogTable, option, QueryContent, useDebouncedSearch, operatorTime } from "../catalog/shared";
import { Allocations } from "./Allocations";
import { Eligibility } from "./Eligibility";
import { LifecycleActions, SourceActionError, SourceNameField, SourceValidationModel, sourceOrigins } from "./Lifecycle";
import { DetailSection, human, rate, time } from "../operations/shared";

import { label, useSourceProfiles, useSourceRead, useSourceRefresh, type Discovery, type SourceRow } from "./data";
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
  const [params] = useSearchParams();
  return <SourceList key={String(suppliers) + params.toString()} suppliers={suppliers} scope={params} />;
}

function SourceList({ suppliers, scope }: { suppliers: boolean; scope: URLSearchParams }) {
  const [page, setPage] = useState(1);
  const [name, setName] = useState("");
  const [supplier, setSupplier] = useState("");
  const [sourceType, setSourceType] = useState<string>();
  const [status, setStatus] = useState<string | undefined>(() => statusOptions.find(option => option.value === scope.get("status"))?.value);
  const [productId, setProductId] = useState<string>();
  const [open, setOpen] = useState(false);
  const term = useDebouncedSearch(name);
  const reference = useDebouncedSearch(supplier);
  const params = new URLSearchParams({ limit: String(listSize), offset: String((page - 1) * listSize), includeTotal: "true" });
  if (scope.get("eligible") === "true") params.set("eligible", "true");
  if (scope.get("needsReview") === "true") params.set("needsReview", "true");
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
    <CatalogTable query={query} page={page} setPage={setPage} width={suppliers ? 750 : 1090}
      empty={suppliers ? "No externally purchased Sources match these filters." : "No Sources match these filters."}
      filtering={term !== name.trim() || reference !== supplier.trim()}
      toolbar={<>
        {(scope.has("eligible") || scope.has("needsReview")) && <Link to="/sources">Clear {scope.has("eligible") ? "eligible inventory" : "owner review"} filter</Link>}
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
        { title: "Allowance", render: (_, row) => <Link to={`/sources/${row.id}?tab=${row.inventory.claim ? "allocation" : "eligibility"}`}
          aria-label={`Review allowance for ${row.name}`}>{allowanceStatus(row)}</Link> },
        ...(!suppliers ? [
          { title: "Valid until", render: (_: unknown, row: SourceRow) => row.expires_at ? operatorTime(row.expires_at) : "Unspecified" },
          { title: "Discovery", render: (_: unknown, row: SourceRow) => discoveryLabel(row.inventory.discovery) },
          { title: "Execution health", render: (_: unknown, row: SourceRow) => healthText(row) },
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
        ...body, ...(expiry && { expiresAt: parseOperatorTime(expiry).toISOString() }),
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
      <Form.Item name="expiry" label="Declared validity" extra="Leave blank if unknown. Commercial eligibility requires verified validity."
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
  const refreshAccess = useCommerceRefresh();
  const disable = useMutation({ mutationFn: () => api.request(`${path}/disable`, { method: "POST", body: {} }), onSuccess: refreshAccess });
  const { inventory } = source;
  const [params, setParams] = useSearchParams();
  const requestedTab = params.get("tab");
  const activeTab = requestedTab && ["models", "eligibility", "allocation", "health"].includes(requestedTab) ? requestedTab : "overview";
  const profiles = useSourceProfiles<{ identity: { credentialRevisionId: string | null } }>(path, 1, activeTab === "overview");
  return <>
    <PageTitle title={source.name} description="Review the Source connection, discovery and allowance."
      action={<Link to="/sources">Back to Source Inventory</Link>} />
    <Tabs activeKey={activeTab}
      onChange={tab => setParams(tab === "overview" ? {} : { tab }, { replace: true })} items={[
      { key: "overview", label: "Overview", children: <section className="surface source-panel">
        <Descriptions column={1} items={[
          identifierItem("Source ID", source.id),
          identifierItem("Current Credential Revision ID", profiles.isError ? undefined : profiles.data?.identity.credentialRevisionId,
            profiles.isError ? "Unavailable" : profiles.isPending ? "Loading…" : "Not recorded"),
          { key: "status", label: "Source status", children: <StatusTag status={source.status} /> },
          { key: "origin", label: "Origin", children: origin[source.source_type] },
          { key: "product", label: "Product", children: inventory.productName ?? "Unspecified" },
          { key: "tier", label: "Declared service tier", children: inventory.tierName ?? "Unspecified" },
          { key: "supplier", label: "Supplier reference", children: inventory.supplierReference ?? "Unspecified" },
          { key: "base", label: "Base URL", children: <code>{source.base_url}</code> },
          { key: "expires", label: "Declared validity", children: source.expires_at ? operatorTime(source.expires_at) : "Unspecified" },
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
      { key: "health", label: "Health", children: <SourceHealth source={source} /> },
      { key: "eligibility", label: "Eligibility & history", children: <Eligibility source={source} path={path} /> },
      { key: "allocation", label: "Allocation", children: <Allocations source={source} active={activeTab === "allocation"} /> },
    ]} />
  </>;
}

function healthText(source: SourceRow) {
  return source.executionHealth ? human(source.executionHealth.state) : "Unavailable";
}

function SourceHealth({ source }: { source: SourceRow }) {
  const health = source.executionHealth;
  const field = (label: string, children: React.ReactNode) => ({ key: label, label, children: children ?? "Unavailable" });
  return <>
    <p className="metadata">Reports recorded activity for the current credential revision. Recent means the last 24 hours.</p>
    <DetailSection title="Passive execution evidence" items={[
      field("Execution health", healthText(source)),
      field("Latest outcome", health?.latestAt ? `${human(health.latestStatus)} · ${human(health.latestSignal)} · ${time(health.latestAt)}` : "No observation recorded"),
      field("Last successful execution", time(health?.lastSuccess)), field("Last failed execution", time(health?.lastFailure)),
      field("Recent observed requests", health?.recentRequests), field("Recent failures", health?.recentFailures),
      field("Recent success rate", health ? `${rate(health.recentSuccesses, health.recentRequests)} · ${health.recentSuccesses} of ${health.recentRequests} observations` : null),
      field("Upstream authentication / permission", health ? `${health.authentication} / ${health.authorization}` : null),
      field("Rate limited", health?.rateLimit), field("Explicit quota exhaustion", health?.quotaExhaustion),
      field("Unconfirmed connection or transport problems", health?.connectionProblems), field("Timeouts", health?.timeouts),
      field("Upstream service failures", health?.serviceFailures),
      field("History", <Link to={`/usage?tab=history&sourceId=${source.id}`}>View Source executions</Link>),
    ]} />
    <DetailSection title="Discovery and validation evidence" items={[
      field("Discovery", discoveryLabel(source.inventory.discovery)),
      field("Latest discovery observation", time(source.inventory.discovery.observedAt)),
      field("Last successful discovery", time(source.inventory.discovery.successAt)),
      field("Import validation", source.importValidation
        ? <>Responses test passed for <code>{source.importValidation.testedModel}</code> on {operatorTime(source.importValidation.validatedAt)}</>
        : "No current revision test recorded"),
      field("Models", <Link to={`/sources/${source.id}?tab=models`}>View model discovery</Link>),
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
      {source.importValidation && <p>Responses test passed for <code>{source.importValidation.testedModel}</code> on {operatorTime(source.importValidation.validatedAt)}.</p>}
      {fetchModels.isError && <ErrorState error={fetchModels.error} />}
      <Alert type={["SUCCESS", "NEVER_DISCOVERED"].includes(observation.status) ? "info" : "warning"} showIcon
        title={diagnostic ?? discoveryLabel(observation)} description={observation.observedAt ? operatorTime(observation.observedAt) : undefined} />
      {observation.models !== null && <>
        {previous && <div><h2>Previous successful observation</h2><p>{operatorTime(previous)}</p></div>}
        <Table rowKey="id" size="small" dataSource={observation.models.map(id => ({ id }))}
          pagination={{ pageSize: 20, showSizeChanger: false, hideOnSinglePage: true }}
          columns={[{ title: "Model identifier", dataIndex: "id", render: id => <code>{id}</code> }]}
          locale={{ emptyText: "The upstream returned a successful empty list." }} />
      </>}
    </Space>
  </section>;
}
