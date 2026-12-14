import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App } from "antd";
import { afterEach, expect, it, vi } from "vitest";
import { ApiError, api } from "../../api/client";
import { Procurement } from "./Procurement";

const uuid = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const [accountId, offerId] = [uuid(1), uuid(2)];
const overview = {
  controls: { stopNewPurchases: false, emergencyConnectionStop: false, reason: null, updatedAt: "2026-12-14T10:00:00Z" },
  workers: [], heartbeatStaleSeconds: 30, connectors: ["fixture"], jobs: [], importWatermark: "0:0",
  accounts: [{ id: accountId, supplier: "fixture", supplierName: "Fixture", environment: "FIXTURE", account: "acct-a", label: "A",
    walletId: uuid(3), wallet: "wallet-1", currency: "USD", minorScale: 2, balance: null,
    policy: { id: uuid(4), revision: 1, blocked: null, maxPerPurchaseMinor: "20000", maxPeriodTotalMinor: "50000",
      maxExposureMinor: "30000", maxBuyerExposureMinor: "1000", maxUnsoldUnits: 20, maxConcurrency: 4, maxBatchQuantity: 20,
      buyerDemandEnabled: true, periodTimezone: "UTC", validUntil: "2027-01-01T00:00:00Z", offerIds: [offerId],
      usage: { exposure: 0, buyerExposure: 0, periodTotal: 0, unsoldUnits: 0 } } }],
  offers: [{ id: offerId, supplier: "fixture", sku: "SKU-1", title: "Seat", currency: "USD", minorScale: 2,
    versions: [{ planVersionId: uuid(5), planName: "Plan", version: 1, stock: 3, scope: "SYNTHETIC_FIXTURE", byOrigin: { manual: 1, external: 2 } }] }],
};
const quoteFor = (quantity: number, expiresAt: string) => ({ id: uuid(10 + quantity), quantity, unitMinor: "1000", feeMinor: "0",
  discountMinor: "0", totalMinor: String(1000 * quantity), currency: "USD", supplierQuoteRef: "q-" + quantity,
  observedAt: "2026-12-14T10:00:00Z", expiresAt, validitySeconds: 2592000 });

