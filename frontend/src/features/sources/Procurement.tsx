import { useEffect, useRef, useState } from "react";
import { Alert, App, Button, DatePicker, Drawer, Form, Input, InputNumber, Modal, Select, Space, Table, Tag } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import dayjs, { type Dayjs } from "dayjs";
import { ApiError, api, errorText } from "../../api/client";
import { ErrorState } from "../../components/shared";
import { QueryContent } from "../catalog/shared";
import { RecordDetails, when } from "../commerce/shared";
import { sourceKey } from "./data";
import { batchSession } from "./batchSession";
import { PolicyActions } from "./ProcurementPolicy";
import { safeReasonCode, workerReason } from "./reasons";
import { formatMoney } from "./SupplierCatalog";
import { useSupplierRequest } from "./supplierRequests";
import { ResolutionCoin } from "./ResolutionCoin";
import { resolutionKey, resolutionPath, type ResolutionDetail } from "./resolutionData";

// Task 3.7 procurement view. Real Admin API only (/admin/procurement/*); no client-side data.
interface Usage { exposure: number; buyerExposure: number; periodTotal: number; unsoldUnits: number }
export interface Account {
  id: string; supplier: string; supplierName: string; environment: string; account: string; label: string;
  walletId: string; wallet: string; currency: string; minorScale: number;
  policy: null | { id: string; revision: number; blocked: string | null; maxPerPurchaseMinor: string; maxPeriodTotalMinor: string;
    maxExposureMinor: string; maxBuyerExposureMinor: string; maxUnsoldUnits: number; maxConcurrency: number;
    maxBatchQuantity: number; buyerDemandEnabled: boolean; periodTimezone: string; validUntil: string; offerIds: string[]; usage: Usage };
  balance: null | { availableMinor: string; observedAt: string; reflectedReferences: number };
}
export interface Offer { id: string; supplier: string; sku: string; title: string; currency: string; minorScale: number;
  versions: { planVersionId: string; planName: string; version: number; stock: number | null;
    scope?: "SYNTHETIC_FIXTURE" | "PUBLIC"; byOrigin?: { manual: number; external: number } | null }[] | null }
interface Job {
  id: string; intentId: string; kind: "BUYER_DEMAND" | "ADMIN_BATCH"; intentState: string; reference: string; correlationId: string;
  state: string; supplier: string; account: string; sku: string; quantity: number; maxTotalMinor: string; currency: string;
  chargedMinor: string | null; overrun: boolean; reviewRequired: boolean; attempt: number; lookupAttempts: number;
  nextAttemptAt: string; leaseOwner: string | null; leaseExpiresAt: string | null; fencing: number; deadlineAt: string;
  lastReason: string | null; supplierOrderId: string | null; createdAt: string; updatedAt: string; ageSeconds: number;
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
  // B03 (R5): Source re-verification status, read-only.
  rechecks?: Rechecks;
}
interface RecheckResult { outcome: "RENEWED" | "FAILED" | "UNKNOWN"; reason: string | null; recordedAt: string; renewedUntil: string | null }
interface Rechecks {
  settings: { revision: number; enabled: boolean; leadSeconds: number; leadPercent: number; minIntervalSeconds: number; retrySeconds: number; minPauseSeconds?: number };
  sources: { sourceId: string; name: string; sourceType: string; status: string; supplier: string; environment: string; reference: string;
    origin: string; renewable: boolean; healthy: boolean; evidenceUntil: string | null; nextCheckAt: string | null; nextClaimAt?: string | null; checking: boolean;
    // R6: latest result FAILED/UNKNOWN (horizon sales excluded) and whether the window fits the evidence age.
    blocked?: boolean; windowValid?: boolean;
    last: null | { startedAt: string; outcome: RecheckResult["outcome"] | null; reason: string | null; recordedAt: string | null };
    lastResult: RecheckResult | null }[];
}
interface Quote { id: string; accountId: string; offerId: string; quantity: number; unitMinor: string; feeMinor: string;
  discountMinor: string; totalMinor: string; currency: string; supplierQuoteRef: string; expiresAt: string; validitySeconds?: number | null }
