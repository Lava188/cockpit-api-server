const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { setTimeout } = require('node:timers/promises');
const { test } = require('node:test');
const { Pool } = require('pg');
const { database } = require('./helpers.cjs');
const { acceptanceCatalog, catalogFixture, publicEndpoint } = require('./fixtures/telegram-catalog.cjs');
const { migrateThrough, assertCurrentMigrationHistory } = require('./migration-checkpoint.cjs');

const reference = () => 'SE' + randomBytes(10).toString('hex').toUpperCase();
const secretHash = () => randomBytes(32).toString('hex');
const account = '000123456789';
const approvedEndpoints = [publicEndpoint];

test('SePay shares Commerce reservations and grants through committed transfers', { timeout: 45_000 }, async t => {
  const db = await database({ name: 'shop_tns_telegram_test', migrateSchema: false });
  const rolePools = [];
  t.after(async () => {
    await Promise.all(rolePools.map(pool => pool.end()));
    await db.close();
  });
  await migrateThrough(t, db.pool, 48);
  const migrationHistory = async () => (await db.pool.query('SELECT * FROM schema_migrations ORDER BY version')).rows;
  const before = await migrationHistory();
  const actorId = randomUUID();
  await db.pool.query(`INSERT INTO admin_users(id,login,password_hash,display_name)
    VALUES($1,'sepay-fixture@example.test','fixture','SePay test operator')`, [actorId]);
  const historical = await acceptanceCatalog(db.pool, actorId);
  const initialStars = (await db.pool.query(
    "SELECT telegram_reserve(8801,78111,$1,'AAAAAAAAAAAAAAAA',$2,'test','https://customer.example.test/v1') AS result",
    [historical.version, approvedEndpoints],
  )).rows[0].result;
  assert.equal(initialStars.amount, 1);
  const starsSnapshot = async () => (await db.pool.query(`SELECT to_jsonb(o) AS commerce,to_jsonb(t) AS stars
    FROM commerce_orders o JOIN telegram_checkouts t ON t.order_id=o.id WHERE o.id=$1`, [initialStars.id])).rows[0];
  const historicalRows = await starsSnapshot();
  const { migrate } = await import('../dist/database/migrate.js');
  await migrate(db.pool);
  await migrate(db.pool);
  assertCurrentMigrationHistory(await migrationHistory(), before);
  assert.deepEqual(await starsSnapshot(), historicalRows);

  const fixture = await catalogFixture(db.pool, actorId);
  const rolePool = async (role, script) => {
    const password = randomBytes(24).toString('hex');
    await db.pool.query(`CREATE ROLE ${role} LOGIN NOINHERIT PASSWORD '${password}'`);
    await db.pool.query(await readFile('deploy/' + script, 'utf8'));
    const url = new URL(db.url);
    url.username = role;
    url.password = password;
    const pool = new Pool({ connectionString: url.href });
    pool.on('error', () => {});
    rolePools.push(pool);
    return pool;
  };
  const gateway = await rolePool('gateway_runtime', 'least-privilege.sql');
  const shop = await rolePool('source_admin', 'source-admin-privileges.sql');
  const worker = await rolePool('procurement_worker', 'procurement-worker-privileges.sql');
  const { validateAdminPrivileges, validateGatewayPrivileges, validateProcurementWorkerPrivileges } =
    await import('../dist/admin/privileges.js');
  await Promise.all([validateAdminPrivileges(shop), validateGatewayPrivileges(gateway), validateProcurementWorkerPrivileges(worker)]);
  const call = async (action, args = {}, dbPool = shop) => (
    await dbPool.query('SELECT sepay_checkout($1,$2::jsonb) AS result', [action, JSON.stringify(args)])
  ).rows[0].result;
  await assert.rejects(call('due', {}, gateway), { code: '42501' });
  await assert.rejects(call('due', {}, worker), { code: '42501' });
  await assert.rejects(call('review', { actorId: randomUUID() }), { code: '42501' });
  await assert.rejects(shop.query('SELECT * FROM sepay_transfers'), { code: '42501' });

  const web = { channel: 'web', owner: secretHash() };
  const telegram = { channel: 'telegram', owner: '78112', botId: '8802', chatId: '78112' };
  const input = (owner, overrides = {}) => ({
    ...owner, reference: reference(), planVersionId: fixture.inherited.version, amountVnd: '129000',
    checkoutSeconds: 120, gatewayUrl: 'https://customer.example.test/v1', approvedEndpoints,
    account, bankCode: 'BANK', bankName: 'Fixture Bank', accountName: 'Fixture Merchant', ...overrides,
  });
  const record = (order, transactionId, overrides = {}) => ({
    account, transactionId, code: order.reference, amountVnd: order.amountVnd,
    occurredAt: order.createdAt, bankReference: 'receipt-' + transactionId, ...overrides,
  });
  const credentials = order => ({
    reference: order.reference, keyId: randomUUID(), keyHash: secretHash(),
    keyEnvelope: randomBytes(64).toString('base64url'), approvedEndpoints,
  });

  assert.deepEqual((await call('catalog', input(web))).plans.map(plan => plan.amountVnd), ['129000']);
  assert.equal((await call('create', input(web, { checkoutSeconds: 650 }))).reason, 'NO_STOCK');
  assert.equal((await call('create', input(telegram, { planVersionId: historical.version }))).reason, 'NO_STOCK');
  assert.equal((await db.pool.query('SELECT count(*)::integer AS count FROM clients')).rows[0].count, 0);

  const request = async (action, args, dbPool = shop) => (
    await dbPool.query('SELECT sepay_source_request($1,$2::jsonb) AS result', [action, JSON.stringify(args)])
  ).rows[0].result;
  const buyerRequest = input(web, { checkoutSeconds: 650, mayOpen: true });
  const waiting = await request('create', buyerRequest);
  const waitingLookup = { ...buyerRequest, checkoutSeconds: 120 };
  assert.equal(waiting.status, 'awaiting_source');
  assert.equal(waiting.account, undefined);
  assert.equal(waiting.orderId, undefined);
  assert.deepEqual(await request('create', buyerRequest), waiting);
  assert.deepEqual(await request('lookup', { ...waitingLookup, owner: secretHash() }), { status: 'not_found' });
  assert.deepEqual(await request('lookup', { ...waitingLookup, mayOpen: false }), waiting);
  assert.deepEqual(await request('lookup', { ...waitingLookup, amountVnd: '130000' }), waiting);
  assert.equal((await db.pool.query('SELECT count(*)::integer AS count FROM sepay_orders')).rows[0].count, 0);
  assert.notEqual((await call('record', record(waiting, 'before-stock', { occurredAt: new Date().toISOString() }))).status, 'accepted');
  assert.deepEqual((await request('queue', { actorId })).rows.map(row => row.reference), [waiting.reference]);
  await assert.rejects(request('queue', { actorId: randomUUID() }), { code: '42501' });
  await assert.rejects(request('queue', { actorId }, worker), { code: '42501' });
  await assert.rejects(shop.query('SELECT * FROM sepay_source_requests'), { code: '42501' });
  const concurrentLookup = await Promise.all([request('lookup', waitingLookup), request('lookup', waitingLookup)]);
  assert.deepEqual(concurrentLookup.map(order => order.status), ['pending', 'pending']);
  assert.equal(concurrentLookup[0].orderId, concurrentLookup[1].orderId);
  assert.equal(concurrentLookup[0].reference, waiting.reference);
  assert.equal(concurrentLookup[0].amountVnd, waiting.amountVnd);
  assert.equal((await request('queue', { actorId })).total, 0);
  const rejected = await call('record', record(concurrentLookup[0], 'source-request-release', { amountVnd: '129001' }));
  assert.equal(rejected.reason, 'AMOUNT_MISMATCH');

  const telegramWaiting = input(telegram, { planVersionId: historical.version, mayOpen: true });
  const firstTelegramRequest = await request('create', telegramWaiting);
  assert.equal(firstTelegramRequest.status, 'awaiting_source');
  assert.equal((await request('create', { ...telegramWaiting, reference: reference() })).reference, firstTelegramRequest.reference);
  assert.equal((await request('history', telegram))[0].reference, firstTelegramRequest.reference);
  await db.pool.query(`UPDATE sepay_source_requests SET created_at=now()-interval '2 days',
    expires_at=now()-interval '1 day' WHERE reference=$1`, [firstTelegramRequest.reference]);
  assert.equal((await request('lookup', telegramWaiting)).status, 'source_request_expired');
  assert.equal((await request('history', telegram))[0].status, 'source_request_expired');
  assert.equal((await request('queue', { actorId })).total, 0);

  const webInput = input(web);
  const telegramInput = input(telegram);
  const attempts = await Promise.all([call('create', webInput), call('create', telegramInput)]);
  assert.deepEqual(attempts.map(order => order.status).sort(), ['pending', 'unavailable']);
  const winnerIndex = attempts.findIndex(order => order.status === 'pending');
  const owner = [web, telegram][winnerIndex];
  const winningInput = [webInput, telegramInput][winnerIndex];
  const opened = attempts[winnerIndex];
  assert.equal((await call('create', winningInput)).reference, opened.reference);
  if (owner === telegram) assert.equal((await call('create', input(telegram))).reference, opened.reference);
  assert.equal((await call('lookup', { ...owner, reference: opened.reference, owner: owner === web ? secretHash() : '123' })).status, 'not_found');

  // A wrong amount closes the checkout: no top-up, the transfer goes to refund and the hold is released.
  assert.equal((await call('record', record(opened, '1', { amountVnd: '129001' }))).reason, 'AMOUNT_MISMATCH');
  const closed = await call('lookup', { ...owner, reference: opened.reference });
  assert.deepEqual([closed.status, closed.reason], ['review', 'AMOUNT_MISMATCH']);
  assert.equal(closed.receivedVnd, '129001');
  assert.equal((await db.pool.query('SELECT status FROM commerce_orders WHERE id=$1', [closed.orderId])).rows[0].status, 'CANCELLED');
  assert.equal((await call('record', record(opened, '1b'))).reason, 'ADDITIONAL_PAYMENT');
  assert.equal((await call('lookup', { ...owner, reference: opened.reference })).status, 'review');
  assert.ok(!(await call('due')).fulfill.some(item => item.reference === opened.reference));

  // Telegram notices and refund ownership on a second bot, so the race above cannot interfere.
  const tgBuyer = { channel: 'telegram', owner: '78113', botId: '8803', chatId: '78113' };
  const tg = await call('create', { ...input(tgBuyer) });
  assert.equal(tg.status, 'pending');
  assert.equal((await call('record', record(tg, 'tg-short', { amountVnd: '100000' }))).reason, 'AMOUNT_MISMATCH');
  assert.equal((await call('record', record(tg, 'tg-rest', { amountVnd: '29000' }))).reason, 'ADDITIONAL_PAYMENT');
  // A credit outside the order's bank scope never counts toward the buyer's order.
  const foreign = { ...record(tg, 'tg-foreign'), account: 'other-account' };
  assert.equal((await call('record', foreign)).reason, 'BANK_SCOPE_MISMATCH');
  assert.equal((await call('lookup', { ...tgBuyer, reference: tg.reference })).receivedVnd, '129000');
  const tgNotices = () => call('notices', { botId: tgBuyer.botId });
  let sent = await tgNotices();
  assert.deepEqual(sent.map(item => [item.reference, item.notice]), [[tg.reference, 'cancelled']]);
  // The lease stops a second poller; a send that was never acknowledged retries after it lapses.
  assert.deepEqual(await tgNotices(), []);
  await db.pool.query("UPDATE sepay_orders SET buyer_notice_claimed_at=buyer_notice_claimed_at-interval '3 minutes' WHERE reference=$1", [tg.reference]);
  assert.deepEqual((await tgNotices()).map(item => item.notice), ['cancelled']);

  // Only the admin who started a refund confirms it; another admin takes over explicitly.
  const otherActor = randomUUID();
  await db.pool.query(`INSERT INTO admin_users(id,login,password_hash,display_name)
    VALUES($1,'sepay-second@example.test','fixture','Second operator')`, [otherActor]);
  const short1 = { account, transactionId: 'tg-short' };
  assert.equal((await call('refund_claim', { ...short1, actorId })).claimed, true);
  assert.equal((await call('refund_claim', { ...short1, actorId: otherActor })).claimed, false);
  assert.equal((await call('refund_confirm', { ...short1, actorId: otherActor, bankReference: 'tg-r1', refundedVnd: '100000' })).reason,
    'REFUND_CLAIMED_BY_OTHER');
  assert.equal((await call('refund_handover', { ...short1, actorId })).reason, 'HANDOVER_UNAVAILABLE');
  // A takeover names the claim it replaces: a second takeover from the same stale view fails.
  const firstClaim = (await call('review', { actorId: otherActor })).transfers.find(item => item.transactionId === 'tg-short');
  assert.equal(firstClaim.refundClaimedByMe, false);
  assert.equal((await call('refund_handover', { ...short1, actorId: otherActor, expectedClaimedAt: 'epoch' })).reason, 'HANDOVER_STALE');
  assert.equal((await call('refund_handover', { ...short1, actorId: otherActor, expectedClaimedAt: firstClaim.refundClaimedAt })).status,
    'refund_pending');
  assert.equal((await call('refund_handover', { ...short1, actorId, expectedClaimedAt: firstClaim.refundClaimedAt })).reason,
    'HANDOVER_STALE');
  assert.equal((await call('refund_confirm', { ...short1, actorId, bankReference: 'tg-r1', refundedVnd: '100000' })).reason,
    'REFUND_CLAIMED_BY_OTHER');
  // Payouts are recorded one by one; the transfer is refunded once they add up, never beyond.
  // The operator mistypes the first payout (9000 instead of 90000) and corrects it; both entries are kept.
  const typo = await call('refund_confirm', { ...short1, actorId: otherActor, bankReference: 'tg-r1', refundedVnd: '9000' });
  assert.deepEqual([typo.status, typo.refundPaidVnd], ['refund_pending', '9000']);
  assert.equal((await call('review', { actorId })).summary.refundPendingVnd, '91000');
  const fix = { ...short1, actorId: otherActor, bankReference: 'tg-r1', expectedRevision: 0 };
  assert.equal((await call('refund_correct', { ...fix, actorId, refundedVnd: '90000' })).reason, 'REFUND_CLAIMED_BY_OTHER');
  assert.equal((await call('refund_correct', { ...fix, bankReference: 'nope', refundedVnd: '90000' })).reason, 'PAYOUT_NOT_FOUND');
  assert.equal((await call('refund_correct', { ...fix, refundedVnd: '100001' })).reason, 'REFUND_AMOUNT_EXCEEDED');
  assert.equal((await call('refund_correct', { ...fix, expectedRevision: undefined, refundedVnd: '90000' })).reason, 'PAYOUT_CHANGED');
  const partial = await call('refund_correct', { ...fix, refundedVnd: '90000' });
  assert.deepEqual([partial.status, partial.refundPaidVnd, partial.refundPayouts],
    ['refund_pending', '90000', [{ reference: 'tg-r1', amountVnd: '90000', corrected: true, revision: 1 }]]);
  // A retry of the applied correction is harmless; a stale one based on revision 0 is refused.
  assert.equal((await call('refund_correct', { ...fix, refundedVnd: '90000' })).refundPaidVnd, '90000');
  assert.equal((await call('refund_correct', { ...fix, refundedVnd: '80000' })).reason, 'PAYOUT_CHANGED');
  // The buyer sees what has been paid out so far while the refund is in progress.
  assert.equal((await call('lookup', { ...tgBuyer, reference: tg.reference })).refundPaidVnd, '90000');
  assert.equal((await call('review', { actorId })).summary.refundPendingVnd, '10000');
  assert.equal((await db.pool.query("SELECT count(*)::integer AS count FROM sepay_refund_payouts WHERE bank_reference='tg-r1'")).rows[0].count, 2);
  assert.equal((await call('refund_confirm', { ...short1, actorId: otherActor, bankReference: 'tg-r1', refundedVnd: '9000' })).reason,
    'REFUND_REFERENCE_USED');
  assert.equal((await call('refund_confirm', { ...short1, actorId: otherActor, bankReference: 'tg-r1', refundedVnd: '90000' })).status,
    'refund_pending');
  assert.equal((await call('refund_confirm', { ...short1, actorId: otherActor, bankReference: 'tg-r1', refundedVnd: '1000' })).reason,
    'REFUND_REFERENCE_USED');
  assert.equal((await call('refund_confirm', { ...short1, actorId: otherActor, bankReference: 'tg-r1b', refundedVnd: '10001' })).reason,
    'REFUND_AMOUNT_EXCEEDED');
  const full = await call('refund_confirm', { ...short1, actorId: otherActor, bankReference: 'tg-r1b', refundedVnd: '10000' });
  assert.deepEqual([full.status, full.refundReferences], ['refunded', ['tg-r1', 'tg-r1b']]);
  // The last payout was really 5000: correcting it reopens the completed refund.
  const reopenedShort = await call('refund_correct', { ...short1, actorId: otherActor, bankReference: 'tg-r1b', expectedRevision: 0,
    refundedVnd: '5000' });
  assert.deepEqual([reopenedShort.status, reopenedShort.refundPaidVnd], ['refund_pending', '95000']);
  // A reference recorded on the wrong transfer is voided there and then recorded on the right one.
  assert.equal((await call('refund_confirm', { ...short1, actorId: otherActor, bankReference: 'tg-r2', refundedVnd: '2000' })).refundPaidVnd,
    '97000');
  assert.equal((await call('refund_correct', { ...short1, actorId: otherActor, bankReference: 'tg-r2', expectedRevision: 0,
    refundedVnd: '0' })).refundPaidVnd, '95000');
  assert.equal((await call('refund_confirm', { ...short1, actorId: otherActor, bankReference: 'tg-r1c', refundedVnd: '5000' })).status,
    'refunded');
  assert.equal((await call('lookup', { ...tgBuyer, reference: tg.reference })).status, 'refund_pending');
  const rest = { account, transactionId: 'tg-rest', actorId };
  assert.equal((await call('refund_claim', rest)).claimed, true);
  // Taking over a voided reference must name the void's revision: an old or retried confirmation cannot reclaim it.
  assert.deepEqual(await call('payout_lookup', { actorId, account, bankReference: 'tg-r2' }),
    { status: 'ok', reference: 'tg-r2', revision: 1, transactionId: 'tg-short', amountVnd: '0', voided: true });
  assert.equal((await call('payout_lookup', { actorId, account, bankReference: 'tg-none' })).status, 'not_found');
  for (const stale of [{}, { expectedRevision: 0 }, { expectedRevision: 2 }, { expectedRevision: 2147483647 }]) {
    assert.equal((await call('refund_confirm', { ...rest, ...stale, bankReference: 'tg-r2', refundedVnd: '29000' })).reason,
      'REFUND_REFERENCE_USED');
  }
  assert.equal((await call('refund_confirm', { ...rest, bankReference: 'tg-r2', refundedVnd: '29000', expectedRevision: 1 })).status,
    'refunded');
  // A retried takeover is idempotent; the voided list no longer offers the reference.
  assert.equal((await call('refund_confirm', { ...rest, bankReference: 'tg-r2', refundedVnd: '29000', expectedRevision: 1 })).status,
    'refunded');
  assert.equal((await call('refund_confirm', { ...short1, actorId: otherActor, bankReference: 'tg-r2', refundedVnd: '2000',
    expectedRevision: 1 })).reason, 'REFUND_REFERENCE_USED');
  assert.equal((await call('payout_lookup', { actorId, account, bankReference: 'tg-r2' })).voided, false);
  // The largest revision token is compared without overflowing.
  assert.equal((await call('refund_correct', { ...rest, bankReference: 'tg-r2', expectedRevision: 2147483647,
    refundedVnd: '29000' })).reason, 'PAYOUT_CHANGED');
  const tgRefunded = await call('lookup', { ...tgBuyer, reference: tg.reference });
  assert.deepEqual([tgRefunded.status, tgRefunded.refundedVnd, tgRefunded.receivedVnd], ['refunded', '129000', '129000']);
  assert.deepEqual(tgRefunded.refundReferences, ['tg-r1', 'tg-r1b', 'tg-r1c', 'tg-r2']);
  // The voided entry can no longer be revived on the wrong transfer.
  assert.equal((await call('refund_correct', { ...short1, actorId: otherActor, bankReference: 'tg-r2', expectedRevision: 1,
    refundedVnd: '5000' })).reason, 'PAYOUT_NOT_FOUND');
  // Refunded before the cancellation was acknowledged: the cancellation still goes first, then the refund.
  assert.deepEqual(await tgNotices(), []);
  assert.equal((await call('noticed', { ...tgBuyer, reference: tg.reference })).status, 'refunded');
  sent = await tgNotices();
  assert.deepEqual(sent.map(item => [item.reference, item.notice, item.refundCycle]), [[tg.reference, 'refunded', 1]]);
  assert.equal((await call('noticed', { ...tgBuyer, reference: tg.reference, notice: 'refunded', refundCycle: 1 })).status, 'refunded');
  assert.deepEqual(await tgNotices(), []);
  // A later transfer reopens the refunded order; the buyer is told again when it is refunded.
  assert.equal((await call('record', record(tg, 'tg-late'))).reason, 'ADDITIONAL_PAYMENT');
  const reopened = await call('lookup', { ...tgBuyer, reference: tg.reference });
  assert.deepEqual([reopened.status, reopened.receivedVnd], ['refund_pending', '258000']);
  assert.deepEqual(await tgNotices(), []);
  const late = { account, transactionId: 'tg-late', actorId };
  assert.equal((await call('refund_claim', late)).claimed, true);
  assert.equal((await call('refund_confirm', { ...late, bankReference: 'tg-r3', refundedVnd: '129000' })).status, 'refunded');
  assert.equal((await call('lookup', { ...tgBuyer, reference: tg.reference })).status, 'refunded');
  assert.deepEqual((await tgNotices()).map(item => [item.notice, item.refundCycle]), [['refunded', 2]]);
  // A delayed acknowledgement for the first refund cannot consume the second one.
  assert.equal((await call('noticed', { ...tgBuyer, reference: tg.reference, notice: 'refunded', refundCycle: 1 })).status, 'not_found');
  assert.equal((await call('noticed', { ...tgBuyer, reference: tg.reference, notice: 'refunded', refundCycle: 2 })).status, 'refunded');
  const foreignRefund = { account: 'other-account', transactionId: 'tg-foreign', actorId };
  assert.equal((await call('refund_claim', foreignRefund)).claimed, true);
  assert.equal((await call('refund_confirm', { ...foreignRefund, bankReference: 'tg-r4', refundedVnd: '129000' })).status, 'refunded');
  assert.equal((await call('lookup', { ...tgBuyer, reference: tg.reference })).refundedVnd, '258000');

  const notices = await call('notices', { botId: telegram.botId });
  assert.deepEqual(notices.map(item => item.reference), owner === telegram ? [opened.reference] : []);
  if (owner === telegram) {
    assert.equal(notices[0].owner, telegram.owner);
    assert.equal((await call('noticed', { ...telegram, owner: '123', reference: opened.reference })).status, 'not_found');
    assert.equal((await call('noticed', { ...telegram, reference: opened.reference })).status, 'review');
    assert.deepEqual(await call('notices', { botId: telegram.botId }), []);
  } else {
    assert.equal((await call('noticed', { ...telegram, reference: opened.reference })).status, 'not_found');
  }
  // Refunding one transfer keeps the order pending refund while another transfer still awaits a decision.
  assert.equal((await call('refund_claim', { actorId, account, transactionId: '1b' })).claimed, true);
  assert.equal((await call('lookup', { ...owner, reference: opened.reference })).status, 'refund_pending');
  assert.equal((await call('refund_confirm', { actorId, account, transactionId: '1b', bankReference: 'refund-1b', refundedVnd: '129000' })).status, 'refunded');
  assert.equal((await call('lookup', { ...owner, reference: opened.reference })).status, 'refund_pending');

  // The buyer starts a new order on the released stock and pays the exact amount.
  const order = await call('create', { ...winningInput, reference: reference() });
  assert.equal(order.status, 'pending');
  assert.notEqual(order.reference, opened.reference);
  assert.equal((await call('record', record(order, '2'))).status, 'accepted');
  assert.equal((await call('record', record(order, '2'))).status, 'accepted');
  assert.equal((await call('record', record(order, '3'))).reason, 'ADDITIONAL_PAYMENT');
  assert.equal((await db.pool.query('SELECT count(*)::integer AS count FROM clients')).rows[0].count, 0);
  assert.deepEqual((await call('due')).fulfill.map(item => item.reference), [order.reference]);

  const grants = await Promise.all([call('fulfill', credentials(order)), call('fulfill', credentials(order))]);
  assert.equal(grants[0].status, 'fulfilled');
  assert.equal(grants[0].keyId, grants[1].keyId);
  const issued = await call('lookup', { ...owner, reference: order.reference });
  assert.match(issued.keyEnvelope, /^[A-Za-z0-9_-]+$/);
  assert.equal((await call('refund_claim', { actorId, account, transactionId: '2' })).reason, 'ALREADY_FULFILLED');
  const receipt = (await db.pool.query(`SELECT p.verification_method,e.starts_at=e.activated_at AS full_term,
      e.expires_at-e.starts_at=interval '20 minutes' AS advertised_interval,
      p.succeeded_at<=e.starts_at AS valid_activation,k.policy_type,k.auto_switch
    FROM commerce_fulfillments f JOIN commerce_payment_facts p ON p.id=f.payment_id
    JOIN entitlements e ON e.id=f.entitlement_id JOIN api_keys k ON k.id=f.initial_key_id WHERE f.order_id=$1`, [issued.orderId])).rows;
  assert.deepEqual(receipt, [{
    verification_method: 'SEPAY_HMAC', full_term: true, advertised_interval: true,
    valid_activation: true, policy_type: 'RESTRICTED', auto_switch: false,
  }]);
  assert.equal((await gateway.query('SELECT * FROM subscription_models_operational($1,$2,$3,false)',
    [issued.customerId, issued.keyId, approvedEndpoints])).rows.length, 1);
  assert.equal((await db.pool.query('SELECT currency,price_amount FROM plan_versions WHERE id=$1', [fixture.inherited.version])).rows[0].currency, 'XTR');
  assert.deepEqual(await starsSnapshot(), historicalRows);

  // The extra verified transfer can be refunded without affecting the issued key.
  const extra = { actorId, account, transactionId: '3' };
  assert.equal((await call('refund_claim', extra)).claimed, true);
  assert.equal((await call('refund_claim', extra)).claimed, false);
  assert.equal((await call('refund_confirm', { ...extra, bankReference: 'refund-3', refundedVnd: '129000' })).status, 'refunded');
  assert.equal((await call('lookup', { ...owner, reference: order.reference })).status, 'fulfilled');

  // Seed an already elapsed decision window while preserving the original bank timestamp.
  const agedReference = reference();
  const { rows: [aged] } = await db.pool.query(`WITH fixture AS MATERIALIZED (
      SELECT public.sepay_reserve(v,$1,129000,
        public.sepay_source(v.id,$2,clock_timestamp(),clock_timestamp()),
        date_trunc('second',clock_timestamp())-interval '32 minutes',
        date_trunc('second',clock_timestamp())-interval '31 minutes') AS shop_order,
        p.name
      FROM plan_versions v JOIN plans p ON p.id=v.plan_id WHERE v.id=$3
    )
    INSERT INTO sepay_orders(reference,order_id,channel,owner,account,gateway_url,plan_name,bank_code,bank_name,account_name,status)
    SELECT $1,(shop_order).id,'web',$4,$5,'https://customer.example.test/v1',name,'BANK','Fixture Bank','Fixture Merchant','paid'
    FROM fixture RETURNING reference`, [agedReference, approvedEndpoints, fixture.allocatable.version, web.owner, account]);
  await db.pool.query(`INSERT INTO sepay_transfers(account,transaction_id,code,amount_vnd,occurred_at,received_at,digest)
    SELECT $1,'aged',$2,129000,o.created_at,o.payment_deadline,repeat('a',64)
    FROM sepay_orders s JOIN commerce_orders o ON o.id=s.order_id WHERE s.reference=$2
  `, [account, aged.reference]);
  await db.pool.query(`INSERT INTO sepay_transfer_dispositions(account,transaction_id,reference,status)
    VALUES($1,'aged',$2,'accepted')`, [account, aged.reference]);
  const overdue = await call('due');
  assert.ok(!overdue.fulfill.some(item => item.reference === aged.reference));
  assert.ok(overdue.review.some(item => item.transactionId === 'aged' && item.stage === 'refund_due'));
  assert.equal((await call('fulfill', credentials(aged))).reason, 'REFUND_DECISION_REQUIRED');
  assert.deepEqual(await call('alerted', { account, transactionId: 'aged', stage: 'refund_due' }), { acknowledged: true });
  assert.ok(!(await call('due')).review.some(item => item.transactionId === 'aged' && item.stage === 'refund_due'));
  assert.equal((await call('retry', { actorId, reference: aged.reference, sourceId: fixture.allocatableSource, approvedEndpoints })).status, 'paid');
  assert.ok((await call('due')).fulfill.some(item => item.reference === aged.reference));
  assert.equal((await call('refund_claim', { actorId, account, transactionId: 'aged' })).claimed, true);
  assert.equal((await call('fulfill', credentials(aged))).status, 'refund_pending');
  assert.equal((await call('refund_confirm', { actorId, account, transactionId: 'aged', bankReference: 'refund-aged', refundedVnd: '129000' })).status, 'refunded');
  assert.equal((await call('lookup', { ...web, reference: aged.reference })).status, 'refunded');

  // A timely bank timestamp can settle after expiry if a new hold is possible.
  const shortInput = input(telegram, { planVersionId: fixture.allocatable.version, checkoutSeconds: 2 });
  const short = await call('create', shortInput);
  assert.equal(short.status, 'pending');
  assert.equal((await call('create', { ...shortInput, reference: reference() })).reference, short.reference);
  await setTimeout(2100);
  assert.equal((await call('lookup', { ...telegram, reference: short.reference })).status, 'expired');
  assert.equal((await call('record', record(short, '4', { occurredAt: short.expiresAt }))).reason, 'LATE_PAYMENT');
  // A late transfer of the wrong amount takes the late-payment path and does not cancel the order.
  assert.equal((await call('record', record(short, '4b', { occurredAt: short.expiresAt, amountVnd: '1000' }))).reason, 'LATE_PAYMENT');
  assert.equal((await call('lookup', { ...telegram, reference: short.reference })).status, 'expired');
  assert.equal((await call('record', record(short, '5', { code: null }))).reason, 'UNMATCHED_REFERENCE');
  assert.equal((await call('assign', { actorId, account, transactionId: '5', reference: short.reference })).status, 'accepted');
  const renewed = await call('fulfill', credentials(short));
  assert.equal(renewed.status, 'fulfilled');
  assert.notEqual(renewed.orderId, short.orderId);
  assert.equal((await call('due', { botId: telegram.botId })).delivery.some(item => item.reference === short.reference), true);
  assert.equal((await call('delivered', { ...telegram, owner: '123', reference: short.reference })).status, 'not_found');
  assert.equal((await call('delivered', { ...telegram, reference: short.reference })).status, 'fulfilled');
  assert.equal((await call('due', { botId: telegram.botId })).delivery.some(item => item.reference === short.reference), false);
  const history = await call('history', telegram);
  // Orders opened in the same second may list in either order.
  assert.ok(history.some(item => item.reference === short.reference));
  assert.ok(history.every(item => item.keyEnvelope === undefined));

  const review = await call('review', { actorId });
  assert.ok(review.transfers.some(transfer => transfer.reason === 'AMOUNT_MISMATCH'));
  assert.ok(review.transfers.some(transfer => transfer.reason === 'LATE_PAYMENT'));
  const alerts = await call('due');
  assert.ok(alerts.review.some(transfer => transfer.transactionId === '1' && transfer.stage === 'review'));
  assert.deepEqual(await call('alerted', { account, transactionId: '1', stage: 'review' }), { acknowledged: true });
  assert.ok(!(await call('due')).review.some(transfer => transfer.transactionId === '1'));

  // Refunding the last transfer of a wrong-amount order completes the buyer-visible refund.
  assert.equal((await call('refund_claim', { actorId, account, transactionId: '1' })).claimed, true);
  assert.equal((await call('refund_confirm', { actorId, account, transactionId: '1', bankReference: 'refund-1', refundedVnd: '129001' })).status, 'refunded');
  const refunded = await call('lookup', { ...owner, reference: opened.reference });
  assert.deepEqual([refunded.status, refunded.reason], ['refunded', 'AMOUNT_MISMATCH']);
  assert.equal(refunded.refundedVnd, '258001');
  assert.equal(refunded.receivedVnd, '258001');
  assert.deepEqual(refunded.refundReferences, ['refund-1b', 'refund-1']);

  // Telegram buyers get one refund notice; web buyers see the refund on the order page.
  const refundNotices = await call('notices', { botId: telegram.botId });
  if (owner === telegram) {
    assert.deepEqual(refundNotices.map(item => [item.reference, item.notice]), [[opened.reference, 'refunded']]);
    assert.equal((await call('noticed', { ...telegram, reference: opened.reference, notice: 'refunded', refundCycle: 1 })).status, 'refunded');
    assert.deepEqual(await call('notices', { botId: telegram.botId }), []);
  } else {
    assert.deepEqual(refundNotices, []);
  }

  // A changed payload for a fulfilled transfer is acknowledged only for the exact payload reviewed.
  assert.equal((await call('record', record(order, '2', { amountVnd: '129999' }))).reason, 'TRANSFER_ID_CONFLICT');
  const conflicted = (await call('review', { actorId })).transfers.find(item => item.transactionId === '2');
  assert.equal(conflicted.conflict, true);
  assert.equal((await call('conflict_ack', { actorId, account, transactionId: '2', conflictDigest: 'f'.repeat(64) })).reason,
    'CONFLICT_CHANGED');
  assert.equal((await call('conflict_ack', { actorId, account, transactionId: '2', conflictDigest: conflicted.conflictDigest })).status,
    'accepted');
  assert.ok(!(await call('review', { actorId })).transfers.some(item => item.transactionId === '2'));
  assert.equal((await db.pool.query("SELECT conflict_digest FROM sepay_operator_events WHERE action='conflict_ack'")).rows[0].conflict_digest,
    conflicted.conflictDigest);

  // Admin keeps a searchable refund history with who started and confirmed each refund.
  const audit = await call('review', { actorId });
  const last = audit.refunds.find(item => item.transactionId === '1');
  assert.deepEqual([last.refundBankReference, last.refundClaimedBy, last.refundConfirmedBy, last.orderAmountVnd, last.channel],
    ['refund-1', 'SePay test operator', 'SePay test operator', '129000', owner.channel]);
  assert.equal(audit.refunds[0].transactionId, '1');
  const openOrders = (await db.pool.query(
    "SELECT count(*)::integer AS count FROM sepay_orders WHERE status IN ('pending','expired','paid','review','refund_pending')")).rows[0].count;
  assert.deepEqual(audit.summary, { attention: audit.transfers.length, openOrders, refundedMatches: 8, pageSize: 30,
    refundPending: 0, refundPendingVnd: '0', refunded: 8, refundedVnd: '903001' });
  // Each lane pages on its own and the refund history is searchable by any payout reference.
  const second = await call('review', { actorId, limit: 1, refundedOffset: 1 });
  assert.equal(second.refunds.length, 1);
  assert.equal(second.refunds[0].transactionId, audit.refunds[1].transactionId);
  const found = await call('review', { actorId, refundSearch: 'TG-R1B' });
  assert.deepEqual([found.summary.refundedMatches, found.refunds.map(item => item.transactionId)], [1, ['tg-short']]);
  // Search is a literal, case-insensitive substring on every field; LIKE metacharacters match themselves.
  const partialOrder = await call('review', { actorId, refundSearch: tg.reference.slice(2, 12).toLowerCase() });
  assert.deepEqual(partialOrder.refunds.map(item => item.transactionId).sort(), ['tg-late', 'tg-rest', 'tg-short']);
  for (const literal of ['%', '_', '\\']) assert.equal((await call('review', { actorId, refundSearch: literal })).summary.refundedMatches, 0);
  const attention = (await call('review', { actorId })).transfers.filter(item => item.status === 'review');
  assert.ok(attention.length >= 2);
  const page2 = (await call('review', { actorId, limit: 1, attentionOffset: 1 })).transfers.filter(item => item.status === 'review');
  assert.deepEqual(page2.map(item => item.transactionId), [attention[1].transactionId]);
  assert.ok(audit.transfers.some(item => item.transactionId === '4b'));
  assert.ok(!audit.transfers.some(item => item.status === 'refunded'));
});
