import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api } from "../../api/client";
import { SePayAutoBuy } from "./SePayAutoBuy";

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><SePayAutoBuy /></QueryClientProvider>);
}
const choice = { offerId: "offer", accountId: "account", title: "Sky 24h", supplier: "Sky", account: "Chính", autoApprove: true };
const rule = { enabled: false, offerId: "offer", accountId: "account", maxCostVnd: "9000", dailyLimit: 3, maxOpen: 1 };

afterEach(() => vi.restoreAllMocks());

it("saves a plan's auto-buy rule with its limits", async () => {
  const requests = vi.spyOn(api, "request").mockResolvedValue({
    plans: [{ planVersionId: "plan", name: "Gói Một", version: 1, rule, choices: [choice] }], recent: [],
  });
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Cấu hình" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("switch", { name: "Bật tự mua" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Lưu" }));
  await waitFor(() => expect(requests).toHaveBeenCalledWith("/admin/sepay/autobuy", { method: "POST", body: {
    planVersionId: "plan", offerId: "offer", accountId: "account", enabled: true, maxCostVnd: 9000, dailyLimit: 3, maxOpen: 1,
  } }));
});

it("cannot be switched on for a supplier without automatic key approval", async () => {
  vi.spyOn(api, "request").mockResolvedValue({
    plans: [{ planVersionId: "plan", name: "Gói Một", version: 1, rule, choices: [{ ...choice, autoApprove: false }] }], recent: [],
  });
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Cấu hình" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("switch", { name: "Bật tự mua" }));
  expect(await within(dialog).findByText(/chưa bật “Tự duyệt key”/)).toBeTruthy();
  expect(within(dialog).getByRole("button", { name: "Lưu" }).closest("button")?.disabled).toBe(true);
});

it("shows why a paid order needs the Admin", async () => {
  vi.spyOn(api, "request").mockResolvedValue({
    plans: [], recent: [{ reference: "SE1", planName: "Gói Một", amountVnd: "15000", state: "failed", reason: "SUPPLIER_DID_NOT_SELL" }],
  });
  show();
  expect(await screen.findByText("Nguồn không bán (hết hàng hoặc thiếu số dư)")).toBeTruthy();
  expect(screen.getByText("Cần Admin xử lý")).toBeTruthy();
});
