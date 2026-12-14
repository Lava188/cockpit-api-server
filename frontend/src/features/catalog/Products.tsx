import { identifierItem } from "../../components/IdentifierValue";
import { Button, Form, Input, Select, Space, Tabs } from "antd";
import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import type { Category, Product, Status } from "../../api/contracts";
import { PageTitle, StatusTag } from "../../components/shared";
import { useCatalogOptions, useCatalogPage, useCatalogRecord } from "./queries";
import {
  activeStatuses, AvailabilityNote, CatalogEditor, CatalogTable, DescriptionField,
  EditorData, NameField, NamedDetails, option, QueryContent, StatusField, useDebouncedSearch, operatorTime,
} from "./shared";
import { TierList } from "./Tiers";
import { PlanList } from "./Plans";

interface ProductFields {
  name: string;
  description?: string | null;
  categoryId?: string;
  status: Status;
}

function ProductEditor({ product, categoryId, close }: { product?: Product; categoryId?: string; close: () => void }) {
  const categories = useCatalogOptions<Category>("categories");
  const initial: ProductFields = product
    ? { name: product.name, description: product.description, status: product.status, categoryId: product.category_id ?? undefined }
    : { name: "", status: "ACTIVE", categoryId: categories.data?.some(c => c.id === categoryId && c.status === "ACTIVE") ? categoryId : undefined };
  const title = product ? "Sửa sản phẩm" : "Tạo sản phẩm";
  return <EditorData query={categories} title={title} close={close}>{rows =>
    <CatalogEditor<ProductFields> title={title} initial={initial} close={close}
      submitLabel={product ? undefined : "Tạo sản phẩm"}
      request={values => ({
        resource: "products", id: product?.id,
        values: {
          ...(values.categoryId && values.categoryId !== product?.category_id ? { categoryId: values.categoryId } : {}),
          name: values.name.trim(), description: values.description?.trim() || null, status: values.status,
        },
      })}>
      {product && <AvailabilityNote />}
      <NameField />
      <Form.Item name="categoryId" label="Danh mục" rules={[{ required: !product }]}>
        <Select showSearch optionFilterProp="label" placeholder="Chọn danh mục đang hoạt động"
          options={rows.map(row => ({ ...option(row), disabled: row.status !== "ACTIVE" && row.id !== product?.category_id }))} />
      </Form.Item>
      <DescriptionField />
      <StatusField />
    </CatalogEditor>
  }</EditorData>;
}

export function Products() {
  const [params, setParams] = useSearchParams();
  const categoryId = params.get("categoryId") ?? undefined;
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<string>();
  const [editing, setEditing] = useState<Product | "new">();
  const categories = useCatalogOptions<Category>("categories");
  const term = useDebouncedSearch(search);
  const query = useCatalogPage<Product>("products", page, { filters: { search: term, status, categoryId } });
  return <>
    <PageTitle title="Sản phẩm" description="Quản lý sản phẩm và xem mô hình, cấp dịch vụ, gói liên quan."
      action={<Button type="primary" onClick={() => setEditing("new")}>Tạo sản phẩm</Button>} />
    <CatalogTable query={query} page={page} setPage={setPage} empty="Không có sản phẩm phù hợp với bộ lọc."
      filtering={term !== search.trim()}
      toolbar={<>
        <Input aria-label="Tìm sản phẩm" placeholder="Tìm sản phẩm" allowClear maxLength={200} value={search}
          onChange={event => { setSearch(event.target.value); setPage(1); }} />
        <QueryContent query={categories}>{rows =>
          <Select aria-label="Lọc sản phẩm theo danh mục" className="catalog-selector" showSearch optionFilterProp="label"
            value={categoryId} allowClear placeholder="Tất cả danh mục" options={rows.map(option)}
            onChange={value => { setPage(1); setParams(value ? { categoryId: value } : {}); }} />
        }</QueryContent>
        <Select aria-label="Lọc sản phẩm theo trạng thái" className="catalog-status" value={status}
          allowClear placeholder="Tất cả trạng thái" options={activeStatuses}
          onChange={value => { setStatus(value); setPage(1); }} />
      </>}
      columns={[
        { title: "Sản phẩm", dataIndex: "name", render: (name, row) => <Link to={`/catalog/products/${row.id}`}>{name}</Link> },
        { title: "Danh mục", render: (_, row) => row.category_id
          ? <Link to={`/catalog/categories/${row.category_id}`}>{categories.data?.find(c => c.id === row.category_id)?.name ?? "Xem danh mục"}</Link>
          : "Chưa phân loại" },
        { title: "Trạng thái", dataIndex: "status", render: value => <StatusTag status={value} /> },
        { title: "Thao tác", render: (_, row) => <Button size="small" onClick={() => setEditing(row)}>Sửa</Button> },
      ]} />
    {editing && <ProductEditor product={editing === "new" ? undefined : editing} categoryId={categoryId} close={() => setEditing(undefined)} />}
  </>;
}

export function ProductDetail() {
  const { productId } = useParams();
  const [params, setParams] = useSearchParams();
  const [editing, setEditing] = useState(false);
  const product = useCatalogRecord<Product>("products", productId);
  const category = useCatalogRecord<Category>("categories", product.data?.category_id ?? undefined);
  const current = params.get("tab") || "general";
  const tab = ["general", "tiers", "plans"].includes(current) ? current : "general";
  return <QueryContent query={product}>{row => <>
    <PageTitle title={row.name} description="Chi tiết sản phẩm"
      action={<Space><Link to="/catalog/products">Tất cả sản phẩm</Link><Button onClick={() => setEditing(true)}>Sửa sản phẩm</Button></Space>} />
    <Tabs activeKey={tab} onChange={key => setParams(key === "general" ? {} : { tab: key })}
      items={[
        { key: "general", label: "Thông tin chung", children: <>
          <NamedDetails record={row} primaryIdLabel="ID sản phẩm" extra={[
            { key: "category", label: "Danh mục", children: row.category_id
              ? <Link to={`/catalog/categories/${row.category_id}`}>{category.data?.name ?? "Xem danh mục"}</Link> : "Chưa phân loại" },
              identifierItem("ID danh mục", row.category_id),
            { key: "created", label: "Ngày tạo", children: operatorTime(row.created_at) },
            { key: "updated", label: "Cập nhật", children: operatorTime(row.updated_at) },
          ]} />
        </> },
        { key: "tiers", label: "Cấp dịch vụ", children: <TierList key={row.id} productId={row.id} /> },
        { key: "plans", label: "Gói dịch vụ", children: <PlanList key={row.id} productId={row.id} /> },
      ]} />
    {editing && <ProductEditor product={row} close={() => setEditing(false)} />}
  </>}</QueryContent>;
}
