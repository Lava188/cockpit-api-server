import { CopyOutlined } from "@ant-design/icons";
import { App, Button, Tooltip } from "antd";
import type { ReactNode } from "react";
import { copyText } from "../platform/desktop";

const identifierPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function CopyableValue({ label, value }: { label: string; value: string }) {
  const { message } = App.useApp();
  const copyLabel = `Sao chép ${label}`;

  async function copy() {
    try {
      await copyText(value);
      message.success(`${label} đã được sao chép.`);
    } catch {
      message.error("Không truy cập được bộ nhớ tạm. Hãy chọn và sao chép văn bản thủ công.");
    }
  }

  return <span className="identifier-value">
    <code>{value}</code>
    <Tooltip title={copyLabel} placement="right" trigger={["hover", "focus"]} styles={{ root: { pointerEvents: "none" } }}>
      <Button type="text" size="small" icon={<CopyOutlined aria-hidden="true" />}
        aria-label={copyLabel} onClick={() => void copy()} />
    </Tooltip>
  </span>;
}

export function identifierField(label: string, value: string | null | undefined, unavailable = "Chưa ghi nhận"): [string, ReactNode] {
  return [label, value && identifierPattern.test(value)
    ? <CopyableValue label={label} value={value} />
    : <span className="metadata">{unavailable}</span>];
}

export function identifierItem(label: string, value: string | null | undefined, unavailable?: string) {
  const [, children] = identifierField(label, value, unavailable);
  return { key: label, label, children };
}
