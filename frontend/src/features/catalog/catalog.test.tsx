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
  fireEvent.click(screen.getByRole("link",{name:"Xem nguồn đã có"}));
  expect(await screen.findByRole("heading",{name:"Existing Source record"})).toBeTruthy();
  expect(close).toHaveBeenCalledOnce();
});

it("shows lifecycle blockers and saves descriptive edits to a protected Source",async()=>{
  lifecycleBlocker="BUSINESS_HISTORY";
  lifecycleStatus="DISABLED";
  mount("/sources/"+id(12));
  const edit=await screen.findByRole("button",{name:"Sửa nguồn"});
  expect(screen.getByText(/Không thể xóa nguồn.*giữ chỗ/)).toBeTruthy();
  expect(screen.queryByRole("button",{name:"Kiểm tra lại và bật"})).toBeNull();
  fireEvent.click(edit);
  await screen.findByLabelText("Tên nguồn",{exact:true});
  expect(screen.queryByLabelText("Khóa API thay thế")).toBeNull();
  change("Tên nguồn","Corrected display name");
  fireEvent.click(screen.getByRole("button",{name:"Lưu thay đổi"}));
  await waitFor(()=>expect(calls.find(call=>call.pathname===sourcePath && call.method==="PATCH")?.body)
    .toEqual({version:"831:"+id(12),name:"Corrected display name"}));
});

it("confirms irreversible disposal before deleting an eligible disabled Source",async()=>{
  lifecycleStatus="DISABLED";
  mount("/sources/"+id(12));
  fireEvent.click(await screen.findByRole("button",{name:"Xóa nguồn"}));
  const dialog=within(await screen.findByRole("dialog"));
  expect(dialog.getByText(/không thể hoàn tác/)).toBeTruthy();
  expect(calls.some(call=>call.method==="DELETE")).toBe(false);
  fireEvent.click(dialog.getByRole("button",{name:"Xóa nguồn"}));
  expect(await screen.findByRole("heading",{name:"Kho nguồn"})).toBeTruthy();
  expect(calls.find(call=>call.pathname===sourcePath && call.method==="DELETE")?.body).toEqual({version:"831:"+id(12)});
});

