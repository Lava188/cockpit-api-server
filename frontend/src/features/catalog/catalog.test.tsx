import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router";
import { DashboardApp } from "../../App";
import { api, ApiError } from "../../api/client";
import { SourceActionError } from "../sources/Lifecycle";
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
const newPlanId = id(8), newVersionId = id(9);
const newPlanApi = "/admin/plans/" + newPlanId;
let savedPlan: { id: string; code: string; name: string; duration_seconds: number } | undefined;
let savedVersion: typeof inheritedVersion | undefined;
let createStatus: "success" | "lost" | "committed-but-lost";
let initialStatus: "success" | "rejected" | "committed-but-lost";
type Call = { pathname: string; query: URLSearchParams; method: string; body: unknown };
let calls: Call[];
let inventory: number | "failed" | "not-applicable";
let publicationStatus: number;
let published: boolean;
let legacy: boolean;
let renamedProduct: string | undefined;
const sourcePath = "/admin/sources/" + id(12);
const sourceName = "Purchased inventory fixture";
const baseUrl = "https://fixture.invalid/provider/v1";
let discovery: { status: string; observedAt: string | null; successAt: string | null; modelCount: number | null; models: string[] | null };
let failRefresh: boolean;
let lifecycleBlocker: string | null;
let lifecycleStatus: string;
let failEnable: boolean;

