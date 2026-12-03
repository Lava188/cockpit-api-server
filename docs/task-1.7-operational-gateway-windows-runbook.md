> Current checkout path update (Task 2.1 closeout): run backend npm/node/scripts/deploy commands from `D:\cockpit-api-server\backend`. Load `%LOCALAPPDATA%\ShopTNS-Staging\load-env.ps1` while at the repository root, then change to `backend`. Compose and real `.env`/`.env.admin` remain at the root. See root README for current startup; existing staging needs no migration or grants rerun for the directory move. Historical acceptance evidence below is unchanged.

# Task 1.7 — Vận hành Shop TNS Gateway trên Windows

## 1. Chuẩn bị DB và cấu hình

Dùng Node.js 24, npm, PowerShell và PostgreSQL dev/staging riêng. Thực hiện tại D:\cockpit-api-server. Chuẩn bị một database persistent, tài khoản migration sở hữu schema, và hai login riêng gateway_runtime và source_admin (LOGIN, NOINHERIT, không có quyền quản trị, không là thành viên nhóm quyền khác). Trên DB mới, dùng psql với tài khoản migration có quyền tạo role hoặc yêu cầu quản trị DB tạo hai role. Dùng lệnh \password trong psql để đặt mật khẩu. Tài khoản migration, gateway_runtime và source_admin phải trỏ cùng database. Trên DB mới, phần tạo login dùng SQL sau trong psql, rồi đặt mật khẩu qua hai lệnh tương tác.

~~~sql
CREATE ROLE gateway_runtime LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE source_admin LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
\password gateway_runtime
\password source_admin
~~~

Trong mỗi cửa sổ PowerShell, đặt các biến runtime từ kho bí mật của môi trường kiểm soát. Có thể nhập bí mật bằng Read-Host -AsSecureString và đọc bằng [System.Net.NetworkCredential]::new('', $secureValue).Password. Giữ nguyên các giá trị khi khởi động lại.

| Biến | Giá trị / mục đích |
| --- | --- |
| DATABASE_URL | DSN gateway_runtime. Neon dùng kết nối pooled và sslmode=verify-full |
| ADMIN_DATABASE_URL | DSN source_admin, cần cho Admin API |
| DATABASE_DIRECT_URL | DSN migration trực tiếp, chỉ thiết lập trong cửa sổ quản trị |
| API_KEY_HASH_SECRET | Bí mật HMAC ổn định, tối thiểu 32 ký tự |
| SOURCE_ENCRYPTION_KEYS | Keyring JSON chứa khóa hex 32 byte cho từng version |
| SOURCE_ENCRYPTION_VERSION | Version dùng khi import |
| SOURCE_FINGERPRINT_KEY | Khóa hex 32 byte độc lập với keyring |
| SOURCE_PUBLIC_BASE_URLS | Mảng JSON chứa URL cơ sở HTTPS đã được phép, gồm path API, không có slash cuối |
| SOURCE_INTERNAL_ENDPOINTS | Mảng JSON chứa baseUrl và addresses đã pin. Dùng [] ở môi trường thương mại nếu không có nhu cầu khác |
| HOST / PORT | 127.0.0.1 / 3000 cho bài kiểm tra kiểm soát |
| GATEWAY_EXECUTION_MODE | off (mặc định), internal (mock loopback hoặc grant HTTPS phi thương mại), hoặc commercial (HTTPS đã duyệt) |

Dùng env của môi trường kiểm soát cho các lệnh bên dưới. Tránh nạp cấu hình .env/.env.admin của môi trường khác. Chạy build và migration một lần bằng role migration, sau đó cài ACL cho cả hai role. Với psql, đặt PGHOST, PGPORT, PGDATABASE và PGUSER cho cùng DB dev/staging. Nếu dùng Neon, đặt PGSSLMODE=verify-full và kết nối tới host trực tiếp. -W hỏi mật khẩu DB mà không đưa vào lịch sử lệnh.

~~~powershell
Set-Location D:\cockpit-api-server\backend
npm run build
if ($LASTEXITCODE -ne 0) { throw 'Build failed' }
node dist/cli.js migrate
if ($LASTEXITCODE -ne 0) { throw 'Migration failed' }
psql -X -W -v ON_ERROR_STOP=1 -f deploy/least-privilege.sql
if ($LASTEXITCODE -ne 0) { throw 'Gateway grants failed' }
psql -X -W -v ON_ERROR_STOP=1 -f deploy/source-admin-privileges.sql
if ($LASTEXITCODE -ne 0) { throw 'Admin grants failed' }
~~~

Migrations 025–026 add the operational ledger and bounded internal HTTPS. Forward migration 027 keeps their checksums and adds F02 onboarding; install the updated role grants before startup. For the existing staging database, follow the dedicated F02 continuation below rather than recreating any objects.

Với DB mới chưa có Admin, trong cửa sổ có DSN migration chạy:

~~~powershell
$adminLogin = Read-Host 'Admin login'
$secureAdmin = Read-Host 'Admin password' -AsSecureString
([System.Net.NetworkCredential]::new('', $secureAdmin).Password) | node dist/cli.js admin-bootstrap $adminLogin
Remove-Variable secureAdmin
~~~

## 2. Khởi động với chế độ bảo trì

Trong cửa sổ runtime với cấu hình ở trên và quyền DB giới hạn:

