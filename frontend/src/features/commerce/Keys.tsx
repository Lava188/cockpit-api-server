import { parseOperatorTime } from "../../time";
import { copyText } from "../../platform/desktop";
import { identifierField } from "../../components/IdentifierValue";
import { useState } from "react";
import { Alert, App, Button, Form, Input, Modal, Select, Space, Switch } from "antd";
import { Link, useParams } from "react-router";
import { api, ApiError, errorText } from "../../api/client";
import { ErrorState, PageTitle, Pager } from "../../components/shared";
import { CatalogTable, QueryContent } from "../catalog/shared";
import { ActionDrawer, CustomerLink, CustomerPicker, EffectiveAccess, lifecycleLabel, RecordDetails, recordOptions, State, when } from "./shared";
import { customerPath, keyLink, subscriptionLink, useCommercePage, useCommerceRefresh,
  type Customer, type KeyRecord, type Subscription } from "./data";

const keyName = (key: KeyRecord) => key.label || (key.package_key ? "Restricted package key" :
  key.policy_type === "UNIVERSAL" ? "Universal key" : "Additional restricted key");
const keyKind = (key: KeyRecord) => key.package_key ? "Package key" : "Additional key";
const states = recordOptions(["ACTIVE", "EXPIRED", "REVOKED", "DISABLED"]);
interface IssuedKey { apiKey: string; id: string }
const localGateway = import.meta.env.DEV && !import.meta.env.VITE_ADMIN_API_ORIGIN ? "http://127.0.0.1:3000/v1" : undefined;
const gatewayBaseUrl = import.meta.env.VITE_CUSTOMER_GATEWAY_BASE_URL || localGateway;

export function ApiKeys() {
  return <>
    <PageTitle title="API Keys" description="Review restricted package keys and manage additional customer keys." />
    <KeysPanel />
  </>;
}

export function KeysPanel({ customer }: { customer?: Customer }) {
  const [page, setPage] = useState(1);
  const [owner, setOwner] = useState<string>();
  const [status, setStatus] = useState<string>();
  const [issuing, setIssuing] = useState(false);
  const [result, setResult] = useState<IssuedKey>();
  const [ambiguous, setAmbiguous] = useState(false);
  const query = useCommercePage<KeyRecord>(customer ? `${customerPath(customer.id)}/api-keys` : "/admin/api-keys", page,
    { customerId: owner, status }, true, 30_000);
  return <>
    <CatalogTable query={query} page={page} setPage={setPage} width={customer ? 650 : 780} empty="No API keys match this view."
      toolbar={<>
        {!customer && <CustomerPicker value={owner} change={value => { setOwner(value); setPage(1); }} />}
        <Select aria-label="Filter by key status" className="catalog-status" placeholder="All statuses" allowClear value={status}
          options={states} onChange={value => { setStatus(value); setPage(1); }} />
        {customer?.active && <Button onClick={() => { setAmbiguous(false); setIssuing(true); }}>Issue additional Universal key</Button>}
        {customer && !customer.active && <span>Enable the customer before issuing another key.</span>}
      </>} columns={[
        { title: "Key", render: (_, row) => <>
          <Link to={keyLink(row.client_id, row.id)}>{keyName(row)}</Link>
          <div className="metadata">{keyKind(row)}</div>
        </> },
        ...(!customer ? [{ title: "Customer", render: (_: unknown, row: KeyRecord) => <CustomerLink id={row.client_id} name={row.customer_name} /> }] : []),
        { title: "Scope", dataIndex: "policy_type", render: value => value === "RESTRICTED" ? "Restricted" : "Universal" },
        { title: "Status", render: (_, row) => <State value={lifecycleLabel(row.lifecycle_condition)} /> },
        { title: "Expires", render: (_, row) => row.expires_at ? when(row.expires_at) : "No expiry set" },
        { title: "Preferred subscription", render: (_, row) => row.preferred_entitlement_id
          ? <Link to={subscriptionLink(row.client_id, row.preferred_entitlement_id)}>View subscription</Link> : "—" },
      ]} />
    {ambiguous && <Alert className="commerce-section" type="warning" showIcon
      title="Key issuance could not be confirmed. Refresh and check the existing keys before issuing another." />}
    {issuing && customer && <IssueKey customer={customer} close={() => setIssuing(false)} receive={setResult} ambiguous={() => setAmbiguous(true)} />}
    {result && <IssuedKeyDialog result={result} close={() => setResult(undefined)} />}
  </>;
}

interface IssueInput { label?: string; expiry?: string }

