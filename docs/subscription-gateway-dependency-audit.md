# Task 1.5.3 dependency audit

Checkpoint: `0152ec9709ee4f4c043b4f54c8b0f2b1f33e7dbc` (Task 1.5.2 + F01), following `3ee0f5cdf46cd53e1fb662c6aa4543188b9e3eb6` (Task 1.5.1). Repository inspected locally; no remote services used.

Recent evolution: 3ddb6ee introduced Source inventory, encryption and routing; 8521eb9 added Admin authentication; 18ecfc1 introduced catalog/entitlements/Credit; 2ffea73 integrated financial admission, evidence and recovery (008–010); 3ee0f5c removed these from the HTTP graph; 0152ec9 introduced Subscription catalog, independent pending purchases, immutable tier/model snapshots (011) and all-model new-grant eligibility/replay correction F01 (012).

| Component | Classification | Current behavior | Target / required change | Validation |
| --- | --- | --- | --- | --- |
| gateway/gateway.module.ts | REUSE | Auth + Customer rate guard, 503 responses/models | Preserve maintenance; no new providers or route | Actual Nest maintenance/startup tests; zero POST and execution changes |
| gateway/legacy-forwarding.ts | ISOLATE | BillingService admission/claim/evidence/finish before/around forwarding | Keep historical, unregistered; replace orchestration in 1.5.4 | Maintenance module graph, historical files retained |
| billing/billing.ts | ISOLATE | Credit estimator, selector, Source credential read, recovery worker | No Subscription calls or production worker | Runtime ACL + module graph |
| billing/contract.ts | EXTRACT | Mixed protocol helpers + billable text restriction/estimation | Three protocol functions moved to protocol/responses.ts, compatible re-exports | Protocol/Usage/SSE regressions; financial helpers unchanged |
| gateway/sse.ts | EXTRACT | Incremental Responses frame observer, last raw usage, financial import | Non-financial import; terminal outcome and bounded EOF observation; optional strict malformed-data behavior for new transport | SSE + new transport tests |
| catalog/selection.ts | ISOLATE | Credit/Tariff, estimates, Customer Source coverage | Never use for Subscription; new SubscriptionAuthorization | SQL fixtures and no financial columns in 013 |
| catalog/catalog.ts | REUSE | Admin sales/catalog and exact price formatting | Preserve F01 all-model new-sale requirements, no reuse for purchased authorization | Existing catalog/F01 tests |
| catalog/entitlements.ts | REUSE | Independent pending purchase, revoke, preferred Key metadata; activation unavailable | Preserve pending-only, immutable rights, policy metadata | Existing HTTP and new DB negatives |
| catalog/coverage.ts | REPLACE_LATER | Customer-level Source coverage locks | Historical/admin only; dedicated Entitlement allocation needed | Integration design; no selection dependency in 013 |
| api-keys/api-keys.module.ts | REUSE | Authenticates HMAC bearer, active owner/key/expiry | Trusted server identity input; candidate SQL revalidates identity/policy | Maintenance auth and candidate fixtures |
| provider/provider.module.ts | REUSE | Decrypt Source, call fixed secured policy path | Same ProviderService in unregistered transport | Real encrypted synthetic Source + loopback HTTP |
| provider/sanitize.ts | REUSE | Recursive key/value credential redaction, generic provider error, 16 MiB JSON bound | Same helper; never log raw provider content | Redaction, malformed/oversized JSON tests |
| sources/sources.module.ts | REPLACE_LATER | Inventory and Customer-exclusive assignments, legacy selection | Dedicated allowance/allocation relationship still missing | Preserve Source security tests; 1.5.4 design |
| sources/upstream-policy.ts | REUSE | Exact base allowlist, all-address DNS checks, pinned connection, original host TLS, no redirects, fixed POST /responses | No bypass for tests; loopback explicitly allowlisted | Restored security cases + redirect/one POST |
| usage/usage.module.ts | REUSE | Customer-scoped historical rows, request_billing charge projection | Preserve historical API; new metadata-only observer/sink separate | Maintenance history/isolation tests |
| admin/management.ts | REUSE | Admin historical Usage attribution via request_billing | Keep historical attribution; future left join to non-financial attribution | Existing maintenance history tests; integration design |
| admin/privileges.ts | REUSE | Effective column/function/grant-option/PUBLIC/ownership checks | Add 013 checkpoint, candidate gateway-only grant, private interval helper | Role tests + actual startup missing/excess grants |
| migrations 001–005 | REUSE | Identity, Source assignment, execution and Admin baseline | Byte-for-byte unchanged | SHA-256 vs committed HEAD |
| migrations 006–010 | ISOLATE | Financial catalog/admission/evidence/recovery history | Immutable, runtime execution permissions remain denied | Populated migration and maintenance tests |
| migrations 011–012 | REUSE | Pending-only Subscription, identity guard, immutable terms, F01 new-grant eligibility | Unchanged; 013 only adds read-only functions | Hashes, activation denial, populated 012 upgrade/replay |
| deploy grants (both scripts) | REUSE | Reset table/column/function ACLs; reject excessive effective rights | Require 013; grant candidate only to Gateway; neither role gets interval helper | Repeat application + runtime validation |
| scripts/check-runtime.cjs, verify-runtime.cjs, configure-runtime.cjs | REUSE | Delegate effective ACL checks to validateGatewayPrivileges | Automatically enforce 013 through shared validator; no remote invocation in this task | Shared validator + actual startup tests |
| test-maintenance.cjs | REUSE | Explicit complete inventory; historical mixed contracts excluded | Add four classified files; preserve baseline test names/assertions (one latest migration count advances) | Full active and integration suites |
| historical mixed test files | ISOLATE | Mandatory Credit and old transport expectations mixed | Original files retained; four non-financial final-patch cases copied verbatim to active security suite | Test inventory and focused security run |

