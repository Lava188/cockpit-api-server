const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const skyDocument = require('../profiles/sky-world.json');
const panelDocument = require('./fixtures/profiles/panel-form.json');
const nestedDocument = require('./fixtures/profiles/nested-json.json');

let engine, sky, panel, nested;
test.before(async () => {
  engine = await import('../dist/procurement/profile/engine/index.js');
  [sky, panel, nested] = [skyDocument, panelDocument, nestedDocument].map(document => {
    const result = engine.validateProfile(document);
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    return result.profile;
  });
});

const now = new Date('2026-11-05T04:00:00.000Z');
const reference = 'shop-order-A7K3QZ9P-1';
const orderId = 'buy_4f1c2a9e0b7d3c5a6e8f9012';
const createInputs = { reference, sku: 'gpt-plus:1m', quantity: 1, maxTotalMinor: 120000000n };
const order = { id: orderId, requestId: reference, status: 'delivered', productId: 'gpt-plus', variantId: '1m',
  label: 'ChatGPT Plus · 1 tháng', quantity: 1, coinsSpent: 120, balance: 230.5, content: '[REDACTED]',
  createdAt: 1793850000, deliveredAt: 1793850030 };
const transport = (status, body) => ({
  status, body, bytes: Buffer.byteLength(JSON.stringify(body)), headers: {}, retryAfterSeconds: null,
});
const map = (profile, operation, status, body, inputs) =>
  engine.mapResponse(profile, operation, transport(status, body), { now, inputs });

test('schema reports independent errors as Vietnamese JSON-pointer diagnostics', () => {
  const document = structuredClone(skyDocument);
  document['unknown~/key'] = 1;
  document.transport.baseUrl = 'http://sky-sky-sky.com';
  document.money.minorScale = 9;
  document.operations.create.request.body.extra = true;
  document.operations.balance.mapping.availableMinor.value.path = '$..balance';
  document.operations.balance.mapping.availableMinor.value.extra = 'unexpected';
  const result = engine.validateProfile(document);
  assert.equal(result.ok, false);
  const errors = new Map(result.errors.map(error => [error.path, error]));
  for (const path of ['/unknown~0~1key', '/transport/baseUrl', '/money/minorScale',
    '/operations/create/request/body/extra', '/operations/balance/mapping/availableMinor/value/path',
    '/operations/balance/mapping/availableMinor/value/extra']) {
    assert.match(errors.get(path).message, /[^\x00-\x7F]/u);
  }
  assert.equal(errors.get('/unknown~0~1key').code, 'UNKNOWN_FIELD');
});

test('transport rejects foreign hosts, ports, credentials, path escapes, query and fragment', () => {
  for (const baseUrl of ['https://another.example/api', 'https://sky-sky-sky.com:444/api',
    'https://user@sky-sky-sky.com/api', 'https://sky-sky-sky.com/a/../api', 'https://sky-sky-sky.com/api?',
    'https://sky-sky-sky.com/api#', 'https://127.0.0.1/api']) {
    const document = structuredClone(skyDocument);
    document.transport.baseUrl = baseUrl;
    const result = engine.validateProfile(document);
    assert.equal(result.ok, false, baseUrl);
    assert.ok(result.errors.some(({ path }) => path === '/transport/baseUrl'));
  }
  const document = structuredClone(skyDocument);
  document.transport.baseUrl = 'https://sky-sky-sky.com:443/api/partner';
  assert.equal(engine.validateProfile(document).ok, true);
  document.transport.totalTimeoutMs = 30001;
  document.transport.maxResponseBytes = 1048577;
  const result = engine.validateProfile(document);
  assert.ok(result.errors.some(({ path }) => path === '/transport/totalTimeoutMs'));
  assert.ok(result.errors.some(({ path }) => path === '/transport/maxResponseBytes'));
});

