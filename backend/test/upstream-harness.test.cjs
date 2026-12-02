const assert = require('node:assert/strict');
const { test } = require('node:test');
const { channel } = require('node:diagnostics_channel');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { resolve } = require('node:path');
const { createBudget, externalPreflight, STOP_CONDITIONS } = require('./upstream-harness/controls.cjs');
const { createCorrelationCollector } = require('./upstream-harness/evidence.cjs');
const { runLocal, MOCK_CREDENTIAL } = require('./upstream-harness/local.cjs');
const template = require('./fixtures/upstream-harness/approval.example.json');
const runTemplate = require('./fixtures/upstream-harness/run.example.json');

const reportSchema = require('./fixtures/upstream-harness/report.schema.json');

const now = Date.parse('2026-11-28T12:00:00.000Z');
function artifacts() {
  const approval = { ...structuredClone(template), status: 'APPROVED' };
  const run = { ...structuredClone(runTemplate), runId: randomUUID() };
  const config = { TEST_UPSTREAM_BASE_URL: approval.endpoint, TEST_UPSTREAM_MODEL: approval.model };
  return { approval, run, config };
}
const preflight = ({ approval, run, config }) => externalPreflight(approval, run, config, now);

test('B.1 external preflight cannot execute network requests', async t => {
  let sockets = 0;
  const diagnostic = channel('net.client.socket');
  const count = () => sockets++;
  diagnostic.subscribe(count);
  t.after(() => diagnostic.unsubscribe(count));

  await t.test('missing approval, committed default and invalid command fail closed', async () => {
    const data = artifacts();
    assert.deepEqual(await preflight({ ...data, approval: undefined }), {
      configuration: 'APPROVAL_MISSING', externalExecution: 'DISABLED',
    });
    assert.equal((await preflight({ ...data, approval: template })).configuration, 'APPROVAL_NOT_APPROVED');
    const entry = resolve(__dirname, 'upstream-harness/controls.cjs');
    for (const [arg, expected] of [['preflight', 'APPROVAL_NOT_APPROVED'], ['dispatch', 'INVALID_COMMAND']]) {
      const result = spawnSync(process.execPath, [entry, arg], { encoding: 'utf8', timeout: 10000, windowsHide: true });
      assert.equal(result.status, 1);
      assert.equal(result.stderr, '');
      assert.deepEqual(JSON.parse(result.stdout), { configuration: expected, externalExecution: 'DISABLED' });
    }
  });

  await t.test('invalid, expired, future and overlong plans fail closed', async () => {
    for (const [update, expected] of [
      [data => { data.approval.authorizationRef = ''; }, 'APPROVAL_INVALID'],
      [data => { data.approval.validUntil = new Date(now).toISOString(); }, 'APPROVAL_OUTSIDE_VALIDITY'],
      [data => { data.approval.validFrom = new Date(now + 1).toISOString(); }, 'APPROVAL_OUTSIDE_VALIDITY'],
      [data => { data.approval.validUntil = new Date(now + 1000).toISOString(); }, 'RUN_OUTSIDE_VALIDITY'],
      [data => { data.run.limits.requestCount = 2; }, 'INVALID_LIMITS'],
      [data => { data.run.limits.maxOutputTokens = 33; }, 'INVALID_LIMITS'],
      [data => { data.run.limits.maxDurationMs = 10001; }, 'INVALID_LIMITS'],
      [data => { data.approval.cost.controlRef = ''; }, 'COST_CONTROL_REQUIRED'],
      [data => { data.run.measurementMode = 'INDEPENDENT_PROVIDER_EVIDENCE'; }, 'RUN_INVALID'],
      [data => { data.run.stopConditions = STOP_CONDITIONS.slice(1); }, 'RUN_INVALID'],
      [data => { data.run.workload = 'gateway-json'; }, 'RUN_INVALID'],
      [data => { data.run.resultDirectory = '../private'; }, 'RUN_INVALID'],
      [data => { data.run.operatorApprovalRef = undefined; }, 'RUN_INVALID'],
      [data => { data.run.scopeRef = 'another-scope'; }, 'RUN_INVALID'],
    ]) {
      const data = artifacts();
      update(data);
      assert.deepEqual(await preflight(data), { configuration: expected, externalExecution: 'DISABLED' });
    }
  });

  await t.test('missing and mismatched configuration, insecure and unsafe endpoints all fail closed', async () => {
    const data = artifacts();
    assert.equal((await preflight({ ...data, config: undefined })).configuration, 'CONFIGURATION_MISSING');
    const other = { ...data.config, TEST_UPSTREAM_BASE_URL: 'https://other.example.test/v1' };
    assert.equal((await preflight({ ...data, config: other })).configuration, 'CONFIGURATION_NOT_APPROVED');
    const wrongModel = { ...data.config, TEST_UPSTREAM_MODEL: 'other-model' };
    assert.equal((await preflight({ ...data, config: wrongModel })).configuration, 'CONFIGURATION_NOT_APPROVED');
    for (const endpoint of ['http://provider.example.test/v1', 'https://127.0.0.1/v1',
      'https://localhost/v1', 'https://provider.example.test/v1?unsafe=true',
      'https://user@provider.example.test/v1', 'https://provider.example.test/v1/', 'https://provider.example.test/a%2fb']) {
      const unsafe = artifacts();
      unsafe.approval.endpoint = unsafe.config.TEST_UPSTREAM_BASE_URL = endpoint;
      assert.equal((await preflight(unsafe)).configuration, 'ENDPOINT_REJECTED');
    }
  });

  await t.test('valid direct and gateway shapes still cannot dispatch', async () => {
    const data = artifacts();
    assert.deepEqual(await preflight(data),
      { configuration: 'VALID', externalExecution: 'DISABLED', stage: 'direct' });
    data.approval.scopes = ['gateway'];
    data.run.workload = 'gateway-sse';
    assert.deepEqual(await preflight(data),
      { configuration: 'VALID', externalExecution: 'DISABLED', stage: 'gateway' });
    assert.equal(sockets, 0);
  });
});

