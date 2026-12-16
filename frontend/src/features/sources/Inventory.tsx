import { useCommerceRefresh } from "../commerce/data";
import { parseOperatorTime } from "../../time";
import { identifierItem } from "../../components/IdentifierValue";
import { ImportOutlined, SearchOutlined } from "@ant-design/icons";
import { useEffect, useRef, useState } from "react";
import { Alert, App, Button, Descriptions, Drawer, Form, Input, Select, Space, Table, Tabs } from "antd";
import { useMutation } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { api, ApiError, sourceValidationMessage } from "../../api/client";
import type { Category, Page, Product, ServiceTier } from "../../api/contracts";
import { ErrorState, PageTitle, StatusTag } from "../../components/shared";
import { useCatalogOptions } from "../catalog/queries";
import { CatalogTable, option, QueryContent, useDebouncedSearch, operatorTime } from "../catalog/shared";
import { Allocations } from "./Allocations";
import { Procurement } from "./Procurement";
import { ProcurementResolutions } from "./ProcurementResolutions";
import { PilotBuyers, TelegramAlerts } from "./ProcurementTelegram";
import { SupplierCatalog } from "./SupplierCatalog";
import { Eligibility } from "./Eligibility";
import { LifecycleActions, SourceActionError, SourceNameField, SourceValidationModel, sourceOrigins } from "./Lifecycle";
import { DetailSection, human, rate, time } from "../operations/shared";

import { label, useSourceProfiles, useSourceRead, useSourceRefresh, type Discovery, type SourceRow } from "./data";
const origin = { MANUAL: "Thủ công", EXTERNAL_PURCHASED: "Mua từ nhà cung cấp" };
const statusOptions = ["ACTIVE", "DISABLED", "EXHAUSTED", "EXPIRED", "INVALID"].map(value => ({ value, label: label(value) }));
const listSize = 20;

function allowanceStatus(row: SourceRow) {
  const { claim, allowanceId, profileId, reviewRequired, publicEligible, internalOnly } = row.inventory;
  if (claim) return label(claim.state);
  if (internalOnly) return "Chỉ dùng nội bộ";
  if (!allowanceId) return "Chưa xác định định danh";
  if (reviewRequired) return "Cần rà soát hạn mức";
  if (publicEligible) return "Đủ điều kiện cho gói đã phát hành";
  return profileId ? "Không đủ điều kiện cho gói đã phát hành" : "Cần hồ sơ";
}

export function SourceInventory({ suppliers = false }: { suppliers?: boolean }) {
  const [params] = useSearchParams();
  const { hash } = useLocation();
  useEffect(() => {
    if (suppliers && (hash === "#supplier-catalog" || hash === "#procurement-purchase"))
      document.getElementById(hash.slice(1))?.scrollIntoView?.();
  }, [suppliers, hash]);
  return <SourceList key={String(suppliers) + params.toString()} suppliers={suppliers} scope={params} />;
}

