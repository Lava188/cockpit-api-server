import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "./client";
const session = {
  token: "adm_fixture_session",
  tokenType: "Bearer" as const,
  expiresAt: new Date(Date.now() + 60000).toISOString(),
};
const response = (status = 200) =>
  new Response(JSON.stringify({ ok: true }), { status });
afterEach(() => vi.useRealTimers());
describe("central transport", () => {
  it("sends Bearer credentials without cookies or cache", async () => {
    const fetcher = vi.fn().mockResolvedValue(response());
    const client = new ApiClient("", fetcher);
    client.setSession(session);
    await client.request("/admin/auth/me");
    expect(fetcher).toHaveBeenCalledWith(
      "/admin/auth/me",
      expect.objectContaining({
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        headers: expect.objectContaining({
          Authorization: "Bearer adm_fixture_session",
        }),
      }),
    );
    client.clear();
  });
  it("keeps login anonymous", async () => {
    const fetcher = vi.fn().mockResolvedValue(response());
    const client = new ApiClient("", fetcher);
    client.setSession(session);
    await client.request("/admin/auth/login", {
      anonymous: true,
      method: "POST",
      body: { login: "fixture", password: "fixture-password" },
    });
    expect(fetcher.mock.calls[0][1].headers.Authorization).toBeUndefined();
    client.clear();
  });
  it("discards a sign-in response when its local session context changed", async () => {
    let deliver!: (value: Response) => void;
    const client = new ApiClient("", vi.fn(() => new Promise<Response>(resolve => { deliver = resolve; })));
    const request = client.request("/admin/auth/login", { anonymous: true, method: "POST" });
    client.clear();
    deliver(response());
    await expect(request).rejects.toThrow("Phiên quản trị đã thay đổi");
    expect(client.hasSession()).toBe(false);
  });
  it("clears a revoked session on 401 and notifies listeners", async () => {
    const client = new ApiClient("", vi.fn().mockResolvedValue(response(401)));
    const notify = vi.fn();
    client.setSession(session);
    client.subscribe(notify);
    await expect(client.request("/admin/categories")).rejects.toMatchObject({
      statusCode: 401,
    });
    expect(client.hasSession()).toBe(false);
    expect(notify).toHaveBeenCalledOnce();
  });
  it("keeps the session on authorization failure", async () => {
    const client = new ApiClient("", vi.fn().mockResolvedValue(response(403)));
    client.setSession(session);
    await expect(client.request("/admin/categories")).rejects.toMatchObject({
      statusCode: 403,
    });
    expect(client.hasSession()).toBe(true);
    client.clear();
  });
  it.each([200, 401])("rejects a delayed %s from a replaced administrator session", async (status) => {
    let deliver!: (value: Response) => void;
    const transport = vi.fn(() => new Promise<Response>(resolve => { deliver = resolve; }));
    const client = new ApiClient("", transport);
    client.setSession(session);
    const request = client.request("/admin/plans/example/inventory");
    client.clear();
    client.setSession({ ...session, token: "adm_next_session" });
    deliver(response(status));
    await expect(request).rejects.toThrow("Phiên quản trị đã thay đổi");
    expect(client.hasSession()).toBe(true);
    client.clear();
  });
  it("expires using the server timestamp", () => {
    vi.useFakeTimers();
    const client = new ApiClient();
    client.setSession({
      ...session,
      expiresAt: new Date(Date.now() + 1000).toISOString(),
    });
    vi.advanceTimersByTime(1001);
    expect(client.hasSession()).toBe(false);
  });
  it("maps network failures to a recoverable message", async () => {
    const client = new ApiClient(
      "",
      vi.fn().mockRejectedValue(new Error("private details")),
    );
    await expect(client.request("/admin/auth/me")).rejects.toMatchObject({
      statusCode: 0,
      message: expect.stringContaining("Không kết nối được"),
    });
  });
  it.each([
    ["source_credential_rejected", /từ chối khóa API/],
    ["source_model_access_denied", /từ chối liệt kê mô hình/],
    ["source_models_rate_limited", /đợi trước khi thử lại/],
    ["source_models_timeout", /quá thời gian chờ/],
    ["source_models_too_large", /giới hạn 2 MiB sau giải mã/],
    ["source_models_malformed_json", /JSON sai định dạng/],
    ["source_models_unsupported_schema", /Phản hồi danh sách mô hình không được hỗ trợ/],
    ["source_models_empty", /danh sách mô hình trống/],
  ])("shows a sanitized message for %s", async (code, message) => {
    const client = new ApiClient("", vi.fn().mockResolvedValue(
      Response.json({ error: { code, message: "synthetic private upstream detail" } }, { status: 422 }),
    ));
    client.setSession(session);
    try {
      await expect(client.request("/admin/sources/validate-and-save", { method: "POST", body: {} }))
        .rejects.toMatchObject({ statusCode: 422, code, message: expect.stringMatching(message) });
      expect(client.hasSession()).toBe(true);
    } finally {
      client.clear();
    }
  });
  it.each([
    "http://public.example",
    "https://example.com/path",
    "https://user:password@example.com",
  ])("rejects unsafe origin %s", (origin) => {
    expect(() => new ApiClient(origin)).toThrow();
  });
  it("rejects arbitrary endpoints", async () => {
    await expect(
      new ApiClient().request("https://example.com"),
    ).rejects.toThrow("Đường dẫn API không được hỗ trợ.");
  });
});
describe("procurement refusals (QA-03)", () => {
  it("shows the refusal reason instead of a generic conflict", async () => {
    const body = { error: { code: "procurement_quote_mismatch", message: "Resource conflict", type: "gateway_error" } };
    const client = new ApiClient("", vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status: 409 })));
    client.setSession(session);
    const error = await client.request("/admin/procurement/batches", { method: "POST", body: {} })
      .then(() => ({ code: "", message: "" }), (e: { code?: string; message: string }) => e);
    expect(error.code).toBe("procurement_quote_mismatch");
    expect(error.message).toMatch(/Tổng tối đa/);
    client.clear();
  });
});
