import { useEffect, useRef, useState } from "react";
import { Alert, App, Button, DatePicker, Form, Input, InputNumber, Modal, Select, Space, Table, Tag } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import dayjs, { type Dayjs } from "dayjs";
import { ApiError, api, errorText } from "../../api/client";
import { ErrorState } from "../../components/shared";
import { QueryContent } from "../catalog/shared";
import { RecordDetails, when } from "../commerce/shared";
import { sourceKey } from "./data";

// Task 3.7 procurement view. Real Admin API only (/admin/procurement/*); no client-side data.
interface Usage { exposure: number; buyerExposure: number; periodTotal: number; unsoldUnits: number }
interface Account {
  id: string; supplier: string; supplierName: string; environment: string; account: string; label: string;
  walletId: string; wallet: string; currency: string; minorScale: number;
  policy: null | { id: string; revision: number; blocked: string | null; maxPerPurchaseMinor: string; maxPeriodTotalMinor: string;
    maxExposureMinor: string; maxBuyerExposureMinor: string; maxUnsoldUnits: number; maxConcurrency: number;
    maxBatchQuantity: number; buyerDemandEnabled: boolean; periodTimezone: string; validUntil: string; offerIds: string[]; usage: Usage };
  balance: null | { availableMinor: string; observedAt: string; reflectedReferences: number };
}
interface Offer { id: string; supplier: string; sku: string; title: string; currency: string; minorScale: number;
  versions: { planVersionId: string; planName: string; version: number; stock: number | null;
    scope?: "SYNTHETIC_FIXTURE" | "PUBLIC"; byOrigin?: { manual: number; external: number } | null }[] | null }
interface Job {
  id: string; intentId: string; kind: "BUYER_DEMAND" | "ADMIN_BATCH"; intentState: string; reference: string; correlationId: string;
  state: string; supplier: string; account: string; sku: string; quantity: number; maxTotalMinor: string; currency: string;
  chargedMinor: string | null; overrun: boolean; reviewRequired: boolean; attempt: number; lookupAttempts: number;
  nextAttemptAt: string; leaseOwner: string | null; leaseExpiresAt: string | null; fencing: number; deadlineAt: string;
  lastReason: string | null; supplierOrderId: string | null; createdAt: string; ageSeconds: number;
  buyer: null | { botId: string; buyerId: string; planVersionId: string; checkoutId: string | null };
  hold: null | { state: string; amountMinor: string; actualMinor: string | null };
  items: { total: number; pending: number; ready: number; importedNotAllocated: number; quarantined: number; duplicate: number; failed: number; missing: number };
}
interface Overview {
  controls: { stopNewPurchases: boolean; emergencyConnectionStop: boolean; reason: string | null; updatedAt: string };
  workers: { workerId: string; pid: number; host: string; version: string; state: string; beatAt: string; ageSeconds: number }[];
  accounts: Account[]; offers: Offer[]; jobs: Job[]; heartbeatStaleSeconds: number; connectors: string[];
  // Global import watermark across every job (R2-08), not only the jobs on this page.
  importWatermark: string;
}
interface Quote { id: string; accountId: string; offerId: string; quantity: number; unitMinor: string; feeMinor: string;
  discountMinor: string; totalMinor: string; currency: string; supplierQuoteRef: string; expiresAt: string; validitySeconds?: number | null }
interface Selection { accountId: string; offerId: string; quantity: number }
interface JobDetail { items: { ordinal: number; state: string; supplierItemId: string | null; sourceId: string | null;
  validUntil: string | null; reason: string | null; sold: boolean | null }[]; excessDeliveries: number;
  observations: { kind: string; worker: string; fencing: number; leaseCurrent: boolean; recordedAt: string }[] }

