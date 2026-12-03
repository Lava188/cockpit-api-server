# Task 1.5.4 — Thiết kế kỹ thuật đề xuất sau audit A

> Task 2.2R snapshots the model access policy on the Plan Version. Inherited access uses attested Responses protocol support, the purchased tier requirements and the assigned Source. The explicit model-mapping predicates below describe historical versions. [Task 2.2R](task-2.2r-source-driven-model-access.md)

**Chưa triển khai. Không phải migration hoặc API đang hoạt động.** R01–R13 tại [business blueprint](task-1.5.4-approved-business-blueprint.md) là authority mới. Các lựa chọn schema/transaction bên dưới cần independent review trước B–G. Không sửa tài liệu 1.5.3 lịch sử, source hay migration 001–013 trong A.

## 1. Identity và evidence — phạm vi B

| Khái niệm | Identity đề xuất | Ý nghĩa / bằng chứng |
| --- | --- | --- |
| Upstream account | Provider/adapter namespace + realm/tenant + provider-issued account ID | Chủ thể upstream; không đồng nghĩa một credential hay một allowance. |
| Independent allowance unit | Canonical scope của counter/reset domain thực sự độc lập bên trong account hoặc toàn account | Đơn vị inventory; không tách vì duration/Product, label, credential, alias hoặc reset cycle. |
| Credential | Source UUID + credential revision/fingerprint; giữ ciphertext/nonce/tag/key_version hiện có | Chứng minh credential khác/rotation, không chứng minh quota độc lập. |
| Source | sources.id, tham chiếu đúng một allowance unit ở MVP | Cấu hình truy cập/endpoint; nhiều Source aliases có thể trỏ cùng allowance. |
| Capability profile | Revision immutable theo adapter/account/unit/credential revision | Bằng chứng về Product, Tier capabilities, all model mappings và allowance/reset policy thực tế. |
| Verification evidence | ID, issuer/method, verifier, observed_at, valid_until, scope, evidence digest/reference, verdict | Phân biệt DECLARED, VERIFIED, UNKNOWN, REJECTED, STALE; không chứa secret/provider content. |
| Historical owner | Customer từng được allocation hoặc từng có assignment trong mọi alias của unit | Không reset khi revoke/expire/end. Khác chủ hoặc không xác định → quarantine. |

Canonical key khuyến nghị: `(provider_namespace, provider_realm, external_account_id, independent_counter_scope_id)`, UNIQUE trên scope được xác minh. ID từ evidence có thể hạn chế đọc/encrypt nếu nhạy cảm; không đưa ra public. Tên Product/Tier và reset date không nằm trong unique key, vì sẽ làm cùng counter bị đếm nhiều lần. Credential rotation/alias import chỉ tham chiếu unit cũ. Khi nhiều project/token vẫn chia quota account-wide, canonical scope phải là domain account-wide; chưa chứng minh tách counter thì không tạo hai stock units.

Các bằng chứng có thể chấp nhận theo adapter: tài liệu/quyền thương mại provider cộng metadata account/project/resource đủ chứng minh counter/reset scope, chứng từ cấp subscription riêng, hoặc xác nhận từ giao diện/quy trình provider đã review. Hai credential khác nhau, fingerprint UNIQUE hiện có, hai tên account do Admin gõ hoặc một request thành công không tự chứng minh independence/capability toàn bộ. A không probe provider và không xác nhận provider thật nào.

Workflow MVP đề xuất: Admin nhập Source vào trạng thái chưa xác minh → xác định/cross-check canonical account/unit với mọi alias → đính evidence references đã loại secret → đánh giá từng mandatory capability và mapping của profile → verifier được phân quyền duyệt revision → profile VERIFIED có thời hạn hiệu lực → stock evaluator mới xét. Mỗi declaration ghi rõ chưa verified; cùng người khai và duyệt là chính sách cần Q01 review, mặc định tách người duyệt. Unknown/conflict/stale mandatory evidence fail closed. Không sửa profile đã duyệt; append revision và vô hiệu readiness của revision cũ khi có thay đổi liên quan.

Profile phải ghi provider/adapter version, Product compatibility, Tier capability evidence, mapping public Model Right→upstream model + protocol, allowance/reset references đã đối chiếu purchased requirements, valid_until upstream, verification/freshness times, operational availability và commercial authorization evidence. Chuỗi requiredCapabilities/usageAllowanceRef/resetPolicyRef trong Tier snapshot hiện là declaration; evaluator phải đối chiếu evidence có semantic definition, không chỉ string equality hoặc tên gói.

## 2. Compatibility và thứ tự Source

Input: immutable Plan Version + toàn bộ Model Rights/tier_snapshot, Customer scope, database clock, hold deadline, checkout safety policy revision và endpoint policy revision được tin cậy. Output nội bộ: eligible unit/Source/profile IDs hoặc safe reason enum; không credential.

Một Source eligible khi tất cả điều kiện đều đúng:

