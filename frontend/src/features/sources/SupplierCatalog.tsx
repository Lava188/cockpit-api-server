import { useRef, useState } from "react";
import { Alert, App, Button, Checkbox, Drawer, Form, Input, InputNumber, Modal, Select, Space, Table, Tabs, Tag } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearchParams } from "react-router";
import { api, ApiError, errorText } from "../../api/client";
import { ErrorState } from "../../components/shared";
import { operatorInputTime, parseOperatorTime } from "../../time";
import { when } from "../commerce/shared";
import { sourceKey, useSourceRefresh } from "./data";
import { workerReason } from "./reasons";
import { SourceActionError, SourceNameField, SourceValidationModel } from "./Lifecycle";
import { useSupplierRequest } from "./supplierRequests";
import type { Account } from "./Procurement";

// Task 3.8: suppliers, their catalog, catalog-backed offers with priority, daily spend and manual purchases.
// Real Admin API only (/admin/procurement/catalog and friends).
interface NativePrice { currency: string; minorScale: number; unitMinor: string; priceRevision: number }
export interface CatalogItem { id: string; category: string; code: string; title: string; unitMinor: string | null; currency: string;
  minorScale: number; minQuantity: number; maxQuantity: number; available: boolean; origin: "MANUAL_ENTRY" | "CONNECTOR_SYNC";
  revision: number; lastSeenAt: string; native?: NativePrice | null }
export interface Supplier { id: string; code: string; name: string; websiteUrl: string | null; purchaseMode: "API" | "MANUAL";
  connector: string; environment: "FIXTURE" | "SANDBOX" | "LIVE"; accounts: number; lastSyncAt: string | null; items: CatalogItem[] }
export interface CatalogOffer { id: string; supplierId: string; sku: string; title: string; currency: string; minorScale: number;
  productId: string; planVersionIds: string[]; catalogItemId: string | null; approvedUnitMinor: string | null; priority: number;
  provider: string; realm: string; adapter: string; adapterVersion: number; baseUrl: string; drift: string | null;
  currentUnitMinor: string | null; approvedNative?: NativePrice | null }
interface AdapterPolicy { provider: string; realm: string; adapter: string; adapterVersion: number; baseUrl: string }
interface ProductOption { id: string; name: string; versions: { id: string; planName: string; version: number; status: string }[] }
interface Spend { day: string; currency: string; minorScale: number; timezone: string; capMinor: string; automaticMinor: string;
  manualMinor: string; totalMinor: string; heldUnchargedMinor?: string; automaticCapUsedMinor?: string; scope?: "LIVE" | "TEST" }
export interface ManualPurchase { id: string; reference: string; supplierId: string; offerId: string; quantity: number; paidMinor: string;
  currency: string; minorScale: number; unitCostMinor: string; paymentRef: string; purchasedAt: string; note: string | null;
  recordedAt: string; supplierReferencePrefix: string;
  sources: { ordinal: number; sourceId: string; status: string; name: string }[] }
export interface CatalogView { suppliers: Supplier[]; offers: CatalogOffer[]; adapterPolicies: AdapterPolicy[]; products: ProductOption[];
  spend: Spend; spendByScope?: { LIVE: Spend; TEST: Spend }; manualPurchases: ManualPurchase[]; connectors: string[] }

export const catalogKey = [sourceKey, "procurement", "catalog"];