const states: Record<string, string> = {
  REQUESTED: "Đã yêu cầu", BUDGET_HELD: "Đã giữ ngân sách", DISPATCH_PREPARED: "Chuẩn bị gửi", DISPATCHED: "Đã gửi",
  PENDING: "Đang chờ giao", UNKNOWN: "Chưa rõ kết quả", RECEIVED: "Đã nhận một phần", ELIGIBLE: "Đủ điều kiện bán",
  QUARANTINED: "Cách ly", REJECTED_FINAL: "Bị từ chối", CLOSED: "Đã đóng", CANCELLED: "Đã hủy",
  RECONCILE_REVIEW: "Dừng đối soát tự động, chờ rà soát",
  HELD: "Đang giữ", SETTLED: "Đã quyết toán", RELEASED: "Đã giải phóng", READY: "Sẵn sàng", DUPLICATE: "Trùng",
  FAILED: "Lỗi", MISSING: "Không giao", RUNNING: "Đang chạy", STOPPING: "Đang dừng", STOPPED: "Đã dừng",
};
const stateLabel = (value: string) => states[value] ?? value;
const money = (minor: string | number | null | undefined, scale: number, currency: string) => {
  if (minor === null || minor === undefined) return "—";
  const value = BigInt(String(minor));
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(scale + 1, "0");
  const whole = scale ? digits.slice(0, -scale) : digits;
  return `${negative ? "-" : ""}${whole}${scale ? "." + digits.slice(-scale) : ""} ${currency}`;
};
const key = [sourceKey, "procurement"];

export function Procurement() {
  const client = useQueryClient();
  const revision = api.sessionRevision();
  const query = useQuery({
    queryKey: [...key, revision],
    refetchInterval: 10000,
    queryFn: ({ signal }) => api.request<Overview>("/admin/procurement/overview?limit=50", { signal }),
  });
  const refresh = () => client.invalidateQueries({ queryKey: [...key, revision] });
  // QA-08/R2-08: when the worker imports anything (any job, on or off this page), refresh the Source inventory.
  const imported = query.data?.importWatermark;
  useEffect(() => {
    if (imported !== undefined) void client.invalidateQueries({ queryKey: [sourceKey],
      predicate: q => q.queryKey[1] !== "procurement" });
  }, [imported, client]);
  return <section className="surface commerce-section" aria-label="Mua nguồn từ nhà cung cấp">
    <h2>Mua nguồn từ nhà cung cấp</h2>
    {/* QA2-03: heartbeat, controls and jobs are operational state. When the overview cannot be refreshed the
        old values are not shown under the error, so nobody mistakes them for the current state. */}
    {query.isError ? <>
      <ErrorState error={query.error} retry={() => void query.refetch()} />
      <p role="status">Trạng thái worker, điều khiển và job được ẩn cho đến khi tải lại thành công
        {query.dataUpdatedAt ? ` (lần cập nhật thành công cuối: ${when(new Date(query.dataUpdatedAt).toISOString())})` : ""}.</p>
    </> : query.data === undefined ? <p role="status">Đang tải…</p> : <>
      <Controls data={query.data} refresh={refresh} />
      <Workers data={query.data} />
      <Accounts data={query.data} />
    </>}
    {/* R3-01: the batch confirmation session (selection, quote ID, max total, batch expiry and the outcome of the
        confirmation request) outlives a failed overview refresh. The form stays mounted in the same tree slot and is
        locked while the overview is unavailable, so a confirmation whose response was lost can be retried with the
        same quote ID (the Backend deduplicates per quote) once the overview is back. */}
    {query.data !== undefined && <BatchForm data={query.data} refresh={refresh} unavailable={query.isError} />}
    {!query.isError && query.data !== undefined && <Jobs data={query.data} refresh={refresh} />}
  </section>;
}

