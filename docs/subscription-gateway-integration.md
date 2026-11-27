# Subscription Gateway integration — Task 1.5.4 design only

This document specifies future work. No allocation, activation, durable Subscription admission, dispatch implementation, new execution schema or worker is implemented by Task 1.5.3. POST /v1/responses and GET /v1/models remain authenticated 503.

## Implemented boundary

SubscriptionAuthorization consumes ApiKeyGuard's server-side Identity and calls a read-only candidate function. A candidate represents a valid purchased package for one requested immutable Model Right. It does not establish dedicated allowance availability, choose a Source, commit execution or grant permission to POST. Invalid identity/policy and no eligible package both return an empty set; this is intentionally not an authentication API.

The current schema cannot contain ACTIVE Subscriptions. Real pending/revoked/legacy records return no candidates. Positive rules execute the actual SQL SELECT over isolated JSON recordsets in tests, without inserting ACTIVE rows or modifying constraints/triggers. Positive production authorization and positive end-to-end dispatch are deferred to 1.5.4.

Purchased rights differ from sales: requested version may be PUBLISHED or RETIRED and need not be latest; Category, Plan and Tier sale status do not revoke it. Requested Product and Product Model must still operate. Only the requested immutable right is checked: a different disabled model does not invalidate that request. F01's all-model new-grant rules remain unchanged. Revocation is explicit, not inferred from catalog retirement. Intervals require activated_at=starts_at and starts_at <= database statement time < expires_at. Admission must use fresh clock time after locks.

UNIVERSAL + auto_switch allows all independent eligible Entitlements. RESTRICTED and UNIVERSAL + auto_switch=false require the owned preferred Entitlement and never fall back. Eligible ordering is preferred, expiry, creation, UUID. This ordering is package selection only: no merge of rights, validity or allowances and no automatic switch due to ordinary quota exhaustion.

## Dedicated Source prerequisite and activation

A future allocation must bind Customer, Entitlement, immutable Plan Version, Product, Tier, Source and upstream allowance identity, and record verification evidence/reference and verified_at. The allowance identity must identify a demonstrably independent upstream quota/reset domain (provider/account/project/tenant identity as appropriate). Different credential ciphertexts or fingerprints alone are insufficient proof. Require uniqueness of the active allocation per Entitlement and uniqueness of the upstream allowance across independently purchased packages. Preserve assignment and replacement history; never reassign an allowance to a different Customer.

Allocation validation must include explicit public-to-upstream model mapping, supported protocol/capabilities, frozen Tier compatibility requirements, Source operational status and expiry, assignment ownership and current endpoint security policy. A Customer assignment without an Entitlement allocation is insufficient. Normal provider quota exhaustion/reset is an operational outcome, not Source failure; it must not allocate replacement allowance. Any future replacement needs confirmed failure evidence and verified compatible replacement.

Activation must atomically verify the dedicated ready allocation, then set activated_at=starts_at from database clock and expires_at from the purchased immutable duration. Failed activation leaves pending and no validity consumed. Migration 011's pending-only constraint and identity trigger may only be replaced by equally strict allocation-aware guards in a separately reviewed 1.5.4 migration. Do not just drop them. Current 013 does not modify them.

## Future migration and privileges

Proposed migration 014 (final numbering reviewed in 1.5.4):

1. Add dedicated allowance identity/verification and Entitlement allocation history tables. Composite ownership keys must support (entitlement_id,customer_id,plan_version_id), (plan_version_id,product_id,tier_id), (source_id,customer_id,allowance_id), and (assignment_id,customer_id,source_id). Add uniqueness/exclusion rules for active allocation and allowance exclusivity, with explicit closed historical rows.
2. Add allocation-aware activation and revocation guards/functions; protect immutable commercial identity and terms. Revoke direct application mutation of relevant authorization columns. Replace admin status/key/Source/mapping mutations with protected coordinated functions so admission cannot race an uncoordinated direct UPDATE. Existing assign/import and key policy code must join the lock protocol below.
3. Extend api_requests with an explicit request classification or separate checked attribution. Introduce a distinct non-financial value such as SUBSCRIPTION_NOT_APPLICABLE; never insert Subscription as LEGACY_UNBILLED and never fabricate request_billing, reservations or ledger entries. Keep all historical classifications and financial facts unchanged.
4. Add subscription_executions keyed by request_id and unique server-generated execution_id. Required immutable fields: Customer, API Key, Entitlement, Plan Version, Product, Tier, allocation, dedicated Source, assignment, allowance identity, public/upstream Model, endpoint policy revision/reference, deadline. Composite FKs bind key to Customer, package to Customer/version, version to Product/Tier, right to version/model/Product, allocation to package/Customer/Source/assignment/allowance. api_requests' existing Source/assignment/Customer pair must agree. Nullable tokens must have exact nonnegative integer and sum constraints; record Usage state independently from outcome. Capture immutable purchased and mapping identifiers/snapshots, rather than joining mutable current selection for historical attribution.
5. Add durable dispatch intent/claim fields and protected admission/claim/finalization/read functions. No direct application INSERT/UPDATE/DELETE on execution or attribution tables. Grant only necessary function execution; no raw credentials returned by candidate/discovery. A protected claimed-dispatch credential accessor must validate claim ownership/lease/deadline and allocation, with reviewed trusted owner, fixed path, PUBLIC revoked. Keep financial and legacy admission functions inaccessible to both runtime roles.
6. Synchronize both grants scripts, privilege validator, preflight and startup schema version checks, and exercise clean/populated/repeat migrations under restricted roles.

