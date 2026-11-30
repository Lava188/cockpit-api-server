# Task 1.5.5B.4 — Ubuntu runbook

**Chưa được phép chạy inference qua adapter mới.** Các lệnh execute bên dưới dành cho sau independent review của archive/code/contract và explicit run approval. Không dùng chữ ký fixture tests, không giả lập reviewer, không bypass B.2/B.3 controls. Không cài runtime, tải model hay đổi service ở task này. [Thiết kế và giới hạn](task-1.5.5b4-local-real-adapter.md)

## Kiểm offline và mock

Tại source đã review, Node 24, dependencies hiện hữu:

```bash
npm run build
node --test --test-concurrency=1 test/upstream-local-real.test.cjs test/upstream-direct.test.cjs test/upstream-execution.test.cjs test/upstream-gateway.test.cjs
```

Suite thay Ollama probes/transport bằng disposable HTTP mock; PostgreSQL/Gateway chỉ loopback. Không gọi real inference. Không cần các Windows review ZIP.

## Chuẩn bị sau review, trước run

Kiểm source đúng bytes archive, build tại source đó, đóng ứng dụng không cần nếu headroom dưới 2 GiB hoặc PSI full avg10 >1. Không tắt swap/kill tiến trình khác. Service cần loopback, cloud disabled, context 2048, một loaded model và một concurrent request.

```bash
systemctl show ollama --property=Environment
ss -ltn '( sport = :11434 )'
free -h
cat /proc/pressure/memory
curl --noproxy '*' --fail --max-time 5 http://127.0.0.1:11434/api/version
curl --noproxy '*' --fail --max-time 5 http://127.0.0.1:11434/api/tags
curl --noproxy '*' --fail --max-time 5 http://127.0.0.1:11434/api/ps
```

Không paste output có credential từ môi trường khác. Launcher cũng kiểm runtime 0.24.0, model/digest đã pin, Q4_K_M và loaded CPU/context trước handoff. GET probes không phải inference POST.

Mỗi stage có **run/operator approval và hai chữ ký riêng**. Chỉ tạo plan sau code review để có đủ thời gian ký trong cửa sổ 10 phút. Tạo và chạy B2 trước; B3 chỉ sau B2 LOCAL_REAL được kiểm kết quả. Lệnh plan không gửi mạng và tạo file exclusive, PENDING:

```bash
umask 077
node test/upstream-direct/runner.cjs local-real-plan
```

Private root cố định là home của OS user + `/.shop-tns-b4`; dưới đây `$HOME` phải đúng home của OS user, không override HOME để di chuyển ledger. `execution-B2.json` chứa toàn bộ plan và digest để Owner/Reviewer xem. Plan cũ hết hạn phải được giữ/đổi tên để lưu hồ sơ trước khi tạo plan mới; tuyệt đối không xóa ledger.

Enroll `trust.json` (0600) với đúng hai field `owner` và `reviewer`: PEM **public** Ed25519 keys của hai người khác nhau, fingerprints xác minh ngoài launcher. Private signing keys của mỗi người giữ ngoài repo/private root, không đưa vào chat/ZIP. Không có key hoặc chữ ký được cấp sẵn. Sau khi người review chấp thuận exact plan, đổi `review.status` thành `APPROVED`, điền `reviewerRef`; giữ đúng `review.planSha256` từ lệnh plan.

Mỗi bên ký cùng canonical execution payload bằng công cụ tại máy của mình. Ví dụ chỉ chạy khi người đó đã review và tự chọn private key họ quản lý:

```bash
node - "$HOME/.shop-tns-b4/execution-B2.json" '<signer-private-key-path>' <<'JS'
const fs = require('node:fs'), crypto = require('node:crypto');
const { executionPayload } = require('./test/upstream-direct/local-real.cjs');
const { canonical } = require('./test/upstream-direct/authorization.cjs');
const bundle = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const bytes = Buffer.from(JSON.stringify(canonical(executionPayload(bundle))));
process.stdout.write(crypto.sign(null, bytes, fs.readFileSync(process.argv[3])).toString('base64') + '\n');
JS
```

Ghi từng chữ ký vào `ownerSignature`/`reviewerSignature` đúng người, file mode 0600. Không thay plan/review sau ký. Hai signer tự tạo trong unit tests không có giá trị operator approval. Thay mã nguồn/plan làm fingerprint/signature không khớp và cần review lại. Không chạy build từ code khác sau ký.

## A. B.2 LOCAL_REAL — sau phê duyệt

```bash
node test/upstream-direct/runner.cjs local-real-preflight
SHOP_TNS_LOCAL_REAL=OPERATOR_APPROVED node test/upstream-direct/runner.cjs local-real-execute
```

Preflight chỉ GET, không tiêu thụ ledger hay gửi inference. Execute kiểm lại contract, service/runtime/resources rồi fsync consume ledger trước handoff. Tối đa một JSON POST và một SSE POST; JSON phải đúng answer/model/status và valid Usage mới tiếp tục. Cap 32, reasoning none, context 2048; per-request/run deadline 30s, no retry/fallback. Report và tombstones private giữ qua restart. Chỉ PASS cho đủ hai attempts đúng workload; Usage luôn response-reported, provider verification NOT_VERIFIED.

## B. B.3 LOCAL_REAL — sau B.2 và phê duyệt riêng

Tạo bundle riêng, enroll cùng trust đã xác minh; review/ký `execution-B3.json` như trên với đường dẫn B3. Chữ ký B2 không dùng được cho B3.

```bash
node test/upstream-gateway/runner.cjs local-real-plan
# Owner/Reviewer review và ký execution-B3.json; chưa có inference ở bước plan.
node test/upstream-gateway/runner.cjs local-real-preflight
SHOP_TNS_LOCAL_REAL=OPERATOR_APPROVED node test/upstream-gateway/runner.cjs local-real-execute
```

