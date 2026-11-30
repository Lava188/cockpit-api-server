# Task 1.5.8 · Cockpit trên Windows

## Khi Owner chỉ có Base URL, API key và có thể có model ID

Chạy trên PowerShell tương tác với Node 24 và dependencies theo lockfile. PostgreSQL tạm do runner chuẩn bị khi thực thi. Bước preview chỉ cần Base URL và lựa chọn discovery. Giữ API key ngoài JSON, command line và log. Preview chưa cần nhập key.

```powershell
Set-Location D:\cockpit-api-server
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Build failed' }
$Private = & .\test\upstream-direct\private-store.ps1 -Mode Initialize
if ($LASTEXITCODE -ne 0) { throw 'Private store initialization failed' }
notepad.exe (Join-Path $Private 'cockpit-black-box.json')
```

Lưu tệp dưới dạng UTF-8 với đúng ba trường. Dùng API base đầy đủ do supplier cung cấp, kể cả prefix như `/v1` nếu có. Ví dụ với model do supplier chỉ định:

```json
{
  "baseUrl": "https://cockpit.example.test/v1",
  "model": "replace-with-supplier-model",
  "discovery": false
}
```

Nếu chưa có model ID, đặt `"model": null` và `"discovery": true` để xem trước đúng một GET và 0 POST.

```powershell
node test/upstream-gateway/runner.cjs cockpit-black-box-preview
```

Kết quả `OFFLINE_PREVIEW` cho biết URL chính xác và phạm vi. `INTERACTIVE_APPROVAL_REQUIRED` cho biết mỗi plan cụ thể cần duyệt tại terminal. Preview kiểm cú pháp và policy URL tĩnh. DNS, TLS và tương thích API chỉ được kiểm khi thực thi có phê duyệt.

| Thông tin | Nguồn |
| --- | --- |
| Base URL, Bearer key, model nếu có | Owner nhận từ supplier |
| Quyền test và mức tiêu thụ được phép | Owner cung cấp tham chiếu bằng văn bản ràng buộc đúng credential, endpoint, phạm vi GET/POST, thời hạn và chấp nhận khả năng phát sinh phí chưa biết |
| Model nhìn thấy qua key, MIME, trạng thái JSON/SSE, Usage | Chỉ ghi sau khi quan sát qua API đã được cấp phép |
| Phiên bản đang chạy, upstream thực, pool, cách tính phí, trần chi phí, allowance độc lập | `UNKNOWN` hoặc `NOT_VERIFIED` cho đến khi có bằng chứng tương ứng |
| Điều kiện bán hàng | Cần bằng chứng identity, independence, tier, mapping/capability, quyền sử dụng thương mại và điều kiện inventory theo chính sách hiện hành |

## Cấp quyền cho lượt black-box

Lưu hồ sơ trong kho ACL. Dùng một mã duy nhất cho phạm vi cấp quyền, tối đa 45 ký tự thường, số, gạch nối hoặc gạch dưới, bắt đầu bằng chữ hoặc số. Giữ cùng mã cho cả discovery và inference. Điền UTC của thời điểm hết quyền thật theo dạng `YYYY-MM-DDTHH:mm:ss.sssZ`.

```powershell
notepad.exe (Join-Path $Private 'cockpit-black-box-authorization.json')
notepad.exe (Join-Path $Private 'cockpit-black-box-permission.txt')
```

```json
{
  "authorizationRef": "supplier-test-001",
  "validUntil": "2026-12-01T12:00:00.000Z",
  "maxGets": 0,
  "maxPosts": 4,
  "acceptUnknownCost": true
}
```

Thay ngày minh họa bằng thời hạn thật. Đặt `maxGets` thành `1` khi đã được phép discovery và cấu hình có `discovery: true`. Chỉ đặt `acceptUnknownCost` là `true` khi Owner xác nhận có thể phát sinh chi phí chưa biết. Tệp permission ghi tham chiếu cấp quyền hoặc điều khoản áp dụng, xác nhận đúng credential và Base URL, cho phép workload direct/Gateway tương ứng và ghi model được phép hoặc quyền chọn từ discovery. Nếu muốn sử dụng model do supplier cung cấp khi discovery báo không hỗ trợ, quyền phải bao gồm trường hợp đó. Giữ tệp này ngoài mọi archive. Runner ràng buộc hash của hồ sơ, còn Owner đối chiếu nội dung.

