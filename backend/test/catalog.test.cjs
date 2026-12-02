const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {readFile}=require('node:fs/promises');
const {Pool}=require('pg');
const {database}=require('./helpers.cjs');

const M=1_000_000n;
const financeConflict={code:'23514'};
const duplicateConflict={code:'23505'};
const protocol='OPENAI_RESPONSES';
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function whileLocked(pool,sql,params,patterns,operations) {
  const blocker=await pool.connect();
  let pending;
  try {
    await blocker.query('BEGIN');
    await blocker.query(sql,params);
    pending=Promise.allSettled(operations.map(run=>Promise.resolve().then(run)));
    const end=Date.now()+8000;
    while (true) {
      const {rows}=await pool.query(`SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE ANY($1)`,[patterns]);
      if (rows[0].n>=operations.length) break;
      if (Date.now()>=end) assert.fail('Expected concurrent operations to wait in PostgreSQL');
      await wait(15);
    }
    await blocker.query('COMMIT');
    return await pending;
  } finally {
    await blocker.query('ROLLBACK');
    blocker.release();
    if (pending) await pending;
  }
}

test('Task 1.3 isolated catalog, entitlement, selection and financial scenario',async t=>{
  Object.assign(process.env,{
    UPSTREAM_BASE_URL:'http://127.0.0.1:1/v1',UPSTREAM_API_KEY:'synthetic-no-upstream',ALLOWED_MODELS:'up-standard,up-advanced,up-other',
    API_KEY_HASH_SECRET:'synthetic-catalog-test-hash-at-least-32-characters',RATE_LIMIT_RPM:'1000',ADMIN_LOGIN_LIMIT:'100',NODE_ENV:'test'
  });
  const db=await database({provisionRuntime:false});
  const {pool}=db;
  const rolePassword=randomBytes(24).toString('hex');
  function urlFor(role) {
    const url=new URL(db.url);url.username=role;url.password=rolePassword;
    return url.href;
  }

  let app,adminPool,gatewayPool,base,token,actor;
  let c1,c2,k1,k2,p1,p2,m1,m2,m3,t1,t2,t3,s1,s2,s3,s4,a1,a2,e1,e2,e3,pending,c2e,basic,pro,other,v1,v2,v3;
  let engine,selector;
  async function request(method,path,body,auth=token) {
    const response=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(auth?{Authorization:'Bearer '+auth}:{})},
      ...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:response.status,body:await response.json()};
  }
  async function http(method,path,body,expected=method==='POST'?201:200,auth=token) {
    const outcome=await request(method,path,body,auth);
    assert.equal(outcome.status,expected,method+' '+path);
    return outcome.body;
  }
  const productPath=product=>'/admin/products/'+product.id;
  const customerPath=customer=>'/admin/customers/'+customer.id;
  const entPath=(customer,ent)=>customerPath(customer)+'/entitlements'+(ent?'/'+ent.id:'');
  const policyPath=(customer,key)=>customerPath(customer)+'/api-keys/'+key.id+'/policy';
  const modelPath=(product,model)=>productPath(product)+'/models'+(model?'/'+model.id:'');
  const mappingPath=(source,model)=>'/admin/sources/'+source.id+'/model-mappings'+(model?'/'+model.id:'');
  const versionPath=(plan,version)=>'/admin/plans/'+plan.id+'/versions'+(version?'/'+version.id:'');
  const sourcePath=customer=>customerPath(customer)+'/sources';
  const source=(name,models)=>http('POST','/admin/sources',{
    name,provider:'mock',baseUrl:process.env.UPSTREAM_BASE_URL,apiKey:'synthetic-source-'+name,models
  });
  const map=(source,model,upstream)=>http('POST',mappingPath(source),{productModelId:model.id,upstreamModelId:upstream});
  const model=(product,publicModelId)=>http('POST',modelPath(product),{publicModelId,protocol});
  const tariff=(product,model,version,rate)=>http('POST',modelPath(product,model)+'/tariffs',{
    version,inputRateUnits:rate,outputRateUnits:'500000'
  });
  const terms=(rights,credits=100n,days=7)=>({
    creditUnits:(credits*M).toString(),durationSeconds:days*86400,priceAmount:'10',currency:'XTR',
    modelRights:rights.map(([model,tariff])=>({productModelId:model.id,tariffId:tariff.id}))
  });
  const grantBody=(version,operationReference,activate=false)=>({planVersionId:version.id,operationReference,reason:'Synthetic grant',activate});
  const grant=(customer,version,operation,activate=false,expected=201)=>
    http('POST',entPath(customer),grantBody(version,operation,activate),expected);
  const adjustment=(ent,operationReference,deltaUnits,expected=201)=>http('POST',entPath(c1,ent)+'/adjustments',{
    operationReference,deltaUnits:deltaUnits.toString(),reason:'Synthetic adjustment'
  },expected);
  const select=(key,model,units=1n,customer=c1)=>selector.select({
    customerId:customer.id,apiKeyId:key.id,publicModelId:model.public_model_id,cost:{requiredUnits:units}
  });
  const reserve=(ent,key,amount,model=m1,tariff=t1)=>engine.reserveCredit(ent.id,key,model.id,tariff.id,amount);
  const ledger=ent=>http('GET',entPath(c1,ent)+'/ledger');
  async function balances(ent,posted,held) {
    const row=await http('GET',entPath(c1,ent));
    assert.deepEqual([row.balance_units,row.reserved_units,row.available_units],[posted,held,posted-held].map(String));
    assert.deepEqual(await engine.checkConsistency(ent.id),{balance_matches:true,reservations_match:true});
    return row;
  }
  const lockEnt=(ent,patterns,ops)=>whileLocked(pool,'SELECT id FROM entitlements WHERE id=$1 FOR UPDATE',[ent.id],patterns,ops);
  const statusCount=(outcomes,status)=>outcomes.filter(item=>item.status===status).length;
  const auditCount=async action=>(await pool.query('SELECT count(*)::int AS n FROM admin_audit_logs WHERE action=$1',[action])).rows[0].n;

  try {
    await pool.query(`CREATE ROLE source_admin LOGIN NOINHERIT PASSWORD '${rolePassword}';
      CREATE ROLE gateway_runtime LOGIN NOINHERIT PASSWORD '${rolePassword}'; CREATE ROLE catalog_observer NOLOGIN`);
    const roleFiles=['deploy/least-privilege.sql','deploy/source-admin-privileges.sql'];
    const scripts=await Promise.all(roleFiles.map(file=>readFile(file,'utf8')));
    for (const script of [...scripts,...scripts]) await pool.query(script);
    adminPool=new Pool({connectionString:urlFor('source_admin')});
    gatewayPool=new Pool({connectionString:urlFor('gateway_runtime')});
    Object.assign(process.env,{DATABASE_URL:urlFor('gateway_runtime'),ADMIN_DATABASE_URL:urlFor('source_admin')});
    const {bootstrapAdmin}=await import('../dist/admin/auth.js');
    const login='catalog@example.test',password='Synthetic-catalog-login-password';
    actor=(await bootstrapAdmin(pool,login,password)).id;
    const {createApp}=await import('../dist/application.js');
    const {CreditEngine}=await import('../dist/catalog/credit.js');
    const {PackageSelectionService}=await import('../dist/catalog/selection.js');
    app=await createApp();
    await app.listen(0,'127.0.0.1');
    base=await app.getUrl();
    token=(await http('POST','/admin/auth/login',{login,password},201,null)).token;
    engine=new CreditEngine(pool);
    selector=app.get(PackageSelectionService);

    await t.test('every Task 1.3 route requires an Admin session',async()=>{
      const id='00000000-0000-4000-8000-000000000001';
      const routes=[
        ['POST',`/admin/products`],
        ['GET',`/admin/products`],
        ['GET',`/admin/products/${id}`],
        ['PATCH',`/admin/products/${id}`],
        ['POST',`/admin/products/${id}/models`],
        ['GET',`/admin/products/${id}/models`],
        ['PATCH',`/admin/products/${id}/models/${id}`],
        ['GET',`/admin/sources/${id}/model-mappings`],
        ['POST',`/admin/sources/${id}/model-mappings`],
        ['PATCH',`/admin/sources/${id}/model-mappings/${id}`],
        ['POST',`/admin/products/${id}/models/${id}/tariffs`],
        ['GET',`/admin/products/${id}/models/${id}/tariffs`],
        ['POST',`/admin/products/${id}/plans`],
        ['GET',`/admin/products/${id}/plans`],
        ['GET',`/admin/plans/${id}`],
        ['PATCH',`/admin/plans/${id}`],
        ['POST',`/admin/plans/${id}/versions`],
        ['GET',`/admin/plans/${id}/versions`],
        ['GET',`/admin/plans/${id}/versions/${id}`],
        ['POST',`/admin/plans/${id}/versions/${id}/retire`],
        ['POST',`/admin/customers/${id}/entitlements`],
        ['GET',`/admin/customers/${id}/entitlements`],
        ['GET',`/admin/customers/${id}/entitlements/${id}`],
        ['POST',`/admin/customers/${id}/entitlements/${id}/activate`],
        ['POST',`/admin/customers/${id}/entitlements/${id}/revoke`],
        ['GET',`/admin/customers/${id}/entitlements/${id}/ledger`],
        ['POST',`/admin/customers/${id}/entitlements/${id}/adjustments`],
        ['PATCH',`/admin/customers/${id}/api-keys/${id}/policy`],
      ];
      for (const [method,path] of routes) await http(method,path,undefined,401,null);
    });

    await t.test('catalog rejects invalid DTOs, duplicate IDs, parent mismatches and unauthenticated access',async()=>{
      await http('GET','/admin/products',undefined,401,null);
      await http('GET','/admin/products',undefined,401,'invalid-session');
      await http('GET','/admin/products?limit=101',undefined,400);
      p1=await http('POST','/admin/products',{code:'P001',name:'Codex-like synthetic API'});
      p2=await http('POST','/admin/products',{code:'P002',name:'Antigravity-like synthetic API'});
      await http('POST','/admin/products',{code:'P001',name:'Duplicate'},409);
      await http('POST','/admin/products',{code:'bad code',name:'Malformed'},400);
      assert.equal((await http('GET','/admin/products?limit=1')).data.length,1);
      assert.equal((await http('GET',productPath(p1))).code,'P001');
      assert.equal((await http('PATCH',productPath(p1),{description:'Synthetic test'})).description,'Synthetic test');
      await http('PATCH',productPath(p1),{code:'RENAME'},400);
      m1=await model(p1,'synthetic-codex-standard');
      m2=await model(p1,'synthetic-codex-advanced');
      m3=await model(p2,'synthetic-antigravity-standard');
      await http('POST',modelPath(p2),{publicModelId:m1.public_model_id,protocol},409);
      await http('POST',modelPath(p2),{publicModelId:'synthetic-incompatible',protocol:'UNSUPPORTED'},400);
      await http('POST','/admin/products/'+randomUUID()+'/models',{publicModelId:'synthetic-orphan',protocol},404);
      await http('PATCH',modelPath(p2,m1),{status:'DISABLED'},404);
      assert.equal((await http('GET',modelPath(p1))).data.length,2);
      const audit=await http('GET','/admin/audit-logs?action=PRODUCT_CREATE');
      assert.equal(audit.data.length,2);
      assert.ok(audit.data.every(row=>row.admin_id===actor));
    });

    await t.test('immutable publication links only complete same-Product rights to exact tariffs',async()=>{
      t1=await tariff(p1,m1,1,'1000000');
      t2=await tariff(p1,m2,1,'0');
      t3=await tariff(p2,m3,1,'9007199254740993');
      assert.equal(t3.input_rate_units,'9007199254740993');
      await http('POST',modelPath(p1,m1)+'/tariffs',{version:1,inputRateUnits:'42',outputRateUnits:'9'},409);
      await http('POST',modelPath(p1,m1)+'/tariffs',{version:2,inputRateUnits:42,outputRateUnits:'9'},400);
      await http('GET',modelPath(p2,m1)+'/tariffs',undefined,404);
      assert.equal((await http('GET',modelPath(p1,m1)+'/tariffs')).data[0].id,t1.id);
      basic=await http('POST',productPath(p1)+'/plans',{code:'BASIC',name:'Codex Basic'});
      pro=await http('POST',productPath(p1)+'/plans',{code:'PRO',name:'Codex Pro'});
      other=await http('POST',productPath(p2)+'/plans',{code:'BASIC',name:'Antigravity Basic'});
      await http('POST',productPath(p1)+'/plans',{code:'BASIC',name:'Duplicate'},409);
      await http('POST',versionPath(basic),terms([]),400);
      await http('POST',versionPath(basic),terms([[m1,t1],[m1,t1]]),400);
      await http('POST',versionPath(basic),terms([[m1,t2]]),400);
      await http('POST',versionPath(basic),terms([[m3,t3]]),400);
      v1=await http('POST',versionPath(basic),terms([[m1,t1]]));
      v2=await http('POST',versionPath(pro),terms([[m1,t1],[m2,t2]],500n,30));
      v3=await http('POST',versionPath(other),terms([[m3,t3]],200n,30));
      assert.equal(v2.model_rights.length,2);
      assert.equal(v3.model_rights[0].inputRateUnits,'9007199254740993');
      assert.equal((await http('GET','/admin/plans/'+basic.id)).current_version_id,v1.id);
      assert.equal((await http('GET',productPath(p1)+'/plans')).data.length,2);
      await http('GET',versionPath(other,v2),undefined,404);
      for (const sql of [
        'UPDATE plan_versions SET credit_units=1 WHERE id=$1',
        'DELETE FROM plan_version_models WHERE plan_version_id=$1',
        'UPDATE model_tariffs SET input_rate_units=1 WHERE id=$1'
      ]) await assert.rejects(pool.query(sql,[sql.includes('model_tariffs')?t1.id:v1.id]),financeConflict);
    });

    await t.test('explicit mappings validate declared capability and activation waits for all required Sources',async()=>{
      c1=await http('POST','/admin/customers',{name:'C001'});
      c2=await http('POST','/admin/customers',{name:'C002'});
      k1=await http('POST',customerPath(c1)+'/api-keys',{});
      k2=await http('POST',customerPath(c1)+'/api-keys',{});
      assert.equal(k1.live_gateway_policy_enforced,true);
      assert.equal(k1.policy_type,'UNIVERSAL');
      await http('GET','/admin/products',undefined,401,k1.apiKey);
      s1=await source('S001',['up-standard','up-advanced']);
      s2=await source('S002',['up-other']);
      s3=await source('S003',['replacement-standard','replacement-advanced']);
      s4=await source('S004',['up-standard']);
      await http('POST',mappingPath(s1),{productModelId:m1.id,upstreamModelId:'unsupported'},400);
      await http('POST',mappingPath(s1),{productModelId:m1.id,upstreamModelId:'up-standard',protocol:'OTHER'},400);
      await map(s1,m1,'up-standard');
      await map(s1,m2,'up-advanced');
      await map(s2,m3,'up-other');
      await map(s3,m1,'replacement-standard');
      await map(s3,m2,'replacement-advanced');
      await map(s4,m1,'up-standard');
      await http('POST',mappingPath(s1),{productModelId:m1.id,upstreamModelId:'up-standard'},409);
      assert.equal((await http('GET',mappingPath(s1))).data.length,2);
      pending=await grant(c1,v2,'pending-start');
      assert.equal(pending.status,'PENDING_ACTIVATION');
      assert.equal(pending.balance_units,'0');
      assert.equal(pending.expires_at,null);
      assert.equal(pending.model_rights.every(right=>!right.hasSourceCoverage),true);
      await assert.rejects(reserve(pending,'pending',1n),financeConflict);
      await adjustment(pending,'pending-credit',1n,409);
      await http('POST',entPath(c1,pending)+'/activate',{},409);
      const grants=await auditCount('ENTITLEMENT_GRANT');
      await grant(c1,v2,'immediate-without-source',true,409);
      assert.equal(await auditCount('ENTITLEMENT_GRANT'),grants);
      const first=await http('POST',sourcePath(c1),{sourceId:s1.id});a1=first;
      a2=await http('POST',sourcePath(c1),{sourceId:s2.id});
      await http('POST',sourcePath(c2),{sourceId:s4.id});
      await http('PATCH',customerPath(c2),{active:false});
      await grant(c2,v1,'inactive',false,409);
      await http('PATCH',customerPath(c2),{active:true});
      await grant(c1,{id:randomUUID()},'missing-version',false,404);
      await assert.rejects(pool.query(`INSERT INTO plan_versions(plan_id,product_id,version,credit_units,duration_seconds,price_amount,currency,publication_status)
        VALUES($1,$2,99,1,1,0,'XTR','PUBLISHED')`,[basic.id,p1.id]),financeConflict);

      e1=await grant(c1,v1,'grant-basic',true);
      e2=await grant(c1,v2,'grant-pro',true);
      e3=await grant(c1,v3,'grant-other',true);
      c2e=await grant(c2,v1,'grant-basic',true);
      assert.equal(e1.credit_units,(100n*M).toString());
      assert.equal(Date.parse(e1.expires_at)-Date.parse(e1.starts_at),7*86400_000);
      assert.equal(e1.activated_at,e1.starts_at);
      assert.equal(e1.model_rights[0].hasSourceCoverage,true);
      assert.notEqual(c2e.id,e1.id);
      const replay=await grant(c1,v1,' grant-basic ',true);
      assert.equal(replay.id,e1.id);
      await grant(c1,v2,'grant-basic',true,409);
      for (const [ent,amount] of [[e1,100n],[e2,500n],[e3,200n]]) {
        const {data}=await ledger(ent);
        assert.deepEqual(data.map(row=>[row.event_type,row.delta_units]),[['GRANT',(amount*M).toString()]]);
      }
      await http('GET',entPath(c2,e1),undefined,404);
      await http('GET',entPath(c2,e1)+'/ledger',undefined,404);
    });

    await t.test('selection and live discovery enforce model rights and the policy matrix',async()=>{
      assert.equal((await select(k1,m1)).entitlementId,e1.id);
      assert.equal((await select(k1,m2)).entitlementId,e2.id);
      assert.equal((await select(k1,m3)).entitlementId,e3.id);
      assert.equal((await select(k1,m1)).sourceId,s1.id);
      assert.equal((await select(k1,m3)).assignmentId,a2.id);
      assert.equal((await select(k1,m1,M,c2)).reason,'KEY_INELIGIBLE');
      assert.equal((await select(k1,{public_model_id:'unknown'})).reason,'MODEL_UNAVAILABLE');
      const restricted={policyType:'RESTRICTED',preferredEntitlementId:e2.id,autoSwitch:false};
      await http('PATCH',policyPath(c1,k2),{...restricted,autoSwitch:true},400);
      await http('PATCH',policyPath(c1,k2),{...restricted,preferredEntitlementId:null},400);
      await http('PATCH',policyPath(c1,k2),{policyType:'UNIVERSAL',autoSwitch:false},400);
      await http('PATCH',policyPath(c1,k2),{...restricted,preferredEntitlementId:c2e.id},409);
      await http('PATCH',policyPath(c2,k2),restricted,404);
      await assert.rejects(pool.query('UPDATE api_keys SET preferred_entitlement_id=$2 WHERE id=$1',[k2.id,c2e.id]),{code:'23503'});
      const result=await http('PATCH',policyPath(c1,k2),restricted);
      assert.equal(result.live_gateway_policy_enforced,true);
      assert.equal((await select(k2,m1)).entitlementId,e2.id);
      assert.equal((await select(k2,m3)).reason,'NO_ELIGIBLE_PACKAGE');
      const preference={policyType:'UNIVERSAL',preferredEntitlementId:e2.id,autoSwitch:true};
      await http('PATCH',policyPath(c1,k1),preference);
      assert.equal((await select(k1,m1)).entitlementId,e2.id);
      assert.equal((await select(k1,m3)).entitlementId,e3.id);
      await http('PATCH',policyPath(c1,k1),{...preference,autoSwitch:false});
      assert.equal((await select(k1,m3)).reason,'NO_ELIGIBLE_PACKAGE');
      const keys=(await http('GET',customerPath(c1)+'/api-keys')).data;
      assert.equal(keys.find(row=>row.id===k1.id).preferred_entitlement_id,e2.id);
      assert.ok(keys.every(row=>row.live_gateway_policy_enforced===true && !row.key_hash && !row.apiKey));
      await http('PATCH',policyPath(c1,k1),{policyType:'UNIVERSAL',autoSwitch:true});
      const live=await http('GET','/v1/models',undefined,200,k2.apiKey);
      assert.deepEqual(live.data.map(m=>m.id),[m1.public_model_id,m2.public_model_id].sort());
      assert.equal((await pool.query('SELECT count(*) FROM api_requests')).rows[0].count,'0');
      await balances(e2,500n*M,0n);
    });

    await t.test('earliest expiry, creation and stable IDs break selection ties',async()=>{
      const tie=await grant(c1,v1,'tie-fixture',true);
      await pool.query(`UPDATE entitlements e SET starts_at=first.starts_at,activated_at=first.activated_at,expires_at=first.expires_at
        FROM entitlements first WHERE e.id=$1 AND first.id=$2`,[tie.id,e1.id]);
      assert.equal((await select(k1,m1)).entitlementId,e1.id);
      await pool.query(`UPDATE entitlements e SET created_at=first.created_at FROM entitlements first
        WHERE e.id=$1 AND first.id=$2`,[tie.id,e1.id]);
      assert.equal((await select(k1,m1)).entitlementId,[e1.id,tie.id].sort()[0]);
      const holds=await lockEnt(tie,['SELECT * FROM public.catalog_reserve%'],[
        ()=>reserve(tie,'example-hold-a',80n*M),()=>reserve(tie,'example-hold-b',80n*M)
      ]);
      assert.equal(statusCount(holds,'fulfilled'),1);
      await balances(tie,100n*M,80n*M);
      await engine.settleReservation(holds.find(row=>row.status==='fulfilled').value.request_reference,50n*M);
      await balances(tie,50n*M,0n);
      assert.equal((await ledger(tie)).data.length,2);
      await http('POST',entPath(c1,tie)+'/revoke',{reason:'Close tie fixture'});
    });

    await t.test('activation and manual grant replay under real concurrent lock contention',async()=>{
      const grants=await auditCount('ENTITLEMENT_GRANT');
      const simultaneous=await whileLocked(pool,'SELECT id FROM clients WHERE id=$1 FOR UPDATE',[c1.id],[
        'SELECT public.catalog_grant%'
      ],[()=>grant(c1,v1,'parallel-grant'),()=>grant(c1,v1,'parallel-grant')]);
      assert.equal(statusCount(simultaneous,'fulfilled'),2);
      assert.equal(simultaneous[0].value.id,simultaneous[1].value.id);
      assert.equal(await auditCount('ENTITLEMENT_GRANT'),grants+1);
      const activations=await auditCount('ENTITLEMENT_ACTIVATE');
      const activate=()=>http('POST',entPath(c1,pending)+'/activate',{});
      const activated=await lockEnt(pending,['SELECT public.catalog_activate%'],[activate,activate]);
      assert.equal(statusCount(activated,'fulfilled'),2);
      assert.equal(activated[0].value.expires_at,activated[1].value.expires_at);
      assert.equal((await ledger(pending)).data.length,1);
      assert.equal(await auditCount('ENTITLEMENT_ACTIVATE'),activations+1);
      await http('POST',entPath(c1,pending)+'/revoke',{reason:'Retire synthetic fixture'});
      assert.equal((await select(k1,m2)).entitlementId,e2.id);
    });

    await t.test('settlement and adjustment preserve exact amounts, audit and replay invariants',async()=>{
      const held=await reserve(e1,'request-basic',10n*M);
      assert.equal(held.status,'HELD');
      await balances(e1,100n*M,10n*M);
      assert.equal((await ledger(e1)).data.length,1);
      await assert.rejects(reserve(e1,'request-basic',11n*M),duplicateConflict);
      await assert.rejects(reserve(e2,'request-basic',10n*M),duplicateConflict);
      await assert.rejects(reserve(c2e,'request-basic',10n*M),duplicateConflict);
      await assert.rejects(reserve(e1,'unrelated-tariff',1n,m1,t2),financeConflict);
      await assert.rejects(engine.settleReservation('request-basic',11n*M),financeConflict);
      assert.equal((await reserve(e1,'request-basic',10n*M)).status,'HELD');
      await adjustment(e1,'reserved-credit',-95n*M,409);
      const settled=await engine.settleReservation('request-basic',6n*M);
      assert.equal(settled.settled_units,(6n*M).toString());
      assert.equal((await engine.settleReservation('request-basic',6n*M)).id,settled.id);
      await assert.rejects(engine.settleReservation('request-basic',5n*M),duplicateConflict);
      await assert.rejects(engine.releaseReservation('request-basic'),duplicateConflict);
      assert.equal((await reserve(e1,'request-basic',10n*M)).status,'SETTLED');
      await balances(e1,94n*M,0n);
      assert.deepEqual((await ledger(e1)).data.map(row=>[row.event_type,row.delta_units]),[
        ['USAGE_DEBIT',(-6n*M).toString()],['GRANT',(100n*M).toString()]
      ]);

      const expiry=(await balances(e1,94n*M,0n)).expires_at;
      await adjustment(e1,'unfunded',-95n*M,409);
      const change=await adjustment(e1,'drain-basic',-94n*M);
      assert.equal((await adjustment(e1,' drain-basic ',-94n*M)).id,change.id);
      await adjustment(e1,'drain-basic',-93n*M,409);
      assert.equal((await balances(e1,0n,0n)).lifecycle_condition,'EXHAUSTED');
      assert.equal((await select(k1,m1)).entitlementId,e2.id);
      assert.equal((await select(k1,m1,501n*M)).reason,'NO_ELIGIBLE_PACKAGE');
      assert.equal((await balances(e2,500n*M,0n)).expires_at,e2.expires_at);
      await adjustment(e1,'restore-basic',2n*M);
      assert.equal((await balances(e1,2n*M,0n)).expires_at,expiry);
      assert.equal((await select(k1,m1,3n*M)).entitlementId,e2.id);
      await http('PATCH',policyPath(c1,k1),{policyType:'UNIVERSAL',preferredEntitlementId:e1.id,autoSwitch:true});
      assert.equal((await select(k1,m1,3n*M)).entitlementId,e2.id);
      assert.equal((await http('GET',customerPath(c1)+'/api-keys')).data.find(row=>row.id===k1.id).preferred_entitlement_id,e1.id);
      await http('PATCH',policyPath(c1,k1),{policyType:'UNIVERSAL',autoSwitch:true});
    });

    await t.test('concurrent keys share one balance; no overspend or double terminal mutation',async()=>{
      const preferred={policyType:'UNIVERSAL',preferredEntitlementId:e2.id,autoSwitch:true};
      await http('PATCH',policyPath(c1,k1),preferred);
      const choices=await Promise.all([select(k1,m1,400n*M),select(k2,m1,400n*M)]);
      assert.ok(choices.every(choice=>choice.entitlementId===e2.id));
      const holds=await lockEnt(e2,['SELECT * FROM public.catalog_reserve%'],[
        ()=>reserve(e2,'shared-k1',400n*M),()=>reserve(e2,'shared-k2',400n*M)
      ]);
      assert.equal(statusCount(holds,'fulfilled'),1);
      assert.equal(holds.find(row=>row.status==='rejected').reason.code,'23514');
      const winner=holds.find(row=>row.status==='fulfilled').value.request_reference;
      await balances(e2,500n*M,400n*M);
      const settle=()=>engine.settleReservation(winner,50n*M);
      const settlements=await lockEnt(e2,['SELECT * FROM public.catalog_finish_reservation%'],[settle,settle]);
      assert.equal(statusCount(settlements,'fulfilled'),2);
      assert.equal(settlements[0].value.id,settlements[1].value.id);
      await balances(e2,450n*M,0n);

      const duplicate=()=>reserve(e2,'replay-hold',10n*M);
      const replays=await lockEnt(e2,['SELECT * FROM public.catalog_reserve%'],[duplicate,duplicate]);
      assert.equal(statusCount(replays,'fulfilled'),2);
      assert.equal(replays[0].value.id,replays[1].value.id);
      await balances(e2,450n*M,10n*M);
      const terminal=await lockEnt(e2,['SELECT * FROM public.catalog_finish_reservation%'],[
        ()=>engine.settleReservation('replay-hold',0n),()=>engine.releaseReservation('replay-hold')
      ]);
      assert.equal(statusCount(terminal,'fulfilled'),1);
      assert.equal(terminal.find(row=>row.status==='rejected').reason.code,'23505');
      await balances(e2,450n*M,0n);

      await reserve(e2,'release-idempotent',3n*M);
      const released=await engine.releaseReservation('release-idempotent');
      assert.equal((await engine.releaseReservation('release-idempotent')).id,released.id);
      assert.equal((await reserve(e2,'release-idempotent',3n*M)).status,'RELEASED');
      await assert.rejects(engine.settleReservation('release-idempotent',0n),duplicateConflict);
      await reserve(e2,'zero-charge',1n);
      assert.equal((await engine.settleReservation('zero-charge',0n)).settled_units,'0');
      assert.equal((await ledger(e2)).data.length,2);

      const race=await lockEnt(e2,['SELECT public.catalog_adjust%','SELECT * FROM public.catalog_reserve%'],[
        ()=>request('POST',entPath(c1,e2)+'/adjustments',{operationReference:'race-adjust',deltaUnits:(-400n*M).toString(),reason:'Race'}),
        ()=>reserve(e2,'race-reserve',400n*M)
      ]);
      assert.equal(race[0].status,'fulfilled');
      if (race[0].value.status===201) {
        assert.equal(race[1].reason.code,'23514');
        await balances(e2,50n*M,0n);
        await adjustment(e2,'restore-competition',400n*M);
      } else {
        assert.equal(race[0].value.status,409);
        assert.equal(race[1].status,'fulfilled');
        await balances(e2,450n*M,400n*M);
        await engine.releaseReservation('race-reserve');
      }
      await balances(e2,450n*M,0n);
      const issued=await http('POST',customerPath(c1)+'/api-keys',{label:'extra technical key'});
      await http('POST',customerPath(c1)+'/api-keys/'+issued.id+'/revoke',{});
      await balances(e2,450n*M,0n);
      assert.equal((await select(issued,m1)).reason,'KEY_INELIGIBLE');
      await http('PATCH',policyPath(c1,k1),{policyType:'UNIVERSAL',autoSwitch:true});
    });

    await t.test('expiry and revocation block new holds but preserve previously accepted reservations',async()=>{
      const expiring=await grant(c1,v1,'expiry-fixture',true);
      await reserve(expiring,'expired-hold',8n*M);
      await pool.query(`UPDATE entitlements SET starts_at=starts_at-interval '8 days',
        activated_at=activated_at-interval '8 days',expires_at=expires_at-interval '8 days' WHERE id=$1`,[expiring.id]);
      assert.equal((await balances(expiring,100n*M,8n*M)).lifecycle_condition,'EXPIRED');
      await assert.rejects(reserve(expiring,'too-late',1n),financeConflict);
      await adjustment(expiring,'expired-adjust',1n,409);
      await engine.settleReservation('expired-hold',8n*M);
      await balances(expiring,92n*M,0n);

      const revoked=await grant(c1,v1,'revocation-fixture',true);
      await reserve(revoked,'revoked-held',5n*M);
      const race=await lockEnt(revoked,['SELECT public.catalog_revoke%','SELECT * FROM public.catalog_reserve%'],[
        ()=>http('POST',entPath(c1,revoked)+'/revoke',{reason:'Synthetic cancellation'}),
        ()=>reserve(revoked,'revoked-race',7n*M)
      ]);
      assert.equal(race[0].status,'fulfilled');
      if (race[1].status==='fulfilled') await engine.releaseReservation('revoked-race');
      else assert.equal(race[1].reason.code,'23514');
      await assert.rejects(reserve(revoked,'after-revocation',1n),financeConflict);
      await adjustment(revoked,'revoked-adjust',1n,409);
      await engine.settleReservation('revoked-held',3n*M);
      assert.equal((await balances(revoked,97n*M,0n)).status,'REVOKED');
      await http('PATCH',policyPath(c1,k1),{policyType:'UNIVERSAL',preferredEntitlementId:expiring.id,autoSwitch:false});
      assert.equal((await select(k1,m1)).reason,'NO_ELIGIBLE_PACKAGE');
      await http('PATCH',policyPath(c1,k1),{policyType:'UNIVERSAL',preferredEntitlementId:revoked.id,autoSwitch:true});
      assert.equal((await select(k1,m1)).entitlementId,e1.id);
      await http('PATCH',policyPath(c1,k1),{policyType:'UNIVERSAL',autoSwitch:true});
    });

    await t.test('replacement preserves prior coverage while allowing security actions and unrelated gaps',async()=>{
      const external=await source('External',['up-standard']);
      await pool.query("UPDATE sources SET source_type='EXTERNAL_PURCHASED' WHERE id=$1",[external.id]);
      await map(external,m1,'up-standard');
      await http('POST',sourcePath(c1),{sourceId:external.id,priority:-100});
      assert.equal((await select(k1,m1)).sourceId,s1.id);
      await pool.query("UPDATE sources SET supported_models=ARRAY['up-advanced'] WHERE id=$1",[s1.id]);
      assert.equal((await select(k1,m1)).sourceId,external.id);
      await pool.query("UPDATE sources SET supported_models=ARRAY['up-standard','up-advanced'] WHERE id=$1",[s1.id]);

      const bad=await source('Partial',['up-standard']);
      await map(bad,m1,'up-standard');
      await http('PATCH',mappingPath(s1,m2),{active:false},409);
      await http('POST',sourcePath(c1)+'/'+a1.id+'/replace',{sourceId:bad.id},409);
      await http('POST',sourcePath(c1)+'/'+a1.id+'/replace',{sourceId:s4.id},409);
      assert.equal((await select(k1,m2)).sourceId,s1.id);

      await http('POST',sourcePath(c1)+'/'+a2.id+'/end',{});
      assert.equal((await select(k1,m3)).reason,'NO_ELIGIBLE_PACKAGE');
      assert.equal((await http('GET',entPath(c1,e3))).model_rights[0].hasSourceCoverage,false);
      const waiting=await grant(c1,v2,'replacement-activation');
      const results=await whileLocked(pool,'SELECT pg_advisory_xact_lock(725190133)',[],[
        'SELECT public.catalog_activate%','SELECT pg_advisory_xact_lock(725190133)'
      ],[
        ()=>http('POST',entPath(c1,waiting)+'/activate',{}),
        ()=>http('POST',sourcePath(c1)+'/'+a1.id+'/replace',{sourceId:s3.id})
      ]);
      assert.equal(statusCount(results,'fulfilled'),2);
      const replacement=results[1].value;
      assert.equal((await select(k1,m1)).sourceId,s3.id);
      assert.equal((await select(k1,m2)).assignmentId,replacement.id);
      assert.equal((await select(k1,m2)).upstreamModelId,'replacement-advanced');
      assert.doesNotMatch(JSON.stringify(await select(k1,m2)),/credential|nonce|auth_tag|fingerprint/);
      await http('POST',sourcePath(c2),{sourceId:s1.id},409);
      await http('POST',entPath(c1,waiting)+'/revoke',{reason:'Close replacement fixture'});
      await http('POST','/admin/sources/'+s2.id+'/disable',{});
      assert.equal((await select(k1,m3)).reason,'NO_ELIGIBLE_PACKAGE');
      const keys=(await http('GET',customerPath(c1)+'/api-keys')).data;
      assert.ok(keys.some(row=>row.id===k1.id));
      assert.ok(keys.some(row=>row.id===k2.id && row.preferred_entitlement_id===e2.id));
      await balances(e1,2n*M,0n);
      await balances(e2,450n*M,0n);
      await balances(e3,200n*M,0n);
      assert.equal((await http('PATCH',mappingPath(s1,m2),{active:false})).active,false);
      await http('PATCH',modelPath(p1,m2),{status:'DISABLED'});
      assert.equal((await select(k1,m2)).reason,'MODEL_UNAVAILABLE');
      assert.equal((await http('GET',versionPath(pro,v2))).model_rights.length,2);
      await http('PATCH',modelPath(p1,m2),{status:'ACTIVE'});
    });

    await t.test('concurrent publication preserves purchased terms and selection uses each candidate tariff',async()=>{
      const newTariff=await tariff(p1,m1,2,'9223372036854775807');
      const publish=()=>http('POST',versionPath(basic),terms([[m1,newTariff]],150n,1));
      const versions=await whileLocked(pool,'SELECT pg_advisory_xact_lock(725190133)',[],['SELECT public.catalog_publish_plan%'],[publish,publish]);
      assert.equal(statusCount(versions,'fulfilled'),2);
      const history=(await http('GET',versionPath(basic))).data;
      assert.deepEqual(history.map(item=>[item.version,item.publication_status]),[[3,'PUBLISHED'],[2,'RETIRED'],[1,'RETIRED']]);
      await grant(c1,v1,'past-version',false,409);
      const historical=await http('GET',versionPath(basic,v1));
      assert.equal(historical.credit_units,(100n*M).toString());
      assert.equal(historical.model_rights[0].tariffId,t1.id);
      const newer=await grant(c1,history[0],'current-version',true);
      assert.equal(newer.credit_units,(150n*M).toString());
      assert.equal(newer.model_rights[0].tariffId,newTariff.id);
      assert.equal((await select(k1,m1)).entitlementId,newer.id);
      const perTariff=await selector.select({
        customerId:c1.id,apiKeyId:k1.id,publicModelId:m1.public_model_id,cost:{tokens:{inputTokens:'2000000',outputTokens:'0'}}
      });
      assert.equal(perTariff.entitlementId,e1.id);
      assert.equal(perTariff.tariffId,t1.id);
      assert.equal(perTariff.requiredUnits,'2000000');
      const zero=await selector.select({
        customerId:c1.id,apiKeyId:k1.id,publicModelId:m2.public_model_id,cost:{tokens:{inputTokens:'1',outputTokens:'0'}}
      });
      assert.equal(zero.requiredUnits,'1');
      assert.equal(zero.tariffId,t2.id);
      await http('POST',versionPath(basic,history[0])+'/retire',{});
      await grant(c1,history[0],'explicitly-retired',false,409);
      assert.equal((await select(k1,m1)).entitlementId,newer.id);
      await http('PATCH','/admin/plans/'+pro.id,{name:'Codex Pro historical',status:'RETIRED'});
      await grant(c1,v2,'retired-plan',false,409);
      assert.equal((await http('GET','/admin/plans/'+pro.id)).current_version_id,null);
      assert.equal((await select(k2,m1)).entitlementId,e2.id);
      assert.equal((await http('GET',versionPath(pro,v2))).model_rights[0].tariffId,t2.id);
      await balances(e1,2n*M,0n);
      assert.equal((await ledger(e1)).data.filter(row=>row.event_type==='GRANT').length,1);
    });

    await t.test('a failing Audit or Ledger insert rolls back the entire financial or catalog change',async()=>{
      await pool.query(`CREATE FUNCTION test_catalog_reject() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'Synthetic insertion failure'; END; $$`);
      await pool.query(`CREATE TRIGGER test_catalog_audit_reject BEFORE INSERT ON admin_audit_logs FOR EACH ROW
        WHEN (NEW.action IN ('PRODUCT_CREATE','ENTITLEMENT_GRANT','CREDIT_ADJUSTMENT')) EXECUTE FUNCTION test_catalog_reject()`);
      const prior=await auditCount('CREDIT_ADJUSTMENT');
      await http('POST','/admin/products',{code:'ROLLBACK',name:'Audit failure test'},503);
      assert.equal((await pool.query("SELECT count(*) FROM products WHERE code='ROLLBACK'")).rows[0].count,'0');
      await grant(c1,v3,'failed-audit-grant',false,503);
      assert.equal((await pool.query("SELECT count(*) FROM entitlements WHERE grant_reference='failed-audit-grant'")).rows[0].count,'0');
      await adjustment(e2,'audit-failed-adjust',1n,503);
      await balances(e2,450n*M,0n);
      await pool.query('DROP TRIGGER test_catalog_audit_reject ON admin_audit_logs');
      await pool.query(`CREATE TRIGGER test_catalog_ledger_reject BEFORE INSERT ON credit_ledger FOR EACH ROW
        WHEN (NEW.event_type='ADJUSTMENT') EXECUTE FUNCTION test_catalog_reject()`);
      await adjustment(e2,'ledger-failed-adjust',1n,503);
      await balances(e2,450n*M,0n);
      assert.equal(await auditCount('CREDIT_ADJUSTMENT'),prior);
      await pool.query('DROP TRIGGER test_catalog_ledger_reject ON credit_ledger');
      const audits=await http('GET','/admin/audit-logs?limit=100');
      assert.doesNotMatch(JSON.stringify(audits),/synthetic-source-|key_hash|password_hash|token_hash/);
      assert.ok(audits.data.some(row=>row.action==='ENTITLEMENT_ACTIVATE' && row.admin_id===actor));
    });

    await t.test('restricted roles and effective ACL validation protect immutable commercial and financial history',async()=>{
      const {validateAdminPrivileges,validateGatewayPrivileges}=await import('../dist/admin/privileges.js');
      for (const [restricted,validator] of [[adminPool,validateAdminPrivileges],[gatewayPool,validateGatewayPrivileges]]) {
        await validator(restricted);
        for (const sql of [
          'UPDATE entitlements SET balance_units=0 WHERE false',
          'UPDATE credit_ledger SET delta_units=0 WHERE false',
          'DELETE FROM credit_ledger WHERE false',
          'TRUNCATE TABLE credit_ledger',
          'INSERT INTO credit_ledger DEFAULT VALUES',
          'UPDATE credit_reservations SET status=\'RELEASED\' WHERE false',
          'DELETE FROM plan_version_models WHERE false',
          'UPDATE model_tariffs SET input_rate_units=0 WHERE false',
          'UPDATE plan_versions SET published_at=now() WHERE false',
          'SELECT * FROM public.catalog_reserve(NULL,NULL,NULL,NULL,NULL)',
          'SELECT * FROM public.catalog_finish_reservation(NULL,NULL,NULL)'
        ]) await assert.rejects(restricted.query(sql),{code:'42501'});
      }
      await assert.rejects(adminPool.query('SELECT key_hash FROM api_keys'),{code:'42501'});
      await assert.rejects(adminPool.query('SELECT credential FROM sources'),{code:'42501'});
      await gatewayPool.query('SELECT * FROM products');
      await assert.rejects(gatewayPool.query('UPDATE products SET status=status WHERE false'),{code:'42501'});
      await assert.rejects(gatewayPool.query('SELECT password_hash FROM admin_users'),{code:'42501'});
      await assert.rejects(gatewayPool.query('SELECT token_hash FROM admin_sessions'),{code:'42501'});
      await assert.rejects(gatewayPool.query('SELECT public.catalog_adjust(NULL,NULL,NULL,NULL,NULL,NULL)'),{code:'42501'});
      assert.equal((await pool.query(`SELECT has_function_privilege('catalog_observer',
        'public.catalog_reserve(uuid,text,uuid,uuid,bigint)','EXECUTE') AS ok`)).rows[0].ok,false);
      await assert.rejects(pool.query('DELETE FROM credit_ledger WHERE entitlement_id=$1',[e1.id]),financeConflict);
      await assert.rejects(pool.query("UPDATE credit_reservations SET request_reference='rewritten' WHERE request_reference='request-basic'"),financeConflict);

      await pool.query('GRANT SELECT(balance_units) ON entitlements TO PUBLIC');
      await assert.rejects(validateAdminPrivileges(adminPool),/column privileges/);
      await assert.rejects(validateGatewayPrivileges(gatewayPool),/column privileges/);
      await pool.query(scripts[1]);
      await pool.query('GRANT EXECUTE ON FUNCTION public.catalog_adjust(uuid,uuid,text,bigint,text,uuid) TO source_admin WITH GRANT OPTION');
      await assert.rejects(validateAdminPrivileges(adminPool),/function privileges/);
      await pool.query(scripts[1]);
      await pool.query('GRANT MAINTAIN ON credit_ledger TO gateway_runtime');
      await assert.rejects(validateGatewayPrivileges(gatewayPool),/excessive table/);
      await pool.query(scripts[0]);
      await pool.query('GRANT catalog_observer TO source_admin');
      await assert.rejects(validateAdminPrivileges(adminPool),/must be restricted/);
      await pool.query('REVOKE catalog_observer FROM source_admin');
      await validateAdminPrivileges(adminPool);
      await validateGatewayPrivileges(gatewayPool);
    });
  } finally {
    if (app) await app.close();
    if (adminPool) await adminPool.end();
    if (gatewayPool) await gatewayPool.end();
    await db.close();
  }
});
