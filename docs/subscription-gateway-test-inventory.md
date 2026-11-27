# Task 1.5.3 test inventory and coverage classification

The explicit inventory in scripts/test-maintenance.cjs rejects unclassified *.test.cjs files. No historical test file is deleted or silently relaxed. The sole existing migration assertion that changes is the latest migration count (12 → 13); all original 012 checksum, history, replay and disabled-model assertions remain.

## Active files

| File | Classification / evidence |
| --- | --- |
| billing-readiness-upgrade, billing-review-upgrade | Local populated financial upgrades; preserve accounting facts |
| catalog-migration | Local populated catalog migrations and ledger ordering |
| config, database | Configuration, TLS option validation, checksum/idempotency/atomicity |
| gateway-startup | Actual Nest application startup under restricted roles; owner/excess ACL and missing 011/012/013 fail |
| release | Artifact safety and staging configuration assertions; no deployment |
| sanitize, sse | Existing credential and bounded incremental protocol assertions |
| maintenance | Actual authenticated HTTP 503, invalid auth, zero POST/financial/execution mutation, historical Usage scope and unregistered new transport |
| subscription-catalog | Real Nest/PostgreSQL pending grants, immutable terms, Key policy metadata, F01 sale/replay/concurrency |
| subscription-migration | Populated historical upgrades and immutable rights; original assertions retained through 013 |
| subscription-authorization | Real populated 012→013 + repeat migration/grants + restricted role negatives; separate synthetic recordset positive-rule test |
| gateway-transport | Real encrypted synthetic Source, actual ProviderService and loopback secured POST; isolated fake dispatch authority and metadata sink only |
| protocol-usage | Exact integer extraction, duplicates/conflicts/unknown/lifecycle, independent of finance |
| transport-security | First four non-financial tests copied verbatim from historical final-patch: startup security objects, certificate chain/hostname, pinned DNS/exact paths, cancellation during DNS |

Full npm test selects 16 files. npm run test:integration selects seven transition/component files (maintenance, subscription-catalog, subscription-migration and four new files). Focused authorization runs one file; focused protocol/transport/security runs three. No test connects to a cloud database or real AI service.

## Historical files retained

Historical/mixed Task 1.4 snapshot: admin, admin-final-patch, billing-business, billing-evidence-readiness, billing-review, billing, catalog, final-patch, gateway, integration, mock-upstream, privileges, rate, sources, task13-final-patch. billing-migration remains in Task 1.5.1 because its SELECT * shape comparison predates Subscription discriminators. They are unchanged. Mandatory Credit admission, settlement, exact charges, Source routing tied to Credit activation and old public execution assertions are historical contracts, not current commercial requirements.

The former gateway/integration streaming, sanitation, cancellation, model normalization, Usage and redirect assertions are represented in new component tests and existing maintenance/SSE tests. Source assignment exclusivity and credential privacy remain exercised in subscription-catalog and maintenance. Historical financial scenarios are not re-enabled to test transport.

## Requested coverage map

Numbers refer to the 60 coverage requirements in Task 1.5.3.

