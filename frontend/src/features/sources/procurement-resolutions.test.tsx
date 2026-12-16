import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App } from "antd";
import { MemoryRouter } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { ApiError, api } from "../../api/client";
import { ProcurementResolutions } from "./ProcurementResolutions";
import { actionInfo, resolutionKey, resolutionPath, type ResolutionAction, type ResolutionDetail, type ResolutionJob } from "./resolutionData";

const job: ResolutionJob = {
  jobId: "2873e6dd-4898-447c-bdac-735cfc8d5004",
  reference: "ORD-1", state: "RECONCILE_REVIEW", reason: "RELOOKUP_EXHAUSTED",
  supplier: { id: "supplier", name: "Nhà cung cấp A", code: "A" },
  offer: { id: "offer", name: "Mặt hàng A", sku: "A-1" },
  supplierOrderId: null, quantity: 2, heldMinor: "1000", chargedMinor: null, currency: "VND",
  holdCreatedAt: "2026-12-14T10:00:00Z", dispatchedAt: "2026-12-14T10:00:01Z",
  leaseUntil: null, relookupUntil: null, relookupLeft: null, linkedSources: 0, deliveries: 0,
  balances: { before: null, after: null }, block: null,
};
const detail: ResolutionDetail = {
  job, outcome: null, eligibleActions: Object.keys(actionInfo), eligibleOrdinals: [1, 2],
  linkedSources: [],
  actions: [], lookupHistory: [],
};
const path = resolutionPath(job.jobId);

async function mount(current = () => detail, post = vi.fn<(body: unknown) => Promise<unknown>>().mockResolvedValue({})) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const request = vi.spyOn(api, "request").mockImplementation(async (url, options) => {
    if (url === path && options?.method === "POST") return post(options.body);
    if (url === path) return current();
    if (url.startsWith("/admin/procurement/resolutions?")) {
      return { items: [current().job], totals: { VND: job.heldMinor }, nextCursor: null };
    }
    throw new Error("Unexpected request " + url);
  });
  render(<QueryClientProvider client={client}><MemoryRouter><App><ProcurementResolutions /></App></MemoryRouter></QueryClientProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "Chi tiết" }));
  return { drawer: within(await screen.findByRole("dialog")), post, request, invalidate, client };
}

type Drawer = ReturnType<typeof within>;
const note = "Đã đối chiếu hồ sơ với nhà cung cấp.";
const reference = "BANK-42";

async function fill(drawer: Drawer, action: ResolutionAction, evidence = "Giao dịch") {
  fireEvent.click(await drawer.findByRole("button", { name: actionInfo[action].label }));
  fireEvent.change(drawer.getByLabelText("Ghi chú xử lý"), { target: { value: note } });
  fireEvent.change(drawer.getByLabelText("Tham chiếu bằng chứng"), { target: { value: reference } });
  if (action !== "NOT_CHARGED") {
    fireEvent.mouseDown(drawer.getByLabelText("Loại bằng chứng"));
    fireEvent.click(await screen.findByTitle(evidence));
  }
}

const submit = (drawer: Drawer) => fireEvent.click(drawer.getByRole("button", { name: "Xác nhận xử lý" }));
afterEach(() => {
  vi.restoreAllMocks();
  api.clear();
});

it("reuses the same requestId when retrying after a network error", async () => {
  const post = vi.fn<(body: unknown) => Promise<unknown>>()
    .mockRejectedValueOnce(new ApiError(0, "Mất kết nối.")).mockResolvedValueOnce({});
  const { drawer } = await mount(undefined, post);
  await fill(drawer, "RELOOKUP");
  submit(drawer);
  expect(await drawer.findByText("Mất kết nối.")).toBeTruthy();
  submit(drawer);
  await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
  expect(post.mock.calls[0][0]).toEqual(expect.objectContaining({ requestId: expect.stringMatching(/^[a-f0-9-]{36}$/) }));
  expect(post.mock.calls[1][0]).toEqual(post.mock.calls[0][0]);
});

