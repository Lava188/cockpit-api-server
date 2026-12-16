import { useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import { connectorsPath } from "../../api/connectors";

interface SupplierResult { QUOTE: "quote"; CATALOG_SYNC: "sync" }
type Kind = keyof SupplierResult;
interface Pending<K extends Kind> {
  pending: true; kind: K; requestId: string; state: "QUEUED"; pollPath: string;
}
interface QueuedResult<K extends Kind, T> {
  testId: string; kind: K; state: "QUEUED" | "RUNNING" | "PASSED" | "FAILED" | "EXPIRED";
  result: (Partial<Record<SupplierResult[K], T>> & { errors?: { code: string; message: string }[] }) | null;
}

function pause(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, 2000);
    signal.addEventListener("abort", abort, { once: true });
  });
}

export function useSupplierRequest<K extends Kind, T extends object>(kind: K, resultKey: SupplierResult[K], timeoutMessage: string) {
  const active = useRef<AbortController | null>(null);
  const [queued, setQueued] = useState(false);
  useEffect(() => () => {
    active.current?.abort();
    active.current = null;
  }, []);
  const request = async (path: string, body: unknown): Promise<T> => {
    active.current?.abort();
    setQueued(false);
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    const timeout = new Error(timeoutMessage);
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const aborted = new Promise<never>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    const invalid = "API quản trị trả về kết quả yêu cầu không hợp lệ.";
    const run = async (): Promise<T> => {
      const response = await api.request<T | Pending<K>>(path, { method: "POST", body, signal });
      signal.throwIfAborted();
      if (!response || typeof response !== "object") throw new Error(invalid);
      if (!("pending" in response) || response.pending !== true) return response as T;
      if (response.kind !== kind || response.state !== "QUEUED" ||
          typeof response.requestId !== "string" || !response.requestId) throw new Error(invalid);
      const pollPath = connectorsPath + "/tests/" + encodeURIComponent(response.requestId);
      if (response.pollPath !== pollPath) throw new Error(invalid);
      setQueued(true);
      deadline = setTimeout(() => controller.abort(timeout), 120000);
      for (;;) {
        await pause(signal);
        const progress = await api.request<QueuedResult<K, T>>(pollPath, { signal });
        signal.throwIfAborted();
        if (progress?.testId !== response.requestId || progress.kind !== kind) throw new Error(invalid);
        switch (progress.state) {
          case "QUEUED":
          case "RUNNING": break;
          case "PASSED": {
            const payload: Partial<Record<SupplierResult[K], T>> | null = progress.result;
            const result = payload?.[resultKey];
            if (!result || typeof result !== "object") throw new Error(invalid);
            return result;
          }
          case "FAILED": {
            const message = progress.result?.errors?.[0]?.message;
            throw new Error(typeof message === "string" && message.trim() ? message : "Nhà cung cấp chưa hoàn tất yêu cầu.");
          }
          case "EXPIRED": throw timeout;
          default: throw new Error(invalid);
        }
      }
    };
    try {
      return await Promise.race([run(), aborted]);
    } catch (error) {
      if (signal.aborted && signal.reason === timeout) throw timeout;
      throw error;
    } finally {
      clearTimeout(deadline);
      if (active.current === controller) {
        active.current = null;
        setQueued(false);
      }
    }
  };
  return { request, queued };
}
