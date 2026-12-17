import { useState } from "react";
import { Alert, Button, Form, InputNumber, Modal, Switch, Table, Tag } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import { ErrorState } from "../../components/shared";
import { durationLabel } from "../catalog/terms";

type PriceSettings = { priceVnd: number | null; enabled: boolean };
type Plan = PriceSettings & { planVersionId: string; name: string; version: number; durationSeconds: number };
type Listing = { webEnabled: boolean; plans: Plan[] };

const path = "/admin/sepay/plan-prices";
const queryKey = ["sepay-plan-prices"];
const money = new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND" });

function PriceEditor({ plan, close }: { plan: Plan; close: () => void }) {
  const [form] = Form.useForm<PriceSettings>();
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: (body: PriceSettings) => api.request(`${path}/${plan.planVersionId}`, { method: "POST", body }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey });
      close();
    },
  });

  return <Modal open title={`Sửa giá bán · ${plan.name} (v${plan.version})`}
    okText="Lưu" cancelText="Hủy" onOk={() => form.submit()} confirmLoading={save.isPending}
    closable={!save.isPending} keyboard={!save.isPending} maskClosable={!save.isPending}
    cancelButtonProps={{ disabled: save.isPending }} onCancel={close}>
    {save.isError && <ErrorState error={save.error} />}
    <Form form={form} layout="vertical" disabled={save.isPending}
      initialValues={{ priceVnd: plan.priceVnd, enabled: plan.enabled }} onFinish={values => save.mutate(values)}>
      <Form.Item label="Giá bán (VND)" name="priceVnd" rules={[{
        type: "integer", required: true, min: 1000, max: 100000000,
        message: "Nhập số nguyên từ 1.000 đến 100.000.000 đồng.",
      }]}>
        <InputNumber />
      </Form.Item>
      <Form.Item label="Mở bán" name="enabled" valuePropName="checked">
        <Switch checkedChildren="Bật" unCheckedChildren="Tắt" />
      </Form.Item>
    </Form>
  </Modal>;
}

export function SePayPlanPrices() {
  const [editing, setEditing] = useState<Plan>();
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => api.request<Listing>(path, { signal }),
  });

  return <section className="surface" aria-labelledby="sepay-plan-prices-title">
    <h2 id="sepay-plan-prices-title">Gói đang bán trên web</h2>
    <p>Giá và trạng thái mở bán này cũng áp dụng trên Telegram khi kênh đó bật thanh toán SePay.</p>
    {query.isError ? <ErrorState error={query.error} retry={() => void query.refetch()} /> : <>
      {query.data?.webEnabled === false && <Alert type="info" showIcon title="Thanh toán SePay trên web đang tắt." />}
      <Table<Plan> rowKey="planVersionId" size="small" loading={query.isPending} scroll={{ x: 550 }}
        dataSource={query.data?.plans ?? []} pagination={{ pageSize: 10, hideOnSinglePage: true }}
        locale={{ emptyText: "Chưa có phiên bản gói đã công bố." }}
        columns={[
          { title: "Gói", render: (_, plan) => `${plan.name} (v${plan.version})` },
          { title: "Thời hạn", render: (_, plan) => durationLabel(plan.durationSeconds) },
          { title: "Giá bán", render: (_, plan) => plan.priceVnd === null ? "Chưa đặt giá" : money.format(plan.priceVnd) },
          { title: "Mở bán", render: (_, plan) => plan.enabled ? <Tag color="green">Bật</Tag> : <Tag>Tắt</Tag> },
          { title: "Thao tác", render: (_, plan) => <Button onClick={() => setEditing(plan)}>Sửa</Button> },
        ]} />
    </>}
    {editing && <PriceEditor plan={editing} close={() => setEditing(undefined)} />}
  </section>;
}
