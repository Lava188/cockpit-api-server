# Task 1.5.4C — Dynamic Inventory, Source Reservation & Automatic Order Expiration

## Checkpoint và phạm vi

Task B F01 tại commit 47263fb394bbf6441f12543a818947fbca98eea5, parent 4cc6451262e4eb2f541d728eef63e73703784c5d. Tiêu đề thực tế là Source Identity & Compatibility. Cây làm việc sạch khi bắt đầu. Hai ZIP khớp SHA-256 đã duyệt. Final Patch ZIP có 183 file và 182 mục manifest, khớp byte với source đã commit. 25 file thay đổi so với A.1 đúng hồ sơ. Migrations 001–016 và các tài liệu R01–R13 giữ nguyên. Snapshot Git biệt lập có 155 file nguồn. Windows 11 Pro x64 10.0.26200, Node.js 24.22.0, npm 11.19.1, PostgreSQL 18.6.

Baseline đầy đủ trên ổ D đạt 197/197, gồm 186 lá và 11 cha. Lần đầu chạy trên ổ C dừng khi initdb gọi postgres.exe từ thư mục làm việc không hợp lệ. Khôi phục bằng cách giải nén cùng snapshot sang ổ D. Kiểm tra PostgreSQL tập trung đạt 3/3 trước khi chạy lại baseline. Mọi DB kiểm thử là disposable, upstream dùng loopback.

R01–R13 tiếp tục áp dụng. Stock đếm allowance độc lập và bao phủ mọi quyền đã mua. Chỉ hành động checkout tạo Order và claim. Owner yêu cầu deadline mặc định 600 giây và tự động trả claim an toàn khi chưa phát sinh khả năng thanh toán. Nếu có khả năng đã phát hành yêu cầu thanh toán, giữ claim trong reconciliation. Xác minh tiền, activation theo thời điểm payment success, Restricted Key, allocation và execution thuộc các mốc sau. [Business blueprint](task-1.5.4-approved-business-blueprint.md)

## Audit phụ thuộc

| Component | Trách nhiệm và quyền hiện có | Khóa và quyết định C | Hồi quy |
| --- | --- | --- | --- |
| source_compatibility, 015–016, source-identity.ts, compatibility.ts | Preview và profile/evidence do Source Admin ghi qua definer. | EXTEND. Giữ public signature, tách phép tính private để dùng chung thời gian. Các mutation identity dùng advisory 725190133. | Task B, F01, freshness sau chờ. |
| sources.module.ts, upstream-policy.ts, inventory.ts | Disable và metadata lịch sử, exact endpoint allowlist. | KEEP / ISOLATE. Disable dùng advisory rồi Source row. Stock dùng allowlist server và logic mới. | Disable và Audit rollback, không giữ lại Source disabled sau release. |
| catalog.ts, catalog.controller.ts, 011–012 | Immutable Plan Version và Model Rights. Publication dùng advisory. Retirement và một số cập nhật trực tiếp dùng khóa hàng. | KEEP / EXTEND. Đọc khóa Plan → Version → Product → Category → Tier → Model để đồng bộ cả writer SQL hiện hành. | Catalog F01, stale version và retirement row wait. |
| management.ts, clients, API Keys, entitlements.ts | Customer/Key và security revoke. | KEEP. Checkout và exposure khóa hàng Customer trước Catalog. Customer disable có writer hàng độc lập. | Disable tranh với checkout, replay và exposure sau disable. |
| admin.module.ts, mutation.ts, privileges.ts, deploy scripts | Auth/transport/pagination/Audit và ACL thực tế. | EXTEND. Admin chỉ đọc, provenance mutation cùng transaction. Đòi migration 017, không thêm quyền Gateway. | Actual Nest, PUBLIC/role deny, thiếu checksum/quyền startup deny. |
| subscription-authorization.ts và Gateway | Auth, candidate đọc và maintenance. | KEEP / DEFER. Không đăng ký worker hoặc commerce mutations trong app graph. | 503, F01–F02 SSE, historical financial snapshots. |
| Task B runner và các fixture cũ | Kiểm thử active và historical phân loại trong runner. | KEEP / EXTEND. 197 entry giữ nguyên tên và kiểm tra hiện hành, thêm đối chiếu 016→017 và cập nhật tổng migration. | Test-entry inventories và classification trong ZIP. |

## Đếm stock và chọn Source

