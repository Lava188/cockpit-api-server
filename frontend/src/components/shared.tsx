import { Alert, Button, Space, Tag } from "antd";
import { errorText } from "../api/client";
import { text } from "../text";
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
    <Tag color={status === "ACTIVE" ? "success" : "default"}>
      {status === "ACTIVE" ? "Active" : "Disabled"}
    </Tag>
  );
}
export function Pager({
  page,
  count,
  next,
  previous,
  loading,
}: {
  page: number;
  count: number;
  next: () => void;
  previous: () => void;
  loading: boolean;
}) {
  return (
    <div className="pager">
      <span>
        Page {page} · {count} records loaded · Total unavailable
      </span>
      <Space>
        <Button disabled={page === 1 || loading} onClick={previous}>
          Previous
        </Button>
        <Button disabled={count < 20 || page >= 5001 || loading} onClick={next}>
          Next
        </Button>
      </Space>
    </div>
  );
}
