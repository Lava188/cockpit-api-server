const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { inspect } = require('node:util');
const { createSkyWorld } = require('./fixtures/sky-world-fake.cjs');
const sky = require('../profiles/sky-world.json');
const { canonicalDigest } = require('../dist/procurement/profile/engine/index.js');
const { SecureTransport } = require('../dist/procurement/profile/transport/index.js');
const { TransportFailure } = require('../dist/procurement/profile/contract.js');
const { DefinitiveRejection, ReadFailure, UncertainOutcome } = require('../dist/procurement/connector.js');
const {
  ProfiledConnector, ProfileOperations, SupplierCredentialRejected, ReviewRequiredOutcome,
} = require('../dist/procurement/profile/profiled-connector.js');
const { ReadOnlyExecutor } = require('../dist/procurement/profile/read-only.js');
const { ProfileConnectorRegistry } = require('../dist/procurement/profile/registry.js');
const { runProbe } = require('../scripts/sky-readonly-probe.cjs');

process.env.PROCUREMENT_ALLOW_TEST_TRANSPORT = '1';
const bearer = 'fixture-probe-secret';
const sku = 'key-credit-pool:10';
const unit = 12_125_001n;
const target = { supplier: 'sky-world', connector: 'sky', environment: 'FIXTURE',
  account: 'fixture-account', wallet: 'fixture-wallet', currency: 'COIN' };
const signal = () => new AbortController().signal;
let sequence = 0;
function order(fields = {}) {
  return { reference: 'fixture-reference-' + ++sequence, correlationId: 'fixture-correlation', sku, quantity: 1,
    maxTotalMinor: unit, expectedTotalMinor: unit, currency: 'COIN', quoteRef: 'fixture-quote', ...fields };
}

async function setup(t, overrides = {}) {
  const fixture = createSkyWorld({ bearer });
  const base = 'http://127.0.0.1:' + await fixture.listen();
  t.after(() => fixture.close());
  const document = structuredClone(sky);
  Object.assign(document.transport, { baseUrl: base + '/api/partner', allowedHosts: ['127.0.0.1'],
    connectTimeoutMs: 150, totalTimeoutMs: 400, maxResponseBytes: 32768 });
  const secure = new SecureTransport({ testOnlyLoopbackHttp: true });
  const transport = {
    async send(...args) {
      const response = await secure.send(...args);
      // Exercise the guide's explicit refund-field shape. The fixture also
      // has tests below for its original shape where the field is omitted.
      const supplyZero = row => {
        if (row?.id && !Object.hasOwn(row, 'refundedCoins')) row.refundedCoins = 0;
      };
      if (Array.isArray(response.body?.orders)) response.body.orders.forEach(supplyZero);
      else if (args[1].operation === 'create' || args[1].operation === 'lookup') supplyZero(response.body);
      return response;
    },
  };
  const options = { name: target.connector, revisionId: 'fixture-revision', document, digest: canonicalDigest(document),
    secretRef: 'actual.fixture.ref', environment: 'FIXTURE', transport, testOnlyLoopbackHttp: true,
    secrets: { resolve: async () => bearer }, ...overrides };
  const ledger = async () => (await fetch(base + '/__ledger')).json();
  return { fixture, connector: new ProfiledConnector(options), options, ledger, secure };
}

function reason(Type, code) {
  return error => error instanceof Type && error.reason === code && !inspect(error).includes(bearer);
}

test('mapped reads, fresh catalog ceiling and quantity bounds', async t => {
  const { connector, fixture } = await setup(t);
  const catalog = await connector.catalog(target, signal());
  assert.equal(catalog.items.find(row => row.code === sku).unitMinor, unit);
  assert.equal((await connector.balance(target, signal())).availableMinor, 350_500_000n);
  assert.equal((await connector.quote(target, sku, 2, signal())).totalMinor, 2n * unit);
  fixture.control({ price: 13 });
  assert.equal((await connector.quote(target, sku, 1, signal())).totalMinor, 13_000_000n);
  for (const quantity of [0, 1.5, 21]) {
    await assert.rejects(connector.quote(target, sku, quantity, signal()), reason(ReadFailure, 'SKU_NOT_AVAILABLE'));
  }
  await assert.rejects(connector.quote(target, 'absent', 1, signal()), reason(ReadFailure, 'SKU_NOT_AVAILABLE'));
});

