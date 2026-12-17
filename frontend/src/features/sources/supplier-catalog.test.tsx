import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App } from "antd";
import { MemoryRouter } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { ApiError, api } from "../../api/client";
import { SupplierCatalog, formatMoney, toMinor, type CatalogView } from "./SupplierCatalog";

const uuid = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const policy = { provider: "openai", realm: "prod", adapter: "direct", adapterVersion: 1, baseUrl: "https://api.example.test/v1" };
const item = (n: number, category: string, code: string, unitMinor: string) => ({ id: uuid(n), category, code, title: code + " title",
  unitMinor, currency: "VND", minorScale: 0, minQuantity: 1, maxQuantity: 10, available: true, origin: "MANUAL_ENTRY" as const,
  revision: 1, lastSeenAt: "2026-12-15T03:00:00Z" });
const view = (): CatalogView => ({
  connectors: [],
  suppliers: [
    { id: uuid(1), code: "khotk", name: "Kho tài khoản", websiteUrl: "https://khotaikhoan.net/", purchaseMode: "MANUAL", connector: "manual",
      environment: "LIVE", accounts: 0, lastSyncAt: null,
      items: [item(11, "ChatGPT", "PLUS-1M", "450000"), item(12, "Claude", "PRO-1M", "600000")] },
    { id: uuid(2), code: "skyw", name: "Sky World", websiteUrl: null, purchaseMode: "API", connector: "skyw", environment: "LIVE",
      accounts: 1, lastSyncAt: null, items: [item(21, "ChatGPT", "GPT-BIZ", "300000")] },
  ],
  offers: [{ id: uuid(30), supplierId: uuid(1), sku: "PLUS-1M", title: "ChatGPT Plus", currency: "VND", minorScale: 0, productId: uuid(40),
    planVersionIds: [uuid(41)], catalogItemId: uuid(11), approvedUnitMinor: "400000", priority: 5, ...policy,
    drift: "CATALOG_PRICE_CHANGED", currentUnitMinor: "450000" }],
  adapterPolicies: [policy],
  products: [{ id: uuid(40), name: "ChatGPT", versions: [{ id: uuid(41), planName: "Plus 1 tháng", version: 1, status: "PUBLISHED" },
    { id: uuid(42), planName: "Plus 3 tháng", version: 2, status: "PUBLISHED" }] }],
  spend: { day: "2026-12-15", currency: "VND", minorScale: 0, timezone: "Asia/Ho_Chi_Minh", capMinor: "500000",
    automaticMinor: "0", manualMinor: "300000", totalMinor: "300000" },
  manualPurchases: [],
});