Stock là COUNT(DISTINCT allowance_id) của ứng viên đủ điều kiện, bỏ các allowance có claim RESERVED hoặc QUARANTINED. Bỏ cả aliases và Plans dùng chung allowance nếu đã có claim. Stock là phép tính trực tiếp. Browsing, xem giá, chọn Plan và đọc stock không ghi Order. Minh họa từ năm allowance đủ điều kiện, checkout làm 5 → 4, hết hạn an toàn làm 4 → 5 nếu allowance vẫn đủ điều kiện. Task D cần tiêu thụ chính generation đã giữ để successful fulfillment giữ 4 → 4.

Để đảm bảo một thời điểm đánh giá, wrapper tạo snapshot endpoint trước SQL, lấy advisory lock, khóa Plan và các row Catalog liên quan, khóa các Source thuộc tập ứng viên theo UUID và sau đó lấy một clock_timestamp() chung. Các đường ghi identity, Source credential, profile và provider/adapter/checkout policy tham gia advisory. Catalog và Customer writer có thể chỉ dùng khóa hàng, nên phép tính khóa đúng hàng thay vì suy diễn từ READ COMMITTED. Assignment writes bị cấm cho application roles. Owner cần phối hợp bằng advisory hoặc cutover khi sửa trực tiếp dữ liệu identity, profile, assignment và claim. Endpoint policy là snapshot của app tại lúc gọi. Không có network activity trong DB transaction.

commerce_compatibility_at chứa predicate Task B/F01 duy nhất. Source preview và commerce_quote đi qua predicate này với thời điểm do DB tạo và policy đã khóa. PUBLIC stock chỉ dùng preliminaryPublicInventoryEligible. Fixture riêng dùng preliminaryCandidate cùng syntheticOnly. No current sale version trả stock 0. Khóa xếp hạng là MANUAL trước EXTERNAL_PURCHASED, validity ngắn nhất còn đủ (giữ microsecond bằng numeric PostgreSQL), inventory priority, Source UUID, allowance UUID. Mỗi allowance lấy alias tốt nhất trước khi chọn. Endpoint, validity unknown hoặc infinite, ownership, disputes và global legacy risk đều theo predicate được duyệt.

## Policy, schema và invariant

| Quan hệ | Identity, ràng buộc và vòng đời |
| --- | --- |
| checkout_policies | PK revision số dương. UNIQUE revision/hold_seconds để Order lưu đúng version. Owner thêm revision tăng dần dưới advisory lock. Mặc định revision 1 bằng 600 giây. Bounds 1–3600 giây hỗ trợ fixture riêng. Trigger cấm sửa/xóa revision. Poll interval độc lập. |
| commerce_orders | PK Order UUID. Unique Customer/operation key, claim generation toàn cục và Order/generation. Một hàng mang Order, reservation, claim và exposure fence. FK Customer, checkout revision/duration, bộ Plan Version/Plan/Product/Tier/duration và bộ Source/profile/allowance/credential/Product. Các FK ghép trỏ index UNIQUE bổ sung. |
| commerce_order_events | PK Order/generation/event, FK tới đúng cặp Order/generation. Ghi timestamp DB, reason enum và session_user của principal đã được cấp quyền. Trigger cấm sửa/xóa. INSERT bắt buộc đi cùng mutation trong một transaction. |

```mermaid
erDiagram
  clients ||--o{ commerce_orders : customer
  plan_versions ||--o{ commerce_orders : purchased_terms
  plan_versions ||--|{ plan_version_models : model_rights
  source_capability_profiles ||--o{ commerce_orders : reserved_profile
  checkout_policies ||--o{ commerce_orders : policy_revision
  commerce_orders ||--|{ commerce_order_events : transition_history
```

Plan Version và Model Rights immutable là tham chiếu purchased rights. Order lưu exact BIGINT price (HTTP string), currency, duration, safety margin, Source/profile/credential, policy revision, creation và deadline. Trigger khóa các trường snapshot và thứ tự trạng thái. Claim_state được sinh từ Order status, nên một Order pending luôn có đúng một claim. Partial UNIQUE allowance cho RESERVED/QUARANTINED độc lập với đồng hồ. Claim released không thể mở lại. Claim mới có generation khác. Task D cần mở rộng cùng authority bằng ALLOCATED, với transition riêng được phê duyệt.

