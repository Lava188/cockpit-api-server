# Task 2.8 — Multi-platform desktop and release preparation

Started from the accepted Task 2.7 Windows checkpoint. The shared Tauri client targets Windows x64, macOS Apple Silicon and Intel, and Ubuntu 24.04 x64. The [Task 2.8 report](docs/task-2.8-multiplatform-release.md) records platform packaging, local verification and outstanding platform follow-ups. The root README is now the product introduction. The [former README](docs/development-history.md) preserves development context and historical plans.

## Current roadmap

1. Task 2.8 was Owner-accepted on 2026-12-05 within its documented scope. Desktop release and platform follow-ups remain in the Task 2.8 report.
2. Task 3.1, including the Customer identity lifecycle correction, was Owner-accepted and committed as `dc40da159536bd13d8d4ee891f7e95c48166a58b`. Migration 041 was applied to staging.
3. The Owner accepted Task 3.2 Telegram Catalog and Customer Experience at `fd61da1f32fe95b581cdbe65dbd4b7407cda1492`.
4. Task 3.3 checkout, Source reservation and Telegram Stars payment has technical acceptance at `30e90c05d588e48a46e72acf6388c9f0a701fe4f`. Live payment verification is deferred.
5. Task 3.4 technical closeout for isolated test fulfillment and Restricted key delivery is committed at `61e956d5e8f7ea7274f21f6f1899421d60ab8ce8`.
6. Task 3.5 Customer self-service and notifications. **Technically accepted — Live Telegram payment, credential delivery and real AI Agent verification deferred**.
7. Task 3.6 adds the controlled commercial Stars path. Owner live acceptance and persistent staging rollout remain pending.
8. Task 4 covers production VPS deployment.
9. Task 5 covers automated Source procurement.

### Task 3.1 — Telegram bot foundation and Customer identity

Started on `main` at `71959057d6750b218f1266de52caceb0e7ace6c0`. The optional NestJS adapter uses grammY to handle private Telegram commands and inline menus. Visitors can open the Vietnamese menu and use available public information without registration. Navigation only reads existing Telegram links and blocks disabled Customers. Migration `041_telegram_customer_identity.sql` retains existing links. A trusted internal operation can resolve or create and link a Customer atomically and reuse the link on retries. Admin Customer creation and complimentary subscriptions remain supported. [Windows staging commands and Owner smoke test](docs/operator-guide.md#task-31--telegram-bot-trên-staging)

### Task 3.2 — Telegram Catalog and Customer Experience

Started on `main` at `dc40da159536bd13d8d4ee891f7e95c48166a58b`. The bot reads published subscription versions from Catalog and asks Commerce for public stock with the approved commercial HTTPS policy. Visitors can browse while Gateway is Off. The purchase button displays a payment status message. Migration 041 remains the schema checkpoint. The Admin and Gateway startup validators now check its checksum and identity table privileges when installed. [Task 3.2 details and verification](docs/task-3.2-telegram-catalog.md)

### Task 3.3 — Checkout, Reservation & Stars Payment

Migration 042 keeps the canonical allowance claim on the Commerce order and permits an unlinked Buyer in the Telegram test channel. The append-only observation ledger commits trusted payment evidence before polling acknowledgment. An independent transaction resolves the Customer and creates the single test payment fact for an order awaiting fulfillment. The Admin Telegram view exposes unpaid, paid and reconciliation states. Staging remains at migration 041 pending Owner rollout. [Lifecycle, recovery and Task 3.4 handoff](docs/task-3.3-telegram-stars-checkout.md)

### Task 3.4 — Automated Fulfillment and API Key Delivery

Migration 043 extends the shared Commerce writer for a committed and matched Telegram test payment. It finalizes the existing canonical claim and commits one Subscription, one Restricted key and a credential delivery obligation. The worker processes bounded database leases. Telegram delivery runs after commit, and the original buyer can request one replacement at a time through `/recover`. Admin shows payment, fulfillment and delivery state separately. Disposable PostgreSQL and mocked Telegram transport exercise the lifecycle. [Architecture, verification and acceptance](docs/task-3.4-telegram-fulfillment.md)

The Windows acceptance launcher provisions an isolated local database, an Admin login and one synthetic 1-XTR package. Live verification uses a separate Telegram Test Server account and bot. [Owner acceptance commands](docs/operator-guide.md#kiểm-tra-tích-hợp-telegram-test)

### Task 3.5 — Customer Self-service and Notifications

Migration 044 adds ownership-scoped Telegram package and order reads, private generation-bound recovery confirmation, an optional reminder preference, and durable notice tracking. Migration 045 corrects historical Source status. Both recovery entry points use the same confirmation. Source status is informational. Gateway authorization and canonical allocation still use the existing domain checks. Admin can retry an eligible terminal test Order through the existing worker after revalidation. [Behavior, verification, and launch gates](docs/task-3.5-telegram-self-service.md)

### Task 3.6 — Controlled commercial Telegram Stars

Migrations 046–047 add the durable single-purchase pilot scope, distinct Telegram Stars verification, the settlement cursor and refund evidence. Commercial fulfillment uses the existing allowance and Subscription writer, and retains the original payment timestamp and claim. The Admin Telegram view exposes pilot intake, payment exceptions, history progress and refunds. Ordinary pilot sales default to Off, and already paid Orders remain eligible for settlement. The live runbook covers a dedicated local database, authorized real inventory and Codex CLI acceptance. [Task 3.6 technical and Owner procedure](docs/task-3.6-commercial-telegram-pilot.md)

# Task 2.7 — Shop TNS Admin Desktop

Started from Task 2.6 commit `08ed2de50c4d9b7e9eac33e252eec9c2e875c98b` and schema checkpoint `040_lifecycle_access.sql`. The Tauri 2 shell bundles the existing React dashboard and uses a native transport bound to the saved Backend origin. The dashboard retains its shared API contracts, page state and memory-only Admin session. Task 2.7 requires no Backend change or migration. [Build and verification record](docs/task-2.7-desktop-application.md)

The Owner accepted Windows x64 local connection setup, sign-in, Overview and Settings against staging with Gateway Off. The closeout build corrects label and value wrapping in the shared Settings cards and produces an updated NSIS installer. The macOS build, approved remote HTTPS connection, installed restart/session reset, operation with Vite stopped and full uninstall execution remain pending. Task 3 is the next implementation milestone. [Owner evidence and installer](docs/task-2.7-desktop-application.md)

# Task 2.6 — System simplification, manual grant and dashboard refinement

Started from accepted Task 2.5 commit `fe23e34fccb8256532408861214765afa977bfef`. Migrations 036–038 add complimentary fulfillment authority, operator-local analytics buckets, and optional legacy Category, Product and Tier codes. The customer subscription tab supports an audited grant with automatic or explicit eligible inventory and one-time Restricted API Key delivery. The [Task 2.6 report](docs/task-2.6-system-simplification-ui-ux.md) records verification, rollout and technical limits. The [operator guide](docs/operator-guide.md) covers current Windows startup and daily use.

The Owner’s manual selection follow-up adds migration 039. Checkout, automatic grants, the paged manual picker and the transactional exact Source lookup share the inventory candidate query. The picker displays origin and verified validity, clears stale selections and returns the operator to the refreshed list after a known claim conflict.

Migration 040 shares lifecycle projections across Admin reads and adds a read-only Gateway access assessment. It enforces permanent Key revocation and permits an audited restoration of a verified commercial Source to its existing allocation. See the [lifecycle verification and Owner acceptance steps](docs/task-2.6-system-simplification-ui-ux.md#lifecycle-and-effective-access).

> Current layout: backend source, migrations, scripts, tests and deployment assets are in `backend/`; the dashboard is in `frontend/`. Root secrets, Compose and shared docs stay at the root. Entries below retain historical evidence; use root README for current commands and `docs/task-2.1-closeout-reorganization.md` for the move verification.

# Task 2.5 — Operations and Monitoring

The Owner completed local staging acceptance and approved Task 2.5. The task starts from accepted commit `c6ba8ac` and closes at `035_operations_monitoring.sql`. Migration 035 introduces bounded, Admin-only reporting functions over the existing execution, Source and commerce records. The dashboard activates Overview, Usage & Executions, Audit Logs and Settings, and adds passive execution evidence to Source Inventory. Audit reads expose an allowlisted projection of existing events.

The Owner's staging screenshots show four completed Task 2.4 executions with four committed dispatch intents, 100% success and 20,720 finalized tokens. Execution History shows one JSON and three SSE records, with attribution and finalized non-financial Usage visible in the inspected detail. Source Health shows four recent successes and zero failures. Overview shows 16 completed executions and 110,521 finalized tokens across Task 1.7 and Task 2.4, with no verified paid revenue. Gateway mode was Off, backend and database were Ok, and readiness was Unavailable. The Owner separately confirmed acceptance of Audit Logs and Settings.

Execution analytics count admitted attempts and committed dispatch intents separately. Success is completed divided by terminal attempts. Finalized token sums retain nullable evidence and keep cached input and reasoning output as subsets. Revenue requires a canonical, Owner-verified commercial payment and keeps currencies separate. Source health uses current-revision observations and a 24-hour recency window. The recorded focused verification passed 25 backend and 81 frontend tests. The historical baseline failures and the Vite large-chunk warning remain documented. [Full Owner evidence, verification and proposed Task 2.6 refinements](docs/task-2.5-operations-monitoring.md)

# Task 2.4 — Customers & Commerce Management closeout

The Owner accepted the local staging workflow and approved the final Source Allocation dashboard. Task 2.4 starts from the accepted Task 2.3 commit `2421a360be3876593a47f82363351c786c3c1849` and closes at migration 034. The Admin dashboard now covers Customers, Subscriptions, API Keys, Orders & Payments, and dedicated Source allocations. The allocation tab reads the existing fulfillment ledger and separates persistent assignment, Subscription and package key lifecycle, and canonical allowance. The Owner matched the inline IDs and original validity timestamps against the grant and Usage records.

The Owner reported an authorized HTTPS Internal Grant, Restricted Key generation 1, real JSON Responses, Native Codex CLI connectivity, and three SSE executions. Four requests finalized with 20,720 tokens, matching Subscription, Allocation and Source attribution, and zero Credit charges. The Owner confirmed the key was active before revoking both the Subscription and key. Discovery subsequently returned 401. Maintenance checks returned 200 on `/health` and 503 on `/ready`, and Admin logout succeeded.

Tool output and tool-output continuation were verified in the controlled automated harness. The Owner's live evidence covers Native Codex connectivity and completed executions. Both builds and focused checks passed at their recorded checkpoints. Historical Admin and privilege fixtures and the older migration-027 snapshot retain their baseline failures. See the [Task 2.4 report](docs/task-2.4-customers-commerce-management.md) and [current roadmap](#current-roadmap).

# Task 2.2R ? Source-driven Catalog

The current Catalog publishes subscription versions with immutable `INHERIT_SOURCE` access. The approved Source, canonical allowance, purchased term and Gateway scope remain the admission authority. Migration 028 preserves historical explicit rights. Migration 029 adds Source intake and revision-bound observations for `/v1/models`. Model discovery records upstream-reported identifiers and carries no commercial approval authority. [Implementation and Owner acceptance](docs/task-2.3-source-inventory-model-discovery.md)

# Task 1.7 — Ordinary Gateway closeout

On December 1, 2026 (Asia/Saigon), the Owner demonstrated the internal real Ordinary Gateway and Native Codex workflow on Windows staging with migrations 001–027. The historical migration regressions now isolate the exact 024 boundary before continuing to the current schema. The operational integration checks restart persistence and revocation while the Restricted Key is still unexpired, without live supplier traffic or Credit Engine admission. Gateway execution remains off by default.

The Owner observed durable history and expiry rejection, then revoked the already-expired key. Live post-restart inference with an unexpired key and live revocation of an active key were not completed. Commercial production acceptance remains out of scope. See the [acceptance record](docs/task-1.7-operational-acceptance.md) and [Windows runbook](docs/task-1.7-operational-gateway-windows-runbook.md). Next milestone: Task 2 — Admin Dashboard, after Owner review.

# Task 0.2 verification record

Verified on 2026-11-15 with Node.js 24.22.0, NestJS 12.5.0, PostgreSQL 18.6 test binaries, and native fetch. All server files are under `D:\cockpit-api-server`. No files in `D:\cockpit-api-poc` were modified or deleted. No production secrets or `.env` were created. No upstream traffic or VPS deployment was performed.

## Milestone 1 — foundation

Created `package.json`, lockfile, `tsconfig.json`, `src/main.ts`, `src/application.ts`, `src/app.module.ts`, `src/config.ts`, `src/gateway/gateway.module.ts`, `src/gateway/sse.ts`, `src/provider/provider.module.ts`, and `test/gateway.test.cjs`.

Implemented `/health`, upstream `/v1/models`, Responses JSON and SSE, explicit Express streaming compatible with installed NestJS, backpressure, cancellation and deadlines. Checked installed versions before selecting streaming behavior. Consulted official [NestJS streaming documentation](https://docs.nestjs.com/http/streaming-responses) and [rate-limit documentation](https://docs.nestjs.com/security/rate-limiting).

Commands: dependency installation, `npm list @nestjs/core @nestjs/throttler`, `npm run build`, `npm test`. The initial mock test passed and proved incremental delivery with a barrier: the first SSE event reached the client before the upstream was allowed to send later events. Authentication and persistence remained for the next milestone.

## Milestone 2 — keys and PostgreSQL

Created `migrations/001_initial.sql`, `src/database/database.module.ts`, `src/database/migrate.ts`, `src/clients/clients.module.ts`, `src/api-keys/api-keys.module.ts`, `src/usage/usage.module.ts`, `src/cli.ts`, `test/helpers.cjs`, and `test/integration.test.cjs`. Updated gateway code and the original mock test to require authentication and persist usage.

Implemented secure random keys stored as HMAC hashes, client association, activation/expiry/revocation checks, trusted CLI bootstrap/revoke, versioned transactional SQL migrations with checksums and advisory locking, request metadata and nullable token accounting, and authenticated client-scoped paginated usage.

Commands: `npm run build`, `npm test`. Checkpoint: 11 tests passed. Tests used real PostgreSQL with mock AI upstreams, including a successful application and database restart. The helper uses `pg_ctl` on Windows to start PostgreSQL without an administrator token. Test clusters now live on the D: workspace volume. Rate-limit and broader security checks remained for milestone 3.

## Milestone 3 — security

Created `src/security/security.module.ts`, `src/security/error.filter.ts`, `src/provider/sanitize.ts`, `test/rate.test.cjs`, and `test/sse.test.cjs`. Updated configuration, application setup, gateway and usage code, SSE parser, and integration tests.

Implemented one shared in-memory request budget per client across keys and endpoints, body limits, model validation, fixed provider routes, no upstream redirect following, no POST retries, HTTPS requirements for remote provider URLs, safe error filtering and credential redaction, bounded upstream JSON/SSE parsing, disabled CORS, cancellation and full-stream deadlines.

Commands: `npm run build`, `npm test`. Checkpoint: 16 tests passed. Remaining production limitations: rate limits reset on restart and require shared storage for multiple instances; this MVP does not impose token-spend or simultaneous-stream quotas.

## Milestone 4 — deployment and final verification

Created `.env.example`, `.gitignore`, `.dockerignore`, `Dockerfile`, `docker-compose.yml`, `deploy/nginx.conf.example`, `README.md`, this record, and `test/config.test.cjs`. Added CLI subprocess coverage, post-header streaming deadline coverage and named SSE error/escaped-secret checks. Declared Node 24 support, added dotenv as a direct CLI dependency, and removed the unused Nest testing package.

Prepared non-root multi-stage Node 24 image, localhost-bound persistent PostgreSQL supporting service, HTTPS proxy example with SSE buffering/retries disabled, local bootstrap/revocation instructions, container networking guidance, backup guidance, and a description of unfinished/unknown usage semantics.

Final commands and results:

| Command | Result |
| --- | --- |
| `npm run build` | Passed |
| `npm test` | 20 passed, 0 failed, 0 skipped |
| `npm run test:integration` | 14 passed, 0 failed, 0 skipped |
| `docker compose config --quiet` with disposable validation values | Passed |
| `npm audit --omit=dev` | 0 vulnerabilities |
| `docker info` | Engine unavailable: Docker Desktop Linux engine pipe not found |

The tests cover all twelve requested categories: valid and missing keys, invalid/revoked keys, JSON forwarding, incremental ordered SSE and completion, upstream HTTP errors, disconnect cancellation, persisted JSON/SSE token counts, per-client throttling, response/header/log secret protection, and persistence after restarting both the application and PostgreSQL. They also check expiry/deactivation, CLI one-time key output and revocation, isolated usage pagination, input restrictions, safe configuration, UTF-8/CRLF splits, bounded SSE events, incomplete usage and stream deadlines.

Docker image builds/container runtime and nginx configuration execution remain unverified because Docker's engine is unavailable and nginx is not installed. No real upstream smoke call was made; no provider credential was configured. The gateway has not been left running. Follow README setup with your own credentials to start it locally.

## Test-harness cleanup limitation

Early PostgreSQL test runs hit a full C: temporary volume. Automatic approval review rejected removal of these generated directories as “blocked by policy”; they remain:

- `C:\Users\Windows\AppData\Local\Temp\gateway-pg-2bAutw`
- `C:\Users\Windows\AppData\Local\Temp\gateway-pg-2F3VRk`
- `C:\Users\Windows\AppData\Local\Temp\gateway-pg-scNJLH`

All final tests use and clean their own `.test-data` directories on D:. Verify a leftover test cluster is stopped before removing its data manually.

# Task 1.2 — Báo cáo triển khai Admin Authentication & Management API

Bản ghi Task 1.2 ban đầu dưới đây là baseline trước review. Chính sách và kết quả hiện hành được cập nhật trong báo cáo **Task 1.2 Final Patch** ở cuối file.

Ngày kiểm chứng: 2026-11-25. Không commit, deploy, gọi provider thật hoặc chạy migration lên DB remote. Các lệnh test dùng PostgreSQL tạm trên loopback và mock upstream không lưu trạng thái Customer. Không sửa/xóa test regression cũ hoặc migrations 001–003.

## A. Tóm tắt triển khai

Đã bổ sung bootstrap Admin bằng stdin, login/logout/me qua Bearer session, các API Customer/API Key/Inventory/Assignment/Usage và audit. Controller chỉ điều phối; validation và business logic nằm trong `src/admin`. Không public registration hoặc quyền role từ request.

Tái sử dụng `ClientsRepository`, `ApiKeysRepository`, `SourceAdminService`, `SourceCredentials`, `UpstreamPolicy`, Gateway, SSE và `public.admit_request`. `SourceAdminService` nhận thêm transaction connection tùy chọn để HTTP mutation + audit cùng commit/rollback; CLI giữ hành vi cũ. `ProviderModule` export credential/policy provider hiện có để Admin sử dụng cùng singleton. Không thay kiến trúc DEDICATED, không bind key với Source, không thêm quota/billing/product.

## B. Database và quyền

Migration `migrations/004_admin_management.sql`:

- `admin_users`: UUID, unique normalized login, Argon2id hash, display name, role, active, timestamps.
- `admin_sessions`: UUID, Admin FK, unique token hash, created/expiry/revoked timestamps có constraints và index theo Admin/expiry.
- `admin_audit_logs`: UUID, Admin FK, action, target type/UUID, JSON object metadata an toàn, timestamp; index theo thời gian, target và actor.
- Thêm `clients.updated_at`, `api_keys.label`, index phân trang usage toàn hệ thống. Dữ liệu và lịch sử hiện tại được giữ.

Không dùng owner cho HTTP. `ADMIN_DATABASE_URL` tạo pool riêng của restricted `source_admin`; `DATABASE_URL` vẫn thuộc `gateway_runtime`. SQL grants cập nhật trong `deploy/source-admin-privileges.sql` và `deploy/least-privilege.sql`. Gateway không được đọc/sửa Admin/session/audit; Admin không được tạo/sửa Admin account, sửa schema, usage, hay sửa/xóa/truncate audit. Admin không được EXECUTE `admit_request`. PUBLIC không có quyền vào bảng Admin; CREATE/TEMP bị thu hồi từ PUBLIC cho boundary của role. Script kiểm tra elevated attributes, membership và ownership. Startup kiểm tra thêm quyền hiệu lực, bao gồm column UPDATE trên audit/Admin account.

## C. Tài liệu API

README, mục **Task 1.2 — Admin Authentication & Management API**, chứa đủ 23 endpoint (3 auth và 20 management), method, authentication, filters, pagination, HTTP status và synthetic request/response cho login, Customer, key issuance, Source import, assignment, import-and-assign, replacement và usage. Bootstrap command nhập password ẩn qua Bash được ghi chính xác trong README. `.env.example` ghi các tùy chọn Admin mà không chứa credential thực.

Responses dùng no-store, list có giới hạn, field lạ bị từ chối. API key plaintext chỉ trả lúc phát hành; Source chỉ trả UUID hoặc metadata theo allowlist. Các lỗi không lộ PostgreSQL/stack/credential. Không có hard-delete Customer/Source.

## D. Bằng chứng end-to-end

`test/admin.test.cjs` chạy HTTP app bằng hai role DB hạn chế thật. Sau bootstrap và login, test tạo Customer, phát hành một TNS key, import Codex mock và Antigravity mock ở hai endpoint khác nhau, assign cả hai, gửi request bằng cùng key và kiểm tra endpoint/path, credential, model, Source/Assignment/Customer/Key attribution cùng token usage trong DB và Admin HTTP API.

Test thay Codex Source, dùng lại TNS key thành công, xác minh Antigravity assignment còn nguyên; một test SSE riêng thay assignment khi stream đã admission rồi kiểm tra stream hoàn tất với Source/Assignment gốc. Đây là mock Responses API tương thích, không phải chứng nhận khả năng tương thích Codex/Antigravity thật.

## E. Security review

Argon2id 64 MiB / 3 passes / parallelism 1; password tối thiểu 12 ký tự, tối đa 1024 byte. Unknown login cũng verify dummy Argon2id hash; lỗi 401 giống sai password. Bootstrap advisory lock bảo vệ concurrent initial accounts. Không nhận password CLI arguments hoặc ghi password/hash ra stdout.

Opaque session có 256 bit entropy, SHA-256 tại DB, configurable TTL, logout/revocation và kiểm tra Admin active/role mỗi request. Namespace/guard riêng tách Customer key và Admin token. Login limiter theo IP và normalized login, bounded storage, cap 4 Argon2 verifications đồng thời; không dùng Redis. Production Admin route bắt buộc HTTPS; proxy chỉ được tin qua IP/CIDR cụ thể, không chấp nhận cấu hình trust-all `/0` hoặc hop count.

AES-GCM/HMAC fingerprint/key version và upstream endpoint policy của Task 1.1 giữ nguyên. Import không gọi upstream. Policy endpoint chỉ trả Base URL và loại policy, không trả resolved addresses hay encryption config. Admission SECURITY DEFINER của migration 003 không sửa.

Tất cả sensitive HTTP mutations + audit cùng transaction. Test cố ý chặn assignment INSERT sau khi Source INSERT: rollback Source và audit; cố ý REVOKE audit INSERT: rollback Customer creation, key issuance và import-and-assign. Ownership được kiểm tra theo Customer URL. HTTP actor lấy từ session; CLI vẫn `developer-cli`. Audit metadata được tạo tường minh, không copy body.

## F. Kết quả kiểm thử

Môi trường: Node.js v24.22.0, Linux x64, PostgreSQL 18.6 temporary clusters, mock HTTP upstream loopback.

| Lệnh | Kết quả thực tế |
| --- | --- |
| `npm run build` | PASS |
| `npm test` | 75/75 PASS; 0 fail, 0 cancelled, 0 skipped, 0 todo; 128.497 giây |
| Regression cũ | 58/58 giữ nguyên và PASS trong full suite |
| Test Task 1.2 mới | 17/17 PASS: 15 HTTP/DB subtest, 1 parent test, 1 validation/config test |
| `npm run check:secrets` | PASS; 86 candidate files |
| `git diff --check` | PASS |

Node test runner đếm 30 top-level test và 45 subtest, tổng 75. Có 4 parent test trong tổng số này; tương ứng 71 leaf test. Không báo 75 là 75 tình huống độc lập không bao gồm parent. Bộ Admin HTTP riêng đầu tiên cũng đạt 16/16 trước khi thêm validation/config test. Tất cả test chỉ dùng DB tạm; không chạy `test:neon` hoặc `test:e2e:real`.

## G. File thay đổi

File mới:

- `migrations/004_admin_management.sql`.
- `src/admin/admin.module.ts`: 23 routes và module/guards.
- `src/admin/auth.ts`: password/bootstrap/session/login throttling/transport policy.
- `src/admin/database.ts`: restricted pool, startup checks, transaction.
- `src/admin/management.ts`: business operations, safe queries, ownership và audit.
- `src/admin/validation.ts`: strict input/UUID/date/filter/pagination validation.
- `test/admin.test.cjs`: Admin integration, e2e, actual DB privilege và validation tests.

File sửa:

- `.env.example`, `README.md`, `IMPLEMENTATION.md`.
- `deploy/least-privilege.sql`, `deploy/source-admin-privileges.sql`.
- `package.json`, `package-lock.json`: thêm duy nhất dependency trực tiếp `argon2`.
- `src/app.module.ts`, `src/application.ts`, `src/cli.ts`, `src/config.ts`.
- `src/provider/provider.module.ts`, `src/security/error.filter.ts`.
- `src/sources/sources.module.ts`, `src/sources/upstream-policy.ts`.

Git diff summary: 22 file thay đổi, gồm 15 file sửa và 7 file mới; không có file bị xóa. Các file migration cũ và test regression cũ không thay đổi.

## H. Acceptance checklist

| Yêu cầu bắt buộc | Trạng thái | Bằng chứng |
| --- | --- | --- |
| Bootstrap stdin, hash an toàn, duplicate/concurrent protection | PASS | Test CLI concurrent, duplicate, extra password argument, Argon2id DB hash |
| Login/logout/me; generic auth errors; TTL/revoke/disabled Admin | PASS | Test HTTP auth/session lifecycle |
| Toàn bộ Admin route cần guard, token Admin/Customer tách biệt | PASS | Test tất cả 22 route cần authentication và kiểm tra token chéo |
| Login giới hạn IP/normalized identifier và storage có bounds | PASS | Test throttle từng identifier và IP; map cap + verification cap trong service |
| HTTPS production policy | PASS | Test transport guard và spoofed header không làm request insecure thành secure |
| Proxy/TLS triển khai thực tế | NOT VERIFIED | Không triển khai môi trường trong milestone |
| Customer CRUD metadata/search/pagination/disable, không hard-delete | PASS | Test HTTP và DB admission/auth sau disable |
| Nhiều Customer keys, once-only plaintext, revoke/expiry/ownership | PASS | Test HTTP listing, cross-Customer revoke, key expiry và admission |
| Import bundle MANUAL, encrypted at rest, duplicate rejection | PASS | Test HTTP + decrypt DB bằng service hiện có |
| Approved endpoint policy; import không gọi upstream | PASS | Test unauthorized URL, internal URL, safe choices, upstream request counter |
| Inventory filtering/detail không chứa secret, disable chặn admission | PASS | Test safe fields, filters và admission sau HTTP disable |
| Multi-source dedicated assignment/concurrent exclusivity | PASS | HTTP concurrent assign cho hai Customer, chỉ một thành công |
| Direct import + assignment + audit nguyên tử | PASS | Test thành công và trigger ép assignment fail sau Source INSERT |
| Replace/end có ownership, rollback và không ảnh hưởng assignment khác | PASS | Test cross-Customer 404, conflict 409, audit count và assignment state |
| Cùng TNS key gọi hai Source và hoạt động sau replacement | PASS | Mandatory end-to-end HTTP scenario với hai endpoint/credential khác nhau |
| SSE đã admission giữ attribution khi assignment đổi | PASS | Test stream barrier, replace qua HTTP, usage gốc |
| Admin usage filters, Customer usage isolation, null token preservation | PASS | HTTP metadata/filter/usage test và regression |
| Audit actor xác thực, safe metadata, failed operation không có success log | PASS | Test Admin UUID/actions/safe values và audit count |
| Audit failure rollback mutation, append-only theo quyền DB | PASS | REVOKE INSERT gây rollback; UPDATE/DELETE/TRUNCATE bằng restricted role thất bại |
| Gateway role không có quyền inventory write/Admin/session/audit | PASS | Actual permission queries + regression admission bằng gateway_runtime |
| Admin role không owner/DDL/Admin account write/admission execute | PASS | Actual role tests và startup từ chối owner URL |
| Không sửa migrations 001–003, không rewrite kiến trúc Task 1.1 | PASS | Git diff; optional transaction API giữ CLI/regression |
| Regression 58 test cũ | PASS | Chạy lại nguyên bộ test, không sửa/xóa test cũ |
| Build, full suite, secret scan, diff check cuối | PASS | Build PASS, 75/75 tests, scan 86 candidate files PASS, diff check PASS |
| Không Product/Entitlement/Credit/payment/procurement/shared pool | PASS | Phạm vi code mới chỉ thuộc Task 1.2 |
| Không remote DB/provider thật, không commit/deploy | PASS | Test config temporary PostgreSQL + loopback mock; không chạy lệnh remote/commit/deploy |

## I. Giới hạn đã biết

Không phải bản thương mại production-ready. TLS/proxy thật, Docker/ARM64 và provider thật chưa được xác minh ở Task 1.2; native Argon2 đã được chạy trong môi trường Linux/Node 24 hiện tại. Không dùng kết quả mock để suy ra quota độc lập hoặc tính tương thích provider thật.

Rate limiter trong process reset khi restart, không đồng bộ nhiều replica; chưa có session cleanup tự động, password recovery, MFA, browser session integration hoặc advanced RBAC. Hai pool không tách process. Owner/migration vẫn có quyền quản trị DB; audit append-only được bảo đảm theo restricted application role.

Source `available` chỉ dựa metadata nội bộ, không phải quota/health hoặc chứng nhận có thể tái sử dụng. Account upstream có thể giữ response, conversation, file và dữ liệu Customer cũ. Không tự recycling; cần policy reuse được kiểm chứng trước khi giao lại cho Customer khác. Không có assurance về upstream data isolation từ database assignment isolation.

Các scope exclusions của Task 1.2 được giữ. Dừng tại Task 1.2; không triển khai Task 1.3.

# Task 1.2 Final Patch — Báo cáo sửa lỗi sau review

Ngày thực hiện: 2026-11-25. Phạm vi chỉ gồm ba correction được yêu cầu; không thêm endpoint, không rewrite kiến trúc, không commit/deploy hoặc chuyển sang Task 1.3. Mọi DB kiểm thử là PostgreSQL tạm, mọi upstream kiểm thử là mock loopback. Báo cáo Task 1.2 phía trên là baseline lịch sử 75 test; mục này mô tả trạng thái sau Final Patch.

## 1. Root cause

| Vấn đề | Nguyên nhân |
| --- | --- |
| Cross-Customer Source reuse | `SourceAdminService.insert` khóa Source và kiểm tra ACTIVE/expiry nhưng chưa kiểm tra lịch sử `source_assignments`. Kết thúc assignment bỏ ràng buộc unique active nên Customer khác có thể nhận cùng upstream account. Inventory cũng chỉ dựa vào absence of active assignment. |
| Session sống lại sau re-enable | Guard kiểm tra Admin active nhưng disable không cập nhật `revoked_at`. Login verify ngoài transaction rồi kiểm tra active bằng SELECT không khóa; disable có thể commit trước INSERT session. |
| Quyền DB rộng hoặc tồn dư | Admin được SELECT toàn bảng sources/api_keys. REVOKE cấp bảng không dọn hết ACL cấp cột; kiểm tra startup chưa đối chiếu toàn bộ quyền cần/không cần. Script cũ còn tự cấp TEMP cho login khác khi dọn PUBLIC. |

Về ACL cấp cột và quyền cấp bảng, xem [PostgreSQL REVOKE](https://www.postgresql.org/docs/18/sql-revoke.html); cơ chế chờ khóa dùng theo [PostgreSQL row-level locking](https://www.postgresql.org/docs/18/explicit-locking.html#LOCKING-ROWS).

## 2. Thay đổi implementation chính xác

**Source reuse.** Trong `SourceAdminService.insert`, sau SELECT Source FOR UPDATE và trước INSERT assignment, chạy một statement riêng tìm bất kỳ history có `client_id` khác Customer đích. Nếu có, trả conflict 409 chung, không lộ Customer cũ. Statement riêng sau khi chờ khóa nhìn thấy history vừa commit. Assign/replace/CLI/direct import-and-assign dùng chung service này. Partial unique index không đổi. Replace vẫn kết thúc assignment cũ và tạo assignment mới trong transaction hiện có; conflict rollback cả việc end và audit.

`src/sources/inventory.ts` cung cấp SQL derive chung cho CLI và HTTP: `assigned`, `ever_assigned`, `history_conflict`, `allocation_state`, `available`. `available=true` chỉ khi ACTIVE, chưa hết hạn và chưa có bất kỳ history. Các state NEVER_ASSIGNED/CURRENTLY_ASSIGNED/PREVIOUSLY_ASSIGNED không lưu thêm trong DB. Source có lịch sử nhiều Customer bị chặn ở assign, selection/catalog và admission mới; requests đã admission vẫn hoàn tất.

**Session.** Login SELECT thêm `session_version` cùng password hash, verify Argon2id trước mọi row lock rồi gọi một statement `public.issue_admin_session(...)`. Function khóa SHARE trên Admin row và so sánh active/role/password hash/version đã verify trước INSERT. Trigger disable chạy trong transaction UPDATE Admin, tăng version và revoke mọi session chưa revoked. Clock timestamp bảo đảm revoked timestamp không đi trước session created timestamp khi hai transaction bắt đầu khác thứ tự. Nếu issuance giữ khóa trước thì disable phải chờ, sau đó revoke session vừa tạo; nếu disable giữ khóa trước thì issuance chờ và bị từ chối. Version cũng chặn trường hợp disable rồi re-enable hoàn tất giữa verify và issuance. Không giữ khóa lúc Argon2id chạy.

**Privileges.** Hai SQL script chạy transaction, reset table và column ACL trên chín bảng dự án cho đúng role đích và PUBLIC; sau đó grant lại quyền cần. Postcondition đối chiếu quyền cột/table/function thực tế, bao gồm grant option, để reject nếu quyền của grantor khác vẫn tồn tại. Không đổi ownership hoặc membership để sửa role không an toàn. CREATE trên user schema khác bị reject thay vì sửa schema đó. Script không tự cấp quyền cho login khác.

Admin SELECT chỉ metadata Source/Customer key; không SELECT ciphertext, nonce, authentication tag, fingerprint, key version hoặc Customer key hash. INSERT vẫn đủ để lưu ciphertext/hash; UPDATE column grants vẫn đủ cho FOR UPDATE/RETURNING. Admin vẫn đọc password hash để verify, nhưng không INSERT/UPDATE Admin accounts, không INSERT session trực tiếp, không write usage, không EXECUTE Gateway admission. Gateway giữ credential access phục vụ forwarding, không có quyền vào Admin/session/audit hoặc inventory mutation.

`src/admin/privileges.ts` đối chiếu matrix column privileges hiệu lực, quyền table nguy hiểm và function execution; `AdminDatabase` gọi kiểm tra này và kiểm tra CREATE trên mọi user schema. Cấp dư chỉ một cột credential cũng khiến startup fail closed.

## 3. Database migration và deployment implications

Thêm duy nhất `migrations/005_admin_session_safety.sql`:

- `admin_users.session_version bigint NOT NULL DEFAULT 0`, constraint không âm.
- Trigger `admin_disable_sessions` và function `revoke_admin_sessions_on_disable()`.
- Function `issue_admin_session(uuid,uuid,text,timestamptz,text,bigint)` trả boolean, đồng bộ bằng Admin row lock.
- Revoke session chưa revoked của Admin đang disabled tại thời điểm migration.
- Index `source_assignments_history(source_id,client_id)`.
- CREATE OR REPLACE `admit_request` để thêm điều kiện từ chối history của Customer khác; giữ nguyên locks, validation, time recheck, usage INSERT và attribution của migration 003.

Migrations 001–004 giữ nguyên bytes/checksum so với đầu Final Patch. Function SECURITY DEFINER qualify bảng `public`, search_path `pg_catalog,pg_temp`, PUBLIC không có EXECUTE. Chỉ Admin role được EXECUTE issuance; chỉ Gateway role được EXECUTE admission. Không ứng dụng nào được EXECUTE trigger function trực tiếp. Password hash argument của issuance là hash đã verify trong server, không phải plaintext và không xuất ra HTTP/log.

Bước cần làm trong một lần triển khai được phê duyệt: dừng Admin traffic/code cũ, review/backup, apply migration 005 bằng owner, apply lại cả hai grants script, rồi chạy code mới. Script yêu cầu migration 005 đã tồn tại. Không sửa checksum hoặc SQL migration đã áp dụng. Chưa thực hiện các bước này trên remote/staging/production trong Final Patch.

PUBLIC CREATE/TEMP bị thu hồi trong database hiện tại và CREATE trong schema public. Đây là thay đổi database-wide có thể ảnh hưởng role khác vốn dựa vào PUBLIC. DBA cần review và cấp quyền riêng nếu thật sự cần; scripts không tự thay ACL role/schema/bảng không thuộc dự án. Grants dư từ grantor khác không xóa được sẽ làm setup reject và rollback; cần trusted owner xử lý sau review, không tự dùng CASCADE hoặc sửa role liên quan.

## 4. Policy Source reuse sau patch

| Trạng thái Source | Assign/replace |
| --- | --- |
| Chưa từng assigned, ACTIVE và chưa hết hạn | Customer active bất kỳ được nhận |
| Đang assigned | Không thêm active assignment thứ hai; unique index giữ nguyên |
| History chỉ thuộc Customer đích, hiện unassigned, đủ điều kiện | Được reassignment |
| Có history thuộc Customer khác | 409, kể cả assignment đó đã end |
| History thuộc nhiều Customer | Chặn mọi assignment mới và Gateway selection/admission mới; `history_conflict=true` |
| DISABLED/EXHAUSTED/EXPIRED/INVALID hoặc hết hạn | Không eligible, dù cùng historical Customer |

Không có reset, override, automatic recycling, account cleanup hoặc xóa history. Policy dựa vào lịch sử assignment đã ghi nhận, không suy ra upstream data isolation hoặc quota độc lập. In-flight requests đã admission không bị hủy và giữ attribution cũ.

## 5. Session lifecycle sau patch

Login thành công cấp token ngẫu nhiên, DB chỉ lưu SHA-256; TTL và throttle không đổi. Logout revoke session hiện tại. Disable bằng trusted UPDATE Admin revoke toàn bộ session chưa revoked trong cùng transaction, tăng version; re-enable không phục hồi token cũ. Admin phải login mới. Cả lỗi stale issuance và invalid login giữ generic authentication error. Admin HTTP role vẫn không có quyền disable/enable Admin account; thao tác đó thuộc Developer tin cậy.

## 6. Tests mới và các assertion

`test/admin-final-patch.test.cjs` có 14 subtest và một parent:

1. Fresh Source assign, end rồi Customer khác nhận 409; historical Customer nhận lại được, history giữ nguyên.
2. Cross-Customer replace 409 giữ assignment cũ, audit count không đổi; cả CLI assign/replace cũng bị chặn.
3. Hai assign cùng chờ Source lock: historical Customer thành công, Customer khác conflict.
4. Customer khác bắt đầu assign khi history mới chưa commit: sau khi chờ lock, history vừa commit vẫn được nhìn thấy và từ chối.
5. CLI list/HTTP list/detail/filter thống nhất never/current/previous state và available; sole owner vẫn assign lại được.
6. Fixture legacy nhiều Customer không route/catalog/admit được và không assign lại cho bất kỳ owner nào.
7. Nhiều session xác thực thành công trước disable; sau disable tất cả có persisted revoked_at; sau enable vẫn 401, login mới thành công.
8. Issuance chờ một disable chưa commit: barrier kiểm chứng lock wait bằng pg_blocking_pids, sau commit không có session mới.
9. Disable chờ issuance đang giữ SHARE lock: barrier tại session INSERT, session vừa cấp bị revoke khi disable commit và vẫn 401 sau enable.
10. Pause sau Argon2id trước SQL issuance, disable + enable rồi tiếp tục: version mismatch trả 401, login mới vẫn được.
11. Chủ động grant thừa table/column/PUBLIC; startup fail closed, chạy grants hai lần rồi các SELECT secret/usage write/audit write/Admin account write/direct session INSERT/DDL đều bị từ chối thực tế. Gateway credential SELECT và Admin password hash SELECT vẫn được. Grant riêng một cột credential cũng khiến startup fail.
12. Cấp quyền từ một grantor khác: permission setup phải remove hoặc reject rõ ràng; không silently pass khi access dư vẫn còn.
13. CREATE được grant trong unrelated schema: startup và setup reject, ACL schema không bị tự sửa.
14. Elevated functions không PUBLIC execute, có SECURITY DEFINER và search_path an toàn.

Các fixture cũ trong `test/sources.test.cjs` được tăng cường: concurrent race dùng Source riêng, các lần reuse qua Customer khác nay assert 409; vẫn giữ routing, rollback, uniqueness và SSE attribution. `test/admin.test.cjs` xác minh token cũ không sống lại sau re-enable rồi login lại trước kiểm tra logout; SSE replacement hỗ trợ đúng synthetic model Antigravity. Không xóa test, skip test hoặc giảm số test baseline 75.

## 7. Kết quả validation

Môi trường: Node.js v24.22.0, Linux x64, PostgreSQL 18.6 tạm và mock upstream loopback.

| Validation | Kết quả cuối |
| --- | --- |
| `npm run build` | PASS |
| `npm test` | 90/90 PASS, 0 fail, 0 cancelled, 0 skipped, 0 todo; 141.959 giây |
| Baseline Task 1.2 | Đủ 75 test, PASS; fixture được tăng cường đúng policy mới, không xóa hoặc skip test |
| Final Patch mới | 15/15 PASS: 14 subtest + 1 parent |
| `npm run check:secrets` | PASS, 90 candidate files |
| `git diff --check` | PASS |
| Checksum migrations 001–004 | PASS, giữ nguyên so với đầu Final Patch |

Runner đếm 31 top-level và 59 subtest, tổng 90. Có 5 parent trong tổng số này; tương ứng 85 leaf test. Không trình bày 90 là 90 leaf test độc lập. Lần chạy riêng Admin/Source/privilege đạt 29/29, bộ Final Patch riêng đạt 15/15. Không chạy cloud smoke, provider thật hoặc remote migrations.

## 8. File mới/sửa và Git diff

So với working tree lúc bắt đầu Final Patch:

| Loại | File |
| --- | --- |
| Mới | `migrations/005_admin_session_safety.sql` |
| Mới | `src/sources/inventory.ts` |
| Mới | `src/admin/privileges.ts` |
| Mới | `test/admin-final-patch.test.cjs` |
| Sửa | `src/sources/sources.module.ts`, `src/admin/management.ts` |
| Sửa | `src/admin/auth.ts`, `src/admin/database.ts` |
| Sửa | `deploy/least-privilege.sql`, `deploy/source-admin-privileges.sql` |
| Sửa | `test/sources.test.cjs`, `test/admin.test.cjs` |
| Sửa | `README.md`, `IMPLEMENTATION.md` |

Final Patch gồm 14 file: 4 mới, 10 sửa, không xóa. Working tree tổng gồm 27 file thay đổi (16 file tracked sửa, 11 file mới chưa tracked), bao gồm cả Task 1.2 đã có trước patch. Diff so với Git HEAD không phải diff riêng Final Patch. Không thay dependency trong Final Patch.

## 9. PASS / FAIL checklist ba correction

| Correction | Trạng thái | Bằng chứng |
| --- | --- | --- |
| Chặn unsafe cross-Customer Source reuse trên service/CLI/HTTP, metadata đúng, rollback/concurrent/in-flight giữ nguyên | PASS | Shared locked history check, Inventory helper, source/e2e/SSE regression và tests Final Patch 1–6 |
| Disable revoke mọi session vĩnh viễn, re-enable cần login mới, login/disable race an toàn, không giữ lock lúc hash | PASS | Migration 005 trigger + issuance/version check; barrier tests Final Patch 7–10 |
| Thu hẹp credential SELECT; dọn/reject ACL dư theo table/column/PUBLIC/grantor; giữ least privilege và không đổi đối tượng không liên quan | PASS | Grants transaction + postcondition, startup matrix, actual role operations và tests Final Patch 11–14 |
| Build/full suite/scan/diff cuối | PASS | Build PASS; 90/90 test PASS; scan 90 candidate files PASS; diff check PASS |

## 10. Giới hạn còn lại

Policy chỉ biết history trong PostgreSQL. Legacy Source có history nhiều Customer bị chặn, không tự xác định Customer đúng hoặc dọn dữ liệu upstream. Owner phải review dữ liệu/nguồn thay thế; patch không cung cấp override và không sửa lịch sử. Chỉ Source có lịch sử đơn nhất mới được cùng Customer sử dụng lại khi đủ điều kiện.

Trigger/version/session guarantees giả định trusted owner không cố bypass trigger, reset version hoặc tự tạo/unrevoke session. Owner vẫn là security boundary; application role không có quyền đó. Hai pool cùng process không tạo process isolation. Login limiter vẫn local process; không thêm MFA/RBAC/distributed limiter/session cleanup.

Không xác minh provider thật, quota, TLS/proxy triển khai thật, Docker/ARM64 hoặc môi trường remote. Không claim production readiness. Product Catalog/Entitlement/Credit/payments/automatic allocation/procurement/cleanup và Task 1.3 nằm ngoài phạm vi.

# BÁO CÁO IMPLEMENTATION — SHOP TNS TASK 1.3

## 1. Tổng quan kết quả

Task 1.3 bổ sung Product Catalog, Plan Version và biểu giá bất biến, Entitlement độc lập, cấu hình API Key, Package Selection và Credit Engine. Phạm vi kiểm chứng là cơ sở dữ liệu PostgreSQL cô lập trên loopback với dữ liệu giả lập.

**PASS** cho build, regression, migration và ACL trong môi trường cô lập. Sẵn sàng static review.

Gateway trực tiếp vẫn sử dụng hành vi của Task 1.2. Các yêu cầu `POST /v1/responses` và `GET /v1/models` chưa áp dụng Entitlement, Credit hoặc policy Universal/Restricted. Task 1.4 là điều kiện trước khi mở truy cập thương mại.

## 2. Kiểm tra checkpoint trước implementation

- Git sạch ở commit `8521eb99c084bdee0245e7a1d3946af3f757d3c9` (*Admin Authentication & Management API*). `git status --short`, `git diff --stat` và `git diff --check` ban đầu đều không có thay đổi.
- Lần chạy đầu dừng ở build do thiếu `argon2`. `npm ci` khôi phục dependency từ lockfile, không sửa dependency dự án.
- Snapshot chưa chỉnh sửa trên D: chạy 90 test, 89 PASS và 1 FAIL do Windows giữ file PostgreSQL khi cleanup (EBUSY). Lần chạy trên ổ tạm C: cũng gặp lỗi cleanup và bị dừng. Chạy lại cùng checkpoint với duy nhất tùy chọn retry cleanup trong bản sao cho kết quả **90/90 PASS** gồm 85 leaf và 5 parent, FAIL 0, CANCEL 0, SKIP 0. Không thay assertion hoặc mã nghiệp vụ của checkpoint.
- Chụp SHA-256 của migrations 001–005 trước khi sửa. Phần 13 đối chiếu các giá trị.

## 3. Các quyết định nghiệp vụ đã triển khai

| Quyết định | Triển khai | Bằng chứng | Trạng thái |
| --- | --- | --- | --- |
| Q1 | Universal mặc định tự chuyển. Restricted và Universal khóa gói giới hạn một Entitlement của cùng Customer. Credit nằm ở Entitlement. | FK kép trong 006, `entitlements.ts`, `selection.ts`, kiểm thử cạnh tranh của hai Key | PASS |
| Q2 | Grant mặc định chờ kích hoạt. Kiểm tra coverage của tất cả model trước khi ghi thời hạn, Credit và Audit cùng transaction. | `catalog_activate`, kiểm thử thiếu Source, kích hoạt đồng thời và grant kích hoạt ngay | PASS |
| Q3 | Xuất bản nguyên tử, chỉ một phiên bản đang bán cho mỗi Plan. Quyền model và tariff cũ được đóng băng. | Index một bản đang bán, trigger bất biến và kiểm thử xuất bản đồng thời | PASS |
| Q4 | Public model ID duy nhất toàn cục, mapping Source tường minh, xác nhận với `supported_models`. | UNIQUE, `catalog_set_mapping`, view coverage và kịch bản hai Product | PASS |
| Q5 | `BIGINT`/TypeScript `BigInt`, đơn vị microcredit, làm tròn một lần sau khi cộng hai thành phần. | `credit.ts`, kiểm thử trên mốc an toàn của JavaScript và tràn số | PASS |

## 4. Danh sách file thay đổi

**File mới**

| File | Trách nhiệm |
| --- | --- |
| `migrations/006_product_catalog_credit_engine.sql` | Schema, view coverage, ràng buộc, trigger và hàm mutation |
| `src/catalog/catalog.ts` | Catalog, mapping, tariff, Plan và xuất bản Plan Version |
| `src/catalog/catalog.controller.ts` | 28 route Admin với guard hiện có |
| `src/catalog/entitlements.ts` | Grant, kích hoạt, thu hồi, adjustment, ledger và policy |
| `src/catalog/selection.ts` | Đọc ứng viên Entitlement/Source với chi phí riêng theo tariff |
| `src/catalog/coverage.ts` | Khóa giao dịch coverage và so sánh trước/sau khi thay Source |
| `src/catalog/credit.ts` | Tính giá chính xác, reserve, settle, release và đối soát chỉ đọc |
| `src/admin/mutation.ts` | Transactional Audit và chuyển lỗi nghiệp vụ cho Admin |
| `test/catalog-migration.test.cjs` | Nâng cấp dữ liệu 005, SHA-256 và tính toán chính xác |
| `test/catalog.test.cjs` | Kịch bản tổng hợp, API, ACL và cạnh tranh PostgreSQL |

**File cập nhật**

| File | Trách nhiệm |
| --- | --- |
| `src/admin/admin.module.ts` | Đăng ký controller và service mới |
| `src/admin/database.ts`, `src/admin/privileges.ts` | Xác minh ACL hiệu lực, thuộc tính role và ownership |
| `src/admin/management.ts` | Dùng Audit chung, trả metadata policy và lấy khóa coverage trước khóa hàng |
| `src/sources/sources.module.ts` | Kiểm tra coverage khi thay Source từ HTTP hoặc CLI |
| `deploy/least-privilege.sql`, `deploy/source-admin-privileges.sql` | Đồng bộ ACL migration 006 và từ chối quyền thừa |
| `scripts/verify-runtime.cjs` | Gọi validator Gateway ACL trong quy trình xác minh hiện có |
| `test/helpers.cjs` | Hỗ trợ tạo database trống cho test nâng cấp và thử lại cleanup khi Windows còn giữ file |
| `README.md`, `IMPLEMENTATION.md` | Tài liệu vận hành và báo cáo triển khai |

Không xóa file.

## 5. Database Schema và Migration

Migration `006_product_catalog_credit_engine.sql` chạy qua bộ nạp migration hiện có. PostgreSQL nhận ba cột policy ở `api_keys` với default `UNIVERSAL`, `NULL`, `true`. Nâng cấp không seed dữ liệu thương mại hoặc tài chính.

| Đối tượng | Khóa và ràng buộc |
| --- | --- |
| `products` | UUID PK, code ổn định và UNIQUE, metadata giới hạn, trạng thái ACTIVE/DISABLED |
| `product_models` | UUID PK, FK Product, UNIQUE public model ID toàn cục, protocol OPENAI_RESPONSES |
| `source_model_mappings` | PK kép Source/Model, FK hai phía, upstream model ID hợp lệ và cờ active |
| `plans` | UUID PK, FK Product, UNIQUE code theo Product, trạng thái ACTIVE/RETIRED |
| `plan_versions` | UUID PK, FK Plan/Product, UNIQUE số phiên bản theo Plan, index UNIQUE có điều kiện cho PUBLISHED, Credit dương, duration 1–315.360.000 giây, giá XTR nguyên không âm |
| `model_tariffs` | UUID PK, FK Model, UNIQUE version theo Model, giá input/output nguyên không âm, trigger bất biến |
| `plan_version_models` | PK kép Version/Model, FK kép buộc cùng Product và cùng Model của tariff, trigger đóng băng quyền sau publish |
| `entitlements` | UUID PK, FK Customer/Version, UNIQUE Customer/grant reference, UNIQUE kép cho FK policy và reservation, check thời gian và `0 <= reserved <= posted` |
| `credit_ledger` | UUID PK, FK Entitlement và Admin khi áp dụng, UNIQUE theo Entitlement/event/reference, index chỉ cho một GRANT, check dấu và actor theo event |
| `credit_reservations` | UUID PK, UNIQUE request reference toàn cục, FK kép tới Entitlement/Version và FK bộ ba Version/Model/Tariff, check lifecycle và số tiền giữ/settle |

Các index phục vụ danh sách Model/Plan theo Product, mapping theo Model, Entitlement hợp lệ theo Customer và thời hạn, ledger theo Entitlement/thời gian và số Credit giữ theo các dòng HELD. Không dùng sequence mới.

View `catalog_source_coverage` dùng quyền của caller. `catalog_covered_models` là hàm đọc dùng khi bảo toàn coverage. Hàm mutation gồm `catalog_set_mapping`, `catalog_publish_plan`, `catalog_retire_version`, `catalog_grant`, `catalog_activate`, `catalog_revoke`, `catalog_adjust`, `catalog_reserve` và `catalog_finish_reservation`. `catalog_audit` là helper nội bộ của các hàm tài chính. Bốn hàm trigger bảo vệ lịch sử, phiên bản, quyền model và chuyển trạng thái hold.

Entitlement lưu `PENDING_ACTIVATION`, `ACTIVE`, `REVOKED`. API suy ra `EXPIRED` và `EXHAUSTED`. Reservation lưu `HELD`, `SETTLED`, `RELEASED`. Tất cả số dư và lượng Credit dùng microcredits. Giá XTR lưu theo đơn vị Stars nguyên.

## 6. Mối quan hệ giữa các bảng

```text
Product 1──* Product Model 1──* Model Tariff
Product 1──* Plan 1──* Plan Version 1──* Plan Version Model
Plan Version Model ── Product Model + Model Tariff đúng model, cùng Product
Source 1──* Source Model Mapping *──1 Product Model
Customer 1──* Source Assignment *──1 Source
Customer 1──* API Key ── Entitlement tùy chọn, cùng Customer
Customer 1──* Entitlement *──1 Plan Version
Entitlement 1──* Credit Ledger
Entitlement 1──* Credit Reservation ── quyền model và tariff của Version
```

Giữ nguyên schema của `clients`, `sources`, `source_assignments`, `api_requests`, `admin_users`, `admin_sessions`, `admin_audit_logs` và `schema_migrations`. API Key giữ nguyên identity, HMAC và dữ liệu sẵn có.

## 7. Admin REST API

Thêm **28 route**, tổng cộng **51 route Admin**. Cột Admin yêu cầu Bearer session hợp lệ và transport guard hiện có. Danh sách nhận `limit` 1–100 và `offset` 0–100.000.

| Method | Path | Mục đích | Xác thực | Audit action |
| --- | --- | --- | --- | --- |
| POST | `/admin/products` | Tạo Product | Admin | `PRODUCT_CREATE` |
| GET | `/admin/products` | Danh sách Product | Admin | — |
| GET | `/admin/products/:productId` | Chi tiết Product | Admin | — |
| PATCH | `/admin/products/:productId` | Sửa thông tin hoặc trạng thái Product | Admin | `PRODUCT_UPDATE` |
| POST | `/admin/products/:productId/models` | Tạo model công khai | Admin | `PRODUCT_MODEL_CREATE` |
| GET | `/admin/products/:productId/models` | Danh sách model | Admin | — |
| PATCH | `/admin/products/:productId/models/:modelId` | Đổi trạng thái model | Admin | `PRODUCT_MODEL_UPDATE` |
| GET | `/admin/sources/:sourceId/model-mappings` | Danh sách mapping của Source | Admin | — |
| POST | `/admin/sources/:sourceId/model-mappings` | Khai báo mapping | Admin | `SOURCE_MODEL_MAPPING_CREATE` |
| PATCH | `/admin/sources/:sourceId/model-mappings/:modelId` | Sửa hoặc vô hiệu hóa mapping | Admin | `SOURCE_MODEL_MAPPING_UPDATE` |
| POST | `/admin/products/:productId/models/:modelId/tariffs` | Thêm phiên bản biểu giá | Admin | `MODEL_TARIFF_CREATE` |
| GET | `/admin/products/:productId/models/:modelId/tariffs` | Danh sách phiên bản biểu giá | Admin | — |
| POST | `/admin/products/:productId/plans` | Tạo Plan | Admin | `PLAN_CREATE` |
| GET | `/admin/products/:productId/plans` | Danh sách Plan | Admin | — |
| GET | `/admin/plans/:planId` | Chi tiết Plan và phiên bản đang bán | Admin | — |
| PATCH | `/admin/plans/:planId` | Sửa thông tin hoặc trạng thái bán | Admin | `PLAN_UPDATE` |
| POST | `/admin/plans/:planId/versions` | Xuất bản trọn bộ phiên bản và quyền | Admin | `PLAN_VERSION_PUBLISH` |
| GET | `/admin/plans/:planId/versions` | Lịch sử phiên bản | Admin | — |
| GET | `/admin/plans/:planId/versions/:versionId` | Chi tiết quyền và biểu giá | Admin | — |
| POST | `/admin/plans/:planId/versions/:versionId/retire` | Ngừng bán phiên bản | Admin | `PLAN_VERSION_RETIRE` |
| POST | `/admin/customers/:customerId/entitlements` | Cấp Entitlement, có thể kích hoạt ngay | Admin | `ENTITLEMENT_GRANT` + `ENTITLEMENT_ACTIVATE` khi kích hoạt ngay |
| GET | `/admin/customers/:customerId/entitlements` | Danh sách Entitlement của Customer | Admin | — |
| GET | `/admin/customers/:customerId/entitlements/:entitlementId` | Chi tiết gói, số dư và coverage | Admin | — |
| POST | `/admin/customers/:customerId/entitlements/:entitlementId/activate` | Kích hoạt và cấp Credit ban đầu | Admin | `ENTITLEMENT_ACTIVATE` |
| POST | `/admin/customers/:customerId/entitlements/:entitlementId/revoke` | Thu hồi quyền dùng trong tương lai | Admin | `ENTITLEMENT_REVOKE` |
| GET | `/admin/customers/:customerId/entitlements/:entitlementId/ledger` | Lịch sử Credit | Admin | — |
| POST | `/admin/customers/:customerId/entitlements/:entitlementId/adjustments` | Điều chỉnh Credit có dấu | Admin | `CREDIT_ADJUSTMENT` |
| PATCH | `/admin/customers/:customerId/api-keys/:apiKeyId/policy` | Cấu hình policy của API Key | Admin | `API_KEY_POLICY_UPDATE` |

Ví dụ body grant với UUID đại diện.

```json
{"planVersionId":"00000000-0000-4000-8000-000000000001","operationReference":"fixture-grant","reason":"Cấp gói giả lập","activate":false}
```

Một phần response grant và response policy.

```json
{"id":"00000000-0000-4000-8000-000000000002","status":"PENDING_ACTIVATION","balance_units":"0","reserved_units":"0","available_units":"0","expires_at":null}
```

```json
{"policy_type":"RESTRICTED","preferred_entitlement_id":"00000000-0000-4000-8000-000000000002","auto_switch":false,"live_gateway_policy_enforced":false}
```

## 8. Business Logic

- Product và Model có công tắc vận hành. Plan mang trạng thái bán. Phiên bản đã cấp tiếp tục xác định quyền và tariff dù Plan ngừng bán. Một grant mới chỉ dùng version đang PUBLISHED của Product và Plan đang ACTIVE. Phiên bản cũ vẫn kích hoạt được cho Entitlement đã cấp nếu đủ coverage.
- Mỗi Entitlement có thời hạn và số dư độc lập. Kích hoạt dùng thời điểm PostgreSQL sau khi đã lấy khóa, cấp GRANT đúng một lần và tính hạn từ version. Thu hồi chặn request mới trong foundation và giữ nguyên số dư, lịch sử, hold được chấp nhận trước đó.
- Selection dùng Customer và Key đang có hiệu lực, model được cấp, tariff bất biến, thời hạn, Credit khả dụng và Source coverage. Sắp theo preferred, hết hạn sớm, tạo sớm và UUID. Source ưu tiên MANUAL, priority thấp hơn, thời điểm tạo assignment và UUID. Ước lượng theo tariff của từng ứng viên. Kết quả chỉ đọc.
- Source phải đã assign đúng Customer, không có xung đột lịch sử và còn hoạt động. Mapping phải khớp khai báo của Source và Base URL được app phê duyệt khi lưu. Thay Source hoặc sửa mapping bảo toàn các model đang có coverage. Disable hoặc end phục vụ xử lý sự cố có thể làm mất coverage. Detail Entitlement hiển thị `hasSourceCoverage`.

## 9. Credit Engine

TypeScript dùng `BigInt` và trả số nguyên qua chuỗi thập phân. Một Credit có 1.000.000 microcredits. Rate là microcredits trên 1.000.000 token input/output tương ứng. Tính tổng hai tích trước khi chia và làm tròn lên một lần. Giới hạn dương của storage là 9.223.372.036.854.775.807. Kết quả vượt giới hạn bị từ chối. Chi phí ước lượng bằng 0 dùng hold tối thiểu một microcredit vì hold phải dương.

Ledger nhận GRANT, ADJUSTMENT và USAGE_DEBIT. Mỗi mutation đổi số dư ghi ledger cùng transaction. Adjustment âm giữ nguyên vùng đã reserve. Reserve giữ Credit mà không đổi posted. Settling trừ phí thực tế, bỏ hết hold và chỉ ghi debit khi phí dương. Release chỉ bỏ hold. Nếu actual vượt hold, reservation giữ trạng thái HELD. Settlement/release hợp lệ sau expiry hoặc revoke đối với hold đã được nhận.

Grant idempotency lấy khóa Customer, so sánh version, lý do đã trim và cờ kích hoạt. Activate khóa Entitlement và replay theo identity. Adjustment theo Entitlement + reference, so sánh delta và lý do đã trim. Reserve dùng request reference duy nhất, so sánh Entitlement/Model/Tariff/amount. Terminal replay so sánh trạng thái và phí. Tiến trình khác dùng cùng ràng buộc DB. Audit thuộc cùng transaction. Các lần replay tài chính không phát sinh ledger hay Audit mới.

Thứ tự khóa là advisory lock coverage khi luồng cần, sau đó khóa Customer khi cần, rồi Entitlement, rồi reservation khi kết thúc hold. Kích hoạt lấy khóa chia sẻ của assignment và Source để xác nhận coverage. Grant từ khóa Customer đi qua khóa Plan để xác nhận điều kiện bán. Xuất bản tuần tự qua khóa Plan và index UNIQUE. Thay Source và sửa mapping giữ khóa coverage qua phép so sánh trước/sau. Các transaction giữ khóa ngắn và không gọi upstream.

Đối soát một snapshot xác nhận `posted = SUM(ledger.delta)`, `held = SUM(HELD.reserved)` và `available = posted - held`. Đối soát không tự sửa dữ liệu.

| Kịch bản kiểm thử | Posted | Reserved | Available |
| --- | ---: | ---: | ---: |
| Cấp gói Basic | 100 | 0 | 100 |
| Giữ 10 Credit | 100 | 10 | 90 |
| Settle 6 Credit, kể cả replay | 94 | 0 | 94 |
| Gói độc lập 100 Credit, hai connection cùng giữ 80 | 100 | 80 | 20 |
| Settle hold thắng cho 50 Credit | 50 | 0 | 50 |

Mỗi case settle dương ghi một USAGE_DEBIT. Case duyệt đồng thời đối chiếu số dư và số Credit giữ với ledger và các reservation còn HELD.

## 10. Security và Database Privileges

| Định danh | Quyền mới |
| --- | --- |
| `source_admin` | SELECT Catalog, coverage, Entitlement và ledger. INSERT/UPDATE theo cột trên Product, Model và Plan. INSERT tariff. SELECT/UPDATE cột policy trên API Key. EXECUTE các hàm giới hạn cho mapping, publish/retire, grant, activate, revoke và adjustment. |
| `gateway_runtime` | Quyền Task 1.2 phục vụ đường dẫn request hiện hữu. Không đọc hoặc mutate bảng mới, cột policy hoặc thực thi các hàm tài chính. |
| Migration owner | DDL và sở hữu hàm. Kết nối owner dùng để chạy reserve/settle/release trong test cô lập. |
| PUBLIC | Không có quyền dự án trên bảng/cột hoặc EXECUTE trên các hàm được quản lý. |

Admin và Gateway không có quyền sửa ledger, hold, balance, tariff cũ, version hoặc quyền model đã xuất bản. SQL và validator kiểm tra quyền hiệu lực theo bảng/cột/hàm, grant option, PUBLIC, ownership, role membership, CREATE/TEMP, quyền sequence và MAINTAIN khi PostgreSQL hỗ trợ. Hàm SECURITY DEFINER có `search_path` cố định `pg_catalog, pg_temp`, định danh object thuộc schema public tường minh và xác minh owner theo `schema_migrations`. Các FK kép giữ ranh giới Customer và quyền model.

HTTP session được xác thực trong NestJS. SQL nhận actor từ backend tin cậy và ghi Audit cùng transaction, không xác thực độc lập phiên HTTP. Hai pool dùng chung tiến trình NestJS. Quyền owner chỉ dùng cho migration và thiết lập/kiểm thử cô lập. Nhật ký không chứa credential do backend cung cấp.

## 11. Kết quả Automated Tests

**107/107 PASS** gồm 101 test leaf và 6 test parent. Có 17 test mới gồm 16 leaf và 1 parent. FAIL 0, CANCEL 0, SKIP 0. Tất cả 90 test hồi quy hiện có đều chạy và PASS trong suite mới.

Kiểm thử mới bao phủ nâng cấp từ dữ liệu có sẵn, SHA-256, toàn bộ route được bảo vệ, nested ownership, catalog, trạng thái gói, policy, selection không gọi upstream, ledger, rollback Audit/Ledger và ACL với role thực. Kịch bản tổng hợp gồm hai Product, ba model, ba gói chính và ba Source chính, kiểm tra fallback, thay Source và publish mới.

Bài test khóa hàng hoặc advisory lock qua connection chặn, quan sát `pg_stat_activity` để xác nhận hai connection đang chờ rồi mới commit. Các ca gồm grant, activation, hai hold trên một số dư, hai reserve giống nhau, settle lặp, settle cạnh tranh release, adjustment cạnh tranh reserve, revoke cạnh tranh reserve, publish và thay Source cạnh tranh activation.

## 12. Kết quả Validation Commands

| Lệnh | Trạng thái | Kết quả |
| --- | --- | --- |
| `npm run build` | PASS | TypeScript build thành công, exit 0 |
| `npm test` | PASS | 107 test, 107 PASS, FAIL 0, CANCEL 0, SKIP 0, exit 0 |
| `npm run check:secrets` | PASS | 100 file ứng viên, exit 0 |
| `git diff --check` | PASS | Exit 0. Kiểm tra whitespace bổ sung trên 10 file mới cũng sạch. |

Môi trường gồm Windows 11 Pro 10.0.26200, Node.js 24.22.0, npm 11.19.1 và PostgreSQL 18.6 nhúng trên loopback. Chỉ dùng credential test ngẫu nhiên hoặc placeholder, dữ liệu giả, và mock upstream. Đã chạy migration trống, migration từ checkpoint có dữ liệu và hai grants script nhiều lần bằng owner cô lập. Lệnh `npm run verify:privileges` dành cho cấu hình Neon **NOT VERIFIED** theo yêu cầu chạy cục bộ. Cùng validator được gọi qua kết nối PostgreSQL test thật với cả ACL hợp lệ và ACL sai.

## 13. Migration Checksum Verification

| Migration | SHA-256 trước và sau |
| --- | --- |
| 001_initial.sql | `b0e2fa94cc09122012c79ff05d07408b36bd5d1406ce6e37f5a4a808a8483ee2` |
| 002_sources.sql | `76f1a37b96f175443b2de0e8b26a01de3dd03bcaa26fb392141bdd78bc19c463` |
| 003_request_admission.sql | `bb96f1fe47b13333687696e9190a079b99298a2646918fcb3ed138131069a02a` |
| 004_admin_management.sql | `139ef9b185cf91839459bfa300aabd4decefe0f47a63ddf9b9ecd43007c3967e` |
| 005_admin_session_safety.sql | `cb50076008f1e6f783a80e754a94a756f3061c0cf142045fd1a75472928274c3` |

**PASS.** SHA-256 trên disk trùng trước và sau. Kiểm thử nâng cấp xác nhận các bản ghi checksum và thời điểm áp dụng của 001–005 được giữ nguyên.

## 14. Sai khác so với thiết kế đề xuất

- Publish sử dụng trạng thái DRAFT trong một transaction nội bộ. HTTP nhận cấu hình đầy đủ và xuất bản ngay. Có thêm endpoint retire version và PATCH mapping. Quy tắc mua/cấp gói giữ đúng phạm vi đã duyệt.
- XTR là currency triển khai cho MVP. Mapping lưu cờ active và view coverage tập trung để kiểm tra sự đồng thuận với Source. Số tiền hold tối thiểu cho estimate 0 là một microcredit, phí settle vẫn có thể bằng 0. Nội dung thuộc lựa chọn triển khai Task 1.3, không mở rộng quyền bán hoặc thanh toán.
- Reference của grant có namespace Customer, adjustment có namespace Entitlement, reserve dùng ID toàn cục. Dùng FK bổ sung để buộc quyền model/tariff và quyền sở hữu ở DB. REFUND tài chính và API hold/settle/release được để ngoài phạm vi.
- Thu hồi hay disable gói không tự chuyển Credit, gia hạn hoặc tạo refund. Các thay đổi không có yêu cầu thay đổi chính sách nghiệp vụ riêng ngoài Q1–Q5.

## 15. Giới hạn và Technical Backlog

- Không còn blocker kỹ thuật trong phạm vi triển khai và kiểm thử cục bộ. Static review và phê duyệt của Project Owner vẫn là các bước review dự án.
- Advisory lock coverage dùng chung cho các thao tác Admin liên quan. Đo contention nếu khối lượng thao tác tăng là một hạng mục backlog.
- Coverage là cấu hình nội bộ. Quyền thương mại, tài khoản upstream, quota, tình trạng provider và triển khai thực tế chưa được xác minh. Các mục này là điều kiện riêng trước khi vận hành thương mại.
- Kết quả Package Selection cần revalidate trong transaction admission Task 1.4. Task 1.4 còn chịu trách nhiệm enforce Entitlement/Key trên Gateway và model discovery, giữ tiền theo request thật, hạch toán Usage JSON/SSE, model rewriting, policy usage thiếu, xử lý charge vượt hold và reconciliation.
- Chưa triển khai live Gateway Credit billing hoặc live Entitlement/Key enforcement. Không có payment, Dashboard hoặc tự động mua/cấp Source trong thay đổi này.

## 16. Files đề xuất gửi Reviewer

1. Schema và ràng buộc — `migrations/006_product_catalog_credit_engine.sql`.
2. Credit và transaction — `src/catalog/credit.ts`, migrations phần `catalog_activate`, `catalog_adjust`, `catalog_reserve`, `catalog_finish_reservation`.
3. Entitlement — `src/catalog/entitlements.ts`, `src/catalog/catalog.ts`, `src/catalog/catalog.controller.ts`, `src/admin/mutation.ts`.
4. Selection, policy và Source — `src/catalog/selection.ts`, `src/catalog/coverage.ts`, `src/catalog/entitlements.ts`, `src/sources/sources.module.ts`, `src/admin/management.ts`.
5. ACL — `deploy/least-privilege.sql`, `deploy/source-admin-privileges.sql`, `src/admin/privileges.ts`, `src/admin/database.ts`, `scripts/verify-runtime.cjs`.
6. Kiểm thử tài chính và cạnh tranh — `test/catalog.test.cjs`, `test/catalog-migration.test.cjs`, `test/helpers.cjs`.

## 17. Kết luận

Task 1.3 sẵn sàng static review. Các lệnh validation bắt buộc đã PASS. Xác minh Neon, nhà cung cấp thật và môi trường thương mại chưa thực hiện theo phạm vi. Thay đổi Git còn uncommitted. Không commit, push, deploy, chạy Neon migration hoặc gọi provider thật. Quyền phê duyệt thuộc Project Owner sau khi Technical Reviewer hoàn thành review.

# BÁO CÁO IMPLEMENTATION — SHOP TNS TASK 1.3 FINAL PATCH

## 1. Tổng quan Final Patch

Final Patch xử lý F01–F08 trong phạm vi Task 1.3. Baseline trước khi sửa chạy trên PostgreSQL cô lập đạt **107/107 PASS**, gồm 101 leaf và 6 parent. Git ở commit `8521eb9` với thay đổi Task 1.3 chưa commit. Các thay đổi đó được giữ lại.

**PASS** cho 134/134 test, build, migration cục bộ, ACL và kiểm tra Git. Sẵn sàng cho static review.

Gateway trực tiếp vẫn phục vụ theo mô hình Task 1.2. Entitlement, policy của API Key và Credit Engine ở phạm vi nội bộ. Task 1.4 chưa bắt đầu.

## 2. Root Cause và Correction

| Finding | Nguyên nhân | Sửa đổi | File chính | Trạng thái |
| --- | --- | --- | --- | --- |
| F01 | Timestamp đầu transaction có thể đảo thứ tự ghi sổ thực tế | `entry_no` theo Entitlement, trigger cấp số dưới khóa hàng, phân trang theo số thứ tự | `migrations/007_financial_integrity_source_policy.sql`, `src/catalog/entitlements.ts` | PASS |
| F02 | Posted bằng reserved bị suy ra là EXHAUSTED | EXHAUSTED dựa trên posted bằng 0. Tách `credit_availability` | `src/catalog/entitlements.ts` | PASS |
| F03 | Gateway chỉ kiểm tra đọc migration khi khởi động | Gọi validator ACL bắt buộc khi NestJS init, dùng role hạn chế cả trong test | `src/database/database.module.ts`, `test/helpers.cjs`, `test/gateway-startup.test.cjs` | PASS |
| F04 | Coverage chỉ dựa trên metadata đã lưu | Dùng snapshot Base URL chính xác từ `UpstreamPolicy` và hàm SQL eligibility dùng chung | Migration 007, `src/catalog/`, `src/sources/` | PASS |
| F05 | `now()` giữ thời điểm đầu transaction khi chờ khóa | Khóa Source rồi kiểm tra `clock_timestamp()`, kiểm tra lại thời hạn sau insert | `src/sources/sources.module.ts` | PASS |
| F06 | Thiếu test lỗi ghi sổ lúc kích hoạt và settle | Tiêm lỗi GRANT, activation Audit và USAGE_DEBIT trên PostgreSQL thật | `test/task13-final-patch.test.cjs` | PASS |
| F07 | Nghi vấn đảo advisory lock chưa được xác nhận ở code cũ | Giữ assign không lấy advisory lock, sắp thứ tự Customer/Assignment/Source và kiểm thử từng luồng chờ thật | `src/sources/sources.module.ts`, `test/task13-final-patch.test.cjs` | PASS |
| F08 | Chỉ dẫn lịch sử và thiết lập hiện tại chưa tách rõ | Runbook hiện hành dùng migration 007 và hai role, bổ sung ví dụ API và giới hạn thương mại | `README.md`, `.env.example`, `IMPLEMENTATION.md` | PASS |

## 3. Credit Ledger Ordering

Migration 007 thêm `entry_no BIGINT NOT NULL CHECK (entry_no>0)` và `UNIQUE (entitlement_id,entry_no)`. Trigger lấy khóa hàng Entitlement, sau đó cấp `max(entry_no)+1` và ghi thời điểm thực bằng `clock_timestamp()`. GRANT, ADJUSTMENT và USAGE_DEBIT dương dùng chung trigger. Rollback hủy cả thay đổi số dư và dòng mang số mới. Replay thành công không insert thêm.

API Ledger trả số thứ tự dạng chuỗi thập phân và dùng `ORDER BY entry_no DESC`. Test bắt đầu transaction A trước, để B commit điều chỉnh +20 trước, sau đó A ghi -5. Ledger thực tế theo chiều tăng là GRANT +100, ADJUSTMENT +20, ADJUSTMENT -5, USAGE_DEBIT -6. Số dư sau từng dòng là 100, 120, 115 và 109 microcredits. Test tính lại toàn chuỗi, xác nhận số dư materialized 109 và kiểm tra phân trang cũng như replay.

## 4. Entitlement Lifecycle

| Trạng thái hiệu lực | Posted | Reserved | Available | `credit_availability` |
| --- | ---: | ---: | ---: | --- |
| ACTIVE | 100 | 0 | 100 | AVAILABLE |
| ACTIVE | 100 | 80 | 20 | AVAILABLE |
| ACTIVE | 100 | 100 | 0 | FULLY_RESERVED |
| EXHAUSTED | 0 | 0 | 0 | NO_CREDIT |
| PENDING_ACTIVATION | 0 | 0 | 0 | INELIGIBLE |
| EXPIRED hoặc REVOKED | Bất kỳ hợp lệ | Bất kỳ hợp lệ | Posted trừ reserved | INELIGIBLE |

List và detail dùng cùng biểu thức. Availability từ chối nhận hold mới khi gói chưa bắt đầu, đã hết hạn hoặc đã thu hồi, kể cả còn Credit. FULLY_RESERVED là giá trị dẫn xuất và không thay trạng thái lưu. Release bỏ hold, settle một phần trả lại phần bị giữ dư, settle hết posted tạo EXHAUSTED và adjustment dương có thể phục hồi gói hợp lệ.

## 5. Gateway Startup Security

`DatabaseService.onModuleInit()` kiểm tra khả năng đọc migration và ACL hiệu lực bằng `validateGatewayPrivileges()`. Khi lỗi, pool đóng và thông báo startup không chứa URL, credential hoặc lỗi SQL gốc. Kiểm tra chạy cả khi không cấu hình Admin pool. `AdminDatabase` tiếp tục có kiểm tra riêng khi được cấu hình. Runtime preflight dùng lại validator để đồng bộ yêu cầu.

Test khởi tạo NestJS và gọi `/health` từ tiến trình con. Owner, role có CREATEDB, SELECT bảng Ledger, SELECT cột policy và EXECUTE hàm settlement đều bị từ chối. Tháo từng quyền sai phục hồi startup. Kiểm thử cũng khởi động thành công cả hai pool đúng quyền và từ chối Admin pool dùng owner. Các regression fixture dùng owner để provision và role Gateway hạn chế cho HTTP thật.

## 6. Source Eligibility

`UpstreamPolicy.approvedBaseUrls()` tạo snapshot từ cấu hình triển khai bằng chính logic phê duyệt Base URL. Snapshot do backend hoặc CLI tin cậy truyền theo tham số SQL. HTTP DTO không nhận danh sách này. Eligibility xét Customer active, Source active chưa hết hạn, assignment hiện tại với lịch sử cùng Customer, Product/Model active, mapping active phù hợp `supported_models` và Base URL còn được phê duyệt.

Activation, grant kích hoạt ngay, Package Selection, detail coverage, mapping và kiểm tra khi thay Source dùng chung điều kiện SQL. Assign và inventory kiểm tra cùng snapshot chính sách. Sau restart bỏ endpoint, test HTTP và CLI xác nhận Source mất eligibility, activation mới thất bại, immediate grant rollback, fallback dùng Source đã duyệt và replay giữ Credit cùng ngày hết hạn. Disable và end vẫn hoạt động để xử lý sự cố.

Transaction đánh giá metadata nên không gọi DNS hoặc upstream. Live transport giữ nguyên kiểm tra DNS/IP, TLS, redirect và hành vi POST. Coverage không xác nhận health, quota, credential thật hoặc quyền thương mại.

## 7. Transaction và Lock Ordering

| Luồng | Thứ tự chính |
| --- | --- |
| Assign và import-and-assign | Khóa Customer rồi Source. Kiểm tra lịch sử và trạng thái sau khi lấy Source lock. Không lấy advisory coverage lock. |
| Replace HTTP/CLI | Advisory coverage, Customer, Assignment cũ, Source đích. Kiểm tra Source trước khi kết thúc assignment cũ để hỗ trợ replace cùng Source. |
| End và disable | Advisory coverage rồi Assignment hoặc Source. Các thao tác này có thể làm mất coverage. |
| Mapping và trạng thái Product/Model | Advisory coverage trước hàng sửa. Mapping kiểm tra coverage trước và sau tại cùng mốc thời gian. |
| Activation | Advisory coverage, Customer, Entitlement, Assignment rồi Source. Đọc giờ PostgreSQL sau khi lấy khóa. |
| Credit Engine | Khóa Entitlement trước khi ghi ledger hoặc chuyển trạng thái reservation. |
| Live admission | Giữ đường khóa Customer/Key, Assignment rồi Source từ Task 1.2. Không lấy advisory coverage lock. |

Timestamp so sánh coverage của replace được xác định sau khi lấy Source đích. Source hết hạn tự nhiên trong thời gian chờ không bị tính thành mất coverage do replace. Assign kiểm tra expiry cả sau lần chờ chèn unique index nếu assignment đang được end.

Bài test quan sát `pg_stat_activity` trên các connection độc lập và dùng đồng hồ PostgreSQL ở ca expiry. Các cặp assign/activation, import-and-assign/activation, CLI assign/HTTP same-Source replace, mapping/activation, live admission/activation, disable/activation và end/activation đều được thực thi. Không thêm retry transaction để che deadlock hoặc timeout. Replace thất bại giữ assignment cũ và không ghi success Audit.

## 8. Financial Rollback Tests

| Lỗi được tiêm | Trước lỗi | Sau rollback | Sau khi gỡ lỗi và thử lại |
| --- | --- | --- | --- |
| GRANT Ledger INSERT | PENDING, posted 0, reserved 0 | PENDING, số dư giữ nguyên, không có ngày kích hoạt/hết hạn, GRANT hoặc Audit thành công | ACTIVE, posted 100, GRANT số 1 |
| Activation Audit INSERT | PENDING, posted 0, reserved 0 | PENDING, số dư giữ nguyên, không có ngày kích hoạt/hết hạn hoặc GRANT | ACTIVE, posted 100, GRANT số 1 |
| USAGE_DEBIT INSERT | Posted 100, held 80, available 20, HELD | Số dư và trạng thái giữ nguyên, chưa có debit hay terminal timestamp. Đối soát đúng. | Posted 50, held 0, SETTLED. Một USAGE_DEBIT số 2, replay không ghi thêm. |

Số trong bảng là microcredits. Các assertion rollback adjustment và grant của baseline vẫn được chạy.

## 9. Database Migration và Privileges

Chọn migration cộng thêm `007_financial_integrity_source_policy.sql` vì lịch sử áp dụng 006 ngoài môi trường cô lập không được xác lập. 007 giữ nguyên ID, timestamp, reference và số tiền cũ. Backfill bắt đầu từ GRANT, kế tiếp chỉ nhận một dòng có `balance_after_units - delta_units` đúng bằng số dư trước. Kiểm tra số dư cuối với Entitlement. Nếu một bước có nhiều ứng viên, không có ứng viên hoặc số dư cuối lệch, transaction migration rollback. Test nâng cấp 006 xác nhận thứ tự có thể chứng minh dù timestamp bị đảo. Test dữ liệu mơ hồ xác nhận rollback và trigger bất biến vẫn hoạt động.

007 bổ sung trigger số thứ tự và hàm eligibility. Bốn chữ ký cũ của coverage, mapping, activate và grant được thay bằng chữ ký nhận snapshot. Hai grants script và validator kiểm tra chữ ký mới cùng PUBLIC, ownership, grant options, quyền bảng/cột và các quyền hiệu lực khác. Chỉ `source_admin` nhận EXECUTE cần thiết cho coverage/activation/mapping. Quyền giữ và settle Credit vẫn dành cho nền tảng test cô lập qua owner.

SHA-256 trước và sau khớp byte-for-byte.

| Migration | SHA-256 |
| --- | --- |
| 001_initial.sql | `b0e2fa94cc09122012c79ff05d07408b36bd5d1406ce6e37f5a4a808a8483ee2` |
| 002_sources.sql | `76f1a37b96f175443b2de0e8b26a01de3dd03bcaa26fb392141bdd78bc19c463` |
| 003_request_admission.sql | `bb96f1fe47b13333687696e9190a079b99298a2646918fcb3ed138131069a02a` |
| 004_admin_management.sql | `139ef9b185cf91839459bfa300aabd4decefe0f47a63ddf9b9ecd43007c3967e` |
| 005_admin_session_safety.sql | `cb50076008f1e6f783a80e754a94a756f3061c0cf142045fd1a75472928274c3` |
| 006_product_catalog_credit_engine.sql | `4645fdaced0e74d48c310682fbb1ae0e790967134d46e1adb18c9f04eec18500` |

## 10. Danh sách file thay đổi

Danh sách dưới đây tính từ working tree Task 1.3 trước Final Patch.

| File mới | Trách nhiệm |
| --- | --- |
| `migrations/007_financial_integrity_source_policy.sql` | Thêm số thứ tự ledger, backfill và áp dụng snapshot policy trong SQL |
| `test/gateway-startup.test.cjs` | Khởi động NestJS thật với role hợp lệ và ACL lỗi |
| `test/task13-final-patch.test.cjs` | Ledger, lifecycle, rollback, policy restart và cạnh tranh HTTP/CLI |

| File cập nhật | Trách nhiệm |
| --- | --- |
| `.env.example`, `README.md`, `IMPLEMENTATION.md` | Cấu hình role, tài liệu hiện hành và báo cáo |
| `deploy/least-privilege.sql`, `deploy/source-admin-privileges.sql`, `src/admin/privileges.ts` | Đồng bộ ACL migration 007 |
| `src/database/database.module.ts`, `scripts/check-runtime.cjs` | Bắt buộc kiểm tra Gateway khi startup và dùng chung validator ở preflight |
| `src/catalog/catalog.ts`, `src/catalog/coverage.ts`, `src/catalog/entitlements.ts`, `src/catalog/selection.ts` | Coverage theo policy, lifecycle/availability, phân trang ledger |
| `src/sources/upstream-policy.ts`, `src/sources/inventory.ts`, `src/sources/sources.module.ts`, `src/admin/management.ts` | Snapshot policy, inventory, khóa và kiểm tra expiry khi assign/replace |
| `test/helpers.cjs`, `test/admin.test.cjs`, `test/admin-final-patch.test.cjs`, `test/catalog.test.cjs`, `test/privileges.test.cjs` | Phân tách role test và giữ các kịch bản ACL hiện có |
| `test/gateway.test.cjs`, `test/integration.test.cjs`, `test/final-patch.test.cjs`, `test/mock-upstream.test.cjs`, `test/rate.test.cjs`, `test/sources.test.cjs` | Dùng kết nối owner riêng cho fixture, chạy Gateway bằng role hạn chế |
| `test/catalog-migration.test.cjs` | Kiểm tra nâng cấp 006 có ledger, backfill đáng tin cậy và rollback khi mơ hồ |

Không xóa file.

## 11. Automated Tests

| Suite | Tổng | Leaf | Parent | PASS | FAIL | CANCEL | SKIP |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Baseline Task 1.3 | 107 | 101 | 6 | 107 | 0 | 0 | 0 |
| Sau Final Patch | 134 | 126 | 8 | 134 | 0 | 0 | 0 |

Thêm 27 mục kiểm thử gồm 25 leaf và 2 parent. Giữ đủ 107 test đã có. Suite mới chứng minh nâng cấp 006 có dữ liệu, xử lý lịch sử mơ hồ, startup từ chối ACL sai, Source policy removal sau restart, thời điểm chờ khóa và rollback tài chính.

## 12. Validation Commands

| Lệnh | Trạng thái | Kết quả |
| --- | --- | --- |
| `npm run build` | PASS | TypeScript build thành công |
| `npm test` | PASS | 134/134, exit 0 |
| `npm run check:secrets` | PASS | 103 file ứng viên |
| `git diff --check` | PASS | Không có lỗi whitespace. File mới được kiểm tra riêng. |
| `git status --short`, `git diff --stat` | PASS | Đã kiểm tra working tree, còn thay đổi chưa commit từ Task 1.3 và Final Patch. |

Môi trường gồm Windows 11 Pro 10.0.26200, Node.js 24.22.0, npm 11.19.1 và PostgreSQL 18.6 trên loopback. Kiểm thử clean migration, nâng cấp có dữ liệu từ 005 và 006, script grants lặp lại và startup ACL dùng database cô lập với fixture giả lập. Xác nhận SHA-256 của 001–006 trước và sau.

## 13. Sai khác và giới hạn còn lại

- 007 từ chối backfill khi một bước có nhiều ứng viên theo số dư, kể cả khi có thể tồn tại cách suy luận sâu hơn. Nhánh này cần bằng chứng độc lập và review trước khi áp dụng cho dữ liệu thực. Migration không suy thứ tự từ UUID hay timestamp đầu transaction.
- Policy sửa qua cấu hình triển khai và được nạp lại khi khởi động. `credit_availability` phản ánh tình trạng Credit của gói. Coverage, quyền model và Customer/Key vẫn được xác định riêng trong selection.
- **NOT VERIFIED** cho Neon, staging, môi trường production, smoke preflight qua kết nối TLS thật và tương thích nhà cung cấp thật. Không có kết nối nào tới các môi trường đó trong Final Patch. Chưa xác minh quyền thương mại, health, quota hoặc credential của provider.
- Không còn blocker kỹ thuật cho static review trong phạm vi cục bộ. Quyết định triển khai vào dữ liệu có lịch sử ledger mơ hồ vẫn phụ thuộc kết quả review dữ liệu.

## 14. Files đề xuất gửi Reviewer

1. Migration và Ledger — `migrations/007_financial_integrity_source_policy.sql`, `src/catalog/entitlements.ts`, `test/catalog-migration.test.cjs`.
2. Startup và ACL — `src/database/database.module.ts`, `src/admin/privileges.ts`, `deploy/least-privilege.sql`, `deploy/source-admin-privileges.sql`, `scripts/check-runtime.cjs`, `test/gateway-startup.test.cjs`.
3. Coverage và lock ordering — `src/sources/upstream-policy.ts`, `src/sources/inventory.ts`, `src/sources/sources.module.ts`, `src/admin/management.ts`, `src/catalog/catalog.ts`, `src/catalog/coverage.ts`, `src/catalog/selection.ts`.
4. Cạnh tranh, chính sách và rollback — `test/task13-final-patch.test.cjs`, `test/helpers.cjs`.
5. Tài liệu hiện hành — `.env.example`, `README.md`, `IMPLEMENTATION.md`.

## 15. Kết luận

Final Patch sẵn sàng cho review độc lập. Các thay đổi Git còn uncommitted. Task 1.4 chưa bắt đầu và live Gateway vẫn chưa áp dụng Entitlement, policy Universal/Restricted hoặc billing. Quyền phê duyệt thuộc Project Owner sau review.

# Task 1.3 — Final Acceptance Correction

Final Patch trước ghi rằng API Ledger sắp xếp theo số thứ tự kế toán. Truy vấn thực tế trong `EntitlementManagement.ledger()` vẫn dùng `ORDER BY created_at DESC,id DESC`. Migration 007 giữ timestamp lịch sử nên thứ tự timestamp có thể đảo hai bút toán. Đã đổi duy nhất mệnh đề sắp xếp thành `ORDER BY entry_no DESC` trong `src/catalog/entitlements.ts`. API giữ cách xác thực, kiểm tra quyền sở hữu, phân trang và kiểu chuỗi thập phân cho các trường `BIGINT`.

Test `authenticated Ledger HTTP pages follow migrated accounting order when historical timestamps disagree` trong `test/catalog-migration.test.cjs` dùng fixture 006, chạy migration 007 rồi gọi API NestJS bằng phiên Admin thật và role PostgreSQL giới hạn. Trước sửa, assertion nhận `2, 3, 1` thay vì `3, 2, 1`. Sau sửa, test kiểm tra trang offset 0 và 1 lần lượt trả số dư `50` và `80`. Timestamp gốc được giữ nguyên. Ba bút toán dựng lại số dư `100`, `80`, `50` và số dư cuối khớp Entitlement. DB từ chối sửa hoặc xóa Ledger. HTTP trả `404` với Customer khác và `401` khi thiếu phiên Admin.

### Bằng chứng Startup và Inventory

`test/gateway-startup.test.cjs` khởi động NestJS thật. Nhóm `real NestJS startup enforces Gateway ACLs with or without the Admin pool` gồm các test sau.

- `restricted runtime starts with no Admin connection`
- `owner and elevated runtime are both denied by actual startup`
- `rejects Credit Ledger table SELECT then starts when ACL is restored`
- `rejects API Key column SELECT then starts when ACL is restored`
- `rejects financial function EXECUTE then starts when ACL is restored`
- `configured Admin pool keeps its independent mandatory validation`

`src/sources/inventory.ts` tính `available` từ trạng thái `ACTIVE`, hạn dùng, lịch sử assignment và `base_url=ANY($1::text[])`. `src/admin/management.ts` và `src/sources/sources.module.ts` bind danh sách URL từ `UpstreamPolicy.approvedBaseUrls()`. Test `a restarted policy applies to activation, selection, coverage, mappings and HTTP/CLI assignments` trong `test/task13-final-patch.test.cjs` kiểm tra endpoint bị rút khỏi policy qua Admin detail, filter `available=true` và CLI `source-list`.

### Kết quả xác minh

- `npm run build` PASS. `npm test` PASS 135/135, gồm 127 leaf và 8 parent. FAIL 0, CANCEL 0, SKIP 0. Đã đối chiếu đủ 134 tên test baseline và một test mới.
- `npm run check:secrets` PASS trên 103 file. `git diff --check` PASS, gồm kiểm tra bổ sung hai file mã và test chưa tracked. Đã kiểm tra `git status --short`.
- SHA-256 byte-for-byte của migrations 001–007 khớp trước và sau. Migration 007 khớp giá trị của reviewer `9b3b4a26de19a4e13a292e4d9d51203d0d4b75fde61738bfa095bbc9ab59ccc7`.

### Phạm vi và file cho reviewer

Ba file thay đổi là `src/catalog/entitlements.ts`, `test/catalog-migration.test.cjs` và `IMPLEMENTATION.md`. Gửi ba file này để review bản sửa, kèm `migrations/007_financial_integrity_source_policy.sql` để đối chiếu nguồn `entry_no`. Bằng chứng đối chiếu độc lập về startup và inventory nằm trong `test/gateway-startup.test.cjs`, `src/database/database.module.ts`, `src/sources/inventory.ts`, `src/sources/upstream-policy.ts`, `src/admin/management.ts`, `src/sources/sources.module.ts` và `test/task13-final-patch.test.cjs`.

Neon, staging, production và upstream thật ở trạng thái **NOT VERIFIED**. Task 1.4 chưa bắt đầu. Thay đổi Git còn uncommitted và quyền phê duyệt thuộc Project Owner.

# Task 1.4 — Gateway Billing Integration

## Checkpoint and scope

Accepted checkpoint: `18ecfc1` (`Product Catalog, Entitlements & Credit Engine`). Initial `git status --short`, `git diff --stat` and `git diff --check` were empty. The accepted tree was exported to `/tmp/shop-tns-task13-baseline` and tested independently with the installed dependencies: 135 PASS, 127 leaf and 8 parent, zero fail/cancel/skip. Migrations 001–007 are byte-for-byte unchanged; the supplied 005–007 hashes match. No commit, push, deployment, remote migration, paid provider call or later milestone work occurred.

B1 is mandatory live authorization with no legacy fallback. B2 uses bounded text estimation, a finite output cap, per-candidate immutable tariff and basis-point margin. B3 settles only validated authoritative Usage, releases fenced non-dispatch, and retains unknown holds. B4 preserves overshoot without automatic extra debit, then allows controlled audited resolution. B5 uses durable PostgreSQL state, bounded recovery and manual ambiguity handling without provider retries. B6 makes public model discovery an authenticated, read-only eligibility snapshot. Q1–Q5 remain: key scope/preference, activation-based validity, immutable purchased terms, explicit compatibility and exact integer accounting. Ledger HTTP ordering remains `ORDER BY entry_no DESC`.

## Database design and state machines

Only additive migration `008_gateway_billing_integration.sql` is introduced. The existing migration runner applies it transactionally and retains checksum enforcement. Existing requests gain only `billing_status='LEGACY_UNBILLED'`; no balances, token counts, reservations or ledger entries are backfilled.

```mermaid
erDiagram
  api_requests ||--o| request_billing : live_attribution
  entitlements ||--o{ request_billing : original_package
  plan_version_models ||--o{ request_billing : immutable_right_and_tariff
  source_assignments ||--o{ request_billing : customer_source_snapshot
  credit_reservations ||--o| request_billing : unique_live_link
  request_billing ||--o{ billing_evidence : observations
  request_billing ||--o| billing_resolutions : audited_decision
```

`request_billing` stores original Customer/key, Source/assignment, Entitlement/Plan Version, public/internal model, immutable tariff, mapping snapshot, reservation identity/amount, estimate/cap/margin, execution UUID/deadline, intent/observation/finalization times, actual/collected charge and bounded safe reason. Composite foreign keys enforce request attribution, key ownership, dedicated assignment ownership, purchased rights and reservation identity/amount/reference. Generated request reference links exactly to the request UUID string. One reservation cannot fund two live requests. Standalone Task 1.3 reservations remain valid and do not enter recovery scans. A mutation trigger protects original billing attribution; evidence/resolution history is append-only.

`billing_evidence` stores bounded structured source, exact safe-integer input/output Usage, observation time and reference. Equivalent observations deduplicate. Up to eight runtime observations are retained, including conflicts. The first authoritative observation is stable; financial terminal state cannot be reopened by late evidence. Admin detail identifies late/conflicting observations. Raw bodies, prompts, outputs, credentials and provider errors are never stored.

`billing_resolutions` stores original request, stable operation identity, authenticated actor, type/reason/reference, actual/collected charge, known merchant shortfall and exact submitted decision inputs for replay conflict checks. Unknown actual/shortfall remain NULL. Ordinary holds/collected values use BIGINT. Actual exceptional charge and known shortfall use exact `NUMERIC(40,0)` to preserve charges too large to collect without overflowing BIGINT; this is a deliberate representation extension, not floating-point accounting.

New indexes cover unfinished execution deadlines/request IDs, customer request linkage and ordered evidence lookup. Existing request pagination and ledger sequence indexes remain. Existing constraint validation is not retroactively imposed on potentially inconsistent legacy request/key ownership; new writes are constrained.

Persisted execution status remains `started/completed/incomplete/failed/cancelled/timeout`. Billing transitions are `RESERVED -> SETTLED`, `RESERVED -> RELEASED` (fenced no intent), or `RESERVED -> RECONCILIATION_REQUIRED`. Reconciliation may retry known durable Usage or reach a controlled terminal resolution. SETTLED/RELEASED are financial terminal states; they never reopen. Execution outcome and billing outcome are independent. An expired/resolved execution cannot claim dispatch. A recorded intent can remain externally ambiguous even when no actual POST reached the provider.

## Transaction and locking contracts

`billing_admit` revalidates Customer/key scope, owned active Entitlement, current model/product, immutable rights/tariff, active dedicated assignment/Source, ownership history, explicit mapping, approved base URL and time eligibility. It derives the exact hold in SQL, invokes the existing `catalog_reserve`, inserts the request and attribution, and commits all effects together. Failures roll back all effects. Application admission uses one server-generated request identity, resolving a lost reply through lookup of that identity; it never creates another reservation to resolve an uncertain commit. Client HTTP requests have no new idempotency contract.

Admission lock order is shared coverage advisory lock `725190133`, Customer SHARE, key SHARE, Entitlement UPDATE, model SHARE, product SHARE, assignment SHARE, Source SHARE, mapping SHARE. The shared advisory lock allows concurrent admissions while excluding existing exclusive multi-row coverage mutations. Activation/replacement/mapping preserve the accepted exclusive coverage hierarchy; assignment creation retains Customer -> Source ordering. Key policy mutation takes key UPDATE without acquiring Entitlement UPDATE. Customer disable serializes through Customer locking; adjustments/revocation through Entitlement UPDATE. Expiry is checked using `clock_timestamp()` after lock waits.

Financial terminal/resolution order is Entitlement UPDATE -> billing UPDATE -> reservation UPDATE. Ledger numbering reuses the already held Entitlement lock. Dispatch/observation take only the billing row and never acquire Entitlement afterwards, avoiding an inversion. Recovery has a separate transaction-scoped try-advisory lock `725190134` for bounded scan coordination, then the same financial hierarchy. No transaction remains open across DNS, provider execution, streaming, backpressure or cancellation.

`billing_claim` is single-use, binds the admitted execution UUID and verifies deadline, live hold and no finalization. Its committed intent precedes network POST. A lost reply does not authorize retry. The caller checks the remaining deadline and full execution cancellation before connecting. Recovery never takes over execution or resets intent. At-most-one logical claim and idempotent financial effects do not establish exactly-once external execution across arbitrary failures.

## Estimation, selection, forwarding and settlement

The supported contract, exact formulas, trusted configuration bounds, failure matrix and operational examples are documented in README Task 1.4. The estimator counts UTF-8 bytes and fixed structural overhead for every accepted text field; this is a documented conservative heuristic, not a tokenizer proof. Unsupported expanding features are rejected. Default/max cap, input limit, safety basis points and recovery settings fail configuration validation when invalid. The effective dispatched request carries the cap and mapped upstream model.

`PackageSelectionService` is reused with a typed read-only database dependency and optional trusted safety margin. It keeps preferred/expiry/creation/ID ordering and per-candidate tariff checks; fallback cannot merge balances or escape a locked key. Discovery requires a positive available minimum hold and compatible current policy coverage without contacting providers.

JSON and recognized SSE terminal Usage validate nonnegative safe integers and optional exact totals. Nested detail fields are not charged again. Ordinary actual charge is calculated from the original tariff in SQL without the reservation margin. Valid Usage on failed execution still bills. Zero actual cost settles without an artificial zero ledger entry. Incremental SSE and transport security remain; protocol-level model metadata is normalized without touching generated text. Earlier content is not held until terminal Usage. Terminal evidence/finalization are attempted before forwarding terminal metadata.

Evidence commits independently before a separately fallible financial transaction. Financial failure cannot erase that committed observation. A valid JSON result remains deliverable with `X-TNS-Billing-Status=PENDING`; SSE uses request correlation and Usage inspection once headers have been sent. Cleanup is bounded independently of the client socket by PostgreSQL statement timeout. Missing/invalid Usage, timeout/disconnect after intent and unknown external execution retain HELD reservations. If the process/database fails before evidence is durably stored, in-memory Usage can still be lost; recovery must treat that case as ambiguous.

Ordinary finalization atomically mutates the existing reservation/Entitlement/ledger and request billing state. Actual charge above original hold remains HELD with exact evidence/charge and `ACTUAL_CHARGE_EXCEEDS_RESERVATION`. The existing ordinary primitive still rejects above-hold settlement. Exceptional settlement is guarded by a matching immutable overshoot resolution and requires the extra amount to fit currently unheld Credit. Other requests' holds cannot be consumed. Explicit known-shortfall collection cannot exceed the original hold or known actual charge. Unknown waivers preserve NULL actual/shortfall and acknowledge merchant risk.

## Recovery, Admin API and observability

Automatic recovery is configurable (default 30 seconds, batch 25, bounded 1–100) with process overlap prevention, cross-instance scan coordination, deadline/UUID order and safe shutdown. It releases expired pre-intent records under the same row fence as dispatch, retries durable Usage, and preserves post-intent ambiguity. Already classified unknown records are not rescanned indefinitely without new evidence. `node dist/cli.js billing-recover 25` validates and uses the restricted runtime pool; it does not open an owner connection.

Three Admin routes (`GET /admin/billing/reconciliation`, `GET /admin/billing/reconciliation/:requestId`, `POST /admin/billing/reconciliation/:requestId/resolve`) raise the Admin count from 51 to 54. All reuse session and transport guards. Listing is bounded/filterable; detail exposes safe attribution/evidence/history. Manual resolution requires elapsed execution authority and unresolved billing. Resolution types are SETTLE_VERIFIED_USAGE, SETTLE_OVERSHOOT, ABSORB_KNOWN_SHORTFALL, RELEASE_PROVEN_NO_CHARGE and WAIVE_UNRESOLVED_CHARGE. Submitted Usage cannot overwrite accepted conflicting evidence. Financial effects, terminal request state, resolution and `BILLING_RESOLVE` Audit action commit together. Equivalent replay is harmless and conflicting payloads fail. Admin references attest operational verification, not cryptographic provider truth.

Customer Usage adds billing state, string-or-NULL collected microcredits and pending indication with existing Customer isolation. Admin Usage adds safe Entitlement/model/tariff/estimate/hold/actual/collected/reason fields. Key metadata now reports `live_gateway_policy_enforced=true`. Errors retain existing safe generic HTTP semantics: unsupported contract 400, authentication 401, no eligible admission 503, controlled resolution conflicts 409; no raw database/provider errors are exposed. Structured runtime events carry safe request correlation for admission, dispatch, finalization and recovery. Failed cleanup logs bounded safe messages; original financial evidence and Audit remain the operational source of truth.

`CreditEngine.checkLiveConsistency` extends read-only verification to live reservation identity and billing/reservation terminal correspondence. `checkConsistency` continues checking posted balance against ledger and reserved balance against HELD reservations. Neither method repairs data.

## Security and deployment boundary

Both restricted grants scripts and startup validators are synchronized with migration 008, all new tables, sequences, definer and trigger functions. Gateway gets safe selection/discovery reads and narrow admit/claim/observe/finish/recover functions; Admin gets safe reads and resolve only. Neither receives direct financial or billing mutation. Old unbilled admission and direct request INSERT/UPDATE are revoked and stale grants fail effective startup validation. SECURITY DEFINER owners/search paths/PUBLIC/grant options remain checked. Admin cannot read upstream credentials or impersonate execution. Authentication is enforced by backend guards; SQL trusts authenticated backend context and developer policy snapshots, as in the accepted architecture. The two pools share one application process, not a process security boundary.

Runtime verification scripts now assert the new denied paths; configure-runtime validates complete effective ACLs before storing a configured runtime URL. These remote-capable scripts were edited but **not executed against any remote environment**. Local role behavior and actual Nest startup are tested instead.

Future upgrade requires stopping/draining all old unbilled instances, reviewing/backing up data, owner application of 008, both grants scripts, effective privilege checks, coordinated restart and approved smoke validation. Mixed old/new rolling compatibility is not supported. Policy snapshots must agree across instances; restart all instances when changing them. No commercial rights, real-provider compatibility or deployment readiness is asserted. Production blockers include provider/cap/Usage contract verification, commercial authorization, operational policy approval, backups and approved cutover.

## Test and regression evidence

New tests cover the actual restricted-role NestJS path, the complete C001 two-product/three-model scenario, Universal/Restricted discovery and selection, original mapping/tariff attribution, exact 100/10/6/94 Credit accounting, live 80/80 contention against 100 Credit, shared keys, incremental SSE barriers, replacement and commercial publication. PostgreSQL row locks and observed lock waits coordinate admission contention; there are no blind deadlock retries.

Billing tests exercise exact margins/rounding/overflow, unsupported shapes, per-candidate tariffs, malformed/zero/failed Usage, unknown holds, overshoot/insufficient extra funds/merchant shortfall, idempotent waiver and conflicting replay, Audit rollback, actual reservation/request rollback, lost admission/claim replies, single-use fencing, expiry after lock wait, policy/cross-Customer denial, durable evidence recovery and append-only restricted ACLs. SIGKILL tests interrupt real child processes after admission, intent and evidence (the evidence stage executes a real local mock POST), then prove recovery sends no extra POST. Other state/race tests use real SQL transactions; these are distinguished from process interruption tests.

Migration tests upgrade representative populated 007 data, preserve exact ledger IDs/times/entry numbers and standalone holds, and prove recovery ignores them. Earlier migration/checksum/release/transport/authentication scenarios remain represented.

Necessary regression changes: owner-only fixtures now create explicit catalog mappings, published terms and funded active Entitlements; transport-only requests include text input. Billing cannot be disabled. Expected live policy metadata changes from false to true. Gateway selection metadata SELECT is now required, while mutation stays forbidden. Startup ACL probes therefore use forbidden key label access instead of the newly required policy field. Historical owner-only admission tests remain historical foundation checks; actual runtime unbilled execution is separately denied. Admission barriers now target the billed function; a pending Entitlement must fail live authorization until activation completes. Existing security, routing, ownership, usage, cancellation, timeout, SSE and transport assertions are retained.

The final executed validation totals and migration checksums are recorded below after completion of the full suite. Independent Technical Reviewer acceptance remains with the Project Owner.


# BÁO CÁO IMPLEMENTATION — SHOP TNS TASK 1.4

## 1. Tổng quan kết quả

**PASS — implementation Task 1.4 hoàn tất trong repository, sẵn sàng static review.** Mandatory live Billing đã được nối vào Gateway; đây không phải xác nhận đã triển khai production. Build PASS; automated tests 173/173 PASS; migration 008 và nâng cấp dữ liệu cũ PASS trên PostgreSQL cô lập. Không còn blocker implementation được phát hiện qua validation đã chạy. Commercial authorization, provider thật và production deployment: NOT VERIFIED.

## 2. Checkpoint trước implementation

Commit thực tế: `18ecfc1 Product Catalog, Entitlements & Credit Engine`. Working tree ban đầu sạch; diff/stat/check không có nội dung. Baseline chạy riêng trên bản export commit: 135/135 PASS, 127 leaf, 8 parent, FAIL/CANCEL/SKIP đều 0. Hash migrations 005–007 khớp yêu cầu; toàn bộ 001–007 giữ nguyên. Không có checkpoint discrepancy.

## 3. Các quyết định nghiệp vụ B1–B6

| Decision | Implementation | Evidence | Status |
| --- | --- | --- | --- |
| B1 | Entitlement/key/model/source authorization bắt buộc trước dispatch | Gateway, `billing_admit`, tests live authorization | PASS |
| B2 | Text estimate, finite cap, margin và tariff riêng từng candidate | `contract.ts`, selection, test hold 73/146 microcredits | PASS |
| B3 | Usage hợp lệ mới settle; unknown giữ HELD | JSON/SSE, tests missing/invalid/failed Usage | PASS |
| B4 | Overshoot giữ actual + hold; Admin resolution kiểm soát | SQL resolve và tests shortfall/overshoot | PASS |
| B5 | Durable intent/evidence, bounded recovery, không resend | Recovery và ba SIGKILL barriers | PASS |
| B6 | Models chỉ là public IDs được key/Entitlement cho phép | Discovery và C001/K001/K002 tests | PASS |

Q1–Q5 được giữ: Universal/Restricted và preference/fallback; validity bắt đầu khi activation; immutable purchased Plan Version/tariff; explicit mapping; BigInt/exact SQL arithmetic. Ledger API vẫn `ORDER BY entry_no DESC`.

## 4. Kiến trúc Gateway sau Task 1.4

```mermaid
flowchart LR
 A[Authentication] --> V[Validation] --> E[Estimation] --> P[Package Selection]
 P --> D[Atomic Admission + Reservation] --> I[Dispatch Intent] --> U[Upstream Execution]
 U --> O[Durable Usage Evidence] --> F[Atomic Billing Finalization]
 F --> R[Recovery / Admin Reconciliation]
```

Gateway dùng restricted pool; Admin dùng pool riêng. Không mở privileged hidden connection và không giữ transaction trong network/stream. Chi tiết sequence, lock hierarchy và transport nằm trong phần Task 1.4 tiếng Anh phía trên và README.

## 5. Database Schema và Migration

Một migration cộng thêm: `008_gateway_billing_integration.sql`. Bảng mới: `request_billing`, `billing_evidence`, `billing_resolutions`. `api_requests` thêm billing status. `api_keys`, assignments, requests và reservations thêm identity/ownership constraints phục vụ composite FKs. Reservation ordinary-settlement vẫn bị giới hạn bởi hold trong primitive; exceptional settlement phải có resolution phù hợp.

Các hàm mới: `billing_admit`, `billing_claim`, `billing_observe`, `billing_finish`, `billing_recover`, `billing_resolve` và hai guard triggers. Index hỗ trợ unfinished deadline/UUID, Customer linkage và evidence ordering. ERD ở phần Database design phía trên. Request/reservation linkage là một-một cho live traffic; standalone foundation reservations không bị ép vào live requests. Legacy status là LEGACY_UNBILLED, không retroactive debit hay sửa token/source/ledger.

## 6. Billing State Machine

Persisted execution states: started, completed, incomplete, failed, cancelled, timeout. Billing: LEGACY_UNBILLED, RESERVED, SETTLED, RELEASED, RECONCILIATION_REQUIRED. RESERVED/reconciliation tương ứng HELD; terminal state tương ứng reservation terminal. Không reopen và không đổi attribution. Claim cần execution UUID đúng, hold còn hiệu lực, chưa dispatch/finalize và chưa hết deadline. Late/conflicting evidence được giữ để inspect, không tạo debit thứ hai; Admin detail có chỉ dấu late/conflict.

## 7. Live Authorization và Model Discovery

Revalidation trong SQL kiểm tra Customer/key, policy scope, Entitlement hiện tại, model/product, immutable tariff/right, assignment/source, lịch sử ownership, mapping và approved Base URL. Preferred ưu tiên khi eligible; Universal auto-switch mới fallback; Restricted/locked Universal không fallback. Discovery trả union public models theo key scope, trừ Entitlement pending/expired/revoked/không còn minimum available Credit hoặc không có coverage phù hợp. Không gọi upstream, reserve hay deduct.

## 8. Reservation Estimation

Chỉ text string hoặc bounded message/input_text forms và instructions được hỗ trợ. Tools/media/files/references/background/provider extensions bị từ chối. UTF-8 byte heuristic có structural overhead; không khẳng định upper bound mọi tokenizer. Config default cap 1024, max cap 8192, max estimate 100000, margin 1000 bps; README ghi đủ units/ranges. Tính exact ceiling ở cuối, minimum hold 1, overflow hold bị từ chối. Ví dụ đã test: `hi` estimate 50, cap 16, rates 1000000/1000000, margin 1000 => hold 73; actual 3+2 => charge 5 microcredits.

## 9. Atomic Admission

Một transaction revalidate, reserve, tăng reserved balance và insert request/attribution. Request UUID/execution UUID tạo phía server; lost admission reply lookup lại cùng identity. Equivalent replay có một reservation; conflicting replay bị từ chối. Lock order: shared coverage advisory -> Customer -> key -> Entitlement -> model -> product -> assignment -> Source -> mapping. Financial terminal order: Entitlement -> billing -> reservation. Expiry kiểm tra lại sau lock wait. Runtime không còn EXECUTE old unbilled admission hoặc direct request INSERT/UPDATE.

## 10. JSON và SSE Billing

Dispatch dùng upstream mapping snapshot và finite cap; protocol model metadata về public ID, generated text không bị replace. JSON valid Usage thường settle trước response; nếu DB cleanup lỗi vẫn giao kết quả upstream hợp lệ với header PENDING. SSE forward từng frame, chỉ xử lý settlement trước terminal frame; Usage terminal đã parse vẫn được cleanup nếu disconnect khi đang ghi frame trước đó. Duplicates không nhân debit. Timer theo durable deadline; transport kiểm tra deadline lại sau DNS trước mở connection. Không provider POST retry.

## 11. Credit Settlement và Financial Integrity

Evidence commit riêng trước financial finalization. Actual charge dùng tariff gốc, không margin. Reservation/Entitlement/ledger/request state commit hoặc rollback cùng nhau. Zero charge không tạo zero ledger entry. Unknown không thành zero và không thu full hold. Business test đã xác nhận 100 Credit posted, 10 held/90 available trước upstream; Usage tạo actual 6, sau settle còn 94 posted, 0 held/94 available, đúng một debit. `checkConsistency` và `checkLiveConsistency` kiểm tra balances, holds, linkage và billing states.

## 12. Actual Charge Overshoot

Test actual 2000 microcredits với hold 73 giữ HELD và actual thật. Controlled full settlement chỉ sử dụng phần unheld đủ bù chênh lệch. Insufficient funds vẫn unresolved; merchant resolution thu 10 và ghi shortfall 1990. Không lấy từ Entitlement khác hoặc hold khác. Unknown waiver giữ actual/shortfall NULL; collected 0 không có nghĩa upstream miễn phí. Resolution, reason/reference, actor và Audit được lưu nguyên tử.

## 13. Crash Recovery

Execution UUID, deadline và intent phân biệt trước/sau quyền dispatch. Batch mặc định 25, interval 30000 ms; configurable bounded, không overlap trong process, try-advisory lock phối hợp các instance. Lệnh restricted runtime: `node dist/cli.js billing-recover 25`. Expired pre-intent bị fence/release; post-intent unknown giữ hold; durable Usage retry financial operation, không POST lại. Ba test SIGKILL thực tế sau admission, intent và evidence; stage evidence có local mock POST thật. Các test race khác dùng real SQL lock/state, không được mô tả thành process crash.

## 14. Admin API và Usage API

| Method | Path | Purpose | Authentication | Audit Action |
| --- | --- | --- | --- | --- |
| GET | /admin/billing/reconciliation | Bounded unresolved listing | Admin session + transport guards | Read only |
| GET | /admin/billing/reconciliation/:requestId | Safe attribution/evidence/history | Same | Read only |
| POST | /admin/billing/reconciliation/:requestId/resolve | Controlled financial resolution | Same | BILLING_RESOLVE |
| GET | /v1/models | Eligible public model discovery | Customer API Key | Read only |
| POST | /v1/responses | Mandatory billed execution | Customer API Key | Financial evidence/ledger |
| GET | /api/usage | Customer-safe billing state/charge | Customer API Key | Read only |
| GET | /admin/usage, /admin/customers/:customerId/usage | Extended safe billing metadata | Admin session | Read only |

Thêm 3 Admin endpoints; tổng thực tế 54. Safe request ví dụ: `{"operationReference":"review-example-1","resolutionType":"SETTLE_VERIFIED_USAGE","reason":"Verified synthetic Usage","evidenceReference":"synthetic-record","inputTokens":"3","outputTokens":"2"}`. Customer billing fields ví dụ: `{"billing_status":"SETTLED","charged_units":"5","billing_pending":false}`. Actor không lấy từ body; strings giữ exact integer values.

## 15. Security và Database Privileges

| Operation | Gateway | Admin | Trusted owner |
| --- | --- | --- | --- |
| Billed admit/claim/observe/finish/recover | Narrow EXECUTE | Denied | Provisioning/migration authority |
| Discretionary resolve | Denied | Narrow EXECUTE | Trusted |
| Direct financial/history mutation | Denied | Denied | Trusted boundary |
| Admin password/session secrets | Denied | Existing auth-only access | Trusted |
| Upstream credential decryption path | Existing trusted Gateway | No credential SELECT | Trusted provisioning |
| Old unbilled admission | Denied | Denied | Historical owner-only |

Definers có fixed search_path, qualified relations, trusted ownership và no PUBLIC EXECUTE. Startup validators kiểm tra effective ACLs, grant options, memberships, ownership, elevated flags và version-supported privileges. Stale old-admission/direct-insert grants bị actual startup tests từ chối. Backend là trust boundary xác thực HTTP/evidence; SQL không tự xác thực external session. Không tuyên bố process isolation giữa hai pools.

## 16. Danh sách file thay đổi

File mới:

- `migrations/008_gateway_billing_integration.sql`
- `src/billing/admin.ts`
- `src/billing/billing.ts`
- `src/billing/contract.ts`
- `test/billing-business.test.cjs`
- `test/billing-migration.test.cjs`
- `test/billing-worker.cjs`
- `test/billing.test.cjs`

File sửa:

- `.env.example`
- `IMPLEMENTATION.md`
- `README.md`
- `deploy/least-privilege.sql`
- `deploy/runtime.env.example`
- `deploy/source-admin-privileges.sql`
- `scripts/configure-runtime.cjs`
- `scripts/verify-runtime.cjs`
- `src/admin/admin.module.ts`
- `src/admin/management.ts`
- `src/admin/privileges.ts`
- `src/catalog/credit.ts`
- `src/catalog/entitlements.ts`
- `src/catalog/selection.ts`
- `src/cli.ts`
- `src/config.ts`
- `src/gateway/gateway.module.ts`
- `src/gateway/sse.ts`
- `src/provider/provider.module.ts`
- `src/sources/upstream-policy.ts`
- `src/usage/usage.module.ts`
- `test/admin-final-patch.test.cjs`
- `test/admin.test.cjs`
- `test/catalog-migration.test.cjs`
- `test/catalog.test.cjs`
- `test/final-patch.test.cjs`
- `test/gateway-startup.test.cjs`
- `test/helpers.cjs`
- `test/integration.test.cjs`
- `test/privileges.test.cjs`
- `test/sources.test.cjs`
- `test/task13-final-patch.test.cjs`

Không xóa file. Migration chịu trách nhiệm invariants; src/billing cho contract/orchestration/Admin; gateway/SSE/provider cho dispatch/evidence/transport; catalog cho selection/exact accounting/consistency; usage/Admin metadata cho safe inspection; grants/validators/scripts cho restricted roles; tests cho real local behavior; README/IMPLEMENTATION/env examples cho vận hành.

## 17. Kết quả Automated Tests

| Suite | Total | Leaf | Parent | PASS | FAIL | CANCEL | SKIP |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Accepted baseline | 135 | 127 | 8 | 135 | 0 | 0 | 0 |
| Final implementation | 173 | 163 | 10 | 173 | 0 | 0 | 0 |

Tăng 38 tests. Coverage gồm live authorization/key policies/model discovery, exact estimates, atomic rollback/replay/lost replies, real lock contention/expiry, JSON/SSE/dedup/invalid/unknown Usage, overshoot/merchant shortfall, Audit rollback, process crash recovery, schema upgrade và restricted startup. Không dựa vào test count để suy ra thương mại/provider compatibility.

## 18. Các thay đổi đối với regression fixtures

Fixtures owner-only bổ sung Product/mappings/published terms/active funded Entitlements; transport requests có text input. Không có billing bypass hoặc owner HTTP pool. Assertions cũ về authentication, routing, Source ownership, transport, cancellation, timeout và redaction được giữ. Những expectation nghiệp vụ đổi có chủ đích: live policy metadata true; model discovery dùng public Entitlement scope thay raw upstream catalog; Gateway được đọc selection metadata nhưng vẫn không được mutate; pending Entitlement phải bị live Gateway từ chối trước activation. Lock barriers chuyển sang billed admission; historical owner-only function tests chỉ kiểm tra foundation cũ. Chi tiết theo file ở phần implementation tiếng Anh.

## 19. Validation Commands và Migration Checksums

| Command / environment | Result |
| --- | --- |
| npm run build | PASS |
| npm test | PASS — 173/173 |
| npm run check:secrets | PASS — 111 candidate files |
| git diff --check | PASS |
| git status/diff stat/untracked/log | PASS — inspected, changes uncommitted |
| Node / npm | v24.22.0 / 11.19.1 |
| OS | Linux 7.0.0-44-generic x86_64 |
| PostgreSQL | 18.6 embedded local |
| Clean migration / populated 007 upgrade / repeat grants | PASS |
| Remote environment verification / deployment / real provider | NOT VERIFIED — ngoài phạm vi, không kết nối |

SHA-256 before/after migrations 001–007 được tính trực tiếp từ HEAD và working tree:

| Migration | Before | After |
| --- | --- | --- |
| 001_initial.sql | `b0e2fa94cc09122012c79ff05d07408b36bd5d1406ce6e37f5a4a808a8483ee2` | `b0e2fa94cc09122012c79ff05d07408b36bd5d1406ce6e37f5a4a808a8483ee2` |
| 002_sources.sql | `76f1a37b96f175443b2de0e8b26a01de3dd03bcaa26fb392141bdd78bc19c463` | `76f1a37b96f175443b2de0e8b26a01de3dd03bcaa26fb392141bdd78bc19c463` |
| 003_request_admission.sql | `bb96f1fe47b13333687696e9190a079b99298a2646918fcb3ed138131069a02a` | `bb96f1fe47b13333687696e9190a079b99298a2646918fcb3ed138131069a02a` |
| 004_admin_management.sql | `139ef9b185cf91839459bfa300aabd4decefe0f47a63ddf9b9ecd43007c3967e` | `139ef9b185cf91839459bfa300aabd4decefe0f47a63ddf9b9ecd43007c3967e` |
| 005_admin_session_safety.sql | `cb50076008f1e6f783a80e754a94a756f3061c0cf142045fd1a75472928274c3` | `cb50076008f1e6f783a80e754a94a756f3061c0cf142045fd1a75472928274c3` |
| 006_product_catalog_credit_engine.sql | `4645fdaced0e74d48c310682fbb1ae0e790967134d46e1adb18c9f04eec18500` | `4645fdaced0e74d48c310682fbb1ae0e790967134d46e1adb18c9f04eec18500` |
| 007_financial_integrity_source_policy.sql | `9b3b4a26de19a4e13a292e4d9d51203d0d4b75fde61738bfa095bbc9ab59ccc7` | `9b3b4a26de19a4e13a292e4d9d51203d0d4b75fde61738bfa095bbc9ab59ccc7` |

Migration mới `008_gateway_billing_integration.sql`: `e34913c87f8e28b905c61c2a73af10db2fdde8294201bdc3735df065b8225fa8`.

## 20. Acceptance Criteria

| Acceptance Criterion | Evidence | Status |
| --- | --- | --- |
| AC-01 Checkpoint integrity | HEAD/hash 001–007 unchanged | PASS |
| AC-02 Mandatory billing | Gateway + revoked old runtime paths | PASS |
| AC-03 Key policy | Live Universal/Restricted/locked tests | PASS |
| AC-04 Entitlement authorization | Live rejection matrix and expiry wait | PASS |
| AC-05 Discovery | C001 public model scope, read-only tests | PASS |
| AC-06 Estimation | Bounded contract, per-tariff exact tests | PASS |
| AC-07 Atomic admission | Real insert failure and reservation rollback | PASS |
| AC-08 Concurrency | Real shared Entitlement waits; 80/80 vs 100 Credit | PASS |
| AC-09 Source compatibility | Mapping/ownership/policy and replacement tests | PASS |
| AC-10 Durable dispatch | Single-use claim/deadline/fence tests | PASS |
| AC-11 No unsafe retry | Lost claim, failures and recovery keep POST count | PASS |
| AC-12 JSON settlement | Exact 100/10/6/94 business scenario | PASS |
| AC-13 SSE settlement | Incremental barrier, duplicate and conflict tests | PASS |
| AC-14 Immutable tariff | New publication/in-flight original tariff tests | PASS |
| AC-15 Evidence integrity | Separate evidence commit, malformed/zero/late tests | PASS |
| AC-16 Unknown outcome | Missing/invalid/timeout/disconnect retain hold | PASS |
| AC-17 Overshoot | Exact actual preservation, no automatic extra debit | PASS |
| AC-18 Recovery | SIGKILL x3, race and durable evidence retry | PASS |
| AC-19 Reconciliation | Auth guards, replay, Audit rollback tests | PASS |
| AC-20 Ledger integrity | Existing append-only sequence and consistency checks | PASS |
| AC-21 Usage isolation | Customer scope and safe metadata tests | PASS |
| AC-22 Least privilege | Restricted roles deny direct mutation/legacy admission | PASS |
| AC-23 Startup security | Actual unsafe-grant startup rejection | PASS |
| AC-24 Legacy preservation | Populated 007 upgrade snapshot | PASS |
| AC-25 Regression integrity | Full suite, baseline scenarios retained/adapted | PASS |
| AC-26 End-to-end | C001 two Products, three models, JSON/SSE/contention | PASS |
| AC-27 Documentation | Current README + dedicated implementation/report | PASS |
| AC-28 Scope boundary | No later milestone/commit/deployment/provider call | PASS |
| AC-29 Validation | Executed build/test/secrets/diff checks | PASS |

## 21. Sai khác, Blockers và Technical Backlog

Không có blocker implementation được phát hiện. Dùng related billing table thay vì nhồi tất cả attribution vào api_requests; exact NUMERIC(40,0) chỉ cho actual/merchant shortfall có thể vượt BIGINT. No-charge release yêu cầu authoritative zero Usage; không suy từ HTTP error. Intent đã ghi mà outcome không rõ được giữ conservative. Có giới hạn tám runtime observations; conflicting evidence không có API sửa history, cần investigation. Pagination offset bounded có thể dịch chuyển khi concurrent inserts.

Production còn NOT VERIFIED: commercial distribution rights, cap enforcement/tokenizer/Usage của provider thật, policy values thương mại, live provider behavior và môi trường deployment. Trước production cần review, backup và coordinated cutover dừng hết old unbilled instances; không hỗ trợ mixed-version rolling deployment. Không có exactly-once external execution guarantee. Không có Dashboard/payment/procurement/debt system. Chỉ Project Owner quyết định acceptance và phê duyệt production sau review.

## 22. Files đề xuất gửi Reviewer

1. Migration/schema: `migrations/008_gateway_billing_integration.sql`, tham chiếu 006/007 không đổi.
2. Live admission: `src/gateway/gateway.module.ts`, `src/billing/billing.ts`, `src/catalog/selection.ts`.
3. Billing/Credit: `src/billing/contract.ts`, `src/catalog/credit.ts`, SQL financial functions.
4. JSON/SSE: `src/gateway/sse.ts`, `src/provider/provider.module.ts`, `src/sources/upstream-policy.ts`.
5. Dispatch/recovery: `src/billing/billing.ts`, `src/cli.ts`, SQL claim/finish/recover.
6. Admin reconciliation: `src/billing/admin.ts`, `src/admin/admin.module.ts`, `src/admin/management.ts`, `src/usage/usage.module.ts`.
7. Database security: hai deploy grants scripts, `src/admin/privileges.ts`, `scripts/configure-runtime.cjs`, `scripts/verify-runtime.cjs`.
8. Tests: `test/billing.test.cjs`, `test/billing-business.test.cjs`, `test/billing-migration.test.cjs`, `test/billing-worker.cjs`, `test/helpers.cjs` và các regression test files trong danh sách mục 16.

Không gửi secret configuration files. README/IMPLEMENTATION và placeholder env examples cung cấp operational context.

## 23. Kết luận

Task 1.4 implementation-complete và sẵn sàng independent static review với phạm vi local đã xác minh. Không khẳng định Technical Reviewer đã chấp nhận hoặc production đã sẵn sàng. Changes giữ uncommitted; không push/deploy; Task 2.0 chưa bắt đầu. Quyền phê duyệt cuối cùng thuộc Project Owner.


# Task 1.4 — Final Patch sau Independent Static Review

Báo cáo bổ sung này mô tả trạng thái sau Final Patch và thay thế các mô tả hành vi hiện tại mâu thuẫn trong báo cáo Task 1.4 trước đó; các milestone cũ được giữ nguyên làm lịch sử.

## 1. Tổng quan Final Patch

Đã sửa F01–F09 trong phạm vi Gateway text-only và mô hình Credit hiện có. Giữ mandatory Entitlement, tariff bất biến, atomic admission, bảo vệ các hold khác, không retry upstream POST, không sửa Ledger đã ghi. Không triển khai Task 1.5/2.0, tool calling, Dashboard hoặc hệ thống debt mới. Chỉ dùng PostgreSQL local cô lập và mock upstream tổng hợp.

## 2. Checkpoint và baseline trước sửa

Checkpoint Git vẫn là `18ecfc1 Product Catalog, Entitlements & Credit Engine`. Trước sửa đã chạy `git status --short`, `git diff --stat`, `git diff --check`, `git log -1 --oneline`, `git ls-files --others --exclude-standard`: có 32 tracked files modified và 8 untracked entries của Task 1.4, diff check PASS. Chưa commit Task 1.4 không đồng nghĩa migration chưa chạy trong môi trường persistent.

Snapshot byte-for-byte trước sửa tại `/tmp/shop-tns-task14-prepatch-ii9n_ajj`, manifest `prepatch-hashes.json`; node_modules dùng symlink. Baseline chạy độc lập từ snapshot bằng cùng lệnh npm test: **173/173 PASS; 163 leaf, 10 parent; FAIL 0, CANCEL 0, SKIP 0**. Log local: `/tmp/task14-finalpatch-baseline.log`. Mọi scenario cũ được giữ; test conflict cũ được tăng độ chặt thay vì bỏ.

## 3. Finding matrix F01–F09

Các vị trí dưới đây tính ở bản Final Patch. Test trong `test/billing-review.test.cjs` dùng PostgreSQL thật và các role Gateway/Admin bị giới hạn.

| Finding | Nguyên nhân và sửa cụ thể | Source và bằng chứng tự động | Trạng thái local |
| --- | --- | --- | --- |
| F01 HIGH | Numeric division có thể làm tròn quotient trước ceil. Thay bằng div(n+d-1,d), kiểm tra bounds trước cast; actual/shortfall giữ NUMERIC. | 009:26 admission, :139 finish, :218 resolve. Test :67 “F01 SQL admission and settlement exactly match BigInt at all accounting boundaries”; :79 “F01 actual charge above BIGINT remains exact and Admin shortfall uses the original tariff”; upgrade test :6. | PASS |
| F02 HIGH | Finalize terminal đầu khi chunk đã có evidence khác. Gom observations đã parse, persist batch atomic, sticky conflict/incomplete/overflow, NULL actual/tokens khi chưa xác minh. | Gateway :55–80; billing.ts:79 observeMany; 009:91/:139. Test :87 “F02 deterministic single parsed chunk duplicates settle once; known conflicts keep HELD with unknown actual”; :92 “F02 known candidate insert failure cannot settle a partial evidence set”; :97 “F02 late conflict and observation overflow remain bounded observable anomalies”; authenticated HTTP regression trong billing.test.cjs. | PASS |
| F03 HIGH | Resolve cũ chặn mọi conflict. Thêm selectedEvidenceId hoặc attested Usage cùng explicit acknowledgement, immutable decision/replay, waiver NULL. | billing/admin.ts:29; 009:218. Test :101 “F03 investigated conflict selects immutable evidence, checks replay, Audit rollback and waiver”, gồm thiếu tiền/bảo vệ hold khác; F01 :79 kiểm tra resolution exact. | PASS |
| F04 MEDIUM | Throw trên estimate overflow làm mất Universal fallback. Tách unrestricted estimate và bounds eligibility từng candidate. | contract.ts:33; selection.ts:90. Test :119 “F04 overflowing preferred estimate permits only Universal auto-switch fallback”. | PASS |
| F05 MEDIUM | Predicate deadline cũ được đánh giá trước row-lock wait. Lock billing row trước, rồi kiểm tra DB clock/identity/HELD/single-use. | 009:77; app vẫn recheck deadline. Test :125 “F05 original and corrected claims are observed waiting before deadline and resumed after expiry”. | PASS, có tái hiện cũ |
| F06 MEDIUM | Một record fail rollback cả batch; scan status có thể stale. Nested exception mỗi record, bounded retry/backoff, re-read dưới lock và thời gian scan hữu hạn. | 009:182; cli.ts billing-recover timeout. Test :138 “F06 failing recovery record has isolated rollback and backoff; later records recover exactly once”; :146 “F06 recovery refreshes execution metadata after its Entitlement lock wait”; :181 recovery/Admin race. | PASS |
| F07 MEDIUM | Mọi JSON status không failed/incomplete bị coi completed. Tách authority classifier khỏi numeric validator, chỉ explicit terminal hoặc synchronous fixture được mô tả. | contract.ts:41; gateway.module.ts:43/:86. Test :152 “F07 authenticated JSON accepts only supported final or synchronous legacy Usage”. | PASS |
| F08 MEDIUM | Gateway đọc toàn bảng evidence/resolution không cần thiết. Revoke, allowlist tám billing columns, đồng bộ grants/validator/verify. | admin/privileges.ts:37; hai deploy scripts; scripts/verify-runtime.cjs; 009 cuối file. Test :203 “F08 least privilege denies evidence/resolution reads and nonessential billing columns”; ba actual Nest startup probes trong gateway-startup.test.cjs. | PASS |
| F09 LOW | role coercion, null cap, SETTLED reason sai và thiếu reverse linkage. Strict types, omitted khác null, SETTLED reason NULL, checker read-only kiểm tra hai chiều. | contract.ts:15/:28; 009 finish; credit.ts:73. Test :207 “F09 strict validation rejects coerced roles and explicit null caps before admission”; :212 “F09 consistency checker detects billed request missing reverse billing linkage”; F01 asserts reason NULL. | PASS |

## 4. Exact SQL arithmetic before/after examples

Ở PostgreSQL 18.6 thực chạy, input=100000, rate=9000000000000000001, output charge=0, margin=0:

- Giá trị toán học: 900000000000000000.1.
- 008: `ceil(numeric numerator / 1000000)` cho **900000000000000000** (thiếu một microcredit).
- 009: `div(numerator + 999999,1000000)` cho **900000000000000001**, khớp TypeScript BigInt.
- Hold: `greatest(1,div(combined_numerator*(10000+margin)+9999999999,10000000000))`; chỉ hold có margin, chỉ một lần làm tròn lên trên tổng.
- Actual có thể bằng 0; hold vẫn tối thiểu 1. Reservation/collection phải vừa BIGINT; actual và merchant shortfall có thể vượt BIGINT dưới NUMERIC(40,0), không cast trước kiểm tra.

Test thực gọi admission, finish, resolve; có zero, divisible, remainder, trên JS-safe, gần MAXBIGINT, overflow và margins khác nhau. Upgrade test tái hiện charge cũ, chứng minh record tài chính cũ giữ nguyên sau 009 và request mới tính đúng.

## 5. SSE conflicting evidence handling

Sau mỗi parser push, Gateway biết toàn bộ terminal observations đã parse trong chunk đó. Trước terminal frame đầu, persist tập này trong một SQL operation. Tối đa chín cặp khác nhau được gửi; chỉ giữ tối đa tám runtime evidence records. Cặp thứ chín và cờ overflow/incomplete/conflict đủ ngăn việc bỏ mất mọi dấu hiệu bất thường; không lưu raw provider content.

Conflict biết trước finalization: HELD, RECONCILIATION_REQUIRED, CONFLICTING_USAGE, actual/tokens NULL, zero debit. Nếu INSERT candidate lỗi, nested block rollback cả batch evidence và giữ cờ incomplete/conflict ngoài block; Gateway không finalize dựa trên batch chưa durable. Nếu cả DB operation không thể commit thì không có bảo đảm durable flag; Gateway giữ PENDING, không giả định evidence đã lưu. Đây là giới hạn khi DB mất hoàn toàn.

Duplicate tương đương idempotent. Evidence mới thật sự đến sau terminal financial commit chỉ thêm anomaly; không reopen hold, sửa Ledger hoặc debit lần hai. SQL kiểm tra flags lại dưới billing lock nên recovery cũng không tự chọn một observation tùy ý.

Không buffer toàn response: content trước terminal vẫn forward incremental; UTF-8, CRLF, event size, backpressure, cancellation và deadline giữ nguyên. Test deterministic tạo Response body một chunk tại service/transport boundary, độc lập TCP; test HTTP SSE riêng vẫn được giữ. Prefix-content và disconnect regressions cũ tiếp tục chạy.

## 6. Admin conflict-resolution semantics

Endpoint resolve hiện có nhận thêm `selectedEvidenceId` (decimal string) và `acknowledgeConflict` (boolean). Với conflict/incomplete/overflow, acknowledgement phải true. Admin chọn evidence thuộc đúng request hoặc gửi inputTokens/outputTokens đã xác minh riêng; không gửi cả hai. Không cho thay evidence trực tiếp.

Actor lấy từ Admin session, bắt buộc operationReference/reason/evidenceReference như cũ. Resolution lưu selected identity, requested identity, acknowledgement và financial decision; cùng operation payload replay không tạo thêm debit/Audit, đổi selected ID cùng operation reference bị conflict. Admin-attested Usage bổ sung observation nguồn ADMIN, giữ nguyên observations gốc. Charge luôn tính bằng tariff tại admission.

Các quy tắc within-hold, overshoot chỉ dùng available ngoài mọi hold, merchant shortfall và zero-cost proof giữ nguyên. WAIVE_UNRESOLVED_CHARGE khi conflict chấp nhận rủi ro không xác định, không chọn/khẳng định Usage, actual/shortfall NULL; không phải bằng chứng provider miễn phí. Mọi financial mutation/resolution/Audit nằm cùng transaction. Terminal không reopen. Old nine-argument SQL wrapper vẫn an toàn, không tự acknowledgement.

Trust boundary: Admin được tin cậy về việc điều tra và xác nhận nghiệp vụ; reference không phải chữ ký/provider proof. Gateway không được execute discretionary resolve.

## 7. Universal fallback and overflow handling

reservationEstimate dùng BigInt không giới hạn trung gian. Candidate có hold > MAXBIGINT hoặc thiếu available bị loại, không catch exception validation/DB tùy ý. Universal auto-switch thử candidate hợp lệ kế tiếp theo ordering cũ. Restricted/locked Universal vẫn ở preferred Entitlement, không gộp balance. Test thực HTTP chứng minh fallback dispatch đúng một POST, locked/restricted denial không POST.

## 8. Dispatch deadline lock-wait evidence

Hai PostgreSQL connections: blocker giữ billing row; claimant bắt đầu khi deadline còn hiệu lực; quan sát wait_event_type Lock; đợi DB clock qua deadline rồi commit blocker.

Trên 008 nguyên bản tạm nạp trong DB test cô lập, kết quả **claimed=true, intent=true**. Trên 009: **claimed=false, intent=false**. Safe recovery sau đó RELEASED và zero upstream POST. Không sửa 008 trên filesystem để làm thử nghiệm.

DB clock sau lock là authority cho intent. Application clock vẫn quyết định thời gian transport còn lại, nên DB/host phải đồng bộ thời gian vận hành. Patch không tạo distributed clock protocol; app-side deadline rechecks không bị bỏ.

## 9. Recovery failure isolation and concurrency

Một transaction advisory lock điều phối instances. Mỗi candidate chạy trong nested exception/subtransaction: financial failure rollback request đó, không hủy tiến độ các request khác nếu outer batch commit. Safe SQLSTATE, attempts (bounded) và retry_at+30s tránh bad record luôn chiếm vị trí đầu.

Lock order Entitlement rồi billing; đọc lại execution status sau lock và kiểm tra finalized/deadline, không truyền snapshot status cũ. Test thật cho live finish status failed commit trong lúc recovery chờ và kiểm tra không bị ghi đè. Ba records, trigger fail riêng một record, batch nhỏ/backoff, hai recovery instances, bỏ trigger/retry và at-most-one debit đều được kiểm tra.

Scan LIMIT 1–100, budget 5s kiểm tra giữa records; lock_timeout 1s trong function, statement_timeout 10s cho automatic DB pool và CLI. CLI vẫn restricted runtime, không dùng owner. Mỗi record có thể có lock wait sau mốc 5s; đây không phải hard wall-clock SLA 5s. Nếu retry metadata cũng bị lock thì log UUID an toàn; không bảo đảm luôn persist backoff khi DB/row unavailable. Statement cancellation/outer transaction failure vẫn rollback batch, không có autonomous transaction PostgreSQL.

Không retry POST; unknown outcome giữ HELD; standalone Task1.3 reservation không bị quét. SIGKILL thật xảy ra khi worker có upstream SSE đang mở, không chỉ dựng trạng thái trong DB. Recovery/Admin race dùng row-lock contention thật, không sửa terminal lịch sử.

## 10. JSON authoritative Usage contract

Classifier riêng chấp nhận explicit completed/failed/incomplete trên response object tương thích; nếu object field có mặt phải là response. Numeric Usage validator vẫn bắt nonnegative safe integer input/output, total chính xác.

in_progress/queued, cấu trúc không tương thích, usage partial/malformed không dẫn đến ordinary debit. HTTP lỗi không chứng minh no-charge: explicit terminal Usage hợp lệ vẫn có thể settle. HTTP lỗi không có terminal authority giữ unknown/HELD.

Compatibility fixture status-less chỉ được hỗ trợ khi HTTP success, id bắt đầu resp_ và output là array (synchronous legacy response contract đã dùng trong regression). Đây là quyết định compatibility có giới hạn, không suy mọi response status-less là final. Delivery không bị bịa successful terminal; provider JSON content giữ nguyên ngoài public-model metadata normalization.

## 11. Database privilege corrections

Gateway không SELECT billing_evidence/billing_resolutions; persistence qua SECURITY DEFINER function. request_billing chỉ SELECT tám cột phục vụ uncertain admission lookup và billing amount read: request_id, execution_id, execution_deadline, source_id, assignment_id, public_model_id, upstream_model_id, charged_units. Lookup bỏ SELECT *.

Admin giữ SELECT phục vụ reconciliation. Sync cả hai deploy scripts, effective privilege allowlist, verify-runtime và function signatures. configure-runtime/preflight dùng chung validator nên không cần thêm logic song song. Migration 009 revoke stale table/column reads trước khi chạy grants scripts; startup fail closed nếu deploy thiếu bước này.

Thử actual restricted role bị 42501 khi đọc evidence/resolution hoặc entitlement_id. Ba unsafe grants được kiểm tra bằng actual Nest startup, không chỉ mock validator. Các scripts repeatability và denies execute Admin resolve được giữ trong suite.

## 12. Validation and consistency corrections

Role phải supported string thật; array/toString coercion bị 400. max_output_tokens bỏ trống dùng default; null explicit bị 400 trước admission/POST. Các limits text-only cũ giữ nguyên. SETTLED bình thường có reason NULL, không USAGE_UNAVAILABLE.

checkLiveConsistency bổ sung reverse lookup api_requests billed live thiếu billing record theo Entitlement, giữ các checks reservation/request/state cũ, xử lý NULL an toàn bằng coalesce. Chỉ SELECT, không repair; test corruption dùng owner fixture trong DB cô lập và cleanup sau assertion.

README sửa các mô tả hiện hành về lock, exact div, evidence batch/overflow, Admin investigation, recovery và ACL. Báo cáo milestone trước được giữ làm lịch sử.

## 13. Added and preserved automated tests

Hai test files mới: billing-review.test.cjs gồm 20 leaf và một parent; billing-review-upgrade.test.cjs gồm một standalone leaf. Ba Nest startup probes thêm vào gateway-startup.test.cjs. Tổng thêm 25 test entries, gồm 24 leaf và một parent; baseline 173 entries vẫn được đại diện.

Targeted additions trong billing-review.test.cjs:

- :158 “targeted rollback: reservation INSERT, request billing settlement UPDATE and release UPDATE fail atomically”: trigger PostgreSQL thật, rollback reservation/balance/Ledger/billing và retry.
- :169 “lost settlement acknowledgement is harmless on retry and Customer Usage remains isolated”: commit SQL thật rồi wrapper giả mất acknowledgement, sau đó idempotent retry; hai Customer HTTP Usage scopes.
- :176 “real SIGKILL interrupts an open upstream stream; recovery never resends it”: subprocess thật, mock SSE mở và upstream POST count.
- :181 “recovery and Admin resolution contend safely and commit at most one debit”: contention thực.
- :188 “admission rechecks key policy, Entitlement, Source and mapping mutations after real lock waits”: hai connections và cập nhật/revoke thực.
- :198 “Source expiration after admission lock wait is rejected without a reservation or POST”: wait qua DB timestamp, không chỉ update expiry trong fixture.
- Evidence INSERT failure: :92, nested atomic batch và sticky flag; Audit failure :101, full rollback.

Historical tests cho clean migrate, populated 007 upgrade, grants repeatable, incremental SSE/UTF-8/CRLF/cancel và contract validation vẫn chạy. Test conflict cũ tăng yêu cầu HELD/NULL actual/zero debit. Test worker chỉ bổ sung stage mở stream; không bỏ các stage crash cũ.

## 14. Actual validation commands and test counts

| Lệnh thực chạy | Kết quả |
| --- | --- |
| `npm run build` | PASS; TypeScript compile thành công |
| `npm test` | **198/198 PASS**, 187 leaf, 11 parent; FAIL 0, CANCEL 0, SKIP 0, TODO 0; 454856.451235 ms |
| `npm run check:secrets` | PASS; 114 candidate files trong phạm vi scanner |
| `git diff --check` | PASS |
| `git status --short` | Đã kiểm tra; working tree giữ uncommitted Task1.4 và Final Patch |
| `git diff --stat` | Đã kiểm tra; tracked diff vẫn chứa cả Task1.4 trước patch |
| `git ls-files --others --exclude-standard` | Đã kiểm tra; 11 untracked files (gồm các files Task1.4 trước patch và 009/hai review tests mới) |

Log full run cuối: `/tmp/task14-finalpatch-validation.log`. Một lượt full run trước đó cũng 198/198 PASS; số liệu ở bảng lấy từ lượt cuối sau mọi chỉnh sửa code/test. Build log: `/tmp/task14-finalpatch-build.log`. SHA-256 001–008 đối chiếu manifest trước sửa PASS; checksum009 ghi ở mục15. Các checks secrets/diff/status được chạy lại sau khi hoàn tất báo cáo.

Baseline: npm test trên snapshot trước patch — 173 PASS (163 leaf, 10 parent), FAIL/CANCEL/SKIP đều 0. Các lần tập trung sau sửa: billing.test.cjs 27/27 PASS; review+upgrade 22/22 PASS; sau strengthening thêm assertions và SQL flags, review riêng 21/21 PASS. Kết quả toàn suite cuối là authority cho bản giao.

Local logs là artifacts kiểm chứng tạm thời, không nằm trong source/review package. Không chạy Neon, staging, production, paid provider hoặc smoke test dùng secret config.

## 15. Migration checksums and migration strategy evidence

Lịch sử áp dụng 008 vào persistent environment không được xác minh chắc chắn từ working tree/local evidence. Vì vậy chọn additive 009 theo yêu cầu; không suy uncommitted nghĩa là an toàn sửa 008. Không tắt migration checksum verification.

| File | SHA-256 |
| --- | --- |
| 001_initial.sql | b0e2fa94cc09122012c79ff05d07408b36bd5d1406ce6e37f5a4a808a8483ee2 |
| 002_sources.sql | 76f1a37b96f175443b2de0e8b26a01de3dd03bcaa26fb392141bdd78bc19c463 |
| 003_request_admission.sql | bb96f1fe47b13333687696e9190a079b99298a2646918fcb3ed138131069a02a |
| 004_admin_management.sql | 139ef9b185cf91839459bfa300aabd4decefe0f47a63ddf9b9ecd43007c3967e |
| 005_admin_session_safety.sql | cb50076008f1e6f783a80e754a94a756f3061c0cf142045fd1a75472928274c3 |
| 006_product_catalog_credit_engine.sql | 4645fdaced0e74d48c310682fbb1ae0e790967134d46e1adb18c9f04eec18500 |
| 007_financial_integrity_source_policy.sql | 9b3b4a26de19a4e13a292e4d9d51203d0d4b75fde61738bfa095bbc9ab59ccc7 |
| 008_gateway_billing_integration.sql | e34913c87f8e28b905c61c2a73af10db2fdde8294201bdc3735df065b8225fa8 |
| 009_gateway_billing_review_corrections.sql | fdf4154dc6a7e885f6e405a3db6f960fcae9b8d435a1f276ba0da11cf44b266d |

001–008 được so sánh byte-for-byte với snapshot trước patch; 008 khớp checksum independent review. Các migration trước không thay đổi. Test clean migrations chạy đến 009; populated007 upgrade từ regression cũ tiếp tục chạy; test billing-review-upgrade mới apply001–008 với checksums thật, tạo settled và HELD attribution/evidence, snapshot Ledger/reservations, chạy migration runner tới009 và chạy lại. Ledger/reservation/old attribution giữ nguyên; admission/finish/resolve mới dùng exact division. Không tự sửa charge lịch sử dưới-thu của008: cần nghiệp vụ review riêng nếu có thực.

## 16. Changed file list

Danh sách dưới đây là delta Final Patch so với snapshot Task1.4 trước sửa, không nhầm với toàn bộ git diff so với Task1.3:

- `IMPLEMENTATION.md`
- `README.md`
- `deploy/least-privilege.sql`
- `deploy/source-admin-privileges.sql`
- `scripts/verify-runtime.cjs`
- `src/admin/privileges.ts`
- `src/billing/admin.ts`
- `src/billing/billing.ts`
- `src/billing/contract.ts`
- `src/catalog/credit.ts`
- `src/catalog/selection.ts`
- `src/cli.ts`
- `src/gateway/gateway.module.ts`
- `test/billing-worker.cjs`
- `test/billing.test.cjs`
- `test/gateway-startup.test.cjs`
- `migrations/009_gateway_billing_review_corrections.sql`
- `test/billing-review.test.cjs`
- `test/billing-review-upgrade.test.cjs`

Các source/test/config khác vốn modified của Task1.4 giữ nguyên byte-for-byte so với snapshot. node_modules/build output không phải phần source patch. Không commit/push/deploy.

## 17. Remaining limitations and deviations

- Native Codex/Agent/tool calling, commercial tiers/provider adapters vẫn ngoài Task1.4. Chưa gọi provider thật hoặc xác minh cap/tokenizer/Usage semantics ngoài mock.
- DB outage/process chết trước evidence durable có thể mất Usage trong bộ nhớ; giữ hold để điều tra, không bảo đảm exactly-once external execution.
- Batch evidence bounded tám records, overflow/conflict flag không giữ mọi candidate vô hạn. Conflict đến sau committed debit chỉ anomaly, không tự refund/reverse Ledger.
- Admin attestation là trust boundary; synchronous status-less JSON là compatibility contract hữu hạn.
- Recovery dùng subtransactions trong cùng outer transaction, không phải mỗi record independent commit. Lock/statement budget và metadata limitation mô tả ở mục9; không thêm queues/Redis.
- Migration009 cần deployment review, checksum verification và chạy lại cả hai role scripts; tất cả old unbilled instances phải drain trước cutover theo Task1.4.
- Không có chấp nhận independent reviewer hay production readiness được suy ra từ automated PASS.

## 18. Exact files to send for final review

Danh sách review là 27 files của package cũ cộng 009, hai test files mới, runtime verifier và IMPLEMENTATION (startup test đã nằm trong 27 files gốc), tổng 32 files. Các phần cần review giữ nguyên cấu trúc đường dẫn:

- `migrations/008_gateway_billing_integration.sql`
- `migrations/009_gateway_billing_review_corrections.sql`
- `src/billing/billing.ts`
- `src/billing/contract.ts`
- `src/billing/admin.ts`
- `src/catalog/credit.ts`
- `src/catalog/selection.ts`
- `src/gateway/gateway.module.ts`
- `src/gateway/sse.ts`
- `src/provider/provider.module.ts`
- `src/sources/upstream-policy.ts`
- `src/config.ts`
- `src/cli.ts`
- `deploy/least-privilege.sql`
- `deploy/source-admin-privileges.sql`
- `src/admin/privileges.ts`
- `src/admin/admin.module.ts`
- `src/admin/management.ts`
- `src/catalog/entitlements.ts`
- `src/usage/usage.module.ts`
- `test/billing.test.cjs`
- `test/billing-business.test.cjs`
- `test/billing-migration.test.cjs`
- `test/billing-review.test.cjs`
- `test/billing-review-upgrade.test.cjs`
- `test/billing-worker.cjs`
- `test/helpers.cjs`
- `test/gateway-startup.test.cjs`
- `test/privileges.test.cjs`
- `scripts/verify-runtime.cjs`
- `README.md`
- `IMPLEMENTATION.md`

Không gửi .env/.env.admin, secrets, database dump, node_modules, .git hoặc generated build. Không tạo/ghi đè ZIP trong lượt Final Patch này vì yêu cầu hiện tại là sửa và báo cáo, không yêu cầu đóng gói lại.

## 19. Acceptance recommendation

Đề xuất Project Owner chuyển Final Patch sang independent static re-review dựa trên code, migration additive và bằng chứng local nêu trên. **Project Owner approval remains pending.** Không tuyên bố reviewer đã accept. Không commit, push, deploy, bắt đầu Task1.5 hoặc Task2.0.


# Task 1.4 — Acceptance Correction: F02 evidence/recovery readiness

Phần này bổ sung và cập nhật contract recovery của Final Patch phía trên. F01 và F03–F09 giữ nguyên phạm vi đã được review; không lặp general audit. Project Owner/independent reviewer chưa phê duyệt correction này.

## 1. Kết quả tái hiện finding còn lại

Đã tái hiện **đúng kịch bản** trước khi sửa implementation, bằng actual GatewayService và PostgreSQL local với Gateway/Admin restricted roles. ReadableStream highWaterMark=0 điều khiển hai parsed chunks riêng, không phụ thuộc TCP chunking:

1. A có Usage 3 input + 2 output được commit trong billing_evidence.
2. Trigger thật trên credit_ledger làm financial settlement rollback; test kiểm tra PENDING trước khi phát B.
3. B có Usage 4 input + 2 output đến trong chunk kế tiếp.
4. Trigger thật trên outer request_billing UPDATE ném exception khi bắt đầu ghi conflict, trước nested evidence INSERT block: **toàn bộ operation B rollback**, không có evidence B hoặc cờ conflict/incomplete durable.
5. Sau bỏ các trigger và đợi DB deadline, actual billing_recover() của bản 009 trả **SETTLED / charged=5** từ A.

Regression trước sửa FAIL đúng assertion “recovery must not settle A after B was lost”: SETTLED thay vì HELD. Log: `/tmp/task14-acceptance-before.log`, 1 test, PASS0/FAIL1, không cancel/skip. Không dùng fake billing service hoặc chỉ mock return false để chứng minh lỗi này.

## 2. Root cause

Persisted evidence và durable authorization cho automatic recovery trước đây là cùng một điều kiện ngầm. evidenceReady chỉ nằm trong process, nên không thể ngăn một process recovery khác dùng A khi B đã được quan sát nhưng toàn operation B không commit. Không có durable chứng cứ rằng vòng đời observation đã đóng.

Lỗi này xảy ra trước financial commit; không phải late anomaly sau một debit đã commit.

## 3. Correction và transaction/state contract

Migration010 thêm `request_billing.recovery_evidence_ready boolean NOT NULL DEFAULT false`. Marker này là **quyền cho automatic recovery dùng evidence**, không phải assertion rằng mọi live terminal settlement phải chờ EOF.

- Admission mới mặc định false.
- JSON: Gateway đã đọc toàn bộ response và qua authoritative classifier trước observe. billing_observe_batch ghi evidence và chuyển readiness=true trong **cùng transaction**, chỉ khi có Usage hợp lệ, không conflict/incomplete/overflow và batch thành công.
- SSE: observe_batch của request chưa finalized luôn giữ readiness=false; giữa các chunks vẫn có thể xuất hiện observation khác.
- Live terminal finalization giữ nguyên: xét hết candidates đã parse trước terminal delivery, finance transaction atomic. Nếu commit thành công, observations tới sau là late; nếu rollback, không tạo readiness durable.
- Sau **normal upstream EOF**, chỉ khi mọi observation operation thành công và abort signal chưa bị hủy, Gateway gọi `billing_complete_evidence(requestId,executionId)`. Function lock billing row, kiểm tra identity, dispatch intent, evidence tồn tại và không có conflict/incomplete/overflow, rồi commit readiness=true độc lập với transaction tài chính.
- Khi financial transaction sau đó fail, readiness của completed lifecycle vẫn durable để recovery dùng. Process chết trước completion commit thì conservative HELD; sau completion commit có thể recover.
- Seal operation lỗi hoặc observation operation lỗi: không có readiness mới; không thử ghi một marker “best effort” sau lỗi rồi coi đó là crash safety.
- Terminal rows không bị reopen; function completion với đúng identity trên terminal chỉ no-op success. Late evidence giữ anomaly và không có debit lần hai.

Seal readiness không thay thế execution finalization: normal EOF không có terminal Usage vẫn được cập nhật incomplete và giữ uncertain hold. Nếu seal operation không thành công nhưng mọi observations đã durable, live finish vẫn dùng contract tài chính cũ; automatic recovery chưa được cấp readiness.

Không buffer whole SSE; giữ per-chunk processing, incremental frame delivery, backpressure, deadline và cancellation. Test bổ sung trường hợp aborted iterator kết thúc bằng EOF nhẹ nhàng: không seal dù for-await không throw.

## 4. Cơ chế chặn recovery settle từ incomplete evidence

billing_recover lock Entitlement rồi billing và đọc lại marker dưới lock như các state khác. Nếu có stored evidence nhưng marker=false và chưa có sticky anomaly khác, recovery **không gọi billing_finish** để thu tiền. Thay vào đó giữ reservation HELD, chuyển RECONCILIATION_REQUIRED, reason EVIDENCE_NOT_SEALED, evidence_incomplete=true, actual/tokens NULL. Không tạo Ledger debit, không thu hold mặc định và không release uncertain execution.

Nếu conflict/incomplete/overflow đã được biết durable, nhánh billing_finish cũ tiếp tục giữ HELD với reason tương ứng; marker không vượt qua các safety checks đó. Nếu không có evidence thì giữ xử lý pre-intent release/post-intent unknown như cũ.

Marker=false được commit từ admission/observation A **trước khi B có thể đến**, nên operation B có fail toàn bộ cũng không cần ghi thêm gì để ngăn automatic debit. Nếu quarantine metadata transaction cũng fail thì marker vẫn false và lần retry vẫn không được settle. Có durable completion thì stream đã đóng, Gateway không thể nhận thêm pre-finalization candidate trong lifecycle đó.

Incomplete evidence được Admin inspect qua reconciliation detail như cũ. Admin phải acknowledgement và lựa chọn/attest Usage theo contract F03; không thay observations gốc hoặc tariff.

## 5. Regression trước và sau sửa

`test/billing-evidence-readiness.test.cjs` — “F02 readiness fences recovery after cross-chunk conflict operation fails completely”:

- Chính regression trước sửa: FAIL với debit5.
- Sau sửa: recovery trả RECONCILIATION_REQUIRED / HELD / charged NULL, zero automatic debit; stored A còn nguyên, B và conflict flag thực sự không commit.
- Admin detail trả200; authenticated Admin acknowledgement + separately verified Usage4+2 resolve thành6 microcredits bằng tariff gốc. Đây là explicit investigation, không auto chọn A.
- Provider mock request count đúng1, terminal frames vẫn chuyển incremental theo chunks.
- Kiểm tra posted balance/reserved balance/Ledger bằng CreditEngine.checkConsistency.
- Các assertions bổ sung trong cùng test: normal EOF + settlement failure có markertrue và recovery debit9 đúng một lần; late conflict không thêm debit; wrong execution không seal; Gateway không UPDATE marker trực tiếp; source_admin không EXECUTE completion.
- Graceful EOF sau cancellation không seal, recovery giữ HELD và không có POST mới.

`test/billing-readiness-upgrade.test.cjs` — “010 preserves populated 009 financial history and conservatively fences unfinished evidence”: tạo dữ liệu009 gồm settled request, unresolved SSE, unresolved JSON và terminal merchant-risk waiver. Apply010 bằng runner thật, chạy lại migrate, đối chiếu dữ liệu và recovery conservative.

Trong quá trình viết upgrade fixture có hai lỗi test setup (parameter type inference và tên cột sort); đã sửa fixture mới, không sửa code cũ để bỏ assertion. Upgrade test sau sửa PASS. Các assertions meaningful của 198-test baseline không bị đổi. Lượt full đầu sau correction ghi200 total /198 PASS /2 FAIL: một leaf “incomplete streams keep token counts unknown” và parent integration của nó. Nguyên nhân là dùng false từ completion để skip execution finalization khi không có terminal Usage. Đã sửa nhánh Gateway để vẫn finalize metadata trong trường hợp này; không sửa assertion cũ. Kết quả full chạy lại và focused cuối ghi ở mục9.

## 6. Complete durable evidence vẫn tự recovery

- JSON completion và evidence commit atomic; regression cũ “durable evidence survives financial transaction failure and recovers without execution” và SIGKILL thật sau durable JSON evidence tiếp tục được giữ nguyên.
- SSE normal EOF: test mới inject settlement failure cả trước và sau seal, bỏ lỗi và chạy actual recovery hai lần; đúng một USAGE_DEBIT=9, không gọi provider lại.
- Same-chunk conflict, equivalent duplicates, late conflicts, UTF-8/CRLF, bounded streaming, disconnect và deadline regressions cũ được giữ trong full suite.
- Chết trước durable EOF/seal của SSE không chứng minh lifecycle đã xong nên intentionally không tự thu, dù có A hợp lệ. Có thể cần Admin reconciliation. Đây là giới hạn conservative được yêu cầu, không mất khả năng recovery của evidence đã complete durable.

## 7. Danh sách file thay đổi

Delta correction so với snapshot198 trước sửa tại `/tmp/shop-tns-before-acceptance-_xt45o1n`, không phải toàn bộ Git diff so với Task1.3:

- `IMPLEMENTATION.md`
- `README.md`
- `deploy/least-privilege.sql`
- `deploy/source-admin-privileges.sql`
- `migrations/010_billing_evidence_readiness.sql`
- `src/admin/privileges.ts`
- `src/billing/billing.ts`
- `src/gateway/gateway.module.ts`
- `test/billing-evidence-readiness.test.cjs`
- `test/billing-readiness-upgrade.test.cjs`

Không thay các test/source đã được chấp nhận khác. Hai role scripts thêm đúng completion EXECUTE: Gateway allowed, Admin denied, PUBLIC revoked. Effective validator thêm signature cùng allowlist. configure-runtime và verify-runtime đã gọi shared validator nên không thêm security path song song hoặc cần đổi script. Gateway không có thêm SELECT hay direct financial/Admin powers.

## 8. Migration strategy và checksums

Schema cần persisted marker và functions nên thêm additive `010_billing_evidence_readiness.sql`. Migrations001–009 đối chiếu snapshot và checksum được giữ byte-for-byte; không sửa009 hoặc tắt verification.

010 defaultfalse cho **mọi** old row, không infer ready từ JSON evidence cũ vì provenance009 không chứng minh lifecycle đã hoàn tất. Terminal outcome, resolution và original attribution không thay đổi; không rewrite Ledger. Unfinished009 evidence cần investigation. Clean migrations chạy đến010 trong suite; populated009 upgrade test đối chiếu nguyên dữ liệu cũ trước/sau migration, rồi xác nhận recovery không tự debit unfinished records. Hai grants scripts yêu cầu010 và tiếp tục repeatable.

| Migration | SHA-256 thực tế |
| --- | --- |
| 001_initial.sql | b0e2fa94cc09122012c79ff05d07408b36bd5d1406ce6e37f5a4a808a8483ee2 |
| 002_sources.sql | 76f1a37b96f175443b2de0e8b26a01de3dd03bcaa26fb392141bdd78bc19c463 |
| 003_request_admission.sql | bb96f1fe47b13333687696e9190a079b99298a2646918fcb3ed138131069a02a |
| 004_admin_management.sql | 139ef9b185cf91839459bfa300aabd4decefe0f47a63ddf9b9ecd43007c3967e |
| 005_admin_session_safety.sql | cb50076008f1e6f783a80e754a94a756f3061c0cf142045fd1a75472928274c3 |
| 006_product_catalog_credit_engine.sql | 4645fdaced0e74d48c310682fbb1ae0e790967134d46e1adb18c9f04eec18500 |
| 007_financial_integrity_source_policy.sql | 9b3b4a26de19a4e13a292e4d9d51203d0d4b75fde61738bfa095bbc9ab59ccc7 |
| 008_gateway_billing_integration.sql | e34913c87f8e28b905c61c2a73af10db2fdde8294201bdc3735df065b8225fa8 |
| 009_gateway_billing_review_corrections.sql | fdf4154dc6a7e885f6e405a3db6f960fcae9b8d435a1f276ba0da11cf44b266d |
| 010_billing_evidence_readiness.sql | a891ede6c2ff6bbb6a656945a0462a1fa58bf85a724e4beb5c4662760424edcf |

## 9. Actual validation results

| Lệnh thực chạy | Kết quả cuối |
| --- | --- |
| `npm run build` | PASS; log `/tmp/task14-acceptance-build.log` |
| `npm test` | **200/200 PASS**, 189 leaf, 11 parent; FAIL0/CANCEL0/SKIP0/TODO0; 438158.49606 ms |
| `npm run check:secrets` | PASS; 117 candidate files; log `/tmp/task14-acceptance-secrets.log` |
| `git diff --check` | PASS |
| `git status --short` | Đã kiểm tra; Task1.4 và correction vẫn uncommitted |

Full log cuối: `/tmp/task14-acceptance-full-final.log`. Thêm **hai standalone leaf tests**, giữ nguyên toàn bộ nội dung các test files của baseline198 (đã đối chiếu SHA-256 với snapshot). Parent count tính từ test runner; leaf=total-parent.

Focused cuối sau sửa execution metadata: `node --test --test-concurrency=1 test/billing-evidence-readiness.test.cjs test/integration.test.cjs` — **18/18 PASS**, fail/cancel/skip0, log `/tmp/task14-acceptance-integration-final.log`. Hai readiness/upgrade tests cũng đã chạy riêng 2/2 PASS, log `/tmp/task14-acceptance-readiness-final.log`. Lượt focused49/49 trước đó chưa bao gồm sửa metadata cuối; full suite cuối là kết quả giao.

Đã đối chiếu lại SHA-256 migrations001–009 byte-for-byte, checksum010, historical IMPLEMENTATION prefix và danh sách đúng10 files delta. Secrets/diff/status kiểm tra lại sau khi hoàn tất báo cáo. Không chạy provider thật hay remote database.

Baseline đã được xác minh trước đó: `/tmp/task14-finalpatch-validation.log` ghi198/198 PASS (187 leaf,11 parent; fail/cancel/skip0). Snapshot trước correction và final review ZIP cũ vẫn giữ nguyên. Chạy full suite hiện tại để xác nhận mọi scenario đó còn hoạt động, không chỉ dựa vào báo cáo.

## 10. Giới hạn còn lại

Không khôi phục được B chỉ nằm trong volatile memory khi toàn DB operation thất bại; correction **ngăn automatic collection** bằng authorization conservative đã durable trước đó. Admin vẫn là trust boundary cho investigation/attestation, không có provider signature proof.

SSE EOF không được seal durable (outage, process crash hoặc cancellation) có thể đưa request thực tế đã xong vào manual reconciliation. Không suy no-charge và không giải phóng hold. Runtime Gateway được tin cậy báo completion tại đúng contract; function không thể tự chứng minh protocol EOF từ PostgreSQL.

Live financial settlement thành công trước later chunk vẫn là terminal boundary hợp lệ; late evidence không đảo Ledger. Recovery tiếp tục dùng bounded SQL subtransactions, backoff và timeout của F06; không thêm autonomous transactions/queue. Không tuyên bố arbitrary external exactly-once execution.

Chỉ PostgreSQL local cô lập, mock/synthetic provider; không Neon/staging/production/paid provider. Không commit/push/deploy, không Task1.5/2.0. Independent reviewer acceptance và Project Owner approval vẫn pending cho correction này.

## 11. Exact files cho final reviewer verification

Gửi 10 file delta ở mục7, kèm read-only context sau để đối chiếu accepted contract và các regression cũ:

- `migrations/008_gateway_billing_integration.sql`
- `migrations/009_gateway_billing_review_corrections.sql`
- `src/billing/contract.ts`
- `src/billing/admin.ts`
- `src/gateway/sse.ts`
- `scripts/configure-runtime.cjs`
- `scripts/verify-runtime.cjs`
- `test/helpers.cjs`
- `test/billing.test.cjs`
- `test/billing-review.test.cjs`
- `test/billing-review-upgrade.test.cjs`
- `test/billing-worker.cjs`
- `test/gateway-startup.test.cjs`
- `test/privileges.test.cjs`

Không gửi .env/.env.admin, raw logs chứa content, real credentials, .git, node_modules hoặc build output. Lượt này không tạo lại ZIP vì chỉ yêu cầu correction và report.

# Task 1.5.1 — Legacy Business Logic Audit & Deactivation

## 1. Tổng quan và phạm vi

Checkpoint trung gian an toàn trong phạm vi kiểm thử cục bộ. Gateway tạm thời không phục vụ lượt thực thi AI mới. Task 1.5.1A hoàn tất truy vết và ghi audit trước khi sửa mã. Task 1.5.1B khóa business flow tính Credit ở HTTP, CLI, lifecycle NestJS và quyền database. Độc lập với triển khai Subscription, người review cần xác nhận bản chuyển tiếp trước khi tiếp tục.

## 2. Git checkpoint trước khi sửa

HEAD sạch tại `2ffea73ff30c070d3c71f3d4241983a9ea150fca` với subject thực tế **Gateway Billing Integration**. `git status --short`, `git diff --stat`, `git diff --cached --stat` và `git ls-files --others --exclude-standard` đều rỗng. `git diff --check` thành công. Milestone được xác định theo tài liệu giao việc và migration 010 tại commit thực tế.

## 3. Baseline trước deactivation

Dùng `git archive HEAD` tại `D:/Shop_TNS_Task_1.5.1_Baseline`, ngoài working tree, với junction đến dependencies cục bộ. Snapshot giữ nguyên source và tests. Đã ghi SHA-256 cho `src/` và migrations tại checkpoint. `npm test` nguyên bản đạt **200/200 PASS**, 189 leaf và 11 parent, FAIL 0, CANCEL 0, SKIP 0. Chỉ dùng PostgreSQL loopback và mock tổng hợp.

## 4. Quyết định nghiệp vụ Q1–Q8

| Quyết định | Ranh giới của checkpoint |
| --- | --- |
| Q1 | MVP ưu tiên AI Agent API. Kiến trúc chưa mở thêm sản phẩm số. |
| Q2 | Mỗi lần mua sau này có Source dedicated ở cấp Entitlement. Checkpoint giữ rào ownership cấp Customer hiện tại. |
| Q3 | Mỗi lần mua có Entitlement độc lập, hỗ trợ thời điểm kích hoạt theo lựa chọn. Checkpoint khóa luồng grant cũ. |
| Q4 | Giữ nhiều API Key, Universal/Restricted và preference. Việc phát key cho gói mới và thực thi policy thuộc milestone sau. |
| Q5 | Quota và reset thuộc upstream. Không tự đổi Source do hết quota thông thường và không dùng Credit để điều tiết dịch vụ mới. |
| Q6 | Thay thế tự động về sau cần lỗi được xác nhận và Source thay thế tương thích. Checkpoint giữ thao tác inventory thủ công. |
| Q7 | Validity của gói tương lai bắt đầu sau activation có Source tương thích. Không dùng activation cũ tạo GRANT. |
| Q8 | Giữ thao tác catalog metadata và mapping theo adapter đã hỗ trợ. Thiết kế service tier và adapter mới được hoãn. |

## 5. Dependency audit matrix

| Thành phần | Hành vi hiện tại | Phụ thuộc | Rủi ro khi tắt | Quyết định | Sửa đổi dự kiến | Xác minh |
| --- | --- | --- | --- | --- | --- | --- |
| `src/gateway/gateway.module.ts`, `GET /v1/models`, `POST /v1/responses` | Auth và rate guard rồi catalog/financial admission trước Provider | BillingService, Provider, SSE/parser | Bỏ admission rồi forward sẽ cho phép gọi upstream trái quyền và tạo response giả thành công | DEACTIVATE | Authenticated 503 cho cả hai, bỏ DI thực thi và giữ transport để tái sử dụng | HTTP thật, mock đếm POST, request/billing snapshot |
| `src/billing/billing.ts`, `src/billing/contract.ts`, `src/catalog/selection.ts` | Ước lượng input theo UTF-8, giới hạn output, margin, tính tariff từng ứng viên, lọc Credit trước khi reserve và discover | Entitlement, Plan rights, tariff, API Key policy, Source coverage | Dùng lại trực tiếp sẽ áp commercial caps và lấy số dư thay quyền subscription | ISOLATE | Bỏ wiring live và config billing, giữ code cho đối chiếu lịch sử | Không có Billing/selection bên trong module graph, model discovery 503 |
| `billing_admit`, `billing_claim` (008/009) | Chốt request + attribution + HELD nguyên tử, claim một lần theo deadline trước POST | FK ownership, lock, dispatch fence, approved URL | Bỏ fence hoặc quay về `admit_request` 003 khiến execution thiếu kiểm soát | ISOLATE | Cấm cả hai role và PUBLIC gọi admission/claim, tiếp tục cấm admission 003 | SQL 42501 và startup từ chối grant thừa |
| `billing_observe`, `billing_observe_batch`, `billing_complete_evidence`, `billing_finish` (008–010), `GatewayService.forward` | JSON/SSE ghi Usage evidence, seal, debit/release hoặc giữ HELD khi mơ hồ, gắn header/request ID | Metering, exact arithmetic, immutable attribution và execution status | Tự động settle hoặc release làm đổi lịch sử và số dư khi state chưa rõ | ISOLATE | Không gọi từ HTTP, thu EXECUTE, giữ mã và dữ liệu | Không có X-Request-Id/billing header của execution, snapshot tài chính |
| `BillingService.onModuleInit/recover`, `src/cli.ts billing-recover`, `billing_recover` 008–010 | Timer và CLI xử lý deadline, metadata và hold | Gateway role và environment batch/interval | Worker vẫn có thể đổi HELD hoặc settled sau khi cổng đóng | DEACTIVATE | Bỏ provider/timer khỏi lifecycle, CLI từ chối trước khi tạo pool, thu EXECUTE | NestJS thật không có provider, fixture stale giữ nguyên, CLI lỗi an toàn |
| `src/billing/admin.ts`, `GET /admin/billing/reconciliation[/…]`, `POST …/resolve`, hai overload `billing_resolve` | Admin đọc evidence hoặc ghi quyết định, Audit, debit/waive/release | Admin auth, request billing, proof/ref và replay | Xử lý dư nợ cũ ngoài kế hoạch, mất lịch sử nếu bỏ read path | KEEP read / DEACTIVATE write | Giữ GET, POST chuẩn 503 sau guard, thu quyền cả hai overload | Admin auth, authorized GET và SQL denial, tài chính giữ nguyên |
| `src/catalog/catalog.controller.ts`, `src/catalog/catalog.ts`, `model_tariffs`, `catalog_publish_plan` 006 | Tạo tariff; publish bắt buộc Credit dương và model rights có tariff cùng model/Product | Catalog Admin, immutable version/right triggers và FK | Tạo package legacy mới hoặc lách bằng balance/tariff giả | DEACTIVATE | POST tariff/publish trả 503, cấm INSERT tariff và EXECUTE publish | HTTP/SQL denial, không đổi audit/version/tariff |
| `src/catalog/entitlements.ts`, `catalog_grant/activate/adjust` 006/007 | Grant pending hoặc activate ngay, kích hoạt tạo Ledger và validity, adjustment đổi số dư | Audit rows, plan duration, coverage và ledger lock | Grant mới hoặc đổi balances trường hợp restart/coincidence | DEACTIVATE | Chặn grant, activate, adjust sau Admin guard và thu EXECUTE | Test HTTP, SQL restricted và snapshot ledger |
| `catalog_retire_version`, `catalog_revoke`, Source disable/end, API Key revoke, metadata/policy PATCH | Kiểm soát trạng thái và quyền truy cập, không ghi sổ Credit | Admin auth, ownership, audit, existing coverage | Bỏ khả năng bảo vệ tài khoản hoặc sửa inventory hợp lệ | KEEP | Giữ chức năng containment, ghi `live_gateway_policy_enforced=false` khi maintenance | Admin và auth regression, không tạo Credit |
| `GET /api/usage`, Admin usage, ledger, plan/tariff/Entitlement detail | Lịch sử phân trang và scope; `EXHAUSTED`/credit availability là suy diễn của dữ liệu cũ | `api_requests`, `request_billing`, immutable versions, catalog and ledger | Mất khả năng đối soát, dùng nhầm field tài chính làm quyền mới | KEEP | Giữ schema và response đọc, runtime chỉ đọc cột thực dùng theo guard | Hai Customer, gọi GET có/không auth, số dư/entries giữ nguyên |
| `src/catalog/credit.ts`, `catalog_reserve/finish_reservation`, ledger trigger 007, consistency checks | BigInt, owner-only reserve/settle, invariants và so sánh live attribution | Legacy financial review và test owner | Nới quyền hoặc mất khả năng kiểm chứng sổ | ISOLATE | Không provider công khai, tiếp tục cấm role ứng dụng; giữ SQL và kiểm thử lịch sử | SQL 42501, upgrade tests và migration checksums |
| `src/admin/privileges.ts`, `deploy/least-privilege.sql`, `deploy/source-admin-privileges.sql`, preflight/verify | Synchronized allowlists, ownership, hardened function, PUBLIC/ACL và grant options | Startup validation cho hai pool | Role cũ vẫn có thể tạo Hold hoặc settlement dù HTTP đang bảo trì | KEEP / DEACTIVATE old grants | Thu quyền billing, giữ quyền Admin metadata và lịch sử, Gateway chỉ auth/usage | Apply scripts hai lần, role cũ fail startup rồi chính xác PASS |
| `src/provider/*`, `src/sources/*`, `src/gateway/sse.ts`, auth/clients/usage modules, `src/application.ts` | Credential encryption/redaction, URL/DNS/IP/TLS, redirects/deadline, JSON/SSE, cancellation/backpressure, body/rate limits và isolation | Future execution và Admin inventory | Mất security hoặc parser do loại bỏ quá mức | KEEP | Giữ source; không cấp Gateway quyền đọc ciphertext trong checkpoint | Parser/sanitizer, loopback transport, test lịch sử JSON/SSE nguyên vẹn |
| `src/config.ts`, env examples, `scripts/staging-smoke.cjs`, deployment/README | Billing env và runbook live health/JSON/SSE | Startup config, operator smoke, release | Người vận hành hiểu nhầm sẵn sàng, chạy probe trả tiền | DEACTIVATE old steps | Bỏ sáu setting và alias remote obsolete khỏi workflow hiện hành, smoke chỉ kiểm tra maintenance; tài liệu cũ làm lịch sử | Build/config/local smoke, secret scan, không chạy remote |
| Migrations `001–010` | 001 clients/keys/usage; 002 sources/assignment/attribution; 003 legacy admission; 004–005 Admin/session; 006 catalog/credit; 007 ledger sequence/policy coverage; 008–010 live billing/evidence/recovery | Startup checks và historical data upgrade | Sửa migration sẽ phá checksum, đổi dữ liệu hoặc mất khả năng kiểm toán | KEEP | Dùng ACL scripts cập nhật, giữ toàn bộ byte; migration 011 không cần | SHA-256 và upgrade suite |
| Quyền product mới | Schema cũ bắt buộc Credit dương, tariff model rights, Grant Ledger khi active và Source theo Customer | Subscription/Entitlement allocation chưa có | Giả tariff/credit sẽ làm sai quota và shared allowance | REPLACE_LATER | Giữ historical schema và chặn execution đến khi có thiết kế được duyệt | Không bảng/cột subscription và không đường chạy mới |

## 6. Logic đã vô hiệu hóa

Các dependent path được tách trước estimation, package selection, admission, dispatch, evidence, settlement và recovery. Không có env flag để bật lại. Quá trình không thêm Credit giả, tariff giả hoặc fallback unbilled.

## 7. Logic giữ lại

Giữ auth TNS, Admin/session, tenancy, policy metadata, Source encryption và dedicated historical ownership. URL allowlist, DNS/IP pinning, TLS/redirect, parser JSON/SSE, backpressure, cancellation và no-retry được giữ để review và tái sử dụng. Body bounds và rate guard tiếp tục bảo vệ HTTP trong maintenance. Trạng thái `EXHAUSTED` và thông tin Credit vẫn xuất hiện khi đọc lịch sử Entitlement.

## 8. Hành vi Gateway

`POST /v1/responses` (JSON hoặc SSE) và `GET /v1/models` trả 503 chung khi vượt qua các guard và request parser. Credential thiếu/sai vẫn 401, vượt rate limit vẫn 429. Không có model list theo Credit, POST upstream, request ID thực thi, Usage mới, reservation hoặc debit. `/health` và `/api/usage` vẫn hoạt động trong phạm vi được phép.

## 9. HTTP và CLI bị ảnh hưởng

Sáu Admin POST bị khóa sau Admin guard. Tạo tariff, publish Plan Version, grant Entitlement, activate, adjustment và resolve reconciliation. GET lịch sử giữ quyền scope. Retire version, revoke Entitlement/key, catalog metadata, Product/Model và inventory/mapping giữ chức năng kiểm soát. Issuance/listing/policy API biểu thị `live_gateway_policy_enforced=false`. CLI `billing-recover` dừng trước khi mở pool. Migration, bootstrap/revoke và `source-*` không thay hợp đồng.

## 10. Background workers

`BillingService` và `PackageSelectionService` không có trong NestJS provider graph đang chạy. Không có timer recovery hoặc batch tự động. Các hàm recovery, lịch sử triển khai và fixture còn nguyên để đối chiếu sau khi có kế hoạch riêng.

## 11. Database permissions và migration

Áp cả hai grants script với owner sau 010 và khi các tiến trình cũ đã dừng trong lần chuyển đổi được duyệt. `gateway_runtime` chỉ giữ quyền đọc cần cho auth, migration version và lịch sử Usage theo Customer. `source_admin` giữ historical reads, session/access control, catalog metadata, mapping và inventory. Thu cả hai overload resolve, admission/claim/evidence/finalize/recover, publish/grant/activate/adjust và quyền INSERT tariff. `admit_request` cũ vẫn bị cấm. Hai role và PUBLIC không được dùng các hàm trên. Trigger và owner giữ khả năng kiểm toán theo schema cũ. Startup validator và SQL allowlist đồng bộ, không dùng owner connection trong ứng dụng. Quản lý ACL đủ cho phạm vi này nên không thêm migration 011.

## 12. Toàn vẹn lịch sử tài chính

Snapshot đối chiếu toàn bộ rows trong Ledger, reservation, evidence, resolution, attribution, usage, audit, balances, Plan Versions và migration history sau các thao tác bị từ chối. Fixture đại diện cho settled, unresolved, từng waived và stale pre-intent HELD. Deactivation không settle, release, waive hoặc xóa bất kỳ khoản nào. Khi triển khai thực tế, cần phương án riêng cho các nghĩa vụ chưa xử lý. Không kết nối môi trường persistent trong nhiệm vụ.

## 13. Phân loại test hồi quy

- KEEP tại repo hiện hành: billing-migration, billing-readiness-upgrade, billing-review-upgrade (lịch sử migration độc lập), catalog-migration (historical Ledger GET), config, database, gateway-startup, release, sanitize, sse.
- LEGACY hoặc hỗn hợp LEGACY/KEEP chạy toàn file tại snapshot nguyên bản: admin, admin-final-patch, billing-business, billing-evidence-readiness, billing-review, billing, catalog, final-patch, gateway, integration, mock-upstream, privileges, rate, sources, task13-final-patch. Những file hỗn hợp vẫn chứa assertion KEEP về admin/session, ownership, transport, inventory và rate limit. Chạy nguyên file ở snapshot bảo toàn cả fixture và assertion. Checkpoint hiện hành kiểm tra lại auth, ownership, transport và rate limit qua test transition.
- TRANSITION: maintenance HTTP, ACL, invariant lịch sử, worker/CLI, loopback transport và checksum được kiểm chứng bằng suite mới.
- FUTURE: Subscription access, quota upstream, package-specific Source, issuance/switching, auto replacement. Không có test baseline nào giả định tính năng tương lai.
- `test/billing-worker.cjs` và `test/helpers.cjs` là fixture của baseline. `test/neon-smoke.cjs` và `test/neon-real-e2e.cjs` thuộc verification remote trước đây, ngoài glob baseline, không chạy.

## 14. Transition tests

`test/maintenance.test.cjs` dùng NestJS thật, hai role giới hạn và PostgreSQL cô lập. Bao phủ 503 JSON/SSE/discovery, không forward và không tạo ledger/usage, auth guards và Customer isolation, chặn sáu Admin POST và CLI, thu ACL còn sót qua hai lần apply, giữ snapshot tài chính, DI không có worker, smoke maintenance và rate guard. Test loopback mở transport trực tiếp để kiểm tra SSE và redirect/no second POST. `test/gateway-startup.test.cjs` hiện hành vẫn xác nhận fail-closed khi quyền role sai. Kiểm thử nâng cấp lịch sử chạy qua migration gốc.

## 15. Kết quả xác minh

| Lệnh / kiểm tra | Kết quả |
| --- | --- |
| `npm run build` | PASS |
| `npm test` tại snapshot Task 1.4 | PASS 200/200, 189 leaf và 11 parent |
| `npm test` tại checkpoint maintenance | PASS 43/43, 41 leaf và 2 parent. 33 mục baseline tương thích và 10 mục transition. |
| `npm run test:integration` | PASS 10/10 transition, 9 leaf và 1 parent |
| `npm run check:secrets` | PASS trên 120 file ứng viên |
| `git diff --check` | PASS, gồm kiểm tra bổ sung file mới chưa tracked |
| `git status --short`, `git diff --stat`, `git ls-files --others --exclude-standard` | Đã kiểm tra. 19 file tracked sửa và 3 file mới. |
| SHA-256 migrations 001–010 | PASS, byte-for-byte khớp snapshot. Không có migration 011. |

Các lượt suite cuối đều có FAIL 0, CANCEL 0, SKIP 0. Lượt thử đầu gặp lỗi thứ tự bootstrap fixture và lượt focused kế tiếp dừng do NestJS coi việc lấy provider không đăng ký là lỗi khởi tạo. Đã sửa cách dựng fixture và chuyển assertion sang kiểm tra provider graph. Không bỏ assertion nghiệp vụ. Môi trường local dùng Node 24.22.0, npm 11.19.1, PostgreSQL nhúng 18.6 trên Windows.

## 16. File thay đổi

- Mới gồm `src/gateway/legacy-forwarding.ts`, `scripts/test-maintenance.cjs` và `test/maintenance.test.cjs`.
- Gateway, billing và Admin gồm `src/gateway/gateway.module.ts`, `src/billing/admin.ts`, `src/catalog/catalog.controller.ts`, `src/catalog/entitlements.ts`, `src/admin/admin.module.ts`, `src/admin/management.ts`, `src/admin/privileges.ts`, `src/cli.ts` và `src/config.ts`.
- Cấu hình và vận hành gồm `.env.example`, `deploy/runtime.env.example`, `deploy/least-privilege.sql`, `deploy/source-admin-privileges.sql`, `scripts/staging-smoke.cjs`, `scripts/verify-runtime.cjs`, `package.json` và `deploy/STAGING.md`.
- Tài liệu gồm `README.md` và `IMPLEMENTATION.md`. Không có file bị xóa.

## 17. Logic legacy còn tồn tại

Transport trong `src/gateway/legacy-forwarding.ts` được tách khỏi module phục vụ HTTP. `src/billing/billing.ts`, `contract.ts`, `src/catalog/selection.ts`, exact arithmetic, phần mutation legacy trong service và SQL lịch sử được giữ để review. Methods cũ không có route thực thi và role ứng dụng không có quyền cần để gọi mutation. Tắt alias cloud/real-provider của checkpoint hiện tại, giữ file kiểm thử lịch sử.

## 18. Dependency của Subscription

Milestone tiếp theo cần thiết kế quyền execution và model discovery dựa trên validity và adapter đã xác minh, Source dedicated theo Entitlement và quyền chuyển gói phù hợp với key policy. Cần xử lý ràng buộc schema Plan Version/Tariff/Credit và activation, phân biệt upstream allowance với lỗi thật, và tái sử dụng transport security kèm admission/dispatch fence thích hợp. Các thay đổi này chưa được triển khai.

## 19. Giới hạn và blocker

Sẵn sàng cho independent review về deactivation cục bộ. Gateway tạm ngưng thực thi AI và không có Subscription Authorization. Neon, staging, production, provider thật và deploy installer ở trạng thái NOT VERIFIED. Deployment cần phương án riêng được duyệt cho HELD và các record unresolved. Không commit, push, deploy hoặc bắt đầu Task 1.5.2.

## 20. Hồ sơ review

Gói `Shop_TNS_Task_1.5.1_Legacy_Deactivation_Review.zip` gồm mọi file thay đổi/mới và source, migration, test liên quan. `review/complete.diff` là diff đầy đủ từ checkpoint 1.4. Manifest ghi path, SHA-256, checkpoint và migration checksums. Validation summary chỉ chứa số liệu và trạng thái đã làm sạch. Đối chiếu ACL theo `src/admin/privileges.ts`, hai file `deploy/*-privilege*.sql`, và bằng chứng `test/maintenance.test.cjs` cùng `test/gateway-startup.test.cjs`. Không suy ra reviewer đã chấp nhận.

# Task 1.5.2 — Subscription & Product Catalog Refactor

## 1. Tổng quan kết quả

Admin có thể cấu hình Category, Product, Service Tier, Plan, publish Plan Version Subscription và cấp Entitlement độc lập ở trạng thái chờ. Gateway vẫn ở maintenance. Kết quả thuộc phạm vi kiểm thử cục bộ và chờ review độc lập.

## 2. Git checkpoint và baseline Task 1.5.1

HEAD sạch `3ee0f5cdf46cd53e1fb662c6aa4543188b9e3eb6` với subject `Legacy logic audit and safe deactivation`. Không có thay đổi staged, unstaged hay untracked trước patch. Đã chạy `git archive HEAD` ở `D:/Shop_TNS_Task_1.5.2_Baseline`, ngoài working tree, và ghi SHA-256 của source và migrations. `npm test` tại snapshot đạt 43/43 PASS, 41 leaf và 2 parent, FAIL 0, CANCEL 0, SKIP 0. Baseline Task 1.4 tại `2ffea73ff30c070d3c71f3d4241983a9ea150fca` có 200/200 PASS theo bằng chứng Task 1.5.1, không chạy lại trong nhiệm vụ này.

## 3. Quyết định nghiệp vụ Q1–Q8

| Quyết định | Cách triển khai hoặc ranh giới |
| --- | --- |
| Q1 | Thêm phân loại và cấu hình thương mại cho AI Agent API, không seed provider thực hoặc thêm fulfillment. |
| Q2 | Source riêng theo mỗi Entitlement vẫn thuộc Task 1.5.4. Ownership lịch sử cấp Customer giữ nguyên. |
| Q3 | Reference khác nhau tạo Entitlement độc lập. Chỉ grant chờ kích hoạt. |
| Q4 | Giữ nhiều TNS Key, Universal/Restricted, preference và auto-switch. Không tự cấp key khi grant. |
| Q5 | Mô tả upstream allowance/reset bằng metadata. Không có giới hạn thương mại mới hoặc switching tự động. |
| Q6 | Giữ thao tác Source thủ công hiện hữu. Chưa có health/failure classification hoặc auto replacement. |
| Q7 | Subscription chờ kích hoạt không có thời điểm bắt đầu/hết hạn. DB chặn activation sớm. |
| Q8 | Admin cấu hình Category, Product, Tier, thời hạn, XTR giá và model rights trên protocol đã hỗ trợ. |

## 4. Dependency audit và phương án tránh conflict

| Dependency | Actual checkpoint path | Decision / verification |
| --- | --- | --- |
| D01 | 006 plan_versions.credit_units positive; catalog_publish_plan called by inactive legacy service | Allow NULL only for SUBSCRIPTION; keep legacy positive and legacy owner fixtures; new publish path |
| D02 | 006 plan_version_models.tariff_id NOT NULL, composite financial FK and catalog rights INNER JOIN | Conditional kind+tariff check, version kind FK; preserve old financial FK and LEFT JOIN rights |
| D03 | EntitlementManagement derives EXHAUSTED from zero; 007 activate writes dates and a GRANT | Kind-aware reads suppress wallet fields; transition CHECK denies activation and nonzero balances; insert guards deny Ledger/reservation |
| D04–D05 | SourceAdminService and 007 coverage use Customer assignments; PackageSelectionService legacy DI already removed | Keep Source ownership, make coverage explicit legacy only, do not allocate or infer Subscription coverage |
| D06–D07 | Gateway maintenance module returns 503; legacy-forwarding and migrations 008–010 contain financial admission/evidence | Retain isolation and attribution history; no schema or DI for live subscription execution |
| D08 | application JSON bounds, API key and per-Customer rate guards, provider deadline/DNS/IP/TLS | Preserve exact technical boundaries |
| ACL / CLI | Task 1.5.1 deployment and startup allowlists restrict old functions; CLI manual provisioning and Source commands | New narrowly scoped functions, explicit new col/table ACL; no legacy execution/recovery; startup schema check |
| Test paths | test-maintenance runner, owner fixtures, 008/009/010 upgrade tests and mixed historical tests | Preserve legacy fixture defaults; pin baseline snapshot; adapt only active maintenance assertions whose contract changes; restore reusable security cases |

## 5. Database schema và ERD mới

```text
Category 1 ── * Product 1 ── * Service Tier
Product  1 ── * Product Model
Product + Service Tier + duration option ── Plan (SUBSCRIPTION)
Plan     1 ── * Plan Version (tier snapshot, XTR price)
Plan Version 1 ── * Plan Version Model * ── 1 Product Model
Customer 1 ── * Entitlement * ── 1 Plan Version
Customer 1 ── * API Key ── 0..1 Entitlement của cùng Customer
LEGACY_CREDIT Entitlement ── lịch sử Ledger/Reservation/Billing
```

Category nullable ở Product lịch sử. Tier thuộc một Product, có unique code theo Product. Các FK kép giữ Product/Tier, Plan/kind, Version/kind và Plan/Tier/duration. Composite FK preference theo Customer của API Key giữ nguyên. Không có bảng Subscription song song, Source allocation mới hoặc Billing Mode có thể chọn.

## 6. Migration 011 và bảo toàn lịch sử

`migrations/011_subscription_catalog.sql` chỉ thêm bảng, cột, constraints và các hàm/trigger. Thêm discriminator với default lịch sử để giữ giá trị hiện có và owner fixture cũ. Credit của Version lịch sử vẫn dương. Subscription Version yêu cầu Credit NULL. Tariff giữ bắt buộc cho quyền lịch sử và NULL cho quyền Subscription. Không đặt Category giả, chuyển loại bản ghi hay sửa financial rows.

## 7. Category, Product và Service Tier

`src/catalog/catalog.ts` dùng Admin transaction/audit hiện hữu. Category có code duy nhất và trạng thái ACTIVE/DISABLED. Product mới yêu cầu Category active. Product cũ tiếp tục đọc với category NULL. Service Tier có code/name cấu hình được, mô tả và requirements JSONB. `requiredCapabilities` lưu tối đa 32 nhãn phân biệt, dài tối đa 64 ký tự. `usageAllowanceRef` và `resetPolicyRef` là chuỗi mô tả tối đa 160 ký tự. Không chứa quota được thực thi hoặc tuyên bố upstream đã xác minh.

## 8. Subscription Plan và Version

`subscription_create_plan` giữ cố định Product, Tier, loại thương mại và duration. `subscription_publish_plan` kiểm tra Plan và Category/Product/Tier, dùng advisory lock hiện hữu và khóa hàng Plan. Hàm chụp Tier code, name, description và requirements, lưu giá XTR nguyên dạng BIGINT, tạo rights và đổi phiên bản đang publish trong một transaction. Unique index chỉ cho một published version. Audit lỗi rollback luôn phiên bản đã retire trong cùng transaction. Thay Tier hoặc duration tạo Plan khác.

## 9. Subscription Model Rights

Quyền model là tập 1–200 ID duy nhất, bắt buộc đúng Product, model active và protocol `OPENAI_RESPONSES`. Version/detail đọc rights qua LEFT JOIN tariff để giữ Subscription rights có tariff NULL. Trigger gốc bảo vệ quyền và terms đã publish.

## 10. Entitlement lifecycle và idempotency

`subscription_grant_pending` khóa Customer, kiểm tra reference theo Customer, so sánh version và reason đã chuẩn hóa, rồi cấp gói cùng Audit. Replay tương đương trả cùng bản ghi, kể cả phiên bản đã retire hoặc gói đã revoke. Replay mâu thuẫn trả 409. Subscription mới chỉ PENDING_ACTIVATION, ngày bắt đầu/kích hoạt/hết hạn NULL. Có thể revoke và không hồi phục từ REVOKED. API tách Credit với `credit_applicable=false`, wallet fields NULL và `source_allocation_status=NOT_IMPLEMENTED`. CHECK và trigger khóa mọi đường active/nonzero. `activate: true` trả 409 trước khi tạo grant, route activate trả 503.

## 11. Chính sách API Key

Policy vẫn dùng FK `(preferred_entitlement_id,client_id)`, công tác kiểm tra ownership trong HTTP và giữ cả Universal/Restricted. Issue và list giữ một lần lộ raw TNS key ở issuance, HMAC giữ nguyên. Không cấp key trong grant. Mọi response policy vẫn báo `live_gateway_policy_enforced=false`.

## 12. Admin REST API inventory

| HTTP | Đường dẫn dưới `/admin` | Hợp đồng |
| --- | --- | --- |
| POST/GET | `/categories` | Create/list |
| GET/PATCH | `/categories/:categoryId` | Detail, sửa metadata hoặc disable |
| POST/PATCH | `/products`, `/products/:productId` tương ứng | Category hợp lệ cho Product |
| POST/GET | `/products/:productId/service-tiers` | Create/list Tier |
| GET/PATCH | `/products/:productId/service-tiers/:tierId` | Đọc hoặc sửa Tier trong Product, disable bằng PATCH |
| POST/GET | `/products/:productId/plans` | Create Subscription Plan, list gồm lịch sử |
| GET/PATCH | `/plans/:planId` | Đọc/sửa metadata, giữ identity |
| POST/GET | `/plans/:planId/versions` | Publish Subscription và list rights |
| GET | `/plans/:planId/versions/:versionId` | Terms và rights đã chụp |
| POST | `/plans/:planId/versions/:versionId/retire` | Retire giữ nguyên purchased terms |
| POST/GET | `/customers/:customerId/entitlements` | Grant pending hoặc list sở hữu |
| GET | `/customers/:customerId/entitlements/:entitlementId` | Detail có commercial kind và allocation status |
| POST | `/customers/:customerId/entitlements/:entitlementId/revoke` | Revocation lưu lịch sử |
| POST | `/customers/:customerId/entitlements/:entitlementId/activate` | 503 |
| PATCH | `/customers/:customerId/api-keys/:apiKeyId/policy` | Same-Customer policy, vẫn maintenance |

Tariff POST, Credit adjustment và reconciliation resolve tiếp tục 503. GET lịch sử và security/inventory endpoints còn lại giữ hợp đồng.

## 13. Legacy financial isolation

Active roles không lấy lại EXECUTE của `catalog_*` tài chính, `billing_*` hoặc `admit_request`. Các trigger trên Ledger/Reservation từ chối Entitlement Subscription. Ràng buộc kind giữ version, rights và entitlement nhất quán. Request billing attribution vẫn gắn reservation cũ qua FK. Legacy owner fixture có thể tái dựng tài chính lịch sử với kind mặc định, nhưng không kích hoạt/cấp Credit cho Subscription.

## 14. ACL và startup

Hai grants scripts yêu cầu migration 011. Dùng danh sách cột tường minh trên bảng mở rộng, Category/Tier và chỉ các hàm mutation Subscription cần cho `source_admin`. Role Gateway giữ quyền đọc auth và usage, không có quyền bảng/hàm Subscription mới. SQL và `src/admin/privileges.ts` tiếp tục xác nhận PUBLIC, grant option, quyền hiệu lực, owner và `search_path`. NestJS startup test kết nối thật với quyền sai, grant option, PUBLIC và migration row thiếu, rồi xác nhận khôi phục đúng ACL.

## 15. Gateway maintenance

`GET /v1/models` và `POST /v1/responses` trả 503 với key hợp lệ. App không đăng ký BillingService, legacy execution hay worker recovery. Test lưu snapshot Usage, Ledger, reservation và evidence rồi xác nhận không thay đổi sau khi tạo gói và gọi Gateway. Mock upstream nhận 0 POST từ Gateway.

## 16. Automated tests và regression classification

`scripts/test-maintenance.cjs` kiểm kê toàn bộ file test. Suite active giữ parser/transport, configuration, startup, historical Ledger/migration phù hợp và maintenance. `test/billing-migration.test.cjs` giữ nguyên assertion so sánh `SELECT *` của Entitlement 007→008 tại snapshot 1.5.1, vì 011 thêm discriminator. Test populated 010→011 mới đối chiếu toàn bộ cột lịch sử và kiểm tra kind. Các 15 file lịch sử/hỗn hợp còn lại vẫn thuộc Task 1.4 snapshot. `test/maintenance.test.cjs` giữ kiểm tra 503/0 POST và đổi publish legacy sai DTO sang 400, grant legacy sang 409. Các assertion Subscription phiên bản/kind hợp lệ bổ sung ở file mới. Test startup giữ nguyên các ca cũ và thêm ca 011/ACL mới. Kiểm thử bảo mật được phục hồi qua session revoke, cross-Customer, audit rollback, Source exclusivity, credential ACL và preference FK. Các cuộc đua publish/replay đợi hai transaction thật trong `pg_stat_activity` rồi mới nhả lock.

## 17. Populated migration upgrade evidence

`test/subscription-migration.test.cjs` áp 001–010, seed settled, HELD chưa đối soát, waiver có resolution, evidence, Ledger, Audit, Plan Version, Entitlement và Key Restricted với preference cũ. Apply rồi rerun 011. So sánh cột lịch sử từng bảng theo PK, checksum/applied_at cũ, key association, và kiểm tra kind vẫn LEGACY_CREDIT, Category/Tier trống. Clean-migrate và restricted-role boot được kiểm chứng riêng.

## 18. Actual validation và SHA-256

| Lệnh | Exit | Tổng | Leaf | Parent | PASS | FAIL | CANCEL | SKIP |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `npm test` tại snapshot 1.5.1 | 0 | 43 | 41 | 2 | 43 | 0 | 0 | 0 |
| `npm test` hiện tại | 0 | 58 | 55 | 3 | 58 | 0 | 0 | 0 |
| `npm run test:integration` | 0 | 22 | 20 | 2 | 22 | 0 | 0 | 0 |
| `node --test --test-concurrency=1 test/subscription-catalog.test.cjs test/subscription-migration.test.cjs` | 0 | 12 | 11 | 1 | 12 | 0 | 0 | 0 |

`npm run build`, `npm run check:secrets`, `git diff --check`, `git status --short`, `git diff --stat` và `git ls-files --others --exclude-standard` đều exit 0. Đã kiểm tra whitespace của file mới. Lượt thử đầu bắt được lỗi delimiter trong phần kiểm tra migration của hai ACL scripts. Đã sửa delimiter và chạy lại suite. Những lượt cuối không có thất bại ngoài dự kiến. Node 24.22.0, npm 11.19.1, PostgreSQL nhúng 18.6, Windows 11 Pro 10.0.26200. Không chạy remote checks hay triển khai.

| Migration | SHA-256 |
| --- | --- |
| 001 | `b0e2fa94cc09122012c79ff05d07408b36bd5d1406ce6e37f5a4a808a8483ee2` |
| 002 | `76f1a37b96f175443b2de0e8b26a01de3dd03bcaa26fb392141bdd78bc19c463` |
| 003 | `bb96f1fe47b13333687696e9190a079b99298a2646918fcb3ed138131069a02a` |
| 004 | `139ef9b185cf91839459bfa300aabd4decefe0f47a63ddf9b9ecd43007c3967e` |
| 005 | `cb50076008f1e6f783a80e754a94a756f3061c0cf142045fd1a75472928274c3` |
| 006 | `4645fdaced0e74d48c310682fbb1ae0e790967134d46e1adb18c9f04eec18500` |
| 007 | `9b3b4a26de19a4e13a292e4d9d51203d0d4b75fde61738bfa095bbc9ab59ccc7` |
| 008 | `e34913c87f8e28b905c61c2a73af10db2fdde8294201bdc3735df065b8225fa8` |
| 009 | `fdf4154dc6a7e885f6e405a3db6f960fcae9b8d435a1f276ba0da11cf44b266d` |
| 010 | `a891ede6c2ff6bbb6a656945a0462a1fa58bf85a724e4beb5c4662760424edcf` |
| 011 | `dabeae13ece7756417b0558d162554c764eb7f4683f606bcb95b33b0e39cab61` |

001–010 khớp snapshot byte-for-byte. Migration mới 011 có checksum riêng.

## 19. Acceptance Criteria AC01–AC20

| Tiêu chí | Bằng chứng |
| --- | --- |
| AC01–AC03 | Snapshot 1.5.1 PASS, SHA-256 001–010 khớp, clean và populated migration |
| AC04–AC07 | Suite Subscription HTTP quản lý Category/Tier, publish untariffed, exact XTR, lock concurrency và snapshot immutable |
| AC08–AC11 | Upgrade giữ history, grant độc lập/replay/audit, NULL wallet, activation guard |
| AC12–AC16 | Same-Customer preference, ACL của role, guards tài chính và maintenance 503/0 POST, Source status NOT_IMPLEMENTED |
| AC17–AC18 | Session/Auth/Source/Audit/ACL regressions và các lệnh ở mục 18 |
| AC19–AC20 | Diff phạm vi Task 1.5.2, ZIP có manifest và sanitized evidence cho independent review |

## 20. Danh sách thay đổi

- File mới gồm `migrations/011_subscription_catalog.sql`, `test/subscription-catalog.test.cjs`, `test/subscription-migration.test.cjs`.
- Catalog/API gồm `src/catalog/catalog.ts`, `src/catalog/catalog.controller.ts`, `src/catalog/entitlements.ts`.
- ACL/startup gồm `deploy/least-privilege.sql`, `deploy/source-admin-privileges.sql`, `src/admin/privileges.ts`, `src/database/database.module.ts`.
- Suite và docs gồm `scripts/test-maintenance.cjs`, `test/gateway-startup.test.cjs`, `test/maintenance.test.cjs`, `README.md`, `IMPLEMENTATION.md`, `deploy/STAGING.md`. Không xóa file.

## 21. Sai khác so với thiết kế đề xuất

Dùng cùng tables và nullable category cho Products cũ. Version có `tier_snapshot` JSONB cố định, Plan giữ duration bắt buộc trùng ở publication. Giữ structural zero cho columns balance/reserved cũ và chỉ trả NULL cho Subscription. Model Rights chứa tariff NULL có thể đọc, historical fields giữ nguyên giá trị. Không thêm field marketing quota, mode selection hoặc activation API mới.

## 22. Giới hạn và technical backlog

Source compatibility trong tương lai cần đúng Product/Tier, chứng cứ model mapping và Agent capabilities, hạn Source, allowance/reset và identity allowance độc lập, Customer isolation, healthy/failure evidence, continuity và quyền thương mại. Activation, Source allocation, authorization live và xử lý khoản unresolved lịch sử cần review riêng. Neon, staging, production và upstream thật ở trạng thái NOT VERIFIED.

## 23. File review package

`Shop_TNS_Task_1.5.2_Subscription_Catalog_Review.zip` chứa các file tại mục 20 cùng migrations 001–010, source/test context, diff đầy đủ, dependency matrix, phân loại test, validation summary và manifest SHA-256 theo path. Các file review chính gồm migration 011, Catalog/Entitlement services, hai ACL script, startup validator và test mới.

## 24. Kết luận

Checkpoint sẵn sàng review độc lập về cấu hình thương mại và cấp gói chờ trên database cô lập. Gateway tiếp tục maintenance và không phát sinh Credit mới. Không commit, push, deploy hoặc bắt đầu Task 1.5.3. Quyền phê duyệt thuộc Project Owner.

# Task 1.5.2 — Final Patch F01

## 1. Nguyên nhân

Migration 011 kiểm tra Product Model khi publish. Hàm cấp Entitlement kiểm tra loại gói, trạng thái Customer và catalog, nhưng thiếu bước xác nhận Model Rights tại lúc cấp mới. Truy vấn tóm tắt Plan cũng bỏ qua trạng thái model, nên một phiên bản đã publish có thể tiếp tục hiện là đang mở bán sau khi một model bắt buộc bị tắt.

## 2. Tái hiện trước bản vá

Chạy lại `npm test` trên bản sao khớp với gói review Task 1.5.2 và ghi nhận 58/58 đạt (55 ca lá, 3 ca cha). Qua HTTP Admin có xác thực trên NestJS và PostgreSQL cục bộ, publish gói có hai model, cấp thành công một Entitlement, rồi tắt một model. POST cấp mới vẫn trả HTTP 201 thay vì HTTP 409. Ca tái hiện thoát mã 1 với chênh lệch này trước khi sửa phần triển khai.

## 3. Thay đổi

`migrations/012_subscription_commercial_eligibility.sql` bổ sung `subscription_models_available` và thay thân hàm `subscription_grant_pending`. `src/catalog/catalog.ts` dùng cùng hàm kiểm tra model cho Plan list và detail. `deploy/least-privilege.sql`, `deploy/source-admin-privileges.sql` và `src/admin/privileges.ts` đồng bộ checkpoint và ACL. Ba test file Subscription, migration và Gateway startup mở rộng hồi quy. README cập nhật hợp đồng API và thiết lập cục bộ qua 012.

## 4. Kiểm tra trong PostgreSQL

Cấp mới vẫn yêu cầu Subscription, Customer hoạt động, Category, Product, Service Tier và Plan hoạt động, cùng Plan Version hiện hành ở trạng thái PUBLISHED. Phiên bản phải có ít nhất một Model Right bất biến. Mỗi quyền phải thuộc đúng Product, tham chiếu model hoạt động và dùng giao thức `OPENAI_RESPONSES`. Hàm cấp trả SQLSTATE `23514` khi quy tắc model không được đáp ứng. API ánh xạ thành HTTP 409 (`Operation conflict`). Việc ghi Entitlement và Audit duy trì cùng giao dịch.

## 5. Ý nghĩa của current_version_id

Plan list và detail trả cùng UUID khi catalog đủ điều kiện mở bán, hoặc `null` nếu bất kỳ model bắt buộc nào không khả dụng. Điều kiện của Customer được kiểm tra khi cấp. Version GET vẫn đọc được điều khoản và model rights. Khi mọi model bắt buộc hoạt động trở lại, cùng phiên bản trở lại trạng thái có thể mở bán nếu các điều kiện catalog khác vẫn đáp ứng.

## 6. Quyền đã cấp

Thay đổi model chỉ tác động đến cấp mới. Entitlement đã cấp giữ nguyên trạng thái, mã tham chiếu, thời điểm hiệu lực và quyền model tại lúc publish. Migration 012 chỉ thay định nghĩa hàm và ACL. Phiên bản giữ trạng thái publish khi model bị tắt hoặc bật. Hồi quy so sánh Entitlement, quyền đã publish và lịch sử tài chính trước và sau các thao tác.

## 7. Replay và đồng thời

Replay tương đương theo Customer và mã tham chiếu trả lại Entitlement ban đầu trước khi kiểm tra điều kiện cấp mới. Version hoặc lý do khác với lần cấp gốc vẫn trả 409. Publish, cập nhật trạng thái model qua Admin và grant dùng chung advisory lock `725190133`. Grant giữ khóa trên Customer, Plan, Product/Category/Tier và các model theo thứ tự ID. Retire khóa cùng Plan. Grant đọc lại trạng thái model bằng câu lệnh riêng sau khi khóa hàng. Kiểm thử quan sát `pg_blocking_pids` để xác nhận thứ tự tắt trước (409), cấp trước (201, một Entitlement và một Audit), và đọc lại sau khi chờ một hàng model (409).

## 8. Migration và ACL

SHA-256 của 001–011 đối chiếu trước và sau đều khớp theo byte. Migration 011 giữ nguyên `dabeae13ece7756417b0558d162554c764eb7f4683f606bcb95b33b0e39cab61`. SHA-256 của 012 là `8063142b8e5b6f2e2251f60d43ed7022838739c4024f5e3e5a1d341393444376`. Hai grants scripts yêu cầu 011 và 012. Gateway startup kiểm tra cả hai bản ghi. Hàm kiểm tra model chạy với quyền caller và chỉ `source_admin` được cấp EXECUTE ở tầng ứng dụng. Hàm grant vẫn chạy SECURITY DEFINER với owner tin cậy và `search_path=pg_catalog,pg_temp`. PUBLIC không có EXECUTE. Test xác nhận role Admin gọi thẳng hàm grant cũng bị từ chối khi model bị tắt.

## 9. Hồi quy và nghiệm thu

| Phạm vi | Tổng | Ca lá | Ca cha | Đạt | Lỗi | Hủy | Bỏ qua |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Baseline Task 1.5.2 | 58 | 55 | 3 | 58 | 0 | 0 | 0 |
| `npm test` | 63 | 60 | 3 | 63 | 0 | 0 | 0 |
| `npm run test:integration` | 25 | 23 | 2 | 25 | 0 | 0 | 0 |
| Hai file Subscription, chạy tuần tự | 15 | 14 | 1 | 15 | 0 | 0 | 0 |

`npm run build`, `npm run check:secrets` và `git diff --check` đều đạt. So sánh tên test giữa baseline và bộ hiện hành xác nhận giữ cả 58 ca trước bản vá.

Clean install áp 001–012 và khởi động dưới role giới hạn. Nâng cấp 011→012 trên dữ liệu Subscription đã cấp với model bị tắt giữ nguyên quyền, Entitlement, Audit và dấu thời gian/checksum migration trước đó. Migration chạy lại không đổi lịch sử. Replay trả đúng ID cũ, cấp mới bị chặn đến khi model hoạt động trở lại. Test nâng cấp chứa dữ liệu Credit lịch sử vẫn đạt.

## 10. Giới hạn

Điều kiện mở bán chỉ dựa trên catalog cục bộ. Bước xác minh khả năng upstream, tồn kho Source và thực hiện Subscription vẫn thuộc phạm vi sau. Kiểm thử dùng PostgreSQL cục bộ và HTTP loopback với dữ liệu tổng hợp. Neon, staging, production và upstream thật nằm ngoài đợt nghiệm thu.

## 11. Gói review

`Shop_TNS_Task_1.5.2_Final_Patch_Review.zip` chứa các file của bản vá, migration 011 nguyên gốc và 012, ngữ cảnh Catalog/Entitlement, ACL và test. `review/manifest.json` liệt kê SHA-256 từng file trong ZIP trừ chính manifest. `review/migration-checksums.json` ghi checksum 001–012. `review/validation-summary.json` ghi kết quả đã lọc. `review/correction.diff` áp lên bản Task 1.5.2 đã review. `review/complete.diff` áp lên checkpoint Task 1.5.1 `3ee0f5c`. Không có commit, push hoặc deploy trong đợt này.

# Task 1.5.3 — Subscription Gateway Foundation

## 1. Tổng quan kết quả

Đã triển khai nền candidate Subscription chỉ đọc, transport JSON/SSE tách tài chính, observer Usage phi tài chính và hợp đồng outcome/monitoring. Gateway công khai tiếp tục maintenance sau xác thực. Chưa triển khai allocation, activation, admission, dispatch authority hoặc persistence Subscription thật. Không commit, push, deploy hay truy cập cloud/provider thật.

## 2. Git checkpoint và baseline

HEAD đã kiểm tra: `0152ec9709ee4f4c043b4f54c8b0f2b1f33e7dbc`, commit “Subscription & Product Catalog”, chứa Task 1.5.2 và Final Patch F01. Commit trước `3ee0f5cdf46cd53e1fb662c6aa4543188b9e3eb6` vô hiệu hóa legacy, không phải checkpoint 1.5.2. Trước đó `2ffea73` tích hợp Billing, `18ecfc1` thêm catalog/Credit, `8521eb9` thêm Admin, `3ddb6ee` thêm Source routing/security.

Trước sửa mã, staged/unstaged/untracked đều rỗng. Đã tạo snapshot bằng `git archive HEAD` tại `/tmp/shop-tns-153-baseline-zxIDvz`, ngoài working tree; chỉ dùng symlink đến dependencies đã cài, dist và PostgreSQL dữ liệu test riêng. `npm test` trên snapshot thoát 0: 63/63 đạt, 60 ca lá, 3 ca cha, không lỗi/hủy/bỏ qua. Baseline không bị thay đổi bởi mã triển khai.

## 3. Dependency audit

Ma trận đầy đủ ở `docs/subscription-gateway-dependency-audit.md`: phân loại REUSE, EXTRACT, ISOLATE và REPLACE_LATER. Legacy GatewayService → BillingService → Credit-dependent PackageSelectionService vẫn cô lập, không đăng ký HTTP. SSE đã bỏ import financial contract. Customer/Admin Usage lịch sử vẫn dựa trên request_billing, chưa sửa attribution hay nghĩa vụ tài chính.

## 4. Subscription authorization design

`SubscriptionAuthorization.candidates` nhận Identity phía server từ ApiKeyGuard, validate UUID/model và gọi `subscription_candidates`. SQL kiểm tra Customer/Key active, ownership, revoke/expiry, policy consistency, sở hữu preference; chỉ trả Subscription ACTIVE có activated_at=starts_at và starts_at <= database statement time < expires_at, chưa revoke, đúng immutable version/right và requested model/Product đang hoạt động. Không đọc Credit, Tariff, balance, reservation hoặc Source. Kết quả luôn có `executionAuthorized:false`. Không có endpoint candidate.

## 5. API Key policy behavior

Universal auto-switch được xét các Entitlement độc lập; Restricted và Universal khóa preference không fallback. Preference phải cùng Customer. Ordering: preferred, expiry, created_at, UUID. Không trộn allowance/thời hạn/quyền giữa các gói; không switch do quota, không affinity/retry.

## 6. Purchased rights versus sale availability

Purchased PUBLISHED/RETIRED version hợp lệ không phải luôn là current sale version. Category/Plan/Tier ngừng bán không tự revoke quyền cũ. Operational Product hoặc requested Model bị tắt có thể ngăn request với dịch vụ đó. Model khác trong cùng version bị tắt không làm mất quyền đối với model còn khả dụng. Candidate không gọi subscription_models_available. F01 new-grant eligibility/replay/concurrency được giữ nguyên và kiểm thử lại.

## 7. Database changes and ACL

Migration 013 chỉ thêm hai hàm SELECT: interval predicate owner-only và candidate STABLE SECURITY DEFINER. Owner phải trùng owner schema_migrations; search_path cố định pg_catalog,pg_temp, relations được qualify. PUBLIC không có EXECUTE. Gateway chỉ thêm EXECUTE candidate; Admin không được gọi candidate và cả hai không được gọi helper trực tiếp. Không thêm direct catalog/financial/credential SELECT, execution writes hay quyền tài chính.

Hai grants scripts yêu cầu 013, thu hồi/quy định exact ACL và kiểm tra effective privileges. Shared startup validator thêm checkpoint/hai hàm, tự áp dụng cho check-runtime, verify-runtime và configure-runtime. Actual Nest startup từ chối thiếu 013, thiếu EXECUTE candidate và PUBLIC leakage. Không sửa runtime preflight scripts vì chúng đã gọi validator dùng chung.

001–012 giữ nguyên byte so với HEAD. SHA-256 011: `dabeae13ece7756417b0558d162554c764eb7f4683f606bcb95b33b0e39cab61`; 012: `8063142b8e5b6f2e2251f60d43ed7022838739c4024f5e3e5a1d341393444376`. Gói review có checksum đủ 001–013. Clean migration qua 013, populated 012→013, migration/grants chạy lặp và giữ dữ liệu catalog/financial được kiểm tra trên PostgreSQL cục bộ.

## 8. Billing-independent transport architecture

`GatewayTransport` không có decorator/module/controller/production factory. Nó không import BillingService, legacy PackageSelectionService hay estimator/Tariff/recovery. DispatchAuthority và ExecutionMonitoring là interface, chưa có implementation production. Module graph test xác nhận transport và authorization service không được đăng ký. TypeScript structural type không phải runtime authorization; chỉ được tích hợp sau admission/claim có dedicated allocation trong Task 1.5.4.

## 9. JSON forwarding

Component dùng ProviderService thật, SourceCredentials mã hóa tổng hợp và UpstreamPolicy allowlist loopback tường minh. Giữ fields caller, map public→upstream model, normalize response model, redact cả JSON keys/values, generic upstream error. Giữ JSON bound 16 MiB, timeout/cancel và reject redirect. Không thêm default max_output_tokens, không giảm cap caller, không estimate/reserve. Tối đa một POST; lỗi provider hoặc monitoring không retry. Payload forwarding chưa phải verified native Agent/tool/state compatibility.

## 10. SSE streaming and cancellation

Sử dụng incremental SseObserver với UTF-8 decoder, CRLF/multiline/frame bounds, sanitization và backpressure. Thêm terminal outcome và finish kiểm tra partial tail; strict malformed-data mode chỉ dùng bởi transport mới, historical caller giữ permissive default. Frame terminal không phải đợi xử lý tài chính. Normal EOF thiếu terminal, partial tail hoặc conflicting terminal status không thành completed. Explicit failed/incomplete giữ phân loại. Timeout, client disconnect và abort khi chờ drain đều dừng; không tạo terminal success giả. Giới hạn Responses parser và công việc Agent 1.5.5 được ghi trong audit/design.

## 11. Non-financial Usage extraction

Ba helper protocol được chuyển nguyên implementation sang protocol/responses.ts, financial contract re-export tương thích, không nhân bản. UsageObservation chỉ giữ normalized token strings và uncertainty flags, không giữ raw Usage/content. Chỉ nhận exact safe nonnegative input integers; total nếu có phải hợp lệ và đúng BigInt sum. Total suy ra dùng BigInt. Equivalent observations không cộng đôi; conflict không last-wins; thiếu/invalid/incomplete giữ NULL. Không suy ra khoản phải trả từ bất định Usage.

## 12. Execution outcome contract

Hỗ trợ started/completed/failed/incomplete/cancelled/timeout. Started durable record chưa được viết trong checkpoint này. Metadata chỉ có request/execution ID, status, HTTP outcome, duration, safe enumerated reason và normalized Usage. HTTP 200 không đủ để completed. Monitoring sink test cô lập kiểm tra đúng allowlist fields; không có no-op persistence production. `monitoringDelivered:false` thể hiện sink lỗi, không giả thành ghi thành công và không gửi lại POST.

## 13. Deferred atomic admission and attribution

`docs/subscription-gateway-integration.md` là thiết kế, không phải chức năng đã triển khai. Đề xuất migration 014 có composite ownership FKs, immutable execution attribution, classification SUBSCRIPTION_NOT_APPLICABLE tách lịch sử, started record và claim/intent/finalization functions. Có thứ tự advisory/row locks, recheck clock_timestamp sau chờ, commit trước network, xử lý lost commit/admission/claim và recovery không resend. Không tuyên bố exactly-once upstream. Không thêm schema execution chưa thể enforce allocation.

## 14. Source Allocation integration contract

Allocation tương lai phải thuộc Customer/Entitlement/version/Product/Tier và dedicated allowance identity có chứng cứ xác minh, mapping tường minh, Source validity/availability và endpoint policy hiện hành. Hai credentials khác nhau chưa đủ chứng minh allowance độc lập. Customer-level coverage không thay thế được allocation. Activation chỉ bắt đầu validity khi dedicated compatible Source sẵn sàng. Các yêu cầu này chưa được kích hoạt trong mã production.

## 15. Maintenance verification

Actual Nest application + role giới hạn xác nhận POST responses JSON/SSE và GET models trả 503 sau auth; auth sai vẫn 401; zero upstream POST, không thêm api_requests/reservations/debits. Pending vẫn pending, activation và identity rewrite bị chặn. Customer/Admin historical Usage vẫn scoped, dữ liệu tài chính và attribution cũ không đổi. Không đăng ký legacy forwarding/Billing worker hay transport test bypass.

## 16. Regression test classification

Inventory và mapping đủ 60 yêu cầu ở `docs/subscription-gateway-test-inventory.md`. Giữ 63 baseline entries và thêm coverage; không xóa historical tests. Khôi phục nguyên bốn test phi tài chính đầu từ final-patch trong file transport-security riêng; assertions mixed-contract còn lại giữ tại historical snapshots. Migration test duy nhất đổi số latest 12→13, giữ nguyên checksum/history/replay assertions cũ.

Real PostgreSQL tests chứng minh negative authorization trên pending/revoked/legacy và ACL/activation guards. Positive future rules dùng chính SELECT của migration với JSON recordsets cô lập: không insert ACTIVE thật, không drop constraint/disable trigger. Positive live Subscription admission, dedicated allocation, durable writes/crash recovery thuộc Task 1.5.4; native Agent verification thuộc 1.5.5. Không đánh đồng fixture với real provider verification.

## 17. Actual validation results

Môi trường: Node v24.22.0, npm 11.19.1, TypeScript 7.0.2, embedded PostgreSQL 18.6, OpenSSL 3.0.13. Chỉ database cục bộ và loopback upstream tổng hợp.

| Lệnh / phạm vi | Exit | Tổng | Lá | Cha | Đạt | Lỗi | Hủy | Skip |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `npm test` trong snapshot HEAD | 0 | 63 | 60 | 3 | 63 | 0 | 0 | 0 |
| `npm run build` | 0 | — | — | — | — | — | — | — |
| `npm test` hiện tại | 0 | 125 | 118 | 7 | 125 | 0 | 0 | 0 |
| `npm run test:integration` | 0 | 86 | 80 | 6 | 86 | 0 | 0 | 0 |
| `node --test --test-concurrency=1 test/subscription-authorization.test.cjs` | 0 | 28 | 26 | 2 | 28 | 0 | 0 | 0 |
| `node --test --test-concurrency=1 test/protocol-usage.test.cjs test/gateway-transport.test.cjs test/transport-security.test.cjs` | 0 | 33 | 31 | 2 | 33 | 0 | 0 | 0 |
| `npm run check:secrets` | 0 | — | — | — | — | 0 | — | — |
| `git diff --check` | 0 | — | — | — | — | 0 | — | — |

Đã chạy `git status --short`, `git diff --stat`, `git ls-files --others --exclude-standard` và so sánh toàn bộ migration cũ với committed HEAD. Trong vòng phát triển, harness SQL fixture ban đầu thiếu bind tên tham số và alias output khi đưa function body ra standalone SELECT; đã sửa harness và thêm explicit aliases cho SELECT, sau đó focused/full/integration đều đạt như bảng. Không sửa hoặc làm yếu production activation để sửa test. Kết quả final không có failures/cancellations/skips.

## 18. Acceptance Criteria AC01–AC24 matrix

| AC | Bằng chứng triển khai/kiểm tra |
| --- | --- |
| AC01 | Full HEAD, clean status, snapshot ngoài tree và baseline 63 đạt |
| AC02 | Dependency matrix cùng phân loại và technical bounds audit |
| AC03 | 001–012 byte-for-byte và checksums trong review |
| AC04 | Candidate SQL không Credit/Tariff/estimate/reservation |
| AC05 | ApiKeyGuard server identity + SQL ownership/activity/revoke/expiry |
| AC06 | Universal/Restricted/locked và deterministic ordering fixtures |
| AC07 | Retired purchased version, chỉ requested operational model; F01 giữ nguyên |
| AC08 | Real pending/revoked/legacy negatives |
| AC09 | Unregistered GatewayTransport không BillingService |
| AC10 | protocol/responses.ts và compatible financial re-export |
| AC11 | JSON/SSE real loopback component tests, bounds/cancel/backpressure |
| AC12 | ProviderService/credentials/policy tái sử dụng; TLS/DNS/redirect/security tests |
| AC13 | Không injected output cap, caller cap giữ nguyên, không estimate |
| AC14 | Exact integer Usage, NULL unknown, duplicates/conflict/lifecycle tests |
| AC15 | Atomic admission/claim/attribution/recovery design chi tiết |
| AC16 | Không authority/persistence production; module graph không transport; candidate false |
| AC17 | 011 pending-only và identity guard giữ nguyên; DB/HTTP activation denial |
| AC18 | Actual authenticated endpoints 503, invalid auth 401, zero POST |
| AC19 | Populated upgrade snapshots và maintenance financial/history equality |
| AC20 | Hai grants scripts + effective validator + actual stale/excess startup rejection |
| AC21 | 63 baseline giữ lại, 4 historical security assertions restored, coverage inventory |
| AC22 | Build/full/integration/focused/secret/diff đạt |
| AC23 | Không allocation/activation/live admission/Agent work hoặc worker mới |
| AC24 | Review ZIP đầy đủ paths, diff/manifest/checksums/validation/checkpoint, integrity verified |

Đây là tự kiểm tra của người triển khai, không phải independent Reviewer acceptance hay phê duyệt Project Owner.

## 19. Changed, new and deleted files

Changed: README.md; IMPLEMENTATION.md; deploy/STAGING.md; deploy/least-privilege.sql; deploy/source-admin-privileges.sql; scripts/test-maintenance.cjs; src/admin/privileges.ts; src/billing/contract.ts; src/gateway/sse.ts; test/gateway-startup.test.cjs; test/maintenance.test.cjs; test/subscription-migration.test.cjs.

New: migrations/013_subscription_gateway_foundation.sql; src/catalog/subscription-authorization.ts; src/gateway/transport.ts; src/gateway/execution.ts; src/protocol/responses.ts; src/protocol/usage.ts; test/subscription-authorization.test.cjs; test/gateway-transport.test.cjs; test/protocol-usage.test.cjs; test/transport-security.test.cjs; docs/subscription-gateway-dependency-audit.md; docs/subscription-gateway-integration.md; docs/subscription-gateway-test-inventory.md.

Không xóa file. Review metadata được đóng vào ZIP dưới review/, không thêm runtime artifacts vào repository.

## 20. Implementation decisions and deviations

Dùng additive 013 với helper interval dùng chung thay vì direct catalog SELECT grants. Positive fixtures tái sử dụng nguyên SELECT production trên relational recordsets thay vì viết selector TypeScript song song. Authorization service và transport đều chưa đăng ký, giảm nguy cơ nối nhầm trước Task 1.5.4. Không sửa package.json vì runner hiện có đủ khả năng phân loại và chạy các file mới. Runtime preflight kế thừa validator dùng chung. Strict malformed SSE là opt-in cho transport mới, không thay permissive historical caller mặc định.

## 21. Remaining limitations

Dedicated ownership/allowance compatibility, activation, actual live candidate positives, durable admission/claim/Usage/recovery và discovery chưa triển khai. Monitoring lỗi chỉ được trả về rõ ràng tại component; persistence/recovery thật thuộc Task 1.5.4. Full Agent/tools/state/provider extensions chưa được xác minh; giới hạn rate/body/time/16 MiB JSON/2 MiB SSE vẫn là safeguards kỹ thuật hiện hữu, chưa chứng minh phù hợp mọi Agent workload. Không gọi real provider, Neon, staging hay production. Không tuyên bố exactly-once execution hoặc reviewer acceptance.

## 22. Review archive information

Tệp `Shop_TNS_Task_1.5.3_Gateway_Foundation_Review.zip` tại repository root giữ relative paths của toàn bộ changed/new files cùng context source/security, migrations 001–013, hai grants, validator, package/test configuration, tests active và historical, README/IMPLEMENTATION và ba tài liệu thiết kế/audit/inventory.

`review/complete.diff` là full patch áp lên committed 1.5.2 HEAD (bao gồm untracked files mới); `review/manifest.json` ghi SHA-256 mọi member trừ chính manifest; `review/migration-checksums.json` ghi đủ migrations; `review/checkpoint.json` ghi baseline Git identity/hash, không chứa credentials; `review/validation-summary.json` và logs final đã lọc ghi kết quả thực tế. `review/archive-verification.json` ghi diff application/reconstruction so sánh bytes. ZIP được kiểm CRC, manifest/member hashes và tái dựng changed/new files từ baseline bằng diff. SHA-256 ZIP và actual member count báo ở kết quả bàn giao, tránh self-referential archive hash. Không chứa real secrets, env secrets, dumps, node_modules, .git, dist hoặc customer content.

Dừng ở Task 1.5.3 sau validation và review package; chờ independent static review và Project Owner approval trước milestone tiếp theo.

# Task 1.5.3 — Final Patch F01–F02

## 1. Nguyên nhân F01 và F02

F01: parser cũ chỉ dựng lại data khi JSON.stringify(parsed) khác JSON.stringify(sanitized). JSON.parse có thể bỏ giá trị trước của duplicate property, nên hai object bằng nhau không chứng minh raw JSON an toàn. Credential tổng hợp được encode trong giá trị đã bị bỏ vẫn có thể đi xuống client; replace literal cuối không xóa được biểu diễn đó.

F02: parser cũ nhận terminal theo JSON type hoặc event header mà không bắt buộc response envelope, không đối chiếu header/type, nested status và object discriminator. Vì vậy response.completed thiếu response, nested status failed hoặc event header failed vẫn có thể thành completed; Usage có số hợp lệ trong envelope mâu thuẫn còn bị coi là authoritative.

## 2. Checkpoint và tái hiện trước sửa

HEAD giữ nguyên `0152ec9709ee4f4c043b4f54c8b0f2b1f33e7dbc`. Trước sửa đã so sánh working tree Task 1.5.3 với original review ZIP: đủ 150 manifest checksums khớp, mọi source/context member hiện tại khớp bytes. Archive gốc giữ SHA-256 `e17f5a82bf067b6fcd5f14e2bf946ce0cc6c62da49b4b9bd7bf5fa2889350f7f`. Snapshot ngoài repository tại `/tmp/shop-tns-153-prepatch-cpz16mzz` giữ toàn bộ source review trước vá, dependencies chỉ liên kết tới node_modules đã cài; dist và dữ liệu PostgreSQL test riêng.

`npm test` trong snapshot thoát 0: **125/125**, 118 lá, 7 cha, không lỗi/hủy/bỏ qua, duration 212511.034104 ms. Không ghi đè, revert, stash hay commit các thay đổi Task 1.5.3 đang có.

Harness `/tmp/shop-tns-153-patch-reproduction.cjs` gọi parser và GatewayTransport thật với provider/authority/sink tổng hợp cô lập. Chạy bằng `TNS_TEST_ROOT=/tmp/shop-tns-153-prepatch-cpz16mzz node --test /tmp/shop-tns-153-patch-reproduction.cjs` thoát **1**, **0/8 đạt, 8/8 lỗi kỳ vọng**, 8 lá, 0 cha, không hủy/bỏ qua. Đây là regression assertions cố tình thất bại trên mã lỗi, không phải lỗi baseline.

| Scenario trước sửa | Parser | GatewayTransport | Usage transport |
| --- | --- | --- | --- |
| F01 duplicate delta: giá trị đầu chứa Unicode-escaped credential, giá trị cuối safe | Raw encoded credential còn trong output | Credential lọt downstream, đúng 1 request attempt | incomplete/NULL do không có terminal |
| F02 response.completed thiếu response | complete=true | completed, đúng 1 attempt | missing/NULL |
| F02 completed + response.status=failed | complete=true | completed, đúng 1 attempt | valid, input=3/output=2/total=5 |
| F02 header response.failed + JSON type response.completed | complete=true | completed, đúng 1 attempt | valid, input=3/output=2/total=5 |

Observation harness riêng ghi các boolean, outcome và token counts thực đo, không ghi raw credential. Harness và before/after observations được đóng dưới review/ để chạy lại với TNS_TEST_ROOT tương ứng.

## 3. Bản sửa và vị trí source

`src/gateway/sse.ts`: tách strict frame processing, canonical JSON serialization, xử lý metadata an toàn, terminal validation trước forwarding/observation, chặn status conflict giữa các frame, và clear completion/Usage khi strict parsing hoặc trailing lifecycle lỗi. Nhánh permissive historical vẫn giữ behavior cũ.

`src/protocol/responses.ts`: thêm helper phi tài chính `classifySseTerminal` và các type liên quan. Ba helper cũ giữ nguyên. Không sửa ProviderService, UpstreamPolicy, sanitizeJson, GatewayTransport orchestration, SQL hay privilege boundary: transport hiện hữu nhận kết quả strict parser đã được sửa và dùng failure path sẵn có.

## 4. Strict SSE sanitization

Mọi JSON data hợp lệ đều được dựng từ parsed value đã sanitize; không có nhánh forward raw JSON vì object sau parse không đổi. Thực hiện sanitize keys/values, normalize public model được hỗ trợ, rồi sanitize lại để model normalization không đưa credential trở lại.

Giữ thứ tự frame và incremental streaming. CRLF và multiline JSON được canonicalize thành LF và một data line. Metadata hỗ trợ event/id/retry số được dựng lại theo last-value semantics; một lớp JSON escape trong metadata được decode trước redaction và kiểm tra event identity. Metadata có decoded control characters bị bỏ. Comments và unknown fields bị bỏ; comment-only frame trở thành heartbeat rỗng. Đây là normalization có chủ ý trong strict mode, không cam kết raw-byte identity. Legacy mode không bị áp normalization này.

Không buffer toàn bộ response, không thay frame bound 2 MiB, JSON bound 16 MiB, cancellation/backpressure, timeout, credential encryption, DNS pinning/TLS/redirect policy hoặc số lần gửi POST.

## 5. Terminal authority contract

Recognized response.completed/failed/incomplete bắt buộc có response object không phải array/null. Nếu cả event header và JSON type có mặt, chúng phải thống nhất. response.status nếu có phải đúng status terminal; response.object nếu có phải là response. Các field nested này vẫn optional; envelope tương thích chỉ có response và Usage được chấp nhận, gồm trường hợp identity chỉ có event header.

Envelope thiếu/mâu thuẫn bị reject trước khi frame hoặc Usage được chấp nhận. Status terminal khác nhau giữa các frame, kể cả ở các chunk khác nhau, bị reject; không gửi completion mâu thuẫn đã biết. Generic error là operational failure riêng, không cung cấp authoritative response Usage. Valid failed/incomplete vẫn giữ outcome tương ứng và payload lỗi được generic hóa như hợp đồng hiện có.

## 6. Usage uncertainty

Transport nhận parser exception và kết thúc incomplete với lifecycle chưa hoàn tất; token counts NULL, không false completed hay lấy số hợp lệ từ invalid envelope. Duplicate valid observations không cộng đôi. Conflicting valid Usage ở các chunk riêng vẫn state conflicting/NULL, không last-wins. Timeout/cancel sau một terminal nhưng trước EOF vẫn timeout/cancelled và Usage incomplete/NULL. Clean EOF thiếu terminal và partial trailing frame không tạo authority.

Một frame hợp lệ đã gửi trước khi nhận mâu thuẫn sau đó không thể thu hồi. Bản vá dừng frame mâu thuẫn tiếp theo và giữ monitoring conservative; không buffer cả stream để trì hoãn mọi completion, không synthesize success và không retry POST.

## 7. Bảo toàn historical compatibility và release boundary

125 active entries trước vá và các meaningful assertions được giữ. Historical parser tiếp tục byte-preserving permissive behavior cho các fixture cũ. Các test financial/mixed historical không sửa/xóa. Chỉ loại blank line thừa EOF ở test/transport-security.test.cjs theo yêu cầu reviewer.

Candidate rules, Key policy/ordering, purchased rights/new-sale distinction, F01 grant/replay, pending-only activation, financial history, Source ownership, migration và DB ACL giữ nguyên. Không đăng ký transport/authorization vào production graph, không thêm authority hoặc monitoring persistence. Actual Gateway vẫn 503 sau auth, auth sai bị từ chối, zero public upstream POST và không phát sinh execution/Credit. Không bắt đầu Task 1.5.4.

## 8. Regression assertions mới

- Parser: duplicate/discarded encoded credential, canonical JSON ngay khi semantic data không đổi, escaped keys/values, sanitize sau model mapping, metadata an toàn và event identity, UTF-8/CRLF/multiline fragmented, required envelope/status/header/object, optional compatibility, generic errors không có Usage, duplicate/status conflict, malformed/oversized/partial tail.
- GatewayTransport qua ProviderService thật và loopback synthetic upstream: output frames và metadata monitoring cho F01/F02, exactly one attempted POST khi dispatch, valid completed/failed/incomplete, generic error, status/Usage conflicts gated qua hai chunk, timeout/cancel sau terminal trước EOF.
- Protocol/Usage: classifier authority tách numeric validation, invalid envelope không trả Usage, optional fields, generic error và incomplete lifecycle sau một valid observation.

Focused suite gồm gateway-transport, sse, sanitize, protocol-usage và transport-security. Không thêm public test route hoặc weakening security để tạo fixture.

## 9. Validation results

Môi trường: Node v24.22.0; npm 11.19.1; TypeScript 7.0.2; embedded PostgreSQL 18.6; OpenSSL 3.0.13. Chỉ loopback synthetic providers và PostgreSQL cục bộ. Các npm test command đã hoàn tất và ghi nhận exit thực tế.

| Command/phạm vi | Exit | Tổng | Lá | Cha | Đạt | Lỗi | Hủy | Skip |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `npm test` tại pre-patch snapshot | 0 | 125 | 118 | 7 | 125 | 0 | 0 | 0 |
| `node --test /tmp/shop-tns-153-patch-reproduction.cjs`, TNS_TEST_ROOT trỏ snapshot | 1 | 8 | 8 | 0 | 0 | 8 kỳ vọng | 0 | 0 |
| Cùng reproduction command, TNS_TEST_ROOT trỏ working tree sau sửa | 0 | 8 | 8 | 0 | 8 | 0 | 0 | 0 |
| `npm run build` | 0 | — | — | — | — | — | — | — |
| `npm test` sau sửa | 0 | 165 | 156 | 9 | 165 | 0 | 0 | 0 |
| `npm run test:integration` sau sửa | 0 | 105 | 98 | 7 | 105 | 0 | 0 | 0 |
| Focused parser/transport/protocol/security command dưới đây | 0 | 78 | 74 | 4 | 78 | 0 | 0 | 0 |
| `npm run check:secrets` | 0 | — | — | — | — | 0 | — | — |
| `git diff --check` | 0 | — | — | — | — | 0 | — | — |
| `git diff --no-index --check -- /dev/null <mỗi file untracked>` | 1 (diff tồn tại) | — | — | — | — | 0 | — | — |

Focused command chính xác: `node --test --test-concurrency=1 test/gateway-transport.test.cjs test/sse.test.cjs test/sanitize.test.cjs test/protocol-usage.test.cjs test/transport-security.test.cjs`.

Full suite duration 242850.469443 ms; integration 109572.429264 ms; focused 3564.808359 ms. Không có post-fix failure, cancellation hoặc skip. Archive chứa inventory baseline/final để xác minh đủ 125 entries cũ còn trong 165 entries cuối; 40 entries mới gồm 38 lá và 2 cha. Với untracked files, git diff --no-index trả 1 vì nội dung khác /dev/null; stdout/stderr đều rỗng, không có whitespace warning. Harness kiểm tra exit thuộc {0,1} và không có diagnostic thoát 0. Kiểm tra cả tracked/untracked whitespace và hai diff application paths; test/transport-security.test.cjs không còn blank line thừa EOF.

## 10. Migration checksum verification

Đối chiếu bytes và SHA-256 của toàn bộ 001–013 trước/sau: **13/13 khớp**, không sửa hoặc thêm migration. Migration 013 giữ `5c8e9c14502d68623f8ffb9fa185597859d2c2978928671b0e45d82602172c24`; 011 giữ `dabeae13ece7756417b0558d162554c764eb7f4683f606bcb95b33b0e39cab61`; 012 giữ `8063142b8e5b6f2e2251f60d43ed7022838739c4024f5e3e5a1d341393444376`. File review/migration-checksums.json ghi đủ before và after cho cả 13 file. Hai grants scripts và startup validator khớp nguyên bản reviewed Task 1.5.3.

## 11. Giới hạn và unexpected changes

Bảo vệ áp dụng cho reviewed Responses JSON/SSE contract, parsed JSON keys/values, duplicate/discarded raw content và lớp JSON escapes được hỗ trợ trong metadata. Không tuyên bố chống mọi semantic exfiltration hoặc encoding riêng/đa lớp chưa biết của provider. Full native Agent protocol vẫn thuộc Task 1.5.5. Strict canonicalization thay raw bytes, bỏ comment/unknown metadata như mô tả; valid event identity/order/incremental behavior vẫn được kiểm tra. Không có unexpected change ngoài phạm vi F01/F02, tài liệu/test liên quan và whitespace cleanup. Không có provider thật/paid, Neon/staging/production, commit/push/deploy.

## 12. Changed-file inventory so với reviewed Task 1.5.3

Source: src/gateway/sse.ts, src/protocol/responses.ts.

Tests: test/sse.test.cjs, test/gateway-transport.test.cjs, test/protocol-usage.test.cjs, test/transport-security.test.cjs (chỉ EOF cleanup).

Docs: README.md, IMPLEMENTATION.md, docs/subscription-gateway-integration.md, docs/subscription-gateway-test-inventory.md.

Tổng 10 changed files, không có source file mới hoặc file bị xóa trong correction. Các thay đổi chưa commit từ milestone 1.5.3 trước đó được bảo toàn.

## 13. Review archive details

`Shop_TNS_Task_1.5.3_Final_Patch_Review.zip` tại repository root chứa changed files và unchanged authorization/provider/security context, migrations 001–013, hai grants/validator, package/runner, relevant active/historical tests và tài liệu. Gói Foundation review trước đó vẫn giữ nguyên.

`review/correction.diff` áp lên working tree Task 1.5.3 đã review; `review/complete.diff` áp lên committed 1.5.2 HEAD. Review metadata gồm original archive SHA/manifest identity, file manifest SHA-256, migration before/after checksums, sanitized baseline/final logs, reproduction harness/observations và baseline/final test inventories. Hai đường áp diff được kiểm tra và tái dựng đúng bytes mọi source/context member; CRC/member hashes và archive secret scan cũng được xác minh.

Archive không chứa real secrets/credentials, customer content, env secrets, dumps, node_modules, .git hoặc dist/build artifacts. ZIP SHA-256 và actual member count báo riêng ở bàn giao để tránh self-reference. Đây là báo cáo triển khai và tự kiểm tra; không tuyên bố independent reviewer acceptance. Dừng ở bản vá F01–F02, chờ independent review và Project Owner approval.

# Task 1.5.4A — Business Blueprint & Dependency Audit

## 1. Phạm vi và kết quả

**Chỉ audit/thiết kế; không triển khai business flow mới.** Đã tạo năm tài liệu tiếng Việt: approved business blueprint, actual legacy dependency audit, technical design/ERD/API, staged roadmap và future regression plan. Source ứng dụng, migrations, grants/privilege validator, runtime config và automated tests giữ nguyên. Không tạo migration 014, Order/payment/hold/allocation, không activation hoặc public Gateway execution mới.

## 2. Git checkpoint và baseline

HEAD thực tế: `c934c4246284fd590a1133162cb7a231829eb3fe`, commit “Subscription Gateway Foundation”, 27/11/2026 15:54:20 +0700; parent là `0152ec9709ee4f4c043b4f54c8b0f2b1f33e7dbc`. HEAD đã chứa Task 1.5.3 và Final Patch F01–F02. Đối chiếu original Final Patch review ZIP: 157 manifest entries khớp, source/context member khớp bytes. Ban đầu staged/unstaged/untracked đều sạch. Không dùng hash 1.5.2 làm current HEAD, không commit/stash/revert gì trong audit.

Đã tạo baseline snapshot ngoài repository bằng git archive tại `/tmp/shop-tns-154a-baseline-w9uy4qkf`, node_modules chỉ symlink, dist và PostgreSQL test data riêng. `npm test` tại snapshot exit 0: **165/165**, **156 ca lá, 9 ca cha**, failed/cancelled/skipped đều 0; duration **209362.358835 ms**. Suite bao gồm build và actual Nest/role/maintenance/security/history/Subscription/SSE tests. Node **v24.22.0**, npm **11.19.1**, TypeScript **7.0.2**, embedded PostgreSQL **18.6**. Không sửa hoặc chữa test baseline, không tuyên bố đã test functionality tương lai.

## 3. Approved R01–R13 và các yêu cầu bị thay thế

Authority mới là yêu cầu Project Owner trong Task 1.5.4A; ghi đầy đủ ở `docs/task-1.5.4-approved-business-blueprint.md`:

- R01–R03: stock suy ra từ distinct independent allowance units, số hiển thị tham khảo, PostgreSQL checkout revalidation/claim; giữ Source trước payment request, TTL mặc định 10 phút cấu hình được, release theo payment state an toàn.
- R04–R06: verified payment tự fulfill/activate, không purchased-but-inactive thông thường hoặc Customer activation; starts_at đúng verified payment success time, expires_at cộng immutable duration; mỗi purchase có Restricted Key mặc định đúng Entitlement, vẫn additional Universal Keys.
- R07–R09: dedicated compatible Source/allowance cho từng Entitlement; khác credential không chứng minh khác allowance; MANUAL→EXTERNAL_PURCHASED→shortest sufficient validity→Admin priority→stable ID sau compatibility; bảo toàn Product/Tier/all Model Rights/capabilities đã mua.
- R10–R13: không mandatory Credit/Shop commercial quotas/caps/charges; tôn trọng upstream quota/reset, không quota replacement/retry; không auto cross-Customer restock; late/duplicate/payment/fulfillment failures thành obligation/review, không steal/cấp trùng/thu lại do local failure.

Bị thay thế: new Admin pending grant không payment/Order; delayed/manual activation cho gói mới; starts_at theo activation/fulfillment clock; default purchase Key Universal; Customer-wide Source coverage làm entitlement authority. Lịch sử và các quyết định security/no retries/immutable rights vẫn giữ. Tài liệu integration 1.5.3 trước đó được giữ nguyên làm lịch sử; phần conflict được ghi rõ là superseded, không âm thầm đổi history.

## 4. Dependency findings và deactivation recommendation

Ma trận D01–D11 có exact source/SQL ranges, current callability, R rules, target/action, milestone, ACL changes, regression, severity và checkpoint recommendation trong `docs/task-1.5.4-legacy-dependency-audit.md`.

D01: Admin grant HTTP → EntitlementManagement.grant → subscription_grant_pending vẫn live và source_admin có SQL EXECUTE; không Order/reservation/payment. D02: activation HTTP/legacy financial SQL đã denied cho app roles, cần giữ. D03: pending-only/identity guard cùng equality activated_at=starts_at ở 006/013 cần thay có điều kiện khi thực hiện D, không nới tại A. D04: fixtures có historical pending; không kiểm production, không auto activate/delete/reinterpret.

D05/D06: Source import/assign/replace/end/disable và mapping có HTTP/CLI/direct SQL entry points; grants direct INSERT/UPDATE có thể bỏ qua service checks/audit, chưa biết allowance/claim. Customer coverage không bảo đảm dedicated package. Không có credential/validity update HTTP/CLI hiện tại; expiresAt chỉ tại import, app roles không được UPDATE các secret/date fields. D07: current_version_id là catalog F01 sale eligibility, không stock/readiness. D08: CSPRNG/HMAC tốt nhưng default issue hiện Universal, hash không recover raw, policy writes cần guard cho future default package key. D11 ghi rõ catalog_revoke/Key/Customer mutations chưa có global-order fencing và phải giữ security revoke khi thay wrapper. D09/D10: candidate/transport an toàn trong current maintenance boundary nhưng thiếu dedicated admission, durable authority/attribution/Usage.

**Khuyến nghị A.1 checkpoint độc lập trước B**: đóng new pending commercial grant, legacy Source import/assign/import-and-assign/replace/end/mapping mutations cả HTTP/service/CLI/SQL; revoke corresponding direct grants/EXECUTE; giữ historical reads và security disable qua disable-only protected function. Không chỉ tắt Controller. Không triển khai deactivation trong A. Catalog/key/security controls còn cần coordinated protected writes khi C/D/E thực hiện.

## 5. Schema và transaction đề xuất

`docs/task-1.5.4-technical-design.md` mô tả upstream account, canonical independent counter scope, credential/Source aliases, verified capability profiles/evidence, claim/reservation/Order/payment provenance, allocation/fulfillment/default key delivery và non-financial execution. ERD và bảng cho từng object ghi PK/FK/composite ownership/unique/state/immutability/index/permissions/migration strategy. Không tạo duplicate Customer/catalog/Key systems và không dựa fingerprint/label làm proof.

Authority inventory đề xuất là **một bảng inventory_claims chung**, row claim ID bất biến và partial UNIQUE allowance unit phủ RESERVED/ALLOCATED/QUARANTINED. Reserve→allocate cập nhật cùng row; historical claim IDs không bị đổi khi release/reserve mới, nên FKs cũ không gãy. Deferred guards hai phía buộc reservation/allocation active khớp claim state/owner. Stock AVAILABLE được suy ra, không manual counter. Có ví dụ Plan 7/14/30 ngày chung pool và lý do không cộng stock counts.

Hold expiry là local deadline, không proof unpaid. Payment unknown giữ blocking claim hoặc quarantine tới trusted reconciliation/finality; không tự restock sau 10 phút. Fulfillment payment fact unique và verified tồn tại riêng để local rollback không xóa nghĩa vụ; transaction cấp đúng một allocation/ACTIVE Entitlement/Restricted default key/audit. Callback trễ dùng payment timestamp thật, actual activated_at/fulfilled_at ghi riêng; cập nhật equality/predicate 006/011/013 trong future additive migration D với provenance và historical branches, không giả dates để tương thích.

Keys chỉ có hash trong DB. Post-commit one-time disclosure khi có authenticated Customer receiver; asynchronous/lost delivery dùng delivery metadata và explicit reauth controlled rotation, không đọc lại hash/plaintext hoặc tạo thêm gói/thu tiền. Channel/policy chi tiết cần review Q05. Payment, commit và delivery là ba failure domains, không hứa exactly-once xuyên hệ thống.

## 6. API, security và concurrency

API inventory trong technical design: Admin identity/evidence/profile review; read-only stock; authenticated scoped checkout/Order/cancel; internal synthetic payment verification/fulfillment; safe credential disclosure/reissue; future protected admission/discovery/Usage. Không có Customer standalone activation, paid flag/timestamp từ body hoặc raw key trong callback/audit/outbox.

MVP đề xuất global advisory lock 725190133 trước row locks, sau đó total order Customer→Order/payment→catalog→allowance/claim/reservation→Source/evidence/mapping/assignment→Entitlement/allocation→Key/delivery→execution/audit. Tất cả mutations phải cùng protocol; revalidate clock_timestamp và revision sau lock waits; không DB transaction trong external payment/AI/delivery calls. Serialization này là invariant kỹ thuật, không commercial concurrency quota. Claim committed single-use trước credential access/POST; uncertain response không resend. History reads, encryption, DNS/IP/TLS/allowlist, F01/F02 SSE và no financial mutations production được giữ.

## 7. Quyết định còn cần review/approval và roadmap

R01–R13 đã duyệt, không yêu cầu duyệt lại. Q01–Q08 ở blueprint gồm provider/evidence/canonical independence; freshness/safety/finality; timestamp authority/skew; late payments/refund/compensation/SLA; key delivery/rotation; same-Customer reuse và alias merge; Source operational loss; checkout auth/retention. Default unknown fail closed hoặc obligation/review, không tự quyết refund/reuse/quota.

Roadmap: A.1 deactivation → B Source Identity/Compatibility → C Dynamic Inventory/Reservation/Order tối thiểu → D Dedicated Allocation/Verified Synthetic Payment/Immediate Fulfillment → E Admission/Dispatch → F Usage/Gateway synthetic integration → G E2E acceptance. Mỗi milestone có dependencies, expected files/migrations/API/ACL/tests/release gate trong `docs/task-1.5.4-implementation-roadmap.md`. Migrations 014–019 là numbering đề xuất, **không tạo tại A**. Native Agent/state/conversation 1.5.5, Source Health/replacement 1.5.6.

## 8. Validation đã thực hiện và planned regression

| Command/check thực tế | Exit / kết quả |
| --- | --- |
| git rev-parse HEAD, git log, git status --porcelain=v1 --untracked-files=all | 0; đúng c934c424…; working tree ban đầu sạch |
| SHA-256 migrations/*.sql + so original review/archive và HEAD | 0; 001–013 nguyên byte, 011/012/013 đúng expected |
| node --version; npm --version; embedded postgres --version; ./node_modules/.bin/tsc --version | 0; v24.22.0 / 11.19.1 / 18.6 / 7.0.2 |
| npm test trong isolated HEAD snapshot | 0; 165 total/pass, 156 leaf, 9 parent, fail/cancel/skip=0 |
| Read-only rg/nl/source/schema/ACL/entry-point audit | Đọc source/fixtures local, không thực thi Source CLI/remote/provisioning |
| git diff --check + no-index whitespace checks cho new docs | Tracked check exit 0; từng no-index trả 1 vì file mới khác /dev/null, không có whitespace diagnostic; checking harness exit 0 |
| npm run check:secrets | Exit 0; repository và archive scans đạt, không in local secret values |
| Verify protected files/HEAD hashes, documentation-only diff application, ZIP CRC/manifest | Exit 0/PASS; 136 protected tracked files nguyên byte, history IMPLEMENTATION prefix giữ nguyên; diff apply và CRC/manifest khớp |

`docs/task-1.5.4-regression-plan.md` liệt kê P01–P36 **chưa thực hiện**: last item, alias allowance, overlapping Plans, reservation/payment races, replay/wrong payment, late/reallocated Source, rollback/audit failure/lost commit, key delivery, two purchases independence, ACTIVE provenance/cross-owner guards, pending/Restricted policy, revoke/claim replay/no retry, non-financial Usage/history và F01/F02. Không báo pass giả cho functionality chưa có.

## 9. Acceptance Criteria AC01–AC20

| AC | Bằng chứng audit/design |
| --- | --- |
| AC01 | HEAD full hash, sạch ban đầu, review archive comparison, snapshot baseline 165 đạt |
| AC02–AC03 | Blueprint R01–R13 và superseded business requirements rõ ràng |
| AC04–AC05 | D01–D11, D05 operation matrix, HTTP/service/CLI/SQL/grants và A.1 recommendation |
| AC06 | Canonical account/allowance/credential/Source/evidence distinction, fail-closed compatibility |
| AC07–AC08 | Distinct dynamic stock/overlap example, common claim/exclusivity/expiry/payment design |
| AC09–AC10 | Verified-payment provenance, immediate transaction, R05 dates/replay/exception obligations |
| AC11–AC12 | Restricted default-key slot/delivery/rotation; historical pending giữ ineligible |
| AC13–AC14 | E/F admission/claim/credential/Usage/recovery/discovery; schema/API/ERD/locks |
| AC15–AC16 | P01–P36 planned regression và staged A.1/B–G boundaries |
| AC17–AC18 | Hash toàn bộ protected tracked files; 001–013/source/permissions/config/tests không đổi |
| AC19 | Normal Gateway code giữ 503; actual baseline maintenance/auth/zero public POST/history tests |
| AC20 | Documentation diff + source context, validation/migration/file manifests và verified ZIP ngoài repo |

Đây là kết quả triển khai audit/design và tự kiểm tra, không phải independent Technical Reviewer acceptance.

## 10. Changed-file inventory và giới hạn

Chỉ thêm `docs/task-1.5.4-approved-business-blueprint.md`, `docs/task-1.5.4-legacy-dependency-audit.md`, `docs/task-1.5.4-technical-design.md`, `docs/task-1.5.4-implementation-roadmap.md`, `docs/task-1.5.4-regression-plan.md`; append section này vào IMPLEMENTATION.md, giữ nguyên toàn bộ history trước. Không sửa README hoặc tài liệu 1.5.3 cũ. Không thêm/sửa source, migrations, grants, config hoặc tests.

Không có checkpoint blocker: accepted baseline đã xác minh. Implementation/real release còn phụ thuộc các Q decisions, acceptance A.1–G, provider compatibility/commercial authorization và operational readiness. Audit không kiểm dữ liệu production, không chứng minh upstream thật. Tests baseline dùng owner fixtures/financial history và mock POST trong PostgreSQL/loopback cô lập; normal public Gateway vẫn zero POST/không execution hoặc financial writes mới. Không gọi Neon/staging/production, real payment/AI; không commit/push/deploy hay bắt đầu B.

## 11. Review archive

`Shop_TNS_Task_1.5.4A_Business_Blueprint_Audit_Review.zip` được tạo **ngoài repository**, tại `/home/vietdh/RD_Code/Shop_TNS_Task_1.5.4A_Business_Blueprint_Audit_Review.zip`. Bao gồm năm docs/IMPLEMENTATION, unchanged source/security/SQL/grants/validator/test context, documentation-only complete.diff trên committed Task 1.5.3, sanitized baseline output, Git identity/checkpoint, migration SHA-256 và file manifest. Integrity/manifest/diff application/protected-file equality được xác minh; final SHA-256/member count báo riêng ở bàn giao để tránh self-reference.

Archive không chứa real secrets/env secrets, customer data/dumps, node_modules/.git hoặc dist/build artifacts. Dừng tại A sau tài liệu và review evidence, chờ independent review và Project Owner approval trước implementation.

# Task 1.5.4A.1 — Legacy Fulfillment Deactivation

## 1. Checkpoint, authority và baseline

HEAD thật giữ nguyên `02089585db644d8a0fc064cf430e9531f636afe6`, subject “Subscription Fulfillment Blueprint and Dependency Audit”; parent `c934c4246284fd590a1133162cb7a231829eb3fe`, “Subscription Gateway Foundation”. Task A diff đúng sáu tài liệu, working tree ban đầu sạch, không staged/unstaged/untracked. ZIP Task A SHA-256 `232a4f0e3eb58cdc6f9daff66d8475d083c6e1fbaa6e36ffa1a5ce40cbb8cb15`, CRC và 154 manifest entries hợp lệ; năm approved docs/IMPLEMENTATION khớp byte. Toàn bộ 136 application/config/test/protected files của application checkpoint và 001–013 được đối chiếu, gồm hai env examples ngoài archive.

Baseline snapshot riêng ngoài repo: `/tmp/shop-tns-154a1-z0ouzw6_/baseline`, git archive của committed Task A, chỉ symlink node_modules; không copy env secrets, PostgreSQL/dist riêng. Original npm test exit 0, 165/165 (156 lá/9 cha), duration 226543.985093 ms. Node v24.22.0, npm 11.19.1, PostgreSQL 18.6, TypeScript 7.0.2; Ubuntu 24.04.1 LTS x86_64, Linux 7.0.0-44-generic. Không chữa baseline hoặc dùng dữ liệu/provider thật.

Approved R01–R13 giữ nguyên toàn bộ; năm approved Task A documents không đổi. A.1 chỉ đóng legacy mutation conflicts D01/D05/D06. Không tạo pipeline Source Identity→Inventory→Reservation→Payment→Allocation→ACTIVE→Restricted Key. Không dùng manual complimentary grant thay thế.

## 2. HTTP, services và CLI bị vô hiệu hóa

Tám route vẫn đăng ký và giữ AdminTransportGuard/AdminGuard, valid Admin nhận 503 trước business DTO/transaction:

- POST `/admin/customers/:customerId/entitlements`.
- POST `/admin/sources`.
- POST `/admin/customers/:customerId/sources`.
- POST `/admin/customers/:customerId/sources/import-and-assign`.
- POST `/admin/customers/:customerId/sources/:assignmentId/replace`.
- POST `/admin/customers/:customerId/sources/:assignmentId/end`.
- POST `/admin/sources/:sourceId/model-mappings`.
- PATCH `/admin/sources/:sourceId/model-mappings/:modelId`.

EntitlementManagement.grant, AdminManagement importSource/assign/importAndAssign/replace/end, SourceAdminService importSource/assign/replace/end, CatalogManagement createMapping/updateMapping và private mapping đều reject trực tiếp, không encrypt/validate endpoint/tạo transaction/Audit. Các helper FOR UPDATE obsolete bị loại khỏi live consumers, không phục hồi quyền UPDATE để giữ chúng chạy. Route/service cũ không có flag để mở lại.

source-import/source-assign/source-replace/source-end báo generic “Command unavailable”, exit 1 trước đọc stdin/config/pool/query. Test giữ stdin mở và đặt TCP connection trap xác nhận không chờ credential hoặc connect. billing-recover vẫn bị khóa. source-list/source-assignments/source-disable giữ, nhưng phải có SOURCE_ADMIN_DATABASE_URL restricted và validateAdminPrivileges đủ 014; thiếu URL, owner hoặc Gateway URL đều reject, không fallback. Trusted migrate/admin-bootstrap/bootstrap/revoke giữ scope cũ, không có general SQL mutation CLI mới.

## 3. SQL authority, migration 014 và disable contract

Migration mới duy nhất `014_legacy_fulfillment_deactivation.sql`: revoke EXECUTE subscription_grant_pending(uuid,uuid,text,text,uuid) và catalog_set_mapping(uuid,uuid,text,boolean,boolean,text[]) từ hai app roles/PUBLIC; revoke table/column writes Sources/Assignments, cả REFERENCES/TRIGGER/MAINTAIN và các quyền ghi khác. Khi role chưa tồn tại lúc clean migrate thì bỏ qua role đó, hai provisioning scripts áp authority sau tạo role. Không DML/backfill business records, không đổi constraints pending-only hoặc timestamp semantics. Runner/checksum enforcement 001–013 giữ nguyên.

`public.source_disable(uuid) RETURNS uuid` là new Source mutation authority duy nhất. SECURITY DEFINER của trusted schema/migration owner; fixed search_path=pg_catalog,pg_temp, fully qualified tables; PUBLIC/Gateway denied, Source Admin EXECUTE không grant option. Hàm lấy advisory xact lock 725190133 rồi Source FOR UPDATE; chỉ set DISABLED và updated_at. Source assigned/expired/INVALID vẫn disable được. Lặp disable thành công no-op, giữ timestamp lần disable đầu. Unknown Source P0002→HTTP 404 an toàn. Không trả credential/fingerprint, không đổi expiry/models/mapping/assignment/ownership hoặc dữ liệu tài chính.

HTTP vẫn trả `{id}`/201 qua transaction cũ và đúng một source.disable Audit mỗi request thành công. SQL function không ghi Audit trùng; Audit INSERT fault làm rollback cả Source state. CLI containment trusted giữ phân biệt cũ: không có authenticated human actor nên không tự tạo Admin HTTP Audit. Concurrent HTTP disables dùng real PostgreSQL advisory barrier, trước release không state/Audit thay đổi, sau release state nhất quán.

Hai grants scripts repeatable đồng bộ validator table/column/function matrices, definer/owner/path/PUBLIC/grant-option và elevation/membership/schema/database/sequence checks. Source Admin chỉ thêm SELECT(schema_migrations.version) tối thiểu để kiểm độc lập 011–014; không đọc checksum hoặc ghi migration. Gateway không có quyền mới. AdminDatabase, DatabaseService, CLI và runtime preflight dùng cùng validator. Existing runtime scripts gọi validator chung nên không tạo allowlist thứ hai. Actual Nest startup fail khi restore old grants, direct INSERT, column UPDATE, PUBLIC leak, thiếu disable EXECUTE/migration 014 hoặc sai definer/path; đúng grants start lại được.

Historical owner-only grant/mapping definitions vẫn giữ cho trusted historical fixtures, không phải application bypass. Trusted database owner nằm ngoài boundary restricted application; không cấp owner URL cho HTTP/Source CLI.

## 4. Các chức năng giữ lại và historical preservation

Giữ login/logout/session revocation, Customer create/read/update/disable, Key issue/list/policy/revoke, Category/Product/Tier/Plan quản trị, publication/retirement/immutable rights, Entitlement list/detail/revoke, Source list/detail/approved endpoints, assignment/mapping history, Ledger/Usage/reconciliation/Audit reads. current_version_id chỉ availability catalog; Source available chỉ historical inventory metadata, không stock thương mại/quyền bán. Không checkout endpoint mới.

Populated 013→014 test seed Customer/Key preference, Subscription pending/revoked, Legacy Credit, PUBLISHED/RETIRED versions, synthetic encrypted Sources, current/ended assignments, mappings, SETTLED/unresolved/HELD financial history, ledger/evidence/resolution/Usage/Audit. Chụp mọi public table trước/sau; mọi business row nguyên vẹn, 001–013 checksum/applied_at ledger nguyên vẹn. migrate lặp và cả hai grants scripts lặp giữ dữ liệu; apply accepted 013 grants trước upgrade, kể cả stale PUBLIC column grants, rồi verify restricted matrix sau cutover. Disable/revoke tường minh được kiểm riêng, không nhầm với bảo toàn lúc migration.

Normal Gateway JSON/SSE/models vẫn auth→503, activation/Credit/tariff/resolution vẫn khóa. Zero normal upstream POST và new execution/financial writes. Không register DispatchAuthority, ExecutionMonitoring, BillingService/recovery/legacy forwarding. Transport/protocol/sanitizer/F01–F02 giữ nguyên byte; không thêm quota thương mại.

## 5. Regression classification và kết quả thực chạy

Chi tiết assertion-level KEEP/HISTORICAL/TRANSITION trong `docs/task-1.5.4a1-transition.md`; review JSON liệt kê đủ 165 baseline entries, source file, parent/leaf và successor. Không xóa/skip/bỏ chọn file cũ. Các HTTP grant/replay/assign/end success là historical tại committed Task A; successor mới kiểm unavailable/no mutation. Mixed subscription-catalog vẫn chạy toàn bộ metadata/publication/rights/ownership/policy/session/financial guards; historical pending và SQL grant concurrency dùng owner-only fixtures, không disable constraints hoặc trả grant cho app. Publication Audit rollback giữ, thêm Source disable Audit rollback. Test helper chỉ dựng history bằng owner synthetic SQL/encryption, không gọi service đã khóa. Original tests/runner được kèm archive và tái dựng từ checkpoint.

subscription-migration và subscription-authorization giữ populated-upgrade assertions, cập nhật tổng migration 13→14. maintenance đổi legacy grant 409→503. gateway-startup giữ mọi test cũ, cleanup forbidden grant-option bằng revoke toàn EXECUTE, thêm 014 stale ACL checks. 15 earlier mixed files + billing-migration giữ historical classification cũ, không đưa file mới fail vào đó. Hai transition files mới được runner chọn cho cả full và integration.

| Lệnh / nhóm thực chạy | Exit | Tổng/pass | Lá | Cha | Fail / cancel / skip / todo |
| --- | --- | --- | --- | --- | --- |
| npm test — isolated Task A | 0 | 165 | 156 | 9 | 0 / 0 / 0 / 0 |
| npm test — current | 0 | 178 | 168 | 10 | 0 / 0 / 0 / 0 |
| npm run test:integration | 0 | 117 | 109 | 8 | 0 / 0 / 0 / 0 |
| Focused deactivation + populated upgrade | 0 | 12 | 11 | 1 | 0 / 0 / 0 / 0 |
| Focused real Nest startup/privileges | 0 | 20 | 19 | 1 | 0 / 0 / 0 / 0 |
| Focused catalog + migration + authorization | 0 | 43 | 40 | 3 | 0 / 0 / 0 / 0 |
| Focused transport/SSE/protocol/security | 0 | 78 | 74 | 4 | 0 / 0 / 0 / 0 |
| npm run build | 0 | Build PASS | — | — | — |
| npm run check:secrets | 0 | Repository PASS | — | — | — |
| git diff --check + new-file whitespace harness | 0 | PASS | — | — | — |

Focused commands đầy đủ và logs có trong review/validation-summary.json và review/logs. Full suite 18 files; integration 9 transition files. PostgreSQL tests thật disposable local roles; synthetic relational positive candidates không chứng minh production ACTIVE/dispatch. Các ca business B–G P01–P36 chưa triển khai không được báo pass.

Hai lỗi test trong các lượt đầu được ghi nguyên log: JSON null bị Express parser từ chối 400 trước handler (sửa case thành valid object sai DTO để test 503, không nới parser); authorization upgrade còn expect 13 và error matcher 013 (sửa count 14, checkpoint message liệt kê tường minh 011/012/013/014). Initial catalog exit 1 (13/15 pass, 1 leaf fail kéo parent fail); initial integration exit 1 (113/114 pass, 3 children chưa đến vì parent assertion). Không xóa/skip test lỗi; focused/full/integration cuối đều đạt.

## 6. Migration checksums và protected files

001–013 so byte với HEAD/application checkpoint và accepted Task A manifest; mọi hash trùng. 014 mới:

| Migration | SHA-256 | Kết quả |
| --- | --- | --- |
| 001_initial.sql | `b0e2fa94cc09122012c79ff05d07408b36bd5d1406ce6e37f5a4a808a8483ee2` | Khớp HEAD và accepted archive |
| 002_sources.sql | `76f1a37b96f175443b2de0e8b26a01de3dd03bcaa26fb392141bdd78bc19c463` | Khớp HEAD và accepted archive |
| 003_request_admission.sql | `bb96f1fe47b13333687696e9190a079b99298a2646918fcb3ed138131069a02a` | Khớp HEAD và accepted archive |
| 004_admin_management.sql | `139ef9b185cf91839459bfa300aabd4decefe0f47a63ddf9b9ecd43007c3967e` | Khớp HEAD và accepted archive |
| 005_admin_session_safety.sql | `cb50076008f1e6f783a80e754a94a756f3061c0cf142045fd1a75472928274c3` | Khớp HEAD và accepted archive |
| 006_product_catalog_credit_engine.sql | `4645fdaced0e74d48c310682fbb1ae0e790967134d46e1adb18c9f04eec18500` | Khớp HEAD và accepted archive |
| 007_financial_integrity_source_policy.sql | `9b3b4a26de19a4e13a292e4d9d51203d0d4b75fde61738bfa095bbc9ab59ccc7` | Khớp HEAD và accepted archive |
| 008_gateway_billing_integration.sql | `e34913c87f8e28b905c61c2a73af10db2fdde8294201bdc3735df065b8225fa8` | Khớp HEAD và accepted archive |
| 009_gateway_billing_review_corrections.sql | `fdf4154dc6a7e885f6e405a3db6f960fcae9b8d435a1f276ba0da11cf44b266d` | Khớp HEAD và accepted archive |
| 010_billing_evidence_readiness.sql | `a891ede6c2ff6bbb6a656945a0462a1fa58bf85a724e4beb5c4662760424edcf` | Khớp HEAD và accepted archive |
| 011_subscription_catalog.sql | `dabeae13ece7756417b0558d162554c764eb7f4683f606bcb95b33b0e39cab61` | Khớp HEAD và accepted archive |
| 012_subscription_commercial_eligibility.sql | `8063142b8e5b6f2e2251f60d43ed7022838739c4024f5e3e5a1d341393444376` | Khớp HEAD và accepted archive |
| 013_subscription_gateway_foundation.sql | `5c8e9c14502d68623f8ffb9fa185597859d2c2978928671b0e45d82602172c24` | Khớp HEAD và accepted archive |
| 014_legacy_fulfillment_deactivation.sql | `a52fb109048722031bfe3eda81ba60968828e6d96e77243a850e248f2cf49a04` | Mới, additive |

121 tracked files ngoài intended diff giữ nguyên SHA-256, gồm năm approved docs, hai env examples, runtime config/package/lock, migration runner, transports/protocol và toàn bộ 001–013. Không sửa env secrets. Phần lịch sử IMPLEMENTATION trước heading này giữ nguyên byte prefix. Không staged/commit/push/deploy, HEAD vẫn Task A. Metadata protected-file list đầy đủ và before/after migration manifests nằm trong archive.

## 7. Acceptance Criteria AC01–AC28 — tự kiểm tra

| AC | Bằng chứng |
| --- | --- |
| AC01 | Exact HEAD/parent/subjects + Task A docs-only archive byte comparison |
| AC02 | Original snapshot npm test 165/165, 156 lá/9 cha |
| AC03 | Approved R01–R13/docs giữ nguyên |
| AC04 | Grant HTTP/service 503, denied replay, no mutation |
| AC05 | Năm Source routes và mọi consuming service bị khóa |
| AC06 | Hai mapping routes + indirect helpers khóa |
| AC07 | Bốn consuming CLI trước stdin/pool, connection trap |
| AC08 | Grant/mapping EXECUTE denied both roles/PUBLIC |
| AC09 | Source/Assignment table + column writes denied |
| AC10 | source_disable narrow signature/owner/definer/path/ACL |
| AC11 | Actual HTTP Audit fault rollback |
| AC12 | Assigned/expired containment, Customer/Key/revoke còn hoạt động |
| AC13 | Historical reads/Customer scope/confidentiality tests |
| AC14 | Historical pending/Source/assignment/mapping snapshot equality |
| AC15 | Populated financial/ledger/evidence/resolution/Usage equality |
| AC16 | 001–013 byte/hash preservation |
| AC17 | Clean 014, populated 013→014, repeat migrate |
| AC18 | Repeat both grants + common effective validator/CLI/preflight |
| AC19 | Actual startup restored/stale grants/missing state fail closed |
| AC20 | Admin/Customer auth/session/rate/transport guards retained |
| AC21 | Actual restricted SQL financial/unbilled denial |
| AC22 | Actual JSON/SSE/discovery auth 503, zero POST/records |
| AC23 | 78/78 focused transport/security/protocol, unchanged F01/F02 bytes |
| AC24 | No ACTIVE/fulfillment/schema business authority added |
| AC25 | 165-entry file-attributed classification, mixed assertions retained |
| AC26 | Build/full/integration/focused/secrets/whitespace final PASS |
| AC27 | Current README/deployment/transition docs + appended report |
| AC28 | Complete patch, baseline/current source, logs, manifests; ZIP and forward/reverse application verification |

Đây là kết quả implementation và tự kiểm tra local, không tuyên bố independent Technical Reviewer acceptance.

## 8. Changed-file inventory

Tổng 27 tệp: 21 modified, 6 new, 0 deleted. Modified:

- `IMPLEMENTATION.md`
- `README.md`
- `deploy/READINESS.md`
- `deploy/STAGING.md`
- `deploy/least-privilege.sql`
- `deploy/source-admin-privileges.sql`
- `scripts/test-maintenance.cjs`
- `src/admin/admin.module.ts`
- `src/admin/management.ts`
- `src/admin/privileges.ts`
- `src/catalog/catalog.controller.ts`
- `src/catalog/catalog.ts`
- `src/catalog/entitlements.ts`
- `src/cli.ts`
- `src/sources/sources.module.ts`
- `test/gateway-startup.test.cjs`
- `test/helpers.cjs`
- `test/maintenance.test.cjs`
- `test/subscription-authorization.test.cjs`
- `test/subscription-catalog.test.cjs`
- `test/subscription-migration.test.cjs`

Tệp mới:

- `docs/task-1.5.4a1-transition.md`
- `migrations/014_legacy_fulfillment_deactivation.sql`
- `test/fixtures/013-application-privileges.sql`
- `test/historical-source-fixture.cjs`
- `test/legacy-fulfillment-deactivation.test.cjs`
- `test/legacy-fulfillment-upgrade.test.cjs`

## 9. Review archive và giới hạn

Archive ngoài repository: `/home/vietdh/RD_Code/Shop_TNS_Task_1.5.4A.1_Legacy_Fulfillment_Deactivation_Review.zip`. Bao gồm source/context hiện tại, 001–014, hai grants/validators/startup/CLI, tests/runner/013 role fixtures, original accepted checkpoint tests, approved docs/README/report, complete diff trên Task A, checkpoint, migration/protected-file manifests, dependency correction matrix, detailed baseline/current inventories và sanitized baseline/final/initial-correction logs. Forward application tái dựng đúng current files; reverse application khôi phục accepted checkpoint bytes. ZIP CRC, mọi manifest size/hash và archive secret scan được kiểm ngoài archive; final SHA-256/exact count báo ở bàn giao để tránh self-reference.

README và deploy docs ghi cutover tương lai: stop/drain old instances → review/backup → owner additive migrate → cả hai grants → verify effective ACL → matching version restart. Không thực hiện remote cutover trong task này. Chỉ PostgreSQL disposable và mock loopback local; không Neon/staging/production, real payment/AI, commit/push/deploy. Source Identity/Compatibility thuộc Task B; inventory/payment/fulfillment/admission/Usage/native Agent/health còn hoãn. Trusted owner luôn có quyền ngoài app boundary; không hứa chặn malicious owner. Không vận hành import hoặc commercial grant tạm bằng owner.

Dừng A.1 tại local validation, tài liệu và verified review archive. Chờ Independent Technical Reviewer acceptance và Project Owner approval trước commit hoặc Task B.


# Task 1.5.4B — Source Identity & Compatibility

## Kết quả triển khai

Task B bổ sung canonical Account và allowance, import Source qua Admin, immutable capability profile, evidence có hạn, review riêng và compatibility preview theo immutable Subscription Plan Version. Nhiều credential, Source và Account có thể trỏ cùng counter. Preview kiểm tra mọi Model Right và ownership của mọi alias, tính validity bằng DB time và trả reason codes. Gói fixture tổng hợp bị loại khỏi điều kiện public. Gateway giữ chế độ bảo trì. [Thiết kế và Admin API](docs/task-1.5.4b-source-identity-compatibility.md)

Checkpoint A.1 là 4cc6451262e4eb2f541d728eef63e73703784c5d, commit cha 02089585db644d8a0fc064cf430e9531f636afe6. Cây làm việc sạch trước triển khai. Đối chiếu 001–014 với committed bytes và các SHA-256 đã ghi trong hồ sơ A.1. Gói review A.1 không có trên máy này nên không đối chiếu trực tiếp với ZIP. Migration 015 có SHA-256 223d029e3913f72b32cd396d387b050ca8836f8ac3f39b157bf455bd5dc27d11.

## Lệnh và kết quả

Windows 11 Pro x64 10.0.26200, Node.js v24.22.0, npm 11.19.1 và PostgreSQL 18.6. PostgreSQL disposable và upstream loopback dùng dữ liệu tổng hợp. Các cột fail, cancel, skip và todo đều bằng 0 cho từng suite.

| Lệnh | Exit | Tổng | Lá | Cha |
| --- | ---: | ---: | ---: | ---: |
| npm test trong Git archive A.1 | 0 | 178 | 168 | 10 |
| npm run build | 0 | — | — | — |
| npm test | 0 | 189 | 178 | 11 |
| npm run test:integration | 0 | 127 | 118 | 9 |
| node --test test/source-identity.test.cjs | 0 | 10 | 9 | 1 |
| node --test --test-concurrency=1 test/legacy-fulfillment-upgrade.test.cjs test/subscription-migration.test.cjs test/database.test.cjs | 0 | 6 | 6 | 0 |
| node --test test/gateway-startup.test.cjs | 0 | 21 | 20 | 1 |
| node --test --test-concurrency=1 test/legacy-fulfillment-deactivation.test.cjs test/subscription-catalog.test.cjs test/subscription-authorization.test.cjs test/gateway-transport.test.cjs test/protocol-usage.test.cjs test/transport-security.test.cjs | 0 | 104 | 97 | 7 |
| npm run check:secrets | 0 | — | — | — |
| git diff --check và kiểm whitespace file mới qua git apply --check --whitespace=error-all | 0 | — | — | — |

Giữ 178 mục baseline, với hai mục đổi kỳ vọng import khi DTO sai, một mục upgrade mở rộng phép thử và hai mục cập nhật tổng migration. Bổ sung 11 mục, trong đó một nhóm cha kiểm thử Source identity/compatibility và một mục startup 015 mới. Manifest của gói review đối chiếu từng entry. Một lần chạy tập trung ban đầu phát hiện fixture kỳ vọng HTTP 200 cho disable, trong khi hợp đồng hiện có trả 201, và một thông báo checkpoint mới thiếu chuỗi 013 mà test baseline kiểm cụ thể. Hai sai khác đã sửa trước các kết quả trong bảng.

## Ma trận nghiệm thu cục bộ

| ID | Kết quả | Bằng chứng |
| --- | --- | --- |
| AC01 | Đạt | HEAD và parent đúng, tree ban đầu sạch, SHA-256 migration 014 và checksum trong báo cáo A.1 khớp. ZIP A.1 vắng ở máy cục bộ. |
| AC02 | Đạt | Chạy 178 mục từ snapshot cô lập và đối chiếu đủ 178 successor. |
| AC03 | Đạt | R01–R13 và các tài liệu đã duyệt giữ nguyên bytes. |
| AC04 | Đạt | Canonical Account và allowance có keys riêng. |
| AC05 | Đạt | PostgreSQL giữ một allowance theo canonical counter và chặn kiểu scope chồng trong cùng realm. Disputed key bị quarantine. |
| AC06 | Đạt | Unique constraints và barrier PostgreSQL chứng minh association đồng thời dùng một ID. |
| AC07 | Đạt | Đọc assignment current và ended qua tất cả aliases, chặn lịch sử một chủ và review nhiều chủ. |
| AC08 | Đạt | HTTP import qua guard, exact endpoint policy và protected SQL, có rollback khi Audit lỗi. |
| AC09 | Đạt | Kiểm round trip trên dữ liệu mã hóa, không thấy credential trong HTTP/Audit và restricted roles bị deny. |
| AC10 | Đạt | Import mới identity unresolved và preview ineligible. |
| AC11 | Đạt | Upgrade legacy tạo revision ID kỹ thuật, chưa tạo identity/profile/evidence giả. |
| AC12 | Đạt | Declaration, evidence và quyết định lưu actor/thời điểm riêng. |
| AC13 | Đạt | Test sai scope, method, timestamp, thiếu/conflicting/rejected và hết hạn trong lock wait. |
| AC14 | Đạt | Niêm phong, DB guard, supersession, current pointer và immutable history. |
| AC15 | Đạt | Toàn bộ Model Rights cần mapping riêng của profile. Partial mapping thất bại. |
| AC16 | Đạt | Product UUID, Plan Version attestation và Tier snapshot requirements. Test sai Product và capability. |
| AC17 | Đạt | Thiếu hoặc lệch allowance/reset làm preview fail closed. |
| AC18 | Đạt | DB clock, duration, cửa sổ 600 giây, margin 0/180 trong fixture, unknown/insufficient validity. |
| AC19 | Đạt | Gỡ endpoint approval hoặc đổi credential làm mất hiệu lực. |
| AC20 | Đạt | Thiếu identity/independence hoặc commercial authorization làm ineligible. |
| AC21 | Đạt | Một SQL predicate dùng trong preview, helper giao transaction cho consumer tương lai và trả reason codes an toàn. |
| AC22 | Đạt | Không gọi legacy coverage để xét Source mới. HTTP, CLI và SQL rejections qua hồi quy A.1. |
| AC23 | Đạt | Giữ source_disable của 014, concurrency fence, Audit rollback và lịch sử. |
| AC24 | Đạt | Definer hạn chế và đồng bộ migration, scripts, role validators. |
| AC25 | Đạt | Nest startup từ chối missing/stale 015, ACL thừa/thiếu, PUBLIC, grant option, sai definer/path và trigger bị tắt. |
| AC26 | Đạt | Migration 001–014 giống byte và SHA-256 ở checkpoint. |
| AC27 | Đạt | Chạy clean và populated 014→015, migration và grants lặp, kiểm checksum. Fixture 013→014 xác minh deny trước reapplied grants. |
| AC28 | Đạt | So sánh toàn bộ bảng cũ, gồm Source/credential/assignment, Catalog, Entitlement, Usage, financial history, API Key và Audit. |
| AC29 | Đạt | Thay đổi giới hạn ở Source identity/compatibility. Snapshots xác nhận preview và import không ghi dữ liệu commerce/execution. |
| AC30 | Đạt | Authenticated 503, zero upstream POST và hồi quy F01/F02 đạt. |
| AC31 | Đạt | Phân loại baseline đầy đủ, chạy build, active suite, integration, focused suites, secrets và diff checks. |
| AC32 | Đạt | Tài liệu tiếng Việt và ZIP review ngoài repository, kèm manifest, log và diff kiểm theo hai chiều. |

## Danh sách file và gói review

| Nhóm | File |
| --- | --- |
| Migration | migrations/015_source_identity_compatibility.sql |
| Admin và Source | src/admin/admin.module.ts, management.ts, privileges.ts, validation.ts, source-identity.ts. src/sources/compatibility.ts, sources.module.ts. src/cli.ts |
| ACL | deploy/least-privilege.sql, deploy/source-admin-privileges.sql |
| Tests | scripts/test-maintenance.cjs. test/source-identity.test.cjs, gateway-startup.test.cjs, legacy-fulfillment-deactivation.test.cjs, legacy-fulfillment-upgrade.test.cjs, subscription-authorization.test.cjs, subscription-migration.test.cjs |
| Tài liệu | README.md, IMPLEMENTATION.md, docs/task-1.5.4b-source-identity-compatibility.md, deploy/READINESS.md, deploy/STAGING.md |

Gói Shop_TNS_Task_1.5.4B_Source_Identity_Compatibility_Review.zip gồm source, migrations 001–015, tài liệu, grants, tests, baseline, log đã rà soát, danh sách bảo vệ và SHA-256 từng file. Diff áp dụng vào snapshot A.1, đảo ngược về đúng bytes ban đầu, rồi áp dụng lại cho cùng kết quả. CRC, manifest và nội dung gói được xác minh. SHA-256 và tổng số file của ZIP nằm trong bàn giao để tránh tự tham chiếu.

Production cần policy của từng provider, quy trình scope/alias, freshness, safety margin và bằng chứng quyền thương mại được phê duyệt riêng. Task C sẽ quyết định checkout safety/payment-finality và fencing của disable với claim. Dừng sau kiểm thử và hồ sơ review cục bộ, chờ Independent Technical Reviewer và Project Owner trước commit hoặc Task C.


# Task 1.5.4B — Final Patch F01: Legacy Identity Review Safety

## Checkpoint và tái hiện

HEAD là 4cc6451262e4eb2f541d728eef63e73703784c5d (Legacy Fulfillment Deactivation), parent 02089585db644d8a0fc064cf430e9531f636afe6. Task B trước patch có 18 file tracked sửa, 5 file mới, cây Git index sạch và không có file xóa. Đã xác minh ZIP gốc SHA-256 99cf23249af59f660ccd8d04c078c18e37fe853141398395a7cfa94c19eb1d2b, CRC và 167/167 mục manifest trong 168 file. Đối chiếu 130 file bảo vệ và tạo snapshot riêng của 153 file nguồn theo byte, kèm SHA-256 từng file. Approved R01–R13 và migrations 001–015 giữ nguyên bytes. Gói review Task B gốc được giữ nguyên.

Truy vấn global legacy gate của 015 (dòng 566–581) tìm mọi profile đã niêm phong và từng được review theo credential revision. Nó có thể bỏ qua current_profile_id và không xét cờ review_required của allowance trong binding legacy. Kiểm tra allowance của riêng ứng viên không chặn được một ứng viên trên allowance khác. Profile review ở dòng 283–327 và association ở dòng 371–428 vốn đã đặt cờ tranh chấp.

Bốn ca dùng NestJS HTTP với Admin session, role hạn chế, PostgreSQL disposable và mock loopback. Ban đầu P1 được SCOPE_REVIEWED, evidence còn hạn và ứng viên độc lập qua gate. P1 và dữ liệu review vẫn đọc được sau mutation. Mỗi preview trả HTTP 200. Trong cả bốn ca, C giữ preliminaryCandidate=true trên 015 và thiếu LEGACY_IDENTITY_REVIEW_REQUIRED. Kỳ vọng F01 là có reason code, preliminaryCandidate=false và preliminaryPublicInventoryEligible=false.

| Ca | HTTP mutation | Profile hiện hành sau mutation | U1 review_required | Reasons của C trên 015 | Public trên 015 |
| --- | --- | --- | --- | --- | --- |
| A supersession | 201 | P2 chưa review | false | SYNTHETIC_ONLY | false |
| B rejected current | 201, 200 | P2 REJECTED vì INCORRECT_DECLARATION | false | rỗng | true |
| C review conflict | 201, 200 | P2 REJECTED vì CONFLICT | true | SYNTHETIC_ONLY | false |
| D association conflict | 200 | P1 vẫn SCOPE_REVIEWED | true | rỗng | true |

Trong C và D alias U1 đã nhận ALLOWANCE_REVIEW_REQUIRED, còn U2 không bị tranh chấp. UUID, verdict, trạng thái DB, mã HTTP, reason arrays và kết quả boolean thật của từng fixture nằm trong review/reproduction-evidence.json và log theo ca. B và D sử dụng policy non-synthetic do DB owner cấu hình riêng trong DB test với evidence OWNER_REVIEW giả lập. Fixture xác minh nhánh phần mềm.

## Sửa F01 và bảo toàn dữ liệu

F01-A yêu cầu duy nhất profile hiện hành, cùng Source, Account, allowance và credential revision, đã niêm phong, có APPROVED hoặc SCOPE_REVIEWED, chưa REJECTED, và có đủ IDENTITY + INDEPENDENCE đúng method, còn hạn. Revision mới phải khai báo và review lại. F01-B yêu cầu canonical allowance khớp binding, chưa review_required, với realm/scope và adapter policy còn hiệu lực. Một tranh chấp chưa xử lý làm legacy Source tiếp tục chặn gate toàn cục. Profile mới, replay association và credential mới không xóa quarantine, chuyển binding hay reset ownership.

Source disabled vẫn có thể hoàn tất SCOPE_REVIEWED với hai loại evidence và vẫn mang SOURCE_INACTIVE. Scope review dùng trusted adapter policy của exact base URL. Withdraw adapter khỏi registry làm mất assurance. Gỡ endpoint khỏi allowlist vận hành HTTP chỉ ảnh hưởng khả năng sử dụng endpoint để chạy request nếu adapter policy nhận diện vẫn hợp lệ. Ownership hiện hành và ended tiếp tục tính qua mọi alias. HISTORICAL_OWNER loại riêng allowance có chủ. HISTORICAL_OWNER_CONFLICT tiếp tục đánh dấu xung đột Customer.

Migration 016 dùng CREATE OR REPLACE đúng chữ ký public.source_compatibility(uuid,uuid,text[]). SQL giữ output, reason codes, advisory lock 725190133, READ COMMITTED, thứ tự khóa Catalog/Source và clock_timestamp sau khi chờ khóa. HTTP và direct SQL dùng chung predicate qua evaluateSourceCompatibility. Hai thứ tự của supersession và conflict được test bằng barrier PostgreSQL. Kết quả preview tại thời điểm đọc phải được đánh giá lại trong transaction có thẩm quyền của Task C.

Hai grants script và validator yêu cầu version/checksum 016, giữ xác minh 015 và thực thi ACL hiện có. Không thêm EXECUTE hoặc direct DML. Migrate runner không đổi. Upgrade 015→016 bằng runner chuẩn so sánh toàn bộ bảng trước/sau, gồm profile, evidence, review, pointer, disputed allowance, encrypted Source metadata, assignment, Catalog, API Key, Entitlement, financial và stored migration checksum/applied-at. Chỉ migration ledger thêm dòng 016. Đã chạy migrate lại và provisioning cả hai scripts hai lần. Migrations 014, 015 và 016 có SHA-256 tương ứng:

- 014 a52fb109048722031bfe3eda81ba60968828e6d96e77243a850e248f2cf49a04
- 015 223d029e3913f72b32cd396d387b050ca8836f8ac3f39b157bf455bd5dc27d11
- 016 05298a94d4c05b1174066da5aad7e317cfa8103f7a1013ba151f27082b8bd852

## Kiểm thử

Windows 11 Pro x64 10.0.26200, Node.js v24.22.0, npm 11.19.1, PostgreSQL 18.6. Lần đầu ghép bốn fixture tái hiện vào một tiến trình làm Nest giữ cấu hình DB đã nạp của fixture trước. Fixture A chạy tới assertion, ba fixture còn lại bị từ chối lúc startup. Chạy riêng từng ca đã sửa lỗi harness và tái hiện đủ bốn ca trên 015. Khi tích hợp suite mới, tiến trình con được chạy độc lập và wrapper yêu cầu reporter xác nhận chính xác một test đã chạy và đạt.

| Lệnh | Exit | Tổng/Lá/Cha | Pass/Fail/Cancel/Skip/Todo | Môi trường test |
| --- | ---: | --- | --- | --- |
| npm test trong snapshot trước patch | 0 | 189/178/11 | 189/0/0/0/0 | PostgreSQL, Nest HTTP, component |
| F01_LOG_REPRO=1 node --test test/source-identity-review-safety.test.cjs trong snapshot 015, lần đầu | 1 | 4/4/0 | 0/4/0/0/0 | PostgreSQL, Nest HTTP, 1 tái hiện và 3 lỗi harness |
| F01_LOG_REPRO=1 node --test --test-name-pattern ": supersession$" test/source-identity-review-safety.test.cjs trên 015 | 1 | 1/1/0 | 0/1/0/0/0 | PostgreSQL, Nest HTTP, fail dự kiến |
| Cùng lệnh trên 015 với pattern ": rejection$" | 1 | 1/1/0 | 0/1/0/0/0 | PostgreSQL, Nest HTTP, fail dự kiến |
| Cùng lệnh trên 015 với pattern ": review conflict$" | 1 | 1/1/0 | 0/1/0/0/0 | PostgreSQL, Nest HTTP, fail dự kiến |
| Cùng lệnh trên 015 với pattern ": association conflict$" | 1 | 1/1/0 | 0/1/0/0/0 | PostgreSQL, Nest HTTP, fail dự kiến |
| F01_LOG_REPRO=1 node --test test/source-identity-review-safety.test.cjs trên 016 | 0 | 7/7/0 | 7/0/0/0/0 | PostgreSQL, Nest HTTP và upgrade fixture |
| npm run build | 0 | — | — | TypeScript |
| npm test | 0 | 197/186/11 | 197/0/0/0/0 | PostgreSQL, Nest HTTP và component |
| npm run test:integration | 0 | 134/125/9 | 134/0/0/0/0 | PostgreSQL, Nest HTTP và component |
| node --test test/source-identity.test.cjs | 0 | 10/9/1 | 10/0/0/0/0 | PostgreSQL, Nest HTTP |
| node --test --test-concurrency=1 test/legacy-fulfillment-upgrade.test.cjs test/subscription-migration.test.cjs test/database.test.cjs | 0 | 6/6/0 | 6/0/0/0/0 | PostgreSQL, migration và DB fixtures |
| node --test test/gateway-startup.test.cjs | 0 | 22/21/1 | 22/0/0/0/0 | PostgreSQL, Nest startup |
| node --test --test-concurrency=1 test/subscription-catalog.test.cjs test/subscription-authorization.test.cjs | 0 | 41/38/3 | 41/0/0/0/0 | PostgreSQL, Nest HTTP, authorization component |
| node --test --test-concurrency=1 test/gateway-transport.test.cjs test/protocol-usage.test.cjs test/transport-security.test.cjs | 0 | 52/49/3 | 52/0/0/0/0 | Nest HTTP, loopback và component |
| npm run check:secrets | 0 | — | — | Workspace |
| git diff --check, kiểm whitespace file mới và git apply --check --whitespace=error-all | 0 | — | — | Workspace và snapshot diff |

Giữ cả 189 entry Task B. Một assertion về preliminaryCandidate của fixture đã có tranh chấp chuyển sang kỳ vọng false với LEGACY_IDENTITY_REVIEW_REQUIRED, đồng thời giữ kiểm tra profile đã review vẫn capabilityCompatible và operationallyEligible. Các mục migration giữ dữ liệu cũ và cập nhật checkpoint. Không sửa hợp đồng các test Transport, Catalog F01 hoặc SSE. [Hợp đồng hiện hành](docs/task-1.5.4b-source-identity-compatibility.md)

## Ma trận kiểm tra Final Patch

| ID | Kết quả cục bộ | Bằng chứng |
| --- | --- | --- |
| FP01 | Đạt | HEAD, parent, ZIP ban đầu và 167 checksums khớp. |
| FP02 | Đạt | Baseline cô lập 189/189. |
| FP03 | Đạt | Bốn ca HTTP trên 015 tái hiện đúng lỗi. |
| FP04 | Đạt | Superseded profile không thỏa global gate. |
| FP05 | Đạt | REJECTED profile không được fallback. |
| FP06 | Đạt | Review conflict đánh dấu canonical allowance. |
| FP07 | Đạt | Association conflict chặn gate dù P1 vẫn current. |
| FP08 | Đạt | U2 bị chặn cả nhánh synthetic candidate và nhánh public giả lập. |
| FP09 | Đạt | Source disabled được SCOPE_REVIEWED với hai evidence. |
| FP10 | Đạt | SOURCE_INACTIVE vẫn có hiệu lực. |
| FP11 | Đạt | Current SCOPE_REVIEWED và APPROVED đều được test. |
| FP12 | Đạt | Profile, evidence và review cũ giữ nguyên trong history và upgrade. |
| FP13 | Đạt | Sticky conflict, owner và alias được giữ trên SQL/HTTP. |
| FP14 | Đạt | IDENTITY/INDEPENDENCE expiry, revision và method mismatch được test. |
| FP15 | Đạt | SYNTHETIC_ONLY không mở nhánh public. |
| FP16 | Đạt | Một định nghĩa hiệu lực của source_compatibility trong DB. |
| FP17 | Đạt | SQL role Source Admin và HTTP cho cùng kết quả. |
| FP18 | Đạt | PostgreSQL barriers xác minh hai thứ tự lock và expiry sau chờ. |
| FP19 | Đạt | Bytes và checksum migrations 001–015 khớp. |
| FP20 | Đạt | Clean, populated upgrade và repeat migrate đạt. |
| FP21 | Đạt | Hai grants script và startup yêu cầu 016 đúng checksum. |
| FP22 | Đạt | Giữ toàn bộ hạn chế EXECUTE, DML và credential SELECT. |
| FP23 | Đạt | 189 entry gốc có successor, gồm assertion được sửa theo F01. |
| FP24 | Đạt | Snapshot xác nhận không có mutation tài chính hoặc execution. |
| FP25 | Đạt | Gateway 503 sau xác thực, zero upstream POST, SSE F01/F02 đạt. |
| FP26 | Đạt | Build, suites, focused checks, secret scan và diff checks đạt. |
| FP27 | Đạt | README, thiết kế và readiness docs mô tả 016 và current review. |
| FP28 | Đạt | ZIP, logs, manifest, hai diff và kết quả tái dựng được kiểm cục bộ. |

## File thay đổi và bàn giao

Correction gồm IMPLEMENTATION.md, README.md, docs/task-1.5.4b-source-identity-compatibility.md, deploy/READINESS.md, deploy/STAGING.md, deploy/least-privilege.sql, deploy/source-admin-privileges.sql, migrations/016_legacy_identity_review_safety.sql, scripts/test-maintenance.cjs, src/admin/privileges.ts, test/gateway-startup.test.cjs, test/legacy-fulfillment-upgrade.test.cjs, test/source-identity.test.cjs, test/source-identity-review-safety.test.cjs, test/subscription-authorization.test.cjs và test/subscription-migration.test.cjs. Gói ngoài repository là Shop_TNS_Task_1.5.4B_Final_Patch_Review.zip. Gói gồm correction diff từ Task B đã review và complete diff từ commit A.1. Từng diff được áp dụng, đảo ngược và áp dụng lại trên snapshot độc lập với so sánh byte. SHA-256 và số file gói được ghi khi bàn giao để tránh tự tham chiếu.

Kết quả chỉ áp dụng cho triển khai và fixtures cục bộ. Canonical disputes cần quy trình riêng đã được phê duyệt. Task C cần đánh giá lại compatibility khi giữ chỗ và xử lý payment-finality. Dừng trước commit, deploy và Task C để chờ đánh giá kỹ thuật độc lập và phê duyệt của Project Owner.


# Task 1.5.4C — Dynamic Inventory, Source Reservation & Automatic Order Expiration

## Kết quả và checkpoint

Task B tại commit 47263fb394bbf6441f12543a818947fbca98eea5 và parent 4cc6451262e4eb2f541d728eef63e73703784c5d. Tiêu đề thực tế dùng dấu & trong Source Identity & Compatibility. Nội dung, hồ sơ review và 25 file thay đổi khớp checkpoint đã chấp nhận. Đã xác minh cả ZIP Task B ban đầu và Final Patch, gồm 182/182 checksum manifest Final Patch. Tree sạch trước khi sửa. Snapshot 155 file giữ byte đã commit. R01–R13 và migration 001–016 giữ nguyên. Migration 017 có SHA-256 a426c9d0c519962d2bd234768b32fdd0d964521f1dde448f5d7d62320e23bf1d.

Stock đếm allowance distinct, tách PUBLIC khỏi synthetic fixture, dùng cùng predicate PostgreSQL với preview và checkout. Commerce Order giữ commercial snapshot và một claim generation. Worker tự chuyển Order quá hạn bình thường sang EXPIRED và giải phóng claim. Exposure đã mở giữ exclusivity trong reconciliation. Admin đọc stock và Order metadata. Không có commerce writes qua app thường, production worker, actual payment, allocation, activation, renewal hoặc Gateway execution. [Thiết kế, API, dependency audit và coverage matrix](docs/task-1.5.4c-dynamic-inventory-reservation.md)

Đã kiểm browsing không đổi stock, checkout giảm đúng một allowance, replay giữ nguyên stock/deadline, giữ chỗ trước deadline, an toàn tự động trả stock sau hạn, không trả lần hai, replay terminal không tạo claim mới, tiền không chắc chắn vẫn blocking và Source đã disable không được tính lại vào stock sau release. Mặc định 600 giây đã được xác minh riêng. Các chu kỳ tự động thực chạy với policy và polling ngắn trong fixture cô lập.

## Kiểm thử

Windows 11 Pro x64 10.0.26200, Node.js v24.22.0, npm 11.19.1 và PostgreSQL 18.6. Các kiểm thử DB tạo disposable PostgreSQL và fixture upstream loopback. Lần đầu chạy npm test trên snapshot ở ổ C có 111 entry, gồm 107 lá và 4 nhóm cha đã mở. Có 87 pass và 24 fail do PostgreSQL initdb báo working directory không hợp lệ. Giải nén cùng Git archive trên ổ D khắc phục, không sửa baseline. Chạy node --test test/database.test.cjs trên ổ D đạt 3/3 (3 lá, exit 0). Lượt node --test test/commerce.test.cjs đầu tiên có 9/8/1 entry tổng/lá/cha với 7 pass và 2 fail (một ca lá và nhóm cha). Fixture Catalog retirement chờ advisory trong khi đường ghi dùng Plan row. Sửa phép thử để quan sát transactionid wait và gọi đúng chữ ký hiện có. Cả hai lượt lỗi có exit 1, cancel/skip/todo 0. Log đi kèm ZIP.

| Lệnh thực chạy | Exit | Tổng/Lá/Cha | Pass/Fail/Cancel/Skip/Todo | Phạm vi |
| --- | ---: | --- | --- | --- |
| npm test trên Git snapshot Task B ở ổ D | 0 | 197/186/11 | 197/0/0/0/0 | PostgreSQL, Nest HTTP và component |
| npm run build | 0 | — | — | TypeScript |
| npm test | 0 | 207/195/12 | 207/0/0/0/0 | PostgreSQL, Nest HTTP và component |
| npm run test:integration | 0 | 143/133/10 | 143/0/0/0/0 | PostgreSQL, Nest HTTP và component. Chạy lại sau khi bổ sung các barrier đảo chiều. |
| node --test test/commerce.test.cjs | 0 | 9/8/1 | 9/0/0/0/0 | PostgreSQL/ACL, HTTP, stock, selection, checkout, concurrency, exposure, cancellation, worker |
| TNS_COMMERCE_TEST_TRACE=1 node --test test/commerce.test.cjs | 0 | 9/8/1 | 9/0/0/0/0 | Lượt riêng thu bằng chứng worker và lock waits |
| node --test --test-concurrency=1 test/database.test.cjs test/subscription-migration.test.cjs test/legacy-fulfillment-upgrade.test.cjs | 0 | 6/6/0 | 6/0/0/0/0 | PostgreSQL và migration fixtures |
| node --test test/gateway-startup.test.cjs | 0 | 23/22/1 | 23/0/0/0/0 | PostgreSQL và startup Nest thật |
| node --test --test-concurrency=1 test/source-identity.test.cjs test/source-identity-review-safety.test.cjs | 0 | 17/16/1 | 17/0/0/0/0 | PostgreSQL, Task B F01, populated 016→017 |
| node --test --test-concurrency=1 test/subscription-catalog.test.cjs test/subscription-authorization.test.cjs | 0 | 41/38/3 | 41/0/0/0/0 | PostgreSQL, Nest HTTP và authorization component |
| node --test --test-concurrency=1 test/gateway-transport.test.cjs test/protocol-usage.test.cjs test/transport-security.test.cjs | 0 | 52/49/3 | 52/0/0/0/0 | Nest HTTP, loopback và component SSE/protocol |
| npm run check:secrets | 0 | — | — | Workspace |
| git diff --check và git apply --check --whitespace=error-all | 0 | — | — | Tracked và file mới |

Giữ 197 entry baseline. Bốn entry liên quan số lượng và nâng cấp migration được mở rộng đến 017, gồm 015→016→017 với cùng dữ liệu ban đầu và phép so sánh trung gian 016. Thêm 8 mục lá commerce, 1 nhóm cha commerce và 1 mục startup. Không thay đổi các assertion cũ về authority, SSE hoặc financial history.

## Ma trận nghiệm thu cục bộ

| ID | Kết quả | Bằng chứng |
| --- | --- | --- |
| AC01 | Đạt | HEAD, parent, hai ZIP và checksums khớp nội dung. |
| AC02 | Đạt | Baseline trên snapshot độc lập đạt 197/197 và toàn bộ entries còn active. |
| AC03 | Đạt | R01–R13 và tài liệu đã duyệt giống byte. |
| AC04 | Đạt | Đọc Catalog, Plan và stock không tạo Order. |
| AC05 | Đạt | Đếm độc lập theo distinct allowance trong SQL. |
| AC06 | Đạt | Shared aliases một count, kể cả một alias bị disable. |
| AC07 | Đạt | Cùng allowance giảm stock ở hai duration Plans. |
| AC08 | Đạt | Preview, quote và checkout dùng cùng predicate với F01. |
| AC09 | Đạt | PUBLIC và synthetic có điều kiện khác nhau, được test cùng Catalog. |
| AC10 | Đạt | Một DB timestamp sau khóa cho mỗi quote, khóa cả writer hàng và advisory. |
| AC11 | Đạt | Revision mặc định 600 giây, preview/stock/order cùng policy và kiểm revision ngắn. |
| AC12 | Đạt | Hold, duration và margin đi qua strict validity gate của Task B. |
| AC13 | Đạt | Test MANUAL/EXTERNAL, chênh 1µs, priority, Source tie và alias dedupe. |
| AC14 | Đạt | DB trigger giữ snapshot, BIGINT exact string và references immutable. |
| AC15 | Đạt | Một hàng Order giữ claim authority cùng generation. |
| AC16 | Đạt | Partial UNIQUE chặn duplicate blocking allowance, kể cả direct owner fixture. |
| AC17 | Đạt | Composite FKs và predicate; test sai allowance và Customer scope. |
| AC18 | Đạt | Fault injection event rollback cả Order và claim. |
| AC19 | Đạt | Hai buyer cạnh tranh allowance cuối, một thắng. |
| AC20 | Đạt | Races qua aliases và hai Plan cùng allowance. |
| AC21 | Đạt | Sau checkout giảm đúng một từ số đo stock trước. |
| AC22 | Đạt | Replay concurrent cùng key chỉ có một Order. |
| AC23 | Đạt | Replay giữ key snapshot, deadline và claim generation. |
| AC24 | Đạt | Replay terminal trả Order cũ, không giữ allowance lần nữa. |
| AC25 | Đạt | Scheduled processor tự expire và release never exposed. |
| AC26 | Đạt | Stock trở lại mức ban đầu khi release các allowance còn hợp lệ. |
| AC27 | Đạt | Chạy worker thực với timer và PostgreSQL. |
| AC28 | Đạt | Batch 1, restart sau pre-deadline cycle, hai processor cạnh tranh, release đúng một lần. |
| AC29 | Đạt | Deadline bất biến và tách khỏi polling. |
| AC30 | Đạt | Exposure denied sau deadline, release và cancellation. |
| AC31 | Đạt | Exposed claim tiếp tục QUARANTINED sau deadline. |
| AC32 | Đạt | Cancellation exposed chuyển reconciliation. |
| AC33 | Đạt | Order và events giữ RELEASED generation cho replay và đọc. |
| AC34 | Đạt | Thao tác generation cũ không đổi claim mới. |
| AC35 | Đạt | Disable ngăn progression và giữ blocking claim, không đổi Source. |
| AC36 | Đạt | Customer row và evidence expiry được đọc lại khi chờ thật. |
| AC37 | Đạt | Trace advisory/transactionid bằng pg_stat_activity và pg_blocking_pids cho cả hai thứ tự của các race nghiệp vụ. |
| AC38 | Đạt | 4 Admin read endpoint, pagination, invalid auth và safe metadata được test. |
| AC39 | Đạt | Synthetic checkout không lấy non-synthetic allowance. |
| AC40 | Đạt | Roles production và PUBLIC không gọi được fixture path. |
| AC41 | Đạt | Protected SQL và owner/definer/search_path, direct writes bị deny. |
| AC42 | Đạt | Đồng bộ grants và fail-closed 017 missing/stale/excess trên Nest startup. |
| AC43 | Đạt | Toàn bộ migrations 001–016 giữ byte và checksum. |
| AC44 | Đạt | Fresh, populated và rerun của 017, grants lặp. |
| AC45 | Đạt | Populated snapshot giữ legacy Source, Catalog, Entitlement, Usage và finance. |
| AC46 | Đạt | Không có phát hành invoice, payment thật, allocation, ACTIVE hoặc fulfillment keys. |
| AC47 | Đạt | Gateway 503, SSE F01/F02 và zero POST trong fixture maintenance. |
| AC48 | Đạt | Build, kiểm thử, secrets và whitespace checks đạt. |
| AC49 | Đạt | Docs ghi Owner-approved 600 giây, automatic release và Task D boundaries. |
| AC50 | Đạt | ZIP kèm diff, manifests, logs, coverage, worker và PG concurrency evidence. |

## File thay đổi và bàn giao

- Migration và runtime mới gồm migrations/017_dynamic_inventory_reservations.sql, src/admin/commerce.ts và src/commerce/expiration-worker.ts.
- Tích hợp và quyền gồm src/admin/admin.module.ts, src/admin/privileges.ts, deploy/least-privilege.sql và deploy/source-admin-privileges.sql.
- Tests gồm test/commerce.test.cjs, test/gateway-startup.test.cjs, test/legacy-fulfillment-upgrade.test.cjs, test/source-identity-review-safety.test.cjs, test/subscription-authorization.test.cjs, test/subscription-migration.test.cjs và scripts/test-maintenance.cjs.
- Tài liệu gồm docs/task-1.5.4c-dynamic-inventory-reservation.md, README.md, IMPLEMENTATION.md, deploy/READINESS.md và deploy/STAGING.md.

Gói Shop_TNS_Task_1.5.4C_Dynamic_Inventory_Reservation_Review.zip nằm ngoài repository. Kiểm diff forward/reverse/reapply trên Git snapshot và so sánh SHA-256 từng file tái dựng. Gói có baseline manifest, migration checksums, protected-file comparison, test inventories, log bằng chứng lock/worker và ma trận hồi quy/nghiệm thu. Hash và số file cuối báo lúc bàn giao để tránh tự tham chiếu. Kết quả cục bộ chờ Independent Technical Reviewer và Project Owner. Dừng trước commit, push, deploy và Task D.


# Task 1.5.4C — Final Patch F01: Expiration Worker Reliability & Failure Isolation

## Checkpoint và tái hiện

HEAD 47263fb394bbf6441f12543a818947fbca98eea5 (Source Identity & Compatibility), parent 4cc6451262e4eb2f541d728eef63e73703784c5d. Task C gốc chưa commit, gồm 14 file tracked sửa và 5 file mới. Git index sạch. ZIP review gốc có 188 file, 187/187 mục manifest khớp và SHA-256 40ea6ee981f20e6640a488a2228d0b9fc1c8e8f5c0dbec9c1c5b3e8c3f58e776. Đối chiếu 141 file bảo vệ, 155 file checkpoint B và gói review B F01. Snapshot cô lập và manifest có 160 file. Migrations 001–017 và tài liệu R01–R13 giữ nguyên bytes.

Hàm commerce_expire_fixture trong migration 017 gọi commerce_close_reservation trực tiếp cho từng Order trong cùng transaction. Lỗi ghi event của một Order làm rollback toàn batch. Chu kỳ tiếp theo lại chọn Order lỗi nếu nó đứng đầu theo deadline và ID.

| Tái hiện trên 017 | Quan sát |
| --- | --- |
| Batch 3, B lỗi giữa A và C | P0001 ở event B. Sequence probe cho thấy đã thử event A trước B. Sau rollback cả ba giữ PENDING_PAYMENT/RESERVED, đúng một event RESERVED, payment_closed_at NULL và stock 0. |
| Batch 1, Order lỗi đứng đầu | Ba lượt processor nhận P0001, probe ghi cả ba lần ở cùng Order. Cả ba claim vẫn blocking, stock 0. |
| Worker theo lịch, batch 1 | Ba chu kỳ trong khoảng quan sát hữu hạn gặp cùng lỗi, không ghi thành công event hết hạn và stock giữ 0. |

Harness kiểm chứng đúng các lỗi có chủ đích trên 017. Log chứa Order ID, generation, lỗi, state, fence và event trước/sau. Lỗi không đồng nghĩa test harness thất bại nếu assertion xác nhận đúng hành vi cũ.

## Correction và AC28

Migration 018 thêm commerce_expiration_retries với PK/FK (order_id, claim_generation), thời điểm lỗi đầu và cuối, thời điểm retry, counter giới hạn 1–1.000.000, mã lỗi từ allowlist và resolved_at. Backoff mặc định 30, 60, 120, 240 và 300 giây từ DB clock, sau đó giữ 300 giây. Counter bão hòa vẫn được thử lại. Cấu hình nằm trong migration do owner kiểm soát. Poll 5.000 ms và deadline 600 giây giữ nguyên.

Hàm commerce_expire_fixture(integer) giữ chữ ký, ACL và lifecycle helper hiện có. Lấy advisory 725190133 trên READ COMMITTED, chọn theo thời điểm đủ điều kiện (next_retry_at hoặc deadline) rồi deadline và ID. Khóa Order đúng generation bằng FOR UPDATE SKIP LOCKED. Sau khóa kiểm lại state, deadline và retry eligibility theo PostgreSQL time. Mỗi transition ghi Order/claim, event và retry resolution trong một subtransaction. Nếu thất bại, rollback Order, claim, payment closure và event trước khi ghi retry trong subtransaction khác. Các candidate còn lại tiếp tục. Với batch size 1, Order lỗi chuyển ra khỏi tập eligible cho tới retry time. Batch tối đa 100, mặc định 25, ngân sách kiểm giữa các candidate khoảng 5 giây và statement timeout 10 giây.

Outer commit quyết định độ bền của cả batch. Statement cancellation hoặc lỗi transaction/schema có thể rollback toàn batch. Nếu lỗi ghi metadata riêng lẻ, worker báo failure count, giữ claim và xử lý các candidate còn lại trong batch. Batch size 1 có thể gặp lại Order lỗi nếu chính persistence retry không hoạt động. Rollback hỏng hoặc COMMIT không rõ kết quả làm hủy client. Lượt sau đọc trạng thái bền vững. Chỉ báo processed sau COMMIT xác nhận, gồm cả quarantine hợp lệ. Stats dùng transaction-local, log failure theo nhóm và giới hạn log backoff-only, không ghi raw SQL error.

Đo stock 5 → 0 sau năm checkout, 0 → 4 khi batch size 1 xử lý bốn Order khỏe trong lúc trigger lỗi vẫn bật, 4 → 4 trong backoff và sau restart, 4 → 5 khi gỡ trigger và worker retry thành công, rồi 5 → 5 khi lặp và replay. Mỗi Order có đúng một EXPIRED event. Fixture xác nhận delay mặc định trước khi owner rút ngắn thời gian chờ lưu trong bảng retry. Không đổi deadline hoặc đồng hồ. Hai processor cạnh tranh không tạo hai cập nhật retry. Đây là chứng cứ cục bộ cập nhật AC28.

Order quá deadline có thể vẫn PENDING_PAYMENT trong backoff, nhưng không thể mở exposure mới. Với POSSIBLE exposure, lỗi giữ blocking. Retry thành công chuyển PAYMENT_RECONCILIATION/QUARANTINED và stock vẫn 0. Chỉ synthetic reconciliation đúng Order, generation và attempt mới có thể release trong fixture. Retry cũ của Order đã terminal có thể lưu lại làm lịch sử và bị loại theo status/generation. Không có provider finality thực tế. [Thiết kế Task C](docs/task-1.5.4c-dynamic-inventory-reservation.md)

## Migration và quyền

Migration 017 SHA-256 a426c9d0c519962d2bd234768b32fdd0d964521f1dde448f5d7d62320e23bf1d. Migration 018 SHA-256 3b87021a2b7b00522fdd6205b92219281542d9a1ba758dc1203b28cbe6772028. Upgrade 017→018 dùng runner thật với Order future, overdue NEVER/POSSIBLE, reconciliation, EXPIRED, CANCELLED và nhiều generation trên một allowance. Owner dựng lịch sử dưới FK và constraint, dùng hàm 017 cho transition tham chiếu. So sánh Order/event/deadline/fence, Source/Account/profile/evidence, tranh chấp, ownership, Catalog, pending/revoked Subscription, Usage, Order tài chính lịch sử, Key, Audit và checksum/applied_at 001–017. Không phát sinh transition hoặc retry do migrate. Gọi processor sau upgrade mới xử lý overdue. Runner và cả hai grants scripts áp dụng lại giữ nguyên snapshot.

Startup yêu cầu migration 018 đúng checksum, giữ kiểm 015–017 và ACL cũ. Test Nest thật với row thiếu, checksum sai, quyền table/column hoặc EXECUTE thừa và quyền đã khôi phục. Admin, Gateway, PUBLIC và fixture role không đọc hoặc ghi bảng retry trực tiếp. Fixture role gọi đúng protected expiration đã có. Worker vẫn ngoài normal app graph. Gateway 503 sau xác thực. Không thêm commerce/payment thật, allocation, ACTIVE Subscription, Key fulfillment hoặc mutation tài chính.

## Kiểm thử thực chạy

Windows 11 Pro x64 10.0.26200, Node.js v24.22.0, npm 11.19.1, PostgreSQL 18.6. DB disposable, upstream loopback. Chẩn đoán ban đầu: npm test trên thư mục snapshot ACL hạn chế báo initdb working directory không hợp lệ (exit 1, 112/108/4 tổng/lá/cha, 87 pass, 25 fail). Repro cùng thư mục có exit 1, 1 lá fail do lỗi đó. Chép cùng bytes sang thư mục có ACL kế thừa trên ổ D xử lý lỗi môi trường. Lần setup repro kế tiếp có exit 1, 4/3/1, 4 fail do delimiter SQL của trigger fixture, đã sửa riêng trong scratch rồi chạy lại 017. Ba lượt chẩn đoán có 0 cancel/skip/todo.

| Lệnh | Exit | Tổng/Lá/Cha | Pass/Fail/Cancel/Skip/Todo | Phạm vi |
| --- | ---: | --- | --- | --- |
| npm test trong snapshot cô lập | 0 | 207/195/12 | 207/0/0/0/0 | PostgreSQL, Nest HTTP, component |
| node --test test/expiration-repro.cjs trên 017 | 0 | 4/3/1 | 4/0/0/0/0 | PostgreSQL, role hạn chế, worker thật |
| npm run build | 0 | — | — | TypeScript |
| npm test | 0 | 212/200/12 | 212/0/0/0/0 | PostgreSQL, Nest HTTP, component |
| npm run test:integration | 0 | 147/137/10 | 147/0/0/0/0 | PostgreSQL, Nest HTTP, component |
| TNS_COMMERCE_TEST_TRACE=1 node --test test/commerce.test.cjs | 0 | 13/12/1 | 13/0/0/0/0 | Hai lượt, worker thật, state/retry, exposure và concurrency |
| node --test --test-name-pattern "populated migration 015 to 016" test/source-identity-review-safety.test.cjs | 0 | 1/1/0 | 1/0/0/0/0 | Populated 017→018 trong fixture 015–017 |
| node --test --test-concurrency=1 test/database.test.cjs test/subscription-migration.test.cjs test/legacy-fulfillment-upgrade.test.cjs | 0 | 6/6/0 | 6/0/0/0/0 | PostgreSQL, nâng cấp và checksum |
| node --test test/gateway-startup.test.cjs | 0 | 24/23/1 | 24/0/0/0/0 | Nest startup với role hạn chế |
| node --test --test-concurrency=1 test/source-identity.test.cjs test/source-identity-review-safety.test.cjs | 0 | 17/16/1 | 17/0/0/0/0 | PostgreSQL, HTTP và Task B F01 |
| node --test --test-concurrency=1 test/subscription-catalog.test.cjs test/subscription-authorization.test.cjs | 0 | 41/38/3 | 41/0/0/0/0 | PostgreSQL, HTTP và authorization component |
| node --test --test-concurrency=1 test/gateway-transport.test.cjs test/protocol-usage.test.cjs test/transport-security.test.cjs | 0 | 52/49/3 | 52/0/0/0/0 | HTTP loopback và transport/protocol component |
| npm run check:secrets | 0 | — | — | Workspace |
| git diff --check và git apply --check --whitespace=error-all | 0 | — | — | Git và file mới |

207 entry baseline đều còn active. Expectation lỗi provenance cũ chuyển từ exception toàn batch sang processed 0, có persisted retry. Giữ claim, kiểm không có EXPIRED event và stock an toàn. Bốn entry migration giữ assertions cũ, cập nhật đến 018. Bản đồ từng entry trong ZIP.

## Đối chiếu kịch bản

| ID | Test/evidence |
| --- | --- |
| A01–A03 | BATCH_ROLLBACK, BATCH_ONE, SCHEDULED trên 017. |
| A04–A10 | F01 bounded batch isolates only the middle Order. Hai Order khỏe commit, Order lỗi giữ nguyên state và provenance. |
| B01–B14 | Middle Order và F01 scheduled batch-one. Đo backoff, counter, restart, recovery và deadline bất biến. |
| B15 | F01 metadata write failure, processed 1, metadataFailures 1, không ghi retry giả. |
| C01–C08 | Middle batch, scheduled worker, old-generation fence và populated upgrade. |
| C09–C10 | Baseline Commerce, Source disable/release và overlapping Plans. |
| D01–D09 | Middle batch, possible exposure, terminal cancellation, matching synthetic attempt và financial isolation. |
| E01–E07 | Scheduler thật, restart, batch 1, worker cạnh tranh, non-overlap và graceful stop. |
| E08–E09 | SQLSTATE 57014 rollback. COMMIT thật với phản hồi fixture bỏ đi không tạo duplicate transition. |
| E10–E13 | Retry đến hạn khi đợi advisory, worker/worker, cancel/worker, expose/worker và generation cũ. |
| F01–F05 | Clean migrate, populated 017→018, hashes, rerun và grants lặp. |
| F06–F13 | SQL role hạn chế và Nest startup thiếu/sai checksum, ACL thừa rồi restore. |
| G01–G12 | Commerce baseline, deactivation, 503 và financial snapshots, Task B F01 và transport/SSE. |

## Ma trận nghiệm thu cục bộ

| ID | Kết quả | Bằng chứng |
| --- | --- | --- |
| FP01 | Đạt | HEAD/parent và 187 checksum Task C gốc. |
| FP02 | Đạt | Snapshot và baseline 207/207. |
| FP03 | Đạt | Ba ca 017 ghi P0001 và stock 0. |
| FP04 | Đạt | Savepoint từng Order, healthy transitions commit. |
| FP05 | Đạt | Order lỗi giữ RESERVED. |
| FP06 | Đạt | Provenance, payment closure, claim và status rollback đồng bộ. |
| FP07 | Đạt | Trigger bật nhưng bốn healthy Orders vẫn EXPIRED. |
| FP08 | Đạt | Batch 1 bỏ qua Order backoff. |
| FP09 | Đạt | Retry durable theo composite generation. |
| FP10 | Đạt | Delay 30/60/120/240/300 giây và bão hòa. |
| FP11 | Đạt | Restart giữ backoff và stock 4. |
| FP12 | Đạt | Gỡ trigger rồi worker tự retry, stock lên 5. |
| FP13 | Đạt | Count chỉ gồm transition commit, gồm quarantine hợp lệ. |
| FP14 | Đạt | Event đúng một lần, repeat/replay giữ stock. |
| FP15 | Đạt | Retry cũ không tác động generation mới. |
| FP16 | Đạt | Snapshot và history giữ nguyên qua upgrade. |
| FP17 | Đạt | Deadline mặc định 600 giây. |
| FP18 | Đạt | Exposure bị từ chối sau deadline dù Order vẫn pending. |
| FP19 | Đạt | Poll 5 giây, non-overlap và graceful stop. |
| FP20 | Đạt | Failed POSSIBLE vẫn blocking, retry hợp lệ QUARANTINED. |
| FP21 | Đạt | Races cancellation và exposure an toàn. |
| FP22 | Đạt | Real advisory/transactionid, retry đến hạn trong lock wait. |
| FP23 | Đạt | Distinct allowance và overlapping Plans giữ nguyên. |
| FP24 | Đạt | Trace stock 5 → 0 → 4 → 5. |
| FP25 | Đạt | Migrations 001–017 nguyên byte. |
| FP26 | Đạt | Clean, populated, rerun 018. |
| FP27 | Đạt | Historical financial, access, Source và Catalog rows giữ nguyên. |
| FP28 | Đạt | Retry ACL riêng và giữ authority cũ. |
| FP29 | Đạt | Normal app không có fixture mutation authority. |
| FP30 | Đạt | Grants và actual startup kiểm 018. |
| FP31 | Đạt | 207 entry gốc có successor. |
| FP32 | Đạt | 503 và Transport/SSE F01/F02. |
| FP33 | Đạt | Build, suites, secrets, diff và whitespace. |
| FP34 | Đạt | Tài liệu ghi retry, timeout và giới hạn metadata/outer commit. |
| FP35 | Đạt | Review ZIP, hai diff, manifest, logs và hồ sơ AC28. |

## Thay đổi và bàn giao

Thêm migrations/018_expiration_worker_reliability.sql. Sửa src/commerce/expiration-worker.ts, src/admin/privileges.ts, hai grants scripts, test/commerce, gateway-startup, legacy-fulfillment-upgrade, source-identity-review-safety, subscription-authorization, subscription-migration, README, deploy/READINESS, deploy/STAGING, design Task C và IMPLEMENTATION. Gói Shop_TNS_Task_1.5.4C_Final_Patch_Review.zip nằm ngoài repository và giữ nguyên gói Task C gốc. Correction diff so với reviewed Task C, complete diff so với checkpoint B. Hai diff được kiểm forward, reverse và reapply với bytes tái dựng. CRC, SHA-256 và kiểm secret nội dung ZIP được xác minh. Hash và số file ghi ở bàn giao. Dừng trước commit, push, deploy và Task D, chờ Independent Technical Reviewer và Owner.


# Task 1.5.4D — Verified Payment, Dedicated Allocation & Immediate Fulfillment

## Checkpoint, phạm vi và phụ thuộc

Task C và Final Patch F01 đã commit tại `4a7b090d37c5de3f3a4f2df93d7212f71942b697`, parent `47263fb394bbf6441f12543a818947fbca98eea5` — Source Identity & Compatibility. Subject thực tế là “Dedicated Allocation & Immediate Fulfillment”, khác tên dự kiến “Dynamic Inventory and Source Reservation”. Working tree và index sạch khi bắt đầu. Cả 20 đường dẫn thay đổi của commit khớp inventory được duyệt, gồm 14 sửa và 6 thêm. Phần source của Final Patch ZIP khớp từng byte với 161 tệp Git. Đã kiểm tra CRC và 194 checksum trong manifest của ZIP gồm 195 tệp.

- ZIP Final Patch C có SHA-256 `ebb8451db51af8f442cac6b5af6b24c85b9f9069e086f9ee3ae2853908c01920`.
- ZIP Task C gốc có SHA-256 `40ea6ee981f20e6640a488a2228d0b9fc1c8e8f5c0dbec9c1c5b3e8c3f58e776`.
- Baseline xuất qua `git archive`, chạy trong snapshot cô lập ngoài repo. Manifest ghi đường dẫn, byte count và SHA-256. Windows 11 Pro x64 10.0.26200, Node.js 24.22.0, npm 11.19.1, PostgreSQL 18.6. Baseline đạt 212/212 mục, gồm 200 lá và 12 cha.
- Đã so sánh SHA-256 của cả 18 migration với manifest đã duyệt. R01–R13 cùng các tài liệu authority giữ nguyên. Migration 019 có SHA-256 `8453134f7f40d2826e43239db11ad63909477d3834bb0a219e40e03a3089313a`.

Ma trận KEEP, EXTEND, ISOLATE, DEFER, lược đồ ERD, danh sách mutation authority, khóa và hợp đồng API nằm trong tài liệu Task D. Các ràng buộc từ 006/011 về equality thời gian, pending-only và Admin grant actor vẫn áp dụng cho branch lịch sử. Branch paid yêu cầu commit provenance mạnh hơn và dùng giờ activation thực. [Thiết kế Task D](docs/task-1.5.4d-dedicated-allocation-fulfillment.md)

## Kết quả triển khai và bằng chứng nghiệp vụ

- **A, mua gói ngay.** Năm allowance độc lập và một Source alias có stock 5. Checkout giữ một allowance cho đúng generation và stock còn 4. Verifier fixture ghi payment fact bằng BIGINT và commit. Service tự động fulfill trong giao dịch kế tiếp. Cùng claim chuyển sang ALLOCATED, stock giữ 4. Replay giữ nguyên ID của fact, fulfillment, allocation, ACTIVE Entitlement và default Restricted Key. Trace PostgreSQL ghi `5 → 4 → 4 → 4`, bước cuối là replay.
- **B, ba gói riêng.** Cùng một Customer mua ba Order và nhận ba Entitlement, ba allowance canonical khác nhau và ba key mặc định khác nhau. Một Source alias bổ sung vẫn bị chặn sau disable và revoke của gói.
- **C, lỗi ghi cục bộ.** Lỗi ở assignment, Entitlement, API Key, fulfillment receipt và delivery provenance rollback các ghi của Transaction B. Payment fact A giữ nguyên, claim QUARANTINED và nghĩa vụ đọc được cả khi fail ghi retry metadata. Hai processor đồng thời chỉ có một processor hoàn tất Order khỏe trong lúc lỗi chọn lọc vẫn còn. Xóa lỗi và chạy recovery vào thời điểm due đã hoàn tất các Order còn lại, đạt sáu fulfillment cho sáu payment ban đầu.
- **D, thanh toán trễ hoặc mâu thuẫn.** Race trên advisory lock cho một attempt được release có chứng cứ non-payment synthetic, rồi allowance được checkout cho Customer khác trước khi payment mâu thuẫn đến. Fact mới giữ exception CLAIM_RELEASED, chỉ review. Claim mới giữ generation và quyền của chính Order mới. Success đúng deadline vào nhánh PAYMENT_AFTER_DEADLINE. Success bên trong cửa sổ vẫn fulfill sau expiry đã chuyển claim sang reconciliation.
- **E, giao key.** Fulfillment đã commit vẫn tồn tại khi receiver mất acknowledgment. Reissue có ủy quyền thay key Restricted trên cùng entitlement, thu hồi key cũ và giữ nguyên allocation, validity và stock. Replay và phản hồi COMMIT bị mất không phát thêm raw key. Key material chỉ ở bộ nhớ của trusted fixture và hash chỉ dùng xác thực.

Checkout deadline 600 giây và poll 5 giây giữ nguyên. Payment hợp lệ có `exposure_authorized_at <= succeeded_at < payment_deadline`. Gói giữ expiry tính từ succeeded_at cộng duration gốc. B kiểm tra nguồn hiện hành, evidence, alias ownership, policy và đủ toàn bộ purchased rights với margin nghiêm hơn. Catalog retirement vẫn có thể fulfill từ version đã mua. Identity dispute, disabled Customer/Source và tương thích bị mất giữ payment fact cùng claim blocking. Gói hết hiệu lực mất khả năng candidate, vẫn giữ lịch sử allocation.

Payment fact immutable và các khóa unique tách transaction identity với event identity. Hai giao dịch giữ payment truth độc lập với fulfillment và delivery. FK và deferred triggers ràng buộc Order, cùng Customer/generation/Source/allowance, receipt, Entitlement, key và event tại COMMIT. Lease recovery ghi lịch retry trước B, mỗi payment ở giao dịch riêng. Nghĩa vụ phân biệt lỗi kỹ thuật đã biết với kết quả chưa xác nhận, và chỉ ghi nhận lỗi vào đúng token của lượt xử lý. Business exception dừng retry và vẫn hiện trên obligation list. Khi mất phản hồi COMMIT, tra persisted identity để lấy safe metadata. Việc ghi DB và giao raw key giữa hai hệ thống vẫn có thể mất acknowledgment.

## Xác minh thực tế

| Lệnh thực tế | Exit | Tổng | Lá | Cha | Pass | Fail | Cancel | Skip | Todo |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `npm.cmd test` trong snapshot Git cô lập | 0 | 212 | 200 | 12 | 212 | 0 | 0 | 0 | 0 |
| `npm.cmd run build` | 0 | — | — | — | — | — | — | — | — |
| `npm.cmd test` | 0 | 220 | 208 | 12 | 220 | 0 | 0 | 0 | 0 |
| `npm.cmd run test:integration` | 0 | 154 | 144 | 10 | 154 | 0 | 0 | 0 | 0 |
| `$env:TNS_COMMERCE_TEST_TRACE="1" then node --test test/commerce.test.cjs` | 0 | 20 | 19 | 1 | 20 | 0 | 0 | 0 | 0 |
| `node --test --test-concurrency=1 test/database.test.cjs test/legacy-fulfillment-upgrade.test.cjs test/subscription-migration.test.cjs` | 0 | 6 | 6 | 0 | 6 | 0 | 0 | 0 | 0 |
| `node --test test/gateway-startup.test.cjs` | 0 | 25 | 24 | 1 | 25 | 0 | 0 | 0 | 0 |
| `node --test --test-concurrency=1 test/source-identity.test.cjs test/source-identity-review-safety.test.cjs` | 0 | 17 | 16 | 1 | 17 | 0 | 0 | 0 | 0 |
| `node --test --test-concurrency=1 test/subscription-catalog.test.cjs test/subscription-authorization.test.cjs` | 0 | 41 | 38 | 3 | 41 | 0 | 0 | 0 | 0 |
| `node --test --test-concurrency=1 test/gateway-transport.test.cjs test/protocol-usage.test.cjs test/transport-security.test.cjs` | 0 | 52 | 49 | 3 | 52 | 0 | 0 | 0 | 0 |
| `npm.cmd run check:secrets` | 0 | — | — | — | — | — | — | — | — |
| `git diff --check` | 0 | — | — | — | — | — | — | — | — |

Whitespace của tệp mới được kiểm tra riêng. So sánh checksum xác nhận migration cũ, dependency docs và protected files. Complete diff được thử thuận, đảo ngược và áp lại trên bản sao đối chiếu byte.

Các kiểm thử business, concurrent lock, compliance migration và ACL dùng PostgreSQL disposable thật. Các route Admin/Gateway và startup dùng NestJS với role hạn chế thật. Kiểm thử protocol và SSE dùng component và upstream loopback synthetic theo suite hiện hành. Trace khóa dùng `pg_blocking_pids`, gồm advisory và transactionid. Không truy cập Neon, staging, production, payment provider hoặc AI provider. Console ban đầu có một lỗi PowerShell khi tạo manifest, đã thay bằng Python và đối chiếu từng byte trong snapshot. Các lượt kiểm tra đang triển khai từng phát hiện dữ liệu fixture chưa hợp lệ, digest key test bị dùng lại, thiếu lọc migration mới và matcher startup chưa nhận dạng thông báo quyền. Log chẩn đoán cũng lưu các kiểm thử cũ đã chạy trùng thời điểm thay checksum hoặc báo lỗi import khi thư mục dist được build lại. Các lượt cuối chạy sau khi cố định mã và checksum.

## Đối chiếu kịch bản

| Nhóm | Kịch bản và bằng chứng đã chạy |
| --- | --- |
| A01–A16 | Các ca “paid purchase” và “rejected and exceptional verified payments” kiểm tra số tiền vượt giới hạn safe integer JS, wrong binding/generation/attempt, thiếu exposure, lệch số tiền/currency, timestamp trước hoặc sau cửa sổ, immutable fact, replay, digest conflict, transaction cross-Order và additional payment. Kiểm tra role thường và route HTTP không có mutation. |
| B01–B10 | Các ca “only fulfills committed facts”, “survives fulfillment write failures” và “separates COMMIT ambiguity” kiểm tra cửa chặn cùng transaction, fault injection trên năm bảng, giữ fact và obligations, retry, COMMIT đã thành công nhưng mất reply. |
| C01–C12 | “paid purchase” đo cùng generation, từng allocation, Entitlement và key, distinct alias/stock. “survives fulfillment write failures” thử ghi FULFILLED/ACTIVE thiếu provenance. “payment deadline, release and duplicate fulfillment races” dùng concurrent PostgreSQL sessions. Composite FK từ chối receipt có Customer bị thay trong lúc ghi, dưới kiểm tra fault injection. |
| D01–D14 | “paid purchase” so sánh timestamp PostgreSQL, “only fulfills committed facts” kiểm tra interval đã hết và việc hết hạn sau activation. “requires complete purchased rights” giữ version đã retire, từ chối Product/model disable, profile supersession, validity thiếu, dispute và endpoint removal. Test riêng thay profile bằng bản đã review nhưng thiếu agent.tools, xác nhận lý do capability cụ thể rồi từ chối fulfill. Ghi credential revision mới cũng bị chặn. |
| E01–E13 | “payment deadline, release and duplicate fulfillment races” và “rejected and exceptional verified payments” kiểm tra callback trễ đúng cửa sổ, actual exact deadline, verified và cancel, old release/new claim, chống reconcile sau fact, expiry và replay. Các mục Task C/F01 giữ nguyên và đủ bằng chứng stock/cycle/backoff trong trace. |
| F01–F18 | “paid purchase” kiểm tra key format, HMAC, ownership, policy, expiry và replay. “separates COMMIT ambiguity and lost delivery” kiểm tra required/uncertain, lỗi receiver, reissue rollback, lost COMMIT và exact generation. Kiểm thử thông thường Catalog giữ Universal/Restricted. |
| G01–G11 | “requires complete purchased rights” kiểm tra disable Source/Customer dưới barrier. “paid purchase” giữ lịch sử sau revoke/disable và alias. “only fulfills committed facts” kiểm tra hết hạn thật. Populated upgrade đối chiếu historical rows và test business đối chiếu tài chính trước/sau. |
| H01–H13 | “survives fulfillment write failures” kiểm tra recovery và healthy Order chạy khi lỗi chọn lọc còn tồn tại. “requires complete purchased rights” có khóa Source disable, profile supersession, identity conflict, Customer disable và reissue/revoke. Clock sau khóa được kiểm tra bằng barrier giữ Customer row tới lúc purchased interval hết hạn. |
| I01–I12 | “paid purchase” xác minh fixture candidate, Restricted/Universal ordering và Gateway authenticated 503. “only fulfills committed facts” chứng minh mất eligibility sau expiry. Các suite Catalog giữ pending/legacy exclusion và các suite Transport/SSE/Protocol vẫn chạy. |
| J01–J15 | Suite upgrade và F01 populated áp 019 với retry history, chạy lại migration và grants. Group startup 019 dùng actual NestJS cho ACL/checksum. Tests setup fixture bằng role SQL riêng, thử INSERT/EXECUTE từ các role còn lại và gọi Admin HTTP có guard/pagination. |

## Ma trận nghiệm thu

| ID | Kết quả | Bằng chứng |
| --- | --- | --- |
| AC01 | Đạt | HEAD, parent, subject, 161 tệp Git và Final Patch manifest đã đối chiếu. |
| AC02 | Đạt | Baseline 212 mục và regression mapping tên đầy đủ. |
| AC03 | Đạt | SHA-256 tài liệu authority giữ nguyên. |
| AC04 | Đạt | Verifier có authority synthetic qua SQL fixture được provision riêng. |
| AC05 | Đạt | FK ghép, attempt exposure, wrong binding/generation/attempt bị từ chối. |
| AC06 | Đạt | BIGINT giữ giá trị chính xác. Lệch giá, lệch currency hoặc gói miễn phí chuyển review. |
| AC07 | Đạt | Timestamp DB, exposure event và deadline exclusive. |
| AC08 | Đạt | Append-only trigger, UPDATE payment fact bị từ chối. |
| AC09 | Đạt | Unique transaction và event identity, replay giữ fact. |
| AC10 | Đạt | Cross-Order conflict bị từ chối, additional payment là exception. |
| AC11 | Đạt | Fault injection năm điểm giữ fact A đã commit. |
| AC12 | Đạt | Thiếu retry metadata vẫn tìm ra payment qua absence of receipt. |
| AC13 | Đạt | Cùng `commerce_orders` mang claim ALLOCATED. |
| AC14 | Đạt | Partial index duy nhất bao phủ ba trạng thái blocking. |
| AC15 | Đạt | Receipt FK và business trace giữ claim generation. |
| AC16 | Đạt | Stock 5 → 4 → 4, replay vẫn 4. |
| AC17 | Đạt | Composite FKs ràng buộc Order, owner, source, allowance, version, assignment. |
| AC18 | Đạt | Order unique, barrier duplicate fulfillment và retry. |
| AC19 | Đạt | Một receipt một Entitlement, trạng thái ACTIVE có provenance. |
| AC20 | Đạt | Một initial generation 1, scoped Restricted. |
| AC21 | Đạt | Deferred constraints và fault injection rollback B. |
| AC22 | Đạt | Snapshot giá, duration và version giữ nguyên qua retirement. |
| AC23 | Đạt | Gate purchased-right giữ Product/model và bỏ gate riêng new sale. |
| AC24 | Đạt | Shared compatibility, profile/credential/allowance provenance và negative fixture cases. |
| AC25 | Đạt | Assertion PostgreSQL starts_at đúng succeeded_at. |
| AC26 | Đạt | Assertion PostgreSQL expires_at đúng duration gốc. |
| AC27 | Đạt | Actual activation clock đồng nhất receipt và event. |
| AC28 | Đạt | Gói elapsed đưa vào review và giữ claim. |
| AC29 | Đạt | Populated snapshots, historical pending bất biến và ineligible. |
| AC30 | Đạt | Replay giữ ID receipt, allocation, Entitlement và key. |
| AC31 | Đạt | Lost reply thật sau COMMIT fixture, safe lookup và discarded client. |
| AC32 | Đạt | Expiration race rồi verify và fulfill từ same generation. |
| AC33 | Đạt | Deadline exact ghi PAYMENT_AFTER_DEADLINE, không có fulfillment. |
| AC34 | Đạt | Release, re-checkout cùng allowance và contradictory payment không lấy lại. |
| AC35 | Đạt | Fact đã commit chặn reconcile non-payment. Cancel và expiry giữ claim blocking. |
| AC36 | Đạt | Advisory barriers và observed PostgreSQL wait traces. |
| AC37 | Đạt | Giữ 13 mục Commerce ban đầu và xác minh lại trace F01. |
| AC38 | Đạt | Restricted đúng preferred Entitlement, auto_switch false và expiry. |
| AC39 | Đạt | Dùng lại `gw_` CSPRNG/HMAC của ApiKeysRepository. |
| AC40 | Đạt | Raw key chỉ trong bộ nhớ, không trả qua payment/Admin và secret scan. |
| AC41 | Đạt | REQUIRED, UNCERTAIN, ACKNOWLEDGED riêng với FULFILLED. |
| AC42 | Đạt | Check Customer/generation và commit authority trước khi receiver nhận. |
| AC43 | Đạt | Reissue revoke/replace atomically, giữ allocation và validity. |
| AC44 | Đạt | Generation và operation uniqueness, stale/replayed operation bị fence. |
| AC45 | Đạt | Disable/revoke giữ assignment, receipt, fact và allocation history. |
| AC46 | Đạt | Claim ALLOCATED và historical alias owner ngăn reuse. |
| AC47 | Đạt | Gọi local fulfillment tự động sau commit fact, processor recovery riêng. |
| AC48 | Đạt | Hai processor tiến hành Order khỏe khi một B vẫn lỗi, batch size 1 và durable backoff. |
| AC49 | Đạt | Fixture candidate hỗ trợ actual activation, scope và ordering, Gateway synthetic excluded. |
| AC50 | Đạt | Quyền fixture EXECUTE và service đều được giới hạn trong harness. |
| AC51 | Đạt | Protected owner/path, PUBLIC revoke, quyền table lease/receipt bị giới hạn. |
| AC52 | Đạt | Hai grants scripts đồng bộ và actual startup bỏ qua role thừa quyền. |
| AC53 | Đạt | 001–018 byte-for-byte khớp checkpoint. |
| AC54 | Đạt | Cài mới, 018→019 populated, migration/grants lặp lại. |
| AC55 | Đạt | Historical Commerce, Source, Customer, key, Catalog, Audit, Usage và financial snapshots. |
| AC56 | Đạt | Admin reads xác thực, bounded, an toàn metadata. |
| AC57 | Đạt | 503 sau xác thực, zero loopback provider POST trong Commerce, Transport/SSE giữ. |
| AC58 | Đạt | Exit code và số mục cụ thể ở bảng kiểm thử. |
| AC59 | Đạt | Thiết kế, README và readiness ghi restriction synthetic và Task E. |
| AC60 | Bằng chứng đóng gói | Review ZIP chứa complete diff, manifests, logs, schema, mapping, business và lock trace. Script xác minh CRC và áp dụng thuận/ngược. |

## Tệp và giới hạn

Inventory có 16 tệp sửa, 3 tệp thêm và 0 tệp xóa. Tệp mới gồm migration 019, `src/commerce/fixture-fulfillment.ts` và tài liệu thiết kế Task D. Các nhóm sửa gồm Admin read/privilege, API Keys, Catalog Entitlements, hai grants scripts, tài liệu, Commerce/Startup và test upgrade. `review/checkpoint.json` liệt kê từng đường dẫn. Mọi thay đổi để ở working tree và Git index sạch.

ZIP review lưu ngoài repo với tên `Shop_TNS_Task_1.5.4D_Dedicated_Allocation_Fulfillment_Review.zip`. Manifest SHA-256, diff, trace và inventory kiểm thử nằm trong `review/`. Gói kiểm tra checkpoint và mã nguồn tái dựng. SHA-256 được tính sau khi đóng ZIP.

Business exceptions cần quy trình review được phê duyệt riêng. Recovery scan giới hạn và liveness phụ thuộc ghi retry metadata. Provider-specific time authority, merchant authentication, thanh toán thực, thu hồi/đền bù thương mại, giao key Customer thật, admission và dispatch của Task E/F vẫn nằm ngoài checkpoint. Không có kết luận chấp nhận của Independent Technical Reviewer cho Task D.

# Task 1.5.4D — Final Patch F01/F02: Fulfillment Timing & Candidate Correctness

HEAD là `4a7b090d37c5de3f3a4f2df93d7212f71942b697`, parent `47263fb394bbf6441f12543a818947fbca98eea5`. ZIP Task D gốc có SHA-256 `9be700cb405e45225e7bcbd39a7f567c6626ce398397c533c2af80e56d240c6e`. Đã đối chiếu 195 mục manifest, 164 tệp nguồn, 145 tệp bảo vệ, cả 19 migration và checkpoint Task C 161 tệp. Snapshot chứa đúng code gốc. Windows 11 Pro x64 10.0.26200, Node 24.22.0, npm 11.19.1 và PostgreSQL 18.6.

Migration 019 dùng chung giờ lấy trước các thao tác ghi và trigger hoãn chỉ so tính nhất quán giữa các timestamp. Reproduction dùng khóa advisory fixture sau check ban đầu và transaction giữ mở sau khi hàm trả về. Cả hai đều commit FULFILLED sau expiry trên 019. Trên 020, lần chờ qua expiry ở ghi key và lần trì hoãn COMMIT đều rollback các ghi thương mại. Replay fulfillment lịch sử vẫn trả các ID cũ sau expiry.

Final Patch lấy giờ activation sau khi ghi assignment và ngay trước Entitlement. Receipt và event dùng cùng activation. Check cuối hàm và trigger hoãn dành riêng receipt mới đọc lại clock_timestamp(). Hàm đặt constraint về DEFERRED trước các lần ghi. Caller được tin cậy giữ chế độ đó tới COMMIT. Sau khi hàm trả về, caller có quyền ép IMMEDIATE có thể dời check sớm hơn. Check cuối không bảo đảm mốc durable commit dưới mọi độ trễ hệ thống.

Service tra receipt đã commit khi lời xác nhận lỗi hoặc không rõ kết quả. Giao dịch A giữ fact và event khi B rollback. Helper mới lấy advisory 725190133 và chỉ phân loại khi đúng payment canonical, generation, token, thiếu receipt và thời hạn đã hết theo giờ DB. Terminal review dừng retry. Nếu ghi metadata lỗi, payment chưa có receipt vẫn hiển thị. Key disclosure cần COMMIT đã xác nhận.

Với INSUFFICIENT_EVIDENCE và INCORRECT_DECLARATION, 019 trả candidate 1 → 1 dù profile có REJECTED. 020 trả 1 → 0. CONFLICT tiếp tục trả 1 → 0. Điều kiện sealed profile và APPROVED chịu ưu tiên của REJECTED. Restricted và Universal khóa phạm vi trả rỗng cho gói bị loại. Universal auto-switch giữ đúng thứ tự của các gói còn hợp lệ. READ COMMITTED áp dụng snapshot của statement. History, stock và ownership giữ nguyên.

SHA-256 migration 020 là `905ed65fc13bf4396a6411b94d1831347eda0768d848ec00aac2c95c876dd858`. Hai grants script và startup kiểm tra checksum, trigger và ACL. Helper chỉ được fixture cấp riêng. Dữ liệu nâng cấp có receipts, payment events, review verdicts, key reissue, lịch sử tài chính và retry được đối chiếu qua các ca populated. Chạy lại migration và grants không làm đổi snapshot nghiệp vụ.

| Lệnh | Exit | Tổng | Lá | Cha | Pass | Fail | Cancel | Skip | Todo |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| npm.cmd test trong snapshot 019 | 0 | 220 | 208 | 12 | 220 | 0 | 0 | 0 | 0 |
| TNS_FP_PRE=1 node --test test/final-patch-repro.cjs | 0 | 3 | 2 | 1 | 3 | 0 | 0 | 0 | 0 |
| TNS_FP_PRE=1 node --test test/final-patch-upgrade.cjs | 0 | 4 | 3 | 1 | 4 | 0 | 0 | 0 | 0 |
| node --test test/final-patch-boundaries.cjs | 0 | 3 | 2 | 1 | 3 | 0 | 0 | 0 | 0 |
| npm.cmd run build | 0 | — | — | — | — | — | — | — | — |
| npm.cmd test | 0 | 223 | 211 | 12 | 223 | 0 | 0 | 0 | 0 |
| npm.cmd run test:integration | 0 | 156 | 146 | 10 | 156 | 0 | 0 | 0 | 0 |
| node --test test/commerce.test.cjs | 0 | 22 | 21 | 1 | 22 | 0 | 0 | 0 | 0 |
| node --test test/gateway-startup.test.cjs | 0 | 26 | 25 | 1 | 26 | 0 | 0 | 0 | 0 |
| node --test --test-concurrency=1 test/database.test.cjs test/legacy-fulfillment-upgrade.test.cjs test/subscription-migration.test.cjs | 0 | 6 | 6 | 0 | 6 | 0 | 0 | 0 | 0 |
| node --test --test-concurrency=1 test/source-identity.test.cjs test/source-identity-review-safety.test.cjs | 0 | 17 | 16 | 1 | 17 | 0 | 0 | 0 | 0 |
| node --test --test-concurrency=1 test/subscription-catalog.test.cjs test/subscription-authorization.test.cjs | 0 | 41 | 38 | 3 | 41 | 0 | 0 | 0 | 0 |
| node --test --test-concurrency=1 test/gateway-transport.test.cjs test/protocol-usage.test.cjs | 0 | 52 | 49 | 3 | 52 | 0 | 0 | 0 | 0 |
| npm.cmd run check:secrets | 0 | — | — | — | — | — | — | — | — |
| git diff --check | 0 | — | — | — | — | — | — | — | — |

Dùng PostgreSQL disposable và NestJS thật cho thời gian, khóa, migration, ACL và HTTP. Transport dùng loopback và component tests. Archive có transcript timestamp/khóa, partition leaf/parent và mapping giữ đủ 220 mục gốc.

## Đối chiếu kịch bản

| Nhóm | Bằng chứng |
| --- | --- |
| A, B | Repro 019 và ca finalization 020 kiểm tra khóa sau check, delay COMMIT, snapshot trước/sau và history replay. Full suite giữ các ca pre-lock expiry, clock và purchase 5 → 4 → 4. |
| C, D | Commerce kiểm tra rollback, Admin reason, retry, COMMIT mất phản hồi, key disclosure và immutable history sau expiry. |
| E, F | Source Review thật tạo ba verdict, kiểm tra Restricted, locked Universal, auto-switch và eligibility của các gói còn lại. |
| G, H | Bản ghi thương mại và stock được đối chiếu sau rejection. Các suite Source Identity và Commerce giữ profile supersession, dispute, race và Gateway 503. |

## Ma trận nghiệm thu

| ID | Trạng thái | Bằng chứng |
| --- | --- | --- |
| FP01 | Bằng chứng cục bộ | Checkpoint và baseline. |
| FP02 | Bằng chứng cục bộ | Checkpoint và baseline. |
| FP03 | Bằng chứng cục bộ | Repro ghi và delay COMMIT trên 019. |
| FP04 | Bằng chứng cục bộ | Repro ghi và delay COMMIT trên 019. |
| FP05 | Bằng chứng cục bộ | Check cuối hàm và trigger hoãn với clock PostgreSQL. |
| FP06 | Bằng chứng cục bộ | Check cuối hàm và trigger hoãn với clock PostgreSQL. |
| FP07 | Bằng chứng cục bộ | Activation sau assignment và validity neo vào payment. |
| FP08 | Bằng chứng cục bộ | Activation sau assignment và validity neo vào payment. |
| FP09 | Bằng chứng cục bộ | Snapshot rollback giữ nguyên các bảng thương mại. |
| FP10 | Bằng chứng cục bộ | Snapshot rollback giữ nguyên các bảng thương mại. |
| FP11 | Bằng chứng cục bộ | Fact, event và claim giữ nguyên. |
| FP12 | Bằng chứng cục bộ | Fact, event và claim giữ nguyên. |
| FP13 | Bằng chứng cục bộ | Nghĩa vụ đọc được và helper phân loại theo token/thời gian. |
| FP14 | Bằng chứng cục bộ | Nghĩa vụ đọc được và helper phân loại theo token/thời gian. |
| FP15 | Bằng chứng cục bộ | Review terminal, replay an toàn và disclosure sau COMMIT. |
| FP16 | Bằng chứng cục bộ | Review terminal, replay an toàn và disclosure sau COMMIT. |
| FP17 | Bằng chứng cục bộ | Review terminal, replay an toàn và disclosure sau COMMIT. |
| FP18 | Bằng chứng cục bộ | Replay lịch sử, revoke và ownership. |
| FP19 | Bằng chứng cục bộ | Replay lịch sử, revoke và ownership. |
| FP20 | Bằng chứng cục bộ | Repro của cả hai rejection. |
| FP21 | Bằng chứng cục bộ | Repro của cả hai rejection. |
| FP22 | Bằng chứng cục bộ | APPROVED và REJECTED, dispute và supersession. |
| FP23 | Bằng chứng cục bộ | APPROVED và REJECTED, dispute và supersession. |
| FP24 | Bằng chứng cục bộ | APPROVED và REJECTED, dispute và supersession. |
| FP25 | Bằng chứng cục bộ | Restricted, locked Universal và auto-switch. |
| FP26 | Bằng chứng cục bộ | Restricted, locked Universal và auto-switch. |
| FP27 | Bằng chứng cục bộ | Snapshot commercial history và stock sau rejection. |
| FP28 | Bằng chứng cục bộ | Snapshot commercial history và stock sau rejection. |
| FP29 | Bằng chứng cục bộ | Snapshot commercial history và stock sau rejection. |
| FP30 | Bằng chứng cục bộ | Candidate chỉ đọc và barrier PostgreSQL. |
| FP31 | Bằng chứng cục bộ | Candidate chỉ đọc và barrier PostgreSQL. |
| FP32 | Bằng chứng cục bộ | Checksum tài liệu và migration. |
| FP33 | Bằng chứng cục bộ | Checksum tài liệu và migration. |
| FP34 | Bằng chứng cục bộ | Cài mới, populated và chạy lặp. |
| FP35 | Bằng chứng cục bộ | Cài mới, populated và chạy lặp. |
| FP36 | Bằng chứng cục bộ | Cài mới, populated và chạy lặp. |
| FP37 | Bằng chứng cục bộ | Role, PUBLIC, checksum và startup. |
| FP38 | Bằng chứng cục bộ | Role, PUBLIC, checksum và startup. |
| FP39 | Bằng chứng cục bộ | Role, PUBLIC, checksum và startup. |
| FP40 | Bằng chứng cục bộ | Mapping 220 mục và bảo toàn Task B/C. |
| FP41 | Bằng chứng cục bộ | Mapping 220 mục và bảo toàn Task B/C. |
| FP42 | Bằng chứng cục bộ | Gateway và Transport. |
| FP43 | Bằng chứng cục bộ | Gateway và Transport. |
| FP44 | Bằng chứng cục bộ | Build và các lượt validation. |
| FP45 | Bằng chứng cục bộ | Tài liệu, diff, manifest và ZIP review. |

AC27 có timestamp mới và check hoãn. AC28 có rollback qua hai mốc và terminal reason được lấy từ database. AC49 có verdict exclusion trên hai lý do không dispute, cộng control CONFLICT và giữ chính sách key. Review độc lập chưa được xác nhận.

Gói ngoài repo `Shop_TNS_Task_1.5.4D_Final_Patch_Review.zip` chứa correction diff và complete diff. Hai ZIP đã duyệt trước vẫn giữ nguyên. Correction sửa 15 tệp, thêm migration 020. Toàn bộ Task D sửa 16 tệp, thêm 4 tệp. Các thay đổi được giữ trong working tree, index sạch. Xem thiết kế Task D để biết giới hạn trusted fixture và quá trình commit.


# Task 1.5.4E — Execution Admission & Dispatch Authority

HEAD là `9078aad49007d9a5ea3c6358b833ee29b4756934` và parent `4a7b090d37c5de3f3a4f2df93d7212f71942b697`. Commit thực tế có subject “Verified Payment and Dedicated Fulfillment”. Working tree và index sạch trước triển khai. ZIP Task D Final Patch có SHA-256 `47c6a678c15d78c3ac85b31e38f47b79d4c635877431a4d141e27597e772a755`. CRC, 198 mục manifest và 165 tệp nguồn khớp. Migrations 001–020 và R01–R13 giữ nguyên. Baseline từ git archive đạt 223/223, gồm 211 lá và 12 cha. Môi trường Windows 11 Pro x64 10.0.26200, Node 24.22.0, npm 11.19.1 và PostgreSQL 18.6.

Migration 021 có SHA-256 `96c091561eda89d6a35bb03d4efa681a77941cd56d7c487e452bb9ba1b66fc39`. Admission nhận Identity, tạo identity execution bên trong process, chụp representation JSON rồi gắn digest. Candidate sơ bộ theo key policy được kiểm tra lại dưới khóa với đúng allocation, purchased rights và Source compatibility. Transaction ghi đồng thời request started và provenance bất biến. `SUBSCRIPTION_NOT_APPLICABLE` không tạo hàng Credit Billing. Mất ACK admission tra lại cùng ID ở chế độ lookup-only.

Dispatch dùng cùng request, execution, process và digest, kiểm tra committed admission, khóa execution rồi đọc lại Customer, key, Entitlement, Source, rights và policy. Deadline dựa trên clock_timestamp() sau chờ. Intent là transition single-use. Envelope credential mã hóa gắn theo Source, assignment và revision của allocation, được chuyển nội bộ cho ProviderService sau COMMIT xác nhận. Nếu COMMIT không rõ kết quả, connection bị loại và không có handoff. Intent chưa chứng minh đã gửi POST. Tài liệu thiết kế mô tả giới hạn đồng hồ, khóa, chứa dữ liệu và các phần Task F.

### Bằng chứng nghiệp vụ

- Một Customer mua ba gói trên ba allowance khác nhau. Ba lần chạy dùng đúng allocation và explicit model mapping. Mock loopback nhận ba POST. JSON và SSE đều hoàn tất với monitoring trong bộ nhớ. Hai allowance còn lại vẫn available. Không có thay đổi ở bảng Credit, Usage tài chính, ledger và financial evidence. Hàng request vẫn started.
- Profile bị reject sau khi admission làm dispatch bị từ chối. Restricted/Universal khóa giữ đúng scope, Universal auto-switch chọn gói còn đủ điều kiện ở admission mới. Invalid process ID, digest hoặc Customer đều bị chặn.
- Hai session tranh dispatch cho kết quả [1, 0]. Mất ACK dispatch giữ intent đã commit và gửi 0 POST. Replay không cấp envelope lần nữa. Admission mất ACK trả đúng durable identity. Lỗi ghi request hoặc execution giữ nguyên số request.
- Row lock làm deadline trôi qua trước dispatch và kết quả bị từ chối. Customer disable thắng row-lock race. Source disable thắng advisory race. Product/model disable, endpoint bị loại và Entitlement revoke được kiểm tra bằng thủ tục thật.
- Cài mới và upgrade 020 → 021 chạy bằng migration runner. Snapshot populated giữ payment, receipt, orders, keys, nguồn và dữ liệu tài chính. Cả hai grants scripts lặp lại. NestJS startup từ chối missing/checksum sai và quyền dispatch dư. Admin chỉ đọc metadata qua endpoint có guard. Gateway tiếp tục 503 sau xác thực.

### Validation

| Lệnh | Exit | Tổng | Lá | Cha | Pass | Fail | Cancel | Skip | Todo |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| npm.cmd test (snapshot Task D) | 0 | 223 | 211 | 12 | 223 | 0 | 0 | 0 | 0 |
| node --test test/execution-boundaries.cjs | 0 | 3 | 2 | 1 | 3 | 0 | 0 | 0 | 0 |
| npm.cmd run build | 0 | — | — | — | — | — | — | — | — |
| npm.cmd test | 0 | 227 | 215 | 12 | 227 | 0 | 0 | 0 | 0 |
| npm.cmd run test:integration | 0 | 159 | 149 | 10 | 159 | 0 | 0 | 0 | 0 |
| node --test test/commerce.test.cjs | 0 | 25 | 24 | 1 | 25 | 0 | 0 | 0 | 0 |
| node --test test/gateway-startup.test.cjs | 0 | 27 | 26 | 1 | 27 | 0 | 0 | 0 | 0 |
| node --test --test-concurrency=1 test/source-identity.test.cjs test/source-identity-review-safety.test.cjs | 0 | 17 | 16 | 1 | 17 | 0 | 0 | 0 | 0 |
| node --test --test-concurrency=1 test/subscription-catalog.test.cjs test/subscription-authorization.test.cjs | 0 | 41 | 38 | 3 | 41 | 0 | 0 | 0 | 0 |
| node --test --test-concurrency=1 test/gateway-transport.test.cjs test/protocol-usage.test.cjs test/transport-security.test.cjs | 0 | 52 | 49 | 3 | 52 | 0 | 0 | 0 | 0 |
| node --test --test-concurrency=1 test/database.test.cjs test/legacy-fulfillment-upgrade.test.cjs test/subscription-migration.test.cjs | 0 | 6 | 6 | 0 | 6 | 0 | 0 | 0 | 0 |
| node --test --test-name-pattern populated migration 015 to 016 test/source-identity-review-safety.test.cjs | 0 | 1 | 1 | 0 | 1 | 0 | 0 | 0 | 0 |
| node --test test/execution-upgrade.cjs (snapshot 020) | 0 | 2 | 1 | 1 | 2 | 0 | 0 | 0 | 0 |
| npm.cmd run check:secrets | 0 | — | — | — | — | — | — | — | — |
| git diff --check | 0 | — | — | — | — | — | — | — | — |

Lượt integration đầu tiên phát hiện assertion lịch sử đòi bảng subscription_executions chưa tồn tại. Ca đó giữ nguyên tên, 503 và zero POST, đồng thời kiểm tra cả snapshot của bảng mới trước và sau request. Logs chẩn đoán được giữ trong ZIP. Các ca nghiệp vụ, migration, startup và lock dùng PostgreSQL disposable. Transport dùng loopback hoặc component. Trace lưu `pg_blocking_pids()` cho advisory và transactionid. ZIP giữ nguyên mapping 223 mục gốc và các ca Task B/C/D. Root source, protected docs và migrations kiểm tra bằng byte và SHA-256.

## Đối chiếu kịch bản

| Nhóm | Bằng chứng |
| --- | --- |
| A | Ba gói, JSON/SSE, request started, attribution theo Source của từng gói và model mapping. |
| B | Restricted, locked Universal và fallback trước admission trong Commerce. Ordering, retired right, pending/legacy và reissue cũng được kiểm tra ở nhóm Task D và Catalog. |
| C | E kiểm tra Customer, Product/model, endpoint, Source, profile rejection và Entitlement revoke. Harness bổ sung kiểm tra stale evidence, credential revision, dispute, provider/adapter withdrawal và validity giới hạn. |
| D | Fault injection hai bảng, replay khớp và xung đột, mất ACK admission, Customer sai và body bị sửa sau admission. |
| E | Chỉ một claim, same-transaction admission bị chặn, expiry trước và sau row wait, giữ allocation gốc. |
| F | SQL gate ràng buộc process/digest và envelope, handoff chỉ sau COMMIT, case ACK mất không POST. |
| G | Mock thật cho JSON/SSE mới. Transport suite giữ backpressure, abort, lỗi 429, timeout, monitor failure, sanitization và terminal F01/F02. |
| H | Barrier thật cho Customer disable, Source disable, dispatch concurrent và deadline khi giữ API Key lock. Harness bổ sung quan sát key-policy change, key revocation, rejection trước admission và Entitlement revocation trong các session độc lập. |
| I | Clean, populated và lặp migration/grants, validator NestJS, HTTP 503 và scope fixture. |

## Ma trận nghiệm thu

| ID | Bằng chứng cục bộ |
| --- | --- |
| AC01 | HEAD, parent và 165 tệp khớp ZIP. |
| AC02 | 223 mục baseline và mapping trong archive. |
| AC03 | Blueprint và R01–R13 đối chiếu checksum. |
| AC04 | Các ca timing 020 và verdict Task D chạy lại. |
| AC05 | API Key xác thực thật trong ca ba gói. |
| AC06 | Row locks Customer/Key và disable race. |
| AC07 | FK tới canonical payment qua receipt và candidate interval. |
| AC08 | Clock mới sau wait, hồ sơ deadline. |
| AC09 | Historical pending/legacy bị loại trong candidate suite. |
| AC10 | Model sai bị từ chối và FK purchased model. |
| AC11 | Không dùng cổng new sale trong evaluator. Harness bổ sung chạy admission với purchased version đã retire và version mới đã publish. |
| AC12 | Allocation ID và Source đối chiếu trên ba request. |
| AC13 | FK ghép và kiểm tra historical owner cùng Customer. |
| AC14 | Profile/revision khớp readiness, kiểm tra qua predicate dùng chung. |
| AC15 | REJECTED loại candidate và chặn dispatch ở ca E. |
| AC16 | Compatibility 017 kiểm tra policy/evidence, deadline ràng buộc expiry. |
| AC17 | Chỉ owner chính xác được chấp nhận, các tranh chấp giữ nguyên. |
| AC18 | Endpoint thiếu bị từ chối và upstream mapping thật. |
| AC19 | Ba Restricted Key có đúng attribution riêng. |
| AC20 | Locked Universal từ chối fallback. |
| AC21 | Universal fallback và thứ tự candidate đã giữ. |
| AC22 | Component tự tạo request/execution/process UUID. |
| AC23 | Dữ liệu gửi khớp JSON snapshot dù caller sửa object. |
| AC24 | Hai INSERT cùng transaction. |
| AC25 | Fault injection hai bảng và kiểm tra count. |
| AC26 | Trigger immutable và FK ghép. |
| AC27 | Lookup replay trả cùng ID. |
| AC28 | Digest conflict bị từ chối. |
| AC29 | Lost ACK admission chỉ lookup cùng identity. |
| AC30 | Effective deadline lấy từ thời gian PostgreSQL và bounds. |
| AC31 | Giao dịch tạo admission còn mở không thể cấp dispatch. |
| AC32 | Dùng evaluator cùng allocation ngay trước intent. |
| AC33 | PostgreSQL row-lock wait tới expiry bị từ chối. |
| AC34 | Intent chỉ chuyển một lần. |
| AC35 | Barrier hai session cho [1, 0]. |
| AC36 | B đã tiêu thụ thì replay không cấp quyền. |
| AC37 | Lost ACK dispatch giữ intent và 0 POST. |
| AC38 | Envelope nội bộ chỉ được chuyển cho transport sau COMMIT. |
| AC39 | Wrong process/digest và deadline bị từ chối. |
| AC40 | Admin safe projection và secret scan. |
| AC41 | Fixture Execution tích hợp GatewayTransport hiện có. |
| AC42 | Mock JSON hoàn tất. |
| AC43 | Mock SSE hoàn tất. |
| AC44 | Transport gửi một lần, không remap sau admission. |
| AC45 | Stock sau ba execution vẫn 2. |
| AC46 | Billing classification không applicability và financial snapshot. |
| AC47 | Admin query có guard, Usage lọc Customer. |
| AC48 | Role thường thiếu quyền fixture. |
| AC49 | GET models và POST responses trả 503. |
| AC50 | Startup 021 kiểm tra checksum, PUBLIC và ACL. |
| AC51 | Checksum 001–020 giữ nguyên. |
| AC52 | Clean/populated migration và grants lặp. |
| AC53 | Snapshot populated đối chiếu các bảng hiện hữu. |
| AC54 | pg_blocking_pids xác nhận advisory và transactionid barriers. |
| AC55 | B/C/D, SSE/Transport và 223 test entries giữ đủ. |
| AC56 | Các lượt kiểm tra định lượng ở bảng validation. |
| AC57 | Secret scan và archive CRC, manifest và reconstruction. |
| AC58 | Giới hạn commit/network, không có runtime execution và Task F được ghi rõ. |

Các thay đổi giữ ở working tree với 15 tệp sửa, 3 tệp thêm, 0 tệp xóa. ZIP ngoài repo `Shop_TNS_Task_1.5.4E_Execution_Admission_Dispatch_Review.zip` có diff, logs, manifest và các trace. Phần kiểm tra E chưa cô lập từng biến thể race được liệt kê trong đặc tả. Coverage ở trên phân biệt ca end-to-end E với phần được kiểm tra qua predicate và regression hiện có. Dispatch intent không chứng minh provider đã nhận request. Task F xử lý kết quả durable, Usage và recovery. Chưa có xác nhận review độc lập cho Task E.


# Task 1.5.4E — Final Patch F01: Subscription Selection Timing

HEAD `9078aad49007d9a5ea3c6358b833ee29b4756934` có parent `4a7b090d37c5de3f3a4f2df93d7212f71942b697` và subject “Verified Payment and Dedicated Fulfillment”. Task E gốc có 16 tệp sửa, 3 tệp mới, 0 tệp xóa và index sạch. ZIP Task E SHA-256 `f422123feafa9e8c2d15184498849e5a53500fff27283896ef53d94893df3f3a` đã xác minh 199 mục manifest, 168 tệp source và 149 tệp bảo vệ. Checkpoint Task D gồm 165 tệp khớp bản đã duyệt. Migrations 001–021 cùng tài liệu R01–R13 đối chiếu từng byte. Baseline cô lập đạt 227/227 mục, 215 lá và 12 cha, trên Windows 11 Pro x64 10.0.26200, Node 24.22.0, npm 11.19.1 và PostgreSQL 18.6.

### Nguyên nhân và kết quả tái hiện

Migration 021 dùng `commerce_candidates_fixture()` cho liệt kê sơ bộ. Hàm discovery dùng `statement_timestamp()`. Truy vấn sau advisory lock có thể thấy một fulfillment vừa commit, nhưng mốc của statement bắt đầu trước activation loại gói đó trước vòng kiểm tra chính thức. Trên 021, ca A quan sát candidate qua statement mới nhưng admission trả rỗng và ghi 0 request. Ca B có hai gói nhưng chọn gói cũ dù gói mới hết hạn sớm hơn. Ca C bảo toàn việc từ chối Restricted khi gói hết hạn và Universal auto-switch chọn gói hợp lệ khác. Traces ghi query_start, activation, mốc trước COMMIT, admitted_at và chờ khóa qua pg_blocking_pids. Lần thu timestamp đầu bị PostgreSQL từ chối đọc bảng nội bộ. Harness sau đó dùng timestamp từ receipt trả về và giữ nguyên quyền role.

### Phạm vi migration 022

Migration 022 chỉ thay thân `subscription_admit_fixture`, giữ signature, owner, search path và ACL. Truy vấn cấu trúc ở hàm VOLATILE chạy sau advisory lock 725190133 và Customer/Key row locks. Trên READ COMMITTED, truy vấn đó lấy snapshot mới. Trình tự ưu tiên, expiry, thời điểm tạo và UUID giữ nguyên. Candidate mới được thấy nếu fulfillment đã commit trước khi lấy được lock. Mỗi allocation vẫn qua `subscription_execution_candidate()`, đọc trạng thái và clock_timestamp() sau row locks. Giới hạn purchased interval và deadline dispatch giữ nguyên. Discovery Task D giữ signature và statement-snapshot.

Phạm vi owner của API Key và preference, loại Subscription, publication status PUBLISHED/RETIRED và purchased Model Right được thể hiện trong truy vấn. Các phép kiểm tra còn lại nằm trong identity lock helper, bộ kiểm tra sau khóa và ràng buộc quan hệ của 021. Không dùng public-stock gate đối với allocation đã có chủ. Bảng đối chiếu đầy đủ nằm trong tài liệu thiết kế. [Thiết kế Task E](docs/task-1.5.4e-execution-admission-dispatch.md)

Trên 022, ca A ghi đúng một request và một execution dùng allocation của gói vừa commit. Ca B chọn đúng gói mới có expiry sớm hơn. Ca C chặn Restricted và locked Universal, còn auto-switch chọn gói đã mua còn hiệu lực. Ca bổ sung giữ Entitlement row lock đến expiry, sau đó admission từ chối và ghi 0 request. Fixture tie kiểm tra cả ưu tiên, thời điểm tạo và UUID khi expiry bằng nhau. Ca ba gói gửi ba POST JSON/SSE loopback trên đúng dedicated Sources, stock còn 2 và dữ liệu tài chính giữ nguyên. Ca tranh claim cho [1, 0], mất ACK gửi 0 POST, rejection sau admission bị deny mà không remap. Gateway giữ 503 sau xác thực.

Migration 022 SHA-256 `a95abad171b8e7b3ad2b0863b1bf805137dc590b7e4173f0bf7fde7d1677c3df`. Cài mới qua runner, upgrade populated 021 → 022 và chạy lặp cả hai grants scripts đã được kiểm tra. Upgrade đối chiếu dữ liệu trước/sau, bao gồm execution chưa có và đã có dispatch intent, deadline, receipt, payment, key và Entitlement đã revoke/expire. Các fixture lịch sử giữ Usage, Credit, profiles và retry metadata. Startup NestJS từ chối thiếu migration, checksum sai và PUBLIC grant dư trên hàm admission.

### Validation

| Lệnh | Exit | Tổng | Lá | Cha | Pass | Fail | Cancel | Skip | Todo |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| npm.cmd test (snapshot Task E) | 0 | 227 | 215 | 12 | 227 | 0 | 0 | 0 | 0 |
| TNS_E_FP_PRE=1 node --test test/admission-time-repro.cjs | 0 | 3 | 2 | 1 | 3 | 0 | 0 | 0 | 0 |
| node --test test/admission-time-focused.cjs | 0 | 3 | 2 | 1 | 3 | 0 | 0 | 0 | 0 |
| node --test test/admission-time-order.cjs | 0 | 3 | 2 | 1 | 3 | 0 | 0 | 0 | 0 |
| node --test test/admission-time-upgrade.cjs | 0 | 2 | 1 | 1 | 2 | 0 | 0 | 0 | 0 |
| npm.cmd run build | 0 | — | — | — | — | — | — | — | — |
| npm.cmd test | 0 | 230 | 218 | 12 | 230 | 0 | 0 | 0 | 0 |
| npm.cmd run test:integration | 0 | 161 | 151 | 10 | 161 | 0 | 0 | 0 | 0 |
| node --test test/commerce.test.cjs | 0 | 27 | 26 | 1 | 27 | 0 | 0 | 0 | 0 |
| node --test test/gateway-startup.test.cjs | 0 | 28 | 27 | 1 | 28 | 0 | 0 | 0 | 0 |
| node --test test/execution-boundaries.cjs | 0 | 3 | 2 | 1 | 3 | 0 | 0 | 0 | 0 |
| node --test --test-concurrency=1 test/database.test.cjs test/legacy-fulfillment-upgrade.test.cjs test/subscription-migration.test.cjs | 0 | 6 | 6 | 0 | 6 | 0 | 0 | 0 | 0 |
| node --test --test-concurrency=1 test/source-identity.test.cjs test/source-identity-review-safety.test.cjs | 0 | 17 | 16 | 1 | 17 | 0 | 0 | 0 | 0 |
| node --test --test-concurrency=1 test/subscription-catalog.test.cjs test/subscription-authorization.test.cjs | 0 | 41 | 38 | 3 | 41 | 0 | 0 | 0 | 0 |
| node --test --test-concurrency=1 test/gateway-transport.test.cjs test/protocol-usage.test.cjs test/transport-security.test.cjs | 0 | 52 | 49 | 3 | 52 | 0 | 0 | 0 | 0 |
| npm.cmd run check:secrets | 0 | — | — | — | — | — | — | — | — |
| git diff --check | 0 | — | — | — | — | — | — | — | — |

Ca database, business, migration và startup dùng PostgreSQL disposable và role hạn chế thực. Transport dùng loopback và component. Cả 227 mục cũ xuất hiện trong test inventory cuối.

## Đối chiếu kịch bản

| Nhóm | Bằng chứng |
| --- | --- |
| A | Repro 021, ca F01 chính thức và fixture bổ sung row-lock expiry. Có chứng cứ PostgreSQL về chờ advisory, transactionid và trật tự activation/commit. |
| B | Repro ordering, post-fix chọn expiry sớm hơn, locked Universal/Restricted, thử nghiệm creation/UUID tie và ưu tiên. |
| C | Predicate comparison, Commerce, Source/Catalog và harness boundaries của Task E. |
| D | Commerce Task E chạy admission/dispatch, rollback/replay/ambiguous ACK và transport. Snapshot stock và tài chính, production 503. |

## Ma trận nghiệm thu

| ID | Bằng chứng cục bộ |
| --- | --- |
| FP01 | Checkpoint, 168 tệp source và hai ZIP đã xác minh. |
| FP02 | 227 test entries baseline và mapping sang lượt cuối. |
| FP03 | Repro A denial và B chọn gói cũ trên 021. |
| FP04 | pg_blocking_pids xác nhận advisory và row-lock waits. |
| FP05 | A chọn fulfillment vừa commit. |
| FP06 | Truy vấn cấu trúc không dùng statement timestamp. |
| FP07 | Bộ kiểm tra clock_timestamp sau row wait. |
| FP08 | Expiry bị loại ở cả advisory wait và Entitlement wait. |
| FP09 | Earliest expiry, tie theo created_at/UUID và preferred. |
| FP10 | Ca C giữ Restricted/locked Universal và fallback phù hợp. |
| FP11 | So sánh predicates và suite eligibility. |
| FP12 | Không sửa hàm discovery Task D. |
| FP13 | Regression fault injection, replay và mất ACK admission. |
| FP14 | Execution/attribution snapshot giữ nguyên. |
| FP15 | Claim [1, 0] và không remap. |
| FP16 | JSON/SSE và handoff 021 chạy lại. |
| FP17 | Stock và financial snapshots. |
| FP18 | R01–R13 không đổi. |
| FP19 | 001–021 khớp checksum. |
| FP20 | Cài mới, nâng cấp populated và migration/grants lặp. |
| FP21 | Snapshot giữ intent, deadline và execution history. |
| FP22 | Actual NestJS startup từ chối sai checksum và ACL. |
| FP23 | Các test B/C/D và FP tiếp tục đạt. |
| FP24 | Gateway 503 và zero production POST. |
| FP25 | Build, regression và focused results. |
| FP26 | Secret scan, git diff check và whitespace của tệp mới. |
| FP27 | Tài liệu phân biệt timestamp, snapshot và giới hạn transaction. |
| FP28 | ZIP có diff thuận/ngược, logs, manifests, traces và scripts. |

AC08 có bằng chứng admission sau activation và từ chối expiry sau lock. AC21 có bằng chứng đổi kết quả chọn trên A/B, giữ fallback hợp lệ, ưu tiên, expiry và tie-break. Phạm vi fixture tiếp tục yêu cầu fulfillment và admission trong hai transaction riêng. Snapshot liệt kê lấy sau khóa chung, còn các row có thể mất điều kiện khi chờ khóa riêng và được kiểm tra lại ở evaluator. Production execution và durable Usage không nằm trong patch. Chưa có xác nhận review độc lập.

Correction sửa 14 tệp, thêm migration 022. Toàn bộ Task E sửa 16 tệp, thêm 4 tệp và xóa 0 tệp. Gói `Shop_TNS_Task_1.5.4E_Final_Patch_Review.zip` ngoài repo giữ hai diff độc lập. Hai ZIP được đối chiếu lúc bắt đầu vẫn nguyên vẹn. Working tree giữ toàn bộ thay đổi và index sạch.

# Task 1.5.4F — Usage Persistence & Gateway Integration

Checkpoint `3c06f4bcbb3c1f57f2582d1a2819e4b07ad13f84` có cha `9078aad49007d9a5ea3c6358b833ee29b4756934`. Cả 169 tệp của commit trùng byte với ZIP Task E đã duyệt. ZIP có SHA-256 `201256d0c0e7be7e9af14f2ce669af63a494ba4e846c8cc4c0483d637b2c8e74`, 209 tệp, 208 mục manifest. Git index sạch khi bắt đầu. Migrations 001–022 được xác minh nguyên byte.

Migration `023_subscription_monitoring.sql` có SHA-256 `5820c57efabe4f0873bb1de8aa4d14c123c809c866e0f6af1e0873de4e6d5360`. Migration tạo quan hệ outcome, finalization và retry theo execution cũ. Fixture dùng admission 022 và single-use dispatch từ Task E. GatewayTransport lưu quan sát chuẩn hóa sau khi kết thúc vòng đời JSON/SSE. Bằng chứng đã commit có thể được chốt bằng recovery sau khi transaction chốt live gặp lỗi. Định danh, thời điểm, số token và trạng thái tài chính lịch sử được giữ qua upgrade.

## Kết quả nghiệp vụ

- Ba gói mua độc lập gọi đúng ba dedicated Sources bằng Restricted Keys qua HTTP thật trên NestJS và mock loopback. Snapshot tiền, inventory và fulfillment giữ nguyên qua các request kiểm thử.
- Usage valid 1200/350/1550 và zero có bộ đếm chính xác. Missing, invalid và conflicting lưu NULL. Admin API trả tổng sát biên `18014398509481982` bằng chuỗi thập phân.
- Một lỗi chốt PostgreSQL sau commit outcome giữ bằng chứng. Recovery chốt execution đó. Tổng POST của recovery bằng 0. Replay sau mất xác nhận giữ terminal timestamp.
- Batch một tiếp tục chốt bốn execution trong khi một hàng lỗi nằm trong backoff. Thay worker vẫn dùng lịch retry cũ.
- Hai Customer chỉ thấy model và Usage theo phạm vi của họ. Universal auto-switch thấy union model đủ điều kiện. Source bị disable biến mất khỏi discovery và request đã gửi vẫn chốt với Source cũ.
- Child processes bị dừng sau commit admission, dispatch và outcome. Ba kết quả tương ứng là `DEADLINE_EXCEEDED_BEFORE_DISPATCH`, `EXECUTION_OUTCOME_UNKNOWN` và `TERMINAL_COMPLETED`. Cả ba mốc có tổng cộng một POST từ tiến trình đã quan sát outcome.

## Kiểm thử

Windows 11 Pro x64 10.0.26200, Node.js 24.22.0, npm 11.19.1, PostgreSQL 18.6 nhúng dùng database tạm và local mock provider. Suite full giữ nguyên toàn bộ 230 đường dẫn test active và thêm ba ca. Bảng dưới ghi số mục theo Node test runner, gồm cả leaf và parent. Các lượt đạt có exit 0 và fail/cancel/skip/todo đều bằng 0.

| Lệnh | Tổng đạt | Leaf | Parent |
| --- | ---: | ---: | ---: |
| `npm.cmd test` trong snapshot Task E | 230 | 218 | 12 |
| `npm.cmd test` | 233 | 221 | 12 |
| `npm.cmd run test:integration` | 163 | 153 | 10 |
| `node --test test/commerce.test.cjs` | 28 | 27 | 1 |
| `node --test test/gateway-startup.test.cjs` | 29 | 28 | 1 |
| `node --test --test-concurrency=1 test/gateway-transport.test.cjs test/protocol-usage.test.cjs test/transport-security.test.cjs` | 52 | 49 | 3 |
| `F01_CASE=populated execution migration 022 to 023`, kiểm thử tập trung trên `source-identity-review-safety.test.cjs` | 1 | 1 | 0 |

`npm.cmd run build`, `npm.cmd run check:secrets` và `git diff --check` được kiểm tra riêng. Lượt startup tập trung đầu tiên chạm timeout của child process trong khi các suite chạy song song. Lượt chạy riêng xác nhận lại startup. Ca replay mất xác nhận dùng adapter bỏ phản hồi SQL sau COMMIT đã được quan sát. Các ca SIGKILL dùng child process thật và checkpoint IPC. Các ca race dùng khóa PostgreSQL thật.

## Phạm vi tệp và hồ sơ review

19 tệp sửa, 6 tệp thêm, 0 tệp xóa. Index Git giữ sạch. Các thay đổi gồm:

- Migration mới `023_subscription_monitoring.sql`, `deploy/least-privilege.sql`, `deploy/source-admin-privileges.sql` và `src/admin/privileges.ts`.
- `src/application.ts`, `src/gateway/execution.ts`, `src/gateway/fixture-execution.ts`, `src/gateway/transport.ts` và factory mới `src/gateway/fixture-application.ts`.
- `src/usage/usage.module.ts`, `src/admin/management.ts` và hai thành phần mới `src/usage/subscription-monitoring.ts`, `src/usage/subscription-recovery.ts`.
- Kiểm thử `commerce.test.cjs`, `gateway-startup.test.cjs`, `legacy-fulfillment-upgrade.test.cjs`, `source-identity-review-safety.test.cjs`, `subscription-authorization.test.cjs`, `subscription-migration.test.cjs` và script mới `subscription-interruption-child.cjs`.
- README, IMPLEMENTATION, READINESS, STAGING và tài liệu thiết kế mới.

ZIP `Shop_TNS_Task_1.5.4F_Usage_Persistence_Gateway_Integration_Review.zip` nằm ngoài repo. Hồ sơ có complete.diff, manifest, hash migrations, test inventory, evidence và danh sách tệp. Tài liệu thiết kế chứa ERD, cơ chế chốt và replay, khóa, ma trận kịch bản và AC01–AC62. [Thiết kế Task F](docs/task-1.5.4f-usage-persistence-gateway-integration.md)

Giới hạn đã ghi gồm PostgreSQL outage, một quan sát đến muộn và phạm vi bộ kiểm thử. Discovery sau đợi khóa được bảo vệ bằng cùng evaluator đã kiểm tra thời gian ở Task E. Kiểm thử mới kiểm tra thay đổi eligibility trực tiếp. Race live/recovery có kiểm tra recovery sau lỗi chốt, replay live và hai worker cạnh tranh. Gateway thông thường duy trì 503 sau xác thực. Hồ sơ dành cho review độc lập và quyết định tiếp theo trong Task G.

# Task 1.5.4F — Final Patch F01/F02: Outcome Visibility & Execution Consistency

HEAD `3c06f4bcbb3c1f57f2582d1a2819e4b07ad13f84`, cha `9078aad49007d9a5ea3c6358b833ee29b4756934`, subject `Execution Admission and Dispatch Authority`. Bản Task F gốc còn trong working tree. Cả 175 tệp khớp ZIP Task F gốc (SHA-256 `5c4c0a3550f780e3953562a690c7c54de12481bdbaaae8f2b9aff47fcb06a338`, 198 tệp, 197 mục manifest). ZIP Task E và 169 tệp commit được đối chiếu. Migrations 001–023 giữ nguyên từng byte.

## F01 — Quan sát và kết quả đã chốt

Trên 023, fixture tạo quyết định recovery `EXECUTION_OUTCOME_UNKNOWN` và ghi outcome completed đến muộn với 1200/350/1550. PostgreSQL giữ cả hai. Cả ba API Admin chỉ có `late_evidence=true` cùng request đã chốt. Đây là kịch bản trạng thái synthetic kết hợp PostgreSQL thật và HTTP Admin đã xác thực.

Migration 024 `ddebde9dd6828f8c595c6ae19492d505a0074277de22aee77c97efd30a1fde2a` bổ sung cột JSONB `observed_outcome`. Ba API Admin dùng cùng view. Cột giữ metadata chuẩn hóa của bằng chứng và biểu thị quan hệ thực của finalization. Bằng chứng chờ chốt và đến muộn có `applied_to_request=false`. Trạng thái đã chốt dựa trên chính bằng chứng có `true`. Request legacy và execution thiếu bằng chứng trả NULL. Token được đưa sang text từ BIGINT, gồm cả tổng `18014398509481982`.

Lịch sử finalized giữ nguyên status, token và timestamp. Gateway runtime chỉ có cột cũ. Customer Usage giữ hợp đồng và cô lập hiện có. Các quyền ghi và giám sát execution thuộc fixture tổng hợp.

## F02 — Giao dịch được kiểm thử

- Hai lượt xử lý tranh cùng execution ID tại PostgreSQL. Mỗi lượt gọi GatewayTransport, một lượt nhận envelope đã commit, ProviderService gửi một POST thật tới mock loopback. Có một outcome và một bản chốt. Recovery thêm 0 POST. Fixture giữ nguyên guard handle một lần.
- Live finalize giữ khóa thì worker SKIP LOCKED. Recovery giữ khóa thì live finalize đợi `transactionid`, sau commit trả replay tương đương. Hai chiều lưu một kết quả và giữ completed_at.
- Khi dispatch giữ khóa trước, worker bỏ qua rồi phân loại intent sau COMMIT. Khi closure hoặc bằng chứng pre-dispatch đặt trước, application fixture từ chối dispatch. Attribution giữ nguyên và POST bằng 0.
- Discovery đợi commerce để thấy fulfillment sau commit, loại model hết hạn và loại model từ Source bị disable. Đợi hàng Source cho thấy interval hết hạn bị loại khi đánh giá tiếp tục, giữ model còn đủ điều kiện. Restricted, Universal khóa và auto-switch có scopes tương ứng. Discovery dùng operation bảo vệ trực tiếp để điều phối khóa. HTTP discovery tiếp tục chạy trong test tích hợp.

## Ma trận Final Patch

| Tiêu chí | Bằng chứng |
| --- | --- |
| FP01 | SHA-256 và CRC của hai ZIP, manifest, đối chiếu Git HEAD và working tree trước sửa. |
| FP02 | `npm.cmd test` chạy 233 mục trong snapshot Task F gốc. |
| FP03 | Repro 023 lưu valid completed đến muộn và xác nhận ba API Admin thiếu observed metadata. |
| FP04 | F01 HTTP đọc status, lý do, Usage state, HTTP status, duration, thời điểm và version của bằng chứng. |
| FP05 | Outcome completed đến muộn hiển thị cạnh finalized incomplete. |
| FP06 | Migration dùng liên kết `outcome_request_id`; test phân biệt pending, applied và late. |
| FP07 | SQL snapshot trước/sau late evidence kiểm tra status, token và completed_at. |
| FP08 | Admin JSON giữ tổng biên 18014398509481982 dưới dạng chuỗi. |
| FP09 | HTTP kiểm tra zero chuỗi và bộ đếm NULL. |
| FP10 | Cả ba API Admin trả cùng observed outcome cho cùng execution. |
| FP11 | F01 HTTP kiểm tra legacy NULL, Customer API tiếp tục hiển thị metadata gốc. |
| FP12 | ACL test chặn gateway đọc cột mới và chặn Admin đọc bảng bằng chứng. |
| FP13 | F02-A ghi nhận hai phiên có wait chain trên commerce lock. |
| FP14 | Mock loopback đếm một POST qua ProviderService. |
| FP15 | Truy vấn theo request ID xác nhận một outcome và một finalization. |
| FP16 | Attempt thua được từ chối. Snapshot giữ attribution và kết quả winner. |
| FP17 | F02-B giữ giao dịch live mở khi worker bỏ qua hàng bị khóa. |
| FP18 | F02-B giữ giao dịch recovery mở, xác minh live chờ transactionid rồi replay. |
| FP19 | F02-C gọi FixtureExecution sau closure hoặc khi đã có outcome pre-dispatch. |
| FP20 | F02-D bắt đầu discovery trước fulfillment, đợi commerce và thấy model sau COMMIT. |
| FP21 | PostgreSQL chờ qua expires_at dưới commerce lock và Source row lock, kết quả loại model hết hạn. |
| FP22 | Source disable commit trước discovery, kết quả giữ model độc lập. |
| FP23 | Hai Subscriptions trùng quyền cho một public ID. Test cả Restricted, Universal lock và auto-switch. |
| FP24 | Bộ đếm mock không tăng khi recovery hay discovery chạy. |
| FP25 | Test inventory đối chiếu đủ 233 mục ban đầu và các ca Task B/C/D/E/F. |
| FP26 | Giữ admission, transport, fulfillment và recovery, cùng hành vi dedicated allocation. |
| FP27 | Snapshot execution, payment, inventory và financial facts trong discovery và HTTP business tests. |
| FP28 | Manifest đối chiếu SHA-256 từng migration 001–023 với bản Task F gốc. |
| FP29 | Clean migration, 023 → 024 có dữ liệu và lặp migration/grants trên PostgreSQL. |
| FP30 | Snapshot lịch sử billing ở fixture legacy, sáu trạng thái monitoring và retry metadata ở fixture 023. |
| FP31 | Startup NestJS thật từ chối 024 thiếu hoặc sai checksum và cấp observed_outcome vượt quyền. |
| FP32 | Test HTTP maintenance xác thực trước 503. |
| FP33 | Kết quả thực tế trong mục Kiểm thử Final Patch và validation logs. |
| FP34 | Build, scan nguồn, scan ZIP và kiểm tra whitespace. |
| FP35 | Tài liệu thiết kế có bảng trạng thái, quan hệ applied và giới hạn late. |
| FP36 | ZIP có repro trước sửa, traces sau sửa, hai diff, manifests và kiểm tra hash tái dựng. |

AC32, AC33, AC43, AC48 và AC51 có bằng chứng cập nhật trong ma trận Task F. [Thiết kế Task F](docs/task-1.5.4f-usage-persistence-gateway-integration.md)

## Kiểm thử Final Patch

Windows 11 Pro x64 10.0.26200, Node 24.22.0, npm 11.19.1 và PostgreSQL 18.6 cục bộ tạm thời. Các lượt độc lập trong bảng có exit 0. Những mục trích từ suite cha kế thừa exit 0 của suite đó. Fail, cancel, skip và todo đều bằng 0.

| Lệnh hoặc mục kiểm thử | Đạt | Leaf | Parent |
| --- | ---: | ---: | ---: |
| `npm.cmd test` trong snapshot Task F gốc | 233/233 | 221 | 12 |
| Build và `node --test test/commerce.test.cjs` trong repro 023 cô lập | 2/2 | 1 | 1 |
| `node --test --test-reporter=tap test/commerce.test.cjs` trong bản chẩn đoán cô lập các ca F01/F02 mới | 10/10 | 9 | 1 |
| `npm.cmd test` | 244/244 | 232 | 12 |
| `npm.cmd run test:integration` | 173/173 | 163 | 10 |
| Commerce trong integration | 37/37 | 36 | 1 |
| Startup NestJS trong full regression | 30/30 | 29 | 1 |
| `F01_CASE=populated monitoring migration 023 to 024` và `node --test test/source-identity-review-safety.test.cjs` | 1/1 | 1 | 0 |

`npm.cmd run build`, `npm.cmd run check:secrets` và `git diff --check` đạt với exit 0. Các ca tài chính legacy và execution 023 có dữ liệu được so sánh qua hai fixture nâng cấp riêng. Hội đủ 233 mục gốc và 11 mục active mới. Bộ kiểm thử concurrency dùng volatile evaluator và khóa PostgreSQL thật. Bản chẩn đoán chỉ chạy chín ca mới thuộc Commerce. Các ca mới cũng có mặt trong hai suite chính.

Correction sửa 15 tệp, thêm migration 024 và xóa 0 tệp. Tệp sửa gồm IMPLEMENTATION, README, tài liệu thiết kế Task F, bốn tệp trong deploy, hai tệp trong src/admin và sáu tệp kiểm thử hiện hữu. Tổng thay đổi so với Task E gồm 19 tệp sửa, 7 tệp mới và 0 tệp xóa. Git index sạch.

Hồ sơ `Shop_TNS_Task_1.5.4F_Final_Patch_Review.zip` nằm ngoài repo. `final-patch.diff` tái dựng bản Task F gốc và `complete.diff` tái dựng commit Task E khi áp dụng ngược từ nguồn cuối. Các ZIP trước được giữ nguyên. Gateway thường tiếp tục maintenance 503 sau xác thực. Kết quả và hồ sơ dành cho review độc lập.

# Task 1.5.4G — End-to-end Business Acceptance

Checkpoint `fed7131cf1fec682686072f95cbfc3629805ab96` có cha `3c06f4bcbb3c1f57f2582d1a2819e4b07ad13f84` và subject `Usage Persistence and Gateway Integration`. Cả 176 tệp nguồn khớp byte với ZIP Task F Final Patch gồm 209 tệp và 208 mục manifest. SHA-256 ZIP là `27ac8399cdd88c6eb24a1b8305457b605116b1176a025089c42a6ebd4ffad9ac`. Baseline Git archive cô lập đạt 244/244. Migrations 001–024 giữ nguyên từng byte.

Suite G01–G16 chạy hai graph NestJS trên cùng PostgreSQL tạm và mock loopback. Admin HTTP provision Category, Product, Tier, public model, versions, Customer và Source identity/evidence. Checkout và verified synthetic payment chạy qua role fixture. Fulfillment trả default Restricted Key qua callback sau commit. Key đó thực thi JSON/SSE từ dedicated Source, rồi Customer và Admin đọc Usage đã chốt.

## Kết quả nghiệp vụ và nhất quán

- G01 giữ 600 giây và stock 1 → 0 → 0, Customer nhận một ACTIVE Subscription và một Restricted Key. G02 đo stock 5 → 4 → 3 → 2 → 2 cho ba Plan chồng lấn. Ba gói có payment, allowance và key riêng. G03 xác minh canonical aliases, G04 có một checkout thắng khi hai phiên tranh cùng allowance.
- G05 dùng worker thật và revision hold 3 giây để quan sát 3 → 0 → 1 → 2. Uncertain exposure giữ claim đến nonpayment. G06 xác minh duplicate, hai payment transactions cạnh tranh, validity theo succeeded_at và obligation khi allowance đã cấp người khác.
- G07 rollback khi ghi event FULFILLED lỗi. Verified fact và nghĩa vụ còn đọc được. Processor mới hoàn tất Order gốc. G08 reissue generation 2 giữ cùng allocation và revoke key cũ.
- G09–G11 xác minh scopes, preferred/expiry ordering, retired sale, expiry, revoke và Source ineligibility. Request đang chạy vẫn chốt attribution gốc khi Source bị disable.
- G12 kiểm tra 11 kết quả JSON/SSE, body bounds và exact Usage. G13 upstream 429 gửi một POST và giữ nguyên stock, allocation và các bảng commerce. G14 kiểm ba điểm SIGKILL, tranh cùng execution và retry sau lỗi metadata. Recovery thêm 0 POST.
- G15 đối chiếu Order-to-Usage qua API Admin và Usage của hai Customer. Late evidence applied=false giữ nguyên timestamp đã chốt. G16 với fulfilled packages vẫn trả 503 sau auth ở hai endpoint thường, 401 cho thiếu/sai key và không tạo execution hay POST.

Truy vấn invariant trả 0 mismatch trong 16 ca. Các mốc stock, event/timestamp, PID chờ khóa và snapshot kiểm tra thêm inventory, quyền sở hữu, payment, lifecycle và Usage. Tài liệu ghi đủ R01–R13, P01–P36, G01–G16 và AC01–AC56. [Hồ sơ nghiệm thu Task G](docs/task-1.5.4g-end-to-end-acceptance.md)

G-ENV01 là lỗi test fixture ban đầu. NestApplication.get với provider vắng mặt ở G16 làm tiến trình test thoát. Kiểm bằng ModulesContainer cho phép xác minh provider vắng mặt và cleanup bình thường. Log exit 1 ban đầu được giữ. Lượt chạy lại xác minh G16. Trong phạm vi đã thực thi không phát hiện lỗi application hoặc sai lệch dữ liệu mới.

Production Gateway ở MAINTENANCE, real payment ở DISABLED và commercial release ở NOT APPROVED. Provider/Agent thật, chữ ký và finality payment, tính độc lập allowance, commercial authorization, Source Health, tải, vận hành và Q01–Q08 vẫn cần đánh giá bên ngoài. Task 1.5.5 cần review Task G và phê duyệt riêng.


## Kiểm thử và hồ sơ review

Windows 11 Pro x64 10.0.26200, Node 24.22.0, npm 11.19.1 và PostgreSQL 18.6 disposable loopback. Bảng tổng hợp các lượt exit 0. Fail/cancel/skip/todo đều bằng 0.

| Lệnh | Đạt | Leaf | Parent |
| --- | ---: | ---: | ---: |
| npm.cmd test trong snapshot Task F | 244/244 | 232 | 12 |
| node --test test/shop-tns-e2e.test.cjs | 17/17 | 16 | 1 |
| npm.cmd test | 261/261 | 248 | 13 |
| npm.cmd run test:integration | 190/190 | 179 | 11 |

Build, secret scan và whitespace check đạt. Suite full giữ đủ 244 mục cũ và thêm 17 mục. Log chẩn đoán G-ENV01 giữ kết quả exit 1 trước khi đổi phương thức kiểm graph.

Sửa 4 tệp và thêm 3 tệp. Không có tệp xóa. ZIP Shop_TNS_Task_1.5.4G_End_to_End_Acceptance_Review.zip nằm ngoài repo. Manifest và complete.diff dùng để xác minh byte-for-byte hai checkpoint. Git index sạch.

# Task 1.5.5A — Upstream Capability Audit, Transparent Gateway & Usage Attribution Preparation

## Phạm vi và bằng chứng

HEAD `3ca2f26fefa2ff500af3376f55f0bc8f9f361e19`, parent `fed7131cf1fec682686072f95cbfc3629805ab96`, subject `End-to-end Business Acceptance`. Tree và index sạch lúc bắt đầu. Đã xác minh CRC, SHA-256, 205 mục manifest trong ZIP Task G và đối chiếu 179 tệp nguồn đã commit theo byte. Baseline chạy từ `git archive HEAD` tách riêng. Toàn bộ migrations 001–024 khớp byte. Bản ghi, thời điểm và quyết định lịch sử Task G được giữ trong hồ sơ cũ. [Audit và ma trận phụ thuộc](docs/task-1.5.5a-upstream-capability-audit.md)

Bộ W01–W08 dùng lại graph isolated NestJS, PostgreSQL tạm, quyền fixture, thanh toán tổng hợp và loopback provider. Kiểm model mapping, input/instructions, tools và call IDs, client-managed history, reasoning, SSE phát tăng dần, terminal, exact/nullable Usage và lỗi. Workload W06 cho thấy Gateway truyền `previous_response_id` sang Source của admission mới. Mock trả 404 sau khi Universal chuyển Source. Execution cũ giữ attribution. Cần quyết định ownership/affinity trước thử nghiệm stateful của Task C. Ordinary Gateway giữ 503 sau xác thực. Task A chỉ ghi nhận bằng chứng cục bộ. [Hợp đồng TG01–TG12 và continuity](docs/task-1.5.5-transparent-gateway-contract.md) · [Ma trận protocol và W01–W08](docs/task-1.5.5-agent-compatibility-matrix.md)

Ba stage tương lai tách direct control, Gateway cô lập và native Agent. So semantics và terminal cùng model/config, ghi correlation theo từng lượt, rồi đối chiếu provider export theo scope/window độc lập. Không dùng kết quả phản hồi hay số token do Gateway lưu để kết luận account-level Usage. Provider evidence và khả năng độc lập allowance hiện `NOT_VERIFIED`. Task B cần review độc lập, duyệt provider/adapter, quyền API, endpoint, model, model mapping, số request, input/output, thời lượng, chi phí, evidence/retention và cleanup. Task C cần chọn state policy và client/version. Task D cần scope/reader/correlation thật. Task E tổng hợp release gaps. [Kiến trúc, ngân sách và roadmap](docs/task-1.5.5-real-upstream-test-plan.md) · [Phép đo, confidence và mẫu báo cáo](docs/task-1.5.5-quota-attribution-plan.md)

## Xác minh thực chạy

Windows 11 Pro x64 10.0.26200 (25H2), PowerShell 5.1.26100.9444, Node.js 24.22.0, npm 11.19.1, embedded PostgreSQL 18.6, Git 2.50.0.windows.1. Snapshot baseline và snapshot cuối dùng dependencies đã cài qua junction, database test riêng tại loopback và không chép các tệp môi trường cục bộ. Dùng giờ Asia/Saigon cho ngày hồ sơ 28/11/2026.

| Lệnh | Exit | Đạt/Tổng | Lá | Cha | Fail/Cancel/Skip/Todo | Giây runner |
| --- | ---: | ---: | ---: | ---: | --- | ---: |
| `npm.cmd test (snapshot Git Task G)` | 0 | 261/261 | 248 | 13 | 0/0/0/0 | 480.876 |
| `node --test test/agent-contract.test.cjs` | 0 | 24/24 | 22 | 2 | 0/0/0/0 | 14.458 |
| `node --test --test-concurrency=1 test/gateway-transport.test.cjs test/protocol-usage.test.cjs test/sse.test.cjs test/sanitize.test.cjs test/transport-security.test.cjs` | 0 | 78/78 | 74 | 4 | 0/0/0/0 | 5.292 |
| `node --test test/commerce.test.cjs` | 0 | 37/37 | 36 | 1 | 0/0/0/0 | 143.983 |
| `node --test test/shop-tns-e2e.test.cjs` | 0 | 17/17 | 16 | 1 | 0/0/0/0 | 35.693 |
| `npm.cmd test` | 0 | 285/285 | 270 | 15 | 0/0/0/0 | 528.080 |
| `npm.cmd run test:integration` | 0 | 214/214 | 201 | 13 | 0/0/0/0 | 333.368 |

Build standalone, secret scan và whitespace kiểm từ các lệnh `npm.cmd run build`, `npm.cmd run check:secrets` và `git diff --check`. Xem mã thoát và log trong `review/validation`. Node test inventory giữ tên nhóm và ca lá. suite full/integration chỉ thêm contract Agent.

## Ma trận nghiệm thu Task A

| ID | Trạng thái | Bằng chứng |
| --- | --- | --- |
| AC01 | Đạt | HEAD/parent/subject, ZIP Task G, 179 tệp khớp byte. |
| AC02 | Đạt | Snapshot Task G đạt 261/261. Inventory xác minh cả 261 mục vẫn chạy trong full mới. |
| AC03 | Đạt | 24 SHA-256 khớp archive Task G, baseline và nguồn cuối. |
| AC04 | Đạt | Blueprint R01–R13, P01–P36, Final Patches và hồ sơ Q01–Q08 được đối chiếu với nguồn Task G. |
| AC05 | Đạt | Ma trận KEEP/EXTEND/ISOLATE/DEFER theo file, entry point và giới hạn. |
| AC06 | Đạt | Audit, G16 và W01 chỉ ra graph ordinary và fixture synthetic riêng. |
| AC07 | Đạt | Mẫu hồ sơ và ba ứng viên trên tài liệu. Quyền test và thương mại còn chờ. |
| AC08 | Đạt | Ma trận 20 năng lực với evidence và phép thử tiếp theo. |
| AC09 | Đạt | Trạng thái ma trận tách bằng chứng local, tài liệu và xác minh thực. |
| AC10 | Đạt | Phân tích stateless, history, tool result, response reference, file/conversation. |
| AC11 | Đạt trong mock | W06 hai Source cùng Customer, continuation cùng Source thành công, khác Source trả 404 và giữ attribution lịch sử. |
| AC12 | Đạt | W01–W08 có JSON test data, assertions, giới hạn và yêu cầu xác minh thật. |
| AC13 | Đạt | Agent contract chạy qua loopback HTTP, PostgreSQL tạm và app fixture thật. |
| AC14 | Đạt | Transport/protocol, Task G và W01–W08 kiểm JSON/SSE. |
| AC15 | Đạt | G12–G15, commerce F và W08 kiểm exact/zero/NULL, durable finalization và metadata recovery. |
| AC16 | Đạt về thiết kế | Stage 2 private ingress/egress, test principal/authority/Source và DB riêng chờ phê duyệt. |
| AC17 | Đạt về thiết kế | Quy trình direct/Gateway đo trước–sau và nối provider correlation. |
| AC18 | Đạt về thiết kế | Canonical quota scope, window, meter, export, quyền đọc và bằng chứng độc lập. |
| AC19 | Đạt về thiết kế | Development Agent, activity ngoài test, reset, delay, rounding và scope ambiguity. |
| AC20 | Đạt về thiết kế | Phiếu duyệt provider/model, tối đa request/token/thời lượng/chi phí và điều kiện dừng. |
| AC21 | Đạt | Quyền thương mại có gate riêng trong hồ sơ ứng viên và roadmap. |
| AC22 | Đạt | Chỉ chạy synthetic; tài liệu công khai là nguồn đánh giá bên ngoài. |
| AC23 | Đạt | Ordinary app kiểm xác thực/rate guard và 503, chạy lại G16/W01. |
| AC24 | Đạt | Manifest đối chiếu ứng dụng, grants và migrations theo byte với Task G. |
| AC25 | Đạt | Log, exit code, inventory và số mục full/integration trong hồ sơ. |
| AC26 | Đạt | Build, secret scan và whitespace exit 0. Patch kiểm whitespace cả các tệp mới. |
| AC27 | Đạt | ZIP kèm verifier CRC, size/SHA-256, diff hai chiều, reconstruction và test inventory. |
| AC28 | Đạt | Roadmap B–E, dependency, continuity/correlation gaps và các quyết định của Owner. |
| AC29 | Đạt | Bảng TG01–TG12 đối chiếu test, component và phép kiểm thực tế còn lại. |
| AC30 | Đạt về thiết kế | Cùng model/workload/scope theo phê duyệt, window và request ID riêng cho direct/Gateway. |
| AC31 | Đạt | Mẫu attribution đã sanitize và ví dụ synthetic. |
| AC32 | Đạt | Usage/quota thực `NOT_VERIFIED`; Stage B–E chờ. |

## Tệp thay đổi và review

- Sửa `IMPLEMENTATION.md`, `scripts/test-maintenance.cjs` và `test/shop-tns-e2e-fixtures.cjs`. Fixture mặc định của Task G tiếp tục dùng response hiện hữu. Handler tùy chọn chỉ dùng cho mock loopback.
- Thêm `test/agent-contract.test.cjs`, `test/fixtures/agent-workloads/workloads.json` và năm tài liệu Task 1.5.5/1.5.5A liên kết ở trên. Tổng cộng 3 sửa, 7 thêm, 0 xóa. App, migrations, grants và lịch sử tài liệu được bảo vệ trong archive.
- ZIP review ngoài repo chứa source, diff, manifest, logs, test inventories, evidence và verifier độc lập. Task A chưa có Independent Technical Reviewer acceptance. Chưa chạy inference, thanh toán, native Agent thật hoặc phép đo account-level Usage.

Trong bước chuẩn bị snapshot cuối, lệnh PowerShell sao chép thư mục fixture báo đích đã tồn tại. Tệp fixture có đủ và được đối chiếu byte với bản chuẩn bị. Kết quả build và test chỉ lấy từ các lần thực chạy.

# Task 1.5.5B.1 — Provider Approval & Isolated Upstream Test Harness

## Checkpoint và kết quả

Task A đã commit tại `57f425df374b9fb55d063422e316c765d8c3b191`, parent `3ca2f26fefa2ff500af3376f55f0bc8f9f361e19`, subject `Upstream Capability Audit and Test Preparation`. Trước sửa, tree và index sạch. ZIP Task A có SHA-256 `248b486180bf1524ede3d47c2dfa96f01eb98325387a65a2f29f698bdedc5f26`, 215 tệp và 214 mục manifest. CRC và 186 tệp đã commit khớp byte. Cả 24 migrations khớp byte với checkpoint. Baseline chạy từ snapshot `git archive HEAD` tách riêng, dùng dependencies đã cài qua junction. Giữ nguyên ứng dụng thường, grants, migrations, W01–W08, R01–R13, P01–P36, TG01–TG12 và Q01–Q08.

B.1 thêm preflight và harness chỉ test. Manifest mặc định `NOT_APPROVED`. Preflight kiểm approval, thời gian, scope, endpoint HTTPS được duyệt, model, run budget và cost control reference. Shape hợp lệ vẫn disabled. Chỉ dùng `TEST_UPSTREAM_BASE_URL` và `TEST_UPSTREAM_MODEL` cho preflight. `TEST_UPSTREAM_API_KEY` dành cho bước được duyệt sau. Không nhập secret hoặc runtime config từ app. Local run tái sử dụng GatewayTransport, UpstreamPolicy, ProviderService, SourceCredentials và parser/Usage hiện có, mock pin vào 127.0.0.1. Authority trong bộ nhớ chỉ để thử transport. Regression riêng tiếp tục dùng graph NestJS/fixture/PostgreSQL thực trên loopback.

A-F01 được giữ trong tài liệu và giới hạn thiết kế một test identity, một model, một Source. W06 giữ bằng chứng route khác có thể làm gãy continuation. A-F02 có collector allowlist loại trùng, sai shape và credential echo. Báo cáo chứa request/response aliases HMAC, Shop correlation IDs, HTTP/outcome/latency và Usage decimal strings hoặc NULL. CLI ghi hai report tổng hợp vào `.test-data/upstream-harness`. Confidence giữ `NOT_VERIFIED`. [Kiến trúc, component reuse, kịch bản và kế hoạch attribution](docs/task-1.5.5b1-isolated-upstream-test-harness.md) · [Runbook PowerShell](docs/task-1.5.5b1-windows-runbook.md)

B.2 chờ Independent Technical Review và explicit Owner approval của API scope, provider/adapter, endpoint/model, workload, trần request/input/output/time/cost, evidence retrieval, retention và cleanup. B.3 có thiết kế authority riêng cho admission/dispatch commit một lần, immutable Source/revision, grants hẹp và metadata-only recovery. Cần review schema/role/ingress/egress trước triển khai. Authenticated Gateway thông thường vẫn 503. Technical testing và commercial authorization có gate riêng. Chưa có provider inference, account-level Usage/quota hoặc B.3 thực.

## Kiểm thử thực chạy

Windows 11 Pro x64 10.0.26200 (25H2), PowerShell 5.1.26100.9444, Node.js 24.22.0, npm 11.19.1, PostgreSQL tạm 18.6 và Git 2.50.0.windows.1. Ngày hồ sơ 28/11/2026, Asia/Saigon. Snapshots tách khỏi local .env, dùng installed dependencies qua junction.

| Lệnh | Exit | Đạt/Tổng | Lá | Cha | Fail/Cancel/Skip/Todo | Giây runner |
| --- | ---: | ---: | ---: | ---: | --- | ---: |
| `npm.cmd test (snapshot Git Task A)` | 0 | 285/285 | 270 | 15 | 0/0/0/0 | 495.117 |
| `node --test test/upstream-harness.test.cjs` | 0 | 12/12 | 10 | 2 | 0/0/0/0 | 1.423 |
| `node --test test/agent-contract.test.cjs` | 0 | 24/24 | 22 | 2 | 0/0/0/0 | 17.912 |
| `node --test --test-concurrency=1 test/gateway-transport.test.cjs test/protocol-usage.test.cjs test/sse.test.cjs test/sanitize.test.cjs test/transport-security.test.cjs` | 0 | 78/78 | 74 | 4 | 0/0/0/0 | 5.442 |
| `node --test test/commerce.test.cjs` | 0 | 37/37 | 36 | 1 | 0/0/0/0 | 135.225 |
| `node --test test/shop-tns-e2e.test.cjs` | 0 | 17/17 | 16 | 1 | 0/0/0/0 | 32.360 |
| `npm.cmd test` | 0 | 297/297 | 280 | 17 | 0/0/0/0 | 473.955 |
| `npm.cmd run test:integration` | 0 | 226/226 | 211 | 15 | 0/0/0/0 | 331.414 |

Build, secret scan và kiểm tra whitespace dùng `npm.cmd run build`, `npm.cmd run check:secrets` và `git diff --check`, đều có exit 0. Xem log trong `review/validation`. Hồi quy đầy đủ giữ 285 mục và tích hợp giữ 214 mục của Task A. Mỗi bộ thêm các mục harness đã chạy trong bộ kiểm thử tập trung.

`node test/upstream-harness/local.cjs` có exit 0 và sinh hai báo cáo tổng hợp. `node test/upstream-harness/controls.cjs preflight` có exit 1 theo thiết kế với manifest mặc định.

## Ma trận nghiệm thu Task B.1

| ID | Trạng thái | Bằng chứng thực tế |
| --- | --- | --- |
| AC01 | Đạt | HEAD, parent, subject, ZIP Task A và 186 tệp khớp byte. |
| AC02 | Đạt | Baseline cô lập chạy `npm.cmd test` và có đủ 285 mục. Inventory full giữ từng path và loại mục. |
| AC03 | Đạt | 24 checksum và bytes khớp Task A. |
| AC04 | Đạt | R01–R13, P01–P36, W01–W08, TG01–TG12, Q01–Q08 và Final Patches giữ theo tài liệu/kiểm thử đã duyệt. |
| AC05 | Đạt | `approval.example.json` version 1, `NOT_APPROVED`, scope/time/cost/retention. |
| AC06 | Đạt | Preflight mặc định exit 1. Shape đủ vẫn báo `DISABLED`. Entrypoint external không có sender. |
| AC07 | Đạt | Focused tests chạy missing/default, expiry, future, inconsistency và hạn run. |
| AC08 | Đạt | `config.example.json` và runbook với `TEST_UPSTREAM_*`. B.1 chỉ xét metadata cấu hình. |
| AC09 | Đạt | Source, docs, logs và tập ZIP được scan. Mock dùng credential tổng hợp. |
| AC10 | Đạt | Ma trận ba stage A/B/C và contract run workload scope riêng. |
| AC11 | Đạt | Test `FixtureExecution` chặn envelope non-loopback trước khi đến provider. Regression 021–024 giữ synthetic fences. |
| AC12 | Đạt | Maintenance và G16 chạy lại, xác thực 503 với zero upstream POST trên ordinary app. |
| AC13 | Đạt | Audit bốn nhãn tái sử dụng, file paths và chữ ký liên quan. |
| AC14 | Đạt | CLI ghi `local-transport-component` và `NO_DATABASE_AUTHORITY`. Evidence database-backed tách theo Task A/G/commerce. |
| AC15 | Đạt về thiết kế | Đề xuất entities, immutable provenance, commit claim, least-privilege, outcome và migration riêng chờ review. |
| AC16 | Đạt | Allowlist provider profile, safe request/response aliases, Shop IDs và local observation timestamp. |
| AC17 | Đạt | Mock HTTP và test reject header trùng, sai kiểu/length/representation. |
| AC18 | Đạt | Báo cáo không có auth/cookie/header raw hoặc fixture content. Synthetic credential echo bị loại. |
| AC19 | Đạt | Bốn workload plan từ W01/W02, một model và giới hạn test. W03–W08 giữ riêng trong baseline. |
| AC20 | Đạt | Offline limits và local monotonic budget, output cap, count, timeout, stop. |
| AC21 | Đạt về thiết kế | Cost ceiling/control reference bắt buộc. B.2 phải xác minh control thực và ngân sách input/tool/storage. |
| AC22 | Đạt | Mock đếm một handoff/request cả ở redirect và timeout. External dispatcher vẫn disabled. |
| AC23 | Đạt | JSON `"0"` và SSE `NULL` từ Usage normalization được kiểm và có report. |
| AC24 | Đạt về thiết kế | Quy trình baseline/window/after và đối chiếu theo scope alias, correlation, resets và hoạt động chung. |
| AC25 | Đạt | Schema giữ đủ bốn confidence levels. Report tổng hợp chỉ `NOT_VERIFIED`. |
| AC26 | Đạt | JSON Schema, mẫu và hai kết quả CLI thực chạy. |
| AC27 | Đạt | Runbook PowerShell có lệnh local, preflight và quy tắc credential/cleanup. |
| AC28 | Đạt | Focused harness exit 0, có log và cụ thể từng test entry. |
| AC29 | Đạt | Full giữ 285 mục, integration giữ 214 mục Task A, cùng contract mới. |
| AC30 | Đạt | Bảng lệnh, runtimes và log full/integration, tổng, lá/cha và fail/cancel/skip/todo. |
| AC31 | Đạt | Build, scan, Git whitespace và kiểm patch gồm tệp mới. |
| AC32 | Đạt | Preflight zero sockets. Mock chỉ 127.0.0.1. PostgreSQL tạm chạy trong regression. |
| AC33 | Đạt | ZIP có verifier CRC, size/SHA-256, reconstruction hai chiều, protected files và test inventory. |
| AC34 | Đạt | Gate B.2, authority B.3, A-F01/A-F02, phạm vi còn lại và Owner decisions trong hồ sơ. |

## Tệp thay đổi và review

- Sửa `IMPLEMENTATION.md` và `scripts/test-maintenance.cjs`.
- Thêm `docs/task-1.5.5b1-isolated-upstream-test-harness.md` và `docs/task-1.5.5b1-windows-runbook.md`.
- Thêm `test/upstream-harness.test.cjs`, `test/upstream-harness/controls.cjs`, `test/upstream-harness/evidence.cjs` và `test/upstream-harness/local.cjs`.
- Thêm `test/fixtures/upstream-harness/approval.example.json`, `run.example.json`, `config.example.json`, `report.schema.json` và `report.example.json` trong cùng thư mục.
- Tổng cộng 2 tệp sửa, 11 tệp thêm, 0 tệp xóa. Git index sạch. ZIP ngoài repo có protected-file comparison và diff so với Task A. Việc hoàn thành B.1 dành cho review độc lập.

# Task 1.5.5B.2 — Authorized Direct Upstream Verification Preparation

## Checkpoint và trạng thái

HEAD `6a7d2daa8a2cf5e6867fb10bfb501ccf7e729192`, parent `57f425df374b9fb55d063422e316c765d8c3b191`, subject `Isolated Upstream Test Harness`. Index/working tree sạch trước sửa. ZIP B.1 có SHA-256 `a1e0bea74bd9a058aaf531d156b4f0e7eab0fb4ff4739ec626498d1576fffeea`, 229 tệp và 228 mục manifest. 197 tệp khớp byte với commit. Đã giữ snapshot baseline cô lập và xác minh migrations 001–024. Giữ R01–R13, P01–P36, TG01–TG12, W01–W08, Q01–Q08 và Final Patches.

**PREPARATION COMPLETE · LOCAL VERIFICATION COMPLETE · EXTERNAL EXECUTION NOT STARTED · REAL PROVIDER USAGE NOT VERIFIED.** Runner dùng mock 127.0.0.1, JSON B203 rồi SSE B204, một model, tối đa hai attempt. Preflight và fingerprint ngoại tuyến vẫn disabled với external. Không đọc credential thật. Ordinary Gateway giữ HTTP 503 sau xác thực. [Thiết kế và blockers](docs/task-1.5.5b2-direct-upstream-verification.md) · [Runbook PowerShell](docs/task-1.5.5b2-windows-runbook.md)

## B1-F01–F04

- B1-F01 · Giữ khóa HMAC 32 byte và TTL riêng cho run, ghép offline với record synthetic được cấp scope, kiểm tên model và window. Tests bao phủ thiếu/trùng ID, ambiguity, scope mismatch, expiry, cleanup và window fallback. Alias/Usage match mock vẫn NOT_VERIFIED.
- B1-F02 · SHA-256 binding approval, run và hai payload cố định. Durable one-time ledger theo operator approval và run UUID. Ghi dở, timeout hoặc restart không làm authorization sẵn dùng. Local count/deadline/output/input có tests. Trần chi phí thực còn chờ bằng chứng cơ chế provider, tính độ trễ và worst-case, cùng Owner duyệt.
- B1-F03 · Thêm observer opt-in trong `UpstreamPolicy.request`. Một status và request ID bị giới hạn shape đến từ đúng callback của POST. Test concurrent cùng endpoint, duplicate/missing/oversize/sensitive/unapproved fields. Consumers thông thường vẫn nhận response headers theo policy cũ.
- B1-F04 · Sửa hai đoạn ngay sau bảng “Kiểm thử thực chạy” của B.1, bắt đầu “Build, secret scan” và lệnh `node test/upstream-harness/local.cjs`. Các dòng validation và lịch sử khác giữ nguyên. Bản đối chiếu exact paragraphs trong archive.

B.2 cần review và phê duyệt riêng cho provider/application API, model, HTTPS endpoint, scope, budget input/output/request/time/cost, retention, cleanup, Usage reader và correlation thực. B.3 chờ direct verification thật và database-backed authority riêng. Không dùng synthetic commerce làm quyền provider. Native Agent/continuity vẫn thuộc Task C và independent provider attribution thực thuộc các mốc tiếp theo.

## Kiểm thử thực chạy

Windows 11 Pro x64 build 10.0.26200, PowerShell 5.1.26100.9444, Node.js 24.22.0, npm 11.19.1, PostgreSQL tạm 18.6 và Git 2.50.0.windows.1. Kiểm thử từ tối 28/11 đến 29/11/2026, Asia/Saigon. Snapshots tách từ source, dùng installed dependencies qua junction và không sao chép tệp môi trường cục bộ.

| Lệnh | Exit | Đạt/Tổng | Lá | Cha | Fail/Cancel/Skip/Todo | Giây runner |
| --- | ---: | ---: | ---: | ---: | --- | ---: |
| `npm.cmd test (snapshot Git B.1)` | 0 | 297/297 | 280 | 17 | 0/0/0/0 | 427.972 |
| `node --test test/upstream-direct.test.cjs` | 0 | 10/10 | 8 | 2 | 0/0/0/0 | 1.777 |
| `node --test test/upstream-harness.test.cjs` | 0 | 12/12 | 10 | 2 | 0/0/0/0 | 1.265 |
| `node --test test/agent-contract.test.cjs` | 0 | 24/24 | 22 | 2 | 0/0/0/0 | 12.124 |
| `node --test --test-concurrency=1 test/gateway-transport.test.cjs test/protocol-usage.test.cjs test/sse.test.cjs test/sanitize.test.cjs test/transport-security.test.cjs` | 0 | 78/78 | 74 | 4 | 0/0/0/0 | 5.117 |
| `node --test test/commerce.test.cjs` | 0 | 37/37 | 36 | 1 | 0/0/0/0 | 123.590 |
| `node --test test/shop-tns-e2e.test.cjs` | 0 | 17/17 | 16 | 1 | 0/0/0/0 | 29.182 |
| `npm.cmd test` | 0 | 307/307 | 288 | 19 | 0/0/0/0 | 469.571 |
| `npm.cmd run test:integration` | 0 | 236/236 | 219 | 17 | 0/0/0/0 | 326.680 |

Các lượt song song đầu tiên có exit 1 sau gián đoạn Modern Standby. Full đạt 275/307, integration 213/236, commerce 6/37. Các lượt này lần lượt lỗi 32, 23 và 31 mục, cancel/skip/todo đều 0. Log ghi ba ca commerce kéo dài khoảng 31 phút. Các lượt tuần tự ở bảng trên giữ nguyên assertions.

Build, secret scan và kiểm tra whitespace có exit 0. Secret scan chạy trong snapshot không chứa tệp môi trường. Lệnh và logs nằm trong `review/validation`. Đối chiếu đầy đủ 297 mục baseline và 226 mục tích hợp B.1 theo tên và loại test entry.

Lệnh `runner.cjs local`, `fingerprint` và `cleanup-mock-join` có exit 0. Preflight mặc định exit 1 theo thiết kế, trả NOT_APPROVED và DISABLED. Đã xóa khóa join của lượt evidence cuối. Report và dấu ledger vẫn tồn tại.

## Ma trận nghiệm thu B.2

| ID | Trạng thái | Bằng chứng hoặc giới hạn |
| --- | --- | --- |
| AC01 | Đạt | HEAD, parent, subject, SHA-256, CRC và 197 tệp khớp byte. |
| AC02 | Đạt | Baseline cô lập 297/297. Full giữ toàn bộ test path/kind. |
| AC03 | Đạt | 24 migration checksums và byte comparison. |
| AC04 | Đạt | Business rules/patches, roles, fixtures và ứng dụng ordinary giữ boundary. |
| AC05 | Đạt cục bộ | Synthetic join đúng request, scope, model và window. Kiểm missing/ambiguous, TTL, cleanup và window-only. |
| AC06 | Đạt cục bộ | Fingerprint ràng buộc fixed payloads. Ledger exclusive cho approval/run. Bounded input, output, time và hai attempt. |
| AC07 | Đạt về chuẩn bị | Cost control ref, hard bound, worst case và enforcement lag. Chưa có cost evidence thật. |
| AC08 | Đạt cục bộ | Concurrent POST cùng endpoint, từng callback nhận đúng metadata. Unknown/duplicate/sensitive bị bỏ. |
| AC09 | Đạt | Hai đoạn validation B.1 đã sửa mã hóa. Số liệu cũ giữ theo diff. |
| AC10 | Đạt | Preflight fail closed. Kể cả shape hợp lệ, external vẫn disabled. |
| AC11 | Đạt về chuẩn bị | Tài liệu yêu cầu application API authorization có nguồn và Owner review. |
| AC12 | Đạt cục bộ | UpstreamPolicy giữ HTTPS, DNS/IP, redirect và credentials. Observer opt-in chỉ nhận metadata hẹp. |
| AC13 | Đạt cục bộ | Runner và Windows command chạy đúng hai mock POST. |
| AC14 | Đạt cục bộ | B203 JSON fixed acknowledgement, model, status, normalization và latency. |
| AC15 | Đạt cục bộ | B204 stream MIME, delta, thứ tự và controlled terminal/EOF. |
| AC16 | Đạt cục bộ | Reuse accepted parser, Usage zero/exact/missing/conflict. |
| AC17 | Đạt cục bộ | Redirect và timeout dừng một POST. B203 lỗi thì B204 chưa chạy. |
| AC18 | Đạt cục bộ | Lượt đồng thời, marker trống, thử lại sau timeout, đổi một trong hai IDs đều được kiểm. |
| AC19 | Đạt về chuẩn bị | Before/after snapshots, authorized export, alias join và window fallback. |
| AC20 | Đạt cục bộ | Schema exact fields và validator trên example/report thật từ mock. Giữ synthetics NOT_VERIFIED. |
| AC21 | Đạt | Runbook PowerShell có preflight, fingerprint, mock, secret process và cleanup. |
| AC22 | Đạt | G16 và maintenance tests xác thực HTTP 503 ở ordinary Gateway. |
| AC23 | Đạt | Fixture contract B.1/G và Admission SQL không đổi. |
| AC24 | Đạt | Direct runner không dùng DB, commerce tests chạy lại theo hợp đồng. |
| AC25 | Đạt | Inventory ghi từng tên/loại mục và đối chiếu full/integration với B.1. |
| AC26 | Đạt | Full/integration exit 0, số đếm chi tiết và logs trong hồ sơ. |
| AC27 | Đạt | Build, secret scan, whitespace và complete patch hai chiều. |
| AC28 | Đạt | Verifier CRC, file size/SHA-256, source, inventory và sửa đúng hai đoạn lịch sử. |
| AC29 | Đạt | Mocks 127.0.0.1, PostgreSQL tạm ở regression, không chạy inference thật. |
| AC30 | Đạt | Actual dispatch disabled. Owner approval và độc lập review còn là gate. |
| AC31 | NOT_VERIFIED | Connectivity và provider accounting thực chưa có dữ liệu. B.2 chỉ chuẩn bị và mock. |
| AC32 | Đạt về chuẩn bị | B.3 phụ thuộc direct acceptance thật và authority/schema/roles isolation được duyệt. |

## Danh sách tệp thay đổi

- Sửa `IMPLEMENTATION.md`, `scripts/test-maintenance.cjs`, `src/sources/upstream-policy.ts` và `test/upstream-harness/controls.cjs`.
- Thêm `docs/task-1.5.5b2-direct-upstream-verification.md` và `docs/task-1.5.5b2-windows-runbook.md`.
- Thêm `test/upstream-direct.test.cjs` và `authorization.cjs`, `report.cjs`, `runner.cjs` trong `test/upstream-direct/`.
- Thêm `approval.example.json`, `run.example.json`, `review.example.json`, `report.schema.json` và `report.example.json` trong `test/fixtures/upstream-direct/`.
- Tổng cộng 4 tệp sửa, 11 tệp thêm, 0 tệp xóa. ZIP review để ngoài repo, giữ 24 migrations, logs, manifests, full patch và verifier độc lập. Chưa có chấp nhận độc lập cho B.2 hoặc approval để chạy thật.

# Task 1.5.5B.2 — External Execution Readiness

**IMPLEMENTATION COMPLETE · LOCAL VERIFICATION COMPLETE · EXTERNAL EXECUTION BLOCKED · ACTUAL PROVIDER INFERENCE NOT_STARTED · ACTUAL PROVIDER USAGE NOT_VERIFIED.**

Checkpoint `4fcad0dbf5bdf7961b139ab60ca36ecffc72f4bc`, parent `6a7d2daa8a2cf5e6867fb10bfb501ccf7e729192`, subject `Direct Upstream Verification Preparation`. Working tree ban đầu sạch. ZIP B.2 Preparation có SHA-256 `1c4a4ddaee1f40aad071095aa068a6c62250e1b72b041d7ca427351b3103cbed`. Đã đối chiếu 252 archive members, 251 mục manifest, 208 tệp commit và migrations 001–024. Baseline chạy từ Git archive tách riêng.

- **B2-F01** thêm entrypoint operator `execute` dành riêng cho official OpenAI Responses application API. Dùng chung bộ thực thi B203/B204 với mock, pin endpoint, project, organization, model và payload.
- **B2-F02** tách thời gian dispatch/completion khỏi execution/accounting/reporting/collection của provider evidence. Join cho phép reporting delay trong TTL, giữ receipt cùng request và không xét các records ngoài execution window hoặc scope. Evidence được reviewer ký và bind với report.
- **B2-F03** giữ giới hạn hai POST, no retry, deadlines và ledger một lần. Hai chữ ký độc lập bao phủ approval, model/scope, review và trần chi phí bằng số. Thiếu tài liệu về hard provider bound, overrun hoặc quyền API thì vẫn bị chặn.
- **B2-F04** kho Windows dùng DACL kiểm tra thay vì POSIX file modes. Root thuộc operator, tệp con có thể mang owner Administrators trên phiên nâng quyền nhưng ACL allowlist vẫn chỉ có operator và SYSTEM. TTL và cleanup giữ riêng khóa join, evidence và ledger.

Không gửi provider, không lấy credential thật và không triển khai B.3. Gateway thường giữ 503 sau xác thực. B.2 cần independent technical acceptance, evidence provider/cost thực và sự chấp thuận của Owner trước khi chạy thật. [Thiết kế B.2](docs/task-1.5.5b2-direct-upstream-verification.md) · [Runbook](docs/task-1.5.5b2-windows-runbook.md)

## Xác minh

Windows 11 Pro x64 build 10.0.26200, PowerShell 5.1.26100.9444, Node 24.22.0, npm 11.19.1, PostgreSQL tạm 18.6, Git 2.50.0.windows.1. Ngày 29/11/2026, Asia/Saigon. Baseline và final dùng snapshot cô lập và dependencies đã cài qua junction. Hai suite dùng PostgreSQL chạy tuần tự. Yêu cầu giữ máy thức chỉ có hiệu lực trong tiến trình validation.

| Lệnh | Exit | Đạt/Tổng | Lá | Cha | Fail/Cancel/Skip/Todo | Giây runner |
| --- | ---: | ---: | ---: | ---: | --- | ---: |
| `npm.cmd test (snapshot Git B.2 Preparation)` | 0 | 307/307 | 288 | 19 | 0/0/0/0 | 444.027 |
| `node --test test/upstream-execution.test.cjs` | 0 | 3/3 | 3 | 0 | 0/0/0/0 | 4.870 |
| `node --test test/upstream-direct.test.cjs` | 0 | 10/10 | 8 | 2 | 0/0/0/0 | 1.140 |
| `npm.cmd test` | 0 | 310/310 | 291 | 19 | 0/0/0/0 | 449.212 |
| `npm.cmd run test:integration` | 0 | 239/239 | 222 | 17 | 0/0/0/0 | 300.886 |

Build, secret scan và whitespace đều exit 0. Mock CLI exit 0. Preflight mặc định exit 1 theo thiết kế. Secret scan dùng snapshot không có tệp môi trường. Lệnh và log đầy đủ nằm trong review/validation.

Lượt focused đầu tiên exit 1, đạt 2/3, 3 lá, 0 cha, fail/cancel/skip/todo là 1/0/0/0. Windows gán quyền sở hữu Administrators cho tệp con do process nâng quyền tạo. Kiểm ACL sửa cách xét owner đó và tiếp tục từ chối ACE ngoài operator/SYSTEM. Focused chạy lại đạt. Log đầu tiên được lưu.

Lượt kiểm ZIP đầu phát hiện file report mock có chuỗi backslash và n ở cuối, khiến JSON parser từ chối. Đã sửa newline khi ghi và thêm assertion đọc lại report từ đĩa. Sau khi sửa đã chạy focused, direct suite để kiểm đúng lỗi ghi report, rồi chạy lại full và integration tuần tự. Log xác minh trước và sau sửa được giữ trong hồ sơ.

## Trạng thái nghiệm thu

| Hạng mục | Trạng thái | Bằng chứng |
| --- | --- | --- |
| Checkpoint và migrations | Đạt | HEAD, parent, SHA-256, CRC, 208 tệp nguồn và 24 migration đối chiếu theo byte. |
| B2-F01 | Đạt cục bộ | Runner execute yêu cầu hai chữ ký và scope HTTPS đã ký. Test đi qua cổng đến handoff giả lập, không kết nối remote. |
| B2-F02 | Đạt cục bộ | Request ID, execution time và ba mốc đối soát tách riêng. Test dữ liệu muộn, record ngoài scope/window, chữ ký evidence và confidence. |
| B2-F03 | Đạt cục bộ | Scope, plan, cost bound, signature tamper, expiry và ledger một lần. Test giữ đúng cap hai POST cùng deadline và no retry. |
| B2-F04 | Đạt cục bộ | ACL Windows, inheritance, Everyone bị từ chối, TTL và cleanup. Ledger vẫn giữ. |
| JSON, SSE và Usage | Đạt cục bộ | Mock JSON zero, SSE incremental, terminal, decimal Usage và NULL trong regression. |
| Gateway, fixtures và business | Đạt | Original regression giữ từng test entry. G16 giữ authenticated 503. Không có thay đổi migrations, routing hoặc privileges. |
| Full/integration/build/secret/diff | Đạt | Lệnh, counts và log trong hồ sơ review. |
| ZIP | Đạt | CRC, size, SHA-256, manifests và reconstruction hai chiều. |
| Provider authorization và cost scope thực | BLOCKED | Thiếu hồ sơ scope thật, trần provider đã xác minh và hai chữ ký đã duyệt. |
| Inference và provider Usage thật | NOT_STARTED / NOT_VERIFIED | Chỉ chạy loopback và preflight ngoại tuyến. |

## Tệp thay đổi

Sửa hai tài liệu B.2, `IMPLEMENTATION.md`, `scripts/test-maintenance.cjs`, `src/sources/upstream-policy.ts`, cùng `authorization.cjs`, `report.cjs` và `runner.cjs` trong `test/upstream-direct/`. Thêm `test/upstream-direct/external.cjs`, `test/upstream-direct/private-store.ps1` và `test/upstream-execution.test.cjs`. Không xóa tệp. ZIP ngoài repo loại credential, private evidence và authorization ledger.

# Task 1.5.5B.2 — Execution Readiness Final Patch

Đã đối chiếu 211 tệp nguồn với ZIP prepatch SHA-256 `04e4e1128fcf3c3247f82a8963a290bb654d6ee9e49ce490a6e533fec644d630` và giữ snapshot cô lập. HEAD Preparation là `4fcad0dbf5bdf7961b139ab60ca36ecffc72f4bc`. Migrations 001–024 khớp byte. Mọi thay đổi Execution Readiness trước patch nằm trong delta từ commit.

**F02.** Prepatch trả `SUPPORTED_BY_CORRELATED_OBSERVATION` với Usage 0 + 12 và provider 100 → 100. Assertion tái hiện exit 1, đạt 0/1, có 1 lá và 0 cha, fail/cancel/skip/todo là 1/0/0/0. Sau sửa, kết quả là `INCONCLUSIVE` cùng delta `"0"`. Confidence chỉ được nâng khi cửa sổ hợp lệ, danh sách attempt có ít nhất một mục, tất cả Usage là `valid` và tổng BigInt bằng đúng delta dương. Matching zero giữ `WINDOW_OBSERVED` với `INCONCLUSIVE`. Không có ngoại lệ đã duyệt cho delta lệch. Request-level matching giữ nguyên, synthetic luôn `NOT_VERIFIED`. [Thiết kế B.2](docs/task-1.5.5b2-direct-upstream-verification.md#final-patch--quy-tắc-f02-cho-usage-theo-cửa-sổ)

| Lệnh | Exit | Đạt/Tổng | Lá | Cha | Fail/Cancel/Skip/Todo |
| --- | ---: | ---: | ---: | ---: | --- |
| `node --test test/upstream-execution.test.cjs` | 0 | 4/4 | 4 | 0 | 0/0/0/0 |
| `node --test test/upstream-direct.test.cjs` | 0 | 10/10 | 8 | 2 | 0/0/0/0 |
| `node --test test/upstream-harness.test.cjs` | 0 | 12/12 | 10 | 2 | 0/0/0/0 |
| `npm.cmd test` | 0 | 311/311 | 292 | 19 | 0/0/0/0 |
| `npm.cmd run test:integration` | 0 | 240/240 | 223 | 17 | 0/0/0/0 |

Windows PowerShell, Node 24.22.0, npm 11.19.1, PostgreSQL tạm 18.6. Full và integration chạy tuần tự trong snapshot cô lập. Build, secret scan và whitespace có exit 0. Danh sách test được đối chiếu đủ 310 mục full và 239 mục integration prepatch. Log và exit codes nằm trong ZIP.

Patch chỉ sửa `test/upstream-direct/report.cjs`, thêm assertion vào `test/upstream-execution.test.cjs` và cập nhật hai tài liệu B.2 cùng mục báo cáo này. Gateway ordinary giữ authenticated 503. Chưa thay đổi approval, endpoint, routing, privileges hoặc commerce. External runner chỉ hỗ trợ OpenAI application API chính thức. Cockpit Tools và adapter khác chưa được xác minh hoặc hỗ trợ. Hai khóa local không xác nhận danh tính reviewer. External execution vẫn BLOCKED, chờ review độc lập, trust enrollment, quyền provider, xác minh cost control và phê duyệt vận hành. Inference thật NOT_STARTED, Usage thực NOT_VERIFIED.

# Task 1.5.5B.3 — Gateway Smoke Test

HEAD `9b2bc18d2cccc6f57c1cfc3e0ad7910a66733607`, subject `Authorized Upstream Execution Readiness`. Khi bắt đầu chỉ có tài liệu thiết kế B.3 chưa được track. SHA-256 của archive B.2 F02 là `ff649e85f5ec4dc03d24819d218f8a477f9f2cac823dcf405170694f30f0f3a3`. Toàn bộ 211 tệp nguồn tại HEAD khớp manifest B.2. Đối chiếu test theo đường dẫn lồng nhau, loại entry và kết quả. [Thiết kế B.3](docs/task-1.5.5b3-gateway-smoke-test-design.md)

Launcher tạo một Customer, một TNS key và một Source mock trên loopback. Graph NestJS riêng dùng guard, HTTP parser, transport, AES-GCM và chuẩn hóa Usage hiện hữu. Model public map sang model upstream cố định. JSON và SSE chạy tuần tự, terminal SSE chỉ được mở sau khi client đọc được delta. `gateway_smoke.runs` và `gateway_smoke.executions` giữ binding, slot, intent và kết quả bất biến. SQL chỉ áp trên database disposable, sau migrations 001–024. App dùng role auth hiện hành và role B.3 giới hạn hàm. Role operator có thể revoke, chốt bản ghi quá deadline và đọc evidence đã lọc.

Sau khi hai workload hoàn tất, launcher thu hồi quyền gửi, restart PostgreSQL và Gateway ở chế độ chỉ đọc rồi dùng lại TNS key để kiểm hai bản Usage. Số 0 lưu thành `"0"`, thiếu Usage lưu NULL. Concurrent admission, timeout, revoke và mất ACK không cấp thêm POST. Nếu commit Usage không được xác nhận, launcher thoát lỗi và không chạy workload tiếp. Lần chạy mock ghi `providerUsage=NOT_VERIFIED`.

Mã mới nằm trong `src/gateway/smoke-application.ts`, `src/gateway/smoke-execution.ts`, `src/http-application.ts`, `test/upstream-gateway/authority-v1.sql`, `test/upstream-gateway/runner.cjs` và `test/upstream-gateway.test.cjs`. Tách cấu hình HTTP và thu hẹp envelope dùng chung ở `src/application.ts`, `src/gateway/fixture-execution.ts`, `src/gateway/transport.ts` và `src/provider/provider.module.ts`. `test/helpers.cjs` bổ sung lifecycle database smoke, `scripts/test-maintenance.cjs` đăng ký suite mới. Migrations 001–024, grants production, graph ordinary và ràng buộc synthetic fixture giữ nguyên. [Runbook Windows](docs/task-1.5.5b3-windows-runbook.md)

## Kiểm thử và hồ sơ review

Windows PowerShell, Node 24.22.0, npm 11.19.1 và Embedded PostgreSQL 18.6. Suite chạy tuần tự trong snapshot không chứa `.env` hoặc `.env.admin`.

| Lệnh | Exit | Đạt/Tổng | Lá | Cha | Fail/Cancel/Skip/Todo |
| --- | ---: | ---: | ---: | ---: | --- |
| `node --test --test-concurrency=1 test/upstream-gateway.test.cjs` | 0 | 12/12 | 12 | 0 | 0/0/0/0 |
| `npm.cmd run build` | 0 | — | — | — | — |
| `npm.cmd test` | 0 | 323/323 | 304 | 19 | 0/0/0/0 |
| `npm.cmd run test:integration` | 0 | 252/252 | 235 | 17 | 0/0/0/0 |
| `npm.cmd run check:secrets` | 0 | — | — | — | — |
| `git diff --check` | 0 | — | — | — | — |

Hai inventory giữ đủ 311 mục full và 240 mục integration từ B.2, và thêm đúng 12 mục B.3 trong mỗi suite. Log initial lưu ca lỗi trong fault injector khi nó ném lỗi ACK lần nữa cho replay bị từ chối. Lượt full đầu đạt 314/323 và exit 1 do cấu hình reporter TAP bị kế thừa vào chín tiến trình con đã chọn reporter riêng. Lượt pass dùng reporter mặc định. Secret scan ngoài sandbox exit 1 trước khi báo inventory. Chạy lại scanner dưới tài khoản tạo snapshot cho exit 0.

Lệnh Windows `mock`, `evidence` và `cleanup` có exit 0. Report mock ghi đúng hai POST, hai bộ đếm `"3"/"2"/"5"`, delta trước terminal và readback sau restart. Ca bổ sung dừng tiến trình Node sau khi intent đã commit. Tiến trình thay thế nhận 0 claim, operator chốt `EXECUTION_OUTCOME_UNKNOWN`, Usage NULL và 0 POST thêm. Ca này cũng kiểm cặp Customer/key khác không đọc được Usage đã commit. G16 xác nhận 503 sau xác thực ở Gateway thường. B.1 xác nhận fixture chặn dispatch ngoài loopback. B.3 xác nhận bảng commerce, Source và tài chính giữ nguyên. Gói `Shop_TNS_Task_1.5.5B3_Gateway_Smoke_Test_Review.zip` gồm source/test, manifest, checksum, bằng chứng đã lọc, logs và complete diff.

External execution B.3 còn khóa ở launcher, adapter và schema. Chạy thật cần review riêng cho provider adapter, quyền application API, endpoint/model/scope, egress, hard cost bound và bằng chứng Usage độc lập. Mock PASS chỉ xác nhận Gateway localhost và PostgreSQL. Commercial readiness, real provider compatibility và native Agent compatibility vẫn ngoài phạm vi B.3.

# Task 1.5.6 — Source Health & Operations

## Checkpoint và phạm vi

HEAD `23cc79539998fb48733a9458cf1e212c68c32af3` (`Isolated Gateway Smoke Test`) trên `main`. Worktree ban đầu chỉ có tài liệu thiết kế chưa track. Đối chiếu đủ 219 tệp của Git archive với ZIP B.3 đã chấp nhận. SHA-256 của ZIP B.3 là `8cced3c3883418fce91bdb045aaf6ac17d0fa9ba213dec625c46c08f79a01441`. Baseline full 323 mục, integration 252 mục, B.3 focused 12 mục. Cả 24 migration và các tệp quyền production giữ nguyên từng byte.

## Kết quả triển khai

- `GET /admin/sources` và `GET /admin/sources/:sourceId` trả expiry, health và chỉ báo vận hành. Expiry dùng đồng hồ PostgreSQL với ngưỡng sắp hết hạn 168 giờ. List giữ filter, thứ tự và phân trang hiện có. Filter `needsReview` dùng một snapshot đọc và các batch tối đa 100 Source. Detail hiển thị tối đa năm outcome synthetic trong cửa sổ bảy ngày.
- `POST /admin/sources/:sourceId/health/reviews` hỗ trợ Owner ghi quan sát, ACK, confirm/reconfirm và resolve. `UNKNOWN` là mặc định. `HEALTHY`, `DEGRADED` và `CONFIRMED_FAULT` dựa trên quan sát có provenance `OWNER_REPORTED`, hiện hành với credential revision và còn tươi trong 24 giờ. Health giữ model/workload đã quan sát và `providerVerified: false`. 429, timeout và 5xx chỉ mở review. Lỗi access đã xác nhận còn mở khi health trở về `UNKNOWN` vì chứng cứ cũ.
- Review đọc lại revision, hạn và basis sau khi lấy shared lock của Source policy rồi lấy khóa theo Source. Trigger credential rotation và security disable lấy exclusive lock tương ứng. Exact normalized replay trả lại audit ID gốc kể cả khi basis đã đổi. Case trùng hoặc quyết định trên basis cũ nhận 409. Mỗi quyết định mới ghi đúng một dòng append-only. Lỗi ghi audit không để lại thay đổi.
- Test dùng ordinary Admin HTTP graph và quyền DB thực trong PostgreSQL disposable. Kiểm biên expiry, upstream status so với downstream, late evidence, rotation, disable và stale basis sau lock wait, case/replay, rollback, bộ lọc trên 106 Source và giới hạn diagnostic. Snapshot nghiệp vụ giữ nguyên qua review, bao gồm stock, claims, ownership, Customer Key, Usage và tài chính. Hai route ordinary Gateway vẫn trả 503 sau xác thực và 401 khi thiếu xác thực.

## Tệp và ranh giới

- Mới gồm `src/sources/operations.ts`, `src/admin/source-operations.ts` và `test/source-operations.test.cjs`. Sửa `src/admin/admin.module.ts`, `src/admin/management.ts`, `src/admin/mutation.ts`, `src/sources/inventory.ts` và `scripts/test-maintenance.cjs`.
- Migration delta 0, privilege delta 0. Health và review không thay đổi readiness, quyền thương mại, stock, routing, allocation hay Usage. Legacy replacement vẫn maintenance. B.4 và real acceptance 1.5.5C/D/E tiếp tục hoãn. Actual provider Usage giữ `NOT_VERIFIED`.
- [Thiết kế và điều chỉnh SH-D01–SH-D04](docs/task-1.5.6-source-health-operations-design.md)

## Xác minh thực chạy

Validation chạy tuần tự trên snapshot cô lập không chứa `.env` hay `.env.admin`, dùng Node.js 24.22.0, PostgreSQL disposable và mock loopback. Số mục dưới đây tính cả mục cha của Node test runner.

| Lệnh | Exit | Đạt/tổng | Lá | Cha | Fail/Cancel/Skip/Todo |
| --- | ---: | ---: | ---: | ---: | --- |
| `node --test --test-concurrency=1 test/source-operations.test.cjs` | 0 | 12/12 | 11 | 1 | 0/0/0/0 |
| `npm run build` | 0 | — | — | — | — |
| `npm test` | 0 | 335/335 | 315 | 20 | 0/0/0/0 |
| `npm run test:integration` | 0 | 264/264 | 246 | 18 | 0/0/0/0 |
| `npm run check:secrets` | 0 | 223 tệp | — | — | — |
| `git diff --check` | 0 | — | — | — | — |

Đối chiếu theo tên, loại và cấp lồng nhau với log B.3 cho thấy full giữ đủ 323 mục và integration giữ đủ 252 mục. Hai suite đều thêm đúng 12 mục Source Operations. Log còn giữ bootstrap build exit 2 do lỗi thu hẹp kiểu TypeScript, hai focused run exit 1 do kỳ vọng sai ở fixture về HTTP status, giá trị token và trường allocation, cùng lượt full bị dừng để chốt isolation level trước validation cuối.

Gói review `Shop_TNS_Task_1.5.6_Source_Health_Operations_Review.zip` nằm ngoài repo, chứa 223 tệp nguồn, checkpoint, manifest tệp và test entry, checksum migration, complete diff, log validation và acceptance evidence đã lọc. Kiểm CRC, SHA-256 và kích thước từng mục. Apply diff xuôi và ngược trên hai cây cô lập rồi đối chiếu từng byte với manifest đích. Gói loại credentials, dữ liệu riêng, DB dumps, dependencies, `.git` và build artifacts.

# Task 1.5.5B.4 — Local Real Adapter Integration

## Checkpoint và phạm vi

Ngày 30/11/2026, Ubuntu 24.04.1 x86_64, Node 24.22.0/npm 11.19.1. HEAD `58bcf28b9c618aaabafd213631e7a3f4039b43d8`, parent `23cc79539998fb48733a9458cf1e212c68c32af3`, subject `Source Health & Operations`. Tree/index sạch lúc bắt đầu; snapshot Git và manifest đủ 223 tệp. Windows review ZIP không có và không phải blocker. Baseline Ubuntu độc lập đạt 335/335, 315 lá và 20 cha.

**IMPLEMENTED FOR REVIEW · NEW LOCAL AUTHORIZATION CONTRACT · NEW ADAPTER INFERENCE NOT_EXECUTED · PROVIDER USAGE NOT_VERIFIED.** Không commit/push/deploy hoặc bắt đầu C/D/E/1.5.7. Ordinary Gateway vẫn authenticated maintenance 503.

## Triển khai và boundaries

- Extend hai runner B.2/B.3 hiện hữu với `local-real-plan`, `local-real-preflight`, `local-real-execute`; giữ remote execute và MOCK riêng. Không thêm harness executable mới. Profile pin endpoint `127.0.0.1:11434/v1`, Ollama 0.24.0, Qwen3 tag/digest đã duyệt, public alias `shop-tns-local-qwen3`, source/revision, workload và payload digest.
- Contract mới exact fields, purpose/stage/expiry/resources và source/compiled implementation SHA-256; hai Ed25519 signatures từ keys độc lập được enroll ngoài runner, explicit operator flag và existing durable one-time ledger. Linux private root `~/.shop-tns-b4`, directory/file 0700/0600, kiểm owner/links và fsync ledger trước setup/POST. Không có operator/reviewer enrollment hoặc chữ ký real nào được tạo.
- Reuse actual NestJS graph B.3, guards, GatewayTransport, ProviderService, SourceCredentials, UpstreamPolicy, Usage normalization/persistence. SQL overlay chỉ áp trong embedded disposable `gateway_smoke_local`; không production migration/grant delta. Production graph, Source Health, commerce, synthetic commerce fixtures và remote approval workflow giữ nguyên.
- Giữ fixed `reasoning.effort:none`, cap 32, context 2048; không tắt reasoning toàn cục. GET-only runtime/model probes trước handoff, headroom 2 GiB, PSI full avg10 <=1, resource cancellation. Hai POST tối đa mỗi stage, JSON đạt answer và valid Usage mới tiếp tục SSE; request/run inference deadline 30s, không retry/fallback. Record metadata idempotent không phải inference retry.
- LOCAL_REAL JSON/SSE kiểm actual answer, model và terminal; completed với answer rỗng không mở slot SSE. B.3 chờ durable Usage, revoke rồi restart Gateway/PostgreSQL và đọc lại bằng TNS key. Outcome/Usage thiếu hoặc sai không được biến thành số 0. Failure report giữ metadata pending/finalized khi đọc được, không replay intent.

[Thiết kế, coverage và giới hạn](docs/task-1.5.5b4-local-real-adapter.md) · [Ubuntu runbook và lệnh sau review](docs/task-1.5.5b4-ubuntu-runbook.md)

Standalone trước task giữ riêng: JSON `think:false` FAIL, Usage 19/32/51, ~2392 ms, answer rỗng; corrected JSON/SSE `reasoning.effort:none` PASS với Usage 25/6/31, latency 460.03/366.36 ms. Không chạy lại standalone. Các số đó không được gán cho Gateway hoặc validation mock. Task này gửi **0 inference POST vào Ollama thật**; real local adapter acceptance chờ independent review và phê duyệt từng run B2/B3. Commercial provider Usage, native Agent và production execution authority chưa được xác minh.

## Validation thực chạy

Tất cả validation dùng snapshot source không chứa `.env`/`.env.admin`, installed dependencies hiện hữu, HTTP mocks và PostgreSQL disposable. Tests chạy tuần tự; original test files/assertions giữ nguyên. Số mục tính cả parent entries.

| Lệnh | Exit | Đạt/Tổng | Lá | Cha |
| --- | ---: | ---: | ---: | ---: |
| `npm test` — Git baseline | 0 | 335/335 | 315 | 20 |
| `npm run build` | 0 | — | — | — |
| `node --test --test-concurrency=1 test/upstream-local-real.test.cjs` | 0 | 26/26 | 25 | 1 |
| `node --test --test-concurrency=1 test/upstream-direct.test.cjs test/upstream-execution.test.cjs` | 0 | 14/14 | 12 | 2 |
| `npm test` — trước vá deadline B.2 | 0 | 360/360 | 339 | 21 |
| `npm test` — final sau vá deadline | 0 | 361/361 | 340 | 21 |
| `npm run test:integration` — final sau vá | 0 | 290/290 | 271 | 19 |
| `npm run check:secrets` | 0 | 229 candidate files | — | — |
| `git diff --check` và sáu untracked whitespace checks | 0 / no diagnostics | — | — | — |

Các lượt PASS trong bảng không có fail/cancel/skip/todo. Secret scan snapshot trước vá có exit 1 do Git liệt kê symlink dependency `node_modules` như file; đã thêm exclusion chỉ trong `.git/info/exclude` của snapshot, không sửa scanner hoặc bỏ source khỏi scan. Diagnostic và log lỗi được giữ. Focused đầu exit 1, 23/24 PASS: fixture private storage nằm dưới snapshot ancestor group-writable nên security check từ chối đúng thiết kế. Đã đổi fixture sang thư mục tạm riêng 0700, giữ strict permissions; private root vận hành rút gọn trực tiếp dưới home. Thêm ca gated SSE để chứng minh adapter không đợi terminal mới chuyển text. Focused trước vá deadline đạt 25/25 PASS. Rà soát sau đó phát hiện response B.2 cần AbortSignal riêng cho min(expiry,budget), thay vì chỉ chặn POST bắt đầu sau hạn. Đã vá và thêm test expiry khi đang đọc response; validation cuối chạy lại trên source đã vá. Log thất bại đầu và các lượt trước/sau vá đều được giữ. Focused sau vá đạt 26/26; ca expiry hủy đọc response sau khoảng 0,5 giây, không chờ timeout 30 giây và không gửi SSE/retry.

Đối chiếu original 335 entries theo tên, nesting và leaf/parent, không chỉ tổng số; integration giữ đủ 264 entries gốc (246 lá/18 cha) và thêm đúng 26 B.4. Full cuối 361 gồm 340 lá/21 cha, integration cuối 290 gồm 271 lá/19 cha. Lượt trước vá deadline đã PASS full 360/integration 289 và được lưu riêng, không dùng thay validation cuối. 218 protected baseline files và migrations 001–024 giữ nguyên byte. New LOCAL_REAL tests thay probes/transport bằng mock; không phải evidence inference real qua adapter. CLI remote và synthetic fixture restrictions vẫn được regression kiểm.

## Tệp và review archive

Sửa: `IMPLEMENTATION.md`, `scripts/test-maintenance.cjs`, `src/gateway/smoke-execution.ts`, `test/upstream-direct/runner.cjs`, `test/upstream-gateway/runner.cjs`.

Thêm: `src/gateway/local-real.ts`, `test/upstream-direct/local-real.cjs`, `test/upstream-gateway/authority-local-real-v1.sql`, `test/upstream-local-real.test.cjs`, `docs/task-1.5.5b4-local-real-adapter.md`, `docs/task-1.5.5b4-ubuntu-runbook.md`.

Archive `Shop_TNS_Task_1.5.5B4_Local_Real_Adapter_Review.zip` ngoài repository dùng Git HEAD làm baseline. Bao gồm source snapshot, complete diff, baseline/final manifests, migration và compiled JS checksums, inventories, sanitized evidence/logs và verifier forward/reverse. Verifier kiểm CRC/member SHA-256, protected preservation và diff tái dựng hai chiều; kết quả chi tiết trong `review/verification.json`. SHA-256 ZIP bàn giao riêng để tránh self-reference. Không chứa credentials, private ledger, weights, dumps, `.git`, dependencies hay build output. Chữ ký review và explicit run approval vẫn là blocker trước inference thật.


### Task 1.5.5B.4 — Final Patch (B4-F01 / B4-F02)

Prepatch verification: HEAD `58bcf28b9c618aaabafd213631e7a3f4039b43d8`; all 229 working source files match reviewed archive `Shop_TNS_Task_1.5.5B4_Local_Real_Adapter_Review.zip`, SHA-256 `82636b79d2c8f18eea6bdcf582eafaa9632b34e8b5a5e07475549ec53b98dd4a`, CRC PASS. Its 223-file baseline also matches Git HEAD. Existing uncommitted B.4 implementation preserved.

- **F01 corrected:** deterministic path/SHA-256 execution manifest binds controls/budget, evidence/reporting, authorization, both runners/SQL authority, helpers, production migrations used by disposable DB, least-privilege provisioning, source/compiled JS, fixtures and package/lock/build config. Required inputs and TS→JS products cannot be missing; symlink directories/files, hardlinked/nonregular files fail closed. Regression mutates eight dependency classes after preparing/signing, verifies rejection, and restores exact bytes in finally; separate copied fixture covers missing files and unsafe links. Dependency lock, installed packages, Node/OS and daemon trust limits are documented. Approval architecture unchanged.
- **F02 corrected:** both LOCAL_REAL runners record monotonic first-text/terminal receive timestamps, 1-based HTTP body read ordinals and `textInEarlierReceive`. Reports distinguish `INCREMENTAL_DELIVERY_OBSERVED`, `ORDERED_SSE_INCREMENTAL_NOT_ESTABLISHED`, and `INVALID_OR_INCOMPLETE`. One body read containing text+terminal cannot establish incremental delivery. This is HTTP-reader observation, not TCP packet capture. Semantic/model/terminal/Usage/EOF checks retained, failed stream evidence is metadata only, and the existing gated-terminal regression remains. Deterministic separate/buffered/truncated cases exercise both runner parsers.

Actual sequential validation (no skipped/cancelled entries):

| Check | Pass / entries | Leaf / parent | Exit |
| --- | --- | --- | --- |
| Focused F01/F02 | 19/19 | 15 / 4 | 0 |
| Focused LOCAL_REAL | 45/45 | 40 / 5 | 0 |
| Full regression | 380/380 | 355 / 25 | 0 |
| Integration | 309/309 | 286 / 23 | 0 |

Build, secret scan and diff check: exit 0. Tests run in a credential-free source snapshot using existing installed dependencies; dependency-mutation fixtures do not edit the live working tree. Secret scans use that snapshot and all package members without reading real .env credentials. An initial build was needed to populate the clean snapshot before focused tests; npm full/integration scripts also perform their existing builds. No unchanged standalone remote suite rerun: its coverage runs within full/integration, and reviewed 14/14 standalone evidence is retained separately. Exact test-entry multiset comparisons preserve all 361 reviewed full and 290 integration entries, adding 19 entries (15 leaf, 4 parent); no existing assertions removed. No failed Final Patch test run; historical failed-run logs from the reviewed archive remain separately labeled. Final documentation append is followed by secret/diff rechecks; raw new-file diff exit 1 means content difference, with empty whitespace diagnostics required.

Final source: 230 files, eight Final Patch paths (seven modified plus one shared delivery-metadata helper; no new harness). All 24 migrations, production grant files, Source Health/commercial code and 218 originally protected files unchanged; 222 reviewed B.4 files protected byte-for-byte. IMPLEMENTATION history is append-only.

**Reviewer workflow recommendation, not enrollment/approval:** one genuinely independent human reviewer, one-time public-key fingerprint verification, offline signatures on the same exact canonical B2/B3 plan, followed by separate explicit run approval. No signing service or new authorization mechanism needed. Owner-only local authorization would lose the second-person control and needs separate approval before implementation. Until an independent reviewer is established and current signatures/gates pass, LOCAL_REAL execute remains BLOCKED. Remote approval/execution restrictions unchanged. Details and trust/resource risks are in the updated B.4 design/runbook.

Review artifact: `Shop_TNS_Task_1.5.5B4_Final_Patch_Review.zip`, containing final source, prepatch/HEAD/final manifests and source baselines, complete and patch-only diffs, test inventories/logs (including historical failures), execution-dependency/compiled-JS hashes and migration checksums. Packaging verification requires CRC, every member SHA/size, protected preservation, secret scan and complete/patch-only forward/reverse reconstruction against extracted ZIP. Archive SHA-256/size are reported outside the archive to avoid a self-hash dependency.

Actual Ollama inference POSTs **0**; external provider/paid API requests **0**. Provider Usage remains **NOT_VERIFIED**; mock workload/protocol success is not real-adapter acceptance. No service/config changes, ordinary Gateway activation, commit, push, deployment or later task started.

# Task 1.5.5B.4 — Local Approval Simplification

Ngày 30/11/2026. Owner chấp thuận rõ thay dual-signature của isolated LOCAL_REAL bằng interactive operator confirmation. Bản ghi này và Ubuntu runbook thay chính sách chữ ký LOCAL_REAL ở các phần lịch sử phía trên; không thay remote-provider approval hoặc future commercial execution authority.

Checkpoint đã xác minh: HEAD sạch `dcd548e3ba2678e713bbd9cdc6e599be7a76e74d` (`Archify`), commit ngay trước `77c1feaf303e1d72e8c55b80f79b94c9d6348e47` đúng subject `Isolated Local Real AI Adapter and Execution Readiness`, parent đúng `58bcf28b9c618aaabafd213631e7a3f4039b43d8`. Owner cho phép giữ HEAD Archify. Archive `Shop_TNS_Task_1.5.5B4_Final_Patch_Review.zip` đúng SHA-256 `f609f0c408265374adbd8bf765172e664eaf109a90ee8879cf61639f15ca461b`, CRC PASS và đủ 230 tệp source khớp từng byte. Commit Archify chỉ thêm 54 tệp `.archify/`, giữ nguyên toàn bộ.

Phạm vi năm tệp: shared `test/upstream-direct/local-real.cjs` bỏ local signature/key enrollment và env approval gate; LOCAL_REAL tests thay assertions của chính sách chữ ký cũ bằng terminal intent và thêm negative cases; remote execution test bổ sung thiếu từng chữ ký; Ubuntu runbook cập nhật lệnh; IMPLEMENTATION append-only. Không thêm harness. Đã đọc actual authorization B.2/B.3, external remote path, pinned adapter và hai SQL authority. SQL chỉ chứa generic approval_ref/plan bindings, không có verified-signature fields nên không cần sửa SQL.

Workflow: `local-real-plan` tạo exclusive private `{plan}`; `local-real-preflight` GET-only; `local-real-execute` yêu cầu stdin/stdout TTY và in toàn bộ canonical exact plan/digest, implementation fingerprint, model/digest/endpoint, workloads và deadlines/resource limits. Operator nhập chính xác `APPROVE <plan SHA-256>`. Empty/invalid input, EOF, Ctrl-C, SIGINT/SIGTERM, noninteractive input/output và timeout mặc định deny. Không `--yes`, CI hoặc environment bypass. Receipt chỉ trong process, gắn exact digest/stage, tối đa 60s từ lúc hiển thị kể cả thời gian chờ nhập, chừa đủ 30s plan validity, dùng một lần. Sau xác nhận: reread private file/digest, repeat service/runtime/resources, rehash complete B4-F01 implementation và validate exact plan, kiểm cancellation/expiry, fsync consume ledger trước handoff. Lỗi/timeout sau consume vẫn giữ marker, không replay.

Terminal xác lập local operator intent, **không chứng minh cryptographic Owner identity hoặc người thật thay vì local automation**. Trusted OS operator/terminal, dependencies và runtime vẫn thuộc trust boundary. Fingerprint không attest installed dependencies/OS/daemon; GET probes không khóa service giữa run. Hai chữ ký remote vẫn bắt buộc và có regression cho từng chữ ký bị thiếu; local receipt không cấp remote/provider scope.

Giữ pin Ollama 0.24.0, exact `http://127.0.0.1:11434/v1`, `qwen3:1.7b-q4_K_M`, model digest `8f68893c685c3ddff2aa3fffce2aa60a30bb2da65ca488b61fff134a4d1730e7`, fixed JSON/SSE, maximum hai POST/run, cap 32, inference deadline 30s và existing resources/context/concurrency/cloud controls. B4-F01 complete fingerprint, B4-F02 receive-boundary evidence, durable admission/claim/dispatch/record, lost-ACK safety, no inference retry, alias/Usage integrity, synthetic restrictions, disposable PostgreSQL và ordinary Gateway authenticated maintenance 503 giữ nguyên. Không global HTTP/SSRF exception, production switch, migration hoặc grant delta.

Lệnh Owner dùng sau review: [Ubuntu runbook](docs/task-1.5.5b4-ubuntu-runbook.md). B2 trước, chỉ sau B2 PASS/review evidence mới tạo plan B3 và xác nhận riêng. Không actual Ollama inference, external provider/paid API, real credentials, Neon/staging/production connection, commit/push/deploy, ordinary Gateway activation hoặc Task C/D/E/1.5.7 trong task này.

## Validation cuối và hồ sơ review

| Validation | Exit | Entries PASS | Leaf | Parent |
| --- | ---: | ---: | ---: | ---: |
| `npm run build` | 0 | — | — | — |
| LOCAL_REAL focused, existing test file | 0 | 51/51 | 46 | 5 |
| `npm test` | 0 | 386/386 | 361 | 25 |
| `npm run test:integration` | 0 | 315/315 | 292 | 23 |
| `npm run check:secrets` trong credential-free snapshot | 0 | 230 candidate files | — | — |
| Existing scanner trên toàn bộ tracked source/Archify | 0 | 284 files | — | — |
| `git diff --check` | 0 | no diagnostics | — | — |

Final suites không fail/cancel/skip/todo. Baseline inventory multiset đối chiếu cả tên/nesting/leaf-parent: giữ đủ 380 full và 309 integration entries, thêm sáu leaf tests. Hai tên test LOCAL_REAL được ánh xạ rõ từ signatures/signed sang confirmation/confirmed; obsolete local-signature assertions được thay bằng exact terminal approval, replay và tamper assertions theo policy mới. Remote assertions cũ giữ nguyên và bổ sung thiếu từng chữ ký. B4-F01 vẫn kiểm tám mutation paths cùng manifest/link/missing-file constraints, thêm receipt rejection sau mutation; toàn bộ B4-F02 separate/buffered/truncated assertions giữ nguyên. Không chạy historical suites riêng lẻ.

Có một focused ban đầu 50/51 do test dùng timer 50ms có thể abort trước prompt, trả AbortError ở preparation thay vì cancellation tại prompt. Đã sửa test để abort sau khi prompt hiển thị; focused cuối 51/51. Full/integration ban đầu dùng NODE_OPTIONS reporter bị trùng với reporter mà existing child-process tests tự truyền; đã dừng hai lượt đó và chạy lại lệnh npm chuẩn không NODE_OPTIONS. Logs ban đầu được giữ riêng, không tính làm final validation. Không sửa existing test để né reporter. Snapshot dependency symlink được exclude trong `.git/info/exclude` để existing secret scanner không đọc symlink như regular file; repo ignore/config không thay đổi.

Validation dùng source snapshots không `.env`/`.env.admin`, existing dependencies, mock HTTP và disposable PostgreSQL loopback; mỗi suite vẫn test-concurrency=1, full/integration chạy ở hai source directories riêng. Build cũng PASS tại working repository. Documentation hoàn tất sau tests; execution/test bytes và toàn bộ 191 implementation-manifest entries kể cả compiled dist khớp snapshot focused cuối. Không có real Ollama inference hoặc provider Usage evidence mới.

Compact review package: `../Shop_TNS_Task_1.5.5B4_Local_Approval_Simplification_Review.zip`. Gồm năm changed files, complete diff, accepted/baseline/final manifests, 24 migration checksums, implementation fingerprint/manifest, baseline inventory preservation, validation logs và updated runbook. Không duplicate unchanged source. Archive đã duyệt + complete diff phải tái dựng đúng toàn bộ 230 final B.4 source files; 225 source files còn lại và 54 Archify files giữ nguyên. SHA-256 package được trả trong báo cáo bàn giao bên ngoài ZIP để tránh self-reference.

# Task 1.5.7 — Backend Local Acceptance & Frontend Readiness

Ngày 30/11/2026 (Asia/Saigon). HEAD `d911003feef1d35d65a60688adef390a053d459f` (`Simplify Local Real Execution Approval`), parent `dcd548e3ba2678e713bbd9cdc6e599be7a76e74d` (`Archify`), nhánh `main`, tree/index sạch khi bắt đầu. Bảo toàn 54 tệp Archify. Đối chiếu manifest Task 1.5.6 khớp 223/223 tệp tại checkpoint 1.5.6 và 217/223 tại HEAD với sáu khác biệt có nguồn gốc trong Git. Khớp SHA-256 cả 24 migrations. Hai grants script giữ nguyên. Archive Local Approval không có ở các vị trí review đã kiểm, nên dùng SHA-256 được Owner cung cấp làm tham chiếu bàn giao.

Chốt backend trong phạm vi local. Dùng lại bằng chứng được duyệt 386 full, 315 integration và 51 LOCAL_REAL focused. Admin Dashboard Phase 2 có thể bắt đầu với session và Customers. Commerce, fulfillment, dedicated allocation và execution có bằng chứng end-to-end cô lập. Admin đọc metadata tương ứng. Ordinary Gateway giữ authenticated 503. B.2/B.3 real JSON/SSE, native Agent, phần real D/E, provider Usage/quota, real payment và delivery/reissue, cùng các điều kiện triển khai vẫn là release gates.

Validation Windows với Node 24.22.0/npm 11.19.1: `npm run build`, `npm run check:secrets` và `git diff --check` PASS. Đối chiếu 79 routes Admin và đủ 69 ID R/Q/P/TG. Phạm vi thay đổi gồm bốn tài liệu.

- [Nghiệm thu local và phạm vi Phase 2](docs/task-1.5.7-backend-local-acceptance.md)
- [Admin API contract](docs/admin-api-contract.md)
- [MVP release gates](docs/mvp-release-gates.md)
