const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const { Pool } = require('pg');
const { database } = require('./helpers.cjs');
const { migrateThrough } = require('./migration-checkpoint.cjs');

test('Telegram configuration is opt-in and reports validation errors without the token', async () => {
  const { validateConfig } = await import('../dist/config.js');
  const env = { DATABASE_URL: 'postgresql://localhost/test', API_KEY_HASH_SECRET: 'a'.repeat(32) };
  assert.equal(validateConfig(env).TELEGRAM_BOT_ENABLED, false);
  assert.throws(() => validateConfig({ ...env, TELEGRAM_BOT_ENABLED: 'yes' }), /Invalid TELEGRAM_BOT_ENABLED/);
  const enabled = { ...env, TELEGRAM_BOT_ENABLED: 'true' };
  const invalid = 'private malformed token';
  assert.throws(() => validateConfig({ ...enabled, TELEGRAM_BOT_TOKEN: invalid }), error =>
    error.message === 'Configure a valid TELEGRAM_BOT_TOKEN');
  const token = ['123456', 'a'.repeat(35)].join(':');
  assert.throws(() => validateConfig({ ...enabled, TELEGRAM_BOT_TOKEN: token }), /requires ADMIN_DATABASE_URL/);
  assert.equal(validateConfig({ ...enabled, TELEGRAM_BOT_TOKEN: token, ADMIN_DATABASE_URL: env.DATABASE_URL }).TELEGRAM_BOT_ENABLED, true);
});

