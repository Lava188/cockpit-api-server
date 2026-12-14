import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App } from "antd";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router";
import { api, ApiError } from "../../api/client";
import { KeyDetail, KeysPanel } from "./Keys";

const customer = { id: "fixture-customer", name: "Fixture customer", active: true, created_at: "", updated_at: "" };
const draftKey = "fixture-one-time-value";

function showKeys() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={queryClient}><App><MemoryRouter>
    <KeysPanel customer={customer} />
  </MemoryRouter></App></QueryClientProvider>);
  return queryClient;
}

afterEach(() => vi.restoreAllMocks());

it("shows issuance once and keeps plaintext out of both TanStack Query caches", async () => {
  const request = vi.spyOn(api, "request").mockImplementation(async (_, options) => options?.method === "POST"
    ? { id: "created", apiKey: draftKey } : { data: [], limit: 20, offset: 0 });
  const client = showKeys();
  await screen.findByText("Không có khóa API phù hợp.");
  fireEvent.click(screen.getByRole("button", { name: "Cấp thêm khóa đa gói" }));
  fireEvent.change(await screen.findByLabelText("Nhãn"), { target: { value: "For acceptance" } });
  fireEvent.click(screen.getByRole("button", { name: "Cấp khóa" }));
  expect(await screen.findByText(draftKey)).toBeTruthy();
  expect(request).toHaveBeenCalledWith("/admin/customers/fixture-customer/api-keys", {
    method: "POST", body: { label: "For acceptance", expiresAt: undefined },
  });
  expect(JSON.stringify(client.getQueryCache().getAll().map(query => query.state))).not.toContain(draftKey);
  expect(client.getMutationCache().getAll()).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Hoàn tất" }));
  await waitFor(() => expect(screen.queryByText(draftKey)).toBeNull());
});

it("refreshes the key list after an ambiguous issuance without retrying the POST", async () => {
  const request = vi.spyOn(api, "request").mockImplementation(async (_, options) => {
    if (options?.method === "POST") throw new ApiError(0, "Connection interrupted");
    return { data: [], limit: 20, offset: 0 };
  });
  showKeys();
  await screen.findByText("Không có khóa API phù hợp.");
  fireEvent.click(screen.getByRole("button", { name: "Cấp thêm khóa đa gói" }));
  fireEvent.click(await screen.findByRole("button", { name: "Cấp khóa" }));
  expect(await screen.findByText("Chưa xác nhận được việc cấp khóa. Hãy làm mới và kiểm tra khóa hiện có trước khi cấp khóa khác.")).toBeTruthy();
  await waitFor(() => expect(request.mock.calls.filter(([, options]) => !options?.method)).toHaveLength(2));
  expect(request.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(1);
});

it("refreshes key lifecycle and access after a successful revoke", async () => {
  let revoked = false;
  vi.spyOn(api, "request").mockImplementation(async (path, options) => {
    if (options?.method === "POST" && path.endsWith("/revoke")) {
      revoked = true;
      return { ok: true };
    }
    if (path.includes("/effective-access?")) return revoked
      ? { status: "BLOCKED", reason: "KEY_REVOKED" }
      : { status: "CONDITIONAL", reason: "REQUEST_CHECK_REQUIRED" };
    return { data: [{ id: "key", client_id: customer.id, customer_name: customer.name, customer_active: true,
      label: "Fixture key", policy_type: "UNIVERSAL", auto_switch: true, lifecycle_condition: revoked ? "REVOKED" : "ACTIVE" }] };
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><App><MemoryRouter initialEntries={[`/keys/${customer.id}/key`]}>
    <Routes><Route path="/keys/:customerId/:keyId" element={<KeyDetail />} /></Routes>
  </MemoryRouter></App></QueryClientProvider>);
  await screen.findByText("Có điều kiện · Gateway xét điều kiện tiếp nhận cho từng yêu cầu");
  fireEvent.click(screen.getByRole("button", { name: "Thu hồi khóa API" }));
  fireEvent.click(await screen.findByRole("button", { name: "Thu hồi khóa" }));
  expect(await screen.findByText("Bị chặn · Khóa API đã bị thu hồi")).toBeTruthy();
  expect(screen.getByText("Đã thu hồi", { selector: ".business-state" })).toBeTruthy();
  expect(screen.queryByText("Đang hoạt động", { selector: ".business-state" })).toBeNull();
}, 20_000);
