# Task 3.7 — Automated procurement

Status: R7 (R1–R4 plus the B03 Source re-verification job chosen by the Owner, option A, with the R5 and R6 review fixes). Worker version `3.7-r7`. Only the fixture connector exists. **No real supplier connector is implemented**; `UnconfiguredConnector` fails closed for any supplier whose `PROCUREMENT_CONNECTORS` entry is missing. Gateway execution stays `off` by default and is unchanged.

## 1. Components

| Piece | Location | Runs in |
|---|---|---|
| Schema, state machine, budget, import | `backend/migrations/048_procurement_core.sql` | PostgreSQL (SECURITY DEFINER functions) |
| Connector interface + fixture HTTP connector | `backend/src/procurement/connector.ts` | worker, Admin quote |
| Worker loop (lease, fencing, backoff, heartbeat, SIGTERM) and Source re-verification (B03) | `backend/src/procurement/worker.ts` | worker process |
| Worker entry | `backend/src/procurement-worker.ts` → `dist/procurement-worker.js` | **separate process** |
| Admin API `admin/procurement/*` | `backend/src/procurement/admin.ts` | Backend |
| Dashboard panel | `frontend/src/features/sources/Procurement.tsx` on `/suppliers` | Dashboard |
| Fixture supplier with command ledger | `backend/test/fixtures/procurement-supplier.cjs` | test / QA only |
| Worker grants | `backend/deploy/procurement-worker-privileges.sql` | Owner, once |
| Service examples (no secrets) | `backend/deploy/procurement-worker.service.example`, `backend/deploy/com.shoptns.procurement-worker.plist.example` | host |

The Backend never purchases and never re-verifies. It only (a) asks the connector for a **quote** when an Admin requests one, and (b) consumes the `procurement_outbox` (SOURCE_READY / PREPARATION_FAILED / TERMS_CHANGED) in the existing Telegram 5 s tick to send the deferred invoice. Only the worker calls `create` and `verify`. There is no procurement runner inside the Backend, so starting the worker never duplicates work there.

## 2. Source order and the two branches

Allocation order for a Buyer: **MANUAL** Sources → **EXTERNAL_PURCHASED** Sources (already imported by procurement) → **preparation intent** (buy one).

* **Buyer branch**: `confirm` reserves. If there is no stock and the plan version maps to an approved offer with `buyerDemandEnabled`, `procurement_buyer_demand` opens a BUYER_DEMAND intent and holds `least(maxPerPurchase, maxBuyerExposure)`. The Buyer sees "preparing". When the worker imports the Source, it calls `telegram_reserve` in the same transaction and writes SOURCE_READY. The Backend re-checks terms and sends the invoice once. **No Customer is created before payment.** Intents expire after 1 h (PREPARATION_FAILED).
* **Admin batch**: Admin quotes (`POST quotes`), then confirms a finite batch with `maxTotalMinor` and `expiresAt` (`POST batches`). The batch reuses the quote; replays with the same quote are idempotent.
  The dashboard keeps the confirmation session (selection, quote, maximum total, batch expiry and an uncertain confirmation outcome) in memory only, outside the page tree, so the same quote can be re-confirmed after the page remounts; it is dropped when the administrator session changes and never written to browser storage. A session check that fails with anything but 401 (backend down) keeps the dashboard on screen with a warning banner; a 401 still logs out (R7, QA5-01). The stock panel does not count long packages that sell only through renewal coverage (QA5-02, §12).
* B02: "out of stock" (no Source, no preparation path) is reported separately from scope/plan errors and from "preparing".

## 3. Job states

`BUDGET_HELD → DISPATCH_PREPARED → SUBMITTED → (UNKNOWN) → DELIVERING → ELIGIBLE | QUARANTINED`, terminal also `REJECTED`, `CANCELLED`, `FAILED`. Each item is `PENDING/READY/QUARANTINED/DUPLICATE/FAILED/MISSING`.