- Identity và độc lập allowance đã VERIFIED; không alias/owner conflict, operational review hoặc status unavailable.
- Product/Tier capabilities/protocol và **mọi** immutable Model Right có explicit verified mapping, không downgrade/omit. Sale-level Product/Category/Tier/Plan/models phải thỏa F01 cho checkout mới.
- Evidence còn fresh theo loại; không coi expires_at=NULL của Source cũ là bằng chứng thời hạn vô hạn. Thời hạn vô hạn chỉ đủ điều kiện nếu evidence xác minh rõ và policy cho phép; xếp sau thời hạn hữu hạn cùng loại Source.
- Endpoint được policy hiện hành chấp nhận; credential revision hiện tại đúng profile; ProviderService vẫn kiểm DNS/IP/TLS khi dispatch.
- Public inventory chỉ lấy unit/Source chưa từng allocated/assigned cho bất cứ Customer nào; aliases từng sở hữu làm cả unit không còn public stock. Same-Customer reuse là workflow riêng chưa được cho phép tự động.
- Unit ở trạng thái AVAILABLE suy ra: không có blocking claim; không hold/payment reconciliation/allocated/quarantine. Hết quota bình thường không phải lý do tự đổi unit hay refill.

Tại checkout lấy `t = clock_timestamp()` sau khóa. `hold_deadline=t+reservation_ttl`, TTL mặc định 600 giây có cấu hình server. Yêu cầu `source_valid_until >= hold_deadline + duration_seconds + extra_safety_margin`, với equality chỉ cho phép nếu provider chứng minh interval đáp ứng toàn gói; margin ngoài 10 phút cần Q02 duyệt. Đây là đủ thời hạn upstream, không phải quota thương mại. Khi payment request phát muộn, chỉ được dùng **deadline hold gốc**; không restart 10 phút hoặc phát invoice nếu không đủ thời gian bảo đảm; đóng an toàn/đưa review nếu tình trạng payment chưa rõ.

Sau compatibility, thứ tự: MANUAL trước EXTERNAL_PURCHASED; trong cùng loại `source_valid_until ASC NULLS LAST` (chỉ NULL đã được xác minh vô hạn); rồi `admin_inventory_priority ASC`; rồi stable `source_id ASC`, `allowance_unit_id ASC`. Với nhiều alias cùng unit chọn alias tốt nhất theo cùng tuple rồi đếm/chọn unit một lần. Admin priority inventory cần field riêng; assignment.priority cũ là ưu tiên routing cho Customer, không có giá trị phù hợp cho Source chưa assign.

## 3. Dynamic inventory — phạm vi C

Không có mutable stock counter riêng. Stock read chụp một DB evaluated_at (statement_timestamp) và MVCC snapshot cho toàn bộ count, không mỗi row một clock khác nhau. Protected read function đánh giá predicate chung và `COUNT(DISTINCT allowance_unit_id)` theo version, policy revision và DB snapshot. Loại unknown/stale/disabled/expired/short-validity/held/allocated/history-owned/review units. Stock read không khóa giữ chỗ, không cấp token dispatch hoặc invoice authority.

Ví dụ t=0, checkout+safety window giả định đã được duyệt là W; ba units cùng Product/Tier, validity còn lại U1=8 ngày+W, U2=20 ngày+W, U3=40 ngày+W. Plan 7 ngày có stock 3; 14 ngày có stock 2; 30 ngày có stock 1. Tổng inventory vật lý chỉ 3, không phải 6. Hold U3 cho 30 ngày làm cả ba số giảm thành 2/1/0. Giữ U1 cho 7 ngày làm 7-day giảm nhưng không ảnh hưởng 14/30 vì U1 vốn không eligible ở hai Plan đó.

API stock dự kiến trả version ID, evaluated_at, stock_quantity, stock_scope=PUBLIC, purchase_enabled/reason, policy revision. Trong maintenance purchase_enabled=false dù inventory tham khảo dương; checkout và payment request bị chặn. Cache tùy chọn TTL ngắn/invalidation theo claim/profile/Source mutation, kèm timestamp; không dùng cache cho transaction checkout. Customer-specific stock/reuse nếu được duyệt phải có endpoint/scope khác, không cộng vào public.

Indexes đề xuất: allowance canonical UNIQUE; sources(allowance_unit_id,source_type,expires_at,id); profiles(source_id,revision) UNIQUE và trạng thái/freshness index; claims(state,allowance_unit_id) với partial UNIQUE blocking unit; reservation expiry partial index trên HELD/RECONCILING; model mappings(profile_id,product_model_id) UNIQUE; assignment(source_id,client_id) cho historical checks. Không dùng index có now() trong partial predicate; thời gian đánh giá ở query. Đếm stock và checkout dùng cùng compatibility definition; checkout luôn re-evaluate sau locks.

## 4. Authority claim chung cho reservation và allocation

So sánh lựa chọn:

| Thiết kế | Đánh giá |
| --- | --- |
| Unique reservation(source) riêng và allocation(source) riêng | Không ngăn cùng resource xuất hiện ở cả hai bảng; không đáp ứng R07. |
| Advisory lock đơn lẻ, application check, hoặc cached counters | Không có durable exclusivity khi một caller bỏ qua convention; không đủ. |
| Một bảng claim chung chứa active reservation/allocation, resource PK/unique, cùng deferred cross-reference guards | Khuyến nghị: một authority cho toàn bộ vòng đời, history tables chỉ ghi provenance, không tự cấp quyền. |

MVP: `inventory_claims` là bảng authority chung có PK `claim_id` UUID, FK allowance_unit_id và tuple Source/Order/Customer/version bất biến. Một partial UNIQUE duy nhất trên allowance_unit_id với state IN (RESERVED, ALLOCATED, QUARANTINED) bao phủ **cả giữ chỗ lẫn cấp phát**. Đây không phải hai index ở hai bảng. AVAILABLE là trạng thái suy ra của unit không có blocking claim và chưa historical-owned; không có stock counter hoặc hàng AVAILABLE cần ghi tay.