it("revalidates an eligible disabled Source using its saved connection", async () => {
  lifecycleStatus = "DISABLED";
  failEnable = true;
  mount("/sources/" + id(12));
  fireEvent.click(await screen.findByRole("button", { name: "Kiểm tra lại và bật" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText(/bằng URL cơ sở và khóa đã lưu/)).toBeTruthy();
  expect(dialog.getByText(/Phê duyệt Gateway cho khách hàng và điều kiện kinh doanh/)).toBeTruthy();
  expect(dialog.queryByLabelText("Khóa API thay thế")).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: "Kiểm tra lại và bật" }));
  expect(await dialog.findByText(/chưa hoàn tất phản hồi văn bản/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Tắt nguồn" })).toBeNull();
  failEnable = false;
  fireEvent.click(dialog.getByRole("button", { name: "Kiểm tra lại và bật" }));
  expect(await screen.findByRole("button", { name: "Tắt nguồn" })).toBeTruthy();
  expect(calls.filter(call => call.pathname === sourcePath + "/enable").map(call => call.body))
    .toEqual([{ version: "831:" + id(12) }, { version: "831:" + id(12) }]);
  expect(calls.some(call => call.pathname.endsWith("/approved-endpoints"))).toBe(false);
});

it("explains how to correct an unsafe saved Source endpoint", async () => {
  lifecycleStatus = "DISABLED";
  lifecycleBlocker = "ENDPOINT_UNSAFE";
  mount("/sources/" + id(12));
  expect(await screen.findByText(/Không thể bật nguồn.*Đổi URL cơ sở đã lưu/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Kiểm tra lại và bật" })).toBeNull();
});

it("validates a free-text Source URL and asks which reported model to test before saving", async () => {
  mount("/sources");
  expect(await screen.findByRole("link", { name: sourceName })).toBeTruthy();
  expect(screen.getByText("Chưa xác định định danh")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Nhập nguồn" }));
  await screen.findByLabelText("Danh mục", { exact: true });
  change("Tên nguồn", "Inventory fixture");
  await choose("Loại nguồn", "Mua từ nhà cung cấp");
  fireEvent.change(await screen.findByLabelText("Tham chiếu nhà cung cấp", { exact: true }), { target: { value: "Invoice fixture" } });
  fireEvent.mouseDown(screen.getByLabelText("Danh mục", { exact: true }));
  change("Danh mục", category.name);
  fireEvent.click(await screen.findByText(category.name, { selector: ".ant-select-item-option-content" }));
  await waitFor(() => expect(calls.some(call => call.pathname === "/admin/products" && call.query.get("categoryId") === category.id)).toBe(true));
  await choose("Sản phẩm", product.name);
  await waitFor(() => expect(calls.some(call => call.pathname === productApi + "/service-tiers")).toBe(true));
  await choose("Cấp dịch vụ", tier.name);
  change("URL cơ sở", baseUrl);
  const key = screen.getByLabelText("Khóa API nhà cung cấp", { exact: true });
  expect(key.getAttribute("type")).toBe("password");
  change("Khóa API nhà cung cấp", "synthetic-fixture-key");
  const submit = screen.getByRole("button", { name: "Kiểm tra và lưu nguồn" });
  fireEvent.click(submit);
  await screen.findByLabelText("Mô hình dùng để thử phản hồi", { exact: true });
  await choose("Mô hình dùng để thử phản hồi", "Vendor/Native-v1");
  await waitFor(() => expect(submit.classList.contains("ant-btn-loading")).toBe(false));
  fireEvent.click(submit);
  expect(await screen.findByRole("button", { name: "Dò mô hình" })).toBeTruthy();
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
  expect(screen.queryByLabelText("Khóa API nhà cung cấp")).toBeNull();
}, 60000);

it("shows read-only models and keeps the last successful observation after a failed refresh", async () => {
  mount("/sources/" + id(12) + "?tab=models");
  const fetch = await screen.findByRole("button", { name: "Dò mô hình" });
  fireEvent.click(fetch);
  expect(await screen.findByText("Vendor/Native-v1")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /tạo mô hình|sửa mô hình/i })).toBeNull();
  await waitFor(() => expect(fetch.classList.contains("ant-btn-loading")).toBe(false));
  failRefresh = true;
  fireEvent.click(fetch);
  expect(await screen.findByText("Ghi nhận thành công trước đó")).toBeTruthy();
  expect(await screen.findByText(/vượt giới hạn 2 MiB sau giải mã/)).toBeTruthy();
  expect(screen.getByText("Vendor/Native-v1")).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "Điều kiện & lịch sử" }));
  expect(await screen.findByText("Chưa xác định định danh chuẩn")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Khai báo định danh" })).toBeTruthy();
}, 60000);

async function choose(label: string, optionName: string) {
  fireEvent.mouseDown(screen.getByLabelText(label, { exact: true }));
  fireEvent.click(await screen.findByText(optionName, { exact: true, selector: ".ant-select-item-option-content" }));
}

