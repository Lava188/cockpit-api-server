// R7 regression for the Codex T19 finding R6-01 (B03 Source re-verification). On R6 a successful recheck whose
// confirmed evidence stayed inside the recheck window, with retry_seconds 0, scheduled next_check_at at the check
// itself: the same Source was claimed again at once and recheck() kept returning true (4 Verify calls in 55 ms).
// R7: every outcome waits a positive min_pause_seconds (default 60 s, validated fail-closed); a confirmation too short
// for the reduced sale horizon is recorded as COVERAGE_INSUFFICIENT and the horizon sale stays closed.
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { procurementEnvironment, realm } = require('./fixtures/procurement-setup.cjs');

const op = () => randomUUID().replaceAll('-', '').slice(0, 16);
const kinds = ['IDENTITY', 'INDEPENDENCE', 'PRODUCT_TIER', 'RESPONSES_PROTOCOL', 'AGENT_CAPABILITY', 'ALLOWANCE_RESET', 'SOURCE_VALIDITY', 'COMMERCIAL_AUTHORIZATION'];

test('R7 B03 fix R6-01: no hot recheck loop after RENEWED', { timeout: 300000 }, async t => {
  const env = await procurementEnvironment(t);
  const { owner, admin, value, actor, product, supplier, approve, newWorker, credentials, at, publicEndpoint, version } = env;
  const bot = '319';
  const tier = await value(owner, 'SELECT service_tier_id AS result FROM plan_versions WHERE id=$1', [version]);
  const publish = async (code, seconds) => {
    const plan = await value(owner, `SELECT subscription_create_plan($1,$2,$3,$4,$5) AS result`, [product, tier, code, code, seconds]);
    return value(owner, "SELECT subscription_publish_plan($1,$2,$3,1,'XTR',NULL) AS result", [plan, tier, seconds]);
  };
  // Hold 600 s, margin 60 s, maximum evidence age 3600 s in this realm.
  const longVersion = await publish('R7_LONG', 7200);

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
  const enroll = (source, reference) => value(owner, "SELECT source_recheck_enroll($1,'fixture',$2) AS result", [source, reference]);
  const verifies = () => supplier.commands('verify').length;
  const results = async source => (await owner.query(`SELECT x.* FROM source_recheck_results x
    JOIN source_recheck_attempts a ON a.id=x.attempt_id WHERE a.source_id=$1 ORDER BY x.recorded_at`, [source])).rows;
  const attempts = async source => Number(await value(owner, 'SELECT count(*) AS result FROM source_recheck_attempts WHERE source_id=$1', [source]));
  const renewalCount = async source => Number(await value(owner, `SELECT count(*) AS result FROM source_evidence_renewals n
    JOIN source_readiness r ON r.current_profile_id=n.profile_id WHERE r.source_id=$1`, [source]));
  const nextCheck = async source => (await owner.query('SELECT next_check_at FROM source_recheck_targets WHERE source_id=$1', [source])).rows[0].next_check_at;
  const now = async () => value(owner, 'SELECT clock_timestamp() AS result');
  const revision = () => value(owner, 'SELECT max(revision) AS result FROM source_recheck_settings');
  const inTransaction = async fn => {
    const c = await owner.connect();
    try { await c.query('BEGIN'); return await fn(c); } finally { await c.query('ROLLBACK'); c.release(); }
  };
  const horizon = (source, planVersion) => inTransaction(async c => {
    await c.query("SELECT set_config('shoptns.evidence_horizon','on',true)");
    return (await c.query('SELECT commerce_compatibility_at($1,$2,$3,clock_timestamp(),600) AS r',
      [source, planVersion, [publicEndpoint]])).rows[0].r;
  });
  const reserveHorizon = (planVersion, buyer) => inTransaction(async c =>
    (await c.query("SELECT telegram_reserve_core($1,$2,$3,$4,$5,'test',NULL,false,true,NULL) AS r",
      [bot, buyer, planVersion, op(), [publicEndpoint]])).rows[0].r);
  const isolate = async () => {
    await owner.query("UPDATE sources SET status='DISABLED' WHERE status<>'DISABLED'");
    await value(admin, 'SELECT procurement_set_controls($1,false,false,$2) AS result', [actor, 'test reset']);
    supplier.reset();
  };
  await approve();

  await t.test('Codex probe: hold 600, lead 600, min interval 3600, retry 0, age 3600, confirmation 900 s', async () => {
    await isolate();
    // The 5-argument call keeps the default minimum pause (60 s).
    await owner.query('SELECT source_recheck_configure(true,600,1,3600,0)');
    const source = await manual('r7-probe', 1000);
    await enroll(source, 'r7-probe');
    supplier.control({ verifyRefs: ['r7-probe'], verifyValiditySeconds: 900 });
    const w = newWorker('r7-probe');
    const calls = [];
    const started = Date.now();
    for (let i = 0; i < 4; i++) calls.push(await w.recheck());
    // R6: [true,true,true,true] with 4 Verify calls and 32 renewals. R7: the Source is not claimed again at once.
    assert.deepEqual(calls, [true, false, false, false]);
    assert.ok(Date.now() - started < 60 * 1000, 'the four calls ran inside the pause window');
    assert.equal(verifies(), 1, 'at most one Verify in the pause window');
    assert.equal(await value(owner, 'SELECT (source_recheck_current_settings()).min_pause_seconds AS result'), 60);
    assert.equal(await attempts(source), 1);
    assert.equal(await renewalCount(source), kinds.length);
    const [result] = await results(source);
    // The confirmation is too short for the reduced horizon (hold 600 + threshold 600): recorded, marked, sale closed.
    assert.deepEqual([result.outcome, result.reason], ['RENEWED', 'COVERAGE_INSUFFICIENT']);
    const next = await nextCheck(source);
    assert.ok(next.getTime() - result.recorded_at.getTime() >= 60 * 1000, `positive pause: ${next.toISOString()}`);
    assert.ok(next < result.renewed_until, 'still checked again before the confirmed evidence ends');
    const verdict = await horizon(source, longVersion);
    assert.equal(verdict.preliminaryCandidate, false);
    assert.ok(verdict.operationalReasons.includes('EVIDENCE_HORIZON_INSUFFICIENT'), JSON.stringify(verdict.operationalReasons));
    assert.equal(verdict.renewalCovered, undefined);
    assert.equal(await reserveHorizon(longVersion, '9901'), null, 'fail-closed: no long horizon sale');
    const shown = (await value(admin, 'SELECT procurement_overview(20,$1) AS result', [[publicEndpoint]])).rechecks;
    assert.equal(shown.settings.minPauseSeconds, 60);
    const row = shown.sources.find(s => s.reference === 'r7-probe');
    assert.equal(row.lastResult.reason, 'COVERAGE_INSUFFICIENT');
    assert.equal(new Date(row.nextCheckAt).getTime(), next.getTime());

    // The worker loop itself (pollMs 50) does not claim the Source again while it waits out the pause.
    const loop = newWorker('r7-loop');
    const running = loop.run();
    await delay(1000);
    await loop.stop();
    await running;
    assert.equal(verifies(), 1, 'run() made no further Verify call');
    assert.equal(await attempts(source), 1);
    assert.equal(await renewalCount(source), kinds.length);
  });

  await t.test('a lease returned by a closed gate also waits the minimum pause', async () => {
    await isolate();
    await owner.query('SELECT source_recheck_configure(true,600,1,3600,0)');
    const source = await manual('r7-gate', 1000);
    await enroll(source, 'r7-gate');
    supplier.control({ verifyRefs: ['r7-gate'], verifyValiditySeconds: 900 });
    const w = newWorker('r7-gate', { hook: async sql => {
      if (sql.includes('procurement_recheck_gate')) await owner.query('UPDATE procurement_controls SET emergency_connection_stop=true');
    } });
    const before = await now();
    assert.equal(await w.recheck(), true);
    await owner.query('UPDATE procurement_controls SET emergency_connection_stop=false');
    assert.equal(verifies(), 0);
    assert.ok((await nextCheck(source)).getTime() - before.getTime() >= 60 * 1000);
    assert.equal(await newWorker('r7-gate-2').recheck(), false, 'not claimed again at once');
    assert.equal(verifies(), 0);
  });

  await t.test('QA5-03 the Admin overview shows when the Source can actually be claimed again', async () => {
    await isolate();
    // Evidence ~3000 s; a lead of 2500 s (600 + 2500 + 0 < 3600) makes it due now; the supplier says REVOKED.
    await owner.query('SELECT source_recheck_configure(true,2500,1,3600,0)');
    const source = await manual('r7-claim-at', 3000);
    await enroll(source, 'r7-claim-at');
    supplier.control({ verifyRefs: ['r7-claim-at'], verifyResult: 'INVALID', verifyReason: 'REVOKED' });
    assert.equal(await newWorker('r7-claim-at').recheck(), true);
    await owner.query('SELECT source_recheck_configure(true,600,1,3600,0)');
    const row = (await value(admin, 'SELECT procurement_overview(20,$1) AS result', [[publicEndpoint]])).rechecks.sources
      .find(s => s.reference === 'r7-claim-at');
    assert.equal(row.lastResult.outcome, 'FAILED');
    const evidenceEnd = new Date(row.evidenceUntil).getTime();
    // next_check_at is only the pause; the claim also waits for the evidence to come within hold 600 + threshold 600.
    assert.ok(new Date(row.nextClaimAt).getTime() > new Date(row.nextCheckAt).getTime());
    assert.equal(new Date(row.nextClaimAt).getTime(), evidenceEnd - 1200 * 1000);
    await owner.query('UPDATE source_recheck_targets SET next_check_at=NULL WHERE source_id=$1', [source]);
    assert.equal(await newWorker('r7-claim-at-2').recheck(), false, 'indeed not claimable before nextClaimAt');
  });

  await t.test('the minimum pause is validated fail-closed', async () => {
    const kept = await revision();
    for (const floor of [0, -1, null]) {
      await assert.rejects(owner.query('SELECT source_recheck_configure(true,600,1,3600,0,$1)', [floor]), /Recheck pause must be positive/);
    }
    await assert.rejects(owner.query('SELECT source_recheck_configure(true,600,1,3600,0,86401)'), /Recheck pause must be positive/);
    assert.equal(await revision(), kept, 'previous revision stays in force');
    await assert.rejects(owner.query(`INSERT INTO source_recheck_settings(revision,enabled,lead_seconds,lead_percent,
      min_interval_seconds,retry_seconds,min_pause_seconds) VALUES($1,true,600,1,3600,0,0)`, [kept + 1]), /check constraint/);
    const added = await value(owner, 'SELECT source_recheck_configure(true,600,1,3600,0,5) AS result');
    assert.equal(await value(owner, 'SELECT (source_recheck_current_settings()).min_pause_seconds AS result'), 5);
    assert.equal(added, kept + 1);
    await owner.query('SELECT source_recheck_configure(true,600,1,3600,0)');
  });
});
