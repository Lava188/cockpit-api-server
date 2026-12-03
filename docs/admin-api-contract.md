# Admin API contract · Task 1.5.7

The original contract covers the ordinary NestJS application at Git `d911003feef1d35d65a60688adef390a053d459f` (migrations 001–024). The Product Catalog section includes the Task 2.2 read extensions against migrations 001–027. Routes come from the controllers registered in [AdminModule](../backend/src/admin/admin.module.ts).

## Shared HTTP contract

- Every path below starts with `/admin`. Route tables omit that prefix. Requests use JSON objects. Required body fields have no `?`. `?` means optional and `?` on input does not imply explicit null is accepted. IDs and path IDs are UUID strings unless noted. Timestamps are JSON strings, and validated input timestamps require ISO 8601 with timezone and at most three fractional digits. Preserve nullable fields. Use exact decimal strings for PostgreSQL bigint/numeric fields and the price DTO. Keep counts from different projections in their documented wire types.
- All routes require an active Admin session with `Authorization: Bearer <admin token>`, except login. The guard only accepts the `ADMIN` role. Every Admin route requires HTTPS in production, including login. No finer-grained role contract. Customer Gateway keys cannot authenticate to Admin.
- GET and PATCH return 200. POST returns 201 except identity association, profile review and health review, which return 200. All route-specific errors below are in addition to 401 for missing, revoked, expired or invalid Admin authentication, 403 for insecure production transport and generic 503 for unexpected/service errors. Malformed inputs give 400, oversized Admin JSON gives 413 (32 KiB parser), and unsupported parser encodings/charsets can give 415. Errors have shape `{error:{message:string,type:string}}`. Use HTTP status for logic. Types are `authentication_error` for 401, `rate_limit_error` for 429 and `gateway_error` otherwise. Conflict details are sanitized.
- Paged GETs return `{data:T[],limit:number,offset:number}` with extra fields only where documented. Query `limit` defaults to 50 (1–100), `offset` to 0 (0–100000). Default sort is `created_at DESC, id DESC` unless stated. Filters listed with each route are the only supported filters. Query booleans are strings `true`/`false` unless restricted by the route. Unlisted query fields on routes that validate the query return 400. Other handlers read no query. For routes without a filter, send only the paging parameters if applicable.
- All GETs are read-only. Writes are functional unless marked **Maintenance**. No general idempotency key or retry protocol. Apply the replay rules where stated. After a lost write response, refresh the relevant read before deciding whether to repeat. Operational records omit raw credentials and key hashes. Treat identifiers, provider metadata and audit text as Admin data. Content-bearing inputs including labels, reasons and references should contain no secrets.

### Browser session and transport

Use relative `/admin/…` URLs through a same-origin reverse proxy. In local development, configure the frontend dev server to proxy `/admin` to the local backend and preserve the Authorization header. The application does not enable CORS or supply cross-origin preflight headers. Admin requires the separate restricted `ADMIN_DATABASE_URL` pool and a bootstrapped Admin. In production, terminate HTTPS at the approved proxy, restrict backend reachability and use explicit trusted proxy IPs/CIDRs in `ADMIN_TRUST_PROXY`. Strip or overwrite client-supplied forwarding headers. Do not log Authorization, Admin bodies or secret-bearing responses.

For the first frontend implementation, hold the bearer in memory and require login after reload. Send it only to the same-origin Admin API, clear it on logout, expiry or a protected-route 401, and handle 429 without automatic login retries. Use `/auth/me` to confirm the session. The backend issues no session cookie or refresh token. Avoid persistent browser storage, URLs, telemetry and caches for credentials. App responses send `Cache-Control: no-store`.

| Method and path | Request | Success, errors and UI |
| --- | --- | --- |
| POST `/auth/login` | `login` normalized to lowercase, matching `[a-z0-9][a-z0-9@._+-]{2,199}`, `password` ≥12 chars and ≤1024 UTF-8 bytes | `{token:string,tokenType:'Bearer',expiresAt:timestamp}`. 400 invalid, 401 rejected, 429 per-process limits (default 10 attempts per normalized login and 30 per IP over 15 minutes, and at most four concurrent password verifications). Default session TTL 8 hours. Each success issues a session. Plaintext token delivered only here. |
| GET `/auth/me` | None | `{id,login:string,display_name:string,role:'ADMIN'}`. Read-only. |
| POST `/auth/logout` | None | `{ok:true}`. Revokes only the presented session. Subsequent use of the revoked token returns 401. |

## Customers and API keys

Shapes below use field names as sent on the wire.

- **Customer** `id, name:string, active:boolean, created_at, updated_at`.
- **Key policy** `policy_type:'UNIVERSAL'|'RESTRICTED', preferred_entitlement_id:UUID|null, auto_switch:boolean, live_gateway_policy_enforced:false`.
- **Key row** policy plus `id, client_id, label:string|null, active:boolean, expires_at:timestamp|null, revoked_at:timestamp|null, created_at`.
- **Assignment history** `id, client_id, source_id, priority:number, created_at, created_by:string, ended_at:timestamp|null, ended_by:string|null, source_name:string, supported_models:string[], source_status:string`.

