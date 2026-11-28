# Task 1.5.4G — Nghiệm thu end-to-end Shop TNS

## Checkpoint và phạm vi

Task F ở commit `fed7131cf1fec682686072f95cbfc3629805ab96` (Usage Persistence and Gateway Integration), cha `3c06f4bcbb3c1f57f2582d1a2819e4b07ad13f84`. Cả 176 tệp nguồn khớp byte với ZIP Task F Final Patch đã duyệt. ZIP có 209 tệp, 208 mục manifest và SHA-256 `27ac8399cdd88c6eb24a1b8305457b605116b1176a025089c42a6ebd4ffad9ac`. Baseline độc lập đạt 244/244 (232 leaf, 12 parent).

Migrations 001–024 được đối chiếu byte-for-byte với checkpoint. SHA-256 của 023 là `5820c57efabe4f0873bb1de8aa4d14c123c809c866e0f6af1e0873de4e6d5360`. SHA-256 của 024 là `ddebde9dd6828f8c595c6ae19492d505a0074277de22aee77c97efd30a1fde2a`. Phạm vi thay đổi là test harness, đăng ký suite và tài liệu.

## Luồng kiểm thử

`test/shop-tns-e2e.test.cjs` chạy 16 ca trên PostgreSQL tạm. Helper `test/shop-tns-e2e-fixtures.cjs` dựng hai app NestJS và provider HTTP loopback. Admin HTTP chạy qua `source_admin`, Customer qua `gateway_runtime`. Các operation checkout, exposure, verified synthetic payment, fulfillment, reissue và execution fixture dùng quyền `commerce_fixture`. Owner tạo role, seed chính sách provider tổng hợp, chạy migration, đọc invariant và tiêm lỗi PostgreSQL có giới hạn. Gói thành công được tạo bằng checkout, payment và fulfillment hiện có.

```mermaid
flowchart LR
    A["Admin HTTP và bằng chứng Source synthetic"] --> S["Stock theo allowance"]
    S --> O["Checkout và reservation"]
    O --> P["Verified synthetic payment"]
    P --> F["Fulfillment, Subscription, Restricted Key"]
    F --> G["HTTP fixture, admission, single-use dispatch"]
    G --> M["Provider loopback JSON/SSE"]
    M --> E["Outcome đã ghi và request đã chốt"]
    E --> U["Customer/Admin Usage"]
```

Đọc inventory HTTP công khai và đọc stock synthetic được kiểm tra riêng. Hold ban đầu thật theo database là 600 giây. G05 dùng revision test 3 giây và worker thực tế. G11 dùng duration 4 giây hợp lệ trong catalog để quan sát expiry theo PostgreSQL. G07 và G14 đưa retry đến hạn bằng fixture sau khi xác minh đã có lịch retry durable. G14 dùng IPC và SIGKILL ở ba mốc tiến trình. SQL barrier và `pg_blocking_pids` xác minh tranh chấp trong G04, G06 và G14. Backpressure được kiểm tra ở tầng transport trong suite cũ. HTTP G12 kiểm tra frame đầu, abort, deadline và giới hạn body.

## G01–G16

Bằng chứng `business-evidence.json` ghi expected, actual và invariant theo từng test ID. `inventory-progression.json` giữ các mốc stock. `transaction-and-recovery.json` ghi PID đợi khóa, kết quả process interruption, timestamps và retry.

