const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { lstat, readFile, open } = require('node:fs/promises');
const { join } = require('node:path');
const { Pool } = require('pg');
const { protect } = require('../upstream-direct/external.cjs');
const { hash, implementationDigest, confirmDigest, requireTerminal } = require('../upstream-direct/execution-plan.cjs');
const { bodyFor, WORKLOADS, consumeAuthorization } = require('../upstream-direct/authorization.cjs');
const { attemptDirect } = require('../upstream-direct/runner.cjs');
const { createBudget, readDocument } = require('../upstream-harness/controls.cjs');
const { setup } = require('../shop-tns-e2e-fixtures.cjs');

const purpose = 'shop-tns-cockpit-isolated-v1';
const evidenceFiles = ['endpoint', 'authorization', 'allowance', 'cost'];
const limits = Object.freeze({ requestCount: 4, maxOutputTokens: 32, maxDurationMs: 60000 });
const directLimits = Object.freeze({ ...limits, requestCount: 2, maxDurationMs: 30000 });
const requestTimeoutMs = 10000;
const blackBoxLimits = Object.freeze({
  maxDiscoveryGets: 1, discoveryTimeoutMs: 10000, maxDiscoveryResponseBytes: 4194304, maxInferenceResponseBytes: 2097152,
  maxPosts: 4, maxInputBytes: 64, maxRequestBytes: 1024, maxOutputTokens: 256,
  requestTimeoutMs: 45000, directMaxDurationMs: 95000, maxInferenceDurationMs: 200000,
});
const approvals = new WeakMap();
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const requireValue = (value, code) => { if (!value) throw new Error(code); };
const alias = value => typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(value) && !/\s/.test(value);
const scopeId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(value) && !/\s/.test(value);
const money = value => typeof value === 'string' && /^(0|[1-9]\d{0,5})(\.\d{1,6})?$/.test(value) && !/\s/.test(value);
const modelId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(value) && !/\s/.test(value);

async function readPrivate(root, name, maximum) {
  const file = join(root, name);
  const info = await lstat(file);
  requireValue(info.isFile() && !info.isSymbolicLink() && info.nlink === 1 && info.size > 0 && info.size <= maximum,
    'COCKPIT_PRIVATE_INPUT_INVALID');
  return file;
}

async function policyFor(endpoint) {
  const { UpstreamPolicy } = await import('../../dist/sources/upstream-policy.js');
  const policy = new UpstreamPolicy({ SOURCE_PUBLIC_BASE_URLS: JSON.stringify([endpoint]) });
  requireValue(policy.approve(endpoint) === endpoint && new URL(endpoint).hostname.replace(/\.$/, '') !== 'api.openai.com',
    'COCKPIT_ENDPOINT_NOT_APPROVED');
  return policy;
}

