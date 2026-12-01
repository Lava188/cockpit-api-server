// All LOCAL_REAL execution tests replace the Ollama transport with a disposable HTTP mock.
// Terminal streams below are fixtures; they do not establish human or Owner identity.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { randomUUID } = require('node:crypto');
const { PassThrough } = require('node:stream');
const { mkdtemp, rm, chmod, symlink, link, readFile, writeFile, cp, mkdir, rename } = require('node:fs/promises');
const { join, resolve } = require('node:path');
const { spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const local = require('./upstream-direct/local-real.cjs');
const { canonical } = require('./upstream-direct/authorization.cjs');
const { setup, runLocalReal, waitUsage, readGatewayStream } = require('./upstream-gateway/runner.cjs');
const ACK = 'SHOP_TNS_TEST_OK';
const usage = { input_tokens: 25, output_tokens: 6, total_tokens: 31 };
const linux = process.platform === 'linux';
const linuxLedger = { skip: !linux && 'Requires Linux ownership, private permissions and no-follow ledger semantics' };
const linuxRuntime = { skip: !linux && 'LOCAL_REAL transport requires Linux /proc memory and pressure probes' };
const terminalDenial = linux ? /^LOCAL_REAL_INTERACTIVE_TERMINAL_REQUIRED\s*$/ : /^LOCAL_REAL_LINUX_REQUIRED\s*$/;

async function mockOllama(t, { quality = 'valid', answer = ACK, runtime = {}, gate } = {}) {
  const p = await import('../dist/gateway/local-real.js');
  const { UpstreamPolicy } = await import('../dist/sources/upstream-policy.js');
  const requests = [], probes = [];
  const frame = value => 'event: ' + value.type + '\ndata: ' + JSON.stringify(value) + '\n\n';
  const server = createServer(async (req, res) => {
    const parts = []; for await (const part of req) parts.push(part);
    const body = JSON.parse(Buffer.concat(parts)); requests.push(body);
    assert.deepEqual(canonical(body), canonical(p.localRealBody(body.stream, true)));
    if (quality === 'timeout') return;
    if (quality === 'redirect') return res.writeHead(302, { location: 'http://127.0.0.1:11434/v1/responses' }).end();
    const data = { id: 'resp_' + randomUUID(), object: 'response', status: 'completed', model: p.localRealModels.upstream,
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: answer }] }],
      usage: quality === 'missing' ? undefined : quality === 'invalid' ? { ...usage, total_tokens: 99 } : usage };
    if (!body.stream) return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(data));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(frame({ type: 'response.created', sequence_number: 0, response: { ...data, status: 'in_progress', usage: null } }));
    res.write(frame({ type: 'response.output_text.delta', sequence_number: 1, delta: answer }));
    if (gate) await gate.promise; else await delay(10);
    if (quality !== 'incomplete') res.write(frame({ type: 'response.completed', sequence_number: 2, response: data }));
    res.end();
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(async () => { gate?.resolve(); server.closeAllConnections(); await new Promise(r => server.close(r)); });
  const base = 'http://127.0.0.1:' + server.address().port + '/v1';
  const policy = new UpstreamPolicy({ SOURCE_INTERNAL_ENDPOINTS: JSON.stringify([{ baseUrl: base, addresses: ['127.0.0.1'] }]) });
  const originalRequest = UpstreamPolicy.prototype.request;
  t.mock.method(UpstreamPolicy.prototype, 'request', function(endpoint, credential, signal, body, deadline, observe, scope) {
    assert.equal(endpoint, p.localRealEndpoint); assert.equal(scope, undefined);
    return originalRequest.call(policy, base, credential, signal, body, deadline, observe);
  });
  const originalFetch = global.fetch;
  t.mock.method(global, 'fetch', async (url, options) => {
    if (String(url).startsWith('http://127.0.0.1:11434/api/')) {
      assert.equal(options.method ?? 'GET', 'GET');
      const route = String(url).split('/').at(-1);
      probes.push(route);
      const values = { version: { version: p.localRealVersion },
        tags: { models: [{ name: p.localRealModels.upstream, digest: p.localRealDigest, details: { quantization_level: 'Q4_K_M' } }] },
        ps: { models: [] }, ...runtime };
      return new Response(JSON.stringify(values[route]), { headers: { 'content-type': 'application/json' } });
    }
    assert.equal(new URL(url).hostname, '127.0.0.1');
    return originalFetch(url, options);
  });
  return { p, requests, probes };
}

async function planFixture(stage = 'B2') {
  return { bundle: { plan: await local.createPlan(stage) } };
}

