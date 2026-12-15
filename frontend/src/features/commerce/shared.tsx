import { useId, useRef, useState, type ReactNode } from "react";
import { Button, Descriptions, Drawer, Form, Select, Space, Tag } from "antd";
import { Link } from "react-router";
import { ErrorState } from "../../components/shared";
import { useDebouncedSearch, operatorTime } from "../catalog/shared";
import { label } from "../sources/data";
import { customerPath, useCommercePage, useCommerceRead, type Customer } from "./data";

export const when = (value: string | null) => value ? operatorTime(value) : "—";

export function State({ value }: { value: string }) {
  const color = ["Đang hoạt động", "Đã giao", "Đã thanh toán", "Đã phân bổ", "Đã xác nhận", "Đã giao gói", "Hoàn tất", "Đã hoàn tiền"].includes(value) ? "success"
    : ["Thất bại", "Bị chặn"].includes(value) ? "error"
      : ["Đã thu hồi", "Hết hạn", "Đã tắt", "Cần xử lý", "Đã cách ly", "Quá thời gian chờ", "Chưa hoàn tất", "Đang chờ hoàn tiền"].includes(value) ? "warning" : "default";
  return <Tag className="business-state" data-tone={color}>{value}</Tag>;
}
export const lifecycleLabel = (value?: string) => value ? label(value) : "Không khả dụng";
export const recordOptions = (values: string[]) => values.map(value => ({ value, label: lifecycleLabel(value) }));

export function RecordDetails({ fields }: { fields: [string, ReactNode][] }) {
  return <Descriptions size="small" bordered column={1} className="catalog-details"
    items={fields.map(([name, children]) => ({ key: name, label: name, children }))} />;
}

const accessReasons: Record<string, string> = {
  CUSTOMER_DISABLED: "Tài khoản khách hàng đã tắt",
  KEY_REVOKED: "Khóa API đã bị thu hồi",
  KEY_EXPIRED: "Khóa API đã hết hạn",
  KEY_DISABLED: "Khóa API đã bị tắt",
  KEY_UNAVAILABLE: "Khóa theo gói không khả dụng",
  SUBSCRIPTION_INACTIVE: "Gói đăng ký không hoạt động",
  SUBSCRIPTION_NOT_STARTED: "Gói đăng ký chưa bắt đầu",
  ALLOCATION_UNAVAILABLE: "Phân bổ riêng không khả dụng",
  ASSIGNMENT_ENDED: "Lượt gán đã kết thúc",
  SOURCE_INACTIVE: "Nguồn không hoạt động",
  GATEWAY_OFF: "Chức năng thực thi Gateway đang tắt",
  NO_APPROVED_ENDPOINT: "Chưa có điểm cuối Gateway được phê duyệt",
  EXECUTION_SCOPE: "Chế độ Gateway không cho phép phạm vi này",
  ADMISSION_REQUIREMENTS: "Chưa đáp ứng điều kiện tiếp nhận của Gateway",
  NO_ELIGIBLE_SUBSCRIPTION: "Không có gói đăng ký đủ điều kiện cho khóa này",
  ACCOUNT_CHECK_REQUIRED: "Phụ thuộc vào khóa, gói đăng ký và yêu cầu",
  REQUEST_CHECK_REQUIRED: "Gateway xét điều kiện tiếp nhận cho từng yêu cầu",
};

export function EffectiveAccess({ customerId, keyId, subscriptionId, fallback }: {
  customerId: string; keyId?: string | null; subscriptionId?: string; fallback?: string;
}) {
  const scope = new URLSearchParams();
  if (keyId) scope.set("keyId", keyId);
  if (subscriptionId) scope.set("subscriptionId", subscriptionId);
  const query = useCommerceRead<{ status: "BLOCKED" | "CONDITIONAL"; reason: string }>(
    `${customerPath(customerId)}/effective-access?${scope}`, true, 30_000);
  if (query.isError) return <>{fallback ?? "Không khả dụng"}</>;
  if (!query.data) return <span role="status">Đang kiểm tra quyền truy cập…</span>;
  const { status, reason } = query.data;
  if (status !== "BLOCKED" && status !== "CONDITIONAL") return <>Không khả dụng</>;
  return <>{status === "BLOCKED" ? "Bị chặn" : "Có điều kiện"} · {accessReasons[reason] ?? "Xem chính sách Gateway"}</>;
}

export function CustomerLink({ id, name }: { id: string; name?: string }) {
  return <Link to={`/customers/${id}`}>{name ?? "Xem khách hàng"}</Link>;
}

export function CustomerPicker({ value, change }: { value?: string; change: (value?: string) => void }) {
  const [search, setSearch] = useState("");
  const term = useDebouncedSearch(search);
  const query = useCommercePage<Customer>("/admin/customers", 1, { search: term || undefined });
  const [selected, setSelected] = useState<{ value: string; label: string }>();
  const options = query.data?.data.map(row => ({ value: row.id, label: row.name })) ?? [];
  if (selected && value === selected.value && !options.some(row => row.value === value)) options.unshift(selected);
  return <>
    <Select aria-label="Lọc theo khách hàng" className="commerce-selector" placeholder="Tất cả khách hàng"
      allowClear showSearch filterOption={false} value={value} onSearch={setSearch}
      loading={query.isFetching || term !== search.trim()} options={options}
      onChange={(id, option) => {
        setSelected(option && !Array.isArray(option) ? option : undefined);
        change(id);
      }}
      notFoundContent={query.isFetching ? "Đang tìm khách hàng…" : query.isError ? "Không tìm kiếm được khách hàng" : "Không tìm thấy khách hàng phù hợp"} />
    {query.isError && <ErrorState error={query.error} retry={() => void query.refetch()} />}
  </>;
}

export function RecordScope({ synthetic, internal, complimentary }: { synthetic: boolean; internal?: boolean; complimentary?: boolean }) {
  return <>
    {synthetic && <Tag color="warning">Dữ liệu kiểm thử</Tag>}
    {internal && <Tag color="blue">Nghiệm thu nội bộ</Tag>}
    {complimentary && <Tag color="blue">Cấp miễn phí</Tag>}
  </>;
}

export function ActionDrawer<T extends object>({ title, initial, close, submit, children, action, danger, ready = true }: {
  title: string;
  initial?: T;
  close: () => void;
  submit: (values: T) => Promise<void>;
  children: ReactNode;
  action: string;
  danger?: boolean;
  ready?: boolean;
}) {
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState<unknown>();
  const formId = useId();
  return <Drawer open size={480} title={title} keyboard={!pending} closable={!pending}
    mask={{ closable: !pending }} onClose={() => { if (!inFlight.current) close(); }}>
    {error ? <ErrorState error={error} /> : null}
    <Form<T> name={formId} layout="vertical" requiredMark={false} initialValues={initial}
      disabled={pending} scrollToFirstError={{ focus: true }} onFinish={async values => {
        if (inFlight.current || !ready) return;
        inFlight.current = true;
        setPending(true);
        setError(undefined);
        try {
          await submit(values);
          close();
        } catch (failure) {
          setError(failure);
        } finally {
          inFlight.current = false;
          setPending(false);
        }
      }}>
      {children}
      <Space wrap>
        <Button type="primary" htmlType="submit" danger={danger} loading={pending} disabled={!ready}>{action}</Button>
        <Button disabled={pending} onClick={close}>Hủy</Button>
      </Space>
    </Form>
  </Drawer>;
}
