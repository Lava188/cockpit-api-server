const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtemp, rm, stat, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { PassThrough } = require('node:stream');
const { spawnSync } = require('node:child_process');
const { hash } = require('./upstream-direct/execution-plan.cjs');
const blackBox = require('./upstream-gateway/black-box.cjs');

const config = {
  endpoint: 'https://cockpit.example.test/v1', model: 'fixture-model',
  evidenceValidUntil: new Date(Date.now() + 1800000).toISOString(),
};

async function blackBoxFiles(t, { discovery = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'tns-black-box-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const setModel = (model, baseUrl = config.endpoint) => writeFile(join(root, 'cockpit-black-box.json'),
    JSON.stringify({ baseUrl, model, discovery }));
  const setAuthorization = (authorizationRef, acceptUnknownCost = true) => writeFile(join(root, 'cockpit-black-box-authorization.json'),
    JSON.stringify({ authorizationRef, validUntil: config.evidenceValidUntil, maxGets: Number(discovery), maxPosts: 4, acceptUnknownCost }));
  await setModel(discovery ? null : config.model);
  await setAuthorization('box-authority');
  await writeFile(join(root, 'cockpit-black-box-permission.txt'), 'Synthetic authorization for this test scope');
  return { root, setModel, setAuthorization };
}

function confirmBox(root, plan, credential, verify, { isTTY = true, afterPrompt, answer } = {}) {
  const input = new PassThrough(), output = new PassThrough();
  input.isTTY = output.isTTY = isTTY;
  output.once('data', data => {
    assert.ok(!data.toString().includes(credential));
    setImmediate(async () => {
      await afterPrompt?.();
      input.end((answer ?? 'APPROVE ' + hash(plan)) + '\n');
    });
  });
  return blackBox.approve(root, plan, credential, new AbortController().signal, input, output, verify);
}

test('Black-box discovery is an independently approved, single GET bound to credential and explicit model selection', async t => {
  const denied = spawnSync(process.execPath, [join(__dirname, 'upstream-gateway/runner.cjs'), 'cockpit-black-box-execute', 'discover'],
    { encoding: 'utf8', windowsHide: true, env: { ...process.env, TEST_UPSTREAM_EXECUTION: 'OPERATOR_APPROVED' } });
  assert.equal(denied.status, 1);
  assert.match(denied.stderr, /INTERACTIVE_TERMINAL_REQUIRED/);
  const { root, setModel, setAuthorization } = await blackBoxFiles(t, { discovery: true });
  const credential = 'synthetic-black-box-discovery-credential', hits = [];
  let discoveryStatus = 200;
  const { UpstreamPolicy } = await import('../dist/sources/upstream-policy.js');
  t.mock.method(UpstreamPolicy.prototype, 'discoverModels', async (endpoint, raw, _signal, observe) => {
    hits.push(endpoint);
    assert.equal(raw, credential);
    observe({ status: discoveryStatus, requestId: null });
    if (discoveryStatus !== 200) return new Response('synthetic private response', { status: discoveryStatus });
    return Response.json({ object: 'list', data: [{ id: config.model, secret: credential }, { id: credential }, { id: 'model@alias' }] });
  });
  t.mock.method(UpstreamPolicy.prototype, 'request', () => assert.fail('Discovery must not POST'));
  const fake = { publicModel: 'local-model' };
  await assert.rejects(blackBox.makePlan(root, 'infer', credential, fake), /BLACK_BOX_PHASE_SCOPE/);
  await setAuthorization('box-authority', false);
  await assert.rejects(blackBox.makePlan(root, 'discover', credential), /BLACK_BOX_AUTHORIZATION_INVALID/);
  await setAuthorization('box-authority');
  const plan = await blackBox.makePlan(root, 'discover', credential);
  assert.deepEqual(plan.requests, [{ method: 'GET', url: config.endpoint + '/models' }]);
  assert.equal(plan.limits.maxPosts, 0);
  await assert.rejects(confirmBox(root, plan, credential, undefined, { isTTY: false }), /INTERACTIVE_TERMINAL_REQUIRED/);
  await assert.rejects(confirmBox(root, plan, credential, undefined, { answer: 'no' }), /CONFIRMATION_DENIED/);
  await assert.rejects(confirmBox(root, plan, credential + '-changed'), /BLACK_BOX_CONFIGURATION_CHANGED/);
  await assert.rejects(confirmBox(root, plan, credential, undefined, {
    afterPrompt: () => setModel(null, config.endpoint + '/alternate'),
  }), /BLACK_BOX_CONFIGURATION_CHANGED/);
  await setModel(null);
  const changed = { ...plan, requests: [] };
  await assert.rejects(confirmBox(root, changed, credential), /BLACK_BOX_PLAN_CHANGED_OR_EXPIRED/);
  const expired = await blackBox.makePlan(root, 'discover', credential, null, Date.now() - 700000);
  await assert.rejects(confirmBox(root, expired, credential), /CONFIRMATION_EXPIRED/);
  assert.equal(hits.length, 0);
  const receiptToken = await confirmBox(root, plan, credential);
  const { result } = await blackBox.discover(root, receiptToken);
  assert.deepEqual(result.models, [config.model]);
  assert.equal(result.unsupportedModelIds, 1);
  await assert.rejects(blackBox.discover(root, receiptToken), /BLACK_BOX_AUTHORITY_REQUIRED/);
  await assert.rejects(confirmBox(root, await blackBox.makePlan(root, 'discover', credential), credential), /AUTHORIZATION_CONSUMED/);
  assert.deepEqual(hits, [config.endpoint]);
  await setModel('unobserved-model');
  await assert.rejects(blackBox.makePlan(root, 'infer', credential, fake), /BLACK_BOX_MODEL_NOT_DISCOVERED/);
  await setModel(config.model);
  await assert.rejects(blackBox.makePlan(root, 'infer', credential + '-changed', fake), /BLACK_BOX_DISCOVERY_BINDING/);
  const inference = await blackBox.makePlan(root, 'infer', credential, fake);
  assert.ok(inference.discoveryReceipt);
  assert.equal(inference.limits.maxDiscoveryGets, 0);
  assert.equal(inference.scope.maxGets, 1);

  discoveryStatus = 404;
  await setModel(null);
  await setAuthorization('box-no-model-route');
  const unsupported = await blackBox.makePlan(root, 'discover', credential);
  const unsupportedToken = await confirmBox(root, unsupported, credential);
  const unsupportedReceipt = await blackBox.discover(root, unsupportedToken);
  assert.equal(unsupportedReceipt.result.classification, 'UNSUPPORTED');
  assert.equal(unsupportedReceipt.result.httpStatus, 404);
  assert.doesNotMatch(JSON.stringify(unsupportedReceipt), /private response/);
  await setModel(config.model);
  assert.ok((await blackBox.makePlan(root, 'infer', credential, fake)).discoveryReceipt);
  assert.deepEqual(hits, [config.endpoint, config.endpoint]);
});

