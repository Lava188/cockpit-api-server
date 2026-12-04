import { Alert, Button, Form, Input } from "antd";
import { useState } from "react";
import { useNavigate } from "react-router";
import { api } from "../api/client";
import { authProvider } from "../providers/auth";
import { desktop } from "../platform/desktop";
import { ConnectionSettings } from "../platform/ConnectionSettings";
import { text } from "../text";
export function Login() {
  const [form] = Form.useForm();
  const navigate = useNavigate();
  const [isPending, setPending] = useState(false);
  const [ready, setReady] = useState(!desktop);
  const [expired, setExpired] = useState(() => desktop && api.sessionExpired());
  const [error, setError] = useState("");
  return (
    <main className="login-page">
      <div className="login-brand">
        TN<span>{text.brand} / Admin</span>
      </div>
      <section className="login-panel">
        <div className="eyebrow">ADMINISTRATOR ACCESS</div>
        <h1>Welcome back</h1>
        <p>Sign in to manage your Shop TNS workspace.</p>
        {desktop && <ConnectionSettings onReady={setReady} disabled={isPending} />}
        {expired && <Alert role="status" type="warning" showIcon title="Your administrator session expired or was revoked. Sign in again." />}
        {error && <Alert role="alert" type="error" showIcon title={error} />}
        <Form
          layout="vertical"
          form={form}
          disabled={!ready || isPending}
          requiredMark={false}
          onFinish={async ({ login, password }) => {
            if (!ready || isPending) return;
            setError("");
            setExpired(false);
            setPending(true);
            form.setFieldValue("password", "");
            try {
              const result = await authProvider.login({ login, password });
              if (result.success) navigate(result.redirectTo ?? "/", { replace: true });
              else setError(result.error?.message || "Sign in failed.");
            } finally {
              setPending(false);
            }
          }}
        >
          <Form.Item
            name="login"
            label={text.login}
            rules={[
              { required: true, message: "Enter your administrator login." },
              {
                pattern: /^[a-zA-Z0-9][a-zA-Z0-9@._+-]{2,199}$/,
                message: "Use 3–200 supported login characters.",
              },
            ]}
            normalize={(v) => v.trim()}
          >
            <Input autoComplete={desktop ? "off" : "username"} autoFocus={!desktop} />
          </Form.Item>
          <Form.Item
            name="password"
            label={text.password}
            rules={[
              { required: true, message: "Enter your password." },
              {
                min: 12,
                message: "Password must contain at least 12 characters.",
              },
              {
                validator: (_, v) =>
                  !v || new TextEncoder().encode(v).length <= 1024
                    ? Promise.resolve()
                    : Promise.reject(new Error("Password exceeds 1024 bytes.")),
              },
            ]}
          >
            <Input.Password autoComplete={desktop ? "off" : "current-password"} />
          </Form.Item>
          <Button type="primary" htmlType="submit" block loading={isPending}>
            {text.signIn}
          </Button>
        </Form>
        <div className="login-note">
          Authorized administrators only. Sessions stay in memory; reloading
          requires signing in again.
        </div>
      </section>
      <footer>Shop TNS · Administration workspace</footer>
    </main>
  );
}
