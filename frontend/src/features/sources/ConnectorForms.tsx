import { useId, useRef, useState, type ReactNode } from "react";
import { Alert, Button, Form, Input, Modal, Select, Space, Table } from "antd";
import { useMutation } from "@tanstack/react-query";
import { Link } from "react-router";
import { ProfileValidationError, type ApprovalEligibility, type ConnectorDetail, type ConnectorRevisionDetail, type Environment, type Revision,
  type Scope } from "../../api/connectors";
import { errorText } from "../../api/client";
import { connectorPost, hasSecret, looksLikeSecret, secretHelp,
  segment, useConnectorRefresh, validSecretRef } from "./connectorData";

export const scopeLabels = { READ: "Chỉ đọc", CREATE: "Mua tự động" };
export const required = { required: true, whitespace: true, message: "Vui lòng nhập thông tin này." };
export const evidenceRules = [required, { max: 300, message: "Nhập tối đa 300 ký tự." }];
const reasonRules = [...evidenceRules, { min: 3, message: "Nhập ít nhất 3 ký tự." }];

export function SecretReference({ optional = false }: { optional?: boolean }) {
  return <Form.Item name="secretRef" label="Tên tham chiếu khoá" extra={secretHelp}
    normalize={(value: string, previous?: string) => looksLikeSecret(value) ? previous ?? "" : value}
    rules={[{ validator: (_, value?: string) => (!value && optional) || (value && validSecretRef(value))
      ? Promise.resolve() : Promise.reject(new Error("Nhập từ 3–64 ký tự, bắt đầu bằng chữ thường. Dùng chữ thường, số, dấu chấm, gạch dưới hoặc gạch ngang.")) }]}>
    <Input autoComplete="off" spellCheck={false} maxLength={64}
      onPaste={event => { if (looksLikeSecret(event.clipboardData.getData("text"))) event.preventDefault(); }} />
  </Form.Item>;
}

export function ConnectorDialog<T extends object>({ title, submitLabel, initialValues, explanation, children, submit, close, done }: {
  title: string; submitLabel: string; initialValues?: Partial<T>; explanation?: string; children: ReactNode;
  submit: (values: T) => Promise<unknown>; close: () => void; done?: (result: unknown) => void;
}) {
  const id = useId();
  const [form] = Form.useForm<T>();
  const refresh = useConnectorRefresh();
  const busy = useRef(false);
  const save = useMutation({
    mutationFn: submit,
    onSuccess: result => {
      void refresh();
      done?.(result);
      close();
    },
    onSettled: () => { busy.current = false; },
  });
  return <Modal open title={title} okText={submitLabel} cancelText="Hủy"
    onCancel={() => { if (!busy.current) close(); }} closable={!save.isPending}
    cancelButtonProps={{ disabled: save.isPending }} confirmLoading={save.isPending} onOk={() => form.submit()}>
    {explanation && <Alert type="warning" showIcon title={explanation} />}
    {save.isError && <Alert role="alert" type="error" title={errorText(save.error)} />}
    <Form form={form} name={id} layout="vertical" initialValues={initialValues} disabled={save.isPending}
      onFinish={values => {
        if (busy.current) return;
        busy.current = true;
        save.mutate(values);
      }}>{children}</Form>
  </Modal>;
}

