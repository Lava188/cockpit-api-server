const {test}=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {randomUUID,randomBytes}=require('node:crypto');
const {readFile}=require('node:fs/promises');
const {Pool}=require('pg');
const {database,provision}=require('./helpers.cjs');
async function until(check,message) {for(let i=0;i<500;i++){const value=await check();if(value)return value;await new Promise(r=>setTimeout(r,10));}assert.fail(message);}

test('bounded billable contract, exact estimates and authoritative Usage validation',async()=>{
 const {ConfigService}=await import('@nestjs/config');
 const {billableRequest,reservationUnits,validatedUsage,publicModelMetadata}=await import('../dist/billing/contract.js');
 const config=new ConfigService({BILLING_DEFAULT_OUTPUT_TOKENS:16,BILLING_MAX_OUTPUT_TOKENS:32,BILLING_MAX_INPUT_ESTIMATE:1000,BILLING_SAFETY_MARGIN_BPS:1000});
 const e=billableRequest({model:'public-model',input:'hi'},config);
 assert.equal(e.inputTokens,50n);assert.equal(e.outputTokens,16n);
 assert.equal(reservationUnits(e.inputTokens,e.outputTokens,'1000000','1000000',1000),73n);
 assert.equal(reservationUnits(1n,1n,'0','0',0),1n);
 assert.throws(()=>reservationUnits(1000000n,1000000n,'9223372036854775807','9223372036854775807',10000));
 const nested=billableRequest({model:'m',input:[{role:'user',content:[{type:'input_text',text:'Tiếng Việt'}]}],instructions:'Instructions'},config);
 assert.ok(nested.inputTokens>50n);
 for(const extra of [{input:undefined},{input:[{role:'user',content:[{type:'input_image',image_url:'https://example.test'}]}]}, {tools:[]},{previous_response_id:'resp_x'},{conversation:'x'},{background:true},{temperature:1},{max_output_tokens:0},{max_output_tokens:1.5},{max_output_tokens:33},{max_output_tokens:'16'},{input:'x'.repeat(1001)}]) assert.throws(()=>billableRequest({model:'m',input:'hi',...extra},config));
 for(const u of [null,{}, {input_tokens:1}, {input_tokens:-1,output_tokens:2},{input_tokens:1.1,output_tokens:2},{input_tokens:Number.MAX_SAFE_INTEGER+1,output_tokens:2},{input_tokens:1,output_tokens:2,total_tokens:4}]) assert.equal(validatedUsage(u),undefined);
 assert.deepEqual(validatedUsage({input_tokens:3,output_tokens:2,total_tokens:5,input_tokens_details:{cached_tokens:2},output_tokens_details:{reasoning_tokens:1}}),{inputTokens:'3',outputTokens:'2'});
 assert.deepEqual(publicModelMetadata({model:'up',output:[{text:'up'}]},'public'),{model:'public',output:[{text:'up'}]});
});

test('transport rechecks an expired execution deadline after destination resolution',async()=>{
 const {UpstreamPolicy}=await import('../dist/sources/upstream-policy.js');
 const policy=new UpstreamPolicy({SOURCE_INTERNAL_ENDPOINTS:JSON.stringify([{baseUrl:'http://127.0.0.1:1/v1',addresses:['127.0.0.1']}])});
 await assert.rejects(policy.request('http://127.0.0.1:1/v1','synthetic',new AbortController().signal,{},Date.now()-1),/execution deadline expired/);
});