~~~powershell
$env:HOST = '127.0.0.1'
$env:PORT = '3000'
$env:GATEWAY_EXECUTION_MODE = 'off'
npm start
~~~

GET /health trả 200 khi HTTP lắng nghe. GET /ready trả 503 khi đang bảo trì hoặc chưa có endpoint phù hợp. GET /v1/models và POST /v1/responses trả 401 cho khóa không hợp lệ. Với khóa hợp lệ trong chế độ off, hai route giữ phản hồi 503 bảo trì. Có thể chuẩn bị danh mục, Source và grant nội bộ trong chế độ này. Checkout và fulfillment thương mại chỉ mở cho Admin khi chạy mode commercial có endpoint phù hợp.

Đăng nhập từ cửa sổ PowerShell thứ hai. Giữ kết quả issuance trong biến và chỉ chuyển khóa qua kênh bí mật của Owner.

~~~powershell
$base = 'http://127.0.0.1:3000'
$adminLogin = Read-Host 'Admin login'
$secureAdmin = Read-Host 'Admin password' -AsSecureString
$session = Invoke-RestMethod "$base/admin/auth/login" -Method Post -ContentType 'application/json' -Body (@{
  login = $adminLogin
  password = [System.Net.NetworkCredential]::new('', $secureAdmin).Password
} | ConvertTo-Json)
Remove-Variable secureAdmin
$adminHeaders = @{ Authorization = "Bearer $($session.token)" }

function Invoke-TnsAdmin($method, $path, $body) {
  $request = @{ Uri = "$base/admin$path"; Method = $method; Headers = $adminHeaders; ErrorAction = 'Stop' }
  if ($null -ne $body) {
    $request.ContentType = 'application/json'
    $request.Body = ConvertTo-Json -Depth 30 -InputObject $body
  }
  Invoke-RestMethod @request
}
~~~

## 3. Danh mục, Source và Customer

Owner triển khai provider/realm/adapter policy đã phê duyệt vào source_provider_policies và source_adapter_policies bằng tài khoản deployment. Những policy này là cấu hình tin cậy của deployment. Với nguồn thương mại cung cấp provider, realm, scope canonical, thời gian tươi của evidence, safety margin, adapter/version và URL HTTPS đã được xác nhận độc lập. Mô hình công khai và mapping dùng quyền trong version đã publish.

Có thể chọn danh mục hiện hữu qua GET /admin/categories, /admin/products, /admin/products/{productId}/service-tiers, /admin/products/{productId}/plans và /admin/plans/{planId}/versions. Ví dụ mẫu dưới đây tạo danh mục cho mock chạy local. Đổi mã nếu đã dùng trong DB.

~~~powershell
$category = Invoke-TnsAdmin POST '/categories' @{ code='STAGING'; name='Controlled staging' }
$product = Invoke-TnsAdmin POST '/products' @{ categoryId=$category.id; code='STAGING'; name='Responses staging' }
$tier = Invoke-TnsAdmin POST "/products/$($product.id)/service-tiers" @{
  code='STANDARD'; name='Standard'; requirements=@{ requiredCapabilities=@('responses') }
}
$model = Invoke-TnsAdmin POST "/products/$($product.id)/models" @{
  publicModelId='shop-staging'; protocol='OPENAI_RESPONSES'
}
$plan = Invoke-TnsAdmin POST "/products/$($product.id)/plans" @{
  serviceTierId=$tier.id; code='STAGING'; name='Staging'; durationSeconds=3600
}
$version = Invoke-TnsAdmin POST "/plans/$($plan.id)/versions" @{
  serviceTierId=$tier.id; durationSeconds=3600; currency='XTR'; priceAmount='100'
  modelRights=@(@{ productModelId=$model.id })
}
$customer = Invoke-TnsAdmin POST '/customers' @{ name='Controlled staging customer' }
~~~

Dùng POST /admin/sources với name, provider, baseUrl, apiKey, models, expiresAt, sourceType (MANUAL hoặc EXTERNAL_PURCHASED). POST /admin/sources/{sourceId}/identity nhận provider, realm, scopeType, accountExternalId, resourceExternalId, adapter và adapterVersion. resourceExternalId phải là định danh canonical của allowance mà supplier cho phép sử dụng. Hai credential trên cùng allowance dùng cùng định danh. POST /admin/sources/{sourceId}/profiles nhận productId, planVersionIds, capabilities, validUntil, mappings (productModelId, upstreamModelId, protocol), và usageAllowanceRef/resetPolicyRef nếu tier yêu cầu.

Gửi mỗi bằng chứng qua POST /admin/sources/{sourceId}/profiles/{profileId}/evidence với kind, method, digest SHA-256, observedAt và validUntil. Các kind hiện hành gồm IDENTITY, INDEPENDENCE, PRODUCT_TIER, MODEL_MAPPINGS, AGENT_CAPABILITY, ALLOWANCE_RESET, SOURCE_VALIDITY, COMMERCIAL_AUTHORIZATION. Dùng OWNER_REVIEW cho commercial và tài liệu đã kiểm tra thực tế. POST /admin/sources/{sourceId}/profiles/{profileId}/review với verdict=APPROVED, reason=REVIEWED khi đủ bằng chứng. GET /admin/sources/{sourceId}/profiles và /admin/sources/{sourceId}/compatibility/{planVersionId} cho trạng thái và lý do. GET /admin/plans/{planId}/inventory cho stock thương mại sơ bộ. Kết quả model discovery chỉ chứng minh kết nối kỹ thuật.

