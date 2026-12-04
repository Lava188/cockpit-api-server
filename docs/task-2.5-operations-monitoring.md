# Shop TNS · Task 2.5 Operations and Monitoring

The Owner completed local staging acceptance and approved Task 2.5 Operations & Monitoring. The task starts from clean commit `c6ba8ac` and closes at `035_operations_monitoring.sql`. Overview, Usage & Executions, Audit Logs and Settings are active. Source Inventory and Source Detail show passive execution health next to the established Source and commercial workflows.

## Owner staging acceptance

### Evidence from Owner-provided screenshots

- **Usage Analytics.** The Task 2.4 acceptance customer and model showed 4 execution attempts, 4 committed dispatch intents, 4 completed, 0 failed, 0 cancelled, 0 pending and a 100% success rate. Usage was measured on all four attempts. The 20,720 finalized tokens comprised 20,559 input and 161 output tokens. Cached input accounted for 13,056 of the input tokens, and the reasoning output subset was 0.
- **Execution History.** The four Task 2.4 rows showed the matching Customer, Product, Source, model, protocol, completed status and token usage. Historical Task 1.7 executions were also visible.

  | Protocol | Finalized tokens | Duration |
  | --- | ---: | ---: |
  | JSON | 15 | 2,569 ms |
  | SSE | 6,717 | 3,481 ms |
  | SSE | 6,909 | 3,816 ms |
  | SSE | 7,079 | 3,394 ms |

- **Execution Detail.** The inspected SSE row displayed matching Execution, Usage, Customer, Subscription, Allocation, Source, Credential Revision, API Key, Order and Plan Version identifiers. It showed Completed, Finalized, committed dispatch intent, upstream HTTP 200, final reason `TERMINAL_COMPLETED` and Valid Usage. It recorded 7,079 total tokens, 7,036 input, 43 output, 6,656 cached input and 0 reasoning output, with a duration of 3,394 ms. The detail identified the Usage as non-financial subscription usage and displayed the recorded outcome separately from the applied result.
- **Source Health.** The Task 2.4 acceptance Source showed Recent success, 4 recent observed requests, 0 recent failures and 100% recent success. Authentication and permission errors, rate limits, explicit quota exhaustion, connection problems, timeouts and upstream service failures were all 0. The last successful execution timestamp matched the historical row.
- **Overview current state.** The dashboard showed 2 customers, both enabled, 0 active subscriptions, 0 orders needing attention and 0 eligible Source inventory. The administrative status breakdown was 1 Active and 1 Disabled. Verified paid revenue had no qualifying payments.
- **Overview selected range.** The dashboard showed 16 attempts, all completed, with 0 failed, 0 cancelled, 0 pending and a 100% success rate. It showed 2 JSON and 14 SSE executions and 110,521 finalized tokens. These totals reconcile to Task 1.7's 12 executions and 89,801 tokens plus Task 2.4's 4 executions and 20,720 tokens. Paid revenue excluded internal acceptance activity.
- **Runtime.** Gateway mode was Off, backend and database were Ok, and readiness was Unavailable.

### Owner confirmation

