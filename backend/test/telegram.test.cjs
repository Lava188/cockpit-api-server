const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const { Pool } = require('pg');
const { database } = require('./helpers.cjs');
const { migrateThrough } = require('./migration-checkpoint.cjs');

const publicEndpoint = 'https://catalog-source.example.test/v1';

async function catalogFixture(pool, actor) {
  const value = async (sql, args = []) => (await pool.query(sql, args)).rows[0].result;
  const category = name => value('INSERT INTO categories(name) VALUES($1) RETURNING id AS result', [name]);
  const product = (parent, name) => value(
    "SELECT subscription_create_product($1,NULL,$2,'Mô tả gói thử','ACTIVE') AS result", [parent, name]);
  const tier = (parent, name) => value("SELECT subscription_create_tier($1,NULL,$2,NULL,'{}') AS result", [parent, name]);
  let planNumber = 0;
  async function plan(parent, serviceTier, name, seconds, price, models = null) {
    const id = await value('SELECT subscription_create_plan($1,$2,$3,$4,$5) AS result',
      [parent, serviceTier, 'SHOP_TEST_' + ++planNumber, name, seconds]);
    const publish = amount => value("SELECT subscription_publish_plan($1,$2,$3,$4,'XTR',$5) AS result",
      [id, serviceTier, seconds, amount, models]);
    return { id, version: price === null ? undefined : await publish(price), publish };
  }
  const categoryId = await category('Danh mục A');
  const productId = await product(categoryId, 'Sản phẩm A');
  const tierId = await tier(productId, 'Dịch vụ A');
  const model = await value("INSERT INTO product_models(product_id,public_model_id,protocol) VALUES($1,'catalog-model','OPENAI_RESPONSES') RETURNING id AS result", [productId]);
  const eligible = await plan(productId, tierId, 'Gói chính', 86461, '9007199254740993', [model]);
  const noStock = await plan(productId, tierId, 'Gói hết nguồn', 900, 42);
  const otherTier = await tier(productId, 'Dịch vụ B');
  const retired = await plan(productId, otherTier, 'Gói nghỉ', 900, 45);
  const allocatable = await plan(productId, otherTier, 'Gói cấp riêng', 900, 46, [model]);
  const inherited = await plan(productId, otherTier, 'Gói theo nguồn', 1200, 49);
  const otherProduct = await product(categoryId, 'Sản phẩm B');
  const otherProductTier = await tier(otherProduct, 'Dịch vụ riêng');
  await plan(otherProduct, otherProductTier, 'Gói còn công bố', 1800, 50);
  const disabledProduct = await product(categoryId, 'Sản phẩm ẩn');
  await plan(disabledProduct, await tier(disabledProduct, 'Dịch vụ ẩn'), 'Gói ẩn', 900, 43);
  await pool.query("UPDATE products SET status='DISABLED' WHERE id=$1", [disabledProduct]);
  const disabledTier = await tier(productId, 'Dịch vụ ẩn');
  await plan(productId, disabledTier, 'Gói ẩn', 900, 44);
  await pool.query("UPDATE service_tiers SET status='DISABLED' WHERE id=$1", [disabledTier]);
  const disabledPlan = await plan(productId, tierId, 'Gói vô hiệu hóa', 900, 43);
  await pool.query("UPDATE plans SET status='RETIRED' WHERE id=$1", [disabledPlan.id]);
  await plan(productId, tierId, 'Gói miễn phí không bán', 900, 0);
  const draft = await plan(productId, tierId, 'Gói nháp', 901, null);
  await pool.query(`INSERT INTO plan_versions(plan_id,product_id,service_tier_id,version,duration_seconds,
    price_amount,currency,publication_status,commercial_kind,tier_snapshot,model_access_policy)
    SELECT $1,$2,$3,1,901,41,'XTR','DRAFT','SUBSCRIPTION',tier_snapshot,'INHERIT_SOURCE' FROM plan_versions WHERE id=$4`,
  [draft.id, productId, tierId, noStock.version]);
  const legacy = await value("INSERT INTO plans(product_id,code,name) VALUES($1,'LEGACY','Gói Credit') RETURNING id AS result", [productId]);
  const legacyVersion = await value(`INSERT INTO plan_versions(plan_id,product_id,version,credit_units,duration_seconds,
    price_amount,currency,publication_status) VALUES($1,$2,1,100,900,45,'XTR','DRAFT') RETURNING id AS result`, [legacy, productId]);
  const tariff = await value(`INSERT INTO model_tariffs(product_model_id,version,input_rate_units,output_rate_units)
    VALUES($1,1,1,1) RETURNING id AS result`, [model]);
  await pool.query('INSERT INTO plan_version_models(plan_version_id,product_id,product_model_id,tariff_id) VALUES($1,$2,$3,$4)',
    [legacyVersion, productId, model, tariff]);
  await pool.query("UPDATE plan_versions SET publication_status='PUBLISHED',published_at=now() WHERE id=$1", [legacyVersion]);
  const disabledCategory = await category('Danh mục ẩn');
  const disabledCategoryProduct = await product(disabledCategory, 'Sản phẩm ẩn');
  await plan(disabledCategoryProduct, await tier(disabledCategoryProduct, 'Dịch vụ ẩn'), 'Gói ẩn', 900, 40);
  await pool.query("UPDATE categories SET status='DISABLED' WHERE id=$1", [disabledCategory]);
  await category('Danh mục rỗng');
  for (const letter of 'BCDEFG') {
    const next = await product(await category('Danh mục ' + letter), 'Sản phẩm ' + letter);
    await plan(next, await tier(next, 'Dịch vụ'), 'Gói', 3600, 52);
  }

  await pool.query("INSERT INTO source_provider_policies VALUES ('catalog','reviewed','ORGANIZATION',3600,60,false,true)");
  await pool.query("INSERT INTO source_adapter_policies VALUES ('catalog','reviewed','direct',1,$1,true)", [publicEndpoint]);
  const { SourceCredentials } = await import('../dist/sources/credentials.js');
  const credentials = new SourceCredentials();
  const time = seconds => new Date(Date.now() + seconds * 1000);
  async function source(resource, versions, expiry, { type = 'MANUAL', inherit = false } = {}) {
    const id = randomUUID();
    const encrypted = credentials.encrypt('synthetic-catalog-' + id, id);
    await pool.query('SELECT source_import_unverified($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',
      [id, 'Private Source ' + resource, 'fixture', publicEndpoint, type, ['catalog-upstream'], time(expiry),
        100, encrypted.credential, encrypted.nonce, encrypted.auth_tag, encrypted.key_version, encrypted.fingerprint]);
    await pool.query("SELECT source_associate_identity($1,'catalog','reviewed','ORGANIZATION','Account',$2,'direct',1,$3)",
      [id, resource, actor]);
    if (!versions.length) return id;
    const profile = await value(`SELECT source_submit_profile($1,$2,$3,'{}',NULL,NULL,$4,$5,$6,$7) AS result`,
      [id, productId, versions, time(120000), inherit ? [] : [model], inherit ? [] : ['catalog-upstream'], actor]);
    for (const kind of ['IDENTITY', 'INDEPENDENCE', 'PRODUCT_TIER', inherit ? 'RESPONSES_PROTOCOL' : 'MODEL_MAPPINGS', 'AGENT_CAPABILITY',
      'ALLOWANCE_RESET', 'SOURCE_VALIDITY', 'COMMERCIAL_AUTHORIZATION']) {
      await pool.query("SELECT source_submit_evidence($1,$2,$3,'OWNER_REVIEW',$4,$5,$6,$7)",
        [id, profile, kind, createHash('sha256').update(kind).digest('hex'), time(-2), time(1800), actor]);
    }
    await pool.query("SELECT source_review_profile($1,$2,'APPROVED','REVIEWED',$3)", [id, profile, actor]);
    return id;
  }
  const manual = await source('shared', [eligible.version], 120000);
  const alias = await source('shared', [eligible.version], 120000, { type: 'EXTERNAL_PURCHASED' });
  const short = await source('short', [eligible.version], 86560);
  await source('unreviewed', [], 120000);
  const allocatedSource = await source('allocatable', [allocatable.version], 120000);
  const inheritedSource = await source('inherited', [inherited.version], 120000, { inherit: true });
  return { categoryId, productId, tierId, otherTier, disabledCategory, eligible, retired, allocatable,
    inherited, manual, alias, short, allocatedSource, inheritedSource };
}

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

