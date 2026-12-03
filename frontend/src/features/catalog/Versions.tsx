import { Alert, App, Button, Descriptions, Drawer, Form, Input, Popconfirm, Select, Space } from "antd";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ApiError } from "../../api/client";
import type { Plan, PlanInventory, PlanPublication, PlanVersion, ProductModel } from "../../api/contracts";
import { ErrorState, StatusTag } from "../../components/shared";
import { useCatalogMutation, useCatalogOptions, useCatalogPage, useCatalogRecord } from "./queries";
import { CatalogTable, QueryContent, RequirementsDetails, utc } from "./shared";
import { durationLabel, validPrice } from "./terms";

export function Inventory({ plan }: { plan: Plan }) {
  const stock = useCatalogRecord<PlanInventory>("inventory", plan.commercial_kind === "SUBSCRIPTION" ? plan.id : undefined, plan.id);
  return <section className="surface catalog-section" aria-labelledby="plan-inventory-heading">
    <h2 id="plan-inventory-heading">Plan inventory</h2>
    {plan.commercial_kind === "LEGACY_CREDIT" ? <p>Inventory is not applicable to historical Credit plans.</p>
      : stock.isError ? <>
        <p>Inventory unavailable.</p>
        <ErrorState error={stock.error} retry={() => void stock.refetch()} />
      </> : stock.data ? <>
        <Descriptions size="small" column={1} items={[
          { key: "stock", label: "Available inventory", children: `${stock.data.stockQuantity} eligible allowance units` },
          { key: "scope", label: "Stock scope", children: "Public" },
          { key: "checked", label: "Evaluated", children: utc(stock.data.evaluatedAt) },
          { key: "version", label: "Evaluated version", children: stock.data.planVersionId
            ? <Link to={`/catalog/plans/${plan.id}?versionId=${stock.data.planVersionId}`}>View version</Link> : "None" },
        ]} />
        <p className="metadata">{stock.data.unavailableReason === "CATALOG_NOT_FOR_NEW_SALE"
          ? "Inventory is not applicable for new sales until the catalog is eligible."
          : stock.data.purchaseEnabled ? "Purchase enabled." : "Purchases are disabled during commerce maintenance."}
          {" "}Stock reflects the eligibility checks at the evaluation time.</p>
        <Button loading={stock.isFetching} onClick={() => void stock.refetch()}>Refresh inventory</Button>
      </> : <p role="status">Loading inventory…</p>}
  </section>;
}

export function PlanVersions({ plan }: { plan: Plan }) {
  const [params, setParams] = useSearchParams();
  const [page, setPage] = useState(1);
  const [publishing, setPublishing] = useState(false);
  const detail = params.get("versionId") ?? undefined;
  const versions = useCatalogPage<PlanVersion>("versions", page, { parent: plan.id });
  const publishable = plan.commercial_kind === "SUBSCRIPTION" && plan.status === "ACTIVE" && Boolean(plan.service_tier_id);
  return <section className="catalog-history" aria-labelledby="version-history-heading">
    <h2 id="version-history-heading">Version history</h2>
    <CatalogTable query={versions} page={page} setPage={setPage} empty="No published or retired versions."
      toolbar={publishable && <Button type="primary" onClick={() => setPublishing(true)}>Publish new version</Button>}
      columns={[
        { title: "Version", render: (_, row) => <Link to={`?versionId=${row.id}`}>v{row.version}</Link> },
        { title: "Price", render: (_, row) => <span>{row.price_amount} {row.currency}</span> },
        { title: "Duration", render: (_, row) => durationLabel(row.duration_seconds) },
        { title: "Model rights", render: (_, row) => row.model_rights.length },
        { title: "Status", dataIndex: "publication_status", render: value => <StatusTag status={value} /> },
        { title: "Published (UTC)", render: (_, row) => row.published_at ? utc(row.published_at) : "—" },
      ]} />
    {detail && <VersionDetail key={detail} plan={plan} id={detail} close={() => setParams({})} />}
    {publishing && <PublishVersion plan={plan} close={() => setPublishing(false)}
      published={id => { setPublishing(false); setPage(1); setParams({ versionId: id }); }} />}
  </section>;
}

function VersionDetail({ plan, id, close }: { plan: Plan; id: string; close: () => void }) {
  const query = useCatalogRecord<PlanVersion>("versions", id, plan.id);
  const retire = useCatalogMutation();
  const { message } = App.useApp();
  return <Drawer open size={620} title="Plan version details" onClose={() => { if (!retire.isPending) close(); }}
    keyboard={!retire.isPending} maskClosable={!retire.isPending}>
    <QueryContent query={query}>{version => <>
      <Descriptions className="catalog-details" column={1} size="small" bordered items={[
        { key: "version", label: "Version", children: `v${version.version}` },
        { key: "id", label: "ID", children: <code>{version.id}</code> },
        { key: "status", label: "Status", children: <StatusTag status={version.publication_status} /> },
        { key: "price", label: "Price", children: `${version.price_amount} ${version.currency}` },
        { key: "duration", label: "Duration", children: durationLabel(version.duration_seconds) },
        { key: "created", label: "Created", children: utc(version.created_at) },
        { key: "published", label: "Published", children: version.published_at ? utc(version.published_at) : "—" },
      ]} />
      <h2>Model rights</h2>
      <ul>{version.model_rights.map(right => <li key={right.productModelId}><code>{right.publicModelId}</code></li>)}</ul>
      {version.tier_snapshot && <>
        <h2>Service tier at publication</h2>
        <p>{version.tier_snapshot.name} · <code>{version.tier_snapshot.code}</code></p>
        {version.tier_snapshot.description && <p>{version.tier_snapshot.description}</p>}
        <RequirementsDetails requirements={version.tier_snapshot.requirements} />
      </>}
      {retire.isError && <ErrorState error={retire.error} />}
      {version.publication_status === "PUBLISHED" && plan.commercial_kind === "SUBSCRIPTION" &&
        <Popconfirm title="Retire this version?" description="Retirement removes it from new sales. Existing subscriptions retain their terms."
          okText="Retire version" onConfirm={() => retire.mutateAsync({ resource: "versions", parent: plan.id, id, values: {}, retire: true })
            .then(() => { message.success("Version retired."); }, () => undefined)}>
          <Button danger loading={retire.isPending}>Retire version</Button>
        </Popconfirm>}
    </>}</QueryContent>
  </Drawer>;
}