test('B.1 budget enforces output, request count, elapsed limits and an irreversible stop', () => {
  let clock = 0;
  const make = () => createBudget({ requestCount: 1, maxOutputTokens: 32, maxDurationMs: 100 }, () => clock);
  const budget = make();
  assert.throws(() => budget.attempt(33), /OUTPUT_LIMIT/);
  assert.equal(budget.attempted, 0);
  budget.attempt(32);
  assert.throws(() => budget.attempt(1), /REQUEST_LIMIT/);
  assert.equal(budget.attempted, 1);
  const expired = make();
  clock = 100;
  assert.equal(expired.remainingMs(), 0);
  assert.throws(() => expired.attempt(1), /RUN_DEADLINE/);
  const cancelled = make();
  cancelled.stop();
  assert.throws(() => cancelled.attempt(1), /RUN_STOPPED/);
  assert.equal(cancelled.attempted, 0);
});

test('B.1 correlation accepts only bounded provider-specific values and stores keyed aliases', () => {
  const mockSecret = 'req_echoed_secret';
  assert.throws(() => createCorrelationCollector('unexpected', Buffer.alloc(32), mockSecret));
  const collect = () => createCorrelationCollector('synthetic', Buffer.alloc(32), mockSecret);
  const collector = collect();
  collector.observeHeaders(new Headers({ 'x-request-id': 'req_example', authorization: mockSecret,
    'set-cookie': mockSecret, 'x-client-request-id': 'req_untrusted' }));
  collector.observeResponseId('resp_example');
  const summary = collector.summary();
  assert.match(summary.providerRequestAlias, /^[a-f0-9]{32}$/);
  assert.match(summary.providerResponseAlias, /^[a-f0-9]{32}$/);
  assert.notEqual(summary.providerRequestAlias, summary.providerResponseAlias);
  assert.deepEqual(Object.keys(summary), ['providerRequestAlias', 'providerResponseAlias']);
  assert.ok(!JSON.stringify(summary).includes('example'));
  for (const bad of [['req_first', 'req_second'], ['req_dup', 'req_dup'], 'req_' + 'x'.repeat(97),
    mockSecret, 'req_prefix_' + mockSecret, 'req_ex\r\n', 'req_with spaces', 'req_one, req_two', 123]) {
    const rejected = collect();
    rejected.observeHeaders({ 'x-request-id': bad, 'set-cookie': 'req_ignored' });
    assert.equal(rejected.summary().providerRequestAlias, null);
  }
  collector.observeResponseId({ id: 'resp_object' });
  assert.equal(collector.summary().providerResponseAlias, null);
});