it("loads later category options, preserves hierarchy and sends a scoped product create", async () => {
  mount("/catalog/products");
  await screen.findByText(product.name, { selector: "a" });
  fireEvent.click(screen.getByText("Tạo sản phẩm"));
  const categoryField = await screen.findByLabelText("Danh mục", { exact: true });
  const dialog = within(categoryField.closest<HTMLElement>('[role="dialog"]')!);
  change("Tên", "New product", dialog);
  const picker = dialog.getByLabelText("Danh mục", { exact: true });
  fireEvent.mouseDown(picker);
  fireEvent.change(picker, { target: { value: category.name } });
  fireEvent.click(await screen.findByText(category.name, { selector: ".ant-select-item-option-content" }));
  fireEvent.click(dialog.getByRole("button", { name: "Tạo sản phẩm" }));
  await waitFor(() => expect(calls.find(call => call.method === "POST")?.body).toEqual({
    name: "New product", categoryId: category.id, description: null, status: "ACTIVE",
  }));
  expect(calls.some(call => call.pathname === "/admin/categories" && call.query.get("offset") === "100")).toBe(true);
  fireEvent.click(screen.getByText(product.name, { selector: "a" }));
  expect(await screen.findByRole("tab", { name: "Thông tin chung" })).toBeTruthy();
  expect(screen.queryByRole("tab", { name: "Mô hình" })).toBeNull();
  fireEvent.click(screen.getByText("Cấp dịch vụ", { selector: '[role="tab"]' }));
  fireEvent.click(await screen.findByText(tier.name));
  const filtered = await screen.findByText("Xem gói thuộc cấp này", { selector: "a" });
  fireEvent.click(filtered);
  expect(await screen.findByText(plan.name, { selector: "a" })).toBeTruthy();
  expect(calls.some(call => call.pathname === productApi + "/plans" && call.query.get("serviceTierId") === tier.id)).toBe(true);
});

async function createDrawer() {
  mount(`/catalog/plans?productId=${product.id}&serviceTierId=${tier.id}`);
  fireEvent.click(await screen.findByRole("button", { name: "Tạo gói dịch vụ" }));
  const duration = await screen.findByLabelText("Thời hạn", { exact: true });
  const dialog = within(duration.closest<HTMLElement>('[role="dialog"]')!);
  await choose("Đơn vị thời hạn", "giây");
  change("Thời hạn", "86401", dialog);
  return dialog;
}

const planPosts = () => calls.filter(call => call.method === "POST" && call.pathname === productApi + "/plans");
const initialPosts = () => calls.filter(call => call.method === "POST" && call.pathname === newPlanApi + "/versions");

it("suggests a name, preserves an edit, and publishes the exact initial XTR price", async () => {
  const dialog = await createDrawer();
  expect(dialog.queryByLabelText("Mã")).toBeNull();
  expect(dialog.getByLabelText("Tên")).toHaveProperty("value", "Standard tier - 1 ngày 1 giây");
  change("Tên", "Owner HTTPS acceptance", dialog);
  change("Thời hạn", "86402", dialog);
  expect(dialog.getByLabelText("Tên")).toHaveProperty("value", "Owner HTTPS acceptance");
  change("Giá ban đầu (XTR)", version.price_amount, dialog);
  fireEvent.click(dialog.getByRole("button", { name: "Tạo và phát hành gói" }));
  const detail = within(await screen.findByRole("dialog", { name: "Chi tiết phiên bản gói" }));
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
  fireEvent.click(dialog.getByRole("switch", { name: "Phát hành phiên bản đầu tiên" }));
  await waitFor(() => expect(dialog.queryByLabelText("Giá ban đầu (XTR)")).toBeNull());
  fireEvent.click(dialog.getByRole("button", { name: "Tạo gói dịch vụ" }));
  expect(await screen.findByRole("heading", { name: "Standard tier - 1 ngày 1 giây" })).toBeTruthy();
  expect(planPosts()).toHaveLength(1);
  expect(initialPosts()).toHaveLength(0);
});

it("keeps the saved Plan and retries only initial publication after a rejected write", async () => {
  initialStatus = "rejected";
  const dialog = await createDrawer();
  change("Giá ban đầu (XTR)", "0", dialog);
  fireEvent.click(dialog.getByRole("button", { name: "Tạo và phát hành gói" }));
  expect(await dialog.findByText("Đã tạo gói và đang chờ phát hành phiên bản đầu tiên.")).toBeTruthy();
  expect(dialog.getByRole("link", { name: "Mở gói đã lưu" }).getAttribute("href")).toBe("/catalog/plans/" + newPlanId);
  initialStatus = "success";
  fireEvent.click(dialog.getByRole("button", { name: "Phát hành phiên bản đầu tiên" }));
  expect(await screen.findByRole("dialog", { name: "Chi tiết phiên bản gói" })).toBeTruthy();
  expect(planPosts()).toHaveLength(1);
  expect(initialPosts()).toHaveLength(2);
});

