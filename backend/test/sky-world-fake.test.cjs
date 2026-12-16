const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const { createSkyWorld } = require('./fixtures/sky-world-fake.cjs');

const createInput = { productId: 'key-credit-pool', variantId: '10', quantity: 1, maxCoins: 12.125001 };
const id = name => 'fixture-order-' + name;

async function harness(t, options = {}) {
  const bearer = 'fixture-bearer-' + randomUUID();
  const { SecureTransport } = await import('../dist/procurement/profile/transport/index.js');
  const supplier = createSkyWorld({ ...options, bearer });
  const port = await supplier.listen();
  t.after(() => supplier.close());
  const optIn = process.env.PROCUREMENT_ALLOW_TEST_TRANSPORT;
  process.env.PROCUREMENT_ALLOW_TEST_TRANSPORT = '1';
  let transport;
  try {
    transport = new SecureTransport({ testOnlyLoopbackHttp: true,
      resolver: () => { throw new Error('Unexpected DNS'); },
      connect: () => { throw new Error('Unexpected TLS'); } });
  } finally {
    if (optIn === undefined) delete process.env.PROCUREMENT_ALLOW_TEST_TRANSPORT;
    else process.env.PROCUREMENT_ALLOW_TEST_TRANSPORT = optIn;
  }
  const origin = 'http://127.0.0.1:' + port;
  const target = { baseUrl: origin + '/api/partner', allowedHosts: ['127.0.0.1'],
    connectTimeoutMs: 500, totalTimeoutMs: 1500, maxResponseBytes: 8192 };
  const send = (path, { body, method = body === undefined ? 'GET' : 'POST', query = [], headers = [], key = bearer,
    override = {}, control = false } = {}) => transport.send({ ...target, ...(control ? { baseUrl: origin } : {}), ...override }, {
    operation: body === undefined ? 'lookup' : 'create', path, method, query, headers,
    body: body === undefined ? null : { kind: 'json', value: body },
    auth: { kind: 'bearer', name: 'Authorization', secretRef: 'sky-key' },
  }, key, new AbortController().signal);
  return { send, bearer, create: (name, patch, options) => send('/orders', { ...options,
    body: { ...createInput, requestId: id(name), ...patch } }),
  control: async body => assert.equal((await send('/__control', { body, control: true })).status, 200),
  ledger: async () => (await send('/__ledger', { control: true })).body };
}

test('catalog and stock expose documented selling state, localization and conditional requests', async t => {
  const api = await harness(t);
  const { send, control } = api;
  const catalog = await send('/products', { query: [['lang', 'en']] });
  assert.equal(catalog.headers['x-sky-api-version'], '2026-12-05');
  assert.deepEqual(catalog.body.products.map(item => item.id), ['key-credit-pool', 'fixture-item']);
  assert.equal(catalog.body.products[1].label, 'Fixture item');
  assert.equal(catalog.body.products[0].variants[0].coins, 12.125001);
  const headers = [['If-None-Match', catalog.headers.etag]];
  const cached = await send('/products', { headers, query: [['lang', 'en']] });
  assert.equal(cached.status, 304);
  assert.equal(cached.body, null);
  assert.equal((await send('/products', { headers })).status, 200);
  const stock = await send('/stock');
  assert.equal((await send('/stock', { headers: [['If-None-Match', stock.headers.etag]] })).status, 304);
  assert.deepEqual(stock.body.items[0],
    { productId: 'key-credit-pool', variantId: '10', state: 'selling', maxBuyQuantity: 20, stock: 20 });
  await control({ stock: 0 });
  assert.deepEqual((await send('/stock')).body.items[0],
    { productId: 'key-credit-pool', variantId: '10', state: 'soldOut', maxBuyQuantity: 0, stock: 0 });
  assert.deepEqual((await send('/products')).body.products.map(item => item.id), ['fixture-item']);
  await control({ paused: true });
  assert.equal((await send('/stock')).body.items[1].state, 'paused');
  assert.deepEqual((await send('/products')).body.products, []);
  await control({ paused: false, productId: 'fixture-item', stock: null });
  await control({ paused: false });
  assert.deepEqual((await send('/stock')).body.items[1],
    { productId: 'fixture-item', state: 'selling', maxBuyQuantity: 50, unlimited: true });
  assert.deepEqual((await send('/balance')).body, { accountId: 'acc_fixture', balance: 350.5 });
});

