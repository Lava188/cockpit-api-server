import { useCommerceRefresh } from "../commerce/data";
import { operatorInputTime, parseOperatorTime } from "../../time";
import { useRef, useState } from "react";
import { Alert, App, Button, Drawer, Form, Input, Select, Space } from "antd";
import { Link, useNavigate } from "react-router";
import { api, ApiError } from "../../api/client";
import type { Product, ServiceTier } from "../../api/contracts";
import { ErrorState } from "../../components/shared";
import { useCatalogOptions } from "../catalog/queries";
import { option, QueryContent } from "../catalog/shared";
import { label, useSourceRead, type SourceRow } from "./data";

export const sourceOrigins = [{value:"MANUAL",label:"Manual"},{value:"EXTERNAL_PURCHASED",label:"Externally purchased"}];

export function SourceNameField() {
  return <Form.Item name="name" label="Source name" rules={[{ required:true, whitespace:true }]}><Input maxLength={200} /></Form.Item>;
}

export function SourceValidationModel({ models }: { models:string[] }) {
  return models.length ? <Form.Item name="validationModel" label="Model for the response test" preserve={false}
    rules={[{ required:true }]} extra="Choose an upstream-reported identifier for this one test.">
    <Select showSearch optionFilterProp="label" options={models.map(model=>({value:model,label:model}))} />
  </Form.Item> : null;
}

export function SourceActionError({ error, close }: { error:unknown; close:()=>void }) {
  if (!(error instanceof ApiError) || !error.source) return <ErrorState error={error} />;
  const { source }=error;
  return <Alert type="warning" showIcon title="This API credential is already registered in Source Inventory."
    description={<>{source.name} · {label(source.status)}. {source.status==="DISABLED" && source.canEnable
      ? "Open Source Detail to revalidate the saved connection and enable this Source." : "Open Source Detail to see available actions."}</>}
    action={<Link to={`/sources/${source.id}`} onClick={close}>View existing Source</Link>} />;
}

interface Facts {
  version:string;
  editBlocker:string | null;
  connectionBlocker:string | null;
  enableBlocker:string | null;
  deleteBlocker:string | null;
  canRestoreAllocated?:boolean;
}

const reasons:Record<string,string> = {
  INTERNAL_HISTORY:"This Source has protected internal acceptance history.",
  BUSINESS_HISTORY:"This Source has reservation, allocation, assignment or request history.",
  SECURITY_HISTORY:"This Source has a recorded security containment decision.",
  IDENTITY_HISTORY:"This Source has protected identity, profile or legacy history.",
  PROTECTED_STATE:"The Source state is terminal or predates recorded disable history.",
  DISABLED_REQUIRED:"Disable the Source first.",
  VALIDITY_EXPIRED:"The declared validity has expired.",
  DISCOVERY_RUNNING:"Wait for the model refresh to finish.",
  ENDPOINT_UNSAFE:"Edit the saved Base URL to use a public HTTPS API endpoint before revalidating.",
};

const reason = (code:string) => reasons[code] ?? "This action is unavailable for the current Source.";

export function LifecycleActions({ source,path }: { source:SourceRow;path:string }) {
  const query=useSourceRead<Facts>(`${path}/lifecycle`);
  return <QueryContent query={query}>{facts=><Actions source={source} path={path} facts={facts} />}</QueryContent>;
}

