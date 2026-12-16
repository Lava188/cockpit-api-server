import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App } from "antd";
import { MemoryRouter } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import { connectorsPath, type ApprovalEligibility, type ConnectorDetail, type Credit, type Revision } from "../../api/connectors";
import { AccountBindings, ProfileEditor, RevisionApproval } from "./ConnectorForms";
import { ConnectorTests } from "./ConnectorTests";
import { ConnectorWallet, WalletSummary } from "./ConnectorWallet";
import { ManualChecklist, SupplierConnectors } from "./SupplierConnectors";
import { exactMoney, ratePreview, signedMinor } from "./connectorData";

function mount(element: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<MemoryRouter><QueryClientProvider client={client}><App>{element}</App></QueryClientProvider></MemoryRouter>);
}

const supplier: ConnectorDetail["supplier"] = { id: "supplier", code: "sky", name: "Sky World", environment: "LIVE", purchaseMode: "API" };
const approval = { read: false, create: false };
const revision: Revision = {
  id: "revision", revision: 2, digest: "a".repeat(64), createdBy: "admin", createdAt: "2026-12-16T02:00:00Z",
  approvals: { LIVE: approval, FIXTURE: approval, SANDBOX: approval },
  capabilities: { catalog: true, balance: true, quote: "CATALOG_CEILING", create: true, lookup: "ORDER_ID",
    deliveries: true, verify: true, currency: "COIN", minorScale: 6, createDeduplicates: true, idempotencyWindowSeconds: 100 },
};
const detail: ConnectorDetail = {
  id: "profile", supplier, revisions: [{ ...revision, document: {} }], reviews: [], bindings: [],
  accounts: [{ id: "account", label: "Tài khoản Sky", walletId: "wallet" }],
};
const wallet: Extract<Credit, { native: object }> = {
  walletId: "wallet", currency: "VND", native: { currency: "COIN", scale: 6 }, lots: [
    { id: "lot", topupRef: "topup-1", creditedAt: "2026-12-16T02:00:00Z", nativeCreditedMinor: "10000000",
      vndPaid: "150000", vndPerUnit: "15000.000000", remainingNativeMinor: "3000000", remainingVnd: "45000" },
  ],
  totals: { topupCashVnd: "150000", consumedCostVnd: "75000", correctionVnd: "0", reservedVnd: "30000",
    remainingVnd: "45000", reservedNativeMinor: "2000000", remainingNativeMinor: "3000000" },
  reconciliation: { vndBalanced: true, nativeBalanced: true },
};
const mockApi = (handler: (path: string, body: unknown) => unknown) =>
  vi.spyOn(api, "request").mockImplementation(async (path, options) => handler(path, options?.body));
const dialog = () => within(screen.getByRole("dialog"));
const change = (label: string, value: string) => fireEvent.change(dialog().getByLabelText(label), { target: { value } });

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("lists suppliers, tested revisions, capabilities, bindings and the available coin balance", async () => {
  mockApi(path => {
    if (path === connectorsPath) return { items: [{ id: "profile", supplier, latest: revision, activeBindings: 1 }],
      suppliersWithoutProfile: [] };
    if (path.includes("/catalog?")) return { suppliers: [{ ...supplier, id: "manual", code: "manual",
      name: "Cửa hàng thủ công", purchaseMode: "MANUAL" }] };
    if (path.includes("/overview?")) return { accounts: [{ supplier: "sky", walletId: "wallet", wallet: "Ví Sky" }] };
    if (path.endsWith("/profile")) return { ...detail, reviews: [{ revisionId: revision.id, kind: "READ_TEST_PASSED",
      environment: "LIVE", createdAt: new Date().toISOString() }] };
    if (path.endsWith("/credit")) return wallet;
    throw new Error(path);
  });
  mount(<SupplierConnectors />);
  expect((await screen.findByRole("link", { name: "Sky World" })).getAttribute("href")).toBe("/suppliers/connectors/supplier");
  expect(await screen.findByText("Cửa hàng thủ công")).toBeTruthy();
  expect(await screen.findByText("#2 · Đã kiểm tra")).toBeTruthy();
  expect(screen.getByText("Tự động API")).toBeTruthy();
  expect(screen.getByText("Thủ công")).toBeTruthy();
  for (const label of ["Xem hàng", "Số dư", "Báo giá", "Mua tự động", "Tra đơn", "Nhận hàng", "Kiểm tra key"])
    expect(screen.getByText(label)).toBeTruthy();
  expect(screen.getByText("Đã gắn 1 tài khoản")).toBeTruthy();
  expect(await screen.findByText("Ví Sky · 3 COIN")).toBeTruthy();
});