test('Black-box discovery accepts a model list above 256 KiB and binds its receipt to inference', async t => {
  const { root, setModel } = await blackBoxFiles(t, { discovery: true });
  const credential = 'synthetic-black-box-large-list';
  const modelIds = Array.from({ length: 5000 }, (_, index) => `fixture-${String(index).padStart(5, '0')}-${'a'.repeat(50)}`);
  const body = JSON.stringify({ object: 'list', data: modelIds.map(id => ({ id, description: 'mô hình' })) });
  const bytes = Buffer.byteLength(body);
  assert.ok(bytes > 262144 && bytes < 4194304);
  const { UpstreamPolicy } = await import('../dist/sources/upstream-policy.js');
  const get = t.mock.method(UpstreamPolicy.prototype, 'discoverModels', async (_base, _key, _signal, observe) => {
    observe({ status: 200, declaredContentLength: bytes });
    return new Response(body, { headers: { 'Content-Type': 'application/json' } });
  });
  const plan = await blackBox.makePlan(root, 'discover', credential);
  assert.equal(plan.limits.maxDiscoveryResponseBytes, 4194304);
  assert.equal(plan.limits.maxInferenceResponseBytes, 2097152);
  const oldLimits = { ...plan.limits, maxDiscoveryResponseBytes: 262144 };
  assert.notEqual(hash(plan), hash({ ...plan, limits: oldLimits }));
  const { result } = await blackBox.discover(root, await confirmBox(root, plan, credential));
  assert.deepEqual(result, { classification: 'COMPLETED', httpStatus: 200, models: modelIds, unsupportedModelIds: 0,
    attempts: 1, requestFlushed: true, responseSizeLimitBytes: 4194304, declaredContentLength: bytes,
    observedResponseBytes: bytes });
  assert.ok((await stat(join(root, 'black-box-discovery-box-authority.json'))).size > 262144);
  await setModel(modelIds[0]);
  const inference = await blackBox.makePlan(root, 'infer', credential, { publicModel: 'local-model' });
  assert.ok(inference.discoveryReceipt);
  assert.equal(get.mock.callCount(), 1);
});

