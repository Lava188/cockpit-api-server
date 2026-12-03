# Task 2.2R: Source-driven model access

Work started on a clean `main` at `f6974fb69aa10844036cd051cc3657bf74f8d18e` (Complete Task 2.2 catalog management). The [Task 2.2 acceptance report](task-2.2-catalog-management.md) records the prior workflow.

## Business policy and dependencies

Each purchase retains its own entitlement and dedicated upstream allowance. New dashboard publications inherit model access from their assigned Source. The upstream evaluates model permission and allowance. The Plan Version retains the Product, Service Tier requirements, exact XTR price and exact duration.

| Existing dependency | Task 2.2R behavior |
| --- | --- |
| Product Models, version publication, and entitlement history | Model rows and mappings continue to support explicit versions. Migration 028 records `EXPLICIT_MODEL_RIGHTS` for existing versions. Entitlements still point to their original immutable version. Empty historical rights retain the explicit policy and fail closed. |
| Source profile and eligibility | Inherited compatibility requires a sealed profile for the same Product and attested version, fresh Responses protocol evidence, and the purchased tier's minimum capabilities and any specified references. Canonical identity, independence, approved adapter/endpoint, source validity and commercial evidence remain mandatory. Explicit profiles retain their model mappings and mapping evidence. |
| Stock, reservation, payment, and fulfillment | The existing compatibility evaluator feeds stock, checkout, payment exposure, fulfillment and execution. Stock still counts canonical allowance units. Claim uniqueness, purchase obligations, validity windows and retirement behavior remain enforced. |
| Execution, key scope, and replacement | Admission rechecks the customer, key, entitlement, allocation and Source. Dispatch repeats the checks on the same durable allocation and credential revision. The existing transport boundary enforces protocol, request/response bounds and endpoint safety. The existing owner-bounded live internal grant still requires an explicit model and mapping. Source replacement remains unavailable through the ordinary API; model denial and quota exhaustion cause no retry or replay. |
| Usage and historic persistence | The execution stores the requested native ID and upstream-facing ID. Inherited execution has a null Product Model ID, guarded by the immutable version policy and an exact ID match. Explicit executions retain their rights and mapping foreign keys. Usage remains operational and Subscription execution never charges Credit. |

## API and dashboard

- `POST /admin/plans/:planId/versions` accepts the tier, duration, exact decimal-string XTR amount and currency. Omit policy and rights for inherited access. Existing API clients may still send a nonempty `modelRights` array for explicit publication. The optional `modelAccessPolicy` makes either mode explicit. Empty or conflicting rights inputs return 400. Plan Version and Entitlement reads expose `model_access_policy`.
- A Source profile can omit `mappings` when the version uses inherited access. Approval requires the seven common evidence kinds and `RESPONSES_PROTOCOL` for inherited versions. A profile attesting explicit versions also needs `MODEL_MAPPINGS`. A Source may declare no model metadata at import. A published plan can have zero eligible stock.
- `POST /v1/responses` forwards a validated native model ID to the selected inherited Source. Explicit versions still use their existing mappings. Universal selection keeps the customer's preferred entitlement first, then the existing expiry/creation/ID ordering when automatic selection is enabled. A dispatch has one Source and one upstream request. Recognized supplier model denial is sanitized, and HTTP 429 remains rate or quota feedback from that Source.
- `GET /v1/models` returns HTTP 503 with `error.code: "source_model_list_unavailable"` when the key can route to an inherited allocation. This includes Universal auto-selection scopes containing both supported explicit entitlements and inherited access with unknown discovery. An explicit-only eligible scope retains its existing list behavior. No eligible scope yields the existing empty list. The Gateway makes zero upstream discovery calls for this route. Clients with a known native model identifier can call Responses directly; clients requiring successful model discovery remain a Task 2.3 dependency.
- The Product detail tabs are General, Service Tiers and Plans. Plan creation takes a service tier and exact duration, with a generated code and an initial name derived from those terms. The publication drawer takes an XTR price and confirms the Product, Tier, duration and inherited access. Historical explicit rights stay read-only in Version detail. Public inventory shows the evaluated allowance count and purchase state separately.