function Controls({ data, refresh }: { data: Overview; refresh: () => void }) {
  const { message } = App.useApp();
  const [target, setTarget] = useState<null | { stopNewPurchases: boolean; emergencyConnectionStop: boolean }>(null);
  const [reason, setReason] = useState("");
  const mutation = useMutation({
    mutationFn: () => api.request("/admin/procurement/controls", { method: "POST", body: { ...target, reason } }),
    onSuccess: () => { setTarget(null); setReason(""); refresh(); void message.success("Đã cập nhật điều khiển mua nguồn."); },
  });
  const c = data.controls;
  return <>
    <RecordDetails fields={[
      ["Mua mới", c.emergencyConnectionStop ? <Tag color="red">Đã dừng mua mới</Tag>
        : c.stopNewPurchases ? <Tag color="red">Đã dừng mua mới (vẫn đối soát)</Tag> : <Tag color="green">Cho phép</Tag>],
      ["Kết nối nhà cung cấp", c.emergencyConnectionStop
        ? <Tag color="red">Dừng khẩn cấp: không gọi nhà cung cấp, đối soát cũng đã dừng</Tag> : <Tag>Bình thường</Tag>],
      ["Lý do gần nhất", c.reason ?? "—"],
      ["Cập nhật", when(c.updatedAt)],
      ["Connector đã cấu hình trên Backend", data.connectors.length ? data.connectors.join(", ") : "Chưa cấu hình (không lấy được báo giá)"],
    ]} />
    <Space wrap>
      <Button onClick={() => setTarget({ stopNewPurchases: !c.stopNewPurchases, emergencyConnectionStop: false })}>
        {c.stopNewPurchases ? "Cho phép mua mới" : "Dừng mua mới"}</Button>
      <Button danger onClick={() => setTarget({ stopNewPurchases: true, emergencyConnectionStop: !c.emergencyConnectionStop })}>
        {c.emergencyConnectionStop ? "Gỡ dừng khẩn cấp" : "Dừng khẩn cấp kết nối"}</Button>
    </Space>
    <Modal open={!!target} title="Xác nhận thay đổi điều khiển" okText="Xác nhận" cancelText="Hủy"
      okButtonProps={{ disabled: !reason.trim(), loading: mutation.isPending }} onOk={() => mutation.mutate()} onCancel={() => setTarget(null)}>
      {mutation.isError && <Alert type="error" showIcon message={errorText(mutation.error)} />}
      <Input.TextArea aria-label="Lý do" placeholder="Lý do (bắt buộc, được ghi nhật ký)" maxLength={200} value={reason}
        onChange={event => setReason(event.target.value)} />
    </Modal>
  </>;
}

function Workers({ data }: { data: Overview }) {
  const live = data.workers.some(w => w.state === "RUNNING" && w.ageSeconds <= data.heartbeatStaleSeconds);
  return <>
    <h3>Worker mua nguồn</h3>
    {!live && <Alert type="warning" showIcon message={`Không có worker nào gửi heartbeat trong ${data.heartbeatStaleSeconds} giây gần nhất. Lô và yêu cầu sẽ chờ đến khi worker chạy.`} />}
    <Table size="small" rowKey="workerId" pagination={false} dataSource={data.workers} locale={{ emptyText: "Chưa có worker nào đăng ký." }}
      columns={[
        { title: "Worker", dataIndex: "workerId" },
        { title: "Trạng thái", render: (_, w) => w.state === "RUNNING" && w.ageSeconds > data.heartbeatStaleSeconds
          ? <Tag color="orange">Mất heartbeat</Tag> : stateLabel(w.state) },
        { title: "Heartbeat", render: (_, w) => `${when(w.beatAt)} (${w.ageSeconds}s)` },
        { title: "Phiên bản", dataIndex: "version" },
      ]} />
  </>;
}

