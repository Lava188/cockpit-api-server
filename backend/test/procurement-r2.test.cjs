// R2 regressions for the Codex review of R1 (reports/T4_codex_review_R1.md). One subtest per finding;
// each one reproduces the R1 behaviour and fails against R1.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { procurementEnvironment } = require('./fixtures/procurement-setup.cjs');

const op = () => randomUUID().replaceAll('-', '').slice(0, 16);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

test('R2 findings R1-01..R1-09, R1-11, R1-12 on the test realm', { timeout: 300000 }, async t => {
  const env = await procurementEnvironment(t);
  const { owner, admin, worker, value, actor, version, plan, supplier, approve, stock, newWorker, drain, stockCount, publicEndpoint } = env;
  const bot = '319';
  const job = async id => (await owner.query('SELECT * FROM procurement_jobs WHERE id=$1', [id])).rows[0];
  const hold = async id => (await owner.query('SELECT * FROM procurement_holds WHERE job_id=$1', [id])).rows[0];
  const intent = async id => (await owner.query('SELECT * FROM procurement_intents WHERE id=$1', [id])).rows[0];
  const demand = (buyer, operation = op()) => value(admin, 'SELECT procurement_buyer_demand($1,$2,$3,$4,$5,$6,$7,$8) AS result',
    [bot, buyer, version, operation, [publicEndpoint], 'test', null, false]);
  const quoteFor = async (quantity, account = 'acct-a', accountKey = env.account, offer = env.offer, sku = 'SKU-1') => {
    const q = await (await fetch(`http://127.0.0.1:${env.supplierPort}/quote`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ account, sku, quantity }) })).json();
    return value(admin, 'SELECT procurement_record_quote($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS result',
      [actor, offer, accountKey, quantity, q.unitMinor, q.feeMinor, q.discountMinor, q.totalMinor, q.currency, q.quoteRef, q.observedAt, q.expiresAt]);
  };
  const confirm = (quote, quantity, maxTotal) => value(admin, 'SELECT procurement_create_batch($1,$2,$3,$4,$5,$6) AS result',
    [actor, quote, quantity, maxTotal, 'USD', env.at(3600)]);
  const batch = async (quantity, maxTotal) => confirm(await quoteFor(quantity), quantity, maxTotal);
  const controls = (stopNew, emergency, why) => value(admin, 'SELECT procurement_set_controls($1,$2,$3,$4) AS result', [actor, stopNew, emergency, why]);
  const quiesce = async () => {
    await controls(false, false, 'test reset');
    await owner.query("UPDATE procurement_jobs SET state='CANCELLED',lease_owner=NULL,lease_expires_at=NULL WHERE state NOT IN ('ELIGIBLE','QUARANTINED','REJECTED_FINAL','CLOSED','CANCELLED')");
    await owner.query("UPDATE procurement_intents SET state='CLOSED' WHERE state IN ('OPEN','READY')");
    await owner.query("UPDATE procurement_holds SET state='RELEASED' WHERE state<>'RELEASED'");
    await owner.query("UPDATE sources SET status='DISABLED' WHERE status<>'DISABLED'");
    await owner.query("UPDATE procurement_outbox SET finished_at=clock_timestamp(),outcome='SKIPPED' WHERE finished_at IS NULL");
    supplier.reset();
    assert.equal(await stockCount(), 0);
  };
  await approve();

  await t.test('R1-01 stock that appears after the preparation is sold; nothing is bought', async () => {
    await quiesce();
    const started = await demand('9601');
    assert.equal(started.state, 'PREPARING', JSON.stringify(started));
    const manual = await stock('r101-manual', 'MANUAL', 7200, 3000);
    await drain(newWorker());
    assert.equal(supplier.commands('create-received').length, 0, 'no supplier create when valid stock exists');
    const j = await job(started.jobId);
    assert.equal(j.state, 'CANCELLED');
    assert.equal(j.last_reason, 'STOCK_AVAILABLE');
    assert.equal((await hold(started.jobId)).state, 'RELEASED');
    const i = await intent(started.intentId);
    assert.equal(i.state, 'READY');
    const order = (await owner.query('SELECT source_id FROM commerce_orders WHERE id=$1', [i.checkout_id])).rows[0];
    assert.equal(order.source_id, manual);
    const outbox = (await owner.query("SELECT kind FROM procurement_outbox WHERE intent_id=$1", [started.intentId])).rows.map(r => r.kind);
    assert.deepEqual(outbox, ['SOURCE_READY']);
  });

  await t.test('R1-02 fixture supplier never feeds a nonsynthetic realm or OWNER_REVIEW evidence', async () => {
    await quiesce();
    await owner.query("INSERT INTO source_provider_policies VALUES ('catalog','r2_live','ORGANIZATION',3600,60,false,true)");
    await owner.query("INSERT INTO source_adapter_policies VALUES ('catalog','r2_live','direct',1,$1,true)", [publicEndpoint]);
    const insert = `INSERT INTO procurement_offers(supplier_id,sku,title,currency,minor_scale,product_id,plan_version_ids,provider,realm,
      adapter,adapter_version,base_url,models) VALUES($1,'SKU-LIVE','Mismatched','USD',2,$2,$3,'catalog','r2_live','direct',1,$4,$5) RETURNING id AS result`;
    const args = [env.supplierId, env.product, [version], publicEndpoint, ['catalog-upstream']];
    // Registration refuses a FIXTURE supplier for a nonsynthetic realm.
    await assert.rejects(owner.query(insert, args), /environment/i);
    // A legacy row (inserted with the guard disabled) is still refused at policy approval and at batch creation.
    await owner.query('ALTER TABLE procurement_offers DISABLE TRIGGER procurement_offer_environment');
    const mismatched = await value(owner, insert, args);
    await owner.query('ALTER TABLE procurement_offers ENABLE TRIGGER procurement_offer_environment');
    await assert.rejects(approve({ offerIds: [mismatched] }, env.accountB), /scope/i);
    await owner.query(`INSERT INTO procurement_policies(account_id,revision,environment,offer_ids,currency,max_per_purchase_minor,
      max_period_total_minor,period_timezone,max_exposure_minor,max_buyer_exposure_minor,max_unsold_units,max_concurrency,
      max_batch_quantity,buyer_demand_enabled,balance_max_age_seconds,valid_from,valid_until,approved_by)
      VALUES($1,(SELECT coalesce(max(revision),0)+1 FROM procurement_policies WHERE account_id=$1),'FIXTURE',$2,'USD',20000,50000,'UTC',30000,1000,20,4,20,false,600,
        clock_timestamp(),clock_timestamp()+interval '1 day',$3)`, [env.accountB, [mismatched], actor]);
    const quote = await quoteFor(1, 'acct-b', env.accountB, mismatched, 'SKU-LIVE');
    assert.deepEqual(await confirm(quote, 1, '1000'), { state: 'UNAVAILABLE', reason: 'ENVIRONMENT_REALM_MISMATCH' });
    // Import guard: the realm turns nonsynthetic while a fixture order is pending. The resource is quarantined,
    // never reviewed as OWNER_REVIEW and never counted as public stock.
    supplier.control({ delivery: 'late', lateMs: 300 });
    const pending = await batch(1, '1000');
    const w = newWorker();
    await w.tick();
    assert.ok(['PENDING', 'DISPATCHED'].includes((await job(pending.jobId)).state));
    await owner.query("UPDATE source_provider_policies SET synthetic=false WHERE realm='telegram_test_fixture'");
    try {
      await sleep(350);
      await drain(w);
      const items = (await owner.query('SELECT state,reason FROM procurement_job_items WHERE job_id=$1', [pending.jobId])).rows;
      assert.deepEqual(items, [{ state: 'QUARANTINED', reason: 'ENVIRONMENT_REALM_MISMATCH' }]);
      assert.equal((await owner.query("SELECT count(*)::int AS n FROM source_profile_evidence WHERE method='OWNER_REVIEW'")).rows[0].n, 0);
      assert.equal((await value(admin, 'SELECT commerce_public_stock($1,$2) AS result', [plan, [publicEndpoint]])).stockQuantity, 0);
    } finally {
      await owner.query("UPDATE source_provider_policies SET synthetic=true WHERE realm='telegram_test_fixture'");
    }
  });

  await t.test('R1-03 evidence must cover paymentDeadline + term + margin (below, equal, above the bound)', async () => {
    await quiesce();
    const holdSeconds = (await owner.query('SELECT hold_seconds FROM checkout_policies ORDER BY revision DESC LIMIT 1')).rows[0].hold_seconds;
    const span = holdSeconds + 1200 + 60; // hold + term + safety margin
    const manual = await stock('r103-manual', 'MANUAL', 7200, 3000);
    const external = await stock('r103-external', 'EXTERNAL_PURCHASED', 7200, 2900);
    for (const source of [manual, external]) {
      const earliest = (await owner.query(`SELECT min(e.valid_until) AS e FROM source_profile_evidence e
        JOIN source_readiness r ON r.current_profile_id=e.profile_id WHERE r.source_id=$1`, [source])).rows[0].e;
      const atBound = new Date(earliest.getTime() - span * 1000);
      const c = await owner.connect();
      try {
        await c.query('BEGIN');
        await c.query("SELECT set_config('shoptns.evidence_horizon','on',true)");
        const candidate = async checked => (await c.query('SELECT commerce_compatibility_at($1,$2,$3,$4,$5) AS r',
          [source, version, [publicEndpoint], checked, holdSeconds])).rows[0].r;
        assert.equal((await candidate(new Date(atBound.getTime() - 1000))).preliminaryCandidate, true, 'below the bound');
        const equal = await candidate(atBound);
        assert.equal(equal.preliminaryCandidate, false, 'evidence ending exactly at the horizon');
        assert.ok(equal.operationalReasons.includes('EVIDENCE_HORIZON_INSUFFICIENT'));
        assert.equal((await candidate(new Date(atBound.getTime() + 1000))).preliminaryCandidate, false, 'above the bound');
      } finally { await c.query('ROLLBACK'); c.release(); }
    }
    // End to end: stock whose evidence ends before the horizon is not "stock" for a Buyer preparation.
    await owner.query("UPDATE sources SET status='DISABLED' WHERE status<>'DISABLED'");
    await stock('r103-short', 'MANUAL', 7200, span - 60);
    const started = await demand('9631');
    assert.equal(started.state, 'PREPARING', JSON.stringify(started));
  });

  await t.test('R1-04 holds on a shared wallet never exceed the snapshot; period cap follows dispatch time', async () => {
    await quiesce();
    await approve({}, env.accountB);
    const first = await demand('9641');
    assert.equal(first.state, 'PREPARING');
    const w = newWorker('r104');
    const claim = await w.claim();
    assert.equal(claim.jobId, first.jobId);
    await value(worker, 'SELECT procurement_record_balance($1,$2,$3,1000,$4,$5,ARRAY[]::text[]) AS result',
      [first.jobId, 'r104', claim.fencing, 'USD', new Date()]);
    const quoteB = await quoteFor(1, 'acct-b', env.accountB);
    assert.deepEqual(await confirm(quoteB, 1, '1000'), { state: 'UNAVAILABLE', reason: 'INSUFFICIENT_BALANCE' });
    assert.equal((await owner.query("SELECT sum(amount_minor)::text AS total FROM procurement_holds WHERE state='HELD'")).rows[0].total, '1000');
    // Period cap: a hold created yesterday and not yet dispatched is spent today, not yesterday.
    await quiesce();
    await approve({ maxPeriodTotalMinor: '1500' });
    const x = await batch(1, '1000');
    assert.equal(x.state, 'PREPARING', JSON.stringify(x));
    await owner.query("UPDATE procurement_holds SET created_at=clock_timestamp()-interval '2 days' WHERE job_id=$1", [x.jobId]);
    assert.deepEqual(await batch(1, '1000'), { state: 'UNAVAILABLE', reason: 'PERIOD_CAP' });
    await approve();
  });

  await t.test('R1-05 replay only under the idempotency contract recorded at dispatch', async () => {
    const lost = async options => {
      await quiesce();
      supplier.control({ createFailure: 'before' });
      const created = await batch(1, '1000');
      await newWorker(undefined, options).tick();
      assert.ok(['UNKNOWN', 'RECONCILE_REVIEW'].includes((await job(created.jobId)).state));
      supplier.control({ createFailure: null });
      return created;
    };
    const received = () => supplier.commands('create-received').length;
    // Dispatched without a guarantee: a later idempotent configuration cannot replay it.
    let created = await lost({});
    let before = received();
    await drain(newWorker(undefined, { idempotentCreate: true }));
    assert.equal(received(), before, 'no replay without a recorded guarantee');
    assert.equal((await hold(created.jobId)).state, 'HELD');
    // Dispatched with a guarantee: the same connector revision replays once and the order completes.
    created = await lost({ idempotentCreate: true });
    assert.ok((await job(created.jobId)).dispatch_idempotency_until);
    await owner.query("UPDATE procurement_jobs SET state='UNKNOWN' WHERE id=$1 AND state='RECONCILE_REVIEW'", [created.jobId]);
    await drain(newWorker(undefined, { idempotentCreate: true, lookupLimit: 50 }));
    assert.equal((await job(created.jobId)).state, 'ELIGIBLE');
    assert.equal(supplier.commands('create').length, 1);
    // Another endpoint (different connector revision) never receives a replay.
    created = await lost({ idempotentCreate: true });
    await owner.query("UPDATE procurement_jobs SET state='UNKNOWN',lookup_attempts=0 WHERE id=$1", [created.jobId]);
    before = received();
    await drain(newWorker(undefined, { idempotentCreate: true, baseUrl: `http://localhost:${env.supplierPort}` }));
    assert.equal(received(), before, 'no replay to another connector revision');
    // An expired idempotency window only looks up.
    created = await lost({ idempotentCreate: true, idempotencyWindowSeconds: 1 });
    await owner.query("UPDATE procurement_jobs SET state='UNKNOWN',lookup_attempts=0 WHERE id=$1", [created.jobId]);
    await sleep(1200);
    before = received();
    await drain(newWorker(undefined, { idempotentCreate: true, idempotencyWindowSeconds: 1 }));
    assert.equal(received(), before, 'no replay after the window');
    // Stop-new also blocks a replay.
    created = await lost({ idempotentCreate: true });
    await owner.query("UPDATE procurement_jobs SET state='UNKNOWN',lookup_attempts=0 WHERE id=$1", [created.jobId]);
    await controls(true, false, 'stop');
    before = received();
    await drain(newWorker(undefined, { idempotentCreate: true }));
    assert.equal(received(), before, 'no replay while purchases are stopped');
  });

  await t.test('R1-06 no charge evidence: no release, no assumed settlement; per-item fee/discount', async () => {
    // Rejected with an unknown charge keeps the hold.
    await quiesce();
    supplier.control({ createFailure: 'after', hideCharge: true, markRejected: true });
    const rejected = await batch(1, '1000');
    await drain(newWorker());
    assert.notEqual((await job(rejected.jobId)).state, 'REJECTED_FINAL');
    assert.equal((await hold(rejected.jobId)).state, 'HELD');
    assert.equal((await hold(rejected.jobId)).actual_minor, null);
    // Delivery complete without a charge waits; the charge settles it later.
    await quiesce();
    supplier.control({ hideCharge: true });
    const unpriced = await batch(1, '1000');
    const w = newWorker();
    await drain(w);
    let j = await job(unpriced.jobId);
    assert.equal(j.state, 'RECEIVED');
    assert.equal(j.last_reason, 'AWAITING_CHARGE');
    assert.equal((await hold(unpriced.jobId)).state, 'HELD');
    assert.equal((await hold(unpriced.jobId)).actual_minor, null);
    supplier.control({ hideCharge: false });
    await drain(w);
    assert.equal((await job(unpriced.jobId)).state, 'ELIGIBLE');
    assert.equal((await hold(unpriced.jobId)).state, 'SETTLED');
    assert.equal((await hold(unpriced.jobId)).actual_minor, '1000');
    // Partial delivery with fee and discount: actual charge, fee and discount allocated per item.
    await quiesce();
    supplier.control({ unitMinor: '1000', feeMinor: '300', discountMinor: '100', delivery: 'partial', deliverCount: 2 });
    const partial = await batch(4, '4200');
    await drain(newWorker());
    const rows = (await owner.query('SELECT state,actual_minor,fee_minor,discount_minor FROM procurement_job_items WHERE job_id=$1 ORDER BY ordinal',
      [partial.jobId])).rows;
    assert.deepEqual(rows.map(r => r.state), ['READY', 'READY', 'MISSING', 'MISSING']);
    assert.deepEqual(rows.map(r => [r.actual_minor, r.fee_minor, r.discount_minor]), Array(4).fill(['1050', '75', '25']));
    assert.equal((await hold(partial.jobId)).actual_minor, '4200');
    assert.equal((await job(partial.jobId)).review_required, true);
  });

  await t.test('R1-07 fencing fails closed; receipts need an issued attempt; conflicting receipts block import', async () => {
    await quiesce();
    const created = await batch(1, '1000');
    const w = newWorker('r107');
    const claimed = await w.claim();
    assert.equal(await value(worker, 'SELECT procurement_release($1,$2,NULL,0,NULL) AS result', [created.jobId, 'r107']), false);
    assert.deepEqual(await value(worker, 'SELECT procurement_record_dispatch($1,$2,NULL,$3,NULL,NULL,NULL) AS result',
      [created.jobId, 'r107', 'ACCEPTED']), { ok: false, reason: 'LEASE_LOST' });
    await w.process(claimed);
    await drain(w);
    const done = await job(created.jobId);
    assert.equal(done.state, 'ELIGIBLE');
    const receipt = (fencing, workerId, account, item, secret) => {
      const sourceId = randomUUID();
      const e = env.credentials.encrypt(secret, sourceId);
      return value(worker, 'SELECT procurement_store_delivery($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) AS result',
        [created.jobId, workerId, fencing, done.reference, account, item, sourceId, 'SKU-1', 'acct-x', 'quota-x', env.at(86400),
          e.credential, e.nonce, e.auth_tag, e.key_version, e.fingerprint]);
    };
    assert.equal(await receipt(done.fencing, 'intruder', 'acct-a', 'intruder-item', 'x'), false, 'worker never held the job');
    assert.equal(await receipt(claimed.fencing, 'r107', 'acct-b', 'wrong-account', 'x'), false, 'wrong supplier account');
    // Conflict: the supplier item is reported again with another credential before import.
    await quiesce();
    supplier.control({ delivery: 'late', lateMs: 400 });
    const late = await batch(1, '1000');
    const v = newWorker('r107b');
    await v.tick();
    const pending = await job(late.jobId);
    assert.ok(pending.supplier_order_id, pending.state);
    const sourceId = randomUUID();
    const e = env.credentials.encrypt('conflicting-secret', sourceId);
    const attempt = (await owner.query('SELECT fencing FROM procurement_attempts WHERE job_id=$1 AND worker=$2 ORDER BY fencing DESC LIMIT 1',
      [late.jobId, 'r107b'])).rows[0].fencing;
    assert.equal(await value(worker, 'SELECT procurement_store_delivery($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) AS result',
      [late.jobId, 'r107b', attempt, pending.reference, 'acct-a', pending.supplier_order_id + '-1', sourceId, 'SKU-1', 'acct-x', 'quota-x',
        env.at(86400), e.credential, e.nonce, e.auth_tag, e.key_version, e.fingerprint]), true);
    await sleep(450);
    await drain(v);
    const after = await job(late.jobId);
    assert.notEqual(after.state, 'ELIGIBLE');
    assert.equal(after.review_required, true);
    assert.equal(after.last_reason, 'RECEIPT_CONFLICT');
    assert.ok((await owner.query('SELECT count(*)::int AS n FROM procurement_delivery_conflicts WHERE job_id=$1', [late.jobId])).rows[0].n >= 1);
    assert.equal((await owner.query("SELECT count(*)::int AS n FROM procurement_job_items WHERE job_id=$1 AND state='READY'", [late.jobId])).rows[0].n, 0);
  });

  await t.test('R1-08 batch replay compares input, concurrent confirmations replay, create carries the quote', async () => {
    await quiesce();
    const quote = await quoteFor(2);
    const first = await confirm(quote, 2, '2000');
    assert.equal(first.state, 'PREPARING');
    assert.equal((await confirm(quote, 2, '2000')).jobId, first.jobId);
    assert.deepEqual(await confirm(quote, 2, '2500'), { state: 'UNAVAILABLE', reason: 'REPLAY_MISMATCH' });
    const concurrent = await quoteFor(1);
    const both = await Promise.all([confirm(concurrent, 1, '1000'), confirm(concurrent, 1, '1000')]);
    assert.equal(both[0].jobId, both[1].jobId);
    assert.equal(both.filter(r => r.replayed).length, 1);
    await drain(newWorker());
    const firstReference = (await job(first.jobId)).reference;
    const created = supplier.commands('create').find(e => e.reference === firstReference);
    const observed = (await owner.query("SELECT payload FROM procurement_observations WHERE job_id=$1 AND kind='QUOTE'", [first.jobId])).rows[0].payload;
    assert.equal(created.quoteRef, observed.quoteRef);
    assert.equal(created.expectedTotalMinor, '2000');
    // The quote expires while the balance is read: no create.
    await quiesce();
    supplier.control({ quoteTtlMs: 300, balanceDelayMs: 500 });
    const expiring = await batch(1, '1000');
    await newWorker().tick();
    assert.equal(supplier.commands('create-received').length, 0);
    const j = await job(expiring.jobId);
    assert.equal(j.state, 'BUDGET_HELD');
    assert.equal(j.last_reason, 'QUOTE_EXPIRED');
  });

  await t.test('R1-09 emergency stops a claimed job before any call; stop-new keeps reconciling UNKNOWN', async () => {
    await quiesce();
    await batch(1, '1000');
    const w = newWorker();
    const claimed = await w.claim();
    const before = supplier.ledger.length;
    await controls(false, true, 'emergency drill');
    await w.process(claimed);
    assert.equal(supplier.ledger.length, before, 'no connector call after emergency');
    assert.equal((await job(claimed.jobId)).state, 'BUDGET_HELD');
    await quiesce();
    supplier.control({ createFailure: 'before' });
    const unknown = await batch(1, '1000');
    await newWorker().tick();
    assert.equal((await job(unknown.jobId)).state, 'UNKNOWN');
    supplier.control({ createFailure: null });
    await controls(true, false, 'stop new');
    const lookups = supplier.commands('lookup').length;
    const received = supplier.commands('create-received').length;
    const reconciler = newWorker(undefined, { lookupLimit: 50 });
    await drain(reconciler, 3);
    assert.ok(supplier.commands('lookup').length > lookups, 'stop-new keeps lookups');
    assert.equal(supplier.commands('create-received').length, received);
    await controls(true, true, 'emergency');
    const frozen = supplier.ledger.length;
    await drain(reconciler, 3);
    assert.equal(supplier.ledger.length, frozen, 'emergency stops lookups too');
  });

  await t.test('R1-11 Admin job detail projects allowlisted, secret-free fields only', async () => {
    await quiesce();
    supplier.control({ itemMetadata: { note: 'sk-canary-meta' } });
    const created = await batch(1, '1000');
    const w = newWorker('r111');
    await drain(w);
    const fencing = (await job(created.jobId)).fencing;
    await value(worker, 'SELECT procurement_observe($1,$2,$3,$4,$5) AS result', [created.jobId, 'r111', fencing, 'LOOKUP',
      { found: true, orderId: 'o1', status: 'DELIVERED', secret: 'sk-canary-1', note: 'sk-canary-2' }]);
    await value(worker, 'SELECT procurement_observe($1,$2,$3,$4,$5) AS result', [created.jobId, 'r111', fencing, 'ERROR',
      { phase: 'lookup', reason: 'sk-canary-3 leaked text' }]);
    supplier.control({ itemMetadata: null, reject: true, rejectReason: 'SK_CANARY_SECRET_9' });
    const rejected = await batch(1, '1000');
    await drain(w);
    assert.equal((await job(rejected.jobId)).state, 'REJECTED_FINAL');
    for (const id of [created.jobId, rejected.jobId]) {
      const detail = JSON.stringify(await value(admin, 'SELECT procurement_job_detail($1) AS result', [id]));
      assert.doesNotMatch(detail, /canary/i, detail);
    }
  });

  await t.test('R1-12 bounded lookups move UNKNOWN to review; it is no longer claimed; late receipts still land', async () => {
    await quiesce();
    supplier.control({ createFailure: 'before' });
    const created = await batch(1, '1000');
    const w = newWorker('r112', { lookupLimit: 3 });
    await drain(w, 20);
    const j = await job(created.jobId);
    assert.equal(j.state, 'RECONCILE_REVIEW');
    assert.equal(supplier.commands('lookup').filter(e => e.reference === j.reference).length, 3);
    assert.equal(await w.claim(), null);
    assert.equal((await hold(created.jobId)).state, 'HELD');
    const attempt = (await owner.query('SELECT fencing FROM procurement_attempts WHERE job_id=$1 ORDER BY fencing DESC LIMIT 1', [created.jobId])).rows[0].fencing;
    const sourceId = randomUUID();
    const e = env.credentials.encrypt('late-' + sourceId, sourceId);
    assert.equal(await value(worker, 'SELECT procurement_store_delivery($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) AS result',
      [created.jobId, 'r112', attempt, j.reference, 'acct-a', 'late-1', sourceId, 'SKU-1', 'acct-x', 'quota-x', env.at(86400),
        e.credential, e.nonce, e.auth_tag, e.key_version, e.fingerprint]), true);
  });

  await t.test('QA-02 an UNKNOWN job past its deadline stops polling even when lookup reads fail', async () => {
    await quiesce();
    supplier.control({ createFailure: 'before', lookupStatus: 503 });
    const created = await batch(1, '1000');
    const w = newWorker('qa02', { lookupLimit: 1000 });
    await w.tick();
    assert.equal((await job(created.jobId)).state, 'UNKNOWN');
    await drain(w, 3);
    assert.equal((await job(created.jobId)).state, 'UNKNOWN', 'read failures alone never reach the lookup bound');
    await owner.query("UPDATE procurement_jobs SET deadline_at=clock_timestamp()-interval '1 second' WHERE id=$1", [created.jobId]);
    await drain(w, 5);
    const j = await job(created.jobId);
    assert.equal(j.state, 'RECONCILE_REVIEW');
    assert.equal((await hold(created.jobId)).state, 'HELD');
    const lookups = supplier.commands('lookup').length;
    await drain(w, 10);
    assert.equal(supplier.commands('lookup').length, lookups, 'no polling after the stop point');
  });

  await t.test('QA-03/04/05 refusals carry their reason through the Admin API; replay reports the real state', async () => {
    await quiesce();
    process.env.PROCUREMENT_CONNECTORS = JSON.stringify({ fixture: { kind: 'fixture-http', baseUrl: `http://127.0.0.1:${env.supplierPort}` } });
    const { ProcurementAdmin } = await import('../dist/procurement/admin.js');
    const { SafeErrorFilter } = await import('../dist/security/error.filter.js');
    const session = { pool: admin, transaction: async run => {
      const c = await admin.connect();
      try { await c.query('BEGIN'); const r = await run(c); await c.query('COMMIT'); return r; }
      catch (error) { await c.query('ROLLBACK'); throw error; } finally { c.release(); }
    } };
    const service = new ProcurementAdmin(session, { approvedPublicHttps: () => [publicEndpoint] });
    const respond = error => {
      let sent;
      const res = { headersSent: false, status(code) { sent = { code }; return this; }, json(body) { sent.body = body; } };
      new SafeErrorFilter().catch(error, { switchToHttp: () => ({ getResponse: () => res, getRequest: () => ({ url: '/admin/procurement/batches' }) }) });
      return sent;
    };
    const expires = new Date(Date.now() + 3600000).toISOString();
    const quote = await service.quote(actor, { offerId: env.offer, accountId: env.account, quantity: 2 });
    const refused = await service.createBatch(actor, { quoteId: quote.id, quantity: 2, maxTotalMinor: '1999', currency: 'USD', expiresAt: expires })
      .then(() => null, error => error);
    assert.deepEqual(respond(refused), { code: 409, body: { error: { code: 'procurement_quote_mismatch', message: 'Resource conflict', type: 'gateway_error' } } });
    const created = await service.createBatch(actor, { quoteId: quote.id, quantity: 2, maxTotalMinor: '2000', currency: 'USD', expiresAt: expires });
    const mismatch = await service.createBatch(actor, { quoteId: quote.id, quantity: 2, maxTotalMinor: '9999', currency: 'USD', expiresAt: expires })
      .then(() => null, error => error);
    assert.equal(respond(mismatch).body.error.code, 'procurement_replay_mismatch');
    await drain(newWorker());
    const replay = await service.createBatch(actor, { quoteId: quote.id, quantity: 2, maxTotalMinor: '2000', currency: 'USD', expiresAt: expires });
    assert.equal(replay.replayed, true);
    assert.equal(replay.jobState, 'ELIGIBLE');
    assert.equal(replay.jobId, created.jobId);
    await controls(true, false, 'stop');
    const quote2 = await service.quote(actor, { offerId: env.offer, accountId: env.account, quantity: 1 });
    const stopped = await service.createBatch(actor, { quoteId: quote2.id, quantity: 1, maxTotalMinor: '1000', currency: 'USD', expiresAt: expires })
      .then(() => null, error => error);
    assert.equal(respond(stopped).body.error.code, 'procurement_purchases_stopped');
    await controls(false, false, 'resume');
    // QA-01: a Backend without a connector entry says so instead of a generic failure.
    process.env.PROCUREMENT_CONNECTORS = '{}';
    const unconfigured = await new ProcurementAdmin(session, { approvedPublicHttps: () => [publicEndpoint] })
      .quote(actor, { offerId: env.offer, accountId: env.account, quantity: 1 }).then(() => null, error => error);
    assert.deepEqual([respond(unconfigured).code, respond(unconfigured).body.error.code], [503, 'procurement_connector_not_configured']);
  });

  await t.test('R1-01 a Plan Version replaced before dispatch is never bought', async () => {
    await quiesce();
    const started = await demand('9691');
    assert.equal(started.state, 'PREPARING');
    const tier = (await owner.query('SELECT service_tier_id FROM plan_versions WHERE id=$1', [version])).rows[0].service_tier_id;
    await value(owner, "SELECT subscription_publish_plan($1,$2,1200,2,'XTR',NULL) AS result", [plan, tier]);
    await drain(newWorker());
    assert.equal(supplier.commands('create-received').length, 0);
    const j = await job(started.jobId);
    assert.equal(j.state, 'CANCELLED');
    assert.equal(j.last_reason, 'TERMS_CHANGED');
    assert.equal((await hold(started.jobId)).state, 'RELEASED');
    const outbox = (await owner.query('SELECT kind FROM procurement_outbox WHERE intent_id=$1', [started.intentId])).rows.map(r => r.kind);
    assert.deepEqual(outbox, ['TERMS_CHANGED']);
  });
});

