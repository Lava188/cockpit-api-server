# Task 1.5.5B.4 — Local Real Adapter Integration

## Checkpoint và quyết định

Git baseline `58bcf28b9c618aaabafd213631e7a3f4039b43d8`, parent `23cc79539998fb48733a9458cf1e212c68c32af3`, subject `Source Health & Operations`; working tree sạch khi bắt đầu. 223 tracked files, migrations 001–024. ZIP Windows không có trên Ubuntu và không phải gate của task này.

**IMPLEMENTED FOR REVIEW · NEW AUTHORIZATION CONTRACT · ADAPTER INFERENCE NOT_EXECUTED.** Contract mới cần independent review và phê duyệt từng run. Chỉ các kiểm thử mock/disposable PostgreSQL được phép trong đợt triển khai này. [Runbook Ubuntu](task-1.5.5b4-ubuntu-runbook.md)

Giữ riêng ba loại: `MOCK` hư cấu; `LOCAL_REAL` inference Ollama tại máy; remote official OpenAI qua contract B.2 đã có. Chữ ký, environment flag và purpose của loại này không cấp quyền cho loại khác. Ordinary Gateway vẫn maintenance 503 sau authentication; không đổi commerce, Source Health, migrations hoặc grants production.

## Bằng chứng standalone trước triển khai

Ubuntu 24.04.1 x86_64, i5-10400, RAM 15 GiB, Node 24.22.0/npm 11.19.1, Ollama 0.24.0; model `qwen3:1.7b-q4_K_M`, digest `8f68893c685c3ddff2aa3fffce2aa60a30bb2da65ca488b61fff134a4d1730e7`, Q4_K_M, Apache-2.0. CPU inference, VRAM 0; context 2048, loopback, cloud disabled, một model và một request concurrent.

| Lượt độc lập trước task | Kết quả | Usage input/output/total | Latency |
| --- | --- | --- | --- |
| JSON với `think:false` | FAIL workload: reasoning dùng hết budget, answer rỗng dù status completed | 19/32/51 | ~2392 ms |
| JSON với `reasoning.effort:none` | PASS, `SHOP_TNS_TEST_OK`, không reasoning output | 25/6/31 | 460.03 ms |
| SSE đã sửa | PASS, năm delta ở các HTTP chunks riêng trước terminal, clean EOF | 25/6/31 | first event 151.01 ms, first text 151.40 ms, total 366.36 ms |

Đó là real local inference standalone đã được Owner cung cấp/chấp nhận. Không chạy lại, không gọi nó là bằng chứng qua Gateway. Số token và latency của adapter run tương lai phải lấy từ run đó, không gán các giá trị này cho mock hoặc Gateway.

## Bộ thay đổi tối thiểu và đường đi

- `src/gateway/local-real.ts`: adapter nội bộ, không Nest provider của ordinary app. Ghim endpoint `http://127.0.0.1:11434/v1`, runtime/model/digest, CPU/context, payload và hai handoff tối đa. Reuse ProviderService, SourceCredentials, UpstreamPolicy và parser. GET-only probes được chạy lại ngay trước handoff. Không exception HTTP/SSRF toàn cục.
- `smoke-execution.ts`: chọn profile LOCAL_REAL chỉ qua binding do launcher tạo; mặc định tiếp tục MOCK. Kiểm payload bao gồm nested reasoning, source/revision, public/upstream alias và adapter. Commit admit → commit claim → một dispatch → record idempotent như B.3. Lost COMMIT ACK không được retry dispatch.
- `test/upstream-direct/local-real.cjs`: contract dùng chung cho entrypoints của hai runner hiện hữu; Linux private storage, signatures, ledger hiện có, resource guards, direct B.2 dùng lại `attemptDirect`. Không thêm executable harness độc lập.
- `test/upstream-gateway/runner.cjs`: seed identity riêng, Source/revision authority riêng, local profile, JSON rồi SSE chỉ khi answer và durable Usage đều đạt; revoke, restart Gateway/PostgreSQL, đọc Usage bằng TNS key. `authority-local-real-v1.sql` là overlay chỉ cho disposable database, không sửa `authority-v1.sql` đã pin hash.
- Test mới được đăng ký trong full và integration. Remote verifier/private store Windows, synthetic commerce fixtures, GatewayTransport, provider policy và normal Usage module giữ nguyên.

Public alias `shop-tns-local-qwen3` map sang model thật. Payload cố định input hư cấu, `store:false`, output cap 32, `reasoning:{effort:'none'}`; client không chọn URL, credential, tools, state, source hoặc upstream model. Reasoning không bị tắt toàn cục cho customer requests.

