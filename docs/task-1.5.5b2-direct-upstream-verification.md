# Task 1.5.5B.2 — Chuẩn bị xác minh trực tiếp upstream

> Các mục Preparation ghi lại checkpoint đã duyệt. Các lệnh hiện hành nằm ở phần Execution Readiness cuối tài liệu.

## Phạm vi và checkpoint

HEAD `6a7d2daa8a2cf5e6867fb10bfb501ccf7e729192`, parent `57f425df374b9fb55d063422e316c765d8c3b191`, subject `Isolated Upstream Test Harness`. ZIP B.1 SHA-256 `a1e0bea74bd9a058aaf531d156b4f0e7eab0fb4ff4739ec626498d1576fffeea` có 229 tệp và 228 mục manifest. Đã đối chiếu CRC, 197 tệp nguồn đã commit, 186 tệp baseline, 184 tệp bảo vệ và 24 migration. Git index và working tree ban đầu sạch. Snapshot baseline từ `git archive HEAD`, dependencies dùng junction, không sao chép `.env`.

| Phần việc | Trạng thái |
| --- | --- |
| Chuẩn bị B.2 | PREPARATION COMPLETE |
| Kiểm chứng mock | LOCAL VERIFICATION COMPLETE |
| Chạy upstream thật | EXTERNAL EXECUTION NOT STARTED |
| Usage và attribution thực | REAL PROVIDER USAGE NOT VERIFIED |

R01–R13, P01–P36, TG01–TG12, W01–W08, Final Patches và Q01–Q08 giữ theo các checkpoint. Ordinary Gateway trả 503 sau xác thực. B.2 chỉ chạy direct transport tới mock. B.3 còn cần database-backed authority và review riêng. [B.1](task-1.5.5b1-isolated-upstream-test-harness.md) · [Hợp đồng Gateway](task-1.5.5-transparent-gateway-contract.md)

## B1-F01 đến B1-F04

| Finding | Thay đổi và bằng chứng cục bộ | Giới hạn |
| --- | --- | --- |
| B1-F01 · Join | Mỗi run có khóa HMAC 32 byte và hạn lưu trong một file riêng dưới `private`. Báo cáo chỉ giữ alias theo từng attempt. Comparator offline tính alias từ synthetic provider records, kiểm provider/scope/model/time và so ba bộ đếm đã normalize. Test kiểm khác scope, trùng record, hai attempt có cùng ID, thiếu ID, hết hạn, cleanup và window fallback. | Khóa private đủ để tính lại alias từ provider IDs đã được phép đọc. Không lưu raw IDs, credentials hay raw provider export cùng khóa. Chỉ report và kết quả so sánh đã sanitize vào ZIP. Sau cleanup không thể join request lần nữa bằng báo cáo đơn lẻ. |
| B1-F02 · Authorization và ngân sách | Preflight dùng kiểm tra B.1 rồi ràng buộc approval/run spec và payload thực B203/B204 bằng SHA-256 canonical. Review riêng có operator/reviewer/provider evidence và tham chiếu cost hard bound, kịch bản worst case và độ trễ. Ledger file exclusive và flush trước dispatch, khóa cả approval reference lẫn run UUID. Test hai lượt chạy đồng thời tranh quyền, timeout, chạy lại sau timeout và thay một trong hai IDs. | Ledger dùng chung một thư mục local, không phải authority phân tán. Sau lỗi ghi hoặc mất kết quả, marker đã tạo vẫn được giữ. Xóa hoặc đổi thư mục ledger trong hiệu lực sẽ phá bảo đảm. Chưa có cost evidence thực của provider. |
| B1-F03 · Ownership | `UpstreamPolicy.request` có optional observer chỉ nhận status và một `x-request-id` đúng shape từ chính response callback của POST. Test giữ request A, hoàn tất B ở cùng host/path trước rồi nhả A. Kiểm thêm header trùng, dài, thiếu, lặp credential và header chưa duyệt. | Consumer production hiện không dùng observer. Response công khai vẫn chỉ expose content-type từ upstream. Giữ HTTPS, DNS/IP, reject redirect, bearer theo approved endpoint. Profile ID chỉ hỗ trợ dạng đã giới hạn và chưa được kiểm trên provider thật. |
| B1-F04 · Mã hóa | Sửa đúng hai đoạn dưới bảng “Kiểm thử thực chạy” của Task B.1 trong `IMPLEMENTATION.md`, bắt đầu bằng “Build, secret scan” và lệnh `node test/upstream-harness/local.cjs`. Bảng số liệu, exit code và các phần lịch sử khác giữ nguyên. | Diff archive đối chiếu hai phép thay thế và phần append B.2 riêng. |