* The reference `tns-…` is unique and is sent to the supplier with the dispatch quote reference and expected total. After a crash between `prepare_dispatch` and `record_dispatch` the worker **looks up, never re-creates**.
* Replay of create after an unproven outcome happens only when the dispatch marker recorded an idempotency guarantee **from the same connector revision** (digest of the connector config and endpoint) and the recorded window (`idempotencyWindowSeconds`, default 3600 when `idempotentCreate`) is still open, and only while policy, stop flags and the intent still allow a purchase. A later configuration change never authorizes a replay.
* Reconciliation is bounded: unproven outcomes (not found, conflicts, rejected without charge proof) stop after `PROCUREMENT_LOOKUP_LIMIT` lookups; any job that may have reached the supplier stops when its deadline passes, including when the lookup reads themselves fail. The job then enters `RECONCILE_REVIEW`, is never claimed again, and keeps its hold `HELD`. Late receipts are still accepted into the inbox.
* Before dispatch, a Buyer preparation is rechecked under the Commerce lock: Plan Version still published with the same price and term, Buyer active, scope and rollout slot still valid. If valid stock appeared meanwhile, it is reserved for the Buyer and the job closes with `STOCK_AVAILABLE` without any supplier call.
* Settlement needs charge evidence: a rejection releases the hold only with an explicit zero charge; a completed delivery without a charge stays `RECEIVED`/`AWAITING_CHARGE` with the hold `HELD`. On settlement the charge and the quoted fee and discount are allocated per ordered item.
* Receipts are accepted only from a worker/fencing pair recorded in `procurement_attempts`, for the job's own reference and supplier account. The same supplier item reported with different content is recorded in `procurement_delivery_conflicts` and blocks automatic import.
* `emergencyConnectionStop` is checked before every connector call (including read retries); `stopNewPurchases` only blocks create, so lookups and receipts continue.
* Lease + fencing: each claim increments `fencing`. Writes from a stale lease are rejected except delivery inbox rows, which are immutable and safe to store.
* Overrun (charged > quoted) sets `review_required` and automatically turns on `stop_new_purchases`.

## 4. Budget

Per account policy (immutable revisions, approve/revoke audited): `maxPerPurchaseMinor`, `maxPeriodTotalMinor` (per day in `periodTimezone`), `maxExposureMinor` (held + settled minus sold), `maxBuyerExposureMinor`, `maxUnsoldUnits`, `maxConcurrency`, `maxBatchQuantity`, `balanceMaxAgeSeconds`, `validFrom/validUntil`, `buyerDemandEnabled`.

Spendable = newest balance snapshot (`AVAILABLE_AFTER_LISTED_DEBITS`, younger than `balanceMaxAgeSeconds`) minus every non-released hold at `DISPATCH_PREPARED`+ whose reference is not listed in that snapshot. Accounts sharing a wallet share this figure, so the same debit is never subtracted twice and never ignored.

Controls (singleton, audited, reason required): `stopNewPurchases` (no new dispatches; reconcile continues), `emergencyConnectionStop` (no supplier calls at all, quotes return 409).

## 5. Worker operation

Environment (all read from the process environment; nothing is hardcoded):

| Variable | Meaning |
|---|---|
| `PROCUREMENT_DATABASE_URL` | URL for the `procurement_worker` role, any host/port/database |
| `PROCUREMENT_CONNECTORS` | Required on **both** the Backend and the worker. JSON map supplier connector → config, e.g. `{"fixture":{"kind":"fixture-http","baseUrl":"http://127.0.0.1:3171","idempotentCreate":false}}`. Optional `idempotencyWindowSeconds`. **Set the same value on the Backend** (QA-01): the Admin quote is read by the Backend; without the entry `POST /admin/procurement/quotes` returns 503 `procurement_connector_not_configured`. |
| `SOURCE_ENCRYPTION_KEYS`, `SOURCE_ENCRYPTION_VERSION`, `SOURCE_FINGERPRINT_KEY` | same values as the Backend, to encrypt delivered credentials |
| `SOURCE_PUBLIC_BASE_URLS`, `SOURCE_INTERNAL_ENDPOINTS` | approved endpoints, same as the Backend |
| `PROCUREMENT_WORKER_ID` | default `host:pid` |
| `PROCUREMENT_PID_FILE` | default `procurement-worker.pid` (in the working directory) |
| Tuning | `PROCUREMENT_LEASE_SECONDS` 60, `_POLL_MS` 2000, `_CALL_TIMEOUT_MS` 10000, `_READ_RETRIES` 3, `_BACKOFF_MS` 1000, `_MAX_BACKOFF_MS` 300000, `_LOOKUP_LIMIT` 30, `_HEARTBEAT_MS` 5000, `_GRACE_MS` 20000 |

