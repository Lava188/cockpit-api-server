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

const keyName = (key: KeyRecord) => key.label || (key.package_key ? "Khóa giới hạn theo gói" :
  key.policy_type === "UNIVERSAL" ? "Khóa đa gói" : "Khóa giới hạn bổ sung");
const keyKind = (key: KeyRecord) => key.package_key ? "Khóa theo gói" : "Khóa bổ sung";
const states = recordOptions(["ACTIVE", "EXPIRED", "REVOKED", "DISABLED"]);
interface IssuedKey { apiKey: string; id: string }
const localGateway = import.meta.env.DEV && !import.meta.env.VITE_ADMIN_API_ORIGIN ? "http://127.0.0.1:3000/v1" : undefined;
const gatewayBaseUrl = import.meta.env.VITE_CUSTOMER_GATEWAY_BASE_URL || localGateway;

export function ApiKeys() {
  return <>
    <PageTitle title="Khóa API" description="Xem khóa giới hạn theo gói và quản lý khóa bổ sung của khách hàng." />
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
    <CatalogTable query={query} page={page} setPage={setPage} width={customer ? 650 : 780} empty="Không có khóa API phù hợp."
      toolbar={<>
        {!customer && <CustomerPicker value={owner} change={value => { setOwner(value); setPage(1); }} />}
        <Select aria-label="Lọc theo trạng thái khóa" className="catalog-status" placeholder="Tất cả trạng thái" allowClear value={status}
          options={states} onChange={value => { setStatus(value); setPage(1); }} />
        {customer?.active && <Button onClick={() => { setAmbiguous(false); setIssuing(true); }}>Cấp thêm khóa đa gói</Button>}
        {customer && !customer.active && <span>Hãy bật tài khoản khách hàng trước khi cấp thêm khóa.</span>}
      </>} columns={[
        { title: "Khóa", render: (_, row) => <>
          <Link to={keyLink(row.client_id, row.id)}>{keyName(row)}</Link>
          <div className="metadata">{keyKind(row)}</div>
        </> },
        ...(!customer ? [{ title: "Khách hàng", render: (_: unknown, row: KeyRecord) => <CustomerLink id={row.client_id} name={row.customer_name} /> }] : []),
        { title: "Phạm vi", dataIndex: "policy_type", render: value => value === "RESTRICTED" ? "Giới hạn theo gói" : "Đa gói" },
        { title: "Trạng thái", render: (_, row) => <State value={lifecycleLabel(row.lifecycle_condition)} /> },
        { title: "Hết hạn lúc", render: (_, row) => row.expires_at ? when(row.expires_at) : "Chưa đặt hạn" },
        { title: "Gói đăng ký ưu tiên", render: (_, row) => row.preferred_entitlement_id
          ? <Link to={subscriptionLink(row.client_id, row.preferred_entitlement_id)}>Xem gói đăng ký</Link> : "—" },
      ]} />
    {ambiguous && <Alert className="commerce-section" type="warning" showIcon
      title="Chưa xác nhận được việc cấp khóa. Hãy làm mới và kiểm tra khóa hiện có trước khi cấp khóa khác." />}
    {issuing && customer && <IssueKey customer={customer} close={() => setIssuing(false)} receive={setResult} ambiguous={() => setAmbiguous(true)} />}
    {result && <IssuedKeyDialog result={result} close={() => setResult(undefined)} />}
  </>;
}

interface IssueInput { label?: string; expiry?: string }

