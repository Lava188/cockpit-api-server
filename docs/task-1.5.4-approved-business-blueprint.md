# Task 1.5.4A — Business blueprint đã được Project Owner phê duyệt

> Task 2.2R updates the model-right portion of R09 and new-sale eligibility for new Source-driven subscriptions. The dedicated allowance, purchased terms, technical compatibility and upstream authorization requirements still apply. The rules below record the original explicit-rights baseline. [Task 2.2R](task-2.2r-source-driven-model-access.md)

**Chỉ audit/thiết kế.** Không phải chức năng đã triển khai. Checkpoint kiểm tra: `c934c4246284fd590a1133162cb7a231829eb3fe` — Task 1.5.3 + F01–F02. Baseline cô lập đạt 165/165 (156 lá, 9 cha), ngày 27/11/2026, Asia/Ho_Chi_Minh. R01–R13 dưới đây lấy từ yêu cầu Project Owner, thay thế yêu cầu cũ khi mâu thuẫn; các lựa chọn kỹ thuật và vấn đề chưa quyết định được ghi riêng.

## 1. Mô hình kinh doanh

Shop TNS bán quyền truy cập AI Agent theo Product, Service Tier và duration. Mỗi lần mua thành công tạo gói sở hữu độc lập, có Source/allowance độc lập và Restricted TNS API Key mặc định. Khách nhận TNS Key và Gateway Base URL, dùng đúng các khả năng và allowance upstream đã được xác minh. Không có Credit bắt buộc, token/request quota thương mại do Shop đặt, output cap thương mại hay phí từng request. Metered API hoãn lại.

## 2. Các quy tắc bắt buộc R01–R13

| ID | Quy tắc đã duyệt | Hệ quả bắt buộc trong thiết kế |
| --- | --- | --- |
| R01 | Mỗi Plan đang bán hiển thị số lượng còn mua được, suy ra từ allowance upstream độc lập đủ điều kiện. Một Source có thể phù hợp nhiều duration nhưng allowance chỉ giữ/cấp một lần cùng lúc. | COUNT DISTINCT canonical allowance unit; không stock counter thủ công, không cộng stock của các Plan chồng lấn. |
| R02 | Chỉ khởi tạo mua khi có stock tương thích. Số hiển thị chỉ tham khảo; checkout phải kiểm tra và giữ stock atomically trong PostgreSQL. | Cache không cấp quyền checkout; lần mua cuối phải tranh chấp cùng một inventory claim. |
| R03 | Giữ Source tương thích **trước** khi phát yêu cầu thanh toán. Thời hạn ban đầu **10 phút, cấu hình được**. Chỉ giải phóng expired/cancelled/unpaid sau xử lý payment state an toàn. | Reservation là inventory operation; không tái dùng Credit reservation. Hết giờ cục bộ không chứng minh upstream chưa thu tiền. |
| R04 | Không có Customer tự activation. Thanh toán thành công đã xác minh kích hoạt fulfillment/activation tự động. Không tạo gói mua thông thường nhưng chưa active. | Tạo Entitlement ACTIVE cùng allocation trong fulfillment; paid-but-unfulfilled nằm ở Order/obligation, không giả thành pending package. |
| R05 | `starts_at = verified_payment_success_at`; `expires_at = starts_at + immutable_plan_duration_seconds`. Timestamp phải đáng tin, không do client tự gửi; không đổi sang thời gian fulfillment muộn hơn. | Ghi riêng payment succeeded/received/verified/fulfilled/delivered times; delay/failure không được che bằng đổi validity. |
| R06 | Mỗi gói mua thành công có một Restricted TNS Key mặc định, khóa đúng Entitlement sở hữu. Vẫn hỗ trợ additional Universal Keys và policy hiện có. | Default package key được tạo cùng transaction; replay không cấp trùng. Không lưu plaintext để đọc lại hash. |
| R07 | Mỗi Entitlement độc lập có dedicated Source tương thích và allowance độc lập. Credential khác nhau chưa đủ chứng minh allowance khác. | Một authority claim theo canonical allowance ngăn reservation/allocation trùng, kể cả Source alias. |
| R08 | Lọc compatibility trước; ưu tiên MANUAL, rồi EXTERNAL_PURCHASED; cùng loại chọn validity còn lại ngắn nhất nhưng đủ toàn duration + checkout safety window; sau đó Admin priority và stable ID. | Giá/độ ngắn không được thắng mandatory rights. Không dùng thứ tự priority cũ thay cho validity. |
| R09 | Source đáp ứng immutable Product, Tier, Model Rights và declared required capabilities của gói đã mua. Không downgrade/omission, không chỉ so tên model/Tier. | Evidence có scope/version; thiếu hoặc unknown mandatory requirement phải fail closed. |
| R10 | Không thêm mandatory Credit, Shop token/request/output quotas hoặc per-request charges. Giữ security/infrastructure safeguards. | Rate/body/time/frame bounds kỹ thuật hiện có không phải allowance thương mại; không khôi phục BILLING_* caps. |
| R11 | Tôn trọng quota/reset bình thường của upstream. Không thay Source khỏe chỉ vì hết allowance, không quota-triggered POST retry hoặc tự mua allowance bổ sung. | Trả operational outcome phù hợp; health/replacement ngoài phạm vi 1.5.4, thuộc 1.5.6. |
| R12 | Không tự đưa Source đã allocated về public stock cho Customer khác. Giữ historical-owner restriction. Expired/revoked allocation phải review trước reuse. | Historical ownership trên Source và allowance aliases là ràng buộc lâu dài; release assignment không xóa quyền sở hữu cũ. Cross-Customer reuse cần chính sách riêng được duyệt. |
| R13 | Xử lý late payment, duplicate callback, reservation expired, Source unavailable và failed fulfillment an toàn; không lấy allocation người khác, không cấp trùng Entitlement hoặc thu tiền lần nữa do lỗi local. | Ghi obligation có provenance, recovery/refund phải tường minh. Mức compensation/refund chưa được duyệt. |

