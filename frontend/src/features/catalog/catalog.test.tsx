import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";
import { DashboardApp } from "../../App";
import { api } from "../../api/client";
import { durationLabel, durationSeconds, validPrice } from "./terms";

const id = (value: number) => "00000000-0000-4000-8000-" + String(value).padStart(12, "0");
const time = "2026-12-02T00:00:00Z";
const meta = { created_at: time, updated_at: time, status: "ACTIVE", description: null };
const category = { ...meta, id: id(1), name: "Agent category", code: "AGENT" };
const product = { ...meta, id: id(2), name: "Agent product", code: "PRODUCT", category_id: category.id };
const tier = { ...meta, id: id(3), name: "Standard tier", code: "STANDARD", product_id: product.id, requirements: { requiredCapabilities: ["response.streaming"] } };
const model = { ...meta, id: id(4), product_id: product.id, public_model_id: "agent/model-v1", protocol: "OPENAI_RESPONSES" };
const plan = {
  ...meta, id: id(5), name: "Subscription package", code: "PACKAGE", product_id: product.id, service_tier_id: tier.id,
  duration_seconds: 86401, commercial_kind: "SUBSCRIPTION", current_version_id: null,
};
const version = {
  id: id(6), plan_id: plan.id, version: 1, price_amount: "9007199254740993", currency: "XTR",
  duration_seconds: plan.duration_seconds, publication_status: "PUBLISHED", created_at: time, published_at: time,
  tier_snapshot: tier, model_access_policy: "EXPLICIT_MODEL_RIGHTS", model_rights: [{ productModelId: model.id, publicModelId: model.public_model_id }],
};
const inheritedVersion = {
  ...version, id: id(7), version: 2, model_access_policy: "INHERIT_SOURCE", model_rights: [],
};
const productApi = "/admin/products/" + product.id;
const planApi = "/admin/plans/" + plan.id;
const planRoute = "/catalog/plans/" + plan.id;
type Call = { pathname: string; query: URLSearchParams; method: string; body: unknown };
let calls: Call[];
let inventory: number | "failed" | "not-applicable";
let publicationStatus: number;
let published: boolean;
let legacy: boolean;
let renamedProduct: string | undefined;

beforeEach(() => {
  calls = [];
  inventory = 0;
  publicationStatus = 201;
  published = false;
  legacy = false;
  renamedProduct = undefined;
  vi.stubGlobal("fetch", vi.fn(async (path: string, init: RequestInit) => {
    const { pathname, searchParams: query } = new URL(path, "http://localhost");
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ pathname, query, method, body });
    if (pathname === "/admin/auth/me")
      return Response.json({ id: id(20), login: "fixture", display_name: "Fixture administrator", role: "ADMIN" });
    if (pathname === planApi + "/versions" && method === "POST") {
      if (publicationStatus === 201) published = true;
      return Response.json(published ? inheritedVersion : {}, { status: publicationStatus });
    }
    if (method !== "GET") return Response.json({ id: id(7) }, { status: method === "POST" ? 201 : 200 });
    const page = (rows: unknown[]) => {
      const limit = Number(query.get("limit"));
      const offset = Number(query.get("offset"));
      return Response.json({ data: rows.slice(offset, offset + limit), limit, offset, total: rows.length });
    };
    switch (pathname) {
      case "/admin/categories":
        return page([
          ...Array.from({ length: 100 }, (_, i) => ({ ...category, id: id(100 + i), name: "Earlier category " + i, code: "EARLIER_" + i })),
          category,
        ]);
      case "/admin/categories/" + category.id: return Response.json(category);
      case "/admin/products": return page([{ ...product, name: renamedProduct ?? product.name }]);
      case productApi: return Response.json(product);
      case productApi + "/service-tiers": return page([tier]);
      case productApi + "/service-tiers/" + tier.id: return Response.json(tier);
      case productApi + "/plans": return page([plan]);
      case planApi: return Response.json({ ...plan, commercial_kind: legacy ? "LEGACY_CREDIT" : plan.commercial_kind });
      case planApi + "/versions": return page(published ? [inheritedVersion, { ...version, publication_status: "RETIRED" }] : [version]);
      case planApi + "/versions/" + inheritedVersion.id: return Response.json(inheritedVersion);
      case planApi + "/versions/" + version.id: return Response.json(version);
      case planApi + "/inventory":
        return inventory === "failed" ? Response.json({}, { status: 503 }) : Response.json({
          planId: plan.id, planVersionId: published ? inheritedVersion.id : null,
          stockQuantity: inventory === "not-applicable" ? 0 : inventory,
          stockScope: "PUBLIC", evaluatedAt: time, checkoutPolicyRevision: 1, holdSeconds: 120, purchaseEnabled: false,
          unavailableReason: inventory === "not-applicable" ? "CATALOG_NOT_FOR_NEW_SALE" : "COMMERCE_MAINTENANCE",
        });
      default: return Response.json({}, { status: 404 });
    }
  }));
  api.setSession({ token: "adm_catalog_fixture", tokenType: "Bearer", expiresAt: new Date(Date.now() + 60000).toISOString() });
});

