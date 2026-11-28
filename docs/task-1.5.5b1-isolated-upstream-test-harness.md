# Task 1.5.5B.1 — Phê duyệt provider và harness thử nghiệm cô lập

## Checkpoint

HEAD `57f425df374b9fb55d063422e316c765d8c3b191`, parent `3ca2f26fefa2ff500af3376f55f0bc8f9f361e19`, subject `Upstream Capability Audit and Test Preparation`. Git index và working tree sạch lúc bắt đầu. ZIP Task A có SHA-256 `248b486180bf1524ede3d47c2dfa96f01eb98325387a65a2f29f698bdedc5f26`, 215 tệp và 214 mục manifest. Đã đối chiếu CRC, 186 tệp nguồn, các manifest 179 tệp baseline và 176 tệp bảo vệ của Task A, cùng bytes migrations 001–024. Baseline B.1 chạy từ `git archive HEAD` trong snapshot cô lập. Kết quả thực chạy và AC01–AC34 nằm ở mục Task B.1 của báo cáo triển khai. [IMPLEMENTATION](../IMPLEMENTATION.md)

R01–R13, P01–P36, W01–W08, TG01–TG12 và các Final Patches tiếp tục là hợp đồng đầu vào. Q01–Q08 còn theo trạng thái đã duyệt ở Task A. A-F01 về provider-managed state được xử lý trong thiết kế bằng một danh tính test, một Source, một model và selection Restricted. Task C chịu trách nhiệm state ownership và session affinity. A-F02 về thiếu correlation metadata được kiểm trên loopback bằng adapter chỉ dành cho test.

## Ba stage

| Stage | Có trong B.1 | Gate tiếp theo |
| --- | --- | --- |
| A · Local contracts | `test/upstream-harness/local.cjs` gọi `GatewayTransport` qua mock thật trên 127.0.0.1, một model đã map, một synthetic Source và một POST mỗi run. Report chỉ chứa metadata. Bộ Task A/G và commerce chạy riêng qua NestJS, database PostgreSQL tạm và fixture provenance. | Local transport component và regression database-backed có evidence riêng. |
| B · Direct authorized API | `test/upstream-harness/controls.cjs preflight` kiểm shape, quyền, exact base URL/model, scope và ngân sách ngoại tuyến. Kết quả hợp lệ vẫn ghi `externalExecution: DISABLED`. | B.2 cần approval, entrypoint có giới hạn cứng, runtime DNS/IP/TLS, token handling, evidence độc lập và revocation đã duyệt. |
| C · Isolated Gateway | Thiết kế graph riêng với execution authority được đề xuất ở dưới. Cùng preflight nhưng scope/workload riêng. | B.3 chờ B.2 và approval của authority/schema, role, private ingress và egress. |

Harness mới không tải `.env`, không mở database, không nhận endpoint/credential bên ngoài cho mock, không có scheduler và không resume. PostgreSQL trong bộ regression cũ chỉ chạy trên loopback. Ordinary app giữ guard và 503. Synthetic records, authorization cho API thật và commercial inventory giữ ranh giới riêng.

## Tái sử dụng thành phần

