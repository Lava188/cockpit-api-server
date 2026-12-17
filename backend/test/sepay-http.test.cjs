const assert = require('node:assert/strict');
const { createHash, createHmac, randomBytes, randomUUID } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const { test } = require('node:test');
const { gzipSync } = require('node:zlib');
const { Pool } = require('pg');
const { database } = require('./helpers.cjs');
const { catalogFixture, publicEndpoint } = require('./fixtures/telegram-catalog.cjs');

const gatewayUrl = 'https://gateway.example.test/v1';
const bankAccount = '0012345678';
const amount = 129000;
const webhookPath = '/payments/sepay/webhook';
const reviewPath = '/admin/sepay/review';
const login = 'sepay-http@example.test';
const unmatchedReference = 'SE10000000000000000000';

async function reviewedPlan(pool, actor) {
  const { inherited, inheritedSource, productId } = await catalogFixture(pool, actor);
  // The stock fixture's original evidence horizon is shorter than a SePay hold plus this term.
  const iso = seconds => new Date(Date.now() + seconds * 1000);
  const { rows: [profile] } = await pool.query(`
    SELECT source_submit_profile($1,$2,$3,'{}',NULL,NULL,$4,'{}','{}',$5) AS id
  `, [inheritedSource, productId, [inherited.version], iso(120000), actor]);
  const evidence = ['IDENTITY', 'INDEPENDENCE', 'PRODUCT_TIER', 'RESPONSES_PROTOCOL',
    'AGENT_CAPABILITY', 'ALLOWANCE_RESET', 'SOURCE_VALIDITY', 'COMMERCIAL_AUTHORIZATION'];
  for (const kind of evidence) {
    await pool.query("SELECT source_submit_evidence($1,$2,$3,'OWNER_REVIEW',$4,$5,$6,$7)",
      [inheritedSource, profile.id, kind, createHash('sha256').update(kind).digest('hex'), iso(-2), iso(3300), actor]);
  }
  await pool.query("SELECT source_review_profile($1,$2,'APPROVED','REVIEWED',$3)", [inheritedSource, profile.id, actor]);
  return inherited.version;
}