Mỗi lần reserve mới tạo claim_id/generation mới; chuyển RESERVED→ALLOCATED cập nhật **chính row đó**, không release rồi acquire ở bảng khác. RELEASED/RETIRED rows giữ lịch sử, không xóa/rewrite IDs; reservation/allocation FKs tham chiếu `(claim_id,unit_id,Source,Order,Customer,version)` immutable. Do vậy release rồi reserve mới không làm gãy FK lịch sử hoặc cascade đổi epoch cũ. “Claim epoch” trong mô tả giao dịch là claim_id/generation UUID này, không phải cột PK mutable.

Deferred constraint triggers trên **cả hai phía** buộc active reservation/allocation khớp claim tuple/state tại COMMIT; active allocation không thể trỏ claim RELEASED. Direct writes bị cấm. Partial UNIQUE theo state, không theo now()/expires_at, nên hết giờ không tự làm mất exclusivity. Source/unit composite FK ngăn khai claim cho alias không thuộc resource.

AVAILABLE→RESERVED→ALLOCATED là normal path khái niệm. Claim RESERVED/ALLOCATED có thể sang QUARANTINED khi invalid, vẫn blocking. Chỉ unpaid reservation có proof safe mới chuyển claim sang RELEASED; generation cũ hết authority nhưng row/history còn nguyên. ALLOCATED hết hạn/revoke phải review, giữ first owner; có thể đóng RETIRED sau review nhưng unit vẫn không trở lại public do historical-owner guard. Không tự reuse cùng Customer và không tạo cross-Customer reuse bằng Source alias.

### Checkout transaction

Customer được xác thực phía server; body chỉ chọn version, không truyền customerId hoặc paid flag. Idempotency key UNIQUE(Customer,key) và immutable payload digest. Replay cùng payload trả đúng Order/hold cũ; khác payload là conflict. Một Order expired không âm thầm đổi snapshot hoặc giữ unit mới qua replay.

Lấy khóa theo §7; kiểm release readiness, Customer, new-sale F01, price/duration/rights snapshot; tìm unit theo tuple §2 và lock authority row; re-read bằng clock_timestamp sau chờ; insert Order + reservation + claim RESERVED + audit + metadata-only payment-request intent; commit. Request thanh toán chỉ được phát sau committed hold. Hai Customer mua item cuối tranh cùng claim; chỉ một transaction có thể commit hold. Mặc định khóa tuần tự (không SKIP LOCKED đổi ưu tiên); không có network call trong transaction. Timeout/commit response mất: tra Order bằng idempotency/original IDs, không phát invoice thứ hai với transaction mới không kiểm soát.

Payment-request adapter sau commit dùng Order payment-attempt ID idempotent. Nếu mất external response, đối soát cùng attempt trước khi phát lại; không tự tạo yêu cầu thu tiền mới. Synthetic adapter ở C/D; real provider/Telegram không triển khai.

### Expiry, cancellation và payment race

Local expires_at là hạn giữ cho checkout, không là proof tiền chưa thu. Sweeper tương lai chuyển HELD→PAYMENT_RECONCILIATION, claim vẫn blocking. Reconcile/cancel external invoice **ngoài** DB transaction; sau đó protected transaction xác nhận observation còn đúng revision, terminal non-payment/cancellation và provider guarantee không còn capture/late success có thể hợp lệ mới release. Provider không có finality đủ tin cậy → QUARANTINED + review, không dùng thời gian chờ tùy ý làm proof. Q02 quyết định policy/adapter cụ thể; TTL 10 phút không đồng nghĩa restock vô điều kiện ở phút thứ 10.

Callback success và expiry dùng chung Order/claim locks. Mặc định succeeded_at sau hold deadline hoặc sau invoice cancellation là exceptional late payment cần REVIEW; chỉ callback đến muộn nhưng success timestamp thuộc cửa sổ thanh toán hợp lệ mới theo normal delayed-callback flow. Policy cho phép fulfill late payment khác cần Q04 phê duyệt. Payment success đã VERIFIED với đúng hold/epoch, nguồn chưa release, còn đáp ứng validity/payment policy thì fulfill dù callback đến chậm, không đổi starts_at. Khi claim đã cấp cho Order/Customer khác sau release hợp lệ, callback muộn không được lấy lại; ghi PAID_UNFULFILLED obligation. Source disable trong hold: dừng invoice mới, claim quarantine, xử lý invoice state; nếu đã paid thì obligation, không tự lấy nguồn khác/thu thêm tiền. Cancel sau paid không giải phóng inventory như unpaid; refund/compensation cần decision riêng.

## 5. Order, verified payment và immediate fulfillment — phạm vi D

Order immutable snapshot: Customer, Plan Version/Product/Tier, duration giây, price exact integer/currency, model rights/tier requirements hash/reference, safety/policy revision, reservation/claim epoch, creation/idempotency reference. Existing catalog currency hiện là XTR; thiết kế không tự thêm FX/currency conversion. State Order: RESERVED→PAYMENT_PENDING→PAID→FULFILLED; hoặc EXPIRED_UNPAID/CANCELLED_UNPAID sau safe reconciliation, PAID_UNFULFILLED/REVIEW cho ngoại lệ. Payment truth, fulfillment state và delivery state là ba axes riêng; một status không được xóa nghĩa vụ ở axis khác.

