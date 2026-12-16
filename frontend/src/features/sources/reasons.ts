interface Reason { label: string; hint: string }

const entries: [string[], string, string][] = [
  [["CREDIT_HELD"], "Đơn đã đóng nhưng coin vẫn đang giữ", "Mở chi tiết đơn để chốt trừ hoặc trả coin."],
  [["DAILY_CAP"], "Chạm hạn mức ngày", "Kiểm tra chi tiêu và các khoản đang giữ."],
  [["PERIOD_CAP"], "Chạm trần chính sách", "Kiểm tra tổng chi theo kỳ của tài khoản."],
  [["PER_PURCHASE_CAP"], "Vượt trần mỗi lần mua", "Kiểm tra số tiền tối đa đã duyệt."],
  [["EXPOSURE_CAP"], "Đã giữ quá nhiều tiền", "Đối soát các khoản đang giữ của ví."],
  [["BUYER_EXPOSURE_CAP"], "Chạm trần giữ tiền của khách", "Xử lý các đơn đang giữ của khách."],
  [["BATCH_QUANTITY_CAP"], "Lô quá lớn", "Giảm số lượng theo chính sách."],
  [["QUANTITY_OUT_OF_RANGE"], "Số lượng ngoài khoảng", "Xem số lượng cho phép của mặt hàng."],
  [["UNSOLD_UNITS_CAP"], "Đã đủ tồn chưa bán", "Kiểm tra tồn kho trước khi mua thêm."],
  [["CONCURRENCY_CAP"], "Đủ số đơn đang chạy", "Chờ các đơn đang chạy hoàn tất."],
  [["INSUFFICIENT_BALANCE"], "Ví không đủ số dư", "Kiểm tra số dư khả dụng sau các khoản giữ."],
  [["CREDIT_INSUFFICIENT"], "Ví không đủ coin", "Kiểm tra số coin còn lại sau các khoản giữ."],
  [["BALANCE_STALE"], "Số dư đã cũ", "Cần đọc lại số dư trước khi mua."],
  [["BALANCE_MISMATCH"], "Số dư ví bị lệch", "So sánh giao dịch với số dư dự kiến."],
  [["AUTO_WALLET_NOT_VND"], "Ví không dùng được", "Mua tự động cần ví VND với đơn vị đồng."],
  [["CATALOG_PRICE_CHANGED"], "Giá danh mục đã đổi", "Rà lại và duyệt giá mặt hàng."],
  [["CATALOG_TERMS_CHANGED"], "Mặt hàng đã đổi", "So sánh mã hàng và loại tiền."],
  [["CATALOG_UNAVAILABLE"], "Mặt hàng không còn bán", "Kiểm tra trạng thái tại nhà cung cấp."],
  [["APPROVED_PRICE_MISSING"], "Thiếu giá duyệt", "Duyệt giá trước khi tạo đơn mới."],
  [["QUOTE_ABOVE_APPROVED_PRICE", "QUOTE_ABOVE_LIMIT"], "Báo giá vượt mức duyệt", "So sánh đơn giá và tổng tiền."],
  [["QUOTE_AMOUNT_MISSING", "INVALID_TOTAL", "INVALID_UNIT", "INVALID_FEE", "INVALID_DISCOUNT"], "Thiếu số tiền báo giá", "Cần đủ đơn giá, phí, giảm giá và tổng hợp lệ."],
  [["QUOTE_UNUSABLE", "QUOTE_MISMATCH"], "Báo giá không khớp", "Kiểm tra hiệu lực, số tiền và loại tiền."],
  [["QUOTE_EXPIRED"], "Báo giá đã hết hạn", "Lấy báo giá mới nếu cần mua tiếp."],
  [["QUOTE_ARITHMETIC_MISMATCH"], "Báo giá cộng không khớp (đơn giá, phí, giảm giá, tổng)", "Đối chiếu các khoản trong báo giá nhà cung cấp."],
  [["POLICY_MISSING"], "Chưa có chính sách", "Duyệt chính sách cho tài khoản."],
  [["POLICY_REVOKED"], "Chính sách đã thu hồi", "Xem lịch sử rồi duyệt lại nếu phù hợp."],
  [["POLICY_EXPIRED"], "Chính sách ngoài hiệu lực", "Kiểm tra thời gian bắt đầu và hết hạn."],
  [["POLICY_CHANGED"], "Chính sách đã đổi", "Xem bản duyệt hiện hành trước khi mua."],
  [["OFFER_NOT_AUTHORIZED"], "Mặt hàng chưa được duyệt", "Kiểm tra danh sách mặt hàng trong chính sách."],
  [["MANUAL_SUPPLIER"], "Nhà cung cấp mua thủ công", "Dùng quy trình mua thủ công."],
  [["OFFER_MISSING", "NO_PROCUREMENT"], "Thiếu cấu hình mua", "Kiểm tra mặt hàng và chính sách."],
  [["BUYER_DEMAND_DISABLED"], "Đã tắt mua theo yêu cầu", "Kiểm tra tùy chọn trong chính sách."],
  [["PILOT_NOT_ALLOWED"], "Khách chưa có quyền mua tự động", "Kiểm tra danh sách cho phép theo bot."],
  [["TERMS_CHANGED", "TERMS_OR_SCOPE_CHANGED"], "Điều khoản gói đã đổi", "Kiểm tra giá, thời hạn và phạm vi hiện hành."],
  [["BUYER_INACTIVE"], "Khách đã bị vô hiệu hóa", "Kiểm tra hồ sơ khách hàng."],
  [["SCOPE", "SCOPE_CHANGED"], "Phạm vi bán đã đổi", "Kiểm tra bot và quyền checkout."],
  [["SCOPE_MISMATCH", "ENVIRONMENT_REALM_MISMATCH"], "Cấu hình sai phạm vi", "Đối chiếu tài khoản, mặt hàng và môi trường."],
  [["PROVIDER_POLICY_DISABLED"], "Nhà cung cấp nguồn bị tắt", "Kiểm tra chính sách nguồn."],
  [["PURCHASES_STOPPED"], "Đã dừng mua mới", "Kiểm tra công tắc điều hành."],
  [["EMERGENCY_STOP"], "Đã ngắt kết nối", "Kiểm tra công tắc khẩn cấp."],
  [["CONNECTOR_CONTRACT_INVALID", "CONNECTOR_MISMATCH"], "Cấu hình kết nối không khớp", "Kiểm tra cấu hình tài khoản và phiên bản."],
  [["CONNECTOR_DENOMINATION_MISMATCH", "BALANCE_DENOMINATION_MISMATCH"], "Đơn vị tiền không khớp", "Đối chiếu loại tiền và số chữ số thập phân của ví với cấu hình."],
  [["CONNECTOR_BINDING_REVOKED"], "Kết nối đã bị thu hồi", "Kiểm tra kết nối đang gắn cho tài khoản."],
  [["CREDENTIAL_ROTATED"], "Khóa kết nối đã thay đổi", "Đối chiếu đơn gốc trước khi xử lý khoản đang giữ."],
  [["CONNECTOR_NOT_IMPLEMENTED", "FIXTURE_CONNECTOR_REQUIRES_FIXTURE_ENVIRONMENT"], "Kết nối chưa khả dụng", "Kiểm tra loại kết nối và môi trường."],
  [["LEASE_LOST"], "Đã hết lượt xử lý", "Tải lại trạng thái hiện hành."],
  [["STATE", "INTENT_CLOSED", "OPERATION_USED", "REPLAY_MISMATCH"], "Yêu cầu đã thay đổi", "Tải lại trước khi thao tác."],
  [["STOCK_AVAILABLE"], "Đã có nguồn sẵn bán", "Xem đơn và tồn kho hiện hành."],
  [["DEADLINE", "DEADLINE_PASSED", "DEADLINE_BEFORE_DISPATCH"], "Đã quá hạn", "Kiểm tra đơn đã gửi hay chưa."],
  [["CREATE_OUTCOME_UNKNOWN", "REPLAY_NOT_CONCLUSIVE"], "Chưa rõ kết quả mua", "Đối soát bằng mã đơn ban đầu."],
  [["NOT_SENT"], "Chưa gửi đơn", "Kiểm tra nguyên nhân chặn trước khi gửi."],
  [["NOT_FOUND_UNPROVEN"], "Chưa tìm thấy đơn", "Chưa đủ bằng chứng để giải phóng tiền."],
  [["LOOKUP_CONFLICT", "ORDER_ID_CONFLICT", "RECEIPT_CONFLICT"], "Bằng chứng không khớp", "Đối chiếu đơn và dữ liệu giao hàng."],
  [["REPLAY_SAME_REFERENCE"], "Tiếp tục cùng mã đơn", "Worker đang dùng mã tham chiếu ban đầu."],
  [["IDEMPOTENCY_WINDOW_CLOSED", "RELOOKUP_ONLY"], "Chỉ được tra cứu", "Kiểm tra nhà cung cấp theo mã gốc."],
  [["RECONCILE_REVIEW"], "Cần đối soát", "Mở Đơn cần xử lý và bổ sung bằng chứng."],
  [["REJECTED_CHARGE_UNPROVEN"], "Chưa rõ khoản trừ", "Đối chiếu ví dù đơn bị từ chối."],
  [["REJECTED_AFTER_CHARGE"], "Bị trừ tiền khi từ chối", "Kiểm tra giao dịch và hồ sơ tranh chấp."],
  [["SUPPLIER_REJECTED", "OUT_OF_STOCK", "INSUFFICIENT_FUNDS", "INVALID_REQUEST"], "Nhà cung cấp từ chối", "Kiểm tra hàng, số dư và báo giá tại nhà cung cấp."],
  [["DELIVERY_OVERDUE", "AWAITING_DELIVERY"], "Đang chờ giao hàng", "Kiểm tra tiến độ giao theo mã gốc."],
  [["AWAITING_CHARGE"], "Đang chờ số tiền trừ", "Xem giao dịch thực tế trước khi chốt."],
  [["CHARGE_ABOVE_APPROVED", "SUPPLIER_OVERRUN"], "Số tiền trừ vượt duyệt", "Đối soát số tiền thực và trạng thái dừng mua."],
  [["CREDIT_OVERRUN"], "Số coin bị trừ vượt mức đã duyệt", "Đối chiếu ví coin và trạng thái dừng mua."],
  [["EXCESS_DELIVERY", "NOT_DELIVERED", "SKU_MISMATCH"], "Giao hàng không khớp", "Đối chiếu số lượng và mã mặt hàng."],
  [["CREDENTIAL_ALREADY_IMPORTED", "SHARED_QUOTA"], "Nguồn đã có hoặc chung hạn mức", "Kiểm tra định danh và hạn mức nguồn."],
  [["EXPIRED_ON_DELIVERY", "VALIDITY_ENDED", "COVERAGE_INSUFFICIENT"], "Hiệu lực nguồn không đủ", "Kiểm tra hạn dùng và bằng chứng còn hiệu lực."],
  [["NO_ELIGIBLE_RESOURCE", "NOT_ELIGIBLE_FOR_OFFER_PLANS"], "Nguồn chưa đủ điều kiện bán", "Xem điều kiện gói và hạn mức nguồn."],
  [["LIVE_REVIEW_REQUIRED"], "Cần duyệt nguồn bán thật", "Mở quy trình kiểm tra nguồn hiện hành."],
  [["ADMIN_CANCELLED"], "Đã hủy đơn", "Xem lịch sử thao tác quản trị."],
  [["GOODS_RECEIVED"], "Đã nhận hàng", "Xem nguồn đã nhập và số tiền chốt."],
  [["RELOOKUP_EXHAUSTED"], "Đã tra lại 3 lần vẫn chưa rõ kết quả", "Đối chiếu đơn với nhà cung cấp."],
  [["RELOOKUP_REQUESTED"], "Admin yêu cầu tra lại", "Worker tra cứu bằng mã đơn ban đầu."],
  [["RELOOKUP_EXPIRED"], "Hết thời gian tra lại", "Đối chiếu đơn với nhà cung cấp."],
  [["CHARGE_CONFLICT"], "Số tiền bị trừ báo về không khớp lần trước", "Đối chiếu số tiền thực bị trừ."],
  [["SUPPLIER_DISPUTE"], "Bị trừ tiền nhưng không nhận hàng", "Theo dõi hoàn tiền ngoài hệ thống."],
  [["NOT_CHARGED"], "Không bị trừ tiền", "Đã giải phóng khoản giữ sau đối chiếu."],
  [["WORKER_STOPPING"], "Worker đang dừng", "Kiểm tra trạng thái worker."],
  [["WORKER_ERROR", "ERROR"], "Worker gặp lỗi", "Xem chi tiết vận hành đã lọc dữ liệu nhạy cảm."],
  [["TRANSPORT", "TIMEOUT", "ABORTED"], "Lỗi kết nối nhà cung cấp", "Kiểm tra kết nối và trạng thái đơn gốc."],
  [["MALFORMED_RESPONSE", "DUPLICATE_CODE"], "Dữ liệu nhà cung cấp không hợp lệ", "Kiểm tra báo giá, số dư hoặc dữ liệu trả về."],
  [["INVALID_OBSERVATION", "PROFILE_CHANGED"], "Không xác minh được nguồn", "Kiểm tra hồ sơ và bằng chứng của nguồn."],
  [["NOT_FOUND", "REVOKED", "EXPIRED", "SUSPENDED", "SUPPLIER_INVALID"], "Nguồn bị nhà cung cấp báo lỗi", "Kiểm tra tình trạng nguồn tại nhà cung cấp."],
  [["RECHECK_DISABLED", "NOT_RENEWABLE"], "Không kiểm tra lại được nguồn", "Kiểm tra phạm vi xác minh và cấu hình."],
];
const exact = new Map(entries.flatMap(([codes, label, hint]) => codes.map(code => [code, { label, hint }] as const)));