test('order validation, price ceiling, shortfall, stock and pause refuse without debiting', async t => {
  const api = await harness(t);
  const reject = async (patch, status, code) => {
    const response = await api.create('rejected', patch);
    assert.equal(response.status, status);
    assert.equal(response.body.code, code);
    assert.ok(response.body.error);
    return response.body;
  };
  await reject({ requestId: 'short' }, 400, 'invalid_request_id');
  await reject({ requestId: 'fixture-invalid/request' }, 400, 'invalid_request_id');
  for (const quantity of [0, 51, 1.5, '1']) await reject({ quantity }, 400, 'invalid_quantity');
  await reject({ variantId: undefined }, 400, 'variant_required');
  for (const maxCoins of [-1, 0.0000001, '12.14', null]) await reject({ maxCoins }, 400, 'invalid_max_coins');
  await reject({ productId: 'missing' }, 404, 'product_not_found');
  await reject({ variantId: 'missing' }, 404, 'product_not_found');
  await api.control({ price: 13.000001 });
  const price = await reject({}, 409, 'price_changed');
  assert.equal(price.current, 13.000001);
  await api.control({ balance: 2.000001 });
  const shortfall = await reject({ maxCoins: 14 }, 402, 'shortfall');
  assert.deepEqual({ needed: shortfall.needed, have: shortfall.have, short: shortfall.short },
    { needed: 13.000001, have: 2.000001, short: 11 });
  await api.control({ stock: 0 });
  await reject({ maxCoins: 14 }, 409, 'sold_out');
  await api.control({ paused: true });
  await reject({ maxCoins: 14 }, 409, 'sales_paused');
  assert.equal((await api.send('/balance')).body.balance, 2.000001);
  assert.deepEqual((await api.ledger()).orders, []);
});

test('orders deduplicate by identical payload, list by exact ID or requestId, and fulfill POOL and RF', async t => {
  const api = await harness(t, { deliveryDelayMs: 60_000, bulkDiscountBps: 1000 });
  const first = await api.create('first', { quantity: 2, maxCoins: 24.250002 });
  assert.equal(first.status, 201);
  assert.equal(first.body.status, 'processing');
  assert.equal(first.body.coinsSpent, 21.825002);
  assert.equal(Object.hasOwn(first.body, 'refundedCoins'), false);
  const duplicate = await api.create('first', { quantity: 2, maxCoins: 24.250002 });
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.body.id, first.body.id);
  const conflict = await api.create('first', { quantity: 1 });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.code, 'request_id_conflict');
  assert.equal((await api.send('/balance')).body.balance, 328.674998);

  const second = await api.create('cancelled');
  await api.control({ cancel: second.body.id });
  await api.control({ deliver: first.body.id });
  const order = async (orderId) => (await api.send('/orders/' + orderId)).body;
  assert.deepEqual((await order(second.body.id)).refundedCoins, 12.125001);
  assert.equal((await order(second.body.id)).status, 'cancelled');
  assert.equal((await order('missing')).code, 'order_not_found');
  const delivered = await order(first.body.id);
  assert.equal(delivered.status, 'delivered');
  assert.equal(Object.hasOwn(delivered, 'refundedCoins'), false);
  assert.deepEqual(delivered.files, []);
  const pool = (await api.send('/pool-keys')).body;
  assert.equal(pool.keys[0].id, delivered.id);
  assert.equal(pool.keys[0].key, delivered.content.split('\n')[0]);
  assert.equal(pool.keys[0].dollars, 10);
  assert.equal(pool.keys[0].quotaUsed, 0);
  assert.equal(pool.keys[0].status, 'active');
  assert.ok(pool.keys[0].expiresAt > pool.now);
  await api.control({ rf: true });
  const refunded = await api.create('refunded');
  await api.control({ deliver: refunded.body.id });
  const rf = await order(refunded.body.id);
  assert.equal(rf.content, 'RF');
  assert.equal(rf.refundedCoins, 12.125001);
  assert.equal((await api.send('/balance')).body.balance, 328.674998);
  assert.equal((await api.send('/pool-keys')).body.keys.length, 1);

  const list = async query => (await api.send('/orders', { query })).body;
  for (const query of [delivered.id, delivered.requestId]) {
    assert.deepEqual((await list([['query', query]])).orders.map(row => row.id), [delivered.id]);
  }
  assert.equal((await list([['query', delivered.requestId.slice(0, -1)]])).total, 0);
  assert.deepEqual((await list([['status', 'cancelled']])).orders.map(row => row.id), [second.body.id]);
  const page = await list([['page', '2'], ['pageSize', '1']]);
  assert.equal(page.total, 3);
  assert.equal(page.page, 2);
  assert.equal(page.pageSize, 1);
  assert.equal(page.orders[0].id, second.body.id);
});