test('schema bounds size, strings and depth and rejects non-JSON input', () => {
  const document = structuredClone(skyDocument);
  document.extras = Array(20).fill('x'.repeat(4000));
  assert.ok(engine.validateProfile(document).errors.some(({ code }) => code === 'SIZE_LIMIT'));
  delete document.extras;
  document.name = 'x'.repeat(4097);
  assert.ok(engine.validateProfile(document).errors.some(({ code }) => code === 'STRING_LIMIT'));
  document.name = 'x';
  document.deep = Array.from({ length: 34 }).reduce(value => [value], 'end');
  assert.ok(engine.validateProfile(document).errors.some(({ code }) => code === 'DEPTH_LIMIT'));
  let accessed = false;
  Object.defineProperty(document, 'getter', { enumerable: true, get() { accessed = true; } });
  assert.ok(engine.validateProfile(document).errors.some(({ code }) => code === 'INVALID_JSON'));
  assert.equal(accessed, false);
});

test('canonical digest sorts recursive keys lexically, preserves array order and snapshots the profile', () => {
  const a = { z: [1e-7, { 2: 'two', 10: 'ten', b: true, a: null }], a: -0 };
  const b = { a: 0, z: [0.0000001, { a: null, b: true, 10: 'ten', 2: 'two' }] };
  assert.equal(engine.canonicalDigest(a), engine.canonicalDigest(b));
  const serialized = '{"a":0,"z":[1e-7,{"10":"ten","2":"two","a":null,"b":true}]}';
  assert.equal(engine.canonicalDigest(a), createHash('sha256').update(serialized).digest('hex'));
  assert.notEqual(engine.canonicalDigest(a), engine.canonicalDigest({ ...a, z: [...a.z].reverse() }));
  const document = structuredClone(skyDocument);
  const result = engine.validateProfile(document);
  document.operations.balance.request.path = '/different';
  assert.equal(engine.renderRequest(result.profile, 'balance', {}).path, '/balance');
  assert.notEqual(result.digest, engine.canonicalDigest(document));
});

test('capabilities distinguish ceiling, native, and manual-only profiles', () => {
  const capabilities = [skyDocument, panelDocument, nestedDocument].map(document => engine.validateProfile(document).capabilities);
  assert.deepEqual(capabilities.map(({ quote, create, lookup, currency }) => ({ quote, create, lookup, currency })), [
    { quote: 'CATALOG_CEILING', create: true, lookup: 'REFERENCE', currency: 'COIN' },
    { quote: null, create: false, lookup: 'ORDER_ID', currency: 'VND' },
    { quote: 'NATIVE', create: true, lookup: 'REFERENCE', currency: 'CRED' },
  ]);
  for (const remove of [
    document => { delete document.operations.lookup; },
    document => { document.operations.create.outcomes.pop(); },
    document => { delete document.operations.create.request.body.fields.maxCoins; },
  ]) {
    const document = structuredClone(skyDocument);
    remove(document);
    assert.equal(engine.validateProfile(document).capabilities.create, false);
  }
  assert.throws(() => engine.renderRequest(panel, 'create', { reference, sku: 'x', quantity: 1 }));
});

test('profile v1 rejects non-GET methods on every read endpoint', () => {
  const cases = ['catalog', 'balance', 'deliveries', 'verify'].map(name => [skyDocument, [name]]);
  cases.push([skyDocument, ['lookup', 'ORDER_ID']], [skyDocument, ['lookup', 'REFERENCE']], [nestedDocument, ['quote']]);
  for (const [document, route] of cases) {
    const copy = structuredClone(document);
    route.reduce((operations, key) => operations[key], copy.operations).request.method = 'POST';
    const result = engine.validateProfile(copy);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some(error => error.code === 'READ_METHOD_NOT_GET'
      && error.path === '/operations/' + route.join('/') + '/request/method'));
  }
});

test('requests select one lookup route, keep query pairs unencoded for transport, and encode path segments', () => {
  assert.deepEqual(engine.renderRequest(sky, 'catalog', { etag: '"previous"' }).headers, [['If-None-Match', '"previous"']]);
  assert.equal(engine.renderRequest(sky, 'lookup', { orderId: 'one?é#' }).path, '/orders/one%3F%C3%A9%23');
  for (const orderId of ['..', '../secret', '%2f', '%252f', 'foo\\bar']) {
    assert.throws(() => engine.renderRequest(sky, 'lookup', { orderId }));
  }
  assert.equal(engine.renderRequest(sky, 'lookup', { orderId, reference }).path, '/orders/' + orderId);
  assert.throws(() => engine.renderRequest(sky, 'catalog', { lang: 'en' }));
  assert.throws(() => engine.renderRequest(sky, 'catalog', { etag: 'evil\r\nHeader: value' }));
  const lookup = engine.renderRequest(sky, 'lookup', { reference: 'literal&query=a+b/%2f' });
  assert.deepEqual(lookup.query, [['page', '1'], ['pageSize', '50'], ['query', 'literal&query=a+b/%2f']]);
});

