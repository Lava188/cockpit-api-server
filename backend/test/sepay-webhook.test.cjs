const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { test } = require('node:test');

const secret = 'fixture-key-with-sufficient-entropy';
const timestamp = '1797311600';
const now = Number(timestamp) * 1000;
const sample = {
  id: 156, gateway: 'Vietcombank', accountNumber: '12345678', code: 'SE00000000000000000001',
  transferType: 'in', transferAmount: 65000, transactionDate: '2026-12-15 11:00:00',
};

test('SePay signs the original bytes and accepts only recent original payloads', async () => {
  const { verifySePayWebhook, normalizeSePayPayment } = await import('../dist/sepay/webhook.js');
  const raw = Buffer.from(JSON.stringify(sample, null, 2));
  const signature = 'sha256=' + createHmac('sha256', secret).update(timestamp + '.').update(raw).digest('hex');
  const payload = verifySePayWebhook(raw, timestamp, signature, secret, now);
  assert.deepEqual(payload, sample);
  assert.equal(normalizeSePayPayment(payload).occurredAt, '2026-12-15T04:00:00.000Z');
  assert.throws(() => verifySePayWebhook(Buffer.from(JSON.stringify(sample)), timestamp, signature, secret, now),
    error => error.getStatus() === 401);
  assert.throws(() => verifySePayWebhook(raw, timestamp, signature, secret, now + 301_000),
    error => error.getStatus() === 401);
  assert.throws(() => verifySePayWebhook(raw, timestamp, 'sha256=' + '0'.repeat(64), secret, now),
    error => error.getStatus() === 401);
});

test('SePay treats malformed values, transfers out and unmatched references distinctly', async () => {
  const { normalizeSePayPayment } = await import('../dist/sepay/webhook.js');
  for (const payload of [
    { ...sample, id: Number.MAX_SAFE_INTEGER + 1 },
    { ...sample, transferAmount: 10.3 },
    { ...sample, transactionDate: '2026-02-30 11:00:00' },
  ]) {
    assert.throws(() => normalizeSePayPayment(payload), error => error.getStatus() === 400);
  }
  assert.equal(normalizeSePayPayment({ ...sample, transferType: 'out' }), null);
  assert.equal(normalizeSePayPayment({ ...sample, code: 'other payment' }).code, null);
});

test('Web order retries recover the same high-entropy bearer secret', async () => {
  const { sepayWebToken } = await import('../dist/sepay/service.js');
  const secret = Buffer.alloc(32, 1);
  const requestId = 'A53CB101-1771-4CAF-B349-D87A060F31F3';
  const token = sepayWebToken(secret, requestId);
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(token, sepayWebToken(secret, requestId.toLowerCase()));
  assert.notEqual(token, sepayWebToken(secret, 'A53CB101-1771-4CAF-B349-D87A060F31F4'));
  assert.notEqual(token, sepayWebToken(Buffer.alloc(32, 2), requestId));
});

test('SePay intake defaults off and cannot open alongside legacy Stars', async () => {
  const { validateConfig } = await import('../dist/config.js');
  const base = { DATABASE_URL: 'postgresql://runtime:fixture@127.0.0.1/shop_fixture',
    API_KEY_HASH_SECRET: 'f'.repeat(32) };
  const flags = validateConfig(base);
  assert.equal(flags.SEPAY_ENABLED, false);
  assert.equal(flags.SEPAY_WEB_CHECKOUT_ENABLED, false);
  assert.throws(() => validateConfig({ ...base, SEPAY_WEB_CHECKOUT_ENABLED: 'true' }), /requires SEPAY_ENABLED/);
  assert.throws(() => validateConfig({ ...base, SEPAY_TELEGRAM_CHECKOUT_ENABLED: 'true',
    TELEGRAM_TEST_PAYMENTS_ENABLED: 'true' }), /alongside Stars/);
});

test('SePay settlement isolates the receiving bank and account from unrelated credits', async () => {
  const { SePayCheckoutService } = await import('../dist/sepay/service.js');
  const settings = { SEPAY_ENABLED: true, SEPAY_WEBHOOK_SECRET: secret, SEPAY_BANK_ACCOUNT: sample.accountNumber,
    SEPAY_WEBHOOK_GATEWAY: sample.gateway, SEPAY_SUB_ACCOUNT: 'shop-main' };
  const config = { get: key => settings[key], getOrThrow: key => settings[key] };
  const calls = [];
  const db = { pool: { query: async (_sql, [action, args]) => {
    calls.push({ action, args: JSON.parse(args) });
    return { rows: [{ result: action === 'due' ? { fulfill: [], delivery: [], review: [] } : {} }] };
  } } };
  const service = new SePayCheckoutService(db, config, {}, { approvedPublicHttps: () => ['https://source.example'] });
  const headersAt = String(Math.floor(Date.now() / 1000));
  const send = async fields => {
    const raw = Buffer.from(JSON.stringify({ ...sample, subAccount: 'shop-main', ...fields }));
    const signature = 'sha256=' + createHmac('sha256', secret).update(headersAt + '.').update(raw).digest('hex');
    assert.deepEqual(await service.webhook(raw, headersAt, signature), { success: true });
  };
  await send({ accountNumber: '99999999' });
  await send({ gateway: 'Other Bank' });
  await send({ subAccount: 'other' });
  assert.equal(calls.length, 0);
  await send({});
  await service.onModuleDestroy();
  assert.equal(calls[0].action, 'record');
  assert.equal(calls[0].args.code, sample.code);
  assert.equal(calls[0].args.amountVnd, '65000');
});

test('SePay sends the buyer to the virtual account when the order is bound to one', async () => {
  const { SePayCheckoutService } = await import('../dist/sepay/service.js');
  const service = new SePayCheckoutService(null, { get: () => undefined }, null, null);
  const order = {
    reference: 'SE00000000000000000001', channel: 'web', status: 'pending', planName: 'Fixture', amountVnd: 10000,
    expiresAt: '2026-12-17T12:00:00Z', gatewayUrl: 'https://gateway.example.test/v1', bankCode: 'BIDV',
    bankName: 'BIDV', account: '5200000000', accountName: 'FIXTURE',
  };
  const direct = service.expose(order);
  assert.equal(direct.accountNumber, '5200000000');
  assert.equal(new URL(direct.qrUrl).searchParams.get('acc'), '5200000000');
  const virtual = service.expose({ ...order, subAccount: '96247FIXTURE' });
  assert.equal(virtual.accountNumber, '96247FIXTURE');
  assert.equal(new URL(virtual.qrUrl).searchParams.get('acc'), '96247FIXTURE');
});
