import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { App } from "antd";
import { afterEach, expect, it, vi } from "vitest";
import { ApiError, api } from "../../api/client";
import { Procurement } from "./Procurement";
import { batchSession } from "./batchSession";
import { safeReasonCode, workerReason } from "./reasons";
import { when } from "../commerce/shared";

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
  batch: (body: unknown) => Promise<unknown> = async () => { throw new Error("Unexpected batch"); },
  poll?: (path: string) => unknown) {
  const request = vi.spyOn(api, "request").mockImplementation(async (path, options) => {
    if (path.startsWith("/admin/procurement/overview")) return current();
    if (path === "/admin/procurement/quotes") return quote((options?.body as { quantity: number }).quantity);
    if (path === "/admin/procurement/batches") return batch(options?.body);
    if (path.startsWith("/admin/procurement/connectors/tests/") && poll) return poll(path);
    throw new Error("Unexpected fixture request " + path);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<MemoryRouter><QueryClientProvider client={client}><App><Procurement /></App></QueryClientProvider></MemoryRouter>);
  return { request, client };
}

async function choose(label: string, option: string) {
  fireEvent.mouseDown(await screen.findByLabelText(label));
  fireEvent.click(await screen.findByTitle(option));
}

// R7: the batch confirmation session lives in module memory; each test starts without one.
afterEach(() => { vi.restoreAllMocks(); batchSession.clear(); });

it("QA-09 shows stock split by origin and its scope", async () => {
  mount(async () => null);
  expect(await screen.findByText(/thủ công 1 · mua ngoài 2/)).toBeTruthy();
  expect(screen.getByText("Thử nghiệm")).toBeTruthy();
});

it("waits for the worker quote and confirms the batch with its recorded quote ID", async () => {
  const requestId = uuid(80);
  const pollPath = "/admin/procurement/connectors/tests/" + requestId;
  const quote = quoteFor(1, new Date(Date.now() + 600000).toISOString());
  const batch = vi.fn(async () => ({ reference: "batch-queued" }));
  const poll = vi.fn(() => ({ testId: requestId, kind: "QUOTE", state: "PASSED", result: { quote } }));
  mount(async () => ({ pending: true, kind: "QUOTE", state: "QUEUED", requestId, pollPath }),
    () => overview, batch, poll);
  await choose("Tài khoản", "fixture · acct-a");
  await choose("SKU", "SKU-1");
  fireEvent.click(screen.getByRole("button", { name: "Lấy báo giá" }));
  expect(await screen.findByRole("button", { name: /Đang hỏi giá…/ })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Xác nhận lô" })).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "Xác nhận lô" }, { timeout: 4500 }));
  await waitFor(() => expect(batch).toHaveBeenCalledWith(expect.objectContaining({ quoteId: quote.id })));
  expect(poll).toHaveBeenCalledExactlyOnceWith(pollPath);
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

it("R4-01 the replay result keeps the confirmation and reference, never a snapshot of the job state", async () => {
  let down = false;
  const later = new Date(Date.now() + 600000).toISOString();
  const { client } = mount(async quantity => quoteFor(quantity, later),
    () => { if (down) throw new Error("Không kết nối được Backend"); return overview; },
    async () => ({ reference: "BATCH-PROBE", replayed: true, jobState: "BUDGET_HELD" }));
  await choose("Tài khoản", "fixture · acct-a");
  await choose("SKU", "SKU-1");
  fireEvent.click(screen.getByRole("button", { name: "Lấy báo giá" }));
  expect(await screen.findByText(/SKU-1 · 1 đơn vị/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Xác nhận lô" }));
  expect((await screen.findAllByText(/Lô BATCH-PROBE đã tồn tại/)).length).toBeGreaterThan(0);
  down = true;
  await act(async () => { await client.refetchQueries({ queryKey: ["admin-sources", "procurement"] }); });
  expect(await screen.findByText(/được ẩn cho đến khi tải lại thành công/)).toBeTruthy();
  // The persistent result is still shown with its reference, but carries no job state.
  expect(screen.getAllByText(/Lô BATCH-PROBE đã tồn tại/).length).toBeGreaterThan(0);
  expect(screen.queryByText(/Đang giữ tiền/)).toBeNull();
});

it("B03 shows the re-verification status per Source, read-only, and hides it under a refresh error", async () => {
  let down = false;
  const rechecks = {
    settings: { revision: 2, enabled: true, leadSeconds: 600, leadPercent: 10, minIntervalSeconds: 3600, retrySeconds: 900 },
    sources: [
      { sourceId: uuid(20), name: "Nguồn A", sourceType: "MANUAL", status: "ACTIVE", supplier: "fixture", environment: "FIXTURE",
        reference: "manual-1", origin: "OWNER_REGISTRY", renewable: true, healthy: true, evidenceUntil: "2026-12-14T11:00:00Z",
        nextCheckAt: null, checking: false,
        last: { startedAt: "2026-12-14T10:00:00Z", outcome: "RENEWED", reason: null, recordedAt: "2026-12-14T10:00:01Z" },
        lastResult: { outcome: "RENEWED", reason: null, recordedAt: "2026-12-14T10:00:01Z", renewedUntil: "2026-12-14T11:00:00Z" } },
      { sourceId: uuid(21), name: "Nguồn B", sourceType: "EXTERNAL_PURCHASED", status: "ACTIVE", supplier: "fixture", environment: "FIXTURE",
        reference: "o1-1", origin: "PROCUREMENT_IMPORT", renewable: true, healthy: false, evidenceUntil: null,
        nextCheckAt: "2026-12-14T10:15:00Z", checking: false,
        last: { startedAt: "2026-12-14T10:00:00Z", outcome: "FAILED", reason: "REVOKED", recordedAt: "2026-12-14T10:00:01Z" },
        lastResult: { outcome: "FAILED", reason: "REVOKED", recordedAt: "2026-12-14T10:00:01Z", renewedUntil: null } },
    ],
  };
  const { client } = mount(async () => null, () => { if (down) throw new Error("Không kết nối được Backend"); return { ...overview, rechecks }; });
  expect(await screen.findByText("Kiểm lại bằng chứng nguồn")).toBeTruthy();
  expect(screen.getByText("Theo gia hạn")).toBeTruthy();
  expect(screen.getByText("Chặn bán mới (kiểm lại không đạt)")).toBeTruthy();
  expect(screen.getByText("Nguồn bị nhà cung cấp báo lỗi")).toBeTruthy();
  expect(screen.getByText("Hết hiệu lực")).toBeTruthy();
  // No spending or enrollment action in this section.
  const section = screen.getByText("Kiểm lại bằng chứng nguồn").parentElement as HTMLElement;
  expect(Array.from(section.querySelectorAll("button")).filter(b => /Kiểm|Gia hạn|Đăng ký/.test(b.textContent ?? ""))).toHaveLength(0);
  down = true;
  await act(async () => { await client.refetchQueries({ queryKey: ["admin-sources", "procurement"] }); });
  expect(await screen.findByText(/được ẩn cho đến khi tải lại thành công/)).toBeTruthy();
  expect(screen.queryByText("Theo gia hạn")).toBeNull();
});

it("R5-04 the sales status follows the settings and recorded results: off, not yet checked, failed", async () => {
  const neverChecked = { sourceId: uuid(30), name: "Nguồn chưa kiểm", sourceType: "MANUAL", status: "ACTIVE", supplier: "fixture",
    environment: "FIXTURE", reference: "manual-new", origin: "OWNER_REGISTRY", renewable: true, healthy: false, blocked: false,
    windowValid: true, evidenceUntil: "2026-12-14T11:00:00Z", nextCheckAt: null, checking: false, last: null, lastResult: null };
  const failed = { ...neverChecked, sourceId: uuid(31), name: "Nguồn lỗi", reference: "manual-bad", blocked: true,
    last: { startedAt: "2026-12-14T10:00:00Z", outcome: "UNKNOWN", reason: "VERIFY_HTTP_503", recordedAt: "2026-12-14T10:00:01Z" },
    lastResult: { outcome: "UNKNOWN", reason: "VERIFY_HTTP_503", recordedAt: "2026-12-14T10:00:01Z", renewedUntil: null } };
  const settings = { revision: 1, enabled: false, leadSeconds: 600, leadPercent: 10, minIntervalSeconds: 1800, retrySeconds: 300 };
  let rechecks: unknown = { settings, sources: [neverChecked] };
  const { client } = mount(async () => null, () => ({ ...overview, rechecks }));
  const status = async (name: string) => {
    const row = (await screen.findByText(name)).closest("tr") as HTMLElement;
    return row.querySelector(".ant-tag")?.textContent;
  };
  // Settings off (the SQL reports healthy=false for every target): "off", never "failed".
  expect(await status("Nguồn chưa kiểm")).toBe("Kiểm lại đang tắt");
  expect(screen.queryByText("Chặn bán mới (kiểm lại không đạt)")).toBeNull();
  // Enabled, not checked yet: "not checked", still not "failed".
  rechecks = { settings: { ...settings, revision: 2, enabled: true }, sources: [neverChecked] };
  await act(async () => { await client.refetchQueries({ queryKey: ["admin-sources", "procurement"] }); });
  await waitFor(async () => expect(await status("Nguồn chưa kiểm")).toBe("Chưa kiểm"));
  expect(screen.queryByText("Chặn bán mới (kiểm lại không đạt)")).toBeNull();
  // Only an actual FAILED/UNKNOWN result is shown as blocked, also while the job is off (it still blocks horizon sales).
  rechecks = { settings, sources: [neverChecked, failed] };
  await act(async () => { await client.refetchQueries({ queryKey: ["admin-sources", "procurement"] }); });
  await waitFor(async () => expect(await status("Nguồn lỗi")).toBe("Chặn bán mới (kiểm lại không đạt)"));
  expect(await status("Nguồn chưa kiểm")).toBe("Kiểm lại đang tắt");
});

it("R7 shows a too-short confirmation, the real next claim time and that renewals are not in the stock count", async () => {
  const short = { sourceId: uuid(40), name: "Nguồn ngắn", sourceType: "MANUAL", status: "ACTIVE", supplier: "fixture",
    environment: "FIXTURE", reference: "manual-short", origin: "OWNER_REGISTRY", renewable: true, healthy: true, blocked: false,
    windowValid: true, evidenceUntil: "2026-12-14T10:15:00Z", nextCheckAt: "2026-12-14T10:01:00Z", nextClaimAt: "2026-12-14T10:01:00Z",
    checking: false,
    last: { startedAt: "2026-12-14T10:00:00Z", outcome: "RENEWED", reason: "COVERAGE_INSUFFICIENT", recordedAt: "2026-12-14T10:00:01Z" },
    lastResult: { outcome: "RENEWED", reason: "COVERAGE_INSUFFICIENT", recordedAt: "2026-12-14T10:00:01Z", renewedUntil: "2026-12-14T10:15:00Z" } };
  // QA5-03: after a FAILED check the stored pause has passed long before the Source is claimable again.
  const failed = { ...short, sourceId: uuid(41), name: "Nguồn lỗi", reference: "manual-failed", healthy: false, blocked: true,
    evidenceUntil: "2026-12-14T11:00:00Z", nextCheckAt: "2026-12-14T10:01:00Z", nextClaimAt: "2026-12-14T10:40:00Z",
    last: { startedAt: "2026-12-14T10:00:00Z", outcome: "FAILED", reason: "REVOKED", recordedAt: "2026-12-14T10:00:01Z" },
    lastResult: { outcome: "FAILED", reason: "REVOKED", recordedAt: "2026-12-14T10:00:01Z", renewedUntil: null } };
  const settings = { revision: 3, enabled: true, leadSeconds: 600, leadPercent: 1, minIntervalSeconds: 3600, retrySeconds: 0, minPauseSeconds: 60 };
  mount(async () => null, () => ({ ...overview, rechecks: { settings, sources: [short, failed] } }));
  const row = async (name: string) => (await screen.findByText(name)).closest("tr") as HTMLElement;
  expect((await row("Nguồn ngắn")).querySelector(".ant-tag")?.textContent).toBe("Bằng chứng xác nhận quá ngắn cho gói dài; gói ngắn vẫn bán theo bằng chứng đã gia hạn");
  expect(screen.queryByText("Theo gia hạn")).toBeNull();
  expect(screen.getByText(/luôn nghỉ ít nhất 60 giây sau mỗi lần kiểm/)).toBeTruthy();
  const failedRow = await row("Nguồn lỗi");
  const shownNext = failedRow.querySelectorAll("td")[5].textContent;
  expect(shownNext).toBe(when("2026-12-14T10:40:00Z"));
  expect(shownNext).not.toBe(when("2026-12-14T10:01:00Z"));
  // QA5-02: the stock panel says that long packages sold through renewal are not counted there.
  expect(screen.getByText(/không tính gói dài chỉ bán được nhờ gia hạn bằng chứng/)).toBeTruthy();
});

it("maps current SQL and worker reasons with exact matches before anchored families", () => {
  const outputs = {
    DAILY_CAP: "Chạm hạn mức ngày",
    PILOT_NOT_ALLOWED: "Khách chưa có quyền mua tự động",
    AUTO_WALLET_NOT_VND: "Ví không dùng được",
    QUOTE_ABOVE_APPROVED_PRICE: "Báo giá vượt mức duyệt",
    APPROVED_PRICE_MISSING: "Thiếu giá duyệt",
    QUOTE_AMOUNT_MISSING: "Thiếu số tiền báo giá",
    GOODS_RECEIVED: "Đã nhận hàng",
    SUPPLIER_DISPUTE: "Bị trừ tiền nhưng không nhận hàng",
    NOT_CHARGED: "Không bị trừ tiền",
    RELOOKUP_ONLY: "Chỉ được tra cứu",
    BALANCE_MISMATCH: "Số dư ví bị lệch",
    LOOKUP_CONFLICT: "Bằng chứng không khớp",
    PRE_DISPATCH_INSUFFICIENT_BALANCE: "Lỗi khi lấy báo giá hoặc số dư: ví không đủ số dư",
    PRE_DISPATCH_QUOTE_400: "Lỗi khi lấy báo giá hoặc số dư: nhà cung cấp báo lỗi",
    LOOKUP_LOOKUP_503_REVIEW: "Cần đối soát",
    DELIVERIES_TIMEOUT: "Lỗi kết nối nhà cung cấp",
    VERIFY_503: "Nhà cung cấp báo lỗi",
    QUOTE_503: "Nhà cung cấp báo lỗi",
    BALANCE_503: "Nhà cung cấp báo lỗi",
    HTTP_500: "Lỗi kết nối nhà cung cấp",
    INVALID_TOTAL: "Thiếu số tiền báo giá",
    INVALID_PAYLOAD: "Dữ liệu nhà cung cấp không hợp lệ",
    IMPORT_REFUSED_23514: "Không xác minh được nguồn",
    STATE_BUDGET_HELD: "Yêu cầu đã thay đổi",
    STATE_RECONCILE_REVIEW: "Yêu cầu đã thay đổi",
  };
  for (const [code, label] of Object.entries(outputs)) expect(workerReason(code).label, code).toBe(label);
  expect(workerReason("PRE_DISPATCH_INSUFFICIENT_BALANCE").hint).toBe("Kiểm tra số dư khả dụng sau các khoản giữ.");
  expect(workerReason("LOOKUP_LOOKUP_503_REVIEW").hint).toBe("Tra cứu: Mở chi tiết để xem bước và mã lỗi.");
  for (const code of ["UNLISTED", "MALICIOUS_LOOKUP_503", "LOOKUP_", "HTTP_500\n", "unsafe prose", "A".repeat(81)]) {
    expect(workerReason(code)).toEqual({ label: "Cần kiểm tra", hint: "Mở chi tiết để xem mã vận hành" });
  }
  expect(safeReasonCode("UNLISTED")).toBe("UNLISTED");
  expect(safeReasonCode("HTTP_500\n")).toBeUndefined();
});

it("hides job internals until detail opens and uses a dash for unknown amounts", async () => {
  const updatedAt = "2026-12-16T12:00:00Z";
  const job = { id: uuid(24), reference: "tns-example", state: "RECONCILE_REVIEW", supplier: "fixture", account: "acct-a",
    sku: "SKU-1", quantity: 2, currency: "USD", updatedAt, createdAt: "2026-12-15T10:00:00Z",
    hold: { state: "SETTLED", amountMinor: "777", actualMinor: null }, chargedMinor: null, leaseOwner: "fixture-worker",
    fencing: 72, attempt: 8, lookupAttempts: 10, lastReason: "DAILY_CAP", supplierOrderId: "receipt-probe" };
  const { request } = mount(async () => null, () => ({ ...overview, jobs: [job] }));
  request.mockImplementation(async path => {
    if (path.includes("/overview")) return { ...overview, jobs: [job] };
    return { lastReason: job.lastReason, dispatchQuote: null, items: [], observations: [], excessDeliveries: 0 };
  });
  const row = (await screen.findByText(job.reference)).closest("tr")!;
  expect(within(row).getByText("—")).toBeTruthy();
  expect(within(row).getByText("Cần đối soát")).toBeTruthy();
  expect(within(row).getByText("Chạm hạn mức ngày")).toBeTruthy();
  expect(within(row).getByText(when(updatedAt))).toBeTruthy();
  expect(row.textContent).not.toMatch(/fixture-worker|DAILY_CAP|receipt-probe|7,77/);
  fireEvent.click(within(row).getByRole("button", { name: "Xem" }));
  expect(await screen.findByText("DAILY_CAP")).toBeTruthy();
  expect(screen.getByText("receipt-probe")).toBeTruthy();
});

it("shows a repeated review status once and explains a cancelled pre-dispatch failure", async () => {
  const common = { supplier: "fixture", account: "acct-a", sku: "SKU-1", quantity: 1, currency: "USD",
    updatedAt: "2026-12-16T12:00:00Z" };
  const review = { ...common, id: uuid(25), reference: "tns-review", state: "RECONCILE_REVIEW", lastReason: "RECONCILE_REVIEW" };
  const stopped = { ...common, id: uuid(26), reference: "tns-stopped", state: "CANCELLED", lastReason: "PRE_DISPATCH_QUOTE_400" };
  const current = { ...overview, jobs: [review, stopped] };
  const { request } = mount(async () => null, () => current);
  request.mockImplementation(async path => {
    if (path.includes("/overview")) return current;
    if (path === `/admin/procurement/jobs/${stopped.id}`) {
      return { lastReason: stopped.lastReason, dispatchQuote: null, items: [], observations: [], excessDeliveries: 0 };
    }
    throw new Error("Unexpected fixture request " + path);
  });

  const reviewRow = (await screen.findByText(review.reference)).closest("tr")!;
  expect(within(reviewRow).getByText("Cần đối soát")).toBeTruthy();
  const stoppedRow = (await screen.findByText(stopped.reference)).closest("tr")!;
  expect(within(stoppedRow).getByText("Lỗi khi lấy báo giá hoặc số dư: nhà cung cấp báo lỗi")).toBeTruthy();
  fireEvent.click(within(stoppedRow).getByRole("button", { name: "Xem" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText("Đơn đã dừng trước khi gửi đến nhà cung cấp.")).toBeTruthy();
});

it("clears the account and allowed offers on supplier change, blocks non-VND, and submits the reviewed policy body", async () => {
  const vndId = uuid(31), vndOffer = uuid(32);
  const vnd = { ...overview.accounts[0], id: vndId, supplier: "dong", supplierName: "Tiền Đồng",
    account: "vnd-account", currency: "VND", minorScale: 0, policy: null };
  const offers = [...overview.offers, { ...overview.offers[0], id: vndOffer, supplier: "dong", sku: "VND-1", currency: "VND", minorScale: 0 }];
  const current = { ...overview, accounts: [...overview.accounts, vnd], offers };
  const { request } = mount(async () => null, () => current);
  request.mockImplementation(async path => {
    if (path.includes("/overview")) return current;
    if (path.includes("/catalog")) return { suppliers: [], offers: [{ id: vndOffer, approvedUnitMinor: "450", drift: null }],
      spend: { capMinor: "500000", currency: "VND", minorScale: 0, timezone: "Asia/Ho_Chi_Minh" } };
    if (path === "/admin/procurement/policies") return { revision: 2 };
    throw new Error("Unexpected request " + path);
  });
  const row = (await screen.findByText("vnd-account / wallet-1")).closest("tr")!;
  fireEvent.click(within(row).getByRole("button", { name: "Duyệt chính sách mua" }));
  const dialog = await screen.findByRole("dialog");
  const select = async (label: string, option: string) => {
    fireEvent.mouseDown(within(dialog).getByLabelText(label));
    fireEvent.click(await screen.findByTitle(option));
  };
  const chosen = "VND-1 · Seat · Giá duyệt: 450 VND";
  await screen.findByText(/500\.000 VND/);
  await select("Mặt hàng được phép mua", chosen);
  await select("Nhà cung cấp", "Fixture");
  expect(within(dialog).queryByText(chosen)).toBeNull();
  expect(within(dialog).queryByText("vnd-account · FIXTURE · VND")).toBeNull();
  await select("Tài khoản nhà cung cấp", "acct-a · FIXTURE · USD");
  expect(await within(dialog).findByText(/Mua tự động cần ví VND/)).toBeTruthy();
  expect((within(dialog).getByRole("button", { name: "Xem lại chính sách" }) as HTMLButtonElement).disabled).toBe(true);
  await select("Nhà cung cấp", "Tiền Đồng");
  await select("Tài khoản nhà cung cấp", "vnd-account · FIXTURE · VND");
  await select("Mặt hàng được phép mua", chosen);
  const fields = {
    "Tối đa mỗi lần mua": "10000", "Tổng chi trong ngày theo chính sách": "30000",
    "Tổng tiền đang giữ tối đa": "15000", "Tối đa đang giữ mỗi khách": "0", "Tồn chưa bán tối đa": "10",
    "Số đơn chạy đồng thời": "2", "Số lượng tối đa mỗi lô": "5", "Số giây số dư còn hiệu lực": "60",
    "Có hiệu lực từ (giờ Việt Nam)": "2090-01-02T12:30", "Hết hiệu lực lúc (giờ Việt Nam)": "2090-01-03T12:30",
  };
  for (const [label, value] of Object.entries(fields)) fireEvent.change(within(dialog).getByLabelText(label), { target: { value } });
  expect((within(dialog).getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
  fireEvent.click(within(dialog).getByRole("button", { name: "Xem lại chính sách" }));
  const confirm = await within(dialog).findByRole("button", { name: "Xác nhận duyệt" });
  expect(request.mock.calls.some(([path]) => path === "/admin/procurement/policies")).toBe(false);
  fireEvent.click(confirm);
  await waitFor(() => expect(request).toHaveBeenCalledWith("/admin/procurement/policies", { method: "POST", body: {
    accountId: vndId, environment: "FIXTURE", offerIds: [vndOffer], currency: "VND",
    maxPerPurchaseMinor: "10000", maxPeriodTotalMinor: "30000", maxExposureMinor: "15000", maxBuyerExposureMinor: "0",
    maxUnsoldUnits: 10, maxConcurrency: 2, maxBatchQuantity: 5, balanceMaxAgeSeconds: 60, buyerDemandEnabled: false,
    periodTimezone: "Asia/Ho_Chi_Minh", validFrom: "2090-01-02T05:30:00.000Z", validUntil: "2090-01-03T05:30:00.000Z",
  } }));
  expect(await screen.findByText("Đã duyệt chính sách bản 2.")).toBeTruthy();
});

it("requires a confirmation naming the account and revision before revocation", async () => {
  const { request, client } = mount(async () => null);
  request.mockImplementation(async path => path.includes("/overview") ? overview : { revoked: true });
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const path = `/admin/procurement/policies/${uuid(4)}/revoke`;
  fireEvent.click(await screen.findByRole("button", { name: "Thu hồi" }));
  expect(await screen.findByText(/Fixture · acct-a · Bản 1\./)).toBeTruthy();
  expect(request.mock.calls.some(([url]) => url === path)).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Xác nhận thu hồi" }));
  await waitFor(() => expect(request).toHaveBeenCalledWith(path, { method: "POST" }));
  await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ["admin-sources", "procurement"] }));
});
