const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { join } = require('node:path');
const { setup, runMock, waitUsage } = require('./upstream-gateway/runner.cjs');

async function fixture(t, options) {
  const h = await setup(options);
  t.after(h.close);
  await h.start();
  return h;
}

function interceptCommits(target, afterCommit) {
  return pool => ({
    query: pool.query.bind(pool),
    async connect() {
      const client = await pool.connect();
      let step;
      return {
        release: client.release.bind(client),
        async query(sql, args) {
          if (sql.includes('gateway_smoke.admit')) step = 'admit';
          if (sql.includes('gateway_smoke.claim')) step = 'claim';
          const result = await client.query(sql, args);
          if (sql === 'COMMIT' && step === target) await afterCommit();
          return result;
        },
      };
    },
  });
}

test('B.3 HTTP JSON and gated SSE use the pinned source and persist Usage across PostgreSQL and Gateway restart', async () => {
  const report = await runMock();
  assert.equal(report.verdict, 'PASS');
  assert.equal(report.providerUsage, 'NOT_VERIFIED');
  assert.equal(report.readbackAfterRestart, true);
  assert.equal(report.observedPosts, 2);
  const [json, sse] = report.attempts;
  assert.deepEqual([json.workload, sse.workload], ['JSON', 'SSE']);
  assert.ok(sse.firstTextMs >= sse.firstEventMs && sse.totalMs >= sse.firstTextMs);
  assert.notEqual(json.usage.execution_id, sse.usage.execution_id);
  assert.notEqual(json.usage.request_id, sse.usage.request_id);
  assert.equal(json.usage.source_id, sse.usage.source_id);
  assert.equal(json.usage.credential_revision_id, sse.usage.credential_revision_id);
  assert.deepEqual(report.attempts.map(row => row.usage.total_tokens), ['5', '5']);
});

test('B.3 single-slot concurrent HTTP admission, replay and immutable outcomes', async t => {
  const h = await fixture(t);
  const responses = await Promise.all(Array.from({ length: 8 }, () =>
    h.request('/v1/responses', { body: h.workloads[0] })));
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 403, 403, 403, 403, 403, 403, 403]);
  await Promise.all(responses.map(response => response.text()));
  const requestId = responses.find(response => response.ok).headers.get('x-request-id');
  const entry = await waitUsage(h, requestId);
  const { rows: [x] } = await h.db.pool.query('SELECT * FROM gateway_smoke.executions');
  assert.equal(entry.execution_id, x.execution_id);
  const params = [x.run_id, x.request_id, x.execution_id, x.process_id, x.dispatch_id, x.status, x.reason,
    x.http_status, x.upstream_http_status, x.duration_ms, x.usage_state, x.input_tokens, x.output_tokens, x.total_tokens, null];
  const sql = 'SELECT gateway_smoke.record($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) AS saved';
  assert.equal((await h.runtime.query(sql, params)).rows[0].saved, true);
  assert.equal((await h.runtime.query(sql, params.with(9, x.duration_ms + 1))).rows[0].saved, false);
  assert.equal((await h.runtime.query(sql, params.with(3, randomUUID()))).rows[0].saved, false);
  await assert.rejects(h.db.pool.query('UPDATE gateway_smoke.executions SET duration_ms=duration_ms+1'), { code: '23514' });
  assert.deepEqual(await waitUsage(h, requestId), entry);
  assert.equal((await h.runtime.query('SELECT * FROM gateway_smoke.claim($1,$2,$3,$4,$5,$6)',
    [x.run_id, x.request_id, x.execution_id, x.process_id, x.body_sha256, h.binding.planDigest])).rowCount, 0);
  assert.equal((await h.request('/v1/responses', { body: h.workloads[0] })).status, 403);
  assert.equal(h.requests.length, 1);
});

test('B.3 authenticated read-only discovery, guard expiry and key/customer isolation', async t => {
  const h = await fixture(t);
  for (const rawKey of ['', 'malformed', 'gw_' + 'a'.repeat(43)]) {
    assert.equal((await h.request('/v1/models', { rawKey })).status, 401);
  }
  const outsider = await h.addIdentity();
  const outsiderOptions = { rawKey: outsider.raw };
  assert.deepEqual((await (await h.request('/v1/models', outsiderOptions)).json()).data, []);
  assert.deepEqual((await (await h.request('/api/usage', outsiderOptions)).json()).data, []);
  assert.equal((await h.request('/v1/responses', { ...outsiderOptions, body: h.workloads[0] })).status, 403);
  const catalog = await h.request('/v1/models');
  assert.equal(catalog.status, 200);
  assert.deepEqual((await catalog.json()).data.map(model => model.id), [h.workloads[0].model]);
  assert.equal((await h.request('/v1/responses', { body: h.workloads[1] })).status, 403);
  assert.equal((await h.request('/v1/responses', { body: { ...h.workloads[0], base_url: h.upstream.baseUrl } })).status, 400);
  assert.equal((await h.db.pool.query('SELECT 1 FROM gateway_smoke.executions')).rowCount, 0);
  await h.db.pool.query("UPDATE public.api_keys SET expires_at=clock_timestamp()-interval '1 sec' WHERE id=$1", [h.identity.id]);
  assert.equal((await h.request('/v1/responses', { body: h.workloads[0] })).status, 401);
  await h.db.pool.query("UPDATE public.api_keys SET expires_at=NULL,revoked_at=clock_timestamp() WHERE id=$1", [h.identity.id]);
  assert.equal((await h.request('/api/usage')).status, 401);
  assert.equal(h.requests.length, 0);
});

