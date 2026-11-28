# Task 1.5.4D — Verified Payment, Dedicated Allocation & Immediate Fulfillment

## Hợp đồng và checkpoint

Task C và F01 đã được commit tại `4a7b090d37c5de3f3a4f2df93d7212f71942b697`, parent `47263fb394bbf6441f12543a818947fbca98eea5`. Subject thực tế là “Dedicated Allocation & Immediate Fulfillment”. Nội dung 161 tệp khớp từng byte với phần source trong ZIP Task C Final Patch đã duyệt. Kiểm tra đủ 194 mục manifest và các hash migration 001–018. Snapshot cô lập chạy `npm test` đạt 212/212 mục, gồm 200 lá và 12 cha. R01–R13 tiếp tục là cơ sở nghiệp vụ. [Business blueprint](task-1.5.4-approved-business-blueprint.md)

| Phụ thuộc | Phân loại | Mutation authority và cách bảo toàn |
| --- | --- | --- |
| `commerce_orders`, Order events, migration 017 | EXTEND | Giữ snapshot, khóa advisory, generation và attempt. Verifier có quyền chuyển claim blocking sang paid. Fulfillment chuyển cùng claim sang ALLOCATED. |
| `commerce_expire_fixture`, migration 018, worker | KEEP | Poll 5 giây và backoff giữ nguyên. Worker chỉ chọn pending. Paid và allocated nằm ngoài tập xử lý nên lịch retry cũ theo generation mất hiệu lực vận hành. |
| Exposure, cancellation và reconciliation | EXTEND | Exposure theo attempt và deadline gốc 600 giây. Reconciliation non-payment kiểm tra mọi payment fact đã commit trước khi có thể release. |
| Source identity, endpoint và readiness 015–017, compatibility.ts, upstream-policy.ts | KEEP | Giữ policy và predicate compatibility, cả ràng buộc review legacy F01. Source disable lấy advisory và khóa Source row. |
| Catalog publication/retirement, migration 006 và 011–012 | KEEP | Khóa Plan, Version, Product, Category, Tier và Model Rights. Dùng version cố định của Order và kiểm tra trạng thái vận hành Product và toàn bộ Model Rights khi fulfill. |
| Customer disable, Admin management | KEEP | Writer dùng Customer row lock. Fulfillment và reissue dùng khóa tương thích với thứ tự row của Customer. |
| Source Assignment, 014 và sources.module.ts | ISOLATE | Protected fulfillment thêm assignment provenance. Mutations legacy vẫn bị tắt và normal role chỉ đọc. |
| Entitlements, 006–007 và 011–014 | EXTEND | Giữ các branch lịch sử. Branch paid bắt buộc nguồn gốc payment/allocation có constraint. `catalog_revoke` giữ cơ chế revoke hiện tại và khóa Entitlement. Các quyền Credit vẫn giữ ranh giới cũ. |
| API Keys và policy/admin revocation | EXTEND | Dùng chung CSPRNG/HMAC. Trigger bảo vệ phạm vi key fulfillment. Reissue qua fixture chuyên biệt. |
| Candidate discovery 013 | ISOLATE | Candidate fixture kiểm tra provenance, scope và interval đã commit. Candidate Gateway loại branch synthetic. |
| Admin auth, pagination, grants và startup | EXTEND | Giữ guards hiện hành, thêm API đọc metadata có giới hạn, schema checksum và quyền đúng đối tượng. |
| Payment provider, Customer-facing delivery, Gateway dispatch | DEFER | Các thao tác synthetic chỉ được cấp quyền trong harness. Task E phải thực thi admission theo dedicated allocation. |

## Lược đồ và giao dịch

