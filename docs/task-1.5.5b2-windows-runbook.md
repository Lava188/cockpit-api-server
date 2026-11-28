# Task 1.5.5B.2 — Runbook PowerShell

> Các mục Preparation ghi lại checkpoint đã duyệt. Các lệnh hiện hành nằm ở phần Execution Readiness cuối tài liệu.

## Chạy ngoại tuyến và mock

Dùng Windows x64, PowerShell, Git, Node 24, npm và dependencies theo lockfile. Chạy từ repository hoặc snapshot test riêng. B.2 runner không cần PostgreSQL. Các regression cũ có PostgreSQL tạm trên loopback.

```powershell
npm.cmd run build
node test/upstream-direct/runner.cjs preflight
node --test test/upstream-direct.test.cjs
node test/upstream-direct/runner.cjs local
Get-ChildItem .test-data/upstream-direct/reports -Filter '*.json'
```

Preflight mặc định trả `APPROVAL_NOT_APPROVED`, `DISABLED` và exit 1 theo thiết kế. Lệnh local dùng hai request hư cấu và ghi report cùng kết quả join tại `.test-data/upstream-direct/reports`. Toàn bộ output vẫn `NOT_VERIFIED`. Có thể chọn một tệp cụ thể để đọc bằng `Get-Content -Raw -Encoding UTF8 -LiteralPath <tệp-report>`.

### Kiểm một bộ manifest đã chuẩn bị

Đặt bản metadata không chứa secret tại thư mục riêng được ACL hạn chế, ưu tiên bên dưới `.test-data`. Ba mẫu `approval.example.json`, `run.example.json` và `review.example.json` nằm trong `test/fixtures/upstream-direct`. Chỉ điền refs từ hồ sơ thật khi được phê duyệt. B.2 hiện kiểm offline ngay cả khi refs hợp lệ.

```powershell
$env:TEST_UPSTREAM_BASE_URL = 'https://provider.example.test/v1'
$env:TEST_UPSTREAM_MODEL = 'example-model'
node test/upstream-direct/runner.cjs fingerprint test/fixtures/upstream-direct/approval.example.json test/fixtures/upstream-direct/run.example.json
node test/upstream-direct/runner.cjs preflight test/fixtures/upstream-direct/approval.example.json test/fixtures/upstream-direct/run.example.json test/fixtures/upstream-direct/review.example.json
Remove-Item Env:TEST_UPSTREAM_BASE_URL,Env:TEST_UPSTREAM_MODEL -ErrorAction SilentlyContinue
```

Cấu hình thật sau review sẽ cần `TEST_UPSTREAM_API_KEY` từ secret store hoặc launcher Windows được phê duyệt để chuyển riêng vào process test. Không nhập secret trong chat, code, command line, PowerShell history hoặc log. Dùng tài khoản test được cấp quyền, ACL private cho key/evidence và tách cấu hình production/staging. B.2 hiện không đọc env key. Credential từng lộ phải được thay trước chạy.

## Chuẩn bị lần đo thật sau phê duyệt

1. Owner và reviewer xác nhận API application authorization, endpoint HTTPS, provider/model/version và scope, thông tin Usage, giới hạn chi phí có thể kiểm chứng và rủi ro vượt do độ trễ. Phải có chữ ký/quy trình review của tổ chức cô lập với file mẫu, approval ref và run ID riêng. Manifest alone không bật execution.
2. Chốt input hư cấu, max output theo upstream contract, hai attempt, per-request/run deadlines, mức chi phí, retention và cleanup. Chuẩn bị workload ngoài window đo, lưu baseline provider Usage, reset, scope, reporting lag, precision và activity dùng chung.
3. Sau khi entrypoint external được thiết kế, review và cấp quyền riêng, quy trình dự kiến gửi B203 một lần. Chỉ tiếp tục B204 nếu B203 đáp ứng hợp đồng, không có dấu hiệu route sai, lỗi, budget/expiry hoặc kết quả mơ hồ. Hủy dừng lượt kế tiếp. Không phát lại request mất kết quả. Ghi correlation và normalized Usage, rồi lấy independent export theo quyền đọc được duyệt. Chưa có lệnh thực thi external trong phiên này.
4. Khi có provider records được phép, nạp tối thiểu ID và metadata cần thiết tại máy dưới ACL riêng, dùng khóa join của run chưa hết hạn và chỉ xuất alias/status. Không đưa provider export hoặc khóa vào ZIP. Nếu không có record request-level, dùng cửa sổ cùng scope và metric. Rate/allowance theo phần trăm không thể suy ra token chính xác. Ghi giới hạn chứng cứ khi provider không hỗ trợ reporting cần thiết.

