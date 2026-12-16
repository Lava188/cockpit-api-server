import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { api } from "../../api/client";
import { PilotBuyers, TelegramAlerts } from "./ProcurementTelegram";

const alerts = "/admin/procurement/alerts";
const pilot = "/admin/procurement/pilot-buyers";
const updatedAt = "2026-12-16T10:00:00Z";
const recipient = {
  id: "recipient-1", chatId: "7218651055", enabled: true, updatedAt,
  pendingCount: 0, failedCount: 0, lastDelivery: null, lastError: null,
};
const buyer = {
  id: "pilot-1", botId: "1001", buyerId: "1234567890", note: "Thử nghiệm",
  enabled: true, updatedAt, customer: "Khách thử nghiệm",
};

function mount(path: string, view: () => unknown, write: (options?: Parameters<typeof api.request>[1]) => unknown = () => ({})) {
  const request = vi.spyOn(api, "request").mockImplementation(async (url, options) => {
    if (url === path && !options?.method) return view();
    if (options?.method) return write(options);
    throw new Error("Unexpected fixture request " + url);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>{path === alerts ? <TelegramAlerts /> : <PilotBuyers />}</QueryClientProvider>);
  return request;
}

it("preserves Chat ID as a decimal string in the add request", async () => {
  const request = mount(alerts, () => ({ recipients: [], recent: [], sender: { state: "RUNNING" } }));
  fireEvent.click(await screen.findByRole("button", { name: "Thêm Chat ID" }));
  const dialog = await screen.findByRole("dialog", { name: "Thêm Chat ID" });
  expect(within(dialog).getByText("Mở bot của shop trên Telegram và bấm Start trước, nếu không bot không nhắn được.")).toBeTruthy();
  const chatId = "9007199254740993";
  fireEvent.change(within(dialog).getByLabelText("Chat ID"), { target: { value: chatId } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Lưu" }));
  await waitFor(() => expect(request).toHaveBeenCalledWith(`${alerts}/recipients`, {
    method: "POST", body: { chatId },
  }));
});

it("never shows a queued test alert as delivered, including a replay", async () => {
  let attempts = 0;
  const request = mount(alerts, () => ({
    recipients: [{ ...recipient, pendingCount: attempts ? 1 : 0 }],
    recent: attempts ? [{ id: "test-1", kind: "TEST", reason: null, status: "PENDING", createdAt: updatedAt, reference: null }] : [],
    sender: { state: "RUNNING" },
  }), () => ({ alertId: "test-1", status: "PENDING", replayed: ++attempts > 1 }));
  fireEvent.click(await screen.findByRole("button", { name: "Gửi thử" }));
  expect(await screen.findByText("Đã xếp hàng tin thử")).toBeTruthy();
  expect(await screen.findByText("Tin thử")).toBeTruthy();
  expect(screen.queryByText(/Đã gửi/)).toBeNull();
  expect(request).toHaveBeenCalledWith(`${alerts}/recipients/${recipient.id}/test`, { method: "POST", body: {} });
  await waitFor(() => expect((screen.getByRole("button", { name: "Gửi thử" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Gửi thử" }));
  expect(await screen.findByText("Đã xếp hàng tin thử (lặp lại trong 10 phút)")).toBeTruthy();
  expect(screen.queryByText(/Đã gửi/)).toBeNull();
});

it("revokes pilot access with enabled false and reloads the list", async () => {
  let enabled = true;
  const request = mount(pilot, () => ({ items: [{ ...buyer, enabled }] }), options => {
    enabled = (options?.body as { enabled: boolean }).enabled;
    // The row can only display Bật lại after the list is refreshed with the actual state.
    return buyer;
  });
  fireEvent.click(await screen.findByRole("button", { name: "Thu hồi quyền" }));
  expect(await screen.findByRole("button", { name: "Bật lại" })).toBeTruthy();
  expect(request).toHaveBeenCalledWith(`${pilot}/${buyer.id}`, { method: "PATCH", body: { enabled: false } });
  expect(request.mock.calls.filter(([path]) => path === pilot)).toHaveLength(2);
});

it("shows why the sender cannot send when the backend reports OFF", async () => {
  mount(alerts, () => ({
    recipients: [], sender: { state: "OFF" },
    recent: [{ id: "job-1", kind: "JOB", reason: "DAILY_CAP", status: "PENDING", createdAt: updatedAt, reference: null }],
  }));
  expect(await screen.findByText("Chưa gửi được: backend chưa bật bot Telegram")).toBeTruthy();
  expect(screen.getByText("Chạm hạn mức ngày")).toBeTruthy();
  expect(screen.queryByText("DAILY_CAP")).toBeNull();
});
