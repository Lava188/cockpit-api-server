import type { Session } from "./contracts";
export class ApiError extends Error {
  constructor(
    public statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}
export function errorText(error: unknown) {
  return error instanceof Error
    ? error.message
    : "The request failed. Try again.";
}
export class ApiClient {
  private session: Session | null = null;
  private revision = 0;
  private expiryTimer: ReturnType<typeof setTimeout> | undefined;
  private listeners = new Set<() => void>();
  constructor(
    private base = import.meta.env.VITE_ADMIN_API_ORIGIN || "",
    private transport: typeof fetch = (...args) => fetch(...args),
  ) {
    if (base) {
      const url = new URL(base);
      if (
        url.pathname !== "/" ||
        url.search ||
        url.hash ||
        url.username ||
        url.password ||
        (url.protocol !== "https:" &&
          !(
            url.protocol === "http:" &&
            ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
          ))
      )
        throw new Error("Admin API origin must use HTTPS or loopback HTTP.");
    }
  }
  setSession(session: Session | null) {
    if (!session) {
      this.clear();
      return;
    }
    clearTimeout(this.expiryTimer);
    this.session = session;
    this.revision++;
    const remaining = Date.parse(session.expiresAt) - Date.now();
    if (!Number.isFinite(remaining) || remaining <= 0) {
      this.clear();
      return;
    }
    this.expiryTimer = setTimeout(
      () => this.clear(),
      Math.min(remaining, 2147483647),
    );
    this.listeners.forEach(fn => fn());
  }
  clear() {
    clearTimeout(this.expiryTimer);
    this.session = null;
    this.revision++;
    this.listeners.forEach((fn) => fn());
  }
  sessionRevision() {
    return this.revision;
  }
  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }
  hasSession() {
    if (this.session && Date.parse(this.session.expiresAt) <= Date.now())
      this.clear();
    return !!this.session;
  }
  async request<T>(
    path: string,
    options: { method?: string; body?: unknown; anonymous?: boolean; signal?: AbortSignal } = {},
  ): Promise<T> {
    if (!/^\/admin\//.test(path)) throw new Error("Unsupported API path");
    const token = options.anonymous
      ? undefined
      : this.hasSession()
        ? this.session?.token
        : undefined;
    const revision = this.revision;
    let response: Response;
    try {
      response = await this.transport(this.base.replace(/\/$/, "") + path, {
        method: options.method || "GET",
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        signal: options.signal,
        headers: {
          Accept: "application/json",
          ...(options.body === undefined
            ? {}
            : { "Content-Type": "application/json" }),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        ...(options.body === undefined
          ? {}
          : { body: JSON.stringify(options.body) }),
      });
    } catch {
      throw new ApiError(
        0,
        "Cannot reach the Admin API. Check the backend and retry.",
      );
    }
    if (!options.anonymous && revision !== this.revision)
      throw new ApiError(0, "The administrator session changed.");
    if (!response.ok) {
      if (response.status === 401 && !options.anonymous) this.clear();
      throw new ApiError(
        response.status,
        (
          {
            400: "Invalid fields. Check the form and try again.",
            401: options.anonymous
              ? "Invalid login or password."
              : "Your session expired or was revoked. Sign in again.",
            403: "Access denied. Administrator authorization or HTTPS is required.",
            404: "This record is no longer available.",
            409: "This change conflicts with an existing record or its current state.",
            429: "Too many attempts. Wait before trying again.",
          } as Record<number, string>
        )[response.status] ||
          "The Admin API could not complete this request. Retry shortly.",
      );
    }
    const data = await response.json();
    if (!options.anonymous && revision !== this.revision)
      throw new ApiError(0, "The administrator session changed.");
    return data;
  }
}
export const api = new ApiClient();