it("recovers a committed creation by Code without retrying either write", async () => {
  createStatus = "committed-but-lost";
  const dialog = await createDrawer();
  change("Giá ban đầu (XTR)", "0", dialog);
  fireEvent.click(dialog.getByRole("button", { name: "Tạo và phát hành gói" }));
  fireEvent.click(await dialog.findByRole("button", { name: "Kiểm tra gói đã tạo" }));
  expect(await dialog.findByText("Đã tìm thấy gói. Hãy kiểm tra lịch sử phiên bản trước khi phát hành.")).toBeTruthy();
  expect(planPosts()).toHaveLength(1);
  expect(initialPosts()).toHaveLength(0);
  const body = planPosts()[0].body as { code: string };
  expect(calls.some(call => call.query.get("code") === body.code)).toBe(true);
});

it("retries an unconfirmed creation only on request and with the original Code and terms", async () => {
  createStatus = "lost";
  const dialog = await createDrawer();
  change("Giá ban đầu (XTR)", "0", dialog);
  fireEvent.click(dialog.getByRole("button", { name: "Tạo và phát hành gói" }));
  fireEvent.click(await dialog.findByRole("button", { name: "Kiểm tra gói đã tạo" }));
  const retry = await dialog.findByRole("button", { name: "Thử lại yêu cầu tạo" });
  expect(planPosts()).toHaveLength(1);
  createStatus = "success";
  fireEvent.click(retry);
  await dialog.findByText("Đã tạo gói và đang chờ phát hành phiên bản đầu tiên.");
  expect(planPosts()).toHaveLength(2);
  expect(planPosts()[0].body).toEqual(planPosts()[1].body);
  expect(initialPosts()).toHaveLength(0);
});

it("finds an initial Version after an ambiguous response without publishing twice", async () => {
  initialStatus = "committed-but-lost";
  const dialog = await createDrawer();
  change("Giá ban đầu (XTR)", "0", dialog);
  fireEvent.click(dialog.getByRole("button", { name: "Tạo và phát hành gói" }));
  expect(await dialog.findByText("Đã tạo gói. Chưa xác nhận được việc phát hành.")).toBeTruthy();
  expect(dialog.queryByRole("button", { name: "Phát hành phiên bản đầu tiên" })).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: "Kiểm tra lịch sử phiên bản" }));
  expect(await screen.findByRole("dialog", { name: "Chi tiết phiên bản gói" })).toBeTruthy();
  expect(planPosts()).toHaveLength(1);
  expect(initialPosts()).toHaveLength(1);
});