function IssueKey({ customer, close, receive, ambiguous }: {
  customer: Customer; close: () => void; receive: (key: IssuedKey) => void; ambiguous: () => void;
}) {
  const refresh = useCommerceRefresh();
  return <ActionDrawer<IssueInput> title="Issue additional Universal key" action="Issue key" close={close}
    submit={async ({ label, expiry }) => {
      const date = expiry ? parseOperatorTime(expiry) : null;
      if (date && (!Number.isFinite(date.getTime()) || date.getTime() <= Date.now())) throw new Error("Choose an expiry in the future.");
      try {
        // The plaintext result stays in this open view. A query or mutation cache never receives it.
        const issued = await api.request<IssuedKey>(`${customerPath(customer.id)}/api-keys`, {
          method: "POST", body: { label: label?.trim() || undefined, expiresAt: date?.toISOString() },
        });
        if (typeof issued?.apiKey !== "string" || !issued.apiKey || typeof issued.id !== "string") throw new Error("Issue result unavailable");
        receive(issued);
      } catch (error) {
        if (error instanceof ApiError && error.statusCode >= 400 && error.statusCode < 500) throw error;
        ambiguous();
      } finally {
        void refresh();
      }
    }}>
    <p>Universally scoped keys are for advanced use. For a purchased package, use its restricted key.</p>
    <Form.Item label="Label" name="label" rules={[{ max: 200 }]}>
      <Input maxLength={200} />
    </Form.Item>
    <Form.Item label="Expiry (optional)" name="expiry"
      rules={[{ validator: (_, value) => !value || parseOperatorTime(value).getTime() > Date.now() ? Promise.resolve() : Promise.reject(new Error("Choose a valid future date and time.")) }]}>
      <Input type="datetime-local" />
    </Form.Item>
  </ActionDrawer>;
}

function CopyValue({ value, name }: { value: string; name: string }) {
  const { message } = App.useApp();
  const copy = async () => {
    try {
      await copyText(value);
      message.success(`${name} copied.`);
    } catch {
      message.error("Clipboard access failed. Select and copy the value manually.");
    }
  };
  return <Space wrap><code>{value}</code><Button onClick={() => void copy()}>Copy {name}</Button></Space>;
}

function GatewayBaseUrl() {
  return gatewayBaseUrl ? <CopyValue name="Base URL" value={gatewayBaseUrl} /> : "Use the configured customer Gateway endpoint";
}

function IssuedKeyDialog({ result, close }: { result: IssuedKey; close: () => void }) {
  return <Modal title="Copy the new API key" open onCancel={close} mask={{ closable: false }} footer={<Button type="primary" onClick={close}>Done</Button>}>
    <Alert type="warning" showIcon title="The API key cannot be revealed again after you close this window." />
    <RecordDetails fields={[
      ["TNS API key", <CopyValue name="API key" value={result.apiKey} />],
      ["Gateway Base URL", <GatewayBaseUrl />],
    ]} />
  </Modal>;
}

export function KeyDetail() {
  const { customerId = "", keyId = "" } = useParams();
  const query = useCommercePage<KeyRecord>(`${customerPath(customerId)}/api-keys`, 1, { keyId }, true, 30_000);
  if (query.isError) return <ErrorState error={query.error} retry={() => void query.refetch()} />;
  return <QueryContent query={query}>{page => page.data[0] ? <KeyRecordView key={keyId} record={page.data[0]} />
    : <p>This API key is unavailable for this customer.</p>}</QueryContent>;
}

const enforcement = (record: KeyRecord) => !record.live_gateway_policy_enforced
  ? "Gateway execution is off. The policy is saved."
  : record.gateway_mode === "internal" ? "Internal mode only authorizes restricted keys for eligible internal allocations."
    : "Gateway applies this policy when evaluating eligible commercial subscriptions.";