Verified payment chỉ được ghi qua trusted adapter boundary: xác thực provider/merchant realm, signature/authenticity hoặc server-to-server verification theo adapter review; unique external transaction ID trong provider realm; khớp Order/payment attempt, Customer nếu provider hỗ trợ, exact amount/currency, final success và trusted succeeded_at. Không dùng client paid/timestamp, received_at hoặc clock của callback làm payment success. Lưu succeeded_at/received_at/verified_at riêng, version/evidence digest và safe references. Timestamp future bất thường/không có authority/không khớp causal invoice window → REVIEW, không tự sửa thời gian.

UNIQUE(provider,merchant realm,external_transaction_id) chỉ được bind một Order; event identity dedupe riêng; cùng event ID nhưng payload digest/Order binding khác phải security conflict/review, không overwrite fact hoặc last-wins. Cùng transaction qua hai Order là conflict; cùng event replay là no-op lookup. Nhiều transaction thật cùng trả cho một Order không tạo gói thứ hai: ghi exceptional payment obligation để review. Không xóa payment fact vì local fulfill lỗi. Chưa có tích hợp provider thật hoặc compensation/refund automation.

### Transaction fulfillment

Trusted verifier ghi payment success fact và unique binding trước hoặc trong protected transaction riêng để fact không mất khi fulfill rollback. PAID observation tồn tại ngay cả khi audit/Entitlement transaction thất bại. Fulfillment được trigger tự động bởi fact đã verified; retry chỉ lặp **local idempotent transaction**, không thu lại tiền hoặc gọi AI.

1. Lấy global/order/claim locks theo §7; revalidate payment provenance/finality, ownership, amount/currency, Order immutable snapshot và release readiness. Chọn canonical successful payment duy nhất; ID/operation reference server-generated.
2. Nếu Order đã fulfilled: trả persisted Entitlement/allocation/key IDs, không insert lại hoặc đổi hash/validity.
3. Revalidate hold epoch, Source/unit ownership, complete compatibility với purchased rights, current operational endpoint/evidence và Source validity. Không áp latest sale version/Category/Plan/Tier availability để revoke quyền Order đã được thanh toán hợp lệ; operational Product/models vẫn phải sẵn sàng đủ fulfillment ban đầu.
4. `starts_at=verified_payment_success_at`; `expires_at=starts_at+snapshot.duration_seconds`. Source phải còn valid đến expires_at; callback delay không cộng lại duration từ now. Nếu expiry của gói đã qua khi xử lý, không tạo ACTIVE đã hết hạn để đánh dấu thành công; ghi paid-unfulfilled obligation và chờ quyết định, giữ timestamp thực.
5. Tạo allocation + Source assignment theo Customer, chuyển claim RESERVED→ALLOCATED trên cùng row/epoch. Tạo đúng một Entitlement ACTIVE gắn fulfillment operation/verified payment/allocation. Default key được tạo Restricted, preferred_entitlement_id chính Entitlement này, auto_switch=false; đề xuất Key expires_at bằng Entitlement expires_at, không rút ngắn validity gói. Tất cả ownership/composite guards phải đúng ở COMMIT.
6. Ghi fulfilled_at, actual activated_at, audit và metadata-only delivery intent; commit toàn bộ allocation/Entitlement/key/audit. Bất kỳ bước nào lỗi đều rollback nhóm này, không rollback/xóa payment fact đã verified; recovery ghi obligation hoặc đối soát fact chưa fulfilled, không fabricate pending Entitlement.

Lost commit response: query protected by original Order/operation ID; nếu đã commit thì dùng IDs cũ, nếu chưa commit retry local transaction cùng identities. Không claim exactly-once giữa external payment, PostgreSQL và credential delivery; DB unique constraints chỉ bảo đảm một fulfillment đã commit cho một Order.

### Thay đổi chính xác cần thiết đối với lifecycle cũ

Trong migration D được review riêng, không sửa SQL 001–013:

- Thay `entitlements_subscription_pending_only` bằng branch guard: historical Subscription pending/revoked giữ nguyên shape; Subscription mới chỉ INSERT ACTIVE hoặc revoke từ ACTIVE qua authorized fulfillment/revoke functions, có allocation/provenance/payment đầy đủ. Không cho API chọn branch historical để tạo pending mới.
- Thay `subscription_guard_identity` có xét provenance: giữ nguyên mọi commercial identity/dates/fulfillment linkage bất biến sau insert; không cho pending lịch sử chuyển ACTIVE, không unrevoke. Không dựa custom GUC do caller tự set làm proof.
- Constraint 006 `starts_at IS NULL OR (expires_at>starts_at AND activated_at=starts_at)` không hợp với R05 khi callback trễ. Giữ nguyên equality cho LEGACY_CREDIT; Subscription paid mới dùng actual `activated_at=fulfilled_at >= starts_at`, `activated_at < expires_at` tại successful fulfillment, và FK/guard buộc starts_at bằng trusted payment succeeded_at, expires_at bằng immutable duration. Lưu fulfillment time thực thay vì gọi effective payment time là activation thực tế.
- Helper 013 `subscription_interval_eligible` hiện yêu cầu activated=starts; future additive migration phải cập nhật đồng bộ predicate/candidate thành activated_at không NULL, <= DB time, >= starts_at, valid interval và join verified fulfillment/allocation. Không chỉ nới equality mà thiếu provenance. Legacy/pending vẫn ineligible.
- `grant_actor` hiện NOT NULL FK admin_users: đề xuất nullable chỉ cho paid Subscription có authorized fulfillment provenance; không giả mạo một Admin human làm payment actor. Historical/legacy values giữ nguyên; grant_reference dùng Order identity, grant_reason safe server enum/text, grant_immediate=true cho branch paid. CHECKs/provenance bảo vệ việc nullable, không cho insert vô căn cứ.
- Append composite keys, deferred FKs/constraint triggers trước khi thay guard; validate trên populated schema, giữ immutable financial triggers. Cả hai app roles không có direct entitlement INSERT/UPDATE; old grant/activate vẫn denied. Migration 014 chưa được tạo trong A.

