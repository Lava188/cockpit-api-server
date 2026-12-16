import { useState } from "react";
import { Alert, App, Button, Drawer, Select, Space, Table, Tag } from "antd";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import dayjs from "dayjs";
import { Link } from "react-router";
import { api } from "../../api/client";
import { ErrorState } from "../../components/shared";
import { operatorTimeZone } from "../../time";
import { RecordDetails, when } from "../commerce/shared";
import { sourceKey, useSourceRefresh } from "./data";
import { workerReason } from "./reasons";
import { hasPendingResolution, ResolutionForm } from "./ResolutionForm";
import { ResolutionCoin } from "./ResolutionCoin";
import {
  actionInfo, blockLabel, evidenceLabels, resolutionKey, resolutionMoney, resolutionPath,
  type ResolutionAction, type ResolutionDetail, type ResolutionJob, type ResolutionPage,
} from "./resolutionData";
import { ImportPurchasedSource } from "./SupplierCatalog";

const actionOrder = Object.keys(actionInfo) as ResolutionAction[];
const lookupLabels = { CREATE: "Gửi đơn", LOOKUP: "Tra cứu", DELIVERY: "Giao hàng", ERROR: "Lỗi" };
const noData = "Chưa có dữ liệu";

function statusLabel(job: ResolutionJob) {
  if (job.relookupUntil) {
    const end = dayjs(job.relookupUntil).tz(operatorTimeZone).format("HH:mm");
    return `Đang tra lại đến ${end}${job.relookupLeft === null ? "" : ` (còn ${job.relookupLeft} lần)`}`;
  }
  if (job.leaseUntil) return "Worker đang xử lý";
  return job.block ? blockLabel(job.block) : "Chờ Admin xử lý";
}