afterEach(() => {
  api.clear();
  vi.unstubAllGlobals();
});

function mount(path: string) {
  return render(<MemoryRouter initialEntries={[path]}><DashboardApp /></MemoryRouter>);
}

function change(label: string, value: string, container: Pick<typeof screen, "getByLabelText"> = screen) {
  fireEvent.change(container.getByLabelText(label, { exact: true }), { target: { value } });
}

async function choose(label: string, optionName: string) {
  fireEvent.mouseDown(screen.getByLabelText(label, { exact: true }));
  const options = await screen.findAllByText(optionName, { exact: true });
  fireEvent.click(options.find(node => node.closest(".ant-select-item-option")) ?? options[0]);
}

it("loads later category options, preserves hierarchy and sends a scoped product create", async () => {
  mount("/catalog/products");
  await screen.findByText(product.name, { selector: "a" });
  fireEvent.click(screen.getByText("Create product"));
  const categoryField = await screen.findByLabelText("Category", { exact: true });
  const dialog = within(categoryField.closest<HTMLElement>('[role="dialog"]')!);
  change("Code", "NEW_PRODUCT", dialog);
  change("Name", "New product", dialog);
  const picker = dialog.getByLabelText("Category", { exact: true });
  fireEvent.mouseDown(picker);
  fireEvent.change(picker, { target: { value: category.name } });
  fireEvent.click(await screen.findByText("Agent category (AGENT)", { selector: ".ant-select-item-option-content" }));
  fireEvent.click(dialog.getByRole("button", { name: "Create product" }));
  await waitFor(() => expect(calls.find(call => call.method === "POST")?.body).toEqual({
    code: "NEW_PRODUCT", name: "New product", categoryId: category.id, description: null, status: "ACTIVE",
  }));
  expect(calls.some(call => call.pathname === "/admin/categories" && call.query.get("offset") === "100")).toBe(true);
  fireEvent.click(screen.getByText(product.name, { selector: "a" }));
  expect(await screen.findByRole("tab", { name: "General" })).toBeTruthy();
  expect(screen.queryByRole("tab", { name: "Models" })).toBeNull();
  fireEvent.click(screen.getByText("Service Tiers", { selector: '[role="tab"]' }));
  fireEvent.click(await screen.findByText(tier.name));
  const filtered = await screen.findByText("View plans for this tier", { selector: "a" });
  fireEvent.click(filtered);
  expect(await screen.findByText(plan.name, { selector: "a" })).toBeTruthy();
  expect(calls.some(call => call.pathname === productApi + "/plans" && call.query.get("serviceTierId") === tier.id)).toBe(true);
});

