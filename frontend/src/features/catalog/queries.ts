import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { BaseRecord } from "@refinedev/core";
import { api } from "../../api/client";
import { catalogList, catalogPath, dataProvider, PAGE_SIZE, type CatalogResource } from "../../providers/data";

export const catalogKey = "admin-catalog";
type Filters = Record<string, string | undefined>;
const dependentResources: Partial<Record<CatalogResource, CatalogResource[]>> = {
  categories: ["plans", "inventory"],
  products: ["plans", "inventory"],
  "service-tiers": ["plans", "inventory"],
  models: ["plans", "inventory"],
  plans: ["inventory"],
  versions: ["plans", "inventory"],
};

export function useCatalogPage<T>(resource: CatalogResource, page: number, options: {
  parent?: string;
  filters?: Filters;
  enabled?: boolean;
} = {}) {
  return useQuery({
    queryKey: [catalogKey, api.sessionRevision(), resource, options.parent, options.filters, page],
    enabled: options.enabled,
    queryFn: ({ signal }) => catalogList<T>(resource, {
      limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE, parent: options.parent,
      filters: options.filters, includeTotal: true, signal,
    }),
  });
}

export function useCatalogRecord<T>(resource: CatalogResource, id?: string, parent?: string) {
  return useQuery({
    queryKey: [catalogKey, api.sessionRevision(), resource, parent, id],
    enabled: Boolean(id),
    queryFn: ({ signal }) => api.request<T>(catalogPath(resource, parent, id), { signal }),
  });
}

export function useCatalogOptions<T>(resource: CatalogResource, options: {
  parent?: string;
  filters?: Filters;
  enabled?: boolean;
} = {}) {
  return useQuery({
    queryKey: [catalogKey, api.sessionRevision(), resource, options.parent, options.filters, "options"],
    enabled: options.enabled,
    queryFn: async ({ signal }) => {
      const records: T[] = [];
      const limit = 100;
      for (let offset = 0; offset <= 100000; offset += limit) {
        const page = await catalogList<T>(resource, { ...options, limit, offset, includeTotal: true, signal });
        records.push(...page.data);
        if (page.data.length < limit || (page.total !== undefined && offset + limit >= page.total))
          return records;
      }
      throw new Error("Danh sách này vượt giới hạn phân trang của API quản trị.");
    },
  });
}

export function useCatalogMutation<T extends BaseRecord = BaseRecord>() {
  const client = useQueryClient();
  const revision = api.sessionRevision();
  return useMutation({
    retry: false,
    mutationFn: async (request: {
      resource: CatalogResource;
      id?: string;
      parent?: string;
      values: object;
      retire?: boolean;
    }) => {
      const { resource, id, parent, values, retire } = request;
      if (retire)
        return api.request<T>(catalogPath(resource, parent, id) + "/retire", { method: "POST", body: values });
      const meta = { parent };
      return id
        ? (await dataProvider.update<T>({ resource, id, variables: values, meta })).data
        : (await dataProvider.create<T>({ resource, variables: values, meta })).data;
    },
    onSuccess: (_, { resource }) => client.invalidateQueries({
      queryKey: [catalogKey, revision],
      predicate: query => {
        const affected = query.queryKey[2] as CatalogResource;
        return affected === resource || Boolean(dependentResources[resource]?.includes(affected));
      },
    }),
  });
}
