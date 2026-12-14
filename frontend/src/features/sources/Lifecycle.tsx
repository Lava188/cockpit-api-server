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

export const sourceOrigins = [{value:"MANUAL",label:"Thủ công"},{value:"EXTERNAL_PURCHASED",label:"Mua từ nhà cung cấp"}];

export function SourceNameField() {
  return <Form.Item name="name" label="Tên nguồn" rules={[{ required:true, whitespace:true }]}><Input maxLength={200} /></Form.Item>;
}

export function SourceValidationModel({ models }: { models:string[] }) {
  return models.length ? <Form.Item name="validationModel" label="Mô hình dùng để thử phản hồi" preserve={false}
    rules={[{ required:true }]} extra="Chọn mã mô hình do nhà cung cấp báo cáo để chạy phép thử này.">
    <Select showSearch optionFilterProp="label" options={models.map(model=>({value:model,label:model}))} />
  </Form.Item> : null;
}

export function SourceActionError({ error, close }: { error:unknown; close:()=>void }) {
  if (!(error instanceof ApiError) || !error.source) return <ErrorState error={error} />;
  const { source }=error;
  return <Alert type="warning" showIcon title="Thông tin truy cập API này đã có trong kho nguồn."
    description={<>{source.name} · {label(source.status)}. {source.status==="DISABLED" && source.canEnable
      ? "Mở chi tiết nguồn để xác thực lại kết nối đã lưu và bật nguồn." : "Mở chi tiết nguồn để xem các thao tác khả dụng."}</>}
    action={<Link to={`/sources/${source.id}`} onClick={close}>Xem nguồn đã có</Link>} />;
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
  INTERNAL_HISTORY:"Nguồn có lịch sử nghiệm thu nội bộ được bảo vệ.",
  BUSINESS_HISTORY:"Nguồn có lịch sử giữ chỗ, phân bổ, gán hoặc yêu cầu.",
  SECURITY_HISTORY:"Nguồn có quyết định cô lập an ninh đã ghi nhận.",
  IDENTITY_HISTORY:"Nguồn có định danh, hồ sơ hoặc lịch sử cũ được bảo vệ.",
  PROTECTED_STATE:"Nguồn đã ở trạng thái cuối hoặc có trước khi hệ thống ghi lịch sử tắt nguồn.",
  DISABLED_REQUIRED:"Hãy tắt nguồn trước.",
  VALIDITY_EXPIRED:"Hiệu lực khai báo đã hết hạn.",
  DISCOVERY_RUNNING:"Hãy đợi làm mới danh sách mô hình hoàn tất.",
  ENDPOINT_UNSAFE:"Đổi URL cơ sở đã lưu sang điểm cuối API HTTPS công khai trước khi kiểm tra lại.",
};