| Thành phần | Phân loại | Vai trò và giới hạn |
| --- | --- | --- |
| `GatewayTransport.forward(reference, body, res, signal?)`, `src/gateway/transport.ts` | REUSED_UNCHANGED | Transport thật trong harness, mapping model, POST một lần, sanitize, backpressure và outcome. Authority dùng một reference trong bộ nhớ, không có bền vững hoặc quyền DB. |
| `UpstreamPolicy`, `src/sources/upstream-policy.ts` | REUSED_UNCHANGED | Preflight chỉ gọi constructor và `approve` với exact HTTPS. Mock `request` dùng exact base và pin 127.0.0.1. Policy runtime hiện kiểm DNS/IP, TLS, reject redirect và chỉ giữ content-type. Preflight không phân giải DNS. |
| `ProviderService.credential/request` và `SourceCredentials.encrypt/decrypt` | TEST_ADAPTER_ONLY | Thực hiện bằng component thật, khoá và bearer mock riêng. Wrapper hẹp đếm handoff, không thay transport, retry hay đường giải mã. Handoff là attempted kể cả khi network chưa mang request tới upstream. |
| `authoritativeJson`, `classifySseTerminal`, `UsageObservation`, `SseObserver` | REUSED_UNCHANGED | Gọi gián tiếp qua GatewayTransport. Sink quan sát event latencies và safe ID sau parser, đọc lại JSON frame đã sanitize để lấy metadata. |
| `createFixtureGateway(pool, options)` và `FixtureExecution.admit/forward` | NOT_APPLICABLE (runtime B.2/B.3) | Dùng trong regression synthetic database thật, focused test xác minh claim ngoài loopback bị từ chối. Chỉ SQL fixture, synthetic payment, evidence và 127.0.0.1. B.3 cần boundary authority mới. |
| `SubscriptionMonitoring.record`, `SubscriptionRecovery.runOnce` | REQUIRES_FUTURE_EXTENSION | Giữ hợp đồng outcome/Usage và recovery metadata. Các SQL backing hiện gắn synthetic allocations. B.3 cần test sink/recovery trên schema riêng. |
| `GatewayController.catalog/respond` trong `GatewayModule` | NOT_APPLICABLE | Graph ordinary chỉ maintenance. Không đăng ký harness hay bật route. |
| `createCorrelationCollector` trong `test/upstream-harness/evidence.cjs` | TEST_ADAPTER_ONLY | Interface bám provider profile và tạo alias HMAC. Node diagnostics dùng trong mock riêng, cần điểm ghép transport đã duyệt để dùng ở B.2/B.3. |

## Approval, cấu hình và controls

[Manifest mẫu](../test/fixtures/upstream-harness/approval.example.json) mặc định `NOT_APPROVED`. Version 1 chứa provider/adapter, authorized application API method, reference phê duyệt và authorization, endpoint/protocol/model, route scopes và canonical scope alias, Usage visibility, request/output/duration limits, cost currency/ceiling/control reference, retention, cleanup và hiệu lực UTC. [Run spec mẫu](../test/fixtures/upstream-harness/run.example.json) gắn UUID v4, manifest và operator approval reference, scope, workload, limits, measurement mode, thư mục kết quả cố định và stop conditions.

Preflight dùng `TEST_UPSTREAM_BASE_URL` và `TEST_UPSTREAM_MODEL`. Contract dành riêng `TEST_UPSTREAM_API_KEY` cho B.2 sau phê duyệt. B.1 không đọc key này. [Cấu hình mẫu](../test/fixtures/upstream-harness/config.example.json) chỉ có placeholder. Mất approval, sai thời gian, run vượt hạn approval, scope/endpoint/model mismatch, cost control thiếu, mode measurement mâu thuẫn hoặc limit vượt đều từ chối. Runner không có nhánh gửi thật kể cả khi manifest hợp lệ. Manifest operator là bản ghi quyết định, quyền provider cần đối chiếu bằng chứng chính thức. Credential consumer và quyền gọi adapter không đủ để xác lập application API hoặc commercial authorization.