| Method and path | Request | Success, errors and UI |
| --- | --- | --- |
| GET `/customers` | Page, optional `search` (name ILIKE substring), `active` | Page of Customers, 400 invalid. |
| POST `/customers` | `name` nonblank ≤200 | Customer, 400 invalid. |
| GET `/customers/:customerId` | None | Customer, 400/404. |
| PATCH `/customers/:customerId` | Nonempty subset of `name`, `active:boolean` | Customer, 400/404. Disabling blocks customer key auth. Repeated writes can update timestamps and audit. |
| GET `/customers/:customerId/api-keys` | Page | Page of Key rows, 400/404. |
| POST `/customers/:customerId/api-keys` | `label?:string` ≤200, `expiresAt?:timestamp` in future | Policy plus `{id,customerId,apiKey:string,label:string\|null,expiresAt:timestamp\|null}`. Issues an additional Universal key with auto-switch true. 400/404/409 (disabled customer). Show plaintext only in immediate response, with explicit copy and discard on dismissal. Each success generates a new key. No retry on timeout and no reveal after refresh. |
| POST `/customers/:customerId/api-keys/:apiKeyId/revoke` | Empty object or omitted | `{ok:true}`, 400/404. Original revocation timestamp preserved on repeat. Audit can repeat. |
| PATCH `/customers/:customerId/api-keys/:apiKeyId/policy` | `policyType` UNIVERSAL/RESTRICTED, `autoSwitch:boolean`, `preferredEntitlementId?:UUID\|null`. Restricted requires a preferred Entitlement and `autoSwitch:false`. Any locked key requires a preferred Entitlement. | `{id,client_id}` plus Key policy. 400/404/409 (preferred Entitlement outside Customer scope or DB invariant such as a default package key). Saved configuration has live enforcement false. |
| GET `/customers/:customerId/sources` | Page | Assignment history, 400/404. Read-only. |
| POST `/customers/:customerId/sources` | — | Maintenance 503. Legacy assign. |
| POST `/customers/:customerId/sources/import-and-assign` | — | Maintenance 503. Legacy combined mutation. |
| POST `/customers/:customerId/sources/:assignmentId/replace` | — | Maintenance 503. Legacy replacement. |
| POST `/customers/:customerId/sources/:assignmentId/end` | — | Maintenance 503. Legacy end. |

Use separate actions for additional Universal key issuance and revocation. Package key delivery and reissue exist only in isolated fulfillment fixtures, with transient plaintext after commit and generation tracking. There is no ordinary HTTP reissue, delivery acknowledgement or plaintext recovery route.

## Product Catalog

Task 2.2 adds optional Catalog filters and `includeTotal=true` on the six list routes marked below. Omitting `includeTotal` preserves the original response shape. The opt-in response adds `total:number` for the filtered collection, including when the requested slice is empty. Filters combine with AND. Category and Product `search` performs a case-insensitive literal substring match across code, name and description. Send 1–200 characters with nonblank trimmed content. Duplicate query parameters and invalid filter values return 400.

Text inputs are nonblank ≤200 unless noted. `code` is uppercase, up to 64 chars, starts alphanumeric and otherwise permits uppercase letters, digits, `_` and `-`. Description ≤2000 or null. `status` for Category/Product/Tier/Model is ACTIVE/DISABLED. Model identifiers are 1–200 characters, start alphanumeric and then allow alphanumerics and `._:/-`. All Catalog PATCH bodies must be nonempty. Relevant writes may return 409 on uniqueness, state or immutable constraints. Publish is transactional and repeated successful publication can produce a new version. Refetch on ambiguous POST results.

- **Category** `id,code:string,name:string,description:string|null,status:string,created_at,updated_at`.
- **Product** Category fields plus `category_id:UUID|null` (historical null).
- **Tier** Category fields plus `product_id,requirements`. Requirements object accepts optional `requiredCapabilities:string[]` (≤32 unique lowercase identifiers matching `[a-z][a-z0-9_.-]{0,63}`), `usageAllowanceRef:string`, `resetPolicyRef:string` (≤160 each). PATCH replaces the requirements object when present.
- **Model** `id,product_id,public_model_id:string,protocol:'OPENAI_RESPONSES',status:string,created_at,updated_at`.
- **Plan** `id,product_id,code:string,name:string,status:'ACTIVE'|'RETIRED',created_at,updated_at,commercial_kind:'SUBSCRIPTION'|'LEGACY_CREDIT',service_tier_id:UUID|null,duration_seconds:number|null`. List/detail add `current_version_id:UUID|null`. Null if there is no eligible current sale version. It never implies purchase availability.
- **Version** `id,plan_id,product_id,version:number,credit_units:decimal|null,duration_seconds:number,price_amount:decimal,currency:'XTR',publication_status:'PUBLISHED'|'RETIRED',created_at,published_at,commercial_kind,service_tier_id:UUID|null,tier_snapshot:object|null,model_access_policy:'INHERIT_SOURCE'|'EXPLICIT_MODEL_RIGHTS',model_rights:Right[]`. Snapshot contains `code,name,description,requirements`. A Right has `productModelId,publicModelId:string,tariffId:UUID|null,tariffVersion:number|null,inputRateUnits:decimal|null,outputRateUnits:decimal|null`. Rights are sorted by public model ID. Subscription tariff and Credit fields are null.
- **Legacy mapping** `source_id,product_model_id,upstream_model_id:string,public_model_id:string,active:boolean,created_at,updated_at`.
- **Tariff** `id,product_model_id,version:number,input_rate_units:decimal,output_rate_units:decimal,created_at`.

