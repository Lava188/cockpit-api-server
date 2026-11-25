# AI API Gateway MVP

Standalone NestJS 12.5 / TypeScript service for Node.js 24. The existing `D:\cockpit-api-poc` is untouched. A provider adapter uses native `fetch` and a configured base URL; no provider-specific credentials belong in business modules.

For the commercial access boundary and local setup for the catalog and Credit foundation, see [Task 1.3](#task-13--product-catalog-entitlements-and-credit).

## Current local setup (PowerShell)

Use a disposable PostgreSQL 15+ database. Configure local placeholders in `.env` and put the schema owner URL in the protected `.env.admin` as `DATABASE_DIRECT_URL`. The Compose `POSTGRES_*` account owns the schema. Set `DATABASE_URL` to the restricted `gateway_runtime` login. Set `ADMIN_DATABASE_URL` to the separate `source_admin` login when you need the Admin API. Use `SOURCE_ADMIN_DATABASE_URL` for trusted Source CLI operations.

```powershell
Set-Location D:\cockpit-api-server
npm ci
Copy-Item .env.example .env
Copy-Item .env.admin.example .env.admin
# Configure the local URLs, passwords, hashes and Source policy before proceeding.
docker compose up -d postgres
npm run migrate
```

As the owner, create the `gateway_runtime` and `source_admin` roles with `LOGIN NOINHERIT` and password authentication. Give each login its own password and keep owner access in the provisioner. After migration 007, apply both grants scripts. Substitute the configured owner and database names if they differ from the Compose defaults.

```powershell
Get-Content -Raw deploy/least-privilege.sql | docker compose exec -T postgres psql -U gateway -d gateway -v ON_ERROR_STOP=1
Get-Content -Raw deploy/source-admin-privileges.sql | docker compose exec -T postgres psql -U gateway -d gateway -v ON_ERROR_STOP=1
npm run build
npm start
```

Docker Desktop is needed for Compose. An isolated local PostgreSQL instance with the same role separation also works. Gateway startup validates effective privileges even with the Admin pool disabled. If configured, the Admin pool independently validates its role at startup. Migrations and Customer/Key bootstrap use the trusted owner or provisioner connection. The test harness uses isolated owner connections for migrations and fixtures and restricted connections for actual application traffic.

Replace every `CHANGE_ME` value. Generate a high-entropy HMAC secret and independent Source encryption and fingerprint keys, and store them securely. URL encode database passwords. Set the approved Base URLs needed for your local mock. Changing `API_KEY_HASH_SECRET` invalidates existing keys.

Bootstrap prints `{clientId, apiKeyId, apiKey}` once after committing. Deliver it securely; do not save output to logs. Optional expiry: `npm run bootstrap -- "Partner" "2027-01-01T00:00:00Z"`. Revoke with `npm run revoke -- <apiKeyId>`. Each bootstrap creates a new client and key. No key retrieval operation exists. Additional keys for an existing client can be issued through the repository in trusted administration code. Trusted administrators can deactivate `clients.active` or `api_keys.active`; authentication checks these flags, revocation and expiry on every request.

## Neon Cloud PostgreSQL (Task 0.2)

> Historical milestone record. The current checkout requires migration 007 and both grants scripts before application startup. The Final Patch was verified on isolated local PostgreSQL.

Keep the existing `pg` driver and repositories. Runtime uses a restricted SQL-created `gateway_runtime` role on the pooled endpoint. Put its `DATABASE_URL` in `.env`; put the owner's unpooled `DATABASE_DIRECT_URL` in the separately protected `.env.admin` (see `.env.admin.example`). Both must target the same branch/database. URL encode passwords. For example:

```dotenv
# .env: application runtime only
DATABASE_URL=postgresql://gateway_runtime:PASSWORD@ep-example-pooler.REGION.aws.neon.tech/neondb?sslmode=verify-full&channel_binding=require
# .env.admin: administrative CLI only
DATABASE_DIRECT_URL=postgresql://OWNER:PASSWORD@ep-example.REGION.aws.neon.tech/neondb?sslmode=verify-full&channel_binding=require
```

The application uses `DATABASE_URL`; migrations, bootstrap and revocation all use privileged `DATABASE_DIRECT_URL`. Administrative npm wrappers load `.env.admin`; application startup never loads it. A direct URL is mandatory for Neon administrative commands, and pooled admin endpoints are rejected. Local PostgreSQL retains its development runtime-URL fallback. Neon connections normalize `sslmode=require` to `verify-full` and enable channel binding support. Certificate chain and hostname verification remain enabled; do not set `NODE_TLS_REJECT_UNAUTHORIZED=0`. Unsupported Neon URL parameters and weaker SSL modes are rejected. These settings follow [node-postgres SSL guidance](https://node-postgres.com/features/ssl) and [Neon connection pooling guidance](https://neon.com/docs/connect/connection-pooling).

Before migrating a database with existing data, create a Neon branch or backup and verify its restore path. Inspect existing tables and `schema_migrations`; do not assume the target is empty. Then run:

```powershell
npm run migrate
npm run test:neon
npm run bootstrap -- "Initial client"  # Only if a new client/key is needed
npm start
```

The checked-in `migrations/001_initial.sql` only creates tables/indexes; it contains no drops, truncation or data deletion. Its contents and checksum are unchanged. The migration runner takes an advisory transaction lock and applies pending files plus ledger entries atomically, with bounded lock/statement waits. Repeating the command skips matching checksums. A checksum mismatch or existing table without matching migration history fails and rolls back; it never resets or automatically baselines that schema. Reconcile conflicting schemas and migration history on a branch after review. Do not edit applied SQL, drop existing tables, or insert ledger rows merely to bypass an error. Review future migration files for destructive SQL before release; the runner executes the checked-in SQL and is not a general destructive-SQL filter.

`npm run test:neon` is an explicit cloud smoke check using real configured Neon connections and a local mock upstream, so it incurs no AI provider calls. It applies/repeats migrations, checks verified pooled TLS, issues temporary API keys through the existing repositories, exercises HTTP authentication (including invalid/revoked/inactive/expired keys), sends a JSON gateway request, checks exact persisted token counts via the direct connection, and checks authenticated usage after an application restart. It removes only its own randomly identified fixture records; it never clears existing tables. It requires a trusted role with schema and fixture insert/update/delete permissions. Ordinary `npm test` uses isolated local clusters and explicitly overrides both database URLs.

Moving to a new Neon database does **not** copy data from local PostgreSQL. If local clients, keys or usage must move, use a reviewed `pg_dump`/`pg_restore` workflow via the direct endpoint, first on a Neon branch. Preserve `schema_migrations` and `API_KEY_HASH_SECRET` to keep existing gateway keys valid. Do not restore with `--clean` or overwrite a populated target without a separate data reconciliation plan.

`.env`, `.env.admin`, filled environment files, logs, private keys, backups, release archives and test evidence are ignored by Git and excluded from Docker builds. Only placeholder `.env.example` and `.env.admin.example` are candidates. Keep credentials local; do not paste URLs, dump environment variables, or capture bootstrap output in logs. Bootstrap intentionally delivers each new API key once. Run `npm run check:secrets` and review candidate/staged files before committing. Local Git was initialized for Task 0.2.6 without committing files or creating a remote; this new repository cannot establish the history of earlier copies.

## API

| Method | Route | Authentication | Behavior |
| --- | --- | --- | --- |
| GET | `/health` | Public | Process liveness, no dependency details |
| GET | `/v1/models` | Bearer client key | Upstream model catalog |
| POST | `/v1/responses` | Bearer client key | Responses JSON or incremental SSE |
| GET | `/api/usage?limit=50&offset=0` | Bearer client key | This client's records, limit 1–100, offset 0–100000 |

Set the SDK base URL to `http://127.0.0.1:3000/v1` and its API key to an issued gateway key. Only models in the comma-separated `ALLOWED_MODELS` request allowlist may be called, even if the provider catalog lists more. Other endpoints return 404. Callers cannot override the upstream URL or forwarded authentication headers. CORS is disabled.

Example with a gateway key supplied securely in the current process:

```powershell
$headers = @{ Authorization = "Bearer $env:GATEWAY_CLIENT_KEY" }
Invoke-RestMethod http://127.0.0.1:3000/v1/models -Headers $headers
$body = @{ model = 'gpt-6.1-sol'; input = 'Say hello'; stream = $false } | ConvertTo-Json
Invoke-RestMethod http://127.0.0.1:3000/v1/responses -Method Post -Headers $headers -ContentType application/json -Body $body
Invoke-RestMethod 'http://127.0.0.1:3000/api/usage?limit=10' -Headers $headers
```

Use an SSE-capable SDK and `stream: true` for streams. Successful events retain order and payloads. At most one bounded event is held for parsing/redaction (2 MiB maximum); the full stream is never buffered. Backpressure pauses upstream reads. Completed events supply usage. Provider error/incomplete event details are replaced with generic errors. The configured upstream secret is redacted from JSON and SSE; provider response headers are never forwarded. The deadline includes streaming and body consumption. Disconnects abort fetch. There are no automatic POST retries, including at the example proxy.

## Usage and failures

Each authenticated, validated, non-throttled gateway call gets an internal `X-Request-Id` and a durable `started` row before contacting upstream. Rejected authentication, validation and throttling do not contact upstream or create usage rows. Records contain client/key IDs, endpoint, requested model, state, HTTP status, nullable token counts, duration and timestamps. No prompts, responses, credentials, reasoning payloads or provider headers are saved.

JSON usage comes from the upstream response; streaming usage comes only from `response.completed`. Missing counts remain SQL NULL. EOF without completion is `incomplete`, disconnect is `cancelled`, deadline is `timeout`. A stream's HTTP status stays 200 after headers are sent even if its final state is unsuccessful. HTTP errors before headers return sanitized 4xx/429 where suitable, 502 for provider auth/server/network failures, or 504 on deadline. Transport failures after headers close the connection; callers must verify completion.

Crashes or final persistence failures can leave `started` rows with unknown counts and no completion timestamp. Treat these as unfinished, never zero-token completions. A start-record failure prevents the provider call. JSON is withheld if final persistence fails; forwarded stream events cannot be withdrawn. This is not an exactly-once billing ledger. `/health` is liveness; monitor database access and unfinished records separately.

## Configuration

| Variable | Meaning |
| --- | --- |
| `HOST` / `PORT` | Default `127.0.0.1:3000` for initial use |
| `UPSTREAM_BASE_URL` | Fixed API base including `/v1`; remote origins require HTTPS; URL credentials/query/fragment rejected |
| `UPSTREAM_API_KEY` | Credential used only by provider adapter |
| `DATABASE_URL` | Runtime PostgreSQL connection string; use Neon pooled endpoint; verified TLS enforced for Neon |
| `DATABASE_DIRECT_URL` | Privileged unpooled URL for migrations/bootstrap/revoke; local `.env.admin` or protected admin-only process environment; never in the application service |
| `API_KEY_HASH_SECRET` | High-entropy secret of at least 32 characters, used for HMAC-SHA256 hashes |
| `ALLOWED_MODELS` | Required comma-separated request allowlist |
| `REQUEST_TIMEOUT_MS` | Total upstream deadline, default 120000 |
| `RATE_LIMIT_RPM` | Shared per-client starts/minute, default 60 |
| `BODY_LIMIT_BYTES` | JSON body maximum, default 1048576; upstream JSON limit is 16 MiB |

Keys have 256 bits of secure random entropy and only keyed hashes are stored. Single-instance rate limits use `@nestjs/throttler` in-memory storage and reset on restart. Multiple instances require shared storage such as Redis and coordinated connection/concurrency limits. Add edge abuse limits for unauthenticated requests before public exposure. The MVP limits request starts, not simultaneous streams or token spend.

## Verification

```powershell
npm run build
npm test
npm run test:integration
```

Tests use mock upstreams and isolated real PostgreSQL clusters in `.test-data`. The `embedded-postgres` dev dependency supplies binaries; Windows uses `pg_ctl` to drop an administrator token, and Linux should run as a regular user. The helper automatically hydrates required binary links. No global service or OS user is installed. Test passwords are random and clusters are removed after success. Interrupted tests can leave directories; stop the corresponding test cluster before removal. Allow sufficient disk space.

Coverage includes valid/missing/invalid/revoked/expired/inactive keys, JSON and ordered incremental SSE, split UTF-8/CRLF, completed/incomplete usage, client isolation, disconnects, timeouts, safe upstream errors without retries, secret/log checks, input limits, shared client rate limits, and app/database restarts. See `IMPLEMENTATION.md` for verified checkpoints. Real provider smoke tests are optional and must remain small; never load test the local provider.

### Real end-to-end verification (Task 0.2)

```powershell
npm run test:e2e:real
```

This is an explicit opt-in **real provider** test, separate from `npm test` and `test:neon`. It makes two small potentially billable requests, one JSON and one SSE, through a fresh compiled NestJS process using the configured local Cockpit upstream and real pooled Neon. Each request asks for a short reply with `max_output_tokens: 64`. It checks completed responses, incremental SSE delivery, exact upstream token counts against Neon, and authenticated usage after stopping and starting the NestJS process. It uses a free loopback port and leaves an existing server on port 3000 alone.

The command first inventories existing clients/keys. It can reuse a valid `GATEWAY_CLIENT_KEY` supplied through the local process environment. Database hashes cannot recover a raw key. If no usable raw key is available, the command invokes the existing `dist/cli.js bootstrap` with a 24-hour expiry and captures its credential output **in memory**, never in a log or report. It revokes only that newly issued key in `finally`. The test client and usage records remain as audit evidence; unrelated records are not changed. A supplied existing key is never revoked by the test. Bootstrap/revoke require trusted provisioning privileges, so run this verification with a dedicated test/admin environment before switching production to a restricted runtime role.

Sanitized results are written to `.test-data/real-e2e-latest.json` (Git/Docker ignored). The report contains statuses, request IDs, token counts and timings; it contains no API keys, connection strings, prompts or response text. A missing upstream, failed completion, missing usage or restart failure produces a nonzero exit code. The command never substitutes a mock upstream for a failed real provider.

Verified on 2026-11-15 (Asia/Saigon): two real Cockpit E2E runs completed (four provider calls total), including a rerun after the redaction fix. JSON and SSE each used 11 input / 5 output / 16 total tokens matching Neon. The latest SSE arrived in 3 chunks / 9 parsed events. Both records survived a process restart in each run. Both newly issued test keys were revoked. Between runs, a migration rerun preserved the first client's key and both usage rows, including their row fingerprints. The isolated automated suite passed 28 tests, and the production dependency audit reported zero known vulnerabilities at verification time. The security review reproduced and fixed credential redaction in JSON property names, with JSON and SSE regressions. The forwarding and streaming implementation is unchanged.

Task 0.2.6 baseline, 2026-11-16 (Asia/Saigon): the development runtime uses a separate restricted Neon login with no memberships, `neon_superuser`, object ownership, schema/database CREATE or TEMP rights. Baseline live permission-denial checks, real JSON/SSE/persistence/restart, Neon mock smoke and 29 automated tests passed. Migrations/provisioning retain a separate privileged direct credential. The current runtime-only ARM64 installation, policy checks and verification gates are in [deploy/STAGING.md](deploy/STAGING.md). The operator has completed read-only VPS inspection; remote installation, HTTPS/systemd tests, effective firewall/tailnet policy and restoration remain unverified. No public deployment is approved.

## Deployment

Compose starts only PostgreSQL, bound to localhost with a named volume. Avoid `docker compose down -v` when retaining data. Encrypt database backups and verify restores. Run migrations as a trusted schema owner; give runtime a least-privilege role with SELECT on clients/keys/schema_migrations and SELECT/INSERT/UPDATE on usage, without schema mutation rights.

```powershell
docker build -t ai-api-gateway:local .
```

The image runs Node 24 as a non-root user, includes compiled code and migrations, and excludes `.env` and tests. Administrative migration/bootstrap/revoke operations stay on trusted Windows with `.env.admin`; never add privileged credentials to the running Gateway service. Supply runtime secrets through the deployment secret store. Image build validation requires a running Docker engine. The current Oracle ARM64 staging path uses native systemd rather than Docker.

Inside a gateway container, set `HOST=0.0.0.0`, publish only `127.0.0.1:3000:3000`, and use the database service DNS name. Container loopback differs from host loopback. The local development provider is simplest with the gateway running natively; for a container deployment, configure a provider reachable over HTTPS. Plain HTTP is intentionally allowed only to loopback. Never publish port 62509 or bind the local provider publicly.

For Oracle private staging use Tailscale Serve only after reviewing the complete effective tailnet policy. Do not open public HTTPS or Gateway ports. The older Nginx/certificate/UFW templates are not part of this deployment path. Identity does not trust forwarded IP headers. Avoid unrestricted CORS and body/authorization logging. Pin image digests and scan images if using the alternative container workflow.

No VPS deployment is performed. Real deployment requires access details and explicit approval.

### Windows development checklist

1. Work only in `D:\cockpit-api-server`; do not overwrite or copy secrets from `D:\cockpit-api-poc`. Use Node.js 24 and `npm ci` with the checked-in lockfile.
2. Confirm `.env` has the restricted pooled Neon runtime URL, verified TLS, the existing hash secret, and Cockpit's local `/v1` base URL. Put the unpooled privileged URL for the same branch/database only in `.env.admin` on trusted Windows. Keep Cockpit and NestJS bound to loopback. Keep both files out of Git, Docker contexts, transcripts and backups unless encrypted. Inspect their ACLs locally and restrict access to the developer/service account and required administrators.
3. Before a migration, create a Neon branch/backup and review all pending SQL. Run `npm run migrate`, `npm test`, `npm run test:neon`, and then `npm run test:e2e:real`. The first two cloud test commands have different upstreams: `test:neon` uses a mock, while `test:e2e:real` uses Cockpit and incurs provider usage.
4. Start Cockpit with its existing development workflow; do not expose port 62509. Start NestJS with `npm run start:dev` and check `Invoke-RestMethod http://127.0.0.1:3000/health`. This endpoint proves process liveness only. Use authenticated usage and database monitoring to check dependencies.
5. For `EADDRINUSE`, inspect `Get-NetTCPConnection -LocalPort 3000 -State Listen` and its owning process. Stop a known previous gateway from its terminal with Ctrl+C, or use `$env:PORT='3001'` for a separate development instance. Do not terminate an unidentified process.
6. Keep the sanitized real-E2E evidence. Test credentials created by the runner are revoked after verification; provision an intentional client separately for interactive use and deliver its one-time bootstrap key securely. Never use `Tee-Object` or transcript logging around bootstrap.

### Private Linux VPS staging

Follow [deploy/STAGING.md](deploy/STAGING.md) for the exact PowerShell/Ubuntu commands and security gates. Checkpoint A was completed by the operator on Ubuntu ARM64; this kit makes no remote changes. The runtime-only installer never migrates and needs no admin URL. It verifies immutable release contents, installs production dependencies natively, seals files as root, and runs Neon preflight before systemd startup. A separate loopback-only mock service provides JSON/incremental SSE with deterministic usage. First smoke uses an SSH tunnel, then private Tailscale Serve after policy review. No public ports or Funnel are authorized. Backup restoration and remote security checks remain open gates.

Local preparation results, including the intermittent pre-existing disconnect test and remaining remote gates, are recorded in [deploy/READINESS.md](deploy/READINESS.md).

```powershell
npm run mock:staging
# Separate terminal, with a protected client-only env file and an unused state filename:
# node --env-file=PROTECTED_CLIENT_ENV scripts/staging-smoke.cjs http://127.0.0.1:3000 before .test-data/mock-state.json
```

The standalone mock needs no real provider credential and makes no outbound requests. `scripts/staging-smoke.cjs` uses only a client key, never database/admin credentials; its `after` phase verifies retained usage after an operator restart. Do not run cloud load/failure tests against Cockpit.


## Task 1.1 manual source inventory

> Historical milestone record. See current local setup above for the active migration and role requirements.

Customer inference now requires an eligible assigned source. Global UPSTREAM_API_KEY is a legacy configuration value and is never a routing fallback. A syntactically valid model with no eligible assignment returns 503. GET /v1/models returns a deduplicated, sorted local catalog from eligible assigned sources, without contacting providers or creating inference usage. GET /api/usage retains its customer-scoped response fields.

Apply additive 002_sources.sql using the existing migration runner and a schema owner on the intended isolated database. Migration 001 is unchanged. Run deploy/least-privilege.sql for gateway_runtime. Create a separate restricted source_admin login and apply deploy/source-admin-privileges.sql with the owner. SOURCE_ADMIN_DATABASE_URL is used only by source-* CLI commands. Provisioning existing customers and TNS keys still uses the existing bootstrap/revoke CLI. Do not provide administrative connection strings to the Gateway process.

Credential settings must be provisioned through protected environment configuration or a secret manager. SOURCE_ENCRYPTION_KEYS is a JSON object mapping versions to independent random 32-byte keys encoded as 64 hexadecimal characters. SOURCE_ENCRYPTION_VERSION selects the current write version. SOURCE_FINGERPRINT_KEY is a separate random 32-byte hexadecimal key, distinct from every encryption key and the customer key hash secret. Never commit actual values. Missing or invalid configuration causes source import/decryption to fail safely. AES-256-GCM uses a fresh 12-byte nonce and binds the source UUID and version as authenticated data.

For encryption rotation, retain old versions for reading, select a new version for writes, then re-encrypt existing records through a controlled maintenance operation before removing old keys. That maintenance command is outside this milestone. Keep the fingerprint key stable for duplicate detection. Changing it requires an atomic inventory-wide fingerprint recomputation and duplicate validation. Backups need the corresponding keys stored separately.

Connection policies are deployment-controlled environment settings. SOURCE_PUBLIC_BASE_URLS is a JSON array of exact normalized HTTPS base URLs, for example ["https://provider.example/v1"]. Other paths on that origin are rejected. SOURCE_PUBLIC_ORIGINS is retired and its presence fails configuration validation. Public destinations must resolve exclusively to permitted public IPs. SOURCE_INTERNAL_ENDPOINTS is a JSON array such as [{"baseUrl":"http://127.0.0.1:62510/v1","addresses":["127.0.0.1"]}]. Each internal base URL and every resolved IP must match this explicit entry. Use narrow approved Cockpit/private endpoint entries in deployment configuration. CLI metadata cannot enable a policy. Requests use the verified IP with the original hostname for HTTP Host and TLS verification. Redirects fail and upstream paths are fixed to /responses appended to the approved base path.

Build before invoking the CLI. Source metadata is a JSON argument containing name, provider, baseUrl, models and optional expiresAt. Credential input is stdin only. The placeholder example below assumes the protected environment is already configured. Replace the UUID placeholders with IDs returned by the commands.

```powershell
npm run build
# Supply the credential from a protected input mechanism, never as an argument.
Get-Content -Raw -LiteralPath '<PROTECTED_CREDENTIAL_FILE>' | node dist/cli.js source-import '{"name":"Source A","provider":"cockpit","baseUrl":"https://provider.example/v1","models":["model-a"]}'
node dist/cli.js source-list
node dist/cli.js source-assign '<CUSTOMER_UUID>' '<SOURCE_UUID>' 100
node dist/cli.js source-assignments '<CUSTOMER_UUID>'
node dist/cli.js source-end '<ASSIGNMENT_UUID>'
node dist/cli.js source-replace '<ASSIGNMENT_UUID>' '<NEW_SOURCE_UUID>' 50
node dist/cli.js source-disable '<SOURCE_UUID>'
```

One customer may hold several active assignments. Each source has at most one active assignment, enforced by a partial unique index. Lower numeric priority wins within a source type. MANUAL precedes EXTERNAL_PURCHASED regardless of priority, then priority, assignment creation timestamp and assignment UUID break ties. No automatic allocation, provider validation, quota detection or POST retries occur. Import creates MANUAL sources. The schema supports EXTERNAL_PURCHASED for future procurement.

Ending or replacing targets an assignment UUID and retains history. Replacement rolls back fully if the new source cannot be assigned. Existing in-flight requests keep their recorded source and assignment. Eligibility is evaluated when selecting a source. Disable/end affects subsequent selections and does not forcibly terminate existing streams. Listing availability derives from ACTIVE status, expiry and absence of any assignment history. Sources with prior history remain restricted to their sole historical Customer; see the Task 1.2 Final Patch policy below. Key validity/quota must be managed operationally during this milestone.

CLI actors are recorded as developer-cli. This is a trusted operator label, not authenticated Admin identity or full Admin RBAC. Task 1.2 reuses SourceAdminService for the protected Admin HTTP API documented below. Operational statuses other than DISABLED currently require controlled administrative DB maintenance. Source credentials are never returned by list, usage or CLI operations. Customer usage remains metadata-only and contains no prompts.


Final patch admission uses migration 003_request_admission.sql. Source selection is provisional. UsageRepository.start calls public.admit_request to revalidate the Customer/key, active assignment, source status, expiry and exact model while holding SHARE row locks. The function inserts started usage in the same autocommitted statement. Admission commits before upstream DNS/network I/O. Assignment end/replace and source disable conflict with those locks. Already admitted streams retain attribution and may finish. A failed insert rolls back admission and prevents forwarding. The SECURITY DEFINER function uses qualified public tables and search_path=pg_catalog,pg_temp. PUBLIC execution is revoked; deploy/least-privilege.sql grants EXECUTE to gateway_runtime without inventory UPDATE rights. Apply migrations with the trusted schema owner, never runtime or source_admin.

ProviderService initializes encryption and connection policy once at application startup. Changing keys or allowlists requires application restart. Decrypted credentials remain request-local. DNS results are validated once and the connection lookup returns only that pinned address, with explicit family and autoSelectFamily disabled. Cancellation ends the wait for DNS and prevents a later connection, although an operating-system DNS lookup already in progress may finish in the background.

## Task 1.2 — Admin Authentication & Management API

> Historical milestone record. See current local setup above for the active migration and startup checks.

Đây là milestone kỹ thuật nội bộ. Task 1.1 được giữ nguyên: Source `DEDICATED`, nhiều Source và nhiều Customer API Key cho một Customer, định tuyến MANUAL trước EXTERNAL_PURCHASED, admission nguyên tử và lịch sử attribution. Chưa có Product Catalog, Entitlement, Credit, thanh toán, tự động cấp/mua Source hoặc Dashboard.

### Thiết lập và bootstrap

Task 1.2 thêm `004_admin_management.sql`; Final Patch thêm `005_admin_session_safety.sql`. Không sửa migrations 001–004 đã áp dụng. Migration thêm `admin_users`, `admin_sessions`, `admin_audit_logs`, `clients.updated_at`, `api_keys.label` và các index phục vụ session/audit/usage. `updated_at` của Customer cũ ban đầu là thời điểm migration. Role được lưu dạng text để có thể mở rộng; policy hiện chỉ chấp nhận `ADMIN` đang active.

Thực hiện bằng Developer trên môi trường đã chuẩn bị, không chạy bằng tài khoản HTTP:

1. Build và chạy migration bằng schema owner qua cấu hình `.env.admin` đã bảo vệ: `npm run migrate`.
2. Tạo login riêng `gateway_runtime`, `source_admin` qua công cụ quản trị DB; không cấp ownership, membership hoặc thuộc tính elevated.
3. Ở checkpoint Task 1.2, sau migration 005, chạy `deploy/least-privilege.sql`, sau đó `deploy/source-admin-privileges.sql` bằng owner trên đúng DB. Dùng mục thiết lập hiện tại cho checkout mới. Cả hai script thu hồi quyền CREATE/TEMP từ PUBLIC.
4. Runtime dùng `DATABASE_URL` của `gateway_runtime`. Đặt `ADMIN_DATABASE_URL` của `source_admin` trong cấu hình được bảo vệ. Không đặt owner/direct URL trong môi trường HTTP. CLI Source vẫn dùng `SOURCE_ADMIN_DATABASE_URL` riêng theo quy ước Task 1.1.
5. Bootstrap một Admin bằng stdin. Không có đăng ký Admin công khai, không chấp nhận password trong arguments.

Ví dụ Bash với login giả; password được nhập ẩn, không ghi vào shell history:

```bash
npm run build
read -r -s -p 'Admin password: ' TNS_BOOTSTRAP_PASSWORD
printf '\n'
printf '%s' "$TNS_BOOTSTRAP_PASSWORD" | node --env-file-if-exists=.env.admin dist/cli.js admin-bootstrap operator@example.test
unset TNS_BOOTSTRAP_PASSWORD
```

CLI trả `{ "id": "<ADMIN_UUID>", "login": "operator@example.test" }`, không trả password/hash. Password dài tối thiểu 12 ký tự và tối đa 1024 byte UTF-8. Bootstrap dùng advisory transaction lock, từ chối nếu đã có bất kỳ Admin nào, kể cả disabled; các lần bootstrap đồng thời chỉ một lần thành công. Thêm Admin, đổi mật khẩu, khôi phục và mở khóa tài khoản hiện cần quy trình Developer tin cậy, chưa có API cho các chức năng này.

`ADMIN_DATABASE_URL` không có: Admin API không hoạt động (503 với login/session hợp lệ về định dạng); Gateway vẫn chạy. Khi có URL, ứng dụng kiểm tra role lúc khởi động và từ chối owner, elevated role, membership, DDL/TEMP hoặc quyền sửa audit/Admin accounts. Pool Admin riêng, tối đa 5 connection, statement timeout 10 giây. Pool Gateway không được truy cập bảng Admin/session/audit. Hai pool trong cùng tiến trình NestJS giới hạn quyền từng connection, không cung cấp cách ly hoàn toàn giữa các tiến trình.

### Bảo mật authentication

Password dùng Argon2id với memory 64 MiB, 3 passes, parallelism 1, salt ngẫu nhiên do thư viện tạo. Thư viện `argon2` có [tài liệu chính thức](https://github.com/ranisalt/node-argon2). Unknown login và sai password đều được verify bằng Argon2id và trả cùng lỗi 401. Session opaque `adm_` có 32 byte ngẫu nhiên; DB chỉ lưu SHA-256, không lưu token gốc. Session hết hạn, revoked, Admin disabled hoặc role khác ADMIN bị từ chối ở mỗi lần xác thực. Logout revoke session hiện tại. Khi Developer disable Admin bằng trusted DB operation, trigger revoke mọi session chưa revoked và tăng `session_version`; re-enable không phục hồi token cũ. Login mới phải qua kiểm tra version và cấp session có khóa đồng bộ với disable; Argon2id chạy trước khi lấy khóa. Developer cũng có thể revoke session bằng maintenance tin cậy. Chưa có API quản lý toàn bộ session hay tác vụ tự dọn session cũ.

`ADMIN_SESSION_TTL_SECONDS`: mặc định 28800 (8 giờ), cho phép 60–604800. `ADMIN_LOGIN_LIMIT`: mặc định 10 request/15 phút trên normalized login, IP có ngân sách gấp 3. Đếm cả login thành công, hash IP/login trong bộ đếm, tối đa 10000 entry; từ chối khi đầy, dọn entry hết hạn khi có request. Tối đa 4 password verification đồng thời trên mỗi process. Bộ đếm reset khi restart và không đồng bộ giữa replica; cần edge rate limiting khi triển khai nhiều instance. Không có Redis hoặc distributed limiter trong milestone này.

Khi `NODE_ENV=production`, mọi Admin route yêu cầu HTTPS. Với TLS termination, đặt `ADMIN_TRUST_PROXY` bằng IP/CIDR cụ thể của proxy (ví dụ `127.0.0.1/32`), chặn truy cập trực tiếp từ bên ngoài và để proxy ghi đè forwarded headers. Không tin `X-Forwarded-Proto` từ client không qua proxy tin cậy. Chưa xác minh triển khai proxy/TLS thực tế trong Task 1.2.

Tất cả response có `Cache-Control: no-store`; Admin JSON body tối đa 32 KiB, DTO từ chối field lạ. Không ghi request body, Authorization hoặc credential vào log. Dashboard tương lai không được lưu token nhạy cảm trong localStorage/sessionStorage hay nơi lưu trữ browser không an toàn; cần thiết kế browser session riêng trước khi tích hợp.

### REST contract

Ngoại trừ login, mọi endpoint bên dưới yêu cầu `Authorization: Bearer <ADMIN_SESSION_TOKEN>` và Admin active với role ADMIN. Customer API Key không được dùng làm session Admin; session Admin không dùng được ở Gateway.

| Method | Endpoint | Input / ý nghĩa |
| --- | --- | --- |
| POST | `/admin/auth/login` | `{login,password}`; không cần session |
| POST | `/admin/auth/logout` | `{}`; revoke session hiện tại |
| GET | `/admin/auth/me` | Admin metadata an toàn |
| POST | `/admin/customers` | `{name}` |
| GET | `/admin/customers` | `search,active,limit,offset` |
| GET | `/admin/customers/:customerId` | Chi tiết Customer |
| PATCH | `/admin/customers/:customerId` | `{name?,active?}`; cần ít nhất một field |
| POST | `/admin/customers/:customerId/api-keys` | `{label?,expiresAt?}` |
| GET | `/admin/customers/:customerId/api-keys` | `limit,offset`; chỉ metadata |
| POST | `/admin/customers/:customerId/api-keys/:apiKeyId/revoke` | `{}`; kiểm tra ownership |
| POST | `/admin/sources` | `{name,provider,baseUrl,apiKey,models,expiresAt?}` |
| GET | `/admin/sources` | `name,provider,sourceType,model,status,assigned,available,limit,offset` |
| GET | `/admin/sources/approved-endpoints` | Chỉ Base URL và tên policy; không trả resolved address allowlist |
| GET | `/admin/sources/:sourceId` | Metadata Inventory an toàn |
| POST | `/admin/sources/:sourceId/disable` | `{}`; giữ nguyên lịch sử assignment |
| GET | `/admin/customers/:customerId/sources` | `limit,offset`; cả assignment hiện tại và lịch sử |
| POST | `/admin/customers/:customerId/sources` | `{sourceId,priority?}` |
| POST | `/admin/customers/:customerId/sources/import-and-assign` | Source import body và `priority?` |
| POST | `/admin/customers/:customerId/sources/:assignmentId/replace` | `{sourceId,priority?}` |
| POST | `/admin/customers/:customerId/sources/:assignmentId/end` | `{}` |
| GET | `/admin/usage` | `customerId,apiKeyId,sourceId,assignmentId,model,status,from,to,limit,offset` |
| GET | `/admin/customers/:customerId/usage` | Cùng filters, luôn giới hạn theo Customer trong URL |
| GET | `/admin/audit-logs` | `action,adminId,targetType,targetId,from,to,limit,offset` |

POST thành công trả 201; GET/PATCH trả 200. List trả `{data: [...], limit: 50, offset: 0}`, sắp xếp mới nhất trước theo created_at rồi UUID; không trả total. `limit` mặc định 50, tối đa 100; `offset` tối đa 100000. Boolean query dùng `true`/`false`; JSON boolean dùng kiểu boolean. UUID bắt buộc hợp lệ. Timestamp dùng ISO 8601 có timezone; `expiresAt` phải ở tương lai, `from<=to`. Priority là integer 32 bit, mặc định 100, số nhỏ ưu tiên hơn. Model ID có 1–200 ký tự theo quy tắc Task 1.1; mỗi import tối đa 200 model. Tên/label/provider tối đa 200 ký tự. Source type filter: MANUAL/EXTERNAL_PURCHASED; import chỉ tạo MANUAL. Source status: ACTIVE/DISABLED/EXHAUSTED/EXPIRED/INVALID; HTTP chỉ hỗ trợ thao tác chuyển sang DISABLED. Usage status: started/completed/incomplete/failed/cancelled/timeout.

Lỗi an toàn: 400 input/UUID/filter sai hoặc field không cho phép; 401 authentication sai; 403 HTTPS không đạt yêu cầu; 404 resource/ownership không tồn tại; 409 trùng credential, Source đã assigned, Customer disabled hoặc xung đột transaction; 413 body quá lớn; 429 login bị giới hạn; 503 lỗi service/DB/audit. Không trả lỗi PostgreSQL, stack hoặc secret. Ví dụ: `{"error":{"message":"Invalid authentication","type":"authentication_error"}}`.

### Ví dụ request/response giả lập

Các placeholder `<...>` phải thay bằng UUID/token thực tế. Đây là dữ liệu tổng hợp, không phải thông tin upstream đã được kiểm chứng. Mọi request sau login có header Bearer Admin; chỉ request tới Gateway dùng TNS Customer API Key.

```http
POST /admin/auth/login
Content-Type: application/json

{"login":"operator@example.test","password":"Synthetic-password-for-example-only"}
```

```json
{"token":"<ADMIN_SESSION_TOKEN>","tokenType":"Bearer","expiresAt":"2026-11-25T16:00:00.000Z"}
```

```http
POST /admin/customers
Authorization: Bearer <ADMIN_SESSION_TOKEN>
Content-Type: application/json

{"name":"Synthetic Customer"}
```

```json
{"id":"<CUSTOMER_UUID>","name":"Synthetic Customer","active":true,"created_at":"2026-11-25T08:00:00.000Z","updated_at":"2026-11-25T08:00:00.000Z"}
```

```http
POST /admin/customers/<CUSTOMER_UUID>/api-keys
Authorization: Bearer <ADMIN_SESSION_TOKEN>
Content-Type: application/json

{"label":"Technical universal key","expiresAt":"2027-01-01T00:00:00Z"}
```

```json
{"id":"<API_KEY_UUID>","customerId":"<CUSTOMER_UUID>","apiKey":"<ONE_TIME_TNS_CUSTOMER_KEY>","label":"Technical universal key","expiresAt":"2027-01-01T00:00:00.000Z"}
```

Raw Customer key chỉ có trong response phát hành. Listing trả `id,client_id,label,active,expires_at,revoked_at,created_at`; không hash/raw key. Không có binding từ key tới Source. Customer nhận TNS Gateway Base URL và TNS key; không nhận upstream URL/key.

```http
POST /admin/sources
Authorization: Bearer <ADMIN_SESSION_TOKEN>
Content-Type: application/json

{"name":"Codex Source 01","provider":"cockpit","baseUrl":"http://approved-cockpit-host:62509/v1","apiKey":"<SYNTHETIC_UPSTREAM_KEY>","models":["codex-model-a"]}
```

Response: `{"id":"<SOURCE_UUID>"}`. Base URL ví dụ chỉ được chấp nhận nếu Developer đã cấu hình chính xác trong trusted internal policy; Admin không sửa allowlist. Import không gọi provider, không kiểm chứng credential/quota. Credential tiếp tục dùng AES-256-GCM, unique HMAC fingerprint và key version trong DB; HTTP không trả ciphertext, nonce, tag, fingerprint hay key version.

```http
POST /admin/customers/<CUSTOMER_UUID>/sources
Authorization: Bearer <ADMIN_SESSION_TOKEN>
Content-Type: application/json

{"sourceId":"<SOURCE_UUID>","priority":100}
```

Response: `{"id":"<ASSIGNMENT_UUID>"}`.

```http
POST /admin/customers/<CUSTOMER_UUID>/sources/import-and-assign
Authorization: Bearer <ADMIN_SESSION_TOKEN>
Content-Type: application/json

{"name":"Antigravity Source 01","provider":"cockpit","baseUrl":"http://approved-cockpit-host:62509/v1","apiKey":"<ANOTHER_SYNTHETIC_UPSTREAM_KEY>","models":["antigravity-model-a"],"priority":100}
```

Response: `{"sourceId":"<SECOND_SOURCE_UUID>","assignmentId":"<SECOND_ASSIGNMENT_UUID>"}`. Source vẫn nằm trong Inventory chung; import + assignment + audit cùng một transaction, bất kỳ lỗi nào cũng rollback toàn bộ.

```http
POST /admin/customers/<CUSTOMER_UUID>/sources/<ASSIGNMENT_UUID>/replace
Authorization: Bearer <ADMIN_SESSION_TOKEN>
Content-Type: application/json

{"sourceId":"<REPLACEMENT_SOURCE_UUID>","priority":50}
```

Response: `{"id":"<NEW_ASSIGNMENT_UUID>"}`. Chỉ kết thúc assignment được chỉ định, giữ assignment khác và TNS Customer API Key. Source mới không dùng được thì rollback assignment cũ. Actor tạo/kết thúc assignment là `admin:<AUTHENTICATED_ADMIN_UUID>`; CLI giữ nhãn `developer-cli` và không giả mạo HTTP Admin audit.

```http
GET /admin/usage?customerId=<CUSTOMER_UUID>&sourceId=<SOURCE_UUID>&status=completed&limit=20&offset=0
Authorization: Bearer <ADMIN_SESSION_TOKEN>
```

```json
{"data":[{"id":"<REQUEST_UUID>","client_id":"<CUSTOMER_UUID>","customer_name":"Synthetic Customer","api_key_id":"<API_KEY_UUID>","api_key_label":"Technical universal key","source_id":"<SOURCE_UUID>","source_name":"Codex Source 01","source_provider":"cockpit","source_assignment_id":"<ASSIGNMENT_UUID>","requested_model":"codex-model-a","endpoint":"/v1/responses","status":"completed","http_status":200,"input_tokens":"2","output_tokens":"1","total_tokens":"3","duration_ms":12,"created_at":"2026-11-25T08:00:00.000Z","completed_at":"2026-11-25T08:00:00.012Z"}],"limit":20,"offset":0}
```

Token bigint được `pg` trả dạng string; token không xác định giữ `null`. Không có tính tiền hoặc trừ Credit. Customer `/api/usage` vẫn chỉ đọc dữ liệu của chính mình và giữ response fields Task 1.1.

Inventory trả `assigned`, `ever_assigned`, `allocation_state`, `history_conflict`, `assignment_id`, `customer_id`, `customer_name` và `available` được suy ra từ metadata cục bộ. `available` nghĩa là ACTIVE, chưa hết hạn và chưa từng có assignment; không biểu thị upstream khỏe hoặc còn quota. Account riêng không chứng minh quota độc lập. Không có allocation state mutable mới.

### Audit và giới hạn vận hành

Mỗi HTTP mutation nhạy cảm ghi một audit event với Admin ID từ session, action, target type/UUID, timestamp và metadata xây dựng theo allowlist (Customer/Source/Assignment ID, priority hoặc tên field thay đổi). Các action: `customer.create`, `customer.update` (bao gồm status), `api_key.issue`, `api_key.revoke`, `source.import`, `source.disable`, `source.assign`, `source.import_and_assign`, `source.replace`, `source.end`. Audit và mutation cùng connection/transaction; lỗi INSERT audit rollback mutation. Role ứng dụng chỉ SELECT/INSERT audit, không UPDATE/DELETE/TRUNCATE. Không có database-level bất biến đối với migration owner; owner vẫn là trust boundary.

Kết thúc assignment không chứng minh account upstream an toàn để giao Customer khác: provider có thể còn conversation, response, file hoặc dữ liệu Customer cũ. Không có tự động recycling. Final Patch chặn assign/replace sang Customer khác nếu Source có bất kỳ lịch sử Customer khác; CLI dùng cùng policy. Chỉ sole historical Customer được assign lại khi Source vẫn đủ điều kiện. Source có lịch sử nhiều Customer bị từ chối assign, routing và admission mới. Không có reset/override; assignment isolation trong PostgreSQL không bảo đảm upstream data isolation. `available` không phải chứng nhận upstream health hoặc data cleanup.

Request được admission trước disable/end/replace được phép hoàn tất với attribution cũ. Admission mới tiếp tục qua `public.admit_request`; migration 005 giữ các khóa/kiểm tra của migration 003 và bổ sung từ chối lịch sử Source nhiều Customer, không mở quyền admission cho Admin role. Chưa bổ sung health/quota monitoring, failover, adapter provider hoặc procurement. Test Codex/Antigravity chỉ chứng minh định tuyến credential với mock Responses API tương thích, không xác minh provider thật.

Xem kết quả kiểm thử, acceptance checklist và phạm vi chưa kiểm chứng ở `IMPLEMENTATION.md`. Không commit hoặc deploy tự động trong Task 1.2.


### Task 1.2 Final Patch — lịch sử Source, session disable và grants

`allocation_state` có ba giá trị thống nhất cho HTTP và CLI:

| Giá trị | Ý nghĩa | `available` |
| --- | --- | --- |
| NEVER_ASSIGNED | Không có assignment history | true nếu ACTIVE và chưa hết hạn |
| CURRENTLY_ASSIGNED | Có active assignment | false |
| PREVIOUSLY_ASSIGNED | Có history nhưng không có active assignment | false; sole historical Customer vẫn có thể assign lại |

`ever_assigned` cho biết Source đã có history, `history_conflict` cho biết history có nhiều Customer. Các field đều derive từ `source_assignments`, không có allocation state mutable mới. Filter `available=true` chỉ trả Source chưa từng assigned và đủ điều kiện cục bộ. Lịch sử nhiều Customer không được tự sửa/xóa để vượt qua policy; không có account cleanup hoặc reuse override. Error 409 không lộ Customer trước đó. Check history nằm sau Source row lock trong transaction dùng chung của assign/replace/CLI, không nằm riêng ở controller. Source replacement lỗi giữ nguyên assignment cũ và không có success audit.

Migration 005 thêm `admin_users.session_version`, trigger `admin_disable_sessions` và hai function SECURITY DEFINER: `revoke_admin_sessions_on_disable()` và `issue_admin_session(uuid,uuid,text,timestamptz,text,bigint)`. Trigger revoke session trong cùng transaction disable và xử lý cả trusted DB UPDATE; migration cũng revoke session chưa revoked của Admin đang disabled. Session issuance khóa SHARE trên Admin row sau Argon2id, kiểm tra active/role/password hash/version đã verify. Disable giữ row lock xung đột với issuance; version chặn login đã verify trước một vòng disable/re-enable. Các function qualify bảng `public`, search_path chỉ `pg_catalog,pg_temp`, PUBLIC không có EXECUTE. Chỉ restricted Admin role được EXECUTE issuance, không được INSERT session trực tiếp hoặc UPDATE Admin account. Gateway không được EXECUTE issuance/trigger.

Grants cuối chỉ cho Admin đọc Source metadata và Customer key metadata, không SELECT Source `credential`, `nonce`, `auth_tag`, `fingerprint`, `key_version` hoặc `api_keys.key_hash`. INSERT credential/hash vẫn được phép cho import/issuance. Gateway giữ quyền đọc credential cần để forward. Startup Admin kiểm tra cả table/column privileges hiệu lực, quyền function và CREATE trên các user schema; cấu hình thừa quyền bị từ chối.

Hai privilege script chạy transaction và có thể lặp lại: xóa cả table ACL lẫn column ACL của role đích và PUBLIC trên danh sách bảng dự án rồi cấp lại quyền cần thiết. Không sửa memberships/ownership để hợp thức hóa role unsafe; role như vậy bị từ chối. CREATE bất ngờ trong schema khác cũng bị từ chối, không tự đổi schema đó. Script không còn cấp TEMP cho các login không liên quan.

Bước triển khai cần Developer thực hiện sau review: tạm dừng Admin traffic/process cũ, backup/review migration 005 trên môi trường được phép, chạy migration bằng owner, chạy lại **cả hai** grants script rồi khởi động code mới. Không sửa SQL/checksum migrations 001–004. PUBLIC CREATE/TEMP bị thu hồi trên database hiện tại và CREATE trên schema public; các role khác từng dựa vào quyền PUBLIC này có thể cần DBA cấp quyền tường minh sau review. PUBLIC grants trên bảng/function dự án bị thu hồi; không thay quyền schema/bảng không thuộc dự án. Không có lệnh triển khai remote nào được chạy trong Final Patch này.

Bộ regression đổi các fixture từng chuyển Source sang Customer khác thành assertion 409, vẫn giữ kiểm tra rollback, concurrent exclusivity và in-flight attribution. SSE replacement mock hỗ trợ cùng synthetic model; chưa có product-specific replacement authorization. Xem báo cáo Final Patch cuối `IMPLEMENTATION.md` để biết kết quả test và các giới hạn còn lại.

## Task 1.3 — Product Catalog, Entitlements and Credit

> **Billing foundation only.** Live `POST /v1/responses` and `GET /v1/models` continue to use Task 1.2 admission and routing. Live Gateway traffic has no Entitlement enforcement, Credit billing, or Universal/Restricted policy enforcement. Commercial access requires Task 1.4.

### Catalog and Entitlement lifecycle

- A Product defines a service and owns globally unique public model IDs. `OPENAI_RESPONSES` is the sole protocol. Model and Product identities are stable. Operational deactivation takes them out of new selection while preserving historical rights.
- A Plan is a sale identity under one Product. Publishing creates a complete Plan Version with exact initial Credit, duration, XTR price, and model-to-tariff rights in one transaction. The most recent publication supersedes the previous one. Retiring a Plan or version closes new grants and preserves purchased terms. A pending package can still activate on its historical version if coverage is sufficient.
- Each manual grant creates an independently owned Entitlement. The default is `PENDING_ACTIVATION` with zero Credit. Pass `activate: true` for a single transaction that either grants and activates or rolls back both. Activation sets `starts_at <= database time < expires_at`, allocates Credit exactly once, and requires coverage for every included model. Expiry and exhaustion are derived. Revocation blocks new holds and selection while allowing an existing hold to be resolved.
- A Source mapping declares compatibility. Eligibility requires an active Customer, an active unexpired assigned Source with valid dedicated ownership, an active Product and Model, an active mapping that agrees with `supported_models`, and a Base URL approved by the current `UpstreamPolicy`. The application and trusted CLI derive the snapshot from deployment configuration. Coverage is a metadata check without network or DNS work. Transport still validates destinations, pins IPs, and verifies TLS.
- Activation, selection, detail coverage, replacement and mapping changes use the same eligibility rules. New assignments and inventory availability also require an approved Base URL. Removing an endpoint from the deployment policy after restart removes its coverage and keeps existing grants, dates and Credit history. Security-driven Source disablement and assignment ending remain available.

`credit_availability` is derived independently of lifecycle for both list and detail responses.

| Posted | Reserved | Lifecycle condition | Credit availability |
| ---: | ---: | --- | --- |
| 100 | 0 | ACTIVE | AVAILABLE |
| 100 | 80 | ACTIVE | AVAILABLE |
| 100 | 100 | ACTIVE | FULLY_RESERVED |
| 0 | 0 | EXHAUSTED | NO_CREDIT |
| Any valid balance | Any valid hold | PENDING_ACTIVATION, EXPIRED or REVOKED | INELIGIBLE |

```text
Product 1──* Product Model 1──* Model Tariff
Product 1──* Plan 1──* Plan Version 1──* Plan Version Model ── Product Model + Model Tariff
Source 1──* Source Model Mapping *──1 Product Model
Customer 1──* Source Assignment *──1 Source
Customer 1──* API Key ── optional preferred Entitlement of the same Customer
Customer 1──* Entitlement *──1 Plan Version
Entitlement 1──* Credit Ledger / Credit Reservation
Credit Reservation ── exact Plan Version Model + Model Tariff
```

### Key policies and package selection

| Policy | Preferred Entitlement | Auto-switch | Internal behavior |
| --- | --- | --- | --- |
| UNIVERSAL | None | true | Choose the first eligible package |
| UNIVERSAL | Specified | true | Try the preferred package, then eligible alternatives |
| UNIVERSAL | Specified | false | Only the preferred package is eligible |
| RESTRICTED | Required | false | Only the specified package is eligible |

Remaining combinations are invalid. A preference always belongs to the Key's Customer. Existing and newly issued Keys default to Universal with automatic switching enabled. Admin issuance, listing, and policy updates expose `live_gateway_policy_enforced: false`.

The internal selection service validates the Customer, Key, public model, immutable model right, tariff, validity window, available Credit, and assigned Source coverage. It uses preference, earliest expiry, Entitlement creation time, then UUID. Compatible Sources are ordered MANUAL first, then lower assignment priority, earlier assignment creation time, and assignment UUID. Estimated cost may be evaluated independently for each candidate's tariff. Selection returns safe IDs and the declared upstream model ID, without changing a preference or a balance. The result is a read-only candidate. Task 1.4 must revalidate and reserve in the eventual admission transaction.

### Credit precision and idempotency

- **1 Credit = 1,000,000 microcredits.** PostgreSQL `BIGINT` stores balances, ledger deltas, holds, prices, and rates. API Credit amounts, exact integer prices in XTR, and tariff rates use decimal strings. Use digits for non-negative values and a leading minus for debit adjustments. The absolute positive limit is `9223372036854775807`; signed storage also has a lower bound of `-9223372036854775808`. Positive fields reject zero when required. An amount that would overflow storage or go below reserved Credit is rejected.
- Rates are **microcredits per 1,000,000 tokens** for each input/output component. Required token counts and rates are exact non-negative integers. The calculation adds both products before a single ceiling division by 1,000,000. A zero rate must be explicitly configured. Token-based selection proposes a 1-microcredit hold for a zero estimate to meet the positive hold contract; actual settlement may be zero.
- Available Credit equals posted balance minus held Credit. The append-only ledger contains `GRANT`, `ADJUSTMENT`, and positive-charge `USAGE_DEBIT` events. A `HELD` reservation becomes either `SETTLED` or `RELEASED`. Settlement debits the actual charge and removes the entire hold. Zero settlement and release add no ledger row. An over-hold settlement rejects atomically and retains the hold.
- Ledger pagination orders by `entry_no DESC`. The positive entry number is unique per Entitlement and is allocated while the Entitlement row is locked. It is returned as a decimal string. `created_at` records entry time using `clock_timestamp()`. Migration 007 reconstructs old entry numbers when recorded balance transitions uniquely determine each next entry. Ambiguous or inconsistent history aborts the migration atomically for review.
- Grant references are unique per Customer; replay compares Plan Version, trimmed reason, and immediate activation flag. Activation is keyed by Entitlement and preserves its original dates. Adjustment references are unique per Entitlement, compare signed amount and trimmed reason, and return the original ledger entry. Reservation references are global logical request IDs; replay compares Entitlement, model, tariff, and hold amount. Matching terminal operations replay; conflicting state or charge returns a conflict. Admin identity comes from the authenticated session. Financial replays add no audit or ledger entries.

### Admin API additions

All 28 added routes use the existing Admin session Bearer token and transport guards. The Admin API has 51 routes in total. Lists support `limit` (1–100) and `offset` (0–100,000). UUIDs below are placeholders.

| Method | Path | Purpose | Audit action |
| --- | --- | --- | --- |
| POST | `/admin/products` | Create a Product | `PRODUCT_CREATE` |
| GET | `/admin/products` | List Products | — |
| GET | `/admin/products/:productId` | Get a Product | — |
| PATCH | `/admin/products/:productId` | Update display fields or operational status | `PRODUCT_UPDATE` |
| POST | `/admin/products/:productId/models` | Create a public Responses model | `PRODUCT_MODEL_CREATE` |
| GET | `/admin/products/:productId/models` | List Product Models | — |
| PATCH | `/admin/products/:productId/models/:modelId` | Set model operational status | `PRODUCT_MODEL_UPDATE` |
| GET | `/admin/sources/:sourceId/model-mappings` | List Source compatibility declarations | — |
| POST | `/admin/sources/:sourceId/model-mappings` | Map a Source to a public model | `SOURCE_MODEL_MAPPING_CREATE` |
| PATCH | `/admin/sources/:sourceId/model-mappings/:modelId` | Change or disable a mapping | `SOURCE_MODEL_MAPPING_UPDATE` |
| POST | `/admin/products/:productId/models/:modelId/tariffs` | Create an immutable tariff version | `MODEL_TARIFF_CREATE` |
| GET | `/admin/products/:productId/models/:modelId/tariffs` | List tariff versions | — |
| POST | `/admin/products/:productId/plans` | Create a Plan identity | `PLAN_CREATE` |
| GET | `/admin/products/:productId/plans` | List Product Plans | — |
| GET | `/admin/plans/:planId` | Get Plan and current sale version | — |
| PATCH | `/admin/plans/:planId` | Update display name or sale status | `PLAN_UPDATE` |
| POST | `/admin/plans/:planId/versions` | Publish a complete version and supersede the prior version | `PLAN_VERSION_PUBLISH` |
| GET | `/admin/plans/:planId/versions` | List published and retired versions | — |
| GET | `/admin/plans/:planId/versions/:versionId` | Get version, rights and tariffs | — |
| POST | `/admin/plans/:planId/versions/:versionId/retire` | Retire a published version | `PLAN_VERSION_RETIRE` |
| POST | `/admin/customers/:customerId/entitlements` | Grant a package with optional activation | `ENTITLEMENT_GRANT` + `ENTITLEMENT_ACTIVATE` when requested |
| GET | `/admin/customers/:customerId/entitlements` | List Customer Entitlements | — |
| GET | `/admin/customers/:customerId/entitlements/:entitlementId` | Get balances, terms and coverage | — |
| POST | `/admin/customers/:customerId/entitlements/:entitlementId/activate` | Activate and allocate initial Credit | `ENTITLEMENT_ACTIVATE` |
| POST | `/admin/customers/:customerId/entitlements/:entitlementId/revoke` | Revoke future eligibility and retain history | `ENTITLEMENT_REVOKE` |
| GET | `/admin/customers/:customerId/entitlements/:entitlementId/ledger` | List immutable ledger entries | — |
| POST | `/admin/customers/:customerId/entitlements/:entitlementId/adjustments` | Post a signed Credit adjustment | `CREDIT_ADJUSTMENT` |
| PATCH | `/admin/customers/:customerId/api-keys/:apiKeyId/policy` | Set a Customer API Key policy | `API_KEY_POLICY_UPDATE` |

Representative grant request and selected response fields.

```json
{
  "planVersionId": "00000000-0000-4000-8000-000000000001",
  "operationReference": "fixture-grant-001",
  "reason": "Synthetic package grant",
  "activate": false
}
```

```json
{
  "id": "00000000-0000-4000-8000-000000000002",
  "status": "PENDING_ACTIVATION",
  "lifecycle_condition": "PENDING_ACTIVATION",
  "credit_availability": "INELIGIBLE",
  "balance_units": "0",
  "reserved_units": "0",
  "available_units": "0",
  "starts_at": null,
  "expires_at": null
}
```

A Restricted policy request assigns the package to a Key owned by the same Customer.

```json
{
  "policyType": "RESTRICTED",
  "preferredEntitlementId": "00000000-0000-4000-8000-000000000002",
  "autoSwitch": false
}
```

### Local setup and validation

Run `npm ci`, `npm run build`, `npm test`, `npm run check:secrets`, and `git diff --check`. The tests run on isolated embedded PostgreSQL. They verify clean migration, upgrades from populated migrations 005 and 006, repeatable grants and real startup with restricted roles. For manual setup use the current local instructions above, including both grants scripts after 007.

`gateway_runtime` retains the live Gateway data path privileges. `source_admin` manages catalog information and uses narrow database functions for financial Admin actions. The migration owner runs DDL. Both runtime pools are in the same NestJS process. The internal reservation foundation is exercised using the isolated test owner connection. Neither application role can execute reservation mutations.

Coverage mutations take the coverage advisory lock before conflicting rows. HTTP and CLI assignment take the Customer lock before the Source lock and acquire no coverage advisory lock. Replacement locks Customer, old Assignment and target Source in that order. It compares coverage at one database timestamp captured after the target lock wait, so natural expiry before that point does not count as replacement loss. Assignment checks Source expiry again after insert waits. Activation takes the coverage lock before Customer, Entitlement, Assignment and Source rows. Financial operations lock the Entitlement before a reservation terminal transition. Live Gateway admission retains its existing lock path.
