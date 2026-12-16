import { useState } from "react";
import { Alert, Button, Card, Form, Input, Select, Space, Table } from "antd";
import type { Credit } from "../../api/connectors";
import { ErrorState } from "../../components/shared";
import { operatorInputTime, parseOperatorTime } from "../../time";
import { when } from "../commerce/shared";
import { ConnectorDialog, evidenceRules, required } from "./ConnectorForms";
import { connectorPost, decimalRate, exactMoney, ratePreview, segment, signedMinor, useCredit, walletPath } from "./connectorData";

type NativeCredit = Extract<Credit, { native: object }>;
const displayVnd = (amount: string) => exactMoney(amount, 0, "VND");
const moneyRule = (scale: number, positive = false) => ({
  validator: (_: unknown, value?: string) => typeof value === "string" && signedMinor(value, scale, positive) !== null
    ? Promise.resolve() : Promise.reject(new Error(positive ? "Nhập số tiền hoặc số coin lớn hơn 0, đúng số lẻ của ví."
      : "Nhập mức điều chỉnh hợp lệ, có thể là số âm.")),
});
interface TopupFields { vndPaid: string; coin: string; creditedAt: string; topupRef: string; evidenceRef: string; note?: string }
interface CorrectionFields { lotId: string; coin: string; vnd: string; reason: string }

export function WalletListBalance({ id, label }: { id: string; label: string }) {
  const query = useCredit(id);
  if (query.isError) return <div>{label} · Chưa tải được số dư</div>;
  if (!query.data) return <div>{label} · Đang tải…</div>;
  if (!query.data.native) return <div>{label} · Chưa khai báo ví coin</div>;
  const { native, totals } = query.data;
  return <div>{label} · {exactMoney(totals.remainingNativeMinor, native.scale, native.currency)}</div>;
}

export function WalletSummary({ data }: { data: NativeCredit }) {
  const { native, totals, reconciliation } = data;
  const balanced = reconciliation.vndBalanced === true && reconciliation.nativeBalanced === true;
  const coin = (value: string) => exactMoney(value, native.scale, native.currency);
  return <>
    <Space wrap className="connector-wallet-summary">
      <Card size="small" title="Tiền đã nạp"><strong>{displayVnd(totals.topupCashVnd)}</strong></Card>
      <Card size="small" title="Giá vốn đã dùng"><strong>{displayVnd(totals.consumedCostVnd)}</strong></Card>
      <Card size="small" title="Đang giữ"><strong>{displayVnd(totals.reservedVnd)}</strong> · {coin(totals.reservedNativeMinor)}</Card>
      <Card size="small" title="Còn lại"><strong>{displayVnd(totals.remainingVnd)}</strong> · {coin(totals.remainingNativeMinor)}</Card>
    </Space>
    <Alert type={balanced ? "success" : "error"} showIcon
      title={balanced ? "Đã khớp sổ VND và coin" : "Sổ VND hoặc coin chưa khớp"}
      description={`Đã nạp + điều chỉnh = đã dùng + đang giữ + còn lại. Điều chỉnh VND: ${displayVnd(totals.correctionVnd)}.`} />
  </>;
}