## Cleanup

Report và bằng chứng join tổng hợp nằm trong `reports`. Private key HMAC ngẫu nhiên giữ ở `private` với hạn join riêng. Mẫu local mặc định 15 phút. Hết hạn thì tool từ chối dùng khóa. Xóa khóa mock ngay khi không cần đối chiếu nữa. Ví dụ nhập run ID có trong report đã chọn.

```powershell
$RunId = '<UUID của report mock>'
node test/upstream-direct/runner.cjs cleanup-mock-join $RunId
```

Quyền POSIX dùng trong code không thiết lập ACL trên Windows. Kiểm Windows ACL ở thư mục thí nghiệm trước khi xử lý bằng chứng riêng. Hạn giữ được enforce lúc đọc; operator chịu trách nhiệm xóa đúng retention. Ledger giữ cả dấu đã tiêu thụ và dấu ghi dở ít nhất đến hết hiệu lực approval. Không xóa ledger, đổi work directory hoặc đổi ID để chạy lại một authorization. Khi timeout, cancel, redirect, không chắc dispatch hoặc lỗi quan sát, dừng và đối chiếu trước khi xin run mới. B.2 chỉ có evidence cục bộ. [Thiết kế và blockers](task-1.5.5b2-direct-upstream-verification.md)

## Chạy B.2 sau khi được duyệt

### Ngoại tuyến và mock

```powershell
npm.cmd run build
node test/upstream-direct/runner.cjs preflight
node --test test/upstream-execution.test.cjs
node test/upstream-direct/runner.cjs local
```

Preflight mẫu exit 1 theo thiết kế. Lệnh `execute` thiếu cờ operator cũng exit 1 trước khi đọc kho private hoặc credential. Mock ghi report dưới `.test-data/upstream-direct/reports`.

### Chuẩn bị hồ sơ được duyệt

```powershell
$Private = & .\test\upstream-direct\private-store.ps1 -Mode Initialize
& .\test\upstream-direct\private-store.ps1 -Mode Verify
node test/upstream-direct/runner.cjs fingerprint "$Private\approval.json" "$Private\run.json"
```

Dùng bản sao của ba mẫu trong `test/fixtures/upstream-direct` để chuẩn bị `approval.json`, `run.json` và review. Đặt `provider` là `openai`, endpoint chính thức, model snapshot, phạm vi `direct` và `measurementMode` là `INDEPENDENT_PROVIDER_EVIDENCE`. Chọn `REQUEST_LEVEL` hoặc `WINDOW_ONLY` theo dữ liệu thực sự được operator phép đọc. Không chuyển trạng thái sang APPROVED cho đến khi có bằng chứng. Điền digest từ lệnh fingerprint vào `review.planSha256`.