async function readBlackBoxPreview(root) {
  const input = await readDocument(await readPrivate(root, 'cockpit-black-box.json', 4096));
  requireValue(input && Object.keys(input).length === 3 && Object.hasOwn(input, 'model') &&
    typeof input.baseUrl === 'string' && input.baseUrl.length <= 512 &&
    (input.model === null || modelId(input.model)) && typeof input.discovery === 'boolean' &&
    (input.model !== null || input.discovery), 'COCKPIT_BLACK_BOX_INPUT_INVALID');
  // Require a complete API base. WHATWG parsing must not repair ambiguous paths.
  const parts = /^https:\/\/([^/]+)(\/.*)?$/i.exec(input.baseUrl);
  requireValue(parts && !/[\s%\\?#@]/.test(input.baseUrl), 'COCKPIT_BLACK_BOX_URL_INVALID');
  const path = (parts[2] ?? '').replace(/\/$/, '');
  requireValue(!path.startsWith('//') && !path.includes('//') &&
    path.split('/').slice(1).every(segment => /^[A-Za-z0-9._~-]+$/.test(segment) &&
      segment !== '.' && segment !== '..') &&
    !/\/(?:models|responses|responses\/compact|chat\/completions)$/i.test(path),
    'COCKPIT_BLACK_BOX_URL_INVALID');
  const endpoint = new URL(input.baseUrl).href.replace(/\/$/, '');
  await policyFor(endpoint);
  const { discovery, model } = input;
  const { maxOutputTokens } = blackBoxLimits;
  return {
    status: 'OFFLINE_PREVIEW', execution: 'INTERACTIVE_APPROVAL_REQUIRED',
    endpoint, model, protocol: 'OPENAI_RESPONSES',
    discovery: discovery ? { method: 'GET', url: endpoint + '/models' } : null,
    inference: model === null ? null : {
      method: 'POST', url: endpoint + '/responses',
      directBodies: [false, true].map(stream => bodyFor(model, stream, { maxOutputTokens })),
      stages: ['DIRECT_JSON', 'DIRECT_SSE', 'GATEWAY_JSON', 'GATEWAY_SSE'],
    },
    proposedLimits: { ...blackBoxLimits, maxDiscoveryGets: Number(discovery), maxPosts: model === null ? 0 : 4 },
    supplierFacts: { deploymentVersion: 'UNKNOWN', providerOrigin: 'UNKNOWN', accountScope: 'UNKNOWN',
      billing: 'UNKNOWN', allowanceIndependence: 'NOT_VERIFIED', providerCostCeiling: 'NOT_VERIFIED' },
    commercialEligibility: 'NOT_VERIFIED',
  };
}

async function readConfiguration(root, now = Date.now()) {
  const input = await readDocument(await readPrivate(root, 'cockpit.json', 16384));
  const keys = ['endpoint', 'model', 'protocol', 'version', 'providerOrigin', 'scopeType', 'account', 'allowance',
    'authorizationRef', 'evidenceValidUntil', 'costControlRef', 'costUpperBound', 'costCeiling', 'providerEnforced'];
  requireValue(input && Object.keys(input).length === keys.length && keys.every(key => Object.hasOwn(input, key)) &&
    input.protocol === 'OPENAI_RESPONSES' && (input.version === null || scopeId(input.version)) &&
    scopeId(input.providerOrigin) && scopeId(input.account) && scopeId(input.allowance) &&
    modelId(input.model) &&
    ['ACCOUNT', 'ORGANIZATION', 'PROJECT', 'RESOURCE'].includes(input.scopeType) &&
    (input.scopeType !== 'ACCOUNT' || input.account === input.allowance) && alias(input.authorizationRef) &&
    alias(input.costControlRef) && input.costControlRef !== 'loopback-only' && typeof input.endpoint === 'string' &&
    input.endpoint.length <= 512 && !/\s/.test(input.endpoint), 'COCKPIT_SCOPE_NOT_VERIFIED');
  requireValue(input.providerEnforced === true && money(input.costUpperBound) && money(input.costCeiling) &&
    Number(input.costUpperBound) <= Number(input.costCeiling), 'COCKPIT_COST_BOUND_REQUIRED');
  const validUntil = Date.parse(input.evidenceValidUntil);
  requireValue(Number.isFinite(validUntil) && new Date(validUntil).toISOString() === input.evidenceValidUntil &&
    now + limits.maxDurationMs < validUntil, 'COCKPIT_EVIDENCE_EXPIRED');
  await policyFor(input.endpoint);
  const evidence = {};
  for (const name of evidenceFiles) {
    const bytes = await readFile(await readPrivate(root, 'cockpit-' + name + '.txt', 65536));
    requireValue(bytes.toString('utf8').trim(), 'COCKPIT_EVIDENCE_REQUIRED');
    evidence[name] = sha256(bytes);
  }
  return { ...input, evidence };
}

async function fingerprint() {
  return hash([await implementationDigest(), sha256(await readFile(join(__dirname, '../shop-tns-e2e-fixtures.cjs')))]);
}

async function verifyPlan(root, plan, digest, now = Date.now()) {
  requireValue(hash(plan) === digest && plan.purpose === purpose, 'COCKPIT_PLAN_CHANGED');
  requireValue(Date.parse(plan.validFrom) <= now && now < Date.parse(plan.validUntil), 'COCKPIT_PLAN_EXPIRED');
  requireValue(hash(await readConfiguration(root, now)) === hash(plan.upstream) &&
    await fingerprint() === plan.implementationSha256, 'COCKPIT_EXECUTION_CONFIGURATION_CHANGED');
}

async function authorize(root, plan, signal, input, output) {
  const digest = hash(plan);
  const expiresAt = await confirmDigest(plan, digest, 'COCKPIT', signal, input, output);
  await verifyPlan(root, plan, digest);
  signal.throwIfAborted();
  requireValue(Date.now() < expiresAt, 'COCKPIT_CONFIRMATION_EXPIRED');
  await consumeAuthorization(join(root, 'ledger'), plan.upstream.authorizationRef, plan.runId, digest, plan.validUntil);
  signal.throwIfAborted();
  requireValue(Date.now() < expiresAt, 'COCKPIT_CONFIRMATION_EXPIRED');
  const deadline = Math.min(Date.now() + limits.maxDurationMs, Date.parse(plan.validUntil));
  const runSignal = AbortSignal.any([signal, AbortSignal.timeout(Math.max(0, deadline - Date.now()))]);
  const verify = async () => {
    runSignal.throwIfAborted();
    await verifyPlan(root, plan, digest);
    runSignal.throwIfAborted();
  };
  const approval = Object.freeze({ digest });
  approvals.set(approval, { plan, phase: 'approved', deadline, signal: runSignal, verify });
  return approval;
}

function advance(approval, plan, phase, nextPhase) {
  const run = approvals.get(approval);
  requireValue(run?.plan === plan && run.phase === phase, 'COCKPIT_EXECUTION_AUTHORITY_REQUIRED');
  run.phase = nextPhase;
  return run;
}

async function installGateway(h, after, technical = false, nativeAgent = false) {
  const { authoritySha256 } = require('./runner.cjs');
  const { startSmokeGateway } = await import('../../dist/gateway/smoke-application.js');
  const { SourceCredentials } = await import('../../dist/sources/credentials.js');
  const baseline = await readFile(join(__dirname, 'authority-v1.sql'));
  requireValue(sha256(baseline) === authoritySha256, 'COCKPIT_AUTHORITY_CHECKSUM');
  await h.owner.query(baseline.toString('utf8'));
  await h.owner.query(await readFile(join(__dirname, technical ? 'authority-black-box-v1.sql' : 'authority-cockpit-v1.sql'), 'utf8'));
  if (nativeAgent) await h.owner.query(await readFile(join(__dirname, 'authority-native-agent-v1.sql'), 'utf8'));
  const acl = (await h.owner.query(`SELECT
    NOT has_schema_privilege('gateway_runtime','gateway_smoke','USAGE')
    AND NOT has_schema_privilege('commerce_fixture','gateway_smoke','USAGE')
    AND NOT has_schema_privilege('b3_runtime','public','USAGE')
    AND NOT has_table_privilege('b3_runtime','gateway_smoke.runs','SELECT,INSERT,UPDATE,DELETE')
    AND NOT has_function_privilege('b3_runtime','gateway_smoke.claim_bound_slot(uuid,uuid,uuid,uuid,text,text)','EXECUTE')
    AND CASE WHEN $1 THEN
      NOT has_function_privilege('b3_runtime',to_regprocedure('gateway_smoke.record_bound_slot(uuid,uuid,uuid,uuid,uuid,text,text,smallint,smallint,integer,text,bigint,bigint,bigint,text)'),'EXECUTE')
      AND NOT has_table_privilege('b3_runtime',to_regclass('gateway_smoke.supplier_observations'),'SELECT,INSERT,UPDATE,DELETE')
    ELSE NOT has_function_privilege('b3_runtime',to_regprocedure('gateway_smoke.admit_bound_slot(uuid,uuid,uuid,uuid,uuid,uuid,smallint,text,text)'),'EXECUTE') END
    AND NOT has_function_privilege('b3_operator','gateway_smoke.claim(uuid,uuid,uuid,uuid,text,text)','EXECUTE') AS ok`,[technical])).rows[0];
  requireValue(acl.ok, 'COCKPIT_RUNTIME_PRIVILEGES');
  async function roleUrl(role) {
    const password = randomBytes(24).toString('hex');
    await h.owner.query(`ALTER ROLE ${role} LOGIN PASSWORD '${password}'`);
    const url = new URL(h.db.url);
    url.username = role;
    url.password = password;
    return url.href;
  }
  function connectRole(connectionString) {
    const pool = new Pool({ connectionString, statement_timeout: 3000, connectionTimeoutMillis: 2500 });
    pool.on('error', () => {});
    return pool;
  }
  const runtimeUrl = await roleUrl('b3_runtime'), operatorUrl = await roleUrl('b3_operator');
  let runtime = connectRole(runtimeUrl), operator = connectRole(operatorUrl);
  async function closeRoles() {
    const pools = [runtime, operator];
    runtime = operator = undefined;
    await Promise.all(pools.map(pool => pool?.end()));
  }
  after(closeRoles);
  const credentials = new SourceCredentials();
  const authSecret = process.env.API_KEY_HASH_SECRET;
  let app, baseUrl, readOnly;
  const closeGateway = async () => { const current = app; app = undefined; await current?.close(); };
  after(closeGateway);
  return ({ binding, workloads, credential, key, signal }) => {
    return {
      binding, workloads, technical, upstream: { bearer: credential }, identity: { raw: key }, close: closeGateway,
      db: { async restart() {
        await h.closeSetup();
        await closeRoles();
        await h.db.restart();
        runtime = connectRole(runtimeUrl);
        operator = connectRole(operatorUrl);
      } },
      async start(evidenceOnly = false) {
        readOnly = evidenceOnly;
        app = await startSmokeGateway({ authUrl: h.connectUrl('gateway_runtime'), authSecret,
          pool: runtime, binding, credentials, readOnly });
        baseUrl = await app.getUrl();
          return baseUrl;
      },
      request(path, { body, signal: requestSignal, rawKey = key } = {}) {
        const cancellation = [AbortSignal.timeout(technical && body ? blackBoxLimits.requestTimeoutMs : 15000)];
        if (requestSignal) cancellation.push(requestSignal);
        if (!readOnly) cancellation.push(signal);
        return fetch(baseUrl + path, { method: body ? 'POST' : 'GET', redirect: 'error',
          headers: { Authorization: 'Bearer ' + rawKey, ...(body && { 'Content-Type': 'application/json' }) },
          body: body && JSON.stringify(body), signal: AbortSignal.any(cancellation) });
      },
      closeGateway,
      revoke: () => operator.query('SELECT gateway_smoke.revoke($1)', [binding.runId]),
      evidence: async () => (await operator.query(technical ? 'SELECT gateway_smoke.black_box_snapshot($1) AS entry' : 'SELECT gateway_smoke.cockpit_snapshot($1) AS entry', [binding.runId]))
        .rows.map(row => row.entry),
    };
  };
}

async function prepareGateway(config, credential, after) {
  const { smokeDigest } = await import('../../dist/gateway/smoke-execution.js');
  const h = await setup({ after }, { cockpit: { ...config, credential } });
  const pack = await h.buy('COCKPIT', undefined, 1200);
  const facts = (await h.owner.query(`SELECT
    id AS "allocationId",customer_id AS "customerId",initial_key_id AS "keyId",entitlement_id AS "entitlementId",
    allowance_id AS "allowanceId",plan_version_id AS "planVersionId",source_id AS "sourceId",
    credential_revision_id AS "revisionId" FROM public.commerce_fulfillments WHERE id=$1`,
  [pack.fulfillment.allocationId])).rows[0];
  requireValue(facts?.keyId === pack.fulfillment.keyId, 'COCKPIT_FULFILLMENT_BINDING');
  const bindHttp = await installGateway(h, after);
  const directBodies = [false, true].map(stream => bodyFor(config.model, stream, limits));
  const workloads = directBodies.map(body => Object.freeze({ ...body, model: pack.offer.modelName }));
  const implementationSha256 = await fingerprint();
  const now = Date.now();
  // Leave enough evidence validity to recheck it through the final POST.
  const validUntil = Math.min(now + 600000, Date.parse(config.evidenceValidUntil) - limits.maxDurationMs - 1);
  requireValue(validUntil > now + limits.maxDurationMs, 'COCKPIT_EVIDENCE_EXPIRED');
  const plan = {
    purpose, runId: randomUUID(), upstream: config, ...facts, syntheticPayment: true,
    validFrom: new Date(now).toISOString(), validUntil: new Date(validUntil).toISOString(),
    limits, directLimits, requestTimeoutMs, implementationSha256, directBodies, gatewayBodies: workloads,
    gatewayBodyDigests: workloads.map(smokeDigest), discovery: 'NONE',
    stageOrder: ['DIRECT_JSON', 'DIRECT_SSE', 'GATEWAY_JSON', 'GATEWAY_SSE'],
  };
  async function arm(approval) {
    const { deadline, verify, signal } = advance(approval, plan, 'direct-completed', 'gateway-started');
    const { digest } = approval;
    await verify();
    const inserted = await h.owner.query(`INSERT INTO gateway_smoke.runs(run_id,approval_ref,plan_sha256,mode,client_id,api_key_id,
      source_id,credential_revision_id,adapter_id,adapter_version,scope_alias,base_url,public_model,upstream_model,
      credential,nonce,auth_tag,key_version,json_sha256,sse_sha256,output_cap,max_attempt_ms,cost_upper_bound,currency,
      cost_control_ref,valid_from,valid_until,allocation_id,entitlement_id,allowance_id,plan_version_id,
      allowance_scope,allowance_account,allowance_resource)
      SELECT $1,$2,$3,'COCKPIT',$4,$5,s.id,$6,'cockpit-responses','1','cockpit',s.base_url,$7,$8,
        s.credential,s.nonce,s.auth_tag,s.key_version,$9,$10,$11,$12,$13,'USD',$14,$15,$16,$17,$18,$19,$20,$21,$22,$23
      FROM public.sources s JOIN public.source_readiness sr ON sr.source_id=s.id AND sr.credential_revision_id=$6
      WHERE s.id=$24 AND s.base_url=$25`,
    [plan.runId, config.authorizationRef, digest, facts.customerId, facts.keyId, facts.revisionId, workloads[0].model,
      config.model, ...plan.gatewayBodyDigests, limits.maxOutputTokens, requestTimeoutMs, config.costUpperBound,
      config.costControlRef, plan.validFrom, new Date(deadline), facts.allocationId, facts.entitlementId, facts.allowanceId,
      facts.planVersionId, config.scopeType, config.account, config.allowance, facts.sourceId, config.endpoint]);
    requireValue(inserted.rowCount === 1, 'COCKPIT_SOURCE_REVISION_CHANGED');
    const binding = { runId: plan.runId, sourceId: facts.sourceId, revisionId: facts.revisionId, baseUrl: config.endpoint,
      planDigest: digest, cockpit: Object.freeze({
        publicModel: workloads[0].model, upstreamModel: config.model, workloads: Object.freeze(workloads), verify,
      }) };
    return bindHttp({ binding, workloads, credential, key: pack.key, signal });
  }
  return { plan, arm, direct: (approval, report) => runDirect(plan, credential, approval, report),
    owner: h.owner, ordinaryRequest: (path, body) =>
    h.request(h.ordinaryUrl, body ? 'POST' : 'GET', path, pack.key, body) };
}

async function runDirect(plan, credential, approval, report) {
  const run = advance(approval, plan, 'approved', 'direct-started');
  const { deadline, signal, verify } = run;
  const directDeadline = Math.min(deadline, Date.now() + directLimits.maxDurationMs);
  const directSignal = AbortSignal.any([signal, AbortSignal.timeout(Math.max(0, directDeadline - Date.now()))]);
  const policy = await policyFor(plan.upstream.endpoint);
  const budget = createBudget(directLimits);
  try {
    for (const [index, workload] of WORKLOADS.entries()) {
      await verify();
      const { correlation, ...attempt } = await attemptDirect({
        policy, base: plan.upstream.endpoint, plan: { requestTimeoutMs, maxInputBytes: 64 },
        model: plan.upstream.model, workload, approvedBody: plan.directBodies[index],
        deliveryEvidence: true, protocolDiagnostics: true,
        key: randomBytes(32), budget, parentSignal: signal, runSignal: directSignal, runDeadline: directDeadline,
        releaseTerminal: () => {}, credential,
      });
      report.direct.push(attempt);
      if (attempt.outcome !== 'completed' || !attempt.modelMatched || !attempt.semanticMatch || attempt.usage.state !== 'valid') return false;
      attempt.responseText = 'SHOP_TNS_TEST_OK';
    }
    run.phase = 'direct-completed';
    return true;
  } finally { budget.stop(); }
}

async function main(command, args) {
  if (command === 'cockpit-black-box-execute') return require('./black-box.cjs').main(args);
  requireValue(!args.length && ['cockpit-preflight', 'cockpit-execute', 'cockpit-black-box-preview'].includes(command), 'COCKPIT_COMMAND');
  if (command === 'cockpit-execute') requireTerminal();
  const root = protect('Verify');
  if (command === 'cockpit-black-box-preview') {
    console.log(JSON.stringify(await readBlackBoxPreview(root), null, 2));
    return 0;
  }
  const config = await readConfiguration(root);
  if (command === 'cockpit-preflight') {
    console.log(JSON.stringify({ status: 'OFFLINE_INPUTS_PRESENT', purpose, endpoint: config.endpoint, model: config.model }));
    return 0;
  }
  const credential = process.env.TEST_COCKPIT_API_KEY;
  delete process.env.TEST_COCKPIT_API_KEY;
  requireValue(typeof credential === 'string' && credential.length <= 8192 &&
    /^[!-~]+$/.test(credential), 'COCKPIT_CREDENTIAL_REQUIRED');
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const cleanups = [], cwd = process.cwd();
  try {
    // Isolate Nest dotenv loading from the working repository.
    requireValue(!await lstat(join(root, '.env')).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    }), 'COCKPIT_ENV_FILE_PRESENT');
    process.chdir(root);
    const { plan, arm, direct } = await prepareGateway(config, credential, close => cleanups.push(close));
    const approval = await authorize(root, plan, controller.signal);
    const planSha256 = approval.digest;
    const report = { mode: 'COCKPIT', plan, planSha256, syntheticPayment: true,
      commercialAuthorization: 'NOT_VERIFIED', providerUsage: 'NOT_VERIFIED', direct: [], verdict: 'FAIL' };
    try {
      if (await direct(approval, report)) {
        const gateway = await arm(approval);
        report.gateway = await require('./runner.cjs').runCockpit(gateway);
        report.verdict = report.gateway.verdict;
      }
    } finally {
      const out = await open(join(root, 'cockpit-report-' + plan.runId + '.json'), 'wx', 0o600);
      try { await out.writeFile(JSON.stringify(report, null, 2) + '\n'); await out.sync(); }
      finally { await out.close(); }
      console.log(JSON.stringify({ runId: plan.runId, planSha256, verdict: report.verdict,
        directAttempts: report.direct.length, gatewayExecutions: report.gateway?.executionSnapshot.length ?? 0 }));
    }
    return report.verdict === 'PASS' ? 0 : 1;
  } finally {
    try {
      const errors = [];
      for (const close of cleanups.reverse()) {
        try { await close(); } catch (error) { errors.push(error); }
      }
      if (errors.length) throw new Error('COCKPIT_CLEANUP_FAILED');
    } finally {
      process.chdir(cwd);
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
    }
  }
}

module.exports = { main, readBlackBoxPreview, readConfiguration, verifyPlan, prepareGateway, authorize,
  installGateway, fingerprint, policyFor, readPrivate, modelId, blackBoxLimits };