Launcher tạo database disposable `gateway_smoke_local` trên PostgreSQL loopback, áp 001–024 và SQL authority riêng, seed Customer/key + encrypted transport sentinel và Source/revision local. Không đọc env DB/remote credentials. TNS client gọi actual NestJS Gateway trên loopback port tự cấp, dùng guard hiện hành. JSON public alias map sang model thật; SSE chỉ mở sau JSON pass và Usage commit. Sau đó revoke, đóng Gateway, restart PostgreSQL, khởi Gateway evidence-only rồi đọc lại `/api/usage` bằng đúng TNS key. Readback phải khớp hai row; POST evidence-only trả 503. Sau report, cleanup cluster và credentials ngẫu nhiên.

Không phải thao tác restart service DB đang có; chỉ restart embedded disposable instance do launcher tạo. Không có synthetic commerce/payment provenance và không làm ordinary app thấy model/Usage này.

## Stop, evidence và cleanup

Bất kỳ lỗi, thiếu Usage, mất ACK, resource pressure, timeout hoặc mismatch: **dừng**, không tự gọi execute lần nữa; không tăng cap/đổi model. Ctrl-C/SIGTERM hủy request, không dispatch lần kế tiếp. Token/API cost remote bằng 0; local điện/CPU/RAM vẫn tiêu thụ.

Report `report-<run UUID>.json` dưới private root chỉ chứa metadata, normalized Usage và verdict; không chứa TNS key/cipher keys/bearer. Không xuất private bundle/ledger vào review ZIP. Nếu run B3 thất bại, report có snapshot finalized/pending intent khi có thể đọc được; pending không được xem là provider success. Hard crash có thể không tạo report và để cluster tạm tồn tại; không replay authorization, xử lý metadata theo review riêng.

Giữ ledger ít nhất tới hết hạn run (khuyến nghị giữ tombstones để audit); không tự dọn ledger trong runner. Xóa report/bundle hết retention theo chính sách Owner, giữ audit ref. Không đưa raw credentials, model weights hoặc database dumps vào archive. Provider Usage thực, production dispatch authority, real payment và native Agent vẫn ngoài B.4 này.

## Workflow ký tối thiểu đề xuất — chưa enroll

1. Owner chọn **một người khác thực sự độc lập** có thể review code và exact plan. Hai bên kiểm SHA-256 ZIP Final Patch, reconstruction/checksums và kết quả mock trước khi hẹn cửa sổ ký. Reviewer giữ bản source đã review để canonicalize payload, không chạy script do Owner thay tùy ý sau review.
2. Enroll một lần: mỗi người tự quản một Ed25519 private key ngoài repo; trao public key, xác minh fingerprint bằng kênh đã biết riêng (trực tiếp hoặc cuộc gọi xác thực). Owner lưu đúng public keys vào `trust.json` 0600. Ghi reviewerRef, người xác nhận/fingerprint vào hồ sơ riêng; không tạo key/trust thật trong Final Patch này. Mã chỉ kiểm keys khác nhau, **không thể chứng minh hai con người khác nhau**.
3. Khi reviewer sẵn sàng, Owner tạo plan B2 PENDING, gửi bundle công khai và implementation digest cho reviewer qua kênh đã thống nhất. Reviewer kiểm exact bounded tuple: loopback/version/model digest, hai workload cố định, cap 32, 30s, zero paid cost, resource guard, stage/run/expiry. Hai bên thống nhất cùng `review.status=APPROVED`, reviewerRef và planSha256 trước khi ký. Reviewer ký canonical payload trên máy mình bằng snippet đã review và trả **chỉ chữ ký**, không trả private key. Owner kiểm cùng payload, ký bằng key riêng rồi ghép hai chữ ký vào bundle. Không cần thêm signing service hoặc tài khoản provider.
4. Chạy preflight và execute đúng một lần chỉ sau explicit run approval riêng. Nếu hết hạn/mã thay đổi/lỗi thì lưu evidence, không replay; plan mới cần review/ký mới. Sau B2 PASS mới xem xét B3 với UUID/plan/chữ ký và explicit approval riêng. Người thực hiện phải đọc trường `delivery.classification`; protocol/workload PASS không tự chứng minh incremental delivery, Usage vẫn `NOT_VERIFIED` về provider accounting.

Trust boundary: signatures chứng minh kiểm soát hai keys đã enroll và đồng ý exact payload/code fingerprint; independent-human enrollment là quy trình ngoài mã. Owner/OS user có thể thay trust/code/runtime, vì vậy đây không phải sandbox chống chủ máy. Reviewer phải kiểm archive/source và channel enrollment; private-key theft hoặc signing payload không đọc vẫn là rủi ro. Fingerprint không attest installed dependency bytes/OS/daemon, và probes không khóa service chống thay đổi giữa run.

Local inference ở contract này giới hạn loopback, prompt hư cấu cố định, cloud tắt và không có paid credential; vẫn tiêu CPU/RAM/điện và có rủi ro treo/resource pressure. Không suy rộng approval này sang remote endpoint, secret, billing, ordinary Gateway hoặc production. B.2/B.3 remote flags, signatures, ledgers và execution restrictions giữ nguyên.

Nếu Owner không có reviewer độc lập, workflow hiện tại **chưa vận hành được và execute tiếp tục BLOCKED**. Owner-only cho profile local là một lựa chọn thiết kế khác làm mất kiểm soát hai người; cần đề xuất contract và phê duyệt riêng trước bất kỳ code change. Final Patch không tạo lựa chọn đó, không enroll identity, không ký run và không cấp quyền inference.
