# Task 1.5.5B.4 — Ubuntu runbook

LOCAL_REAL là luồng Ollama tùy chọn. Với supplier Base URL và API key trên Windows, dùng [runbook supplier hiện hành](task-1.5.8-cockpit-windows-runbook.md).

## Chính sách LOCAL_REAL hiện hành

Owner đã duyệt thay hai chữ ký bằng xác nhận trực tiếp trong terminal cho isolated LOCAL_REAL Ollama. Không cần Owner/Reviewer signing keys, enrollment hoặc `trust.json` cho mode này. Chính sách này thay workflow ký LOCAL_REAL trước đây; remote-provider dual-signature và authorization giữ nguyên. Ordinary commercial Gateway vẫn authenticated maintenance 503, không yêu cầu xác nhận từng customer request và không được kích hoạt ở task này.

Implementation/validation chỉ dùng mocks, **không chạy inference thật**. Những lệnh execute bên dưới dành cho Owner thực hiện sau review. [Thiết kế B.4 ban đầu và giới hạn adapter](task-1.5.5b4-local-real-adapter.md); phần dual-signature LOCAL_REAL trong tài liệu cũ được thay bởi runbook này và bản ghi mới cuối IMPLEMENTATION.md.

## Kiểm offline và mock

Tại source đã review, Node 24, dependencies hiện hữu:

```bash
npm run build
node --test --test-concurrency=1 test/upstream-local-real.test.cjs
npm test
npm run test:integration
npm run check:secrets
git diff --check
```

Suite thay Ollama probes/transport bằng disposable HTTP mock; PostgreSQL/Gateway chỉ loopback. Không gọi real inference. Không cần Windows review ZIP. Các tests fingerprint có sửa rồi khôi phục fixture; nên kiểm thử trong source snapshot không chứa `.env` và dùng dependencies hiện hữu như hồ sơ validation.

## Chuẩn bị trước run thật

Kiểm source đúng bytes đã review, build trước khi tạo plan. Service phải bind loopback, cloud disabled, context 2048, một loaded model và một concurrent request. Cần MemAvailable >=2 GiB, PSI memory full avg10 <=1. Không cài runtime, tải model, đổi service hoặc tắt swap/kill tiến trình khác trong task triển khai này.

Các lệnh GET kiểm metadata, không phải inference:

```bash
systemctl show ollama --property=Environment
ss -ltn '( sport = :11434 )'
free -h
cat /proc/pressure/memory
curl --noproxy '*' --fail --max-time 5 http://127.0.0.1:11434/api/version
curl --noproxy '*' --fail --max-time 5 http://127.0.0.1:11434/api/tags
curl --noproxy '*' --fail --max-time 5 http://127.0.0.1:11434/api/ps
```

Launcher pin Ollama **0.24.0**, endpoint chính xác `http://127.0.0.1:11434/v1`, model `qwen3:1.7b-q4_K_M`, digest `8f68893c685c3ddff2aa3fffce2aa60a30bb2da65ca488b61fff134a4d1730e7`. Không localhost alias, remote endpoint, model khác hoặc paid credential.

Private root cố định theo home của OS user: `~/.shop-tns-b4`, directory 0700/file 0600. Không override HOME để dời ledger. Plan được tạo exclusive dưới `execution-B2.json` hoặc `execution-B3.json`, gồm duy nhất field `plan`. File dual-signature cũ không được chấp nhận; giữ/đổi tên file cũ ngoài đường dẫn execution trước khi tạo plan mới. Không xóa ledger. Không sửa plan để kéo dài thời gian hoặc tăng giới hạn.

## A. B.2 LOCAL_REAL

Chạy các lệnh từ repo đã review, trong terminal tương tác trực tiếp:

```bash
umask 077
npm run build
node test/upstream-direct/runner.cjs local-real-plan
node test/upstream-direct/runner.cjs local-real-preflight
node test/upstream-direct/runner.cjs local-real-execute
```

Plan có cửa sổ mặc định 10 phút. Plan không gửi mạng. Preflight chỉ GET, kiểm implementation/contract, service/runtime/resources; không consume ledger hoặc POST inference. Execute yêu cầu cả stdin/stdout là TTY trước khi đọc authority. Sau preflight, nó hiển thị **toàn bộ canonical plan**: stage/run/source/revision, endpoint, runtime, model/digest/alias, fixed JSON/SSE workload và payload hashes, complete implementation SHA-256, tối đa hai POST, cap 32, per-request/run inference deadline 30s, expiry, context/concurrency/memory/pressure/cloud/cost limits.

