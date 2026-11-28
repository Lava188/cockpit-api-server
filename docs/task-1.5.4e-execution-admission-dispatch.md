# Task 1.5.4E — Execution Admission & Dispatch Authority

Task D được xác định tại `9078aad49007d9a5ea3c6358b833ee29b4756934`, parent `4a7b090d37c5de3f3a4f2df93d7212f71942b697`. ZIP Final Patch Task D và 165 tệp nguồn khớp byte. Baseline cô lập chạy 223 mục. Các quy tắc R01–R13 và migration 001–020 là đầu vào bất biến. [Business blueprint](task-1.5.4-approved-business-blueprint.md)

| Thành phần | Quyết định |
| --- | --- |
| Candidate của Task D | Giữ bước discovery sơ bộ và thứ tự preferred, expires_at, created_at, UUID. |
| Fulfillment, payment và Order | Dùng lại provenance bất biến. Query lấy assignment của chính allocation. |
| Source compatibility 017 | Dùng lại predicate và thời hạn gói đã mua. Quyền sở hữu lịch sử của đúng Customer là trường hợp được phép. |
| Customer, API Key và Catalog | Đọc lại trạng thái dưới row locks bên cạnh commerce advisory lock. |
| Transport, SourceCredentials, UpstreamPolicy | Dùng lại triển khai hiện hữu. Fixture chỉ cho URL HTTP loopback IPv4 literal. |
| Gateway HTTP | Giữ chế độ bảo trì sau xác thực. |
| Usage và kết quả execution | Ghi request started. Monitoring test giữ kết quả trong bộ nhớ. Task F xử lý ghi kết quả bền vững. |

## Admission và provenance

```mermaid
erDiagram
  clients ||--o{ api_requests : owns
  api_keys ||--o{ api_requests : authenticates
  api_requests ||--o| subscription_executions : binds
  commerce_fulfillments ||--o{ subscription_executions : attributes
  commerce_orders ||--o| commerce_fulfillments : allocation
  commerce_payment_facts ||--o| commerce_fulfillments : canonical_payment
  source_assignments ||--o| commerce_fulfillments : dedicated_source
  plan_version_models ||--o{ subscription_executions : purchased_right
  source_profile_models ||--o{ subscription_executions : mapped_model
```

`FixtureExecution` nhận Identity đã xác thực, tạo request ID và execution ID riêng cho từng lần thực thi, cùng process UUID riêng cho mỗi instance. Component chụp JSON một lần, kiểm tra giới hạn body và gắn SHA-256 của representation đó. Model và stream nằm trong cùng dữ liệu đã chụp. Component giữ nội dung trong bộ nhớ để forward theo chính handle đã cấp. Replay SQL phải khớp identity, model, stream và digest. Sau khi mất xác nhận COMMIT, chế độ replay-only tra cứu cùng ID và không tạo request mới.

`subscription_executions` chứa attribution bất biến và hai trường intent chỉ có thể chuyển từ rỗng sang đã ghi. FK ghép gắn request với Customer, Key, model, Source và Assignment. FK tới fulfillment bất biến xác định Order, payment canonical, generation, Entitlement, Catalog version, Product, Tier, allowance và credential revision. Model đúng purchased right và explicit mapping theo profile. Admission ghi cùng lúc `api_requests.started` và provenance; `SUBSCRIPTION_NOT_APPLICABLE` dành cho request Subscription. Phần đọc Usage vẫn lọc theo Customer và không coi lớp này là giao dịch Credit.

## Điều kiện và khóa

Hai thao tác lấy commerce advisory lock 725190133 và yêu cầu READ COMMITTED. Sau đó lấy Customer và Key row locks, khóa Catalog theo trình tự hiện có, khóa Source, readiness, provider policy, allowance, Order, Entitlement và assignment. Dispatch cũng khóa execution row trước khi kiểm tra lại. Commerce advisory lock đồng bộ các protected writers. Các writer trực tiếp như Customer disable, key policy, Entitlement revoke và Catalog update được chặn bằng row locks tương ứng. Sau các lần đợi, PostgreSQL lấy clock_timestamp() mới. Transaction kết thúc trước network và streaming.

Admission liệt kê fulfillment có thể áp dụng theo Customer, key policy, Plan Version và purchased model. Sau đó bộ kiểm tra hiện có đánh giá từng allocation dưới khóa. Dispatch chỉ đánh giá lại allocation đã ghi. Retired sale version có thể giữ purchased right. Product và model được yêu cầu vẫn phải ACTIVE. Profile và credential revision hiện tại phải khớp, evidence phải valid, review rejection phải thắng approval, endpoint và trusted policies phải còn hiệu lực. Dùng `commerce_compatibility_at` với thời điểm payment làm đầu service interval và margin đã duyệt. Bỏ nhóm lý do new sale, chấp nhận `HISTORICAL_OWNER` chỉ khi không có owner khác và giữ các lý do identity/dispute còn lại. Key Restricted và Universal khóa scope chỉ dùng gói đã chọn. Universal auto-switch có thể chọn gói đủ điều kiện tiếp theo ở admission.