Adapter kiểm identity và answer terminal trước khi chấp nhận JSON. SSE kiểm delta/terminal và EOF trong stream, không buffer toàn response. Sai semantic/identity gây failure và không mở slot 2; Usage missing/invalid vẫn được normalization ghi NULL, không suy đoán token. SQL slot 2 cần slot 1 completed + valid Usage. Giới hạn output được pin và kiểm khi response có counter integer; bài test không chứng minh mọi hành vi của runtime dưới mọi workload.

## Contract mới, fail closed

Mỗi stage B2/B3 có bundle riêng: `plan`, `review`, `ownerSignature`, `reviewerSignature`. Plan exact fields ràng buộc mode/purpose/stage, run/operator ref, endpoint/runtime/model/digest, adapter/version, public alias, Source/revision UUID, identity seed policy, expiry, resource limits, hai workload và canonical payload hashes, SHA-256 implementation. Fingerprint implementation dùng danh sách path tương đối POSIX đã sort và SHA-256 từng file rồi canonical hash. Nó bao phủ `src`, compiled JS trong `dist`, toàn bộ migrations 001–024, `deploy` (gồm least-privilege SQL), hai thư mục runner, `test/upstream-harness` (controls/budget và evidence), fixtures JSON được require khi nạp runner/report, helpers/historical-source-fixture và package/lock/tsconfig. Debug `.map` không thực thi nên được loại. Required anchors/migrations và compiled JS tương ứng mỗi TS phải tồn tại; file thường có một link, directory/ancestor trong checkout không được là symlink. File/link bất thường làm plan preparation thất bại. Thêm/xóa/đổi dependency làm plan đã chuẩn bị hoặc đã ký bị từ chối. Lockfile ràng buộc dependency contract; installed node_modules, Node/OS và service vẫn thuộc local trust boundary, không được attestation bằng fingerprint này. ZIP giữ checksum compiled JavaScript để tái dựng/đối chiếu build, không chứa build output.

Hai Ed25519 signatures ký canonical `{purpose,plan,review}`; hai public keys phải khác nhau và được enroll qua kênh độc lập. `review.status=APPROVED`, ref và digest phải khớp. File mẫu chỉ PENDING với signatures NULL. Không có enrollment hoặc chữ ký real nào được tạo trong task. Hai keys tự tạo không tự chứng minh reviewer độc lập; quy trình enrollment/review vẫn là gate con người.

`SHOP_TNS_LOCAL_REAL=OPERATOR_APPROVED` chỉ bật lệnh execute sau mọi signature/binding checks. Không dùng flag remote. Cửa sổ plan tối đa 15 phút (mẫu 10 phút); mỗi request tối đa 30s và tổng run inference 30s, bao gồm JSON/SSE và thời gian chờ durable Usage giữa chúng. Cold-start có thể làm hết budget: dừng, không tăng limit, retry hoặc fallback. Deadline DB là min của key/run/attempt/30s kể từ admission đầu. B.2 dùng AbortSignal cho deadline sớm nhất của expiry và budget, bao phủ cả probes, dispatch và đọc response; expiry không chỉ được kiểm trước POST.

Linux root cố định theo home của OS user: `~/.shop-tns-b4`, dirs 0700, files 0600, kiểm owner, hardlinks/symlinks và ancestor permissions. Cho phép ancestor sticky do root sở hữu như `/tmp` để kiểm thử snapshot; bản thân private root luôn 0700. Không nhận root override từ CLI/env. `consumeAuthorization` giữ marker exclusive cho cả approval và UUID; fsync marker và ledger directory trước mọi setup/POST, kể cả failure/uncertainty. Không xóa ledger hoặc đổi root để tái dùng authorization.

B.3 seed một Customer/key mới sau authorization, bind IDs thực vào internal plan digest và immutable DB run. Source/revision là UUID trong authority local, không tạo public Source, payment, entitlement hoặc synthetic commerce provenance. Overlay chỉ mở LOCAL_REAL với tuple profile chính xác; roles không được đọc ciphertext trực tiếp hoặc sửa outcome. `gateway_runtime` không có schema authority. Usage nằm trong `gateway_smoke.executions`, projection `/api/usage` của graph cô lập; không phải Usage thương mại của ordinary app.

GET probes kiểm version, model digest/quantization và loaded model CPU/context; launcher kiểm năm environment settings của systemd. Headroom ít nhất 2 GiB và PSI full avg10 <=1; monitor 250ms hủy khi vượt ngưỡng. Đây là checks tại từng thời điểm, không phải OS egress sandbox hoặc khóa độc quyền chống operator thay service giữa run. Không dùng để cấp production execution authority.