function IssueKey({ customer, close, receive, ambiguous }: {
  customer: Customer; close: () => void; receive: (key: IssuedKey) => void; ambiguous: () => void;
}) {
  const refresh = useCommerceRefresh();
  return <ActionDrawer<IssueInput> title="Cấp thêm khóa đa gói" action="Cấp khóa" close={close}
    submit={async ({ label, expiry }) => {
      const date = expiry ? parseOperatorTime(expiry) : null;
      if (date && (!Number.isFinite(date.getTime()) || date.getTime() <= Date.now())) throw new Error("Chọn thời điểm hết hạn trong tương lai.");
      try {
        // The plaintext result stays in this open view. A query or mutation cache never receives it.
        const issued = await api.request<IssuedKey>(`${customerPath(customer.id)}/api-keys`, {
          method: "POST", body: { label: label?.trim() || undefined, expiresAt: date?.toISOString() },
        });
        if (typeof issued?.apiKey !== "string" || !issued.apiKey || typeof issued.id !== "string") throw new Error("Không xem được kết quả cấp khóa");
        receive(issued);
      } catch (error) {
        if (error instanceof ApiError && error.statusCode >= 400 && error.statusCode < 500) throw error;
        ambiguous();
      } finally {
        void refresh();
      }
    }}>
    <p>Khóa đa gói dành cho nhu cầu nâng cao. Với gói đã mua, hãy dùng khóa giới hạn đi kèm.</p>
    <Form.Item label="Nhãn" name="label" rules={[{ max: 200 }]}>
      <Input maxLength={200} />
    </Form.Item>
    <Form.Item label="Hết hạn (không bắt buộc)" name="expiry"
      rules={[{ validator: (_, value) => !value || parseOperatorTime(value).getTime() > Date.now() ? Promise.resolve() : Promise.reject(new Error("Chọn ngày giờ hợp lệ trong tương lai.")) }]}>
      <Input type="datetime-local" />
    </Form.Item>
  </ActionDrawer>;
}

function CopyValue({ value, name }: { value: string; name: string }) {
  const { message } = App.useApp();
  const copy = async () => {
    try {
      await copyText(value);
      message.success(`${name} đã được sao chép.`);
    } catch {
      message.error("Không truy cập được bộ nhớ tạm. Hãy chọn và sao chép giá trị thủ công.");
    }
  };
  return <Space wrap><code>{value}</code><Button onClick={() => void copy()}>Sao chép {name}</Button></Space>;
}

function GatewayBaseUrl() {
  return gatewayBaseUrl ? <CopyValue name="Base URL" value={gatewayBaseUrl} /> : "Dùng điểm cuối Gateway đã cấu hình cho khách hàng";
}

function IssuedKeyDialog({ result, close }: { result: IssuedKey; close: () => void }) {
  return <Modal title="Sao chép khóa API mới" open onCancel={close} mask={{ closable: false }} footer={<Button type="primary" onClick={close}>Hoàn tất</Button>}>
    <Alert type="warning" showIcon title="Khóa API chỉ hiển thị đến khi bạn đóng cửa sổ này." />
    <RecordDetails fields={[
      ["Khóa API TNS", <CopyValue name="API key" value={result.apiKey} />],
      ["URL cơ sở Gateway", <GatewayBaseUrl />],
    ]} />
  </Modal>;
}

export function KeyDetail() {
  const { customerId = "", keyId = "" } = useParams();
  const query = useCommercePage<KeyRecord>(`${customerPath(customerId)}/api-keys`, 1, { keyId }, true, 30_000);
  if (query.isError) return <ErrorState error={query.error} retry={() => void query.refetch()} />;
  return <QueryContent query={query}>{page => page.data[0] ? <KeyRecordView key={keyId} record={page.data[0]} />
    : <p>Khóa API này không khả dụng cho khách hàng.</p>}</QueryContent>;
}

const enforcement = (record: KeyRecord) => !record.live_gateway_policy_enforced
  ? "Chức năng thực thi Gateway đang tắt. Chính sách đã được lưu."
  : record.gateway_mode === "internal" ? "Chế độ nội bộ chỉ cho phép khóa giới hạn của các phân bổ nội bộ đủ điều kiện."
    : "Gateway áp dụng chính sách này khi xét gói đăng ký thương mại đủ điều kiện.";