See the [Admin API contract](admin-api-contract.md) for field details.

## Migration and privileges

Migration [028](../backend/migrations/028_source_driven_model_access.sql) adds the immutable version policy, the Responses protocol evidence kind and policy-checked native execution attribution. Published history, Product Models, mapping and rights tables, payments, allowances and entitlements are preserved. The migration grants the existing `source_admin` role SELECT on the single new policy column. Runtime keeps its existing function grants. Fresh role provisioning uses the current grants scripts after migration 028. Startup checks the recorded checksum and restricted-role ACLs.

## Verification

- Backend TypeScript build passed. The Catalog, commerce, Source identity/review, end-to-end Shop, operational Gateway, transport and protocol Usage suite passed **140 tests**. Startup ACL, entitlement authorization and populated-migration suites passed **62 tests**. All used disposable PostgreSQL and mock upstreams. The controlled HTTPS test exercised inherited publication without Product Models, protocol evidence, payment and competing claims, direct native model dispatch, key scope and reissue, safe model/quota denials, zero upstream discovery calls and persisted Usage.
- Migration 028 applied and replayed on a populated 027 database. Existing Version and Entitlement terms remained explicit. Explicit empty rights were rejected, the historical policy could not be changed, and the new read grant was limited to `source_admin`. All 27 prior migrations matched the starting Git bytes and the accepted SHA-256 manifest. Git attributes and both 028 deployment checksum guards matched.
- Frontend TypeScript check, production build and **40 fixture tests** passed. The build retains Vite's large-chunk warning. The fixture runner emitted CSS parser warnings and all tests passed.
- Chrome passed the fixture publication workflow at **1440 x 900** and **1280 x 720**. Checked sign-in, Catalog navigation, the absence of a Models tab and a model selector, review terms and visible confirmation, the publication payload, existing rights in Version detail and inventory state. Inspected both rendered review screenshots.
- Git whitespace and repository secret checks passed. The Owner staging database was left untouched. No live supplier requests were made.

## Owner acceptance

1. Schedule a brief maintenance window. Stop the staging backend and its workers, leaving the existing PostgreSQL container and volume running. Confirm that this checkout and the current database are the intended targets. Keep the Gateway off when starting the dashboard for acceptance.
2. Take an Owner-protected database backup outside the repository. The following creates a custom-format backup of the existing staging database and checks that PostgreSQL can read its archive directory. Confirm recoverability on a disposable database through the normal backup policy.

   ```powershell
   Set-Location D:\cockpit-api-server
   $backupName = "shop_tns_staging-before-028-$(Get-Date -Format yyyyMMdd-HHmmss).dump"
   $backupPath = Join-Path "$env:LOCALAPPDATA\ShopTNS-Staging" $backupName
   docker exec cockpit-api-server-postgres-1 sh -c 'set -eu; umask 077; pg_dump -U ${POSTGRES_USER:?} -d shop_tns_staging -Fc -f /tmp/$1; pg_restore --list /tmp/$1 >/dev/null' -- $backupName
   if ($LASTEXITCODE -ne 0) { throw 'Staging backup failed' }
   docker cp "cockpit-api-server-postgres-1:/tmp/$backupName" $backupPath
   if ($LASTEXITCODE -ne 0) { throw 'Staging backup copy failed' }
   docker exec cockpit-api-server-postgres-1 rm -- "/tmp/$backupName"
   if ($LASTEXITCODE -ne 0) { throw 'Temporary container backup removal failed' }
   ```
