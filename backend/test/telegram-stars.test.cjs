const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { Pool } = require('pg');
const { database } = require('./helpers.cjs');
const { migrateThrough } = require('./migration-checkpoint.cjs');

const { catalogFixture, publicEndpoint } = require('./fixtures/telegram-catalog.cjs');

test('Stars checkout uses the shared claim, records payment before acknowledging, and restarts association', { timeout: 90000 }, async t => {
  Object.assign(process.env, {
    NODE_ENV: 'test', UPSTREAM_BASE_URL: 'http://127.0.0.1:1/v1', UPSTREAM_API_KEY: 'synthetic-test',
  });
  const db = await database({ name: 'shop_tns_telegram_test', migrateSchema: false });
  const pools = [];
  let ownerPool = db.pool;
  let app;
  try {
    const { migrate } = await import('../dist/database/migrate.js');
    await migrateThrough(t, ownerPool, 41);
    const password = randomBytes(24).toString('hex');
    for (const role of ['source_admin','gateway_runtime']) {
      await ownerPool.query(`CREATE ROLE ${role} LOGIN NOINHERIT PASSWORD '${password}'`);
    }
    for (const file of ['least-privilege.sql','source-admin-privileges.sql']) {
      await ownerPool.query(await readFile('deploy/' + file, 'utf8'));
    }
    await migrate(ownerPool);
    await migrate(ownerPool);
    const roleUrl = role => {
      const url = new URL(db.url);
      url.username = role;
      url.password = password;
      return url.href;
    };
    let admin = new Pool({ connectionString: roleUrl('source_admin') });
    const gateway = new Pool({ connectionString: roleUrl('gateway_runtime') });
    admin.on('error',()=>{});
    gateway.on('error',()=>{});
    pools.push(admin,gateway);
    const {validateAdminPrivileges, validateGatewayPrivileges} = await import('../dist/admin/privileges.js');
    await validateAdminPrivileges(admin,true,true);
    await validateGatewayPrivileges(gateway);
    await assert.rejects(admin.query('DELETE FROM telegram_payment_observations'), { code: '42501' });
    await assert.rejects(gateway.query("SELECT telegram_checkout_maintenance(7)"), { code: '42501' });
    await ownerPool.query('GRANT SELECT ON public.telegram_payment_observations TO gateway_runtime');
    await assert.rejects(validateGatewayPrivileges(gateway), /column privileges mismatch/);
    await ownerPool.query('REVOKE SELECT ON public.telegram_payment_observations FROM gateway_runtime');
    const { bootstrapAdmin } = await import('../dist/admin/auth.js');
    const login = 'stars-test@example.test';
    const actor = await bootstrapAdmin(ownerPool,login,'Synthetic-Stars-test-password');
    const fixture = await catalogFixture(ownerPool,actor.id,true);
    const { Api, Bot, GrammyError } = await import('grammy');
    const bot = new Bot(['319',randomBytes(27).toString('base64url')].join(':'));
    const botUser = { id: 319, is_bot: true, first_name: 'Test Shop', username: 'SyntheticStarsShop' };
    bot.botInfo = botUser;
    const invoices = [], answers = [], offsets = [], replies = [];
    let update;
    let history = [];
    let dispatchError = false;
    const mock = (method, implementation) => t.mock.method(Api.prototype, method, implementation);
    mock('getMe', async () => botUser);
    mock('getWebhookInfo', async () => ({ url: '' }));
    mock('getStarTransactions', async () => ({ transactions: history }));
    mock('sendMessage', async (_chat,text) => { replies.push(text); });
    mock('sendInvoice', async (...args) => {
      invoices.push(args);
      if (dispatchError) throw dispatchError;
      return { message_id: invoices.length };
    });
    mock('answerPreCheckoutQuery', async (id,ok) => { answers.push([id,ok]); });
    mock('getUpdates', async ({offset}, signal) => {
      offsets.push(offset);
      while (!update || offset > update.update_id) await delay(20,undefined,{signal});
      return [update];
    });
    const client = { pool: admin, transaction: async run => {
      const connection = await admin.connect();
      try {
        await connection.query('BEGIN');
        const result = await run(connection);
        await connection.query('COMMIT');
        return result;
      } catch (error) {
        await connection.query('ROLLBACK');
        throw error;
      } finally {
        connection.release();
      }
    }};
    const { TelegramPayments } = await import('../dist/telegram/telegram-payments.js');
    const { TelegramCustomers } = await import('../dist/telegram/telegram-customers.js');
    const { ClientsRepository } = await import('../dist/clients/clients.module.js');
    const customers = new TelegramCustomers(client,new ClientsRepository());
    const policy = { approvedPublicHttps: () => [publicEndpoint] };
    const key = randomBytes(32).toString('hex');
    const bind = (enabled = true) => new TelegramPayments(client,customers,policy)
      .bind(bot,'test',enabled,key,new AbortController().signal);
    let payments = bind();
    const buyer = '777101', rival = '777102';
    const user = id => ({ id: Number(id), is_bot: false, first_name: 'Buyer' });
    const value = async (pool,sql,args=[]) => (await pool.query(sql,args)).rows[0].result;
    const scalar = (sql,args) => value(ownerPool,sql,args);
    const tableCount = table => scalar(`SELECT count(*)::int AS result FROM ${table}`);
    const stock = async plan => (await value(admin,'SELECT telegram_test_stock($1,$2) AS result',[plan,[publicEndpoint]])).stockQuantity;
    const version = fixture.inherited.version;
    const confirm = (owner, planVersion = version) => payments.confirmation(owner, planVersion);
    const submit = (owner, planVersion) => payments.confirm(owner,confirm(owner,planVersion));
    const [emptyCustomers,emptyIdentities] = await Promise.all([tableCount('clients'),tableCount('telegram_customer_identities')]);
    assert.equal(await stock(fixture.inherited.id),1);
    assert.equal(await stock(fixture.eligible.id),1, 'short validity and canonical alias are excluded');
    await bind(false).confirm(buyer,confirm(buyer));
    await payments.confirm(rival,confirm(buyer));
    await submit(buyer,fixture.retired.version);
    await submit(buyer,fixture.eligible.version); // Catalog can display integers outside the invoice range.
    assert.equal(invoices.length,0);
    assert.equal(await tableCount('commerce_orders'),0);
    await ownerPool.query(`CREATE FUNCTION tg_test_checkout_failure() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'synthetic checkout rollback'; END $$;
      CREATE TRIGGER tg_test_checkout_failure BEFORE INSERT ON telegram_checkouts FOR EACH ROW EXECUTE FUNCTION tg_test_checkout_failure()`);
    await assert.rejects(submit(buyer), /synthetic checkout rollback/);
    assert.equal(await tableCount('commerce_orders'),0);
    assert.equal(await stock(fixture.inherited.id),1);
    await ownerPool.query('DROP TRIGGER tg_test_checkout_failure ON telegram_checkouts');

    const action = confirm(buyer);
    await Promise.all([payments.confirm(buyer,action), payments.confirm(buyer,action), submit(rival)]);
    assert.equal(invoices.length,1);
    const [chat,title,description,payload,currency,prices,options] = invoices[0];
    assert.equal(currency,'XTR');
    assert.deepEqual(prices,[{label:title,amount:49}]);
    assert.equal(options.start_parameter,'shop-tns');
    assert.equal(options.provider_token,undefined);
    assert.match(description,/1200/);
    assert.match(payload,/^tns1_[a-f0-9-]{36}$/);
    assert.equal(await tableCount('clients'),emptyCustomers);
    assert.equal(await tableCount('telegram_customer_identities'),emptyIdentities);
    assert.equal(await stock(fixture.inherited.id),0);
    const checkout = payload.slice(5);
    const owner = String(chat);
    const query = (id, fields = {}) => ({ id, from:user(owner), currency:'XTR', total_amount:49, invoice_payload:payload,...fields });
    for (const fields of [{from:user('777103')},{currency:'USD'},{total_amount:50},{invoice_payload:'invalid'}]) {
      await payments.precheckout(query('invalid-' + answers.length, fields));
      assert.equal(answers.at(-1)[1],false);
    }
    await bind(false).precheckout(query('disabled'));
    assert.deepEqual(answers.at(-1),['disabled',false]);
    const lock = await ownerPool.connect();
    try {
      await lock.query('BEGIN');
      await lock.query('SELECT commerce_lock()');
      const started = Date.now();
      await payments.precheckout(query('blocked-database'));
      assert.deepEqual(answers.at(-1),['blocked-database',false]);
      assert.ok(Date.now()-started < 6000);
    } finally {
      await lock.query('ROLLBACK');
      lock.release();
    }
    await Promise.all([payments.precheckout(query('first')),payments.precheckout(query('second'))]);
    const approved = answers.find(([,ok]) => ok)[0];
    assert.equal(answers.filter(([,ok]) => ok).length,1);
    await payments.precheckout(query(approved));
    assert.deepEqual(answers.at(-1),[approved,true]);
    assert.equal(await tableCount('commerce_payment_facts'),0);

    const evidence = (id, charge, amount = 49, sender = owner, invoice = payload) => ({
      update_id:id,message:{message_id:id, date:Math.floor(Date.now()/1000), from:user(sender),chat:{type:'private',id:+sender},
        successful_payment:{invoice_payload:invoice,currency:'XTR',total_amount:amount,telegram_payment_charge_id:charge,
          provider_payment_charge_id:''}},
    });
    await payments.successful(evidence(14,'wrong-buyer',49,'777104'));
    await payments.successful(evidence(15,'wrong-amount',50));
    assert.equal(await tableCount('clients'),emptyCustomers);

    await ownerPool.query(`CREATE FUNCTION tg_test_evidence_failure() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN IF NEW.charge_id='good-charge' THEN RAISE EXCEPTION 'synthetic evidence failure'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER tg_test_evidence_failure BEFORE INSERT ON telegram_payment_observations FOR EACH ROW EXECUTE FUNCTION tg_test_evidence_failure();
      CREATE FUNCTION tg_test_identity_failure() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'synthetic identity failure'; END $$;
      CREATE TRIGGER tg_test_identity_failure BEFORE INSERT ON telegram_customer_identities FOR EACH ROW EXECUTE FUNCTION tg_test_identity_failure()`);
    update = evidence(100,'good-charge');
    Object.assign(process.env, {
      NODE_ENV:'test', TELEGRAM_BOT_ENABLED:'true', TELEGRAM_BOT_ENVIRONMENT:'test', TELEGRAM_TEST_PAYMENTS_ENABLED:'true',
      TELEGRAM_BOT_TOKEN:bot.token, TELEGRAM_BOT_SUPPORT_CONTACT:'Test support', GATEWAY_EXECUTION_MODE:'off',
      API_KEY_HASH_SECRET:'synthetic-stars-integration-hash-secret', ADMIN_DATABASE_URL:roleUrl('source_admin'),
      DATABASE_URL:roleUrl('gateway_runtime'), SOURCE_PUBLIC_BASE_URLS:JSON.stringify([publicEndpoint]),
    });
    const { createApp } = await import('../dist/application.js');
    const start = async () => {
      app = await createApp();
      await app.listen(0,'127.0.0.1');
    };
    async function until(check) {
      for (let i=0;i<600;i++) {
        if (await check()) return;
        await delay(20);
      }
      assert.fail('Telegram test condition did not become true');
    }
    await start();
    await until(() => offsets.length);
    const url = await app.getUrl();
    const unauthorized = await fetch(url+'/admin/telegram-commerce/checkouts');
    assert.equal(unauthorized.status,401);
    const loginResponse = await fetch(url+'/admin/auth/login',{
      method:'POST', headers:{'content-type':'application/json'},
      body:JSON.stringify({login,password:'Synthetic-Stars-test-password'}),
    });
    assert.equal(loginResponse.status,201);
    const {token} = await loginResponse.json();
    const checkoutResponse = await fetch(url+'/admin/telegram-commerce/checkouts',{headers:{authorization:'Bearer '+token}});
    assert.equal(checkoutResponse.status,200);
    const {data:[pendingCheckout]} = await checkoutResponse.json();
    assert.equal(pendingCheckout.id,checkout);
    assert.equal(pendingCheckout.customerId,null);
    assert.equal(pendingCheckout.amount,'49');
    assert.equal(pendingCheckout.paymentState,'UNRESOLVED');
    await delay(150);
    assert.ok(!offsets.includes(101));
    assert.equal(await tableCount('telegram_payment_observations'),2);
    await ownerPool.query('DROP TRIGGER tg_test_evidence_failure ON telegram_payment_observations');
    await until(() => offsets.includes(101));
    assert.equal(await tableCount('telegram_payment_observations'),3);
    await payments.maintain(false); // The identity transaction rolls back after the committed observation.
    assert.equal(await tableCount('clients'),emptyCustomers);
    assert.equal(await tableCount('commerce_payment_facts'),0);
    await app.close();
    app = undefined;
    await admin.end();
    pools.splice(pools.indexOf(admin),1);
    await db.restart();
    admin = new Pool({ connectionString: roleUrl('source_admin') });
    ownerPool = new Pool({ connectionString: db.url });
    pools.push(admin,ownerPool);
    client.pool = admin;

    // Simulate the maintenance retry becoming due after restart.
    await ownerPool.query('DROP TRIGGER tg_test_identity_failure ON telegram_customer_identities');
    await ownerPool.query("UPDATE telegram_checkouts SET next_retry_at='-infinity'");
    payments=bind();
    await payments.successful(update);
    await payments.maintain(false);
    assert.equal(await tableCount('clients'),emptyCustomers+1);
    assert.equal(await tableCount('telegram_customer_identities'),emptyIdentities+1);
    assert.equal(await tableCount('commerce_payment_facts'),1);
    const fact = (await ownerPool.query('SELECT * FROM commerce_payment_facts')).rows[0];
    assert.equal(fact.succeeded_at.getTime(),update.message.date*1000);
    assert.equal(fact.verification_method,'TELEGRAM_TEST');
    const status = await scalar('SELECT status AS result FROM commerce_orders WHERE id=$1',[checkout]);
    assert.equal(status,'PAID_PENDING_FULFILLMENT');
    await payments.successful(update);
    await payments.successful({...update,update_id:101});
    await payments.successful(evidence(102,'good-charge',50));
    await payments.successful(evidence(103,'another-charge'));
    assert.equal(await tableCount('commerce_payment_facts'),1);
    assert.equal(await tableCount('entitlements'),0);
    assert.equal(await tableCount('source_assignments'),0);
    assert.equal(await tableCount('api_keys'),0);
    assert.equal(await tableCount('credit_ledger'),0);
    assert.equal(await stock(fixture.inherited.id),0);

    // Use a short policy for fresh attempts. A rejected invoice retains the dispatch fence until safe expiry.
    await ownerPool.query('INSERT INTO checkout_policies(revision,hold_seconds) VALUES(2,2)');
    dispatchError=new GrammyError('mock Telegram rejected invoice', { error_code:400,description:'synthetic provider validation' },
      'sendInvoice', {});
    const rejectedAction = confirm(owner,fixture.allocatable.version);
    assert.match(await payments.confirm(owner,rejectedAction),/Telegram đã từ chối hóa đơn thử/);
    const rejectedInvoiceCount=invoices.length;
    await payments.confirm(owner,rejectedAction);
    assert.equal(invoices.length,rejectedInvoiceCount);
    const timedOut = invoices.at(-1)[3];
    assert.equal(await scalar('SELECT invoice_state AS result FROM telegram_checkouts WHERE order_id=$1',[timedOut.slice(5)]),'DISPATCH_UNCERTAIN');
    await delay(2150);
    await payments.maintain(false);
    assert.equal(await stock(fixture.allocatable.id),1);
    await payments.precheckout(query('expired', { invoice_payload:timedOut,total_amount:46 }));
    assert.deepEqual(answers.at(-1),['expired',false]);

    const existing = await customers.lookup(owner);
    await ownerPool.query('UPDATE clients SET active=false WHERE id=$1',[existing.id]);
    const invoiceCount = invoices.length;
    await submit(owner,fixture.allocatable.version);
    assert.equal(invoices.length,invoiceCount);
    assert.equal(await stock(fixture.allocatable.id),1);
    await ownerPool.query('UPDATE clients SET active=true WHERE id=$1',[existing.id]);
    dispatchError=new Error('synthetic timeout after dispatch');
    assert.match(await submit(owner,fixture.allocatable.version),/Chưa xác nhận được việc gửi hóa đơn/);
    const latePayload = invoices.at(-1)[3];
    assert.notEqual(latePayload,timedOut);
    await payments.precheckout(query('late', { invoice_payload:latePayload,total_amount:46 }));
    assert.deepEqual(answers.at(-1),['late',true]);
    await delay(3200); // Telegram dates have whole-second precision.
    await payments.maintain(false);
    assert.equal(await stock(fixture.allocatable.id),0);
    assert.equal(await scalar('SELECT status AS result FROM commerce_orders WHERE id=$1',[latePayload.slice(5)]),'PAYMENT_RECONCILIATION');
    await ownerPool.query('UPDATE clients SET active=false WHERE id=$1',[existing.id]);
    history = [{ id:'history-charge',amount:46,date:Math.floor(Date.now()/1000),
      source:{type:'user',transaction_type:'invoice_payment',user:user(owner),invoice_payload:latePayload} }];
    await payments.maintain(true);
    await payments.maintain(false);
    assert.equal(await tableCount('commerce_payment_facts'),2);
    assert.equal(await tableCount('clients'),emptyCustomers+1);
    assert.equal(await scalar('SELECT customer_id AS result FROM commerce_orders WHERE id=$1',[latePayload.slice(5)]),existing.id);
    assert.equal(await scalar("SELECT count(*)::int AS result FROM commerce_payment_facts p JOIN commerce_orders o ON o.id=p.order_id WHERE p.verification_method='OWNER_VERIFIED' AND NOT o.synthetic"),0);
    const rows = await value(admin,"SELECT telegram_commerce_read('checkouts',25,0) AS result");
    assert.equal(rows.data.find(row=>row.id===latePayload.slice(5)).requiresReview,true);
    assert.equal(rows.data.find(row=>row.id===timedOut.slice(5)).claimState,'RELEASED');
    assert.equal(rows.data.find(row=>row.id===checkout).chargeId,'good-charge');
    const observations = await value(admin,"SELECT telegram_commerce_read('observations',25,0) AS result");
    for (const state of ['MATCHED','BUYER_MISMATCH','AMOUNT_MISMATCH','CHARGE_CONFLICT','ADDITIONAL_PAYMENT']) {
      assert.ok(observations.data.some(row=>row.disposition===state), state);
    }
  } finally {
    if (app) await app.close();
    await Promise.all(pools.map(pool=>pool.end()));
    await db.close();
    delete process.env.TELEGRAM_BOT_ENVIRONMENT;
    delete process.env.TELEGRAM_TEST_PAYMENTS_ENABLED;
  }
});
