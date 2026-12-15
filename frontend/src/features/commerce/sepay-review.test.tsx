import { afterEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "antd";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { api } from "../../api/client";
import { SePayReview } from "./SePayReview";

const transfer = (revision: number) => ({
  account: "fixture-account", transactionId: "fixture-transfer", amountVnd: "129000", status: "refund_pending",
  refundClaimedByMe: true, refundClaimedBy: "fixture-admin", refundPaidVnd: "9000",
  refundPayouts: [{ reference: "FT-TYPO", amountVnd: "9000", revision }],
});

function review(revision: number) {
  return {
    orders: [], transfers: [transfer(revision)], refunds: [],
    summary: { attention: 0, openOrders: 0, refundPending: 1, refundPendingVnd: "120000", refunded: 0, refundedVnd: "0",
      refundedMatches: 0, pageSize: 50 },
  };
}

type State = { revision: number; voids?: Record<string, number> };

function show(state: State, reply: object = { status: "refund_pending" }) {
  const posts: { path: string; body: unknown }[] = [];
  vi.spyOn(api, "request").mockImplementation(async (path, options) => {
    if (options?.method === "POST") {
      posts.push({ path, body: options.body });
      return reply;
    }
    if (path.startsWith("/admin/sepay/payouts?")) {
      const reference = new URLSearchParams(path.split("?")[1]).get("reference");
      const voids = state.voids ?? { "FT-MOVED": 3 };
      return reference && reference in voids
        ? { status: "ok", reference, revision: voids[reference], transactionId: "fixture-other", amountVnd: "0", voided: true }
        : { status: "not_found" };
    }
    return review(state.revision);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><App><MemoryRouter><SePayReview /></MemoryRouter></App></QueryClientProvider>);
  return { client, posts };
}

async function openRefunding() {
  fireEvent.click(await screen.findByText("Đang hoàn tiền (1)"));
  return screen.findByRole("button", { name: "Sửa lần hoàn" });
}

afterEach(() => vi.restoreAllMocks());

/** Waits until the drawer has looked up this exact reference and applied the answer. */
async function lookedUp(reference: string) {
  await waitFor(() => expect(vi.mocked(api.request).mock.calls.some(([path]) => path.includes(`reference=${reference}`))).toBe(true));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}

async function openConfirm() {
  await openRefunding();
  fireEvent.click(screen.getByRole("button", { name: "Xác nhận đã hoàn tiền" }));
  const drawer = await screen.findByRole("dialog");
  fireEvent.change(within(drawer).getByLabelText("Số tiền của lần chuyển hoàn này (VND)"), { target: { value: "120000" } });
  return drawer;
}

it("corrects the payout revision chosen, even when a refetch brings a newer one", async () => {
  const state = { revision: 0 };
  const { client, posts } = show(state);
  fireEvent.click(await openRefunding());
  const drawer = await screen.findByRole("dialog");
  fireEvent.mouseDown(within(drawer).getByRole("combobox"));
  fireEvent.click(await screen.findByTitle("FT-TYPO · 9.000 ₫"));
  fireEvent.change(within(drawer).getByLabelText("Số tiền đúng (VND)"), { target: { value: "90000" } });
  // Another admin corrects the same payout meanwhile; the open drawer must not silently target the new revision.
  state.revision = 1;
  await client.invalidateQueries();
  await waitFor(() => expect(vi.mocked(api.request).mock.calls.filter(([, options]) => !options?.method).length).toBeGreaterThan(1));
  fireEvent.click(within(drawer).getByRole("button", { name: "Sửa số tiền một lần hoàn" }));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toEqual({ path: "/admin/sepay/transfers/refund-correct", body: {
    account: "fixture-account", transactionId: "fixture-transfer", providerReference: "FT-TYPO", refundedVnd: "90000",
    expectedRevision: 0,
  } });
}, 20_000);

it("records a reference voided on another transfer by naming that void", async () => {
  const { posts } = show({ revision: 0 });
  await openRefunding();
  fireEvent.click(screen.getByRole("button", { name: "Xác nhận đã hoàn tiền" }));
  const drawer = await screen.findByRole("dialog");
  fireEvent.change(within(drawer).getByLabelText("Số tiền của lần chuyển hoàn này (VND)"), { target: { value: "120000" } });
  fireEvent.change(within(drawer).getByLabelText("Mã tham chiếu giao dịch hoàn tiền"), { target: { value: "FT-MOVED" } });
  expect(await within(drawer).findByText(/ghi nhầm cho giao dịch fixture-other/)).toBeTruthy();
  fireEvent.click(within(drawer).getByRole("button", { name: "Ghi nhận khoản đã hoàn" }));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0].body).toEqual({ account: "fixture-account", transactionId: "fixture-transfer", providerReference: "FT-MOVED",
    refundedVnd: "120000", expectedRevision: 3 });
}, 20_000);