```sh
cd backend
npm run procurement:start      # builds, then node dist/procurement-worker.js (foreground, JSON logs)
npm run procurement:stop       # SIGTERM to the PID in PROCUREMENT_PID_FILE, waits PROCUREMENT_STOP_TIMEOUT_MS
```

Each loop round the worker claims at most one purchase job and then at most one due Source re-verification (§12). On start the worker validates its own privileges and refuses to run with an elevated role. SIGTERM: stop claiming, let the current call finish within `PROCUREMENT_GRACE_MS`, write heartbeat `STOPPED`, remove the PID file, exit 0. SIGKILL at any point is recovered by lease expiry + lookup.

Heartbeat: every `PROCUREMENT_HEARTBEAT_MS` (5 s). The overview reports `heartbeatStaleSeconds: 30`; the dashboard marks a worker stale after 30 s without a heartbeat.

## 6. One-time setup (Owner)

```sh
cd backend
npm run migrate        # applies 048 using the Backend database env (QA: point it at the QA DB; staging only when authorized)
printf '%s' "$WORKER_PASSWORD" | node dist/cli.js procurement-worker-role
#   creates or alters LOGIN NOINHERIT role procurement_worker and applies deploy/procurement-worker-privileges.sql
node dist/cli.js procurement-register < registry.json   # supplier, wallets, accounts, offers (no secrets)
```

Admin grants for new functions come from `deploy/source-admin-privileges.sql` (re-apply as before); `deploy/least-privilege.sql` revokes procurement from `gateway_runtime`.

`registry.json` example for the fixture:

```json
{
  "supplier": {"code": "fixture", "name": "Fixture supplier", "connector": "fixture", "environment": "FIXTURE"},
  "wallets":  [{"ref": "wallet-1", "currency": "USD", "minorScale": 2}],
  "accounts": [{"ref": "acct-a", "wallet": "wallet-1", "label": "Account A"},
               {"ref": "acct-b", "wallet": "wallet-1", "label": "Account B shares wallet-1"}],
  "offers":   [{"sku": "SKU-1", "title": "Fixture seat", "currency": "USD", "minorScale": 2,
                "productId": "<catalog product uuid>", "planVersionIds": ["<plan version uuid>"],
                "provider": "<provider>", "realm": "<realm>", "adapter": "direct", "adapterVersion": 1,
                "baseUrl": "<approved public endpoint>", "models": ["<upstream model>"]}]
}
```

`provider/realm/adapter/adapterVersion/baseUrl` must match an existing `source_adapter_policies` row. Supplier `environment` decides the sale realm: `LIVE` only for production sales, `FIXTURE/SANDBOX` only for test realms.

Then approve a policy and choose controls from the dashboard (`/suppliers` → Procurement) or `POST /admin/procurement/policies`. MANUAL Sources continue to be imported through the existing Source routes (`POST /admin/sources`, `/admin/sources/validate-and-save`).

## 7. Admin API

All under the Admin transport + session guards; writes are audited as `procurement.*`.

| Method | Path | Body |
|---|---|---|
| GET | `/admin/procurement/overview?limit=` | — (controls, workers, accounts/policies/usage/balances, offers with canonical stock, jobs, `rechecks` (§12), `heartbeatStaleSeconds`, `connectors`) |
| GET | `/admin/procurement/jobs/:jobId` | — (items, observations without secrets, holds) |
| POST | `/admin/procurement/jobs/:jobId/cancel` | — (only before dispatch) |
| POST | `/admin/procurement/quotes` | `{offerId, accountId, quantity}` |
| POST | `/admin/procurement/batches` | `{quoteId, quantity, maxTotalMinor, currency, expiresAt}` |
| POST | `/admin/procurement/policies` | `{accountId, environment, offerIds, currency, max…, periodTimezone, balanceMaxAgeSeconds, buyerDemandEnabled, validUntil}` |
| POST | `/admin/procurement/policies/:policyId/revoke` | — |
| POST | `/admin/procurement/controls` | `{stopNewPurchases, emergencyConnectionStop, reason}` |

"Ready" counts in the overview come from the canonical commerce quote/allowance (B05), not from procurement job counters.