test('Sky request reverses the flattened SKU and binds the exact ceiling', () => {
  const request = engine.renderRequest(sky, 'create', createInputs);
  assert.deepEqual(request.body, { kind: 'json', value: {
    productId: 'gpt-plus', variantId: '1m', quantity: 1, requestId: reference, maxCoins: 120,
  } });
  assert.equal(request.auth.kind, 'bearer');
  assert.deepEqual(engine.renderRequest(sky, 'create', { ...createInputs, sku: 'pool', maxTotalMinor: 1n }).body.value,
    { productId: 'pool', quantity: 1, requestId: reference, maxCoins: 0.000001 });
  assert.throws(() => engine.renderRequest(sky, 'create', { ...createInputs, sku: 'pool:v:w' }));
  assert.throws(() => engine.renderRequest(sky, 'create', { ...createInputs, maxTotalMinor: 90071992547409911n }));
});

test('money is exact at scale 6 and malformed JSON numbers fail closed', () => {
  for (const [balance, minor] of [[350.5, 350500000n], [0.3, 300000n], [0.123456, 123456n],
    [0.000001, 1n], [123456789.123456, 123456789123456n], [0, 0n]]) {
    const result = map(sky, 'balance', 200, { accountId: 'acc_ACCOUNT_ID', balance });
    assert.equal(result.kind, 'success', result.reason);
    assert.equal(result.value.availableMinor, minor);
    assert.deepEqual(result.value.reflectedReferences, []);
  }
  for (const balance of [0.1 + 0.2, 0.0000001, 0.1234567, 1234567890.123456, -1, -0, NaN, Infinity, '1.0', null, undefined]) {
    assert.deepEqual(map(sky, 'balance', 200, { balance }),
      { kind: 'readFailure', reason: 'MALFORMED_RESPONSE', retryable: false });
  }
});

test('Sky normalizes only omitted refunds on healthy order shapes', () => {
  for (const status of ['delivered', 'processing', 'cancelled']) {
    const result = map(sky, 'create', 201, { ...order, status, refundedCoins: status === 'cancelled' ? 120 : 1.25 }, createInputs);
    assert.deepEqual(result, { kind: 'success', operation: 'create', deliverySuppressed: false, value: {
      found: true, orderId, status: { delivered: 'DELIVERED', processing: 'PENDING', cancelled: 'REJECTED' }[status],
      chargedMinor: status === 'cancelled' ? 0n : 118750000n,
    } });
  }
  for (const status of ['delivered', 'processing']) {
    const body = { ...order, status };
    assert.equal(map(sky, 'create', 200, body, createInputs).value.chargedMinor, 120000000n);
    assert.equal(map(sky, 'lookup', 200, body, { orderId }).value.chargedMinor, 120000000n);
  }
  for (const body of [{ ...order, coinsSpent: undefined, refundedCoins: 0 },
    { ...order, refundedCoins: 120.000001 }, { ...order, status: 'unrecognized', refundedCoins: 0 },
    { ...order, refundedCoins: '0' }, { ...order, refundedCoins: null }, { ...order, status: 'cancelled' },
    { ...order, content: ' RF ' }, { ...order, content: ' RF ', refundedCoins: 1 }]) {
    assert.equal(map(sky, 'create', 200, body, createInputs).kind, 'uncertain');
    assert.equal(map(sky, 'lookup', 200, body, { orderId }).kind, 'uncertain');
  }
  for (const patch of [{ refundedCoins: null }, { content: 'RF', refundedCoins: 1 },
    { status: 'cancelled', refundedCoins: 1 }]) {
    assert.deepEqual(map(sky, 'create', 200, { ...order, ...patch }, createInputs),
      { kind: 'uncertain', reason: 'INVALID_REFUND', reviewRequired: true });
  }
});