it("groups real HTTP 422 errors by JSON path and displays the provided Vietnamese messages", async () => {
  const fetch = vi.fn(async () => new Response(JSON.stringify({ ok: false, reason: "PROFILE_INVALID",
    message: "Sai cấu hình", errors: [
      { path: "/auth/name", code: "INVALID_FIELD", message: "Tên trường không hợp lệ." },
      { path: "/auth/name", code: "REQUIRED", message: "Nhập tên trường xác thực." },
    ] }), { status: 422 }));
  vi.stubGlobal("fetch", fetch);
  mount(<ProfileEditor supplierId="supplier" close={vi.fn()} done={vi.fn()} />);
  expect(dialog().getByText(/Khoá thật đặt trong file/)).toBeTruthy();
  change("Cấu hình JSON", '{"auth":{"name":"a"}}');
  fireEvent.click(dialog().getByRole("button", { name: "Lưu phiên bản" }));
  expect(await screen.findByText("Nhập tên trường xác thực.")).toBeTruthy();
  expect(screen.getByText("Tên trường không hợp lệ.")).toBeTruthy();
  expect(screen.getAllByText("/auth/name")).toHaveLength(1);
  expect(fetch).toHaveBeenCalledOnce();
});

it("refuses secret-looking content on paste before saving", () => {
  const request = mockApi(() => ({}));
  mount(<ProfileEditor supplierId="supplier" close={vi.fn()} done={vi.fn()} />);
  const editor = dialog().getByLabelText<HTMLInputElement>("Cấu hình JSON");
  change("Cấu hình JSON", '{"apiKey":"placeholder-value"}');
  expect(editor.value).toBe("{}");
  expect(dialog().getByText(/Phát hiện nội dung giống khoá thật/)).toBeTruthy();
  expect(dialog().getByRole<HTMLButtonElement>("button", { name: "Lưu phiên bản" }).disabled).toBe(true);
  expect(request).not.toHaveBeenCalled();
});

function mountTest(state: "PASSED" | "FAILED" | "RUNNING") {
  let polls = 0;
  const request = mockApi((path, body) => {
    if (path.endsWith("/revisions/revision/tests")) {
      expect(body).toEqual({ environment: "LIVE", kind: "CONNECTION", secretRef: "sky.partner" });
      return { testId: "test", state: "QUEUED" };
    }
    if (path.endsWith("/tests/test")) {
      polls++;
      return { testId: "test", environment: "LIVE", kind: "CONNECTION", state: polls === 1 ? "RUNNING" : state,
        preview: null, summary: state === "RUNNING" ? null : { operations: [
          { operation: "catalog", ok: state === "PASSED", reason: state === "FAILED" ? "CREDENTIAL_REJECTED" : null,
            httpClass: state === "PASSED" ? "2xx" : "4xx", itemCount: 4, durationMs: 12 },
        ] } };
    }
    throw new Error(path);
  });
  mount(<ConnectorTests revision={revision} environment="LIVE" accounts={[]} bindings={[]} />);
  return request;
}

