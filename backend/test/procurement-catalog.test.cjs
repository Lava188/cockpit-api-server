// Task 3.8: supplier catalog managed by Admin, offers built from catalog items with priority and price drift,
// daily spend cap and manual purchases linked to Sources imported through the validated path.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { procurementEnvironment, realm } = require('./fixtures/procurement-setup.cjs');

const rejects = (promise, pattern) => assert.rejects(promise, error => pattern.test(error.message));

test('3.8 backend hardening regressions', { timeout: 300000 }, async t => {
  const env = await procurementEnvironment(t);
  const { owner, admin, worker, actor, product, version, value, publicEndpoint, at, account, supplierId } = env;
  const call = (sql, args) => value(admin, sql, args);
  const db = { pool: admin, transaction: async run => {
    const client = await admin.connect();
    try { await client.query('BEGIN'); const result = await run(client); await client.query('COMMIT'); return result; }
    catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  } };
  const { ProcurementCatalog } = await import('../dist/procurement/catalog.js');
  const { ProcurementAdmin } = await import('../dist/procurement/admin.js');
  const catalog = new ProcurementCatalog(db);
  const procurement = new ProcurementAdmin(db);
  await owner.query("INSERT INTO source_provider_policies VALUES ('catalog','live_test','ORGANIZATION',3600,60,false,true)");
  await owner.query("INSERT INTO source_adapter_policies VALUES ('catalog','live_test','direct',1,$1,true)", [publicEndpoint]);
  const makeManual = async (code, environment) => {
    const supplier = await catalog.createSupplier(actor, { code, name: code, purchaseMode: 'MANUAL', environment });
    const item = await catalog.saveCatalogItem(actor, supplier.id,
      { category: 'Seats', code: 'MANUAL', title: 'Manual seat', unitMinor: '10', currency: 'VND', minorScale: 0 });
    const offer = await catalog.createOffer(actor, { catalogItemId: item.id, productId: product, planVersionIds: [version],
      provider: 'catalog', realm: environment === 'LIVE' ? 'live_test' : realm, adapter: 'direct', adapterVersion: 1, baseUrl: publicEndpoint });
    return { supplier: supplier.id, offer: offer.id };
  };
  const manual = await makeManual('operator', 'FIXTURE');
  const live = await makeManual('live-operator', 'LIVE');
  const record = (offer, paymentRef, overrides = {}) => catalog.recordManualPurchase(actor,
    { offerId: offer, paymentRef, quantity: 2, paidMinor: '10', currency: 'VND', purchasedAt: at(-1).toISOString(), ...overrides });
  const quote = (offer, accountId, qty) => call(`SELECT procurement_record_quote($1,$2,$3,$4,1000,0,0,$4*1000,
    'VND','synthetic-quote',clock_timestamp(),clock_timestamp()+interval '10 minutes') AS result`, [actor, offer, accountId, qty]);
  const batch = (id, qty) => call("SELECT procurement_create_batch($1,$2,$3,$3*1000,'VND',$4) AS result", [actor, id, qty, at(300)]);

  await t.test('050 startup rejects privilege drift for all runtime roles', async () => {
    const { Pool } = require('pg');
    const gateway = new Pool({ connectionString: env.db.runtimeUrl });
    const { validateAdminPrivileges, validateProcurementWorkerPrivileges, validateGatewayPrivileges } =
      await import('../dist/admin/privileges.js');
    try {
      await validateAdminPrivileges(admin);
      await validateProcurementWorkerPrivileges(worker);
      await validateGatewayPrivileges(gateway);
      await owner.query('REVOKE EXECUTE ON FUNCTION procurement_catalog_view(integer) FROM source_admin');
      await owner.query('GRANT SELECT ON procurement_catalog_items TO procurement_worker');
      await owner.query('GRANT EXECUTE ON FUNCTION procurement_catalog_view(integer) TO gateway_runtime');
      const results = await Promise.allSettled([validateAdminPrivileges(admin), validateProcurementWorkerPrivileges(worker),
        validateGatewayPrivileges(gateway)]);
      assert.deepEqual(results.map(r => r.reason?.message.match(/(function|column) privileges mismatch/)?.[1]),
        ['function', 'column', 'function']);
    } finally {
      await owner.query('GRANT EXECUTE ON FUNCTION procurement_catalog_view(integer) TO source_admin');
      await owner.query('REVOKE SELECT ON procurement_catalog_items FROM procurement_worker');
      await owner.query('REVOKE EXECUTE ON FUNCTION procurement_catalog_view(integer) FROM gateway_runtime');
      await gateway.end();
    }
  });

  await t.test('manual validate-and-save commits Source and ordinal together and protects provenance', async () => {
    const purchase = await record(manual.offer, 'import-receipt');
    const { AdminManagement } = await import('../dist/admin/management.js');
    const { SourceLifecycle } = await import('../dist/admin/source-lifecycle.js');
    const { ProcurementRefusal } = await import('../dist/procurement/errors.js');
    let modelReads = 0;
    const policy = {
      validationBase(endpoint) { assert.equal(endpoint, publicEndpoint); return endpoint; },
      fetchValidationModels() { modelReads++; return Response.json({ data: [{ id: 'catalog-upstream' }, { id: 'other' }] }); },
      probeSourceResponses() { return Response.json({ id: 'resp_test', status: 'completed',
        output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] }] }); },
    };
    const config = { get: key => ({ HOST: '127.0.0.1', NODE_ENV: 'test', GATEWAY_EXECUTION_MODE: 'off' })[key] };
    const lifecycle = new SourceLifecycle(db, null, env.credentials, policy, config);
    const management = new AdminManagement(db, null, null, env.credentials, policy, null, config, null, lifecycle);
    const body = { manualPurchaseId: purchase.id, itemOrdinal: 2, apiKey: 'credential-for-receipt' };
    const save = (data = body) => management.validateAndSaveSource(actor, data);
    const count = () => value(owner, 'SELECT count(*)::int AS result FROM sources');
    const before = await count();
    await assert.rejects(save({ ...body, baseUrl: publicEndpoint }), { message: 'Invalid request' });
    assert.equal((await save()).status, 'MODEL_SELECTION_REQUIRED');
    assert.equal(await count(), before);
    const selected = { ...body, validationModel: 'catalog-upstream' };
    await owner.query(`ALTER TABLE procurement_manual_purchase_sources ADD CONSTRAINT test_force_link_failure CHECK (false) NOT VALID`);
    try {
      await assert.rejects(save(selected), { message: 'Operation conflict' });
      assert.equal(await count(), before);
    } finally {
      await owner.query('ALTER TABLE procurement_manual_purchase_sources DROP CONSTRAINT test_force_link_failure');
    }
    const saved = await save(selected);
    assert.equal(saved.status, 'SAVED');
    const reads = modelReads;
    assert.deepEqual(await save(body), saved);
    await assert.rejects(save({ ...body, apiKey: 'different-credential' }),
      error => error instanceof ProcurementRefusal && error.reason === 'PURCHASE_ORDINAL_OCCUPIED');
    assert.equal(modelReads, reads);
    assert.equal(await count(), before + 1);
    assert.deepEqual((await owner.query(`SELECT l.ordinal,s.source_type,i.product_id,i.tier_id,i.supplier_reference
      FROM procurement_manual_purchase_sources l JOIN sources s ON s.id=l.source_id JOIN source_intake i ON i.source_id=s.id
      WHERE l.purchase_id=$1`, [purchase.id])).rows, [{
      ordinal: 2, source_type: 'EXTERNAL_PURCHASED', product_id: product, tier_id: null,
      supplier_reference: `operator:${purchase.reference}:2`,
    }]);
    const facts = await call('SELECT source_lifecycle_read($1) AS result', [saved.id]);
    for (const fields of [{ productId: null }, { serviceTierId: randomUUID() }, { supplierReference: 'changed' }]) {
      await rejects(call('SELECT source_edit_metadata($1,$2,$3) AS result', [saved.id, facts.version, fields]), /Immutable manual purchase provenance/);
    }
    const replacement = env.credentials.encrypt('another-credential-for-receipt', saved.id);
    await rejects(call('SELECT source_finish_lifecycle_validation($1,$2,false,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS result',
      [saved.id, facts.version, { supplierReference: 'changed' }, publicEndpoint, replacement.credential, replacement.nonce,
        replacement.auth_tag, replacement.key_version, replacement.fingerprint, ['catalog-upstream'], 'catalog-upstream']),
    /Immutable manual purchase provenance/);
    const otherInstance = new AdminManagement(db, null, null, env.credentials, policy, null, config, null, lifecycle);
    const race = await Promise.allSettled([
      save({ ...selected, itemOrdinal: 1, apiKey: 'first-contender-credential' }),
      otherInstance.validateAndSaveSource(actor, { ...selected, itemOrdinal: 1, apiKey: 'second-contender-credential' }),
    ]);
    assert.equal(race.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(race.find(result => result.status === 'rejected').reason.reason, 'PURCHASE_ORDINAL_OCCUPIED');
    assert.equal(await count(), before + 2);
  });

  await t.test('catalog sync rejects stale snapshots and checks the emergency stop at commit', async () => {
    const sync = (items, started) => call('SELECT procurement_sync_catalog($1,$2,$3,$4) AS result',
      [actor, supplierId, JSON.stringify(items), started]);
    const item = { code: 'NEW', category: 'Seats', title: 'New', unitMinor: '1', currency: 'VND', minorScale: 0 };
    const baseline = await value(owner, 'SELECT clock_timestamp()::text AS result');
    await sync([item], at(-60));
    await rejects(sync([{ ...item, code: 'STALE' }], at(-120)), /Stale catalog snapshot/);
    assert.equal(await value(owner, "SELECT count(*)::int AS result FROM procurement_catalog_items WHERE code='STALE'"), 0);
    assert.equal(await value(owner, "SELECT last_seen_at >= $1::timestamptz AS result FROM procurement_catalog_items WHERE code='NEW'", [baseline]), true);
    await owner.query('UPDATE procurement_controls SET emergency_connection_stop=true,stop_new_purchases=true WHERE singleton');
    try {
      await rejects(sync([], at(-10)), /Emergency connection stop/);
      assert.equal(await value(owner, "SELECT available AS result FROM procurement_catalog_items WHERE code='NEW'"), true);
    } finally {
      await owner.query('UPDATE procurement_controls SET emergency_connection_stop=false,stop_new_purchases=false WHERE singleton');
    }
  });

  await t.test('daily cap blocks automatic purchases; manual purchases are uncapped and only reported', async () => {
    await env.approve();
    await owner.query("UPDATE procurement_spend_settings SET period_timezone='UTC'");
    await assert.rejects(catalog.setSpend(actor, { dailyCapMinor: '500000', currency: 'USD', minorScale: 2, periodTimezone: 'UTC' }),
      { reason: 'SPEND_CURRENCY_FIXED' });
    await assert.rejects(catalog.setSpend(actor, { dailyCapMinor: '500000', currency: 'VND', minorScale: 0, periodTimezone: 'Asia/Ho_Chi_Minh' }),
      { reason: 'SPEND_CURRENCY_FIXED' });
    const cap = dailyCapMinor => catalog.setSpend(actor, { dailyCapMinor, currency: 'VND', minorScale: 0, periodTimezone: 'UTC' });
    const held = await batch(await quote(env.offer, account, 1), 1);
    const charged = await batch(await quote(env.offer, account, 2), 2);
    await owner.query('UPDATE procurement_jobs SET charged_minor=750 WHERE id=$1', [charged.jobId]);
    await owner.query('UPDATE procurement_holds SET actual_minor=700 WHERE job_id=$1', [charged.jobId]);
    await cap('1000000');
    const view = await catalog.view({});
    assert.equal(view.spendByScope.TEST.automaticMinor, '750');
    assert.equal(view.spendByScope.TEST.heldUnchargedMinor, '1000');
    assert.equal(view.spendByScope.LIVE.totalMinor, '0');
    // The cap counts every unreleased hold at its largest possible cost: 1000 held plus the charged job's 2000 hold.
    const used = BigInt(view.spendByScope.TEST.automaticCapUsedMinor);
    assert.ok(used >= 3000n, String(used));
    await cap((used + 1000n).toString());
    const atCap = await batch(await quote(env.offer, account, 1), 1);
    assert.equal(atCap.state, 'PREPARING', JSON.stringify(atCap));
    assert.deepEqual(await batch(await quote(env.offer, account, 1), 1), { state: 'UNAVAILABLE', reason: 'DAILY_CAP' });
    // Manual purchases far over the cap are recorded without any reason and never use the automatic cap.
    const big = await record(manual.offer, 'test-big', { paidMinor: '5000000' });
    const liveBig = await record(live.offer, 'live-big', { paidMinor: '5000000' });
    const after = await catalog.view({});
    assert.equal(after.spendByScope.TEST.automaticCapUsedMinor, (used + 1000n).toString());
    assert.equal(after.spendByScope.LIVE.automaticCapUsedMinor, '0');
    assert.equal(after.spendByScope.LIVE.manualMinor, '5000000');
    assert.deepEqual(after.manualPurchases.filter(p => [big.id, liveBig.id].includes(p.id)).map(p => [p.periodDay, p.paidMinor]),
      [[view.spend.day, '5000000'], [view.spend.day, '5000000']]);
    assert.equal('overCapReason' in after.manualPurchases[0], false);
    await assert.rejects(catalog.recordManualPurchase(actor, { offerId: manual.offer, paymentRef: 'x', quantity: 1, paidMinor: '1',
      currency: 'VND', purchasedAt: at(-1).toISOString(), overCapReason: 'old field' }), /Invalid request/);
    assert.ok(held.jobId);
  });

  await t.test('automatic purchase stops before dispatch on the daily cap or an insufficient wallet balance', async () => {
    const { supplier, newWorker, drain } = env;
    const cap = dailyCapMinor => catalog.setSpend(actor, { dailyCapMinor, currency: 'VND', minorScale: 0, periodTimezone: 'UTC' });
    const job = async id => (await owner.query('SELECT state,last_reason FROM procurement_jobs WHERE id=$1', [id])).rows[0];
    await owner.query("UPDATE procurement_holds SET state='RELEASED' WHERE state<>'RELEASED'");
    await owner.query("UPDATE procurement_jobs SET state='CANCELLED' WHERE state NOT IN ('CANCELLED','CLOSED','ELIGIBLE','FAILED','UNFULFILLED')");
    await cap('1000000');
    supplier.wallets['wallet-1'].availableMinor = '100000';
    const creates = supplier.commands('create').length;
    // Opened under the cap, then the Admin lowers the cap: the dispatch check refuses and nothing is sent.
    const capped = await batch(await quote(env.offer, account, 1), 1);
    assert.equal(capped.state, 'PREPARING', JSON.stringify(capped));
    await cap('999');
    const w = newWorker('daily-cap');
    await drain(w);
    assert.deepEqual(await job(capped.jobId), { state: 'BUDGET_HELD', last_reason: 'DAILY_CAP' });
    assert.equal(supplier.commands('create').length, creates);
    assert.equal(await call('SELECT procurement_cancel_job($1,$2) AS result', [actor, capped.jobId]), true);
    // Owner decision: when the wallet cannot pay the order, the purchase stops.
    await cap('1000000');
    supplier.wallets['wallet-1'].availableMinor = '500';
    const poor = await batch(await quote(env.offer, account, 1), 1);
    assert.equal(poor.state, 'PREPARING', JSON.stringify(poor));
    await drain(w);
    assert.deepEqual(await job(poor.jobId), { state: 'BUDGET_HELD', last_reason: 'INSUFFICIENT_BALANCE' });
    assert.equal(supplier.commands('create').length, creates);
    // Once the cap allows it again the held job is sent: the refusal only waits, it never loses the order.
    supplier.wallets['wallet-1'].availableMinor = '100000';
    await drain(w);
    assert.equal(supplier.commands('create').length, creates + 1);
    await owner.query("UPDATE procurement_holds SET state='RELEASED' WHERE state<>'RELEASED'");
  });

  await t.test('review blockers: drift, midnight, denomination and concurrent admission all stop automatic spend', async () => {
    const { supplier, newWorker, drain } = env;
    const cap = dailyCapMinor => catalog.setSpend(actor, { dailyCapMinor, currency: 'VND', minorScale: 0, periodTimezone: 'UTC' });
    const job = async id => (await owner.query('SELECT state,last_reason FROM procurement_jobs WHERE id=$1', [id])).rows[0];
    const used = async () => BigInt((await catalog.view({})).spendByScope.TEST.automaticCapUsedMinor);
    const releaseAll = () => owner.query("UPDATE procurement_holds SET state='RELEASED' WHERE state<>'RELEASED'");
    await releaseAll();
    await cap('1000000');
    supplier.wallets['wallet-1'].availableMinor = '100000';

    // B1: a catalog price change stops a held job before dispatch and refuses new batches until re-approved.
    const item = await value(owner, `INSERT INTO procurement_catalog_items(supplier_id,category,code,title,unit_minor,currency,minor_scale,origin)
      VALUES ($1,'Seats','SKU-DRIFT','Drift seat',1000,'VND',0,'CONNECTOR_SYNC') RETURNING id AS result`, [supplierId]);
    const offerFields = { catalogItemId: item, productId: product, planVersionIds: [version],
      provider: 'catalog', realm, adapter: 'direct', adapterVersion: 1, baseUrl: publicEndpoint };
    // M2: the creation drawer's price must still be current.
    await assert.rejects(catalog.createOffer(actor, { ...offerFields, expectedUnitMinor: '999' }), { reason: 'CATALOG_PRICE_CHANGED' });
    const drifting = await catalog.createOffer(actor, { ...offerFields, expectedUnitMinor: '1000' });
    // M6: malformed supplier fields are refused, never coerced.
    const { catalogItems } = await import('../dist/procurement/connector.js');
    const base = { code: 'X', category: 'Seats', title: 'Seat', unitMinor: '1', currency: 'VND', minorScale: 0 };
    assert.equal(catalogItems([base])[0].available, true);
    assert.throws(() => catalogItems([{ ...base, available: 'false' }]));
    assert.throws(() => catalogItems([{ ...base, title: { text: 'Seat' } }]));
    await env.approve({ offerIds: [env.offer, drifting.id] });
    const creates = supplier.commands('create').length;
    const heldDrift = await batch(await quote(drifting.id, account, 1), 1);
    assert.equal(heldDrift.state, 'PREPARING', JSON.stringify(heldDrift));
    const pendingQuote = await quote(drifting.id, account, 1);
    await owner.query('UPDATE procurement_catalog_items SET unit_minor=1200 WHERE id=$1', [item]);
    assert.deepEqual(await batch(pendingQuote, 1), { state: 'UNAVAILABLE', reason: 'CATALOG_PRICE_CHANGED' });
    await drain(newWorker('drift'));
    assert.deepEqual(await job(heldDrift.jobId), { state: 'CANCELLED', last_reason: 'CATALOG_PRICE_CHANGED' });
    assert.equal(supplier.commands('create').length, creates);
    await catalog.updateOffer(actor, drifting.id, { approveCurrentPrice: true, expectedUnitMinor: '1200' });
    const reapproved = await batch(await quote(drifting.id, account, 1), 1);
    assert.equal(reapproved.state, 'PREPARING', JSON.stringify(reapproved));
    // QA major 2: a price that moves away and back stays in review until the Admin approves it again.
    const priceSync = (unitMinor, startedOffset) => call('SELECT procurement_sync_catalog($1,$2,$3,$4) AS result', [actor, supplierId,
      JSON.stringify([{ code: 'SKU-DRIFT', category: 'Seats', title: 'Drift seat', unitMinor, currency: 'VND', minorScale: 0 }]),
      new Date(Date.now() - startedOffset)]);
    await priceSync('1300', 2000);
    await priceSync('1200', 1000);
    assert.equal(await value(owner, 'SELECT procurement_offer_drift($1) AS result', [drifting.id]), 'CATALOG_PRICE_CHANGED');
    await catalog.updateOffer(actor, drifting.id, { approveCurrentPrice: true, expectedUnitMinor: '1200' });
    assert.equal(await value(owner, 'SELECT procurement_offer_drift($1) AS result', [drifting.id]), null);
    // QA minor 4: an item the snapshot marks unavailable counts as withdrawn.
    const withdrawn = await call('SELECT procurement_sync_catalog($1,$2,$3,$4) AS result', [actor, supplierId,
      JSON.stringify([{ code: 'SKU-DRIFT', category: 'Seats', title: 'Drift seat', unitMinor: '1200', currency: 'VND', minorScale: 0,
        available: false }]), new Date(Date.now() - 500)]);
    assert.equal(withdrawn.unavailable >= 1, true, JSON.stringify(withdrawn));
    assert.equal(await value(owner, 'SELECT procurement_offer_drift($1) AS result', [drifting.id]), 'CATALOG_UNAVAILABLE');
    await releaseAll();

    // B2: an unresolved hold opened before midnight still counts today; settled spend counts on its send day.
    const old = await batch(await quote(env.offer, account, 1), 1);
    await owner.query("UPDATE procurement_jobs SET created_at=created_at-interval '2 days' WHERE id=$1", [old.jobId]);
    assert.equal(await used(), 1000n);
    await owner.query("UPDATE procurement_holds SET state='SETTLED',actual_minor=1000 WHERE job_id=$1", [old.jobId]);
    await owner.query("UPDATE procurement_jobs SET dispatched_at=clock_timestamp()-interval '2 days' WHERE id=$1", [old.jobId]);
    assert.equal(await used(), 0n);
    await owner.query("UPDATE procurement_jobs SET dispatched_at=clock_timestamp() WHERE id=$1", [old.jobId]);
    assert.equal(await used(), 1000n);
    await releaseAll();

    // B3 and Task 3.9 (VND only): a non-VND wallet, or VND at another minor scale, fails closed instead of escaping the cap.
    for (const [ref, currency, scale] of [['wallet-usd0', 'USD', 0], ['wallet-vnd2', 'VND', 2]]) {
      const coarse = await value(owner, "INSERT INTO procurement_wallets(supplier_id,external_ref,currency,minor_scale) VALUES($1,$2,$3,$4) RETURNING id AS result", [supplierId, ref, currency, scale]);
      assert.equal(await value(owner, 'SELECT procurement_cap_block(p,$2,1,1,NULL,NULL) AS result FROM procurement_current_policy($1) p',
        [account, coarse]), 'AUTO_WALLET_NOT_VND');
    }

    // B4: two Admin batches on different wallets cannot both take the last room under the cap.
    const wallet2 = await value(owner, "INSERT INTO procurement_wallets(supplier_id,external_ref,currency,minor_scale) VALUES($1,'wallet-2','VND',0) RETURNING id AS result", [supplierId]);
    const account2 = await value(owner, "INSERT INTO procurement_accounts(supplier_id,wallet_id,external_ref,label) VALUES($1,$2,'acct-c','Account C') RETURNING id AS result", [supplierId, wallet2]);
    await env.approve({}, account2);
    await cap(((await used()) + 1000n).toString());
    const [q1, q2] = [await quote(env.offer, account, 1), await quote(env.offer, account2, 1)];
    const first = await admin.connect();
    try {
      await first.query('BEGIN');
      const a = (await first.query("SELECT procurement_create_batch($1,$2,1,1000,'VND',$3) AS result", [actor, q1, at(300)])).rows[0].result;
      assert.equal(a.state, 'PREPARING', JSON.stringify(a));
      const second = batch(q2, 1);
      await new Promise(resolve => setTimeout(resolve, 300));
      await first.query('COMMIT');
      assert.deepEqual(await second, { state: 'UNAVAILABLE', reason: 'DAILY_CAP' });
    } finally { first.release(); }
    await releaseAll();
    await cap('1000000');
  });

  await t.test('MANUAL supplier cannot enter automatic policy, quote or batch paths', async () => {
    const wallet = await value(owner, "INSERT INTO procurement_wallets(supplier_id,external_ref,currency,minor_scale) VALUES($1,'manual-wallet','VND',0) RETURNING id AS result", [manual.supplier]);
    const legacy = await value(owner, "INSERT INTO procurement_accounts(supplier_id,wallet_id,external_ref,label) VALUES($1,$2,'legacy','Legacy') RETURNING id AS result", [manual.supplier, wallet]);
    await assert.rejects(env.approve({ offerIds: [manual.offer] }, legacy), /Policy scope/);
    await assert.rejects(procurement.quote(actor, { offerId: manual.offer, accountId: legacy, quantity: 1 }), { reason: 'MANUAL_SUPPLIER' });
    await rejects(quote(manual.offer, legacy, 1), /MANUAL_SUPPLIER/);
    const saved = await value(owner, `INSERT INTO procurement_quotes(offer_id,account_id,quantity,unit_minor,fee_minor,
      discount_minor,total_minor,currency,supplier_quote_ref,observed_at,expires_at,requested_by)
      VALUES($1,$2,1,1000,0,0,1000,'VND','old-manual',clock_timestamp(),$3,$4) RETURNING id AS result`,
    [manual.offer, legacy, at(300), actor]);
    assert.equal((await batch(saved, 1)).reason, 'MANUAL_SUPPLIER');
  });

  await t.test('catalog quantity bounds govern quote and batch creation and Buyer selection', async () => {
    const item = await value(owner, `INSERT INTO procurement_catalog_items(supplier_id,category,code,title,unit_minor,currency,
      minor_scale,min_quantity,max_quantity,origin) VALUES($1,'Seats','BOUNDED','Bounded',1000,'VND',0,2,4,'CONNECTOR_SYNC') RETURNING id AS result`,
    [supplierId]);
    const offer = await catalog.createOffer(actor, { catalogItemId: item, productId: product, planVersionIds: [version], priority: 1,
      provider: 'catalog', realm, adapter: 'direct', adapterVersion: 1, baseUrl: publicEndpoint });
    await env.approve({ offerIds: [env.offer, offer.id] });
    const buyerOffer = () => value(owner, "SELECT (procurement_buyer_offer($1,'test')).id AS result", [version]);
    // Task 3.9 (no fallback): the top-priority authorized offer stays selected even when its quantity bound
    // excludes a single unit; the Buyer request then stops with QUANTITY_OUT_OF_RANGE instead of switching offers.
    assert.equal(await buyerOffer(), offer.id);
    for (const quantity of [1, 5]) {
      await assert.rejects(procurement.quote(actor, { offerId: offer.id, accountId: account, quantity }), { reason: 'QUANTITY_OUT_OF_RANGE' });
      await rejects(quote(offer.id, account, quantity), /QUANTITY_OUT_OF_RANGE/);
    }
    const priorQuote = await quote(offer.id, account, 2);
    await owner.query('UPDATE procurement_catalog_items SET min_quantity=3 WHERE id=$1', [item]);
    assert.equal((await batch(priorQuote, 2)).reason, 'QUANTITY_OUT_OF_RANGE');
    await owner.query('UPDATE procurement_catalog_items SET min_quantity=1 WHERE id=$1', [item]);
    assert.equal(await buyerOffer(), offer.id);
    const lastBatch = await batch(priorQuote, 2); assert.equal(lastBatch.state, 'PREPARING', JSON.stringify(lastBatch));
  });
});

