import { useEffect, useRef, useState } from "react";
import { Alert, Button, Form, Select, Space, Table } from "antd";
import { api, ApiError, errorText } from "../../api/client";
import { connectorsPath, type ConnectorDetail, type Environment, type Revision, type TestKind,
  type TestRequest, type TestResult, type TestState } from "../../api/connectors";
import { ConnectorDialog, SecretReference } from "./ConnectorForms";
import { connectorPost, exactMoney, operations, segment, useConnectorRefresh } from "./connectorData";
import { workerReason } from "./reasons";

const stateLabels: Record<TestState, string> = {
  QUEUED: "Đang chờ tiến trình mua", RUNNING: "Đang kiểm tra",
  PASSED: "Kiểm tra thành công", FAILED: "Kiểm tra thất bại",
  EXPIRED: "Đã hết thời gian chờ kiểm tra",
};
const isPending = (state: TestState) => state === "QUEUED" || state === "RUNNING";
const testTimeout = "Đã hết thời gian chờ sau 2 phút. Hãy kiểm tra trạng thái tiến trình mua trước khi thử lại.";
const readFailures: Record<string, string> = {
  CREDENTIAL_REJECTED: "Nhà cung cấp từ chối khoá. Hãy kiểm tra tên tham chiếu và quyền của khoá.",
  INVALID_KEY: "Nhà cung cấp từ chối khoá. Hãy kiểm tra tên tham chiếu và quyền của khoá.",
  OPERATION_NOT_CONFIGURED: "Thao tác này chưa được cấu hình.",
  READ_FAILED: "Không đọc được dữ liệu. Hãy kiểm tra tên tham chiếu, kết nối và cấu hình.",
  ABORTED: "Lần kiểm tra bị dừng hoặc hết thời gian chờ.",
};

function testError(error: unknown) {
  return error instanceof ApiError && error.statusCode === 404
    ? "API kiểm tra kết nối chưa khả dụng hoặc lượt kiểm tra đã mất. Hãy kiểm tra máy chủ quản trị."
    : errorText(error);
}
function failure(reason: string | null) {
  if (!reason) return "Không đọc được dữ liệu. Hãy kiểm tra cấu hình và thử lại.";
  if (Object.hasOwn(readFailures, reason)) return readFailures[reason];
  const details = workerReason(reason);
  return details.label + ". " + details.hint;
}