## Discovery và inference

Định nghĩa hàm sau một lần trong cửa sổ PowerShell. Hàm nhận key bằng nhập ẩn và xóa biến môi trường sau khi Node thoát.

```powershell
function Invoke-TnsBlackBox {
    param([Parameter(Mandatory)][ValidateSet('discover','infer')][string]$Phase)
    if (Test-Path Env:TEST_COCKPIT_API_KEY) { throw 'Use a clean PowerShell session' }
    $supplierKey = Read-Host 'Supplier API key' -AsSecureString
    $keyPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($supplierKey)
    try {
        $env:TEST_COCKPIT_API_KEY = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($keyPtr)
        node test/upstream-gateway/runner.cjs cockpit-black-box-execute $Phase
        $result = $LASTEXITCODE
    } finally {
        Remove-Item Env:TEST_COCKPIT_API_KEY -ErrorAction SilentlyContinue
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($keyPtr)
        $supplierKey.Dispose()
    }
    Write-Host "Runner exit $result"
}
```

Khi chưa biết model, giữ `model: null` và `discovery: true`, rồi chạy lệnh discovery. Kiểm tra endpoint, quyền và deadline trước khi gõ đúng `APPROVE <SHA-256>`. Lệnh gửi tối đa một GET. Chọn một model trong danh sách và sửa **chỉ trường `model`** trong `cockpit-black-box.json`. Nếu trả về `UNSUPPORTED` (404/405/501), Owner có thể nhập ID được supplier xác nhận và nằm trong quyền đã ghi. Các lỗi khác dừng luồng. Model chứa ký tự ngoài contract hiện hành được đếm riêng và chưa chọn được.

```powershell
Invoke-TnsBlackBox discover
notepad.exe (Join-Path $Private 'cockpit-black-box.json')
```

Nếu lượt trước đã gửi GET và trả `RESPONSE_SIZE_LIMIT`, GET đó đã tiêu thụ quyền. Giữ nguyên kho ACL hiện tại, ledger, scope marker và receipt. Owner xác nhận phạm vi tiêu thụ do supplier cho phép còn bao gồm đúng một GET bổ sung, rồi ghi căn cứ đó vào `cockpit-black-box-permission.txt`. Trong `cockpit-black-box-authorization.json`, dùng `authorizationRef` mới cho phạm vi mới, `validUntil` thực tế theo UTC, `maxGets: 1`, `maxPosts: 4` theo schema hiện hành và `acceptUnknownCost: true` khi đã chấp thuận. GET chỉ được gửi nếu có quyền bổ sung. Mọi POST cần quyền tương ứng của supplier và phê duyệt inference riêng.

Build lại, giữ đúng Base URL, `model: null` và `discovery: true`, rồi chạy lại preview offline. Chạy `Invoke-TnsBlackBox discover` bằng key thuộc phạm vi mới. Chỉ gõ `APPROVE <SHA-256>` của plan vừa hiện khi đã kiểm tra đúng một `GET <base URL>/models`, 0 POST, `maxDiscoveryResponseBytes: 4194304` và thời hạn còn hiệu lực. Runner báo giới hạn, Content-Length dạng số nếu có và số byte bộ đọc đã nhận, gồm cả chunk vượt giới hạn nếu bị hủy. Sau `COMPLETED`, chọn model được phép từ danh sách và dùng cùng phạm vi mới cho bước inference nếu supplier đã cho phép workload đó.

Khi đã biết model từ đầu, giữ `discovery: false`, `maxGets: 0` và chuyển thẳng sang inference. Dùng đúng key đã dùng cho discovery nếu có. Kiểm plan gồm model, credential tag, revision, allocation, body, thời hạn và mức tiêu thụ, rồi xác nhận digest.

```powershell
Invoke-TnsBlackBox infer
```