## Final Patch F01 — Thời điểm chọn Subscription

Migration 021 gọi hàm discovery `STABLE` trong statement admission. Hàm có thể đọc được gói vừa commit sau khi chờ khóa nhưng vẫn so activation với `statement_timestamp()` của statement cũ. Migration 022 thay riêng bước liệt kê trong protected admission bằng truy vấn cấu trúc, giữ signature và quyền SQL. Admission `VOLATILE` lấy snapshot READ COMMITTED mới cho truy vấn liệt kê sau commerce advisory lock và khóa Customer/Key. Truy vấn sắp xếp theo gói ưu tiên, expiry, thời điểm tạo và UUID, rồi chuyển từng ứng viên vào bộ kiểm tra có `clock_timestamp()` sau các row locks. Hàm discovery Task D vẫn có hợp đồng statement-snapshot.

| Điều kiện của discovery trước đây | Vị trí xác minh sau migration 022 |
| --- | --- |
| Customer hoạt động, đúng owner của API Key | Identity row-lock helper và khóa ghép Customer/key trong truy vấn. |
| Key active, revoke, expiry và policy | Phạm vi và owner của preference trong truy vấn. Bộ kiểm tra hiện có đọc lại trạng thái key và deadline. |
| Subscription và Plan Version đã publish hoặc retire | Truy vấn giữ commercial kind và publication status. Bộ kiểm tra xác nhận paid interval và provenance. |
| Purchased model, Product và protocol | Truy vấn yêu cầu purchased Model Right. Bộ kiểm tra yêu cầu Product/model hoạt động, protocol và explicit mapping. |
| Fulfillment, payment canonical và allocation | Truy vấn chỉ lấy receipt của Customer. Bộ kiểm tra giữ claim ALLOCATED, payment canonical và assignment đúng owner. |
| Source, profile, credential, allowance và review | Bộ kiểm tra giữ Source ACTIVE, validity dương, profile sealed hiện hành, revision, evidence, approval, rejection, policy, endpoint và ownership/dispute. |

Các protected writer tiếp tục dùng cùng advisory lock. Nếu ứng viên mất điều kiện khi chờ row lock riêng, phép kiểm tra thời gian và trạng thái tại ứng viên sẽ loại nó. Locked Universal và Restricted giữ giới hạn gói ưu tiên. Universal auto-switch chỉ cân nhắc gói còn hợp lệ trước khi ghi attribution. Dispatch, replay, inventory, tài chính và maintenance không đổi. Harness tiếp tục thực hiện fulfillment và admission trong hai giao dịch riêng.

Deadline là mốc sớm nhất giữa timeout kỹ thuật, Subscription expiry, Key expiry, Source/profile validity và mốc evidence còn hiệu lực. Dispatch lấy giá trị sớm hơn giữa deadline đã lưu và giới hạn operational hiện tại. PostgreSQL dùng timestamptz. Application dùng epoch milliseconds và transport kiểm tra lại trước khi mở kết nối theo endpoint policy. Độ trễ commit, scheduling và network nằm ngoài bảo đảm hard real-time.

## Intent và credential

```mermaid
stateDiagram-v2
  [*] --> Admitted: COMMIT request và attribution
  Admitted --> Admitted: replay hoặc từ chối dispatch
  Admitted --> IntentCommitted: COMMIT lần claim duy nhất
  IntentCommitted --> IntentCommitted: từ chối replay
```

Discovery trả ứng viên định hướng. Admission chốt attribution cho một request started. Dispatch cấp quyền một lần trên attribution đó. Kết quả transport do recording monitor quan sát trong test và chưa có trạng thái kết quả bền vững trong lược đồ Task E.

Dispatch xác nhận admission thuộc giao dịch đã commit, đúng request, execution, process và digest, rồi ghi intent bằng một transition. Protected function trả sealed credential envelope của đúng Source và Assignment trong chính giao dịch ghi intent. Component chỉ chuyển envelope cho ProviderService sau COMMIT có xác nhận. Mất phản hồi COMMIT sẽ loại connection khỏi pool và từ chối forward. Intent chứng minh quyền đã được tiêu thụ và giữ lại để kiểm tra kỹ thuật. Ghi intent tự nó chưa chứng minh đã gửi POST. Một handoff được xác nhận chỉ cấp cho transport lần forward hiện tại. Không có đường truy xuất lại envelope qua metadata.

Harness gọi Task D và admission trong các giao dịch riêng. Giữ ranh giới đó khi dùng principal fixture trực tiếp. Một transaction SQL có thể đọc các ghi fulfillment của chính nó. Guard dùng transaction ID của admission để ngăn cấp intent trước khi admission và dữ liệu liên quan đã commit.

Admin đọc metadata phân trang tại `GET /admin/executions` qua guard hiện có. Route không trả process ownership, digest, body hay credential. Normal Admin/Gateway roles bị thu hồi quyền các hàm mutation fixture và bảng provenance. Chỉ fixture principal được cấp riêng trong harness. Gateway HTTP vẫn 503 sau xác thực. Task F tiếp tục phần kết quả, Usage và xử lý operational recovery.
