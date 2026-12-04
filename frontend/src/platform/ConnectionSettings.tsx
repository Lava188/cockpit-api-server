import { Alert, Button, Form, Input, Modal, Radio, Space } from "antd";
import { useEffect, useState } from "react";
import { api } from "../api/client";
import { connectionError, connectionProfile, localOrigin, saveConnection, testConnection, type Health } from "./desktop";

const healthText: Record<Health, string> = {
  reachable: "Backend reachable. Gateway ready.",
  readiness_unavailable: "Backend reachable. Gateway readiness is unavailable during maintenance or a database issue. You can continue to Admin sign-in.",
};

export function ConnectionSettings({ onReady, disabled }: { onReady?: (ready: boolean) => void; disabled?: boolean }) {
  const [origin, setOrigin] = useState("");
  const [health, setHealth] = useState<Health>();
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(!!onReady);
  const [retry, setRetry] = useState(0);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    let current = true;
    void connectionProfile().then(async (profile) => {
      if (!current) return;
      setOrigin(profile.origin);
      if (onReady) {
        const outcome = await testConnection(profile.origin);
        if (current) {
          setHealth(outcome);
          onReady(true);
        }
      }
    }).catch((failure: unknown) => {
      if (current) setError(connectionError(failure));
    }).finally(() => {
      if (current) setChecking(false);
    });
    return () => { current = false; };
  }, [onReady, retry]);

  return <div className="desktop-connection">
    {origin && <code className="desktop-origin">{origin}</code>}
    {checking && <div role="status">Checking backend…</div>}
    {health && <div role="status">{healthText[health]}</div>}
    {error && <Alert type="error" showIcon title={error} />}
    <Space wrap>
      <Button size="small" disabled={disabled || !origin} onClick={() => setEditing(true)}>Change server connection</Button>
      {onReady && <Button size="small" loading={checking} disabled={disabled} onClick={() => {
        onReady(false);
        setHealth(undefined);
        setError("");
        setChecking(true);
        setRetry((attempt) => attempt + 1);
      }}>Retry connection check</Button>}
    </Space>
    {editing && <ConnectionEditor origin={origin} close={() => setEditing(false)} />}
  </div>;
}

function ConnectionEditor({ origin, close }: { origin: string; close: () => void }) {
  const [mode, setMode] = useState(origin.startsWith("http:") ? "local" : "remote");
  const [local, setLocal] = useState(mode === "local" ? origin : localOrigin);
  const [remote, setRemote] = useState(mode === "remote" ? origin : "");
  const [health, setHealth] = useState<Health>();
  const [error, setError] = useState("");
  const [action, setAction] = useState<"test" | "save">();
  const candidate = mode === "local" ? local : remote;

  function resetResult() {
    setHealth(undefined);
    setError("");
  }

  async function submit(operation: "test" | "save") {
    setAction(operation);
    setError("");
    try {
      if (mode === "remote" && !candidate.trim().startsWith("https://")) {
        setError("Enter an HTTPS origin for a remote server.");
        return;
      }
      if (mode === "local" && !candidate.trim().startsWith("http://")) {
        setError("Enter a loopback HTTP origin for local development.");
        return;
      }
      if (operation === "test") {
        setHealth(await testConnection(candidate));
        return;
      }
      await saveConnection(candidate);
      api.clear();
      // A full reload clears query and mutation caches, mounted dialogs and one-time keys.
      window.history.replaceState(null, "", "#/login");
      window.location.reload();
    } catch (failure) {
      setHealth(undefined);
      setError(connectionError(failure));
    } finally {
      setAction(undefined);
    }
  }

  return <Modal open title="Server connection" onCancel={close} closable={!action}
    mask={{ closable: false }} keyboard={!action}
    footer={[
      <Button key="cancel" onClick={close} disabled={!!action}>Cancel</Button>,
      <Button key="test" form="desktop-origin-form" htmlType="submit" loading={action === "test"}
        disabled={!candidate.trim() || action === "save"}>Test connection</Button>,
      <Button key="save" type="primary" loading={action === "save"} disabled={!health || action === "test"}
        onClick={() => void submit("save")}>Save and sign in</Button>,
    ]}>
    <Form id="desktop-origin-form" layout="vertical" onFinish={() => void submit("test")}>
      <Form.Item label="Connection type">
        <Radio.Group aria-label="Connection type" value={mode} disabled={!!action} onChange={(event) => {
          setMode(event.target.value);
          resetResult();
        }} options={[{ label: "Local development", value: "local" }, { label: "Remote server", value: "remote" }]} />
      </Form.Item>
      <Form.Item label="Backend origin" htmlFor="desktop-backend-origin" validateStatus={error ? "error" : undefined}>
        <Input id="desktop-backend-origin" value={candidate} disabled={!!action} autoComplete="off" spellCheck={false}
          onChange={(event) => {
            (mode === "local" ? setLocal : setRemote)(event.target.value);
            resetResult();
          }} />
      </Form.Item>
      {error && <Alert type="error" role="alert" showIcon title={error} />}
      {health && <Alert type={health === "reachable" ? "success" : "info"} role="status" showIcon title={healthText[health]} />}
    </Form>
  </Modal>;
}
