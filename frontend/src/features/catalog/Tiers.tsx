import { identifierItem } from "../../components/IdentifierValue";
import { Button, Drawer, Form, Input, Select, Space } from "antd";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import type { ServiceTier, Status, TierRequirements } from "../../api/contracts";
import { PageTitle, StatusTag } from "../../components/shared";
import { useCatalogPage, useCatalogRecord } from "./queries";
import {
  activeStatuses, AvailabilityNote, CatalogEditor, CatalogTable, DescriptionField,
  NamedDetails, NameField, ProductScope, QueryContent, RequirementsDetails, StatusField, operatorTime,
} from "./shared";

interface TierFields extends TierRequirements {
  name: string;
  description?: string | null;
  status?: Status;
}

export function ServiceTiers() {
  const [params, setParams] = useSearchParams();
  const productId = params.get("productId") ?? undefined;
  const tierId = params.get("tierId") ?? undefined;
  return <>
    <PageTitle title="Cấp dịch vụ" description="Quản lý yêu cầu và trạng thái các cấp dịch vụ của sản phẩm." />
    <ProductScope value={productId} change={value => setParams(value ? { productId: value } : {})} />
    {productId ? <TierList key={productId} productId={productId} tierId={tierId}
      onDetail={value => setParams(value ? { productId, tierId: value } : { productId })} /> : <p>Chọn sản phẩm để xem các cấp dịch vụ.</p>}
  </>;
}

export function TierList({ productId, tierId, onDetail }: {
  productId: string;
  tierId?: string;
  onDetail?: (id?: string) => void;
}) {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<string>();
  const [detail, setDetail] = useState<string>();
  const [editing, setEditing] = useState<ServiceTier | "new">();
  const choose = onDetail ?? setDetail;
  const selected = onDetail ? tierId : detail;
  const query = useCatalogPage<ServiceTier>("service-tiers", page, { parent: productId, filters: { status } });
  const tier = useCatalogRecord<ServiceTier>("service-tiers", selected, productId);
  return <>
    <CatalogTable query={query} page={page} setPage={setPage} empty="Không có cấp dịch vụ phù hợp với bộ lọc."
      toolbar={<>
        <Button type="primary" onClick={() => setEditing("new")}>Tạo cấp dịch vụ</Button>
        <Select aria-label="Lọc cấp dịch vụ theo trạng thái" allowClear placeholder="Tất cả trạng thái"
          className="catalog-status" options={activeStatuses} value={status}
          onChange={value => { setStatus(value); setPage(1); }} />
      </>}
      columns={[
        { title: "Cấp dịch vụ", dataIndex: "name", render: (name, row) =>
          <Button type="link" onClick={() => choose(row.id)}>{name}</Button> },
        { title: "Trạng thái", dataIndex: "status", render: value => <StatusTag status={value} /> },
        { title: "Thao tác", render: (_, row) => <Button size="small" onClick={() => setEditing(row)}>Sửa</Button> },
      ]} />
    {selected && <Drawer open title="Chi tiết cấp dịch vụ" onClose={() => choose()} size="min(620px, 100vw)">
      <QueryContent query={tier}>{row => <>
        <NamedDetails record={row} primaryIdLabel="ID cấp dịch vụ" extra={[
          { key: "product", label: "Sản phẩm", children: <Link to={`/catalog/products/${productId}?tab=tiers`}>Xem sản phẩm</Link> },
          identifierItem("ID sản phẩm", row.product_id),
          { key: "updated", label: "Cập nhật", children: operatorTime(row.updated_at) },
        ]} />
        <h2>Yêu cầu</h2>
        <RequirementsDetails requirements={row.requirements} />
        <Space wrap>
          <Button onClick={() => { choose(); setEditing(row); }}>Sửa cấp dịch vụ</Button>
          <Link to={`/catalog/plans?productId=${productId}&serviceTierId=${row.id}`}>Xem gói thuộc cấp này</Link>
        </Space>
      </>}</QueryContent>
    </Drawer>}
    {editing && <TierEditor productId={productId} tier={editing === "new" ? undefined : editing} close={() => setEditing(undefined)} />}
  </>;
}

function TierEditor({ productId, tier, close }: { productId: string; tier?: ServiceTier; close: () => void }) {
  return <CatalogEditor<TierFields> title={tier ? "Sửa cấp dịch vụ" : "Tạo cấp dịch vụ"}
    initial={{ name: tier?.name ?? "", description: tier?.description, status: tier?.status, ...tier?.requirements }}
    submitLabel={tier ? undefined : "Tạo cấp dịch vụ"} close={close}
    request={values => ({
      resource: "service-tiers", parent: productId, id: tier?.id,
      values: {
        ...(tier ? { status: values.status } : {}),
        name: values.name.trim(), description: values.description?.trim() || null,
        requirements: {
          ...(values.requiredCapabilities?.length ? { requiredCapabilities: values.requiredCapabilities } : {}),
          usageAllowanceRef: values.usageAllowanceRef?.trim() || undefined,
          resetPolicyRef: values.resetPolicyRef?.trim() || undefined,
        },
      },
    })}>
    {tier && <AvailabilityNote />}
    <NameField />
    <DescriptionField />
    {tier && <StatusField />}
    <p className="metadata">Đặt yêu cầu tối thiểu cho nguồn khi cấp dịch vụ cần.</p>
    <Form.Item name="requiredCapabilities" label="Năng lực bắt buộc" extra="Không bắt buộc. Nhập tối đa 32 mã năng lực. Nhấn Enter để thêm từng mã."
      rules={[{ validator: async (_, value?: string[]) => {
        if (value && (value.length > 32 || value.some(item => !/^[a-z][a-z0-9_.-]{0,63}$/.test(item))))
          throw new Error("Mỗi mã phải khác nhau, bắt đầu bằng chữ cái và có tối đa 64 ký tự gồm chữ thường, số, dấu gạch dưới, dấu chấm hoặc gạch ngang.");
      } }]}>
      <Select mode="tags" options={[]} tokenSeparators={[","]} />
    </Form.Item>
    <Form.Item name="usageAllowanceRef" label="Mã tham chiếu hạn mức sử dụng" extra="Không bắt buộc. Điền khi cấp dịch vụ yêu cầu một cơ chế hạn mức cụ thể của nhà cung cấp."><Input maxLength={160} /></Form.Item>
    <Form.Item name="resetPolicyRef" label="Mã tham chiếu chính sách đặt lại" extra="Không bắt buộc. Điền khi cấp dịch vụ yêu cầu chính sách đặt lại cụ thể của nhà cung cấp."><Input maxLength={160} /></Form.Item>
  </CatalogEditor>;
}