## 3. Những yêu cầu cũ bị thay thế

| Quan niệm trước | Quy tắc có hiệu lực mới | Phần vẫn giữ |
| --- | --- | --- |
| Admin grant pending Subscription không cần Order/payment/reservation (Task 1.5.2) | R02–R04: đường bán mới chỉ qua reservation → verified payment → fulfillment | Pending cũ giữ nguyên, không tự active/xóa/chuyển thành khoản đã thu. |
| Hỗ trợ immediate hoặc delayed/manual activation trong tương lai | R04: tự động activation sau verified payment; không Customer activation endpoint độc lập | Revocation và lịch sử vẫn có; activation API cũ đang 503 tiếp tục bị khóa. |
| Thời hạn bắt đầu khi activation có Source sẵn sàng; thiết kế cũ dùng clock lúc fulfill | R05: payment-success timestamp là đầu validity | Source phải ready trước invoice và revalidate khi fulfill; lỗi muộn thành obligation. Không dùng fulfillment time thay payment time. |
| Key có thể tạo riêng, mặc định Universal | R06: default package key phải Restricted gắn đúng gói khi fulfill | Additional Universal Key vẫn tồn tại, có chính sách riêng. |
| Chọn Source theo Customer coverage/priority | R07–R09: dedicated allowance/Entitlement; MANUAL → validity đủ ngắn nhất → priority → ID | Security allowlist, ownership, encryption và explicit mapping được tái sử dụng. |
| Financial Credit reservation/admission | R03/R10: inventory hold không phải Credit hold, execution không charge token | Toàn bộ lịch sử tài chính và quyền đọc được bảo toàn. |

`docs/subscription-gateway-integration.md` là tài liệu lịch sử 1.5.3, vẫn giữ nguyên trong audit này. Đoạn activation-time validity và thứ tự lock cũ trong đó không còn là authority cho business mới; thay bằng thiết kế 1.5.4A này và [technical design](task-1.5.4-technical-design.md). Các nguyên tắc Source độc lập, no retries, secure transport, purchased rights và immutable attribution vẫn được giữ.

## 4. Luồng chuẩn và luồng ngoại lệ

