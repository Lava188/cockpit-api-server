// Only typed identifiers, counters, flags and fixed application codes cross the audit API.
// Free text and unknown nested objects can hold historical credentials or provider data.
const codes=[
  'SUCCESS','SAVED','EXISTING','CREATED','FULFILLED','OUTSTANDING','REVIEW','REPLAY',
  'REAL_HTTPS','SYNTHETIC_LOOPBACK','TRANSPORT_UNAVAILABLE','ACCESS_DENIED','RATE_LIMITED',
  'UPSTREAM_REJECTED','INVALID_MODEL_LIST',
  'RECORD_OBSERVATION','ACKNOWLEDGE','CONFIRM_ACCESS_FAULT','RESOLVE_ACCESS_FAULT',
  'TERMINAL_COMPLETED','UPSTREAM_FAILED','UPSTREAM_INCOMPLETE','STREAM_INCOMPLETE',
  'TRANSPORT_FAILED','DEADLINE_EXCEEDED','REVIEWED','MONITORING',
  'CREDENTIAL_REVOKED','SCOPE_REVOKED','ACCESS_RESTORED','CONFIRMATION_WITHDRAWN',
  'CLAIM_RELEASED','PRICE_MISMATCH','CURRENCY_MISMATCH','FREE_PURCHASE_UNAVAILABLE',
  'PAYMENT_BEFORE_AUTHORIZATION','PAYMENT_AFTER_DEADLINE','ADDITIONAL_PAYMENT',
  'APPROVED','REJECTED','REVOKED','ACTIVE','DISABLED',
  'DATABASE_RETRY_EXHAUSTED','CUSTOMER_DISABLED','SOURCE_DISABLED','ALLOWANCE_DISPUTED','COMPATIBILITY_LOST','RETRY_SCHEDULED',
].map(code=>`'${code}'`).join(',');

const knownCode=(expression:string) => `CASE WHEN ${expression} IN (${codes}) THEN ${expression} END`;
export const auditOutcome=`coalesce(${knownCode("a.metadata->>'outcome'")},${knownCode("a.metadata->>'exception'")},
  ${knownCode("a.metadata->>'verdict'")},${knownCode("a.metadata#>>'{request,decision}'")})`;
const auditReason=`coalesce(${knownCode("a.metadata#>>'{request,reason}'")},${knownCode("a.metadata->>'reason'")})`;
const uuidPattern='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
const identifiers=['customerId','orderId','sourceId','entitlementId','planVersionId','profileId','allowanceId','attemptId','credentialRevisionId','operationId'];
const idFields=identifiers.map(key=>`'${key}',CASE WHEN a.metadata->>'${key}' ~* '${uuidPattern}' THEN a.metadata->>'${key}' END`);
export const auditColumns=`a.id,a.admin_id,u.display_name AS actor_name,a.action,a.target_type,a.target_id,a.created_at,
  ${auditOutcome} AS outcome,${auditReason} AS reason,
  jsonb_strip_nulls(jsonb_build_object(${idFields.join(',')},
    'caseId',CASE WHEN a.metadata#>>'{request,caseId}' ~* '${uuidPattern}' THEN a.metadata#>>'{request,caseId}' END,
    'active',CASE WHEN jsonb_typeof(a.metadata->'active')='boolean' THEN a.metadata->'active' END,
    'modelCount',CASE WHEN a.metadata->>'modelCount' ~ '^[0-9]{1,4}$' THEN (a.metadata->>'modelCount')::integer END,
    'previousAttempts',CASE WHEN a.action='commerce.telegram.fulfillment.retry' AND a.metadata->>'previousAttempts' ~ '^[1-8]$'
      THEN (a.metadata->>'previousAttempts')::integer END,
    'generation',CASE WHEN a.metadata->>'generation' ~ '^[0-9]{1,9}$' THEN (a.metadata->>'generation')::integer END,
    'upstreamHttpStatus',CASE WHEN a.metadata#>>'{request,upstreamHttpStatus}' ~ '^[1-5][0-9]{2}$'
      THEN (a.metadata#>>'{request,upstreamHttpStatus}')::integer END,
    'internalScope',${knownCode("a.metadata->>'internalScope'")})) AS metadata`;
export const auditJoin='FROM public.admin_audit_logs a JOIN public.admin_users u ON u.id=a.admin_id';
