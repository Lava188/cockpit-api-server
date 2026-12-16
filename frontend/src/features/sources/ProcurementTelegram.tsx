import { useState } from "react";
import { Alert, Button, Form, Input, Modal, Space, Table, Tag } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, errorText } from "../../api/client";
import { QueryContent } from "../catalog/shared";
import { when } from "../commerce/shared";
import { sourceKey } from "./data";
import { workerReason } from "./reasons";

const base = "/admin/procurement";
const alertsPath = `${base}/alerts`;
const recipientsPath = `${alertsPath}/recipients`;
const pilotPath = `${base}/pilot-buyers`;

const kinds = {
  JOB: "Đơn mua", REVIEW: "Cần đối soát", ADMISSION: "Điều kiện mua", SOURCE: "Nguồn",
  AGEING: "Khoản giữ lâu", DIGEST: "Tổng hợp", TEST: "Tin thử",
} as const;
const senderStatus = {
  RUNNING: "Đang gửi cảnh báo",
  OFF: "Chưa gửi được: backend chưa bật bot Telegram",
  BOT_UNAVAILABLE: "Bot Telegram không dùng được, kiểm tra token",
} as const;
// Delivery statuses come from the refreshed list, independently of the test request.
const alertStatus = new Map([
  ["PENDING", "Đang chờ gửi"], ["QUEUED", "Đang chờ gửi"], ["RETRY", "Chờ gửi lại"],
  ["SENDING", "Đang gửi"], ["LEASED", "Đang gửi"], ["SENT", "Đã gửi"],
  ["FAILED", "Lỗi"], ["DEAD", "Lỗi"], ["CANCELLED", "Đã hủy"],
]);

interface Recipient {
  id: string;
  chatId: string;
  enabled: boolean;
  updatedAt: string;
  pendingCount: number;
  failedCount: number;
  lastDelivery: { status: "SENT" | "FAILED"; at: string; error: string | null; kind: keyof typeof kinds } | null;
  lastError: string | null;
}
interface AlertOverview {
  recipients: Recipient[];
  recent: { id: string; kind: keyof typeof kinds; reason: string | null; status: string; createdAt: string; reference: string | null }[];
  sender: { state: keyof typeof senderStatus; reason?: string };
}
interface PilotBuyer {
  id: string;
  botId: string;
  buyerId: string;
  note: string | null;
  enabled: boolean;
  updatedAt: string;
  customer: string | null;
}

const decimalIdRules = [{
  required: true, pattern: /^[1-9][0-9]*$/, message: "Nhập ID dưới dạng số nguyên dương.",
}];
const enabledTag = (enabled: boolean) => <Tag color={enabled ? "green" : undefined}>{enabled ? "Bật" : "Tắt"}</Tag>;

function Reason({ code }: { code?: string | null }) {
  if (!code) return "—";
  const { label, hint } = workerReason(code);
  return <span title={hint}>{label}</span>;
}

