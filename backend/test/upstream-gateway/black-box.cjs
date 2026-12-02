const { createHmac, randomBytes, randomUUID } = require('node:crypto');
const { lstat, open, readFile } = require('node:fs/promises');
const { join } = require('node:path');
const { protect } = require('../upstream-direct/external.cjs');
const { hash, confirmDigest, requireTerminal } = require('../upstream-direct/execution-plan.cjs');
const { WORKLOADS, ACK, bodyFor, consumeAuthorization } = require('../upstream-direct/authorization.cjs');
const { attemptDirect } = require('../upstream-direct/runner.cjs');
const { createBudget, readDocument } = require('../upstream-harness/controls.cjs');
const { setup } = require('../shop-tns-e2e-fixtures.cjs');
const { blackBoxLimits: bounds, readBlackBoxPreview, readPrivate, modelId, policyFor, fingerprint, installGateway } = require('./cockpit.cjs');

const ownership = new WeakMap();
const directCompleted = new WeakSet();
const preparedPlans = new WeakMap();
const mode = 'BLACK_BOX_ISOLATED';
const iso = milliseconds => new Date(milliseconds).toISOString();
const ensure = (ok, code) => { if (!ok) throw new Error(code); };
const sign = (key, value) => createHmac('sha256', key).update(hash(value)).digest('hex');
const requiredAcceptance = Object.freeze({
  requestBytes: bounds.maxRequestBytes, outputCap: bounds.maxOutputTokens, responseBytes: bounds.maxInferenceResponseBytes,
});
const directLimits = Object.freeze({ requestCount: 2, maxOutputTokens: bounds.maxOutputTokens, maxDurationMs: bounds.directMaxDurationMs });
// Compact, validated model IDs fit within the original JSON byte budget. Allow room for the signed envelope.
const maxDiscoveryReceiptBytes = bounds.maxDiscoveryResponseBytes + 4096;

async function privateWrite(root, name, value, indent = 2) {
  const file = await open(join(root, name), 'wx', 0o600);
  try { await file.writeFile(JSON.stringify(value, null, indent) + '\n'); await file.sync(); }
  finally { await file.close(); }
}

