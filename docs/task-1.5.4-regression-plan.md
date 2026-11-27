# Task 1.5.4 — Kế hoạch regression và acceptance tương lai

**Toàn bộ ca Pxx dưới đây là PLANNED, chưa chạy trong audit A.** Không có implementation inventory/payment/fulfillment/admission production để test. Bằng chứng thực chạy ở A duy nhất là baseline 165/165 (156 lá/9 cha, fail/cancel/skip=0) trên isolated local PostgreSQL/synthetic upstreams; không suy diễn thành các ca này đã đạt.

## 1. Ma trận kịch bản

| ID / milestone | Setup và interleaving chủ động | Invariant / expected result cần kiểm |
| --- | --- | --- |
| P01 / C | Hai Customer tranh Source/unit cuối bằng hai DB sessions, barrier trước claim | Một committed hold/Order thắng; bên kia out-of-stock/conflict; không hai invoice hoặc double claim. |
| P02 / B/C | Hai credentials/Source aliases cùng verified counter scope, khác fingerprint | Một canonical allowance unit; stock=1, hold một alias chặn alias kia. Không split bằng Product/duration/reset date. |
| P03 / C | Một Source phù hợp 7/14/30-day Plan; nhiều Plan share pool | Counts riêng chính xác, tổng vật lý distinct unit; không cộng per-Plan counts. |
| P04 / C | Hold unit phù hợp cả ba duration, đọc stock trước/sau | Tất cả overlapping Plan counts giảm cùng lúc; rollback trả lại visibility; cache không authorize reserve. |
| P05 / C/D | Expiry worker và verified success callback chặn nhau trên Order/claim; success timestamp trước/sau local deadline | Không unconditional release; payment unknown vẫn blocking/quarantine; valid held success fulfill hoặc obligation theo policy; không mất paid fact. |
| P06 / D | Duplicate callback/event trên hai workers, cùng provider transaction, lost response | Một verified fact, một fulfillment/Entitlement/default-key slot; replay trả IDs, không raw key hoặc hash rewrite. |
| P07 / D | Cùng transaction ID được trình cho hai Orders/Customers | Unique binding từ chối Order thứ hai; không reassignment hoặc double entitlement; ghi safe conflict evidence. |
| P08 / D | Wrong exact integer amount, currency, provider realm/signature/Order hoặc Customer binding | Không success authority/fulfillment; review/reject; không nhận client paid/timestamp. Không rounding/FX ngầm. |
| P09 / C/D | Reservation đã release có proof rồi Source allocated Order khác; payment muộn tới | Paid-unfulfilled obligation cho Order cũ; không steal, không auto charge/refill hay sửa validity. |
| P10 / D | Source/profile/endpoint invalid/expired/disabled sau reservation trước fulfill | Fulfill không tạo ACTIVE/delivery; payment fact giữ, obligation/review, claim không public restock khi paid uncertain. |
| P11 / D | Inject DB error giữa claim allocation, Entitlement và Key insert | Whole fulfillment rollback, zero partial ACTIVE/allocation/key; verified paid fact không bị xóa; retry cùng IDs an toàn. |
| P12 / D | Audit INSERT failure trong transaction fulfill/rotate | Không partial successful fulfillment/rotation; obligation/reconciliation thấy paid fact; no raw key delivery khi commit chưa positive. |
| P13 / D | Commit thành công nhưng response bị mất; service restart | Protected original-ID lookup ra cùng allocation/Entitlement/key IDs; không Order mới/duplicate charge/Entitlement. |
| P14 / D | Key disclosure response mất, notification worker retry, raw đã mất từ memory | Không recover hash/plaintext; delivery UNCERTAIN; explicit reauth rotate đúng Entitlement, revoke old generation; không tạo gói/thu tiền mới. |
| P15 / D | Một Customer mua hai lần cùng version, hai idempotency keys thật | Hai Orders/Entitlements/Restricted keys/independent allowances; không merge duration/rights/quota; duplicate same key vẫn một Order. |
| P16 / D/E | SQL role thử INSERT/UPDATE ACTIVE không allocation/fulfillment/verified payment, hoặc client GUC giả | Permission hoặc deferred constraints reject ở COMMIT; không authority chỉ từ TS type/GUC/actor label. |
| P17 / B–E | Cross-Customer claim/allocation/assignment, Source alias có owner khác, legacy assignment ended | Bị reject; first owner/historical scope không clear; no public stock cho previously allocated resource. |
| P18 / D/E | Historical pending Subscription từ 012/013 upgrade, kể cả preference trên Key | Giữ nguyên pending/dates/rights; không automatic activation, no dispatch. |
| P19 / E/F | Restricted Key gói A gọi model chỉ có ở gói B, hoặc A unavailable khi B healthy | Không fallback; additional Universal vẫn ordering preferred→expiry→created→UUID, không merge purchased rights. |
| P20 / E | Revoke Key/Customer/Entitlement, model disable và admission/dispatch tranh locks | Linearization rõ; revalidate sau waits; expiry crossed trong wait thì deny; admitted attribution immutable. |
| P21 / E | Claim replay, lost claim commit response, two process generations, deadline expiry | Một durable consumed intent, không reissue dispatch; uncertain claim không POST; credentials accessor wrong owner/generation/deadline denied. |
| P22 / E/F | Quota 429, redirect, socket loss sau POST bắt đầu, interrupted stream | Tối đa một provider POST attempt; không Source switch/retry hoặc quota replenishment; safe outcome. |
| P23 / F | Completed/failed/incomplete/cancelled/timeout, valid/missing/invalid/conflict Usage | Durable normalized nullable counts; no Credit reservation/debit/tariff/request_billing; metadata retries idempotent, zero fabricated Usage. |
| P24 / mọi migration | Seed financial ledger/holds/resolutions/history + pending + Sources/audits trước upgrade | Byte/row facts giữ nguyên, all migrations checksum/repeat; no financial recovery hoặc reinterpretation paid historical pending. |
| P25 / F/G | F01 duplicate raw JSON properties/escaped credential metadata; F02 missing/contradictory terminal, fragmented UTF-8 | Strict sanitized canonical frames, no encoded leak trong reviewed contract; không false completed/Usage; incremental/backpressure/cancel/bounds giữ. |
| P26 / C | Source ordering: incompatible cheap manual; eligible manual/ext; varied sufficient expiry; Admin priority/ID ties | Compatibility trước; MANUAL→EXTERNAL_PURCHASED→shortest sufficient validity→priority→ID; unknown infinity không eligible. |
| P27 / B/C | Evidence unknown/stale, label đúng nhưng thiếu capability/mapping/commercial authorization | Không verified stock; partial required model match không đủ; source_revision change invalidates proof. |
| P28 / C | Duplicate checkout payload conflict, snapshot retired/repriced sau hold, cached quantity cũ | Same idempotency+payload lookup; different payload conflict; paid Order immutable terms không đổi; new-sale F01 vẫn đúng ở checkout. |
| P29 / C/D | Payment invoice timeout/cancel response mất, terminal unpaid chưa chắc chắn, stale reconciliation observation | Không phát invoice duplicate/không release dựa thời gian; state/attempt revision fencing, safe unknown quarantine. |
| P30 / D | Callback trễ nhưng package còn hạn; payment success đã cách đây >duration; timestamp future/untrusted | starts=verified succeeded_at, không fulfill-time substitute. Case hết hạn/không trust → paid-unfulfilled/review; không silently extend/refund amount. |
| P31 / D | Post-fulfillment policy PATCH cố broaden default Restricted key; additional Universal hợp lệ | Default purpose/Entitlement immutable, security revoke/controlled rotate còn được; additional Universal policy không bị xóa. |
| P32 / F | Crash trước/sau dispatch intent, mất finalization write, worker restart/lease expiry | Retry metadata only, no AI resend; safe incomplete/unknown outcome, immutable attribution, no false persistence success. |
| P33 / F | Model discovery khi có unrelated Source, retired purchased version, một model khác unavailable | Chỉ models từ owned dedicated allocation/requested rights; purchased sales retirement không revoke; discovery không admission. |
| P34 / A.1–F | HTTP, service, CLI, direct SQL thử old pending grant/source consumers/mapping; leaked PUBLIC/excess grants | Deactivation không bypass; disable-only vẫn làm việc; owner HTTP denied; both grants/validator startup synchronized/stale fail. |
| P35 / A–G | Actual normal app endpoints trong maintenance, valid/invalid auth; real-money checkout disabled | POST responses/GET models 503 sau auth, invalid 401; zero public upstream POST/requests/Credit/new paid validity. Synthetic test execution tách khỏi normal public app. |
| P36 / D/G | Concurrent payment facts khác nhau cùng Order; refund/compensation request tự phát | Một fulfilled package; additional payment ghi obligation; không tự refund/charge/đổi hạn; decision yêu cầu approval riêng. |