function Accounts({ data }: { data: Overview }) {
  return <>
    <h3>Tài khoản, ví và chính sách</h3>
    <Table size="small" rowKey="id" pagination={false} dataSource={data.accounts} scroll={{ x: 900 }}
      locale={{ emptyText: "Chưa đăng ký nhà cung cấp (lệnh Owner procurement-register)." }}
      columns={[
        { title: "Nhà cung cấp", render: (_, a) => `${a.supplierName} · ${a.environment}` },
        { title: "Tài khoản / ví", render: (_, a) => `${a.account} / ${a.wallet}` },
        { title: "Chính sách", render: (_, a) => a.policy ? `Bản ${a.policy.revision}${a.policy.blocked ? " · " + a.policy.blocked : ""}` : "Chưa duyệt" },
        { title: "Exposure / trần", render: (_, a) => a.policy ? `${money(a.policy.usage.exposure, a.minorScale, a.currency)} / ${money(a.policy.maxExposureMinor, a.minorScale, a.currency)}` : "—" },
        { title: "Trong kỳ / trần", render: (_, a) => a.policy ? `${money(a.policy.usage.periodTotal, a.minorScale, a.currency)} / ${money(a.policy.maxPeriodTotalMinor, a.minorScale, a.currency)}` : "—" },
        { title: "Chưa bán / trần", render: (_, a) => a.policy ? `${a.policy.usage.unsoldUnits} / ${a.policy.maxUnsoldUnits}` : "—" },
        { title: "Số dư (nhà cung cấp)", render: (_, a) => a.balance ? `${money(a.balance.availableMinor, a.minorScale, a.currency)} · ${when(a.balance.observedAt)}` : "Chưa đọc" },
      ]} />
    <h3>Mặt hàng và tồn kho sẵn bán (theo hạn mức chuẩn)</h3>
    <p>Phạm vi “thử nghiệm” chỉ tính nguồn tổng hợp cho realm test; phạm vi “công khai” là tồn kho bán thật.</p>
    <Table size="small" rowKey="id" pagination={false} dataSource={data.offers}
      columns={[
        { title: "SKU", render: (_, o) => `${o.sku} · ${o.title}` },
        { title: "Nhà cung cấp", dataIndex: "supplier" },
        { title: "Gói và số lượng sẵn bán", render: (_, o) => (o.versions ?? []).map(v =>
          <div key={v.planVersionId}>{v.planName} v{v.version}: {v.stock ?? "không khả dụng"}
            {v.byOrigin && ` (thủ công ${v.byOrigin.manual} · mua ngoài ${v.byOrigin.external})`}
            {v.scope && <Tag style={{ marginLeft: 8 }}>{v.scope === "PUBLIC" ? "Công khai" : "Thử nghiệm"}</Tag>}</div>) },
      ]} />
  </>;
}

// R1-13/QA-06/QA-07: the confirmation is bound to the quote of the selection shown, a late quote for an older
// selection is discarded, an expired quote cannot be confirmed, and the batch expiry survives a confirmation.
const sameSelection = (a: Selection | null, b: Partial<Selection> | null | undefined) =>
  !!a && !!b && a.accountId === b.accountId && a.offerId === b.offerId && a.quantity === b.quantity;

// R3-01: whether a failed confirmation may still have been accepted (no response, transport loss, server error).
// Such an outcome is retried with the same quote ID; a definitive refusal is not.
const uncertain = (error: unknown) => error instanceof ApiError && (error.statusCode === 0 || error.statusCode >= 500);

