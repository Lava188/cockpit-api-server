// Task 3.10 migration 052: VND-funded native credit lots and their FIFO ledger.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { procurementEnvironment } = require('./fixtures/procurement-setup.cjs');

const COIN = 1_000_000n; // native scale 6
const coin = n => (BigInt(n) * COIN).toString();
const ceilDiv = (a, b) => (a + b - 1n) / b;
const refusal = reason => error => error.reason === reason || error.message === reason;

// Reference model of the ledger: lots in FIFO order with their remaining native units and VND.
function allocate(lots, need) {
  let left = need;
  const slices = [];
  for (const lot of lots) {
    if (left === 0n) break;
    if (lot.native === 0n) continue;
    const take = left < lot.native ? left : lot.native;
    const cost = take === lot.native ? lot.vnd : ceilDiv(lot.vnd * take, lot.native);
    slices.push({ lot, take, cost });
    left -= take;
  }
  if (left > 0n) return null;
  for (const s of slices) { s.lot.native -= s.take; s.lot.vnd -= s.cost; }
  return slices;
}

test('3.10 native credit lots: FIFO, exact rounding, reservations, settlement and reports', { timeout: 600000 }, async t => {
  const env = await procurementEnvironment(t, { name: 'shop_tns_credit_test' });
  const { owner, admin, worker, actor, supplierId, account, walletId, offer, value } = env;
  const db = { pool: admin, transaction: async run => {
    const client = await admin.connect();
    try { await client.query('BEGIN'); const result = await run(client); await client.query('COMMIT'); return result; }
    catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  } };
  const { ConnectorsAdmin } = await import('../dist/procurement/connectors-admin.js');
  const service = new ConnectorsAdmin(db, { validate: () => ({ ok: false, errors: [] }) });
  await env.approve({}, account);
  const policy = await value(owner, 'SELECT id AS result FROM procurement_policies WHERE account_id=$1 ORDER BY revision DESC LIMIT 1', [account]);

  // One statement: quote, Admin batch intent and job on the given accounting wallet.
  async function insertJob(wallet, state = 'BUDGET_HELD') {
    return value(owner, `WITH q AS (INSERT INTO procurement_quotes(offer_id,account_id,quantity,unit_minor,fee_minor,discount_minor,total_minor,currency,
        supplier_quote_ref,observed_at,expires_at,requested_by) VALUES($1,$2,1,1000,0,0,1000,'VND',$3,clock_timestamp(),clock_timestamp()+interval '1 hour',$4)
        RETURNING id), i AS (INSERT INTO procurement_intents(kind,offer_id,account_id,policy_id,quote_id,quantity,max_total_minor,currency,expires_at,created_by)
        SELECT 'ADMIN_BATCH',$1,$2,$5,q.id,1,1000,'VND',clock_timestamp()+interval '1 hour',$4 FROM q RETURNING id)
      INSERT INTO procurement_jobs(intent_id,account_id,wallet_id,offer_id,policy_id,reference,quantity,max_total_minor,currency,state,deadline_at)
      SELECT i.id,$2,$6,$1,$5,$7,1,1000,'VND',$8,clock_timestamp()+interval '1 hour' FROM i RETURNING id AS result`,
      [offer, account, 'q-' + randomUUID().slice(0, 12), actor, policy, wallet, 'tns-' + randomUUID().replaceAll('-', ''), state]);
  }
  let walletCount = 0;
  async function nativeWallet() {
    const wallet = await value(owner, "INSERT INTO procurement_wallets(supplier_id,external_ref,currency,minor_scale) VALUES($1,$2,'VND',0) RETURNING id AS result",
      [supplierId, 'coin-' + (++walletCount)]);
    await service.declareNative(actor, wallet, { currency: 'COIN', scale: 6 });
    return wallet;
  }
  const daysAgo = d => new Date(Date.now() - d * 86400000).toISOString();
  const topup = (wallet, ref, vndPaid, native, creditedAt, extra = {}) => service.topup(actor, wallet, { topupRef: ref, vndPaid: String(vndPaid),
    nativeCreditedMinor: String(native), creditedAt, evidenceRef: 'bank/' + ref, ...extra });
  const reserve = (job, native) => value(owner, 'SELECT procurement_credit_reserve($1,$2) AS result', [job, String(native)]);
  const settle = (job, native) => value(owner, 'SELECT procurement_credit_settle($1,$2) AS result', [job, String(native)]);
  const release = job => value(owner, 'SELECT procurement_credit_release($1) AS result', [job]);
  const summary = wallet => service.credit(actor, wallet);

  await t.test('native wallet declaration: VND accounting wallet only, immutable, replayable', async () => {
    const declared = await service.declareNative(actor, walletId, { currency: 'COIN', scale: 6 });
    assert.equal(declared.replayed, false);
    assert.equal((await service.declareNative(actor, walletId, { currency: 'COIN', scale: 6 })).replayed, true);
    await assert.rejects(service.declareNative(actor, walletId, { currency: 'COIN', scale: 2 }), refusal('CREDIT_NATIVE_FIXED'));
    const usd = await value(owner, "INSERT INTO procurement_wallets(supplier_id,external_ref,currency,minor_scale) VALUES($1,'usd','USD',2) RETURNING id AS result", [supplierId]);
    await assert.rejects(service.declareNative(actor, usd, { currency: 'COIN', scale: 6 }), refusal('AUTO_WALLET_NOT_VND'));
    await assert.rejects(service.declareNative(actor, walletId, { currency: 'VND', scale: 0 }), error => error.status === 400);
    await assert.rejects(owner.query('UPDATE procurement_native_wallets SET native_scale=2'), /history|immutable/i);
    const plain = await value(owner, "INSERT INTO procurement_wallets(supplier_id,external_ref,currency,minor_scale) VALUES($1,'plain','VND',0) RETURNING id AS result", [supplierId]);
    await assert.rejects(topup(plain, 'x1', 1000, coin(1), daysAgo(1)), refusal('CREDIT_WALLET_NOT_NATIVE'));
    const job = await insertJob(plain);
    await assert.rejects(reserve(job, coin(1)), /CREDIT_WALLET_NOT_NATIVE/);
  });

  await t.test('top-up idempotency: same body replays the same lot, a different body is refused', async () => {
    const at = daysAgo(10);
    const lot = await topup(walletId, 'QR-0001', 240000, coin(120), at, { note: 'Nạp lần 1' });
    assert.equal(lot.replayed, false);
    const replay = await topup(walletId, 'QR-0001', 240000, coin(120), at, { note: 'Nạp lần 1' });
    assert.equal(replay.id, lot.id);
    assert.equal(replay.replayed, true);
    await assert.rejects(topup(walletId, 'QR-0001', 240001, coin(120), at, { note: 'Nạp lần 1' }), refusal('CREDIT_TOPUP_CONFLICT'));
    await assert.rejects(topup(walletId, 'QR-0001', 240000, coin(121), at, { note: 'Nạp lần 1' }), refusal('CREDIT_TOPUP_CONFLICT'));
    await assert.rejects(topup(walletId, 'QR-0001', 240000, coin(120), at), refusal('CREDIT_TOPUP_CONFLICT'));
    await assert.rejects(topup(walletId, 'QR-0002', 0, coin(1), at), error => error.status === 400);
    await assert.rejects(topup(walletId, 'QR-0002', 10, coin(1), new Date(Date.now() + 86400000).toISOString()), refusal('CREDIT_TOPUP_INVALID'));
    assert.equal(Number(await value(owner, "SELECT count(*) AS result FROM admin_audit_logs WHERE action='procurement.credit.topup'")), 1);
    await assert.rejects(owner.query('UPDATE procurement_credit_lots SET vnd_paid=1'), /history|immutable/i);
    await assert.rejects(owner.query('DELETE FROM procurement_credit_lots'), /history|immutable/i);
  });

  await t.test('FIFO across three lots with different rates, by credited time', async () => {
    const w = await nativeWallet();
    const a = await topup(w, 'A', 240000, coin(120), daysAgo(3)); // 2,000 VND per coin
    const b = await topup(w, 'B', 300000, coin(100), daysAgo(1)); // 3,000 VND per coin
    const c = await topup(w, 'C', 100000, coin(40), daysAgo(2));  // 2,500 VND per coin, credited before B
    const first = await reserve(await insertJob(w), coin(150));
    assert.equal(first.ok, true);
    assert.deepEqual(first.allocations, [{ lotId: a.id, nativeMinor: coin(120), vndMinor: '240000' },
      { lotId: c.id, nativeMinor: coin(30), vndMinor: '75000' }]);
    assert.equal(first.vndMinor, '315000');
    const second = await reserve(await insertJob(w), coin(50));
    assert.deepEqual(second.allocations, [{ lotId: c.id, nativeMinor: coin(10), vndMinor: '25000' },
      { lotId: b.id, nativeMinor: coin(40), vndMinor: '120000' }]);
    const report = await summary(w);
    assert.deepEqual(report.lots.map(l => l.vndPerUnit), ['2000.000000', '2500.000000', '3000.000000']);
    assert.deepEqual(report.lots.map(l => l.remainingNativeMinor), ['0', '0', coin(60)]);
  });

  await t.test('reservations round up; exhausting a lot allocates exactly what was paid', async () => {
    const w = await nativeWallet();
    await topup(w, 'R', 100, coin(3), daysAgo(1));
    const parts = [];
    for (let i = 0; i < 3; i++) parts.push((await reserve(await insertJob(w), coin(1))).vndMinor);
    assert.deepEqual(parts, ['34', '33', '33']);
    const w2 = await nativeWallet();
    await topup(w2, 'R2', 1, coin(1000), daysAgo(1));
    assert.equal((await reserve(await insertJob(w2), 1)).vndMinor, '1', 'one native minor unit of a cheap lot still costs 1 VND');
    assert.equal((await reserve(await insertJob(w2), 1000n * COIN - 1n)).vndMinor, '0', 'the rest of the lot carries the rest of its VND');
  });

  await t.test('CREDIT_INSUFFICIENT reserves nothing; reserve is idempotent per job; closed jobs are refused', async () => {
    const w = await nativeWallet();
    await topup(w, 'I1', 50000, coin(20), daysAgo(2));
    await topup(w, 'I2', 50000, coin(20), daysAgo(1));
    const job = await insertJob(w);
    const short = await reserve(job, coin(41));
    assert.deepEqual(short, { ok: false, block: 'CREDIT_INSUFFICIENT', jobId: job, nativeMinor: coin(41), availableNativeMinor: coin(40) });
    assert.equal(Number(await value(owner, 'SELECT count(*) AS result FROM procurement_credit_entries WHERE job_id=$1', [job])), 0);
    const first = await reserve(job, coin(25));
    const again = await reserve(job, coin(25));
    assert.equal(again.replayed, true);
    assert.deepEqual(again.allocations, first.allocations);
    assert.equal(again.vndMinor, first.vndMinor);
    await assert.rejects(reserve(job, coin(26)), /CREDIT_RESERVATION_MISMATCH/);
    await assert.rejects(reserve(job, 0), /CREDIT_AMOUNT_INVALID/);
    await assert.rejects(reserve(await insertJob(w, 'CANCELLED'), coin(1)), /CREDIT_JOB_CLOSED/);
  });

  await t.test('settling less than reserved releases the rest; overrun keeps the reservation; release is idempotent', async () => {
    const w = await nativeWallet();
    const a = await topup(w, 'S1', 20000, coin(10), daysAgo(2)); // 2,000 per coin
    const b = await topup(w, 'S2', 30000, coin(10), daysAgo(1)); // 3,000 per coin
    const job = await insertJob(w);
    const held = await reserve(job, coin(15));
    assert.equal(held.vndMinor, '35000');
    const over = await settle(job, coin(16));
    assert.deepEqual(over, { ok: false, block: 'CREDIT_OVERRUN', jobId: job, nativeChargedMinor: coin(16), reservedNativeMinor: coin(15) });
    assert.equal((await value(owner, 'SELECT procurement_credit_job_state($1) AS result', [job])).state, 'RESERVED', 'an overrun keeps the hold');
    const settled = await settle(job, coin(12));
    assert.equal(settled.ok, true);
    assert.equal(settled.vndMinor, '26000', 'FIFO inside the reservation: 10 coin at 2,000 then 2 coin at 3,000');
    assert.equal(settled.releasedNativeMinor, coin(3));
    assert.equal(settled.state, 'SETTLED');
    assert.equal((await settle(job, coin(12))).replayed, true);
    await assert.rejects(settle(job, coin(11)), /CREDIT_SETTLEMENT_MISMATCH/);
    assert.equal((await release(job)).replayed, true, 'nothing left to release');
    const report = await summary(w);
    assert.deepEqual(report.lots.map(l => [l.id, l.remainingNativeMinor, l.remainingVnd]), [[a.id, '0', '0'], [b.id, coin(8), '24000']]);
    const gone = await insertJob(w);
    await reserve(gone, coin(4));
    const released = await release(gone);
    assert.equal(released.releasedNativeMinor, coin(4));
    assert.equal(released.releasedVndMinor, '12000');
    assert.equal(released.state, 'RELEASED');
    assert.equal((await release(gone)).replayed, true);
    await assert.rejects(settle(await insertJob(w), coin(1)), /CREDIT_NOT_RESERVED/);
    await assert.rejects(owner.query('UPDATE procurement_credit_entries SET native_minor=0'), /history|immutable/i);
    await assert.rejects(owner.query('DELETE FROM procurement_credit_entries'), /history|immutable/i);
    // Zero charge releases everything; a replay of the zero settlement returns the same result.
    const none = await insertJob(w);
    await reserve(none, coin(1));
    assert.equal((await settle(none, 0)).vndMinor, '0');
    assert.equal((await settle(none, 0)).replayed, true);
  });

  await t.test('concurrent reservations on two connections never over-allocate', async () => {
    for (let round = 0; round < 10; round++) {
      const w = await nativeWallet();
      await topup(w, 'C' + round, 100000, coin(100), daysAgo(1));
      const jobs = [await insertJob(w), await insertJob(w), await insertJob(w)];
      const results = await Promise.all(jobs.map(job => reserve(job, coin(45))));
      assert.equal(results.filter(r => r.ok).length, 2, JSON.stringify(results));
      assert.equal(results.filter(r => r.block === 'CREDIT_INSUFFICIENT').length, 1);
      const report = await summary(w);
      assert.equal(report.totals.reservedNativeMinor, coin(90));
      assert.equal(report.totals.remainingNativeMinor, coin(10));
      assert.equal(report.reconciliation.vndBalanced, true);
    }
  });

  await t.test('corrections are audited and never leave a lot negative or with stranded VND', async () => {
    const w = await nativeWallet();
    const lot = await topup(w, 'K', 10000, coin(10), daysAgo(1));
    const job = await insertJob(w);
    await reserve(job, coin(6));
    await assert.rejects(service.correct(actor, lot.id, { requestId: randomUUID(), nativeDeltaMinor: '-' + coin(5), vndDelta: '0', reason: 'Lệch số dư' }), refusal('CREDIT_NEGATIVE'));
    await assert.rejects(service.correct(actor, lot.id, { requestId: randomUUID(), nativeDeltaMinor: '0', vndDelta: '-5000', reason: 'Lệch số dư' }), refusal('CREDIT_NEGATIVE'));
    await assert.rejects(service.correct(actor, lot.id, { requestId: randomUUID(), nativeDeltaMinor: '-' + coin(4), vndDelta: '0', reason: 'Lệch số dư' }), refusal('CREDIT_NEGATIVE'),
      'no VND may stay on a lot without native units');
    await assert.rejects(service.correct(actor, lot.id, { requestId: randomUUID(), nativeDeltaMinor: '0', vndDelta: '0', reason: 'Không đổi' }), error => error.status === 400);
    const fixed = await service.correct(actor, lot.id, { requestId: randomUUID(), nativeDeltaMinor: coin(2), vndDelta: '0', reason: 'Nhà cung cấp tặng thêm' });
    assert.equal(fixed.nativeRemainingMinor, coin(6));
    const dropBody = { requestId: randomUUID(), nativeDeltaMinor: '-' + coin(6), vndDelta: '-4000', reason: 'Coin bị trừ ngoài hệ thống' };
    const drop = await service.correct(actor, lot.id, dropBody);
    assert.equal(drop.nativeRemainingMinor, '0');
    assert.equal(drop.vndRemaining, '0');
    // W6 follow-up: requestId is required; a replay with the same body returns the same entry (no second write,
    // no second audit row) and a different body under the same requestId is refused.
    await assert.rejects(service.correct(actor, lot.id, { nativeDeltaMinor: coin(1), vndDelta: '0', reason: 'Thiếu mã' }), error => error.status === 400);
    const replay = await service.correct(actor, lot.id, dropBody);
    assert.equal(replay.replayed, true);
    assert.equal(String(replay.id), String(drop.id));
    await assert.rejects(service.correct(actor, lot.id, { ...dropBody, vndDelta: '-3999' }), refusal('CREDIT_REQUEST_CONFLICT'));
    await assert.rejects(service.correct(actor, lot.id, { ...dropBody, reason: 'Lý do khác' }), refusal('CREDIT_REQUEST_CONFLICT'));
    assert.equal(Number(await value(owner, "SELECT count(*) AS result FROM admin_audit_logs WHERE action='procurement.credit.correction'")), 2);
    // The database refuses a negative lot even when an entry is written directly.
    await assert.rejects(owner.query(`INSERT INTO procurement_credit_entries(lot_id,kind,native_minor,vnd_minor,reason,actor,request_id)
      VALUES($1,'CORRECTION',-1,0,'direct write',$2,gen_random_uuid())`, [lot.id, actor]), /CREDIT_NEGATIVE/);
    // Releasing the reservation brings its units back.
    await release(job);
    const report = await summary(w);
    assert.equal(report.lots[0].remainingNativeMinor, coin(6));
    assert.equal(report.lots[0].remainingVnd, '6000');
    assert.equal(report.reconciliation.vndBalanced, true);
    assert.equal(report.reconciliation.nativeBalanced, true);
  });

  await t.test('manual coin purchases debit FIFO through the combined Admin entry point only', async () => {
    const w = await nativeWallet();
    await topup(w, 'M1', 24000, coin(12), daysAgo(2));
    await topup(w, 'M2', 30000, coin(10), daysAgo(1));
    const buy = (ref, wallet, native) => value(admin, 'SELECT procurement_record_manual_coin_purchase($1,$2,$3,$4) AS result', [actor, {
      offerId: offer, quantity: 1, currency: 'VND', paymentRef: ref, purchasedAt: new Date().toISOString() }, wallet, native]);
    const first = await buy('coin-order-1', w, coin(15));
    assert.equal(first.paidMinor, '33000');
    assert.equal(first.credit.vndMinor, '33000');
    assert.equal(first.credit.allocations.length, 2);
    const replay = await buy('coin-order-1', w, coin(15));
    assert.equal(replay.credit.replayed, true);
    assert.equal(replay.paidMinor, '33000');
    await assert.rejects(buy('coin-order-1', w, coin(14)), /CREDIT_DEBIT_MISMATCH/);
    await assert.rejects(buy('coin-order-2', w, coin(8)), /CREDIT_INSUFFICIENT/);
    const header = (await owner.query('SELECT * FROM procurement_manual_debits WHERE manual_purchase_id=$1', [first.id])).rows[0];
    assert.deepEqual({ wallet: header.wallet_id, currency: header.native_currency, scale: header.native_scale, native: header.native_minor,
      vnd: header.vnd_minor }, { wallet: w, currency: 'COIN', scale: 6, native: coin(15), vnd: '33000' });
    const recorded = (await owner.query('SELECT currency,minor_scale,paid_minor FROM procurement_manual_purchases WHERE id=$1', [first.id])).rows[0];
    assert.deepEqual(recorded, { currency: 'VND', minor_scale: 0, paid_minor: '33000' }, 'the purchase records VND, not coin');
    const elsewhere = await value(owner, "INSERT INTO procurement_suppliers(code,name,connector,environment) VALUES('elsewhere','Elsewhere','elsewhere','LIVE') RETURNING id AS result");
    const foreign = await value(owner, "INSERT INTO procurement_wallets(supplier_id,external_ref,currency,minor_scale) VALUES($1,'f','VND',0) RETURNING id AS result", [elsewhere]);
    await service.declareNative(actor, foreign, { currency: 'COIN', scale: 6 });
    await assert.rejects(buy('coin-order-3', foreign, coin(1)), /CREDIT_WALLET_MISMATCH/);
    await assert.rejects(value(admin, 'SELECT procurement_record_manual_coin_purchase($1,$2,$3,$4) AS result', [randomUUID(), {
      offerId: offer, quantity: 1, currency: 'VND', paymentRef: 'x', purchasedAt: new Date().toISOString() }, w, coin(1)]), /operator unavailable/);
    // A VND-only manual purchase cannot get a coin debit attached afterwards.
    await value(admin, 'SELECT procurement_record_manual_purchase($1,$2) AS result', [actor, {
      offerId: offer, quantity: 1, paidMinor: '5000', currency: 'VND', paymentRef: 'vnd-only', purchasedAt: new Date().toISOString() }]);
    await assert.rejects(buy('vnd-only', w, coin(1)), /CREDIT_DEBIT_MISMATCH/);
    // W8 #10/#11: the raw debit is private; no runtime role can call it.
    for (const pool of [admin, worker]) {
      await assert.rejects(value(pool, 'SELECT procurement_credit_manual_debit($1,$2,$3,$4) AS result', [actor, first.id, w, coin(1)]), /permission denied/);
    }
  });

  await t.test('W8 #11: concurrent manual coin purchases of one payment across two wallets debit exactly once', async () => {
    const w1 = await nativeWallet();
    const w2 = await nativeWallet();
    await topup(w1, 'R1', 10000, coin(10), daysAgo(1));
    await topup(w2, 'R2', 10000, coin(10), daysAgo(1));
    const fields = { offerId: offer, quantity: 1, currency: 'VND', paymentRef: 'race-1', purchasedAt: new Date().toISOString() };
    const results = await Promise.allSettled([w1, w2, w1, w2].map(wallet =>
      value(admin, 'SELECT procurement_record_manual_coin_purchase($1,$2,$3,$4) AS result', [actor, fields, wallet, coin(3)])));
    const ok = results.filter(r => r.status === 'fulfilled');
    const refused = results.filter(r => r.status === 'rejected');
    assert.ok(ok.length >= 1);
    for (const r of refused) assert.match(r.reason.message, /CREDIT_DEBIT_MISMATCH/);
    const wallets = new Set(ok.map(r => r.value.credit.walletId));
    assert.equal(wallets.size, 1, 'every success names the same wallet');
    const debits = await owner.query(`SELECT l.wallet_id,sum(e.native_minor)::text AS native FROM procurement_credit_entries e
      JOIN procurement_credit_lots l ON l.id=e.lot_id JOIN procurement_manual_purchases m ON m.id=e.manual_purchase_id
      WHERE m.payment_ref='race-1' GROUP BY l.wallet_id`);
    assert.deepEqual(debits.rows.map(r => r.native), ['-' + coin(3)]);
    assert.equal(Number(await value(owner, "SELECT count(*) AS result FROM procurement_manual_debits h JOIN procurement_manual_purchases m ON m.id=h.manual_purchase_id WHERE m.payment_ref='race-1'")), 1);
  });

  await t.test('W8 #10: raw reserve, settle, release and test evidence are denied to every runtime role', async () => {
    const w = await nativeWallet();
    const job = await insertJob(w);
    for (const pool of [admin, worker]) {
      for (const sql of ['SELECT procurement_credit_reserve($1,1)', 'SELECT procurement_credit_settle($1,1)', 'SELECT procurement_credit_release($1)']) {
        await assert.rejects(pool.query(sql, [job]), /permission denied/, sql);
      }
      await assert.rejects(pool.query("SELECT procurement_connector_read_test_record($1,'LIVE',true,'{}')", [randomUUID()]), /permission denied/);
    }
  });

  await t.test('the report keeps top-up cash and consumed cost apart and reconciles', async () => {
    const w = await nativeWallet();
    await topup(w, 'P1', 240000, coin(120), daysAgo(2));
    await topup(w, 'P2', 150000, coin(50), daysAgo(1));
    const bought = await insertJob(w);
    await reserve(bought, coin(100));
    await settle(bought, coin(100)); // 200,000 VND
    const open = await insertJob(w);
    await reserve(open, coin(30)); // 20 coin at 2,000 + 10 coin at 3,000 = 70,000 VND
    const report = await summary(w);
    assert.equal(report.native.currency, 'COIN');
    assert.equal(report.native.scale, 6);
    assert.deepEqual(report.totals, {
      topupCashVnd: '390000', nativeCreditedMinor: coin(170), correctionVnd: '0', correctionNativeMinor: '0',
      consumedCostVnd: '200000', consumedNativeMinor: coin(100), reservedVnd: '70000', reservedNativeMinor: coin(30),
      remainingVnd: '120000', remainingNativeMinor: coin(40) });
    assert.deepEqual(report.reconciliation, { vndBalanced: true, nativeBalanced: true, openReservations: 1 });
    await assert.rejects(service.credit(randomUUID(), w), error => error.status === 404);
  });

  await t.test('property: random top-ups and purchases conserve VND exactly and match the reference model', async () => {
    let seed = 0x5eed1234;
    const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x80000000; };
    const big = (min, max) => BigInt(min + Math.floor(rand() * (max - min + 1)));
    for (let iteration = 0; iteration < 200; iteration++) {
      const w = await nativeWallet();
      const count = 1 + Math.floor(rand() * 4);
      const model = [];
      let paid = 0n;
      for (let i = 0; i < count; i++) {
        const vnd = big(1, 5_000_000);
        const native = big(1, 3_000) * (rand() < 0.5 ? COIN : 1n) + big(0, 999);
        const credited = daysAgo(1 + rand() * 30);
        const lot = await topup(w, `L${iteration}-${i}`, vnd, native, credited);
        model.push({ id: lot.id, at: Date.parse(credited), native, vnd });
        paid += vnd;
      }
      model.sort((x, y) => x.at - y.at || (x.id < y.id ? -1 : 1));
      let remaining = model.reduce((s, l) => s + l.native, 0n);
      let consumed = 0n;
      for (let step = 0; remaining > 0n; step++) {
        const amount = step >= 12 || rand() < 0.25 ? remaining : 1n + BigInt(Math.floor(rand() * Number(remaining)));
        const job = await insertJob(w);
        const reserved = await reserve(job, amount);
        const slices = allocate(model, amount);
        assert.equal(reserved.ok, true);
        assert.deepEqual(reserved.allocations, slices.map(s => ({ lotId: s.lot.id, nativeMinor: s.take.toString(), vndMinor: s.cost.toString() })));
        const roll = rand();
        if (roll < 0.15) {
          await release(job);
          for (const s of slices) { s.lot.native += s.take; s.lot.vnd += s.cost; }
          continue;
        }
        const charged = roll < 0.6 ? amount : BigInt(Math.floor(rand() * Number(amount + 1n)));
        const result = await settle(job, charged);
        let left = charged;
        let cost = 0n;
        for (const s of slices) {
          const c = left < s.take ? left : s.take;
          const part = c === s.take ? s.cost : c === 0n ? 0n : ceilDiv(s.cost * c, s.take);
          s.lot.native += s.take - c;
          s.lot.vnd += s.cost - part;
          cost += part;
          left -= c;
        }
        assert.equal(result.vndMinor, cost.toString());
        consumed += cost;
        remaining -= charged;
      }
      assert.equal(consumed, paid, `iteration ${iteration}: consuming every lot allocates exactly the VND paid`);
      const report = await summary(w);
      assert.equal(report.totals.consumedCostVnd, paid.toString());
      assert.equal(report.totals.remainingVnd, '0');
      assert.equal(report.totals.remainingNativeMinor, '0');
      assert.equal(report.reconciliation.vndBalanced, true);
    }
  });
});
