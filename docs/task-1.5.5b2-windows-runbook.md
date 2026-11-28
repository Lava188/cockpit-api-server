# Task 1.5.5B.2 — Runbook PowerShell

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