export function BatchForm({ data, refresh, unavailable = false }: { data: Overview; refresh: () => void; unavailable?: boolean }) {
  const { message } = App.useApp();
  const [selectForm] = Form.useForm<Selection>();
  const [confirmForm] = Form.useForm<{ maxTotal: string; expiresAt: Dayjs }>();
  const [quote, setQuote] = useState<Quote | null>(null);
  const [created, setCreated] = useState<null | { reference: string; replayed: boolean; jobState?: string }>(null);
  // R3-02: each quote request gets an attempt number; only the latest attempt may update the form.
  const quoteAttempt = useRef(0);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const accountId = Form.useWatch("accountId", selectForm);
  const offerId = Form.useWatch("offerId", selectForm);
  const quantity = Form.useWatch("quantity", selectForm);
  const current: Partial<Selection> = { accountId, offerId, quantity };
  const account = data.accounts.find(a => a.id === accountId);
  const offers = data.offers.filter(o => !account || account.policy?.offerIds.includes(o.id));
  const shown = quote && sameSelection(quote, current) ? quote : null;
  const expired = !!shown && new Date(shown.expiresAt).getTime() <= now;
  const quoting = useMutation({
    mutationFn: (values: Selection) => api.request<Quote>("/admin/procurement/quotes", { method: "POST", body: values }),
    // QA2-02: a new quote request replaces the previous quote; a failed or hanging request never leaves the
    // old (possibly expired) quote on screen.
    onMutate: () => { setQuote(null); setCreated(null); creating.reset(); return { attempt: ++quoteAttempt.current }; },
    onSuccess: (result, values, context) => {
      // Drop a response of a superseded request, even for the same selection (R3-02), and a response for a
      // selection the Admin has already changed.
      if (context?.attempt !== quoteAttempt.current) return;
      if (!sameSelection(values, selectForm.getFieldsValue())) return;
      setQuote({ ...result, ...values });
      confirmForm.setFieldValue("maxTotal", result.totalMinor);
    },
  });
  const creating = useMutation({
    mutationFn: (bound: Quote) => {
      const values = confirmForm.getFieldsValue();
      return api.request<{ reference: string; replayed?: boolean; jobState?: string }>("/admin/procurement/batches", { method: "POST", body: {
        quoteId: bound.id, quantity: bound.quantity, maxTotalMinor: String(values.maxTotal), currency: bound.currency,
        expiresAt: values.expiresAt.toISOString() } });
    },
    onSuccess: result => {
      setQuote(null);
      setCreated({ reference: result.reference, replayed: !!result.replayed, jobState: result.jobState });
      confirmForm.setFieldValue("maxTotal", undefined);
      refresh();
      void message.success(result.replayed ? `Lô ${result.reference} đã tồn tại (${stateLabel(result.jobState ?? "")}).`
        : `Đã tạo lô ${result.reference}.`);
    },
  });
  // QA2-02: refusals tied to the previous controls (for example "purchases stopped") are cleared when they change.
  // R3-02: only failed requests are reset; a pending quote or confirmation keeps its state. R3-01: a confirmation
  // whose outcome is uncertain keeps its error so that it is retried with the same quote.
  const { reset: resetCreating } = creating;
  const { reset: resetQuoting } = quoting;
  const failures = useRef({ quoting: false, creating: false });
  failures.current = { quoting: quoting.isError, creating: creating.isError && !uncertain(creating.error) };
  const controlsVersion = `${data.controls.stopNewPurchases}:${data.controls.emergencyConnectionStop}:${data.controls.updatedAt}`;
  useEffect(() => {
    if (failures.current.creating) resetCreating();
    if (failures.current.quoting) resetQuoting();
  }, [controlsVersion, resetCreating, resetQuoting]);
  const scale = account?.minorScale ?? 0;
  const offer = data.offers.find(o => o.id === shown?.offerId);
  return <>
    <h3>Tạo lô mua hữu hạn</h3>
    {unavailable && <Alert type="warning" showIcon message="Tạm khóa lấy báo giá và xác nhận lô cho đến khi tải lại trạng thái thành công. Báo giá và kết quả xác nhận đang có được giữ lại." />}
    {created && <Alert type="success" showIcon message={created.replayed
      ? `Lô ${created.reference} đã tồn tại (${stateLabel(created.jobState ?? "")}).` : `Đã tạo lô ${created.reference}.`} />}
    <Form form={selectForm} layout="inline" initialValues={{ quantity: 1 }} disabled={unavailable}
      onFinish={values => !unavailable && quoting.mutate({ accountId: values.accountId, offerId: values.offerId, quantity: values.quantity })}>
      <Form.Item name="accountId" label="Tài khoản" rules={[{ required: true }]}>
        <Select style={{ minWidth: 200 }} options={data.accounts.map(a => ({ value: a.id, label: `${a.supplier} · ${a.account}` }))} />
      </Form.Item>
      <Form.Item name="offerId" label="SKU" rules={[{ required: true }]}>
        <Select style={{ minWidth: 200 }} options={offers.map(o => ({ value: o.id, label: o.sku }))} />
      </Form.Item>
      <Form.Item name="quantity" label="Số lượng" rules={[{ required: true }]}>
        <InputNumber min={1} max={account?.policy?.maxBatchQuantity ?? 1000} precision={0} />
      </Form.Item>
      <Button htmlType="submit" disabled={unavailable} loading={quoting.isPending}>Lấy báo giá</Button>
    </Form>
    {quoting.isError && <Alert type="error" showIcon message={errorText(quoting.error)} />}
    {shown && <>
      <RecordDetails fields={[
        ["Lô cho", `${account ? `${account.supplier} · ${account.account}` : shown.accountId} · ${offer?.sku ?? shown.offerId} · ${shown.quantity} đơn vị`],
        ["Báo giá", `${shown.quantity} × ${money(shown.unitMinor, scale, shown.currency)} + phí ${money(shown.feeMinor, scale, shown.currency)} − giảm ${money(shown.discountMinor, scale, shown.currency)}`],
        ["Tổng", money(shown.totalMinor, scale, shown.currency)],
        ["Thời hạn nguồn", shown.validitySeconds ? `${Math.floor(shown.validitySeconds / 86400)} ngày ${Math.floor(shown.validitySeconds % 86400 / 3600)} giờ`
          : "Nhà cung cấp chưa công bố"],
        ["Hết hạn báo giá", when(shown.expiresAt)],
      ]} />
      {expired && <Alert type="warning" showIcon message="Báo giá đã hết hạn. Hãy lấy báo giá mới trước khi xác nhận lô." />}
    </>}
    {/* QA2-01: rendered only with a quote; the `hidden` attribute loses to the inline-form CSS. */}
    {shown && <Form form={confirmForm} layout="inline" initialValues={{ expiresAt: dayjs().add(1, "hour") }} disabled={unavailable}
      onFinish={() => !expired && !unavailable && creating.mutate(shown)}>
      <Form.Item name="maxTotal" label={`Tổng tối đa (đơn vị nhỏ, ${shown?.currency ?? ""})`} rules={[{ required: true, pattern: /^[1-9][0-9]{0,17}$/ }]}>
        <Input style={{ width: 160 }} />
      </Form.Item>
      <Form.Item name="expiresAt" label="Hạn lô" rules={[{ required: true }]}>
        <DatePicker showTime />
      </Form.Item>
      <Button type="primary" htmlType="submit" disabled={expired || unavailable} loading={creating.isPending}>Xác nhận lô</Button>
    </Form>}
    {shown && creating.isError && <Alert type="error" showIcon message={errorText(creating.error)}
      description={uncertain(creating.error) ? `Chưa rõ Backend đã nhận xác nhận hay chưa. Xác nhận lại dùng cùng báo giá ${shown.id}; Backend không tạo lô thứ hai cho cùng báo giá.` : undefined} />}
  </>;
}