```mermaid
erDiagram
  commerce_orders ||--o{ commerce_order_events : history
  commerce_orders ||--o{ commerce_payment_facts : exact_attempt
  commerce_payment_facts ||--o{ commerce_payment_events : verified_events
  commerce_payment_facts ||--o| commerce_fulfillment_retries : retry_state
  commerce_orders ||--o| commerce_fulfillments : same_claim
  commerce_payment_facts ||--o| commerce_fulfillments : canonical_payment
  commerce_fulfillments ||--|| entitlements : purchased_subscription
  commerce_fulfillments ||--|| source_assignments : ownership_history
  commerce_fulfillments ||--|{ commerce_delivery_keys : key_generations
  commerce_delivery_keys ||--|| api_keys : restricted_key
```

Transaction A ghi payment fact synthetic bất biến, tách event identity với transaction identity. Khóa provider/realm/transaction chỉ gắn một Order. Event có khóa provider/realm/event và digest riêng. Replay tương đương trả lại fact cũ. Mâu thuẫn về digest, binding, số tiền, currency hoặc timestamp bị từ chối. Các transaction hợp lệ bổ sung được giữ với nghĩa vụ review và Order chỉ có một payment canonical. Số tiền dùng BIGINT và biểu diễn chuỗi thập phân. Sai giá, sai currency và gói miễn phí được giữ ở nhánh review.

Payment success dùng giờ tin cậy từ verifier fixture. Cửa sổ hợp lệ là `exposure_authorized_at <= succeeded_at < payment_deadline`. Timestamp tương lai bị từ chối và timestamp trước khi được cấp quyền thanh toán không có thẩm quyền fulfillment. Receipt, verification, activation, fulfillment và acknowledgment được lưu ở các thời điểm riêng. Callback đến trễ có thể hoàn tất khi success nằm trong cửa sổ và claim còn blocking. Payment sau deadline hoặc sau release có exception lưu bền. Order đã release giữ trạng thái cũ và không lấy lại allowance đã dành cho đơn khác.

Transaction B đọc fact đã commit. PostgreSQL kiểm tra transaction ID để fixture cũng không gộp ghi payment và fulfillment vào cùng giao dịch. B khóa, đọc lại và kiểm tra chính nguồn của reservation, ghi assignment, ACTIVE Subscription, Restricted Key, receipt bất biến và delivery generation đầu, rồi chuyển Order sang FULFILLED. `claim_state` sinh ALLOCATED trên cùng Order. Một partial unique index bao phủ RESERVED, QUARANTINED và ALLOCATED. FK ghép ràng buộc Customer, Order/generation, Product/Version, Source/allowance/profile/credential, Entitlement và assignment. Deferred constraints xác nhận fact, Order, receipt, activation, key và sự kiện commit đồng bộ. Giao dịch B lỗi sẽ rollback toàn bộ các bản ghi đó. Payment fact từ A vẫn truy vấn được.

Grant actor có thể NULL khi activation do fulfillment tự động có provenance. Legacy Credit giữ equality giữa starts_at và activated_at và giữ Admin actor. Historical pending/revoked giữ nguyên các ngày và actor, vẫn không đủ điều kiện candidate. Branch paid có `starts_at = succeeded_at`, `expires_at = succeeded_at + duration_seconds`, `activated_at = fulfilled_at`. Gói đã qua expires_at chuyển review. Subscription paid có số dư và dự trữ Credit bằng 0, không tạo Ledger, Credit reservation hay legacy debit.

## Compatibility, khóa và recovery

Fulfillment dùng lại `commerce_compatibility_at`. Hạn Source và profile phải vượt expiry của gói cộng margin nghiêm hơn giữa snapshot và policy hiện hành. Không thêm cửa sổ checkout mới. Product và tất cả purchased models phải hoạt động và có protocol hỗ trợ. Các capability, mapping, reviewed evidence, profile/credential, allowance, endpoint và trust policy vẫn phải khớp. Chỉ bỏ các điều kiện riêng cho new sale. Publish phiên bản mới, retire phiên bản cũ hay thay tình trạng bán của Category/Plan/Tier không làm đổi quyền đã mua. Dispute hoặc bất nhất ownership vẫn chặn fulfillment. Sau allocation, claim và assignment lịch sử tiếp tục loại allowance cùng aliases khỏi stock khi Subscription hết hạn/revoke, Source disable hoặc Customer disable.