```mermaid
flowchart LR
  C[Catalog đủ điều kiện] --> S[Stock theo allowance độc lập]
  S --> R[Checkout atomically giữ Source 10 phút]
  R --> P[Phát payment request sau commit]
  P --> V[Payment success đã xác minh]
  V --> F[Transaction fulfillment]
  F --> A[Allocation + ACTIVE Entitlement + Restricted Key]
  A --> D[Delivery sau commit]
  V --> X[Paid nhưng chưa fulfill: obligation/review]
```

Luồng chuẩn không tạo purchased-but-inactive Entitlement. Thanh toán ngoài hệ thống, database commit và key delivery là ba miền lỗi khác nhau. Delay callback không làm dịch validity sang tương lai; Source không đủ điều kiện không được bù bằng Source của khách khác. Delivery thất bại không tạo Entitlement mới.

## 5. Phân biệt availability

1. Published version: phiên bản PUBLISHED trong catalog.
2. New-sale eligibility: Customer/catalog active và tất cả immutable model rights đủ điều kiện theo F01.
3. Purchasable stock: số distinct allowance units có compatibility/evidence/validity và ownership hợp lệ, chưa held/allocated/review.
4. Checkout authority: transaction PostgreSQL đã giữ đúng một unit, không phải stock read hoặc current_version_id.
5. Fulfillment readiness: payment đã xác minh, hold/Source còn hợp lệ, deployment cho phép fulfillment; sau đó mới commit ACTIVE.
6. Execution authority: admission và dispatch riêng, không suy ra từ purchase hoặc discovery.

Khi Gateway maintenance: `purchase_enabled=false`, không yêu cầu tiền thật hoặc bắt đầu paid validity. Có thể hiển thị stock kỹ thuật tham khảo cùng lý do MAINTENANCE; không gọi đó là mua được ngay. Mọi implementation B–G chỉ dùng synthetic payment/mock upstream tới khi checkpoint được chấp nhận. Production còn cần approval riêng, compatibility upstream thật, commercial authorization và operational readiness.

## 6. Các quyết định chưa được phê duyệt

| ID | Quyết định cần Owner/technical review | Đề xuất an toàn trong khi chờ |
| --- | --- | --- |
| Q01 | Provider/adapter nào được hỗ trợ, chứng cứ canonical allowance và quyền thương mại | Không coi label/fingerprint hoặc khai báo Admin là bằng chứng độc lập; unknown không vào stock. |
| Q02 | Evidence freshness TTL, checkout safety margin bổ sung và khả năng invoice expiry/cancel/finality của provider | Hold local 10 phút là đã duyệt; các khoảng khác chưa hardcode. Không chứng minh an toàn payment thì quarantine, không tự release. |
| Q03 | Cách xác thực payment-success timestamp khi provider không có timestamp đáng tin, clock skew, callbacks mất thứ tự | Adapter không đủ authority thì không mở bán; không lấy received_at làm succeeded_at. |
| Q04 | Late payment, paid-but-unfulfilled, thời gian dịch vụ đã mất do delay, refund/compensation | Ghi obligation và thời gian thực; không tự gia hạn, đổi giá, thu thêm hoặc quyết định số tiền refund. |
| Q05 | Kênh delivery bảo mật và chính sách controlled key rotation sau response mất | Đề xuất transient generation + commit + one-time disclosure; không recover hash/không plaintext at rest; chi tiết ở technical design. |
| Q06 | Reuse cho cùng Customer sau allocation hết hạn/revoke, credential rotation và alias merge | Không tự public restock. Cùng Customer cũng phải review; cross-Customer reuse chưa được phép. |
| Q07 | Mức freshness/capability loss sau bán, xử lý Source invalid và SLA | Dừng operational access theo rule, ghi obligation/review; không tự replacement hoặc bù allowance. |
| Q08 | Public purchase authentication và idempotency contract, observability retention | Thiết kế Customer-auth riêng cho checkout; không nhận customerId từ body. Chưa thêm Dashboard/Bot/payment adapter. |

R01–R13 không phải câu hỏi cần duyệt lại. Các Q là phần chưa được quyết định hoặc lựa chọn kỹ thuật đề xuất, không chặn việc hoàn thành audit, nhưng chặn những milestone/real release phụ thuộc.
