import { useState } from "react";
import { Alert, App, Button, Checkbox, Form, Input, InputNumber, Modal, Select, Space } from "antd";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, errorText } from "../../api/client";
import { operatorTimeZone, parseOperatorTime } from "../../time";
import { RecordDetails, when } from "../commerce/shared";
import { sourceKey } from "./data";
import type { Account, Offer } from "./Procurement";
import { workerReason } from "./reasons";
import { formatMoney, useCatalogData } from "./SupplierCatalog";

const amounts = [
  ["maxPerPurchaseMinor", "Tối đa mỗi lần mua"],
  ["maxPeriodTotalMinor", "Tổng chi trong ngày theo chính sách"],
  ["maxExposureMinor", "Tổng tiền đang giữ tối đa"],
  ["maxBuyerExposureMinor", "Tối đa đang giữ mỗi khách"],
] as const;
const limits = [
  ["maxUnsoldUnits", "Tồn chưa bán tối đa", 1, 100000],
  ["maxConcurrency", "Số đơn chạy đồng thời", 1, 16],
  ["maxBatchQuantity", "Số lượng tối đa mỗi lô", 1, 1000],
  ["balanceMaxAgeSeconds", "Số giây số dư còn hiệu lực", 5, 3600],
] as const;
const buyerLabel = "Cho phép mua khi khách Telegram đặt";
const vndWallet = (account: Account) => account.currency === "VND" && account.minorScale === 0;

type PolicyFields = Record<(typeof amounts)[number][0], string> & Record<(typeof limits)[number][0], number> & {
  supplier: string;
  accountId: string;
  offerIds: string[];
  periodTimezone: string;
  buyerDemandEnabled: boolean;
  validFrom?: string;
  validUntil: string;
};
type PolicyBody = Omit<PolicyFields, "supplier"> & { environment: string; currency: "VND" };

interface PolicyOptions {
  accounts: Account[];
  offers: Offer[];
  onOfferReview?: () => void;
}

export function PolicyActions({ account, ...options }: PolicyOptions & { account: Account }) {
  const [approval, setApproval] = useState(false);
  const [revoking, setRevoking] = useState<{ id: string; revision: number }>();
  const { message } = App.useApp();
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: [sourceKey, "procurement"] });
  const policy = account.policy;
  const revoke = useMutation({
    mutationFn: (id: string) => api.request<{ revoked: boolean }>(`/admin/procurement/policies/${id}/revoke`, { method: "POST" }),
    onSuccess: (result) => {
      setRevoking(undefined);
      void refresh();
      void message.success(result.revoked ? "Đã thu hồi chính sách." : "Chính sách đã được thu hồi trước đó.");
    },
  });
  return <>
    <Space wrap>
      <Button size="small" onClick={() => setApproval(true)}>Duyệt chính sách mua</Button>
      {policy && policy.blocked !== "POLICY_REVOKED" && <Button size="small" danger onClick={() => {
        revoke.reset();
        setRevoking(policy);
      }}>Thu hồi</Button>}
    </Space>
    {revoking && <Modal open title="Thu hồi chính sách mua" okText="Xác nhận thu hồi" cancelText="Hủy"
      okButtonProps={{ danger: true, loading: revoke.isPending }} cancelButtonProps={{ disabled: revoke.isPending }}
      closable={!revoke.isPending} mask={{ closable: false }} keyboard={!revoke.isPending}
      onOk={() => { if (!revoke.isPending) revoke.mutate(revoking.id); }} onCancel={() => setRevoking(undefined)}>
      <p>{`${account.supplierName} · ${account.account} · Bản ${revoking.revision}. Hệ thống sẽ dừng gửi đơn mới theo chính sách này. Đơn đang xử lý vẫn được đối soát.`}</p>
      {revoke.isError && <Alert type="error" showIcon title={errorText(revoke.error)} />}
    </Modal>}
    {approval && <PolicyApproval {...options} initial={account} close={() => setApproval(false)} refresh={refresh} />}
  </>;
}