test('3.8 supplier catalog, offers, spend cap and manual purchases', { timeout: 300000 }, async t => {
  const env = await procurementEnvironment(t);
  const { owner, admin, value, actor, product, version, approve, publicEndpoint, credentials, at } = env;
  const call = (sql, args) => value(admin, sql, args);

  // Least privilege: the Admin role reaches the new data only through the SECURITY DEFINER entry points.
  await rejects(admin.query('SELECT * FROM procurement_catalog_items'), /permission denied/);
  await rejects(admin.query('SELECT * FROM procurement_manual_purchases'), /permission denied/);
  await rejects(admin.query("SELECT procurement_offer_drift(gen_random_uuid())"), /permission denied/);

  // Suppliers: MANUAL has no connector; identity is immutable; website must be https.
  const manual = await call('SELECT procurement_admin_save_supplier($1,NULL,$2) AS result', [actor,
    { code: 'khotk', name: 'Kho tài khoản', purchaseMode: 'MANUAL', environment: 'FIXTURE', websiteUrl: 'https://khotaikhoan.net/' }]);
  assert.equal(manual.purchaseMode, 'MANUAL');
  assert.equal(await value(owner, 'SELECT connector AS result FROM procurement_suppliers WHERE id=$1', [manual.id]), 'manual');
  await rejects(call('SELECT procurement_admin_save_supplier($1,NULL,$2) AS result', [actor,
    { code: 'khotk', name: 'Again', purchaseMode: 'MANUAL', environment: 'FIXTURE' }]), /already exists/);
  await rejects(call('SELECT procurement_admin_save_supplier($1,NULL,$2) AS result', [actor,
    { code: 'bad', name: 'Bad', purchaseMode: 'MANUAL', environment: 'FIXTURE', websiteUrl: 'http://x.test/' }]), /check constraint/);
  await rejects(call('SELECT procurement_admin_save_supplier($1,$2,$3) AS result', [actor, manual.id, { environment: 'LIVE' }]), /immutable/);
  await call('SELECT procurement_admin_save_supplier($1,$2,$3) AS result', [actor, manual.id, { name: 'Kho TK', websiteUrl: null }]);
  assert.equal(await value(owner, 'SELECT website_url AS result FROM procurement_suppliers WHERE id=$1', [manual.id]), null);
  await rejects(call('SELECT procurement_admin_add_account($1,$2,$3) AS result', [actor, manual.id,
    { walletRef: 'w', currency: 'VND', minorScale: 0, accountRef: 'a', label: 'A' }]), /no accounts/);

  // API supplier through the UI path: account + wallet; the wallet currency is immutable.
  const api = await call('SELECT procurement_admin_save_supplier($1,NULL,$2) AS result', [actor,
    { code: 'skyw', name: 'Sky World', purchaseMode: 'API', connector: 'skyw', environment: 'FIXTURE' }]);
  await call('SELECT procurement_admin_add_account($1,$2,$3) AS result', [actor, api.id,
    { walletRef: 'main', currency: 'VND', minorScale: 0, accountRef: 'acct', label: 'Main' }]);
  await rejects(call('SELECT procurement_admin_add_account($1,$2,$3) AS result', [actor, api.id,
    { walletRef: 'main', currency: 'USD', minorScale: 2, accountRef: 'acct2', label: 'Other' }]), /currency is immutable/);
  // Manual catalog entry is refused for API suppliers; sync is refused for MANUAL suppliers.
  await rejects(call('SELECT procurement_admin_save_catalog_item($1,$2,$3) AS result', [actor, api.id,
    { category: 'ChatGPT', code: 'X', title: 'X', unitMinor: '1', currency: 'VND', minorScale: 0 }]), /synchronized/);
  await rejects(call('SELECT procurement_sync_catalog($1,$2,$3,clock_timestamp()) AS result', [actor, manual.id, JSON.stringify([])]), /not synchronized/);

  // Sync: insert, then a later listing without an item marks it unavailable; an older listing changes nothing.
  const listing = [{ code: 'GPT-PLUS-1M', category: 'ChatGPT', title: 'ChatGPT Plus 1 tháng', unitMinor: '150000', currency: 'VND', minorScale: 0 },
    { code: 'CLAUDE-PRO-1M', category: 'Claude', title: 'Claude Pro 1 tháng', unitMinor: '300000', currency: 'VND', minorScale: 0 }];
  const t1 = new Date(Date.now() - 60000), t0 = new Date(Date.now() - 120000), t2 = new Date();
  assert.deepEqual(await call('SELECT procurement_sync_catalog($1,$2,$3,$4) AS result', [actor, api.id, JSON.stringify(listing), t1]),
    { items: 2, added: 2, priceChanged: 0, unavailable: 0 });
  await rejects(call('SELECT procurement_sync_catalog($1,$2,$3,$4) AS result', [actor, api.id, JSON.stringify([listing[0]]), t0]), /Stale catalog snapshot/);
  assert.equal((await call('SELECT procurement_sync_catalog($1,$2,$3,$4) AS result', [actor, api.id, JSON.stringify([listing[0]]), t2])).unavailable, 1);
  await rejects(call('SELECT procurement_sync_catalog($1,$2,$3,clock_timestamp()) AS result', [actor, api.id,
    JSON.stringify([listing[0], listing[0]])]), /Duplicate/);

  // Manual catalog for the MANUAL supplier, in the fixture realm currency so it can map to the fixture plan.
  const itemA = (await call('SELECT procurement_admin_save_catalog_item($1,$2,$3) AS result', [actor, manual.id,
    { category: 'ChatGPT', code: 'PLUS-A', title: 'Plus A', unitMinor: '1000', currency: 'VND', minorScale: 0 }])).id;
  const view = await call('SELECT procurement_catalog_view(50) AS result');
  assert.ok(view.adapterPolicies.some(p => p.realm === realm && p.baseUrl === publicEndpoint));
  assert.ok(view.products.some(p => p.id === product && p.versions.some(v => v.id === version)));
  assert.deepEqual(view.spend.capMinor, '500000');

  const template = { provider: 'catalog', realm, adapter: 'direct', adapterVersion: 1, baseUrl: publicEndpoint, models: ['catalog-upstream'] };
  await rejects(call('SELECT procurement_admin_create_offer($1,$2) AS result', [actor,
    { catalogItemId: itemA, productId: product, planVersionIds: [randomUUID()], ...template }]), /belong to the product/);
  await rejects(call('SELECT procurement_admin_create_offer($1,$2) AS result', [actor,
    { catalogItemId: itemA, productId: product, planVersionIds: [version], ...template, baseUrl: 'https://not-approved.test/v1' }]), /Adapter policy/);
  const manualOffer = (await call('SELECT procurement_admin_create_offer($1,$2) AS result', [actor,
    { catalogItemId: itemA, productId: product, planVersionIds: [version], ...template, priority: 5 }])).id;
  await rejects(call('SELECT procurement_admin_create_offer($1,$2) AS result', [actor,
    { catalogItemId: itemA, productId: product, planVersionIds: [version], ...template }]), /already exists/);
  await rejects(call('SELECT procurement_admin_update_offer($1,$2,$3) AS result', [actor, manualOffer, { baseUrl: 'x' }]), /immutable/);

  // Buyer demand never picks a MANUAL supplier, even with the best priority.
  await approve();
  const buyerOffer = () => value(owner, "SELECT (procurement_buyer_offer($1,'test')).id AS result", [version]);
  assert.equal(await buyerOffer(), env.offer);

  // Priority and price drift on the fixture supplier: a catalog-backed offer with a better priority wins; when its
  // catalog price moves it is not replaced by another offer, and re-approval needs the price the Admin saw.
  const fixtureItem = await value(owner, `INSERT INTO procurement_catalog_items(supplier_id,category,code,title,unit_minor,currency,minor_scale,origin)
    VALUES ($1,'Seats','SKU-2','Seat 2',900,'VND',0,'CONNECTOR_SYNC') RETURNING id AS result`, [env.supplierId]);
  const preferred = (await call('SELECT procurement_admin_create_offer($1,$2) AS result', [actor,
    { catalogItemId: fixtureItem, productId: product, planVersionIds: [version], ...template, priority: 10 }])).id;
  await approve({ offerIds: [env.offer, preferred] });
  assert.equal(await buyerOffer(), preferred);
  await owner.query('UPDATE procurement_catalog_items SET unit_minor=950 WHERE id=$1', [fixtureItem]);
  assert.equal(await value(owner, 'SELECT procurement_offer_drift($1) AS result', [preferred]), 'CATALOG_PRICE_CHANGED');
  // Task 3.9 (no fallback): the drifted offer stays selected; Buyer demand stops on it and alerts the Admin.
  assert.equal(await buyerOffer(), preferred);
  await rejects(call('SELECT procurement_admin_update_offer($1,$2,$3) AS result', [actor, preferred,
    { approveCurrentPrice: true, expectedUnitMinor: '900' }]), /changed again/);
  await call('SELECT procurement_admin_update_offer($1,$2,$3) AS result', [actor, preferred, { approveCurrentPrice: true, expectedUnitMinor: '950' }]);
  assert.equal(await buyerOffer(), preferred);
  await call('SELECT procurement_admin_update_offer($1,$2,$3) AS result', [actor, preferred, { priority: 200 }]);
  assert.equal(await buyerOffer(), env.offer);
  await owner.query('UPDATE procurement_catalog_items SET available=false WHERE id=$1', [fixtureItem]);
  assert.equal(await value(owner, 'SELECT procurement_offer_drift($1) AS result', [preferred]), 'CATALOG_UNAVAILABLE');

  // The 500,000 VND daily cap is for automatic purchases only: manual purchases past it are recorded without a reason.
  const vndItem = (await call('SELECT procurement_admin_save_catalog_item($1,$2,$3) AS result', [actor, manual.id,
    { category: 'Claude', code: 'PRO-VND', title: 'Claude Pro', unitMinor: '300000', currency: 'VND', minorScale: 0 }])).id;
  await owner.query("INSERT INTO source_adapter_policies VALUES ('catalog',$1,'direct',2,$2,true)", [realm, publicEndpoint]);
  // The VND offer only records spend here (the fixture plan is priced in XTR); its template is still validated.
  const vndOffer = (await call('SELECT procurement_admin_create_offer($1,$2) AS result', [actor,
    { catalogItemId: vndItem, productId: product, planVersionIds: [version], ...template, adapterVersion: 2 }])).id;
  const purchase = fields => call('SELECT procurement_record_manual_purchase($1,$2) AS result', [actor,
    { offerId: vndOffer, quantity: 1, currency: 'VND', purchasedAt: new Date().toISOString(), ...fields }]);
  const first = await purchase({ paidMinor: '300000', paymentRef: 'FT001' });
  assert.equal(first.ok, true);
  assert.equal((await purchase({ paidMinor: '300000', paymentRef: 'FT001' })).replayed, true);
  await rejects(purchase({ paidMinor: '310000', paymentRef: 'FT001' }), /different details/);
  const past = await purchase({ paidMinor: '300000', paymentRef: 'FT002' });
  assert.equal(past.ok, true);
  assert.equal(past.replayed, false);
  await rejects(purchase({ paidMinor: '1', paymentRef: 'FT003', currency: 'USD' }), /Currency must match/);
  await rejects(purchase({ paidMinor: '1', paymentRef: 'FT004', purchasedAt: at(86400).toISOString() }), /out of range/);
  const spend = (await call('SELECT procurement_catalog_view(50) AS result')).spendByScope.TEST;
  assert.equal(spend.manualMinor, '600000');

  // Owner-only legacy link (review B5: no Admin grant, no HTTP route). Admins use the validated one-step import.
  // Link Sources: EXTERNAL_PURCHASED with this purchase's supplier reference and the offer's product, at most quantity.
  async function purchasedSource(reference, type = 'EXTERNAL_PURCHASED', productKey = product) {
    const id = randomUUID();
    const encrypted = credentials.encrypt('manual-' + id, id);
    await owner.query('SELECT source_import_unverified($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',
      [id, 'Manual ' + id.slice(0, 8), 'khotk', publicEndpoint, type, ['catalog-upstream'], at(7200), 100,
        encrypted.credential, encrypted.nonce, encrypted.auth_tag, encrypted.key_version, encrypted.fingerprint]);
    await owner.query('SELECT source_record_intake($1,$2,NULL,$3)', [id, productKey, type === 'EXTERNAL_PURCHASED' ? reference : null]);
    return id;
  }
  const link = source => value(owner, 'SELECT procurement_link_manual_source($1,$2,$3) AS result', [actor, first.id, source]);
  await rejects(call('SELECT procurement_link_manual_source($1,$2,$3) AS result', [actor, first.id, randomUUID()]), /permission denied/);
  const prefix = 'khotk:' + first.reference + ':';
  const good = await purchasedSource(prefix + '1');
  assert.deepEqual(await link(good), { ordinal: 1, replayed: false });
  assert.deepEqual(await link(good), { ordinal: 1, replayed: true });
  await rejects(link(await purchasedSource('khotk:man-000000000000:1')), /does not match/);
  await rejects(link(await purchasedSource(null, 'MANUAL')), /does not match/);
  await rejects(link(await purchasedSource(prefix + '2')), /already linked/);
  await rejects(value(owner, 'SELECT procurement_link_manual_source($1,$2,$3) AS result', [actor, past.id, good]), /another purchase/);
  const listed = (await call('SELECT procurement_catalog_view(50) AS result')).manualPurchases.find(m => m.id === first.id);
  assert.equal(listed.sources.length, 1);
  assert.equal(listed.unitCostMinor, '300000');
  assert.equal(listed.supplierReferencePrefix, prefix);

  // Every change is audited with its actor.
  const kinds = (await owner.query('SELECT DISTINCT kind FROM procurement_catalog_events WHERE actor_id=$1', [actor])).rows.map(r => r.kind);
  for (const kind of ['SUPPLIER_CREATED', 'SUPPLIER_UPDATED', 'ACCOUNT_CREATED', 'CATALOG_SYNCED', 'CATALOG_ITEM_CREATED', 'OFFER_CREATED',
    'OFFER_UPDATED', 'MANUAL_PURCHASE_RECORDED', 'MANUAL_SOURCE_LINKED']) assert.ok(kinds.includes(kind), kind);
});

