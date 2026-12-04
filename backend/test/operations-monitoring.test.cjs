const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { Pool } = require('pg');
const { setup, iso, digest } = require('./shop-tns-e2e-fixtures.cjs');

test('operations reads preserve access boundaries and report stored evidence', async t => {
  const { admin, ordinaryUrl, owner, connectUrl, createCustomer, offering, source, buy, checkout, authorize, invoke } = await setup(t);
  const runtime = new Pool({ connectionString: connectUrl('gateway_runtime') });
  const sourceAdmin = new Pool({ connectionString: connectUrl('source_admin') });
  t.after(async () => { await runtime.end(); await sourceAdmin.end(); });
  for (const path of ['operations/overview','operations/usage','operations/executions','operations/settings','audit-logs']) {
    assert.equal((await fetch(ordinaryUrl + '/admin/' + path)).status, 401);
  }
  await assert.rejects(runtime.query('SELECT public.admin_operations_source_health(ARRAY[]::uuid[])'), error => error.code === '42501');
  await assert.rejects(sourceAdmin.query('SELECT * FROM public.subscription_execution_outcomes'), error => error.code === '42501');
  await assert.rejects(sourceAdmin.query('DELETE FROM public.admin_audit_logs WHERE false'), error => error.code === '42501');

  const settings = await admin('GET', '/operations/settings');
  assert.equal(settings.mode, 'off');
  assert.equal(settings.database, 'ok');
  assert.equal(settings.readiness, 'unavailable');
  assert.equal(settings.customerRequestsPerMinute, 10000);
  assert.equal(settings.adminIpLoginLimit, 300);
  assert.equal(settings.modelDiscoveryFreshnessHours, 24);
  assert.ok(!/postgres|password|secret|credential/i.test(JSON.stringify(settings)));
  await admin('PATCH', '/operations/settings', { mode: 'internal' }, 404);
  await admin('GET', '/operations/usage?from=2000-01-01T00:00:00Z', undefined, 400);
  await admin('GET', '/operations/usage?protocol=bogus', undefined, 400);
  await admin('GET', '/operations/executions?limit=101', undefined, 400);

  const empty = await admin('GET', '/operations/overview');
  assert.equal(empty.business.customers, 0);
  assert.equal(empty.business.activeSubscriptions, 0);
  assert.equal(empty.business.eligibleAllowances, 0);
  assert.deepEqual(empty.business.revenue, []);
  assert.equal(empty.usage.summary.attempts, 0);
  assert.equal(empty.usage.summary.tokens, null);
  assert.deepEqual(empty.usage.series, []);

  const customer = await createCustomer('Monitoring Reader');
  const pack = await buy('MONITORING', customer);
  const sourceId = pack.order.sourceId;
  const executionOk = await invoke(pack, 'valid');
  const executionZero = await invoke(pack, 'zero', { stream: true });
  const executionMissing = await invoke(pack, 'missing');
  const executionQuota = await invoke(pack, 'quota', { status: 429 });
  const executionLimited = await invoke(pack, 'quota', { status: 429 });
  assert.equal((await admin('GET', '/sources/' + sourceId)).executionHealth.state, 'UNOBSERVED');

  // Hydrate captured operational metadata on the disposable fixture. The normal
  // synthetic transport records no operational detail or real provenance.
  const fixtureConnection = await owner.connect();
  try {
    await fixtureConnection.query('BEGIN');
    await fixtureConnection.query('SET LOCAL session_replication_role=replica');
    await fixtureConnection.query(`UPDATE subscription_executions SET synthetic=false,internal_grant=true
      WHERE request_id=ANY($1::uuid[])`, [[executionOk.rid,executionQuota.rid,executionLimited.rid]]);
    await fixtureConnection.query(`UPDATE subscription_execution_outcomes SET cached_input_tokens=350,reasoning_output_tokens=110,
      recorded_at=clock_timestamp()-interval '2 days' WHERE request_id=$1`, [executionOk.rid]);
    await fixtureConnection.query(`UPDATE subscription_execution_outcomes SET http_status=429,
      protocol_issue=CASE WHEN request_id=$1 THEN 'SUPPLIER_QUOTA_EXHAUSTED' ELSE 'SUPPLIER_RATE_LIMIT' END
      WHERE request_id IN ($1,$2)`, [executionQuota.rid,executionLimited.rid]);
    await fixtureConnection.query('COMMIT');
  } finally { await fixtureConnection.query('ROLLBACK'); fixtureConnection.release(); }

  const base = '/operations';
  const common = `customerId=${customer}&productId=${pack.offer.product}&tierId=${pack.offer.tier}&sourceId=${sourceId}`;
  const usage = await admin('GET', `${base}/usage?${common}`);
  assert.deepEqual([usage.summary.attempts,usage.summary.completed,usage.summary.failed,usage.summary.measured], [5,3,2,2]);
  assert.deepEqual([usage.summary.input,usage.summary.output,usage.summary.tokens,usage.summary.cached,usage.summary.reasoning],
    ['1200','350','1550','350','110']);
  assert.deepEqual(usage.protocols.map(row => [row.bucket,row.attempts]), [['JSON',4],['SSE',1]]);
  assert.equal((await admin('GET', `${base}/usage?${common}&protocol=SSE`)).summary.tokens, '0');
  assert.equal((await admin('GET', `${base}/usage?${common}&status=failed`)).summary.tokens, null);
  const first = await admin('GET', `${base}/executions?${common}&search=monitoring&limit=1`);
  const second = await admin('GET', `${base}/executions?${common}&search=monitoring&limit=1&offset=1`);
  assert.equal(first.total, 5);
  assert.equal(second.total, 5);
  assert.notEqual(first.data[0].execution_id, second.data[0].execution_id);
  assert.equal((await admin('GET', `${base}/executions?${common}&limit=1&offset=99`)).total, 5);
  const row = await admin('GET', `${base}/executions/${executionOk.row.execution_id}`);
  assert.deepEqual([row.usage_id,row.customer_id,row.subscription_id,row.source_id,row.provenance,row.financial_applicable],
    [executionOk.rid,customer,executionOk.row.entitlement_id,sourceId,'INTERNAL',false]);
  assert.equal(row.credential_revision_id, executionOk.row.credential_revision_id);
  assert.ok(!JSON.stringify(row).includes(pack.key));
  const missing = await admin('GET', `${base}/executions/${executionMissing.row.execution_id}`);
  assert.equal(missing.total_tokens, null);
  assert.equal(missing.usage_state, 'missing');
  await admin('GET', `${base}/executions/${randomUUID()}`, undefined, 404);
  const exactBoundary = encodeURIComponent(new Date(executionZero.row.admitted_at).toISOString().replace('Z','+00:00'));
  const excluded = await admin('GET', `${base}/usage?${common}&protocol=SSE&from=${encodeURIComponent(iso(-100))}&to=${exactBoundary}`);
  assert.equal(excluded.summary.attempts, 0);

  const health = (await admin('GET', '/sources/' + sourceId)).executionHealth;
  assert.deepEqual([health.state,health.recentRequests,health.recentFailures,health.rateLimit,health.quotaExhaustion],
    ['RECENT_PROBLEM',2,2,1,1]);
  assert.ok(health.lastSuccess && health.lastFailure);
  const aged = await owner.connect();
  try {
    await aged.query('BEGIN');
    await aged.query('SET LOCAL session_replication_role=replica');
    await aged.query(`UPDATE subscription_execution_outcomes SET recorded_at=clock_timestamp()-interval '2 days'
      WHERE request_id IN ($1,$2)`, [executionQuota.rid,executionLimited.rid]);
    await aged.query('COMMIT');
  } finally { await aged.query('ROLLBACK'); aged.release(); }
  const stale = (await admin('GET', '/sources/' + sourceId)).executionHealth;
  assert.equal(stale.state, 'STALE');
  assert.equal(stale.recentRequests, 0);

  const offer = await offering('REVENUE');
  await source(offer,'REVENUE');
  const pending = await checkout(customer,offer.plans[0],'revenue-classification');
  const payment = await authorize(pending);
  // Verify reporting against an Owner-verified commercial fact and an exception
  // while keeping all test payments and endpoints local.
  const writer = await owner.connect();
  try {
    await writer.query('BEGIN');
    await writer.query('SET LOCAL session_replication_role=replica');
    await writer.query('UPDATE commerce_orders SET synthetic=false WHERE id=$1',[pending.orderId]);
    await writer.query(`INSERT INTO commerce_payment_facts(order_id,claim_generation,customer_id,attempt_id,provider,merchant_realm,
      external_transaction_id,amount,currency,succeeded_at,received_at,verified_at,evidence_digest,exception,
      verification_method,verifying_admin_id)
      SELECT $1,$2,$3,$4,'monitoring','test',event.id,event.amount,'XTR',$5,clock_timestamp(),clock_timestamp(),$6,event.exception,
        'OWNER_VERIFIED',(SELECT id FROM admin_users LIMIT 1)
      FROM (VALUES ('verified',750,NULL::text),('exception',125,'ADDITIONAL_PAYMENT')) AS event(id,amount,exception)`,
      [pending.orderId,pending.claimGeneration,customer,payment.attemptId,payment.succeededAt,digest('test-only')]);
    await writer.query('COMMIT');
  } finally { await writer.query('ROLLBACK'); writer.release(); }
  const overview = (await admin('GET', '/operations/overview')).business;
  assert.equal(overview.customers, 1);
  assert.equal(overview.activeSubscriptions, 1);
  assert.equal(overview.expiringSubscriptions, 1);
  assert.equal(overview.ordersNeedingAttention, 1);
  assert.deepEqual(overview.revenue,[{currency:'XTR',amount:'750',payments:1}]);
  assert.equal((await admin('GET','/orders?attention=payment-reconciliation')).total,1);
  assert.equal((await admin('GET','/entitlements?expiringSoon=true')).data[0].id,row.subscription_id);
  assert.equal((await admin('GET','/sources?eligible=true&includeTotal=true')).total,0);

  const auditId = randomUUID();
  await owner.query(`INSERT INTO admin_audit_logs(id,admin_id,action,target_type,target_id,metadata)
    SELECT $1,id,'commerce.payment.verify','payment',$2,$3 FROM admin_users LIMIT 1`,
    [auditId,randomUUID(),{ outcome:'FULFILLED',customerId:customer, apiKey:'private-fixture-token', reason:'private-free-text' }]);
  const audit = await admin('GET', '/audit-logs?includeTotal=true&action=commerce.payment.verify&outcome=FULFILLED&limit=1');
  assert.equal(audit.total, 1);
  assert.equal(audit.data[0].id,auditId);
  const detail = await admin('GET', '/audit-logs/' + auditId);
  assert.deepEqual(detail.metadata,{ customerId:customer });
  assert.equal(detail.reason,null);
  const actor = encodeURIComponent(detail.actor_name.toUpperCase());
  const filtered = await admin('GET', `/audit-logs?includeTotal=true&actor=${actor}&targetId=${detail.target_id}`);
  assert.equal(filtered.total,1);
  assert.ok((await admin('GET','/audit-actors?search='+actor)).data.some(entry=>entry.id===detail.admin_id));
  await admin('GET', '/audit-logs/' + randomUUID(),undefined,404);

  const boundary = await owner.connect();
  try {
    await boundary.query('BEGIN');
    await boundary.query('SET LOCAL session_replication_role=replica');
    await boundary.query(`UPDATE subscription_executions SET admitted_at=CASE WHEN request_id=$1
      THEN '2026-10-01T16:59:59.999Z'::timestamptz ELSE '2026-10-01T17:00:00Z'::timestamptz END
      WHERE request_id IN ($1,$2)`,[executionOk.rid,executionZero.rid]);
    await boundary.query('COMMIT');
  } finally { await boundary.query('ROLLBACK'); boundary.release(); }
  const vietnamTime=encodeURIComponent('Asia/Ho_Chi_Minh');
  const localDay='from=2026-10-01T17:00:00Z&to=2026-10-02T17:00:00Z';
  const localUsage=await admin('GET',`/operations/usage?${localDay}&timeZone=${vietnamTime}`);
  assert.deepEqual(localUsage.series.map(bucket=>[bucket.bucket,bucket.attempts,bucket.tokens]),[['2026-10-02',1,'0']]);
  const utcUsage=await admin('GET','/operations/usage?from=2026-10-01T00:00:00Z&to=2026-10-02T00:00:00Z');
  assert.deepEqual(utcUsage.series.map(bucket=>[bucket.bucket,bucket.attempts,bucket.tokens]),[['2026-10-01',2,'1550']]);
  const localHistory=await admin('GET',`/operations/executions?${localDay}`);
  assert.equal(localHistory.total,1);
  assert.equal(localHistory.data[0].usage_id,executionZero.rid);
});
