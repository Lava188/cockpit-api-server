# SHOP TNS · Task 1.5.7 — Backend Local Acceptance & Frontend Readiness

**Decision (30 November 2026, Asia/Saigon)** · Close the backend foundation for the verified local scope and start Phase 2 Admin Dashboard development. The ordinary Gateway stays in authenticated maintenance. Synthetic commerce and synthetic execution have their own isolated test authority. Real execution, customer operations and public deployment remain gated.

## Checkpoint and evidence

- Branch `main`, initially clean index and working tree, aligned with local `origin/main`. HEAD `d911003feef1d35d65a60688adef390a053d459f`, subject `Simplify Local Real Execution Approval`. Parent `dcd548e3ba2678e713bbd9cdc6e599be7a76e74d` is `Archify`, whose parent is the B.4 source commit below.
- B.4 source commit `77c1feaf303e1d72e8c55b80f79b94c9d6348e47` has parent `58bcf28b9c618aaabafd213631e7a3f4039b43d8` (Source Health & Operations). Git shows 54 Archify additions confined to `.archify/`. The approval commit changes exactly five paths: the implementation record, Ubuntu runbook, interactive approval runner and two existing test files. Archify is preserved.
- Owner-accepted Local Approval review archive SHA-256 `9ae23805fd734eadc75a28c03da67b6ae99b7551524a0cee2d10be472e3c2198`. The archive and its final manifest were unavailable in the checked local review locations. This value is the handoff reference. SHA/CRC and complete final source equivalence to that archive remain unverified here.
- Available independent file comparison: the Task 1.5.6 review ZIP at the workspace parent passed CRC (local SHA-256 `40b4d15fa3ca72f91de8d0f370c3187b7d75f2ba83a4f86030bf671567b23050`). Comparing Git archive bytes by size and SHA-256, its final-source manifest matched 223/223 paths at `58bcf28` and 217/223 at HEAD. Git accounts for the six deltas in the later B.4/approval commits: `IMPLEMENTATION.md`, `scripts/test-maintenance.cjs`, `src/gateway/smoke-execution.ts`, `test/upstream-direct/runner.cjs`, `test/upstream-execution.test.cjs`, `test/upstream-gateway/runner.cjs`. The migration manifest matched 24/24 at both commits. Both production grants scripts are byte-identical between those commits.
- Reused Owner-accepted evidence attached to the approval implementation in [IMPLEMENTATION.md](../IMPLEMENTATION.md#task-155b4--local-approval-simplification): full 386 entries (361 leaf, 25 parent), integration 315 (292 leaf, 23 parent), LOCAL_REAL focused 51 (46 leaf, 5 parent), with zero final failures, cancellations, skips or todos. This is checkpoint regression evidence. Task 1.5.7 runs the local build and document checks only.
- Business end-to-end acceptance is titled **Task 1.5.4G** in the repository (G01–G16). The 1.5.5 evidence concerns upstream preparation and compatibility. B.4 F01/F02 cover complete execution fingerprint and bounded receive evidence. The final local interactive approval requires exact-plan terminal confirmation. B.2/B.3 real JSON/SSE evidence remains deferred. Commercial provider Usage and quota confidence remains `NOT_VERIFIED`. [Task G](task-1.5.4g-end-to-end-acceptance.md) · [B.2](task-1.5.5b2-direct-upstream-verification.md) · [B.3](task-1.5.5b3-gateway-smoke-test-design.md) · [B.4](task-1.5.5b4-local-real-adapter.md) · [Ubuntu runbook](task-1.5.5b4-ubuntu-runbook.md)

## Backend acceptance matrix

`LOCAL_VERIFIED` means the current local application or a local safety invariant is covered by repository review and accepted tests. `SYNTHETIC_ONLY` means isolated PostgreSQL fixture authority, synthetic payment or loopback/mock evidence. `READ_ONLY` means ordinary Admin HTTP reads. `MAINTENANCE` means protected route returns 503. `NOT_IMPLEMENTED` marks a missing workflow or decision. `REAL_VERIFICATION_DEFERRED` marks verification requiring a separately authorized real setting. A row can have distinct statuses for its implementation and release conditions.

| Area | Ordinary HTTP status | Implementation and accepted evidence |
| --- | --- | --- |
| Admin authentication and sessions | LOCAL_VERIFIED | Admin login, me, logout, hashed bearer sessions, expiry/revocation and production HTTPS guard. Migration 005, `admin*.test.cjs`. |
| Customers and API keys | LOCAL_VERIFIED | Customer create/list/edit/disable, additional Universal key issue/list/revoke and policy configuration. One-time issuance response. Package Restricted key delivery and reissue are SYNTHETIC_ONLY (G08–G09), with no ordinary delivery/reissue route. |
| Catalog and Subscription configuration | LOCAL_VERIFIED | Category, Product, Tier, model, Plan and immutable publication/retirement. Current-version eligibility and purchased snapshots. Entitlement history and revoke available. Grant/activation MAINTENANCE. Catalog tests, migrations 011–014, G10–G11. |
| Source Inventory and compatibility | LOCAL_VERIFIED | Encrypted import, containment disable, identity/profile/evidence/review, reason-coded compatibility and history. Historical assignments READ_ONLY, legacy mutations MAINTENANCE. Migrations 014–016 and Source Identity tests. Independent provider proof deferred. |
| Orders, stock, reservations, payment and fulfillment | READ_ONLY | Ordinary Admin projections. Migrations 017–020 protect distinct allowance claims, payment exposure, verified synthetic facts, obligations and fulfillment. Mutation authority is SYNTHETIC_ONLY in `fixture-fulfillment.ts`, G01–G08. |
| Dedicated allocation | READ_ONLY | Fulfillment and order allocation views. Dedicated binding and default Restricted package key are SYNTHETIC_ONLY, migrations 019–020 and G01–G11. |
| Gateway admission and dispatch | MAINTENANCE | Valid Customer key receives 503 on ordinary JSON/SSE and discovery after guards. Local PostgreSQL admission/intent and loopback single-POST transport are SYNTHETIC_ONLY, migrations 021–024, G09–G16. |
| Usage and audit | READ_ONLY | Admin Usage/execution projections, Customer-scoped historical Usage and Admin audit. Verified fixture outcomes are non-financial. Persistence/recovery and late-evidence behavior are SYNTHETIC_ONLY (G12–G15). Provider matching deferred. |
| Source Health & Operations | LOCAL_VERIFIED | Expiry, filters, provenance, owner observation and review transitions with audit replay. `source-operations.test.cjs` and [1.5.6 design](task-1.5.6-source-health-operations-design.md). Diagnostics are synthetic. Provider health is unverified. Active probe and replacement workflows are NOT_IMPLEMENTED. |
| Legacy Credit isolation | LOCAL_VERIFIED | Historical tariffs, entitlements, ledger and reconciliation READ_ONLY. Financial writes and recovery remain disabled, with no charge path on Subscription. Migrations 010–014 and 021–024, legacy deactivation suite, G16. |

### R01–R13 and Q01–Q08

Requirements come from the [Owner-approved business blueprint](task-1.5.4-approved-business-blueprint.md). Task G is the acceptance index for the detailed P cases.

| ID | Status | Implementation, evidence and remaining boundary |
| --- | --- | --- |
| R01 | READ_ONLY / SYNTHETIC_ONLY | Public quote counts distinct eligible allowances without checkout. G01–G05 exercise overlap and synthetic holds. |
| R02 | SYNTHETIC_ONLY | Atomic checkout locks/revalidates last allowance. One winner, scoped replay, G04 and migration 017. |
| R03 | SYNTHETIC_ONLY | Reservation precedes payment exposure, default 600s with policy revision. Expiry worker and payment exposure fencing, G01/G05–G06, 017–020. Real invoice finality deferred. |
| R04 | SYNTHETIC_ONLY / MAINTENANCE | Committed verified synthetic fact triggers atomic ACTIVE fulfillment or leaves an obligation (G01–G02/G06–G07). Standalone grant and activation return 503. |
| R05 | SYNTHETIC_ONLY | Committed verifier payment time plus immutable duration, even after delay/recovery, G02/G06–G07 and 019–020. Real timestamp authority deferred. |
| R06 | SYNTHETIC_ONLY / LOCAL_VERIFIED | Default scoped Restricted package key and controlled fixture reissue, G01/G08–G09. Additional Universal Admin issuance and persisted policy exist. Live enforcement and real delivery remain gated. |
| R07 | SYNTHETIC_ONLY | Dedicated allocation and canonical claim prevent overlap across aliases, 015/017/019, G02–G04. Actual provider independence deferred. |
| R08 | SYNTHETIC_ONLY | Eligibility first, then MANUAL before EXTERNAL_PURCHASED, shortest sufficient validity, priority, stable IDs. Commerce ordering test and G03, SQL quote/compatibility. |
| R09 | SYNTHETIC_ONLY / READ_ONLY | Immutable Product/Tier, model and capability evidence checks, explicit mappings and compatibility preview. G01/G09–G11 and Source Identity tests. Actual capability evidence deferred. |
| R10 | LOCAL_VERIFIED | Maintenance and fixture non-financial Usage preserve no mandatory Credit, per-request charges or Shop allowance quotas. Technical bounds remain. G12/G13/G15/G16. |
| R11 | SYNTHETIC_ONLY | 429 yields one POST with no retry/replacement/purchase. Fixture preserves allowance, G13. Real reset/quota behavior deferred. |
| R12 | LOCAL_VERIFIED / SYNTHETIC_ONLY | Historical ownership preserved on Admin reads and legacy upgrades. Aliases and expired allocation remain fenced in fixture, G03/G06/G11. No public restock operation. |
| R13 | SYNTHETIC_ONLY | Duplicate/late payment, expired reservation, missing Source and failed fulfillment preserve claims and obligations. Recovery isolated, G05–G08/G14. Refund/compensation policy pending. |
| Q01 | REAL_VERIFICATION_DEFERRED | Canonical identity works in fixtures. Approved provider, real allowance evidence and commercial authorization remain open. |
| Q02 | SYNTHETIC_ONLY / REAL_VERIFICATION_DEFERRED | Hold and exposure fencing exercised. Freshness/safety criteria for provider evidence and invoice expiry/cancel/finality still need decisions and verification. |
| Q03 | REAL_VERIFICATION_DEFERRED | Synthetic payment timestamps tested. Real authoritative time, clock skew and callback ordering unverified. |
| Q04 | NOT_IMPLEMENTED | Synthetic obligations preserve facts. Real refund, lost service time and compensation policy/operations remain open. |
| Q05 | SYNTHETIC_ONLY / NOT_IMPLEMENTED | Transient fixture delivery and controlled reissue verified. Production channel, authorization and lost delivery procedure remain open. |
| Q06 | NOT_IMPLEMENTED | Same-customer reuse, credential rotation/alias merge policy and approved workflows remain open. Historical ownership fencing is verified. |
| Q07 | REAL_VERIFICATION_DEFERRED / NOT_IMPLEMENTED | Local disable/rejection and owner review work. Real freshness/capability loss, replacement and SLA policy remain open. |
| Q08 | SYNTHETIC_ONLY / NOT_IMPLEMENTED | Fixture checkout replay tested. Public authentication, external idempotency contract and retention policy remain open. |

### P01–P36

G references are scenario IDs from [Task G](task-1.5.4g-end-to-end-acceptance.md#p01p36). C denotes `test/commerce.test.cjs`. A local PostgreSQL assertion can use a synthetic scenario without establishing live business authority.

| ID | Status | Implementation and evidence |
| --- | --- | --- |
| P01 | SYNTHETIC_ONLY | Single winning concurrent claim on last allowance across aliases (017, C/G04). |
| P02 | SYNTHETIC_ONLY | Canonical aliases deduplicated. Public and fixture stock separate (015/017, Source Identity/C/G03). |
| P03 | SYNTHETIC_ONLY | Overlap across duration Plans reflects shared claims (017, C/G02–G03). |
| P04 | SYNTHETIC_ONLY | Atomic hold/rollback/release changes stock consistently (017–018, C/G02–G05). |
| P05 | SYNTHETIC_ONLY | Expiry, exposure and payment races fence generation and claim ownership (018–020, C/G05–G06). |
| P06 | SYNTHETIC_ONLY | Concurrent payment/fulfillment replay returns same purchase, allocation and key generation (019–020, C/G06/G08). |
| P07 | SYNTHETIC_ONLY | Provider transaction cannot satisfy two Orders (019, C/G06). |
| P08 | SYNTHETIC_ONLY | Exact binding/amount/currency/time checked (019–020, C/G06). Real signatures deferred. |
| P09 | SYNTHETIC_ONLY | Late payment after safe release preserves new owner and leaves obligation (019–020, C/G06). |
| P10 | SYNTHETIC_ONLY | Locked fulfillment rechecks rights/compatibility. Loss leaves verified fact (020, C/G07/G11). |
| P11 | SYNTHETIC_ONLY | Fault injection rolls back partial fulfillment and leaves recoverable fact (019–020, C/G07). |
| P12 | SYNTHETIC_ONLY | Audit or delivery-generation write failure rolls back corresponding transaction (C/G07–G08). |
| P13 | SYNTHETIC_ONLY | Ambiguous commit lookup preserves original order/key identity (fixture fulfillment, C/G07–G08). |
| P14 | SYNTHETIC_ONLY | Lost delivery does not reveal old plaintext. Authorized reissue creates next generation (019–020, C/G08). |
| P15 | SYNTHETIC_ONLY | Three purchases independently execute through their allocations (021–022, C/G02). |
| P16 | LOCAL_VERIFIED | Deferred constraints and ACL deny partial/direct bypass. G16 ordinary-role isolation and C fault tests. |
| P17 | SYNTHETIC_ONLY | Historical owner and alias conflict guard against cross-owner reuse (015–016, Source Identity/C/G03/G06). |
| P18 | LOCAL_VERIFIED | Pending, revoked and legacy packages yield no Subscription candidates (013, Subscription Authorization/G16). |
| P19 | SYNTHETIC_ONLY | Retired purchased rights and key-policy selection/preferred/expiry ordering (013, 021–022, G09/G11). |
| P20 | SYNTHETIC_ONLY | Admission and dispatch revalidate operational state and timing after lock waits (021–022, C/G11). |
| P21 | SYNTHETIC_ONLY | Fenced single-use intent rejects scope/deadline/ambiguous-commit dispatch (021–022, C/G14). |
| P22 | SYNTHETIC_ONLY | Strict JSON/SSE terminals and redirects, no POST retry (transport tests/G12–G13). |
| P23 | SYNTHETIC_ONLY | Exact non-financial Usage and NULL invalid observations (protocol Usage/C/G12–G15). |
| P24 | LOCAL_VERIFIED | Populated migrations preserve legacy business/history rows (013→016, 022→024 fixtures, G16). |
| P25 | SYNTHETIC_ONLY | Sanitization, malformed/truncated terminal handling, UTF-8 and backpressure (transport tests/G12). |
| P26 | SYNTHETIC_ONLY | Validity order stable to microsecond. Skip ineligible candidates (015/019, C/G03). |
| P27 | SYNTHETIC_ONLY | Required evidence, model/capability and credential revisions gate readiness (015–016, Source Identity/G01/G11). |
| P28 | SYNTHETIC_ONLY | Atomic checkout snapshots exact terms and replays after catalog changes (017–020, C/G04/G10). |
| P29 | SYNTHETIC_ONLY | Possible payment exposure blocks release. Generation-specific reconciliation (017–020, C/G05). |
| P30 | SYNTHETIC_ONLY | Elapsed paid validity is never restarted by the fixture processor (019–020, C/G06/G11). |
| P31 | SYNTHETIC_ONLY | Default Restricted policy survives reissue. Additional Universal policy remains configurable (019, C/G08–G09). |
| P32 | SYNTHETIC_ONLY | Durable outcome/finalization and interrupted metadata recovery (023–024, C/G14–G15). |
| P33 | SYNTHETIC_ONLY | Discovery waits for committed changes and returns scoped distinct models (024, C/G09–G11). |
| P34 | LOCAL_VERIFIED / MAINTENANCE | HTTP, CLI and SQL keep obsolete fulfillment disabled. Startup checks migration 024 and ACL (legacy deactivation/G16). |
| P35 | MAINTENANCE | Authenticated ordinary JSON/SSE and discovery return 503 without upstream traffic or billing writes (maintenance test/G16). |
| P36 | SYNTHETIC_ONLY | Concurrent additional payments preserve one canonical fulfillment and separate obligation (019–020, C/G06). |

### TG01–TG12

W01–W08 are loopback protocol workloads. B.4 approval/adapter regressions cover local controls, and Task A establishes the existing [transparent Gateway contract](task-1.5.5-transparent-gateway-contract.md). Real checks remain release conditions.

| ID | Status | Evidence and open requirement |
| --- | --- | --- |
| TG01 | SYNTHETIC_ONLY | W01 transport/claim and matched output. B.2/B.3 real endpoint and request correlation deferred. |
| TG02 | SYNTHETIC_ONLY | W01–W02 match JSON and SSE content to mock provider. Independent origin deferred. |
| TG03 | SYNTHETIC_ONLY | W01/W05 preserve request fields after model mapping. Real provider semantics and bounds deferred. |
| TG04 | SYNTHETIC_ONLY | W03/W04/W07 preserve tool schema, call IDs, results and reasoning items. Native Agent and tools deferred. |
| TG05 | SYNTHETIC_ONLY | W02/W08/G12 exercise live incremental loopback SSE, ordering and terminal behavior. Real SSE, proxy and Agent behavior deferred. |
| TG06 | LOCAL_VERIFIED | R10 and W08/G12–G16 preserve non-financial Subscription behavior. Independent provider Usage/cost attribution deferred. |
| TG07 | SYNTHETIC_ONLY | W01/W07 verify purchased model mapping and caller reasoning/schema/cap fields. Actual model/version and structured output deferred. |
| TG08 | SYNTHETIC_ONLY | W08, G13/G14 and B.4 guards exercise one POST, no replay/retry/switch, bounded errors and ambiguous outcomes. Real adapter verification deferred. |
| TG09 | SYNTHETIC_ONLY | W06/W08/G14–G15 verify immutable attribution, Usage/null and recovery. Independent provider correlation/Usage deferred. |
| TG10 | SYNTHETIC_ONLY / NOT_IMPLEMENTED | W06 retains original attribution and observes mock 404 after the next request changes Source. Provider-managed state ownership/affinity needs a policy and implementation before affected native Agent continuity claims. |
| TG11 | SYNTHETIC_ONLY | W01/W08/G09/G11/G13 exercise rights and sanitized upstream outcomes including 429. Real access and quota scope deferred. |
| TG12 | REAL_VERIFICATION_DEFERRED | Capability matrix labels scope and evidence. Real Task E acceptance and claims require approved provider/model/scope evidence. |

## Phase 2 Admin Dashboard

| Module | Implementable screens and operations | Disabled actions and backend gaps |
| --- | --- | --- |
| Overview | Session-aware home with recent Orders, Source reviews, Usage and audit from existing bounded list reads. Show partial errors and empty states. | No aggregate KPI/health summary, totals or reporting API. Do not present page lengths as totals or operating revenue. |
| Customers and API Keys | Customer search/list/detail, create/edit/disable, key list/issue/revoke/policy and one-time key dialog. Customer Usage link. | No package reissue, secure customer delivery or session/user administration workflow. Label policy live enforcement false. |
| Product Catalog | Category/Product/Tier lists and editors, Model list/status, Plan list/detail, publish review and immutable version history/retire. | Tariff history read-only. No draft editing, tariff mutation or complex sales actions. Publication does not enable sales. |
| Source Inventory | Filtered list, approved endpoint picker, import/detail/disable, identity/profile history and forms, compatibility preview by Plan Version. | Legacy mapping and assignment history read-only. No assign/import-and-assign/replace/end, credential rotation or re-enable workflow. |
| Subscriptions and Allocations | Customer Entitlement list/detail/revoke with purchased terms, lifecycle and allocation view. Use Order-to-allocation links where available. Historical Ledger tab for legacy records. | Manual grant/activation unavailable, allocation list/detail read-only, no cross-customer Entitlement search or allocation mutation endpoint. |
| Orders and Payments | Plan inventory, Orders and detail, blocking reservations, payment list/detail, obligations and linked allocation. Label synthetic data and purchase disabled. | No checkout, invoice, callback, cancel, refund, retry, fulfillment or obligation action. Only paging on commerce lists. |
| Source Health & Operations | Expiry/review filters, Source detail with health provenance and recent diagnostics, forms for record/acknowledge/confirm/resolve, with stale-state reload. | No probe, verified health monitor, automated alerting/replacement or automatic commercial/routing effect. Containment disable remains a separate action. |
| Usage and Audit | Filtered Usage and audit logs, execution history and observed/final outcomes. Inspect retained legacy reconciliation read-only. | No export, aggregate analytics, revenue/charge inference, settlement or independent provider reconciliation. |

**Recommended Phase 2 starting task** · Build the Admin shell and same-origin API client, login/me/logout and protected navigation, then exercise Customer list/detail with paging, authentication, error and empty states. This establishes a reusable session and data flow before enabling mutations or wiring commerce reads. [Admin API contract](admin-api-contract.md) · [Release gates](mvp-release-gates.md)

## Validation scope

Windows local checkout, Node 24.22.0 and npm 11.19.1. Build, secret check and diff whitespace check are recorded in the [Task 1.5.7 implementation entry](../IMPLEMENTATION.md#task-157--backend-local-acceptance--frontend-readiness). No service connections or new regression runs were needed for the documentation diff.