test('Sky create classifies each documented HTTP/code pair and ignores supplier prose', () => {
  const guideExamples = [
    [401, { code: 'invalid_key', error: 'Phiên hoặc khoá xác thực không hợp lệ. Hãy đăng nhập lại.' },
      { kind: 'definitiveRejection', reason: 'INVALID_REQUEST', credentialRejected: true }],
    [402, { code: 'shortfall', error: 'Chưa đủ số dư hoặc chưa xác nhận thanh toán.', have: 7.25, needed: 70, short: 62.75 },
      { kind: 'definitiveRejection', reason: 'INSUFFICIENT_FUNDS' }],
    [409, { code: 'otp_price_changed', current: 5, error: 'Giá vừa đổi. Giá mới ở trường current.' },
      { kind: 'uncertain', reason: 'INVALID_REQUEST' }],
    [409, { code: 'price_changed', current: 120, error: 'Giá đã cao hơn maxCoins. Giá hiện tại ở trường current. Chưa trừ coin, chưa tạo đơn.' },
      { kind: 'definitiveRejection', reason: 'QUOTE_MISMATCH' }],
    [503, { code: 'source_unavailable', error: 'Dịch vụ tạm thời không khả dụng. Giữ nguyên mã yêu cầu để kiểm tra lại giao dịch.' },
      { kind: 'uncertain', reason: 'SUPPLIER_UNAVAILABLE' }],
    [504, { error: 'Máy bán hàng tạm không trả lời. Thử lại sau.' }, { kind: 'uncertain', reason: 'SUPPLIER_UNAVAILABLE' }],
  ];
  for (const [status, body, expected] of guideExamples) assert.deepEqual(map(sky, 'create', status, body, createInputs), expected);
  const groups = [
    [400, ['invalid_request', 'invalid_request_id', 'invalid_quantity', 'variant_required', 'invalid_max_coins', 'otp_bad_request', 'invalid_amount', 'invalid_query'], 'definitiveRejection', 'INVALID_REQUEST'],
    [404, ['product_not_found'], 'definitiveRejection', 'INVALID_REQUEST'],
    [404, ['order_not_found', 'otp_unknown_service', 'otp_missing', 'unknown_endpoint', 'deposit_not_found'], 'uncertain', 'INVALID_REQUEST'],
    [409, ['sold_out', 'sales_paused'], 'definitiveRejection', 'OUT_OF_STOCK'],
    [409, ['fleet_price_changed', 'otp_cancel_wait', 'otp_not_cancellable', 'otp_not_resendable', 'payment_channel_off', 'payment_channel_paused'], 'uncertain', 'INVALID_REQUEST'],
    [429, ['otp_too_many', 'deposit_limit', 'rate_limited', 'watch_too_many', 'too_many_bad_keys', undefined], 'uncertain', 'RATE_LIMITED'],
    [503, ['purchase_unconfirmed', 'otp_unavailable', 'otp_uncertain', 'topup_pending', 'payment_unavailable', undefined], 'uncertain', 'SUPPLIER_UNAVAILABLE'],
    [502, [undefined], 'uncertain', 'SUPPLIER_UNAVAILABLE'],
    [409, ['new_code'], 'uncertain', 'UNKNOWN_OUTCOME'],
    [500, ['price_changed'], 'uncertain', 'SUPPLIER_UNAVAILABLE'],
    [400, ['price_changed'], 'uncertain', 'UNKNOWN_OUTCOME'],
  ];
  for (const [status, codes, kind, reason] of groups) {
    for (const code of codes) {
      const body = code === undefined ? {} : { code };
      assert.deepEqual(map(sky, 'create', status, body, createInputs), { kind, reason }, String(code));
    }
  }
  assert.deepEqual(map(sky, 'create', 409, { code: 'request_id_conflict' }, createInputs),
    { kind: 'uncertain', reason: 'REFERENCE_CONFLICT', reviewRequired: true });
  for (const [operation, inputs] of [['balance', {}], ['lookup', { orderId }]]) {
    assert.deepEqual(map(sky, operation, 429, { code: 'rate_limited' }, inputs),
      { kind: 'readFailure', reason: 'RATE_LIMITED', retryable: true });
  }
});