async function credentialKey(root) {
  const name = 'black-box-local-identity.json';
  try { await privateWrite(root, name, { key: randomBytes(32).toString('hex') }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const document = await readDocument(await readPrivate(root, name, 256));
  ensure(typeof document?.key === 'string' && /^[a-f0-9]{64}$/.test(document.key), 'BLACK_BOX_LOCAL_IDENTITY_INVALID');
  return Buffer.from(document.key, 'hex');
}

async function readScope(root, credential, now = Date.now(), { initialize = false } = {}) {
  const input = await readBlackBoxPreview(root);
  const auth = await readDocument(await readPrivate(root, 'cockpit-black-box-authorization.json', 4096));
  const keys = ['authorizationRef', 'validUntil', 'maxGets', 'maxPosts', 'acceptUnknownCost'];
  const expires = Date.parse(auth?.validUntil);
  ensure(auth && Object.keys(auth).length === keys.length && keys.every(key => Object.hasOwn(auth, key)) &&
    typeof auth.authorizationRef === 'string' && /^[a-z0-9][a-z0-9_-]{0,44}$/.test(auth.authorizationRef) &&
    Number.isFinite(expires) && iso(expires) === auth.validUntil && expires > now &&
    auth.maxGets === Number(input.discovery !== null) && auth.maxPosts === bounds.maxPosts &&
    auth.acceptUnknownCost === true, 'BLACK_BOX_AUTHORIZATION_INVALID');
  const bytes = await readFile(await readPrivate(root, 'cockpit-black-box-permission.txt', 65536));
  ensure(bytes.toString('utf8').trim().length > 0, 'BLACK_BOX_PERMISSION_REQUIRED');
  const localKey = initialize ? await credentialKey(root) : Buffer.from((await readDocument(
    await readPrivate(root, 'black-box-local-identity.json', 256))).key, 'hex');
  ensure(localKey.length === 32, 'BLACK_BOX_LOCAL_IDENTITY_INVALID');
  const credentialTag = sign(localKey, [input.endpoint, credential]);
  const scope = { ...auth, endpoint: input.endpoint, credentialTag, evidenceSha256: hash(bytes.toString('base64')) };
  return { input, scope, localKey };
}

function filename(scope, phase) { return 'black-box-' + phase + '-' + scope.authorizationRef + '.json'; }

async function scopeMarker(root, scope) {
  const name = filename(scope, 'scope');
  const value = { scopeSha256: hash(scope) };
  try { await privateWrite(root, name, value); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  ensure(hash(await readDocument(await readPrivate(root, name, 512))) === hash(value), 'BLACK_BOX_SCOPE_CHANGED');
}

async function discoveryForInference(root, { input, scope, localKey }) {
  if (!scope.maxGets) return null;
  const path = await readPrivate(root, filename(scope, 'discovery'), maxDiscoveryReceiptBytes);
  const { receipt, signature } = JSON.parse(await readFile(path, 'utf8'));
  ensure(signature === sign(localKey, receipt) && receipt.scopeSha256 === hash(scope), 'BLACK_BOX_DISCOVERY_BINDING');
  ensure(receipt.result.classification === 'UNSUPPORTED' ||
    (receipt.result.classification === 'COMPLETED' && receipt.result.models.includes(input.model)),
  'BLACK_BOX_MODEL_NOT_DISCOVERED');
  return { runId: receipt.runId, planSha256: receipt.planSha256, resultSha256: hash(receipt.result) };
}

async function makePlan(root, phase, credential, facts = null, now = Date.now()) {
  ensure(['discover', 'infer'].includes(phase), 'BLACK_BOX_COMMAND');
  const state = await readScope(root, credential, now, { initialize: true });
  const { input, scope } = state;
  const discover = phase === 'discover';
  ensure(discover ? scope.maxGets === 1 && input.model === null : modelId(input.model), 'BLACK_BOX_PHASE_SCOPE');
  ensure(![scope.endpoint, scope.authorizationRef, input.model].filter(Boolean).some(value =>
    value === credential || (credential.length >= 8 && value.includes(credential))), 'BLACK_BOX_CREDENTIAL_IN_PLAN');
  const duration = discover ? bounds.discoveryTimeoutMs : bounds.maxInferenceDurationMs;
  const validUntil = Math.min(now + 600000, Date.parse(scope.validUntil));
  ensure(validUntil > now + duration, 'BLACK_BOX_AUTHORIZATION_EXPIRED');
  const plan = {
    mode, phase, runId: randomUUID(), scope, model: input.model, implementationSha256: await fingerprint(),
    validFrom: iso(now), validUntil: iso(validUntil),
    limits: { ...bounds, maxDurationMs: duration, maxDiscoveryGets: Number(discover), maxPosts: discover ? 0 : bounds.maxPosts },
    commercialEligibility: 'NOT_VERIFIED', supplierFacts: input.supplierFacts,
  };
  if (discover) {
    plan.requests = [input.discovery];
  } else {
    const { smokeDigest } = await import('../../dist/gateway/smoke-execution.js');
    plan.discoveryReceipt = await discoveryForInference(root, state);
    plan.technicalAllocation = facts;
    const direct = [false, true].map(stream => bodyFor(input.model, stream, bounds));
    const gateway = direct.map(body => ({ ...body, model: facts.publicModel }));
    const route = input.inference.url;
    plan.requests = [
      ...direct.map(body => ({ stage: 'DIRECT', method: 'POST', url: route, body })),
      ...gateway.map(body => ({ stage: 'GATEWAY', method: 'POST', path: '/v1/responses', upstreamUrl: route,
        body, bodySha256: smokeDigest(body) })),
    ];
    ensure(plan.requests.every(({ body }) => Buffer.byteLength(JSON.stringify(body)) <= bounds.maxRequestBytes &&
      body.max_output_tokens === bounds.maxOutputTokens), 'BLACK_BOX_WORKLOAD_INVALID');
  }
  preparedPlans.set(plan, { root, digest: hash(plan) });
  return plan;
}

async function approve(root, plan, credential, signal, input, output, verifyBinding) {
  const digest = hash(plan);
  const prepared = preparedPlans.get(plan);
  ensure(prepared?.root === root && prepared.digest === digest, 'BLACK_BOX_PLAN_CHANGED_OR_EXPIRED');
  const expires = await confirmDigest(plan, digest, 'BLACK BOX ' + plan.phase.toUpperCase(), signal, input, output);
  const verify = async () => {
    signal.throwIfAborted();
    const now = Date.now();
    ensure(hash(plan) === digest && Date.parse(plan.validFrom) <= now && now < Date.parse(plan.validUntil), 'BLACK_BOX_PLAN_CHANGED_OR_EXPIRED');
    const state = await readScope(root, credential, now);
    ensure(hash(state.scope) === hash(plan.scope) && state.input.model === plan.model &&
      await fingerprint() === plan.implementationSha256, 'BLACK_BOX_CONFIGURATION_CHANGED');
    if (plan.phase === 'infer') {
      ensure(hash(await discoveryForInference(root, state)) === hash(plan.discoveryReceipt), 'BLACK_BOX_DISCOVERY_BINDING');
      await verifyBinding();
    }
    signal.throwIfAborted();
    ensure(Date.now() < Date.parse(plan.validUntil), 'BLACK_BOX_PLAN_CHANGED_OR_EXPIRED');
    return state.localKey;
  };
  const localKey = await verify();
  ensure(Date.now() < expires, 'BLACK_BOX_CONFIRMATION_EXPIRED');
  await scopeMarker(root, plan.scope);
  await consumeAuthorization(join(root, 'ledger'), 'bb-' + plan.scope.authorizationRef + '-' + plan.phase, plan.runId, digest, plan.validUntil);
  signal.throwIfAborted();
  ensure(Date.now() < expires, 'BLACK_BOX_CONFIRMATION_EXPIRED');
  const deadline = Math.min(Date.now() + plan.limits.maxDurationMs, Date.parse(plan.validUntil));
  const active = AbortSignal.any([signal, AbortSignal.timeout(Math.max(0, deadline - Date.now()))]);
  const token = Object.freeze({});
  ownership.set(token, { plan, digest, deadline, credential, signal: active, parentSignal: signal, localKey, verify: async () => {
    active.throwIfAborted();
    await verify();
    active.throwIfAborted();
  } });
  return token;
}

function consume(token, phase) {
  const authority = ownership.get(token);
  ownership.delete(token);
  ensure(authority?.plan.phase === phase, 'BLACK_BOX_AUTHORITY_REQUIRED');
  return authority;
}

async function discover(root, token) {
  const run = consume(token, 'discover');
  const { plan, credential } = run;
  await run.verify();
  const policy = await policyFor(plan.scope.endpoint);
  const { readJson } = await import('../../dist/provider/sanitize.js');
  const { safeReportedModel } = await import('../../dist/protocol/responses.js');
  const cleanup = new AbortController();
  const signal = AbortSignal.any([run.signal, cleanup.signal]);
  const result = { classification: 'TRANSPORT_FAILED', httpStatus: null, models: [], unsupportedModelIds: 0,
    attempts: 0, requestFlushed: false, responseSizeLimitBytes: plan.limits.maxDiscoveryResponseBytes,
    declaredContentLength: null, observedResponseBytes: 0 };
  try {
    result.attempts++;
    const response = await policy.discoverModels(plan.scope.endpoint, credential, signal, metadata => {
      result.httpStatus = metadata.status;
      result.requestFlushed = true;
      result.declaredContentLength = metadata.declaredContentLength ?? null;
    }, () => { result.requestFlushed = true; });
    if (!response.ok) {
      result.classification = [404, 405, 501].includes(response.status) ? 'UNSUPPORTED' : 'HTTP_STATUS';
    } else if (response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      result.classification = 'JSON_CONTENT_TYPE';
    } else {
      result.classification = 'JSON_BODY_INVALID';
      const body = await readJson(response, signal, result.responseSizeLimitBytes, bytes => {
        result.observedResponseBytes = bytes;
      });
      signal.throwIfAborted();
      if (body?.object === 'list' && Array.isArray(body.data) && body.data.every(item => typeof item?.id === 'string')) {
        const ids = [...new Set(body.data.map(item => safeReportedModel(item.id, credential)).filter(Boolean))];
        result.models = ids.filter(modelId).sort();
        result.unsupportedModelIds = ids.length - result.models.length;
        result.classification = 'COMPLETED';
      }
    }
  } catch (error) {
    if (run.parentSignal.aborted) result.classification = 'CANCELLED';
    else if (run.signal.aborted) result.classification = 'TIMEOUT';
    else if (result.httpStatus >= 300 && result.httpStatus < 400) result.classification = 'REDIRECT_REJECTED';
    else if (error.message === 'Upstream body exceeds limit') result.classification = 'RESPONSE_SIZE_LIMIT';
  } finally { cleanup.abort(); }
  const receipt = { runId: plan.runId, planSha256: run.digest, scopeSha256: hash(plan.scope), result };
  await privateWrite(root, filename(plan.scope, 'discovery'), { receipt, signature: sign(run.localKey, receipt) }, 0);
  return receipt;
}

async function prepareAllocation(config, credential, after, { nativeAgent = false } = {}) {
  const h = await setup({ after }, { cockpit: { endpoint: config.endpoint, model: config.model, technical: true } });
  const { SourceCredentials } = await import('../../dist/sources/credentials.js');
  const { ApiKeysRepository } = await import('../../dist/api-keys/api-keys.module.js');
  const { ConfigService } = await import('@nestjs/config');
  const credentials = new SourceCredentials();
  const issuer = new ApiKeysRepository({ pool: h.owner }, new ConfigService(process.env));
  const customerId = await h.createCustomer('Isolated black-box test customer');
  const offer = await h.offering('BLACK_BOX', [1200], [], nativeAgent ? config.model : undefined);
  const { id: sourceId } = await h.admin('POST', '/sources', {
    name: 'Isolated supplier test credential', baseUrl: config.endpoint, apiKey: credential, models: [config.model],
  });
  const expectedFingerprint = credentials.encrypt(credential, sourceId).fingerprint;
  const entitlementId = randomUUID(), allocationId = randomUUID(), key = issuer.generate();
  const { id: planId, version: planVersionId } = offer.plans[0];
  await h.admin('POST', '/plans/' + planId + '/versions/' + planVersionId + '/retire', {}, 201);
  const connection = await h.owner.connect();
  try {
    await connection.query('BEGIN');
    await connection.query(`INSERT INTO public.entitlements(id,client_id,plan_version_id,grant_reference,grant_reason,grant_actor,grant_immediate,commercial_kind)
      SELECT $1,$2,$3,$4,'Isolated black-box technical entitlement',id,false,'SUBSCRIPTION'
      FROM public.admin_users WHERE login='shop-acceptance@example.test'`, [entitlementId, customerId, planVersionId, allocationId]);
    await connection.query(`INSERT INTO public.api_keys(id,client_id,key_hash,expires_at,policy_type,preferred_entitlement_id,auto_switch)
      VALUES ($1,$2,$3,clock_timestamp()+interval '30 minutes','RESTRICTED',$4,false)`, [key.id, customerId, key.hash, entitlementId]);
    await connection.query('COMMIT');
  } catch (error) { await connection.query('ROLLBACK'); throw error; }
  finally { connection.release(); }
  const revision = async () => (await h.owner.query(`SELECT sr.credential_revision_id AS id
    FROM public.sources s JOIN public.source_readiness sr ON sr.source_id=s.id
    WHERE s.id=$1 AND s.base_url=$2 AND s.fingerprint=$3 AND s.supported_models=ARRAY[$4::text]
      AND s.status='ACTIVE' AND NOT sr.legacy AND sr.current_profile_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM public.source_identity_bindings b WHERE b.source_id=s.id)`,
  [sourceId, config.endpoint, expectedFingerprint, config.model])).rows[0]?.id;
  const revisionId = await revision();
  ensure(revisionId, 'BLACK_BOX_SOURCE_REVISION_CHANGED');
  const verify = async () => ensure(await revision() === revisionId, 'BLACK_BOX_SOURCE_REVISION_CHANGED');
  const facts = { allocationId, customerId, entitlementId, keyId: key.id, sourceId, revisionId, publicModel: offer.modelName, planVersionId };
  const bindHttp = await installGateway(h, after, true, nativeAgent);
  return { facts, verify, owner: h.owner, ordinaryRequest: (path, body) =>
    h.request(h.ordinaryUrl, body ? 'POST' : 'GET', path, key.raw, body),
  closeSetup: h.closeSetup,
  ...(nativeAgent && { async armNative(plan, digest, deadline, signal) {
    const { nativeAgentLimits } = await import('../../dist/protocol/native-agent.js');
    signal.throwIfAborted();
    await verify();
    await h.owner.query(`UPDATE public.api_keys SET expires_at=$2 WHERE id=$1`, [key.id, iso(deadline)]);
    const result = await h.owner.query(`INSERT INTO gateway_smoke.runs(run_id,approval_ref,plan_sha256,mode,client_id,api_key_id,
      source_id,credential_revision_id,adapter_id,adapter_version,scope_alias,base_url,public_model,upstream_model,
      credential,nonce,auth_tag,key_version,output_cap,max_attempt_ms,valid_from,valid_until,allocation_id,entitlement_id)
      SELECT $1,$2,$3,'NATIVE_AGENT',$4,$5,s.id,$6,'supplier-responses','1','native-agent',s.base_url,$7,$8,
        s.credential,s.nonce,s.auth_tag,s.key_version,$9,$10,$11,$12,$13,$14
      FROM public.sources s JOIN public.source_readiness sr ON sr.source_id=s.id AND sr.credential_revision_id=$6
      WHERE s.id=$15 AND s.base_url=$16 AND s.fingerprint=$17`,
    [plan.runId, plan.authorizationRef, digest, customerId, key.id, revisionId, offer.modelName, config.model,
      nativeAgentLimits.outputCap, nativeAgentLimits.requestTimeoutMs, iso(deadline - nativeAgentLimits.maxDurationMs),
      iso(deadline), allocationId, entitlementId, sourceId, config.endpoint, expectedFingerprint]);
    ensure(result.rowCount === 1, 'NATIVE_AGENT_SOURCE_REVISION_CHANGED');
    const binding = { runId: plan.runId, sourceId, revisionId, baseUrl: config.endpoint, planDigest: digest,
      nativeAgent: Object.freeze({ publicModel: offer.modelName, upstreamModel: config.model }) };
    const gateway = bindHttp({ binding, key: key.raw, signal });
    return { ...gateway, async revoke() {
      await gateway.revoke();
      await h.owner.query('UPDATE public.api_keys SET active=false,revoked_at=clock_timestamp() WHERE id=$1', [key.id]);
    } };
  } }),
  async arm(run) {
    ensure(directCompleted.delete(run) && hash(run.plan.technicalAllocation) === hash(facts), 'BLACK_BOX_AUTHORITY_REQUIRED');
    const { plan, digest, deadline, signal } = run;
    await run.verify();
    const workloads = plan.requests.slice(2).map(request => Object.freeze({ ...request.body }));
    const inserted = await h.owner.query(`INSERT INTO gateway_smoke.runs(run_id,approval_ref,plan_sha256,mode,client_id,api_key_id,
      source_id,credential_revision_id,adapter_id,adapter_version,scope_alias,base_url,public_model,upstream_model,
      credential,nonce,auth_tag,key_version,json_sha256,sse_sha256,output_cap,max_attempt_ms,valid_from,valid_until,allocation_id,entitlement_id)
      SELECT $1,$2,$3,'BLACK_BOX',$4,$5,s.id,$6,'supplier-responses','1','black-box',s.base_url,$7,$8,
        s.credential,s.nonce,s.auth_tag,s.key_version,$9,$10,$11,$12,$13,$14,$15,$16
      FROM public.sources s JOIN public.source_readiness sr ON sr.source_id=s.id AND sr.credential_revision_id=$6
      WHERE s.id=$17 AND s.base_url=$18 AND s.fingerprint=$19`,
    [plan.runId, plan.scope.authorizationRef, digest, customerId, key.id, revisionId, offer.modelName, config.model,
      ...plan.requests.slice(2).map(request => request.bodySha256), bounds.maxOutputTokens, bounds.requestTimeoutMs,
      plan.validFrom, iso(deadline), allocationId, entitlementId, sourceId, config.endpoint, expectedFingerprint]);
    ensure(inserted.rowCount === 1, 'BLACK_BOX_SOURCE_REVISION_CHANGED');
    const binding = { runId: plan.runId, sourceId, revisionId, baseUrl: config.endpoint, planDigest: digest,
      cockpit: Object.freeze({ publicModel: offer.modelName, upstreamModel: config.model, verify: run.verify,
        workloads: Object.freeze(workloads), technical: requiredAcceptance }) };
    return bindHttp({ binding, workloads, credential, key: key.raw, signal });
  } };
}

async function infer(token, allocation, report) {
  const run = consume(token, 'infer');
  const { plan, credential } = run;
  const directDeadline = Math.min(run.deadline, Date.now() + bounds.directMaxDurationMs);
  const directSignal = AbortSignal.any([run.signal, AbortSignal.timeout(Math.max(0, directDeadline - Date.now()))]);
  const policy = await policyFor(plan.scope.endpoint);
  const budget = createBudget(directLimits, undefined, directLimits);
  try {
    for (const [index, workload] of WORKLOADS.entries()) {
      await run.verify();
      const { correlation, ...attempt } = await attemptDirect({
        policy, base: plan.scope.endpoint, model: plan.model, workload, key: randomBytes(32), budget,
        plan: { requestTimeoutMs: bounds.requestTimeoutMs, maxInputBytes: bounds.maxInputBytes },
        parentSignal: run.parentSignal, runSignal: directSignal, runDeadline: directDeadline,
        releaseTerminal: () => {}, credential, approvedBody: plan.requests[index].body,
        deliveryEvidence: true, protocolDiagnostics: true, acceptance: requiredAcceptance,
      });
      report.direct.push(attempt);
      if (attempt.outcome !== 'completed' || !attempt.modelMatched || attempt.reportedModel !== plan.model ||
        !attempt.semanticMatch || (attempt.protocol.failureAt && attempt.protocol.failureAt !== 'USAGE')) return;
      attempt.responseText = ACK;
      if (!['valid', 'missing'].includes(attempt.usage.state)) { report.verdict = 'PARTIAL'; return; }
    }
  } finally { budget.stop(); }
  directCompleted.add(run);
  const gateway = await allocation.arm(run);
  report.gateway = await require('./runner.cjs').runCockpit(gateway);
  report.verdict = report.gateway.verdict;
  if (report.verdict === 'PASS' && report.direct.some(attempt => attempt.usage.state !== 'valid')) report.verdict = 'PARTIAL';
}

async function main([phase, ...extra]) {
  ensure(!extra.length && ['discover', 'infer'].includes(phase), 'BLACK_BOX_COMMAND');
  requireTerminal();
  const root = protect('Verify');
  const credential = process.env.TEST_COCKPIT_API_KEY;
  delete process.env.TEST_COCKPIT_API_KEY;
  ensure(typeof credential === 'string' && credential.length <= 8192 && /^[!-~]+$/.test(credential), 'BLACK_BOX_CREDENTIAL_REQUIRED');
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  const cleanups = [], cwd = process.cwd();
  try {
    ensure(!await lstat(join(root, '.env')).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    }), 'COCKPIT_ENV_FILE_PRESENT');
    process.chdir(root);
    if (phase === 'discover') {
      const plan = await makePlan(root, phase, credential);
      const token = await approve(root, plan, credential, controller.signal);
      const { result, runId } = await discover(root, token);
      console.log(JSON.stringify({ runId, ...result }, null, 2));
      return result.classification === 'COMPLETED' ? 0 : 1;
    }
    const state = await readScope(root, credential, Date.now(), { initialize: true });
    const { input } = state;
    ensure(input.model !== null, 'BLACK_BOX_MODEL_REQUIRED');
    await discoveryForInference(root, state);
    const allocation = await prepareAllocation(input, credential, close => cleanups.push(close));
    const plan = await makePlan(root, phase, credential, allocation.facts);
    ensure(plan.scope.endpoint === input.endpoint && plan.model === input.model, 'BLACK_BOX_CONFIGURATION_CHANGED');
    const token = await approve(root, plan, credential, controller.signal, undefined, undefined, allocation.verify);
    const report = { plan, planSha256: hash(plan), direct: [], providerBilling: 'NOT_VERIFIED', verdict: 'FAIL' };
    try { await infer(token, allocation, report); }
    finally {
      const gateway = report.gateway?.executionSnapshot ?? [];
      report.supplierRequests = {
        directPostsFlushed: report.direct.filter(entry => entry.requestFlushed).length,
        gatewayPostsFlushed: gateway.filter(entry => entry.request_flushed).length,
        gatewayUnconfirmed: gateway.filter(entry => entry.intent_at && entry.request_flushed === null).length,
        supplierInternalAttempts: 'UNKNOWN',
      };
      await privateWrite(root, 'cockpit-black-box-report-' + plan.runId + '.json', report);
      console.log(JSON.stringify({ runId: plan.runId, verdict: report.verdict, directAttempts: report.direct.length,
        supplierRequests: report.supplierRequests,
        readbackAfterRestart: report.gateway?.readbackAfterRestart ?? false }));
    }
    return report.verdict === 'PASS' ? 0 : report.verdict === 'PARTIAL' ? 2 : 1;
  } finally {
    let failed = false;
    for (const close of cleanups.reverse()) try { await close(); } catch { failed = true; }
    process.chdir(cwd);
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
    if (failed) throw new Error('BLACK_BOX_CLEANUP_FAILED');
  }
}

module.exports = { main, makePlan, approve, discover, prepareAllocation, infer };