| Method and path | Request | Success, errors and UI |
| --- | --- | --- |
| GET `/categories` | Page, `search?`, `status?`, `includeTotal=true` optional | Category page, 400. |
| POST `/categories` | `code,name,description?,status?` (ACTIVE default) | Category, 400/409. |
| GET `/categories/:categoryId` | None | Category, 400/404. |
| PATCH `/categories/:categoryId` | `name?,description?,status?` | Category, 400/404/409. |
| GET `/products` | Page, `search?`, `status?`, `categoryId?`, `includeTotal=true` optional | Product page, 400. |
| POST `/products` | `categoryId,code,name,description?,status?` (ACTIVE default) | Product, 400/404/409. Requires active Category. |
| GET `/products/:productId` | None | Product, 400/404. |
| PATCH `/products/:productId` | `categoryId?,name?,description?,status?` | Product, 400/404/409. |
| GET `/products/:productId/service-tiers` | Page, `status?`, `includeTotal=true` optional | Tier page, 400/404. |
| POST `/products/:productId/service-tiers` | `code,name,description?,requirements?` | Tier, 400/404/409. |
| GET `/products/:productId/service-tiers/:tierId` | None | Tier, 400/404. |
| PATCH `/products/:productId/service-tiers/:tierId` | `name?,description?,status?,requirements?` | Tier, 400/404/409. |
| GET `/products/:productId/models` | Page, `status?`, `includeTotal=true` optional | Model page, 400/404. |
| POST `/products/:productId/models` | `publicModelId,protocol:'OPENAI_RESPONSES',status?` (ACTIVE default) | Model, 400/404/409. |
| PATCH `/products/:productId/models/:modelId` | `status` | Model, 400/404/409. Select the model from the Product list. |
| GET `/sources/:sourceId/model-mappings` | Page | Legacy mapping page, `created_at DESC, product_model_id DESC`, 400/404. Use profile mappings for current compatibility. |
| POST `/sources/:sourceId/model-mappings` | — | Maintenance 503. |
| PATCH `/sources/:sourceId/model-mappings/:modelId` | — | Maintenance 503. |
| GET `/products/:productId/models/:modelId/tariffs` | Page | Historical Tariff page, `version DESC`, 400/404. |
| POST `/products/:productId/models/:modelId/tariffs` | — | Maintenance 503. |
| GET `/products/:productId/plans` | Page, `serviceTierId?`, `status?`, `commercialKind?`, `includeTotal=true` optional | Plan page, 400/404. Opt-in rows add `published_version_id`, `published_version` and `published_currency` (nullable). These describe the published version independently of `current_version_id` or stock. |
| POST `/products/:productId/plans` | `serviceTierId,durationSeconds,code,name`. Duration integer 1–315360000. | Plan without `current_version_id`, 400/404/409. |
| GET `/plans/:planId` | None | Plan, 400/404. |
| PATCH `/plans/:planId` | `name?,status?` (ACTIVE/RETIRED) | Plan without `current_version_id`, 400/404/409. |
| GET `/plans/:planId/versions` | Page, `includeTotal=true` optional | Version page, `version DESC`, excludes drafts, 400/404. |
| POST `/plans/:planId/versions` | `serviceTierId,durationSeconds,priceAmount,currency:'XTR',modelAccessPolicy?,modelRights?`. Price is a nonnegative decimal string in bigint range. Tier and duration match the Plan. | Published Version, 400/404/409. Omitting policy and rights inherits Source access. Publishing atomically retires the prior version. Purchased terms remain tied to their version. |
| GET `/plans/:planId/versions/:versionId` | None | Version, 400/404 including drafts. |
| POST `/plans/:planId/versions/:versionId/retire` | Empty object or omitted | Version, 400/404/409. Repeating retirement returns the retired version without another transition or audit. |

Each Version returns immutable `model_access_policy: 'INHERIT_SOURCE' | 'EXPLICIT_MODEL_RIGHTS'` alongside `model_rights`. Inherited publication accepts an omitted policy or `modelAccessPolicy:'INHERIT_SOURCE'` with `modelRights` omitted. Older clients that send a nonempty `modelRights:[{productModelId}]` without a policy still publish explicit rights. Explicit publication also accepts `modelAccessPolicy:'EXPLICIT_MODEL_RIGHTS'` and requires one to 200 distinct active Responses models in the same Product. Empty rights arrays, null rights and a rights field paired with inheritance return 400. The Product Model endpoints remain available for explicit-rights integrations. The dashboard uses inherited publication and shows explicit rights in version history.

## Source Inventory and compatibility

**Source row** `id,name:string,provider:string,base_url:string,source_type:'MANUAL'|'EXTERNAL_PURCHASED',assignment_mode:string,supported_models:string[],status:'ACTIVE'|'DISABLED'|'EXHAUSTED'|'EXPIRED'|'INVALID',expires_at:timestamp|null,created_at,updated_at,assignment_id:UUID|null,customer_id:UUID|null,customer_name:string|null,assigned:boolean,ever_assigned:boolean,history_conflict:boolean,allocation_state:'CURRENTLY_ASSIGNED'|'PREVIOUSLY_ASSIGNED'|'NEVER_ASSIGNED',available:boolean` plus the health projection below. `available` is the historical inventory flag (active, unexpired, allowlisted and never assigned). Use Plan inventory and compatibility reads for their separate purposes.

