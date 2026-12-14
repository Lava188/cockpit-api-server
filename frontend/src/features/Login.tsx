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
        TN<span>{text.brand} / Quản trị</span>
      </div>
      <section className="login-panel">
        <h1>Đăng nhập quản trị</h1>
        <p>Đăng nhập để quản lý hệ thống Shop TNS.</p>
        {desktop && <ConnectionSettings onReady={setReady} disabled={isPending} />}
        {expired && <Alert role="status" type="warning" showIcon title="Phiên quản trị đã hết hạn hoặc bị thu hồi. Hãy đăng nhập lại." />}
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
              else setError(result.error?.message || "Đăng nhập thất bại.");
            } finally {
              setPending(false);
            }
          }}
        >
          <Form.Item
            name="login"
            label={text.login}
            rules={[
              { required: true, message: "Nhập tên đăng nhập quản trị." },
              {
                pattern: /^[a-zA-Z0-9][a-zA-Z0-9@._+-]{2,199}$/,
                message: "Tên đăng nhập phải có từ 3 đến 200 ký tự hợp lệ.",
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
              { required: true, message: "Nhập mật khẩu." },
              {
                min: 12,
                message: "Mật khẩu phải có ít nhất 12 ký tự.",
              },
              {
                validator: (_, v) =>
                  !v || new TextEncoder().encode(v).length <= 1024
                    ? Promise.resolve()
                    : Promise.reject(new Error("Mật khẩu vượt quá 1024 byte.")),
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
          Dành cho quản trị viên được cấp quyền. Khi tải lại trang, bạn cần đăng nhập lại.
        </div>
      </section>
    </main>
  );
}