| ID | Kết quả | Bằng chứng nghiệm thu |
| --- | --- | --- |
| G01 | PASS | Provisioning Admin HTTP, stock 1→0→0, hold 600s, một ACTIVE Subscription, một default Restricted Key. JSON/SSE cùng allocation và Usage 1550. |
| G02 | PASS | Năm allowance, ba duration và ba gói riêng. Stock mỗi Plan 5→4→3→2→2. Giữ 2 ngay sau fulfillment và sau execution. Ba POST đúng Source và model mapping. |
| G03 | PASS | Hai aliases cùng một allowance. Hai Plan cùng đọc 2→1→2→1. Sau cấp phát, Customer khác chỉ còn allowance độc lập. Public stock synthetic bằng 0. |
| G04 | PASS | Hai checkout đợi khóa. Một Order thắng, một OUT_OF_STOCK. Replay giữ ID và deadline, conflict bị từ chối. Chỉ Order thắng có payment, allocation và execution. |
| G05 | PASS | Stock 3→0→1→2 qua hold, worker expiry và nonpayment. Exposure chưa rõ vẫn blocking. Source đã disable không quay lại stock. |
| G06 | PASS | Duplicate song song cho một payment ID. Hai transaction khác nhau tranh cùng Order chỉ có một canonical. Sai amount/currency/binding/time bị cô lập. Delay giữ succeeded_at. Late payment sau release giữ obligation, allocation mới còn nguyên. |
| G07 | PASS | Lỗi ghi event FULFILLED rollback toàn bộ fulfillment. Verified payment còn durable và Admin thấy obligation. Gói khác tiếp tục. Processor mới chốt đúng Order gốc sau backoff, một payment fact. |
| G08 | PASS | Delivery UNCERTAIN không phát lại key cũ. Reissue generation 2, revoke key cũ, giữ allocation và expiry. Default key không đổi thành Universal, additional Universal hoạt động. |
| G09 | PASS | Restricted và Locked Universal từ chối model ngoài gói. Auto-switch trả union distinct, chọn package hết hạn sớm theo fallback hoặc preferred khi được cấu hình. |
| G10 | PASS | Bản sale mới đổi giá, model và capability. Bản mua cũ giữ term snapshot, vẫn thực thi sau retire. Checkout sale cũ bị từ chối. |
| G11 | PASS | Expiry, revoke, disable và rejected profile chặn admission mới. POST đang chạy giữ allocation gốc và chốt sau disable. Universal chạy gói khác đã mua. Expired allocation không quay lại stock. |
| G12 | PASS | 11 POST qua JSON/SSE thật. Completed, failed, incomplete, cancelled, timeout đúng trạng thái. Valid 1200/350/1550, zero và NULL đúng chất lượng. Body sai kiểu và body vượt ngưỡng bị từ chối. |
| G13 | PASS | Mock 429, đúng một POST. Bằng chứng Usage thiếu giữ NULL, không mua, trả tiền hay cấp allocation mới. Stock 1→1. |
| G14 | PASS | SIGKILL tại admission, intent và outcome cho ba lý do khác nhau. Hai lượt tranh một execution chỉ có một quyền dispatch, một POST, một outcome và một finalization. Retry bền vững, hàng khỏe tiếp tục, recovery thêm 0 POST. |
| G15 | PASS | Hai khách hàng có Usage 3/1, hai keys của A dùng chung Customer scope. Admin đối chiếu Order→payment→allocation→Subscription→Source/key→execution→Usage. Late observed outcome có applied=false và lịch sử đã chốt giữ nguyên. |
| G16 | PASS | App thường có dữ liệu đã fulfill. Valid key nhận 503 ở cả hai endpoint, thiếu/sai nhận 401. Không POST, execution hay finance write. Module graph không có FixtureExecution hoặc SubscriptionRecovery. Legacy mutation vẫn 503. |

## Đối chiếu dữ liệu xuyên thành phần

Mỗi G01–G16 chạy truy vấn chỉ đọc trên claim, fulfillment, payment, Entitlement, delivery generation, execution, request, outcome, finalization và billing. Kết quả là đối tượng rỗng cho từng ca. Truy vấn phát hiện claim/allowance trùng, thiếu verified payment, quyền sở hữu sai, thời hạn lệch, hai key generation active, execution không khớp allocation và Usage bị chốt sai. Kiểm tra stock ở G01–G05, G07–G08, G11 và G13 bổ sung kiểm tra alias, historical ownership và phạm vi public. Snapshot bảng trước và sau execution ở G01, G02, G09, G12–G16 kiểm tra không có thay đổi inventory hay tiền. G15 kiểm tra riêng timestamp và Usage đã chốt khi evidence đến muộn.

