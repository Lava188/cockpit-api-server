const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { test } = require('node:test');
const { ConfigService } = require('@nestjs/config');
const { database } = require('./helpers.cjs');
const { migrateThrough } = require('./migration-checkpoint.cjs');
const { catalogFixture, publicEndpoint } = require('./fixtures/telegram-catalog.cjs');

test('SePay price settings preserve default checkout before migration and protect append-only revisions', async t => {
  const db = await database({ migrateSchema: false });
  t.after(() => db.close());
  await migrateThrough(t, db.pool, 55);
  const { rows: [actor] } = await db.pool.query(`INSERT INTO admin_users(id,login,password_hash,display_name)
    VALUES(gen_random_uuid(),'price-test','fixture','Price test') RETURNING id`);
  const { rows: [inactive] } = await db.pool.query(`INSERT INTO admin_users(id,login,password_hash,display_name,active)
    VALUES(gen_random_uuid(),'inactive-price-test','fixture','Inactive price test',false) RETURNING id`);
  const { allocatable, allocatedSource, inherited, productId } = await catalogFixture(db.pool, actor.id);
  await db.pool.query(`CREATE ROLE source_admin LOGIN NOINHERIT PASSWORD 'price-test-only';
    CREATE ROLE gateway_runtime NOLOGIN`);
  const grants = await readFile('deploy/source-admin-privileges.sql', 'utf8');
  await db.pool.query(grants);
  const url = new URL(db.url);
  url.username = 'source_admin';
  url.password = 'price-test-only';
  const { AdminDatabase } = await import('../dist/admin/database.js');
  const { SePayCheckoutService } = await import('../dist/sepay/service.js');
  const config = new ConfigService({
    ADMIN_DATABASE_URL: url.href, SEPAY_ENABLED: true,
    SEPAY_WEB_CHECKOUT_ENABLED: true, SEPAY_TELEGRAM_CHECKOUT_ENABLED: true,
    SEPAY_PLAN_VERSION_ID: inherited.version.toUpperCase(), SEPAY_PRICE_VND: '15000',
    SEPAY_SOURCE_REQUESTS_ENABLED: true, SEPAY_CHECKOUT_SECRET: 'a'.repeat(64),
    CUSTOMER_GATEWAY_BASE_URL: 'https://customer.example.test/v1', SEPAY_BANK_ACCOUNT: '0012345678',
    SEPAY_BANK_CODE: 'VCB', SEPAY_BANK_NAME: 'Fixture Bank', SEPAY_ACCOUNT_NAME: 'Fixture Recipient',
  });
  const admin = new AdminDatabase(config);
  try {
    const checkout = () => new SePayCheckoutService(admin, config, {}, { approvedPublicHttps: () => [publicEndpoint] });
    const before = checkout();
    await before.onModuleInit();
    const amounts = async (service, channel) => Object.fromEntries(
      (await service.catalog(channel)).plans.map(plan => [plan.id, plan.amountVnd]));
    assert.deepEqual(await amounts(before, 'web'), { [inherited.version]: '15000' });
    await assert.rejects(before.adminPlanPrices(), { status: 503 });
    await assert.rejects(before.createWeb(allocatable.version, randomUUID()), { status: 404 });

    const { migrate } = await import('../dist/database/migrate.js');
    await migrate(db.pool);
    await db.pool.query(grants);
    await admin.onModuleInit();
    const service = checkout();
    await service.onModuleInit();
    const set = (id, priceVnd, enabled) => service.setPlanPrice(actor.id, id, { priceVnd, enabled });

    await assert.rejects(admin.pool.query('SELECT * FROM public.sepay_plan_prices'), { code: '42501' });
    await assert.rejects(admin.pool.query('SELECT public.sepay_plan_price_set($1,$2,1000,true)', [inactive.id, allocatable.version]), { code: '42501' });
    await assert.rejects(admin.pool.query('SELECT public.sepay_plan_price_set($1,$2,999,true)', [actor.id, allocatable.version]), { code: '22023' });
    await assert.rejects(set(randomUUID(), 1000, true), { status: 404 });
    for (const invalid of [999, 1000.5, '12000', 100000001]) {
      await assert.rejects(set(allocatable.version, invalid, true), { status: 400 });
    }
    await set(allocatable.version, 25000, true);
    for (const channel of ['telegram', 'web']) {
      assert.deepEqual(await amounts(service, channel), { [allocatable.version]: '25000', [inherited.version]: '15000' });
    }
    const requestId = randomUUID();
    const webWaiting = await service.createWeb(allocatable.version, requestId);
    assert.equal(webWaiting.state, 'AWAITING_SOURCE');
    await assert.rejects(service.createWeb(inherited.version, requestId), { status: 409 });
    const buyer = { botId: '1', userId: '2', chatId: '2' };
    const waiting = await service.createTelegram(allocatable.version, buyer);
    assert.equal(waiting.state, 'AWAITING_SOURCE');
    assert.equal(waiting.amountVnd, '25000');
    await set(allocatable.version, 37000, false);
    await set(inherited.version, 19000, false);
    await assert.rejects(service.createTelegram(allocatable.version, buyer), { status: 404 });
    assert.equal((await service.lookupTelegram(waiting.reference, buyer)).amountVnd, '25000');
    assert.deepEqual(await amounts(service, 'web'), {});
    const listing = await service.adminPlanPrices();
    assert.ok(listing.plans.length > 2);
    assert.ok(listing.plans.some(plan => plan.priceVnd === null && plan.enabled === false));
    assert.deepEqual(listing.plans.filter(plan => plan.planVersionId === allocatable.version)
      .map(plan => [plan.priceVnd, plan.enabled]), [[37000, false]]);

    const { rows: [profile] } = await db.pool.query(`
      SELECT source_submit_profile($1,$2,$3,'{}',NULL,NULL,now()+interval '1 day',ARRAY[m.id],
        ARRAY['catalog-upstream'],$4) AS id FROM product_models m WHERE m.product_id=$2`,
    [allocatedSource, productId, [allocatable.version], actor.id]);
    for (const kind of ['IDENTITY', 'INDEPENDENCE', 'PRODUCT_TIER', 'MODEL_MAPPINGS', 'AGENT_CAPABILITY',
      'ALLOWANCE_RESET', 'SOURCE_VALIDITY', 'COMMERCIAL_AUTHORIZATION']) {
      await db.pool.query(`SELECT source_submit_evidence($1,$2,$3,'OWNER_REVIEW',$4,
        now()-interval '2 seconds',now()+interval '3300 seconds',$5)`,
      [allocatedSource, profile.id, kind, createHash('sha256').update(kind).digest('hex'), actor.id]);
    }
    await db.pool.query("SELECT source_review_profile($1,$2,'APPROVED','REVIEWED',$3)", [allocatedSource, profile.id, actor.id]);
    const order = await service.lookupTelegram(waiting.reference, buyer);
    assert.equal(order.state, 'AWAITING_PAYMENT');
    assert.equal(order.amountVnd, '25000');
    assert.equal(new URL(order.qrUrl).searchParams.get('amount'), '25000');

    const { rows: revisions } = await db.pool.query(
      'SELECT price_vnd,enabled,set_by FROM public.sepay_plan_prices WHERE plan_version_id=$1 ORDER BY seq', [allocatable.version]);
    assert.deepEqual(revisions, [{ price_vnd: 25000, enabled: true, set_by: actor.id },
      { price_vnd: 37000, enabled: false, set_by: actor.id }]);
    const { rowCount } = await db.pool.query(
      "SELECT 1 FROM admin_audit_logs WHERE action='sepay.plan_price.set' AND target_id=$1", [allocatable.version]);
    assert.equal(rowCount, 2);
  } finally {
    await admin.onModuleDestroy();
  }
});