// Minor units as text, grouped by thousands (VND 450000 -> "450.000 VND").
export function formatMoney(minor: string | null | undefined, scale: number, currency: string) {
  if (minor === null || minor === undefined) return "—";
  const value = BigInt(minor);
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(scale + 1, "0");
  const whole = (scale ? digits.slice(0, -scale) : digits).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${negative ? "-" : ""}${whole}${scale ? "," + digits.slice(-scale) : ""} ${currency}`;
}
// Major units typed by the Admin ("450000", "12,5", "12.50") to minor units; null when not exact at this scale.
export function toMinor(text: string, scale: number): string | null {
  const match = /^(\d{1,18})(?:[.,](\d+))?$/.exec(text.trim());
  if (!match) return null;
  const fraction = match[2] ?? "";
  if (fraction.length > scale) return null;
  return BigInt(match[1] + fraction.padEnd(scale, "0")).toString();
}
const modes = { API: "Qua API", MANUAL: "Mua thủ công" } as const;
const environments = { FIXTURE: "Thử nghiệm (fixture)", SANDBOX: "Sandbox", LIVE: "Bán thật" } as const;
function catalogPrice(item: CatalogItem) {
  const price = item.native ?? item;
  return formatMoney(price.unitMinor, price.minorScale, price.currency);
}
const itemLabel = (item: CatalogItem) => `${item.code} – ${item.title} – ${catalogPrice(item)}`;
const policyKey = (p: AdapterPolicy) => JSON.stringify([p.provider, p.realm, p.adapter, p.adapterVersion, p.baseUrl]);
const minorRule = (scale: () => number) => ({ validator: (_: unknown, value?: string) =>
  value && toMinor(value, scale()) !== null ? Promise.resolve() : Promise.reject(new Error("Nhập số tiền hợp lệ.")) });
const positiveVndRule = { validator: (_: unknown, value?: string) =>
  /^[1-9]\d{0,17}$/.test(toMinor(value ?? "", 0) ?? "") ? Promise.resolve()
    : Promise.reject(new Error("Nhập đơn giá VND lớn hơn 0.")) };

export function useCatalogData() {
  const revision = api.sessionRevision();
  return useQuery({
    queryKey: [...catalogKey, revision], refetchInterval: 30000,
    queryFn: ({ signal }) => api.request<CatalogView>("/admin/procurement/catalog?limit=50", { signal }),
  });
}
function useRefresh() {
  const client = useQueryClient();
  // The procurement overview shows offers and spend too.
  return () => client.invalidateQueries({ queryKey: [sourceKey, "procurement"] });
}

export function SupplierCatalog({ offerReview = 0 }: { offerReview?: number }) {
  const [params] = useSearchParams();
  const [tab, setTab] = useState(() => params.get("tab") === "manual" ? "manual" : "suppliers");
  const [openedReview, setOpenedReview] = useState(0);
  const activeTab = offerReview === openedReview ? tab : "offers";
  const query = useCatalogData();
  const sync = useCatalogSync();
  return <section id="supplier-catalog" className="surface commerce-section" aria-label="Nhà cung cấp và danh mục">
    <h2>Nhà cung cấp và danh mục</h2>
    {query.isError && <ErrorState error={query.error} retry={() => void query.refetch()} />}
    {query.data === undefined ? !query.isError && <p role="status">Đang tải…</p> : <Tabs activeKey={activeTab} onChange={next => { setOpenedReview(offerReview); setTab(next); }} items={[
      { key: "suppliers", label: "Nhà cung cấp", children: <Suppliers data={query.data} sync={sync} /> },
      { key: "catalog", label: "Danh mục", children: <Catalog data={query.data} sync={sync} /> },
      { key: "offers", label: "Gói nguồn", children: <Offers data={query.data} /> },
      { key: "manual", label: "Mua thủ công", children: <ManualPurchases data={query.data} /> },
    ]} />}
    {sync.isError && <Alert type="error" showIcon title={errorText(sync.error)} />}
  </section>;
}

// ---------------------------------------------------------------------------------------------------------------
// Suppliers
// ---------------------------------------------------------------------------------------------------------------
type SupplierAction = { kind: "create" } | { kind: "edit"; supplier: Supplier } | { kind: "account"; supplier: Supplier }
  | { kind: "item"; supplier: Supplier; item?: CatalogItem };

interface SyncSummary { items: number; added: number; priceChanged: number; unavailable: number }
function useCatalogSync() {
  const { message } = App.useApp();
  const refresh = useRefresh();
  const { request: requestSync, queued } = useSupplierRequest<"CATALOG_SYNC", SyncSummary>("CATALOG_SYNC", "sync",
    "Đã hết 2 phút chờ đồng bộ. Hãy kiểm tra tiến trình mua rồi tải lại danh mục.");
  const sync = useMutation({
    mutationFn: (id: string) => requestSync(`/admin/procurement/suppliers/${encodeURIComponent(id)}/sync`, {}),
    onSuccess: result => {
      void refresh();
      void message.success(`Đã đồng bộ ${result.items} mặt hàng: ${result.added} mới, ${result.priceChanged} đổi giá, ${result.unavailable} ngừng bán.`);
    },
  });
  return { ...sync, queued };
}

type CatalogSync = ReturnType<typeof useCatalogSync>;
function CatalogSyncButton({ sync, supplier }: { sync: CatalogSync; supplier: Supplier }) {
  const pending = sync.isPending && sync.variables === supplier.id;
  return <Button size="small" loading={pending} disabled={sync.isPending} onClick={() => sync.mutate(supplier.id)}>
    {pending && sync.queued ? "Đang đồng bộ…" : "Đồng bộ danh mục"}
  </Button>;
}

interface AutoApprovals { suppliers: { supplierId: string; enabled: boolean; since: string }[] }

// One standing confirmation per supplier: after it, bought keys that pass the live checks become sellable on their own.
function AutoApprovalCell({ supplier }: { supplier: Supplier }) {
  const { message } = App.useApp();
  const client = useQueryClient();
  const key = [...catalogKey, "auto-approvals", api.sessionRevision()];
  const query = useQuery({ queryKey: key,
    queryFn: ({ signal }) => api.request<AutoApprovals>("/admin/procurement/auto-approvals", { signal }) });
  const [open, setOpen] = useState(false);
  const [resaleAllowed, setResaleAllowed] = useState(false);
  const [independentKeys, setIndependentKeys] = useState(false);
  const save = useMutation({
    mutationFn: (enabled: boolean) => api.request(`/admin/procurement/suppliers/${encodeURIComponent(supplier.id)}/auto-approval`,
      { method: "POST", body: enabled ? { enabled, resaleAllowed, independentKeys } : { enabled } }),
    onSuccess: (_, enabled) => {
      setOpen(false);
      void client.invalidateQueries({ queryKey: key });
      void message.success(enabled ? "Đã bật tự duyệt key." : "Đã tắt tự duyệt key.");
    },
    onError: error => { void message.error(errorText(error)); },
  });
  if (supplier.purchaseMode !== "API") return "—";
  if (query.isError) return <span>Không tải được</span>;
  if (query.data === undefined) return "…";
  const rule = query.data.suppliers.find(row => row.supplierId === supplier.id);
  if (rule?.enabled) return <Space wrap>
    <Tag color="green">Đang bật từ {when(rule.since)}</Tag>
    <Button size="small" loading={save.isPending} onClick={() => save.mutate(false)}>Tắt tự duyệt</Button>
  </Space>;
  return <>
    <Button size="small" onClick={() => { setResaleAllowed(false); setIndependentKeys(false); setOpen(true); }}>Bật tự duyệt</Button>
    <Modal open={open} title={`Tự duyệt key mua từ ${supplier.name}`} okText="Bật tự duyệt" cancelText="Hủy"
      okButtonProps={{ disabled: !(resaleAllowed && independentKeys) }} confirmLoading={save.isPending}
      onOk={() => save.mutate(true)} onCancel={() => setOpen(false)}>
      <p>Từ lúc bật, key mua tự động từ nhà cung cấp này sẽ được gọi thử (trả lời và gọi công cụ kiểu Codex).
        Qua hết thì key được duyệt đứng tên bạn và có thể bán cho khách ngay. Không qua thì chờ bạn duyệt tay.</p>
      <p>Hai điều máy không tự kiểm tra được, bạn xác nhận một lần:</p>
      <Space orientation="vertical">
        <Checkbox checked={resaleAllowed} onChange={e => setResaleAllowed(e.target.checked)}>Nhà cung cấp này cho phép bán lại key</Checkbox>
        <Checkbox checked={independentKeys} onChange={e => setIndependentKeys(e.target.checked)}>Mỗi key có hạn mức riêng, không dùng chung với key khác</Checkbox>
      </Space>
      <p style={{ marginTop: 12 }}>Key đã mua trước lúc bật không bị ảnh hưởng. Bạn tắt được bất cứ lúc nào.</p>
    </Modal>
  </>;
}

function Suppliers({ data, sync }: { data: CatalogView; sync: CatalogSync }) {
  const [action, setAction] = useState<SupplierAction | null>(null);
  return <>
    <Space style={{ marginBottom: 12 }}>
      <Button type="primary" onClick={() => setAction({ kind: "create" })}>Thêm nhà cung cấp</Button>
    </Space>
    <Table size="small" rowKey="id" pagination={false} dataSource={data.suppliers} scroll={{ x: 900 }}
      locale={{ emptyText: "Chưa có nhà cung cấp. Bấm “Thêm nhà cung cấp”." }}
      columns={[
        { title: "Nhà cung cấp", render: (_, s) => <><strong>{s.name}</strong> <span>({s.code})</span>
          {s.websiteUrl && <div><a href={s.websiteUrl} target="_blank" rel="noreferrer noopener">{s.websiteUrl}</a></div>}</> },
        { title: "Hình thức mua", render: (_, s) => <Tag color={s.purchaseMode === "API" ? "blue" : "default"}>{modes[s.purchaseMode]}</Tag> },
        { title: "Môi trường", render: (_, s) => environments[s.environment] },
        { title: "Kết nối", render: (_, s) => s.purchaseMode === "MANUAL" ? "—"
          : data.connectors.includes(s.connector) ? s.connector : <Tag color="orange">{s.connector}: chưa cấu hình</Tag> },
        { title: "Mặt hàng", render: (_, s) => `${s.items.filter(i => i.available).length} đang bán / ${s.items.length}` },
        { title: "Đồng bộ gần nhất", render: (_, s) => s.purchaseMode === "API" ? (s.lastSyncAt ? when(s.lastSyncAt) : "Chưa đồng bộ") : "—" },
        { title: "Tự duyệt key", render: (_, s) => <AutoApprovalCell supplier={s} /> },
        { title: "Thao tác", render: (_, s) => <Space wrap>
          <Button size="small" onClick={() => setAction({ kind: "edit", supplier: s })}>Sửa</Button>
          {s.purchaseMode === "API" ? <>
            <Button size="small" onClick={() => setAction({ kind: "account", supplier: s })}>Thêm tài khoản</Button>
            <CatalogSyncButton sync={sync} supplier={s} />
          </> : <Button size="small" onClick={() => setAction({ kind: "item", supplier: s })}>Thêm mặt hàng</Button>}
        </Space> },
      ]} />
    {action?.kind === "create" && <SupplierForm close={() => setAction(null)} />}
    {action?.kind === "edit" && <SupplierForm supplier={action.supplier} close={() => setAction(null)} />}
    {action?.kind === "account" && <AccountForm supplier={action.supplier} close={() => setAction(null)} />}
    {action?.kind === "item" && <ItemForm supplier={action.supplier} item={action.item} close={() => setAction(null)} />}
  </>;
}

function SupplierForm({ supplier, close }: { supplier?: Supplier; close: () => void }) {
  const [form] = Form.useForm();
  const mode = Form.useWatch("purchaseMode", form);
  const refresh = useRefresh();
  const save = useMutation({
    mutationFn: (values: Record<string, unknown>) => supplier
      ? api.request(`/admin/procurement/suppliers/${supplier.id}`, { method: "POST",
        body: { name: values.name, websiteUrl: (values.websiteUrl as string)?.trim() || null } })
      : api.request("/admin/procurement/suppliers", { method: "POST", body: {
        code: values.code, name: values.name, purchaseMode: values.purchaseMode, environment: values.environment,
        ...((values.websiteUrl as string)?.trim() ? { websiteUrl: (values.websiteUrl as string).trim() } : {}),
        ...(values.purchaseMode === "API" ? { connector: values.connector } : {}) } }),
    onSuccess: () => { void refresh(); close(); },
  });
  return <Drawer open title={supplier ? "Sửa nhà cung cấp" : "Thêm nhà cung cấp"} size={480} onClose={close}
    footer={<Space><Button onClick={close}>Hủy</Button>
      <Button type="primary" loading={save.isPending} onClick={() => form.submit()}>Lưu</Button></Space>}>
    <Form form={form} layout="vertical" disabled={save.isPending} onFinish={values => save.mutate(values)}
      initialValues={supplier ? { name: supplier.name, websiteUrl: supplier.websiteUrl ?? "" } : { purchaseMode: "MANUAL", environment: "LIVE" }}>
      {save.isError && <Alert type="error" showIcon title={errorText(save.error)} />}
      {!supplier && <Form.Item name="code" label="Mã nhà cung cấp" extra="Chữ thường, số, gạch ngang. Không đổi được sau khi tạo."
        rules={[{ required: true, pattern: /^[a-z][a-z0-9_-]{0,39}$/, message: "Bắt đầu bằng chữ thường; chỉ chữ thường, số, - và _." }]}>
        <Input maxLength={40} />
      </Form.Item>}
      <Form.Item name="name" label="Tên hiển thị" rules={[{ required: true, whitespace: true }]}><Input maxLength={120} /></Form.Item>
      <Form.Item name="websiteUrl" label="Trang web" rules={[{ type: "url", message: "Nhập địa chỉ https hợp lệ." },
        { pattern: /^(|https:\/\/.*)$/, message: "Chỉ chấp nhận địa chỉ https." }]}>
        <Input maxLength={300} inputMode="url" placeholder="https://khotaikhoan.net/" />
      </Form.Item>
      {!supplier && <>
        <Form.Item name="purchaseMode" label="Hình thức mua" extra="Mua thủ công: admin tự mua rồi nhập nguồn. Qua API: hệ thống mua tự động (cần bộ kết nối).">
          <Select options={Object.entries(modes).map(([value, label]) => ({ value, label }))} />
        </Form.Item>
        {mode === "API" && <Form.Item name="connector" label="Khóa kết nối" extra="Tên bộ kết nối trong cấu hình PROCUREMENT_CONNECTORS của Backend."
          rules={[{ required: true, pattern: /^[a-z][a-z0-9_-]{0,39}$/, message: "Chữ thường, số, - và _." }]}>
          <Input maxLength={40} />
        </Form.Item>}
        <Form.Item name="environment" label="Môi trường" extra="Không đổi được sau khi tạo. Thử nghiệm chỉ cấp nguồn cho phạm vi test.">
          <Select options={Object.entries(environments).map(([value, label]) => ({ value, label }))} />
        </Form.Item>
      </>}
    </Form>
  </Drawer>;
}

function AccountForm({ supplier, close }: { supplier: Supplier; close: () => void }) {
  const [form] = Form.useForm();
  const refresh = useRefresh();
  const save = useMutation({
    mutationFn: (values: Record<string, unknown>) => api.request(`/admin/procurement/suppliers/${supplier.id}/accounts`, { method: "POST",
      body: { ...values, minorScale: Number(values.minorScale) } }),
    onSuccess: () => { void refresh(); close(); },
  });
  return <Drawer open title={`Thêm tài khoản mua hàng · ${supplier.name}`} size={480} onClose={close}
    footer={<Space><Button onClick={close}>Hủy</Button>
      <Button type="primary" loading={save.isPending} onClick={() => form.submit()}>Lưu</Button></Space>}>
    <Form form={form} layout="vertical" disabled={save.isPending} onFinish={values => save.mutate(values)}
      initialValues={{ currency: "VND", minorScale: 0 }}>
      {save.isError && <Alert type="error" showIcon title={errorText(save.error)} />}
      <p>Không nhập mật khẩu hay khóa ở đây. Thông tin đăng nhập nằm trong cấu hình bộ kết nối trên máy chủ.</p>
      {[["accountRef", "Mã tài khoản"], ["walletRef", "Mã ví nhà cung cấp"]].map(([name, label]) =>
        <Form.Item key={name} name={name} label={label} rules={[{ required: true, pattern: /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/, message: "Chỉ chữ, số và . _ : / -" }]}>
          <Input maxLength={128} />
        </Form.Item>)}
      <Form.Item name="label" label="Tên gợi nhớ" rules={[{ required: true, whitespace: true }]}><Input maxLength={120} /></Form.Item>
      <Space>
        <Form.Item name="currency" label="Tiền tệ của ví" rules={[{ required: true, pattern: /^[A-Z][A-Z0-9]{2,7}$/ }]}><Input maxLength={8} /></Form.Item>
        <Form.Item name="minorScale" label="Số chữ số thập phân" rules={[{ required: true }]}><InputNumber min={0} max={8} /></Form.Item>
      </Space>
    </Form>
  </Drawer>;
}

function ItemForm({ supplier, item, close }: { supplier: Supplier; item?: CatalogItem; close: () => void }) {
  const [form] = Form.useForm();
  const refresh = useRefresh();
  const scale = Form.useWatch("minorScale", form) ?? item?.minorScale ?? 0;
  const save = useMutation({
    mutationFn: (values: Record<string, unknown>) => api.request(`/admin/procurement/suppliers/${supplier.id}/catalog-items`, { method: "POST",
      body: { category: values.category, code: values.code, title: values.title, currency: values.currency,
        minorScale: Number(values.minorScale), unitMinor: toMinor(String(values.price), Number(values.minorScale)),
        minQuantity: Number(values.minQuantity), maxQuantity: Number(values.maxQuantity), available: values.available } }),
    onSuccess: () => { void refresh(); close(); },
  });
  const categories = [...new Set(supplier.items.map(i => i.category))];
  return <Drawer open title={`${item ? "Sửa" : "Thêm"} mặt hàng · ${supplier.name}`} size={480} onClose={close}
    footer={<Space><Button onClick={close}>Hủy</Button>
      <Button type="primary" loading={save.isPending} onClick={() => form.submit()}>Lưu</Button></Space>}>
    <Form form={form} layout="vertical" disabled={save.isPending} onFinish={values => save.mutate(values)}
      initialValues={item ? { ...item, price: formatMoney(item.unitMinor, item.minorScale, "").trim().replaceAll(".", "") }
        : { currency: "VND", minorScale: 0, minQuantity: 1, maxQuantity: 1000, available: true }}>
      {save.isError && <Alert type="error" showIcon title={errorText(save.error)} />}
      <Form.Item name="category" label="Phân loại" rules={[{ required: true, whitespace: true }]}
        extra={categories.length ? `Đang có: ${categories.join(", ")}` : "Ví dụ: ChatGPT, Claude"}>
        <Input maxLength={80} />
      </Form.Item>
      <Form.Item name="code" label="Mã mặt hàng" extra="Mã của nhà cung cấp; nhập lại mã cũ để sửa mặt hàng đó."
        rules={[{ required: true, pattern: /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/, message: "Chỉ chữ, số và . _ : / -" }]}>
        <Input maxLength={128} disabled={!!item} />
      </Form.Item>
      <Form.Item name="title" label="Tên mặt hàng" rules={[{ required: true, whitespace: true }]}><Input maxLength={160} /></Form.Item>
      <Space wrap>
        <Form.Item name="price" label="Giá mỗi đơn vị" rules={[{ required: true }, minorRule(() => Number(scale))]}><Input inputMode="decimal" /></Form.Item>
        <Form.Item name="currency" label="Tiền tệ" rules={[{ required: true, pattern: /^[A-Z][A-Z0-9]{2,7}$/ }]}><Input maxLength={8} style={{ width: 90 }} /></Form.Item>
        <Form.Item name="minorScale" label="Số lẻ" rules={[{ required: true }]}><InputNumber min={0} max={8} /></Form.Item>
      </Space>
      <Space wrap>
        <Form.Item name="minQuantity" label="Mua tối thiểu"><InputNumber min={1} max={1000} /></Form.Item>
        <Form.Item name="maxQuantity" label="Mua tối đa"><InputNumber min={1} max={1000} /></Form.Item>
        <Form.Item name="available" label="Tình trạng">
          <Select style={{ width: 140 }} options={[{ value: true, label: "Đang bán" }, { value: false, label: "Không còn bán" }]} />
        </Form.Item>
      </Space>
    </Form>
  </Drawer>;
}

// ---------------------------------------------------------------------------------------------------------------
// Catalog browser: Supplier -> category -> items
// ---------------------------------------------------------------------------------------------------------------
function Catalog({ data, sync }: { data: CatalogView; sync: CatalogSync }) {
  const [supplierId, setSupplierId] = useState<string | undefined>(data.suppliers[0]?.id);
  const [category, setCategory] = useState<string>();
  const [editing, setEditing] = useState<CatalogItem | null>(null);
  const supplier = data.suppliers.find(s => s.id === supplierId);
  const items = (supplier?.items ?? []).filter(i => !category || i.category === category);
  return <>
    <Space wrap style={{ marginBottom: 12 }}>
      <Select aria-label="Chọn nhà cung cấp" style={{ minWidth: 220 }} placeholder="Nhà cung cấp" value={supplierId}
        options={data.suppliers.map(s => ({ value: s.id, label: s.name }))} onChange={value => { setSupplierId(value); setCategory(undefined); }} />
      <Select aria-label="Chọn phân loại" style={{ minWidth: 200 }} allowClear placeholder="Tất cả phân loại" value={category}
        options={[...new Set(supplier?.items.map(i => i.category))].map(value => ({ value, label: value }))} onChange={setCategory} />
      {supplier?.purchaseMode === "API" && <CatalogSyncButton sync={sync} supplier={supplier} />}
    </Space>
    <Table size="small" rowKey="id" pagination={{ pageSize: 20 }} dataSource={items} scroll={{ x: 800 }}
      locale={{ emptyText: supplier?.purchaseMode === "API" ? "Chưa có mặt hàng. Bấm “Đồng bộ danh mục”." : "Chưa có mặt hàng." }}
      columns={[
        { title: "Phân loại", dataIndex: "category" },
        { title: "Mã", dataIndex: "code" },
        { title: "Tên", dataIndex: "title" },
        { title: "Giá", render: (_, i) => catalogPrice(i) },
        { title: "Mua mỗi lần", render: (_, i) => `${i.minQuantity}–${i.maxQuantity}` },
        { title: "Tình trạng", render: (_, i) => i.available ? <Tag color="green">Đang bán</Tag> : <Tag>Không còn bán</Tag> },
        { title: "Cập nhật", render: (_, i) => `${when(i.lastSeenAt)} · ${i.origin === "CONNECTOR_SYNC" ? "đồng bộ" : "nhập tay"}` },
        ...(supplier?.purchaseMode === "MANUAL" ? [{ title: "", render: (_: unknown, i: CatalogItem) =>
          <Button size="small" onClick={() => setEditing(i)}>Sửa</Button> }] : []),
      ]} />
    {editing && supplier && <ItemForm supplier={supplier} item={editing} close={() => setEditing(null)} />}
  </>;
}

// ---------------------------------------------------------------------------------------------------------------
// Offers: catalog item -> shop package, with priority and price approval
// ---------------------------------------------------------------------------------------------------------------
function Offers({ data }: { data: CatalogView }) {
  const [creating, setCreating] = useState(false);
  const [reapproving, setReapproving] = useState<{ offer: CatalogOffer; price: NativePrice }>();
  const [priceForm] = Form.useForm<{ vnd: string }>();
  const { modal } = App.useApp();
  const refresh = useRefresh();
  const update = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) => api.request(`/admin/procurement/offers/${id}`, { method: "POST", body }),
    onSuccess: () => void refresh(),
  });
  const suppliers = new Map(data.suppliers.map(s => [s.id, s]));
  const items = new Map(data.suppliers.flatMap(s => s.items.map(item => [item.id, item] as const)));
  const versions = new Map(data.products.flatMap(p => p.versions.map(v => [v.id, `${p.name} · ${v.planName} v${v.version}`] as const)));
  const approve = (o: CatalogOffer) => modal.confirm({
    title: "Duyệt lại giá", okText: "Duyệt giá mới", cancelText: "Hủy",
    content: `Giá đã duyệt ${formatMoney(o.approvedUnitMinor, o.minorScale, o.currency)} → giá hiện tại ${formatMoney(o.currentUnitMinor, o.minorScale, o.currency)}. Gói nguồn sẽ được dùng lại cho mua tự động.`,
    onOk: () => update.mutateAsync({ id: o.id, body: { approveCurrentPrice: true, expectedUnitMinor: o.currentUnitMinor } }),
  });
  return <>
    <p>Mỗi gói nguồn gắn một mặt hàng của nhà cung cấp với gói bán của shop. Khi hết hàng, hệ thống mua theo thứ tự ưu tiên (số nhỏ trước).</p>
    <Button type="primary" style={{ marginBottom: 12 }} onClick={() => setCreating(true)}>Tạo gói nguồn</Button>
    {update.isError && <Alert type="error" showIcon title={errorText(update.error)} />}
    <Table size="small" rowKey="id" pagination={false} dataSource={data.offers} scroll={{ x: 1000 }}
      locale={{ emptyText: "Chưa có gói nguồn." }}
      columns={[
        { title: "Ưu tiên", width: 110, render: (_, o) => <InputNumber aria-label={`Ưu tiên ${o.sku}`} size="small" min={1} max={1000}
          defaultValue={o.priority} disabled={update.isPending}
          onBlur={event => { const value = Number(event.target.value); if (Number.isInteger(value) && value !== o.priority && value >= 1 && value <= 1000)
            update.mutate({ id: o.id, body: { priority: value } }); }} /> },
        { title: "Nhà cung cấp", render: (_, o) => suppliers.get(o.supplierId)?.name ?? "—" },
        { title: "Mặt hàng", render: (_, o) => `${o.sku} – ${o.title}` },
        { title: "Gói bán", render: (_, o) => o.planVersionIds.map(id => <div key={id}>{versions.get(id) ?? id}</div>) },
        { title: "Giá đã duyệt", render: (_, o) => o.catalogItemId ? <>
          {formatMoney(o.approvedUnitMinor, o.minorScale, o.currency)}
          {o.approvedNative && <div>{formatMoney(o.approvedNative.unitMinor, o.approvedNative.minorScale, o.approvedNative.currency)}</div>}
        </> : "Đăng ký cũ" },
        { title: "Tình trạng", render: (_, o) => {
          if (!o.drift) return suppliers.get(o.supplierId)?.purchaseMode === "MANUAL"
            ? <Tag>Chỉ mua thủ công</Tag> : <Tag color="green">Dùng được</Tag>;
          const item = o.catalogItemId ? items.get(o.catalogItemId) : undefined;
          const native = item?.native;
          return <Space direction="vertical" size={2}>
            <Tag color="orange">{workerReason(o.drift).label}</Tag>
            {o.drift === "CATALOG_PRICE_CHANGED" && <>Hiện tại: {native ? catalogPrice(item)
              : formatMoney(o.currentUnitMinor, o.minorScale, o.currency)}
              <Button size="small" disabled={!native && o.currentUnitMinor === null} onClick={() => {
                if (native) {
                  update.reset();
                  setReapproving({ offer: o, price: native });
                } else approve(o);
              }}>Duyệt lại giá</Button></>}
          </Space>;
        } },
      ]} />
    {creating && <OfferForm data={data} close={() => setCreating(false)} />}
    {reapproving && <Modal open destroyOnHidden title="Duyệt lại giá" okText="Duyệt giá mới" cancelText="Hủy"
      confirmLoading={update.isPending} onCancel={() => { if (!update.isPending) setReapproving(undefined); }}
      onOk={() => priceForm.submit()}>
      <p>Giá coin hiện tại: {formatMoney(reapproving.price.unitMinor, reapproving.price.minorScale, reapproving.price.currency)}</p>
      <Form form={priceForm} preserve={false} layout="vertical"
        initialValues={{ vnd: reapproving.offer.approvedUnitMinor }}
        onFinish={({ vnd }) => update.mutate({ id: reapproving.offer.id, body: {
          approveCurrentPrice: true, approvedVndUnitMinor: toMinor(vnd, 0),
          expectedNativePriceRevision: reapproving.price.priceRevision,
        } }, { onSuccess: () => setReapproving(undefined) })}>
        {update.isError && <Alert type="error" showIcon title={errorText(update.error)} />}
        <Form.Item name="vnd" label="Đơn giá duyệt (VND)" rules={[{ required: true }, positiveVndRule]}>
          <Input inputMode="numeric" />
        </Form.Item>
      </Form>
    </Modal>}
  </>;
}

function OfferForm({ data, close }: { data: CatalogView; close: () => void }) {
  const [form] = Form.useForm();
  const supplierId = Form.useWatch("supplierId", form);
  const category = Form.useWatch("category", form);
  const itemId = Form.useWatch("catalogItemId", form);
  const productId = Form.useWatch("productId", form);
  const refresh = useRefresh();
  const supplier = data.suppliers.find(s => s.id === supplierId);
  const available = (supplier?.items ?? []).filter(i => i.available);
  const item = available.find(i => i.id === itemId);
  const product = data.products.find(p => p.id === productId);
  const noPolicies = !data.adapterPolicies.length;
  const noPlans = !data.products.some(p => p.versions.length);
  const noProductPlans = !!product && !product.versions.length;
  const blocked = noPolicies || noPlans || noProductPlans;
  const save = useMutation({
    mutationFn: (values: Record<string, unknown>) => {
      const policy = data.adapterPolicies.find(p => policyKey(p) === values.policy);
      const plans = data.products.find(p => p.id === values.productId)?.versions;
      const planIds = values.planVersionIds;
      if (!policy) throw new Error("Hãy chọn chính sách kết nối nguồn đang được bật.");
      if (!Array.isArray(planIds) || !planIds.length || planIds.some(id => !plans?.some(plan => plan.id === id)))
        throw new Error("Hãy chọn phiên bản gói bán thuộc sản phẩm đã chọn.");
      // The price shown in the drawer is the price approved: a sync that changed it meanwhile is refused.
      const chosen = data.suppliers.find(s => s.id === values.supplierId)?.items
        .find(i => i.id === values.catalogItemId && i.category === values.category && i.available);
      if (!chosen) throw new Error("Hãy chọn mặt hàng cần duyệt.");
      const price = chosen.native
        ? { approvedVndUnitMinor: toMinor(String(values.approvedVndUnitMinor), 0),
          expectedNativePriceRevision: chosen.native.priceRevision }
        : { expectedUnitMinor: chosen.unitMinor };
      return api.request("/admin/procurement/offers", { method: "POST", body: {
        catalogItemId: values.catalogItemId, productId: values.productId, planVersionIds: values.planVersionIds,
        priority: Number(values.priority), ...price, ...policy } });
    },
    onSuccess: () => { void refresh(); close(); },
  });
  // Changing an upper selection clears the ones below it, so a stale choice is never submitted.
  const clearBelow = (field: string) => {
    const order = ["supplierId", "category", "catalogItemId"];
    form.setFieldsValue(Object.fromEntries(order.slice(order.indexOf(field) + 1).map(name => [name, undefined])));
  };
  return <Drawer open title="Tạo gói nguồn" size={560} onClose={close}
    footer={<Space><Button onClick={close}>Hủy</Button>
      <Button type="primary" loading={save.isPending} disabled={blocked} onClick={() => form.submit()}>Tạo gói nguồn</Button></Space>}>
    <Form form={form} layout="vertical" disabled={save.isPending} onFinish={values => { if (!blocked) save.mutate(values); }} initialValues={{ priority: 100 }}
      onValuesChange={changes => {
        for (const field of ["supplierId", "category"]) if (field in changes) clearBelow(field);
        if ("productId" in changes) form.setFieldValue("planVersionIds", []);
      }}>
      {save.isError && <Alert type="error" showIcon title={errorText(save.error)} />}
      {noPolicies && <Alert type="warning" showIcon title="Chưa có chính sách kết nối nguồn đang bật"
        description="Liên hệ quản trị máy chủ để cấu hình và bật chính sách cho đúng địa chỉ API của nguồn sẽ nhập, rồi tải lại dữ liệu gói nguồn." />}
      {(noPlans || noProductPlans) && <Alert type="warning" showIcon
        title={noPlans ? "Chưa có phiên bản gói bán khả dụng" : "Sản phẩm đã chọn chưa có phiên bản gói bán khả dụng"}
        description={<>{noPlans ? "Thêm phiên bản gói bán cho sản phẩm đang hoạt động trong mục "
          : "Chọn sản phẩm khác hoặc thêm phiên bản cho sản phẩm này trong mục "}<Link to="/catalog/plans">Gói bán</Link>.</>} />}
      <Form.Item name="supplierId" label="Nhà cung cấp" rules={[{ required: true }]}>
        <Select options={data.suppliers.map(s => ({ value: s.id, label: `${s.name} · ${modes[s.purchaseMode]}` }))} />
      </Form.Item>
      <Form.Item name="category" label="Phân loại" rules={[{ required: true }]}>
        <Select disabled={!supplier} options={[...new Set(available.map(i => i.category))].map(value => ({ value, label: value }))} />
      </Form.Item>
      <Form.Item name="catalogItemId" label="Mặt hàng" rules={[{ required: true }]}>
        <Select disabled={!category} showSearch optionFilterProp="label"
          options={available.filter(i => i.category === category).map(i => ({ value: i.id, label: itemLabel(i) }))} />
      </Form.Item>
      <Form.Item name="productId" label="Sản phẩm của shop" rules={[{ required: true }]}>
        <Select disabled={!data.products.length} showSearch optionFilterProp="label"
          options={data.products.map(p => ({ value: p.id, label: p.name }))} />
      </Form.Item>
      <Form.Item name="planVersionIds" label="Gói bán dùng nguồn này" rules={[{ required: true, type: "array", min: 1 }]}>
        <Select mode="multiple" disabled={!product?.versions.length} options={product?.versions.map(v => ({ value: v.id,
          label: `${v.planName} v${v.version}${v.status === "DRAFT" ? " (nháp)" : ""}` }))} />
      </Form.Item>
      <Form.Item name="policy" label="Chính sách kết nối nguồn" rules={[{ required: true }]}
        extra="Nhà cung cấp nguồn và địa chỉ API đã được duyệt. Nguồn mua về phải dùng đúng địa chỉ này.">
        <Select disabled={noPolicies} options={data.adapterPolicies.map(p => ({ value: policyKey(p), label: `${p.provider} · ${p.realm} · ${p.adapter} v${p.adapterVersion} · ${p.baseUrl}` }))} />
      </Form.Item>
      <Form.Item name="priority" label="Thứ tự ưu tiên mua" extra="Số nhỏ được mua trước khi nhiều nguồn cùng phục vụ một gói.">
        <InputNumber min={1} max={1000} />
      </Form.Item>
      {item?.native && <Form.Item name="approvedVndUnitMinor" label="Đơn giá duyệt (VND)" preserve={false}
        rules={[{ required: true }, positiveVndRule]}><Input inputMode="numeric" /></Form.Item>}
      {item && <Alert type="info" showIcon title={`${item.native ? "Giá coin hiện tại" : "Giá duyệt"}: ${catalogPrice(item)}. Nếu nhà cung cấp đổi giá, gói nguồn tạm dừng mua tự động cho đến khi duyệt lại.`} />}
    </Form>
  </Drawer>;
}

// ---------------------------------------------------------------------------------------------------------------
// Daily spend and manual purchases
// ---------------------------------------------------------------------------------------------------------------
function ManualPurchases({ data }: { data: CatalogView }) {
  const [recording, setRecording] = useState(false);
  const [editingCap, setEditingCap] = useState(false);
  const [importing, setImporting] = useState<ManualPurchase | null>(null);
  const s = data.spend;
  const suppliers = new Map(data.suppliers.map(x => [x.id, x]));
  const offers = new Map(data.offers.map(o => [o.id, o]));
  const scopes = data.spendByScope ? [["Bán thật", data.spendByScope.LIVE], ["Thử nghiệm", data.spendByScope.TEST]] as const : [["", s]] as const;
  return <>
    <h3>Chi trong ngày {s.day} ({s.timezone})</h3>
    {scopes.map(([title, x]) => { const used = x.automaticCapUsedMinor ?? x.automaticMinor;
      const over = BigInt(used) >= BigInt(x.capMinor);
      return <div key={title} style={{ marginBottom: 8 }}>
        <Space wrap size="large" aria-label={`Chi trong ngày ${title}`.trim()}>
          {title && <Tag>{title}</Tag>}
          <span>Chi tự động: <strong>{formatMoney(x.automaticMinor, x.minorScale, x.currency)}</strong></span>
          <span>Chi thủ công: <strong>{formatMoney(x.manualMinor, x.minorScale, x.currency)}</strong></span>
          <span>Tổng đã chi: <strong>{formatMoney(x.totalMinor, x.minorScale, x.currency)}</strong></span>
          <span>Hạn mức chi tự động: <strong>{formatMoney(used, x.minorScale, x.currency)} / {formatMoney(x.capMinor, x.minorScale, x.currency)}</strong></span>
          {x.heldUnchargedMinor !== undefined && x.heldUnchargedMinor !== "0" &&
            <span>Đang giữ chưa trừ: {formatMoney(x.heldUnchargedMinor, x.minorScale, x.currency)}</span>}
        </Space>
        {over && <Alert type="warning" showIcon style={{ marginTop: 8 }} title={`Chi tự động hôm nay${title ? ` (${title.toLowerCase()})` : ""} đã chạm hạn mức: các lần mua tự động mới bị chặn.`} />}
      </div>; })}
    <Button size="small" onClick={() => setEditingCap(true)}>Đổi hạn mức</Button>
    <h3>Các lần mua thủ công</h3>
    <Button type="primary" style={{ marginBottom: 12 }} onClick={() => setRecording(true)}
      disabled={!data.offers.length}>Ghi nhận mua thủ công</Button>
    {!data.offers.length && <p>Hãy tạo gói nguồn trước khi ghi nhận mua thủ công.</p>}
    <Table size="small" rowKey="id" pagination={false} dataSource={data.manualPurchases} scroll={{ x: 1000 }}
      locale={{ emptyText: "Chưa có lần mua thủ công." }}
      expandable={{ rowExpandable: m => m.sources.length > 0, expandedRowRender: m => <ul>{m.sources.map(x =>
        <li key={x.sourceId}>#{x.ordinal} · <a href={`/sources/${x.sourceId}`}>{x.name}</a> · {x.status}</li>)}</ul> }}
      columns={[
        { title: "Thời điểm mua", render: (_, m) => when(m.purchasedAt) },
        { title: "Nhà cung cấp", render: (_, m) => suppliers.get(m.supplierId)?.name ?? "—" },
        { title: "Mặt hàng", render: (_, m) => { const o = offers.get(m.offerId); return o ? `${o.sku} – ${o.title}` : "—"; } },
        { title: "Số lượng", render: (_, m) => `${m.sources.length}/${m.quantity} đã nhập` },
        { title: "Đã trả", render: (_, m) => <>{formatMoney(m.paidMinor, m.minorScale, m.currency)}
          <div>≈ {formatMoney(m.unitCostMinor, m.minorScale, m.currency)} / mặt hàng</div></> },
        { title: "Mã giao dịch", render: (_, m) => <>{m.paymentRef}</> },
        { title: "", render: (_, m) => m.sources.length < m.quantity
          ? <Button size="small" onClick={() => setImporting(m)}>Kiểm tra và nhập nguồn #{m.sources.length + 1}</Button> : <Tag color="green">Đã nhập đủ</Tag> },
      ]} />
    {recording && <PurchaseForm data={data} close={() => setRecording(false)} />}
    {editingCap && <SpendForm spend={s} close={() => setEditingCap(false)} />}
    {importing && offers.get(importing.offerId) && <ImportPurchased purchase={importing} offer={offers.get(importing.offerId)!}
      close={() => setImporting(null)} />}
  </>;
}

function SpendForm({ spend, close }: { spend: Spend; close: () => void }) {
  const [value, setValue] = useState(formatMoney(spend.capMinor, spend.minorScale, "").trim().replaceAll(".", ""));
  const refresh = useRefresh();
  const minor = toMinor(value, spend.minorScale);
  const save = useMutation({
    mutationFn: (dailyCapMinor: string) => api.request("/admin/procurement/spend", { method: "POST", body: { dailyCapMinor, currency: spend.currency,
      minorScale: spend.minorScale, periodTimezone: spend.timezone } }),
    onSuccess: () => { void refresh(); close(); },
  });
  return <Modal open title="Đổi hạn mức chi mỗi ngày" okText="Lưu" cancelText="Hủy" onCancel={close} onOk={() => minor && save.mutate(minor)}
    okButtonProps={{ disabled: !minor || minor === "0", loading: save.isPending }}>
    {save.isError && <Alert type="error" showIcon title={errorText(save.error)} />}
    <Input aria-label="Hạn mức mỗi ngày" addonAfter={spend.currency} inputMode="numeric" value={value} onChange={e => setValue(e.target.value)} />
    <p>Chỉ áp dụng cho mua tự động qua API, tính chung mọi nhà cung cấp trong ngày ({spend.timezone}). Vượt hạn mức thì lần mua tự động bị chặn. Chỉ tính ví bằng {spend.currency}; ví loại tiền khác chỉ chịu trần chi của từng tài khoản. Loại tiền của hạn mức không đổi được. Mua thủ công không bị giới hạn.</p>
  </Modal>;
}

function PurchaseForm({ data, close }: { data: CatalogView; close: () => void }) {
  const [form] = Form.useForm();
  const submitting = useRef(false);
  const supplierId = Form.useWatch("supplierId", form);
  const offerId = Form.useWatch("offerId", form);
  const coin = Form.useWatch("payWithCoin", form) === "COIN";
  const refresh = useRefresh();
  const offers = data.offers.filter(o => o.supplierId === supplierId);
  const offer = data.offers.find(o => o.id === offerId);
  const supplier = data.suppliers.find(s => s.id === supplierId);
  const accountQuery = useQuery({
    queryKey: [sourceKey, "procurement", "manual-purchase-accounts", api.sessionRevision()],
    enabled: coin,
    queryFn: ({ signal }) => api.request<{ accounts: Account[] }>("/admin/procurement/overview?limit=1", { signal }),
  });
  const wallets = [...new Map((accountQuery.data?.accounts ?? []).filter(account => account.supplier === supplier?.code)
    .map(account => [account.walletId, { value: account.walletId, label: account.wallet }])).values()];
  const save = useMutation({
    mutationFn: (values: Record<string, unknown>) => {
      // The offer is resolved from the submitted values, never from a possibly stale render.
      const chosen = data.offers.find(o => o.id === values.offerId);
      if (!chosen) throw new Error("Hãy chọn gói nguồn đã mua.");
      const native = chosen.approvedNative;
      const payment = values.payWithCoin === "COIN" && native
        ? { coin: { walletId: values.walletId, nativeMinor: toMinor(String(values.paid), native.minorScale) } }
        : { paidMinor: toMinor(String(values.paid), chosen.minorScale) };
      return api.request<{ reference: string; replayed: boolean }>("/admin/procurement/manual-purchases", {
      method: "POST", body: {
        offerId: chosen.id, quantity: Number(values.quantity), currency: chosen.currency,
        ...payment, paymentRef: String(values.paymentRef).trim(),
        purchasedAt: parseOperatorTime(String(values.purchasedAt)).toISOString(),
        ...(String(values.note ?? "").trim() ? { note: String(values.note).trim() } : {}),
      } });
    },
    onSuccess: () => { void refresh(); close(); },
  });
  const now = operatorInputTime(new Date().toISOString());
  return <Drawer open title="Ghi nhận mua thủ công" size={520} onClose={save.isPending ? undefined : close}
    footer={<Space><Button onClick={close} disabled={save.isPending}>Hủy</Button>
      <Button type="primary" loading={save.isPending} onClick={() => form.submit()}>
Ghi nhận</Button></Space>}>
    <Form form={form} name="manual-purchase" layout="vertical" disabled={save.isPending} initialValues={{ quantity: 1, purchasedAt: now }}
      onFinish={values => { if (submitting.current) return; submitting.current = true;
        save.mutate(values, { onSettled: () => { submitting.current = false; } }); }}
      onValuesChange={changes => {
        if ("supplierId" in changes) form.setFieldValue("offerId", undefined);
        if ("supplierId" in changes || "offerId" in changes) form.setFieldValue("payWithCoin", undefined);
        if ("supplierId" in changes || "offerId" in changes || "payWithCoin" in changes) {
          form.setFieldsValue({ paid: undefined, walletId: undefined });
        }
      }}>
      {save.isError && <Alert type="error" showIcon title={errorText(save.error)} />}
      <Form.Item name="supplierId" label="Nhà cung cấp" rules={[{ required: true }]}>
        <Select options={data.suppliers.filter(s => data.offers.some(o => o.supplierId === s.id)).map(s => ({ value: s.id, label: s.name }))} />
      </Form.Item>
      <Form.Item name="offerId" label="Gói nguồn đã mua" rules={[{ required: true }]}>
        <Select disabled={!supplierId} options={offers.map(o => ({ value: o.id, label: `${o.sku} – ${o.title}` }))} />
      </Form.Item>
      {offer?.approvedNative && <Form.Item name="payWithCoin" label="Hình thức thanh toán" preserve={false}
        rules={[{ required: true }]}><Select options={[
          { value: "COIN", label: "Trừ ví " + offer.approvedNative.currency },
          { value: "VND", label: "Thanh toán VND" },
        ]} /></Form.Item>}
      {coin && <>
        {accountQuery.isError && <ErrorState error={accountQuery.error} retry={() => void accountQuery.refetch()} />}
        <Form.Item name="walletId" label="Ví đã bị trừ coin" preserve={false} rules={[{ required: true }]}>
          <Select options={wallets} loading={accountQuery.isFetching} />
        </Form.Item>
      </>}
      <Space wrap>
        <Form.Item name="quantity" label="Số lượng" rules={[{ required: true }]}><InputNumber min={1} max={1000} /></Form.Item>
        <Form.Item name="paid" label={coin ? "Số coin đã trả" : `Số tiền đã trả${offer ? ` (${offer.currency})` : ""}`}
          rules={[{ required: true }, minorRule(() => (coin ? offer?.approvedNative?.minorScale : offer?.minorScale) ?? 0)]}>
          <Input inputMode="decimal" disabled={!offer} /></Form.Item>
      </Space>
      <Form.Item name="paymentRef" label={coin ? "Mã đơn hoặc giao dịch coin" : "Mã giao dịch ngân hàng"} extra="Dùng để tránh ghi trùng giao dịch."
        rules={[{ required: true, whitespace: true }]}><Input maxLength={120} /></Form.Item>
      <Form.Item name="purchasedAt" label="Thời điểm mua (giờ Việt Nam)" rules={[{ required: true }]}><Input type="datetime-local" /></Form.Item>
      <Form.Item name="note" label="Ghi chú"><Input.TextArea maxLength={500} autoSize /></Form.Item>
    </Form>
  </Drawer>;
}

interface ImportValues { name: string; apiKey: string; expiry?: string; validationModel?: string }

// Imports one purchased credential through the validated Source path. The server derives the endpoint, product and
// supplier reference from the purchase and saves the Source and its link in one transaction; a repeat replays.
function ImportPurchased({ purchase, offer, close }: { purchase: ManualPurchase; offer: CatalogOffer; close: () => void }) {
  const navigate = useNavigate();
  const taken = new Set(purchase.sources.map(x => x.ordinal));
  const ordinal = Array.from({ length: purchase.quantity }, (_, i) => i + 1).find(n => !taken.has(n)) ?? purchase.quantity;
  return <ImportPurchasedSource target={{ manualPurchaseId: purchase.id }} ordinal={ordinal} title={offer.title}
    reference={purchase.reference} baseUrl={offer.baseUrl} close={close}
    onSaved={id => navigate(`/sources/${id}?tab=models`)} />;
}

export function ImportPurchasedSource({ target, ordinal, title, reference, baseUrl, blockedReason, close, onSaved }: {
  target: { manualPurchaseId: string } | { procurementJobId: string };
  ordinal: number; title: string; reference: string; baseUrl?: string; blockedReason?: string;
  close: () => void; onSaved?: (id: string) => void;
}) {
  const [form] = Form.useForm<ImportValues>();
  const [models, setModels] = useState<string[]>([]);
  const [error, setError] = useState<unknown>();
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);
  const refreshCatalog = useRefresh();
  const refreshSources = useSourceRefresh();
  async function submit(values: ImportValues) {
    if (submitting.current || blockedReason) return;
    submitting.current = true;
    setSaving(true);
    setError(undefined);
    try {
      const source = await api.request<{ status: "SAVED"; id: string } | { status: "MODEL_SELECTION_REQUIRED"; models: string[] }>(
        "/admin/sources/validate-and-save", { method: "POST", body: {
          ...target, itemOrdinal: ordinal, name: values.name, apiKey: values.apiKey,
          ...(values.validationModel && { validationModel: values.validationModel }),
          ...(values.expiry && { expiresAt: parseOperatorTime(values.expiry).toISOString() }) } });
      if (source.status === "MODEL_SELECTION_REQUIRED") { setModels(source.models); return; }
      form.setFieldValue("apiKey", "");
      void refreshCatalog();
      void refreshSources();
      close();
      onSaved?.(source.id);
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === "source_validation_model_missing") {
        setModels([]);
        form.setFieldValue("validationModel", undefined);
      }
      setError(failure);
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }
  return <Drawer open title={`Nhập nguồn #${ordinal} · ${title}`} size={500} onClose={saving ? undefined : close} closable={!saving}
    footer={<Space><Button onClick={close} disabled={saving}>Hủy</Button>
      <Button type="primary" loading={saving} disabled={!!blockedReason} onClick={() => form.submit()}>Kiểm tra và lưu nguồn</Button></Space>}>
    <Form form={form} layout="vertical" disabled={saving || !!blockedReason} onFinish={submit} initialValues={{ name: `${title} · ${reference} #${ordinal}` }}
      onValuesChange={changes => { if ("apiKey" in changes) { setModels([]); form.setFieldValue("validationModel", undefined); } }}>
      {error ? <SourceActionError error={error} close={close} /> : null}
      {blockedReason && <Alert type="warning" showIcon title={blockedReason} />}
      <Alert type="info" showIcon title={`Lần mua ${reference}, mặt hàng #${ordinal}. ${baseUrl ? `Địa chỉ API: ${baseUrl}. ` : ""}Nguồn được lưu và gắn vào lần mua sau khi kiểm thử thành công.`} />
      <SourceNameField />
      <Form.Item name="apiKey" label="Khóa API nhận từ nhà cung cấp" rules={[{ required: true }]}>
        <Input type="password" autoComplete="new-password" maxLength={8192} />
      </Form.Item>
      <SourceValidationModel models={models} />
      <Form.Item name="expiry" label="Hiệu lực khai báo"><Input type="datetime-local" /></Form.Item>
    </Form>
  </Drawer>;
}