### Historical pending transition

Có pending Subscription trong fixture thật; không suy ra production data. Giữ tất cả pending cũ và original terms/audit; tiếp tục ineligible, không auto activate/delete/đổi thành paid/refund liability. A.1 ngăn new commercial pending qua HTTP/SQL. Nếu sau này cần xử lý lịch sử phải có workflow/approval riêng với chứng cứ, không dùng purchase fulfillment để lách migration guard.

## 6. Restricted Key và delivery

Tái dùng CSPRNG/HMAC và owner FK hiện có. Fulfillment service tạo raw key trong memory và hash bằng secret server; DB protected function chỉ nhận hash + server-generated key ID, insert policy Restricted/owned Entitlement trong một statement. Unique fulfillment/default-key slot gắn Order/Entitlement; replay trả IDs không trả hash hoặc raw. Không log raw, không đưa vào audit, outbox, payment callback, query param hay monitoring.

Đề xuất MVP: sau positive commit, disclose một lần qua authenticated TLS response của Customer đúng Order. Delivery metadata lưu generation/claim nonce hash/state/timestamps, không plaintext. Notification chỉ báo gói sẵn sàng và đường nhận an toàn. Callback provider không phải nơi trả TNS key. Nếu callback bất đồng bộ không có authenticated Customer receiver đang kết nối, không đẩy raw key vào webhook/notification; đánh dấu delivery-required/uncertain và xóa transient raw khi attempt kết thúc. Lần Customer nhận sau đó phải qua controlled reissue có reauth như bên dưới. Đây là nhận credential, không phải Customer manual activation; package validity vẫn theo payment time, delivery delay/loss được ghi riêng và compensation chưa tự quyết định. Raw key chỉ sống trong process lúc tạo; nếu crash/lost response làm mất raw thì không thể đọc lại từ hash.

Recovery: reauthentication + explicit Customer delivery/reissue request, lock Order/Entitlement/default-key slot; revoke key generation cũ, tạo replacement Restricted cùng Entitlement, ghi audit/rotation chain trong transaction rồi one-time disclose sau commit. Không tạo Entitlement/Order/payment mới, không tự rotate khi callback replay hoặc notification retry. Response mất có thể là delivery unknown, không tự coi chưa từng lộ key. Nếu hash đã commit và raw còn trong cùng attempt, chỉ disclose khi persisted IDs/generation/ownership khớp và delivery claim chưa dùng; commit/claim response không rõ thì dừng, chuyển UNCERTAIN. Phương án encrypted one-time escrow không phải mặc định được duyệt; Q05 quyết định nếu muốn delivery worker khôi phục raw. Không hứa exactly-once secret delivery.

## 7. Lock ordering và mutation fencing — C đến F

MVP correctness trước throughput: mọi protected transaction liên quan inventory/fulfillment/auth sử dụng advisory xact lock `725190133` **trước mọi row lock**, exclusive và ngắn. Đây là serialization kỹ thuật bảo vệ invariants, không phải commercial concurrency quota. Không thêm admission quota. Sau đó theo total order sau; nhiều row cùng loại sort UUID:

1. Customer.
2. Order, payment attempt và verified payment/event/obligation.
3. Catalog: Plan → Plan Version → Product → Category → Tier → Product Models → immutable rights (loại cố định rồi ID).
4. Allowance unit → inventory claim → reservation.
5. Source → verification/profile → mappings → Source assignment.
6. Entitlement → dedicated allocation.
7. API Key/default-key slot → delivery generation.
8. Execution attribution/dispatch → finalization/audit/outbox.

Đây là đề xuất mở rộng/thay lock-order cũ trong tài liệu 1.5.3, chưa có code. Lookup IDs trước lock không cấp authority; nếu IDs/epoch/revision đổi khi re-read phải abort/restart transaction trước external action, không khóa thêm out-of-order. Publication, profile/mapping mutation, key/customer disable, revoke, expiry, Source disable và reservation release cùng convention. A.1 phải đóng các mutation trực tiếp không tham gia convention; privilege revocation + DB guards cần thiết, không chỉ khóa ở service.