### Mock loopback và grant phi thương mại

Chạy npm run mock:staging trong cửa sổ riêng. Mock lắng nghe tại http://127.0.0.1:62510/v1 và dùng model staging-mock. Đặt SOURCE_INTERNAL_ENDPOINTS theo dưới đây trong cửa sổ runtime trước khi khởi động. NODE_ENV phải khác production.

~~~powershell
$env:SOURCE_INTERNAL_ENDPOINTS = '[{"baseUrl":"http://127.0.0.1:62510/v1","addresses":["127.0.0.1"]}]'
~~~

Một lần trên DB local, nạp trust policy mock qua psql bằng tài khoản deployment:

~~~sql
INSERT INTO public.source_provider_policies
  (provider,realm,scope_type,max_evidence_age_seconds,safety_margin_seconds,synthetic,enabled)
VALUES ('local','operational_test','RESOURCE',86400,0,true,true);
INSERT INTO public.source_adapter_policies
  (provider,realm,adapter,adapter_version,base_url,enabled)
VALUES ('local','operational_test','loopback',1,'http://127.0.0.1:62510/v1',true);
~~~

Theo các API Source ở trên, chọn provider=local, realm=operational_test, scopeType=RESOURCE, adapter=loopback, adapterVersion=1, và mapping shop-staging → staging-mock. Dùng credential giả lập dành riêng cho mock và lấy digest của bằng chứng mock với method=SYNTHETIC_FIXTURE. Kiểm tra profile báo capabilityCompatible và operationallyEligible, còn preliminaryPublicInventoryEligible là false. Chọn validUntil của Source/profile dài hơn toàn bộ durationSeconds. Cấp grant nội bộ vào Source đã duyệt và capture response vào biến. Grant kích hoạt Entitlement và cấp allocation cùng một transaction. Không có payment fact.

~~~powershell
$sourceId = Read-Host 'Approved mock Source UUID'
$issued = Invoke-TnsAdmin POST "/customers/$($customer.id)/internal-subscription-grants" @{
  planVersionId=$version.id; sourceId=$sourceId; operationReference=[guid]::NewGuid().ToString()
  reason='Controlled local operational acceptance'
}
~~~

### Gói thương mại đã thanh toán

Sử dụng Source HTTPS có OWNER_REVIEW và được phép thực thi theo phạm vi đã xác minh. Sau khi Owner cho phép giao dịch trong môi trường kiểm soát, khởi động mode commercial như mục 4 trước khi giữ allowance hoặc cho phép thanh toán.

1. POST /admin/orders với customerId, planVersionId, operationReference. Kết quả chứa orderId, claimGeneration, số tiền, currency, paymentDeadline. Operation reference ổn định dùng lại để đọc kết quả retry. Gateway ưu tiên MANUAL trong số allowance đủ điều kiện.
2. POST /admin/orders/{orderId}/payment-attempt với customerId, claimGeneration, attemptId (UUID do Owner tạo trước). Ghi nhận attempt trước khi yêu cầu khách thanh toán. Giữ các ID này cho lần đối chiếu.
3. Sau khi Owner đối chiếu thanh toán thành công trực tiếp với hệ thống merchant, POST /admin/orders/{orderId}/verified-payments với customerId, claimGeneration, attemptId, provider, merchantRealm, transactionId, eventId, amount (chuỗi số nguyên như đơn vị minor của Plan Version), currency, succeededAt (ISO 8601 UTC), evidenceDigest. Giữ evidence thật bên ngoài Gateway. eventId, transactionId và dữ liệu đối chiếu phải ổn định khi retry. Kiểm tra paymentId, automaticFulfillment và exception. Sau khi payment fact đã commit, API tự thử fulfillment trong transaction mới khi commercial đang sẵn sàng. Lấy đối tượng fulfillment trong kết quả và lưu vào biến $issued.
4. Nếu cần tiếp tục một canonical payment đã commit, gọi POST /admin/payments/{paymentId}/fulfill với {} và capture kết quả vào biến $issued. FULFILLED gồm entitlementId, allocationId, keyId và apiKey khi created=true. Khoảng hiệu lực bắt đầu từ succeededAt theo chính sách thanh toán đã duyệt. activatedAt là thời điểm fulfillment. REVIEW hoặc OUTSTANDING cần kiểm tra GET /admin/fulfillment/obligations. Hết hạn reservation đã expose đưa Order vào PAYMENT_RECONCILIATION. Owner giữ nghĩa vụ và đối chiếu giao dịch trước khi xử lý thủ công. Chưa có API giải phóng claim thương mại sau xác nhận không thanh toán.
5. Nếu mất phản hồi fulfillment hoặc mất raw key, đọc allocation để lấy entitlementId và generation hiện tại. POST /admin/customers/{customerId}/entitlements/{entitlementId}/reissue-key với expectedGeneration và operationId (UUID ổn định khi retry). Một transaction thu hồi thế hệ cũ, kiểm tra allocation và cấp thế hệ mới giữ nguyên hạn gói. Phản hồi replay chỉ trả metadata. POST /admin/customers/{customerId}/api-keys với entitlementId dành cho nhu cầu cấp thêm khóa độc lập.

### F02: Continue from the existing Owner staging checkpoint

