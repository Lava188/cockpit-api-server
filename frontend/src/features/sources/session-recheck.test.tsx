// R7 (QA5-01): a session check that fails with a non-401 error while the backend is down must not unmount the Shell,
// and the batch confirmation session must survive a remount. On R6 the whole Shell was replaced by an error page,
// the quote and the uncertain confirmation were lost, and only an empty "Lấy báo giá" form came back.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { focusManager } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DashboardApp } from "../../App";
import { api } from "../../api/client";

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
const quoteId = uuid(11);
const quote = () => ({ id: quoteId, quantity: 1, unitMinor: "1000", feeMinor: "0", discountMinor: "0", totalMinor: "1000",
  currency: "USD", supplierQuoteRef: "q-1", observedAt: "2026-12-14T10:00:00Z",
  expiresAt: new Date(Date.now() + 600000).toISOString(), validitySeconds: 2592000 });

let down = false;
let batches: { quoteId: string }[] = [];
let lose: (error: unknown) => void = () => {};
// R8 (R7-01): when set, the first confirmation is answered by this function instead (late header or late body).
let late: (() => Promise<Response>) | null = null;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  down = false;
  batches = [];
  late = null;
  vi.stubGlobal("fetch", vi.fn(async (path: string, init: RequestInit = {}) => {
    const method = init.method || "GET";
    // The backend is down behind the proxy: every API call answers 500 (not 401).
    if (down) return json({ error: { code: "INTERNAL", message: "Backend unavailable" } }, 500);
    if (path === "/admin/auth/me") return json({ id: "fixture-admin", login: "fixture", display_name: "Fixture administrator", role: "ADMIN" });
    if (path.startsWith("/admin/sources?")) return json({ data: [], limit: 20, offset: 0, total: 0 });
    if (path.startsWith("/admin/procurement/overview")) return json(overview);
    if (path === "/admin/procurement/quotes" && method === "POST") return json(quote(), 201);
    if (path === "/admin/procurement/batches" && method === "POST") {
      batches.push(JSON.parse(String(init.body)));
      // The first confirmation never gets its response (backend killed after commit); the retry is a replay.
      if (batches.length === 1 && late) return late();
      if (batches.length === 1) return new Promise<Response>((_, reject) => { lose = reject; });
      return json({ reference: "BATCH-1", replayed: true, jobState: "BUDGET_HELD" }, 201);
    }
    return json({ error: { code: "NOT_FOUND" } }, 404);
  }));
  api.setSession({ token: "adm_fixture", tokenType: "Bearer", expiresAt: new Date(Date.now() + 3600000).toISOString() });
});
afterEach(() => {
  api.clear();
  vi.unstubAllGlobals();
});

const mount = () => render(<MemoryRouter initialEntries={["/suppliers"]}><DashboardApp /></MemoryRouter>);
async function choose(label: string, option: string) {
  fireEvent.mouseDown(await screen.findByLabelText(label));
  fireEvent.click(await screen.findByTitle(option));
}
const refocus = () => act(async () => { focusManager.setFocused(false); focusManager.setFocused(true); });
const authChecks = () => (fetch as unknown as { mock: { calls: [string][] } }).mock.calls.filter(([p]) => p === "/admin/auth/me").length;

