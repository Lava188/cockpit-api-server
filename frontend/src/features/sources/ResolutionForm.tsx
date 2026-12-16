import { useRef, useState } from "react";
import { Alert, Button, Checkbox, Form, Input, Select, Space } from "antd";
import { api, ApiError, errorText } from "../../api/client";
import { actionInfo, evidenceLabels, resolutionPath, type EvidenceKind, type ResolutionAction, type ResolutionCoinState } from "./resolutionData";
import { signedMinor } from "./connectorData";

interface Fields {
  note: string; kind: EvidenceKind; reference: string;
  chargeMinor?: string; nativeCharge?: string; beforeMinor?: string; afterMinor?: string; confirmNoCharge?: boolean;
}

const unsigned = /^(0|[1-9][0-9]{0,17})$/;
const signed = /^-?(0|[1-9][0-9]{0,17})$/;
const invalidReference = /[\x00-\x1f\x7f]/;

// A response can be lost after the action commits. Retain the last attempt for each job and action in this Admin session.
const attempts = new Map<string, { fields: Fields; signature: string; requestId: string }>();
api.subscribe(() => attempts.clear());

const attemptKeyFor = (jobId: string, action: ResolutionAction) => jobId + ":" + action;

export function hasPendingResolution(jobId: string, action: ResolutionAction) {
  return attempts.has(attemptKeyFor(jobId, action));
}

