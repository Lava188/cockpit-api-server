# Hướng dẫn vận hành Shop TNS Admin

## Khởi động trên Windows

1. Mở Docker Desktop. Từ thư mục gốc chạy `docker version`. Phải thấy cả **Client** và **Server**. Nếu lệnh treo, nhấn Ctrl+C, chờ Docker Desktop báo engine đã sẵn sàng rồi thử lại. Nếu vẫn treo, khởi động lại Docker Desktop từ giao diện ứng dụng. Giữ nguyên container và volume.
2. Chạy `docker compose ps -a postgres`. Container hiện có là `cockpit-api-server-postgres-1` và volume là `cockpit-api-server_postgres_data`. Nếu container ở trạng thái **Exited**, chạy `docker compose start postgres`. Nếu không thấy container, kiểm tra Docker context và thư mục hiện tại trước khi tiếp tục.
3. Chạy PostgreSQL bằng một truy vấn SQL thật và kiểm tra migration đã áp dụng. TCP port mở chỉ cho biết có tiến trình đang lắng nghe.

```powershell
Set-Location D:\cockpit-api-server
docker version
docker compose ps -a postgres
$check = 'SELECT 1; SELECT version FROM public.schema_migrations ORDER BY version DESC LIMIT 1;'
$check | docker exec -i cockpit-api-server-postgres-1 sh -c 'exec psql -X -v ON_ERROR_STOP=1 -At -U ${POSTGRES_USER:?} -d shop_tns_staging'
if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL SQL readiness check failed' }
```

