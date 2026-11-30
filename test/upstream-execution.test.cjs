const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createHash, generateKeyPairSync, sign } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { canonical, planDigest } = require('./upstream-direct/authorization.cjs');
const { executionPayload, verifyExecution, execute, compare, cleanup } = require('./upstream-direct/external.cjs');
const { runLocal, syntheticPlan, syntheticRecords } = require('./upstream-direct/runner.cjs');
const { compareEvidence, compareSynthetic, validReport } = require('./upstream-direct/report.cjs');

const runner = resolve(__dirname, 'upstream-direct/runner.cjs');
const keypair = () => generateKeyPairSync('ed25519');
const pem = publicKey => publicKey.export({ type: 'spki', format: 'pem' });
const inTime = '2030-01-01T00:00:00.000Z';
const clock = Date.parse(inTime);

function approved(now = clock) {
  const { approval, plan, review } = syntheticPlan(now);
  Object.assign(approval, { provider: 'openai', endpoint: 'https://api.openai.com/v1', model: 'pinned-model',
    usageEvidence: 'REQUEST_LEVEL' });
  approval.cost.ceiling = '0.05';
  plan.measurementMode = 'INDEPENDENT_PROVIDER_EVIDENCE';
  review.planSha256 = planDigest(approval, plan);
  const bundle = { approval, plan, review, project: 'proj_example', organization: 'org-example', costUpperBound: '0.04' };
  const owner = keypair(), reviewer = keypair();
  const trusted = { owner: pem(owner.publicKey), reviewer: pem(reviewer.publicKey) };
  const bytes = Buffer.from(JSON.stringify(canonical(executionPayload(bundle))));
  bundle.ownerSignature = sign(null, bytes, owner.privateKey).toString('base64');
  bundle.reviewerSignature = sign(null, bytes, reviewer.privateKey).toString('base64');
  const env = { TEST_UPSTREAM_EXECUTION: 'OPERATOR_APPROVED', TEST_UPSTREAM_BASE_URL: approval.endpoint,
    TEST_UPSTREAM_MODEL: approval.model };
  return { bundle, trusted, env, reviewer };
}