function SourceList({ suppliers, scope }: { suppliers: boolean; scope: URLSearchParams }) {
  const [offerReview, setOfferReview] = useState(0);
  const [page, setPage] = useState(1);
  const [name, setName] = useState("");
  const [supplier, setSupplier] = useState("");
  const [sourceType, setSourceType] = useState<string>();
  const [status, setStatus] = useState<string | undefined>(() => statusOptions.find(option => option.value === scope.get("status"))?.value);
  const [productId, setProductId] = useState<string>();
  const [open, setOpen] = useState(false);
  const term = useDebouncedSearch(name);
  const reference = useDebouncedSearch(supplier);
  const params = new URLSearchParams({ limit: String(listSize), offset: String((page - 1) * listSize), includeTotal: "true" });
  if (scope.get("eligible") === "true") params.set("eligible", "true");
  if (scope.get("needsReview") === "true") params.set("needsReview", "true");
  for (const [key, value] of Object.entries({ name: term, supplierReference: reference,
    status, sourceType: suppliers ? "EXTERNAL_PURCHASED" : sourceType, productId })) {
    if (value) params.set(key, value);
  }
  const query = useSourceRead<Page<SourceRow>>(`/admin/sources?${params}`);
  const products = useCatalogOptions<Product>("products", { enabled: !suppliers });
  return <>
    <PageTitle title={suppliers ? "Nhà cung cấp" : "Kho nguồn"}
      description={suppliers ? "Xem thông tin nhà cung cấp ghi nhận trên các nguồn mua ngoài."
        : "Nhập thông tin truy cập từ nhà cung cấp và kiểm tra hạn mức riêng dành cho các gói đăng ký."}
      action={suppliers ? <Link to="/suppliers/connectors">Kết nối nguồn</Link>
        : <Button type="primary" icon={<ImportOutlined aria-hidden="true" />} onClick={() => setOpen(true)}>Nhập nguồn</Button>} />
    {suppliers && <SupplierCatalog offerReview={offerReview} />}
    {suppliers && <Procurement onOfferReview={() => {
      setOfferReview(value => value + 1);
      document.getElementById("supplier-catalog")?.scrollIntoView?.();
    }} />}
    {suppliers && <ProcurementResolutions />}
    {suppliers && <><TelegramAlerts /><PilotBuyers /></>}
    <CatalogTable query={query} page={page} setPage={setPage} width={suppliers ? 750 : 1090}
      empty={suppliers ? "Không có nguồn mua ngoài phù hợp với bộ lọc." : "Không có nguồn phù hợp với bộ lọc."}
      filtering={term !== name.trim() || reference !== supplier.trim()}
      toolbar={<>
        {(scope.has("eligible") || scope.has("needsReview")) && <Link to="/sources">Bỏ lọc {scope.has("eligible") ? "kho đủ điều kiện" : "nguồn cần rà soát"}</Link>}
        <Input prefix={<SearchOutlined aria-hidden="true" />} aria-label="Tìm theo tên nguồn" placeholder="Tìm theo tên nguồn" value={name} maxLength={200} allowClear
          onChange={event => { setName(event.target.value); setPage(1); }} />
        {suppliers ? <Input aria-label="Tham chiếu nhà cung cấp" placeholder="Tham chiếu nhà cung cấp chính xác" value={supplier} maxLength={160}
          allowClear onChange={event => { setSupplier(event.target.value); setPage(1); }} /> : <>
          <Select aria-label="Lọc theo loại nguồn" className="catalog-selector" allowClear placeholder="Tất cả loại nguồn" options={sourceOrigins}
            value={sourceType} onChange={value => { setSourceType(value); setPage(1); }} />
          <Select aria-label="Lọc theo trạng thái nguồn" className="catalog-status" allowClear placeholder="Tất cả trạng thái" options={statusOptions}
            value={status} onChange={value => { setStatus(value); setPage(1); }} />
          <QueryContent query={products}>{rows => <Select aria-label="Lọc theo sản phẩm" className="catalog-selector" allowClear showSearch
            optionFilterProp="label" placeholder="Tất cả sản phẩm" options={rows.map(option)} value={productId}
            onChange={value => { setProductId(value); setPage(1); }} />}</QueryContent>
        </>}
      </>}
      columns={[
        { title: "Nguồn", render: (_, row) => <Link to={`/sources/${row.id}`}>{row.name}</Link> },
        { title: "Sản phẩm / cấp dịch vụ", render: (_, row) => <>{row.inventory.productName ?? "Chưa xác định"}
          {row.inventory.tierName && <><br /><small>{row.inventory.tierName}</small></>}</> },
        ...(suppliers ? [] : [{ title: "Loại nguồn", render: (_: unknown, row: SourceRow) => origin[row.source_type] }]),
        { title: "Tham chiếu nhà cung cấp", render: (_, row) => row.inventory.supplierReference ?? (row.source_type === "MANUAL" ? "—" : "Chưa xác định") },
        { title: "Trạng thái nguồn", render: (_, row) => <StatusTag status={row.status} /> },
        { title: "Hạn mức", render: (_, row) => <Link to={`/sources/${row.id}?tab=${row.inventory.claim ? "allocation" : "eligibility"}`}
          aria-label={`Rà soát hạn mức của ${row.name}`}>{allowanceStatus(row)}</Link> },
        ...(!suppliers ? [
          { title: "Có hiệu lực đến", render: (_: unknown, row: SourceRow) => row.expires_at ? operatorTime(row.expires_at) : "Chưa xác định" },
          { title: "Dò mô hình", render: (_: unknown, row: SourceRow) => discoveryLabel(row.inventory.discovery) },
          { title: "Tình trạng thực thi", render: (_: unknown, row: SourceRow) => healthText(row) },
        ] : []),
      ]} />
    {open && <ImportSource close={() => setOpen(false)} />}
  </>;
}

