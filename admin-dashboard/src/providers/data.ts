import type { DataProvider } from "@refinedev/core";
import { api } from "../api/client";
import type { Page } from "../api/contracts";
export const PAGE_SIZE = 20;
function resourcePath(resource: string) {
  if (!["categories", "products"].includes(resource))
    throw new Error("Resource unavailable");
  return `/admin/${resource}`;
}
export const dataProvider: DataProvider = {
  getApiUrl: () => import.meta.env.VITE_ADMIN_API_ORIGIN || "",
  getList: async ({ resource, pagination }) => {
    const limit = pagination?.pageSize ?? PAGE_SIZE,
      current = pagination?.currentPage ?? 1;
    const page = await api.request<Page<any>>(
      `${resourcePath(resource)}?limit=${limit}&offset=${(current - 1) * limit}`,
    );
    return { data: page.data, total: (current - 1) * limit + page.data.length };
  },
  getOne: async ({ resource, id }) => ({
    data: await api.request<any>(
      `${resourcePath(resource)}/${encodeURIComponent(id)}`,
    ),
  }),
  create: async ({ resource, variables }) => ({
    data: await api.request<any>(resourcePath(resource), {
      method: "POST",
      body: variables,
    }),
  }),
  update: async ({ resource, id, variables }) => ({
    data: await api.request<any>(
      `${resourcePath(resource)}/${encodeURIComponent(id)}`,
      { method: "PATCH", body: variables },
    ),
  }),
  deleteOne: async () => {
    throw new Error("Deletion is not supported by the Admin API");
  },
};