Tạo `execution.json` trong kho private có các trường `approval`, `plan`, `review`, `project`, `organization`, `costUpperBound`, `ownerSignature` và `reviewerSignature`. Ba trường đầu chứa nội dung JSON đã kiểm. `project` và `organization` phải là ID thật của scope được duyệt khi vận hành. `costUpperBound` là decimal string cùng tiền tệ với manifest, bao gồm tính toán mức tối đa thực tế do rounding, độ trễ và concurrent usage có thể gây ra. Lưu ref tới bằng chứng thực thi giới hạn provider, phép tính worst case và phần vượt có thể xảy ra. Nếu chỉ có spending alert hoặc không chặn được phần vượt, dừng. [OpenAI spend limits](https://developers.openai.com/api/docs/guides/spend-limits)

Hai bên giữ private key Ed25519 riêng. Xác minh fingerprint public key bằng kênh độc lập rồi lưu `trust.json` với `owner` và `reviewer` là PEM public keys của hai người khác nhau. Giữ private keys ngoài kho runner và repo. Mỗi bên đã xem xét bundle có thể ký bằng Node với private key PEM tại nơi họ quản lý. Lệnh sau dùng placeholder cho hai đường dẫn và chỉ xuất chữ ký.

```powershell
node -e "const fs=require('fs'), c=require('crypto'); const {executionPayload}=require('./test/upstream-direct/external.cjs'); const {canonical}=require('./test/upstream-direct/authorization.cjs'); const b=JSON.parse(fs.readFileSync(process.argv[1],'utf8')); const s=c.sign(null,Buffer.from(JSON.stringify(canonical(executionPayload(b)))),fs.readFileSync(process.argv[2])); process.stdout.write(s.toString('base64'))" "$Private\execution.json" "<đường dẫn private key của người ký>"
```

Giữ chữ ký tương ứng trong bundle. Kiểm tra ACL sau khi chép hồ sơ, tránh di chuyển tệp giữ ACL cũ. Kho external được xác định từ Windows Known Folder LocalApplicationData, dùng một máy và một danh tính đã duyệt. Giữ nguyên thư mục và ledger qua restart. Không tự nhập private key của signer vào launcher.

### Chụp Usage, chạy một lần và dọn dẹp

Trước B203, chụp Usage theo đúng project, organization, model và cửa sổ UTC từ kênh provider được duyệt. Ghi cách lọc, precision, reset, reporting delay và activity cùng scope. Tách quyền đọc Usage khỏi key inference. Chuẩn bị runner và tài liệu cost trước khi mở cửa sổ đo.

Chỉ chạy đoạn sau **sau independent acceptance, xác minh bằng chứng provider, và Owner approval cụ thể**. Nhập key test trực tiếp vào hộp nhập ẩn, dùng key đã thay nếu từng lộ. Không lưu transcript, không ghi key vào history, args hoặc file.

```powershell
if (Test-Path Env:TEST_UPSTREAM_API_KEY) { throw 'Use a clean PowerShell session' }
$env:TEST_UPSTREAM_BASE_URL = 'https://api.openai.com/v1'
$env:TEST_UPSTREAM_MODEL = '<model snapshot đã duyệt>'
$secureKey = Read-Host 'Approved test application API key' -AsSecureString
$pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureKey)
try {
    $env:TEST_UPSTREAM_API_KEY = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    $env:TEST_UPSTREAM_EXECUTION = 'OPERATOR_APPROVED'
    node test/upstream-direct/runner.cjs execute
    if ($LASTEXITCODE -ne 0) { throw 'Run stopped. Review recorded outcome. Do not retry.' }
} finally {
    Remove-Item Env:TEST_UPSTREAM_API_KEY,Env:TEST_UPSTREAM_EXECUTION,Env:TEST_UPSTREAM_BASE_URL,Env:TEST_UPSTREAM_MODEL -ErrorAction SilentlyContinue
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
    $secureKey.Dispose()
}
```

Lệnh ghi báo cáo trong `$Private\reports`; request lỗi hoặc không rõ đã gửi sẽ dừng, giữ dấu đã tiêu thụ. Sau run, chụp Usage cùng bộ lọc khi provider hoàn tất báo cáo. Chuẩn hóa phần chứng cứ tối thiểu vào `evidence-<runId>.json`. Trường `payload` gồm `runId`, `mode` (`request` hoặc `window`), `reportSha256` (SHA-256 của JSON report canonical) và `records`. `signature` là chữ ký Ed25519 của reviewer trên JSON canonical của payload cộng `purpose: 'shop-tns-b2-provider-evidence-v1'`.

Ở mode request, `records` là mảng mỗi record gồm `providerAlias`, `scopeAlias`, `modelAlias`, `requestId`, `executedAt`, `accountedAt`, `reportedAt`, `collectedAt` và `usage` theo bộ đếm Responses. Các mốc UTC dùng ISO đến millisecond. Nếu provider không có mốc thực thi đủ chính xác, dùng mode window. Mode window dùng cùng ba alias và `start`, `end`, `accountedAt`, `reportedAt`, `collectedAt`, `unit:'TOKENS'`, decimal strings `initial/final`, và flags `otherActivity/reset/rounded/reportingComplete`. Reviewer đối chiếu nguồn độc lập cùng scope trước khi ký. Giữ bản thô và tệp evidence ngay trong phạm vi đã duyệt.

```powershell
node test/upstream-direct/runner.cjs compare-reviewed '<run UUID>'
node test/upstream-direct/runner.cjs cleanup-private '<run UUID>'
```

Cleanup xóa key HMAC và tệp evidence của đúng run. Giữ ledger và report đã sanitize, dọn đúng hạn lưu đã duyệt kể cả khi không đủ bằng chứng để đối chiếu. Không đưa kho private vào ZIP. Nếu provider chưa cung cấp quyền API, model, hard cost bound hoặc bằng chứng đã ký, execution tiếp tục BLOCKED.

### Lệnh ghi snapshot và ký evidence

Dùng hai bản snapshot đã sanitize. Điền số liệu từ báo cáo của provider theo đúng scope được duyệt. Các lệnh sau chỉ mở tệp local.

```powershell
notepad.exe "$Private\usage-before.json"
# Sau run và sau khi số liệu provider đã cập nhật
notepad.exe "$Private\usage-after.json"
$RunId = '<run UUID từ report>'
$Report = Join-Path "$Private\reports" ($RunId + '.json')
node -e "const fs=require('fs'), c=require('crypto'); const {canonical}=require('./test/upstream-direct/authorization.cjs'); const r=JSON.parse(fs.readFileSync(process.argv[1],'utf8')); console.log(c.createHash('sha256').update(JSON.stringify(canonical(r))).digest('hex'))" "$Report"
```

Nếu provider chỉ công bố bucket, chọn `WINDOW_ONLY`. Báo cáo Organization Usage của OpenAI hỗ trợ phân nhóm dự án, key và model theo bucket. Muốn kết luận theo request, reviewer cần nguồn độc lập có ID của từng request. Giữ bộ public keys đã xác minh cố định trong thời gian đối chiếu. [OpenAI Organization Usage](https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/usage/methods/completions)

Sau khi reviewer kiểm tra nguồn, scope và hash report, họ có thể ký trường `payload` đã điền. Lệnh sau chỉ in chữ ký. Điền kết quả vào `signature` của đúng tệp trước khi chạy `compare-reviewed`.

```powershell
$Evidence = Join-Path $Private ('evidence-' + $RunId + '.json')
node -e "const fs=require('fs'), c=require('crypto'); const {canonical}=require('./test/upstream-direct/authorization.cjs'); const e=JSON.parse(fs.readFileSync(process.argv[1],'utf8')); const p={...e.payload,purpose:'shop-tns-b2-provider-evidence-v1'}; process.stdout.write(c.sign(null,Buffer.from(JSON.stringify(canonical(p))),fs.readFileSync(process.argv[2])).toString('base64'))" "$Evidence" "<đường dẫn private key của reviewer>"
```

Xóa hai snapshot local khi đến hạn retention, theo đúng tên tệp đã dùng. Command `cleanup-private` xử lý khóa join và tệp import theo UUID, còn snapshot do operator tự chụp thuộc quy trình lưu trữ của operator.

### Diễn giải kết quả đối chiếu theo cửa sổ

Ví dụ hai attempt có Usage 0 và 12 token, provider trước/sau đều là 100. Kết quả đúng là `INCONCLUSIVE` với delta `"0"`. Nếu cửa sổ hợp lệ và provider tăng đúng 12 token, kết quả có thể là `SUPPORTED_BY_CORRELATED_OBSERVATION` khi mọi attempt có Usage hợp lệ. Thiếu Usage, lệch số liệu hoặc không có attempt giữ `INCONCLUSIVE`. Hai số 0 khớp chỉ ghi nhận quan sát zero. Báo cáo mock giữ `NOT_VERIFIED`. [Quy tắc F02 đầy đủ](task-1.5.5b2-direct-upstream-verification.md#final-patch--quy-tắc-f02-cho-usage-theo-cửa-sổ)

Chỉ dùng runner cho OpenAI application API chính thức. Trước khi mở cổng chạy thật, cần xác minh và đăng ký khóa của đúng reviewer, ghi phê duyệt vận hành và xác minh cost control của provider. Hai chữ ký từ khóa local không xác nhận danh tính của người ký.