Lượt inference gửi tuần tự direct JSON → direct SSE → Gateway JSON → Gateway SSE. Direct lỗi thì không mở Gateway inference. Client Gateway dùng Restricted TNS Key trong bộ nhớ của runner. Checkout, payment và canonical allowance không được tạo. Số POST đã ghi `Flushed` là số request Node xác nhận đã chuyển xuống transport hoặc đã có HTTP response. Khi intent có mà kết quả chưa ghi được, báo `gatewayUnconfirmed`. Các số này không xác minh supplier đã dừng xử lý hoặc supplier đã gửi bao nhiêu lượt upstream.

```powershell
$RunId = Read-Host 'Run ID printed by infer'
Get-Content -Raw -LiteralPath (Join-Path $Private "cockpit-black-box-report-$RunId.json") |
    ConvertFrom-Json | ConvertTo-Json -Depth 20
```

Mã thoát `0` tương ứng PASS, `2` tương ứng PARTIAL cho inference, `1` tương ứng lỗi hoặc phạm vi chưa dùng được. Đọc `direct`, `gateway.attempts` và `gateway.executionSnapshot` để xem ACK, model được yêu cầu và model quan sát được, JSON/SSE, attribution và Usage qua restart. Thiếu Usage giữ số token là `null`. Giữ ledger và receipt qua restart. Muốn thử lại sau khi đã tiêu thụ quyền, lấy phạm vi cấp quyền mới. [Chính sách đã duyệt](task-1.5.8-black-box-policy.md)

## Luồng hiện hành khi đã có bằng chứng đầy đủ

Dùng PowerShell tương tác, Node 24 và dependencies theo lockfile. Chọn một Cockpit test endpoint HTTPS có chứng chỉ hợp lệ và DNS chỉ trả địa chỉ public được policy chấp nhận. Xác minh Cockpit nhận Bearer key và có `POST <base URL>/responses`, JSON và SSE theo Responses, đúng model trong phản hồi, terminal và bộ đếm Usage hợp lệ. Nếu chỉ có địa chỉ LAN/HTTP hoặc protocol khác, dừng ở bước xác minh nguồn.

```powershell
Set-Location D:\cockpit-api-server
npm.cmd run build
$Private = & .\test\upstream-direct\private-store.ps1 -Mode Initialize
if ($LASTEXITCODE -ne 0) { throw 'Private store initialization failed' }
notepad.exe (Join-Path $Private 'cockpit.json')
```

Lưu JSON sau với dữ liệu đã xác minh. Giá trị minh họa phải được thay bằng dữ liệu của lần chạy. `version` có thể là `null` khi phiên bản chưa được công bố. Dùng authorization ref riêng cho một lần chạy và giữ nguyên ledger tại máy đó. Giá USD được ghi dạng chuỗi thập phân. Chỉ đặt `providerEnforced` thành `true` sau khi xác minh cơ chế chặn chi phí của provider cho đúng scope và cả bốn POST, kể cả độ trễ hoặc concurrent usage. Nếu chưa có bằng chứng, dừng tại đây.

```json
{
  "endpoint": "https://cockpit.example.test/v1",
  "model": "replace-with-verified-model",
  "protocol": "OPENAI_RESPONSES",
  "version": null,
  "providerOrigin": "replace-with-provider",
  "scopeType": "PROJECT",
  "account": "replace-with-account-id",
  "allowance": "replace-with-allowance-id",
  "authorizationRef": "replace-with-single-run-approval",
  "evidenceValidUntil": "<UTC ISO 8601 đến millisecond>",
  "costControlRef": "replace-with-enforced-cost-control",
  "costUpperBound": "0.01",
  "costCeiling": "0.02",
  "providerEnforced": false
}
```

Trong cùng kho ACL, lưu bốn tệp văn bản đã loại secret. Ghi nguồn bằng chứng, giá trị đã đối chiếu và thời hạn áp dụng.

- `cockpit-endpoint.txt` ghi HTTPS Base URL, phiên bản nếu có, Bearer, Responses JSON/SSE, model, terminal và Usage.
- `cockpit-authorization.txt` ghi quyền tích hợp test và scope của lần chạy.
- `cockpit-allowance.txt` ghi provider origin, account và định danh allowance thực tế, kèm cách xác minh.
- `cockpit-cost.txt` ghi trần USD do provider thực thi, phạm vi áp dụng, worst-case cho cả chuỗi và ảnh hưởng báo cáo chậm hoặc hoạt động đồng thời.