test('create, replay, delivery and verification', async t => {
  const { connector, ledger, options } = await setup(t);
  const purchase = order();
  const first = await connector.create(target, purchase, signal());
  assert.equal(first.status, 'DELIVERED');
  assert.equal(first.chargedMinor, unit);
  assert.deepEqual(await connector.create(target, purchase, signal()), first);
  const audit = await ledger();
  assert.equal(audit.orders.length, 1);
  assert.equal(audit.balance, 338.374999);
  assert.equal(audit.ledger.filter(row => row.requestId === purchase.reference).length, 2);
  assert.deepEqual(await connector.lookupByOrderId(target, first.orderId, signal()), first);
  const deliveries = await connector.deliveries(target, purchase.reference, signal());
  assert.deepEqual({ complete: deliveries.complete, count: deliveries.resources.length }, { complete: true, count: 1 });
  assert.equal(deliveries.resources[0].upstreamAccount, target.account);
  assert.equal((await connector.verify(target, first.orderId, signal())).status, 'VALID');
  const future = new ProfiledConnector({ ...options, clock: () => new Date(Date.now() + 2 * 86400_000) });
  assert.equal((await future.verify(target, first.orderId, signal())).status, 'INVALID');
});

test('processing, partial POOL rows, RF and cancellation', async t => {
  const { connector, fixture } = await setup(t);
  fixture.control({ deliveryDelayMs: 60_000 });
  const purchase = order({ quantity: 2, maxTotalMinor: 2n * unit });
  const pending = await connector.create(target, purchase, signal());
  assert.equal(pending.status, 'PENDING');
  assert.deepEqual(await connector.deliveries(target, purchase.reference, signal()), { resources: [], complete: false });
  fixture.control({ deliver: pending.orderId });
  assert.equal((await connector.lookup(target, purchase.reference, signal())).status, 'DELIVERED');
  const delivery = await connector.deliveriesForOrder(target, { orderId: pending.orderId, quantity: 2, sku,
    upstreamAccount: target.account, deliverySuppressed: false }, signal());
  assert.equal(delivery.complete, false);
  assert.equal(delivery.resources.length, 1);

  fixture.control({ rf: true, deliveryDelayMs: 0 });
  const refund = order();
  const refunded = await connector.create(target, refund, signal());
  assert.equal(refunded.deliverySuppressed, true);
  assert.deepEqual(await connector.deliveries(target, refund.reference, signal()), { resources: [], complete: false });
  fixture.control({ rf: false, deliveryDelayMs: 60_000 });
  const cancel = order();
  const cancelled = await connector.create(target, cancel, signal());
  fixture.control({ cancel: cancelled.orderId });
  const result = await connector.lookup(target, cancel.reference, signal());
  assert.equal(result.status, 'REJECTED');
  assert.equal(result.chargedMinor, 0n);
});

test('currency and supplier refusals are definitive without debits', async t => {
  const { connector, fixture, ledger, options } = await setup(t);
  await assert.rejects(connector.create(target, order({ currency: 'VND' }), signal()), reason(DefinitiveRejection, 'QUOTE_MISMATCH'));
  fixture.control({ price: 99 });
  await assert.rejects(connector.create(target, order(), signal()), reason(DefinitiveRejection, 'QUOTE_MISMATCH'));
  assert.equal((await ledger()).balance, 350.5);
  fixture.control({ price: 12.125001, balance: 0 });
  await assert.rejects(connector.create(target, order(), signal()), reason(DefinitiveRejection, 'INSUFFICIENT_FUNDS'));
  fixture.control({ balance: 350.5, stock: 0 });
  await assert.rejects(connector.create(target, order(), signal()), reason(DefinitiveRejection, 'OUT_OF_STOCK'));
  fixture.control({ stock: 20, paused: true });
  await assert.rejects(connector.create(target, order(), signal()), reason(DefinitiveRejection, 'OUT_OF_STOCK'));
  const invalid = new ProfiledConnector({ ...options, secrets: { resolve: async () => 'fixture-invalid-key' } });
  await assert.rejects(invalid.create(target, order(), signal()), error =>
    reason(SupplierCredentialRejected, 'INVALID_REQUEST')(error) && error.credentialRejected === true);
  assert.equal((await ledger()).orders.length, 0);
});

