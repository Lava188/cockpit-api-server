import type { Session } from "./contracts";
import { connectorRefusals, ProfileValidationError } from "./connectors";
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
// QA-03: procurement refusals arrive as fixed codes; each one says what to change.
export const procurementErrors: Record<string, string> = {
  procurement_quote_mismatch: "Tổng tối đa thấp hơn tổng báo giá, hoặc số lượng/tiền tệ khác báo giá.",
  procurement_quote_expired: "Báo giá đã hết hạn. Hãy lấy báo giá mới.",
  procurement_replay_mismatch: "Báo giá này đã được dùng cho một lô với tham số khác. Hãy lấy báo giá mới.",
  procurement_purchases_stopped: "Đang dừng mua mới. Cho phép mua mới trước khi tạo lô.",
  procurement_emergency_connection_stop: "Đang dừng khẩn cấp kết nối nhà cung cấp.",
  procurement_per_purchase_cap: "Vượt trần mỗi lần mua của chính sách.",
  procurement_batch_quantity_cap: "Vượt số lượng tối đa mỗi lô của chính sách.",
  procurement_period_cap: "Vượt trần chi trong kỳ của chính sách.",
  procurement_exposure_cap: "Vượt trần exposure của ví.",
  procurement_buyer_exposure_cap: "Vượt trần exposure cho mỗi Buyer.",
  procurement_unsold_units_cap: "Vượt số đơn vị chưa bán tối đa.",
  procurement_insufficient_balance: "Số dư ví nhà cung cấp không đủ sau các khoản đang giữ.",
  procurement_policy_missing: "Tài khoản chưa có chính sách mua được duyệt.",
  procurement_policy_revoked: "Chính sách mua đã bị thu hồi.",
  procurement_policy_expired: "Chính sách mua đã hết hiệu lực.",
  procurement_offer_not_authorized: "SKU này không nằm trong chính sách của tài khoản.",
  procurement_scope_mismatch: "Tiền tệ hoặc môi trường của tài khoản, ví và SKU không khớp chính sách.",
  procurement_environment_realm_mismatch: "Nhà cung cấp thử nghiệm không được cấp nguồn cho phạm vi bán thật.",
  procurement_provider_policy_disabled: "Chính sách nhà cung cấp nguồn đang tắt.",
  procurement_not_cancellable: "Chỉ hủy được job chưa gửi tới nhà cung cấp.",
  procurement_connector_not_configured: "Backend chưa cấu hình connector cho nhà cung cấp này (PROCUREMENT_CONNECTORS).",
  procurement_supplier_quote_unavailable: "Nhà cung cấp không trả báo giá. Hãy thử lại sau.",
  // Task 3.8 supplier catalog and manual purchases.
  procurement_supplier_code_taken: "Mã nhà cung cấp này đã tồn tại. Hãy chọn mã khác.",
  procurement_supplier_identity_immutable: "Không đổi được mã, hình thức mua, khóa kết nối hay môi trường của nhà cung cấp. Hãy tạo nhà cung cấp mới.",
  procurement_manual_supplier: "Nhà cung cấp mua thủ công không có tài khoản, đồng bộ hay mua tự động.",
  procurement_account_exists: "Tài khoản mua hàng này đã tồn tại.",
  procurement_wallet_currency_immutable: "Ví này đã có tiền tệ khác. Hãy dùng mã ví khác.",
  procurement_catalog_sync_owned: "Danh mục của nhà cung cấp API được đồng bộ tự động, không sửa tay.",
  procurement_catalog_duplicate_code: "Danh mục nhà cung cấp trả về mã trùng. Chưa lưu gì.",
  procurement_catalog_unavailable: "Mặt hàng này không còn bán.",
  procurement_plan_version_mismatch: "Phiên bản gói phải thuộc sản phẩm đã chọn.",
  procurement_adapter_policy_unavailable: "Chính sách kết nối nguồn không còn bật. Hãy chọn lại.",
  procurement_offer_exists: "Mặt hàng này đã có gói nguồn.",
  procurement_offer_template_immutable: "Chỉ đổi được thứ tự ưu tiên và duyệt lại giá của gói nguồn.",
  procurement_catalog_price_changed: "Giá danh mục đã thay đổi. Hãy tải lại và duyệt lại giá ở tab Gói nguồn.",
  procurement_catalog_terms_changed: "Mặt hàng trong danh mục đã đổi mã hoặc tiền tệ. Gói nguồn này không dùng được nữa.",
  procurement_spend_currency_fixed: "Không đổi được loại tiền hay múi giờ của hạn mức. Chỉ đổi được số tiền.",
  procurement_currency_mismatch: "Tiền tệ phải trùng với gói nguồn.",
  procurement_purchase_time_out_of_range: "Thời điểm mua phải trong 30 ngày gần đây và không ở tương lai.",
  procurement_payment_ref_conflict: "Mã giao dịch này đã được ghi nhận với số liệu khác.",
  procurement_source_already_linked: "Nguồn này đã gắn với một lần mua khác.",
  procurement_source_mismatch: "Nguồn không khớp lần mua (sai sản phẩm, loại nguồn hoặc tham chiếu).",
  procurement_purchase_fully_linked: "Lần mua này đã nhập đủ số nguồn.",
  procurement_daily_cap: "Mua tự động bị chặn: khoản này làm vượt hạn mức chi tự động trong ngày.",
  procurement_supplier_catalog_unavailable: "Không đọc được danh mục nhà cung cấp. Danh mục hiện tại được giữ nguyên.",
  procurement_quantity_out_of_range: "Số lượng nằm ngoài giới hạn mua của mặt hàng.",
  procurement_catalog_snapshot_stale: "Đã có lần đồng bộ mới hơn. Danh mục hiện tại được giữ nguyên.",
  procurement_alert_recipient_disabled: "Chat ID đang tắt. Bật lại trước khi gửi thử.",
  procurement_purchase_ordinal_occupied: "Vị trí này của lần mua đã có nguồn khác. Hãy tải lại danh sách.",
  procurement_already_resolved: "Đơn đã được xử lý.",
  procurement_live_worker_lease: "Worker đang xử lý.",
  procurement_relookup_active: "Đang tra lại đơn.",
  procurement_job_not_resolvable: "Trạng thái hiện tại chưa cho phép xử lý đơn.",
  procurement_hold_not_held: "Khoản tiền này không còn được giữ.",
  procurement_resolution_replay_mismatch: "Mã yêu cầu đã được dùng với nội dung khác.",
  procurement_charge_evidence_conflict: "Thông tin đã ghi nhận về khoản trừ hoặc hàng nhận mâu thuẫn với thao tác này.",
  procurement_goods_not_linked: "Hãy nhập ít nhất một mặt hàng đã nhận trước khi xác nhận.",
  procurement_goods_already_linked: "Đơn đã có hàng nhập tay, hãy chọn Đã nhận hàng",
  procurement_source_validation_failed: "Nguồn đã nhập không còn dùng được, kiểm tra lại nguồn",
  procurement_balance_evidence_required: "Hãy kiểm tra loại bằng chứng, số dư và xác nhận đối chiếu.",
  procurement_charge_required: "Hãy nhập số tiền thực bị trừ hợp lệ.",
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
      if (path === "/admin/procurement/connectors" || path.startsWith("/admin/procurement/connectors/")) {
        if ([400, 409, 422].includes(response.status)) {
          const body = await response.clone().json().catch(() => null);
          if (response.status === 422 && options.method === "POST" && body?.reason === "PROFILE_INVALID" &&
              Array.isArray(body.errors) && body.errors.length <= 100 && body.errors.every((field: unknown) =>
                field && typeof field === "object" && "path" in field && typeof field.path === "string" &&
                "message" in field && typeof field.message === "string"))
            throw new ProfileValidationError(body.errors);
          const code = body?.error?.code;
          if (typeof code === "string" && Object.hasOwn(connectorRefusals, code))
            throw new ApiError(response.status, connectorRefusals[code], code);
        }
      }
      if (path.startsWith("/admin/sources/") && ["POST", "PATCH"].includes(options.method ?? "")) {
        const body = await response.json().catch(() => null);
        const code = body?.error?.code;
        // Task 3.8: a manual purchase import refused by procurement rules keeps its fixed reason.
        const message = sourceValidationMessage(code) ?? (typeof code === "string" && Object.hasOwn(procurementErrors, code)
          ? procurementErrors[code] : undefined);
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
      if (path.startsWith("/admin/procurement/") && ([409, 503].includes(response.status) ||
        (response.status === 400 && /^\/admin\/procurement\/jobs\/[^/]+\/(resolutions|credit-actions)$/.test(path)))) {
        const body = await response.json().catch(() => null);
        const code = body?.error?.code;
        if (path.startsWith("/admin/procurement/alerts/") && response.status === 409 &&
          [code, body?.error?.reason, body?.reason].includes("ALERT_RECIPIENT_DISABLED"))
          throw new ApiError(response.status, procurementErrors.procurement_alert_recipient_disabled, "ALERT_RECIPIENT_DISABLED");
        if (typeof code === "string" && Object.hasOwn(procurementErrors, code))
          throw new ApiError(response.status, procurementErrors[code], code);
        if (typeof code === "string" && Object.hasOwn(connectorRefusals, code))
          throw new ApiError(response.status, connectorRefusals[code], code);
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