List and detail also return `inventory` with `productId,productName,tierId,tierName,supplierReference,profileId,allowanceId` (nullable), `reviewRequired,internalOnly,publicEligible` booleans, `claim` and `discovery`. Intake Product and Tier are declared scope. When a current profile exists, its Product takes precedence. `publicEligible` means the Source is an unclaimed candidate for at least one attested, published version at the evaluation time. Multiple Sources may refer to the same canonical allowance. The Plan inventory API counts distinct units and reports purchase state. `claim` is null or `{state:'RESERVED'|'QUARANTINED'|'ALLOCATED',sourceId,entitlementId,expiresAt,revokedAt}`. `sourceId` identifies the Source on the claim and can differ for a shared allowance. The entitlement and its timestamps are nullable. A claim describes a commerce record even after the purchased interval ends.

| Method and path | Request | Success, errors and UI |
| --- | --- | --- |
| GET `/sources` | Page with `name` (ILIKE substring), `provider` (exact), `sourceType,model,status,assigned,available,expiryState,needsReview,productId,serviceTierId,supplierReference,includeTotal` | Page of Source rows, 400. `includeTotal=true` adds the fully filtered `total`. `supplierReference` is exact. `expiryState` accepts expiry states below. Model matches the declared list. |
| GET `/sources/approved-endpoints` | None | `{data:[{baseUrl:string,policy:'PUBLIC_HTTPS'\|'TRUSTED_INTERNAL'}]}`, configuration order (public first). Endpoint addresses and credentials omitted. |
| POST `/sources/validate-and-save` | `baseUrl,apiKey,name?,provider?,sourceType?,expiresAt?,inventoryPriority?,productId?,serviceTierId?,supplierReference?,validationModel?`. `validationModel` selects an identifier reported by the current discovery. | 200 `{status:'MODEL_SELECTION_REQUIRED',models:string[]}` when selection is needed or `{status:'SAVED',id,validation:{testedModel,validatedAt}}` after a verified Responses result and atomic persistence. 400 for invalid input or unsafe URL, 401/403 for Admin authorization, 409 for a duplicate, 422 for sanitized upstream validation failures, 429 during an active duplicate or at the process concurrency bound. |
| POST `/sources` | `baseUrl,apiKey,name?,models?,provider?,sourceType?,expiresAt?,inventoryPriority?,productId?,serviceTierId?,supplierReference?`. Category and Product must be active when supplied. A Tier requires an active Tier of the selected Product. `supplierReference` allows up to 160 characters for externally purchased Sources. Existing metadata defaults and limits are preserved. | `{id,name,provider,baseUrl,sourceType,models,expiresAt:timestamp\|null,inventoryPriority:number,status:'ACTIVE',verificationStatus:'IDENTITY_UNRESOLVED',preliminaryPublicInventoryEligible:false}`. 400/409. Credentials are encrypted. Connectivity, protocol compatibility and commercial eligibility require separate evidence. Ordinary inherited imports omit `models`. |
| GET `/sources/:sourceId` | None | Source row with extended operations below and nullable `importValidation:{testedModel,validatedAt}` for the current revision, 400/404. |
| POST `/sources/:sourceId/discovery` | Empty object or omitted | `Discovery` on 200, including sanitized upstream failure outcomes. 400 for invalid input, 401/403 for authorization, 404 for a missing Source, 409 for inactive, internal-only or unapproved Sources and revision races, 429 for throttling. Fetch uses the saved credential and only the approved Base URL. |
| POST `/sources/:sourceId/disable` | Empty object or omitted | `{id}`, 400/404/409. Existing containment behavior. Records the previous state on the first transition. Repeated disable preserves that state and timestamp. |
| GET `/sources/:sourceId/lifecycle` | None | `{version,editBlocker,connectionBlocker,enableBlocker,deleteBlocker}`. Use `version` as an opaque write precondition. A null blocker means the operation can be attempted. Editing descriptive fields is available independently of `editBlocker`. |
| PATCH `/sources/:sourceId` | `version` and supplied changes from `name,supplierReference,sourceType,expiresAt,productId,serviceTierId,baseUrl,apiKey`, plus optional `validationModel` for a connection change. `null` clears supported optional metadata. Omit `apiKey` to retain the stored key. | `{id,status:'SAVED',validation?}` or `{status:'MODEL_SELECTION_REQUIRED',models}`. Changes to the endpoint or key commit only after a bounded test. 400/404/409/422/429. |
| POST `/sources/:sourceId/enable` | `{version,validationModel?}` | Same success or model-selection shape as a validated edit. Uses the saved key and the validated-import URL and network policy. Requires an eligible disabled Source. Success retains the Source ID and credential revision. 400/404/409/422/429. |
| DELETE `/sources/:sourceId` | `{version}` | `{id}` after deleting a disposable disabled Source and retaining audit. 404 for missing records, 409 for protected, active, or concurrently changed Sources. |
| POST `/sources/:sourceId/identity` | `provider,realm,scopeType,accountExternalId,resourceExternalId,adapter,adapterVersion`. Provider/realm/adapter lowercase slug ≤40, external IDs ≤128 with alphanumerics/`._:/-`, scope ACCOUNT/ORGANIZATION/PROJECT/RESOURCE. Version JSON integer 1–1000000. | `{sourceId,allowanceId,outcome:'DECLARED'\|'EXISTING'\|'IDENTITY_CONFLICT',accountId?:UUID,disputedAllowanceId?:UUID}`. 400/404/409. Existing association replays without another audit. Treat IDENTITY_CONFLICT in the 200 body as a disputed binding. |
| POST `/sources/:sourceId/profiles` | `productId,planVersionIds` (1–32 UUIDs), `capabilities` (0–32 identifiers as for Tier), `usageAllowanceRef?,resetPolicyRef?` (≤160 reference identifiers), `validUntil,mappings?` (0–200 `{productModelId,upstreamModelId,protocol:'OPENAI_RESPONSES'}`) | `{id,sourceId,status:'DECLARED'}`, 400/404/409. Use an explicit declaration screen. |
| POST `/sources/:sourceId/profiles/:profileId/evidence` | `kind,method,digest,observedAt,validUntil`. Kind IDENTITY/INDEPENDENCE/PRODUCT_TIER/MODEL_MAPPINGS/RESPONSES_PROTOCOL/AGENT_CAPABILITY/ALLOWANCE_RESET/SOURCE_VALIDITY/COMMERCIAL_AUTHORIZATION. Method OWNER_REVIEW or SYNTHETIC_FIXTURE according to realm policy. Digest 64 lowercase hex. | `{id,profileId,kind,status:'DECLARED'}`, 400/404/409. Submit metadata and digest only. A repeated kind for the same profile conflicts. |
| POST `/sources/:sourceId/profiles/:profileId/review` | `verdict,reason`. APPROVED or SCOPE_REVIEWED with REVIEWED. Use REJECTED with CONFLICT, INSUFFICIENT_EVIDENCE or INCORRECT_DECLARATION. | `{id,sourceId,verdict,reason}`, 400/404/409. APPROVED requires the seven common evidence kinds and MODEL_MAPPINGS for attested explicit versions or RESPONSES_PROTOCOL for attested inherited versions. Profiles attesting both policies require both kinds. SCOPE_REVIEWED checks IDENTITY and INDEPENDENCE. Repeating a verdict for the same profile conflicts. Display recorded verdict and reread compatibility. |
| GET `/sources/:sourceId/profiles` | Page | Profile history with `identity`, profiles by `declaredAt DESC,id DESC`, 400/404. |
| GET `/sources/:sourceId/compatibility/:planVersionId` | Empty query | Compatibility projection, 400/404/409. Read-only point-in-time evaluation. |

