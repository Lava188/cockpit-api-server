import { identifierItem } from "../../components/IdentifierValue";
import { Alert, App, Button, Descriptions, Drawer, Form, Input, Popconfirm, Space } from "antd";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ApiError } from "../../api/client";
import type { Plan, PlanInventory, PlanPublication, PlanVersion, Product, ServiceTier } from "../../api/contracts";
import { ErrorState, StatusTag } from "../../components/shared";
import { useCatalogMutation, useCatalogPage, useCatalogRecord } from "./queries";
import { CatalogTable, QueryContent, RequirementsDetails, operatorTime } from "./shared";
import { durationLabel, validPrice } from "./terms";

export function Inventory({ plan }: { plan: Plan }) {
  const stock = useCatalogRecord<PlanInventory>("inventory", plan.commercial_kind === "SUBSCRIPTION" ? plan.id : undefined, plan.id);
  return <section className="surface catalog-section" aria-labelledby="plan-inventory-heading">
    <h2 id="plan-inventory-heading">Tồn kho của gói</h2>
    {plan.commercial_kind === "LEGACY_CREDIT" ? <p>Tồn kho không áp dụng cho các gói Credit cũ.</p>
      : stock.isError ? <>
        <p>Không xem được tồn kho.</p>
        <ErrorState error={stock.error} retry={() => void stock.refetch()} />
      </> : stock.data ? <>
        <Descriptions size="small" column={1} items={[
          { key: "stock", label: "Tồn kho khả dụng", children: `${stock.data.stockQuantity} đơn vị hạn mức đủ điều kiện` },
          { key: "scope", label: "Phạm vi tồn kho", children: "Công khai" },
          { key: "checked", label: "Đã đánh giá", children: operatorTime(stock.data.evaluatedAt) },
          { key: "version", label: "Phiên bản được đánh giá", children: stock.data.planVersionId
            ? <Link to={`/catalog/plans/${plan.id}?versionId=${stock.data.planVersionId}`}>Xem phiên bản</Link> : "Không có" },
        ]} />
        <p className="metadata">{stock.data.unavailableReason === "CATALOG_NOT_FOR_NEW_SALE"
          ? "Tồn kho chỉ áp dụng cho giao dịch mới khi danh mục đủ điều kiện mở bán."
          : stock.data.purchaseEnabled ? "Đã bật mua hàng." : "Tạm dừng mua hàng trong thời gian bảo trì."}
          {" "}Tồn kho phản ánh kết quả kiểm tra tại thời điểm đánh giá.</p>
        <Button loading={stock.isFetching} onClick={() => void stock.refetch()}>Làm mới tồn kho</Button>
      </> : <p role="status">Đang tải tồn kho…</p>}
  </section>;
}

export const inheritedAccess = "Các mô hình đủ điều kiện được kế thừa từ nguồn được gán.";

