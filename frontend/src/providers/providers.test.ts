import { afterEach, describe, expect, it, vi } from "vitest";
import { authProvider } from "./auth";
import { dataProvider } from "./data";
import { api } from "../api/client";
const session = {
  token: "adm_fixture",
  tokenType: "Bearer" as const,
  expiresAt: new Date(Date.now() + 60000).toISOString(),
};
afterEach(() => {
  api.clear();
  vi.unstubAllGlobals();
});
describe("real API adapters with mocked transport", () => {
  it("uses login fields, verifies identity and invalidates logout server-side", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(session)))
      .mockResolvedValueOnce(new Response(JSON.stringify({ login: "fixture" })))
      .mockResolvedValueOnce(new Response('{"ok":true}'));
    vi.stubGlobal("fetch", fetcher);
    expect(
      await authProvider.login({
        login: "fixture",
        password: "fixture-password",
      }),
    ).toMatchObject({ success: true });
    expect(fetcher.mock.calls[0][0]).toBe("/admin/auth/login");
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({
      login: "fixture",
      password: "fixture-password",
    });
    expect(fetcher.mock.calls[1][0]).toBe("/admin/auth/me");
    expect(await authProvider.logout({})).toMatchObject({ success: true });
    expect(fetcher.mock.calls[2][0]).toBe("/admin/auth/logout");
    expect(api.hasSession()).toBe(false);
  });
  it("does not pretend failed logout was revoked", async () => {
    api.setSession(session);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    expect(await authProvider.logout({})).toMatchObject({ success: false });
    expect(api.hasSession()).toBe(true);
  });
  it("rejects bad credentials without persistence", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("{}", { status: 401 })),
    );
    expect(
      await authProvider.login({
        login: "fixture",
        password: "fixture-password",
      }),
    ).toMatchObject({ success: false });
    expect(api.hasSession()).toBe(false);
    expect(localStorage.length).toBe(0);
  });
  it("maps pagination to limit and offset with no invented count endpoint", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(new Response('{"data":[],"limit":20,"offset":40}'));
    vi.stubGlobal("fetch", fetcher);
    const result = await dataProvider.getList({
      resource: "categories",
      pagination: { currentPage: 3, pageSize: 20 },
    });
    expect(fetcher.mock.calls[0][0]).toBe(
      "/admin/categories?limit=20&offset=40",
    );
    expect(result.data).toEqual([]);
  });
  it("uses POST for create and PATCH without code for edit", async () => {
    const fetcher = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(new Response('{"id":"fixture"}')),
      );
    vi.stubGlobal("fetch", fetcher);
    const input = {
      code: "FIXTURE",
      name: "Fixture",
      description: null,
      status: "ACTIVE",
    };
    await dataProvider.create({ resource: "categories", variables: input });
    await dataProvider.update({
      resource: "categories",
      id: "fixture",
      variables: { name: "Changed", description: null, status: "DISABLED" },
    });
    expect(fetcher.mock.calls[0][1].method).toBe("POST");
    expect(fetcher.mock.calls[1][0]).toBe("/admin/categories/fixture");
    expect(fetcher.mock.calls[1][1].method).toBe("PATCH");
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).not.toHaveProperty(
      "code",
    );
  });
});
