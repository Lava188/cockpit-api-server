import { Button, Descriptions, Form, Input, Select } from "antd";
import { useState } from "react";
import type { Product, ProductModel, Status } from "../../api/contracts";
import { StatusTag } from "../../components/shared";
import { useCatalogPage } from "./queries";
import { AvailabilityNote, CatalogEditor, CatalogTable, StatusField, utc } from "./shared";

type ModelFields = { publicModelId?: string; protocol?: ProductModel["protocol"]; status: Status };

export function ProductModels({ product }: { product: Product }) {
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<ProductModel | "new">();
  const query = useCatalogPage<ProductModel>("models", page, { parent: product.id });
  const model = editing === "new" ? undefined : editing;
  return <>
    <p className="metadata">Configured model identifiers and protocols describe catalog rights. Upstream model identity and capabilities require separate evidence.</p>
    <CatalogTable query={query} page={page} setPage={setPage} empty="No models configured."
      toolbar={<Button type="primary" onClick={() => setEditing("new")}>Add model</Button>}
      columns={[
        { title: "Model identifier", dataIndex: "public_model_id", render: name => <code>{name}</code> },
        { title: "Protocol", dataIndex: "protocol" },
        { title: "Status", dataIndex: "status", render: value => <StatusTag status={value} /> },
        { title: "Actions", render: (_, row) => <Button size="small" onClick={() => setEditing(row)}>View / edit status</Button> },
      ]} />
    {editing && <CatalogEditor<ModelFields> title={model ? "Model details" : "Add model"}
      submitLabel={model ? undefined : "Add model"} close={() => setEditing(undefined)}
      initial={{ protocol: "OPENAI_RESPONSES", status: model?.status ?? "ACTIVE" }}
      request={values => ({
        resource: "models", parent: product.id, id: model?.id,
        values: model ? { status: values.status } : { ...values, publicModelId: values.publicModelId?.trim() },
      })}>
      {model ? <>
        <AvailabilityNote />
        <Descriptions className="catalog-details" column={1} size="small" bordered items={[
          { key: "product", label: "Product", children: product.name },
          { key: "model", label: "Model identifier", children: <code>{model.public_model_id}</code> },
          { key: "protocol", label: "Protocol", children: model.protocol },
          { key: "id", label: "ID", children: <code>{model.id}</code> },
          { key: "created", label: "Created", children: utc(model.created_at) },
          { key: "updated", label: "Updated", children: utc(model.updated_at) },
        ]} />
        <p className="metadata">The Admin API supports changing model status. The product, identifier and protocol are fixed.</p>
      </> : <>
        <Form.Item name="publicModelId" label="Model identifier" rules={[{ required: true }, {
          pattern: /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/, message: "Start with a letter or digit. Use letters, digits or . _ : / -",
        }]}><Input maxLength={200} /></Form.Item>
        <Form.Item name="protocol" label="Protocol" rules={[{ required: true }]}>
          <Select options={[{ value: "OPENAI_RESPONSES", label: "OPENAI_RESPONSES" }]} />
        </Form.Item>
      </>}
      <StatusField />
    </CatalogEditor>}
  </>;
}