function KeyRecordView({ record }: { record: KeyRecord }) {
  const [editing, setEditing] = useState(false);
  const { modal, message } = App.useApp();
  const refresh = useCommerceRefresh();
  const path = `${customerPath(record.client_id)}/api-keys/${record.id}`;
  return <>
    <PageTitle title={keyName(record)} description={keyKind(record)}
      action={<Link to={`/customers/${record.client_id}?tab=keys`}>Khóa API của khách hàng</Link>} />
    <section className="surface source-panel">
      {!record.customer_active && <Alert type="warning" showIcon title="Tài khoản khách hàng đã bị tắt. Khóa này không thể xác thực." />}
      <RecordDetails fields={[
        identifierField("ID khóa", record.id),
        ["Khách hàng", <CustomerLink id={record.client_id} name={record.customer_name} />],
        identifierField("ID khách hàng", record.client_id),
        ["Trạng thái", <State value={lifecycleLabel(record.lifecycle_condition)} />],
        ["Quyền truy cập hiện tại", <EffectiveAccess customerId={record.client_id} keyId={record.id} />],
        ["Phạm vi", record.policy_type === "RESTRICTED" ? "Giới hạn trong một gói đăng ký" : "Đa gói"],
        ["Gói đăng ký ưu tiên", record.preferred_entitlement_id
          ? <Link to={subscriptionLink(record.client_id, record.preferred_entitlement_id)}>Xem gói đăng ký</Link> : "Không có"],
        identifierField("ID quyền sử dụng ưu tiên", record.preferred_entitlement_id),
        ["Tự động chuyển gói", record.auto_switch ? "Đã bật" : "Đã tắt"],
        ["Chính sách Gateway", enforcement(record)],
        ["URL cơ sở Gateway", <GatewayBaseUrl />],
        ["Ngày tạo", when(record.created_at)],
        ["Hết hạn lúc", record.expires_at ? when(record.expires_at) : "Chưa đặt hạn"],
        ["Đã thu hồi", when(record.revoked_at)],
      ]} />
      <Space wrap>
        {!record.package_key && record.lifecycle_condition === "ACTIVE" &&
          <Button onClick={() => setEditing(true)}>Sửa chính sách định tuyến</Button>}
        {record.lifecycle_condition !== "REVOKED" && <Button danger onClick={() => modal.confirm({
          title: "Thu hồi khóa API?",
          content: "Khóa sẽ ngừng xác thực vĩnh viễn. Các gói đăng ký và khóa khác của khách hàng giữ nguyên quyền truy cập.",
          okText: "Thu hồi khóa", okButtonProps: { danger: true },
          onOk: async () => {
            try {
              await api.request(`${path}/revoke`, { method: "POST", body: {} });
              await refresh();
              message.success("Đã thu hồi khóa API.");
            } catch (error) {
              message.error(errorText(error));
              throw error;
            }
          },
        })}>Thu hồi khóa API</Button>}
      </Space>
    </section>
    {editing && <PolicyEditor record={record} path={path} close={() => setEditing(false)} />}
  </>;
}

interface PolicyInput { policyType: KeyRecord["policy_type"]; autoSwitch: boolean; preferredEntitlementId?: string }

function PolicyEditor({ record, path, close }: { record: KeyRecord; path: string; close: () => void }) {
  const refresh = useCommerceRefresh();
  const { message } = App.useApp();
  return <ActionDrawer<PolicyInput> title="Sửa chính sách định tuyến" action="Lưu chính sách" close={close}
    initial={{ policyType: record.policy_type, autoSwitch: record.auto_switch, preferredEntitlementId: record.preferred_entitlement_id ?? undefined }}
    submit={async values => {
      await api.request(`${path}/policy`, { method: "PATCH", body: {
        ...values, autoSwitch: values.policyType === "UNIVERSAL" && values.autoSwitch,
        preferredEntitlementId: values.preferredEntitlementId ?? null,
      } });
      void refresh();
      message.success("Đã lưu chính sách định tuyến.");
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
    options.unshift(selected?.value === preferred ? selected : { value: preferred, label: "Gói đăng ký đang được ưu tiên" });
  }
  return <>
    <Form.Item label="Phạm vi" name="policyType" rules={[{ required: true }]}>
      <Select options={[{ value: "RESTRICTED", label: "Giới hạn theo gói" }, { value: "UNIVERSAL", label: "Đa gói" }]} />
    </Form.Item>
    {type === "UNIVERSAL" && <Form.Item label="Tự động chuyển gói" name="autoSwitch" valuePropName="checked"><Switch /></Form.Item>}
    <Form.Item label="Gói đăng ký ưu tiên" name="preferredEntitlementId" rules={[{ required: type === "RESTRICTED" || !auto }]}>
      <Select allowClear options={options} loading={query.isFetching} onChange={(_, option) => {
        if (!Array.isArray(option)) setSelected(option);
      }} />
    </Form.Item>
    {query.isError && <ErrorState error={query.error} retry={() => void query.refetch()} />}
    <Pager page={page} count={query.data?.data.length ?? 0} loading={query.isFetching || query.isError}
      previous={() => setPage(page - 1)} next={() => setPage(page + 1)} />
  </>;
}