## 2. Cách tổ chức kiểm thử tương lai

- Unit/component: canonical normalization, compatibility và ordering dùng pure synthetic facts; không gọi real provider để chứng minh giả.
- PostgreSQL integration: clean/populated/repeatable additive migrations, composite FKs/deferred triggers/partial common uniqueness, least-privilege roles; assert dưới role thật, không chỉ owner. Không disable constraint/trigger để tạo positive fixtures.
- Concurrency: dùng hai kết nối và barrier/pg_blocking_pids, điều khiển clock qua trusted fixture/time boundary trong local tests; không dựa sleep may rủi làm proof. Clock timestamp recheck sau lock waits.
- Fault injection: transaction/audit/commit-response/metadata-delivery boundaries; ghi count resource/Entitlement/key/provider POST và compare entire historical rows trước/sau.
- HTTP/application graph: real guards/entry points, không chỉ gọi Controller methods; tests synthetic payment verifier không thành production route. No live data, no Neon/staging/paid providers.
- Security: secrets in values/property names/metadata, exact base allowlist, DNS/IP pinning, TLS hostname, redirects, cancellation/backpressure, scoped credential accessor và no PUBLIC/owner credentials. Không yếu network policy để mock.

## 3. Acceptance reporting và baseline succession

Mỗi milestone ghi command/version/exit, total/leaf/parent, fail/cancel/skip thực tế, fixture vs real DB vs deferred coverage, migration checksums và archive manifest. A không sửa baseline tests để giả thành business mới. Khi A.1 thay approved contract, cập nhật runner/classification có giải thích, giữ historical files/snapshot và meaningful security/history assertions; không silently delete hoặc weaken tests. Planned cases chỉ đổi sang executed khi dependency thật tồn tại và có logs.

G phải chứng minh transaction ownership/exclusivity/payment/fulfillment và non-financial Gateway cùng làm việc trên synthetic fixtures, rồi mới đề nghị production review. Chưa có functional pass result nào cho P01–P36 trong A. Baseline 165-entry pass không chứng minh đã implement checkout/payment/allocation.
