import { Alert, Button, Drawer, Input, Radio, Select, Space } from "antd";
import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { ApiError, api } from "../../api/client";
import type { Category, Plan, PlanVersion, Product, ServiceTier } from "../../api/contracts";
import { CopyableValue, identifierItem } from "../../components/IdentifierValue";
import { ErrorState } from "../../components/shared";
import { useCatalogPage, useCatalogRecord } from "../catalog/queries";
import { useDebouncedSearch } from "../catalog/shared";
import { durationLabel } from "../catalog/terms";
import { DetailSection, time } from "../operations/shared";
import { customerPath, subscriptionLink, useCommerceRead, type Customer, type Fulfillment } from "./data";

type Selection = { value: string; label: string };
type Strategy = "automatic" | "manual";
interface EligibleSource {
  id: string;
  name: string;
  origin: "MANUAL" | "EXTERNAL_PURCHASED";
  verifiedValidUntil: string;
}
const originLabel = (origin: EligibleSource["origin"]) => origin === "MANUAL" ? "Manually owned" : "Externally purchased";
const sourceLabel = (source: EligibleSource) => source.name + " · " + originLabel(source.origin);
const sourcePageSize = 20;
interface GrantRequest {
  planVersionId: string;
  sourceId?: string;
  reason: string;
  operationId: string;
}
interface Preflight {
  blockReason: "CUSTOMER_DISABLED" | "PACKAGE_UNAVAILABLE" | "NO_ELIGIBLE_SOURCE" | null;
  sources: EligibleSource[];
  selectedSource: EligibleSource | null;
  hasMore: boolean;
  automaticSourceName: string | null;
  gatewayMode: "off" | "internal" | "commercial";
}
interface Issued extends Fulfillment {
  created: boolean;
  apiKey?: string;
  sourceName: string;
  startsAt: string;
  expiresAt: string;
  gatewayBaseUrl: string | null;
}
const blockText = {
  CUSTOMER_DISABLED: "Enable this customer before granting a subscription.",
  PACKAGE_UNAVAILABLE: "Choose an active package with a currently published version.",
  NO_ELIGIBLE_SOURCE: "No Source meets the package’s commercial requirements. Check Source Inventory for approval, allowance, validity and assignment blockers.",
};

function PackageSelect<T extends { id: string; name: string }>({
  label, resource, parent, filters, disabled, value, change,
}: {
  label: string;
  resource: "categories" | "products" | "service-tiers" | "plans";
  parent?: string;
  filters?: Record<string, string>;
  disabled?: boolean;
  value?: Selection;
  change: (selection?: Selection, record?: T) => void;
}) {
  const fieldId = useId();
  const [search, setSearch] = useState("");
  const term = useDebouncedSearch(search);
  const query = useCatalogPage<T>(resource, 1, {
    parent, filters: { status: "ACTIVE", ...filters, search: term || undefined }, enabled: !disabled,
  });
  const rows = query.data?.data ?? [];
  const options = rows.map(row => ({ value: row.id, label: row.name }));
  if (value && !options.some(option => option.value === value.value)) options.unshift(value);
  return <div className="grant-field"><label htmlFor={fieldId}>{label}</label>
    <Select id={fieldId} aria-label={label} value={value?.value} disabled={disabled} allowClear showSearch filterOption={false}
      onSearch={setSearch} options={options} loading={query.isFetching || search.trim() !== term}
      placeholder={disabled ? "Choose the preceding field first" : "Search by name"}
      onChange={(id, option) => change(id && option && !Array.isArray(option) ? option : undefined, rows.find(row => row.id === id))}
      notFoundContent={query.isFetching ? "Searching…" : query.isError ? "Search unavailable" : "No matches"} />
    {query.isError && <ErrorState error={query.error} retry={() => void query.refetch()} />}
  </div>;
}