Refusals return HTTP 409 (503 for connector/supplier availability) with `error.code` = `procurement_<reason>` (for example `procurement_quote_mismatch`, `procurement_quote_expired`, `procurement_replay_mismatch`, `procurement_purchases_stopped`, `procurement_period_cap`, `procurement_insufficient_balance`, `procurement_connector_not_configured`); the dashboard shows the matching reason. In a batch response `state` is the **outcome of the request** (`PREPARING` = accepted, `UNAVAILABLE` = refused with `reason`) and `jobState` is **always the job's own state** (`BUDGET_HELD` on creation). A batch replay with the same quote and identical input returns the same request outcome (`state: "PREPARING"`), `replayed: true` and the job's current `jobState` (for example `ELIGIBLE`); read progress from `jobState` only. Different input is refused with `procurement_replay_mismatch`. The overview also carries `importWatermark`, a global marker over every job's imported items; the dashboard refreshes the Source inventory whenever it changes. Offer stock in the overview is split into MANUAL and EXTERNAL_PURCHASED with its `scope` (`SYNTHETIC_FIXTURE` or `PUBLIC`).

## 8. Telegram multi-Buyer rollout (B01)

Default off. Requires both `TELEGRAM_CONTROLLED_LIVE_ENABLED=true` and `TELEGRAM_ROLLOUT_ENABLED=true` in the Backend, plus an enabled `telegram_live_rollouts` revision created with:

```sh
TELEGRAM_ROLLOUT_PLAN_VERSION_IDS=<uuid,...> TELEGRAM_ROLLOUT_MAX_STARS=… TELEGRAM_ROLLOUT_MAX_OPEN_CHECKOUTS=… \
TELEGRAM_ROLLOUT_MAX_BUYER_OPEN_CHECKOUTS=… TELEGRAM_ROLLOUT_MAX_TOTAL_CHECKOUTS=… TELEGRAM_ROLLOUT_SCOPE_ENABLED=true \
node dist/cli.js rollout-scope <local database>
```

`rollout-scope` runs through the same local-pilot guard as `pilot-scope` (database `shop_tns_telegram_pilot`, checkpoint 047 or 048). On another disposable database (QA) insert the revision as the owner role directly into `telegram_live_rollouts`. After 048 is applied, the Task 3.6 preflight that expects checkpoint `047_telegram_settlement_safety.sql` (`docs/task-3.6-commercial-telegram-pilot.md:270`) must accept `048_procurement_core.sql`.

Revisions are immutable; disable by inserting a new revision with `TELEGRAM_ROLLOUT_SCOPE_ENABLED=false`. The single-Buyer pilot keeps its own one-checkout rule. Confirmation buttons expire after 900 s (B04). Refund settlement handles several refunds per checkout (B06).

## 9. Fixture supplier and QA scenarios

```sh
cd backend
npm run procurement:fixture -- --port 3171 --host 127.0.0.1 --ledger ./fixture-ledger.json \
  --wallets '{"wallet-1":{"availableMinor":"100000","currency":"USD"}}'
curl -s http://127.0.0.1:3171/__ledger            # commands seen: quote, balance, create-received, create,
                                                   # create-duplicate, create-rejected, lookup, items
curl -s -XPOST http://127.0.0.1:3171/__control -H 'content-type: application/json' -d '<json>'
curl -s -XPOST http://127.0.0.1:3171/__reset
```

| Scenario | `__control` body |
|---|---|
| Timeout before supplier records | `{"hang":{"createBefore":true}}` (worker times out → lookup NOT_FOUND → UNKNOWN) |
| Timeout after supplier records/charges | `{"hang":{"createAfter":true}}` or `{"createFailure":"after"}` |
| Lookup read failure | `{"lookupStatus":503}` (retried with backoff; past the job deadline the job moves to `RECONCILE_REVIEW`) |
| Charge not reported | `{"hideCharge":true}` (delivery completes, hold stays `HELD`, job `RECEIVED`/`AWAITING_CHARGE`) |
| Rejected with unknown charge | `{"createFailure":"after","hideCharge":true,"markRejected":true}` |
| Quote expires during balance read | `{"quoteTtlMs":300,"balanceDelayMs":500}` |
| Supplier free text / metadata | `{"reject":true,"rejectReason":"<text>"}`, `{"itemMetadata":{"note":"<text>"}}` (never shown in Admin) |
| Partial delivery | `{"delivery":"partial","deliverCount":2}` |
| No delivery | `{"delivery":"none"}` |
| Late delivery | `{"delivery":"late","lateMs":30000}` |
| Price moves after the quote | `{"unitMinor":"1200"}` between quote and create (create refused `QUOTE_MISMATCH`, no debit) |
| Deliberate overrun (breaks the contract) | `{"overrunMinor":"500"}` (stop_new_purchases on; job `RECONCILE_REVIEW`/`CHARGE_ABOVE_APPROVED`, hold kept `HELD`, nothing settled) |
| Quote expiry | `{"quoteTtlMs":1000}` then confirm the batch after 1 s |
| Defects / expired / duplicates / shared quota / extra items | `{"defects":1}`, `{"expired":1}`, `{"duplicates":1}`, `{"sharedQuota":true}`, `{"extraItems":1}` |
| Short validity | `{"validitySeconds":60}` |
| Re-verification (B03) | `{"verifyRefs":["manual-1"]}` (MANUAL references), `{"verifyValiditySeconds":3600}`, `{"verifyResult":"INVALID","verifyReason":"REVOKED"}`, `{"verifyStatus":503}`, `{"hang":{"verify":true}}` |
| Definitive rejection | `{"reject":true}` |
| Balance or quote hang | `{"hang":{"balance":true}}`, `{"hang":{"quote":true}}` |

