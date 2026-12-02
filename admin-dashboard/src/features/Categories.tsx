import { useCreate, useList, useOne, useUpdate } from "@refinedev/core";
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
import { useState } from "react";
import { useNavigate, useParams } from "react-router";
import type { Category, CategoryInput, Product } from "../api/contracts";
import { ErrorState, PageTitle, Pager, StatusTag } from "../components/shared";
import { text } from "../text";
import { errorText } from "../api/client";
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
  const list = useList<Category>({
    resource: "categories",
    pagination: { currentPage: page, pageSize: 20 },
    queryOptions: { retry: false },
  });
  const create = useCreate<Category>(),
    update = useUpdate<Category>();
  const busy = create.mutation.isPending || update.mutation.isPending;
  const rows = list.result.data || [];
  const filtered = rows.filter(
    (c) =>
      (!status || c.status === status) &&
      `${c.code} ${c.name} ${c.description || ""}`
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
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
        void list.query.refetch();
      },
      onError: (error: unknown) => setSaveError(errorText(error)),
    };
    if (editing)
      update.mutate(
        { resource: "categories", id: editing.id, values: variables },
        options,
      );
    else create.mutate({ resource: "categories", values: variables }, options);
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
              aria-label="Search loaded categories"
              placeholder="Search this page…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{ width: 260 }}
            />
            <Select
              allowClear
              aria-label="Filter loaded categories by status"
              placeholder="All statuses on this page"
              options={statuses}
              value={status}
              onChange={setStatus}
              style={{ width: 210 }}
            />
          </Space>
          <Button
            icon={<ReloadOutlined aria-hidden="true" />}
            onClick={() => void list.query.refetch()}
            loading={list.query.isFetching}
          >
            Refresh
          </Button>
        </div>
        <p className="scope-note">{text.pageScope}</p>
        {list.query.isError ? (
          <ErrorState
            error={list.query.error}
            retry={() => void list.query.refetch()}
          />
        ) : (
          <Table<Category>
            size="small"
            rowKey="id"
            loading={list.query.isFetching}
            dataSource={filtered}
            pagination={false}
            scroll={{ x: 820 }}
            locale={{
              emptyText: (
                <Empty
                  description={
                    search || status
                      ? "No categories match the page filters. Clear the filters to see all loaded records."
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
          loading={list.query.isFetching || list.query.isError}
          previous={() => {
            setPage((p) => p - 1);
            setSearch("");
            setStatus(undefined);
          }}
          next={() => {
            setPage((p) => p + 1);
            setSearch("");
            setStatus(undefined);
          }}
        />
      </div>
      <p className="footnote">
        Category → Product → Service Tier → Plan → Plan Version
      </p>
      <Drawer
        title={editing ? text.editCategory : text.createCategory}
        open={editing !== undefined}
        onClose={() => {
          if (!busy) setEditing(undefined);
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
  const detail = useOne<Category>({
      resource: "categories",
      id,
      queryOptions: { retry: false },
    }),
    products = useList<Product>({
      resource: "products",
      pagination: { currentPage: page, pageSize: 20 },
      queryOptions: { retry: false },
    });
  const category = detail.result,
    rows = products.result.data || [];
  return (
    <Drawer open title="Category details" size={620} onClose={close}>
      {detail.query.isError ? (
        <ErrorState
          error={detail.query.error}
          retry={() => void detail.query.refetch()}
        />
      ) : detail.query.isLoading ? (
        <p role="status">Loading category…</p>
      ) : (
        category && (
          <>
            <Descriptions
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
      <h2>Related products</h2>
      <p className="scope-note">
        The API has no category filter. Showing matches within product page{" "}
        {page}; this is not a complete category product list.
      </p>
      {products.query.isError ? (
        <ErrorState
          error={products.query.error}
          retry={() => void products.query.refetch()}
        />
      ) : (
        <Table<Product>
          rowKey="id"
          size="small"
          loading={products.query.isFetching}
          pagination={false}
          dataSource={rows.filter((p) => p.category_id === id)}
          locale={{ emptyText: "No related products on this product page." }}
          columns={[
            { title: "Name", dataIndex: "name" },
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
        loading={products.query.isFetching || products.query.isError}
        next={() => setPage((p) => p + 1)}
        previous={() => setPage((p) => p - 1)}
      />
    </Drawer>
  );
}
