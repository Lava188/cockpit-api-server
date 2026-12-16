import { useState } from "react";
import { Alert, Button, Form, Input, Space } from "antd";
import { useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "../../api/client";
import { RecordDetails } from "../commerce/shared";
import { ConnectorDialog } from "./ConnectorForms";
import { exactMoney, signedMinor } from "./connectorData";
import { sourceKey } from "./data";
import { creditActionPath, type CreditAction, type ResolutionCoinState } from "./resolutionData";

const labels: Record<CreditAction, { title: string; explanation: string }> = {
  CREDIT_SETTLE: {
    title: "Chốt trừ coin",
    explanation: "Hệ thống sẽ ghi nhận coin thực bị trừ và trả phần dư về ví.",
  },
  CREDIT_RELEASE: {
    title: "Trả coin đang giữ",
    explanation: "Hệ thống sẽ trả toàn bộ coin đang giữ của đơn về số dư khả dụng. Hãy xác nhận shop chưa trừ số coin này.",
  },
  CREDIT_REFUND: {
    title: "Ghi nhận shop hoàn coin",
    explanation: "Chỉ ghi nhận số coin shop đã thực sự hoàn. Hệ thống sẽ cộng lại coin và giá vốn tương ứng vào sổ ví.",
  },
};

interface Fields { amount?: string; note: string }
interface CreditRequest { requestId: string; action: CreditAction; note: string; nativeMinor?: string }
const attempts = new Map<string, { body: CreditRequest; fields: Fields }>();
api.subscribe(() => attempts.clear());

export function ResolutionCoin({ jobId, coin, disabled = false }: {
  jobId: string; coin: ResolutionCoinState; disabled?: boolean;
}) {
  const [confirmation, setConfirmation] = useState<{ action: CreditAction; requestId: string; fields?: Fields }>();
  const [notice, setNotice] = useState("");
  const client = useQueryClient();
  const money = (value: string) => exactMoney(value, coin.nativeScale, coin.nativeCurrency);
  const status = coin.held && coin.label === "coin đang giữ" ? "Coin đang giữ"
    : coin.state === "RESERVED" ? "Đã giữ coin" : coin.state === "SETTLED" ? "Đã quyết toán coin"
      : coin.state === "RELEASED" ? "Đã trả coin giữ" : "Chưa có giao dịch coin";
  const selected = confirmation && labels[confirmation.action];
  const attemptKey = (action: CreditAction) => jobId + ":" + action;
  return <>
    <h3>Coin của đơn</h3>
    <RecordDetails fields={[
      ["Trạng thái coin", status],
      ["Đang giữ", money(coin.openNativeMinor)],
      ["Đã trừ", money(coin.settledNativeMinor)],
      ["Shop đã hoàn", money(coin.refundedNativeMinor)],
    ]} />
    <Space wrap>
      {(Object.keys(labels) as CreditAction[]).filter(action => coin.eligibleActions.includes(action) || attempts.has(attemptKey(action))).map(action =>
        <Button key={action} disabled={disabled || !!confirmation} onClick={() => {
          setNotice("");
          const pending = attempts.get(attemptKey(action));
          setConfirmation({ action, requestId: pending?.body.requestId ?? crypto.randomUUID(), fields: pending?.fields });
        }}>{labels[action].title}</Button>)}
    </Space>
    {notice && <Alert type="success" role="status" title={notice} />}
    {confirmation && selected && <ConnectorDialog<Fields> title={selected.title} submitLabel="Xác nhận"
      explanation={selected.explanation} initialValues={confirmation.fields} close={() => setConfirmation(undefined)}
      submit={async values => {
        const { action, requestId } = confirmation;
        const nativeMinor = action === "CREDIT_RELEASE" ? undefined : signedMinor(values.amount ?? "", coin.nativeScale, true);
        if (nativeMinor === null) throw new Error("Nhập số coin hợp lệ lớn hơn 0.");
        const body: CreditRequest = {
          requestId, action, note: values.note.trim(), ...(nativeMinor !== undefined && { nativeMinor }),
        };
        const key = attemptKey(action);
        const previous = attempts.get(key);
        if (previous && (previous.body.note !== body.note || previous.body.nativeMinor !== body.nativeMinor))
          throw new Error("Kết quả lần gửi trước chưa rõ. Hãy gửi lại đúng số coin và lý do đã ghi.");
        const attempt = { body, fields: values };
        attempts.set(key, attempt);
        try {
          const result = await api.request<{ replayed: boolean }>(creditActionPath(jobId), { method: "POST", body });
          if (attempts.get(key) === attempt) attempts.delete(key);
          return result;
        } catch (error) {
          if (error instanceof ApiError && error.statusCode >= 400 && error.statusCode < 500 &&
              attempts.get(key) === attempt) attempts.delete(key);
          throw error;
        }
      }}
      done={result => {
        setNotice((result as { replayed: boolean }).replayed ? "Thao tác này đã ghi trước đó." : "Đã ghi nhận thao tác coin.");
        void client.invalidateQueries({ queryKey: [sourceKey, "procurement"] });
      }}>
      {confirmation.action !== "CREDIT_RELEASE" && <Form.Item name="amount"
        label={confirmation.action === "CREDIT_REFUND" ? "Số coin shop đã hoàn" : "Số coin thực bị trừ"}
        extra={coin.nativeCurrency}
        rules={[{ validator: (_, value?: string) => signedMinor(value ?? "", coin.nativeScale, true) !== null
          ? Promise.resolve() : Promise.reject(new Error("Nhập số coin hợp lệ lớn hơn 0.")) }]}>
        <Input inputMode="decimal" />
      </Form.Item>}
      <Form.Item name="note" label="Lý do" rules={[{ required: true, transform: value => value?.trim(), min: 3,
        max: 300, message: "Nhập lý do từ 3 đến 300 ký tự." }]}>
        <Input.TextArea maxLength={300} rows={3} />
      </Form.Item>
    </ConnectorDialog>}
  </>;
}
