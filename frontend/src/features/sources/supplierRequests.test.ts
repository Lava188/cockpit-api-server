import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import { useSupplierRequest } from "./supplierRequests";

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

it("stops after two minutes, even if the pending read never responds", async () => {
  vi.useFakeTimers();
  const pollPath = "/admin/procurement/connectors/tests/task-id";
  const request = vi.spyOn(api, "request").mockImplementation(async (path) => {
    if (path === pollPath) return new Promise(() => {});
    return { pending: true, kind: "QUOTE", requestId: "task-id", state: "QUEUED", pollPath };
  });
  const { result } = renderHook(() => useSupplierRequest<"QUOTE", { id: string }>("QUOTE", "quote", "Hết thời gian chờ."));
  let promise!: Promise<{ id: string }>;
  await act(async () => { promise = result.current.request("/admin/procurement/quotes", {}); });
  const reject = expect(promise).rejects.toThrow("Hết thời gian chờ.");
  await vi.advanceTimersByTimeAsync(1999);
  expect(request).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(request).toHaveBeenCalledTimes(2);
  await act(() => vi.advanceTimersByTimeAsync(118000));
  await reject;
  expect(request.mock.calls[1][1]?.signal?.aborted).toBe(true);
});

it("waits two more seconds between a running status and the successful sync result", async () => {
  vi.useFakeTimers();
  const pollPath = "/admin/procurement/connectors/tests/task-id";
  const sync = { items: 10, added: 2, priceChanged: 1, unavailable: 0 };
  let reads = 0;
  const request = vi.spyOn(api, "request").mockImplementation(async path => {
    if (path !== pollPath) return { pending: true, kind: "CATALOG_SYNC", requestId: "task-id", state: "QUEUED", pollPath };
    return { testId: "task-id", kind: "CATALOG_SYNC",
      ...(++reads === 1 ? { state: "RUNNING", result: null } : { state: "PASSED", result: { sync } }) };
  });
  const { result } = renderHook(() => useSupplierRequest<"CATALOG_SYNC", typeof sync>("CATALOG_SYNC", "sync", "Hết thời gian chờ."));
  let done!: Promise<typeof sync>;
  await act(async () => { done = result.current.request("/admin/procurement/suppliers/supplier-id/sync", {}); });
  await vi.advanceTimersByTimeAsync(3999);
  expect(reads).toBe(1);
  await act(() => vi.advanceTimersByTimeAsync(1));
  await expect(done).resolves.toEqual(sync);
  await vi.advanceTimersByTimeAsync(2000);
  expect(request).toHaveBeenCalledTimes(3);
});
