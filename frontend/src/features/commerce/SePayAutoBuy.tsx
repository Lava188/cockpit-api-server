import { useState } from "react";
import { Alert, Button, Form, InputNumber, Modal, Select, Switch, Table, Tag } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import { ErrorState } from "../../components/shared";

type Choice = { offerId: string; accountId: string; title: string; supplier: string; account: string; autoApprove: boolean };
type Rule = { enabled: boolean; offerId: string; accountId: string; maxCostVnd: string; dailyLimit: number; maxOpen: number };
type Plan = { planVersionId: string; name: string; version: number; rule: Rule | null; choices: Choice[] };
type Recent = { reference: string; planName: string; amountVnd: string; state: string; reason?: string; paidAt?: string | null };
type Settings = { available?: boolean; plans: Plan[]; recent: Recent[] };
type Values = { choice: string; enabled: boolean; maxCostVnd: number; dailyLimit: number; maxOpen: number };

const path = "/admin/sepay/autobuy";
const queryKey = ["sepay-autobuy"];
const money = new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND" });
const choiceId = (choice: { offerId: string; accountId: string }) => `${choice.offerId}:${choice.accountId}`;
const states: Record<string, { text: string; color?: string }> = {
  awaiting_payment: { text: "Chờ khách chuyển tiền" },
  paid: { text: "Đã nhận tiền, đang hỏi giá", color: "blue" },
  quoting: { text: "Đang hỏi giá nguồn", color: "blue" },
  buying: { text: "Đang mua và kiểm tra key", color: "blue" },
  done: { text: "Đã mua, chuyển sang giao key", color: "green" },
  failed: { text: "Cần Admin xử lý", color: "red" },
};
const reasons: Record<string, string> = {
  AMOUNT_MISMATCH: "Khách chuyển sai số tiền",
  LATE_PAYMENT: "Khách chuyển sau khi mã QR hết hạn",
  BEFORE_CHECKOUT: "Giao dịch có trước khi tạo mã QR",
  BANK_SCOPE_MISMATCH: "Sai tài khoản nhận",
  TRANSFER_CONFLICT: "Giao dịch ngân hàng bị trùng mã",
  ADMIN_TOOK_OVER: "Admin đã tự xử lý giao dịch",
  TIMEOUT: "Quá 25 phút chưa có key",
  PRICE_ABOVE_LIMIT: "Giá nguồn cao hơn mức trần",
  QUOTE_FAILED: "Không lấy được giá từ nguồn",
  QUOTE_UNAVAILABLE: "Không lấy được giá từ nguồn",
  PURCHASE_REFUSED: "Hệ thống không cho đặt mua (ngân sách hoặc chính sách)",
  SUPPLIER_DID_NOT_SELL: "Nguồn không bán (hết hàng hoặc thiếu số dư)",
  PURCHASE_NEEDS_CHECK: "Lần mua cần kiểm tra tay",
  KEY_UNUSABLE: "Nguồn trả key không dùng được",
  KEY_FAILED_CHECK: "Key mua về không qua kiểm tra",
  KEY_NOT_APPROVED: "Key mua về không qua bước tự duyệt",
  KEY_NOT_SELLABLE: "Key mua về không đủ điều kiện bán cho gói này",
  RULE_OFF: "Tự mua đã bị tắt trước khi kịp mua",
  DAILY_LIMIT: "Đã hết lượt tự mua trong ngày",
  TOO_MANY_OPEN: "Đang có quá nhiều đơn tự mua cùng lúc",
};