function Jobs({ data, refresh }: { data: Overview; refresh: () => void }) {
  const scale = (job: Job) => data.accounts.find(a => a.supplier === job.supplier && a.account === job.account)?.minorScale ?? 0;
  const cancel = useMutation({
    mutationFn: (id: string) => api.request(`/admin/procurement/jobs/${id}/cancel`, { method: "POST", body: {} }),
    onSuccess: refresh,
  });
  return <>
    <h3>Lô, yêu cầu Buyer và job</h3>
    {cancel.isError && <Alert type="error" showIcon message={errorText(cancel.error)} />}
    <Table size="small" rowKey="id" dataSource={data.jobs} pagination={false} scroll={{ x: 1200 }}
      locale={{ emptyText: "Chưa có lô hoặc yêu cầu chuẩn bị nguồn." }}
      expandable={{ expandedRowRender: job => <JobItems id={job.id} /> }}
      columns={[
        { title: "Tham chiếu", render: (_, j) => <><code>{j.reference}</code><div>{j.kind === "ADMIN_BATCH" ? "Lô Admin" : `Buyer ${j.buyer?.buyerId}`}</div></> },
        { title: "Trạng thái", render: (_, j) => <>{stateLabel(j.state)}{j.reviewRequired && <Tag color="orange">Cần rà soát</Tag>}
          {j.overrun && <Tag color="red">Vượt trần</Tag>}<div>{waiting(j, data.controls) ?? j.lastReason ?? ""}</div></> },
        { title: "SKU × SL", render: (_, j) => `${j.sku} × ${j.quantity}` },
        { title: "Item (lịch sử nhập)", render: (_, j) => `${j.items.ready} đã nhập (${j.items.importedNotAllocated} chưa phân bổ) · ${j.items.pending} chờ · ${j.items.failed + j.items.quarantined + j.items.duplicate + j.items.missing} khác` },
        { title: "Giữ ngân sách", render: (_, j) => j.hold ? `${stateLabel(j.hold.state)} ${money(j.hold.actualMinor ?? j.hold.amountMinor, scale(j), j.currency)}` : "—" },
        { title: "Lease / fencing", render: (_, j) => j.leaseOwner ? `${j.leaseOwner} · #${j.fencing} · ${when(j.leaseExpiresAt)}` : `#${j.fencing}` },
        { title: "Lượt", render: (_, j) => `gửi ${j.attempt} · tra ${j.lookupAttempts}` },
        { title: "Tạo", render: (_, j) => when(j.createdAt) },
        { title: "", render: (_, j) => j.state === "BUDGET_HELD" && !j.leaseOwner
          ? <Button size="small" onClick={() => cancel.mutate(j.id)} loading={cancel.isPending}>Hủy</Button> : null },
      ]} />
  </>;
}