it("creates a plan using exact seconds and the selected service tier", async () => {
  mount(`/catalog/plans?productId=${product.id}&serviceTierId=${tier.id}`);
  fireEvent.click(await screen.findByRole("button", { name: "Create plan" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.queryByLabelText("Code")).toBeNull();
  expect(dialog.queryByLabelText("Name")).toBeNull();
  await choose("Duration unit", "Seconds");
  change("Duration", "86401", dialog);
  fireEvent.click(dialog.getByRole("button", { name: "Create plan" }));
  await waitFor(() => expect(calls.find(call => call.method === "POST")?.body).toEqual({
    code: expect.stringMatching(/^PLAN_[0-9A-F]{32}$/), name: "Standard tier - 1 day 1 second",
    serviceTierId: tier.id, durationSeconds: 86401,
  }));
});

it("shows historical model rights in a read-only version detail", async () => {
  mount(planRoute + "?versionId=" + version.id);
  const detail = within(await screen.findByRole("dialog", { name: "Plan version details" }));
  expect(await detail.findByText("Historical explicit rights")).toBeTruthy();
  expect(detail.getByText(model.public_model_id)).toBeTruthy();
  expect(detail.queryByRole("textbox")).toBeNull();
});

it("opens the General tab from a former Models deep link without Catalog model requests", async () => {
  mount(`/catalog/products/${product.id}?tab=models`);
  expect(await screen.findByRole("tab", { name: "General", selected: true })).toBeTruthy();
  expect(screen.queryByRole("tab", { name: "Models" })).toBeNull();
  expect(calls.some(call => call.pathname.includes("/models"))).toBe(false);
});

it("loads fresh Catalog data after a new administrator session replaces the current one", async () => {
  mount("/catalog/products");
  await screen.findByRole("link", { name: product.name });
  renamedProduct = "Product from the new session";
  act(() => api.setSession({
    token: "adm_second_catalog_fixture", tokenType: "Bearer", expiresAt: new Date(Date.now() + 60000).toISOString(),
  }));
  expect(await screen.findByRole("link", { name: renamedProduct })).toBeTruthy();
  expect(screen.queryByRole("link", { name: product.name })).toBeNull();
  expect(calls.filter(call => call.pathname === "/admin/products")).toHaveLength(2);
});

it("edits tier requirements alongside the supported mutable fields", async () => {
  mount(`/catalog/tiers?productId=${product.id}&tierId=${tier.id}`);
  fireEvent.click(await screen.findByText("Edit service tier", { selector: "button span" }));
  const policyInput = await screen.findByLabelText("Reset policy reference", { exact: true });
  const dialog = within(policyInput.closest<HTMLElement>('[role="dialog"]')!);
  change("Reset policy reference", "  fixture-reset-policy  ", dialog);
  fireEvent.click(dialog.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(calls.find(call => call.method === "PATCH")).toMatchObject({
    pathname: productApi + "/service-tiers/" + tier.id,
    body: {
      name: tier.name, status: "ACTIVE", description: null,
      requirements: { requiredCapabilities: ["response.streaming"], resetPolicyRef: "fixture-reset-policy" },
    },
  }));
  expect(calls.find(call => call.method === "PATCH")?.body).not.toHaveProperty("code");
});

it("reviews inherited access and exact XTR, retains a conflict and refreshes published history", async () => {
  publicationStatus = 409;
  mount(planRoute);
  fireEvent.click(await screen.findByRole("button", { name: "Publish new version" }));
  const dialog = within(await screen.findByRole("dialog"));
  change("Price amount (XTR)", version.price_amount, dialog);
  await waitFor(() => expect(dialog.getByRole("button", { name: "Review publication" })).not.toHaveProperty("disabled", true));
  expect(dialog.queryByRole("combobox")).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: "Review publication" }));
  expect(await dialog.findByRole("heading", { name: "Review publication" })).toBeTruthy();
  expect(dialog.getByText("9007199254740993 XTR")).toBeTruthy();
  expect(dialog.getByText("1 day 1 second")).toBeTruthy();
  expect(dialog.getByText(product.name)).toBeTruthy();
  expect(dialog.getByText(tier.name)).toBeTruthy();
  expect(dialog.getByText("Eligible models are inherited from the assigned Source.")).toBeTruthy();
  expect(calls.some(call => call.method === "POST")).toBe(false);
  fireEvent.click(dialog.getByRole("button", { name: "Publish version" }));
  expect(await dialog.findByText(/conflicts with an existing record/)).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Back to edit" }));
  expect(dialog.getByLabelText("Price amount (XTR)")).toHaveProperty("value", version.price_amount);
  publicationStatus = 201;
  fireEvent.click(dialog.getByRole("button", { name: "Review publication" }));
  fireEvent.click(await dialog.findByRole("button", { name: "Publish version" }));
  await waitFor(() => expect(calls.filter(call => call.pathname === planApi + "/versions" && call.method === "POST").map(call => call.body))
    .toEqual(Array.from({ length: 2 }, () => ({
      priceAmount: version.price_amount, currency: "XTR", durationSeconds: 86401, serviceTierId: tier.id,
    }))));
  const versionDrawer = within(await screen.findByRole("dialog", { name: "Plan version details" }));
  expect(await versionDrawer.findByText(tier.name, { exact: false })).toBeTruthy();
  expect(versionDrawer.getByText("Eligible models are inherited from the assigned Source.")).toBeTruthy();
  expect(calls.some(call => call.pathname.includes("/models"))).toBe(false);
  expect(versionDrawer.queryByRole("textbox")).toBeNull();
});

it.each([
  [0, "0 eligible allowance units"],
  [3, "3 eligible allowance units"],
  ["failed", "Inventory unavailable."],
  ["not-applicable", "Inventory is not applicable for new sales until the catalog is eligible."],
] as const)("displays the server inventory state for %s", async (state, label) => {
  inventory = state;
  mount(planRoute);
  expect(await screen.findByText(label, { exact: false })).toBeTruthy();
  expect(calls.every(call => call.method === "GET")).toBe(true);
  if (state === "failed") expect(screen.queryByText(/eligible allowance units/)).toBeNull();
});

it("does not request public stock or offer publication on historical Credit plans", async () => {
  legacy = true;
  mount(planRoute);
  expect(await screen.findByText(/Inventory is not applicable to historical Credit plans/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Publish new version" })).toBeNull();
  expect(calls.some(call => call.pathname.endsWith("/inventory"))).toBe(false);
});

it("checks duration bounds and exact XTR without floating point conversion", () => {
  expect(durationSeconds("3650", "days")).toBe(315360000);
  expect(durationSeconds("3651", "days")).toBeNull();
  expect(durationSeconds("0.5", "hours")).toBeNull();
  expect(durationLabel(90061)).toBe("1 day 1 hour 1 minute 1 second");
  expect(validPrice("9223372036854775807")).toBe(true);
  expect(validPrice("9223372036854775808")).toBe(false);
});
