const assert=require('node:assert/strict');
const {test}=require('node:test');
const {createServer}=require('node:http');
const {randomUUID,randomBytes}=require('node:crypto');
const {readFile}=require('node:fs/promises');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {Pool}=require('pg');
const {database,provision}=require('./helpers.cjs');
const run=promisify(execFile);

const finance={
  entitlements:'id',credit_ledger:'entitlement_id,entry_no',credit_reservations:'id',
  api_requests:'id',request_billing:'request_id',billing_evidence:'id',billing_resolutions:'request_id',
  admin_audit_logs:'id',plan_versions:'id',plan_version_models:'plan_version_id,product_model_id',model_tariffs:'id',schema_migrations:'version'
};
async function snapshot(pool) {
  return Object.fromEntries(await Promise.all(Object.entries(finance).map(async ([table,order])=>[
    table,(await pool.query('SELECT * FROM public.'+table+' ORDER BY '+order)).rows
  ])));
}

test('Task 1.5.1 maintenance preserves security and historical financial state',async t=>{
  let posts=0;
  const mock=createServer((req,res)=>{if(req.method==='POST')posts++;res.end('{}');});
  let app,db,runtime,admin;
  t.after(async()=>{
    try { await app?.close(); }
    finally {
      try { await Promise.all([runtime?.end(),admin?.end()]); }
      finally {
        try { await db?.close(); }
        finally { mock.closeAllConnections();await new Promise(resolve=>mock.close(resolve)); }
      }
    }
  });
  await new Promise(resolve=>mock.listen(0,'127.0.0.1',resolve));
  const upstream='http://127.0.0.1:'+mock.address().port+'/v1';
  Object.assign(process.env,{UPSTREAM_BASE_URL:upstream,UPSTREAM_API_KEY:'synthetic-maintenance-upstream',
    API_KEY_HASH_SECRET:'synthetic-maintenance-hmac-at-least-32-characters',ALLOWED_MODELS:'staging-mock',
    NODE_ENV:'test',RATE_LIMIT_RPM:'10',BILLING_RECOVERY_INTERVAL_MS:'1000'});
  db=await database({provisionRuntime:false});
  const {pool}=db;
  const sql=(query,args)=>pool.query(query,args);
  const {ConfigService}=await import('@nestjs/config');
  const {ApiKeysRepository}=await import('../dist/api-keys/api-keys.module.js');
  const keys=new ApiKeysRepository({pool},new ConfigService(process.env));
  const fixture={get:()=>keys};
  const {bootstrapAdmin}=await import('../dist/admin/auth.js');
  const login='maintenance@example.test',adminPassword='Synthetic-maintenance-admin';
  const actor=(await bootstrapAdmin(pool,login,adminPassword)).id;
  const a=await provision(fixture,pool,'Historical customer');
  const b=await provision(fixture,pool,'Other customer');
  const r=(await sql(`SELECT a.id AS assignment,s.id AS source,e.id AS ent,p.*
    FROM source_assignments a JOIN sources s ON s.id=a.source_id JOIN entitlements e ON e.client_id=a.client_id
    JOIN plan_version_models p ON p.plan_version_id=e.plan_version_id WHERE a.client_id=$1`,[a.clientId])).rows[0];
  const admit=async timeout=>(await sql('SELECT * FROM public.billing_admit($1,$2,$3,$4,$5,$6,$7,$8,50,16,1000,$9,$10,$11)',[
    randomUUID(),a.clientId,a.id,r.ent,r.product_model_id,r.tariff_id,r.source,r.assignment,randomUUID(),timeout,[upstream]
  ])).rows[0];
  const settled=await admit(10000);
  await sql('SELECT public.billing_claim($1,$2)',[settled.request_id,settled.execution_id]);
  await sql("SELECT public.billing_observe($1,$2,'JSON',3,2,'synthetic')",[settled.request_id,settled.execution_id]);
  await sql("SELECT public.billing_finish($1,'completed',200,1,NULL)",[settled.request_id]);
  const interrupted=await admit(10000);
  await sql('SELECT public.billing_claim($1,$2)',[interrupted.request_id,interrupted.execution_id]);
  await sql("SELECT public.billing_finish($1,'incomplete',200,1,NULL)",[interrupted.request_id]);
  const waived=await admit(500);
  await sql('SELECT public.billing_claim($1,$2)',[waived.request_id,waived.execution_id]);
  await sql("SELECT public.billing_finish($1,'incomplete',200,1,NULL)",[waived.request_id]);
  await sql('SELECT pg_sleep(greatest(0,extract(epoch FROM (execution_deadline-clock_timestamp())))) FROM request_billing WHERE request_id=$1',[waived.request_id]);
  await sql("SELECT public.billing_resolve($1,$2,'historical-fixture-waiver','WAIVE_UNRESOLVED_CHARGE','Synthetic prior decision','historical-fixture',NULL,NULL,NULL)",[waived.request_id,actor]);
  const expired=await admit(10);
  const before=await snapshot(pool);
  assert.ok(before.billing_evidence.length && before.billing_resolutions.length);
  assert.ok(before.credit_ledger.some(row=>row.event_type==='USAGE_DEBIT'));
  assert.equal(before.api_requests.find(row=>row.id===settled.request_id).billing_status,'SETTLED');
  assert.equal(before.api_requests.find(row=>row.id===interrupted.request_id).billing_status,'RECONCILIATION_REQUIRED');
  assert.equal(before.api_requests.find(row=>row.id===expired.request_id).billing_status,'RESERVED');
  assert.equal(before.credit_reservations.find(row=>row.request_reference===expired.request_id).status,'HELD');

  const password=randomBytes(24).toString('hex');
  await sql(`CREATE ROLE gateway_runtime LOGIN NOINHERIT PASSWORD '${password}';
    CREATE ROLE source_admin LOGIN NOINHERIT PASSWORD '${password}'; CREATE ROLE maintenance_public_probe NOLOGIN`);
  await sql(`GRANT EXECUTE ON FUNCTION public.billing_recover(integer) TO gateway_runtime;
    GRANT EXECUTE ON FUNCTION public.billing_resolve(uuid,uuid,text,text,text,text,bigint,bigint,bigint) TO source_admin;
    GRANT INSERT(version) ON model_tariffs TO source_admin;
    GRANT EXECUTE ON FUNCTION public.billing_claim(uuid,uuid) TO PUBLIC`);
  for(let pass=0;pass<2;pass++) {
    for(const script of ['least-privilege.sql','source-admin-privileges.sql']) await sql(await readFile('deploy/'+script,'utf8'));
  }
  const roleUrl=role=>{
    const url=new URL(db.url);url.username=role;url.password=password;
    return url.href;
  };
  Object.assign(process.env,{DATABASE_URL:roleUrl('gateway_runtime'),ADMIN_DATABASE_URL:roleUrl('source_admin')});
  runtime=new Pool({connectionString:process.env.DATABASE_URL});
  admin=new Pool({connectionString:process.env.ADMIN_DATABASE_URL});
  const {createApp}=await import('../dist/application.js');
  app=await createApp();await app.listen(0,'127.0.0.1');
  const base=await app.getUrl();
  async function http(route,{method='GET',key,body}={}) {
    const response=await fetch(base+route,{method,headers:{
      ...(key?{Authorization:'Bearer '+key}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})
    },...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:response.status,headers:response.headers,body:await response.json()};
  }
  const adminLogin=await http('/admin/auth/login',{method:'POST',body:{login,password:adminPassword}});
  assert.equal(adminLogin.status,201);
  const token=adminLogin.body.token;
  const unavailable={error:{message:'Service unavailable',type:'gateway_error'}};

  await t.test('authenticated JSON, SSE and discovery fail closed without provider traffic or billing headers',async()=>{
    for(const stream of [false,true]) {
      const result=await http('/v1/responses',{method:'POST',key:a.raw,body:{model:'staging-mock',input:'synthetic',stream}});
      assert.equal(result.status,503);
      assert.deepEqual(result.body,unavailable);
      assert.equal(result.headers.get('x-request-id'),null);
      assert.equal(result.headers.get('x-tns-billing-status'),null);
    }
    const models=await http('/v1/models',{key:a.raw});
    assert.equal(models.status,503);
    assert.deepEqual(models.body,unavailable);
    assert.equal(posts,0);
  });

  await t.test('API Key and Admin guards still reject missing, invalid and cross-surface credentials',async()=>{
    for(const key of [undefined,'synthetic-invalid',token]) {
      assert.equal((await http('/v1/models',{key})).status,401);
      assert.equal((await http('/v1/responses',{method:'POST',key,body:{model:'staging-mock',input:'synthetic'}})).status,401);
    }
    assert.equal((await http('/admin/billing/reconciliation',{key:a.raw})).status,401);
    assert.equal((await http('/admin/auth/me',{key:token})).status,200);
    assert.equal((await http('/api/usage',{key:b.raw})).status,200);
  });

  await t.test('authenticated legacy financial HTTP mutations and recovery CLI are unavailable',async()=>{
    const routes=[
      '/admin/products/'+r.product_id+'/models/'+r.product_model_id+'/tariffs',
      '/admin/plans/'+before.plan_versions[0].plan_id+'/versions',
      '/admin/customers/'+a.clientId+'/entitlements',
      '/admin/customers/'+a.clientId+'/entitlements/'+r.ent+'/activate',
      '/admin/customers/'+a.clientId+'/entitlements/'+r.ent+'/adjustments',
      '/admin/billing/reconciliation/'+interrupted.request_id+'/resolve'
    ];
    const bodies=[
      {version:2,inputRateUnits:'100',outputRateUnits:'100'},
      {creditUnits:'100',durationSeconds:3600,priceAmount:'1',currency:'XTR',modelRights:[{productModelId:r.product_model_id,tariffId:r.tariff_id}]},
      {planVersionId:r.plan_version_id,operationReference:'must-not-grant',reason:'synthetic',activate:false},
      {},{operationReference:'must-not-adjust',deltaUnits:'100',reason:'synthetic'},
      {operationReference:'must-not-waive',resolutionType:'WAIVE_UNRESOLVED_CHARGE',reason:'synthetic',evidenceReference:'fixture'}
    ];
    const status=[503,400,503,503,503,503];
    for(const [index,route] of routes.entries()) {
      const body=bodies[index];
      assert.equal((await http(route,{method:'POST',body})).status,401);
      const response=await http(route,{method:'POST',body,key:token});
      assert.equal(response.status,status[index]);
      if (status[index]===503) assert.deepEqual(response.body,unavailable);
    }
    await assert.rejects(run(process.execPath,['dist/cli.js','billing-recover','1'],{
      env:process.env,windowsHide:true,timeout:8000
    }),error=>error.code===1 && !error.stdout && /Command failed/.test(error.stderr));
  });

  await t.test('authorized historical reads and Customer isolation remain intact',async()=>{
    const own=(await http('/api/usage',{key:a.raw})).body.data;
    assert.equal(own.find(row=>row.id===settled.request_id).charged_units,'5');
    assert.equal(own.find(row=>row.id===interrupted.request_id).billing_pending,true);
    assert.equal('source_id' in own[0],false);
    assert.deepEqual((await http('/api/usage',{key:b.raw})).body.data,[]);
    const reconcile=await http('/admin/billing/reconciliation',{key:token});
    assert.equal(reconcile.status,200);
    assert.ok(reconcile.body.data.some(row=>row.request_id===interrupted.request_id));
    assert.equal((await http('/admin/billing/reconciliation/'+interrupted.request_id,{key:token})).status,200);
    const resolved=await http('/admin/billing/reconciliation/'+waived.request_id,{key:token});
    assert.equal(resolved.body.resolutions.length,1);
    const ledger='/entitlements/'+r.ent+'/ledger';
    const ownLedger=await http('/admin/customers/'+a.clientId+ledger,{key:token});
    assert.equal(ownLedger.status,200);
    assert.ok(ownLedger.body.data.some(row=>row.event_type==='USAGE_DEBIT'));
    assert.equal((await http('/admin/customers/'+b.clientId+ledger,{key:token})).status,404);
    const apiKeys=await http('/admin/customers/'+a.clientId+'/api-keys',{key:token});
    assert.equal(apiKeys.body.data[0].live_gateway_policy_enforced,false);
  });

  await t.test('neither application role nor PUBLIC can execute legacy financial functions or unbilled admission',async()=>{
    const {rows}=await sql(`SELECT p.proname,
      has_function_privilege('gateway_runtime',p.oid,'EXECUTE') AS gateway,
      has_function_privilege('source_admin',p.oid,'EXECUTE') AS admin,
      has_function_privilege('maintenance_public_probe',p.oid,'EXECUTE') AS public_access
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'
      AND (p.proname LIKE 'billing_%' OR p.proname=ANY($1))`,[[
      'admit_request','catalog_grant','catalog_activate','catalog_adjust','catalog_publish_plan','catalog_reserve','catalog_finish_reservation'
    ]]);
    assert.ok(rows.length>=15);
    for(const row of rows) assert.deepEqual([row.gateway,row.admin,row.public_access],[false,false,false],row.proname);
    for(const conn of [runtime,admin]) {
      for(const statement of [
        'SELECT public.billing_recover(1)','SELECT public.billing_claim(NULL,NULL)',
        'SELECT public.admit_request(NULL,NULL,NULL,NULL,NULL,NULL,NULL)',
        'SELECT public.catalog_activate(NULL,NULL,NULL,NULL)',
        'UPDATE entitlements SET balance_units=balance_units WHERE false',
        'INSERT INTO model_tariffs(version) VALUES(2)',
        'INSERT INTO api_requests(id) VALUES(NULL)',
        'SELECT credential FROM sources'
      ]) await assert.rejects(conn.query(statement),{code:'42501'});
    }
    assert.deepEqual(await snapshot(pool),before);
  });

  await t.test('normal startup installs no billing worker and leaves expired holds and history unchanged',async()=>{
    const {ModulesContainer}=await import('@nestjs/core');
    const {BillingService}=await import('../dist/billing/billing.js');
    const {PackageSelectionService}=await import('../dist/catalog/selection.js');
    const {ProviderService}=await import('../dist/provider/provider.module.js');
    const {GatewayTransport}=await import('../dist/gateway/transport.js');
    const {SubscriptionAuthorization}=await import('../dist/catalog/subscription-authorization.js');
    for(const module of app.get(ModulesContainer).values()) {
      assert.equal(module.providers.has(BillingService),false);
      assert.equal(module.providers.has(GatewayTransport),false);
      assert.equal(module.providers.has(SubscriptionAuthorization),false);
      assert.equal(module.providers.has(PackageSelectionService),false);
      assert.equal(module.providers.has(ProviderService),false);
    }
    const expiry=await sql('SELECT execution_deadline<clock_timestamp() AS expired FROM request_billing WHERE request_id=$1',[expired.request_id]);
    assert.equal(expiry.rows[0].expired,true);
    assert.deepEqual(await snapshot(pool),before);
    assert.equal(posts,0);
  });

  await t.test('maintenance smoke uses the protected client path and cannot create AI usage',async()=>{
    const {stdout}=await run(process.execPath,['scripts/staging-smoke.cjs',base],{
      env:{...process.env,GATEWAY_CLIENT_KEY:a.raw,DATABASE_DIRECT_URL:''},windowsHide:true,timeout:8000
    });
    assert.match(stdout,/PASS: maintenance/);
    assert.equal(posts,0);
    assert.deepEqual(await snapshot(pool),before);
  });

  await t.test('per-Customer rate guard still spans authenticated keys and rejects only the over-limit Customer',async()=>{
    const connection=await pool.connect();
    let extra;
    try { extra=await keys.create(connection,b.clientId); } finally { connection.release(); }
    // Customer B already used two slots on history reads; eight more reach the shared limit.
    for(let i=0;i<8;i++) assert.equal((await http('/v1/models',{key:i%2?extra.raw:b.raw})).status,503);
    assert.equal((await http('/v1/models',{key:extra.raw})).status,429);
    assert.equal((await http('/v1/models',{key:a.raw})).status,503);
    assert.equal(posts,0);
  });
});

