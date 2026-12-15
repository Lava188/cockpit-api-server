// R6 (R5-02): enrollment never changes execution. The accepted 036 execution body calling the R4 evidence-horizon
// wrapper (test/fixtures/r4-compatibility-wrapper.sql, verbatim from f1dd3ce) is compared with R6 on an allocation
// whose order carries a horizon checkout. Without renewals, enrolling the Source (settings off, then on) gives the
// R4 result; R5 returned a candidate there. Only the checkout's own renewal-coverage record lifts the sale horizon.
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { test } = require('node:test');
const { setup, digest, iso } = require('./shop-tns-e2e-fixtures.cjs');

const kinds = ['IDENTITY', 'INDEPENDENCE', 'PRODUCT_TIER', 'MODEL_MAPPINGS', 'AGENT_CAPABILITY', 'ALLOWANCE_RESET', 'SOURCE_VALIDITY', 'COMMERCIAL_AUTHORIZATION'];

test('R6 execution: enrollment with zero renewals = R4 result; only a renewal-covered checkout is exempt', { timeout: 120000 }, async t => {
  const h = await setup(t);
  const { owner, admin, endpoint, createCustomer, offering, checkout, fulfill, sql } = h;
  // R4 = the accepted 036 body calling the R4 wrapper, both installed under other names.
  await owner.query(await readFile('test/fixtures/r4-compatibility-wrapper.sql', 'utf8'));
  const accepted = await readFile('migrations/036_complimentary_grants.sql', 'utf8');
  const start = accepted.indexOf('CREATE OR REPLACE FUNCTION public.subscription_execution_candidate_scoped(');
  const body = accepted.slice(start, accepted.indexOf('END $$;', start) + 'END $$;'.length);
  assert.equal(body.split('public.commerce_compatibility_at(').length, 2, 'one compatibility call in the 036 body');
  await owner.query(body.replace('public.subscription_execution_candidate_scoped(', 'public.r4_execution_candidate_scoped(')
    .replace('public.commerce_compatibility_at(', 'public.r4_commerce_compatibility_at('));

  // Reviewed evidence current for 90 s: enough to serve now, not the 300 s term of a horizon checkout.
  const offer = await offering('B03Y', [300]);
  const imported = await admin('POST', '/sources', { name: 'Synthetic Source Y', provider: 'fixture', baseUrl: endpoint,
    apiKey: 'synthetic-b03y-' + Date.now(), models: ['shop-synthetic-upstream'], sourceType: 'MANUAL', expiresAt: iso(5000) });
  await admin('POST', '/sources/' + imported.id + '/identity', { provider: 'shop', realm: 'fixture', scopeType: 'ORGANIZATION',
    accountExternalId: 'Synthetic-B03Y', resourceExternalId: 'b03y', adapter: 'loopback', adapterVersion: 1 }, 200);
  const profile = await admin('POST', '/sources/' + imported.id + '/profiles', { productId: offer.product,
    planVersionIds: offer.plans.map(p => p.version), capabilities: [], validUntil: iso(4500),
    mappings: [{ productModelId: offer.model, upstreamModelId: 'shop-synthetic-upstream', protocol: 'OPENAI_RESPONSES' }] });
  for (const kind of kinds) await admin('POST', '/sources/' + imported.id + '/profiles/' + profile.id + '/evidence',
    { kind, method: 'SYNTHETIC_FIXTURE', digest: digest('b03y' + kind), observedAt: iso(-4), validUntil: iso(90) });
  await admin('POST', '/sources/' + imported.id + '/profiles/' + profile.id + '/review', { verdict: 'APPROVED', reason: 'REVIEWED' }, 200);
  const evidenceEnd = await sql('SELECT min(valid_until) AS result FROM source_profile_evidence WHERE profile_id=$1', [profile.id]);

  const customer = await createCustomer('Customer B03Y');
  const order = await checkout(customer, offer.plans[0], 'B03Y');
  assert.equal(order.outcome, 'RESERVED');
  await fulfill(order, offer);
  const allocation = await sql('SELECT id AS result FROM commerce_fulfillments WHERE order_id=$1', [order.orderId]);
  const key = await sql('SELECT id AS result FROM api_keys WHERE client_id=$1 ORDER BY created_at DESC LIMIT 1', [customer]);
  const candidates = async name => (await owner.query(`SELECT model_id,mapped_model,valid_until FROM public.${name}($1,$2,$3,$4,$5,'fixture')`,
    [customer, key, allocation, offer.modelName, [endpoint]])).rows;
  const compare = async () => {
    const [r4, r6] = [await candidates('r4_execution_candidate_scoped'), await candidates('subscription_execution_candidate_scoped')];
    assert.deepEqual(r6, r4);
    return r6;
  };
  const renewals = () => sql('SELECT count(*)::int AS result FROM source_evidence_renewals');

  // Ordinary allocation: both serve until the reviewed evidence ends.
  const served = await compare();
  assert.equal(served.length, 1);
  assert.equal(served[0].valid_until.getTime(), evidenceEnd.getTime());

  // The order carries a horizon checkout (as a procurement continuation or rollout sale would): the sale horizon
  // (payment + 300 s + margin) is not covered, so R4 serves nothing; R6 is identical.
  await owner.query(`INSERT INTO telegram_checkouts(order_id,bot_id,buyer_id,action_key,terms_version,evidence_horizon)
    VALUES($1,1,1,'b03yb03yb03yb03y','test-v1',true)`, [order.orderId]);
  assert.deepEqual(await compare(), []);

  // Enrollment with settings off and zero renewals: still the R4 result (R5 returned one candidate here).
  await owner.query("INSERT INTO procurement_suppliers(code,name,connector,environment) VALUES('fixture','Fixture','fixture','FIXTURE')");
  await owner.query("SELECT source_recheck_enroll($1,'fixture','b03y-ref')", [imported.id]);
  assert.equal(await sql('SELECT enabled AS result FROM source_recheck_settings ORDER BY revision DESC LIMIT 1'), false);
  assert.equal(await renewals(), 0);
  assert.deepEqual(await compare(), []);
  // Settings on, still zero renewals: unchanged.
  await owner.query('SELECT source_recheck_configure(true,600,1,0,0)');
  assert.equal(await renewals(), 0);
  assert.deepEqual(await compare(), []);

  // Only the checkout's own record of a renewal-covered sale serves it on its effective evidence (no renewal: the
  // reviewed evidence end); R4 never knew such checkouts.
  await owner.query('UPDATE telegram_checkouts SET renewal_covered=true WHERE order_id=$1', [order.orderId]);
  const covered = await candidates('subscription_execution_candidate_scoped');
  assert.equal(covered.length, 1);
  assert.equal(covered[0].valid_until.getTime(), evidenceEnd.getTime());
  assert.deepEqual(await candidates('r4_execution_candidate_scoped'), []);
  await owner.query('UPDATE telegram_checkouts SET renewal_covered=false WHERE order_id=$1', [order.orderId]);
  assert.deepEqual(await compare(), []);
});