interface Selection { accountId: string; offerId: string; quantity: number }
interface JobDetail {
  lastReason: string | null;
  dispatchQuote: null | { ref: string; unitMinor: string; feeMinor: string; discountMinor: string; totalMinor: string; currency: string; expiresAt: string };
  items: { ordinal: number; state: string; supplierItemId: string | null; sourceId: string | null;
  validUntil: string | null; reason: string | null; sold: boolean | null; actualMinor: string | null }[]; excessDeliveries: number;
  observations: { kind: string; worker: string; fencing: number; leaseCurrent: boolean; recordedAt: string; payload?: { reason?: string; orderId?: string; count?: number; found?: boolean } }[] }

const states: Record<string, string> = {
  REQUESTED: "Đã yêu cầu", BUDGET_HELD: "Đang giữ tiền", DISPATCH_PREPARED: "Chuẩn bị gửi", DISPATCHED: "Đã gửi",
  PENDING: "Đang chờ giao", UNKNOWN: "Chưa rõ kết quả", RECEIVED: "Đã nhận một phần", ELIGIBLE: "Đủ điều kiện bán",
  QUARANTINED: "Cách ly", REJECTED_FINAL: "Bị từ chối", CLOSED: "Đã đóng", CANCELLED: "Đã hủy",
  RECONCILE_REVIEW: "Cần đối soát",
  HELD: "Đang giữ", SETTLED: "Đã quyết toán", RELEASED: "Đã giải phóng", READY: "Sẵn sàng", DUPLICATE: "Trùng",
  FAILED: "Lỗi", MISSING: "Không giao", RUNNING: "Đang chạy", STOPPING: "Đang dừng", STOPPED: "Đã dừng",
};
const stateLabel = (value: string) => states[value] ?? value;
const money = (minor: string | number | null | undefined, scale: number, currency: string) =>
  formatMoney(minor == null ? minor : String(minor), scale, currency);
const key = [sourceKey, "procurement"];

export function Procurement({ onOfferReview }: { onOfferReview?: () => void }) {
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
  return <section id="procurement-purchase" className="surface commerce-section" aria-label="Mua nguồn từ nhà cung cấp">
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
      <Accounts data={query.data} onOfferReview={onOfferReview} />
      <SourceRechecks data={query.data} />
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
    {!live && <Alert type="warning" showIcon message={`Không có worker nào báo hoạt động trong ${data.heartbeatStaleSeconds} giây gần nhất. Lô và yêu cầu sẽ chờ đến khi worker chạy.`} />}
    <Table size="small" rowKey="workerId" pagination={false} dataSource={data.workers} locale={{ emptyText: "Chưa có worker nào đăng ký." }}
      columns={[
        { title: "Worker", dataIndex: "workerId" },
        { title: "Trạng thái", render: (_, w) => w.state === "RUNNING" && w.ageSeconds > data.heartbeatStaleSeconds
          ? <Tag color="orange">Quá hạn báo hoạt động</Tag> : stateLabel(w.state) },
        { title: "Lần báo hoạt động", render: (_, w) => `${when(w.beatAt)} (${w.ageSeconds}s)` },
        { title: "Phiên bản", dataIndex: "version" },
      ]} />
  </>;
}

