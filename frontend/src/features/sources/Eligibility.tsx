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
  IDENTITY_UNRESOLVED: "Declare the canonical allowance using Owner or supplier records.",
  IDENTITY_EVIDENCE_MISSING_OR_STALE: "Current identity and independence evidence, plus approval, are required.",
  COMMERCIAL_AUTHORIZATION_MISSING_OR_STALE: "Supply current evidence that the upstream permits commercial use.",
  VALIDITY_EVIDENCE_MISSING_OR_STALE: "Supply current proof of when this allowance ends.",
  VALIDITY_UNKNOWN: "Declared Source and verified profile validity are required.",
  VALIDITY_INSUFFICIENT: "Validity must cover payment hold, subscription duration and the safety margin.",
  ENDPOINT_NOT_APPROVED: "Ask the Owner to confirm approval for this endpoint and adapter.",
  TRUST_POLICY_MISSING: "Ask the Owner to configure the provider trust policy.",
  INTERNAL_REAL_ONLY: "This Source is restricted to internal use.",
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
    <h2>Check a plan version</h2>
    <p>Review uses verified upstream identity, independence, authorization, protocol and validity evidence. A declared tier records intended use.</p>
    <Space wrap>
      <QueryContent query={products}>{rows => <Select aria-label="Compatibility product" className="catalog-selector"
        showSearch optionFilterProp="label" placeholder="Choose Product" options={rows.map(option)} value={product}
        onChange={value => { setProduct(value); setPlan(undefined); setVersion(undefined); }} />}</QueryContent>
      <Select aria-label="Compatibility plan" className="catalog-selector" placeholder="Choose plan" showSearch optionFilterProp="label"
        options={plans.data?.map(option)} value={plan} disabled={!product} loading={Boolean(product) && plans.isFetching}
        onChange={value => { setPlan(value); setVersion(undefined); }} />
      <Select aria-label="Compatibility plan version" className="catalog-selector" placeholder="Choose version" value={version}
        options={versions.data?.map(row => ({ value: row.id, label: `Version ${row.version} · ${label(row.publication_status)}` }))}
        disabled={!plan} loading={Boolean(plan) && versions.isFetching} onChange={setVersion} />
    </Space>
    {plans.isError && <ErrorState error={plans.error} retry={() => void plans.refetch()} />}
    {versions.isError && <ErrorState error={versions.error} retry={() => void versions.refetch()} />}
    {plan && <p><Link to={`/catalog/plans/${plan}`}>View evaluated Plan inventory</Link></p>}
    {version && <QueryContent query={preview}>{evaluation => {
      const claimBlocks = source.inventory.claim !== null;
      return <>
        <Alert showIcon type={evaluation.preliminaryPublicInventoryEligible && !claimBlocks ? "success" : "info"}
          title={claimBlocks ? `Allowance claim is ${label(source.inventory.claim!.state).toLowerCase()}`
            : evaluation.preliminaryPublicInventoryEligible ? "Eligible public inventory candidate" : "Source is ineligible for this public plan version"}
          description={`Evaluated ${operatorTime(evaluation.evaluatedAt)}${evaluation.verifiedValidUntil ? ` · Verified until ${operatorTime(evaluation.verifiedValidUntil)}` : ""}`} />
        <ul>
          {[
            { name: "Capability", ok: evaluation.capabilityCompatible, reasons: evaluation.capabilityReasons },
            { name: "Operational eligibility", ok: evaluation.operationallyEligible, reasons: evaluation.operationalReasons },
            { name: "Catalog for new sales", ok: evaluation.newSaleCatalogEligible, reasons: evaluation.newSaleReasons },
            { name: "Public inventory", ok: evaluation.preliminaryPublicInventoryEligible, reasons: evaluation.inventoryReasons },
          ].map(group => <li key={group.name}>{group.name} · {group.ok ? "Passed" : "Requirements outstanding"}
            {group.reasons.length > 0 && <ul>{group.reasons.map(code => <li key={code}>{reasonText[code] ?? label(code)}</li>)}</ul>}
          </li>)}
        </ul>
      </>;
    }}</QueryContent>}
    <h2>Identity and profile review</h2>
    <QueryContent query={history}>{({ identity, data }) => <>
      <p>{identity.internalOnly ? "Internal-only Source" : identity.allowanceId ? "Canonical allowance recorded" : "Canonical identity unresolved"}
        {identity.allowanceId && identity.reviewRequired ? " · Owner review required" : ""}</p>
      {canDeclare && <Space wrap>
        {!identity.allowanceId && <Button onClick={() => setAction({ kind: "identity" })}>Declare identity</Button>}
        {identity.allowanceId && <Button disabled={versionRow?.model_access_policy !== "INHERIT_SOURCE"}
          onClick={() => setAction({ kind: "profile" })}>Declare inherited profile</Button>}
      </Space>}
      {canDeclare && identity.allowanceId && !identity.currentProfileId && <p>Choose an inherited plan version to declare the Source profile.</p>}
      <Table rowKey="id" dataSource={data} pagination={false} size="small" scroll={{ x: 600 }}
        locale={{ emptyText: "No profiles declared." }} columns={[
          { title: "Declared", render: (_, profile) => <>{operatorTime(profile.declaredAt)} {profile.id === identity.currentProfileId && <Tag>Current</Tag>}</> },
          { title: "Valid until", render: (_, profile) => operatorTime(profile.validUntil) },
          { title: "Evidence", render: (_, profile) => `${profile.evidence.length} recorded` },
          { title: "Review", render: (_, profile) => profile.reviews.map(review => label(review.verdict)).join(", ") || "Pending" },
          { title: "Actions", render: (_, profile) => canDeclare && profile.id === identity.currentProfileId &&
            !profile.reviews.some(review => review.verdict === "REJECTED") ? <Space wrap>
              <Button onClick={() => setAction({ kind: "evidence", profile })}>Record evidence</Button>
              <Button onClick={() => setAction({ kind: "review", profile })}>Review profile</Button>
            </Space> : null },
        ]} expandable={{ expandedRowRender: profile => <div>
          <p>Attested versions · {profile.planVersionIds.join(", ")}</p>
          {profile.evidence.length > 0 && <ul>{profile.evidence.map(item => <li key={item.id}>
            {label(item.kind)} · {label(item.method)} · observed {operatorTime(item.observed_at)} · valid until {operatorTime(item.valid_until)}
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
    validator: (_, value) => !value || Number.isFinite(Date.parse(value)) ? Promise.resolve() : Promise.reject(new Error("Enter a valid date and time.")),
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
  const title = { identity: "Declare canonical identity", profile: "Declare inherited profile", evidence: "Record evidence", review: "Review profile" }[action.kind];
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
    footer={<Space><Button disabled={saving} onClick={close}>{disputed ? "Close" : "Cancel"}</Button>
      {!disputed && <Button type="primary" loading={saving} onClick={() => form.submit()}>Submit</Button>}</Space>}>
    {disputed ? <Alert showIcon type="warning" title="The recorded identity conflicts with an existing allowance. Owner review is required." /> :
      <Form form={form} layout="vertical" disabled={saving} onFinish={submit}>
        {error ? <ErrorState error={error} /> : null}
        {action.kind === "identity" && <>
          <p>Use the provider, realm and adapter from Owner configuration. Copy account and allowance identifiers from authorized upstream records.</p>
          {[["provider", "Canonical provider"], ["realm", "Provider realm"], ["adapter", "Approved adapter"]].map(([name, caption]) =>
            <Form.Item key={name} name={name} label={caption} rules={[...required, { pattern: slug }]}><Input maxLength={40} /></Form.Item>)}
          <Form.Item name="adapterVersion" label="Adapter version" rules={required}><InputNumber min={1} max={1000000} precision={0} /></Form.Item>
          <Form.Item name="scopeType" label="Allowance scope" rules={required}>
            <Select options={choices(["ACCOUNT", "ORGANIZATION", "PROJECT", "RESOURCE"])} />
          </Form.Item>
          {[["accountExternalId", "Upstream account reference"], ["resourceExternalId", "Upstream allowance reference"]].map(([name, caption]) =>
            <Form.Item key={name} name={name} label={caption} rules={[...required, { pattern: reference }]}><Input maxLength={128} /></Form.Item>)}
        </>}
        {action.kind === "profile" && <>
          <p>Attest confirmed capabilities for Version {version?.version}. {expires ? `Declared Source validity ends ${operatorTime(expires)}.` : "Declared Source validity is unspecified."}</p>
          {version?.tier_snapshot?.requirements.requiredCapabilities?.length ?
            <p>Published tier requirements · {version.tier_snapshot.requirements.requiredCapabilities.join(", ")}</p> : null}
          <Form.Item name="capabilities" label="Verified capability identifiers" rules={[{ validator: (_, value: string[] | undefined) =>
            !value || value.length <= 32 && value.every(item => /^[a-z][a-z0-9_.-]{0,63}$/.test(item)) ? Promise.resolve()
              : Promise.reject(new Error("Enter up to 32 valid capability identifiers.")) }]}><Select mode="tags" /></Form.Item>
          <Form.Item name="usageAllowanceRef" label="Allowance policy reference" rules={[{ pattern: /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/ }]}><Input maxLength={160} /></Form.Item>
          <Form.Item name="resetPolicyRef" label="Reset policy reference" rules={[{ pattern: /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/ }]}><Input maxLength={160} /></Form.Item>
          <DateField name="validUntil" caption="Verified profile validity" />
        </>}
        {action.kind === "evidence" && <>
          <p>Use the SHA-256 digest of the evidence retained by the Owner. Enter verified dates from that evidence.</p>
          <Form.Item name="kind" label="Evidence kind" rules={required}><Select options={choices(evidenceKinds.filter(kind =>
            !action.profile?.evidence.some(item => item.kind === kind)))} /></Form.Item>
          <Form.Item name="method" label="Verification method" rules={required}><Select options={choices(["OWNER_REVIEW", "SYNTHETIC_FIXTURE"])} /></Form.Item>
          <Form.Item name="digest" label="Evidence SHA-256" rules={[...required, { pattern: /^[a-f0-9]{64}$/ }]}><Input maxLength={64} /></Form.Item>
          <DateField name="observedAt" caption="Observed at" /><DateField name="validUntil" caption="Evidence valid until" />
        </>}
        {action.kind === "review" && <>
          <Alert showIcon type="warning" title="Approval can make an independently eligible allowance count toward stock. Rejection can block new sales or requests that rely on this profile." />
          <Form.Item name="verdict" label="Verdict" rules={required}><Select options={choices(["APPROVED", "SCOPE_REVIEWED", "REJECTED"])}
            onChange={() => form.setFieldValue("reason", undefined)} /></Form.Item>
          <Form.Item name="reason" label="Reason" rules={required}><Select disabled={!verdict} options={choices(verdict === "REJECTED"
            ? ["CONFLICT", "INSUFFICIENT_EVIDENCE", "INCORRECT_DECLARATION"] : ["REVIEWED"])} /></Form.Item>
        </>}
      </Form>}
  </Drawer>;
}
