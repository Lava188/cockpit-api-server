const assert=require('node:assert/strict');
const {randomBytes,randomUUID,createHash}=require('node:crypto');
const {createServer}=require('node:http');
const {readFile}=require('node:fs/promises');
const {join}=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {Pool}=require('pg');
const {database}=require('./helpers.cjs');

const upstreamModel='shop-synthetic-upstream';
const evidenceKinds=['IDENTITY','INDEPENDENCE','PRODUCT_TIER','MODEL_MAPPINGS','AGENT_CAPABILITY',
  'ALLOWANCE_RESET','SOURCE_VALIDITY','COMMERCIAL_AUTHORIZATION'];
const usage={input_tokens:1200,output_tokens:350,total_tokens:1550};
const iso=seconds=>new Date(Date.now()+seconds*1000).toISOString();
const digest=value=>createHash('sha256').update(value).digest('hex');

function modelListFixture(ids, bytes = 899219) {
  const data = ids.map(id => ({object:'model',id,metadata:{description:'Synthetic provider model'}}));
  const payload = {object:'list',data,models:[{id:'ignored-other-root-array'}],metadata:''};
  payload.metadata = 'x'.repeat(bytes-Buffer.byteLength(JSON.stringify(payload)));
  return Buffer.from(JSON.stringify(payload));
}

async function waitFor(read,description) {
  const deadline=Date.now()+6000;
  do {
    const result=await read();
    if(result) return result;
    await delay(20);
  } while(Date.now()<deadline);
  assert.fail('Timed out waiting for '+description);
}

function localProvider(handleResponse,handleModels) {
  const sources=new Map(),posts=[];
  let heldResponse;
  const server=createServer((req,res)=>void answer(req,res).catch(error=>res.destroy(error)));
  async function answer(req,res) {
    if (handleModels && req.method==='GET' && req.url==='/v1/models') return handleModels(req,res);
    if(req.method!=='POST'||req.url!=='/v1/responses'){res.writeHead(404).end();return;}
    const source=sources.get(req.headers.authorization);
    let bytes='';
    for await(const chunk of req) bytes+=chunk;
    const body=JSON.parse(bytes);
    const mode=body.input;
    posts.push({sourceId:source??null,model:body.model,mode});
    assert.ok(source);
    assert.equal(body.model,upstreamModel);
    if (handleResponse) return handleResponse(body,res,source);
    if(mode==='held') await heldResponse;
    if(mode==='quota'){
      res.writeHead(429,{'content-type':'application/json'}).end(JSON.stringify({error:{type:'insufficient_quota'}}));
      return;
    }
    if(mode==='timeout') return;
    const response={object:'response',id:'resp_shop_fixture',model:upstreamModel,output:[],
      status:['failed','incomplete'].includes(mode)?mode:'completed',usage:{...usage}};
    if(mode==='missing') delete response.usage;
    if(mode==='zero') response.usage={input_tokens:0,output_tokens:0,total_tokens:0};
    if(mode==='invalid') response.usage.total_tokens=1551;
    if(!body.stream){
      res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(response));
      return;
    }
    const frame=(type,data)=>'data: '+JSON.stringify({type,...data})+'\n\n';
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.write(frame('response.output_text.delta',{delta:'Synthetic text'}));
    if(mode==='cancel') return;
    await delay(35);
    if(mode==='interrupted'){res.end();return;}
    res.write(frame('response.completed',{response}));
    if(mode==='conflict'){
      response.usage={input_tokens:1,output_tokens:2,total_tokens:3};
      res.write(frame('response.completed',{response}));
    }
    res.end();
  }
  return {server,posts,register:(raw,id)=>sources.set('Bearer '+raw,id),hold(){
    assert.equal(heldResponse,undefined);
    let resume;
    heldResponse=new Promise(resolve=>{resume=resolve;});
    return ()=>{heldResponse=undefined;resume();};
  }};
}

