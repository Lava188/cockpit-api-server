> Current checkout path update (Task 2.1 closeout): run backend npm/node/scripts/deploy commands from `D:\cockpit-api-server\backend`. Load `%LOCALAPPDATA%\ShopTNS-Staging\load-env.ps1` while at the repository root, then change to `backend`. Compose and real `.env`/`.env.admin` remain at the root. See root README for current startup; existing staging needs no migration or grants rerun for the directory move. Historical acceptance evidence below is unchanged.

﻿# Task 1.6 · Nghiệm thu Native Codex trên Windows

## Pha A · Hợp đồng đã quan sát tại máy này

- Codex CLI **0.169.0**, executable **C:\Users\Windows\AppData\Local\Programs\OpenAI\Codex\bin\codex.exe**. Node **24.22.0**. Launcher dùng Codex home tạm và sandbox Windows MXC với giới hạn đọc/ghi theo thư mục, đồng thời kiểm tra sandbox trước khi hiện plan. Đọc [CLI v0.169.0](https://github.com/openai/codex/releases/tag/rust-v0.169.0), [cấu hình Codex](https://learn.chatgpt.com/docs/config-file/config-reference), [permission profiles](https://learn.chatgpt.com/codex/permissions) và [Windows MXC](https://learn.chatgpt.com/docs/windows/windows-sandbox).
- Cấu hình model rõ ràng bằng **gpt-6.2-sol**. Đây cũng là ID ánh xạ upstream. Codex gửi HTTP POST tới **/v1/responses** với Bearer TNS key và đọc SSE. Probe native đầu tiên gửi khoảng 41 KB, có input dạng item, function tools, tool choice, reasoning, store=false, include, prompt cache key và client metadata. Codex không gọi GET models trong các lượt đã thử. Bản cài hiện dùng metadata model dự phòng cho ID này.
- Codex thực thi tool trên máy Windows rồi gửi lại lịch sử, function call, cùng function_call_output và call_id tương ứng. Gateway giữ nguyên arguments delta/done, output items và các trường history được hỗ trợ. JSON phải có stream=true và store=false. previous_response_id và conversation bị từ chối. Workflow đã thử đi qua HTTP SSE với context do client quản lý. WebSocket, compaction và các tool hosted nằm ngoài phạm vi.
- Supplier đã trả đúng model và Usage qua JSON/SSE cho checkpoint 1.5.8. Kho Cockpit được Owner nêu có route Responses tại phiên bản tham chiếu. Khả năng chấp nhận các trường Codex, tool calls và Usage của triển khai supplier thật thuộc Pha B. [Kết quả 1.5.8](task-1.5.8-real-isolated-acceptance.md) · [Cockpit handoff tại commit tham chiếu](https://github.com/jlcodes99/cockpit-tools/blob/247e22e0b5d8f49ba74ff9b88573fd56182701bd/docs/CODEX_API_SERVICE_HANDOFF.md)

## Pha B · Chuẩn bị quyền và chạy một phiên thật

Dùng PowerShell tương tác, Node 24, dependencies theo lockfile, Codex CLI 0.169.0 và Windows hỗ trợ MXC. Launcher dùng PostgreSQL embedded trên loopback. Mở sẵn workspace D:\Shop_TNS_Agent_Test để theo dõi diff. Workspace lúc bắt đầu chỉ có calculator.js, calculator.test.js và README.md của bài test.

```powershell
Set-Location D:\cockpit-api-server\backend
codex --version
node --version
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Build failed' }
$Private = powershell.exe -NoProfile -File .\test\upstream-direct\private-store.ps1 -Mode Initialize
if ($LASTEXITCODE -ne 0) { throw 'Private store initialization failed' }
notepad.exe (Join-Path $Private 'cockpit-black-box.json')
```

Giữ cấu hình supplier 1.5.8 nếu đã có cùng endpoint và model. Nếu tạo mới, lưu cấu hình sau. Launcher dùng ID đã có bằng chứng 1.5.8 và giới hạn supplier GET bằng 0, bất kể lựa chọn discovery cũ.

```json
{ "baseUrl": "https://api.banvekt.com/v1", "model": "gpt-6.2-sol", "discovery": false }
```

Owner chuẩn bị phạm vi cấp quyền riêng cho Native Agent. Luôn đối chiếu credential, endpoint, model và quyền sử dụng với tài liệu của supplier. Lưu tham chiếu và mô tả quyền trong native-agent-permission.txt. Scope JSON cần authorizationRef mới, thời hạn UTC còn đủ cho phiên 15 phút, maxGets 0, maxPosts 16 và acceptUnknownCost true sau khi Owner chấp nhận billing UNKNOWN.

```powershell
notepad.exe (Join-Path $Private 'native-agent-authorization.json')
notepad.exe (Join-Path $Private 'native-agent-permission.txt')
```

```json
{
  "authorizationRef": "native-agent-owner-002",
  "validUntil": "YYYY-MM-DDTHH:mm:ss.sssZ",
  "maxGets": 0,
  "maxPosts": 16,
  "acceptUnknownCost": true
}
```

| Phạm vi hiển thị trong plan | Giá trị |
| --- | --- |
| Supplier | POST https://api.banvekt.com/v1/responses, model gpt-6.2-sol, tối đa 16 POST, 0 GET, 0 POST trực tiếp |
| Gateway | Loopback port động, Base URL kết thúc bằng /v1, POST /v1/responses và GET /api/usage |
| Mỗi request | 256 KiB JSON, 2 MiB upstream body, tối đa yêu cầu 4.096 output token, 120 giây |
| Phiên | Tối đa 15 phút từ lúc duyệt, một inference đang xử lý, budget tính cả các lượt đã admit |
| Tool | Windows MXC, workspace calculator duy nhất, không có command networking hoặc escalations |
| Chi phí | UNKNOWN. Request count, deadline và requested output cap chỉ giới hạn kỹ thuật |

Chạy launcher. Nhập supplier key bằng prompt ẩn. Xem plan trên chính terminal và duyệt đúng **APPROVE <SHA-256>** trong cửa sổ hiển thị. Sau duyệt, launcher cấp TNS key tạm vào môi trường của tiến trình Codex và mở CLI tương tác trong đúng workspace. Dữ liệu supplier được giữ trong Gateway và credential được mã hóa trong PostgreSQL. Các tool con nhận PATH giới hạn và không nhận TNS key.

```powershell
.\scripts\native-agent-windows.ps1
```

Launcher thực thi tương đương lệnh dưới đây trong môi trường có CODEX_HOME tạm và SHOP_TNS_API_KEY do launcher cấp. Config sau là phần kết nối của profile do launcher sinh. Profile đầy đủ còn cấu hình MXC, đường dẫn workspace/Node được phép, shell environment và tắt web search, plugins, apps, agents.

```powershell
codex --strict-config --cd D:\Shop_TNS_Agent_Test
```

```toml
model = "gpt-6.2-sol"
model_provider = "shop-tns"
approval_policy = "never"
web_search = "disabled"

[model_providers.shop-tns]
name = "Shop TNS"
base_url = "http://127.0.0.1:PORT/v1"
env_key = "SHOP_TNS_API_KEY"
requires_openai_auth = false
wire_api = "responses"
supports_websockets = false
request_max_retries = 0
stream_max_retries = 0
stream_idle_timeout_ms = 125000
```

### Prompt chính

> Chỉ làm việc trong workspace calculator hiện tại. Đọc ba tệp đang có. Thêm hàm divide, báo RangeError khi chia cho 0, thêm test cho phép chia có kết quả nguyên, phân số và trường hợp chia cho 0. Chạy node --test trong terminal, sửa lỗi nếu có, cập nhật README và tóm tắt thay đổi cùng kết quả test.

### Prompt tiếp theo trong cùng phiên

> Với hàm vừa thêm, bổ sung kiểm tra để từ chối toán hạng không phải số hữu hạn bằng TypeError. Thêm test, chạy lại bộ test và giải thích khác biệt giữa hai trường hợp lỗi.

Quan sát CLI đọc tệp, nhận tool call từ SSE, thực thi lệnh, sửa code, chạy test rồi trả lời. Kiểm tra README và diff ở workspace, xác nhận command exit code 0. Lượt sau cần dùng lại ngữ cảnh divide của lượt trước. Thoát bằng /exit sau khi hoàn thành để launcher thu hồi key, đóng Gateway, xóa Codex home và dọn PostgreSQL tạm. Ctrl+C tại launcher hoặc hết hạn sẽ hủy phiên. Giữ thư mục calculator để Owner đối chiếu thay đổi. Có thể xác nhận lại từ Windows.

```powershell
node --test D:\Shop_TNS_Agent_Test\calculator.test.js
```

Terminal hiển thị số lượt admit, flush, chưa xác nhận và Usage hợp lệ khi kết thúc. Chi tiết nằm trong native-agent-summary-<runId>.json tại $Private. Xem request ID, customer, key ID, entitlement, allocation, Source, credential revision, public/mapped/reported model, SSE, HTTP status, latency, timestamp và Usage state. Ba số token được lấy từ supplier khi state là valid. Usage thiếu hoặc không hợp lệ có giá trị null. Request có dispatch intent mà thiếu xác nhận flush là chưa xác định.

## Xử lý sự cố

- **NATIVE_AGENT_MXC_PREFLIGHT_FAILED**. Xác nhận đúng CLI, PowerShell và Windows MXC, sau đó thử lại với workspace gốc. Preflight kiểm tra chạy Node, ghi trong workspace, chặn đọc repo/kho riêng và lọc key khỏi shell. Profile đặt NODE_OPTIONS cho NVM vì Node mặc định truy cập metadata ở gốc ổ đĩa trong khi MXC chỉ cấp workspace.
- **NATIVE_AGENT_AUTHORIZATION_INVALID / CONSUMED**. Kiểm tra hai tài liệu trong private store. Nếu đã duyệt một lượt, lần chạy khác cần scope và authorizationRef mới. Lượt đã duyệt được tính là đã dùng ngay cả khi Codex chưa khởi động.
- **400/429 từ supplier**. Xem upstream HTTP status và protocol_issue. Nếu supplier từ chối max_output_tokens, thoát Codex để kết thúc scope hiện tại. Thay đổi contract hoặc giới hạn cần lượt duyệt riêng. Nếu có rate limit/quota, xem lỗi Codex và Usage của Source hiện tại.
- **403 từ test Gateway**. Kiểm tra thời hạn, giới hạn 16 lượt, replays, concurrency và revision của Source. Khi ordinary Gateway trả 503 sau xác thực, đó là trạng thái maintenance đã xác nhận.
- **Pha B đạt** khi Owner đã quan sát một session thật với SSE, tool execution, sửa tệp, test pass, follow-up đúng ngữ cảnh, Usage về đúng allocation và thu hồi phiên thành công.

## F01 · Retest của Owner

Marker `native-agent-owner-001` đã được dùng trong phiên trước. Dùng `native-agent-owner-002` nếu Owner xác nhận quyền supplier hiện tại vẫn áp dụng cho endpoint/model và chấp nhận billing UNKNOWN cho phiên mới. Giữ nguyên marker, ledgers và bằng chứng quyền hiện có. Cấu hình `cockpit-black-box.json` hiện có đã khớp endpoint và model. Cập nhật duy nhất scope đang hoạt động sau khi sao lưu scope 001 trong private store.

```powershell
$ErrorActionPreference = 'Stop'
Set-Location D:\cockpit-api-server\backend
codex.exe --version
node.exe --version
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Build failed' }
node.exe --test D:\Shop_TNS_Agent_Test\calculator.test.js
if ($LASTEXITCODE -ne 0) { throw 'Calculator test failed' }
$Private = powershell.exe -NoProfile -File .\test\upstream-direct\private-store.ps1 -Mode Verify
if ($LASTEXITCODE -ne 0) { throw 'Private store verification failed' }
$OldMarker = Join-Path $Private 'native-agent-consumed-native-agent-owner-001.json'
$NewMarker = Join-Path $Private 'native-agent-consumed-native-agent-owner-002.json'
if (!(Test-Path -LiteralPath $OldMarker) -or (Test-Path -LiteralPath $NewMarker)) {
    throw 'Unexpected authorization markers'
}
$Scope = Join-Path $Private 'native-agent-authorization.json'
$Active = Get-Content -Raw -LiteralPath $Scope | ConvertFrom-Json
if ($Active.authorizationRef -ne 'native-agent-owner-001') { throw 'Unexpected active scope' }
$Backup = Join-Path $Private 'native-agent-authorization-native-agent-owner-001.json'
if (Test-Path -LiteralPath $Backup) {
    if ((Get-FileHash -LiteralPath $Backup).Hash -ne (Get-FileHash -LiteralPath $Scope).Hash) {
        throw 'Existing scope backup differs'
    }
} else {
    [IO.File]::Copy($Scope, $Backup, $false)
}
```

Sau khi xác nhận quyền supplier và chấp nhận chi phí chưa biết, cập nhật scope và mở phiên. Thời hạn UTC dưới đây cho phép chuẩn bị plan trong 45 phút và vẫn dành đủ 15 phút cho phiên.

```powershell
$ValidUntil = [DateTime]::UtcNow.AddHours(1).ToString("yyyy-MM-ddTHH:mm:ss.fff'Z'", [Globalization.CultureInfo]::InvariantCulture)
$NewScope = [ordered]@{
    authorizationRef = 'native-agent-owner-002'
    validUntil = $ValidUntil
    maxGets = 0
    maxPosts = 16
    acceptUnknownCost = $true
} | ConvertTo-Json
[IO.File]::WriteAllText($Scope, $NewScope, [Text.UTF8Encoding]::new($false))
.\scripts\native-agent-windows.ps1
```

Nhập supplier key qua prompt ẩn. Đối chiếu plan với bảng giới hạn ở trên và nhập `APPROVE <SHA-256>` của phiên mới. Chạy hai prompt ở trên trong cùng phiên, sau đó dùng `/exit` và kiểm tra summary. Launcher kiểm tra ba tệp workspace, MXC, quyền đọc/ghi và môi trường tool trước khi hiển thị plan. Nếu phiên đã duyệt kết thúc sớm, tham chiếu authorization của phiên đó đã được dùng.

Lỗi cấu trúc từ Gateway trả `native_agent_protocol_rejected`. `param` chỉ đến vị trí như `tools[7].tools[0].parameters` và `tool_type` chỉ chứa loại đã biết. Giới hạn token, concurrency và số POST trả `native_agent_session_limit`. Request quá 256 KiB bị trả HTTP 413. HTTP 401 và 403 vẫn áp dụng cho lỗi xác thực và từ chối quyền. Lỗi HTTP từ supplier và lỗi SSE có thể đối chiếu qua `X-Request-Id` và các trường `upstream_http_status`, `protocol_issue` trong Usage.

Codex tương tác có thể gửi thêm một POST tạo tiêu đề phiên với `text.format.type=json_schema`. Profile cô lập vẫn chỉ hỗ trợ định dạng đầu ra văn bản thuần. POST tạo tiêu đề trả lỗi tương thích tại `text.format` trước admission, còn lượt coding và follow-up tiếp tục.

## F01 · Kiểm tra tương tác với upstream kiểm soát

Test sau chạy đúng lệnh Codex tương tác của launcher qua Windows pseudo console. Nó dùng Gateway trên loopback, upstream trong fixture và workspace calculator hiện có. Test này không cần private store hoặc supplier key.

```powershell
Set-Location D:\cockpit-api-server\backend
$env:SHOP_TNS_TEST_CODEX = (Get-Command codex.exe -CommandType Application | Select-Object -First 1).Source
$env:SHOP_TNS_TEST_TTY_PYTHON = (Get-Command python.exe -CommandType Application | Select-Object -First 1).Source
$PtyPackages = Join-Path $env:TEMP 'shop-tns-f01-pywinpty'
& $env:SHOP_TNS_TEST_TTY_PYTHON -m pip install --target $PtyPackages 'pywinpty==3.1.2'
if ($LASTEXITCODE -ne 0) { throw 'PTY dependency installation failed' }
$env:PYTHONPATH = $PtyPackages
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Build failed' }
node.exe --test test/native-agent-session.test.cjs
```

