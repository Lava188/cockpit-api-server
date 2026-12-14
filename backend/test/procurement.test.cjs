const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { procurementEnvironment } = require('./fixtures/procurement-setup.cjs');

const op = () => randomUUID().replaceAll('-', '').slice(0, 16);

test('procurement core: privileges, stock order, Buyer preparation, batches, budget and reconciliation', { timeout: 240000 }, async t => {
  const env = await procurementEnvironment(t);
  const { owner, admin, worker, value, actor, version, supplier, approve, stock, newWorker, drain, stockCount, publicEndpoint } = env;
  const bot = '319';
  const job = async id => (await owner.query('SELECT * FROM procurement_jobs WHERE id=$1', [id])).rows[0];
  const hold = async id => (await owner.query('SELECT * FROM procurement_holds WHERE job_id=$1', [id])).rows[0];
  const items = async id => (await owner.query('SELECT state,count(*)::int AS n FROM procurement_job_items WHERE job_id=$1 GROUP BY state', [id]))
    .rows.reduce((all, row) => ({ ...all, [row.state]: row.n }), {});
  const customers = async () => (await owner.query('SELECT count(*)::int AS n FROM clients')).rows[0].n;
  const demand = (buyer, operation = op()) => value(admin, 'SELECT procurement_buyer_demand($1,$2,$3,$4,$5,$6,$7,$8) AS result',
    [bot, buyer, version, operation, [publicEndpoint], 'test', null, false]);
  const reserve = (buyer, operation = op()) => value(admin, 'SELECT telegram_reserve($1,$2,$3,$4,$5) AS result',
    [bot, buyer, version, operation, [publicEndpoint]]);
  const quoteBatch = async (quantity, extra = {}) => {
    const q = await (await fetch(`http://127.0.0.1:${env.supplierPort}/quote`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ account: 'acct-a', sku: 'SKU-1', quantity }) })).json();
    return value(admin, 'SELECT procurement_record_quote($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS result',
      [actor, env.offer, env.account, quantity, q.unitMinor, q.feeMinor, q.discountMinor, q.totalMinor, q.currency, q.quoteRef,
        q.observedAt, extra.expiresAt ?? q.expiresAt]);
  };
  const batch = async (quantity, maxTotal, extra = {}) => value(admin, 'SELECT procurement_create_batch($1,$2,$3,$4,$5,$6) AS result',
    [actor, extra.quote ?? await quoteBatch(quantity), quantity, maxTotal, 'USD', env.at(3600)]);
  // Isolate scenarios: no open jobs, no sellable stock, no exposure carried over.
  const quiesce = async () => {
    await owner.query("UPDATE procurement_jobs SET state='CANCELLED',lease_owner=NULL,lease_expires_at=NULL WHERE state NOT IN ('ELIGIBLE','QUARANTINED','REJECTED_FINAL','CLOSED','CANCELLED')");
    await owner.query("UPDATE procurement_intents SET state='CLOSED' WHERE state IN ('OPEN','READY')");
    await owner.query("UPDATE procurement_holds SET state='RELEASED' WHERE state<>'RELEASED'");
    await owner.query("UPDATE sources SET status='DISABLED' WHERE status<>'DISABLED'");
    await owner.query("UPDATE procurement_outbox SET finished_at=clock_timestamp(),outcome='SKIPPED' WHERE finished_at IS NULL");
    assert.equal(await stockCount(), 0);
  };
  const resetHolds = async () => {
    // Close finished test jobs' exposure so later scenarios start with a clean wallet budget.
    await owner.query("UPDATE procurement_holds SET state='RELEASED' WHERE state<>'RELEASED'");
  };

  await t.test('restricted roles: worker and Admin are separated, no direct table access', async () => {
    const { validateAdminPrivileges, validateProcurementWorkerPrivileges, validateGatewayPrivileges } = await import('../dist/admin/privileges.js');
    await validateAdminPrivileges(admin, true, true, true);
    await validateProcurementWorkerPrivileges(worker);
    for (const sql of ['SELECT * FROM procurement_jobs', 'SELECT * FROM procurement_deliveries', 'SELECT * FROM sources',
      "SELECT procurement_approve_policy(gen_random_uuid(),gen_random_uuid(),'{}')", 'SELECT procurement_overview(10,ARRAY[]::text[])',
      "SELECT procurement_set_controls(gen_random_uuid(),false,false,'x')"]) {
      await assert.rejects(worker.query(sql), { code: '42501' }, sql);
    }
    for (const sql of ['SELECT * FROM procurement_policies', "SELECT procurement_claim('x',10)",
      'SELECT procurement_import(gen_random_uuid(),$$x$$,1,ARRAY[]::text[],true)']) {
      await assert.rejects(admin.query(sql), { code: '42501' }, sql);
    }
    await owner.query('GRANT SELECT ON procurement_jobs TO procurement_worker');
    await assert.rejects(validateProcurementWorkerPrivileges(worker), /column privileges mismatch/);
    await owner.query('REVOKE SELECT ON procurement_jobs FROM procurement_worker');
    // Policy revisions are immutable.
    const policy = await approve();
    assert.equal(policy.revision, 1);
    await assert.rejects(owner.query('UPDATE procurement_policies SET max_exposure_minor=1 WHERE id=$1', [policy.id]), /immutable/);
    void validateGatewayPrivileges;
  });

  await t.test('stock order: MANUAL, then EXTERNAL_PURCHASED, then preparation; empty wallet still sells stock', async () => {
    supplier.reset();
    supplier.control({});
    env.supplier.wallets['wallet-1'].availableMinor = '0';
    const external = await stock('ext-1', 'EXTERNAL_PURCHASED');
    const manual = await stock('man-1', 'MANUAL');
    assert.equal(await stockCount(), 2);
    // With stock available the Buyer branch never buys: it asks the bot to retry the normal reservation.
    assert.deepEqual(await demand('9001'), { state: 'RETRY' });
    const first = await reserve('9001');
    const second = await reserve('9002');
    const sourceOf = async id => (await owner.query('SELECT s.source_type FROM commerce_orders o JOIN sources s ON s.id=o.source_id WHERE o.id=$1', [id])).rows[0].source_type;
    assert.equal(await sourceOf(first.id), 'MANUAL');
    assert.equal(await sourceOf(second.id), 'EXTERNAL_PURCHASED');
    assert.equal(await reserve('9003'), null);
    assert.equal(supplier.ledger.length, 0, 'no supplier call while stock exists');
    void external; void manual;
  });

  await t.test('concurrent Buyers never receive the same source', async () => {
    await stock('con-1');
    await stock('con-2', 'EXTERNAL_PURCHASED');
    const before = await stockCount();
    assert.equal(before, 2);
    const buyers = Array.from({ length: before + 3 }, (_, i) => String(9100 + i));
    const results = await Promise.all(buyers.map(b => reserve(b)));
    const won = results.filter(Boolean);
    assert.equal(won.length, before);
    const allowances = (await owner.query('SELECT allowance_id FROM commerce_orders WHERE id=ANY($1)', [won.map(r => r.id)])).rows.map(r => r.allowance_id);
    assert.equal(new Set(allowances).size, before);
  });

  // Remove stock to exercise the preparation branch.
  await owner.query("UPDATE sources SET status='DISABLED' WHERE source_type IN ('MANUAL','EXTERNAL_PURCHASED')");
  assert.equal(await stockCount(), 0);

  await t.test('Buyer preparation: no Customer, replay returns the same preparation, worker imports and reserves', async () => {
    supplier.reset();
    env.supplier.wallets['wallet-1'].availableMinor = '100000';
    const before = await customers();
    const operation = op();
    const started = await demand('9201', operation);
    assert.equal(started.state, 'PREPARING', JSON.stringify(started));
    const again = await demand('9201');
    assert.equal(again.state, 'PREPARING');
    assert.equal(again.intentId, started.intentId);
    assert.equal(again.replayed, true);
    assert.equal((await hold(started.jobId)).amount_minor, '1000');
    const w = newWorker();
    await drain(w);
    const j = await job(started.jobId);
    assert.equal(j.state, 'ELIGIBLE');
    assert.equal((await hold(started.jobId)).state, 'SETTLED');
    assert.equal((await hold(started.jobId)).actual_minor, '1000');
    const intent = (await owner.query('SELECT * FROM procurement_intents WHERE id=$1', [started.intentId])).rows[0];
    assert.equal(intent.state, 'READY');
    assert.ok(intent.checkout_id);
    const order = (await owner.query('SELECT o.*,s.source_type FROM commerce_orders o JOIN sources s ON s.id=o.source_id WHERE o.id=$1', [intent.checkout_id])).rows[0];
    assert.equal(order.source_type, 'EXTERNAL_PURCHASED');
    assert.equal(order.customer_id, null);
    assert.equal(await customers(), before, 'no Customer before verified payment');
    const event = await value(admin, 'SELECT procurement_claim_event($1) AS result', [bot]);
    assert.equal(event.kind, 'SOURCE_READY');
    assert.equal(event.checkout.id, intent.checkout_id);
    assert.equal(await value(admin, 'SELECT procurement_finish_event($1,$2,$3,$4) AS result', [bot, event.id, event.token, 'SENT']), true);
    assert.equal(await value(admin, 'SELECT procurement_claim_event($1) AS result', [bot]), null);
    // Pressing Buy again returns to the prepared checkout instead of buying again.
    const ready = await demand('9201');
    assert.equal(ready.state, 'READY');
    assert.equal(ready.checkout.id, intent.checkout_id);
    assert.equal(supplier.commands('create').length, 1);
    // The checkout follows the existing invoice/pre-checkout path.
    assert.equal(await value(admin, 'SELECT telegram_dispatch($1,NULL) AS result', [intent.checkout_id]), true);
    assert.equal(await value(admin, 'SELECT telegram_dispatch($1,7) AS result', [intent.checkout_id]), true);
    assert.equal(await value(admin, 'SELECT telegram_authorize($1,$2,$3,$4,$5,$6,$7) AS result',
      [bot, '9201', intent.checkout_id, 'pre-1', order.price_amount, 'XTR', [publicEndpoint]]), true);
    await resetHolds();
  });

  await t.test('Admin batch: 10 ordered, 7 delivered, 2 defective -> 5 ready; receipts idempotent', async () => {
    supplier.reset();
    supplier.control({ delivery: 'partial', deliverCount: 7, defects: 2 });
    const before = await stockCount();
    const created = await batch(10, '10000');
    assert.equal(created.state, 'PREPARING', JSON.stringify(created));
    const quoteId = (await owner.query('SELECT quote_id FROM procurement_intents WHERE id=$1', [created.intentId])).rows[0].quote_id;
    const replay = await value(admin, 'SELECT procurement_create_batch($1,$2,10,10000,$3,$4) AS result', [actor, quoteId, 'USD', env.at(3600)]);
    assert.equal(replay.jobId, created.jobId);
    const w = newWorker();
    await drain(w);
    assert.deepEqual(await items(created.jobId), { READY: 5, FAILED: 2, MISSING: 3 });
    const j = await job(created.jobId);
    assert.equal(j.state, 'ELIGIBLE');
    assert.equal(j.review_required, true);
    assert.equal(await stockCount(), before + 5);
    assert.equal(supplier.commands('create').length, 1);
    // A second pass over the same deliveries imports nothing new.
    const sources = (await owner.query("SELECT count(*)::int AS n FROM sources WHERE source_type='EXTERNAL_PURCHASED'")).rows[0].n;
    await owner.query("UPDATE procurement_jobs SET state='RECEIVED' WHERE id=$1", [created.jobId]);
    await drain(w);
    assert.equal((await owner.query("SELECT count(*)::int AS n FROM sources WHERE source_type='EXTERNAL_PURCHASED'")).rows[0].n, sources);
    const overview = await value(admin, 'SELECT procurement_overview(20,$1) AS result', [[publicEndpoint]]);
    const row = overview.jobs.find(x => x.id === created.jobId);
    assert.equal(row.items.importedNotAllocated, 5);
    assert.equal(overview.offers[0].versions[0].stock, before + 5);
    await resetHolds();
  });

  await t.test('shared quota never multiplies capacity; short validity is quarantined', async () => {
    supplier.reset();
    supplier.control({ sharedQuota: true });
    const before = await stockCount();
    const shared = await batch(3, '3000');
    await drain(newWorker());
    assert.deepEqual(await items(shared.jobId), { READY: 1, DUPLICATE: 2 });
    assert.equal(await stockCount(), before + 1);
    supplier.reset();
    // Term 1200 s + hold + safety margin is not covered by a 1000 s resource.
    supplier.control({ validitySeconds: 1000 });
    const short = await batch(1, '1000');
    await drain(newWorker());
    assert.deepEqual(await items(short.jobId), { QUARANTINED: 1 });
    assert.equal((await job(short.jobId)).state, 'QUARANTINED');
    assert.equal(await stockCount(), before + 1);
    await resetHolds();
  });

  await t.test('shared wallet: Buyer and batch holds share one cap and are never debited twice', async () => {
    await quiesce();
    supplier.reset();
    env.supplier.wallets['wallet-1'].availableMinor = '3000';
    // Exposure cap 30000; batch 2 units + Buyer 1 unit fit the 3000 balance exactly.
    const a = await batch(2, '2000');
    const b = await demand('9301');
    assert.equal(b.state, 'PREPARING', JSON.stringify(b));
    // Account B shares wallet-1: its policy cannot add budget on the same wallet.
    await approve({ maxExposureMinor: '30000' }, env.accountB);
    const w = newWorker();
    await drain(w);
    assert.equal((await job(a.jobId)).state, 'ELIGIBLE');
    // R1-01: the batch's imported units are valid stock before the Buyer's dispatch, so the Buyer is served
    // from that stock and nothing more is bought.
    assert.equal((await job(b.jobId)).state, 'CANCELLED');
    assert.equal((await job(b.jobId)).last_reason, 'STOCK_AVAILABLE');
    assert.equal((await hold(b.jobId)).state, 'RELEASED');
    assert.equal(supplier.wallets['wallet-1'].availableMinor, '1000');
    assert.equal(supplier.commands('create').length, 1);
    // A second batch on account B uses the same wallet; the supplier now reports 1000 with A reflected.
    const q2 = await (await fetch(`http://127.0.0.1:${env.supplierPort}/quote`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ account: 'acct-b', sku: 'SKU-1', quantity: 1 }) })).json();
    const quoteB = await value(admin, 'SELECT procurement_record_quote($1,$2,$3,1,$4,$5,$6,$7,$8,$9,$10,$11) AS result',
      [actor, env.offer, env.accountB, q2.unitMinor, q2.feeMinor, q2.discountMinor, q2.totalMinor, q2.currency, q2.quoteRef, q2.observedAt, q2.expiresAt]);
    const second = await value(admin, 'SELECT procurement_create_batch($1,$2,1,1000,$3,$4) AS result', [actor, quoteB, 'USD', env.at(3600)]);
    assert.equal(second.state, 'PREPARING', JSON.stringify(second));
    await drain(w);
    assert.equal((await job(second.jobId)).state, 'ELIGIBLE');
    assert.equal(supplier.wallets['wallet-1'].availableMinor, '0');
    assert.equal(supplier.commands('create').length, 2);
    // The supplier now reports 0 available with both debits reflected; nothing was subtracted twice.
    assert.deepEqual(await batch(1, '1000'), { state: 'UNAVAILABLE', reason: 'INSUFFICIENT_BALANCE' });
    assert.equal(supplier.commands('create').length, 2);
    // Exposure cap across the wallet.
    await resetHolds();
    supplier.wallets['wallet-1'].availableMinor = '100000';
    // The last snapshot (0 available) is still fresh under a 600 s policy; a short-lived policy lets it age out.
    await approve({ maxExposureMinor: '2500', maxBuyerExposureMinor: '1000', balanceMaxAgeSeconds: 5 });
    await new Promise(resolve => setTimeout(resolve, 5200));
    await owner.query("UPDATE sources SET status='DISABLED' WHERE status<>'DISABLED'");
    const big = await batch(2, '2000');
    assert.equal(big.state, 'PREPARING');
    const blocked = await demand('9302');
    assert.deepEqual(blocked, { state: 'UNAVAILABLE', reason: 'EXPOSURE_CAP' });
    await drain(w);
    await resetHolds();
    await approve();
  });

  await t.test('UNKNOWN keeps exposure and never creates again; late order is reconciled', async () => {
    await quiesce();
    supplier.reset();
    supplier.wallets['wallet-1'].availableMinor = '100000';
    // Create recorded and charged, then the response fails: outcome unknown.
    supplier.control({ createFailure: 'after', delivery: 'late', lateMs: 400 });
    const created = await batch(1, '1000');
    const w = newWorker();
    await w.tick();
    let j = await job(created.jobId);
    assert.ok(['UNKNOWN', 'PENDING'].includes(j.state), j.state);
    assert.equal((await hold(created.jobId)).state, 'HELD');
    supplier.control({ createFailure: null });
    await drain(w);
    await new Promise(r => setTimeout(r, 500));
    await drain(w);
    j = await job(created.jobId);
    assert.equal(j.state, 'ELIGIBLE');
    assert.equal(supplier.commands('create').length, 1);
    assert.equal(supplier.commands('create-received').length, 1);
    // Failure before the supplier recorded anything: lookup proves nothing, so the job stays UNKNOWN with its hold.
    supplier.reset();
    supplier.control({ createFailure: 'before' });
    const lost = await batch(1, '1000');
    await drain(w);
    j = await job(lost.jobId);
    // R1-12: after the bounded unproven lookups the job waits for review and is no longer polled.
    assert.equal(j.state, 'RECONCILE_REVIEW');
    assert.equal(j.review_required, true);
    assert.equal((await hold(lost.jobId)).state, 'HELD');
    assert.equal(supplier.commands('create-received').length, 1, 'never resent without an idempotency guarantee');
    // R1-05: a guarantee that was not recorded on the original dispatch marker never authorizes a replay,
    // even if the connector is reconfigured as idempotent afterwards (replay cases: procurement-r2.test.cjs).
    supplier.control({ createFailure: null });
    const lookupsAtReview = supplier.commands('lookup').length;
    await drain(newWorker(undefined, { idempotentCreate: true }));
    // T8: a job in RECONCILE_REVIEW stays there: never claimed, never looked up, never replayed.
    assert.equal((await job(lost.jobId)).state, 'RECONCILE_REVIEW');
    assert.equal(supplier.commands('lookup').length, lookupsAtReview);
    assert.equal(supplier.commands('create-received').length, 1);
    assert.equal((await hold(lost.jobId)).state, 'HELD');
    await resetHolds();
  });

  await t.test('stop flags, overrun and definitive rejection', async () => {
    await quiesce();
    supplier.reset();
    await value(admin, 'SELECT procurement_set_controls($1,true,false,$2) AS result', [actor, 'maintenance']);
    assert.deepEqual(await demand('9401'), { state: 'UNAVAILABLE', reason: 'PURCHASES_STOPPED' });
    await value(admin, 'SELECT procurement_set_controls($1,false,false,$2) AS result', [actor, 'resume']);
    const pending = await batch(1, '1000');
    const cancelled = await batch(1, '1000');
    await value(admin, 'SELECT procurement_set_controls($1,true,false,$2) AS result', [actor, 'maintenance']);
    assert.equal(await value(admin, 'SELECT procurement_cancel_job($1,$2) AS result', [actor, cancelled.jobId]), true);
    assert.equal((await hold(cancelled.jobId)).state, 'RELEASED');
    assert.equal((await job(cancelled.jobId)).state, 'CANCELLED');
    await drain(newWorker());
    assert.equal((await job(pending.jobId)).state, 'BUDGET_HELD');
    assert.equal(supplier.ledger.filter(e => e.command !== 'quote').length, 0);
    await value(admin, 'SELECT procurement_set_controls($1,false,true,$2) AS result', [actor, 'emergency']);
    assert.equal(await env.newWorker().claim(), null);
    await value(admin, 'SELECT procurement_set_controls($1,false,false,$2) AS result', [actor, 'resume']);
    supplier.control({ overrunMinor: '500' });
    await drain(newWorker());
    const j = await job(pending.jobId);
    assert.equal(j.overrun, true);
    assert.equal(j.charged_minor, '1500');
    assert.equal((await hold(pending.jobId)).actual_minor, '1500');
    const controls = (await owner.query('SELECT * FROM procurement_controls')).rows[0];
    assert.equal(controls.stop_new_purchases, true);
    assert.equal(controls.reason, 'SUPPLIER_OVERRUN');
    await value(admin, 'SELECT procurement_set_controls($1,false,false,$2) AS result', [actor, 'reviewed overrun']);
    supplier.reset();
    supplier.control({ reject: true });
    const rejected = await batch(1, '1000');
    await drain(newWorker());
    assert.equal((await job(rejected.jobId)).state, 'REJECTED_FINAL');
    assert.equal((await hold(rejected.jobId)).state, 'RELEASED');
    await resetHolds();
  });

  await t.test('lease and fencing: a fenced worker can append receipts but cannot change state', async () => {
    await quiesce();
    supplier.reset();
    const created = await batch(1, '1000');
    const a = newWorker('worker-a', { leaseSeconds: 2 });
    const claimedA = await a.claim();
    assert.equal(claimedA.jobId, created.jobId);
    await owner.query("UPDATE procurement_jobs SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [created.jobId]);
    const b = newWorker('worker-b');
    const claimedB = await b.claim();
    assert.equal(claimedB.jobId, created.jobId);
    assert.equal(Number(claimedB.fencing), Number(claimedA.fencing) + 1);
    const stale = await value(worker, 'SELECT procurement_prepare_dispatch($1,$2,$3,$4,$5,$6) AS result',
      [created.jobId, 'worker-a', claimedA.fencing, [publicEndpoint], {}, {}]);
    assert.deepEqual(stale, { ok: false, reason: 'LEASE_LOST' });
    assert.equal(await value(worker, 'SELECT procurement_release($1,$2,$3,0,NULL) AS result', [created.jobId, 'worker-a', claimedA.fencing]), false);
    // B proceeds normally.
    await b.process(claimedB);
    await drain(b);
    assert.equal((await job(created.jobId)).state, 'ELIGIBLE');
    // A late receipt from the fenced worker is stored (append-only) but never imported by it.
    const sourceId = randomUUID();
    const encrypted = env.credentials.encrypt('late-receipt-' + sourceId, sourceId);
    const reference = (await job(created.jobId)).reference;
    assert.equal(await value(worker, 'SELECT procurement_store_delivery($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) AS result',
      [created.jobId, 'worker-a', claimedA.fencing, reference, 'acct-a', 'late-item', sourceId, 'SKU-1', 'acct-late', 'quota-late', env.at(86400),
        encrypted.credential, encrypted.nonce, encrypted.auth_tag, encrypted.key_version, encrypted.fingerprint]), true);
    assert.deepEqual(await value(worker, 'SELECT procurement_import($1,$2,$3,$4,true) AS result', [created.jobId, 'worker-a', claimedA.fencing, [publicEndpoint]]),
      { ok: false, reason: 'LEASE_LOST' });
    await assert.rejects(owner.query('DELETE FROM procurement_deliveries WHERE job_id=$1', [created.jobId]), /immutable|history/i);
    await assert.rejects(owner.query('UPDATE procurement_observations SET worker=$1', ['x']), /immutable|history/i);
    await resetHolds();
  });
  await t.test('Telegram Buyer path: preparing notice, no invoice until ready, outbox invoice once, expired buttons', async () => {
    await quiesce();
    supplier.reset();
    supplier.wallets['wallet-1'].availableMinor = '100000';
    const session = { pool: admin, transaction: async run => {
      const c = await admin.connect();
      try { await c.query('BEGIN'); const r = await run(c); await c.query('COMMIT'); return r; }
      catch (error) { await c.query('ROLLBACK'); throw error; } finally { c.release(); }
    } };
    const { TelegramPayments } = await import('../dist/telegram/telegram-payments.js');
    const { TelegramCustomers } = await import('../dist/telegram/telegram-customers.js');
    const { ClientsRepository } = await import('../dist/clients/clients.module.js');
    const invoices = [], messages = [];
    const fakeBot = { botInfo: { id: Number(bot) }, api: {
      sendInvoice: async (...args) => { invoices.push(args); return { message_id: invoices.length }; },
      sendMessage: async (...args) => { messages.push(args); return { message_id: 100 + messages.length }; },
    } };
    const payments = new TelegramPayments(session, new TelegramCustomers(session, new ClientsRepository()), { approvedPublicHttps: () => [publicEndpoint] })
      .bind(fakeBot, 'test', { test: true, healthy: () => true }, 'x'.repeat(32), new AbortController().signal);
    assert.equal(await payments.preparable(version), true);
    const buyer = '9501';
    const before = await customers();
    const first = await payments.confirm(buyer, payments.confirmation(buyer, version));
    assert.match(first, /Đang chuẩn bị nguồn/);
    assert.equal(invoices.length, 0, 'no invoice before the source is ready');
    // Pressing again returns to the same preparation; nothing new is bought.
    assert.match(await payments.confirm(buyer, payments.confirmation(buyer, version)), /Đang chuẩn bị nguồn/);
    assert.equal((await owner.query("SELECT count(*)::int AS n FROM procurement_intents WHERE buyer_id=$1", [buyer])).rows[0].n, 1);
    await payments.prepared();
    assert.equal(invoices.length, 0);
    await drain(newWorker());
    await payments.prepared();
    assert.equal(invoices.length, 1);
    assert.equal(invoices[0][0], Number(buyer));
    assert.match(messages.at(-1)[1], /Nguồn cho gói bạn chọn đã sẵn sàng/);
    await payments.prepared();
    assert.equal(invoices.length, 1, 'outbox delivers the invoice once');
    assert.match(await payments.confirm(buyer, payments.confirmation(buyer, version)), /đã được xử lý/);
    assert.equal(invoices.length, 1);
    assert.equal(supplier.commands('create').length, 1);
    assert.equal(await customers(), before, 'Customer is created only after verified payment');
    // B04: confirmation buttons carry an authenticated issue time and expire.
    const stale = payments.confirmation('9502', version, Date.now() - 16 * 60 * 1000);
    assert.match(await payments.confirm('9502', stale), /hết hạn/);
    const forged = stale.slice(0, -1) + (stale.endsWith('A') ? 'B' : 'A');
    assert.doesNotMatch(await payments.confirm('9502', forged), /hết hạn|chuẩn bị/);
    // B02: with procurement stopped, an empty catalog says out of stock rather than "terms changed".
    await value(admin, 'SELECT procurement_set_controls($1,true,false,$2) AS result', [actor, 'pause']);
    assert.equal(await payments.preparable(version), false);
    assert.match(await payments.confirm('9503', payments.confirmation('9503', version)), /tạm hết nguồn/);
    await value(admin, 'SELECT procurement_set_controls($1,false,false,$2) AS result', [actor, 'resume']);
  });

  await t.test('Admin API service: quote through the connector, finite batch, overview, cancel, controls, policy', async () => {
    await quiesce();
    supplier.reset();
    supplier.wallets['wallet-1'].availableMinor = '100000';
    process.env.PROCUREMENT_CONNECTORS = JSON.stringify({ fixture: { kind: 'fixture-http', baseUrl: `http://127.0.0.1:${env.supplierPort}` } });
    const { ProcurementAdmin } = await import('../dist/procurement/admin.js');
    const session = { pool: admin, transaction: async run => {
      const c = await admin.connect();
      try { await c.query('BEGIN'); const r = await run(c); await c.query('COMMIT'); return r; }
      catch (error) { await c.query('ROLLBACK'); throw error; } finally { c.release(); }
    } };
    const service = new ProcurementAdmin(session, { approvedPublicHttps: () => [publicEndpoint] });
    const quote = await service.quote(actor, { offerId: env.offer, accountId: env.account, quantity: 2 });
    assert.equal(quote.totalMinor, '2000');
    await assert.rejects(service.createBatch(actor, { quoteId: quote.id, quantity: 3, maxTotalMinor: '3000', currency: 'USD',
      expiresAt: new Date(Date.now() + 3600000).toISOString() }), { status: 409 });
    await assert.rejects(service.createBatch(actor, { quoteId: quote.id, quantity: 2, maxTotalMinor: '1999', currency: 'USD',
      expiresAt: new Date(Date.now() + 3600000).toISOString() }), { status: 409 });
    const created = await service.createBatch(actor, { quoteId: quote.id, quantity: 2, maxTotalMinor: '2000', currency: 'USD',
      expiresAt: new Date(Date.now() + 3600000).toISOString() });
    assert.equal(created.state, 'PREPARING');
    const view = await service.overview({ limit: '10' });
    assert.equal(view.jobs[0].id, created.jobId);
    assert.equal(view.jobs[0].hold.amountMinor, '2000');
    assert.deepEqual(view.connectors, ['fixture']);
    assert.equal((await service.cancel(actor, created.jobId)).state, 'CANCELLED');
    await assert.rejects(service.cancel(actor, created.jobId), { status: 409 });
    assert.deepEqual(await service.setControls(actor, { stopNewPurchases: true, emergencyConnectionStop: true, reason: 'drill' }),
      { stopNewPurchases: true, emergencyConnectionStop: true });
    await assert.rejects(service.quote(actor, { offerId: env.offer, accountId: env.account, quantity: 1 }), { status: 409 });
    await service.setControls(actor, { stopNewPurchases: false, emergencyConnectionStop: false, reason: 'drill done' });
    const policy = await service.approvePolicy(actor, { accountId: env.account, ...env.policyFields() });
    assert.ok(policy.revision > 1);
    const audits = (await owner.query("SELECT action FROM admin_audit_logs WHERE action LIKE 'procurement.%' ORDER BY created_at")).rows.map(r => r.action);
    for (const action of ['procurement.quote.record', 'procurement.batch.create', 'procurement.job.cancel', 'procurement.controls.set', 'procurement.policy.approve'])
      assert.ok(audits.includes(action), action);
    assert.equal(supplier.ledger.filter(e => e.command.startsWith('create')).length, 0, 'the Admin API never creates supplier orders');
  });
});