test('3.8 Admin catalog service: connector sync, refusal codes, validation', { timeout: 300000 }, async t => {
  const env = await procurementEnvironment(t);
  const { owner, admin, value, actor, product, version, publicEndpoint, supplierPort } = env;
  process.env.PROCUREMENT_CONNECTORS = JSON.stringify({ fixture: { kind: 'fixture-http', baseUrl: `http://127.0.0.1:${supplierPort}` } });
  const { ProcurementCatalog } = await import('../dist/procurement/catalog.js');
  const { SafeErrorFilter } = await import('../dist/security/error.filter.js');
  const session = { pool: admin, transaction: async run => {
    const c = await admin.connect();
    try { await c.query('BEGIN'); const r = await run(c); await c.query('COMMIT'); return r; }
    catch (error) { await c.query('ROLLBACK'); throw error; } finally { c.release(); }
  } };
  const service = new ProcurementCatalog(session);
  const failure = async promise => {
    const error = await promise.then(() => null, e => e);
    assert.ok(error, 'expected a refusal');
    let sent;
    const res = { headersSent: false, status(code) { sent = { code }; return this; }, json(body) { sent.body = body; } };
    new SafeErrorFilter().catch(error, { switchToHttp: () => ({ getResponse: () => res, getRequest: () => ({ url: '/admin/procurement/catalog' }) }) });
    return [sent.code, sent.body.error.code];
  };
  const control = body => fetch(`http://127.0.0.1:${supplierPort}/__control`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  // Sync through the fixture connector; supplier text that breaks the shape is refused without storing anything.
  await control({ catalog: [{ code: 'SKU-1', category: 'Seats', title: 'Fixture seat', unitMinor: '1000', currency: 'VND', minorScale: 0 },
    { code: 'SKU-9', category: 'Seats', title: 'Seat 9', unitMinor: '1500', currency: 'VND', minorScale: 0, minQuantity: 2, maxQuantity: 5 }] });
  assert.deepEqual(await service.syncCatalog(actor, env.supplierId), { items: 2, added: 2, priceChanged: 0, unavailable: 0 });
  let view = await service.view({});
  const fixture = view.suppliers.find(s => s.code === 'fixture');
  assert.deepEqual(fixture.items.map(i => [i.code, i.unitMinor, i.minQuantity, i.maxQuantity]), [['SKU-1', '1000', 1, 1000], ['SKU-9', '1500', 2, 5]]);
  assert.ok(fixture.lastSyncAt);
  await control({ catalog: [{ code: 'SKU-1', category: 'Seats\u0007', title: 'x', unitMinor: '1', currency: 'VND', minorScale: 0 }] });
  assert.deepEqual(await failure(service.syncCatalog(actor, env.supplierId)), [503, 'procurement_supplier_catalog_unavailable']);
  await control({ catalogStatus: 500 });
  assert.deepEqual(await failure(service.syncCatalog(actor, env.supplierId)), [503, 'procurement_supplier_catalog_unavailable']);
  await control({ catalogStatus: null, catalog: [{ code: 'SKU-1', category: 'Seats', title: 'Fixture seat', unitMinor: '1200', currency: 'VND', minorScale: 0 }] });
  await owner.query("UPDATE procurement_controls SET emergency_connection_stop=true,stop_new_purchases=true WHERE singleton");
  assert.deepEqual(await failure(service.syncCatalog(actor, env.supplierId)), [409, 'procurement_emergency_connection_stop']);
  await owner.query("UPDATE procurement_controls SET emergency_connection_stop=false,stop_new_purchases=false WHERE singleton");
  const synced = await service.syncCatalog(actor, env.supplierId);
  assert.equal(synced.priceChanged, 1);
  assert.equal(synced.unavailable, 1);

  // Offers from the synced catalog; a second offer for the same item and stale price approvals carry fixed codes.
  view = await service.view({});
  const item = view.suppliers.find(s => s.code === 'fixture').items.find(i => i.code === 'SKU-9');
  assert.equal(item.available, false);
  const template = { provider: 'catalog', realm: view.adapterPolicies[0].realm, adapter: 'direct', adapterVersion: 1, baseUrl: publicEndpoint };
  assert.deepEqual(await failure(service.createOffer(actor, { catalogItemId: item.id, productId: product, planVersionIds: [version], ...template })),
    [409, 'procurement_catalog_unavailable']);
  // SKU-1 already has the 3.7 offer with the same SKU, so a catalog offer for it is refused.
  const sku1 = view.suppliers.find(s => s.code === 'fixture').items.find(i => i.code === 'SKU-1');
  assert.deepEqual(await failure(service.createOffer(actor, { catalogItemId: sku1.id, productId: product, planVersionIds: [version], ...template })),
    [409, 'procurement_offer_exists']);

  // Manual supplier through the service, validation of inputs, and the over-cap refusal code.
  await assert.rejects(service.createSupplier(actor, { code: 'm1', name: 'M', purchaseMode: 'MANUAL', environment: 'FIXTURE',
    websiteUrl: 'http://insecure.test' }), /Invalid request/);
  await assert.rejects(service.createSupplier(actor, { code: 'm1', name: 'M', purchaseMode: 'MANUAL', environment: 'FIXTURE', connector: 'x' }));
  await assert.rejects(service.createSupplier(actor, { code: 'm1', name: 'M', purchaseMode: 'API', connector: 'manual', environment: 'FIXTURE' }));
  await assert.rejects(service.createSupplier(actor, { code: 'm1', name: 'M', purchaseMode: 'MANUAL', environment: 'FIXTURE', extra: 1 }));
  const m1 = await service.createSupplier(actor, { code: 'm1', name: 'Manual one', purchaseMode: 'MANUAL', environment: 'FIXTURE',
    websiteUrl: 'https://sky-sky-sky.com/#bang-gia' });
  assert.deepEqual(await failure(service.createSupplier(actor, { code: 'm1', name: 'Again', purchaseMode: 'MANUAL', environment: 'FIXTURE' })),
    [409, 'procurement_supplier_code_taken']);
  assert.deepEqual(await failure(service.syncCatalog(actor, m1.id)), [409, 'procurement_manual_supplier']);
  const vnd = await service.saveCatalogItem(actor, m1.id, { category: 'ChatGPT', code: 'PLUS-1M', title: 'ChatGPT Plus 1 tháng',
    unitMinor: '450000', currency: 'VND', minorScale: 0 });
  await owner.query("INSERT INTO source_adapter_policies VALUES ('catalog',$1,'direct',3,$2,true)", [template.realm, publicEndpoint]);
  const offer = await service.createOffer(actor, { catalogItemId: vnd.id, productId: product, planVersionIds: [version], ...template, adapterVersion: 3 });
  const now = new Date().toISOString();
  await service.recordManualPurchase(actor, { offerId: offer.id, quantity: 1, paidMinor: '450000', currency: 'VND', paymentRef: 'FT1', purchasedAt: now });
  // 900,000 VND manual spend in one day passes the 500,000 VND cap: manual purchases are not capped.
  await service.recordManualPurchase(actor, { offerId: offer.id, quantity: 1, paidMinor: '450000', currency: 'VND', paymentRef: 'FT2', purchasedAt: now });
  assert.equal(await value(owner, "SELECT count(*)::int AS result FROM procurement_manual_purchases"), 2);
  const audit = (await owner.query("SELECT action FROM admin_audit_logs WHERE action LIKE 'procurement.%' ORDER BY created_at")).rows.map(r => r.action);
  for (const action of ['procurement.catalog.sync', 'procurement.supplier.create', 'procurement.catalog.save', 'procurement.offer.create',
    'procurement.manual_purchase.record']) assert.ok(audit.includes(action), action);
});
