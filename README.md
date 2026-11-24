# AI API Gateway MVP

Standalone NestJS 12.5 / TypeScript service for Node.js 24. The existing `D:\cockpit-api-poc` is untouched. A provider adapter uses native `fetch` and a configured base URL; no provider-specific credentials belong in business modules.

## Local setup (PowerShell)

```powershell
Set-Location D:\cockpit-api-server
npm ci
Copy-Item .env.example .env
# Edit .env locally before starting services.
docker compose up -d postgres
npm run migrate
npm run bootstrap -- "Initial client"
npm run build
npm start
```

Docker Desktop must be running for Compose. Alternatively use an existing PostgreSQL database and update `DATABASE_URL`. Migrations and bootstrap require trusted local database access; no public administrative endpoint exists. Do not point tests at production databases.

Replace every `CHANGE_ME` value. Generate an independent high-entropy hash secret with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` and save it securely. URL encode database passwords. `DATABASE_URL` must match the Compose database credentials. Use a separate upstream credential; never share it with gateway clients. Changing `API_KEY_HASH_SECRET` invalidates existing keys.

Bootstrap prints `{clientId, apiKeyId, apiKey}` once after committing. Deliver it securely; do not save output to logs. Optional expiry: `npm run bootstrap -- "Partner" "2027-01-01T00:00:00Z"`. Revoke with `npm run revoke -- <apiKeyId>`. Each bootstrap creates a new client and key. No key retrieval operation exists. Additional keys for an existing client can be issued through the repository in trusted administration code. Trusted administrators can deactivate `clients.active` or `api_keys.active`; authentication checks these flags, revocation and expiry on every request.

## Neon Cloud PostgreSQL (Task 0.2)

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

Ending or replacing targets an assignment UUID and retains history. Replacement rolls back fully if the new source cannot be assigned. Existing in-flight requests keep their recorded source and assignment. Eligibility is evaluated when selecting a source. Disable/end affects subsequent selections and does not forcibly terminate existing streams. Listing availability derives from ACTIVE status, expiry and absence of an active assignment. Key validity/quota must be managed operationally during this milestone.

CLI actors are recorded as developer-cli. This is a trusted operator label, not authenticated Admin identity or full Admin RBAC. SourceAdminService contains reusable business operations for a later protected Admin API. There are no Admin HTTP routes. Operational statuses other than DISABLED currently require controlled administrative DB maintenance. Source credentials are never returned by list, usage or CLI operations. Customer usage remains metadata-only and contains no prompts.


Final patch admission uses migration 003_request_admission.sql. Source selection is provisional. UsageRepository.start calls public.admit_request to revalidate the Customer/key, active assignment, source status, expiry and exact model while holding SHARE row locks. The function inserts started usage in the same autocommitted statement. Admission commits before upstream DNS/network I/O. Assignment end/replace and source disable conflict with those locks. Already admitted streams retain attribution and may finish. A failed insert rolls back admission and prevents forwarding. The SECURITY DEFINER function uses qualified public tables and search_path=pg_catalog,pg_temp. PUBLIC execution is revoked; deploy/least-privilege.sql grants EXECUTE to gateway_runtime without inventory UPDATE rights. Apply migrations with the trusted schema owner, never runtime or source_admin.

ProviderService initializes encryption and connection policy once at application startup. Changing keys or allowlists requires application restart. Decrypted credentials remain request-local. DNS results are validated once and the connection lookup returns only that pinned address, with explicit family and autoSelectFamily disabled. Cancellation ends the wait for DNS and prevents a later connection, although an operating-system DNS lookup already in progress may finish in the background.
