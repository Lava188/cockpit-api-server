const assert=require('node:assert/strict');
const {createHash,randomBytes,randomUUID}=require('node:crypto');
const {readFile,readdir,mkdtemp,writeFile,rm}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const {createServer}=require('node:http');
const {spawn,execFile}=require('node:child_process');
const {once}=require('node:events');
const {join,resolve}=require('node:path');
const {pathToFileURL}=require('node:url');
const {promisify}=require('node:util');
const {setTimeout:delay}=require('node:timers/promises');
const {test}=require('node:test');
const {Pool}=require('pg');
const {database}=require('./helpers.cjs');

const iso=(seconds)=>new Date(Date.now()+1000*seconds).toISOString();
const publicModel='shop-operational-model';
const upstreamModel='local-response-v1';
const usage={input_tokens:12,output_tokens:8,total_tokens:20,
  input_tokens_details:{cached_tokens:4},output_tokens_details:{reasoning_tokens:3}};
const evidenceKinds=['IDENTITY','INDEPENDENCE','PRODUCT_TIER','MODEL_MAPPINGS','AGENT_CAPABILITY','ALLOWANCE_RESET',
  'SOURCE_VALIDITY','COMMERCIAL_AUTHORIZATION'];
const requestBody={model:publicModel,input:'Controlled request'};
const grantPath=id=>'/customers/'+id+'/internal-subscription-grants';