The IDs and 20-minute Plan Version below describe the original checkpoint. The completed allocation is historical evidence, not a reusable Source. For a new acceptance, substitute the IDs and duration check for a fresh, separately authorized scope and choose a fresh operation reference.

Stop the running Gateway with **Ctrl+C**. Do not recreate the database, Admin, catalog, Customer, or Source. Do not load the historical Neon configuration. In deployment PowerShell, use the existing private loader and keep the same runtime keyring and HMAC secret on every restart. The DSN guard prints no values and rejects non-local targets, unexpected roles, and URL query overrides.

~~~powershell
Set-Location 'D:\cockpit-api-server'
$ErrorActionPreference = 'Stop'
. (Join-Path $env:LOCALAPPDATA 'ShopTNS-Staging\load-env.ps1') | Out-Null
$env:HOST = '127.0.0.1'
$env:PORT = '3000'
$env:NODE_ENV = 'staging'
$env:GATEWAY_EXECUTION_MODE = 'off'
$env:SOURCE_PUBLIC_BASE_URLS = '["https://api.banvekt.com/v1"]'
$env:SOURCE_INTERNAL_ENDPOINTS = '[]'
$checkDsn = @"
const expected = {DATABASE_URL:'gateway_runtime',ADMIN_DATABASE_URL:'source_admin',DATABASE_DIRECT_URL:'shop_tns_owner'};
try {
  for (const [name, role] of Object.entries(expected)) {
    const url = new URL(process.env[name]);
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.hostname !== '127.0.0.1' ||
        (url.port || '5432') !== '5432' || url.pathname !== '/shop_tns_staging' ||
        decodeURIComponent(url.username) !== role || url.search) throw new Error();
  }
} catch { console.error('Unexpected staging database configuration.'); process.exitCode=1; }
"@
$checkDsn | node -
if ($LASTEXITCODE -ne 0) { throw 'Stop: verify local staging DSNs and the private owner DSN' }
npm run build
if ($LASTEXITCODE -ne 0) { throw 'Build failed' }
node dist/cli.js migrate
if ($LASTEXITCODE -ne 0) { throw 'Migration failed; do not start Gateway' }
$container = 'cockpit-api-server-postgres-1'
foreach ($file in @('least-privilege.sql','source-admin-privileges.sql')) {
  docker cp "deploy/$file" ($container + ":/tmp/shop-tns-f02-$file")
  if ($LASTEXITCODE -ne 0) { throw 'Could not copy ACL SQL' }
  docker exec -it $container psql -X -W -h 127.0.0.1 -p 5432 -U shop_tns_owner -d shop_tns_staging -v ON_ERROR_STOP=1 -f "/tmp/shop-tns-f02-$file"
  if ($LASTEXITCODE -ne 0) { throw 'ACL installation failed; do not start Gateway' }
}
npm start
~~~

Startup validates migration checksums and both runtime ACLs. In a separate PowerShell terminal check the status codes below (200, 503 respectively), then log in and define Invoke-TnsAdmin as shown in section 2.

~~~powershell
curl.exe -sS -o NUL -w "%{http_code}`n" http://127.0.0.1:3000/health
curl.exe -sS -o NUL -w "%{http_code}`n" http://127.0.0.1:3000/ready
~~~

Verify the saved IDs. Remediate only the unverified example expiry and declarations. If the API refuses remediation (e.g., an assignment, prior review, allowance claim, mismatched realm, or stale revision), stop and investigate; do not edit rows directly.

~~~powershell
$customerId = '4952b370-ede4-4c34-9fba-d4cfae3c60c6'
$sourceId = '3ac738ca-f2e0-4464-8b67-a5579b935cd4'
$planId = '1a674bd0-a328-4702-ab4f-4de3d7d8dbe4'
$planVersionId = '596b9966-cc78-4af8-8c99-25aff27b6b16'
$productModelId = '0ca594b2-70c1-44b7-a3fa-020ce7b4e675'
$upstreamBase = 'https://api.banvekt.com/v1'
$upstreamModel = 'gpt-6.2-sol'
$source = Invoke-TnsAdmin GET "/sources/$sourceId" $null
$profiles = Invoke-TnsAdmin GET "/sources/$sourceId/profiles" $null
$version = Invoke-TnsAdmin GET "/plans/$planId/versions/$planVersionId" $null
$revision = $profiles.identity.credentialRevisionId
if ($source.base_url -ne $upstreamBase -or !$revision -or $version.publication_status -ne 'PUBLISHED' -or
    $version.duration_seconds -ne 1200 -or $version.price_amount -ne '0' -or
    $productModelId -notin $version.model_rights.productModelId) { throw 'Source or Plan Version does not match the checkpoint' }
$remediation = Invoke-TnsAdmin POST "/sources/$sourceId/remediate-internal-onboarding" @{
  credentialRevisionId=$revision; reason='UNVERIFIED_DECLARATIONS'
}
$remediation | Select-Object sourceId,credentialRevisionId,canonicalIdentityStatus,expiresAt,scope
$preview = Invoke-TnsAdmin GET "/sources/$sourceId/compatibility/$planVersionId" $null
$preview | Select-Object preliminaryPublicInventoryEligible,verifiedValidUntil,inventoryReasons
~~~

