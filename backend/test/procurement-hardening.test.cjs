// Task 3.9: procurement go-live hardening. VND-only automatic purchase, quote above the approved price stops,
// no fallback to another offer, pilot allow-list for Buyer-driven purchase, durable Admin alerts on Telegram
// (fake transport only) and the private bot token file.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { mkdtempSync, writeFileSync, chmodSync, symlinkSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { procurementEnvironment, realm } = require('./fixtures/procurement-setup.cjs');

const op = () => randomUUID().replaceAll('-', '').slice(0, 16);
const rejects = (promise, pattern) => assert.rejects(promise, error => pattern.test(error.message));

test('3.9 procurement hardening', { timeout: 300000 }, async t => {
  const env = await procurementEnvironment(t, { pilotAll: false });
  const { owner, admin, actor, product, version, value, publicEndpoint, at, account, supplierId, supplier, newWorker, drain } = env;
  const bot = '319';
  const db = { pool: admin, transaction: async run => {
    const client = await admin.connect();
    try { await client.query('BEGIN'); const result = await run(client); await client.query('COMMIT'); return result; }
    catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  } };
  const { ProcurementCatalog } = await import('../dist/procurement/catalog.js');
  const { ProcurementAdmin } = await import('../dist/procurement/admin.js');
  const { ProcurementOperations, ProcurementAlertSender, renderAlert, alertLabel, formatMinor } = await import('../dist/procurement/alerts.js');
  const catalog = new ProcurementCatalog(db);
  const procurement = new ProcurementAdmin(db, { approvedPublicHttps: () => [publicEndpoint] });
  const ops = new ProcurementOperations(db);
  const call = (sql, args) => value(admin, sql, args);
  const job = async id => (await owner.query('SELECT state,last_reason FROM procurement_jobs WHERE id=$1', [id])).rows[0];
  const alerts = async () => (await owner.query('SELECT kind,reason,dedupe_key,status,payload FROM procurement_alerts ORDER BY created_at,id')).rows;
  const demand = (buyer, operation = op()) => call('SELECT procurement_buyer_demand($1,$2,$3,$4,$5,$6,$7,$8) AS result',
    [bot, buyer, version, operation, [publicEndpoint], 'test', null, false]);
  const quiesce = async () => {
    await owner.query("UPDATE procurement_holds SET state='RELEASED' WHERE state='HELD'");
    await owner.query("UPDATE procurement_jobs SET state='CANCELLED',lease_owner=NULL,lease_expires_at=NULL WHERE state NOT IN ('CANCELLED','CLOSED','ELIGIBLE','FAILED','UNFULFILLED','REJECTED_FINAL','QUARANTINED')");
    await owner.query("UPDATE procurement_intents SET state='CLOSED' WHERE state IN ('OPEN','READY')");
    await owner.query('DELETE FROM procurement_alerts');
  };
  // A catalog-backed offer at 1000 VND per unit (the fixture quotes 1000 by default), top priority.
  const item = await value(owner, `INSERT INTO procurement_catalog_items(supplier_id,category,code,title,unit_minor,currency,minor_scale,origin)
    VALUES ($1,'Seats','SKU-2','Fixture seat 2',1000,'VND',0,'CONNECTOR_SYNC') RETURNING id AS result`, [supplierId]);
  const offer = (await catalog.createOffer(actor, { catalogItemId: item, productId: product, planVersionIds: [version], priority: 1,
    provider: 'catalog', realm, adapter: 'direct', adapterVersion: 1, baseUrl: publicEndpoint, expectedUnitMinor: '1000' })).id;
  await env.approve({ offerIds: [env.offer, offer] });

  await t.test('Admin alert recipients: Owner chat id, replay, test message rate limit, disable cancels pending', async () => {
    const created = await ops.addRecipient(actor, { chatId: '7218651055' });
    assert.equal(created.chatId, '7218651055');
    assert.equal((await ops.addRecipient(actor, { chatId: '7218651055' })).replayed, true);
    await assert.rejects(ops.addRecipient(actor, { chatId: '-5' }));
    await assert.rejects(ops.addRecipient(actor, { chatId: 7218651055 }));
    const first = await ops.testRecipient(actor, created.id);
    const second = await ops.testRecipient(actor, created.id);
    assert.equal(second.alertId, first.alertId);
    assert.equal(second.replayed, true);
    const other = await ops.addRecipient(actor, { chatId: '42' });
    await ops.testRecipient(actor, other.id);
    await ops.updateRecipient(actor, other.id, { enabled: false });
    await assert.rejects(ops.testRecipient(actor, other.id), { reason: 'ALERT_RECIPIENT_DISABLED' });
    assert.deepEqual((await owner.query('SELECT status FROM procurement_alerts WHERE recipient_id=$1', [other.id])).rows, [{ status: 'CANCELLED' }]);
    const settings = await ops.alerts(actor);
    assert.equal(settings.recipients.length, 2);
    assert.equal(settings.recipients.find(r => r.id === created.id).pendingCount, 1);
    // The Gateway and worker roles have no access to alert tables or Admin entry points.
    await rejects(admin.query('SELECT * FROM procurement_alerts'), /permission denied/);
    await rejects(env.worker.query('SELECT procurement_alert_claim()'), /permission denied/);
    await rejects(env.worker.query('SELECT * FROM procurement_pilot_buyers'), /permission denied/);
    await owner.query('DELETE FROM procurement_alerts');
  });

  await t.test('pilot allow-list: only listed Buyers make the shop buy; removal stops the purchase before sending', async () => {
    await quiesce();
    assert.deepEqual(await demand('880001'), { state: 'UNAVAILABLE', reason: 'PILOT_NOT_ALLOWED' });
    assert.equal((await alerts()).length, 0, 'pilot refusals never page the Admin');
    const pilot = await ops.addPilot(actor, { botId: bot, buyerId: '880001', note: 'Khách thử' });
    assert.equal((await ops.pilots(actor)).items[0].buyerId, '880001');
    const accepted = await demand('880001');
    assert.equal(accepted.state, 'PREPARING', JSON.stringify(accepted));
    // Removed before the worker sends: the job closes unsent and nothing reaches the supplier.
    await ops.updatePilot(actor, pilot.id, { enabled: false });
    const creates = supplier.commands('create').length;
    await drain(newWorker('pilot'));
    assert.deepEqual(await job(accepted.jobId), { state: 'CANCELLED', last_reason: 'PILOT_NOT_ALLOWED' });
    assert.equal(supplier.commands('create').length, creates);
    await ops.updatePilot(actor, pilot.id, { enabled: true });
  });

  await t.test('no fallback: a drifted top offer stops Buyer demand and alerts instead of buying elsewhere', async () => {
    await quiesce();
    await owner.query('UPDATE procurement_catalog_items SET unit_minor=1100 WHERE id=$1', [item]);
    const refused = await demand('880001');
    assert.deepEqual(refused, { state: 'UNAVAILABLE', reason: 'CATALOG_PRICE_CHANGED' });
    assert.equal(Number(await value(owner, 'SELECT count(*) AS result FROM procurement_jobs WHERE state=\'BUDGET_HELD\'')), 0);
    await demand('880001');
    const queued = await alerts();
    assert.equal(queued.length, 1, 'one admission alert per offer, reason and hour');
    assert.equal(queued[0].kind, 'ADMISSION');
    assert.equal(queued[0].reason, 'CATALOG_PRICE_CHANGED');
    assert.match(renderAlert({ id: randomUUID(), kind: 'ADMISSION', reason: 'CATALOG_PRICE_CHANGED', payload: queued[0].payload }),
      /không tự chuyển sang nhà cung cấp khác/);
    await catalog.updateOffer(actor, offer, { approveCurrentPrice: true, expectedUnitMinor: '1100' });
    await owner.query('UPDATE procurement_catalog_items SET unit_minor=1000 WHERE id=$1', [item]);
    await catalog.updateOffer(actor, offer, { approveCurrentPrice: true, expectedUnitMinor: '1000' });
  });

  await t.test('quote above the approved price stops before sending and alerts with both prices', async () => {
    await quiesce();
    const creates = supplier.commands('create').length;
    supplier.control({ unitMinor: '1200' });
    const accepted = await demand('880001');
    assert.equal(accepted.state, 'PREPARING', JSON.stringify(accepted));
    await drain(newWorker('price'));
    assert.deepEqual(await job(accepted.jobId), { state: 'CANCELLED', last_reason: 'QUOTE_ABOVE_APPROVED_PRICE' });
    assert.equal(supplier.commands('create').length, creates);
    const [alert] = (await alerts()).filter(a => a.kind === 'JOB');
    assert.equal(alert.reason, 'QUOTE_ABOVE_APPROVED_PRICE');
    assert.equal(alert.payload.approvedUnitMinor, '1000');
    // A fee that pushes the payable total above the approved price also stops (fees count in the total).
    supplier.control({ unitMinor: '1000', feeMinor: '50' });
    const fee = await demand('880001');
    await drain(newWorker('fee'));
    assert.deepEqual(await job(fee.jobId), { state: 'CANCELLED', last_reason: 'QUOTE_ABOVE_APPROVED_PRICE' });
    // At the approved price the purchase goes out.
    supplier.control({ unitMinor: '1000', feeMinor: '0' });
    const fine = await demand('880001');
    await drain(newWorker('fine'));
    assert.equal(supplier.commands('create').length, creates + 1);
    assert.notEqual((await job(fine.jobId)).last_reason, 'QUOTE_ABOVE_APPROVED_PRICE');
    // The final gate rechecks the marker quote: a stored quote above the approved price never authorizes a send.
    const j = (await owner.query('SELECT * FROM procurement_jobs WHERE id=$1', [fine.jobId])).rows[0];
    assert.equal(await value(owner, `SELECT procurement_quote_price_block(j,'{"unitMinor":"1001","totalMinor":"1001"}') AS result
      FROM procurement_jobs j WHERE id=$1`, [j.id]), 'QUOTE_ABOVE_APPROVED_PRICE');
    assert.equal(await value(owner, `SELECT procurement_quote_price_block(j,'{"unitMinor":"1000"}') AS result
      FROM procurement_jobs j WHERE id=$1`, [j.id]), 'QUOTE_AMOUNT_MISSING');
  });

  await t.test('VND only: a non-VND wallet cannot get a policy or buy automatically', async () => {
    const usd = await value(owner, "INSERT INTO procurement_wallets(supplier_id,external_ref,currency,minor_scale) VALUES($1,'usd','USD',2) RETURNING id AS result", [supplierId]);
    const usdAccount = await value(owner, "INSERT INTO procurement_accounts(supplier_id,wallet_id,external_ref,label) VALUES($1,$2,'usd','USD') RETURNING id AS result", [supplierId, usd]);
    await assert.rejects(procurement.approvePolicy(actor, { ...env.policyFields({ currency: 'USD' }), accountId: usdAccount }),
      { reason: 'AUTO_WALLET_NOT_VND' });
    await assert.rejects(procurement.approvePolicy(actor, { ...env.policyFields(), accountId: usdAccount }), { reason: 'AUTO_WALLET_NOT_VND' });
  });

  await t.test('job alerts: problems page once, routine waits do not, review pages, sender delivers and retries', async () => {
    await quiesce();
    await ops.addPilot(actor, { botId: bot, buyerId: '880002' });
    const accepted = await demand('880002');
    assert.equal(accepted.state, 'PREPARING', JSON.stringify(accepted));
    const jobId = accepted.jobId;
    for (const why of ['LEASE_LOST', 'STOCK_AVAILABLE', 'CONCURRENCY_CAP']) {
      await owner.query('UPDATE procurement_jobs SET last_reason=$2 WHERE id=$1', [jobId, why]);
    }
    assert.equal((await alerts()).length, 0);
    await owner.query("UPDATE procurement_jobs SET last_reason='PRE_DISPATCH_TIMEOUT' WHERE id=$1", [jobId]);
    await owner.query("UPDATE procurement_jobs SET last_reason='LEASE_LOST' WHERE id=$1", [jobId]);
    await owner.query("UPDATE procurement_jobs SET last_reason='PRE_DISPATCH_TIMEOUT' WHERE id=$1", [jobId]);
    await owner.query("UPDATE procurement_jobs SET state='RECONCILE_REVIEW',review_required=true,last_reason='DEADLINE_REVIEW' WHERE id=$1", [jobId]);
    const queued = await alerts();
    assert.deepEqual(queued.map(a => [a.kind, a.reason]), [['JOB', 'PRE_DISPATCH_TIMEOUT'], ['REVIEW', 'DEADLINE_REVIEW']]);
    assert.equal(queued[1].payload.heldMinor, '1000');
    assert.doesNotMatch(JSON.stringify(queued), /880002/, 'no Buyer id in alerts');

    // The schedule (ageing, digest) is exercised separately below.
    await owner.query("UPDATE procurement_alert_schedule SET next_scan_at=clock_timestamp()+interval '1 day'");
    const sent = [];
    let mode = 'ok';
    const sender = new ProcurementAlertSender(db, { get: () => undefined });
    sender.start(async (chat, message) => {
      if (mode === 'limit') return { ok: false, retrySeconds: 2, error: 'RATE_LIMIT', final: false };
      if (mode === 'blocked') return { ok: false, error: 'CHAT_UNAVAILABLE', final: true };
      sent.push({ chat, message });
      return { ok: true, messageId: sent.length };
    }, 3600000);
    t.after(() => sender.onModuleDestroy());
    mode = 'limit';
    await sender.cycle(10, 0);
    assert.equal(sent.length, 0);
    assert.equal(Number(await value(owner, "SELECT count(*) AS result FROM procurement_alerts WHERE status='PENDING' AND last_error='RATE_LIMIT'")), 1);
    mode = 'ok';
    await owner.query("UPDATE procurement_alerts SET due_at=clock_timestamp() WHERE status='PENDING'");
    sender.pauseUntil = 0;
    await sender.cycle(10, 0);
    assert.deepEqual(sent.map(s => s.chat), ['7218651055', '7218651055']);
    const stopped = sent.find(s => /Đã dừng đơn mua tns-/.test(s.message));
    const review = sent.find(s => /Đơn cần xử lý/.test(s.message));
    assert.match(stopped.message, /Lỗi khi lấy báo giá hoặc số dư: nhà cung cấp không phản hồi kịp/);
    assert.match(review.message, /Cần đối soát: đã quá hạn/);
    assert.match(review.message, /1\.000 ₫/);
    assert.equal(Number(await value(owner, "SELECT count(*) AS result FROM procurement_alerts WHERE status='SENT'")), 2);
    // A stale lease token cannot acknowledge.
    assert.equal(await call('SELECT procurement_alert_finish($1,$2,\'SENT\',1,NULL,NULL) AS result', [randomUUID(), randomUUID()]), false);
    // A blocked chat fails terminally and stays visible in settings.
    await owner.query("UPDATE procurement_jobs SET last_reason='SUPPLIER_REJECTED' WHERE id=$1", [jobId]);
    mode = 'blocked';
    await sender.cycle(10, 0);
    const settings = await ops.alerts(actor);
    assert.equal(settings.recipients.find(r => r.chatId === '7218651055').lastDelivery.status, 'FAILED');
  });

  await t.test('ageing alert after two hours and one daily digest with totals per currency', async () => {
    await quiesce();
    await ops.addPilot(actor, { botId: bot, buyerId: '880003' });
    const accepted = await demand('880003');
    assert.equal(accepted.state, 'PREPARING', JSON.stringify(accepted));
    await owner.query("UPDATE procurement_jobs SET state='UNKNOWN' WHERE id=$1", [accepted.jobId]);
    await owner.query('DELETE FROM procurement_alerts');
    await owner.query("UPDATE procurement_holds SET created_at=clock_timestamp()-interval '3 hours' WHERE job_id=$1", [accepted.jobId]);
    await owner.query("UPDATE procurement_alert_schedule SET next_scan_at=clock_timestamp(),digest_day=NULL,digest_local_time='00:00'");
    assert.ok(await call('SELECT procurement_alert_scan() AS result') >= 2);
    assert.equal(await call('SELECT procurement_alert_scan() AS result'), 0, 'scan runs at most once a minute');
    await owner.query("UPDATE procurement_alert_schedule SET next_scan_at=clock_timestamp()");
    assert.equal(await call('SELECT procurement_alert_scan() AS result'), 0, 'one ageing alert per job and one digest per day');
    const queued = await alerts();
    assert.deepEqual(queued.map(a => a.kind).sort(), ['AGEING', 'DIGEST']);
    const digest = queued.find(a => a.kind === 'DIGEST');
    assert.equal(digest.payload.count, 1);
    assert.deepEqual(digest.payload.totals, [{ currency: 'VND', minorScale: 0, heldMinor: '1000' }]);
    assert.match(renderAlert({ id: randomUUID(), kind: 'DIGEST', reason: 'DAILY_DIGEST', payload: digest.payload }), /Tổng đang giữ: 1\.000 ₫/);
    // An ageing alert whose hold was resolved meanwhile is cancelled at claim time instead of sent.
    await owner.query("UPDATE procurement_holds SET state='RELEASED' WHERE job_id=$1", [accepted.jobId]);
    await owner.query("UPDATE procurement_alerts SET status='CANCELLED',finished_at=clock_timestamp() WHERE kind='DIGEST'");
    assert.equal(await call('SELECT procurement_alert_claim() AS result'), null);
    assert.equal((await owner.query("SELECT status FROM procurement_alerts WHERE kind='AGEING'")).rows[0].status, 'CANCELLED');
  });

  await t.test('labels and money formatting never echo unknown text', async () => {
    assert.equal(alertLabel('DAILY_CAP'), 'Chạm hạn mức chi tự động trong ngày');
    assert.equal(alertLabel('LOOKUP_HTTP_503_REVIEW'), 'Cần đối soát: lỗi khi tra đơn (HTTP_503)');
    assert.equal(alertLabel('SOMETHING_NEW'), 'Cần kiểm tra (SOMETHING_NEW)');
    assert.equal(formatMinor('500000', 'VND', 0), '500.000 ₫');
    assert.equal(formatMinor('1234', 'USD', 2), '12,34 USD');
    assert.equal(formatMinor('abc', 'VND', 0), '');
    const message = renderAlert({ id: randomUUID(), kind: 'JOB', reason: 'X', payload: { reference: 'tns-1\nFAKE', supplier: 'S' } });
    assert.doesNotMatch(message, /\nFAKE/);
  });

  await t.test('051 startup validation accepts the deployed grants and rejects drift', async () => {
    const { Pool } = require('pg');
    const { validateAdminPrivileges, validateProcurementWorkerPrivileges } = await import('../dist/admin/privileges.js');
    await validateAdminPrivileges(admin);
    await validateProcurementWorkerPrivileges(env.worker);
    await owner.query('GRANT EXECUTE ON FUNCTION procurement_alert_claim() TO procurement_worker');
    await assert.rejects(validateProcurementWorkerPrivileges(env.worker), /function privileges/);
    await owner.query('REVOKE EXECUTE ON FUNCTION procurement_alert_claim() FROM procurement_worker');
    await owner.query('ALTER TABLE procurement_jobs DISABLE TRIGGER procurement_job_alert');
    await assert.rejects(validateAdminPrivileges(admin), /guards/);
    await owner.query('ALTER TABLE procurement_jobs ENABLE TRIGGER procurement_job_alert');
    await validateAdminPrivileges(admin);
    void Pool;
  });
});