test('ambiguous create outcomes preserve evidence and never retry', async t => {
  const { connector, fixture, ledger, options, secure } = await setup(t);
  const purchase = order();
  await connector.create(target, purchase, signal());
  await assert.rejects(connector.create(target, { ...purchase, quantity: 2 }, signal()),
    error => error instanceof ReviewRequiredOutcome && error.reviewRequired === true);
  for (const [fault, exists] of [['before', false], ['after', true]]) {
    fixture.control({ failure: fault });
    const input = order();
    await assert.rejects(connector.create(target, input, signal()), UncertainOutcome);
    const found = await connector.lookup(target, input.reference, signal());
    assert.equal(found.found, exists);
    if (exists) assert.equal(found.chargedMinor, unit);
    assert.equal((await ledger()).ledger.filter(row => row.requestId === input.reference).length, 1);
  }
  for (const [fault, errorCode] of [['hang', 'TIMEOUT'], ['oversize', 'TOO_LARGE'], ['malformed', 'MALFORMED'],
    ['redirect', 'REDIRECT'], ['unknownStatus', 'MALFORMED_RESPONSE']]) {
    fixture.control({ failure: fault });
    const input = order();
    const before = fixture.ledger.filter(row => row.method === 'POST').length;
    await assert.rejects(connector.create(target, input, signal()), reason(UncertainOutcome, errorCode));
    assert.equal(fixture.ledger.filter(row => row.method === 'POST').length, before + 1);
  }
  const rawConnector = new ProfiledConnector({ ...options, transport: secure });
  await assert.rejects(rawConnector.create(target, order(), signal()), reason(UncertainOutcome, 'MALFORMED_RESPONSE'));
  assert.equal(inspect(fixture.ledger).includes(bearer), false);
});

test('read failures, Retry-After, abort and before-attempt gates', async t => {
  const waits = [];
  const attempts = [];
  const { connector, fixture } = await setup(t, {
    sleep: async ms => { waits.push(ms); },
    beforeAttempt: async (operation, attempt) => { attempts.push([operation, attempt]); },
  });
  const serve = fixture.server.listeners('request')[0];
  const replies = [];
  fixture.server.removeAllListeners('request').on('request', (req, res) => {
    if (req.url !== '/api/partner/balance' || !replies.length) return serve(req, res);
    const [status, body, headers] = replies.shift();
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(body);
  });
  replies.push([503, '{}'], [429, '{}', { 'retry-after': '120' }]);
  await connector.balance(target, signal());
  assert.deepEqual(attempts, [['balance', 1], ['balance', 2], ['balance', 3]]);
  assert.ok(waits[0] >= 200 && waits[0] <= 300);
  assert.equal(waits[1], 10_000);
  for (const [reply, code] of [
    [[200, JSON.stringify({ padding: 'x'.repeat(40_000) })], 'TOO_LARGE'],
    [[200, '{broken'], 'MALFORMED'],
    [[302, '{}', { location: '/api/partner/products' }], 'REDIRECT'],
  ]) {
    attempts.length = 0;
    replies.push(reply);
    await assert.rejects(connector.balance(target, signal()), reason(ReadFailure, code));
    assert.equal(attempts.length, 1);
  }
  attempts.length = 0;
  replies.push([503, '{}'], [503, '{}'], [503, '{}']);
  await assert.rejects(connector.balance(target, signal()), reason(ReadFailure, 'SUPPLIER_UNAVAILABLE'));
  assert.equal(attempts.length, 3);
  const aborted = AbortSignal.abort(bearer);
  await assert.rejects(connector.balance(target, aborted), reason(ReadFailure, 'ABORTED'));
  const requestCount = fixture.ledger.length;
  await assert.rejects(connector.create(target, order(), signal(), (operation, attempt) => {
    assert.deepEqual([operation, attempt], ['create', 1]);
    throw new ReadFailure('DB_GATE_CLOSED', false);
  }), reason(ReadFailure, 'DB_GATE_CLOSED'));
  assert.equal(fixture.ledger.length, requestCount);
});

test('secret resolution and pre-send transport errors are sanitized', async t => {
  const { options } = await setup(t);
  const rejected = new ProfiledConnector({ ...options, secrets: { resolve: async () => { throw new Error(bearer); } } });
  await assert.rejects(rejected.balance(target, signal()), reason(ReadFailure, 'SECRET_UNAVAILABLE'));
  await assert.rejects(rejected.create(target, order(), signal()), reason(DefinitiveRejection, 'INVALID_REQUEST'));
  for (const [kind, sent, Type, code] of [
    ['DNS', false, DefinitiveRejection, 'INVALID_REQUEST'],
    ['DESTINATION_REJECTED', false, DefinitiveRejection, 'INVALID_REQUEST'],
    ['CONNECT', false, UncertainOutcome, 'CONNECT'],
    ['DNS', true, UncertainOutcome, 'DNS'],
  ]) {
    const connector = new ProfiledConnector({ ...options,
      transport: { send: async () => { throw new TransportFailure(kind, sent); } } });
    await assert.rejects(connector.create(target, order(), signal()), reason(Type, code));
  }
});

