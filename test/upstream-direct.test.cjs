const assert = require('node:assert/strict');
const { test } = require('node:test');
const { channel } = require('node:diagnostics_channel');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { mkdir, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { spawnSync } = require('node:child_process');
const { prepare, planDigest } = require('./upstream-direct/authorization.cjs');
const { runLocal, syntheticPlan, syntheticRecords } = require('./upstream-direct/runner.cjs');
const { compareSynthetic, cleanupJoinKey, validReport } = require('./upstream-direct/report.cjs');

async function directory(t) {
  const root = await mkdtemp(join(tmpdir(), 'tns-direct-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
const checked = (data, at) => prepare(data.approval, data.plan, data.review, data.configuration, at);
const seal = data => { data.review.planSha256 = planDigest(data.approval, data.plan); };

test('B.2 offline preflight never authorizes an external sender', async t => {
  let sockets = 0;
  const observer = () => sockets++;
  const diagnostics = channel('net.client.socket');
  diagnostics.subscribe(observer);
  t.after(() => diagnostics.unsubscribe(observer));

  await t.test('default and dispatch commands fail closed', () => {
    const entry = resolve(__dirname, 'upstream-direct/runner.cjs');
    for (const [command, configuration] of [['preflight', 'APPROVAL_NOT_APPROVED'], ['dispatch', 'INVALID_COMMAND']]) {
      const child = spawnSync(process.execPath, [entry, command],
        { encoding: 'utf8', timeout: 10000, windowsHide: true });
      assert.equal(child.status, 1);
      assert.equal(child.stderr, '');
      assert.deepEqual(JSON.parse(child.stdout), { configuration, externalExecution: 'DISABLED' });
    }
    const paths = ['approval.example.json', 'run.example.json'].map(name =>
      resolve(__dirname, 'fixtures/upstream-direct', name));
    const child = spawnSync(process.execPath, [entry, 'fingerprint', ...paths],
      { encoding: 'utf8', timeout: 10000, windowsHide: true });
    assert.equal(child.status, 0);
    const result = JSON.parse(child.stdout);
    assert.equal(result.externalExecution, 'DISABLED');
    assert.match(result.planSha256, /^[a-f0-9]{64}$/);
  });

  await t.test('valid preparation remains disabled and requires valid independently reviewed cost evidence', async () => {
    const now = Date.now();
    for (const [change, configuration] of [
      [d => { d.approval = undefined; }, 'APPROVAL_MISSING'],
      [d => { d.approval.authorizationRef = ''; }, 'APPROVAL_INVALID'],
      [d => { d.approval.validUntil = new Date(now).toISOString(); }, 'APPROVAL_OUTSIDE_VALIDITY'],
      [d => { d.configuration.TEST_UPSTREAM_BASE_URL = 'https://other.example.test/v1'; }, 'CONFIGURATION_NOT_APPROVED'],
      [d => { d.approval.endpoint = d.configuration.TEST_UPSTREAM_BASE_URL = 'http://provider.example.test/v1'; }, 'ENDPOINT_REJECTED'],
      [d => { d.configuration.TEST_UPSTREAM_MODEL = 'wrong-model'; }, 'CONFIGURATION_NOT_APPROVED'],
      [d => { d.plan.workloads = ['B203', 'unapproved']; }, 'DIRECT_PLAN_INVALID'],
      [d => { d.plan.input = 'not-a-supported-field'; }, 'DIRECT_PLAN_INVALID'],
      [d => { d.plan.limits.requestCount = 3; }, 'INVALID_LIMITS'],
      [d => { d.plan.limits.requestCount = 1; }, 'DIRECT_PLAN_INVALID'],
      [d => { d.plan.maxInputBytes = 256; }, 'DIRECT_PLAN_INVALID'],
      [d => { d.plan.limits.maxOutputTokens = 33; }, 'INVALID_LIMITS'],
      [d => { d.review = undefined; }, 'RUN_REVIEW_REQUIRED'],
      [d => { d.review.costEvidence = undefined; }, 'INDEPENDENT_COST_CONTROL_REQUIRED'],
      [d => { d.review.costEvidence.mechanism = 'SPEND_ALERT'; }, 'INDEPENDENT_COST_CONTROL_REQUIRED'],
      [d => { d.review.costEvidence.delayedEnforcementRef = ''; }, 'INDEPENDENT_COST_CONTROL_REQUIRED'],
      [d => { d.plan.requestTimeoutMs--; }, 'PLAN_BINDING_MISMATCH'],
    ]) {
      const data = syntheticPlan(now);
      change(data);
      assert.deepEqual(await checked(data, now), { configuration, externalExecution: 'DISABLED' });
    }
    assert.deepEqual(await checked(syntheticPlan(now), now),
      { configuration: 'VALID', externalExecution: 'DISABLED', stage: 'direct' });
    assert.equal(sockets, 0);
  });
});

test('B.2 request-scope observer isolates concurrent POSTs to the same listener and path', async t => {
  const { UpstreamPolicy } = await import('../dist/sources/upstream-policy.js');
  const arrived = Promise.withResolvers(), release = Promise.withResolvers();
  const token = 'req_mock_sensitive_fixture';
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { fixture } = JSON.parse(Buffer.concat(chunks));
    if (fixture === 'held') { arrived.resolve(); await release.promise; }
    const ids = { held: 'req_held', unrelated: 'req_unrelated', duplicate: ['req_dupe', 'req_dupe'],
      missing: undefined, long: 'req_' + 'x'.repeat(97), echo: token };
    const id = ids[fixture];
    const headers = { 'content-type': 'application/json', 'set-cookie': 'mock=' + token, 'x-unapproved': token };
    if (id !== undefined) headers['x-request-id'] = id;
    res.writeHead(200, headers).end('{}');
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(async () => {
    release.resolve();
    server.closeAllConnections();
    await new Promise(done => server.close(done));
  });
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/v1';
  const policy = new UpstreamPolicy({ SOURCE_INTERNAL_ENDPOINTS: JSON.stringify([{ baseUrl: endpoint, addresses: ['127.0.0.1'] }]) });
  const observed = [];
  const send = async fixture => {
    const result = await policy.request(endpoint, token, AbortSignal.timeout(3000), { fixture }, undefined,
      metadata => observed.push([fixture, metadata]));
    assert.equal(result.headers.get('x-request-id'), null);
    assert.equal(result.headers.get('set-cookie'), null);
    await result.text();
  };
  const held = send('held');
  try {
    await Promise.race([arrived.promise, held]);
    await send('unrelated');
    assert.deepEqual(observed, [['unrelated', { status: 200, requestId: 'req_unrelated' }]]);
  } finally { release.resolve(); await held; }
  assert.deepEqual(observed[1], ['held', { status: 200, requestId: 'req_held' }]);
  for (const fixture of ['duplicate', 'missing', 'long', 'echo']) await send(fixture);
  assert.ok(observed.slice(2).every(([, metadata]) => metadata.requestId === null));
  assert.ok(!JSON.stringify(observed).includes(token));
});

test('B.2 one-time authorization survives concurrent and interrupted runs', async t => {
  const root = await directory(t);
  const artifacts = syntheticPlan(Date.now(), { requestCount: 2, maxOutputTokens: 32, maxDurationMs: 600 });
  artifacts.plan.requestTimeoutMs = 250;
  seal(artifacts);
  const contenders = await Promise.allSettled([
    runLocal(root, { artifacts, mode: 'timeout' }), runLocal(root, { artifacts, mode: 'timeout' }),
  ]);
  const [success] = contenders.filter(result => result.status === 'fulfilled');
  assert.equal(contenders.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(contenders.find(result => result.status === 'rejected').reason.message, 'AUTHORIZATION_CONSUMED');
  assert.equal(success.value.requests, 1);
  assert.equal(success.value.report.attemptedCount, 1);
  assert.equal(success.value.report.attempts[0].outcome, 'timeout');
  await assert.rejects(runLocal(root, { artifacts }), /AUTHORIZATION_CONSUMED/);
  const changedId = structuredClone(artifacts);
  changedId.plan.runId = randomUUID();
  seal(changedId);
  await assert.rejects(runLocal(root, { artifacts: changedId }), /AUTHORIZATION_CONSUMED/);
  const newApproval = structuredClone(artifacts);
  newApproval.plan.operatorApprovalRef = newApproval.review.operatorApprovalRef = randomUUID();
  seal(newApproval);
  await assert.rejects(runLocal(root, { artifacts: newApproval }), /AUTHORIZATION_CONSUMED/);
  const interrupted = syntheticPlan();
  await mkdir(join(root, 'ledger'), { recursive: true });
  await writeFile(join(root, 'ledger', 'approval-' + interrupted.plan.operatorApprovalRef + '.json'), '', { flag: 'wx' });
  await assert.rejects(runLocal(root, { artifacts: interrupted }), /AUTHORIZATION_CONSUMED/);
});

test('B.2 bounded direct JSON and SSE reuse exact Usage and emit sanitized evidence', async t => {
  const root = await directory(t);
  await t.test('two POSTs, JSON zero, incremental SSE and authoritative end', async () => {
    const { report, requests } = await runLocal(root);
    assert.equal(requests, 2);
    assert.equal(report.authorizedCount, 2);
    assert.equal(report.attemptedCount, 2);
    assert.ok(validReport(report));
    assert.ok(validReport(require('./fixtures/upstream-direct/report.example.json')));
    assert.equal(validReport({ ...report, credentials: 'unexpected' }), false);
    const [json, sse] = report.attempts;
    assert.deepEqual(json.usage, { state: 'valid', inputTokens: '0', outputTokens: '0', totalTokens: '0' });
    assert.deepEqual(sse.usage, { state: 'valid', inputTokens: '8', outputTokens: '4', totalTokens: '12' });
    assert.ok(report.attempts.every(a => a.httpStatus === 200 && a.outcome === 'completed' && a.semanticMatch && a.modelMatched));
    assert.equal(json.latencyMs.firstEvent, null);
    assert.ok(Number.isInteger(sse.latencyMs.firstEvent) && Number.isInteger(sse.latencyMs.firstText));
    const published = await readFile(join(root, 'reports', report.runId + '.json'), 'utf8');
    assert.ok(!/credential|cookie|req_json|req_sse|SHOP_TNS_TEST_OK/.test(published));
    assert.equal(report.attributionConfidence, 'NOT_VERIFIED');
  });

  await t.test('missing Usage/IDs and conflicting Usage never fabricate counts', async () => {
    for (const [mode, state] of [['missing', 'missing'], ['conflict', 'conflicting']]) {
      const { report } = await runLocal(root, { mode });
      assert.deepEqual(report.attempts[1].usage, { state, inputTokens: null, outputTokens: null, totalTokens: null });
    }
    const { report } = await runLocal(root, { mode: 'missing-id' });
    const joined = await compareSynthetic(root, report, syntheticRecords(report));
    assert.ok(report.attempts.every(a => a.correlation.providerRequestAlias === null));
    assert.ok(joined.matches.every(match => match.status === 'MISSING_REQUEST_ID'));
  });

  await t.test('redirect and wrong returned model stop after one attempt', async () => {
    for (const [mode, status] of [['redirect', 302], ['wrong-model', 200]]) {
      const { report, requests } = await runLocal(root, { mode });
      assert.equal(requests, 1);
      assert.equal(report.attemptedCount, 1);
      assert.equal(report.attempts[0].httpStatus, status);
      assert.equal(report.attempts[0].modelMatched, false);
    }
  });

  await t.test('synthetic provider records join by scope and identity, and support expiry and cleanup', async () => {
    const { report } = await runLocal(root);
    const records = syntheticRecords(report);
    const joined = await compareSynthetic(root, report, records.toReversed());
    assert.deepEqual(joined.matches.map(m => m.status), ['MATCHED_USAGE', 'MATCHED_USAGE']);
    assert.equal(joined.attributionConfidence, 'NOT_VERIFIED');
    assert.ok(!JSON.stringify(joined).includes('req_json_demo'));
    const unrelated = [{ ...records[0], scopeAlias: 'unrelated-scope' }, records[1]];
    assert.deepEqual((await compareSynthetic(root, report, unrelated)).matches.map(m => m.status),
      ['NO_MATCH', 'MATCHED_USAGE']);
    const duplicate = await compareSynthetic(root, report, [...records, records[0]]);
    assert.equal(duplicate.matches[0].status, 'AMBIGUOUS_RECORD');
    const replayedAlias = structuredClone(report);
    replayedAlias.attempts[1].correlation.providerRequestAlias = report.attempts[0].correlation.providerRequestAlias;
    assert.ok((await compareSynthetic(root, replayedAlias, records)).matches.every(m => m.status === 'AMBIGUOUS_REQUEST_ID'));
    await assert.rejects(compareSynthetic(root, report, records, { at: Date.now() + 86400000 }), /JOIN_WINDOW_CLOSED/);
    await cleanupJoinKey(root, report.runId);
    await assert.rejects(compareSynthetic(root, report, records), { code: 'ENOENT' });

    const window = { providerAlias: report.providerAlias, modelAlias: report.modelAlias, scopeAlias: report.scopeAlias,
      start: report.startedAt, end: new Date(Date.parse(report.endedAt) + 1).toISOString(),
      unit: 'TOKENS', initial: '1', final: '13', otherActivity: false, reset: false, rounded: false, reportingComplete: true };
    const options = { mode: 'window' };
    assert.deepEqual(await compareSynthetic(root, report, window, options), {
      runId: report.runId, synthetic: true, mode: 'window', attributionConfidence: 'NOT_VERIFIED',
      observation: 'WINDOW_OBSERVED', delta: '12',
    });
    for (const confounder of [{ rounded: true }, { reset: true }, { otherActivity: true }, { unit: 'PERCENT' }]) {
      const result = await compareSynthetic(root, report, { ...window, ...confounder }, options);
      assert.equal(result.observation, 'WINDOW_INCONCLUSIVE');
      assert.equal(result.delta, null);
    }
  });
});
