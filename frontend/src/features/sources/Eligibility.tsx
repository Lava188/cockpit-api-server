import { parseOperatorTime } from "../../time";
import { useState } from "react";
import { Alert, Button, Drawer, Form, Input, InputNumber, Select, Space, Table, Tag } from "antd";
import { Link } from "react-router";
import { api } from "../../api/client";
import type { Page, Plan, PlanVersion, Product } from "../../api/contracts";
import { ErrorState, Pager } from "../../components/shared";
import { useCatalogOptions } from "../catalog/queries";
import { option, QueryContent, operatorTime } from "../catalog/shared";
import { label, useSourceProfiles, useSourceRead, useSourceRefresh, type SourceRow } from "./data";

const evidenceKinds = ["IDENTITY", "INDEPENDENCE", "PRODUCT_TIER", "RESPONSES_PROTOCOL", "AGENT_CAPABILITY",
  "ALLOWANCE_RESET", "SOURCE_VALIDITY", "COMMERCIAL_AUTHORIZATION", "MODEL_MAPPINGS"];
const choices = (values: string[]) => values.map(value => ({ value, label: label(value) }));
const required = [{ required: true }];
const reference = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const slug = /^[a-z][a-z0-9_-]{0,39}$/;

interface Profile {
  id: string;
  declaredAt: string;
  validUntil: string;
  planVersionIds: string[];
  evidence: { id: string; kind: string; method: string; observed_at: string; valid_until: string }[];
  reviews: { verdict: string; reason: string; verified_at: string }[];
}

interface History extends Page<Profile> {
  identity: { allowanceId: string | null; currentProfileId: string | null; reviewRequired: boolean; internalOnly: boolean };
}

interface Compatibility {
  capabilityCompatible: boolean;
  operationallyEligible: boolean;
  newSaleCatalogEligible: boolean;
  preliminaryPublicInventoryEligible: boolean;
  syntheticOnly: boolean;
  verifiedValidUntil: string | null;
  evaluatedAt: string;
  capabilityReasons: string[];
  operationalReasons: string[];
  newSaleReasons: string[];
  inventoryReasons: string[];
}

const reasonText: Record<string,string> = {
  IDENTITY_UNRESOLVED: "Khai báo hạn mức chuẩn theo hồ sơ của chủ hệ thống hoặc nhà cung cấp.",
  IDENTITY_EVIDENCE_MISSING_OR_STALE: "Cần phê duyệt và bằng chứng hiện hành về định danh và tính độc lập.",
  COMMERCIAL_AUTHORIZATION_MISSING_OR_STALE: "Cung cấp bằng chứng còn hiệu lực về việc nhà cung cấp cho phép sử dụng thương mại.",
  VALIDITY_EVIDENCE_MISSING_OR_STALE: "Cung cấp bằng chứng hiện hành về thời điểm kết thúc hạn mức này.",
  VALIDITY_UNKNOWN: "Cần khai báo hiệu lực nguồn và xác minh hiệu lực hồ sơ.",
  VALIDITY_INSUFFICIENT: "Hiệu lực phải bao trùm thời gian giữ chỗ thanh toán, thời hạn gói và khoảng dự phòng.",
  ENDPOINT_NOT_APPROVED: "Đề nghị chủ hệ thống xác nhận phê duyệt điểm cuối và bộ kết nối này.",
  TRUST_POLICY_MISSING: "Đề nghị chủ hệ thống cấu hình chính sách tin cậy của nhà cung cấp.",
  INTERNAL_REAL_ONLY: "Nguồn này chỉ dùng nội bộ.",
};