it("QA5-01 a 500 on the session recheck keeps the Shell and the quote; the same quote is re-confirmed after recovery", async () => {
  mount();
  await choose("Tài khoản", "fixture · acct-a");
  await choose("SKU", "SKU-1");
  fireEvent.click(screen.getByRole("button", { name: "Lấy báo giá" }));
  expect(await screen.findByText(/SKU-1 · 1 đơn vị/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Xác nhận lô" }));
  await waitFor(() => expect(batches).toHaveLength(1));
  // The backend dies: the POST is lost, then the window regains focus and the session check gets a 500.
  down = true;
  await act(async () => { lose(new TypeError("Failed to fetch")); });
  const before = authChecks();
  await refocus();
  await waitFor(() => expect(authChecks()).toBeGreaterThan(before));
  // Wait until the failed check has been rendered (R7: a banner; R6: the error page that replaced the Shell).
  await waitFor(() => expect(screen.queryByText(/Chưa kiểm tra lại được phiên đăng nhập/)
    ?? screen.queryByText(/API quản trị chưa thể hoàn tất/)).toBeTruthy());
  // The quote with its uncertain outcome and the Shell (navigation) are still there.
  expect(screen.queryByText(/SKU-1 · 1 đơn vị/)).toBeTruthy();
  expect(screen.getByText(/Chưa kiểm tra lại được phiên đăng nhập/)).toBeTruthy();
  expect(screen.getAllByRole("navigation").length).toBeGreaterThan(0);
  expect(screen.getByText(/SKU-1 · 1 đơn vị/)).toBeTruthy();
  expect(screen.getByText(new RegExp("cùng báo giá " + quoteId))).toBeTruthy();
  expect(api.hasSession()).toBe(true);
  // Recovery: the backend is back, the next check succeeds and the banner goes away.
  down = false;
  await refocus();
  await waitFor(() => expect(screen.queryByText(/Chưa kiểm tra lại được phiên đăng nhập/)).toBeNull());
  const confirm = await screen.findByRole("button", { name: "Xác nhận lô" }) as HTMLButtonElement;
  await waitFor(() => expect(confirm.disabled).toBe(false));
  fireEvent.click(confirm);
  expect(await screen.findByText(/Lô BATCH-1 đã tồn tại/, {}, { timeout: 3000 })).toBeTruthy();
  expect(batches.map(b => b.quoteId)).toEqual([quoteId, quoteId]);
});

it("QA5-01 the batch confirmation session survives a remount of the page (memory only)", async () => {
  const storage = vi.spyOn(Storage.prototype, "setItem");
  const first = mount();
  await choose("Tài khoản", "fixture · acct-a");
  await choose("SKU", "SKU-1");
  fireEvent.click(screen.getByRole("button", { name: "Lấy báo giá" }));
  expect(await screen.findByText(/SKU-1 · 1 đơn vị/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Xác nhận lô" }));
  await waitFor(() => expect(batches).toHaveLength(1));
  await act(async () => { lose(new TypeError("Failed to fetch")); });
  expect(await screen.findByText(new RegExp("cùng báo giá " + quoteId))).toBeTruthy();
  // The whole tree goes away (as on R6 when the Shell was replaced) and comes back.
  first.unmount();
  cleanup();
  mount();
  expect(await screen.findByText(/SKU-1 · 1 đơn vị/)).toBeTruthy();
  expect(screen.getByText(new RegExp("cùng báo giá " + quoteId))).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "Xác nhận lô" }));
  expect(await screen.findByText(/Lô BATCH-1 đã tồn tại/, {}, { timeout: 3000 })).toBeTruthy();
  expect(batches.map(b => b.quoteId)).toEqual([quoteId, quoteId]);
  expect(storage.mock.calls.some(([key]) => /batch|quote|procurement/i.test(String(key)))).toBe(false);
  // A new administrator session drops it.
  api.setSession({ token: "adm_other", tokenType: "Bearer", expiresAt: new Date(Date.now() + 3600000).toISOString() });
  const { batchSession } = await import("./batchSession");
  expect(batchSession.read().quote).toBeNull();
});

// R8 (R7-01): a confirmation of session A whose response (body, or the whole response) arrives only after A logged
// out and B logged in must not write anything into the batch session store of B, and B must see nothing of A.
// On R7 the late ApiError(0) ("Phiên quản trị đã thay đổi.") was taken as an uncertain outcome and the quote ID of A
// was written into the store of B.
const modes = ["success body", "failing body", "late 500 response", "late 201 response"] as const;
for (const mode of modes) it(`R7-01 a late confirmation response of session A (${mode}) leaves the store of session B empty`, async () => {
  let deliver: () => void = () => {};
  late = () => {
    if (mode === "late 500 response" || mode === "late 201 response")
      return new Promise<Response>(resolve => { deliver = () => resolve(mode === "late 500 response"
        ? json({ error: { code: "INTERNAL" } }, 500) : json({ reference: "BATCH-A", replayed: false, jobState: "BUDGET_HELD" }, 201)); });
    // The header comes back at once, the JSON body is still pending.
    let body!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({ start: c => { body = c; } });
    deliver = () => {
      if (mode === "failing body") body.error(new TypeError("network error"));
      else { body.enqueue(new TextEncoder().encode(JSON.stringify({ reference: "BATCH-A", replayed: false, jobState: "BUDGET_HELD" }))); body.close(); }
    };
    return Promise.resolve(new Response(stream, { status: 201 }));
  };
  const { batchSession } = await import("./batchSession");
  mount();
  await choose("Tài khoản", "fixture · acct-a");
  await choose("SKU", "SKU-1");
  fireEvent.click(screen.getByRole("button", { name: "Lấy báo giá" }));
  expect(await screen.findByText(/SKU-1 · 1 đơn vị/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Xác nhận lô" }));
  await waitFor(() => expect(batches).toHaveLength(1));
  // Session A logs out, session B logs in, and only then does the response of A arrive.
  await act(async () => { api.clear(); });
  await act(async () => {
    api.setSession({ token: "adm_b", tokenType: "Bearer", expiresAt: new Date(Date.now() + 3600000).toISOString() });
  });
  expect(batchSession.read()).toEqual({ selection: null, quote: null, maxTotal: null, expiresAt: null, created: null, uncertain: null });
  await act(async () => { deliver(); });
  // Let the mutation settle completely (its callbacks run after the response is processed).
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(batchSession.read()).toEqual({ selection: null, quote: null, maxTotal: null, expiresAt: null, created: null, uncertain: null });
  // The UI of B shows nothing of A.
  expect(screen.queryByText(/BATCH-A/)).toBeNull();
  cleanup();
  mount();
  expect(await screen.findByRole("button", { name: "Lấy báo giá" })).toBeTruthy();
  expect(screen.queryByText(/SKU-1 · 1 đơn vị/)).toBeNull();
  expect(screen.queryByText(new RegExp(quoteId))).toBeNull();
  expect(screen.queryByText(/BATCH-A/)).toBeNull();
  expect(batchSession.read()).toEqual({ selection: null, quote: null, maxTotal: null, expiresAt: null, created: null, uncertain: null });
});
