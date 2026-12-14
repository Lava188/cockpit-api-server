// B01 controlled multi-Buyer rollout beside the untouched single-checkout pilot, and B06 multi-order settlement.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { procurementEnvironment } = require('./fixtures/procurement-setup.cjs');

const op = () => randomUUID().replaceAll('-', '').slice(0, 16);

test('rollout keeps the pilot slot, enforces caps; refunds settle per order for several Buyers', { timeout: 180000 }, async t => {
  const env = await procurementEnvironment(t, { name: 'shop_tns_telegram_pilot', synthetic: false });
  const { owner, admin, value, actor, version, stock, publicEndpoint } = env;
  const bot = '701', pilotBuyer = '771501', gateway = 'http://127.0.0.1:3000/v1';
  for (let i = 0; i < 6; i++) await stock('live-' + i);
  await owner.query(`INSERT INTO telegram_live_pilot(bot_id,buyer_id,plan_version_id,max_stars,gateway_base_url,terms_url)
    VALUES($1,$2,$3,49,$4,'https://shop.example.test/terms')`, [bot, pilotBuyer, version, gateway]);
  const reserve = (buyer, rollout, operation = op()) => value(admin, 'SELECT telegram_reserve($1,$2,$3,$4,$5,$6,$7,$8) AS result',
    [bot, buyer, version, operation, [publicEndpoint], 'prod', gateway, rollout]);
  const legacy = (buyer, operation = op()) => value(admin, 'SELECT telegram_reserve($1,$2,$3,$4,$5,$6,$7) AS result',
    [bot, buyer, version, operation, [publicEndpoint], 'prod', gateway]);
  const flag = async id => (await owner.query('SELECT rollout FROM telegram_checkouts WHERE order_id=$1', [id])).rows[0].rollout;

  // Pilot path unchanged: exactly one non-rollout live checkout, ever.
  const pilot = await legacy(pilotBuyer);
  assert.ok(pilot);
  assert.equal(await flag(pilot.id), false);
  assert.equal(await legacy(pilotBuyer), null);
  assert.equal(await reserve('771502', false), null, 'other Buyers stay outside the pilot');
  assert.equal(await reserve('771502', true), null, 'no rollout row: default off');
  await assert.rejects(owner.query("INSERT INTO telegram_checkouts(order_id,bot_id,buyer_id,action_key,terms_version) SELECT order_id,bot_id,buyer_id,'x','live-v1' FROM telegram_checkouts WHERE order_id=$1", [pilot.id]));

  await owner.query(`INSERT INTO telegram_live_rollouts(bot_id,revision,plan_version_ids,max_stars,max_open_checkouts,
    max_buyer_open_checkouts,max_total_checkouts,enabled) VALUES($1,1,$2,10,2,1,3,true)`, [bot, [version]]);
  await assert.rejects(owner.query('UPDATE telegram_live_rollouts SET max_stars=11'), /history|immutable/i);
  assert.equal(await reserve('771502', false), null, 'application flag off keeps rollout closed');
  const b = await reserve('771502', true);
  assert.ok(b);
  assert.equal(await flag(b.id), true);
  assert.equal(await reserve('771502', true), null, 'per-Buyer open cap');
  const c = await reserve('771503', true);
  assert.ok(c);
  assert.equal(await reserve('771504', true), null, 'open checkout cap');
  const scope = await value(admin, 'SELECT telegram_live_scope($1) AS result', [bot]);
  assert.deepEqual(scope.rollout.versions, [version]);
  const status = await value(admin, 'SELECT telegram_pilot_status() AS result');
  assert.equal(status.reserved, true);
  assert.equal(status.rollout.checkouts, 2);
  // The preparation branch obeys the same rollout caps, and never uses a FIXTURE supplier for the live realm.
  await env.approve();
  assert.deepEqual(await value(admin, 'SELECT procurement_buyer_demand($1,$2,$3,$4,$5,$6,$7,$8) AS result',
    [bot, '771509', version, op(), [publicEndpoint], 'prod', gateway, true]), { state: 'UNAVAILABLE', reason: 'SCOPE' });
  assert.equal(await value(admin, 'SELECT procurement_buyer_preparable($1,$2,$3) AS result', [bot, version, 'prod']), false);

  // Pay B and C (several Buyers), then refund both.
  const pay = async (order, buyer, n) => {
    assert.equal(await value(admin, 'SELECT telegram_dispatch($1,NULL) AS result', [order.id]), true);
    assert.equal(await value(admin, 'SELECT telegram_dispatch($1,$2) AS result', [order.id, n]), true);
    // R1-10: rollout checkouts are authorized only through the entry point that carries the application flag.
    assert.equal(await value(admin, 'SELECT telegram_authorize($1,$2,$3,$4,$5,$6,$7,$8,$9) AS result',
      [bot, buyer, order.id, 'pre-' + n, order.amount, 'XTR', [publicEndpoint], 'prod', gateway]), false);
    assert.equal(await value(admin, 'SELECT telegram_authorize($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS result',
      [bot, buyer, order.id, 'pre-' + n, order.amount, 'XTR', [publicEndpoint], 'prod', gateway, false]), false);
    assert.equal(await value(admin, 'SELECT telegram_authorize($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS result',
      [bot, buyer, order.id, 'pre-' + n, order.amount, 'XTR', [publicEndpoint], 'prod', gateway, true]), true);
    const time = Math.floor(Date.now() / 1000);
    const observed = await value(admin, "SELECT telegram_observe('prod',$1,$2,$3) AS result", [bot, 'update:' + n, {
      origin: 'update', buyer, payload: 'tns1_' + order.id, amount: String(order.amount), fraction: '0', currency: 'XTR',
      charge: 'charge-' + n, time, eligible: true }]);
    assert.equal(observed.state, 'MATCHED', JSON.stringify(observed));
    return time;
  };
  const tb = await pay(b, '771502', 1);
  const tc = await pay(c, '771503', 2);
  // Rollout revision 2 disables new rollout checkouts; paid orders keep their evidence.
  await owner.query(`INSERT INTO telegram_live_rollouts(bot_id,revision,plan_version_ids,max_stars,max_open_checkouts,
    max_buyer_open_checkouts,max_total_checkouts,enabled) VALUES($1,2,$2,10,2,1,3,false)`, [bot, [version]]);
  assert.equal(await reserve('771505', true), null);

  for (const order of [b, c]) assert.equal((await value(admin, 'SELECT telegram_request_refund($1,$2) AS result', [order.id, actor])).state, 'REQUESTED');
  const first = await value(admin, 'SELECT telegram_claim_refund($1) AS result', [bot]);
  const second = await value(admin, 'SELECT telegram_claim_refund($1) AS result', [bot]);
  assert.ok(first && second);
  assert.notEqual(first.order, second.order, 'each claim dispatches exactly one refund');
  assert.equal(await value(admin, 'SELECT telegram_claim_refund($1) AS result', [bot]), null);
  for (const claim of [first, second]) await value(admin, "SELECT telegram_finish_refund($1,$2,'UNCERTAIN') AS result", [bot, claim.order]);
  // Refund evidence for both charges confirms both orders, not only the earliest.
  await value(admin, "SELECT telegram_observe_refund($1,'update:r1','charge-1',771502,$2,$3,'XTR',$4) AS result", [bot, 'tns1_' + b.id, b.amount, tb]);
  await value(admin, "SELECT telegram_observe_refund($1,'update:r2','charge-2',771503,$2,$3,'XTR',$4) AS result", [bot, 'tns1_' + c.id, c.amount, tc]);
  const refunds = (await owner.query('SELECT order_id,state,confirmation FROM telegram_refunds ORDER BY order_id')).rows;
  assert.deepEqual(refunds.map(r => r.state), ['CONFIRMED', 'CONFIRMED']);
  assert.deepEqual(new Set(refunds.map(r => r.order_id)), new Set([b.id, c.id]));
  // The pilot report still describes the original single slot only.
  assert.equal((await value(admin, 'SELECT telegram_pilot_status() AS result')).refund, null);
});