it("keeps the requestId when the detail drawer is reopened after a lost response", async () => {
  let current = detail;
  const post = vi.fn<(body: unknown) => Promise<unknown>>()
    .mockRejectedValueOnce(new ApiError(0, "Mất kết nối.")).mockResolvedValueOnce({});
  const { drawer } = await mount(() => current, post);
  await fill(drawer, "RELOOKUP");
  submit(drawer);
  expect(await drawer.findByText("Mất kết nối.")).toBeTruthy();
  fireEvent.click(drawer.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  current = { ...detail, eligibleActions: [], eligibleOrdinals: [], job: { ...job, block: "RELOOKUP_ACTIVE" } };
  fireEvent.click(screen.getByRole("button", { name: "Chi tiết" }));
  const reopened = within(await screen.findByRole("dialog"));
  expect(await reopened.findAllByText("Đang tra lại đơn.")).toHaveLength(2);
  fireEvent.click(reopened.getByRole("button", { name: "Tra lại ngay" }));
  expect((reopened.getByLabelText("Ghi chú xử lý") as HTMLTextAreaElement).value).toBe(note);
  submit(reopened);
  await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
  expect(post.mock.calls[1][0]).toEqual(post.mock.calls[0][0]);
});

it("offers only GOODS_RECEIVED after a Source is linked even with an unconfirmed relookup", async () => {
  let current = detail;
  const post = vi.fn<(body: unknown) => Promise<unknown>>().mockRejectedValue(new ApiError(0, "Mất kết nối."));
  const { drawer, client } = await mount(() => current, post);
  await fill(drawer, "RELOOKUP");
  submit(drawer);
  expect(await drawer.findByText("Mất kết nối.")).toBeTruthy();

  current = { ...detail, job: { ...job, linkedSources: 1 }, eligibleActions: ["GOODS_RECEIVED"], eligibleOrdinals: [2],
    linkedSources: [{ ordinal: 1, sourceId: "source", name: "Nguồn đã nhập", linkedAt: job.dispatchedAt }] };
  await act(() => client.refetchQueries({ queryKey: [...resolutionKey, api.sessionRevision(), job.jobId] }));
  expect(await drawer.findByRole("link", { name: "Nguồn đã nhập" })).toBeTruthy();
  for (const action of ["RELOOKUP", "CHARGED_NO_GOODS", "NOT_CHARGED"] as const) {
    expect(drawer.queryByRole("button", { name: actionInfo[action].label })).toBeNull();
  }
  expect(drawer.queryByRole("button", { name: "Xác nhận xử lý" })).toBeNull();
  const received = drawer.getByRole("button", { name: actionInfo.GOODS_RECEIVED.label }) as HTMLButtonElement;
  expect(received.disabled).toBe(false);
});

it.each([
  ["leaseUntil", { leaseUntil: "2026-12-14T10:15:00Z" }, "Worker đang xử lý"],
  ["relookupUntil", { relookupUntil: "2026-12-14T10:15:00Z" }, "Đang tra lại đến 17:15"],
  ["block", { block: "LIVE_WORKER_LEASE" }, "Worker đang xử lý."],
] as const)("locks the open import drawer when refreshed detail sets %s", async (_, block, reason) => {
  let current = detail;
  const { drawer, client, request } = await mount(() => current);
  fireEvent.mouseDown(await drawer.findByLabelText("Mặt hàng đã nhận"));
  fireEvent.click(await screen.findByTitle("Mặt hàng #2"));
  fireEvent.click(drawer.getByRole("button", { name: "Nhập nguồn đã nhận" }));
  const dialogs = await screen.findAllByRole("dialog");
  const importer = within(dialogs[dialogs.length - 1]);
  const key = importer.getByLabelText("Khóa API nhận từ nhà cung cấp") as HTMLInputElement;
  const save = importer.getByRole("button", { name: "Kiểm tra và lưu nguồn" }) as HTMLButtonElement;
  fireEvent.change(key, { target: { value: "test-key" } });
  expect(save.disabled).toBe(false);

  current = { ...detail, job: { ...job, ...block } };
  await act(() => client.refetchQueries({ queryKey: [...resolutionKey, api.sessionRevision(), job.jobId] }));
  expect(await importer.findByText(reason)).toBeTruthy();
  expect(key.disabled).toBe(true);
  expect(save.disabled).toBe(true);
  fireEvent.click(save);
  expect(request.mock.calls.find(([url]) => url === "/admin/sources/validate-and-save")).toBeUndefined();
});

it("rejects a zero GOODS_RECEIVED charge with OTHER evidence", async () => {
  const { drawer, post } = await mount();
  await fill(drawer, "GOODS_RECEIVED", "Khác");
  expect(drawer.getByText(/Nếu số tiền thực bị trừ bằng 0/)).toBeTruthy();
  fireEvent.change(drawer.getByLabelText("Số tiền thực bị trừ"), { target: { value: "0" } });
  submit(drawer);
  expect(await drawer.findByText("Khi số tiền bằng 0, hãy chọn loại bằng chứng khác mục Khác.")).toBeTruthy();
  expect(post).not.toHaveBeenCalled();

  fireEvent.mouseDown(drawer.getByLabelText("Loại bằng chứng"));
  fireEvent.click(await screen.findByTitle("Giao dịch"));
  submit(drawer);
  await waitFor(() => expect(post).toHaveBeenCalledWith(expect.objectContaining({ chargeMinor: "0",
    evidence: { kind: "TRANSACTION", ref: reference },
  })));
});

it("blocks NOT_CHARGED without both the checkbox and equal balances", async () => {
  const { drawer, post } = await mount();
  await fill(drawer, "NOT_CHARGED");
  fireEvent.change(drawer.getByLabelText("Số dư trước"), { target: { value: "-50" } });
  fireEvent.change(drawer.getByLabelText("Số dư sau"), { target: { value: "-50" } });
  submit(drawer);
  expect(await drawer.findByText("Xác nhận đã đối chiếu số dư.")).toBeTruthy();
  expect(post).not.toHaveBeenCalled();

  fireEvent.click(drawer.getByRole("checkbox", { name: "Tôi đã đối chiếu số dư và xác nhận không bị trừ tiền" }));
  fireEvent.change(drawer.getByLabelText("Số dư sau"), { target: { value: "-49" } });
  submit(drawer);
  expect(await drawer.findByText("Số dư trước và số dư sau phải bằng nhau.")).toBeTruthy();
  expect(post).not.toHaveBeenCalled();

  fireEvent.change(drawer.getByLabelText("Số dư sau"), { target: { value: "-50" } });
  submit(drawer);
  await waitFor(() => expect(post).toHaveBeenCalledWith(expect.objectContaining({
    action: "NOT_CHARGED", confirmNoCharge: true, evidence: { kind: "BALANCE", ref: reference, beforeMinor: "-50", afterMinor: "-50" },
  })));
});

it("sends money as precise strings instead of converting to numbers", async () => {
  const { drawer, post, request, invalidate } = await mount();
  await fill(drawer, "GOODS_RECEIVED");
  fireEvent.change(drawer.getByLabelText("Số tiền thực bị trừ"), { target: { value: "9007199254740993" } });
  submit(drawer);
  await waitFor(() => expect(post).toHaveBeenCalledWith(expect.objectContaining({ chargeMinor: "9007199254740993" })));
  await waitFor(() => {
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["admin-sources", "procurement"] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["admin-sources", api.sessionRevision()] });
    expect(request.mock.calls.filter(([url, options]) => url === path && !options?.method)).toHaveLength(2);
    expect(request.mock.calls.filter(([url]) => url.startsWith("/admin/procurement/resolutions?"))).toHaveLength(2);
  });
});

