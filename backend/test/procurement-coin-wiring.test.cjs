// Task 3.10 W6: profiled connectors and coin lots wired into the procurement worker. Disposable database, the
// loopback fake Sky server and a loopback copy of profiles/sky-world.json. No real supplier is contacted.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { inspect } = require('node:util');
const { procurementEnvironment, realm } = require('./fixtures/procurement-setup.cjs');
const { createSkyWorld } = require('./fixtures/sky-world-fake.cjs');
const sky = require('../profiles/sky-world.json');

process.env.PROCUREMENT_ALLOW_TEST_TRANSPORT = '1';
const bearer = 'fixture-w6-bearer-value';
const SKU = 'key-credit-pool:10';
const UNIT = 12_125_001n; // 12.125001 coin at scale 6
const COIN = 1_000_000n;
const ceilDiv = (a, b) => (a + b - 1n) / b;

test('3.10 W6: profiled connector, coin valuation, reservation and settlement through the worker', { timeout: 600000 }, async t => {
  const env = await procurementEnvironment(t, { name: 'shop_tns_w6_test' });
  const { owner, admin, worker, value, actor, product, version, publicEndpoint, credentials, at } = env;
  const { validateProfile, canonicalDigest } = await import('../dist/procurement/profile/engine/index.js');
  const { SecureTransport } = await import('../dist/procurement/profile/transport/index.js');
  const { ProfileConnectorRegistry } = await import('../dist/procurement/profile/registry.js');
  const { ReadOnlyExecutor } = await import('../dist/procurement/profile/read-only.js');
  const { ProcurementWorker } = await import('../dist/procurement/worker.js');
  const { ConnectorsAdmin } = await import('../dist/procurement/connectors-admin.js');
  const { ProcurementCatalog } = await import('../dist/procurement/catalog.js');
  const { renderAlert } = await import('../dist/procurement/alerts.js');

  const fixture = createSkyWorld({ bearer });
  const base = 'http://127.0.0.1:' + await fixture.listen();
  t.after(() => fixture.close());
  const ledger = async () => (await fetch(base + '/__ledger')).json();
  const creates = async () => (await ledger()).ledger.filter(row => row.method === 'POST' && row.path.endsWith('/orders'));

  // Loopback copy of the real profile. The engine validates an HTTPS surrogate (as the worker's test transport
  // does); the stored digest is the digest of the loopback document the worker pins.
  const document = structuredClone(sky);
  Object.assign(document.transport, { baseUrl: base + '/api/partner', allowedHosts: ['127.0.0.1'],
    connectTimeoutMs: 500, totalTimeoutMs: 3000, maxResponseBytes: 32768 });
  const loopbackValidator = { validate: doc => {
    const copy = structuredClone(doc);
    copy.transport.baseUrl = 'https://fixture.invalid/api/partner';
    copy.transport.allowedHosts = ['fixture.invalid'];
    const result = validateProfile(copy);
    return result.ok ? { ...result, digest: canonicalDigest(doc) } : result;
  } };
  const session = { pool: admin, transaction: async run => {
    const client = await admin.connect();
    try { await client.query('BEGIN'); const result = await run(client); await client.query('COMMIT'); return result; }
    catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  } };
  const connectors = new ConnectorsAdmin(session, loopbackValidator);
  const realConnectors = new ConnectorsAdmin(session, { validate: validateProfile });

  // Supplier, coin wallet (VND accounting at scale 0 + native COIN at scale 6), account and offer.
  const supplierId = await value(owner, "INSERT INTO procurement_suppliers(code,name,connector,environment) VALUES('sky-world','Sky World','sky','FIXTURE') RETURNING id AS result");
  const walletId = await value(owner, "INSERT INTO procurement_wallets(supplier_id,external_ref,currency,minor_scale) VALUES($1,'sky-wallet','VND',0) RETURNING id AS result", [supplierId]);
  const accountId = await value(owner, "INSERT INTO procurement_accounts(supplier_id,wallet_id,external_ref,label) VALUES($1,$2,'sky-account','Sky') RETURNING id AS result", [supplierId, walletId]);
  const offerId = await value(owner, `INSERT INTO procurement_offers(supplier_id,sku,title,currency,minor_scale,product_id,plan_version_ids,
    provider,realm,adapter,adapter_version,base_url,models) VALUES($1,$2,'Sky pool key','VND',0,$3,$4,'catalog',$5,'direct',1,$6,$7)
    RETURNING id AS result`, [supplierId, SKU, product, [version], realm, publicEndpoint, ['catalog-upstream']]);
  await env.approve({ offerIds: [offerId], maxPerPurchaseMinor: '200000', maxPeriodTotalMinor: '10000000', maxExposureMinor: '2000000',
    maxBuyerExposureMinor: '2000000' }, accountId);
  await connectors.declareNative(actor, walletId, { currency: 'COIN', scale: 6 });
  await owner.query('INSERT INTO procurement_alert_recipients(chat_id,updated_by) VALUES(4242,$1)', [actor]);

  const created = await connectors.create(actor, { supplierId, document });
  assert.equal(created.ok, true, JSON.stringify(created));
  const revisionId = created.revision.id;
  await connectors.review(actor, revisionId, { kind: 'READ_TEST_PASSED', environment: 'FIXTURE', evidence: { operations: ['balance'] } });
  await connectors.review(actor, revisionId, { kind: 'APPROVED', environment: 'FIXTURE', scope: 'READ' });
  await connectors.review(actor, revisionId, { kind: 'APPROVED', environment: 'FIXTURE', scope: 'CREATE', confirm: true,
    evidenceRef: 'reports/W6-wiring.md' });
  let binding = await connectors.activateBinding(actor, { accountId, revisionId, secretRef: 'sky-world.partner', scope: 'CREATE' });

  // Worker over the profiled registry. The fake omits refundedCoins on normal orders; the transport wrapper supplies
  // the explicit zero the profile's charge mapping requires (as the W4 connector tests do).
  const secure = new SecureTransport({ testOnlyLoopbackHttp: true });
  const transport = { async send(...args) {
    const response = await secure.send(...args);
    const supplyZero = row => { if (row?.id && !Object.hasOwn(row, 'refundedCoins')) row.refundedCoins = 0; };
    if (Array.isArray(response.body?.orders)) response.body.orders.forEach(supplyZero);
    else if (args[1].operation === 'create' || args[1].operation === 'lookup') supplyZero(response.body);
    return response;
  } };
  const dependencies = key => ({ transport, secrets: { resolve: async () => key }, testOnlyLoopbackHttp: true });
  const logs = [];
  const makeWorker = ({ key = bearer, hook } = {}) => new ProcurementWorker(
    hook ? { query: async (sql, params) => worker.query(sql, (await hook(sql, params)) ?? params) } : worker,
    new ProfileConnectorRegistry({ PROCUREMENT_CONNECTORS: '{}' }, dependencies(key)), credentials, () => [publicEndpoint],
    { workerId: 'w6-' + randomUUID().slice(0, 8), version: 'test', host: 'test', leaseSeconds: 10, pollMs: 50, callTimeoutMs: 5000,
      readRetries: 0, baseBackoffMs: 10, maxBackoffMs: 20, lookupLimit: 5, heartbeatMs: 10, graceMs: 500,
      readOnly: pin => new ReadOnlyExecutor({ ...dependencies(key), ...pin }) },
    (event, data) => logs.push(JSON.stringify({ event, ...data })));

  const job = async id => (await owner.query('SELECT * FROM procurement_jobs WHERE id=$1', [id])).rows[0];
  const hold = async id => (await owner.query('SELECT * FROM procurement_holds WHERE job_id=$1', [id])).rows[0];
  const entries = async id => (await owner.query(`SELECT e.kind,e.native_minor::text AS native,e.vnd_minor::text AS vnd,l.topup_ref AS lot
    FROM procurement_credit_entries e JOIN procurement_credit_lots l ON l.id=e.lot_id WHERE e.job_id=$1 ORDER BY e.id`, [id])).rows;
  const creditState = id => value(owner, 'SELECT procurement_credit_job_state($1) AS result', [id]);
  const alerts = async reason => (await owner.query('SELECT * FROM procurement_alerts WHERE reason=$1 ORDER BY created_at', [reason])).rows;
  const controls = async () => (await owner.query('SELECT * FROM procurement_controls')).rows[0];
  const resume = () => owner.query("UPDATE procurement_controls SET stop_new_purchases=false,reason=NULL");
  async function batch(quantity = 1, maxTotal = '60000') {
    const quote = await value(admin, 'SELECT procurement_record_quote($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS result',
      [actor, offerId, accountId, quantity, '20000', '0', '0', String(20000 * quantity), 'VND', 'q-' + randomUUID().slice(0, 12),
        new Date(), at(3600)]);
    const result = await value(admin, 'SELECT procurement_create_batch($1,$2,$3,$4,$5,$6) AS result',
      [actor, quote, quantity, maxTotal, 'VND', at(3600)]);
    assert.equal(result.state, 'PREPARING', JSON.stringify(result));
    return result.jobId;
  }
  // Cancel leftovers so each scenario starts with no open job on the account.
  async function quiesce() {
    await owner.query(`UPDATE procurement_jobs SET state='CANCELLED',lease_owner=NULL,lease_expires_at=NULL,last_reason='TEST_RESET'
      WHERE state IN ('REQUESTED','BUDGET_HELD')`);
  }
  const topup = (ref, vndPaid, native, daysAgo) => connectors.topup(actor, walletId, { topupRef: ref, vndPaid: String(vndPaid),
    nativeCreditedMinor: String(native), creditedAt: new Date(Date.now() - daysAgo * 86400000).toISOString(), evidenceRef: 'bank/' + ref });

  await t.test('fix 1: the real sky-world.json passes the engine and the secret filter through the Admin service', async () => {
    const other = await value(owner, "INSERT INTO procurement_suppliers(code,name,connector,environment) VALUES('sky-real','Sky real','sky','LIVE') RETURNING id AS result");
    const saved = await realConnectors.create(actor, { supplierId: other, document: sky });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.deepEqual(saved.revision.hosts, ['sky-sky-sky.com']);
    assert.equal(saved.revision.digest, canonicalDigest(sky));
    // Secret-looking string values are still refused.
    // A secret-looking string value is refused by the database even when a validator lets it through.
    const leaked = structuredClone(sky);
    leaked.name = 'Sky Bearer abcdef123';
    const passThrough = new ConnectorsAdmin(session, { validate: doc => ({ ...validateProfile(sky), digest: canonicalDigest(doc) }) });
    const third = await value(owner, "INSERT INTO procurement_suppliers(code,name,connector,environment) VALUES('sky-leak','Sky leak','sky','LIVE') RETURNING id AS result");
    await assert.rejects(passThrough.create(actor, { supplierId: third, document: leaked }), error => error.reason === 'CONNECTOR_DOCUMENT_SECRET');
  });

  await t.test('procurement_credit_value: FIFO VND of a native amount, read-only; refuses beyond the lots', async () => {
    const empty = await value(worker, 'SELECT procurement_credit_value($1,$2) AS result', [walletId, String(UNIT)]);
    assert.deepEqual({ ok: empty.ok, block: empty.block, available: empty.availableNativeMinor }, { ok: false, block: 'CREDIT_INSUFFICIENT', available: '0' });
    await assert.rejects(value(worker, 'SELECT procurement_credit_value($1,0) AS result', [walletId]), /CREDIT_AMOUNT_INVALID/);
    await assert.rejects(value(worker, 'SELECT procurement_credit_value($1,1) AS result', [env.walletId]), /CREDIT_WALLET_NOT_NATIVE/);
    await assert.rejects(value(admin, 'SELECT procurement_credit_value($1,1) AS result', [walletId]), /permission denied/);
  });

  await t.test('CREDIT_INSUFFICIENT: no lots, no create, CREDIT_LOW alert', async () => {
    const id = await batch();
    await env.drain(makeWorker());
    const row = await job(id);
    assert.equal(row.state, 'CANCELLED');
    assert.equal(row.last_reason, 'CREDIT_INSUFFICIENT');
    assert.equal((await creates()).length, 0);
    assert.equal((await alerts('CREDIT_LOW')).length, 1);
    assert.equal((await alerts('CREDIT_INSUFFICIENT')).length, 1);
    assert.match(renderAlert({ id: randomUUID(), kind: 'JOB', reason: 'CREDIT_LOW', payload: (await alerts('CREDIT_LOW'))[0].payload }),
      /Coin sắp hết — cần nạp thêm/);
    assert.equal((await hold(id)).state, 'RELEASED');
  });

  let lotA, lotB;
  await t.test('full flow: top-up, pinned binding, valuation, reserve, create, deliveries, Source import, exact VND settlement', async () => {
    // Lot A: 10 coin for 10,000 VND (oldest). Lot B: 100 coin for 200,000 VND.
    lotA = await topup('W6-A', 10000, 10n * COIN, 2);
    lotB = await topup('W6-B', 200000, 100n * COIN, 1);
    const id = await batch();
    await env.drain(makeWorker());
    const row = await job(id);
    // FIFO: 10 coin from A (10,000 VND) and 2.125001 coin from B, rounded up once.
    const expected = 10000n + ceilDiv((UNIT - 10n * COIN) * 200000n, 100n * COIN);
    assert.equal(expected, 14251n);
    assert.equal(row.charged_minor, expected.toString(), JSON.stringify({ state: row.state, reason: row.last_reason, logs: logs.slice(-6) }));
    assert.equal(row.state, 'ELIGIBLE', row.last_reason);
    assert.equal(row.dispatch_quote.native.totalMinor, UNIT.toString());
    assert.equal(row.dispatch_quote.native.currency, 'COIN');
    assert.equal(row.dispatch_quote.totalMinor, expected.toString(), 'the VND quote equals the FIFO valuation');
    assert.equal(BigInt(row.dispatch_quote.unitMinor) + BigInt(row.dispatch_quote.feeMinor) - BigInt(row.dispatch_quote.discountMinor),
      expected);
    assert.equal(row.dispatch_quote.valuation.reservedVndMinor, expected.toString());
    assert.equal(row.dispatch_quote.supplierBalance.nativeMinor, (350_500_000n).toString());
    const settled = (await entries(id)).filter(e => e.kind === 'SETTLE');
    assert.deepEqual(settled.map(e => [e.lot, e.native, e.vnd]),
      [['W6-A', (-10n * COIN).toString(), '-10000'], ['W6-B', (-(UNIT - 10n * COIN)).toString(), '-4251']]);
    assert.equal((await creditState(id)).state, 'SETTLED');
    const sources = Number(await value(owner, 'SELECT count(*) AS result FROM procurement_job_sources WHERE job_id=$1', [id]));
    const items = Number(await value(owner, "SELECT count(*) AS result FROM procurement_job_items WHERE job_id=$1 AND source_id IS NOT NULL", [id]));
    assert.ok(sources + items >= 1, 'the delivered pool key became a Source');
    // A single debit at the supplier.
    const audit = await ledger();
    assert.equal(audit.orders.length, 1);
    assert.equal((await creates()).length, 1);
    assert.equal(audit.balance, 338.374999);
    // The native balance is recorded as evidence and never feeds the VND balance table.
    assert.equal(Number(await value(owner, 'SELECT count(*) AS result FROM procurement_native_balances WHERE job_id=$1', [id])), 1);
    assert.equal(Number(await value(owner, 'SELECT count(*) AS result FROM procurement_balances WHERE wallet_id=$1', [walletId])), 0);
    // Nothing secret in the stored observations.
    const stored = JSON.stringify((await owner.query('SELECT payload FROM procurement_observations WHERE job_id=$1', [id])).rows);
    assert.doesNotMatch(stored, new RegExp(bearer));
    assert.doesNotMatch(logs.join('\n'), new RegExp(bearer));
  });

  await t.test('price_changed at the supplier: definitive rejection, coin reservation released, nothing charged', async () => {
    await quiesce();
    const before = (await creates()).length;
    const id = await batch();
    const hook = (sql, params) => { if (/procurement_prepare_dispatch/.test(sql) && params.length > 4) fixture.control({ price: 13 }); };
    await env.drain(makeWorker({ hook }));
    fixture.control({ price: 12.125001 });
    const row = await job(id);
    assert.equal(row.state, 'REJECTED_FINAL', JSON.stringify({ reason: row.last_reason, logs: logs.slice(-5) }));
    assert.equal((await creates()).length, before + 1);
    assert.equal((await ledger()).orders.length, 1, 'no new order');
    const state = await creditState(id);
    assert.equal(state.state, 'RELEASED');
    assert.equal(state.openNativeMinor, '0');
    assert.equal((await hold(id)).state, 'RELEASED');
  });

  await t.test('supplier shortfall: rejected, reservation released', async () => {
    await quiesce();
    const id = await batch();
    const hook = (sql, params) => { if (/procurement_prepare_dispatch/.test(sql) && params.length > 4) fixture.control({ balance: 1 }); };
    await env.drain(makeWorker({ hook }));
    fixture.control({ balance: 338.374999 });
    const row = await job(id);
    assert.equal(row.state, 'REJECTED_FINAL', row.last_reason);
    assert.equal((await creditState(id)).state, 'RELEASED');
    assert.equal((await ledger()).orders.length, 1);
  });

  await t.test('fault after the debit: lookup by reference, settled exactly once', async () => {
    await quiesce();
    const id = await batch();
    fixture.control({ failure: 'after' });
    await env.drain(makeWorker());
    const row = await job(id);
    const audit = await ledger();
    assert.equal(audit.orders.length, 2);
    const order = audit.orders.find(o => o.requestId === row.reference);
    assert.ok(order, 'the order exists once');
    assert.equal(audit.orders.filter(o => o.requestId === row.reference).length, 1);
    assert.equal(row.supplier_order_id, order.id);
    assert.equal(row.charged_minor !== null, true, JSON.stringify({ state: row.state, reason: row.last_reason }));
    const settles = (await entries(id)).filter(e => e.kind === 'SETTLE');
    assert.equal(settles.reduce((sum, e) => sum - BigInt(e.native), 0n), UNIT, 'settled once, for the native charge');
    assert.equal(settles.reduce((sum, e) => sum - BigInt(e.vnd), 0n).toString(), row.charged_minor);
  });

  await t.test('reads continue on a revoked binding: pending order looked up by its persisted id, delivered, settled', async () => {
    await quiesce();
    fixture.control({ deliveryDelayMs: 60_000 });
    const id = await batch();
    const w = makeWorker();
    await owner.query('UPDATE procurement_jobs SET next_attempt_at=clock_timestamp() WHERE id=$1', [id]);
    await w.tick();
    let row = await job(id);
    assert.ok(row.supplier_order_id, JSON.stringify({ state: row.state, reason: row.last_reason }));
    assert.notEqual(row.state, 'CLOSED');
    await connectors.revokeBinding(actor, binding.id, { reason: 'Đổi khóa' });
    fixture.control({ deliver: row.supplier_order_id, deliveryDelayMs: 0 });
    await env.drain(w);
    row = await job(id);
    assert.equal(row.state, 'ELIGIBLE', JSON.stringify({ state: row.state, reason: row.last_reason, logs: logs.slice(-4) }));
    assert.equal((await creditState(id)).state, 'SETTLED');
    const reads = (await ledger()).ledger.filter(r => r.method === 'GET' && r.path.endsWith('/orders/' + row.supplier_order_id));
    assert.ok(reads.length >= 1, 'the persisted order id is used for the lookup');
    binding = await connectors.activateBinding(actor, { accountId, revisionId, secretRef: 'sky-world.partner', scope: 'CREATE' });
  });

  await t.test('revocation between the create gate and the send: nothing sent, job cancelled with the binding reason', async () => {
    await quiesce();
    const before = (await creates()).length;
    const id = await batch();
    let gates = 0;
    const hook = async (sql, params) => {
      if (/procurement_gate/.test(sql) && params[3] === 'create' && ++gates === 2) {
        // The worker's own gate passed; the profile's last gate (beforeAttempt) now sees the revocation.
        await connectors.revokeBinding(actor, binding.id, { reason: 'Khóa bị lộ' });
      }
    };
    await env.drain(makeWorker({ hook }));
    assert.equal(gates, 2);
    const row = await job(id);
    assert.equal((await creates()).length, before, 'no create reached the supplier');
    assert.equal(row.state, 'CANCELLED');
    assert.equal(row.last_reason, 'CONNECTOR_BINDING_REVOKED');
    assert.equal((await creditState(id)).state, 'RELEASED');
    // New jobs on the account are refused cleanly until a new binding exists.
    const quote = await value(admin, 'SELECT procurement_record_quote($1,$2,$3,1,\'20000\',\'0\',\'0\',\'20000\',\'VND\',$4,$5,$6) AS result',
      [actor, offerId, accountId, 'q-' + randomUUID().slice(0, 12), new Date(), at(3600)]);
    const refused = await value(admin, 'SELECT procurement_create_batch($1,$2,1,\'60000\',\'VND\',$3) AS result', [actor, quote, at(3600)]);
    assert.equal(refused.state, 'UNAVAILABLE');
    assert.equal(refused.reason, 'CONNECTOR_BINDING_REVOKED');
    const { ProcurementRefusal } = await import('../dist/procurement/errors.js');
    assert.equal(new ProcurementRefusal(refused.reason).publicMessage, 'Kết nối của tài khoản đã bị thu hồi');
    binding = await connectors.activateBinding(actor, { accountId, revisionId, secretRef: 'sky-world.partner', scope: 'CREATE' });
  });

  await t.test('READ-only binding: job creation refused with a clean reason', async () => {
    const readAccount = await value(owner, "INSERT INTO procurement_accounts(supplier_id,wallet_id,external_ref,label) VALUES($1,$2,'sky-read','Sky read') RETURNING id AS result", [supplierId, walletId]);
    await env.approve({ offerIds: [offerId], maxPerPurchaseMinor: '200000' }, readAccount);
    await connectors.activateBinding(actor, { accountId: readAccount, revisionId, secretRef: 'sky-world.partner', scope: 'READ' });
    const quote = await value(admin, 'SELECT procurement_record_quote($1,$2,$3,1,\'20000\',\'0\',\'0\',\'20000\',\'VND\',$4,$5,$6) AS result',
      [actor, offerId, readAccount, 'q-' + randomUUID().slice(0, 12), new Date(), at(3600)]);
    const refused = await value(admin, 'SELECT procurement_create_batch($1,$2,1,\'60000\',\'VND\',$3) AS result', [actor, quote, at(3600)]);
    assert.deepEqual({ state: refused.state, reason: refused.reason }, { state: 'UNAVAILABLE', reason: 'CONNECTOR_BINDING_READ_ONLY' });
  });

  await t.test('credit overrun: charge above the reservation stops new purchases and goes to review with the holds', async () => {
    await quiesce();
    const id = await batch();
    const hook = (sql, params) => {
      if (/procurement_credit_charge/.test(sql)) return [params[0], params[1], params[2], String(BigInt(params[3]) + 1n)];
    };
    await env.drain(makeWorker({ hook }));
    const row = await job(id);
    assert.equal(row.state, 'RECONCILE_REVIEW', row.last_reason);
    assert.equal(row.last_reason, 'CREDIT_OVERRUN');
    assert.equal((await controls()).stop_new_purchases, true);
    assert.equal((await creditState(id)).state, 'RESERVED', 'the coin reservation is kept');
    assert.equal((await hold(id)).state, 'HELD');
    await resume();
  });

  await t.test('invalid key: CREDENTIAL_REJECTED alert, new purchases stopped, the job never reaches create', async () => {
    await quiesce();
    const before = (await creates()).length;
    const id = await batch();
    await env.drain(makeWorker({ key: 'wrong-key-value' }));
    const row = await job(id);
    assert.equal(row.state, 'CANCELLED');
    assert.equal(row.last_reason, 'CREDENTIAL_REJECTED');
    assert.equal((await controls()).stop_new_purchases, true);
    assert.equal((await controls()).reason, 'CREDENTIAL_REJECTED');
    const alert = (await alerts('CREDENTIAL_REJECTED'))[0];
    assert.ok(alert);
    assert.match(renderAlert({ id: alert.id, kind: alert.kind, reason: alert.reason, payload: alert.payload }),
      /Khoá API nhà cung cấp bị từ chối — kiểm tra và thay khoá/);
    assert.equal((await creates()).length, before);
    assert.doesNotMatch(JSON.stringify(alert), /wrong-key-value/);
    await resume();
  });

  await t.test('coin digest lines: top-up cash and consumed cost reported apart', async () => {
    const day = await value(owner, "SELECT (clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text AS result");
    const digest = await value(owner, 'SELECT procurement_credit_digest($1::date) AS result', [day]);
    const line = digest.find(item => item.wallet === 'sky-wallet');
    assert.ok(line);
    assert.equal(line.nativeCurrency, 'COIN');
    // Top-ups were credited on earlier days; today's consumed cost is every settled purchase so far.
    assert.equal(line.topupCashVnd, '0');
    const consumed = await value(owner, `SELECT (-sum(e.vnd_minor))::text AS result FROM procurement_credit_entries e
      JOIN procurement_credit_lots l ON l.id=e.lot_id WHERE l.wallet_id=$1 AND e.kind IN ('SETTLE','MANUAL_DEBIT')`, [walletId]);
    assert.equal(line.consumedCostVnd, consumed);
    const text = renderAlert({ id: randomUUID(), kind: 'DIGEST', reason: 'DIGEST', payload: { day, items: [], totals: [], count: 0, credit: digest } });
    assert.match(text, /Coin Sky World · nạp 0 ₫ · đã dùng/);
  });

  await t.test('manual coin purchase: recorded first, then debited in the same Admin transaction; replay is idempotent', async () => {
    const catalog = new ProcurementCatalog(session);
    const fields = { offerId, quantity: 1, currency: 'VND', paymentRef: 'manual-coin-1', purchasedAt: new Date().toISOString(),
      coin: { walletId, nativeMinor: (2n * COIN).toString() } };
    const first = await catalog.recordManualPurchase(actor, fields);
    assert.equal(first.paidMinor, '4000', 'two coin from lot B at 2,000 VND each');
    assert.equal(first.credit.vndMinor, '4000');
    const again = await catalog.recordManualPurchase(actor, fields);
    assert.equal(again.paidMinor, '4000');
    const debits = Number(await value(owner, "SELECT count(*) AS result FROM procurement_credit_entries WHERE kind='MANUAL_DEBIT'"));
    assert.equal(debits, 1);
    await assert.rejects(catalog.recordManualPurchase(actor, { ...fields, paidMinor: '1' }), error => error.status === 400);
  });

  await t.test('connection test queue: worker runs it read-only, records READ_TEST_PASSED; preview rows; rate limit; expiry', async () => {
    const queued = await connectors.requestTest(actor, revisionId, { kind: 'CONNECTION', environment: 'FIXTURE', accountId });
    assert.equal(queued.state, 'QUEUED');
    await assert.rejects(connectors.requestTest(actor, revisionId, { kind: 'CONNECTION', environment: 'LIVE', accountId }),
      error => error.reason === 'CONNECTOR_TEST_ENVIRONMENT');
    const w = makeWorker();
    assert.equal(await w.connectorTest(), true);
    const done = await connectors.getTest(actor, queued.testId);
    assert.equal(done.state, 'PASSED', JSON.stringify(done));
    assert.deepEqual(done.summary.operations.map(o => [o.operation, o.ok, o.httpClass]), [['balance', true, '2xx'], ['catalog', true, '2xx']]);
    assert.equal(done.preview, null);
    assert.ok(done.finishedAt);
    const reviews = await value(owner, "SELECT count(*) AS result FROM procurement_connector_reviews WHERE revision_id=$1 AND kind='READ_TEST_PASSED' AND evidence->>'testId'=$2",
      [revisionId, queued.testId]);
    assert.equal(Number(reviews), 1);
    const preview = await connectors.requestTest(actor, revisionId, { kind: 'CATALOG_PREVIEW', environment: 'FIXTURE', secretRef: 'sky-world.partner' });
    assert.equal(await w.connectorTest(), true);
    const shown = await connectors.getTest(actor, preview.testId);
    assert.equal(shown.state, 'PASSED');
    const row = shown.preview.rows.find(r => r.code === SKU);
    assert.deepEqual(row, { code: SKU, title: row.title, category: 'Sky World', unitMinor: UNIT.toString(), currency: 'COIN', minorScale: 6,
      minQuantity: 1, maxQuantity: row.maxQuantity, available: true });
    assert.deepEqual(shown.preview.errors, []);
    // A wrong key fails the test and records READ_TEST_FAILED, without the key anywhere.
    const bad = await connectors.requestTest(actor, revisionId, { kind: 'CONNECTION', environment: 'FIXTURE', secretRef: 'sky-world.partner' });
    assert.equal(await makeWorker({ key: 'another-wrong-key' }).connectorTest(), true);
    const failed = await connectors.getTest(actor, bad.testId);
    assert.equal(failed.state, 'FAILED');
    assert.equal(failed.summary.operations[0].reason, 'INVALID_REQUEST');
    assert.doesNotMatch(inspect(failed), /another-wrong-key/);
    // Expiry: a request not finished within 2 minutes.
    const stale = await connectors.requestTest(actor, revisionId, { kind: 'CONNECTION', environment: 'FIXTURE', accountId });
    await owner.query("UPDATE procurement_connector_tests SET created_at=clock_timestamp()-interval '3 minutes' WHERE id=$1", [stale.testId]);
    assert.equal((await connectors.getTest(actor, stale.testId)).state, 'EXPIRED');
    // Rate limit: 10 requests per revision and hour (4 so far).
    for (let i = 0; i < 6; i++) await connectors.requestTest(actor, revisionId, { kind: 'CONNECTION', environment: 'FIXTURE', accountId });
    await assert.rejects(connectors.requestTest(actor, revisionId, { kind: 'CONNECTION', environment: 'FIXTURE', accountId }),
      error => error.reason === 'CONNECTOR_TEST_RATE_LIMITED' && error.getStatus() === 429);
    // The worker claims nothing under the emergency stop.
    await owner.query('UPDATE procurement_controls SET emergency_connection_stop=true');
    assert.equal(await w.connectorTest(), false);
    await owner.query('UPDATE procurement_controls SET emergency_connection_stop=false');
    await assert.rejects(value(admin, 'SELECT procurement_connector_test_claim($1,10) AS result', ['x']), /permission denied/);
    await assert.rejects(value(worker, 'SELECT procurement_connector_test_request($1,$2,$3,$4,NULL,$5) AS result',
      [actor, revisionId, 'CONNECTION', 'FIXTURE', 'sky-world.partner']), /permission denied/);
  });

  await t.test('pinned catalog sync reads through the READ-capable binding with the read-only executor', async () => {
    const catalog = new ProcurementCatalog(session);
    catalog.readOnly = pin => new ReadOnlyExecutor({ ...dependencies(bearer), ...pin });
    const before = (await creates()).length;
    const result = await catalog.syncCatalog(actor, supplierId);
    assert.ok(result);
    const item = await value(owner, 'SELECT row_to_json(c) AS result FROM procurement_catalog_items c WHERE supplier_id=$1 AND code=$2', [supplierId, SKU]);
    assert.ok(item, 'the pool key variant is in the catalog');
    assert.equal((await creates()).length, before, 'catalog sync never purchases');
  });
});