The Owner confirmed acceptance of all implemented workspaces, including Audit Logs and Settings. The screenshot evidence above records the displayed results. Automated coverage for actions such as copying an Audit ID or retrying a failed Settings request is recorded under [Verification and limits](#verification-and-limits).

## Operator workflows

| Workspace | What to review |
| --- | --- |
| Overview | Current account, subscription, order and allowance counts. Select UTC dates for verified revenue, executions, finalized tokens and audit activity. Follow attention items to Source health, expiring subscriptions, payment reconciliation or fulfillment obligations. |
| Usage & Executions | Filter analytics and history by customer, category, product, purchased tier, subscription, Source, key ID, requested model, protocol, execution status or provenance. History also supports name/model search. Open the timestamp for attribution, a separate recorded outcome, finalized Usage, copyable IDs and business links. |
| Source Inventory | Review execution health alongside administrative status and commercial allowance. Open **Health** for the revision-bound execution history, discovery freshness and import validation evidence. Existing Fetch Models and validation actions remain under their established workflows. |
| Audit Logs | Filter by UTC dates, actor display name or ID, action, entity type or ID, and recorded outcome code. Open a timestamp to review the safe metadata and copy relevant IDs. Actor names reflect the current administrator display name. |
| Settings | Read the effective Gateway mode, database and readiness status, environment when recognized, package version, request and response limits, concurrency, timeouts and rate limits. The database's model discovery freshness rule is 24 hours. |

## Metric definitions

- **Current business state** uses the database clock. Active customers are enabled accounts. Active subscriptions have started, have a future expiry and have no revocation. The seven-day expiry count uses the same active population. These subscription counts include internal and synthetic rows where present.
- **Orders needing attention** counts distinct commercial orders with an unfulfilled verified payment fact or reconciliation status. Payment reconciliation also includes recorded payment exceptions. The fulfillment workspace can display fixture records with their existing provenance labels.
- **Revenue** sums canonical `OWNER_VERIFIED` payment facts with no exception and with a succeeded timestamp in the selected range. It excludes internal grants and synthetic orders or facts. Amounts use the stored integer currency unit and remain separate by currency. An empty list means no qualifying payment facts in scope.
- **Eligible Source inventory** counts distinct canonical allowances eligible for at least one published sale version at the evaluation time. Compatibility, approved HTTPS endpoints, assignment history and blocking claims determine eligibility. The administrative-status breakdown counts Source records. Multiple compatible Sources or plans may share one allowance.
- **Executions** use ledger admission time. Attempts are admitted rows and dispatched counts are committed intents. Failed includes failed, timed out and incomplete terminal outcomes. Cancelled rows are separate. Success rate is completed divided by completed plus failed plus cancelled. A zero denominator displays unavailable. Pre-admission rejections and requests that never reached the subscription ledger are outside this scope.
- **Finalized Usage** sums valid token evidence applied at finalization. Null means no measured evidence for that measure in scope. A recorded zero remains zero. Cached input and reasoning output stay within their parent totals. Usage is non-financial, including on commercial subscriptions.
- **Date ranges** select inclusive UTC dates in the browser. The API uses a half-open timestamp interval and allows up to 366 days. Time-series buckets use UTC days, with adjacent days grouped visually for long ranges. The usage and audit totals apply filters before pagination.

## Passive Source health

The classification uses dispatched, non-synthetic execution observations for the **current credential revision**, including recorded Owner-authorized HTTPS acceptance. Customer cancellations and pre-dispatch failures are excluded from the Source denominator. The latest observation determines the state.

| State | Evidence |
| --- | --- |
| Unobserved | No qualifying execution evidence for the current revision. |
| Recent success | The latest qualifying observation completed in the last 24 hours. |
| Recent problem | The latest qualifying observation failed, timed out or was incomplete in the last 24 hours. |
| Stale | Latest qualifying observation is at least 24 hours old. Its timestamp and outcome remain visible. |

Recent Source success rate uses completed observations divided by qualifying observations in the same 24-hour window. The detail shows upstream 401 and 403 separately, a 429 rate limit signal, explicit quota exhaustion when the Gateway recorded `SUPPLIER_QUOTA_EXHAUSTED`, upstream 5xx, timeouts and unconfirmed connection or transport outcomes. The latter indicate that the Gateway recorded no confirmed upstream HTTP outcome for that failure. Discovery freshness and validation have their own persisted evidence. These are historical observations with no live guarantee or remaining quota estimate. Source status, assignment, dedicated allocation, canonical allowance, commercial eligibility and subscription access keep their existing authorities.

## API, migration and files

New Admin reads are `/admin/operations/overview`, `/admin/operations/usage`, `/admin/operations/executions`, `/admin/operations/executions/:executionId`, `/admin/operations/settings` and `/admin/audit-logs/:auditId`. Existing audit, Source, Order and Entitlement lists gained bounded monitoring projections or filters. The existing execution and Usage endpoints retain their earlier contracts. [Admin API contract](admin-api-contract.md#operations-and-monitoring)

The final Task 2.5 schema checkpoint, `035_operations_monitoring.sql`, adds five restricted read functions and one Source history index. It grants only function execution to an existing `source_admin`. Both deployment grants scripts and startup privilege validation require the new checkpoint. Fresh installs apply both scripts after creating the restricted roles and migrating. The migration adds no monitoring table or worker.

The changes are in the backend migration, grants, Admin reads and application wiring, Gateway readiness projection and focused test. Frontend changes are in the existing shell, Overview, Source Inventory, Commerce links and shared styles, plus the new Operations feature modules and workflow coverage. The root and frontend READMEs, implementation log and Admin API contract document the operator workflow.

## Owner rollout and acceptance

The Owner completed staging acceptance. The commands below retain the rollout and verification procedure for a checkout that still needs migration 035.

1. Stop the staging backend and any workers. Leave the existing PostgreSQL container and volume running. In the [existing protected backup procedure](task-2.3-source-inventory-model-discovery.md#owner-acceptance), use the archive name `shop_tns_staging-before-035-$(Get-Date -Format yyyyMMdd-HHmmss).dump`. Confirm the archive can be listed and verify the backup using the usual disposable restore procedure.
2. From a clean PowerShell terminal, load the migration principal at the repository root and verify it targets the existing loopback staging database.

   ```powershell
   Set-Location D:\cockpit-api-server
   . (Join-Path $env:LOCALAPPDATA 'ShopTNS-Staging\load-env.ps1') -Migration | Out-Null
   if (-not $env:DATABASE_DIRECT_URL) { throw 'Migration owner connection is unavailable' }
   $target = [Uri]$env:DATABASE_DIRECT_URL
   if ($target.Host -notin @('127.0.0.1','localhost') -or
       $target.Port -notin @(-1,5432) -or $target.AbsolutePath -ne '/shop_tns_staging') {
     throw 'Unexpected staging migration target'
   }
   Set-Location D:\cockpit-api-server\backend
   $env:GATEWAY_EXECUTION_MODE = 'off'
   npm.cmd run migrate
   if ($LASTEXITCODE -ne 0) { throw 'Migration failed' }
   ```

3. Close the migration terminal. Start the backend from a clean runtime terminal, then start the frontend in a separate terminal with the commands and loopback ports in the [root README](../README.md#current-application-layout-and-windows-startup).
4. Sign in at `http://127.0.0.1:5173/`. In **Settings**, verify mode **Off**, backend and database **Ok**, and readiness **Unavailable**. The expected public probe results are HTTP 200 for `/health` and HTTP 503 for `/ready`.
5. In **Usage & Executions**, select the UTC dates covering the [Task 2.4 staging acceptance run](task-2.4-customers-commerce-management.md#owner-observed-staging-acceptance). Filter to the acceptance Source and **Internal** provenance. Verify four completed executions, one JSON and three SSE, totaling **20,720 tokens**. Inspect a known execution and follow its Source, Customer, Subscription, Order and Key links. Compare copyable IDs with the existing allocation records.
6. Open the acceptance Source's **Health** tab. Check the recorded timestamps and discovery evidence. Older executions should display **Stale**. Open the Source's **Allocation** tab and confirm the historical delivery, assignment, revoked Subscription and key, and blocked effective access.
7. In **Audit Logs**, filter by the acceptance actor, entity ID or action. Inspect existing grant and revocation events where present. Return to **Overview** and confirm internal acceptance does not contribute to paid revenue. Select an empty date range and verify unavailable success rate and token evidence alongside zero attempts.

## Verification and limits

Verification used controlled fixtures and disposable PostgreSQL. Both application builds and the frontend typecheck passed. The frontend suite passed 81 tests, including Overview's empty denominator, the Audit ID copy control, and the Settings loading and retry states. Vite reported the existing large-chunk warning.

The backend focused run passed 25 tests across Operations, database migration integrity, release integrity, Source operations and Source allocations. The Operations test checked role restrictions, Overview and payment exclusions, date and relationship filters, pagination-independent totals, zero and missing Usage, Source evidence, sanitized audit detail and effective Settings. The accepted historical Admin, privilege and migration-027 fixture failures documented in the Task 2.4 report remain outside this focused run.

```powershell
Set-Location D:\cockpit-api-server\backend
npm.cmd run build
node --test --test-concurrency=1 test/operations-monitoring.test.cjs test/database.test.cjs test/release.test.cjs test/source-operations.test.cjs test/source-allocation-read.test.cjs

Set-Location D:\cockpit-api-server\frontend
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
```

Desktop Chrome verified sign-in, Overview, Usage Analytics, Execution History and detail, Source Health, Audit Logs and Settings against disposable data at 1440×900 and 1280×720.

The closeout review confirmed byte-for-byte matches for migrations 001–034 and `.gitattributes` against `c6ba8ac`. Migration 035's SHA-256 matches both deployment grants scripts. The candidate paths, whitespace and repository secret scan passed. Closeout was a local documentation and repository review.

The dashboard reports admitted subscription executions, recorded audit events and available Source evidence. It cannot reconstruct supplier health or Usage that was never recorded. Unrecognized runtime environment labels display unavailable. Technical limit changes remain Task 2.6.

## Proposed Task 2.6 refinements

- Add searchable entity selectors in place of manual UUID inputs and share filters between Usage Analytics and Execution History.
- Make timezone display easier to read, improve chart readability and zero-value representation, and format execution durations for operators.
- Standardize status badges and detail layouts. Simplify administrative terminology and forms.
- Add a Manual Grant Subscription UI with appropriate business safeguards.
- Review dependencies before removing unnecessary entity code fields.
- Review and simplify technical Gateway limits.
- Write the operator guide and refine the overall UI/UX.