Validity yêu cầu strict greater-than so với evaluatedAt + hold + purchased duration + safety margin hiện hành. Exposure của Order đã giữ dùng original deadline và margin lớn hơn giữa snapshot và policy hiện hành. Hạn được lưu bằng PostgreSQL và giữ nguyên sau thay đổi policy. Không có Subscription dates khi tạo Order.

## Checkout, idempotency và lifecycle

Checkout fixture nhận Customer context từ principal test đã cấp quyền, Plan Version và operation key ASCII dài 1–128. Không có tương tác Customer thật qua HTTP. Lấy advisory, khóa Customer hoạt động, tìm replay, khóa và đánh giá Plan/version cùng stock rồi insert commerce_orders và event cùng transaction. Nếu không có hàng phù hợp hoặc version stale thì không ghi. One claim thắng khi hai giao dịch cạnh tranh cùng allowance. Yêu cầu checkout không có giá, currency, Source UUID, policy hay timestamp do khách chọn.

Same key cùng version trả Order và claim generation cũ với trạng thái hiện tại. Khác version trả conflict. Việc tái nhận sau khi đã commit, kể cả khi mất response, dùng đúng key/Customer/version. Key giữ theo lịch sử Order. Muốn đặt mới phải dùng key mới. Customer disabled không được reserve/replay qua fixture. Không có network bước nào khi DB transaction mở.

| Tình trạng | Transition | Kết quả |
| --- | --- | --- |
| PENDING_PAYMENT, NEVER | Đến deadline | EXPIRED + RELEASED + đóng quyền bắt đầu payment. |
| PENDING_PAYMENT, NEVER | Hủy | CANCELLED + RELEASED + đóng quyền bắt đầu payment. |
| PENDING_PAYMENT | Exposure trước deadline, đúng Customer/Order/generation, đơn vị vẫn đủ điều kiện | POSSIBLE với một attempt UUID. Replay same attempt chỉ có thể thành công trong cửa sổ và sau revalidation. |
| PENDING_PAYMENT, POSSIBLE | Deadline hoặc hủy | PAYMENT_RECONCILIATION + QUARANTINED. Không suy ra chưa thanh toán từ việc chờ callback. |
| PAYMENT_RECONCILIATION | Đúng synthetic Order/generation/attempt, fixture xác nhận non-payment | EXPIRED hoặc CANCELLED theo nguyên nhân ban đầu + RELEASED. |
| EXPIRED hoặc CANCELLED | Replay, retry worker hoặc delayed transition | Trả lịch sử hoặc từ chối theo scope. Không mở lại quyền payment. |

Exposure revalidation giữ advisory → Customer → Catalog → Source → Order row. Cancel, expire và reconcile lấy advisory trước Order row. Worker sắp theo thời điểm đủ điều kiện thử, deadline rồi Order UUID. Việc đánh giá lại clock sau chờ áp dụng cho checkout, exposure và expiration. Disable lập tức đổi Source status và giữ claim nguyên trạng. Admin read có reviewRequired khi Source inactive, revision/profile thay đổi hoặc allowance disputed, và khi claim quarantined. Các thay đổi khác được chắn ở predicate trong progression. Hết hạn an toàn vẫn chạy dù Source đã không phù hợp. Không tự chuyển sang Source khác.

## Worker và isolation

ReservationExpirationWorker chạy theo setTimeout sau khi vòng trước kết thúc. Vòng đầu dò ngay các deadline đã persist. Mặc định 5.000 ms, cấu hình constructor tin cậy 100–60.000 ms, batch mặc định 25 và giới hạn 1–100. Processor dùng transaction và statement timeout 10 giây. Worker bắt lỗi chu kỳ, ghi thông báo rút gọn và tiếp tục. Stop hủy timer và chờ transaction đang chạy. Khoảng poll chỉ quyết định nhịp xử lý, độc lập với deadline thanh toán mặc định 600 giây.

### F01 — Cô lập lỗi từng Order và backoff

Migration 018 thêm commerce_expiration_retries với khóa chính kiêm FK là (order_id, claim_generation). Hàng lưu first_failed_at, last_failed_at, next_retry_at, failure_count giới hạn 1–1.000.000, mã lỗi theo allowlist và resolved_at. Worker thành công ghi resolved_at cùng transition. Nếu một đường được ủy quyền khác đóng Order trong lúc backoff, metadata cũ vẫn được giữ để tra cứu và bị loại khỏi truy vấn nhờ status và generation. Metadata này không xác nhận kết quả thanh toán.

