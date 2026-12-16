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

Staging được ghi nhận lần cuối ở `041_telegram_customer_identity.sql`. Đọc checkpoint hiện tại từ truy vấn trước khi nâng cấp. Các lần khởi động thông thường chỉ đọc checkpoint. Với cơ sở dữ liệu cũ hơn, xem quy trình nâng cấp theo checkpoint tương ứng. [Quy trình nâng cấp Task 2.6](task-2.6-system-simplification-ui-ux.md#owner-rollout-and-acceptance)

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

Owner đã áp dụng 041 trên staging hiện tại. Task 3.2 dùng cùng checkpoint và không cần chạy migration. Quy trình dưới đây dành cho cơ sở dữ liệu staging chưa có 041.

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

## Task 3.2 — Kiểm tra danh mục Telegram

1. Khởi động lại Backend với cấu hình Telegram staging hiện có theo phần trên. Giữ Gateway ở chế độ **Off**. Chờ dòng `Telegram long polling started.`.
2. Trong chat riêng với bot, gửi `/start`, chọn **🛒 Mua gói AI Agent** và mở một gói thật qua danh mục, sản phẩm và cấp dịch vụ. So sánh giá XTR, thời hạn với phiên bản **Published**, rồi đối chiếu tình trạng với Plan inventory cho các endpoint HTTPS thương mại đã duyệt. Gói đã công bố vẫn được hiển thị khi hết Source đủ điều kiện. Nút **Mua gói này** ở gói còn hàng chỉ báo thanh toán chưa có trên bot.
3. Đổi tên hiển thị của một mục thử nghiệm trong Admin. Mở lại danh mục và kiểm tra tên mới xuất hiện mà không cần khởi động lại Backend. Khôi phục tên sau khi kiểm tra nếu cần.

Danh mục đọc tình trạng nguồn tại thời điểm mở trang hoặc chọn gói. Thông báo lỗi tạm thời khác với **Hết hàng**. Bot không gọi upstream khi duyệt hoặc lưu hồ sơ khách truy cập. [Chi tiết Task 3.2](task-3.2-telegram-catalog.md)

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

## Task 3.3 — Checkout và Stars thử nghiệm

### Checkpoint staging của Task 3.3

Staging được xác nhận ở migration 041 trong Task 3.3. Dùng quy trình hiện tại để nâng đến 043 sau khi Owner duyệt. [Nâng cấp staging](#owner-nâng-cấp-staging-lên-043-sau-khi-duyệt)

### Kiểm tra tích hợp Telegram test

**Owner chuẩn bị.** Dùng Node.js 24. Dừng Backend staging đang nghe cổng 3000 và giữ nguyên PostgreSQL staging. Trong Telegram, chuyển sang **Test Server**, tạo tài khoản test và dùng BotFather trên máy chủ đó để tạo bot riêng. Bot staging thông thường dùng cấu hình hiện có của Owner. Bot test có token và tài khoản riêng. [Cách tạo bot trên Telegram Test Server](https://core.telegram.org/bots/webapps#using-bots-in-the-test-environment)

**PowerShell 1 — chạy Backend thử nghiệm.** Mở cửa sổ riêng và nhập mật khẩu Admin mới dành riêng cho buổi thử, ít nhất 12 ký tự. Cả hai giá trị được nhập ẩn.

```powershell
Set-Location D:\cockpit-api-server\backend
npm.cmd ci --ignore-scripts
if ($LASTEXITCODE -ne 0) { throw 'Backend dependency install failed' }
try {
  $env:SHOP_TNS_TEST_ADMIN_PASSWORD = [Net.NetworkCredential]::new('', (Read-Host 'Test Admin password (at least 12 characters)' -AsSecureString)).Password
  $env:SHOP_TNS_TEST_BOT_TOKEN = [Net.NetworkCredential]::new('', (Read-Host 'Test Server BotFather token' -AsSecureString)).Password
  npm.cmd run accept:telegram
  if ($LASTEXITCODE -ne 0) { throw 'Telegram test setup failed' }
} finally {
  Remove-Item Env:SHOP_TNS_TEST_ADMIN_PASSWORD,Env:SHOP_TNS_TEST_BOT_TOKEN -ErrorAction SilentlyContinue
}
```

Launcher dùng PostgreSQL đi kèm bộ kiểm thử để tạo instance loopback và database mới `shop_tns_telegram_test`. Launcher xác minh database, owner và cổng trước khi áp dụng migrations đến 043 và cấp quyền giới hạn. Nó tạo Admin `telegram-acceptance@example.test` bằng mật khẩu vừa nhập, xuất bản **Gói thử Stars** giá **1 XTR** trong **20 phút** và tạo một allowance thử. Nguồn `Synthetic Telegram test allowance` dùng thông tin và credential giả tại miền dành riêng `.test`. Bộ kiểm tra Catalog và Commerce dùng cùng quy tắc về tính tương thích và chọn allowance, trong phạm vi Source thử nghiệm. Kho công bố thông thường không tính allowance này. Dữ liệu này chỉ dùng cho kiểm thử thanh toán. Launcher tạo thông tin kết nối tạm trong tiến trình, giữ Gateway Off và bỏ qua cấu hình `.env` cùng loader staging. Chạy lại tạo phiên test mới. Giữ cửa sổ mở cho đến khi đã đối chiếu bằng chứng trong Admin.

**PowerShell 2 — chạy Web Admin.** Dùng cửa sổ riêng hoặc dùng Web Admin đang chạy ở cổng 5173. Tải lại trang để đăng nhập vào Backend test.

```powershell
Set-Location D:\cockpit-api-server\frontend
npm.cmd ci --ignore-scripts
if ($LASTEXITCODE -ne 0) { throw 'Frontend dependency install failed' }
npm.cmd run dev
```

1. Chờ Backend báo `Telegram long polling started.` rồi mở **http://127.0.0.1:5173** và đăng nhập bằng `telegram-acceptance@example.test`.
2. Trong chat riêng với bot test, gửi `/start`, chọn **Mua gói AI Agent → Thử nghiệm Telegram Stars → Shop TNS Test → Dịch vụ thử nghiệm → Gói thử Stars**. Kiểm tra **1 XTR** và **20 phút**, rồi chọn **Mua gói này → Xác nhận thanh toán thử**.
3. Thanh toán hóa đơn bằng Stars của **Test Server** nếu client test hỗ trợ. Nếu client chưa có Stars thử, xác nhận phần gửi hóa đơn và giữ bước thanh toán ở trạng thái chờ.
4. Trong **Orders & Payments → Telegram**, đối chiếu giá, Plan Version và claim. Sau thanh toán, kiểm tra trạng thái đã xác minh, đơn **Paid Pending Fulfillment**, Customer và charge ID trong **Payment evidence**. Phiên thử chỉ có một allowance, nên thử nghiệm một giao dịch trước khi kết thúc phiên.
5. Sau khi đã đối chiếu tại Admin, nhấn **Ctrl+C** ở PowerShell 1 để dừng Backend và hủy database dùng một lần. Mở PowerShell mới để chạy lại staging với cấu hình hạn chế do Owner quản lý và bot thường. Tải lại Web Admin và dùng tài khoản staging.

```powershell
Set-Location D:\cockpit-api-server\backend
$env:TELEGRAM_BOT_ENVIRONMENT = 'prod'
$env:TELEGRAM_TEST_PAYMENTS_ENABLED = 'false'
npm.cmd run start:staging
```

Để chạy xác minh tự động riêng cho launcher, dùng `npm.cmd run accept:telegram -- --verify` trong `backend/`. Chế độ này kiểm tra database, migration, quyền, tài khoản Admin, fixture và Gateway Off. Telegram tắt trong bước xác minh này.

## Task 3.4 — Cấp gói và gửi khóa thử nghiệm

Trong `backend/`, chạy `npm.cmd run test:telegram`. Bộ kiểm thử tạo PostgreSQL dùng một lần và dùng transport Telegram giả lập để kiểm tra thanh toán đã xác minh, cấp gói, gửi khóa và cấp lại. Không cần đăng nhập Telegram Test Server để duyệt kỹ thuật. Launcher `npm.cmd run accept:telegram -- --verify` xác minh cấu hình cô lập, quyền, đăng nhập Admin, gói thử và Gateway Off.

Trong **Orders & Payments → Telegram → Checkouts**, kiểm tra trạng thái thanh toán, cấp gói và gửi khóa. **Accepted by Telegram** nghĩa là API Telegram đã nhận tin. Bot gửi khóa qua cuộc trò chuyện riêng. Khách có thể dùng `/recover` để lấy mã đơn đã thanh toán và `/recover <mã đơn>` để cấp lại khóa. Khóa cũ bị thu hồi khi cấp lại. Dùng **Payment evidence** khi có trạng thái cần đối soát. [Trạng thái và xử lý ngoại lệ](task-3.4-telegram-fulfillment.md)

<a name="owner-nâng-cấp-staging-lên-043-sau-khi-duyệt"></a>

<a name="owner-nâng-cấp-staging-lên-044-sau-khi-duyệt"></a>

### Owner nâng cấp staging lên 045 sau khi duyệt

Đây là quy trình lịch sử cho checkout Task 3.5. Với checkout Task 3.6, dùng [quy trình nâng cấp hiện tại đến 047](task-3.6-commercial-telegram-pilot.md#backups-and-separate-staging-rollout).

1. Dừng Backend và worker. Giữ container và volume PostgreSQL hiện tại. Sao lưu ngoài repository với tên `shop_tns_staging-before-045-<timestamp>.dump`, kiểm tra archive và xác minh khôi phục vào database dùng một lần theo quy trình đã có. [Quy trình sao lưu](task-2.3-source-inventory-model-discovery.md#owner-acceptance)
2. Mở PowerShell riêng và chạy các lệnh sau. Chạy một lần từ checkpoint đã xác minh 041, 042, 043 hoặc 044. Migration runner kiểm tra ba URL, địa chỉ loopback, cổng 5432, tên database, Owner và các role. Từ 041, runner áp dụng tuần tự 042, 043, 044 rồi 045.

```powershell
$ErrorActionPreference = 'Stop'
Set-Location D:\cockpit-api-server
$loader = Join-Path $env:LOCALAPPDATA 'ShopTNS-Staging\load-env.ps1'
foreach ($name in @('DATABASE_URL','ADMIN_DATABASE_URL','DATABASE_DIRECT_URL')) {
  Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue
}
. $loader -Migration | Out-Null
Set-Location backend
npm.cmd run migrate:staging
if ($LASTEXITCODE -ne 0) { throw 'Checked staging migration failed' }
$checkpoint = "SELECT version FROM public.schema_migrations ORDER BY version DESC LIMIT 1;"
$version = $checkpoint | docker exec -i cockpit-api-server-postgres-1 sh -c 'exec psql -X -v ON_ERROR_STOP=1 -At -U ${POSTGRES_USER:?} -d shop_tns_staging'
if ($LASTEXITCODE -ne 0 -or $version -ne '045_telegram_package_source_status.sql') {
  throw 'Staging migration 045 was not confirmed'
}
```

3. Đóng phiên PowerShell migration để bỏ quyền Owner. Mở phiên mới, đặt `TELEGRAM_TEST_PAYMENTS_ENABLED=false` và chạy `npm.cmd run start:staging` trong `backend/`. Lệnh nạp cấu hình runtime giới hạn và giữ Gateway Off. Kiểm tra Backend và Dashboard khởi động với hai role runtime. Thanh toán thử và dữ liệu thử chỉ dùng database cô lập.


## Task 3.5 — Tự phục vụ và thông báo trên Telegram

Mở chat riêng và dùng `/menu`. **Gói của tôi** hiển thị các gói riêng biệt, thời hạn và quyền truy cập hiện tại. **Đơn hàng của tôi** hiển thị cả hóa đơn thử của chính Người mua trước khi có Customer. Chọn mã đơn để xem riêng trạng thái thanh toán, cấp gói và gửi khóa. Nếu đã thanh toán và đơn cần xử lý, dùng **Hỗ trợ đơn hàng** hoặc `/paysupport` và cung cấp mã đơn. Giữ kín API Key và mật khẩu.

Muốn thay khóa, mở gói hoặc đơn đã cấp, chọn **Cấp lại API Key**, rồi xác nhận. Khóa cũ bị thu hồi khi giao dịch cấp lại thành công. Thời hạn và nguồn của gói giữ theo lần mua gốc. Lệnh `/recover <mã đơn>` mở cùng bước xác nhận. Chờ ít nhất một phút sau khi xác định kết quả lần gửi gần nhất. Giới hạn thử nghiệm là năm lần thay khóa trên một đơn. Mở **Tùy chọn nhắc hết hạn** để bật hoặc tắt thông báo nhắc trước hạn trong Bot thử nghiệm.

Trong **Orders & Payments → Telegram → Checkouts**, xử lý nguyên nhân trước khi chọn **Retry fulfillment**. Backend xác minh lại khoản thanh toán, Customer, Source, lần thử và thời hạn, rồi đưa đơn gốc lại vào lịch của worker. Kiểm tra sự kiện `commerce.telegram.fulfillment.retry` trong **Audit**. Dùng **Telegram → Notifications** để xem loại thông báo, kết quả, số lần thử và lịch thử lại. **Accepted by Telegram** là xác nhận từ Bot API.

Task 3.5 dùng checkpoint 045. Staging bền vững được ghi nhận lần cuối ở 041. Xác minh checkpoint hiện tại và dùng quy trình Task 3.6 khi nâng cấp checkout mới. Task 3.5 đã được chấp nhận về kỹ thuật dựa trên rà soát mã nguồn và kết quả kiểm thử đã ghi nhận với cơ sở dữ liệu dùng một lần. Xác minh thanh toán Telegram, gửi khóa và chạy AI Agent thực tế vẫn được hoãn. Thanh toán thương mại vẫn tắt. [Task 3.5](task-3.5-telegram-self-service.md)

## Task 3.6 — Pilot Telegram Stars có giới hạn

Pilot chạy trên cơ sở dữ liệu bền vững `shop_tns_telegram_pilot`, dùng bot Telegram thông thường và một Buyer, một Plan Version, một lượt giữ chỗ với mức trần XTR do Owner duyệt. Mặc định tắt tiếp nhận thanh toán. Trong **Orders & Payments → Telegram**, xem **Checkouts**, **Payment evidence** và **Pilot status** để theo dõi thanh toán, giao gói, xử lý lịch sử Stars và hoàn tiền.

Khi đã ghi nhận thanh toán, tắt tiếp nhận thanh toán mới và giữ bot cùng cơ sở dữ liệu để đối soát, giao gói, cấp lại khóa và hỗ trợ. Lưu bản sao đã thử khôi phục. Việc hoàn tiền cần thao tác Admin được ghi Audit và thu hồi quyền truy cập của gói. Chỉ ghi nhận hoàn tiền đã xác minh khi có xác nhận Telegram. Không đưa khóa, token hoặc dữ liệu khách hàng vào báo cáo. [Quy trình pilot và nâng cấp staging riêng](task-3.6-commercial-telegram-pilot.md)

## Task 3.8 — Danh mục nhà cung cấp, hạn mức mua và địa chỉ Gateway

- **Địa chỉ Gateway cho khách:** Owner chọn tên miền gốc `napihub.com`. Đặt `CUSTOMER_GATEWAY_BASE_URL=https://napihub.com/v1` khi tên miền đã trỏ về máy chủ và có HTTPS. Phần `/v1` là bắt buộc: cùng một Backend phục vụ `/v1` (Gateway), `/shop`, `/admin` và `/payments/sepay/webhook`, nên không cần tên miền con `api.`.
- **Hạn mức mua tự động:** mặc định 500.000 VND mỗi ngày (giờ Việt Nam), tính chung mọi nhà cung cấp mua qua API, tách riêng nguồn bán thật và nguồn thử nghiệm. Một lần mua tự động làm vượt hạn mức sẽ bị chặn (`DAILY_CAP`), kiểm tra cả lúc tạo đơn và ngay trước khi gửi cho nhà cung cấp. Đơn bị chặn được giữ chờ, không gửi đi. Mọi khoản đang giữ chưa chốt đều tính vào hôm nay, kể cả đơn mở từ hôm trước, nên qua nửa đêm không được "làm mới" hạn mức. Khi giá trong danh mục đổi, đơn tự động của gói đó dừng (`CATALOG_PRICE_CHANGED`) cho đến khi Admin duyệt lại giá. Đổi hạn mức ở tab **Mua thủ công → Đổi hạn mức**; chỉ đổi được số tiền, không đổi được loại tiền (VND). Từ Task 3.9, mua tự động chỉ dùng ví VND (xem mục Task 3.9).
- **Số dư không đủ:** khi số dư ví nhà cung cấp (trừ các khoản đang giữ) không đủ trả đơn, lần mua dừng lại (`INSUFFICIENT_BALANCE`) và không gửi đi.
- **Mua thủ công:** không bị giới hạn và không cần nhập lý do. Mỗi lần mua vẫn được ghi theo ngày và hiện trong báo cáo chi trong ngày.

## Task 3.9 — Cảnh báo Telegram, khách thử nghiệm và chốt chặn mua tự động

Owner chốt các quy tắc dưới đây ngày 16/12/2026. Migration `051_procurement_hardening.sql` áp dụng chúng. Chạy migration bằng role owner, rồi áp lại ba file phân quyền trong `backend/deploy/`.

- **Chỉ dùng ví VND:** mua tự động chỉ chạy với ví VND, đơn vị nhỏ nhất là đồng.
  - Không duyệt được chính sách mua cho ví loại tiền khác (`AUTO_WALLET_NOT_VND`).
  - Chính sách cũ trên ví loại tiền khác vẫn xem được nhưng không mua được nữa.
  - Shop tính bằng đơn vị riêng (coin) mua thủ công cho tới khi Task 3.10 hoàn thành.
- **Báo giá cao hơn giá đã duyệt:** đơn dừng, không gửi đi, tiền giữ được nhả ra, Admin nhận cảnh báo (`QUOTE_ABOVE_APPROVED_PRICE`).
  - Hệ thống so cả đơn giá lẫn tổng tiền phải trả, đã gồm phí.
  - Báo giá có phí làm tổng vượt giá duyệt nhân số lượng cũng bị dừng.
- **Không tự chuyển nguồn:** yêu cầu của khách chỉ dùng gói nguồn ưu tiên cao nhất mà chính sách cho phép.
  - Nếu gói đó không mua được (giá đổi, số lượng, hạn mức, số dư), yêu cầu dừng và Admin nhận cảnh báo.
  - Hệ thống không thử nhà cung cấp khác.
  - Lỗi trong lúc mua cũng chỉ báo Admin, không đổi nguồn.
  - Nếu lấy báo giá hoặc số dư của nhà cung cấp bị lỗi trước khi gửi đơn, đơn đó dừng hẳn, tiền giữ được nhả ra và Admin nhận cảnh báo. Hệ thống không tự thử lại về sau; muốn mua tiếp thì Admin tạo lô mới hoặc khách đặt lại.
- **Khách thử nghiệm:** chỉ khách có trong danh sách **Khách được phép mua tự động** mới khiến hệ thống tự mua nguồn khi hết hàng.
  - Danh sách trống thì không ai kích hoạt được.
  - Thu hồi quyền trước khi đơn được gửi đi thì đơn đó dừng.
  - Lô mua do Admin tạo không cần danh sách này.
- **Cảnh báo Telegram cho Admin:** Backend gửi bằng chính bot của shop.
  - Mở bot trên Telegram và bấm **Start** một lần, rồi thêm Chat ID (của Owner: `7218651055`) ở mục **Cảnh báo Telegram**, sau đó bấm **Gửi thử**.
  - Cảnh báo được gửi khi:
    - đơn mua dừng vì lỗi nhà cung cấp, hạn mức, ví không đủ tiền, giá đổi hoặc báo giá vượt giá duyệt;
    - có đơn cần đối soát;
    - nguồn kiểm tra lại không đạt.
  - Mỗi đơn và mỗi lý do chỉ báo một lần.
  - Tiền giữ quá 2 giờ được nhắc một lần. Mỗi ngày lúc 21:00 giờ Việt Nam có một bản tổng hợp các khoản đang giữ.
  - Khi Telegram lỗi, cảnh báo nằm chờ và được gửi lại sau. Lỗi Telegram không bao giờ ảnh hưởng tới đơn mua.
  - Đặt `PROCUREMENT_ALERTS=off` để tạm ngừng gửi.
- **Token bot bằng file:** đặt `TELEGRAM_BOT_TOKEN_FILE=/đường/dẫn/tuyệt/đối` thay cho `TELEGRAM_BOT_TOKEN`.
  - File phải thuộc tài khoản chạy Backend, quyền `600`, chỉ chứa một dòng token.
  - File sai quyền hoặc là liên kết (symlink) thì Backend từ chối khởi động. Thông báo lỗi không chứa token.
  - Bot thử nghiệm của Owner dùng file `/Users/macbook/Lava_Code/Shop_TNS_Secrets/telegram-test-bot.token`.
- **Đơn cần xử lý (đơn treo):** có những đơn có thể đã tới nhà cung cấp nhưng chưa rõ kết quả, ví dụ mạng lỗi đúng lúc gửi. Hệ thống không bao giờ tự nhả tiền giữ của các đơn này, kể cả khi quá hạn hay khi nhà cung cấp báo "không tìm thấy". Hết số lần tự tra cứu, đơn chuyển vào danh sách **Đơn cần xử lý** và Admin nhận cảnh báo.
  - Admin chọn một trong bốn nút. Nút nào cũng bắt buộc ghi chú, loại bằng chứng và tham chiếu bằng chứng (mã đơn, mã giao dịch, ảnh số dư…):
    - **Tra lại ngay:** hệ thống tra thêm 3 lần trong 15 phút, vẫn dùng mã đơn cũ. Không bao giờ đặt đơn mới. Vẫn chưa rõ thì đơn quay lại danh sách và Admin lại nhận cảnh báo.
    - **Đã nhận hàng:** trước tiên nhập từng nguồn đã nhận cho đơn qua luồng nhập nguồn có kiểm tra (gửi `procurementJobId` và `itemOrdinal` tới `sources/validate-and-save`). Sau đó bấm nút và nhập số tiền thực bị trừ. Tiền giữ được chốt theo số tiền đó.
    - **Bị trừ tiền nhưng không nhận hàng:** nhập số tiền bị trừ, kèm mã giao dịch hoặc mã đơn. Tiền giữ được chốt và tính vào chi tiêu, đơn đóng với kết quả `SUPPLIER_DISPUTE`. Owner tự liên hệ nhà cung cấp để đòi lại tiền, ngoài hệ thống. Nút bị từ chối nếu đơn đã có hàng.
    - **Không bị trừ tiền:** nhập số dư ví trước và sau, hai số phải bằng nhau, rồi tick xác nhận đã đối chiếu số dư. Tiền giữ được nhả ra. Nút bị từ chối nếu đã có số tiền bị trừ, đã có hàng, hoặc số dư nhà cung cấp cho thấy đơn đã bị trừ.
  - Mỗi lần bấm chỉ có tác dụng một lần. Bấm lại cùng một yêu cầu thì hệ thống trả kết quả cũ.
  - Không bấm được khi worker đang xử lý đơn (`LIVE_WORKER_LEASE`) hoặc khi đang tra lại (`RELOOKUP_ACTIVE`).
  - Ghi chú và bằng chứng nằm trong lịch sử xử lý của đơn, không đưa vào nhật ký audit.