**Create contract (R2-05).** The fixture refuses a create without any debit unless the `quoteRef` is known, unexpired and bound to the same account, SKU, quantity and currency, `expectedTotalMinor` equals the quoted total, the current price still equals it, and the total is at most `maxTotalMinor` (`QUOTE_EXPIRED`, `QUOTE_MISMATCH`, `INVALID_REQUEST`). This is the contract every real connector must obtain from its supplier before it can be enabled; it does not describe any real supplier.

Worker connector for QA: `PROCUREMENT_CONNECTORS='{"fixture":{"kind":"fixture-http","baseUrl":"http://127.0.0.1:3171","idempotentCreate":false}}'`. The fixture connector only accepts loopback `http` and `FIXTURE` suppliers.

## 10. Tests

```sh
cd backend
npm run test:procurement   # procurement.test.cjs, procurement-process.test.cjs (real SIGKILL/SIGTERM), procurement-rollout.test.cjs, procurement-r2.test.cjs (one regression per R1 review finding), procurement-r3.test.cjs (one regression per R2 review finding), procurement-r4.test.cjs, procurement-r5.test.cjs (B03 re-verification), procurement-r5-execution.test.cjs (execution equivalence without renewals), procurement-r6.test.cjs (FAILED/UNKNOWN exclusion, renewal-covered checkouts, recheck schedule and window), procurement-r6-execution.test.cjs (036 + R4 wrapper vs R6 after enrollment with zero renewals), procurement-r7.test.cjs (R6-01: no immediate re-claim after a short confirmation, minimum pause validation)
```

All use disposable embedded PostgreSQL; none touch staging or a real supplier.

## 11. Known limits and open decisions