test('R2 finding R1-10: open preparations hold rollout slots; the application flag gates authorization', { timeout: 180000 }, async t => {
  const env = await procurementEnvironment(t, { name: 'shop_tns_telegram_pilot', synthetic: false });
  const { owner, admin, value, version, stock, publicEndpoint } = env;
  const bot = '702', gateway = 'http://127.0.0.1:3000/v1';
  for (let i = 0; i < 3; i++) await stock('slot-' + i);
  await owner.query(`INSERT INTO telegram_live_pilot(bot_id,buyer_id,plan_version_id,max_stars,gateway_base_url,terms_url)
    VALUES($1,'772000',$2,49,$3,'https://shop.example.test/terms')`, [bot, version, gateway]);
  await owner.query(`INSERT INTO telegram_live_rollouts(bot_id,revision,plan_version_ids,max_stars,max_open_checkouts,
    max_buyer_open_checkouts,max_total_checkouts,enabled) VALUES($1,1,$2,10,1,1,5,true)`, [bot, [version]]);
  const policy = await env.approve();
  const reserve = buyer => value(admin, 'SELECT telegram_reserve($1,$2,$3,$4,$5,$6,$7,$8) AS result',
    [bot, buyer, version, op(), [publicEndpoint], 'prod', gateway, true]);
  // An open rollout preparation for another Buyer occupies the single open slot.
  const preparation = await value(owner, `INSERT INTO procurement_intents(kind,bot_id,buyer_id,plan_version_id,action_key,realm,
      gateway_url,rollout,price_amount,duration_seconds,offer_id,account_id,policy_id,quantity,max_total_minor,currency,expires_at)
    VALUES('BUYER_DEMAND',$1,772001,$2,$3,'prod',$4,true,1,1200,$5,$6,$7,1,1000,'USD',clock_timestamp()+interval '1 hour')
    RETURNING id AS result`, [bot, version, op(), gateway, env.offer, env.account, policy.id]);
  assert.equal(await reserve('772002'), null, 'the preparation holds the open slot');
  await owner.query("UPDATE procurement_intents SET state='FAILED' WHERE id=$1", [preparation]);
  const checkout = await reserve('772002');
  assert.ok(checkout);
  // With the application flag off, a rollout checkout is never authorized, whichever entry point is used.
  assert.equal(await value(admin, 'SELECT telegram_dispatch($1,NULL) AS result', [checkout.id]), true);
  assert.equal(await value(admin, 'SELECT telegram_dispatch($1,9) AS result', [checkout.id]), true);
  const authorize = flag => value(admin, `SELECT telegram_authorize($1,$2,$3,$4,$5,$6,$7,$8,$9${flag === undefined ? '' : ',$10'}) AS result`,
    [bot, '772002', checkout.id, 'pre-r110', checkout.amount, 'XTR', [publicEndpoint], 'prod', gateway, ...(flag === undefined ? [] : [flag])]);
  assert.equal(await authorize(), false);
  assert.equal(await authorize(false), false);
  assert.equal(await authorize(true), true);
  // The prod realm offers no automatic Buyer preparation in R2 (LIVE resources are never auto-reviewed).
  assert.equal(await value(admin, 'SELECT procurement_buyer_preparable($1,$2,$3) AS result', [bot, version, 'prod']), false);
});