function holdAge(at: string) {
  const minutes = Math.max(0, dayjs().diff(at, "minute"));
  if (minutes < 1) return "Dưới 1 phút";
  if (minutes < 60) return `${minutes} phút`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} giờ`;
  return `${Math.floor(minutes / 1440)} ngày`;
}

function Reason({ code }: { code: string | null }) {
  if (!code) return "—";
  const reason = workerReason(code);
  return <span title={reason.hint}>{reason.label}</span>;
}

export function ProcurementResolutions() {
  const [selected, setSelected] = useState<string>();
  const query = useInfiniteQuery({
    queryKey: [...resolutionKey, api.sessionRevision(), "queue"],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ limit: "25" });
      if (pageParam) params.set("cursor", pageParam);
      return api.request<ResolutionPage>("/admin/procurement/resolutions?" + params, { signal });
    },
    getNextPageParam: page => page.nextCursor,
    refetchInterval: 10000,
  });
  const rows = Array.from(new Map(query.data?.pages.flatMap(page => page.items.map(job => [job.jobId, job] as const))).values());
  const showRows = query.data && (!query.isError || query.isFetchNextPageError);
  return <section className="surface commerce-section" aria-label="Đơn cần xử lý">
    <h2>Đơn cần xử lý {showRows && <Tag aria-label={`${rows.length} đơn đã tải${query.hasNextPage ? ", còn trang tiếp theo" : ""}`}>
      {rows.length}{query.hasNextPage ? "+" : ""}
    </Tag>}</h2>
    {query.isError && <ErrorState error={query.error}
      retry={() => void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch())} />}
    {query.isPending && <p role="status">Đang tải…</p>}
    {showRows && <>
      <Space wrap>{Object.entries(query.data.pages[0].totals).map(([currency, total]) =>
        <span key={currency}>Tổng đang giữ <strong>{resolutionMoney(total, currency)}</strong></span>,
      )}</Space>
      <Table<ResolutionJob> size="small" rowKey="jobId" pagination={false} scroll={{ x: 900 }} dataSource={rows}
        locale={{ emptyText: "Không có đơn nào cần xử lý." }} columns={[
          { title: "Mã đơn", dataIndex: "reference" },
          { title: "Nhà cung cấp / mặt hàng", render: (_, job) => <>{job.supplier.name}<br />{job.offer.name}</> },
          { title: "Mã đơn NCC", render: (_, job) => job.supplierOrderId ?? "—" },
          { title: "Đang giữ", render: (_, job) => resolutionMoney(job.heldMinor, job.currency) },
          { title: "Giữ từ", render: (_, job) => <time dateTime={job.holdCreatedAt} title={when(job.holdCreatedAt)}>{holdAge(job.holdCreatedAt)}</time> },
          { title: "Lý do", render: (_, job) => <Reason code={job.reason} /> },
          { title: "Trạng thái xử lý", render: (_, job) => statusLabel(job) },
          { title: "Chi tiết", render: (_, job) => <Button size="small" onClick={() => setSelected(job.jobId)}>Chi tiết</Button> },
        ]} />
      {query.hasNextPage && <Button disabled={query.isFetching && !query.isFetchingNextPage}
        loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>Xem thêm</Button>}
    </>}
    {selected && <ResolutionDrawer key={selected} jobId={selected} close={() => setSelected(undefined)} />}
  </section>;
}

function ResolutionDrawer({ jobId, close }: { jobId: string; close: () => void }) {
  const [action, setAction] = useState<ResolutionAction>();
  const [busy, setBusy] = useState(false);
  const [ordinal, setOrdinal] = useState<number>();
  const [importing, setImporting] = useState<number>();
  const client = useQueryClient();
  const refreshSources = useSourceRefresh();
  const { message } = App.useApp();
  const query = useQuery({
    queryKey: [...resolutionKey, api.sessionRevision(), jobId],
    queryFn: ({ signal }) => api.request<ResolutionDetail>(resolutionPath(jobId), { signal }),
    refetchInterval: 10000,
  });
  const detail = query.data;
  const job = detail?.job;
  const eligible = !query.isError && job && !job.block && !job.relookupUntil && !job.leaseUntil;
  const actions = eligible ? actionOrder.filter(item => detail.eligibleActions.includes(item)) : [];
  const goodsLinked = (job?.linkedSources ?? 0) > 0;
  const selectedAction = goodsLinked && action !== "GOODS_RECEIVED" ? undefined : action;
  const availableActions = actionOrder.filter(item => actions.includes(item) ||
    ((!goodsLinked || item === "GOODS_RECEIVED") && hasPendingResolution(jobId, item)));
  const ordinals = eligible ? detail.eligibleOrdinals : [];
  const selectedOrdinal = ordinal !== undefined && ordinals.includes(ordinal) ? ordinal : undefined;
  const blocked = job?.block ? blockLabel(job.block) : job?.leaseUntil || job?.relookupUntil ? statusLabel(job) : undefined;
  const importBlocked = blocked ?? (query.isError ? "Chưa tải được trạng thái đơn."
    : importing !== undefined && !ordinals.includes(importing) ? "Mặt hàng này không còn đủ điều kiện nhập." : undefined);
  const done = async () => {
    setAction(undefined);
    void message.success("Đã ghi nhận thao tác xử lý đơn.");
    await Promise.all([client.invalidateQueries({ queryKey: [sourceKey, "procurement"] }), refreshSources()]);
  };

  return <Drawer open title={job ? `Đơn cần xử lý · ${job.reference}` : "Đơn cần xử lý"}
    size={820} onClose={busy ? undefined : close} closable={!busy} keyboard={!busy} mask={{ closable: !busy }}>
    {query.isPending && <p role="status">Đang tải…</p>}
    {query.isError && <ErrorState error={query.error} retry={() => void query.refetch()} />}
    {detail && !query.isError && <>
      <ResolutionHistory detail={detail} />
      {detail.coin && <ResolutionCoin jobId={jobId} coin={detail.coin} disabled={busy || !!selectedAction} />}
      {ordinals.length > 0 && <Space wrap>
        <Select aria-label="Mặt hàng đã nhận" placeholder="Chọn mặt hàng đã nhận" value={selectedOrdinal}
          onChange={setOrdinal} options={ordinals.map(value => ({ value, label: `Mặt hàng #${value}` }))} />
        <Button disabled={selectedOrdinal === undefined || busy} onClick={() => setImporting(selectedOrdinal)}>Nhập nguồn đã nhận</Button>
      </Space>}
      <h3>Xử lý đơn</h3>
      {blocked && <p>{blocked}</p>}
      {availableActions.length ? <Space wrap>
        {availableActions.map(item => <Button key={item} disabled={busy || !!selectedAction} onClick={() => setAction(item)}>{actionInfo[item].label}</Button>)}
      </Space> : !blocked && <p>Không có thao tác xử lý khả dụng.</p>}
    </>}
    {selectedAction && job && <ResolutionForm key={selectedAction} jobId={jobId} currency={job.currency} action={selectedAction} coin={detail?.coin}
      allowed={actions.includes(selectedAction)} busy={busy} setBusy={setBusy} reload={query.refetch} done={done} cancel={() => setAction(undefined)} />}
    {importing !== undefined && job && <ImportPurchasedSource target={{ procurementJobId: jobId }}
      ordinal={importing} reference={job.reference} title={job.offer.name} blockedReason={importBlocked}
      close={() => setImporting(undefined)} />}
  </Drawer>;
}