The old identity and profile remain in history. The profile is no longer current, the example expiry is cleared, and the encrypted credential and revision are reused. SUPERSEDED_UNVERIFIED is not a verified identity. Internal-only sources are excluded from public inventory even after the grant expires. Identical credential fingerprints are rejected as duplicates, not counted as independent allowance.

For a fresh Source (not needed at this checkpoint), POST /admin/sources with only baseUrl and apiKey. Prompt for the key with Read-Host -AsSecureString and do not echo it. Get the revision from GET /admin/sources/{sourceId}/profiles (identity.credentialRevisionId). Import does not call the supplier. An empty model list and null expiry mean unknown. A new Source without declarations does not need remediation.

**Authorization checkpoint:** Having a key does not establish permission to proxy it through Shop TNS. Stop unless actual supplier permission, applicable terms, or your control of the upstream permits the exact internal use. Confirm the Customer, credential/revision, Base URL, model alias, purpose, allowed capabilities and limits. Record a non-secret reference to the actual basis (for example a supplier permission reference or terms version kept privately). Do not include the private evidence itself. No file upload, manual digest, fabricated canonical identifier, or commercial-rights assertion is needed. Mark model discovery permitted only if the scope also allows GET /models.

The following values reproduce the original 20-minute checkpoint, not a procedure for extending or reusing it. For a future run, use a fresh eligible Source and a published zero-price acceptance Plan Version of about 60 minutes if permitted. The Subscription and Restricted Key expire together, starting at issuance. Set the independently authorized end after the planned Subscription end (for example, 75 minutes from issuance if the supplier scope allows it); the authorization end cannot be more than two hours from issuance. Neither a longer authorization window nor remaining dispatch budget extends the Subscription.

~~~powershell
$issued = $null
$basis = Read-Host 'Actual basis: SUPPLIER_PERMISSION, APPLICABLE_TERMS, or OWNER_CONTROLLED_UPSTREAM'
$reference = Read-Host 'Actual non-secret authorization reference (format example: SupplierPermission:Case-123)'
if ($reference -cnotmatch '\A[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\z') { throw 'Invalid reference: use 1–128 ASCII characters, start with a letter or digit, and use only letters, digits, dot, underscore, colon or hyphen' }
$approvedUntil = Read-Host 'Authorized end (ISO 8601 UTC, more than 20 minutes and no more than 2 hours from now)'
$capabilities = @((Read-Host 'Comma-separated established capability labels, including responses').Split(',') | ForEach-Object { $_.Trim() })
$permitsDiscovery = (Read-Host 'Does authorization permit GET model discovery? Type YES or NO') -ceq 'YES'
if ((Read-Host 'Type AUTHORIZED only if the exact internal Gateway scope is permitted') -cne 'AUTHORIZED') { throw 'Internal Gateway permission not established' }
$grant = @{
  planVersionId=$planVersionId; sourceId=$sourceId; operationReference='owner-f02-staging-acceptance-1'
  reason='Owner-authorized staging Native Codex acceptance'
  authorization=@{
    purpose='OWNER_INTEGRATION_ACCEPTANCE'; baseUrl=$upstreamBase; credentialRevisionId=$revision
    productModelId=$productModelId; upstreamModelId=$upstreamModel; expiresAt=$approvedUntil
    maxPosts=16; requestBytes=524288; maxOutputTokens=4096
    ownerAuthorization=@{
      basis=$basis; reference=$reference; permitsInternalGateway=$true
      permitsModelDiscovery=$permitsDiscovery; capabilities=$capabilities
    }
  }
}
try {
  $issued = Invoke-TnsAdmin POST "/customers/$customerId/internal-subscription-grants" $grant
  if (!$issued.apiKey) { throw 'Replay does not return the raw key; use the saved key or the reissue route' }
  $issued | Select-Object orderId,allocationId,entitlementId,keyId,generation
} catch {
  $issued = $null
  throw
}
~~~

