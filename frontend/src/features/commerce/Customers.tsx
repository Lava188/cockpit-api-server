import { identifierField } from "../../components/IdentifierValue";
import { useState } from "react";
import { App, Button, Input, Select, Space, Tabs } from "antd";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { api, errorText } from "../../api/client";
import { PageTitle } from "../../components/shared";
import { label } from "../sources/data";
import { CatalogTable, NameField, QueryContent, useDebouncedSearch } from "../catalog/shared";
import { CommerceTabs } from "./Orders";
import { GrantSubscription } from "./GrantSubscription";
import { KeysPanel } from "./Keys";
import { SubscriptionsPanel } from "./Subscriptions";
import { customerPath, useCommercePage, useCommerceRead, useCommerceRefresh, type Customer } from "./data";
import { ActionDrawer, CustomerLink, EffectiveAccess, lifecycleLabel, RecordDetails, State, when } from "./shared";

function CustomerEditor({ customer, close }: { customer?: Customer; close: () => void }) {
  const refresh = useCommerceRefresh();
  const navigate = useNavigate();
  const { message } = App.useApp();
  return <ActionDrawer<{ name: string }> title={customer ? "Sửa khách hàng" : "Tạo khách hàng"}
    action={customer ? "Lưu thay đổi" : "Tạo khách hàng"} close={close} initial={{ name: customer?.name ?? "" }}
    submit={async ({ name }) => {
      const saved = await api.request<Customer>(customer ? customerPath(customer.id) : "/admin/customers", {
        method: customer ? "PATCH" : "POST", body: { name: name.trim() },
      });
      void refresh();
      message.success(customer ? "Đã lưu tên khách hàng." : "Đã tạo khách hàng.");
      if (!customer) navigate(`/customers/${saved.id}`);
    }}>
    <NameField />
  </ActionDrawer>;
}

export function Customers() {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const term = useDebouncedSearch(search);
  const [active, setActive] = useState<string>();
  const [editor, setEditor] = useState<Customer | "new">();
  const query = useCommercePage<Customer>("/admin/customers", page, { search: term || undefined, active, includeTotal: "true" });
  return <>
    <PageTitle title="Khách hàng" description="Tìm khách hàng, quản lý quyền truy cập và thông tin tài khoản."
      action={<Button type="primary" onClick={() => setEditor("new")}>Tạo khách hàng</Button>} />
    <CatalogTable query={query} page={page} setPage={setPage} filtering={term !== search.trim()} width={650}
      empty={term || active ? "Không có khách hàng phù hợp với bộ lọc." : "Chưa có khách hàng."}
      toolbar={<>
        <Input allowClear aria-label="Tìm khách hàng" placeholder="Tìm theo tên" maxLength={200} value={search}
          onChange={event => { setSearch(event.target.value); setPage(1); }} />
        <Select aria-label="Lọc theo trạng thái khách hàng" className="catalog-status" placeholder="Tất cả trạng thái" allowClear
          value={active} options={[{ value: "true", label: "Đang hoạt động" }, { value: "false", label: "Đã tắt" }]}
          onChange={value => { setActive(value); setPage(1); }} />
      </>}
      columns={[
        { title: "Khách hàng", render: (_, row) => <CustomerLink id={row.id} name={row.name} /> },
        { title: "Trạng thái", render: (_, row) => <State value={lifecycleLabel(row.lifecycle_condition)} /> },
        { title: "Ngày tạo", render: (_, row) => when(row.created_at) },
        { title: "Thao tác", render: (_, row) => <Button onClick={() => setEditor(row)} aria-label={`Sửa ${row.name}`}>Sửa</Button> },
      ]} />
    {editor && <CustomerEditor customer={editor === "new" ? undefined : editor} close={() => setEditor(undefined)} />}
  </>;
}

export function CustomerDetail() {
  const { customerId = "" } = useParams();
  const query = useCommerceRead<Customer>(customerPath(customerId));
  return <QueryContent query={query}>{customer => <CustomerRecord key={customer.id} customer={customer} />}</QueryContent>;
}