## Runner, phê duyệt và giới hạn

`test/upstream-direct/runner.cjs` tách khỏi app, có preflight ngoại tuyến và driver loopback tự tạo endpoint. Cặp preflight hợp lệ vẫn trả external `DISABLED`. CLI hiện không có lệnh external, không tải `.env` và không đọc secret. Manifest mẫu giữ `NOT_APPROVED`. Thay status trong ví dụ không tạo quyền hoặc sender.

Hợp đồng chỉ chuẩn bị API ứng dụng được provider công bố, không dùng credential xuất từ consumer session. Chọn một provider/model/scope. Tài liệu hoặc văn bản ủy quyền phải nêu integration method được phép. Owner phải chốt HTTPS endpoint, model snapshot, scope, Usage availability, retention, cleanup và hiệu lực. Hồ sơ reviewer phải binding đúng digest payload và chứng minh cost control áp dụng đúng scope. Quyền thương mại là quyết định riêng.

| Workload | Contract | Phạm vi xác nhận |
| --- | --- | --- |
| B203 | Responses JSON. Input fixture “Reply with exactly: SHOP_TNS_TEST_OK”. `store:false`, một POST, model đã duyệt, output cap theo review. | Mẫu local kiểm HTTP status, model trong response, terminal, acknowledgement, normalized Usage, correlation và tổng latency. |
| B204 | Cùng input, model và bounds, `stream:true`. | Mẫu local kiểm SSE MIME, frame/event, thứ tự sequence nếu có, first-event, first-text, terminal, EOF và Usage. Mock giữ terminal đến khi client nhận delta đầu. |

Cả run có hai attempt, tối đa một B203 rồi một B204, thí dụ 32 output tokens, 4 giây mỗi request, 10 giây toàn run và tối đa 64 byte input. Input cố định và schema không có tools/files/images/continuation. Giữ trong giới hạn B.1. Nếu contract model yêu cầu giới hạn khác, cần Owner duyệt trước. Chặn lượt sau khi lỗi, timeout, cancel, model/semantics không khớp hoặc Usage không đáng tin do invalid/conflict/incomplete. Missing Usage giữ NULL. Không dùng lỗi HTTP để suy ra zero. Supported model thực có thể trả output/token khác ở hai lượt. Mục tiêu là so nghĩa, schema và lifecycle.

Runner dùng `UpstreamPolicy.request`, `readJson`, `authoritativeJson`, `SseObserver` strict và `UsageObservation`. Giữ chính sách TLS/DNS/IP pinning, redirect và cancellation. Phần riêng B.2 đo direct HTTP status, model chưa đổi, latency và so acknowledgement. Không qua GatewayTransport hoặc DB trong direct run.

## Cổng chi phí thực

Approval cost phải có đơn vị tiền, trần được duyệt, control ref, bằng chứng cơ chế provider cưỡng chế, giới hạn phát sinh do độ trễ hoặc đồng thời và phép tính worst case từ fixed payload, model/pricing và max tokens. Review xác minh quyền cấu hình, setting có hiệu lực, quota/spend scope, reset, tier, output bao gồm reasoning nếu model tính như vậy, có hay không phụ phí và những tác vụ khác cùng scope.