## R01–R13

| ID | Verdict | Bằng chứng |
| --- | --- | --- |
| R01 | PASS | G01–G05 đối chiếu distinct allowance, stock nhiều Plan, hold và restore. |
| R02 | PASS | G04 tranh allowance cuối bằng hai session, một thắng và replay giữ identity. |
| R03 | PASS | G01 hold 600s. G05 expiry chỉ giải phóng sau xử lý exposure an toàn. |
| R04 | PASS | G01, G02, G06, G07 xác minh verified synthetic payment, ACTIVE và obligation. |
| R05 | PASS | G02, G06, G07 đối chiếu succeeded_at, immutable duration và retry. |
| R06 | PASS | G01, G08, G09 kiểm tra default Restricted, delivery, revoke và additional Universal. |
| R07 | PASS | G02–G04 mỗi gói một allowance độc lập, alias cạnh tranh cùng claim. |
| R08 | PASS | Commerce case `candidate ordering is stable to the microsecond and skips ineligible priority` kiểm tra thứ tự sau compatibility. |
| R09 | PASS | G01, G09–G11 cùng Source Identity kiểm tra model mapping, capability và purchased rights. |
| R10 | PASS | G12, G13, G15 và invariant finance giữ non-financial Usage và technical bounds. |
| R11 | PASS | Mock 429 G13 giữ allocation, không retry hay thay Source. |
| R12 | PASS | G03, G06, G11 giữ historical ownership. Legacy migration/Source Identity giữ assignment cũ. |
| R13 | PASS | G05–G08 và G14 giữ claim, obligation, key và retry an toàn trong các lỗi tổng hợp. |

## P01–P36

`C` là `test/commerce.test.cjs`. `Gxx` là ca cùng ID trong `test/shop-tns-e2e.test.cjs`. Suite full và integration thực chạy các ca Commerce, Source Identity, Catalog/Authorization, Protocol và Transport được dẫn. Full cũng thực chạy các ca migration và startup ngoài integration. Các kịch bản ký/xác minh bên ngoài dùng fixture synthetic và còn điều kiện ở phần trạng thái release.