it("reports what the server recorded, so a replayed confirmation never claims a full refund", async () => {
  // The first attempt committed but its response was lost; the replay returns the unchanged pending result.
  const { posts } = show({ revision: 0 }, { status: "refund_pending", amountVnd: 129000, refundPaidVnd: "9000" });
  await openRefunding();
  fireEvent.click(screen.getByRole("button", { name: "Xác nhận đã hoàn tiền" }));
  const drawer = await screen.findByRole("dialog");
  fireEvent.change(within(drawer).getByLabelText("Số tiền của lần chuyển hoàn này (VND)"), { target: { value: "120000" } });
  fireEvent.change(within(drawer).getByLabelText("Mã tham chiếu giao dịch hoàn tiền"), { target: { value: "FT-SAME" } });
  await lookedUp("FT-SAME");
  fireEvent.click(within(drawer).getByRole("button", { name: "Ghi nhận khoản đã hoàn" }));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0].body).not.toHaveProperty("expectedRevision");
  expect(await screen.findByText("Đã ghi nhận. Còn 120.000 ₫ cần hoàn.")).toBeTruthy();
  expect(screen.queryByText("Đã hoàn đủ. Khách sẽ được báo.")).toBeNull();
}, 20_000);

it("does not move the pinned void when a refetch reports a newer one", async () => {
  const state: State = { revision: 0, voids: { "FT-MOVED": 3 } };
  const { client, posts } = show(state);
  const drawer = await openConfirm();
  fireEvent.change(within(drawer).getByLabelText("Mã tham chiếu giao dịch hoàn tiền"), { target: { value: "FT-MOVED" } });
  expect(await within(drawer).findByText(/ghi nhầm cho giao dịch fixture-other/)).toBeTruthy();
  // Another admin takes the reference over and voids it again while this drawer stays open.
  state.voids = { "FT-MOVED": 5 };
  await act(async () => { await client.invalidateQueries(); });
  expect(await within(drawer).findByText("Mã này vừa thay đổi trên hệ thống.")).toBeTruthy();
  fireEvent.click(within(drawer).getByRole("button", { name: "Ghi nhận khoản đã hoàn" }));
  expect(await within(drawer).findByText("Mã này vừa thay đổi trên hệ thống. Bấm \"Kiểm tra lại\" để xem thông tin mới.")).toBeTruthy();
  expect(posts).toHaveLength(0);
  // Re-checking accepts the new void deliberately.
  fireEvent.click(within(drawer).getByRole("button", { name: "Kiểm tra lại" }));
  await waitFor(() => expect(within(drawer).queryByText("Mã này vừa thay đổi trên hệ thống.")).toBeNull());
  await within(drawer).findByText(/ghi nhầm cho giao dịch fixture-other/);
  fireEvent.click(within(drawer).getByRole("button", { name: "Ghi nhận khoản đã hoàn" }));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0].body).toMatchObject({ providerReference: "FT-MOVED", expectedRevision: 5 });
}, 20_000);

it("never sends one reference's revision with another reference", async () => {
  const { posts } = show({ revision: 0, voids: { "FT-MOVED": 3, "FT-OTHER": 7 } });
  const drawer = await openConfirm();
  fireEvent.change(within(drawer).getByLabelText("Mã tham chiếu giao dịch hoàn tiền"), { target: { value: "FT-MOVED" } });
  await within(drawer).findByText(/ghi nhầm cho giao dịch fixture-other/);
  // Edited and submitted before the new reference is looked up: blocked, not sent with revision 3.
  fireEvent.change(within(drawer).getByLabelText("Mã tham chiếu giao dịch hoàn tiền"), { target: { value: "FT-OTHER" } });
  fireEvent.click(within(drawer).getByRole("button", { name: "Ghi nhận khoản đã hoàn" }));
  expect(await within(drawer).findByText("Đang kiểm tra mã tham chiếu, bấm lại sau giây lát.")).toBeTruthy();
  expect(posts).toHaveLength(0);
  await lookedUp("FT-OTHER");
  fireEvent.click(within(drawer).getByRole("button", { name: "Ghi nhận khoản đã hoàn" }));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0].body).toMatchObject({ providerReference: "FT-OTHER", expectedRevision: 7 });
}, 20_000);