export function GrantSubscription({ customer, close, refresh }: { customer: Customer; close: () => void; refresh: () => void }) {
  const [category, setCategory] = useState<Selection>();
  const [product, setProduct] = useState<Selection>();
  const [tier, setTier] = useState<Selection>();
  const [plan, setPlan] = useState<Plan>();
  const [strategy, setStrategy] = useState<Strategy>("automatic");
  const [source, setSource] = useState<EligibleSource>();
  const [sourcePage, setSourcePage] = useState(0);
  const sourceFieldId = useId();
  const [sourceSearch, setSourceSearch] = useState("");
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState<unknown>();
  const [issued, setIssued] = useState<Issued>();
  const pending = useRef(false);
  const operation = useRef<GrantRequest>(null);
  const term = useDebouncedSearch(sourceSearch);
  const root = customerPath(customer.id) + "/complimentary-subscription-grants";
  const versionId = plan?.current_version_id ?? undefined;
  const version = useCatalogRecord<PlanVersion>("versions", versionId, plan?.id);
  const manual = strategy === "manual";
  const searchPending = sourceSearch.trim() !== term;
  const page = searchPending ? 0 : sourcePage;
  const query = new URLSearchParams({ planVersionId: versionId ?? "", strategy });
  if (manual) {
    query.set("limit", String(sourcePageSize));
    query.set("offset", String(page * sourcePageSize));
    if (term) query.set("search", term);
    if (source) query.set("selectedSourceId", source.id);
  }
  const preflight = useCommerceRead<Preflight>(root + "/preflight?" + query,
    Boolean(versionId) && !issued && !uncertain, manual && !busy ? 30_000 : false);
  const choices = preflight.data?.sources ?? [];
  const selected = preflight.data?.selectedSource;
  const checking = preflight.isFetching || searchPending;
  const ready = Boolean(customer.active && version.data && preflight.data && !preflight.data.blockReason
    && (!manual || (source && selected?.id === source.id)) && !checking && !preflight.isError && reason.trim());

  function clearSource() {
    setSource(undefined);
    setSourceSearch("");
    setSourcePage(0);
  }

  useEffect(() => {
    if (!manual || !source || busy || uncertain || issued || checking || !preflight.isSuccess || selected?.id === source.id) return;
    setSource(undefined);
    setConfirm(false);
    setError(new Error("The selected Source is no longer eligible. Choose another eligible Source."));
  }, [manual, source, busy, uncertain, issued, checking, preflight.isSuccess, selected]);

  async function submit() {
    if (pending.current || !versionId || (!ready && !uncertain)) return;
    pending.current = true;
    setBusy(true);
    setError(undefined);
    operation.current ??= {
      planVersionId: versionId,
      sourceId: manual ? source?.id : undefined,
      reason: reason.trim(),
      operationId: crypto.randomUUID(),
    };
    try {
      const result = await api.request<Issued>(root, { method: "POST", body: operation.current });
      if (!result.entitlementId || !result.allocationId || !result.expiresAt ||
        (result.created && !result.apiKey)) throw new Error("The grant response was incomplete.");
      setIssued(result);
      setUncertain(false);
      refresh();
    } catch (failure) {
      const conflict = failure instanceof ApiError && failure.code === "grant_selected_source_unavailable";
      const ambiguous = !conflict && (uncertain || !(failure instanceof ApiError) || failure.statusCode === 0 ||
        failure.statusCode === 401 || failure.statusCode >= 500);
      setUncertain(ambiguous);
      setError(failure);
      if (!ambiguous) {
        operation.current = null;
        if (conflict) {
          clearSource();
          setConfirm(false);
        }
        void preflight.refetch();
      }
    } finally {
      setBusy(false);
      pending.current = false;
    }
  }

  return <Drawer open size={520} title="Grant subscription" closable={!busy} keyboard={!busy}
    mask={{ closable: !busy }} onClose={() => { if (!pending.current) close(); }}>
    {error != null && <ErrorState error={error} />}
    {issued ? <>
      <Alert showIcon type="success" title="Complimentary subscription granted"
        description={issued.apiKey ? "Copy the Restricted API Key before closing this panel." :
          "The grant was already recorded. Open the subscription and follow its Restricted package key link to reissue it if delivery was interrupted."} />
      <DetailSection title="Customer setup" items={[
        { key: "customer", label: "Customer", children: customer.name },
        { key: "package", label: "Package", children: plan?.name + " · Version " + version.data?.version },
        { key: "dates", label: "Validity", children: time(issued.startsAt) + " to " + time(issued.expiresAt) },
        { ...identifierItem("Allocation ID", issued.allocationId), label: "Allocation ID" },
        { key: "source", label: "Source", children: issued.sourceName },
        { key: "base", label: "Gateway Base URL", children: issued.gatewayBaseUrl
          ? <CopyableValue label="Gateway Base URL" value={issued.gatewayBaseUrl} /> : "Unavailable · customer URL is not configured" },
        ...(issued.apiKey ? [{ key: "key", label: "Restricted API Key", children: <CopyableValue label="Restricted API Key" value={issued.apiKey} /> }] : []),
      ]} />
      <p>In the customer's Responses-compatible AI agent, set the Gateway Base URL and the Restricted API Key. Send the key to the customer through the approved private channel.</p>
      <Space wrap><Link to={subscriptionLink(customer.id, issued.entitlementId)}>Open subscription</Link><Button onClick={close}>Done</Button></Space>
    </> : confirm ? <>
      <Alert showIcon type="info" title="Confirm complimentary grant"
        description="This assigns a dedicated Source and starts the package validity. The grant records no payment." />
      {(preflight.data?.gatewayMode === "off" || preflight.data?.gatewayMode === "internal") &&
        <Alert showIcon type="warning" title="Commercial Gateway access is unavailable in the current mode"
          description="The subscription validity starts as soon as this grant is issued." />}
      <DetailSection title="Grant summary" items={[
        { key: "customer", label: "Customer", children: customer.name },
        { key: "package", label: "Package", children: [category?.label, product?.label, tier?.label, plan?.name].join(" / ") },
        { key: "version", label: "Purchased terms", children: version.data && "Version " + version.data.version + " · " + durationLabel(version.data.duration_seconds) },
        { key: "source", label: "Source strategy", children: source ? sourceLabel(source) : "Automatic · eligible inventory at issuance" },
        { key: "reason", label: "Grant reason", children: reason.trim() },
      ]} />
      {uncertain && <Alert showIcon type="warning" title="Grant result could not be confirmed"
        description={<>Retry this same operation to check whether the grant committed. {operation.current && <CopyableValue label="operation reference" value={operation.current.operationId} />}</>} />}
      {preflight.data?.blockReason && !uncertain && <Alert showIcon type="warning" title={blockText[preflight.data.blockReason]} />}
      <Space wrap className="catalog-actions">
        <Button disabled={busy || uncertain} onClick={() => { setConfirm(false); setError(undefined); }}>Back</Button>
        <Button type="primary" loading={busy} disabled={!ready && !uncertain} onClick={() => void submit()}>{uncertain ? "Retry same operation" : "Issue subscription"}</Button>
      </Space>
    </> : <div className="grant-form">
      <Alert showIcon type="info" title={"Complimentary grant for " + customer.name}
        description="Use for customer trials or gifts. Internal technical acceptance and paid fulfillment use their separate workflows." />
      <PackageSelect<Category> label="Category" resource="categories" value={category} change={value => {
        setCategory(value); setProduct(undefined); setTier(undefined); setPlan(undefined); clearSource();
      }} />
      <PackageSelect<Product> key={category?.value} label="Product" resource="products" value={product}
        disabled={!category} filters={category && { categoryId: category.value }} change={value => {
          setProduct(value); setTier(undefined); setPlan(undefined); clearSource();
        }} />
      <PackageSelect<ServiceTier> key={product?.value} label="Service tier" resource="service-tiers" value={tier}
        disabled={!product} parent={product?.value} change={value => {
          setTier(value); setPlan(undefined); clearSource();
        }} />
      <PackageSelect<Plan> key={tier?.value} label="Plan" resource="plans" parent={product?.value}
        value={plan && { value: plan.id, label: plan.name }} disabled={!tier}
        filters={tier && { serviceTierId: tier.value, commercialKind: "SUBSCRIPTION" }}
        change={(_, row) => { setPlan(row); clearSource(); }} />
      {plan && !versionId && <Alert showIcon type="warning" title="This plan has no available published version." />}
      {version.data && <p className="metadata">Version {version.data.version} · {durationLabel(version.data.duration_seconds)} · Catalog price {version.data.price_amount} {version.data.currency}</p>}
      {version.isError && <ErrorState error={version.error} retry={() => void version.refetch()} />}
      {preflight.isError && <ErrorState error={preflight.error} retry={() => void preflight.refetch()} />}
      {preflight.data?.blockReason && <Alert showIcon type="warning" title={blockText[preflight.data.blockReason]} />}
      <fieldset className="grant-source-strategy">
        <legend>Source allocation</legend>
        <Radio.Group aria-label="Source allocation" value={strategy} onChange={event => {
          setStrategy(event.target.value);
          clearSource();
          setError(undefined);
        }}>
          <Space orientation="vertical">
            <Radio value="automatic">Select an eligible Source automatically</Radio>
            <Radio value="manual">Select a Source manually</Radio>
          </Space>
        </Radio.Group>
      </fieldset>
      {manual && <div className="grant-field">
        <label htmlFor={sourceFieldId}>Eligible Source</label>
        <Select id={sourceFieldId} aria-label="Eligible Source" value={source?.id} allowClear showSearch filterOption={false}
          disabled={!versionId || Boolean(preflight.data?.blockReason)}
          options={checking ? [] : choices.map(row => ({ value: row.id, label: sourceLabel(row) }))}
          searchValue={sourceSearch} loading={checking} onSearch={text => {
            setSourceSearch(text.slice(0, 120));
            setSourcePage(0);
          }}
          placeholder="Search by Source name" labelRender={() => source ? sourceLabel(selected ?? source) : ""}
          onChange={id => {
            setSource(choices.find(row => row.id === id));
            setError(undefined);
          }}
          notFoundContent={checking ? "Checking eligibility..." : preflight.isError ? "Eligibility check unavailable" : "No eligible Sources match this search"} />
        {versionId && !checking && !preflight.isError && !preflight.data?.blockReason && choices.length === 0 &&
          <span role="status" className="metadata">No eligible Sources match this search.</span>}
        {(page > 0 || preflight.data?.hasMore) && <Space wrap>
          <Button disabled={checking || page === 0} onClick={() => setSourcePage(page - 1)}>Previous Sources</Button>
          <Button disabled={checking || !preflight.data?.hasMore} onClick={() => setSourcePage(page + 1)}>Next Sources</Button>
        </Space>}
        {selected && source?.id === selected.id && <DetailSection title="Selected Source" items={[
          { key: "name", label: "Source", children: selected.name },
          { key: "origin", label: "Origin", children: originLabel(selected.origin) },
          { key: "validity", label: "Verified validity ends", children: time(selected.verifiedValidUntil) },
        ]} />}
      </div>}
      <label className="grant-field">Grant reason
        <Input.TextArea aria-label="Grant reason" required rows={2} maxLength={300} value={reason}
          onChange={event => setReason(event.target.value)} placeholder="Example: Customer trial" />
      </label>
      <Space wrap><Button type="primary" disabled={!ready} onClick={() => setConfirm(true)}>Review grant</Button><Button onClick={close}>Cancel</Button></Space>
    </div>}
  </Drawer>;
}