Các protected transactions lấy advisory 725190133 trước và yêu cầu READ COMMITTED. B xác định payment/Order bất biến, sau đó khóa Customer, Catalog theo thứ tự của Task C, Source, readiness, provider, allowance rồi Order. Identity và adapter policy writers cùng dùng advisory. Catalog và Customer có đường ghi trực tiếp được fence bằng row locks. Reissue và disclosure khóa Customer, Entitlement, delivery generation rồi API Key. Revoke Entitlement và revoke Key đã có row locks tương ứng. Entitlement và key mới do B tạo không tranh row hiện có. Writer owner ngoài giao thức cần cutover phối hợp. PostgreSQL lấy clock sau khi chờ các locks trước quyết định thời gian.

Sau COMMIT A, service lease công việc và tự gọi B. Processor recovery chọn tối đa 100 payment đến hạn, commit thời điểm retry trước khi thử từng payment ở transaction riêng. Backoff 30, 60, 120, 240 và tối đa 300 giây. Lease mới ghi `FULFILLMENT_OUTCOME_UNCONFIRMED`. Lỗi trước khi gửi COMMIT có thể ghi `LOCAL_FULFILLMENT_FAILED` cho đúng lease token. Mất phản hồi COMMIT giữ trạng thái chưa xác nhận cho đến khi tra được receipt hoặc retry. Business exception dừng retry và giữ reason để xử lý. Payment chưa có receipt luôn xuất hiện trong obligations dù việc lưu retry metadata thất bại. Lỗi metadata được cô lập trong lượt scan có giới hạn. Khi có quá nhiều lỗi metadata đi trước các payment khỏe hoặc database mất khả năng ghi, tiến độ có thể chậm cho đến khi lỗi vận hành được xử lý.

Replay và trạng thái khi mất phản hồi COMMIT dùng cùng payment hoặc reissue operation identity. Connection có kết quả COMMIT chưa chắc chắn được loại khỏi pool. Việc tra receipt trả metadata. Retry local không thu lại tiền, thay Source, đổi hạn hay release claim. Database bảo đảm tối đa một fulfillment commit mỗi Order. Giao nhận giữa PostgreSQL và receiver có thể mất phản hồi.

## Key, delivery và candidate

Key dùng định dạng `gw_` với CSPRNG và HMAC-SHA256 hiện có. Restricted Key đúng Customer và Entitlement, `auto_switch=false`, hết hạn cùng gói. Hash chỉ dùng xác thực và không thể tái dựng raw key. Fulfillment trả metadata. Receiver synthetic được cấp quyền một lần sau COMMIT xác nhận và chỉ nhận raw key còn trong bộ nhớ tại cùng process. Trạng thái REQUIRED là chưa cấp quyền disclosure, UNCERTAIN là đã cấp nhưng chưa xác nhận nhận, ACKNOWLEDGED là receiver đã xác nhận. Callback không cần và không nhận raw key.

Explicit reissue trong fixture yêu cầu đúng Customer, Subscription còn hoạt động, generation hiện hành và operation ID. Thu hồi key cũ và ghi key mới diễn ra trong một transaction. Replay trả generation đã commit và một operation cũ không thu hồi key mới hơn. Reissue giữ nguyên Order, payment, allocation, entitlement và validity. Trường hợp mất disclosure hoặc phản hồi có thể dùng một operation mới được ủy quyền.

Protected fixture candidate kiểm tra payment/fulfillment/assignment đã commit, đúng Customer, trạng thái Entitlement và activation thực tế, nguồn hiện hành, allowance và Model Right. Restricted Key chỉ chọn gói cố định. Universal giữ thứ tự preferred, expires_at, created_at và UUID. Hàm discovery thường vẫn không thấy synthetic paid Subscription. Candidate chỉ là kết quả đọc. Authenticated Gateway POST và GET models tiếp tục 503.

