import { Alert, Button, Form, Input, Select, Space } from "antd";
import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import type { Plan, Product, ServiceTier } from "../../api/contracts";
import { PageTitle, StatusTag } from "../../components/shared";
import { useCatalogOptions, useCatalogPage, useCatalogRecord } from "./queries";
import {
  AvailabilityNote, CatalogEditor, CatalogTable, CodeField, EditorData, NamedDetails, NameField, option,
  planStatuses, ProductScope, QueryContent, StatusField,
} from "./shared";
import { durationLabel, durationSeconds, maxDuration, units, type DurationUnit } from "./terms";
import { Inventory, PlanVersions } from "./Versions";

export function Plans() {
  const [params, setParams] = useSearchParams();
  const productId = params.get("productId") ?? undefined;
  const tier = params.get("serviceTierId") ?? undefined;
  return <>
    <PageTitle title="Plans & Pricing" description="Manage subscription plans, published terms and inventory." />
    <ProductScope value={productId} change={value => setParams(value ? { productId: value } : {})} />
    {productId ? <PlanList key={productId} productId={productId} serviceTierId={tier}
      setServiceTierId={value => setParams(value ? { productId, serviceTierId: value } : { productId })} />
      : <p>Select a product to view its subscription plans.</p>}
  </>;
}

export function PlanList({ productId, serviceTierId, setServiceTierId }: {
  productId: string;
  serviceTierId?: string;
  setServiceTierId?: (value?: string) => void;
}) {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<string>();
  const [localTier, setLocalTier] = useState<string>();
  const [creating, setCreating] = useState(false);
  const tier = setServiceTierId ? serviceTierId : localTier;
  const changeTier = setServiceTierId ?? setLocalTier;
  const tiers = useCatalogOptions<ServiceTier>("service-tiers", { parent: productId });
  const plans = useCatalogPage<Plan>("plans", page, { parent: productId, filters: { serviceTierId: tier, status, commercialKind: "SUBSCRIPTION" } });
  return <>
    <CatalogTable query={plans} page={page} setPage={setPage} empty="No subscription plans match these filters." width={820}
      toolbar={<>
        <Button type="primary" onClick={() => setCreating(true)}>Create plan</Button>
        <QueryContent query={tiers}>{rows =>
          <Select aria-label="Filter plans by service tier" className="catalog-selector" showSearch optionFilterProp="label"
            value={tier} allowClear placeholder="All service tiers" options={rows.map(option)}
            onChange={value => { setPage(1); changeTier(value); }} />
        }</QueryContent>
        <Select aria-label="Filter plans by status" className="catalog-status" value={status}
          allowClear placeholder="All statuses" options={planStatuses}
          onChange={value => { setStatus(value); setPage(1); }} />
      </>}
      columns={[
        { title: "Plan", dataIndex: "name", render: (name, row) => <Link to={`/catalog/plans/${row.id}`}>{name}</Link> },
        { title: "Code", dataIndex: "code", render: code => <code>{code}</code> },
        { title: "Service tier", render: (_, row) => row.service_tier_id
          ? <Link to={`/catalog/tiers?productId=${productId}&tierId=${row.service_tier_id}`}>{tiers.data?.find(t => t.id === row.service_tier_id)?.name ?? "View service tier"}</Link>
          : "—" },
        { title: "Duration", render: (_, row) => durationLabel(row.duration_seconds) },
        { title: "Published version", render: (_, row) => row.published_version_id
          ? <Link to={`/catalog/plans/${row.id}?versionId=${row.published_version_id}`}>v{row.published_version} · {row.published_currency}</Link>
          : "—" },
        { title: "Status", dataIndex: "status", render: value => <StatusTag status={value} /> },
      ]} />
    {creating && <EditorData query={tiers} title="Create plan" close={() => setCreating(false)}>{rows =>
      <CreatePlan productId={productId} tiers={rows.filter(row => row.status === "ACTIVE")} tier={tier} close={() => setCreating(false)} />
    }</EditorData>}
  </>;
}

interface CreateFields {
  serviceTierId?: string;
  unit: DurationUnit;
  duration: string;
}