// Exercise the actual readline path with test terminal streams; no real Ollama.
async function confirmation(plan, { response, signal = new AbortController().signal, tty = true,
  outputTTY = true, eof = false, cancel = false } = {}) {
  const input = new PassThrough(), output = new PassThrough();
  input.isTTY = tty; output.isTTY = outputTTY;
  let displayed = '';
  output.on('data', bytes => {
    displayed += bytes.toString();
    if (displayed.endsWith('> ')) setImmediate(() => {
      if (cancel) input.write('\x03');
      else if (eof) input.end();
      else input.write((response ?? 'APPROVE ' + local.hash(plan)) + '\n');
    });
  });
  try { return { receipt: await local.confirmPlan(plan, plan.stage, signal, input, output), displayed }; }
  finally { input.destroy(); output.destroy(); }
}

function interceptCommits(target, callback) {
  return pool => ({ query: pool.query.bind(pool), async connect() {
    const c = await pool.connect(); let step;
    return { release: c.release.bind(c), async query(sql, args) {
      if (sql.includes('gateway_smoke.admit')) step = 'admit';
      if (sql.includes('gateway_smoke.claim')) step = 'claim';
      const result = await c.query(sql, args);
      if (sql === 'COMMIT' && step === target) await callback();
      return result;
    } };
  } });
}
async function gateway(t, options = {}) {
  const plan = await local.createPlan('B3');
  const h = await setup({ localPlan: plan, ...options }); t.after(h.close); await h.start(); return h;
}

test('B.4 local authorization requires exact interactive confirmation and cannot authorize another stage', async t => {
  const { bundle } = await planFixture();
  assert.equal(await local.verifyBundle(bundle, 'B2'), local.hash(bundle.plan));
  const { receipt, displayed } = await confirmation(bundle.plan);
  assert.ok(displayed.includes(JSON.stringify(canonical(bundle.plan), null, 2)));
  assert.ok(displayed.includes(local.hash(bundle.plan)));
  assert.ok(displayed.includes(bundle.plan.implementationSha256));
  assert.ok(receipt);
  await assert.rejects(local.verifyBundle({ ...bundle, ownerSignature: 'not-an-approval' }, 'B2'), /PLAN_DOCUMENT/);
  await assert.rejects(local.verifyBundle(bundle, 'B3'), /PLAN_BINDING/);
  await assert.rejects(local.verifyBundle(bundle, 'B2', Date.parse(bundle.plan.validUntil)), /EXPIRED/);
});

