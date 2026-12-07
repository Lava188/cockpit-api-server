import type { Session } from "./contracts";
import { desktop, desktopFetch, DesktopTransportError } from "../platform/desktop";
const sourceValidationErrors: Record<string, string> = {
  source_restore_unavailable: "The Source can no longer be restored to its existing allocation. Review access and eligibility.",
  source_endpoint_rejected: "Enter a public HTTPS API Base URL or an approved local fixture URL.",
  source_connection_failed: "Could not reach the endpoint securely. Check the Base URL and TLS.",
  source_credential_rejected: "The upstream rejected the API key or its permissions.",
  source_model_access_denied: "The upstream denied model listing. Check the API key permissions.",
  source_models_rate_limited: "The upstream rate-limited model listing. Wait before retrying.",
  source_models_timeout: "Model discovery timed out. Check upstream availability and retry.",
  source_models_too_large: "The upstream model list exceeds the 2 MiB decoded size limit. Use an endpoint that returns a smaller list.",
  source_models_malformed_json: "The upstream returned malformed JSON for model listing. Check the API Base URL or contact the provider.",
  source_models_unsupported_schema: "The upstream returned an unsupported model-list response. Check that the API Base URL serves a compatible JSON model list.",
  source_models_empty: "The upstream returned an empty model list. Check which models the API key can access.",
  source_models_failed: "The upstream refused model listing. Check the API Base URL and upstream availability.",
  source_validation_model_missing: "The upstream no longer reports that model. Discover models again.",
  source_response_failed: "The selected model did not complete a text response through the Responses API. You can choose a different reported model if a list is available.",
  source_already_imported: "This API key is already associated with a Source.",
};
export function sourceValidationMessage(code: unknown): string | undefined {
  return typeof code === "string" && Object.hasOwn(sourceValidationErrors, code) ? sourceValidationErrors[code] : undefined;
}
const customerActionErrors: Record<string, string> = {
  customer_disabled: "Enable the customer before issuing an API key.",
  entitlement_outside_customer: "The preferred subscription is outside this customer?s account.",
  package_key_scope: "The scope of a restricted package key is fixed.",
  grant_customer_disabled: "Enable this customer before granting a subscription.",
  grant_package_unavailable: "This package is no longer available for a new grant.",
  grant_source_unavailable: "The Source is no longer eligible. Review its allowance, profile, validity and assignment.",
  grant_selected_source_unavailable: "The selected Source was claimed or is no longer eligible. Choose another eligible Source.",
};
const telegramRetryErrors: Record<string,string> = {
  RETRY_UNAVAILABLE: "The checkout is no longer eligible for retry. Review its current status.",
  PAYMENT_RECONCILIATION: "The payment must be reconciled before fulfillment can resume.",
  CUSTOMER_DISABLED: "The Customer is disabled.",
  SOURCE_DISABLED: "The reserved Source is disabled.",
  INVALID_RESERVED_CLAIM: "The original reserved claim cannot be used.",
  SUBSCRIPTION_INTERVAL_ELAPSED: "The purchased validity interval has elapsed.",
  COMPATIBILITY_LOST: "The reserved Source still fails fulfillment eligibility.",
  OUTSIDE_TEST_SCOPE: "Fulfillment retry is only available for isolated Telegram test orders.",
};
export interface ExistingSource { id:string; name:string; status:string; canEnable:boolean }

export class ApiError extends Error {
  constructor(
    public statusCode: number,
    message: string,
    public code?: string,
    public source?: ExistingSource,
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
  private expired = false;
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
    this.expired = false;
    this.revision++;
    const remaining = Date.parse(session.expiresAt) - Date.now();
    if (!Number.isFinite(remaining) || remaining <= 0) {
      this.clear(true);
      return;
    }
    this.expiryTimer = setTimeout(
      () => this.clear(true),
      Math.min(remaining, 2147483647),
    );
    this.listeners.forEach(fn => fn());
  }
  clear(expired = false) {
    clearTimeout(this.expiryTimer);
    this.session = null;
    this.expired = expired;
    this.revision++;
    this.listeners.forEach((fn) => fn());
  }
  sessionRevision() {
    return this.revision;
  }
  sessionExpired() {
    return this.expired;
  }
  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }
  hasSession() {
    if (this.session && Date.parse(this.session.expiresAt) <= Date.now())
      this.clear(true);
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
    } catch (error) {
      throw new ApiError(
        0,
        error instanceof DesktopTransportError ? error.message : "Cannot reach the Admin API. Check the backend and retry.",
      );
    }
    if (revision !== this.revision)
      throw new ApiError(0, "The administrator session changed.");
    if (!response.ok) {
      if (response.status === 401 && !options.anonymous) this.clear(true);
      if (path.startsWith("/admin/sources/") && ["POST", "PATCH"].includes(options.method ?? "")) {
        const body = await response.json().catch(() => null);
        const code = body?.error?.code;
        const message = sourceValidationMessage(code);
        if (typeof code === "string" && message) {
          const source = body.error.source;
          const existing = code === "source_already_imported" && typeof source?.id === "string" &&
            /^[0-9a-f-]{36}$/i.test(source.id) && typeof source.name === "string" && typeof source.status === "string"
            ? { id:source.id, name:source.name, status:source.status, canEnable:source.canEnable === true } : undefined;
          throw new ApiError(response.status, message, code, existing);
        }
      }
      if (response.status === 409 && /^\/admin\/telegram-commerce\/checkouts\/[^/]+\/retry-fulfillment$/.test(path)) {
        const body = await response.json().catch(() => null);
        const code = body?.error?.code;
        if (typeof code === "string" && Object.hasOwn(telegramRetryErrors, code))
          throw new ApiError(response.status, telegramRetryErrors[code], code);
      }
      if (response.status === 409 && path.startsWith("/admin/customers/")) {
        const body = await response.json().catch(() => null);
        const code = body?.error?.code;
        if (typeof code === "string" && Object.hasOwn(customerActionErrors, code))
          throw new ApiError(response.status, customerActionErrors[code], code);
      }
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
    if (revision !== this.revision)
      throw new ApiError(0, "The administrator session changed.");
    return data;
  }
}
export const api = desktop ? new ApiClient("", desktopFetch) : new ApiClient();
