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
