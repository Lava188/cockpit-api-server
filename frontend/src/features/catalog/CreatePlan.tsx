import { Alert, App, Button, Drawer, Form, Input, Select, Space, Switch } from "antd";
import { useId, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { ApiError } from "../../api/client";
import type { Plan, PlanPublication, PlanVersion, ServiceTier } from "../../api/contracts";
import { ErrorState } from "../../components/shared";
import { catalogList } from "../../providers/data";
import { useCatalogMutation } from "./queries";
import { NameField, option } from "./shared";
import { durationLabel, durationSeconds, maxDuration, units, type DurationUnit } from "./terms";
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
    if (!plan.service_tier_id || plan.duration_seconds === null) throw new Error("The saved Plan terms are unavailable.");
    const values: PlanPublication & { initialOnly: true } = {
      serviceTierId: plan.service_tier_id, durationSeconds: plan.duration_seconds,
      priceAmount: amount, currency: "XTR", initialOnly: true,
    };
    try {
      const version = await publish.mutateAsync({ resource: "versions", parent: plan.id, values });
      if (!version?.id) throw new Error("The publication response was incomplete.");
      message.success("Plan created and initial version published.");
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
      if (!plan?.id) throw new Error("The Plan creation response was incomplete.");
    } catch (failure) {
      if (uncertain(failure) || unconfirmed) setUnconfirmed(submission);
      throw failure;
    }
    setUnconfirmed(undefined);
    if (priceAmount === undefined) {
      message.success("Plan created.");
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
      setNotice("The Plan is not visible yet. You can check again or retry the same creation.");
    } else if (unconfirmed.priceAmount === undefined) {
      message.success("The created Plan was found.");
      openPlan(plan);
    } else {
      setCreated(plan);
      setUnconfirmed(undefined);
      setPrice(unconfirmed.priceAmount);
      setPublication("unconfirmed");
      setNotice("The Plan was found. Check its version history before publishing.");
    }
  });

  const checkPublication = () => work(async () => {
    if (!created) return;
    const [version] = (await catalogList<PlanVersion>("versions", { parent: created.id, limit: 1, offset: 0 })).data;
    if (version) {
      message.info("Version history was found. Review the existing version.");
      openPlan(created, version);
    } else {
      setPublication("ready");
      setNotice("No version is visible yet. A retry will preserve any version published in the meantime.");
    }
  });

  return <Drawer open size={520} title="Create plan" closable={!busy} keyboard={!busy}
    mask={{ closable: !busy }} onClose={() => { if (!pending.current) close(); }}>
    {error ? <ErrorState error={error} /> : null}
    {notice && <Alert type="info" showIcon title={notice} />}
    {created ? <>
      <Alert type="warning" showIcon title={publication === "unconfirmed" ? "Plan created. Publication could not be confirmed." : "Plan created. Initial publication is pending."}
        description={`${created.name} · ${price} XTR`} />
      <Space wrap className="catalog-actions">
        <Button disabled={busy} onClick={() => void checkPublication()}>Check version history</Button>
        {publication === "ready" && price !== undefined && <Button type="primary" loading={busy}
          onClick={() => void work(() => publishInitial(created, price))}>Publish initial version</Button>}
        <Link to={planHref(created.id)} onClick={event => { if (pending.current) event.preventDefault(); else close(); }}>Open saved Plan</Link>
      </Space>
    </> : unconfirmed ? <>
      <Alert type="warning" showIcon title="Plan creation could not be confirmed."
        description="Check for the original Plan before starting another creation. A retry here keeps the same creation reference." />
      <Space wrap className="catalog-actions">
        <Button type="primary" loading={busy} onClick={() => void checkPlan()}>Check for created Plan</Button>
        {checkedEmpty && <Button disabled={busy} onClick={() => void work(() => createPlan(unconfirmed, false))}>Retry same creation</Button>}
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
      {!tiers.length && <Alert type="info" showIcon title="An active service tier is required." />}
      <Form.Item name="serviceTierId" label="Service tier" rules={[{ required: true }]}>
        <Select showSearch optionFilterProp="label" options={tiers.map(option)} />
      </Form.Item>
      <NameField />
      <Form.Item name="unit" label="Duration unit" rules={[{ required: true }]}>
        <Select options={Object.keys(units).map(value => ({ value, label: value[0].toUpperCase() + value.slice(1) }))} />
      </Form.Item>
      <Form.Item name="duration" label="Duration" dependencies={["unit"]}
        extra="Use whole units. Choose seconds for an exact mixed duration."
        rules={[{ required: true }, ({ getFieldValue }) => ({
          validator: async (_, value: string) => {
            const unit = getFieldValue("unit") as DurationUnit;
            if (value && durationSeconds(value, unit) === null)
              throw new Error(`Enter a whole number between 1 and ${maxDuration / units[unit]} in the selected unit.`);
          },
        })]}>
        <Input inputMode="numeric" maxLength={9} />
      </Form.Item>
      {publishNow && <PublicationPriceField label="Initial price (XTR)" />}
      <p>{inheritedAccess}</p>
      <Form.Item name="publish" label="Publish initial version" valuePropName="checked"
        extra={publishNow ? undefined : "Set the price later when publishing the first version."}>
        <Switch />
      </Form.Item>
      <Space wrap>
        <Button type="primary" htmlType="submit" loading={busy} disabled={!tiers.length}>{publishNow ? "Create and publish plan" : "Create plan"}</Button>
        <Button disabled={busy} onClick={close}>Cancel</Button>
      </Space>
    </Form>}
  </Drawer>;
}
