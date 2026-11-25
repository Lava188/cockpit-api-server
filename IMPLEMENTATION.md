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