function CreatePlan({ productId, tiers, tier, close }: { productId: string; tiers: ServiceTier[]; tier?: string; close: () => void }) {
  const [code] = useState(() => "PLAN_" + crypto.randomUUID().replaceAll("-", "").toUpperCase());
  return <CatalogEditor<CreateFields> title="Create plan" submitLabel="Create plan" ready={tiers.length > 0}
    initial={{ serviceTierId: tiers.some(row => row.id === tier) ? tier : undefined, unit: "days", duration: "" }}
    close={close} request={values => {
      const seconds = durationSeconds(values.duration, values.unit);
      const serviceTier = tiers.find(row => row.id === values.serviceTierId);
      if (!seconds || !serviceTier) throw new Error("Plan terms are unavailable.");
      const label = durationLabel(seconds);
      const name = serviceTier.name.slice(0, 200 - label.length - 3).trimEnd() + " - " + label;
      return {
        resource: "plans", parent: productId,
        values: { code, name, serviceTierId: serviceTier.id, durationSeconds: seconds },
      };
    }}>
    {!tiers.length && <Alert type="info" showIcon title="An active service tier is required." />}
    <Form.Item name="serviceTierId" label="Service tier" rules={[{ required: true }]}>
      <Select showSearch optionFilterProp="label" options={tiers.map(option)} />
    </Form.Item>
    <Form.Item name="unit" label="Duration unit" rules={[{ required: true }]}>
      <Select options={Object.keys(units).map(value => ({ value, label: value[0].toUpperCase() + value.slice(1) }))} />
    </Form.Item>
    <Form.Item name="duration" label="Duration" dependencies={["unit"]}
      extra="Use whole units. Choose seconds for an exact mixed duration."
      rules={[{ required: true }, ({ getFieldValue }) => ({
        validator: async (_, value: string) => {
          if (!value) return;
          if (durationSeconds(value, getFieldValue("unit")) === null)
            throw new Error(`Enter a whole number between 1 and ${maxDuration / units[getFieldValue("unit") as DurationUnit]} in the selected unit.`);
        },
      })]}>
      <Input inputMode="numeric" maxLength={9} />
    </Form.Item>
  </CatalogEditor>;
}

export function PlanDetail() {
  const { planId } = useParams();
  const query = useCatalogRecord<Plan>("plans", planId);
  return <QueryContent query={query}>{plan => <PlanWorkspace key={plan.id} plan={plan} />}</QueryContent>;
}

function PlanWorkspace({ plan }: { plan: Plan }) {
  const [editing, setEditing] = useState(false);
  const product = useCatalogRecord<Product>("products", plan.product_id);
  const tier = useCatalogRecord<ServiceTier>("service-tiers", plan.service_tier_id ?? undefined, plan.product_id);
  const legacy = plan.commercial_kind !== "SUBSCRIPTION";
  return <>
    <PageTitle title={plan.name} description={legacy ? "Historical Credit plan" : "Subscription plan details"}
      action={<Space wrap>
        <Link to={`/catalog/plans?productId=${plan.product_id}`}>Plans for this product</Link>
        {!legacy && <Button onClick={() => setEditing(true)}>Edit plan</Button>}
      </Space>} />
    <NamedDetails record={plan} extra={[
      { key: "product", label: "Product", children: <Link to={`/catalog/products/${plan.product_id}?tab=plans`}>{product.data?.name ?? "View product"}</Link> },
      { key: "tier", label: "Service tier", children: plan.service_tier_id
        ? <Link to={`/catalog/tiers?productId=${plan.product_id}&tierId=${plan.service_tier_id}`}>{tier.data?.name ?? "View service tier"}</Link> : "—" },
      { key: "duration", label: "Duration", children: durationLabel(plan.duration_seconds) },
      { key: "current", label: "Current catalog-eligible version", children: plan.current_version_id
        ? <Link to={`/catalog/plans/${plan.id}?versionId=${plan.current_version_id}`}>View version</Link> : "None" },
    ]} />
    <Inventory plan={plan} />
    <PlanVersions plan={plan} />
    {editing && <CatalogEditor<Pick<Plan, "name" | "status">> title="Edit plan" close={() => setEditing(false)}
      initial={{ name: plan.name, status: plan.status }}
      request={values => ({ resource: "plans", id: plan.id, values: { name: values.name.trim(), status: values.status } })}>
      <AvailabilityNote />
      <CodeField code={plan.code} />
      <NameField />
      <StatusField plan />
    </CatalogEditor>}
  </>;
}