Worker lấy advisory 725190133 trên READ COMMITTED, lấy đồng hồ DB, sắp theo next_retry_at (nếu có) hoặc payment_deadline, rồi deadline và Order ID. Hàng không còn PENDING_PAYMENT hoặc đang backoff bị bỏ qua. Order row lock dùng FOR UPDATE SKIP LOCKED để vượt qua hàng bị maintenance giữ ngoài protocol. Sau khi khóa Order, worker kiểm lại state/generation, deadline và eligibility retry theo đồng hồ DB. Mỗi attempt tái sử dụng commerce_close_reservation trong một subtransaction. Trình tự ghi là Order/claim → event → retry resolution. Nếu transition bị reject, subtransaction hoàn tác cả ba trước khi ghi retry trong subtransaction khác. Nhờ vậy batch vẫn xử lý các Order khỏe phía sau. Đối với batch size 1, Order lỗi được xếp lại tương lai sau lần lỗi đầu nên chu kỳ sau có thể chọn Order khác.

Backoff lần lượt là 30, 60, 120, 240 và 300 giây kể từ thời điểm DB ghi nhận lỗi. Những lần sau giữ 300 giây. Bộ đếm bão hòa nhưng worker vẫn thử lại. Các giá trị này thuộc migration do owner quản lý. Test rút ngắn next_retry_at bằng thao tác owner có giới hạn trong DB cô lập sau khi đã đo các khoảng mặc định. Request và application roles không có cơ chế override. Restart tiếp tục dùng metadata đã lưu.

Một Order quá deadline có thể vẫn mang PENDING_PAYMENT trong khi chờ retry. Quyền bắt đầu exposure đã hết theo deadline gốc, và claim tiếp tục blocking tới khi transition an toàn commit. Khi exposure có thể đã xảy ra, transition thành công chuyển claim sang QUARANTINED. Xác minh finality của provider thật sẽ thuộc tích hợp payment riêng.

Ngân sách khoảng 5 giây được kiểm giữa các candidate, với statement timeout ngoài 10 giây. Subtransaction cô lập rollback trong cùng batch. Thành công chỉ bền vững sau outer commit. Statement cancellation, lỗi transaction hoặc schema bất ngờ được đẩy ra ngoài, có thể hoàn tác toàn batch. Nếu ghi retry thất bại riêng lẻ, worker báo số lỗi metadata, giữ claim và tiếp tục candidate còn lại. Không có backoff bền vững cho lần ghi đó, nên batch size 1 có thể gặp lại Order đầu khi chính persistence retry hỏng. Mất phản hồi COMMIT không khẳng định rollback. Lượt sau đọc trạng thái đã commit và tránh lặp event. Processor hủy client nếu COMMIT không rõ hoặc rollback không thành công.

Hàm SQL và TypeScript vẫn trả số transition đã thành công. Transaction-local stats phân biệt processed, orderFailures, metadataFailures và backoffDeferred. Worker chỉ phát stats sau COMMIT đã xác nhận. Log backoff-only giới hạn một lần mỗi phút trên mỗi processor. Không ghi chi tiết lỗi SQL.

App thường không đăng ký worker. Fixture được cấp EXECUTE rõ ràng cho commerce_fixture_stock, commerce_checkout_fixture, commerce_expire_fixture, commerce_cancel_fixture, commerce_expose_fixture và commerce_reconcile_fixture trong DB cô lập. Row authority có CHECK synthetic. Normal Admin và Gateway không có function grants trên fixture path, quyền gọi helpers private hoặc direct writes. Thử nhánh PUBLIC stock bằng fabricated OWNER_REVIEW chỉ kiểm phần mềm. Fencing bên ngoài và provider finality cần Task D, không giả lập kết luận thật.

## Admin HTTP và ACL

Tất cả route dùng Admin bearer session hiện hành, yêu cầu HTTPS trong production. Invalid session và TNS Customer Key trả 401. Query ngoài allowlist hoặc UUID sai trả 400. Không tìm thấy trả 404.

| Route | Query | 200 |
| --- | --- | --- |
| GET /admin/plans/:planId/inventory | Rỗng | planId, planVersionId có thể null, stockQuantity, stockScope PUBLIC, evaluatedAt, checkoutPolicyRevision, holdSeconds, purchaseEnabled false, unavailableReason COMMERCE_MAINTENANCE hoặc CATALOG_NOT_FOR_NEW_SALE. |
| GET /admin/orders | limit 1–100, offset 0–100.000 | data, limit, offset. |
| GET /admin/orders/:orderId | Rỗng | Một Orders summary. |
| GET /admin/inventory/reservations | Cùng pagination | Orders summary đang RESERVED hoặc QUARANTINED. |