test('Black-box discovery cancels at the first chunk above 4 MiB and consumes authorization', async t => {
  const { root } = await blackBoxFiles(t, { discovery: true });
  const credential = 'synthetic-black-box-oversized';
  const chunk = new Uint8Array(65536).fill(32);
  let pulled = 0;
  let cancelled = false;
  const { UpstreamPolicy } = await import('../dist/sources/upstream-policy.js');
  const get = t.mock.method(UpstreamPolicy.prototype, 'discoverModels', async (_base, _key, _signal, observe) => {
    observe({ status: 200 });
    return new Response(new ReadableStream({
      pull(controller) {
        pulled++;
        controller.enqueue(pulled <= 64 ? chunk : Uint8Array.of(32));
      },
      cancel() { cancelled = true; },
    }, { highWaterMark: 0 }), { headers: { 'Content-Type': 'application/json' } });
  });
  const plan = await blackBox.makePlan(root, 'discover', credential);
  const token = await confirmBox(root, plan, credential);
  const { result } = await blackBox.discover(root, token);
  assert.deepEqual(result, { classification: 'RESPONSE_SIZE_LIMIT', httpStatus: 200, models: [], unsupportedModelIds: 0,
    attempts: 1, requestFlushed: true, responseSizeLimitBytes: 4194304, declaredContentLength: null,
    observedResponseBytes: 4194305 });
  assert.equal(pulled, 65);
  assert.equal(cancelled, true);
  await assert.rejects(blackBox.discover(root, token), /BLACK_BOX_AUTHORITY_REQUIRED/);
  const replay = await blackBox.makePlan(root, 'discover', credential);
  await assert.rejects(confirmBox(root, replay, credential), /AUTHORIZATION_CONSUMED/);
  assert.equal(get.mock.callCount(), 1);
});

