// Keys bought from a LIVE supplier are probed and saved as unreviewed Sources, linked to their job (migration 054).
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { procurementEnvironment } = require('./fixtures/procurement-setup.cjs');

const completed = () => Response.json({ id: 'resp_test', status: 'completed',
  output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] }] });

test('automatic import of purchased LIVE keys', { timeout: 240000 }, async t => {
  const env = await procurementEnvironment(t);
  const { owner, admin, value, actor, version, supplier, approve, newWorker, drain, publicEndpoint } = env;
  // The fixture supplier is synthetic. Take its shortcut away, so deliveries stop where a LIVE supplier's do.
  const definition = await value(owner, "SELECT pg_get_functiondef('procurement_import(uuid,text,bigint,text[],boolean)'::regprocedure) AS result");
  await owner.query(definition.replace("IN ('FIXTURE','SANDBOX') THEN 'SYNTHETIC_FIXTURE'", "IN ('NONE') THEN 'SYNTHETIC_FIXTURE'"));
  await approve();
  await owner.query('INSERT INTO procurement_alert_recipients(chat_id,updated_by) VALUES(42,$1)', [actor]);

  async function buy() {
    supplier.reset();
    const q = await (await fetch(`http://127.0.0.1:${env.supplierPort}/quote`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ account: 'acct-a', sku: 'SKU-1', quantity: 1 }) })).json();
    const quote = await value(admin, 'SELECT procurement_record_quote($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS result',
      [actor, env.offer, env.account, 1, q.unitMinor, q.feeMinor, q.discountMinor, q.totalMinor, q.currency, q.quoteRef, q.observedAt, q.expiresAt]);
    const before = (await owner.query('SELECT id FROM procurement_jobs')).rows.map(r => r.id);
    await value(admin, 'SELECT procurement_create_batch($1,$2,$3,$4,$5,$6) AS result', [actor, quote, 1, '1000', 'VND', env.at(3600)]);
    const job = (await owner.query('SELECT id FROM procurement_jobs WHERE NOT id=ANY($1::uuid[])', [before])).rows[0].id;
    await drain(newWorker());
    assert.deepEqual(await item(job), { state: 'QUARANTINED', reason: 'LIVE_REVIEW_REQUIRED', source_id: null });
    return job;
  }
  const item = async job => (await owner.query('SELECT state,reason,source_id FROM procurement_job_items WHERE job_id=$1', [job])).rows[0];
  const attempt = async job => (await owner.query('SELECT attempts,outcome,reason FROM procurement_auto_imports WHERE job_id=$1', [job])).rows[0];
  const due = () => owner.query('UPDATE procurement_auto_imports SET next_attempt_at=clock_timestamp() WHERE outcome IS NULL');
  const alerts = async job => (await owner.query("SELECT reason FROM procurement_alerts WHERE job_id=$1 AND reason LIKE 'AUTO\\_IMPORT%'", [job])).rows.map(r => r.reason);

  const db = { pool: admin };
  let models = () => Response.json({ data: [{ id: '*' }, { id: 'gpt-image-1' }, { id: 'catalog-upstream' }] });
  let respond = completed;
  const probed = [];
  const policy = {
    validationBase(endpoint) { assert.equal(endpoint, publicEndpoint); return endpoint; },
    async fetchValidationModels() { return models(); },
    async probeSourceResponses(endpoint, credential, signal, allowMock, model) { probed.push({ credential, model }); return respond(); },
  };
  const { ProcurementAutoImporter } = await import('../dist/procurement/auto-import.js');
  const importer = new ProcurementAutoImporter(db, env.credentials, policy);

  await t.test('a working key becomes a Source linked to its job, and is not sellable before review', async () => {
    const job = await buy();
    assert.equal(await importer.once(), true);
    const saved = await item(job);
    assert.equal(saved.state, 'QUARANTINED');
    assert.equal(saved.reason, 'AWAITING_REVIEW');
    assert.ok(saved.source_id);
    assert.match(probed.at(-1).credential, /^fixture-secret-/);
    assert.equal(probed.at(-1).model, 'catalog-upstream', 'the offer model is preferred over other listed models');
    const link = (await owner.query('SELECT source_id FROM procurement_job_sources WHERE job_id=$1 AND ordinal=1', [job])).rows[0];
    assert.equal(link.source_id, saved.source_id);
    const source = (await owner.query('SELECT status,base_url FROM sources WHERE id=$1', [saved.source_id])).rows[0];
    assert.deepEqual(source, { status: 'ACTIVE', base_url: publicEndpoint });
    const profile = (await owner.query('SELECT id FROM source_capability_profiles WHERE source_id=$1', [saved.source_id])).rows;
    assert.equal(profile.length, 1);
    assert.equal(Number(await value(owner, 'SELECT count(*) AS result FROM source_profile_reviews WHERE profile_id=$1', [profile[0].id])), 0);
    assert.equal(Number(await value(owner, 'SELECT count(*) AS result FROM source_profile_evidence WHERE profile_id=$1', [profile[0].id])), 0);
    assert.equal(await value(owner, `SELECT sepay_source($1,$2,clock_timestamp(),clock_timestamp()+interval '15 minutes') AS result`, [version, [publicEndpoint]]), null);
    assert.equal(await env.stockCount(), 0);
    assert.deepEqual(await attempt(job), { attempts: 1, outcome: 'IMPORTED', reason: null });
    assert.deepEqual(await alerts(job), ['AUTO_IMPORT_READY']);
    assert.equal(await importer.once(), false, 'nothing is imported twice');
  });

  await t.test('a temporary upstream failure is retried later', async () => {
    const job = await buy();
    respond = () => new Response('busy', { status: 503 });
    assert.equal(await importer.once(), true);
    assert.deepEqual(await attempt(job), { attempts: 1, outcome: null, reason: 'SOURCE_RESPONSE_FAILED' });
    assert.equal(await importer.once(), false, 'backoff holds the next attempt');
    assert.deepEqual(await alerts(job), []);
    respond = completed;
    await due();
    assert.equal(await importer.once(), true);
    assert.equal((await item(job)).reason, 'AWAITING_REVIEW');
  });

  await t.test('a key that keeps failing stops after the attempt limit and pages the Admin once', async () => {
    const job = await buy();
    respond = () => new Response('no', { status: 401 });
    for (let i = 0; i < 8; i++) { await due(); assert.equal(await importer.once(), true, 'attempt ' + (i + 1)); }
    assert.deepEqual(await attempt(job), { attempts: 8, outcome: 'FAILED', reason: 'SOURCE_CREDENTIAL_REJECTED' });
    assert.deepEqual(await item(job), { state: 'QUARANTINED', reason: 'LIVE_REVIEW_REQUIRED', source_id: null });
    assert.deepEqual(await alerts(job), ['AUTO_IMPORT_FAILED']);
    await due();
    assert.equal(await importer.once(), false);
    respond = completed;
  });

  await t.test('a model list that cannot be read is a failure, not a crash', async () => {
    const job = await buy();
    const listed = models;
    models = () => new Response('nope', { status: 500 });
    assert.equal(await importer.once(), true);
    assert.equal((await attempt(job)).outcome, null);
    models = listed;
    await due();
    assert.equal(await importer.once(), true);
    assert.equal((await attempt(job)).outcome, 'IMPORTED');
  });

  await t.test('a late result from an older claim is ignored', async () => {
    const job = await buy();
    const first = await value(admin, 'SELECT procurement_auto_import_claim() AS result');
    assert.equal(await value(admin, 'SELECT procurement_auto_import_claim() AS result'), null, 'a claimed key is leased');
    await due();
    const second = await value(admin, 'SELECT procurement_auto_import_claim() AS result');
    assert.notEqual(second.token, first.token);
    assert.equal(await value(admin, 'SELECT procurement_auto_import_finish($1,$2,$3,$4,$5,NULL) AS result',
      [job, first.itemId, first.token, ['catalog-upstream'], 'catalog-upstream']), 'STALE');
    assert.equal(await value(admin, 'SELECT procurement_auto_import_finish($1,$2,$3,$4,$5,NULL) AS result',
      [job, second.itemId, second.token, ['catalog-upstream'], 'catalog-upstream']), 'IMPORTED');
  });

  await t.test('an expired key and a disabled adapter are never probed', async () => {
    await buy();
    const calls = probed.length;
    await owner.query('UPDATE source_adapter_policies SET enabled=false');
    assert.equal(await importer.once(), false);
    await owner.query('UPDATE source_adapter_policies SET enabled=true');
    await owner.query('ALTER TABLE procurement_deliveries DISABLE TRIGGER procurement_delivery_immutable');
    await owner.query("UPDATE procurement_deliveries SET valid_until=clock_timestamp()-interval '1 second'");
    await owner.query('ALTER TABLE procurement_deliveries ENABLE TRIGGER procurement_delivery_immutable');
    assert.equal(await importer.once(), false);
    assert.equal(probed.length, calls);
  });

  await t.test('startup validation accepts the grants; the worker role cannot call the importer', async () => {
    const { validateAdminPrivileges, validateProcurementWorkerPrivileges } = await import('../dist/admin/privileges.js');
    await validateAdminPrivileges(admin);
    await validateProcurementWorkerPrivileges(env.worker);
    await assert.rejects(env.worker.query('SELECT procurement_auto_import_claim()'), { code: '42501' });
    await assert.rejects(admin.query('SELECT * FROM procurement_auto_imports'), { code: '42501' });
  });
});
