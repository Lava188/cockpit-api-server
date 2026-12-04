import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App } from "antd";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { ApiError, api } from "../../api/client";
import { SourceDetail } from "./Inventory";

const uuid = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const [sourceId, customerId, allocationId, subscriptionId, keyId, orderId, planId, planVersionId, productId] =
  Array.from({ length: 9 }, (_, n) => uuid(n + 1));
const sourcePath = `/admin/sources/${sourceId}`;
const allocationPath = `${sourcePath}/allocations?limit=20&offset=0`;
const startsAt = "2026-12-03T12:00:00Z";
const expiresAt = "2026-12-03T12:10:00Z";
const active = {
  allocationId, allocationState: "FULFILLED", fulfilledAt: startsAt, assignmentEndedAt: null,
  internalGrant: true, syntheticOnly: false, customerId, customerName: "Fixture customer",
  subscriptionId, subscriptionLifecycle: "ACTIVE", startsAt, expiresAt, orderId,
  productId, productName: "Fixture product", serviceTierName: "Fixture tier",
  planId, planName: "Fixture plan", planVersionId, version: 2,
  keyId, keyLifecycle: "ACTIVE", accessBlocker: null, apiKey: "fixture-key-should-not-display",
};

type AllocationFixture = Omit<typeof active, "assignmentEndedAt" | "accessBlocker"> & {
  assignmentEndedAt: string | null;
  accessBlocker: string | null;
};

function mount(rows: AllocationFixture[] | Error, assignment = "CURRENTLY_ASSIGNED", tab = "allocation", gatewayExecutionOff = false) {
  const assigned = assignment === "CURRENTLY_ASSIGNED";
  const request = vi.spyOn(api, "request").mockImplementation(async path => {
    if (path === sourcePath) return {
      id: sourceId, name: "Fixture Source", status: "ACTIVE", source_type: "MANUAL",
      allocation_state: assignment, customer_id: assigned ? customerId : null,
      customer_name: assigned ? active.customerName : null,
      inventory: { allowanceId: null, claim: null, discovery: { status: "NEVER_DISCOVERED", models: null } },
    };
    if (path === allocationPath) {
      if (rows instanceof Error) throw rows;
      return { data: rows, total: rows.length, limit: 20, offset: 0, gatewayExecutionOff };
    }
    if (path.startsWith(`/admin/customers/${customerId}/effective-access?subscriptionId=`) && !(rows instanceof Error)) {
      const row = rows.find(candidate => path.endsWith(candidate.subscriptionId));
      if (row?.keyLifecycle === "REVOKED") return { status: "BLOCKED", reason: "KEY_REVOKED" };
      if (row?.keyLifecycle === "EXPIRED") return { status: "BLOCKED", reason: "KEY_EXPIRED" };
      if (gatewayExecutionOff) return { status: "BLOCKED", reason: "GATEWAY_OFF" };
      if (row) return { status: "CONDITIONAL", reason: "REQUEST_CHECK_REQUIRED" };
    }
    throw new Error("Unexpected fixture request");
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={queryClient}><App><MemoryRouter initialEntries={[`/sources/${sourceId}?tab=${tab}`]}>
    <Routes><Route path="/sources/:sourceId" element={<SourceDetail />} /></Routes>
  </MemoryRouter></App></QueryClientProvider>);
  return request;
}

afterEach(() => vi.restoreAllMocks());

it("keeps an unallocated Source and unresolved commercial allowance separate", async () => {
  const request = mount([], "NEVER_ASSIGNED", "models");
  await screen.findByRole("button", { name: "Fetch Models" });
  expect(request.mock.calls.some(([path]) => path.includes("/allocations"))).toBe(false);
  fireEvent.click(screen.getByRole("tab", { name: "Allocation" }));
  expect(await screen.findByText("No dedicated allocation has been recorded for this Source.")).toBeTruthy();
  expect(screen.getByText("Never assigned")).toBeTruthy();
  expect(screen.getByText("Identity unresolved")).toBeTruthy();
  expect(screen.getByText("No commercial allowance claim recorded")).toBeTruthy();
});

it("shows the internal allocation, links and exact copyable IDs despite unresolved identity", async () => {
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const writeText = vi.fn(async (_value: string) => {});
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  try {
    mount([active]);
    expect(await screen.findByText("Internal Grant")).toBeTruthy();
    for (const [name, id] of [["Allocation", allocationId], ["Subscription", subscriptionId],
      ["Plan Version", planVersionId], ["Order", orderId], ["API Key", keyId]]) {
      expect(screen.getByText(id, { selector: "code" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: `Copy ${name} ID` }));
      await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(id));
    }
    expect(screen.getByText("Currently assigned")).toBeTruthy();
    expect(await screen.findByText("Conditional · Subject to Gateway admission for each request")).toBeTruthy();
    expect(screen.getByText("Identity unresolved")).toBeTruthy();
    expect(screen.getByRole("link", { name: "View subscription" }).getAttribute("href"))
      .toBe(`/subscriptions/${customerId}/${subscriptionId}`);
    expect(screen.getByRole("link", { name: "View order" }).getAttribute("href")).toBe(`/orders/${orderId}`);
    expect(screen.getByText("Fixture tier")).toBeTruthy();
    expect(screen.queryByText(active.apiKey)).toBeNull();
  } finally {
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("shows revoked and expired allocations independently of the current Source assignment", async () => {
  const historicalId = uuid(11);
  mount([
    { ...active, subscriptionLifecycle: "REVOKED", keyLifecycle: "REVOKED", accessBlocker: "SUBSCRIPTION_INACTIVE" },
    { ...active, allocationId: historicalId, subscriptionId: uuid(12), orderId: uuid(13), keyId: uuid(14),
      subscriptionLifecycle: "EXPIRED", keyLifecycle: "EXPIRED", assignmentEndedAt: expiresAt,
      accessBlocker: "SUBSCRIPTION_INACTIVE" },
  ]);
  const revoked = within((await screen.findByText(allocationId, { selector: "code" })).closest("table")!);
  const expired = within(screen.getByText(historicalId, { selector: "code" }).closest("table")!);
  expect(revoked.getAllByText("Revoked")).toHaveLength(2);
  expect(revoked.getByText("Current assignment")).toBeTruthy();
  expect(await revoked.findByText("Blocked · API key revoked")).toBeTruthy();
  expect(expired.getAllByText("Expired")).toHaveLength(2);
  expect(expired.getByText(/^Ended /)).toBeTruthy();
  expect(await expired.findByText("Blocked · API key expired")).toBeTruthy();
  expect(screen.getByText("Currently assigned")).toBeTruthy();
});

it("reports an unavailable allocation read separately from a known assignment", async () => {
  mount(new ApiError(503, "Allocation read unavailable"));
  expect(await screen.findByText("Allocation read unavailable")).toBeTruthy();
  expect(screen.getByText("Currently assigned")).toBeTruthy();
  expect(screen.queryByText("No dedicated allocation has been recorded for this Source.")).toBeNull();
});

it("shows that maintenance blocks access even with an active Subscription and key", async () => {
  mount([active], "CURRENTLY_ASSIGNED", "allocation", true);
  expect(await screen.findByText("Blocked · Gateway execution off")).toBeTruthy();
  expect(screen.getAllByText("Active")).toHaveLength(2);
});