This schema is deliberately not added in 013: the prerequisite composite allocation relationship does not yet exist.

## Atomic admission and locks

All affected future authorization mutations and admission must participate in one documented order. For initial correctness, use the existing coverage advisory transaction lock 725190133 exclusively for the short admission transaction and for activation, revoke, key disable/policy, model/Product disable, allocation replacement and Source/mapping updates. Do not mix current uncoordinated source-assign or key-update paths with the future admission path. After advisory lock, lock Customer, API Key, Entitlement, immutable version/right, Product/model, allocation, Source, assignment and mapping in that order, sorting UUIDs whenever multiple rows of the same class are locked. Publication/retirement must take the advisory lock before their existing Plan lock. A later optimization to shared/per-Entitlement locks requires a separate lock-order proof and concurrency tests.

Protected admission will receive server-generated request/execution IDs, authenticated identity and requested public Model; never Customer fields from the request body. In a short DB transaction it will:

1. Revalidate active Customer; Key identity, ownership, active/revocation/expiry and policy consistency.
2. Re-evaluate eligible purchased Entitlement and deterministic policy. Confirm requested immutable right belongs to the selected version/Product, without applying current-sale filters.
3. Lock and validate dedicated allocation, Source ownership/assignment, allowance independence, Product/Tier compatibility, model mapping, Source validity/status and current endpoint policy.
4. After all lock waits, issue a separate statement and use clock_timestamp() to recheck expiries/operational state. Freeze the selected attribution and a server bounded execution deadline.
5. Atomically insert api_requests started and immutable subscription_executions; commit before any network or credential use.

Row locks alone do not fence authorization predicates if mutation paths bypass the common lock protocol. Reviewed admin function changes and privilege revocation are part of 1.5.4 acceptance. Do not hold a DB transaction during upstream execution.

## Single-use committed dispatch fence

Admission identity is idempotent for exactly matching immutable input. A lost admission response is resolved by a protected read using the original IDs and authenticated owner; never generate replacement IDs or admit a second execution to hide uncertainty. No provider request occurs until positive committed admission and claim responses are known.

A claim operation, in a separate short transaction, locks the attribution/intent row and the same authorization dependencies using the global order (look up IDs without authority first; acquire the advisory lock, then rows). It rejects consumed, final, expired or mismatched executions; revalidates identity, policy, validity, right, dedicated allocation, Source/mapping, operational availability and endpoint policy after waits. It records immutable dispatch_intent_at and consumes a single-use claim bound to execution/process identity and deadline, then commits. Return a reviewed capability plus the immutable source/model snapshot. Recheck deadline and current network security immediately before POST through ProviderService/UpstreamPolicy. A policy revocation detected at this boundary prevents dispatch; it does not rewrite attribution.

Once a claim may have committed, never call claim again to acquire dispatch authority. Lost commit/claim responses are uncertain; mark for non-financial recovery and do not POST from recovery. A claim can result in zero sends (crash after commit), or one attempted POST; no exactly-once external execution guarantee is possible. The HTTP client never retries the POST, switches Source or replays after a broken stream/uncertain network result. A later explicit user request is a new execution, not an internal retry.

Admission snapshots are immutable even if later Source replacement/revocation occurs. The precise revocation linearization point is committed dispatch claim plus immediate endpoint/deadline check; revocation before claim is revalidated and denies it. After that boundary, the already admitted execution keeps its attribution; a future explicit cancellation mechanism would be separate from attribution edits.

## Transport and monitoring integration

GatewayTransport is currently unregistered and has no production DispatchAuthority or ExecutionMonitoring. Task 1.5.4 may register it only after the protected DB admission/claim/credential boundary exists. Structural TypeScript interfaces do not enforce runtime authorization. Do not ship a fake authority, local flag, synthetic Source or no-op monitoring sink into the application graph.

Transport receives an execution reference, request body and downstream response; authority supplies Source/model/deadline. It preserves caller request fields (including output cap), replaces only upstream model identity, uses the fixed Responses path and sanitizes credentials. This is synthetic Responses compatibility, not verified native Agent support. Request/tool/state validation, provider extension handling, full Agent protocol and conversation references are 1.5.5 work.

