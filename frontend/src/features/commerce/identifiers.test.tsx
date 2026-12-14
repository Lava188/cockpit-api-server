import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "antd";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router";
import { api } from "../../api/client";
import { CustomerDetail } from "./Customers";
import { KeyDetail } from "./Keys";
import { OrderDetail, OrdersAndPayments, PaymentDetail } from "./Orders";
import { SubscriptionDetail } from "./Subscriptions";

const uuid = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const [customerId, entitlementId, keyId, sourceId, planId, versionId, allocationId, orderId, paymentId] =
  Array.from({ length: 9 }, (_, n) => uuid(n + 1));
const [assignmentId, productId, tierId, allowanceId] = [uuid(10), uuid(11), uuid(12), uuid(13)];
const now = "2026-12-03T00:00:00Z";
const allocation = {
  allocationId, customerId, orderId, paymentId, entitlementId, keyId, fulfilledAt: now, generation: 1,
  delivery: "ACKNOWLEDGED", sourceId, sourceName: "Fixture Source", sourceStatus: "ACTIVE", claimState: "ALLOCATED",
  sourceExpiresAt: null, assignmentEndedAt: null, allowanceId, assignmentId,
};

afterEach(() => vi.restoreAllMocks());

it("shows a Telegram Buyer without a Customer and exposes unresolved charge evidence", async () => {
  const checkout = { id: orderId, planName: "Test package", planVersionId: versionId, amount: "49", durationSeconds: 1200,
    customerId: null, sourceId, sourceName: "Fixture Source", orderStatus: "PAYMENT_RECONCILIATION",
    claimState: "QUARANTINED", invoiceState: "DISPATCH_UNCERTAIN", paymentState: "UNRESOLVED",
    requiresReview: true, paymentDeadline: now };
  const observation = { id: paymentId, chargeId: "synthetic-charge", environment: "test", botId: "319",
    disposition: "AMOUNT_MISMATCH", amount: "50", currency: "XTR", checkoutId: orderId,
    recordedAt: now, eventKey: "update:10" };
  const fulfilled = {
    ...checkout, id: uuid(20), customerId, customerName: "Test Customer", orderStatus: "FULFILLED", claimState: "ALLOCATED",
    requiresReview: false, paymentState: "VERIFIED_PAID", fulfillmentState: "FULFILLED", deliveryState: "TELEGRAM_ACCEPTED",
    subscriptionId: entitlementId, keyId, deliveryGeneration: 1, fulfillmentAttempts: 1, fulfilledAt: now,
  };
  vi.spyOn(api, "request").mockImplementation(async path => ({
    data: path.startsWith("/admin/telegram-commerce/checkouts?") ? [checkout, fulfilled]
      : path.startsWith("/admin/telegram-commerce/observations?") ? [observation] : [],
    limit: 20, offset: 0,
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><App><MemoryRouter initialEntries={["/orders?tab=telegram"]}>
    <OrdersAndPayments />
  </MemoryRouter></App></QueryClientProvider>);
  expect(await screen.findByText("Chưa liên kết người mua")).toBeTruthy();
  expect(screen.getByText("Cần đối soát")).toBeTruthy();
  expect(screen.getByText("Telegram đã tiếp nhận")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Xem khóa · lần cấp 1" }).getAttribute("href")).toBe(`/keys/${customerId}/${keyId}`);
  expect(screen.queryByRole("link", { name: "Chưa liên kết người mua" })).toBeNull();
  fireEvent.click(screen.getByText("Bằng chứng thanh toán", { exact: true }));
  expect(await screen.findByText("synthetic-charge")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Sao chép ID giao dịch Telegram" })).toBeTruthy();
});

it("schedules only an eligible Telegram checkout retry and displays safe notification metadata", async () => {
  const retryToken = uuid(50);
  const retry = `/admin/telegram-commerce/checkouts/${orderId}/retry-fulfillment`;
  const checkout = { id: orderId, planName: "Test package", planVersionId: versionId, amount: "1", durationSeconds: 1200,
    customerId, customerName: "Test Customer", sourceId, sourceName: "Fixture Source", orderStatus: "PAID_PENDING_FULFILLMENT",
    claimState: "QUARANTINED", invoiceState: "SENT", paymentState: "VERIFIED_PAID", requiresReview: true,
    paymentDeadline: now, reference: "0123456789ABCDEF0123", fulfillmentState: "NEEDS_ATTENTION", retryToken };
  const notification = { id: uuid(51), orderId, reference: checkout.reference, subscriptionId: entitlementId,
    kind: "RECOVERY_REQUIRED", environment: "test", state: "ACCEPTED", attempts: 1, dueAt: now, reason: null };
  const request = vi.spyOn(api, "request").mockImplementation(async path => {
    if (path === retry) return { scheduled:true };
    return { data: path.startsWith("/admin/telegram-commerce/notifications?") ? [notification] : [checkout], limit:20, offset:0 };
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><App><MemoryRouter initialEntries={["/orders?tab=telegram"]}>
    <OrdersAndPayments />
  </MemoryRouter></App></QueryClientProvider>);
  fireEvent.click(await screen.findByRole("button", { name:"Thử giao lại gói" }));
  expect(request.mock.calls.some(([path]) => path === retry)).toBe(false);
  fireEvent.click(await screen.findByRole("button", { name:"Lên lịch thử lại" }));
  await waitFor(() => expect(request).toHaveBeenCalledWith(retry,{ method:"POST", body:{ retryToken } }));
  fireEvent.click(screen.getByText("Thông báo",{ exact:true }));
  expect(await screen.findByText("Telegram đã tiếp nhận")).toBeTruthy();
  expect(screen.getByText("Lượt thử 1")).toBeTruthy();
  expect(screen.getByRole("button",{ name:"Sao chép Mã tham chiếu đơn khách hàng" })).toBeTruthy();
});

it("requires refund confirmation and queues a provider history recheck from the pilot view", async () => {
  const refund = `/admin/telegram-commerce/checkouts/${orderId}/refund`;
  const recheck = "/admin/telegram-commerce/history/recheck";
  const checkout = {
    id: orderId, planName: "Pilot package", planVersionId: versionId, amount: "1", durationSeconds: 1200,
    customerId, sourceId, sourceName: "Fixture Source", orderStatus: "FULFILLED", claimState: "ALLOCATED",
    invoiceState: "SENT", paymentState: "VERIFIED_PAID", paymentDeadline: now, environment: "prod",
  };
  let requestedAt: string | null = null;
  const request = vi.spyOn(api, "request").mockImplementation(async path => {
    if (path === refund) return {state:"REQUESTED"};
    if (path === recheck) {
      requestedAt = now;
      return {scheduled:true};
    }
    if (path === "/admin/telegram-commerce/pilot") return {
      polling:{state:"HEALTHY",controlledLive:false,lastPollAt:now,lastEvidenceAt:null},
      commercialGateway:true,intakeConfigured:false,
      pilot:{maxStars:"1",reserved:true,history:{state:"END_REACHED",nextOffset:0,checkedAt:now,requestedAt},
        verifiedRefundXtr:null,refundEvidenceCount:0},
    };
    return {data:[checkout],limit:20,offset:0};
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><App><MemoryRouter initialEntries={["/orders?tab=telegram"]}>
    <OrdersAndPayments />
  </MemoryRouter></App></QueryClientProvider>);
  fireEvent.click(await screen.findByRole("button",{name:"Yêu cầu hoàn Stars"}));
  expect(request.mock.calls.some(([path]) => path === refund)).toBe(false);
  fireEvent.click(await screen.findByRole("button",{name:"Yêu cầu hoàn tiền và thu hồi quyền"}));
  await waitFor(() => expect(request).toHaveBeenCalledWith(refund,
    {method:"POST",body:{confirmation:"REFUND_AND_REVOKE_ACCESS"}}));
  fireEvent.click(screen.getByText("Trạng thái thí điểm",{exact:true}));
  expect(await screen.findByText(/Tiếp nhận có kiểm soát đã tắt/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button",{name:"Kiểm tra lại lịch sử Stars"}));
  await waitFor(() => expect(request).toHaveBeenCalledWith(recheck,{method:"POST"}));
  expect((await screen.findByRole("button",{name:"Đang chờ kiểm tra lại lịch sử"})).hasAttribute("disabled")).toBe(true);
});

it.each([
  [`/customers/${customerId}`, [["ID khách hàng", customerId]]],
  [`/subscriptions/${customerId}/${entitlementId}`, [["ID quyền sử dụng", entitlementId], ["ID khách hàng", customerId],
    ["ID phiên bản gói", versionId], ["ID nguồn", sourceId], ["ID phân bổ", allocationId], ["ID khóa theo gói", keyId],
    ["ID đơn hàng", orderId], ["ID thanh toán", paymentId], ["ID hạn mức chuẩn", allowanceId]]],
  [`/keys/${customerId}/${keyId}`, [["ID khóa", keyId], ["ID khách hàng", customerId], ["ID quyền sử dụng ưu tiên", null]]],
  [`/orders/${orderId}`, [["ID đơn hàng", orderId], ["ID khách hàng", customerId], ["ID gói dịch vụ", planId], ["ID phiên bản gói", versionId],
    ["ID sản phẩm", productId], ["ID cấp dịch vụ", tierId], ["ID nguồn", sourceId], ["ID hạn mức chuẩn", allowanceId],
    ["ID phân bổ", allocationId], ["ID quyền sử dụng", entitlementId], ["ID khóa theo gói", keyId],
    ["ID thanh toán dùng để giao gói", paymentId], ["ID lượt gán", assignmentId]]],
  [`/orders/payments/${paymentId}`, [["ID thanh toán", paymentId], ["ID đơn hàng", orderId], ["ID phân bổ", allocationId]]],
] satisfies [string, [string, string | null][]][])("exposes only explicit business identifiers at %s", async (path, expected) => {
  const empty = { data: [], limit: 20, offset: 0 };
  vi.spyOn(api, "request").mockImplementation(async request => {
    const pathname = request.split("?")[0];
    switch (pathname) {
      case `/admin/customers/${customerId}`: return { id: customerId, name: "Fixture customer", active: true,
        lifecycle_condition: "ACTIVE", created_at: now, updated_at: now };
      case `/admin/customers/${customerId}/effective-access`: return { status: "BLOCKED", reason: "GATEWAY_OFF" };
      case `/admin/customers/${customerId}/entitlements/${entitlementId}`: return {
        id: entitlementId, client_id: customerId, plan_id: planId, plan_version_id: versionId, plan_name: "Fixture plan",
        version: 1, customer_name: "Fixture customer", customer_active: true, product_id: productId, product_name: "Fixture product",
        commercial_kind: "SUBSCRIPTION", lifecycle_condition: "ACTIVE", currency: "XTR", price_amount: "0", duration_seconds: 300,
        model_access_policy: "INHERIT_SOURCE", allocation, model_rights: [],
      };
      case `/admin/customers/${customerId}/api-keys`: return { ...empty, data: [{
        id: keyId, client_id: customerId, customer_name: "Fixture customer", customer_active: true, created_at: now,
        lifecycle_condition: "ACTIVE", policy_type: "UNIVERSAL", preferred_entitlement_id: null, auto_switch: true,
        package_key: false, live_gateway_policy_enforced: false, apiKey: "fixture-secret-should-not-render",
      }] };
      case `/admin/orders/${orderId}`: return {
        orderId, customerId, sourceId, planId, productId, tierId, allowanceId, planVersionId: versionId, planName: "Fixture plan", version: 1,
        claimState: "ALLOCATED", status: "FULFILLED", syntheticOnly: true, fulfillment: allocation,
        priceAmount: "0", currency: "XTR", durationSeconds: 300, createdAt: now,
      };
      case `/admin/orders/${orderId}/allocation`: return allocation;
      case `/admin/payments/${paymentId}`: return {
        orderId, paymentId, customerId, amount: "10", currency: "XTR", syntheticOnly: true,
        fulfillment: "FULFILLED", verificationMethod: "SYNTHETIC_FIXTURE",
      };
      default: return empty;
    }
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><App><MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/customers/:customerId" element={<CustomerDetail />} />
    <Route path="/subscriptions/:customerId/:subscriptionId" element={<SubscriptionDetail />} />
    <Route path="/keys/:customerId/:keyId" element={<KeyDetail />} />
    <Route path="/orders/:orderId" element={<OrderDetail />} />
    <Route path="/orders/payments/:paymentId" element={<PaymentDetail />} />
  </Routes></MemoryRouter></App></QueryClientProvider>);
  for (const [label, value] of expected) {
    const field = (await screen.findByText(label, { selector: ".ant-descriptions-item-label > span" })).closest("tr")!;
    if (value) {
      expect(await within(field).findByText(value, { selector: "code" })).toBeTruthy();
      expect(screen.getByRole("button", { name: `Sao chép ${label}` })).toBe(within(field).getByRole("button", { name: `Sao chép ${label}` }));
    } else {
      expect(within(field).getByText("Chưa ghi nhận")).toBeTruthy();
      expect(within(field).queryByRole("button")).toBeNull();
    }
  }
  if (path === `/orders/payments/${paymentId}`) {
    expect(screen.getAllByText(paymentId, { selector: "code" })).toHaveLength(1);
  }
  if (path === `/customers/${customerId}`) {
    const first = screen.getByText("ID khách hàng", { selector: ".ant-descriptions-item-label > span" });
    expect(Array.from(first.closest("table")!.querySelectorAll(".ant-descriptions-item-label"), node => node.textContent))
      .toEqual(["ID khách hàng", "Trạng thái", "Quyền truy cập tài khoản", "Ngày tạo", "Cập nhật lần cuối"]);
  }
  expect(screen.queryByText("Chi tiết kỹ thuật", { selector: "summary" })).toBeNull();
  expect(screen.queryByText("fixture-secret-should-not-render")).toBeNull();
});
