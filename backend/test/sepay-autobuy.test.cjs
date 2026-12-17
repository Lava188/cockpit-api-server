// Pay first, buy second (migration 057): an out-of-stock plan with an auto-buy rule sells a QR, buys the key only after
// the money arrives, and delivers it. Every failure ends in the Admin's review queue without a key and without a refund.
const assert = require('node:assert/strict');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { procurementEnvironment } = require('./fixtures/procurement-setup.cjs');

const completed = () => Response.json({ id: 'resp_test', status: 'completed',
  output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] }] });
const toolCall = () => new Response([
  { type: 'response.output_item.done', item: { type: 'function_call', name: 'ping', arguments: '{}' } },
  { type: 'response.completed', response: { status: 'completed' } },
].map(e => `data: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });

test('SePay auto-buy after payment', { timeout: 240000 }, async t => {
  const env = await procurementEnvironment(t);
  const { owner, admin, value, actor, version, supplier, approve, newWorker, drain, publicEndpoint } = env;
  const definition = await value(owner, "SELECT pg_get_functiondef('procurement_import(uuid,text,bigint,text[],boolean)'::regprocedure) AS result");
  await owner.query(definition.replace("IN ('FIXTURE','SANDBOX') THEN 'SYNTHETIC_FIXTURE'", "IN ('NONE') THEN 'SYNTHETIC_FIXTURE'"));
  await approve();
  await owner.query('INSERT INTO procurement_alert_recipients(chat_id,updated_by) VALUES(42,$1)', [actor]);
  const supplierId = env.supplierId;

  // The fixture supplier only sells into a synthetic provider; checkout and approval need a real one.
  async function synthetic(on) {
    await owner.query('ALTER TABLE source_provider_policies DISABLE TRIGGER USER');
    await owner.query('UPDATE source_provider_policies SET synthetic=$1', [on]);
    await owner.query('ALTER TABLE source_provider_policies ENABLE TRIGGER USER');
  }
  async function control(fields) {
    await fetch(`http://127.0.0.1:${env.supplierPort}/__control`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(fields) });
  }

  process.env.PROCUREMENT_CONNECTORS = JSON.stringify({ fixture: { kind: 'fixture-http', baseUrl: `http://127.0.0.1:${env.supplierPort}` } });
  const bank = '000123456789';
  const settings = { SEPAY_ENABLED: true, SEPAY_WEB_CHECKOUT_ENABLED: true, SEPAY_TELEGRAM_CHECKOUT_ENABLED: true,
    SEPAY_SOURCE_REQUESTS_ENABLED: true, SEPAY_PLAN_VERSION_ID: version, SEPAY_PRICE_VND: '15000', SEPAY_BANK_ACCOUNT: bank,
    SEPAY_BANK_CODE: 'BANK', SEPAY_BANK_NAME: 'Fixture Bank', SEPAY_ACCOUNT_NAME: 'Fixture Merchant',
    SEPAY_CHECKOUT_SECRET: randomBytes(32).toString('hex'), CUSTOMER_GATEWAY_BASE_URL: 'https://customer.example.test/v1' };
  const config = { get: name => settings[name], getOrThrow: name => settings[name] };
  const keys = { generate: () => { const raw = 'gw_' + randomBytes(16).toString('hex');
    return { id: randomUUID(), raw, hash: createHash('sha256').update(raw).digest('hex') }; } };
  const policy = {
    approvedPublicHttps: () => [publicEndpoint],
    validationBase: endpoint => endpoint,
    async fetchValidationModels() { return Response.json({ data: [{ id: 'catalog-upstream' }] }); },
    async probeSourceResponses() { return completed(); },
    async probeSourceToolCall() { return toolCall(); },
  };
  const { SePayCheckoutService } = await import('../dist/sepay/service.js');
  const { ProcurementAutoImporter } = await import('../dist/procurement/auto-import.js');
  const service = new SePayCheckoutService({ pool: admin, transaction: async run => {
    const client = await admin.connect();
    try { await client.query('BEGIN'); const out = await run(client); await client.query('COMMIT'); return out; }
    catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  } }, config, keys, policy);
  await service.onModuleInit();
  const importer = new ProcurementAutoImporter({ pool: admin }, env.credentials, policy);

  const rule = (fields = {}) => service.setAutoBuy(actor, { planVersionId: version, offerId: env.offer, accountId: env.account,
    enabled: true, maxCostVnd: 5000, dailyLimit: 100, maxOpen: 100, ...fields });
  const buy = () => service.createWeb(version, randomUUID());
  const look = order => service.lookupWeb(order.reference, 'Bearer ' + order.webToken);
  let transaction = 0;
  async function pay(order, fields = {}) {
    await admin.query("SELECT sepay_checkout('record',$1::jsonb)", [JSON.stringify({ account: bank, transactionId: 'tx-' + (++transaction),
      code: order.reference, amountVnd: '15000', occurredAt: new Date().toISOString(), bankReference: 'receipt-' + transaction, ...fields })]);
  }
  const due = () => owner.query('UPDATE sepay_autobuy_orders SET next_check_at=clock_timestamp()');
  async function tick() {
    await due();
    await service.maintain();
  }
  // Runs everything that runs on timers in production, until the order settles.
  async function settle(order) {
    let seen;
    for (let i = 0; i < 12; i++) {
      await synthetic(true);
      await tick();
      await drain(newWorker());
      await synthetic(false);
      await importer.once();
      await importer.approveOnce();
      await tick();
      seen = await look(order);
      if (!['PREPARING', 'PAID'].includes(seen.state)) break;
    }
    return seen;
  }
  const row = async order => (await owner.query('SELECT state,reason,job_id FROM sepay_autobuy_orders WHERE reference=$1', [order.reference])).rows[0];
  const jobs = async () => Number(await value(owner, 'SELECT count(*) AS result FROM procurement_jobs'));
  async function failedWith(order, reason) {
    assert.deepEqual([(await row(order)).state, (await row(order)).reason], ['failed', reason]);
    const seen = await look(order);
    assert.equal(seen.state, 'REVIEW');
    assert.equal(seen.key, undefined);
    assert.equal(seen.qrUrl, undefined);
    const review = await service.review(actor);
    const transfer = review.transfers.find(x => x.code === order.reference);
    assert.equal(transfer.status, 'review', 'the money waits for an Admin');
    assert.equal(transfer.refundable, true);
    assert.equal(transfer.reason, 'AUTO_BUY_' + reason);
    assert.equal(Number(await value(owner, "SELECT count(*) AS result FROM procurement_alerts WHERE reason='AUTO_BUY_FAILED' AND payload->>'reference'=$1", [order.reference])), 1);
  }

  await synthetic(false);

  await t.test('without a rule an out-of-stock plan still only takes a request', async () => {
    const order = await buy();
    assert.equal(order.state, 'AWAITING_SOURCE');
    assert.equal(order.qrUrl, undefined);
  });

  await t.test('a rule cannot be switched on before its supplier has automatic key approval', async () => {
    await assert.rejects(rule(), { status: 409 });
    await admin.query('SELECT procurement_auto_approve_set($1,$2,true,true,true)', [actor, supplierId]);
    assert.equal((await rule()).enabled, true);
    const view = await service.autoBuySettings(actor);
    const plan = view.plans.find(p => p.planVersionId === version);
    assert.equal(plan.rule.enabled, true);
    assert.equal(plan.choices[0].autoApprove, true);
  });

  await t.test('nothing is bought until the money arrives; then the buyer gets a working order and a key', async () => {
    supplier.reset();
    const before = await jobs();
    const order = await buy();
    assert.equal(order.state, 'AWAITING_PAYMENT');
    assert.match(order.qrUrl, new RegExp('amount=15000&des=' + order.reference));
    await tick();
    assert.equal(await jobs(), before, 'an unpaid QR buys nothing');
    await pay(order);
    await synthetic(true);
    await service.maintain();
    await synthetic(false);
    assert.equal((await look(order)).state, 'PREPARING');
    const done = await settle(order);
    assert.equal(done.state, 'FULFILLED');
    assert.match(done.key, /^gw_/);
    assert.equal((await row(order)).state, 'done');
    assert.equal(await jobs(), before + 1, 'exactly one purchase');
    const review = await service.review(actor);
    assert.ok(!review.transfers.some(x => x.code === order.reference), 'nothing left for the Admin');
  });

  await t.test('a price above the plan limit buys nothing', async () => {
    supplier.reset();
    await control({ unitMinor: '6000' });
    const before = await jobs();
    const order = await buy();
    await pay(order);
    await settle(order);
    assert.equal(await jobs(), before);
    await failedWith(order, 'PRICE_ABOVE_LIMIT');
    await control({ unitMinor: '1000' });
  });

  await t.test('a supplier that refuses the order leaves the buyer waiting for an Admin refund', async () => {
    supplier.reset();
    await control({ reject: true });
    const order = await buy();
    await pay(order);
    await settle(order);
    await failedWith(order, 'SUPPLIER_DID_NOT_SELL');
    await control({ reject: false });
  });

  await t.test('a wrong amount buys nothing', async () => {
    const before = await jobs();
    const order = await buy();
    await pay(order, { amountVnd: '14000' });
    await tick();
    assert.equal(await jobs(), before);
    await failedWith(order, 'AMOUNT_MISMATCH');
  });

  await t.test('money that arrives after the QR expired buys nothing', async () => {
    const before = await jobs();
    const order = await buy();
    await owner.query("UPDATE sepay_autobuy_orders SET opened_at=opened_at-interval '30 minutes',deadline=deadline-interval '30 minutes' WHERE reference=$1", [order.reference]);
    assert.equal((await look(order)).state, 'EXPIRED');
    await pay(order);
    await tick();
    assert.equal(await jobs(), before);
    await failedWith(order, 'LATE_PAYMENT');
  });

  await t.test('after 25 minutes without a key the purchase is given up and an unsent job is cancelled', async () => {
    supplier.reset();
    const order = await buy();
    await pay(order);
    await synthetic(true);
    await tick();
    await synthetic(false);
    const job = (await row(order)).job_id;
    assert.ok(job);
    await owner.query("UPDATE sepay_autobuy_orders SET paid_at=paid_at-interval '26 minutes' WHERE reference=$1", [order.reference]);
    await tick();
    await failedWith(order, 'TIMEOUT');
    assert.equal(await value(owner, 'SELECT state AS result FROM procurement_jobs WHERE id=$1', [job]), 'CANCELLED');
  });

  await t.test('once an Admin starts the refund, no key is bought or delivered for that order', async () => {
    const before = await jobs();
    const order = await buy();
    await pay(order);
    await admin.query("SELECT sepay_autobuy('payments','{}')");
    await service.refund('refund-claim', actor, { account: bank, transactionId: 'tx-' + transaction });
    await tick();
    assert.equal(await jobs(), before);
    assert.equal((await row(order)).reason, 'ADMIN_TOOK_OVER');
    assert.equal((await look(order)).state, 'REFUND_PENDING');
  });

  await t.test('a key bought for one buyer is not sold to another in the moment before it is attached', async () => {
    supplier.reset();
    const order = await buy();
    await pay(order);
    await synthetic(true);
    await tick();
    await drain(newWorker());
    await synthetic(false);
    assert.equal(await importer.once(), true);
    assert.equal(await importer.approveOnce(), true);
    const source = await value(owner, `SELECT it.source_id AS result FROM procurement_job_items it JOIN sepay_autobuy_orders b ON b.job_id=it.job_id WHERE b.reference=$1`, [order.reference]);
    assert.ok(source);
    assert.equal((await row(order)).state, 'buying');
    const other = await buy();
    assert.equal(await value(owner, 'SELECT count(*)::int AS result FROM commerce_orders WHERE source_id=$1', [source]), 0);
    assert.notEqual(other.state, 'FULFILLED');
    await tick();
    await tick();
    assert.equal((await look(order)).state, 'FULFILLED');
  });

  await t.test('the open-order limit and the daily limit stop new QR codes, not paid ones', async () => {
    await owner.query("UPDATE sepay_autobuy_orders SET deadline=opened_at+interval '1 microsecond' WHERE state='awaiting_payment'");
    await rule({ maxOpen: 1 });
    const first = await buy();
    assert.equal(first.state, 'AWAITING_PAYMENT');
    assert.equal((await buy()).state, 'AWAITING_SOURCE');
    await owner.query("UPDATE sepay_autobuy_orders SET deadline=opened_at+interval '1 microsecond' WHERE state='awaiting_payment'");
    await rule({ dailyLimit: 1 });
    assert.equal((await buy()).state, 'AWAITING_SOURCE');
  });

  await t.test('switching the rule off, or stopping purchases, stops new QR codes', async () => {
    await rule();
    await owner.query('UPDATE procurement_controls SET stop_new_purchases=true');
    assert.equal((await buy()).state, 'AWAITING_SOURCE');
    await owner.query('UPDATE procurement_controls SET stop_new_purchases=false');
    await rule({ enabled: false });
    assert.equal((await buy()).state, 'AWAITING_SOURCE');
  });

  const closeOpen = () => owner.query("UPDATE sepay_autobuy_orders SET deadline=opened_at+interval '1 microsecond' WHERE state='awaiting_payment'");
  async function buying() {
    supplier.reset();
    const order = await buy();
    assert.equal(order.state, 'AWAITING_PAYMENT');
    await pay(order);
    await synthetic(true);
    await tick();
    await synthetic(false);
    const job = (await row(order)).job_id;
    assert.ok(job);
    return { order, job };
  }
  const jobState = job => value(owner, 'SELECT state AS result FROM procurement_jobs WHERE id=$1', [job]);
  const blocked = job => value(owner, 'SELECT procurement_job_binding_block(j) AS result FROM procurement_jobs j WHERE j.id=$1', [job]);

  await t.test('a refund started by an Admin closes the send gate at once, before any timer runs', async () => {
    await closeOpen();
    await rule();
    const { order, job } = await buying();
    assert.equal(await blocked(job), null);
    await service.refund('refund-claim', actor, { account: bank, transactionId: 'tx-' + transaction });
    assert.equal(await blocked(job), 'AUTO_BUY_WITHDRAWN');
    await drain(newWorker());
    assert.equal(await jobState(job), 'CANCELLED');
    assert.equal(await value(owner, 'SELECT dispatch_prepared_at AS result FROM procurement_jobs WHERE id=$1', [job]), null);
    await tick();
    assert.equal((await row(order)).reason, 'ADMIN_TOOK_OVER');
  });

  await t.test('giving up cancels an unsent job even while a worker holds its lease', async () => {
    const { order, job } = await buying();
    await owner.query("UPDATE procurement_jobs SET lease_owner='busy-worker',lease_expires_at=clock_timestamp()+interval '5 minutes' WHERE id=$1", [job]);
    await owner.query("UPDATE sepay_autobuy_orders SET paid_at=paid_at-interval '26 minutes' WHERE reference=$1", [order.reference]);
    await tick();
    assert.equal((await row(order)).reason, 'TIMEOUT');
    assert.equal(await jobState(job), 'CANCELLED');
  });

  await t.test('two late notifications cannot buy more than the limits allow', async () => {
    await closeOpen();
    const first = await buy();
    await closeOpen();
    const second = await buy();
    assert.deepEqual([first.state, second.state], ['AWAITING_PAYMENT', 'AWAITING_PAYMENT']);
    await owner.query("UPDATE sepay_autobuy_orders SET deadline=opened_at+interval '15 minutes' WHERE reference=ANY($1)", [[first.reference, second.reference]]);
    await rule({ maxOpen: 1 });
    await new Promise(resolve => setTimeout(resolve, 1100));
    await pay(first);
    await pay(second);
    const before = await jobs();
    await synthetic(true);
    await tick();
    await synthetic(false);
    assert.equal(await jobs(), before + 1);
    assert.deepEqual([(await row(first)).reason, (await row(second)).reason].filter(Boolean), ['TOO_MANY_OPEN']);
    await rule();
    const third = await buy();
    assert.equal(third.state, 'AWAITING_PAYMENT');
    await rule({ dailyLimit: 1 });
    await pay(third);
    await synthetic(true);
    await tick();
    await synthetic(false);
    assert.equal((await row(third)).reason, 'DAILY_LIMIT');
    await owner.query("UPDATE sepay_autobuy_orders SET paid_at=paid_at-interval '26 minutes' WHERE state='buying'");
    await tick();
    await rule();
  });

  await t.test('switching auto-buy off stops orders that were paid but not yet bought', async () => {
    await closeOpen();
    const order = await buy();
    await pay(order);
    await rule({ enabled: false });
    const before = await jobs();
    await synthetic(true);
    await tick();
    await synthetic(false);
    assert.equal(await jobs(), before);
    assert.equal((await row(order)).reason, 'RULE_OFF');
    await rule();
  });

  await t.test('no other order can reserve a bought key until its buyer has it or is refunded', async () => {
    await closeOpen();
    const { order, job } = await buying();
    await synthetic(true);
    await drain(newWorker());
    await synthetic(false);
    assert.equal(await importer.once(), true);
    assert.equal(await importer.approveOnce(), true);
    const source = await value(owner, 'SELECT source_id AS result FROM procurement_job_items WHERE job_id=$1', [job]);
    const steal = () => owner.query(`INSERT INTO commerce_orders(operation_key,source_id) VALUES('grant:someone-else',$1)`, [source]);
    await assert.rejects(steal(), /held for a paid auto-buy order/);
    // Attached to the buyer's paid order but not delivered yet: still held, even if that reservation lapses.
    await owner.query('UPDATE sepay_autobuy_orders SET next_check_at=clock_timestamp()');
    await service.autoBuy.tick();
    assert.equal((await row(order)).state, 'done');
    await assert.rejects(steal(), /held for a paid auto-buy order/);
    await service.maintain();
    assert.equal((await look(order)).state, 'FULFILLED');
    assert.equal(await value(owner, 'SELECT sepay_autobuy_holds($1) AS result', [source]), false);
  });

  await t.test('orders already paid for still settle when new source requests are switched off', async () => {
    await closeOpen();
    const { order } = await buying();
    settings.SEPAY_SOURCE_REQUESTS_ENABLED = false;
    const restarted = new service.constructor(service.db, config, keys, policy);
    await restarted.onModuleInit();
    await owner.query("UPDATE sepay_autobuy_orders SET paid_at=paid_at-interval '26 minutes',next_check_at=clock_timestamp() WHERE reference=$1", [order.reference]);
    await restarted.maintain();
    assert.equal((await row(order)).reason, 'TIMEOUT');
    settings.SEPAY_SOURCE_REQUESTS_ENABLED = true;
  });

  await t.test('one refunded transfer does not show the order as refunded while another is still open', async () => {
    await closeOpen();
    const order = await buy();
    await pay(order, { amountVnd: '14000' });
    await tick();
    await pay(order);
    const first = 'tx-' + (transaction - 1);
    await owner.query(`UPDATE sepay_transfer_dispositions SET status='refunded',refund_claimed_by=$3,refund_claimed_at=clock_timestamp(),
      refund_confirmed_by=$3,refund_confirmed_at=clock_timestamp(),refund_bank_reference='payout-1',refund_amount_vnd=14000
      WHERE account=$1 AND transaction_id=$2`, [bank, first, actor]);
    assert.equal((await look(order)).state, 'REVIEW');
  });

  await t.test('Telegram history shows the real state of a pay-first order', async () => {
    await closeOpen();
    await rule();
    const buyer = { botId: '8802', userId: '78999', chatId: '78999' };
    const order = await service.createTelegram(version, buyer);
    assert.equal(order.state, 'AWAITING_PAYMENT');
    const history = async () => (await admin.query("SELECT sepay_source_request('history',$1::jsonb) AS result",
      [JSON.stringify({ channel: 'telegram', botId: '8802', owner: '78999' })])).rows[0].result.find(x => x.reference === order.reference).status;
    assert.equal(await history(), 'pending');
    await pay(order);
    await admin.query("SELECT sepay_autobuy('payments','{}')");
    assert.equal(await history(), 'preparing');
    await owner.query("UPDATE sepay_autobuy_orders SET paid_at=paid_at-interval '26 minutes' WHERE reference=$1", [order.reference]);
    await tick();
    assert.equal(await history(), 'review');
  });

  await t.test('taking the plan off sale stops new QR codes for requests that are already waiting', async () => {
    await rule({ enabled: false });
    const order = await buy();
    assert.equal(order.state, 'AWAITING_SOURCE');
    await service.setPlanPrice(actor, version, { priceVnd: 15000, enabled: false });
    await rule();
    assert.equal((await look(order)).state, 'AWAITING_SOURCE');
    await service.setPlanPrice(actor, version, { priceVnd: 15000, enabled: true });
    assert.equal((await look(order)).state, 'AWAITING_PAYMENT');
    await owner.query("UPDATE sepay_autobuy_orders SET deadline=opened_at+interval '1 microsecond' WHERE state='awaiting_payment'");
  });

  await t.test('Telegram buyers get the same checkout, and a new one after theirs expired', async () => {
    await rule();
    const buyer = { botId: '8802', userId: '78112', chatId: '78112' };
    const first = await service.createTelegram(version, buyer);
    assert.equal(first.state, 'AWAITING_PAYMENT');
    assert.equal((await service.createTelegram(version, buyer)).reference, first.reference);
    await owner.query("UPDATE sepay_autobuy_orders SET deadline=opened_at+interval '1 microsecond' WHERE reference=$1", [first.reference]);
    await new Promise(resolve => setTimeout(resolve, 1100));
    const second = await service.createTelegram(version, buyer);
    assert.equal(second.state, 'AWAITING_PAYMENT');
    assert.notEqual(second.reference, first.reference);
  });

  await t.test('startup validation accepts the grants; tables and the worker role stay locked out', async () => {
    const { validateAdminPrivileges, validateProcurementWorkerPrivileges } = await import('../dist/admin/privileges.js');
    await validateAdminPrivileges(admin);
    await validateProcurementWorkerPrivileges(env.worker);
    await assert.rejects(env.worker.query("SELECT sepay_autobuy('work','{}')"), { code: '42501' });
    await assert.rejects(admin.query('SELECT * FROM sepay_autobuy_orders'), { code: '42501' });
    await assert.rejects(service.autoBuySettings(randomUUID()));
  });
});