function Actions({ source,path,facts }: {source:SourceRow;path:string;facts:Facts}) {
  const [editor,setEditor]=useState<{enabling:boolean;source:SourceRow;facts:Facts}>();
  const [actionError,setActionError]=useState<unknown>();
  const { modal }=App.useApp();
  const refresh=useCommerceRefresh();
  const navigate=useNavigate();
  function confirmRestore() {
    setActionError(undefined);
    modal.confirm({title:"Restore this Source to its existing allocation?",okText:"Restore allocated Source",
      content:"The backend will recheck the current subscription, package key, approved endpoint and reviewed credential. The existing assignment and allowance claim remain in place.",
      onOk:async()=>{
        try {
          await api.request(`${path}/restore-allocated`,{method:"POST",body:{version:facts.version}});
        } catch (error) { setActionError(error); }
        finally { await refresh(); }
      }});
  }
  function confirmDelete() {
    setActionError(undefined);
    modal.confirm({title:"Permanently delete Source?",okText:"Delete Source",okButtonProps:{danger:true},
      content:<p>{source.name} · {label(source.status)}. The backend currently permits deletion. Permanently deleting this Source cannot be undone.</p>,
      onOk:async()=>{
        try {
          await api.request(path,{method:"DELETE",body:{version:facts.version}});
          navigate("/sources");
        } catch (error) { setActionError(error); }
        finally { void refresh(); }
      }});
  }
  return <>
    <Space wrap>
      <Button onClick={()=>setEditor({enabling:false,source,facts})}>Edit Source</Button>
      {source.status==="DISABLED" && !facts.enableBlocker && <Button onClick={()=>setEditor({enabling:true,source,facts})}>Revalidate &amp; Enable</Button>}
      {source.status==="DISABLED" && facts.canRestoreAllocated && <Button onClick={confirmRestore}>Restore allocated Source</Button>}
      {source.status==="DISABLED" && !facts.deleteBlocker && <Button danger onClick={confirmDelete}>Delete Source</Button>}
    </Space>
    {source.status==="DISABLED" && facts.enableBlocker && !facts.canRestoreAllocated && <p>Enable unavailable. {reason(facts.enableBlocker)}</p>}
    {source.status==="DISABLED" && facts.deleteBlocker && <p>Delete unavailable. {reason(facts.deleteBlocker)}</p>}
    {actionError ? <ErrorState error={actionError} /> : null}
    {editor && <LifecycleEditor {...editor} path={path} close={()=>setEditor(undefined)} />}
  </>;
}

interface Fields {
  name:string; supplierReference?:string; sourceType:SourceRow["source_type"]; productId?:string; serviceTierId?:string;
  expiresAt?:string; baseUrl?:string; apiKey?:string; validationModel?:string;
}

function localInput(value:string | null) {
  if (!value) return "";
  const time=new Date(value);
  return Number.isFinite(time.getTime()) ? operatorInputTime(time.toISOString()) : "";
}

