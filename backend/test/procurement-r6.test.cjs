// R6 regressions for the Codex T16 findings on R5 (B03 Source re-verification). Each subtest fails on R5:
//   R5-01  a Source whose latest recheck is FAILED or UNKNOWN still sold a short package on the horizon path;
//   R5-02  (sale side) a checkout records whether it was sold under renewal coverage; its pre-checkout follows
//          that record, not the Source's enrollment (the execution side is procurement-r6-execution.test.cjs);
//   R5-03  the next check was scheduled min_interval_seconds after a renewal even when the confirmed evidence
//          ended earlier; the recheck window is now validated fail-closed.
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { procurementEnvironment, realm } = require('./fixtures/procurement-setup.cjs');

const op = () => randomUUID().replaceAll('-', '').slice(0, 16);
const kinds = ['IDENTITY', 'INDEPENDENCE', 'PRODUCT_TIER', 'RESPONSES_PROTOCOL', 'AGENT_CAPABILITY', 'ALLOWANCE_RESET', 'SOURCE_VALIDITY', 'COMMERCIAL_AUTHORIZATION'];

test('R6 B03 fixes (R5-01, R5-02 sale side, R5-03)', { timeout: 300000 }, async t => {
  const env = await procurementEnvironment(t);
  const { owner, admin, value, actor, product, supplier, approve, newWorker, credentials, at, publicEndpoint, version } = env;
  const bot = '319';
  const tier = await value(owner, 'SELECT service_tier_id AS result FROM plan_versions WHERE id=$1', [version]);
  const publish = async (code, seconds) => {
    const plan = await value(owner, `SELECT subscription_create_plan($1,$2,$3,$4,$5) AS result`, [product, tier, code, code, seconds]);
    return value(owner, "SELECT subscription_publish_plan($1,$2,$3,1,'XTR',NULL) AS result", [plan, tier, seconds]);
  };
  // Hold 600 s, margin 60 s, maximum evidence age 3600 s in this realm.
  const shortVersion = await publish('R6_SHORT', 1200);
  const longVersion = await publish('R6_LONG', 7200);

  async function manual(resource, evidenceSeconds) {
    const id = randomUUID();
    const encrypted = credentials.encrypt('stock-' + id, id);
    await owner.query('SELECT source_import_unverified($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',
      [id, 'Stock ' + resource, 'fixture', publicEndpoint, 'MANUAL', ['catalog-upstream'], at(20000), 100,
        encrypted.credential, encrypted.nonce, encrypted.auth_tag, encrypted.key_version, encrypted.fingerprint]);
    await owner.query("SELECT source_associate_identity($1,'catalog',$2,'ORGANIZATION','Account',$3,'direct',1,$4)", [id, realm, resource, actor]);
    const profile = await value(owner, "SELECT source_submit_profile($1,$2,$3,'{}',NULL,NULL,$4,'{}','{}',$5) AS result",
      [id, product, [version, shortVersion, longVersion], at(20000), actor]);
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
  const inTransaction = async (fn, keep = false) => {
    const c = await owner.connect();
    try {
      await c.query('BEGIN');
      const out = await fn(c);
      await c.query(keep ? 'COMMIT' : 'ROLLBACK');
      return out;
    } catch (error) { await c.query('ROLLBACK'); throw error; } finally { c.release(); }
  };
  const horizon = (source, planVersion, checked = null) => inTransaction(async c => {
    await c.query("SELECT set_config('shoptns.evidence_horizon','on',true)");
    return (await c.query('SELECT commerce_compatibility_at($1,$2,$3,coalesce($4::timestamptz,clock_timestamp()),600) AS r',
      [source, planVersion, [publicEndpoint], checked])).rows[0].r;
  });
  // The procurement continuation reserve (horizon=true), rolled back unless keep: the allowance stays free.
  const reserveHorizon = (planVersion, buyer, keep = false) => inTransaction(async c => {
    const r = (await c.query("SELECT telegram_reserve_core($1,$2,$3,$4,$5,'test',NULL,false,true,NULL) AS r",
      [bot, buyer, planVersion, op(), [publicEndpoint]])).rows[0].r;
    if (!r) return null;
    // to_jsonb: the checkout row as stored (R5 has no renewal columns; the R5-01 assertions still run there).
    return { id: r.id, ...(await c.query(`SELECT o.source_id,to_jsonb(t) AS checkout FROM commerce_orders o
      JOIN telegram_checkouts t ON t.order_id=o.id WHERE o.id=$1`, [r.id])).rows[0] };
  }, keep);
  const reserveFive = (planVersion, buyer) => inTransaction(async c =>
    (await c.query('SELECT telegram_reserve($1,$2,$3,$4,$5) AS r', [bot, buyer, planVersion, op(), [publicEndpoint]])).rows[0].r);
  const results = async source => (await owner.query(`SELECT x.*,a.id AS attempt FROM source_recheck_results x
    JOIN source_recheck_attempts a ON a.id=x.attempt_id WHERE a.source_id=$1 ORDER BY x.recorded_at`, [source])).rows;
  const renewalCount = async source => Number(await value(owner, `SELECT count(*) AS result FROM source_evidence_renewals n
    JOIN source_readiness r ON r.current_profile_id=n.profile_id WHERE r.source_id=$1`, [source]));
  const target = async source => (await owner.query('SELECT * FROM source_recheck_targets WHERE source_id=$1', [source])).rows[0];
  const snapshot = async () => {
    const out = {};
    for (const table of ['commerce_orders', 'commerce_order_events', 'commerce_fulfillments', 'entitlements', 'source_assignments',
      'telegram_checkouts', 'telegram_refunds', 'source_profile_evidence', 'source_profile_reviews', 'sources'])
      out[table] = (await owner.query(`SELECT to_jsonb(t) AS row FROM public.${table} t ORDER BY to_jsonb(t)::text`)).rows;
    return out;
  };
  const isolate = async () => {
    await owner.query("UPDATE sources SET status='DISABLED' WHERE status<>'DISABLED'");
    await value(admin, 'SELECT procurement_set_controls($1,false,false,$2) AS result', [actor, 'test reset']);
    supplier.reset();
  };
  await approve();

  await t.test('R5-01 FAILED or UNKNOWN excludes the Source from horizon sales of a short package its evidence still covers', async () => {
    await isolate();
    await configure(true, 600);
    // Reviewed evidence for ~3000 s: the 1200 s package's strict horizon (600 + 1200 + 60 s) is covered.
    const invalid = await manual('r6-invalid', 3000);
    await enroll(invalid, 'r6-invalid');
    supplier.control({ verifyRefs: ['r6-invalid', 'r6-unknown'] });
    const control = await reserveHorizon(shortVersion, '9801');
    assert.equal(control?.source_id, invalid, 'control: before any recheck the horizon reserve picks this Source');
    const before = await snapshot();

    // INVALID / REVOKED -> FAILED. A lead of 2500 s (valid: 600 + 2500 + 0 < 3600) makes the 3000 s evidence due now.
    supplier.control({ verifyResult: 'INVALID', verifyReason: 'REVOKED' });
    await configure(true, 2500);
    assert.equal(await newWorker('r6-invalid').recheck(), true);
    await configure(true, 600);
    assert.deepEqual((await results(invalid)).map(r => [r.outcome, r.reason]), [['FAILED', 'REVOKED']]);
    assert.equal(await renewalCount(invalid), 0);
    let verdict = await horizon(invalid, shortVersion);
    assert.equal(verdict.preliminaryCandidate, false);
    assert.ok(verdict.operationalReasons.includes('SOURCE_RECHECK_FAILED'), JSON.stringify(verdict.operationalReasons));
    assert.equal(await reserveHorizon(shortVersion, '9802'), null, 'no horizon checkout on a FAILED Source');
    // Settings off does not lift the exclusion: the supplier said the resource is invalid.
    await configure(false, 600);
    assert.equal(await reserveHorizon(shortVersion, '9803'), null);
    await configure(true, 600);
    // Pilot 3.6 / 5-argument reserve keep their accepted rule (no horizon): unchanged.
    assert.ok((await reserveFive(shortVersion, '9804'))?.id);
    assert.deepEqual(await snapshot(), before, 'existing customers, orders and evidence untouched');

    // HTTP 503 -> UNKNOWN on a second Source.
    await isolate();
    const unknown = await manual('r6-unknown', 3000);
    await enroll(unknown, 'r6-unknown');
    supplier.control({ verifyRefs: ['r6-unknown'], verifyStatus: 503 });
    await configure(true, 2500);
    assert.equal(await newWorker('r6-unknown').recheck(), true);
    await configure(true, 600);
    assert.deepEqual((await results(unknown)).map(r => [r.outcome, r.reason]), [['UNKNOWN', 'VERIFY_HTTP_503']]);
    assert.equal(await renewalCount(unknown), 0);
    verdict = await horizon(unknown, shortVersion);
    assert.ok(verdict.operationalReasons.includes('SOURCE_RECHECK_FAILED'));
    assert.equal(await reserveHorizon(shortVersion, '9805'), null, 'no horizon checkout on an UNKNOWN Source');

    // A later successful recheck lifts the exclusion (positive control that the null above came from the result).
    supplier.control({ verifyStatus: null, verifyResult: 'VALID', verifyValiditySeconds: 2400 });
    await configure(true, 2500);
    await delay(1100); // R7: wait out the 1 s minimum pause before the same Source is claimed again
    assert.equal(await newWorker('r6-recover').recheck(), true);
    await configure(true, 600);
    const short = await reserveHorizon(shortVersion, '9806');
    assert.equal(short?.source_id, unknown);
    assert.equal(short.checkout.renewal_covered, false, 'strict horizon met: the checkout is not a renewal-covered sale');

    // R5-02 (sale side): the long package passes only through renewal coverage, and the checkout records it.
    const long = await reserveHorizon(longVersion, '9807', true);
    assert.equal(long?.source_id, unknown);
    assert.equal(long.checkout.renewal_covered, true);
    assert.equal(long.checkout.renewal_attempt_id, (await results(unknown)).at(-1).attempt);
    assert.equal(control.checkout.renewal_covered, false, 'the control sale met the strict horizon: no renewal coverage recorded');
    // Its pre-checkout evaluation follows that record: covered -> reduced horizon; not covered -> strict (R4) rule.
    const precheckout = () => inTransaction(async c => {
      await c.query("SELECT set_config('shoptns.evidence_horizon','on',true)");
      // Exact database values (a JS Date would drop the microseconds of the payment deadline).
      return (await c.query(`SELECT commerce_compatibility_at(o.source_id,o.plan_version_id,$2,clock_timestamp(),o.hold_seconds,
        o.payment_deadline,o.safety_margin_seconds) AS r FROM commerce_orders o WHERE o.id=$1`, [long.id, [publicEndpoint]])).rows[0].r;
    });
    assert.equal((await precheckout()).preliminaryCandidate, true);
    await owner.query('UPDATE telegram_checkouts SET renewal_covered=false,renewal_attempt_id=NULL WHERE order_id=$1', [long.id]);
    const strict = await precheckout();
    assert.equal(strict.preliminaryCandidate, false);
    assert.ok(strict.operationalReasons.includes('EVIDENCE_HORIZON_INSUFFICIENT'));
    // Renewal coverage exists only on horizon checkouts, and an attempt reference only on covered ones.
    await assert.rejects(owner.query('UPDATE telegram_checkouts SET evidence_horizon=false,renewal_covered=true WHERE order_id=$1', [long.id]),
      /telegram_checkout_renewal_sale/);
    await assert.rejects(owner.query('UPDATE telegram_checkouts SET renewal_attempt_id=$2 WHERE order_id=$1',
      [long.id, (await results(unknown)).at(-1).attempt]), /telegram_checkout_renewal_sale/);
  });

  await t.test('R5-03 the next check follows the confirmed evidence, never min_interval past it', async () => {
    await isolate();
    // Codex probe: lead 600 s, pause 3600 s, retry 120 s; the supplier confirms only 900 s more.
    await configure(true, 600, 1, 3600, 120);
    const source = await manual('r6-short-confirm', 1000);
    await enroll(source, 'r6-short-confirm');
    supplier.control({ verifyRefs: ['r6-short-confirm'], verifyValiditySeconds: 900 });
    assert.equal(await newWorker('r6-probe').recheck(), true);
    const result = (await results(source)).at(-1);
    assert.equal(result.outcome, 'RENEWED');
    const next = (await target(source)).next_check_at;
    assert.ok(next < result.renewed_until, `next check ${next.toISOString()} must precede the renewal end ${result.renewed_until.toISOString()}`);
    assert.ok(next.getTime() <= result.recorded_at.getTime() + 120 * 1000, 'checked again within the retry interval');
  });

  await t.test('R5-03 a long package stays sellable across consecutive successful renewals', async () => {
    await isolate();
    // hold 600 + threshold 600 + retry 2 = 1202 s < 3600 s. Each confirmation lasts 1210 s, so every renewal is due
    // again ~8 s later: the schedule (not min_interval 3600 s) decides when the next check runs.
    await configure(true, 600, 1, 3600, 2);
    const source = await manual('r6-continuity', 1000);
    await enroll(source, 'r6-continuity');
    supplier.control({ verifyRefs: ['r6-continuity'], verifyValiditySeconds: 1210 });
    const reviewed = await value(owner, `SELECT jsonb_agg(to_jsonb(e) ORDER BY e.kind) AS result FROM source_profile_evidence e
      JOIN source_readiness r ON r.current_profile_id=e.profile_id WHERE r.source_id=$1`, [source]);
    for (let cycle = 1; cycle <= 3; cycle++) {
      assert.equal(await newWorker('r6-cycle-' + cycle).recheck(), true, `cycle ${cycle}: due and claimed on schedule`);
      const result = (await results(source)).at(-1);
      assert.equal(result.outcome, 'RENEWED');
      const evidenceEnd = await value(owner, `SELECT min(e.valid_until) AS result FROM source_readiness r,
        source_effective_evidence(r.current_profile_id,clock_timestamp()) e WHERE r.source_id=$1`, [source]);
      const next = (await target(source)).next_check_at;
      assert.ok(next.getTime() <= evidenceEnd.getTime() - 1202 * 1000 + 1, `cycle ${cycle}: next check leaves hold + threshold + retry`);
      assert.ok(next.getTime() - result.recorded_at.getTime() < 60 * 1000, `cycle ${cycle}: not postponed by min_interval_seconds`);
      const now = await horizon(source, longVersion);
      assert.equal(now.preliminaryCandidate, true, `cycle ${cycle}: ${JSON.stringify(now.operationalReasons)}`);
      assert.equal(now.renewalCovered, true);
      assert.equal((await horizon(source, longVersion, next)).preliminaryCandidate, true, `cycle ${cycle}: still sellable at the scheduled check`);
      await delay(Math.max(0, next.getTime() - Date.now()) + 300);
    }
    assert.equal(await newWorker('r6-cycle-4').recheck(), true);
    assert.deepEqual((await results(source)).map(r => r.outcome), ['RENEWED', 'RENEWED', 'RENEWED', 'RENEWED']);
    assert.equal(await renewalCount(source), 4 * kinds.length);
    assert.deepEqual(await value(owner, `SELECT jsonb_agg(to_jsonb(e) ORDER BY e.kind) AS result FROM source_profile_evidence e
      JOIN source_readiness r ON r.current_profile_id=e.profile_id WHERE r.source_id=$1`, [source]), reviewed, 'reviewed evidence unchanged');

    // Window validation is fail-closed. An enabled revision whose hold + threshold + retry reaches the evidence age
    // is refused (previous revision stays) ...
    const revision = await value(owner, 'SELECT max(revision) AS result FROM source_recheck_settings');
    await assert.rejects(configure(true, 3100), /Recheck window exceeds the evidence age/);
    await assert.rejects(configure(true, 600, 90), /Recheck window exceeds the evidence age/);
    assert.equal(await value(owner, 'SELECT max(revision) AS result FROM source_recheck_settings'), revision);
    // ... and a realm whose evidence age shrinks below the window makes its Sources neither renewal-covered nor claimed.
    await owner.query('UPDATE source_provider_policies SET max_evidence_age_seconds=1200 WHERE realm=$1', [realm]);
    try {
      const invalid = await horizon(source, longVersion);
      assert.equal(invalid.renewalCovered, undefined);
      assert.equal(invalid.preliminaryCandidate, false);
      await owner.query('UPDATE source_recheck_targets SET next_check_at=NULL WHERE source_id=$1', [source]);
      assert.equal(await newWorker('r6-invalid-window').recheck(), false);
      const shown = (await value(admin, 'SELECT procurement_overview(20,$1) AS result', [[publicEndpoint]])).rechecks.sources
        .find(s => s.reference === 'r6-continuity');
      assert.equal(shown.windowValid, false);
      assert.equal(shown.healthy, false);
      assert.equal(shown.blocked, false);
    } finally {
      await owner.query('UPDATE source_provider_policies SET max_evidence_age_seconds=3600 WHERE realm=$1', [realm]);
    }
    await configure(true, 600);
  });
});