function ResolutionHistory({ detail }: { detail: ResolutionDetail }) {
  const { job } = detail;
  const money = (value: string | null) => resolutionMoney(value, job.currency);
  const balance = (snapshot: ResolutionJob["balances"]["before"]) =>
    snapshot ? `${money(snapshot.availableMinor)} · ${when(snapshot.observedAt)}` : noData;
  return <>
    <RecordDetails fields={[
      ["Nhà cung cấp / mặt hàng", `${job.supplier.name} / ${job.offer.name} (${job.offer.sku})`],
      ["Mã đơn NCC", job.supplierOrderId ?? "—"], ["Số lượng", job.quantity],
      ["Khoản giữ ban đầu", money(job.heldMinor)], ["Khoản trừ đã ghi nhận", money(job.chargedMinor)],
      ["Giữ từ", when(job.holdCreatedAt)], ["Gửi đơn", when(job.dispatchedAt)],
      ["Lý do", <Reason code={job.reason} />], ["Trạng thái xử lý", statusLabel(job)],
      ["Kết quả", <Reason code={detail.outcome} />],
    ]} />
    <h3>Số dư ví nhà cung cấp</h3>
    <RecordDetails fields={[["Số dư trước", balance(job.balances.before)], ["Số dư sau", balance(job.balances.after)]]} />
    {job.balances.after?.reflectsOrder && <Alert type="warning" showIcon title="Số dư nhà cung cấp cho thấy đơn này đã bị trừ tiền." />}
    <h3>Lịch sử tra cứu</h3>
    <Table size="small" pagination={{ pageSize: 10 }} scroll={{ x: 640 }}
      rowKey="key" dataSource={detail.lookupHistory.map((entry, index) => ({ ...entry, key: `${entry.recordedAt}-${index}` }))}
      locale={{ emptyText: noData }} columns={[
        { title: "Thời điểm", render: (_, entry) => when(entry.recordedAt) },
        { title: "Bước", render: (_, entry) => lookupLabels[entry.kind] },
        { title: "Mã đơn NCC", render: (_, entry) => entry.orderId ?? "—" },
        { title: "Kết quả", render: (_, entry) => <Space orientation="vertical" size={0}>
          {entry.found === true && "Đã tìm thấy đơn"}{entry.found === false && "Chưa tìm thấy đơn"}
          {entry.status}{entry.reason && <Reason code={entry.reason} />}{entry.phase}
        </Space> },
        { title: "Đã trừ", render: (_, entry) => money(entry.chargedMinor) },
      ]} />
    <h3>Nguồn đã nhận</h3>
    <Table size="small" rowKey="ordinal" pagination={{ pageSize: 10 }} dataSource={detail.linkedSources}
      locale={{ emptyText: "Chưa có nguồn liên kết." }} columns={[
        { title: "Mặt hàng", dataIndex: "ordinal" },
        { title: "Nguồn", render: (_, item) => <Link to={`/sources/${item.sourceId}?tab=models`}>{item.name}</Link> },
        { title: "Thời điểm nhập", render: (_, item) => when(item.linkedAt) },
      ]} />
    <h3>Lịch sử xử lý</h3>
    {detail.actions.length ? detail.actions.map(entry => <RecordDetails key={entry.id} fields={[
      ["Thao tác", actionInfo[entry.action].label], ["Thời điểm", when(entry.createdAt)], ["Admin", entry.actorId],
      ["Ghi chú xử lý", entry.note], ["Loại bằng chứng", evidenceLabels[entry.evidenceKind]],
      ["Tham chiếu bằng chứng", entry.evidenceRef], ["Số dư trước", money(entry.beforeMinor)],
      ["Số dư sau", money(entry.afterMinor)], ["Số tiền thực bị trừ", money(entry.chargeMinor)],
    ]} />) : <p>Chưa có thao tác xử lý.</p>}
  </>;
}