test('ordinary Gateway uses persistent Admin-created restricted authorization',async t=>{
  const received=[];
  const discoveryFixtures=new Map();
  const validationProbes=new Map();
  const agentFixtures=new Map();
  let discoveryHits=0;
  async function handleUpstream(req,res) {
    assert.match(req.headers.authorization,/^Bearer mock-/);
    if (req.method==='GET' && req.url==='/v1/models') {
      discoveryHits++;
      const fixture=discoveryFixtures.get(req.headers.authorization);
      if (fixture) return fixture(res);
      return res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({data:[{id:upstreamModel},
        {id:req.headers.authorization.slice('Bearer '.length)}]}));
    }
    assert.equal(req.url,'/v1/responses');
    let raw='';
    for await (const chunk of req) raw+=chunk;
    const body=JSON.parse(raw);
    const probe=validationProbes.get(req.headers.authorization);
    if (probe) return probe(body,res);
    received.push(body);
    const agent=agentFixtures.get(req.headers.authorization);
    if (agent && Array.isArray(body.input)) return agent(body,res);
    if (body.input==='drop') return res.destroy();
    if (body.input==='deny-model') return res.writeHead(404,{'Content-Type':'application/json'})
      .end(JSON.stringify({error:{code:'model_not_found',message:'private supplier detail'}}));
    if (body.input==='limit') return res.writeHead(429,{'Content-Type':'application/json','Retry-After':'6'})
      .end(JSON.stringify({error:{code:'insufficient_quota',message:'private supplier detail'}}));
    const envelope={object:'response',id:'resp_local',status:'completed',model:body.model,usage,output:[]};
    if (body.stream) {
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      res.write('event: response.output_item.added\ndata: '+JSON.stringify({type:'response.output_item.added',
        item:{type:'function_call',call_id:'call_local',name:'test_function',arguments:'{}'}})+'\n\n');
      if (body.input!=='cut-stream') res.write('event: response.completed\ndata: '+JSON.stringify({type:'response.completed',response:envelope})+'\n\n');
      return res.end();
    }
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(envelope));
  }
  const upstream=createServer(handleUpstream);
  await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>upstream.close(resolve)));
  const baseUrl='http://127.0.0.1:'+upstream.address().port+'/v1';
  process.env.UPSTREAM_BASE_URL=baseUrl;
  process.env.UPSTREAM_API_KEY='synthetic-process-placeholder';
  const db=await database();
  const adminPassword=randomBytes(30).toString('hex');
  const sourceRolePassword=randomBytes(30).toString('hex');
  await db.pool.query("CREATE ROLE source_admin LOGIN NOINHERIT PASSWORD '"+sourceRolePassword+"'");
  const grants=await readFile(join(__dirname,'../deploy/source-admin-privileges.sql'),'utf8');
  await db.pool.query(grants);
  await db.pool.query(grants);
  const adminUrl=new URL(db.url);
  adminUrl.username='source_admin';
  adminUrl.password=sourceRolePassword;
  Object.assign(process.env,{HOST:'127.0.0.1',NODE_ENV:'test',ADMIN_DATABASE_URL:adminUrl.href,
    API_KEY_HASH_SECRET:randomBytes(40).toString('hex'),GATEWAY_EXECUTION_MODE:'off',
    REQUEST_TIMEOUT_MS:'1500',RATE_LIMIT_RPM:'1000'});
  let runtime=new Pool({connectionString:db.runtimeUrl});

  const {bootstrapAdmin}=await import('../dist/admin/auth.js');
  const bootstrapped=await bootstrapAdmin(db.pool,'operational@example.test',adminPassword);
  // Provision deployment trust policies. Business state below goes through HTTP.
  await db.pool.query("INSERT INTO source_provider_policies VALUES ('test','operational_test','RESOURCE',3600,0,true,true)");
  await db.pool.query("INSERT INTO source_adapter_policies VALUES ('test','operational_test','loopback',1,$1,true)",[baseUrl]);

  let child,origin;
  async function stop() {
    if (!child) return;
    if (child.exitCode===null && child.signalCode===null) {
      const exited=once(child,'exit');
      child.kill();
      await exited;
    }
    child=undefined;
  }
  t.after(async()=>{await stop();await runtime?.end();await db.close();});
  async function start(mode,publicBases='[]',tlsFixture) {
    await stop();
    const probe=createServer();
    await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));
    const port=probe.address().port;
    await new Promise(resolve=>probe.close(resolve));
    origin='http://127.0.0.1:'+port;
    const args=tlsFixture ? ['--import',tlsFixture.preload,'dist/main.js'] : ['dist/main.js'];
    child=spawn(process.execPath,args,{windowsHide:true,cwd:join(__dirname,'..'),
      env:{...process.env,GATEWAY_EXECUTION_MODE:mode,PORT:String(port),SOURCE_PUBLIC_BASE_URLS:publicBases,
        ...(tlsFixture && {NODE_EXTRA_CA_CERTS:tlsFixture.cert})},stdio:['ignore','ignore','pipe']});
    let diagnostics='';
    child.stderr.on('data',chunk=>{diagnostics=(diagnostics+chunk).slice(-3000);});
    const startupDeadline=Date.now()+20000;
    while (Date.now()<startupDeadline) {
      if (child.exitCode!==null) assert.fail('Ordinary process exited: '+diagnostics);
      const response=await fetch(origin+'/health',{signal:AbortSignal.timeout(1000)}).catch(()=>null);
      if (response?.ok) return;
      await delay(40);
    }
    assert.fail('Ordinary process did not start: '+diagnostics);
  }
  function request(method,path,token,body) {
    return fetch(origin+path,{method,signal:AbortSignal.timeout(18000),
      headers:{...(token && {Authorization:'Bearer '+token}),...(body!==undefined && {'Content-Type':'application/json'})},
      ...(body!==undefined && {body:JSON.stringify(body)})});
  }
  async function json(method,path,token,body,status) {
    const response=await request(method,path,token,body);
    assert.equal(response.status,status,method+' '+path);
    return response.json();
  }
  await start('off');
  const login=await json('POST','/admin/auth/login',null,{login:'operational@example.test',password:adminPassword},201);
  const admin=(method,path,body,status=method==='POST'?201:200)=>json(method,'/admin'+path,login.token,body,status);
  const customer=(await admin('POST','/customers',{name:'Internal tester'})).id;
  const other=(await admin('POST','/customers',{name:'Another internal tester'})).id;
  const category=await admin('POST','/categories',{code:'OPERATIONAL',name:'Internal test category'});
  const product=await admin('POST','/products',{code:'OPERATIONAL',name:'Internal Responses',categoryId:category.id});
  const tier=await admin('POST','/products/'+product.id+'/service-tiers',
    {code:'STANDARD',name:'Standard',requirements:{requiredCapabilities:['responses']}});
  const model=await admin('POST','/products/'+product.id+'/models',{publicModelId:publicModel,protocol:'OPENAI_RESPONSES'});
  const plan=await admin('POST','/products/'+product.id+'/plans',
    {serviceTierId:tier.id,code:'INTERNAL',name:'Internal test plan',durationSeconds:300});
  const version=await admin('POST','/plans/'+plan.id+'/versions',
    {serviceTierId:tier.id,currency:'XTR',priceAmount:'100',durationSeconds:300,modelRights:[{productModelId:model.id}]});

  await t.test('Source intake, safe snapshots and revision fences in maintenance mode', async () => {
    const raw='mock-'+randomUUID();
    const name='Inventory intake fixture';
    const input={name,baseUrl,apiKey:raw,sourceType:'EXTERNAL_PURCHASED',productId:product.id,serviceTierId:tier.id,
      supplierReference:'Fixture invoice A'};
    await admin('POST','/sources',{...input,serviceTierId:randomUUID()},400);
    const source=await admin('POST','/sources',input);
    const path='/sources/'+source.id;
    const detail=()=>admin('GET',path);
    const fetchList=(status=200)=>admin('POST',path+'/discovery',{},status);
    const refreshAllowed=()=>db.pool.query("UPDATE source_model_observations SET started_at=clock_timestamp()-interval '16 seconds' WHERE source_id=$1",[source.id]);
    assert.deepEqual(source.models,[]);
    assert.equal(source.preliminaryPublicInventoryEligible,false);
    assert.equal((await detail()).inventory.discovery.status,'NEVER_DISCOVERED');
    assert.equal((await detail()).inventory.allowanceId,null);
    assert.equal((await admin('GET','/plans/'+plan.id+'/inventory')).stockQuantity,0);
    const list='/sources?includeTotal=true&sourceType=EXTERNAL_PURCHASED&supplierReference=Fixture%20invoice%20A&productId='+product.id;
    const found=await admin('GET',list);
    assert.equal(found.total,1);
    assert.equal(found.data[0].inventory.tierName,tier.name);
    assert.equal((await admin('GET',list+'&offset=1')).total,1);
    assert.deepEqual((await admin('GET',list+'&offset=1')).data,[]);
    assert.equal(JSON.stringify(found).includes(raw),false);
    const {rows:[stored]}=await db.pool.query('SELECT credential FROM sources WHERE id=$1',[source.id]);
    assert.equal(stored.credential.includes(raw),false);
    await json('POST','/admin'+path+'/discovery',null,{},401);
    await admin('POST',path+'/discovery',{url:baseUrl+'/elsewhere'},400);
    await admin('POST','/sources/'+randomUUID()+'/discovery',{},404);
    const posts=received.length;
    let respond, arrived;
    const ready=new Promise(resolve=>{arrived=resolve;});
    const send=(res,ids)=>res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({object:'list',
      data:ids.map(id=>({object:'model',id,owned_by:'upstream-reported'}))}));
    const header='Bearer '+raw;
    discoveryFixtures.set(header,res=>{respond=()=>send(res,['Vendor/Native-1','vendor/native-1','Vendor/Native-1']);arrived();});
    const first=fetchList();
    await ready;
    await fetchList(429);
    respond();
    assert.deepEqual((await first).models,['Vendor/Native-1','vendor/native-1']);
    const previous=(await detail()).inventory.discovery;
    assert.equal(previous.status,'SUCCESS');
    assert.equal(previous.modelCount,2);
    const audits=await admin('GET','/audit-logs?targetType=source&targetId='+source.id);
    assert.ok(audits.data.some(row=>row.action==='source.models.fetch'));
    assert.equal(JSON.stringify(audits).includes(raw),false);
    assert.equal((await admin('GET','/plans/'+plan.id+'/inventory')).stockQuantity,0);
    for (const invalid of [res=>send(res,[raw]), res=>res.writeHead(200,{'Content-Type':'application/json'}).end('{broken')]) {
      await refreshAllowed();
      discoveryFixtures.set(header,invalid);
      const failure=await fetchList();
      assert.equal(failure.status,'INVALID_MODEL_LIST');
      assert.equal(failure.successAt,previous.successAt);
      assert.deepEqual(failure.models,previous.models);
      assert.equal(JSON.stringify(failure).includes(raw),false);
    }
    await refreshAllowed();
    discoveryFixtures.set(header,res=>send(res,[]));
    const empty=await fetchList();
    assert.equal(empty.status,'SUCCESS');
    assert.deepEqual(empty.models,[]);
    await refreshAllowed();
    const lateReady=new Promise(resolve=>{arrived=resolve;});
    discoveryFixtures.set(header,res=>{respond=()=>send(res,['Late/old']);arrived();});
    const late=fetchList(409);
    await lateReady;
    const {SourceCredentials}=await import('../dist/sources/credentials.js');
    const nextRaw='mock-'+randomUUID();
    const encrypted=new SourceCredentials().encrypt(nextRaw,source.id);
    await db.pool.query('UPDATE sources SET credential=$2,nonce=$3,auth_tag=$4,key_version=$5,fingerprint=$6 WHERE id=$1',
      [source.id,encrypted.credential,encrypted.nonce,encrypted.auth_tag,encrypted.key_version,encrypted.fingerprint]);
    assert.equal((await detail()).inventory.discovery.status,'INVALIDATED');
    discoveryFixtures.set('Bearer '+nextRaw,res=>send(res,['Rotated/Native']));
    assert.deepEqual((await fetchList()).models,['Rotated/Native']);
    respond();
    await late;
    assert.deepEqual((await detail()).inventory.discovery.models,['Rotated/Native']);
    assert.equal(received.length,posts);
    await admin('POST',path+'/disable',{});
    await fetchList(409);
    discoveryFixtures.delete(header);
    discoveryFixtures.delete('Bearer '+nextRaw);
    discoveryHits=0;
  });

  async function prepareSource(resource, approve=true, target=version) {
    const inherited=target.model_access_policy==='INHERIT_SOURCE';
    const raw='mock-'+randomUUID();
    const source=await admin('POST','/sources',{name:'Loopback integration Source',provider:'test',baseUrl,
      apiKey:raw,...(inherited ? {} : {models:[upstreamModel]}),sourceType:'MANUAL',expiresAt:iso(4000)});
    const path='/sources/'+source.id;
    const identity=await admin('POST',path+'/identity',{provider:'test',realm:'operational_test',scopeType:'RESOURCE',
      accountExternalId:'Controlled-Mock',resourceExternalId:resource,adapter:'loopback',adapterVersion:1},200);
    const profile=await admin('POST',path+'/profiles',{productId:product.id,planVersionIds:[target.id],
      capabilities:['responses'],validUntil:iso(3600),
      ...(inherited ? {} : {mappings:[{productModelId:model.id,upstreamModelId:upstreamModel,protocol:'OPENAI_RESPONSES'}]})});
    if (approve) {
      const profilePath=path+'/profiles/'+profile.id;
      for (const kind of evidenceKinds.map(kind=>inherited && kind==='MODEL_MAPPINGS' ? 'RESPONSES_PROTOCOL' : kind)) await admin('POST',profilePath+'/evidence',{kind,method:'SYNTHETIC_FIXTURE',
        digest:createHash('sha256').update(resource+kind).digest('hex'),observedAt:iso(-3),validUntil:iso(1200)});
      await admin('POST',profilePath+'/review',{verdict:'APPROVED',reason:'REVIEWED'},200);
    }
    return {...source,raw,allowanceId:identity.allowanceId,profileId:profile.id};
  }
  const source=await prepareSource('Dedicated-Unit');
  const alias=await prepareSource('Dedicated-Unit');
  const ineligible=await prepareSource('Unreviewed-Unit',false);
  assert.equal(alias.allowanceId,source.allowanceId);
  const grantBody={planVersionId:version.id,sourceId:source.id,operationReference:'first-grant',reason:'Controlled HTTP test'};
  await admin('POST',grantPath(customer),{...grantBody,sourceId:ineligible.id,operationReference:'ineligible'},409);
  await admin('POST','/orders',{customerId:customer,planVersionId:version.id,operationReference:'commercial-maintenance'},503);
  const firstPromise=request('POST','/admin'+grantPath(customer),login.token,grantBody);
  const secondPromise=request('POST','/admin'+grantPath(other),login.token,
    {...grantBody,sourceId:alias.id,operationReference:'competing-grant'});
  const attempts=await Promise.all([firstPromise,secondPromise]);
  assert.deepEqual(attempts.map(r=>r.status).sort(),[201,409]);
  const winnerIndex=attempts.findIndex(r=>r.status===201);
  const winner=winnerIndex===0 ? customer : other;
  const loser=winnerIndex===0 ? other : customer;
  const selected=winnerIndex===0 ? source : alias;
  const selectedGrant=winnerIndex===0 ? grantBody : {...grantBody,sourceId:alias.id,operationReference:'competing-grant'};
  const allocated=await attempts[winnerIndex].json();
  assert.equal(allocated.paymentId,null);
  assert.equal((await db.pool.query('SELECT count(*) FROM commerce_payment_facts')).rows[0].count,'0');
  assert.equal((await admin('POST',grantPath(winner),selectedGrant)).apiKey,undefined);
  assert.equal((await admin('GET','/orders/'+allocated.orderId+'/allocation')).internalGrant,true);
  assert.equal((await admin('GET','/customers/'+winner+'/entitlements/'+allocated.entitlementId)).status,'ACTIVE');
  await admin('POST','/customers/'+loser+'/api-keys',{entitlementId:allocated.entitlementId},404);
  await admin('POST','/payments/'+randomUUID()+'/fulfill',{},503);
  const unrelated=await admin('POST','/customers/'+loser+'/api-keys',{});
  const issued=await admin('POST','/customers/'+winner+'/api-keys',{entitlementId:allocated.entitlementId,label:'Restricted'});
  assert.equal(issued.policy_type,'RESTRICTED');
  assert.equal(JSON.stringify(await admin('GET','/customers/'+winner+'/api-keys')).includes(issued.apiKey),false);
  await assert.rejects(runtime.query('SELECT credential FROM sources'),{code:'42501'});
  await assert.rejects(runtime.query("UPDATE entitlements SET status='ACTIVE' WHERE false"),{code:'42501'});
  await assert.rejects(runtime.query('SELECT public.subscription_models_fixture($1,$2,$3)',[winner,issued.id,[baseUrl]]),{code:'42501'});

  await t.test('commerce dashboard reads enforce ownership, accurate pagination and safe key policies', async () => {
    await json('GET','/admin/entitlements',null,undefined,401);
    await json('GET','/admin/api-keys',null,undefined,401);
    await json('GET','/admin/allocations?customerId='+winner,null,undefined,401);
    const people='/customers?search=internal%20tester&active=true&includeTotal=true&limit=1';
    const customers=await admin('GET',people);
    assert.equal(customers.total,2);
    assert.equal(customers.data.length,1);
    const next=await admin('GET',people+'&offset=1');
    assert.equal(next.total,2);
    assert.notEqual(next.data[0].id,customers.data[0].id);
    assert.deepEqual(await admin('GET',people+'&offset=2'),{data:[],limit:1,offset:2,total:2});
    assert.equal((await admin('GET','/customers?limit=1')).total,undefined);
    await admin('GET','/customers?limit=101',undefined,400);

    const base='/customers/'+winner;
    const entPath=base+'/entitlements/'+allocated.entitlementId;
    const before=await admin('GET',entPath);
    assert.equal(before.model_rights[0].publicModelId,publicModel);
    assert.equal(before.price_amount,'100');
    assert.equal(before.allocation.sourceId,selected.id);
    assert.equal(before.allocation.keyId,allocated.keyId);
    assert.equal(before.allocation.paymentId,null);
    const subscriptions=await admin('GET','/entitlements?customerId='+winner+'&tierId='+tier.id+'&productId='+product.id+'&lifecycle=ACTIVE&validAt='+iso(0));
    assert.equal(subscriptions.data[0].id,before.id);
    assert.equal(subscriptions.data[0].tier_name,tier.name);
    assert.deepEqual((await admin('GET','/entitlements?customerId='+loser)).data,[]);
    await admin('GET',base+'/entitlements?customerId='+loser,undefined,400);
    await admin('GET','/entitlements?lifecycle=disabled',undefined,400);
    await admin('GET','/customers/'+loser+'/entitlements/'+before.id,undefined,404);

    const keys=(await admin('GET','/api-keys?customerId='+winner+'&status=ACTIVE')).data;
    assert.equal(keys.find(key=>key.id===allocated.keyId).package_key,true);
    assert.equal(keys.find(key=>key.id===issued.id).package_key,false);
    assert.ok(keys.every(key=>key.customer_active && !key.live_gateway_policy_enforced && key.gateway_mode==='off'));
    assert.deepEqual((await admin('GET',base+'/api-keys?keyId='+unrelated.id)).data,[]);
    const invalid={policyType:'UNIVERSAL',autoSwitch:true,preferredEntitlementId:null};
    assert.equal((await admin('PATCH',base+'/api-keys/'+allocated.keyId+'/policy',invalid,409)).error.code,'package_key_scope');
    assert.equal((await admin('PATCH','/customers/'+loser+'/api-keys/'+unrelated.id+'/policy',
      {...invalid,preferredEntitlementId:before.id},409)).error.code,'entitlement_outside_customer');
    const extra=await admin('POST',base+'/api-keys',{label:'Temporary settings check'});
    const policy=await admin('PATCH',base+'/api-keys/'+extra.id+'/policy',
      {policyType:'UNIVERSAL',autoSwitch:false,preferredEntitlementId:before.id});
    assert.equal(policy.live_gateway_policy_enforced,false);
    assert.equal(policy.preferred_entitlement_id,before.id);
    await admin('POST',base+'/api-keys/'+extra.id+'/revoke',{});
    assert.equal((await admin('GET',base+'/api-keys?status=REVOKED')).data[0].id,extra.id);
    assert.equal(JSON.stringify(keys).includes(allocated.apiKey),false);

    const updated=await admin('PATCH',base,{name:'Renamed internal tester',active:false});
    assert.equal(updated.name,'Renamed internal tester');
    assert.equal((await admin('GET','/customers?active=false&includeTotal=true')).total,1);
    assert.equal((await admin('POST',base+'/api-keys',{},409)).error.code,'customer_disabled');
    assert.equal((await request('GET','/v1/models',allocated.apiKey)).status,401);
    const disabled=await admin('GET',entPath);
    assert.equal(disabled.customer_active,false);
    assert.equal(disabled.expires_at,before.expires_at);
    assert.equal(disabled.lifecycle_condition,before.lifecycle_condition);
    await admin('PATCH',base,{active:true});
    assert.equal((await admin('GET',base+'/sources')).data[0].source_id,selected.id);

    const scope='?customerId='+winner;
    const order=(await admin('GET','/orders'+scope)).data[0];
    assert.equal(order.orderId,allocated.orderId);
    assert.equal(order.customerName,updated.name);
    assert.equal(order.internalGrant,true);
    assert.equal(order.paymentFactCount,0);
    assert.deepEqual((await admin('GET','/orders?customerId='+loser)).data,[]);
    assert.deepEqual((await admin('GET','/payments'+scope)).data,[]);
    assert.equal((await admin('GET','/allocations'+scope+'&orderId='+order.orderId)).data[0].allocationId,allocated.allocationId);
    assert.deepEqual((await admin('GET','/allocations?customerId='+loser+'&orderId='+order.orderId)).data,[]);
    await admin('GET','/fulfillment/obligations?customerId=invalid',undefined,400);
    await admin('POST',base+'/entitlements',{planVersionId:version.id},503);
    await assert.rejects(runtime.query('SELECT public.commerce_subscription_allocation($1,$2)',[winner,before.id]),{code:'42501'});
    await assert.rejects(runtime.query('SELECT public.commerce_is_package_key($1,$2)',[winner,allocated.keyId]),{code:'42501'});
    await assert.rejects(runtime.query('SELECT public.commerce_dashboard_orders(NULL,20,0,false,NULL)'),{code:'42501'});
    await assert.rejects(runtime.query("SELECT public.commerce_dashboard_fulfillment('payments',NULL,20,0,NULL,NULL)"),{code:'42501'});
  });

  const invoke=(key,body=requestBody,status=200)=>json('POST','/v1/responses',key,body,status);
  const models=(key,status=200)=>json('GET','/v1/models',key,undefined,status);
  await invoke('invalid',requestBody,401);
  assert.equal((await invoke(issued.apiKey,requestBody,503)).error.message,'Service unavailable');
  await models(issued.apiKey,503);
  assert.equal(received.length,0);
  await start('commercial');
  await models(issued.apiKey,503);
  await start('commercial','["https://supplier.invalid/v1"]');
  await admin('POST','/orders',{customerId:customer,planVersionId:version.id,operationReference:'commercial-denial'},409);
  await admin('POST','/payments/'+randomUUID()+'/fulfill',{},409);
  assert.equal((await json('GET','/ready',null,undefined,200)).status,'ready');
  assert.deepEqual((await models(issued.apiKey)).data,[]);
  assert.equal((await invoke(issued.apiKey,requestBody,503)).error.code,'allocation_unavailable');
  assert.equal(received.length,0);
  await start('internal');
  assert.equal((await json('GET','/ready',null,undefined,200)).status,'ready');
  assert.deepEqual((await models(issued.apiKey)).data.map(m=>m.id),[publicModel]);
  assert.deepEqual((await models(unrelated.apiKey)).data,[]);
  assert.equal((await invoke(issued.apiKey)).model,publicModel);
  assert.equal(received.at(-1).model,upstreamModel);
  assert.equal(received.at(-1).store,false);
  const agent={model:publicModel,stream:true,store:false,instructions:'Preserve this string',
    input:[{type:'message',role:'user',content:[{type:'input_text',text:'Use local tools'}]},
      {type:'function_call',call_id:'call_local',name:'test_function',namespace:'local',arguments:'{}'},
      {type:'function_call_output',call_id:'call_local',output:'controlled result'}],
    tools:[{type:'namespace',name:'local',description:'Local functions',
      tools:[{type:'function',name:'test_function',parameters:{type:'object',properties:{}}}]}],
    reasoning:{effort:'medium',summary:'auto'},include:['reasoning.encrypted_content'],max_output_tokens:7000};
  const stream=await request('POST','/v1/responses',issued.apiKey,agent);
  assert.equal(stream.status,200);
  const frames=await stream.text();
  assert.match(frames,/response\.output_item\.added/);
  assert.match(frames,/response\.completed/);
  assert.match(frames,new RegExp(publicModel));
  assert.deepEqual(received.at(-1),{...agent,model:upstreamModel});
  assert.equal(received.length,2);
  const denial=await runtime.query('SELECT public.subscription_admit_operational($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS result',[randomUUID(),randomUUID(),randomUUID(),loser,unrelated.id,publicModel,'0'.repeat(64),false,1000,[baseUrl],false,true]);
  assert.equal(denial.rows[0].result.denied,'subscription_access_denied');
  let calls=received.length;
  for (const [key,body,status] of [
    ['invalid',requestBody,401],[unrelated.apiKey,requestBody,403],
    [issued.apiKey,{...requestBody,model:'other-model'},403],
    [issued.apiKey,{...requestBody,previous_response_id:'resp_other'},400],
    [issued.apiKey,{...requestBody,tools:[{type:'web_search'}]},400],
    [issued.apiKey,{...requestBody,stream:'true'},400],
  ]) await invoke(key,body,status);
  const malformed=await fetch(origin+'/v1/responses',{method:'POST',headers:{
    Authorization:'Bearer '+issued.apiKey,'Content-Type':'application/json'},body:'{invalid'});
  assert.equal(malformed.status,400);
  assert.equal(received.length,calls);
  const limited=await request('POST','/v1/responses',issued.apiKey,{...requestBody,input:'limit'});
  assert.equal(limited.status,429);
  assert.equal(limited.headers.get('retry-after'),'6');
  assert.equal((await limited.json()).error.code,'insufficient_quota');
  const uncertain=await invoke(issued.apiKey,{...requestBody,input:'drop'},502);
  assert.equal(uncertain.error.code,'supplier_unavailable');
  const incomplete=await request('POST','/v1/responses',issued.apiKey,{...requestBody,input:'cut-stream',stream:true});
  await assert.rejects(incomplete.text());
  assert.equal(received.length,calls+3);

  // Wait for JSON/error outcomes whose clients can finish before the database write.
  async function executions(n) {
    for (let attempt=0;attempt<100;attempt++) {
      const page=await admin('GET','/executions');
      if (page.data.filter(row=>row.persistence_state==='finalized').length>=n) return page.data;
      await delay(30);
    }
    assert.fail('Execution outcomes did not finalize');
  }
  const rows=await executions(5);
  assert.equal(rows.length,5);
  assert.equal(new Set(rows.map(r=>r.execution_id)).size,5);
  for (const row of rows) {
    assert.equal(row.key_id,issued.id);
    assert.equal(row.customer_id,winner);
    assert.equal(row.entitlement_id,allocated.entitlementId);
    assert.equal(row.allocation_id,allocated.allocationId);
    assert.equal(row.source_id,selected.id);
    assert.ok(row.credential_revision_id);
    assert.equal(row.public_model,publicModel);
    assert.equal(row.upstream_model,upstreamModel);
    if (row.status==='completed') {
      assert.equal(row.reported_model,upstreamModel);
      assert.equal(row.usage_state,'valid');
      assert.equal(row.input_tokens,'12');
      assert.equal(row.cached_input_tokens,'4');
      assert.equal(row.reasoning_output_tokens,'3');
      assert.equal(row.total_tokens,'20');
    } else {
      assert.equal(row.input_tokens,null);
    }
  }
  assert.ok(rows.some(r=>r.protocol_issue==='UPSTREAM_OUTCOME_UNCONFIRMED' && r.intent_committed),JSON.stringify(rows.map(r=>[r.outcome_reason,r.protocol_issue,r.intent_committed,r.upstream_http_status])));
  assert.ok(rows.some(r=>r.protocol_issue==='SSE_TERMINAL' && r.status==='incomplete'));
  assert.ok(rows.some(r=>r.protocol_issue==='SUPPLIER_QUOTA_EXHAUSTED' && r.upstream_http_status===429));
  assert.equal((await db.pool.query('SELECT count(*) FROM request_billing')).rows[0].count,'0');

  // Both the ordinary app and PostgreSQL restart while the issued key and state stay in place.
  await stop();
  await runtime.end();runtime=undefined;
  await db.restart();
  await start('internal');
  assert.deepEqual((await models(issued.apiKey)).data.map(r=>r.id),[publicModel]);
  await invoke(issued.apiKey);
  await executions(6);

  const assigned=(await admin('GET','/orders/'+allocated.orderId+'/allocation')).assignmentId;
  await assert.rejects(db.pool.query('UPDATE source_assignments SET client_id=$1 WHERE id=$2',[loser,assigned]),{code:'23503'});
  const pending=(await db.pool.query('SELECT public.subscription_grant_pending($1,$2,$3,$4,$5) AS id',
    [loser,version.id,'pending-fixture','Controlled pending boundary',bootstrapped.id])).rows[0].id;
  await db.pool.query("UPDATE api_keys SET policy_type='RESTRICTED',auto_switch=false,preferred_entitlement_id=$1 WHERE id=$2",
    [pending,unrelated.id]);
  calls=received.length;
  assert.equal((await invoke(unrelated.apiKey,requestBody,403)).error.code,'entitlement_inactive');
  await admin('POST','/customers/'+loser+'/api-keys',{entitlementId:pending},404);

  await db.pool.query("UPDATE source_assignments SET ended_at=clock_timestamp(),ended_by='controlled-test' WHERE id=$1",[assigned]);
  assert.equal((await invoke(issued.apiKey,requestBody,503)).error.code,'allocation_unavailable');
  await db.pool.query('UPDATE source_assignments SET ended_at=NULL,ended_by=NULL WHERE id=$1',[assigned]);

  const originalExpiry=(await db.pool.query('SELECT expires_at::text FROM sources WHERE id=$1',[selected.id])).rows[0].expires_at;
  await db.pool.query("UPDATE sources SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[selected.id]);
  assert.equal((await invoke(issued.apiKey,requestBody,503)).error.code,'source_expired');
  await db.pool.query('UPDATE sources SET expires_at=$2 WHERE id=$1',[selected.id,originalExpiry]);

  await admin('POST','/sources/'+selected.id+'/disable',{});
  assert.equal((await invoke(issued.apiKey,requestBody,503)).error.code,'source_unavailable');
  await db.pool.query("UPDATE sources SET status='ACTIVE' WHERE id=$1",[selected.id]);

  await t.test('inherited internal loopback package links the dashboard record to discovery, Responses and Usage', async () => {
    const acceptance=(await admin('POST','/customers',{name:'Inherited loopback acceptance'})).id;
    const nativePlan=await admin('POST','/products/'+product.id+'/plans',
      {serviceTierId:tier.id,code:'INTERNAL_INHERITED',name:'Internal inherited plan',durationSeconds:300});
    const native=await admin('POST','/plans/'+nativePlan.id+'/versions',
      {serviceTierId:tier.id,currency:'XTR',priceAmount:'150',durationSeconds:300});
    const fresh=await prepareSource('Inherited-Dedicated-Unit',true,native);
    const isolated=await admin('POST',grantPath(acceptance),{
      planVersionId:native.id,sourceId:fresh.id,operationReference:'inherited-internal-loopback',reason:'Controlled inherited-access acceptance',
    });
    assert.equal(isolated.paymentId,null);
    const scope='/customers/'+acceptance+'/entitlements/'+isolated.entitlementId;
    const view=await admin('GET',scope);
    assert.equal(view.model_access_policy,'INHERIT_SOURCE');
    assert.deepEqual(view.model_rights,[]);
    assert.equal(view.allocation.sourceId,fresh.id);
    assert.equal(view.allocation.keyId,isolated.keyId);
    assert.equal((await models(isolated.apiKey,503)).error.code,'source_model_list_unavailable');
    const upstreamAuth='Bearer '+fresh.raw;
    discoveryFixtures.set(upstreamAuth,res=>res.writeHead(200,{'Content-Type':'application/json'})
      .end(JSON.stringify({object:'list',data:[{id:upstreamModel}]})));
    try {
      assert.equal((await admin('POST','/sources/'+fresh.id+'/discovery',{},200)).status,'SUCCESS');
    } finally {
      discoveryFixtures.delete(upstreamAuth);
      discoveryHits=0;
    }
    assert.deepEqual((await models(isolated.apiKey)).data.map(row=>row.id),[upstreamModel]);
    const trace=await request('POST','/v1/responses',isolated.apiKey,{model:upstreamModel,input:'Controlled inherited call'});
    assert.equal(trace.status,200);
    assert.equal((await trace.json()).model,upstreamModel);
    const usagePath='/customers/'+acceptance+'/usage?apiKeyId='+isolated.keyId;
    for (let attempt=0;attempt<100;attempt++) {
      const usage=(await admin('GET',usagePath)).data[0];
      if (usage?.persistence_state==='finalized') {
        assert.equal(usage.subscription_id,isolated.entitlementId);
        assert.equal(usage.allocation_id,isolated.allocationId);
        assert.equal(usage.source_id,fresh.id);
        assert.equal(usage.total_tokens,'20');
        assert.equal(usage.charged_units,null);
        break;
      }
      if (attempt===99) assert.fail('Inherited request Usage did not finalize');
      await delay(30);
    }
    await admin('POST',scope+'/revoke',{reason:'Acceptance exercise complete'});
    assert.equal((await admin('GET',scope)).lifecycle_condition,'REVOKED');
    assert.equal((await invoke(isolated.apiKey,{model:upstreamModel,input:'Denied after revocation'},403)).error.code,'entitlement_revoked');
    calls=received.length;
  });

  const originalRevision=(await db.pool.query('SELECT credential_revision_id FROM source_readiness WHERE source_id=$1',
    [selected.id])).rows[0].credential_revision_id;
  const newRevision=(await db.pool.query('INSERT INTO source_credential_revisions(source_id) VALUES($1) RETURNING id',
    [selected.id])).rows[0].id;
  await db.pool.query('UPDATE source_readiness SET credential_revision_id=$2 WHERE source_id=$1',[selected.id,newRevision]);
  assert.equal((await invoke(issued.apiKey,requestBody,503)).error.code,'source_revision_changed');
  await db.pool.query('UPDATE source_readiness SET credential_revision_id=$2 WHERE source_id=$1',[selected.id,originalRevision]);

  // Backdate an existing allocation only in this disposable database. The
  // already-issued key remains valid so expiry is evaluated at the entitlement.
  const interval=(await db.pool.query('SELECT starts_at::text,activated_at::text,expires_at::text FROM entitlements WHERE id=$1',
    [allocated.entitlementId])).rows[0];
  const changed=await db.pool.connect();
  try {
    await changed.query('BEGIN');
    await changed.query('ALTER TABLE entitlements DISABLE TRIGGER subscription_entitlement_identity');
    await changed.query(`UPDATE entitlements SET starts_at=clock_timestamp()-interval '300 seconds',
      activated_at=clock_timestamp()-interval '299 seconds',expires_at=clock_timestamp()-interval '1 second' WHERE id=$1`,
      [allocated.entitlementId]);
    await changed.query('ALTER TABLE entitlements ENABLE TRIGGER subscription_entitlement_identity');
    await changed.query('COMMIT');
    assert.equal((await invoke(issued.apiKey,requestBody,403)).error.code,'entitlement_expired');
    assert.equal((await admin('GET','/entitlements?customerId='+winner+'&lifecycle=EXPIRED')).data[0].id,allocated.entitlementId);
    await changed.query('BEGIN');
    await changed.query('ALTER TABLE entitlements DISABLE TRIGGER subscription_entitlement_identity');
    await changed.query('UPDATE entitlements SET starts_at=$2,activated_at=$3,expires_at=$4 WHERE id=$1',
      [allocated.entitlementId,interval.starts_at,interval.activated_at,interval.expires_at]);
    await changed.query('ALTER TABLE entitlements ENABLE TRIGGER subscription_entitlement_identity');
    await changed.query('COMMIT');
  } finally {changed.release();}
  assert.equal(received.length,calls);

  // Emulate an invalidation that takes effect after the admission row is written
  // and before a separate PostgreSQL transaction can claim dispatch.
  const beforeFence=received.length;
  await db.pool.query(`CREATE FUNCTION public.test_invalidate_admission() RETURNS trigger
    LANGUAGE plpgsql AS $fn$ BEGIN
      UPDATE public.api_keys SET active=false,revoked_at=clock_timestamp() WHERE id=NEW.key_id;
      RETURN NULL;
    END $fn$;
    CREATE TRIGGER test_invalidate_admission AFTER INSERT ON public.subscription_executions
      FOR EACH ROW EXECUTE FUNCTION public.test_invalidate_admission();`);
  let fenced;
  try {
    fenced=await invoke(issued.apiKey,requestBody,403);
  } finally {
    await db.pool.query('DROP TRIGGER test_invalidate_admission ON public.subscription_executions; DROP FUNCTION public.test_invalidate_admission()');
  }
  assert.equal(fenced.error.code,'subscription_access_changed');
  assert.equal(received.length,beforeFence);
  await invoke(issued.apiKey,requestBody,401);
  const guardRow=(await executions(7)).find(row=>row.outcome_reason==='DISPATCH_DENIED');
  assert.equal(guardRow.intent_committed,false);
  const replacement=await admin('POST','/customers/'+winner+'/api-keys',{entitlementId:allocated.entitlementId});
  await admin('POST','/customers/'+winner+'/api-keys/'+allocated.keyId+'/revoke',{});
  await invoke(allocated.apiKey,requestBody,401);
  await admin('POST','/customers/'+winner+'/entitlements/'+allocated.entitlementId+'/revoke',{reason:'Controlled revocation'});
  assert.equal((await invoke(replacement.apiKey,requestBody,403)).error.code,'entitlement_revoked');
  assert.equal(received.length,beforeFence);
  await t.test('commercial HTTP lifecycle and bounded non-commercial HTTPS use separate authority',async sub=>{
    const tls=await prepareControlledHttps(sub,handleUpstream);
    const base=tls.base;
    const publicBases=JSON.stringify([base]);
    await sub.test('validated import accepts a new HTTPS prefix with bounded inference and atomic persistence',async validationTest=>{
      await start('off','[]',tls);
      const beforeHits=discoveryHits;
      const before=(await db.pool.query('SELECT count(*)::int AS count FROM sources')).rows[0].count;
      const raw='mock-'+randomUUID(),header='Bearer '+raw;
      validationTest.after(()=>{
        discoveryFixtures.delete(header);
        validationProbes.delete(header);
        discoveryHits=beforeHits;
      });
      const payload={name:'Validated intake',baseUrl:base+'/',apiKey:raw,productId:product.id,serviceTierId:tier.id};
      const route='/sources/validate-and-save';
      await json('POST','/admin'+route,null,payload,401);
      for (const bad of ['http://localhost/v1','https://127.0.0.1/v1',base+'?key=ignored',base.replace('localhost','user@localhost')]) {
        assert.equal((await admin('POST',route,{...payload,baseUrl:bad},400)).error.code,'source_endpoint_rejected');
      }
      assert.equal(discoveryHits,beforeHits);
      assert.deepEqual((await admin('GET','/sources/approved-endpoints')).data.filter(row=>row.baseUrl===base),[]);
      discoveryFixtures.set(header,res=>res.writeHead(401).end(raw));
      const rejected=await admin('POST',route,payload,422);
      assert.equal(rejected.error.code,'source_credential_rejected');
      assert.equal(JSON.stringify(rejected).includes(raw),false);
      discoveryFixtures.set(header,res=>res.writeHead(200,{'Content-Type':'application/json'}).end('{}'));
      assert.equal((await admin('POST',route,payload,422)).error.code,'source_models_unsupported_schema');
      const modelIds=['Vendor/Exact-V1','Other/Model'];
      discoveryFixtures.set(header,res=>res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({
        object:'list',data:modelIds.map(id=>({object:'model',id})),
      })));
      const selection=await admin('POST',route,payload,200);
      assert.deepEqual(selection,{status:'MODEL_SELECTION_REQUIRED',models:modelIds});
      assert.equal((await admin('POST',route,{...payload,validationModel:'Invented'},422)).error.code,'source_validation_model_missing');
      const submitted={...payload,validationModel:modelIds[0]};
      const calls=[];
      validationProbes.set(header,(body,res)=>{
        calls.push(body);
        res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({status:'completed',id:'resp_empty',output:[],secret:raw}));
      });
      const failed=await admin('POST',route,submitted,422);
      assert.equal(failed.error.code,'source_response_failed');
      assert.equal(JSON.stringify(failed).includes(raw),false);
      assert.equal((await db.pool.query('SELECT count(*)::int AS count FROM sources')).rows[0].count,before);
      assert.deepEqual((await admin('GET','/sources/approved-endpoints')).data.filter(row=>row.baseUrl===base),[]);
      let arrived,complete;
      const probing=new Promise(resolve=>{arrived=resolve;});
      validationProbes.set(header,(body,res)=>{
        calls.push(body);
        complete=()=>res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({object:'response',status:'completed',
          id:'resp_validation',model:modelIds[0],output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'OK'}]}]}));
        arrived();
      });
      const pending=admin('POST',route,submitted,200);
      await probing;
      await admin('POST',route,submitted,429);
      assert.equal((await db.pool.query('SELECT count(*)::int AS count FROM sources')).rows[0].count,before);
      complete();
      const saved=await pending;
      assert.equal(saved.status,'SAVED');
      assert.equal(saved.validation.testedModel,modelIds[0]);
      assert.deepEqual(calls,Array.from({length:2},()=>({model:modelIds[0],input:'Reply with OK.',max_output_tokens:32,stream:false,store:false})));
      const path='/sources/'+saved.id;
      const detail=await admin('GET',path);
      assert.equal(detail.base_url,base);
      assert.equal(detail.importValidation.testedModel,saved.validation.testedModel);
      assert.equal(Date.parse(detail.importValidation.validatedAt),Date.parse(saved.validation.validatedAt));
      assert.deepEqual(detail.inventory.discovery.models,modelIds);
      assert.equal(detail.inventory.allowanceId,null);
      assert.equal(detail.inventory.publicEligible,false);
      assert.equal(JSON.stringify(detail).includes(raw),false);
      const readCredential=async()=>(await db.pool.query(`SELECT s.credential,s.nonce,s.auth_tag,s.key_version,s.fingerprint,
        r.credential_revision_id,d.revision,d.validated_revision
        FROM sources s JOIN source_readiness r ON r.source_id=s.id JOIN source_model_observations d ON d.source_id=s.id WHERE s.id=$1`,[saved.id])).rows[0];
      const stored=await readCredential();
      assert.equal(stored.credential.includes(raw),false);
      assert.equal(stored.revision,stored.credential_revision_id);
      assert.equal(stored.validated_revision,stored.revision);
      const remaining=discoveryHits;
      assert.equal((await admin('POST',route,submitted,409)).error.code,'source_already_imported');
      assert.equal(discoveryHits,remaining);
      await db.pool.query("UPDATE source_model_observations SET started_at=clock_timestamp()-interval '17 seconds' WHERE source_id=$1",[saved.id]);
      assert.deepEqual((await admin('POST',path+'/discovery',{},200)).models,modelIds);
      await admin('PATCH',path,{version:(await admin('GET',path+'/lifecycle')).version,name:'Validated intake renamed'},200);
      await admin('POST',path+'/disable',{},201);
      const disabled=await admin('GET',path);
      const facts=await admin('GET',path+'/lifecycle');
      assert.equal(facts.enableBlocker,null);
      assert.deepEqual((await admin('POST',route,submitted,409)).error.source,
        {id:saved.id,name:'Validated intake renamed',status:'DISABLED',canEnable:true});
      validationProbes.set(header,(_body,res)=>res.writeHead(200,{'Content-Type':'application/json'})
        .end(JSON.stringify({status:'completed',id:'resp_empty',output:[]})));
      const beforeEnable=discoveryHits;
      const rejectedEnable=await admin('POST',path+'/enable',{version:facts.version},422);
      assert.equal(rejectedEnable.error.code,'source_response_failed');
      assert.equal(discoveryHits,beforeEnable+1);
      const stillDisabled=await admin('GET',path);
      assert.equal(stillDisabled.status,'DISABLED');
      assert.equal(stillDisabled.updated_at,disabled.updated_at);
      assert.deepEqual(stillDisabled.importValidation,disabled.importValidation);
      assert.deepEqual(stillDisabled.inventory.discovery,disabled.inventory.discovery);
      assert.deepEqual(await readCredential(),stored);
      validationProbes.set(header,(body,res)=>{
        assert.deepEqual(body,{model:modelIds[0],input:'Reply with OK.',max_output_tokens:32,stream:false,store:false});
        res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({object:'response',status:'completed',
          id:'resp_revalidation',model:modelIds[0],output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'OK'}]}]}));
      });
      const enabled=await admin('POST',path+'/enable',{version:facts.version},200);
      assert.equal(enabled.id,saved.id);
      assert.equal(enabled.validation.testedModel,modelIds[0]);
      assert.equal(discoveryHits,beforeEnable+2);
      const active=await admin('GET',path);
      assert.equal(active.status,'ACTIVE');
      assert.equal(active.base_url,base);
      assert.deepEqual(active.inventory.discovery.models,modelIds);
      assert.equal(active.inventory.allowanceId,null);
      assert.equal(active.inventory.publicEligible,false);
      assert.deepEqual(await readCredential(),stored);
      assert.deepEqual((await admin('GET','/sources/approved-endpoints')).data.filter(row=>row.baseUrl===base),[]);
      await db.pool.query('UPDATE sources SET base_url=$2 WHERE id=$1',[saved.id,base+'/changed']);
      const changed=await admin('GET',path);
      assert.equal(changed.importValidation,null);
      assert.equal(changed.inventory.discovery.status,'INVALIDATED');
      const hitsAfterRefresh=discoveryHits;
      await admin('POST',path+'/discovery',{},409);
      assert.equal(discoveryHits,hitsAfterRefresh);
      await admin('POST',path+'/disable',{},201);
      await db.pool.query('UPDATE sources SET base_url=$2 WHERE id=$1',[saved.id,'https://127.0.0.1/v1']);
      const unsafe=await admin('GET',path+'/lifecycle');
      assert.equal(unsafe.enableBlocker,'ENDPOINT_UNSAFE');
      assert.equal((await admin('POST',path+'/enable',{version:unsafe.version},400)).error.code,'source_endpoint_rejected');
      assert.equal((await admin('GET',path)).status,'DISABLED');
      assert.equal(discoveryHits,hitsAfterRefresh);
      await admin('DELETE',path,{version:unsafe.version});
      await admin('GET',path,undefined,404);
    });
    for (const realm of ['commercial_control','operational_real']) {
      await db.pool.query("INSERT INTO source_provider_policies VALUES ('https_control',$1,'RESOURCE',3600,0,false,true)",[realm]);
      await db.pool.query("INSERT INTO source_adapter_policies VALUES ('https_control',$1,'tls',1,$2,true)",[realm,base]);
    }
    await start('internal',publicBases,tls);
    async function prepareHttps(realm,resource,offering=version,review=false,
      {capabilities=['responses'],expiresIn=3900,attestProtocol=true,sourceType='MANUAL',name='Controlled HTTPS Source'}={}) {
      const inherited=offering.model_access_policy==='INHERIT_SOURCE';
      const raw='mock-'+randomUUID();
      const source=await admin('POST','/sources',{name,provider:'https_control',baseUrl:base,
        apiKey:raw,sourceType,expiresAt:iso(expiresIn),
        ...(inherited ? {} : {models:[upstreamModel]})});
      const path='/sources/'+source.id;
      await admin('POST',path+'/identity',{provider:'https_control',realm,scopeType:'RESOURCE',
        accountExternalId:'Controlled-Https',resourceExternalId:resource,adapter:'tls',adapterVersion:1},200);
      const profile=await admin('POST',path+'/profiles',{productId:offering.product_id,planVersionIds:[offering.id],
        capabilities,validUntil:iso(3000),
        ...(inherited ? {} : {mappings:[{productModelId:model.id,upstreamModelId:upstreamModel,protocol:'OPENAI_RESPONSES'}]})});
      if (review) {
        const kinds=inherited ? evidenceKinds.filter(kind=>kind!=='MODEL_MAPPINGS') : evidenceKinds;
        if (inherited && attestProtocol) kinds.push('RESPONSES_PROTOCOL');
        for (const kind of kinds) await admin('POST',path+'/profiles/'+profile.id+'/evidence',
          {kind,method:'OWNER_REVIEW',digest:createHash('sha256').update(resource+kind).digest('hex'),
            observedAt:iso(-3),validUntil:iso(1800)});
        await admin('POST',path+'/profiles/'+profile.id+'/review',{verdict:'APPROVED',reason:'REVIEWED'},attestProtocol?200:409);
      }
      const revision=(await db.pool.query('SELECT credential_revision_id FROM source_readiness WHERE source_id=$1',
        [source.id])).rows[0].credential_revision_id;
      return {id:source.id,revision,profileId:profile.id,raw};
    }
    const realSource=await prepareHttps('operational_real','Internal-Dedicated');
    const aliasCommercial=await prepareHttps('commercial_control','Internal-Dedicated',version,true);
    const untouched=await prepareHttps('operational_real','Without-Authorization');
    const auth={purpose:'OWNER_INTEGRATION_ACCEPTANCE',baseUrl:base,credentialRevisionId:realSource.revision,
      productModelId:model.id,upstreamModelId:upstreamModel,expiresAt:iso(900),maxPosts:4,requestBytes:2048,
      maxOutputTokens:512,evidenceDigest:createHash('sha256').update('controlled TLS permission').digest('hex')};
    const realGrant={planVersionId:version.id,sourceId:realSource.id,operationReference:'real-https-controlled',
      reason:'Controlled F01 HTTPS scope',authorization:auth};
    const hitsBefore=received.length;
    await admin('POST',grantPath(winner),{...realGrant,authorization:undefined},409);
    await admin('POST',grantPath(winner),{...realGrant,authorization:{...auth,evidenceDigest:'not-an-evidence-digest'}},400);
    await admin('POST',grantPath(winner),{...realGrant,authorization:{...auth,credentialRevisionId:randomUUID()}},409);
    await admin('POST',grantPath(winner),{...realGrant,authorization:{...auth,upstreamModelId:'other-mapping'}},409);
    await admin('POST',grantPath(winner),{...realGrant,authorization:{...auth,baseUrl:'https://forbidden.invalid/v1'}},400);
    await admin('POST',grantPath(winner),{...realGrant,sourceId:untouched.id},409);
    assert.deepEqual((await models(unrelated.apiKey)).data,[]);
    assert.equal(received.length,hitsBefore);
    const real=await admin('POST',grantPath(winner),realGrant);
    assert.equal(real.paymentId,null);
    assert.equal((await admin('POST',grantPath(winner),realGrant)).apiKey,undefined);
    await admin('POST',grantPath(winner),{...realGrant,authorization:{...auth,maxPosts:5}},409);
    await admin('POST','/customers/'+loser+'/api-keys',{entitlementId:real.entitlementId},404);
    assert.deepEqual((await models(real.apiKey)).data.map(row=>row.id),[publicModel]);
    assert.equal((await invoke(real.apiKey,{...requestBody,max_output_tokens:513},400)).error.code,'internal_scope_request_limit');
    assert.equal((await invoke(real.apiKey,{...requestBody,input:'x'.repeat(2100)},400)).error.code,'internal_scope_request_limit');
    await invoke(unrelated.apiKey,requestBody,403);
    assert.equal(received.length,hitsBefore);
    await invoke(real.apiKey);
    assert.equal(received.at(-1).max_output_tokens,512);
    const outcomeDeadline=Date.now()+5000;
    while (Date.now()<outcomeDeadline) {
      const rows=(await admin('GET','/executions')).data.filter(row=>row.allocation_id===real.allocationId);
      if (rows.some(row=>row.internal_real && row.usage_state==='valid' && row.persistence_state==='finalized')) break;
      await delay(50);
    }
    const jsonUsage=(await admin('GET','/executions')).data.find(row=>row.allocation_id===real.allocationId);
    assert.equal(jsonUsage?.usage_state,'valid');
    assert.equal(jsonUsage?.internal_real,true);
    await start('off',publicBases,tls);
    await invoke(real.apiKey,requestBody,503);
    await start('internal','[]',tls);
    await invoke(real.apiKey,requestBody,503);
    assert.equal(received.length,hitsBefore+1);
    await start('internal',publicBases,tls);
    assert.deepEqual((await models(real.apiKey)).data.map(row=>row.id),[publicModel]);
    const realSse=await request('POST','/v1/responses',real.apiKey,{...requestBody,stream:true,max_output_tokens:400});
    assert.match(await realSse.text(),/response\.completed/);
    assert.equal(received.at(-1).max_output_tokens,400);
    await start('commercial',publicBases,tls);
    assert.deepEqual((await models(real.apiKey)).data,[]);
    await invoke(real.apiKey,requestBody,503);
    assert.equal(received.length,hitsBefore+2);
    await start('internal',publicBases,tls);

    const realRevision=(await db.pool.query('INSERT INTO source_credential_revisions(source_id) VALUES($1) RETURNING id',
      [realSource.id])).rows[0].id;
    await db.pool.query('UPDATE source_readiness SET credential_revision_id=$2 WHERE source_id=$1',[realSource.id,realRevision]);
    await invoke(real.apiKey,requestBody,503);
    assert.equal(received.length,hitsBefore+2);
    await db.pool.query('UPDATE source_readiness SET credential_revision_id=$2 WHERE source_id=$1',[realSource.id,realSource.revision]);
    for (let index=0;index<2;index++) {
      const stream=await request('POST','/v1/responses',real.apiKey,{...requestBody,stream:true});
      assert.match(await stream.text(),/response\.completed/);
    }
    await invoke(real.apiKey,requestBody,503);
    const realExecutions=(await admin('GET','/executions')).data.filter(row=>row.allocation_id===real.allocationId);
    assert.equal(realExecutions.length,4);
    assert.ok(realExecutions.every(row=>row.internal_real && row.credential_revision_id===realSource.revision && row.usage_state==='valid'),
      JSON.stringify(realExecutions.map(row=>[row.internal_real,row.persistence_state,row.usage_state,row.outcome_reason])));
    await admin('POST','/customers/'+winner+'/api-keys/'+real.keyId+'/revoke',{});
    await invoke(real.apiKey,requestBody,401);
    assert.equal(received.length,hitsBefore+4);

    const shortPlan=await admin('POST','/products/'+product.id+'/plans',
      {serviceTierId:tier.id,code:'EXPIRY',name:'F01 expiry',durationSeconds:1});
    const shortVersion=await admin('POST','/plans/'+shortPlan.id+'/versions',
      {serviceTierId:tier.id,currency:'XTR',priceAmount:'100',durationSeconds:1,modelRights:[{productModelId:model.id}]});
    const shortSource=await prepareHttps('operational_real','Short-Expiry',shortVersion);
    const shortGrant=await admin('POST',grantPath(winner),{...realGrant,sourceId:shortSource.id,planVersionId:shortVersion.id,
      operationReference:'short-internal-expiry',authorization:{...auth,credentialRevisionId:shortSource.revision}});
    await delay(1150);
    await invoke(shortGrant.apiKey,requestBody,401);
    assert.equal(received.length,hitsBefore+4);

    await start('commercial',publicBases,tls);
    await invoke(shortGrant.apiKey,requestBody,401);
    const liveInternal=await admin('GET','/orders/'+real.orderId+'/allocation');
    assert.equal(liveInternal.internalGrant,true);
    const compatibility=await admin('GET','/sources/'+aliasCommercial.id+'/compatibility/'+version.id);
    assert.equal(compatibility.preliminaryPublicInventoryEligible,false);
    assert.ok(compatibility.inventoryReasons.includes('INTERNAL_REAL_ONLY'));
    const stock=await admin('GET','/plans/'+plan.id+'/inventory');
    assert.equal(stock.stockQuantity,0);
    await admin('POST','/orders/'+real.orderId+'/payment-attempt',
      {customerId:winner,claimGeneration:liveInternal.claimGeneration,attemptId:randomUUID()},409);
    const commercial=await prepareHttps('commercial_control','Commercial-Unit',version,true);
    assert.equal((await admin('GET','/plans/'+plan.id+'/inventory')).stockQuantity,1);
    const checkout={customerId:winner,planVersionId:version.id,operationReference:'f01-commercial-reservation'};
    const racers=await Promise.all([
      request('POST','/admin/orders',login.token,checkout),
      request('POST','/admin/orders',login.token,{...checkout,customerId:loser,operationReference:'f01-losing-reservation'}),
    ]);
    assert.deepEqual(racers.map(r=>r.status).sort(),[201,409]);
    const order=await racers.find(r=>r.status===201).json();
    const owner=order.customerId;
    const outsider=owner===winner ? loser : winner;
    assert.equal(order.sourceId,commercial.id);
    assert.equal(order.claimState,'RESERVED');
    const attempt={customerId:owner,claimGeneration:order.claimGeneration,attemptId:randomUUID()};
    const attemptPath='/orders/'+order.orderId+'/payment-attempt';
    const paymentPath='/orders/'+order.orderId+'/verified-payments';
    await admin('POST',attemptPath,{...attempt,customerId:outsider},409);
    const exposed=await admin('POST',attemptPath,attempt);
    assert.equal(exposed.attemptId,attempt.attemptId);
    await admin('POST',attemptPath,attempt);
    await delay(20);
    const payment={...attempt,provider:'mock_merchant',merchantRealm:'disposable',transactionId:randomUUID(),eventId:randomUUID(),
      amount:'100',currency:'XTR',succeededAt:iso(0),evidenceDigest:createHash('sha256').update('isolated merchant fact').digest('hex')};
    for (const override of [{customerId:outsider},{claimGeneration:randomUUID()},{attemptId:randomUUID()}]) {
      await admin('POST',paymentPath,{...payment,...override},404);
    }
    for (const [override,reason] of [[{amount:'99'},'PRICE_MISMATCH'],[{currency:'XTS'},'CURRENCY_MISMATCH'],
      [{succeededAt:iso(-20)},'PAYMENT_BEFORE_AUTHORIZATION']]) {
      const invalid=await admin('POST',paymentPath,{...payment,...override,eventId:randomUUID(),transactionId:randomUUID()});
      assert.equal(invalid.exception,reason);
      assert.equal(invalid.automaticFulfillment,false);
    }
    assert.equal((await admin('GET','/orders/'+order.orderId)).status,'PENDING_PAYMENT');

    await db.pool.query(`CREATE FUNCTION public.f01_fail_fulfillment() RETURNS trigger LANGUAGE plpgsql
      AS $fn$ BEGIN RAISE EXCEPTION 'Controlled failure after verified payment'; END $fn$;
      CREATE TRIGGER f01_fail_fulfillment BEFORE INSERT ON commerce_fulfillments
      FOR EACH ROW EXECUTE FUNCTION public.f01_fail_fulfillment();`);
    let verified;
    try {
      verified=await admin('POST',paymentPath,payment);
      assert.equal(verified.fulfillment.outcome,'OUTSTANDING');
      const committed=await admin('GET','/payments/'+verified.paymentId);
      assert.equal(committed.verificationMethod,'OWNER_VERIFIED');
      assert.equal(committed.fulfillment,'OUTSTANDING');
      assert.equal((await admin('GET','/orders/'+order.orderId)).status,'PAID_PENDING_FULFILLMENT');
    } finally {
      await db.pool.query('DROP TRIGGER f01_fail_fulfillment ON commerce_fulfillments; DROP FUNCTION public.f01_fail_fulfillment()');
    }
    await start('commercial',publicBases,tls);
    const completed=await Promise.all([
      admin('POST','/payments/'+verified.paymentId+'/fulfill',{}),
      admin('POST','/payments/'+verified.paymentId+'/fulfill',{}),
    ]);
    assert.equal(completed.filter(row=>row.apiKey).length,1);
    assert.equal(new Set(completed.map(row=>row.entitlementId)).size,1);
    const fulfilled=completed.find(row=>row.apiKey);
    assert.equal(fulfilled.outcome,'FULFILLED');
    const replay=await admin('POST',paymentPath,payment);
    assert.equal(replay.replayed,true);
    assert.equal(replay.fulfillment.apiKey,undefined);
    assert.equal(replay.fulfillment.allocationId,fulfilled.allocationId);
    await admin('POST',paymentPath,{...payment,amount:'101'},409);
    await admin('POST',paymentPath,{...payment,evidenceDigest:'a'.repeat(64)},409);
    await admin('POST',paymentPath,{...payment,transactionId:randomUUID()},409);
    const ent=await admin('GET','/customers/'+owner+'/entitlements/'+fulfilled.entitlementId);
    assert.equal(ent.status,'ACTIVE');
    assert.equal(Date.parse(ent.starts_at),Date.parse(payment.succeededAt));
    assert.equal(Date.parse(ent.expires_at)-Date.parse(ent.starts_at),300000);
    assert.ok(Date.parse(ent.activated_at)>=Date.parse(ent.starts_at));
    const receipt=await admin('GET','/orders/'+order.orderId+'/allocation');
    assert.equal(receipt.sourceId,commercial.id);
    assert.equal(receipt.credentialRevisionId,commercial.revision);
    assert.equal(receipt.internalGrant,false);
    assert.deepEqual((await models(fulfilled.apiKey)).data.map(row=>row.id),[publicModel]);
    await invoke(fulfilled.apiKey);
    assert.equal(received.at(-1).max_output_tokens,undefined);
    const reissuePath='/customers/'+owner+'/entitlements/'+fulfilled.entitlementId+'/reissue-key';
    const reissueBody={expectedGeneration:1,operationId:randomUUID()};
    await admin('POST','/customers/'+outsider+'/entitlements/'+fulfilled.entitlementId+'/reissue-key',reissueBody,404);
    const reissued=await admin('POST',reissuePath,reissueBody);
    assert.equal(reissued.generation,2);
    assert.equal((await admin('POST',reissuePath,reissueBody)).apiKey,undefined);
    await admin('POST',reissuePath,{...reissueBody,operationId:randomUUID()},409);
    await invoke(fulfilled.apiKey,requestBody,401);
    const commercialSse=await request('POST','/v1/responses',reissued.apiKey,{...requestBody,stream:true});
    assert.match(await commercialSse.text(),/response\.completed/);
    const commercialUsage=(await admin('GET','/executions')).data.filter(row=>row.allocation_id===fulfilled.allocationId);
    assert.equal(commercialUsage.length,2);
    assert.ok(commercialUsage.every(row=>row.customer_id===owner && row.credential_revision_id===commercial.revision &&
      !row.internal_real && row.total_tokens==='20' && row.usage_state==='valid'));
    await admin('POST','/customers/'+owner+'/api-keys/'+reissued.keyId+'/revoke',{});
    await invoke(reissued.apiKey,requestBody,401);
    assert.equal(received.length,hitsBefore+6);
    assert.equal((await db.pool.query('SELECT count(*) FROM request_billing')).rows[0].count,'0');
    assert.equal((await db.pool.query('SELECT count(*) FROM credit_ledger')).rows[0].count,'0');
    for (const role of ['gateway_runtime','source_admin']) {
      const permission=await db.pool.query("SELECT has_table_privilege($1,'public.internal_real_grants','SELECT,INSERT,UPDATE,DELETE') AS allowed",[role]);
      assert.equal(permission.rows[0].allowed,false);
    }

    // Direct happy path: canonical fact commits before automatic fulfillment.
    await prepareHttps('commercial_control','Direct-Payment-Unit',version,true);
    const directOrder=await admin('POST','/orders',{...checkout,operationReference:'f01-direct-payment'});
    const directAttempt={customerId:winner,claimGeneration:directOrder.claimGeneration,attemptId:randomUUID()};
    await admin('POST','/orders/'+directOrder.orderId+'/payment-attempt',directAttempt);
    await delay(20);
    const directPayment=await admin('POST','/orders/'+directOrder.orderId+'/verified-payments',
      {...payment,...directAttempt,succeededAt:iso(0),eventId:randomUUID(),transactionId:randomUUID()});
    assert.equal(directPayment.exception,null);
    assert.equal(directPayment.fulfillment.outcome,'FULFILLED');
    assert.ok(directPayment.fulfillment.apiKey);
    assert.equal((await admin('GET','/payments/'+directPayment.paymentId)).fulfillment,'FULFILLED');
    assert.deepEqual((await models(directPayment.fulfillment.apiKey)).data.map(row=>row.id),[publicModel]);
    await admin('POST','/customers/'+winner+'/api-keys/'+directPayment.fulfillment.keyId+'/revoke',{});
    await invoke(directPayment.fulfillment.apiKey,requestBody,401);

    await sub.test('inherited access uses one dedicated allowance and native IDs across checkout and execution',async()=>{
      const pkg=await admin('POST','/products',{code:'SOURCE_DRIVEN',name:'Source-driven Responses',categoryId:category.id});
      const level=await admin('POST','/products/'+pkg.id+'/service-tiers',
        {code:'NATIVE',name:'Native models',requirements:{requiredCapabilities:['responses']}});
      const offer=await admin('POST','/products/'+pkg.id+'/plans',
        {serviceTierId:level.id,code:'NATIVE',name:'Native package',durationSeconds:300});
      const terms={serviceTierId:level.id,currency:'XTR',priceAmount:'9007199254740993',durationSeconds:300};
      const native=await admin('POST','/plans/'+offer.id+'/versions',terms);
      assert.equal(native.model_access_policy,'INHERIT_SOURCE');
      assert.deepEqual(native.model_rights,[]);
      assert.equal(native.price_amount,terms.priceAmount);
      assert.equal(native.duration_seconds,terms.durationSeconds);
      assert.deepEqual((await admin('GET','/products/'+pkg.id+'/models')).data,[]);
      const reason=async source=>admin('GET','/sources/'+source.id+'/compatibility/'+native.id);
      const missing=await prepareHttps('commercial_control','Native-No-Protocol',native,true,{attestProtocol:false});
      const incapable=await prepareHttps('commercial_control','Native-No-Capability',native,true,{capabilities:[]});
      const short=await prepareHttps('commercial_control','Native-Too-Short',native,true,{expiresIn:90});
      const internal=await prepareHttps('operational_real','Native-Inside-Only',native,true);
      const internalAlias=await prepareHttps('commercial_control','Native-Inside-Only',native,true);
      assert.ok((await reason(missing)).capabilityReasons.includes('PROFILE_UNVERIFIED'));
      assert.ok((await reason(incapable)).capabilityReasons.includes('REQUIRED_CAPABILITY_MISSING'));
      assert.ok((await reason(short)).operationalReasons.includes('VALIDITY_INSUFFICIENT'));
      assert.ok((await reason(internal)).inventoryReasons.includes('INTERNAL_REAL_ONLY'));
      assert.ok((await reason(internalAlias)).inventoryReasons.includes('INTERNAL_REAL_ONLY'));
      const inventory=()=>admin('GET','/plans/'+offer.id+'/inventory');
      assert.equal((await inventory()).stockQuantity,0);
      const source=await prepareHttps('commercial_control','Native-Independent',native,true);
      const alias=await prepareHttps('commercial_control','Native-Independent',native,true);
      assert.equal((await reason(source)).capabilityCompatible,true);
      assert.equal((await reason(alias)).capabilityCompatible,true);
      assert.equal((await admin('GET','/sources/'+source.id)).inventory.publicEligible,true);
      assert.equal((await inventory()).stockQuantity,1);

      const customer=winner, stranger=loser;
      const checkout={customerId:customer,planVersionId:native.id,operationReference:'native-dedicated-order'};
      const checkouts=await Promise.all([checkout,{...checkout,operationReference:'native-racing-order'}]
        .map(body=>request('POST','/admin/orders',login.token,body)));
      assert.deepEqual(checkouts.map(response=>response.status).sort(),[201,409]);
      const order=await checkouts.find(response=>response.ok).json();
      await admin('POST','/orders',{...checkout,customerId:stranger},409);
      assert.ok([source.id,alias.id].includes(order.sourceId));
      assert.equal((await inventory()).stockQuantity,0);
      const reserved=(await admin('GET','/sources/'+order.sourceId)).inventory;
      assert.equal(reserved.claim.state,'RESERVED');
      assert.equal(reserved.publicEligible,false);
      const attempt={customerId:customer,claimGeneration:order.claimGeneration,attemptId:randomUUID()};
      await admin('POST','/orders/'+order.orderId+'/payment-attempt',attempt);
      await delay(20);
      const fact=await admin('POST','/orders/'+order.orderId+'/verified-payments',
        {...payment,...attempt,amount:terms.priceAmount,succeededAt:iso(0),eventId:randomUUID(),transactionId:randomUUID()});
      assert.equal(fact.fulfillment.outcome,'FULFILLED');
      const {entitlementId,allocationId,apiKey}=fact.fulfillment;
      const entPath='/customers/'+customer+'/entitlements/'+entitlementId;
      assert.equal((await admin('GET',entPath)).model_access_policy,'INHERIT_SOURCE');
      await admin('POST','/customers/'+stranger+'/api-keys',{entitlementId},404);
      const strangerKey=await admin('POST','/customers/'+stranger+'/api-keys',{});
      const universal=await admin('POST','/customers/'+customer+'/api-keys',{});
      const policyPath='/customers/'+customer+'/api-keys/'+universal.id+'/policy';
      const prefer=(id,autoSwitch)=>admin('PATCH',policyPath,
        {policyType:'UNIVERSAL',preferredEntitlementId:id,autoSwitch},200);
      const historical=directPayment.fulfillment.entitlementId;
      await prefer(historical,false);
      assert.deepEqual((await models(universal.apiKey)).data.map(row=>row.id),[publicModel]);
      assert.equal((await invoke(universal.apiKey,{model:'upstream/new-native-model',input:'denied'},403)).error.code,'model_unauthorized');
      await prefer(entitlementId,true);
      const startPosts=received.length;
      for (const key of [apiKey,universal.apiKey]) {
        const list=await models(key,503);
        assert.equal(list.error.code,'source_model_list_unavailable');
      }
      assert.ok(!(await models(strangerKey.apiKey)).data.some(item=>item.id==='upstream/new-native-model'));
      assert.equal(discoveryHits,0);
      const report=async (target,ids)=>{
        discoveryFixtures.set('Bearer '+target.raw,res=>res.writeHead(200,{'Content-Type':'application/json'}).end(
          JSON.stringify({object:'list',data:ids.map(id=>({object:'model',id}))})));
        try {
          return await admin('POST','/sources/'+target.id+'/discovery',{},200);
        } finally { discoveryFixtures.delete('Bearer '+target.raw); }
      };
      const assigned=order.sourceId===source.id ? source : alias;
      const unassigned=order.sourceId===source.id ? alias : source;
      await report(unassigned,['Other/Model']);
      assert.equal((await models(apiKey,503)).error.code,'source_model_list_unavailable');
      assert.deepEqual((await report(assigned,['Vendor/Reported:V1'])).models,['Vendor/Reported:V1']);
      for (const key of [apiKey,universal.apiKey]) {
        const list=await models(key);
        assert.deepEqual(list.data.map(item=>item.id),['Vendor/Reported:V1']);
        assert.equal(JSON.stringify(list).includes(base),false);
      }
      assert.ok(!(await models(strangerKey.apiKey)).data.some(item=>item.id==='Vendor/Reported:V1'));
      assert.equal(discoveryHits,2);
      const second=await prepareHttps('commercial_control','Native-Second-Independent',native,true);
      const secondOrder=await admin('POST','/orders',{...checkout,operationReference:'native-alt-entitlement'});
      assert.equal(secondOrder.sourceId,second.id);
      const secondAttempt={customerId:customer,claimGeneration:secondOrder.claimGeneration,attemptId:randomUUID()};
      await admin('POST','/orders/'+secondOrder.orderId+'/payment-attempt',secondAttempt);
      await delay(20);
      const secondFact=await admin('POST','/orders/'+secondOrder.orderId+'/verified-payments',
        {...payment,...secondAttempt,amount:terms.priceAmount,succeededAt:iso(0),eventId:randomUUID(),transactionId:randomUUID()});
      assert.equal(secondFact.fulfillment.outcome,'FULFILLED');
      const secondEntitlement=secondFact.fulfillment.entitlementId;
      await report(second,['Independent/Reported']);
      assert.deepEqual((await models(universal.apiKey)).data.map(row=>row.id),['Vendor/Reported:V1']);
      await prefer(secondEntitlement,true);
      assert.deepEqual((await models(universal.apiKey)).data.map(row=>row.id),['Independent/Reported']);
      assert.deepEqual((await models(apiKey)).data.map(row=>row.id),['Vendor/Reported:V1']);
      await prefer(entitlementId,true);
      const body={model:'upstream/new-native-model',input:'Native request'};
      await invoke(strangerKey.apiKey,body,403);
      await invoke(apiKey,{...body,previous_response_id:'resp_cross_source'},400);
      assert.equal(received.length,startPosts);
      assert.equal((await invoke(apiKey,body)).model,body.model);
      assert.equal(received.at(-1).model,body.model);
      const denied=await invoke(universal.apiKey,{...body,model:publicModel,input:'deny-model'},404);
      assert.equal(denied.error.code,'model_not_found');
      assert.equal(JSON.stringify(denied).includes('private supplier detail'),false);
      assert.equal(received.at(-1).model,publicModel);
      assert.equal((await invoke(universal.apiKey,{...body,input:'limit'},429)).error.code,'insufficient_quota');
      assert.equal(received.length,startPosts+3);
      const traces=(await db.pool.query(`SELECT x.source_id,x.model_id,x.upstream_model,u.total_tokens
        FROM subscription_executions x JOIN subscription_execution_usage u USING(request_id)
        WHERE x.allocation_id=$1 ORDER BY x.admitted_at`,[allocationId])).rows;
      assert.equal(traces.length,3);
      assert.ok(traces.every(row=>row.source_id===order.sourceId && row.model_id===null));
      assert.equal(traces[0].upstream_model,body.model);
      assert.equal(traces[0].total_tokens,'20');
      const reissued=await admin('POST',entPath+'/reissue-key',{expectedGeneration:1,operationId:randomUUID()});
      await invoke(apiKey,body,401);
      assert.deepEqual((await models(reissued.apiKey)).data.map(row=>row.id),['Vendor/Reported:V1']);
      await db.pool.query("UPDATE source_model_observations SET success_at=clock_timestamp()-interval '25 hours',started_at=clock_timestamp()-interval '25 hours' WHERE source_id=$1",[assigned.id]);
      assert.equal((await models(reissued.apiKey,503)).error.code,'source_model_list_unavailable');
      assert.equal((await report(assigned,[])).status,'SUCCESS');
      assert.deepEqual((await models(reissued.apiKey)).data,[]);
      await admin('POST',entPath+'/revoke',{reason:'Controlled inherited entitlement revocation'});
      assert.equal((await invoke(reissued.apiKey,body,403)).error.code,'entitlement_revoked');
      assert.deepEqual((await models(reissued.apiKey)).data,[]);
      await admin('POST','/customers/'+customer+'/entitlements/'+secondEntitlement+'/revoke',{reason:'Controlled secondary entitlement revocation'});
      assert.deepEqual((await models(universal.apiKey)).data.map(row=>row.id),[publicModel]);
      assert.equal(received.length,startPosts+3);
    });

    await sub.test('complimentary grants allocate public inventory once without payment evidence',async()=>{
      const catalogCategory=await admin('POST','/categories',{name:'Complimentary fixture category'});
      assert.equal(catalogCategory.code,null);
      const product=await admin('POST','/products',{name:'Complimentary fixture',categoryId:catalogCategory.id});
      assert.equal(product.code,null);
      const tier=await admin('POST','/products/'+product.id+'/service-tiers',
        {name:'Complimentary tier',requirements:{requiredCapabilities:['responses']}});
      assert.equal(tier.code,null);
      const plan=await admin('POST','/products/'+product.id+'/plans',
        {serviceTierId:tier.id,name:'Complimentary package',durationSeconds:300});
      const published=await admin('POST','/plans/'+plan.id+'/versions',
        {serviceTierId:tier.id,durationSeconds:300,currency:'XTR',priceAmount:'60',initialOnly:true});
      assert.equal(published.tier_snapshot.code,null);
      await admin('POST','/plans/'+plan.id+'/versions',
        {serviceTierId:tier.id,durationSeconds:300,currency:'XTR',priceAmount:'60',initialOnly:true},409);

      const route='/customers/'+winner+'/complimentary-subscription-grants';
      const preflight=(filters={})=>admin('GET',route+'/preflight?'+new URLSearchParams({planVersionId:published.id,...filters}));
      const body={planVersionId:published.id,operationId:randomUUID(),reason:'Controlled trial'};
      const internalOnly=await prepareHttps('operational_real','Complimentary-Internal',published,true);
      assert.equal((await preflight()).blockReason,'NO_ELIGIBLE_SOURCE');
      await admin('POST',route,{...body,sourceId:internalOnly.id},409);

      const dedicated=await prepareHttps('commercial_control','Complimentary-Dedicated',published,true);
      const alias=await prepareHttps('commercial_control','Complimentary-Dedicated',published,true);
      const available=await preflight();
      assert.equal(available.blockReason,null);
      assert.equal(available.gatewayMode,'commercial');
      assert.ok(available.sources.some(source=>source.id===dedicated.id));
      assert.ok(!available.sources.some(source=>source.id===internalOnly.id));
      const revenuePath='/operations/overview?from='+encodeURIComponent(iso(-300))+'&to='+encodeURIComponent(iso(300));
      const before=(await admin('GET',revenuePath)).business.revenue;
      const responses=await Promise.all([1,2].map(()=>admin('POST',route,{...body,sourceId:dedicated.id})));
      const created=responses.find(value=>value.created);
      const replay=responses.find(value=>!value.created);
      assert.ok(created.apiKey);
      assert.equal(replay.apiKey,undefined);
      assert.equal(created.sourceId,dedicated.id);
      assert.equal(created.entitlementId,replay.entitlementId);
      assert.equal(created.paymentId,null);
      assert.equal(created.grantOrigin,'COMPLIMENTARY');
      assert.equal(created.gatewayBaseUrl,null);
      assert.equal(Date.parse(created.expiresAt)-Date.parse(created.startsAt),300000);
      await admin('POST',route,{...body,sourceId:alias.id},409);
      await admin('POST','/customers/'+loser+'/complimentary-subscription-grants',
        {...body,operationId:randomUUID(),sourceId:alias.id},409);
      const order=await admin('GET','/orders/'+created.orderId);
      assert.equal(order.reason,'COMPLIMENTARY_GRANT');
      assert.equal(order.paymentFactCount,0);
      assert.equal(order.priceAmount,'60');
      assert.deepEqual((await admin('GET',revenuePath)).business.revenue,before);
      const audit=await admin('GET','/audit-logs?action=commerce.complimentary.grant&targetId='+created.entitlementId);
      assert.equal(audit.data.length,1);
      assert.equal(audit.data[0].metadata.operationId,body.operationId);
      assert.equal(JSON.stringify(audit).includes(created.apiKey),false);
      assert.equal(JSON.stringify(created).includes(dedicated.raw),false);
      const entitlement='/customers/'+winner+'/entitlements/'+created.entitlementId;
      const access='/customers/'+winner+'/effective-access';
      const packageAccess=()=>admin('GET',access+'?keyId='+created.keyId);
      assert.deepEqual(await packageAccess(),{status:'CONDITIONAL',reason:'REQUEST_CHECK_REQUIRED'});
      const disabled=await admin('PATCH','/customers/'+winner,{active:false},200);
      assert.equal(disabled.lifecycle_condition,'DISABLED');
      assert.equal((await packageAccess()).reason,'CUSTOMER_DISABLED');
      assert.equal((await admin('GET','/customers/'+winner+'/api-keys?keyId='+created.keyId)).data[0].lifecycle_condition,'ACTIVE');
      await admin('PATCH','/customers/'+winner,{active:true},200);
      assert.equal((await admin('GET',entitlement)).allocation.grantOrigin,'COMPLIMENTARY');
      assert.equal((await admin('GET','/sources/'+dedicated.id+'/allocations')).data[0].grantOrigin,'COMPLIMENTARY');
      const key=(await admin('GET','/customers/'+winner+'/api-keys?keyId='+created.keyId)).data[0];
      assert.equal(key.policy_type,'RESTRICTED');
      assert.equal(key.preferred_entitlement_id,created.entitlementId);
      assert.equal(key.auto_switch,false);
      const input={model:'native-grant-model',input:'Complimentary fixture'};
      assert.equal((await invoke(created.apiKey,input)).model,input.model);
      const zone=encodeURIComponent('Asia/Ho_Chi_Minh');
      const usageRoute='/operations/usage?subscriptionId='+created.entitlementId+'&timeZone='+zone;
      let grantUsage=await admin('GET',usageRoute);
      for (let attempt=0;grantUsage.summary.completed===0 && attempt<20;attempt++) {
        await delay(50);
        grantUsage=await admin('GET',usageRoute);
      }
      const grantHistory=await admin('GET','/operations/executions?subscriptionId='+created.entitlementId);
      assert.equal(grantUsage.summary.completed,1);
      assert.equal(grantUsage.series[0].bucket,new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Ho_Chi_Minh',
        dateStyle:'short'}).format(new Date(grantHistory.data[0].admitted_at)));
      await admin('GET','/operations/usage?timeZone=Invalid',undefined,400);

      const sourcePath='/sources/'+dedicated.id;
      const probeCount=received.length;
      const discoveryCount=discoveryHits;
      const sourceAllocationBefore=(await admin('GET',sourcePath+'/allocations')).data[0];
      await admin('POST',sourcePath+'/disable',{});
      assert.equal((await packageAccess()).reason,'SOURCE_INACTIVE');
      assert.equal((await admin('GET',sourcePath+'/allocations')).data[0].accessBlocker,'SOURCE_INACTIVE');
      const disabledSource = await admin('GET',sourcePath+'/lifecycle');
      assert.equal(disabledSource.canRestoreAllocated,true);
      assert.equal(disabledSource.deleteBlocker,'BUSINESS_HISTORY');
      await db.pool.query("UPDATE source_provider_policies SET enabled=false WHERE provider='https_control' AND realm='commercial_control'");
      try {
        const blocked=await admin('POST',sourcePath+'/restore-allocated',{version:disabledSource.version},409);
        assert.equal(blocked.error.code,'source_restore_unavailable');
        assert.equal((await admin('GET',sourcePath)).status,'DISABLED');
      } finally {
        await db.pool.query("UPDATE source_provider_policies SET enabled=true WHERE provider='https_control' AND realm='commercial_control'");
      }
      await admin('POST',sourcePath+'/restore-allocated',{version:disabledSource.version});
      await admin('POST',sourcePath+'/restore-allocated',{version:disabledSource.version},409);
      assert.deepEqual((await admin('GET',sourcePath+'/allocations')).data[0],sourceAllocationBefore);
      assert.equal((await packageAccess()).status,'CONDITIONAL');
      assert.equal(received.length,probeCount);
      assert.equal(discoveryHits,discoveryCount);
      assert.equal((await admin('GET','/operations/executions?subscriptionId='+created.entitlementId)).total,grantHistory.total);
      const maintenance=(await db.pool.query(
        "SELECT public.admin_effective_access($1,$2,NULL,'off',ARRAY[]::text[]) AS result",[winner,created.keyId])).rows[0].result;
      assert.deepEqual(maintenance,{status:'BLOCKED',reason:'GATEWAY_OFF'});

      await admin('POST',entitlement+'/revoke',{reason:'Controlled trial ended'});
      assert.equal((await invoke(created.apiKey,input,403)).error.code,'entitlement_revoked');
      assert.equal((await packageAccess()).reason,'SUBSCRIPTION_INACTIVE');
      const revokedAllocation=(await admin('GET',sourcePath+'/allocations')).data[0];
      assert.equal(revokedAllocation.allocationState,'FULFILLED');
      assert.equal(revokedAllocation.subscriptionLifecycle,'REVOKED');
      assert.equal(revokedAllocation.keyLifecycle,'ACTIVE');
      assert.equal((await preflight()).blockReason,'NO_ELIGIBLE_SOURCE');

      const automatic=await prepareHttps('commercial_control','Complimentary-Automatic',published,true);
      const retry={...body,operationId:randomUUID()};
      await db.pool.query(`CREATE FUNCTION public.reject_grant_delivery() RETURNS trigger LANGUAGE plpgsql
        AS $trigger$ BEGIN RAISE EXCEPTION 'Controlled grant rollback' USING ERRCODE='23514'; END $trigger$;
        CREATE TRIGGER reject_grant_delivery BEFORE INSERT ON commerce_delivery_keys
        FOR EACH ROW EXECUTE FUNCTION public.reject_grant_delivery();`);
      try { await admin('POST',route,retry,409); }
      finally { await db.pool.query('DROP TRIGGER reject_grant_delivery ON commerce_delivery_keys; DROP FUNCTION public.reject_grant_delivery()'); }
      assert.equal((await preflight()).blockReason,null);
      assert.equal((await db.pool.query("SELECT count(*)::int AS count FROM commerce_orders WHERE operation_key=$1",
        ['complimentary:'+retry.operationId])).rows[0].count,0);
      const automaticGrant=await admin('POST',route,retry);
      assert.equal(automaticGrant.sourceId,automatic.id);
      assert.ok(automaticGrant.apiKey);
      const universalGrantKey=await admin('POST','/customers/'+winner+'/api-keys',{});
      assert.deepEqual(await admin('GET',access+'?keyId='+universalGrantKey.id),
        {status:'CONDITIONAL',reason:'REQUEST_CHECK_REQUIRED'});
      const legacyKey=await admin('POST','/customers/'+winner+'/api-keys',{});
      const legacyRow=async()=> (await admin('GET','/customers/'+winner+'/api-keys?keyId='+legacyKey.id)).data[0];
      const invalidWriter=await db.pool.connect();
      try {
        await invalidWriter.query('BEGIN');
        await invalidWriter.query('SET LOCAL session_replication_role=replica');
        await invalidWriter.query('UPDATE api_keys SET active=true,revoked_at=now(),expires_at=now()+interval \'1 hour\' WHERE id=$1',[legacyKey.id]);
        await invalidWriter.query('COMMIT');
      } finally { await invalidWriter.query('ROLLBACK'); invalidWriter.release(); }
      assert.equal((await legacyRow()).active,true);
      assert.equal((await legacyRow()).lifecycle_condition,'REVOKED');
      const activeKeys=await admin('GET','/customers/'+winner+'/api-keys?status=ACTIVE&keyId='+legacyKey.id);
      assert.deepEqual(activeKeys.data,[]);
      await invoke(legacyKey.apiKey,input,401);
      await db.pool.query("UPDATE api_keys SET expires_at=now()-interval '1 second' WHERE id=$1",[legacyKey.id]);
      assert.equal((await legacyRow()).lifecycle_condition,'REVOKED');
      assert.equal((await legacyRow()).active,false);
      await assert.rejects(db.pool.query('UPDATE api_keys SET revoked_at=NULL WHERE id=$1',[legacyKey.id]),error=>error.code==='23514');
      await db.pool.query("UPDATE api_keys SET expires_at=now()-interval '1 second',active=false WHERE id=$1",[universalGrantKey.id]);
      const expired=(await admin('GET','/customers/'+winner+'/api-keys?keyId='+universalGrantKey.id+'&status=EXPIRED')).data[0];
      assert.equal(expired.lifecycle_condition,'EXPIRED');

      const manual=await prepareHttps('commercial_control','Selector-Manual',published,true,{name:'Zeta manual inventory'});
      const external=await prepareHttps('commercial_control','Selector-External',published,true,
        {name:'Alpha purchased inventory',sourceType:'EXTERNAL_PURCHASED'});
      await prepareHttps('commercial_control','Selector-Incompatible',published,true,{name:'Incompatible inventory',capabilities:[]});
      await prepareHttps('commercial_control','Selector-Short',published,true,{name:'Short inventory',expiresIn:45});
      const pageOne=await preflight({strategy:'manual',limit:1,selectedSourceId:external.id});
      assert.deepEqual(pageOne.sources.map(({id,origin})=>[id,origin]),[[manual.id,'MANUAL']]);
      assert.equal(pageOne.hasMore,true);
      assert.equal(pageOne.selectedSource.id,external.id);
      const pageTwo=await preflight({strategy:'manual',limit:1,offset:1});
      assert.deepEqual(pageTwo.sources.map(({id,origin})=>[id,origin]),[[external.id,'EXTERNAL_PURCHASED']]);
      assert.ok(Date.parse(pageTwo.sources[0].verifiedValidUntil)>Date.now());
      assert.equal(pageTwo.hasMore,false);
      assert.deepEqual((await preflight({search:'alpha PURCHASED'})).sources.map(row=>row.id),[external.id]);
      assert.deepEqual((await preflight({search:'No matching Source'})).sources,[]);
      assert.deepEqual((await preflight({strategy:'automatic'})).sources,[]);
      assert.equal(JSON.stringify(pageOne).includes(external.raw),false);

      const competingOrder=await admin('POST','/orders',
        {customerId:loser,planVersionId:published.id,operationReference:randomUUID()});
      assert.equal(competingOrder.sourceId,manual.id);
      const lostSelection=await admin('POST',route,{...body,operationId:randomUUID(),sourceId:manual.id},409);
      assert.equal(lostSelection.error.code,'grant_selected_source_unavailable');
      const refreshed=await preflight({selectedSourceId:manual.id});
      assert.equal(refreshed.selectedSource,null);
      assert.deepEqual(refreshed.sources.map(row=>row.id),[external.id]);

      const shortPlan=await admin('POST','/products/'+product.id+'/plans',
        {serviceTierId:tier.id,name:'Short complimentary package',durationSeconds:1});
      const shortVersion=await admin('POST','/plans/'+shortPlan.id+'/versions',
        {serviceTierId:tier.id,durationSeconds:1,currency:'XTR',priceAmount:'0',initialOnly:true});
      await prepareHttps('commercial_control','Complimentary-Short',shortVersion,true);
      const shortGrant=await admin('POST',route,{...body,planVersionId:shortVersion.id,operationId:randomUUID()});
      await delay(1100);
      await invoke(shortGrant.apiKey,input,401);
      assert.equal((await admin('GET','/customers/'+winner+'/entitlements/'+shortGrant.entitlementId)).lifecycle_condition,'EXPIRED');
      const expiredSubscriptions=(await admin('GET','/customers/'+winner+'/entitlements?lifecycle=EXPIRED')).data;
      assert.ok(expiredSubscriptions.some(row=>row.id===shortGrant.entitlementId));
      const activeSubscriptions=(await admin('GET','/customers/'+winner+'/entitlements?lifecycle=ACTIVE')).data;
      assert.ok(activeSubscriptions.some(row=>row.id===automaticGrant.entitlementId));
      assert.ok(!activeSubscriptions.some(row=>row.id===shortGrant.entitlementId || row.id===created.entitlementId));
    });

    // A verified payment beyond the held window is durable but quarantined.
    await db.pool.query('INSERT INTO checkout_policies(revision,hold_seconds) VALUES(2,2)');
    await prepareHttps('commercial_control','Late-Payment-Unit',version,true);
    const lateOrder=await admin('POST','/orders',{...checkout,operationReference:'f01-late-payment'});
    const lateAttempt={customerId:winner,claimGeneration:lateOrder.claimGeneration,attemptId:randomUUID()};
    await admin('POST','/orders/'+lateOrder.orderId+'/payment-attempt',lateAttempt);
    await delay(Math.max(10,Date.parse(lateOrder.paymentDeadline)-Date.now()+100));
    const lateFact=await admin('POST','/orders/'+lateOrder.orderId+'/verified-payments',{...payment,...lateAttempt,
      succeededAt:iso(0),eventId:randomUUID(),transactionId:randomUUID()});
    assert.equal(lateFact.exception,'PAYMENT_AFTER_DEADLINE');
    assert.equal(lateFact.automaticFulfillment,false);
    let lateState;
    for (let attempt=0;attempt<50;attempt++) {
      lateState=(await admin('GET','/orders/'+lateOrder.orderId)).claimState;
      if (lateState==='QUARANTINED') break;
      await delay(200);
    }
    assert.equal(lateState,'QUARANTINED');
    assert.equal((await admin('GET','/payments/'+lateFact.paymentId)).fulfillment,'REVIEW');

    await sub.test('Owner-authorized inherited HTTPS acceptance uses the validated native model',async inheritedTest=>{
      const priorDiscoveryHits=discoveryHits;
      const codex=process.platform==='win32' && process.env.SHOP_TNS_TEST_CODEX;
      const requestBytes=codex ? 131072 : 2048;
      const postLimit=codex ? 5 : 3;
      await start('off',publicBases,tls);
      const customer=(await admin('POST','/customers',{name:'Inherited HTTPS acceptance'})).id;
      const plan=await admin('POST','/products/'+product.id+'/plans',
        {serviceTierId:tier.id,code:'INHERITED_HTTPS',name:'Inherited HTTPS acceptance',durationSeconds:420});
      const version=await admin('POST','/plans/'+plan.id+'/versions',
        {serviceTierId:tier.id,currency:'XTR',priceAmount:'0',durationSeconds:420});
      const raw='mock-'+randomUUID(), nativeModel='Vendor/Native-HTTPS';
      const header='Bearer '+raw;
      const listed=[nativeModel,'Other/Unscoped'];
      discoveryFixtures.set(header,res=>res.writeHead(200,{'Content-Type':'application/json'})
        .end(JSON.stringify({object:'list',data:listed.map(id=>({id}))})));
      validationProbes.set(header,(body,res)=>{
        assert.equal(body.model,nativeModel);
        res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({object:'response',status:'completed',
          id:'resp_validation',model:nativeModel,output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'OK'}]}]}));
      });
      try {
        const source=await admin('POST','/sources/validate-and-save',
          {name:'Controlled inherited HTTPS Source',baseUrl:base,apiKey:raw,productId:product.id,serviceTierId:tier.id,
            expiresAt:iso(1800),validationModel:nativeModel},200);
        validationProbes.delete(header);
        const path='/sources/'+source.id;
        const {identity}=await admin('GET',path+'/profiles');
        const ownerAuthorization={basis:'OWNER_CONTROLLED_UPSTREAM',reference:'inherited-controlled-tls',
          permitsInternalGateway:true,permitsModelDiscovery:true,capabilities:['responses']};
        const authorization={purpose:'OWNER_INTEGRATION_ACCEPTANCE',baseUrl:base,credentialRevisionId:identity.credentialRevisionId,
          upstreamModelId:nativeModel,expiresAt:iso(900),maxPosts:postLimit,requestBytes,maxOutputTokens:512,ownerAuthorization};
        const grant={planVersionId:version.id,sourceId:source.id,operationReference:'inherited-https-controlled',
          reason:'Controlled inherited HTTPS acceptance',authorization};
        assert.equal(version.model_access_policy,'INHERIT_SOURCE');
        assert.deepEqual(version.model_rights,[]);
        const postsBefore=received.length;
        const payFacts=async()=>(await db.pool.query('SELECT count(*) FROM commerce_payment_facts')).rows[0].count;
        const paymentCount=await payFacts();
        const grantWith=(values,status=409)=>admin('POST',grantPath(customer),
          {...grant,authorization:{...authorization,...values}},status);
        await json('POST','/admin'+grantPath(customer),null,grant,401);
        await admin('POST',grantPath(customer),{...grant,authorization:undefined},409);
        await grantWith({ownerAuthorization:undefined},400);
        await grantWith({ownerAuthorization:{...ownerAuthorization,permitsInternalGateway:false}},400);
        await grantWith({ownerAuthorization:{...ownerAuthorization,permitsModelDiscovery:false}});
        await grantWith({ownerAuthorization:undefined,evidenceDigest:'a'.repeat(64),productModelId:model.id});
        await grantWith({productModelId:model.id});
        await grantWith({credentialRevisionId:randomUUID()});
        await grantWith({upstreamModelId:listed[1]});
        await grantWith({upstreamModelId:nativeModel.toLowerCase()});
        await grantWith({expiresAt:iso(-60)});
        await grantWith({baseUrl:'https://unapproved.invalid/v1'},400);
        await admin('POST',grantPath(customer),{...grant,sourceId:realSource.id,
          authorization:{...authorization,credentialRevisionId:realSource.revision}},409);
        // A retained successful snapshot cannot justify a grant after the latest attempt fails
        // or when its freshness will end before the subscription does.
        await db.pool.query("UPDATE source_model_observations SET outcome='UPSTREAM_REJECTED' WHERE source_id=$1",[source.id]);
        await grantWith({});
        await db.pool.query("UPDATE source_model_observations SET outcome='SUCCESS',success_at=clock_timestamp()-interval '23 hours 58 minutes' WHERE source_id=$1",[source.id]);
        await grantWith({});
        await db.pool.query("UPDATE source_model_observations SET success_at=validated_at WHERE source_id=$1",[source.id]);
        assert.equal(received.length,postsBefore);

        const issued=await admin('POST',grantPath(customer),grant);
        assert.equal(issued.paymentId,null);
        assert.equal(await payFacts(),paymentCount);
        assert.equal((await admin('POST',grantPath(customer),grant)).apiKey,undefined);
        await grantWith({maxPosts:postLimit+1});
        await admin('POST',grantPath(loser),grant,409);
        const stored=(await db.pool.query(`SELECT g.model_id,g.upstream_model,g.owner_authorization,g.evidence_digest,
          f.customer_id,f.source_id,f.plan_version_id,f.credential_revision_id,f.profile_id,f.allowance_id,f.payment_id
          FROM internal_real_grants g JOIN commerce_fulfillments f ON f.id=g.allocation_id WHERE g.allocation_id=$1`,[issued.allocationId])).rows[0];
        assert.deepEqual(stored,{model_id:null,upstream_model:nativeModel,owner_authorization:ownerAuthorization,evidence_digest:null,
          customer_id:customer,source_id:source.id,plan_version_id:version.id,credential_revision_id:identity.credentialRevisionId,
          profile_id:null,allowance_id:null,payment_id:null});
        const subPath='/customers/'+customer+'/entitlements/'+issued.entitlementId;
        const purchased=await admin('GET',subPath);
        assert.equal(purchased.model_access_policy,'INHERIT_SOURCE');
        assert.deepEqual(purchased.model_rights,[]);
        assert.equal(purchased.allocation.sourceId,source.id);
        assert.equal(purchased.allocation.keyId,issued.keyId);
        const keyRows=(await admin('GET','/customers/'+customer+'/api-keys')).data;
        assert.equal(keyRows[0].policy_type,'RESTRICTED');
        assert.equal(keyRows[0].preferred_entitlement_id,issued.entitlementId);
        assert.equal(keyRows[0].package_key,true);
        assert.equal((await admin('GET',path)).inventory.internalOnly,true);
        assert.equal((await admin('GET',path+'/compatibility/'+version.id)).preliminaryPublicInventoryEligible,false);
        assert.equal((await admin('GET','/plans/'+plan.id+'/inventory')).stockQuantity,0);
        await admin('POST',path+'/identity',{provider:'https_control',realm:'commercial_control',scopeType:'RESOURCE',
          accountExternalId:'Controlled-Https',resourceExternalId:'Already-Internal',adapter:'tls',adapterVersion:1},409);

        const nativeBody={model:nativeModel,input:'Controlled inherited HTTPS request'};
        await models(issued.apiKey,503);
        await start('internal','[]',tls);
        assert.deepEqual((await models(issued.apiKey)).data,[]);
        await invoke(issued.apiKey,nativeBody,503);
        await start('internal',publicBases,tls);
        await admin('POST',path+'/discovery',{},409);
        await admin('POST',path+'/internal-model-discovery',{allocationId:issued.allocationId},409);
        assert.deepEqual((await models(issued.apiKey)).data.map(entry=>entry.id),[nativeModel]);
        assert.equal(discoveryHits,priorDiscoveryHits+1);
        assert.equal((await invoke(issued.apiKey,{...nativeBody,model:listed[1]},403)).error.code,'model_unauthorized');
        assert.equal((await invoke(issued.apiKey,{...nativeBody,model:nativeModel.toLowerCase()},403)).error.code,'model_unauthorized');
        assert.equal((await invoke(issued.apiKey,{...nativeBody,max_output_tokens:513},400)).error.code,'internal_scope_request_limit');
        assert.equal((await invoke(issued.apiKey,{...nativeBody,input:'x'.repeat(requestBytes+100)},400)).error.code,'internal_scope_request_limit');

        const probe=await invoke(issued.apiKey,nativeBody);
        assert.equal(probe.model,nativeModel);
        assert.equal(received.at(-1).model,nativeModel);
        assert.equal(received.at(-1).max_output_tokens,512);
        const stream=await request('POST','/v1/responses',issued.apiKey,{...nativeBody,stream:true});
        assert.equal(stream.status,200);
        assert.match(await stream.text(),/response\.completed/);

        const usagePath='/customers/'+customer+'/usage?apiKeyId='+issued.keyId;
        const timeout=Date.now()+5000;
        let traces;
        do {
          traces=(await admin('GET',usagePath)).data;
          if (traces.length===2 && traces.every(row=>row.persistence_state==='finalized')) break;
          await delay(30);
        } while (Date.now()<timeout);
        assert.equal(traces.length,2);
        assert.ok(traces.every(row=>row.persistence_state==='finalized' && row.internal_real && row.source_id===source.id &&
          row.client_id===customer && row.subscription_id===issued.entitlementId && row.allocation_id===issued.allocationId &&
          row.api_key_id===issued.keyId && row.credential_revision_id===identity.credentialRevisionId &&
          row.upstream_model===nativeModel && row.reported_model===nativeModel && row.total_tokens==='20' && row.charged_units===null));
        assert.deepEqual(new Set(traces.map(row=>row.protocol)),new Set(['JSON','SSE']));
        const modelIds=(await db.pool.query('SELECT model_id FROM subscription_executions WHERE allocation_id=$1',[issued.allocationId])).rows;
        assert.deepEqual(modelIds,[{model_id:null},{model_id:null}]);

        await db.pool.query("UPDATE source_model_observations SET success_at=clock_timestamp()-interval '25 hours' WHERE source_id=$1",[source.id]);
        assert.equal((await models(issued.apiKey,503)).error.code,'source_model_list_unavailable');
        await db.pool.query("UPDATE source_model_observations SET success_at=validated_at WHERE source_id=$1",[source.id]);
        if (codex) await inheritedTest.test('Installed Codex completes a tool round-trip through the inherited HTTPS allocation',async agentTest=>{
          const {configText,clientEnv}=require('./upstream-gateway/native-agent.cjs');
          const directory=await mkdtemp(join(tmpdir(),'tns-inherited-https-'));
          const workspace=await mkdtemp(join(__dirname,'../.test-data/tns-inherited-workspace-'));
          agentTest.after(()=>Promise.all([directory,workspace].map(path=>rm(path,{recursive:true,force:true,maxRetries:5}))));
          await writeFile(join(directory,'config.toml'),configText(origin+'/v1',workspace,nativeModel));
          const callId='tns_inherited_https_local_tool';
          const command='if ($env:SHOP_TNS_API_KEY) { throw "unexpected child credential" }; Write-Output TNS_HTTPS_TOOL_PASS';
          const tool={type:'function_call',status:'completed',call_id:callId,name:'exec_command',
            arguments:JSON.stringify({cmd:command,max_output_tokens:1000})};
          let commandResult;
          agentFixtures.set(header,(body,res)=>{
            const reply=body.input.find(item=>item.type==='function_call_output' && item.call_id===callId);
            if (reply) commandResult=reply.output;
            const item=reply ? {type:'message',id:'msg_inherited',role:'assistant',content:[{type:'output_text',text:'INHERITED_HTTPS_TOOL_OK'}]} : tool;
            const response={id:'resp_'+randomUUID().replaceAll('-',''),object:'response',status:'completed',model:nativeModel,output:[item],usage,max_output_tokens:body.max_output_tokens};
            const signal=(type,data)=>'event: '+type+'\ndata: '+JSON.stringify({type,...data})+'\n\n';
            res.writeHead(200,{'Content-Type':'text/event-stream'});
            res.end(signal('response.created',{response:{...response,status:'in_progress',output:[]}})
              +signal('response.output_item.added',{output_index:0,item:{...item,...(reply?{content:[]}:{status:'in_progress'})}})
              +(reply ? signal('response.output_text.delta',{output_index:0,content_index:0,delta:item.content[0].text})
                : signal('response.function_call_arguments.delta',{output_index:0,delta:tool.arguments})
                  +signal('response.function_call_arguments.done',{output_index:0,arguments:tool.arguments}))
              +signal('response.output_item.done',{output_index:0,item})+signal('response.completed',{response}));
          });
          try {
            const run=promisify(execFile)(codex,['exec','--strict-config','--skip-git-repo-check','--json',
              'Run the local acceptance test and summarize the result.'],
              {cwd:workspace,env:clientEnv(directory,issued.apiKey),windowsHide:true,timeout:45000});
            run.child.stdin.end();
            const {stdout}=await run.catch(()=>{throw new Error('Controlled Codex execution failed');});
            const events=stdout.split(/\r?\n/).filter(line=>line.startsWith('{')).map(line=>JSON.parse(line));
            const tools=events.filter(event=>event.item).map(event=>[event.type,event.item.type,event.item.exit_code]);
            const commandSummary=JSON.stringify(commandResult) ?? '';
            const diagnostic=commandSummary.replaceAll(issued.apiKey,'[redacted]').replaceAll(raw,'[redacted]').slice(0,450);
            assert.ok(events.some(event=>event.item?.type==='command_execution' && event.item?.exit_code===0),
              JSON.stringify({tools,diagnostic}));
            assert.ok(events.some(event=>event.item?.text==='INHERITED_HTTPS_TOOL_OK'));
            assert.ok(commandSummary.includes('TNS_HTTPS_TOOL_PASS'));
            const deadline=Date.now()+5000;
            let agentUsage;
            do {
              agentUsage=(await admin('GET',usagePath)).data.filter(row=>!traces.some(probe=>probe.id===row.id));
              if (agentUsage.length===2 && agentUsage.every(row=>row.persistence_state==='finalized')) break;
              await delay(30);
            } while (Date.now()<deadline);
            assert.equal(agentUsage.length,2);
            assert.ok(agentUsage.every(row=>row.persistence_state==='finalized' && row.protocol==='SSE' &&
              row.upstream_model===nativeModel && row.reported_model===nativeModel && row.source_id===source.id &&
              row.subscription_id===issued.entitlementId && row.allocation_id===issued.allocationId &&
              row.api_key_id===issued.keyId && row.charged_units===null && row.total_tokens==='20'));
          } finally {
            agentFixtures.delete(header);
          }
        });
        const changed=(await db.pool.query('INSERT INTO source_credential_revisions(source_id) VALUES($1) RETURNING id',[source.id])).rows[0].id;
        await db.pool.query('UPDATE source_readiness SET credential_revision_id=$2 WHERE source_id=$1',[source.id,changed]);
        assert.deepEqual((await models(issued.apiKey)).data,[]);
        assert.equal((await invoke(issued.apiKey,nativeBody,503)).error.code,'source_revision_changed');
        await db.pool.query('UPDATE source_readiness SET credential_revision_id=$2 WHERE source_id=$1',[source.id,identity.credentialRevisionId]);

        await start('commercial',publicBases,tls);
        assert.deepEqual((await models(issued.apiKey)).data,[]);
        await invoke(issued.apiKey,nativeBody,503);
        await admin('POST',grantPath(customer),grant,503);
        await start('internal',publicBases,tls);
        await db.pool.query("UPDATE sources SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[source.id]);
        assert.equal((await invoke(issued.apiKey,nativeBody,503)).error.code,'source_expired');
        await db.pool.query("UPDATE sources SET expires_at=clock_timestamp()+interval '20 minutes' WHERE id=$1",[source.id]);
        await invoke(issued.apiKey,nativeBody);
        await invoke(issued.apiKey,nativeBody,503);
        await admin('POST',path+'/disable',{});
        const protectedSource=await admin('GET',path+'/lifecycle');
        assert.ok(protectedSource.enableBlocker && protectedSource.deleteBlocker);
        assert.equal((await invoke(issued.apiKey,nativeBody,503)).error.code,'source_unavailable');
        await admin('POST',subPath+'/revoke',{reason:'Controlled inherited HTTPS exercise complete'});
        assert.equal((await invoke(issued.apiKey,nativeBody,403)).error.code,'entitlement_revoked');
        await admin('POST','/customers/'+customer+'/api-keys/'+issued.keyId+'/revoke',{});
        await invoke(issued.apiKey,nativeBody,401);
        assert.equal(received.length,postsBefore+postLimit);
        assert.equal(await payFacts(),paymentCount);
      } finally {
        discoveryFixtures.delete(header);
        validationProbes.delete(header);
        agentFixtures.delete(header);
        discoveryHits=priorDiscoveryHits;
      }
    });

    await sub.test('F02 binds an unknown Source without inventing identity, validity or commercial proof',async()=>{
      const priorDiscoveryHits=discoveryHits;
      await start('internal',publicBases,tls);
      const raw='mock-'+randomUUID();
      const minimal=await admin('POST','/sources',{baseUrl:base,apiKey:raw});
      assert.equal(minimal.expiresAt,null);
      assert.deepEqual(minimal.models,[]);
      assert.equal(minimal.preliminaryPublicInventoryEligible,false);
      assert.ok(!JSON.stringify(minimal).includes(raw));
      await admin('POST','/sources',{baseUrl:base,apiKey:raw},409);
      const path='/sources/'+minimal.id;
      const history=await admin('GET',path+'/profiles');
      assert.equal(history.identity.canonicalIdentityStatus,'UNKNOWN');
      assert.equal(history.identity.currentProfileId,null);
      assert.equal(history.identity.allowanceId,null);
      const freePlan=await admin('POST','/products/'+product.id+'/plans',
        {serviceTierId:tier.id,code:'INTERNAL_F02',name:'F02 acceptance',durationSeconds:1200});
      const freeVersion=await admin('POST','/plans/'+freePlan.id+'/versions',
        {serviceTierId:tier.id,currency:'XTR',priceAmount:'0',durationSeconds:1200,modelRights:[{productModelId:model.id}]});
      const ownerAuthorization={basis:'OWNER_CONTROLLED_UPSTREAM',reference:'controlled-tls-test',permitsInternalGateway:true,
        permitsModelDiscovery:true,capabilities:['responses']};
      const authorization={purpose:'OWNER_INTEGRATION_ACCEPTANCE',baseUrl:base,credentialRevisionId:history.identity.credentialRevisionId,
        productModelId:model.id,upstreamModelId:upstreamModel,expiresAt:iso(1800),maxPosts:16,requestBytes:524288,
        maxOutputTokens:4096,ownerAuthorization};
      const grant={planVersionId:freeVersion.id,sourceId:minimal.id,operationReference:'f02-controlled',reason:'F02 acceptance',authorization};
      await admin('POST',grantPath(winner),{...grant,authorization:undefined},409);
      await admin('POST',grantPath(winner),{...grant,planVersionId:version.id},409);
      for (const [overrides,status] of [[{ownerAuthorization:undefined},400],[{ownerAuthorization:{...ownerAuthorization,permitsInternalGateway:false}},400],
        [{credentialRevisionId:randomUUID()},409],[{productModelId:randomUUID()},409],[{expiresAt:iso(-60)},409],
        [{baseUrl:'https://unapproved.invalid/v1'},400]]) {
        await admin('POST',grantPath(winner),{...grant,authorization:{...authorization,...overrides}},status);
      }
      assert.equal(discoveryHits,priorDiscoveryHits);
      const issued=await admin('POST',grantPath(winner),grant);
      const scoped=(await db.pool.query(`SELECT g.*,f.customer_id,f.plan_version_id,f.profile_id,f.allowance_id
        FROM internal_real_grants g JOIN commerce_fulfillments f ON f.id=g.allocation_id WHERE g.allocation_id=$1`,[issued.allocationId])).rows[0];
      assert.equal(scoped.customer_id,winner);
      assert.equal(scoped.source_id,minimal.id);
      assert.equal(scoped.credential_revision_id,authorization.credentialRevisionId);
      assert.equal(scoped.plan_version_id,freeVersion.id);
      assert.equal(scoped.model_id,model.id);
      assert.equal(scoped.base_url,base);
      assert.equal(scoped.evidence_digest,null);
      assert.equal(scoped.profile_id,null);
      assert.equal(scoped.allowance_id,null);
      assert.ok(scoped.authorized_by && scoped.authorized_at);
      assert.deepEqual(scoped.owner_authorization,ownerAuthorization);
      assert.equal((await admin('POST',grantPath(winner),grant)).apiKey,undefined);
      await admin('POST',grantPath(winner),{...grant,authorization:{...authorization,ownerAuthorization:{...ownerAuthorization,reference:'changed'}}},409);
      await admin('POST',grantPath(loser),grant,409);
      const discoveryPath=path+'/internal-model-discovery';
      await admin('POST',path+'/discovery',{},409);
      assert.equal((await admin('POST','/sources/validate-and-save',{baseUrl:base,apiKey:raw},409)).error.code,'source_already_imported');
      await admin('POST','/sources/'+untouched.id+'/internal-model-discovery',{allocationId:issued.allocationId},409);
      const observed=await admin('POST',discoveryPath,{allocationId:issued.allocationId},200);
      assert.equal(observed.outcome,'MODEL_OBSERVED');
      assert.ok(observed.lastSuccessfulCheckAt);
      assert.ok(!JSON.stringify(observed).includes(raw));
      await admin('POST',discoveryPath,{allocationId:issued.allocationId},409);
      assert.equal(discoveryHits,priorDiscoveryHits+1);
      const compatibility=await admin('GET',path+'/compatibility/'+freeVersion.id);
      assert.equal(compatibility.verifiedValidUntil,null);
      assert.equal(compatibility.preliminaryPublicInventoryEligible,false);
      assert.ok(compatibility.inventoryReasons.includes('INTERNAL_REAL_ONLY'));
      await admin('POST',path+'/identity',{provider:'https_control',realm:'commercial_control',scopeType:'RESOURCE',
        accountExternalId:'Controlled-Https',resourceExternalId:'F02-Already-Internal',adapter:'tls',adapterVersion:1},409);
      await invoke(issued.apiKey,{...requestBody,model:'unauthorized-model'},403);
      await invoke(issued.apiKey);
      assert.equal(received.at(-1).model,upstreamModel);
      const finalizationDeadline=Date.now()+5000;
      let jsonUsage;
      do {
        jsonUsage=(await admin('GET','/executions')).data.find(row=>row.allocation_id===issued.allocationId && row.protocol==='JSON');
        if (jsonUsage?.persistence_state==='finalized') break;
        await delay(50);
      } while (Date.now()<finalizationDeadline);
      assert.equal(jsonUsage?.persistence_state,'finalized');
      assert.equal(jsonUsage?.usage_state,'valid');
      await start('internal',publicBases,tls);
      const persisted=(await admin('GET','/executions')).data.find(row=>row.execution_id===jsonUsage.execution_id);
      assert.deepEqual(persisted,jsonUsage);
      assert.deepEqual((await models(issued.apiKey)).data.map(row=>row.id),[publicModel]);
      const sse=await request('POST','/v1/responses',issued.apiKey,{...requestBody,stream:true});
      assert.match(await sse.text(),/response\.completed/);
      const keyState=async()=>(await db.pool.query('SELECT active, revoked_at IS NOT NULL AS revoked, expires_at>clock_timestamp() AS unexpired FROM api_keys WHERE id=$1',[issued.keyId])).rows[0];
      const dispatchCount=async()=>(await db.pool.query('SELECT count(*) FROM subscription_executions WHERE allocation_id=$1 AND dispatch_id IS NOT NULL',[issued.allocationId])).rows[0].count;
      assert.deepEqual(await keyState(),{active:true,revoked:false,unexpired:true});
      assert.equal(await dispatchCount(),'2');
      const hitsBeforeRevoke=received.length;
      await admin('POST','/customers/'+winner+'/api-keys/'+issued.keyId+'/revoke',{});
      assert.deepEqual(await keyState(),{active:false,revoked:true,unexpired:true});
      await invoke(issued.apiKey,requestBody,401);
      assert.equal(await dispatchCount(),'2');
      assert.equal(received.length,hitsBeforeRevoke);

      const legacyPath='/sources/'+untouched.id;
      const remediating={credentialRevisionId:untouched.revision,reason:'UNVERIFIED_DECLARATIONS'};
      const legacyGrant={...grant,operationReference:'f02-remediated',sourceId:untouched.id,
        authorization:{...authorization,credentialRevisionId:untouched.revision,ownerAuthorization:{...ownerAuthorization,permitsModelDiscovery:false}}};
      await admin('POST',grantPath(winner),legacyGrant,409);
      await admin('POST',legacyPath+'/remediate-internal-onboarding',{...remediating,credentialRevisionId:randomUUID()},409);
      const repaired=await admin('POST',legacyPath+'/remediate-internal-onboarding',remediating,200);
      assert.equal(repaired.canonicalIdentityStatus,'SUPERSEDED_UNVERIFIED');
      assert.equal(repaired.expiresAt,null);
      assert.equal((await admin('POST',legacyPath+'/remediate-internal-onboarding',remediating,200)).created,false);
      const preserved=await admin('GET',legacyPath+'/profiles');
      assert.equal(preserved.identity.canonicalIdentityStatus,'SUPERSEDED_UNVERIFIED');
      assert.equal(preserved.identity.credentialRevisionId,untouched.revision);
      assert.equal(preserved.identity.currentProfileId,null);
      assert.ok(preserved.data.some(profile=>profile.id===untouched.profileId));
      const scopedLegacy=await admin('POST',grantPath(winner),legacyGrant);
      await admin('POST',legacyPath+'/internal-model-discovery',{allocationId:scopedLegacy.allocationId},409);
      assert.deepEqual((await models(scopedLegacy.apiKey)).data.map(row=>row.id),[publicModel]);
      assert.equal((await db.pool.query('SELECT count(*) FROM credit_ledger')).rows[0].count,'0');
    });
  });

});


