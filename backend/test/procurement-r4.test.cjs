// R4 regression for the Codex review of R3 (reports/T11_codex_review_R3.md), remaining part of R2-05: the fixture
// supplier compares an amount together with its currency (current price and wallet) before any debit. Each
// subtest fails against the R3 fixture, which compared bare minor units (see reports/T13_R4_implementer.md).
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { procurementEnvironment } = require('./fixtures/procurement-setup.cjs');

test('R4 R2-05 currency and QA3-02: a currency change between quote and create neither debits nor creates', { timeout: 300000 }, async t => {
  const env = await procurementEnvironment(t);
  const { owner, admin, value, actor, supplier, approve, newWorker, drain } = env;
  const job = async id => (await owner.query('SELECT * FROM procurement_jobs WHERE id=$1', [id])).rows[0];
  const hold = async id => (await owner.query('SELECT * FROM procurement_holds WHERE job_id=$1', [id])).rows[0];
  const base = `http://127.0.0.1:${env.supplierPort}`;
  const post = async (path, body) => {
    const response = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const batch = async (quantity, maxTotal) => {
    const q = (await post('/quote', { account: 'acct-a', sku: 'SKU-1', quantity })).body;
    const quote = await value(admin, 'SELECT procurement_record_quote($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS result',
      [actor, env.offer, env.account, quantity, q.unitMinor, q.feeMinor, q.discountMinor, q.totalMinor, q.currency, q.quoteRef, q.observedAt, q.expiresAt]);
    return value(admin, 'SELECT procurement_create_batch($1,$2,$3,$4,$5,$6) AS result', [actor, quote, quantity, maxTotal, 'USD', env.at(3600)]);
  };
  const untouched = () => {
    assert.equal(supplier.commands('create').length, 0, 'no create');
    assert.deepEqual(Object.keys(supplier.orders), [], 'no order');
    assert.equal(supplier.wallets['wallet-1'].availableMinor, '100000', 'no debit');
  };
  await approve();

  await t.test('fixture boundary: quote in USD, price switches to EUR with the same number of minor units', async () => {
    supplier.reset();
    const quote = (await post('/quote', { account: 'acct-a', sku: 'SKU-1', quantity: 1 })).body;
    assert.equal(quote.currency, 'USD');
    supplier.control({ currency: 'EUR' });
    const order = { reference: 'tns-r4-' + randomUUID().slice(0, 8), correlationId: 'c', account: 'acct-a', wallet: 'wallet-1',
      sku: 'SKU-1', quantity: 1, maxTotalMinor: '1000', currency: 'USD', quoteRef: quote.quoteRef, expectedTotalMinor: '1000' };
    assert.deepEqual(await post('/orders', order), { status: 422, body: { rejected: true, reason: 'QUOTE_MISMATCH' } });
    untouched();
  });

  await t.test('fixture boundary: the wallet to debit holds another currency than the quote', async () => {
    supplier.reset();
    const quote = (await post('/quote', { account: 'acct-a', sku: 'SKU-1', quantity: 1 })).body;
    supplier.wallets['wallet-1'].currency = 'EUR';
    const order = { reference: 'tns-r4-' + randomUUID().slice(0, 8), correlationId: 'c', account: 'acct-a', wallet: 'wallet-1',
      sku: 'SKU-1', quantity: 1, maxTotalMinor: '1000', currency: 'USD', quoteRef: quote.quoteRef, expectedTotalMinor: '1000' };
    assert.deepEqual(await post('/orders', order), { status: 422, body: { rejected: true, reason: 'CURRENCY_MISMATCH' } });
    untouched();
  });

  await t.test('worker path: the currency changes between the worker quote and its create', async () => {
    supplier.reset();
    const created = await batch(1, '1000');
    const w = newWorker('r4-currency', { hook: async sql => {
      if (sql.includes('procurement_record_balance')) supplier.control({ currency: 'EUR' });
    } });
    await drain(w);
    assert.equal(supplier.commands('create-received').length, 1, 'the worker reached the create gate');
    assert.deepEqual(supplier.commands('create-rejected').map(e => e.reason), ['QUOTE_MISMATCH']);
    untouched();
    assert.equal((await job(created.jobId)).state, 'REJECTED_FINAL');
    assert.equal((await hold(created.jobId)).state, 'RELEASED');
  });

  await t.test('QA3-02 an emergency stop after the claim is recorded as PRE_DISPATCH_EMERGENCY_STOP', async () => {
    supplier.reset();
    await owner.query("UPDATE procurement_jobs SET state='CANCELLED',lease_owner=NULL,lease_expires_at=NULL WHERE state NOT IN ('ELIGIBLE','QUARANTINED','REJECTED_FINAL','CLOSED','CANCELLED')");
    await owner.query("UPDATE procurement_holds SET state='RELEASED' WHERE state<>'RELEASED'");
    const created = await batch(1, '1000');
    const w = newWorker();
    const claimed = await w.claim();
    const before = supplier.ledger.length;
    await value(admin, 'SELECT procurement_set_controls($1,$2,$3,$4) AS result', [actor, true, true, 'emergency drill']);
    try {
      await w.process(claimed);
      assert.equal(supplier.ledger.length, before, 'no connector call after emergency');
      const j = await job(created.jobId);
      assert.equal(j.state, 'BUDGET_HELD');
      assert.equal(j.last_reason, 'PRE_DISPATCH_EMERGENCY_STOP');
    } finally {
      await value(admin, 'SELECT procurement_set_controls($1,$2,$3,$4) AS result', [actor, false, false, 'drill done']);
    }
  });
});
