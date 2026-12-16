// R3 regressions for the Codex review of R2 (reports/T8_codex_review_R2.md). One subtest per finding;
// each one reproduces the R2 behaviour and fails against R2 (see reports/T10_R3_implementer.md).
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { procurementEnvironment, realm } = require('./fixtures/procurement-setup.cjs');

const op = () => randomUUID().replaceAll('-', '').slice(0, 16);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

test('R3 findings R2-01..R2-07 and QA-05 on the test realm', { timeout: 300000 }, async t => {
  const env = await procurementEnvironment(t);
  const { owner, admin, worker, value, actor, version, plan, supplier, approve, stock, newWorker, drain, stockCount, publicEndpoint } = env;
  const bot = '319';
  const job = async id => (await owner.query('SELECT * FROM procurement_jobs WHERE id=$1', [id])).rows[0];
  const hold = async id => (await owner.query('SELECT * FROM procurement_holds WHERE job_id=$1', [id])).rows[0];
  const intent = async id => (await owner.query('SELECT * FROM procurement_intents WHERE id=$1', [id])).rows[0];
  const demand = (buyer, operation = op()) => value(admin, 'SELECT procurement_buyer_demand($1,$2,$3,$4,$5,$6,$7,$8) AS result',
    [bot, buyer, version, operation, [publicEndpoint], 'test', null, false]);
  const quoteFor = async quantity => {
    const q = await (await fetch(`http://127.0.0.1:${env.supplierPort}/quote`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ account: 'acct-a', sku: 'SKU-1', quantity }) })).json();
    return value(admin, 'SELECT procurement_record_quote($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS result',
      [actor, env.offer, env.account, quantity, q.unitMinor, q.feeMinor, q.discountMinor, q.totalMinor, q.currency, q.quoteRef, q.observedAt, q.expiresAt]);
  };
  const confirm = (quote, quantity, maxTotal) => value(admin, 'SELECT procurement_create_batch($1,$2,$3,$4,$5,$6) AS result',
    [actor, quote, quantity, maxTotal, 'VND', env.at(3600)]);
  const batch = async (quantity, maxTotal) => confirm(await quoteFor(quantity), quantity, maxTotal);
  const controls = (stopNew, emergency, why) => value(admin, 'SELECT procurement_set_controls($1,$2,$3,$4) AS result', [actor, stopNew, emergency, why]);
  const revokeCurrentPolicy = async () => {
    const id = (await owner.query('SELECT id FROM procurement_current_policy($1)', [env.account])).rows[0].id;
    assert.equal(await value(admin, 'SELECT procurement_revoke_policy($1,$2) AS result', [actor, id]), true);
  };
  const reserve5 = buyer => value(admin, 'SELECT telegram_reserve($1,$2,$3,$4,$5) AS result', [bot, buyer, version, op(), [publicEndpoint]]);
  const lookups = reference => supplier.commands('lookup').filter(e => e.reference === reference).length;
  const received = reference => supplier.commands('create-received').filter(e => e.reference === reference).length;
  const quiesce = async () => {
    await controls(false, false, 'test reset');
    await owner.query("UPDATE procurement_jobs SET state='CANCELLED',lease_owner=NULL,lease_expires_at=NULL WHERE state NOT IN ('ELIGIBLE','QUARANTINED','REJECTED_FINAL','CLOSED','CANCELLED')");
    await owner.query("UPDATE procurement_intents SET state='CLOSED' WHERE state IN ('OPEN','READY')");
    await owner.query("UPDATE procurement_holds SET state='RELEASED' WHERE state<>'RELEASED'");
    await owner.query("UPDATE sources SET status='DISABLED' WHERE status<>'DISABLED'");
    await owner.query("UPDATE procurement_outbox SET finished_at=clock_timestamp(),outcome='SKIPPED' WHERE finished_at IS NULL");
    supplier.reset();
    await approve();
    assert.equal(await stockCount(), 0);
  };
  // A dispatch whose create was lost before the supplier recorded it, under an idempotency guarantee.
  const lost = async (options = {}) => {
    supplier.control({ createFailure: 'before' });
    const created = await batch(1, '1000');
    await newWorker(undefined, { idempotentCreate: true, lookupLimit: 1, ...options }).tick();
    supplier.control({ createFailure: null });
    // Back to a claimable, not-yet-bounded UNKNOWN job with its marker (as after a worker crash).
    await owner.query("UPDATE procurement_jobs SET state='UNKNOWN',lookup_attempts=0,review_required=false WHERE id=$1", [created.jobId]);
    const j = await job(created.jobId);
    assert.ok(j.dispatch_quote && j.dispatch_idempotency_until, 'lost dispatch keeps its marker');
    return j;
  };

  await t.test('R2-01 a resource quarantined by the horizon keeps its receipt but is never stock or reservable', async () => {
    await quiesce();
    await owner.query('UPDATE source_provider_policies SET max_evidence_age_seconds=900 WHERE realm=$1', [realm]);
    try {
      const created = await batch(1, '1000');
      await drain(newWorker());
      const item = (await owner.query('SELECT state,reason,source_id FROM procurement_job_items WHERE job_id=$1', [created.jobId])).rows[0];
      assert.equal(item.state, 'QUARANTINED');
      assert.equal(item.reason, 'NOT_ELIGIBLE_FOR_OFFER_PLANS');
      assert.equal(await stockCount(), 0, 'legacy test stock');
      assert.equal(await reserve5('9801'), null, 'five-argument reserve');
      // Receipt and provenance stay; the Source exists but is disabled until an Owner review.
      assert.ok(item.source_id);
      assert.equal((await owner.query('SELECT count(*)::int AS n FROM procurement_deliveries WHERE job_id=$1', [created.jobId])).rows[0].n, 1);
      assert.equal((await owner.query('SELECT status FROM sources WHERE id=$1', [item.source_id])).rows[0].status, 'DISABLED');
    } finally {
      await owner.query('UPDATE source_provider_policies SET max_evidence_age_seconds=3600 WHERE realm=$1', [realm]);
    }
  });

  await t.test('R2-02 a replay never exceeds max_lookups; at the bound the job goes to review with its hold', async () => {
    await quiesce();
    supplier.control({ createFailure: 'before' });
    const created = await batch(1, '1000');
    const w = newWorker('r202', { lookupLimit: 2, idempotentCreate: true });
    await drain(w, 3);
    const j = await job(created.jobId);
    assert.equal(j.state, 'RECONCILE_REVIEW');
    assert.ok(Number(j.lookup_attempts) <= 2, 'lookup_attempts ' + j.lookup_attempts);
    assert.ok(lookups(j.reference) <= 2, 'supplier lookups ' + lookups(j.reference));
    // One first send plus at most one replay per lookup that was still within the budget.
    assert.equal(received(j.reference), 2);
    assert.equal((await hold(created.jobId)).state, 'HELD');
    assert.equal(await w.claim(), null);
    supplier.control({ createFailure: null });
  });

  await t.test('R2-03 concurrent receipts for one item with different content record a conflict that import sees', async () => {
    await quiesce();
    supplier.control({ delivery: 'late', lateMs: 60000 });
    const created = await batch(1, '1000');
    const w = newWorker('r203');
    await w.tick();
    const pending = await job(created.jobId);
    assert.ok(pending.supplier_order_id, pending.state);
    const fencing = (await owner.query('SELECT fencing FROM procurement_attempts WHERE job_id=$1 AND worker=$2 ORDER BY fencing DESC LIMIT 1',
      [created.jobId, 'r203'])).rows[0].fencing;
    const append = (client, secret) => {
      const sourceId = randomUUID();
      const e = env.credentials.encrypt(secret, sourceId);
      return client.query('SELECT procurement_store_delivery($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) AS result',
        [created.jobId, 'r203', fencing, pending.reference, 'acct-a', 'race-1', sourceId, 'SKU-1', 'acct-race', 'quota-race',
          env.at(86400), e.credential, e.nonce, e.auth_tag, e.key_version, e.fingerprint]);
    };
    const [c1, c2] = [await worker.connect(), await worker.connect()];
    try {
      await c1.query('BEGIN');
      await c2.query('BEGIN');
      const first = (await append(c1, 'race-secret-A')).rows[0].result;
      const second = append(c2, 'race-secret-B');
      await sleep(300); // c2 is now blocked behind c1
      await c1.query('COMMIT');
      const outcome = (await second).rows[0].result;
      await c2.query('COMMIT');
      assert.equal(first, true);
      assert.equal(outcome, false, 'the losing append with different content is a conflict');
    } finally { c1.release(); c2.release(); }
    assert.equal((await owner.query("SELECT count(*)::int AS n FROM procurement_delivery_conflicts WHERE job_id=$1 AND supplier_item_id='race-1'",
      [created.jobId])).rows[0].n, 1);
    supplier.control({ delivery: 'full', lateMs: 0 });
    await drain(w);
    const after = await job(created.jobId);
    assert.equal(after.last_reason, 'RECEIPT_CONFLICT');
    assert.equal(after.review_required, true);
    assert.equal((await owner.query("SELECT count(*)::int AS n FROM procurement_job_items WHERE job_id=$1 AND state='READY'", [created.jobId])).rows[0].n, 0);
  });

  await t.test('R2-05 the fixture binds create to its quote; an over-maximum debit is never settled automatically', async () => {
    await quiesce();
    // Price moves between the worker's quote and its create: refused without a debit.
    const created = await batch(1, '1500');
    const w = newWorker('r205', { hook: async sql => {
      if (sql.includes('procurement_record_balance')) supplier.control({ unitMinor: '1200' });
    } });
    await drain(w);
    assert.equal(supplier.commands('create').length, 0, 'no debit at a price other than the quoted one');
    assert.deepEqual(supplier.commands('create-rejected').map(e => e.reason), ['QUOTE_MISMATCH']);
    assert.equal(supplier.wallets['wallet-1'].availableMinor, '100000');
    assert.equal((await job(created.jobId)).state, 'REJECTED_FINAL');
    assert.equal((await hold(created.jobId)).state, 'RELEASED');
    // Contract at the fixture boundary: account, SKU, quantity, currency, expected total and maximum.
    supplier.reset();
    const base = `http://127.0.0.1:${env.supplierPort}`;
    const post = async (path, body) => {
      const response = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    };
    const quote = (await post('/quote', { account: 'acct-a', sku: 'SKU-1', quantity: 2 })).body;
    const order = (patch = {}) => ({ reference: 'tns-r205-' + randomUUID().slice(0, 8), correlationId: 'c', account: 'acct-a', wallet: 'wallet-1',
      sku: 'SKU-1', quantity: 2, maxTotalMinor: '2000', currency: 'VND', quoteRef: quote.quoteRef, expectedTotalMinor: '2000', ...patch });
    for (const [patch, reason] of [[{ account: 'acct-b' }, 'QUOTE_MISMATCH'], [{ sku: 'SKU-2' }, 'QUOTE_MISMATCH'],
      [{ quantity: 1 }, 'QUOTE_MISMATCH'], [{ currency: 'EUR' }, 'QUOTE_MISMATCH'], [{ expectedTotalMinor: '1900' }, 'QUOTE_MISMATCH'],
      [{ maxTotalMinor: '1999' }, 'INVALID_REQUEST']]) {
      assert.deepEqual(await post('/orders', order(patch)), { status: 422, body: { rejected: true, reason } }, JSON.stringify(patch));
    }
    assert.equal(supplier.commands('create').length, 0);
    assert.equal((await post('/orders', order())).status, 201);
    // Deliberate supplier overrun: hold kept with the reported charge, job in review, purchases stopped.
    await quiesce();
    supplier.control({ overrunMinor: '500' });
    const overrun = await batch(1, '1000');
    await drain(newWorker());
    const j = await job(overrun.jobId);
    assert.equal(j.state, 'RECONCILE_REVIEW');
    assert.equal(j.last_reason, 'CHARGE_ABOVE_APPROVED');
    assert.equal(j.review_required, true);
    assert.equal((await hold(overrun.jobId)).state, 'HELD');
    assert.equal((await hold(overrun.jobId)).actual_minor, '1500');
    assert.equal((await owner.query('SELECT stop_new_purchases FROM procurement_controls')).rows[0].stop_new_purchases, true);
  });

  await t.test('R2-06 the create gate rechecks first-send and replay conditions; a blocked replay keeps its marker', async () => {
    const createGate = (sql, params) => sql.includes('procurement_gate') && ['create', 'replay'].includes(params?.[3]);
    // Replay: the policy is revoked between the REPLAY decision and the gate.
    await quiesce();
    let j = await lost();
    let before = received(j.reference);
    let fired = false;
    await drain(newWorker(undefined, { idempotentCreate: true, lookupLimit: 50, hook: async (sql, params) => {
      if (!fired && createGate(sql, params)) { fired = true; await revokeCurrentPolicy(); }
    } }), 4);
    assert.ok(fired, 'the worker reached the replay gate');
    assert.equal(received(j.reference), before, 'no replay after the policy was revoked');
    let after = await job(j.id);
    assert.ok(['UNKNOWN', 'DISPATCH_PREPARED', 'RECONCILE_REVIEW'].includes(after.state), after.state);
    assert.ok(after.dispatch_quote && after.dispatch_prepared_at, 'a blocked replay keeps the marker');
    assert.equal((await hold(j.id)).state, 'HELD');
    // Replay decision itself: an expired marker quote is never replayed, only looked up.
    await quiesce();
    j = await lost();
    await owner.query(`UPDATE procurement_jobs SET dispatch_quote=jsonb_set(dispatch_quote,'{expiresAt}','"2000-01-01T00:00:00.000Z"') WHERE id=$1`, [j.id]);
    before = received(j.reference);
    await drain(newWorker(undefined, { idempotentCreate: true, lookupLimit: 3 }), 4);
    assert.equal(received(j.reference), before, 'no replay of an expired quote');
    assert.ok(lookups(j.reference) > 0);
    assert.equal((await job(j.id)).state, 'RECONCILE_REVIEW');
    // Stop-new between the REPLAY decision and the gate: marker kept, no create.
    await quiesce();
    j = await lost();
    before = received(j.reference);
    fired = false;
    await newWorker(undefined, { idempotentCreate: true, lookupLimit: 50, hook: async (sql, params) => {
      if (!fired && createGate(sql, params)) { fired = true; await controls(true, false, 'stop between decision and gate'); }
    } }).tick();
    assert.ok(fired);
    assert.equal(received(j.reference), before);
    after = await job(j.id);
    assert.equal(after.state, 'DISPATCH_PREPARED');
    assert.ok(after.dispatch_quote && after.dispatch_prepared_at);
    // First send: the policy is revoked between the marker and the gate -> NOT_SENT, nothing sent.
    await quiesce();
    let created = await batch(1, '1000');
    fired = false;
    await newWorker(undefined, { hook: async (sql, params) => {
      if (!fired && createGate(sql, params)) { fired = true; await revokeCurrentPolicy(); }
    } }).tick();
    assert.ok(fired);
    assert.equal(supplier.commands('create-received').length, 0, 'no first send under a revoked policy');
    after = await job(created.jobId);
    assert.equal(after.state, 'BUDGET_HELD');
    assert.equal(after.dispatch_quote, null);
    assert.equal(after.dispatch_prepared_at, null);
    assert.equal((await hold(created.jobId)).state, 'HELD');
    // First send: stop-new exactly between the marker and the create -> NOT_SENT, marker removed.
    await quiesce();
    created = await batch(1, '1000');
    fired = false;
    await newWorker(undefined, { hook: async (sql, params) => {
      if (!fired && createGate(sql, params)) { fired = true; await controls(true, false, 'stop between marker and create'); }
    } }).tick();
    assert.ok(fired);
    assert.equal(supplier.commands('create-received').length, 0);
    after = await job(created.jobId);
    assert.equal(after.state, 'BUDGET_HELD');
    assert.equal(after.last_reason, 'PURCHASES_STOPPED');
    assert.equal(after.dispatch_quote, null);
  });

  await t.test('R2-04 a Source released from a horizon checkout is evaluated normally again (test realm)', async () => {
    await quiesce();
    const holdSeconds = (await owner.query('SELECT hold_seconds FROM checkout_policies ORDER BY revision DESC LIMIT 1')).rows[0].hold_seconds;
    const span = holdSeconds + 1200 + 60;
    // Evidence fresh for the accepted rule but too short for a new horizon.
    const source = await stock('r204-short', 'MANUAL', 7200, span - 60);
    const first = await reserve5('9841');
    assert.ok(first, 'accepted rule sells the Source');
    // That checkout was sold under the horizon (simulated: flag set by the owner) and then ended.
    await owner.query('UPDATE telegram_checkouts SET evidence_horizon=true WHERE order_id=$1', [first.id]);
    const c = await owner.connect();
    try {
      await c.query('BEGIN');
      await c.query('SELECT commerce_lock()');
      await c.query('SELECT commerce_close_reservation(o,true,clock_timestamp()) FROM commerce_orders o WHERE o.id=$1', [first.id]);
      await c.query('COMMIT');
    } finally { c.release(); }
    assert.equal(await stockCount(), 1, 'released Source is stock again');
    const second = await reserve5('9842');
    assert.ok(second, 'five-argument reserve after a past horizon checkout');
    assert.equal((await owner.query('SELECT source_id FROM commerce_orders WHERE id=$1', [second.id])).rows[0].source_id, source);
  });

  await t.test('R2-07 Buyer stock is rechecked before supplier reads: a failing quote never keeps the Buyer waiting', async () => {
    await quiesce();
    const started = await demand('9871');
    assert.equal(started.state, 'PREPARING', JSON.stringify(started));
    const manual = await stock('r207-manual', 'MANUAL', 7200, 3000);
    supplier.control({ hang: { quote: true, balance: true } });
    try {
      await drain(newWorker('r207', { callTimeoutMs: 300, readRetries: 0 }), 2);
    } finally { supplier.control({ hang: {} }); supplier.releaseHung(); }
    assert.equal(supplier.commands('quote').length, 0, 'no supplier read when stock serves the Buyer');
    const j = await job(started.jobId);
    assert.equal(j.state, 'CANCELLED');
    assert.equal(j.last_reason, 'STOCK_AVAILABLE');
    const i = await intent(started.intentId);
    assert.equal(i.state, 'READY');
    assert.equal((await owner.query('SELECT source_id FROM commerce_orders WHERE id=$1', [i.checkout_id])).rows[0].source_id, manual);
  });

  await t.test('QA-05 state is the request outcome, jobState is always the job state', async () => {
    await quiesce();
    const quote = await quoteFor(1);
    const first = await confirm(quote, 1, '1000');
    assert.equal(first.state, 'PREPARING');
    assert.equal(first.jobState, 'BUDGET_HELD');
    assert.equal(first.replayed, undefined);
    await drain(newWorker());
    const again = await confirm(quote, 1, '1000');
    assert.deepEqual([again.state, again.jobState, again.replayed, again.jobId], ['PREPARING', 'ELIGIBLE', true, first.jobId]);
  });
});