beforeEach(() => {
  calls = [];
  inventory = 0;
  publicationStatus = 201;
  published = false;
  legacy = false;
  renamedProduct = undefined;
  savedPlan = undefined;
  savedVersion = undefined;
  createStatus = "success";
  initialStatus = "success";
  discovery = { status: "NEVER_DISCOVERED", observedAt: null, successAt: null, modelCount: null, models: null };
  failRefresh = false;
  lifecycleBlocker = null;
  lifecycleStatus = "ACTIVE";
  failEnable = false;
  vi.stubGlobal("fetch", vi.fn(async (path: string, init: RequestInit) => {
    const { pathname, searchParams: query } = new URL(path, "http://localhost");
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ pathname, query, method, body });
    if (pathname === "/admin/auth/me")
      return Response.json({ id: id(20), login: "fixture", display_name: "Fixture administrator", role: "ADMIN" });
    if (pathname === "/admin/sources/validate-and-save" && method === "POST") {
      if (!body.validationModel) return Response.json({ status: "MODEL_SELECTION_REQUIRED", models: ["Vendor/Native-v1", "Other/Model"] });
      discovery = { status: "SUCCESS", observedAt: time, successAt: time, modelCount: 2, models: ["Vendor/Native-v1", "Other/Model"] };
      return Response.json({ status: "SAVED", id: id(12) });
    }
    if (pathname === sourcePath + "/discovery" && method === "POST") {
      discovery = { status: failRefresh ? "INVALID_MODEL_LIST" : "SUCCESS", observedAt: time, successAt: time,
        modelCount: 1, models: ["Vendor/Native-v1"] };
      return Response.json({ ...discovery, ...(failRefresh && { diagnosticCode: "source_models_too_large" }) });
    }
    if (pathname === sourcePath + "/enable" && method === "POST") {
      if (failEnable) return Response.json({ error: { code: "source_response_failed" } }, { status: 422 });
      lifecycleStatus = "ACTIVE";
      return Response.json({ id: id(12), status: "SAVED" });
    }
    if (pathname === productApi + "/plans" && method === "POST") {
      if (createStatus !== "lost") savedPlan = { ...plan, id: newPlanId, name: body.name, code: body.code, duration_seconds: body.durationSeconds };
      if (createStatus !== "success") throw new Error("Connection lost");
      return Response.json(savedPlan, { status: 201 });
    }
    if (pathname === newPlanApi + "/versions" && method === "POST") {
      if (initialStatus === "rejected") return Response.json({}, { status: 409 });
      savedVersion = { ...inheritedVersion, id: newVersionId, plan_id: newPlanId, version: 1,
        price_amount: body.priceAmount, duration_seconds: body.durationSeconds };
      if (initialStatus === "committed-but-lost") throw new Error("Connection lost");
      return Response.json(savedVersion, { status: 201 });
    }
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
    const source = { id: id(12), name: sourceName, base_url: baseUrl, source_type: "EXTERNAL_PURCHASED", status: lifecycleStatus,
      expires_at: null, allocation_state: "NEVER_ASSIGNED", customer_name: null, inventory: {
        productId: product.id, productName: product.name, tierId: tier.id, tierName: tier.name, supplierReference: "Invoice fixture",
        profileId: null, allowanceId: null, reviewRequired: false, internalOnly: false, publicEligible: false, claim: null, discovery,
      } };
    switch (pathname) {
      case "/admin/sources": return page(query.has("name") ? [] : [source]);
      case "/admin/sources/approved-endpoints": return Response.json({ data: [{ baseUrl }] });
      case sourcePath: return Response.json(source);
      case sourcePath + "/lifecycle": return Response.json({ version:"831:"+id(12),editBlocker:lifecycleBlocker,
        connectionBlocker:lifecycleBlocker,enableBlocker:lifecycleBlocker,deleteBlocker:lifecycleBlocker });
      case sourcePath + "/profiles": return Response.json({ identity: { credentialRevisionId: id(13), allowanceId: null, currentProfileId: null, reviewRequired: true }, data: [], limit: 20, offset: 0 });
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
      case productApi + "/plans": return page(query.has("code")
        ? [plan, savedPlan].filter(row => row?.code === query.get("code")) : savedPlan ? [savedPlan, plan] : [plan]);
      case newPlanApi: return Response.json({ ...savedPlan, published_version_id: savedVersion?.id ?? null, current_version_id: null });
      case newPlanApi + "/versions": return page(savedVersion ? [savedVersion] : []);
      case newPlanApi + "/versions/" + newVersionId: return Response.json(savedVersion);
      case newPlanApi + "/inventory": return Response.json({ planId: newPlanId, planVersionId: null, stockQuantity: 0,
        stockScope: "PUBLIC", evaluatedAt: time, purchaseEnabled: false, unavailableReason: "CATALOG_NOT_FOR_NEW_SALE" });
      case planApi: return Response.json({ ...plan, published_version_id: published ? inheritedVersion.id : version.id, commercial_kind: legacy ? "LEGACY_CREDIT" : plan.commercial_kind });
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

it("links a duplicate credential conflict to the existing Source", async () => {
  const close=vi.fn();
  const existing={ id:id(12), name:sourceName, status:"DISABLED", canEnable:true };
  render(<MemoryRouter><Routes>
    <Route path="/" element={<SourceActionError error={new ApiError(409,"Conflict","source_already_imported",existing)} close={close} />} />
    <Route path="/sources/:sourceId" element={<h1>Existing Source record</h1>} />
  </Routes></MemoryRouter>);
  fireEvent.click(screen.getByRole("link",{name:"View existing Source"}));
  expect(await screen.findByRole("heading",{name:"Existing Source record"})).toBeTruthy();
  expect(close).toHaveBeenCalledOnce();
});

it("shows lifecycle blockers and saves descriptive edits to a protected Source",async()=>{
  lifecycleBlocker="BUSINESS_HISTORY";
  lifecycleStatus="DISABLED";
  mount("/sources/"+id(12));
  const edit=await screen.findByRole("button",{name:"Edit Source"});
  expect(screen.getByText(/Delete unavailable.*reservation/)).toBeTruthy();
  expect(screen.queryByRole("button",{name:"Revalidate & Enable"})).toBeNull();
  fireEvent.click(edit);
  await screen.findByLabelText("Source name",{exact:true});
  expect(screen.queryByLabelText("Replacement API key")).toBeNull();
  change("Source name","Corrected display name");
  fireEvent.click(screen.getByRole("button",{name:"Save Changes"}));
  await waitFor(()=>expect(calls.find(call=>call.pathname===sourcePath && call.method==="PATCH")?.body)
    .toEqual({version:"831:"+id(12),name:"Corrected display name"}));
});

it("confirms irreversible disposal before deleting an eligible disabled Source",async()=>{
  lifecycleStatus="DISABLED";
  mount("/sources/"+id(12));
  fireEvent.click(await screen.findByRole("button",{name:"Delete Source"}));
  const dialog=within(await screen.findByRole("dialog"));
  expect(dialog.getByText(/cannot be undone/)).toBeTruthy();
  expect(calls.some(call=>call.method==="DELETE")).toBe(false);
  fireEvent.click(dialog.getByRole("button",{name:"Delete Source"}));
  expect(await screen.findByRole("heading",{name:"Source Inventory"})).toBeTruthy();
  expect(calls.find(call=>call.pathname===sourcePath && call.method==="DELETE")?.body).toEqual({version:"831:"+id(12)});
});

it("revalidates an eligible disabled Source using its saved connection", async () => {
  lifecycleStatus = "DISABLED";
  failEnable = true;
  mount("/sources/" + id(12));
  fireEvent.click(await screen.findByRole("button", { name: "Revalidate & Enable" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText(/using its saved Base URL and key/)).toBeTruthy();
  expect(dialog.getByText(/Customer Gateway approval and commercial eligibility/)).toBeTruthy();
  expect(dialog.queryByLabelText("Replacement API key")).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: "Revalidate & Enable" }));
  expect(await dialog.findByText(/did not complete a text response/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Disable Source" })).toBeNull();
  failEnable = false;
  fireEvent.click(dialog.getByRole("button", { name: "Revalidate & Enable" }));
  expect(await screen.findByRole("button", { name: "Disable Source" })).toBeTruthy();
  expect(calls.filter(call => call.pathname === sourcePath + "/enable").map(call => call.body))
    .toEqual([{ version: "831:" + id(12) }, { version: "831:" + id(12) }]);
  expect(calls.some(call => call.pathname.endsWith("/approved-endpoints"))).toBe(false);
});

it("explains how to correct an unsafe saved Source endpoint", async () => {
  lifecycleStatus = "DISABLED";
  lifecycleBlocker = "ENDPOINT_UNSAFE";
  mount("/sources/" + id(12));
  expect(await screen.findByText(/Enable unavailable.*Edit the saved Base URL/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Revalidate & Enable" })).toBeNull();
});

it("validates a free-text Source URL and asks which reported model to test before saving", async () => {
  mount("/sources");
  expect(await screen.findByRole("link", { name: sourceName })).toBeTruthy();
  expect(screen.getByText("Identity unresolved")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Import Source" }));
  await screen.findByLabelText("Category", { exact: true });
  change("Source name", "Inventory fixture");
  await choose("Origin", "Externally purchased");
  fireEvent.change(await screen.findByLabelText("Supplier reference", { exact: true }), { target: { value: "Invoice fixture" } });
  fireEvent.mouseDown(screen.getByLabelText("Category", { exact: true }));
  change("Category", category.name);
  fireEvent.click((await screen.findAllByText(`${category.name} (${category.code})`, { exact: true }))
    .find(node => node.closest(".ant-select-item-option"))!);
  await waitFor(() => expect(calls.some(call => call.pathname === "/admin/products" && call.query.get("categoryId") === category.id)).toBe(true));
  await choose("Product", `${product.name} (${product.code})`);
  await waitFor(() => expect(calls.some(call => call.pathname === productApi + "/service-tiers")).toBe(true));
  await choose("Service tier", `${tier.name} (${tier.code})`);
  change("Base URL", baseUrl);
  const key = screen.getByLabelText("Upstream API key", { exact: true });
  expect(key.getAttribute("type")).toBe("password");
  change("Upstream API key", "synthetic-fixture-key");
  const submit = screen.getByRole("button", { name: "Validate & Save Source" });
  fireEvent.click(submit);
  await screen.findByLabelText("Model for the response test", { exact: true });
  await choose("Model for the response test", "Vendor/Native-v1");
  await waitFor(() => expect(submit.classList.contains("ant-btn-loading")).toBe(false));
  fireEvent.click(submit);
  expect(await screen.findByRole("button", { name: "Fetch Models" })).toBeTruthy();
  const submissions=calls.filter(call => call.pathname === "/admin/sources/validate-and-save" && call.method === "POST");
  expect(submissions).toHaveLength(2);
  expect(submissions[0].body).toEqual({
    name: "Inventory fixture", sourceType: "EXTERNAL_PURCHASED", supplierReference: "Invoice fixture", productId: product.id,
    serviceTierId: tier.id, baseUrl, apiKey: "synthetic-fixture-key",
  });
  expect(submissions[1].body).toEqual({ ...(submissions[0].body as object), validationModel:"Vendor/Native-v1" });
  expect(await screen.findByText("Vendor/Native-v1")).toBeTruthy();
  expect(calls.some(call => call.pathname.endsWith("/approved-endpoints"))).toBe(false);
  expect(calls.some(call => call.pathname.endsWith("/discovery"))).toBe(false);
  expect(screen.queryByLabelText("Upstream API key")).toBeNull();
}, 60000);

it("shows read-only models and keeps the last successful observation after a failed refresh", async () => {
  mount("/sources/" + id(12) + "?tab=models");
  const fetch = await screen.findByRole("button", { name: "Fetch Models" });
  fireEvent.click(fetch);
  expect(await screen.findByText("Vendor/Native-v1")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /create model|edit model/i })).toBeNull();
  await waitFor(() => expect(fetch.classList.contains("ant-btn-loading")).toBe(false));
  failRefresh = true;
  fireEvent.click(fetch);
  expect(await screen.findByText("Previous successful observation")).toBeTruthy();
  expect(await screen.findByText(/exceeds the 2 MiB decoded size limit/)).toBeTruthy();
  expect(screen.getByText("Vendor/Native-v1")).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "Eligibility & history" }));
  expect(await screen.findByText("Canonical identity unresolved")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Declare identity" })).toBeTruthy();
}, 60000);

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

async function createDrawer() {
  mount(`/catalog/plans?productId=${product.id}&serviceTierId=${tier.id}`);
  fireEvent.click(await screen.findByRole("button", { name: "Create plan" }));
  const duration = await screen.findByLabelText("Duration", { exact: true });
  const dialog = within(duration.closest<HTMLElement>('[role="dialog"]')!);
  await choose("Duration unit", "Seconds");
  change("Duration", "86401", dialog);
  return dialog;
}

const planPosts = () => calls.filter(call => call.method === "POST" && call.pathname === productApi + "/plans");
const initialPosts = () => calls.filter(call => call.method === "POST" && call.pathname === newPlanApi + "/versions");

it("suggests a name, preserves an edit, and publishes the exact initial XTR price", async () => {
  const dialog = await createDrawer();
  expect(dialog.queryByLabelText("Code")).toBeNull();
  expect(dialog.getByLabelText("Name")).toHaveProperty("value", "Standard tier - 1 day 1 second");
  change("Name", "Owner HTTPS acceptance", dialog);
  change("Duration", "86402", dialog);
  expect(dialog.getByLabelText("Name")).toHaveProperty("value", "Owner HTTPS acceptance");
  change("Initial price (XTR)", version.price_amount, dialog);
  fireEvent.click(dialog.getByRole("button", { name: "Create and publish plan" }));
  const detail = within(await screen.findByRole("dialog", { name: "Plan version details" }));
  expect(await detail.findByText(`${version.price_amount} XTR`)).toBeTruthy();
  expect(planPosts().map(call => call.body)).toEqual([{
    code: expect.stringMatching(/^PLAN_[0-9A-F]{32}$/), name: "Owner HTTPS acceptance", serviceTierId: tier.id, durationSeconds: 86402,
  }]);
  expect(initialPosts().map(call => call.body)).toEqual([{
    serviceTierId: tier.id, durationSeconds: 86402, priceAmount: version.price_amount, currency: "XTR", initialOnly: true,
  }]);
});

it("creates a Plan without a Version when initial publication is switched off", async () => {
  const dialog = await createDrawer();
  fireEvent.click(dialog.getByRole("switch", { name: "Publish initial version" }));
  await waitFor(() => expect(dialog.queryByLabelText("Initial price (XTR)")).toBeNull());
  fireEvent.click(dialog.getByRole("button", { name: "Create plan" }));
  expect(await screen.findByRole("heading", { name: "Standard tier - 1 day 1 second" })).toBeTruthy();
  expect(planPosts()).toHaveLength(1);
  expect(initialPosts()).toHaveLength(0);
});

it("keeps the saved Plan and retries only initial publication after a rejected write", async () => {
  initialStatus = "rejected";
  const dialog = await createDrawer();
  change("Initial price (XTR)", "0", dialog);
  fireEvent.click(dialog.getByRole("button", { name: "Create and publish plan" }));
  expect(await dialog.findByText("Plan created. Initial publication is pending.")).toBeTruthy();
  expect(dialog.getByRole("link", { name: "Open saved Plan" }).getAttribute("href")).toBe("/catalog/plans/" + newPlanId);
  initialStatus = "success";
  fireEvent.click(dialog.getByRole("button", { name: "Publish initial version" }));
  expect(await screen.findByRole("dialog", { name: "Plan version details" })).toBeTruthy();
  expect(planPosts()).toHaveLength(1);
  expect(initialPosts()).toHaveLength(2);
});

it("recovers a committed creation by Code without retrying either write", async () => {
  createStatus = "committed-but-lost";
  const dialog = await createDrawer();
  change("Initial price (XTR)", "0", dialog);
  fireEvent.click(dialog.getByRole("button", { name: "Create and publish plan" }));
  fireEvent.click(await dialog.findByRole("button", { name: "Check for created Plan" }));
  expect(await dialog.findByText("The Plan was found. Check its version history before publishing.")).toBeTruthy();
  expect(planPosts()).toHaveLength(1);
  expect(initialPosts()).toHaveLength(0);
  const body = planPosts()[0].body as { code: string };
  expect(calls.some(call => call.query.get("code") === body.code)).toBe(true);
});

it("retries an unconfirmed creation only on request and with the original Code and terms", async () => {
  createStatus = "lost";
  const dialog = await createDrawer();
  change("Initial price (XTR)", "0", dialog);
  fireEvent.click(dialog.getByRole("button", { name: "Create and publish plan" }));
  fireEvent.click(await dialog.findByRole("button", { name: "Check for created Plan" }));
  const retry = await dialog.findByRole("button", { name: "Retry same creation" });
  expect(planPosts()).toHaveLength(1);
  createStatus = "success";
  fireEvent.click(retry);
  await dialog.findByText("Plan created. Initial publication is pending.");
  expect(planPosts()).toHaveLength(2);
  expect(planPosts()[0].body).toEqual(planPosts()[1].body);
  expect(initialPosts()).toHaveLength(0);
});

it("finds an initial Version after an ambiguous response without publishing twice", async () => {
  initialStatus = "committed-but-lost";
  const dialog = await createDrawer();
  change("Initial price (XTR)", "0", dialog);
  fireEvent.click(dialog.getByRole("button", { name: "Create and publish plan" }));
  expect(await dialog.findByText("Plan created. Publication could not be confirmed.")).toBeTruthy();
  expect(dialog.queryByRole("button", { name: "Publish initial version" })).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: "Check version history" }));
  expect(await screen.findByRole("dialog", { name: "Plan version details" })).toBeTruthy();
  expect(planPosts()).toHaveLength(1);
  expect(initialPosts()).toHaveLength(1);
});

it.each([
  ["/catalog/categories/" + category.id, [["Category ID", category.id]]],
  ["/catalog/products/" + product.id, [["Product ID", product.id], ["Category ID", category.id]]],
  [`/catalog/tiers?productId=${product.id}&tierId=${tier.id}`, [["Service Tier ID", tier.id], ["Product ID", product.id]]],
  [planRoute, [["Plan ID", plan.id], ["Product ID", product.id], ["Service Tier ID", tier.id], ["Published Plan Version ID", version.id]]],
  ["/sources/" + id(12), [["Source ID", id(12)], ["Current Credential Revision ID", id(13)]]],
])("copies authoritative identifiers for %s", async (path, identifiers) => {
  const copy = vi.fn(async (_value: string) => {});
  const previous = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: copy } });
  try {
    mount(path);
    for (const [name, value] of identifiers) {
      const button = await screen.findByRole("button", { name: `Copy ${name}` });
      const row = (await screen.findByText(name, { selector: ".ant-descriptions-item-label, .ant-descriptions-item-label > span" })).closest("tr")!;
      expect(within(row).getByText(value, { selector: "code" })).toBeTruthy();
      expect(row.contains(button)).toBe(true);
      fireEvent.click(button);
      await waitFor(() => expect(copy).toHaveBeenLastCalledWith(value));
    }
    expect(screen.queryByText("Technical details", { selector: "summary" })).toBeNull();
    if (path.startsWith("/sources/")) expect(calls.filter(call => call.pathname.endsWith("/profiles"))).toHaveLength(1);
  } finally {
    if (previous) Object.defineProperty(navigator, "clipboard", previous);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("loads Source credential revision only when entering Overview from Models", async () => {
  mount(`/sources/${id(12)}?tab=models`);
  expect(await screen.findByRole("button", { name: "Fetch Models" })).toBeTruthy();
  expect(calls.some(call => call.pathname.endsWith("/profiles"))).toBe(false);
  fireEvent.click(screen.getByRole("tab", { name: "Overview" }));
  expect(await screen.findByRole("button", { name: "Copy Current Credential Revision ID" })).toBeTruthy();
  expect(calls.filter(call => call.pathname.endsWith("/profiles"))).toHaveLength(1);
});

it("distinguishes the exact historical Plan Version ID from its parent and published version", async () => {
  published = true;
  mount(planRoute + "?versionId=" + version.id);
  const detail = within(await screen.findByRole("dialog", { name: "Plan version details" }));
  expect(await detail.findByRole("button", { name: "Copy Plan Version ID" })).toBeTruthy();
  expect(detail.getAllByText(version.id, { selector: "code" })).toHaveLength(1);
  expect(detail.getAllByText(plan.id, { selector: "code" })).toHaveLength(1);
  expect(detail.queryByText(inheritedVersion.id, { selector: "code" })).toBeNull();
  const first = detail.getByText("Plan Version ID", { selector: ".ant-descriptions-item-label > span" });
  expect(Array.from(first.closest("table")!.querySelectorAll(".ant-descriptions-item-label"), node => node.textContent).slice(0, 6))
    .toEqual(["Plan Version ID", "Parent Plan ID", "Version", "Status", "Price", "Duration"]);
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
