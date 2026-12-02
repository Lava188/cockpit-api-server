import { Alert, Button, Form, Input } from "antd";
import { useLogin } from "@refinedev/core";
import { useState } from "react";
import { text } from "../text";
export function Login() {
  const { mutate: login, isPending } = useLogin();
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
        {error && <Alert role="alert" type="error" showIcon title={error} />}
        <Form
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => {
            setError("");
            login(values, {
              onSuccess: (result) => {
                if (!result.success)
                  setError(result.error?.message || "Sign in failed.");
              },
              onError: () => setError("Sign in failed. Try again."),
            });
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
            <Input autoComplete="username" autoFocus />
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
            <Input.Password autoComplete="current-password" />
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