Một spending alert chỉ báo ngưỡng. Kể cả cơ chế provider công bố hard limit theo tracked spend, phải kiểm độ trễ và khoản vượt trần có thể xảy ra. Cần một upper bound độc lập phù hợp ngân sách Owner, với giới hạn provider và phần phát sinh đã xác minh. Local counters và estimate không bảo đảm số tiền tuyệt đối. Hiện chưa chọn provider hay có tài liệu kiểm chứng setting của scope thực. [OpenAI spend limits](https://developers.openai.com/api/docs/guides/spend-limits) · [OpenAI project spend](https://help.openai.com/en/articles/9186755-managing-your-work-in-platform-with-projects) · [Responses contract](https://developers.openai.com/api/reference/resources/responses/methods/create)

## Báo cáo và quy thuộc

`report.schema.json` và validator local dùng exact fields cho run, approval, provider/model/scope, timestamps, authorized/attempted count, attempts, HTTP/outcome, latencies, decimal Usage, correlation aliases và confidence. Schema B.2 hiện chỉ cho `synthetic:true`, `direct-loopback` và `NOT_VERIFIED`. Report không giữ prompt, raw response, headers hoặc credentials. Caller observer chỉ nhận danh mục hẹp. Provider account report phải đi qua bước review schema/evidence sau này.

Trước test thật, chốt quyền đọc Usage độc lập với key inference, scope và baseline/window/reset/precision. Trong test, ghi số request đã cấp và thử, từng outcome và alias. Sau test, lấy independent record qua kênh provider cho phép. Request join cần đúng scope/model/time và ID đã capture; ambiguous records hoặc thiếu ID giữ riêng. Nếu chỉ có bucket, ghi delta token trong window kiểm soát cùng unit và filters. Reporting chưa ổn định, reset, rounding, phần trăm hoặc hoạt động khác làm phép đo inconclusive. Hai credential khác nhau chưa chứng minh allowance độc lập. [Phương pháp Task A](task-1.5.5-quota-attribution-plan.md) · [Tài liệu request ID](https://developers.openai.com/api/reference/overview)

Dùng `VERIFIED_BY_PROVIDER_EVIDENCE` khi có bằng chứng độc lập nối đúng request/meter/scope, `SUPPORTED_BY_CORRELATED_OBSERVATION` cho quan sát bucket kiểm soát được, `INCONCLUSIVE` khi dữ liệu không đủ, và `NOT_VERIFIED` khi chưa chạy thật. Join synthetic chỉ chứng minh kỹ thuật so sánh, không nâng confidence. Mở B.3 chỉ sau direct verification thực được duyệt và review design authority ở B.1. [Runbook PowerShell](task-1.5.5b2-windows-runbook.md)

## Execution Readiness

Runner `execute` chỉ hỗ trợ OpenAI application API tại `https://api.openai.com/v1`, với project và organization đã ký chạy kèm trong header. API key phải là key ứng dụng trong project đã được review. Các lệnh đang dùng ở bình thường, bao gồm Gateway maintenance và mock, không tự mở đường gửi. Cổng thực thi kiểm biến bật theo từng phiên, manifest, run plan, digest cố định, review cost scope và hai chữ ký Ed25519 từ hai public key đã được xác minh ngoài băng. Bộ mã chỉ xác minh chữ ký và giới hạn số. Người ký phải xác minh quyền sử dụng API, model, nguồn độc lập và bằng chứng trần chi phí thực. [OpenAI API overview](https://developers.openai.com/api/reference/overview)

| Finding | Kết quả |
| --- | --- |
| B2-F01 | Lệnh `execute` dùng chung pipeline direct JSON/SSE với mock và chỉ gửi B203 rồi B204. HTTPS allowlist cố định, kiểm DNS/IP, TLS, redirect và thời gian từ policy đã duyệt. |
| B2-F02 | Report thực ghi `dispatchedAt` và `completedAt` theo từng attempt. Provider record tách `executedAt`, `accountedAt`, `reportedAt` và `collectedAt`. Match dựa trên hash ID, model, scope và thời điểm thực thi. Các mốc đối soát đến muộn hợp lệ đến khi hết TTL. Record từ lượt khác, sai thứ tự hoặc từ tương lai bị loại. Nếu timestamp chỉ ở mức bucket, dùng window evidence. |
| B2-F03 | Hai chữ ký bao phủ phê duyệt, scope, review và trần chi phí tối đa gồm overrun. Trần được ký phải dương và không vượt giới hạn Owner. Ledger ghi trước POST và giữ claim khi lỗi hoặc timeout. Ledger ở một thư mục Windows cố định với ACL được kiểm. Cần lưu ledger qua restart và giữ đến hết hiệu lực approval. |
| B2-F04 | DACL thư mục private chỉ cho Windows user hiện tại và SYSTEM, chặn inheritance ở root và kiểm cây dữ liệu. Private join key có TTL. Cleanup xóa key và evidence import của run, giữ report/ledger. PowerShell helper từ chối reparse point và ACL mở ngoài danh sách. |

Schema report v3 cho execution đã chuẩn bị, luôn bắt đầu ở `NOT_VERIFIED`. Chỉ lệnh so sánh offline đọc bản ghi đã được reviewer ký và ràng buộc vào đúng hash báo cáo. Request-level usage match đủ điều kiện có thể được phân loại `VERIFIED_BY_PROVIDER_EVIDENCE`. Bucket kiểm soát được chỉ có thể đạt `SUPPORTED_BY_CORRELATED_OBSERVATION`. Scope hoặc timestamp không đủ bằng chứng dẫn đến `INCONCLUSIVE`. Dữ liệu mock luôn giữ `NOT_VERIFIED`. Kết quả chỉ áp dụng cho Usage đã đối chiếu, không suy ra độc lập của allowance.

Chưa có manifest được duyệt, nguồn bằng chứng provider được xác minh hoặc trần chi phí thật trong phiên này. **EXTERNAL EXECUTION BLOCKED · ACTUAL PROVIDER INFERENCE NOT_STARTED · ACTUAL PROVIDER USAGE NOT_VERIFIED.** Không có thay đổi routing, dữ liệu bán hàng, grants hoặc migration. [Runbook Windows](task-1.5.5b2-windows-runbook.md)

## Final Patch — Quy tắc F02 cho Usage theo cửa sổ

Cửa sổ phải qua các kiểm tra provider, scope, model, thời gian, reset, rounding, báo cáo hoàn tất và hoạt động ngoài run hiện có. Khi các kiểm tra đạt, giữ `delta = final - initial` dưới dạng chuỗi thập phân, kể cả khi không đủ bằng chứng để quy thuộc. Khi cửa sổ không đạt, trả `delta: null`.

- Chỉ trả `SUPPORTED_BY_CORRELATED_OBSERVATION` cho báo cáo thật khi có ít nhất một attempt, **mọi** attempt có Usage `valid` và tổng `totalTokens` bằng đúng delta dương. So sánh và cộng bằng `BigInt`.
- Usage `missing`, `invalid`, `conflicting` hoặc `incomplete`, danh sách attempt rỗng, hoặc tổng lệch đồng hồ provider đều trả `INCONCLUSIVE`. B.2 hiện chưa có hợp đồng đã duyệt để áp dụng ngoại lệ cho số liệu lệch.
- Nếu cả tổng và delta đều bằng 0, trả `WINDOW_OBSERVED` để ghi nhận hai quan sát khớp, với confidence `INCONCLUSIVE` vì chưa có bằng chứng tiêu thụ dương. Usage tổng hợp giữ `NOT_VERIFIED` cho mọi kết quả. Đối chiếu từng request giữ quy tắc hiện có.

External runner chỉ hỗ trợ OpenAI application API chính thức. Cockpit Tools và adapter khác chưa được xác minh và nằm ngoài contract runner. Hai khóa ký cục bộ kiểm chữ ký và tách hai khóa, còn xác minh danh tính, đăng ký khóa tin cậy và phê duyệt reviewer là điều kiện vận hành. Giới hạn chi phí do provider cưỡng chế trên scope thật vẫn chưa được xác minh. External execution tiếp tục BLOCKED.