export function Eligibility({ source, path }: { source: SourceRow; path: string }) {
  const [product, setProduct] = useState(source.inventory.productId ?? undefined);
  const [plan, setPlan] = useState<string>();
  const [version, setVersion] = useState<string>();
  const [page, setPage] = useState(1);
  const [action, setAction] = useState<{ kind: "identity" | "profile" | "evidence" | "review"; profile?: Profile }>();
  const products = useCatalogOptions<Product>("products");
  const plans = useCatalogOptions<Plan>("plans", { parent: product, enabled: Boolean(product), filters: { commercialKind: "SUBSCRIPTION" } });
  const versions = useCatalogOptions<PlanVersion>("versions", { parent: plan, enabled: Boolean(plan) });
  const history = useSourceProfiles<History>(path, page);
  const preview = useSourceRead<Compatibility>(`${path}/compatibility/${version}`, Boolean(version));
  const versionRow = versions.data?.find(row => row.id === version);
  const canDeclare = source.status === "ACTIVE" && history.data && !history.data.identity.internalOnly;
  return <section className="surface source-panel">
    <h2>Kiểm tra theo phiên bản gói</h2>
    <p>Đánh giá dựa trên bằng chứng đã xác minh về định danh, tính độc lập, quyền sử dụng, giao thức và hiệu lực. Cấp dịch vụ khai báo ghi nhận mục đích sử dụng dự kiến.</p>
    <Space wrap>
      <QueryContent query={products}>{rows => <Select aria-label="Sản phẩm cần kiểm tra" className="catalog-selector"
        showSearch optionFilterProp="label" placeholder="Chọn sản phẩm" options={rows.map(option)} value={product}
        onChange={value => { setProduct(value); setPlan(undefined); setVersion(undefined); }} />}</QueryContent>
      <Select aria-label="Gói cần kiểm tra" className="catalog-selector" placeholder="Chọn gói dịch vụ" showSearch optionFilterProp="label"
        options={plans.data?.map(option)} value={plan} disabled={!product} loading={Boolean(product) && plans.isFetching}
        onChange={value => { setPlan(value); setVersion(undefined); }} />
      <Select aria-label="Phiên bản cần kiểm tra" className="catalog-selector" placeholder="Chọn phiên bản" value={version}
        options={versions.data?.map(row => ({ value: row.id, label: `Phiên bản ${row.version} · ${label(row.publication_status)}` }))}
        disabled={!plan} loading={Boolean(plan) && versions.isFetching} onChange={setVersion} />
    </Space>
    {plans.isError && <ErrorState error={plans.error} retry={() => void plans.refetch()} />}
    {versions.isError && <ErrorState error={versions.error} retry={() => void versions.refetch()} />}
    {plan && <p><Link to={`/catalog/plans/${plan}`}>Xem tồn kho gói đã đánh giá</Link></p>}
    {version && <QueryContent query={preview}>{evaluation => {
      const claimBlocks = source.inventory.claim !== null;
      return <>
        <Alert showIcon type={evaluation.preliminaryPublicInventoryEligible && !claimBlocks ? "success" : "info"}
          title={claimBlocks ? `Lượt giữ hạn mức · ${label(source.inventory.claim!.state)}`
            : evaluation.preliminaryPublicInventoryEligible ? "Nguồn đủ điều kiện xét vào kho công khai" : "Nguồn không đủ điều kiện cho phiên bản gói công khai này"}
          description={`Đánh giá lúc ${operatorTime(evaluation.evaluatedAt)}${evaluation.verifiedValidUntil ? ` · xác minh đến ${operatorTime(evaluation.verifiedValidUntil)}` : ""}`} />
        <ul>
          {[
            { name: "Năng lực", ok: evaluation.capabilityCompatible, reasons: evaluation.capabilityReasons },
            { name: "Điều kiện vận hành", ok: evaluation.operationallyEligible, reasons: evaluation.operationalReasons },
            { name: "Điều kiện mở bán", ok: evaluation.newSaleCatalogEligible, reasons: evaluation.newSaleReasons },
            { name: "Kho công khai", ok: evaluation.preliminaryPublicInventoryEligible, reasons: evaluation.inventoryReasons },
          ].map(group => <li key={group.name}>{group.name} · {group.ok ? "Đạt" : "Yêu cầu còn thiếu"}
            {group.reasons.length > 0 && <ul>{group.reasons.map(code => <li key={code}>{reasonText[code] ?? label(code)}</li>)}</ul>}
          </li>)}
        </ul>
      </>;
    }}</QueryContent>}
    <h2>Rà soát định danh và hồ sơ</h2>
    <QueryContent query={history}>{({ identity, data }) => <>
      <p>{identity.internalOnly ? "Nguồn chỉ dùng nội bộ" : identity.allowanceId ? "Đã ghi nhận hạn mức chuẩn" : "Chưa xác định định danh chuẩn"}
        {identity.allowanceId && identity.reviewRequired ? " · cần chủ hệ thống rà soát" : ""}</p>
      {canDeclare && <Space wrap>
        {!identity.allowanceId && <Button onClick={() => setAction({ kind: "identity" })}>Khai báo định danh</Button>}
        {identity.allowanceId && <Button disabled={versionRow?.model_access_policy !== "INHERIT_SOURCE"}
          onClick={() => setAction({ kind: "profile" })}>Khai báo hồ sơ kế thừa</Button>}
      </Space>}
      {canDeclare && identity.allowanceId && !identity.currentProfileId && <p>Chọn phiên bản gói dùng quyền kế thừa để khai báo hồ sơ nguồn.</p>}
      <Table rowKey="id" dataSource={data} pagination={false} size="small" scroll={{ x: 600 }}
        locale={{ emptyText: "Chưa khai báo hồ sơ." }} columns={[
          { title: "Đã khai báo", render: (_, profile) => <>{operatorTime(profile.declaredAt)} {profile.id === identity.currentProfileId && <Tag>Hiện hành</Tag>}</> },
          { title: "Có hiệu lực đến", render: (_, profile) => operatorTime(profile.validUntil) },
          { title: "Bằng chứng", render: (_, profile) => `${profile.evidence.length} đã ghi nhận` },
          { title: "Rà soát", render: (_, profile) => profile.reviews.map(review => label(review.verdict)).join(", ") || "Đang chờ" },
          { title: "Thao tác", render: (_, profile) => canDeclare && profile.id === identity.currentProfileId &&
            !profile.reviews.some(review => review.verdict === "REJECTED") ? <Space wrap>
              <Button onClick={() => setAction({ kind: "evidence", profile })}>Ghi nhận bằng chứng</Button>
              <Button onClick={() => setAction({ kind: "review", profile })}>Rà soát hồ sơ</Button>
            </Space> : null },
        ]} expandable={{ expandedRowRender: profile => <div>
          <p>Phiên bản đã xác nhận · {profile.planVersionIds.join(", ")}</p>
          {profile.evidence.length > 0 && <ul>{profile.evidence.map(item => <li key={item.id}>
            {label(item.kind)} · {label(item.method)} · quan sát lúc {operatorTime(item.observed_at)} · có hiệu lực đến {operatorTime(item.valid_until)}
          </li>)}</ul>}
          {profile.reviews.length > 0 && <ul>{profile.reviews.map(review => <li key={review.verdict}>
            {label(review.verdict)} · {label(review.reason)} · {operatorTime(review.verified_at)}
          </li>)}</ul>}
        </div> }} />
      <Pager page={page} count={data.length} loading={history.isFetching} previous={() => setPage(page - 1)} next={() => setPage(page + 1)} />
    </>}</QueryContent>
    {action && <ReviewEditor path={path} action={action} source={source} product={product} version={versionRow}
      close={() => setAction(undefined)} />}
  </section>;
}