interface ImportFields {
  name: string;
  sourceType: keyof typeof origin;
  categoryId: string;
  productId: string;
  serviceTierId: string;
  supplierReference?: string;
  baseUrl: string;
  apiKey: string;
  expiry?: string;
  validationModel?: string;
}

function ImportSource({ close }: { close: () => void }) {
  const [form] = Form.useForm<ImportFields>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>();
  const [validationModels, setValidationModels] = useState<string[]>([]);
  const submitting = useRef(false);
  const category = Form.useWatch("categoryId", form);
  const product = Form.useWatch("productId", form);
  const type = Form.useWatch("sourceType", form);
  const navigate = useNavigate();
  const refresh = useSourceRefresh();
  const categories = useCatalogOptions<Category>("categories", { filters: { status: "ACTIVE" } });
  const products = useCatalogOptions<Product>("products", { enabled: Boolean(category), filters: { categoryId: category, status: "ACTIVE" } });
  const tiers = useCatalogOptions<ServiceTier>("service-tiers", { parent: product, enabled: Boolean(product), filters: { status: "ACTIVE" } });
  async function submit(values: ImportFields) {
    if (submitting.current) return;
    submitting.current = true;
    const { categoryId: _category, expiry, supplierReference, ...body } = values;
    setSaving(true);
    setError(undefined);
    try {
      const source = await api.request<{ status: "SAVED"; id: string } | { status: "MODEL_SELECTION_REQUIRED"; models: string[] }>(
        "/admin/sources/validate-and-save", { method: "POST", body: {
        ...body, ...(expiry && { expiresAt: parseOperatorTime(expiry).toISOString() }),
        ...(values.sourceType === "EXTERNAL_PURCHASED" && supplierReference?.trim() && { supplierReference: supplierReference.trim() }),
      } });
      if (source.status === "MODEL_SELECTION_REQUIRED") {
        setValidationModels(source.models);
        return;
      }
      form.resetFields();
      void refresh();
      close();
      navigate(`/sources/${source.id}?tab=models`);
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === "source_validation_model_missing") {
        setValidationModels([]);
        form.setFieldValue("validationModel", undefined);
      }
      setError(failure);
    }
    finally {
      submitting.current = false;
      setSaving(false);
    }
  }
  return <Drawer open title="Nhập nguồn" size={500} onClose={saving ? undefined : close} closable={!saving} keyboard={!saving}
    footer={<Space><Button onClick={close} disabled={saving}>Hủy</Button>
      <Button type="primary" loading={saving} onClick={() => form.submit()}>Kiểm tra và lưu nguồn</Button></Space>}>
    <Form form={form} layout="vertical" initialValues={{ sourceType: "MANUAL" }} disabled={saving} onFinish={submit}
      onValuesChange={changes => {
        if ("baseUrl" in changes || "apiKey" in changes) {
          setValidationModels([]);
          form.setFieldValue("validationModel", undefined);
          setError(undefined);
        }
      }}>
      {error ? <SourceActionError error={error} close={close} /> : null}
      {saving && <p role="status">Đang kiểm tra điểm cuối và quyền truy cập mô hình…</p>}
      <Alert type="info" showIcon title="Xác thực chạy một phép thử phản hồi AI ngắn và có thể dùng hạn mức nhà cung cấp. Nguồn được lưu sau khi kiểm thử thành công." />
      <SourceNameField />
      <Form.Item name="sourceType" label="Loại nguồn" extra="Chọn Thủ công nếu bạn sở hữu quyền truy cập. Nguồn thủ công được ưu tiên khi phân bổ.">
        <Select options={sourceOrigins} />
      </Form.Item>
      {type === "EXTERNAL_PURCHASED" && <Form.Item name="supplierReference" label="Tham chiếu nhà cung cấp" preserve={false}
        extra="Nhập tên nhà cung cấp hoặc mã giao dịch mua. Điền thông tin xác thực vào trường khóa API."><Input maxLength={160} /></Form.Item>}
      <QueryContent query={categories}>{rows => <Form.Item name="categoryId" label="Danh mục" rules={[{ required: true }]}>
        <Select showSearch optionFilterProp="label" options={rows.map(option)} onChange={() => form.setFieldsValue({ productId: undefined, serviceTierId: undefined })} />
      </Form.Item>}</QueryContent>
      <Form.Item name="productId" label="Sản phẩm" rules={[{ required: true }]}>
        <Select showSearch optionFilterProp="label" options={products.data?.map(option)} disabled={!category}
          loading={Boolean(category) && products.isFetching} onChange={() => form.setFieldValue("serviceTierId", undefined)} />
      </Form.Item>
      {products.isError && <ErrorState error={products.error} retry={() => void products.refetch()} />}
      <Form.Item name="serviceTierId" label="Cấp dịch vụ" rules={[{ required: true }]}>
        <Select showSearch optionFilterProp="label" options={tiers.data?.map(option)} disabled={!product} loading={Boolean(product) && tiers.isFetching} />
      </Form.Item>
      {tiers.isError && <ErrorState error={tiers.error} retry={() => void tiers.refetch()} />}
      <Form.Item name="baseUrl" label="URL cơ sở" rules={[{ required: true, whitespace: true }]}
        extra="Nhập tiền tố API của nhà cung cấp, gồm /v1 nếu nhà cung cấp sử dụng.">
        <Input maxLength={2048} inputMode="url" autoComplete="off" placeholder="https://provider.example/v1" />
      </Form.Item>
      <Form.Item name="apiKey" label="Khóa API nhà cung cấp" rules={[{ required: true }]}>
        <Input type="password" autoComplete="new-password" maxLength={8192} />
      </Form.Item>
      <SourceValidationModel models={validationModels} />
      <Form.Item name="expiry" label="Hiệu lực khai báo" extra="Có thể để trống nếu chưa rõ. Cần xác minh hiệu lực để đủ điều kiện kinh doanh."
        rules={[{ validator: (_, value) => !value || Number.isFinite(Date.parse(value)) ? Promise.resolve() : Promise.reject(new Error("Nhập ngày giờ hợp lệ.")) }]}>
        <Input type="datetime-local" />
      </Form.Item>
      <p>Cần hạn mức và hồ sơ đã phê duyệt để đủ điều kiện kinh doanh.</p>
    </Form>
  </Drawer>;
}