test('SePay HTTP uses signed raw bytes and protects customer and admin routes', { timeout: 90000 }, async t => {
  const db = await database({ migrateSchema: false, isolatedEnvironment: true });
  const pools = [];
  const previous = new Map();
  let app;
  t.after(async () => {
    try {
      await app?.close();
    } finally {
      try { await Promise.all(pools.map(pool => pool.end())); }
      finally {
        for (const [key, value] of previous) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
        await db.close();
      }
    }
  });
  function env(values) {
    for (const [key, value] of Object.entries(values)) {
      if (!previous.has(key)) previous.set(key, process.env[key]);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  const runtimeUrls = {};
  for (const role of ['gateway_runtime', 'source_admin']) {
    const password = randomBytes(24).toString('hex');
    await db.pool.query(`CREATE ROLE ${role} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${password}'`);
    const url = new URL(db.url);
    url.username = role;
    url.password = password;
    runtimeUrls[role] = url.href;
  }
  const { migrate } = await import('../dist/database/migrate.js');
  await migrate(db.pool);
  for (const file of ['least-privilege.sql', 'source-admin-privileges.sql']) {
    await db.pool.query(await readFile(join(__dirname, '../deploy', file), 'utf8'));
  }
  const gateway = new Pool({ connectionString: runtimeUrls.gateway_runtime });
  const admin = new Pool({ connectionString: runtimeUrls.source_admin });
  pools.push(gateway, admin);
  await assert.rejects(gateway.query("SELECT public.sepay_checkout('catalog','{}')"), { code: '42501' });
  await assert.rejects(admin.query('SELECT * FROM public.sepay_transfers'), { code: '42501' });

  const password = randomBytes(24).toString('hex');
  const secret = randomBytes(32).toString('hex');
  const { bootstrapAdmin } = await import('../dist/admin/auth.js');
  const { id: actor } = await bootstrapAdmin(db.pool, login, password);
  env({
    NODE_ENV: 'test', DATABASE_URL: runtimeUrls.gateway_runtime, ADMIN_DATABASE_URL: runtimeUrls.source_admin,
    DATABASE_DIRECT_URL: db.url, SOURCE_ADMIN_DATABASE_URL: undefined, API_KEY_HASH_SECRET: randomBytes(32).toString('hex'),
    SOURCE_ENCRYPTION_KEYS: JSON.stringify({ fixture: randomBytes(32).toString('hex') }),
    SOURCE_ENCRYPTION_VERSION: 'fixture', SOURCE_FINGERPRINT_KEY: randomBytes(32).toString('hex'),
    SOURCE_PUBLIC_ORIGINS: undefined, SOURCE_PUBLIC_BASE_URLS: JSON.stringify([publicEndpoint]), SOURCE_INTERNAL_ENDPOINTS: '[]',
    UPSTREAM_BASE_URL: undefined, UPSTREAM_API_KEY: undefined, CUSTOMER_GATEWAY_BASE_URL: gatewayUrl,
    GATEWAY_EXECUTION_MODE: 'commercial', TELEGRAM_BOT_ENABLED: 'false', TELEGRAM_BOT_ENVIRONMENT: 'test',
    TELEGRAM_TEST_PAYMENTS_ENABLED: 'false', TELEGRAM_CONTROLLED_LIVE_ENABLED: 'false', TELEGRAM_ROLLOUT_ENABLED: 'false',
    SEPAY_ALERT_CHAT_ID: undefined, SEPAY_SUB_ACCOUNT: undefined, SEPAY_ENABLED: 'true', SEPAY_WEB_CHECKOUT_ENABLED: 'true',
    SEPAY_TELEGRAM_CHECKOUT_ENABLED: 'false', SEPAY_SOURCE_REQUESTS_ENABLED: 'true', SEPAY_WEBHOOK_SECRET: secret, SEPAY_CHECKOUT_SECRET: randomBytes(32).toString('hex'),
    SEPAY_WEBHOOK_GATEWAY: 'Vietcombank', SEPAY_BANK_CODE: 'VCB', SEPAY_BANK_ACCOUNT: bankAccount,
    SEPAY_BANK_NAME: 'Fixture Bank', SEPAY_ACCOUNT_NAME: 'Fixture Recipient', SEPAY_PRICE_VND: String(amount),
  });
  const planId = await reviewedPlan(db.pool, actor);
  env({ SEPAY_PLAN_VERSION_ID: planId });
  const { createApp } = await import('../dist/application.js');
  const { SePayCheckoutService } = await import('../dist/sepay/service.js');
  app = await createApp({ shutdownHooks: false });
  await app.listen(0, '127.0.0.1');
  assert.equal(app.get(SePayCheckoutService).enabled, true);
  const origin = await app.getUrl();
  async function request(path, expected, { method = 'GET', body, token, headers } = {}) {
    const response = await fetch(origin + path, {
      method, body, signal: AbortSignal.timeout(10000),
      headers: { connection: 'close', ...(body !== undefined && { 'content-type': 'application/json' }),
        ...(token && { authorization: `Bearer ${token}` }), ...headers },
    });
    assert.equal(response.status, expected, method + ' ' + path);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return response.json();
  }

  const catalog = await request('/shop/api/catalog', 200);
  assert.deepEqual(catalog.plans.map(plan => [plan.id, plan.amountVnd]), [[planId, String(amount)]]);
  assert.equal(catalog.plans[0].requestFirst, true);
  const storefront = await fetch(origin + '/shop');
  assert.equal(storefront.status, 200);
  assert.match(storefront.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(await storefront.text(), /Shop TNS/);
  const checkoutPayload = JSON.stringify({ planId, requestId: randomUUID() });
  const order = await request('/shop/api/orders', 201, {
    method: 'POST', body: checkoutPayload,
  });
  assert.deepEqual(await request('/shop/api/orders', 201, { method: 'POST', body: checkoutPayload }), order);
  assert.match(order.reference, /^SE[A-F0-9]{20}$/);
  assert.equal(order.state, 'AWAITING_PAYMENT');
  assert.equal(order.amountVnd, String(amount));
  assert.equal(order.accountNumber, bankAccount);
  assert.equal(new URL(order.qrUrl).searchParams.get('des'), order.reference);
  assert.equal(order.key, undefined);
  assert.equal((await db.pool.query('SELECT count(*)::int AS count FROM public.clients')).rows[0].count, 0);
  const statusPath = `/shop/api/orders/${order.reference}`;
  await request(statusPath, 401);
  await request(statusPath, 404, { token: randomBytes(32).toString('base64url') });
  const status = await request(statusPath, 200, { token: order.webToken });
  const { webToken, ...publicOrder } = order;
  assert.deepEqual(status, publicOrder);

  await request(reviewPath, 401);
  await request(reviewPath, 401, { token: webToken });
  await request(`/admin/sepay/orders/${order.reference}/retry`, 401, { method: 'POST', body: '{}' });
  const session = await request('/admin/auth/login', 201, { method: 'POST', body: JSON.stringify({ login, password }) });
  assert.match(session.token, /^adm_/);
  const waiting = await request('/shop/api/orders', 201, {
    method: 'POST', body: JSON.stringify({ planId, requestId: randomUUID() }),
  });
  assert.equal(waiting.state, 'AWAITING_SOURCE');
  for (const field of ['qrUrl', 'bankName', 'accountNumber', 'accountName', 'gatewayUrl', 'key']) {
    assert.equal(Object.hasOwn(waiting, field), false);
  }
  const pendingPath = `/shop/api/orders/${waiting.reference}`;
  await request(pendingPath, 404, { token: webToken });
  assert.equal((await request(pendingPath, 200, { token: waiting.webToken })).state, 'AWAITING_SOURCE');
  const queue = (await request(reviewPath, 200, { token: session.token })).sourceRequests;
  assert.deepEqual(queue.rows.map(row => row.reference), [waiting.reference]);
  assert.equal(Object.hasOwn(queue.rows[0], 'owner'), false);

  const pricesPath = '/admin/sepay/plan-prices';
  await request(pricesPath, 401);
  const { plans: prices } = await request(pricesPath, 200, { token: session.token });
  assert.equal(prices.find(plan => plan.planVersionId === planId).priceVnd, amount);
  await request(`${pricesPath}/${planId}`, 200, { method: 'POST', token: session.token,
    body: JSON.stringify({ priceVnd: amount + 1000, enabled: true }) });
  assert.equal((await request('/shop/api/catalog', 200)).plans[0].amountVnd, String(amount + 1000));
  assert.equal((await request(statusPath, 200, { token: webToken })).amountVnd, String(amount));
  await request(`${pricesPath}/${planId}`, 200, { method: 'POST', token: session.token,
    body: JSON.stringify({ priceVnd: amount + 1000, enabled: false }) });
  assert.deepEqual(await request('/shop/api/catalog', 200), { plans: [] });
  assert.deepEqual(await request('/shop/api/orders', 201, { method: 'POST', body: checkoutPayload }), order);
  await request('/shop/api/orders', 404, { method: 'POST', body: JSON.stringify({ planId, requestId: randomUUID() }) });

  const transactionDate = new Date(Date.now() + 7 * 3600_000 - 1000).toISOString().slice(0, 19).replace('T', ' ');
  const payload = { id: 7042, gateway: 'Vietcombank', accountNumber: bankAccount, code: unmatchedReference,
    transferType: 'in', transferAmount: amount, transactionDate, referenceCode: 'Fixture-7042',
    content: 'Nội dung thử nghiệm' };
  const raw = Buffer.from(JSON.stringify(payload, null, 2) + '\n');
  const now = Math.floor(Date.now() / 1000);
  function signed(body, seconds = now) {
    const timestamp = String(seconds);
    return { 'x-sepay-timestamp': timestamp,
      'x-sepay-signature': 'sha256=' + createHmac('sha256', secret).update(timestamp + '.').update(body).digest('hex') };
  }
  const post = (expected, body, headers) => request(webhookPath, expected, { method: 'POST', body, headers });
  const signature = signed(raw);
  await post(401, raw);
  await post(401, Buffer.from(JSON.stringify(payload)), signature);
  await post(401, raw, signed(raw, now - 301));
  await post(401, raw, { ...signature, 'content-type': 'text/plain' });
  const malformed = Buffer.from('{');
  await post(400, malformed, signed(malformed));
  await post(413, Buffer.alloc(16385, 32), signature);
  await post(415, gzipSync(raw), { ...signature, 'content-encoding': 'gzip' });
  const transfers = async () => (await db.pool.query('SELECT transaction_id, code, amount_vnd::text FROM public.sepay_transfers')).rows;
  assert.deepEqual(await transfers(), []);

  for (let attempt = 0; attempt < 2; attempt++) {
    assert.deepEqual(await post(200, raw, signature), { success: true });
  }
  assert.deepEqual(await transfers(), [{ transaction_id: String(payload.id), code: unmatchedReference, amount_vnd: String(amount) }]);
  const review = await request(reviewPath, 200, { token: session.token });
  assert.ok(review.transfers.some(transfer => transfer.transactionId === String(payload.id)));
  const refundIdentity = { account: bankAccount, transactionId: String(payload.id) };
  const operate = (action, body, expected = 200) => request(`/admin/sepay/transfers/${action}`, expected, {
    method: 'POST', body: JSON.stringify(body), token: session.token,
  });
  const claim = await operate('refund-claim', refundIdentity);
  assert.equal(claim.claimed, true);
  await operate('refund-claim', refundIdentity, 409);
  // The operator enters each payout's amount; a missing, malformed or excessive amount is refused.
  await operate('refund-confirm', { ...refundIdentity, providerReference: 'refund-fixture-7042' }, 400);
  await operate('refund-confirm', { ...refundIdentity, providerReference: 'refund-fixture-7042', refundedVnd: '12900.0' }, 400);
  await operate('refund-confirm', { ...refundIdentity, providerReference: 'refund-fixture-7042', refundedVnd: String(amount + 1) }, 409);
  await operate('refund-handover', refundIdentity, 400);
  await operate('refund-handover', { ...refundIdentity, expectedClaimedAt: claim.refundClaimedAt }, 409);
  await request(reviewPath + '?refundedOffset=-1', 400, { token: session.token });
  await request(reviewPath + '?refundSearch=' + 'x'.repeat(129), 400, { token: session.token });
  await operate('refund-confirm', { ...refundIdentity, providerReference: 'refund-fixture-7042', refundedVnd: '129,000' }, 400);
  await operate('refund-confirm', { ...refundIdentity, providerReference: 'refund-fixture-7042', refundedVnd: String(amount), expectedRevision: -1 }, 400);
  await operate('refund-confirm', { ...refundIdentity, providerReference: 'refund-fixture-7042', refundedVnd: String(amount), expectedRevision: '1' }, 400);
  await operate('refund-confirm', { ...refundIdentity, providerReference: 'refund-fixture-7042', refundedVnd: String(amount), expectedRevision: 2147483648 }, 400);
  await request('/admin/sepay/payouts?account=' + bankAccount, 400, { token: session.token });
  assert.deepEqual(await request('/admin/sepay/payouts?account=' + bankAccount + '&reference=refund-none', 200, { token: session.token }),
    { status: 'not_found' });
  await operate('conflict-ack', refundIdentity, 400);
  const refunded = await operate('refund-confirm', { ...refundIdentity, providerReference: 'refund-fixture-7042', refundedVnd: String(amount) });
  assert.equal(refunded.status, 'refunded');

  // SePay bank timestamps have second precision. Wait for a full second after checkout.
  await new Promise(resolve => setTimeout(resolve, 1100));
  const correct = { ...payload, id: 7043, code: order.reference, referenceCode: 'Fixture-7043',
    transactionDate: new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 19).replace('T', ' ') };
  const correctRaw = Buffer.from(JSON.stringify(correct, null, 2));
  await Promise.all([
    post(200, correctRaw, signed(correctRaw)),
    post(200, correctRaw, signed(correctRaw)),
  ]);
  await admin.query("SELECT public.sepay_checkout('due', '{\"limit\":16}'::jsonb)");
  const deadline = Date.now() + 8000;
  let delivered;
  do {
    delivered = await request(statusPath, 200, { token: webToken });
    if (delivered.state === 'FULFILLED') break;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  assert.equal(delivered.state, 'FULFILLED');
  assert.equal(delivered.gatewayUrl, gatewayUrl);
  assert.match(delivered.key, /^gw_[A-Za-z0-9_-]{43}$/);
  const { ApiKeysRepository } = await import('../dist/api-keys/api-keys.module.js');
  const access = await app.get(ApiKeysRepository).authenticate(delivered.key);
  assert.ok(access);
  const repeated = await request(statusPath, 200, { token: webToken });
  assert.equal(repeated.key, delivered.key);
  const { rows } = await db.pool.query(`
    SELECT f.id
    FROM public.commerce_fulfillments f JOIN public.sepay_orders s ON s.order_id=f.order_id
    WHERE s.reference=$1`, [order.reference]);
  assert.equal(rows.length, 1);
  const candidate = await db.pool.query(`SELECT mapped_model,valid_until
    FROM public.subscription_execution_candidate_scoped($1,$2,$3,$4,$5,'commercial')`,
  [access.clientId, access.apiKeyId, rows[0].id, 'catalog-upstream', [publicEndpoint]]);
  assert.equal(candidate.rows[0]?.mapped_model, 'catalog-upstream');
  assert.ok(candidate.rows[0].valid_until > new Date());
});
