import { beforeEach, afterEach, expect, it, vi } from "vitest";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { DashboardApp } from "../App";
import { api } from "../api/client";
const category = {
  id: "00000000-0000-4000-8000-000000000001",
  code: "FIXTURE",
  name: "Fixture ecosystem",
  description: "Disposable mocked category",
  status: "ACTIVE",
  created_at: "2026-12-02T00:00:00Z",
  updated_at: "2026-12-02T00:00:00Z",
};
let calls: { path: string; method: string; body: any }[] = [];
beforeEach(() => {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit = {}) => {
      const method = init.method || "GET";
      calls.push({
        path,
        method,
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (path === "/admin/auth/me")
        return new Response(
          JSON.stringify({
            id: "fixture-admin",
            login: "fixture",
            display_name: "Fixture administrator",
            role: "ADMIN",
          }),
        );
      if (path === "/admin/auth/logout") return new Response('{"ok":true}');
      if (path.startsWith("/admin/operations/overview?"))
        return new Response(JSON.stringify({
          business: {
            asOf: "2026-12-04T00:00:00Z", customers: 0, activeCustomers: 0, activeSubscriptions: 0,
            expiringSubscriptions: 0, ordersNeedingAttention: 0, paymentReconciliation: 0,
            outstandingOrders: 0, eligibleAllowances: 0, revenue: [], sourceInventory: [], orders: [], expiring: [], sourceProblems: [],
          },
          usage: { summary: { attempts: 0, completed: 0, failed: 0, cancelled: 0, pending: 0, unsuccessful: 0, measured: 0, tokens: null },
            series: [], protocols: [], provenance: [] },
          runtime: { mode: "off", backend: "ok", database: "ok", readiness: "unavailable" },
        }));
      if (path.startsWith("/admin/audit-logs?")) return new Response('{"data":[],"limit":5,"offset":0,"total":0}');
      if (path.startsWith("/admin/categories?")) {
        const query = new URL(path, "http://localhost").searchParams;
        const offset = Number(query.get("offset"));
        const search = query.has("search");
        const rows = Array.from({ length: 21 }, (_, i) => ({
          ...category,
          id: category.id.slice(0, -2) + String(i).padStart(2, "0"),
          code: `FIXTURE_${i}`,
          name: i === 0 ? category.name : `Fixture ${i}`,
        }));
        return new Response(
          JSON.stringify({
            data: search ? [] : rows.slice(offset, offset + 20),
            limit: 20,
            offset,
            total: search ? 0 : rows.length,
          }),
        );
      }
      if (path === "/admin/categories" && method === "POST")
        return new Response(
          JSON.stringify({ ...category, ...JSON.parse(String(init.body)) }),
          { status: 201 },
        );
      if (path.startsWith("/admin/categories/"))
        return new Response(JSON.stringify(category));
      if (path.startsWith("/admin/products?"))
        return new Response('{"data":[],"limit":20,"offset":0}');
      return new Response("{}", { status: 404 });
    }),
  );
  api.setSession({
    token: "adm_fixture",
    tokenType: "Bearer",
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  });
});
afterEach(() => {
  api.clear();
  vi.unstubAllGlobals();
});
function mount(path = "/catalog/categories") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <DashboardApp />
    </MemoryRouter>,
  );
}
it("protects routes when no in-memory session exists", async () => {
  api.clear();
  mount();
  expect(
    await screen.findByRole("heading", { name: "Đăng nhập quản trị" }),
  ).toBeTruthy();
  expect(calls.some((c) => c.path.startsWith("/admin/categories"))).toBe(false);
});
it("lists categories with the server total and requests the next server page", async () => {
  mount();
  expect(await screen.findByText(category.name)).toBeTruthy();
  expect(screen.getByText(/21 bản ghi phù hợp/)).toBeTruthy();
  fireEvent.click(screen.getByText("Trang sau"));
  await waitFor(() =>
    expect(
      calls.some((c) => c.path === "/admin/categories?limit=20&offset=20&includeTotal=true"),
    ).toBe(true),
  );
  expect(await screen.findByText("Fixture 20")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Trang sau" }) as HTMLButtonElement).disabled).toBe(true);
});
it("creates a category through the form using actual fields", async () => {
  mount();
  await screen.findByText(category.name);
  fireEvent.click(screen.getByText("Tạo danh mục"));
  const drawer = screen.getByRole("dialog");
  fireEvent.change(within(drawer).getByLabelText("Tên"), {
    target: { value: "New fixture" },
  });
  fireEvent.click(
    within(drawer).getByText("Tạo danh mục", { selector: "button span" }),
  );
  await waitFor(() =>
    expect(
      calls.find((c) => c.method === "POST" && c.path === "/admin/categories")
        ?.body,
    ).toEqual({
      name: "New fixture",
      description: null,
      status: "ACTIVE",
    }),
  );
});
it("edits name without requiring a code and warns about availability", async () => {
  mount();
  await screen.findByText(category.name);
  fireEvent.click(screen.getAllByText("Sửa")[0]);
  const drawer = screen.getByRole("dialog");
  expect(within(drawer).queryByLabelText("Mã")).toBeNull();
  expect(
    within(drawer).getByText("Thay đổi trạng thái ảnh hưởng đến khả năng mở bán."),
  ).toBeTruthy();
  fireEvent.change(within(drawer).getByLabelText("Tên"), {
    target: { value: "Updated fixture" },
  });
  fireEvent.click(within(drawer).getByText("Lưu thay đổi"));
  await waitFor(() =>
    expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({
      name: "Updated fixture",
      description: category.description,
      status: "ACTIVE",
    }),
  );
});
it("renders truthful Overview metrics and supports sidebar collapse", async () => {
  mount("/");
  expect(await screen.findByRole("heading", { name: "Tổng quan" })).toBeTruthy();
  expect(await screen.findByText("Chưa có thanh toán đã xác minh")).toBeTruthy();
  const rate = screen.getByText("Tỷ lệ thành công").closest("section")!;
  expect(within(rate).getByText("Không khả dụng")).toBeTruthy();
  expect(within(rate).getByText("0 lượt hoàn tất trên 0 lượt đã kết thúc")).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Thu gọn thanh điều hướng"));
  expect(
    screen.getByLabelText("Mở rộng thanh điều hướng").getAttribute("aria-expanded"),
  ).toBe("false");
});
it("keeps audit identifiers in detail and copies the stored event ID", async () => {
  const id = category.id;
  const event = {
    id, admin_id: id, actor_name: "Fixture administrator", action: "category.create",
    target_type: "category", target_id: id, created_at: "2026-12-04T00:00:00Z",
    outcome: null, reason: null, metadata: {},
  };
  const fetcher = globalThis.fetch;
  vi.stubGlobal("fetch", vi.fn((path: string, init?: RequestInit) => {
    if (path === `/admin/audit-logs/${id}`) return Promise.resolve(new Response(JSON.stringify(event)));
    if (path.startsWith("/admin/audit-logs?"))
      return Promise.resolve(new Response(JSON.stringify({ data: [event], total: 1, limit: 20, offset: 0 })));
    return fetcher(path, init);
  }));
  const writeText = vi.fn(async (_value: string) => {});
  vi.stubGlobal("navigator", Object.create(navigator, { clipboard: { value: { writeText } } }));
  mount("/audit");
  const timestamp = await screen.findByRole("link", { name: "04/12/2026 07:00:00" });
  expect(screen.queryByText(id)).toBeNull();
  fireEvent.click(timestamp);
  fireEvent.click(await screen.findByRole("button", { name: "Sao chép ID sự kiện" }));
  expect(writeText).toHaveBeenCalledWith(id);
  expect(screen.getByRole("link", { name: "Danh mục" }).getAttribute("href")).toBe(`/catalog/categories/${id}`);
});
it("shows Settings loading and retries an Admin API failure", async () => {
  const fetcher = globalThis.fetch;
  let finish: ((value: Response) => void) | undefined;
  let attempts = 0;
  vi.stubGlobal("fetch", vi.fn((path: string, init?: RequestInit) => {
    if (path !== "/admin/operations/settings") return fetcher(path, init);
    attempts++;
    if (attempts === 1) return new Promise<Response>(resolve => { finish = resolve; });
    return Promise.resolve(new Response(JSON.stringify({
      mode: "off", backend: "ok", database: "ok", readiness: "unavailable", version: "1.0.0",
      environment: "test", requestBytes: 2048, responseBytes: 65536, concurrentExecutions: 8,
      connectTimeoutMs: 1000, requestTimeoutMs: 3000, sseIdleTimeoutMs: 5000, customerRequestsPerMinute: 60,
      adminLoginLimit: 10, adminIpLoginLimit: 30, modelDiscoveryFreshnessHours: 24,
      httpGatewayLimits: { pendingResponses: 16, connections: 128 },
    })));
  }));
  mount("/settings");
  await screen.findByText(/Đang tải/);
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  finish!(new Response("{}", { status: 503 }));
  fireEvent.click(await screen.findByRole("button", { name: "Thử lại" }));
  expect(await screen.findByText("2.048 byte mỗi yêu cầu")).toBeTruthy();
  expect(screen.getByText("Yêu cầu HTTP Responses đã tiếp nhận và đang chờ")).toBeTruthy();
  expect(screen.getByText("16 mỗi tiến trình ở chế độ thực thi")).toBeTruthy();
  expect(attempts).toBe(2);
});
it("shows category detail and loads related products by category", async () => {
  mount(`/catalog/categories/${category.id}`);
  expect(await screen.findByText("Chi tiết danh mục")).toBeTruthy();
  expect((await screen.findByText("Xem sản phẩm thuộc danh mục")).getAttribute("href"))
    .toBe(`/catalog/products?categoryId=${category.id}`);
  expect(
    await screen.findByText("Chưa có sản phẩm liên quan."),
  ).toBeTruthy();
  expect(calls.some(c => c.path.startsWith("/admin/products?") && c.path.includes(`categoryId=${category.id}`))).toBe(true);
});
it("returns to Login when a category request reports a revoked session", async () => {
  const original = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn((path: string, init?: RequestInit) =>
      path.startsWith("/admin/categories?")
        ? Promise.resolve(new Response("{}", { status: 401 }))
        : original(path, init),
    ),
  );
  mount();
  expect(
    await screen.findByRole("heading", { name: "Đăng nhập quản trị" }),
  ).toBeTruthy();
  expect(api.hasSession()).toBe(false);
});
it("shows authorization failure without discarding the session", async () => {
  const original = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn((path: string, init?: RequestInit) =>
      path.startsWith("/admin/categories?")
        ? Promise.resolve(new Response("{}", { status: 403 }))
        : original(path, init),
    ),
  );
  mount();
  expect(await screen.findByText(/Truy cập bị từ chối/)).toBeTruthy();
  expect(api.hasSession()).toBe(true);
  expect(screen.queryByText("Đăng nhập quản trị")).toBeNull();
});
it("retains a failed category form and does not claim success", async () => {
  const original = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn((path: string, init?: RequestInit) =>
      init?.method === "POST" && path === "/admin/categories"
        ? Promise.resolve(new Response("{}", { status: 409 }))
        : original(path, init),
    ),
  );
  mount();
  await screen.findByText(category.name);
  fireEvent.click(screen.getByText("Tạo danh mục"));
  const drawer = screen.getByRole("dialog");
  fireEvent.change(within(drawer).getByLabelText("Tên"), {
    target: { value: "Retained name" },
  });
  fireEvent.click(
    within(drawer).getByText("Tạo danh mục", { selector: "button span" }),
  );
  expect(
    await within(drawer).findByText(/xung đột với bản ghi hiện có/),
  ).toBeTruthy();
  expect(
    (within(drawer).getByLabelText("Tên") as HTMLInputElement).value,
  ).toBe("Retained name");
  expect(screen.queryByText("Đã tạo danh mục.")).toBeNull();
});
it("searches the server collection and uses the filtered total", async () => {
  mount();
  await screen.findByText(category.name);
  fireEvent.change(screen.getByLabelText("Tìm danh mục"), {
    target: { value: "no-such-fixture" },
  });
  expect(
    await screen.findByText(/Không có danh mục phù hợp với bộ lọc/),
  ).toBeTruthy();
  expect(calls.some(c => c.path.startsWith("/admin/categories?") && c.path.includes("search=no-such-fixture"))).toBe(true);
  expect(screen.getByText(/0 bản ghi phù hợp/)).toBeTruthy();
});
