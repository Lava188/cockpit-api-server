const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { Pool } = require('pg');
const { GrammyError } = require('grammy');
const { database } = require('./helpers.cjs');
const { migrateThrough, assertCurrentMigrationHistory } = require('./migration-checkpoint.cjs');
const { acceptanceCatalog, catalogFixture, publicEndpoint } = require('./fixtures/telegram-catalog.cjs');

test('Telegram fulfillment, delivery and credential recovery on disposable PostgreSQL', { timeout: 90000 }, async t => {
  const db = await database({ name: 'shop_tns_telegram_test', migrateSchema: false });
  const pools = [];
  t.after(async () => {
    try { await Promise.all(pools.map(pool => pool.end())); } finally { await db.close(); }
  });
  const owner = db.pool;
  const value = async (connection, sql, values = []) => (await connection.query(sql, values)).rows[0]?.result;
  const scalar = (sql, values) => value(owner, sql, values);
  await migrateThrough(t, owner, 42);
  const history = async () => (await owner.query('SELECT * FROM schema_migrations ORDER BY version')).rows;
  const historical = await history();
  const actor = await scalar(`INSERT INTO admin_users(id,login,password_hash,display_name)
    VALUES(gen_random_uuid(),'fulfillment-fixture@example.test','synthetic-fixture','Fixture admin') RETURNING id AS result`);
  const approved = [publicEndpoint];
  const legacy = await catalogFixture(owner,actor);
  const legacyBot = '699', legacyBuyer = '775000';
  const reserved = await scalar('SELECT telegram_reserve($1,$2,$3,$4,$5) AS result',
    [legacyBot,legacyBuyer,legacy.inherited.version,'ABCDEFGHIJKLMNOP',approved]);
  assert.equal(await scalar('SELECT telegram_dispatch($1,NULL) AS result',[reserved.id]),true);
  assert.equal(await scalar('SELECT telegram_dispatch($1,1) AS result',[reserved.id]),true);
  assert.equal(await scalar("SELECT telegram_authorize($1,$2,$3,'legacy-precheckout',49,'XTR',$4) AS result",
    [legacyBot,legacyBuyer,reserved.id,approved]),true);
  const legacyObserved = await scalar("SELECT telegram_observe('test',$1,'legacy-update',$2) AS result",[legacyBot,{
    origin:'update',buyer:legacyBuyer,payload:'tns1_' + reserved.id,amount:'49',fraction:'0',currency:'XTR',
    charge:'legacy-verified-charge',time:Math.floor(Date.now()/1000),eligible:true,
  }]);
  assert.equal(legacyObserved.state,'MATCHED');
  const { ClientsRepository } = await import('../dist/clients/clients.module.js');
  const legacyCustomer = await new ClientsRepository().create(owner,'Legacy test buyer');
  await owner.query('INSERT INTO telegram_customer_identities(telegram_user_id,customer_id) VALUES($1,$2)',[legacyBuyer,legacyCustomer]);
  assert.equal(await scalar('SELECT telegram_attach_payment($1,$2) AS result',[reserved.id,legacyCustomer]),true);
  const paidSnapshot = () => scalar(`SELECT jsonb_build_array(to_jsonb(o),to_jsonb(p),to_jsonb(m)) AS result
    FROM commerce_orders o JOIN commerce_payment_facts p ON p.order_id=o.id
    JOIN telegram_payment_observations m ON m.order_id=o.id WHERE o.id=$1`,[reserved.id]);
  const preMigrationPaid = await paidSnapshot();
  const runtime = {};
  for (const role of ['source_admin','gateway_runtime']) {
    const password = randomBytes(24).toString('hex');
    await owner.query(`CREATE ROLE ${role} LOGIN NOINHERIT PASSWORD '${password}'`);
    const url = new URL(db.url);
    url.username = role;
    url.password = password;
    runtime[role] = url.href;
  }
  for (const grants of ['least-privilege.sql','source-admin-privileges.sql']) {
    await owner.query(await readFile('deploy/' + grants, 'utf8'));
  }
  const { migrate } = await import('../dist/database/migrate.js');
  await migrateThrough(t,owner,43);
  const beforeSelfService = await history();
  assert.deepEqual(await paidSnapshot(),preMigrationPaid);
  await migrateThrough(t,owner,44);
  const beforeSourceStatus = await history();
  const admin = new Pool({ connectionString: runtime.source_admin });
  const second = new Pool({ connectionString: runtime.source_admin });
  const gateway = new Pool({ connectionString: runtime.gateway_runtime });
  pools.push(admin,second,gateway);
  const { validateAdminPrivileges, validateGatewayPrivileges } = await import('../dist/admin/privileges.js');
  await assert.rejects(validateAdminPrivileges(admin,true,true,true), /requires migration 045/);
  await migrate(owner);
  await migrate(owner);
  assertCurrentMigrationHistory(await history(),beforeSourceStatus);
  assertCurrentMigrationHistory(await history(),beforeSelfService);
  assertCurrentMigrationHistory(await history(),historical);
  assert.deepEqual(await paidSnapshot(),preMigrationPaid);
  await validateAdminPrivileges(admin,true,true,true);
  await validateGatewayPrivileges(gateway);
  await assert.rejects(gateway.query("SELECT telegram_customer_packages(700,775001,'test',NULL,NULL,0,'off','{}')"), {code:'42501'});
  for (const role of [admin, gateway]) {
    await assert.rejects(role.query('DELETE FROM telegram_credential_deliveries'), { code: '42501' });
    await assert.rejects(role.query('SELECT telegram_test_database()'), { code: '42501' });
  }
  await assert.rejects(gateway.query('SELECT * FROM telegram_lease_fulfillment(700)'), { code: '42501' });
  await owner.query('GRANT UPDATE(state) ON telegram_credential_deliveries TO gateway_runtime');
  await assert.rejects(validateGatewayPrivileges(gateway), /column privileges mismatch/);
  await owner.query('REVOKE UPDATE(state) ON telegram_credential_deliveries FROM gateway_runtime');
  await owner.query('GRANT EXECUTE ON FUNCTION telegram_expire_deliveries(bigint) TO PUBLIC');
  await assert.rejects(validateAdminPrivileges(admin,true,true), /function privileges mismatch/);
  await owner.query('REVOKE ALL ON FUNCTION telegram_expire_deliveries(bigint) FROM PUBLIC');

  await assert.rejects(gateway.query("SELECT telegram_customer_orders(700,775001,'test',NULL,0)"), {code:'42501'});
  await assert.rejects(gateway.query('SELECT telegram_claim_notification(700)'), {code:'42501'});
  await assert.rejects(gateway.query("SELECT telegram_fulfillment_retry_request(gen_random_uuid(),gen_random_uuid(),'{}')"), {code:'42501'});
  await assert.rejects(admin.query('SELECT * FROM telegram_notifications'), {code:'42501'});
  await owner.query('GRANT SELECT ON public.telegram_notifications TO gateway_runtime');
  await assert.rejects(validateGatewayPrivileges(gateway), /column privileges mismatch/);
  await owner.query('REVOKE SELECT ON public.telegram_notifications FROM gateway_runtime');
  assert.equal(await scalar("SELECT count(*)::int AS result FROM telegram_notifications WHERE kind='PAYMENT'"),0,
    'pre-044 payment cannot receive a duplicate inline notice');

  const oldLease = (await admin.query('SELECT * FROM telegram_lease_fulfillment($1)',[legacyBot])).rows[0];
  assert.equal(oldLease.order_id,reserved.id);
  const oldResult = await value(admin,'SELECT telegram_fulfill($1,$2,$3,$4,$5,$6) AS result',
    [legacyBot,reserved.id,oldLease.lease_token,randomUUID(),randomBytes(32).toString('hex'),approved]);
  assert.equal(oldResult.reason,'COMPATIBILITY_LOST');
  assert.deepEqual(await paidSnapshot(),preMigrationPaid);
  const fixture = await acceptanceCatalog(owner, actor, 24, true);
  await owner.query('INSERT INTO telegram_reminder_policy VALUES(1200,600,120)'); // disposable 20-minute acceptance fixture

  assert.equal((await value(admin,'SELECT commerce_public_stock($1,$2) AS result',[fixture.plan,approved])).stockQuantity,0);
  assert.equal((await value(admin,'SELECT telegram_test_stock($1,$2) AS result',[fixture.plan,approved])).stockQuantity,24);

  const botId = '700', buyer = '775001', rival = '775002', gatewayUrl = 'http://127.0.0.1:3000/v1';
  const settings = {
    TELEGRAM_BOT_ENVIRONMENT: 'test', GATEWAY_EXECUTION_MODE: 'off',
    CUSTOMER_GATEWAY_BASE_URL: gatewayUrl, TELEGRAM_BOT_SUPPORT_CONTACT: 'Test support',
    API_KEY_HASH_SECRET: randomBytes(32).toString('hex'),
  };
  const config = { get: key => settings[key], getOrThrow: key => settings[key] };
  const { TelegramPayments } = await import('../dist/telegram/telegram-payments.js');
  const { TelegramFulfillment } = await import('../dist/telegram/telegram-fulfillment.js');
  const { TelegramSelfService, parseSelfService } = await import('../dist/telegram/telegram-self-service.js');
  const { TelegramNotifications } = await import('../dist/telegram/telegram-notifications.js');
  const { CommerceReads } = await import('../dist/admin/commerce.js');
  const { TelegramCustomers } = await import('../dist/telegram/telegram-customers.js');
  const { ApiKeysRepository } = await import('../dist/api-keys/api-keys.module.js');
  const { validateConfig } = await import('../dist/config.js');
  const keys = new ApiKeysRepository({ pool: gateway },config);
  const policy = { approvedPublicHttps: () => approved };
  const signal = new AbortController().signal;
  let loseFulfillmentCommit = false;
  function databaseService(pool) {
    return { pool, async transaction(run) {
      const client = await pool.connect();
      let fulfillment = false;
      try {
        await client.query('BEGIN');
        const result = await run({ query: (sql, params) => {
          fulfillment ||= sql.includes('public.telegram_fulfill(');
          return client.query(sql, params);
        } });
        await client.query('COMMIT');
        if (fulfillment && loseFulfillmentCommit) {
          loseFulfillmentCommit = false;
          throw new Error('synthetic lost COMMIT reply');
        }
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally { client.release(); }
    } };
  }
  let event = 0;
  let invoice;
  let precheckoutAccepted;
  let sendBehavior;
  const sends = [];
  const rawByMessage = new Map();
  const bot = { botInfo: { id: +botId }, api: {
    async sendInvoice(_chat, _title, _description, payload) { invoice = payload; return { message_id: ++event }; },
    async answerPreCheckoutQuery(_query, answer) { precheckoutAccepted = answer; },
    async sendMessage(chat, message, options) {
      const raw = message.match(/gw_[A-Za-z0-9_-]{43}/)?.[0];
      if (!raw) return { message_id: ++event };
      assert.equal(options.protect_content,true);
      assert.ok(message.includes(gatewayUrl) && message.includes('Gói thử không chạy suy luận AI.'));
      assert.ok(!message.includes(publicEndpoint));
      const reference = /Đơn hàng: ([0-9A-F]{20})/.exec(message)[1];
      const { rows: [state] } = await owner.query(`SELECT o.status,d.state,o.customer_id
        FROM telegram_checkouts t JOIN commerce_orders o ON o.id=t.order_id
        JOIN telegram_credential_deliveries d ON d.order_id=o.id
        WHERE t.customer_reference=$1 ORDER BY d.generation DESC LIMIT 1`, [reference]);
      assert.deepEqual([state.status,state.state], ['FULFILLED','SENDING']);
      assert.ok((await keys.authenticate(raw))?.clientId === state.customer_id);
      const id = ++event;
      sends.push({ chat, reference, id });
      rawByMessage.set(id,raw);
      if (sendBehavior === 'reject') throw new GrammyError('Mock rejection',{ error_code:403,description:'blocked' },'sendMessage',{});
      if (sendBehavior === 'timeout') throw new Error('synthetic send timeout');
      return { message_id: id };
    },
  } };
  const service = databaseService(admin);
  const customers = new TelegramCustomers(service,new ClientsRepository());
  const payments = new TelegramPayments(service,customers,policy).bind(bot,'test',true,randomBytes(32).toString('hex'),signal);
  const worker = (pool = admin) => new TelegramFulfillment(databaseService(pool),keys,policy,config).bind(bot,signal);
  const user = id => ({ id:+id,is_bot:false });
  const orderRow = async id => (await owner.query('SELECT * FROM commerce_orders WHERE id=$1',[id])).rows[0];
  const deliveryRows = async id => (await owner.query('SELECT * FROM telegram_credential_deliveries WHERE order_id=$1 ORDER BY generation',[id])).rows;
  const work = id => scalar('SELECT reason AS result FROM telegram_fulfillment_work WHERE order_id=$1',[id]);
  const send = async (payload, who, charge, amount = 1) => {
    const date = Math.floor(Date.now()/1000);
    const update = { update_id:++event, message:{ date, from:user(who),chat:{ type:'private', id:+who },
      successful_payment:{ invoice_payload:payload,telegram_payment_charge_id:charge,currency:'XTR',total_amount:amount } } };
    await payments.successful(update);
    return update;
  };
  async function checkout(who = buyer, { authorized = true, paid = true, version = fixture.version } = {}) {
    invoice = undefined;
    await payments.confirm(who,payments.confirmation(who,version));
    assert.ok(invoice);
    const payload = invoice, id = payload.slice(5);
    if (authorized) {
      await payments.precheckout({ id:'query-' + id,from:user(who),currency:'XTR',invoice_payload:payload,total_amount:1 });
      assert.equal(precheckoutAccepted,true);
    }
    const update = paid ? await send(payload,who,'charge-' + id) : undefined;
    await payments.maintain(false);
    const reference = await scalar('SELECT customer_reference AS result FROM telegram_checkouts WHERE order_id=$1',[id]);
    return { id, payload, update, reference };
  }
  const count = name => scalar(`SELECT count(*)::int AS result FROM ${name}`);
  const receipt = async id => (await owner.query(`SELECT f.*,e.starts_at,e.expires_at,k.policy_type,k.preferred_entitlement_id
    FROM commerce_fulfillments f JOIN entitlements e ON e.id=f.entitlement_id
    JOIN api_keys k ON k.id=f.initial_key_id WHERE f.order_id=$1`,[id])).rows[0];
  const stale = async id => owner.query(`UPDATE telegram_credential_deliveries SET created_at=clock_timestamp()-interval '2 minutes',
    attempted_at=CASE WHEN attempted_at IS NOT NULL THEN clock_timestamp()-interval '2 minutes' END WHERE order_id=$1`,[id]);
  const cooldown = id => owner.query(`UPDATE telegram_credential_deliveries
    SET resolved_at=clock_timestamp()-interval '2 minutes' WHERE order_id=$1 AND resolved_at IS NOT NULL`,[id]);

  const readOrders = (who, ref = null, offset = 0, realm = 'test', bot = botId) =>
    value(admin,'SELECT telegram_customer_orders($1,$2,$3,$4,$5) AS result',[bot,who,realm,ref,offset]);
  const readPackages = (who, id = null, lifecycle = null) => value(admin,
    "SELECT telegram_customer_packages($1,$2,'test',$3,$4,0,'off',$5) AS result",[botId,who,id,lifecycle,[]]);
  const instantiateSelfService = (pool = admin) => new TelegramSelfService(databaseService(pool),config,policy)
    .bind(botId,'test','synthetic callback signing seed',worker(pool));
  const click = (who, data) => instantiateSelfService()(who,parseSelfService(data));
  const actionOf = (screen, match) => screen.keyboard.inline_keyboard.flat().find(b => match.test(b.text))?.callback_data;
  const recoverPrompt = (who, argument = '') => instantiateSelfService()(who,{ kind:'recover',argument });
  const confirmAction = screen => actionOf(screen,/Xác nhận cấp lại/);
  const confirmCommand = async (who, ref) => {
    const confirmation = confirmAction(await recoverPrompt(who,ref));
    assert.ok(confirmation);
    return click(who,confirmation);
  };
  let firstPurchase, otherPurchase, expiredPurchase, revokedPurchase;
  await t.test('paid authority, atomic worker concurrency, independent purchases, isolation', async () => {
    const unpaid = await checkout(buyer, { authorized:false,paid:false });
    const approvedUnpaid = await checkout(buyer, { paid:false });
    assert.equal((await readOrders(buyer,unpaid.reference))[0].payment,'UNPAID');
    assert.equal((await readOrders(buyer,approvedUnpaid.reference))[0].payment,'VERIFYING');
    assert.deepEqual(await readOrders(rival,unpaid.reference),[]);
    assert.deepEqual(await readOrders(buyer,unpaid.reference,0,'prod'),[]);
    assert.deepEqual(await readOrders(buyer,unpaid.reference,0,'test',legacyBot),[]);
    assert.deepEqual(await readPackages(buyer),[]);
    assert.match((await click(buyer,'tns:orders')).text,/Chưa thanh toán/);
    assert.match((await click(buyer,'tns:s:n:0')).text,/Chưa có tùy chọn/);
    await send('tns1_' + randomUUID(),buyer,'unmatched');
    await worker().maintain();
    assert.deepEqual([await work(unpaid.id),await work(approvedUnpaid.id)],[undefined,undefined]);
    assert.equal(await count('clients'),1,'unpaid and unmatched buyers create no Customers');
    const first = firstPurchase = await checkout();
    const original = await orderRow(first.id);
    assert.equal(original.claim_state,'QUARANTINED');
    assert.equal((await readOrders(buyer,first.reference))[0].fulfillment,'PENDING');
    await Promise.all([worker().maintain(),worker(second).maintain()]);
    const filled = await receipt(first.id);
    assert.equal(filled.customer_id,original.customer_id);
    assert.equal(filled.plan_version_id,fixture.version);
    assert.equal(filled.allowance_id,original.allowance_id);
    assert.equal(filled.source_id,original.source_id);
    assert.equal(filled.starts_at.getTime(),first.update.message.date*1000);
    assert.equal(filled.expires_at-filled.starts_at,1200000);
    assert.equal(filled.policy_type,'RESTRICTED');
    assert.equal(filled.preferred_entitlement_id,filled.entitlement_id);
    assert.equal((await orderRow(first.id)).claim_state,'ALLOCATED');
    assert.equal((await deliveryRows(first.id))[0].state,'TELEGRAM_ACCEPTED');
    assert.equal(sends.filter(message=>message.reference===first.reference).length,1);
    await payments.successful(first.update);
    await worker().maintain();
    assert.equal(await count('entitlements'),1);
    assert.equal(await count('api_keys'),1);
    const another = otherPurchase = await checkout();
    await worker().maintain();
    const independentlyFilled = await receipt(another.id);
    assert.equal(independentlyFilled.customer_id,filled.customer_id);
    assert.notEqual(independentlyFilled.allowance_id,filled.allowance_id);
    assert.notEqual(independentlyFilled.entitlement_id,filled.entitlement_id);
    assert.equal(await count('source_assignments'),2);
    assert.equal(await count('credit_ledger'),0);
    assert.equal(await scalar(`SELECT count(*)::int AS result FROM commerce_payment_facts p JOIN commerce_orders o
      ON o.id=p.order_id WHERE p.verification_method='OWNER_VERIFIED' AND NOT o.synthetic`),0);
    for (const [mode,reason] of [['commercial','EXECUTION_SCOPE'],['internal','EXECUTION_SCOPE'],['off','GATEWAY_OFF']]) {
      const effective = await value(admin,'SELECT admin_effective_access($1,$2,$3,$4,$5) AS result',
        [filled.customer_id,filled.initial_key_id,filled.entitlement_id,mode,approved]);
      assert.deepEqual(effective,{ status:'BLOCKED',reason });
    }
    assert.throws(() => validateConfig({ ...settings, DATABASE_URL:runtime.gateway_runtime,
      ADMIN_DATABASE_URL:runtime.source_admin, TELEGRAM_BOT_ENABLED:'true', TELEGRAM_BOT_TOKEN:'700:'+'A'.repeat(32),
      GATEWAY_EXECUTION_MODE:'commercial' }), /Gateway Off/);
    const snapshot = await value(admin,"SELECT telegram_commerce_read('checkouts',50,0) AS result");
    const listed = snapshot.data.find(row=>row.id===first.id);
    assert.equal(listed.fulfillmentState,'FULFILLED');
    assert.equal(listed.deliveryState,'TELEGRAM_ACCEPTED');
    assert.equal(listed.keyId,filled.initial_key_id);
    assert.equal(listed.fulfillmentAttempts,1);
    assert.equal(JSON.stringify(snapshot).includes(rawByMessage.get(sends[0].id)),false);
  });

  await t.test('owned order and package screens and generation-bound confirmation', async () => {
    const first = firstPurchase;
    const detail = (await readOrders(buyer,first.reference))[0];
    const packageId = detail.packageId;
    const [item] = await readPackages(buyer,packageId);
    assert.deepEqual([detail.amount,detail.currency,detail.payment,detail.fulfillment,detail.delivery],
      ['1','XTR','VERIFIED','FULFILLED','TELEGRAM_ACCEPTED']);
    assert.equal(detail.duration,1200);
    assert.equal(Date.parse(item.startsAt),first.update.message.date*1000);
    assert.equal(Date.parse(item.expiresAt)-Date.parse(item.startsAt),1200000);
    assert.equal(item.access,'GATEWAY_OFF');
    assert.equal(item.sourceAvailable,true);
    assert.equal(item.key.generation,1);
    assert.equal(item.key.masked,(await receipt(first.id)).initial_key_id.slice(-8));
    assert.equal((await readPackages(buyer,null,'ACTIVE')).length,2);
    assert.deepEqual(await readPackages(rival,packageId),[]);
    assert.deepEqual(await readOrders(rival,first.reference),[]);
    assert.equal((await readOrders(buyer)).filter(x=>x.reference===first.reference).length,1);
    const oldOrder = await checkout(buyer,{authorized:false,paid:false});
    const list = await click(buyer,'tns:orders');
    const next = actionOf(list,/Trang sau/);
    assert.ok(next);
    const older = await click(buyer,next);
    assert.ok(actionOf(older,/Trang trước/));
    assert.ok(!older.text.includes(oldOrder.reference));
    assert.match((await click(rival,'tns:s:h:'+first.reference)).text,/Không tìm thấy/);
    const order = await click(buyer,'tns:s:r:'+first.reference);
    const packageAction = actionOf(order,/Xem gói/);
    const packageScreen = await click(buyer,packageAction);
    assert.match(packageScreen.text,/Gói thử nghiệm.*Chưa hỗ trợ suy luận AI/);
    assert.match(packageScreen.text,/Gateway: Đang tắt/);
    assert.match(packageScreen.text,/Nguồn cấp cho gói: Đang hoạt động/);
    assert.match(packageScreen.text,/Còn lại/);
    assert.doesNotMatch(packageScreen.text,/gw_|key_hash|allowance|synthetic-fixture/);
    assert.match((await click(rival,packageAction)).text,/Không tìm thấy/);
    assert.match((await click(buyer,'tns:s:h:'+first.reference)).text,/Không gửi API Key hoặc mật khẩu/);

    await cooldown(first.id);
    const inlineWarning = await click(buyer,'tns:s:w:'+first.reference);
    const warning = await recoverPrompt(buyer,'  '+first.reference.toLowerCase()+'  ');
    assert.equal(inlineWarning.text,warning.text);
    assert.match((await recoverPrompt(rival,first.reference)).text,/Không tìm thấy/);
    assert.match(warning.text,/Khóa cũ sẽ bị thu hồi ngay/);
    assert.equal((await deliveryRows(first.id)).length,1);
    const confirmation = actionOf(warning,/Xác nhận/);
    assert.ok(confirmation && Buffer.byteLength(confirmation)<=64);
    assert.match((await click(rival,confirmation)).text,/Không tìm thấy/);
    assert.match((await click(buyer,confirmation.replace(/:[^:]+$/,':AAAAAAAAAAAAAA'))).text,/Không tìm thấy/);
    const previous = await receipt(first.id);
    const result = await Promise.all([click(buyer,confirmation),instantiateSelfService(second)(buyer,parseSelfService(confirmation))]);
    assert.equal(result.filter(r=>r.text.includes('Telegram đã nhận')).length,1);
    assert.equal((await deliveryRows(first.id)).length,2);
    await cooldown(first.id);
    assert.match((await click(buyer,confirmation)).text,/hết hiệu lực/);
    assert.equal((await deliveryRows(first.id)).length,2);
    assert.deepEqual(await receipt(first.id),previous);
    assert.equal(await scalar('SELECT active AS result FROM api_keys WHERE id=$1',[previous.initial_key_id]),false);
    await confirmCommand(buyer,first.reference);
    assert.equal((await deliveryRows(first.id)).length,3);
    const cooldownPrompt = await recoverPrompt(buyer,first.reference);
    assert.match(cooldownPrompt.text,/đợi ít nhất một phút/);
    assert.equal(confirmAction(cooldownPrompt),undefined);
    assert.equal((await deliveryRows(first.id)).length,3, 'cooldown protects against new explicit operation IDs');
    for (let generation=4; generation<=6; generation++) {
      await cooldown(first.id);
      await confirmCommand(buyer,first.reference);
      assert.equal((await deliveryRows(first.id)).length,generation);
    }
    await cooldown(first.id);
    const cappedPrompt = await recoverPrompt(buyer,first.reference);
    assert.match(cappedPrompt.text,/giới hạn năm lần/);
    assert.equal(confirmAction(cappedPrompt),undefined);
    assert.equal((await deliveryRows(first.id)).length,6);
    assert.match((await click(buyer,'tns:s:r:'+first.reference)).text,/giới hạn năm lần/);
    assert.deepEqual(await receipt(first.id),previous);
    const customer = previous.customer_id;
    await owner.query('UPDATE clients SET active=false WHERE id=$1',[customer]);
    assert.deepEqual(await readOrders(buyer),[]);
    assert.deepEqual(await readPackages(buyer),[]);
    assert.match((await click(buyer,'tns:s:n:0')).text,/Chưa có tùy chọn/);
    await owner.query('UPDATE clients SET active=true WHERE id=$1',[customer]);
  });

  await t.test('historical package Source status uses owned assignment and plan evidence', async () => {
    const historical = await scalar(`SELECT subscription_grant_pending($1,$2,'historical-source-fixture',
      'Historical fixture',$3) AS result`,[legacyCustomer,legacy.allocatable.version,actor]);
    const packageStatus = async () => (await readPackages(legacyBuyer,historical))[0];
    assert.equal(await scalar('SELECT count(*)::int AS result FROM commerce_fulfillments WHERE entitlement_id=$1',[historical]),0);
    assert.equal((await packageStatus()).sourceAvailable,null);
    const command = 'tns:s:d:' + Buffer.from(historical.replaceAll('-',''),'hex').toString('base64url');
    assert.match((await click(legacyBuyer,command)).text,/Nguồn cấp cho gói: Chưa xác định được/);
    // A different customer with a matching Source or an owned unrelated Source supplies no evidence.
    const assignment = randomUUID(), unrelated = randomUUID();
    await owner.query(`INSERT INTO source_assignments(id,client_id,source_id,created_by)
      VALUES($1,$2,$3,'HISTORICAL_FIXTURE'),($4,$5,$6,'HISTORICAL_FIXTURE')`,
      [assignment,(await orderRow(firstPurchase.id)).customer_id,legacy.allocatedSource,unrelated,legacyCustomer,legacy.manual]);
    assert.equal((await packageStatus()).sourceAvailable,null);
    await owner.query("UPDATE source_assignments SET ended_at=clock_timestamp(),ended_by='HISTORICAL_FIXTURE' WHERE id=$1",[assignment]);
    const own = randomUUID();
    const source = legacy.allocatedSource;
    await owner.query("INSERT INTO source_assignments(id,client_id,source_id,created_by) VALUES($1,$2,$3,'HISTORICAL_FIXTURE')",
      [own,legacyCustomer,source]);
    const available = await packageStatus();
    assert.equal(available.sourceAvailable,true);
    assert.equal(available.access,'SUBSCRIPTION_INACTIVE');
    assert.deepEqual(await readPackages(buyer,historical),[]);
    const details = (await click(legacyBuyer,command)).text;
    assert.match(details,/Nguồn cấp cho gói: Đang hoạt động/);
    assert.match(details,/Gateway: Đang tắt/);
    assert.doesNotMatch(details,/Private Source|catalog-upstream/);
    await owner.query("UPDATE sources SET status='DISABLED' WHERE id=$1",[source]);
    assert.equal((await packageStatus()).sourceAvailable,false);
    await owner.query("UPDATE sources SET status='ACTIVE',expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[source]);
    assert.equal((await packageStatus()).sourceAvailable,false);
    await owner.query("UPDATE sources SET expires_at=clock_timestamp()+interval '1 hour' WHERE id=$1",[source]);
    assert.equal((await packageStatus()).sourceAvailable,true);
    await owner.query("UPDATE source_assignments SET ended_at=clock_timestamp(),ended_by='HISTORICAL_FIXTURE' WHERE id=$1",[own]);
    assert.equal((await packageStatus()).sourceAvailable,false);
    await owner.query("INSERT INTO source_assignments(id,client_id,source_id,created_by) VALUES($1,$2,$3,'HISTORICAL_FIXTURE')",
      [randomUUID(),legacyCustomer,source]);
    await scalar(`SELECT subscription_grant_pending($1,$2,'historical-source-ambiguous',
      'Historical fixture',$3) AS result`,[legacyCustomer,legacy.allocatable.version,actor]);
    assert.equal((await packageStatus()).sourceAvailable,null);
  });

  await t.test('conflict and Customer or Source changes preserve payment and claim', async () => {
    const conflict = await checkout();
    await send(conflict.payload,buyer,'conflicting-charge');
    const disabled = await checkout(rival);
    await owner.query('UPDATE clients SET active=false WHERE id=$1',[(await orderRow(disabled.id)).customer_id]);
    const sourceDisabled = await checkout();
    const source = (await orderRow(sourceDisabled.id)).source_id;
    await owner.query("UPDATE sources SET status='DISABLED' WHERE id=$1",[source]);
    const validity = await checkout();
    await owner.query("UPDATE sources SET expires_at=clock_timestamp()+interval '1 minute' WHERE id=$1",[(await orderRow(validity.id)).source_id]);
    const assigned = await checkout();
    await owner.query("INSERT INTO source_assignments(id,client_id,source_id,created_by) VALUES($1,$2,$3,'TEST_FIXTURE')",
      [randomUUID(),(await orderRow(disabled.id)).customer_id,(await orderRow(assigned.id)).source_id]);
    await worker().maintain();
    assert.deepEqual(await Promise.all([conflict,disabled,sourceDisabled,validity,assigned].map(x=>work(x.id))),
      ['PAYMENT_RECONCILIATION','CUSTOMER_DISABLED','SOURCE_DISABLED','COMPATIBILITY_LOST','COMPATIBILITY_LOST']);
    for (const {id} of [conflict,disabled,sourceDisabled,validity,assigned]) {
      assert.equal((await orderRow(id)).status,'PAID_PENDING_FULFILLMENT');
      assert.ok(await scalar('SELECT id AS result FROM commerce_payment_facts WHERE order_id=$1',[id]));
      assert.equal(await receipt(id),undefined);
    }
    const commerce = new CommerceReads(service,policy,keys,config);
    const tokenFor = id => scalar('SELECT lease_token AS result FROM telegram_fulfillment_work WHERE order_id=$1',[id]);
    const paymentBefore = await scalar('SELECT to_jsonb(p) AS result FROM commerce_payment_facts p WHERE order_id=$1',[sourceDisabled.id]);
    const token = await tokenFor(sourceDisabled.id);
    const cq = await commerce.telegram('checkouts',{limit:50});
    assert.equal(cq.data.find(r=>r.id===sourceDisabled.id).retryToken,null);
    assert.equal(cq.data.find(r=>r.id===conflict.id).retryToken,null);
    await assert.rejects(commerce.retryTelegramFulfillment(actor,sourceDisabled.id,{retryToken:token}),{reason:'SOURCE_DISABLED'});
    await assert.rejects(commerce.retryTelegramFulfillment(actor,disabled.id,{retryToken:await tokenFor(disabled.id)}),{reason:'CUSTOMER_DISABLED'});
    await assert.rejects(commerce.retryTelegramFulfillment(actor,conflict.id,{retryToken:await tokenFor(conflict.id)}),{reason:'RETRY_UNAVAILABLE'});
    const claimBefore = (await orderRow(sourceDisabled.id)).allowance_id;
    await owner.query("UPDATE sources SET status='ACTIVE' WHERE id=$1",[source]);
    assert.equal((await commerce.telegram('checkouts',{limit:50})).data.find(r=>r.id===sourceDisabled.id).retryToken,token);
    const adminResults = await Promise.allSettled([
      commerce.retryTelegramFulfillment(actor,sourceDisabled.id,{retryToken:token}),
      new CommerceReads(databaseService(second),policy,keys,config).retryTelegramFulfillment(actor,sourceDisabled.id,{retryToken:token}),
    ]);
    assert.equal(adminResults.filter(result=>result.status==='fulfilled').length,1);
    assert.equal(await receipt(sourceDisabled.id),undefined);
    assert.equal(await scalar("SELECT count(*)::int AS result FROM admin_audit_logs WHERE target_id=$1 AND action='commerce.telegram.fulfillment.retry'",
      [sourceDisabled.id]),1);
    await worker().maintain();
    assert.equal((await receipt(sourceDisabled.id)).allowance_id,claimBefore);
    assert.deepEqual(await scalar('SELECT to_jsonb(p) AS result FROM commerce_payment_facts p WHERE order_id=$1',[sourceDisabled.id]),paymentBefore);
    await assert.rejects(commerce.retryTelegramFulfillment(actor,sourceDisabled.id,{retryToken:token}),{reason:'RETRY_UNAVAILABLE'});

    const invalidClaim = await checkout();
    await owner.query('UPDATE source_readiness SET current_profile_id=NULL WHERE source_id=$1',[(await orderRow(invalidClaim.id)).source_id]);
    const invalidIdentity = await checkout('775003');
    await owner.query('DELETE FROM telegram_customer_identities WHERE telegram_user_id=775003');
    const elapsed = await checkout(buyer,{version:fixture.shortVersion});
    await delay(4100);
    await worker().maintain();
    assert.deepEqual(await Promise.all([invalidClaim,invalidIdentity,elapsed].map(x=>work(x.id))),
      ['INVALID_RESERVED_CLAIM','PAYMENT_RECONCILIATION','SUBSCRIPTION_INTERVAL_ELAPSED']);
    for (const {id} of [invalidClaim,invalidIdentity,elapsed]) {
      assert.ok(await scalar('SELECT id AS result FROM commerce_payment_facts WHERE order_id=$1',[id]));
      assert.equal(await receipt(id),undefined);
    }
  });

  await t.test('rollback retry, lost commit acknowledgment and recovery from missing plaintext', async () => {
    const rolledBack = await checkout();
    await owner.query(`CREATE FUNCTION test_abort_grant() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'synthetic fulfillment rollback'; END $$;
      CREATE TRIGGER test_abort_grant BEFORE INSERT ON telegram_credential_deliveries
        FOR EACH ROW EXECUTE FUNCTION test_abort_grant()`);
    await worker().maintain();
    assert.equal(await work(rolledBack.id),'DATABASE_RETRY');
    assert.equal(await receipt(rolledBack.id),undefined);
    await owner.query('DROP TRIGGER test_abort_grant ON telegram_credential_deliveries');
    await owner.query("UPDATE telegram_fulfillment_work SET next_attempt_at=clock_timestamp() WHERE order_id=$1",[rolledBack.id]);
    await worker().maintain();
    assert.equal((await deliveryRows(rolledBack.id))[0].state,'TELEGRAM_ACCEPTED');

    const interrupted = await checkout();
    const lease = (await admin.query('SELECT * FROM telegram_lease_fulfillment($1)',[botId])).rows[0];
    assert.equal(lease.order_id,interrupted.id);
    await worker(second).maintain();
    assert.equal(await receipt(interrupted.id),undefined);
    await owner.query("UPDATE telegram_fulfillment_work SET next_attempt_at=clock_timestamp() WHERE order_id=$1",[interrupted.id]);
    await worker(second).maintain();
    assert.equal((await deliveryRows(interrupted.id))[0].state,'TELEGRAM_ACCEPTED');

    const lost = await checkout();
    loseFulfillmentCommit = true;
    await worker().maintain();
    assert.equal(await work(lost.id),'FULFILLED');
    assert.equal((await deliveryRows(lost.id))[0].state,'PENDING');
    assert.equal(sends.some(message=>message.reference===lost.reference),false);
    await stale(lost.id);
    await worker(second).maintain();
    assert.equal((await deliveryRows(lost.id))[0].state,'RECOVERY_REQUIRED');
    await cooldown(lost.id);
    assert.ok((await recoverPrompt(buyer)).text.includes(lost.reference));
    assert.equal(confirmAction(await recoverPrompt(rival,lost.reference)),undefined);
    assert.equal((await deliveryRows(lost.id)).length,1);
    const subscriptions = await count('entitlements'), assignments = await count('source_assignments');
    const confirmation = confirmAction(await recoverPrompt(buyer,lost.reference));
    assert.ok(confirmation);
    await Promise.all([click(buyer,confirmation),instantiateSelfService(second)(buyer,parseSelfService(confirmation))]);
    assert.deepEqual((await deliveryRows(lost.id)).map(d=>d.state), ['RECOVERY_REQUIRED','TELEGRAM_ACCEPTED']);
    const originalKey = await scalar('SELECT active AS result FROM api_keys WHERE id=$1',[(await receipt(lost.id)).initial_key_id]);
    assert.equal(originalKey,false);
    await cooldown(lost.id);
    await click(buyer,confirmation);
    assert.equal((await deliveryRows(lost.id)).length,2);
    assert.equal(await count('entitlements'),subscriptions);
    assert.equal(await count('source_assignments'),assignments);
  });

  await t.test('definitive rejection, timeout and lost delivery acknowledgment', async () => {
    const rejected = await checkout();
    sendBehavior = 'reject';
    await worker().maintain();
    assert.equal((await deliveryRows(rejected.id))[0].state,'FAILED');
    const uncertain = await checkout();
    sendBehavior = 'timeout';
    await worker().maintain();
    assert.equal((await deliveryRows(uncertain.id))[0].state,'UNCERTAIN');
    const unrecorded = await checkout();
    sendBehavior = undefined;
    await owner.query(`CREATE FUNCTION test_abort_ack() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN IF NEW.state='TELEGRAM_ACCEPTED' THEN RAISE EXCEPTION 'synthetic acknowledgment failure'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER test_abort_ack BEFORE UPDATE ON telegram_credential_deliveries
        FOR EACH ROW EXECUTE FUNCTION test_abort_ack()`);
    await worker().maintain();
    assert.equal((await deliveryRows(unrecorded.id))[0].state,'SENDING');
    await owner.query('DROP TRIGGER test_abort_ack ON telegram_credential_deliveries');
    await stale(unrecorded.id);
    await worker(second).maintain();
    assert.equal((await deliveryRows(unrecorded.id))[0].state,'UNCERTAIN');
    assert.equal(sends.filter(message=>message.reference===unrecorded.reference).length,1);
    assert.equal((await deliveryRows(unrecorded.id)).length,1);
    const delivered = sends.find(message=>message.reference===unrecorded.reference);
    const raw = rawByMessage.get(delivered.id);
    assert.ok(await keys.authenticate(raw));
    const durable = await scalar(`SELECT jsonb_build_array(
      (SELECT jsonb_agg(to_jsonb(t)) FROM telegram_credential_deliveries t),
      (SELECT jsonb_agg(to_jsonb(t)) FROM telegram_fulfillment_work t),
      (SELECT jsonb_agg(to_jsonb(t)) FROM api_keys t),
      (SELECT jsonb_agg(to_jsonb(t)) FROM admin_audit_logs t)) AS result`);
    assert.equal(JSON.stringify(durable).includes(raw),false);
    await cooldown(unrecorded.id);
    const customer = (await orderRow(unrecorded.id)).customer_id;
    await owner.query('UPDATE clients SET active=false WHERE id=$1',[customer]);
    assert.equal(confirmAction(await recoverPrompt(buyer,unrecorded.reference)),undefined);
    assert.equal((await deliveryRows(unrecorded.id)).length,1);
    await owner.query('UPDATE clients SET active=true WHERE id=$1',[customer]);
    await cooldown(unrecorded.id);
    await confirmCommand(buyer,unrecorded.reference);
    assert.equal(await keys.authenticate(raw),null);
    assert.equal((await deliveryRows(unrecorded.id))[1].state,'TELEGRAM_ACCEPTED');
    await cooldown(unrecorded.id);
    await owner.query('SELECT catalog_revoke($1,$2,$3,$4)',
      [customer,(await receipt(unrecorded.id)).entitlement_id,'Synthetic revocation',actor]);
    assert.equal(confirmAction(await recoverPrompt(buyer,unrecorded.reference)),undefined);
    assert.equal((await deliveryRows(unrecorded.id)).length,2);

    const expiring = await checkout(buyer,{version:fixture.shortVersion});
    await worker().maintain();
    assert.equal((await deliveryRows(expiring.id))[0].state,'TELEGRAM_ACCEPTED');
    await cooldown(expiring.id);
    const expiry = (await receipt(expiring.id)).expires_at;
    await delay(Math.max(0,expiry.getTime()-Date.now())+100);
    const expired = await readPackages(buyer,null,'EXPIRED');
    const revoked = await readPackages(buyer,null,'REVOKED');
    assert.ok(expired.some(item=>item.reference===expiring.reference));
    assert.ok(revoked.some(item=>item.reference===unrecorded.reference));
    expiredPurchase=expiring;
    revokedPurchase=unrecorded;
    const historyId = await scalar(`INSERT INTO entitlements(client_id,plan_version_id,commercial_kind,grant_actor,
      grant_reference,grant_reason,grant_immediate) VALUES($1,$2,'SUBSCRIPTION',$3,'legacy-manual-fixture','Historical fixture',false)
      RETURNING id AS result`,[(await receipt(expiring.id)).customer_id,legacy.inherited.version,actor]);
    const [historical] = await readPackages(buyer,historyId);
    assert.equal(historical.state,'PENDING_ACTIVATION');
    assert.equal(historical.reference,null);
    assert.equal(historical.access,'SUBSCRIPTION_INACTIVE');
    assert.equal(historical.key,null);
    assert.equal(historical.historicalLabels,true);
    assert.equal(confirmAction(await recoverPrompt(buyer,expiring.reference)),undefined);
    assert.equal((await deliveryRows(expiring.id)).length,1);
  });

  await t.test('durable notifications fence concurrent sends, retries and restart ambiguity', async () => {
    const notifications = async (id,kind) => (await owner.query(
      'SELECT * FROM telegram_notifications WHERE order_id=$1 AND kind=$2 ORDER BY discriminator',[id,kind])).rows;
    const accepted = [];
    let outcome = 'accept';
    const notices = pool => new TelegramNotifications(databaseService(pool));
    const notificationBot = { botInfo:bot.botInfo, api:{ async sendMessage(chat,message,options) {
      assert.equal(options.protect_content,true);
      assert.doesNotMatch(message,/gw_|key_hash/);
      accepted.push({chat,message});
      if (outcome === 'limit') throw new GrammyError('Rate limit',{error_code:429,description:'retry',parameters:{retry_after:60}},'sendMessage',{});
      if (outcome === 'blocked') throw new GrammyError('Blocked',{error_code:403,description:'blocked'},'sendMessage',{});
      if (outcome === 'timeout') throw new Error('Mock network ambiguity');
      return { message_id:++event };
    } } };
    const claim = id => value(admin,'SELECT telegram_claim_notification($1) AS result',[id]);
    assert.equal(await claim(999999),null);
    await Promise.all([notices(admin).dispatch(notificationBot,signal),notices(second).dispatch(notificationBot,signal)]);
    const first = firstPurchase, other = otherPurchase;
    const paymentNotice = (await notifications(first.id,'PAYMENT'))[0];
    assert.equal(paymentNotice.state,'ACCEPTED');
    assert.equal(accepted.filter(x=>x.message.includes(first.reference) && x.message.includes('Đã ghi nhận')).length,1);
    assert.equal(accepted.find(x=>x.message.includes(first.reference)).chat,+buyer);
    const pending = await checkout();
    await payments.successful(pending.update);
    assert.equal((await notifications(pending.id,'PAYMENT')).length,1);
    await owner.query("UPDATE telegram_notifications SET next_attempt_at=clock_timestamp()-interval '1 hour' WHERE order_id=$1 AND kind='PAYMENT'",[pending.id]);
    outcome='limit';
    for (let attempt=1; attempt<=3; attempt++) {
      await notices(admin).dispatch(notificationBot,signal);
      const [row] = await notifications(pending.id,'PAYMENT');
      assert.equal(row.attempts,attempt);
      assert.equal(row.state,attempt===3 ? 'FAILED' : 'PENDING');
      if (attempt<3) {
        assert.ok(row.next_attempt_at-row.attempted_at>=60000);
        await owner.query("UPDATE telegram_notifications SET next_attempt_at=clock_timestamp()-interval '1 hour' WHERE id=$1",[row.id]);
      }
    }
    const [early,late] = (await notifications(other.id,'REMINDER')).slice().reverse();
    const expiry = (await receipt(other.id)).expires_at;
    assert.equal(expiry-early.due_at,600000);
    assert.equal(expiry-late.due_at,120000);
    assert.equal((await notifications(other.id,'EXPIRED')).length,1);
    const makeOverdue = id => owner.query(`UPDATE telegram_notifications SET
      due_at=clock_timestamp()-make_interval(secs=>discriminator), next_attempt_at=clock_timestamp()-interval '2 hours'
      WHERE order_id=$1 AND kind='REMINDER'`,[id]);
    await makeOverdue(other.id);
    await makeOverdue(revokedPurchase.id);
    outcome='accept';
    await notices(admin).dispatch(notificationBot,signal);
    assert.deepEqual((await notifications(other.id,'REMINDER')).map(x=>x.state),['ACCEPTED','SUPPRESSED']);
    assert.deepEqual((await notifications(revokedPurchase.id,'REMINDER')).map(x=>x.state),['SUPPRESSED','SUPPRESSED']);
    for (let batch=0; batch<5; batch++) await notices(admin).dispatch(notificationBot,signal);
    assert.deepEqual((await notifications(expiredPurchase.id,'EXPIRED')).map(x=>x.state),['ACCEPTED']);
    assert.equal(accepted.filter(x=>x.message.includes(expiredPurchase.reference) && x.message.includes('đã hết hạn')).length,1);

    assert.match((await click(buyer,'tns:s:n:0')).text,/Đang tắt/);
    await makeOverdue(first.id);
    await notices(admin).dispatch(notificationBot,signal);
    assert.deepEqual((await notifications(first.id,'REMINDER')).map(x=>x.state),['SUPPRESSED','SUPPRESSED']);
    await click(buyer,'tns:s:n:1');
    const abandoned = await checkout();
    await owner.query("UPDATE telegram_notifications SET next_attempt_at=clock_timestamp()-interval '3 hours' WHERE order_id=$1",[abandoned.id]);
    const sending = await claim(botId);
    assert.equal(sending.reference,abandoned.reference);
    await owner.query("UPDATE telegram_notifications SET attempted_at=clock_timestamp()-interval '2 minutes' WHERE id=$1",[sending.id]);
    outcome='timeout';
    await notices(second).dispatch(notificationBot,signal);
    assert.equal((await notifications(abandoned.id,'PAYMENT'))[0].state,'UNCERTAIN');
    assert.ok(!accepted.some(x=>x.message.includes(abandoned.reference)));
    const blocked = await checkout();
    await owner.query("UPDATE telegram_notifications SET next_attempt_at=clock_timestamp()-interval '3 hours' WHERE order_id=$1",[blocked.id]);
    outcome='blocked';
    await notices(admin).dispatch(notificationBot,signal);
    assert.equal((await notifications(blocked.id,'PAYMENT'))[0].state,'FAILED');
    assert.equal((await notifications(blocked.id,'PAYMENT'))[0].attempts,1);
    const ops = await value(admin,'SELECT telegram_notification_read(100,0) AS result');
    assert.ok(ops.data.some(x=>x.reference===blocked.reference && x.reason==='BOT_REJECTED'));
    assert.doesNotMatch(JSON.stringify(ops),/gw_|key_hash|buyer_id/);
  });

  await t.test('Nest polling requires explicit confirmation after a private recovery command', async sub => {
    const open = await checkout(buyer,{paid:false});
    const { Api } = await import('grammy');
    const person = { ...user(buyer), first_name:'Buyer' };
    const chat = { type:'private', id:+buyer };
    const message = { message_id: ++event, date:Math.floor(Date.now()/1000), from:person, chat };
    let next = { update_id:++event,message:{ ...message, successful_payment:{
      invoice_payload:open.payload,telegram_payment_charge_id:'polling-' + open.id,currency:'XTR',total_amount:1,
    } } };
    sub.mock.method(Api.prototype,'getMe',async () => ({
      id:+botId,is_bot:true,first_name:'Test Shop',username:'SyntheticFulfillmentShop',
    }));
    sub.mock.method(Api.prototype,'getWebhookInfo',async () => ({url:''}));
    sub.mock.method(Api.prototype,'getStarTransactions',async () => ({transactions:[]}));
    let prompt;
    sub.mock.method(Api.prototype,'sendMessage',async (destination,message,options) => {
      if (message.includes('Khóa cũ sẽ bị thu hồi ngay')) {
        assert.equal(destination,+buyer);
        assert.equal(options.protect_content,true);
        prompt={message, keyboard:options.reply_markup.inline_keyboard};
        return { message_id:++event };
      }
      return bot.api.sendMessage(destination,message,options);
    });
    sub.mock.method(Api.prototype,'answerCallbackQuery',async () => true);
    sub.mock.method(Api.prototype,'editMessageText',async () => true);
    sub.mock.method(Api.prototype,'getUpdates',async ({offset}, apiSignal) => {
      while (!next || offset > next.update_id) await delay(20,undefined,{signal:apiSignal});
      return [next];
    });
    Object.assign(process.env,settings,{
      NODE_ENV:'test', TELEGRAM_BOT_ENABLED:'true', TELEGRAM_TEST_PAYMENTS_ENABLED:'true',
      TELEGRAM_BOT_TOKEN:botId + ':' + randomBytes(27).toString('base64url'),
      DATABASE_URL:runtime.gateway_runtime, ADMIN_DATABASE_URL:runtime.source_admin,
      SOURCE_PUBLIC_BASE_URLS:JSON.stringify(approved), SOURCE_INTERNAL_ENDPOINTS:'[]',
    });
    const { createApp } = await import('../dist/application.js');
    const app = await createApp({shutdownHooks:false});
    async function waitForDelivery(generation) {
      for (let attempt=0; attempt<180; attempt++) {
        if ((await deliveryRows(open.id))[generation-1]?.state==='TELEGRAM_ACCEPTED') return;
        await delay(100);
      }
      assert.fail('Scheduled Telegram delivery did not complete');
    }
    try {
      await app.listen(0,'127.0.0.1');
      assert.equal((await fetch(await app.getUrl() + '/ready')).status,503);
      assert.equal((await fetch(await app.getUrl() + '/admin/telegram-commerce/checkouts/'+open.id+'/retry-fulfillment',{
        method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({retryToken:randomUUID()}),
      })).status,401);
      await waitForDelivery(1);
      await cooldown(open.id);
      next = { update_id:++event,message:{ ...message,message_id:++event,
        text:`/recover ${open.reference}`,entities:[{type:'bot_command',offset:0,length:8}],
      } };
      for (let attempt=0; attempt<100 && !prompt; attempt++) await delay(50);
      assert.ok(prompt);
      assert.equal((await deliveryRows(open.id)).length,1);
      const confirmation = prompt.keyboard.flat().find(button=>button.text==='Xác nhận cấp lại').callback_data;
      next = { update_id:++event,callback_query:{ id:'recover-confirm-fixture',from:person,chat_instance:'private-recovery',
        data:confirmation,message:{ ...message,message_id:++event,text:prompt.message },
      } };
      await waitForDelivery(2);
      assert.equal(sends.filter(x=>x.reference===open.reference && x.chat===+buyer).length,2);
    } finally { await app.close(); }
  });
});