Đọc plan rồi nhập chính xác dòng launcher yêu cầu:

```text
APPROVE <64 ký tự plan SHA-256 đang hiển thị>
```

Mặc định deny. Empty/invalid input, Ctrl-C, EOF, SIGINT/SIGTERM hoặc không có terminal đều không cấp quyền. Không có `--yes`, CI flag hay environment approval bypass; không cần `SHOP_TNS_LOCAL_REAL`. Xác nhận có hiệu lực tối đa **60 giây từ lúc hiển thị**, luôn chừa đủ 30s trong plan validity. Thời gian chờ nhập cũng tính vào 60s. Receipt chỉ tồn tại trong process và dùng một lần.

Sau xác nhận, launcher đọc lại private document, kiểm digest không đổi, kiểm lại service/runtime/resources và implementation/plan trước khi fsync durable single-use ledger. Đổi plan/code hoặc hết hạn đều từ chối; receipt không tái sử dụng được. Bất kỳ lỗi sau consume vẫn giữ tombstones. Adapter tiếp tục GET runtime/model/resource probes trước từng POST; không retry/fallback. JSON phải đúng answer/model/status và valid Usage mới tiếp tục SSE. Inference tối đa một JSON POST và một SSE POST mỗi run; cap 32, reasoning none, context 2048, deadline 30s. Resource monitor hủy khi áp lực bộ nhớ vượt ngưỡng.

## B. B.3 LOCAL_REAL — sau B.2 PASS và review evidence

Tạo plan B3 riêng, xác nhận digest B3 riêng. Không dùng lại receipt/plan B2:

```bash
umask 077
node test/upstream-gateway/runner.cjs local-real-plan
node test/upstream-gateway/runner.cjs local-real-preflight
node test/upstream-gateway/runner.cjs local-real-execute
```

Launcher tạo embedded disposable PostgreSQL `gateway_smoke_local` trên loopback, áp 001–024 và SQL authority riêng, seed fresh Customer/key + encrypted transport sentinel và Source/revision local. Không đọc env DB/remote credentials. Client gọi actual NestJS Gateway trên loopback port tự cấp bằng guard hiện hành. JSON public alias map sang model thật; SSE chỉ mở sau JSON pass và Usage commit. Sau đó revoke, đóng Gateway, restart **disposable instance** rồi khởi Gateway evidence-only và đọc `/api/usage` bằng đúng TNS key. Readback phải khớp hai row; POST evidence-only trả 503. Không có synthetic commerce/payment provenance; ordinary app không thấy model/Usage này.

## Stop, evidence và trust boundary

Lỗi, thiếu Usage, lost ACK, resource pressure, timeout hoặc mismatch: dừng, không tự execute lại, không tăng cap/đổi model. Ctrl-C/SIGTERM hủy và ngăn dispatch tiếp. Run đã consume không được replay; tạo plan mới cần review và xác nhận terminal mới. Không tự xóa ledger, giữ tombstones qua restart để audit.

Report `report-<run UUID>.json` dưới private root chứa metadata, normalized Usage và verdict, không chứa TNS key/cipher keys/bearer. B.3 failure report giữ pending/finalized metadata khi có thể đọc; pending không được coi là provider success. Hard crash có thể không tạo report và để cluster tạm; không replay authority. Cleanup cluster/credentials thuộc launcher; không đưa bundles, ledger, weights hoặc dumps vào ZIP. Đọc `delivery.classification`: workload PASS không tự chứng minh incremental delivery. Provider accounting vẫn `NOT_VERIFIED`; remote cost bằng 0, local CPU/RAM/điện vẫn tiêu thụ.

Terminal confirmation xác lập **ý định của local operator**, không chứng thực cryptographic Owner identity và không chứng minh một người thay vì local automation đã nhập. Trusted OS operator, terminal, dependencies và local runtime vẫn nằm trong trust boundary. Fingerprint giữ đầy đủ B4-F01, không attest installed dependency bytes/OS/daemon; probes không khóa service chống thay đổi giữa run. Không suy rộng xác nhận sang provider remote, secrets, billing, ordinary Gateway hoặc production. Không có global HTTP/SSRF exception hoặc production switch.