export function TelegramAlerts() {
  const client = useQueryClient();
  const queryKey = [sourceKey, "procurement", "alerts", api.sessionRevision()];
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => api.request<AlertOverview>(alertsPath, { signal }),
    refetchInterval: 10000,
  });
  const refresh = () => client.invalidateQueries({ queryKey });
  const [adding, setAdding] = useState(false);
  const [testNotice, setTestNotice] = useState("");
  const [form] = Form.useForm<{ chatId: string }>();
  const add = useMutation({
    mutationFn: (body: { chatId: string }) => api.request(recipientsPath, { method: "POST", body }),
    onSuccess: () => {
      setAdding(false);
      void refresh();
    },
  });
  const update = useMutation({
    mutationFn: (recipient: Recipient) => api.request<Recipient>(`${recipientsPath}/${recipient.id}`, {
      method: "PATCH", body: { enabled: !recipient.enabled },
    }),
    onSettled: refresh,
  });
  const test = useMutation({
    mutationFn: (recipient: Recipient) => api.request<{ alertId: string; status: string; replayed: boolean }>(
      `${recipientsPath}/${recipient.id}/test`, { method: "POST", body: {} },
    ),
    onMutate: () => setTestNotice(""),
    onSuccess: ({ replayed }) => {
      setTestNotice(replayed ? "Đã xếp hàng tin thử (lặp lại trong 10 phút)" : "Đã xếp hàng tin thử");
    },
    onSettled: refresh,
  });
  const busy = update.isPending || test.isPending;

  return <section className="surface commerce-section" aria-labelledby="procurement-alerts-heading">
    <h2 id="procurement-alerts-heading">Cảnh báo Telegram</h2>
    <QueryContent query={query}>{data => query.isError ? null : <>
      <div className="toolbar">
        <span role="status">{senderStatus[data.sender.state] ?? "Chưa rõ trạng thái gửi cảnh báo"}</span>
        <Button onClick={() => { form.resetFields(); add.reset(); setAdding(true); }}>Thêm Chat ID</Button>
      </div>
      {testNotice && <Alert type="success" title={testNotice} showIcon />}
      {(update.isError || test.isError) && <Alert type="error" title={errorText(update.error ?? test.error)} showIcon />}
      <Table size="small" rowKey="id" dataSource={data.recipients} pagination={false} scroll={{ x: 780 }}
        locale={{ emptyText: "Chưa có Chat ID nhận cảnh báo." }} columns={[
          { title: "Chat ID", dataIndex: "chatId" },
          { title: "Trạng thái", render: (_, row) => enabledTag(row.enabled) },
          { title: "Tin gần nhất", render: (_, row) => {
            const delivery = row.lastDelivery;
            const error = delivery?.error ?? row.lastError;
            if (!delivery) return error ? <>Lỗi · <Reason code={error} /></> : "—";
            return <>
              {delivery.status === "SENT" ? "Đã gửi" : "Lỗi"} · {when(delivery.at)}
              {delivery.status === "FAILED" && error && <div><Reason code={error} /></div>}
            </>;
          } },
          { title: "Đang chờ gửi", dataIndex: "pendingCount" },
          { title: "Lỗi 7 ngày", dataIndex: "failedCount" },
          { title: "Thao tác", render: (_, row) => <Space wrap>
            <Button size="small" disabled={busy || !row.enabled} onClick={() => { update.reset(); test.mutate(row); }}>Gửi thử</Button>
            <Button size="small" disabled={busy} onClick={() => { test.reset(); update.mutate(row); }}>
              {row.enabled ? "Tắt" : "Bật"}
            </Button>
          </Space> },
        ]} />
      <h3>Cảnh báo gần đây</h3>
      <Table size="small" rowKey="id" pagination={false} scroll={{ x: 520 }}
        dataSource={[...data.recent].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, 20)}
        locale={{ emptyText: "Chưa có cảnh báo." }} columns={[
          { title: "Loại", render: (_, row) => kinds[row.kind] ?? "Cảnh báo" },
          { title: "Lý do", render: (_, row) => <Reason code={row.reason} /> },
          { title: "Trạng thái", render: (_, row) => alertStatus.get(row.status) ?? "Chưa rõ" },
          { title: "Thời gian", render: (_, row) => when(row.createdAt) },
        ]} />
    </>}</QueryContent>
    <Modal open={adding} title="Thêm Chat ID" okText="Lưu" cancelText="Hủy"
      onOk={() => form.submit()} onCancel={() => setAdding(false)}
      okButtonProps={{ loading: add.isPending, disabled: query.isError }}
      cancelButtonProps={{ disabled: add.isPending }} closable={!add.isPending}
      mask={{ closable: false }} keyboard={!add.isPending}>
      {add.isError && <Alert type="error" title={errorText(add.error)} showIcon />}
      <Form name="alert-recipient" layout="vertical" form={form}
        onFinish={body => { if (!add.isPending && !query.isError) add.mutate(body); }}>
        <Form.Item name="chatId" label="Chat ID" rules={decimalIdRules}
          extra="Mở bot của shop trên Telegram và bấm Start trước, nếu không bot không nhắn được.">
          <Input inputMode="numeric" />
        </Form.Item>
      </Form>
    </Modal>
  </section>;
}