test('migration 027 upgrades a populated 026 database and keeps onboarding ACLs narrow',async t=>{
  const db=await database({migrateSchema:false});
  t.after(()=>db.close());
  const {migrate}=await import('../dist/database/migrate.js');
  const {pool}=db;
  const directory=join(__dirname,'../migrations');
  const prior=(await readdir(directory)).filter(file=>/^0(?:0[1-9]|1[0-9]|2[0-6])_.*\.sql$/.test(file)).sort();
  assert.equal(prior.length,26);
  await pool.query('CREATE TABLE schema_migrations(version text PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
  for (const file of prior) {
    const sql=await readFile(join(directory,file),'utf8');
    await pool.query(sql);
    await pool.query('INSERT INTO schema_migrations(version,checksum) VALUES($1,$2)',[file,createHash('sha256').update(sql).digest('hex')]);
  }
  const source=randomUUID(),actor=randomUUID(),customer=randomUUID(),base='https://source.invalid/v1';
  await pool.query("INSERT INTO admin_users(id,login,password_hash,display_name) VALUES ($1,'migration@example.test','unused','Owner')",[actor]);
  await pool.query("INSERT INTO clients(id,name) VALUES ($1,'Existing customer')",[customer]);
  await pool.query("INSERT INTO source_provider_policies VALUES ('upgrade','operational_real','RESOURCE',3600,0,false,true)");
  await pool.query("INSERT INTO source_adapter_policies VALUES ('upgrade','operational_real','responses',1,$1,true)",[base]);
  await pool.query(`SELECT public.source_import_unverified($1,'Existing Source','upgrade',$2,'MANUAL',ARRAY['old-model'],
    $3,100,$4,$5,$6,'v1',$7)`,[source,base,iso(3600),randomBytes(24),randomBytes(12),randomBytes(16),randomBytes(32).toString('hex')]);
  await pool.query("SELECT public.source_associate_identity($1,'upgrade','operational_real','RESOURCE','old-account','old-resource','responses',1,$2)",[source,actor]);
  const sourceSnapshot=async()=> (await pool.query(`SELECT s.*,r.credential_revision_id,b.allowance_id
    FROM sources s JOIN source_readiness r ON r.source_id=s.id JOIN source_identity_bindings b ON b.source_id=s.id WHERE s.id=$1`,[source])).rows[0];
  const before=await sourceSnapshot();
  const recorded=(await pool.query('SELECT * FROM schema_migrations ORDER BY version')).rows;
  await pool.query('CREATE ROLE gateway_runtime NOINHERIT; CREATE ROLE source_admin NOINHERIT');
  await migrate(pool);
  await migrate(pool);
  assert.deepEqual((await pool.query("SELECT * FROM schema_migrations WHERE version<'027_' ORDER BY version")).rows,recorded);
  const upgraded=await sourceSnapshot();
  assert.deepEqual(upgraded,{...before,lifecycle_disabled_from:null});
  assert.equal((await pool.query('SELECT count(*) FROM clients WHERE id=$1',[customer])).rows[0].count,'1');
  await pool.query(await readFile(join(__dirname,'../deploy/least-privilege.sql'),'utf8'));
  await pool.query(await readFile(join(__dirname,'../deploy/source-admin-privileges.sql'),'utf8'));
  const perms=(await pool.query(`SELECT
    has_function_privilege('source_admin','public.source_remediate_internal_onboarding(uuid,uuid,uuid)','EXECUTE') AS admin_remediate,
    has_function_privilege('gateway_runtime','public.source_remediate_internal_onboarding(uuid,uuid,uuid)','EXECUTE') AS gateway_remediate,
    has_function_privilege('source_admin','public.source_claim_internal_discovery(uuid,uuid,uuid,text[])','EXECUTE') AS admin_discover,
    has_function_privilege('gateway_runtime','public.source_claim_internal_discovery(uuid,uuid,uuid,text[])','EXECUTE') AS gateway_discover,
    has_column_privilege('source_admin','public.sources','credential','SELECT') AS admin_credential,
    has_table_privilege('gateway_runtime','public.internal_source_discoveries','SELECT,INSERT,UPDATE,DELETE') AS gateway_discovery_table`)).rows[0];
  assert.deepEqual(perms,{admin_remediate:true,gateway_remediate:false,admin_discover:false,gateway_discover:true,
    admin_credential:false,gateway_discovery_table:false});
  const client=await pool.connect();
  try {
    await client.query('BEGIN; SET LOCAL ROLE source_admin');
    await client.query('SELECT public.source_remediate_internal_onboarding($1,$2,$3)',[source,before.credential_revision_id,actor]);
    await client.query('COMMIT');
  } finally { client.release(); }
  const after=await sourceSnapshot();
  assert.equal(after.expires_at,null);
  assert.deepEqual({...after,expires_at:before.expires_at,updated_at:before.updated_at},upgraded);
  const audit=(await pool.query('SELECT * FROM source_onboarding_remediations WHERE source_id=$1',[source])).rows[0];
  assert.equal(audit.remediated_by,actor);
  assert.deepEqual(audit.prior_expires_at,before.expires_at);
});

async function prepareControlledHttps(t,handler) {
  const run=promisify(execFile);
  let openssl;
  for (const candidate of ['openssl','C:/Program Files/Git/usr/bin/openssl.exe']) {
    try {await run(candidate,['version'],{windowsHide:true});openssl=candidate;break;} catch {}
  }
  assert.ok(openssl,'OpenSSL required for the controlled F01 HTTPS test');
  const directory=await mkdtemp(resolve('.test-data/f01-https-'));
  const key=join(directory,'key.pem'),cert=join(directory,'cert.pem');
  await run(openssl,['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-days','1',
    '-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost'],{windowsHide:true});
  const server=require('node:https').createServer({key:await readFile(key),cert:await readFile(cert)},handler);
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(async()=>{
    server.closeAllConnections();
    await new Promise(done=>server.close(done));
    const testRoot=resolve('.test-data');
    assert.ok(directory.startsWith(testRoot+require('node:path').sep));
    await rm(directory,{recursive:true,force:true});
  });
  const base='https://localhost:'+server.address().port+'/v1';
  const policyModule=pathToFileURL(resolve('dist/sources/upstream-policy.js')).href;
  // Only the child running the disposable test gets this routing seam. The
  // normal ingress, authorization, TLS verification and pinned lookup still run.
  const preload='data:text/javascript,'+encodeURIComponent(`
    import {UpstreamPolicy} from ${JSON.stringify(policyModule)};
    const base=${JSON.stringify(base)};
    const local=new UpstreamPolicy({SOURCE_INTERNAL_ENDPOINTS:JSON.stringify([{baseUrl:base,addresses:['127.0.0.1','::1']}])});
    const destination=UpstreamPolicy.prototype.destination;
    UpstreamPolicy.prototype.destination=async function (url,signal,validation) {
      if (url!==base || (validation ? this.validationBase(url,false) : this.approve(url))!==base) throw new Error('Non-test destination denied');
      await destination.call(local,url,signal);
      return {address:'127.0.0.1',family:4};
    };
  `);
  return {base,cert,preload};
}
