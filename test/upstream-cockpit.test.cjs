const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { PassThrough } = require('node:stream');
const { randomUUID } = require('node:crypto');
const { readBlackBoxPreview, readConfiguration, verifyPlan, prepareGateway, authorize } = require('./upstream-gateway/cockpit.cjs');
const { confirmDigest, hash } = require('./upstream-direct/execution-plan.cjs');
const { consumeAuthorization } = require('./upstream-direct/authorization.cjs');
const { attemptDirect } = require('./upstream-direct/runner.cjs');
const { createBudget } = require('./upstream-harness/controls.cjs');
const { runCockpit } = require('./upstream-gateway/runner.cjs');
const { spawnSync } = require('node:child_process');

const config = {
  endpoint: 'https://cockpit.example.test/v1', model: 'fixture-model', protocol: 'OPENAI_RESPONSES',
  version: null, providerOrigin: 'fixture-provider', scopeType: 'PROJECT', account: 'fixture-account',
  allowance: 'fixture-allowance', authorizationRef: 'fixture-approval',
  evidenceValidUntil: new Date(Date.now() + 1800000).toISOString(),
  costControlRef: 'fixture-bound', costUpperBound: '0.01', costCeiling: '0.02', providerEnforced: true,
};

async function evidenceStore(t) {
  const root = await mkdtemp(join(tmpdir(), 'tns-cockpit-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'cockpit.json'), JSON.stringify(config));
  return { root, async addEvidence() {
    for (const name of ['endpoint', 'authorization', 'allowance', 'cost'])
      await writeFile(join(root, 'cockpit-' + name + '.txt'), 'Synthetic evidence for ' + name);
  } };
}

test('Cockpit black-box preview binds the exact API prefix and remains offline and unapproved', async t => {
  const { root } = await evidenceStore(t);
  const { UpstreamPolicy } = await import('../dist/sources/upstream-policy.js');
  const forbidden = () => assert.fail('Preview must not resolve DNS or send an HTTP request');
  t.mock.method(UpstreamPolicy.prototype, 'destination', forbidden);
  t.mock.method(UpstreamPolicy.prototype, 'request', forbidden);
  const save = (baseUrl, model = config.model, discovery = false) =>
    writeFile(join(root, 'cockpit-black-box.json'), JSON.stringify({ baseUrl, model, discovery }));
  await save('https://COCKPIT.example.test/supplier/v1/', config.model, true);
  const plan = await readBlackBoxPreview(root);
  assert.equal(plan.execution, 'INTERACTIVE_APPROVAL_REQUIRED');
  assert.equal(plan.endpoint, 'https://cockpit.example.test/supplier/v1');
  assert.equal(plan.discovery.url, plan.endpoint + '/models');
  assert.equal(plan.inference.url, plan.endpoint + '/responses');
  assert.deepEqual(plan.inference.directBodies.map(body => [body.model, body.stream, body.max_output_tokens]),
    [[config.model, false, 256], [config.model, true, 256]]);
  assert.equal(plan.supplierFacts.allowanceIndependence, 'NOT_VERIFIED');
  assert.equal(plan.commercialEligibility, 'NOT_VERIFIED');
  await save('https://cockpit.example.test/', null, true);
  const discovery = await readBlackBoxPreview(root);
  assert.equal(discovery.discovery.url, 'https://cockpit.example.test/models');
  assert.equal(discovery.inference, null);
  assert.equal(discovery.proposedLimits.maxPosts, 0);
  for (const endpoint of [
    'http://cockpit.example.test/v1', 'https://user@cockpit.example.test/v1',
    'https://cockpit.example.test/v1?key=placeholder', 'https://cockpit.example.test/v1#',
    'https://cockpit.example.test/a/../v1', 'https://cockpit.example.test/a/%2e/v1',
    'https://cockpit.example.test/v1//', 'https://cockpit.example.test/v1/responses',
    'https://cockpit.example.test/v1/models', 'https://127.0.0.1/v1', 'https://api.openai.com/v1',
  ]) {
    await save(endpoint);
    await assert.rejects(readBlackBoxPreview(root), /COCKPIT_|Unsafe upstream destination/);
  }
  await save(config.endpoint, null);
  await assert.rejects(readBlackBoxPreview(root), /COCKPIT_BLACK_BOX_INPUT_INVALID/);
  await assert.rejects(readConfiguration(root), { code: 'ENOENT' });
});

test('Cockpit diagnoses a non-SSE response without storing supplier content', async () => {
  const limits = { requestCount: 1, maxOutputTokens: 32, maxDurationMs: 1000 };
  const signal = new AbortController().signal;
  const budget = createBudget(limits);
  const supplierBody = 'synthetic opaque supplier response';
  try {
    const result = await attemptDirect({
      policy: { request: async (_base, _key, _signal, _body, _deadline, observe) => {
        observe({ status: 200, requestId: null });
        return new Response(supplierBody);
      } },
      base: config.endpoint, plan: { limits, requestTimeoutMs: 1000, maxInputBytes: 64 },
      model: config.model, workload: 'B204', key: Buffer.alloc(32), credential: 'synthetic-direct-key',
      budget, parentSignal: signal, runSignal: signal, runDeadline: Date.now() + 1000,
      protocolDiagnostics: true,
    });
    assert.equal(result.httpStatus, 200);
    assert.equal(result.protocol.failureAt, 'SSE_CONTENT_TYPE');
    assert.ok(!JSON.stringify(result).includes(supplierBody));
  } finally {
    budget.stop();
  }
});

test('Cockpit requires source evidence, a bounded HTTPS Responses scope, and a single terminal approval', async t => {
  const noninteractive = spawnSync(process.execPath, [join(__dirname, 'upstream-gateway/runner.cjs'), 'cockpit-execute'],
    { encoding: 'utf8', windowsHide: true, env: { ...process.env, TEST_UPSTREAM_EXECUTION: 'OPERATOR_APPROVED' } });
  assert.equal(noninteractive.status, 1);
  assert.match(noninteractive.stderr, /INTERACTIVE_TERMINAL_REQUIRED/);
  const { root, addEvidence } = await evidenceStore(t);
  const save = input => writeFile(join(root, 'cockpit.json'), JSON.stringify(input));
  await save(config);
  await assert.rejects(readConfiguration(root), { code: 'ENOENT' });
  await addEvidence();
  for (const [input, expected] of [
    [{ providerEnforced: false }, /COCKPIT_COST_BOUND_REQUIRED/],
    [{ costUpperBound: '0.03' }, /COCKPIT_COST_BOUND_REQUIRED/],
    [{ endpoint: 'https://api.openai.com/v1' }, /COCKPIT_ENDPOINT_NOT_APPROVED/],
    [{ endpoint: 'https://127.0.0.1/v1' }, /Unsafe upstream destination/],
    [{ protocol: 'CHAT_COMPLETIONS' }, /COCKPIT_SCOPE_NOT_VERIFIED/],
  ]) {
    await save({ ...config, ...input });
    await assert.rejects(readConfiguration(root), expected);
  }
  await save(config);
  const input = await readConfiguration(root);
  const now = Date.now();
  const plan = { purpose: 'shop-tns-cockpit-isolated-v1', runId: randomUUID(), upstream: input,
    validFrom: new Date(now).toISOString(), validUntil: new Date(now + 130000).toISOString(),
    limits: { maxDurationMs: 60000 } };
  const digest = hash(plan), signal = new AbortController().signal;
  const prompt = (answer, isTTY = true) => {
    const stdin = new PassThrough(), stdout = new PassThrough();
    stdin.isTTY = stdout.isTTY = isTTY;
    setImmediate(() => stdin.end(answer));
    return confirmDigest(plan, digest, 'COCKPIT', signal, stdin, stdout);
  };
  await assert.rejects(prompt('', false), /INTERACTIVE_TERMINAL_REQUIRED/);
  await assert.rejects(prompt('APPROVE ' + '0'.repeat(64) + '\n'), /CONFIRMATION_DENIED/);
  await assert.rejects(prompt(''), /CONFIRMATION_EOF/);
  assert.ok(await prompt('APPROVE ' + digest + '\n') > now);
  await assert.rejects(verifyPlan(root, { ...plan, runId: randomUUID() }, digest), /COCKPIT_PLAN_CHANGED/);
  await assert.rejects(verifyPlan(root, plan, digest, now + 130000), /COCKPIT_PLAN_EXPIRED/);
  await save({ ...config, model: 'changed' });
  await assert.rejects(verifyPlan(root, plan, digest), /COCKPIT_EXECUTION_CONFIGURATION_CHANGED/);
  const consume = runId => consumeAuthorization(join(root, 'ledger'), config.authorizationRef, runId, digest, plan.validUntil);
  await consume(plan.runId);
  await assert.rejects(consume(plan.runId), /AUTHORIZATION_CONSUMED/);
  await assert.rejects(consume(randomUUID()), /AUTHORIZATION_CONSUMED/);
});

test('Cockpit B.3 checks Restricted key, allocation and credential revision and persists attributed Usage', async t => {
  const { UpstreamPolicy } = await import('../dist/sources/upstream-policy.js');
  const credential = 'synthetic-cockpit-test-credential', posts = [];
  t.mock.method(UpstreamPolicy.prototype, 'request', async (url, raw, _signal, body, _deadline, observe) => {
    assert.equal(url, config.endpoint);
    assert.equal(raw, credential);
    assert.equal(body.model, config.model);
    posts.push(body);
    observe?.({ status: 200, requestId: null });
    const response = { object: 'response', id: 'resp_synthetic_cockpit', status: 'completed', model: body.model,
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'SHOP_TNS_TEST_OK' }] }],
      usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 } };
    if (!body.stream) return Response.json(response);
    return new Response('data: ' + JSON.stringify({ type: 'response.output_text.delta', delta: 'SHOP_TNS_TEST_OK' }) +
      '\n\ndata: ' + JSON.stringify({ type: 'response.completed', response }) + '\n\ndata: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } });
  });
  const cleanup = [];
  t.after(async () => { for (const close of cleanup.reverse()) await close(); });
  const { root, addEvidence } = await evidenceStore(t);
  await addEvidence();
  const { plan, arm, direct, owner, ordinaryRequest } = await prepareGateway(await readConfiguration(root), credential,
    close => cleanup.push(close));
  await assert.rejects(arm({ digest: hash(plan) }), /COCKPIT_EXECUTION_AUTHORITY_REQUIRED/);
  const input = new PassThrough(), output = new PassThrough();
  input.isTTY = output.isTTY = true;
  const confirmed = 'Type exactly APPROVE ' + hash(plan);
  output.once('data', data => {
    assert.ok(data.toString().includes(confirmed));
    setImmediate(() => input.end('APPROVE ' + hash(plan) + '\n'));
  });
  const approval = await authorize(root, plan, new AbortController().signal, input, output);
  await assert.rejects(arm(approval), /COCKPIT_EXECUTION_AUTHORITY_REQUIRED/);
  const directReport = { direct: [] };
  assert.equal(await direct(approval, directReport), true, JSON.stringify(directReport));
  assert.deepEqual(posts, plan.directBodies);
  assert.ok(directReport.direct.every(attempt => attempt.responseText === 'SHOP_TNS_TEST_OK'));
  assert.ok(directReport.direct.every(attempt => attempt.protocol.failureAt === null));
  assert.deepEqual(directReport.direct[1].protocol.streamEvents, { data: 2, text: 1, terminal: 1 });
  await assert.rejects(direct(approval, directReport), /COCKPIT_EXECUTION_AUTHORITY_REQUIRED/);
  const h = await arm(approval);
  await assert.rejects(arm(approval), /COCKPIT_EXECUTION_AUTHORITY_REQUIRED/);
  const authority = await owner.connect();
  try {
    const acl = (await authority.query(`SELECT
      has_function_privilege('b3_owner','public.source_internal_real_resource(uuid)','EXECUTE') AS fixture_owner,
      has_function_privilege('b3_runtime','public.source_internal_real_resource(uuid)','EXECUTE') AS fixture_runtime,
      has_function_privilege('b3_operator','public.source_internal_real_resource(uuid)','EXECUTE') AS fixture_operator,
      has_function_privilege('public','public.source_internal_real_resource(uuid)','EXECUTE') AS public_role`)).rows[0];
    assert.deepEqual(acl,{fixture_owner:true,fixture_runtime:false,fixture_operator:false,public_role:false});
    await authority.query('SET ROLE b3_runtime');
    try {
      await assert.rejects(authority.query('SELECT public.source_internal_real_resource($1)',[plan.sourceId]),{code:'42501'});
    } finally { await authority.query('RESET ROLE'); }
    await authority.query('BEGIN');
    await authority.query('SET LOCAL ROLE b3_runtime');
    const admit = digest => authority.query('SELECT gateway_smoke.admit($1,$2,$3,$4,$5,$6,1::smallint,$7,$8) AS allowed',
      [plan.runId, plan.customerId, plan.keyId, randomUUID(), randomUUID(), randomUUID(), plan.gatewayBodyDigests[0], digest]);
    assert.equal((await admit('0'.repeat(64))).rows[0].allowed, false);
    assert.equal((await admit(hash(plan))).rows[0].allowed, true);
  } finally {
    await authority.query('ROLLBACK');
    authority.release();
  }
  assert.equal((await ordinaryRequest('/v1/models')).status, 503);
  assert.equal((await ordinaryRequest('/v1/responses', h.workloads[0])).status, 503);
  await h.start();
  async function status(expected, options = {}) {
    const res = await h.request('/v1/responses', { body: h.workloads[0], ...options });
    assert.equal(res.status, expected, await res.text());
  }
  await status(401, { rawKey: 'invalid-test-key' });
  const { ApiKeysRepository } = await import('../dist/api-keys/api-keys.module.js');
  const { ConfigService } = await import('@nestjs/config');
  const keys = new ApiKeysRepository({ pool: owner }, new ConfigService(process.env));
  const connection = await owner.connect();
  try {
    const expired = await keys.create(connection, plan.customerId, new Date(Date.now() - 1000));
    await status(401, { rawKey: expired.raw });
    const other = await keys.create(connection, plan.customerId);
    await status(403, { rawKey: other.raw });
    await connection.query('UPDATE public.api_keys SET revoked_at=clock_timestamp() WHERE id=$1', [other.id]);
    await status(401, { rawKey: other.raw });
  } finally { connection.release(); }
  await status(400, { body: { ...h.workloads[0], input: 'changed' } });
  await assert.rejects(owner.query("UPDATE public.api_keys SET auto_switch=true,policy_type='UNIVERSAL' WHERE id=$1",
    [plan.keyId]), /Immutable fulfillment key scope/);
  const revision = (await owner.query('INSERT INTO public.source_credential_revisions(source_id) VALUES ($1) RETURNING id',
    [plan.sourceId])).rows[0].id;
  await owner.query('UPDATE public.source_readiness SET current_profile_id=NULL,credential_revision_id=$2 WHERE source_id=$1',
    [plan.sourceId, revision]);
  await status(403);
  await owner.query(`UPDATE public.source_readiness SET current_profile_id=(SELECT profile_id
    FROM public.commerce_fulfillments WHERE id=$1),credential_revision_id=$3 WHERE source_id=$2`,
  [plan.allocationId, plan.sourceId, plan.revisionId]);
  assert.equal(posts.length, 2);
  assert.equal((await owner.query('SELECT 1 FROM gateway_smoke.executions')).rowCount, 0);
  await h.closeGateway();
  const report = await runCockpit(h);
  assert.equal(report.verdict, 'PASS', JSON.stringify(report));
  assert.equal(report.readbackAfterRestart, true);
  assert.deepEqual(posts, [...plan.directBodies, ...plan.directBodies]);
  for (const record of report.executionSnapshot) {
    assert.deepEqual([record.customer_id, record.key_id, record.entitlement_id, record.allocation_id, record.allowance_id,
      record.plan_version_id, record.source_id, record.credential_revision_id, record.upstream_model],
    [plan.customerId, plan.keyId, plan.entitlementId, plan.allocationId, plan.allowanceId, plan.planVersionId, plan.sourceId,
      plan.revisionId, config.model]);
    assert.equal(record.usage_state, 'valid');
  }
});