3. In a dedicated PowerShell terminal, load the Owner's environment loader with its `-Migration` switch. It must supply the local schema-owner `DATABASE_DIRECT_URL`. Validate the target without displaying the connection string. Run the migration from `backend/`.

   ```powershell
   Set-Location D:\cockpit-api-server
   . (Join-Path $env:LOCALAPPDATA 'ShopTNS-Staging\load-env.ps1') -Migration | Out-Null
   if (-not $env:DATABASE_DIRECT_URL) { throw 'Migration mode did not load the owner connection' }
   $target = [Uri]$env:DATABASE_DIRECT_URL
   if ($target.Host -notin @('127.0.0.1', 'localhost') -or
       $target.Port -notin @(-1, 5432) -or $target.AbsolutePath -ne '/shop_tns_staging') {
     throw 'Unexpected staging migration target'
   }
   Set-Location D:\cockpit-api-server\backend
   $env:GATEWAY_EXECUTION_MODE = 'off'
   npm.cmd run migrate
   if ($LASTEXITCODE -ne 0) { throw 'Migration failed' }
   ```
4. While still in `backend/`, compare the migration's recorded checksum with the file and verify the existing restricted roles. These checks read schema metadata only.

   ```powershell
   $checks = @'
   SELECT checksum FROM public.schema_migrations WHERE version='028_source_driven_model_access.sql';
   SELECT has_column_privilege('source_admin','public.plan_versions','model_access_policy','SELECT'),
          has_column_privilege('source_admin','public.plan_versions','model_access_policy','UPDATE'),
          has_column_privilege('gateway_runtime','public.plan_versions','model_access_policy','SELECT');
   '@
   $result = $checks | docker exec -i cockpit-api-server-postgres-1 sh -c 'exec psql -X -v ON_ERROR_STOP=1 -At -U ${POSTGRES_USER:?} -d shop_tns_staging'
   $expected = (Get-FileHash -Algorithm SHA256 migrations/028_source_driven_model_access.sql).Hash.ToLowerInvariant()
   if ($LASTEXITCODE -ne 0 -or $result.Count -ne 2 -or $result[0] -ne $expected -or $result[1] -ne 't|f|f') {
     throw 'Unexpected migration checksum or role privileges'
   }
   ```
5. Close the migration terminal. Follow the [normal runtime startup](../README.md#current-application-layout-and-windows-startup) in a fresh terminal. Load the Owner loader from the root in its normal mode, start the backend from `backend/` with `GATEWAY_EXECUTION_MODE=off`, and start the frontend from `frontend/`. Check `http://127.0.0.1:3000/health`, then sign in at `http://127.0.0.1:5173/`. Startup validates both runtime roles.
6. Create an explicitly disposable Category, Product, and Service Tier. Open Plans, create a package using its Tier and a known duration, and publish using a known exact XTR price. Confirm inherited access, the absence of a model selector, and the independent inventory state. Publish again with a different price and verify retirement and preserved v1 terms. Open an existing explicit version and verify its recorded rights. Retire the disposable versions and plan, disable the disposable tier/product/category, and log out.
7. If a runtime acceptance beyond these Catalog checks is needed, use a separately approved disposable database and controlled mock. Real supplier calls and commercial staging execution require separate Owner authorization.

## Deferred and remaining limits

Task 2.3 owns the Source Inventory UI, imports and normal Fetch Models workflow. Periodic discovery, Product-level aggregation and optional model selection are deferred. Inherited access requires approved protocol evidence and a compatible dedicated allowance before execution. Model listing is explicitly unavailable for inherited scopes pending trustworthy Source discovery. The live staging migration and Owner Admin acceptance are pending.

## Final Git status

`main` remains at `f6974fb69aa10844036cd051cc3657bf74f8d18e`. The working tree contains 33 tracked modifications, the removed frontend Models component, and two untracked files for migration 028 and this report. The index is empty of task changes. No commit, push or review ZIP was created.

Ready for Owner acceptance after backup, migration 028 and a normal restart with Gateway execution off.
