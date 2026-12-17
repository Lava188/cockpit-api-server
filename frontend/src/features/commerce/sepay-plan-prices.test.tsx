import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api, ApiError } from "../../api/client";
import { SePayPlanPrices } from "./SePayPlanPrices";

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><SePayPlanPrices /></QueryClientProvider>);
}

afterEach(() => vi.restoreAllMocks());

it("edits the selected plan price and sale status", async () => {
  const plans = [
    { planVersionId: "first", name: "Gói Một", version: 1, durationSeconds: 86400, priceVnd: 40000, enabled: true },
    { planVersionId: "second", name: "Gói Hai", version: 2, durationSeconds: 172800, priceVnd: null, enabled: false },
  ];
  const requests = vi.spyOn(api, "request").mockImplementation(async (path, options) => {
    if (options?.method === "POST") {
      expect(path).toBe("/admin/sepay/plan-prices/second");
      Object.assign(plans[1], options.body);
    }
    return { plans: plans.map(plan => ({ ...plan })), webEnabled: true };
  });
  show();

  expect(await screen.findByRole("heading", { name: "Gói đang bán trên web" })).toBeTruthy();
  expect(await screen.findByText(/40\.000/)).toBeTruthy();
  const second = screen.getByRole("row", { name: /Gói Hai/ });
  expect(within(second).getByText("Chưa đặt giá")).toBeTruthy();
  fireEvent.click(within(second).getByRole("button", { name: "Sửa" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Lưu" }));
  expect(await within(dialog).findByText("Nhập số nguyên từ 1.000 đến 100.000.000 đồng.")).toBeTruthy();
  expect(requests.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(0);
  fireEvent.change(within(dialog).getByLabelText("Giá bán (VND)"), { target: { value: "55000" } });
  fireEvent.click(within(dialog).getByRole("switch", { name: "Mở bán" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Lưu" }));

  await waitFor(() => expect(requests).toHaveBeenCalledWith("/admin/sepay/plan-prices/second", {
    method: "POST", body: { priceVnd: 55000, enabled: true },
  }));
  expect(await within(second).findByText(/55\.000/)).toBeTruthy();
  expect(within(second).getByText("Bật")).toBeTruthy();
});

it("reports when the shop settings cannot be loaded", async () => {
  vi.spyOn(api, "request").mockRejectedValue(new ApiError(503, "Service unavailable"));
  show();
  expect(await screen.findByRole("button", { name: "Thử lại" })).toBeTruthy();
  expect(screen.queryByText("Chưa có phiên bản gói đã công bố.")).toBeNull();
});