test('3.9 bot token file: owner-only 0600 regular file, no leaks', async () => {
  const { readTelegramTokenFile } = await import('../dist/telegram/token-file.js');
  const dir = mkdtempSync(join(tmpdir(), 'tns-token-'));
  try {
    const token = '123456789:' + 'A'.repeat(35);
    const file = join(dir, 'bot.token');
    writeFileSync(file, token + '\n');
    chmodSync(file, 0o600);
    assert.equal(readTelegramTokenFile(file), token);
    chmodSync(file, 0o644);
    assert.throws(() => readTelegramTokenFile(file), error => error.code === 'TOKEN_FILE_PERMISSIONS' && !error.message.includes(token) && !error.message.includes(file));
    chmodSync(file, 0o600);
    const link = join(dir, 'link.token');
    symlinkSync(file, link);
    assert.throws(() => readTelegramTokenFile(link), { code: 'TOKEN_FILE_UNREADABLE' });
    const bad = join(dir, 'bad.token');
    writeFileSync(bad, token + '\nsecond line');
    chmodSync(bad, 0o600);
    assert.throws(() => readTelegramTokenFile(bad), { code: 'TOKEN_FILE_INVALID' });
    assert.throws(() => readTelegramTokenFile('relative/path'), { code: 'TOKEN_FILE_PATH' });
    const { validateConfig } = await import('../dist/config.js');
    const base = { DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/db', API_KEY_HASH_SECRET: 'x'.repeat(40) };
    assert.equal(validateConfig({ ...base, TELEGRAM_BOT_TOKEN_FILE: file }).TELEGRAM_BOT_TOKEN, token);
    assert.throws(() => validateConfig({ ...base, TELEGRAM_BOT_TOKEN_FILE: file, TELEGRAM_BOT_TOKEN: token }), /either/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