// QA-10: say why a job that has not reached the supplier is waiting.
function waiting(job: Job, controls: Overview["controls"]) {
  if (job.state !== "BUDGET_HELD") return null;
  if (controls.emergencyConnectionStop) return "Đang chờ: dừng khẩn cấp kết nối";
  if (controls.stopNewPurchases) return "Đang chờ: đã dừng mua mới";
  return null;
}

function JobItems({ id }: { id: string }) {
  const query = useQuery({
    queryKey: [...key, api.sessionRevision(), "job", id],
    queryFn: ({ signal }) => api.request<JobDetail>(`/admin/procurement/jobs/${id}`, { signal }),
  });
  return <QueryContent query={query}>{detail => <>
    {detail.excessDeliveries > 0 && <Alert type="warning" showIcon message={`${detail.excessDeliveries} tài nguyên giao vượt số lượng đặt, được giữ trong hộp nhận và không nhập kho.`} />}
    <Table size="small" rowKey="ordinal" pagination={false} dataSource={detail.items} columns={[
      { title: "#", dataIndex: "ordinal" },
      { title: "Trạng thái", render: (_, i) => stateLabel(i.state) + (i.sold ? " · đã bán" : "") },
      { title: "Mã item nhà cung cấp", render: (_, i) => i.supplierItemId ?? "—" },
      { title: "Nguồn", render: (_, i) => i.sourceId ? <a href={`/sources/${i.sourceId}`}>{i.sourceId.slice(0, 8)}</a> : "—" },
      { title: "Hiệu lực đến", render: (_, i) => when(i.validUntil) },
      { title: "Lý do", render: (_, i) => i.reason ?? "" },
    ]} />
  </>}</QueryContent>;
}