it("keeps the typed note when a 409 reloads the detail into a read-only state", async () => {
  let current = detail;
  const post = vi.fn(async () => {
    current = { ...detail, eligibleActions: [], eligibleOrdinals: [], job: { ...job, block: "LIVE_WORKER_LEASE" } };
    throw new ApiError(409, "Đơn đã thay đổi.");
  });
  const { drawer, request } = await mount(() => current, post);
  await fill(drawer, "RELOOKUP");
  submit(drawer);
  expect(await drawer.findByText("Đơn đã thay đổi.")).toBeTruthy();
  expect(await drawer.findAllByText("Worker đang xử lý.")).toHaveLength(2);
  expect((drawer.getByLabelText("Ghi chú xử lý") as HTMLTextAreaElement).value).toBe(note);
  expect(request.mock.calls.filter(([url, options]) => url === path && !options?.method)).toHaveLength(2);
  expect(drawer.queryByRole("button", { name: "Tra lại ngay" })).toBeNull();
});

it("hides resolution action buttons while a relookup is active", async () => {
  const { drawer } = await mount(() => ({
    ...detail,
    eligibleActions: [],
    eligibleOrdinals: [],
    job: { ...job, block: "RELOOKUP_ACTIVE", relookupUntil: "2026-12-14T10:15:00Z", relookupLeft: 2 },
  }));
  expect(await drawer.findByText("Đang tra lại đến 17:15 (còn 2 lần)")).toBeTruthy();
  expect(drawer.getByText("Đang tra lại đơn.")).toBeTruthy();
  for (const { label } of Object.values(actionInfo)) {
    expect(drawer.queryByRole("button", { name: label })).toBeNull();
  }
});