test('retained loopback transport streams SSE and rejects redirects without a second POST',async t=>{
  const {UpstreamPolicy}=await import('../dist/sources/upstream-policy.js');
  const {SseObserver}=await import('../dist/gateway/sse.js');
  const hits=[];
  const server=createServer(async(req,res)=>{
    for await(const _ of req) {}
    hits.push(req.url);
    if(req.url==='/redirect/responses') {res.writeHead(307,{location:'/stream/responses'});res.end();return;}
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.write('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Hé"}\n\n');
    res.end('event: response.completed\ndata: {"type":"response.completed","response":{"usage":{"input_tokens":1,"output_tokens":2}}}\n\n');
  });
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  const policy=new UpstreamPolicy({SOURCE_INTERNAL_ENDPOINTS:JSON.stringify(['/stream','/redirect'].map(path=>({
    baseUrl:origin+path,addresses:['127.0.0.1']
  })))});
  const signal=AbortSignal.timeout(5000);
  const response=await policy.request(origin+'/stream','synthetic-maintenance-transport',signal,{stream:true});
  const observer=new SseObserver();
  const frames=[];
  for await(const bytes of response.body) frames.push(...observer.push(bytes));
  assert.equal(frames.length,2);
  assert.match(frames[0],/Hé/);
  assert.equal(observer.complete,true);
  assert.deepEqual(observer.usage,{input_tokens:1,output_tokens:2});
  await assert.rejects(policy.request(origin+'/redirect','synthetic-maintenance-transport',signal,{}),/redirect/i);
  assert.deepEqual(hits,['/stream/responses','/redirect/responses']);
});
