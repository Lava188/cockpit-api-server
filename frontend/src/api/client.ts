import type { Session } from "./contracts";
import { desktop, desktopFetch, DesktopTransportError } from "../platform/desktop";
const sourceValidationErrors: Record<string, string> = {
  source_restore_unavailable: "Không còn thể khôi phục nguồn cho phân bổ hiện tại. Hãy kiểm tra quyền truy cập và điều kiện.",
  source_endpoint_rejected: "Nhập URL cơ sở API HTTPS công khai hoặc URL kiểm thử cục bộ đã được phê duyệt.",
  source_connection_failed: "Không thể kết nối an toàn. Hãy kiểm tra URL cơ sở và TLS.",
  source_credential_rejected: "Nhà cung cấp đã từ chối khóa API hoặc quyền của khóa.",
  source_model_access_denied: "Nhà cung cấp từ chối liệt kê mô hình. Hãy kiểm tra quyền của khóa API.",
  source_models_rate_limited: "Nhà cung cấp giới hạn tần suất liệt kê mô hình. Hãy đợi trước khi thử lại.",
  source_models_timeout: "Dò mô hình quá thời gian chờ. Hãy kiểm tra nhà cung cấp rồi thử lại.",
  source_models_too_large: "Danh sách mô hình vượt giới hạn 2 MiB sau giải mã. Hãy dùng điểm cuối trả về danh sách nhỏ hơn.",
  source_models_malformed_json: "Danh sách mô hình có JSON sai định dạng. Hãy kiểm tra URL cơ sở API hoặc liên hệ nhà cung cấp.",
  source_models_unsupported_schema: "Phản hồi danh sách mô hình không được hỗ trợ. Hãy kiểm tra URL cơ sở API có trả về danh sách JSON tương thích.",
  source_models_empty: "Nhà cung cấp trả về danh sách mô hình trống. Hãy kiểm tra các mô hình khóa API được phép truy cập.",
  source_models_failed: "Nhà cung cấp từ chối liệt kê mô hình. Hãy kiểm tra URL cơ sở API và tình trạng dịch vụ.",
  source_validation_model_missing: "Nhà cung cấp không còn liệt kê mô hình đó. Hãy dò lại mô hình.",
  source_response_failed: "Mô hình đã chọn chưa hoàn tất phản hồi văn bản qua Responses API. Bạn có thể chọn mô hình khác nếu có danh sách.",
  source_already_imported: "Khóa API này đã được liên kết với một nguồn.",
};
export function sourceValidationMessage(code: unknown): string | undefined {
  return typeof code === "string" && Object.hasOwn(sourceValidationErrors, code) ? sourceValidationErrors[code] : undefined;
}
const customerActionErrors: Record<string, string> = {
  customer_disabled: "Hãy bật tài khoản khách hàng trước khi cấp khóa API.",
  entitlement_outside_customer: "Gói ưu tiên không thuộc tài khoản khách hàng này.",
  package_key_scope: "Phạm vi của khóa giới hạn theo gói là cố định.",
  grant_customer_disabled: "Hãy bật tài khoản khách hàng này trước khi cấp gói đăng ký.",
  grant_package_unavailable: "Gói này không còn khả dụng để cấp mới.",
  grant_source_unavailable: "Nguồn không còn đủ điều kiện. Hãy kiểm tra hạn mức, hồ sơ, hiệu lực và lượt gán.",
  grant_selected_source_unavailable: "Nguồn đã chọn đã được giữ chỗ hoặc không còn đủ điều kiện. Hãy chọn nguồn đủ điều kiện khác.",
};
const telegramRetryErrors: Record<string,string> = {
  RETRY_UNAVAILABLE: "Phiên thanh toán không còn đủ điều kiện thử lại. Hãy kiểm tra trạng thái hiện tại.",
  PAYMENT_RECONCILIATION: "Cần đối soát thanh toán trước khi tiếp tục giao gói.",
  CUSTOMER_DISABLED: "Tài khoản khách hàng đã bị tắt.",
  SOURCE_DISABLED: "Nguồn đã giữ chỗ đang bị tắt.",
  INVALID_RESERVED_CLAIM: "Không thể dùng lượt giữ hạn mức ban đầu.",
  SUBSCRIPTION_INTERVAL_ELAPSED: "Thời hạn đã mua đã hết.",
  COMPATIBILITY_LOST: "Nguồn đã giữ chỗ vẫn chưa đủ điều kiện giao gói.",
  OUTSIDE_TEST_SCOPE: "Chỉ có thể thử giao lại với đơn Telegram kiểm thử biệt lập.",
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
    : "Yêu cầu thất bại. Hãy thử lại.";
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
        throw new Error("Địa chỉ API quản trị phải dùng HTTPS hoặc HTTP loopback.");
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
    if (!/^\/admin\//.test(path)) throw new Error("Đường dẫn API không được hỗ trợ.");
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
        error instanceof DesktopTransportError ? error.message : "Không kết nối được API quản trị. Hãy kiểm tra máy chủ rồi thử lại.",
      );
    }
    if (revision !== this.revision)
      throw new ApiError(0, "Phiên quản trị đã thay đổi.");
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
            400: "Có trường không hợp lệ. Hãy kiểm tra biểu mẫu rồi thử lại.",
            401: options.anonymous
              ? "Sai tên đăng nhập hoặc mật khẩu."
              : "Phiên đăng nhập đã hết hạn hoặc bị thu hồi. Hãy đăng nhập lại.",
            403: "Truy cập bị từ chối. Yêu cầu quyền quản trị hoặc kết nối HTTPS.",
            404: "Bản ghi này không còn khả dụng.",
            409: "Thay đổi này xung đột với bản ghi hiện có hoặc trạng thái hiện tại.",
            429: "Đã thử quá nhiều lần. Hãy đợi trước khi thử lại.",
          } as Record<number, string>
        )[response.status] ||
          "API quản trị chưa thể hoàn tất yêu cầu. Hãy thử lại sau ít phút.",
      );
    }
    const data = await response.json();
    if (revision !== this.revision)
      throw new ApiError(0, "Phiên quản trị đã thay đổi.");
    return data;
  }
}
export const api = desktop ? new ApiClient("", desktopFetch) : new ApiClient();