Sau chờ lock dùng statement riêng + clock_timestamp kiểm key/Entitlement/Source/payment/hold expiry, evidence freshness, catalog/operational state và release policy. Không dùng transaction now() cho expiry sau waits. Network verify/cancel/payment request/AI call/delivery ở ngoài DB transaction. Trusted observation ghi trước có revision/timestamp và được kiểm lại khi commit. Source disable không giải phóng claim; nó invalidates readiness và giữ hold/allocation/review provenance. Revocation không trả allowance cho Customer khác. Security disable trước dispatch claim phải làm claim bị từ chối; thay đổi sau committed claim không sửa attribution đã chụp, cơ chế cancel in-flight riêng chưa được triển khai.

## 8. Gateway integration — E/F

Reuse candidate logic/Key ordering và purchased-right semantics của 013, có sửa interval/provenance như §5. Candidate vẫn chưa admission. Dedicated resolver phải từ selected Entitlement tới allocation/claim/Source của **chính nó**, không customer-wide coverage; Key Restricted không fallback. Universal chọn deterministic eligible packages, không tự switch/resend do quota hoặc uncertain POST.

Protected admission revalidate server-authenticated Customer/Key, policy, paid Subscription validity, immutable requested right, allocation/unit/assignment ownership, Source/profile/mapping/endpoint readiness dưới locks; create started api_requests + immutable subscription_executions; commit trước credentials/network. Server sinh request/execution IDs và deadline. Composite FKs bind toàn bộ Customer/Key/Entitlement/version/Product/Tier/allocation/Source/assignment/unit/model/Order provenance; historical read attribution không join current preference.

Dispatch transaction revalidate sau locks, ghi single-use durable intent/claim bound execution/process generation/deadline; commit, chỉ positive claim response mới cho POST. Accessor đọc credential ciphertext được scoped đúng committed execution/claim và thời hạn, không broad Source credential SELECT. Runtime decrypt bằng SourceCredentials trong trusted process; secret không ra client/log. Current endpoint allowlist/DNS pinning/original TLS hostname/redirect rejection vẫn bắt buộc ngay trước POST. Claim response mất/commit uncertain thì không claim/send lại; metadata recovery không thể mint authority mới.

GatewayTransport JSON/SSE và F01/F02 giữ nguyên: no commercial caps, one attempted POST, strict sanitized serialization/terminal authority, incremental backpressure/cancel. ExecutionMonitoring thật chỉ ghi safe normalized outcomes/nullable Usage, idempotent by execution ID + immutable finalization evidence version. Started tại admission, completed chỉ theo protocol authority/lifecycle; missing/invalid/conflict không biến thành zero. Không request_billing/reservation/debit cho Subscription. Proposed classification SUBSCRIPTION_NOT_APPLICABLE là non-financial attribution, không Billing Mode mới.

Recovery: trước intent có thể finalize not-dispatched sau deadline; sau intent hoặc lost claim response phải giữ uncertain/incomplete và không resend; stream interrupted/cancel/timeout giữ outcome; metadata write lỗi retry finalization bằng original ID hoặc conservative expiry reconciler. Không dùng BillingService/billing_recover. Không có worker trong A. Discovery dùng cùng eligible purchased rights + dedicated allocation/profile/model rules, không coi là admission. Customer Usage vẫn scoped; Admin Usage thêm checked non-financial join, giữ toàn bộ legacy rows/charges nguyên trạng.

E/F chỉ test trong isolated application graph/synthetic fixtures. Public runtime vẫn maintenance tới checkpoint G và release approval; không thêm flag/bypass để bật authorization chưa hoàn chỉnh. Real purchase/payment validity không bắt đầu khi Gateway chưa available. Conversation affinity/native Agent: 1.5.5; Source Health/automatic replacement: 1.5.6.

## 9. ERD đề xuất

```mermaid
erDiagram
  CLIENTS ||--o{ ORDERS : owns
  PLAN_VERSIONS ||--o{ ORDERS : snapshots
  UPSTREAM_ACCOUNTS ||--o{ ALLOWANCE_UNITS : contains
  ALLOWANCE_UNITS ||--o{ SOURCES : aliases
  SOURCES ||--o{ SOURCE_VERIFICATIONS : evidence
  SOURCE_VERIFICATIONS ||--o{ VERIFIED_MODEL_MAPPINGS : proves
  ALLOWANCE_UNITS ||--o{ INVENTORY_CLAIMS : claim_history
  INVENTORY_CLAIMS ||--o| SOURCE_RESERVATIONS : holds
  ORDERS ||--o{ SOURCE_RESERVATIONS : attempts
  ORDERS ||--o{ VERIFIED_PAYMENTS : facts
  VERIFIED_PAYMENTS ||--o{ PAYMENT_EVENTS : replay
  ORDERS ||--o| FULFILLMENTS : once
  FULFILLMENTS ||--|| ENTITLEMENTS : creates
  ENTITLEMENTS ||--|| DEDICATED_ALLOCATIONS : owns
  DEDICATED_ALLOCATIONS }o--|| INVENTORY_CLAIMS : consumes
  FULFILLMENTS ||--o{ KEY_DELIVERIES : generations
  ENTITLEMENTS ||--o{ API_KEYS : restricted
  ENTITLEMENTS ||--o{ SUBSCRIPTION_EXECUTIONS : admits
  ORDERS ||--o{ FULFILLMENT_OBLIGATIONS : exceptions
```

ERD mô tả logic, không thay thế composite constraints bên dưới. Nhiều claim lịch sử trên một unit không cho phép nhiều blocking owners; partial UNIQUE áp chung RESERVED/ALLOCATED/QUARANTINED. Allocation vòng với Entitlement/fulfillment cần deferred constraints kiểm tại commit.