test('Sky catalog flattens variants into buys and derives a fresh quantity-bound quote', () => {
  const result = map(sky, 'catalog', 200, { products: [
    { id: 'gpt-plus', label: 'Parent', variants: [
      { id: '1m', label: '1 tháng', coins: 0.123456, maxBuyQuantity: 12 },
      { id: '12m', label: '12 tháng', coins: 50, maxBuyQuantity: 3 },
    ] },
    { id: 'pool', label: 'Pool', coins: 1, maxBuyQuantity: 50 },
  ] });
  assert.equal(result.kind, 'success', result.reason);
  const catalog = result.value;
  assert.deepEqual(catalog.items.map(({ code, title, maxQuantity, available }) => ({ code, title, maxQuantity, available })), [
    { code: 'gpt-plus:1m', title: '1 tháng', maxQuantity: 12, available: true },
    { code: 'gpt-plus:12m', title: '12 tháng', maxQuantity: 3, available: true },
    { code: 'pool', title: 'Pool', maxQuantity: 50, available: true },
  ]);
  const quote = engine.deriveCatalogQuote(sky, catalog, 'gpt-plus:1m', 2, now);
  assert.deepEqual(quote, { unitMinor: 123456n, feeMinor: 0n, discountMinor: 0n, totalMinor: 246912n,
    currency: 'COIN', observedAt: now, expiresAt: new Date(+now + 60000), validitySeconds: null,
    quoteRef: 'catalog:' + createHash('sha256').update('gpt-plus:1m|2|123456|' + now.toISOString()).digest('hex'),
  });
  assert.equal(engine.renderRequest(sky, 'create', { ...createInputs, quantity: 2, maxTotalMinor: quote.totalMinor }).body.value.maxCoins, 0.246912);
  assert.throws(() => engine.deriveCatalogQuote(sky, catalog, 'gpt-plus:1m', 2, quote.expiresAt));
  assert.throws(() => engine.deriveCatalogQuote(sky, catalog, 'gpt-plus:1m', 13, now));
  assert.throws(() => engine.deriveCatalogQuote(sky, catalog, 'missing', 1, now));
});

test('response envelopes enforce limits and reject duplicate or oversized catalogs', () => {
  const item = { id: 'item', label: 'Item', coins: 1, maxBuyQuantity: 1 };
  assert.equal(map(sky, 'catalog', 200, { products: [item, item] }).kind, 'readFailure');
  const variants = Array.from({ length: 1001 }, (_, i) => ({ ...item, id: String(i) }));
  assert.equal(map(sky, 'catalog', 200, { products: [{ ...item, variants }, { ...item, id: 'other', variants }] }).kind, 'readFailure');
  assert.equal(map(sky, 'catalog', 200, { products: [{ ...item, coins: undefined }] }).kind, 'readFailure');
  assert.equal(map(sky, 'balance', 200, { balance: 1, extra: 'x'.repeat(4097) }).kind, 'readFailure');
  const deep = Array.from({ length: 34 }).reduce(value => [value], 1);
  assert.equal(map(sky, 'balance', 200, { balance: 1, deep }).kind, 'readFailure');
  const result = engine.mapResponse(sky, 'balance', { ...transport(200, { balance: 1 }), bytes: 1048577 }, { now });
  assert.deepEqual(result, { kind: 'readFailure', reason: 'RESPONSE_LIMIT', retryable: false });
});