test('B.4 confirmed approval is consumed only once by the private ledger', linuxLedger, async t => {
  const { bundle } = await planFixture();
  const { receipt } = await confirmation(bundle.plan);
  const root = await mkdtemp(join(require('node:os').tmpdir(), 'b4-confirm-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const signal = new AbortController().signal;
  await local.consumeConfirmed(root, bundle.plan, 'B2', receipt, signal);
  await assert.rejects(local.consumeConfirmed(root, bundle.plan, 'B2', receipt, signal), /CONFIRMATION_REQUIRED/);
  const again = await confirmation(bundle.plan);
  await assert.rejects(local.consumeConfirmed(root, bundle.plan, 'B2', again.receipt, signal), /CONSUMED/);
});

test('B.4 plan binds mode, endpoint, runtime, model/digest, alias, payload, expiry and resources', async () => {
  const plan = await local.createPlan('B2');
  for (const [key, value] of Object.entries({ mode: 'MOCK', endpoint: 'http://localhost:11434/v1', runtimeVersion: '0.24.1',
    model: 'qwen2.5:3b', modelDigest: '0'.repeat(64), publicModel: 'other', purpose: 'remote', contextLength: 4096,
    cloud: true, concurrency: 2, implementationSha256: '0'.repeat(64), identityPolicy: 'SYNTHETIC_FIXTURE' })) {
    await assert.rejects(local.validatePlan({ ...plan, [key]: value }, 'B2'), /PLAN_BINDING/);
  }
  for (const mutate of [b => { b.workloads[0].reasoning.effort = 'high'; }, b => { b.workloads[0].input = 'different'; },
    b => { b.workloads[1].max_output_tokens = 33; }, b => { b.workloads[0].tools = []; }]) {
    const b = structuredClone(plan); mutate(b); await assert.rejects(local.validatePlan(b, 'B2'), /PLAN_BINDING/);
  }
});

test('B.4 Linux private files and existing single-use ledger reject replay, links and insecure permissions', linuxLedger, async t => {
  const parent = require('node:os').tmpdir();
  const root = await mkdtemp(join(parent, 'b4-private-')); t.after(() => rm(root, { recursive: true, force: true }));
  const plan = await local.createPlan('B2');
  await local.privateWrite(root, 'document.json', { public: true });
  assert.deepEqual(await local.privateDocument(root, 'document.json'), { public: true });
  await symlink(join(root, 'document.json'), join(root, 'linked.json'));
  await assert.rejects(local.privateDocument(root, 'linked.json'));
  await link(join(root, 'document.json'), join(root, 'hard.json'));
  await assert.rejects(local.privateDocument(root, 'hard.json'), /PRIVATE_FILE/);
  await chmod(join(root, 'document.json'), 0o644);
  await assert.rejects(local.privateDocument(root, 'document.json'), /PRIVATE_FILE/);
  const outcomes = await Promise.allSettled([local.consume(root, plan), local.consume(root, plan)]);
  assert.equal(outcomes.filter(x => x.status === 'fulfilled').length, 1);
  await assert.rejects(local.consume(root, plan), /CONSUMED/);
  await assert.rejects(local.consume(root, { ...plan, runId: randomUUID() }), /CONSUMED/);
  await assert.rejects(local.consume(root, { ...plan, operatorApprovalRef: randomUUID() }), /CONSUMED/);
});

test('B.4 existing launchers fail closed without operator approval; remote execute remains disabled', () => {
  for (const runner of ['upstream-direct', 'upstream-gateway']) {
    for (const [command, expected] of [['local-real-execute', terminalDenial],
      ['execute', /EXTERNAL_EXECUTION_DISABLED/]]) {
      const result = spawnSync(process.execPath, [join(__dirname, runner, 'runner.cjs'), command],
        { env: {}, encoding: 'utf8', timeout: 5000 });
      assert.equal(result.status, 1); assert.match(result.stderr, expected);
    }
  }
});

test('B.4 B.2 LOCAL_REAL path uses corrected JSON/SSE, two handoffs and normalized response Usage (mock transport)', linuxRuntime, async t => {
  const { requests } = await mockOllama(t);
  const report = await local.runDirectLocal(await local.createPlan('B2'), new AbortController().signal);
  assert.equal(report.verdict, 'PASS'); assert.equal(report.mode, 'LOCAL_REAL'); assert.equal(report.synthetic, false);
  assert.equal(report.providerUsage, 'NOT_VERIFIED'); assert.equal(report.attemptedCount, 2); assert.equal(requests.length, 2);
  assert.deepEqual(requests.map(b => b.reasoning), [{ effort: 'none' }, { effort: 'none' }]);
  assert.deepEqual(report.attempts.map(a => a.usage.totalTokens), ['31', '31']);
  assert.ok(!Object.hasOwn(report.attempts[0], 'delivery'));
  assert.notEqual(report.attempts[1].delivery.classification, 'INVALID_OR_INCOMPLETE');
  assert.ok(report.attempts[1].delivery.terminalMs >= report.attempts[1].delivery.firstTextMs);
});

for (const quality of ['missing', 'invalid', 'redirect']) {
  test('B.4 B.2 stops after one ' + quality + ' response without retry or SSE', linuxRuntime, async t => {
    const { requests } = await mockOllama(t, { quality });
    const report = await local.runDirectLocal(await local.createPlan('B2'), new AbortController().signal);
    assert.equal(report.verdict, 'FAIL'); assert.equal(requests.length, 1); assert.equal(report.attempts.length, 1);
  });
}

test('B.4 adapter endpoint, profile and payload binding reject drift before POST', async t => {
  const { p, requests, probes } = await mockOllama(t);
  const { SourceCredentials } = await import('../dist/sources/credentials.js');
  const credentials = new SourceCredentials({ SOURCE_ENCRYPTION_KEYS: JSON.stringify({ b4: '11'.repeat(32) }),
    SOURCE_ENCRYPTION_VERSION: 'b4', SOURCE_FINGERPRINT_KEY: '22'.repeat(32) });
  assert.throws(() => p.createLocalRealAdapter('http://localhost:11434/v1', credentials, p.localRealProfile), /BINDING/);
  assert.throws(() => p.createLocalRealAdapter(p.localRealEndpoint, credentials, { ...p.localRealProfile, mode: 'MOCK' }), /BINDING/);
  const adapter = p.createLocalRealAdapter(p.localRealEndpoint, credentials, p.localRealProfile);
  await assert.rejects(adapter.request({ base_url: p.localRealEndpoint }, 'unused', new AbortController().signal,
    { ...p.localRealBody(false, true), max_output_tokens: 33 }, Date.now() + 10000), /PAYLOAD/);
  assert.equal(requests.length, 0);
  assert.equal(probes.length, 0);
  if (!linux) {
    await assert.rejects(adapter.request({ base_url: p.localRealEndpoint }, 'unused', new AbortController().signal,
      p.localRealBody(false, true), Date.now() + 10000), /^Error: LOCAL_REAL_LINUX_REQUIRED$/);
    assert.equal(probes.length, 0);
    assert.equal(requests.length, 0);
  }
});

test('B.4 B.3 NestJS JSON/SSE map alias and preserve Usage after Gateway/PostgreSQL restart (mock transport)', linuxRuntime, async t => {
  const { requests } = await mockOllama(t);
  const report = await runLocalReal(await local.createPlan('B3'), new AbortController().signal);
  assert.equal(report.verdict, 'PASS'); assert.equal(report.mode, 'LOCAL_REAL'); assert.equal(report.synthetic, false);
  assert.equal(report.providerUsage, 'NOT_VERIFIED'); assert.equal(report.readbackAfterRestart, true);
  assert.equal(report.admittedExecutions, 2); assert.equal(requests.length, 2);
  assert.deepEqual(report.attempts.map(a => a.usage.public_model), ['shop-tns-local-qwen3', 'shop-tns-local-qwen3']);
  assert.deepEqual(report.attempts.map(a => a.usage.total_tokens), ['31', '31']);
  assert.ok(!Object.hasOwn(report.attempts[0], 'delivery'));
  assert.notEqual(report.attempts[1].delivery.classification, 'INVALID_OR_INCOMPLETE');
  assert.ok(report.attempts[1].delivery.terminalMs >= report.attempts[1].delivery.firstTextMs);
});

test('B.4 B.3 identity isolation, payload validation, concurrent single slot and disposable SQL bindings', linuxRuntime, async t => {
  const { requests } = await mockOllama(t); const h = await gateway(t);
  const outsider = await h.addIdentity();
  for (const rawKey of ['', 'invalid']) assert.equal((await h.request('/v1/models', { rawKey })).status, 401);
  assert.equal((await h.request('/v1/responses', { rawKey: outsider.raw, body: h.workloads[0] })).status, 403);
  for (const body of [{ ...h.workloads[0], model: 'qwen3:1.7b-q4_K_M' },
    { ...h.workloads[0], reasoning: { effort: 'high' } }, { ...h.workloads[0], base_url: h.binding.baseUrl }]) {
    assert.equal((await h.request('/v1/responses', { body })).status, 400);
  }
  assert.equal((await h.request('/v1/responses', { body: h.workloads[1] })).status, 403);
  for (const change of [{ mode: 'MOCK' }, { model_digest: '0'.repeat(64) }, { runtime_version: 'wrong' },
    { base_url: 'http://127.0.0.1:9999/v1' }, { adapter_id: 'loopback-responses' }, { upstream_model: 'other' }]) {
    await assert.rejects(h.db.pool.query(`INSERT INTO gateway_smoke.runs
      SELECT (jsonb_populate_record(NULL::gateway_smoke.runs,to_jsonb(r)||$1::jsonb)).*
      FROM gateway_smoke.runs r LIMIT 1`, [JSON.stringify({ ...change, run_id: randomUUID(), approval_ref: randomUUID() })]), { code: '23514' });
  }
  const responses = await Promise.all(Array.from({ length: 4 }, () => h.request('/v1/responses', { body: h.workloads[0] })));
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 403, 403, 403]);
  await Promise.all(responses.map(r => r.text()));
  const rid = responses.find(r => r.ok).headers.get('x-request-id');
  const entry = await waitUsage(h, rid); assert.equal(entry.total_tokens, '31');
  assert.deepEqual((await (await h.request('/api/usage', { rawKey: outsider.raw })).json()).data, []);
  const { ApiKeysRepository } = await import('../dist/api-keys/api-keys.module.js');
  const { ConfigService } = await import('@nestjs/config');
  const repo = new ApiKeysRepository({ pool: h.db.pool }, new ConfigService({ API_KEY_HASH_SECRET: 'unused-test-key-secret' }));
  const connection = await h.db.pool.connect();
  try { const sibling = await repo.create(connection, h.identity.clientId); // guard accepts only actual hash secret, use SQL key binding check below
    assert.equal((await h.runtime.query('SELECT * FROM gateway_smoke.usage($1,$2,$3,2)',
      [h.binding.runId, h.identity.clientId, sibling.id])).rowCount, 0);
  } finally { connection.release(); }
  for (const table of ['sources', 'commerce_orders', 'commerce_payment_facts', 'entitlements', 'subscription_executions', 'api_requests']) {
    assert.equal((await h.db.pool.query('SELECT count(*)::int AS n FROM public.' + table)).rows[0].n, 0);
  }
  assert.equal(requests.length, 1);
});

