import { Alert, Button, Drawer, Input, Radio, Select, Space } from "antd";
import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { ApiError, api } from "../../api/client";
import type { Category, Plan, PlanVersion, Product, ServiceTier } from "../../api/contracts";
import { CopyableValue, identifierItem } from "../../components/IdentifierValue";
import { ErrorState } from "../../components/shared";
import { useCatalogPage, useCatalogRecord } from "../catalog/queries";
import { useDebouncedSearch } from "../catalog/shared";
import { durationLabel } from "../catalog/terms";
import { DetailSection, time } from "../operations/shared";
import { customerPath, subscriptionLink, useCommerceRead, type Customer, type Fulfillment } from "./data";

type Selection = { value: string; label: string };
type Strategy = "automatic" | "manual";
interface EligibleSource {
  id: string;
  name: string;
  origin: "MANUAL" | "EXTERNAL_PURCHASED";
  verifiedValidUntil: string;
}
const originLabel = (origin: EligibleSource["origin"]) => origin === "MANUAL" ? "Thủ công" : "Mua từ nhà cung cấp";
const sourceLabel = (source: EligibleSource) => source.name + " · " + originLabel(source.origin);
const sourcePageSize = 20;
interface GrantRequest {
  planVersionId: string;
  sourceId?: string;
  reason: string;
  operationId: string;
}
interface Preflight {
  blockReason: "CUSTOMER_DISABLED" | "PACKAGE_UNAVAILABLE" | "NO_ELIGIBLE_SOURCE" | null;
  sources: EligibleSource[];
  selectedSource: EligibleSource | null;
  hasMore: boolean;
  automaticSourceName: string | null;
  gatewayMode: "off" | "internal" | "commercial";
}
interface Issued extends Fulfillment {
  created: boolean;
  apiKey?: string;
  sourceName: string;
  startsAt: string;
  expiresAt: string;
  gatewayBaseUrl: string | null;
}
const blockText = {
  CUSTOMER_DISABLED: "Hãy bật tài khoản khách hàng này trước khi cấp gói đăng ký.",
  PACKAGE_UNAVAILABLE: "Chọn gói đang hoạt động có phiên bản đã phát hành.",
  NO_ELIGIBLE_SOURCE: "Không có nguồn đáp ứng điều kiện kinh doanh của gói. Hãy kiểm tra phê duyệt, hạn mức, hiệu lực và lượt gán trong kho nguồn.",
};

function PackageSelect<T extends { id: string; name: string }>({
  label, resource, parent, filters, disabled, value, change,
}: {
  label: string;
  resource: "categories" | "products" | "service-tiers" | "plans";
  parent?: string;
  filters?: Record<string, string>;
  disabled?: boolean;
  value?: Selection;
  change: (selection?: Selection, record?: T) => void;
}) {
  const fieldId = useId();
  const [search, setSearch] = useState("");
  const term = useDebouncedSearch(search);
  const query = useCatalogPage<T>(resource, 1, {
    parent, filters: { status: "ACTIVE", ...filters, search: term || undefined }, enabled: !disabled,
  });
  const rows = query.data?.data ?? [];
  const options = rows.map(row => ({ value: row.id, label: row.name }));
  if (value && !options.some(option => option.value === value.value)) options.unshift(value);
  return <div className="grant-field"><label htmlFor={fieldId}>{label}</label>
    <Select id={fieldId} aria-label={label} value={value?.value} disabled={disabled} allowClear showSearch filterOption={false}
      onSearch={setSearch} options={options} loading={query.isFetching || search.trim() !== term}
      placeholder={disabled ? "Chọn trường phía trên trước" : "Tìm theo tên"}
      onChange={(id, option) => change(id && option && !Array.isArray(option) ? option : undefined, rows.find(row => row.id === id))}
      notFoundContent={query.isFetching ? "Đang tìm…" : query.isError ? "Tìm kiếm không khả dụng" : "Không tìm thấy kết quả"} />
    {query.isError && <ErrorState error={query.error} retry={() => void query.refetch()} />}
  </div>;
}