let autoApprovals: { supplierId: string; enabled: boolean; since: string }[] = [];
function mount(handler: (path: string, body: unknown) => unknown, catalog = view()) {
  const request = vi.spyOn(api, "request").mockImplementation(async (path, options) => {
    if (path.startsWith("/admin/procurement/catalog")) return catalog;
    if (path === "/admin/procurement/auto-approvals") return { suppliers: autoApprovals };
    return handler(path, options?.body);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<MemoryRouter><QueryClientProvider client={client}><App><SupplierCatalog /></App></QueryClientProvider></MemoryRouter>);
  return request;
}
async function choose(label: string, option: string) {
  const dialog = screen.queryByRole("dialog");
  const scope = dialog ? within(dialog) : screen;
  fireEvent.mouseDown((await scope.findAllByLabelText(label))[0]);
  const matches = await screen.findAllByTitle(option);
  fireEvent.click(matches[matches.length - 1]);
}
const calls = (request: ReturnType<typeof mount>, path: string) =>
  request.mock.calls.filter(([p]) => p === path).map(([, options]) => options?.body);
const native = { currency: "COIN", minorScale: 6, unitMinor: "1250000", priceRevision: 7 };

function coinView() {
  const data = view();
  data.suppliers[1].items[0] = { ...data.suppliers[1].items[0], unitMinor: null, native };
  data.offers[0] = { ...data.offers[0], supplierId: uuid(2), sku: "GPT-BIZ", title: "Gói Sky",
    catalogItemId: uuid(21), currentUnitMinor: null,
    approvedNative: { ...native, unitMinor: "1000000", priceRevision: 6 } };
  return data;
}

afterEach(() => { vi.restoreAllMocks(); autoApprovals = []; });

it("formats VND and parses typed amounts exactly", () => {
  expect(formatMoney("450000", 0, "VND")).toBe("450.000 VND");
  expect(formatMoney("1205", 2, "USD")).toBe("12,05 USD");
  expect(toMinor("450000", 0)).toBe("450000");
  expect(toMinor("12,5", 2)).toBe("1250");
  expect(toMinor("12.345", 2)).toBeNull();
  expect(toMinor("1,5", 0)).toBeNull();
  expect(toMinor("-1", 0)).toBeNull();
});

it.each([
  ["policies", "Chưa có chính sách kết nối nguồn đang bật"],
  ["plans", "Chưa có phiên bản gói bán khả dụng"],
] as const)("explains missing %s and blocks offer creation", async (missing, explanation) => {
  const data = view();
  if (missing === "policies") data.adapterPolicies = [];
  else data.products[0].versions = [];
  const request = mount(() => ({}), data);
  fireEvent.click(await screen.findByRole("tab", { name: "Gói nguồn" }));
  fireEvent.click(await screen.findByRole("button", { name: "Tạo gói nguồn" }));
  const drawer = within(await screen.findByRole("dialog"));
  expect(drawer.getByText(explanation)).toBeTruthy();
  expect(drawer.getByRole<HTMLButtonElement>("button", { name: "Tạo gói nguồn" }).disabled).toBe(true);
  expect(calls(request, "/admin/procurement/offers")).toHaveLength(0);
});

it("explains when only the selected shop product lacks compatible plans", async () => {
  const data = view();
  data.products.push({ id: uuid(44), name: "Claude", versions: [] });
  mount(() => ({}), data);
  fireEvent.click(await screen.findByRole("tab", { name: "Gói nguồn" }));
  fireEvent.click(await screen.findByRole("button", { name: "Tạo gói nguồn" }));
  const drawer = within(await screen.findByRole("dialog"));
  await choose("Sản phẩm của shop", "Claude");
  const create = drawer.getByRole<HTMLButtonElement>("button", { name: "Tạo gói nguồn" });
  expect(await drawer.findByText("Sản phẩm đã chọn chưa có phiên bản gói bán khả dụng")).toBeTruthy();
  expect(create.disabled).toBe(true);
  await choose("Sản phẩm của shop", "ChatGPT");
  await waitFor(() => expect(create.disabled).toBe(false));
});

it("creates an offer through Supplier → category → item and clears stale choices", async () => {
  const request = mount(() => ({ id: uuid(99) }));
  fireEvent.click(await screen.findByRole("tab", { name: "Gói nguồn" }));
  fireEvent.click(await screen.findByRole("button", { name: "Tạo gói nguồn" }));
  const drawer = await screen.findByRole("dialog");
  await choose("Nhà cung cấp", "Kho tài khoản · Mua thủ công");
  await choose("Phân loại", "Claude");
  await choose("Mặt hàng", "PRO-1M – PRO-1M title – 600.000 VND");
  // Changing the category clears the item picked under the old one.
  await choose("Phân loại", "ChatGPT");
  expect(within(drawer).queryByText("PRO-1M – PRO-1M title – 600.000 VND")).toBeNull();
  await choose("Mặt hàng", "PLUS-1M – PLUS-1M title – 450.000 VND");
  await choose("Sản phẩm của shop", "ChatGPT");
  await choose("Gói bán dùng nguồn này", "Plus 3 tháng v2");
  await choose("Chính sách kết nối nguồn", "openai · prod · direct v1 · https://api.example.test/v1");
  fireEvent.click(within(drawer).getByRole("button", { name: "Tạo gói nguồn" }));
  await waitFor(() => expect(calls(request, "/admin/procurement/offers")).toHaveLength(1));
  expect(calls(request, "/admin/procurement/offers")[0]).toEqual({ catalogItemId: uuid(11), productId: uuid(40),
    planVersionIds: [uuid(42)], priority: 100, expectedUnitMinor: "450000", ...policy });
});

it("re-approves a changed price with the price the Admin saw", async () => {
  const request = mount(() => ({}));
  fireEvent.click(await screen.findByRole("tab", { name: "Gói nguồn" }));
  expect(await screen.findByText("Giá danh mục đã đổi")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Duyệt lại giá" }));
  fireEvent.click(await screen.findByRole("button", { name: "Duyệt giá mới" }));
  await waitFor(() => expect(calls(request, `/admin/procurement/offers/${uuid(30)}`)).toEqual([
    { approveCurrentPrice: true, expectedUnitMinor: "450000" }]));
});

it("creates a coin offer with a separate VND ceiling and the shown native price revision", async () => {
  const request = mount(() => ({ id: uuid(99) }), coinView());
  fireEvent.click(await screen.findByRole("tab", { name: "Gói nguồn" }));
  fireEvent.click(await screen.findByRole("button", { name: "Tạo gói nguồn" }));
  const drawer = within(await screen.findByRole("dialog"));
  await choose("Nhà cung cấp", "Sky World · Qua API");
  await choose("Phân loại", "ChatGPT");
  await choose("Mặt hàng", "GPT-BIZ – GPT-BIZ title – 1,250000 COIN");
  await choose("Sản phẩm của shop", "ChatGPT");
  await choose("Gói bán dùng nguồn này", "Plus 3 tháng v2");
  await choose("Chính sách kết nối nguồn", "openai · prod · direct v1 · https://api.example.test/v1");
  fireEvent.change(drawer.getByLabelText("Đơn giá duyệt (VND)"), { target: { value: "30000" } });
  fireEvent.click(drawer.getByRole("button", { name: "Tạo gói nguồn" }));
  await waitFor(() => expect(calls(request, "/admin/procurement/offers")).toEqual([
    { catalogItemId: uuid(21), productId: uuid(40), planVersionIds: [uuid(42)], priority: 100,
      approvedVndUnitMinor: "30000", expectedNativePriceRevision: 7, ...policy },
  ]));
});

it("re-approves a coin price with an explicit VND ceiling", async () => {
  const request = mount(() => ({}), coinView());
  fireEvent.click(await screen.findByRole("tab", { name: "Gói nguồn" }));
  fireEvent.click(await screen.findByRole("button", { name: "Duyệt lại giá" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText("Giá coin hiện tại: 1,250000 COIN")).toBeTruthy();
  fireEvent.change(dialog.getByLabelText("Đơn giá duyệt (VND)"), { target: { value: "32000" } });
  fireEvent.click(dialog.getByRole("button", { name: "Duyệt giá mới" }));
  await waitFor(() => expect(calls(request, `/admin/procurement/offers/${uuid(30)}`)).toEqual([
    { approveCurrentPrice: true, approvedVndUnitMinor: "32000", expectedNativePriceRevision: 7 },
  ]));
});

it("records a manual purchase past the daily cap without asking for a reason", async () => {
  const request = mount(path => {
    if (path !== "/admin/procurement/manual-purchases") throw new Error("Unexpected " + path);
    return { reference: "man-abc", replayed: false };
  });
  fireEvent.click(await screen.findByRole("tab", { name: "Mua thủ công" }));
  // The cap line shows automatic spend only; 300.000 VND of manual spend does not use it.
  expect(await screen.findByText("0 VND / 500.000 VND", { selector: "strong" })).toBeTruthy();
  expect(screen.getByText(/Chỉ áp dụng cho mua tự động|Hạn mức chi tự động/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Ghi nhận mua thủ công" }));
  const drawer = await screen.findByRole("dialog");
  await choose("Nhà cung cấp", "Kho tài khoản");
  await choose("Gói nguồn đã mua", "PLUS-1M – ChatGPT Plus");
  fireEvent.change(within(drawer).getByLabelText(/Số tiền đã trả/), { target: { value: "450000" } });
  fireEvent.change(within(drawer).getByLabelText("Mã giao dịch ngân hàng"), { target: { value: "FT123" } });
  fireEvent.click(within(drawer).getByRole("button", { name: "Ghi nhận" }));
  await waitFor(() => expect(calls(request, "/admin/procurement/manual-purchases")).toHaveLength(1));
  const sent = calls(request, "/admin/procurement/manual-purchases")[0] as Record<string, unknown>;
  expect(sent).toEqual({ offerId: uuid(30), quantity: 1, paidMinor: "450000", currency: "VND", paymentRef: "FT123",
    purchasedAt: expect.any(String) });
  expect(screen.queryByLabelText("Lý do vượt hạn mức")).toBeNull();
});

it("records a coin purchase through the combined purchase and wallet-debit API", async () => {
  const request = mount(path => {
    if (path.startsWith("/admin/procurement/overview")) return { accounts: [
      { supplier: "skyw", walletId: uuid(70), wallet: "Ví Sky" },
      { supplier: "khotk", walletId: uuid(71), wallet: "Ví khác" },
    ] };
    if (path === "/admin/procurement/manual-purchases") return { reference: "man-sky", replayed: false };
    throw new Error("Unexpected " + path);
  }, coinView());
  fireEvent.click(await screen.findByRole("tab", { name: "Mua thủ công" }));
  fireEvent.click(await screen.findByRole("button", { name: "Ghi nhận mua thủ công" }));
  const drawer = within(await screen.findByRole("dialog"));
  await choose("Nhà cung cấp", "Sky World");
  await choose("Gói nguồn đã mua", "GPT-BIZ – Gói Sky");
  await choose("Hình thức thanh toán", "Trừ ví COIN");
  await choose("Ví đã bị trừ coin", "Ví Sky");
  expect(screen.queryByTitle("Ví khác")).toBeNull();
  fireEvent.change(drawer.getByLabelText("Số coin đã trả"), { target: { value: "1,25" } });
  fireEvent.change(drawer.getByLabelText("Mã đơn hoặc giao dịch coin"), { target: { value: "sky-order-qa" } });
  fireEvent.click(drawer.getByRole("button", { name: "Ghi nhận" }));
  await waitFor(() => expect(calls(request, "/admin/procurement/manual-purchases")).toEqual([
    { offerId: uuid(30), quantity: 1, currency: "VND", paymentRef: "sky-order-qa", purchasedAt: expect.any(String),
      coin: { walletId: uuid(70), nativeMinor: "1250000" } },
  ]));
});

it("shows sync only for API suppliers and reports a failed sync", async () => {
  mount(path => {
    if (path === `/admin/procurement/suppliers/${uuid(2)}/sync`)
      throw new ApiError(503, "Không đọc được danh mục nhà cung cấp. Danh mục hiện tại được giữ nguyên.", "procurement_supplier_catalog_unavailable");
    throw new Error("Unexpected " + path);
  });
  const rows = await screen.findAllByRole("row");
  const manual = rows.find(row => within(row).queryByText("Kho tài khoản"))!;
  expect(within(manual).queryByRole("button", { name: "Đồng bộ danh mục" })).toBeNull();
  expect(within(manual).getByRole("button", { name: "Thêm mặt hàng" })).toBeTruthy();
  const api = rows.find(row => within(row).queryByText("Sky World"))!;
  fireEvent.click(within(api).getByRole("button", { name: "Đồng bộ danh mục" }));
  expect(await screen.findByText("Không đọc được danh mục nhà cung cấp. Danh mục hiện tại được giữ nguyên.")).toBeTruthy();
});

it("polls a queued sync from the catalog tab and reports the worker's refusal", async () => {
  const requestId = uuid(90);
  const pollPath = "/admin/procurement/connectors/tests/" + requestId;
  const request = mount(path => {
    if (path === pollPath) return { testId: requestId, kind: "CATALOG_SYNC", state: "FAILED",
      result: { errors: [{ code: "CATALOG_SNAPSHOT_STALE", message: "Danh mục đã được cập nhật trong khi đồng bộ." }] } };
    if (path === `/admin/procurement/suppliers/${uuid(2)}/sync`)
      return { pending: true, kind: "CATALOG_SYNC", state: "QUEUED", requestId, pollPath };
    throw new Error(path);
  });
  fireEvent.click(await screen.findByRole("tab", { name: "Danh mục" }));
  await choose("Chọn nhà cung cấp", "Sky World");
  fireEvent.click(screen.getByRole("button", { name: "Đồng bộ danh mục" }));
  expect(await screen.findByRole("button", { name: /Đang đồng bộ…/ })).toBeTruthy();
  expect(await screen.findByText("Danh mục đã được cập nhật trong khi đồng bộ.", {}, { timeout: 4500 })).toBeTruthy();
  expect(request).toHaveBeenCalledWith(pollPath, expect.objectContaining({ signal: expect.any(AbortSignal) }));
});

it("imports a purchased credential in one request bound to the purchase slot", async () => {
  const purchase = { id: uuid(50), reference: "man-abc123def456", supplierId: uuid(1), offerId: uuid(30), quantity: 2, paidMinor: "900000",
    currency: "VND", minorScale: 0, unitCostMinor: "450000", paymentRef: "FT9", purchasedAt: "2026-12-15T03:00:00Z", note: null,
    recordedAt: "2026-12-15T03:01:00Z", supplierReferencePrefix: "khotk:man-abc123def456:",
    sources: [{ ordinal: 1, sourceId: uuid(60), status: "ACTIVE", name: "First" }] };
  const request = vi.spyOn(api, "request").mockImplementation(async (path, options) => {
    if (path.startsWith("/admin/procurement/catalog")) return { ...view(), manualPurchases: [purchase],
      spendByScope: { LIVE: view().spend, TEST: { ...view().spend, manualMinor: "0", totalMinor: "0" } } };
    if (path === "/admin/sources/validate-and-save") return { status: "SAVED", id: uuid(61) };
    throw new Error("Unexpected " + path + JSON.stringify(options?.body));
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<MemoryRouter><QueryClientProvider client={client}><App><SupplierCatalog /></App></QueryClientProvider></MemoryRouter>);
  fireEvent.click(await screen.findByRole("tab", { name: "Mua thủ công" }));
  expect(await screen.findByLabelText("Chi trong ngày Bán thật")).toBeTruthy();
  expect(screen.getByLabelText("Chi trong ngày Thử nghiệm")).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "Kiểm tra và nhập nguồn #2" }));
  const drawer = await screen.findByRole("dialog");
  fireEvent.change(within(drawer).getByLabelText("Khóa API nhận từ nhà cung cấp"), { target: { value: "sk-test-secret" } });
  fireEvent.click(within(drawer).getByRole("button", { name: "Kiểm tra và lưu nguồn" }));
  await waitFor(() => expect(calls(request as never, "/admin/sources/validate-and-save")).toHaveLength(1));
  // Endpoint, product, origin and supplier reference are derived by the server, never sent by the browser.
  expect(calls(request as never, "/admin/sources/validate-and-save")[0]).toEqual({ manualPurchaseId: uuid(50), itemOrdinal: 2,
    name: "ChatGPT Plus · man-abc123def456 #2", apiKey: "sk-test-secret" });
  expect(calls(request as never, `/admin/procurement/manual-purchases/${uuid(50)}/sources`)).toHaveLength(0);
});

it("keeps the supplier heading a direct child eligible for the shared surface inset", () => {
  mount(() => ({}));
  const heading = screen.getByRole("heading", { name: "Nhà cung cấp và danh mục" });
  expect(heading.matches(".surface.commerce-section:not(.source-panel) > h2:first-child")).toBe(true);
});

it("turns on automatic key approval only after both confirmations, and only for API suppliers", async () => {
  const path = `/admin/procurement/suppliers/${uuid(2)}/auto-approval`;
  const request = mount(() => ({}));
  expect(await screen.findAllByRole("button", { name: "Bật tự duyệt" })).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Bật tự duyệt" }));
  const dialog = within(await screen.findByRole("dialog"));
  const ok = dialog.getByRole("button", { name: "Bật tự duyệt" });
  expect(ok.closest("button")?.disabled).toBe(true);
  fireEvent.click(dialog.getByLabelText("Nhà cung cấp này cho phép bán lại key"));
  expect(ok.closest("button")?.disabled).toBe(true);
  fireEvent.click(dialog.getByLabelText("Mỗi key có hạn mức riêng, không dùng chung với key khác"));
  fireEvent.click(ok);
  await waitFor(() => expect(calls(request, path)).toEqual([{ enabled: true, resaleAllowed: true, independentKeys: true }]));
});

it("turns automatic key approval off in one click", async () => {
  autoApprovals = [{ supplierId: uuid(2), enabled: true, since: "2026-12-18T03:00:00Z" }];
  const path = `/admin/procurement/suppliers/${uuid(2)}/auto-approval`;
  const request = mount(() => ({}));
  fireEvent.click(await screen.findByRole("button", { name: "Tắt tự duyệt" }));
  await waitFor(() => expect(calls(request, path)).toEqual([{ enabled: false }]));
});