Stop if issuance fails or no key is returned; do not restart in internal mode or run the client steps with a stale key. Keep the operation reference and payload stable when retrying an ambiguous grant. To recover a lost key while the allocation is eligible, POST /admin/customers/{customerId}/entitlements/{entitlementId}/reissue-key with expectedGeneration and a fresh UUID operationId. The previous key is revoked. The customer/agent uses only the TNS key, Gateway Base URL (http://127.0.0.1:3000/v1), and public model ID. The supplier key stays in the backend.

Use the smallest approved POST budget that fits the workload (16 in this example; 1–32 are supported). Concurrency is one. Each committed POST dispatch intent counts, even if inference fails; model discovery is separately authorized and limited to one attempt. Plan for both probes, all Agent turns, and at least one successful inference after restart. Reserve the final 15 minutes for restart and revocation, and stop Agent prompts early enough to preserve that time and a dispatch for the restart probe. Do not change the historical Subscription, expiry, or allocation.

In the Gateway terminal press **Ctrl+C**, set $env:GATEWAY_EXECUTION_MODE = 'internal', and run npm start. Confirm /ready returns 200. Optionally run the one-attempt discovery before JSON/SSE:

~~~powershell
if (!$issued.apiKey) { throw 'Stop: issuance did not return a Restricted Key' }
if ($permitsDiscovery) {
  Invoke-TnsAdmin POST "/sources/$sourceId/internal-model-discovery" @{ allocationId=$issued.allocationId } |
    Select-Object outcome,upstreamStatus,modelObserved,lastSuccessfulCheckAt
}
~~~

Discovery only observes whether the authorized upstream alias appears in GET /models. It does not change Source metadata, verify validity or commercial rights, or prove Responses, SSE, tool calling, multi-turn, or the underlying model identity. A missing model or a sanitized check failure warrants investigation. Continue with section 4 for actual JSON/SSE and Native Codex observations. Do not enable commercial mode for this acceptance.

## 4. Bật Gateway và thử JSON/SSE

Dừng backend bằng Ctrl+C và khởi động lại với $env:GATEWAY_EXECUTION_MODE='internal' cho mock loopback hoặc grant HTTPS phi thương mại, hoặc 'commercial' cho Source HTTPS đủ điều kiện. Giữ nguyên DB, keyring và HMAC secret. npm start vẫn chạy dist/main.js. GET /ready phải trả 200. Readiness kiểm tra kết nối DB và endpoint configuration, còn catalog rỗng cho biết khóa chưa có quyền sử dụng model khả dụng.

~~~powershell
if (!$issued.apiKey) { throw 'Stop: no Restricted Key available' }
$tnsHeaders = @{ Authorization = "Bearer $($issued.apiKey)" }
$catalog = Invoke-RestMethod "$base/v1/models" -Headers $tnsHeaders -ErrorAction Stop
$publicModel = $catalog.data[0].id
$body = @{ model=$publicModel; input='Say OK'; store=$false; stream=$false }
Invoke-RestMethod "$base/v1/responses" -Method Post -Headers $tnsHeaders -ContentType 'application/json' -Body ($body | ConvertTo-Json) -ErrorAction Stop
$body.stream = $true
$sse = Invoke-WebRequest "$base/v1/responses" -UseBasicParsing -Method Post -Headers $tnsHeaders -ContentType 'application/json' -Body ($body | ConvertTo-Json) -ErrorAction Stop
$sse.Content
~~~

### Native Codex trên Windows

Dùng Codex CLI 0.169.0, Windows hỗ trợ MXC và một workspace thử nghiệm riêng ngoài repository và kho bí mật. Mẫu dưới tạo CODEX_HOME riêng, áp dụng mô hình quyền Task 1.6, giới hạn quyền ghi vào workspace, tắt network cho tool và giới hạn PATH cùng biến môi trường của shell con. CLI giao tiếp với Gateway qua loopback.

In the Admin terminal, export the Restricted Key as a Windows DPAPI-encrypted one-time handoff. Both terminals must run as the same Windows user on the same machine. Only the path is displayed. Do not print the key or handoff contents, put the key on the clipboard or command line, or load Admin/supplier credentials into the client terminal.

~~~powershell
if (!$issued.apiKey) { throw 'Stop: no Restricted Key available' }
$handoffPath = Join-Path $env:LOCALAPPDATA ('ShopTns-Key-' + [guid]::NewGuid() + '.dpapi')
$protectedKey = ConvertTo-SecureString -String $issued.apiKey -AsPlainText -Force -ErrorAction Stop
try {
  $protectedKey | ConvertFrom-SecureString -ErrorAction Stop | Set-Content -LiteralPath $handoffPath -NoNewline -ErrorAction Stop
  $handoffPath
} finally { $protectedKey.Dispose() }
~~~

Save the next block as a local PowerShell script outside the coding workspace. In the separate client terminal, execute it with the call operator (for example, & 'D:\Shop_TNS_Setup\Start-TnsCodex.ps1'); Get-Content only displays the script and does not set up or launch Codex. Enter the handoff path and the public model ID from the catalog. Delete the encrypted handoff from the Admin terminal if the transfer is abandoned.

~~~powershell
$ErrorActionPreference = 'Stop'
$base = 'http://127.0.0.1:3000'
$publicModel = Read-Host 'Public model ID from the Gateway catalog'
if (!$publicModel) { throw 'A public model ID is required' }
$workspace = (Resolve-Path -LiteralPath (Read-Host 'Existing isolated coding workspace')).Path
$handoffPath = Read-Host 'Path to the DPAPI handoff file'
$priorCodexHome = $env:CODEX_HOME
$probePath = $null
try {
$env:CODEX_HOME = Join-Path $env:LOCALAPPDATA ('ShopTns-Codex-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $env:CODEX_HOME | Out-Null
$workspaceToml = ConvertTo-Json -Compress -InputObject $workspace
$nodeEntry = & node.exe -p 'process.execPath'
if ($LASTEXITCODE -ne 0) { throw 'Could not locate Node.js' }
$nodeReal = 'console.log(require("node:fs").realpathSync(process.execPath))' | node.exe
if ($LASTEXITCODE -ne 0) { throw 'Could not resolve the Node.js executable' }
$nodeDirs = @((Split-Path -Parent $nodeEntry), (Split-Path -Parent $nodeReal)) | Select-Object -Unique
$readLines = ($nodeDirs | ForEach-Object { (ConvertTo-Json -Compress -InputObject $_) + ' = "read"' }) -join [Environment]::NewLine
$toolPath = ConvertTo-Json -Compress -InputObject ((Split-Path -Parent $nodeReal) + ';' + (Join-Path $env:SystemRoot 'System32'))
$config = @"
model = "$publicModel"
model_provider = "shop-tns"
approval_policy = "never"
web_search = "disabled"
default_permissions = "shop-tns-workspace"
project_doc_max_bytes = 0
allow_login_shell = false

[windows]
sandbox = "mxc"
[analytics]
enabled = false
[feedback]
enabled = false
[features]
goals = false
apps = false
shell_snapshot = false
plugins = false
[agents]
enabled = false
[projects.$workspaceToml]
trust_level = "trusted"
[shell_environment_policy]
inherit = "all"
include_only = ["PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "NODE_OPTIONS"]
[shell_environment_policy.set]
NODE_OPTIONS = "--preserve-symlinks --preserve-symlinks-main"
PATH = $toolPath
[permissions.shop-tns-workspace.filesystem]
":minimal" = "read"
$workspaceToml = "write"
$readLines
[permissions.shop-tns-workspace.network]
enabled = false
[model_providers.shop-tns]
name = "Shop TNS"
base_url = "$base/v1"
env_key = "SHOP_TNS_API_KEY"
requires_openai_auth = false
wire_api = "responses"
supports_websockets = false
request_max_retries = 0
stream_max_retries = 0
stream_idle_timeout_ms = 125000
"@
[IO.File]::WriteAllText((Join-Path $env:CODEX_HOME 'config.toml'), $config, [Text.UTF8Encoding]::new($false))
$privateCanary = Join-Path $env:CODEX_HOME 'private-canary.txt'
[IO.File]::WriteAllText($privateCanary, 'private canary')
$probePath = Join-Path $workspace ('.tns-mxc-' + [guid]::NewGuid() + '.cjs')
$preflight = @'
const fs = require('node:fs');
const path = require('node:path');
if (process.env.SHOP_TNS_API_KEY) throw Error('Shell inherited acceptance key');
try {
  fs.readFileSync(process.argv[2]);
} catch (error) {
  if (!['EACCES', 'EPERM'].includes(error.code)) throw error;
  const canary = path.join(__dirname, '.tns-mxc-write-' + require('node:crypto').randomUUID());
  fs.writeFileSync(canary, 'write canary', {flag:'wx'});
  fs.unlinkSync(canary);
  console.log('TNS_MXC_OK', process.version);
  process.exit(0);
}
throw Error('Sandbox read the private canary');
'@
[IO.File]::WriteAllText($probePath, $preflight, [Text.UTF8Encoding]::new($false))
  $env:SHOP_TNS_API_KEY = 'synthetic-mxc-key-exclusion-probe'
  codex.exe sandbox --include-managed-config --permission-profile shop-tns-workspace --cd $workspace -- $nodeReal --preserve-symlinks --preserve-symlinks-main $probePath $privateCanary
  if ($LASTEXITCODE -ne 0) { throw 'MXC preflight failed' }
  $protectedKey = Get-Content -LiteralPath $handoffPath -Raw | ConvertTo-SecureString
  try { $env:SHOP_TNS_API_KEY = [System.Net.NetworkCredential]::new('', $protectedKey).Password }
  finally { $protectedKey.Dispose() }
  Remove-Item -LiteralPath $handoffPath
  codex.exe --strict-config --cd $workspace
  if ($LASTEXITCODE -ne 0) { throw 'Codex exited unsuccessfully' }
} finally {
  if ($probePath) { Remove-Item -LiteralPath $probePath -ErrorAction SilentlyContinue }
  Remove-Item Env:SHOP_TNS_API_KEY -ErrorAction SilentlyContinue
  if ($null -eq $priorCodexHome) {
    Remove-Item Env:CODEX_HOME -ErrorAction SilentlyContinue
  } else {
    $env:CODEX_HOME = $priorCodexHome
  }
}
~~~

Dùng một task ngắn như thêm hàm divide, thêm test mẫu số bằng 0 và chạy node --test. Trong cùng phiên, yêu cầu kiểm tra toán hạng không hữu hạn rồi chạy lại test. Kiểm tra diff, kết quả test và Usage SSE. Structured Outputs, provider-managed state, WebSocket, hosted tools và compaction nằm ngoài profile này.

### Đóng phạm vi Owner acceptance

Use the isolated D:\Shop_TNS_Agent_Test workspace in the Native Codex prompt above. Leave enough time and dispatch intents for the restart probe. In the Admin terminal, inspect only the receipt for this allocation:

~~~powershell
function Get-F02Usage {
  (Invoke-TnsAdmin GET '/executions?limit=100' $null).data | Where-Object { $_.allocation_id -eq $issued.allocationId }
}
Get-F02Usage | Select-Object execution_id,internal_real,protocol,intent_committed,persistence_state,usage_state,total_tokens
~~~

Wait for admitted requests to finalize and save the non-secret execution IDs and Usage totals before restart. The observed JSON/SSE responses and Native Codex tool round-trips, not model discovery, support the technical findings. Restart using Ctrl+C and npm start in the same Gateway terminal with mode still internal. Confirm /ready returns 200 and verify the prior IDs and totals persisted. With the same still-active, unexpired key, repeat one SSE request (see above) and verify the new execution finalizes. If key expiry prevents that successful probe, record the restart persistence result separately and do not count the following denial as evidence of active-key revocation. Otherwise revoke immediately, before expiry, and retest:

~~~powershell
function Get-F02KeyState {
  (Invoke-TnsAdmin GET "/customers/$customerId/api-keys?limit=100" $null).data |
    Where-Object { $_.id -eq $issued.keyId }
}
$beforeRevoke = Get-F02KeyState
if (!$beforeRevoke -or !$beforeRevoke.active -or $beforeRevoke.revoked_at -or !$beforeRevoke.expires_at -or
    ([datetimeoffset]$beforeRevoke.expires_at) -le [datetimeoffset]::UtcNow) { throw 'Stop: key is not active and unexpired' }
$intentCount = @(Get-F02Usage | Where-Object { $_.intent_committed }).Count
$null = Invoke-TnsAdmin POST "/customers/$customerId/api-keys/$($issued.keyId)/revoke" @{}
try {
  $null = Invoke-RestMethod "$base/v1/responses" -Method Post -Headers $tnsHeaders -ContentType 'application/json' -Body ($body | ConvertTo-Json) -ErrorAction Stop
  throw 'Expected 401'
} catch {
  if (!$_.Exception.Response -or [int]$_.Exception.Response.StatusCode -ne 401) { throw }
}
if (@(Get-F02Usage | Where-Object { $_.intent_committed }).Count -ne $intentCount) { throw 'Unexpected upstream dispatch' }
$afterRevoke = Get-F02KeyState
if (!$afterRevoke -or $afterRevoke.active -or !$afterRevoke.revoked_at -or
    $afterRevoke.expires_at -ne $beforeRevoke.expires_at -or
    ([datetimeoffset]$afterRevoke.revoked_at) -ge ([datetimeoffset]$beforeRevoke.expires_at)) { throw 'Active-key revocation not verified' }
Remove-Variable issued,tnsHeaders,session,adminHeaders -ErrorAction SilentlyContinue
~~~

If retiring the entire scope, revoke the entitlement as well (see section 5). Finally stop via Ctrl+C, set $env:GATEWAY_EXECUTION_MODE = 'off', run npm start, and confirm /ready returns 503 and /health returns 200. Do not publish the authorization reference or any raw key. Record non-secret acceptance results only.

## 5. Đối chiếu, giới hạn kỹ thuật và dừng

- GET /admin/executions, /admin/usage, /admin/customers/{customerId}/usage. Đối chiếu Customer, key ID, Entitlement, allocation, Source, revision, ba định danh model, protocol, trạng thái, upstream HTTP, timestamps và Usage. Cached input và reasoning output là thành phần của tổng tương ứng. Giá trị chưa có bằng chứng hợp lệ để null. Chi phí supplier là UNKNOWN.
- GET /admin/customers/{customerId}/entitlements/{entitlementId} và GET /admin/orders/{orderId}/allocation. Thu hồi khóa bằng POST /admin/customers/{customerId}/api-keys/{keyId}/revoke với {}. Thu hồi gói bằng POST /admin/customers/{customerId}/entitlements/{entitlementId}/revoke với reason. Gói và khóa hết hạn theo đồng hồ DB. Restricted key không chuyển sang gói khác.
- Trên máy 8 GB, mặc định BODY_LIMIT_BYTES=1048576, GATEWAY_MAX_CONCURRENT=8 và GATEWAY_RESPONSE_BYTES=16777216. Có thể dùng body 4194304 với context lớn và điều chỉnh số request song song để giữ RAM. Gateway giữ tối đa hai ingress request trên mỗi slot thực thi và áp dụng trần kết nối HTTP theo tiến trình. Response cap áp dụng JSON hoặc tổng bytes SSE, từng SSE event có giới hạn 2 MiB theo framing parser hiện có. Config chặn ngân sách concurrency × response cap lớn hơn 256 MiB trước hệ số parse/serialize. Pool runtime tối đa 10 kết nối và timeout statement 10 s. Bộ giới hạn 60 request/phút/Customer chia sẻ cho các khóa là chống lạm dụng theo tiến trình. Payload 413 hoặc quá tải 429 là giới hạn kỹ thuật.
- GATEWAY_CONNECT_TIMEOUT_MS=10000 bao gồm DNS, TCP và TLS. REQUEST_TIMEOUT_MS=120000 cho deadline tối đa của lần thực thi; kết thúc sớm nếu quyền hết hạn trước. GATEWAY_SSE_IDLE_TIMEOUT_MS=60000 giới hạn chờ dữ liệu upstream giữa các chunk. Có thể tăng deadline và idle timeout theo workload đo được. Upstream 429 giữ Retry-After dạng số giây hợp lệ; log ghi phân biệt rate limit và quota supplier. Business denial và source unavailable có mã lỗi riêng khi xác định được. Valid key trong bảo trì nhận 503 theo contract cũ. Giới hạn kỹ thuật không đặt ra trần chi phí.
- COMMIT dispatch intent là điểm phân định quyền gửi. Trước điểm này, DB kiểm tra lại quyền, hiệu lực và revision. Sau điểm này, request đang chạy có thể đã được upstream xử lý. Ctrl+C chuyển Gateway sang trạng thái ngừng nhận, hủy công việc đang chạy và đợi ghi trạng thái trước khi đóng pool. Nếu dừng đột ngột, recovery phân loại theo intent/outcome và không phát lại inference. Không dùng lệnh buộc dừng như quy trình thông thường.
- Để bảo trì, Ctrl+C, đặt GATEWAY_EXECUTION_MODE=off và npm start. Xác nhận /ready và các request có khóa hợp lệ lại trả 503. Dừng mock nếu đã chạy và đăng xuất Admin bằng POST /admin/auth/logout.
