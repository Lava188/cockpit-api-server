const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,createHash}=require('node:crypto');
const {readFile,readdir}=require('node:fs/promises');
const {database,provision}=require('./helpers.cjs');
test('010 preserves populated 009 financial history and conservatively fences unfinished evidence',async()=>{
 Object.assign(process.env,{UPSTREAM_BASE_URL:'http://127.0.0.1:1/v1',UPSTREAM_API_KEY:'synthetic-readiness-upgrade',ALLOWED_MODELS:'readiness-upgrade',API_KEY_HASH_SECRET:'synthetic-readiness-upgrade-hash-at-least-32'});
 const db=await database({migrateSchema:false});const sql=(q,args=[])=>db.pool.query(q,args);
 try{
  await sql('CREATE TABLE schema_migrations(version text PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
  for(const name of (await readdir('migrations')).filter(n=>/^00[1-9]_/.test(n)).sort()){
   const text=await readFile('migrations/'+name,'utf8');await sql(text);await sql('INSERT INTO schema_migrations(version,checksum) VALUES($1,$2)',[name,createHash('sha256').update(text).digest('hex')]);
  }
  const {ConfigService}=await import('@nestjs/config');const {ApiKeysRepository}=await import('../dist/api-keys/api-keys.module.js');
  const key=await provision({get:()=>new ApiKeysRepository({pool:db.pool},new ConfigService(process.env))},db.pool);
  const r=(await sql('SELECT a.id AS assignment,s.id AS source,e.id AS ent,e.grant_actor,p.* FROM source_assignments a JOIN sources s ON s.id=a.source_id JOIN entitlements e ON e.client_id=a.client_id JOIN plan_version_models p ON p.plan_version_id=e.plan_version_id WHERE a.client_id=$1',[key.clientId])).rows[0];
  const admit=async()=>(await sql('SELECT * FROM public.billing_admit($1,$2,$3,$4,$5,$6,$7,$8,50,16,1000,$9,500,$10)',[randomUUID(),key.clientId,key.id,r.ent,r.product_model_id,r.tariff_id,r.source,r.assignment,randomUUID(),[process.env.UPSTREAM_BASE_URL]])).rows[0];
  const observe=async(a,origin)=>{await sql('SELECT public.billing_claim($1,$2)',[a.request_id,a.execution_id]);await sql('SELECT public.billing_observe($1,$2,$3,3,2,$4)',[a.request_id,a.execution_id,origin,a.request_id]);};
  const settled=await admit();await observe(settled,'JSON');await sql("SELECT public.billing_finish($1,'completed',200,1,NULL)",[settled.request_id]);
  const unfinishedSse=await admit();await observe(unfinishedSse,'SSE');
  const unfinishedJson=await admit();await observe(unfinishedJson,'JSON');
  const waived=await admit();await sql('SELECT public.billing_claim($1,$2)',[waived.request_id,waived.execution_id]);await sql("SELECT public.billing_finish($1,'incomplete',200,1,NULL)",[waived.request_id]);
  await sql('SELECT pg_sleep(greatest(0,extract(epoch FROM (execution_deadline-clock_timestamp())))) FROM request_billing WHERE request_id=$1',[waived.request_id]);
  await sql("SELECT public.billing_resolve($1,$2,'readiness-upgrade-waiver','WAIVE_UNRESOLVED_CHARGE','Synthetic unknown risk','verified',NULL,NULL,NULL)",[waived.request_id,r.grant_actor]);
  const tables=['credit_ledger','credit_reservations','billing_resolutions','admin_audit_logs','api_requests','request_billing'];
  const old=Object.fromEntries(await Promise.all(tables.map(async name=>[name,(await sql('SELECT * FROM '+name+' ORDER BY '+(name==='credit_ledger'?'entitlement_id,entry_no':['request_billing','billing_resolutions'].includes(name)?'request_id':'id'))).rows])));
  const {migrate}=await import('../dist/database/migrate.js');await migrate(db.pool);await migrate(db.pool);
  for(const name of tables){
   const columns=Object.keys(old[name][0]).join(',');
   assert.deepEqual((await sql('SELECT '+columns+' FROM '+name+' ORDER BY '+(name==='credit_ledger'?'entitlement_id,entry_no':['request_billing','billing_resolutions'].includes(name)?'request_id':'id'))).rows,old[name],name);
  }
  assert.equal((await sql('SELECT count(*) FROM request_billing WHERE recovery_evidence_ready')).rows[0].count,'0');
  await sql('SELECT public.billing_recover(100)');
  for(const a of [unfinishedSse,unfinishedJson]){
   const current=(await sql('SELECT b.*,r.status FROM request_billing b JOIN credit_reservations r ON r.id=b.reservation_id WHERE b.request_id=$1',[a.request_id])).rows[0];
   assert.equal(current.status,'HELD');assert.equal(current.reason,'EVIDENCE_NOT_SEALED');assert.equal(current.evidence_incomplete,true);assert.equal(current.actual_charge_units,null);
  }
  assert.deepEqual((await sql('SELECT * FROM credit_ledger ORDER BY entitlement_id,entry_no')).rows,old.credit_ledger);
  assert.deepEqual((await sql('SELECT * FROM billing_resolutions ORDER BY request_id')).rows,old.billing_resolutions);
  assert.equal((await sql('SELECT charged_units FROM request_billing WHERE request_id=$1',[settled.request_id])).rows[0].charged_units,'5');
  assert.equal((await sql('SELECT charged_units FROM request_billing WHERE request_id=$1',[waived.request_id])).rows[0].charged_units,'0');
 }finally{await db.close();}
});