interface TestProgress { id: string; kind: TestKind; state: TestState; deadline: number }
export function ConnectorTests({ revision, environment, accounts, bindings }: {
  revision: Revision; environment: Environment; accounts: ConnectorDetail["accounts"]; bindings: ConnectorDetail["bindings"];
}) {
  const [choosing, setChoosing] = useState<TestKind>();
  const [progress, setProgress] = useState<TestProgress>();
  const [result, setResult] = useState<TestResult>();
  const [problem, setProblem] = useState("");
  const request = useRef<AbortController | null>(null);
  const refresh = useConnectorRefresh();
  const refreshRef = useRef(refresh);
  useEffect(() => { refreshRef.current = refresh; }, [refresh]);
  useEffect(() => () => request.current?.abort(), []);
  const activeAccounts = accounts.filter(account => bindings.some(binding =>
    binding.accountId === account.id && binding.state === "ACTIVE"));

  useEffect(() => {
    if (!progress) return;
    const controller = new AbortController();
    let next: ReturnType<typeof setTimeout>;
    const stop = () => {
      controller.abort();
      clearTimeout(next);
      clearTimeout(timeout);
    };
    const timeout = setTimeout(() => {
      stop();
      setProgress(undefined);
      setProblem(testTimeout);
    }, Math.max(0, progress.deadline - Date.now()));
    const poll = async () => {
      try {
        const response = await api.request<TestResult>(connectorsPath + "/tests/" + segment(progress.id),
          { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (response.testId !== progress.id || response.environment !== environment || response.kind !== progress.kind ||
            !Object.hasOwn(stateLabels, response.state)) throw new Error("Máy chủ trả về kết quả kiểm tra không hợp lệ.");
        setResult(response);
        if (isPending(response.state)) {
          next = setTimeout(() => void poll(), 2000);
        } else {
          stop();
          setProgress(undefined);
          if (response.kind === "CONNECTION") void refreshRef.current();
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        stop();
        setProgress(undefined);
        setProblem(testError(error));
      }
    };
    next = setTimeout(() => void poll(), 2000);
    return stop;
  }, [progress, environment]);

  const queue = async (kind: TestKind, values: { accountId?: string; secretRef?: string }) => {
    if (!values.accountId && !values.secretRef)
      throw new Error("Chọn tài khoản đã gắn hoặc nhập tên tham chiếu khoá.");
    const body: TestRequest = { kind, environment,
      ...(values.accountId ? { accountId: values.accountId } : { secretRef: values.secretRef }) };
    const controller = new AbortController();
    request.current = controller;
    const deadline = Date.now() + 120000;
    const timer = setTimeout(() => controller.abort(), 120000);
    try {
      const response = await connectorPost<{ testId: string; state: TestState }>("/revisions/" + segment(revision.id) + "/tests",
        body, controller.signal);
      if (controller.signal.aborted) return;
      if (!response.testId || !Object.hasOwn(stateLabels, response.state))
        throw new Error("Máy chủ trả về lượt kiểm tra không hợp lệ.");
      setResult(undefined);
      setProblem("");
      setProgress({ id: response.testId, kind, state: response.state, deadline });
    } catch (error) {
      throw new Error(controller.signal.aborted ? testTimeout : testError(error));
    } finally {
      clearTimeout(timer);
      request.current = null;
    }
  };

  const state = result?.state ?? progress?.state;
  const stateText = state && (!problem || !isPending(state)) ? stateLabels[state] : undefined;
  return <>
    <h3>Kiểm tra và xem trước</h3>
    <Space wrap>
      <Button disabled={Boolean(progress)} onClick={() => setChoosing("CONNECTION")}>Kiểm tra kết nối</Button>
      <Button disabled={Boolean(progress)} onClick={() => setChoosing("CATALOG_PREVIEW")}>Xem trước danh mục</Button>
    </Space>
    {choosing && <ConnectorDialog<{ accountId?: string; secretRef?: string }>
      title={choosing === "CONNECTION" ? "Kiểm tra kết nối" : "Xem trước danh mục"}
      submitLabel="Gửi yêu cầu" close={() => setChoosing(undefined)} submit={values => queue(choosing, values)}>
      <p>Tiến trình mua đọc dữ liệu theo phiên bản đang chọn. Với tài khoản đã gắn, lần thử dùng tên tham chiếu khoá của kết nối đang hoạt động. Trước khi gắn tài khoản, nhập trực tiếp tên tham chiếu khoá đã cấu hình trên máy chủ.</p>
      <Form.Item name="accountId" label="Tài khoản đã gắn"><Select allowClear options={activeAccounts.map(row => ({
        value: row.id, label: row.label,
      }))} placeholder="Chọn tài khoản hoặc dùng tên tham chiếu" /></Form.Item>
      <Form.Item noStyle shouldUpdate={(before, after) => before.accountId !== after.accountId}>
        {({ getFieldValue }) => !getFieldValue("accountId") && <SecretReference />}
      </Form.Item>
    </ConnectorDialog>}
    {problem && <Alert role="alert" type="error" title={problem} />}
    {stateText && <p role="status">{stateText}</p>}
    {result?.state === "PASSED" && result.kind === "CONNECTION" && <Alert type="success" showIcon
      title={`Phiên bản #${revision.revision} đã đọc được dữ liệu trong lần kiểm tra này`}
      description={revision.approvals[environment].read
        ? "Kiểm tra phiên bản và phạm vi đang gắn với tài khoản trước khi lấy báo giá. Quyền mua tự động cần được duyệt riêng."
        : "Tiếp theo, chọn “Duyệt để đọc” rồi gắn tài khoản để dùng quyền đọc. Quyền mua tự động cần được duyệt riêng."} />}
    {result?.summary && <Table size="small" pagination={false} rowKey="operation" dataSource={result.summary.operations}
      scroll={{ x: 540 }} columns={[
        { title: "Thao tác", render: (_, row) => operations[row.operation] ?? "Thao tác không hợp lệ" },
        { title: "Kết quả", render: (_, row) => row.ok === true ? "Thành công" : failure(row.reason) },
        { title: "HTTP", render: (_, row) => /^[1-5]xx$/.test(row.httpClass ?? "") ? row.httpClass : "—" },
        { title: "Số mặt hàng", render: (_, row) => row.itemCount ?? "—" },
        { title: "Thời gian", render: (_, row) => row.durationMs + " ms" },
      ]} />}
    {result?.preview && <>
      {result.preview.errors.map((error, index) => <Alert key={index} type="warning" title={failure(error.code)} />)}
      <Table size="small" rowKey="code" dataSource={result.preview.rows} scroll={{ x: 720 }}
        locale={{ emptyText: "Không có mặt hàng trong bản xem trước." }}
        columns={[
          { title: "Mã", dataIndex: "code" }, { title: "Tên", dataIndex: "title" },
          { title: "Đơn giá", render: (_, row) => exactMoney(row.unitMinor, row.minorScale, row.currency) + " · " + row.minorScale + " chữ số thập phân" },
          { title: "Tối thiểu", dataIndex: "minQuantity" }, { title: "Tối đa", dataIndex: "maxQuantity" },
          { title: "Tình trạng", render: (_, row) => row.available === true ? "Còn hàng" : row.available === false ? "Hết hàng" : "Chưa rõ" },
        ]} />
    </>}
    {result?.state === "FAILED" && !result.summary?.operations.length && !result.preview?.errors.length &&
      <Alert type="error" title={failure(null)} />}
  </>;
}