for (const quality of ['missing', 'invalid']) {
  test('B.4 B.3 persists ' + quality + ' Usage as NULL and blocks SSE', linuxRuntime, async t => {
    const { requests } = await mockOllama(t, { quality }); const h = await gateway(t);
    const response = await h.request('/v1/responses', { body: h.workloads[0] }); await response.text();
    const entry = await waitUsage(h, response.headers.get('x-request-id'));
    assert.equal(entry.usage_state, quality); assert.deepEqual([entry.input_tokens, entry.output_tokens, entry.total_tokens], [null, null, null]);
    assert.equal((await h.request('/v1/responses', { body: h.workloads[1] })).status, 403); assert.equal(requests.length, 1);
  });
}

test('B.4 completed with empty answer cannot unlock the SSE slot', linuxRuntime, async t => {
  const { requests } = await mockOllama(t, { answer: '' }); const h = await gateway(t);
  const response = await h.request('/v1/responses', { body: h.workloads[0] }); assert.equal(response.status, 502); await response.text();
  assert.equal((await waitUsage(h, response.headers.get('x-request-id'))).status, 'failed');
  assert.equal((await h.request('/v1/responses', { body: h.workloads[1] })).status, 403); assert.equal(requests.length, 1);
});

for (const target of ['admit', 'claim']) {
  test('B.4 LOCAL_REAL lost ' + target + ' ACK keeps durable slot across restart and sends zero POSTs', async t => {
    const { requests } = await mockOllama(t); let lost = false;
    const h = await gateway(t, { wrapPool: interceptCommits(target, () => { if (!lost) { lost = true; throw new Error('Lost ACK'); } }) });
    assert.equal((await h.request('/v1/responses', { body: h.workloads[0] })).status, 503);
    assert.equal(lost, true);
    await h.closeGateway(); await h.db.restart(); await h.start();
    assert.equal((await h.request('/v1/responses', { body: h.workloads[0] })).status, 403);
    const { rows: [row] } = await h.db.pool.query('SELECT dispatch_id,finalized_at FROM gateway_smoke.executions');
    assert.equal(row.dispatch_id !== null, target === 'claim'); assert.equal(row.finalized_at, null);
    assert.equal(requests.length, 0);
  });
}