function mount(quote: (quantity: number) => Promise<unknown>, current: () => unknown = () => overview,
  batch: (body: unknown) => Promise<unknown> = async () => { throw new Error("Unexpected batch"); }) {
  const request = vi.spyOn(api, "request").mockImplementation(async (path, options) => {
    if (path.startsWith("/admin/procurement/overview")) return current();
    if (path === "/admin/procurement/quotes") return quote((options?.body as { quantity: number }).quantity);
    if (path === "/admin/procurement/batches") return batch(options?.body);
    throw new Error("Unexpected fixture request " + path);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><App><Procurement /></App></QueryClientProvider>);
  return { request, client };
}

async function choose(label: string, option: string) {
  fireEvent.mouseDown(await screen.findByLabelText(label));
  fireEvent.click(await screen.findByTitle(option));
}

afterEach(() => vi.restoreAllMocks());

it("QA-09 shows stock split by origin and its scope", async () => {
  mount(async () => null);
  expect(await screen.findByText(/thủ công 1 · mua ngoài 2/)).toBeTruthy();
  expect(screen.getByText("Thử nghiệm")).toBeTruthy();
});

it("R1-13 discards a quote that returns after the selection changed", async () => {
  let resolveFirst: (value: unknown) => void = () => {};
  const later = new Date(Date.now() + 600000).toISOString();
  mount(quantity => quantity === 1 ? new Promise(resolve => { resolveFirst = resolve; }) : Promise.resolve(quoteFor(quantity, later)));
  await choose("Tài khoản", "fixture · acct-a");
  await choose("SKU", "SKU-1");
  fireEvent.click(screen.getByRole("button", { name: "Lấy báo giá" }));
  await waitFor(() => expect(api.request).toHaveBeenCalledWith("/admin/procurement/quotes", expect.anything()));
  fireEvent.change(screen.getByLabelText("Số lượng"), { target: { value: "2" } });
  await act(async () => { resolveFirst(quoteFor(1, later)); });
  expect(screen.queryByText(/Lô cho/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Lấy báo giá" }));
  expect(await screen.findByText(/SKU-1 · 2 đơn vị/)).toBeTruthy();
  expect(screen.getByText("30 ngày 0 giờ")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Xác nhận lô" }) as HTMLButtonElement).disabled).toBe(false);
});

it("QA-06 an expired quote cannot be confirmed", async () => {
  mount(async quantity => quoteFor(quantity, new Date(Date.now() - 1000).toISOString()));
  await choose("Tài khoản", "fixture · acct-a");
  await choose("SKU", "SKU-1");
  fireEvent.click(screen.getByRole("button", { name: "Lấy báo giá" }));
  expect(await screen.findByText(/Báo giá đã hết hạn/)).toBeTruthy();
  expect((screen.getByRole("button", { name: "Xác nhận lô" }) as HTMLButtonElement).disabled).toBe(true);
});

it("R2-08 refreshes Source inventory when the global import watermark moves, even with no job on the page", async () => {
  // The imported job is outside the 50-job page: the page itself never changes, only the global watermark.
  let watermark = "0:0";
  const { client } = mount(async () => null, () => ({ ...overview, jobs: [], importWatermark: watermark }));
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const inventoryRefreshes = () => invalidate.mock.calls.filter(([filters]) =>
    (filters as { queryKey?: unknown[] } | undefined)?.queryKey?.[0] === "admin-sources"
    && typeof (filters as { predicate?: unknown }).predicate === "function").length;
  expect(await screen.findByText(/thủ công 1 · mua ngoài 2/)).toBeTruthy();
  await act(async () => { await client.refetchQueries(); });
  const before = inventoryRefreshes();
  watermark = "1:20261215000000000000";
  await act(async () => { await client.refetchQueries({ queryKey: ["admin-sources", "procurement"] }); });
  await waitFor(() => expect(inventoryRefreshes()).toBe(before + 1));
  await act(async () => { await client.refetchQueries({ queryKey: ["admin-sources", "procurement"] }); });
  expect(inventoryRefreshes()).toBe(before + 1);
});

it("QA2-01 the confirmation form is not rendered before a quote exists", async () => {
  mount(async () => null);
  expect(await screen.findByText(/thủ công 1 · mua ngoài 2/)).toBeTruthy();
  // `hidden` lost to the inline-form CSS in the browser; the form must not be in the document at all.
  expect(screen.queryByText(/Tổng tối đa/)).toBeNull();
  expect(screen.queryByText("Xác nhận lô")).toBeNull();
});

it("QA2-02 a failed re-quote removes the old quote; a stop refusal clears when controls change", async () => {
  let fail = false;
  let controls = overview.controls;
  const later = new Date(Date.now() + 600000).toISOString();
  const { client } = mount(async quantity => { if (fail) throw new Error("Nhà cung cấp không trả báo giá"); return quoteFor(quantity, later); },
    () => ({ ...overview, controls }), async () => { throw new Error("Đang dừng mua mới. Cho phép mua mới trước khi tạo lô."); });
  await choose("Tài khoản", "fixture · acct-a");
  await choose("SKU", "SKU-1");
  fireEvent.click(screen.getByRole("button", { name: "Lấy báo giá" }));
  expect(await screen.findByText(/SKU-1 · 1 đơn vị/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Xác nhận lô" }));
  expect(await screen.findByText(/Đang dừng mua mới/)).toBeTruthy();
  controls = { ...overview.controls, updatedAt: "2026-12-14T11:00:00Z" };
  await act(async () => { await client.refetchQueries({ queryKey: ["admin-sources", "procurement"] }); });
  await waitFor(() => expect(screen.queryByText(/Đang dừng mua mới/)).toBeNull());
  fail = true;
  fireEvent.click(screen.getByRole("button", { name: "Lấy báo giá" }));
  expect(await screen.findByText("Nhà cung cấp không trả báo giá")).toBeTruthy();
  expect(screen.queryByText(/SKU-1 · 1 đơn vị/)).toBeNull();
  expect(screen.queryByText("Xác nhận lô")).toBeNull();
});

it("QA2-03 stale heartbeat, controls and jobs are not shown under a refresh error", async () => {
  let down = false;
  const { client } = mount(async () => null, () => { if (down) throw new Error("Không kết nối được Backend"); return overview; });
  expect(await screen.findByText("Cho phép")).toBeTruthy();
  down = true;
  await act(async () => { await client.refetchQueries({ queryKey: ["admin-sources", "procurement"] }); });
  expect(await screen.findByText(/được ẩn cho đến khi tải lại thành công/)).toBeTruthy();
  expect(screen.queryByText("Cho phép")).toBeNull();
  expect(screen.queryByText(/thủ công 1 · mua ngoài 2/)).toBeNull();
});

it("R3-01 a confirmation whose response is lost during an overview outage can be retried with the same quote", async () => {
  let down = false;
  const later = new Date(Date.now() + 600000).toISOString();
  const bodies: { quoteId: string }[] = [];
  let lose: (error: unknown) => void = () => {};
  const { client } = mount(async quantity => quoteFor(quantity, later),
    () => { if (down) throw new Error("Không kết nối được Backend"); return overview; },
    body => { bodies.push(body as { quoteId: string });
      return bodies.length === 1 ? new Promise((_, reject) => { lose = reject; })
        : Promise.resolve({ reference: "BATCH-1", replayed: true, jobState: "BUDGET_HELD" }); });
  await choose("Tài khoản", "fixture · acct-a");
  await choose("SKU", "SKU-1");
  fireEvent.click(screen.getByRole("button", { name: "Lấy báo giá" }));
  expect(await screen.findByText(/SKU-1 · 1 đơn vị/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Xác nhận lô" }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  down = true;
  await act(async () => { await client.refetchQueries({ queryKey: ["admin-sources", "procurement"] }); });
  expect(await screen.findByText(/được ẩn cho đến khi tải lại thành công/)).toBeTruthy();
  expect(screen.queryByText("Cho phép")).toBeNull();
  await act(async () => { lose(new ApiError(0, "Không kết nối được API quản trị. Hãy kiểm tra máy chủ rồi thử lại.")); });
  // Still locked while the overview is unavailable, but the quote and the outcome are kept.
  expect(await screen.findByText(/Không kết nối được API quản trị/)).toBeTruthy();
  expect((screen.getByRole("button", { name: "Xác nhận lô" }) as HTMLButtonElement).disabled).toBe(true);
  down = false;
  await act(async () => { await client.refetchQueries({ queryKey: ["admin-sources", "procurement"] }); });
  expect(await screen.findByText("Cho phép")).toBeTruthy();
  expect(screen.getByText(/Không kết nối được API quản trị/)).toBeTruthy();
  expect(screen.getByText(new RegExp("cùng báo giá " + uuid(11)))).toBeTruthy();
  const confirm = screen.getByRole("button", { name: "Xác nhận lô" }) as HTMLButtonElement;
  expect(confirm.disabled).toBe(false);
  fireEvent.click(confirm);
  expect(await screen.findByText(/Lô BATCH-1 đã tồn tại/, {}, { timeout: 3000 })).toBeTruthy();
  expect(bodies.map(b => b.quoteId)).toEqual([uuid(11), uuid(11)]);
});

it("R3-02 a superseded quote request never restores the form, even for the same selection", async () => {
  let controls = overview.controls;
  const later = new Date(Date.now() + 600000).toISOString();
  let resolveA: (value: unknown) => void = () => {};
  let calls = 0;
  const { client } = mount(() => { calls += 1;
    return calls === 1 ? new Promise(resolve => { resolveA = resolve; }) : Promise.reject(new Error("Báo giá B thất bại")); },
  () => ({ ...overview, controls }));
  await choose("Tài khoản", "fixture · acct-a");
  await choose("SKU", "SKU-1");
  fireEvent.click(screen.getByRole("button", { name: "Lấy báo giá" }));
  await waitFor(() => expect(calls).toBe(1));
  controls = { ...overview.controls, updatedAt: "2026-12-14T11:00:00Z" };
  await act(async () => { await client.refetchQueries({ queryKey: ["admin-sources", "procurement"] }); });
  // The pending quote request keeps its pending state across the controls update.
  expect(screen.getByRole("button", { name: /Lấy báo giá/ }).className).toMatch(/ant-btn-loading/);
  // Quote B for the same selection (submitted from the form, e.g. Enter) fails, then A succeeds late.
  fireEvent.submit(screen.getByLabelText("Số lượng").closest("form")!);
  expect(await screen.findByText("Báo giá B thất bại")).toBeTruthy();
  await act(async () => { resolveA(quoteFor(1, later)); });
  expect(screen.queryByText(/SKU-1 · 1 đơn vị/)).toBeNull();
  expect(screen.queryByText("Xác nhận lô")).toBeNull();
});