export function ProfileEditor({ supplierId, detail, initial, close, done }: {
  supplierId: string; detail?: ConnectorDetail; initial?: object; close: () => void; done: (id: string) => void;
}) {
  const [text, setText] = useState(() => initial && !hasSecret(initial) ? JSON.stringify(initial, null, 2) : "{}");
  const [issue, setIssue] = useState("");
  const [expectedLatestRevision] = useState(() => detail?.revisions[0].revision);
  const refresh = useConnectorRefresh();
  const save = useMutation({
    mutationFn: (document: object) => detail
      ? connectorPost<{ profileId: string }>("/" + segment(detail.id) + "/revisions", { expectedLatestRevision, document })
      : connectorPost<{ profileId: string }>("", { supplierId, document }),
    onSuccess: result => { void refresh(); done(result.profileId); close(); },
  });
  const update = (next: string) => {
    save.reset();
    if (new TextEncoder().encode(next).length > 65536) {
      setIssue("Tệp cấu hình phải có dung lượng tối đa 64 KiB.");
      return;
    }
    let document: unknown;
    try { document = JSON.parse(next); } catch { /* Incomplete JSON is expected while typing. */ }
    if (looksLikeSecret(next) || hasSecret(document)) {
      setIssue("Phát hiện nội dung giống khoá thật. Hãy chỉ dùng tên tham chiếu.");
      return;
    }
    setIssue("");
    setText(next);
  };
  const submit = () => {
    let document: unknown;
    try { document = JSON.parse(text); }
    catch { setIssue("JSON sai định dạng. Hãy kiểm tra dấu ngoặc, dấu phẩy và dấu nháy."); return; }
    if (!document || typeof document !== "object" || Array.isArray(document)) {
      setIssue("Cấu hình phải là một đối tượng JSON."); return;
    }
    if (hasSecret(document)) {
      setText("{}");
      setIssue("Phát hiện nội dung giống khoá thật. Hãy chỉ dùng tên tham chiếu."); return;
    }
    save.mutate(document);
  };
  const fieldErrors = new Map<string, string[]>();
  if (save.error instanceof ProfileValidationError) {
    for (const { path, message } of save.error.fields) {
      const messages = fieldErrors.get(path) ?? [];
      messages.push(message);
      fieldErrors.set(path, messages);
    }
  }
  return <Modal open width={780} title="Tạo phiên bản mới" okText="Lưu phiên bản" cancelText="Hủy"
    onCancel={() => { if (!save.isPending) close(); }} onOk={submit} confirmLoading={save.isPending}
    okButtonProps={{ disabled: Boolean(issue) }}>
    <p>{secretHelp}.</p>
    <Space orientation="vertical" style={{ width: "100%" }}>
      <label>Nhập từ tệp JSON <input type="file" accept=".json,application/json" disabled={save.isPending}
        onChange={async event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (!file) return;
          if (!/\.json$/i.test(file.name) || file.size > 65536) {
            setIssue("Chọn tệp .json có dung lượng tối đa 64 KiB."); return;
          }
          try { update(await file.text()); }
          catch { setIssue("Không đọc được tệp cấu hình."); }
        }} /></label>
      <Input.TextArea aria-label="Cấu hình JSON" rows={14} className="connector-json" value={text}
        disabled={save.isPending} spellCheck={false} autoComplete="off" onChange={event => update(event.target.value)} />
      {issue && <Alert role="alert" type="error" title={issue} />}
      {fieldErrors.size > 0 ? <Alert role="alert" type="error" title={errorText(save.error)} description={
        <dl>{Array.from(fieldErrors, ([path, fields]) => <div key={path}>
          <dt><code>{looksLikeSecret(path) ? "Trường cấu hình" : path || "Toàn bộ cấu hình"}</code></dt>
          {fields.map((message, index) => <dd key={index}>{looksLikeSecret(message)
            ? "Kiểm tra trường cấu hình và chỉ dùng tên tham chiếu." : message}</dd>)}
        </div>)}</dl>
      } /> : save.isError && <Alert role="alert" type="error" title={errorText(save.error)} />}
    </Space>
  </Modal>;
}

type DocumentRevision = ConnectorDetail["revisions"][number];
function diffDocuments(before: unknown, after: unknown, path = ""): { path: string; before: unknown; after: unknown }[] {
  if (Object.is(before, after)) return [];
  if (before && after && typeof before === "object" && typeof after === "object" &&
      Array.isArray(before) === Array.isArray(after)) {
    const left = before as Record<string, unknown>, right = after as Record<string, unknown>;
    return [...new Set([...Object.keys(left), ...Object.keys(right)])].sort().flatMap(key =>
      diffDocuments(Object.hasOwn(left, key) ? left[key] : undefined, Object.hasOwn(right, key) ? right[key] : undefined,
        path + "/" + key.replaceAll("~", "~0").replaceAll("/", "~1")));
  }
  return [{ path: path || "/", before, after }];
}
const displayDiff = (value: unknown) => value === undefined ? "—" : hasSecret(value) ? "Đã ẩn" : JSON.stringify(value, null, 2);

export function RevisionDiff({ revisions, close }: { revisions: DocumentRevision[]; close: () => void }) {
  const [before, setBefore] = useState(revisions[1].id);
  const [after, setAfter] = useState(revisions[0].id);
  const options = revisions.map(row => ({ value: row.id, label: "Phiên bản " + row.revision }));
  const left = revisions.find(row => row.id === before)!;
  const right = revisions.find(row => row.id === after)!;
  const safe = !hasSecret(left.document) && !hasSecret(right.document);
  return <Modal open width={900} title="So sánh phiên bản" footer={<Button onClick={close}>Đóng</Button>} onCancel={close}>
    <Space wrap>
      <Select aria-label="Phiên bản trước" value={before} options={options} onChange={setBefore} />
      <Select aria-label="Phiên bản sau" value={after} options={options} onChange={setAfter} />
    </Space>
    {!safe ? <Alert type="error" title="Không thể hiển thị cấu hình có nội dung giống khoá thật." />
      : <Table size="small" rowKey="path" dataSource={diffDocuments(left.document, right.document)}
      locale={{ emptyText: "Hai phiên bản có cùng nội dung." }} scroll={{ x: 640 }}
      columns={[
        { title: "Đường dẫn", render: (_, row) => <code>{looksLikeSecret(row.path) ? "Đã ẩn" : row.path}</code> },
        { title: "Phiên bản " + left.revision, render: (_, row) => <pre className="connector-diff">{displayDiff(row.before)}</pre> },
        { title: "Phiên bản " + right.revision, render: (_, row) => <pre className="connector-diff">{displayDiff(row.after)}</pre> },
      ]} />}
  </Modal>;
}