| ID | Quy tắc | Invariant và ca hỗ trợ đã chạy | G | Verdict và giới hạn |
| --- | --- | --- | --- | --- |
| P01 | R01, R02 | C `concurrent different buyers and plans cannot acquire separate aliases of the last unit` kiểm tra một claim thắng. | G04 | PASS |
| P02 | R01, R07 | C `stock is read-only, counts independent aliases and separates synthetic and public stock`, `source-identity.test.cjs` ca `concurrent canonical quota registration shares one unit across accounts, credentials and adapters`. | G03 | PASS, chứng cứ synthetic. |
| P03 | R01 | C `atomic checkout, overlap, replay, exact commercial snapshot and rollback`, stock theo từng Plan. | G02, G03 | PASS |
| P04 | R01, R03 | C `atomic checkout, overlap, replay, exact commercial snapshot and rollback`, overlap giảm và rollback. | G02–G05 | PASS |
| P05 | R03, R13 | C `Task D payment deadline, release and duplicate fulfillment races preserve claim ownership` và `F01 possible exposure and old retry generations remain fenced`. | G05, G06 | PASS synthetic. |
| P06 | R04, R06 | C `Task D paid purchase consumes the same allowance and delivers a single restricted fixture key` và `Task D separates COMMIT ambiguity and lost delivery from commercial replay`. | G06, G08 | PASS |
| P07 | R04, R13 | C `Task D paid purchase consumes the same allowance and delivers a single restricted fixture key`, transaction ID reuse fail. | G06 | PASS |
| P08 | R04, R05 | C `Task D keeps rejected and exceptional verified payments separate from fulfillment authority` kiểm exact amount, currency, binding và time. | G06 | PASS synthetic, signature provider DEFERRED. |
| P09 | R12, R13 | C `Task D payment deadline, release and duplicate fulfillment races preserve claim ownership` giữ owner mới. | G06 | PASS |
| P10 | R08, R09, R13 | C `Task D requires complete purchased rights and current compatibility after locking` giữ verified fact khi eligibility mất. | G07, G11 | PASS |
| P11 | R04, R13 | C `Task D survives fulfillment write failures, missing retry metadata and concurrent recovery` tiêm lỗi vào assignment, Entitlement, key, allocation và delivery. | G07 | PASS |
| P12 | R04, R06 | G07 tiêm lỗi audit event FULFILLED. C `Task D separates COMMIT ambiguity and lost delivery from commercial replay` tiêm lỗi bảng delivery generation trong rotate. | G07, G08 | PASS trên các điểm ghi của contract hiện có. |
| P13 | R04, R06 | C `Task D separates COMMIT ambiguity and lost delivery from commercial replay` dùng commit ambiguity và lookup theo ID gốc. | G07, G08 | PASS, adapter tiêm lỗi ACK. |
| P14 | R06 | C `Task D separates COMMIT ambiguity and lost delivery from commercial replay` và G08 kiểm uncertain delivery rồi reissue. | G08 | PASS |
| P15 | R05–R07 | C `Task E three purchased packages use their dedicated allowances through real transport`, G02 mua ba gói. | G02 | PASS |
| P16 | R02, R04 | C `Task D survives fulfillment write failures, missing retry metadata and concurrent recovery` kiểm deferred constraint. G16 context GUC không cấp DML. | G16 | PASS |
| P17 | R07, R12 | `source-identity.test.cjs` ca `unidentified legacy risk, ended ownership, alias conflict and safe containment`, C fulfillment wrong-owner fault. | G03, G06 | PASS |
| P18 | R04, R12 | `subscription-authorization.test.cjs` ca `actual PostgreSQL candidates are empty for pending, revoked and legacy packages`. | G16 | PASS, fixture lịch sử. |
| P19 | R06, R09 | `subscription-authorization.test.cjs` ca `retired purchased version and preferred then expiry order are preserved`, C Task E scope và Postgres waits. | G09, G11 | PASS |
| P20 | R05, R09 | C `Task E admission and dispatch reject current operational and identity changes` và hai ca admission timing F01. | G11 | PASS |
| P21 | R07, R09 | C `Task E dispatch is fenced by scope, database changes, deadline and uncertain COMMIT` và F02-A. | G14 | PASS |
| P22 | R10, R11 | `gateway-transport.test.cjs` ca `redirect rejection does not follow or retry POST` và `EOF without terminal, truncated tail and malformed frame stay incomplete`. | G12, G13 | PASS loopback. |
| P23 | R10 | `protocol-usage.test.cjs` ca `non-financial usage validates exact counts, duplicates, conflicts and lifecycle`, C HTTP Task F. | G12–G15 | PASS |
| P24 | R04, R10, R12 | `legacy-fulfillment-upgrade.test.cjs` ca `populated 013 to 014 to 015 preserves all business rows and stored migration history`, `source-identity-review-safety.test.cjs` các ca 015→016, 022→023, 023→024. | G16 | PASS tổng hợp nhiều fixture upgrade. |
| P25 | R09, R10 | `gateway-transport.test.cjs` ca `F01 duplicate-property encoded credential never reaches strict downstream or monitoring`, F02 terminal classifier, UTF-8 và backpressure. | G12 | PASS, backpressure đo tại transport. |
| P26 | R08 | C `candidate ordering is stable to the microsecond and skips ineligible priority`. `source-identity.test.cjs` ca `clock, validity, safety and endpoint policy are re-evaluated without writes`. | G03 | PASS |
| P27 | R08, R09 | `source-identity.test.cjs` ca `stale evidence and credential edits invalidate earlier readiness` và `mapping, agent, allowance and approved Plan Version are each mandatory`. | G01, G11 | PASS synthetic. |
| P28 | R02, R05 | C `atomic checkout, overlap, replay, exact commercial snapshot and rollback` và `F01 finalization boundaries and historical replay`. | G04, G10 | PASS |
| P29 | R03, R13 | C `payment exposure fences expiration and cancellation; reconciliation is generation-specific` và Final Patch C về exposure. | G05 | PASS state fencing synthetic, invoice provider DEFERRED. |
| P30 | R05, R13 | C `Task D only fulfills committed facts and never restarts elapsed purchased validity` và ca sai timestamp. | G06, G11 | PASS |
| P31 | R06 | C `Task D paid purchase consumes the same allowance and delivers a single restricted fixture key`, policy PATCH và key mới. | G08, G09 | PASS |
| P32 | R10, R13 | C Task F process interruption và F02-B/C. | G14, G15 | PASS, recovery metadata. |
| P33 | R07, R09 | C `Final Patch F02-D discovery sees committed Source disable and keeps scoped distinct public models` và discovery đợi khóa. | G09–G11 | PASS |
| P34 | R02, R10, R12 | `legacy-fulfillment-deactivation.test.cjs` ca `legacy deactivation across actual HTTP, service, restricted SQL and CLI boundaries`, `gateway-startup.test.cjs` ca migration 024. | G16 | PASS |
| P35 | R02, R10 | `maintenance.test.cjs` ca `authenticated JSON, SSE and discovery fail closed without provider traffic or billing headers`. | G16 | PASS |
| P36 | R04, R13 | G06 hai transaction khác nhau chờ commerce lock cùng Order. C `Task D paid purchase consumes the same allowance and delivers a single restricted fixture key` giữ additional obligation. | G06 | PASS synthetic, policy refund DEFERRED. |