| Requirements | Evidence and scope |
| --- | --- |
| 1–3, 7 | Server ApiKeyGuard in real HTTP baseline; actual DB negative UUID ownership cases; actual SELECT over isolated positive identity fixtures detects inactive/revoked/expired/wrong-owner keys and Customers |
| 4–6 | Real PostgreSQL contains pending/revoked Subscription and legacy ACTIVE Entitlements; read-only candidate returns none |
| 8–10 | Actual SQL SELECT over synthetic recordsets checks both locked kinds, no fallback, Universal preferred/expiry/creation/UUID ordering |
| 11–13 | Same SQL fixtures exercise absent/wrong immutable rights/version, future/expired/unactivated intervals, retired purchased version and unrelated disabled model |
| 14–15 | Migration/source audit: no financial or Source selection dependencies, result says executionAuthorized:false; SQL role has no execution write or legacy admission privileges; no public candidate route |
| 16–19 | Component with actual ProviderService and encrypted Source: body preservation, mapped/public identities, absent default cap, unchanged caller cap |
| 20–25 | Nested secret keys/values, sanitized HTTP errors, 16 MiB JSON bound/malformed JSON, abort/timeout, redirects, one POST maximum; no retry on metadata sink failure |
| 26–29 | Gated loopback server verifies downstream first frame before EOF; parser byte-fragment UTF-8 and CRLF; multiple frames; explicit completion |
| 30–37 | Failed/incomplete terminals, terminal-status conflict, EOF/malformed/partial tail, abort, drain/disconnect wait, 2 MiB frame bound, redaction, no synthesized terminal, exactly one POST on dispatched scenarios |
| 38–44 | Exact Number safe-integer inputs, BigInt sum, contradictory totals, NULL unknown, equivalent duplicates, conflict flags, incomplete lifecycle; real JSON/SSE outcomes and pure observer tests |
| 45–46 | Transport has no DB/financial dependency; monitoring receives exact allowlisted normalized metadata and no content/secrets/raw Usage |
| 47–52 | Actual Nest endpoints: valid auth 503, invalid auth 401, mock POST count zero; full execution/financial history snapshot unchanged |
| 53–55 | Real DB activation/identity/ACL guards plus subscription-catalog HTTP pending/F01/replay/concurrency tests |
| 56–58 | Scoped Customer/Admin historical reads and role-denied old unbilled/billed admission/reservation/settlement/recovery/direct writes/credential reads |
| 59–60 | Actual module graph excludes GatewayTransport/SubscriptionAuthorization/BillingService; actual startup rejects absent 013, candidate grant missing/PUBLIC and prior excessive permissions |

## Explicit deferred verification

Positive live Subscription authorization/admission cannot be tested against ACTIVE database rows because the accepted pending-only constraint remains effective. Tests use the same relational SELECT over JSON recordsets (no real ACTIVE insert, no disabled triggers/constraints), plus actual production-schema negatives. Task 1.5.4 must provide allocation-aware activation, dedicated Source composite ownership, durable admission/claim/persistence and crash/concurrency tests. Synthetic dispatch authority is not production authorization evidence.

Dedicated allowance independence, provider compatibility, Source failure/replacement, native Agent/tool/state protocol and real workload suitability are unverified. Task 1.5.4 supplies allocation/admission; Task 1.5.5 supplies Agent protocol verification. Neon/staging/production and real upstream providers were not accessed. There are no skipped tests representing these deferrals: they are unimplemented future integrations, explicitly separated from tested foundation rules.


## Final Patch F01–F02 additions

The pre-patch snapshot and original review manifest preserve the 125-entry baseline. An independent eight-entry synthetic reproduction exercises the actual parser and GatewayTransport: duplicate-property credential scenario plus three false-completion scenarios, each at both levels. All eight fail before correction and pass afterwards. The reproduction harness is included under review/ in the correction archive; no production bypass is added.

Existing test files are extended: sse covers canonical data, duplicate/discarded encodings, property keys/values, post-model sanitization, safe metadata, fragmented UTF-8/CRLF/multiline framing, invalid envelopes and valid optional metadata, errors, conflicts and bounds. gateway-transport adds real loopback output/monitoring assertions for F01/F02, explicit terminal statuses, generic error Usage exclusion, conflicts gated across separate chunks, and timeout/cancellation after a terminal but before EOF. protocol-usage adds the reusable strict classifier's authority rules. Existing 125 test entries and their assertions are retained. transport-security only loses its redundant blank line at EOF.

Final totals and leaf/parent inventories are recorded in the appended IMPLEMENTATION report and review validation summary. Final full/integration logs provide test names for comparison with the baseline. The integration runner retains its seven transition/component files; the standalone SSE file also runs in the full/focused suites.
