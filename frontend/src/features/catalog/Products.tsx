import { identifierItem } from "../../components/IdentifierValue";
import { Button, Form, Input, Select, Space, Tabs } from "antd";
import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import type { Category, Product, Status } from "../../api/contracts";
import { PageTitle, StatusTag } from "../../components/shared";
import { useCatalogOptions, useCatalogPage, useCatalogRecord } from "./queries";
import {
  activeStatuses, AvailabilityNote, CatalogEditor, CatalogTable, CodeField, DescriptionField,
  EditorData, NameField, NamedDetails, option, QueryContent, StatusField, useDebouncedSearch, utc,
} from "./shared";
import { TierList } from "./Tiers";
import { PlanList } from "./Plans";

interface ProductFields {
  code?: string;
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
  const title = product ? "Edit product" : "Create product";
  return <EditorData query={categories} title={title} close={close}>{rows =>
    <CatalogEditor<ProductFields> title={title} initial={initial} close={close}
      submitLabel={product ? undefined : "Create product"}
      request={values => ({
        resource: "products", id: product?.id,
        values: {
          ...(!product ? { code: values.code } : {}),
          ...(values.categoryId && values.categoryId !== product?.category_id ? { categoryId: values.categoryId } : {}),
          name: values.name.trim(), description: values.description?.trim() || null, status: values.status,
        },
      })}>
      {product && <AvailabilityNote />}
      <CodeField code={product?.code} />
      <NameField />
      <Form.Item name="categoryId" label="Category" rules={[{ required: !product }]}>
        <Select showSearch optionFilterProp="label" placeholder="Select an active category"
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
    <PageTitle title="Products" description="Manage products and open their models, service tiers and plans."
      action={<Button type="primary" onClick={() => setEditing("new")}>Create product</Button>} />
    <CatalogTable query={query} page={page} setPage={setPage} empty="No products match these filters."
      filtering={term !== search.trim()}
      toolbar={<>
        <Input aria-label="Search products" placeholder="Search products" allowClear maxLength={200} value={search}
          onChange={event => { setSearch(event.target.value); setPage(1); }} />
        <QueryContent query={categories}>{rows =>
          <Select aria-label="Filter products by category" className="catalog-selector" showSearch optionFilterProp="label"
            value={categoryId} allowClear placeholder="All categories" options={rows.map(option)}
            onChange={value => { setPage(1); setParams(value ? { categoryId: value } : {}); }} />
        }</QueryContent>
        <Select aria-label="Filter products by status" className="catalog-status" value={status}
          allowClear placeholder="All statuses" options={activeStatuses}
          onChange={value => { setStatus(value); setPage(1); }} />
      </>}
      columns={[
        { title: "Product", dataIndex: "name", render: (name, row) => <Link to={`/catalog/products/${row.id}`}>{name}</Link> },
        { title: "Code", dataIndex: "code", width: 150, render: code => <code>{code}</code> },
        { title: "Category", render: (_, row) => row.category_id
          ? <Link to={`/catalog/categories/${row.category_id}`}>{categories.data?.find(c => c.id === row.category_id)?.name ?? "View category"}</Link>
          : "Unclassified" },
        { title: "Status", dataIndex: "status", render: value => <StatusTag status={value} /> },
        { title: "Actions", render: (_, row) => <Button size="small" onClick={() => setEditing(row)}>Edit</Button> },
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
    <PageTitle title={row.name} description="Product details"
      action={<Space><Link to="/catalog/products">All products</Link><Button onClick={() => setEditing(true)}>Edit product</Button></Space>} />
    <Tabs activeKey={tab} onChange={key => setParams(key === "general" ? {} : { tab: key })}
      items={[
        { key: "general", label: "General", children: <>
          <NamedDetails record={row} primaryIdLabel="Product ID" extra={[
            { key: "category", label: "Category", children: row.category_id
              ? <Link to={`/catalog/categories/${row.category_id}`}>{category.data?.name ?? "View category"}</Link> : "Unclassified" },
              identifierItem("Category ID", row.category_id),
            { key: "created", label: "Created", children: utc(row.created_at) },
            { key: "updated", label: "Updated", children: utc(row.updated_at) },
          ]} />
        </> },
        { key: "tiers", label: "Service Tiers", children: <TierList key={row.id} productId={row.id} /> },
        { key: "plans", label: "Plans", children: <PlanList key={row.id} productId={row.id} /> },
      ]} />
    {editing && <ProductEditor product={row} close={() => setEditing(false)} />}
  </>}</QueryContent>;
}