export function ConnectorWallet({ id }: { id: string }) {
  const query = useCredit(id);
  const [action, setAction] = useState<"native" | "topup" | "correction">();
  const [notice, setNotice] = useState("");
  const [correctionId, setCorrectionId] = useState<string>();
  if (query.isError) return <ErrorState error={query.error} retry={() => void query.refetch()} />;
  if (!query.data) return <p role="status">Đang tải ví…</p>;
  const data = query.data;
  const close = () => setAction(undefined);
  if (!data.native && data.currency !== "VND") return <p>Chỉ ví kế toán VND mới có thể khai báo đơn vị coin.</p>;
  if (!data.native) return <>
    <p>Ví này chưa khai báo đơn vị coin.</p>
    <Button onClick={() => setAction("native")}>Khai báo ví coin</Button>
    {action === "native" && <ConnectorDialog<{ currency: string; scale: number }>
      title="Khai báo ví coin" submitLabel="Xác nhận khai báo" close={close}
      explanation="Chỉ khai báo một lần. Đơn vị và số chữ số thập phân sẽ cố định sau khi xác nhận."
      submit={({ currency, scale }) => connectorPost(walletPath(id) + "/native", { currency, scale })}>
      <Form.Item name="currency" label="Đơn vị coin" rules={[required, {
        pattern: /^(?!VND$)[A-Z][A-Z0-9]{2,7}$/, message: "Dùng 3–8 ký tự in hoa hoặc số, ví dụ COIN.",
      }]}><Input maxLength={8} placeholder="COIN" /></Form.Item>
      <Form.Item name="scale" label="Số chữ số thập phân" rules={[{ required: true, message: "Chọn số chữ số thập phân." }]}>
        <Select options={Array.from({ length: 9 }, (_, scale) => ({ value: scale, label: String(scale) }))} />
      </Form.Item>
    </ConnectorDialog>}
  </>;
  const { native, lots } = data;
  const coin = (value: string) => exactMoney(value, native.scale, native.currency);
  return <>
    <WalletSummary data={data} />
    <Space wrap className="connector-actions">
      <Button type="primary" onClick={() => { setNotice(""); setAction("topup"); }}>Ghi nhận nạp coin</Button>
      <Button disabled={!lots.length} onClick={() => {
        setNotice(""); setCorrectionId(crypto.randomUUID()); setAction("correction");
      }}>Điều chỉnh lô coin</Button>
    </Space>
    {notice && <Alert role="status" type="success" title={notice} />}
    <h3>Các lô coin</h3>
    <Table size="small" rowKey="id" dataSource={lots} scroll={{ x: 940 }} locale={{ emptyText: "Chưa có lô coin." }}
      columns={[
        { title: "Thời điểm nhận", render: (_, lot) => when(lot.creditedAt) },
        { title: "Mã nạp", dataIndex: "topupRef" },
        { title: "Tiền đã trả", render: (_, lot) => displayVnd(lot.vndPaid) },
        { title: "Coin đã nhận", render: (_, lot) => coin(lot.nativeCreditedMinor) },
        { title: "Tỷ giá", render: (_, lot) => decimalRate(lot.vndPerUnit) + " / coin" },
        { title: "Coin còn lại", render: (_, lot) => coin(lot.remainingNativeMinor) },
        { title: "VND còn lại", render: (_, lot) => displayVnd(lot.remainingVnd) },
      ]} />
    {action === "topup" && <ConnectorDialog<TopupFields> title="Ghi nhận nạp coin" submitLabel="Ghi nhận"
      close={close} initialValues={{ creditedAt: operatorInputTime(new Date().toISOString()) }}
      submit={async ({ vndPaid, coin, creditedAt, topupRef, evidenceRef, note }) => {
        const credited = parseOperatorTime(creditedAt);
        if (!Number.isFinite(credited.getTime())) throw new Error("Thời điểm nhận coin không hợp lệ.");
        return connectorPost<{ replayed: boolean }>(walletPath(id) + "/credit/topups", {
          vndPaid: signedMinor(vndPaid, 0, true), nativeCreditedMinor: signedMinor(coin, native.scale, true),
          creditedAt: credited.toISOString(), topupRef, evidenceRef: evidenceRef.trim(), note: note?.trim() || null,
        });
      }}
      done={result => setNotice((result as { replayed: boolean }).replayed ? "Lần nạp này đã ghi trước đó." : "Đã ghi nhận lần nạp coin.")}>
      <Form.Item name="vndPaid" label="VND đã trả (gồm phí)" rules={[moneyRule(0, true)]}><Input inputMode="numeric" /></Form.Item>
      <Form.Item name="coin" label="Coin đã nhận" rules={[moneyRule(native.scale, true)]}><Input inputMode="decimal" /></Form.Item>
      <Form.Item noStyle shouldUpdate>
        {({ getFieldValue }) => {
          const rate = ratePreview(getFieldValue("vndPaid") ?? "", getFieldValue("coin") ?? "", native.scale);
          return rate && <p role="status">≈ {rate} / coin</p>;
        }}
      </Form.Item>
      <Form.Item name="creditedAt" label="Thời điểm nhận coin (giờ Việt Nam)" rules={[required]}><Input type="datetime-local" /></Form.Item>
      <Form.Item name="topupRef" label="Mã nạp" rules={[required, {
        pattern: /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/, message: "Nhập mã nạp hợp lệ, tối đa 128 ký tự.",
      }]}><Input maxLength={128} /></Form.Item>
      <Form.Item name="evidenceRef" label="Mã bằng chứng" rules={evidenceRules}><Input maxLength={300} /></Form.Item>
      <Form.Item name="note" label="Ghi chú"><Input maxLength={500} /></Form.Item>
    </ConnectorDialog>}
    {action === "correction" && correctionId && <ConnectorDialog<CorrectionFields> title="Điều chỉnh lô coin" submitLabel="Xác nhận điều chỉnh"
      explanation="Thao tác này ghi thêm một khoản điều chỉnh vào sổ ví. Hãy kiểm tra dấu của các số trước khi xác nhận."
      initialValues={{ coin: "0", vnd: "0" }} close={close}
      submit={async values => {
        const nativeDeltaMinor = signedMinor(values.coin, native.scale);
        const vndDelta = signedMinor(values.vnd, 0);
        if (nativeDeltaMinor === "0" && vndDelta === "0") throw new Error("Nhập mức thay đổi khác 0.");
        return connectorPost<{ replayed: boolean }>("/credit/lots/" + segment(values.lotId) + "/corrections",
          { requestId: correctionId, nativeDeltaMinor, vndDelta, reason: values.reason.trim() });
      }} done={result => setNotice((result as { replayed: boolean }).replayed
        ? "Điều chỉnh này đã ghi trước đó." : "Đã ghi điều chỉnh lô coin.")}>
      <Form.Item name="lotId" label="Lô coin" rules={[required]}>
        <Select options={lots.map(lot => ({ value: lot.id, label: lot.topupRef + " · " + when(lot.creditedAt) }))} />
      </Form.Item>
      <Form.Item name="coin" label="Thay đổi coin" rules={[moneyRule(native.scale)]}><Input /></Form.Item>
      <Form.Item name="vnd" label="Thay đổi VND" rules={[moneyRule(0)]}><Input /></Form.Item>
      <Form.Item name="reason" label="Lý do điều chỉnh" rules={[...evidenceRules, {
        min: 3, message: "Nhập ít nhất 3 ký tự.",
      }]}><Input maxLength={300} /></Form.Item>
    </ConnectorDialog>}
  </>;
}
