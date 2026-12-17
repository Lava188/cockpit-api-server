// Keys bought from a supplier with standing approval are approved after live probes pass (migration 055).
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { procurementEnvironment } = require('./fixtures/procurement-setup.cjs');

const completed = () => Response.json({ id: 'resp_test', status: 'completed',
  output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] }] });
const sse = events => new Response(events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''),
  { headers: { 'content-type': 'text/event-stream' } });
const toolCall = () => sse([
  { type: 'response.created', response: { id: 'resp_tool' } },
  { type: 'response.output_item.done', item: { type: 'function_call', name: 'ping', arguments: '{}' } },
  { type: 'response.completed', response: { id: 'resp_tool', status: 'completed' } },
]);
const textOnly = () => sse([
  { type: 'response.output_item.done', item: { type: 'message' } },
  { type: 'response.completed', response: { id: 'resp_tool', status: 'completed' } },
]);

test('automatic approval of purchased LIVE keys', { timeout: 240000 }, async t => {
  const env = await procurementEnvironment(t);
  const { owner, admin, value, actor, supplier, approve, newWorker, drain, publicEndpoint } = env;
  const definition = await value(owner, "SELECT pg_get_functiondef('procurement_import(uuid,text,bigint,text[],boolean)'::regprocedure) AS result");
  await owner.query(definition.replace("IN ('FIXTURE','SANDBOX') THEN 'SYNTHETIC_FIXTURE'", "IN ('NONE') THEN 'SYNTHETIC_FIXTURE'"));
  await approve();
  // The fixture supplier only sells into a synthetic provider; approval evidence (OWNER_REVIEW) needs a real one.
  async function synthetic(on) {
    await owner.query('ALTER TABLE source_provider_policies DISABLE TRIGGER USER');
    await owner.query('UPDATE source_provider_policies SET synthetic=$1', [on]);
    await owner.query('ALTER TABLE source_provider_policies ENABLE TRIGGER USER');
  }
  await owner.query('INSERT INTO procurement_alert_recipients(chat_id,updated_by) VALUES(42,$1)', [actor]);
  const supplierId = await value(owner, 'SELECT supplier_id AS result FROM procurement_offers WHERE id=$1', [env.offer]);

  let text = completed, tool = toolCall, during = async () => {};
  const policy = {
    validationBase(endpoint) { assert.equal(endpoint, publicEndpoint); return endpoint; },
    async fetchValidationModels() { return Response.json({ data: [{ id: 'catalog-upstream' }] }); },
    async probeSourceResponses() { return text(); },
    async probeSourceToolCall(endpoint, credential, signal, allowMock, model) {
      assert.match(credential, /^fixture-secret-/);
      assert.equal(model, 'catalog-upstream');
      await during();
      return tool();
    },
  };
  const { ProcurementAutoImporter } = await import('../dist/procurement/auto-import.js');
  const importer = new ProcurementAutoImporter({ pool: admin }, env.credentials, policy);

  // Buys one key and imports it, leaving it where the approver picks it up.
  async function buy() {
    await synthetic(true);
    supplier.reset();
    const q = await (await fetch(`http://127.0.0.1:${env.supplierPort}/quote`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ account: 'acct-a', sku: 'SKU-1', quantity: 1 }) })).json();
    const quote = await value(admin, 'SELECT procurement_record_quote($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS result',
      [actor, env.offer, env.account, 1, q.unitMinor, q.feeMinor, q.discountMinor, q.totalMinor, q.currency, q.quoteRef, q.observedAt, q.expiresAt]);
    const before = (await owner.query('SELECT id FROM procurement_jobs')).rows.map(r => r.id);
    await value(admin, 'SELECT procurement_create_batch($1,$2,$3,$4,$5,$6) AS result', [actor, quote, 1, '1000', 'VND', env.at(3600)]);
    const job = (await owner.query('SELECT id FROM procurement_jobs WHERE NOT id=ANY($1::uuid[])', [before])).rows[0].id;
    await drain(newWorker());
    await synthetic(false);
    assert.equal(await importer.once(), true);
    assert.equal((await item(job)).reason, 'AWAITING_REVIEW');
    return job;
  }
  const item = async job => (await owner.query('SELECT reason,source_id FROM procurement_job_items WHERE job_id=$1', [job])).rows[0];
  const attempt = async job => (await owner.query('SELECT attempts,outcome,reason FROM procurement_auto_approvals WHERE job_id=$1', [job])).rows[0];
  const due = () => owner.query('UPDATE procurement_auto_approvals SET next_attempt_at=clock_timestamp() WHERE outcome IS NULL');
  const alerts = async job => (await owner.query("SELECT reason FROM procurement_alerts WHERE job_id=$1 AND reason LIKE 'AUTO\\_APPROVE%'", [job])).rows.map(r => r.reason);
  const set = enabled => value(admin, 'SELECT procurement_auto_approve_set($1,$2,$3,true,true) AS result', [actor, supplierId, enabled]);
  const counts = async job => (await owner.query(`SELECT
      (SELECT count(*)::int FROM source_profile_evidence e WHERE e.profile_id=r.current_profile_id) AS evidence,
      (SELECT count(*)::int FROM source_profile_reviews v WHERE v.profile_id=r.current_profile_id) AS reviews
    FROM source_readiness r JOIN procurement_job_items it ON it.source_id=r.source_id WHERE it.job_id=$1`, [job])).rows[0];

  await t.test('off by default: an imported key waits for the Admin', async () => {
    const job = await buy();
    assert.equal(await importer.approveOnce(), false);
    assert.deepEqual(await counts(job), { evidence: 0, reviews: 0 });
  });

  await t.test('switching on needs both confirmations', async () => {
    for (const [resale, independent] of [[false, true], [true, false], [null, null]])
      await assert.rejects(admin.query('SELECT procurement_auto_approve_set($1,$2,true,$3,$4)', [actor, supplierId, resale, independent]), { code: '22023' });
    assert.deepEqual(await value(admin, 'SELECT procurement_auto_approve_view() AS result'), []);
  });

  await t.test('keys bought before the switch was on are not touched', async () => {
    await set(true);
    assert.equal((await value(admin, 'SELECT procurement_auto_approve_view() AS result'))[0].enabled, true);
    assert.equal(await importer.approveOnce(), false);
  });

  await t.test('a key that answers and calls a tool is approved in the name of the Admin who switched it on', async () => {
    const job = await buy();
    assert.equal(await importer.approveOnce(), true);
    assert.deepEqual(await attempt(job), { attempts: 1, outcome: 'APPROVED', reason: null });
    assert.deepEqual(await counts(job), { evidence: 8, reviews: 1 });
    const review = (await owner.query(`SELECT v.verdict,v.verified_by FROM source_profile_reviews v
      JOIN source_readiness r ON r.current_profile_id=v.profile_id WHERE r.source_id=$1`, [(await item(job)).source_id])).rows[0];
    assert.deepEqual(review, { verdict: 'APPROVED', verified_by: actor });
    assert.equal((await item(job)).reason, 'AUTO_APPROVED');
    assert.deepEqual(await alerts(job), ['AUTO_APPROVE_READY']);
    assert.equal(await importer.approveOnce(), false);
  });

  await t.test('a key that cannot call tools is retried and then left for the Admin', async () => {
    const job = await buy();
    tool = textOnly;
    assert.equal(await importer.approveOnce(), true);
    assert.deepEqual(await attempt(job), { attempts: 1, outcome: null, reason: 'TOOL_CALL_FAILED' });
    assert.equal(await importer.approveOnce(), false, 'backoff holds the next attempt');
    for (let i = 0; i < 7; i++) { await due(); assert.equal(await importer.approveOnce(), true); }
    assert.deepEqual(await attempt(job), { attempts: 8, outcome: 'FAILED', reason: 'TOOL_CALL_FAILED' });
    assert.deepEqual(await counts(job), { evidence: 0, reviews: 0 });
    assert.deepEqual(await alerts(job), ['AUTO_APPROVE_FAILED']);
    tool = toolCall;
  });

  await t.test('a key that stopped answering is not approved', async () => {
    const job = await buy();
    text = () => new Response('busy', { status: 503 });
    assert.equal(await importer.approveOnce(), true);
    assert.deepEqual(await attempt(job), { attempts: 1, outcome: null, reason: 'SOURCE_RESPONSE_FAILED' });
    text = completed;
    await due();
    assert.equal(await importer.approveOnce(), true);
    assert.equal((await attempt(job)).outcome, 'APPROVED');
  });

  await t.test('switching off while a probe is running wins', async () => {
    const job = await buy();
    during = () => set(false);
    assert.equal(await importer.approveOnce(), true);
    during = async () => {};
    assert.deepEqual(await counts(job), { evidence: 0, reviews: 0 });
    assert.equal((await item(job)).reason, 'AWAITING_REVIEW');
    await due();
    assert.equal(await importer.approveOnce(), false);
  });

  await t.test('a key the Admin rejected while the probe was running stays rejected', async () => {
    await set(true);
    const job = await buy();
    const source = (await item(job)).source_id;
    during = async () => {
      const profile = await value(owner, 'SELECT current_profile_id AS result FROM source_readiness WHERE source_id=$1', [source]);
      await admin.query("SELECT source_review_profile($1,$2,'REJECTED','INSUFFICIENT_EVIDENCE',$3)", [source, profile, actor]);
    };
    assert.equal(await importer.approveOnce(), true);
    during = async () => {};
    assert.deepEqual(await counts(job), { evidence: 0, reviews: 1 });
    await due();
    assert.equal(await importer.approveOnce(), false);
  });

  await t.test('a disabled Source and an expired key are never probed', async () => {
    const job = await buy();
    const source = (await item(job)).source_id;
    await owner.query('ALTER TABLE procurement_deliveries DISABLE TRIGGER procurement_delivery_immutable');
    const { rows: [{ valid_until }] } = await owner.query('SELECT valid_until FROM procurement_deliveries WHERE job_id=$1', [job]);
    await owner.query("UPDATE procurement_deliveries SET valid_until=clock_timestamp()-interval '1 second' WHERE job_id=$1", [job]);
    assert.equal(await importer.approveOnce(), false);
    await owner.query('UPDATE procurement_deliveries SET valid_until=$2 WHERE job_id=$1', [job, valid_until]);
    await owner.query('ALTER TABLE procurement_deliveries ENABLE TRIGGER procurement_delivery_immutable');
    await owner.query("UPDATE sources SET status='DISABLED' WHERE id=$1", [source]);
    assert.equal(await importer.approveOnce(), false);
    assert.equal(await attempt(job), undefined);
  });

  await t.test('a new profile declared after a rejection does not reopen automatic approval', async () => {
    const job = await buy();
    const source = (await item(job)).source_id;
    during = async () => {
      const old = await value(owner, 'SELECT current_profile_id AS result FROM source_readiness WHERE source_id=$1', [source]);
      await admin.query("SELECT source_review_profile($1,$2,'REJECTED','INSUFFICIENT_EVIDENCE',$3)", [source, old, actor]);
      await owner.query(`SELECT source_submit_profile($1,f.product_id,f.plan_version_ids,f.capabilities,f.usage_allowance_ref,
          f.reset_policy_ref,d.valid_until,f.mapped_model_ids,f.mapped_upstream_ids,$3)
        FROM procurement_deliveries d JOIN procurement_jobs j ON j.id=d.job_id JOIN procurement_offers f ON f.id=j.offer_id
        WHERE d.job_id=$2`, [source, job, actor]);
    };
    assert.equal(await importer.approveOnce(), true);
    during = async () => {};
    assert.deepEqual(await counts(job), { evidence: 0, reviews: 0 });
    assert.equal((await item(job)).reason, 'AWAITING_REVIEW');
    await due();
    assert.equal(await importer.approveOnce(), false);
  });

  await t.test('a purchase ordered before the switch is not covered even if it is delivered after', async () => {
    const job = await buy();
    await owner.query("UPDATE procurement_jobs SET created_at=(SELECT min(created_at)-interval '1 second' FROM procurement_auto_approve_rules) WHERE id=$1", [job]);
    assert.equal(await importer.approveOnce(), false);
  });

  await t.test('a rule set by someone who is no longer an ADMIN stops applying', async () => {
    const job = await buy();
    during = () => owner.query("UPDATE admin_users SET role='VIEWER' WHERE id=$1", [actor]);
    assert.equal(await importer.approveOnce(), true);
    during = async () => {};
    assert.deepEqual(await counts(job), { evidence: 0, reviews: 0 });
    await assert.rejects(set(false), { code: '42501' });
    await owner.query("UPDATE admin_users SET role='ADMIN' WHERE id=$1", [actor]);
    await due();
    assert.equal(await importer.approveOnce(), true);
    assert.equal((await attempt(job)).outcome, 'APPROVED');
  });

  await t.test('a tool call without arguments, or a stream that ends incomplete, is not a pass', async () => {
    const done = { type: 'response.completed', response: { status: 'completed' } };
    const call = { type: 'response.output_item.done', item: { type: 'function_call', name: 'ping', arguments: '{}' } };
    const bad = [
      [{ type: 'response.output_item.done', item: { type: 'function_call', name: 'ping' } }, done],
      [call, { type: 'response.completed', response: { status: 'incomplete' } }],
      [call, { type: 'response.incomplete', response: { status: 'incomplete' } }],
    ];
    const job = await buy();
    for (const events of bad) {
      tool = () => sse(events);
      await due();
      assert.equal(await importer.approveOnce(), true);
      assert.equal((await attempt(job)).reason, 'TOOL_CALL_FAILED');
    }
    tool = toolCall;
    await due();
    assert.equal(await importer.approveOnce(), true);
    assert.equal((await attempt(job)).outcome, 'APPROVED');
  });

  await t.test('startup validation accepts the grants; tables and the worker role stay locked out', async () => {
    const { validateAdminPrivileges, validateProcurementWorkerPrivileges } = await import('../dist/admin/privileges.js');
    await validateAdminPrivileges(admin);
    await validateProcurementWorkerPrivileges(env.worker);
    await assert.rejects(env.worker.query('SELECT procurement_auto_approve_claim()'), { code: '42501' });
    await assert.rejects(admin.query('SELECT * FROM procurement_auto_approve_rules'), { code: '42501' });
    await assert.rejects(admin.query('SELECT * FROM procurement_auto_approvals'), { code: '42501' });
  });
});