function discoveryLabel(observation: Discovery) {
  if (observation.status === "SUCCESS") return observation.modelCount ? `${observation.modelCount} mô hình được báo cáo` : "Chưa có mô hình được báo cáo";
  return label(observation.status);
}

export function SourceDetail() {
  const { sourceId } = useParams();
  const pathname = `/admin/sources/${sourceId}`;
  const query = useSourceRead<SourceRow>(pathname);
  return <QueryContent query={query}>{source => <SourceRecord key={source.id} source={source} path={pathname} />}</QueryContent>;
}

function SourceRecord({ source, path }: { source: SourceRow; path: string }) {
  const refresh = useSourceRefresh();
  const { modal } = App.useApp();
  const refreshAccess = useCommerceRefresh();
  const disable = useMutation({ mutationFn: () => api.request(`${path}/disable`, { method: "POST", body: {} }), onSuccess: refreshAccess });
  const { inventory } = source;
  const [params, setParams] = useSearchParams();
  const requestedTab = params.get("tab");
  const activeTab = requestedTab && ["models", "eligibility", "allocation", "health"].includes(requestedTab) ? requestedTab : "overview";
  const profiles = useSourceProfiles<{ identity: { credentialRevisionId: string | null } }>(path, 1, activeTab === "overview");
  return <>
    <PageTitle title={source.name} description="Xem kết nối nguồn, kết quả dò mô hình và hạn mức."
      action={<Link to="/sources">Quay lại kho nguồn</Link>} />
    <Tabs activeKey={activeTab}
      onChange={tab => setParams(tab === "overview" ? {} : { tab }, { replace: true })} items={[
      { key: "overview", label: "Tổng quan", children: <section className="surface source-panel">
        <Descriptions column={1} items={[
          identifierItem("ID nguồn", source.id),
          identifierItem("ID phiên bản thông tin truy cập hiện tại", profiles.isError ? undefined : profiles.data?.identity.credentialRevisionId,
            profiles.isError ? "Không khả dụng" : profiles.isPending ? "Đang tải…" : "Chưa ghi nhận"),
          { key: "status", label: "Trạng thái nguồn", children: <StatusTag status={source.status} /> },
          { key: "origin", label: "Loại nguồn", children: origin[source.source_type] },
          { key: "product", label: "Sản phẩm", children: inventory.productName ?? "Chưa xác định" },
          { key: "tier", label: "Cấp dịch vụ khai báo", children: inventory.tierName ?? "Chưa xác định" },
          { key: "supplier", label: "Tham chiếu nhà cung cấp", children: inventory.supplierReference ?? "Chưa xác định" },
          { key: "base", label: "URL cơ sở", children: <code>{source.base_url}</code> },
          { key: "expires", label: "Hiệu lực khai báo", children: source.expires_at ? operatorTime(source.expires_at) : "Chưa xác định" },
        ]} />
        <LifecycleActions source={source} path={path} />
        {disable.isError && <ErrorState error={disable.error} />}
        {source.status !== "DISABLED" && <Button danger loading={disable.isPending} onClick={() => modal.confirm({
          title: "Tắt nguồn này?", content: source.allocation_state==="CURRENTLY_ASSIGNED" || inventory.claim?.state==="ALLOCATED"
            ? "Nguồn đang được gán hoặc có hạn mức đã phân bổ. Tắt nguồn có thể gián đoạn truy cập của khách hàng. Gói đăng ký và nghĩa vụ thanh toán hiện có vẫn được ghi nhận."
            : "Yêu cầu và phân bổ mới qua nguồn này sẽ bị chặn. Gói đăng ký và nghĩa vụ thanh toán hiện có vẫn được ghi nhận.",
          okText: "Tắt nguồn", okButtonProps: { danger: true }, onOk: () => disable.mutateAsync().then(() => undefined, () => undefined),
        })}>Tắt nguồn</Button>}
      </section> },
      { key: "models", label: "Mô hình", children: <Models source={source} path={path} /> },
      { key: "health", label: "Tình trạng", children: <SourceHealth source={source} /> },
      { key: "eligibility", label: "Điều kiện & lịch sử", children: <Eligibility source={source} path={path} /> },
      { key: "allocation", label: "Phân bổ", children: <Allocations source={source} active={activeTab === "allocation"} /> },
    ]} />
  </>;
}

