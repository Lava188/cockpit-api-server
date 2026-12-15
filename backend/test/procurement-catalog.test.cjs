// Task 3.8: supplier catalog managed by Admin, offers built from catalog items with priority and price drift,
// daily spend cap and manual purchases linked to Sources imported through the validated path.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { procurementEnvironment, realm } = require('./fixtures/procurement-setup.cjs');

const rejects = (promise, pattern) => assert.rejects(promise, error => pattern.test(error.message));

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
  assert.equal((await call('SELECT procurement_sync_catalog($1,$2,$3,$4) AS result', [actor, api.id, JSON.stringify([listing[0]]), t0])).unavailable, 0);
  assert.equal((await call('SELECT procurement_sync_catalog($1,$2,$3,$4) AS result', [actor, api.id, JSON.stringify([listing[0]]), t2])).unavailable, 1);
  await rejects(call('SELECT procurement_sync_catalog($1,$2,$3,clock_timestamp()) AS result', [actor, api.id,
    JSON.stringify([listing[0], listing[0]])]), /Duplicate/);

  // Manual catalog for the MANUAL supplier, in the fixture realm currency so it can map to the fixture plan.
  const itemA = (await call('SELECT procurement_admin_save_catalog_item($1,$2,$3) AS result', [actor, manual.id,
    { category: 'ChatGPT', code: 'PLUS-A', title: 'Plus A', unitMinor: '1000', currency: 'USD', minorScale: 2 }])).id;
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

  // Priority and price drift on the fixture supplier: a catalog-backed offer with a better priority wins until its
  // catalog price moves; re-approval needs the price the Admin saw.
  const fixtureItem = await value(owner, `INSERT INTO procurement_catalog_items(supplier_id,category,code,title,unit_minor,currency,minor_scale,origin)
    VALUES ($1,'Seats','SKU-2','Seat 2',900,'USD',2,'CONNECTOR_SYNC') RETURNING id AS result`, [env.supplierId]);
  const preferred = (await call('SELECT procurement_admin_create_offer($1,$2) AS result', [actor,
    { catalogItemId: fixtureItem, productId: product, planVersionIds: [version], ...template, priority: 10 }])).id;
  await approve({ offerIds: [env.offer, preferred] });
  assert.equal(await buyerOffer(), preferred);
  await owner.query('UPDATE procurement_catalog_items SET unit_minor=950 WHERE id=$1', [fixtureItem]);
  assert.equal(await value(owner, 'SELECT procurement_offer_drift($1) AS result', [preferred]), 'CATALOG_PRICE_CHANGED');
  assert.equal(await buyerOffer(), env.offer);
  await rejects(call('SELECT procurement_admin_update_offer($1,$2,$3) AS result', [actor, preferred,
    { approveCurrentPrice: true, expectedUnitMinor: '900' }]), /changed again/);
  await call('SELECT procurement_admin_update_offer($1,$2,$3) AS result', [actor, preferred, { approveCurrentPrice: true, expectedUnitMinor: '950' }]);
  assert.equal(await buyerOffer(), preferred);
  await call('SELECT procurement_admin_update_offer($1,$2,$3) AS result', [actor, preferred, { priority: 200 }]);
  assert.equal(await buyerOffer(), env.offer);
  await owner.query('UPDATE procurement_catalog_items SET available=false WHERE id=$1', [fixtureItem]);
  assert.equal(await value(owner, 'SELECT procurement_offer_drift($1) AS result', [preferred]), 'CATALOG_UNAVAILABLE');

  // Daily cap 500,000 VND counts manual purchases in the cap currency; over the cap a reason is required.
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
  const over = await purchase({ paidMinor: '300000', paymentRef: 'FT002' });
  assert.equal(over.ok, false);
  assert.equal(over.reason, 'DAILY_CAP_EXCEEDED');
  assert.equal(over.spend.manualMinor, '300000');
  const forced = await purchase({ paidMinor: '300000', paymentRef: 'FT002', overCapReason: 'Khách nhóm thử cần gấp' });
  assert.equal(forced.ok, true);
  await rejects(purchase({ paidMinor: '1', paymentRef: 'FT003', currency: 'USD' }), /Currency must match/);
  await rejects(purchase({ paidMinor: '1', paymentRef: 'FT004', purchasedAt: at(86400).toISOString() }), /out of range/);
  const spend = (await call('SELECT procurement_catalog_view(50) AS result')).spend;
  assert.equal(spend.manualMinor, '600000');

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
  const link = source => call('SELECT procurement_link_manual_source($1,$2,$3) AS result', [actor, first.id, source]);
  const prefix = 'khotk:' + first.reference + ':';
  const good = await purchasedSource(prefix + '1');
  assert.deepEqual(await link(good), { ordinal: 1, replayed: false });
  assert.deepEqual(await link(good), { ordinal: 1, replayed: true });
  await rejects(link(await purchasedSource('khotk:man-000000000000:1')), /does not match/);
  await rejects(link(await purchasedSource(null, 'MANUAL')), /does not match/);
  await rejects(link(await purchasedSource(prefix + '2')), /already linked/);
  await rejects(call('SELECT procurement_link_manual_source($1,$2,$3) AS result', [actor, forced.id, good]), /another purchase/);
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
  await control({ catalog: [{ code: 'SKU-1', category: 'Seats', title: 'Fixture seat', unitMinor: '1000', currency: 'USD', minorScale: 2 },
    { code: 'SKU-9', category: 'Seats', title: 'Seat 9', unitMinor: '1500', currency: 'USD', minorScale: 2, minQuantity: 2, maxQuantity: 5 }] });
  assert.deepEqual(await service.syncCatalog(actor, env.supplierId), { items: 2, added: 2, priceChanged: 0, unavailable: 0 });
  let view = await service.view({});
  const fixture = view.suppliers.find(s => s.code === 'fixture');
  assert.deepEqual(fixture.items.map(i => [i.code, i.unitMinor, i.minQuantity, i.maxQuantity]), [['SKU-1', '1000', 1, 1000], ['SKU-9', '1500', 2, 5]]);
  assert.ok(fixture.lastSyncAt);
  await control({ catalog: [{ code: 'SKU-1', category: 'Seats\u0007', title: 'x', unitMinor: '1', currency: 'USD', minorScale: 2 }] });
  assert.deepEqual(await failure(service.syncCatalog(actor, env.supplierId)), [503, 'procurement_supplier_catalog_unavailable']);
  await control({ catalogStatus: 500 });
  assert.deepEqual(await failure(service.syncCatalog(actor, env.supplierId)), [503, 'procurement_supplier_catalog_unavailable']);
  await control({ catalogStatus: null, catalog: [{ code: 'SKU-1', category: 'Seats', title: 'Fixture seat', unitMinor: '1200', currency: 'USD', minorScale: 2 }] });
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
  assert.deepEqual(await failure(service.recordManualPurchase(actor, { offerId: offer.id, quantity: 1, paidMinor: '450000', currency: 'VND',
    paymentRef: 'FT2', purchasedAt: now })), [409, 'procurement_daily_cap_exceeded']);
  assert.equal(await value(owner, "SELECT count(*)::int AS result FROM procurement_manual_purchases"), 1);
  const audit = (await owner.query("SELECT action FROM admin_audit_logs WHERE action LIKE 'procurement.%' ORDER BY created_at")).rows.map(r => r.action);
  for (const action of ['procurement.catalog.sync', 'procurement.supplier.create', 'procurement.catalog.save', 'procurement.offer.create',
    'procurement.manual_purchase.record']) assert.ok(audit.includes(action), action);
});