## Evidence, failure và giới hạn

B.2 report luôn `mode:LOCAL_REAL`, `synthetic:false`, `providerUsage:NOT_VERIFIED`; response Usage không phải independent account evidence. B.3 report thêm normalized durable Usage và readback restart; missing persistence hoặc semantic failure khiến verdict FAIL. Nếu Gateway run thất bại, revoke và chụp metadata finalized/pending intent qua operator projection trước cleanup; không suy đoán Usage cho outcome unknown. SQL record có thể retry metadata đúng một lần; tuyệt đối không retry inference POST.

Resource monitor/cancellation/deadline có thể cắt stream. Ledger vẫn consumed, DB slot/intent không được replay. Crash toàn launcher có thể ngăn ghi report/cleanup và để lại disposable cluster; operator không chạy lại inference. Cluster không được dùng như production store; recovery là xử lý metadata bằng quy trình được review riêng. Lượt thành công kiểm durable readback sau restart trong cùng launcher trước khi xóa cluster; không hứa phục hồi credentials sau crash.

B.2/B.3 LOCAL_REAL SSE report thêm `delivery`: `firstTextMs`, `terminalMs` là monotonic timestamps tương đối từ đầu request; `firstTextChunk`, `terminalChunk` là ordinal 1-based của HTTP body read completion, `receiveChunks` là tổng số lần đọc có data, `textInEarlierReceive` kiểm ordinal text nhỏ hơn terminal. Thời điểm được lấy một lần khi nhận chunk, trước parse event; hai event trong cùng chunk có cùng timestamp/ordinal. `classification` có ba giá trị:

- `INCREMENTAL_DELIVERY_OBSERVED`: stream hợp lệ, semantic/terminal/Usage/clean EOF đạt và text nhận ở lần đọc sớm hơn terminal.
- `ORDERED_SSE_INCREMENTAL_NOT_ESTABLISHED`: stream vẫn hợp lệ nhưng chưa có bằng chứng hai lần nhận riêng. Workload/protocol có thể PASS; không được gọi là network incremental đã quan sát.
- `INVALID_OR_INCOMPLETE`: bất kỳ kiểm tra stream/workload/Usage/EOF thất bại. B.3 lưu `failedStreamDelivery` metadata nếu stream đang quan sát thất bại; không lưu raw content.

Đây là quan sát tại HTTP body reader của B.2 sau adapter, hoặc client Gateway ở B.3; không phải packet capture, không khẳng định TCP packet/syscall boundaries hoặc thời điểm runtime sinh token. ReadableStream/proxy có thể buffer/coalesce; event order tự nó không chứng minh network delivery. Không ép stream buffer hợp lệ thành FAIL chỉ vì thiếu incremental evidence. Gated-terminal regression vẫn kiểm text đến trước khi upstream được phép gửi terminal; deterministic cases kiểm riêng receive chunks và buffered text+terminal cho cả hai parser. Bằng chứng standalone trước task có đo chunk riêng, không được gán sang adapter run. Tools, JSON schema, stateful context, native Agent, independent provider accounting và commercial acceptance vẫn chưa được xác minh qua adapter.

## Validation

Kết quả thực chạy, counts và giới hạn được append ở Task B.4 trong `IMPLEMENTATION.md`. Review ZIP chứa baseline/final manifests, logs không có env, migration hashes và diff reconstruction. Các test LOCAL_REAL dùng mock thay transport/probes; không gửi POST vào Ollama thật. Baseline/current regression kiểm guard và ordinary authenticated maintenance, fixture restrictions, business contracts và remote approvals.

## Final Patch — reviewer signing operational blocker

Workflow tối thiểu đề xuất là **một reviewer thật độc lập, enroll một lần, ký offline mỗi plan B2/B3**, dùng contract và ví dụ Node hiện có; chưa cần PKI, account service hay harness mới. [Runbook](task-1.5.5b4-ubuntu-runbook.md#workflow-ký-tối-thiểu-đề-xuất-chưa-enroll) mô tả handoff và trust boundary. Nếu chưa có người độc lập, LOCAL_REAL execute vẫn BLOCKED. Review archive hoặc Owner đồng ý task patch không thay cho chữ ký run. Không triển khai Owner-only mode hoặc dùng hai identity cùng một người; mọi đề xuất giảm authorization cần approval riêng. Remote provider execution/approval không đổi.
