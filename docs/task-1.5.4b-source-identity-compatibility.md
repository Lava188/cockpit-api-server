# Task 1.5.4B — Source Identity & Compatibility

## Checkpoint

Baseline lấy từ commit 4cc6451262e4eb2f541d728eef63e73703784c5d (Legacy Fulfillment Deactivation), với commit cha 02089585db644d8a0fc064cf430e9531f636afe6. Cây làm việc sạch trước triển khai. Các migration 001–013 khớp commit cha và migration 014 có SHA-256 a52fb109048722031bfe3eda81ba60968828e6d96e77243a850e248f2cf49a04. Gói review A.1 chưa có trong các vị trí đã kiểm tra trên máy. Baseline xuất bằng git archive và dùng dependency đã cài. npm test chạy trong thư mục riêng, đạt 178 mục gồm 168 mục lá và 10 mục cha, exit 0, fail/cancel/skip/todo đều bằng 0.

Approved R01–R13 là cơ sở nghiệp vụ. Task B bổ sung import, xác minh và preview cho Admin. Gateway giữ chế độ bảo trì. Checkout, thanh toán, allocation, ACTIVE Subscription, Restricted Key mặc định và execution thuộc các milestone sau. [Business blueprint](task-1.5.4-approved-business-blueprint.md)

## Định danh và quyết định B01–B05

| Quyết định | Triển khai |
| --- | --- |
| B01 | Account dùng tuple (provider, realm, external_id). Allowance dùng (provider, realm, scope_type, resource_id) cho counter/reset domain thật. Mỗi realm được duyệt một scope type. ACCOUNT bắt buộc external_id = resource_id. ORGANIZATION, PROJECT và RESOURCE dùng ID tài nguyên theo realm và có thể liên kết nhiều Account. Adapter, endpoint, credential, Source, Product, Tier, duration và ngày reset đều nằm ngoài khóa allowance. |
| B02 | Guard truyền actor thật từ session. Identity, profile, evidence và quyết định ghi actor và timestamp riêng. MVP cho phép cùng một Admin thực hiện các bước. Quyết định là xác nhận thủ công sau khi rà soát. Lược đồ có thể phục vụ tách trách nhiệm về sau. |
| B03 | DB owner cấu hình max_evidence_age_seconds theo realm. Mỗi evidence thỏa observed_at ≤ submitted_at ≤ verified_at ≤ evaluated_at < valid_until ≤ observed_at + max_age. Thời điểm xác nhận và đánh giá lấy từ DB sau khóa. Policy thiếu, hết hạn hoặc bị rút ngắn làm mất hiệu lực tương ứng. Fixture dùng 3.600 giây. |
| B04 | Điều kiện validity gồm thời lượng Plan Version, cửa sổ checkout 600 giây và safety margin từ policy. Hạn hiệu lực là giá trị nhỏ hơn giữa sources.expires_at và hạn đã khai trong profile, có evidence SOURCE_VALIDITY còn hiệu lực. Hạn phải vượt mốc yêu cầu. NULL và vô hạn từ Source legacy thiếu giá trị xác minh. Fixture dùng margin 0 và 180 giây. |
| B05 | Hàm submit dựng profile rồi niêm phong trước khi đổi current pointer, trong cùng transaction. Trigger khóa profile, mappings và Plan Versions đã niêm phong. Phiên bản mới thay con trỏ ngay khi submit. DB phát sinh credential revision khi ciphertext, nonce, tag, key version, fingerprint hoặc endpoint thay đổi. Profile mang credential revision trước đó mất hiệu lực. |

Provider/realm/adapter là slug chữ thường từ policy tin cậy. Opaque ID giữ nguyên ASCII và hoa thường, tối đa 128 ký tự dạng [A-Za-z0-9][A-Za-z0-9._:/-]*. Quy tắc canonical hóa đặc thù provider được xác định trong lúc review policy. Owner xác minh rằng cấu hình realm không tạo namespace trùng cho cùng tài nguyên. Với scope chồng lấn, chọn domain rộng nhất đã được chứng minh dùng chung counter, hoặc giữ realm chưa enabled khi scope còn chưa rõ. Phần mềm không tự phát hiện mọi alias và shared quotas ngoài đời.

Một Source có tối đa một binding. Thao tác tương đương dùng lại Account/allowance đã có. Khai báo khác binding hiện có giữ nguyên binding và đặt review cho allowance cũ cùng canonical key mới nếu key đó thuộc scope được duyệt. Key mới sẽ có hàng quarantine nếu chưa từng được đăng ký. Quyết định REJECTED với lý do CONFLICT cũng quarantine toàn bộ allowance. Task B chưa có workflow giải quarantine, đổi binding, hợp nhất alias hay rotation.