export function ResolutionForm({ jobId, currency, action, coin, allowed, busy, setBusy, reload, done, cancel }: {
  jobId: string; currency: string; action: ResolutionAction; allowed: boolean; busy: boolean;
  coin?: ResolutionCoinState | null;
  setBusy: (busy: boolean) => void; reload: () => Promise<unknown>; done: () => Promise<unknown>; cancel: () => void;
}) {
  const [error, setError] = useState<string>();
  const submitting = useRef(false);
  const attemptKey = attemptKeyFor(jobId, action);
  const pending = attempts.get(attemptKey);
  const notCharged = action === "NOT_CHARGED";
  const dispute = action === "CHARGED_NO_GOODS";
  const received = action === "GOODS_RECEIVED";
  const needsCharge = dispute || received;
  const [form] = Form.useForm<Fields>();
  const nativeCharge = Form.useWatch("nativeCharge", form);
  const showNative = needsCharge && coin && (coin.held || coin.state === "SETTLED" || pending?.fields.nativeCharge);
  const [initialValues] = useState(() => pending?.fields ?? (notCharged ? { kind: "BALANCE" } : undefined));
  const unit = currency === "VND" ? "đồng" : `đơn vị nhỏ nhất của ${currency}`;
  const kinds = (Object.keys(evidenceLabels) as EvidenceKind[]).filter(
    kind => notCharged ? kind === "BALANCE" : !dispute || kind !== "OTHER",
  );

  async function submit(fields: Fields) {
    if (submitting.current) return;
    const nativeChargeMinor = showNative && fields.nativeCharge
      ? signedMinor(fields.nativeCharge, coin.nativeScale, dispute) : null;
    const payload = {
      action, note: fields.note.trim(),
      evidence: { kind: fields.kind, ref: fields.reference.trim(),
        ...(notCharged && { beforeMinor: fields.beforeMinor, afterMinor: fields.afterMinor }) },
      ...(nativeChargeMinor !== null ? { nativeChargeMinor } : needsCharge && { chargeMinor: fields.chargeMinor }),
      ...(notCharged && { confirmNoCharge: fields.confirmNoCharge }),
    };
    const signature = JSON.stringify(payload);
    const previous = attempts.get(attemptKey);
    const retry = previous?.signature === signature ? previous : undefined;
    if (!allowed && !retry) {
      setError("Hãy khôi phục đúng nội dung đã gửi để thử lại yêu cầu.");
      return;
    }
    const attempt = retry ?? { requestId: crypto.randomUUID(), fields: { ...fields }, signature };
    attempts.set(attemptKey, attempt);
    submitting.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await api.request(resolutionPath(jobId), { method: "POST", body: { requestId: attempt.requestId, ...payload } });
      if (attempts.get(attemptKey) === attempt) attempts.delete(attemptKey);
      await done();
    } catch (failure) {
      if (failure instanceof ApiError && failure.statusCode >= 400 && failure.statusCode < 500 &&
        attempts.get(attemptKey) === attempt) attempts.delete(attemptKey);
      setError(errorText(failure));
      if (failure instanceof ApiError && failure.statusCode === 409) await reload();
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return <Form form={form} name="procurement-resolution" layout="vertical" onFinish={submit} disabled={busy}
    initialValues={initialValues}>
    <h3>{actionInfo[action].label}</h3>
    <p>{actionInfo[action].help}</p>
    {error && <Alert type="error" showIcon title={error} />}
    {!allowed && pending && <p>Có thể gửi lại yêu cầu chưa nhận được kết quả với đúng nội dung đã gửi.</p>}
    <Form.Item name="note" label="Ghi chú xử lý" rules={[{ required: true, transform: value => value?.trim(), min: 3, max: 1000,
      message: "Nhập ghi chú từ 3 đến 1.000 ký tự." }]}>
      <Input.TextArea maxLength={1000} autoSize />
    </Form.Item>
    <Form.Item name="kind" label="Loại bằng chứng" rules={[{ required: true }]}>
      <Select disabled={notCharged} options={kinds.map(value => ({ value, label: evidenceLabels[value] }))} />
    </Form.Item>
    <Form.Item name="reference" label="Tham chiếu bằng chứng" rules={[
      { required: true, whitespace: true, max: 300, message: "Nhập tham chiếu từ 1 đến 300 ký tự." },
      { validator: (_, value?: string) => invalidReference.test(value ?? "")
        ? Promise.reject(new Error("Tham chiếu chứa ký tự điều khiển.")) : Promise.resolve() },
    ]}>
      <Input maxLength={300} />
    </Form.Item>
    {showNative && <Form.Item name="nativeCharge" label="Số coin thực bị trừ" extra={coin.nativeCurrency}
      rules={[{ validator: (_, value?: string) => {
        if (!value && !(received && coin.held)) return Promise.resolve();
        const minor = value ? signedMinor(value, coin.nativeScale, dispute) : null;
        return minor === null || minor.startsWith("-") ? Promise.reject(new Error("Nhập số coin thực bị trừ hợp lệ."))
          : Promise.resolve();
      } }]}><Input inputMode="decimal" /></Form.Item>}
    {needsCharge && !(showNative && (nativeCharge || (received && coin.held))) &&
      <Form.Item name="chargeMinor" label="Số tiền thực bị trừ" extra={unit} dependencies={received ? ["kind"] : undefined}
      rules={[{ required: true, pattern: unsigned, message: "Nhập số nguyên không âm, tối đa 18 chữ số." },
        ...(dispute ? [{ validator: (_: unknown, value?: string) => value === "0"
          ? Promise.reject(new Error("Số tiền phải lớn hơn 0.")) : Promise.resolve() }] : []),
        ...(received ? [({ getFieldValue }: { getFieldValue: (name: string) => unknown }) => ({
          validator: (_: unknown, value?: string) => value === "0" && getFieldValue("kind") === "OTHER"
            ? Promise.reject(new Error("Khi số tiền bằng 0, hãy chọn loại bằng chứng khác mục Khác.")) : Promise.resolve(),
        })] : [])]}>
      <Input inputMode="numeric" maxLength={18} />
    </Form.Item>}
    {notCharged && <>
      <Form.Item name="beforeMinor" label="Số dư trước" extra={unit}
        rules={[{ required: true, pattern: signed, message: "Nhập số dư nguyên, tối đa 18 chữ số." }]}>
        <Input inputMode="text" maxLength={19} />
      </Form.Item>
      <Form.Item name="afterMinor" label="Số dư sau" extra={unit} dependencies={["beforeMinor"]}
        rules={[{ required: true, pattern: signed, message: "Nhập số dư nguyên, tối đa 18 chữ số." },
          ({ getFieldValue }) => ({ validator: (_, value?: string) => {
            const before = getFieldValue("beforeMinor");
            if (!value || !signed.test(value) || !signed.test(before) || BigInt(value) === BigInt(before)) return Promise.resolve();
            return Promise.reject(new Error("Số dư trước và số dư sau phải bằng nhau."));
          } })]}>
        <Input inputMode="text" maxLength={19} />
      </Form.Item>
      <Form.Item name="confirmNoCharge" valuePropName="checked" rules={[{
        validator: (_, value?: boolean) => value === true ? Promise.resolve() : Promise.reject(new Error("Xác nhận đã đối chiếu số dư.")),
      }]}>
        <Checkbox>Tôi đã đối chiếu số dư và xác nhận không bị trừ tiền</Checkbox>
      </Form.Item>
    </>}
    <Space>
      <Button onClick={cancel}>Hủy</Button>
      <Button type="primary" htmlType="submit" loading={busy} disabled={!allowed && !pending}>Xác nhận xử lý</Button>
    </Space>
  </Form>;
}