test('B.4 cancellation and revocation between admission/claim never retry or dispatch', async t => {
  const { requests } = await mockOllama(t); let h;
  h = await gateway(t, { wrapPool: interceptCommits('admit', () => h.revoke()) });
  assert.equal((await h.request('/v1/responses', { body: h.workloads[0] })).status, 403);
  assert.equal(requests.length, 0);
  const controller = new AbortController(); controller.abort();
  const report = await local.runDirectLocal(await local.createPlan('B2'), controller.signal);
  assert.equal(report.verdict, 'FAIL'); assert.equal(report.attemptedCount, 0); assert.equal(requests.length, 0);
});

test('B.4 local adapter is unreachable from the ordinary application dependency graph; MOCK stays restricted', async t => {
  const seen = new Set();
  async function walk(file) {
    if (seen.has(file)) return; seen.add(file);
    const source = await readFile(file, 'utf8');
    for (const match of source.matchAll(/from ['"]([^'"]+)['"]/g)) {
      if (match[1].startsWith('.')) await walk(resolve(require('node:path').dirname(file), match[1].replace(/\.js$/, '.ts')));
    }
  }
  await walk(resolve('src/app.module.ts'));
  assert.ok(![...seen].some(p => /local-real|smoke-application|smoke-execution/.test(p)));
  const h = await setup(); t.after(h.close); await h.start();
  const p = await import('../dist/gateway/local-real.js');
  assert.equal((await h.request('/v1/responses', { body: p.localRealBody(false) })).status, 400);
  assert.equal(h.requests.length, 0);
});

test('B.4 B.2 cancellation after mock handoff sends one POST and cannot start SSE', linuxRuntime, async t => {
  const { requests } = await mockOllama(t, { quality: 'timeout' });
  const report = await local.runDirectLocal(await local.createPlan('B2'), AbortSignal.timeout(150));
  assert.equal(report.verdict, 'FAIL'); assert.equal(report.attempts.length, 1); assert.equal(requests.length, 1);
  assert.equal(report.attempts[0].usage.state, 'incomplete');
});

test('B.4 truncated mock SSE keeps incomplete Usage and fails the local run', linuxRuntime, async t => {
  const { requests } = await mockOllama(t, { quality: 'incomplete' });
  const report = await local.runDirectLocal(await local.createPlan('B2'), new AbortController().signal);
  assert.equal(report.verdict, 'FAIL'); assert.equal(requests.length, 2);
  assert.equal(report.attempts[1].usage.state, 'incomplete');
  assert.equal(report.attempts[1].delivery.classification, 'INVALID_OR_INCOMPLETE');
});

test('B.4 runtime version, model digest and loaded context drift are detected by GET probes before handoff', linuxRuntime, async t => {
  const p = await import('../dist/gateway/local-real.js');
  for (const runtime of [
    { version: { version: 'wrong' } },
    { tags: { models: [{ name: p.localRealModels.upstream, digest: '0'.repeat(64), details: { quantization_level: 'Q4_K_M' } }] } },
    { ps: { models: [{ name: p.localRealModels.upstream, digest: p.localRealDigest, context_length: 4096, size_vram: 0 }] } },
  ]) await t.test('rejects ' + Object.keys(runtime)[0], async child => {
    const { requests } = await mockOllama(child, { runtime });
    await assert.rejects(p.inspectLocalRuntime(new AbortController().signal), /LOCAL_REAL_RUNTIME_IDENTITY_MISMATCH/);
    const report = await local.runDirectLocal(await local.createPlan('B2'), new AbortController().signal);
    assert.equal(report.verdict, 'FAIL'); assert.equal(requests.length, 0);
  });
});