## AC01–AC56

Verdict dưới đây áp dụng trong phạm vi local/synthetic được giao. Các hệ thống bên ngoài có trạng thái riêng ở phần release.

| ID | Verdict | Bằng chứng |
| --- | --- | --- |
| AC01 | PASS | Git archive Task F khớp 176 nguồn và 208 mục manifest của ZIP đã duyệt. |
| AC02 | PASS | Baseline 244/244, test inventory đối chiếu từng tên và cấp cha/con. |
| AC03 | PASS | Ma trận R01–R13 và phạm vi diff test/tài liệu giữ contract. |
| AC04 | PASS | Bộ active giữ các ca Final Patch B/C/D/E/F và Task 1.5.3. |
| AC05 | PASS | 36 hàng P giữ ID, rule, invariant, test, G và giới hạn. |
| AC06 | PASS | G01 provisioning thật qua Admin HTTP và synthetic evidence theo role. |
| AC07 | PASS | G01 checkout, exposure, verified payment, fulfillment, delivered key, JSON/SSE và Usage. |
| AC08 | PASS | G02 ba Order, payment, allowance và gói độc lập. |
| AC09 | PASS | G01/G02 default Restricted và kiểm scope từng allocation. |
| AC10 | PASS | G02/G03 stock nhiều Plan và canonical alias. |
| AC11 | PASS | G04 hai giao dịch chờ PostgreSQL, một claim và một Order đủ quyền. |
| AC12 | PASS | G04 replay giữ Order ID và payment deadline. |
| AC13 | PASS | G01 đo đúng 600s theo hai timestamps database. |
| AC14 | PASS | G05 worker chạy thật và trả allowance eligible về stock. |
| AC15 | PASS | G05 uncertain exposure vẫn `QUARANTINED` đến khi có nonpayment. |
| AC16 | PASS | G06 duplicate, sai binding, sai amount/currency/timestamp và additional payment. |
| AC17 | PASS | G06 callback trễ và starts_at khớp trusted synthetic succeeded_at. |
| AC18 | PASS | G06 late payment giữ obligation, allocation đã cấp cho Customer mới giữ nguyên. |
| AC19 | PASS | G07 fault sau ghi fulfillment, payment fact và Admin obligation vẫn đọc được. |
| AC20 | PASS | G07 restart processor và replay không nhân đôi Order/payment/allocation. |
| AC21 | PASS | G08 reissue đổi key, giữ entitlement, allowance và expiry. |
| AC22 | PASS | G10 đổi giá/model/capability, retire sale và giữ purchased snapshot. |
| AC23 | PASS | G09 Restricted key HTTP từ chối model ngoài scope. |
| AC24 | PASS | G09 Locked Universal HTTP cố định preferred package. |
| AC25 | PASS | G09 auto-switch theo preferred/expiry. Task E giữ các ca timing và ordering bổ sung. |
| AC26 | PASS | G09 union hai models, dedup model chồng lấn, public IDs. |
| AC27 | PASS | G11 expiry, revoke, disabled Source và rejected profile chặn eligibility. |
| AC28 | PASS | G01, G02 và G12 mock kiểm Source và model mapping. |
| AC29 | PASS | G12 đọc frame SSE trước terminal, sau đó đọc incremental đến EOF. |
| AC30 | PASS | G12 đối chiếu 11 tổ hợp protocol/outcome/Usage và giới hạn body. |
| AC31 | PASS | G12 exact 1200/350/1550, zero/NULL. Task F F01 giữ giá trị vượt miền Number an toàn. |
| AC32 | PASS | G13 upstream 429, một POST, stock và allocation không đổi. |
| AC33 | PASS | G11 disable sau POST vẫn chốt attribution gốc. G14 tranh dispatch trên một execution. |
| AC34 | PASS | G14 ba child processes báo checkpoint durable qua IPC rồi bị SIGKILL. |
| AC35 | PASS | G14 đo số POST sau recovery và G15 late synthetic observation không gọi network. |
| AC36 | PASS | G07 healthy fulfillment tiếp tục. G14 retry schedule giữ qua worker mới, healthy execution vẫn chốt. |
| AC37 | PASS | G15 Usage nhiều keys của một Customer và cách ly Customer B. |
| AC38 | PASS | G15 Admin đọc chuỗi Order-to-Usage bằng các API đã xác thực. |
| AC39 | PASS | G15 outcome late có applied=false, timestamp và token gốc giữ nguyên. |
| AC40 | PASS | Mỗi G chạy consistency SQL, tập mismatch rỗng và kiểm stock/snapshot riêng. |
| AC41 | PASS | G01/G02/G13/G14 đối chiếu stock, allocation và bảng commerce trước/sau execution và recovery. |
| AC42 | PASS | Invariant `SUBSCRIPTION_NOT_APPLICABLE`, không request_billing hoặc Credit Ledger write mới. |
| AC43 | PASS | G03/G06/G11 giữ canonical ownership. Source Identity và upgrade giữ history cũ. |
| AC44 | PASS | SHA-256 và byte của 001–024 đối chiếu với Git archive. |
| AC45 | PASS | `helpers.cjs` chạy migrate hai lần, G setup chạy hai grants scripts mỗi script hai lần. |
| AC46 | PASS | Legacy nâng cấp 013→015, financial trước 015, pending 013 và monitoring 023→024 có snapshot dữ liệu. |
| AC47 | PASS | Startup thật khớp checksum, ACL và từ chối grants vượt quyền. |
| AC48 | PASS | G16 legacy HTTP 503. A.1 suite kiểm thêm service, CLI và SQL. |
| AC49 | PASS | G16 503 cho key hợp lệ và 401 cho thiếu/sai. POST/query counts giữ nguyên. |
| AC50 | PASS | G16 module graph không có fixture providers. SQL role fixture vẫn bị chặn direct DML. |
| AC51 | PASS | `scripts/test-maintenance.cjs` đăng ký file G cho full và integration. |
| AC52 | PASS | Kết quả thật trong bảng validation và raw logs. |
| AC53 | PASS | Build, secret scan nguồn/ZIP và whitespace checks. |
| AC54 | PASS | ZIP CRC, manifest hash, diff thuận/ngược và tái dựng byte-for-byte. |
| AC55 | PASS | Giữ log chẩn đoán G-ENV01, nguyên nhân và lượt xác minh sau sửa fixture. |
| AC56 | PASS | Release matrix tách local/synthetic và các điều kiện phải xác minh bên ngoài. |

