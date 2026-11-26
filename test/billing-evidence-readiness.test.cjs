const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {readFile}=require('node:fs/promises');
const {EventEmitter}=require('node:events');
const {database,provision}=require('./helpers.cjs');
class ResponseSink extends EventEmitter {
 constructor(){super();this.destroyed=false;this.writableEnded=false;this.frames=[];}
 setHeader(){} status(){return this;} set(){return this;} flushHeaders(){this.headersSent=true;}
 write(frame){this.frames.push(frame);return true;} end(){this.writableEnded=true;}
 destroy(){this.destroyed=true;this.emit('close');}
}
const frame=n=>new TextEncoder().encode('data: '+JSON.stringify({type:'response.completed',response:{usage:{input_tokens:n,output_tokens:2}}})+'\n\n');
test('F02 readiness fences recovery after cross-chunk conflict operation fails completely',async()=>{
 Object.assign(process.env,{UPSTREAM_BASE_URL:'http://127.0.0.1:1/v1',UPSTREAM_API_KEY:'synthetic-readiness-upstream',API_KEY_HASH_SECRET:'synthetic-readiness-hash-secret-at-least-32',ALLOWED_MODELS:'readiness-model',RATE_LIMIT_RPM:'10000',REQUEST_TIMEOUT_MS:'1200',BILLING_RECOVERY_INTERVAL_MS:'3600000',NODE_ENV:'test'});
 const db=await database();let app;const sql=(q,args=[])=>db.pool.query(q,args);
 try {
  const password=randomBytes(24).toString('hex');await sql("CREATE ROLE source_admin LOGIN NOINHERIT PASSWORD '"+password+"'");await sql(await readFile('deploy/source-admin-privileges.sql','utf8'));
  const adminUrl=new URL(db.url);adminUrl.username='source_admin';adminUrl.password=password;process.env.ADMIN_DATABASE_URL=adminUrl.href;
  const {bootstrapAdmin}=await import('../dist/admin/auth.js');await bootstrapAdmin(db.pool,'readiness@example.test','Synthetic-readiness-password');
  const {createApp}=await import('../dist/application.js');app=await createApp();await app.listen(0,'127.0.0.1');const url=await app.getUrl();const key=await provision(app,db.pool);
  const {BillingService}=await import('../dist/billing/billing.js');const {GatewayService}=await import('../dist/gateway/gateway.module.js');const {ConfigService}=await import('@nestjs/config');const billing=app.get(BillingService);
  const login=await fetch(url+'/admin/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({login:'readiness@example.test',password:'Synthetic-readiness-password'})});const token=(await login.json()).token;
  let admitted,calls=0,chunk=0,settlementFailures=0;
  const actualAdmit=billing.admit.bind(billing);billing.admit=async(...args)=>{const result=await actualAdmit(...args);admitted=result.admission;return result;};
  await sql("CREATE FUNCTION readiness_reject_debit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic real settlement rollback';END $$");
  await sql('CREATE TRIGGER readiness_reject_debit BEFORE INSERT ON credit_ledger FOR EACH ROW EXECUTE FUNCTION readiness_reject_debit()');
  // This trigger throws on the outer billing UPDATE, before the evidence INSERT subtransaction.
  await sql("CREATE FUNCTION readiness_reject_observation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.usage_conflict AND NOT OLD.usage_conflict THEN RAISE EXCEPTION 'synthetic entire observation operation rollback';END IF;RETURN NEW;END $$");
  await sql('CREATE TRIGGER readiness_reject_observation BEFORE UPDATE ON request_billing FOR EACH ROW EXECUTE FUNCTION readiness_reject_observation()');
  const originalFinish=billing.finish.bind(billing);billing.finish=async(...args)=>{const result=await originalFinish(...args);if(result==='PENDING')settlementFailures++;return result;};
  const stream=new ReadableStream({async pull(controller){
   if(chunk++===0){controller.enqueue(frame(3));return;}
   if(chunk===2){
    assert.equal((await sql('SELECT count(*) FROM billing_evidence WHERE request_id=$1',[admitted.request_id])).rows[0].count,'1');
    assert.equal(settlementFailures,1,'A settlement must fail before delivering B');
    controller.enqueue(frame(4));return;
   }
   controller.close();
  }},{highWaterMark:0});
  const gateway=new GatewayService({credential:()=>'',request:async()=>{calls++;return new Response(stream,{headers:{'content-type':'text/event-stream'}});}},new ConfigService(),billing);
  const sink=new ResponseSink();
  await gateway.forward('responses',{identity:{clientId:key.clientId,apiKeyId:key.id}},sink,{model:'readiness-model',input:'hi',stream:true});
  billing.admit=actualAdmit;billing.finish=originalFinish;
  await sql('DROP TRIGGER readiness_reject_debit ON credit_ledger');await sql('DROP FUNCTION readiness_reject_debit()');
  await sql('DROP TRIGGER readiness_reject_observation ON request_billing');await sql('DROP FUNCTION readiness_reject_observation()');
  const state=async()=>(await sql('SELECT b.*,a.billing_status,r.status AS reservation_status FROM request_billing b JOIN api_requests a ON a.id=b.request_id JOIN credit_reservations r ON r.id=b.reservation_id WHERE b.request_id=$1',[admitted.request_id])).rows[0];
  const before=await state();assert.equal(before.reservation_status,'HELD');assert.equal(before.usage_conflict,false);assert.equal(before.evidence_incomplete,false);
  assert.equal((await sql('SELECT input_tokens FROM billing_evidence WHERE request_id=$1',[admitted.request_id])).rows[0].input_tokens,'3');
  await sql('SELECT pg_sleep(greatest(0,extract(epoch FROM (execution_deadline-clock_timestamp())))) FROM request_billing WHERE request_id=$1',[admitted.request_id]);
  await billing.recover();
  const after=await state();console.log('F02 cross-chunk recovery result:',JSON.stringify({status:after.billing_status,reservation:after.reservation_status,charged:after.charged_units}));
  assert.equal(after.reservation_status,'HELD','recovery must not settle A after B was lost');
  assert.equal(after.billing_status,'RECONCILIATION_REQUIRED');assert.equal(after.actual_charge_units,null);
  assert.equal((await sql("SELECT count(*) FROM credit_ledger WHERE operation_reference=$1 AND event_type='USAGE_DEBIT'",[admitted.request_id])).rows[0].count,'0');
  assert.equal(calls,1);assert.equal(sink.frames.length,2);
  const detail=await fetch(url+'/admin/billing/reconciliation/'+admitted.request_id,{headers:{Authorization:'Bearer '+token}});assert.equal(detail.status,200);await detail.json();
  const resolved=await fetch(url+'/admin/billing/reconciliation/'+admitted.request_id+'/resolve',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({operationReference:'readiness-investigation',resolutionType:'SETTLE_VERIFIED_USAGE',reason:'Investigated synthetic missing observation',evidenceReference:'readiness-independent-verification',acknowledgeConflict:true,inputTokens:'4',outputTokens:'2'})});assert.equal(resolved.status,201);assert.equal((await resolved.json()).charged_units,'6');
  // Normal EOF durably seals all persisted SSE observations, independently of a failing debit.
  await sql("CREATE FUNCTION readiness_reject_debit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic settlement rollback';END $$");
  await sql('CREATE TRIGGER readiness_reject_debit BEFORE INSERT ON credit_ledger FOR EACH ROW EXECUTE FUNCTION readiness_reject_debit()');
  let completeAdmission,completeCalls=0;
  billing.admit=async(...args)=>{const result=await actualAdmit(...args);completeAdmission=result.admission;return result;};
  const completeGateway=new GatewayService({credential:()=>'',request:async()=>{completeCalls++;return new Response(frame(7),{headers:{'content-type':'text/event-stream'}});}},new ConfigService(),billing);
  try {await completeGateway.forward('responses',{identity:{clientId:key.clientId,apiKeyId:key.id}},new ResponseSink(),{model:'readiness-model',input:'hi',stream:true});}
  finally{billing.admit=actualAdmit;await sql('DROP TRIGGER readiness_reject_debit ON credit_ledger');await sql('DROP FUNCTION readiness_reject_debit()');}
  const ready=(await sql('SELECT recovery_evidence_ready,finalized_at FROM request_billing WHERE request_id=$1',[completeAdmission.request_id])).rows[0];
  assert.equal(ready.recovery_evidence_ready,true);assert.equal(ready.finalized_at,null);
  await sql('SELECT pg_sleep(greatest(0,extract(epoch FROM (execution_deadline-clock_timestamp())))) FROM request_billing WHERE request_id=$1',[completeAdmission.request_id]);
  await billing.recover();await billing.recover();
  assert.equal((await sql('SELECT charged_units FROM request_billing WHERE request_id=$1',[completeAdmission.request_id])).rows[0].charged_units,'9');
  assert.equal((await sql("SELECT count(*) FROM credit_ledger WHERE operation_reference=$1 AND event_type='USAGE_DEBIT'",[completeAdmission.request_id])).rows[0].count,'1');
  assert.equal(completeCalls,1);
  // A subsequent conflict is genuinely late and can only add an anomaly.
  await billing.observe(completeAdmission,{input_tokens:8,output_tokens:2},'SSE');await billing.recover();
  assert.equal((await sql('SELECT usage_conflict,charged_units FROM request_billing WHERE request_id=$1',[completeAdmission.request_id])).rows[0].usage_conflict,true);
  assert.equal((await sql("SELECT count(*) FROM credit_ledger WHERE operation_reference=$1 AND event_type='USAGE_DEBIT'",[completeAdmission.request_id])).rows[0].count,'1');
  // Wrong execution cannot seal another request; neither role gets direct marker mutation.
  const {DatabaseService}=await import('../dist/database/database.module.js');const runtime=app.get(DatabaseService).pool;
  await assert.rejects(runtime.query('SELECT public.billing_complete_evidence($1,$2)',[completeAdmission.request_id,require('node:crypto').randomUUID()]));
  await assert.rejects(runtime.query('UPDATE request_billing SET recovery_evidence_ready=true WHERE false'),e=>e.code==='42501');
  const {Pool}=require('pg');const adminPool=new Pool({connectionString:process.env.ADMIN_DATABASE_URL});
  try{await assert.rejects(adminPool.query('SELECT public.billing_complete_evidence(NULL,NULL)'),e=>e.code==='42501');}finally{await adminPool.end();}
  // Even a provider iterator that ends gracefully on cancellation must not seal partial SSE.
  await sql("CREATE FUNCTION readiness_reject_debit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic cancellation debit rollback';END $$");
  await sql('CREATE TRIGGER readiness_reject_debit BEFORE INSERT ON credit_ledger FOR EACH ROW EXECUTE FUNCTION readiness_reject_debit()');
  const cancelledSink=new ResponseSink();let cancelledAdmission,cancelledChunk=0,cancelledCalls=0;
  billing.admit=async(...args)=>{const result=await actualAdmit(...args);cancelledAdmission=result.admission;return result;};
  const cancelledStream=new ReadableStream({pull(controller){if(cancelledChunk++===0)controller.enqueue(frame(3));else{cancelledSink.destroy();controller.close();}}},{highWaterMark:0});
  const cancelledGateway=new GatewayService({credential:()=>'',request:async()=>{cancelledCalls++;return new Response(cancelledStream,{headers:{'content-type':'text/event-stream'}});}},new ConfigService(),billing);
  try{await cancelledGateway.forward('responses',{identity:{clientId:key.clientId,apiKeyId:key.id}},cancelledSink,{model:'readiness-model',input:'hi',stream:true});}
  finally{billing.admit=actualAdmit;await sql('DROP TRIGGER readiness_reject_debit ON credit_ledger');await sql('DROP FUNCTION readiness_reject_debit()');}
  assert.equal((await sql('SELECT recovery_evidence_ready FROM request_billing WHERE request_id=$1',[cancelledAdmission.request_id])).rows[0].recovery_evidence_ready,false);
  await sql('SELECT pg_sleep(greatest(0,extract(epoch FROM (execution_deadline-clock_timestamp())))) FROM request_billing WHERE request_id=$1',[cancelledAdmission.request_id]);
  await billing.recover();assert.equal(cancelledCalls,1);
  assert.equal((await sql('SELECT r.status FROM request_billing b JOIN credit_reservations r ON r.id=b.reservation_id WHERE b.request_id=$1',[cancelledAdmission.request_id])).rows[0].status,'HELD');
  const {CreditEngine}=await import('../dist/catalog/credit.js');assert.deepEqual(await new CreditEngine(db.pool).checkConsistency(after.entitlement_id),{balance_matches:true,reservations_match:true});
 }finally{await app?.close();await db.close();}
});
