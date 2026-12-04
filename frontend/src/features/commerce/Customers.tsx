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
  return <ActionDrawer<{ name: string }> title={customer ? "Edit customer" : "Create customer"}
    action={customer ? "Save changes" : "Create customer"} close={close} initial={{ name: customer?.name ?? "" }}
    submit={async ({ name }) => {
      const saved = await api.request<Customer>(customer ? customerPath(customer.id) : "/admin/customers", {
        method: customer ? "PATCH" : "POST", body: { name: name.trim() },
      });
      void refresh();
      message.success(customer ? "Customer name saved." : "Customer created.");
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
    <PageTitle title="Customers" description="Find customers and manage their access and account details."
      action={<Button type="primary" onClick={() => setEditor("new")}>Create customer</Button>} />
    <CatalogTable query={query} page={page} setPage={setPage} filtering={term !== search.trim()} width={650}
      empty={term || active ? "No customers match these filters." : "No customers have been created."}
      toolbar={<>
        <Input allowClear aria-label="Search customers" placeholder="Search by name" maxLength={200} value={search}
          onChange={event => { setSearch(event.target.value); setPage(1); }} />
        <Select aria-label="Filter by customer status" className="catalog-status" placeholder="All statuses" allowClear
          value={active} options={[{ value: "true", label: "Active" }, { value: "false", label: "Disabled" }]}
          onChange={value => { setActive(value); setPage(1); }} />
      </>}
      columns={[
        { title: "Customer", render: (_, row) => <CustomerLink id={row.id} name={row.name} /> },
        { title: "Status", render: (_, row) => <State value={lifecycleLabel(row.lifecycle_condition)} /> },
        { title: "Created", render: (_, row) => when(row.created_at) },
        { title: "Actions", render: (_, row) => <Button onClick={() => setEditor(row)} aria-label={`Edit ${row.name}`}>Edit</Button> },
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
    <PageTitle title={customer.name} description="Customer account, packages, keys and commerce history."
      action={<Link to="/customers">Back to customers</Link>} />
    <Tabs destroyOnHidden activeKey={tab && ["subscriptions", "keys", "commerce", "sources"].includes(tab) ? tab : "overview"}
      onChange={next => setParams(next === "overview" ? {} : { tab: next }, { replace: true })} items={[
        { key: "overview", label: "Overview", children: <section className="surface source-panel">
          <RecordDetails fields={[
            identifierField("Customer ID", customer.id),
            ["Status", <State value={lifecycleLabel(customer.lifecycle_condition)} />],
            ["Account access", <EffectiveAccess customerId={customer.id} />],
            ["Created", when(customer.created_at)],
            ["Last updated", when(customer.updated_at)],
          ]} />
          <Space wrap>
            <Button onClick={() => setEditing(true)}>Edit customer</Button>
            <Button danger={customer.active} onClick={() => modal.confirm({
              title: customer.active ? "Disable customer?" : "Enable customer?",
              content: customer.active
                ? "Customer keys will stop authenticating. Existing packages keep their validity dates and continue to expire normally."
                : "Keys can authenticate again if they and their subscriptions still meet the access rules.",
              okText: customer.active ? "Disable customer" : "Enable customer",
              okButtonProps: { danger: customer.active },
              onOk: async () => {
                try {
                  await api.request(customerPath(customer.id), { method: "PATCH", body: { active: !customer.active } });
                  await refresh();
                  message.success(customer.active ? "Customer disabled." : "Customer enabled.");
                } catch (error) {
                  message.error(errorText(error));
                  throw error;
                }
              },
            })}>{customer.active ? "Disable customer" : "Enable customer"}</Button>
          </Space>
        </section> },
        { key: "subscriptions", label: "Subscriptions", children: <CustomerSubscriptions customer={customer} /> },
        { key: "keys", label: "API Keys", children: <KeysPanel customer={customer} /> },
        { key: "commerce", label: "Orders & Payments", children: <CommerceTabs customerId={customer.id} /> },
        { key: "sources", label: "Source assignments", children: <AssignmentHistory customerId={customer.id} /> },
      ]} />
    {editing && <CustomerEditor customer={customer} close={() => setEditing(false)} />}
  </>;
}

function CustomerSubscriptions({ customer }: { customer: Customer }) {
  const [grant, setGrant] = useState(false);
  const refresh = useCommerceRefresh();
  return <>
    <div className="catalog-actions subscription-grant-action">
      <Button type="primary" disabled={!customer.active} onClick={() => setGrant(true)}>Grant subscription</Button>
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
  return <CatalogTable query={query} page={page} setPage={setPage} width={650} empty="No Source assignments for this customer."
    columns={[
      { title: "Source", render: (_, row) => <Link to={`/sources/${row.source_id}?tab=allocation`}>{row.source_name}</Link> },
      { title: "Source status", render: (_, row) => <State value={label(row.source_status)} /> },
      { title: "Assigned", render: (_, row) => when(row.created_at) },
      { title: "Ended", render: (_, row) => row.ended_at ? when(row.ended_at) : "Current assignment" },
    ]} />;
}