* **B03 evidence horizon.** For procurement continuations, Buyer preparation stock checks, imports and rollout checkouts, a Source is eligible only when every mandatory evidence kind remains valid beyond `paymentDeadline + term + margin` (wrapper over the accepted evaluator, which is kept unchanged as `commerce_compatibility_base`). Since R5 a renewal-managed Source whose rechecks succeed needs less (§12); since R6 a Source whose latest recheck is `FAILED` or `UNKNOWN` is excluded from these paths altogether. With re-verification disabled (the default), the strict rule applies: evidence never outlives the realm's maximum evidence age, so **a package whose hold + term + margin exceeds that age cannot be sold on these paths**. The Task 3.6 pilot and test-realm checkout keep their accepted rule.
* **B03 limits (Owner decision pending).** A failed or unknown recheck never refunds a Buyer and never revokes or shortens a Customer's service: existing customers keep the service their current evidence (reviewed or renewed) already covers, and are cut, as before R5, only when that evidence ends (a checkout sold under renewal coverage is served on its effective evidence; every other checkout keeps the R4 rule). What to do with customers whose Source can no longer be re-verified (refund, migration to another Source, manual review) is not decided. A Buyer who paid for a horizon checkout whose Source became unhealthy between reserve and payment is not fulfilled automatically, because fulfillment re-applies the horizon; this is the same fail-closed behaviour as in R4 when evidence stops covering the horizon.
* **B03 in prod.** LIVE suppliers and nonsynthetic realms are never renewed (no reviewed real connector exists, consistent with R2 never auto-reviewing LIVE). **Until a reviewed real connector exists, long packages (hold + term + margin above the maximum evidence age) stay blocked in prod.** This is a limitation for the Owner to decide on.
* **Prod realm Buyer preparation is closed in R2.** LIVE resources are never auto-reviewed (no reviewed real connector), so a LIVE purchase could not become stock; `procurement_buyer_preparable` is false for `prod`. LIVE deliveries are quarantined as `LIVE_REVIEW_REQUIRED`.
* **R3 send rules.** Before every create the gate rechecks, for the kind of send (`create` = first send, `replay` = repeat after a not-found lookup): stop flags, deadline, the marker quote's expiry, open intent, the policy recorded on the marker still current and valid, Buyer conditions and caps; a replay also needs its recorded idempotency window and stays within `PROCUREMENT_LOOKUP_LIMIT`. A blocked first send records `NOT_SENT` (back to `BUDGET_HELD`); a blocked replay keeps its marker and only looks up. In practice a replay is possible only while the marker quote is still valid.
* **Quarantined imports (R2-01).** A resource quarantined after canonical import (for example `NOT_ELIGIBLE_FOR_OFFER_PLANS` because evidence does not cover the horizon) keeps its receipt, provenance and Source row, but the Source is disabled through `source_disable`; only an Owner review can enable it. A receipt conflict that arrives after an item was already imported only flags the job (`RECEIPT_CONFLICT`); it does not undo the import.
* **Horizon scope (R2-04).** The horizon applies to procurement continuations, imports and rollout reservations explicitly, and otherwise only to the evaluation of one specific horizon checkout (its pre-checkout or its fulfillment). A Source that once carried a horizon checkout is evaluated normally afterwards.
* `RECONCILE_REVIEW` (unproven outcomes at the bound, `CHARGE_ABOVE_APPROVED` overruns) has no Admin resume action yet; resolution is an Owner/database operation.
* Auto-review of imported evidence uses the Admin who approved the active policy as the reviewing actor.
* A crash during an unacknowledged `create` with a non-idempotent connector ends in `UNKNOWN` + manual review; the hold stays HELD until resolved.
* Real connectors: only the interface exists (`create`, `lookup`, `deliveries`, `quote`, `balance`, `verify`). Endpoints, auth, idempotency and re-verification semantics for any real supplier are not invented here; `UnconfiguredConnector` fails closed for every call, so a recheck through it is recorded `UNKNOWN`.

## 12. Source re-verification (B03, R5–R7)

The Owner chose option A: long packages stay sellable, without raising the maximum evidence age, as long as the Source is re-verified regularly. The job runs only in the procurement worker.

**What is re-verified.** Sources enrolled in `source_recheck_targets`:

* EXTERNAL_PURCHASED Sources imported while re-verification is enabled, automatically, with the supplier item ID as the reference;
* MANUAL Sources only through the Owner registry CLI (`recheckSources`, below). There is no Admin UI or Gateway path to enroll.

A target is claimed when it is in stock (`ACTIVE`) or serving a customer (open assignment), has a current approved profile, its supplier is FIXTURE/SANDBOX, its realm is synthetic, its recheck window is valid (below), `next_check_at` has passed, and its **effective evidence** (per kind, the later of the reviewed evidence and its current renewals; the earliest kind counts) ends within `hold + threshold + retrySeconds`, where `threshold = max(leadSeconds, leadPercent% × maximum evidence age)` and `hold` is the current checkout hold.

**One check.**