function PolicyApproval({ initial, accounts, offers, onOfferReview, close, refresh }: PolicyOptions & {
  initial: Account;
  close: () => void;
  refresh: () => Promise<void>;
}) {
  const { message } = App.useApp();
  const [form] = Form.useForm<PolicyFields>();
  const [review, setReview] = useState<PolicyBody>();
  const [dateError, setDateError] = useState("");
  const supplier = Form.useWatch("supplier", form) ?? initial.supplier;
  const accountId = Form.useWatch("accountId", form);
  const account = accounts.find(a => a.id === accountId && a.supplier === supplier);
  const catalog = useCatalogData();
  const catalogData = catalog.isSuccess ? catalog.data : undefined;
  const supplierInfo = catalogData?.suppliers.find(s => s.code === supplier && s.environment === account?.environment);
  const manualSupplier = supplierInfo?.purchaseMode === "MANUAL";
  const prices = new Map(catalogData?.offers.map(o => [o.id, o]));
  const eligibleOffers = account && vndWallet(account) && !manualSupplier
    ? offers.filter(o => o.supplier === account.supplier && o.currency === "VND" && o.minorScale === 0)
    : [];
  const offerOptions = eligibleOffers.map(offer => {
    const details = prices.get(offer.id);
    const price = details?.approvedUnitMinor ?? null;
    return { value: offer.id, disabled: !!details?.drift,
      label: `${offer.sku} · ${offer.title} · Giá duyệt: ${formatMoney(price, 0, "VND")}${details?.drift ? ` · ${workerReason(details.drift).label}` : ""}` };
  });
  const validSelection = (ids: string[]) => ids.length > 0 && ids.length <= 32
    && ids.every(id => offerOptions.some(o => o.value === id && !o.disabled));
  const approval = useMutation({
    mutationFn: (body: PolicyBody) => api.request<{ revision: number }>("/admin/procurement/policies", { method: "POST", body }),
    onSuccess: result => {
      void refresh();
      void message.success(`Đã duyệt chính sách bản ${result.revision}.`);
      close();
    },
  });
  const spend = catalogData?.spend;
  const reviewBlocked = review && (!account || account.id !== review.accountId || account.environment !== review.environment
    || !validSelection(review.offerIds) || Date.parse(review.validUntil) <= Date.now());

  return <Modal open title="Duyệt chính sách mua" width={650}
    okText={review ? "Xác nhận duyệt" : "Xem lại chính sách"} cancelText={review ? "Quay lại" : "Hủy"}
    closable={!approval.isPending} mask={{ closable: false }} keyboard={!approval.isPending}
    cancelButtonProps={{ disabled: approval.isPending }}
    okButtonProps={{ disabled: !account || !vndWallet(account) || manualSupplier || !!reviewBlocked, loading: approval.isPending }}
    onCancel={() => {
      if (review) { setReview(undefined); approval.reset(); }
      else close();
    }}
    onOk={() => {
      if (approval.isPending || !account || !vndWallet(account) || manualSupplier) return;
      if (!review) form.submit();
      else if (!reviewBlocked) approval.mutate(review);
    }}>
    <p>Hạn mức mua tự động toàn hệ thống mỗi ngày {spend ? `${formatMoney(spend.capMinor, spend.minorScale, spend.currency)} (${spend.timezone})` : "· Chưa có dữ liệu"}</p>
    {catalog.isError && <Alert type="warning" showIcon title="Chưa tải được giá đã duyệt và hạn mức toàn hệ thống." />}
    {approval.isError && <Alert type="error" showIcon title={errorText(approval.error)} />}
    {account && !vndWallet(account) && <Alert type="warning" showIcon title="Mua tự động cần ví VND với đơn vị đồng. Tài khoản này không thể duyệt." />}
    {manualSupplier && <Alert type="warning" showIcon title={workerReason("MANUAL_SUPPLIER").label} />}
    {offerOptions.some(offer => offer.disabled) && <Alert type="warning" showIcon
      message="Có mặt hàng cần rà lại danh mục hoặc duyệt lại giá."
      action={onOfferReview && <Button size="small" onClick={() => { close(); onOfferReview(); }}>Mở Gói nguồn</Button>} />}
    {reviewBlocked && <Alert type="warning" showIcon title="Thông tin đã thay đổi. Quay lại và kiểm tra chính sách." />}
    <Form name="procurement-policy" form={form} layout="vertical" style={review ? { display: "none" } : undefined}
      initialValues={{ supplier: initial.supplier, accountId: initial.id, periodTimezone: operatorTimeZone, buyerDemandEnabled: false }}
      onFinish={({ supplier: selectedSupplier, validFrom, validUntil, ...fields }) => {
        if (!account || selectedSupplier !== account.supplier || fields.accountId !== account.id
          || !vndWallet(account) || !validSelection(fields.offerIds)) return;
        const timezone = fields.periodTimezone.trim();
        try {
          new Intl.DateTimeFormat("vi", { timeZone: timezone });
        } catch {
          form.setFields([{ name: "periodTimezone", errors: ["Nhập tên múi giờ hợp lệ."] }]);
          return;
        }
        const end = parseOperatorTime(validUntil);
        const start = validFrom ? parseOperatorTime(validFrom) : undefined;
        if (!Number.isFinite(+end) || (start && !Number.isFinite(+start)) || +end <= Math.max(Date.now(), start ? +start : 0)) {
          setDateError("Chọn thời điểm hết hiệu lực trong tương lai và sau thời điểm bắt đầu.");
          return;
        }
        setDateError("");
        setReview({ ...fields, periodTimezone: timezone, environment: account.environment, currency: "VND",
          ...(start && { validFrom: start.toISOString() }), validUntil: end.toISOString() });
      }}>
      <Form.Item name="supplier" label="Nhà cung cấp" rules={[{ required: true }]}>
        <Select options={[...new Map(accounts.map(a => [a.supplier, { value: a.supplier, label: a.supplierName }])).values()]}
          onChange={() => form.setFields([{ name: "accountId", value: undefined, errors: [] }, { name: "offerIds", value: [], errors: [] }])} />
      </Form.Item>
      <Form.Item name="accountId" label="Tài khoản nhà cung cấp" rules={[{ required: true }]}>
        <Select options={accounts.filter(a => a.supplier === supplier).map(a => ({
          value: a.id, label: `${a.account} · ${a.environment} · ${a.currency}`,
        }))} onChange={() => form.setFields([{ name: "offerIds", value: [], errors: [] }])} />
      </Form.Item>
      {account && <RecordDetails fields={[["Môi trường", account.environment], ["Ví VND", vndWallet(account) ? account.wallet : "—"],
        ["Chính sách hiện có", account.policy ? `Bản ${account.policy.revision}` : "Chưa duyệt"]]} />}
      <Form.Item name="offerIds" label="Mặt hàng được phép mua" rules={[{ validator: (_, value: string[] = []) =>
        validSelection(value) ? Promise.resolve() : Promise.reject(new Error("Chọn từ 1 đến 32 mặt hàng khả dụng.")) }]}>
        <Select mode="multiple" options={offerOptions} disabled={!offerOptions.length} />
      </Form.Item>
      {amounts.map(([name, label]) => <Form.Item key={name} name={name} label={label}
        rules={[{ required: true, pattern: name === "maxBuyerExposureMinor" ? /^(0|[1-9][0-9]{0,17})$/ : /^[1-9][0-9]{0,17}$/,
          message: "Nhập số tiền hợp lệ bằng đồng." }]}>
        <Input inputMode="numeric" suffix="VND" maxLength={18} />
      </Form.Item>)}
      {limits.map(([name, label, min, max]) => <Form.Item key={name} name={name} label={label}
        rules={[{ required: true, type: "integer", min, max, message: `Nhập số nguyên từ ${min} đến ${max}.` }]}>
        <InputNumber min={min} max={max} precision={0} />
      </Form.Item>)}
      <Form.Item name="periodTimezone" label="Múi giờ" rules={[{ required: true, whitespace: true, max: 64 }]}>
        <Input maxLength={64} />
      </Form.Item>
      <Form.Item name="validFrom" label="Có hiệu lực từ (giờ Việt Nam)" extra="Để trống để áp dụng ngay khi duyệt.">
        <Input type="datetime-local" />
      </Form.Item>
      <Form.Item name="validUntil" label="Hết hiệu lực lúc (giờ Việt Nam)" rules={[{ required: true }]}>
        <Input type="datetime-local" />
      </Form.Item>
      {dateError && <Alert type="error" showIcon title={dateError} />}
      <Form.Item name="buyerDemandEnabled" valuePropName="checked"><Checkbox>{buyerLabel}</Checkbox></Form.Item>
    </Form>
    {review && <RecordDetails fields={[
      ["Nhà cung cấp", account?.supplierName ?? "—"], ["Tài khoản", account?.account ?? "—"],
      ["Môi trường", review.environment], ["Ví VND", account?.wallet ?? "—"],
      ["Mặt hàng được phép mua", <ul>{review.offerIds.map(id => <li key={id}>{offerOptions.find(o => o.value === id)?.label ?? "Không còn khả dụng"}</li>)}</ul>],
      ...amounts.map(([name, label]): [string, string] => [label, formatMoney(review[name], 0, "VND")]),
      ...limits.map(([name, label]): [string, string] => [label, String(review[name])]),
      ["Múi giờ", review.periodTimezone], ["Có hiệu lực từ", review.validFrom ? when(review.validFrom) : "Khi duyệt"],
      ["Hết hiệu lực lúc", when(review.validUntil)], [buyerLabel, review.buyerDemandEnabled ? "Có" : "Không"],
    ]} />}
  </Modal>;
}