const fallback = { label: "Cần kiểm tra", hint: "Mở chi tiết để xem mã vận hành" };
const supplierError = { label: "Nhà cung cấp báo lỗi", hint: "Mở chi tiết để xem bước và mã lỗi." };
const preDispatchPrefix = "PRE_DISPATCH_";
const contexts = [
  ["DELIVERIES_", "Giao hàng"],
  ["LOOKUP_", "Tra cứu"],
  ["VERIFY_", "Kiểm tra nguồn"],
] as const;

export function safeReasonCode(code: string | null | undefined) {
  return code && /^[A-Z0-9_]{1,80}$/.test(code) && !/[^A-Z0-9_]/.test(code) ? code : undefined;
}

function resolve(code: string, depth: number): Reason | undefined {
  const matched = exact.get(code);
  if (matched) return matched;
  if (depth >= 4) return;
  if (/^STATE_[A-Z0-9_]+$/.test(code)) return exact.get("STATE");
  if (code.startsWith(preDispatchPrefix)) {
    const reason = resolve(code.slice(preDispatchPrefix.length), depth + 1) ?? supplierError;
    const label = reason.label.charAt(0).toLowerCase() + reason.label.slice(1);
    return { label: `Lỗi khi lấy báo giá hoặc số dư: ${label}`, hint: reason.hint };
  }
  if (code.endsWith("_REVIEW") && code.length > "_REVIEW".length) {
    const reason = resolve(code.slice(0, -"_REVIEW".length), depth + 1);
    return { label: "Cần đối soát", hint: reason?.hint ?? fallback.hint };
  }

  for (const [prefix, context] of contexts) {
    if (!code.startsWith(prefix) || code.length <= prefix.length) continue;
    const reason = resolve(code.slice(prefix.length), depth + 1);
    if (reason) return { label: reason.label, hint: `${context}: ${reason.hint}` };
    return supplierError;
  }
  if (/^(QUOTE|BALANCE)_[A-Z0-9_]+$/.test(code)) return supplierError;
  if (/^HTTP_[0-9]{3}$/.test(code)) return exact.get("TRANSPORT");
  if (/^INVALID_[A-Z0-9_]+$/.test(code)) return exact.get("MALFORMED_RESPONSE");
  if (/^IMPORT_REFUSED_[A-Z0-9]{5}$/.test(code)) return exact.get("INVALID_OBSERVATION");
}

export function workerReason(code: string | null | undefined): Reason {
  const safe = safeReasonCode(code);
  return (safe && resolve(safe, 0)) || fallback;
}
