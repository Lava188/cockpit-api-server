# Task 2.4 — Customers & Commerce Management

Task 2.4 started on a clean `main` tracking `origin/main` at `2421a360be3876593a47f82363351c786c3c1849`, the accepted Task 2.3 checkpoint. The Owner accepted the local staging workflow and approved the final Allocation dashboard. Migration 034 is the final schema checkpoint and includes the inherited HTTPS correction in 033.

## Operator guide

| Workspace | What to do |
| --- | --- |
| Customers | Search by name, filter by account status, and open a customer to see subscriptions, keys, commerce records and Source assignments. Create a customer with a name. Edit the name from the list or detail. Disabling blocks customer key authentication while purchased validity keeps running. Re-enabling restores authentication for eligible keys. |
| Subscriptions | Filter by customer, Product, Service Tier, lifecycle or purchased validity. Open the original Plan Version, immutable price and duration, dates, model policy and dedicated Source. Follow the allocation to its order, payment and package key. Revocation requires a reason and permanently ends access to that package. Its allowance remains allocated. |
| API Keys | Open the package's restricted key to inspect scope and expiry. In the customer's **API Keys** tab, **Issue additional Universal key** supports advanced use. Copy the secret from the issuance dialog before closing it. **Edit routing policy** is available for active additional keys and lists preferred subscriptions for that customer. Revocation affects the selected key. |
| Orders & Payments | Inspect orders, verified payment facts, delivered allocations, open obligations and reserved or quarantined claims. Open an order to follow its Source, Subscription and payment records. Synthetic payments represent fixtures. Internal acceptance grants deliver packages without a payment. |
| Source Inventory | Open **Allocation** for the Source assignment, dedicated allocation history, Subscription and package key status, and canonical allowance. Open **Models** for recorded upstream observations and Responses validation. Use **Eligibility** and Plan inventory for compatibility and stock. |

New packages inherit access from their dedicated Source. Historical explicit rights and Credit entitlements retain their terms. Customer and key status, payment, fulfillment and Source eligibility come from their respective records. A successful Source probe supplies technical evidence. Commercial stock requires the existing reviewed allowance and eligibility checks.

## Admin contract and migration

The dashboard calls the existing Customer POST/GET/PATCH, additional-key POST, key revocation and policy PATCH, Entitlement detail and revocation, Source history, Catalog and commerce read routes. Task 2.4 adds these reads and filters:

- `GET /admin/customers?includeTotal=true` returns an exact filtered total, including when the page slice is empty.
- `GET /admin/entitlements` and the customer-scoped list accept Product, tier, lifecycle and `validAt`. The global list also accepts `customerId`. Rows include the original Plan Version and nullable authoritative allocation. The validity filter describes the recorded package interval and revocation timestamp.
- `GET /admin/api-keys` and the customer-scoped list accept key lifecycle `status` and exact `keyId`. The global list also accepts `customerId`. Package membership comes from the delivery ledger. Off mode saves policy with execution disabled. Internal mode admits eligible restricted keys. Commercial mode evaluates the supported saved policy.
- Orders, reservations, payments, allocations and obligations accept exact `customerId`. Payments, allocations and obligations also accept `orderId`. Scope is applied before pagination. Lists without totals report the loaded page size.
- `GET /admin/sources/:sourceId/allocations` returns the Source's dedicated allocation history and an exact total. Migration 034 adds a read-only function executable by `source_admin`. It uses the existing ledger and grants no table access. [Admin API contract](admin-api-contract.md)

Migration 032 adds four read functions with execution granted to `source_admin` without grant option. It preserves the previous SQL read signatures and adds descriptive metadata. The Gateway role and PUBLIC cannot execute the new functions. Deployment scripts and application startup verify the checkpoint and permissions. Migrations 001–031 and Git attributes retain their starting bytes. [Admin API contract](admin-api-contract.md)

Plaintext issuance stays in the open dialog. Closing it, leaving the customer view or ending the Admin session discards the displayed value. An ambiguous write refreshes metadata so the operator can check existing keys before deciding whether to issue again. Package reissue follows the existing Owner-operated procedure outside the dashboard. Records never expose supplier credentials.

Order payment and fulfillment are separate columns. A canonical paid order is **Paid**, an expired unpaid order is **Expired**, and uncertain exposure or unmatched verified facts require reconciliation. A delivered package can have a separate outstanding payment obligation. Payment detail includes the recorded reason and retry timestamp where present. Checkout, payment verification, refunds, cancellations and fulfillment mutations have no Dashboard controls. Existing Owner-scoped APIs remain available under their accepted constraints. Telegram Shop, Stars, Sepay, automated commercial integration and procurement remain deferred.

## Owner rollout and startup

