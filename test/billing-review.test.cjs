const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,randomBytes}=require('node:crypto');
const {readFile}=require('node:fs/promises');
const http=require('node:http');
const {EventEmitter}=require('node:events');
const {database,provision}=require('./helpers.cjs');
const MAX=9223372036854775807n;
const ceil=(n,d)=>(n+d-1n)/d;
async function until(check,reason) {for(let i=0;i<700;i++){if(await check())return;await new Promise(r=>setTimeout(r,10));}assert.fail(reason);}

class MemoryResponse extends EventEmitter {
 constructor(){super();this.frames=[];this.destroyed=false;this.writableEnded=false;this.headersSent=false;}
 setHeader(){} status(){return this;} set(){return this;} flushHeaders(){this.headersSent=true;}
 write(frame){this.frames.push(frame);return true;} end(){this.writableEnded=true;} destroy(){this.destroyed=true;this.emit('close');}
 json(value){this.value=value;this.end();}
}

test('Task 1.4 Final Patch F01-F09 on real restricted PostgreSQL and Gateway',async t=>{
 let mode='completed',calls=0;
 const upstream=http.createServer(async(req,res)=>{calls++;for await(const c of req){};
  if(mode==='stalled'){res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: {"type":"response.created"}\n\n');return;}
  if(mode==='sse-conflict'){res.writeHead(200,{'content-type':'text/event-stream'});res.end('data: {"type":"response.completed","response":{"usage":{"input_tokens":3,"output_tokens":2}}}\n\ndata: {"type":"response.completed","response":{"usage":{"input_tokens":4,"output_tokens":2}}}\n\n');return;}
  const payload=mode==='error-partial'?{error:{message:'Synthetic'},usage:{input_tokens:3,output_tokens:2}}:mode==='legacy'?{id:'resp_legacy',output:[],usage:{input_tokens:3,output_tokens:2}}:{object:'response',status:mode,usage:{input_tokens:3,output_tokens:2}};
  res.writeHead(mode.startsWith('error') || mode==='failed'?500:200,{'content-type':'application/json'});res.end(JSON.stringify(payload));
 });
 await new Promise(r=>upstream.listen(0,'127.0.0.1',r));
 Object.assign(process.env,{UPSTREAM_BASE_URL:`http://127.0.0.1:${upstream.address().port}/v1`,UPSTREAM_API_KEY:'synthetic-review-upstream',API_KEY_HASH_SECRET:'synthetic-review-hash-secret-at-least-32',ALLOWED_MODELS:'review-model',RATE_LIMIT_RPM:'10000',REQUEST_TIMEOUT_MS:'2000',BILLING_DEFAULT_OUTPUT_TOKENS:'16',BILLING_MAX_OUTPUT_TOKENS:'1000000',BILLING_MAX_INPUT_ESTIMATE:'1000000',BILLING_SAFETY_MARGIN_BPS:'1000',BILLING_RECOVERY_INTERVAL_MS:'3600000',NODE_ENV:'test'});
 const db=await database();let app;const sql=(q,p=[])=>db.pool.query(q,p);let runtime,billing,key,identity,model,source,assignment,actor,token,url,defaultEnt;
 const state=async id=>(await sql(`SELECT b.*,a.status,a.input_tokens,a.output_tokens,a.billing_status,r.status AS reservation_status,r.settled_units FROM request_billing b JOIN api_requests a ON a.id=b.request_id JOIN credit_reservations r ON r.id=b.reservation_id WHERE b.request_id=$1`,[id])).rows[0];
 const debitCount=async id=>Number((await sql("SELECT count(*) FROM credit_ledger WHERE operation_reference=$1 AND event_type='USAGE_DEBIT'",[id])).rows[0].count);
 const expired=async id=>until(async()=>(await sql('SELECT execution_deadline<=clock_timestamp() AS expired FROM request_billing WHERE request_id=$1',[id])).rows[0].expired,'deadline did not expire');
 const admit=async(ent=defaultEnt,tariff=model.tariff_id,input='50',output='16',margin=1000,timeout=250)=>{
  return (await runtime.query('SELECT * FROM public.billing_admit($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)',[randomUUID(),key.clientId,key.id,ent,model.product_model_id,tariff,source,assignment,input,output,margin,randomUUID(),timeout,[process.env.UPSTREAM_BASE_URL]])).rows[0];
 };
 const packageFor=async(inputRate,outputRate,credit=MAX)=>{
  const tariff=(await sql('INSERT INTO model_tariffs(product_model_id,version,input_rate_units,output_rate_units) SELECT $1,coalesce(max(version),0)+1,$2,$3 FROM model_tariffs WHERE product_model_id=$1 RETURNING id',[model.product_model_id,String(inputRate),String(outputRate)])).rows[0].id;
  const plan=(await sql("INSERT INTO plans(product_id,code,name) VALUES($1,$2,'Review') RETURNING id",[model.product_id,'R'+randomUUID().replaceAll('-','').toUpperCase()])).rows[0].id;
  const version=(await sql("SELECT public.catalog_publish_plan($1,$2,86400,0,'XTR',$3,$4) AS id",[plan,String(credit),[model.product_model_id],[tariff]])).rows[0].id;
  const ent=(await sql("SELECT public.catalog_grant($1,$2,$3,'Synthetic review',true,$4,$5) AS id",[key.clientId,version,randomUUID(),actor,[process.env.UPSTREAM_BASE_URL]])).rows[0].id;
  return {ent,tariff};
 };
 const resolve=async(id,type,extra={},operation=randomUUID())=>{
  const r=await fetch(url+`/admin/billing/reconciliation/${id}/resolve`,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({operationReference:operation,resolutionType:type,reason:'Investigated synthetic evidence',evidenceReference:'verification-review',...extra})});return {status:r.status,body:await r.json(),operation};
 };
 const frame=(ins,outs)=>'data: '+JSON.stringify({type:'response.completed',response:{usage:{input_tokens:ins,output_tokens:outs}}})+'\n\n';
 const deterministicSse=async(text)=>{
  const {GatewayService}=await import('../dist/gateway/gateway.module.js');const {ConfigService}=await import('@nestjs/config');
  const response=new MemoryResponse();let admitted;
  const actualAdmit=billing.admit.bind(billing);billing.admit=async(...args)=>{const a=await actualAdmit(...args);admitted=a.admission;return a;};
  try {
   const gateway=new GatewayService({credential:()=>'',request:async()=>new Response(text,{headers:{'content-type':'text/event-stream'}})},new ConfigService(),billing);
   await gateway.forward('responses',{identity},response,{model:'review-model',input:'hi',stream:true});
  } finally {billing.admit=actualAdmit;}
  return {b:await state(admitted.request_id),response};
 };
 try {
  const password=randomBytes(24).toString('hex');await sql(`CREATE ROLE source_admin LOGIN NOINHERIT PASSWORD '${password}'`);await sql(await readFile('deploy/source-admin-privileges.sql','utf8'));await sql(await readFile('deploy/source-admin-privileges.sql','utf8'));
  const adminUrl=new URL(db.url);adminUrl.username='source_admin';adminUrl.password=password;process.env.ADMIN_DATABASE_URL=adminUrl.href;
  const {bootstrapAdmin}=await import('../dist/admin/auth.js');actor=(await bootstrapAdmin(db.pool,'review@example.test','Synthetic-review-password')).id;
  const {createApp}=await import('../dist/application.js');app=await createApp();await app.listen(0,'127.0.0.1');url=await app.getUrl();key=await provision(app,db.pool);identity={clientId:key.clientId,apiKeyId:key.id};
  const {BillingService}=await import('../dist/billing/billing.js');billing=app.get(BillingService);const {DatabaseService}=await import('../dist/database/database.module.js');runtime=app.get(DatabaseService).pool;
  const relation=(await sql('SELECT a.id AS assignment,s.id AS source,e.id AS ent,r.* FROM source_assignments a JOIN sources s ON s.id=a.source_id JOIN entitlements e ON e.client_id=a.client_id JOIN plan_version_models r ON r.plan_version_id=e.plan_version_id WHERE a.client_id=$1',[key.clientId])).rows[0];
  model=relation;source=relation.source;assignment=relation.assignment;defaultEnt=relation.ent;
  const login=await fetch(url+'/admin/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({login:'review@example.test',password:'Synthetic-review-password'})});token=(await login.json()).token;

  await t.test('F01 SQL admission and settlement exactly match BigInt at all accounting boundaries',async()=>{
   const vectors=[['0','0','0','0',0],['1000000','0','1000000','0',0],['1','1','500000','500001',0],['100000','0','9000000000000000001','0',0],['1000000','0',String(MAX),'0',0],['100000','1','9000000000000000001','1',1000],['1','1','1','1',10000]];
   const before=(await sql('SELECT ceil(100000::numeric*9000000000000000001::numeric/1000000)::text AS original,div(100000::numeric*9000000000000000001::numeric+999999,1000000)::text AS corrected')).rows[0];
   console.log('F01 original/corrected boundary:',JSON.stringify(before));assert.equal(before.corrected,'900000000000000001');assert.equal(before.original,'900000000000000000');
   for(const [ins,outs,ir,or,margin] of vectors) {
    const p=await packageFor(ir,or);const input=BigInt(ins),output=BigInt(outs),n=input*BigInt(ir)+output*BigInt(or);const hold=ceil(n*(10000n+BigInt(margin)),10000000000n)||1n;
    const a=await admit(p.ent,p.tariff,String(input||1n),String(output||1n),margin);const expected=ceil(((input||1n)*BigInt(ir)+(output||1n)*BigInt(or))*(10000n+BigInt(margin)),10000000000n)||1n;
    assert.equal(a.reserved_units,expected.toString());await billing.claim(a);await billing.observe(a,{input_tokens:Number(ins),output_tokens:Number(outs)},'JSON');assert.equal(await billing.finish(a,'completed',200,1),'SETTLED');const b=await state(a.request_id);assert.equal(b.actual_charge_units,ceil(n,1000000n).toString());assert.equal(b.reason,null);assert.equal(b.charged_units,b.actual_charge_units);
   }
   const expensive=await packageFor(MAX,MAX);const count=(await sql('SELECT count(*) FROM credit_reservations')).rows[0].count;
   await assert.rejects(admit(expensive.ent,expensive.tariff,'1000000','1000000',10000),e=>e.code==='22003');assert.equal((await sql('SELECT count(*) FROM credit_reservations')).rows[0].count,count);
  });
  await t.test('F01 actual charge above BIGINT remains exact and Admin shortfall uses the original tariff',async()=>{
   const p=await packageFor('9000000000000000001','0');const a=await admit(p.ent,p.tariff,'100000','1',0);await billing.claim(a);
   const input=Number.MAX_SAFE_INTEGER;await billing.observe(a,{input_tokens:input,output_tokens:0},'JSON');assert.equal(await billing.finish(a,'completed',200,1),'RECONCILIATION_REQUIRED');const expected=ceil(BigInt(input)*9000000000000000001n,1000000n);assert.ok(expected>MAX);assert.equal((await state(a.request_id)).actual_charge_units,expected.toString());await expired(a.request_id);
   assert.equal((await resolve(a.request_id,'SETTLE_OVERSHOOT')).status,409);
   const done=await resolve(a.request_id,'ABSORB_KNOWN_SHORTFALL',{chargedUnits:'1'});assert.equal(done.status,201);assert.equal(done.body.actual_charge_units,expected.toString());assert.equal(done.body.merchant_absorbed_units,(expected-1n).toString());
   const b=await admit(p.ent,p.tariff,'100000','1',0);await billing.claim(b);await billing.finish(b,'incomplete',200,1);await expired(b.request_id);
   const resolved=await resolve(b.request_id,'SETTLE_VERIFIED_USAGE',{inputTokens:'100000',outputTokens:'0'});assert.equal(resolved.status,201);assert.equal(resolved.body.charged_units,'900000000000000001');
  });
  await t.test('F02 deterministic single parsed chunk duplicates settle once; known conflicts keep HELD with unknown actual',async()=>{
   const {SseObserver}=await import('../dist/gateway/sse.js');const parser=new SseObserver();parser.push(Buffer.from(frame(3,2)+frame(4,2)));assert.equal(parser.frameObservations.filter(o=>o.terminal).length,2);
   const duplicate=await deterministicSse(frame(3,2)+frame(3,2));assert.equal(duplicate.b.billing_status,'SETTLED');assert.equal(await debitCount(duplicate.b.request_id),1);
   const conflict=await deterministicSse('data: {"type":"response.output_text.delta","delta":"first"}\n\n'+frame(3,2)+frame(4,2));assert.equal(conflict.b.billing_status,'RECONCILIATION_REQUIRED');assert.equal(conflict.b.reservation_status,'HELD');assert.equal(conflict.b.reason,'CONFLICTING_USAGE');assert.equal(conflict.b.actual_charge_units,null);assert.equal(conflict.b.input_tokens,null);assert.equal(await debitCount(conflict.b.request_id),0);
  });
  await t.test('F02 known candidate insert failure cannot settle a partial evidence set',async()=>{
   await sql(`CREATE FUNCTION review_reject_evidence() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.input_tokens=4 THEN RAISE EXCEPTION 'synthetic evidence failure'; END IF;RETURN NEW;END $$`);await sql('CREATE TRIGGER review_reject_evidence BEFORE INSERT ON billing_evidence FOR EACH ROW EXECUTE FUNCTION review_reject_evidence()');
   let result;try {result=await deterministicSse(frame(3,2)+frame(4,2));}finally{await sql('DROP TRIGGER review_reject_evidence ON billing_evidence');await sql('DROP FUNCTION review_reject_evidence()');}
   assert.equal(result.b.reservation_status,'HELD');assert.equal(result.b.billing_status,'RECONCILIATION_REQUIRED');assert.equal(result.b.usage_conflict,true);assert.equal(result.b.evidence_incomplete,true);assert.equal(await debitCount(result.b.request_id),0);await expired(result.b.request_id);await billing.recover();assert.equal((await state(result.b.request_id)).reservation_status,'HELD');
  });
  await t.test('F02 late conflict and observation overflow remain bounded observable anomalies',async()=>{
   const a=await admit();await billing.claim(a);await billing.observe(a,{input_tokens:3,output_tokens:2},'JSON');await billing.finish(a,'completed',200,1);await billing.observeMany(a,Array.from({length:12},(_,i)=>({input_tokens:i+10,output_tokens:0})),'SSE');
   const b=await state(a.request_id);assert.equal(b.billing_status,'SETTLED');assert.equal(b.usage_conflict,true);assert.equal(b.evidence_overflow,true);assert.equal(b.actual_charge_units,'5');assert.equal(await debitCount(a.request_id),1);assert.equal((await sql('SELECT count(*) FROM billing_evidence WHERE request_id=$1',[a.request_id])).rows[0].count,'8');
  });
  await t.test('F03 investigated conflict selects immutable evidence, checks replay, Audit rollback and waiver',async()=>{
   const conflicted=async()=>{const a=await admit();await billing.claim(a);await billing.observeMany(a,[{input_tokens:3,output_tokens:2},{input_tokens:4,output_tokens:2}],'SSE');await billing.finish(a,'completed',200,1);await expired(a.request_id);return a;};
   const a=await conflicted();const evidence=(await sql('SELECT * FROM billing_evidence WHERE request_id=$1 ORDER BY id',[a.request_id])).rows;
   assert.equal((await resolve(a.request_id,'SETTLE_VERIFIED_USAGE')).status,409);
   const first=await resolve(a.request_id,'SETTLE_VERIFIED_USAGE',{selectedEvidenceId:evidence[1].id,acknowledgeConflict:true});assert.equal(first.status,201);assert.equal(first.body.selected_evidence_id,evidence[1].id);assert.equal(first.body.charged_units,'6');
   assert.equal((await resolve(a.request_id,'SETTLE_VERIFIED_USAGE',{selectedEvidenceId:evidence[1].id,acknowledgeConflict:true},first.operation)).status,201);
   assert.equal((await resolve(a.request_id,'SETTLE_VERIFIED_USAGE',{selectedEvidenceId:evidence[0].id,acknowledgeConflict:true},first.operation)).status,409);assert.deepEqual((await sql('SELECT * FROM billing_evidence WHERE request_id=$1 ORDER BY id',[a.request_id])).rows,evidence);assert.equal(await debitCount(a.request_id),1);
   const b=await conflicted();await sql(`CREATE FUNCTION review_reject_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='BILLING_RESOLVE' THEN RAISE EXCEPTION 'synthetic';END IF;RETURN NEW;END $$`);await sql('CREATE TRIGGER review_reject_audit BEFORE INSERT ON admin_audit_logs FOR EACH ROW EXECUTE FUNCTION review_reject_audit()');
   try {assert.equal((await resolve(b.request_id,'WAIVE_UNRESOLVED_CHARGE',{acknowledgeConflict:true})).status,409);assert.equal((await state(b.request_id)).reservation_status,'HELD');assert.equal((await sql('SELECT count(*) FROM billing_resolutions WHERE request_id=$1',[b.request_id])).rows[0].count,'0');}finally{await sql('DROP TRIGGER review_reject_audit ON admin_audit_logs');await sql('DROP FUNCTION review_reject_audit()');}
   const waived=await resolve(b.request_id,'WAIVE_UNRESOLVED_CHARGE',{acknowledgeConflict:true});assert.equal(waived.status,201);assert.equal(waived.body.actual_charge_units,null);assert.equal(waived.body.merchant_absorbed_units,null);assert.equal((await state(b.request_id)).actual_charge_units,null);
   const c=await conflicted();const attested=await resolve(c.request_id,'SETTLE_VERIFIED_USAGE',{inputTokens:'2',outputTokens:'1',acknowledgeConflict:true});assert.equal(attested.status,201);assert.equal(attested.body.charged_units,'3');assert.equal((await sql('SELECT count(*) FROM billing_evidence WHERE request_id=$1',[c.request_id])).rows[0].count,'3');
   assert.equal((await resolve(c.request_id,'WAIVE_UNRESOLVED_CHARGE',{acknowledgeConflict:true})).status,409);
   const expensive=await admit();await billing.claim(expensive);await billing.observeMany(expensive,[{input_tokens:2000000000,output_tokens:0},{input_tokens:3000000000,output_tokens:0}],'SSE');await billing.finish(expensive,'completed',200,1);const protectedHold=await admit();const totalHeld=(await sql('SELECT reserved_units FROM entitlements WHERE id=$1',[defaultEnt])).rows[0].reserved_units;await expired(expensive.request_id);const selection=(await sql('SELECT id FROM billing_evidence WHERE request_id=$1 ORDER BY id LIMIT 1',[expensive.request_id])).rows[0].id;
   assert.equal((await resolve(expensive.request_id,'SETTLE_OVERSHOOT',{selectedEvidenceId:selection,acknowledgeConflict:true})).status,409);assert.equal((await sql('SELECT reserved_units FROM entitlements WHERE id=$1',[defaultEnt])).rows[0].reserved_units,totalHeld);assert.equal((await state(protectedHold.request_id)).reservation_status,'HELD');
   assert.equal((await resolve(expensive.request_id,'ABSORB_KNOWN_SHORTFALL',{selectedEvidenceId:selection,acknowledgeConflict:true,chargedUnits:'0'})).status,201);await billing.finish(protectedHold,'cancelled',499,1);

   await assert.rejects(runtime.query('SELECT public.billing_resolve(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)'),e=>e.code==='42501');
  });
  await t.test('F04 overflowing preferred estimate permits only Universal auto-switch fallback',async()=>{
   const p=await packageFor(MAX,MAX);await sql('UPDATE api_keys SET preferred_entitlement_id=$2 WHERE id=$1',[key.id,p.ent]);const large={model:'review-model',input:'x'.repeat(999952),max_output_tokens:1000000};
   const r=await fetch(url+'/v1/responses',{method:'POST',headers:key.headers,body:JSON.stringify(large)});assert.equal(r.status,200);await r.json();assert.notEqual((await state(r.headers.get('x-request-id'))).entitlement_id,p.ent);
   for(const policy of ['UNIVERSAL','RESTRICTED']) {await sql('UPDATE api_keys SET auto_switch=false,policy_type=$2 WHERE id=$1',[key.id,policy]);const before=calls;const denied=await fetch(url+'/v1/responses',{method:'POST',headers:key.headers,body:JSON.stringify(large)});assert.equal(denied.status,503);assert.equal(calls,before);}
   await sql("UPDATE api_keys SET policy_type='UNIVERSAL',preferred_entitlement_id=NULL,auto_switch=true WHERE id=$1",[key.id]);
  });
  await t.test('F05 original and corrected claims are observed waiting before deadline and resumed after expiry',async()=>{
   const old=await readFile('migrations/008_gateway_billing_integration.sql','utf8');const patch=await readFile('migrations/009_gateway_billing_review_corrections.sql','utf8');
   const extract=(s,start)=>s.slice(s.indexOf(start),s.indexOf('END $$;',s.indexOf(start))+7).replace('CREATE FUNCTION','CREATE OR REPLACE FUNCTION');
   const original=extract(old,'CREATE FUNCTION public.billing_claim('),fixed=extract(patch,'CREATE OR REPLACE FUNCTION public.billing_claim(');const before=calls;
   for(const [label,definition] of [['original',original],['corrected',fixed]]) {
    await sql(definition);const a=await admit(undefined,undefined,'50','16',1000,600);const blocker=await db.pool.connect();let pending;
    try {await blocker.query('BEGIN');await blocker.query('SELECT request_id FROM request_billing WHERE request_id=$1 FOR UPDATE',[a.request_id]);pending=runtime.query('SELECT public.billing_claim($1,$2)',[a.request_id,a.execution_id]).then(()=>true,()=>false);
     await until(async()=>(await sql("SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'SELECT public.billing_claim%'")).rowCount,'claim did not block');await expired(a.request_id);await blocker.query('COMMIT');const claimed=await pending;const b=await state(a.request_id);console.log('F05 '+label+' post-wait claim:',JSON.stringify({claimed,intent:b.dispatch_intent_at!==null}));
     if(label==='corrected'){assert.equal(claimed,false);assert.equal(b.dispatch_intent_at,null);}await billing.recover();if(label==='corrected')assert.equal((await state(a.request_id)).reservation_status,'RELEASED');
    }finally{await blocker.query('ROLLBACK');blocker.release();if(pending)await pending;await sql(fixed);}
   }
   assert.equal(calls,before);
  });
  await t.test('F06 failing recovery record has isolated rollback and backoff; later records recover exactly once',async()=>{
   const admitted=[];for(let i=0;i<3;i++){const a=await admit();await billing.claim(a);await billing.observe(a,{input_tokens:3,output_tokens:2},'JSON');admitted.push(a);}await expired(admitted[2].request_id);const failing=admitted[0];
   await sql(`CREATE FUNCTION review_reject_debit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.operation_reference='${failing.request_id}' THEN RAISE EXCEPTION 'synthetic debit failure';END IF;RETURN NEW;END $$`);await sql('CREATE TRIGGER review_reject_debit BEFORE INSERT ON credit_ledger FOR EACH ROW EXECUTE FUNCTION review_reject_debit()');
   try {await runtime.query('SELECT public.billing_recover(1)');const failed=await state(failing.request_id);assert.equal(failed.reservation_status,'HELD');assert.equal(failed.recovery_attempts,1);assert.ok(failed.recovery_retry_at);await Promise.all([runtime.query('SELECT public.billing_recover(1)'),runtime.query('SELECT public.billing_recover(1)')]);await runtime.query('SELECT public.billing_recover(1)');for(const a of admitted.slice(1)){assert.equal((await state(a.request_id)).reservation_status,'SETTLED');assert.equal(await debitCount(a.request_id),1);}assert.equal(await debitCount(failing.request_id),0);
   }finally{await sql('DROP TRIGGER review_reject_debit ON credit_ledger');await sql('DROP FUNCTION review_reject_debit()');}
   await sql("UPDATE request_billing SET recovery_retry_at=clock_timestamp()-interval '1 second' WHERE request_id=$1",[failing.request_id]);await billing.recover();await billing.recover();assert.equal(await debitCount(failing.request_id),1);
   const {CreditEngine}=await import('../dist/catalog/credit.js');assert.deepEqual(await new CreditEngine(db.pool).checkConsistency(defaultEnt),{balance_matches:true,reservations_match:true});
  });
  await t.test('F06 recovery refreshes execution metadata after its Entitlement lock wait',async()=>{
   const a=await admit();await billing.claim(a);await billing.observe(a,{input_tokens:3,output_tokens:2},'JSON');await expired(a.request_id);const blocker=await db.pool.connect();let pending;
   try {await blocker.query('BEGIN');await blocker.query('SELECT id FROM entitlements WHERE id=$1 FOR UPDATE',[a.entitlement_id]);pending=runtime.query('SELECT public.billing_recover(100)');await until(async()=>(await sql("SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'SELECT public.billing_recover%'")).rowCount,'recovery did not wait');
    await blocker.query("SELECT public.billing_finish($1,'failed',500,123,'LIVE_TERMINAL')",[a.request_id]);await blocker.query('COMMIT');await pending;assert.equal((await state(a.request_id)).status,'failed');assert.equal(await debitCount(a.request_id),1);
   }finally{await blocker.query('ROLLBACK');blocker.release();if(pending)await pending;}
  });
  await t.test('F07 authenticated JSON accepts only supported final or synchronous legacy Usage',async()=>{
   for(const status of ['completed','failed','incomplete','in_progress','queued','error-partial','legacy']) {
    mode=status;const r=await fetch(url+'/v1/responses',{method:'POST',headers:key.headers,body:JSON.stringify({model:'review-model',input:'hi'})});const payload=await r.json();const b=await state(r.headers.get('x-request-id'));const final=['completed','failed','incomplete','legacy'].includes(status);
    assert.equal(b.reservation_status,final?'SETTLED':'HELD');assert.equal(await debitCount(b.request_id),final?1:0);if(!final){assert.equal(b.actual_charge_units,null);assert.equal(b.input_tokens,null);}if(status==='in_progress')assert.equal(payload.status,'in_progress');
   }mode='completed';
  });
  await t.test('targeted rollback: reservation INSERT, request billing settlement UPDATE and release UPDATE fail atomically',async()=>{
   const count=(await sql('SELECT count(*) FROM api_requests')).rows[0].count;
   await sql(`CREATE FUNCTION review_reject_reservation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic reservation';END $$`);await sql('CREATE TRIGGER review_reject_reservation BEFORE INSERT ON credit_reservations FOR EACH ROW EXECUTE FUNCTION review_reject_reservation()');
   try {await assert.rejects(admit());assert.equal((await sql('SELECT count(*) FROM api_requests')).rows[0].count,count);}finally{await sql('DROP TRIGGER review_reject_reservation ON credit_reservations');await sql('DROP FUNCTION review_reject_reservation()');}
   for(const kind of ['settle','release']) {
    const a=await admit();if(kind==='settle'){await billing.claim(a);await billing.observe(a,{input_tokens:3,output_tokens:2},'JSON');}
    await sql(`CREATE FUNCTION review_reject_billing_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.finalized_at IS NOT NULL AND OLD.finalized_at IS NULL THEN RAISE EXCEPTION 'synthetic billing update';END IF;RETURN NEW;END $$`);await sql('CREATE TRIGGER review_reject_billing_update BEFORE UPDATE ON request_billing FOR EACH ROW EXECUTE FUNCTION review_reject_billing_update()');
    try {assert.equal(await billing.finish(a,'completed',200,1),'PENDING');assert.equal((await state(a.request_id)).reservation_status,'HELD');assert.equal(await debitCount(a.request_id),0);}finally{await sql('DROP TRIGGER review_reject_billing_update ON request_billing');await sql('DROP FUNCTION review_reject_billing_update()');}
    assert.equal(await billing.finish(a,'completed',200,1),kind==='settle'?'SETTLED':'RELEASED');
   }
  });
  await t.test('lost settlement acknowledgement is harmless on retry and Customer Usage remains isolated',async()=>{
   const a=await admit();await billing.claim(a);await billing.observe(a,{input_tokens:3,output_tokens:2},'JSON');const original=runtime.query.bind(runtime);let lost=false;
   runtime.query=async function(query,args,...rest){const result=await original(query,args,...rest);if(query.includes('billing_finish') && !lost){lost=true;throw new Error('synthetic lost acknowledgement');}return result;};
   try{assert.equal(await billing.finish(a,'completed',200,1),'PENDING');}finally{runtime.query=original;}
   assert.equal(await billing.finish(a,'completed',200,1),'SETTLED');assert.equal(await debitCount(a.request_id),1);
   const other=await provision(app,db.pool,'Isolated review Customer');const r=await fetch(url+'/api/usage?client_id='+key.clientId,{headers:other.headers});assert.deepEqual((await r.json()).data,[]);
  });
  await t.test('real SIGKILL interrupts an open upstream stream; recovery never resends it',async()=>{
   mode='stalled';const {fork}=require('node:child_process');const child=fork(require('node:path').join(__dirname,'billing-worker.cjs'),[],{env:process.env,execArgv:[],stdio:['ignore','ignore','ignore','ipc']});
   try {const ready=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('worker barrier timeout')),10000);child.once('message',m=>{clearTimeout(timer);resolve(m);});child.once('error',reject);child.send({identity,stage:'stream',model:'review-model'});});assert.ok(ready.requestId);const exited=new Promise(r=>child.once('exit',r));child.kill('SIGKILL');await exited;const before=calls;await expired(ready.requestId);await billing.recover();assert.equal((await state(ready.requestId)).reservation_status,'HELD');assert.equal((await state(ready.requestId)).billing_status,'RECONCILIATION_REQUIRED');assert.equal(calls,before);
   }finally{mode='completed';child.kill('SIGKILL');}
  });
  await t.test('recovery and Admin resolution contend safely and commit at most one debit',async()=>{
   const a=await admit();await billing.claim(a);await billing.observe(a,{input_tokens:3,output_tokens:2},'JSON');await sql("UPDATE api_requests SET billing_status='RECONCILIATION_REQUIRED' WHERE id=$1",[a.request_id]);await expired(a.request_id);
   const blocker=await db.pool.connect();let pending;
   try{await blocker.query('BEGIN');await blocker.query('SELECT id FROM entitlements WHERE id=$1 FOR UPDATE',[a.entitlement_id]);pending=Promise.all([runtime.query('SELECT public.billing_recover(100)'),resolve(a.request_id,'SETTLE_VERIFIED_USAGE')]);
    await until(async()=>Number((await sql("SELECT count(*) FROM pg_stat_activity WHERE wait_event_type='Lock' AND (query LIKE 'SELECT public.billing_recover%' OR query LIKE 'SELECT * FROM public.billing_resolve%')")).rows[0].count)===2,'both financial operations must wait');await blocker.query('COMMIT');const result=await pending;assert.ok([201,409].includes(result[1].status));assert.equal(await debitCount(a.request_id),1);assert.equal((await state(a.request_id)).billing_status,'SETTLED');
   }finally{await blocker.query('ROLLBACK');blocker.release();if(pending)await pending;}
  });
  await t.test('admission rechecks key policy, Entitlement, Source and mapping mutations after real lock waits',async()=>{
   const cases=[
    ["UPDATE api_keys SET revoked_at=clock_timestamp() WHERE id=$1",'UPDATE api_keys SET revoked_at=NULL WHERE id=$1',key.id],
    ["UPDATE api_keys SET auto_switch=false,preferred_entitlement_id=$2 WHERE id=$1",'UPDATE api_keys SET auto_switch=true,preferred_entitlement_id=NULL WHERE id=$1',key.id],
    ["UPDATE entitlements SET status='REVOKED',revoked_at=clock_timestamp() WHERE id=$1","UPDATE entitlements SET status='ACTIVE',revoked_at=NULL WHERE id=$1",defaultEnt],
    ["UPDATE sources SET status='DISABLED' WHERE id=$1","UPDATE sources SET status='ACTIVE' WHERE id=$1",source],
    ['UPDATE source_model_mappings SET active=false WHERE source_id=$1','UPDATE source_model_mappings SET active=true WHERE source_id=$1',source]
   ];const alternative=(await packageFor('2','2')).ent;
   for(const [change,restore,id] of cases){const blocker=await db.pool.connect();let pending;try{await blocker.query('BEGIN');await blocker.query(change,change.includes('$2')?[id,alternative]:[id]);pending=admit().then(()=>true,()=>false);await until(async()=>(await sql("SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'SELECT * FROM public.billing_admit%'")).rowCount,'admission mutation wait not observed');await blocker.query('COMMIT');assert.equal(await pending,false);}finally{await blocker.query('ROLLBACK');blocker.release();if(pending)await pending;await sql(restore,[id]);}}
  });
  await t.test('Source expiration after admission lock wait is rejected without a reservation or POST',async()=>{
   await sql("UPDATE sources SET expires_at=clock_timestamp()+interval '600 milliseconds' WHERE id=$1",[source]);const blocker=await db.pool.connect();let pending;const before=calls;
   try {await blocker.query('BEGIN');await blocker.query('SELECT id FROM sources WHERE id=$1 FOR UPDATE',[source]);pending=admit().then(()=>true,()=>false);await until(async()=>(await sql("SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'SELECT * FROM public.billing_admit%'")).rowCount,'Source admission wait missing');await until(async()=>(await sql('SELECT expires_at<=clock_timestamp() AS expired FROM sources WHERE id=$1',[source])).rows[0].expired,'Source did not expire');await blocker.query('COMMIT');assert.equal(await pending,false);assert.equal(calls,before);
   }finally{await blocker.query('ROLLBACK');blocker.release();if(pending)await pending;await sql('UPDATE sources SET expires_at=NULL WHERE id=$1',[source]);}
  });
  await t.test('F08 least privilege denies evidence/resolution reads and nonessential billing columns',async()=>{
   for(const query of ['SELECT * FROM billing_evidence','SELECT * FROM billing_resolutions','SELECT entitlement_id FROM request_billing'])await assert.rejects(runtime.query(query),e=>e.code==='42501');
   await runtime.query('SELECT request_id,charged_units FROM request_billing LIMIT 1');const {validateGatewayPrivileges}=await import('../dist/admin/privileges.js');await validateGatewayPrivileges(runtime);await sql('GRANT SELECT ON billing_evidence TO gateway_runtime');try{await assert.rejects(validateGatewayPrivileges(runtime));}finally{await sql('REVOKE SELECT ON billing_evidence FROM gateway_runtime');}
  });
  await t.test('F09 strict validation rejects coerced roles and explicit null caps before admission',async()=>{
   for(const body of [{model:'review-model',input:[{role:['user'],content:'hi'}]},{model:'review-model',input:'hi',max_output_tokens:null}]) {
    const before=calls;const r=await fetch(url+'/v1/responses',{method:'POST',headers:key.headers,body:JSON.stringify(body)});assert.equal(r.status,400);assert.equal(calls,before);
   }
  });
  await t.test('F09 consistency checker detects billed request missing reverse billing linkage',async()=>{
   const id=randomUUID();await sql("INSERT INTO api_requests(id,client_id,api_key_id,endpoint,requested_model,status,billing_status) VALUES($1,$2,$3,'/v1/responses','review-model','started','RESERVED')",[id,key.clientId,key.id]);
   const {CreditEngine}=await import('../dist/catalog/credit.js');assert.equal((await new CreditEngine(db.pool).checkLiveConsistency(defaultEnt)).linkage_matches,false);await sql('DELETE FROM api_requests WHERE id=$1',[id]);assert.equal((await new CreditEngine(db.pool).checkLiveConsistency(defaultEnt)).linkage_matches,true);
  });
 }finally{await app?.close();await db.close();upstream.closeAllConnections();await new Promise(r=>upstream.close(r));}
});
