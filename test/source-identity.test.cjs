const assert=require('node:assert/strict');
const {test}=require('node:test');
const {createServer}=require('node:http');
const {randomUUID,randomBytes,createHash}=require('node:crypto');
const {readFile}=require('node:fs/promises');
const {Pool}=require('pg');
const {database}=require('./helpers.cjs');
const {historicalSource}=require('./historical-source-fixture.cjs');

const kinds=['IDENTITY','INDEPENDENCE','PRODUCT_TIER','MODEL_MAPPINGS','AGENT_CAPABILITY',
  'ALLOWANCE_RESET','SOURCE_VALIDITY','COMMERCIAL_AUTHORIZATION'];
const at=seconds=>new Date(Date.now()+seconds*1000).toISOString();
const reviewBody={verdict:'APPROVED',reason:'REVIEWED'};
const financial=['source_assignments','entitlements','credit_ledger','credit_reservations',
  'api_requests','request_billing','billing_evidence','billing_resolutions'];

test('controlled Source identity and compatibility through actual Admin and restricted PostgreSQL',async t=>{
  let posts=0,app,db;
  const roles=[];
  const mock=createServer((req,res)=>{if(req.method==='POST')posts++;res.end('{}');});
  await new Promise(resolve=>mock.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{
    try { await app?.close(); }
    finally {
      try { await Promise.all(roles.map(role=>role.end()));await db?.close(); }
      finally { mock.closeAllConnections();await new Promise(resolve=>mock.close(resolve)); }
    }
  });
  const endpoint='http://127.0.0.1:'+mock.address().port+'/v1';
  const alternate=endpoint+'/intermediary';
  Object.assign(process.env,{NODE_ENV:'test',UPSTREAM_BASE_URL:endpoint,UPSTREAM_API_KEY:'synthetic-provider-local',
    API_KEY_HASH_SECRET:'synthetic-identity-key-of-sufficient-length',ALLOWED_MODELS:'upstream-a,upstream-b',
    RATE_LIMIT_RPM:'10000',ADMIN_LOGIN_LIMIT:'100'});
  db=await database({provisionRuntime:false});
  const pool=db.pool;
  process.env.SOURCE_INTERNAL_ENDPOINTS=JSON.stringify([endpoint,alternate].map(baseUrl=>({baseUrl,addresses:['127.0.0.1']})));
  const {bootstrapAdmin}=await import('../dist/admin/auth.js');
  const login='identity@example.test',adminSecret='Synthetic-identity-password';
  const actor=(await bootstrapAdmin(pool,login,adminSecret)).id;
  const rolePassword=randomBytes(24).toString('hex');
  for(const role of ['source_admin','gateway_runtime','identity_public'])
    await pool.query(`CREATE ROLE ${role} LOGIN NOINHERIT PASSWORD '${rolePassword}'`);
  for(const script of ['least-privilege.sql','source-admin-privileges.sql'])
    await pool.query(await readFile('deploy/'+script,'utf8'));
  const url=role=>{const value=new URL(db.url);value.username=role;value.password=rolePassword;return value.href;};
  process.env.ADMIN_DATABASE_URL=url('source_admin');
  process.env.DATABASE_URL=url('gateway_runtime');
  for(const role of ['source_admin','gateway_runtime','identity_public']) roles.push(new Pool({connectionString:url(role)}));
  const [admin,gateway,unprivileged]=roles;

  const id=async(sql,params=[])=>(await pool.query(sql,params)).rows[0].id;
  const category=await id("INSERT INTO categories(code,name) VALUES('IDENTITY','Synthetic category') RETURNING id");
  const product=await id("SELECT subscription_create_product($1,'IDENTITY','Synthetic product',NULL,'ACTIVE') AS id",[category]);
  const wrongProduct=await id("SELECT subscription_create_product($1,'OTHER','Other product',NULL,'ACTIVE') AS id",[category]);
  const requirements={requiredCapabilities:['agent.tools'],usageAllowanceRef:'fixture.allowance.v1',resetPolicyRef:'fixture.reset.v1'};
  const tier=await id("SELECT subscription_create_tier($1,'STANDARD','Standard',NULL,$2) AS id",[product,requirements]);
  const otherTier=await id("SELECT subscription_create_tier($1,'STANDARD','Standard',NULL,$2) AS id",[wrongProduct,requirements]);
  const right=(productId,name)=>id("INSERT INTO product_models(product_id,public_model_id,protocol) VALUES($1,$2,'OPENAI_RESPONSES') RETURNING id",[productId,name]);
  const models=await Promise.all([right(product,'fixture-a'),right(product,'fixture-b')]);
  const otherModel=await right(wrongProduct,'fixture-other');
  const plan=(productId,tierId,code,seconds)=>id('SELECT subscription_create_plan($1,$2,$3,$3,$4) AS id',[productId,tierId,code,seconds]);
  const publish=(planId,tierId,seconds,rights)=>id("SELECT subscription_publish_plan($1,$2,$3,100,'XTR',$4) AS id",[planId,tierId,seconds,rights]);
  const shortPlan=await plan(product,tier,'SHORT',120),longPlan=await plan(product,tier,'LONG',300);
  const short=await publish(shortPlan,tier,120,models),long=await publish(longPlan,tier,300,models);
  const other=await publish(await plan(wrongProduct,otherTier,'OTHER',120),otherTier,120,[otherModel]);
  const customer=await id("INSERT INTO clients(id,name) VALUES($1,'Synthetic customer') RETURNING id",[randomUUID()]);
  const secondCustomer=await id("INSERT INTO clients(id,name) VALUES($1,'Second synthetic customer') RETURNING id",[randomUUID()]);
  const {ApiKeysRepository}=await import('../dist/api-keys/api-keys.module.js');
  const {ConfigService}=await import('@nestjs/config');
  const apiKey=(await new ApiKeysRepository({pool},new ConfigService(process.env)).create(pool,customer)).raw;

  await pool.query("INSERT INTO source_provider_policies VALUES ('fixture','shared','ORGANIZATION',3600,0,true,true)");
  await pool.query("INSERT INTO source_adapter_policies VALUES ('fixture','shared','direct',1,$1,true),('fixture','shared','intermediary',2,$2,true)",[endpoint,alternate]);
  const {createApp}=await import('../dist/application.js');
  app=await createApp();await app.listen(0,'127.0.0.1');
  const base=await app.getUrl();
  let token;
  async function http(method,path,body,status=200,key=token) {
    const response=await fetch(base+path,{method,headers:{...(key?{Authorization:'Bearer '+key}:{}),
      ...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});
    const result=await response.json();
    assert.equal(response.status,status,`${method} ${path}: ${JSON.stringify(result)}`);
    return result;
  }
  token=(await http('POST','/admin/auth/login',{login,password:adminSecret},201,null)).token;
  assert.ok(token);
  const sources='/admin/sources';
  const input=(name,overrides={})=>({name,provider:'mock',baseUrl:endpoint,sourceType:'MANUAL',models:['upstream-a','upstream-b'],
    apiKey:'synthetic-src-'+name,expiresAt:at(5000),...overrides});
  const create=(name,overrides)=>http('POST',sources,input(name,overrides),201);
  const identity=(resource,overrides={})=>({provider:'fixture',realm:'shared',scopeType:'ORGANIZATION',
    accountExternalId:'Account-A',resourceExternalId:resource,adapter:'direct',adapterVersion:1,...overrides});
  const associate=(source,resource,overrides,status=200)=>http('POST',`${sources}/${source}/identity`,identity(resource,overrides),status);
  const path=(source,profile)=>`${sources}/${source}/profiles/${profile}`;
  const profileBody=(overrides={})=>({productId:product,planVersionIds:[short,long],capabilities:['agent.tools'],
    usageAllowanceRef:requirements.usageAllowanceRef,resetPolicyRef:requirements.resetPolicyRef,validUntil:at(4600),
    mappings:models.map((productModelId,index)=>({productModelId,upstreamModelId:['upstream-a','upstream-b'][index],protocol:'OPENAI_RESPONSES'})),
    ...overrides});
  const declare=async(source,overrides)=> (await http('POST',`${sources}/${source}/profiles`,profileBody(overrides),201)).id;
  const evidence=(source,profile,kind,overrides={},status=201)=>http('POST',path(source,profile)+'/evidence',{
    kind,method:'SYNTHETIC_FIXTURE',digest:createHash('sha256').update('synthetic-fixture:'+kind).digest('hex'),
    observedAt:at(-3),validUntil:at(1700),...overrides},status);
  const addEvidence=async(source,profile,categories=kinds,overrides={})=>{
    for(const kind of categories) await evidence(source,profile,kind,overrides);
  };
  const review=(source,profile,body=reviewBody,status=200)=>http('POST',path(source,profile)+'/review',body,status);
  const verify=async(source,overrides)=>{
    const profile=await declare(source,overrides);
    await addEvidence(source,profile);await review(source,profile);
    return profile;
  };
  const preview=(source,version=short)=>http('GET',`${sources}/${source}/compatibility/${version}`);
  const history=(source,suffix='')=>http('GET',`${sources}/${source}/profiles${suffix}`);
  const rows=async tables=>Object.fromEntries(await Promise.all(tables.map(async table=>[table,
    (await pool.query('SELECT to_jsonb(t) row FROM '+table+' t ORDER BY to_jsonb(t)::text')).rows])));
  const denyAudit=async(action,run)=>{
    await pool.query(`CREATE FUNCTION test_deny_identity_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.action='${action}' THEN RAISE EXCEPTION 'Synthetic Audit failure';END IF;RETURN NEW;END $$;
      CREATE TRIGGER test_deny_identity_audit BEFORE INSERT ON admin_audit_logs FOR EACH ROW EXECUTE FUNCTION test_deny_identity_audit()`);
    try {await run();}
    finally {await pool.query('DROP TRIGGER test_deny_identity_audit ON admin_audit_logs; DROP FUNCTION test_deny_identity_audit()');}
  };
  async function race(operations,beforeCommit=async()=>{}) {
    const blocker=await pool.connect(),pending=[];
    let waitingFor=blocker.processID;
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT pg_advisory_xact_lock(725190133)');
      for(const [pattern,run] of operations) {
        const work=run();pending.push(work);work.catch(()=>{});
        const deadline=Date.now()+6000;
        let pid;
        while(!pid && Date.now()<deadline) {
          pid=(await pool.query(`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
            AND query LIKE $1 AND wait_event='advisory' AND $2::integer=ANY(pg_blocking_pids(pid))`,[pattern,waitingFor])).rows[0]?.pid;
          if(!pid) await new Promise(resolve=>setTimeout(resolve,15));
        }
        assert.ok(pid,'expected a real advisory wait: '+pattern);
        waitingFor=pid;
      }
      await beforeCommit();
      await blocker.query('COMMIT');
      return await Promise.all(pending);
    } finally {
      await blocker.query('ROLLBACK');blocker.release();await Promise.allSettled(pending);
    }
  }

  let first,alias,independent,full;
  await t.test('safe encrypted import, authorization, policy and Audit rollback',async()=>{
    const before=await rows(financial);
    for(const key of [null,'invalid-admin',apiKey]) await http('POST',sources,input('denied'),401,key);
    await http('POST',sources,input('bad-endpoint',{baseUrl:'https://unapproved.example.test/v1'}),400);
    await http('POST',sources,input('past',{expiresAt:at(-10)}),400);
    await http('POST',`/admin/customers/${customer}/sources/import-and-assign`,input('legacy'),503);
    const snapshots=['sources','source_readiness','source_credential_revisions','admin_audit_logs'];
    const beforeRollback=await rows(snapshots);
    await denyAudit('source.import',()=>http('POST',sources,input('audit-failure'),503));
    assert.deepEqual(await rows(snapshots),beforeRollback);
    const imported=await create('first',{provider:undefined,sourceType:undefined});
    first=imported.id;
    assert.equal(imported.provider,'UNKNOWN');
    assert.equal(imported.sourceType,'MANUAL');
    assert.equal(imported.verificationStatus,'IDENTITY_UNRESOLVED');
    assert.equal(imported.preliminaryPublicInventoryEligible,false);
    assert.equal((await preview(first)).preliminaryCandidate,false);
    assert.ok((await preview(first)).operationalReasons.includes('IDENTITY_UNRESOLVED'));
    const binding=(await history(first)).identity;
    assert.equal(binding.reviewRequired,true);
    assert.equal(binding.accountId,null);
    assert.equal(binding.allowanceId,null);
    const stored=(await pool.query('SELECT * FROM sources WHERE id=$1',[first])).rows[0];
    const {SourceCredentials}=await import('../dist/sources/credentials.js');
    assert.notEqual(stored.credential.toString(),input('first').apiKey);
    assert.equal(new SourceCredentials().decrypt(stored),input('first').apiKey);
    const response=await http('POST',sources,input('duplicate',{apiKey:input('first').apiKey,baseUrl:alternate}),409);
    assert.doesNotMatch(JSON.stringify(response),/synthetic-src|fingerprint|nonce|crypto/);
    const audit=(await pool.query("SELECT metadata FROM admin_audit_logs WHERE action='source.import'")).rows;
    assert.deepEqual(audit,[{metadata:{}}]);
    assert.deepEqual(await rows(financial),before);
    assert.equal(posts,0);
  });

  await t.test('concurrent canonical quota registration shares one unit across accounts, credentials and adapters',async()=>{
    alias=(await create('alias',{baseUrl:alternate,sourceType:'EXTERNAL_PURCHASED'})).id;
    independent=(await create('independent')).id;
    const [a,b]=await race([
      ['SELECT public.source_associate_identity%',()=>associate(first,'Org-MixedCase')],
      ['SELECT public.source_associate_identity%',()=>associate(alias,'Org-MixedCase',{accountExternalId:'Account-B',adapter:'intermediary',adapterVersion:2})]
    ]);
    assert.equal(a.allowanceId,b.allowanceId);assert.notEqual(a.accountId,b.accountId);
    const unrelated=await associate(independent,'Org-mixedcase');
    assert.notEqual(unrelated.allowanceId,a.allowanceId);assert.equal(unrelated.accountId,a.accountId);
    assert.equal((await associate(first,'Org-MixedCase')).outcome,'EXISTING');
    assert.equal((await pool.query('SELECT id FROM source_allowance_units')).rowCount,2);
    const unbound=(await create('unknown')).id;
    await associate(unbound,'Org-MixedCase',{scopeType:'PROJECT'},409);
    await associate(unbound,'Org-MixedCase',{provider:'nonexistent'},409);
    await associate(unbound,'Org-MixedCase',{adapter:'unknown'},409);
    await associate(unbound,'Org-MixedCase',{duration:300},400);
    await associate(unbound,'Org-MixedCase',{resetAt:at(300)},400);
    await associate(unbound,'Org-MixedCase',{product:'different'},400);
    assert.equal((await pool.query('SELECT id FROM source_allowance_units')).rowCount,2);
  });

  await t.test('separate declarations, scoped evidence, atomic review and immutable history',async()=>{
    full=await declare(first);
    assert.ok((await preview(first)).capabilityReasons.includes('PROFILE_UNVERIFIED'));
    await evidence(alias,full,'IDENTITY',{},404);
    await evidence(first,full,'IDENTITY',{rawResponse:{accessToken:'synthetic-forbidden'}},400);
    await evidence(first,full,'IDENTITY',{digest:'https://evidence.invalid'},400);
    await evidence(first,full,'IDENTITY',{observedAt:at(100)},400);
    await evidence(first,full,'IDENTITY',{validUntil:at(-100)},400);
    await evidence(first,full,'IDENTITY',{validUntil:at(4100)},400);
    await evidence(first,full,'IDENTITY',{method:'OWNER_REVIEW'},400);
    await addEvidence(first,full,kinds.filter(kind=>kind!=='COMMERCIAL_AUTHORIZATION'));
    await review(first,full,reviewBody,409);
    assert.ok((await preview(first)).operationalReasons.includes('COMMERCIAL_AUTHORIZATION_MISSING_OR_STALE'));
    await evidence(first,full,'COMMERCIAL_AUTHORIZATION');
    const snapshots=['source_profile_reviews','admin_audit_logs'];
    const before=await rows(snapshots);
    await denyAudit('source.profile.review',()=>review(first,full,reviewBody,503));
    assert.deepEqual(await rows(snapshots),before);
    await review(first,full);
    await assert.rejects(pool.query('UPDATE source_capability_profiles SET capabilities=capabilities WHERE id=$1',[full]),{code:'23514'});
    await assert.rejects(pool.query('DELETE FROM source_profile_models WHERE profile_id=$1',[full]),{code:'23514'});
    await assert.rejects(pool.query("INSERT INTO source_profile_models VALUES($1,$2,'extra','OPENAI_RESPONSES')",[full,otherModel]),{code:'23514'});
    const current=await history(first,'?limit=1&offset=0'),record=current.data[0];
    assert.equal(current.identity.identityDeclaredBy,actor);
    assert.equal(record.declaredBy,actor);
    assert.equal(record.evidence.length,8);
    assert.ok(record.evidence.every(e=>e.submitted_by===actor && !Object.hasOwn(e,'digest')));
    assert.equal(record.reviews[0].verified_by,actor);
    assert.ok(record.evidence.every(e=>Date.parse(e.observed_at)<=Date.parse(record.reviews[0].verified_at) &&
      Date.parse(record.reviews[0].verified_at)<Date.parse(e.valid_until)));
    assert.doesNotMatch(JSON.stringify(current),/synthetic-src|fingerprint|nonce|auth_tag|key_version/);
    const positive=await preview(first);
    assert.equal(positive.capabilityCompatible,true);
    assert.equal(positive.preliminaryCandidate,true);
    assert.equal(positive.preliminaryPublicInventoryEligible,false);
    assert.deepEqual(positive.inventoryReasons,['SYNTHETIC_ONLY']);
    assert.equal((await preview(first,long)).allowanceId,positive.allowanceId);
    assert.equal((await preview(first,long)).preliminaryCandidate,true);
    const incompatible=await preview(first,other);
    assert.ok(incompatible.capabilityReasons.includes('PRODUCT_MISMATCH'));
    assert.ok(incompatible.capabilityReasons.includes('PLAN_VERSION_NOT_ATTESTED'));
    await http('GET',`${sources}/${first}/compatibility/${short}?time=2026-01-01`,undefined,400);
    await http('POST',`${sources}/${first}/profiles`,profileBody({verified:true}),400);
  });

  await t.test('mapping, agent, allowance and approved Plan Version are each mandatory',async()=>{
    const incomplete=await declare(alias,{planVersionIds:[short],mappings:profileBody().mappings.slice(0,1),
      capabilities:[],resetPolicyRef:'different.reset'});
    await addEvidence(alias,incomplete);await review(alias,incomplete);
    const result=await preview(alias);
    assert.deepEqual(result.capabilityReasons,['REQUIRED_CAPABILITY_MISSING','ALLOWANCE_RESET_MISMATCH','MODEL_MAPPING_MISSING']);
    assert.equal((await preview(alias,long)).preliminaryCandidate,false);
    const old=await history(alias);
    assert.equal(old.identity.currentProfileId,incomplete);
    const updated=await declare(alias);
    assert.notEqual(updated,incomplete);
    assert.ok((await preview(alias)).capabilityReasons.includes('PROFILE_UNVERIFIED'));
    await review(alias,updated,{verdict:'REJECTED',reason:'INCORRECT_DECLARATION'});
    assert.ok((await preview(alias)).capabilityReasons.includes('PROFILE_REJECTED'));
    assert.equal((await history(alias)).data.length,2);
  });

  await t.test('clock, validity, safety and endpoint policy are re-evaluated without writes',async()=>{
    await verify(alias,{validUntil:at(1150)});
    await verify(independent,{validUntil:at(830)});
    let result=await preview(independent);
    assert.equal(result.preliminaryCandidate,true);
    assert.equal(Date.parse(result.requiredValidUntil)-Date.parse(result.evaluatedAt),(120+600)*1000);
    assert.ok((await preview(independent,long)).operationalReasons.includes('VALIDITY_INSUFFICIENT'));
    await pool.query("UPDATE source_provider_policies SET safety_margin_seconds=180 WHERE provider='fixture'");
    result=await preview(independent);
    assert.equal(result.safetyMarginSeconds,180);
    assert.ok(result.operationalReasons.includes('VALIDITY_INSUFFICIENT'));
    await pool.query("UPDATE source_provider_policies SET safety_margin_seconds=NULL WHERE provider='fixture'");
    assert.ok((await preview(first)).operationalReasons.includes('TRUST_POLICY_MISSING'));
    await pool.query("UPDATE source_provider_policies SET safety_margin_seconds=0 WHERE provider='fixture'");
    const unknown=(await create('unknown-validity',{expiresAt:undefined})).id;
    await associate(unknown,'Unknown-Validity');await verify(unknown);
    assert.ok((await preview(unknown)).operationalReasons.includes('VALIDITY_UNKNOWN'));
    const {evaluateSourceCompatibility,orderCompatibleSources}=await import('../dist/sources/compatibility.js');
    const c=await admin.connect();
    try {
      await c.query('BEGIN');
      const removed=await evaluateSourceCompatibility(c,first,short,[]);
      assert.ok(removed.operationalReasons.includes('ENDPOINT_NOT_APPROVED'));
      const options=[];
      for(const source of [first,alias,independent,unknown])
        options.push(await evaluateSourceCompatibility(c,source,short,[endpoint,alternate]));
      assert.deepEqual(orderCompatibleSources(options),[]);
      const ordered=orderCompatibleSources(options,'SYNTHETIC_FIXTURE');
      assert.deepEqual(ordered.map(r=>r.sourceId),[independent,first,alias]);
      assert.deepEqual(orderCompatibleSources(options.slice().reverse(),'SYNTHETIC_FIXTURE'),ordered);
      assert.equal(ordered[1].allowanceId,ordered[2].allowanceId);
      const stable=['stable-c','stable-b','stable-a'].map((sourceId,index)=>({...ordered[0],sourceId,inventoryPriority:index===0 ? 100 : 10}));
      assert.deepEqual(orderCompatibleSources(stable,'SYNTHETIC_FIXTURE').map(r=>r.sourceId),['stable-a','stable-b','stable-c']);
      await c.query('COMMIT');
    } finally {await c.query('ROLLBACK');c.release();}
    const snapshots=['source_readiness','source_capability_profiles','source_profile_reviews','admin_audit_logs',...financial];
    const before=await rows(snapshots);
    await preview(first);await preview(alias);
    assert.deepEqual(await rows(snapshots),before);
    await pool.query("UPDATE product_models SET status='DISABLED' WHERE id=$1",[models[1]]);
    result=await preview(first);
    assert.equal(result.capabilityCompatible,true);assert.equal(result.newSaleCatalogEligible,false);
    await pool.query("UPDATE product_models SET status='ACTIVE' WHERE id=$1",[models[1]]);
    await publish(shortPlan,tier,120,models);
    assert.equal((await preview(first)).newSaleCatalogEligible,false);
    assert.equal((await preview(first,long)).newSaleCatalogEligible,true);
  });

  await t.test('stale evidence and credential edits invalidate earlier readiness',async()=>{
    const shortEvidence=(await create('short-evidence')).id;
    await associate(shortEvidence,'Short-Evidence');
    const p=await declare(shortEvidence);
    await addEvidence(shortEvidence,p,kinds.filter(kind=>kind!=='COMMERCIAL_AUTHORIZATION'));
    const expires=at(2.5);
    await evidence(shortEvidence,p,'COMMERCIAL_AUTHORIZATION',{validUntil:expires});
    await review(shortEvidence,p);
    const [expired]=await race([['SELECT public.source_compatibility%',()=>preview(shortEvidence)]],
      ()=>pool.query('SELECT pg_sleep(greatest(0,extract(epoch FROM ($1::timestamptz-clock_timestamp()))))',[expires]));
    assert.ok(expired.operationalReasons.includes('COMMERCIAL_AUTHORIZATION_MISSING_OR_STALE'));
    const before=await history(alias);
    const {SourceCredentials}=await import('../dist/sources/credentials.js');
    const encrypted=new SourceCredentials().encrypt('synthetic-rotated-fixture',alias);
    await pool.query('UPDATE sources SET credential=$2,nonce=$3,auth_tag=$4,key_version=$5,fingerprint=$6 WHERE id=$1',
      [alias,encrypted.credential,encrypted.nonce,encrypted.auth_tag,encrypted.key_version,encrypted.fingerprint]);
    assert.ok((await preview(alias)).capabilityReasons.includes('CREDENTIAL_REVISION_MISMATCH'));
    const after=await history(alias);
    assert.notEqual(after.identity.credentialRevisionId,before.identity.credentialRevisionId);
    assert.equal(after.identity.currentProfileId,before.identity.currentProfileId);
  });

  await t.test('unidentified legacy risk, ended ownership, alias conflict and safe containment',async()=>{
    const legacy=await historicalSource(pool,{raw:'synthetic-ended-identity-1',clientId:customer,status:'DISABLED'});
    await pool.query("UPDATE source_assignments SET ended_at=clock_timestamp(),ended_by='historical-fixture' WHERE id=$1",[legacy.assignmentId]);
    assert.ok((await preview(first,long)).inventoryReasons.includes('LEGACY_IDENTITY_REVIEW_REQUIRED'));
    assert.ok((await preview(legacy.id,long)).operationalReasons.includes('IDENTITY_UNRESOLVED'));
    const associated=await associate(legacy.id,'Org-MixedCase');
    assert.equal(associated.allowanceId,(await preview(first,long)).allowanceId);
    assert.ok((await preview(first,long)).inventoryReasons.includes('LEGACY_IDENTITY_REVIEW_REQUIRED'));
    const p=await declare(legacy.id);
    await addEvidence(legacy.id,p,['IDENTITY','INDEPENDENCE']);
    await review(legacy.id,p,{verdict:'SCOPE_REVIEWED',reason:'REVIEWED'});
    const result=await preview(first,long);
    assert.ok(result.inventoryReasons.includes('HISTORICAL_OWNER'));
    assert.ok(!result.inventoryReasons.includes('LEGACY_IDENTITY_REVIEW_REQUIRED'));
    assert.equal(result.preliminaryCandidate,false);
    const fresh=(await create('fresh-alias')).id;
    await associate(fresh,'Org-MixedCase',{accountExternalId:'Account-C'});await verify(fresh);
    assert.ok((await preview(fresh,long)).inventoryReasons.includes('HISTORICAL_OWNER'));
    const second=await historicalSource(pool,{raw:'synthetic-ended-identity-2',clientId:secondCustomer});
    await associate(second.id,'Org-MixedCase');
    const secondProfile=await declare(second.id);
    await addEvidence(second.id,secondProfile,['IDENTITY','INDEPENDENCE']);
    await review(second.id,secondProfile,{verdict:'SCOPE_REVIEWED',reason:'REVIEWED'});
    assert.ok((await preview(first,long)).inventoryReasons.includes('HISTORICAL_OWNER_CONFLICT'));
    const conflict=await associate(first,'Org-mixedcase');
    assert.equal(conflict.outcome,'IDENTITY_CONFLICT');
    for(const source of [first,alias,independent,fresh])
      assert.ok((await preview(source,long)).operationalReasons.includes('ALLOWANCE_REVIEW_REQUIRED'));
    const disputed=await associate(first,'New-Disputed-Resource');
    const later=(await create('later-disputed')).id;
    assert.equal((await associate(later,'New-Disputed-Resource')).allowanceId,disputed.disputedAllowanceId);
    assert.ok((await preview(later,long)).operationalReasons.includes('ALLOWANCE_REVIEW_REQUIRED'));
    assert.equal((await pool.query('SELECT resource_id FROM source_allowance_units WHERE id=$1',[associated.allowanceId])).rows[0].resource_id,'Org-MixedCase');
  });

  await t.test('real PostgreSQL barriers fence verification, disable and profile supersession',async()=>{
    const disabled=(await create('disabled-race')).id;
    await associate(disabled,'Disable-Race');
    const p=await declare(disabled);await addEvidence(disabled,p);
    await race([
      ['SELECT public.source_disable%',()=>http('POST',`${sources}/${disabled}/disable`,{},201)],
      ['SELECT public.source_review_profile%',()=>review(disabled,p,reviewBody,409)]
    ]);
    assert.ok((await preview(disabled,long)).operationalReasons.includes('SOURCE_INACTIVE'));
    assert.equal((await history(disabled)).data[0].reviews.length,0);

    const superseded=(await create('superseded-race')).id;
    await associate(superseded,'Superseded-Race');
    const previous=await declare(superseded);await addEvidence(superseded,previous);
    const [next]=await race([
      ['SELECT public.source_submit_profile%',()=>declare(superseded)],
      ['SELECT public.source_review_profile%',()=>review(superseded,previous,reviewBody,409)]
    ]);
    assert.equal((await history(superseded)).identity.currentProfileId,next);
    assert.ok((await preview(superseded,long)).capabilityReasons.includes('PROFILE_UNVERIFIED'));
    await addEvidence(superseded,next);await review(superseded,next);
    const reviewed=await preview(superseded,long);
    assert.equal(reviewed.capabilityCompatible,true);
    assert.equal(reviewed.operationallyEligible,true);
    assert.equal(reviewed.preliminaryCandidate,false);
    assert.ok(reviewed.inventoryReasons.includes('LEGACY_IDENTITY_REVIEW_REQUIRED'));
    await http('POST',`${sources}/${superseded}/disable`,{},201);
    assert.ok((await preview(superseded,long)).operationalReasons.includes('SOURCE_INACTIVE'));
    assert.equal((await history(superseded)).data[0].reviews.length,1);
  });

  await t.test('restricted roles, financial isolation and Gateway maintenance remain enforced',async()=>{
    const protectedWrite='SELECT public.source_review_profile(NULL,NULL,NULL,NULL,NULL)';
    for(const role of [gateway,unprivileged]) await assert.rejects(role.query(protectedWrite),{code:'42501'});
    for(const role of roles) {
      for(const sql of [
        'SELECT credential,nonce,auth_tag,fingerprint FROM sources','INSERT INTO sources(id) VALUES (NULL)',
        'INSERT INTO source_assignments(id) VALUES (NULL)','UPDATE source_assignments SET ended_at=now() WHERE false',
        'INSERT INTO source_upstream_accounts(id) VALUES (NULL)','UPDATE source_identity_bindings SET realm=realm WHERE false',
        'INSERT INTO source_allowance_units(id) VALUES (NULL)','DELETE FROM source_capability_profiles WHERE false',
        'INSERT INTO source_profile_evidence(id) VALUES (NULL)','DELETE FROM source_profile_reviews WHERE false'
      ]) await assert.rejects(role.query(sql),{code:'42501'},sql);
    }
    const before=await rows(financial);
    await http('POST','/v1/responses',{model:'fixture-a',input:'synthetic'},503,apiKey);
    await http('GET','/v1/models',undefined,503,apiKey);
    await http('POST',`/admin/customers/${customer}/entitlements`,{planVersionId:long},503);
    assert.deepEqual(await rows(financial),before);
    assert.equal(posts,0);
  });
});
