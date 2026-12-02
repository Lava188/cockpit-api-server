const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,createHash}=require('node:crypto');
const {readFile,readdir}=require('node:fs/promises');
const {database,provision}=require('./helpers.cjs');
test('009 upgrades populated 008 without rewriting old charges; new admission, finish and resolve use exact division',async()=>{
 Object.assign(process.env,{UPSTREAM_BASE_URL:'http://127.0.0.1:1/v1',UPSTREAM_API_KEY:'synthetic-upgrade-review',ALLOWED_MODELS:'review-upgrade',API_KEY_HASH_SECRET:'synthetic-upgrade-review-hash-at-least-32'});
 const db=await database({migrateSchema:false});const sql=(q,p=[])=>db.pool.query(q,p);
 try {
  await sql('CREATE TABLE schema_migrations(version text PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
  for(const name of (await readdir('migrations')).filter(n=>/^00[1-8]_/.test(n)).sort()) {
   const text=await readFile('migrations/'+name,'utf8');await sql(text);await sql('INSERT INTO schema_migrations(version,checksum) VALUES($1,$2)',[name,createHash('sha256').update(text).digest('hex')]);
  }
  const {ConfigService}=await import('@nestjs/config');const {ApiKeysRepository}=await import('../dist/api-keys/api-keys.module.js');
  const key=await provision({get:()=>new ApiKeysRepository({pool:db.pool},new ConfigService(process.env))},db.pool);
  const r=(await sql('SELECT a.id AS assignment,s.id AS source,e.*,r.product_id,r.product_model_id FROM source_assignments a JOIN sources s ON s.id=a.source_id JOIN entitlements e ON e.client_id=a.client_id JOIN plan_version_models r ON r.plan_version_id=e.plan_version_id WHERE a.client_id=$1',[key.clientId])).rows[0];
  const tariff=(await sql('INSERT INTO model_tariffs(product_model_id,version,input_rate_units,output_rate_units) VALUES($1,2,9000000000000000001,0) RETURNING id',[r.product_model_id])).rows[0].id;
  const plan=(await sql("INSERT INTO plans(product_id,code,name) VALUES($1,'BOUNDARY','Boundary') RETURNING id",[r.product_id])).rows[0].id;
  const version=(await sql("SELECT public.catalog_publish_plan($1,9223372036854775807,86400,0,'XTR',$2,$3) AS id",[plan,[r.product_model_id],[tariff]])).rows[0].id;
  const ent=(await sql("SELECT public.catalog_grant($1,$2,'boundary','Boundary',true,$3,$4) AS id",[key.clientId,version,r.grant_actor,[process.env.UPSTREAM_BASE_URL]])).rows[0].id;
  const claim=async a=>{await sql('SELECT public.billing_claim($1,$2)',[a.request_id,a.execution_id]);await sql("SELECT public.billing_observe($1,$2,'JSON',100000,0,'upgrade')",[a.request_id,a.execution_id]);};
  // Use a 2-second admission deadline rather than relying on machine scheduling.
  const admitWithDeadline=async()=> (await sql('SELECT * FROM public.billing_admit($1,$2,$3,$4,$5,$6,$7,$8,100000,1,0,$9,2000,$10)',[randomUUID(),key.clientId,key.id,ent,r.product_model_id,tariff,r.source,r.assignment,randomUUID(),[process.env.UPSTREAM_BASE_URL]])).rows[0];
  const old=await admitWithDeadline();assert.equal(old.reserved_units,'900000000000000000');await claim(old);await sql("SELECT public.billing_finish($1,'completed',200,1,NULL)",[old.request_id]);
  const held=await admitWithDeadline();await claim(held);
  const ledger=(await sql('SELECT * FROM credit_ledger ORDER BY entitlement_id,entry_no')).rows;const reservations=(await sql('SELECT * FROM credit_reservations ORDER BY id')).rows;const oldAttribution=(await sql('SELECT * FROM request_billing ORDER BY request_id')).rows;
  const {migrate}=await import('../dist/database/migrate.js');await migrate(db.pool);await migrate(db.pool);
  assert.deepEqual((await sql('SELECT * FROM credit_ledger ORDER BY entitlement_id,entry_no')).rows,ledger);assert.deepEqual((await sql('SELECT * FROM credit_reservations ORDER BY id')).rows,reservations);
  const columns=Object.keys(oldAttribution[0]).join(',');assert.deepEqual((await sql('SELECT '+columns+' FROM request_billing ORDER BY request_id')).rows,oldAttribution);
  assert.equal((await sql("SELECT checksum FROM schema_migrations WHERE version='008_gateway_billing_integration.sql'")).rows[0].checksum,'e34913c87f8e28b905c61c2a73af10db2fdde8294201bdc3735df065b8225fa8');
  const fixed=await admitWithDeadline();assert.equal(fixed.reserved_units,'900000000000000001');await claim(fixed);await sql("SELECT public.billing_finish($1,'completed',200,1,NULL)",[fixed.request_id]);assert.equal((await sql('SELECT charged_units FROM request_billing WHERE request_id=$1',[fixed.request_id])).rows[0].charged_units,'900000000000000001');
  await sql("SELECT public.billing_finish($1,'completed',200,1,NULL)",[held.request_id]);assert.equal((await sql('SELECT actual_charge_units FROM request_billing WHERE request_id=$1',[held.request_id])).rows[0].actual_charge_units,'900000000000000001');
  await sql('SELECT pg_sleep(greatest(0,extract(epoch FROM (execution_deadline-clock_timestamp())))) FROM request_billing WHERE request_id=$1',[held.request_id]);
  const resolved=(await sql("SELECT * FROM public.billing_resolve($1,$2,'review-upgrade-resolution','SETTLE_OVERSHOOT','Verified','upgrade',NULL,NULL,NULL,NULL,false)",[held.request_id,r.grant_actor])).rows[0];assert.equal(resolved.charged_units,'900000000000000001');
  assert.equal((await sql('SELECT charged_units FROM request_billing WHERE request_id=$1',[old.request_id])).rows[0].charged_units,'900000000000000000');
 }finally{await db.close();}
});