1. `procurement_recheck_claim` takes a lease with fencing, exactly like a purchase job, and records an attempt.
2. Before every connector call (and every read retry), `procurement_recheck_gate` checks the lease, `emergencyConnectionStop` and the settings. With emergency stop on, nothing is claimed and no connector call is made. A gate closing after the claim gives the lease back without a result; the Source is then due again no sooner than `minPauseSeconds` (R7).
3. The connector `verify(target, reference)` answers `VALID` (supplier states the resource is active and until when), `INVALID` (revoked, expired, unknown reference), or throws. Any throw is recorded as `UNKNOWN`.
4. `procurement_recheck_record` stores exactly one result per attempt (a repeated call returns the stored result) and rejects a fenced worker (`LEASE_LOST`). Outcomes:
   * `VALID` appends one renewal row per reviewed evidence kind to `source_evidence_renewals`, for the same approved profile and method, with `valid_until = least(reported validity, observed + maximum evidence age)`.
   * `INVALID` and `UNKNOWN` write no evidence and extend nothing.
   * **Coverage insufficient (R7).** If, with this renewal, the effective evidence still ends at or before `now + hold + threshold` (the supplier's confirmation is too short to reach the reduced sale horizon), the result is `RENEWED` with reason `COVERAGE_INSUFFICIENT`. The renewal rows are written (the supplier did confirm that validity, and existing customers keep what it covers), but it does not reach the reduced horizon that long plans need: a sale of a plan whose horizon depends on that threshold fails closed with `EVIDENCE_HORIZON_INSUFFICIENT`. A short plan is unaffected by the reason: its sale is judged against the lower of its own horizon and `hold + threshold`, so it can still sell on the renewed evidence when that evidence covers the plan's horizon (R8). The sale conditions themselves are unchanged.
5. **Schedule (R6, R7).** The record sets `next_check_at` from the effective evidence end `E` after the check:
   * after `RENEWED` with sufficient coverage: `least(now + minIntervalSeconds, greatest(E − hold − threshold − retrySeconds, now + pause))`;
   * after `RENEWED` with `COVERAGE_INSUFFICIENT`, `FAILED` or `UNKNOWN`: `now + pause`;
   * `pause = least(retrySeconds, (E − now) / 2)` (just `retrySeconds` once `E` has passed);
   * **in every case (R7)** the result is at least `now + minPauseSeconds`, which is always positive.

   `minIntervalSeconds` therefore only caps how long a long-lived evidence waits; it never pushes the next check past the point where renewal coverage of new sales would lapse, and a short supplier confirmation is re-checked before it ends whenever `minPauseSeconds` leaves room for it. `minPauseSeconds` guarantees that the worker never claims the same Source again at the moment it recorded a result, whatever the other values are (R6-01: with `retrySeconds` 0 and a 900 s confirmation, R6 re-claimed the Source at once and called Verify continuously).

The reviewed evidence rows are never changed or deleted; renewals and results are immutable. A worker killed mid-check leaves an attempt without a result. The Source is claimed again after the lease expires, with a new fencing.

**How renewals are used.** The rules apply in this order:

* **Horizon sale paths.** These are continuations, the Buyer stock check, imports, and rollout reserve, pre-checkout and fulfillment.
  * **Failed or unknown Source (R6).** If the Source's latest recheck result is `FAILED` or `UNKNOWN`, it is excluded from every horizon sale (`SOURCE_RECHECK_FAILED`), including a short package that its reviewed evidence still covers, and also while re-verification is disabled. A later `RENEWED` result lifts the exclusion. Existing customers are not touched.
  * **Healthy Source.** A Source is healthy when it is enrolled, renewable, re-verification is enabled, its window is valid, and its latest result (if any) is `RENEWED`. Only for a healthy Source do current renewals count like the evidence they renew. When the strict horizon is not met, a healthy Source may still be sold if its evidence covers `min(full horizon, deadline + threshold)`.
  * **Renewal-covered checkouts (R6).** A checkout sold that way records it at reservation: `telegram_checkouts.renewal_covered`, plus `renewal_attempt_id`, the latest successful recheck at that moment. Its pre-checkout and fulfillment may use the reduced horizon only while the Source is still healthy. Every other horizon checkout keeps the strict rule, whatever its Source's enrollment.
* **Execution.** `subscription_execution_candidate_scoped` is redefined in 048 with two changes only:
  * renewals are visible to its compatibility evaluation (the context value is the allocation's order ID);
  * `evidence_until` takes the per-kind effective evidence.

  Only that order's own renewal-covered checkout is served on its effective evidence instead of the sale horizon. Any other allocation, including one on an enrolled Source with settings off or on and zero renewals, gets exactly the R4 result. Without renewal rows and renewal-covered checkouts the result is the R4 result.
* **Paths without renewals.** The Task 3.6 pilot, the test-realm 5-argument reserve and every non-horizon evaluation do not see renewals or recheck results.

**Settings** (immutable revisions in `source_recheck_settings`, newest applies). The seeded revision 1 is **disabled**, which keeps exactly the R4 behaviour. Its values (`leadSeconds` 86400, `leadPercent` 50, `minIntervalSeconds` 3600, `retrySeconds` 900) are placeholders and could not be enabled for a 3600 s evidence age. The Owner sets real values with the registry CLI. This example matches the fixture/test realms (maximum evidence age 3600 s, checkout hold 600 s):

```json
{ "supplier": {...}, "wallets": [...], "accounts": [...], "offers": [...],
  "recheck": {"enabled": true, "leadSeconds": 600, "leadPercent": 10, "minIntervalSeconds": 1800, "retrySeconds": 300,
    "minPauseSeconds": 60},
  "recheckSources": [{"sourceId": "<MANUAL Source uuid>", "reference": "<supplier reference>"}] }
```

With these values `threshold = max(600, 10% × 3600) = 600` and `hold + threshold + retry = 600 + 600 + 300 = 1500 s < 3600 s`. A new sale needs effective evidence beyond `deadline + 600 s`. A Source becomes due 1500 s before its evidence ends. A supplier confirmation must last longer than 1500 s, or the Source is due again at once and checked after `pause` (never sooner than `minPauseSeconds`); one that lasts 1200 s or less is recorded as `COVERAGE_INSUFFICIENT`.

**Choosing the values (validated fail-closed):**

* `hold + threshold + retrySeconds < maximum evidence age`. This implies `leadSeconds < maximum evidence age`, and the same for `leadPercent% × age`. `source_recheck_configure` refuses an enabled revision that breaks this for any enrolled Source (`Recheck window exceeds the evidence age`), and the previous revision stays in force. `source_recheck_enroll` refuses a Source whose realm breaks it while re-verification is enabled.
* If the realm's evidence age or the checkout hold later changes so that the rule no longer holds, the Source is neither renewal-covered nor claimed. The Admin overview shows `windowValid: false`.
* Leave room for the read retries of one check (`PROCUREMENT_READ_RETRIES` with backoff) inside `retrySeconds`. The supplier's confirmed validity must exceed `hold + threshold + retrySeconds`, otherwise renewal coverage of long sales cannot hold between checks.
* `minIntervalSeconds` limits supplier calls for long-lived evidence only.
* `minPauseSeconds` (R7, optional in the registry, default 60) is the shortest pause after any result or returned lease. It must be between 1 and 86400 s: `0`, a negative value or `null` is refused (`Recheck pause must be positive`) and the previous revision stays in force. Keep it below `retrySeconds` and well below the supplier's usual confirmation, so a check still happens before coverage lapses.

While a Source is due but not yet renewed, its renewal coverage is still in effect only as long as its evidence covers `deadline + threshold`. A stopped worker therefore stops long sales instead of overselling.

**Admin.** The procurement panel on `/suppliers` shows a read-only table per enrolled Source: the effective evidence end, the last check (time, outcome, reason code) and the next check. Since R7 the next check is the earliest time the worker can actually claim the Source (`nextClaimAt` = the later of `next_check_at` and `E − hold − threshold − retrySeconds`), not only the stored `next_check_at` (QA5-03). The horizon-sale status shows one of:

* "Kiểm lại đang tắt" (settings off);
* "Chưa kiểm" (no result yet);
* "Theo gia hạn" (latest result `RENEWED`);
* "Bằng chứng xác nhận quá ngắn cho gói dài; gói ngắn vẫn bán theo bằng chứng đã gia hạn" (latest result `RENEWED` with `COVERAGE_INSUFFICIENT`, R7; R8: long plans that need the reduced horizon are not sold on it, a short plan whose horizon the renewed evidence covers still sells);
* "Chặn bán mới (kiểm lại không đạt)", only after an actual `FAILED`/`UNKNOWN` result (shown even while the job is off, since it still blocks horizon sales);
* "Cấu hình kiểm lại vượt tuổi bằng chứng" (invalid window);
* "Không gia hạn tự động (LIVE)".

The panel has no actions. Supplier free text never reaches Admin; reasons are mapped to `NOT_FOUND`, `REVOKED`, `EXPIRED`, `SUSPENDED` or `SUPPLIER_INVALID`.

**Privileges.** Worker role `procurement_worker`: only `procurement_recheck_claim`, `_gate`, `_record` and `_release` (SECURITY DEFINER). The Owner-only functions `source_recheck_configure` and `source_recheck_enroll` are granted to nobody, nor are the helpers `source_recheck_window` and `source_recheck_blocked`. The new tables have no grants. The `telegram_checkouts` renewal columns are written only by `telegram_reserve_core` (no runtime role has table access). See the three `backend/deploy/*.sql` files and `backend/src/admin/privileges.ts`.