async function queueTest() {
  fireEvent.click(screen.getByRole("button", { name: "Kiểm tra kết nối" }));
  change("Tên tham chiếu khoá", "sky.partner");
  fireEvent.click(dialog().getByRole("button", { name: "Gửi yêu cầu" }));
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
}
async function tick(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

it.each(["PASSED", "FAILED"] as const)("polls the connection every two seconds until %s", async state => {
  vi.useFakeTimers();
  const request = mountTest(state);
  await queueTest();
  expect(screen.getByText("Đang chờ tiến trình mua")).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(1);
  await tick(2000);
  expect(screen.getByText("Đang kiểm tra")).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(2);
  await tick(2000);
  expect(screen.getByText(state === "PASSED" ? "Kiểm tra thành công" : "Kiểm tra thất bại")).toBeTruthy();
  expect(screen.getByText("Xem hàng")).toBeTruthy();
  expect(screen.getByText(state === "PASSED" ? "2xx" : "4xx")).toBeTruthy();
  const nextStep = screen.queryByText(/Tiếp theo, chọn “Duyệt để đọc”/);
  if (state === "PASSED") expect(nextStep).toBeTruthy();
  else expect(nextStep).toBeNull();
  await tick(2000);
  expect(request).toHaveBeenCalledTimes(3);
});

it("stops polling after two minutes when the worker is still running", async () => {
  vi.useFakeTimers();
  const request = mountTest("RUNNING");
  await queueTest();
  await tick(120000);
  expect(screen.getByText(/Đã hết thời gian chờ sau 2 phút/)).toBeTruthy();
  const count = request.mock.calls.length;
  expect(count).toBeGreaterThan(2);
  await tick(10000);
  expect(request).toHaveBeenCalledTimes(count);
});

it("shows the catalog preview price at the supplier's native scale", async () => {
  vi.useFakeTimers();
  const request = mockApi(path => path.endsWith("/tests/preview")
    ? { testId: "preview", environment: "LIVE", kind: "CATALOG_PREVIEW", state: "PASSED", summary: null,
      preview: { rows: [{ code: "POOL", title: "Key Credit Pool API", unitMinor: "123450000", currency: "COIN",
        minorScale: 6, minQuantity: 1, maxQuantity: 10, available: true }], errors: [] } }
    : { testId: "preview", state: "QUEUED" });
  mount(<ConnectorTests revision={revision} environment="LIVE" accounts={[]} bindings={[]} />);
  fireEvent.click(screen.getByRole("button", { name: "Xem trước danh mục" }));
  change("Tên tham chiếu khoá", "sky.partner");
  fireEvent.click(dialog().getByRole("button", { name: "Gửi yêu cầu" }));
  await tick(2200);
  expect(request.mock.calls[0]?.[1]?.body).toMatchObject({ kind: "CATALOG_PREVIEW", environment: "LIVE" });
  expect(screen.getByText("123,45 COIN · 6 chữ số thập phân")).toBeTruthy();
  expect(screen.getByText("Còn hàng")).toBeTruthy();
});

it("uses server approval eligibility and confirms automatic spend with evidence", async () => {
  const calls = mockApi(() => ({}));
  const readApproved = { ...revision, approvals: { ...revision.approvals, LIVE: { read: true, create: false } } };
  const allowed = { ok: true, reason: null };
  const blocked = (reason: string) => ({ ok: false, reason });
  const eligibility = (approveRead: ApprovalEligibility["approveRead"], approveCreate: ApprovalEligibility["approveCreate"]):
    ApprovalEligibility => ({ environment: "LIVE", approveRead, approveCreate });
  mount(<RevisionApproval revision={{ ...revision, document: {} }} environment="LIVE" />);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Duyệt để mua tự động" }).disabled).toBe(true);
  expect(screen.getAllByText("Chưa xác nhận được điều kiện duyệt. Hãy tải lại trang.")).toHaveLength(2);
  cleanup();
  mount(<RevisionApproval revision={{ ...revision, document: {},
    eligibility: eligibility(blocked("CONNECTOR_READ_TEST_REQUIRED"), blocked("CONNECTOR_READ_APPROVAL_REQUIRED")) }}
    environment="LIVE" />);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Duyệt để đọc" }).disabled).toBe(true);
  expect(screen.getByText("Cần duyệt quyền đọc trước.")).toBeTruthy();
  cleanup();
  mount(<RevisionApproval revision={{ ...readApproved, document: {},
    eligibility: eligibility(blocked("CONNECTOR_ALREADY_APPROVED"), blocked("CONNECTOR_CREATE_UNSUPPORTED")) }}
    environment="LIVE" />);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Duyệt để mua tự động" }).disabled).toBe(true);
  expect(screen.getByText("Cấu hình chưa hỗ trợ mua tự động.")).toBeTruthy();
  cleanup();
  mount(<RevisionApproval revision={{ ...readApproved, document: {},
    eligibility: eligibility(blocked("CONNECTOR_ALREADY_APPROVED"), allowed) }} environment="LIVE" />);
  fireEvent.click(screen.getByRole("button", { name: "Duyệt để mua tự động" }));
  expect(dialog().getByText(/tự động chi tiền hoặc coin/)).toBeTruthy();
  fireEvent.click(dialog().getByRole("button", { name: "Xác nhận duyệt mua" }));
  expect(await screen.findByText("Vui lòng nhập thông tin này.")).toBeTruthy();
  expect(calls).not.toHaveBeenCalled();
  change("Mã bằng chứng kiểm thử", "fixture-report-1");
  fireEvent.click(dialog().getByRole("button", { name: "Xác nhận duyệt mua" }));
  await waitFor(() => expect(calls).toHaveBeenCalledWith(connectorsPath + "/revisions/revision/reviews",
    expect.objectContaining({ body: { environment: "LIVE", kind: "APPROVED", scope: "CREATE", confirm: true,
      evidenceRef: "fixture-report-1" } })));
});

it("explains the scope of the active account binding using its own revision", () => {
  const bound = { ...revision, id: "old", revision: 1, document: {},
    approvals: { ...revision.approvals, LIVE: { read: true, create: false } } };
  const selected = { ...detail.revisions[0], approvals: { ...revision.approvals, LIVE: { read: true, create: true } } };
  mount(<AccountBindings revision={selected} detail={{ ...detail, revisions: [selected, bound],
    accounts: [...detail.accounts, { id: "other", label: "Tài khoản bổ sung", walletId: "other-wallet" }],
    bindings: [{ id: "read", accountId: "account", revisionId: bound.id, revision: 1,
      secretRef: "sky.partner", scope: "READ", state: "ACTIVE" }],
  }} />);
  const account = within(screen.getByRole("row", { name: /Tài khoản Sky/ }));
  expect(account.getByText("Chỉ đọc")).toBeTruthy();
  expect(account.getByText(/Có quyền đọc để lấy báo giá/)).toBeTruthy();
  expect(account.getByText(/cần phiên bản được duyệt quyền mua riêng/)).toBeTruthy();
  expect(screen.getByText(/Chưa có kết nối đang hoạt động cho Tài khoản bổ sung/)).toBeTruthy();
});

it("validates the binding reference name and submits a read binding", async () => {
  const request = mockApi(() => ({}));
  const allowed = { ...revision, approvals: { ...revision.approvals, LIVE: { read: true, create: false } } };
  mount(<AccountBindings detail={detail} revision={allowed} />);
  fireEvent.click(screen.getByRole("button", { name: "Gắn tài khoản" }));
  fireEvent.mouseDown(dialog().getByLabelText("Tài khoản"));
  fireEvent.click(await screen.findByTitle("Tài khoản Sky"));
  change("Tên tham chiếu khoá", "Ab");
  fireEvent.click(dialog().getByRole("button", { name: "Kích hoạt" }));
  expect(await screen.findByText(/Nhập từ 3–64 ký tự/)).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
  change("Tên tham chiếu khoá", "sky.partner_v1-test");
  fireEvent.click(dialog().getByRole("button", { name: "Kích hoạt" }));
  await waitFor(() => expect(request).toHaveBeenCalledWith(connectorsPath + "/bindings", expect.objectContaining({
    body: { accountId: "account", scope: "READ", secretRef: "sky.partner_v1-test", revisionId: "revision" },
  })));
});

it("previews the exact top-up rate and reports a replay", async () => {
  const request = mockApi(path => path.endsWith("/topups") ? { replayed: true } : wallet);
  mount(<ConnectorWallet id="wallet" />);
  fireEvent.click(await screen.findByRole("button", { name: "Ghi nhận nạp coin" }));
  change("VND đã trả (gồm phí)", "5000");
  change("Coin đã nhận", "2.5");
  expect(dialog().getByText("≈ 2.000 đ / coin")).toBeTruthy();
  change("Mã nạp", "ref-001");
  change("Mã bằng chứng", "receipt-001");
  fireEvent.click(dialog().getByRole("button", { name: "Ghi nhận" }));
  expect(await screen.findByText("Lần nạp này đã ghi trước đó.")).toBeTruthy();
  expect(request.mock.calls.find(([path]) => path.endsWith("/topups"))?.[1]?.body).toMatchObject({
    topupRef: "ref-001", nativeCreditedMinor: "2500000", vndPaid: "5000", evidenceRef: "receipt-001",
  });
});

it("shows top-up cash, consumed cost and a reconciliation result separately", () => {
  mount(<WalletSummary data={wallet} />);
  expect(screen.getByText("Tiền đã nạp").closest(".ant-card")?.textContent).toContain("150.000 VND");
  expect(screen.getByText("Giá vốn đã dùng").closest(".ant-card")?.textContent).toContain("75.000 VND");
  expect(screen.getByText("Đã khớp sổ VND và coin")).toBeTruthy();
});

it("retries the same wallet correction ID and reports a replay", async () => {
  const attempts: unknown[] = [];
  mockApi((path, body) => {
    if (!path.endsWith("/corrections")) return wallet;
    attempts.push(body);
    if (attempts.length === 1) throw new Error("Mất kết nối.");
    return { replayed: true };
  });
  mount(<ConnectorWallet id="wallet" />);
  fireEvent.click(await screen.findByRole("button", { name: "Điều chỉnh lô coin" }));
  fireEvent.mouseDown(dialog().getByLabelText("Lô coin"));
  fireEvent.click(await screen.findByTitle(/topup-1 ·/));
  change("Thay đổi coin", "-0.000001");
  change("Lý do điều chỉnh", "Đối chiếu biên nhận.");
  const submit = () => fireEvent.click(dialog().getByRole("button", { name: "Xác nhận điều chỉnh" }));
  submit();
  expect(await screen.findByText("Mất kết nối.")).toBeTruthy();
  submit();
  expect(await screen.findByText("Điều chỉnh này đã ghi trước đó.")).toBeTruthy();
  expect(attempts[0]).toEqual({ requestId: expect.stringMatching(/^[\da-f-]{36}$/i), nativeDeltaMinor: "-1", vndDelta: "0",
    reason: "Đối chiếu biên nhận." });
  expect(attempts[1]).toEqual(attempts[0]);
});

it("formats and parses coin amounts without a floating-point conversion", () => {
  expect(exactMoney("1", 6, "COIN")).toBe("0,000001 COIN");
  expect(exactMoney("123450000", 6, "COIN")).toBe("123,45 COIN");
  expect(exactMoney("900719925474099301", 6, "COIN")).toBe("900.719.925.474,099301 COIN");
  expect(exactMoney("1e6", 6, "COIN")).toBe("Chưa có dữ liệu");
  expect(signedMinor("0.000001", 6, true)).toBe("1");
  expect(signedMinor("123.45", 6, true)).toBe("123450000");
  expect(ratePreview("100", "3", 6)).toBe("33,333333 đ");
});

it("uses a safe external shop link and links to the manual-recording tab", () => {
  mount(<ManualChecklist supplier={supplier} catalog={{ ...supplier, websiteUrl: "https://shop.example.test/",
    connector: "profile", accounts: 1, items: [], lastSyncAt: null }} />);
  const link = screen.getByRole("link", { name: "Mở trang nhà cung cấp" });
  expect(link.getAttribute("href")).toBe("https://shop.example.test/");
  expect(link.getAttribute("target")).toBe("_blank");
  expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  expect(screen.getByRole("link", { name: "Ghi nhận mua thủ công" }).getAttribute("href")).toBe("/suppliers?tab=manual#supplier-catalog");
});