export function PilotBuyers() {
  const client = useQueryClient();
  const queryKey = [sourceKey, "procurement", "pilot-buyers", api.sessionRevision()];
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => api.request<{ items: PilotBuyer[] }>(pilotPath, { signal }),
  });
  const refresh = () => client.invalidateQueries({ queryKey });
  const [adding, setAdding] = useState(false);
  const [form] = Form.useForm<{ botId: string; buyerId: string; note?: string }>();
  const add = useMutation({
    mutationFn: (body: { botId: string; buyerId: string; note?: string }) =>
      api.request<PilotBuyer & { created: boolean }>(pilotPath, { method: "POST", body }),
    onSuccess: () => {
      setAdding(false);
      void refresh();
    },
  });
  const update = useMutation({
    mutationFn: (buyer: PilotBuyer) => api.request<PilotBuyer>(`${pilotPath}/${buyer.id}`, {
      method: "PATCH", body: { enabled: !buyer.enabled },
    }),
    onSettled: refresh,
  });

  return <section className="surface commerce-section" aria-labelledby="procurement-pilot-heading">
    <h2 id="procurement-pilot-heading">Khách được phép mua tự động</h2>
    <div className="toolbar">
      <span>Chỉ những khách trong danh sách này mới khiến hệ thống tự mua nguồn khi hết hàng. Quyền thanh toán Telegram được kiểm tra riêng.</span>
      <Button disabled={!query.isSuccess} onClick={() => { form.resetFields(); add.reset(); setAdding(true); }}>Thêm khách</Button>
    </div>
    <QueryContent query={query}>{data => query.isError ? null : <>
      {update.isError && <Alert type="error" title={errorText(update.error)} showIcon />}
      <Table size="small" rowKey="id" dataSource={data.items} pagination={false} scroll={{ x: 860 }}
        locale={{ emptyText: "Chưa có khách trong danh sách." }} columns={[
          { title: "Bot ID", dataIndex: "botId" },
          { title: "Telegram ID khách", dataIndex: "buyerId" },
          { title: "Tên khách", render: (_, row) => row.customer || "—" },
          { title: "Ghi chú", render: (_, row) => row.note || "—" },
          { title: "Trạng thái", render: (_, row) => enabledTag(row.enabled) },
          { title: "Cập nhật", render: (_, row) => when(row.updatedAt) },
          { title: "Thao tác", render: (_, row) => <Button size="small" danger={row.enabled}
            disabled={update.isPending} onClick={() => update.mutate(row)}>
            {row.enabled ? "Thu hồi quyền" : "Bật lại"}
          </Button> },
        ]} />
    </>}</QueryContent>
    <Modal open={adding} title="Thêm khách" okText="Lưu" cancelText="Hủy"
      onOk={() => form.submit()} onCancel={() => setAdding(false)}
      okButtonProps={{ loading: add.isPending, disabled: query.isError }}
      cancelButtonProps={{ disabled: add.isPending }} closable={!add.isPending}
      mask={{ closable: false }} keyboard={!add.isPending}>
      {add.isError && <Alert type="error" title={errorText(add.error)} showIcon />}
      <Form name="procurement-pilot" layout="vertical" form={form}
        onFinish={({ botId, buyerId, note }) => {
          if (!add.isPending && !query.isError)
            add.mutate({ botId, buyerId, ...(note?.trim() && { note: note.trim() }) });
        }}>
        <Form.Item name="botId" label="Bot ID" rules={decimalIdRules}><Input inputMode="numeric" /></Form.Item>
        <Form.Item name="buyerId" label="Telegram ID khách" rules={decimalIdRules}><Input inputMode="numeric" /></Form.Item>
        <Form.Item name="note" label="Ghi chú" rules={[{ max: 120, message: "Ghi chú tối đa 120 ký tự." }]}>
          <Input.TextArea maxLength={120} />
        </Form.Item>
      </Form>
    </Modal>
  </section>;
}