type PublicationFields = { priceAmount: string; modelIds: string[] };

function PublishVersion({ plan, close, published }: { plan: Plan; close: () => void; published: (id: string) => void }) {
  const models = useCatalogOptions<ProductModel>("models", { parent: plan.product_id, filters: { status: "ACTIVE" } });
  const [summary, setSummary] = useState<PublicationFields>();
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const mutation = useCatalogMutation<PlanVersion>();
  const pending = useRef(false);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const { message } = App.useApp();
  useEffect(() => { if (summary) reviewHeading.current?.focus(); }, [summary]);
  const options = models.data?.filter(model => model.protocol === "OPENAI_RESPONSES")
    .map(model => ({ value: model.id, label: model.public_model_id })) ?? [];
  async function publish() {
    if (!summary || pending.current || !plan.service_tier_id || plan.duration_seconds === null) return;
    const values: PlanPublication = {
      serviceTierId: plan.service_tier_id, durationSeconds: plan.duration_seconds,
      priceAmount: summary.priceAmount, currency: "XTR",
      modelRights: summary.modelIds.map(productModelId => ({ productModelId })),
    };
    pending.current = true;
    try {
      const version = await mutation.mutateAsync({ resource: "versions", parent: plan.id, values });
      message.success("Version published.");
      published(version.id);
    } catch {
      // Keep the reviewed terms available for correction.
    } finally {
      pending.current = false;
    }
  }
  return <Drawer open size={620} title="Publish new plan version" onClose={() => { if (!pending.current) close(); }}
    keyboard={!mutation.isPending} maskClosable={!mutation.isPending}>
    {mutation.isError && <ErrorState error={mutation.error} />}
    {mutation.error instanceof ApiError && (mutation.error.statusCode === 0 || mutation.error.statusCode >= 500) &&
      <p className="metadata">Refresh version history before retrying if the publication outcome is unclear.</p>}
    <div hidden={Boolean(summary)}>
      <Form<PublicationFields> layout="vertical" requiredMark={false} scrollToFirstError={{ focus: true }}
        onFinish={values => {
          mutation.reset();
          setModelPickerOpen(false);
          setSummary(values);
        }}>
        <Form.Item name="priceAmount" label="Price amount (XTR)" extra="Enter the whole amount in XTR (Telegram Stars)."
          rules={[{ required: true }, { validator: async (_, value: string) => {
            if (value && !validPrice(value)) throw new Error("Enter a whole XTR amount from 0 to 9223372036854775807.");
          } }]}>
          <Input inputMode="numeric" maxLength={19} />
        </Form.Item>
        {models.isError && <ErrorState error={models.error} retry={() => void models.refetch()} />}
        <Form.Item name="modelIds" label="Model rights" extra="Select 1–200 active models configured for this product."
          rules={[{ required: true, type: "array", min: 1, max: 200 }]}>
          <Select mode="multiple" showSearch optionFilterProp="label" options={options}
            open={modelPickerOpen && !summary} onOpenChange={setModelPickerOpen}
            loading={models.isPending} notFoundContent={models.isPending ? "Loading models…" : "No active supported models"} />
        </Form.Item>
        <Space>
          <Button type="primary" htmlType="submit" disabled={models.isError || !options.length}>Review publication</Button>
          <Button onClick={close}>Cancel</Button>
        </Space>
      </Form>
    </div>
    {summary && <section aria-labelledby="publish-summary-heading">
      <h2 id="publish-summary-heading" ref={reviewHeading} tabIndex={-1}>Review publication</h2>
      <Descriptions className="catalog-details" size="small" bordered column={1} items={[
        { key: "plan", label: "Plan", children: plan.name },
        { key: "price", label: "Price", children: `${summary.priceAmount} XTR` },
        { key: "duration", label: "Duration", children: durationLabel(plan.duration_seconds) },
        { key: "rights", label: "Model rights", children: <ul>{summary.modelIds.map(id =>
          <li key={id}><code>{options.find(model => model.value === id)?.label ?? id}</code></li>)}</ul> },
      ]} />
      <Alert showIcon type="warning" title="Publishing retires the previous published version."
        description="Existing subscriptions retain their published terms. Supplier authorization, protocol verification and eligible inventory are evaluated separately." />
      <Space wrap className="catalog-actions">
        <Button disabled={mutation.isPending} onClick={() => setSummary(undefined)}>Back to edit</Button>
        <Button type="primary" loading={mutation.isPending} onClick={() => void publish()}>Publish version</Button>
      </Space>
    </section>}
  </Drawer>;
}