test('Telegram polling, PostgreSQL identity and Admin Customer lifecycle', { timeout: 60000 }, async t => {
  Object.assign(process.env, {
    NODE_ENV: 'test', UPSTREAM_BASE_URL: 'http://127.0.0.1:1/v1', UPSTREAM_API_KEY: 'synthetic-test',
    API_KEY_HASH_SECRET: 'synthetic-telegram-test-hash-secret', GATEWAY_EXECUTION_MODE: 'off',
    TELEGRAM_BOT_ENABLED: 'true', TELEGRAM_BOT_SUPPORT_CONTACT: 'Support test',
  });
  const token = ['123456', randomBytes(27).toString('base64url')].join(':');
  process.env.TELEGRAM_BOT_TOKEN = token;
  const db = await database({ migrateSchema: false });
  const apps = new Set();
  try {
    await migrateThrough(t, db.pool, 40);
    const rolePassword = randomBytes(24).toString('hex');
    for (const role of ['source_admin', 'gateway_runtime']) {
      await db.pool.query(`CREATE ROLE ${role} LOGIN NOINHERIT PASSWORD '${rolePassword}'`);
    }
    for (const file of ['least-privilege.sql', 'source-admin-privileges.sql']) {
      await db.pool.query(await readFile('deploy/' + file, 'utf8'));
    }
    const { migrate } = await import('../dist/database/migrate.js');
    await migrate(db.pool);
    await migrate(db.pool);
    const roleUrl = role => {
      const url = new URL(db.url);
      url.username = role;
      url.password = rolePassword;
      return url.href;
    };
    process.env.ADMIN_DATABASE_URL = roleUrl('source_admin');
    process.env.DATABASE_URL = roleUrl('gateway_runtime');

    const { bootstrapAdmin } = await import('../dist/admin/auth.js');
    const login = 'telegram-test@example.test';
    const password = 'Synthetic-test-password-for-telegram';
    await bootstrapAdmin(db.pool, login, password);

    const { Api, Bot, GrammyError, HttpError } = await import('grammy');
    const pending = [], replies = [], acknowledgments = [], polls = [];
    const bot = { id: 123456, is_bot: true, first_name: 'Shop TNS', username: 'SyntheticTnsBot' };
    let getMeCalls = 0, preflightCalls = 0, webhook = '', conflict = false, pollAbortCount = 0;
    t.mock.method(Api.prototype, 'getMe', async () => {
      getMeCalls++;
      if (getMeCalls === 1) throw new HttpError('synthetic transport failure', new Error(token));
      return bot;
    });
    t.mock.method(Api.prototype, 'getWebhookInfo', async () => {
      preflightCalls++;
      return { url: webhook };
    });
    t.mock.method(Api.prototype, 'deleteWebhook', () => assert.fail('Webhook was altered'));
    t.mock.method(Api.prototype, 'getUpdates', async (options, signal) => {
      polls.push(options);
      if (conflict) throw new GrammyError('test conflict', { error_code: 409, description: token }, 'getUpdates', {});
      const deadline = Date.now() + 5000;
      while (!pending.length && Date.now() < deadline) {
        try { await delay(10, undefined, { signal }); }
        catch (error) { pollAbortCount++; throw error; }
      }
      signal.throwIfAborted();
      return pending.splice(0);
    });
    t.mock.method(Api.prototype, 'sendMessage', async (chat, text, options) => { replies.push({ chat, text, options }); });
    t.mock.method(Api.prototype, 'answerCallbackQuery', async (id, options) => {
      acknowledgments.push({ id, text: options.text });
      if (id === 'expired') throw new GrammyError('expired', { error_code: 400, description: token }, 'answerCallbackQuery', {});
    });
    const { Logger } = await import('@nestjs/common');
    const warnings = [], errors = [];
    t.mock.method(Logger.prototype, 'warn', message => { warnings.push(String(message)); });
    t.mock.method(Logger.prototype, 'error', message => { errors.push(String(message)); });
    const { createApp } = await import('../dist/application.js');
    const { TelegramCustomers } = await import('../dist/telegram/telegram-customers.js');
    const { registerTelegramMenu } = await import('../dist/telegram/telegram-menu.js');
    const createCustomer = t.mock.method(TelegramCustomers.prototype, 'resolveOrCreate');
    async function start() {
      const app = await createApp();
      apps.add(app);
      await app.listen(0, '127.0.0.1');
      assert.equal((await fetch((await app.getUrl()) + '/health')).status, 200);
      return app;
    }
    async function close(app) {
      await app.close();
      apps.delete(app);
    }
    async function until(predicate) {
      for (let i = 0; i < 400; i++) {
        if (predicate()) return;
        await delay(10);
      }
      assert.fail('Timed out waiting for Telegram worker');
    }
    function adminApi(app) {
      let session;
      return async (path, method = 'GET', body, status = 200) => {
        const headers = { 'Content-Type': 'application/json' };
        if (session) headers.Authorization = 'Bearer ' + session;
        const response = await fetch((await app.getUrl()) + '/admin' + path, {
          method, headers, body: body === undefined ? undefined : JSON.stringify(body),
        });
        assert.equal(response.status, status);
        const value = await response.json();
        if (path === '/auth/login') session = value.token;
        return value;
      };
    }
    let updateId = 0;
    const first = 4503599627370491, second = 4503599627370492;
    const user = (id, username) => ({ id, is_bot: false, ...(username ? { username } : {}) });
    function command(from, text, type = 'private') {
      return { update_id: ++updateId, message: { message_id: updateId, date: 1, from, text,
        chat: { type, id: type === 'private' ? from.id : -123 },
        entities: [{ type: 'bot_command', offset: 0, length: text.split(' ')[0].length }] } };
    }
    function callback(from, data, { type = 'private', stale = false, id = data } = {}) {
      return { update_id: ++updateId, callback_query: { id, from, data, chat_instance: 'test',
        message: { message_id: 1, date: stale ? 0 : 1, chat: { type, id: type === 'private' ? from.id : -123 } } } };
    }
    async function deliver(update) {
      pending.push(update);
      await until(() => polls.some(call => call.offset === update.update_id + 1));
    }
    const counts = async () => (await db.pool.query(`
      SELECT (SELECT count(*) FROM clients)::int AS customers,
             (SELECT count(*) FROM telegram_customer_identities)::int AS identities
    `)).rows[0];
    const customersAndIdentities = async () => ({
      customers: (await db.pool.query('SELECT * FROM clients ORDER BY id')).rows,
      identities: (await db.pool.query('SELECT * FROM telegram_customer_identities ORDER BY telegram_user_id')).rows,
    });

    await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', `
      import assert from 'node:assert/strict';
      import { Api } from 'grammy';
      let telegramCalls = 0;
      Api.prototype.getMe = async () => { telegramCalls++; throw new Error('Unexpected Telegram call'); };
      const { createApp } = await import('./dist/application.js');
      const app = await createApp();
      try { await app.init(); } finally { await app.close(); }
      assert.equal(telegramCalls, 0);
    `], {
      env: { ...process.env, TELEGRAM_BOT_ENABLED: 'false', TELEGRAM_BOT_TOKEN: 'unused' },
      windowsHide: true, timeout: 10000,
    });
    let app = await start();
    await until(() => polls.length > 0);
    assert.equal(polls[0].offset, undefined);
    assert.deepEqual(polls[0].allowed_updates, ['message', 'callback_query']);
    assert.match(warnings[0], /temporarily unavailable/);
    const competing = await start();
    await until(() => warnings.some(message => message.includes('holds the bot lock')));
    assert.equal(preflightCalls, 1);
    await close(competing);
    let admin = adminApi(app);
    await admin('/auth/login', 'POST', { login, password }, 201);
    const unrelated = await admin('/customers', 'POST', { name: 'Telegram ' + first }, 201);
    await deliver(command(user(first), '/start@SyntheticTnsBot', 'group'));
    assert.match(replies.at(-1).text, /cuộc trò chuyện riêng/);
    await deliver(callback(user(first), 'tns:shop', { type: 'group' }));
    assert.match(acknowledgments.at(-1).text, /cuộc trò chuyện riêng/);
    assert.deepEqual(await counts(), { customers: 1, identities: 0 });

    const visitorBaseline = await customersAndIdentities();
    await deliver(command(user(first), '/start'));
    const firstReply = replies.at(-1);
    assert.match(firstReply.text, /Chào mừng đến với Shop TNS!/);
    assert.doesNotMatch(firstReply.text, /Mã nhận diện|Telegram|4503599627370491/);
    assert.deepEqual(firstReply.options.reply_markup.inline_keyboard.map(([button]) => button.text), [
      '🛒 Mua gói AI Agent', '📦 Gói của tôi', '🧾 Đơn hàng của tôi', '📘 Hướng dẫn sử dụng', '💬 Hỗ trợ khách hàng',
    ]);
    assert.deepEqual(await customersAndIdentities(), visitorBaseline);
    await deliver(command(user(first, 'renamed'), '/start payload'));
    await deliver(command(user(first), '/help'));
    assert.match(replies.at(-1).text, /Dùng \/start/);
    await deliver(command(user(first), '/menu'));
    assert.equal(replies.at(-1).options.reply_markup.inline_keyboard.length, 5);
    await deliver(callback(user(first), 'tns:shop'));
    assert.match(replies.at(-1).text, /phiên bản tiếp theo/);
    await deliver(callback(user(first), 'tns:packages'));
    assert.match(replies.at(-1).text, /xem gói của bạn chưa có/);
    await deliver(callback(user(first), 'tns:orders'));
    assert.match(replies.at(-1).text, /xem đơn hàng của bạn chưa có/);
    await deliver(callback(user(first), 'tns:guide'));
    assert.match(replies.at(-1).text, /Dùng \/start/);
    await deliver(callback(user(first), 'tns:support'));
    assert.match(replies.at(-1).text, /Support test/);
    await deliver(callback(user(first), 'tns:home', { id: 'expired' }));
    const last = replies.at(-1);
    assert.equal(last.options.reply_markup.inline_keyboard.length, 5);
    await deliver(callback(user(first), 'tns:orders', { stale: true }));
    assert.match(acknowledgments.at(-1).text, /không còn hiệu lực/);
    await deliver(callback(user(first), unrelated.id));
    assert.equal(replies.at(-1), last);
    assert.match(acknowledgments.at(-1).text, /không còn hiệu lực/);

    const customers = app.get(TelegramCustomers);
    const concurrentBot = new Bot(token, { botInfo: bot });
    registerTelegramMenu(concurrentBot, id => customers.lookup(id), 'Support test', new AbortController().signal);
    const visitor = user(second, 'concurrent_visitor');
    const replyCount = replies.length;
    await Promise.all([
      command(visitor, '/menu'), command(visitor, '/help'), command(visitor, '/start'),
      command(visitor, '/start'), callback(visitor, 'tns:shop'), callback(visitor, 'tns:home'),
    ].map(update => concurrentBot.handleUpdate(update)));
    assert.equal(replies.length, replyCount + 6);
    assert.equal(await customers.lookup(String(first)), undefined);
    assert.equal(await customers.lookup(String(second)), undefined);
    assert.deepEqual(await customersAndIdentities(), visitorBaseline);
    assert.equal(createCustomer.mock.callCount(), 0);
    for (const table of ['commerce_orders', 'commerce_order_events', 'commerce_payment_facts', 'commerce_payment_events',
      'commerce_fulfillments', 'commerce_delivery_keys', 'entitlements', 'source_assignments', 'api_keys']) {
      assert.equal((await db.pool.query('SELECT count(*)::int FROM ' + table)).rows[0].count, 0, table);
    }

    const results = await Promise.all(Array.from({ length: 12 }, () => customers.resolveOrCreate(String(first))));
    const customer = results[0];
    assert.notEqual(customer.id, unrelated.id);
    assert.deepEqual(results, Array(12).fill(customer));
    assert.deepEqual(await customers.lookup(String(first)), customer);
    assert.deepEqual(await counts(), { customers: 2, identities: 1 });
    assert.equal((await admin('/customers/' + customer.id)).name, 'Telegram ' + first);
    const linkedBaseline = await customersAndIdentities();
    await deliver(command(user(first, 'linked_rename'), '/menu'));
    assert.equal(replies.at(-1).text, firstReply.text);
    assert.deepEqual(await customersAndIdentities(), linkedBaseline);

    await close(app);
    assert.equal(pollAbortCount, 1);
    webhook = 'https://example.test/' + token;
    const withWebhook = await start();
    await until(() => warnings.some(message => message.includes('a webhook is configured')));
    await close(withWebhook);
    webhook = '';
    const lastPoll = polls.length;
    app = await start();
    await until(() => polls.length > lastPoll);
    admin = adminApi(app);
    await admin('/auth/login', 'POST', { login, password }, 201);
    await deliver(command(user(first), '/start'));
    const restartedCustomers = app.get(TelegramCustomers);
    assert.deepEqual(await restartedCustomers.lookup(String(first)), customer);
    assert.deepEqual(await customersAndIdentities(), linkedBaseline);
    assert.equal(createCustomer.mock.callCount(), 12);
    await admin('/customers/' + customer.id, 'PATCH', { active: false });
    for (const text of ['/start', '/menu', '/help']) {
      await deliver(command(user(first), text));
      assert.match(replies.at(-1).text, /vô hiệu hóa/);
    }
    await deliver(callback(user(first), 'tns:packages', { id: 'expired' }));
    assert.match(replies.at(-1).text, /vô hiệu hóa/);
    const disabledReply = replies.at(-1);
    await deliver(callback(user(first), 'tns:shop', { stale: true }));
    assert.equal(replies.at(-1), disabledReply);
    assert.match(acknowledgments.at(-1).text, /không còn hiệu lực/);
    await deliver(command(user(second), '/menu'));
    assert.equal(replies.at(-1).text, firstReply.text);
    assert.equal(createCustomer.mock.callCount(), 12);
    assert.deepEqual(await restartedCustomers.resolveOrCreate(String(first)), { id: customer.id, active: false });
    assert.deepEqual(await counts(), { customers: 2, identities: 1 });

    const runtime = new Pool({ connectionString: process.env.DATABASE_URL });
    try {
      await assert.rejects(runtime.query('SELECT * FROM telegram_customer_identities'), { code: '42501' });
    } finally { await runtime.end(); }
    await db.pool.query('REVOKE INSERT (telegram_user_id,customer_id) ON telegram_customer_identities FROM source_admin');
    await assert.rejects(restartedCustomers.resolveOrCreate(String(second)), { code: '42501' });
    assert.deepEqual(await counts(), { customers: 2, identities: 1 });
    await db.pool.query(await readFile('deploy/source-admin-privileges.sql', 'utf8'));
    assert.equal((await db.pool.query("SELECT has_column_privilege('source_admin','telegram_customer_identities','customer_id','INSERT') AS allowed")).rows[0].allowed, true);
    await close(app);
    conflict = true;
    app = await start();
    await until(() => errors.some(message => message.includes('competing poller or webhook')));
    assert.equal((await fetch((await app.getUrl()) + '/health')).status, 200);
    assert.equal([...warnings, ...errors].some(message => message.includes(token)), false);
  } finally {
    for (const app of apps) await app.close();
    await db.close();
  }
});