test('B.4 failed Gateway workload returns sanitized durable metadata without SSE or automatic retry', linuxRuntime, async t => {
  const { requests } = await mockOllama(t, { answer: '' });
  const report = await runLocalReal(await local.createPlan('B3'), new AbortController().signal);
  assert.equal(report.verdict, 'FAIL'); assert.equal(requests.length, 1);
  assert.equal(report.executionSnapshot.length, 1); assert.equal(report.executionSnapshot[0].status, 'failed');
  assert.equal(report.executionSnapshot[0].total_tokens, null); assert.equal(report.readbackAfterRestart, false);
});

test('B.4 LOCAL_REAL SSE adapter delivers text while mock terminal is still gated', linuxRuntime, async t => {
  const gate = Promise.withResolvers(); const { requests } = await mockOllama(t, { gate }); const h = await gateway(t);
  const json = await h.request('/v1/responses', { body: h.workloads[0] }); await json.text();
  await waitUsage(h, json.headers.get('x-request-id'));
  const response = await h.request('/v1/responses', { body: h.workloads[1], signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200);
  let received = ''; const decoder = new TextDecoder(); const reader = response.body.getReader();
  while (!received.includes('response.output_text.delta')) {
    const next = await reader.read(); assert.equal(next.done, false); received += decoder.decode(next.value, { stream: true });
  }
  assert.ok(received.includes(ACK)); assert.ok(!received.includes('response.completed'));
  gate.resolve();
  for (;;) { const next = await reader.read(); if (next.done) break; received += decoder.decode(next.value, { stream: true }); }
  received += decoder.decode(); assert.ok(received.includes('response.completed'));
  assert.equal((await waitUsage(h, response.headers.get('x-request-id'))).total_tokens, '31');
  assert.equal(requests.length, 2);
});


test('B.4 B.2 response reading is aborted at approval expiry, not only at the per-request timeout', { ...linuxRuntime, timeout: 5000 }, async t => {
  const { requests } = await mockOllama(t, { quality: 'timeout' });
  const plan = await local.createPlan('B2');
  // Simulates a verified plan whose remaining lifetime shortened during preflight.
  plan.validUntil = new Date(Date.now() + 500).toISOString();
  const start = performance.now();
  const report = await local.runDirectLocal(plan, new AbortController().signal);
  assert.ok(performance.now() - start < 3000);
  assert.equal(report.verdict, 'FAIL'); assert.equal(requests.length, 1);
  assert.equal(report.attempts.length, 1); assert.equal(report.attempts[0].outcome, 'timeout');
  assert.equal(report.attempts[0].usage.state, 'incomplete');
});


test('B4-F01 execution dependency changes invalidate prepared and confirmed plans; fixtures restore exactly', async t => {
  const { bundle } = await planFixture();
  const originalDigest = await local.implementationDigest();
  for (const path of ['test/upstream-harness/controls.cjs', 'test/upstream-harness/evidence.cjs',
    'test/upstream-direct/report.cjs', 'test/upstream-gateway/authority-v1.sql',
    'test/helpers.cjs', 'migrations/024_subscription_monitoring_safety.sql',
    'dist/gateway/smoke-execution.js', 'test/fixtures/upstream-direct/report.schema.json']) {
    await t.test(path, async () => {
      const bytes = await readFile(path);
      const { receipt } = await confirmation(bundle.plan);
      try {
        await writeFile(path, Buffer.concat([bytes, Buffer.from('\n ')]));
        await assert.rejects(local.validatePlan(bundle.plan, 'B2'), /PLAN_BINDING/);
        await assert.rejects(local.verifyBundle(bundle, 'B2'), /PLAN_BINDING/);
        await assert.rejects(local.consumeConfirmed('/unused-test-root', bundle.plan, 'B2', receipt,
          new AbortController().signal), /PLAN_BINDING/);
      } finally { await writeFile(path, bytes); }
      assert.deepEqual(await readFile(path), bytes);
      assert.equal(await local.verifyBundle(bundle, 'B2'), local.hash(bundle.plan));
    });
  }
  assert.equal(await local.implementationDigest(), originalDigest);
});

test('B4-F01 manifest is deterministic and rejects missing migrations/build products and unsafe links', async t => {
  const root = await mkdtemp(join(require('node:os').tmpdir(), 'b4-fingerprint-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manifest = await local.implementationManifest();
  for (const [path] of manifest) {
    await mkdir(join(root, require('node:path').dirname(path)), { recursive: true });
    await cp(path, join(root, path));
  }
  assert.deepEqual(await local.implementationManifest(root), manifest);
  assert.deepEqual(manifest.map(x => x[0]), manifest.map(x => x[0]).sort());
  for (const path of ['migrations/001_initial.sql', 'dist/gateway/local-real.js']) {
    const target = join(root, path), saved = target + '.saved';
    await rename(target, saved);
    try { await assert.rejects(local.implementationManifest(root), /ENOENT/); }
    finally { await rename(saved, target); }
  }
  const target = join(root, 'test/upstream-harness/controls.cjs'), saved = target + '.saved';
  await rename(target, saved);
  try {
    await symlink(saved, target);
    await assert.rejects(local.implementationManifest(root), /IMPLEMENTATION_LINK/);
    await rm(target); await link(saved, target);
    await assert.rejects(local.implementationManifest(root), /IMPLEMENTATION_FILE/);
  } finally { await rm(target, { force: true }); await rename(saved, target); }
  const directory = join(root, 'test/upstream-harness');
  await rename(directory, directory + '.saved'); await symlink(directory + '.saved', directory);
  try { await assert.rejects(local.implementationManifest(root), /IMPLEMENTATION_DIRECTORY/); }
  finally { await rm(directory); await rename(directory + '.saved', directory); }
  assert.deepEqual(await local.implementationManifest(root), manifest);
});

for (const boundary of ['separate', 'buffered', 'truncated']) {
  test('B4-F02 both runner parsers report actual receive boundaries: ' + boundary, async t => {
    const { deliveryObservation } = require('./upstream-direct/delivery.cjs');
    const { attemptDirect } = require('./upstream-direct/runner.cjs');
    const { createBudget } = require('./upstream-harness/controls.cjs');
    const model = 'qwen3:1.7b-q4_K_M';
    const terminal = { id: 'resp_delivery_fixture', object: 'response', status: 'completed', model,
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: ACK }] }], usage };
    const frame = event => 'data: ' + JSON.stringify(event) + '\n\n';
    const text = frame({ type: 'response.output_text.delta', sequence_number: 0, delta: ACK });
    const end = frame({ type: 'response.completed', sequence_number: 1, response: terminal });
    const expected = boundary === 'separate' ? 'INCREMENTAL_DELIVERY_OBSERVED' :
      boundary === 'buffered' ? 'ORDERED_SSE_INCREMENTAL_NOT_ESTABLISHED' : 'INVALID_OR_INCOMPLETE';
    for (const stage of ['B2', 'B3']) await t.test(stage, async () => {
      const gate = Promise.withResolvers();
      let sent = false;
      const response = new Response(new ReadableStream({ async pull(controller) {
        if (sent) { await gate.promise; controller.enqueue(Buffer.from(end)); controller.close(); return; }
        sent = true;
        controller.enqueue(Buffer.from(text + (boundary === 'buffered' ? end : '')));
        if (boundary !== 'separate') controller.close();
      } }), { headers: { 'content-type': 'text/event-stream' } });
      let result;
      if (stage === 'B2') {
        const budget = createBudget({ requestCount: 2, maxOutputTokens: 32, maxDurationMs: 30000 });
        try {
          const signal = new AbortController().signal;
          result = (await attemptDirect({ policy: { request: async (...args) => { args[5]({ status: 200 }); return response; } },
            base: 'http://127.0.0.1:11434/v1', plan: { limits: { maxOutputTokens: 32 }, maxInputBytes: 64, requestTimeoutMs: 5000 },
            model, workload: 'B204', key: Buffer.alloc(32), budget, parentSignal: signal, runSignal: signal,
            runDeadline: Date.now() + 5000, releaseTerminal: gate.resolve, credential: 'fixture-only', deliveryEvidence: true })).delivery;
        } finally { budget.stop(); gate.resolve(); }
      } else {
        const started = performance.now(), delivery = deliveryObservation(started);
        let valid = false;
        try {
          const observed = await readGatewayStream(response, { started, releaseTerminal: gate.resolve, delivery });
          assert.equal(observed.terminal.status, 'completed'); valid = true;
        } catch (error) { assert.equal(boundary, 'truncated'); assert.match(error.message, /EOF mismatch/); }
        finally { gate.resolve(); }
        result = delivery.summary(valid);
      }
      assert.equal(result.classification, expected);
      assert.equal(result.firstTextChunk, 1);
      assert.equal(result.terminalChunk, boundary === 'truncated' ? null : boundary === 'separate' ? 2 : 1);
      assert.equal(result.textInEarlierReceive, boundary === 'separate');
      assert.ok(result.firstTextMs >= 0);
      if (boundary !== 'truncated') assert.ok(result.terminalMs >= result.firstTextMs);
      assert.ok(!JSON.stringify(result).includes(ACK));
    });
  });
}