## Findings và giới hạn

Trong phạm vi đã chạy không phát hiện lỗi application mới hay dữ liệu bất nhất. **G-ENV01** là sự cố test harness mức thông tin. Lượt chẩn đoán đầu đã chạy 15 ca và gọi `ordinary.get(FixtureExecution)` ở G16 để kiểm tra provider vắng mặt. NestJS xử lý unknown provider bằng đường thoát tiến trình. Node ghi exit 1 và test case cấp file thất bại. Kỳ vọng là kiểm tra module graph mà không làm gián đoạn cleanup. Fixture chuyển sang đọc `ModulesContainer` rồi kiểm provider map. Lượt sau xác minh G16 và cleanup. Phần sửa nằm trong test, không cần phê duyệt thay đổi nghiệp vụ. Log gốc được giữ trong hồ sơ.

Source evidence và payment được phát theo chính sách synthetic. Repo chưa có phép thử tính độc lập vật lý của allowance, chữ ký callback của provider, AI Agent thật hoặc billing provider. Backpressure ở tầng transport và migration lịch sử qua nhiều fixture được đối chiếu với các test active cũ. SQL fault injection vào event FULFILLED và request finalization chỉ diễn ra trong database tạm. Dời `next_retry_at` dùng để kiểm chứng xử lý đến hạn sau khi đã xác nhận lịch retry. Release prerequisites bên dưới nằm ngoài phạm vi nghiệm thu synthetic.