## Lược đồ và nâng cấp

Migration 015 thêm bảng và index đọc lịch sử assignment. Hàng và cột hiện có được giữ nguyên. Mỗi Source cũ nhận một credential revision ID kỹ thuật và hàng source_readiness với legacy=true. Các bảng policy, identity, profile và evidence bắt đầu trống. Trigger tạo revision đầu của Source mới. Protected import đánh dấu Source mới có nguồn gốc Task B. DB owner quản lý policy trong vận hành. Các thao tác nghiệp vụ ghi qua protected functions.

| Bảng | Khóa, phạm vi, index và vòng đời |
| --- | --- |
| source_provider_policies | PK provider/realm và unique có thêm scope type để ràng buộc FK allowance. DB owner quản lý scope, TTL tối đa, safety margin, cờ synthetic và enabled. |
| source_adapter_policies | PK provider/realm/adapter/version/base URL. FK vào realm. Owner quản lý từng version và URL đã review. Một tài nguyên có thể qua nhiều adapter. |
| source_upstream_accounts | UUID PK, tuple canonical unique và khóa ghép ID/provider/realm cho binding. Insert qua association. Trigger khóa update/delete. |
| source_allowance_units | UUID PK, tuple canonical unique, khóa ghép ID/provider/realm và FK bảo đảm scope thuộc policy. Trigger khóa identity và chỉ cho phép đặt quarantine. |
| source_identity_bindings | PK Source UUID. FK ghép khóa đồng realm cho Account, allowance và adapter policy. Ghi người và thời điểm khai. Index allowance/Source phục vụ đọc alias. Các binding biểu diễn quan hệ nhiều Account với một counter và được giữ bất biến. |
| source_credential_revisions | UUID PK, FK Source và unique Source/revision. Chỉ chứa ID và thời điểm. Ciphertext giữ ở sources. Trigger ghi revision mới và khóa update/delete revision cũ. |
| source_readiness | PK/FK Source. Hai FK ghép bảo đảm revision và current profile thuộc cùng Source. Chứa cờ legacy và priority inventory riêng. Index từng phần cho Source legacy. Trigger và protected import/profile submit quản lý trạng thái. |
| source_capability_profiles | UUID PK. FK ghép Source/Account/allowance qua immutable binding, đồng thời cố định adapter/version. FK Source/revision và Product. Chứa capability, tham chiếu allowance/reset, hạn hiệu lực, actor và timestamp khai báo. Index Source/thời điểm/ID cho history. Submit cấu thành và niêm phong revision. |
| source_profile_plans | PK profile/Plan Version và hai FK. UUID Plan Version là phạm vi operator attests. Trigger chỉ cho insert trước khi niêm phong và khóa update/delete. |
| source_profile_models | PK profile/Product Model và hai FK. Mapping tường minh giữa Model Right, upstream model và protocol OPENAI_RESPONSES. Trigger giữ vòng đời như danh sách Plan Version. |
| source_profile_evidence | UUID PK, FK profile và Admin, unique profile/kind. Scope Source/Account/allowance/credential/Plan Version theo immutable profile. Ghi method, digest, observed/submitted/valid-until. Trigger khóa update/delete. |
| source_profile_reviews | PK profile/verdict, FK profile và verifier. Ghi timestamp DB và reason code. APPROVED xét tám nhóm evidence, SCOPE_REVIEWED xét identity/independence, REJECTED kết thúc hiệu lực. Trigger giữ quyết định cũ. |

Ownership tính trên mọi alias của allowance, gồm assignment hiện hành và ended. Có một Customer lịch sử thì allowance bị loại khỏi inventory public. Có nhiều Customer thì gắn HISTORICAL_OWNER_CONFLICT, loại khỏi điều kiện vận hành và báo review trong history. Ownership đã biết chỉ áp dụng cho allowance liên quan.