function healthText(source: SourceRow) {
  return source.executionHealth ? human(source.executionHealth.state) : "Không khả dụng";
}

function SourceHealth({ source }: { source: SourceRow }) {
  const health = source.executionHealth;
  const field = (label: string, children: React.ReactNode) => ({ key: label, label, children: children ?? "Không khả dụng" });
  return <>
    <p className="metadata">Hiển thị hoạt động đã ghi nhận của phiên bản thông tin truy cập hiện tại. Hoạt động gần đây tính trong 24 giờ qua.</p>
    <DetailSection title="Bằng chứng từ lượt thực thi đã ghi nhận" items={[
      field("Tình trạng thực thi", healthText(source)),
      field("Kết quả gần nhất", health?.latestAt ? `${human(health.latestStatus)} · ${human(health.latestSignal)} · ${time(health.latestAt)}` : "Chưa ghi nhận quan sát"),
      field("Lượt thực thi thành công gần nhất", time(health?.lastSuccess)), field("Lượt thực thi thất bại gần nhất", time(health?.lastFailure)),
      field("Yêu cầu ghi nhận gần đây", health?.recentRequests), field("Lỗi gần đây", health?.recentFailures),
      field("Tỷ lệ thành công gần đây", health ? `${rate(health.recentSuccesses, health.recentRequests)} · ${health.recentSuccesses} trên ${health.recentRequests} lượt quan sát` : null),
      field("Xác thực / quyền tại nhà cung cấp", health ? `${health.authentication} / ${health.authorization}` : null),
      field("Bị giới hạn tần suất", health?.rateLimit), field("Đã xác nhận hết hạn mức", health?.quotaExhaustion),
      field("Sự cố kết nối hoặc truyền tải chưa xác nhận", health?.connectionProblems), field("Lượt quá thời gian chờ", health?.timeouts),
      field("Lỗi dịch vụ nhà cung cấp", health?.serviceFailures),
      field("Lịch sử", <Link to={`/usage?tab=history&sourceId=${source.id}`}>Xem lượt thực thi qua nguồn</Link>),
    ]} />
    <DetailSection title="Bằng chứng dò mô hình và xác thực" items={[
      field("Dò mô hình", discoveryLabel(source.inventory.discovery)),
      field("Kết quả dò mô hình gần nhất", time(source.inventory.discovery.observedAt)),
      field("Lần dò mô hình thành công gần nhất", time(source.inventory.discovery.successAt)),
      field("Xác thực khi nhập", source.importValidation
        ? <>Kiểm thử Responses đạt với <code>{source.importValidation.testedModel}</code> lúc {operatorTime(source.importValidation.validatedAt)}</>
        : "Chưa ghi nhận kiểm thử phiên bản hiện tại"),
      field("Mô hình", <Link to={`/sources/${source.id}?tab=models`}>Xem kết quả dò mô hình</Link>),
    ]} />
  </>;
}

