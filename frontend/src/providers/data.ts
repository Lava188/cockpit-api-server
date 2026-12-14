import type { DataProvider } from "@refinedev/core";
import { api } from "../api/client";
import type { Page } from "../api/contracts";
export const PAGE_SIZE = 20;
export type CatalogResource = "categories" | "products" | "models" | "service-tiers" | "plans" | "versions" | "inventory";
type Filters = Record<string, string | undefined>;
export function catalogPath(resource: string, parent?: string, id?: string | number) {
  const scope = parent && encodeURIComponent(parent);
  const key = id === undefined ? undefined : encodeURIComponent(id);
  switch (resource) {
    case "categories":
    case "products":
      return `/admin/${resource}${key ? '/' + key : ''}`;
    case "models":
    case "service-tiers":
      if (scope) return `/admin/products/${scope}/${resource}${key ? '/' + key : ''}`;
      break;
    case "plans":
      if (key) return `/admin/plans/${key}`;
      if (scope) return `/admin/products/${scope}/plans`;
      break;
    case "versions":
      if (scope) return `/admin/plans/${scope}/versions${key ? '/' + key : ''}`;
      break;
    case "inventory":
      if (scope) return `/admin/plans/${scope}/inventory`;
  }
  throw new Error("Tài nguyên danh mục cần phạm vi hợp lệ.");
}
export function catalogList<T>(resource: string, options: {
  limit: number;
  offset: number;
  parent?: string;
  filters?: Filters;
  includeTotal?: boolean;
  signal?: AbortSignal;
}) {
  const query = new URLSearchParams({ limit: String(options.limit), offset: String(options.offset) });
  if (options.includeTotal) query.set("includeTotal", "true");
  for (const [field, value] of Object.entries(options.filters ?? {})) {
    if (value) query.set(field, value);
  }
  return api.request<Page<T>>(`${catalogPath(resource, options.parent)}?${query}`, { signal: options.signal });
}
export const dataProvider: DataProvider = {
  getApiUrl: () => import.meta.env.VITE_ADMIN_API_ORIGIN || "",
  getList: async ({ resource, pagination, filters, meta }) => {
    const limit = pagination?.pageSize ?? PAGE_SIZE,
      current = pagination?.currentPage ?? 1;
    const selected: Filters = {};
    for (const filter of filters ?? []) {
      if (!("field" in filter) || !["eq", "contains"].includes(filter.operator))
        throw new Error("Bộ lọc danh mục không được hỗ trợ.");
      selected[filter.field] = filter.value;
    }
    const page = await catalogList<any>(resource, {
      limit, offset: (current - 1) * limit, parent: meta?.parent,
      filters: selected, includeTotal: meta?.includeTotal,
    });
    return { data: page.data, total: page.total ?? page.offset + page.data.length };
  },
  getOne: async ({ resource, id, meta }) => ({
    data: await api.request<any>(
      catalogPath(resource, meta?.parent, id),
    ),
  }),
  create: async ({ resource, variables, meta }) => ({
    data: await api.request<any>(catalogPath(resource, meta?.parent), {
      method: "POST",
      body: variables,
    }),
  }),
  update: async ({ resource, id, variables, meta }) => ({
    data: await api.request<any>(
      catalogPath(resource, meta?.parent, id),
      { method: "PATCH", body: variables },
    ),
  }),
  deleteOne: async () => {
    throw new Error("API quản trị không hỗ trợ xóa mục này.");
  },
};