const reason = (code:string) => reasons[code] ?? "Thao tác này không khả dụng cho nguồn hiện tại.";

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
    modal.confirm({title:"Khôi phục nguồn cho phân bổ hiện có?",okText:"Khôi phục nguồn đã phân bổ",
      content:"Máy chủ sẽ kiểm tra lại gói đăng ký hiện tại, khóa theo gói, điểm cuối đã phê duyệt và thông tin truy cập đã rà soát. Lượt gán và lượt giữ hạn mức hiện có vẫn được giữ.",
      onOk:async()=>{
        try {
          await api.request(`${path}/restore-allocated`,{method:"POST",body:{version:facts.version}});
        } catch (error) { setActionError(error); }
        finally { await refresh(); }
      }});
  }
  function confirmDelete() {
    setActionError(undefined);
    modal.confirm({title:"Xóa vĩnh viễn nguồn?",okText:"Xóa nguồn",okButtonProps:{danger:true},
      content:<p>{source.name} · {label(source.status)}. Máy chủ cho phép xóa nguồn này. Bạn không thể hoàn tác sau khi xóa vĩnh viễn.</p>,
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
      <Button onClick={()=>setEditor({enabling:false,source,facts})}>Sửa nguồn</Button>
      {source.status==="DISABLED" && !facts.enableBlocker && <Button onClick={()=>setEditor({enabling:true,source,facts})}>Kiểm tra lại và bật</Button>}
      {source.status==="DISABLED" && facts.canRestoreAllocated && <Button onClick={confirmRestore}>Khôi phục nguồn đã phân bổ</Button>}
      {source.status==="DISABLED" && !facts.deleteBlocker && <Button danger onClick={confirmDelete}>Xóa nguồn</Button>}
    </Space>
    {source.status==="DISABLED" && facts.enableBlocker && !facts.canRestoreAllocated && <p>Không thể bật nguồn. {reason(facts.enableBlocker)}</p>}
    {source.status==="DISABLED" && facts.deleteBlocker && <p>Không thể xóa nguồn. {reason(facts.deleteBlocker)}</p>}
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

  return <Drawer open title={enabling ? "Kiểm tra lại và bật" : "Sửa nguồn"} size={500} closable={!saving} keyboard={!saving}
    onClose={saving ? undefined : close} footer={<Space><Button disabled={saving} onClick={close}>Hủy</Button>
      <Button type="primary" loading={saving} onClick={()=>form.submit()}>{enabling ? "Kiểm tra lại và bật" : "Lưu thay đổi"}</Button></Space>}>
    <Form form={form} layout="vertical" disabled={saving} initialValues={initial} onFinish={submit}
      onValuesChange={changes=>{
        if ("baseUrl" in changes || "apiKey" in changes) { setModels([]);form.setFieldValue("validationModel",undefined); }
      }}>
      {error ? <SourceActionError error={error} close={close} /> : null}
      {saving && <p role="status">{enabling ? "Đang kiểm tra kết nối đã lưu…" : "Đang lưu thay đổi nguồn…"}</p>}
      {enabling ? <Alert type="info" showIcon title={`Kiểm tra lại ${source.name} bằng URL cơ sở và khóa đã lưu.`}
        description="Nguồn vẫn tắt cho đến khi kiểm thử Responses thành công. Kiểm thử có thể dùng hạn mức nhà cung cấp. Phê duyệt Gateway cho khách hàng và điều kiện kinh doanh được đánh giá riêng." /> : <>
        <SourceNameField />
        {origin==="EXTERNAL_PURCHASED" && <Form.Item name="supplierReference" label="Tham chiếu nhà cung cấp"><Input maxLength={160} /></Form.Item>}
        {facts.editBlocker ? <p>Các trường nghiệp vụ chỉ có thể xem. {reason(facts.editBlocker)}</p> : <>
          <Form.Item name="sourceType" label="Loại nguồn"><Select options={sourceOrigins} /></Form.Item>
          <Form.Item name="productId" label="Sản phẩm"><Select showSearch allowClear optionFilterProp="label"
            loading={products.isFetching} options={products.data?.map(option)} onChange={()=>form.setFieldValue("serviceTierId",undefined)} /></Form.Item>
          {products.isError && <ErrorState error={products.error} retry={()=>void products.refetch()} />}
          <Form.Item name="serviceTierId" label="Cấp dịch vụ"><Select showSearch allowClear optionFilterProp="label" disabled={!product}
            loading={Boolean(product) && tiers.isFetching} options={tiers.data?.map(option)} /></Form.Item>
          {tiers.isError && <ErrorState error={tiers.error} retry={()=>void tiers.refetch()} />}
          <Form.Item name="expiresAt" label="Hiệu lực khai báo" extra="Xác minh hiệu lực cần bằng chứng riêng."
            rules={[{validator:(_,value)=>!value || Number.isFinite(Date.parse(value)) ? Promise.resolve()
              : Promise.reject(new Error("Nhập ngày giờ hợp lệ."))}]}><Input type="datetime-local" /></Form.Item>
        </>}
        {facts.connectionBlocker ? <p>Các trường kết nối chỉ có thể xem. {reason(facts.connectionBlocker)}</p> : <>
          <Form.Item name="baseUrl" label="URL cơ sở" rules={[{required:true,whitespace:true}]}><Input inputMode="url" maxLength={2048} autoComplete="off" /></Form.Item>
          <Form.Item name="apiKey" label="Khóa API thay thế" extra="Để trống để giữ khóa đã lưu. Kiểm tra kết nối có thể dùng hạn mức nhà cung cấp.">
            <Input type="password" maxLength={8192} autoComplete="new-password" />
          </Form.Item>
        </>}
      </>}
      <SourceValidationModel models={models} />
    </Form>
  </Drawer>;
}