test('read-only entry points and digest/cache boundaries', async t => {
  const { options, fixture } = await setup(t);
  const read = new ReadOnlyExecutor(options);
  await assert.rejects(read.create(target, order(), signal()), reason(ReadFailure, 'READ_ONLY_OPERATION'));
  await assert.rejects(ReadOnlyExecutor.prototype.create.call({}, target, order(), signal()), ReadFailure);
  await assert.rejects(ProfiledConnector.prototype.create.call(read, target, order(), signal()), TypeError);
  await assert.rejects(new ProfileOperations(options, true).run('create', target, order(), signal()), ReadFailure);
  assert.equal(fixture.ledger.length, 0);
  const summary = await read.testConnection(target, signal());
  assert.deepEqual(summary.map(({ operation, ok, httpStatusClass, itemCount }) => [operation, ok, httpStatusClass, itemCount]),
    [['balance', true, '2xx', null], ['catalog', true, '2xx', 2]]);
  assert.equal(inspect(summary).includes('350'), false);
  assert.equal(inspect(summary).includes(bearer), false);
  assert.equal((await read.previewCatalog(target, signal())).rows.length, 2);
  assert.throws(() => new ProfiledConnector({ ...options, digest: 'bad' }), reason(ReadFailure, 'PROFILE_DIGEST_MISMATCH'));
  assert.throws(() => new ProfiledConnector({ ...options, testOnlyLoopbackHttp: undefined }), reason(ReadFailure, 'INVALID_PROFILE'));
  const registry = new ProfileConnectorRegistry({}, {
    transport: options.transport, secrets: options.secrets, testOnlyLoopbackHttp: true,
  });
  assert.equal(registry.forRevision(options), registry.forRevision(options));
  assert.equal(registry.forRevision({ ...options, revisionId: 'other' }).revisionId, 'other');
  assert.throws(() => registry.forRevision({ ...options, document: { modified: true } }),
    reason(ReadFailure, 'PROFILE_DIGEST_MISMATCH'));

  const orderIdOnly = structuredClone(options.document);
  delete orderIdOnly.operations.lookup.REFERENCE;
  const byId = new ProfiledConnector({ ...options, document: orderIdOnly, digest: canonicalDigest(orderIdOnly) });
  await assert.rejects(byId.lookup(target, 'fixture-reference', signal()), reason(ReadFailure, 'LOOKUP_UNSUPPORTED'));
});

test('probe against the fake writes a mode-0600 shape report with only the allowed reads', async t => {
  const { connector, fixture, options } = await setup(t);
  const purchase = order({ quantity: 2, maxTotalMinor: 2n * unit });
  const placed = await connector.create(target, purchase, signal());
  const directory = await fs.mkdtemp(join(tmpdir(), 'sky-probe-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const profilePath = join(directory, 'profile.json');
  const keyPath = join(directory, 'key');
  const outputPath = join(directory, 'result.json');
  await fs.writeFile(profilePath, JSON.stringify(options.document));
  await fs.writeFile(keyPath, bearer, { mode: 0o644 });
  const args = { profilePath, keyPath, outputPath, requestId: purchase.reference, testOnlyLoopbackHttp: true };
  const before = fixture.ledger.length;
  await assert.rejects(runProbe(args), /KEY_FILE_REQUIRES_MODE_0600/);
  assert.equal(fixture.ledger.length, before);
  await fs.chmod(keyPath, 0o600);
  const results = await runProbe(args);
  assert.deepEqual(fixture.ledger.slice(before).map(row => [row.method, row.path]),
    ['balance', 'products', 'orders', 'pool-keys', 'orders'].map(path => ['GET', '/api/partner/' + path]));
  assert.equal((await fs.stat(outputPath)).mode & 0o777, 0o600);
  const saved = await fs.readFile(outputPath, 'utf8');
  assert.deepEqual(JSON.parse(saved), results);
  assert.ok(results.every(item => item.httpStatus === 200 && item.apiVersion === '2026-12-05'));
  assert.deepEqual(results[0].balance, { present: true, decimalPlaces: 6 });
  assert.deepEqual(results[2].orderStatuses, ['delivered']);
  assert.equal(results[2].refundedCoinsFieldCount, 0);
  assert.equal(results[3].maxRowsPerOrder, 1);
  assert.deepEqual(results[3].multiQuantityOrderSamples, [{ quantity: 2, poolRowCount: 1 }]);
  assert.equal(results[4].exactMatchCount, 1);
  assert.equal(results[4].completePage, true);
  for (const secret of [bearer, 'sk-fixture-', purchase.reference, placed.orderId, '326.249998', 'acc_fixture']) {
    assert.equal(saved.includes(secret), false);
  }
});