Stop the staging backend and verify a backup before applying pending migrations through 034. Keep the existing PostgreSQL service and persistent volume running. Use a fresh backup filename such as `shop_tns_staging-before-034-<timestamp>.dump`. [Existing backup procedure](task-2.3-source-inventory-model-discovery.md#owner-acceptance-for-source-lifecycle)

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

Migrations 032 and 034 grant their reads to an existing `source_admin`. Migration 033 preserves the existing authority grants. Fresh installs use the current grants scripts after creating the restricted roles and migrating. Close the migration terminal and start the backend in a clean PowerShell terminal.

```powershell
Set-Location D:\cockpit-api-server
. (Join-Path $env:LOCALAPPDATA 'ShopTNS-Staging\load-env.ps1') | Out-Null
Set-Location D:\cockpit-api-server\backend
$env:HOST = '127.0.0.1'
$env:PORT = '3000'
$env:GATEWAY_EXECUTION_MODE = 'off'
npm.cmd run start:dev
```

```powershell
Invoke-RestMethod http://127.0.0.1:3000/health
Set-Location D:\cockpit-api-server\frontend
npm.cmd run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Sign in at `http://127.0.0.1:5173`. Verify Customer search and totals, edit a test customer, then disable and re-enable that account. Open its tabs and verify the appropriate empty states. With reviewed fixture data, follow a Subscription through the original version, dedicated Source, restricted key, order and payment. On the test customer, issue an additional Universal key, copy and dismiss it, inspect its policy and revoke that key. Confirm the Subscription retains its lifecycle state. Compare a delivered payment and a review item, each with its fixture label.

## Plan creation and technical identifiers

In **Catalog ? Plans & Pricing**, choose the Product and click **Create plan**. Select a Service Tier and enter the duration and unit. The suggested name updates with those fields until you edit it. Enter the whole **Initial price (XTR)**, including `0` for the inherited HTTPS acceptance Plan. The form explains that model access is inherited from the assigned Source. **Publish initial version** is on by default. **Create and publish plan** opens the published Version. Switch publication off to create the Plan alone and set the price later from **Publish new version**. The dashboard generates the Code.

Plan creation and publication remain separate operations. If publication fails, the recovery drawer identifies and links the saved Plan. **Check version history** reads the existing records. An explicit first-version retry is guarded by an `initialOnly` check under the same lock as publication, so a late commit or concurrent publication cannot create a second version. If Plan creation itself was ambiguous, use **Check for created Plan** to find the exact generated Code. **Retry same creation** reuses that Code and the original fields. No write retries automatically. Keep the recovery drawer open until resolved because it holds the in-progress attempt. If it has been closed or the session ended, refresh the Product's Plan list and inspect the intended Plan and version history before starting another creation. The regular **Publish new version** workflow remains available for deliberate commercial changes.

Identifiers appear directly in the existing detail rows on Category, Product, Service Tier, Plan, Plan Version, Customer, Source, Subscription, API Key, Order and Payment. Use the copy icon beside each UUID. Related IDs appear by their business links or records, including allocation and assignment IDs in Fulfillment and the canonical allowance and entitlement IDs on the Source Allocation tab.

| HTTPS acceptance input | Where to copy it |
| --- | --- |
| Customer ID | In **Customers**, open the acceptance customer. **Customer ID** is the first row on **Overview**, immediately above **Status**. |
| Source ID | In **Source Inventory**, open the validated Source. **Source ID** and **Current Credential Revision ID** are at the top of **Overview**. The dashboard reads the current revision from the Source profile metadata. |
| Plan ID | In **Plans & Pricing**, open the acceptance Plan. **Plan ID** is the first row. Close the Version drawer if the creation flow opened it. **Product ID** and **Service Tier ID** are beside their relationships. |
| Plan Version ID | Open the intended Version from **Version history**. The drawer starts with its **Plan Version ID**, followed by **Parent Plan ID**. The Plan also shows **Published Plan Version ID** alongside its **Published version** link. |

After rollout through migration 034, restart the frontend from `frontend/` with `npm.cmd run dev`, reload the dashboard, and sign in again. [Windows rollout and startup](#owner-rollout-and-startup)

### Inline identifier verification

- All 39 focused Catalog and Commerce tests passed, including Create Plan, initial publication, one-time key delivery, row order, exact copy values and unavailable relationships. TypeScript and the production build passed.
- Chrome at 1440 × 900 and 1280 × 720 used the real Admin API and disposable PostgreSQL. It checked exact clipboard values for Customer, Source, current credential revision, Order, Allocation, Payment, Plan and Plan Version. The Source Overview and Eligibility tabs shared the first profile response. At 360 px, the Plan Version drawer wrapped UUIDs within the available width.
- Migrations 001–033 matched their starting bytes. The browser fixture used Gateway execution off and a local synthetic supplier.

### Prior Plan creation and HTTPS verification

- The backend build and all 15 Catalog test results passed on disposable PostgreSQL. Concurrent first-version requests returned one 201 and one 409. The existing publication workflow could then publish a later version while preserving the original price. A retired Plan still reported its exact published Version ID separately from its catalog-eligible version.
- All 48 affected frontend scenarios passed across the focused run and the rerun of the publication-switch case with its asynchronous update awaited. Tests covered suggested and edited names, exact XTR, optional and successful publication, known and ambiguous failures, same-Code recovery, authoritatively sourced IDs, copy actions, unavailable relationships and one-time key display. The frontend production build passed with the existing large-bundle warning.
- Chrome at 1280 ? 720 used the real Admin API and disposable PostgreSQL. It verified the initial publication switch, created and published a zero-XTR Plan, and copied the distinct Plan and Version IDs, Customer ID, Source ID and current credential revision. Clipboard contents were checked against the expected IDs.
- The six selected Gateway and commerce results passed, including inherited loopback, the migration 033 HTTPS fixture, commercial eligibility and scoped dashboard reads. The repository secret and Git whitespace checks passed. Migrations 001–033 and Git attributes matched the starting bytes.

## Owner-observed staging acceptance

The Owner used the local staging system, a real authorized HTTPS upstream, and a Restricted TNS API Key. The zero-price `INHERIT_SOURCE` Plan Version was published. The Internal Subscription Grant created the dedicated allocation and generation 1 of the Restricted Key. Gateway readiness succeeded and `GET /v1/models` returned the expected model. The Owner completed a real JSON Responses request and connected Native Codex CLI through Shop TNS. Three real SSE executions completed.

| Execution | Finalized tokens |
| --- | ---: |
| JSON | 15 |
| SSE | 6,717 |
| SSE | 6,909 |
| SSE | 7,079 |
| **Total** | **20,720** |

All four requests finalized with the expected Subscription, Allocation and Source attribution. No Credit charges were recorded. The key was active before the combined revocation procedure. Both Subscription and Key revocation API calls succeeded, and the next `GET /v1/models` returned HTTP 401. The Owner restored maintenance mode and observed HTTP 200 on `GET /health`, HTTP 503 on `GET /ready`, and successful Admin logout.

The Owner approved **Source Detail → Allocation** after comparing the displayed identifiers and original validity timestamps with the earlier grant and Usage records. The screen showed the dedicated allocation ID, **Internal Grant**, **Fulfilled**, the current Source assignment and Customer, the revoked Subscription, the purchased Product, Service Tier and Plan Version, the Order, and the revoked package API key. The related IDs were inline with copy controls. **Effective access** showed **Blocked · Subscription inactive** while the Source remained assigned.

The Owner report establishes live Native Codex connectivity and completed SSE executions. The controlled automated tool-call and tool-output continuation evidence remains in the separate verification sections below. Independent terminal output and continuation from the Owner's staging run were unavailable for this report.

## Source Allocation closeout

The tab previously used Source assignment and canonical allowance data. An Owner-authorized Internal Grant records fulfillment and assignment even when the Source has unresolved canonical identity and no commercial allowance claim. The tab lacked a read of the fulfillment ledger for that Source. The inspected implementation and disposable fixture reproduced the visibility gap with a valid allocation.

The Allocation tab now shows the Source assignment, dedicated allocations, and canonical allowance in separate sections. Its read projects the original Product, tier snapshot and Plan Version, the Subscription interval and lifecycle, the Order, and the latest delivered package key's lifecycle. It retains ended assignments and fulfilled allocations even after expiry or revocation. The effective-access row shows recorded blockers and maintenance mode. With no recorded blocker, Gateway admission remains a request-time decision. Earlier key generations remain available through the customer's key records.

The five focused frontend tests and both application builds passed. The disposable PostgreSQL test exercised the actual Admin API for an inherited zero-price Internal Grant, verified Source scoping, revocation, expiry and restricted grants, and used an offline validation fixture. The migration-history regression from 032 through the current schema passed. Migrations 001–033 retained their bytes.

Files changed for this correction

- Dashboard under `frontend/src/features/sources/` with `Inventory.tsx`, `Allocations.tsx`, and `allocations.test.tsx`.
- Backend with `migrations/034_source_allocation_read.sql`, `src/admin/commerce.ts`, `src/admin/privileges.ts`, `deploy/least-privilege.sql`, and `deploy/source-admin-privileges.sql`.
- Backend verification with `test/source-allocation-read.test.cjs`, `test/migration-checkpoint.cjs`, `test/gateway-startup.test.cjs`, and `test/subscription-authorization.test.cjs`.
- Documentation in this report, `docs/admin-api-contract.md`, root `README.md`, and `frontend/README.md`.

### Owner verification of the Allocation tab

The Owner completed this check and approved the correction. These steps are retained for future read-only verification.

1. Apply migration 034 using the [Owner rollout and startup](#owner-rollout-and-startup). Restart the updated backend and frontend on the usual loopback ports with `GATEWAY_EXECUTION_MODE=off`.
2. Sign in, open **Source Inventory**, select the historical acceptance Source, and open **Allocation**. Confirm **Currently assigned** and the same assigned customer. In **Dedicated allocations**, confirm **Internal Grant**, **Fulfilled**, the recorded dates, and the original Product, tier and Plan Version.
3. Confirm **Revoked** for both Subscription and API key and **Blocked · Subscription inactive** for effective access. Copy the Allocation ID and compare it with the prior grant or finalized Usage. Follow the Subscription, Order and package key links to verify their IDs.
4. Confirm **Identity unresolved** and **No commercial allowance claim recorded** in **Canonical allowance**. The allocation and current assignment should remain visible. This check uses the historical records and read-only dashboard actions.

## Integrated customer Gateway acceptance

### Controlled inherited-access loopback

Use a disposable local database with the 033 schema, restricted roles and a test Admin. Define `Invoke-TnsAdmin` by running the Task 1.7 login and helper block against the disposable runtime on port 3000. [Task 1.7 setup and authentication](task-1.7-operational-gateway-windows-runbook.md#2-khởi-động-với-chế-độ-bảo-trì)

1. Run `npm.cmd run mock:staging` from `D:\cockpit-api-server\backend` in its own terminal. Install the Task 1.7 `local / operational_test / loopback` synthetic provider and adapter policy on the disposable database. Start the disposable backend with the following settings. [Mock trust policy SQL](task-1.7-operational-gateway-windows-runbook.md#mock-loopback-và-grant-phi-thương-mại)

   ```powershell
   Set-Location D:\cockpit-api-server\backend
   $env:NODE_ENV = 'test'
   $env:HOST = '127.0.0.1'
   $env:PORT = '3000'
   $env:GATEWAY_EXECUTION_MODE = 'off'
   $env:SOURCE_PUBLIC_BASE_URLS = '[]'
   $env:SOURCE_INTERNAL_ENDPOINTS = '[{"baseUrl":"http://127.0.0.1:62510/v1","addresses":["127.0.0.1"]}]'
   npm.cmd run start:dev
   ```

2. In the Dashboard, create an acceptance Customer and select a published **Inherit from Source** Plan Version with a short duration and a Service Tier compatible with the mock's Responses capability. Use the test Customer, Product, Plan and Plan Version IDs in the Admin terminal. The mock profile uses `RESPONSES_PROTOCOL` in place of historical model mappings.

   ```powershell
   $customerId = Read-Host 'Test customer ID'
   $productId = Read-Host 'Test product ID'
   $planId = Read-Host 'Test plan ID'
   $versionId = Read-Host 'Published inherited Plan Version ID'
   $version = Invoke-TnsAdmin GET "/plans/$planId/versions/$versionId"
   if ($version.model_access_policy -ne 'INHERIT_SOURCE' -or $version.publication_status -ne 'PUBLISHED') {
     throw 'Choose a published inherited-access version'
   }
   $testRef = [guid]::NewGuid().ToString()
   $now = (Get-Date).ToUniversalTime()
   $validUntil = $now.AddSeconds($version.duration_seconds + 600).ToString('yyyy-MM-ddTHH:mm:ssZ')
   $observedAt = $now.AddSeconds(-5).ToString('yyyy-MM-ddTHH:mm:ssZ')
   $source = Invoke-TnsAdmin POST '/sources' @{
     name='Task 2.4 loopback Source'; baseUrl='http://127.0.0.1:62510/v1'
     apiKey="synthetic-$testRef"; sourceType='MANUAL'; expiresAt=$validUntil
   }
   $sourcePath = "/sources/$($source.id)"
   $null = Invoke-TnsAdmin POST "$sourcePath/identity" @{
     provider='local'; realm='operational_test'; scopeType='RESOURCE'; accountExternalId='Task24Loopback'
     resourceExternalId=$testRef; adapter='loopback'; adapterVersion=1
   }
   $profile = Invoke-TnsAdmin POST "$sourcePath/profiles" @{
     productId=$productId; planVersionIds=@($version.id); capabilities=@('responses'); validUntil=$validUntil
   }
   $profilePath = "$sourcePath/profiles/$($profile.id)"
   $sha = [System.Security.Cryptography.SHA256]::Create()
   try {
     foreach ($kind in @('IDENTITY','INDEPENDENCE','PRODUCT_TIER','RESPONSES_PROTOCOL','AGENT_CAPABILITY','ALLOWANCE_RESET','SOURCE_VALIDITY','COMMERCIAL_AUTHORIZATION')) {
       $bytes = [System.Text.Encoding]::UTF8.GetBytes("synthetic-loopback-$testRef-$kind")
       $hash = [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-','').ToLowerInvariant()
       $null = Invoke-TnsAdmin POST "$profilePath/evidence" @{
         kind=$kind; method='SYNTHETIC_FIXTURE'; digest=$hash; observedAt=$observedAt; validUntil=$validUntil
       }
     }
   } finally { $sha.Dispose() }
   $null = Invoke-TnsAdmin POST "$profilePath/review" @{ verdict='APPROVED'; reason='REVIEWED' }
   $compat = Invoke-TnsAdmin GET "$sourcePath/compatibility/$versionId"
   if (-not $compat.capabilityCompatible -or -not $compat.operationallyEligible -or $compat.preliminaryPublicInventoryEligible) {
     throw 'Mock Source is ineligible or its synthetic scope is misconfigured'
   }
   $observation = Invoke-TnsAdmin POST "$sourcePath/discovery" @{}
   if ($observation.status -ne 'SUCCESS' -or 'staging-mock' -notin $observation.models) {
     throw 'Mock observation did not list staging-mock'
   }
   $grantBody = @{ planVersionId=$version.id; sourceId=$source.id; operationReference=$testRef; reason='Task 2.4 disposable loopback acceptance' }
   $issued = Invoke-TnsAdmin POST "/customers/$customerId/internal-subscription-grants" $grantBody
   if (-not $issued.created -or -not $issued.apiKey) { throw 'One-time key issuance was unavailable' }
   $issued | Select-Object customerId,orderId,allocationId,entitlementId,keyId
   ```

3. In the Dashboard, confirm the inherited Subscription, the assigned Source and allowance, the restricted package key and the internal order without a payment. The Admin response held in `$issued` is the one-time delivery. A replay with the same operation reference returns metadata. Use the Task 1.7 encrypted handoff if the key must move between Windows terminals. [One-time handoff](task-1.7-operational-gateway-windows-runbook.md#native-codex-trên-windows)

4. Stop and restart the disposable runtime in `internal` mode using the same DB and keyring.

   ```powershell
   $env:GATEWAY_EXECUTION_MODE = 'internal'
   npm.cmd start
   ```

   In the acceptance terminal:

   ```powershell
   $base = 'http://127.0.0.1:3000'
   Invoke-RestMethod "$base/ready"
   $tnsHeaders = @{ Authorization = "Bearer $($issued.apiKey)" }
   $model = (Invoke-RestMethod "$base/v1/models" -Headers $tnsHeaders).data | Where-Object id -eq 'staging-mock'
   if (-not $model) { throw 'Assigned Source model was not listed' }
   $result = Invoke-RestMethod "$base/v1/responses" -Method Post -Headers $tnsHeaders -ContentType 'application/json' -Body (@{
     model=$model.id; input='Say OK'; store=$false; stream=$false
   } | ConvertTo-Json)
   if ($result.status -ne 'completed') { throw 'Controlled Responses call did not complete' }
   $usage = Invoke-TnsAdmin GET "/customers/$customerId/usage?apiKeyId=$($issued.keyId)"
   $usage.data | Select-Object id,status,subscription_id,allocation_id,source_id,total_tokens,charged_units
   ```

   Refresh Usage if persistence is still finalizing. Match the subscription, allocation, Source and key IDs and confirm the financial charge is null. A successful, current credential-revision observation is required for inherited model listing. Its freshness window is 24 hours. The loopback mock supplies a text response. To exercise an actual Codex tool round-trip using the separate tool-capable fixture, run:

   ```powershell
   Set-Location D:\cockpit-api-server\backend
   npm.cmd run build
   $env:SHOP_TNS_TEST_CODEX = (Get-Command codex.exe).Source
   node --test test/native-agent-session.test.cjs
   Remove-Item Env:\SHOP_TNS_TEST_CODEX
   ```

5. Revoke the test key and subscription, clear secret-bearing variables, and stop the disposable runtime and mock. Restart the ordinary dashboard backend with execution off. Use the established isolated fixture principal in `test/shop-tns-e2e.test.cjs` for synthetic **paid** orders and outstanding obligations. It uses synthetic payment facts and one-time delivery without enabling fixture writes in ordinary Admin HTTP.

### Real HTTPS acceptance with inherited access

#### Correction and authorization boundary

Controlled HTTPS verification reproduced two separate rejections on migration 032. The Admin parser returned 400 for an omitted `productModelId`. Supplying a Product Model ID returned 409 for the same inherited version with zero explicit rights. Both `internal_owner_source` in 027 and the historical digest/profile evaluator `internal_real_profile` in 026 joined the version to a Product Model right. The execution candidate also resolved the requested model through Product Models. The inherited execution trigger required a Source capability profile even for an Owner-authorized internal scope with no profile. The historical one-shot discovery lookup also used a Product Model ID and recorded its result separately from the Source observation.

Migration 033 extends the existing **Owner-attested** real HTTPS grant. Omit `productModelId` and use the exact native model ID from both the Source's successful Responses validation and its current model observation. The probe and the observation must match the current credential revision. Establish tool and streaming support separately before using Codex. At issuance the successful observation must remain fresh for the whole requested subscription interval under the existing 24-hour window. The existing zero-price, published-plan, tier capability, two-hour authorization, request-size, output and dispatch-budget checks still apply. The Owner must independently establish that the real permission covers this credential, model, discovery, Gateway execution and dedicated test use. The authorization stores the basis and non-secret reference. The successful import alone establishes technical facts.

The internal real-grant row records the native ID with null Product Model ID and retains the Source, credential revision, purpose and bounds. The order, dedicated assignment, allocation, Subscription and restricted key are created by the existing atomic grant. The Source must be active, unused and free of an identity binding, current profile or remediation. When import declares Product or Service Tier, those declarations must agree with the version. Previously assigned or claimed Sources are ineligible. The physical Source is dedicated to this internal allocation. Canonical allowance, profile and payment remain absent. If the intended credential shares a supplier allowance or has prior protected use, choose a genuinely dedicated eligible credential. A different key or a different Source name does not establish independence.

- `internal_owner_source` validates native scope or the existing explicit-right branch. `commerce_grant_internal_scoped` validates the fresh observation and writes the existing grant with its native identifier. `internal_real_profile` remains the existing explicit-right digest-and-profile workflow.
- `subscription_execution_candidate_scoped` permits the exact authorized native ID for this internal allocation. `subscription_execution_guard` accepts null-profile native attribution only for a matching internal real grant. `subscription_admit_scoped` gives `model_unauthorized` for a different native ID. The existing dispatch function repeats candidate evaluation on the admitted allocation and credential revision before releasing the encrypted connection.
- `subscription_models_operational` returns only the authorized native ID from a fresh successful Source observation. It makes no upstream call. The old one-shot `internal-model-discovery` route remains for explicit real grants. Inherited acceptance takes its observation before granting the package, so it needs no extra discovery or probe after allocation.
- Gateway-off and commercial modes remain separate. The Source remains internal-only, the allowance is never added to public stock, and Usage records the native identifier and existing non-financial attribution. No Product Model, explicit model right, commercial evidence or payment is created. Migration 033 grants no new table or function privileges. Startup and the deployment scripts check its exact checksum. [Migration 033](../backend/migrations/033_inherited_https_acceptance.sql)

#### Owner-operated real HTTPS walkthrough

1. Complete the migration. Stop the running backend if needed. In the runtime terminal, after loading the private runtime environment from the repository root and before starting the backend, approve only the exact HTTPS API prefix for this exercise. Use the established Owner configuration and the same keyring on every restart.

   ```powershell
   $priorPublicEndpoints = $env:SOURCE_PUBLIC_BASE_URLS
   $priorInternalEndpoints = $env:SOURCE_INTERNAL_ENDPOINTS
   $upstreamBase = Read-Host 'Exact authorized HTTPS Source Base URL, including its API prefix'
   $env:SOURCE_PUBLIC_BASE_URLS = ConvertTo-Json -InputObject @($upstreamBase) -Compress
   $env:SOURCE_INTERNAL_ENDPOINTS = '[]'
   $env:GATEWAY_EXECUTION_MODE = 'off'
   npm.cmd start
   ```

   Confirm `/health` returns 200. In the Admin terminal, use the Task 1.7 login and `Invoke-TnsAdmin` helper. Create a new test Customer using **Customers**. Choose a short, published, zero-price **Inherit from Source** Plan Version with compatible Product and Service Tier. Use [the inline ID rows](#plan-creation-and-technical-identifiers) to copy the four IDs. Create a distinct short zero-price acceptance plan if needed. Keep the historical Task 1.7 Source and its allocation outside this exercise. [Admin helper](task-1.7-operational-gateway-windows-runbook.md#2-khởi-động-với-chế-độ-bảo-trì)

2. Verify genuine permission for internal Gateway use of the exact Source, native model, HTTPS endpoint, dedicated resource, validity window and capabilities. Confirm GET discovery permission and authorization for every probe or Agent request you intend to send. Keep the private evidence with the Owner. Use a non-secret reference for the grant. Select the recently validated Task 2.3 Source if it is active, unused, unbound and has a matching native test and fresh observation. If only the observation needs a refresh, use **Fetch Models** once before the grant with GET permission. A different model or credential needs its own legitimately authorized technical validation. The tested model can be read from ordinary Source detail. The encrypted supplier credential stays in the backend.

3. In the Admin terminal, read the selected records and issue the restricted key in one call. Enter only the approved values and keep the full response in memory.

   ```powershell
   $customerId = Read-Host 'Acceptance Customer ID'
   $sourceId = Read-Host 'Unused validated HTTPS Source ID'
   $planId = Read-Host 'Acceptance Plan ID'
   $versionId = Read-Host 'Published inherited version ID'
   $source = Invoke-TnsAdmin GET "/sources/$sourceId" $null
   $profiles = Invoke-TnsAdmin GET "/sources/$sourceId/profiles" $null
   $version = Invoke-TnsAdmin GET "/plans/$planId/versions/$versionId" $null
   $approved = Invoke-TnsAdmin GET '/sources/approved-endpoints' $null
   $observed = $source.inventory.discovery
   $nativeModel = $source.importValidation.testedModel
   $revision = $profiles.identity.credentialRevisionId
   if ($source.status -ne 'ACTIVE' -or $source.assigned -or $source.ever_assigned -or
       $source.inventory.internalOnly -or $source.inventory.claim -or
       $profiles.identity.canonicalIdentityStatus -ne 'UNKNOWN' -or $profiles.identity.currentProfileId -or
       $version.publication_status -ne 'PUBLISHED' -or $version.model_access_policy -ne 'INHERIT_SOURCE' -or
       $version.price_amount -ne '0' -or !$revision -or !$nativeModel -or
       $nativeModel -cnotin $observed.models -or $observed.status -ne 'SUCCESS' -or
       $source.base_url -cnotin $approved.data.baseUrl) {
     throw 'Choose an eligible validated Source and zero-price inherited version'
   }
   $minimumEnd = [DateTimeOffset]::UtcNow.AddSeconds($version.duration_seconds + 30)
   if (([DateTimeOffset]$observed.successAt).AddHours(24) -le $minimumEnd) {
     throw 'Refresh the authorized Source observation before issuing the grant'
   }
   $basis = Read-Host 'Actual basis: SUPPLIER_PERMISSION, APPLICABLE_TERMS, or OWNER_CONTROLLED_UPSTREAM'
   $reference = Read-Host 'Non-secret reference to the actual permission and dedicated scope'
   $authorizedUntil = Read-Host 'Approved expiration in UTC, for example YYYY-MM-DDTHH:MM:SSZ'
   $end = [DateTimeOffset]::Parse($authorizedUntil)
   if ($end -le $minimumEnd -or $end -gt [DateTimeOffset]::UtcNow.AddHours(2)) {
     throw 'Use a permitted end covering the package and within two hours, or choose a shorter plan'
   }
   $capabilities = @((Read-Host 'Comma-separated verified capabilities, including responses').Split(',') |
     ForEach-Object { $_.Trim() })
   $maxPosts = [int](Read-Host 'Approved POST budget, 1–32')
   $requestBytes = [int](Read-Host 'Approved request bytes, 1024–1048576')
   $maxOutputTokens = [int](Read-Host 'Approved output tokens, 1–8192')
   if ((Read-Host 'Type AUTHORIZED only if permission covers the exact Gateway use and model discovery') -cne 'AUTHORIZED') {
     throw 'Permission is required'
   }
   $grant = @{
     planVersionId=$versionId; sourceId=$sourceId
     operationReference=[guid]::NewGuid().ToString(); reason='Owner-authorized inherited HTTPS acceptance'
     authorization=@{
       purpose='OWNER_INTEGRATION_ACCEPTANCE'; baseUrl=$source.base_url; credentialRevisionId=$revision
       upstreamModelId=$nativeModel; expiresAt=$authorizedUntil; maxPosts=$maxPosts
       requestBytes=$requestBytes; maxOutputTokens=$maxOutputTokens
       ownerAuthorization=@{
         basis=$basis; reference=$reference; permitsInternalGateway=$true
         permitsModelDiscovery=$true; capabilities=$capabilities
       }
     }
   }
   $issued = Invoke-TnsAdmin POST "/customers/$customerId/internal-subscription-grants" $grant
   if (!$issued.created -or !$issued.apiKey) { throw 'Stop and reconcile issuance before continuing' }
   $issued | Select-Object orderId,allocationId,entitlementId,keyId,generation
   ```

   If the response is ambiguous, use the same operation reference and unchanged scope for replay. A committed replay returns metadata. The existing generation-checked reissue route is available for recovery while the allocation is eligible. In the Dashboard open the Customer, Subscription and package key. Confirm the original inherited version, dedicated Source, internal order and lack of a payment. [Existing key recovery mechanism](task-1.7-operational-gateway-windows-runbook.md#f02-continue-from-the-existing-owner-staging-checkpoint)

4. In the runtime terminal, stop the backend and restart in `internal` with the approved endpoint and same keyring. Once `/ready` returns 200, use the scoped key in the Admin terminal for one catalog request and one minimal Responses request.

   ```powershell
   # Runtime terminal after Ctrl+C
   $env:GATEWAY_EXECUTION_MODE = 'internal'
   npm.cmd start
   ```

   ```powershell
   $base = 'http://127.0.0.1:3000'
   Invoke-RestMethod "$base/ready"
   $tnsHeaders = @{ Authorization = "Bearer $($issued.apiKey)" }
   $models = (Invoke-RestMethod "$base/v1/models" -Headers $tnsHeaders).data
   if (@($models).Count -ne 1 -or $models[0].id -cne $nativeModel) { throw 'Model scope did not match the grant' }
   $probe = Invoke-RestMethod "$base/v1/responses" -Method Post -Headers $tnsHeaders -ContentType 'application/json' -Body (@{
     model=$nativeModel; input='Reply with OK.'; max_output_tokens=[Math]::Min(64,$maxOutputTokens)
     store=$false; stream=$false
   } | ConvertTo-Json)
   $probe | Select-Object status,model
   if ($probe.status -ne 'completed') { throw 'Responses probe did not complete' }
   ```

5. If the approved scope includes tool-capable streaming Responses, use the existing Windows DPAPI handoff and MXC setup. Enter the exact native ID from step 4. Use a new isolated workspace outside the repository and private files. For a minimal tool round-trip, place a small `acceptance.test.cjs` in the workspace and ask Codex to run `node --test acceptance.test.cjs`, then summarize the result. The outbound shell stays inside the client sandbox, the tool does not receive the restricted key, and the client sends the tool output through the Gateway. Budget for the initial Agent request and its tool-output continuation. Stop when the test result and continuation are visible. [Existing isolated Codex setup](task-1.7-operational-gateway-windows-runbook.md#native-codex-trên-windows)

   ```javascript
   const { test } = require("node:test");
   const assert = require("node:assert/strict");
   test("acceptance tool can run local tests", () => {
     assert.equal(process.env.SHOP_TNS_API_KEY, undefined);
     assert.equal(24 * 7, 168);
   });
   ```

6. Read Usage and match the selected IDs. Wait for finalization if necessary. Expect JSON for the probe and SSE for the Native Agent requests. The initial catalog GET does not create an inference Usage row. Revoke the test Subscription and key and clear the secret-bearing variables. Restore the previous endpoint settings and restart the ordinary Gateway in **off** mode.

   ```powershell
   $usage = Invoke-TnsAdmin GET "/customers/$customerId/usage?apiKeyId=$($issued.keyId)" $null
   $usage.data | Select-Object id,client_id,api_key_id,subscription_id,allocation_id,source_id,credential_revision_id,
     requested_model,upstream_model,protocol,status,persistence_state,total_tokens,billing_status,charged_units
   $null = Invoke-TnsAdmin POST "/customers/$customerId/entitlements/$($issued.entitlementId)/revoke" @{
     reason='Owner-authorized inherited HTTPS exercise complete'
   }
   $null = Invoke-TnsAdmin POST "/customers/$customerId/api-keys/$($issued.keyId)/revoke" @{}
   $null = Invoke-TnsAdmin POST '/auth/logout' @{}
   Remove-Variable issued,tnsHeaders,adminHeaders,session -ErrorAction SilentlyContinue
   ```

   ```powershell
   # Runtime terminal after Ctrl+C
   if ($null -eq $priorPublicEndpoints) {
     Remove-Item Env:\SOURCE_PUBLIC_BASE_URLS -ErrorAction SilentlyContinue
   } else {
     $env:SOURCE_PUBLIC_BASE_URLS = $priorPublicEndpoints
   }
   if ($null -eq $priorInternalEndpoints) {
     Remove-Item Env:\SOURCE_INTERNAL_ENDPOINTS -ErrorAction SilentlyContinue
   } else {
     $env:SOURCE_INTERNAL_ENDPOINTS = $priorInternalEndpoints
   }
   $env:GATEWAY_EXECUTION_MODE = 'off'
   npm.cmd start
   ```

   Check loopback `/health` for 200 and `/ready` for 503. Retain the non-secret record IDs and Usage evidence. Any future live exercise requires its own Owner authorization, a usable credential and sufficient provider quota.

## Controlled verification by checkpoint

| Check | Result |
| --- | --- |
| Backend build and focused operational, commerce and mock tests | Build passed. All 26 selected tests passed with disposable PostgreSQL and controlled upstreams. Coverage included scoped reads, key policy and Customer blocks, immutable purchase terms, synthetic payment facts and obligations, and inherited loopback discovery, Responses, Usage and revocation. |
| Database upgrade and privileges | Five migration tests passed, including populated 031 → 032, reapplication and exact scoped grants. The NestJS startup privilege suite also passed. Migrations 001–031 and `.gitattributes` matched the accepted HEAD byte-for-byte. |
| Native Codex | Two test results passed in the controlled tool-capable harness, including the installed Windows Codex executing local tests, returning tool output and continuing. |
| Frontend | TypeScript, Vite production build and 57 tests passed. One-time issuance tests inspected the query and mutation caches and confirmed that an ambiguous POST refreshes reads without retrying. Browser workflows passed at 1440 × 900 and 1280 × 720 against the real Admin API with disposable data. |
| Repository checks | Secret scan and Git whitespace checks passed. |

The wider historical Admin and privilege fixtures and the older 027 upgrade snapshot failed in the same places on the accepted Task 2.3 baseline. Those failures concern legacy Source assignment writes, superseded runtime table grants and a pre-031 Source schema snapshot. Vite and jsdom reported the existing large-chunk and fixture stylesheet warnings. These results record focused checks at their respective checkpoints.

Focused commands, from their respective application directories:

```powershell
# backend
npm.cmd run build
node --test --test-name-pattern 'ordinary Gateway|isolated Shop TNS|G01 first purchase|G06 duplicate|staging mock returns' test/operational-gateway.test.cjs test/shop-tns-e2e.test.cjs test/mock-upstream.test.cjs
node --test test/subscription-migration.test.cjs test/gateway-startup.test.cjs
npm.cmd run check:secrets
```

```powershell
# frontend
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
```

### Inherited HTTPS correction verification

The correction started from the uncommitted Task 2.4 tree at `2421a360be3876593a47f82363351c786c3c1849`. The migration-032 fixture confirmed 400 for the omitted Product Model and 409 for the inherited version with a supplied Product Model. The same controlled HTTPS scenario passed after migration 033.

| Check | Result |
| --- | --- |
| Operational Gateway | All 10 test results passed with disposable PostgreSQL, approved controlled TLS and the installed Windows Codex. The suite checked both historical authorization paths, inherited commercial and loopback behavior, the new Owner grant and its dashboard relationships, endpoint and revision checks, wrong model rejection, disabled and expired Sources, revoked access, and internal budgets. |
| Inherited scope and Usage | The restricted key listed exactly the scoped native ID from its stored observation. JSON and SSE completed. The installed Codex invoked a local PowerShell command through the inherited HTTPS allocation, returned tool output, and completed the continuation. Both tool requests finalized with matching IDs and non-financial Usage. The existing separate Native Agent harness also passed both results, including execution of a local Node.js test and session continuation. |
| Migration and ACL | All six migration tests passed. Forward application and replay from 032 preserved the exact ACLs, function ownership, definer flags and search paths. The historical Product Model foreign key remains validated. The SHA-256 of 033 matches both deployment guards. Migrations 001–032 and `.gitattributes` match their starting bytes. |
| Builds and Dashboard | Backend TypeScript and frontend production builds passed. Both focused key workflow tests passed. The operational fixture verified the real Admin projections for the new Customer, Subscription, Source, restricted key and internal order. |
| Repository | The secret scan, Git whitespace check and PowerShell parsing of the runbook passed. |

Correction verification commands:

```powershell
Set-Location D:\cockpit-api-server\backend
npm.cmd run build
$env:SHOP_TNS_TEST_CODEX = (Get-Command codex.exe).Source
node --test --test-name-pattern 'ordinary Gateway' test/operational-gateway.test.cjs
node --test test/native-agent-session.test.cjs
Remove-Item Env:\SHOP_TNS_TEST_CODEX
node --test test/subscription-migration.test.cjs
npm.cmd run check:secrets
```

```powershell
Set-Location D:\cockpit-api-server\frontend
npm.cmd run build
npm.cmd test -- src/features/commerce/keys.test.tsx
```

The live staging result is recorded separately under [Owner-observed staging acceptance](#owner-observed-staging-acceptance). The controlled harness supplies the tool-output and continuation evidence.

### Final repository checks

- Migrations 001–031 and `.gitattributes` matched the accepted Task 2.3 Git blobs byte-for-byte. Migrations 001–033 matched the SHA-256 manifest captured before the 034 correction.
- Migration 034 is the final Task 2.4 checkpoint. Its SHA-256 is `06137d46ac0c82d128be5bb3d228c91007ce31e5c8f49b85aab773a952bac590` and matches both deployment guards.
- Git whitespace and the repository secret scan passed. The commit candidate paths contain project source, migrations, tests, and documentation. Private environment files, generated output and archives are outside the candidate set. The skill files tracked at the Task 2.3 baseline are unchanged.
