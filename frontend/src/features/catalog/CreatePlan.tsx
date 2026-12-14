import { Alert, App, Button, Drawer, Form, Input, Select, Space, Switch } from "antd";
import { useId, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { ApiError } from "../../api/client";
import type { Plan, PlanPublication, PlanVersion, ServiceTier } from "../../api/contracts";
import { ErrorState } from "../../components/shared";
import { catalogList } from "../../providers/data";
import { useCatalogMutation } from "./queries";
import { NameField, option } from "./shared";
import { durationLabel, durationUnits, durationSeconds, maxDuration, units, type DurationUnit } from "./terms";
import { inheritedAccess, PublicationPriceField } from "./Versions";

interface CreateFields {
  serviceTierId?: string;
  name: string;
  unit: DurationUnit;
  duration: string;
  publish: boolean;
  priceAmount?: string;
}

interface Submission {
  name: string;
  serviceTierId: string;
  durationSeconds: number;
  priceAmount?: string;
}

const uncertain = (error: unknown) => !(error instanceof ApiError) || error.statusCode === 0 || error.statusCode >= 500;
const planHref = (id: string, versionId?: string) => `/catalog/plans/${id}${versionId ? `?versionId=${versionId}` : ""}`;

export function CreatePlan({ productId, tiers, tier, close }: { productId: string; tiers: ServiceTier[]; tier?: string; close: () => void }) {
  const [form] = Form.useForm<CreateFields>();
  const formId = useId();
  const navigate = useNavigate();
  const { message } = App.useApp();
  const create = useCatalogMutation<Plan>();
  const publish = useCatalogMutation<PlanVersion>();
  const [code] = useState(() => "PLAN_" + crypto.randomUUID().replaceAll("-", "").toUpperCase());
  const editedName = useRef(false);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<Plan>();
  const [unconfirmed, setUnconfirmed] = useState<Submission>();
  const [publication, setPublication] = useState<"ready" | "unconfirmed">();
  const [checkedEmpty, setCheckedEmpty] = useState(false);
  const [error, setError] = useState<unknown>();
  const [notice, setNotice] = useState<string>();
  const [price, setPrice] = useState<string>();
  const publishNow = Form.useWatch("publish", form) ?? true;
  const selectedTier = tiers.find(row => row.id === tier) ?? (tiers.length === 1 ? tiers[0] : undefined);

  function openPlan(plan: Plan, version?: PlanVersion) {
    close();
    navigate(planHref(plan.id, version?.id));
  }

  async function work(action: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try { await action(); }
    catch (failure) { setError(failure); }
    finally { pending.current = false; setBusy(false); }
  }

  async function publishInitial(plan: Plan, amount: string) {
    if (!plan.service_tier_id || plan.duration_seconds === null) throw new Error("Điều khoản đã lưu của gói không khả dụng.");
    const values: PlanPublication & { initialOnly: true } = {
      serviceTierId: plan.service_tier_id, durationSeconds: plan.duration_seconds,
      priceAmount: amount, currency: "XTR", initialOnly: true,
    };
    try {
      const version = await publish.mutateAsync({ resource: "versions", parent: plan.id, values });
      if (!version?.id) throw new Error("Phản hồi phát hành chưa đầy đủ.");
      message.success("Đã tạo gói và phát hành phiên bản đầu tiên.");
      openPlan(plan, version);
    } catch (failure) {
      setPublication(uncertain(failure) ? "unconfirmed" : "ready");
      throw failure;
    }
  }

  async function createPlan(submission: Submission, immediately: boolean) {
    const { priceAmount, ...terms } = submission;
    let plan: Plan;
    setCheckedEmpty(false);
    try {
      plan = await create.mutateAsync({ resource: "plans", parent: productId, values: { ...terms, code } });
      if (!plan?.id) throw new Error("Phản hồi tạo gói chưa đầy đủ.");
    } catch (failure) {
      if (uncertain(failure) || unconfirmed) setUnconfirmed(submission);
      throw failure;
    }
    setUnconfirmed(undefined);
    if (priceAmount === undefined) {
      message.success("Đã tạo gói.");
      openPlan(plan);
      return;
    }
    setCreated(plan);
    setPrice(priceAmount);
    setPublication("ready");
    if (immediately) await publishInitial(plan, priceAmount);
  }

  const checkPlan = () => work(async () => {
    if (!unconfirmed) return;
    setCheckedEmpty(false);
    const [plan] = (await catalogList<Plan>("plans", { parent: productId, limit: 1, offset: 0, filters: { code } })).data;
    if (!plan) {
      setCheckedEmpty(true);
      setNotice("Chưa thấy gói. Bạn có thể kiểm tra lại hoặc thử lại cùng yêu cầu tạo.");
    } else if (unconfirmed.priceAmount === undefined) {
      message.success("Đã tìm thấy gói vừa tạo.");
      openPlan(plan);
    } else {
      setCreated(plan);
      setUnconfirmed(undefined);
      setPrice(unconfirmed.priceAmount);
      setPublication("unconfirmed");
      setNotice("Đã tìm thấy gói. Hãy kiểm tra lịch sử phiên bản trước khi phát hành.");
    }
  });

  const checkPublication = () => work(async () => {
    if (!created) return;
    const [version] = (await catalogList<PlanVersion>("versions", { parent: created.id, limit: 1, offset: 0 })).data;
    if (version) {
      message.info("Đã tìm thấy lịch sử. Hãy xem phiên bản hiện có.");
      openPlan(created, version);
    } else {
      setPublication("ready");
      setNotice("Chưa thấy phiên bản nào. Nếu thử lại, phiên bản đã phát hành trong lúc chờ sẽ được giữ nguyên.");
    }
  });

  return <Drawer open size={520} title="Tạo gói dịch vụ" closable={!busy} keyboard={!busy}
    mask={{ closable: !busy }} onClose={() => { if (!pending.current) close(); }}>
    {error ? <ErrorState error={error} /> : null}
    {notice && <Alert type="info" showIcon title={notice} />}
    {created ? <>
      <Alert type="warning" showIcon title={publication === "unconfirmed" ? "Đã tạo gói. Chưa xác nhận được việc phát hành." : "Đã tạo gói và đang chờ phát hành phiên bản đầu tiên."}
        description={`${created.name} · ${price} XTR`} />
      <Space wrap className="catalog-actions">
        <Button disabled={busy} onClick={() => void checkPublication()}>Kiểm tra lịch sử phiên bản</Button>
        {publication === "ready" && price !== undefined && <Button type="primary" loading={busy}
          onClick={() => void work(() => publishInitial(created, price))}>Phát hành phiên bản đầu tiên</Button>}
        <Link to={planHref(created.id)} onClick={event => { if (pending.current) event.preventDefault(); else close(); }}>Mở gói đã lưu</Link>
      </Space>
    </> : unconfirmed ? <>
      <Alert type="warning" showIcon title="Chưa xác nhận được việc tạo gói."
        description="Hãy kiểm tra gói ban đầu trước khi tạo gói khác. Thử lại tại đây sẽ dùng cùng mã tham chiếu." />
      <Space wrap className="catalog-actions">
        <Button type="primary" loading={busy} onClick={() => void checkPlan()}>Kiểm tra gói đã tạo</Button>
        {checkedEmpty && <Button disabled={busy} onClick={() => void work(() => createPlan(unconfirmed, false))}>Thử lại yêu cầu tạo</Button>}
      </Space>
    </> : <Form<CreateFields> form={form} name={formId} layout="vertical" requiredMark={false} disabled={busy} scrollToFirstError={{ focus: true }}
      initialValues={{ serviceTierId: selectedTier?.id, name: selectedTier?.name, unit: "days", duration: "", publish: true }}
      onValuesChange={(changed, values) => {
        if ("name" in changed) editedName.current = true;
        if (!editedName.current && ("serviceTierId" in changed || "unit" in changed || "duration" in changed)) {
          const serviceTier = tiers.find(row => row.id === values.serviceTierId);
          const seconds = durationSeconds(values.duration, values.unit);
          const suffix = seconds ? " - " + durationLabel(seconds) : "";
          form.setFieldValue("name", serviceTier ? serviceTier.name.slice(0, 200 - suffix.length).trimEnd() + suffix : "");
        }
      }}
      onFinish={({ name, duration, unit, serviceTierId, publish, priceAmount }) => {
        const seconds = durationSeconds(duration, unit);
        if (seconds && serviceTierId) void work(() => createPlan({
          name: name.trim(), serviceTierId, durationSeconds: seconds, priceAmount: publish ? priceAmount : undefined,
        }, true));
      }}>
      {!tiers.length && <Alert type="info" showIcon title="Cần chọn một cấp dịch vụ đang hoạt động." />}
      <Form.Item name="serviceTierId" label="Cấp dịch vụ" rules={[{ required: true }]}>
        <Select showSearch optionFilterProp="label" options={tiers.map(option)} />
      </Form.Item>
      <NameField />
      <Form.Item name="unit" label="Đơn vị thời hạn" rules={[{ required: true }]}>
        <Select options={Object.entries(durationUnits).map(([value, label]) => ({ value, label }))} />
      </Form.Item>
      <Form.Item name="duration" label="Thời hạn" dependencies={["unit"]}
        extra="Dùng số nguyên. Chọn giây để nhập chính xác thời hạn có nhiều đơn vị."
        rules={[{ required: true }, ({ getFieldValue }) => ({
          validator: async (_, value: string) => {
            const unit = getFieldValue("unit") as DurationUnit;
            if (value && durationSeconds(value, unit) === null)
              throw new Error(`Nhập số nguyên từ 1 đến ${maxDuration / units[unit]} theo đơn vị đã chọn.`);
          },
        })]}>
        <Input inputMode="numeric" maxLength={9} />
      </Form.Item>
      {publishNow && <PublicationPriceField label="Giá ban đầu (XTR)" />}
      <p>{inheritedAccess}</p>
      <Form.Item name="publish" label="Phát hành phiên bản đầu tiên" valuePropName="checked"
        extra={publishNow ? undefined : "Bạn có thể đặt giá khi phát hành phiên bản đầu tiên."}>
        <Switch />
      </Form.Item>
      <Space wrap>
        <Button type="primary" htmlType="submit" loading={busy} disabled={!tiers.length}>{publishNow ? "Tạo và phát hành gói" : "Tạo gói dịch vụ"}</Button>
        <Button disabled={busy} onClick={close}>Hủy</Button>
      </Space>
    </Form>}
  </Drawer>;
}