test('R3 finding R2-04 on the pilot realm: a past horizon checkout does not narrow the Task 3.6 pilot', { timeout: 180000 }, async t => {
  const env = await procurementEnvironment(t, { name: 'shop_tns_telegram_pilot', synthetic: false });
  const { owner, admin, value, version, plan, stock, publicEndpoint } = env;
  const bot = '703', gateway = 'http://127.0.0.1:3000/v1', buyer = '773000';
  const holdSeconds = (await owner.query('SELECT hold_seconds FROM checkout_policies ORDER BY revision DESC LIMIT 1')).rows[0].hold_seconds;
  const source = await stock('r204-pilot', 'MANUAL', 7200, holdSeconds + 1200);
  await owner.query(`INSERT INTO telegram_live_pilot(bot_id,buyer_id,plan_version_id,max_stars,gateway_base_url,terms_url)
    VALUES($1,$2,$3,49,$4,'https://shop.example.test/terms')`, [bot, buyer, version, gateway]);
  const pilot = () => value(admin, 'SELECT telegram_reserve($1,$2,$3,$4,$5,$6,$7) AS result',
    [bot, buyer, version, op(), [publicEndpoint], 'prod', gateway]);
  const first = await pilot();
  assert.ok(first, 'the pilot sells the Source under its accepted rule');
  // Simulate an ended horizon (rollout) checkout on the same Source.
  await owner.query('UPDATE telegram_checkouts SET rollout=true,evidence_horizon=true WHERE order_id=$1', [first.id]);
  const c = await owner.connect();
  try {
    await c.query('BEGIN');
    await c.query('SELECT commerce_lock()');
    await c.query('SELECT commerce_close_reservation(o,true,clock_timestamp()) FROM commerce_orders o WHERE o.id=$1', [first.id]);
    await c.query('COMMIT');
  } finally { c.release(); }
  assert.equal((await value(admin, 'SELECT commerce_public_stock($1,$2) AS result', [plan, [publicEndpoint]])).stockQuantity, 1);
  const second = await pilot();
  assert.ok(second, 'pilot reserve after a past horizon checkout');
  assert.equal((await owner.query('SELECT source_id FROM commerce_orders WHERE id=$1', [second.id])).rows[0].source_id, source);
});