Migration 016 yêu cầu mỗi legacy Source có binding canonical, allowance tồn tại và chưa bị đánh dấu tranh chấp, cùng profile đã niêm phong tại current_profile_id. Profile phải khớp Source, Account, allowance và credential revision hiện hành. Chính profile đó cần APPROVED hoặc SCOPE_REVIEWED, chưa bị REJECTED, và đủ evidence IDENTITY lẫn INDEPENDENCE còn hạn theo đúng method của provider policy. Nếu một legacy Source không đạt, LEGACY_IDENTITY_REVIEW_REQUIRED chặn điều kiện sơ bộ của cả ứng viên trên allowance khác. Khi submit revision mới, cơ sở xác minh cũ chỉ còn trong lịch sử. Evidence và verdict phải được nộp và duyệt lại. Tranh chấp canonical giữ trạng thái review_required cho đến khi có quy trình xử lý được phê duyệt riêng. Submit profile, import credential và replay association đều không tự xóa tranh chấp.

Source disabled vẫn có thể dùng SCOPE_REVIEWED với hai evidence để xác định phạm vi alias. Trạng thái SOURCE_INACTIVE vẫn chặn vận hành. Provider và adapter policy trong DB phải còn enabled và khớp binding cùng base URL đã lưu. Rút adapter khỏi policy tin cậy làm mất cơ sở xác minh. Gỡ endpoint legacy khỏi allowlist chạy request chỉ thay đổi khả năng sử dụng endpoint đó để vận hành, khi policy nhận diện adapter vẫn còn hợp lệ. Quy trình rà soát phạm vi dùng hồ sơ và không kết nối provider.

## Admin API

Admin session qua Authorization Bearer. Guard yêu cầu HTTPS trong production. JSON tối đa 32 KiB. Lỗi xác thực trả 401, HTTPS trả 403, DTO trả 400, đối tượng vắng trả 404, xung đột trả 409, lỗi nội bộ hoặc Audit trả 503 dạng rút gọn. DTO dùng allowlist. Mọi mutation mới thành công ghi Audit atomically, trừ replay identity tương đương.

| Method và path | Body hoặc query | Thành công và replay |
| --- | --- | --- |
| POST /admin/sources | name ≤ 200, provider label ASCII ≤ 80, baseUrl ≤ 2048, apiKey ≤ 8192 byte, models 1–200 ID riêng biệt, sourceType MANUAL hoặc EXTERNAL_PURCHASED. Tùy chọn expiresAt ISO 8601 offset và inventoryPriority 0–1.000.000 mặc định 100. | 201 gồm id, name, provider, baseUrl, sourceType, models, expiresAt, inventoryPriority, status, verificationStatus, preliminaryPublicInventoryEligible. Duplicate fingerprint trả 409, kể cả URL khác. |
| POST /admin/sources/:sourceId/identity | provider, realm, scopeType, accountExternalId, resourceExternalId, adapter, adapterVersion. Slug ≤ 40, version nguyên 1–1.000.000. | 200 với sourceId, accountId, allowanceId, outcome DECLARED hoặc EXISTING. Replay EXISTING bỏ qua Audit. Quarantine trả 200 với outcome IDENTITY_CONFLICT, sourceId, allowanceId, disputedAllowanceId. Scope/realm/adapter thiếu trust trả 409. |
| POST /admin/sources/:sourceId/profiles | productId, planVersionIds (1–32 UUID), capabilities (0–32 slug), validUntil ISO 8601 offset, mappings (0–200 object productModelId, upstreamModelId, protocol). Tùy chọn usageAllowanceRef, resetPolicyRef dạng ID ASCII ≤ 160. | 201 với id, sourceId, status DECLARED. Mỗi submit tạo revision riêng. Plan Version phải là Subscription đã published hoặc retired cùng Product. |
| POST /admin/sources/:sourceId/profiles/:profileId/evidence | kind, method, digest đúng 64 hex thường, observedAt và validUntil ISO 8601 offset. | 201 với id, profileId, kind, status DECLARED. Evidence trùng kind hoặc profile đã đóng/superseded trả 409. Profile thuộc Source khác trả 404. |
| POST /admin/sources/:sourceId/profiles/:profileId/review | verdict APPROVED, SCOPE_REVIEWED hoặc REJECTED. reason REVIEWED cho hai approval, CONFLICT, INSUFFICIENT_EVIDENCE hoặc INCORRECT_DECLARATION cho rejection. | 200 với id, sourceId, verdict, reason. Có thể reject sau approval. Replay cùng loại và approval thiếu evidence/current revision trả 409. |
| GET /admin/sources/:sourceId/profiles | limit 1–100 mặc định 50. offset 0–100.000 mặc định 0. | 200 với identity, data, limit, offset. Identity có UUID nội bộ, realm/adapter/version, người khai, priority, con trỏ profile/revision, cờ legacy/review. Data gồm immutable declaration, mappings, evidence metadata và quyết định. |
| GET /admin/sources/:sourceId/compatibility/:planVersionId | Không nhận query hoặc body nghiệp vụ. | 200 với IDs, Source type, priority, evaluatedAt, requiredValidUntil, verifiedValidUntil, checkoutWindowSeconds, safetyMarginSeconds, kết quả từng thành phần, cờ synthetic và reason arrays. Mỗi lần gọi đánh giá ở DB time mới. |

