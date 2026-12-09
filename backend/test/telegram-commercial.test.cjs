const assert = require('node:assert/strict');
const { randomBytes,randomUUID } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { once } = require('node:events');
const { test } = require('node:test');
const { Pool } = require('pg');
const { database } = require('./helpers.cjs');
const { catalogFixture,publicEndpoint } = require('./fixtures/telegram-catalog.cjs');
const { migrateThrough,assertCurrentMigrationHistory } = require('./migration-checkpoint.cjs');

test('commercial Stars authority, dedicated allocation, local Gateway and refund recovery', {timeout: 90000}, async t => {
  const db = await database({name:'shop_tns_telegram_pilot',migrateSchema:false});
  const pools = [];
  let app,upstream;
  t.after(async () => {
    await app?.close();
    if (upstream) await new Promise(resolve => { upstream.close(resolve); upstream.closeAllConnections(); });
    await Promise.all(pools.map(pool => pool.end()));
    await db.close();
  });
  await migrateThrough(t,db.pool,45);
  const migrationHistory = () => db.pool.query('SELECT * FROM schema_migrations ORDER BY version').then(r => r.rows);
  const old = await migrationHistory();
  const { migrate } = await import('../dist/database/migrate.js');
  await migrate(db.pool);
  await migrate(db.pool);
  assertCurrentMigrationHistory(await migrationHistory(),old);
  async function runtime(role,file) {
    const password = randomBytes(24).toString('hex');
    await db.pool.query(`CREATE ROLE ${role} LOGIN NOINHERIT PASSWORD '${password}'`);
    await db.pool.query(await readFile('deploy/'+file,'utf8'));
    const url = new URL(db.url);
    url.username = role;
    url.password = password;
    const pool = new Pool({connectionString:url.href});
    pool.on('error', () => {});
    pools.push(pool);
    return {pool,url:url.href};
  }
  const {pool:gateway,url:gatewayUrl} = await runtime('gateway_runtime','least-privilege.sql');
  const {pool:admin,url:adminUrl} = await runtime('source_admin','source-admin-privileges.sql');
  const {validateAdminPrivileges,validateGatewayPrivileges} = await import('../dist/admin/privileges.js');
  await Promise.all([validateAdminPrivileges(admin,true,false,true),validateGatewayPrivileges(gateway)]);
  for (const sql of [
    'SELECT telegram_live_scope(701)', 'SELECT telegram_claim_refund(701)',
    'SELECT telegram_pilot_status()', 'SELECT * FROM telegram_refund_observations',
  ]) await assert.rejects(gateway.query(sql), {code:'42501'});
  await assert.rejects(admin.query('SELECT * FROM telegram_live_pilot'),{code:'42501'});
  await db.pool.query('CREATE ROLE pilot_unexpected; GRANT EXECUTE ON FUNCTION telegram_claim_refund(bigint) TO pilot_unexpected; GRANT pilot_unexpected TO gateway_runtime');
  await assert.rejects(validateGatewayPrivileges(gateway), /restricted/);
  await db.pool.query('REVOKE pilot_unexpected FROM gateway_runtime');

  const value = async (pool,sql,args=[]) => (await pool.query(sql,args)).rows[0]?.result;
  const owner = (sql,args) => value(db.pool,sql,args);
  const read = (sql,args) => value(admin,sql,args);
  const actor = randomUUID();
  await db.pool.query("INSERT INTO admin_users(id,login,password_hash,display_name) VALUES($1,'pilot@example.test','fixture','Pilot fixture')",[actor]);
  const fixture = await catalogFixture(db.pool,actor);
  const expectedOrigin = 'http://127.0.0.1:3000/v1';
  const botId = '701', buyer = '771501';
  const {validateConfig} = await import('../dist/config.js');
  const keySecret = randomBytes(32).toString('hex');
  assert.equal(validateConfig({DATABASE_URL:gatewayUrl,ADMIN_DATABASE_URL:adminUrl,API_KEY_HASH_SECRET:keySecret}).TELEGRAM_CONTROLLED_LIVE_ENABLED,false);
  assert.throws(() => validateConfig({DATABASE_URL:gatewayUrl,ADMIN_DATABASE_URL:adminUrl,API_KEY_HASH_SECRET:keySecret,
    TELEGRAM_CONTROLLED_LIVE_ENABLED:'true'}),/Controlled Stars checkout/);
  const capped = await db.pool.connect();
  try {
    await capped.query('BEGIN');
    await capped.query(`INSERT INTO telegram_live_pilot(bot_id,buyer_id,plan_version_id,max_stars,gateway_base_url,terms_url)
      VALUES($1,$2,$3,48,$4,'https://shop.example.test/terms')`,[botId,buyer,fixture.inherited.version,expectedOrigin]);
    assert.equal(await value(capped,'SELECT telegram_reserve($1,$2,$3,$4,$5,$6,$7) AS result',
      [botId,buyer,fixture.inherited.version,'AAAAAAAAAAAAAAAA',[publicEndpoint],'prod',expectedOrigin]),null);
  } finally { await capped.query('ROLLBACK'); capped.release(); }
  await db.pool.query(`INSERT INTO telegram_live_pilot(bot_id,buyer_id,plan_version_id,max_stars,gateway_base_url,terms_url)
    VALUES($1,$2,$3,49,$4,'https://shop.example.test/terms')`,[botId,buyer,fixture.inherited.version,expectedOrigin]);
  await assert.rejects(db.pool.query('UPDATE telegram_live_pilot SET max_stars=50'),{code:'23514'});

  const { ConfigService } = await import('@nestjs/config');
  const { TelegramPayments } = await import('../dist/telegram/telegram-payments.js');
  const { TelegramCustomers } = await import('../dist/telegram/telegram-customers.js');
  const { TelegramFulfillment } = await import('../dist/telegram/telegram-fulfillment.js');
  const { ClientsRepository } = await import('../dist/clients/clients.module.js');
  const { ApiKeysRepository } = await import('../dist/api-keys/api-keys.module.js');
  const config = new ConfigService({API_KEY_HASH_SECRET:keySecret,TELEGRAM_BOT_ENVIRONMENT:'prod',
    GATEWAY_EXECUTION_MODE:'commercial',CUSTOMER_GATEWAY_BASE_URL:expectedOrigin});
  const session = {pool:admin,transaction: async run => {
    const client=await admin.connect();
    try {
      await client.query('BEGIN');
      const result = await run(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }};
  const invoices = [], answers = [], deliveries = [], refundCalls = [];
  let history = [];
  const bot = {botInfo:{id:Number(botId)},api:{
    sendInvoice:async (...args) => { invoices.push(args); return {message_id:1}; },
    answerPreCheckoutQuery:async (...args) => { answers.push(args); },
    sendMessage:async (...args) => { deliveries.push(args); return {message_id:2}; },
    getStarTransactions:async ({offset,limit}) => ({transactions:history.slice(offset,offset+limit)}),
    refundStarPayment:async (...args) => {
      refundCalls.push(args);
      throw new Error('simulated timeout');
    },
  }};
  const customers = new TelegramCustomers(session,new ClientsRepository());
  const approved = [publicEndpoint];
  const policy = {approvedPublicHttps:()=>approved};
  const paymentsService = new TelegramPayments(session,customers,policy);
  const scope = await paymentsService.liveScope(botId);
  assert.equal(await paymentsService.liveScope('702'),null);
  const signal = new AbortController().signal;
  const bind = options => paymentsService.bind(bot,'prod',{settle:true,healthy:()=>true,...options},keySecret,signal);
  const on = bind({live:scope}), off = bind({});
  const send = (version=scope.version,sender=buyer,service=on) =>
    service.confirm(sender,service.confirmation(sender,version));
  assert.equal(off.enabled,false);
  await send(scope.version,buyer,off);
  await send(scope.version,'771502');
  await send(fixture.allocatable.version);
  assert.equal(on.available(buyer,scope.version,'50'),false);
  assert.equal(invoices.length,0);
  assert.equal(await read('SELECT telegram_reserve($1,$2,$3,$4,$5,$6,$7) AS result',
    ['702',buyer,scope.version,'AAAAAAAAAAAAAAAA',approved,'prod',expectedOrigin]),null);
  assert.equal(await read('SELECT telegram_reserve($1,$2,$3,$4,$5) AS result',
    [botId,buyer,scope.version,'AAAAAAAAAAAAAAAA',approved]),null);
  const confirmation = on.confirmation(buyer,scope.version);
  await Promise.all([on.confirm(buyer,confirmation),on.confirm(buyer,confirmation),send()]);
  assert.equal(invoices.length,1);
  const [chat,,description,payload,currency,prices,options] = invoices[0];
  assert.equal(chat,Number(buyer));
  assert.doesNotMatch(description,/Thử nghiệm/);
  assert.equal(currency,'XTR');
  assert.equal(prices[0].amount,49);
  assert.equal(options.provider_token,'');
  const order = payload.slice(5);
  assert.equal(await owner('SELECT count(*)::int AS result FROM telegram_customer_identities'),0);
  const reserved = (await db.pool.query('SELECT * FROM commerce_orders WHERE id=$1',[order])).rows[0];
  assert.equal(reserved.synthetic,false);
  assert.equal(reserved.source_id,fixture.inheritedSource);
  assert.equal(reserved.claim_state,'RESERVED');
  const user = {id:Number(buyer),is_bot:false,first_name:'Buyer'};
  const query = {id:'live-precheckout',from:user,currency,total_amount:49,invoice_payload:payload};
  await off.precheckout(query);
  await on.precheckout(query,false);
  await on.precheckout({...query,total_amount:50});
  await on.precheckout(query);
  assert.deepEqual(answers.map(answer=>answer[1]),[false,false,false,true]);

  const now = Math.floor(Date.now()/1000);
  const charge = 'mock-live-charge';
  const event = {update_id:12,message:{date:now,from:user,chat:{type:'private',id:chat},
    successful_payment:{currency,total_amount:49,invoice_payload:payload,telegram_payment_charge_id:charge}}};
  const evidence = {origin:'update',buyer,payload,amount:'49',fraction:'0',currency,charge,time:now,eligible:true};
  const unmatched = await read("SELECT telegram_observe('test',$1,'test-evidence',$2) AS result",[botId,evidence]);
  assert.equal(unmatched.state,'UNKNOWN_CHECKOUT');
  const partial = await read("SELECT telegram_observe('prod',$1,'history:mock-live-charge',$2) AS result",
    [botId,{...evidence,origin:'history',payload:null,time:now-1}]);
  assert.equal(partial.state,'UNKNOWN_CHECKOUT');
  await off.successful(event);
  await off.successful(event);
  assert.equal(await owner("SELECT count(*)::int AS result FROM telegram_payment_observations WHERE disposition='MATCHED'"),1);
  assert.equal(await owner('SELECT count(*)::int AS result FROM commerce_payment_facts'),0);
  await off.maintain(false);
  const fact = (await db.pool.query('SELECT * FROM commerce_payment_facts WHERE order_id=$1',[order])).rows[0];
  assert.equal(fact.verification_method,'TELEGRAM_STARS');
  assert.equal(fact.verifying_admin_id,null);
  assert.equal(fact.succeeded_at.getTime(),now*1000);
  const fulfillment = new TelegramFulfillment(session,new ApiKeysRepository({},config),policy,config).bind(bot,signal,scope.gateway);
  await Promise.all([fulfillment.maintain(),fulfillment.maintain()]);
  assert.equal(deliveries.length,1);
  assert.equal(deliveries[0][0],chat);
  const text = deliveries[0][1];
  assert.match(text,/Gateway Base URL: http:\/\/127\.0\.0\.1:3000\/v1/);
  assert.doesNotMatch(text,/synthetic-catalog|Thử nghiệm/);
  const rawKey = /Restricted TNS API Key: ([^\s]+)/.exec(text)[1];
  const receipt = (await db.pool.query('SELECT * FROM commerce_fulfillments WHERE order_id=$1',[order])).rows[0];
  assert.equal(receipt.allowance_id,reserved.allowance_id);
  const pkg = (await read("SELECT telegram_customer_packages($1,$2,'prod',$3,NULL,0,'commercial',$4) AS result",
    [botId,buyer,receipt.entitlement_id,approved]))[0];
  assert.equal(pkg.test,false);
  assert.equal(pkg.access,'REQUEST_CHECK_REQUIRED');
  assert.equal(Date.parse(pkg.startsAt),now*1000);
  assert.equal(Date.parse(pkg.expiresAt),now*1000+1200*1000);
  assert.deepEqual(await read("SELECT telegram_customer_orders($1,771502,'prod',NULL,0) AS result",[botId]),[]);
  assert.deepEqual(await read("SELECT telegram_customer_orders($1,$2,'test',NULL,0) AS result",[botId,buyer]),[]);
  const income = await read("SELECT admin_operations_overview(now()-interval '1 day',now()+interval '1 day',$1) AS result",[approved]);
  assert.deepEqual(income.revenue,[{currency:'XTR',amount:'49',payments:1}]);
  assert.equal(await owner("SELECT count(*)::int AS result FROM telegram_notifications WHERE kind='PAYMENT'"),1);
  const {TelegramNotifications} = await import('../dist/telegram/telegram-notifications.js');
  await new TelegramNotifications(session).dispatch(bot,signal);
  assert.match(deliveries[1][1],/thanh toán bằng Stars/);
  assert.doesNotMatch(deliveries[1][1],/thử/i);

  // Only the outbound provider transport is redirected. Gateway DB admission and
  // dispatch still run with the restricted real commercial role and purchase.
  const {createMockServer} = require('../deploy/mock-upstream.cjs');
  upstream = createMockServer({intervalMs:10});
  upstream.listen(0,'127.0.0.1');
  await once(upstream,'listening');
  const localBase = 'http://127.0.0.1:'+upstream.address().port+'/v1';
  const {UpstreamPolicy} = await import('../dist/sources/upstream-policy.js');
  const transport = new UpstreamPolicy({SOURCE_INTERNAL_ENDPOINTS:JSON.stringify([{baseUrl:localBase,addresses:['127.0.0.1']}])});
  const forward = transport.request.bind(transport);
  t.mock.method(UpstreamPolicy.prototype,'request',(base,...args) => {
    assert.equal(base,publicEndpoint);
    return forward(localBase,...args);
  });
  Object.assign(process.env,{DATABASE_URL:gatewayUrl,ADMIN_DATABASE_URL:adminUrl,PORT:'0',HOST:'127.0.0.1',
    NODE_ENV:'test',SOURCE_INTERNAL_ENDPOINTS:'[]',SOURCE_PUBLIC_BASE_URLS:JSON.stringify(approved),GATEWAY_EXECUTION_MODE:'commercial',
    API_KEY_HASH_SECRET:keySecret,TELEGRAM_BOT_ENABLED:'false'});
  delete process.env.CUSTOMER_GATEWAY_BASE_URL;
  const {createApp} = await import('../dist/application.js');
  app = await createApp({shutdownHooks:false});
  await app.listen(0,'127.0.0.1');
  const gatewayRequest = async (key=rawKey) => fetch((await app.getUrl())+'/v1/responses',{
    method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
    body:JSON.stringify({model:'staging-mock',input:'test',stream:true}),
  });
  const response = await gatewayRequest();
  assert.equal(response.status,200);
  assert.match(await response.text(),/response.completed/);
  const usage = (await db.pool.query('SELECT * FROM subscription_execution_usage WHERE allocation_id=$1',[receipt.id])).rows[0];
  assert.equal(usage.entitlement_id,receipt.entitlement_id);
  assert.equal(usage.total_tokens,'5');
  assert.equal(await owner('SELECT count(*)::int AS result FROM request_billing'),0);
  await db.pool.query("UPDATE telegram_credential_deliveries SET resolved_at=clock_timestamp()-interval '2 minutes' WHERE order_id=$1",[order]);
  assert.notEqual(await fulfillment.confirmRecovery('771502',pkg.reference,1,'other-buyer'),undefined);
  assert.notEqual(await fulfillment.confirmRecovery(buyer,pkg.reference,2,'wrong-generation'),undefined);
  assert.equal(await fulfillment.confirmRecovery(buyer,pkg.reference,1,'current-generation'),undefined);
  const replacement = /Restricted TNS API Key: ([^\s]+)/.exec(deliveries.at(-1)[1])[1];
  assert.notEqual(replacement,rawKey);
  assert.equal((await gatewayRequest()).status,401);
  const replacementResponse = await gatewayRequest(replacement);
  assert.equal(replacementResponse.status,200);
  await replacementResponse.text();
  assert.equal(await owner('SELECT count(*)::int AS result FROM commerce_delivery_keys WHERE order_id=$1',[order]),2);
  assert.equal(await owner('SELECT id AS result FROM commerce_fulfillments WHERE order_id=$1',[order]),receipt.id);

  await assert.rejects(read('SELECT telegram_request_refund($1,$2) AS result',[order,randomUUID()]),{code:'P0002'});
  const requests = await Promise.all(Array.from({length:3},() =>
    read('SELECT telegram_request_refund($1,$2) AS result',[order,actor])));
  assert.equal(requests.filter(result=>!result.replayed).length,1);
  assert.equal((await gatewayRequest(replacement)).status,401);
  await Promise.all([off.maintain(false),off.maintain(false)]);
  assert.equal(refundCalls.length,1);
  assert.deepEqual(refundCalls[0].slice(0,2),[chat,charge]);
  let report = await read('SELECT telegram_pilot_status() AS result');
  assert.equal(report.refund.state,'UNCERTAIN');
  assert.equal(report.verifiedRefundXtr,null);
  await bind({}).maintain(false);
  assert.equal(refundCalls.length,1);

  // The refund is only present on an older page, and its ID is shared with the
  // original incoming transaction.
  history = Array.from({length:275},(_,i) => ({id:'other-'+i,date:now+10-i,amount:1,receiver:{type:'other'}}));
  history[250] = {id:charge,date:now,amount:49,receiver:{type:'user',transaction_type:'invoice_payment',user}};
  await off.maintain(true);
  assert.equal((await read('SELECT telegram_pilot_status() AS result')).refund.state,'UNCERTAIN');
  await bind({}).maintain(true);
  report = await read('SELECT telegram_pilot_status() AS result');
  assert.equal(report.history.state,'END_REACHED');
  assert.equal(report.refund.state,'CONFIRMED');
  assert.equal(report.refund.confirmation,'STARS_HISTORY');
  assert.equal(report.verifiedRefundXtr,'49');
  assert.equal(await read('SELECT telegram_request_history_recheck($1) AS result',[actor]),scope.version);
  assert.ok((await read('SELECT telegram_pilot_status() AS result')).history.requestedAt);
  await bind({}).maintain(true);
  assert.equal((await read('SELECT telegram_pilot_status() AS result')).history.requestedAt,null);
  assert.deepEqual((await read("SELECT admin_operations_overview(now()-interval '1 day',now()+interval '1 day',$1) AS result",
    [approved])).revenue,[{currency:'XTR',amount:'49',payments:1}]);
  assert.equal(await owner('SELECT count(*)::int AS result FROM commerce_fulfillments'),1);
  assert.equal(await owner('SELECT claim_state AS result FROM commerce_orders WHERE id=$1',[order]),'ALLOCATED');
  assert.equal(await owner('SELECT status AS result FROM entitlements WHERE id=$1',[receipt.entitlement_id]),'REVOKED');
  assert.equal(await owner('SELECT count(*)::int AS result FROM commerce_payment_facts'),1);
  await off.maintain(false);
  assert.equal(refundCalls.length,1);
  await app.close();
  app = undefined;
  await db.restart();
  assert.equal((await read('SELECT telegram_pilot_status() AS result')).refund.state,'CONFIRMED');
  assert.equal(await owner("SELECT count(*)::int AS result FROM commerce_payment_facts WHERE verification_method='TELEGRAM_STARS'"),1);
});

test('refund worker retains provider success, explicit rejection and lost acknowledgment distinctions',async () => {
  const {GrammyError} = await import('grammy');
  const {TelegramPayments} = await import('../dist/telegram/telegram-payments.js');
  const checkout = randomUUID();
  for (const scenario of ['success','rejected','lost-acknowledgment']) {
    let state = 'REQUESTED';
    let dispatched = 0;
    const db = {pool:{query:async (sql,params) => {
      if (sql.includes('telegram_checkout_maintenance')) return {rows:[]};
      if (sql.includes('telegram_claim_refund')) {
        const result = state === 'REQUESTED' ? {order:checkout,buyer:'771501',charge:'exact-charge'} : null;
        if (result) state = 'DISPATCHING';
        return {rows:[{result}]};
      }
      assert.match(sql,/telegram_finish_refund/);
      assert.deepEqual(params.slice(0,2),['701',checkout]);
      if (scenario === 'lost-acknowledgment') throw new Error('simulated database acknowledgment loss');
      state = params[2];
      return {rows:[{result:null}]};
    }}};
    const bot = {botInfo:{id:701},api:{refundStarPayment:async (buyer,charge) => {
      dispatched++;
      assert.equal(buyer,771501);
      assert.equal(charge,'exact-charge');
      if (scenario === 'rejected') {
        throw new GrammyError('rejected',{error_code:400,description:'mock rejection'},'refundStarPayment',{});
      }
      return true;
    }}};
    const service = new TelegramPayments(db,{},{});
    const bind = () => service.bind(bot,'prod',{settle:true,healthy:()=>true},'fixture',new AbortController().signal);
    if (scenario === 'lost-acknowledgment') {
      await assert.rejects(bind().maintain(false),/acknowledgment loss/);
      assert.equal(state,'DISPATCHING');
    } else {
      await bind().maintain(false);
      assert.equal(state,scenario === 'success' ? 'CONFIRMED' : 'REJECTED');
    }
    await bind().maintain(false);
    assert.equal(dispatched,1);
  }
});

test('Stars scan resumes across shifting and repeated offset pages',async () => {
  const {scanStarsHistory} = await import('../dist/telegram/stars-history.js');
  const rows = Array.from({length:480},(_,i) => ({id:'stars-'+i,date:1700000000-i,amount:1}));
  const seen = new Set();
  let cursor = {offset:0,anchor:null};
  const load = (offset,limit) => Promise.resolve(rows.slice(offset,offset+limit));
  const observe = async entries => entries.forEach(row=>seen.add(row.id));
  const checkpoint = async next => {cursor=next;};
  await scanStarsHistory(cursor,load,observe,checkpoint);
  assert.equal(cursor.offset,250);
  rows.unshift({id:'newly-arrived',amount:1,date:1700000001});
  await scanStarsHistory(cursor,load,observe,checkpoint);
  await scanStarsHistory(cursor,load,observe,checkpoint);
  assert.equal(cursor.state,'END_REACHED');
  assert.equal(seen.size,rows.length);
  await scanStarsHistory({offset:250,anchor:'a'.repeat(64)},(_offset,limit)=>load(0,limit),observe,checkpoint);
  assert.equal(cursor.state,'HISTORY_CHANGED');
  assert.equal(cursor.offset,0);
});