Outcomes are started/completed/failed/incomplete/cancelled/timeout. HTTP 200 is not sufficient completion evidence. Normal SSE EOF must have a known consistent terminal and no trailing partial frame; an interrupted stream cannot synthesize success. Failed and incomplete terminals retain their distinct outcomes. Usage observer holds a single normalized candidate and uncertainty flags; duplicate equivalent observations do not add tokens, conflicts remain NULL, invalid totals are rejected, missing is unknown and interrupted observation is incomplete. No raw content or raw provider Usage is persisted. Finalization records only IDs, status, HTTP outcome, duration, safe enumerated reason, Usage state and nullable validated integer counts. Financial obligation is not inferred from uncertain Usage.

### Strict SSE correction F01–F02

Strict mode never forwards original raw JSON data: it parses, sanitizes keys/values, normalizes supported model fields, sanitizes once more, and serializes the surviving value. This removes discarded duplicate-property content and raw encoded representations. It preserves frame order and incremental delivery, canonicalizes CRLF/multiline JSON to LF/single-line data, and supports event/id/numeric retry metadata. Duplicate metadata follows last-value semantics. Comments/unknown fields are omitted (a comment-only frame becomes an empty heartbeat); one JSON-escape layer in supported metadata is decoded before redaction/terminal consistency checks, and metadata with decoded control characters is omitted. This normalization changes raw bytes intentionally, without buffering the stream.

`classifySseTerminal` requires a non-array response object for recognized response.completed/failed/incomplete terminals. JSON type and SSE event name must agree when both exist; optional response.status must match the terminal and optional response.object must equal response. Optional nested metadata may be absent. Header-only event identity with a valid response envelope remains supported. Invalid/contradictory envelopes throw before their frames or Usage are forwarded/observed. Conflicting statuses across terminal frames also terminate conservatively. Generic error is an operational failure, never an authoritative response Usage envelope.

GatewayTransport's existing failure path reports incomplete and nullable Usage if strict validation aborts, even if a previous valid terminal was observed. Duplicate valid terminal Usage is deduplicated; conflicting valid terminal Usage remains conflicting/NULL. Clean EOF without a recognized terminal, partial trailing frames and timeout/cancellation before EOF remain uncertain. A valid frame already delivered before a later conflict cannot be retracted; no later known contradictory completion is sent, no synthetic success is generated, and monitoring remains conservative.

Legacy parser mode and historical financial contracts retain their previous behavior and remain unregistered. Credential protection is scoped to parsed JSON keys/values, supported metadata normalization and known synthetic credential representations in this contract. This is not a guarantee against arbitrary semantic exfiltration, multi-layer/unknown provider encodings or full native Agent protocols; Task 1.5.5 still owns protocol expansion.

The future durable sink must idempotently finalize by execution ID, preserve attribution, reject incompatible terminal rewrites and persist uncertainty explicitly. Started is persisted at admission, not faked by the current sink. A metadata persistence failure is an observable delivery failure; it cannot turn into another provider POST.

## API read-contract changes required

Customer /api/usage retains Customer/key scope and historical financial fields. Add explicit commercial classification, outcome and Usage state, nullable non-financial token fields; Subscription charged_units is NULL and credit_applicable=false. billing_pending must not indicate a financial hold for Subscription. Never join an unrelated request_billing row as Subscription attribution.

Admin Usage currently joins request_billing for Entitlement. Add a checked, mutually exclusive LEFT JOIN to subscription_executions and project Entitlement/version/Product/Tier/allocation/execution from the correct immutable record. Historical rows and attribution must remain byte-for-byte unchanged. Add pagination/isolation tests with both histories; never infer history from a Customer's current Source or Key preference.

## Recovery without resending

| Failure point | Future action |
| --- | --- |
| Crash before committed admission | No execution authority; original-ID lookup establishes absence or existing admission; no blind duplicate |
| Lost admission response | Protected lookup using original IDs; if committed and no intent, only ordinary single-use claim may proceed |
| Started row but no dispatch intent | Expiry recovery finalizes failed/not-dispatched metadata; no provider call |
| Crash after intent / lost claim response | Treat dispatch as uncertain, preserve intent and attribution, finalize incomplete/unknown; never reclaim or resend |
| Interrupted stream / client cancellation / timeout | Preserve corresponding outcome and nullable/incomplete Usage; no fabricated completion or retry |
| Missing/invalid/conflicting Usage | Persist explicit unknown state and NULL counts; no zero replacement or charge |
| Finalization write failure | Queue/idempotently retry metadata finalization only, under immutable execution ID; expiry reconciler uses conservative unknown outcome |

No financial recovery procedure is used for Subscription. No recovery worker is implemented now. Durable observability, worker lease/deadline checks and crash barriers require 1.5.4 tests.

## Model discovery

Future GET /v1/models must share the purchased identity/policy/interval/right predicate and additionally require each model's dedicated compatible ready allocation and current endpoint policy. It may advertise only models supported by that Entitlement's own Source/model mapping, never unrelated Customer Source coverage. Discovery is a snapshot, not admission or dispatch permission; execution revalidates atomically. Keep the public endpoint at 503 until those dependencies and tests exist.