function approvalDisabledReason(check: ApprovalEligibility["approveRead"] | undefined, scope: Scope) {
  if (check?.ok === true) return "";
  switch (check?.reason) {
    case "CONNECTOR_ALREADY_APPROVED":
      return scope === "READ" ? "Đã duyệt quyền đọc." : "Đã duyệt quyền mua.";
    case "CONNECTOR_READ_APPROVAL_REQUIRED":
      return "Cần duyệt quyền đọc trước.";
    case "CONNECTOR_CREATE_UNSUPPORTED":
      return "Cấu hình chưa hỗ trợ mua tự động.";
    case "CONNECTOR_READ_TEST_REQUIRED":
    case "CONNECTOR_READ_TEST_STALE":
      return "Cần kiểm tra kết nối thành công trong 7 ngày qua.";
    case "CONNECTOR_REVISION_REVOKED":
      return "Hãy tạo phiên bản mới sau khi thu hồi.";
    default:
      return "Chưa xác nhận được điều kiện duyệt. Hãy tải lại trang.";
  }
}

export function RevisionApproval({ revision, environment }: {
  revision: ConnectorRevisionDetail; environment: Environment;
}) {
  const [action, setAction] = useState<"READ" | "CREATE" | "REVOKE">();
  const approval = revision.approvals[environment];
  const eligibility = revision.eligibility?.environment === environment ? revision.eligibility : undefined;
  const readDisabled = approvalDisabledReason(eligibility?.approveRead, "READ");
  const buyDisabled = approvalDisabledReason(eligibility?.approveCreate, "CREATE");
  const submitReview = (body: object) => connectorPost("/revisions/" + segment(revision.id) + "/reviews", { environment, ...body });
  return <>
    <h3>Duyệt phiên bản {revision.revision}</h3>
    <Space wrap align="start">
      <div><Button disabled={Boolean(readDisabled)} onClick={() => setAction("READ")}>Duyệt để đọc</Button>
        {readDisabled && <p>{readDisabled}</p>}</div>
      <div><Button disabled={Boolean(buyDisabled)} onClick={() => setAction("CREATE")}>Duyệt để mua tự động</Button>
        {buyDisabled && <p>{buyDisabled}</p>}</div>
      <Button danger disabled={!approval.read} onClick={() => setAction("REVOKE")}>Thu hồi phiên bản</Button>
    </Space>
    {action === "READ" && <ConnectorDialog title="Duyệt để đọc" submitLabel="Duyệt để đọc" close={() => setAction(undefined)}
      submit={() => submitReview({ kind: "APPROVED", scope: "READ" })}>
      <p>Cho phép gắn tài khoản để đọc dữ liệu theo cấu hình này.</p>
    </ConnectorDialog>}
    {action === "CREATE" && <ConnectorDialog<{ evidenceRef: string }> title="Duyệt để mua tự động"
      submitLabel="Xác nhận duyệt mua" close={() => setAction(undefined)}
      explanation="Hệ thống có thể tự động chi tiền hoặc coin trong giới hạn chính sách."
      submit={({ evidenceRef }) => submitReview({ kind: "APPROVED", scope: "CREATE", confirm: true, evidenceRef: evidenceRef.trim() })}>
      <Form.Item name="evidenceRef" label="Mã bằng chứng kiểm thử" rules={evidenceRules}><Input maxLength={300} /></Form.Item>
    </ConnectorDialog>}
    {action === "REVOKE" && <ConnectorDialog<{ reason: string }> title="Thu hồi phiên bản" submitLabel="Xác nhận thu hồi"
      close={() => setAction(undefined)}
      explanation="Thu hồi là vĩnh viễn trong quy trình này. Quyền đọc, quyền mua và các kết nối đang dùng phiên bản này sẽ bị thu hồi."
      submit={({ reason }) => submitReview({ kind: "REVOKED", scope: "READ", evidence: { reason: reason.trim() } })}>
      <Form.Item name="reason" label="Lý do thu hồi" rules={reasonRules}><Input maxLength={300} /></Form.Item>
    </ConnectorDialog>}
  </>;
}