test('Sky lookup matches exact reference and requires a complete list to report absence', () => {
  const match = { ...order, refundedCoins: 0 };
  const mismatch = { ...match, requestId: reference + '-other' };
  const { sku, quantity } = createInputs;
  const lookup = (orders, total, pageSize = 50) => map(sky, 'lookup', 200, { orders, total, pageSize }, { reference, sku, quantity });
  assert.equal(lookup([mismatch, match], 2).value.orderId, orderId);
  assert.deepEqual(lookup([mismatch], 1).value, { found: false });
  for (const [rows, total, pageSize] of [[[match], 100], [[mismatch], 100], [[match, match], 2],
    [[mismatch], 0], [[mismatch, match], 2, 1], [[], '0'], [[], -1], [[], 0, 0]]) {
    assert.equal(lookup(rows, total, pageSize).kind, 'uncertain');
  }
  assert.equal(map(sky, 'lookup', 200, match, { orderId: 'wrong' }).kind, 'uncertain');
  assert.deepEqual(map(sky, 'lookup', 404, { code: 'order_not_found' }, { orderId }).value, { found: false });
});

test('Sky requires exact create and lookup echoes when comparing order identity', () => {
  const lookupInputs = { reference, sku: createInputs.sku, quantity: 1 };
  const mismatch = { kind: 'uncertain', reason: 'ORDER_ECHO_MISMATCH', reviewRequired: true };
  for (const patch of [{ requestId: 'wrong-reference' }, { productId: 'other' }, { variantId: 'other' }, { quantity: 2 }]) {
    const wrong = { ...order, ...patch };
    assert.deepEqual(map(sky, 'create', 200, wrong, createInputs), mismatch);
    assert.deepEqual(map(sky, 'lookup', 200, wrong, { orderId, ...lookupInputs }), mismatch);
    if (!patch.requestId) {
      assert.deepEqual(map(sky, 'lookup', 200, { orders: [wrong], total: 1, pageSize: 50 }, lookupInputs), mismatch);
    }
  }
  assert.deepEqual(map(sky, 'lookup', 200, { orders: [order], total: 1, pageSize: 50 }, { reference }), mismatch);
  assert.deepEqual(map(sky, 'create', 201, order, { ...createInputs, sku: 'gpt-plus' }), mismatch);
  const { variantId, ...withoutVariant } = order;
  assert.equal(map(sky, 'create', 201, withoutVariant, { ...createInputs, sku: 'gpt-plus' }).kind, 'success');
});

test('Sky ignores additive fields and rejects currency or unit on money rows', () => {
  const variant = { id: '10', label: '10 USD', coins: 1, maxBuyQuantity: 50, newField: true };
  const product = { id: 'key-credit-pool', label: 'Pool', variants: [variant] };
  assert.equal(map(sky, 'create', 200, { ...order, newField: true }, createInputs).kind, 'success');
  assert.equal(map(sky, 'catalog', 200, { products: [product] }).value.items[0].maxQuantity, 1);
  assert.throws(() => engine.renderRequest(sky, 'create', { ...createInputs, sku: 'key-credit-pool:10', quantity: 2 }), /QUANTITY_LIMIT/);
  for (const key of ['currency', 'unit']) {
    for (const row of [{ ...product, [key]: 'other' }, { ...product, variants: [{ ...variant, [key]: 'other' }] }]) {
      assert.equal(map(sky, 'catalog', 200, { products: [row] }).reason, 'UNEXPECTED_MONEY_FIELD');
    }
    const conflicting = { ...order, [key]: 'other' };
    const review = { kind: 'uncertain', reason: 'UNEXPECTED_MONEY_FIELD', reviewRequired: true };
    assert.deepEqual(map(sky, 'create', 200, conflicting, createInputs), review);
    assert.deepEqual(map(sky, 'lookup', 200, conflicting, { orderId }), review);
    assert.deepEqual(map(sky, 'lookup', 200, { orders: [conflicting], total: 1, pageSize: 50 },
      { reference, sku: createInputs.sku, quantity: 1 }), review);
  }
});

