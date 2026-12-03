import { identifierItem } from "../../components/IdentifierValue";
import { Button, Drawer, Form, Input, Select, Space } from "antd";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import type { ServiceTier, Status, TierRequirements } from "../../api/contracts";
import { PageTitle, StatusTag } from "../../components/shared";
import { useCatalogPage, useCatalogRecord } from "./queries";
import {
  activeStatuses, AvailabilityNote, CatalogEditor, CatalogTable, CodeField, DescriptionField,
  NamedDetails, NameField, ProductScope, QueryContent, RequirementsDetails, StatusField, utc,
} from "./shared";

interface TierFields extends TierRequirements {
  code?: string;
  name: string;
  description?: string | null;
  status?: Status;
}

export function ServiceTiers() {
  const [params, setParams] = useSearchParams();
  const productId = params.get("productId") ?? undefined;
  const tierId = params.get("tierId") ?? undefined;
  return <>
    <PageTitle title="Service Tiers" description="Manage requirements and status for a product’s service tiers." />
    <ProductScope value={productId} change={value => setParams(value ? { productId: value } : {})} />
    {productId ? <TierList key={productId} productId={productId} tierId={tierId}
      onDetail={value => setParams(value ? { productId, tierId: value } : { productId })} /> : <p>Select a product to view its service tiers.</p>}
  </>;
}

export function TierList({ productId, tierId, onDetail }: {
  productId: string;
  tierId?: string;
  onDetail?: (id?: string) => void;
}) {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<string>();
  const [detail, setDetail] = useState<string>();
  const [editing, setEditing] = useState<ServiceTier | "new">();
  const choose = onDetail ?? setDetail;
  const selected = onDetail ? tierId : detail;
  const query = useCatalogPage<ServiceTier>("service-tiers", page, { parent: productId, filters: { status } });
  const tier = useCatalogRecord<ServiceTier>("service-tiers", selected, productId);
  return <>
    <CatalogTable query={query} page={page} setPage={setPage} empty="No service tiers match these filters."
      toolbar={<>
        <Button type="primary" onClick={() => setEditing("new")}>Create service tier</Button>
        <Select aria-label="Filter service tiers by status" allowClear placeholder="All statuses"
          className="catalog-status" options={activeStatuses} value={status}
          onChange={value => { setStatus(value); setPage(1); }} />
      </>}
      columns={[
        { title: "Service tier", dataIndex: "name", render: (name, row) =>
          <Button type="link" onClick={() => choose(row.id)}>{name}</Button> },
        { title: "Code", dataIndex: "code", render: code => <code>{code}</code> },
        { title: "Status", dataIndex: "status", render: value => <StatusTag status={value} /> },
        { title: "Actions", render: (_, row) => <Button size="small" onClick={() => setEditing(row)}>Edit</Button> },
      ]} />
    {selected && <Drawer open title="Service tier details" onClose={() => choose()} size="min(620px, 100vw)">
      <QueryContent query={tier}>{row => <>
        <NamedDetails record={row} primaryIdLabel="Service Tier ID" extra={[
          { key: "product", label: "Product", children: <Link to={`/catalog/products/${productId}?tab=tiers`}>View product</Link> },
          identifierItem("Product ID", row.product_id),
          { key: "updated", label: "Updated", children: utc(row.updated_at) },
        ]} />
        <h2>Requirements</h2>
        <RequirementsDetails requirements={row.requirements} />
        <Space wrap>
          <Button onClick={() => { choose(); setEditing(row); }}>Edit service tier</Button>
          <Link to={`/catalog/plans?productId=${productId}&serviceTierId=${row.id}`}>View plans for this tier</Link>
        </Space>
      </>}</QueryContent>
    </Drawer>}
    {editing && <TierEditor productId={productId} tier={editing === "new" ? undefined : editing} close={() => setEditing(undefined)} />}
  </>;
}

function TierEditor({ productId, tier, close }: { productId: string; tier?: ServiceTier; close: () => void }) {
  return <CatalogEditor<TierFields> title={tier ? "Edit service tier" : "Create service tier"}
    initial={{ name: tier?.name ?? "", description: tier?.description, status: tier?.status, ...tier?.requirements }}
    submitLabel={tier ? undefined : "Create service tier"} close={close}
    request={values => ({
      resource: "service-tiers", parent: productId, id: tier?.id,
      values: {
        ...(!tier ? { code: values.code } : { status: values.status }),
        name: values.name.trim(), description: values.description?.trim() || null,
        requirements: {
          ...(values.requiredCapabilities?.length ? { requiredCapabilities: values.requiredCapabilities } : {}),
          usageAllowanceRef: values.usageAllowanceRef?.trim() || undefined,
          resetPolicyRef: values.resetPolicyRef?.trim() || undefined,
        },
      },
    })}>
    {tier && <AvailabilityNote />}
    <CodeField code={tier?.code} />
    <NameField />
    <DescriptionField />
    {tier && <StatusField />}
    <p className="metadata">Set minimum Source requirements when the tier needs them.</p>
    <Form.Item name="requiredCapabilities" label="Required capabilities" extra="Optional. Enter up to 32 capability identifiers. Press Enter to add each one."
      rules={[{ validator: async (_, value?: string[]) => {
        if (value && (value.length > 32 || value.some(item => !/^[a-z][a-z0-9_.-]{0,63}$/.test(item))))
          throw new Error("Use unique identifiers with up to 64 lowercase letters, digits, underscores, periods or hyphens. Start with a letter.");
      } }]}>
      <Select mode="tags" options={[]} tokenSeparators={[","]} />
    </Form.Item>
    <Form.Item name="usageAllowanceRef" label="Usage allowance reference" extra="Optional. Set this when the tier requires a specific upstream allowance arrangement."><Input maxLength={160} /></Form.Item>
    <Form.Item name="resetPolicyRef" label="Reset policy reference" extra="Optional. Set this when the tier requires a specific upstream reset policy."><Input maxLength={160} /></Form.Item>
  </CatalogEditor>;
}