export function PlanVersions({ plan }: { plan: Plan }) {
  const [params, setParams] = useSearchParams();
  const [page, setPage] = useState(1);
  const [publishing, setPublishing] = useState(false);
  const detail = params.get("versionId") ?? undefined;
  const versions = useCatalogPage<PlanVersion>("versions", page, { parent: plan.id });
  const publishable = plan.commercial_kind === "SUBSCRIPTION" && plan.status === "ACTIVE" && Boolean(plan.service_tier_id);
  return <section className="catalog-history" aria-labelledby="version-history-heading">
    <h2 id="version-history-heading">Lịch sử phiên bản</h2>
    <CatalogTable query={versions} page={page} setPage={setPage} empty="Chưa có phiên bản đã phát hành hoặc đã ngừng bán."
      toolbar={publishable && <Button type="primary" onClick={() => setPublishing(true)}>Phát hành phiên bản mới</Button>}
      columns={[
        { title: "Phiên bản", render: (_, row) => <Link to={`?versionId=${row.id}`}>v{row.version}</Link> },
        { title: "Giá", render: (_, row) => <span>{row.price_amount} {row.currency}</span> },
        { title: "Thời hạn", render: (_, row) => durationLabel(row.duration_seconds) },
        { title: "Quyền truy cập mô hình", render: (_, row) => row.model_access_policy === "INHERIT_SOURCE"
          ? "Kế thừa từ nguồn" : "Quyền mô hình được chỉ định trước đây" },
        { title: "Trạng thái", dataIndex: "publication_status", render: value => <StatusTag status={value} /> },
        { title: "Đã phát hành", render: (_, row) => row.published_at ? operatorTime(row.published_at) : "—" },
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
  return <Drawer open size="min(620px, 100vw)" title="Chi tiết phiên bản gói" onClose={() => { if (!retire.isPending) close(); }}
    keyboard={!retire.isPending} maskClosable={!retire.isPending}>
    <QueryContent query={query}>{version => <>
      <Descriptions className="catalog-details" column={1} size="small" bordered items={[
        identifierItem("ID phiên bản gói", version.id),
        identifierItem("ID gói dịch vụ", version.plan_id),
        { key: "version", label: "Phiên bản", children: `v${version.version}` },
        { key: "status", label: "Trạng thái", children: <StatusTag status={version.publication_status} /> },
        { key: "price", label: "Giá", children: `${version.price_amount} ${version.currency}` },
        { key: "duration", label: "Thời hạn", children: durationLabel(version.duration_seconds) },
        { key: "created", label: "Ngày tạo", children: operatorTime(version.created_at) },
        { key: "published", label: "Đã phát hành", children: version.published_at ? operatorTime(version.published_at) : "—" },
      ]} />
      <h2>Quyền truy cập mô hình</h2>
      {version.model_access_policy === "INHERIT_SOURCE" ? <p>{inheritedAccess}</p> : <>
        <p>Quyền mô hình được chỉ định trước đây</p>
        {version.model_rights.length
          ? <ul>{version.model_rights.map(right => <li key={right.productModelId}><code>{right.publicModelId}</code></li>)}</ul>
          : <p>Chưa ghi nhận quyền truy cập mô hình.</p>}
      </>}
      {version.tier_snapshot && <>
        <h2>Cấp dịch vụ khi phát hành</h2>
        <p>{version.tier_snapshot.name} · <code>{version.tier_snapshot.code}</code></p>
        {version.tier_snapshot.description && <p>{version.tier_snapshot.description}</p>}
        <RequirementsDetails requirements={version.tier_snapshot.requirements} />
      </>}
      {retire.isError && <ErrorState error={retire.error} />}
      {version.publication_status === "PUBLISHED" && plan.commercial_kind === "SUBSCRIPTION" &&
        <Popconfirm title="Ngừng bán phiên bản này?" description="Phiên bản sẽ ngừng mở bán. Các gói đăng ký hiện có vẫn giữ điều khoản đã mua."
          okText="Ngừng bán phiên bản" onConfirm={() => retire.mutateAsync({ resource: "versions", parent: plan.id, id, values: {}, retire: true })
            .then(() => { message.success("Đã ngừng bán phiên bản."); }, () => undefined)}>
          <Button danger loading={retire.isPending}>Ngừng bán phiên bản</Button>
        </Popconfirm>}
    </>}</QueryContent>
  </Drawer>;
}

export function PublicationPriceField({ label = "Giá (XTR)" }: { label?: string }) {
  return <Form.Item name="priceAmount" label={label} extra="Nhập giá theo số nguyên XTR (Telegram Stars)."
    rules={[{ required: true }, { validator: async (_, value: string) => {
      if (value && !validPrice(value)) throw new Error("Nhập số nguyên XTR từ 0 đến 9223372036854775807.");
    } }]}>
    <Input inputMode="numeric" maxLength={19} />
  </Form.Item>;
}

type PublicationFields = { priceAmount: string };

function PublishVersion({ plan, close, published }: { plan: Plan; close: () => void; published: (id: string) => void }) {
  const product = useCatalogRecord<Product>("products", plan.product_id);
  const tier = useCatalogRecord<ServiceTier>("service-tiers", plan.service_tier_id ?? undefined, plan.product_id);
  const [summary, setSummary] = useState<PublicationFields>();
  const mutation = useCatalogMutation<PlanVersion>();
  const pending = useRef(false);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const { message } = App.useApp();
  useEffect(() => { if (summary) reviewHeading.current?.focus(); }, [summary]);
  async function publish() {
    if (!summary || pending.current || !plan.service_tier_id || plan.duration_seconds === null) return;
    const values: PlanPublication = {
      serviceTierId: plan.service_tier_id, durationSeconds: plan.duration_seconds,
      priceAmount: summary.priceAmount, currency: "XTR",
    };
    pending.current = true;
    try {
      const version = await mutation.mutateAsync({ resource: "versions", parent: plan.id, values });
      message.success("Đã phát hành phiên bản.");
      published(version.id);
    } catch {
      // Keep the reviewed terms available for correction.
    } finally {
      pending.current = false;
    }
  }
  return <Drawer open size={620} title="Phát hành phiên bản gói mới" onClose={() => { if (!pending.current) close(); }}
    keyboard={!mutation.isPending} maskClosable={!mutation.isPending}>
    {mutation.isError && <ErrorState error={mutation.error} />}
    {mutation.error instanceof ApiError && (mutation.error.statusCode === 0 || mutation.error.statusCode >= 500) &&
      <p className="metadata">Hãy làm mới lịch sử phiên bản trước khi thử lại nếu chưa rõ kết quả phát hành.</p>}
    <div hidden={Boolean(summary)}>
      <Form<PublicationFields> layout="vertical" requiredMark={false} scrollToFirstError={{ focus: true }}
        onFinish={values => {
          mutation.reset();
          setSummary(values);
        }}>
        <PublicationPriceField />
        {!summary && <p>{inheritedAccess}</p>}
        {product.isError && <ErrorState error={product.error} retry={() => void product.refetch()} />}
        {tier.isError && <ErrorState error={tier.error} retry={() => void tier.refetch()} />}
        <Space>
          <Button type="primary" htmlType="submit" loading={product.isPending || tier.isPending} disabled={!product.data || !tier.data}>Xem lại trước khi phát hành</Button>
          <Button onClick={close}>Hủy</Button>
        </Space>
      </Form>
    </div>
    {summary && <section aria-labelledby="publish-summary-heading">
      <h2 id="publish-summary-heading" ref={reviewHeading} tabIndex={-1}>Xem lại trước khi phát hành</h2>
      <Descriptions className="catalog-details" size="small" bordered column={1} items={[
        { key: "product", label: "Sản phẩm", children: product.data?.name },
        { key: "tier", label: "Cấp dịch vụ", children: tier.data?.name },
        { key: "plan", label: "Gói dịch vụ", children: plan.name },
        { key: "price", label: "Giá", children: `${summary.priceAmount} XTR` },
        { key: "duration", label: "Thời hạn", children: durationLabel(plan.duration_seconds) },
        { key: "access", label: "Quyền truy cập mô hình", children: inheritedAccess },
      ]} />
      <Alert showIcon type="warning" title="Phát hành sẽ ngừng bán phiên bản đang mở bán trước đó."
        description="Các gói đăng ký hiện có vẫn giữ điều khoản đã phát hành. Quyền từ nhà cung cấp, xác minh giao thức và tồn kho đủ điều kiện được đánh giá riêng." />
      <Space wrap className="catalog-actions">
        <Button disabled={mutation.isPending} onClick={() => setSummary(undefined)}>Quay lại chỉnh sửa</Button>
        <Button type="primary" loading={mutation.isPending} onClick={() => void publish()}>Phát hành phiên bản</Button>
      </Space>
    </section>}
  </Drawer>;
}