function RuleEditor({ plan, close }: { plan: Plan; close: () => void }) {
  const [form] = Form.useForm<Values>();
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: ({ choice, ...values }: Values) => {
      const [offerId, accountId] = choice.split(":");
      return api.request(path, { method: "POST", body: { planVersionId: plan.planVersionId, offerId, accountId, ...values } });
    },
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey });
      close();
    },
  });
  const selected = Form.useWatch("choice", form);
  const enabled = Form.useWatch("enabled", form);
  const blocked = enabled && plan.choices.some(c => choiceId(c) === selected && !c.autoApprove);
  const rule = plan.rule;

  return <Modal open title={`Tự mua key khi hết hàng · ${plan.name} (v${plan.version})`}
    okText="Lưu" cancelText="Hủy" onOk={() => form.submit()} confirmLoading={save.isPending}
    okButtonProps={{ disabled: blocked }}
    closable={!save.isPending} keyboard={!save.isPending} maskClosable={!save.isPending}
    cancelButtonProps={{ disabled: save.isPending }} onCancel={close}>
    <p>Khi kho hết key của gói này, khách vẫn thấy mã QR. Chỉ sau khi khách chuyển đủ tiền, hệ thống mới mua 1 key từ nguồn,
      kiểm tra rồi giao. Nếu không mua được, giao dịch chuyển vào mục cần xử lý để bạn quyết định hoàn tiền.</p>
    {save.isError && <ErrorState error={save.error} />}
    {blocked && <Alert type="warning" showIcon style={{ marginBottom: 16 }}
      title="Nhà cung cấp này chưa bật “Tự duyệt key”. Hãy bật ở trang Nhà cung cấp trước." />}
    <Form form={form} layout="vertical" disabled={save.isPending} onFinish={values => save.mutate(values)}
      initialValues={rule ? { choice: choiceId(rule), enabled: rule.enabled, maxCostVnd: Number(rule.maxCostVnd),
        dailyLimit: rule.dailyLimit, maxOpen: rule.maxOpen } : { enabled: false, dailyLimit: 5, maxOpen: 2 }}>
      <Form.Item label="Mua từ" name="choice" rules={[{ required: true, message: "Chọn sản phẩm của nguồn." }]}>
        <Select placeholder="Chọn sản phẩm của nguồn"
          options={plan.choices.map(c => ({ value: choiceId(c), label: `${c.supplier} · ${c.title} · ${c.account}` }))} />
      </Form.Item>
      <Form.Item label="Giá mua tối đa mỗi key (VND)" name="maxCostVnd"
        extra="Nguồn báo giá cao hơn mức này thì không mua."
        rules={[{ type: "integer", required: true, min: 1, max: 1000000000, message: "Nhập số đồng nguyên, lớn hơn 0." }]}>
        <InputNumber style={{ width: "100%" }} />
      </Form.Item>
      <Form.Item label="Số đơn tự mua tối đa mỗi ngày" name="dailyLimit"
        rules={[{ type: "integer", required: true, min: 1, max: 100000, message: "Nhập số nguyên từ 1." }]}>
        <InputNumber style={{ width: "100%" }} />
      </Form.Item>
      <Form.Item label="Số đơn chờ cùng lúc tối đa" name="maxOpen" extra="Tính cả mã QR chưa thanh toán còn hạn."
        rules={[{ type: "integer", required: true, min: 1, max: 1000, message: "Nhập số nguyên từ 1 đến 1.000." }]}>
        <InputNumber style={{ width: "100%" }} />
      </Form.Item>
      <Form.Item label="Bật tự mua" name="enabled" valuePropName="checked">
        <Switch checkedChildren="Bật" unCheckedChildren="Tắt" />
      </Form.Item>
    </Form>
  </Modal>;
}

export function SePayAutoBuy() {
  const [editing, setEditing] = useState<Plan>();
  const query = useQuery({ queryKey, queryFn: ({ signal }) => api.request<Settings>(path, { signal }), refetchInterval: 15000 });
  if (query.data?.available === false) return null;

  return <section className="surface" aria-labelledby="sepay-autobuy-title">
    <h2 id="sepay-autobuy-title">Tự mua key khi hết hàng</h2>
    <p>Cấu hình theo từng gói. Gói chưa bật thì khi hết hàng khách chỉ gửi được yêu cầu chờ như trước.</p>
    {query.isError ? <ErrorState error={query.error} retry={() => void query.refetch()} /> : <>
      <Table<Plan> rowKey="planVersionId" size="small" loading={query.isPending} scroll={{ x: 650 }}
        dataSource={query.data?.plans ?? []} pagination={{ pageSize: 10, hideOnSinglePage: true }}
        locale={{ emptyText: "Chưa có gói đang mở bán." }}
        columns={[
          { title: "Gói", render: (_, plan) => `${plan.name} (v${plan.version})` },
          { title: "Tự mua", render: (_, plan) => plan.rule?.enabled ? <Tag color="green">Bật</Tag> : <Tag>Tắt</Tag> },
          { title: "Giá mua tối đa", render: (_, plan) => plan.rule ? money.format(Number(plan.rule.maxCostVnd)) : "—" },
          { title: "Tối đa/ngày", render: (_, plan) => plan.rule?.dailyLimit ?? "—" },
          { title: "Thao tác", render: (_, plan) => plan.choices.length
            ? <Button onClick={() => setEditing(plan)}>Cấu hình</Button>
            : "Chưa có sản phẩm nguồn nào gắn với gói này" },
        ]} />
      {Boolean(query.data?.recent.length) && <>
        <h3>Đơn tự mua gần đây</h3>
        <Table<Recent> rowKey="reference" size="small" scroll={{ x: 650 }}
          dataSource={query.data?.recent} pagination={{ pageSize: 10, hideOnSinglePage: true }}
          columns={[
            { title: "Mã đơn", dataIndex: "reference" },
            { title: "Gói", dataIndex: "planName" },
            { title: "Giá bán", render: (_, row) => money.format(Number(row.amountVnd)) },
            { title: "Trạng thái", render: (_, row) => <Tag color={states[row.state]?.color}>{states[row.state]?.text ?? row.state}</Tag> },
            { title: "Lý do", render: (_, row) => row.reason ? reasons[row.reason] ?? row.reason : "—" },
          ]} />
      </>}
    </>}
    {editing && <RuleEditor plan={editing} close={() => setEditing(undefined)} />}
  </section>;
}