Import kiểm exact base URL qua UpstreamPolicy.approve. SourceCredentials dùng AES-256-GCM, nonce, auth tag, key version và HMAC fingerprint độc lập. Protected function nhận dữ liệu mã hóa với Source UUID do server sinh. Unique fingerprint trên bảng cũ áp dụng thống nhất. Response, lỗi và Audit không chứa credential material hay digest evidence. Evidence có digest, các enum và timestamp. Credential, provider body, prompt, URL và dữ liệu Customer không thuộc schema evidence. Workflow không gọi provider.

Các nhóm evidence gồm IDENTITY, INDEPENDENCE, PRODUCT_TIER, MODEL_MAPPINGS, AGENT_CAPABILITY, ALLOWANCE_RESET, SOURCE_VALIDITY và COMMERCIAL_AUTHORIZATION. Policy thật chọn OWNER_REVIEW và fixture dùng SYNTHETIC_FIXTURE. Tên/code Tier không tham gia quyết định. Operator attests rõ các UUID Plan Version sau khi so sánh Product, Model Right, capability, allowance và reset theo snapshot. Predicate kiểm lại các trường có cấu trúc. Tham chiếu allowance/reset là ID ngữ nghĩa đã được review và phải khớp yêu cầu của version cụ thể. Reference lịch sử ngoài định dạng ID khiến compatibility đóng an toàn. Evidence review ghi nhận quyết định thủ công và được kiểm tra lại ở từng preview.

## Compatibility và thứ tự

public.source_compatibility(uuid,uuid,text[]) là predicate chung. evaluateSourceCompatibility gọi hàm bằng transaction client và exact endpoint policy snapshot từ server. Policy realm/adapter đọc từ DB. Preview không ghi dữ liệu. HTTP không nhận timestamp, actor hoặc policy từ caller.

| Thành phần | Reason codes |
| --- | --- |
| Capability | SUBSCRIPTION_VERSION_REQUIRED, NO_CURRENT_PROFILE, PROFILE_UNVERIFIED, PROFILE_REJECTED, CREDENTIAL_REVISION_MISMATCH, PRODUCT_MISMATCH, PLAN_VERSION_NOT_ATTESTED, REQUIRED_CAPABILITY_MISSING, ALLOWANCE_RESET_MISMATCH, MODEL_MAPPING_MISSING, UNSUPPORTED_PROTOCOL, CAPABILITY_EVIDENCE_MISSING_OR_STALE |
| Vận hành | SOURCE_INACTIVE, IDENTITY_UNRESOLVED, ALLOWANCE_REVIEW_REQUIRED, IDENTITY_EVIDENCE_MISSING_OR_STALE, COMMERCIAL_AUTHORIZATION_MISSING_OR_STALE, VALIDITY_EVIDENCE_MISSING_OR_STALE, ENDPOINT_NOT_APPROVED, TRUST_POLICY_MISSING, VALIDITY_UNKNOWN, VALIDITY_INSUFFICIENT, CREDENTIAL_REVISION_MISMATCH, HISTORICAL_OWNER_CONFLICT |
| Catalog mở bán | CATALOG_NOT_FOR_NEW_SALE khi version không published hoặc Plan, Product, Category, Tier hay một Model Right không đạt F01. Purchased rights được đánh giá riêng. |
| Allowance sơ bộ | HISTORICAL_OWNER, HISTORICAL_OWNER_CONFLICT, LEGACY_IDENTITY_REVIEW_REQUIRED, SYNTHETIC_ONLY. preliminaryCandidate cho biết kết quả kỹ thuật theo scope và preliminaryPublicInventoryEligible còn yêu cầu policy thật. |

orderCompatibleSources mặc định lọc ứng viên đủ điều kiện sơ bộ public. Chế độ SYNTHETIC_FIXTURE dùng trong test. Thứ tự là MANUAL trước EXTERNAL_PURCHASED, validity đủ ngắn nhất theo microsecond, priority tăng dần, Source ID rồi allowance ID. Kết quả giữ allowance ID để Task C deduplicate aliases. Source status, historical available, current_version_id và kết quả preview có nghĩa riêng. Preview thể hiện trạng thái tại một thời điểm và phạm vi chính sách cụ thể.