test('Telegram polling, PostgreSQL catalog, identity and Admin Customer lifecycle', { timeout: 90000 }, async t => {
  Object.assign(process.env, {
    NODE_ENV: 'test', UPSTREAM_BASE_URL: 'http://127.0.0.1:1/v1', UPSTREAM_API_KEY: 'synthetic-test',
    API_KEY_HASH_SECRET: 'synthetic-telegram-test-hash-secret', GATEWAY_EXECUTION_MODE: 'off',
    TELEGRAM_BOT_ENABLED: 'true', TELEGRAM_BOT_SUPPORT_CONTACT: 'Support test',
  });
  const token = ['123456', randomBytes(27).toString('base64url')].join(':');
  process.env.TELEGRAM_BOT_TOKEN = token;
  const db = await database({ migrateSchema: false });
  const apps = new Set();
  const pools = [];
  try {
    await migrateThrough(t, db.pool, 40);
    const rolePassword = randomBytes(24).toString('hex');
    for (const role of ['source_admin', 'gateway_runtime']) {
      await db.pool.query(`CREATE ROLE ${role} LOGIN NOINHERIT PASSWORD '${rolePassword}'`);
    }
    for (const file of ['least-privilege.sql', 'source-admin-privileges.sql']) {
      await db.pool.query(await readFile('deploy/' + file, 'utf8'));
    }
    const roleUrl = role => {
      const url = new URL(db.url);
      url.username = role;
      url.password = rolePassword;
      return url.href;
    };
    const { validateAdminPrivileges, validateGatewayPrivileges } = await import('../dist/admin/privileges.js');
    const adminPool = new Pool({ connectionString: roleUrl('source_admin') });
    const runtime = new Pool({ connectionString: roleUrl('gateway_runtime') });
    pools.push(adminPool, runtime);
    await validateAdminPrivileges(adminPool);
    await validateGatewayPrivileges(runtime);
    await assert.rejects(validateAdminPrivileges(adminPool, true), /requires migration 041/);
    const { migrate } = await import('../dist/database/migrate.js');
    await migrate(db.pool);
    await migrate(db.pool);
    process.env.ADMIN_DATABASE_URL = roleUrl('source_admin');
    process.env.DATABASE_URL = roleUrl('gateway_runtime');
    process.env.SOURCE_PUBLIC_BASE_URLS = JSON.stringify([publicEndpoint]);

    const { bootstrapAdmin } = await import('../dist/admin/auth.js');
    const login = 'telegram-test@example.test';
    const password = 'Synthetic-test-password-for-telegram';
    const actor = await bootstrapAdmin(db.pool, login, password);

    const { Api, Bot, GrammyError, HttpError } = await import('grammy');
    const pending = [], replies = [], edits = [], acknowledgments = [], polls = [];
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
    let editFailure;
    t.mock.method(Api.prototype, 'editMessageText', async (chat, message, text, options) => {
      if (editFailure) throw new GrammyError('synthetic edit failure', { error_code: 400, description: editFailure }, 'editMessageText', {});
      edits.push({ chat, message, text, options });
    });
    const invoice = t.mock.method(Api.prototype, 'sendInvoice', () => assert.fail('Unexpected invoice'));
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
    const { ShopCatalog } = await import('../dist/catalog/shop-catalog.js');
    const { UpstreamPolicy } = await import('../dist/sources/upstream-policy.js');
    const upstream = ['request', 'fetchSourceModels', 'fetchValidationModels'].map(method =>
      t.mock.method(UpstreamPolicy.prototype, method, () => assert.fail('Unexpected upstream traffic')));
    const createCustomer = t.mock.method(TelegramCustomers.prototype, 'resolveOrCreate');
    async function start() {
      const app = await createApp();
      apps.add(app);
      await app.listen(0, '127.0.0.1');
      assert.equal((await fetch((await app.getUrl()) + '/health')).status, 200);
      assert.equal((await fetch((await app.getUrl()) + '/ready')).status, 503);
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
    function callback(from, data, { type = 'private', stale = false, id = data, message = 1 } = {}) {
      return { update_id: ++updateId, callback_query: { id, from, data, chat_instance: 'test',
        message: { message_id: message, date: stale ? 0 : 1, chat: { type, id: type === 'private' ? from.id : -123 } } } };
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
    assert.match(edits.at(-1).text, /chưa có danh mục/);
    await deliver(callback(user(first), 'tns:packages'));
    assert.match(replies.at(-1).text, /xem gói của bạn chưa có/);
    await deliver(callback(user(first), 'tns:orders'));
    assert.match(replies.at(-1).text, /xem đơn hàng của bạn chưa có/);
    await deliver(callback(user(first), 'tns:guide'));
    assert.match(replies.at(-1).text, /Dùng \/start/);
    await deliver(callback(user(first), 'tns:support'));
    assert.match(replies.at(-1).text, /Support test/);
    await deliver(callback(user(first), 'tns:home', { id: 'expired' }));
    const last = edits.at(-1);
    assert.equal(last.options.reply_markup.inline_keyboard.length, 5);
    const lastReply = replies.at(-1);
    await deliver(callback(user(first), 'tns:orders', { stale: true }));
    assert.match(acknowledgments.at(-1).text, /không còn hiệu lực/);
    await deliver(callback(user(first), unrelated.id));
    assert.equal(replies.at(-1), lastReply);
    assert.match(acknowledgments.at(-1).text, /không còn hiệu lực/);

    const customers = app.get(TelegramCustomers);
    const concurrentBot = new Bot(token, { botInfo: bot });
    registerTelegramMenu(concurrentBot, id => customers.lookup(id), app.get(ShopCatalog), 'Support test', new AbortController().signal);
    const visitor = user(second, 'concurrent_visitor');
    const replyCount = replies.length;
    await Promise.all([
      command(visitor, '/menu'), command(visitor, '/help'), command(visitor, '/start'),
      command(visitor, '/start'), callback(visitor, 'tns:shop'), callback(visitor, 'tns:home'),
    ].map(update => concurrentBot.handleUpdate(update)));
    assert.equal(replies.length, replyCount + 4);
    assert.equal(await customers.lookup(String(first)), undefined);
    assert.equal(await customers.lookup(String(second)), undefined);
    assert.deepEqual(await customersAndIdentities(), visitorBaseline);
    assert.equal(createCustomer.mock.callCount(), 0);
    for (const table of ['commerce_orders', 'commerce_order_events', 'commerce_payment_facts', 'commerce_payment_events',
      'commerce_fulfillments', 'commerce_delivery_keys', 'entitlements', 'source_assignments', 'api_keys']) {
      assert.equal((await db.pool.query('SELECT count(*)::int FROM ' + table)).rows[0].count, 0, table);
    }

    const fixture = await catalogFixture(db.pool, actor.id);
    const catalog = app.get(ShopCatalog);
    const stock = async plan => (await adminPool.query('SELECT commerce_public_stock($1,$2) AS result',
      [plan.id, [publicEndpoint]])).rows[0].result.stockQuantity;
    assert.equal(await stock(fixture.eligible), 1, 'aliases share one eligible allowance');
    assert.deepEqual(await catalog.products(fixture.disabledCategory, 0), []);
    const noApprovedEndpoint = new ShopCatalog({ pool: adminPool }, new UpstreamPolicy({ SOURCE_PUBLIC_BASE_URLS: '[]' }));
    assert.equal((await noApprovedEndpoint.package(fixture.tierId, fixture.eligible.version)).available, false);
    const snapshot = async () => Object.fromEntries(await Promise.all([
      'clients', 'telegram_customer_identities', 'commerce_orders', 'commerce_order_events', 'commerce_payment_facts',
      'commerce_payment_events', 'commerce_fulfillments', 'commerce_delivery_keys', 'source_assignments',
      'entitlements', 'api_keys', 'credit_ledger', 'credit_reservations',
    ].map(async table => {
      const { rows } = await db.pool.query(
        `SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY to_jsonb(r)::text),'[]') AS data FROM ${table} r`);
      return [table, rows[0].data];
    })));
    const shoppingBaseline = await snapshot();
    const buttons = () => edits.at(-1).options.reply_markup.inline_keyboard.flat();
    const button = matcher => {
      const match = buttons().find(item => matcher.test(item.text));
      assert.ok(match, String(matcher));
      assert.ok(Buffer.byteLength(match.callback_data) <= 64);
      return match.callback_data;
    };
    const click = async (data, options) => {
      await deliver(callback(user(second), data, options));
      return edits.at(-1);
    };
    await click('tns:shop');
    assert.match(edits.at(-1).text, /🛒 Danh mục AI Agent/);
    assert.equal(buttons().filter(item => item.text.startsWith('Danh mục ')).length, 6);
    const categoryAction = button(/^Danh mục A$/);
    await click(button(/Trang sau/));
    assert.deepEqual(buttons().filter(item => item.text.startsWith('Danh mục ')).map(item => item.text), ['Danh mục G']);
    await click(button(/Trang trước/));
    await click(categoryAction);
    assert.deepEqual(buttons().slice(0, 2).map(item => item.text), ['Sản phẩm A', 'Sản phẩm B']);
    const productAction = button(/^Sản phẩm A$/);
    const otherProductAction = button(/^Sản phẩm B$/);
    const mismatched = productAction.split(':');
    mismatched[3] = Buffer.from(fixture.disabledCategory.replaceAll('-', ''), 'hex').toString('base64url');
    const invalidParent = await click(mismatched.join(':'));
    assert.match(invalidParent.text, /chưa có cấp dịch vụ/);
    assert.equal(await click(mismatched.join(':') + '!'), invalidParent);
    assert.match(acknowledgments.at(-1).text, /không còn hiệu lực/);
    await click(productAction);
    assert.deepEqual(buttons().slice(0, 2).map(item => item.text), ['Dịch vụ A', 'Dịch vụ B']);
    const tierAction = button(/^Dịch vụ A$/);
    const otherTierAction = button(/^Dịch vụ B$/);
    await click(otherProductAction);
    assert.ok(button(/^Dịch vụ riêng$/));
    await click(tierAction);
    assert.equal(buttons().length, 4);
    assert.match(buttons()[0].text, /Gói chính.*9\.007\.199\.254\.740\.993.*Còn hàng/);
    assert.match(buttons()[1].text, /Gói hết nguồn.*42.*Hết hàng/);
    const detail = button(/^Gói chính/);
    const noStockDetail = button(/^Gói hết nguồn/);
    const fakeTier = detail.split(':');
    fakeTier[3] = otherTierAction.split(':')[4];
    assert.match((await click(fakeTier.join(':'))).text, /đã thay đổi/);
    assert.match((await click(noStockDetail)).text, /theo nguồn tương thích/);
    assert.ok(!buttons().some(item => /Mua gói này/.test(item.text)));
    const repliesBeforeDetail = replies.length;
    const packageView = await click(detail);
    assert.equal(packageView.message, 1);
    assert.match(packageView.text, /Thời hạn: 1 ngày 1 phút 1 giây/);
    assert.match(packageView.text, /9\.007\.199\.254\.740\.993 Stars \(XTR\)/);
    assert.match(packageView.text, /Mô tả gói thử/);
    assert.match(packageView.text, /Restricted TNS API Key và Gateway Base URL/);
    assert.doesNotMatch(packageView.text, /Private Source|example\.test|catalog-model/);
    const purchase = button(/Mua gói này/);
    assert.match((await click(purchase)).text, /Thanh toán chưa có trên bot/);
    assert.match((await click(purchase)).text, /Thanh toán chưa có trên bot/);
    assert.equal(replies.length, repliesBeforeDetail);
    assert.match((await click(button(/Quay lại/))).text, /Thời hạn/);
    assert.match((await click(button(/Quay lại/))).text, /Chọn gói/);
    assert.match((await click(button(/Về menu chính/))).text, /Chào mừng/);

    editFailure = 'Bad Request: message is not modified';
    await click(detail);
    assert.equal(replies.length, repliesBeforeDetail);
    editFailure = "Bad Request: message can't be edited";
    await click(detail, { message: 20 });
    await click(detail, { message: 20 });
    assert.equal(replies.length, repliesBeforeDetail + 1);
    assert.match(replies.at(-1).text, /Gói chính/);
    editFailure = undefined;
    assert.deepEqual(await snapshot(), shoppingBaseline);

    await click(otherTierAction);
    const retiredButton = button(/^Gói nghỉ/);
    const allocationButton = button(/^Gói cấp riêng/);
    const inheritedButton = button(/^Gói theo nguồn/);
    assert.match((await click(inheritedButton)).text, /Còn hàng/);
    await db.pool.query('SELECT source_disable($1)', [fixture.inheritedSource]);
    assert.match((await click(inheritedButton)).text, /Hết hàng/);
    await db.pool.query('SELECT catalog_retire_version($1,$2)', [fixture.retired.id, fixture.retired.version]);
    assert.match((await click(retiredButton)).text, /đã thay đổi/);
    await db.pool.query('REVOKE EXECUTE ON FUNCTION public.commerce_public_stock(uuid,text[]) FROM source_admin');
    try {
      assert.match((await click(detail)).text, /tạm thời không truy cập được/);
      assert.doesNotMatch(edits.at(-1).text, /Hết hàng/);
    } finally {
      await db.pool.query('GRANT EXECUTE ON FUNCTION public.commerce_public_stock(uuid,text[]) TO source_admin');
    }
    assert.deepEqual(await snapshot(), shoppingBaseline);

    const order = (await db.pool.query('SELECT commerce_checkout_operational($1,$2,$3,$4) AS result',
      [unrelated.id, fixture.eligible.version, 'synthetic-catalog-reservation', [publicEndpoint]])).rows[0].result;
    assert.equal(order.outcome, 'RESERVED');
    assert.equal(order.sourceId, fixture.manual);
    assert.notEqual(order.sourceId, fixture.alias);
    assert.notEqual(order.sourceId, fixture.short);
    const grant = (await db.pool.query('SELECT commerce_grant_complimentary($1,$2,$3,$4,$5,$6,$7,$8) AS result',
      [unrelated.id, fixture.allocatable.version, fixture.allocatedSource, randomUUID(), 'Catalog test allocation',
        randomUUID(), createHash('sha256').update(randomUUID()).digest('hex'), [publicEndpoint]])).rows[0].result;
    assert.equal(grant.outcome, 'FULFILLED');
    const claimedBaseline = await snapshot();
    assert.match((await click(purchase)).text, /Hết hàng/);
    assert.match((await click(allocationButton)).text, /Hết hàng/);
    assert.equal(await stock(fixture.eligible), 0);
    assert.deepEqual(await snapshot(), claimedBaseline);
    await fixture.eligible.publish(81);
    assert.match((await click(detail)).text, /đã thay đổi/);
    assert.match((await click(purchase)).text, /đã thay đổi/);
    await click(tierAction);
    assert.match(buttons().find(item => /^Gói chính/.test(item.text)).text, /⭐ 81/);
    assert.notEqual(button(/^Gói chính/), detail);
    assert.deepEqual(await snapshot(), claimedBaseline);
    assert.equal((await catalog.packages(fixture.productId, fixture.otherTier, 0)).length, 2);
    assert.equal(invoice.mock.callCount(), 0);
    assert.ok(upstream.every(mock => mock.mock.callCount() === 0));
    assert.equal(createCustomer.mock.callCount(), 0);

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
    await deliver(callback(user(first), detail));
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

    await assert.rejects(runtime.query('SELECT * FROM telegram_customer_identities'), { code: '42501' });
    await assert.rejects(adminPool.query('SELECT created_at FROM telegram_customer_identities'), { code: '42501' });
    await validateAdminPrivileges(adminPool, true);
    await validateGatewayPrivileges(runtime);
    const relation = 'public.telegram_customer_identities';
    for (const [permission, role, validate] of [
      ['SELECT', 'source_admin', () => validateAdminPrivileges(adminPool)],
      ['UPDATE (customer_id)', 'source_admin', () => validateAdminPrivileges(adminPool)],
      ['DELETE, TRUNCATE, TRIGGER, MAINTAIN', 'source_admin', () => validateAdminPrivileges(adminPool)],
      ['SELECT (customer_id)', 'gateway_runtime', () => validateGatewayPrivileges(runtime)],
      ['SELECT (created_at)', 'PUBLIC', () => validateGatewayPrivileges(runtime)],
      ['TRUNCATE', 'PUBLIC', () => validateAdminPrivileges(adminPool)],
    ]) {
      await db.pool.query(`GRANT ${permission} ON ${relation} TO ${role}`);
      try { await assert.rejects(validate(), /privileges mismatch|excessive table/); }
      finally { await db.pool.query(`REVOKE ${permission} ON ${relation} FROM ${role}`); }
    }
    await db.pool.query(`GRANT SELECT (customer_id) ON ${relation} TO source_admin WITH GRANT OPTION`);
    await assert.rejects(validateAdminPrivileges(adminPool), /column privileges mismatch/);
    await db.pool.query(`REVOKE GRANT OPTION FOR SELECT (customer_id) ON ${relation} FROM source_admin`);
    await db.pool.query('CREATE ROLE identity_other_owner NOLOGIN');
    await db.pool.query(`ALTER TABLE ${relation} OWNER TO identity_other_owner`);
    await assert.rejects(validateGatewayPrivileges(runtime), /excessive table/);
    await db.pool.query(`ALTER TABLE ${relation} OWNER TO CURRENT_USER`);
    await db.pool.query("UPDATE schema_migrations SET checksum=repeat('0',64) WHERE version LIKE '041%'");
    await assert.rejects(validateGatewayPrivileges(runtime), /recorded migration 041 checksum/);
    const identityBytes = await readFile('migrations/041_telegram_customer_identity.sql');
    await db.pool.query("UPDATE schema_migrations SET checksum=$1 WHERE version LIKE '041%'",
      [createHash('sha256').update(identityBytes).digest('hex')]);
    await db.pool.query('REVOKE INSERT (telegram_user_id,customer_id) ON telegram_customer_identities FROM source_admin');
    await assert.rejects(validateAdminPrivileges(adminPool), /column privileges mismatch/);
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
    await Promise.all(pools.map(pool => pool.end()));
    await db.close();
  }
});