## 10. Schema inventory đề xuất và migration strategy

Mọi tên là đề xuất, chưa tạo bảng. Tất cả UUID server-generated; state transitions qua protected functions, audit append-only; không PUBLIC EXECUTE, owner tin cậy, fixed `search_path=pg_catalog,pg_temp`, qualified relations. Runtime roles không sở hữu schema/bảng/hàm, không direct financial hoặc execution mutation. Cột immutable bị trigger bảo vệ cả UPDATE/DELETE; không dùng client role/GUC làm provenance.

| Bảng/extension; milestone | Purpose, PK/FK và ownership/uniqueness | Lifecycle, immutable fields và permitted transitions | Indexes, permissions và migration strategy |
| --- | --- | --- | --- |
| upstream_accounts; B | PK id; adapter namespace/realm/account canonical UNIQUE; metadata identity, không duplicate Customer | DECLARED→VERIFIED/REJECTED/REVIEW; canonical IDs immutable sau duyệt | Canonical UNIQUE; Admin metadata read/protected register; migration additive, chưa tự classify Source cũ. |
| allowance_units; B | PK id; FK account; canonical scope UNIQUE trong realm/account; owner_customer_id FK clients; account-level shared pools dedupe | UNVERIFIED→VERIFIED/QUARANTINED/RETIRED; canonical scope/first owner immutable; reset không tạo unit | UNIQUE counter scope; owner/status index; verifier functions only; aliases/history conflict backfill vào quarantine. |
| sources extension; B | Giữ sources.id/ciphertext; nullable unit_id FK cho lịch sử, credential_revision; UNIQUE(id,unit_id); verified priority/profile linkage | Source cũ giữ status; commercial eligibility riêng chưa verified. Credential/expiry change chỉ qua reviewed function, invalidates evidence | unit/type/expiry/id index; bỏ direct INSERT/status UPDATE từ A.1; protected import/disable. Không sửa historical ciphertext/expiry để “hợp lệ hóa”. |
| source_verifications; B | PK id; FK source + unit + account + credential revision; version UNIQUE(source,revision); Product/capability/commercial/freshness evidence | DECLARED→VERIFIED/REJECTED; VERIFIED có thể revoked/superseded, facts/observed_at immutable; append revision | source/revision UNIQUE, verdict/valid_until; restricted verifier write functions; safe Admin read, no raw secrets. |
| verified_model_mappings; B | PK(profile_id,product_model_id); FK profile, product_models; upstream identity/protocol/evidence; composite Product consistency | Immutable profile mappings, supersede qua revision; legacy source_model_mappings không phải proof | UNIQUE profile/model; read inside compatibility functions; migration không chuyển legacy labels thành VERIFIED. |
| orders; C | PK id; FK Customer/version; UNIQUE(Customer,idempotency_key); immutable snapshot digest/amount/currency/duration/rights/policy | RESERVED/PAYMENT_PENDING→PAID/FULFILLED hoặc unpaid terminal/review; snapshot/customer/idempotency immutable | Customer/created,id; status/age; Customer scoped GET/protected checkout only. Synthetic boundary C, no real-money API. |
| inventory_claims; C | PK claim_id (generation); unit FK allowance, Source FK(id,unit); immutable composite identity Order/Customer/version; một partial UNIQUE unit cho mọi blocking state | RESERVED→ALLOCATED; uncertainty→QUARANTINED vẫn blocking; safe unpaid→RELEASED; allocation end chỉ review→RETIRED, first owner còn; không mutable epoch PK | partial UNIQUE(state blocking,unit), Order/claim id; functions only; history rows giữ nguyên, AVAILABLE suy ra không có blocker và không có owner cũ. |
| source_reservations; C | PK id; FKs Order/Customer/version, Source/unit và immutable claim_id tuple; UNIQUE Order active attempt; frozen selected resource/time/TTL | HELD→RECONCILING→FULFILLED/RELEASED/CANCELLED/QUARANTINED; expires alone never frees claim | status/expires partial index; checkout/reconcile role functions; history append/state guarded, not financial credit_reservations. |
| payment_attempts/events/verified_payments; C minimal intent, D provenance | Attempt PK id FK Order UNIQUE provider attempt; payment PK id UNIQUE(provider,realm,transaction); event PK id UNIQUE(provider,event_id); Order/customer/amount/currency binding | Attempt pending/unknown/closed; verification facts append-only; accepted success monotonic; replay no duplicate obligation/fulfillment | Order/payment time indexes; only trusted synthetic verifier role now/future reviewed provider adapter later; no client paid/timestamp grants. |
| fulfillments; D | PK operation_id; UNIQUE Order, Entitlement, allocation; FKs verified payment + matching Order/reservation/unit/Customer; deferred cycle checks | Successful record immutable, only whole transaction creates; failed obligation elsewhere | Unique original IDs; fulfillment definer function only; no draft success record exposed before commit. |
| dedicated_allocations + existing source_assignments; D | PK allocation id; FK owned Entitlement/version/Order/Source/unit/immutable claim_id/assignment; matching Customer composite FKs; one allocation per Entitlement in MVP | ACTIVE→ENDED/REVOKED/REVIEW retains ownership; never auto AVAILABLE; attribution immutable | Customer/Entitlement/source/unit indexes; allocation function only; existing assignment history retained and not public restocked. |
| entitlements extension; D | Existing PK, append fulfillment/payment/allocation linkage; paid branch unique Order; composite owner/version | New paid INSERT ACTIVE only, →REVOKED; old pending/revoked untouched; dates immutable, starts=payment timestamp, activated=actual fulfill | Existing eligibility index + provenance UNIQUE; replace 011 guard/equality branch only after new guards/FKs, validate populated DB; no direct app INSERT. |
| default_key_slots + key_deliveries; D | Slot PK Entitlement; FK owned default api_key; UNIQUE fulfillment default slot; delivery PK generation ID FK slot/Order/Customer/key; rotation chain | PENDING→CLAIMED→DELIVERED/UNCERTAIN; explicit reauth rotate revokes prior generation; no plaintext column | Customer/Order/generation/expiry; controlled issue/claim/rotate funcs; existing API Key hash/ownership checks reused; default slot cannot be broadened by policy PATCH. |
| fulfillment_obligations; D | PK id; FK Order/payment/reservation as applicable; UNIQUE cause reference; independent of Entitlement creation | OPEN→REVIEW→RESOLVED by explicit approved recovery/refund decision; evidence immutable, decision append audit | status/age/customer; restricted operations read/record; no automatic refund amounts or legacy financial ledger reinterpretation. |
| subscription_executions + api_requests classification; E | request_id PK/FK api_requests, execution_id UNIQUE; composite immutable Customer/Key/Entitlement/version/Product/Tier/unit/claim/allocation/Source/assignment/models/Order | started, single-use dispatch intent/deadline; then completed/failed/incomplete/cancelled/timeout; attribution immutable; Usage nullable | execution/id, deadline/unfinalized and Customer pagination; admit/claim/credential accessor only; distinguish SUBSCRIPTION_NOT_APPLICABLE, no LEGACY_UNBILLED or financial records. |
| finalization/delivery outbox metadata; D/F | PK event id, dedupe(object,operation,version); execution/delivery FK; safe normalized payload only | PENDING→CLAIMED→DONE/REVIEW; retry metadata only, no POST/key secret replay | pending/lease index; scoped worker funcs; F adds non-financial Usage fields/guards and sink/recovery, no financial worker. |