```powershell
& .\test\upstream-direct\private-store.ps1 -Mode Verify
node test/upstream-gateway/runner.cjs cockpit-preflight
```

Preflight kiểm cấu hình và sự hiện diện của các tệp ngoại tuyến. Owner đối chiếu nội dung với nguồn độc lập của mình. Plan đầu tiên có `discovery: NONE`. Nếu cần gọi model discovery để có bằng chứng, xin quyền riêng cho GET trước khi gọi và chỉ dùng endpoint discovery đã xác minh.

## Tạo plan và chạy một lần

Chạy khối sau chỉ khi Owner đã duyệt đầu vào và cho phép chuẩn bị phiên thực thi. Nhập fresh test key vào hộp nhập ẩn. Launcher tạo PostgreSQL tạm với các role giới hạn, dùng luồng Task G để cấp Entitlement, dedicated allocation và Restricted Key bằng **thanh toán giả lập**, rồi in plan với ID cụ thể và SHA-256. Tại terminal, kiểm tra toàn bộ plan trước khi gõ đúng `APPROVE <SHA-256>`. Câu trả lời khác, EOF, hủy, hết hạn hoặc authorization ref đã tiêu thụ đều từ chối chạy. Xác nhận terminal ghi nhận ý định của người vận hành máy.

```powershell
if (Test-Path Env:TEST_COCKPIT_API_KEY) { throw 'Use a clean PowerShell session' }
$secureKey = Read-Host 'Fresh Cockpit test application key' -AsSecureString
$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureKey)
try {
    $env:TEST_COCKPIT_API_KEY = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
    node test/upstream-gateway/runner.cjs cockpit-execute
    if ($LASTEXITCODE -ne 0) { throw 'Run stopped. Review the outcome before requesting a new authorization.' }
} finally {
    Remove-Item Env:TEST_COCKPIT_API_KEY -ErrorAction SilentlyContinue
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
    $secureKey.Dispose()
}
```

Plan giới hạn bốn POST, 32 output token/POST, 10 giây/POST, 30 giây cho direct và 60 giây cho chuỗi inference. Hai request direct phải xác nhận đúng model, nhận câu `SHOP_TNS_TEST_OK` và có Usage hợp lệ trước khi mở Gateway test. Gateway chỉ bind loopback. Nó cấp tối đa một slot JSON và một slot SSE cho đúng Restricted Key, source revision và allocation trong plan. POST inference gửi một lần cho mỗi slot. Kết quả không chắc chắn cần đối chiếu trước khi xin authorization mới.

## Đọc kết quả và dọn môi trường

Launcher in UUID của lượt chạy. Dùng UUID đó để mở báo cáo trong kho đã chuẩn bị ở bước đầu.

```powershell
$RunId = '<UUID từ kết quả của runner>'
Get-Content -Raw -LiteralPath (Join-Path $Private "cockpit-report-$RunId.json") |
    ConvertFrom-Json | ConvertTo-Json -Depth 20
```

Xem `direct`, `gateway.attempts` và `gateway.executionSnapshot` để kiểm model, JSON/SSE, trạng thái, Usage và các ID quy thuộc. `responseText` chỉ ghi câu kiểm thử đã khớp. `readbackAfterRestart=true` xác nhận Gateway đã đọc lại cùng Usage sau khi khởi động lại cả Gateway và PostgreSQL. Trường `delivery.classification` ghi rõ có quan sát được delta ở lần đọc HTTP trước terminal hay cả hai cùng xuất hiện trong một lần đọc. Usage do provider báo cáo độc lập và quyền thương mại vẫn `NOT_VERIFIED`.

Launcher đóng listener, pools và cluster tạm khi kết thúc. Nếu tiến trình bị kill, xác minh tiến trình PostgreSQL và đường dẫn thư mục của đúng lượt trước khi dọn. Giữ ledger qua restart và hết cửa sổ phê duyệt. Lưu hoặc xóa báo cáo và bằng chứng theo thời hạn đã duyệt.