Giới hạn contract hiện tại tối đa 4 request, 256 output tokens và 30 giây. Run phải ở trong cả giới hạn contract và approval. Mỗi local run thực hiện 1 request, cap mặc định 32 output tokens, deadline 3 giây. Bộ đếm tăng trước provider handoff, monotonic deadline từ lúc bắt đầu dispatch, dừng khi hết thời gian, hết ngân sách, lỗi hoặc delivery mơ hồ. Sau stop, budget không mở lại. Local output bound chỉ kiểm payload. B.2 cần kiểm provider/model thật hỗ trợ output cap và có cơ chế kiểm chi phí độc lập cho cả input, reasoning nếu áp dụng, tools và storage. Estimate local hỗ trợ lập kế hoạch. Nếu chưa chặn được chi phí theo mức duyệt, giữ trạng thái disabled. [Responses API](https://developers.openai.com/api/reference/resources/responses/methods/create)

Endpoint preflight yêu cầu exact approved HTTPS base, không userinfo/query/fragment, cấm localhost và IP riêng theo `UpstreamPolicy`. Chính sách DNS/IP/TLS và redirect vẫn áp dụng tại dispatch trong thiết kế tương lai. Local HTTP chỉ dùng 127.0.0.1 với port do OS cấp, approved address pin và URL do harness tạo. Cài đặt test không cấp quyền database, không dùng account sessions, không nhập runtime config production. Thay credential đã lộ trước khi cấu hình B.2.

## Correlation và báo cáo

Collector chỉ lấy `x-request-id` trong profile được định nghĩa và `id` của Responses envelope đã sanitize. Adapter synthetic dùng sự kiện HTTP client của Node, lọc method/host/port/path của đúng mock, chỉ đọc một trường trong `headersDistinct`, không giữ headers. Hỗ trợ `Headers` trong interface. Loại giá trị trùng header, mảng nhiều phần tử, sai kiểu, ký tự ngoài allowlist, dài hơn 96 ký tự phần sau prefix, hoặc lặp credential đã biết. Với profile OpenAI, tên header có tài liệu, prefix và độ dài là filter bảo thủ của harness. Giá trị ngoài filter giữ NULL. [OpenAI request IDs](https://developers.openai.com/api/reference/overview) · [Node diagnostics](https://nodejs.org/docs/latest-v24.x/api/diagnostics_channel.html)

Alias HMAC-SHA-256 rút còn 32 ký tự hex, domain riêng cho request/response, khóa ngẫu nhiên 32 byte mỗi run. Raw IDs, cookies, auth, body và provider error text không vào report. Khóa mock không lưu. B.2/D cần chốt cách reviewer đối chiếu alias qua provider snapshot được cấp quyền hoặc có evidence join bảo mật trước khi bỏ khóa theo retention. Mock diagnostics chạy trong process test. Đường ghép tương lai cần review riêng và không xuất raw headers cho client. Correlation ID hỗ trợ đối chiếu. Provider export độc lập mới xác nhận Usage tại scope tương ứng.

[Schema báo cáo](../test/fixtures/upstream-harness/report.schema.json) · [Ví dụ tổng hợp](../test/fixtures/upstream-harness/report.example.json)

| Ví dụ | Đã lên kế hoạch | Handoff | Response | Outcome | Usage | Provider evidence |
| --- | --- | ---: | ---: | --- | --- | --- |
| Mock JSON | Có | 1 | 1 | completed | `"0"/"0"/"0"`, valid | NOT_VERIFIED |
| Mock SSE | Có | 1 | 1 | completed | `null/null/null`, missing | NOT_VERIFIED |
| Mock timeout | Có | 1 | 0 | timeout | `null/null/null`, incomplete | NOT_VERIFIED |

Report ghi thời gian UTC, model public/upstream đã định cấu hình, HTTP client/upstream status, first-event/first-text/total latency, outcome, ba count chuỗi thập phân hoặc NULL, correlation alias, Source/scope giả lập và stage. Flags tách planned, dispatch authorized, outcome observed, known Usage và independent evidence verified. Số attempted/observed tách biệt. Synthetic luôn `NOT_VERIFIED`. Report tại thư mục Git-ignored `.test-data/upstream-harness`.

## Kịch bản B.2/B.3 đã chuẩn bị

| Run spec | Request và giới hạn đề xuất để Owner duyệt | Assertions |
| --- | --- | --- |
| direct-json (B.2) | W01, Responses JSON, lời xác nhận ngắn với fictional station, một model được duyệt, 1 POST, tối đa 32 output tokens và 10 giây nếu provider hỗ trợ. | Auth, model, HTTP/JSON schema, terminal, semantic acknowledgement, Usage shape/NULL, correlation tùy hỗ trợ, total latency. |
| direct-sse (B.2) | W02, Responses SSE, fictional route markers, cùng model và giới hạn. | Auth, content-type, first-event và first-text latency, thứ tự delta/EOF, terminal, Usage/correlation. |
| gateway-json (B.3) | Biến thể W01 qua test Gateway, một Restricted test identity/mapping/Source và cùng ngân sách. | Kiểm auth, active test authority, provenance identity, upstream correlation và normalized Usage cùng execution. |
| gateway-sse (B.3) | Biến thể W02 qua test Gateway, cùng Source/model/budget. | Kiểm incremental và terminal, cancellation khi được duyệt, immutable outcome và provider evidence. |

Dùng cùng cấu hình, input và model cho các cặp so sánh. So semantics, trình tự event và schema theo contract. Mỗi execution có correlation khác và token thực đo riêng. Các fixture W03–W08 tiếp tục dùng cho local regression. Không chạy các workload trực tiếp/gateway thật trong B.1. Không tự resend POST sau lỗi, timeout hay mất kết nối.

## Đo Usage độc lập

Trước run, chốt scope alias và quyền đọc export, chuẩn bị input ngoài window, ghi snapshot baseline/scope/reset/window, các hoạt động chung pool và reporting delay. Trong run, ghi attempted count, timestamps, Usage trả về và correlations được phép. Sau run, đọc snapshot sau với cùng filters và đơn vị, ghi rounding/reset/delay và đối chiếu identity hoặc bucket. Chỉ dùng exact counts khi meter xuất đúng đơn vị, không suy ra token từ phần trăm. Key khác nhau vẫn có thể chung quota. Chọn `VERIFIED_BY_PROVIDER_EVIDENCE`, `SUPPORTED_BY_CORRELATED_OBSERVATION`, `INCONCLUSIVE` hoặc `NOT_VERIFIED` theo mức chứng cứ. [Kế hoạch attribution Task A](task-1.5.5-quota-attribution-plan.md)

## B.3 · Authority database-backed đề xuất

- Một database test disposable trên loopback, schema test riêng và một graph chỉ bind loopback/private ingress. Đường thử nghiệm dùng dedicated test credential ngoài secret thật của ordinary app và egress HTTPS allowlist riêng. Không nối production, staging, payment hoặc inventory.
- Đề xuất `test_run_approvals` chứa approval version/ref, canonical scope alias, windows, quota và hạn budget; `test_source_bindings` bind đúng một test principal, encrypted credential revision, approved endpoint model map và evidence reference; `test_executions` có UUID, unique run ordinal, body digest, deadline, immutable Source/revision; `test_execution_outcomes` giữ metadata chuẩn hóa và finalization state, thêm evidence alias nếu ACL/retention cho phép.
- Proposed migration riêng chỉ được thực hiện sau approval. Table owner kiểm scope, unique execution/claim và FK composite cho pin provenance. Admission consume quota dưới row lock, revalidate test identity, windows, source revision, config và deadline. Commit claim một lần trước release envelope, không replay nếu COMMIT không rõ. Stop khi disabled, mất quyền, hết giờ/limit hoặc telemetry có mâu thuẫn.
- Quyền test principal giới hạn EXECUTE đến scoped definer functions. Metadata reader riêng chỉ đọc cột an toàn. Owner chạy migrations offline, không dùng owner hoặc ordinary runtime roles cho HTTP. Theo dõi outcome với `ExecutionMonitoring`, giữ exact decimal-string/NULL và recovery chỉ metadata. Retention TTL và audit/cleanup trước khi purge, không lưu raw prompt/response.
- SQL hiện tại 021–024 ràng buộc paid fulfillment, allocation, evidence `SYNTHETIC_FIXTURE` và loopback. Dùng các bản ghi này để đại diện quyền thật vi phạm provenance và làm lẫn commerce. B.3 cần authority riêng được review để tái sử dụng transport thật. Ở B.1 không sửa migration, triển khai authority mới hoặc cấp thêm grants.

Task B.2 còn cần provider/adapter/version, approval evidence, endpoint/model/scope, tối đa request/input/output/time/cost, provider evidence availability, data lifecycle và dừng/cleanup. Task B.3 còn cần review data model, role/grants, ingress/egress và correlation integration. Task C chọn Agent và state ownership. Task D kiểm attribution, Task E tổng hợp. [Runbook Windows](task-1.5.5b1-windows-runbook.md)