## Transaction và quyền

Import, association, submit profile/evidence, review, disable và compatibility lấy transaction advisory lock 725190133. TypeScript chuẩn hóa URL và mã hóa trước transaction. Catalog HTTP dùng cùng lock. Compatibility khóa Plan → Plan Version → Product → Category → Tier → các Model UUID tăng dần → Source. Sau khi đợi, hàm đọc lại trạng thái và lấy clock_timestamp trên READ COMMITTED, kể cả khi Catalog metadata đang được sửa qua SQL theo quyền cũ. Review và disable đọc lại current state sau advisory lock. Task C cần giữ transaction từ lúc gọi predicate tới protected claim và phối hợp disable với claim/payment-finality.

Source Admin gọi source_import_unverified, source_associate_identity, source_submit_profile, source_submit_evidence, source_review_profile, source_profile_history và source_compatibility. source_disable vẫn theo migration 014. Các definer có owner trùng migration ledger, search_path cố định pg_catalog,pg_temp, quan hệ đủ schema và payload hạn chế. Gateway/PUBLIC không có EXECUTE cho chúng. Direct writes vào Source/Assignment và bảng mới bị từ chối cho cả hai application roles. Credential không được SELECT. Gateway giữ authority candidate read-only của 013 và quyền maintenance đã duyệt. Grants script áp dụng lại được và kiểm effective table/column/function grants, grant option, PUBLIC, owner, definer và search_path. Startup yêu cầu migration 016 và đối chiếu checksum 015 cùng 016, bằng quyền SELECT metadata sẵn có. Migration 016 chỉ thay định nghĩa predicate hiện hành, giữ nguyên chữ ký, owner, ACL, lock, kết quả và reason codes. CLI giữ Source reads và disable theo ranh giới cũ.

| Phụ thuộc | Quyết định | Thay đổi |
| --- | --- | --- |
| sources.module.ts, inventory.ts | KEEP / ISOLATE | Giữ disable, đọc Source/assignment và available lịch sử. Bỏ stub import cũ. Legacy selection/coverage ngoài execution graph. |
| credentials.ts, upstream-policy.ts | KEEP | Dùng lại AES-GCM/HMAC, exact URL allowlist. |
| admin.module.ts, management.ts, validation.ts, mutation.ts | EXTEND / KEEP | DTO import mới, route identity/profile mới, giữ Auth, transport, pagination, Audit và xử lý lỗi. |
| catalog.ts, catalog.controller.ts, coverage.ts, entitlements.ts | KEEP / ISOLATE | Dùng Plan Version, Model Rights, Tier snapshot và F01. Giữ mapping lịch sử và các mutation đã khóa. |
| cli.ts | KEEP | Source list/assignments/disable được hỗ trợ. Các consumer CLI giữ trạng thái khóa. |
| Grants, startup, migrations 001–014 | EXTEND / KEEP | Function authority và checkpoint 015. Giữ bytes 001–014 và Assignment deny. |
| Active/historical test runners | EXTEND / ISOLATE | Giữ các entry active A.1 với thay đổi được ghi dưới đây. Test lịch sử vẫn ở checkpoint đã định. |
| Gateway, checkout, reservation, payment, activation, allocation và reuse | KEEP / DEFER | Giữ maintenance và F01/F02. Mutation thương mại và execution chờ milestone được duyệt. |

## Kiểm thử, nghiệm thu và giới hạn

Hai mục A.1 về HTTP/stub import giữ kiểm tra xác thực và no-side-effect, đổi kỳ vọng import sai DTO thành 400. Các route mutation cũ còn lại giữ 503. Mục populated 013→014 giữ so sánh bảng cũ, thêm deny trên role ngay sau áp dụng 014. Cùng fixture kiểm tra populated 014→015 và provisioning lặp. Hai suite Subscription đổi tổng migration thành 15 và giữ kiểm tra phiên bản cũ, F01 cùng candidate quyền đọc. Các mục active còn lại tiếp tục chạy. Danh sách từng mục, checksum và log nằm trong gói review. [Báo cáo triển khai và nghiệm thu](../IMPLEMENTATION.md)

Policy provider thật, quy trình rà soát alias và chứng từ, semantics allowance/reset, freshness, safety margin, xử lý scope chồng, quarantine và payment-finality cần xác nhận riêng trước mốc sử dụng tương ứng. Tất cả fixture là tổng hợp. Phần hoàn thành dừng ở local validation và review package.