## Boundary and privilege details

`subscription_candidates(uuid,uuid,text)` is a STABLE, SECURITY DEFINER, SELECT-only function owned by the migration owner. Search path is `pg_catalog,pg_temp`; every application relation is qualified. PUBLIC has no EXECUTE. Gateway receives only EXECUTE; no direct catalog/Source/financial grants are added. Admin is explicitly denied this function. The reusable immutable interval predicate is owner-only; its invoker is the trusted candidate function. Both grants scripts and startup validate owner, definer flags, fixed search path and exact effective ACLs. A stale 012 runtime cannot start the new code.

The function accepts IDs because it is internal SQL discovery, not authentication. Possessing a pair of UUIDs is not proof of a bearer token. Only server-authenticated Identity may reach SubscriptionAuthorization; no HTTP candidate endpoint is exposed. The service and transport are unregistered. Results say `executionAuthorized:false` and contain no Source, secret, tariff, balance, estimate or dispatch token.

## Technical limits retained

RATE_LIMIT_RPM defaults to 60 per Customer across Keys; BODY_LIMIT_BYTES defaults to 1,048,576 (configured range 1,024–10,485,760); REQUEST_TIMEOUT_MS defaults to 120,000 (10–3,600,000). JSON response parsing remains bounded at 16 MiB and an SSE frame at 2 MiB (existing parser string-length bound). These are infrastructure/abuse safeguards, not purchased allowance rules. No new Subscription commercial token, request or concurrency caps exist. No active BILLING_* output-estimation configuration is restored. Suitability for real native Agent workloads, Unicode byte/character bounds and protocol-specific limits belongs to Task 1.5.5.

The parser handles the existing synthetic Responses JSON/SSE contract, including fragmented UTF-8, CRLF, multiline data, comments and [DONE]. It buffers a frame, not a whole stream. It does not verify full Agent/tool/state protocols. Strict new transport rejects malformed data frames, ignores incomplete trailing frames for successful outcome, and never synthesizes a completion event. Historical permissive parser mode remains available for unchanged historical callers.