test('live billed Gateway, recovery, reconciliation and real PostgreSQL coordination',async t=>{
 let mode='json',calls=0,seen,release;
 const upstream=http.createServer(async(req,res)=>{
  calls++;let raw='';for await(const c of req)raw+=c;seen=JSON.parse(raw);
  const usage=mode==='invalid'?{input_tokens:-1,output_tokens:2}:mode==='overshoot'?{input_tokens:1000,output_tokens:1000,total_tokens:2000}:{input_tokens:3,output_tokens:2,total_tokens:5};
  if(mode==='sse' || mode==='conflict') {
   res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: {"type":"response.created"}\n\n');
   await new Promise(r=>{release=r;});
   const event=u=>'data: '+JSON.stringify({type:'response.completed',response:{model:'mock-upstream',usage:u}})+'\n\n';
   res.end(event(usage)+(mode==='conflict'?event({...usage,input_tokens:4,total_tokens:6}):event(usage)));return;
  }
  res.writeHead(mode==='failed'?500:200,{'content-type':'application/json'});
  res.end(JSON.stringify({id:'resp_synthetic',object:'response',model:'mock-upstream',status:mode==='failed'?'failed':'completed',output_text:'mock-upstream',...(mode==='missing'?{}:{usage})}));
 });
 await new Promise(r=>upstream.listen(0,'127.0.0.1',r));
 Object.assign(process.env,{UPSTREAM_BASE_URL:`http://127.0.0.1:${upstream.address().port}/v1`,UPSTREAM_API_KEY:'synthetic-billing-provider',ALLOWED_MODELS:'public-model',API_KEY_HASH_SECRET:'synthetic-billing-hash-at-least-32-characters',RATE_LIMIT_RPM:'10000',REQUEST_TIMEOUT_MS:'1000',BILLING_DEFAULT_OUTPUT_TOKENS:'16',BILLING_MAX_OUTPUT_TOKENS:'32',BILLING_RECOVERY_INTERVAL_MS:'3600000',NODE_ENV:'test'});
 const db=await database();let app,adminPool;let url,customer,billing,runtime,ent,adminId,token;
 const rolePassword=randomBytes(24).toString('hex');
 const sql=async(q,p=[])=>db.pool.query(q,p);
 const state=async id=>(await sql(`SELECT a.billing_status,a.status,a.input_tokens,b.*,r.status AS reservation_status FROM api_requests a JOIN request_billing b ON b.request_id=a.id JOIN credit_reservations r ON r.id=b.reservation_id WHERE a.id=$1`,[id])).rows[0];
 const funds=async()=> (await sql('SELECT balance_units,reserved_units FROM entitlements WHERE id=$1',[ent])).rows[0];
 const identity=()=>({clientId:customer.clientId,apiKeyId:customer.id});
 const body={model:'public-model',input:'hi'};
 const post=async(payload=body,key=customer)=>{const r=await fetch(url+'/v1/responses',{method:'POST',headers:key.headers,body:JSON.stringify(payload)});const json=await r.json();return {r,json,id:r.headers.get('x-request-id')};};
 const admit=()=>billing.admit(identity(),body);
 const deadline=async id=>until(async()=>(await sql('SELECT execution_deadline<=clock_timestamp() AS expired FROM request_billing WHERE request_id=$1',[id])).rows[0].expired,'execution deadline must expire');
 const resolve=async(id,kind,extra={},reference=randomUUID())=>{
  const r=await fetch(url+`/admin/billing/reconciliation/${id}/resolve`,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({operationReference:reference,resolutionType:kind,reason:'Synthetic verified decision',evidenceReference:'synthetic-evidence',...extra})});return {status:r.status,json:await r.json(),reference};
 };
 try {
  await sql(`CREATE ROLE source_admin LOGIN NOINHERIT PASSWORD '${rolePassword}'`);
  await sql(await readFile('deploy/source-admin-privileges.sql','utf8'));
  await sql(await readFile('deploy/source-admin-privileges.sql','utf8'));
  await sql(await readFile('deploy/least-privilege.sql','utf8'));
  const adminUrl=new URL(db.url);adminUrl.username='source_admin';adminUrl.password=rolePassword;
  process.env.ADMIN_DATABASE_URL=adminUrl.href;
  const {bootstrapAdmin}=await import('../dist/admin/auth.js');adminId=(await bootstrapAdmin(db.pool,'billing@example.test','Synthetic-billing-password')).id;
  const {createApp}=await import('../dist/application.js');app=await createApp();await app.listen(0,'127.0.0.1');url=await app.getUrl();
  customer=await provision(app,db.pool);
  ent=(await sql('SELECT id FROM entitlements WHERE client_id=$1',[customer.clientId])).rows[0].id;
  // Public model identity and upstream identity are explicitly distinct.
  await sql("UPDATE sources SET supported_models=ARRAY['mock-upstream']");
  await sql("UPDATE source_model_mappings SET upstream_model_id='mock-upstream'");
  const {BillingService}=await import('../dist/billing/billing.js');billing=app.get(BillingService);
  const {DatabaseService}=await import('../dist/database/database.module.js');runtime=app.get(DatabaseService).pool;
  adminPool=new Pool({connectionString:adminUrl.href});
  const login=await fetch(url+'/admin/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({login:'billing@example.test',password:'Synthetic-billing-password'})});token=(await login.json()).token;

  await t.test('public discovery is entitlement-aware, isolated and read-only',async()=>{
   const before=await funds(),c=calls;
   const r=await fetch(url+'/v1/models',{headers:customer.headers});assert.deepEqual((await r.json()).data.map(m=>m.id),['public-model']);
   assert.deepEqual(await funds(),before);assert.equal(calls,c);
   await sql("UPDATE entitlements SET status='REVOKED',revoked_at=clock_timestamp() WHERE id=$1",[ent]);
   assert.deepEqual((await (await fetch(url+'/v1/models',{headers:customer.headers})).json()).data,[]);
   await sql("UPDATE entitlements SET status='ACTIVE',revoked_at=NULL WHERE id=$1",[ent]);
  });
  await t.test('JSON settles exact charge with public mapping and immutable attribution',async()=>{
   const before=await funds();const {r,json,id}=await post();assert.equal(r.status,200);assert.equal(r.headers.get('x-tns-billing-status'),'SETTLED');
   assert.equal(seen.model,'mock-upstream');assert.equal(seen.max_output_tokens,16);assert.equal(json.model,'public-model');assert.equal(json.output_text,'mock-upstream');
   const b=await state(id);assert.equal(b.billing_status,'SETTLED');assert.equal(b.reserved_units,'73');assert.equal(b.actual_charge_units,'5');assert.equal(b.charged_units,'5');
   assert.equal(BigInt((await funds()).balance_units),BigInt(before.balance_units)-5n);
   await assert.rejects(sql('UPDATE request_billing SET tariff_id=$2 WHERE request_id=$1',[id,randomUUID()]),/Immutable/);
   await assert.rejects(sql('UPDATE api_requests SET client_id=$2 WHERE id=$1',[id,randomUUID()]));
  });
  await t.test('live Universal preferred/fallback and Restricted locked scopes use each candidate tariff',async()=>{
   const other=await provision(app,db.pool,'Policy fixture');
   const original=(await sql('SELECT * FROM entitlements WHERE client_id=$1',[other.clientId])).rows[0];
   const model=(await sql("SELECT id,product_id FROM product_models WHERE public_model_id='public-model'")).rows[0];
   const tariff=(await sql('INSERT INTO model_tariffs(product_model_id,version,input_rate_units,output_rate_units) VALUES($1,2,2000000,2000000) RETURNING id',[model.id])).rows[0];
   const plan=(await sql("INSERT INTO plans(product_id,code,name) VALUES($1,'POLICY_DIFFERENT_TARIFF','Policy') RETURNING id",[model.product_id])).rows[0];
   const version=(await sql("SELECT public.catalog_publish_plan($1,1000000,86400,0,'XTR',$2,$3) AS id",[plan.id,[model.id],[tariff.id]])).rows[0].id;
   const {UpstreamPolicy}=await import('../dist/sources/upstream-policy.js');
   const second=(await sql("SELECT public.catalog_grant($1,$2,'different-tariff','Synthetic policy',true,$3,$4) AS id",[other.clientId,version,adminId,new UpstreamPolicy().approvedBaseUrls()])).rows[0].id;
   await sql('UPDATE api_keys SET preferred_entitlement_id=$2 WHERE id=$1',[other.id,original.id]);
   const first=await post(body,other);assert.equal(first.r.status,200);assert.equal((await state(first.id)).entitlement_id,original.id);
   const row=(await sql('SELECT balance_units FROM entitlements WHERE id=$1',[original.id])).rows[0];
   await sql("SELECT public.catalog_adjust($1,$2,'empty-preferred',$3,'Empty preferred',$4)",[other.clientId,original.id,(-BigInt(row.balance_units)).toString(),adminId]);
   const fallback=await post(body,other);assert.equal(fallback.r.status,200);const b=await state(fallback.id);assert.equal(b.entitlement_id,second);assert.equal(b.reserved_units,'146');assert.equal(b.charged_units,'10');
   await sql('UPDATE api_keys SET auto_switch=false WHERE id=$1',[other.id]);const before=calls;assert.equal((await post(body,other)).r.status,503);assert.equal(calls,before);
   await sql("UPDATE api_keys SET policy_type='RESTRICTED' WHERE id=$1",[other.id]);assert.equal((await post(body,other)).r.status,503);
   const discovery=await fetch(url+'/v1/models',{headers:other.headers});assert.deepEqual((await discovery.json()).data,[]);
   await assert.rejects(sql('UPDATE api_keys SET preferred_entitlement_id=$2 WHERE id=$1',[other.id,ent]),e=>e.code==='23503');
  });
  await t.test('failed upstream response with authoritative Usage is charged once',async()=>{
   mode='failed';const {r,id}=await post();assert.equal(r.status,502);const b=await state(id);assert.equal(b.status,'failed');assert.equal(b.billing_status,'SETTLED');mode='json';
  });
  await t.test('SSE stays incremental and duplicate terminal Usage has one debit',async()=>{
   mode='sse';const r=await fetch(url+'/v1/responses',{method:'POST',headers:customer.headers,body:JSON.stringify({...body,stream:true})});const reader=r.body.getReader();const first=await reader.read();assert.match(Buffer.from(first.value).toString(),/response.created/);
   release();let text='';for(;;){const c=await reader.read();if(c.done)break;text+=Buffer.from(c.value).toString();}
   assert.match(text,/public-model/);const id=r.headers.get('x-request-id');assert.equal((await state(id)).billing_status,'SETTLED');
   assert.equal((await sql("SELECT count(*) FROM credit_ledger WHERE operation_reference=$1 AND event_type='USAGE_DEBIT'",[id])).rows[0].count,'1');mode='json';
  });
  await t.test('conflicting SSE observations received together remain HELD with zero debit',async()=>{
   mode='conflict';const r=await fetch(url+'/v1/responses',{method:'POST',headers:customer.headers,body:JSON.stringify({...body,stream:true})});const reader=r.body.getReader();await reader.read();release();while(!(await reader.read()).done){}
   const id=r.headers.get('x-request-id');assert.equal((await sql('SELECT count(*) FROM billing_evidence WHERE request_id=$1',[id])).rows[0].count,'2');assert.equal((await state(id)).billing_status,'RECONCILIATION_REQUIRED');assert.equal((await state(id)).reservation_status,'HELD');assert.equal((await state(id)).reason,'CONFLICTING_USAGE');assert.equal((await state(id)).actual_charge_units,null);assert.equal((await sql("SELECT count(*) FROM credit_ledger WHERE operation_reference=$1 AND event_type='USAGE_DEBIT'",[id])).rows[0].count,'0');mode='json';
  });
  await t.test('missing Usage retains hold and unknown actual amount; audited waiver is idempotent',async()=>{
   mode='missing';const {id}=await post();mode='json';let b=await state(id);assert.equal(b.billing_status,'RECONCILIATION_REQUIRED');assert.equal(b.reservation_status,'HELD');assert.equal(b.actual_charge_units,null);
   assert.equal((await resolve(id,'WAIVE_UNRESOLVED_CHARGE')).status,409);await deadline(id);
   const resolved=await resolve(id,'WAIVE_UNRESOLVED_CHARGE');assert.equal(resolved.status,201);assert.equal(resolved.json.actual_charge_units,null);assert.equal(resolved.json.merchant_absorbed_units,null);
   assert.equal((await resolve(id,'WAIVE_UNRESOLVED_CHARGE',{},resolved.reference)).status,201);
   assert.equal((await resolve(id,'SETTLE_OVERSHOOT',{},resolved.reference)).status,409);
   assert.equal((await sql("SELECT count(*) FROM admin_audit_logs WHERE action='BILLING_RESOLVE' AND target_id=$1",[id])).rows[0].count,'1');
   const original=await funds();await billing.observe(b,{input_tokens:10,output_tokens:2},'JSON');await billing.finish(b,'completed',200,1);assert.deepEqual(await funds(),original);
  });
  await t.test('overshoot retains exact actual Usage and controlled settlement uses only unheld credit',async()=>{
   mode='overshoot';const {id}=await post();mode='json';const b=await state(id);assert.equal(b.actual_charge_units,'2000');assert.equal(b.charged_units,null);assert.equal(b.reservation_status,'HELD');
   const other=await admit();const before=await funds();await deadline(id);const result=await resolve(id,'SETTLE_OVERSHOOT');assert.equal(result.status,201);assert.equal(result.json.charged_units,'2000');
   assert.equal(BigInt((await funds()).reserved_units),BigInt(before.reserved_units)-73n);assert.equal((await state(other.admission.request_id)).reservation_status,'HELD');
   await billing.finish(other.admission,'cancelled',499,1);
  });
  await t.test('insufficient overshoot funds cannot consume other holds; merchant shortfall is explicit',async()=>{
   mode='overshoot';const {id}=await post();mode='json';const before=await funds();
   const delta=BigInt(before.reserved_units)-BigInt(before.balance_units);
   await sql("SELECT public.catalog_adjust($1,$2,$3,$4,'Synthetic reduction',$5)",[customer.clientId,ent,randomUUID(),delta.toString(),adminId]);
   await deadline(id);assert.equal((await resolve(id,'SETTLE_OVERSHOOT')).status,409);assert.equal((await state(id)).reservation_status,'HELD');
   const result=await resolve(id,'ABSORB_KNOWN_SHORTFALL',{chargedUnits:'10'});assert.equal(result.status,201);assert.equal(result.json.merchant_absorbed_units,'1990');
   await sql("SELECT public.catalog_adjust($1,$2,$3,1000000,'Restore synthetic funds',$4)",[customer.clientId,ent,randomUUID(),adminId]);
  });
  await t.test('single-use dispatch claim and pre-dispatch recovery fence competing claims',async()=>{
   const a=await admit();await deadline(a.admission.request_id);await billing.recover();assert.equal((await state(a.admission.request_id)).billing_status,'RELEASED');await assert.rejects(billing.claim(a.admission));
   const b=await admit();await billing.claim(b.admission);await assert.rejects(billing.claim(b.admission));await deadline(b.admission.request_id);await billing.recover();assert.equal((await state(b.admission.request_id)).billing_status,'RECONCILIATION_REQUIRED');assert.equal((await state(b.admission.request_id)).reservation_status,'HELD');
  });
  await t.test('durable evidence survives financial transaction failure and recovers without execution',async()=>{
   const a=await admit();await billing.claim(a.admission);await billing.observe(a.admission,{input_tokens:3,output_tokens:2},'JSON');
   await sql(`CREATE FUNCTION reject_billing_debit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_type='USAGE_DEBIT' THEN RAISE EXCEPTION 'synthetic debit failure'; END IF; RETURN NEW; END $$`);
   await sql('CREATE TRIGGER reject_billing_debit BEFORE INSERT ON credit_ledger FOR EACH ROW EXECUTE FUNCTION reject_billing_debit()');
   assert.equal(await billing.finish(a.admission,'completed',200,1),'PENDING');assert.equal((await state(a.admission.request_id)).reservation_status,'HELD');assert.equal((await sql('SELECT count(*) FROM billing_evidence WHERE request_id=$1',[a.admission.request_id])).rows[0].count,'1');
   await sql('DROP TRIGGER reject_billing_debit ON credit_ledger');await sql('DROP FUNCTION reject_billing_debit()');const before=calls;await deadline(a.admission.request_id);await billing.recover();assert.equal((await state(a.admission.request_id)).billing_status,'SETTLED');assert.equal(calls,before);
  });
  for(const stage of ['admission','intent','evidence']) await t.test('real SIGKILL after durable '+stage+' recovers without another POST',async()=>{
   const {fork}=require('node:child_process');const child=fork(require('node:path').join(__dirname,'billing-worker.cjs'),[],{env:process.env,execArgv:[],stdio:['ignore','ignore','ignore','ipc']});
   let message;
   try {
    message=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Crash worker did not reach barrier')),10000);child.once('message',m=>{clearTimeout(timer);resolve(m);});child.once('error',reject);child.send({identity:identity(),stage});});
    assert.ok(!message.error);const exited=new Promise(r=>child.once('exit',r));child.kill('SIGKILL');await exited;
    const before=calls;await deadline(message.requestId);await billing.recover();
    assert.equal((await state(message.requestId)).billing_status,stage==='admission'?'RELEASED':stage==='intent'?'RECONCILIATION_REQUIRED':'SETTLED');assert.equal(calls,before);
   } finally {if(child.exitCode===null) child.kill('SIGKILL');}
  });
  await t.test('invalid live Usage retains a hold; authoritative zero and revoked in-flight Usage settle correctly',async()=>{
   mode='invalid';const invalid=await post();mode='json';assert.equal(invalid.r.status,200);assert.equal((await state(invalid.id)).reservation_status,'HELD');assert.equal((await state(invalid.id)).actual_charge_units,null);
   const a=await admit();await billing.claim(a.admission);await billing.observe(a.admission,{input_tokens:0,output_tokens:0,total_tokens:0},'JSON');assert.equal(await billing.finish(a.admission,'completed',200,1),'SETTLED');assert.equal((await state(a.admission.request_id)).charged_units,'0');assert.equal((await sql('SELECT count(*) FROM credit_ledger WHERE operation_reference=$1',[a.admission.request_id])).rows[0].count,'0');
   const b=await admit();await billing.claim(b.admission);await billing.observe(b.admission,{input_tokens:3,output_tokens:2},'JSON');await sql("UPDATE entitlements SET status='REVOKED',revoked_at=clock_timestamp() WHERE id=$1",[ent]);assert.equal(await billing.finish(b.admission,'completed',200,1),'SETTLED');await sql("UPDATE entitlements SET status='ACTIVE',revoked_at=NULL WHERE id=$1",[ent]);
  });
  await t.test('live authorization rejects expired rights, disabled catalog, invalid mapping, policy and cross-Customer attribution',async()=>{
   const e=(await sql('SELECT * FROM entitlements WHERE id=$1',[ent])).rows[0];const m=(await sql("SELECT * FROM product_models WHERE public_model_id='public-model'")).rows[0];const source=(await sql('SELECT source_id FROM source_assignments WHERE client_id=$1 AND ended_at IS NULL LIMIT 1',[customer.clientId])).rows[0].source_id;
   const deny=async()=>{const before=calls;assert.equal((await post()).r.status,503);assert.equal(calls,before);};
   for(const [change,restore,params] of [
    ["UPDATE entitlements SET starts_at=starts_at-interval '2 days',activated_at=activated_at-interval '2 days',expires_at=expires_at-interval '2 days' WHERE id=$1",'UPDATE entitlements SET starts_at=$2,activated_at=$2,expires_at=$3 WHERE id=$1',[ent,e.starts_at,e.expires_at]],
    ["UPDATE products SET status='DISABLED' WHERE id=$1","UPDATE products SET status='ACTIVE' WHERE id=$1",[m.product_id]],
    ["UPDATE product_models SET status='DISABLED' WHERE id=$1","UPDATE product_models SET status='ACTIVE' WHERE id=$1",[m.id]],
    ['UPDATE source_model_mappings SET active=false WHERE source_id=$1','UPDATE source_model_mappings SET active=true WHERE source_id=$1',[source]],
    ["UPDATE sources SET status='DISABLED' WHERE id=$1","UPDATE sources SET status='ACTIVE' WHERE id=$1",[source]]
   ]) {try {await sql(change,[params[0]]);await deny();}finally {await sql(restore,params);}}
   const approved=billing.policy.approvedBaseUrls.bind(billing.policy);billing.policy.approvedBaseUrls=()=>[];try {await deny();}finally{billing.policy.approvedBaseUrls=approved;}
   const original=billing.selection.select.bind(billing.selection);const foreign=(await sql('SELECT id FROM entitlements WHERE client_id<>$1 LIMIT 1',[customer.clientId])).rows[0].id;
   billing.selection.select=async input=>({...await original(input),entitlementId:foreign});try {await deny();}finally{billing.selection.select=original;}
   const empty=randomUUID();await sql("INSERT INTO clients(id,name) VALUES($1,'No Entitlement')",[empty]);const {ApiKeysRepository}=await import('../dist/api-keys/api-keys.module.js');const c=await db.pool.connect();let key;try {key=await app.get(ApiKeysRepository).create(c,empty);}finally{c.release();}
   const before=calls;assert.equal((await post(body,{headers:{Authorization:'Bearer '+key.raw,'Content-Type':'application/json'}})).r.status,503);assert.equal(calls,before);
  });
  await t.test('Entitlement expiry is rechecked after an observed admission row-lock wait',async()=>{
   const original=(await sql('SELECT expires_at FROM entitlements WHERE id=$1',[ent])).rows[0].expires_at;
   await sql("UPDATE entitlements SET expires_at=clock_timestamp()+interval '1 second' WHERE id=$1",[ent]);const blocker=await db.pool.connect();let pending;
   try {await blocker.query('BEGIN');await blocker.query('SELECT id FROM entitlements WHERE id=$1 FOR UPDATE',[ent]);const before=calls;pending=post();
    await until(async()=>(await sql("SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'SELECT * FROM public.billing_admit%'")).rowCount,'admission must wait');
    await until(async()=>(await sql('SELECT expires_at<=clock_timestamp() AS expired FROM entitlements WHERE id=$1',[ent])).rows[0].expired,'Entitlement must expire during wait');await blocker.query('COMMIT');assert.equal((await pending).r.status,503);assert.equal(calls,before);
   }finally {await blocker.query('ROLLBACK');blocker.release();if(pending)await pending;await sql('UPDATE entitlements SET expires_at=$2 WHERE id=$1',[ent,original]);}
  });
  await t.test('lost admission reply resolves original identity; equivalent replay is atomic and conflicts fail',async()=>{
   const original=runtime.query.bind(runtime);let captured;
   runtime.query=async function(query,args,...rest) {const result=await original(query,args,...rest);if(typeof query==='string' && query.startsWith('SELECT * FROM public.billing_admit') && !captured){captured=[...args];throw new Error('Synthetic lost commit reply');}return result;};
   let admitted;
   try {admitted=await admit();} finally {runtime.query=original;}
   const q='SELECT * FROM public.billing_admit($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)';
   const replay=await Promise.all([runtime.query(q,captured),runtime.query(q,captured)]);assert.equal(replay[0].rows[0].request_id,admitted.admission.request_id);assert.equal(replay[1].rows[0].reservation_id,replay[0].rows[0].reservation_id);
   const conflict=[...captured];conflict[8]='51';await assert.rejects(runtime.query(q,conflict),e=>e.code==='23505');
   assert.equal((await sql('SELECT count(*) FROM credit_reservations WHERE request_reference=$1',[admitted.admission.request_id])).rows[0].count,'1');
   await assert.rejects(runtime.query('SELECT public.billing_claim($1,$2)',[admitted.admission.request_id,randomUUID()]));
   await billing.finish(admitted.admission,'cancelled',499,1);await assert.rejects(billing.claim(admitted.admission));
  });
  await t.test('claim reply loss never retries dispatch; recovery and competing claim serialize on the billing row',async()=>{
   const a=await admit();const original=runtime.query.bind(runtime);let lost=false;
   runtime.query=async function(query,args,...rest){const result=await original(query,args,...rest);if(typeof query==='string' && query.includes('billing_claim') && !lost){lost=true;throw new Error('Synthetic claim commit reply loss');}return result;};
   const before=calls;try {await assert.rejects(billing.claim(a.admission));} finally {runtime.query=original;}
   assert.ok((await state(a.admission.request_id)).dispatch_intent_at);await assert.rejects(billing.claim(a.admission));assert.equal(calls,before);
   const b=await admit();await deadline(b.admission.request_id);const blocker=await db.pool.connect();let results;
   try {await blocker.query('BEGIN');await blocker.query('SELECT request_id FROM request_billing WHERE request_id=$1 FOR UPDATE',[b.admission.request_id]);
    results=Promise.allSettled([billing.claim(b.admission),billing.recover()]);await until(async()=>Number((await sql("SELECT count(*) FROM pg_stat_activity WHERE wait_event_type='Lock' AND (query LIKE 'SELECT public.billing_claim%' OR query LIKE 'SELECT public.billing_recover%')")).rows[0].count)>=1,'a contender must wait on the billing fence');
    await blocker.query('COMMIT');const done=await results;assert.equal(done[0].status,'rejected');assert.equal(done[1].status,'fulfilled');assert.equal((await state(b.admission.request_id)).billing_status,'RELEASED');
   } finally {await blocker.query('ROLLBACK');blocker.release();if(results)await results;}
  });
  await t.test('Admin Audit failure rolls back a discretionary financial resolution',async()=>{
   mode='missing';const {id}=await post();mode='json';await deadline(id);const before=await funds();
   await sql(`CREATE FUNCTION reject_resolution_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='BILLING_RESOLVE' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END $$`);
   await sql('CREATE TRIGGER reject_resolution_audit BEFORE INSERT ON admin_audit_logs FOR EACH ROW EXECUTE FUNCTION reject_resolution_audit()');
   assert.equal((await resolve(id,'WAIVE_UNRESOLVED_CHARGE')).status,409);assert.deepEqual(await funds(),before);assert.equal((await state(id)).reservation_status,'HELD');assert.equal((await sql('SELECT count(*) FROM billing_resolutions WHERE request_id=$1',[id])).rows[0].count,'0');
   await sql('DROP TRIGGER reject_resolution_audit ON admin_audit_logs');await sql('DROP FUNCTION reject_resolution_audit()');assert.equal((await resolve(id,'WAIVE_UNRESOLVED_CHARGE')).status,201);
  });
  await t.test('concurrent admissions wait on the same Entitlement and cannot overspend',async()=>{
   const f=await funds();const available=BigInt(f.balance_units)-BigInt(f.reserved_units);await sql("SELECT public.catalog_adjust($1,$2,$3,$4,'Exactly one hold',$5)",[customer.clientId,ent,randomUUID(),(73n-available).toString(),adminId]);
   const blocker=await db.pool.connect();let pending;
   try {await blocker.query('BEGIN');await blocker.query('SELECT id FROM entitlements WHERE id=$1 FOR UPDATE',[ent]);
    pending=Promise.allSettled([admit(),admit()]);await until(async()=>Number((await sql("SELECT count(*) FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'SELECT * FROM public.billing_admit%'")).rows[0].count)===2,'both admissions must wait');
    await blocker.query('COMMIT');const results=await pending;assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.filter(r=>r.status==='rejected').length,1);
    const a=results.find(r=>r.status==='fulfilled').value;await billing.finish(a.admission,'cancelled',499,1);
   } finally {await blocker.query('ROLLBACK');blocker.release();if(pending)await pending;}
  });
  await t.test('admission insert failure rolls back both reservation and reserved balance',async()=>{
   const before=await funds(),count=(await sql('SELECT count(*) FROM credit_reservations')).rows[0].count;
   await sql(`CREATE FUNCTION reject_request() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic request failure'; END $$`);
   await sql('CREATE TRIGGER reject_request BEFORE INSERT ON api_requests FOR EACH ROW EXECUTE FUNCTION reject_request()');
   await assert.rejects(admit());assert.deepEqual(await funds(),before);assert.equal((await sql('SELECT count(*) FROM credit_reservations')).rows[0].count,count);
   await sql('DROP TRIGGER reject_request ON api_requests');await sql('DROP FUNCTION reject_request()');
  });
  await t.test('restricted keys cannot borrow another Entitlement and no legacy runtime bypass exists',async()=>{
   await sql("UPDATE api_keys SET policy_type='RESTRICTED',preferred_entitlement_id=$2,auto_switch=false WHERE id=$1",[customer.id,ent]);
   await sql("UPDATE entitlements SET status='REVOKED',revoked_at=clock_timestamp() WHERE id=$1",[ent]);
   const before=calls;assert.equal((await post()).r.status,503);assert.equal(calls,before);
   for(const query of ["SELECT public.admit_request(NULL,NULL,NULL,NULL,NULL,NULL,NULL)","INSERT INTO api_requests(id) VALUES(NULL)","UPDATE entitlements SET balance_units=1 WHERE false","UPDATE request_billing SET charged_units=0 WHERE false","DELETE FROM billing_evidence WHERE false","SELECT public.catalog_finish_reservation('x','RELEASED',NULL)"]) await assert.rejects(runtime.query(query),e=>e.code==='42501');
   await assert.rejects(adminPool.query('SELECT public.billing_claim(NULL,NULL)'),e=>e.code==='42501');
   const {validateGatewayPrivileges}=await import('../dist/admin/privileges.js');await validateGatewayPrivileges(runtime);await sql('GRANT EXECUTE ON FUNCTION public.admit_request(uuid,uuid,uuid,text,text,uuid,uuid) TO gateway_runtime');await assert.rejects(validateGatewayPrivileges(runtime));await sql('REVOKE EXECUTE ON FUNCTION public.admit_request(uuid,uuid,uuid,text,text,uuid,uuid) FROM gateway_runtime');
  });
  await t.test('customer Usage stays isolated and exposes safe billing values; ledger matches balances',async()=>{
   const r=await fetch(url+'/api/usage',{headers:customer.headers});const rows=(await r.json()).data;assert.ok(rows.length>0);assert.ok(rows.every(row=>row.billing_status));assert.ok(!JSON.stringify(rows).includes('mock-upstream'));
   const {CreditEngine}=await import('../dist/catalog/credit.js');assert.deepEqual(await new CreditEngine(db.pool).checkConsistency(ent),{balance_matches:true,reservations_match:true});assert.deepEqual(await new CreditEngine(db.pool).checkLiveConsistency(ent),{linkage_matches:true,billing_states_match:true});
   const auth=await fetch(url+'/admin/billing/reconciliation');assert.equal(auth.status,401);
   const list=await fetch(url+'/admin/billing/reconciliation',{headers:{Authorization:'Bearer '+token}});assert.equal(list.status,200);assert.ok(!(await list.text()).includes('synthetic-billing-provider'));
  });
 } finally {release?.();await app?.close();await adminPool?.end();await db.close();upstream.closeAllConnections();await new Promise(r=>upstream.close(r));}
});