function CustomerRecord({ customer }: { customer: Customer }) {
  const [params, setParams] = useSearchParams();
  const [editing, setEditing] = useState(false);
  const { modal, message } = App.useApp();
  const refresh = useCommerceRefresh();
  const tab = params.get("tab");
  return <>
    <PageTitle title={customer.name} description="Tài khoản, gói dịch vụ, khóa API và lịch sử giao dịch của khách hàng."
      action={<Link to="/customers">Quay lại danh sách khách hàng</Link>} />
    <Tabs destroyOnHidden activeKey={tab && ["subscriptions", "keys", "commerce", "sources"].includes(tab) ? tab : "overview"}
      onChange={next => setParams(next === "overview" ? {} : { tab: next }, { replace: true })} items={[
        { key: "overview", label: "Tổng quan", children: <section className="surface source-panel">
          <RecordDetails fields={[
            identifierField("ID khách hàng", customer.id),
            ["Trạng thái", <State value={lifecycleLabel(customer.lifecycle_condition)} />],
            ["Quyền truy cập tài khoản", <EffectiveAccess customerId={customer.id} />],
            ["Ngày tạo", when(customer.created_at)],
            ["Cập nhật lần cuối", when(customer.updated_at)],
          ]} />
          <Space wrap>
            <Button onClick={() => setEditing(true)}>Sửa khách hàng</Button>
            <Button danger={customer.active} onClick={() => modal.confirm({
              title: customer.active ? "Tắt tài khoản khách hàng?" : "Bật tài khoản khách hàng?",
              content: customer.active
                ? "Khóa của khách hàng sẽ ngừng xác thực. Gói hiện có vẫn hết hạn theo thời hạn ban đầu."
                : "Khóa có thể xác thực lại nếu khóa và gói đăng ký vẫn đáp ứng điều kiện truy cập.",
              okText: customer.active ? "Tắt tài khoản" : "Bật tài khoản",
              okButtonProps: { danger: customer.active },
              onOk: async () => {
                try {
                  await api.request(customerPath(customer.id), { method: "PATCH", body: { active: !customer.active } });
                  await refresh();
                  message.success(customer.active ? "Đã tắt tài khoản khách hàng." : "Đã bật tài khoản khách hàng.");
                } catch (error) {
                  message.error(errorText(error));
                  throw error;
                }
              },
            })}>{customer.active ? "Tắt tài khoản" : "Bật tài khoản"}</Button>
          </Space>
        </section> },
        { key: "subscriptions", label: "Gói đăng ký", children: <CustomerSubscriptions customer={customer} /> },
        { key: "keys", label: "Khóa API", children: <KeysPanel customer={customer} /> },
        { key: "commerce", label: "Đơn hàng & thanh toán", children: <CommerceTabs customerId={customer.id} /> },
        { key: "sources", label: "Nguồn được gán", children: <AssignmentHistory customerId={customer.id} /> },
      ]} />
    {editing && <CustomerEditor customer={customer} close={() => setEditing(false)} />}
  </>;
}

function CustomerSubscriptions({ customer }: { customer: Customer }) {
  const [grant, setGrant] = useState(false);
  const refresh = useCommerceRefresh();
  return <>
    <div className="catalog-actions subscription-grant-action">
      <Button type="primary" disabled={!customer.active} onClick={() => setGrant(true)}>Cấp gói đăng ký</Button>
    </div>
    <SubscriptionsPanel customerId={customer.id} />
    {grant && <GrantSubscription customer={customer} close={() => setGrant(false)} refresh={() => void refresh()} />}
  </>;
}

interface Assignment {
  id: string;
  source_id: string;
  source_name: string;
  source_status: string;
  created_at: string;
  ended_at: string | null;
}

function AssignmentHistory({ customerId }: { customerId: string }) {
  const [page, setPage] = useState(1);
  const query = useCommercePage<Assignment>(`${customerPath(customerId)}/sources`, page);
  return <CatalogTable query={query} page={page} setPage={setPage} width={650} empty="Chưa có nguồn được gán cho khách hàng này."
    columns={[
      { title: "Nguồn", render: (_, row) => <Link to={`/sources/${row.source_id}?tab=allocation`}>{row.source_name}</Link> },
      { title: "Trạng thái nguồn", render: (_, row) => <State value={label(row.source_status)} /> },
      { title: "Đã gán", render: (_, row) => when(row.created_at) },
      { title: "Đã kết thúc", render: (_, row) => row.ended_at ? when(row.ended_at) : "Lượt gán hiện tại" },
    ]} />;
}