test('execution blocks default, forged approvals, changed scope, unsupported endpoint and unbounded spend', async () => {
  const result = spawnSync(process.execPath, [runner, 'execute'], {
    env: { SystemRoot: process.env.SystemRoot }, encoding: 'utf8', timeout: 5000,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /EXTERNAL_EXECUTION_DISABLED/);
  const { bundle, trusted, env } = approved();
  assert.equal(await verifyExecution(bundle, trusted, env, clock), bundle.review.planSha256);
  for (const [b, k, e, time, error] of [
    [bundle, trusted, {}, clock, /EXTERNAL_EXECUTION_DISABLED/],
    [bundle, trusted, { ...env, TEST_UPSTREAM_MODEL: 'other' }, clock, /CONFIGURATION_NOT_APPROVED/],
    [bundle, trusted, { ...env, TEST_UPSTREAM_BASE_URL: 'https://elsewhere.example.test/v1' }, clock, /CONFIGURATION_NOT_APPROVED/],
    [bundle, trusted, env, clock + 120000, /APPROVAL_OUTSIDE_VALIDITY/],
    [{ ...bundle, ownerSignature: bundle.reviewerSignature }, trusted, env, clock, /AUTHORIZATION_SIGNATURE_REQUIRED/],
    [{ ...bundle, ownerSignature: null }, trusted, env, clock, /AUTHORIZATION_SIGNATURE_REQUIRED/],
    [{ ...bundle, reviewerSignature: null }, trusted, env, clock, /AUTHORIZATION_SIGNATURE_REQUIRED/],
    [{ ...bundle, project: 'proj_another' }, trusted, env, clock, /AUTHORIZATION_SIGNATURE_REQUIRED/],
    [{ ...bundle, costUpperBound: '0.050001' }, trusted, env, clock, /VERIFIED_BOUND_REQUIRED/],
    [bundle, { owner: trusted.owner, reviewer: trusted.owner }, env, clock, /INDEPENDENT_REVIEW_REQUIRED/],
  ]) await assert.rejects(verifyExecution(b, k, e, time), error);
  const incompatible = structuredClone(bundle);
  incompatible.approval.endpoint = 'https://elsewhere.example.test/v1';
  incompatible.review.planSha256 = planDigest(incompatible.approval, incompatible.plan);
  await assert.rejects(verifyExecution(incompatible, trusted,
    { ...env, TEST_UPSTREAM_BASE_URL: incompatible.approval.endpoint }, clock), /PROVIDER_SCOPE_NOT_APPROVED/);
  const { UpstreamPolicy } = await import('../dist/sources/upstream-policy.js');
  const endpoint = 'http://127.0.0.1:1/v1';
  const policy = new UpstreamPolicy({ SOURCE_INTERNAL_ENDPOINTS: JSON.stringify([{ baseUrl: endpoint, addresses: ['127.0.0.1'] }]) });
  await assert.rejects(policy.request(endpoint, 'synthetic', AbortSignal.timeout(100), {}, undefined, undefined,
    { project: bundle.project, organization: bundle.organization }), /Invalid application API scope/);
});

test('delayed independent records retain execution ownership and synthetic confidence', async t => {
  const root = await mkdtemp(join(tmpdir(), 'tns-readiness-join-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { report } = await runLocal(root);
  const persisted = JSON.parse(await readFile(join(root, 'reports', report.runId + '.json'), 'utf8'));
  assert.deepEqual(persisted, report);
  const at = Date.parse(report.endedAt) + 60000;
  const date = offset => new Date(Date.parse(report.endedAt) + offset).toISOString();
  const records = syntheticRecords(report).map(row => ({ ...row, executedAt: report.endedAt,
    accountedAt: date(1000), reportedAt: date(15000), collectedAt: date(30000) }));
  const synthetic = await compareSynthetic(root, report, records, { at });
  assert.equal(synthetic.attributionConfidence, 'NOT_VERIFIED');
  assert.ok(synthetic.matches.every(row => row.status === 'MATCHED_USAGE'));
  const unrelated = [{ ...records[0], executedAt: date(1) }, { ...records[1], scopeAlias: 'other-project' }];
  assert.ok((await compareSynthetic(root, report, unrelated, { at })).matches.every(row => row.status === 'NO_MATCH'));
  const inconsistent = [{ ...records[0], reportedAt: date(500) }, { ...records[1], collectedAt: date(70000) }];
  assert.ok((await compareSynthetic(root, report, inconsistent, { at })).matches.every(row => row.status === 'NO_MATCH'));
  const projection = { ...report, schemaVersion: 3, synthetic: false, stage: 'direct-application-api',
    independentEvidenceAvailability: 'REQUEST_LEVEL', limitations: ['RESPONSE_USAGE_ONLY', 'INDEPENDENT_REVIEW_PENDING'],
    attempts: report.attempts.map(row => ({ ...row, dispatchedAt: report.startedAt, completedAt: report.startedAt,
      streamEvents: row.workload === 'B204' ? { data: 4, text: 2, terminal: 1 } : null })) };
  assert.ok(validReport(projection));
  const joined = await compareEvidence(root, projection,
    records.map(row => ({ ...row, executedAt: report.startedAt })), { at });
  assert.equal(joined.attributionConfidence, 'VERIFIED_BY_PROVIDER_EVIDENCE');
  assert.equal((await compareEvidence(root, { ...projection, independentEvidenceAvailability: 'WINDOW_ONLY' },
    records.map(row => ({ ...row, executedAt: report.startedAt })), { at })).attributionConfidence, 'INCONCLUSIVE');
  assert.ok(!JSON.stringify(joined).includes('req_json_demo'));
});

test('Windows private ACL gates execution before the credential and signs offline evidence', async t => {
  if (process.platform !== 'win32') return;
  const parent = await mkdtemp(join(tmpdir(), 'tns-readiness-acl-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const env = { SystemRoot: process.env.SystemRoot, LOCALAPPDATA: parent };
  const script = resolve(__dirname, 'upstream-direct/private-store.ps1');
  const run = (file, args, overrides = {}) => spawnSync(file, args,
    { env: { ...env, ...overrides }, encoding: 'utf8', timeout: 20000, windowsHide: true });
  const acl = mode => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', script, '-Mode', mode, '-TestParent', parent]);
  assert.equal(acl('Verify').status, 1);
  assert.equal(acl('Initialize').status, 0);
  const root = join(parent, 'ShopTNS-B2-Private');
  const { bundle, trusted, env: approvalEnv, reviewer } = approved(Date.now());
  await writeFile(join(root, 'execution.json'), JSON.stringify(bundle));
  await writeFile(join(root, 'trust.json'), JSON.stringify(trusted));
  assert.equal(acl('Verify').status, 0);
  const resolveRoot = () => {
    const result = acl('Verify');
    if (result.status !== 0) throw new Error('PRIVATE_STORE_REJECTED');
    return result.stdout.trim();
  };
  await assert.rejects(execute(() => assert.fail('unexpected network dispatch'), [], approvalEnv,
    new AbortController().signal, resolveRoot), { message: 'APPLICATION_CREDENTIAL_REQUIRED' });

  const credential = 'sk-' + 'a'.repeat(24);
  let handedOff = 0;
  const mockDispatch = async (directory, options) => {
    handedOff++;
    assert.equal(directory, root);
    assert.equal(options.credential, credential);
    assert.equal(options.base, 'https://api.openai.com/v1');
    assert.deepEqual(options.providerScope, { project: 'proj_example', organization: 'org-example' });
    assert.equal(options.plan.limits.requestCount, 2);
    return 'mock-dispatch-observed';
  };
  const approvalWithKey = { ...approvalEnv, TEST_UPSTREAM_API_KEY: credential };
  const signal = new AbortController().signal;
  assert.equal(await execute(mockDispatch, [], approvalWithKey, signal, resolveRoot), 'mock-dispatch-observed');
  await assert.rejects(execute(mockDispatch, [], approvalWithKey, signal, resolveRoot), /AUTHORIZATION_CONSUMED/);
  assert.equal(handedOff, 1);

  const { report } = await runLocal(root);
  const projected = { ...report, schemaVersion: 3, synthetic: false, stage: 'direct-application-api',
    independentEvidenceAvailability: 'REQUEST_LEVEL', limitations: ['RESPONSE_USAGE_ONLY', 'INDEPENDENT_REVIEW_PENDING'],
    attempts: report.attempts.map(a => ({ ...a, dispatchedAt: report.startedAt, completedAt: report.startedAt,
      streamEvents: a.workload === 'B204' ? { data: 4, text: 2, terminal: 1 } : null })) };
  await writeFile(join(root, 'reports', report.runId + '.json'), JSON.stringify(projected));
  const payload = { runId: report.runId, mode: 'request',
    reportSha256: createHash('sha256').update(JSON.stringify(canonical(projected))).digest('hex'),
    records: syntheticRecords(report).map(row => ({ ...row, executedAt: report.startedAt,
      accountedAt: report.endedAt, reportedAt: report.endedAt, collectedAt: report.endedAt })) };
  const evidence = join(root, 'evidence-' + report.runId + '.json');
  const signature = sign(null, Buffer.from(JSON.stringify(canonical({ ...payload,
    purpose: 'shop-tns-b2-provider-evidence-v1' }))), reviewer.privateKey).toString('base64');
  await writeFile(evidence, JSON.stringify({ payload: { ...payload, mode: 'window' }, signature }));
  await assert.rejects(compare(report.runId, resolveRoot));
  await writeFile(evidence, JSON.stringify({ payload, signature }));
  assert.equal((await compare(report.runId, resolveRoot)).attributionConfidence, 'VERIFIED_BY_PROVIDER_EVIDENCE');
  await cleanup(report.runId, resolveRoot);
  await assert.rejects(compare(report.runId, resolveRoot));
  await writeFile(evidence, JSON.stringify({ payload, signature }));
  const grant = run('icacls.exe', [evidence, '/grant', '*S-1-1-0:(R)']);
  assert.equal(grant.status, 0);
  assert.equal(acl('Verify').status, 1);
});

test('F02 window attribution requires complete exact Usage and preserves observed deltas', async () => {
  const example = require('./fixtures/upstream-direct/report.example.json');
  const valid = total => ({ state: 'valid', inputTokens: total, outputTokens: '0', totalTokens: total });
  const unknown = state => ({ state, inputTokens: null, outputTokens: null, totalTokens: null });
  const run = (values, synthetic = false) => ({
    ...example, synthetic, attemptedCount: values.length,
    ...(synthetic ? {} : {
      schemaVersion: 3, stage: 'direct-application-api', independentEvidenceAvailability: 'WINDOW_ONLY',
      limitations: ['RESPONSE_USAGE_ONLY', 'INDEPENDENT_REVIEW_PENDING'],
    }),
    attempts: values.map((usage, index) => ({
      ...example.attempts[0], workload: index ? 'B204' : 'B203', usage,
      ...(synthetic ? {} : {
        dispatchedAt: example.startedAt, completedAt: example.endedAt,
        streamEvents: index ? { data: 3, text: 1, terminal: 1 } : null,
        ...(index ? { dispatchedAt: example.endedAt } : {}),
      }),
    })),
  });
  const window = {
    providerAlias: example.providerAlias, scopeAlias: example.scopeAlias, modelAlias: example.modelAlias,
    start: example.startedAt, end: '2026-11-28T14:00:01.000Z',
    accountedAt: '2026-11-28T14:00:02.000Z', reportedAt: '2026-11-28T14:00:03.000Z',
    collectedAt: '2026-11-28T14:00:04.000Z', initial: '100', unit: 'TOKENS',
    otherActivity: false, reset: false, reportingComplete: true, rounded: false,
  };
  const cases = [
    ['reviewer zero mismatch', [valid('0'), valid('12')], { final: '100' }, 'INCONCLUSIVE', '0'],
    ['matching positive', [valid('0'), valid('12')], { final: '112' }, 'SUPPORTED_BY_CORRELATED_OBSERVATION', '12'],
    ['positive mismatch', [valid('1'), valid('12')], { final: '112' }, 'INCONCLUSIVE', '12'],
    ['exact beyond safe integer', [valid('9007199254740993'), valid('1')],
      { initial: '90071992547409930', final: '99079191802150924' }, 'SUPPORTED_BY_CORRELATED_OBSERVATION', '9007199254740994'],
    ...['missing', 'invalid', 'conflicting', 'incomplete'].map(state =>
      [state, [valid('12'), unknown(state)], { final: '112' }, 'INCONCLUSIVE', '12']),
    ['empty attempts', [], { final: '100' }, 'INCONCLUSIVE', '0'],
    ['matching zero', [valid('0'), valid('0')], { final: '100' }, 'INCONCLUSIVE', '0'],
    ['unrelated activity', [valid('12')], { final: '112', otherActivity: true }, 'INCONCLUSIVE', null],
    ['synthetic match', [valid('12')], { final: '112' }, 'NOT_VERIFIED', '12', true],
    ['synthetic mismatch', [valid('12')], { final: '100' }, 'NOT_VERIFIED', '0', true],
  ];
  for (const [name, usage, overrides, confidence, delta, synthetic] of cases) {
    const report = run(usage, synthetic);
    const result = await compareEvidence(null, report, { ...window, ...overrides },
      { mode: 'window', at: Date.parse(window.collectedAt) });
    const observed = name === 'matching zero' || confidence === 'SUPPORTED_BY_CORRELATED_OBSERVATION' ||
      name === 'synthetic match';
    assert.equal(result.attributionConfidence, confidence, name);
    assert.equal(result.delta, delta, name);
    assert.equal(result.observation, observed ? 'WINDOW_OBSERVED' : 'WINDOW_INCONCLUSIVE', name);
  }
});