Không dùng hai hệ Customer/catalog/Key riêng. Account/unit tables là domain upstream identity khác Customer; snapshot/revision tables là evidence/provenance, không duplicate stock counters. Numbering migrations dự kiến ở roadmap, phải rebase theo actual HEAD sau mỗi checkpoint; **không tạo 014 trong A**.

## 11. Proposed API inventory và role boundary

| Interface đề xuất | Authority / nội dung | Milestone / release |
| --- | --- | --- |
| Admin register Source identity, submit evidence, approve profile, review/quarantine | Admin auth + verifier capability riêng; trả safe IDs/reasons, không credential echo | B; synthetic/local evidence; không automatic probes. |
| GET catalog stock theo immutable version | Public sanitized count + evaluated_at/scope/purchase_enabled; không Source/account/credential IDs | C; có thể read-only, maintenance không purchasable. |
| POST checkout / GET own Orders / cancel own unpaid Order | Customer-auth server identity + idempotency; protected SQL reserve/cancel intent; không body customerId/paid | C; chỉ synthetic harness, real checkout chưa release. |
| Internal payment-request intent/verification/event ingest | Service role riêng, adapter contract; signature/realm/transaction/amount/time validation; client không gọi fulfillment | C/D synthetic only; chưa Telegram/payment integration. |
| Internal fulfill Order / operations obligation GET | Trusted service consumes verified fact, không standalone Customer activate; replay returns IDs only | D; Source allocation/ACTIVE chỉ trong isolated fixtures tới G. |
| Own Order key disclosure / explicit reissue | Reauth, Customer ownership, one-time claim/rotation generation; no hash recovery hoặc callback key delivery | D; channel/rate security review Q05. |
| POST /v1/responses, GET /v1/models | Existing KeyGuard; future protected admission/dedicated discovery; no direct candidate HTTP or mock bypass | E/F isolated component/integrated tests; public giữ 503 tới G + separate release approval. |
| GET /api/usage, Admin historical/Subscription Usage | Customer scoped/non-financial classification, immutable attribution; old financial reads preserved | F; mixed-history pagination/isolation tests. |
| Internal recovery/finalization workers | Metadata/order reconciliation only, leased/idempotent, no AI resend/financial recovery | C/D/F theo dependency, không worker trong A. |

Future grants: customer HTTP process chỉ EXECUTE scoped functions; verifier/payment service không có Source credential read; Gateway chỉ claimed-dispatch credential accessor, không verified-payment INSERT; operations chỉ safe reads/approved recovery. Nếu tách role/service chưa triển khai, giữ entire new capability unavailable thay vì dùng owner HTTP credentials. Cập nhật cả hai grants + validator + startup/preflight đồng bộ mỗi schema checkpoint, stale/excess privilege phải fail startup. Validator hiện dùng explicit table/function inventory; mỗi migration mới phải thêm mọi project table/function/column vào effective-privilege coverage và kiểm PUBLIC/grant-option/owner/search_path, không để bảng mới nằm ngoài kiểm tra. Chỉ quyết định real release sau G và phê duyệt riêng.