it.each([
  ["/catalog/categories/" + category.id, [["ID danh mục", category.id]]],
  ["/catalog/products/" + product.id, [["ID sản phẩm", product.id], ["ID danh mục", category.id]]],
  [`/catalog/tiers?productId=${product.id}&tierId=${tier.id}`, [["ID cấp dịch vụ", tier.id], ["ID sản phẩm", product.id]]],
  [planRoute, [["ID gói dịch vụ", plan.id], ["ID sản phẩm", product.id], ["ID cấp dịch vụ", tier.id], ["ID phiên bản đã phát hành", version.id]]],
  ["/sources/" + id(12), [["ID nguồn", id(12)], ["ID phiên bản thông tin truy cập hiện tại", id(13)]]],
])("copies authoritative identifiers for %s", async (path, identifiers) => {
  const copy = vi.fn(async (_value: string) => {});
  const previous = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: copy } });
  try {
    mount(path);
    for (const [name, value] of identifiers) {
      const button = await screen.findByRole("button", { name: `Sao chép ${name}` });
      const row = (await screen.findByText(name, { selector: ".ant-descriptions-item-label, .ant-descriptions-item-label > span" })).closest("tr")!;
      expect(within(row).getByText(value, { selector: "code" })).toBeTruthy();
      expect(row.contains(button)).toBe(true);
      fireEvent.click(button);
      await waitFor(() => expect(copy).toHaveBeenLastCalledWith(value));
    }
    expect(screen.queryByText("Chi tiết kỹ thuật", { selector: "summary" })).toBeNull();
    if (path.startsWith("/sources/")) expect(calls.filter(call => call.pathname.endsWith("/profiles"))).toHaveLength(1);
  } finally {
    if (previous) Object.defineProperty(navigator, "clipboard", previous);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("loads Source credential revision only when entering Overview from Models", async () => {
  mount(`/sources/${id(12)}?tab=models`);
  expect(await screen.findByRole("button", { name: "Dò mô hình" })).toBeTruthy();
  expect(calls.some(call => call.pathname.endsWith("/profiles"))).toBe(false);
  fireEvent.click(screen.getByRole("tab", { name: "Tổng quan" }));
  expect(await screen.findByRole("button", { name: "Sao chép ID phiên bản thông tin truy cập hiện tại" })).toBeTruthy();
  expect(calls.filter(call => call.pathname.endsWith("/profiles"))).toHaveLength(1);
});

it("distinguishes the exact historical Plan Version ID from its parent and published version", async () => {
  published = true;
  mount(planRoute + "?versionId=" + version.id);
  const detail = within(await screen.findByRole("dialog", { name: "Chi tiết phiên bản gói" }));
  expect(await detail.findByRole("button", { name: "Sao chép ID phiên bản gói" })).toBeTruthy();
  expect(detail.getAllByText(version.id, { selector: "code" })).toHaveLength(1);
  expect(detail.getAllByText(plan.id, { selector: "code" })).toHaveLength(1);
  expect(detail.queryByText(inheritedVersion.id, { selector: "code" })).toBeNull();
  const first = detail.getByText("ID phiên bản gói", { selector: ".ant-descriptions-item-label > span" });
  expect(Array.from(first.closest("table")!.querySelectorAll(".ant-descriptions-item-label"), node => node.textContent).slice(0, 6))
    .toEqual(["ID phiên bản gói", "ID gói dịch vụ", "Phiên bản", "Trạng thái", "Giá", "Thời hạn"]);
});

it("shows historical model rights in a read-only version detail", async () => {
  mount(planRoute + "?versionId=" + version.id);
  const detail = within(await screen.findByRole("dialog", { name: "Chi tiết phiên bản gói" }));
  expect(await detail.findByText("Quyền mô hình được chỉ định trước đây")).toBeTruthy();
  expect(detail.getByText(model.public_model_id)).toBeTruthy();
  expect(detail.queryByRole("textbox")).toBeNull();
});

it("opens the General tab from a former Models deep link without Catalog model requests", async () => {
  mount(`/catalog/products/${product.id}?tab=models`);
  expect(await screen.findByRole("tab", { name: "Thông tin chung", selected: true })).toBeTruthy();
  expect(screen.queryByRole("tab", { name: "Mô hình" })).toBeNull();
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
  fireEvent.click(await screen.findByText("Sửa cấp dịch vụ", { selector: "button span" }));
  const policyInput = await screen.findByLabelText("Mã tham chiếu chính sách đặt lại", { exact: true });
  const dialog = within(policyInput.closest<HTMLElement>('[role="dialog"]')!);
  change("Mã tham chiếu chính sách đặt lại", "  fixture-reset-policy  ", dialog);
  fireEvent.click(dialog.getByRole("button", { name: "Lưu thay đổi" }));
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
  fireEvent.click(await screen.findByRole("button", { name: "Phát hành phiên bản mới" }));
  const dialog = within(await screen.findByRole("dialog"));
  change("Giá (XTR)", version.price_amount, dialog);
  await waitFor(() => expect(dialog.getByRole("button", { name: "Xem lại trước khi phát hành" })).not.toHaveProperty("disabled", true));
  expect(dialog.queryByRole("combobox")).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: "Xem lại trước khi phát hành" }));
  expect(await dialog.findByRole("heading", { name: "Xem lại trước khi phát hành" })).toBeTruthy();
  expect(dialog.getByText("9007199254740993 XTR")).toBeTruthy();
  expect(dialog.getByText("1 ngày 1 giây")).toBeTruthy();
  expect(dialog.getByText(product.name)).toBeTruthy();
  expect(dialog.getByText(tier.name)).toBeTruthy();
  expect(dialog.getByText("Các mô hình đủ điều kiện được kế thừa từ nguồn được gán.")).toBeTruthy();
  expect(calls.some(call => call.method === "POST")).toBe(false);
  fireEvent.click(dialog.getByRole("button", { name: "Phát hành phiên bản" }));
  expect(await dialog.findByText(/xung đột với bản ghi hiện có/)).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Quay lại chỉnh sửa" }));
  expect(dialog.getByLabelText("Giá (XTR)")).toHaveProperty("value", version.price_amount);
  publicationStatus = 201;
  fireEvent.click(dialog.getByRole("button", { name: "Xem lại trước khi phát hành" }));
  fireEvent.click(await dialog.findByRole("button", { name: "Phát hành phiên bản" }));
  await waitFor(() => expect(calls.filter(call => call.pathname === planApi + "/versions" && call.method === "POST").map(call => call.body))
    .toEqual(Array.from({ length: 2 }, () => ({
      priceAmount: version.price_amount, currency: "XTR", durationSeconds: 86401, serviceTierId: tier.id,
    }))));
  const versionDrawer = within(await screen.findByRole("dialog", { name: "Chi tiết phiên bản gói" }));
  expect(await versionDrawer.findByText(tier.name, { exact: false })).toBeTruthy();
  expect(versionDrawer.getByText("Các mô hình đủ điều kiện được kế thừa từ nguồn được gán.")).toBeTruthy();
  expect(calls.some(call => call.pathname.includes("/models"))).toBe(false);
  expect(versionDrawer.queryByRole("textbox")).toBeNull();
});

