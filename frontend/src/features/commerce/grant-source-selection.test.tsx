import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App } from "antd";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { api, ApiError } from "../../api/client";
import { GrantSubscription } from "./GrantSubscription";

const customer = { id: "customer", name: "Fixture customer", active: true, created_at: "", updated_at: "" };
const owned = { id: "owned", name: "Owned stock", origin: "MANUAL", verifiedValidUntil: "2026-12-20T00:00:00Z" };
const purchased = { id: "purchased", name: "Purchased stock", origin: "EXTERNAL_PURCHASED", verifiedValidUntil: "2026-12-25T00:00:00Z" };
const plan = { id: "plan", name: "Plan fixture", current_version_id: "version", service_tier_id: "tier" };

function fixture() {
  let ownedAvailable = true;
  const request = vi.spyOn(api, "request").mockImplementation(async (path, options) => {
    const { pathname, searchParams } = new URL(path, "http://fixture.invalid");
    const page = (data: unknown[]) => ({ data, limit: 20, offset: 0, total: data.length });
    switch (pathname) {
      case "/admin/categories": return page([{ id: "category", name: "Category fixture" }, { id: "other", name: "Other category" }]);
      case "/admin/products": return page([{ id: "product", name: "Product fixture" }]);
      case "/admin/products/product/service-tiers": return page([{ id: "tier", name: "Tier fixture" }]);
      case "/admin/products/product/plans": return page([plan]);
      case "/admin/plans/plan/versions/version":
        return { id: "version", version: 1, duration_seconds: 86400, price_amount: "60", currency: "XTR" };
      case "/admin/customers/customer/complimentary-subscription-grants/preflight": {
        const eligible = ownedAvailable ? [owned, purchased] : [purchased];
        const selectedSource = eligible.find(source => source.id === searchParams.get("selectedSourceId")) ?? null;
        const results = eligible.filter(source => source.name.toLowerCase().includes((searchParams.get("search") ?? "").toLowerCase()));
        const offset = searchParams.get("offset") === "20" ? 1 : 0;
        return {
          blockReason: null, gatewayMode: "commercial", automaticSourceName: eligible[0].name,
          selectedSource, hasMore: results.length > offset + 1,
          sources: searchParams.get("strategy") === "manual" ? results.slice(offset, offset + 1) : [],
        };
      }
      case "/admin/customers/customer/complimentary-subscription-grants": {
        const body = options?.body as { sourceId: string };
        if (body.sourceId === owned.id) {
          ownedAvailable = false;
          throw new ApiError(409, "Nguồn đã chọn đã được giữ chỗ. Hãy chọn nguồn đủ điều kiện khác.", "grant_selected_source_unavailable");
        }
        return { created: true, entitlementId: "ent", allocationId: "alloc", sourceName: purchased.name,
          startsAt: "2026-12-04T00:00:00Z", expiresAt: "2026-12-05T00:00:00Z", apiKey: "fixture-one-time-value" };
      }
      default: throw new Error("Unexpected fixture path");
    }
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><App><MemoryRouter>
    <GrantSubscription customer={customer} close={() => {}} refresh={() => {}} />
  </MemoryRouter></App></QueryClientProvider>);
  return { request, client, claimOwned: () => { ownedAvailable = false; } };
}

async function choose(label: string, name: string) {
  fireEvent.mouseDown(screen.getByLabelText(label, { exact: true }));
  fireEvent.click(await screen.findByText(name, { selector: ".ant-select-item-option-content" }));
}

async function choosePackage() {
  await choose("Danh mục", "Category fixture");
  await choose("Sản phẩm", "Product fixture");
  await choose("Cấp dịch vụ", "Tier fixture");
  await choose("Gói dịch vụ", "Plan fixture");
  await screen.findByText(/Giá niêm yết 60 XTR/);
  fireEvent.change(screen.getByLabelText("Lý do cấp"), { target: { value: "Customer trial" } });
  fireEvent.click(screen.getByRole("radio", { name: "Chọn nguồn thủ công" }));
}

afterEach(() => vi.restoreAllMocks());

it("pages and searches eligible Sources, then returns a claimed selection to the picker", async () => {
  const { request } = fixture();
  expect(screen.queryByLabelText("Nguồn đủ điều kiện")).toBeNull();
  await choosePackage();
  const review = screen.getByRole<HTMLButtonElement>("button", { name: "Xem lại trước khi cấp" });
  expect(review.disabled).toBe(true);
  fireEvent.click(await screen.findByRole("button", { name: "Trang nguồn sau" }));
  await choose("Nguồn đủ điều kiện", "Purchased stock · Mua từ nhà cung cấp");
  await screen.findByRole("heading", { name: "Nguồn đã chọn" });
  await waitFor(() => expect(review.disabled).toBe(false));
  const picker = screen.getByLabelText("Nguồn đủ điều kiện");
  fireEvent.change(picker, { target: { value: "no match" } });
  await screen.findByText("Không tìm thấy nguồn đủ điều kiện.");
  fireEvent.change(picker, { target: { value: "Owned" } });
  await choose("Nguồn đủ điều kiện", "Owned stock · Thủ công");
  await waitFor(() => expect(review.disabled).toBe(false));
  fireEvent.click(review);
  fireEvent.click(screen.getByRole("button", { name: "Cấp gói" }));
  await screen.findByText("Nguồn đã chọn đã được giữ chỗ. Hãy chọn nguồn đủ điều kiện khác.");
  expect(screen.queryByRole("heading", { name: "Nguồn đã chọn" })).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Xem lại trước khi cấp" }).disabled).toBe(true);
  await choose("Nguồn đủ điều kiện", "Purchased stock · Mua từ nhà cung cấp");
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Xem lại trước khi cấp" }).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Xem lại trước khi cấp" }));
  fireEvent.click(screen.getByRole("button", { name: "Cấp gói" }));
  await screen.findByText("Đã cấp gói đăng ký miễn phí");
  const submits = request.mock.calls.filter(([, options]) => options?.method === "POST")
    .map(([, options]) => options?.body as { sourceId: string; operationId: string; reason: string });
  expect(submits.map(body => body.sourceId)).toEqual([owned.id, purchased.id]);
  expect(submits[0].operationId).not.toBe(submits[1].operationId);
  expect(submits[1].reason).toBe("Customer trial");
}, 25_000);

it("clears an exact selection rejected by a refreshed preflight", async () => {
  const { client, claimOwned } = fixture();
  await choosePackage();
  await choose("Nguồn đủ điều kiện", "Owned stock · Thủ công");
  await screen.findByRole("heading", { name: "Nguồn đã chọn" });
  claimOwned();
  void client.invalidateQueries({ predicate: ({ queryKey }) => String(queryKey[2]).includes("/preflight?") });
  await screen.findByText("Nguồn đã chọn không còn đủ điều kiện. Hãy chọn nguồn đủ điều kiện khác.");
  expect(screen.queryByRole("heading", { name: "Nguồn đã chọn" })).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Xem lại trước khi cấp" }).disabled).toBe(true);
  await choose("Nguồn đủ điều kiện", "Purchased stock · Mua từ nhà cung cấp");
  await screen.findByRole("heading", { name: "Nguồn đã chọn" });
  await choose("Danh mục", "Other category");
  expect(screen.queryByRole("heading", { name: "Nguồn đã chọn" })).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Xem lại trước khi cấp" }).disabled).toBe(true);
}, 20_000);
