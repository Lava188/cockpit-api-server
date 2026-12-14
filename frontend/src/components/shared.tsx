import { Alert, Button, Space, Tag } from "antd";
import { errorText } from "../api/client";
import { codeLabel, text } from "../text";
import type { ReactNode } from "react";
export function PageTitle({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="page-title">
      <div>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {action}
    </div>
  );
}
export function ErrorState({
  error,
  retry,
}: {
  error: unknown;
  retry?: () => void;
}) {
  return (
    <Alert
      role="alert"
      type="error"
      showIcon
      title={errorText(error)}
      action={retry && <Button onClick={retry}>{text.retry}</Button>}
    />
  );
}
export function StatusTag({ status }: { status: string }) {
  return (
    <Tag color={["ACTIVE", "PUBLISHED"].includes(status) ? "success" : "default"}>
      {codeLabel(status)}
    </Tag>
  );
}
export function Pager({
  page,
  count,
  total,
  next,
  previous,
  loading,
}: {
  page: number;
  count: number;
  total?: number;
  next: () => void;
  previous: () => void;
  loading: boolean;
}) {
  return (
    <div className="pager">
      <span>
        Trang {page} · {total === undefined ? `Đã tải ${count} bản ghi · Chưa có tổng số` : `${total} bản ghi phù hợp`}
      </span>
      <Space>
        <Button disabled={page === 1 || loading} onClick={previous}>
          Trang trước
        </Button>
        <Button disabled={(total === undefined ? count < 20 : page * 20 >= total) || page >= 5001 || loading} onClick={next}>
          Trang sau
        </Button>
      </Space>
    </div>
  );
}