async function setup(t, { handleResponse, handleModels, cockpit } = {}) {
  const mock=cockpit ? null : localProvider(handleResponse,handleModels);
  if (mock) await new Promise(resolve=>mock.server.listen(0,'127.0.0.1',resolve));
  const endpoint=cockpit?.endpoint ?? 'http://127.0.0.1:'+mock.server.address().port+'/v1';
  const mappedModel=cockpit?.model ?? upstreamModel;
  const scopeType=cockpit?.scopeType ?? 'ORGANIZATION';
  const adapter=cockpit ? 'cockpit-responses' : 'loopback';
  const apps=[],pools=[];
  let db;
  const closeApps=async()=>{while(apps.length) await apps.pop().close();};
  const closePools=async()=>{await Promise.all(pools.splice(0).map(pool=>pool.end()));};
  t.after(async()=>{
    try {await closeApps();}
    finally {
      try {await closePools();await db?.close();}
      finally {
        if (mock) {
          mock.server.closeAllConnections();
          await new Promise(resolve=>mock.server.close(resolve));
        }
      }
    }
  });
  Object.assign(process.env,{NODE_ENV:'test',UPSTREAM_BASE_URL:endpoint,UPSTREAM_API_KEY:'synthetic-shop-mock',
    API_KEY_HASH_SECRET:cockpit ? randomBytes(32).toString('hex') : 'synthetic-shop-key-test-secret-for-local-use',ALLOWED_MODELS:mappedModel,
    RATE_LIMIT_RPM:'10000',ADMIN_LOGIN_LIMIT:'100'});
  db=await database({provisionRuntime:false,smoke:Boolean(cockpit)});
  if (cockpit) Object.assign(process.env,{
    DATABASE_DIRECT_URL:db.url, SOURCE_PUBLIC_BASE_URLS:JSON.stringify([endpoint]), SOURCE_INTERNAL_ENDPOINTS:'[]',
    SOURCE_ENCRYPTION_KEYS:JSON.stringify({cockpit:randomBytes(32).toString('hex')}),
    SOURCE_ENCRYPTION_VERSION:'cockpit', SOURCE_FINGERPRINT_KEY:randomBytes(32).toString('hex'),
  });
  const owner=db.pool;
  const password=randomBytes(24).toString('hex');
  const connectUrl=(role)=>{
    const url=new URL(db.url);
    url.username=role;url.password=password;
    return url.href;
  };
  for(const role of ['gateway_runtime','source_admin','commerce_fixture'])
    await owner.query("CREATE ROLE "+role+" LOGIN NOINHERIT PASSWORD '"+password+"'");
  for(const file of ['least-privilege.sql','source-admin-privileges.sql']){
    const sql=await readFile(join(__dirname,'../deploy',file),'utf8');
    await owner.query(sql);
    await owner.query(sql);
  }
  if (!cockpit?.technical) await owner.query(`GRANT USAGE ON SCHEMA public TO commerce_fixture;
    GRANT EXECUTE ON FUNCTION
    public.commerce_fixture_stock(uuid,text[]),public.commerce_checkout_fixture(uuid,uuid,text,text[]),
    public.commerce_expire_fixture(integer),public.commerce_cancel_fixture(uuid,uuid,uuid),
    public.commerce_expose_fixture(uuid,uuid,uuid,uuid,text[]),public.commerce_reconcile_fixture(uuid,uuid,uuid),
    public.commerce_verify_payment_fixture(uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,timestamptz,text),
    public.commerce_fulfill_fixture(uuid,uuid,text,text[]),public.commerce_fulfillment_status_fixture(uuid),
    public.commerce_lease_fulfillment_fixture(integer,uuid),public.commerce_note_fulfillment_failure_fixture(uuid,uuid),
    public.commerce_classify_elapsed_fixture(uuid,uuid),public.commerce_delivery_fixture(uuid,uuid,uuid,integer,boolean),
    public.commerce_reissue_key_fixture(uuid,uuid,integer,uuid,uuid,text),
    public.subscription_models_fixture(uuid,uuid,text[]),
    public.subscription_admit_fixture(uuid,uuid,uuid,uuid,uuid,text,text,boolean,integer,text[],boolean),
    public.subscription_dispatch_fixture(uuid,uuid,uuid,text,text[]),
    public.subscription_record_fixture(uuid,uuid,uuid,uuid,text,text,integer,integer,text,bigint,bigint,bigint),
    public.subscription_finalize_fixture(uuid,uuid,uuid),public.subscription_recovery_candidates_fixture(integer),
    public.subscription_recover_fixture(uuid),public.subscription_retry_fixture(uuid) TO commerce_fixture`);
  const fixture=new Pool({connectionString:connectUrl('commerce_fixture'),statement_timeout:10000});
  pools.push(fixture);
  Object.assign(process.env,{ADMIN_DATABASE_URL:connectUrl('source_admin'),DATABASE_URL:connectUrl('gateway_runtime')});
  if (!cockpit?.technical) {
    await owner.query("INSERT INTO source_provider_policies VALUES ('shop','fixture',$1,3600,0,true,true)",[scopeType]);
    await owner.query("INSERT INTO source_adapter_policies VALUES ('shop','fixture',$2,1,$1,true)",[endpoint,adapter]);
  }
  const {bootstrapAdmin}=await import('../dist/admin/auth.js');
  await bootstrapAdmin(owner,'shop-acceptance@example.test','Synthetic-shop-acceptance-password');
  const {createApp}=await import('../dist/application.js');
  const ordinary=await createApp();
  apps.push(ordinary);
  await ordinary.listen(0,'127.0.0.1');
  let isolated,gatewayUrl;
  if (!cockpit) {
    const {createFixtureGateway}=await import('../dist/gateway/fixture-application.js');
    isolated=await createFixtureGateway(fixture,{timeoutMs:3000,pollMs:60000});
    apps.push(isolated);
    await isolated.listen(0,'127.0.0.1');
    gatewayUrl=await isolated.getUrl();
  }
  const ordinaryUrl=await ordinary.getUrl();
  function request(origin,method,path,key,body) {
    return fetch(origin+path,{method,headers:{...(key?{Authorization:'Bearer '+key}:{}),
      ...(body===undefined?{}:{'Content-Type':'application/json'})},
      body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(10000)});
  }
  async function json(origin,method,path,key,body,status) {
    const response=await request(origin,method,path,key,body);
    assert.equal(response.status,status,method+' '+path);
    return response.json();
  }
  const token=(await json(ordinaryUrl,'POST','/admin/auth/login',null,
    {login:'shop-acceptance@example.test',password:'Synthetic-shop-acceptance-password'},201)).token;
  const admin=(method,path,body,status=method==='POST'?201:200)=>json(ordinaryUrl,method,'/admin'+path,token,body,status);
  const sql=async(query,parameters=[],pool=owner)=>(await pool.query(query,parameters)).rows[0]?.result;
  const protect=(signature,parameters,pool=fixture)=>sql('SELECT public.'+signature+' AS result',parameters,pool);
  const {ApiKeysRepository}=await import('../dist/api-keys/api-keys.module.js');
  const {ConfigService}=await import('@nestjs/config');
  const {FixtureFulfillment}=await import('../dist/commerce/fixture-fulfillment.js');
  const issuer=new ApiKeysRepository({pool:fixture},new ConfigService(process.env));
  const payments=()=>new FixtureFulfillment(fixture,issuer,()=>[endpoint]);

  const createCustomer=async(name)=>(await admin('POST','/customers',{name})).id;
  async function offering(code,durations=[300],capabilities=[],publicModelId=code.toLowerCase()+'-model') {
    const category=await admin('POST','/categories',{code,name:'Synthetic '+code});
    const product=await admin('POST','/products',{code,categoryId:category.id,name:'Synthetic '+code});
    const tier=await admin('POST','/products/'+product.id+'/service-tiers',
      {code,name:'Synthetic tier',requirements:{requiredCapabilities:capabilities}});
    const model=await admin('POST','/products/'+product.id+'/models',
      {publicModelId,protocol:'OPENAI_RESPONSES'});
    const plans=[];
    for(const duration of durations){
      const plan=await admin('POST','/products/'+product.id+'/plans',
        {serviceTierId:tier.id,code:code+'_'+duration,name:'Synthetic plan',durationSeconds:duration});
      const version=await publish(plan.id,tier.id,duration,model.id);
      plans.push({id:plan.id,version:version.id,duration});
    }
    return {product:product.id,tier:tier.id,model:model.id,modelName:model.public_model_id,plans,capabilities};
  }
  const publish=(plan,tier,duration,model,price='9007199254740993')=>admin('POST','/plans/'+plan+'/versions',
    {serviceTierId:tier,priceAmount:price,currency:'XTR',durationSeconds:duration,modelRights:[{productModelId:model}]});
  async function source(offer,resource) {
    const raw=cockpit?.credential ?? 'synthetic-shop-'+randomUUID();
    const imported=await admin('POST','/sources',{name:'Synthetic Source',provider:'fixture',baseUrl:endpoint,
      apiKey:raw,models:[mappedModel],sourceType:'MANUAL',expiresAt:iso(5000)});
    mock?.register(raw,imported.id);
    const identity=await admin('POST','/sources/'+imported.id+'/identity',{provider:'shop',realm:'fixture',
      scopeType,accountExternalId:cockpit?.account ?? 'Synthetic-Shop',resourceExternalId:resource,adapter,
      adapterVersion:1},200);
    const profile=await admin('POST','/sources/'+imported.id+'/profiles',{productId:offer.product,
      planVersionIds:offer.plans.map(p=>p.version),capabilities:offer.capabilities,validUntil:iso(4500),
      mappings:[{productModelId:offer.model,upstreamModelId:mappedModel,protocol:'OPENAI_RESPONSES'}]});
    for(const kind of evidenceKinds) await admin('POST','/sources/'+imported.id+'/profiles/'+profile.id+'/evidence',
      {kind,method:'SYNTHETIC_FIXTURE',digest:digest(resource+kind),observedAt:iso(-4),validUntil:iso(1800)});
    await admin('POST','/sources/'+imported.id+'/profiles/'+profile.id+'/review',{verdict:'APPROVED',reason:'REVIEWED'},200);
    const compatibility=await admin('GET','/sources/'+imported.id+'/compatibility/'+offer.plans[0].version);
    assert.equal(compatibility.capabilityCompatible,true);
    return {id:imported.id,allowanceId:identity.allowanceId,profileId:profile.id};
  }
  const stock=async(plan)=>(await protect('commerce_fixture_stock($1,$2)',[plan.id,[endpoint]])).stockQuantity;
  const checkout=(customer,plan,key)=>protect('commerce_checkout_fixture($1,$2,$3,$4)',[customer,plan.version,key,[endpoint]]);
  const cancel=o=>protect('commerce_cancel_fixture($1,$2,$3)',[o.customerId,o.orderId,o.claimGeneration]);
  async function authorize(order) {
    const attemptId=randomUUID();
    assert.equal(await protect('commerce_expose_fixture($1,$2,$3,$4,$5)',
      [order.customerId,order.orderId,order.claimGeneration,attemptId,[endpoint]]),true);
    const succeededAt=await sql(`SELECT occurred_at::text AS result FROM commerce_order_events
      WHERE order_id=$1 AND event='EXPOSURE_AUTHORIZED' AND claim_generation=$2`,[order.orderId,order.claimGeneration]);
    return {customerId:order.customerId,orderId:order.orderId,claimGeneration:order.claimGeneration,attemptId,
      provider:'synthetic',merchantRealm:'local',transactionId:randomUUID(),eventId:randomUUID(),
      amount:order.priceAmount,currency:order.currency,succeededAt,payloadDigest:digest('local synthetic payment verification')};
  }
  async function fulfill(order,offer) {
    let key;
    const event=await authorize(order);
    const result=await payments().accept(event,{customerId:order.customerId,receive:async(_meta,raw)=>{key=raw;return true;}});
    assert.ok(key);
    assert.equal(result.fulfillment.outcome,'FULFILLED');
    return {order,offer,key,event,...result};
  }
  async function buy(code,customer,duration=300) {
    customer??=await createCustomer('Customer '+code);
    const offer=await offering(code,[duration]);
    await source(offer,cockpit?.allowance ?? code);
    const order=await checkout(customer,offer.plans[0],code);
    assert.equal(order.outcome,'RESERVED');
    return fulfill(order,offer);
  }
  const discover=async(key,status=200)=>json(gatewayUrl,'GET','/v1/models',key,undefined,status);
  const customerUsage=async(key)=>json(gatewayUrl,'GET','/api/usage?limit=100',key,undefined,200);
  const outcome=(rid)=>sql('SELECT to_jsonb(u) AS result FROM subscription_execution_usage u WHERE request_id=$1',[rid]);
  async function invoke(pack,mode='valid',{stream=false,status=200,model=pack.offer.modelName,key=pack.key}={}) {
    const response=await request(gatewayUrl,'POST','/v1/responses',key,{model,input:mode,stream});
    assert.equal(response.status,status);
    const rid=response.headers.get('x-request-id');
    if(status===403){await response.json();return null;}
    assert.ok(rid);
    if(stream){
      const reader=response.body.getReader();
      const first=await reader.read();
      assert.match(Buffer.from(first.value).toString(),/response.output_text.delta/);
      if(mode==='cancel') await reader.cancel();
      else while(!(await reader.read()).done) {}
    } else {
      const data=await response.json();
      if(response.ok) assert.equal(data.model,model);
    }
    const row=await waitFor(async()=>{
      const state=await outcome(rid);
      return state?.persistence_state==='finalized'&&state;
    },'finalized request');
    return {rid,row};
  }

  return {db,owner,ordinary,ordinaryUrl,isolated,fixture,connectUrl,endpoint,mock,admin,json,request,sql,protect,payments,
    createCustomer,offering,publish,source,stock,checkout,cancel,authorize,fulfill,buy,discover,customerUsage,outcome,invoke,
    closeSetup: async()=>{await closeApps(); await closePools();}};
}

module.exports={setup,waitFor,upstreamModel,digest,iso,modelListFixture};