test('watch cursors report balance, new orders and delivery changes', async t => {
  const api = await harness(t, { deliveryDelayMs: 60_000 });
  const watch = async since => (await api.send('/watch', { query: since ? [['since', since], ['wait', '1']] : [] })).body;
  const initial = await watch();
  assert.equal(initial.balance, 350.5);
  assert.deepEqual(initial.changed, ['products', 'balance', 'orders', 'api']);
  assert.equal(initial.stockFull, true);
  assert.deepEqual((await watch(initial.cursor)).changed, []);
  const created = await api.create('watched');
  const buying = await watch(initial.cursor);
  assert.deepEqual(buying.changed, ['products', 'balance', 'orders']);
  assert.deepEqual(buying.orders, [{ id: created.body.id, status: 'processing' }]);
  await api.control({ deliver: created.body.id });
  const delivered = await watch(buying.cursor);
  assert.deepEqual(delivered.changed, ['orders']);
  assert.deepEqual(delivered.orders, [{ id: created.body.id, status: 'delivered' }]);
  await api.control({ balance: 1, deliveryDelayMs: 25 });
  assert.equal((await watch(delivered.cursor)).balance, 1);
  await api.control({ balance: 200 });
  const timed = await api.create('timed');
  assert.equal(timed.body.status, 'processing');
  await delay(35);
  assert.equal((await api.send('/orders/' + timed.body.id)).body.status, 'delivered');
});

test('rejects non-partner paths, extra parameters and bad keys while logging redacted request metadata', async t => {
  const api = await harness(t, { badKeyLimit: 2 });
  for (const [path, options] of [
    ['/unknown', {}], ['/deposits', { body: {} }], ['/balance', { method: 'POST' }],
    ['/stock', { query: [['extra', 'no']] }], ['/products', { query: [['extra', 'no']] }],
    ['/orders', { body: createInput, query: [['extra', 'no']] }], ['/watch', { query: [['extra', 'no']] }],
  ]) {
    const result = await api.send(path, options);
    assert.equal(result.status, 404);
    assert.equal(result.body.code, 'unknown_endpoint');
  }
  assert.equal((await api.send('/products', { query: [['lang', 'unknown']] })).body.code, 'invalid_query');
  const key = 'bad-fixture-' + randomUUID();
  for (const expected of [401, 401, 429]) {
    const result = await api.send('/balance', { key });
    assert.equal(result.status, expected);
    assert.equal(result.body.code, expected === 401 ? 'invalid_key' : 'too_many_bad_keys');
    if (expected === 429) assert.equal(result.retryAfterSeconds, 2);
  }
  assert.equal((await api.send('/balance')).status, 200);
  await api.create('recorded');
  const snapshot = await api.ledger();
  assert.ok(snapshot.ledger.some(entry => entry.method === 'POST' && entry.path === '/api/partner/orders' &&
    entry.requestId === id('recorded')));
  const serialized = JSON.stringify(snapshot);
  assert.ok(!serialized.includes(api.bearer));
  assert.ok(!serialized.includes(key));
});

test('one-shot fault injection distinguishes pre-create from post-debit failures', async t => {
  const api = await harness(t);
  const lookup = async name => (await api.send('/orders', { query: [['query', id(name)]] })).body;
  await api.control({ failure: 'before' });
  assert.equal((await api.create('before')).body.code, 'source_unavailable');
  assert.equal((await lookup('before')).total, 0);
  assert.equal((await api.send('/balance')).body.balance, 350.5);

  await api.control({ failure: 'after' });
  const after = await api.create('after');
  assert.equal(after.status, 503);
  assert.equal(after.body.code, 'purchase_unconfirmed');
  assert.equal((await lookup('after')).total, 1);
  assert.equal((await api.create('after')).status, 200);
  await api.control({ failure: 'after', afterFailure: 504 });
  assert.equal((await api.create('gateway-timeout')).status, 504);
  assert.equal((await lookup('gateway-timeout')).total, 1);
  await api.control({ failure: 'after', afterFailure: 'drop' });
  await assert.rejects(api.create('drop'), { kind: 'CONNECT', sent: true });
  assert.equal((await lookup('drop')).total, 1);
  assert.equal((await api.send('/balance')).body.balance, 314.124997);

  for (const [mode, kind] of [['hang', 'TIMEOUT'], ['oversize', 'TOO_LARGE'], ['malformed', 'MALFORMED'], ['redirect', 'REDIRECT']]) {
    await api.control({ failure: mode });
    await assert.rejects(api.create(mode, {}, { override: { totalTimeoutMs: 100 } }), { kind, sent: true });
    assert.equal((await lookup(mode)).total, 0);
  }
  await api.control({ failure: 'unknownStatus' });
  assert.equal((await api.create('unknown')).body.status, 'fixture_unknown');
  assert.equal((await lookup('unknown')).orders[0].status, 'delivered');
  assert.equal((await api.create('recovered')).status, 201);
  const { ledger } = await api.ledger();
  assert.equal(ledger.filter(row => row.requestId === id('redirect')).length, 1);
});
