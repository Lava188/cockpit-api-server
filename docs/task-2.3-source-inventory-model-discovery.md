# Task 2.3 Source Inventory and Model Discovery

Work started on clean `main` at `53dbff44875f49b00589b36d43b6b7501531ca71` with the accepted Task 2.2R Source-driven access behavior. The existing staging database was left at its Owner-applied checkpoint. [Task 2.2R baseline](task-2.2r-source-driven-model-access.md)

The Owner applied migration 029 and confirmed Source Inventory loads with historical Sources. The follow-up changes the import workflow below through the [validated import correction](#validated-import-correction). The original Task 2.3 steps remain as checkpoint history.

## Operator workflow

1. Open **Supply → Source Inventory → Import Source**. Choose **Manual** for self-owned access or **Externally purchased** for acquired access. The latter accepts an optional invoice or supplier reference. Manual inventory keeps its existing allocation priority.
2. Choose the Category, Product, Service Tier and the approved API Base URL. Enter the upstream credential in the masked field and declared expiry if known. Save. The dashboard opens the Source’s Models tab. The backend encrypts the credential and the dashboard clears the field. Imports remain unresolved until the existing identity and evidence workflow establishes eligibility.
3. On **Models**, click **Fetch Models**. Review the exact upstream identifiers and the observation status. On refresh failure, the prior successful observation remains visible with its original timestamp. The upstream list establishes reported identifiers. Verified capabilities, authorization and customer access depend on their separate controls.
4. Open **Eligibility & history**. Select the Product, Plan and Plan Version to see the evaluator’s reasons. Use the Owner’s upstream records and deployment configuration to declare canonical identity and attach an inherited profile to the selected version. Record current evidence and review the profile with the existing approval actions. The evidence digest comes from the Owner’s retained evidence and the dashboard records the digest and observation dates. Provisioning an adapter, provider policy, real independence, commercial permission, and supporting records requires the Owner or supplier. Historical explicit profiles retain their existing API workflow and recorded mappings.
5. Check **Allocation** for reservation, quarantine, allocation or assignment history. Use Plan inventory for the actual distinct public allowance count and purchase state. Source Inventory shows whether an unclaimed Source qualifies for an attested published version. Multiple Source credentials may still correspond to the same canonical allowance. Stock is evaluated separately from discovery and from the Source status.

The **Suppliers** view uses read-only supplier references on externally purchased Sources. A supplier reference can identify a supplier, purchase, or invoice. There is no dedicated Supplier entity at this checkpoint. Task 3.7 adds registered supplier identities and procurement with an explicit relationship to imported Sources ([procurement](task-3.7-procurement.md)).

## Backend contracts and safety

- `GET /admin/sources` supports the existing filters plus `productId`, `serviceTierId` and exact `supplierReference`. Opt into the fully filtered `total` with `includeTotal=true`. `POST /admin/sources` accepts the optional intake associations and supplier reference. They are recorded atomically with encrypted import and audit. `GET /admin/sources/:sourceId` returns safe metadata, the current eligibility projection, canonical claim and discovery details. Existing identity, profile, evidence, review, compatibility and disable routes are reused. [Admin API contract](admin-api-contract.md#source-inventory-and-compatibility)
- `POST /admin/sources/:sourceId/discovery` takes an empty body. Admin authentication and transport guards run first. A narrow runtime database function checks the active Admin session and claims the current encrypted credential and revision. Internal-real Sources, including remediated or granted Sources and canonical aliases, retain their dedicated permission workflow. Ordinary Fetch Models uses only the exact allowlisted public HTTPS Base URL, or an explicitly pinned `127.0.0.1` mock Base URL in the existing nonproduction loopback boundary. An already-bound Source must still have enabled provider and adapter policies.
- The stored Base URL is the upstream API prefix, using the same semantics as Responses. A prefix ending in `/v1` resolves to `/v1/models`. The request is a fixed `GET` with no request body. The existing transport checks and pins the resolved address, verifies HTTPS, and rejects redirects. Discovery has a 2-second connect budget and a 5-second total network deadline, including the body. It accepts a UTF-8 JSON list of at most 2 MiB of decoded data and 500 entries. Model objects need exact native IDs supported by the Gateway identifier grammar. Exact duplicates collapse, case and punctuation are preserved, and reflected credential values are rejected. Provider metadata and raw upstream errors are discarded. See [the compatibility correction](#live-model-discovery-compatibility-fix).
- A database lease permits one attempt per Source revision per 15 seconds, and each process accepts up to four concurrent attempts. A late result must match the current Source revision, attempt and lease to commit. Completion records a safe outcome and count in the Admin audit. The last successful observation is retained on failures of the same revision. The detail can show an older revision as invalidated until a new attempt starts. Credential and endpoint edits through the existing trusted credential path create new revisions. The ordinary dashboard exposes supported containment with confirmation. Ordinary credential rotation, re-enable, replacement and arbitrary allocation reassignment have no supported action.

## Customer model listing

`GET /v1/models` retains existing API key authentication, ownership, mode and allocation checks. It reads the database only. The normal Gateway-off deployment returns maintenance after authentication.

- A Restricted or locked Universal Key uses its eligible preferred entitlement. Automatic Universal selection uses the first eligible inherited allocation in the existing preference, earliest expiry, creation time, and entitlement ID order. It reads only that allocation’s Source and revision. If its discovery is unavailable, the request returns 503 with `source_model_list_unavailable`, with no switching to another Source. The inherited list stays Source-scoped in mixed historical and inherited Universal scopes. A matching explicit right may still take precedence for a particular native request under existing admission rules.
- An eligible explicit-only scope retains its original mapped model list. An authenticated key with no eligible allocation retains the established empty list. Expired or revoked keys fail authentication. Expired or revoked entitlements contribute no models.
- A successful observation is current for 24 hours. The latest attempt must be successful and match the allocation revision. Missing, in-progress, interrupted, failed, stale or invalidated discovery produces 503 for an otherwise eligible inherited scope. A successful empty upstream list returns the standard model list with `data: []`. Current observations return only standard `model` objects and native identifiers. No Source or supplier identifiers, upstream URLs, credentials or customer IDs are included.
- Responses admission continues to use the accepted entitlement, Source, protocol and upstream authorization rules. A native model ID missing from discovery can still be sent to the selected Source. Listings and discovery cause no inference, request retries or cross-Source fallback.

## Migration and privileges

[Migration 029](../backend/migrations/029_source_inventory_discovery.sql) adds one optional intake row and one observation row per Source. It keeps migrations 001–028 and their Git attributes unchanged. No discovery, Product, Tier or supplier facts are inferred for existing Sources. The observations use the immutable Source credential revision relationship. Table access stays with the owner. `source_admin` gets three narrow functions for intake, safe projection and completion. `gateway_runtime` gets the session-checked encrypted claim function. The existing operational model-list function remains the only customer-facing database read path for observations. Startup checks the exact migration checksum, protected tables and function ACLs.

## Owner acceptance

1. Stop the staging backend and workers during an Owner-managed maintenance window. Leave the PostgreSQL container and its volume running. Take a protected backup outside the repository, confirm the archive can be listed, and verify recovery using the normal disposable restore procedure.

   ```powershell
   Set-Location D:\cockpit-api-server
   $backupName = "shop_tns_staging-before-029-$(Get-Date -Format yyyyMMdd-HHmmss).dump"
   $backupPath = Join-Path "$env:LOCALAPPDATA\ShopTNS-Staging" $backupName
   docker exec cockpit-api-server-postgres-1 sh -c 'set -eu; umask 077; pg_dump -U ${POSTGRES_USER:?} -d shop_tns_staging -Fc -f /tmp/$1; pg_restore --list /tmp/$1 >/dev/null' -- $backupName
   if ($LASTEXITCODE -ne 0) { throw 'Staging backup failed' }
   docker cp "cockpit-api-server-postgres-1:/tmp/$backupName" $backupPath
   if ($LASTEXITCODE -ne 0) { throw 'Staging backup copy failed' }
   docker exec cockpit-api-server-postgres-1 rm -- "/tmp/$backupName"
   if ($LASTEXITCODE -ne 0) { throw 'Temporary container backup cleanup failed' }
   ```

2. Load the Owner-managed migration environment from the root. Check the expected local target silently before running the migration. Existing restricted roles receive the narrow grants in 029. Fresh databases require both current grants scripts after their roles have been provisioned.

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

   $checks = @'
   SELECT checksum FROM public.schema_migrations WHERE version='029_source_inventory_discovery.sql';
   SELECT has_function_privilege('gateway_runtime','public.source_begin_model_observation(uuid,uuid,uuid,text[])','EXECUTE'),
          has_function_privilege('source_admin','public.source_begin_model_observation(uuid,uuid,uuid,text[])','EXECUTE'),
          has_function_privilege('source_admin','public.source_finish_model_observation(uuid,uuid,uuid,text,text[])','EXECUTE'),
          has_function_privilege('gateway_runtime','public.source_finish_model_observation(uuid,uuid,uuid,text,text[])','EXECUTE'),
          has_table_privilege('source_admin','public.source_model_observations','SELECT,INSERT,UPDATE'),
          has_table_privilege('gateway_runtime','public.source_model_observations','SELECT,INSERT,UPDATE');
   '@
   $result = $checks | docker exec -i cockpit-api-server-postgres-1 sh -c 'exec psql -X -v ON_ERROR_STOP=1 -At -U ${POSTGRES_USER:?} -d shop_tns_staging'
   $expected = (Get-FileHash -Algorithm SHA256 migrations/029_source_inventory_discovery.sql).Hash.ToLowerInvariant()
   if ($LASTEXITCODE -ne 0 -or $result.Count -ne 2 -or $result[0] -ne $expected -or $result[1] -ne 't|f|t|f|f|f') {
     throw 'Unexpected migration checksum or discovery privileges'
   }
   ```

3. Close the migration terminal. Start the backend in a fresh PowerShell terminal using the normal runtime environment. Backend startup validates both role boundaries and the checksum. Start the frontend in a separate terminal.

   ```powershell
   Set-Location D:\cockpit-api-server
   . (Join-Path $env:LOCALAPPDATA 'ShopTNS-Staging\load-env.ps1') | Out-Null
   Set-Location D:\cockpit-api-server\backend
   $env:GATEWAY_EXECUTION_MODE = 'off'
   npm.cmd run start:dev
   ```

   ```powershell
   Set-Location D:\cockpit-api-server\frontend
   npm.cmd run dev
   ```

4. Check backend `/health` on loopback port 3000 and sign in on frontend port 5173. Verify Source list, detail, Catalog and Supplier references. Use a disposable database and a controlled upstream for the import, Fetch Models, evidence and customer listing exercise. The focused tests below exercise that workflow with Gateway modes confined to mocks. Owner-authorized live discovery and native agent acceptance are separate from these checks.

   ```powershell
   Set-Location D:\cockpit-api-server\backend
   npm.cmd run build
   node --test --test-concurrency=1 test/operational-gateway.test.cjs test/source-operations.test.cjs test/subscription-migration.test.cjs test/transport-security.test.cjs
   ```

## Verification

- The backend built successfully. The final operational Gateway, Source identity, and transport run passed 59 tests. The separate startup privilege run passed 30 tests. Other focused disposable PostgreSQL checks exercised inventory, canonical claims, Source review, subscription authorization, and migration replay. The operational Gateway test covered import without model declarations, encrypted credentials, Admin authentication, failed and successful-empty discovery, exact model IDs, audit sanitization, credential rotation during discovery, and rejection of late results. It also exercised two distinct eligible inherited allocations, Restricted and Universal listing, historical explicit rights, stale snapshots, entitlement revocation, and native Responses absent from the reported list. Internal real-grant restrictions were exercised using a controlled HTTPS fixture.
- Transport checks covered exact endpoint approval, pinned DNS, TLS trust and hostname verification, redirect rejection, malformed content and UTF-8, invalid HTTP status, a five-second body deadline, and both declared and streamed size limits. Tests issued no live supplier traffic.
- Migration 029 applied and replayed on fresh and populated disposable databases. The populated upgrade retained Source bytes and created no inferred associations or observations. Runtime and Admin ACL checks passed with the restricted roles. Migrations 001–028 and `.gitattributes` matched their starting Git bytes. The SHA-256 for migration 029 is `419f0a9cae2be3701ec1cfffc59c9276daa5eb9ead1f2431d91787b19fdfccf4`. Both deployment scripts check it.
- The frontend TypeScript check, production build and 42 fixture tests passed. Vite still reports its large bundle warning and the fixture DOM emits CSS parser warnings. Chrome fixture checks at 1440 × 900 and 1280 × 720 covered sign-in from the root, filtered list and empty state, import, Models and failed refresh, compatibility, the disable confirmation, and supplier references. The root sign-in check exposed a cached anonymous authentication result. The protected route now waits for a current check before redirecting a newly authenticated session.
- Repository secret and Git whitespace checks passed. The PostgreSQL staging container, volume and database were outside the test workflow.

## Deferred and unavailable operations

The ordinary Admin API has no safe Source metadata update or credential rotation action. A Source imported with an unknown declared expiry stays ineligible until an authorized Owner workflow establishes that validity. Enter a confirmed expiry at import when available. Source replacement and allocation reassignment remain outside the supported Admin workflow. The supplier view stays read-only. Procurement, recurring discovery and health jobs, additional protocols, and Customers and Commerce dashboards retain their scheduled scope. Live upstream behavior and native agent acceptance require a separately authorized Owner exercise.

## Final Git status

`main` remains at `53dbff44875f49b00589b36d43b6b7501531ca71`. The working tree contains 24 tracked modifications and six untracked Task 2.3 files. The index is empty. The implementation is ready for Owner acceptance after backup, migration 029 and a normal Gateway-off restart.

## Validated import correction

- **Import Source** now accepts a free-text API Base URL. Enter the upstream prefix, including `/v1` where required. **Validate & Save Source** calls the authenticated `POST /admin/sources/validate-and-save`. The drawer discloses that the response test may consume upstream allowance.
- Validation first gets `/models` through the pinned transport. Discovery retains up to 500 exact supported identifiers under the shared decoded size limit. For one reported model, the same submission sends one non-streaming `/responses` probe. For multiple identifiers, choose one from the reported list and submit again. The backend rechecks discovery membership before testing it. The test uses a fixed short prompt, a 32-token output budget, `store:false`, and a 64 KiB response cap. It requires a completed Responses envelope with non-empty assistant text and checks returned output bounds. Provider response text is discarded. Only the submitted model’s tested text Responses behavior is recorded.
- Both network operations allow two seconds for connection setup. Discovery has a five-second total deadline and Responses has an eight-second total deadline. Each connection checks all resolved addresses, pins the validated address and verifies TLS. New URLs must use public HTTPS. Existing explicitly pinned loopback mocks remain available in the nonproduction loopback boundary. Redirects, private addresses, URL credentials, query strings and fragments are rejected. The Admin refresh path can reuse the validated Source’s current credential revision for discovery. Gateway dispatch and commercial eligibility still require the deployment allowlist and existing provider, adapter, evidence, and canonical allowance checks.
- The backend checks the keyed credential fingerprint before upstream traffic and rejects an active duplicate in the same process. The database still enforces credential uniqueness. A failed validation or a pending model choice leaves no Source, observation, allowance or endpoint grant. On success the transaction writes the encrypted Source, intake, revision-bound model snapshot, tested model, timestamp, and a safe audit event. The Models tab opens on the saved record. The original exact-allowlisted import API remains available for legacy intake in the existing nonproduction loopback boundary.
- Migration **030** is required for the revision-bound import validation marker and narrow persistence and refresh functions. It extends the existing observations table. Historical Source and discovery rows gain no inferred validation. The migration swaps the Gateway role’s Admin discovery claim for the revision-aware wrapper and grants only scoped import and validation reads to the Admin role.

### Correction verification

- Both application builds passed, including the frontend TypeScript check. Seven affected frontend tests passed, covering free-text entry, selection of an upstream-reported identifier, the saved model list and refresh behavior, and the API client. The frontend retains its existing bundle-size warning and fixture CSS parser warnings.
- Twenty-seven focused backend tests passed on disposable PostgreSQL and controlled upstreams. They covered an HTTPS prefix outside the deployment allowlist, rejection of unsafe URLs and mixed private/public DNS, credential and discovery failure, inference failure after discovery, atomic encrypted persistence, duplicate protection, safe errors, Source-scoped refresh, existing eligibility boundaries, internal credential duplicates, and a populated 029 upgrade. The validated-import test ran with the Gateway off. The existing Gateway regression harness also exercised its isolated mock-only mode fixtures.
- Migrations 001–029 matched their starting bytes. Migration 030 SHA-256 is `16c835b27b5f3b0d1b307b698b16d578f5c337fd9992469a9470d2dec3c12ead`, matching both deployment guards. Git whitespace and the repository secret check passed. Migration 030 and acceptance against an Owner-authorized upstream remain pending in staging.

### Owner acceptance for validated import

1. Stop the staging backend and workers. Leave PostgreSQL and its volume running. Back up staging to the Owner’s protected directory and confirm the dump archive can be read. Use the existing backup procedure above with the name `shop_tns_staging-before-030-$(Get-Date -Format yyyyMMdd-HHmmss).dump`.
2. Apply migration 030 from a dedicated PowerShell terminal. Use the Owner-managed loader and check the target without printing the connection string.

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

   $checks = @'
   SELECT checksum FROM public.schema_migrations WHERE version='030_validated_source_import.sql';
   SELECT has_function_privilege('gateway_runtime','public.source_begin_import_model_observation(uuid,uuid,uuid,text[])','EXECUTE'),
          has_function_privilege('source_admin','public.source_begin_import_model_observation(uuid,uuid,uuid,text[])','EXECUTE'),
          has_function_privilege('gateway_runtime','public.source_begin_model_observation(uuid,uuid,uuid,text[])','EXECUTE'),
          has_function_privilege('source_admin','public.source_read_import_validation(uuid)','EXECUTE');
   '@
   $result = $checks | docker exec -i cockpit-api-server-postgres-1 sh -c 'exec psql -X -v ON_ERROR_STOP=1 -At -U ${POSTGRES_USER:?} -d shop_tns_staging'
   $expected = (Get-FileHash -Algorithm SHA256 migrations/030_validated_source_import.sql).Hash.ToLowerInvariant()
   if ($LASTEXITCODE -ne 0 -or $result.Count -ne 2 -or $result[0] -ne $expected -or $result[1] -ne 't|f|f|t') {
     throw 'Unexpected migration checksum or validation privileges'
   }
   ```

3. Close the migration terminal and restart from the normal Owner runtime environment. Keep `GATEWAY_EXECUTION_MODE=off`. Run `npm.cmd run start:dev` from `D:\cockpit-api-server\backend`, and `npm.cmd run dev` from `D:\cockpit-api-server\frontend`. Verify `/health` on loopback port 3000 and sign into the dashboard on port 5173.
4. Exercise import using a controlled upstream or a separately authorized upstream credential. Enter the Base URL and key, confirm the allowance notice, and click **Validate & Save Source**. If prompted, choose one model and submit again. Confirm the record opens with listed models and the tested model and timestamp. For the negative case use a disposable credential or fixture that fails validation and check that no Source was saved. Use **Fetch Models** on the successful record to check the read-only refresh. The technical test leaves the Source subject to ordinary commercial review.

## Source Lifecycle Management

This extension started on `main` at `53dbff44875f49b00589b36d43b6b7501531ca71` with the uncommitted Task 2.3 implementation, including migrations 029 and 030. The Owner confirmed 029 on staging. Staging's 030 status was outside verification for this extension.

| Action | Operator use and restrictions |
| --- | --- |
| **Edit Source** | Correct the name or an applicable supplier reference without consuming upstream allowance. An unused Source can correct its intake Product, Tier, origin and declared expiry. These are declarations. Existing identity, profile, reservation, assignment, allocation, usage and authorization history keep business fields read-only. |
| **Edit connection** | For an eligible unused Source, change the Base URL, supply a replacement key, or leave the stored key in place for an endpoint correction. The existing Source ID is retained. The candidate passes bounded discovery and one Responses test before one atomic update. The credential trigger creates a new revision and the snapshot records it. A failed test leaves the original Source intact. |
| **Disable Source** | Stop new admissions and allocations through the existing containment action. Allocated or assigned Sources display a customer-impact warning. The first disable records its previous state. |
| **Revalidate & Enable** | For an eligible unused Source disabled from `ACTIVE`, verify its saved key and Base URL through the same endpoint policy as validated import. Public HTTPS URLs can use this administrative path without deployment allowlist registration. Approved loopback fixtures still require the existing test boundary. The test may consume allowance. If still reported, the previously tested model may be reused. Otherwise choose a reported model when prompted. On success, the same Source ID and credential revision are retained and discovery is refreshed. Commercial stock remains subject to the existing evaluator. |
| **Delete Source** | For a disposable Source disabled from `ACTIVE`, permanently remove its encrypted credential, unused credential revisions, intake, readiness and observations. This frees the unique fingerprint for a fresh validated import. The new import gets a new Source ID. The delete action and earlier audit events are retained. |

An internal-only Source, canonical identity or profile, legacy association, reservation, paid or fulfilled order, assignment, usage or execution history, or recorded security containment blocks the corresponding sensitive operations. Terminal or pre-031 disables with unknown prior state remain protected. Expired declared validity blocks enabling. The delete function serializes with the existing commerce lock, locks the Source and readiness row, rejects outstanding discovery and checks protected history in the transaction. Foreign keys remain active and provide the final safety check. A late connection or enable test cannot write after a concurrent Source or revision change.

On a duplicate key, choose **View existing Source** to see the registered Source, its status and available actions. Both active and disabled credentials remain unique. The ordinary import preflight stops before upstream discovery, and PostgreSQL still enforces uniqueness during writes. A conflict carries only the Source ID, display name, status and reactivation capability. [Admin API contracts](admin-api-contract.md#source-inventory-and-compatibility)

Migration 031 adds the nullable disable provenance column and narrowly scoped lifecycle functions. The credential revision trigger still prevents revision updates and permits teardown only through the owner scope after authoritative disposal checks. It carries existing Source, commerce and audit data forward. Runtime grants only the session-checked encrypted validation read. Admin grants scoped projection, duplicate lookup, metadata update, validation completion and deletion functions. Direct credential reads, Source deletion and broad mutation ACLs remain restricted.

### Owner acceptance for Source Lifecycle

1. Stop the staging backend and workers. Leave the existing PostgreSQL container and volume running. Use the backup procedure in this report with the archive name `shop_tns_staging-before-031-$(Get-Date -Format yyyyMMdd-HHmmss).dump` and validate the archive. Apply pending migrations only after checking the staging database target. The forward runner applies 030 if it is still pending and then 031.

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
   $checks = @'
   SELECT checksum FROM public.schema_migrations WHERE version='031_source_lifecycle.sql';
   SELECT has_function_privilege('source_admin','public.source_delete_disposable(uuid,text)','EXECUTE'),
          has_function_privilege('gateway_runtime','public.source_delete_disposable(uuid,text)','EXECUTE'),
          has_table_privilege('source_admin','public.sources','DELETE'),
          has_function_privilege('gateway_runtime','public.source_lifecycle_connection(uuid,text,uuid,boolean)','EXECUTE');
   '@
   $result = $checks | docker exec -i cockpit-api-server-postgres-1 sh -c 'exec psql -X -v ON_ERROR_STOP=1 -At -U ${POSTGRES_USER:?} -d shop_tns_staging'
   $expected = (Get-FileHash -Algorithm SHA256 migrations/031_source_lifecycle.sql).Hash.ToLowerInvariant()
   if ($LASTEXITCODE -ne 0 -or $result.Count -ne 2 -or $result[0] -ne $expected -or $result[1] -ne 't|f|f|t') {
     throw 'Unexpected lifecycle checksum or privileges'
   }
   ```

2. Close the migration terminal. Use the normal runtime loader and keep Gateway execution off. Start the frontend in a separate terminal.

   ```powershell
   Set-Location D:\cockpit-api-server
   . (Join-Path $env:LOCALAPPDATA 'ShopTNS-Staging\load-env.ps1') | Out-Null
   Set-Location D:\cockpit-api-server\backend
   $env:GATEWAY_EXECUTION_MODE = 'off'
   npm.cmd run start:dev
   ```

   ```powershell
   Set-Location D:\cockpit-api-server\frontend
   npm.cmd run dev
   ```

3. In a disposable environment with the Gateway off and an approved mock endpoint, import a test key. Rename the Source, disable it, attempt duplicate import, and follow **View existing Source**. Revalidate it using the stored test credential. Disable it again, confirm **Delete Source**, then verify fresh import of the same synthetic key creates a new Source ID. Open the original internal acceptance Source on staging to verify its protected action state through a read-only check. Live revalidation uses a separately authorized credential and may consume upstream allowance.

### Lifecycle verification

- Backend TypeScript build passed. Focused disposable checks covered 15 Source Operations tests, 10 Source Identity tests, 4 migration tests and 28 subscription authorization tests. The lifecycle cases exercise descriptive and intake edits, rejected candidate validation, credential revision changes, stale reactivation after a concurrent edit or revision change, deletion winning an in-flight probe without reviving the Source, duplicate handling and fresh reimport after disposal. Reserved, allocated, canceled-order, internal and terminal histories stayed protected. The ordinary test backend kept the Gateway off.
- Frontend TypeScript and production build passed, with the existing Vite bundle-size warning. Ten affected fixture tests passed, including existing credential navigation, backend blocker display, descriptive edits, deletion confirmation, validated import and discovery. The fixture runner retained its existing CSS parser warnings.
- Migrations 001–030 and `.gitattributes` match their starting bytes. Migration 031 SHA-256 is `cb627de68f1f644624784de85f8baa649d02076fe530bb6b242cfe84dbc2e9ba`, matching both deployment guards. The secret and Git whitespace checks passed. The working tree remains uncommitted on `main`. Migration and Owner acceptance on staging remain pending.

## Live model discovery compatibility fix

The Owner reported HTTP 200, JSON and 14 entries in `data` from `https://api.banvekt.com/v1/models`. The reported 899,219-byte response exceeded the then-current 256 KiB (262,144-byte) limit. A loopback fixture with the exact reported byte count and identifiers reproduced `INVALID_MODEL_LIST` and the Dashboard's generic `source_models_failed` before the correction. The 1,130-byte fixture with the same identifiers and extra fields returned all 14. Previously, the byte counter measured the stream as received, so compressed bodies reached JSON parsing as encoded bytes.

- [`model-observation.ts`](../backend/src/sources/model-observation.ts) raises the shared `observeModels` limit to 2 MiB (2,097,152 decoded bytes). The authoritative array is `data`. The parser ignores extra fields such as `models` and per-model metadata. The `object` discriminators are optional and checked when present. Exact IDs, case, punctuation, first-seen order, deduplication, reflected-key rejection and the 500-entry limit are preserved. Only model IDs enter the snapshot.
- [`upstream-policy.ts`](../backend/src/sources/upstream-policy.ts) streams gzip, deflate and Brotli through a decoder with byte-based backpressure for `fetchSourceModels` and `fetchValidationModels`. It uses `Content-Length` for early rejection on identity responses. [`upstream-json.ts`](../backend/src/sources/upstream-json.ts) counts decoded bytes incrementally and cancels the stream as soon as the limit is crossed. The connect budget, deadline, process concurrency and per-Source refresh controls retain their previous values. The Responses probe and dedicated internal-grant discovery retain their existing transport budgets.
- [`import-validation.ts`](../backend/src/sources/import-validation.ts) maps discovery diagnostics through `sourceDiscoveryError` and `validateSourceCandidate`. Import, connection editing and revalidation share the same path. [`management.ts`](../backend/src/admin/management.ts) adds the same optional diagnostic code to the immediate Fetch Models response. The observation retains its existing status and last successful snapshot. [`client.ts`](../frontend/src/api/client.ts) maps the known codes to fixed Dashboard text and [`Inventory.tsx`](../frontend/src/features/sources/Inventory.tsx) displays the message for the latest refresh.

| Discovery result | Diagnostic code |
| --- | --- |
| Upstream HTTP 401 | `source_credential_rejected` |
| Upstream HTTP 403 | `source_model_access_denied` |
| Upstream HTTP 429 | `source_models_rate_limited` |
| Connect or discovery deadline reached | `source_models_timeout` |
| Response exceeds the decoded size limit | `source_models_too_large` |
| Invalid UTF-8 or malformed JSON | `source_models_malformed_json` |
| Unsupported model-list schema or representation | `source_models_unsupported_schema` |
| Valid response with an empty `data` array | `source_models_empty` |

### Compatibility verification

- The focused transport test accepted all 14 exact IDs from 899,219 bytes, accepted a 2 MiB response, and exercised gzip, deflate and Brotli. It rejected oversized identity and compressed responses, verified early cancellation for oversized declared-length and open chunked streams, and distinguished status, timeout, malformed JSON and schema failures.
- The focused Admin lifecycle case used disposable PostgreSQL and a loopback provider. It verified model selection, the required Responses probe before persistence, a successful 14-ID refresh, retention of the previous snapshot after a failed refresh, and rejected import, edit and enable attempts without changing Source inventory. The API client suite and filtered Source Dashboard tests passed. Both application builds passed with the existing frontend bundle-size warning. Frontend fixtures also emitted their existing CSS parser warnings.
- Migrations 001–031 and `.gitattributes` match their starting state. This correction requires no database migration. Live acceptance remains Owner-operated.

### Owner restart and acceptance

1. On a Task 2.3 staging database already at migration 031, stop the old backend and Dashboard dev server with **Ctrl+C** in their terminals. If staging is still at 029 or 030, use the [separate Owner lifecycle rollout](#owner-acceptance-for-source-lifecycle) before this restart.
2. In a clean PowerShell terminal, restart the backend with the normal runtime loader.

   ```powershell
   Set-Location D:\cockpit-api-server
   . (Join-Path $env:LOCALAPPDATA 'ShopTNS-Staging\load-env.ps1') | Out-Null
   Set-Location D:\cockpit-api-server\backend
   $env:HOST = '127.0.0.1'
   $env:PORT = '3000'
   $env:GATEWAY_EXECUTION_MODE = 'off'
   npm.cmd run start:dev
   ```

3. In a second terminal, check backend health and start the Dashboard.

   ```powershell
   Invoke-RestMethod http://127.0.0.1:3000/health
   Set-Location D:\cockpit-api-server\frontend
   npm.cmd run dev -- --host 127.0.0.1 --port 5173 --strictPort
   ```

4. Sign in at `http://127.0.0.1:5173`, open **Source Inventory**, and select **Import Source**. Enter `https://api.banvekt.com/v1` and the authorized credential in the masked field. Select **Validate & Save Source**. Verify the selection list includes all 14 reported IDs if the provider still reports the same catalog. Choose one model the credential permits for text Responses and submit again. This runs one short inference and may consume upstream allowance. Confirm the Source is saved after the probe completes and its **Models** tab shows the exact IDs and tested model.
5. At least 15 seconds after the last discovery, select **Fetch Models**. Confirm the list refreshes using the stored credential. A rejected probe should leave the Source unsaved. For connection edits or revalidation, use an eligible disposable Source and separately authorized credentials.

## Revalidate & Enable consistency fix

The Owner successfully imported the HTTPS Source, found 14 models, verified `gpt-6.2-sol` through Responses, renamed the Source to `test1-edited`, and disabled it. Source Detail then showed **Enable unavailable** because its Base URL was outside the deployment allowlist. The allowlist was checked in the lifecycle action state, duplicate-credential guidance and enable request. The controlled HTTPS test reproduced `ENDPOINT_NOT_APPROVED` before the correction.

- [`SourceLifecycle`](../backend/src/admin/source-lifecycle.ts) now uses the same saved-URL check as validated import to report whether revalidation can be attempted. It reports `ENDPOINT_UNSAFE` if the saved URL fails that check. DNS, address pinning, TLS and the bounded discovery and Responses tests are evaluated when the action runs.
- On submit, the Admin session still claims the encrypted connection through `source_lifecycle_connection`. After both upstream checks pass, `source_finish_lifecycle_validation` verifies the expected version, stored endpoint and lifecycle eligibility in the write transaction. It enables the same Source and refreshes its revision-bound model observation. The credential and credential revision are retained. Protected history, disable provenance and commercial allowance rules still apply.
- [Source Detail](../frontend/src/features/sources/Lifecycle.tsx) displays the action for eligible disabled Sources, explains the saved-key test and gives a connection-edit instruction for an unsafe saved URL. Customer Gateway approval and commercial eligibility continue to use their existing deployment and evidence checks.

### Revalidation verification

- The controlled HTTPS and disposable PostgreSQL test imported, renamed, disabled and reactivated a Source while its public HTTPS allowlist was empty. It verified duplicate guidance, retention of the Source ID and encrypted credential fields, preservation of the disabled state and prior observation after a failed Responses probe, and rejection of an unsafe saved URL before an upstream call. The customer Gateway rejected a request to an allocated HTTPS Source while its endpoint was absent from the deployment allowlist.
- The filtered lifecycle and transport run passed all 8 tests, including revision races, protected internal and historical Sources, disposable deletion, TLS and DNS checks. The filtered operational Gateway run passed all 4 tests. All 7 selected Dashboard tests passed, covering action availability, failed revalidation, successful retry, unsafe URL guidance, import, edit and delete.
- Both application builds passed. The frontend emitted its existing bundle-size and fixture CSS parser warnings. SHA-256 hashes matched all 31 starting migrations, and `git diff --check` passed. Verification used disposable databases and controlled upstream fixtures. Live reactivation remains an Owner acceptance step.

### Owner restart and acceptance for revalidation

Use the [backend and Dashboard restart commands above](#owner-restart-and-acceptance) with the normal runtime loader and `GATEWAY_EXECUTION_MODE=off`. No migration is needed for this correction on a database already at 031.

1. Sign in at `http://127.0.0.1:5173` and open **Source Inventory → test1-edited**. On the existing eligible disabled Source, verify that **Revalidate & Enable** appears without any change to the deployment allowlist.
2. Open the action and submit using the saved connection. It may reuse the previously tested model if the upstream still reports it. If prompted, select a reported model that supports text Responses. The test may consume upstream allowance.
3. Verify the Source becomes **Active** with the same Source ID, name and Base URL. On the **Models** tab, confirm the refresh and tested model. If validation returns an error, confirm the Source remains **Disabled**. Keep historical internal acceptance Sources outside this exercise.
