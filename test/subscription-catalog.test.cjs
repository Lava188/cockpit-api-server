const assert=require('node:assert/strict');
const {test}=require('node:test');
const {createServer}=require('node:http');
const {randomBytes,randomUUID}=require('node:crypto');
const {readFile}=require('node:fs/promises');
const {Pool}=require('pg');
const {database,provision}=require('./helpers.cjs');

test('subscription catalog and pending grants on authenticated NestJS and restricted PostgreSQL',async t=>{
  let posts=0;
  const mock=createServer((req,res)=>{if(req.method==='POST')posts++;res.end('{}');});
  let app,db,runtime,admin;
  t.after(async()=>{
    try { await app?.close(); }
    finally {
      try { await Promise.all([runtime?.end(),admin?.end()]); }
      finally {
        try { await db?.close(); }
        finally { mock.closeAllConnections(); await new Promise(resolve=>mock.close(resolve)); }
      }
    }
  });
  await new Promise(resolve=>mock.listen(0,'127.0.0.1',resolve));
  const upstream='http://127.0.0.1:'+mock.address().port+'/v1';
  Object.assign(process.env,{UPSTREAM_BASE_URL:upstream,UPSTREAM_API_KEY:'synthetic-subscription-upstream',
    API_KEY_HASH_SECRET:'synthetic-subscription-hmac-secret-with-enough-characters',ALLOWED_MODELS:'legacy-synthetic',
    NODE_ENV:'test',RATE_LIMIT_RPM:'1000',ADMIN_LOGIN_LIMIT:'100'});
  db=await database({provisionRuntime:false});
  const {pool}=db;
  const sql=(query,args)=>pool.query(query,args);
  const {bootstrapAdmin}=await import('../dist/admin/auth.js');
  const login='subscription@example.test',adminPassword='Synthetic-subscription-admin';
  const actor=(await bootstrapAdmin(pool,login,adminPassword)).id;
  const {ConfigService}=await import('@nestjs/config');
  const {ApiKeysRepository}=await import('../dist/api-keys/api-keys.module.js');
  const keys=new ApiKeysRepository({pool},new ConfigService(process.env));
  const a=await provision({get:()=>keys},pool,'Subscription customer');
  const other=await provision({get:()=>keys},pool,'Other customer');
  const legacy=(await sql(`SELECT e.*,v.plan_id FROM entitlements e JOIN plan_versions v ON v.id=e.plan_version_id
    WHERE e.client_id=$1`,[a.clientId])).rows[0];
  const source=(await sql('SELECT source_id FROM source_assignments WHERE client_id=$1 AND ended_at IS NULL',[a.clientId])).rows[0].source_id;
  const password=randomBytes(24).toString('hex');
  await sql(`CREATE ROLE gateway_runtime LOGIN NOINHERIT PASSWORD '${password}';
    CREATE ROLE source_admin LOGIN NOINHERIT PASSWORD '${password}'; CREATE ROLE subscription_public_probe NOLOGIN`);
  for(let pass=0;pass<2;pass++) {
    for(const file of ['least-privilege.sql','source-admin-privileges.sql']) await sql(await readFile('deploy/'+file,'utf8'));
  }
  const roleUrl=role=>{
    const url=new URL(db.url);url.username=role;url.password=password;return url.href;
  };
  Object.assign(process.env,{DATABASE_URL:roleUrl('gateway_runtime'),ADMIN_DATABASE_URL:roleUrl('source_admin')});
  runtime=new Pool({connectionString:process.env.DATABASE_URL});
  admin=new Pool({connectionString:process.env.ADMIN_DATABASE_URL});
  const {createApp}=await import('../dist/application.js');
  app=await createApp();await app.listen(0,'127.0.0.1');
  const base=await app.getUrl();
  let token;
  async function request(method,path,body,key=token) {
    const response=await fetch(base+path,{method,headers:{
      ...(key?{Authorization:'Bearer '+key}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})
    },...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:response.status,data:await response.json()};
  }
  async function http(method,path,body,status=method==='POST'?201:200,key=token) {
    const result=await request(method,path,body,key);
    assert.equal(result.status,status,method+' '+path);
    return result.data;
  }
  token=(await http('POST','/admin/auth/login',{login,password:adminPassword})).token;
  const products='/admin/products', categories='/admin/categories', plans='/admin/plans';
  const productPath=id=>products+'/'+id;
  const tierPath=id=>productPath(id)+'/service-tiers';
  const versions=id=>plans+'/'+id+'/versions';
  const entitlements=id=>'/admin/customers/'+id+'/entitlements';
  const planInput=(tier,code='SYNTH_WEEK')=>({serviceTierId:tier,code,name:'Synthetic week',durationSeconds:604800});
  const publication=(tier,right)=>({serviceTierId:tier,durationSeconds:604800,priceAmount:'9007199254740993',currency:'XTR',modelRights:[{productModelId:right}]});
  const grantInput=(version,ref)=>({planVersionId:version,operationReference:ref,reason:'Synthetic grant'});
  const financial=async()=>Object.fromEntries(await Promise.all([
    'credit_ledger','credit_reservations','billing_evidence','billing_resolutions','request_billing','api_requests'
  ].map(async table=>[table,(await sql('SELECT * FROM public.'+table+' ORDER BY 1')).rows])));
  const before=await financial();

  async function concurrentUnderCoverageLock(statements,queryName) {
    const blocker=await pool.connect();
    let pending;
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT pg_advisory_xact_lock(725190133)');
      pending=Promise.allSettled(statements.map(run=>run()));
      const end=Date.now()+7000;
      for(;;) {
        const {rows}=await sql(`SELECT count(*)::int AS total FROM pg_stat_activity
          WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE $1`,['SELECT public.'+queryName+'%']);
        if(rows[0].total===statements.length) break;
        assert.ok(Date.now()<end,'Concurrent requests did not wait on the database lock');
        await new Promise(resolve=>setTimeout(resolve,15));
      }
      await blocker.query('COMMIT');
      return await pending;
    } finally {await blocker.query('ROLLBACK');blocker.release();if(pending)await pending;}
  }

  let category,product,otherProduct,tier,otherTier,alternateTier,model,otherModel,plan,version,firstGrant;
  await t.test('Category and Tier metadata is guarded, configurable and Product-scoped',async()=>{
    await http('GET',categories,undefined,401,a.raw);
    assert.deepEqual((await http('GET',categories)).data,[]);
    category=await http('POST',categories,{code:'SYNTH_AI',name:'Synthetic agent API'});
    await http('POST',categories,{code:'SYNTH_AI',name:'Duplicate'},409);
    await http('PATCH',categories+'/'+category.id,{code:'UNSAFE'},400);
    assert.equal((await http('GET',categories+'?limit=1')).data[0].id,category.id);
    assert.equal((await http('GET',categories+'/'+category.id)).code,'SYNTH_AI');
    assert.equal((await http('PATCH',categories+'/'+category.id,{description:'Synthetic catalog'})).description,'Synthetic catalog');
    await http('GET',categories+'?limit=101',undefined,400);
    await http('POST',products,{code:'NO_CATEGORY',name:'Unclassified'},400);
    await http('POST',products,{code:'UNKNOWN_CATEGORY',name:'Unknown',categoryId:randomUUID()},409);
    const disabled=await http('POST',categories,{code:'DISABLED',name:'Unavailable',status:'DISABLED'});
    await http('POST',products,{code:'BLOCKED',name:'Blocked',categoryId:disabled.id},409);
    product=await http('POST',products,{code:'SYNTH_PRODUCT',name:'Synthetic service',categoryId:category.id});
    otherProduct=await http('POST',products,{code:'SYNTH_OTHER',name:'Other synthetic service',categoryId:category.id});
    assert.equal((await http('GET',productPath(product.id))).category_id,category.id);
    await http('PATCH',productPath(product.id),{categoryId:disabled.id},409);
    assert.equal((await http('PATCH',productPath(product.id),{categoryId:category.id,name:'Renamed synthetic service'})).category_id,category.id);
    const historical=await http('GET',plans+'/'+legacy.plan_id);
    assert.equal(historical.commercial_kind,'LEGACY_CREDIT');
    assert.equal(historical.current_version_id,null);
    assert.equal((await http('GET',productPath(historical.product_id))).category_id,null);
    tier=await http('POST',tierPath(product.id),{code:'SYNTH_BASE',name:'Synthetic base',requirements:{
      requiredCapabilities:['response.streaming'],usageAllowanceRef:'synthetic-allowance',resetPolicyRef:'synthetic-reset'
    }});
    alternateTier=await http('POST',tierPath(product.id),{code:'SYNTH_ALT',name:'Another tier'});
    otherTier=await http('POST',tierPath(otherProduct.id),{code:'SYNTH_BASE',name:'Other product tier'});
    assert.equal((await http('GET',tierPath(product.id))).data.length,2);
    assert.deepEqual((await http('GET',tierPath(product.id)+'/'+tier.id)).requirements,tier.requirements);
    await http('GET',tierPath(otherProduct.id)+'/'+tier.id,undefined,404);
    await http('PATCH',tierPath(otherProduct.id)+'/'+tier.id,{name:'Wrong'},404);
    await http('PATCH',tierPath(product.id)+'/'+tier.id,{productId:otherProduct.id},400);
    for(const requirements of [{quota:100},{usageAllowanceRef:'x'.repeat(161)},{requiredCapabilities:['same','same']},
      {requiredCapabilities:Array.from({length:33},(_,i)=>'cap'+i)}]) {
      await http('POST',tierPath(product.id),{code:'INVALID',name:'Invalid',requirements},400);
    }
  });

  await t.test('Subscription publication uses exact money, bounded duration and explicit untariffed rights',async()=>{
    await http('POST',productPath(product.id)+'/models',{publicModelId:'unsupported-synthetic',protocol:'UNSUPPORTED'},400);
    model=await http('POST',productPath(product.id)+'/models',{publicModelId:'subscription-synthetic',protocol:'OPENAI_RESPONSES'});
    otherModel=await http('POST',productPath(otherProduct.id)+'/models',{publicModelId:'other-subscription-synthetic',protocol:'OPENAI_RESPONSES'});
    await http('POST',productPath(product.id)+'/plans',planInput(otherTier.id),409);
    await http('POST',productPath(product.id)+'/plans',{...planInput(tier.id),durationSeconds:0},400);
    await http('POST',productPath(product.id)+'/plans',{...planInput(tier.id),creditUnits:'100'},400);
    const draftPlan=await http('POST',productPath(product.id)+'/plans',planInput(tier.id,'SYNTH_DRAFT'));
    const {id:unpublished}=(await sql(`INSERT INTO plan_versions(plan_id,product_id,service_tier_id,version,
      duration_seconds,price_amount,currency,publication_status,commercial_kind,tier_snapshot)
      VALUES($1,$2,$3,1,604800,1,'XTR','DRAFT','SUBSCRIPTION','{}') RETURNING id`,[draftPlan.id,product.id,tier.id])).rows[0];
    await http('POST',entitlements(a.clientId),grantInput(unpublished,'blocked-unpublished'),409);
    assert.deepEqual((await http('GET',versions(draftPlan.id))).data,[]);
    plan=await http('POST',productPath(product.id)+'/plans',planInput(tier.id));
    assert.equal(plan.commercial_kind,'SUBSCRIPTION');
    assert.equal(plan.duration_seconds,604800);
    await http('PATCH',plans+'/'+plan.id,{durationSeconds:86400},400);
    await http('POST',versions(legacy.plan_id),publication(tier.id,model.id),409);
    const draft=publication(tier.id,model.id);
    for(const change of [{creditUnits:'1'},{modelRights:[{productModelId:model.id,tariffId:randomUUID()}]},{priceAmount:'-1'},
      {priceAmount:1.5},{priceAmount:'9223372036854775808'},{currency:'USD'},{modelRights:[]},
      {modelRights:[{productModelId:model.id},{productModelId:model.id.toUpperCase()}]},
      {modelRights:[{productModelId:otherModel.id}]}]) {
      await http('POST',versions(plan.id),{...draft,...change},400);
    }
    await http('POST',versions(plan.id),{...draft,serviceTierId:alternateTier.id},409);
    await http('POST',versions(plan.id),{...draft,durationSeconds:86400},409);
    version=await http('POST',versions(plan.id),draft);
    assert.equal(version.commercial_kind,'SUBSCRIPTION');
    assert.equal(version.credit_units,null);
    assert.equal(version.price_amount,'9007199254740993');
    assert.equal(version.tier_snapshot.name,tier.name);
    assert.deepEqual(version.tier_snapshot.requirements,tier.requirements);
    assert.equal(version.model_rights[0].productModelId,model.id);
    assert.equal(version.model_rights[0].tariffId,null);
    assert.deepEqual((await http('GET',versions(plan.id))).data[0].model_rights,version.model_rights);
    await http('POST',productPath(product.id)+'/models/'+model.id+'/tariffs',{version:1,inputRateUnits:'0',outputRateUnits:'0'},503);
  });

  await t.test('serialized concurrent publication and immutable snapshots survive Tier edits',async()=>{
    assert.equal((await http('PATCH',tierPath(product.id)+'/'+tier.id,{name:'Tier revision',requirements:{resetPolicyRef:'next-reset'}})).name,'Tier revision');
    const edits=version.tier_snapshot;
    const first=version;
    const results=await concurrentUnderCoverageLock([
      ()=>request('POST',versions(plan.id),publication(tier.id,model.id)),
      ()=>request('POST',versions(plan.id),{...publication(tier.id,model.id),priceAmount:'2'})
    ],'subscription_publish_plan');
    assert.deepEqual(results.map(result=>result.status==='fulfilled' && result.value.status),[201,201]);
    const versionsList=(await http('GET',versions(plan.id))).data;
    assert.deepEqual(versionsList.map(row=>row.version),[3,2,1]);
    assert.deepEqual(versionsList.map(row=>row.publication_status),['PUBLISHED','RETIRED','RETIRED']);
    version=versionsList[0];
    assert.equal((await http('GET',plans+'/'+plan.id)).current_version_id,version.id);
    const historical=await http('GET',versions(plan.id)+'/'+first.id);
    assert.deepEqual(historical.tier_snapshot,edits);
    assert.equal(historical.model_rights[0].tariffId,null);
    assert.deepEqual(version.tier_snapshot.requirements,{resetPolicyRef:'next-reset'});
    await assert.rejects(sql('UPDATE plan_versions SET price_amount=0 WHERE id=$1',[version.id]),{code:'23514'});
    await assert.rejects(sql("UPDATE plan_versions SET commercial_kind='LEGACY_CREDIT' WHERE id=$1",[version.id]),{code:'23514'});
    await assert.rejects(sql('UPDATE plan_version_models SET tariff_id=NULL WHERE plan_version_id=$1',[version.id]),{code:'23514'});
    await assert.rejects(sql('UPDATE plans SET service_tier_id=$2 WHERE id=$1',[plan.id,otherTier.id]),{code:'23514'});
    await http('POST',entitlements(a.clientId),grantInput(first.id,'retired-version'),409);
  });

  await t.test('pending grants are independent and retry-safe with no activation or Credit',async()=>{
    const existingCount=(await sql('SELECT count(*)::int AS n FROM api_keys WHERE client_id=$1',[a.clientId])).rows[0].n;
    const preferred=entitlements(a.clientId);
    const same=grantInput(version.id,'parallel-synthetic-grant');
    await http('POST',preferred,{...same,activate:true},409);
    assert.equal((await sql('SELECT 1 FROM entitlements WHERE client_id=$1 AND grant_reference=$2',[a.clientId,same.operationReference])).rowCount,0);
    await http('POST',preferred,grantInput(legacy.plan_version_id,'financial-old-grant'),409);
    const results=await concurrentUnderCoverageLock([
      ()=>request('POST',preferred,same),()=>request('POST',preferred,{...same,activate:false})
    ],'subscription_grant_pending');
    assert.deepEqual(results.map(row=>row.status==='fulfilled'&&row.value.status),[201,201]);
    firstGrant=results[0].value.data;
    assert.equal(results[1].value.data.id,firstGrant.id);
    const independent=await http('POST',preferred,grantInput(version.id,'independent-synthetic-grant'));
    assert.notEqual(independent.id,firstGrant.id);
    assert.equal((await http('POST',preferred,same)).id,firstGrant.id);
    await http('POST',preferred,{...same,reason:'Conflicting replay'},409);
    await http('POST',preferred,{...same,adminId:actor},400);
    const audit=(await sql("SELECT admin_id FROM admin_audit_logs WHERE action='ENTITLEMENT_GRANT' AND target_id=$1",[firstGrant.id])).rows;
    assert.deepEqual(audit,[{admin_id:actor}]);
    assert.equal((await sql('SELECT count(*)::int AS n FROM api_keys WHERE client_id=$1',[a.clientId])).rows[0].n,existingCount);
    const firstPath=preferred+'/'+firstGrant.id;
    const read=await http('GET',firstPath);
    for(const item of [read,(await http('GET',preferred)).data.find(row=>row.id===read.id)]) {
      assert.equal(item.commercial_kind,'SUBSCRIPTION');
      assert.equal(item.lifecycle_condition,'PENDING_ACTIVATION');
      assert.equal(item.credit_applicable,false);
      assert.equal(item.source_allocation_status,'NOT_IMPLEMENTED');
      assert.equal(item.duration_seconds,604800);
      for(const field of ['starts_at','activated_at','expires_at','balance_units','reserved_units','available_units','credit_availability']) {
        assert.equal(item[field],null,field);
      }
    }
    assert.equal(read.model_rights[0].hasSourceCoverage,null);
    assert.ok((await http('GET',preferred+'/'+legacy.id)).model_rights[0].hasSourceCoverage);
    // A compatible Customer-level Source still cannot activate the Subscription.
    await sql("UPDATE sources SET supported_models=array_append(supported_models,'subscription-synthetic') WHERE id=$1",[source]);
    await http('POST','/admin/sources/'+source+'/model-mappings',{productModelId:model.id,upstreamModelId:'subscription-synthetic'});
    await http('POST',firstPath+'/activate',{},503);
    assert.equal((await http('GET',firstPath)).activated_at,null);
    assert.deepEqual((await http('GET',firstPath+'/ledger')).data,[]);
    assert.deepEqual(await financial(),before);
  });

  await t.test('F01 requires every purchased model for a new grant while preserving history and replay',async()=>{
    const fixture=await http('POST',productPath(product.id)+'/models',{publicModelId:'f01-synthetic',protocol:'OPENAI_RESPONSES'});
    const fixturePath=productPath(product.id)+'/models/'+fixture.id;
    const unrelatedPath=productPath(otherProduct.id)+'/models/'+otherModel.id;
    const offered=await http('POST',productPath(product.id)+'/plans',planInput(tier.id,'SYNTH_F01'));
    const offeredVersion=await http('POST',versions(offered.id),{...publication(tier.id,model.id),
      modelRights:[{productModelId:model.id},{productModelId:fixture.id}]});
    const versionPath=versions(offered.id)+'/'+offeredVersion.id;
    const planPath=plans+'/'+offered.id;
    const preferred=entitlements(a.clientId);
    const originalInput=grantInput(offeredVersion.id,'f01-original');
    const original=await http('POST',preferred,originalInput);
    const originalDetail=await http('GET',preferred+'/'+original.id);
    const publishedDetail=await http('GET',versionPath);
    assert.equal(publishedDetail.model_rights.length,2);
    async function assertAvailability(expected) {
      assert.equal((await http('GET',planPath)).current_version_id,expected);
      const listing=await http('GET',productPath(product.id)+'/plans');
      assert.equal(listing.data.find(row=>row.id===offered.id).current_version_id,expected);
    }
    const counts=async()=>(await sql(`SELECT
      (SELECT count(*) FROM entitlements) AS entitlements,
      (SELECT count(*) FROM admin_audit_logs WHERE action='ENTITLEMENT_GRANT') AS grants`)).rows[0];
    await assertAvailability(offeredVersion.id);
    try {
      await http('PATCH',fixturePath,{status:'DISABLED'});
      const beforeReject=await counts();
      await http('POST',preferred,grantInput(offeredVersion.id,'f01-disabled'),409);
      await assertAvailability(null);
      await assert.rejects(admin.query('SELECT public.subscription_grant_pending($1,$2,$3,$4,$5)',
        [a.clientId,offeredVersion.id,'f01-direct','Synthetic direct grant',actor]),{code:'23514'});
      assert.deepEqual(await counts(),beforeReject);
      assert.deepEqual(await http('GET',preferred+'/'+original.id),originalDetail);
      assert.equal((await http('POST',preferred,originalInput)).id,original.id);
      await http('POST',preferred,{...originalInput,reason:'Conflicting replay'},409);
      assert.deepEqual(await counts(),beforeReject);
      assert.deepEqual(await http('GET',versionPath),publishedDetail);
    } finally { await http('PATCH',fixturePath,{status:'ACTIVE'}); }
    try {
      await http('PATCH',unrelatedPath,{status:'DISABLED'});
      await assertAvailability(offeredVersion.id);
      const newGrant=await http('POST',preferred,grantInput(offeredVersion.id,'f01-reenabled'));
      assert.notEqual(newGrant.id,original.id);
      assert.deepEqual(await http('GET',versionPath),publishedDetail);
    } finally { await http('PATCH',unrelatedPath,{status:'ACTIVE'}); }
    assert.deepEqual(await financial(),before);
  });

  await t.test('F01 serializes disable and grant and rechecks after a model row lock wait',async()=>{
    const modelPath=productPath(product.id)+'/models/'+model.id;
    const preferred=entitlements(a.clientId);
    const disable=()=>request('PATCH',modelPath,{status:'DISABLED'});
    const grant=reference=>request('POST',preferred,grantInput(version.id,reference));
    const grantQuery='SELECT public.subscription_grant_pending%';
    const disableQuery='SELECT pg_advisory_xact_lock(725190133)';
    async function waitForBlock(query,lock,blocker) {
      const end=Date.now()+7000;
      while(Date.now()<end) {
        const found=await sql(`SELECT pid FROM pg_stat_activity
          WHERE datname=current_database() AND query LIKE $1 AND wait_event_type='Lock'
            AND wait_event=$2 AND $3::int=ANY(pg_blocking_pids(pid))`,[query,lock,blocker]);
        if(found.rowCount===1) return found.rows[0].pid;
        await new Promise(resolve=>setTimeout(resolve,15));
      }
      assert.fail('Expected PostgreSQL lock wait on '+lock+' for '+query);
    }
    async function atBarrier(lockStatement,params,run) {
      const blocker=await pool.connect();
      const requests=[];
      const queue=(run)=>{
        const result=run();
        requests.push(result);
        // Attach a handler immediately while the transaction is deliberately blocked.
        result.catch(()=>{});
      };
      try {
        await blocker.query('BEGIN');
        await blocker.query(lockStatement,params);
        await run(queue,blocker.processID);
        await blocker.query('COMMIT');
        return await Promise.all(requests);
      } finally {
        await blocker.query('ROLLBACK');
        blocker.release();
        await Promise.allSettled(requests);
      }
    }
    async function race(first,firstQuery,second,secondQuery) {
      return atBarrier(disableQuery,[],async(queue,pid)=>{
        queue(first);
        const firstPid=await waitForBlock(firstQuery,'advisory',pid);
        queue(second);
        await waitForBlock(secondQuery,'advisory',firstPid);
      });
    }
    const records=async reference=>(await sql(`SELECT e.id, count(l.id)::int AS audits
      FROM entitlements e LEFT JOIN admin_audit_logs l ON l.target_id=e.id AND l.action='ENTITLEMENT_GRANT'
      WHERE e.client_id=$1 AND e.grant_reference=$2 GROUP BY e.id`,[a.clientId,reference])).rows;
    try {
      const [disabled,blocked]=await race(disable,disableQuery,()=>grant('f01-disable-first'),grantQuery);
      assert.equal(disabled.status,200);
      assert.equal(blocked.status,409);
      assert.deepEqual(await records('f01-disable-first'),[]);
      await http('PATCH',modelPath,{status:'ACTIVE'});

      const [accepted,disabledLater]=await race(()=>grant('f01-grant-first'),grantQuery,disable,disableQuery);
      assert.equal(accepted.status,201);
      assert.equal(disabledLater.status,200);
      assert.deepEqual(await records('f01-grant-first'),[{id:accepted.data.id,audits:1}]);
      assert.equal((await http('POST',preferred,grantInput(version.id,'f01-grant-first'))).id,accepted.data.id);
      await http('PATCH',modelPath,{status:'ACTIVE'});

      const [blockedAfterRowWait]=await atBarrier("UPDATE product_models SET status='DISABLED' WHERE id=$1",[model.id],
        async(queue,pid)=>{
          queue(()=>grant('f01-row-wait'));
          await waitForBlock(grantQuery,'transactionid',pid);
        });
      assert.equal(blockedAfterRowWait.status,409);
      assert.deepEqual(await records('f01-row-wait'),[]);
    } finally { await http('PATCH',modelPath,{status:'ACTIVE'}); }
  });

  await t.test('disabled metadata, retired versions and cross-Customer access cannot change purchased rights',async()=>{
    const own=entitlements(a.clientId)+'/'+firstGrant.id;
    const wrong=entitlements(other.clientId)+'/'+firstGrant.id;
    assert.ok(!(await http('GET',entitlements(other.clientId))).data.some(row=>row.id===firstGrant.id));
    await http('GET',wrong,undefined,404);
    await http('GET',wrong+'/ledger',undefined,404);
    await http('POST',wrong+'/revoke',{reason:'Wrong Customer'},404);
    await http('PATCH',tierPath(product.id)+'/'+tier.id,{status:'DISABLED'});
    assert.equal((await http('GET',plans+'/'+plan.id)).current_version_id,null);
    await http('POST',productPath(product.id)+'/plans',planInput(tier.id,'DISABLED_TIER'),409);
    await http('POST',versions(plan.id),publication(tier.id,model.id),409);
    await http('POST',entitlements(a.clientId),grantInput(version.id,'blocked-tier'),409);
    assert.equal((await http('GET',own)).status,'PENDING_ACTIVATION');
    assert.deepEqual((await http('GET',own)).tier_snapshot,version.tier_snapshot);
    await http('PATCH',tierPath(product.id)+'/'+tier.id,{status:'ACTIVE'});
    await http('PATCH',categories+'/'+category.id,{status:'DISABLED'});
    await http('POST',tierPath(product.id),{code:'NO_NEW_TIER',name:'Unavailable'},409);
    await http('POST',entitlements(a.clientId),grantInput(version.id,'blocked-category'),409);
    await http('PATCH',categories+'/'+category.id,{status:'ACTIVE'});
    await http('POST',versions(plan.id)+'/'+version.id+'/retire',{});
    await http('POST',entitlements(a.clientId),grantInput(version.id,'blocked-retired'),409);
    assert.equal((await http('GET',versions(plan.id)+'/'+version.id)).publication_status,'RETIRED');
    await http('POST',own+'/revoke',{reason:'Synthetic revocation'});
    const revoked=await http('GET',own);
    assert.equal(revoked.lifecycle_condition,'REVOKED');
    assert.equal(revoked.balance_units,null);
    assert.ok(revoked.revoked_at);
    assert.equal((await http('POST',entitlements(a.clientId),grantInput(version.id,'parallel-synthetic-grant'))).status,'REVOKED');
  });

  await t.test('grant and publish roll back when their audit event cannot be written',async()=>{
    version=await http('POST',versions(plan.id),publication(tier.id,model.id));
    await sql(`CREATE FUNCTION public.reject_subscription_test_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.action IN ('ENTITLEMENT_GRANT','PLAN_VERSION_PUBLISH') THEN RAISE EXCEPTION 'Synthetic audit failure'; END IF; RETURN NEW; END; $$;
      CREATE TRIGGER reject_subscription_test_audit BEFORE INSERT ON public.admin_audit_logs
      FOR EACH ROW EXECUTE FUNCTION public.reject_subscription_test_audit()`);
    try {
      const auditBefore=(await sql('SELECT count(*) FROM admin_audit_logs')).rows[0].count;
      await http('POST',entitlements(a.clientId),grantInput(version.id,'failed-audit'),503);
      assert.equal((await sql("SELECT 1 FROM entitlements WHERE grant_reference='failed-audit'")).rowCount,0);
      await http('POST',versions(plan.id),publication(tier.id,model.id),503);
      assert.equal((await http('GET',plans+'/'+plan.id)).current_version_id,version.id);
      assert.equal((await sql('SELECT max(version) AS latest FROM plan_versions WHERE plan_id=$1',[plan.id])).rows[0].latest,version.version);
      assert.equal((await sql('SELECT count(*) FROM admin_audit_logs')).rows[0].count,auditBefore);
    } finally { await sql('DROP TRIGGER reject_subscription_test_audit ON public.admin_audit_logs'); }
  });

  await t.test('owned Subscription can be preferred by both policy kinds while maintenance stays enforced',async()=>{
    const pending=await http('POST',entitlements(a.clientId),grantInput(version.id,'subscription-policy'));
    const policyPath=(client,key)=>'/admin/customers/'+client+'/api-keys/'+key+'/policy';
    const restricted={policyType:'RESTRICTED',preferredEntitlementId:pending.id,autoSwitch:false};
    const result=await http('PATCH',policyPath(a.clientId,a.id),restricted);
    assert.equal(result.preferred_entitlement_id,pending.id);
    assert.equal(result.live_gateway_policy_enforced,false);
    await http('PATCH',policyPath(other.clientId,other.id),restricted,409);
    await assert.rejects(admin.query('UPDATE api_keys SET preferred_entitlement_id=$2 WHERE id=$1',[other.id,pending.id]),{code:'23503'});
    const universal=await http('PATCH',policyPath(a.clientId,a.id),{...restricted,policyType:'UNIVERSAL',autoSwitch:true});
    assert.equal(universal.policy_type,'UNIVERSAL');
    assert.equal(universal.auto_switch,true);
    const extra=await http('POST','/admin/customers/'+a.clientId+'/api-keys',{label:'Additional synthetic key'});
    assert.equal(extra.live_gateway_policy_enforced,false);
    assert.ok(!JSON.stringify(await http('GET','/admin/customers/'+a.clientId+'/api-keys')).includes(extra.apiKey));
    await http('GET','/admin/auth/me',undefined,401,a.raw);
    await http('GET','/api/usage',undefined,401,token);
    await http('GET','/api/usage',undefined,200,a.raw);
    await http('GET','/v1/models',undefined,503,a.raw);
    await http('POST','/v1/responses',{model:'subscription-synthetic',input:'synthetic',stream:true},503,a.raw);
    assert.equal(posts,0);
    assert.deepEqual(await financial(),before);
  });

  await t.test('database guards block cross-kind writes and normal roles cannot bypass the Subscription contract',async()=>{
    const pending=await http('POST',entitlements(a.clientId),grantInput(version.id,'db-guard'));
    const blocked=[
      ['UPDATE entitlements SET balance_units=1 WHERE id=$1',[pending.id]],
      ["UPDATE entitlements SET status='ACTIVE',activated_at=now(),starts_at=now(),expires_at=now()+interval '7 days' WHERE id=$1",[pending.id]],
      ["UPDATE entitlements SET commercial_kind='LEGACY_CREDIT' WHERE id=$1",[pending.id]]
    ];
    for(const [statement,args] of blocked) await assert.rejects(sql(statement,args),{code:'23514'});
    await assert.rejects(sql(`INSERT INTO credit_ledger(entitlement_id,event_type,delta_units,balance_after_units,operation_reference,actor_type,actor_id,reason)
      VALUES ($1,'GRANT',1,1,'test-blocked','ADMIN',$2,'Synthetic forbidden Credit')`,[pending.id,actor]),/Credit records require a legacy/);
    const oldTariff=(await sql('SELECT id FROM model_tariffs LIMIT 1')).rows[0].id;
    await assert.rejects(sql(`INSERT INTO credit_reservations(entitlement_id,plan_version_id,product_model_id,tariff_id,request_reference,reserved_units)
      VALUES($1,$2,$3,$4,'test-blocked-reservation',1)`,[pending.id,version.id,model.id,oldTariff]),/Credit records require a legacy/);
    await assert.rejects(sql('SELECT public.catalog_activate($1,$2,$3,$4)',[a.clientId,pending.id,actor,[upstream]]),{code:'23514'});
    await assert.rejects(sql("SELECT public.catalog_grant($1,$2,'wrong-kind','Synthetic test',false,$3,$4)",[a.clientId,version.id,actor,[upstream]]),{code:'23503'});
    await assert.rejects(sql("SELECT public.catalog_publish_plan($1,1,1,0,'XTR',$2,$3)",[plan.id,[model.id],[oldTariff]]));
    for(const conn of [admin,runtime]) {
      for(const statement of [
        'INSERT INTO plans(product_id,code,name) VALUES(NULL,NULL,NULL)',
        'UPDATE plan_versions SET commercial_kind=commercial_kind WHERE false',
        'UPDATE plan_version_models SET tariff_id=tariff_id WHERE false',
        'UPDATE entitlements SET commercial_kind=commercial_kind WHERE false',
        'DELETE FROM service_tiers WHERE false',
        'SELECT public.catalog_activate(NULL,NULL,NULL,NULL)',
        'SELECT public.catalog_grant(NULL,NULL,NULL,NULL,NULL,NULL,NULL)',
        'SELECT public.catalog_publish_plan(NULL,NULL,NULL,NULL,NULL,NULL,NULL)',
        'SELECT public.catalog_reserve(NULL,NULL,NULL,NULL,NULL)',
        'SELECT public.billing_recover(1)'
      ]) await assert.rejects(conn.query(statement),{code:'42501'});
    }
    const publicGrants=(await sql(`SELECT has_table_privilege('subscription_public_probe','public.categories','SELECT') AS category_read,
      has_table_privilege('subscription_public_probe','public.service_tiers','SELECT') AS tier_read,
      has_function_privilege('subscription_public_probe','public.subscription_grant_pending(uuid,uuid,text,text,uuid)','EXECUTE') AS execute,
      has_function_privilege('source_admin','public.subscription_grant_pending(uuid,uuid,text,text,uuid)','EXECUTE WITH GRANT OPTION') AS grant_option`)).rows[0];
    assert.deepEqual(Object.values(publicGrants),[false,false,false,false]);
    assert.deepEqual(await financial(),before);
  });

  await t.test('Source assignment exclusivity and credential privacy remain active through Admin HTTP',async()=>{
    const sourceDetail='/admin/sources/'+source;
    const data=await http('GET',sourceDetail);
    for(const field of ['credential','nonce','auth_tag','fingerprint','key_version']) assert.equal(field in data,false);
    const assignments='/admin/customers/'+a.clientId+'/sources';
    const wrong='/admin/customers/'+other.clientId+'/sources';
    await http('POST',wrong,{sourceId:source},409);
    const listing=await http('GET',assignments);
    const active=listing.data.find(row=>row.source_id===source && !row.ended_at);
    await http('POST',assignments+'/'+active.id+'/end',{});
    await http('POST',wrong,{sourceId:source},409);
    await assert.rejects(admin.query('SELECT credential FROM sources'),{code:'42501'});
    await assert.rejects(runtime.query('SELECT credential FROM sources'),{code:'42501'});
  });

  await t.test('disable and re-enable Admin cannot revive revoked sessions',async()=>{
    const revokedToken=token;
    await sql('UPDATE admin_users SET active=false WHERE id=$1',[actor]);
    await http('GET','/admin/auth/me',undefined,401,revokedToken);
    await sql('UPDATE admin_users SET active=true WHERE id=$1',[actor]);
    await http('GET','/admin/auth/me',undefined,401,revokedToken);
    token=(await http('POST','/admin/auth/login',{login,password:adminPassword})).token;
    await http('GET','/admin/auth/me',undefined,200);
  });
});