function LifecycleEditor({ source,path,facts,enabling,close }: {
  source:SourceRow;path:string;facts:Facts;enabling:boolean;close:()=>void;
}) {
  const [form]=Form.useForm<Fields>();
  const [error,setError]=useState<unknown>();
  const [models,setModels]=useState<string[]>([]);
  const [saving,setSaving]=useState(false);
  const pending=useRef(false);
  const editable=!enabling && !facts.editBlocker;
  const product=Form.useWatch("productId",form);
  const origin=Form.useWatch("sourceType",form) ?? source.source_type;
  const products=useCatalogOptions<Product>("products",{enabled:editable,filters:{status:"ACTIVE"}});
  const tiers=useCatalogOptions<ServiceTier>("service-tiers",{parent:product,enabled:editable && Boolean(product),filters:{status:"ACTIVE"}});
  const refresh=useCommerceRefresh();
  const initial:Fields={name:source.name,sourceType:source.source_type,supplierReference:source.inventory.supplierReference ?? "",
    productId:source.inventory.productId ?? undefined,serviceTierId:source.inventory.tierId ?? undefined,
    expiresAt:localInput(source.expires_at),baseUrl:source.base_url};

  async function submit(values:Fields) {
    if (pending.current) return;
    const body:Record<string,unknown>={version:facts.version};
    if (!enabling) {
      for (const key of ["name","sourceType","supplierReference","productId","serviceTierId","expiresAt","baseUrl","apiKey"] as const) {
        if (values[key]===initial[key]) continue;
        if (["sourceType","productId","serviceTierId","expiresAt"].includes(key) && !editable) continue;
        if (["baseUrl","apiKey"].includes(key) && (facts.connectionBlocker || !values[key])) continue;
        const value=values[key];
        body[key]=key==="expiresAt" && value ? parseOperatorTime(value).toISOString() : value || null;
      }
      if (origin==="MANUAL" && initial.supplierReference) body.supplierReference=null;
      if (Object.keys(body).length===1) { close(); return; }
    }
    if (values.validationModel && (enabling || body.baseUrl || body.apiKey)) body.validationModel=values.validationModel;
    pending.current=true;
    setSaving(true);
    setError(undefined);
    try {
      const result=await api.request<{status:string;models?:string[]}>(enabling ? `${path}/enable` : path,
        {method:enabling ? "POST" : "PATCH",body});
      if (result.status==="MODEL_SELECTION_REQUIRED") { setModels(result.models ?? []); return; }
      void refresh();
      close();
    } catch (failure) {
      if (failure instanceof ApiError && failure.code==="source_validation_model_missing") {
        setModels([]);
        form.setFieldValue("validationModel",undefined);
      }
      if (failure instanceof ApiError && failure.statusCode===409 && !failure.source) void refresh();
      setError(failure);
    } finally { pending.current=false;setSaving(false); }
  }

  return <Drawer open title={enabling ? "Revalidate & Enable" : "Edit Source"} size={500} closable={!saving} keyboard={!saving}
    onClose={saving ? undefined : close} footer={<Space><Button disabled={saving} onClick={close}>Cancel</Button>
      <Button type="primary" loading={saving} onClick={()=>form.submit()}>{enabling ? "Revalidate & Enable" : "Save Changes"}</Button></Space>}>
    <Form form={form} layout="vertical" disabled={saving} initialValues={initial} onFinish={submit}
      onValuesChange={changes=>{
        if ("baseUrl" in changes || "apiKey" in changes) { setModels([]);form.setFieldValue("validationModel",undefined); }
      }}>
      {error ? <SourceActionError error={error} close={close} /> : null}
      {saving && <p role="status">{enabling ? "Testing the saved connection…" : "Saving Source changes…"}</p>}
      {enabling ? <Alert type="info" showIcon title={`Revalidate ${source.name} using its saved Base URL and key.`}
        description="The Source stays disabled until the Responses test passes. The test may consume upstream allowance. Customer Gateway approval and commercial eligibility are evaluated separately." /> : <>
        <SourceNameField />
        {origin==="EXTERNAL_PURCHASED" && <Form.Item name="supplierReference" label="Supplier reference"><Input maxLength={160} /></Form.Item>}
        {facts.editBlocker ? <p>Business fields are read-only. {reason(facts.editBlocker)}</p> : <>
          <Form.Item name="sourceType" label="Origin"><Select options={sourceOrigins} /></Form.Item>
          <Form.Item name="productId" label="Product"><Select showSearch allowClear optionFilterProp="label"
            loading={products.isFetching} options={products.data?.map(option)} onChange={()=>form.setFieldValue("serviceTierId",undefined)} /></Form.Item>
          {products.isError && <ErrorState error={products.error} retry={()=>void products.refetch()} />}
          <Form.Item name="serviceTierId" label="Service tier"><Select showSearch allowClear optionFilterProp="label" disabled={!product}
            loading={Boolean(product) && tiers.isFetching} options={tiers.data?.map(option)} /></Form.Item>
          {tiers.isError && <ErrorState error={tiers.error} retry={()=>void tiers.refetch()} />}
          <Form.Item name="expiresAt" label="Declared validity" extra="Verified validity requires separate evidence."
            rules={[{validator:(_,value)=>!value || Number.isFinite(Date.parse(value)) ? Promise.resolve()
              : Promise.reject(new Error("Enter a valid date and time."))}]}><Input type="datetime-local" /></Form.Item>
        </>}
        {facts.connectionBlocker ? <p>Connection fields are read-only. {reason(facts.connectionBlocker)}</p> : <>
          <Form.Item name="baseUrl" label="Base URL" rules={[{required:true,whitespace:true}]}><Input inputMode="url" maxLength={2048} autoComplete="off" /></Form.Item>
          <Form.Item name="apiKey" label="Replacement API key" extra="Leave blank to keep the stored key. A connection test may consume upstream allowance.">
            <Input type="password" maxLength={8192} autoComplete="new-password" />
          </Form.Item>
        </>}
      </>}
      <SourceValidationModel models={models} />
    </Form>
  </Drawer>;
}