test('B.4 interactive approval denies empty, invalid, EOF, cancellation and noninteractive streams', async t => {
  const plan = await local.createPlan('B2');
  for (const [options, error] of [
    [{ response: '' }, /CONFIRMATION_DENIED/],
    [{ response: 'yes' }, /CONFIRMATION_DENIED/],
    [{ response: 'APPROVE ' + '0'.repeat(64) }, /CONFIRMATION_DENIED/],
    [{ eof: true }, /CONFIRMATION_EOF/],
    [{ cancel: true }, /CONFIRMATION_CANCELLED/],
    [{ tty: false }, /INTERACTIVE_TERMINAL_REQUIRED/],
    [{ outputTTY: false }, /INTERACTIVE_TERMINAL_REQUIRED/],
  ]) await assert.rejects(confirmation(plan, options), error);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(confirmation(plan, { signal: controller.signal }), /Abort/);
  const input = new PassThrough(), output = new PassThrough();
  input.isTTY = output.isTTY = true;
  const interrupted = new AbortController();
  output.on('data', bytes => {
    if (bytes.toString().endsWith('> ')) setImmediate(() => interrupted.abort());
  });
  const waiting = local.confirmPlan(plan, 'B2', interrupted.signal, input, output);
  await assert.rejects(waiting, /CONFIRMATION_CANCELLED/);
  input.destroy(); output.destroy();
});

