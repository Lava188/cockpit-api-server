# Task 1.5.5B.1 — Runbook PowerShell

## Chuẩn bị và chạy tại repository

Dùng Windows x64, PowerShell, Git, Node.js 24 và npm với dependencies theo lockfile đã cài. Stage A mới chỉ chạy loopback. Không cần cấu hình database cho harness này. Regression đầy đủ dùng PostgreSQL tạm và có thể chạy từ snapshot cô lập.

```powershell
npm.cmd run build
node test/upstream-harness/controls.cjs preflight
```

Preflight mặc định đọc manifest mẫu. Kết quả mong đợi là `APPROVAL_NOT_APPROVED` và `externalExecution: DISABLED`, exit 1. Đây là từ chối đúng thiết kế. Có thể kiểm tra manifest bằng `Get-Content -Raw -Encoding UTF8 test/fixtures/upstream-harness/approval.example.json`. Mẫu run spec ghi các fields và giới hạn. Các tệp này không chứa credential.

## Kiểm cấu hình ngoại tuyến

Dùng PowerShell riêng. Chỉ đặt base URL/model không có bí mật. Nếu có bản approval/run spec do Owner quyết định, đặt tại `.test-data` rồi truyền đường dẫn của bản đó. B.1 chỉ validate, không kết nối. Kết quả shape hợp lệ có exit 0 và tiếp tục `externalExecution: DISABLED`.

```powershell
$env:TEST_UPSTREAM_BASE_URL = 'https://provider.example.test/v1'
$env:TEST_UPSTREAM_MODEL = 'example-model'
node test/upstream-harness/controls.cjs preflight test/fixtures/upstream-harness/approval.example.json test/fixtures/upstream-harness/run.example.json
Remove-Item Env:TEST_UPSTREAM_BASE_URL,Env:TEST_UPSTREAM_MODEL -ErrorAction SilentlyContinue
```

Field `TEST_UPSTREAM_API_KEY` dành cho B.2 được cấp từ secret store theo cách đã duyệt. B.1 không đọc key đó hoặc tự tải tệp môi trường. Tránh đưa bí mật vào lệnh, PowerShell history, source, log hay ZIP. Nếu cần tệp riêng sau approval, dùng vị trí Git-ignored có ACL hạn chế hoặc secret store, thay credential từng bị lộ trước khi dùng. Kiểm nguồn `.test-data` trước đóng ZIP. Chỉ đưa report đã sanitize được chọn theo allowlist.

## Chạy mock và đọc kết quả

```powershell
node --test test/upstream-harness.test.cjs
node test/upstream-harness/local.cjs
Get-ChildItem .test-data/upstream-harness -Filter '*.json'
```

CLI tạo hai run ID và ghi report mới cho JSON zero và SSE missing. Các test còn chạy preflight, correlation filter, budget, non-loopback rejection và timeout/no retry. Thư mục report bị Git ignore. Mỗi file có `synthetic: true`, `stage: local-transport-component` và `providerEvidence: NOT_VERIFIED`. Có thể đọc từng file bằng `Get-Content -Raw -Encoding UTF8 -LiteralPath <đường-dẫn-report>`. Report chỉ dùng các trường trong schema đã định. Thời lượng local giúp tái lập test, không đại diện latency remote.

## Chuẩn bị B.2 và cleanup

1. Đọc manifest và chốt API integration method, provider, adapter/version nếu có, model/endpoint, role owner, project/quota scope, quyền đọc báo cáo và điều kiện quyền thương mại riêng.
2. Chuẩn bị workload trước window đo, ghi provider baseline và reset/reporting lag/rounding. Ghi các tác vụ khác dùng cùng scope. Chưa thu snapshot thật trong B.1.
3. Ghi operator approval cho mỗi run, trần request/input/output/duration/cost, stop conditions, correlation path, retention và cleanup. Chọn giới hạn cost thực tế của provider. Thiếu evidence hoặc kiểm soát chi phí thì chưa mở execution.
4. Lệnh chạy direct B.2 và Gateway B.3 đang chờ approval và implementation tương ứng. B.1 không cung cấp lệnh gọi external API.
5. Sau local run, giữ report sanitized cần review và dọn các file run cụ thể theo ID nếu không còn cần. Sau một test thật được duyệt, thu hồi credential theo policy đã ghi và xử lý test state/telemetry theo retention. Kết quả mơ hồ cần đối chiếu evidence trước request mới.
