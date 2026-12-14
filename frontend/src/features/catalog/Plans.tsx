import { identifierItem } from "../../components/IdentifierValue";
import { Button, Select, Space } from "antd";
import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import type { Plan, Product, ServiceTier } from "../../api/contracts";
import { PageTitle, StatusTag } from "../../components/shared";
import { useCatalogOptions, useCatalogPage, useCatalogRecord } from "./queries";
import {
  AvailabilityNote, CatalogEditor, CatalogTable, EditorData, NamedDetails, NameField, option,
  planStatuses, ProductScope, QueryContent, StatusField,
} from "./shared";
import { durationLabel } from "./terms";
import { Inventory, PlanVersions } from "./Versions";
import { CreatePlan } from "./CreatePlan";

export function Plans() {
  const [params, setParams] = useSearchParams();
  const productId = params.get("productId") ?? undefined;
  const tier = params.get("serviceTierId") ?? undefined;
  return <>
    <PageTitle title="Gói dịch vụ & giá" description="Quản lý gói đăng ký, điều khoản đã phát hành và tồn kho." />
    <ProductScope value={productId} change={value => setParams(value ? { productId: value } : {})} />
    {productId ? <PlanList key={productId} productId={productId} serviceTierId={tier}
      setServiceTierId={value => setParams(value ? { productId, serviceTierId: value } : { productId })} />
      : <p>Chọn sản phẩm để xem các gói đăng ký.</p>}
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
    <CatalogTable query={plans} page={page} setPage={setPage} empty="Không có gói đăng ký phù hợp với bộ lọc." width={820}
      toolbar={<>
        <Button type="primary" onClick={() => setCreating(true)}>Tạo gói dịch vụ</Button>
        <QueryContent query={tiers}>{rows =>
          <Select aria-label="Lọc gói theo cấp dịch vụ" className="catalog-selector" showSearch optionFilterProp="label"
            value={tier} allowClear placeholder="Tất cả cấp dịch vụ" options={rows.map(option)}
            onChange={value => { setPage(1); changeTier(value); }} />
        }</QueryContent>
        <Select aria-label="Lọc gói theo trạng thái" className="catalog-status" value={status}
          allowClear placeholder="Tất cả trạng thái" options={planStatuses}
          onChange={value => { setStatus(value); setPage(1); }} />
      </>}
      columns={[
        { title: "Gói dịch vụ", dataIndex: "name", render: (name, row) => <Link to={`/catalog/plans/${row.id}`}>{name}</Link> },
        { title: "Cấp dịch vụ", render: (_, row) => row.service_tier_id
          ? <Link to={`/catalog/tiers?productId=${productId}&tierId=${row.service_tier_id}`}>{tiers.data?.find(t => t.id === row.service_tier_id)?.name ?? "Xem cấp dịch vụ"}</Link>
          : "—" },
        { title: "Thời hạn", render: (_, row) => durationLabel(row.duration_seconds) },
        { title: "Phiên bản đã phát hành", render: (_, row) => row.published_version_id
          ? <Link to={`/catalog/plans/${row.id}?versionId=${row.published_version_id}`}>v{row.published_version} · {row.published_currency}</Link>
          : "—" },
        { title: "Trạng thái", dataIndex: "status", render: value => <StatusTag status={value} /> },
      ]} />
    {creating && <EditorData query={tiers} title="Tạo gói dịch vụ" close={() => setCreating(false)}>{rows =>
      <CreatePlan productId={productId} tiers={rows.filter(row => row.status === "ACTIVE")} tier={tier} close={() => setCreating(false)} />
    }</EditorData>}
  </>;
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
    <PageTitle title={plan.name} description={legacy ? "Gói Credit cũ" : "Chi tiết gói đăng ký"}
      action={<Space wrap>
        <Link to={`/catalog/plans?productId=${plan.product_id}`}>Gói dịch vụ của sản phẩm</Link>
        {!legacy && <Button onClick={() => setEditing(true)}>Sửa gói dịch vụ</Button>}
      </Space>} />
    <NamedDetails record={plan} primaryIdLabel="ID gói dịch vụ" extra={[
      { key: "product", label: "Sản phẩm", children: <Link to={`/catalog/products/${plan.product_id}?tab=plans`}>{product.data?.name ?? "Xem sản phẩm"}</Link> },
      identifierItem("ID sản phẩm", plan.product_id),
      { key: "tier", label: "Cấp dịch vụ", children: plan.service_tier_id
        ? <Link to={`/catalog/tiers?productId=${plan.product_id}&tierId=${plan.service_tier_id}`}>{tier.data?.name ?? "Xem cấp dịch vụ"}</Link> : "—" },
        identifierItem("ID cấp dịch vụ", plan.service_tier_id),
      { key: "duration", label: "Thời hạn", children: durationLabel(plan.duration_seconds) },
      { key: "published", label: "Phiên bản đã phát hành", children: plan.published_version_id
        ? <Link to={`/catalog/plans/${plan.id}?versionId=${plan.published_version_id}`}>Xem phiên bản đã phát hành</Link> : "Không có" },
      identifierItem("ID phiên bản đã phát hành", plan.published_version_id, "Chưa có phiên bản đang phát hành"),
      { key: "current", label: "Phiên bản hiện đủ điều kiện mở bán", children: plan.current_version_id
        ? <Link to={`/catalog/plans/${plan.id}?versionId=${plan.current_version_id}`}>Xem phiên bản</Link> : "Không có" },
    ]} />
    <Inventory plan={plan} />
    <PlanVersions plan={plan} />
    {editing && <CatalogEditor<Pick<Plan, "name" | "status">> title="Sửa gói dịch vụ" close={() => setEditing(false)}
      initial={{ name: plan.name, status: plan.status }}
      request={values => ({ resource: "plans", id: plan.id, values: { name: values.name.trim(), status: values.status } })}>
      <AvailabilityNote />
      <NameField />
      <StatusField plan />
    </CatalogEditor>}
  </>;
}