it.each([
  [0, "0 đơn vị hạn mức đủ điều kiện"],
  [3, "3 đơn vị hạn mức đủ điều kiện"],
  ["failed", "Không xem được tồn kho."],
  ["not-applicable", "Tồn kho chỉ áp dụng cho giao dịch mới khi danh mục đủ điều kiện mở bán."],
] as const)("displays the server inventory state for %s", async (state, label) => {
  inventory = state;
  mount(planRoute);
  expect(await screen.findByText(label, { exact: false })).toBeTruthy();
  expect(calls.every(call => call.method === "GET")).toBe(true);
  if (state === "failed") expect(screen.queryByText(/đơn vị hạn mức đủ điều kiện/)).toBeNull();
});

it("does not request public stock or offer publication on historical Credit plans", async () => {
  legacy = true;
  mount(planRoute);
  expect(await screen.findByText(/Tồn kho không áp dụng cho các gói Credit cũ/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Phát hành phiên bản mới" })).toBeNull();
  expect(calls.some(call => call.pathname.endsWith("/inventory"))).toBe(false);
});

it("checks duration bounds and exact XTR without floating point conversion", () => {
  expect(durationSeconds("3650", "days")).toBe(315360000);
  expect(durationSeconds("3651", "days")).toBeNull();
  expect(durationSeconds("0.5", "hours")).toBeNull();
  expect(durationLabel(90061)).toBe("1 ngày 1 giờ 1 phút 1 giây");
  expect(validPrice("9223372036854775807")).toBe(true);
  expect(validPrice("9223372036854775808")).toBe(false);
});