function DateField({ name, caption }: { name: string; caption: string }) {
  return <Form.Item name={name} label={caption} rules={[...required, {
    validator: (_, value) => !value || Number.isFinite(Date.parse(value)) ? Promise.resolve() : Promise.reject(new Error("Nhập ngày giờ hợp lệ.")),
  }]}><Input type="datetime-local" /></Form.Item>;
}

function ReviewEditor({ path, action, source, product, version, close }: {
  path: string; action: { kind: "identity" | "profile" | "evidence" | "review"; profile?: Profile };
  source: SourceRow; product?: string; version?: PlanVersion; close: () => void;
}) {
  const [form] = Form.useForm();
  const verdict = Form.useWatch("verdict", form);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>();
  const [disputed, setDisputed] = useState(false);
  const refresh = useSourceRefresh();
  const title = { identity: "Khai báo định danh chuẩn", profile: "Khai báo hồ sơ kế thừa", evidence: "Ghi nhận bằng chứng", review: "Rà soát hồ sơ" }[action.kind];
  const expires = source.expires_at;
  async function submit(values: Record<string, unknown>) {
    setSaving(true);
    setError(undefined);
    try {
      let suffix: string = action.kind;
      const body = { ...values };
      for (const key of ["validUntil", "observedAt"]) if (typeof body[key] === "string") body[key] = parseOperatorTime(body[key]).toISOString();
      for (const key of ["usageAllowanceRef", "resetPolicyRef"]) if (body[key] === "") delete body[key];
      if (action.kind === "profile") {
        suffix = "profiles";
        body.productId = product;
        body.planVersionIds = [version?.id];
        body.capabilities ??= [];
      }
      if (action.profile) suffix = `profiles/${action.profile.id}/${action.kind}`;
      const result = await api.request<{ outcome?: string }>(`${path}/${suffix}`, { method: "POST", body });
      void refresh();
      if (result.outcome === "IDENTITY_CONFLICT") setDisputed(true);
      else close();
    } catch (failure) { setError(failure); }
    finally { setSaving(false); }
  }
  return <Drawer open title={title} size={500} onClose={saving ? undefined : close} keyboard={!saving} closable={!saving}
    footer={<Space><Button disabled={saving} onClick={close}>{disputed ? "Đóng" : "Hủy"}</Button>
      {!disputed && <Button type="primary" loading={saving} onClick={() => form.submit()}>Gửi</Button>}</Space>}>
    {disputed ? <Alert showIcon type="warning" title="Định danh vừa ghi nhận xung đột với hạn mức hiện có. Cần chủ hệ thống rà soát." /> :
      <Form form={form} layout="vertical" disabled={saving} onFinish={submit}>
        {error ? <ErrorState error={error} /> : null}
        {action.kind === "identity" && <>
          <p>Dùng nhà cung cấp, phạm vi và bộ kết nối trong cấu hình của chủ hệ thống. Sao chép mã tài khoản và hạn mức từ hồ sơ được nhà cung cấp cho phép.</p>
          {[["provider", "Nhà cung cấp chuẩn"], ["realm", "Phạm vi nhà cung cấp"], ["adapter", "Bộ kết nối đã phê duyệt"]].map(([name, caption]) =>
            <Form.Item key={name} name={name} label={caption} rules={[...required, { pattern: slug }]}><Input maxLength={40} /></Form.Item>)}
          <Form.Item name="adapterVersion" label="Phiên bản bộ kết nối" rules={required}><InputNumber min={1} max={1000000} precision={0} /></Form.Item>
          <Form.Item name="scopeType" label="Phạm vi hạn mức" rules={required}>
            <Select options={choices(["ACCOUNT", "ORGANIZATION", "PROJECT", "RESOURCE"])} />
          </Form.Item>
          {[["accountExternalId", "Mã tham chiếu tài khoản nhà cung cấp"], ["resourceExternalId", "Mã tham chiếu hạn mức nhà cung cấp"]].map(([name, caption]) =>
            <Form.Item key={name} name={name} label={caption} rules={[...required, { pattern: reference }]}><Input maxLength={128} /></Form.Item>)}
        </>}
        {action.kind === "profile" && <>
          <p>Xác nhận năng lực đã kiểm chứng cho phiên bản {version?.version}. {expires ? `Hiệu lực khai báo của nguồn kết thúc lúc ${operatorTime(expires)}.` : "Chưa khai báo hiệu lực nguồn."}</p>
          {version?.tier_snapshot?.requirements.requiredCapabilities?.length ?
            <p>Yêu cầu đã phát hành của cấp dịch vụ · {version.tier_snapshot.requirements.requiredCapabilities.join(", ")}</p> : null}
          <Form.Item name="capabilities" label="Mã năng lực đã xác minh" rules={[{ validator: (_, value: string[] | undefined) =>
            !value || value.length <= 32 && value.every(item => /^[a-z][a-z0-9_.-]{0,63}$/.test(item)) ? Promise.resolve()
              : Promise.reject(new Error("Nhập tối đa 32 mã năng lực hợp lệ.")) }]}><Select mode="tags" /></Form.Item>
          <Form.Item name="usageAllowanceRef" label="Mã tham chiếu chính sách hạn mức" rules={[{ pattern: /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/ }]}><Input maxLength={160} /></Form.Item>
          <Form.Item name="resetPolicyRef" label="Mã tham chiếu chính sách đặt lại" rules={[{ pattern: /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/ }]}><Input maxLength={160} /></Form.Item>
          <DateField name="validUntil" caption="Hiệu lực hồ sơ đã xác minh" />
        </>}
        {action.kind === "evidence" && <>
          <p>Dùng mã băm SHA-256 của bằng chứng do chủ hệ thống lưu giữ. Nhập ngày đã xác minh từ bằng chứng đó.</p>
          <Form.Item name="kind" label="Loại bằng chứng" rules={required}><Select options={choices(evidenceKinds.filter(kind =>
            !action.profile?.evidence.some(item => item.kind === kind)))} /></Form.Item>
          <Form.Item name="method" label="Cách xác minh" rules={required}><Select options={choices(["OWNER_REVIEW", "SYNTHETIC_FIXTURE"])} /></Form.Item>
          <Form.Item name="digest" label="Mã SHA-256 của bằng chứng" rules={[...required, { pattern: /^[a-f0-9]{64}$/ }]}><Input maxLength={64} /></Form.Item>
          <DateField name="observedAt" caption="Quan sát lúc" /><DateField name="validUntil" caption="Bằng chứng có hiệu lực đến" />
        </>}
        {action.kind === "review" && <>
          <Alert showIcon type="warning" title="Phê duyệt có thể đưa hạn mức độc lập đủ điều kiện vào tồn kho. Từ chối có thể chặn giao dịch mới hoặc yêu cầu dựa trên hồ sơ này." />
          <Form.Item name="verdict" label="Quyết định" rules={required}><Select options={choices(["APPROVED", "SCOPE_REVIEWED", "REJECTED"])}
            onChange={() => form.setFieldValue("reason", undefined)} /></Form.Item>
          <Form.Item name="reason" label="Lý do" rules={required}><Select disabled={!verdict} options={choices(verdict === "REJECTED"
            ? ["CONFLICT", "INSUFFICIENT_EVIDENCE", "INCORRECT_DECLARATION"] : ["REVIEWED"])} /></Form.Item>
        </>}
      </Form>}
  </Drawer>;
}