## Trạng thái release

| Hạng mục | Trạng thái | Bằng chứng hoặc điều kiện còn lại |
| --- | --- | --- |
| Catalog Admin, role boundaries, migration 024 và ordinary maintenance | VERIFIED_LOCAL | HTTP role thật, grants, startup và snapshot lịch sử. |
| Compatibility, canonical stock, checkout, reservation | VERIFIED_SYNTHETIC | G01–G05 với synthetic identity và local claims. |
| Payment verification, fulfillment, delivery và reissue | VERIFIED_SYNTHETIC | G06–G08 với verifier và callback transient cục bộ. |
| Discovery, JSON/SSE, Usage, recovery và Admin/Customer visibility | VERIFIED_SYNTHETIC | G09–G15 qua app fixture, PostgreSQL thật và loopback. |
| Provider protocol, native AI Agent, tool/state và multi-turn | DEFERRED_EXTERNAL_VERIFICATION | Cần nguồn được phê duyệt và test Task 1.5.5 cho protocol, state và workload. |
| Allowance độc lập thật, Usage/reset và quyền thương mại | DEFERRED_EXTERNAL_VERIFICATION | Q01, Q02, Q06, Q07 cần chứng cứ thực tế và policy. |
| Real payment verification, finality, clock và refunds | BLOCKED | Q02–Q04 chưa có provider đã duyệt hoặc policy thanh toán. |
| Source Health và replacement | DEFERRED_EXTERNAL_VERIFICATION | Thuộc Task 1.5.6 với chính sách riêng. |
| Capacity, deploy, backup/restore, monitoring và incident response | DEFERRED_EXTERNAL_VERIFICATION | Cần workload, SLO, diễn tập restore và phê duyệt vận hành riêng. |
| Shop Credit charge và commercial token quota trên Subscription | NOT_APPLICABLE | R10 dùng Usage phi tài chính. |