Staging hiện trả về `1` và `041_telegram_customer_identity.sql`. Các lần khởi động thông thường chỉ đọc checkpoint. Với cơ sở dữ liệu cũ hơn, xem quy trình nâng cấp theo checkpoint tương ứng. [Quy trình nâng cấp Task 2.6](task-2.6-system-simplification-ui-ux.md#owner-rollout-and-acceptance)

4. Mở PowerShell mới cho backend. Cài dependency khi checkout lần đầu hoặc lockfile thay đổi. Lệnh staging tự nạp cấu hình, build và khởi động backend với Gateway ở chế độ `off`:

```powershell
Set-Location D:\cockpit-api-server\backend
npm.cmd run start:staging
```

5. Mở PowerShell riêng cho Frontend, vào `D:\cockpit-api-server\frontend`, cài dependency khi cần rồi chạy `npm.cmd run dev`. Mở **http://127.0.0.1:5173/** và đăng nhập.
6. Kiểm tra `curl.exe -s -o NUL -w '%{http_code}' http://127.0.0.1:3000/health` cho **200**. Chạy cùng lệnh với `/ready` và xác nhận **503** ở chế độ bảo trì. Trong **Settings**, mong đợi **Gateway mode Off**, **Backend Ok**, **Database Ok**, **Readiness Unavailable**. Lỗi kết nối đến `/health` cho thấy cần kiểm tra tiến trình NestJS hoặc port 3000 trước.

## Task 3.1 — Telegram Bot trên staging

Khách truy cập có thể dùng menu tiếng Việt, hướng dẫn và thông tin hỗ trợ trong chat riêng mà không cần đăng ký Customer. Bot đọc liên kết hiện có để chặn tài khoản đã bị vô hiệu hóa. Admin vẫn có thể tạo Customer và cấp gói tặng. Sau này, luồng thanh toán sẽ tìm hoặc tạo Customer sau khi xác minh thanh toán thành công.

Chạy một Backend cho mỗi token. Nếu bot đã có webhook, Backend báo trạng thái và giữ nguyên webhook. Dùng bot thử nghiệm riêng do Owner quản lý. Khi cần tạo bot, gửi `/newbot` và giữ token riêng tư. [@BotFather](https://t.me/BotFather)

### Nâng cấp cơ sở dữ liệu staging còn thiếu migration 041

Owner đã áp dụng 041 trên staging hiện tại. Với bản sửa vòng đời Customer, chuyển thẳng đến phần khởi động và kiểm tra. Quy trình dưới đây dành cho cơ sở dữ liệu staging chưa có 041.

1. Dừng Backend và worker, giữ container và volume PostgreSQL hiện có. Tạo bản sao lưu ngoài repository, kiểm tra danh sách mục trong bản dump và xác minh khôi phục bằng cơ sở dữ liệu dùng một lần theo quy trình hiện có. Dùng tên `shop_tns_staging-before-041-$(Get-Date -Format yyyyMMdd-HHmmss).dump`. [Quy trình sao lưu và kiểm tra](task-2.3-source-inventory-model-discovery.md#owner-acceptance)
2. Trong PowerShell dành riêng cho migration, nạp quyền migration từ thư mục gốc. Xóa giá trị migration URL được thừa kế trước khi nạp để phát hiện cấu hình thiếu.

```powershell
Set-Location D:\cockpit-api-server
$loader = Join-Path $env:LOCALAPPDATA 'ShopTNS-Staging\load-env.ps1'
Remove-Item Env:DATABASE_DIRECT_URL -ErrorAction SilentlyContinue
. $loader -Migration | Out-Null
if (-not $env:DATABASE_DIRECT_URL) { throw 'Local staging migration authority is unavailable' }
$env:TELEGRAM_BOT_ENABLED = 'false'
$env:GATEWAY_EXECUTION_MODE = 'off'
Set-Location backend
npm.cmd ci --ignore-scripts
if ($LASTEXITCODE -ne 0) { throw 'Dependency install failed' }
```

3. Kiểm tra ba URL trong phiên PowerShell và xác nhận database, role và port bằng truy vấn SQL chỉ đọc. Dừng khi có lỗi. File `.env.admin` lịch sử có thể trỏ tới Neon. Cả bước kiểm tra và lệnh migration bên dưới chạy trực tiếp bằng cấu hình staging đã nạp, không nạp file đó.

```powershell
@'
import { Client } from 'pg'

const roles = { DATABASE_URL: 'gateway_runtime', ADMIN_DATABASE_URL: 'source_admin', DATABASE_DIRECT_URL: 'shop_tns_owner' }
for (const [name, role] of Object.entries(roles)) {
  try {
    const url = new URL(process.env[name])
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.hostname !== '127.0.0.1' ||
        (url.port || '5432') !== '5432' || url.pathname !== '/shop_tns_staging' ||
        decodeURIComponent(url.username) !== role || url.search || url.hash) throw new Error()
    const client = new Client({ connectionString: url.href, connectionTimeoutMillis: 5000, statement_timeout: 5000 })
    try {
      await client.connect()
      const { rows: [target] } = await client.query(
        'SELECT current_database() AS db, current_user AS role, inet_server_port() AS port')
      if (target.db !== 'shop_tns_staging' || target.role !== role || target.port !== 5432) throw new Error()
    } finally {
      await client.end()
    }
  } catch {
    console.error(`Unexpected local staging connection for ${name}`)
    process.exitCode = 1
    break
  }
}
'@ | node --input-type=module -
if ($LASTEXITCODE -ne 0) { throw 'Check the private staging database configuration' }
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Backend build failed' }
node dist/cli.js migrate
if ($LASTEXITCODE -ne 0) { throw 'Migration failed' }
$check = "SELECT version FROM public.schema_migrations WHERE version='041_telegram_customer_identity.sql';"
$version = $check | docker exec -i cockpit-api-server-postgres-1 sh -c 'exec psql -X -v ON_ERROR_STOP=1 -At -U ${POSTGRES_USER:?} -d shop_tns_staging'
if ($LASTEXITCODE -ne 0 -or $version -ne '041_telegram_customer_identity.sql') { throw 'Staging migration 041 was not confirmed' }
```

4. Đóng PowerShell dùng cho migration. Mở PowerShell mới và nạp lại cấu hình runtime giới hạn theo phần bên dưới.

### Khởi động lại và kiểm tra

1. Dừng Backend cũ bằng Ctrl+C và giữ PostgreSQL đang chạy. Trong PowerShell dùng cho runtime, nạp cấu hình thường từ thư mục gốc. Cài lại dependency bằng `npm.cmd ci --ignore-scripts` trong `backend` nếu chưa cài hoặc lockfile đã thay đổi.

```powershell
Set-Location D:\cockpit-api-server
$loader = Join-Path $env:LOCALAPPDATA 'ShopTNS-Staging\load-env.ps1'
Remove-Item Env:DATABASE_DIRECT_URL -ErrorAction SilentlyContinue
. $loader | Out-Null
if ($env:DATABASE_DIRECT_URL) { throw 'Use the restricted staging runtime environment' }
$env:HOST = '127.0.0.1'
$env:PORT = '3000'
$env:GATEWAY_EXECUTION_MODE = 'off'
Set-Location backend
```

2. Nhập token qua dấu nhắc ẩn. Có thể đặt `TELEGRAM_BOT_SUPPORT_CONTACT` bằng thông tin liên hệ đã được duyệt. Giữ token trong phiên PowerShell và tiến trình Backend.

```powershell
$env:TELEGRAM_BOT_TOKEN = [System.Net.NetworkCredential]::new('', (Read-Host 'BotFather token' -AsSecureString)).Password
```

Nếu terminal không dán được vào dấu nhắc ẩn, hủy dấu nhắc bằng Ctrl+C. Tắt lịch sử và đồng bộ clipboard của Windows trước khi sao chép token từ BotFather. Đọc token trực tiếp từ clipboard vào biến môi trường rồi xóa nội dung clipboard. Không dán token vào dòng lệnh.

```powershell
try { $env:TELEGRAM_BOT_TOKEN = (Get-Clipboard -Raw).Trim() }
finally { Set-Clipboard -Value '' }
```

3. Bật bot và build lại Backend.

```powershell
$env:TELEGRAM_BOT_ENABLED = 'true'
npm.cmd run start:dev
```

4. Khi thấy `Telegram long polling started.`, ghi lại hai số đếm bằng lệnh dưới đây trong PowerShell riêng.

```powershell
$check = 'SELECT (SELECT count(*) FROM public.clients), (SELECT count(*) FROM public.telegram_customer_identities);'
$check | docker exec -i cockpit-api-server-postgres-1 sh -c 'exec psql -X -v ON_ERROR_STOP=1 -At -U ${POSTGRES_USER:?} -d shop_tns_staging'
if ($LASTEXITCODE -ne 0) { throw 'Staging count check failed' }
```

5. Từ tài khoản Telegram thử nghiệm chưa từng dùng bot, gửi `/start` trong chat riêng. Tin chào và năm nút phải hiện bằng tiếng Việt, không có dòng mã nhận diện. Gửi lại `/start`, thử `/menu`, `/help`, các nút và **Về menu chính**. Danh mục, gói và đơn hàng vẫn hiện thông báo chưa có trên bot. Chạy lại lệnh đếm khi không có thao tác tạo Customer song song. Hai số đếm phải giữ nguyên.
6. Nếu có sẵn một tài khoản thử nghiệm đã liên kết và bị vô hiệu hóa, xác nhận `/start` và nút từ menu cũ đều báo tài khoản đã bị vô hiệu hóa. Xác nhận **Settings** hiển thị **Gateway mode Off**. Khi hoàn tất, dừng Backend rồi chạy `Remove-Item Env:TELEGRAM_BOT_TOKEN` và đặt `$env:TELEGRAM_BOT_ENABLED = 'false'` trong PowerShell đã nhập token.

## Ứng dụng Shop TNS Admin Desktop

Owner đã xác nhận đăng nhập trên ứng dụng Windows x64 với staging, mở được **Overview** và **Settings**, và kiểm tra kết nối cục bộ khi Gateway ở chế độ **Off**. Bản cài cập nhật sửa cách xuống dòng của nhãn và giá trị trong các thẻ **Settings**. Việc chạy bản đã cài khi tắt Vite, yêu cầu đăng nhập lại sau khi khởi động và gỡ cài đặt đầy đủ vẫn chờ kiểm tra riêng. [Bằng chứng nghiệm thu và bản cài cập nhật](task-2.7-desktop-application.md)

1. Cài bản Windows x64 do Owner kiểm tra, sau đó mở **Shop TNS Admin** từ Start menu. Windows có thể hiện cảnh báo tin cậy với gói thử nghiệm chưa ký. [Yêu cầu cài đặt và quy trình nghiệm thu](task-2.7-desktop-application.md)
2. Với staging, giữ Docker/PostgreSQL và NestJS hoạt động theo bước 1–4 ở trên. Bản Desktop đã cài mở trực tiếp và không cần Vite hoặc Node.js trên máy khách. Khi phát triển bằng `npm.cmd run tauri dev`, Tauri tự chạy Vite trên cổng 5173.
3. Ở màn hình đăng nhập chọn **Change server connection → Local development** và dùng `http://127.0.0.1:3000`. Sau khi VPS được triển khai và duyệt, chọn **Remote server** và nhập origin HTTPS có chứng chỉ hợp lệ. Chọn **Test connection**, rồi **Save and sign in**. Đổi server sẽ kết thúc phiên cục bộ và mở lại màn hình đăng nhập.
4. Nếu mất kết nối, kiểm tra địa chỉ và Backend rồi chọn **Retry connection check**. Nếu Backend truy cập được nhưng Gateway chưa sẵn sàng, vẫn có thể đăng nhập Admin. Xem trạng thái Gateway và PostgreSQL riêng trong **Settings**. Nếu mất phản hồi khi đang ghi dữ liệu, xác minh kết quả hoặc retry cùng operation theo hướng dẫn nghiệp vụ bên dưới.
5. Đăng nhập lại sau khi ứng dụng đóng hoặc tải lại. Desktop chỉ lưu origin Backend. Mật khẩu, token và key cấp một lần không được lưu trong cấu hình. Giá trị mà người vận hành chủ động sao chép nằm trong clipboard của hệ điều hành.

## Catalog

1. Trong **Categories**, chọn **Create category** và nhập tên. Tạo **Product** dưới Category tương ứng.
2. Trong Product, mở **Service Tiers** và tạo Tier. Chỉ khai báo capability, allowance reference hoặc reset policy nếu gói thực sự yêu cầu chúng.
3. Mở **Plans**, chọn Tier, nhập tên và thời hạn. Nếu cần công bố ngay, giữ tùy chọn xuất bản đầu tiên và nhập giá XTR. Kiểm tra Version được tạo và trạng thái **Published**.
4. Khi kết quả lưu chưa rõ, dùng kiểm tra lịch sử Plan hoặc Version trong cùng cửa sổ trước khi thử lại. Mỗi Subscription tiếp tục dùng đúng Version đã cấp. Thay đổi hoặc retire Version ảnh hưởng đến cấp mới.

## Source Inventory và điều kiện thương mại

- Chọn **Import Source**. Nhập tên, loại **Manual** hoặc **Externally purchased**, Category, Product, Tier, Base URL và upstream API key. Với Source mua ngoài, thêm **Supplier reference** khi có. Chọn model được báo về nếu hệ thống yêu cầu.
- **Validate & Save Source** gọi model discovery và chạy một phép thử Responses ngắn, có thể tiêu hao allowance upstream. Chỉ thực hiện với credential và endpoint đã được phép. **Models** lưu danh sách quan sát gắn với revision hiện tại. **Fetch Models** là thao tác chủ động có gọi upstream.
- Đọc **Eligibility & history** và dùng **Check a plan version**. Một Source có thể đã qua phép thử kỹ thuật nhưng vẫn thiếu danh tính canonical, độc lập allowance, profile cho Version, quyền sử dụng thương mại, bằng chứng giao thức hoặc thời hạn đã xác minh. Nếu hai key dùng chung allowance, chỉ có một đơn vị có thể phân bổ.
- Xem **Allocation** để đọc assignment, trạng thái claim và hợp đồng ban đầu. Source đã cấp không quay lại kho sau hết hạn hoặc revoke. Tín hiệu 429, timeout hoặc quota cần xem xét bằng chứng. Hệ thống giữ Source đã gán.
- Dùng **Disable Source** khi cần ngừng truy cập. Dùng **Revalidate & Enable** khi nút được phép và endpoint đã sẵn sàng. Quy tắc sửa credential, sửa Base URL và xóa Source có lịch sử vẫn được kiểm tra phía server.

## Customers, Grant Subscription và API Keys

1. Trong **Customers**, tạo tài khoản bằng tên. Mở hồ sơ đúng khách, xác nhận đang **Active** rồi vào **Subscriptions → Grant subscription**.
2. Chọn **Category**, **Product**, **Service tier** và **Plan**. Kiểm tra Version đã công bố, thời hạn và giá danh mục. Giữ mặc định **Select an eligible Source automatically** hoặc chọn **Select a Source manually**. Tìm theo tên trong **Eligible Source** và dùng **Previous Sources** hoặc **Next Sources** nếu cần. Source tự sở hữu hiện trước Source mua ngoài. Phần **Selected Source** hiển thị nguồn gốc và thời hạn đã xác minh. Nếu Source vừa được cấp hoặc giữ chỗ ở thao tác khác, dashboard làm mới danh sách để chọn lại. Nhập **Grant reason**, ví dụ dùng thử hoặc quà tặng. Không nhập credential vào lý do.
3. Chọn **Review grant**, xem tên khách, gói, Version, thời hạn và chiến lược Source, rồi chọn **Issue subscription**. Hoạt động này tạo gói **Complimentary grant** với Source riêng, thời hạn bắt đầu khi cấp thành công và không ghi thanh toán. Khi Gateway ở chế độ **Off** hoặc **Internal**, gói vẫn bắt đầu tính thời hạn khi cấp nhưng quyền truy cập của khách cần chế độ **Commercial**. **Internal acceptance** vẫn dùng quy trình được Owner ủy quyền riêng. **Paid fulfillment** dựa trên thanh toán đã xác minh.
4. Nếu kết quả chưa rõ, trong cùng cửa sổ chọn **Retry same operation**. Nếu grant đã lưu mà key chưa nhận được, mở Subscription và theo liên kết **Restricted package key** để kiểm tra hoặc reissue. Sau khi đã đóng cửa sổ, kiểm tra Subscription và Audit Logs trước khi tạo grant khác.
5. Sao chép **Restricted API Key** trong cửa sổ thành công và chuyển cho khách qua kênh riêng được duyệt. Đóng cửa sổ sẽ xóa giá trị plaintext khỏi giao diện. Nếu **Gateway Base URL** báo **Unavailable**, lấy địa chỉ đã được Owner xác nhận theo cấu hình triển khai. Trong AI agent tương thích Responses, đặt Gateway Base URL và key TNS cho đúng gói.
6. Trong **API Keys**, chọn đúng key để revoke hoặc reissue nếu thao tác khả dụng. Revoke key khác với revoke Subscription. Trong **Subscriptions**, kiểm tra **Starts**, **Valid until**, trạng thái và **Dedicated Source and delivery** trước khi thay đổi. Một khách có thể có nhiều gói và key độc lập.

### Đọc trạng thái và quyền truy cập

- **Status** của Customer thể hiện tài khoản đang bật hay tắt. Tắt tài khoản chặn truy cập. Bật lại chỉ cho phép các quyền vẫn còn hợp lệ.
- API Key ưu tiên **Revoked**, rồi **Expired**, **Disabled** và **Active**. Subscription ưu tiên **Revoked**, rồi **Expired**, **Pending activation** và **Active**. Key đang **Active** vẫn có thể bị chặn vì Customer, Subscription, Source hoặc chế độ Gateway.
- **Effective access** cho biết điều kiện hiện tại đang chặn truy cập hoặc quyền còn phụ thuộc vào request. Với Universal Key, một Subscription hợp lệ có thể được chọn theo cấu hình định tuyến. Màn hình Subscription đánh giá qua package key mới nhất. Kết quả **Conditional** còn phụ thuộc vào model, request và phản hồi upstream.
- **Disable Customer**, **Revoke API key**, **Revoke subscription** và **Disable Source** thay đổi thực thể được chọn. Allocation đã **Fulfilled** tiếp tục hiển thị trong lịch sử ngay cả khi Key hoặc Subscription đã bị thu hồi. Source vẫn gắn với allowance đã cấp.
- **Restore allocated Source** xuất hiện khi Source thương mại đã tắt có đủ điều kiện sơ bộ để trở lại allocation cũ. Backend kiểm tra endpoint đã duyệt, credential revision, gói và package key đang hợp lệ trong giao dịch rồi mới bật lại Source. Gateway kiểm tra kết nối khi khách thực hiện request. Source có lịch sử internal acceptance được bảo vệ và giữ trạng thái hiện tại. Xóa vĩnh viễn chỉ áp dụng cho Source đủ điều kiện xóa theo kiểm tra lịch sử của backend.

## Orders, Usage, Source Health, Audit và Settings

- **Orders & Payments** tách payment, fulfillment và assignment. **Complimentary grant** có allocation nhưng không có payment fact. **Verified paid revenue** chỉ tính payment fact đã xác minh, đủ điều kiện.
- **Usage & Executions** dùng ngày tại **Asia/Ho_Chi_Minh**. Chọn khoảng ngày và lọc theo Customer, Category, Product, Tier, Source, Subscription, API key, protocol, model hoặc activity scope. **Execution History** giữ bộ lọc khi chuyển tab và mở detail. **Reset filters** trả lại khoảng mặc định. **Filter by exact ID** dành cho đối chiếu.
- Trong **Execution detail**, kiểm tra trạng thái, Usage evidence, mốc thời gian và các liên kết quan hệ. Dùng nút **Copy** cạnh ID khi cần so sánh. Token **0** là kết quả đo được. **Unavailable** hoặc khoảng trống trên biểu đồ là thiếu bằng chứng.
- Trong **Source Inventory → Health**, kiểm tra quan sát gần nhất, thời điểm và supplier signal. **Stale** nghĩa là bằng chứng đã cũ. Không suy ra tình trạng live từ quan sát lịch sử.
- **Audit Logs** lọc theo tên actor và entity thường dùng. **Advanced filters** cho phép tìm entity theo đúng ID hoặc kiểu tùy trường hợp. Dùng **Settings** để đọc chế độ Gateway, trạng thái Backend và PostgreSQL, timezone và giới hạn kỹ thuật đang áp dụng.

## Xử lý sự cố thường gặp

| Hiện tượng | Cách kiểm tra |
| --- | --- |
| Docker Desktop mở nhưng CLI treo | Kiểm tra Server bằng `docker version`. Chờ engine hoặc khởi động lại ứng dụng. Sau đó xác nhận container cũ và truy vấn SQL. |
| SQL chạy nhưng Backend không lên | Kiểm tra checkpoint, bộ quyền tương ứng, loader ở đúng thư mục và port 3000. Không hiển thị chuỗi kết nối hoặc nội dung loader. |
| Gateway **Off**, `/ready` 503 | Đây là trạng thái bảo trì khi `/health` vẫn trả 200. Dashboard tiếp tục dùng Admin API. |
| Grant không có Source | Kiểm tra **Eligibility & history** cho đúng Version. Tìm claim của allowance, bằng chứng đã hết hạn hoặc chưa được duyệt, và trạng thái Source. |
| Import yêu cầu chọn model | Chọn model được upstream trả về, rồi chạy **Validate & Save Source**. Nếu bị từ chối, xem Base URL, quyền của key và lỗi hiển thị. |
| Danh sách model của khách hết hạn | Đọc trạng thái **Models** và revision. Khi được phép, refresh thủ công. Việc quan sát cũ ảnh hưởng danh sách model của inherited package. Quyền thực thi vẫn qua các kiểm tra Source và Gateway độc lập. |
| Mất kết quả grant hoặc key | Retry cùng operation trong cửa sổ hiện tại, hoặc kiểm tra Subscription, Allocation và Audit Logs trước khi reissue key. |
| Bảng trống hoặc truy vấn thất bại | Kiểm tra bộ lọc, timezone và range. Dùng **Refresh** khi có lỗi tải và đối chiếu Settings nếu nhiều trang cùng lỗi. |
