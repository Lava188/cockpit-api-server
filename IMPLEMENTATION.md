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