function Models({ source, path }: { source: SourceRow; path: string }) {
  const refresh = useSourceRefresh();
  const fetchModels = useMutation({ mutationFn: () => api.request<Discovery & { diagnosticCode?: string }>(`${path}/discovery`, { method: "POST", body: {} }),
    onSettled: refresh });
  const observation = source.inventory.discovery;
  const diagnostic = fetchModels.data?.observedAt === observation.observedAt
    ? sourceValidationMessage(fetchModels.data?.diagnosticCode) : undefined;
  const previous = observation.status !== "SUCCESS" && observation.successAt;
  return <section className="surface source-panel">
    <Space orientation="vertical" size="middle" style={{ width: "100%" }}>
      <Button type="primary" loading={fetchModels.isPending} disabled={source.status !== "ACTIVE" || source.inventory.internalOnly}
        onClick={() => fetchModels.mutate()}>Dò mô hình</Button>
      {source.inventory.internalOnly && <Alert type="info" showIcon title="Nguồn nội bộ dùng quyền dò mô hình riêng." />}
      <p>Các mã này lấy từ danh sách mô hình của nhà cung cấp. Năng lực, hỗ trợ giao thức Responses và quyền sử dụng thương mại cần được rà soát riêng.</p>
      {source.importValidation && <p>Kiểm thử Responses đạt với <code>{source.importValidation.testedModel}</code> lúc {operatorTime(source.importValidation.validatedAt)}.</p>}
      {fetchModels.isError && <ErrorState error={fetchModels.error} />}
      <Alert type={["SUCCESS", "NEVER_DISCOVERED"].includes(observation.status) ? "info" : "warning"} showIcon
        title={diagnostic ?? discoveryLabel(observation)} description={observation.observedAt ? operatorTime(observation.observedAt) : undefined} />
      {observation.models !== null && <>
        {previous && <div><h2>Ghi nhận thành công trước đó</h2><p>{operatorTime(previous)}</p></div>}
        <Table rowKey="id" size="small" dataSource={observation.models.map(id => ({ id }))}
          pagination={{ pageSize: 20, showSizeChanger: false, hideOnSinglePage: true }}
          columns={[{ title: "Mã mô hình", dataIndex: "id", render: id => <code>{id}</code> }]}
          locale={{ emptyText: "Nhà cung cấp phản hồi thành công nhưng danh sách mô hình trống." }} />
      </>}
    </Space>
  </section>;
}