- **Production Gateway: MAINTENANCE**
- **Real payment acceptance: DISABLED**
- **Commercial release: NOT APPROVED**

| Câu hỏi blueprint | Phần đã kiểm tra và quyết định còn lại |
| --- | --- |
| Q01 | Canonical identity đã kiểm tra synthetic. Provider/adapter và chứng cứ độc lập thật chưa duyệt. |
| Q02 | Hold 600s và exposure fencing đã kiểm tra. TTL/safety margin ngoài hệ thống và invoice finality còn mở. |
| Q03 | Synthetic succeeded_at giữ mua đúng thời hạn. Timestamp và thứ tự callback của provider thật chưa xác minh. |
| Q04 | Late/extra payment giữ obligation. Refund, bù thời gian và compensation cần quyết định riêng. |
| Q05 | Delivery transient và reissue synthetic đã qua. Kênh delivery thật và chính sách vận hành còn mở. |
| Q06 | Historical ownership không tự restock. Same-Customer reuse và alias merge cần chính sách được duyệt. |
| Q07 | Disable/reject ngăn truy cập mới. Evidence freshness thật, SLA và thay thế Source cần đánh giá riêng. |
| Q08 | Checkout idempotency protected đã kiểm tra synthetic. Public checkout auth và retention vận hành cần duyệt. |

Trước Task 1.5.5 cần Independent Technical Review và duyệt riêng của Project Owner. Hồ sơ sau đó cần fixture Agent có protocol, tools, state và continuity được xác định, điều kiện provider hợp lệ, danh sách chênh lệch với mock và kịch bản tải có giới hạn. Production vẫn yêu cầu các điều kiện thương mại, vận hành và an toàn ở bảng trên.

## Validation và phạm vi tệp

Windows 11 Pro x64 10.0.26200, Node.js 24.22.0, npm 11.19.1, PostgreSQL 18.6. Các lượt dưới có exit 0, fail/cancel/skip/todo đều bằng 0. Thời gian là số liệu test runner.

| Lệnh | Đạt | Leaf | Parent | Giây |
| --- | ---: | ---: | ---: | ---: |
| `npm.cmd test` trong snapshot Task F | 244/244 | 232 | 12 | 464.639 |
| `node --test test/shop-tns-e2e.test.cjs` | 17/17 | 16 | 1 | 28.292 |
| `npm.cmd test` | 261/261 | 248 | 13 | 465.003 |
| `npm.cmd run test:integration` | 190/190 | 179 | 11 | 297.315 |

Lượt chẩn đoán G-ENV01 ghi 15 ca đỗ, một lỗi cấp file, 0 cancel/skip/todo và exit 1 sau 24.254 giây. Lượt xác minh cuối chạy cả 16 ca. `npm.cmd run build`, `npm.cmd run check:secrets` và `git diff --check` đạt. Full gồm migration, source/catalog/authorization, transport, startup và toàn bộ suite commerce. Integration chạy lại các ca Final Patch B/C/D/E/F thuộc hợp đồng tích hợp. Test inventory đối chiếu đủ 244 mục cũ và 17 mục mới.

Sửa bốn tệp `IMPLEMENTATION.md`, `README.md`, `deploy/READINESS.md`, `scripts/test-maintenance.cjs`. Thêm tài liệu này và hai tệp `test/shop-tns-e2e.test.cjs`, `test/shop-tns-e2e-fixtures.cjs`. Xóa 0 tệp. Source ứng dụng, migrations và test cũ giữ nguyên. Git index sạch.

ZIP `Shop_TNS_Task_1.5.4G_End_to_End_Acceptance_Review.zip` đặt bên ngoài repo. ZIP chứa `review/complete.diff`, các manifest và logs. Kiểm tra thực hiện theo cả hai chiều từ nguồn Task F và Task G. Kết quả nghiệm thu synthetic dành cho review độc lập.
