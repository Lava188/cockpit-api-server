// R5 (B03, Owner choice A): periodic Source re-verification in the procurement worker. Each subtest fails on R4,
// which has no re-verification (no source_recheck_* functions, strict horizon only).
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { procurementEnvironment, realm } = require('./fixtures/procurement-setup.cjs');

const op = () => randomUUID().replaceAll('-', '').slice(0, 16);
const kinds = ['IDENTITY', 'INDEPENDENCE', 'PRODUCT_TIER', 'RESPONSES_PROTOCOL', 'AGENT_CAPABILITY', 'ALLOWANCE_RESET', 'SOURCE_VALIDITY', 'COMMERCIAL_AUTHORIZATION'];

test('R5 B03 Source re-verification', { timeout: 300000 }, async t => {
  const env = await procurementEnvironment(t);
  const { owner, admin, worker, value, actor, version, product, supplier, approve, newWorker, drain, credentials, at, publicEndpoint } = env;
  const bot = '319';
  // A long package: 7200 s term, longer than the realm's 3600 s maximum evidence age (hold 600 s, margin 60 s).
  const tier = await value(owner, 'SELECT service_tier_id AS result FROM plan_versions WHERE id=$1', [version]);
  const longPlan = await value(owner, "SELECT subscription_create_plan($1,$2,'PROCUREMENT_LONG','Gói dài',7200) AS result", [product, tier]);
  const longVersion = await value(owner, "SELECT subscription_publish_plan($1,$2,7200,1,'XTR',NULL) AS result", [longPlan, tier]);

  // MANUAL stock through the canonical path, attested for both packages; Source validity 20000 s covers the long term.
  async function manual(resource, evidenceSeconds) {
    const id = randomUUID();
    const encrypted = credentials.encrypt('stock-' + id, id);
    await owner.query('SELECT source_import_unverified($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',
      [id, 'Stock ' + resource, 'fixture', publicEndpoint, 'MANUAL', ['catalog-upstream'], at(20000), 100,
        encrypted.credential, encrypted.nonce, encrypted.auth_tag, encrypted.key_version, encrypted.fingerprint]);
    await owner.query("SELECT source_associate_identity($1,'catalog',$2,'ORGANIZATION','Account',$3,'direct',1,$4)", [id, realm, resource, actor]);
    const profile = await value(owner, "SELECT source_submit_profile($1,$2,$3,'{}',NULL,NULL,$4,'{}','{}',$5) AS result",
      [id, product, [version, longVersion], at(20000), actor]);
    for (const kind of kinds) await owner.query('SELECT source_submit_evidence($1,$2,$3,$4,$5,$6,$7,$8)', [id, profile, kind,
      'SYNTHETIC_FIXTURE', createHash('sha256').update(kind + resource).digest('hex'), at(-2), at(evidenceSeconds), actor]);
    await owner.query("SELECT source_review_profile($1,$2,'APPROVED','REVIEWED',$3)", [id, profile, actor]);
    return id;
  }
  // R7: these scenarios run with a 1 s minimum pause (the R6-01 regression uses the 60 s default); a test that
  // expects the same Source to be claimed again first waits it out (settle).
  const configure = (enabled, lead, percent = 1, pause = 0, retry = 0, floor = 1) =>
    value(owner, 'SELECT source_recheck_configure($1,$2,$3,$4,$5,$6) AS result', [enabled, lead, percent, pause, retry, floor]);
  const enroll = (source, reference) => value(owner, "SELECT source_recheck_enroll($1,'fixture',$2) AS result", [source, reference]);
  // Horizon evaluation (procurement continuation / rollout rule) of one Source, as the reserve path applies it.
  // Default check time is the database clock: a JS Date is truncated to milliseconds and can precede a renewal's
  // recorded_at (microseconds), which correctly does not count yet.
  const horizon = async (source, planVersion, checked = null) => {
    const c = await owner.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('shoptns.evidence_horizon','on',true)");
      return (await c.query('SELECT commerce_compatibility_at($1,$2,$3,coalesce($4::timestamptz,clock_timestamp()),600) AS r',
        [source, planVersion, [publicEndpoint], checked])).rows[0].r;
    } finally { await c.query('ROLLBACK'); c.release(); }
  };
  const plain = async (source, planVersion, checked = new Date()) => ({
    wrapper: await value(owner, 'SELECT commerce_compatibility_at($1,$2,$3,$4,600) AS result', [source, planVersion, [publicEndpoint], checked]),
    base: await value(owner, 'SELECT commerce_compatibility_base($1,$2,$3,$4,600) AS result', [source, planVersion, [publicEndpoint], checked]),
  });
  const demand = (buyer, planVersion) => value(admin, 'SELECT procurement_buyer_demand($1,$2,$3,$4,$5,$6,$7,$8) AS result',
    [bot, buyer, planVersion, op(), [publicEndpoint], 'test', null, false]);
  const renewals = async source => (await owner.query(`SELECT n.* FROM source_evidence_renewals n
    JOIN source_readiness r ON r.current_profile_id=n.profile_id WHERE r.source_id=$1 ORDER BY n.recorded_at,n.kind`, [source])).rows;
  const results = async source => (await owner.query(`SELECT x.* FROM source_recheck_results x JOIN source_recheck_attempts a ON a.id=x.attempt_id
    WHERE a.source_id=$1 ORDER BY x.recorded_at`, [source])).rows;
  const reviewed = async source => (await owner.query(`SELECT e.kind,e.digest,e.valid_until FROM source_profile_evidence e
    JOIN source_readiness r ON r.current_profile_id=e.profile_id WHERE r.source_id=$1 ORDER BY e.kind`, [source])).rows;
  const verifies = () => supplier.commands('verify').length;
  const isolate = async () => {
    await owner.query("UPDATE sources SET status='DISABLED' WHERE status<>'DISABLED'");
    await value(admin, 'SELECT procurement_set_controls($1,false,false,$2) AS result', [actor, 'test reset']);
    supplier.reset();
  };
  await approve();

  await t.test('default settings are disabled: nothing is claimed and the strict horizon applies (R4 behaviour)', async () => {
    await isolate();
    const source = await manual('r5-default', 1000);
    await enroll(source, 'manual-default');
    assert.equal((await owner.query('SELECT enabled FROM source_recheck_settings ORDER BY revision DESC LIMIT 1')).rows[0].enabled, false);
    assert.equal(await newWorker().recheck(), false);
    assert.equal(verifies(), 0);
    const verdict = await horizon(source, longVersion);
    assert.equal(verdict.preliminaryCandidate, false);
    assert.ok(verdict.operationalReasons.includes('EVIDENCE_HORIZON_INSUFFICIENT'));
  });

  await t.test('a package longer than the evidence age sells while rechecks keep succeeding (MANUAL)', async () => {
    await isolate();
    await configure(true, 600);
    const source = await manual('r5-manual', 1000);
    await enroll(source, 'manual-1');
    // R6: the supplier confirms 2400 s, so a later regular recheck can become due inside a valid window
    // (hold 600 + lead 2000 + retry 0 < 3600); a 3600 s confirmation could never be due again under a valid window.
    supplier.control({ verifyRefs: ['manual-1'], verifyValiditySeconds: 2400 });
    const before = await reviewed(source);
    // Evidence ends in 1000 s: below hold + threshold (1200 s), so not sellable and due.
    assert.equal((await horizon(source, longVersion)).preliminaryCandidate, false);
    assert.equal((await demand('9701', longVersion)).reason, 'NO_PROCUREMENT');
    assert.equal(await newWorker('r5-a').recheck(), true);
    assert.equal(verifies(), 1);
    assert.equal((await results(source)).map(r => r.outcome).join(), 'RENEWED');
    const first = await renewals(source);
    assert.equal(first.length, kinds.length);
    const verdict = await horizon(source, longVersion);
    assert.equal(verdict.preliminaryCandidate, true, JSON.stringify(verdict.operationalReasons));
    assert.equal(verdict.renewalCovered, true);
    assert.deepEqual(await demand('9702', longVersion), { state: 'RETRY' });
    // Renewals never outlive the maximum evidence age: the long term is still not covered by a single evidence.
    for (const row of first) assert.ok(row.valid_until.getTime() <= row.observed_at.getTime() + 3600 * 1000);
    // Projection: once the reviewed evidence has expired (1000 s), the renewal alone keeps the Source current
    // (overlay), until its own end (2400 s) comes within hold + threshold (1200 s); then a new recheck is needed.
    assert.equal((await horizon(source, longVersion, at(1100))).preliminaryCandidate, true);
    assert.equal((await horizon(source, longVersion, at(1300))).preliminaryCandidate, false);
    // Not due again yet: no supplier call.
    assert.equal(await newWorker('r5-b').recheck(), false);
    assert.equal(verifies(), 1);
    // Regular renewal: a larger (still valid) lead makes it due now; a second renewal set is appended, nothing is replaced.
    await configure(true, 2000);
    await delay(1100); // R7: wait out the 1 s minimum pause before the same Source is claimed again
    assert.equal(await newWorker('r5-c').recheck(), true);
    assert.equal(verifies(), 2);
    assert.equal((await renewals(source)).length, 2 * kinds.length);
    assert.deepEqual(await reviewed(source), before, 'reviewed evidence is never changed');
    await configure(true, 600);
    assert.equal((await horizon(source, longVersion)).preliminaryCandidate, true);
  });

  await t.test('EXTERNAL_PURCHASED imports are enrolled and renewed from their supplier item', async () => {
    await isolate();
    await configure(true, 600);
    const quote = async quantity => {
      const q = await (await fetch(`http://127.0.0.1:${env.supplierPort}/quote`, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ account: 'acct-a', sku: 'SKU-1', quantity }) })).json();
      return value(admin, 'SELECT procurement_record_quote($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS result',
        [actor, env.offer, env.account, quantity, q.unitMinor, q.feeMinor, q.discountMinor, q.totalMinor, q.currency, q.quoteRef, q.observedAt, q.expiresAt]);
    };
    const batch = await value(admin, 'SELECT procurement_create_batch($1,$2,1,1000,$3,$4) AS result', [actor, await quote(1), 'VND', at(3600)]);
    await drain(newWorker('r5-import'));
    const item = (await owner.query('SELECT * FROM procurement_job_items WHERE job_id=$1', [batch.jobId])).rows[0];
    assert.equal(item.state, 'READY');
    const target = (await owner.query('SELECT * FROM source_recheck_targets WHERE source_id=$1', [item.source_id])).rows[0];
    assert.equal(target.origin, 'PROCUREMENT_IMPORT');
    assert.equal(target.external_ref, item.supplier_item_id);
    // Fresh import (evidence 3600 s) is not due: no supplier call.
    assert.equal(await newWorker('r5-ext').recheck(), false);
    // R6: a lead that makes a fresh 3600 s evidence due must fit a longer evidence age (window validation), so the
    // realm's maximum age is raised for this step only.
    await assert.rejects(configure(true, 3100), /Recheck window exceeds the evidence age/);
    await owner.query('UPDATE source_provider_policies SET max_evidence_age_seconds=7200 WHERE realm=$1', [realm]);
    await configure(true, 3100);
    assert.equal(await newWorker('r5-ext').recheck(), true);
    assert.deepEqual(supplier.commands('verify').map(c => c.reference), [item.supplier_item_id]);
    assert.equal((await results(item.source_id))[0].outcome, 'RENEWED');
    assert.equal((await renewals(item.source_id)).length, kinds.length);
    await configure(true, 600);
    await owner.query('UPDATE source_provider_policies SET max_evidence_age_seconds=3600 WHERE realm=$1', [realm]);
  });

  await t.test('a failed or unknown recheck stops new long sales and leaves existing customers untouched', async () => {
    await isolate();
    await configure(true, 600);
    const source = await manual('r5-fail', 1000);
    await enroll(source, 'manual-fail');
    supplier.control({ verifyRefs: ['manual-fail'], verifyValiditySeconds: 2400 });
    assert.equal(await newWorker().recheck(), true);
    const renewed = await horizon(source, longVersion);
    assert.equal(renewed.preliminaryCandidate, true, JSON.stringify({ reasons: renewed.operationalReasons, results: await results(source) }));
    // An existing customer order on this Source (test-realm checkout through the accepted 5-argument reserve).
    const existing = await value(admin, 'SELECT telegram_reserve($1,$2,$3,$4,$5) AS result', [bot, '9711', version, op(), [publicEndpoint]]);
    assert.ok(existing?.id);
    assert.equal(await value(owner, 'SELECT source_id AS result FROM commerce_orders WHERE id=$1', [existing.id]), source);
    const snapshot = async () => {
      const out = {};
      for (const table of ['commerce_orders', 'commerce_order_events', 'commerce_fulfillments', 'entitlements', 'source_assignments',
        'telegram_checkouts', 'telegram_refunds', 'source_profile_evidence', 'source_profile_reviews'])
        out[table] = (await owner.query(`SELECT to_jsonb(t) AS row FROM public.${table} t ORDER BY to_jsonb(t)::text`)).rows;
      out.source = (await owner.query('SELECT status,expires_at FROM sources WHERE id=$1', [source])).rows;
      return out;
    };
    const kept = await renewals(source);
    const before = await snapshot();
    // INVALID: the supplier states the resource is revoked.
    supplier.control({ verifyResult: 'INVALID', verifyReason: 'free text from the supplier' });
    await configure(true, 2000);
    await delay(1100); // R7: wait out the 1 s minimum pause before the same Source is claimed again
    assert.equal(await newWorker().recheck(), true);
    let last = (await results(source)).at(-1);
    assert.deepEqual([last.outcome, last.reason, last.renewed_until], ['FAILED', 'SUPPLIER_INVALID', null]);
    assert.deepEqual(await renewals(source), kept, 'no renewal written, earlier renewals kept');
    await configure(true, 600);
    const strict = await horizon(source, longVersion);
    assert.equal(strict.preliminaryCandidate, false);
    assert.equal(strict.renewalCovered, undefined);
    assert.ok(strict.operationalReasons.includes('SOURCE_RECHECK_FAILED'));
    assert.equal((await demand('9712', longVersion)).reason, 'NO_PROCUREMENT');
    assert.deepEqual(await snapshot(), before, 'no refund, no revocation, no change to existing orders or evidence');
    // UNKNOWN: the supplier read fails; again nothing is written or extended.
    supplier.control({ verifyResult: 'VALID', verifyStatus: 503 });
    await configure(true, 2000);
    await delay(1100); // R7: wait out the 1 s minimum pause before the same Source is claimed again
    assert.equal(await newWorker().recheck(), true);
    last = (await results(source)).at(-1);
    assert.deepEqual([last.outcome, last.reason], ['UNKNOWN', 'VERIFY_HTTP_503']);
    assert.deepEqual(await renewals(source), kept);
    await configure(true, 600);
    assert.equal((await horizon(source, longVersion)).preliminaryCandidate, false);
    assert.deepEqual(await snapshot(), before);
    // A later successful recheck restores renewal coverage.
    supplier.control({ verifyStatus: null });
    await configure(true, 2000);
    await delay(1100); // R7: wait out the 1 s minimum pause before the same Source is claimed again
    assert.equal(await newWorker().recheck(), true);
    await configure(true, 600);
    assert.equal((await horizon(source, longVersion)).preliminaryCandidate, true);
  });

  await t.test('emergency connection stop: zero recheck calls, before and after the claim', async () => {
    await isolate();
    await configure(true, 600);
    const source = await manual('r5-emergency', 1000);
    await enroll(source, 'manual-emergency');
    supplier.control({ verifyRefs: ['manual-emergency'], verifyValiditySeconds: 3600 });
    await value(admin, 'SELECT procurement_set_controls($1,true,true,$2) AS result', [actor, 'emergency']);
    assert.equal(await newWorker().recheck(), false);
    await value(admin, 'SELECT procurement_set_controls($1,false,false,$2) AS result', [actor, 'resume']);
    // Emergency raised between the claim and the connector call: the gate blocks the call and returns the lease.
    const w = newWorker('r5-gate', { hook: async sql => {
      if (sql.includes('procurement_recheck_gate')) await owner.query('UPDATE procurement_controls SET emergency_connection_stop=true');
    } });
    assert.equal(await w.recheck(), true);
    assert.equal(verifies(), 0);
    assert.equal((await results(source)).length, 0);
    const target = (await owner.query('SELECT lease_owner FROM source_recheck_targets WHERE source_id=$1', [source])).rows[0];
    assert.equal(target.lease_owner, null);
    await owner.query('UPDATE procurement_controls SET emergency_connection_stop=false');
  });

  await t.test('idempotent when the worker dies mid-check; fenced writes are refused', async () => {
    await isolate();
    await configure(true, 600);
    const source = await manual('r5-kill', 1000);
    await enroll(source, 'manual-kill');
    supplier.control({ verifyRefs: ['manual-kill'], verifyValiditySeconds: 3600 });
    // Worker A dies after the supplier answered and before recording (the record query never runs).
    const dead = newWorker('r5-dead', { leaseSeconds: 2, hook: async sql => {
      if (sql.includes('procurement_recheck_record')) throw new Error('killed');
    } });
    await assert.rejects(dead.recheck(), /killed/);
    assert.equal(verifies(), 1);
    assert.equal((await results(source)).length, 0);
    assert.equal((await renewals(source)).length, 0);
    // The lease is still held: nobody else can claim until it expires.
    assert.equal(await newWorker('r5-b').recheck(), false);
    await new Promise(resolve => setTimeout(resolve, 2200));
    assert.equal(await newWorker('r5-b').recheck(), true);
    assert.equal(verifies(), 2);
    const attempts = (await owner.query('SELECT worker,fencing FROM source_recheck_attempts WHERE source_id=$1 ORDER BY fencing', [source])).rows;
    assert.deepEqual(attempts.map(a => [a.worker, Number(a.fencing)]), [['r5-dead', 1], ['r5-b', 2]]);
    assert.equal((await results(source)).length, 1);
    assert.equal((await renewals(source)).length, kinds.length);
    const record = (who, fencing) => value(worker, 'SELECT procurement_recheck_record($1,$2,$3,$4,NULL,$5,$6) AS result',
      [source, who, fencing, 'VALID', new Date(), at(3600)]);
    // The dead worker comes back: its attempt has no lease any more.
    assert.deepEqual(await record('r5-dead', 1), { ok: false, reason: 'LEASE_LOST' });
    // The winner replays its record: the stored result is returned, nothing is appended.
    const replay = await record('r5-b', 2);
    assert.equal(replay.replayed, true);
    assert.equal(replay.outcome, 'RENEWED');
    assert.equal((await renewals(source)).length, kinds.length);
    await assert.rejects(owner.query('UPDATE source_evidence_renewals SET valid_until=valid_until'), /Immutable|history/i);
    await assert.rejects(owner.query('DELETE FROM source_recheck_results'), /Immutable|history/i);
  });

  await t.test('pilot and the 5-argument reserve keep their rule even with renewals (no horizon, no renewal overlay)', async () => {
    await isolate();
    await configure(true, 600);
    const source = await manual('r5-pilot', 1000);
    await enroll(source, 'manual-pilot');
    supplier.control({ verifyRefs: ['manual-pilot'], verifyValiditySeconds: 3600 });
    assert.equal(await newWorker().recheck(), true);
    assert.equal((await renewals(source)).length, kinds.length);
    for (const planVersion of [version, longVersion]) {
      for (const checked of [new Date(), at(2000)]) {
        const { wrapper, base } = await plain(source, planVersion, checked);
        assert.deepEqual(wrapper, base, 'outside horizon/execution the wrapper returns the accepted evaluator result');
      }
    }
    // After the reviewed evidence expires the accepted rule still treats it as stale, renewals notwithstanding.
    assert.equal((await plain(source, longVersion, at(2000))).base.preliminaryCandidate, false);
    // The 5-argument test reserve sells the long package exactly as in R4 (no evidence horizon on this path).
    const reserved = await value(admin, 'SELECT telegram_reserve($1,$2,$3,$4,$5) AS result', [bot, '9721', longVersion, op(), [publicEndpoint]]);
    assert.ok(reserved?.id);
    assert.equal(await value(owner, 'SELECT evidence_horizon AS result FROM telegram_checkouts WHERE order_id=$1', [reserved.id]), false);
  });

  await t.test('Owner enrollment refuses LIVE suppliers and nonsynthetic realms; Admin overview shows the status', async () => {
    await owner.query("INSERT INTO procurement_suppliers(code,name,connector,environment) VALUES('live-x','Live','live-x','LIVE')");
    const source = await manual('r5-live', 1000);
    await assert.rejects(owner.query("SELECT source_recheck_enroll($1,'live-x','ref-1')", [source]), /not renewable/);
    await assert.rejects(value(admin, "SELECT source_recheck_enroll($1,'fixture','ref-2') AS result", [source]), /permission denied/);
    const overview = await value(admin, 'SELECT procurement_overview(20,$1) AS result', [[publicEndpoint]]);
    assert.equal(overview.rechecks.settings.enabled, true);
    const shown = overview.rechecks.sources.find(s => s.reference === 'manual-1');
    assert.ok(shown);
    assert.equal(shown.renewable, true);
    assert.ok(shown.lastResult?.outcome === 'RENEWED' && shown.evidenceUntil);
    assert.equal(JSON.stringify(overview.rechecks).includes('free text'), false);
  });
});