export function GrantSubscription({ customer, close, refresh }: { customer: Customer; close: () => void; refresh: () => void }) {
  const [category, setCategory] = useState<Selection>();
  const [product, setProduct] = useState<Selection>();
  const [tier, setTier] = useState<Selection>();
  const [plan, setPlan] = useState<Plan>();
  const [strategy, setStrategy] = useState<Strategy>("automatic");
  const [source, setSource] = useState<EligibleSource>();
  const [sourcePage, setSourcePage] = useState(0);
  const sourceFieldId = useId();
  const [sourceSearch, setSourceSearch] = useState("");
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState<unknown>();
  const [issued, setIssued] = useState<Issued>();
  const pending = useRef(false);
  const operation = useRef<GrantRequest>(null);
  const term = useDebouncedSearch(sourceSearch);
  const root = customerPath(customer.id) + "/complimentary-subscription-grants";
  const versionId = plan?.current_version_id ?? undefined;
  const version = useCatalogRecord<PlanVersion>("versions", versionId, plan?.id);
  const manual = strategy === "manual";
  const searchPending = sourceSearch.trim() !== term;
  const page = searchPending ? 0 : sourcePage;
  const query = new URLSearchParams({ planVersionId: versionId ?? "", strategy });
  if (manual) {
    query.set("limit", String(sourcePageSize));
    query.set("offset", String(page * sourcePageSize));
    if (term) query.set("search", term);
    if (source) query.set("selectedSourceId", source.id);
  }
  const preflight = useCommerceRead<Preflight>(root + "/preflight?" + query,
    Boolean(versionId) && !issued && !uncertain, manual && !busy ? 30_000 : false);
  const choices = preflight.data?.sources ?? [];
  const selected = preflight.data?.selectedSource;
  const checking = preflight.isFetching || searchPending;
  const ready = Boolean(customer.active && version.data && preflight.data && !preflight.data.blockReason
    && (!manual || (source && selected?.id === source.id)) && !checking && !preflight.isError && reason.trim());

  function clearSource() {
    setSource(undefined);
    setSourceSearch("");
    setSourcePage(0);
  }

  useEffect(() => {
    if (!manual || !source || busy || uncertain || issued || checking || !preflight.isSuccess || selected?.id === source.id) return;
    setSource(undefined);
    setConfirm(false);
    setError(new Error("Nguồn đã chọn không còn đủ điều kiện. Hãy chọn nguồn đủ điều kiện khác."));
  }, [manual, source, busy, uncertain, issued, checking, preflight.isSuccess, selected]);

  async function submit() {
    if (pending.current || !versionId || (!ready && !uncertain)) return;
    pending.current = true;
    setBusy(true);
    setError(undefined);
    operation.current ??= {
      planVersionId: versionId,
      sourceId: manual ? source?.id : undefined,
      reason: reason.trim(),
      operationId: crypto.randomUUID(),
    };
    try {
      const result = await api.request<Issued>(root, { method: "POST", body: operation.current });
      if (!result.entitlementId || !result.allocationId || !result.expiresAt ||
        (result.created && !result.apiKey)) throw new Error("Phản hồi cấp gói chưa đầy đủ.");
      setIssued(result);
      setUncertain(false);
      refresh();
    } catch (failure) {
      const conflict = failure instanceof ApiError && failure.code === "grant_selected_source_unavailable";
      const ambiguous = !conflict && (uncertain || !(failure instanceof ApiError) || failure.statusCode === 0 ||
        failure.statusCode === 401 || failure.statusCode >= 500);
      setUncertain(ambiguous);
      setError(failure);
      if (!ambiguous) {
        operation.current = null;
        if (conflict) {
          clearSource();
          setConfirm(false);
        }
        void preflight.refetch();
      }
    } finally {
      setBusy(false);
      pending.current = false;
    }
  }

  return <Drawer open size={520} title="Cấp gói đăng ký" closable={!busy} keyboard={!busy}
    mask={{ closable: !busy }} onClose={() => { if (!pending.current) close(); }}>
    {error != null && <ErrorState error={error} />}
    {issued ? <>
      <Alert showIcon type="success" title="Đã cấp gói đăng ký miễn phí"
        description={issued.apiKey ? "Sao chép khóa API giới hạn theo gói trước khi đóng bảng này." :
          "Đã ghi nhận cấp gói. Nếu bàn giao bị gián đoạn, hãy mở gói đăng ký và chọn liên kết khóa giới hạn theo gói để cấp lại."} />
      <DetailSection title="Cấu hình cho khách hàng" items={[
        { key: "customer", label: "Khách hàng", children: customer.name },
        { key: "package", label: "Gói dịch vụ", children: `${plan?.name} · Phiên bản ${version.data?.version}` },
        { key: "dates", label: "Hiệu lực", children: `${time(issued.startsAt)} đến ${time(issued.expiresAt)}` },
        { ...identifierItem("ID phân bổ", issued.allocationId), label: "ID phân bổ" },
        { key: "source", label: "Nguồn", children: issued.sourceName },
        { key: "base", label: "URL cơ sở Gateway", children: issued.gatewayBaseUrl
          ? <CopyableValue label="URL cơ sở Gateway" value={issued.gatewayBaseUrl} /> : "Không khả dụng · chưa cấu hình URL dành cho khách hàng" },
        ...(issued.apiKey ? [{ key: "key", label: "Khóa API giới hạn theo gói", children: <CopyableValue label="Khóa API giới hạn theo gói" value={issued.apiKey} /> }] : []),
      ]} />
      <p>Cấu hình URL cơ sở Gateway và khóa API giới hạn theo gói trong tác nhân AI tương thích Responses của khách hàng. Gửi khóa qua kênh riêng đã được phê duyệt.</p>
      <Space wrap><Link to={subscriptionLink(customer.id, issued.entitlementId)}>Mở gói đăng ký</Link><Button onClick={close}>Hoàn tất</Button></Space>
    </> : confirm ? <>
      <Alert showIcon type="info" title="Xác nhận cấp miễn phí"
        description="Thao tác sẽ gán một nguồn riêng và bắt đầu thời hạn gói. Khoản cấp này không ghi nhận thanh toán." />
      {(preflight.data?.gatewayMode === "off" || preflight.data?.gatewayMode === "internal") &&
        <Alert showIcon type="warning" title="Chế độ hiện tại không hỗ trợ truy cập Gateway thương mại"
          description="Hiệu lực của gói bắt đầu ngay khi được cấp." />}
      <DetailSection title="Thông tin cấp gói" items={[
        { key: "customer", label: "Khách hàng", children: customer.name },
        { key: "package", label: "Gói dịch vụ", children: [category?.label, product?.label, tier?.label, plan?.name].join(" / ") },
        { key: "version", label: "Điều khoản đã mua", children: version.data && `Phiên bản ${version.data.version} · ${durationLabel(version.data.duration_seconds)}` },
        { key: "source", label: "Cách chọn nguồn", children: source ? sourceLabel(source) : "Tự động · chọn từ kho đủ điều kiện khi cấp" },
        { key: "reason", label: "Lý do cấp", children: reason.trim() },
      ]} />
      {uncertain && <Alert showIcon type="warning" title="Chưa xác nhận được kết quả cấp gói"
        description={<>Thử lại cùng thao tác để kiểm tra gói đã được cấp hay chưa. {operation.current && <CopyableValue label="mã tham chiếu thao tác" value={operation.current.operationId} />}</>} />}
      {preflight.data?.blockReason && !uncertain && <Alert showIcon type="warning" title={blockText[preflight.data.blockReason]} />}
      <Space wrap className="catalog-actions">
        <Button disabled={busy || uncertain} onClick={() => { setConfirm(false); setError(undefined); }}>Quay lại</Button>
        <Button type="primary" loading={busy} disabled={!ready && !uncertain} onClick={() => void submit()}>{uncertain ? "Thử lại cùng thao tác" : "Cấp gói"}</Button>
      </Space>
    </> : <div className="grant-form">
      <Alert showIcon type="info" title={`Cấp miễn phí cho ${customer.name}`}
        description="Dùng để cấp thử hoặc tặng khách hàng. Nghiệm thu nội bộ và giao gói đã thanh toán có quy trình riêng." />
      <PackageSelect<Category> label="Danh mục" resource="categories" value={category} change={value => {
        setCategory(value); setProduct(undefined); setTier(undefined); setPlan(undefined); clearSource();
      }} />
      <PackageSelect<Product> key={category?.value} label="Sản phẩm" resource="products" value={product}
        disabled={!category} filters={category && { categoryId: category.value }} change={value => {
          setProduct(value); setTier(undefined); setPlan(undefined); clearSource();
        }} />
      <PackageSelect<ServiceTier> key={product?.value} label="Cấp dịch vụ" resource="service-tiers" value={tier}
        disabled={!product} parent={product?.value} change={value => {
          setTier(value); setPlan(undefined); clearSource();
        }} />
      <PackageSelect<Plan> key={tier?.value} label="Gói dịch vụ" resource="plans" parent={product?.value}
        value={plan && { value: plan.id, label: plan.name }} disabled={!tier}
        filters={tier && { serviceTierId: tier.value, commercialKind: "SUBSCRIPTION" }}
        change={(_, row) => { setPlan(row); clearSource(); }} />
      {plan && !versionId && <Alert showIcon type="warning" title="Gói này chưa có phiên bản đã phát hành khả dụng." />}
      {version.data && <p className="metadata">Phiên bản {version.data.version} · {durationLabel(version.data.duration_seconds)} · Giá niêm yết {version.data.price_amount} {version.data.currency}</p>}
      {version.isError && <ErrorState error={version.error} retry={() => void version.refetch()} />}
      {preflight.isError && <ErrorState error={preflight.error} retry={() => void preflight.refetch()} />}
      {preflight.data?.blockReason && <Alert showIcon type="warning" title={blockText[preflight.data.blockReason]} />}
      <fieldset className="grant-source-strategy">
        <legend>Phân bổ nguồn</legend>
        <Radio.Group aria-label="Phân bổ nguồn" value={strategy} onChange={event => {
          setStrategy(event.target.value);
          clearSource();
          setError(undefined);
        }}>
          <Space orientation="vertical">
            <Radio value="automatic">Tự động chọn nguồn đủ điều kiện</Radio>
            <Radio value="manual">Chọn nguồn thủ công</Radio>
          </Space>
        </Radio.Group>
      </fieldset>
      {manual && <div className="grant-field">
        <label htmlFor={sourceFieldId}>Nguồn đủ điều kiện</label>
        <Select id={sourceFieldId} aria-label="Nguồn đủ điều kiện" value={source?.id} allowClear showSearch filterOption={false}
          disabled={!versionId || Boolean(preflight.data?.blockReason)}
          options={checking ? [] : choices.map(row => ({ value: row.id, label: sourceLabel(row) }))}
          searchValue={sourceSearch} loading={checking} onSearch={text => {
            setSourceSearch(text.slice(0, 120));
            setSourcePage(0);
          }}
          placeholder="Tìm theo tên nguồn" labelRender={() => source ? sourceLabel(selected ?? source) : ""}
          onChange={id => {
            setSource(choices.find(row => row.id === id));
            setError(undefined);
          }}
          notFoundContent={checking ? "Đang kiểm tra điều kiện…" : preflight.isError ? "Không kiểm tra được điều kiện" : "Không tìm thấy nguồn đủ điều kiện"} />
        {versionId && !checking && !preflight.isError && !preflight.data?.blockReason && choices.length === 0 &&
          <span role="status" className="metadata">Không tìm thấy nguồn đủ điều kiện.</span>}
        {(page > 0 || preflight.data?.hasMore) && <Space wrap>
          <Button disabled={checking || page === 0} onClick={() => setSourcePage(page - 1)}>Trang nguồn trước</Button>
          <Button disabled={checking || !preflight.data?.hasMore} onClick={() => setSourcePage(page + 1)}>Trang nguồn sau</Button>
        </Space>}
        {selected && source?.id === selected.id && <DetailSection title="Nguồn đã chọn" items={[
          { key: "name", label: "Nguồn", children: selected.name },
          { key: "origin", label: "Loại nguồn", children: originLabel(selected.origin) },
          { key: "validity", label: "Hết hiệu lực đã xác minh lúc", children: time(selected.verifiedValidUntil) },
        ]} />}
      </div>}
      <label className="grant-field">Lý do cấp
        <Input.TextArea aria-label="Lý do cấp" required rows={2} maxLength={300} value={reason}
          onChange={event => setReason(event.target.value)} placeholder="Ví dụ dùng thử cho khách hàng" />
      </label>
      <Space wrap><Button type="primary" disabled={!ready} onClick={() => setConfirm(true)}>Xem lại trước khi cấp</Button><Button onClick={close}>Hủy</Button></Space>
    </div>}
  </Drawer>;
}
