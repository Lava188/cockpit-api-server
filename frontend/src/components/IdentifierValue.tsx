import { CopyOutlined } from "@ant-design/icons";
import { App, Button, Tooltip } from "antd";
import type { ReactNode } from "react";

const identifierPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function IdentifierValue({ label, value }: { label: string; value: string }) {
  const { message } = App.useApp();
  const copyLabel = `Copy ${label}`;

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      message.success(`${label} copied.`);
    } catch {
      message.error("Clipboard access failed. Select and copy the identifier manually.");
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

export function identifierField(label: string, value: string | null | undefined, unavailable = "Not recorded"): [string, ReactNode] {
  return [label, value && identifierPattern.test(value)
    ? <IdentifierValue label={label} value={value} />
    : <span className="metadata">{unavailable}</span>];
}

export function identifierItem(label: string, value: string | null | undefined, unavailable?: string) {
  const [, children] = identifierField(label, value, unavailable);
  return { key: label, label, children };
}