function KeyRecordView({ record }: { record: KeyRecord }) {
  const [editing, setEditing] = useState(false);
  const { modal, message } = App.useApp();
  const refresh = useCommerceRefresh();
  const path = `${customerPath(record.client_id)}/api-keys/${record.id}`;
  return <>
    <PageTitle title={keyName(record)} description={keyKind(record)}
      action={<Link to={`/customers/${record.client_id}?tab=keys`}>Customer API keys</Link>} />
    <section className="surface source-panel">
      {!record.customer_active && <Alert type="warning" showIcon title="Customer disabled. This key cannot authenticate." />}
      <RecordDetails fields={[
        identifierField("Key ID", record.id),
        ["Customer", <CustomerLink id={record.client_id} name={record.customer_name} />],
        identifierField("Customer ID", record.client_id),
        ["Status", <State value={lifecycleLabel(record.lifecycle_condition)} />],
        ["Effective access", <EffectiveAccess customerId={record.client_id} keyId={record.id} />],
        ["Scope", record.policy_type === "RESTRICTED" ? "Restricted to a single subscription" : "Universal"],
        ["Preferred subscription", record.preferred_entitlement_id
          ? <Link to={subscriptionLink(record.client_id, record.preferred_entitlement_id)}>View subscription</Link> : "None"],
        identifierField("Preferred Entitlement ID", record.preferred_entitlement_id),
        ["Automatic switching", record.auto_switch ? "Enabled" : "Disabled"],
        ["Gateway policy", enforcement(record)],
        ["Gateway Base URL", <GatewayBaseUrl />],
        ["Created", when(record.created_at)],
        ["Expires", record.expires_at ? when(record.expires_at) : "No expiry set"],
        ["Revoked", when(record.revoked_at)],
      ]} />
      <Space wrap>
        {!record.package_key && record.lifecycle_condition === "ACTIVE" &&
          <Button onClick={() => setEditing(true)}>Edit routing policy</Button>}
        {record.lifecycle_condition !== "REVOKED" && <Button danger onClick={() => modal.confirm({
          title: "Revoke API key?",
          content: "This key will stop authenticating permanently. The customer's subscriptions and other keys keep their own access status.",
          okText: "Revoke key", okButtonProps: { danger: true },
          onOk: async () => {
            try {
              await api.request(`${path}/revoke`, { method: "POST", body: {} });
              await refresh();
              message.success("API key revoked.");
            } catch (error) {
              message.error(errorText(error));
              throw error;
            }
          },
        })}>Revoke API key</Button>}
      </Space>
    </section>
    {editing && <PolicyEditor record={record} path={path} close={() => setEditing(false)} />}
  </>;
}

interface PolicyInput { policyType: KeyRecord["policy_type"]; autoSwitch: boolean; preferredEntitlementId?: string }

function PolicyEditor({ record, path, close }: { record: KeyRecord; path: string; close: () => void }) {
  const refresh = useCommerceRefresh();
  const { message } = App.useApp();
  return <ActionDrawer<PolicyInput> title="Edit routing policy" action="Save policy" close={close}
    initial={{ policyType: record.policy_type, autoSwitch: record.auto_switch, preferredEntitlementId: record.preferred_entitlement_id ?? undefined }}
    submit={async values => {
      await api.request(`${path}/policy`, { method: "PATCH", body: {
        ...values, autoSwitch: values.policyType === "UNIVERSAL" && values.autoSwitch,
        preferredEntitlementId: values.preferredEntitlementId ?? null,
      } });
      void refresh();
      message.success("Routing policy saved.");
    }}>
    <p>{enforcement(record)}</p>
    <PolicyFields customerId={record.client_id} />
  </ActionDrawer>;
}

function PolicyFields({ customerId }: { customerId: string }) {
  const form = Form.useFormInstance<PolicyInput>();
  const type = Form.useWatch("policyType", form);
  const auto = Form.useWatch("autoSwitch", form);
  const preferred = Form.useWatch("preferredEntitlementId", form);
  const [page, setPage] = useState(1);
  const query = useCommercePage<Subscription>(`${customerPath(customerId)}/entitlements`, page);
  const [selected, setSelected] = useState<{ label: string; value: string }>();
  const options = query.data?.data.map(row => ({
    value: row.id, label: `${row.plan_name} · v${row.version} · ${lifecycleLabel(row.lifecycle_condition)} · ${row.id.slice(0, 8)}`,
  })) ?? [];
  if (preferred && !options.some(option => option.value === preferred)) {
    options.unshift(selected?.value === preferred ? selected : { value: preferred, label: "Current preferred subscription" });
  }
  return <>
    <Form.Item label="Scope" name="policyType" rules={[{ required: true }]}>
      <Select options={[{ value: "RESTRICTED", label: "Restricted" }, { value: "UNIVERSAL", label: "Universal" }]} />
    </Form.Item>
    {type === "UNIVERSAL" && <Form.Item label="Automatic switching" name="autoSwitch" valuePropName="checked"><Switch /></Form.Item>}
    <Form.Item label="Preferred subscription" name="preferredEntitlementId" rules={[{ required: type === "RESTRICTED" || !auto }]}>
      <Select allowClear options={options} loading={query.isFetching} onChange={(_, option) => {
        if (!Array.isArray(option)) setSelected(option);
      }} />
    </Form.Item>
    {query.isError && <ErrorState error={query.error} retry={() => void query.refetch()} />}
    <Pager page={page} count={query.data?.data.length ?? 0} loading={query.isFetching || query.isError}
      previous={() => setPage(page - 1)} next={() => setPage(page + 1)} />
  </>;
}
