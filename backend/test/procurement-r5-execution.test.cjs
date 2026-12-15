// R5 (B03): the execution candidate change in 048 is limited to evidence_until. Without any renewal it returns
// exactly what the accepted 036 function returns (customers are never cut earlier than in R4); with a current
// renewal it keeps serving after the reviewed evidence ended, and a later failed recheck does not cut service.
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { setup, digest, iso } = require('./shop-tns-e2e-fixtures.cjs');

const kinds = ['IDENTITY', 'INDEPENDENCE', 'PRODUCT_TIER', 'MODEL_MAPPINGS', 'AGENT_CAPABILITY', 'ALLOWANCE_RESET', 'SOURCE_VALIDITY', 'COMMERCIAL_AUTHORIZATION'];

test('R5 execution: no renewal = R4 result; renewal extends service; failed recheck cuts nobody', { timeout: 120000 }, async t => {
  const h = await setup(t);
  const { owner, admin, endpoint, createCustomer, offering, checkout, fulfill, sql } = h;
  // The accepted 036 definition, installed under another name for comparison.
  const accepted = await readFile('migrations/036_complimentary_grants.sql', 'utf8');
  const start = accepted.indexOf('CREATE OR REPLACE FUNCTION public.subscription_execution_candidate_scoped(');
  const body = accepted.slice(start, accepted.indexOf('END $$;', start) + 'END $$;'.length);
  await owner.query(body.replace('public.subscription_execution_candidate_scoped(', 'public.r4_execution_candidate_scoped('));

  // A Source whose reviewed evidence ends in 12 s.
  const offer = await offering('B03X', [300]);
  const imported = await admin('POST', '/sources', { name: 'Synthetic Source', provider: 'fixture', baseUrl: endpoint,
    apiKey: 'synthetic-b03-' + Date.now(), models: ['shop-synthetic-upstream'], sourceType: 'MANUAL', expiresAt: iso(5000) });
  await admin('POST', '/sources/' + imported.id + '/identity', { provider: 'shop', realm: 'fixture', scopeType: 'ORGANIZATION',
    accountExternalId: 'Synthetic-B03', resourceExternalId: 'b03x', adapter: 'loopback', adapterVersion: 1 }, 200);
  const profile = await admin('POST', '/sources/' + imported.id + '/profiles', { productId: offer.product,
    planVersionIds: offer.plans.map(p => p.version), capabilities: [], validUntil: iso(4500),
    mappings: [{ productModelId: offer.model, upstreamModelId: 'shop-synthetic-upstream', protocol: 'OPENAI_RESPONSES' }] });
  for (const kind of kinds) await admin('POST', '/sources/' + imported.id + '/profiles/' + profile.id + '/evidence',
    { kind, method: 'SYNTHETIC_FIXTURE', digest: digest('b03x' + kind), observedAt: iso(-4), validUntil: iso(12) });
  await admin('POST', '/sources/' + imported.id + '/profiles/' + profile.id + '/review', { verdict: 'APPROVED', reason: 'REVIEWED' }, 200);
  const evidenceEnd = await sql('SELECT min(valid_until) AS result FROM source_profile_evidence WHERE profile_id=$1', [profile.id]);

  const customer = await createCustomer('Customer B03X');
  const order = await checkout(customer, offer.plans[0], 'B03X');
  assert.equal(order.outcome, 'RESERVED');
  await fulfill(order, offer);
  const allocation = await sql('SELECT id AS result FROM commerce_fulfillments WHERE order_id=$1', [order.orderId]);
  const key = await sql('SELECT id AS result FROM api_keys WHERE client_id=$1 ORDER BY created_at DESC LIMIT 1', [customer]);
  const candidates = async name => (await owner.query(`SELECT model_id,mapped_model,valid_until FROM public.${name}($1,$2,$3,$4,$5,'fixture')`,
    [customer, key, allocation, offer.modelName, [endpoint]])).rows;
  const compare = async () => {
    const [r4, r5] = [await candidates('r4_execution_candidate_scoped'), await candidates('subscription_execution_candidate_scoped')];
    assert.deepEqual(r5, r4);
    return r5;
  };

  // No renewal: identical while the evidence is current ...
  const served = await compare();
  assert.equal(served.length, 1);
  assert.equal(served[0].valid_until.getTime(), evidenceEnd.getTime());
  // ... and identical (no service) once it has ended.
  await delay(Math.max(0, evidenceEnd.getTime() - Date.now()) + 500);
  assert.deepEqual(await compare(), []);

  // Re-verification through the worker entry points (called here as the owner): enroll, claim, record VALID.
  await owner.query("INSERT INTO procurement_suppliers(code,name,connector,environment) VALUES('fixture','Fixture','fixture','FIXTURE')");
  await owner.query("SELECT source_recheck_enroll($1,'fixture','b03x-ref')", [imported.id]);
  await owner.query('SELECT source_recheck_configure(true,600,1,0,0)');
  const claim = await sql("SELECT procurement_recheck_claim('exec-worker',30) AS result");
  assert.equal(claim.sourceId, imported.id, 'serving Source with ended evidence is due');
  const renewed = await sql("SELECT procurement_recheck_record($1,'exec-worker',$2,'VALID',NULL,clock_timestamp(),clock_timestamp()+interval '600 seconds') AS result",
    [imported.id, claim.fencing]);
  assert.equal(renewed.outcome, 'RENEWED');
  const extended = await candidates('subscription_execution_candidate_scoped');
  assert.equal(extended.length, 1, 'renewal keeps the customer served');
  // Service ends at the earlier of the renewal and the entitlement (300 s term), never at the reviewed evidence end.
  const entitlementEnd = await sql('SELECT e.expires_at AS result FROM commerce_fulfillments f JOIN entitlements e ON e.id=f.entitlement_id WHERE f.id=$1', [allocation]);
  assert.equal(extended[0].valid_until.getTime(), Math.min(new Date(renewed.renewedUntil).getTime(), entitlementEnd.getTime()));
  assert.ok(extended[0].valid_until > evidenceEnd);
  assert.deepEqual(await candidates('r4_execution_candidate_scoped'), [], 'R4 would have stopped at the reviewed evidence end');

  // A later failed recheck writes nothing and does not shorten service already backed by evidence.
  // R6: the 600 s renewal is already within hold + threshold + retry, so it is due again (retry 0: no pause).
  await owner.query("UPDATE source_recheck_targets SET next_check_at=NULL WHERE source_id=$1", [imported.id]);
  const again = await sql("SELECT procurement_recheck_claim('exec-worker',30) AS result");
  assert.equal(again.sourceId, imported.id);
  const failed = await sql("SELECT procurement_recheck_record($1,'exec-worker',$2,'INVALID','REVOKED',NULL,NULL) AS result",
    [imported.id, again.fencing]);
  assert.equal(failed.outcome, 'FAILED');
  assert.deepEqual(await candidates('subscription_execution_candidate_scoped'), extended);
  assert.equal(await sql('SELECT count(*)::int AS result FROM source_evidence_renewals'), kinds.length);
});
