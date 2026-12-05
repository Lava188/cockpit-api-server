# Development history and former README

> This archive preserves the former root README. Earlier checkpoint commands refer to their original layouts. For current startup and downloads see the [product README](../README.md#development-setup).

The Admin Dashboard lives in [`frontend/`](../frontend/README.md) with independent frontend tooling and API-backed Catalog, Source Inventory, Customers, Commerce and Operations workspaces. See [Task 2.2R](task-2.2r-source-driven-model-access.md) for the Source-driven Catalog and Owner acceptance. See the [Task 2.2 report](task-2.2-catalog-management.md) for historical Catalog acceptance evidence.

## Current application layout and Windows startup

Task 2.6 introduces complimentary subscription grants, simpler Catalog forms, operator-local monitoring dates and consistent lifecycle and access summaries. This checkout requires migrations through **`040_lifecycle_access.sql`**. See the [Vietnamese operator guide](operator-guide.md) for Docker engine, SQL readiness and startup checks. [Task 2.6 report](task-2.6-system-simplification-ui-ux.md)

The Owner approved Task 2.5 Operations & Monitoring on local staging. That acceptance used **`035_operations_monitoring.sql`**. The selected Overview range showed **16 completed executions and 110,521 finalized tokens**, including the four Task 2.4 executions and 20,720 tokens. Gateway mode was **Off**, with backend and database **Ok** and readiness **Unavailable**. [Owner acceptance evidence](task-2.5-operations-monitoring.md#owner-staging-acceptance) · [Rollout checklist](task-2.5-operations-monitoring.md#owner-rollout-and-acceptance)

Migration **034** was the final Task 2.4 schema checkpoint. The Owner accepted the real authorized HTTPS workflow on local staging and approved the final Allocation dashboard. The live run finalized four requests totaling **20,720 tokens**, with correct attribution and zero Credit charges. [Owner acceptance record](task-2.4-customers-commerce-management.md#owner-observed-staging-acceptance)

Task 2.1 separated `backend/` and `frontend/` without a root npm workspace at accepted commit `57ad19fb1f450a8b49b68ad2440c263a3c9ec4b4`. [Reorganization verification](task-2.1-closeout-reorganization.md)

```text
cockpit-api-server/
  .agents/skills/           local installed skills (not committed)
  backend/                 NestJS source, migrations, tests, scripts, deploy, npm package
  frontend/                React dashboard, design, fonts, tests, npm package
  docs/                    shared and historical records
  docker-compose.yml       existing PostgreSQL orchestration
  .env, .env.admin         existing ignored private files, not moved
  .env.example, .env.admin.example
  AGENTS.md, IMPLEMENTATION.md, README.md
```

PostgreSQL is the existing healthy `cockpit-api-server-postgres-1` container (`postgres:18-bookworm`) using `cockpit-api-server_postgres_data:/var/lib/postgresql`, with only `127.0.0.1:5432` published. Compose stays at the same root, preserving the project name `cockpit-api-server`. No container or volume recreation is needed. A read-only configuration check is `docker compose config --quiet` from the root. Do not reset the database or apply migrations for this reorganization.

Start the backend on Windows with PostgreSQL running:

```powershell
Set-Location D:\cockpit-api-server\backend
npm.cmd run start:staging
```

On the first checkout or after the backend lockfile changes, run `npm.cmd ci --ignore-scripts` from `backend/`. The staging command loads the Owner-managed environment from the repository root in a child PowerShell session, then builds and starts the backend from `backend/` at **http://127.0.0.1:3000** with Gateway execution off. Run the same command in any new terminal.

For environments already configured, `npm run start:dev` builds and starts the backend and `npm run start` runs the existing build. Process environment takes precedence over `.env`. Runtime and CLI resolve the original root `.env`, while the migrate/bootstrap/revoke npm scripts load `../.env.admin`. Extracted releases and Docker resolve their application-local `.env` when used, with deployment-supplied environment taking precedence.

Frontend, in a separate terminal (do not load backend secrets into this terminal):

```powershell
Set-Location D:\cockpit-api-server\frontend
npm.cmd ci --ignore-scripts
npm.cmd run dev
```

Frontend: **http://127.0.0.1:5173/**. Its proxy remains fixed to loopback port 3000; no CORS or API-path changes.

### Shop TNS Admin Desktop

The Owner accepted Windows x64 connection setup, sign-in, Overview and Settings against local staging. The corrected Windows installer includes responsive wrapping for all four Settings cards. macOS and the approved remote HTTPS deployment remain pending. [Installer, checksum and acceptance record](task-2.7-desktop-application.md)

From `frontend/`, run `npm.cmd run tauri dev` for native development or `npm.cmd run tauri build -- --target x86_64-pc-windows-msvc --bundles nsis -- --locked` for the Windows x64 installer. The development command starts Vite on port 5173. The installed application bundles the dashboard and connects directly to the selected Backend. Keep the local Backend and PostgreSQL running for staging. Select **Remote server** and enter the approved HTTPS origin once a VPS has been deployed separately. [Prerequisites, release outputs and Owner acceptance](task-2.7-desktop-application.md)

Build/test commands (no staging access):

```powershell
Set-Location D:\cockpit-api-server\backend
npm.cmd run build
node --test --test-concurrency=1 test/database.test.cjs test/release.test.cjs
# Historical full suites remain available as npm.cmd test / run test:integration / run test:remote.
# Embedded-Postgres fixtures rehydrate their bundled native binaries when needed.

Set-Location D:\cockpit-api-server\frontend
npm.cmd run typecheck
npm.cmd run build
npm.cmd test
```

For a separately approved database lifecycle only, use `npm.cmd run migrate`, `npm.cmd run bootstrap -- <name>` and `npm.cmd run revoke -- <id>` from `backend/`. Use the task-specific Owner rollout before changing staging. Privilege SQL is now `backend/deploy/least-privilege.sql` and `backend/deploy/source-admin-privileges.sql`; the preserved setup/verification npm commands run from `backend/`. Release packaging runs from `backend/` and writes new artifacts under `backend/release/`, leaving existing root `release/` untouched. It remains allowlisted and secret-checked. Docker backend build: `docker build -t shop-tns-backend:local ./backend` from the root. Compose currently defines PostgreSQL only; no new backend service was added.

Root `node_modules/`, `dist/`, `.test-data/`, `release/`, and generated-only `admin-dashboard/` were retained. Root `node_modules/` and `dist/`, plus `admin-dashboard/node_modules/` and `admin-dashboard/dist/`, are obsolete for the new commands and can be removed by the Owner after runtime acceptance. Preserve root `.test-data/` and `release/` unless their evidence/artifacts are separately reviewed. New test evidence is written under `backend/.test-data/`.

<a name="roadmap-after-task-24"></a>

## Historical roadmap after Task 2.4

This table records the plan at that checkpoint. See the [current roadmap](../IMPLEMENTATION.md#current-roadmap) for outstanding work.

| Task | Scope |
| --- | --- |
| 2.5 | Operations & Monitoring, accepted on local staging at migration 035 |
| 2.6 | Catalog simplification, complimentary subscription grants and dashboard refinement. [Task 2.6 report](task-2.6-system-simplification-ui-ux.md) |
| 2.7 | Windows Desktop core accepted. [Implementation and acceptance](task-2.7-desktop-application.md) |
| 3 | Next implementation milestone. Telegram Shop, Payment and Automated Fulfillment in `telegram-bot/` |
| 4 | VPS deployment |
| 5 | Automated Source Procurement in `backend/src/procurement/` |

## Historical checkpoints and reference instructions

The material below retains prior acceptance evidence and command examples. Backend-relative paths there now refer to `backend/`; use the startup instructions above for this checkout. Prior production/cloud gates remain separate.

## Shop TNS · Current development workflow

Shop TNS is a Subscription shop for external AI access. The ordinary Gateway defaults to execution mode off (authenticated 503 on model discovery and inference). Task 1.7 demonstrated real internal JSON/SSE inference and Native Codex use on Owner staging. This is not commercial production acceptance. [Task 1.7 acceptance](task-1.7-operational-acceptance.md) · [Windows runbook](task-1.7-operational-gateway-windows-runbook.md) · [Ordinary Admin contract](admin-api-contract.md) · [Release gates](mvp-release-gates.md)

On Windows, run `npm run test:remote` for the local B.1–B.3, Cockpit and supplier black-box suites. They use synthetic evidence, mock upstreams and temporary PostgreSQL. For a supplier credential, start with the offline preview. Each real discovery or inference plan requires specific test authorization and interactive approval. LOCAL_REAL is an optional, separate Ollama workflow. [Windows supplier runbook](task-1.5.8-cockpit-windows-runbook.md) · [Optional LOCAL_REAL runbook](task-1.5.5b4-ubuntu-runbook.md)

Standalone NestJS 12.5 / TypeScript service for Node.js 24. The existing `D:\cockpit-api-poc` is untouched. The provider adapter uses pinned native HTTP(S) connections and exact allowlisted base URLs; no provider-specific credentials belong in business modules.

## Task 1.5.4G — Nghiệm thu end-to-end Shop TNS

`npm test` và `npm run test:integration` chạy G01–G16 với PostgreSQL tạm, Admin và Customer HTTP dùng role hạn chế, synthetic payment và provider loopback. Bộ test kiểm tra luồng từ stock đến Usage cùng các ca tranh chấp, rollback và phục hồi. Ordinary Gateway giữ maintenance. Real payment vẫn disabled và commercial release cần duyệt riêng. [Hồ sơ nghiệm thu Task G](task-1.5.4g-end-to-end-acceptance.md)

## Task 1.5.4F — Usage Persistence & Gateway Integration

Gateway NestJS cô lập chạy JSON/SSE với Subscription tổng hợp và provider loopback. Worker fixture phục hồi metadata. Migration 024 bổ sung `observed_outcome` cho Admin, gồm bằng chứng đến muộn và trạng thái áp dụng. Customer tiếp tục đọc Usage theo quyền hiện có. Gateway thông thường giữ 503 sau xác thực. Checkpoint hiện hành dùng migration 024 và hai grants script đồng phiên bản. [Thiết kế Task F](task-1.5.4f-usage-persistence-gateway-integration.md)

## Task 1.5.4E — Execution Admission và Dispatch Authority

Component fixture cô lập nhận Identity đã xác thực, ghi attribution theo dedicated allocation và cấp một dispatch intent qua PostgreSQL. Transport dùng credential đã ràng buộc để gửi một POST đến mock loopback. Admin có thể đọc metadata qua `GET /admin/executions`. Gateway HTTP giữ 503 sau xác thực. [Thiết kế Task E](task-1.5.4e-execution-admission-dispatch.md)

## Task 1.5.4D — Verified Payment, Dedicated Allocation và Subscription

Harness cô lập ghi payment fact synthetic, commit rồi tự chạy fulfillment. Một fulfillment thành công chuyển chính claim đã giữ sang `ALLOCATED`, tạo một Subscription ACTIVE và một Restricted TNS API Key mặc định. Với năm allowance, checkout và fulfillment cho tồn kho `5 → 4 → 4`. Lỗi ghi cục bộ để lại payment fact và nghĩa vụ xử lý. Validity bắt đầu từ thời điểm thanh toán thành công của verifier tin cậy.

Admin đọc metadata tại `GET /admin/payments`, `GET /admin/payments/:paymentId`, `GET /admin/fulfillment/obligations`, `GET /admin/allocations` và `GET /admin/orders/:orderId/allocation`. Key hash chỉ dùng xác thực. Khôi phục quyền truy cập trong harness dùng reissue có ủy quyền cho cùng Subscription. [Thiết kế Task 1.5.4D](task-1.5.4d-dedicated-allocation-fulfillment.md)

## Task 1.5.4C — Dynamic Inventory và Source Reservation

Admin có thể đọc số allowance đủ điều kiện theo Plan tại `GET /admin/plans/:planId/inventory` và đọc Order tại `GET /admin/orders`, `GET /admin/orders/:orderId`, `GET /admin/inventory/reservations`. Stock tính từ compatibility, allowance distinct và claim đang blocking. `purchaseEnabled` vẫn là `false`. [Thiết kế và hợp đồng Admin API](task-1.5.4c-dynamic-inventory-reservation.md)

Luồng fixture giữ chỗ đúng lúc checkout. Hạn mặc định 600 giây. Worker tự trả claim khi hết hạn và chưa từng mở quyền thanh toán. Nếu có khả năng đã phát hành yêu cầu thanh toán, claim tiếp tục blocking trong reconciliation. Từ năm allowance đủ điều kiện, checkout làm stock còn bốn. Hết hạn an toàn trả lại năm khi Source vẫn phù hợp. Poll mặc định 5 giây và có thể trễ do DB, lock hoặc worker outage.

Worker cô lập kiểm tra deadline theo chu kỳ mặc định 5 giây. Nếu một Order lỗi khi ghi sự kiện hết hạn, claim vẫn giữ chỗ và Order vào lịch retry riêng. Các Order khác vẫn được xử lý. Backoff lên đến 300 giây và giữ nguyên deadline thanh toán.

Synthetic checkout và worker chỉ hoạt động trong harness cô lập.

## Task 1.5.4B — Source Identity & Compatibility

Admin có thể import Source qua `POST /admin/sources`, liên kết Account và allowance upstream, khai báo profile, nộp digest bằng chứng và xác minh bằng thao tác riêng. Credential được mã hóa trước khi ghi. Source mới bắt đầu ở trạng thái `IDENTITY_UNRESOLVED`. Source cũ giữ nguyên metadata, credential và lịch sử.

Admin đọc lịch sử tại `GET /admin/sources/:sourceId/profiles` và xem kết quả tương thích theo Plan Version tại `GET /admin/sources/:sourceId/compatibility/:planVersionId`. `sources.status` thể hiện trạng thái vận hành. `available` là metadata lịch sử và `current_version_id` phản ánh Catalog F01. Preview phân biệt tương thích, điều kiện vận hành, điều kiện Catalog và điều kiện sơ bộ của allowance. Fixture tổng hợp chỉ dùng để kiểm thử. [Thiết kế và hợp đồng Admin API](task-1.5.4b-source-identity-compatibility.md)

Security disable qua HTTP và `source-disable` tiếp tục dùng `public.source_disable(uuid)`. Pending grant, assign, import-and-assign, replace, end và các thao tác ghi mapping cũ tiếp tục trả **503** sau xác thực. Các CLI `source-import`, `source-assign`, `source-replace` và `source-end` vẫn bị vô hiệu hóa. JSON/SSE qua `POST /v1/responses` và discovery qua `GET /v1/models` tiếp tục trả **503** sau xác thực. Chức năng hiện hành dừng ở preview kỹ thuật trước checkout.

Checkpoint B kết thúc ở migration **016**. Legacy Source cần profile hiện hành đã được review và allowance không tranh chấp để xác định phạm vi alias. Tranh chấp canonical không được tự động xóa. Các phần bên dưới ghi lại những checkpoint trước đây. [Tài liệu chuyển tiếp A.1](task-1.5.4a1-transition.md)

## Task 1.5.3 — Preserved technical foundation

Public `POST /v1/responses` and `GET /v1/models` remain **503 after authentication**. No Subscription execution, dedicated Source allocation or activation is enabled. Legacy financial execution remains disabled.

Implemented internally:

- `SubscriptionAuthorization` and migration 013 provide read-only commercial candidates from authenticated server identity, revalidating Customer/Key ownership, activity/expiry/revocation, Key policy, Subscription interval and requested immutable Model Right. A candidate always reports `executionAuthorized:false`; there is no candidate HTTP endpoint.
- Purchased PUBLISHED or RETIRED versions retain rights when Category/Plan/Tier stop new sales. Only operational Product/requested Model availability is required. F01 all-model eligibility for **new grants** remains unchanged.
- `GatewayTransport` is unregistered and tested only with synthetic Responses-compatible upstreams. It reuses encrypted Source credentials, pinned DNS/IP, hostname/TLS, redirect rejection and sanitization, supports bounded JSON and incremental SSE, preserves caller output caps and attempts no automatic POST retry.
- Non-financial Usage extraction distinguishes valid, missing, invalid, conflicting and incomplete observations. Unknown counts remain NULL; duplicates do not add usage. Normalized execution outcomes and a metadata-only monitoring interface contain no charges or active persistence sink.

Strict SSE now always serializes sanitized parsed JSON, including when duplicate raw properties were discarded by JSON parsing. It sanitizes again after model normalization. Supported `event`/`id`/numeric `retry` metadata is rebuilt safely; comments and unknown fields are omitted, CRLF/multiline data becomes canonical LF/single-line JSON, and one JSON-escape layer in metadata is normalized before redaction. Recognized terminal responses require a response object, consistent header/type, and matching nested status/object when present. Invalid or contradictory terminals stop the stream with incomplete outcome and unknown Usage; generic errors cannot authorize Usage. Historical permissive parser mode retains its compatibility behavior. These safeguards cover the reviewed synthetic Responses contract, not arbitrary semantic exfiltration or unknown provider encodings.

No production DispatchAuthority exists. Task 1.5.4 must supply dedicated Entitlement-owned verified allowance/Source allocation, protected activation, atomic durable admission, single-use committed dispatch and non-financial persistence before transport can enter the application graph. TypeScript contracts alone do not authorize execution. Full native Agent/tool/state protocol compatibility and workload-limit review are Task 1.5.5.

Apply migrations through **014** and both grants scripts in an isolated local database. Startup rejects stale checkpoints or excessive permissions. Gateway gains only EXECUTE on the read-only candidate function; no catalog table or Source credential reads. Migrations 001–012 are unchanged. Infrastructure rate/body/time/response/frame bounds remain in place; no new commercial quotas are added.

See [dependency audit](subscription-gateway-dependency-audit.md), [future integration design](subscription-gateway-integration.md) and [test classification](subscription-gateway-test-inventory.md). Validation uses local PostgreSQL and synthetic loopback providers only.

## Task 1.5.2 — Historical Subscription catalog checkpoint

Admin can configure Category → Product → Service Tier → Plan → Plan Version. A new Product requires an active Category. A Plan fixes one Tier and one duration in exact seconds. Publishing snapshots the Tier name, code, description and requirements with the exact XTR integer price and immutable model access policy. The dashboard publishes Source-driven access by default. Earlier versions keep their explicit model rights. A new publication retires the previous current version atomically. Existing purchased terms and rights are immutable.

New commercial records are `SUBSCRIPTION`. Historical `LEGACY_CREDIT` records retain their original values, Ledger order and authorized read access. Subscription versions have `credit_units: null`. Explicit Subscription Model Rights have `tariffId: null`. Source-driven versions have an empty `model_rights` array and an explicit `INHERIT_SOURCE` policy. Pending Subscription Entitlements have `credit_applicable: false`, NULL wallet and validity fields, and `source_allocation_status: "NOT_IMPLEMENTED"`.

| Admin route | Contract |
| --- | --- |
| `POST /admin/categories`, `GET /admin/categories`, `GET/PATCH /admin/categories/:categoryId` | Create, list, inspect and update Category metadata or status |
| `POST /admin/products`, `PATCH /admin/products/:productId` | Set `categoryId` on new or existing Products |
| `POST/GET /admin/products/:productId/service-tiers`, `GET/PATCH /admin/products/:productId/service-tiers/:tierId` | Manage Product-scoped Tiers. PATCH `status` to `DISABLED` to stop new commercial use. |
| `POST /admin/products/:productId/plans`, `POST/GET /admin/plans/:planId/versions`, `GET /admin/plans/:planId/versions/:versionId` | Configure stable Plan identity, publish and read immutable purchased terms |
| `POST /admin/plans/:planId/versions/:versionId/retire` | Retire a version without altering purchased terms |
| `POST/GET /admin/customers/:customerId/entitlements`, `GET /admin/customers/:customerId/entitlements/:entitlementId` | Grant independently, read scoped history, or replay a grant with the same Customer reference and terms |
| `POST /admin/customers/:customerId/entitlements/:entitlementId/revoke` | Revoke a pending grant while retaining history |

Representative synthetic Tier requirements and publication DTOs follow. Capability identifiers are unique lowercase labels of up to 64 characters, at most 32 per Tier. The two descriptive references accept up to 160 characters each. These fields declare requirements for future verification and perform no quota enforcement.

```json
{"code":"SYNTH_PLUS","name":"Synthetic Plus","requirements":{"requiredCapabilities":["response.streaming"],"usageAllowanceRef":"synthetic-allowance","resetPolicyRef":"synthetic-reset"}}
```

```json
{"serviceTierId":"00000000-0000-4000-8000-000000000001","durationSeconds":604800,"priceAmount":"250","currency":"XTR","modelRights":[{"productModelId":"00000000-0000-4000-8000-000000000002"}]}
```

The publication Tier and duration must match the Plan. `priceAmount` is an exact nonnegative decimal string. Grant with `planVersionId`, `operationReference` and `reason`. Omitting `activate` or setting it to `false` creates a pending grant. `activate: true` returns 409 and creates no grant. The standalone `/activate` endpoint remains 503 even when Customer-level Source coverage exists. Tariff creation, Credit adjustments and financial resolution remain disabled.

For a new grant, the Customer and catalog must be active and the Subscription version must be the current published version. The version must include at least one Model Right. Every included Product Model must belong to the Plan's Product, be active and use the supported `OPENAI_RESPONSES` protocol. If any included model is unavailable, a new grant returns HTTP 409 (`Operation conflict`). Plan list and detail both return `current_version_id: null` while the catalog is ineligible for sale. Customer eligibility is checked during the grant.

Version GET continues to expose published terms and Model Rights for historical reads. Disabling a model preserves existing Entitlements and allows equivalent grant retries to return the original Entitlement. A conflicting retry returns HTTP 409. Re-enabling every required model makes the same published version available again when the other catalog conditions hold.

Gateway execution and discovery still return authenticated **503**. New Subscription grants create no Credit, API Key, Source allocation or execution rows. Owned pending Entitlements may be configured as preferred by Universal and Restricted keys. The API continues to report `live_gateway_policy_enforced: false`.

Task 1.5.4A.1 introduced migration **014**. Current local setup applies all migrations through **022** and both grants scripts. Sales eligibility uses local catalog data. Dedicated Source allocation and compatibility verification use exact Product/Tier requirements, model mappings, capabilities, Source validity, upstream allowance/reset and canonical allowance identity. Production payment and execution are deferred.

## Task 1.5.1 — Historical maintenance checkpoint

> Historical record. Catalog publication remains supported; new pending grants are disabled by Task 1.5.4A.1.

New AI execution and model discovery are temporarily unavailable. Valid TNS API keys receive a generic HTTP 503 from `POST /v1/responses` (JSON and SSE) and `GET /v1/models`. Authentication, per-Customer abuse limits and body-size bounds still apply. These requests create no new Usage, reservations or debits and send no upstream POST.

Admin historical inspection remains available, including Entitlement detail, Ledger, Usage and billing reconciliation GET routes. Admin POST routes for tariff creation, Plan Version publication, Entitlement grants and activation, Credit adjustments and billing resolution return 503 after authentication. Retiring an existing Plan Version, revoking access, configuring catalog metadata and managing Source inventory remain available. `live_gateway_policy_enforced` is `false` during maintenance. No Subscription Authorization or Source-to-Entitlement allocation is active.

Apply both revised grants scripts after migration 010 in an isolated environment. Existing live Task 1.4 processes and workers must be stopped before any authorized future transition. The new app rejects old role privileges at startup. `gateway_runtime` can authenticate and read Customer-scoped history. `source_admin` retains historical reads and non-financial inventory/access controls. Neither role can run legacy admission, settlement, recovery or reconciliation. `billing-recover` is unavailable and no financial worker starts.

Existing HELD reservations, charges, evidence and resolutions remain in place. Any persistent environment requires a separately approved plan for unresolved records before deployment. The six `BILLING_*` settings are historical and have no effect on maintenance. The Task 1.3/1.4 sections below describe historical milestones.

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

As the owner, create the `gateway_runtime` and `source_admin` roles with `LOGIN NOINHERIT` and password authentication. Give each login its own password and keep owner access in the provisioner. For fresh provisioning, apply both current grants scripts after migration **034**. Substitute the configured owner and database names if they differ from the Compose defaults.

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

> Historical milestone record. The `test:neon` command below belongs to that checkpoint. Use the current local setup above for migration and ACL requirements.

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
| GET | `/v1/models` | Bearer client key | HTTP 503 during maintenance |
| POST | `/v1/responses` | Bearer client key | HTTP 503 during maintenance, no upstream call |
| GET | `/api/usage?limit=50&offset=0` | Bearer client key | This client's records, limit 1–100, offset 0–100000 |

Use an issued Gateway key for historical Usage access. CORS is disabled.

```powershell
$headers = @{ Authorization = "Bearer $env:GATEWAY_CLIENT_KEY" }
Invoke-RestMethod 'http://127.0.0.1:3000/api/usage?limit=10' -Headers $headers
```

The retained JSON/SSE transport supports bounded frame parsing, backpressure, cancellation, credential redaction and no automatic POST retries. It is isolated from HTTP execution during maintenance.

## Usage and failures (historical live workflow)

The following describes records created before maintenance. The current Gateway only serves authenticated historical Usage reads.

Each authenticated, validated, non-throttled gateway call gets an internal `X-Request-Id` and a durable `started` row before contacting upstream. Rejected authentication, validation and throttling do not contact upstream or create usage rows. Records contain client/key IDs, endpoint, requested model, state, HTTP status, nullable token counts, duration and timestamps. No prompts, responses, credentials, reasoning payloads or provider headers are saved.

JSON usage comes from the upstream response; streaming usage comes only from `response.completed`. Missing counts remain SQL NULL. EOF without completion is `incomplete`, disconnect is `cancelled`, deadline is `timeout`. A stream's HTTP status stays 200 after headers are sent even if its final state is unsuccessful. HTTP errors before headers return sanitized 4xx/429 where suitable, 502 for provider auth/server/network failures, or 504 on deadline. Transport failures after headers close the connection; callers must verify completion.

Crashes or final persistence failures can leave `started` rows with unknown counts and no completion timestamp. Treat these as unfinished, never zero-token completions. A start-record failure prevents the provider call. In Task 1.4 a valid provider result is delivered even when financial finalization is temporarily unavailable; the reservation and durable evidence support recovery. Forwarded stream events cannot be withdrawn. This is not an exactly-once billing ledger. `/health` is liveness; monitor database access and unfinished records separately.

## Configuration

| Variable | Meaning |
| --- | --- |
| `HOST` / `PORT` | Default `127.0.0.1:3000` for initial use |
| `UPSTREAM_BASE_URL` / `UPSTREAM_API_KEY` | Optional legacy fixture settings. Source administration uses the trusted endpoint policy and encrypted per-Source credentials. |
| `DATABASE_URL` | Runtime PostgreSQL connection string; use Neon pooled endpoint; verified TLS enforced for Neon |
| `DATABASE_DIRECT_URL` | Privileged unpooled URL for migrations/bootstrap/revoke; local `.env.admin` or protected admin-only process environment; never in the application service |
| `API_KEY_HASH_SECRET` | High-entropy secret of at least 32 characters, used for HMAC-SHA256 hashes |
| `ALLOWED_MODELS` / `REQUEST_TIMEOUT_MS` | Retained legacy/test configuration. Maintenance does not dispatch upstream. |
| `RATE_LIMIT_RPM` | Shared per-Customer abuse guard on authenticated Gateway routes, default 60 |
| `BODY_LIMIT_BYTES` | JSON body maximum, default 1048576; upstream JSON limit is 16 MiB |

Keys have 256 bits of secure random entropy and only keyed hashes are stored. Single-instance rate limits use `@nestjs/throttler` in-memory storage and reset on restart. Multiple instances require shared storage such as Redis and coordinated connection/concurrency limits. Add edge abuse limits for unauthenticated requests before public exposure. The MVP limits request starts, not simultaneous streams or token spend.

## Verification

```powershell
npm run build
npm test
npm run test:integration
```

Tests use mock upstreams and isolated real PostgreSQL clusters in `.test-data`. The `embedded-postgres` dev dependency supplies binaries; Windows uses `pg_ctl` to drop an administrator token, and Linux should run as a regular user. The helper automatically hydrates required binary links. No global service or OS user is installed. Test passwords are random and clusters are removed after success. Interrupted tests can leave directories; stop the corresponding test cluster before removal. Allow sufficient disk space.

`npm test` runs the active contract plus compatible upgrade and unit regressions. `npm run test:integration` runs the active integration group, including LOCAL_REAL. `npm run test:remote` selects six local remote-integration suites and excludes the optional LOCAL_REAL workflow. All groups run sequentially. `scripts/test-maintenance.cjs` records the active groups and the historical suites pinned to earlier snapshots.

### Real end-to-end verification (Task 0.2)

> Historical evidence. The following commands belong to the old checkpoint and are inactive in Task 1.5.1.

```powershell
npm run test:e2e:real
```

This is an explicit opt-in **real provider** test, separate from `npm test` and `test:neon`. It makes two small potentially billable requests, one JSON and one SSE, through a fresh compiled NestJS process using the configured local Cockpit upstream and real pooled Neon. Each request asks for a short reply with `max_output_tokens: 64`. It checks completed responses, incremental SSE delivery, exact upstream token counts against Neon, and authenticated usage after stopping and starting the NestJS process. It uses a free loopback port and leaves an existing server on port 3000 alone.

The command first inventories existing clients/keys. It can reuse a valid `GATEWAY_CLIENT_KEY` supplied through the local process environment. Database hashes cannot recover a raw key. If no usable raw key is available, the command invokes the existing `dist/cli.js bootstrap` with a 24-hour expiry and captures its credential output **in memory**, never in a log or report. It revokes only that newly issued key in `finally`. The test client and usage records remain as audit evidence; unrelated records are not changed. A supplied existing key is never revoked by the test. Bootstrap/revoke require trusted provisioning privileges, so run this verification with a dedicated test/admin environment before switching production to a restricted runtime role.

Sanitized results are written to `.test-data/real-e2e-latest.json` (Git/Docker ignored). The report contains statuses, request IDs, token counts and timings; it contains no API keys, connection strings, prompts or response text. A missing upstream, failed completion, missing usage or restart failure produces a nonzero exit code. The command never substitutes a mock upstream for a failed real provider.

Verified on 2026-11-15 (Asia/Saigon): two real Cockpit E2E runs completed (four provider calls total), including a rerun after the redaction fix. JSON and SSE each used 11 input / 5 output / 16 total tokens matching Neon. The latest SSE arrived in 3 chunks / 9 parsed events. Both records survived a process restart in each run. Both newly issued test keys were revoked. Between runs, a migration rerun preserved the first client's key and both usage rows, including their row fingerprints. The isolated automated suite passed 28 tests, and the production dependency audit reported zero known vulnerabilities at verification time. The security review reproduced and fixed credential redaction in JSON property names, with JSON and SSE regressions. The forwarding and streaming implementation is unchanged.

Task 0.2.6 baseline, 2026-11-16 (Asia/Saigon): the development runtime uses a separate restricted Neon login with no memberships, `neon_superuser`, object ownership, schema/database CREATE or TEMP rights. Baseline live permission-denial checks, real JSON/SSE/persistence/restart, Neon mock smoke and 29 automated tests passed. Migrations/provisioning retain a separate privileged direct credential. The current runtime-only ARM64 installation, policy checks and verification gates are in [deploy/STAGING.md](../backend/deploy/STAGING.md). The operator has completed read-only VPS inspection; remote installation, HTTPS/systemd tests, effective firewall/tailnet policy and restoration remain unverified. No public deployment is approved.

## Deployment

Compose starts only PostgreSQL, bound to localhost with a named volume. Avoid `docker compose down -v` when retaining data. Use both current grants scripts as the trusted schema owner. Runtime roles have read-only access to historical usage and cannot write request or financial records.

```powershell
docker build -t ai-api-gateway:local .
```

The image runs Node 24 as a non-root user, includes compiled code and migrations, and excludes `.env` and tests. Administrative migration/bootstrap/revoke operations stay on trusted Windows with `.env.admin`; never add privileged credentials to the running Gateway service. Supply runtime secrets through the deployment secret store. Image build validation requires a running Docker engine. The current Oracle ARM64 staging path uses native systemd rather than Docker.

Inside a gateway container, set `HOST=0.0.0.0`, publish only `127.0.0.1:3000:3000`, and use the database service DNS name. Container loopback differs from host loopback. The local development provider is simplest with the gateway running natively; for a container deployment, configure a provider reachable over HTTPS. Plain HTTP is intentionally allowed only to loopback. Never publish port 62509 or bind the local provider publicly.

For Oracle private staging use Tailscale Serve only after reviewing the complete effective tailnet policy. Do not open public HTTPS or Gateway ports. The older Nginx/certificate/UFW templates are not part of this deployment path. Identity does not trust forwarded IP headers. Avoid unrestricted CORS and body/authorization logging. Pin image digests and scan images if using the alternative container workflow.

No VPS deployment is performed. Real deployment requires access details and explicit approval.

### Windows development checklist (historical Task 1.4 workflow)

> Use the current local setup and maintenance tests above. The following records the previous checklist.

1. Work only in `D:\cockpit-api-server`; do not overwrite or copy secrets from `D:\cockpit-api-poc`. Use Node.js 24 and `npm ci` with the checked-in lockfile.
2. Confirm `.env` has the restricted pooled Neon runtime URL, verified TLS, the existing hash secret, and Cockpit's local `/v1` base URL. Put the unpooled privileged URL for the same branch/database only in `.env.admin` on trusted Windows. Keep Cockpit and NestJS bound to loopback. Keep both files out of Git, Docker contexts, transcripts and backups unless encrypted. Inspect their ACLs locally and restrict access to the developer/service account and required administrators.
3. Before a migration, create a Neon branch/backup and review all pending SQL. Run `npm run migrate`, `npm test`, `npm run test:neon`, and then `npm run test:e2e:real`. The first two cloud test commands have different upstreams: `test:neon` uses a mock, while `test:e2e:real` uses Cockpit and incurs provider usage.
4. Start Cockpit with its existing development workflow; do not expose port 62509. Start NestJS with `npm run start:dev` and check `Invoke-RestMethod http://127.0.0.1:3000/health`. This endpoint proves process liveness only. Use authenticated usage and database monitoring to check dependencies.
5. For `EADDRINUSE`, inspect `Get-NetTCPConnection -LocalPort 3000 -State Listen` and its owning process. Stop a known previous gateway from its terminal with Ctrl+C, or use `$env:PORT='3001'` for a separate development instance. Do not terminate an unidentified process.
6. Keep the sanitized real-E2E evidence. Test credentials created by the runner are revoked after verification; provision an intentional client separately for interactive use and deliver its one-time bootstrap key securely. Never use `Tee-Object` or transcript logging around bootstrap.

### Private Linux VPS staging (historical workflow)

> The linked staging runbook records prior deployment and provider probes. Maintenance uses the current local probe below. No staging run was performed for this task.

Follow [deploy/STAGING.md](../backend/deploy/STAGING.md) for the exact PowerShell/Ubuntu commands and security gates. Checkpoint A was completed by the operator on Ubuntu ARM64; this kit makes no remote changes. The runtime-only installer never migrates and needs no admin URL. It verifies immutable release contents, installs production dependencies natively, seals files as root, and runs Neon preflight before systemd startup. A separate loopback-only mock service provides JSON/incremental SSE with deterministic usage. First smoke uses an SSH tunnel, then private Tailscale Serve after policy review. No public ports or Funnel are authorized. Backup restoration and remote security checks remain open gates.

Local preparation results, including the intermittent pre-existing disconnect test and remaining remote gates, are recorded in [deploy/READINESS.md](../backend/deploy/READINESS.md).

```powershell
npm run mock:staging
# With a protected client-only env file:
# node --env-file=PROTECTED_CLIENT_ENV scripts/staging-smoke.cjs http://127.0.0.1:3000
```

The standalone mock uses synthetic credentials. The current smoke checks liveness, key authentication, unavailable model discovery and the historical Usage read. It sends no execution request.


## Task 1.1 — Historical Source import and assignment workflow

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

## Task 1.2 — Historical Admin API checkpoint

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

> **Historical Task 1.3 record.** The current implementation enforces live Billing; see Task 1.4 below. The foundation behavior described here remains applicable to immutable commercial terms and standalone foundation reservations.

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

Run `npm ci`, `npm run build`, `npm test`, `npm run check:secrets`, and `git diff --check`. The tests run on isolated embedded PostgreSQL. They verify clean migration, upgrades from populated migrations 005 and 006, repeatable grants and real startup with restricted roles. For manual setup use the current local instructions above, including both grants scripts after 010.

`gateway_runtime` retains the live Gateway data path privileges. `source_admin` manages catalog information and uses narrow database functions for financial Admin actions. The migration owner runs DDL. Both runtime pools are in the same NestJS process. The internal reservation foundation is exercised using the isolated test owner connection. Neither application role can execute reservation mutations.

Coverage mutations take the coverage advisory lock before conflicting rows. HTTP and CLI assignment take the Customer lock before the Source lock and acquire no coverage advisory lock. Replacement locks Customer, old Assignment and target Source in that order. It compares coverage at one database timestamp captured after the target lock wait, so natural expiry before that point does not count as replacement loss. Assignment checks Source expiry again after insert waits. Activation takes the coverage lock before Customer, Entitlement, Assignment and Source rows. Financial operations lock the Entitlement before a reservation terminal transition. Live Gateway admission retains its existing lock path.


## Task 1.4 — Mandatory Gateway Billing

> Historical milestone. The live behavior and financial procedures below are disabled in Task 1.5.1.

Every new `POST /v1/responses` requires an eligible, activated Customer Entitlement, key policy permission, immutable Plan Version model right/tariff, sufficient available Credit, an explicit model mapping, and an eligible dedicated assigned Source allowed by current transport policy. There is no legacy execution fallback. Health and administrative authentication retain their existing behavior. Historical requests remain `LEGACY_UNBILLED` without fabricated reservations or debits.

### Supported billable contract

Only `model`, `input`, `instructions`, `stream`, and `max_output_tokens` are accepted. `input` is a string or 1–100 messages with `role` (`user`, `assistant`, `system`, `developer`) and `content` (string or 1–100 `{type:"input_text",text:"..."}` parts). `instructions` is a string. Unknown fields and unsupported nested shapes fail with HTTP 400 before admission. Images, audio, files, tools, conversation references, `previous_response_id`, background work, provider extensions and tool loops are unsupported. This restricts earlier arbitrary JSON forwarding. Native Codex/Antigravity workflows and real provider compatibility are unverified.

```json
{"model":"public-text-model","input":[{"role":"user","content":[{"type":"input_text","text":"Synthetic example"}]}],"instructions":"Answer briefly","max_output_tokens":256,"stream":false}
```

`GET /v1/models` returns only deduplicated public IDs with current key permission, active model/product, active unexpired Entitlement, immutable rights, at least one available microcredit and approved compatible Source coverage. It neither contacts upstream nor mutates Credit. An empty eligible set returns an empty list. Discovery is a snapshot, not payload admission authority.

### Estimation and configuration

These defaults are development policies, not commercially approved quotas. Configuration is validated at startup; serving instances must share it.

| Variable | Default | Allowed range / units |
| --- | ---: | --- |
| `BILLING_DEFAULT_OUTPUT_TOKENS` | 1024 | 1–1,000,000 tokens, no greater than maximum |
| `BILLING_MAX_OUTPUT_TOKENS` | 8192 | 1–1,000,000 tokens |
| `BILLING_MAX_INPUT_ESTIMATE` | 100000 | 1–1,000,000 estimated tokens |
| `BILLING_SAFETY_MARGIN_BPS` | 1000 | 0–10000 basis points |
| `BILLING_RECOVERY_INTERVAL_MS` | 30000 | 1000–3600000 milliseconds |
| `BILLING_RECOVERY_BATCH` | 25 | 1–100 requests |

`BODY_LIMIT_BYTES` still bounds the HTTP payload; `REQUEST_TIMEOUT_MS` bounds execution. A finite output cap is always forwarded; omitted caps receive the default, invalid/excessive caps are rejected. Input estimation counts UTF-8 bytes for every supported text field, plus 32 base units, 32 per message and 16 per text segment/instructions field. This is a conservative heuristic with structural overhead, **not a proven upper bound for arbitrary tokenizers**. Model mapping changes only the model identifier and does not add text. The upstream must eventually be verified to enforce the cap and report interpretable Usage.

One Credit is 1,000,000 microcredits. Rates are microcredits per 1,000,000 tokens. TypeScript uses BigInt; SQL uses exact integer/numeric arithmetic:

```text
hold = max(1, ceil((estimated_input * input_rate + output_cap * output_rate)
                  * (10000 + safety_margin_bps) / 10000000000))
actual = ceil((actual_input * original_input_rate + actual_output * original_output_rate) / 1000000)
```

SQL implements nonnegative ceiling division as div(numerator + denominator - 1, denominator), avoiding quotient rounding before ceiling. Only the hold receives the safety margin. Final rounding is upward once on the combined numerator. Holds and collected amounts fit PostgreSQL BIGINT. Known actual charges and known merchant shortfalls use exact `NUMERIC(40,0)` so an exceptional charge above BIGINT can remain recorded without permitting an impossible debit. For the synthetic rates 1,000,000/1,000,000, input `hi` estimates 50 tokens; cap 16 and margin 1000 bps reserve 73 microcredits; actual Usage 3+2 settles 5.

### Selection, admission and execution

Reuse `PackageSelectionService`: eligible preferred Entitlement, then expiry, creation, stable ID. Each candidate uses its own immutable tariff including margin. Estimates use unrestricted BigInt; an estimate above BIGINT makes that candidate ineligible, allowing Universal auto-switch to evaluate the next candidate. Restricted and locked Universal keys do not fall back. Balances are never merged. Restricted keys and Universal keys with auto-switch disabled stay locked to their preferred Entitlement. Sources order MANUAL first, then assignment priority, creation and stable assignment ID. Source ownership history, explicit mappings and current approved base URL policy remain mandatory.

Admission takes the shared coverage advisory lock, Customer and Key share locks, the Entitlement update lock, then model/Product, Assignment, Source and mapping share locks; expiry and eligibility are rechecked after those waits. Financial finalization takes Entitlement before billing and reservation; dispatch claim only takes the billing fence. No provider network call holds these locks.

`billing_admit` revalidates and atomically creates the request, immutable attribution and one HELD reservation, increasing reserved Credit. A stable server-generated request/execution UUID handles an uncertain admission response through lookup of that same identity. Separate Customer HTTP requests are not deduplicated. Admission failures do not dispatch. The old runtime `admit_request` grant and direct request INSERT/UPDATE grants are removed.

Dispatch is a single-use `billing_claim` committed before POST. It acquires the billing row lock before checking current database time, execution identity and the HELD reservation. Application and database clocks must remain synchronized. A lost claim response prevents dispatch; it is never retried. The application rechecks the remaining deadline before network execution; the full execution timer cancels DNS/network/stream waits. Immutable public/upstream IDs and original Source attribution remain unchanged after admission. JSON/SSE protocol-level model metadata is normalized to the public ID; generated text is left intact. DNS pinning, verified TLS, redirects rejection, response limits, sanitization, backpressure and cancellation remain in force. No database transaction spans the provider call.

```mermaid
sequenceDiagram
  Customer->>Gateway: Authenticate + bounded text request
  Gateway->>Gateway: Validate, estimate, select each tariff
  Gateway->>PostgreSQL: Atomic admission + HELD reservation
  Gateway->>PostgreSQL: Single-use dispatch intent
  Gateway->>MockSource: Mapped model + finite cap (one POST)
  MockSource-->>Gateway: JSON or incremental SSE + terminal Usage
  Gateway->>PostgreSQL: Commit immutable Usage evidence
  Gateway->>PostgreSQL: Atomic settle / reconciliation
  Gateway-->>Customer: Sanitized public result + request correlation
```

### Evidence and delivery

JSON Usage is authoritative only for supported response objects with explicit completed, failed or incomplete status. Explicit nonterminal statuses never settle. For compatibility, successful status-less synchronous responses require an id beginning resp_ and an output array; this selected compatibility contract is not general provider proof. HTTP error bodies require explicit terminal status. Numeric validation is separate from authority classification. Recognized top-level JSON response Usage and SSE `response.completed`, `response.failed`, `response.incomplete` terminal `response.usage` support nonnegative safe-integer `input_tokens` and `output_tokens`. Optional `total_tokens` must equal their exact sum. Missing, malformed, fractional, unsafe or inconsistent values remain unknown. Nested cached/reasoning details are already included in totals and are not counted twice; separate provider-specific pricing components are unsupported. HTTP failure does not imply free execution: valid final Usage is settled even for failed/incomplete execution.

Evidence is committed separately before settlement. Equivalent observations deduplicate; conflicting observations remain immutable. Runtime observations are limited to eight distinct records per request. All terminal observations already parsed in a chunk are considered together before finalization, with at most nine distinct pairs passed to SQL. Evidence insertion is atomic per batch; insertion failure preserves an incomplete/conflict marker and prevents collection from partial evidence. Sticky conflict, overflow and incomplete flags preserve bounded anomalies. Known conflicts leave actual charge and token counts NULL until explicit resolution. Conflicts observed before settlement keep the hold; late evidence remains inspectable and cannot cause a second debit or rewrite a completed resolution. No raw prompts, content, bodies, credentials or raw provider errors are persisted. Evidence references are TNS request UUIDs; Admin references are bounded operational attestations.

Automatic recovery requires durable evidence-completion authorization (`request_billing.recovery_evidence_ready`), in addition to numeric validity and absence of conflict/incomplete/overflow flags. A fully read authoritative JSON response sets readiness atomically with its successful evidence batch. SSE observations remain unready while the stream can produce more observations; after normal upstream EOF, Gateway calls `billing_complete_evidence` only if every observed batch persisted successfully. This function validates execution identity and evidence under the billing row lock. An exception, cancellation, abrupt stream interruption or any failed observation operation does not seal the lifecycle.

Live terminal settlement still runs before terminal-frame delivery using the observations already parsed. A successful commit makes subsequent observations genuinely late. If that settlement rolls back, the SSE evidence remains unready until normal EOF is durably recorded. Recovery locks Entitlement and billing, rereads readiness, and quarantines an unfinished evidence set as HELD / RECONCILIATION_REQUIRED with EVIDENCE_NOT_SEALED, incomplete flag and NULL actual/tokens. It never collects from the first stored candidate merely because later observations were lost. Admin investigation requires acknowledgement of the incomplete evidence. A sealed, complete set can still recover deterministically after a financial rollback or process interruption. Readiness authorizes recovery; it does not manufacture Usage or waive other financial checks. Failure to seal does not suppress live execution metadata finalization: a stream with no terminal Usage still becomes incomplete with an uncertain HELD reservation. A failed seal leaves automatic recovery fenced; live settlement after normal EOF still uses the existing atomic financial contract.

Successful JSON normally settles before delivery and includes `X-Request-Id` and `X-TNS-Billing-Status` (`SETTLED`, `RECONCILIATION_REQUIRED`, or `PENDING` when finalization itself failed). A valid result is still delivered when billing is unresolved. SSE remains incremental; terminal evidence/finalization are attempted before terminal frames are forwarded. SSE billing state is inspected using its `X-Request-Id` through Usage, since headers may already be sent. Client disconnect aborts upstream, but cleanup does not depend on the socket remaining open. Database cleanup uses the pool's bounded statement timeout. A process crash before evidence commits can still lose in-memory Usage; the hold remains for investigation.

### Billing states and failure decisions

Execution status remains independently `started`, `completed`, `failed`, `incomplete`, `timeout`, or `cancelled`. Billing states are:

| State | Meaning |
| --- | --- |
| `LEGACY_UNBILLED` | Pre-cutover historical request, no live billing record |
| `RESERVED` | Durable admission with HELD reservation |
| `SETTLED` | Exact collected amount and terminal SETTLED reservation |
| `RELEASED` | Terminal release, no debit |
| `RECONCILIATION_REQUIRED` | HELD pending trustworthy resolution |

| Scenario | Action |
| --- | --- |
| Authentication, authorization, estimation or insufficient Credit | No dispatch; no reservation |
| Admission failure | Atomic rollback of request, reservation and reserved balance |
| Definitive pre-dispatch failure/cancellation | Fence through finalization and release |
| Valid final JSON/SSE Usage, including failed execution/disconnect | Settle from immutable tariff |
| Timeout/disconnect/interrupted SSE/missing or invalid Usage after intent | Preserve HELD; reconcile |
| Actual charge above hold | Persist actual charge and Usage; preserve HELD |
| Conflicting authoritative evidence | Preserve observations; investigate; no extra debit |
| Crash before intent | After deadline, atomically fence/release |
| Crash after intent | Never resend; retain HELD if unknown |
| Crash after committed Usage | Retry financial finalization only |
| Financial transaction failure | Rollback financial effects; retain separately committed evidence |
| Duplicate terminal operation | Idempotent; conflicting resolution reference rejected |

Ordinary finalization locks the Entitlement, billing record and reservation, uses the existing ledger primitive, and updates request billing atomically. Posted balance never becomes negative and other holds remain protected. No terminal reservation is reopened.

### Recovery and Admin reconciliation

Automatic recovery runs every configured interval without overlapping within a process. A transaction-scoped try-advisory lock coordinates bounded scans across instances. Scans order deadline/request ID, process expired RESERVED records and late durable evidence needing first finalization, and never scan standalone foundation reservations. Expired pre-intent release and claim share the billing-row fence. Post-intent ambiguity remains held. Recovery never sends upstream POSTs. Each request runs in a nested SQL exception block: a financial failure rolls back that request and records SQLSTATE, attempt count and 30-second retry backoff, allowing later eligible records to progress. Execution state is reread after acquiring Entitlement and billing locks. A five-second processing budget is checked between requests, with one-second lock timeout and ten-second caller statement timeout. Outer cancellation still rolls back the batch transaction. If the row also blocks retry metadata updates, only a safe request-ID log can be emitted. Errors emit bounded safe messages. Shutdown stops the timer and awaits an in-progress bounded scan.

Routine recovery uses the restricted Gateway role:

```bash
node dist/cli.js billing-recover 25
```

The command validates effective runtime privileges; do not give it the migration owner URL. Manual resolution requires the execution deadline to have elapsed and Billing to require reconciliation, preventing a still-authorized execution from being resolved. Requests awaiting a pre-intent deadline can first be recovered. Evidence arriving after terminal resolution is retained without reopening collection.

| Method | Path | Purpose | Authentication | Audit |
| --- | --- | --- | --- | --- |
| GET | `/admin/billing/reconciliation` | Bounded unresolved list | Admin session + transport guards | Read only |
| GET | `/admin/billing/reconciliation/:requestId` | Attribution/evidence/resolution detail | Same | Read only |
| POST | `/admin/billing/reconciliation/:requestId/resolve` | Controlled financial resolution | Same | `BILLING_RESOLVE` |

Lists accept `customerId`, `entitlementId`, `requestId`, `sourceId`, `reason`, `limit` (1–100), `offset` (0–100000). Detail remains available after resolution. Three new Admin endpoints bring the total from 51 to 54.

```json
{"operationReference":"billing-resolution-example-1","resolutionType":"SETTLE_VERIFIED_USAGE","reason":"Verified synthetic final Usage","evidenceReference":"operator-verification-example","inputTokens":"3","outputTokens":"2"}
```

Admin token fields and amounts are decimal strings. The actor comes from the authenticated session. Resolution types:

- `SETTLE_VERIFIED_USAGE`: accepted or externally attested Usage, charge within hold.
- `SETTLE_OVERSHOOT`: exact known actual charge, additional amount no greater than posted minus all current holds.
- `ABSORB_KNOWN_SHORTFALL`: known actual charge, explicit `chargedUnits` no greater than original hold or actual; record exact merchant shortfall.
- `RELEASE_PROVEN_NO_CHARGE`: authoritative zero-cost Usage, rather than inference from an HTTP status.
- `WAIVE_UNRESOLVED_CHARGE`: merchant accepts unknown risk; actual/shortfall remain NULL and no collection occurs.

Reason, stable operation reference and evidence/business reference are mandatory. Financial effects, request state, immutable resolution and Audit insert commit together. A duplicate equivalent reference has no extra debit/Audit entry; a changed payload conflicts. For conflicting/incomplete/overflow evidence, Admin must send acknowledgeConflict: true, and choose selectedEvidenceId (decimal string identifying an immutable observation belonging to this request) or separately attested inputTokens/outputTokens, but not both. Selected identity, acknowledgement and decision are immutable and included in replay checks. A waiver without trustworthy selected/attested Usage retains NULL actual and shortfall. Original observations and terminal financial outcomes cannot be rewritten. An Admin-supplied reference is an attestation, not cryptographic provider proof.

Customer `/api/usage` retains existing fields and adds `billing_status`, decimal-string-or-NULL `charged_units`, and `billing_pending`; it never exposes upstream identities. Example billing fields: `{"billing_status":"SETTLED","charged_units":"5","billing_pending":false}`. Admin Usage additionally includes Entitlement/model/tariff IDs, input estimate/output cap, original hold, actual charge, charged amount and safe reconciliation reason. Unresolved values remain NULL.

### Database security and coordinated upgrade

Migration `008_gateway_billing_integration.sql` adds live billing, evidence and resolution tables, attribution constraints, recovery indexes and narrow definer functions. Gateway has no direct SELECT on evidence or resolution tables and reads only eight billing columns: request_id, execution_id, execution_deadline, source_id, assignment_id, public_model_id, upstream_model_id and charged_units. Admin retains reconciliation reads. Additive migration 009_gateway_billing_review_corrections.sql preserves 008 and historical financial rows while correcting arithmetic, evidence, resolution and recovery functions. It revokes obsolete Gateway billing reads before grants scripts restore the narrow allowlist. Gateway can admit/claim/observe/finalize/recover; Admin can resolve, but cannot dispatch. Neither role can directly mutate Credit, reservations, evidence, resolutions or billing attribution. Catalog reserve/finish remain owner-only; old unbilled runtime admission is forbidden. Definers use the migration owner with fixed `pg_catalog,pg_temp` search path and no PUBLIC EXECUTE. Mandatory startup validators inspect effective table/column/function privileges, grant options, PUBLIC grants, memberships, ownership and elevated capabilities; stale unsafe grants fail startup. Source credentials remain accessible only to the existing trusted Gateway credential path. A compromised runtime remains a trusted financial-evidence caller; this task does not provide cryptographic provider metering.

Review and apply this future sequence only under deployment approval:

1. Stop/drain **all** old unbilled Gateway instances; rolling mixed-version traffic is unsupported.
2. Review persistent financial/request state and back up data.
3. Apply pending additive migrations 008, 009 and 010 using the trusted migration role; preserve migrations 001–009 and checksum verification. An existing 009 installation applies only 010. Historical rows default to recovery-unready because their lifecycle completion cannot be inferred; terminal financial outcomes and debits remain unchanged. Unfinished historical evidence requires Admin investigation.
4. Apply both `deploy/least-privilege.sql` and `deploy/source-admin-privileges.sql` as owner.
5. Verify effective privileges, then start the new application.
6. Perform approved smoke validation with synthetic fixtures.

Both role scripts are repeatable and require 010. Migration 010 adds the readiness marker and narrow completion function; Gateway receives EXECUTE only, with no direct readiness UPDATE or new evidence reads. Admin keeps reconciliation access and cannot invoke runtime completion. Policy/configuration changes require coordinated restart of serving instances; never leave an old instance bypassing mandatory Billing. No deployment or remote migration is authorized by these instructions. Commercial rights, real provider cap semantics, tokenizer compatibility, live failover and production readiness require separate verification. Offset pagination is bounded and deterministically ordered, but concurrent inserts can shift pages. There is one logical dispatch claim, no automatic POST retry and idempotent financial effects; arbitrary external failures still prevent an exactly-once upstream guarantee.
