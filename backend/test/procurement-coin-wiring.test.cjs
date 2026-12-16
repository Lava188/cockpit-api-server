// Task 3.10 W6: profiled connectors and coin lots wired into the procurement worker. Disposable database, the
// loopback fake Sky server and a loopback copy of profiles/sky-world.json. No real supplier is contacted.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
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
  const { FileSecretResolver, SecureTransport } = await import('../dist/procurement/profile/transport/index.js');
  const { TransportFailure } = await import('../dist/procurement/profile/contract.js');
  const { ProfileConnectorRegistry } = await import('../dist/procurement/profile/registry.js');
  const { ReadOnlyExecutor } = await import('../dist/procurement/profile/read-only.js');
  const { ProcurementWorker } = await import('../dist/procurement/worker.js');
  const { ConnectorsAdmin } = await import('../dist/procurement/connectors-admin.js');
  const { ProcurementAdmin } = await import('../dist/procurement/admin.js');
  const { ProcurementCatalog } = await import('../dist/procurement/catalog.js');
  const { renderAlert } = await import('../dist/procurement/alerts.js');

  const fixture = createSkyWorld({ bearer });
  const base = 'http://127.0.0.1:' + await fixture.listen();
  t.after(() => fixture.close());
  const ledger = async () => (await fetch(base + '/__ledger')).json();
  // Supplier traffic only (the fake records its own control and ledger reads too).
  const supplierCalls = async () => (await ledger()).ledger.filter(row => !row.path.startsWith('/__')).length;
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

  // Worker over the profiled registry and the faithful fake (W9: it omits a zero refundedCoins; no mutation here).
  const transport = new SecureTransport({ testOnlyLoopbackHttp: true });
  const secretDir = await realpath(await mkdtemp(join(tmpdir(), 'w6-scope-')));
  t.after(() => rm(secretDir, { recursive: true, force: true }));
  const secretPath = join(secretDir, 'sky-world.partner');
  await writeFile(secretPath, bearer, { mode: 0o600 });
  await writeFile(join(secretDir, 'scopes.json'), JSON.stringify({
    salt: 'local W6 fixture salt, not a deployment secret',
    'sky-world.partner': { hosts: ['127.0.0.1'], suppliers: ['sky-world', 'sky-vnd'], environments: ['FIXTURE'] },
  }), { mode: 0o600 });
  const resolver = new FileSecretResolver(secretDir);
  const dependencies = (key, send) => ({ transport: send ? { send } : transport, testOnlyLoopbackHttp: true,
    secrets: key === undefined ? resolver : { resolve: async () => key, version: async () => resolver.version(
      'sky-world.partner', { host: '127.0.0.1', supplier: 'sky-world', environment: 'FIXTURE' }) } });
  const logs = [];
  const makeWorker = ({ key, hook, send } = {}) => new ProcurementWorker(
    hook ? { query: async (sql, params) => worker.query(sql, (await hook(sql, params)) ?? params) } : worker,
    new ProfileConnectorRegistry({ PROCUREMENT_CONNECTORS: '{}' }, dependencies(key, send)), credentials, () => [publicEndpoint],
    { workerId: 'w6-' + randomUUID().slice(0, 8), version: 'test', host: 'test', leaseSeconds: 10, pollMs: 50, callTimeoutMs: 5000,
      readRetries: 0, baseBackoffMs: 10, maxBackoffMs: 20, lookupLimit: 5, heartbeatMs: 10, graceMs: 500,
      readOnly: pin => new ReadOnlyExecutor({ ...dependencies(key, send), ...pin }) },
    (event, data) => logs.push(JSON.stringify({ event, ...data })));

  const catalog = new ProcurementCatalog(session);
  const procurement = new ProcurementAdmin(session, {});
  // A catalog row from a prior VND sync keeps its accounting terms when the coin profile takes over.
  await value(admin, 'SELECT procurement_sync_catalog($1,$2,$3,$4) AS result', [actor, supplierId, JSON.stringify([{
    code: 'fixture-item', title: 'Existing VND SKU', category: 'Fixture', unitMinor: '5000', currency: 'VND', minorScale: 0,
  }]), new Date()]);
  const sync = await catalog.syncCatalog(actor, supplierId);
  assert.equal(await makeWorker().connectorTest(), true);
  assert.equal((await connectors.getTest(actor, sync.requestId)).state, 'PASSED');
  const items = (await catalog.view({})).suppliers.find(row => row.id === supplierId).items;
  const item = items.find(row => row.code === SKU);
  const existing = items.find(row => row.code === 'fixture-item');
  assert.deepEqual([existing.currency, existing.minorScale, existing.unitMinor], ['VND', 0, '5000']);
  assert.deepEqual([existing.native.currency, existing.native.minorScale, existing.native.unitMinor], ['COIN', 6, '2500000']);
  assert.deepEqual(item.native, { currency: 'COIN', minorScale: 6, unitMinor: UNIT.toString(), priceRevision: 1 });
  assert.equal(item.maxQuantity, 1);
  const offerFields = { catalogItemId: item.id, productId: product, planVersionIds: [version], provider: 'catalog', realm,
    adapter: 'direct', adapterVersion: 1, baseUrl: publicEndpoint, models: ['catalog-upstream'], approvedVndUnitMinor: '30000',
    expectedNativePriceRevision: item.native.priceRevision };
  const offerId = (await catalog.createOffer(actor, offerFields)).id;
  await env.approve({ offerIds: [offerId], maxPerPurchaseMinor: '200000', maxPeriodTotalMinor: '10000000', maxExposureMinor: '2000000',
    maxBuyerExposureMinor: '2000000' }, accountId);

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
    const request = await procurement.quote(actor, { offerId, accountId, quantity: 1 });
    assert.equal(await makeWorker().connectorTest(), true);
    const quoted = await connectors.getTest(actor, request.requestId);
    assert.equal(quoted.state, 'PASSED');
    const { jobId: id } = await procurement.createBatch(actor, { quoteId: quoted.result.quote.id, quantity: 1,
      maxTotalMinor: '60000', currency: 'VND', expiresAt: at(3600).toISOString() });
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
      if (/procurement_record_dispatch/.test(sql) && params[3] === 'ACCEPTED') {
        return [...params.slice(0, 6), String(BigInt(params[6]) + 1n)];
      }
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
    assert.deepEqual([first.credit.nativeCurrency, first.credit.nativeScale, first.credit.nativeMinor], ['COIN', 6, '2000000']);
    const recorded = await value(owner, 'SELECT row_to_json(p) AS result FROM procurement_manual_purchases p WHERE id=$1', [first.id]);
    assert.deepEqual([recorded.currency, recorded.minor_scale, recorded.paid_minor], ['VND', 0, 4000]);
    const again = await catalog.recordManualPurchase(actor, fields);
    assert.equal(again.paidMinor, '4000');
    const debits = Number(await value(owner, "SELECT count(*) AS result FROM procurement_credit_entries WHERE kind='MANUAL_DEBIT'"));
    assert.equal(debits, 1);
    await assert.rejects(catalog.recordManualPurchase(actor, { ...fields, paidMinor: '1' }), error => error.status === 400);
    await assert.rejects(catalog.recordManualPurchase(actor, { ...fields, note: 'sk_fixture_key_in_note' }),
      error => error.reason === 'SENSITIVE_TEXT' && error.getStatus() === 400);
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

  // W6 follow-up item 2: the Admin process never contacts a profiled supplier. The sync is queued; the worker reads.
  // Runs every queued request (older connection tests from the rate-limit scenario come first).
  const drainRequests = async w => { let n = 0; while (await w.connectorTest()) n++; return n; };
  await t.test('pinned catalog sync is queued for the worker; the Admin request makes no supplier call', async () => {
    const catalog = new ProcurementCatalog(session);
    const buys = (await creates()).length;
    const before = await supplierCalls();
    const pending = await catalog.syncCatalog(actor, supplierId);
    assert.deepEqual({ pending: pending.pending, kind: pending.kind, state: pending.state },
      { pending: true, kind: 'CATALOG_SYNC', state: 'QUEUED' });
    assert.equal(pending.pollPath, '/admin/procurement/connectors/tests/' + pending.requestId);
    assert.equal(await supplierCalls(), before, 'the Admin request made no supplier call');
    assert.ok(await drainRequests(makeWorker()) >= 1);
    assert.ok(await supplierCalls() > before, 'the worker read the catalog');
    const done = await connectors.getTest(actor, pending.requestId);
    assert.equal(done.state, 'PASSED', JSON.stringify(done));
    assert.equal(done.kind, 'CATALOG_SYNC');
    assert.ok(done.result.sync, JSON.stringify(done.result));
    const item = await value(owner, 'SELECT row_to_json(c) AS result FROM procurement_catalog_items c WHERE supplier_id=$1 AND code=$2', [supplierId, SKU]);
    assert.ok(item, 'the pool key variant is in the catalog');
    assert.equal((await creates()).length, buys, 'catalog sync never purchases');
    assert.equal(Number(await value(owner, "SELECT count(*) AS result FROM admin_audit_logs WHERE action='procurement.catalog.sync.request'")), 2);
    // A sync under the emergency stop is refused before anything is queued.
    await owner.query('UPDATE procurement_controls SET emergency_connection_stop=true');
    await assert.rejects(catalog.syncCatalog(actor, supplierId), error => error.reason === 'EMERGENCY_CONNECTION_STOP');
    await owner.query('UPDATE procurement_controls SET emergency_connection_stop=false');
    await assert.rejects(value(worker, 'SELECT procurement_catalog_sync_request($1,$2) AS result', [actor, supplierId]), /permission denied/);
  });

  await t.test('the Admin process never loads the profile transport, registry or executors', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const seen = new Set();
    const stack = [path.resolve(__dirname, '../dist/main.js')];
    const specifier = /(?:import|export)\s[^'"]*?from\s*['"](\.[^'"]+)['"]|import\s*\(\s*['"](\.[^'"]+)['"]\s*\)|import\s*['"](\.[^'"]+)['"]/g;
    while (stack.length) {
      const file = stack.pop();
      if (seen.has(file)) continue;
      seen.add(file);
      for (const m of fs.readFileSync(file, 'utf8').matchAll(specifier)) stack.push(path.resolve(path.dirname(file), m[1] || m[2] || m[3]));
    }
    const loaded = [...seen].map(file => path.relative(path.resolve(__dirname, '../dist'), file).split(path.sep).join('/'));
    assert.ok(loaded.includes('procurement/catalog.js') && loaded.includes('procurement/admin.js'), 'the walk reached the Admin services');
    for (const forbidden of ['procurement/profile/transport/index.js', 'procurement/profile/registry.js', 'procurement/profile/read-only.js',
      'procurement/profile/profiled-connector.js', 'procurement/worker.js']) {
      assert.equal(loaded.includes(forbidden), false, forbidden + ' is reachable from the Admin entry point');
    }
    const source = fs.readFileSync(path.resolve(__dirname, '../dist/procurement/catalog.js'), 'utf8');
    assert.doesNotMatch(source, /SecureTransport|createProfileTransport|ReadOnlyExecutor/);
  });

  // W6 follow-up item 1: an Admin quote for a profiled account is queued, run by the worker, valued in VND.
  await t.test('Admin quote for a profiled account: queued, run by the worker, valued from coin and recorded', async () => {
    const { ProcurementAdmin } = await import('../dist/procurement/admin.js');
    const procurement = new ProcurementAdmin(session, {});
    const before = await supplierCalls();
    const pending = await procurement.quote(actor, { offerId, accountId, quantity: 1 });
    assert.deepEqual({ pending: pending.pending, kind: pending.kind, state: pending.state }, { pending: true, kind: 'QUOTE', state: 'QUEUED' });
    assert.equal(await supplierCalls(), before, 'the Admin request made no supplier call');
    assert.equal((await connectors.getTest(actor, pending.requestId)).state, 'QUEUED');
    const expected = await value(worker, 'SELECT procurement_credit_value($1,$2) AS result', [walletId, UNIT.toString()]);
    assert.ok(await drainRequests(makeWorker()) >= 1);
    const done = await connectors.getTest(actor, pending.requestId);
    assert.equal(done.state, 'PASSED', JSON.stringify(done));
    const quote = done.result.quote;
    assert.equal(quote.currency, 'VND');
    assert.equal(quote.totalMinor, expected.vndMinor, 'the VND total is the FIFO valuation of the native quote');
    assert.equal(BigInt(quote.unitMinor) + BigInt(quote.feeMinor) - BigInt(quote.discountMinor), BigInt(quote.totalMinor));
    assert.deepEqual({ currency: quote.native.currency, scale: quote.native.scale, total: quote.native.totalMinor },
      { currency: 'COIN', scale: 6, total: UNIT.toString() });
    const row = (await owner.query('SELECT * FROM procurement_quotes WHERE id=$1', [quote.id])).rows[0];
    assert.equal(row.total_minor, quote.totalMinor);
    assert.equal(row.requested_by, actor);
    // The recorded quote is an ordinary Admin quote: a batch can be created from it.
    await quiesce();
    const batchResult = await value(admin, 'SELECT procurement_create_batch($1,$2,1,$3,$4,$5) AS result',
      [actor, quote.id, '60000', 'VND', at(3600)]);
    assert.equal(batchResult.state, 'PREPARING', JSON.stringify(batchResult));
    await quiesce();
    // Refusals at request time: bad quantity, emergency stop; a revoked binding is reported, not bypassed.
    await assert.rejects(procurement.quote(actor, { offerId, accountId, quantity: 2 }),
      error => error.reason === 'QUANTITY_OUT_OF_RANGE');
    await assert.rejects(procurement.quote(actor, { offerId, accountId, quantity: 0 }), error => error.status === 400 || error.getStatus?.() === 400);
    await owner.query('UPDATE procurement_controls SET emergency_connection_stop=true');
    await assert.rejects(procurement.quote(actor, { offerId, accountId, quantity: 1 }), error => error.reason === 'EMERGENCY_CONNECTION_STOP');
    await owner.query('UPDATE procurement_controls SET emergency_connection_stop=false');
    // A supplier refusal finishes the request as FAILED with a fixed code and Vietnamese text, nothing recorded.
    const quotes = Number(await value(owner, 'SELECT count(*) AS result FROM procurement_quotes', []));
    const failing = await procurement.quote(actor, { offerId, accountId, quantity: 1 });
    assert.ok(await drainRequests(makeWorker({ key: 'quote-wrong-key' })) >= 1);
    const failed = await connectors.getTest(actor, failing.requestId);
    assert.equal(failed.state, 'FAILED');
    assert.equal(failed.result.errors[0].code, 'SUPPLIER_UNAVAILABLE');
    assert.equal(failed.result.errors[0].message, 'Không đọc được từ nhà cung cấp');
    assert.doesNotMatch(inspect(failed), /quote-wrong-key/);
    assert.equal(Number(await value(owner, 'SELECT count(*) AS result FROM procurement_quotes', [])), quotes);
    await resume();
    // Every attempt passes the request gate: a binding revoked after queueing stops the quote before any send.
    const queuedBefore = await procurement.quote(actor, { offerId, accountId, quantity: 1 });
    await connectors.revokeBinding(actor, binding.id, { reason: 'Đổi khóa' });
    const calls = await supplierCalls();
    assert.ok(await drainRequests(makeWorker()) >= 1);
    const blocked = await connectors.getTest(actor, queuedBefore.requestId);
    assert.equal(blocked.state, 'FAILED');
    assert.equal(blocked.result.errors[0].code, 'CONNECTOR_BINDING_REVOKED', JSON.stringify(blocked.result));
    assert.equal(await supplierCalls(), calls, 'nothing was sent');
    await assert.rejects(procurement.quote(actor, { offerId, accountId, quantity: 1 }), error => error.reason === 'CONNECTOR_BINDING_REVOKED');
    binding = await connectors.activateBinding(actor, { accountId, revisionId, secretRef: 'sky-world.partner', scope: 'CREATE' });
    await assert.rejects(value(worker, 'SELECT procurement_connector_quote_request($1,$2,$3,1) AS result', [actor, accountId, offerId]), /permission denied/);
    await assert.rejects(value(admin, "SELECT procurement_connector_request_finish($1,'x',true,'{}') AS result", [pending.requestId]), /permission denied/);
  });

  // W6 follow-up items 3 and 5: Admin closes of coin jobs and later explicit coin actions.
  const { ProcurementResolutions } = await import('../dist/procurement/resolutions.js');
  const resolutions = new ProcurementResolutions(session);
  async function reviewJob(native) {
    await quiesce();
    const id = await batch();
    const reserved = await value(owner, 'SELECT procurement_credit_reserve($1,$2) AS result', [id, native.toString()]);
    assert.equal(reserved.ok, true, JSON.stringify(reserved));
    await owner.query(`UPDATE procurement_jobs SET state='RECONCILE_REVIEW',review_required=true,dispatch_prepared_at=clock_timestamp(),
      dispatch_connector_revision=repeat('a',64),dispatch_quote='{"totalMinor":"20000"}',
      last_reason='TEST_REVIEW',lease_owner=NULL,lease_expires_at=NULL WHERE id=$1`, [id]);
    return id;
  }
  const dispute = extra => ({ requestId: randomUUID(), action: 'CHARGED_NO_GOODS', note: 'Nhà cung cấp đã trừ coin',
    evidence: { kind: 'TRANSACTION', ref: 'sky-tx-1' }, ...extra });
  const remaining = async () => BigInt(await value(owner, `SELECT sum(native_remaining)::text AS result
    FROM procurement_credit_lot_balances($1)`, [walletId]));
  let settledJob;

  await t.test('coin close: a known native charge settles the coin reservation and is the VND charge; overrun refused', async () => {
    const id = await reviewJob(5n * COIN);
    await assert.rejects(resolutions.resolve(actor, id, dispute({ nativeChargeMinor: (6n * COIN).toString() })),
      error => error.reason === 'CREDIT_OVERRUN');
    assert.equal((await creditState(id)).state, 'RESERVED', 'a refused close changes nothing');
    const body = dispute({ nativeChargeMinor: (3n * COIN).toString() });
    const closed = await resolutions.resolve(actor, id, body);
    assert.equal(closed.outcome, 'SUPPLIER_DISPUTE');
    const state = await creditState(id);
    assert.equal(state.state, 'SETTLED');
    assert.equal(state.settledNativeMinor, (3n * COIN).toString());
    assert.equal(closed.coin.state, 'SETTLED');
    assert.equal(closed.hold.actualMinor, state.settledVndMinor, 'the hold settles at the FIFO VND cost of the native charge');
    assert.equal((await job(id)).charged_minor, state.settledVndMinor);
    assert.equal((await resolutions.resolve(actor, id, body)).replayed, true);
    // A VND charge that disagrees with the native charge is refused.
    const other = await reviewJob(5n * COIN);
    await assert.rejects(resolutions.resolve(actor, other, dispute({ nativeChargeMinor: (1n * COIN).toString(), chargeMinor: '1' })),
      error => error.reason === 'CHARGE_EVIDENCE_CONFLICT');
    await resolutions.resolve(actor, other, dispute({ nativeChargeMinor: (1n * COIN).toString() }));
    settledJob = id;
  });

  await t.test('coin close: NOT_CHARGED releases the coin reservation; a native charge with it is refused', async () => {
    const id = await reviewJob(5n * COIN);
    const before = await remaining();
    const body = { requestId: randomUUID(), action: 'NOT_CHARGED', note: 'Không bị trừ', confirmNoCharge: true,
      evidence: { kind: 'BALANCE', ref: 'sky-balance', beforeMinor: '100', afterMinor: '100' } };
    await assert.rejects(resolutions.resolve(actor, id, { ...body, requestId: randomUUID(), nativeChargeMinor: '1' }),
      error => error.reason === 'CHARGE_EVIDENCE_CONFLICT');
    const closed = await resolutions.resolve(actor, id, body);
    assert.equal(closed.outcome, 'NOT_CHARGED');
    assert.equal((await creditState(id)).state, 'RELEASED');
    assert.equal(await remaining(), before + 5n * COIN);
    assert.equal((await hold(id)).state, 'RELEASED');
  });

  await t.test('coin close: a dispute with an unknown native charge keeps the coin visibly held until an explicit action', async () => {
    const id = await reviewJob(5n * COIN);
    await assert.rejects(resolutions.resolve(actor, id, { requestId: randomUUID(), action: 'GOODS_RECEIVED', note: 'Đã nhận hàng',
      evidence: { kind: 'SUPPLIER_ORDER', ref: 'sky-order' }, chargeMinor: '7000' }), error => error.reason === 'CHARGE_REQUIRED');
    const closed = await resolutions.resolve(actor, id, dispute({ chargeMinor: '7000' }));
    assert.equal(closed.state, 'CLOSED');
    assert.equal(closed.coin.state, 'RESERVED', 'the coin reservation is kept');
    assert.equal((await hold(id)).state, 'SETTLED');
    const detail = await resolutions.detail(actor, id);
    assert.equal(detail.coin.held, true);
    assert.equal(detail.coin.label, 'coin đang giữ');
    assert.equal(detail.coin.openNativeMinor, (5n * COIN).toString());
    assert.deepEqual(detail.coin.eligibleActions, ['CREDIT_SETTLE', 'CREDIT_RELEASE']);
    const alert = (await alerts('CREDIT_HELD')).find(a => a.job_id === id);
    assert.ok(alert, 'never a silent orphan reservation');
    assert.match(renderAlert({ id: alert.id, kind: alert.kind, reason: alert.reason, payload: alert.payload }), /coin vẫn đang giữ/);
    // The later explicit action settles it; replay returns the same result; a different body is refused.
    const action = { requestId: randomUUID(), action: 'CREDIT_SETTLE', nativeMinor: (4n * COIN).toString(), note: 'Đối soát xong' };
    await assert.rejects(resolutions.creditAction(actor, id, { ...action, requestId: randomUUID(), nativeMinor: (6n * COIN).toString() }),
      error => error.reason === 'CREDIT_OVERRUN');
    const settled = await resolutions.creditAction(actor, id, action);
    assert.equal(settled.replayed, false);
    assert.equal(settled.state.state, 'SETTLED');
    assert.equal(settled.state.settledNativeMinor, (4n * COIN).toString());
    assert.equal((await resolutions.creditAction(actor, id, action)).replayed, true);
    await assert.rejects(resolutions.creditAction(actor, id, { ...action, note: 'Nội dung khác' }), error => error.reason === 'CREDIT_REQUEST_CONFLICT');
    await assert.rejects(resolutions.creditAction(actor, id, { ...action, requestId: randomUUID() }), error => error.reason === 'CREDIT_NOT_HELD');
    assert.equal((await resolutions.detail(actor, id)).coin.held, false);
    assert.equal(Number(await value(owner, "SELECT count(*) AS result FROM admin_audit_logs WHERE action='procurement.credit.settle'")), 1);
    // The same path can release instead.
    const kept = await reviewJob(5n * COIN);
    await resolutions.resolve(actor, kept, dispute({ chargeMinor: '7000' }));
    const before = await remaining();
    const released = await resolutions.creditAction(actor, kept, { requestId: randomUUID(), action: 'CREDIT_RELEASE', note: 'Không bị trừ coin' });
    assert.equal(released.state.state, 'RELEASED');
    assert.equal(await remaining(), before + 5n * COIN);
    // An open (unresolved) job cannot be decided this way.
    const open = await reviewJob(5n * COIN);
    await assert.rejects(resolutions.creditAction(actor, open, { requestId: randomUUID(), action: 'CREDIT_RELEASE', note: 'Thử trả coin' }),
      error => error.reason === 'CREDIT_NOT_HELD');
    await assert.rejects(value(worker, 'SELECT procurement_credit_resolve($1,$2,$3,$4) AS result', [actor, id, randomUUID(), {}]), /permission denied/);
  });

  await t.test('CREDIT_REFUND re-credits a lot at the settled rate of the job, idempotently, never above the settled amount', async () => {
    const id = settledJob;
    const state = await creditState(id);
    const before = await remaining();
    const action = { requestId: randomUUID(), action: 'CREDIT_REFUND', nativeMinor: (1n * COIN).toString(), note: 'NCC hoàn 1 coin' };
    const refunded = await resolutions.creditAction(actor, id, action);
    const expectedVnd = BigInt(state.settledVndMinor) / 3n; // one third of the slice, rounded down
    assert.equal(refunded.credit.vndMinor, expectedVnd.toString());
    assert.equal(refunded.state.refundedNativeMinor, (1n * COIN).toString());
    assert.equal(await remaining(), before + 1n * COIN);
    assert.equal((await resolutions.creditAction(actor, id, action)).replayed, true);
    assert.equal(await remaining(), before + 1n * COIN, 'a replay re-credits nothing');
    await assert.rejects(resolutions.creditAction(actor, id, { ...action, nativeMinor: (2n * COIN).toString() }),
      error => error.reason === 'CREDIT_REQUEST_CONFLICT');
    await assert.rejects(resolutions.creditAction(actor, id, { ...action, requestId: randomUUID(), nativeMinor: (3n * COIN).toString() }),
      error => error.reason === 'CREDIT_REFUND_EXCEEDS');
    const rest = await resolutions.creditAction(actor, id, { ...action, requestId: randomUUID(), nativeMinor: (2n * COIN).toString() });
    assert.equal(BigInt(rest.credit.vndMinor) + expectedVnd, BigInt(state.settledVndMinor), 'the last slice returns the exact remainder');
    assert.equal((await resolutions.detail(actor, id)).coin.eligibleActions.length, 0);
    const report = await value(owner, 'SELECT procurement_credit_summary($1,$2) AS result', [actor, walletId]);
    assert.equal(report.reconciliation.vndBalanced, true);
    assert.equal(report.reconciliation.nativeBalanced, true);
  });
  await t.test('native price drift blocks dispatch before a create and raises a job alert', async () => {
    await resume();
    await catalog.setSpend(actor, { dailyCapMinor: '5000000', currency: 'VND', minorScale: 0, periodTimezone: 'Asia/Ho_Chi_Minh' });
    await topup('W6-REVIEW', 500000, 500n * COIN, 0.1);
    fixture.control({ balance: 500, price: 13 });
    try {
      const before = (await creates()).length;
      const id = await batch();
      await env.drain(makeWorker());
      assert.equal((await job(id)).last_reason, 'CATALOG_PRICE_CHANGED');
      assert.equal((await creates()).length, before);
      assert.ok((await alerts('CATALOG_PRICE_CHANGED')).some(alert => alert.job_id === id));
      const synced = await catalog.syncCatalog(actor, supplierId);
      await drainRequests(makeWorker());
      assert.equal((await connectors.getTest(actor, synced.requestId)).state, 'PASSED');
      const view = await catalog.view({});
      const changed = view.suppliers.find(s => s.id === supplierId).items.find(row => row.id === item.id);
      assert.equal(changed.native.unitMinor, '13000000');
      assert.equal(changed.currency, 'VND');
      assert.equal(changed.minorScale, 0);
      assert.equal(view.offers.find(offer => offer.id === offerId).drift, 'CATALOG_PRICE_CHANGED');
    } finally {
      fixture.control({ price: 12.125001 });
      const synced = await catalog.syncCatalog(actor, supplierId);
      await drainRequests(makeWorker());
      assert.equal((await connectors.getTest(actor, synced.requestId)).state, 'PASSED');
      const current = (await catalog.view({})).suppliers.find(s => s.id === supplierId).items.find(row => row.id === item.id);
      await catalog.updateOffer(actor, offerId, { approveCurrentPrice: true, approvedVndUnitMinor: '30000',
        expectedNativePriceRevision: current.native.priceRevision });
    }
  });

  const absentLookup = request => ({ ...request, query: request.query.map(([name, value]) =>
    [name, name === 'query' ? 'absent-w6-reference' : value]) });

  for (const failure of ['before-send', 'invalid-key', 'late-rotation']) {
    await t.test('lost acknowledgement and inconclusive absence keep holds on replay ' + failure, async () => {
      const id = await batch();
      fixture.control({ failure: 'after' });
      let createCalls = 0;
      const send = async (target, request, key, signal, beforeWrite) => {
        if (request.operation === 'lookup') request = absentLookup(request);
        if (request.operation === 'create' && ++createCalls > 1) {
          if (failure === 'before-send') throw new TransportFailure('CONNECT', false);
          if (failure === 'invalid-key') key = 'unaccepted-fixture-key';
          if (failure === 'late-rotation') await writeFile(secretPath, 'rotated-fixture-key', { mode: 0o600 });
        }
        return transport.send(target, request, key, signal, beforeWrite);
      };
      try {
        await makeWorker({ send }).tick();
        const row = await job(id);
        assert.ok(createCalls >= 2, 'a complete absence led to same-reference replay');
        assert.equal(fixture.orders.filter(order => order.requestId === row.reference).length, 1);
        assert.match(row.dispatch_credential_version, /^[a-f0-9]{32}$/);
        if (failure === 'late-rotation') {
          assert.equal(row.state, 'RECONCILE_REVIEW');
          assert.equal(row.last_reason, 'CREDENTIAL_ROTATED');
        } else {
          assert.ok(['UNKNOWN', 'RECONCILE_REVIEW'].includes(row.state), row.state);
        }
        assert.equal((await creditState(id)).state, 'RESERVED');
        assert.equal((await hold(id)).state, 'HELD');
      } finally {
        await writeFile(secretPath, bearer, { mode: 0o600 });
        // Retire the fixture's unresolved jobs before the next independent scenario.
        await owner.query("UPDATE procurement_jobs SET state='RECONCILE_REVIEW',lease_owner=NULL,lease_expires_at=NULL WHERE id=$1", [id]);
      }
    });
  }

  await t.test('credential rotation after a debit stops reconciliation before a lookup', async () => {
    const id = await batch();
    fixture.control({ failure: 'after' });
    const hook = async (sql, params) => {
      if (/procurement_record_dispatch/.test(sql) && params[3] === 'UNKNOWN') {
        await writeFile(secretPath, 'new-fixture-account-key', { mode: 0o600 });
      }
    };
    try {
      const before = fixture.ledger.length;
      await makeWorker({ hook }).tick();
      const row = await job(id);
      assert.equal(row.last_reason, 'CREDENTIAL_ROTATED');
      assert.equal(row.state, 'RECONCILE_REVIEW');
      assert.equal((await creditState(id)).state, 'RESERVED');
      assert.equal((await hold(id)).state, 'HELD');
      assert.equal(fixture.ledger.slice(before).filter(call => call.method === 'GET' && call.path.endsWith('/orders')).length, 0);
    } finally { await writeFile(secretPath, bearer, { mode: 0o600 }); }
  });

  await t.test('conflicting lookup evidence cannot settle a persisted order', async () => {
    const id = await batch();
    const hook = (sql, params) => {
      if (/procurement_record_dispatch/.test(sql) && params[3] === 'ACCEPTED') return [...params.slice(0, 6), null];
      if (/procurement_record_lookup/.test(sql) && params[3]) return [...params.slice(0, 4), 'wrong-order', ...params.slice(5)];
    };
    await makeWorker({ hook }).tick();
    const row = await job(id);
    assert.equal(row.last_reason, 'ORDER_ID_CONFLICT');
    assert.equal(row.supplier_order_id, row.supplier_order_evidence.orderId);
    assert.notEqual(row.supplier_order_id, 'wrong-order');
    assert.equal((await creditState(id)).state, 'RESERVED');
    assert.equal((await hold(id)).state, 'HELD');
    await owner.query("UPDATE procurement_jobs SET state='RECONCILE_REVIEW' WHERE id=$1", [id]);
  });

  await t.test('a catalog snapshot is discarded when its binding is replaced before commit', async () => {
    const queued = await catalog.syncCatalog(actor, supplierId);
    const old = binding;
    const before = await value(owner, 'SELECT catalog_snapshot_started_at AS result FROM procurement_suppliers WHERE id=$1', [supplierId]);
    const send = async (...args) => {
      const response = await transport.send(...args);
      if (args[1].operation === 'catalog') {
        await connectors.revokeBinding(actor, old.id, { reason: 'Thay liên kết' });
        binding = await connectors.activateBinding(actor, { accountId, revisionId, secretRef: 'sky-world.partner', scope: 'CREATE' });
      }
      return response;
    };
    assert.equal(await makeWorker({ send }).connectorTest(), true);
    assert.notEqual(binding.id, old.id);
    const result = await connectors.getTest(actor, queued.requestId);
    assert.equal(result.state, 'FAILED');
    assert.equal(result.result.errors[0].code, 'CONNECTOR_BINDING_REVOKED');
    assert.deepEqual(await value(owner, 'SELECT catalog_snapshot_started_at AS result FROM procurement_suppliers WHERE id=$1', [supplierId]), before);
  });

  await t.test('connection test rechecks the emergency stop after the first operation', async () => {
    const other = await value(owner, "INSERT INTO procurement_suppliers(code,name,connector,environment) VALUES('sky-tests','Sky tests','sky','FIXTURE') RETURNING id AS result");
    const revision = (await connectors.create(actor, { supplierId: other, document })).revision.id;
    const queued = await connectors.requestTest(actor, revision, { kind: 'CONNECTION', environment: 'FIXTURE', secretRef: 'sky-world.partner' });
    const sent = [];
    const send = async (...args) => {
      const response = await transport.send(...args);
      sent.push(args[1].operation);
      if (args[1].operation === 'balance') await owner.query('UPDATE procurement_controls SET emergency_connection_stop=true');
      return response;
    };
    try {
      const w = makeWorker({ send, key: bearer });
      assert.equal(await w.connectorTest(), true);
      const done = await connectors.getTest(actor, queued.testId);
      assert.equal(done.state, 'FAILED');
      assert.deepEqual(sent, ['balance']);
      assert.equal(done.summary.operations[1].reason, 'EMERGENCY_CONNECTION_STOP');
    } finally { await owner.query('UPDATE procurement_controls SET emergency_connection_stop=false'); }
  });

  await t.test('a read retry observes binding revocation before contacting the supplier again', async () => {
    await owner.query("UPDATE procurement_connector_tests SET created_at=clock_timestamp()-interval '2 hours' WHERE revision_id=$1 AND kind='CONNECTION'", [revisionId]);
    const queued = await connectors.requestTest(actor, revisionId, { kind: 'CONNECTION', environment: 'FIXTURE', accountId });
    const old = binding;
    const send = async () => {
      await connectors.revokeBinding(actor, old.id, { reason: 'Thay liên kết' });
      throw new TransportFailure('CONNECT', false);
    };
    const before = await supplierCalls();
    assert.equal(await makeWorker({ send }).connectorTest(), true);
    const done = await connectors.getTest(actor, queued.testId);
    assert.equal(done.state, 'FAILED');
    assert.deepEqual(done.summary.operations.map(op => op.reason), ['CONNECTOR_BINDING_REVOKED', 'CONNECTOR_BINDING_REVOKED']);
    assert.equal(await supplierCalls(), before);
    binding = await connectors.activateBinding(actor, { accountId, revisionId, secretRef: 'sky-world.partner', scope: 'CREATE' });
  });

  await t.test('a profiled VND create uses the pinned quote ceiling and reviews an overrun below the hold', async () => {
    const cashFixture = createSkyWorld({ bearer, balance: 100000, products: [{
      id: 'key-credit-pool', label: 'Pool key', pool: true,
      variants: [{ id: '10', label: '10 USD', coins: 100, stock: 20, dollars: 10 }],
    }] });
    t.after(() => cashFixture.close());
    const cashProfile = structuredClone(document);
    cashProfile.transport.baseUrl = 'http://127.0.0.1:' + await cashFixture.listen() + '/api/partner';
    Object.assign(cashProfile.money, { currency: 'VND', minorScale: 0 });
    const supplier = await value(owner, "INSERT INTO procurement_suppliers(code,name,connector,environment) VALUES('sky-vnd','Sky VND','sky','FIXTURE') RETURNING id AS result");
    const wallet = await value(owner, "INSERT INTO procurement_wallets(supplier_id,external_ref,currency,minor_scale) VALUES($1,'cash','VND',0) RETURNING id AS result", [supplier]);
    const account = await value(owner, "INSERT INTO procurement_accounts(supplier_id,wallet_id,external_ref,label) VALUES($1,$2,'cash','Cash') RETURNING id AS result", [supplier, wallet]);
    const rev = (await connectors.create(actor, { supplierId: supplier, document: cashProfile })).revision.id;
    await connectors.review(actor, rev, { kind: 'READ_TEST_PASSED', environment: 'FIXTURE' });
    await connectors.review(actor, rev, { kind: 'APPROVED', environment: 'FIXTURE', scope: 'READ' });
    await connectors.review(actor, rev, { kind: 'APPROVED', environment: 'FIXTURE', scope: 'CREATE', confirm: true, evidenceRef: 'reports/W6-wiring.md' });
    await connectors.activateBinding(actor, { accountId: account, revisionId: rev, secretRef: 'sky-world.partner', scope: 'CREATE' });
    const sync = await catalog.syncCatalog(actor, supplier);
    assert.equal(await makeWorker().connectorTest(), true);
    assert.equal((await connectors.getTest(actor, sync.requestId)).state, 'PASSED');
    const sku = (await catalog.view({})).suppliers.find(row => row.id === supplier).items.find(row => row.code === SKU);
    const cashOffer = (await catalog.createOffer(actor, { catalogItemId: sku.id, productId: product, planVersionIds: [version],
      provider: 'catalog', realm, adapter: 'direct', adapterVersion: 1, baseUrl: publicEndpoint, expectedUnitMinor: '100' })).id;
    await env.approve({ offerIds: [cashOffer] }, account);
    for (const disregardCeiling of [false, true]) {
      cashFixture.control({ price: 100 });
      const quote = await procurement.quote(actor, { offerId: cashOffer, accountId: account, quantity: 1 });
      assert.equal(await makeWorker().connectorTest(), true);
      const quoted = await connectors.getTest(actor, quote.requestId);
      assert.equal(quoted.state, 'PASSED');
      const { jobId } = await procurement.createBatch(actor, { quoteId: quoted.result.quote.id, quantity: 1,
        maxTotalMinor: '200', currency: 'VND', expiresAt: at(3600).toISOString() });
      const send = async (target, request, key, signal, beforeWrite) => {
        if (request.operation === 'create') {
          assert.equal(request.body.value.maxCoins, 100);
          cashFixture.control({ price: 140 });
          if (disregardCeiling) request = { ...request, body: { ...request.body, value: { ...request.body.value, maxCoins: 200 } } };
        }
        return transport.send(target, request, key, signal, beforeWrite);
      };
      await env.drain(makeWorker({ send }));
      const row = await job(jobId);
      assert.equal(row.dispatch_quote.totalMinor, '100');
      assert.equal(row.state, disregardCeiling ? 'RECONCILE_REVIEW' : 'REJECTED_FINAL', row.last_reason);
      assert.equal((await hold(jobId)).state, disregardCeiling ? 'HELD' : 'RELEASED');
      if (disregardCeiling) {
        assert.equal(row.last_reason, 'SUPPLIER_OVERRUN');
        assert.equal(row.overrun, true);
        assert.equal(row.supplier_order_evidence.chargedMinor, '140');
      } else assert.equal(cashFixture.orders.length, 0);
    }
    await resume();
    cashFixture.control({ price: 100 });
    const quote = await procurement.quote(actor, { offerId: cashOffer, accountId: account, quantity: 1 });
    assert.equal(await makeWorker().connectorTest(), true);
    const quoted = await connectors.getTest(actor, quote.requestId);
    const { jobId } = await procurement.createBatch(actor, { quoteId: quoted.result.quote.id, quantity: 1,
      maxTotalMinor: '200', currency: 'VND', expiresAt: at(3600).toISOString() });
    await connectors.declareNative(actor, wallet, { currency: 'COIN', scale: 6 });
    const before = cashFixture.ledger.length;
    await env.drain(makeWorker());
    assert.equal((await job(jobId)).last_reason, 'CONNECTOR_DENOMINATION_MISMATCH');
    assert.equal((await hold(jobId)).state, 'RELEASED');
    assert.equal(cashFixture.ledger.length, before);
  });

});
