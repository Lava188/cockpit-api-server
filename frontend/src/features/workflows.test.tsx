import { beforeEach, afterEach, expect, it, vi } from "vitest";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { DashboardApp } from "../App";
import { api } from "../api/client";
const category = {
  id: "00000000-0000-4000-8000-000000000001",
  code: "FIXTURE",
  name: "Fixture ecosystem",
  description: "Disposable mocked category",
  status: "ACTIVE",
  created_at: "2026-12-02T00:00:00Z",
  updated_at: "2026-12-02T00:00:00Z",
};
let calls: { path: string; method: string; body: any }[] = [];
beforeEach(() => {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit = {}) => {
      const method = init.method || "GET";
      calls.push({
        path,
        method,
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (path === "/admin/auth/me")
        return new Response(
          JSON.stringify({
            id: "fixture-admin",
            login: "fixture",
            display_name: "Fixture administrator",
            role: "ADMIN",
          }),
        );
      if (path === "/admin/auth/logout") return new Response('{"ok":true}');
      if (path.startsWith("/admin/categories?")) {
        const query = new URL(path, "http://localhost").searchParams;
        const offset = Number(query.get("offset"));
        const search = query.has("search");
        const rows = Array.from({ length: 21 }, (_, i) => ({
          ...category,
          id: category.id.slice(0, -2) + String(i).padStart(2, "0"),
          code: `FIXTURE_${i}`,
          name: i === 0 ? category.name : `Fixture ${i}`,
        }));
        return new Response(
          JSON.stringify({
            data: search ? [] : rows.slice(offset, offset + 20),
            limit: 20,
            offset,
            total: search ? 0 : rows.length,
          }),
        );
      }
      if (path === "/admin/categories" && method === "POST")
        return new Response(
          JSON.stringify({ ...category, ...JSON.parse(String(init.body)) }),
          { status: 201 },
        );
      if (path.startsWith("/admin/categories/"))
        return new Response(JSON.stringify(category));
      if (path.startsWith("/admin/products?"))
        return new Response('{"data":[],"limit":20,"offset":0}');
      return new Response("{}", { status: 404 });
    }),
  );
  api.setSession({
    token: "adm_fixture",
    tokenType: "Bearer",
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  });
});
afterEach(() => {
  api.clear();
  vi.unstubAllGlobals();
});
function mount(path = "/catalog/categories") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <DashboardApp />
    </MemoryRouter>,
  );
}
it("protects routes when no in-memory session exists", async () => {
  api.clear();
  mount();
  expect(
    await screen.findByRole("heading", { name: "Welcome back" }),
  ).toBeTruthy();
  expect(calls.some((c) => c.path.startsWith("/admin/categories"))).toBe(false);
});
it("lists categories with the server total and requests the next server page", async () => {
  mount();
  expect(await screen.findByText(category.name)).toBeTruthy();
  expect(screen.getByText(/21 matching records/)).toBeTruthy();
  fireEvent.click(screen.getByText("Next"));
  await waitFor(() =>
    expect(
      calls.some((c) => c.path === "/admin/categories?limit=20&offset=20&includeTotal=true"),
    ).toBe(true),
  );
  expect(await screen.findByText("Fixture 20")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(true);
});
it("creates a category through the form using actual fields", async () => {
  mount();
  await screen.findByText(category.name);
  fireEvent.click(screen.getByText("Create category"));
  const drawer = screen.getByRole("dialog");
  fireEvent.change(within(drawer).getByLabelText("Code"), {
    target: { value: "NEW_FIXTURE" },
  });
  fireEvent.change(within(drawer).getByLabelText("Name"), {
    target: { value: "New fixture" },
  });
  fireEvent.click(
    within(drawer).getByText("Create category", { selector: "button span" }),
  );
  await waitFor(() =>
    expect(
      calls.find((c) => c.method === "POST" && c.path === "/admin/categories")
        ?.body,
    ).toEqual({
      code: "NEW_FIXTURE",
      name: "New fixture",
      description: null,
      status: "ACTIVE",
    }),
  );
});
it("edits name with an immutable code and warns about availability", async () => {
  mount();
  await screen.findByText(category.name);
  fireEvent.click(screen.getAllByText("Edit")[0]);
  const drawer = screen.getByRole("dialog");
  expect(
    within(drawer).getByText("Category codes cannot be changed."),
  ).toBeTruthy();
  expect(
    within(drawer).getByText("Status changes affect catalog availability."),
  ).toBeTruthy();
  fireEvent.change(within(drawer).getByLabelText("Name"), {
    target: { value: "Updated fixture" },
  });
  fireEvent.click(within(drawer).getByText("Save changes"));
  await waitFor(() =>
    expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({
      name: "Updated fixture",
      description: category.description,
      status: "ACTIVE",
    }),
  );
});
it("renders truthful Overview metrics and supports sidebar collapse", async () => {
  mount("/");
  expect(await screen.findByRole("heading", { name: "Overview" })).toBeTruthy();
  expect(screen.getAllByText("Unavailable")).toHaveLength(4);
  fireEvent.click(screen.getByLabelText("Collapse sidebar"));
  expect(
    screen.getByLabelText("Expand sidebar").getAttribute("aria-expanded"),
  ).toBe("false");
});
it("shows category detail and loads related products by category", async () => {
  mount(`/catalog/categories/${category.id}`);
  expect(await screen.findByText("Category details")).toBeTruthy();
  expect((await screen.findByText("View filtered products")).getAttribute("href"))
    .toBe(`/catalog/products?categoryId=${category.id}`);
  expect(
    await screen.findByText("No related products."),
  ).toBeTruthy();
  expect(calls.some(c => c.path.startsWith("/admin/products?") && c.path.includes(`categoryId=${category.id}`))).toBe(true);
});
it("returns to Login when a category request reports a revoked session", async () => {
  const original = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn((path: string, init?: RequestInit) =>
      path.startsWith("/admin/categories?")
        ? Promise.resolve(new Response("{}", { status: 401 }))
        : original(path, init),
    ),
  );
  mount();
  expect(
    await screen.findByRole("heading", { name: "Welcome back" }),
  ).toBeTruthy();
  expect(api.hasSession()).toBe(false);
});
it("shows authorization failure without discarding the session", async () => {
  const original = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn((path: string, init?: RequestInit) =>
      path.startsWith("/admin/categories?")
        ? Promise.resolve(new Response("{}", { status: 403 }))
        : original(path, init),
    ),
  );
  mount();
  expect(await screen.findByText(/Access denied/)).toBeTruthy();
  expect(api.hasSession()).toBe(true);
  expect(screen.queryByText("Welcome back")).toBeNull();
});
it("retains a failed category form and does not claim success", async () => {
  const original = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn((path: string, init?: RequestInit) =>
      init?.method === "POST" && path === "/admin/categories"
        ? Promise.resolve(new Response("{}", { status: 409 }))
        : original(path, init),
    ),
  );
  mount();
  await screen.findByText(category.name);
  fireEvent.click(screen.getByText("Create category"));
  const drawer = screen.getByRole("dialog");
  fireEvent.change(within(drawer).getByLabelText("Code"), {
    target: { value: "DUPLICATE" },
  });
  fireEvent.change(within(drawer).getByLabelText("Name"), {
    target: { value: "Retained name" },
  });
  fireEvent.click(
    within(drawer).getByText("Create category", { selector: "button span" }),
  );
  expect(
    await within(drawer).findByText(/conflicts with an existing record/),
  ).toBeTruthy();
  expect(
    (within(drawer).getByLabelText("Name") as HTMLInputElement).value,
  ).toBe("Retained name");
  expect(screen.queryByText("Category created.")).toBeNull();
});
it("searches the server collection and uses the filtered total", async () => {
  mount();
  await screen.findByText(category.name);
  fireEvent.change(screen.getByLabelText("Search categories"), {
    target: { value: "no-such-fixture" },
  });
  expect(
    await screen.findByText(/No categories match these filters/),
  ).toBeTruthy();
  expect(calls.some(c => c.path.startsWith("/admin/categories?") && c.path.includes("search=no-such-fixture"))).toBe(true);
  expect(screen.getByText(/0 matching records/)).toBeTruthy();
});
