// Task 3.10 follow-up: the operator workflow after a successful read test, end to end through the Admin services and
// the procurement worker. Disposable database, the loopback fake Sky server and a loopback copy of
// profiles/sky-world.json; no real supplier is contacted. Scenario details already covered by
// procurement-coin-wiring.test.cjs (FIFO edge cases, faults, revocation races, coin closes) are not repeated here:
// this file checks the order of the operator steps and what each step does and does not unlock.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { procurementEnvironment, realm } = require('./fixtures/procurement-setup.cjs');
const { createSkyWorld } = require('./fixtures/sky-world-fake.cjs');
const sky = require('../profiles/sky-world.json');

process.env.PROCUREMENT_ALLOW_TEST_TRANSPORT = '1';
const bearer = 'fixture-operator-bearer-value';
const SKU = 'key-credit-pool:10';
const UNIT = 12_125_001n; // 12.125001 coin at scale 6
const COIN = 1_000_000n;
const ceilDiv = (a, b) => (a + b - 1n) / b;

test('3.10 operator workflow: account, coin wallet, READ, catalog, CREATE, top-up, offer, one-item batch, reconciliation',
  { timeout: 600000 }, async t => {
    const env = await procurementEnvironment(t);
    const { owner, admin, worker, value, actor, product, version, plan, publicEndpoint, credentials, at } = env;
    const { validateProfile, canonicalDigest } = await import('../dist/procurement/profile/engine/index.js');
    const { FileSecretResolver, SecureTransport } = await import('../dist/procurement/profile/transport/index.js');
    const { ProfileConnectorRegistry } = await import('../dist/procurement/profile/registry.js');
    const { ReadOnlyExecutor } = await import('../dist/procurement/profile/read-only.js');
    const { ProcurementWorker } = await import('../dist/procurement/worker.js');
    const { ConnectorsAdmin } = await import('../dist/procurement/connectors-admin.js');
    const { ProcurementAdmin } = await import('../dist/procurement/admin.js');
    const { ProcurementCatalog } = await import('../dist/procurement/catalog.js');

    const fixture = createSkyWorld({ bearer });
    const base = 'http://127.0.0.1:' + await fixture.listen();
    t.after(() => fixture.close());
    const control = async body => assert.equal((await fetch(base + '/__control', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).status, 200);
    const ledger = async () => (await fetch(base + '/__ledger')).json();
    const partnerCalls = async () => (await ledger()).ledger.filter(row => !row.path.startsWith('/__'));
    const creates = async () => (await partnerCalls()).filter(row => row.method === 'POST' && row.path.endsWith('/orders'));

    // Same loopback validation as the W6 wiring test: HTTPS surrogate for the engine, digest of the stored document.
    const document = structuredClone(sky);
    Object.assign(document.transport, { baseUrl: base + '/api/partner', allowedHosts: ['127.0.0.1'],
      connectTimeoutMs: 500, totalTimeoutMs: 3000, maxResponseBytes: 32768 });
    const validator = { validate: doc => {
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
    const connectors = new ConnectorsAdmin(session, validator);
    const catalog = new ProcurementCatalog(session);
    const procurement = new ProcurementAdmin(session, {});

    const transport = new SecureTransport({ testOnlyLoopbackHttp: true });
    const secretDir = await realpath(await mkdtemp(join(tmpdir(), 'operator-scope-')));
    t.after(() => rm(secretDir, { recursive: true, force: true }));
    await writeFile(join(secretDir, 'sky-world.partner'), bearer, { mode: 0o600 });
    await writeFile(join(secretDir, 'scopes.json'), JSON.stringify({
      salt: 'local operator workflow fixture salt, not a deployment secret',
      'sky-world.partner': { hosts: ['127.0.0.1'], suppliers: ['sky-world'], environments: ['FIXTURE'] },
    }), { mode: 0o600 });
    const dependencies = { transport, testOnlyLoopbackHttp: true, secrets: new FileSecretResolver(secretDir) };
    const makeWorker = () => new ProcurementWorker(worker,
      new ProfileConnectorRegistry({ PROCUREMENT_CONNECTORS: '{}' }, dependencies), credentials, () => [publicEndpoint],
      { workerId: 'op-' + randomUUID().slice(0, 8), version: 'test', host: 'test', leaseSeconds: 10, pollMs: 50, callTimeoutMs: 5000,
        readRetries: 0, baseBackoffMs: 10, maxBackoffMs: 20, lookupLimit: 5, heartbeatMs: 10, graceMs: 500,
        readOnly: pin => new ReadOnlyExecutor({ ...dependencies, ...pin }) });
    const drainRequests = async () => { const w = makeWorker(); let n = 0; while (await w.connectorTest()) n++; return n; };
    const refusedWith = reason => error => error.reason === reason;
    const audits = async action => Number(await value(owner,
      'SELECT count(*) AS result FROM admin_audit_logs WHERE action=$1 AND admin_id=$2', [action, actor]));
    const job = async id => (await owner.query('SELECT * FROM procurement_jobs WHERE id=$1', [id])).rows[0];
    const hold = async id => (await owner.query('SELECT * FROM procurement_holds WHERE job_id=$1', [id])).rows[0];
    const holdCount = async () => Number(await value(owner, 'SELECT count(*) AS result FROM procurement_holds', []));

    let supplierId, accountId, walletId, revisionId, readBinding, createBinding, item, offerId, lotA, lotB;

    await t.test('1. supplier, account and VND accounting wallet through the Admin catalog service', async () => {
      supplierId = (await catalog.createSupplier(actor, { code: 'sky-world', name: 'Sky World', purchaseMode: 'API',
        connector: 'sky', environment: 'FIXTURE' })).id;
      const added = await catalog.addAccount(actor, supplierId, { walletRef: 'sky-wallet', currency: 'VND', minorScale: 0,
        accountRef: 'sky-account', label: 'Sky' });
      accountId = added.id;
      const row = (await owner.query(`SELECT a.wallet_id,w.currency,w.minor_scale FROM procurement_accounts a
        JOIN procurement_wallets w ON w.id=a.wallet_id WHERE a.id=$1`, [accountId])).rows[0];
      walletId = row.wallet_id;
      assert.deepEqual([row.currency, row.minor_scale], ['VND', 0]);
      assert.equal(await audits('procurement.supplier.create'), 1);
      assert.equal(await audits('procurement.account.create'), 1);
    });

    await t.test('2. declare COIN/6 on the VND wallet: idempotent replay, fixed afterwards; a non-VND wallet is refused', async () => {
      const declared = await connectors.declareNative(actor, walletId, { currency: 'COIN', scale: 6 });
      assert.deepEqual([declared.nativeCurrency, declared.nativeScale, declared.replayed], ['COIN', 6, false]);
      assert.equal((await connectors.declareNative(actor, walletId, { currency: 'COIN', scale: 6 })).replayed, true);
      await assert.rejects(connectors.declareNative(actor, walletId, { currency: 'COIN', scale: 2 }), refusedWith('CREDIT_NATIVE_FIXED'));
      await assert.rejects(connectors.declareNative(actor, walletId, { currency: 'VND', scale: 0 }),
        error => error.getStatus?.() === 400);
      const usd = await catalog.addAccount(actor, supplierId, { walletRef: 'usd-wallet', currency: 'USD', minorScale: 2,
        accountRef: 'usd-account', label: 'USD' });
      const usdWallet = await value(owner, 'SELECT wallet_id AS result FROM procurement_accounts WHERE id=$1', [usd.id]);
      await assert.rejects(connectors.declareNative(actor, usdWallet, { currency: 'COIN', scale: 6 }), refusedWith('AUTO_WALLET_NOT_VND'));
      const summary = await connectors.credit(actor, walletId);
      assert.deepEqual(summary.native && [summary.currency, summary.native.currency, summary.native.scale], ['VND', 'COIN', 6]);
      assert.deepEqual(summary.lots, []);
    });

    await t.test('3. profile, worker-run read test, READ approval and READ binding; CREATE stays locked', async () => {
      const created = await connectors.create(actor, { supplierId, document });
      assert.equal(created.ok, true, JSON.stringify(created));
      revisionId = created.revision.id;
      // Nothing is approved or bound before a passing read test.
      await assert.rejects(connectors.review(actor, revisionId, { kind: 'APPROVED', environment: 'FIXTURE', scope: 'READ' }),
        refusedWith('CONNECTOR_READ_TEST_REQUIRED'));
      await assert.rejects(connectors.activateBinding(actor, { accountId, revisionId, secretRef: 'sky-world.partner', scope: 'READ' }),
        refusedWith('CONNECTOR_NOT_APPROVED'));
      await assert.rejects(catalog.syncCatalog(actor, supplierId), refusedWith('CONNECTOR_NOT_APPROVED'));

      // The read test is queued by the Admin and run read-only by the worker, which records READ_TEST_PASSED itself.
      // Before any binding the test names the secret reference; an account is usable only once it is bound.
      const queued = await connectors.requestTest(actor, revisionId, { kind: 'CONNECTION', environment: 'FIXTURE',
        secretRef: 'sky-world.partner' });
      assert.equal(await drainRequests(), 1);
      const done = await connectors.getTest(actor, queued.testId);
      assert.equal(done.state, 'PASSED', JSON.stringify(done));
      const review = (await owner.query(`SELECT actor FROM procurement_connector_reviews WHERE revision_id=$1 AND kind='READ_TEST_PASSED'`,
        [revisionId])).rows;
      assert.deepEqual(review, [{ actor: null }], 'recorded by the worker, not by an Admin');
      assert.deepEqual((await partnerCalls()).map(row => row.method), ['GET', 'GET'], 'read-only traffic');

      await assert.rejects(connectors.review(actor, revisionId, { kind: 'APPROVED', environment: 'FIXTURE', scope: 'CREATE',
        confirm: true, evidenceRef: 'reports/operator.md' }), refusedWith('CONNECTOR_READ_APPROVAL_REQUIRED'));
      await connectors.review(actor, revisionId, { kind: 'APPROVED', environment: 'FIXTURE', scope: 'READ' });
      await assert.rejects(connectors.activateBinding(actor, { accountId, revisionId, secretRef: 'sky-world.partner', scope: 'CREATE' }),
        refusedWith('CONNECTOR_NOT_APPROVED'));
      readBinding = await connectors.activateBinding(actor, { accountId, revisionId, secretRef: 'sky-world.partner', scope: 'READ' });
      assert.deepEqual([readBinding.scope, readBinding.state, readBinding.environment], ['READ', 'ACTIVE', 'FIXTURE']);
    });

    await t.test('4. catalog sync under the READ binding is run by the worker; native terms, no create', async () => {
      const pending = await catalog.syncCatalog(actor, supplierId);
      assert.equal(pending.kind, 'CATALOG_SYNC');
      assert.equal(await drainRequests(), 1);
      assert.equal((await connectors.getTest(actor, pending.requestId)).state, 'PASSED');
      item = (await catalog.view({})).suppliers.find(row => row.id === supplierId).items.find(row => row.code === SKU);
      assert.deepEqual(item.native, { currency: 'COIN', minorScale: 6, unitMinor: UNIT.toString(), priceRevision: 1 });
      assert.equal((await creates()).length, 0);
    });

    await t.test('5. SKU offer on the Owner-approved upstream policy, linked to the plan version; policy with Buyer demand off', async () => {
      const fields = { catalogItemId: item.id, productId: product, planVersionIds: [version], provider: 'catalog', realm,
        adapter: 'direct', adapterVersion: 1, baseUrl: publicEndpoint, models: ['catalog-upstream'], approvedVndUnitMinor: '30000',
        expectedNativePriceRevision: item.native.priceRevision };
      // The upstream/source policy is Owner data (source_provider_policies + source_adapter_policies); an Admin offer
      // can only reference an enabled adapter row, never create one.
      await assert.rejects(catalog.createOffer(actor, { ...fields, baseUrl: 'https://unapproved.invalid/v1' }),
        refusedWith('ADAPTER_POLICY_UNAVAILABLE'));
      const otherProduct = await value(owner, "SELECT subscription_create_product((SELECT id FROM categories LIMIT 1),NULL,'Other','x','ACTIVE') AS result");
      await assert.rejects(catalog.createOffer(actor, { ...fields, productId: otherProduct }), refusedWith('PLAN_VERSION_MISMATCH'));
      await assert.rejects(catalog.createOffer(actor, { ...fields, expectedNativePriceRevision: 2 }), refusedWith('CATALOG_PRICE_CHANGED'));
      offerId = (await catalog.createOffer(actor, fields)).id;
      const offer = (await owner.query('SELECT * FROM procurement_offers WHERE id=$1', [offerId])).rows[0];
      assert.deepEqual([offer.sku, offer.currency, offer.approved_unit_minor, offer.approved_native_currency,
        offer.approved_native_unit_minor, offer.plan_version_ids], [SKU, 'VND', '30000', 'COIN', UNIT.toString(), [version]]);
      assert.equal(await value(owner, 'SELECT procurement_environment_block($1) AS result', [offerId]), null);

      const policy = await procurement.approvePolicy(actor, { accountId, environment: 'FIXTURE', offerIds: [offerId], currency: 'VND',
        maxPerPurchaseMinor: '60000', maxPeriodTotalMinor: '200000', periodTimezone: 'Asia/Ho_Chi_Minh', maxExposureMinor: '120000',
        maxBuyerExposureMinor: '0', maxUnsoldUnits: 5, maxConcurrency: 1, maxBatchQuantity: 1, buyerDemandEnabled: false,
        balanceMaxAgeSeconds: 600, validUntil: at(86400).toISOString() });
      assert.ok(policy.id);
      // Buyer demand stays off: a Buyer without stock gets no preparation intent and no hold on this offer.
      const demand = await value(admin, 'SELECT procurement_buyer_demand($1,$2,$3,$4,$5,$6,$7,$8) AS result',
        ['319', '4242', version, randomUUID().replace(/-/g, '').slice(0, 16), [publicEndpoint], 'test', null, false]);
      // procurement_buyer_offer only selects offers whose current policy has buyerDemandEnabled.
      assert.deepEqual(demand, { state: 'UNAVAILABLE', reason: 'NO_PROCUREMENT' });
      assert.equal(Number(await value(owner, "SELECT count(*) AS result FROM procurement_intents WHERE kind='BUYER_DEMAND'", [])), 0);
      assert.equal(await holdCount(), 0);
    });

    await t.test('6. READ binding: a quote needs coin lots; with them it quotes, but a batch is refused without a hold', async () => {
      const noLots = await procurement.quote(actor, { offerId, accountId, quantity: 1 });
      assert.equal(await drainRequests(), 1);
      const failed = await connectors.getTest(actor, noLots.requestId);
      assert.equal(failed.state, 'FAILED', JSON.stringify(failed));
      // Top-up records: VND paid for native coin, idempotent by reference, conflicting replay refused.
      const now = Date.now();
      const topup = (ref, vndPaid, native, daysAgo) => connectors.topup(actor, walletId, { topupRef: ref, vndPaid: String(vndPaid),
        nativeCreditedMinor: String(native), creditedAt: new Date(now - daysAgo * 86400000).toISOString(), evidenceRef: 'bank/' + ref });
      lotA = await topup('OP-A', 10000, 10n * COIN, 2);
      lotB = await topup('OP-B', 200000, 100n * COIN, 1);
      assert.equal((await topup('OP-A', 10000, 10n * COIN, 2)).replayed, true);
      await assert.rejects(topup('OP-A', 10001, 10n * COIN, 2), refusedWith('CREDIT_TOPUP_CONFLICT'));
      assert.equal(await audits('procurement.credit.topup'), 2);

      const request = await procurement.quote(actor, { offerId, accountId, quantity: 1 });
      assert.equal(await drainRequests(), 1);
      const quoted = await connectors.getTest(actor, request.requestId);
      assert.equal(quoted.state, 'PASSED', JSON.stringify(quoted));
      await assert.rejects(procurement.createBatch(actor, { quoteId: quoted.result.quote.id, quantity: 1, maxTotalMinor: '60000',
        currency: 'VND', expiresAt: at(3600).toISOString() }), refusedWith('CONNECTOR_BINDING_READ_ONLY'));
      assert.equal(await holdCount(), 0);
      assert.equal((await creates()).length, 0);
    });

    await t.test('7. CREATE scope is a separate, confirmed and evidenced approval; the binding is replaced, not widened', async () => {
      const createReview = extra => connectors.review(actor, revisionId, { kind: 'APPROVED', environment: 'FIXTURE', scope: 'CREATE', ...extra });
      await assert.rejects(createReview({ evidenceRef: 'reports/operator.md' }), refusedWith('CONNECTOR_CONFIRM_REQUIRED'));
      await assert.rejects(createReview({ confirm: true }), refusedWith('CONNECTOR_EVIDENCE_REQUIRED'));
      await createReview({ confirm: true, evidenceRef: 'reports/operator.md' });
      // The approval alone does not upgrade the active READ binding.
      const stillRead = await value(owner, 'SELECT scope AS result FROM procurement_account_bindings WHERE account_id=$1 AND revoked_at IS NULL', [accountId]);
      assert.equal(stillRead, 'READ');
      await assert.rejects(connectors.activateBinding(actor, { accountId, revisionId, secretRef: 'sky-world.partner', scope: 'CREATE' }),
        refusedWith('CONNECTOR_BINDING_ACTIVE'));
      await connectors.revokeBinding(actor, readBinding.id, { reason: 'Chuyển sang quyền mua' });
      createBinding = await connectors.activateBinding(actor, { accountId, revisionId, secretRef: 'sky-world.partner', scope: 'CREATE' });
      assert.deepEqual([createBinding.scope, createBinding.state], ['CREATE', 'ACTIVE']);
      assert.equal(await audits('procurement.connector.binding.activate'), 2);
      assert.equal(await audits('procurement.connector.binding.revoke'), 1);
    });

    let jobId, expectedVnd;
    await t.test('8. one-item Admin batch: price limits, idempotent replay, one supplier create, evidenced delivery and import', async () => {
      const stockBefore = await env.stockCount();
      const request = await procurement.quote(actor, { offerId, accountId, quantity: 1 });
      assert.equal(await drainRequests(), 1);
      const quote = (await connectors.getTest(actor, request.requestId)).result.quote;
      expectedVnd = 10000n + ceilDiv((UNIT - 10n * COIN) * 200000n, 100n * COIN);
      assert.equal(quote.totalMinor, expectedVnd.toString(), 'the VND quote is the FIFO valuation of the native price');
      const input = { quoteId: quote.id, quantity: 1, maxTotalMinor: '60000', currency: 'VND', expiresAt: at(3600).toISOString() };
      // Price limits: a ceiling below the quote, a ceiling above the policy's per-purchase cap and a quantity other
      // than the quoted one are refused without a hold.
      const reasons = [];
      for (const patch of [{ maxTotalMinor: String(expectedVnd - 1n) }, { maxTotalMinor: '60001' }, { quantity: 2 }]) {
        await procurement.createBatch(actor, { ...input, ...patch }).then(() => reasons.push('ACCEPTED'), error => reasons.push(error.reason));
      }
      assert.deepEqual(reasons, ['QUOTE_MISMATCH', 'PER_PURCHASE_CAP', 'QUANTITY_OUT_OF_RANGE']);
      assert.equal(await holdCount(), 0);
      const first = await procurement.createBatch(actor, input);
      assert.deepEqual([first.state, first.jobState, first.replayed ?? false], ['PREPARING', 'BUDGET_HELD', false]);
      jobId = first.jobId;
      const replay = await procurement.createBatch(actor, input);
      assert.deepEqual([replay.jobId, replay.replayed], [jobId, true]);
      await assert.rejects(procurement.createBatch(actor, { ...input, maxTotalMinor: '59999' }), refusedWith('REPLAY_MISMATCH'));
      const pinned = await job(jobId);
      assert.deepEqual([pinned.connector_binding_id, pinned.connector_revision_id], [createBinding.id, revisionId]);
      assert.equal((await hold(jobId)).state, 'HELD');

      await env.drain(makeWorker());
      const row = await job(jobId);
      assert.equal(row.state, 'ELIGIBLE', row.last_reason);
      assert.equal(row.charged_minor, expectedVnd.toString());
      const orders = await creates();
      assert.equal(orders.length, 1, 'exactly one supplier create');
      // Evidence: the supplier order carries the job reference as its requestId, and the job keeps the order read.
      assert.equal(orders[0].requestId, row.reference);
      const evidence = row.supplier_order_evidence;
      assert.deepEqual([evidence.reference, evidence.status, evidence.sku, evidence.quantity, evidence.chargedMinor],
        [row.reference, 'DELIVERED', SKU, 1, UNIT.toString()]);
      assert.match(evidence.orderId, /^buy_/);
      assert.notEqual((await hold(jobId)).state, 'HELD');
      // The delivered key became an EXTERNAL_PURCHASED Source sellable under the linked plan version.
      const imported = (await owner.query(`SELECT s.id,s.source_type FROM procurement_job_items i JOIN sources s ON s.id=i.source_id
        WHERE i.job_id=$1`, [jobId])).rows;
      assert.equal(imported.length, 1);
      assert.equal(imported[0].source_type, 'EXTERNAL_PURCHASED');
      assert.equal(await env.stockCount(), stockBefore + 1);
      // A second drain does nothing more at the supplier.
      await env.drain(makeWorker());
      assert.equal((await creates()).length, 1);
    });

    await t.test('9. money and coin reconcile: FIFO settlement, supplier debit, Admin summary balanced', async () => {
      const summary = await connectors.credit(actor, walletId);
      assert.deepEqual(summary.reconciliation, { vndBalanced: true, nativeBalanced: true, openReservations: 0 });
      assert.deepEqual(summary.totals, {
        topupCashVnd: '210000', nativeCreditedMinor: (110n * COIN).toString(), correctionVnd: '0', correctionNativeMinor: '0',
        consumedCostVnd: expectedVnd.toString(), consumedNativeMinor: UNIT.toString(), reservedVnd: '0', reservedNativeMinor: '0',
        remainingVnd: (210000n - expectedVnd).toString(), remainingNativeMinor: (110n * COIN - UNIT).toString() });
      const [a, b] = summary.lots;
      assert.deepEqual([a.topupRef, a.settledNativeMinor, a.settledVnd, a.remainingNativeMinor], ['OP-A', (10n * COIN).toString(), '10000', '0']);
      assert.deepEqual([b.topupRef, b.settledNativeMinor, b.settledVnd], ['OP-B', (UNIT - 10n * COIN).toString(), (expectedVnd - 10000n).toString()]);
      assert.equal(lotA.id, a.id);
      assert.equal(lotB.id, b.id);
      // The supplier debited exactly the native price once.
      const audit = await ledger();
      assert.equal(audit.balance, Number((350_500_000n - UNIT)) / 1e6);
      assert.equal(audit.orders.length, 1);
      assert.equal((await job(jobId)).charged_minor, summary.totals.consumedCostVnd);
    });

    await t.test('10. a refunded (RF) delivery is not imported and the job stops for explicit review with its holds', async () => {
      await control({ rf: true });
      const request = await procurement.quote(actor, { offerId, accountId, quantity: 1 });
      assert.equal(await drainRequests(), 1);
      const quote = (await connectors.getTest(actor, request.requestId)).result.quote;
      const { jobId: id } = await procurement.createBatch(actor, { quoteId: quote.id, quantity: 1, maxTotalMinor: '60000',
        currency: 'VND', expiresAt: at(3600).toISOString() });
      const sources = Number(await value(owner, "SELECT count(*) AS result FROM sources WHERE source_type='EXTERNAL_PURCHASED'", []));
      const balanceBefore = (await ledger()).balance;
      await env.drain(makeWorker());
      const state = async () => {
        const row = await job(id);
        const items = (await owner.query('SELECT state,source_id FROM procurement_job_items WHERE job_id=$1', [id])).rows;
        const credit = await value(owner, 'SELECT procurement_credit_job_state($1) AS result', [id]);
        return { state: row.state, reason: row.last_reason, review: row.review_required, charged: row.charged_minor,
          hold: (await hold(id)).state, items: items.map(i => [i.state, i.source_id]), credit: credit.state,
          openNative: credit.openNativeMinor, settledNative: credit.settledNativeMinor };
      };
      // The supplier refunded the coin with the RF marker: no goods, no charge, the coin reservation is released,
      // the VND hold stays and the job keeps waiting for a delivery it cannot prove.
      const waiting = { charged: '0', hold: 'HELD', items: [['PENDING', null]], credit: 'RELEASED', openNative: '0', settledNative: '0' };
      assert.deepEqual(await state(), { state: 'PENDING', reason: 'AWAITING_DELIVERY', review: false, ...waiting });
      // At its deadline it stops for an explicit Admin review; nothing is imported or settled on its own.
      await owner.query("UPDATE procurement_jobs SET deadline_at=clock_timestamp()-interval '1 second' WHERE id=$1", [id]);
      await env.drain(makeWorker());
      assert.deepEqual(await state(), { state: 'RECONCILE_REVIEW', reason: 'DELIVERY_OVERDUE_REVIEW', review: true, ...waiting });
      assert.equal(balanceBefore, (await ledger()).balance, 'debited and refunded at the supplier');
      const summary = await connectors.credit(actor, walletId);
      assert.deepEqual(summary.reconciliation, { vndBalanced: true, nativeBalanced: true, openReservations: 0 });
      assert.equal(summary.totals.consumedNativeMinor, UNIT.toString(), 'only the first purchase consumed coin');
      assert.equal(Number(await value(owner, "SELECT count(*) AS result FROM sources WHERE source_type='EXTERNAL_PURCHASED'", [])), sources);
      assert.equal((await creates()).length, 2);
      await control({ rf: false });
    });
  });
