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
    <Tag color={["ACTIVE", "PUBLISHED"].includes(status) ? "success" : "default"}>
      {status[0] + status.slice(1).toLowerCase()}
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
        Page {page} · {total === undefined ? `${count} ${count === 1 ? "record" : "records"} loaded · Total unavailable` : `${total} matching ${total === 1 ? "record" : "records"}`}
      </span>
      <Space>
        <Button disabled={page === 1 || loading} onClick={previous}>
          Previous
        </Button>
        <Button disabled={(total === undefined ? count < 20 : page * 20 >= total) || page >= 5001 || loading} onClick={next}>
          Next
        </Button>
      </Space>
    </div>
  );
}