test('Black-box technical allocation sends at most four sequential POSTs and survives Usage readback', async t => {
  const { root, setAuthorization } = await blackBoxFiles(t);
  const credential = 'synthetic-black-box-inference-credential', posts = [];
  const { UpstreamPolicy } = await import('../dist/sources/upstream-policy.js');
  const { ApiKeysRepository } = await import('../dist/api-keys/api-keys.module.js');
  const { ConfigService } = await import('@nestjs/config');
  let reportOutputCap = 12;
  let rejectOutputCap = false;
  t.mock.method(UpstreamPolicy.prototype, 'discoverModels', () => assert.fail('Known model must not discover'));
  t.mock.method(UpstreamPolicy.prototype, 'request', async (endpoint, raw, _signal, body, deadline, observe) => {
    assert.equal(raw, credential);
    assert.equal(endpoint, config.endpoint);
    assert.equal(body.model, config.model);
    assert.equal(body.max_output_tokens, 256);
    assert.ok(Buffer.byteLength(JSON.stringify(body)) < 1024);
    assert.ok(deadline > Date.now() && deadline - Date.now() <= 45000);
    posts.push(body);
    if (rejectOutputCap) {
      observe?.({ status: 400, requestId: null });
      return Response.json({ status: 'failed', error: { param: 'max_output_tokens' },
        usage: { input_tokens: 999, output_tokens: 999 } }, { status: 400 });
    }
    observe?.({ status: 200, requestId: null });
    const value = { status: 'completed', id: 'resp_black_box_fixture', object: 'response', model: body.model,
      max_output_tokens: reportOutputCap, output: [{ type: 'message', role: 'assistant',
        content: [{ type: 'output_text', text: 'SHOP_TNS_TEST_OK' }] }],
      ...(body.stream ? {} : { usage: { input_tokens: 7, output_tokens: 5, total_tokens: 12 } }),
    };
    if (!body.stream) return Response.json(value);
    return new Response('data: ' + JSON.stringify({ type: 'response.output_text.delta', delta: 'SHOP_TNS_TEST_OK' }) +
      '\n\ndata: ' + JSON.stringify({ type: 'response.completed', response: value }) + '\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const cleanup = [];
  t.after(async () => { for (const close of cleanup.reverse()) await close(); });
  const allocation = await blackBox.prepareAllocation({ endpoint: config.endpoint, model: config.model }, credential,
    close => cleanup.push(close));
  const { owner, facts } = allocation;
  await assert.rejects(allocation.arm({}), /BLACK_BOX_AUTHORITY_REQUIRED/);
  const counts = (await owner.query(`SELECT
    (SELECT count(*)::int FROM public.commerce_orders) orders,
    (SELECT count(*)::int FROM public.commerce_payment_facts) payments,
    (SELECT count(*)::int FROM public.source_allowance_units) allowances,
    (SELECT count(*)::int FROM public.source_identity_bindings) identities`)).rows[0];
  assert.deepEqual(counts, { orders: 0, payments: 0, allowances: 0, identities: 0 });
  assert.equal((await allocation.ordinaryRequest('/v1/models')).status, 503);
  assert.equal((await allocation.ordinaryRequest('/v1/responses', {})).status, 503);

  const authorizeInference = async (ref, target = allocation) => {
    await setAuthorization(ref);
    const plan = await blackBox.makePlan(root, 'infer', credential, facts);
    assert.equal(plan.scope.acceptUnknownCost, true);
    assert.equal(plan.supplierFacts.billing, 'UNKNOWN');
    assert.equal(plan.commercialEligibility, 'NOT_VERIFIED');
    return { plan, token: await confirmBox(root, plan, credential, target.verify) };
  };
  const initial = await authorizeInference('direct-mismatch');
  const failed = { direct: [], verdict: 'FAIL' };
  await blackBox.infer(initial.token, allocation, failed);
  assert.equal(failed.direct[0].protocol.failureAt, 'OUTPUT_CAP_MISMATCH');
  assert.equal(posts.length, 1);
  assert.equal(failed.gateway, undefined);
  assert.equal((await owner.query('SELECT count(*)::int AS n FROM gateway_smoke.runs')).rows[0].n, 0);
  await assert.rejects(blackBox.infer(initial.token, allocation, failed), /BLACK_BOX_AUTHORITY_REQUIRED/);

  rejectOutputCap = true;
  const rejected = await authorizeInference('cap-rejected');
  const rejection = { direct: [], verdict: 'FAIL' };
  await blackBox.infer(rejected.token, allocation, rejection);
  assert.equal(rejection.direct[0].protocol.failureAt, 'OUTPUT_CAP_REJECTED');
  assert.equal(rejection.direct[0].usage.inputTokens, null);
  assert.equal(rejection.gateway, undefined);
  rejectOutputCap = false;
  assert.equal(posts.length, 2);

  const stale = await authorizeInference('revision-mismatch');
  const { rows: [revision] } = await owner.query('INSERT INTO source_credential_revisions(source_id) VALUES($1) RETURNING id', [facts.sourceId]);
  await owner.query('UPDATE source_readiness SET credential_revision_id=$1 WHERE source_id=$2', [revision.id, facts.sourceId]);
  await assert.rejects(blackBox.infer(stale.token, allocation, { direct: [] }), /BLACK_BOX_SOURCE_REVISION_CHANGED/);
  assert.equal(posts.length, 2);
  await owner.query('UPDATE source_readiness SET credential_revision_id=$1 WHERE source_id=$2', [facts.revisionId, facts.sourceId]);

  reportOutputCap = 256;
  const guarded = { ...allocation, async arm(run) {
    const h = await allocation.arm(run);
    await h.start();
    try {
      const expect = async (status, options = {}) => {
        const response = await h.request('/v1/responses', { body: h.workloads[0], ...options });
        assert.equal(response.status, status, await response.text());
      };
      await expect(401, { rawKey: credential });
      await expect(400, { body: { ...h.workloads[0], max_output_tokens: 255 } });
      await expect(413, { body: { ...h.workloads[0], input: 'x'.repeat(2048) } });
      await expect(400, { body: { ...h.workloads[0], model: 'wrong-model' } });
      await expect(403, { body: h.workloads[1] });
      const keys = new ApiKeysRepository({ pool: owner }, new ConfigService(process.env));
      const connection = await owner.connect();
      try {
        const expired = await keys.create(connection, facts.customerId, new Date(Date.now() - 1000));
        await expect(401, { rawKey: expired.raw });
        const other = await keys.create(connection, facts.customerId);
        await expect(403, { rawKey: other.raw });
        await connection.query('UPDATE api_keys SET revoked_at=now() WHERE id=$1', [other.id]);
        await expect(401, { rawKey: other.raw });
      } finally { connection.release(); }
      assert.equal(posts.length, 2);
    } finally { await h.closeGateway(); }
    return h;
  } };
  posts.length = 0;
  const active = await authorizeInference('successful-inference', guarded);
  const report = { direct: [], verdict: 'FAIL' };
  await blackBox.infer(active.token, guarded, report);
  assert.deepEqual(posts, [...active.plan.requests.slice(0, 2), ...active.plan.requests.slice(0, 2)].map(request => request.body));
  assert.equal(report.verdict, 'PARTIAL', JSON.stringify(report));
  assert.equal(report.gateway.readbackAfterRestart, true);
  assert.doesNotMatch(JSON.stringify(report), /synthetic-black-box-inference-credential/);
  for (const [i, usage] of report.gateway.executionSnapshot.entries()) {
    assert.deepEqual([usage.customer_id, usage.key_id, usage.entitlement_id, usage.allocation_id, usage.source_id,
      usage.credential_revision_id, usage.requested_model, usage.reported_model, usage.protocol],
    [facts.customerId, facts.keyId, facts.entitlementId, facts.allocationId, facts.sourceId,
      facts.revisionId, config.model, config.model, i ? 'SSE' : 'JSON']);
    assert.deepEqual([usage.usage_state, usage.total_tokens], i ? ['missing', null] : ['valid', '12']);
    assert.ok(usage.intent_at && usage.finalized_at && Number.isInteger(usage.duration_ms));
    assert.equal(usage.request_flushed, true);
  }
});