Orders summary gồm orderId, customerId, planId, planVersionId, productId, tierId, priceAmount (chuỗi), currency, durationSeconds, checkoutPolicyRevision, holdSeconds, safetyMarginSeconds, createdAt, paymentDeadline, sourceId, allowanceId, profileId, claimGeneration, status, claimState, paymentExposure, paymentClosedAt, reason, syntheticOnly và reviewRequired. Không trả nội dung evidence hoặc dữ liệu mã hóa. Admin gọi protected read commerce_public_stock và commerce_orders_read. Bên trong function tables fully qualified và search_path cố định. Gateway giữ authority Task B. Grants lặp lại được, startup kiểm migration 015–018 cùng checksum và effective ACL owner/definer/trigger/function/table/column. Admin, Gateway, PUBLIC và fixture role không có quyền đọc hoặc ghi bảng retry trực tiếp. Fixture role vẫn gọi hàm expiration được cấp riêng. Không có checkout hay cancellation endpoint trong app.

## Kiểm thử theo nhóm

Các ID dưới đây ánh xạ đến tên nhóm thực chạy trong test/commerce.test.cjs, các suite hồi quy liên quan, và hạn chế trên những nhánh chưa kiểm riêng. Không tính các nhóm cha như mục lá.

| ID | Bằng chứng thực chạy |
| --- | --- |
| A01–A05, A08–A10 | stock is read-only, atomic checkout, cross-Plan và worker replay. Snapshot tài chính và Order trước/sau. |
| A06–A07 | policy revisions and automatic worker. Stock 0 → 3 qua các batch size 1, mỗi transition tăng một allowance và replay/processor thừa không trả thêm. |
| B01–B07, B08–B14 | stock is read-only, shared alias, overlap, disabled/insufficient/expired/stale/disputed, synthetic/public isolation, legacy ownership. |
| B15–B16 | atomic checkout, retirement barrier và policy revision; một clock trong SQL quote, post-lock expiry trên candidate được đo trong test fences. |
| C01–C07 | candidate ordering is stable to the microsecond, gồm cùng millisecond chênh 1 µs, alias tie và MANUAL/EXTERNAL. |
| D01–D07 | atomic checkout, concurrent different buyers and plans, DB uniqueness, tuple mismatch và Audit fault injection. |
| D08–D11 | checkout and progression revalidate, candidate-only public fixture, SQL chính gọi cùng predicate. |
| E01–E13 | atomic checkout, replay cùng/rẽ Plan, bỏ response sau commit và tìm lại, immutable fields/rights, retire/reprice, policy snapshot. |
| F01–F20 | policy revisions and automatic worker, payment exposure fences. Giữ đúng 600 giây trên DB; dùng policy ngắn để chạy lifecycle, không chờ 10 phút trong suite. |
| G01–G10 | payment exposure fences, cancellation orders, reconciliation scoped, ACL và app HTTP deny. Synthetic check trên Order row và nhánh test SQL không tạo claim public. |
| H01–H08 | checkout/progression fences và payment exposure fences. Barrier kiểm hai thứ tự với Source disable, profile supersession, identity conflict, Catalog retirement, Customer disable, exposure/expiration, exposure/cancellation và cancellation/expiration. Kiểm advisory, row transactionid và đồng hồ DB. |
| H09–H15 | concurrent SQL worker calls, evidence expiry during lock, disabled releases, preserved claim và không chuyển Source. |
| I01–I05 | Database, legacy fulfillment upgrade và populated 015→016→017 trong F01 fixture, snapshot dữ liệu cũ, migrate và grants lặp. |
| I06–I15 | Restricted SQL, actual 017 startup corruption/missing/excess, baseline Source disable và Audit rollback. |
| J01–J14 | Authenticated 503, synthetic worker/stock, compare financial/execution snapshots, Task A.1 deactivation, Task B F01, Transport/SSE. |

Kết quả chạy, ma trận AC01–AC50, file inventory và hash được ghi trong [báo cáo triển khai](../IMPLEMENTATION.md). Các log concurrency có chứng cứ barrier từ pg_stat_activity và pg_blocking_pids. Planned provider finality, Customer auth, allocation và release readiness cần đánh giá riêng.