test('B.3 local role boundaries and commerce tables remain unmodified', async t => {
  const h = await fixture(t);
  for (const [role, sql] of [
    [h.runtime, 'SELECT credential FROM gateway_smoke.runs'],
    [h.runtime, 'UPDATE gateway_smoke.executions SET status=NULL'],
    [h.runtime, 'SELECT gateway_smoke.close_expired(NULL)'],
    [h.runtime, 'SELECT public.subscription_models_fixture(NULL,NULL,NULL)'],
    [h.operator, 'SELECT * FROM gateway_smoke.claim(NULL,NULL,NULL,NULL,NULL,NULL)'],
    [h.operator, 'DELETE FROM gateway_smoke.runs'],
  ]) await assert.rejects(role.query(sql), { code: '42501' });
  const tables = ['api_requests', 'sources', 'source_assignments', 'commerce_orders', 'commerce_payment_facts',
    'commerce_fulfillments', 'entitlements', 'credit_ledger', 'credit_reservations', 'request_billing', 'subscription_executions'];
  const snapshot = () => h.db.pool.query(tables.map(table => 'SELECT count(*) AS count FROM public.' + table).join(' UNION ALL '));
  assert.deepEqual((await snapshot()).rows.map(row => row.count), tables.map(() => '0'));
  const response = await h.request('/v1/responses', { body: h.workloads[0] });
  assert.equal(response.status, 200);
  await response.text();
  await waitUsage(h, response.headers.get('x-request-id'));
  assert.deepEqual((await snapshot()).rows.map(row => row.count), tables.map(() => '0'));
  await h.revoke();
  assert.equal((await h.request('/v1/responses', { body: h.workloads[1] })).status, 403);
  assert.equal(h.requests.length, 1);
});

for (const quality of ['zero', 'missing']) {
  test('B.3 persists ' + quality + ' Usage without inventing token counts', async t => {
    const h = await fixture(t, { quality });
    const response = await h.request('/v1/responses', { body: h.workloads[0] });
    assert.equal(response.status, 200);
    await response.text();
    const { usage_state, input_tokens, output_tokens, total_tokens } = await waitUsage(h, response.headers.get('x-request-id'));
    assert.equal(usage_state, quality === 'zero' ? 'valid' : 'missing');
    assert.deepEqual([input_tokens, output_tokens, total_tokens], Array(3).fill(quality === 'zero' ? '0' : null));
    if (quality === 'missing') {
      assert.equal((await h.request('/v1/responses', { body: h.workloads[1] })).status, 403);
      assert.equal(h.requests.length, 1);
    }
  });
}

for (const target of ['admit', 'claim']) {
  test('B.3 lost ' + target + ' COMMIT acknowledgement fails closed and recovers only metadata after restart', async t => {
    let lost = false;
    const h = await fixture(t, { maxAttemptMs: 750, wrapPool: interceptCommits(target, () => {
      if (lost) return;
      lost = true;
      throw new Error('Injected lost acknowledgement');
    }) });
    const response = await h.request('/v1/responses', { body: h.workloads[0] });
    assert.equal(response.status, 503);
    await response.text();
    assert.equal((await h.request('/v1/responses', { body: h.workloads[0] })).status, 403);
    const { rows: [x] } = await h.db.pool.query('SELECT intent_at,deadline FROM gateway_smoke.executions');
    assert.equal(x.intent_at !== null, target === 'claim');
    await h.revoke();
    await h.closeGateway();
    await h.db.restart();
    await delay(Math.max(0, x.deadline.getTime() - Date.now() + 10));
    assert.equal(await h.closeExpired(), 1);
    assert.equal(await h.closeExpired(), 0);
    const [entry] = await h.evidence();
    assert.equal(entry.reason, target === 'claim' ? 'EXECUTION_OUTCOME_UNKNOWN' : 'DEADLINE_EXCEEDED_BEFORE_DISPATCH');
    assert.deepEqual([entry.input_tokens, entry.output_tokens, entry.total_tokens], [null, null, null]);
    await h.start(true);
    assert.equal((await waitUsage(h, entry.request_id)).reason, entry.reason);
    assert.equal(h.requests.length, 0);
  });
}

for (const cause of ['revoked', 'expired']) {
  test('B.3 ' + cause + ' authority between admission and claim never sends a POST', async t => {
    let h;
    h = await fixture(t, { maxAttemptMs: 300, wrapPool: interceptCommits('admit', async () => {
      if (cause === 'revoked') await h.revoke();
      else await delay(350);
    }) });
    assert.equal((await h.request('/v1/responses', { body: h.workloads[0] })).status, 403);
    const { rows: [entry] } = await h.db.pool.query('SELECT intent_at,reason,usage_state FROM gateway_smoke.executions');
    assert.deepEqual(entry, { intent_at: null, reason: 'DISPATCH_DENIED', usage_state: 'incomplete' });
    assert.equal(h.requests.length, 0);
  });
}

test('B.3 missing durable Usage fails the run and sends no SSE follow-up', async () => {
  let writes = 0, intents = 0;
  await assert.rejects(runMock({ wrapPool: pool => {
    const committed = interceptCommits('claim', () => { intents++; })(pool);
    return { ...committed, query(sql, args) {
      if (!sql.includes('gateway_smoke.record')) return pool.query(sql, args);
      writes++;
      return Promise.reject(new Error('Injected metadata write failure'));
    } };
  } }), /Smoke Usage commit not confirmed|operation was aborted|operation was cancelled|timed out/i);
  assert.equal(writes, 2);
  assert.equal(intents, 1);
});

test('B.3 external execution stays disabled even with an explicit operator flag', () => {
  const result = spawnSync(process.execPath, [join(__dirname, 'upstream-gateway/runner.cjs'), 'execute', '-OperatorApproved'],
    { env: {}, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr.trim(), 'EXTERNAL_EXECUTION_DISABLED');
});