**History** includes `identity` with `sourceId,legacy:boolean,currentProfileId:UUID|null,credentialRevisionId,inventoryPriority:number,accountId:UUID|null,allowanceId:UUID|null,provider:string|null,realm:string|null,adapter:string|null,adapterVersion:number|null,identityDeclaredBy:UUID|null,identityDeclaredAt:timestamp|null,reviewRequired:boolean`. Profile items contain `id,productId,credentialRevisionId,capabilities:string[],usageAllowanceRef:string|null,resetPolicyRef:string|null,validUntil,declaredBy,declaredAt,planVersionIds:UUID[],mappings:Mapping[],evidence:Evidence[],reviews:Review[]`. Mapping uses `product_model_id,upstream_model_id:string,protocol:string`. Evidence uses `id,kind:string,method:string,observed_at,valid_until,submitted_by,submitted_at`. Review uses `verdict:string,reason:string,verified_at,verified_by`. Evidence digests and external account/resource identifiers are omitted from history.

**Compatibility** contains `sourceId,allowanceId:UUID|null,profileId:UUID|null,planVersionId,sourceType,inventoryPriority:number,verifiedValidUntil:timestamp|null,evaluatedAt,requiredValidUntil:timestamp|null,checkoutWindowSeconds:number,safetyMarginSeconds:number|null`. Boolean fields are `capabilityCompatible,operationallyEligible,newSaleCatalogEligible,preliminaryCandidate,preliminaryPublicInventoryEligible,syntheticOnly`. Reason code arrays are `capabilityReasons,operationalReasons,newSaleReasons,inventoryReasons`. Display each dimension and reasons independently. A preview gives no claim and supplies no independent provider verification.