export function AccountBindings({ detail, revision }: { detail: ConnectorDetail; revision: Revision }) {
  const [adding, setAdding] = useState(false);
  const [revoking, setRevoking] = useState<string>();
  const approval = revision.approvals[detail.supplier.environment];
  const available = detail.accounts.filter(account => !detail.bindings.some(row =>
    row.accountId === account.id && row.state === "ACTIVE"));
  return <>
    <h3>Gắn tài khoản</h3>
    <Button disabled={!approval.read || !available.length} onClick={() => setAdding(true)}>Gắn tài khoản</Button>
    {!detail.accounts.length && <p>Chưa có tài khoản. Dùng “Thêm tài khoản” trong mục <Link to="/suppliers#supplier-catalog">Nhà cung cấp</Link>.</p>}
    {available.length > 0 && <p>Chưa có kết nối đang hoạt động cho {available.map(account => account.label).join(", ")}.
      {approval.read ? " Gắn tài khoản với phiên bản đang chọn để dùng quyền đọc."
        : " Kiểm tra kết nối và duyệt quyền đọc cho phiên bản muốn gắn."}</p>}
    <Table size="small" rowKey="id" dataSource={detail.bindings} scroll={{ x: 680 }}
      locale={{ emptyText: "Chưa có kết nối tài khoản." }}
      columns={[
        { title: "Tài khoản", render: (_, row) => detail.accounts.find(a => a.id === row.accountId)?.label ?? "Không còn khả dụng" },
        { title: "Phiên bản", dataIndex: "revision" },
        { title: "Phạm vi đã gắn", render: (_, row) => scopeLabels[row.scope] },
        { title: "Trạng thái", render: (_, row) => ({ ACTIVE: "Đang gắn", REVOKED: "Đã thu hồi" })[row.state] ?? "Trạng thái không hợp lệ" },
        { title: "Bước tiếp theo", render: (_, row) => {
          if (row.state !== "ACTIVE") return "—";
          const bound = detail.revisions.find(candidate => candidate.id === row.revisionId);
          const permissions = bound?.approvals[detail.supplier.environment];
          if (!bound || !permissions) return "Chưa xác nhận được quyền của phiên bản đã gắn.";
          if (!permissions.read) return "Cần phiên bản đã duyệt quyền đọc để lấy báo giá.";
          return <>
            <div>{bound.capabilities.quote ? "Có quyền đọc để lấy báo giá cho gói nguồn đã cấu hình."
              : "Phiên bản đang gắn chưa khai báo khả năng báo giá."}</div>
            <div>{row.scope === "CREATE" && permissions.create
              ? "Đã gắn quyền mua. Kiểm tra chính sách mua của tài khoản trước khi xác nhận lô."
              : permissions.create
                ? "Để mua tự động, thu hồi kết nối hiện tại rồi gắn lại với phạm vi Mua tự động."
                : "Để mua tự động, cần phiên bản được duyệt quyền mua riêng, sau đó thu hồi kết nối hiện tại và gắn lại với phạm vi Mua tự động."}</div>
          </>;
        } },
        { title: "Thao tác", render: (_, row) => row.state === "ACTIVE" &&
          <Button size="small" danger onClick={() => setRevoking(row.id)}>Thu hồi kết nối</Button> },
      ]} />
    {adding && <ConnectorDialog<{ accountId: string; secretRef: string; scope: Scope }>
      title="Gắn tài khoản" submitLabel="Kích hoạt" close={() => setAdding(false)} initialValues={{ scope: "READ" }}
      submit={values => connectorPost("/bindings", { ...values, revisionId: revision.id })}>
      <Form.Item name="accountId" label="Tài khoản" rules={[required]}><Select options={available.map(row => ({
        value: row.id, label: row.label,
      }))} /></Form.Item>
      <SecretReference />
      <Form.Item name="scope" label="Phạm vi" rules={[required]}><Select options={[
        { value: "READ", label: scopeLabels.READ },
        { value: "CREATE", label: scopeLabels.CREATE, disabled: !approval.create },
      ]} /></Form.Item>
    </ConnectorDialog>}
    {revoking && <ConnectorDialog<{ reason: string }> title="Thu hồi kết nối tài khoản" submitLabel="Xác nhận thu hồi"
      close={() => setRevoking(undefined)} explanation="Việc thu hồi kết nối này là vĩnh viễn."
      submit={({ reason }) => connectorPost("/bindings/" + segment(revoking) + "/revoke", { reason: reason.trim() })}>
      <Form.Item name="reason" label="Lý do thu hồi" rules={reasonRules}><Input maxLength={300} /></Form.Item>
    </ConnectorDialog>}
  </>;
}