test('B.4 confirmation expires after 60 seconds including time spent waiting at the prompt', async t => {
  const plan = await local.createPlan('B2');
  const { receipt } = await confirmation(plan);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 60001);
  await assert.rejects(local.consumeConfirmed('/unused-test-root', plan, 'B2', receipt,
    new AbortController().signal), /CONFIRMATION_EXPIRED/);
});

test('B.4 unanswered terminal prompt times out with default deny', async t => {
  const plan = await local.createPlan('B2');
  const input = new PassThrough(), output = new PassThrough();
  input.isTTY = output.isTTY = true;
  const shown = Promise.withResolvers();
  output.on('data', bytes => { if (bytes.toString().endsWith('> ')) shown.resolve(); });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const waiting = local.confirmPlan(plan, 'B2', new AbortController().signal, input, output);
  const rejected = assert.rejects(waiting, /CONFIRMATION_EXPIRED/);
  await shown.promise;
  // Timer creation follows the synchronous write that resolved shown.
  t.mock.timers.tick(60001);
  await rejected;
  input.destroy(); output.destroy();
});

test('B.4 confirmation rejects changed plan, stage, forged receipt, expiry and aborted execution before ledger', async t => {
  const plan = await local.createPlan('B2'), signal = new AbortController().signal;
  for (const mutate of [p => { p.operatorApprovalRef = randomUUID(); }, p => { p.runId = randomUUID(); },
    p => { p.workloads[0].input = 'different'; }, p => { p.endpoint = 'https://api.openai.com/v1'; }]) {
    const { receipt } = await confirmation(plan), changed = structuredClone(plan); mutate(changed);
    await assert.rejects(local.consumeConfirmed('/unused-test-root', changed, 'B2', receipt, signal), /CONFIRMATION_REQUIRED/);
  }
  const { receipt } = await confirmation(plan);
  await assert.rejects(local.consumeConfirmed('/unused-test-root', plan, 'B3', receipt, signal), /CONFIRMATION_REQUIRED/);
  await assert.rejects(local.consumeConfirmed('/unused-test-root', plan, 'B2', {}, signal), /CONFIRMATION_REQUIRED/);
  const cancelled = await confirmation(plan), controller = new AbortController(); controller.abort();
  await assert.rejects(local.consumeConfirmed('/unused-test-root', plan, 'B2', cancelled.receipt, controller.signal), /Abort/);
  const expired = await confirmation(plan), now = Date.now();
  t.mock.method(Date, 'now', () => Date.parse(plan.validUntil));
  await assert.rejects(local.consumeConfirmed('/unused-test-root', plan, 'B2', expired.receipt, signal), /EXPIRED/);
  t.mock.restoreAll();
  assert.ok(Date.now() >= now);
});

test('B.4 LOCAL_REAL terminal approval cannot validate remote scope or remote provider authorization', async () => {
  const { verifyExecution } = require('./upstream-direct/external.cjs');
  const plan = await local.createPlan('B2');
  for (const change of [{ endpoint: 'https://api.openai.com/v1' }, { mode: 'REMOTE' },
    { purpose: 'shop-tns-b2-direct-execute-v1' }, { endpoint: 'http://127.0.0.1:9999/v1' }]) {
    await assert.rejects(confirmation({ ...plan, ...change }), /PLAN_BINDING/);
  }
  const { receipt } = await confirmation(plan);
  await assert.rejects(verifyExecution({ plan, receipt }, {}, {}), /EXTERNAL_EXECUTION_DISABLED/);
  await assert.rejects(verifyExecution({ plan, receipt }, {}, { TEST_UPSTREAM_EXECUTION: 'OPERATOR_APPROVED' }));
});

test('B.4 CLI rejects environment approval, redirected input and --yes without opening local authority', () => {
  for (const runner of ['upstream-direct', 'upstream-gateway']) {
    for (const args of [[], ['--yes']]) {
      const result = spawnSync(process.execPath, [join(__dirname, runner, 'runner.cjs'), 'local-real-execute', ...args],
        { env: { SHOP_TNS_LOCAL_REAL: 'OPERATOR_APPROVED', CI: 'true' }, input: 'yes\n', encoding: 'utf8', timeout: 5000 });
      assert.equal(result.status, 1);
      assert.match(result.stderr, args.length ? /^LOCAL_REAL_NO_ARGUMENTS\s*$/ : terminalDenial);
    }
  }
});