**Discovery** returns `status,observedAt,successAt,modelCount,models,provenance`. Timestamps and model count are nullable before a corresponding observation. `models` is null on a list response and when no successful snapshot exists. A successful empty observation returns `[]` on detail and discovery. Provenance is `UPSTREAM_MODELS_ENDPOINT` once an attempt exists. Status is `NEVER_DISCOVERED`, `FETCHING`, `INTERRUPTED`, `SUCCESS`, `INVALIDATED`, `STALE`, `UPSTREAM_REJECTED`, `INVALID_MODEL_LIST`, or `TRANSPORT_UNAVAILABLE`. Failed refreshes preserve the previous successful observation of the same revision for review. A credential or endpoint change invalidates the old revision. The Admin can refresh on demand. See [customer listing and freshness rules](task-2.3-source-inventory-model-discovery.md#customer-model-listing).

The immediate Fetch Models response can also include a sanitized `diagnosticCode`. Validated import, connection editing and revalidation use the same discovery codes as `error.code` on 422 responses. Fetch Models still records a valid empty array as a successful observation and reports `source_models_empty` in the immediate response. All four paths cap discovery at 2 MiB of decoded UTF-8 JSON. See [discovery diagnostics and limits](task-2.3-source-inventory-model-discovery.md#live-model-discovery-compatibility-fix).

The ordinary dashboard uses validated import. The original `POST /sources` is retained for preapproved compatibility intake in the nonproduction loopback Admin environment, with its existing explicit allowlist. A validated new public HTTPS Source can refresh models for its current revision through the Admin discovery endpoint. Gateway and commercial endpoint approval use the deployment allowlist and existing evidence and policy controls. [Validated import correction](task-2.3-source-inventory-model-discovery.md#validated-import-correction)

Validated import and connection edits return `409 source_already_imported` with safe `error.source:{id,name,status,canEnable}` for an existing credential, including a disabled Source. The preflight checks this before discovery. Revalidation and deletion blockers include `INTERNAL_HISTORY`, `BUSINESS_HISTORY`, `SECURITY_HISTORY`, `IDENTITY_HISTORY`, `PROTECTED_STATE`, `VALIDITY_EXPIRED`, `DISABLED_REQUIRED`, `DISCOVERY_RUNNING`, and `ENDPOINT_UNSAFE` as applicable. `PROTECTED_STATE` includes terminal states and disables without recorded prior state. `ENDPOINT_UNSAFE` means the saved URL is ineligible under the validated-import endpoint policy. A null enable blocker permits an attempt. Network safety and lifecycle state are checked during revalidation. [Revalidation rules](task-2.3-source-inventory-model-discovery.md#revalidate--enable-consistency-fix)

An inherited version can use a profile with omitted or empty mappings. RESPONSES_PROTOCOL attests that the assigned Source and adapter support Responses. It does not supply a model list. Declared tier capabilities and specified allowance/reset references are minimum compatibility requirements.

Identity association and evidence review require an already configured provider/realm and adapter policy for the appropriate endpoint/scope. These are managed outside Admin HTTP. A disputed binding requires a separate resolution policy. The approved endpoints list supplies connection options only.

## Source Health & Operations

List/detail project `expiry:{state,expiresAt:timestamp|null,asOf}` (UNSPECIFIED, EXPIRED, EXPIRING_SOON ≤168h, CURRENT) and `health:{state,freshness,signal:string|null,observedAt:timestamp|null,provenance:'OWNER_REPORTED'|null,providerVerified:false,scope:{kind:'OBSERVED_WORKLOAD',publicModel:string|null}|null}`. State is UNKNOWN/HEALTHY/DEGRADED/CONFIRMED_FAULT. Freshness NONE/FRESH/STALE uses a 24-hour window. `operations:{needsReview:boolean,indicators:[{code:string,reviewKey:string,needsReview:boolean}]}`. Codes include SOURCE_EXPIRED, SOURCE_EXPIRING_SOON, ACCESS_REVIEW, TRANSIENT_REVIEW and CONFIRMED_ACCESS_FAULT. An unresolved confirmed fault can still have an indicator after evidence goes stale.

Detail extends `operations` with `credentialRevisionId:UUID|null`, `evidence:{auditId,caseId,adminId,recordedAt,upstreamHttpStatus:number|null}|null`, `latestDecision:{id,adminId,recordedAt,decision:string,reason:string,caseId:UUID|null}|null`, and `diagnostics` (up to five recent synthetic outcomes from the last 168 hours, newest request first). Diagnostic items have `requestId,executionId,publicModel:string,status:string,reason:string,upstreamHttpStatus:number|null,recordedAt,late:boolean,appliedToRequest:boolean,provenance:'SYNTHETIC_EXECUTION',credentialRevisionId:null,signal:string|null`.

**POST `/sources/:sourceId/health/reviews`** returns `{auditId,decision:string}` on 200. All variants require `operationId:UUID,decision,reason` plus the fields below. Invalid shape, future observations and unknown submitted model give 400. Missing Source gives 404. Stale indicator or credential revision, repeated case for that Source/revision, or invalid transitions give 409. The same actor, Source, operationId and normalized request replay the existing audit ID. Changing payload returns 409. Refetch detail on conflict. Generate a new operation UUID for a new decision.

| Decision | Additional fields | Allowed reasons and UI constraints |
| --- | --- | --- |
| RECORD_OBSERVATION | `credentialRevisionId,caseId,observedAt,publicModel?:string\|null,upstreamHttpStatus?:number\|null` | TERMINAL_COMPLETED requires 2xx. UPSTREAM_FAILED requires a status. UPSTREAM_INCOMPLETE, STREAM_INCOMPLETE, TRANSPORT_FAILED, DEADLINE_EXCEEDED also accepted. Status integer 100–599 when supplied. Model must be a known public model ID if supplied. |
| ACKNOWLEDGE | `reviewKey` from current indicator (64 lowercase hex) | REVIEWED or MONITORING. Pending review indicator except CONFIRMED_ACCESS_FAULT. |
| CONFIRM_ACCESS_FAULT | `reviewKey,credentialRevisionId,caseId,observedAt` | CREDENTIAL_REVOKED or SCOPE_REVOKED according to the existing access evidence. Requires fresh evidence and current ACCESS_REVIEW/CONFIRMED_ACCESS_FAULT. |
| RESOLVE_ACCESS_FAULT | `reviewKey,credentialRevisionId,caseId` | ACCESS_RESTORED or CONFIRMATION_WITHDRAWN. Requires current CONFIRMED_ACCESS_FAULT. Resolution records an owner decision with unverified restoration. |

Health writes are audit-backed owner decisions. Keep provider verification, catalog readiness, stock and authorization indicators tied to their own sources. There are no live probes, automated replacement, credential-rotation workflow or automatic routing changes in Health.

## Subscriptions, stock, orders and payments

- **Entitlement** `id,client_id,plan_version_id,commercial_kind,status,starts_at:timestamp|null,expires_at:timestamp|null,activated_at:timestamp|null,revoked_at:timestamp|null,credit_applicable:boolean,source_allocation_status:'ALLOCATED'|'NOT_IMPLEMENTED'|null,balance_units:decimal|null,reserved_units:decimal|null,available_units:decimal|null,duration_seconds:number,service_tier_id:UUID|null,model_access_policy:'INHERIT_SOURCE'|'EXPLICIT_MODEL_RIGHTS',currency:string,grant_reference:string,created_at,lifecycle_condition:string,credit_availability:string|null`. Status PENDING_ACTIVATION/ACTIVE/REVOKED. Lifecycle can also show EXPIRED or legacy EXHAUSTED. Detail adds `product_id,plan_id,version:number,credit_units:decimal|null,tier_snapshot:object|null,price_amount:decimal,model_rights:[{productModelId,publicModelId:string,tariffId:UUID|null,hasSourceCoverage:boolean|null}]`.
- **Ledger row** `id,entitlement_id,event_type:string,delta_units:decimal,balance_after_units:decimal,operation_reference:string,actor_type:string,actor_id:UUID|null,reason:string,created_at,entry_no:decimal`.
- **Stock** `planId,planVersionId:UUID|null,stockQuantity:number,stockScope:'PUBLIC',evaluatedAt,checkoutPolicyRevision:number,holdSeconds:number,purchaseEnabled:false,unavailableReason:'COMMERCE_MAINTENANCE'|'CATALOG_NOT_FOR_NEW_SALE'`. Point-in-time count excludes synthetic allowance. Overlapping Plan stock is not additive. Use `purchaseEnabled` for sale UI.
- **Order** `orderId,customerId,planId,planVersionId,productId,tierId,priceAmount:decimal,currency:string,durationSeconds:number,checkoutPolicyRevision:number,holdSeconds:number,safetyMarginSeconds:number,createdAt,paymentDeadline,sourceId,allowanceId,profileId,claimGeneration,status,claimState,paymentExposure,paymentClosedAt:timestamp|null,paymentFactCount:number,outstandingPaymentCount:number,fulfillment:FulfillmentSummary|null,reason:string|null,syntheticOnly:true,reviewRequired:boolean`. Status PENDING_PAYMENT/PAYMENT_RECONCILIATION/PAID_PENDING_FULFILLMENT/FULFILLED/EXPIRED/CANCELLED. Claim RESERVED/QUARANTINED/ALLOCATED/RELEASED. Exposure NEVER/POSSIBLE/SYNTHETIC_UNPAID.
- **Payment/obligation** `paymentId,orderId,customerId,automaticFulfillment:boolean,exception:string|null,syntheticOnly:true,provider:string,merchantRealm:string,amount:decimal,currency:string,succeededAt,receivedAt,verifiedAt,fulfillment:'FULFILLED'|'REVIEW'|'OUTSTANDING',reason:string|null,nextRetryAt:timestamp|null`. Automatic fulfillment field describes the recorded eligibility, while `fulfillment` describes current disposition.
- **FulfillmentSummary** `outcome:'FULFILLED',created:false,orderId,customerId,paymentId,allocationId,entitlementId,fulfilledAt,keyId,generation:number,delivery:'ACKNOWLEDGED'|'UNCERTAIN'|'REQUIRED'`. Shows the latest delivery generation, without plaintext.
- **Allocation** FulfillmentSummary plus `sourceId,allowanceId,claimGeneration,planVersionId,assignmentId,syntheticOnly:true`.

| Method and path | Request | Success, errors and UI |
| --- | --- | --- |
| GET `/customers/:customerId/entitlements` | Page | Entitlement summary page, 400/404. |
| GET `/customers/:customerId/entitlements/:entitlementId` | None | Entitlement detail, 400/404. |
| POST `/customers/:customerId/entitlements` | — | Maintenance 503. Legacy manual grant. |
| POST `/customers/:customerId/entitlements/:entitlementId/activate` | — | Maintenance 503. Standalone activation. |
| POST `/customers/:customerId/entitlements/:entitlementId/revoke` | `reason` ≤300 | Entitlement detail, 400/404/409. Repeating revocation returns current record without a second revocation or audit. |
| GET `/customers/:customerId/entitlements/:entitlementId/ledger` | Page | Ledger page, `entry_no DESC`, 400/404. Legacy history only. |
| POST `/customers/:customerId/entitlements/:entitlementId/adjustments` | — | Maintenance 503. Credit adjustment. |
| GET `/plans/:planId/inventory` | Empty query | Stock, 400/404/409. Read-only. |
| GET `/orders` | Page | Order page, 400/409. Read-only. |
| GET `/orders/:orderId` | Empty query | Order, 400/404/409. Read-only. |
| GET `/inventory/reservations` | Page | Order page restricted to RESERVED and QUARANTINED claims, 400/409. Read-only. |
| GET `/payments` | Page | Payment page, `verifiedAt DESC,paymentId DESC`, 400/409. Read-only. |
| GET `/payments/:paymentId` | Empty query | Payment, 400/404/409. Read-only. |
| GET `/fulfillment/obligations` | Page | Payment page limited to unfulfilled facts, same payment sort, 400/409. Read-only. |
| GET `/allocations` | Page | Allocation page, `fulfilledAt DESC,allocationId DESC`, 400/409. Read-only. |
| GET `/orders/:orderId/allocation` | Empty query | Allocation, 400/404/409. A valid order without an allocation yields 404. Read-only. |

Ordinary HTTP exposes no checkout/reserve, order cancel, invoice creation, payment callback/verification, refund, obligation resolution, fulfillment trigger/retry or allocation mutation. The isolated fixture services and SQL authority implement synthetic transitions with separate permissions. Use honest empty states and mark synthetic records.

## Usage, execution, audit and legacy reconciliation

**Usage row** fields grouped by type:

- UUIDs `id,client_id,api_key_id`. Nullable UUIDs `source_id,source_assignment_id,entitlement_id,product_model_id,tariff_id,execution_id,subscription_id,allocation_id,plan_version_id`. The unprefixed Entitlement ID comes from legacy billing. `subscription_id` comes from execution.
- Strings `customer_name,endpoint,status,billing_status`. Nullable strings `requested_model,api_key_label,source_name,source_provider,reconciliation_reason,outcome_reason,usage_state,persistence_state`. Status started/completed/incomplete/failed/cancelled/timeout.
- Nullable decimal strings `estimated_input_tokens,output_cap,reserved_units,actual_charge_units,charged_units,input_tokens,output_tokens,total_tokens`. Nullable numbers `http_status,duration_ms,recovery_failures`. Nullable booleans `intent_committed,late_evidence`. Timestamps `created_at,completed_at|null,retry_at|null`. `observed_outcome:Observed|null`.

**Execution row** UUIDs `request_id,execution_id,customer_id,key_id,allocation_id,entitlement_id,source_id,assignment_id,plan_version_id`. Other fields are `public_model:string,admitted_at,deadline,intent_committed:boolean,synthetic:true,status:string,http_status:number|null,duration_ms:number|null,input_tokens:decimal|null,output_tokens:decimal|null,total_tokens:decimal|null,completed_at:timestamp|null,outcome_reason:string|null,usage_state:string|null,persistence_state:'awaiting_outcome'|'recorded'|'finalized',late_evidence:boolean,recovery_failures:number|null,retry_at:timestamp|null,observed_outcome:Observed|null`. **Observed** `status:string,reason:string,usage_state:string,input_tokens:decimal|null,output_tokens:decimal|null,total_tokens:decimal|null,http_status:number|null,duration_ms:number|null,recorded_at,evidence_version:number,late:boolean,applied_to_request:boolean`. Keep observed evidence separate from final request outcome. An unknown count stays null, including when evidence is missing or incomplete. Subscription Usage is non-financial.

**Audit row** `id,admin_id,action:string,target_type:string,target_id,metadata:object,created_at`. Metadata keys depend on action. Health reviews use audit metadata. Show allowlisted fields appropriate to each action.

**Legacy reconciliation row**:

- UUIDs `request_id,client_id,api_key_id,source_id,assignment_id,entitlement_id,plan_version_id,product_model_id,tariff_id,reservation_id,execution_id`.
- Strings `request_reference,public_model_id,upstream_model_id,status,billing_status`, nullable strings `reason,recovery_error_code`.
- Decimal strings `estimated_input_tokens,output_cap,reserved_units`. Nullable decimals `actual_charge_units,charged_units`. Numbers `safety_margin_bps,recovery_attempts`.
- Timestamp `execution_deadline`. Nullable timestamps `dispatch_intent_at,observed_at,finalized_at,recovery_retry_at`. Booleans `usage_conflict,evidence_overflow,evidence_incomplete,recovery_evidence_ready`.
- Detail adds `input_tokens:decimal|null,output_tokens:decimal|null,has_conflicting_usage:boolean,evidence:Evidence[],resolutions:Resolution[]`. Evidence `id:decimal,request_id,source:string,input_tokens:decimal,output_tokens:decimal,evidence_reference:string,observed_at,late:boolean`, ordered by ID. Resolution `request_id,operation_reference:string,resolution_type:string,actor_id,reason:string,evidence_reference:string,charged_units:decimal,actual_charge_units:decimal|null,merchant_absorbed_units:decimal|null,input_tokens:decimal|null,output_tokens:decimal|null,collection_requested:decimal|null,created_at,selected_evidence_id:decimal|null,requested_evidence_id:decimal|null,conflict_acknowledged:boolean`.

| Method and path | Request | Success, errors and UI |
| --- | --- | --- |
| GET `/usage` | Page with `customerId,apiKeyId,sourceId,assignmentId,model,status,from,to` | Usage page, 400. Exact model/status and inclusive created-at range. Read-only. |
| GET `/customers/:customerId/usage` | Same query. The path always scopes the Customer | Usage page, 400/404. Omit redundant query Customer. Read-only. |
| GET `/executions` | Page | Execution page, `admitted_at DESC,request_id DESC`, 400/409. Read-only. |
| GET `/audit-logs` | Page with exact `action,adminId,targetType,targetId`, inclusive `from,to` | Audit page, 400. Read-only. |
| GET `/billing/reconciliation` | Page with exact `customerId,entitlementId,requestId,sourceId,reason` (≤100) | Legacy reconciliation page restricted to RECONCILIATION_REQUIRED, `execution_deadline ASC,request_id ASC`, 400. |
| GET `/billing/reconciliation/:requestId` | None | Legacy reconciliation detail (any existing billed request), 400/404. |
| POST `/billing/reconciliation/:requestId/resolve` | — | Maintenance 503. No financial settlement UI. |

There is no aggregate Overview API or usage metrics/rollup endpoint. Ordinary `GET /health` is a liveness response, while `GET /v1/models` and `POST /v1/responses` are Customer-key maintenance endpoints. Keep these out of Admin data discovery. [Frontend module scope](task-1.5.7-backend-local-acceptance.md#phase-2-admin-dashboard) · [Release gates](mvp-release-gates.md)
