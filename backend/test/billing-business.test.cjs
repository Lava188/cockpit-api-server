const {test}=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {randomUUID}=require('node:crypto');
const {database}=require('./helpers.cjs');
async function until(check) {for(let i=0;i<500;i++){if(await check())return;await new Promise(r=>setTimeout(r,10));}assert.fail('Database synchronization barrier not reached');}

test('Task 1.4 C001 multi-product live business scenario with exact Credit accounting',async t=>{
 const M=1000000n;let mode='json',release,upstreamCalls=0,db,observed;
 const upstream=http.createServer(async(req,res)=>{
  upstreamCalls++;let raw='';for await(const c of req)raw+=c;const body=JSON.parse(raw);
  observed=(await db.pool.query(`SELECT e.balance_units,e.reserved_units,b.* FROM request_billing b JOIN entitlements e ON e.id=b.entitlement_id WHERE b.upstream_model_id=$1 AND b.dispatch_intent_at IS NOT NULL AND b.finalized_at IS NULL ORDER BY b.dispatch_intent_at DESC LIMIT 1`,[body.model])).rows[0];
  if(body.stream) {res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: {"type":"response.output_text.delta","delta":"first"}\n\n');await new Promise(r=>{release=r;});res.end('data: {"type":"response.completed","response":{"usage":{"input_tokens":30,"output_tokens":30,"total_tokens":60}}}\n\n');}
  else {if(mode==='barrier')await new Promise(r=>{release=r;});res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({status:'completed',usage:{input_tokens:30,output_tokens:30,total_tokens:60}}));}
 });
 await new Promise(r=>upstream.listen(0,'127.0.0.1',r));
 Object.assign(process.env,{UPSTREAM_BASE_URL:`http://127.0.0.1:${upstream.address().port}/v1`,UPSTREAM_API_KEY:'synthetic-business',API_KEY_HASH_SECRET:'synthetic-business-hash-at-least-32-characters',ALLOWED_MODELS:'synthetic-codex-standard,synthetic-codex-advanced,synthetic-antigravity-standard',RATE_LIMIT_RPM:'10000',REQUEST_TIMEOUT_MS:'10000',BILLING_DEFAULT_OUTPUT_TOKENS:'50',BILLING_MAX_OUTPUT_TOKENS:'1000',BILLING_SAFETY_MARGIN_BPS:'0'});
 db=await database();let app;
 const sql=(q,p=[])=>db.pool.query(q,p);
 try {
  const {createApp}=await import('../dist/application.js');app=await createApp();await app.listen(0,'127.0.0.1');const url=await app.getUrl();
  const client=randomUUID(),actor=randomUUID();await sql("INSERT INTO clients(id,name) VALUES($1,'C001')",[client]);await sql("INSERT INTO admin_users(id,login,password_hash,display_name) VALUES($1,'business@example.test','synthetic-unusable','Fixture')",[actor]);
  const {ApiKeysRepository}=await import('../dist/api-keys/api-keys.module.js');const keys=app.get(ApiKeysRepository);
  const issue=async()=>{const c=await db.pool.connect();try{return await keys.create(c,client);}finally{c.release();}};
  const k1=await issue(),k2=await issue();const headers=key=>({Authorization:'Bearer '+key.raw,'Content-Type':'application/json'});
  const product=async code=>(await sql('INSERT INTO products(code,name) VALUES($1,$1) RETURNING id',[code])).rows[0].id;
  const p1=await product('P001'),p2=await product('P002');
  const model=async(product,id)=>(await sql("INSERT INTO product_models(product_id,public_model_id,protocol) VALUES($1,$2,'OPENAI_RESPONSES') RETURNING *",[product,id])).rows[0];
  const m1=await model(p1,'synthetic-codex-standard'),m2=await model(p1,'synthetic-codex-advanced'),m3=await model(p2,'synthetic-antigravity-standard');
  const tariff=async(m,version,rate)=>(await sql('INSERT INTO model_tariffs(product_model_id,version,input_rate_units,output_rate_units) VALUES($1,$2,$3,$3) RETURNING id',[m.id,version,rate])).rows[0].id;
  const t1=await tariff(m1,1,'100000000000'),t2=await tariff(m1,2,'200000000000'),tadv=await tariff(m2,1,'100000000000'),tanti=await tariff(m3,1,'100000000000');
  const {SourceAdminService}=await import('../dist/sources/sources.module.js');const {SourceCredentials}=await import('../dist/sources/credentials.js');const {UpstreamPolicy}=await import('../dist/sources/upstream-policy.js');const policy=new UpstreamPolicy();const admin=new SourceAdminService(db.pool,new SourceCredentials(),policy);
  const source=async(name,models)=>admin.importSource({name,provider:'synthetic',baseUrl:process.env.UPSTREAM_BASE_URL,models},'synthetic-business-'+name);
  const s1=await source('S001',['up-standard','up-advanced']),s2=await source('S002',['up-anti']),s3=await source('S003',['up-standard','up-advanced']);
  const map=async(s,m,up)=>sql('INSERT INTO source_model_mappings(source_id,product_model_id,upstream_model_id) VALUES($1,$2,$3)',[s.id,m.id,up]);
  for(const s of [s1,s3]) {await map(s,m1,'up-standard');await map(s,m2,'up-advanced');}await map(s2,m3,'up-anti');
  const a1=await admin.assign(client,s1.id);await admin.assign(client,s2.id);
  const plans={};
  const grant=async(code,product,credit,days,models,tariffs)=>{
   const plan=(await sql('INSERT INTO plans(product_id,code,name) VALUES($1,$2,$2) RETURNING id',[product,code])).rows[0].id;
   const version=(await sql("SELECT public.catalog_publish_plan($1,$2,$3,0,'XTR',$4,$5) AS id",[plan,(credit*M).toString(),days*86400,models.map(m=>m.id),tariffs])).rows[0].id;plans[code]={plan,version};
   return (await sql("SELECT public.catalog_grant($1,$2,$3,'Synthetic purchase',true,$4,$5) AS id",[client,version,code,actor,policy.approvedBaseUrls()])).rows[0].id;
  };
  const e1=await grant('BASIC',p1,100n,7,[m1],[t1]),e2=await grant('PRO',p1,500n,30,[m1,m2],[t2,tadv]),e3=await grant('ANTIGRAVITY',p2,200n,30,[m3],[tanti]);
  await sql("UPDATE api_keys SET policy_type='RESTRICTED',auto_switch=false,preferred_entitlement_id=$2 WHERE id=$1",[k2.id,e2]);
  const post=(key,model=m1.public_model_id,extra={})=>fetch(url+'/v1/responses',{method:'POST',headers:headers(key),body:JSON.stringify({model,input:'hi',...extra})});
  const balance=async e=>(await sql('SELECT balance_units,reserved_units FROM entitlements WHERE id=$1',[e])).rows[0];
  const request=async r=>(await sql('SELECT b.*,a.billing_status FROM request_billing b JOIN api_requests a ON a.id=b.request_id WHERE a.id=$1',[r.headers.get('x-request-id')])).rows[0];
  const adjust=async(e,units)=>sql("SELECT public.catalog_adjust($1,$2,$3,$4,'Synthetic scenario',$5)",[client,e,randomUUID(),units.toString(),actor]);
  await t.test('K001 discovers three public models; K002 discovers only purchased Pro rights',async()=>{
   const before=await balance(e1),calls=upstreamCalls;
   for(const [key,expected] of [[k1,[m3.public_model_id,m2.public_model_id,m1.public_model_id].sort()],[k2,[m1.public_model_id,m2.public_model_id].sort()]]) {
    const r=await fetch(url+'/v1/models',{headers:headers(key)});assert.deepEqual((await r.json()).data.map(m=>m.id),expected);
   }
   assert.deepEqual(await balance(e1),before);assert.equal(upstreamCalls,calls);
   assert.equal((await sql('SELECT count(*) FROM source_assignments WHERE source_id=$1',[s3.id])).rows[0].count,'0');
  });
  await t.test('100 Credit -> hold 10 before POST -> actual 6 -> posted 94 and zero held',async()=>{
   const r=await post(k1);assert.equal(r.status,200);await r.json();const b=await request(r);
   assert.equal(observed.balance_units,(100n*M).toString());assert.equal(observed.reserved_units,(10n*M).toString());assert.ok(observed.dispatch_intent_at);assert.equal(observed.entitlement_id,e1);
   assert.deepEqual(await balance(e1),{balance_units:(94n*M).toString(),reserved_units:'0'});assert.equal(b.actual_charge_units,(6n*M).toString());assert.equal(b.reserved_units,(10n*M).toString());assert.equal(b.source_id,s1.id);assert.equal(b.assignment_id,a1.id);assert.equal(b.tariff_id,t1);
   assert.equal((await sql("SELECT count(*) FROM credit_ledger WHERE event_type='USAGE_DEBIT' AND operation_reference=$1",[b.request_id])).rows[0].count,'1');
  });
  await t.test('SSE content barrier proves incremental delivery and original Source attribution survives replacement',async()=>{
   const r=await post(k1,m1.public_model_id,{stream:true});const reader=r.body.getReader();assert.match(Buffer.from((await reader.read()).value).toString(),/first/);const before=await balance(e1);
   await admin.replace(a1.id,s3.id);assert.deepEqual(await balance(e1),before);release();while(!(await reader.read()).done){}
   const old=await request(r);assert.equal(old.source_id,s1.id);assert.equal(old.billing_status,'SETTLED');
   const next=await post(k1);await next.json();assert.equal((await request(next)).source_id,s3.id);
   assert.equal((await keys.authenticate(k1.raw)).apiKeyId,k1.id);
  });
  await t.test('Universal fallback uses Pro tariff; Restricted and locked Universal cannot merge balances',async()=>{
   await adjust(e1,-BigInt((await balance(e1)).balance_units));
   const r=await post(k1);assert.equal(r.status,200);await r.json();const b=await request(r);assert.equal(b.entitlement_id,e2);assert.equal(b.tariff_id,t2);assert.equal(b.reserved_units,(20n*M).toString());assert.equal(b.charged_units,(12n*M).toString());
   assert.equal((await sql('SELECT preferred_entitlement_id FROM api_keys WHERE id=$1',[k1.id])).rows[0].preferred_entitlement_id,null);
   await sql('UPDATE api_keys SET preferred_entitlement_id=$2,auto_switch=false WHERE id=$1',[k1.id,e1]);const calls=upstreamCalls;assert.equal((await post(k1)).status,503);assert.equal(upstreamCalls,calls);
   await sql('UPDATE api_keys SET preferred_entitlement_id=NULL,auto_switch=true WHERE id=$1',[k1.id]);
   assert.equal((await post(k2,m3.public_model_id)).status,503);
  });
  await t.test('two Customer API Keys concurrently consume the same Entitlement balance',async()=>{
   const before=await balance(e2);const responses=await Promise.all([post(k1),post(k2)]);for(const r of responses){assert.equal(r.status,200);await r.json();assert.equal((await request(r)).entitlement_id,e2);}
   assert.equal(BigInt((await balance(e2)).balance_units),BigInt(before.balance_units)-24n*M);
  });
  await t.test('two live 80-Credit holds compete for 100 Credit; only one POST and one debit',async()=>{
   const isolated=await grant('RACE',p1,100n,7,[m1],[t1]);const ka=await issue(),kb=await issue();
   for(const k of [ka,kb])await sql("UPDATE api_keys SET policy_type='RESTRICTED',auto_switch=false,preferred_entitlement_id=$2 WHERE id=$1",[k.id,isolated]);
   const blocker=await db.pool.connect();let pending;const calls=upstreamCalls;
   try {await blocker.query('BEGIN');await blocker.query('SELECT id FROM entitlements WHERE id=$1 FOR UPDATE',[isolated]);mode='barrier';release=undefined;
    pending=Promise.all([post(ka,m1.public_model_id,{max_output_tokens:750}),post(kb,m1.public_model_id,{max_output_tokens:750})]);
    await until(async()=>Number((await sql("SELECT count(*) FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'SELECT * FROM public.billing_admit%'")).rows[0].count)===2);
    await blocker.query('COMMIT');await until(()=>upstreamCalls===calls+1 && typeof release==='function');
    assert.deepEqual(await balance(isolated),{balance_units:(100n*M).toString(),reserved_units:(80n*M).toString()});release();const responses=await pending;assert.deepEqual(responses.map(r=>r.status).sort(),[200,503]);await Promise.all(responses.map(r=>r.json()));assert.equal(upstreamCalls,calls+1);
    assert.deepEqual(await balance(isolated),{balance_units:(94n*M).toString(),reserved_units:'0'});
   } finally {release?.();mode='json';await blocker.query('ROLLBACK');blocker.release();if(pending)await pending;}
  });
  await t.test('new commercial version cannot rewrite an admitted request or existing purchased terms',async()=>{
   const {BillingService}=await import('../dist/billing/billing.js');const billing=app.get(BillingService);
   const admitted=await billing.admit({clientId:client,apiKeyId:k2.id},{model:m1.public_model_id,input:'hi'});
   const newer=await tariff(m1,3,'300000000000');await sql("SELECT public.catalog_publish_plan($1,900000000,86400,0,'XTR',$2,$3)",[plans.PRO.plan,[m1.id,m2.id],[newer,tadv]]);
   await billing.claim(admitted.admission);await billing.observe(admitted.admission,{input_tokens:30,output_tokens:30},'JSON');await billing.finish(admitted.admission,'completed',200,1);
   const b=(await sql('SELECT * FROM request_billing WHERE request_id=$1',[admitted.admission.request_id])).rows[0];assert.equal(b.tariff_id,t2);assert.equal(b.charged_units,(12n*M).toString());assert.equal((await sql('SELECT plan_version_id FROM entitlements WHERE id=$1',[e2])).rows[0].plan_version_id,plans.PRO.version);
   const {CreditEngine}=await import('../dist/catalog/credit.js');for(const e of [e1,e2,e3]){assert.deepEqual(await new CreditEngine(db.pool).checkConsistency(e),{balance_matches:true,reservations_match:true});assert.deepEqual(await new CreditEngine(db.pool).checkLiveConsistency(e),{linkage_matches:true,billing_states_match:true});}
  });
 } finally {release?.();await app?.close();await db.close();upstream.closeAllConnections();await new Promise(r=>upstream.close(r));}
});