function Accounts({ data, onOfferReview }: { data: Overview; onOfferReview?: () => void }) {
  return <>
    <h3>Tài khoản, ví và chính sách</h3>
    <Table size="small" rowKey="id" pagination={false} dataSource={data.accounts} scroll={{ x: 900 }}
      locale={{ emptyText: "Chưa đăng ký nhà cung cấp (lệnh Owner procurement-register)." }}
      columns={[
        { title: "Nhà cung cấp", render: (_, a) => `${a.supplierName} · ${a.environment}` },
        { title: "Tài khoản / ví", render: (_, a) => `${a.account} / ${a.wallet}` },
        { title: "Chính sách", render: (_, a) => a.policy ? `Bản ${a.policy.revision}${a.policy.blocked ? " · " + workerReason(a.policy.blocked).label : ""}` : "Chưa duyệt" },
        { title: "Đang giữ / trần", render: (_, a) => a.policy ? `${money(a.policy.usage.exposure, a.minorScale, a.currency)} / ${money(a.policy.maxExposureMinor, a.minorScale, a.currency)}` : "—" },
        { title: "Trong kỳ / trần", render: (_, a) => a.policy ? `${money(a.policy.usage.periodTotal, a.minorScale, a.currency)} / ${money(a.policy.maxPeriodTotalMinor, a.minorScale, a.currency)}` : "—" },
        { title: "Chưa bán / trần", render: (_, a) => a.policy ? `${a.policy.usage.unsoldUnits} / ${a.policy.maxUnsoldUnits}` : "—" },
        { title: "Số dư (nhà cung cấp)", render: (_, a) => a.balance ? `${money(a.balance.availableMinor, a.minorScale, a.currency)} · ${when(a.balance.observedAt)}` : "Chưa đọc" },
        { title: "Thao tác", render: (_, a) => <PolicyActions account={a} accounts={data.accounts} offers={data.offers}
          onOfferReview={onOfferReview} /> },
      ]} />
    <h3>Mặt hàng và tồn kho sẵn bán (theo hạn mức chuẩn)</h3>
    <p>Phạm vi “thử nghiệm” chỉ tính nguồn tổng hợp cho realm test; phạm vi “công khai” là tồn kho bán thật.</p>
    {/* R7 (QA5-02): this count uses the ordinary sale path, which does not see renewals. */}
    <p>Số này không tính gói dài chỉ bán được nhờ gia hạn bằng chứng (kiểm lại nguồn). Xem trạng thái “Bán theo thời gian hiệu lực cần thiết” ở mục “Kiểm lại bằng chứng nguồn”.</p>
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

const recheckOutcomes: Record<string, string> = { RENEWED: "Đã gia hạn bằng chứng", FAILED: "Không đạt", UNKNOWN: "Không xác định" };
type RecheckSource = Rechecks["sources"][number];

// R6 (R5-04): the sales status follows the settings and the recorded results only. "Không đạt" appears only after an
// actual FAILED/UNKNOWN result (which blocks horizon sales even while the job is off); never for a Source that was
// simply not checked or while the job is disabled.
function recheckSaleStatus(r: RecheckSource, enabled: boolean) {
  if (!r.renewable) return <Tag>Không gia hạn tự động (LIVE)</Tag>;
  const blocked = r.blocked ?? (r.lastResult !== null && r.lastResult.outcome !== "RENEWED");
  if (blocked) return <Tag color="red">Chặn bán mới (kiểm lại không đạt)</Tag>;
  if (!enabled) return <Tag>Kiểm lại đang tắt</Tag>;
  if (r.windowValid === false) return <Tag color="orange">Cấu hình kiểm lại vượt tuổi bằng chứng</Tag>;
  if (!r.lastResult) return <Tag>Chưa kiểm</Tag>;
  // R7 (R6-01), R8 (R7-02): the supplier confirmed too short a validity to reach the reduced horizon. Long plans that
  // need that horizon are not sold on it; a short plan whose own horizon the renewed evidence covers still sells.
  if (r.lastResult.reason === "COVERAGE_INSUFFICIENT")
    return <Tag color="orange">Bằng chứng xác nhận quá ngắn cho gói dài; gói ngắn vẫn bán theo bằng chứng đã gia hạn</Tag>;
  return r.healthy ? <Tag color="green">Theo gia hạn</Tag> : <Tag>Không theo gia hạn</Tag>;
}

// B03 (R5): read-only re-verification status per enrolled Source. There is no action here: enrollment is an Owner
// registry operation, and nothing in this view spends money, refunds or revokes.
function SourceRechecks({ data }: { data: Overview }) {
  const rechecks = data.rechecks;
  if (!rechecks) return null;
  const s = rechecks.settings;
  return <>
    <h3>Kiểm lại bằng chứng nguồn</h3>
    <p>{s.enabled
      ? `Đang bật (bản ${s.revision}): kiểm lại khi bằng chứng còn dưới thời gian giữ checkout + max(${s.leadSeconds} giây, ${s.leadPercent}% tuổi tối đa của bằng chứng) + ${s.retrySeconds} giây; sau khi gia hạn nghỉ tối đa ${s.minIntervalSeconds} giây nhưng không quá mốc đó, sau khi lỗi nghỉ ${s.retrySeconds} giây${s.minPauseSeconds ? `; luôn nghỉ ít nhất ${s.minPauseSeconds} giây sau mỗi lần kiểm` : ""}.`
      : "Đang tắt: gói dài hơn tuổi tối đa của bằng chứng không bán được ở các kênh bán kiểm tra thời gian hiệu lực cần thiết."}</p>
    <Table size="small" rowKey="sourceId" pagination={false} dataSource={rechecks.sources} scroll={{ x: 1000 }}
      locale={{ emptyText: "Chưa có nguồn nào được đăng ký kiểm lại." }}
      columns={[
        { title: "Nguồn", render: (_, r) => <><a href={`/sources/${r.sourceId}`}>{r.name}</a>
          <div>{r.sourceType === "MANUAL" ? "Thủ công" : "Mua ngoài"} · {r.status}</div></> },
        { title: "Nhà cung cấp / tham chiếu", render: (_, r) => <>{r.supplier} · {r.environment}<div><code>{r.reference}</code></div></> },
        { title: "Bằng chứng hiệu lực đến", render: (_, r) => r.evidenceUntil ? when(r.evidenceUntil) : "Hết hiệu lực" },
        { title: "Lần kiểm cuối", render: (_, r) => r.last
          ? <>{when(r.last.startedAt)} · {r.last.outcome ? recheckOutcomes[r.last.outcome] ?? r.last.outcome : "Bị gián đoạn, chưa có kết quả"}
            {r.last.reason && <div><ReasonLabel code={r.last.reason} /></div>}</>
          : "Chưa kiểm" },
        { title: "Bán theo thời gian hiệu lực cần thiết", render: (_, r) => recheckSaleStatus(r, s.enabled) },
        // R7 (QA5-03): the earliest time the worker can actually claim the Source, not only the stored pause.
        { title: "Lần kiểm tiếp", render: (_, r) => {
          const next = r.nextClaimAt ?? r.nextCheckAt;
          return r.checking ? "Đang kiểm" : next ? when(next) : "Khi đến hạn";
        } },
      ]} />
    <p>Kết quả kiểm lại không đạt hoặc không xác định chặn mọi lượt bán mới dùng nguồn này ở các kênh kiểm tra thời gian hiệu lực cần thiết (kể cả gói ngắn) cho đến lần kiểm đạt sau; không hoàn tiền và không thu hồi khách đang dùng.</p>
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
  // R7 (QA5-01): the confirmation session is restored from, and mirrored to, a memory-only store outside the Shell
  // tree, so a remount (session check failing while the backend is down) keeps the quote re-confirmable.
  const [stored] = useState(() => batchSession.read());
  const [quote, setQuoteState] = useState<Quote | null>(() => stored.quote as Quote | null);
  // R8 (R7-01): a write from a request outcome passes the session revision of the request (`at`); it is dropped when
  // that session has ended, so the store and the screen of a later session never receive it.
  const setQuote = (value: Quote | null, at?: number) => { if (batchSession.write({ quote: value }, at)) setQuoteState(value); };
  // R4-01: the persistent result keeps only the confirmation and the reference. The job state of a replay response is
  // a snapshot of the moment the request was answered; the current state belongs to the Jobs table, which is hidden
  // while the overview is unavailable.
  const [created, setCreatedState] = useState<null | { reference: string; replayed: boolean }>(() => stored.created);
  const setCreated = (value: null | { reference: string; replayed: boolean }, at?: number) => {
    if (batchSession.write({ created: value }, at)) setCreatedState(value);
  };
  // R3-01/QA5-01: an uncertain confirmation outcome that must survive a remount (the mutation state does not).
  const [lost, setLostState] = useState(() => stored.uncertain);
  const setLost = (value: null | { quoteId: string; message: string }, at?: number) => {
    if (batchSession.write({ uncertain: value }, at)) setLostState(value);
  };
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
  const { request: requestQuote, queued: quoteQueued } = useSupplierRequest<"QUOTE", Quote>("QUOTE", "quote",
    "Đã hết 2 phút chờ báo giá. Hãy kiểm tra tiến trình mua rồi thử lại.");
  const quoting = useMutation({
    mutationFn: (values: Selection) => requestQuote("/admin/procurement/quotes", values),
    // QA2-02: a new quote request replaces the previous quote; a failed or hanging request never leaves the
    // old (possibly expired) quote on screen.
    onMutate: () => {
      setQuote(null); setCreated(null); setLost(null); creating.reset();
      return { attempt: ++quoteAttempt.current, revision: api.sessionRevision() };
    },
    onSuccess: (result, values, context) => {
      // Drop a response of a superseded request, even for the same selection (R3-02), and a response for a
      // selection the Admin has already changed. R8 (R7-01): drop a response of a request started in another session.
      if (context?.attempt !== quoteAttempt.current || context.revision !== api.sessionRevision()) return;
      if (!sameSelection(values, selectForm.getFieldsValue())) return;
      setQuote({ ...result, ...values }, context.revision);
      confirmForm.setFieldValue("maxTotal", result.totalMinor);
      // The batch expiry shown on the form is kept in the session too, so a remount shows the same expiry.
      const expiry = (confirmForm.getFieldValue("expiresAt") as Dayjs | undefined)
        ?? (batchSession.read().expiresAt ? dayjs(batchSession.read().expiresAt) : dayjs().add(1, "hour"));
      batchSession.write({ maxTotal: result.totalMinor, expiresAt: expiry.toISOString() }, context.revision);
    },
  });
  const creating = useMutation({
    mutationFn: (bound: Quote) => {
      const values = confirmForm.getFieldsValue();
      return api.request<{ reference: string; replayed?: boolean; jobState?: string }>("/admin/procurement/batches", { method: "POST", body: {
        quoteId: bound.id, quantity: bound.quantity, maxTotalMinor: String(values.maxTotal), currency: bound.currency,
        expiresAt: values.expiresAt.toISOString() } });
    },
    // R8 (R7-01): every outcome is bound to the session revision at the start of the confirmation. An outcome that
    // settles after a logout, an expiry or a new login (success, refusal or uncertain) writes nothing to the batch
    // session store, the component state or the notifications: it belongs to a session that no longer exists.
    onMutate: () => { setLost(null); return { revision: api.sessionRevision() }; },
    onError: (error, bound, context) => {
      if (context?.revision !== api.sessionRevision()) return;
      if (uncertain(error)) setLost({ quoteId: bound.id, message: errorText(error) }, context.revision);
    },
    onSuccess: (result, _bound, context) => {
      if (context?.revision !== api.sessionRevision()) return;
      const at = context.revision;
      setQuote(null, at);
      setLost(null, at);
      setCreated({ reference: result.reference, replayed: !!result.replayed }, at);
      confirmForm.setFieldValue("maxTotal", undefined);
      batchSession.write({ maxTotal: null }, at);
      refresh();
      void message.success(result.replayed ? `Lô ${result.reference} đã tồn tại; xem trạng thái hiện tại trong bảng đơn mua.`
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
  const failure = creating.isError ? { message: errorText(creating.error), uncertain: uncertain(creating.error) }
    : creating.isIdle && lost && shown && lost.quoteId === shown.id ? { message: lost.message, uncertain: true } : null;
  return <>
    <h3>Tạo lô mua</h3>
    <p>Với tài khoản dùng cấu hình kết nối theo phiên bản, kiểm tra phạm vi đang gắn trong <Link to="/suppliers/connectors">Kết nối nguồn</Link>.
      Báo giá dùng quyền đọc. Xác nhận lô mua cần quyền mua đã duyệt và phạm vi Mua tự động.</p>
    {unavailable && <Alert type="warning" showIcon message="Tạm khóa lấy báo giá và xác nhận lô cho đến khi tải lại trạng thái thành công. Báo giá và kết quả xác nhận đang có được giữ lại." />}
    {created && <Alert type="success" showIcon message={created.replayed
      ? `Lô ${created.reference} đã tồn tại; xem trạng thái hiện tại trong bảng đơn mua.` : `Đã tạo lô ${created.reference}.`} />}
    <Form form={selectForm} layout="inline" initialValues={{ quantity: 1, ...stored.selection }} disabled={unavailable}
      onValuesChange={(_, all) => batchSession.write({ selection: all })}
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
      <Button htmlType="submit" disabled={unavailable} loading={quoting.isPending}>
        {quoting.isPending && quoteQueued ? "Đang hỏi giá…" : "Lấy báo giá"}
      </Button>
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
    {shown && <Form form={confirmForm} layout="inline" disabled={unavailable}
      initialValues={{ maxTotal: batchSession.read().maxTotal ?? undefined,
        expiresAt: batchSession.read().expiresAt ? dayjs(batchSession.read().expiresAt) : dayjs().add(1, "hour") }}
      onValuesChange={(_, all) => batchSession.write({ maxTotal: all.maxTotal ?? null, expiresAt: all.expiresAt ? all.expiresAt.toISOString() : null })}
      onFinish={() => !expired && !unavailable && creating.mutate(shown)}>
      <Form.Item name="maxTotal" label={`Tổng tối đa (đơn vị nhỏ, ${shown?.currency ?? ""})`} rules={[{ required: true, pattern: /^[1-9][0-9]{0,17}$/ }]}>
        <Input style={{ width: 160 }} />
      </Form.Item>
      <Form.Item name="expiresAt" label="Hạn lô" rules={[{ required: true }]}>
        <DatePicker showTime />
      </Form.Item>
      <Button type="primary" htmlType="submit" disabled={expired || unavailable} loading={creating.isPending}>Xác nhận lô</Button>
    </Form>}
    {shown && failure && <Alert type="error" showIcon message={failure.message}
      description={failure.uncertain ? `Chưa rõ Backend đã nhận xác nhận hay chưa. Xác nhận lại dùng cùng báo giá ${shown.id}; Backend không tạo lô thứ hai cho cùng báo giá.` : undefined} />}
  </>;
}

function Jobs({ data, refresh }: { data: Overview; refresh: () => void }) {
  const [selectedId, setSelectedId] = useState<string>();
  const selected = data.jobs.find(job => job.id === selectedId);
  const account = (job: Job) => data.accounts.find(a => a.supplier === job.supplier && a.account === job.account);
  const scale = (job: Job) => account(job)?.minorScale ?? 0;
  const cancel = useMutation({
    mutationFn: (id: string) => api.request(`/admin/procurement/jobs/${id}/cancel`, { method: "POST", body: {} }),
    onSuccess: refresh,
  });
  return <>
    <h3>Đơn mua nguồn</h3>
    <Table size="small" rowKey="id" dataSource={data.jobs} pagination={false} scroll={{ x: 820 }}
      locale={{ emptyText: "Chưa có lô hoặc yêu cầu chuẩn bị nguồn." }}
      columns={[
        { title: "Mã đơn", dataIndex: "reference" },
        { title: "Nhà cung cấp / mặt hàng", render: (_, j) => {
          const offer = data.offers.find(o => o.supplier === j.supplier && o.sku === j.sku);
          return <>{account(j)?.supplierName ?? j.supplier}<div>{offer?.title ?? j.sku}</div></>;
        } },
        { title: "Số lượng", dataIndex: "quantity" },
        { title: "Đang giữ / thực trả", render: (_, j) => {
          const held = j.hold?.state === "HELD" ? j.hold.amountMinor : null;
          const charged = j.hold?.actualMinor ?? j.chargedMinor;
          if (held == null && charged == null) return "—";
          return `${money(held, scale(j), j.currency)} / ${money(charged, scale(j), j.currency)}`;
        } },
        { title: "Trạng thái", render: (_, j) => {
          const status = stateLabel(j.state);
          const reason = waitingReason(j, data.controls) ?? j.lastReason
            ?? (j.reviewRequired ? "RECONCILE_REVIEW" : j.overrun ? "SUPPLIER_OVERRUN" : null);
          return <>{status}{reason && workerReason(reason).label !== status && <div><ReasonLabel code={reason} /></div>}</>;
        } },
        { title: "Cập nhật", render: (_, j) => when(j.updatedAt) },
        { title: "Chi tiết", render: (_, j) => <Button size="small" onClick={() => {
          cancel.reset();
          setSelectedId(j.id);
        }}>Xem</Button> },
      ]} />
    <Drawer open={!!selected} title={selected ? `Đơn ${selected.reference}` : "Chi tiết đơn"} size={760}
      onClose={() => setSelectedId(undefined)}>
      {selected && <>
        {cancel.isError && <Alert type="error" showIcon message={errorText(cancel.error)} />}
        <RecordDetails fields={[
          ["ID công việc", selected.id], ["ID yêu cầu", selected.intentId], ["ID đối chiếu", selected.correlationId],
          ["Tài khoản", selected.account], ["SKU", selected.sku], ["Mã đơn nhà cung cấp", selected.supplierOrderId ?? "—"],
          ["Khách Telegram", selected.buyer ? `${selected.buyer.botId} / ${selected.buyer.buyerId}` : "—"],
          ["Tạo lúc", when(selected.createdAt)], ["Hạn xử lý", when(selected.deadlineAt)],
          ["Lượt gửi / tra cứu", `${selected.attempt} / ${selected.lookupAttempts}`], ["Lần thử tiếp", when(selected.nextAttemptAt)],
          ["Lease / fencing", `${selected.leaseOwner ?? "—"} · #${selected.fencing} · ${when(selected.leaseExpiresAt)}`],
          ["Trần đã duyệt", money(selected.maxTotalMinor, scale(selected), selected.currency)],
          ["Khoản giữ", selected.hold ? `${stateLabel(selected.hold.state)} · ${money(selected.hold.amountMinor, scale(selected), selected.currency)}` : "—"],
        ]} />
        {selected.state === "BUDGET_HELD" && !selected.leaseOwner &&
          <Button size="small" onClick={() => cancel.mutate(selected.id)} loading={cancel.isPending}>Hủy đơn</Button>}
        <JobItems job={selected} scale={scale(selected)} />
        <JobCoin key={selected.id} jobId={selected.id} />
      </>}
    </Drawer>
  </>;
}

function JobCoin({ jobId }: { jobId: string }) {
  const query = useQuery({
    queryKey: [...resolutionKey, api.sessionRevision(), jobId],
    queryFn: ({ signal }) => api.request<ResolutionDetail>(resolutionPath(jobId), { signal }),
  });
  if (query.isError) return <ErrorState error={query.error} retry={() => void query.refetch()} />;
  return query.data?.coin ? <ResolutionCoin jobId={jobId} coin={query.data.coin} /> : null;
}

function waitingReason(job: Job, controls: Overview["controls"]) {
  if (job.state !== "BUDGET_HELD") return null;
  if (controls.emergencyConnectionStop) return "EMERGENCY_STOP";
  if (controls.stopNewPurchases) return "PURCHASES_STOPPED";
  return null;
}

function ReasonLabel({ code }: { code: string }) {
  const { label, hint } = workerReason(code);
  return <span title={hint}>{label}</span>;
}

function ReasonDetail({ code }: { code?: string | null }) {
  if (!code) return "—";
  const { label, hint } = workerReason(code);
  const safe = safeReasonCode(code);
  return <>{label}<div>{hint}</div>{safe && <code>{safe}</code>}</>;
}

function JobItems({ job, scale }: { job: Job; scale: number }) {
  const query = useQuery({
    queryKey: [...key, api.sessionRevision(), "job", job.id],
    queryFn: ({ signal }) => api.request<JobDetail>(`/admin/procurement/jobs/${job.id}`, { signal }),
  });
  const quote = query.data?.dispatchQuote;
  const reason = query.isSuccess ? query.data.lastReason ?? job.lastReason : job.lastReason;
  const stoppedBeforeSending = job.state === "CANCELLED" && (reason?.startsWith("PRE_DISPATCH_") || reason === "QUOTE_UNUSABLE");
  return <>
    {stoppedBeforeSending && <Alert type="warning" showIcon title="Đơn đã dừng trước khi gửi đến nhà cung cấp." />}
    <RecordDetails fields={[["Lý do", <ReasonDetail code={reason} />]]} />
    <QueryContent query={query}>{detail => <>
      <h3>Báo giá gửi mua</h3>
      {quote ? <RecordDetails fields={[
        ["Mã báo giá", quote.ref], ["Đơn giá", money(quote.unitMinor, scale, quote.currency)],
        ["Phí", money(quote.feeMinor, scale, quote.currency)], ["Giảm giá", money(quote.discountMinor, scale, quote.currency)],
        ["Tổng tiền", money(quote.totalMinor, scale, quote.currency)], ["Hết hạn", when(quote.expiresAt)],
      ]} /> : <p>Chưa có dữ liệu</p>}
      <h3>Giao hàng</h3>
      {job.items && <p>{job.items.ready} đã nhập ({job.items.importedNotAllocated} chưa phân bổ) · {job.items.pending} đang chờ</p>}
      {detail.excessDeliveries > 0 && <Alert type="warning" showIcon message={`${detail.excessDeliveries} tài nguyên giao vượt số lượng đặt, được giữ trong hộp nhận và không nhập kho.`} />}
      <Table size="small" rowKey="ordinal" pagination={false} dataSource={detail.items} columns={[
        { title: "#", dataIndex: "ordinal" },
        { title: "Trạng thái", render: (_, i) => stateLabel(i.state) + (i.sold ? " · đã bán" : "") },
        { title: "Mã hàng đã giao", render: (_, i) => i.supplierItemId ?? "—" },
        { title: "Nguồn", render: (_, i) => i.sourceId ? <a href={`/sources/${i.sourceId}`}>{i.sourceId.slice(0, 8)}</a> : "—" },
        { title: "Hiệu lực đến", render: (_, i) => when(i.validUntil) },
        { title: "Thực trả", render: (_, i) => money(i.actualMinor, scale, job.currency) },
        { title: "Lý do", render: (_, i) => <ReasonDetail code={i.reason} /> },
      ]} />
      <h3>Lịch sử xử lý</h3>
      <Table size="small" rowKey={o => `${o.recordedAt}:${o.kind}:${o.fencing}`} pagination={{ pageSize: 10 }}
        dataSource={detail.observations} columns={[
          { title: "Bước", dataIndex: "kind" },
          { title: "Thời điểm", render: (_, o) => when(o.recordedAt) },
          { title: "Worker / fencing", render: (_, o) => `${o.worker} · #${o.fencing}` },
          { title: "Kết quả", render: (_, o) => {
            if (o.payload?.reason) return <ReasonDetail code={o.payload.reason} />;
            if (o.payload?.orderId) return o.payload.orderId;
            if (o.payload?.found === false) return "Chưa tìm thấy đơn";
            return o.payload?.count ?? "—";
          } },
        ]} />
    </>}</QueryContent>
  </>;
}