test('B.1 existing fixture refuses a non-loopback dispatch before provider access', async () => {
  const { FixtureExecution } = await import('../dist/gateway/fixture-execution.js');
  let reachedProvider = false;
  const pool = { async connect() { return {
    async query(sql, params) {
      if (sql.includes('subscription_admit_fixture')) {
        return { rows: [{ admission: { requestId: params[0], executionId: params[1] } }] };
      }
      if (sql.includes('subscription_dispatch_fixture')) {
        return { rows: [{ dispatch_id: randomUUID(), deadline: new Date(Date.now() + 1000),
          base_url: 'https://provider.example.test/v1' }] };
      }
      return { rows: [] };
    },
    release() {},
  }; } };
  const provider = { credential() { reachedProvider = true; }, request() { reachedProvider = true; } };
  const execution = new FixtureExecution(pool, provider, { approvedBaseUrls: () => [] },
    { async record() {} }, 1000, 1024);
  const reference = await execution.admit({ clientId: randomUUID(), apiKeyId: randomUUID() }, { model: 'local-model' });
  const response = { setHeader() {} };
  await assert.rejects(execution.forward(reference, response), /Dispatch unavailable/);
  assert.equal(reachedProvider, false);
});

test('B.1 local GatewayTransport reports distinguish JSON zero, SSE missing, rejection and timeout', async t => {
  const reports = new Set();
  function check(report, semanticMatch, status, expectedUsage, observed = 1) {
    assert.deepEqual(Object.keys(report).sort(), reportSchema.required.toSorted());
    assert.deepEqual(Object.keys(report.correlation).sort(), reportSchema.properties.correlation.required.toSorted());
    assert.equal(report.synthetic, true);
    assert.equal(report.providerEvidence, 'NOT_VERIFIED');
    assert.equal(report.stage, 'local-transport-component');
    assert.equal(report.attemptedRequests, 1);
    assert.equal(report.observedResponses, observed);
    assert.equal(report.outcome, status);
    assert.deepEqual(report.usage, expectedUsage);
    assert.equal(semanticMatch, status === 'completed');
    assert.equal(report.lifecycle.outcomeObserved, true);
    assert.equal(report.lifecycle.providerEvidenceVerified, false);
    assert.ok(!/set-cookie|authorization|x-ignored|resp_|req_|Heliotrope/.test(JSON.stringify(report)));
    assert.ok(!JSON.stringify(report).includes(MOCK_CREDENTIAL));
    assert.equal(reports.has(report.runId), false);
    reports.add(report.runId);
  }
  await t.test('real JSON response supplies safe correlation and explicit zero', async () => {
    const { report, semanticMatch } = await runLocal({ mode: 'zero' });
    check(report, semanticMatch, 'completed', { state: 'valid', inputTokens: '0', outputTokens: '0', totalTokens: '0' });
    assert.equal(report.httpStatus, 200);
    assert.match(report.correlation.providerRequestAlias, /^[a-f0-9]{32}$/);
    assert.match(report.correlation.providerResponseAlias, /^[a-f0-9]{32}$/);
    assert.equal(report.latencyMs.firstEvent, null);
  });

  await t.test('incremental SSE arrives before the mock releases terminal and missing Usage stays null', async () => {
    const { report, semanticMatch } = await runLocal({ workload: 'gateway-sse', mode: 'missing' });
    check(report, semanticMatch, 'completed', { state: 'missing', inputTokens: null, outputTokens: null, totalTokens: null });
    assert.ok(Number.isInteger(report.latencyMs.firstEvent));
    assert.ok(Number.isInteger(report.latencyMs.firstText));
    assert.ok(report.latencyMs.firstEvent <= report.latencyMs.firstText && report.latencyMs.firstText <= report.latencyMs.total);
    assert.match(report.correlation.providerRequestAlias, /^[a-f0-9]{32}$/);
  });

  await t.test('redirect and deadline each terminate one POST without retry', async () => {
    const redirect = await runLocal({ mode: 'redirect' });
    const none = { state: 'incomplete', inputTokens: null, outputTokens: null, totalTokens: null };
    check(redirect.report, redirect.semanticMatch, 'failed', none);
    assert.equal(redirect.report.upstreamHttpStatus, 302);
    assert.equal(redirect.report.httpStatus, 502);
    assert.equal(redirect.report.correlation.providerRequestAlias, null);
    const timeout = await runLocal({ mode: 'timeout',
      limits: { requestCount: 1, maxOutputTokens: 20, maxDurationMs: 500 } });
    check(timeout.report, timeout.semanticMatch, 'timeout', none, 0);
    assert.equal(timeout.report.httpStatus, 504);
    assert.equal(timeout.report.correlation.providerRequestAlias, null);
    assert.ok(timeout.report.latencyMs.total < 3000);
  });
});