## Admin API và quyền DB

| API | Metadata |
| --- | --- |
| `GET /admin/orders/:orderId` | Claim, số payment fact và nghĩa vụ, fulfillment/delivery nếu có. |
| `GET /admin/payments`, `GET /admin/payments/:paymentId` | ID nội bộ, scoped provider/realm, exact amount, currency, thời gian và outcome. |
| `GET /admin/fulfillment/obligations` | Mọi payment chưa có committed receipt, gồm exception, trạng thái retry và thời điểm tiếp theo. |
| `GET /admin/allocations`, `GET /admin/orders/:orderId/allocation` | Allocation và binding IDs, key generation và delivery state. |
| `GET /admin/customers/:customerId/entitlements/:entitlementId` | `ALLOCATED` cho Subscription có provenance. Các gói lịch sử giữ cách hiển thị trước đây. |

List kiểm tra limit/offset và giới hạn 100 mục. Route dùng AdminTransportGuard và AdminGuard. Normal roles không được ghi bảng payment, allocation hay delivery, và không EXECUTE các hàm fixture. PUBLIC bị thu hồi EXECUTE. Protected functions dùng schema owner và fixed search path. Startup kiểm tra migration 019, owner, grant option, table/column/function ACL và trạng thái trigger. Các route chỉ trả metadata được chọn cụ thể.

Task D dùng disposable PostgreSQL và fixture synthetic. Tích hợp xác thực provider, thanh toán thực tế, refund, Customer delivery và Gateway execution nằm ngoài checkpoint. Task E cần dùng dedicated allocation để enforce admission và tự lấy lại locks/clock tại quyết định execution.

## Final Patch F01/F02

Fulfillment kiểm tra hạn sau khi khóa dữ liệu và kiểm tra lại sau khi tạo toàn bộ bản ghi thương mại. Activation dùng giờ PostgreSQL ngay trước khi ghi Entitlement, sau khi ghi assignment. Receipt và sự kiện FULFILLED dùng cùng thời điểm activation. Trigger hoãn riêng cho receipt mới kiểm tra lại hạn khi transaction hoàn tất. Hàm fulfillment chủ động đặt trigger ở chế độ DEFERRED trước khi tạo receipt. Fixture được tin cậy phải giữ chế độ đó tới COMMIT. Nếu caller ép IMMEDIATE sau khi hàm trả về, PostgreSQL chạy trigger tại thời điểm ép và không lặp lại check ở COMMIT. Khoảng thời gian giữa lần kiểm tra cuối và durable commit còn phụ thuộc quá trình commit của PostgreSQL.

Khi giao dịch fulfillment rollback, payment fact và event đã commit vẫn tồn tại. Service tra kết quả đã commit trước khi xử lý lỗi thời gian. Một giao dịch riêng dưới advisory lock chỉ ghi lý do SUBSCRIPTION_INTERVAL_ELAPSED khi payment canonical còn thiếu receipt, claim đúng generation vẫn blocking, lease token còn hiện hành và giờ DB đã đến expiry. Nếu việc ghi phân loại thất bại, Admin vẫn tìm được payment qua quan hệ thiếu receipt. Recovery dừng đối với exception đã phân loại.

Candidate fixture yêu cầu profile niêm phong khớp Source, allowance và credential của fulfillment, có APPROVED và không có REJECTED. Một statement mới trong READ COMMITTED dùng snapshot mới sau khi rejection commit. Statement đã có snapshot trước rejection có thể thấy trạng thái cũ. Restricted và Universal khóa phạm vi tiếp tục giữ chính sách gói ưu tiên. Universal auto-switch giữ thứ tự của những gói còn đủ điều kiện. Việc lọc chỉ ảnh hưởng kết quả đọc. Claim, key, quyền đã mua và tồn kho giữ nguyên. Task E cần kiểm tra lại trạng thái dưới khóa trước khi dispatch.
