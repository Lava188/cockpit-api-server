const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { Pool } = require('pg');
const { setup, waitFor, upstreamModel, digest, iso, modelListFixture } = require('./shop-tns-e2e-fixtures.cjs');

test('Source operations through the ordinary Admin graph and disposable PostgreSQL', async t => {
  let modelRequests=0, failProbe=false, probeBarrier;
  let modelBody=Buffer.from(JSON.stringify({object:'list',data:[{object:'model',id:upstreamModel}]}));
  const h = await setup(t, { handleModels(_req,res) {
    modelRequests++;
    res.writeHead(200,{'content-type':'application/json','content-length':modelBody.byteLength}).end(modelBody);
  }, async handleResponse(body, res) {
    if (body.input==='Reply with OK.') {
      if (probeBarrier) await probeBarrier();
      const output=failProbe ? [] : [{type:'message',role:'assistant',content:[{type:'output_text',text:'OK'}]}];
      return res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({object:'response',id:'resp_lifecycle',
        status:'completed',model:upstreamModel,output}));
    }
    const HTTP = /^http-(\d{3})$/.exec(body.input);
    const status = HTTP ? Number(HTTP[1]) : 200;
    const data = HTTP ? { error: { message: 'synthetic private upstream text' } } :
      { object: 'response', id: 'resp_source_operations', model: upstreamModel, status: 'completed', output: [],
        ...(body.input === 'missing' ? {} : { usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 } }) };
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data));
  } });
  const { admin, owner, ordinary, ordinaryUrl, mock, sql } = h;
  const { classifyOutcome, isFresh } = await import('../dist/sources/operations.js');
  const { SourceOperations } = await import('../dist/admin/source-operations.js');
  const service = ordinary.get(SourceOperations);
  const detail = id => admin('GET', '/sources/' + id);
  const list = query => admin('GET', '/sources' + query);
  const submit = (id, body, status = 200) => admin('POST', '/sources/' + id + '/health/reviews', body, status);
  const revision = async id => (await detail(id)).operations.credentialRevisionId;
  const indicator = (view, code) => {
    const value = view.operations.indicators.find(item => item.code === code);
    assert.ok(value, 'expected indicator ' + code);
    return value;
  };
  const observation = (credentialRevisionId, reason = 'TERMINAL_COMPLETED', upstreamHttpStatus = 200, extra = {}) => ({
    decision: 'RECORD_OBSERVATION', operationId: randomUUID(), caseId: randomUUID(),
    observedAt: iso(-2), credentialRevisionId, reason, upstreamHttpStatus, ...extra,
  });
  const decision = (type, reviewKey, reason, fields = {}) => ({
    decision: type, operationId: randomUUID(), reviewKey, reason, ...fields,
  });
  const ack = key => decision('ACKNOWLEDGE', key, 'REVIEWED');
  const audits = id => admin('GET', '/audit-logs?targetType=source&targetId=' + id);
  const newSource = async (name, expiresAt) => (await admin('POST', '/sources', { name, provider: 'fixture', baseUrl: h.endpoint,
    apiKey: 'synthetic-operations-' + randomUUID(), models: [upstreamModel], sourceType: 'MANUAL',
    ...(expiresAt ? { expiresAt } : {}) })).id;

  await t.test('unused Source can be edited, revalidated and safely removed with duplicate guidance',async scenario=>{
    const small=modelBody;
    scenario.after(()=>{modelBody=small;});
    const models=[upstreamModel,...Array.from({length:13},(_,i)=>'Fixture/Model-'+i)];
    const large=modelListFixture(models);
    const oversized=modelListFixture(models,2*1024*1024+1);
    const raw='synthetic-lifecycle-'+randomUUID(), next='synthetic-lifecycle-'+randomUUID();
    mock.register(raw,'original');mock.register(next,'replacement');
    const input={name:'Disposable lifecycle Source',baseUrl:h.endpoint,apiKey:raw,validationModel:upstreamModel};
    const countSources=async()=>(await owner.query('SELECT count(*) FROM sources')).rows[0].count;
    const beforeImport=await countSources(), posts=mock.posts.length;
    modelBody=oversized;
    const tooLarge=await admin('POST','/sources/validate-and-save',input,422);
    assert.equal(tooLarge.error.code,'source_models_too_large');
    assert.doesNotMatch(JSON.stringify(tooLarge),/synthetic-lifecycle|ignored-other-root-array/);
    assert.equal(mock.posts.length,posts);
    modelBody=large;
    const selection=await admin('POST','/sources/validate-and-save',{...input,validationModel:undefined},200);
    assert.deepEqual(selection,{status:'MODEL_SELECTION_REQUIRED',models});
    assert.equal(mock.posts.length,posts);
    failProbe=true;
    const failedImport=await admin('POST','/sources/validate-and-save',input,422);
    assert.equal(failedImport.error.code,'source_response_failed');
    assert.equal(await countSources(),beforeImport);
    failProbe=false;
    const imported=await admin('POST','/sources/validate-and-save',input,200);
    const path='/sources/'+imported.id;
    assert.equal(imported.status,'SAVED');
    assert.deepEqual((await detail(imported.id)).inventory.discovery.models,models);
    // Advance the disposable fixture's refresh timestamp through the same cooldown fence.
    const clearRefreshCooldown=()=>owner.query("UPDATE source_model_observations SET started_at=clock_timestamp()-interval '16 seconds' WHERE source_id=$1",[imported.id]);
    await clearRefreshCooldown();
    assert.deepEqual((await admin('POST',path+'/discovery',{},200)).models,models);
    modelBody=oversized;
    await clearRefreshCooldown();
    const failedRefresh=await admin('POST',path+'/discovery',{},200);
    assert.equal(failedRefresh.status,'INVALID_MODEL_LIST');
    assert.equal(failedRefresh.diagnosticCode,'source_models_too_large');
    assert.deepEqual(failedRefresh.models,models);
    modelBody=large;
    const facts=()=>admin('GET',path+'/lifecycle');
    const current=async()=>({version:(await facts()).version});
    const requests=modelRequests;
    const duplicate=await admin('POST','/sources/validate-and-save',{...input,baseUrl:'http://invalid.example'},409);
    assert.equal(duplicate.error.source.id,imported.id);
    assert.equal(duplicate.error.source.status,'ACTIVE');
    assert.equal(JSON.stringify(duplicate).includes(raw),false);
    const firstRevision=await revision(imported.id);
    const category=await admin('POST','/categories',{code:'LIFE_FIXTURE',name:'Lifecycle fixture'});
    const product=await admin('POST','/products',{code:'LIFE_FIXTURE',name:'Lifecycle fixture',categoryId:category.id});
    const tier=await admin('POST',`/products/${product.id}/service-tiers`,{code:'LIFE_FIXTURE',name:'Lifecycle fixture'});
    await admin('PATCH',path,{...await current(),name:'Lifecycle renamed',sourceType:'EXTERNAL_PURCHASED',supplierReference:'Fixture invoice',
      expiresAt:iso(7200),productId:product.id,serviceTierId:tier.id},200);
    assert.equal(modelRequests,requests);
    assert.equal((await detail(imported.id)).inventory.supplierReference,'Fixture invoice');
    assert.equal((await detail(imported.id)).inventory.tierId,tier.id);
    assert.equal(await revision(imported.id),firstRevision);
    await admin('DELETE',path,await current(),409);
    modelBody=oversized;
    const failedEdit=await admin('PATCH',path,{...await current(),apiKey:next,name:'Keep original'},422);
    assert.equal(failedEdit.error.code,'source_models_too_large');
    assert.equal((await detail(imported.id)).name,'Lifecycle renamed');
    assert.equal(await revision(imported.id),firstRevision);
    modelBody=large;
    failProbe=true;
    await admin('PATCH',path,{...await current(),apiKey:next,name:'Keep original',validationModel:upstreamModel},422);
    assert.equal((await detail(imported.id)).name,'Lifecycle renamed');
    assert.equal(await revision(imported.id),firstRevision);
    failProbe=false;
    await admin('PATCH',path,{...await current(),apiKey:next,validationModel:upstreamModel},200);
    const secondRevision=await revision(imported.id);
    assert.notEqual(secondRevision,firstRevision);
    assert.equal((await detail(imported.id)).importValidation.testedModel,upstreamModel);
    await admin('POST',path+'/disable',{});
    const disabled=await admin('POST','/sources/validate-and-save',{...input,apiKey:next},409);
    assert.deepEqual(disabled.error.source,{id:imported.id,name:'Lifecycle renamed',status:'DISABLED',canEnable:true});
    modelBody=oversized;
    const failedEnable=await admin('POST',path+'/enable',await current(),422);
    assert.equal(failedEnable.error.code,'source_models_too_large');
    assert.equal((await detail(imported.id)).status,'DISABLED');
    modelBody=large;
    failProbe=true;
    await admin('POST',path+'/enable',await current(),422);
    assert.equal((await detail(imported.id)).status,'DISABLED');
    failProbe=false;
    let arrived,resume;
    const probing=new Promise(resolve=>{arrived=resolve;});
    probeBarrier=()=>new Promise(resolve=>{resume=resolve;arrived();});
    const late=admin('POST',path+'/enable',await current(),409);
    await probing;
    await admin('PATCH',path,{...await current(),name:'Concurrent rename'},200);
    probeBarrier=undefined;resume();
    await late;
    assert.equal((await detail(imported.id)).status,'DISABLED');
    const validating=new Promise(resolve=>{arrived=resolve;});
    probeBarrier=()=>new Promise(resolve=>{resume=resolve;arrived();});
    const obsolete=admin('POST',path+'/enable',await current(),409);
    await validating;
    const {rows:[{id:changedRevision}]}=await owner.query('INSERT INTO source_credential_revisions(source_id) VALUES($1) RETURNING id',[imported.id]);
    await owner.query('UPDATE source_readiness SET credential_revision_id=$2 WHERE source_id=$1',[imported.id,changedRevision]);
    probeBarrier=undefined;resume();
    await obsolete;
    assert.equal((await detail(imported.id)).status,'DISABLED');
    await admin('POST',path+'/enable',{...await current(),validationModel:upstreamModel},200);
    assert.equal((await detail(imported.id)).status,'ACTIVE');
    assert.equal(await revision(imported.id),changedRevision);
    assert.equal((await detail(imported.id)).inventory.publicEligible,false);
    await admin('POST',path+'/disable',{});
    const revalidating=new Promise(resolve=>{arrived=resolve;});
    probeBarrier=()=>new Promise(resolve=>{resume=resolve;arrived();});
    const duringDeletion=admin('POST',path+'/enable',await current(),404);
    await revalidating;
    await admin('DELETE',path,await current(),200);
    probeBarrier=undefined;resume();
    await duringDeletion;
    await admin('GET',path,undefined,404);
    assert.ok((await audits(imported.id)).data.some(row=>row.action==='source.delete'));
    const reimport=await admin('POST','/sources/validate-and-save',{...input,apiKey:next},200);
    assert.notEqual(reimport.id,imported.id);
    assert.equal(JSON.stringify(await detail(reimport.id)).includes(next),false);
  });

  await t.test('expiry boundaries use the DB clock and preserve filters, fields and pagination', async () => {
    const ids = await Promise.all(['NULL', 'Expired', 'Soon', 'Current'].map(value => newSource('Expiry ' + value)));
    const fixed = await sql(`SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS result`);
    await owner.query(`UPDATE sources SET expires_at=$1::timestamptz+CASE id
      WHEN $2 THEN interval '0' WHEN $3 THEN interval '168 hours' WHEN $4 THEN interval '168 hours 1 microsecond' END
      WHERE id=ANY($5::uuid[])`, [fixed, ids[1], ids[2], ids[3], ids]);
    // Pin this fixture's read clock to a value obtained from PostgreSQL so equality is exact.
    const clock = service.clock;
    service.clock = async () => fixed;
    try {
      const all = await list('?name=Expiry&provider=fixture&sourceType=MANUAL&status=ACTIVE&assigned=false&model=' + upstreamModel);
      const byId = new Map(all.data.map(row => [row.id, row]));
      assert.deepEqual(ids.map(id => byId.get(id).expiry.state), ['UNSPECIFIED', 'EXPIRED', 'EXPIRING_SOON', 'CURRENT']);
      assert.equal(byId.get(ids[1]).status, 'ACTIVE');
      assert.equal(byId.get(ids[1]).available, false);
      assert.equal(byId.get(ids[0]).expiry.expiresAt, null);
      assert.ok(all.data.every(row => row.expiry.asOf === fixed));
      assert.deepEqual((await list('?name=Expiry&available=true&expiryState=EXPIRING_SOON&needsReview=true&limit=1')).data.map(x => x.id), [ids[2]]);
      const reviewing = all.data.filter(row => row.operations.needsReview);
      assert.deepEqual((await list('?name=Expiry&needsReview=true&limit=1&offset=1')).data.map(x => x.id), [reviewing[1].id]);
      assert.equal((await list('?name=Expiry&needsReview=false')).data.length, 2);
      for (const query of ['?expiryState=invalid', '?needsReview=1']) await admin('GET', '/sources' + query, undefined, 400);
    } finally { service.clock = clock; }
  });

  const pack = await h.buy('SH_HEALTH');
  const id = pack.order.sourceId;
  const originalRevision = await revision(id);

  await t.test('allocated Source keeps history and descriptive edits remain available',async()=>{
    const path='/sources/'+id;
    const facts=()=>admin('GET',path+'/lifecycle');
    assert.equal((await facts()).editBlocker,'BUSINESS_HISTORY');
    await admin('PATCH',path,{version:(await facts()).version,expiresAt:iso(7200)},409);
    await admin('DELETE',path,{version:(await facts()).version},409);
    await admin('PATCH',path,{version:(await facts()).version,name:'Allocated health fixture'},200);
    assert.equal(await revision(id),originalRevision);
    assert.equal((await detail(id)).inventory.claim.state,'ALLOCATED');
  });

  await t.test('reservation fences deletion and terminal or historical disables cannot be recycled',async()=>{
    const offer=await h.offering('SH_KEEP');
    const source=await h.source(offer,'protected-reservation');
    const customer=await h.createCustomer('Protected reservation fixture');
    const before=(await admin('GET',`/sources/${source.id}/lifecycle`)).version;
    const [order]=await Promise.all([h.checkout(customer,offer.plans[0],'protected-lifecycle'),
      admin('DELETE',`/sources/${source.id}`,{version:before},409)]);
    assert.equal(order.outcome,'RESERVED');
    await admin('POST',`/sources/${source.id}/disable`,{});
    const reserved=await admin('GET',`/sources/${source.id}/lifecycle`);
    assert.equal(reserved.deleteBlocker,'BUSINESS_HISTORY');
    await admin('DELETE',`/sources/${source.id}`,{version:before},409);
    await admin('DELETE',`/sources/${source.id}`,{version:reserved.version},409);
    await admin('POST',`/sources/${source.id}/enable`,{version:reserved.version},409);
    assert.equal((await detail(source.id)).inventory.claim.state,'RESERVED');
    await h.cancel(order);
    assert.equal((await admin('GET',`/sources/${source.id}/lifecycle`)).deleteBlocker,'BUSINESS_HISTORY');

    const terminal=await newSource('Terminal fixture');
    await owner.query("UPDATE sources SET status='EXHAUSTED' WHERE id=$1",[terminal]);
    await admin('POST',`/sources/${terminal}/disable`,{});
    const exhausted=await admin('GET',`/sources/${terminal}/lifecycle`);
    assert.equal(exhausted.enableBlocker,'PROTECTED_STATE');
    await admin('DELETE',`/sources/${terminal}`,{version:exhausted.version},409);
    await admin('POST',`/sources/${terminal}/enable`,{version:exhausted.version},409);
    assert.equal((await detail(terminal)).status,'DISABLED');

    const internal=await newSource('Protected internal fixture');
    await owner.query(`INSERT INTO source_onboarding_remediations(source_id,credential_revision_id,superseded_identity,remediated_by)
      SELECT source_id,credential_revision_id,false,(SELECT id FROM admin_users ORDER BY created_at LIMIT 1)
      FROM source_readiness WHERE source_id=$1`,[internal]);
    await admin('POST',`/sources/${internal}/disable`,{});
    const protectedInternal=await admin('GET',`/sources/${internal}/lifecycle`);
    assert.equal(protectedInternal.enableBlocker,'INTERNAL_HISTORY');
    assert.equal(protectedInternal.deleteBlocker,'INTERNAL_HISTORY');
    await admin('POST',`/sources/${internal}/enable`,{version:protectedInternal.version},409);
    await admin('DELETE',`/sources/${internal}`,{version:protectedInternal.version},409);
    assert.equal((await detail(internal)).status,'DISABLED');
  });

  await t.test('upstream HTTP classification stays distinct from downstream and Usage quality', async () => {
    const expected = [[401, 502, 'UPSTREAM_AUTHENTICATION'], [403, 502, 'UPSTREAM_AUTHORIZATION'],
      [429, 429, 'UPSTREAM_RATE_LIMIT'], [500, 502, 'UPSTREAM_SERVICE_ERROR'], [400, 400, 'OTHER_UPSTREAM_OUTCOME']];
    for (const [upstream, downstream, signal] of expected) {
      const { rid, row } = await h.invoke(pack, 'http-' + upstream, { status: downstream });
      // invoke checks the actual downstream response. Task F persists the upstream code.
      assert.equal(row.http_status, upstream);
      const result = (await detail(id)).operations.diagnostics.find(item => item.requestId === rid);
      assert.equal(result.upstreamHttpStatus, upstream);
      assert.equal(result.signal, signal);
      assert.equal(result.provenance, 'SYNTHETIC_EXECUTION');
      assert.equal(result.credentialRevisionId, null);
    }
    assert.equal(classifyOutcome('DEADLINE_EXCEEDED', 401), 'TIMEOUT');
    assert.equal(classifyOutcome('UPSTREAM_FAILED', 200), 'OTHER_UPSTREAM_OUTCOME');
    assert.equal(classifyOutcome('STREAM_INCOMPLETE', 200), 'TRANSPORT_OR_PROTOCOL_UNCERTAIN');
    assert.equal(classifyOutcome('CLIENT_CANCELLED', 429), null);
    assert.equal(classifyOutcome('DISPATCH_DENIED', null), null);
    assert.equal(classifyOutcome('CANCELLED_BEFORE_DISPATCH', null), null);
    const zero = await h.invoke(pack, 'zero');
    assert.equal(zero.row.total_tokens, 0);
    const missing = await h.invoke(pack, 'missing');
    assert.equal(missing.row.usage_state, 'missing');
    const view = await detail(id);
    assert.equal(view.operations.diagnostics[0].signal, 'SUCCESS');
    assert.equal(view.health.state, 'UNKNOWN');
    assert.equal(view.operations.diagnostics.length, 5);
    assert.ok(!JSON.stringify(view).includes('synthetic private upstream text'));
  });

  await t.test('late synthetic, legacy and recovery-only data cannot establish health', async () => {
    const bodyDigest = digest('source-health local synthetic');
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    await h.protect('subscription_admit_fixture($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
      [...ids, pack.order.customerId, pack.fulfillment.keyId, pack.offer.modelName, bodyDigest, false, 1000, [h.endpoint], false]);
    const intent = (await h.fixture.query('SELECT * FROM public.subscription_dispatch_fixture($1,$2,$3,$4,$5)',
      [...ids, bodyDigest, [h.endpoint]])).rows[0];
    assert.ok(intent.dispatch_id);
    const posts = mock.posts.length;
    await owner.query('SELECT pg_sleep(greatest(0,extract(epoch FROM deadline-clock_timestamp()))) FROM subscription_executions WHERE request_id=$1', [ids[0]]);
    assert.equal(await h.protect('subscription_recover_fixture($1)', [ids[0]]), true);
    assert.equal((await h.outcome(ids[0])).outcome_reason, 'EXECUTION_OUTCOME_UNKNOWN');
    const legacy = randomUUID();
    await owner.query(`INSERT INTO api_requests(id,client_id,api_key_id,source_id,source_assignment_id,endpoint,status,http_status)
      SELECT $1,customer_id,key_id,source_id,assignment_id,'responses','completed',200 FROM subscription_executions WHERE request_id=$2`, [legacy, ids[0]]);
    const before = await detail(id);
    assert.ok(!before.operations.diagnostics.some(row => [legacy, ids[0]].includes(row.requestId)));
    assert.deepEqual([before.health.state, before.health.freshness, before.health.provenance], ['UNKNOWN', 'NONE', null]);
    assert.equal(await h.protect('subscription_record_fixture($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
      [...ids, intent.dispatch_id, 'completed', 'TERMINAL_COMPLETED', 200, 20, 'valid', '0', '0', '0']), true);
    const after = await detail(id);
    const late = after.operations.diagnostics.find(row => row.requestId === ids[0]);
    assert.deepEqual([late.late, late.appliedToRequest, late.credentialRevisionId, late.signal], [true, false, null, 'SUCCESS']);
    assert.deepEqual(after.health, before.health);
    assert.equal(mock.posts.length, posts);
  });

  await t.test('Owner observations expire, order by observed time, and retain workload and revision provenance', async () => {
    const stale = observation(originalRevision, 'TERMINAL_COMPLETED', 200, { observedAt: iso(-86401) });
    await submit(id, stale);
    const expired = (await detail(id)).health;
    assert.deepEqual([expired.state, expired.freshness], ['UNKNOWN', 'STALE']);
    assert.equal(isFresh('2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z'), false);
    assert.equal(isFresh('2026-01-01T00:00:00.000Z', '2026-01-01T23:59:59.999Z'), true);
    const success = observation(originalRevision, 'TERMINAL_COMPLETED', 200, { publicModel: pack.offer.modelName });
    await submit(id, success);
    await submit(id, observation(originalRevision, 'UPSTREAM_FAILED', 403, { observedAt: iso(-3600) }));
    const { health, operations } = await detail(id);
    assert.equal(health.state, 'HEALTHY');
    assert.equal(health.provenance, 'OWNER_REPORTED');
    assert.equal(health.providerVerified, false);
    assert.deepEqual(health.scope, { kind: 'OBSERVED_WORKLOAD', publicModel: pack.offer.modelName });
    assert.equal(operations.evidence.caseId, success.caseId);
    const alias = await h.source(pack.offer, 'SH_HEALTH');
    const allocation = await admin('GET', '/orders/' + pack.order.orderId + '/allocation');
    assert.equal(alias.allowanceId, allocation.allowanceId);
    assert.equal((await detail(alias.id)).health.state, 'UNKNOWN');
    await submit(alias.id, observation(originalRevision), 409);
  });

  await t.test('ACK, confirm, stale fault, reconfirm and resolve preserve separate evidence', async () => {
    const source = await newSource('Access review lifecycle');
    const credentialRevisionId = await revision(source);
    const access = observation(credentialRevisionId, 'UPSTREAM_FAILED', 403, { observedAt: iso(-600) });
    await submit(source, access);
    const accessKey = indicator(await detail(source), 'ACCESS_REVIEW').reviewKey;
    const acknowledgement = ack(accessKey);
    await submit(source, acknowledgement);
    assert.equal(indicator(await detail(source), 'ACCESS_REVIEW').needsReview, false);
    assert.equal((await detail(source)).health.state, 'DEGRADED');
    await submit(source, ack(accessKey), 409);
    const confirmation = decision('CONFIRM_ACCESS_FAULT', accessKey, 'SCOPE_REVOKED',
      { credentialRevisionId, caseId: access.caseId, observedAt: iso(-590) });
    await submit(source, confirmation, 409);
    confirmation.caseId = randomUUID();
    await submit(source, confirmation);
    const confirmed = await detail(source);
    assert.equal(confirmed.health.state, 'CONFIRMED_FAULT');
    assert.equal(confirmed.health.providerVerified, false);
    const originalKey = indicator(confirmed, 'CONFIRMED_ACCESS_FAULT').reviewKey;
    await submit(source, ack(originalKey), 409);
    await submit(source, observation(credentialRevisionId));
    assert.equal((await detail(source)).health.state, 'CONFIRMED_FAULT');
    const clock = service.clock;
    service.clock = async () => new Date(Date.parse(confirmation.observedAt) + 86400000).toISOString();
    try {
      const stale = await detail(source);
      assert.deepEqual([stale.health.state, stale.health.freshness], ['UNKNOWN', 'STALE']);
      assert.equal(indicator(stale, 'CONFIRMED_ACCESS_FAULT').reviewKey, originalKey);
    } finally { service.clock = clock; }
    const reconfirmed = decision('CONFIRM_ACCESS_FAULT', originalKey, 'SCOPE_REVOKED',
      { credentialRevisionId, caseId: randomUUID(), observedAt: iso(-50) });
    await submit(source, reconfirmed);
    const refreshed = indicator(await detail(source), 'CONFIRMED_ACCESS_FAULT');
    assert.notEqual(refreshed.reviewKey, originalKey);
    const resolve = key => decision('RESOLVE_ACCESS_FAULT', key, 'ACCESS_RESTORED', { credentialRevisionId, caseId: randomUUID() });
    await submit(source, resolve(originalKey), 409);
    const resolution = await submit(source, resolve(refreshed.reviewKey));
    const view = await detail(source);
    assert.equal(view.health.state, 'UNKNOWN');
    assert.equal(view.operations.latestDecision.id, resolution.auditId);
    await submit(source, observation(credentialRevisionId, 'UPSTREAM_FAILED', 401, { observedAt: iso(-30) }));
    assert.equal((await detail(source)).health.state, 'UNKNOWN');
    const newTime = await sql("SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS result");
    // DB-derived time after resolution, valid and distinct from superseded evidence.
    await submit(source, observation(credentialRevisionId, 'TERMINAL_COMPLETED', 200, { observedAt: newTime }));
    assert.equal((await detail(source)).health.state, 'HEALTHY');
  });

  await t.test('audit takes actor from session, canonicalizes replay and rejects conflicting payloads', async () => {
    const source = await newSource('Audit review');
    const command = observation(await revision(source));
    const first = await submit(source, command);
    assert.deepEqual(await submit(source, { ...command, operationId: command.operationId.toUpperCase(),
      caseId: command.caseId.toUpperCase(), observedAt: command.observedAt.replace('Z', '+00:00'), publicModel: null }), first);
    await submit(source, { ...command, observedAt: iso(-60) }, 409);
    await submit(source, { ...command, operationId: randomUUID() }, 409);
    for (const extra of [{ upstreamHttpStatus: '200' }, { upstreamHttpStatus: 429 }, { adminId: randomUUID() }, { headers: {} },
      { publicModel: 'unregistered-model' }, { rawBody: 'fixture' }, { observedAt: iso(60) }]) {
      await submit(source, { ...command, operationId: randomUUID(), caseId: randomUUID(), ...extra }, 400);
    }
    const rows = (await audits(source)).data.filter(row => row.action.startsWith('source.health.'));
    const actor = await sql("SELECT id AS result FROM admin_users WHERE login='shop-acceptance@example.test'");
    assert.deepEqual(rows.map(row => [row.id, row.admin_id, row.action]), [[first.auditId, actor, 'source.health.observe']]);
    await submit(randomUUID(), command, 404);
  });

  const lockWait = text => waitFor(() => sql(`SELECT pid AS result FROM pg_stat_activity
    WHERE usename='source_admin' AND wait_event_type='Lock' AND query LIKE $1`, [text]), 'Admin advisory lock wait');

  await t.test('competing decisions and credential/disable locks serialize before reading the basis', async () => {
    const source = await newSource('Concurrent review');
    const firstRevision = await revision(source);
    const warning = observation(firstRevision, 'UPSTREAM_FAILED', 401);
    const saved = await submit(source, warning);
    const { reviewKey } = indicator(await detail(source), 'ACCESS_REVIEW');
    const command = ack(reviewKey);
    const identical = await Promise.all([submit(source, command), submit(source, command)]);
    assert.deepEqual(identical[0], identical[1]);
    const confirmations = [1, 2].map(() => decision('CONFIRM_ACCESS_FAULT', reviewKey, 'CREDENTIAL_REVOKED',
      { credentialRevisionId: firstRevision, caseId: randomUUID(), observedAt: iso(-1) }));
    // Assert both statuses directly so either concurrent request may win.
    const token = (await h.json(ordinaryUrl, 'POST', '/admin/auth/login', null,
      { login: 'shop-acceptance@example.test', password: 'Synthetic-shop-acceptance-password' }, 201)).token;
    const endpoint = '/admin/sources/' + source + '/health/reviews';
    const competing = await Promise.all(confirmations.map(body => h.request(ordinaryUrl, 'POST', endpoint, token, body)));
    assert.deepEqual(competing.map(result => result.status).sort(), [200, 409]);
    await Promise.all(competing.map(result => result.json()));
    const c = await owner.connect();
    try {
      await c.query('BEGIN');
      await c.query("UPDATE sources SET nonce=decode(repeat('1a',12),'hex') WHERE id=$1", [source]);
      const obsolete = submit(source, observation(firstRevision), 409);
      await lockWait('SELECT pg_advisory_xact_lock_shared%');
      await c.query('COMMIT');
      await obsolete;
      assert.notEqual(await revision(source), firstRevision);
      assert.equal((await detail(source)).health.state, 'UNKNOWN');
      assert.deepEqual(await submit(source, warning), saved);
      assert.equal((await detail(source)).health.state, 'UNKNOWN');
      const nextRevision = await revision(source);
      await c.query('BEGIN');
      await c.query('SELECT public.source_disable($1)', [source]);
      const current = submit(source, observation(nextRevision));
      await lockWait('SELECT pg_advisory_xact_lock_shared%');
      await c.query('COMMIT');
      await current;
      const view = await detail(source);
      assert.equal(view.status, 'DISABLED');
      assert.equal(view.health.state, 'HEALTHY');
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });

  await t.test('expiry basis is refreshed after a lock wait and failed audit inserts roll back', async () => {
    const source = await newSource('Expiring during review', iso(20));
    const c = await owner.connect();
    try {
      await c.query('UPDATE sources SET expires_at=clock_timestamp()+interval \'3 seconds\' WHERE id=$1', [source]);
      const oldKey = indicator(await detail(source), 'SOURCE_EXPIRING_SOON').reviewKey;
      const acknowledged = ack(oldKey);
      const first = await submit(source, acknowledged);
      await c.query('BEGIN');
      await c.query('SELECT pg_advisory_xact_lock(156,hashtext($1))', [source]);
      const waiting = submit(source, ack(oldKey), 409);
      await lockWait('SELECT pg_advisory_xact_lock($1%');
      await c.query('SELECT pg_sleep(greatest(0,extract(epoch FROM expires_at-clock_timestamp()))+0.01) FROM sources WHERE id=$1', [source]);
      await c.query('COMMIT');
      await waiting;
      const expiry = indicator(await detail(source), 'SOURCE_EXPIRED');
      assert.notEqual(expiry.reviewKey, oldKey);
      assert.deepEqual(await submit(source, acknowledged), first);
      assert.equal(expiry.needsReview, true);
      const fail = ack(expiry.reviewKey);
      await owner.query(`CREATE FUNCTION reject_source_operations_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.action='source.health.acknowledge' THEN RAISE EXCEPTION 'synthetic audit failure' USING ERRCODE='23514'; END IF; RETURN NEW;
        END $$; CREATE TRIGGER reject_source_operations_audit BEFORE INSERT ON admin_audit_logs
        FOR EACH ROW EXECUTE FUNCTION reject_source_operations_audit()`);
      try {
        await submit(source, fail, 409);
        assert.equal(indicator(await detail(source), 'SOURCE_EXPIRED').needsReview, true);
        assert.equal((await audits(source)).data.filter(row => row.action.startsWith('source.health.')).length, 1);
      } finally {
        await owner.query('DROP TRIGGER reject_source_operations_audit ON admin_audit_logs; DROP FUNCTION reject_source_operations_audit()');
      }
      await submit(source, fail);
      assert.equal(indicator(await detail(source), 'SOURCE_EXPIRED').needsReview, false);
    } finally { await c.query('ROLLBACK'); c.release(); }
  });

  await t.test('restricted Admin and runtime privileges preserve evidence and exclude credentials', async () => {
    const pool = new Pool({ connectionString: h.connectUrl('source_admin') });
    const runtime = new Pool({ connectionString: h.connectUrl('gateway_runtime') });
    try {
      for (const query of ['SELECT credential FROM sources', 'SELECT * FROM source_readiness',
        'SELECT * FROM subscription_execution_outcomes', 'UPDATE admin_audit_logs SET metadata=DEFAULT WHERE false',
        'DELETE FROM admin_audit_logs WHERE false', 'UPDATE sources SET status=\'DISABLED\' WHERE false']) {
        await assert.rejects(pool.query(query), { code: '42501' });
      }
      await assert.rejects(runtime.query('SELECT * FROM admin_audit_logs'), { code: '42501' });
      await assert.rejects(runtime.query('SELECT observed_outcome FROM subscription_execution_usage'), { code: '42501' });
    } finally { await pool.end(); await runtime.end(); }
    await h.json(ordinaryUrl, 'GET', '/admin/sources/' + id, null, undefined, 401);
    await h.json(ordinaryUrl, 'POST', '/admin/sources/' + id + '/health/reviews', pack.key, {}, 401);
    const view = await detail(id);
    for (const field of ['credential', 'nonce', 'auth_tag', 'fingerprint', 'key_version', 'accessToken', 'input_tokens']) {
      assert.ok(!Object.hasOwn(view, field));
      assert.ok(!view.operations.diagnostics.some(row => Object.hasOwn(row, field)));
    }
  });

  await t.test('multi-source filtering crosses a bounded batch and detail limits history', async () => {
    const target = await newSource('Batch review target', iso(600));
    const group = await owner.query(`INSERT INTO sources(id,name,provider,base_url,source_type,supported_models,status,credential,
      nonce,auth_tag,key_version,fingerprint,created_at)
      SELECT gen_random_uuid(),'Batch review idle','fixture',s.base_url,s.source_type,s.supported_models,'ACTIVE',
        s.credential,s.nonce,s.auth_tag,s.key_version,encode(sha256(convert_to(s.id::text||i::text,'UTF8')),'hex'),
        statement_timestamp()+i*interval '1 microsecond'
      FROM sources s CROSS JOIN generate_series(1,105) i WHERE s.id=$1 RETURNING id`, [target]);
    assert.equal(group.rowCount, 105);
    const batches = [];
    const batch = service.batch;
    service.batch = async function (...args) {
      const rows = await batch.apply(this, args);
      batches.push({ size: rows.length, asOf: args[2] });
      return rows;
    };
    let first;
    try {
      first = await list('?name=Batch%20review&provider=fixture&needsReview=true&limit=1');
    } finally { service.batch = batch; }
    assert.deepEqual(first.data.map(row => row.id), [target]);
    assert.deepEqual(batches.map(entry => entry.size), [100, 6]);
    assert.ok(batches.every(entry => entry.asOf === first.data[0].expiry.asOf));
    assert.equal((await list('?name=Batch%20review&needsReview=false&offset=104&limit=2')).data.length, 1);
    assert.equal((await list('?name=Batch%20review&needsReview=true&offset=1')).data.length, 0);
    assert.ok(first.data.every(row => !Object.hasOwn(row.operations, 'diagnostics')));
    assert.equal((await detail(id)).operations.diagnostics.length, 5);
    const reviewCounts = await sql(`SELECT count(*)::integer AS result FROM admin_audit_logs WHERE target_id=$1 AND action LIKE 'source.health.%'`, [target]);
    assert.equal(reviewCounts, 0);
  });

  await t.test('health and review preserve commerce, customer Usage, financial state and maintenance', async () => {
    const tables = ['sources','source_readiness','source_assignments','source_allowance_units','commerce_orders',
      'commerce_order_events','commerce_payment_facts','commerce_fulfillments','entitlements','api_keys','api_requests','credit_ledger',
      'credit_reservations','request_billing','billing_evidence'];
    const snapshot = () => sql(`SELECT jsonb_build_array(${tables.map(table =>
      `(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)), '[]') FROM public.${table} x)`).join(',')}) AS result`);
    const before = await snapshot(), stock = await h.stock(pack.offer.plans[0]), posts = mock.posts.length;
    for (const [reason, status, signal] of [['UPSTREAM_FAILED', 429, 'UPSTREAM_RATE_LIMIT'],
      ['DEADLINE_EXCEEDED', null, 'TIMEOUT'], ['UPSTREAM_FAILED', 503, 'UPSTREAM_SERVICE_ERROR']]) {
      await submit(id, observation(originalRevision, reason, status, { observedAt: iso(-1) }));
      const view = await detail(id);
      assert.deepEqual([view.health.state, view.health.signal], ['DEGRADED', signal]);
      const current = indicator(view, 'TRANSIENT_REVIEW');
      await submit(id, decision('CONFIRM_ACCESS_FAULT', current.reviewKey, 'SCOPE_REVOKED',
        { credentialRevisionId: originalRevision, caseId: randomUUID(), observedAt: iso(-1) }), 409);
      await submit(id, ack(current.reviewKey));
    }
    const isolatedUsage = await h.customerUsage(pack.key);
    assert.ok(isolatedUsage.data.every(row => row.api_key_id === pack.fulfillment.keyId));
    assert.ok(isolatedUsage.data.some(row => row.total_tokens === '0'));
    assert.ok(isolatedUsage.data.some(row => row.total_tokens === null));
    for (const [method, path, body] of [['GET', '/v1/models', undefined],
      ['POST', '/v1/responses', { model: pack.offer.modelName, input: 'maintenance' }]]) {
      await h.json(ordinaryUrl, method, path, pack.key, body, 503);
      await h.json(ordinaryUrl, method, path, null, body, 401);
    }
    await admin('POST', '/customers/' + pack.order.customerId + '/sources/' + pack.fulfillment.assignmentId + '/replace', {}, 503);
    assert.deepEqual(await snapshot(), before);
    assert.equal(await h.stock(pack.offer.plans[0]), stock);
    assert.equal(mock.posts.length, posts);
  });
});