test('Sky delivers only matched pool keys and suppresses refunded content', () => {
  const key = { id: orderId, key: 'fixture-only-resource\nmetadata', expiresAt: +now / 1000 + 600, status: 'active' };
  const inputs = { orderId, quantity: 1, sku: 'pool', upstreamAccount: 'acc_fixture', deliverySuppressed: false };
  const body = { keys: [{ ...key, id: 'unrelated' }, key], now: +now / 1000 };
  assert.deepEqual(map(sky, 'deliveries', 200, body, inputs).value, { complete: true, resources: [
    { itemId: orderId + ':0', sku: 'pool', quotaResource: orderId, upstreamAccount: 'acc_fixture',
      validUntil: new Date(+now + 600000), secret: 'fixture-only-resource' },
  ] });
  const refund = map(sky, 'lookup', 200, { ...order, refundedCoins: 120, content: '  rF \n' }, { orderId });
  assert.equal(refund.deliverySuppressed, true);
  assert.deepEqual(map(sky, 'deliveries', 200, body, { ...inputs, deliverySuppressed: refund.deliverySuppressed }).value,
    { complete: false, resources: [] });
  assert.equal(map(sky, 'deliveries', 200, body, { ...inputs, quantity: 2 }).value.complete, false);
  assert.equal(map(sky, 'deliveries', 200, { keys: [key, key] }, { ...inputs, quantity: 2 }).kind, 'readFailure');
});

test('Sky verification requires one exact resource, known state and expiry', () => {
  const key = { id: orderId, expiresAt: +now / 1000 + 1, status: 'active' };
  const verify = keys => map(sky, 'verify', 200, { keys }, { resourceRef: orderId });
  assert.equal(verify([key]).value.status, 'VALID');
  assert.equal(verify([{ ...key, expiresAt: +now / 1000 }]).value.status, 'INVALID');
  assert.equal(verify([{ ...key, status: 'revoked' }]).value.status, 'INVALID');
  for (const keys of [[{ ...key, status: 'new' }], [{ ...key, expiresAt: null }], [key, key], [], [{ ...key, id: 'wrong' }]]) {
    assert.equal(verify(keys).kind, 'readFailure');
  }
});

test('panel renders a GET query with header authentication and maps VND', () => {
  const request = engine.renderRequest(panel, 'lookup', { orderId: 'fixed/12 + &%' });
  assert.equal(request.method, 'GET');
  assert.equal(request.body, null);
  assert.deepEqual(request.query, [['action', 'status'], ['order', 'fixed/12 + &%']]);
  assert.deepEqual(request.auth, { kind: 'header', name: 'X-Panel-Key', secretRef: 'fixture.panel' });
  assert.equal(map(panel, 'balance', 200, { balance: '100' }).value.availableMinor, 100n);
  assert.equal(map(panel, 'balance', 200, { balance: '100.0' }).kind, 'readFailure');
  const catalog = map(panel, 'catalog', 200, { services: [
    { service: 'svc-1', name: 'Service', category: 'Panel', rate: '250', min: 2, max: 5, state: 'enabled' },
  ] });
  assert.equal(catalog.value.items[0].unitMinor, 250n);
});

test('nested JSON maps a native bound quote and reconciles by exact client reference', () => {
  const inputs = { sku: 'credits-1', quantity: 3 };
  const receipt = { id: 'quote-abc', unit: '1.25', fee: '0.50', discount: '0.25', total: '4.00',
    expires: new Date(+now + 30000).toISOString() };
  const body = { meta: { code: 'OK' }, data: { quote: receipt } };
  const quote = map(nested, 'quote', 200, body, inputs).value;
  assert.equal(quote.totalMinor, 400n);
  assert.equal(map(nested, 'quote', 200, { ...body, data: { quote: { ...receipt, total: '3.99' } } }, inputs).kind, 'readFailure');
  const request = engine.renderRequest(nested, 'create', { ...inputs, reference, quoteRef: quote.quoteRef,
    maxTotalMinor: quote.totalMinor, expectedTotalMinor: quote.totalMinor });
  assert.equal(request.auth.name, 'X-API-Key');
  assert.deepEqual(request.body.value, { clientRef: reference, product: 'credits-1', count: 3, max: '4.00', expected: '4.00', quoteId: 'quote-abc' });
  const lookup = { meta: { code: 'OK' }, data: { purchases: [
    { id: 'purchase-1', clientRef: reference, status: 'queued', charge: '4.00' },
  ], total: 1 } };
  assert.deepEqual(map(nested, 'lookup', 200, lookup, { reference }).value,
    { found: true, orderId: 'purchase-1', status: 'PENDING', chargedMinor: 400n });
});
