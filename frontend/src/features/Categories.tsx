import {
  Alert,
  App,
  Button,
  Descriptions,
  Drawer,
  Empty,
  Form,
  Input,
  Select,
  Space,
  Table,
} from "antd";
import { PlusOutlined, ReloadOutlined } from "@ant-design/icons";
import { useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import type { Category, CategoryInput, Product } from "../api/contracts";
import { ErrorState, PageTitle, Pager, StatusTag } from "../components/shared";
import { text } from "../text";
import { errorText } from "../api/client";
import { useCatalogMutation, useCatalogPage, useCatalogRecord } from "./catalog/queries";
import { useDebouncedSearch } from "./catalog/shared";
const statuses = [
  { value: "ACTIVE", label: "Active" },
  { value: "DISABLED", label: "Disabled" },
];
const date = (v: string) =>
  new Date(v).toISOString().replace("T", " ").slice(0, 19) + " UTC";
export function Categories() {
  const [page, setPage] = useState(1),
    [search, setSearch] = useState(""),
    [status, setStatus] = useState<string>(),
    [editing, setEditing] = useState<Category | null | undefined>(undefined),
    [saveError, setSaveError] = useState("");
  const navigate = useNavigate(),
    { id } = useParams();
  const { message } = App.useApp();
  const [form] = Form.useForm<CategoryInput>();
  const term = useDebouncedSearch(search);
  const list = useCatalogPage<Category>("categories", page, { filters: { search: term, status } });
  const mutation = useCatalogMutation();
  const saving = useRef(false);
  const busy = mutation.isPending;
  const rows = list.data?.data || [];
  function open(category: Category | null) {
    setEditing(category);
    setSaveError("");
    form.resetFields();
    form.setFieldsValue(
      category
        ? {
            name: category.name,
            description: category.description,
            status: category.status,
          }
        : { status: "ACTIVE" },
    );
  }
  function save(values: CategoryInput) {
    if (saving.current) return;
    saving.current = true;
    setSaveError("");
    const variables = {
      ...values,
      name: values.name.trim(),
      description: values.description?.trim() || null,
    };
    const options = {
      onSuccess: () => {
        message.success(editing ? text.saved : text.created);
        setEditing(undefined);
      },
      onError: (error: unknown) => setSaveError(errorText(error)),
      onSettled: () => { saving.current = false; },
    };
    mutation.mutate({ resource: "categories", id: editing?.id, values: variables }, options);
  }
  return (
    <>
      <PageTitle
        title={text.categories}
        description="Manage the ecosystems at the root of your catalog."
        action={
          <Button
            type="primary"
            icon={<PlusOutlined aria-hidden="true" />}
            onClick={() => open(null)}
          >
            {text.createCategory}
          </Button>
        }
      />
      <div className="surface">
        <div className="toolbar">
          <Space wrap>
            <Input
              allowClear
              aria-label="Search categories"
              placeholder="Search categories"
              maxLength={200}
              value={search}
              onChange={(e) => { setSearch(e.target.value); setPage(1); }}
              style={{ width: 260 }}
            />
            <Select
              allowClear
              aria-label="Filter categories by status"
              placeholder="All statuses"
              options={statuses}
              value={status}
              onChange={(value) => { setStatus(value); setPage(1); }}
              style={{ width: 210 }}
            />
          </Space>
          <Button
            icon={<ReloadOutlined aria-hidden="true" />}
            onClick={() => void list.refetch()}
            loading={list.isFetching}
          >
            Refresh
          </Button>
        </div>
        {list.isError ? (
          <ErrorState
            error={list.error}
            retry={() => void list.refetch()}
          />
        ) : (
          <Table<Category>
            size="small"
            rowKey="id"
            loading={list.isFetching}
            dataSource={rows}
            pagination={false}
            scroll={{ x: 820 }}
            locale={{
              emptyText: (
                <Empty
                  description={
                    search || status
                      ? "No categories match these filters."
                      : text.noCategories
                  }
                />
              ),
            }}
            columns={[
              {
                title: "Category",
                dataIndex: "name",
                render: (name, c) => (
                  <Button
                    type="link"
                    onClick={() => navigate(`/catalog/categories/${c.id}`)}
                  >
                    {name}
                  </Button>
                ),
              },
              {
                title: "Code",
                dataIndex: "code",
                render: (v) => <code>{v}</code>,
              },
              {
                title: "Description",
                dataIndex: "description",
                ellipsis: true,
                render: (v) => v || "—",
              },
              {
                title: "Status",
                dataIndex: "status",
                render: (v) => <StatusTag status={v} />,
              },
              {
                title: "Updated (UTC)",
                dataIndex: "updated_at",
                render: (v) => <span className="metadata">{date(v)}</span>,
              },
              {
                title: "Actions",
                render: (_, c) => (
                  <Button size="small" onClick={() => open(c)}>
                    Edit
                  </Button>
                ),
              },
            ]}
          />
        )}
        <Pager
          page={page}
          count={rows.length}
          total={list.data?.total}
          loading={list.isFetching || list.isError || term !== search.trim()}
          previous={() => setPage((p) => p - 1)}
          next={() => setPage((p) => p + 1)}
        />
      </div>
      <Drawer
        title={editing ? text.editCategory : text.createCategory}
        open={editing !== undefined}
        onClose={() => {
          if (!saving.current) setEditing(undefined);
        }}
        size={480}
        maskClosable={!busy}
        keyboard={!busy}
        extra={
          <Button disabled={busy} onClick={() => setEditing(undefined)}>
            {text.cancel}
          </Button>
        }
      >
        {saveError && (
          <Alert role="alert" title={saveError} type="error" showIcon />
        )}
        <Form
          form={form}
          layout="vertical"
          requiredMark={false}
          scrollToFirstError={{ focus: true }}
          onFinish={save}
          disabled={busy}
        >
          {editing && (
            <Alert
              type="warning"
              showIcon
              title="Status changes affect catalog availability."
              description="Disabling a category can prevent its plans from being available. Review the category before saving."
            />
          )}
          {editing ? (
            <Form.Item label="Code">
              <code>{editing.code}</code>
              <p className="metadata">Category codes cannot be changed.</p>
            </Form.Item>
          ) : (
            <Form.Item
              name="code"
              label="Code"
              rules={[
                { required: true, message: "Enter a category code." },
                {
                  pattern: /^[A-Z0-9][A-Z0-9_-]{0,63}$/,
                  message:
                    "Use up to 64 uppercase letters, digits, underscores or hyphens.",
                },
              ]}
            >
              <Input maxLength={64} placeholder="Unique category code" />
            </Form.Item>
          )}
          <Form.Item
            name="name"
            label="Name"
            rules={[
              {
                required: true,
                whitespace: true,
                message: "Enter a category name.",
              },
              { max: 200 },
            ]}
          >
            <Input maxLength={200} />
          </Form.Item>
          <Form.Item
            name="description"
            label="Description"
            rules={[{ max: 2000 }]}
          >
            <Input.TextArea rows={4} maxLength={2000} showCount />
          </Form.Item>
          <Form.Item name="status" label="Status" rules={[{ required: true }]}>
            <Select options={statuses} />
          </Form.Item>
          <Button type="primary" htmlType="submit" loading={busy}>
            {editing ? text.save : text.createCategory}
          </Button>
        </Form>
      </Drawer>
      {id && (
        <CategoryDetail
          key={id}
          id={id}
          close={() => navigate("/catalog/categories")}
          edit={(category) => {
            navigate("/catalog/categories");
            open(category);
          }}
        />
      )}
    </>
  );
}
function CategoryDetail({
  id,
  close,
  edit,
}: {
  id: string;
  close: () => void;
  edit: (c: Category) => void;
}) {
  const [page, setPage] = useState(1);
  const detail = useCatalogRecord<Category>("categories", id);
  const products = useCatalogPage<Product>("products", page, { filters: { categoryId: id }, enabled: detail.isSuccess });
  const category = detail.data;
  const rows = products.data?.data || [];
  return (
    <Drawer open title="Category details" size={620} onClose={close}>
      {detail.isError ? (
        <ErrorState
          error={detail.error}
          retry={() => void detail.refetch()}
        />
      ) : detail.isLoading ? (
        <p role="status">Loading category…</p>
      ) : (
        category && (
          <>
            <Descriptions
              className="catalog-details"
              column={1}
              bordered
              size="small"
              items={[
                { key: "name", label: "Name", children: category.name },
                {
                  key: "code",
                  label: "Code",
                  children: <code>{category.code}</code>,
                },
                {
                  key: "id",
                  label: "ID",
                  children: <code>{category.id}</code>,
                },
                {
                  key: "description",
                  label: "Description",
                  children: category.description || "—",
                },
                {
                  key: "status",
                  label: "Status",
                  children: <StatusTag status={category.status} />,
                },
                {
                  key: "created",
                  label: "Created",
                  children: date(category.created_at),
                },
                {
                  key: "updated",
                  label: "Updated",
                  children: date(category.updated_at),
                },
              ]}
            />
            <Button className="detail-edit" onClick={() => edit(category)}>
              Edit category
            </Button>
          </>
        )
      )}
      {category && <>
      <h2>Related products</h2>
      <Link to={`/catalog/products?categoryId=${encodeURIComponent(id)}`}>View filtered products</Link>
      {products.isError ? (
        <ErrorState
          error={products.error}
          retry={() => void products.refetch()}
        />
      ) : (
        <Table<Product>
          rowKey="id"
          size="small"
          loading={products.isFetching}
          pagination={false}
          dataSource={rows}
          locale={{ emptyText: "No related products." }}
          columns={[
            { title: "Name", dataIndex: "name", render: (name, product) => <Link to={`/catalog/products/${product.id}`}>{name}</Link> },
            { title: "Code", dataIndex: "code" },
            {
              title: "Status",
              dataIndex: "status",
              render: (v) => <StatusTag status={v} />,
            },
          ]}
        />
      )}
      <Pager
        page={page}
        count={rows.length}
        total={products.data?.total}
        loading={products.isFetching || products.isError}
        next={() => setPage((p) => p + 1)}
        previous={() => setPage((p) => p - 1)}
      />
      </>}
    </Drawer>
  );
}
