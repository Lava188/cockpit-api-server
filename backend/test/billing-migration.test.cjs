const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,randomBytes,createHash}=require('node:crypto');
const {readFile,readdir}=require('node:fs/promises');
const {database,billableFixture}=require('./helpers.cjs');
test('008 preserves populated 007 balances, standalone reservations, ledger and legacy attribution',async()=>{
 process.env.UPSTREAM_BASE_URL='http://127.0.0.1:1/v1';
 const db=await database({migrateSchema:false});
 try {
  await db.pool.query('CREATE TABLE schema_migrations(version text PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
  for(const name of (await readdir('migrations')).filter(n=>/^00[1-7]_/.test(n)).sort()) {
   const text=await readFile('migrations/'+name,'utf8');await db.pool.query(text);await db.pool.query('INSERT INTO schema_migrations(version,checksum) VALUES($1,$2)',[name,createHash('sha256').update(text).digest('hex')]);
  }
  const [customer,key,source,assignment,request]=Array.from({length:5},randomUUID);
  await db.pool.query("INSERT INTO clients(id,name) VALUES($1,'Synthetic upgrade')",[customer]);
  await db.pool.query('INSERT INTO api_keys(id,client_id,key_hash) VALUES($1,$2,$3)',[key,customer,randomBytes(32).toString('hex')]);
  await db.pool.query(`INSERT INTO sources(id,name,provider,base_url,source_type,supported_models,credential,nonce,auth_tag,key_version,fingerprint)
    VALUES($1,'Upgrade','mock',$2,'MANUAL',ARRAY['upgrade-model'],$3,$4,$5,'v1',$6)`,[source,process.env.UPSTREAM_BASE_URL,randomBytes(16),randomBytes(12),randomBytes(16),randomBytes(32).toString('hex')]);
  await db.pool.query("INSERT INTO source_assignments(id,client_id,source_id,created_by) VALUES($1,$2,$3,'synthetic')",[assignment,customer,source]);
  const entitlement=await billableFixture(db.pool,customer,['upgrade-model']);
  const rights=(await db.pool.query('SELECT r.* FROM plan_version_models r JOIN entitlements e ON e.plan_version_id=r.plan_version_id WHERE e.id=$1',[entitlement])).rows[0];
  await db.pool.query("SELECT public.catalog_reserve($1,'standalone-foundation',$2,$3,100)",[entitlement,rights.product_model_id,rights.tariff_id]);
  await db.pool.query("SELECT public.admit_request($1,$2,$3,'/v1/responses','upgrade-model',$4,$5)",[request,customer,key,source,assignment]);
  await db.pool.query("UPDATE api_requests SET status='completed',input_tokens=7,output_tokens=5,total_tokens=12 WHERE id=$1",[request]);
  const snapshot=async()=>Object.fromEntries(await Promise.all(['entitlements','credit_reservations','credit_ledger'].map(async t=>[t,(await db.pool.query('SELECT * FROM '+t)).rows])));
  const before=await snapshot();const old=(await db.pool.query('SELECT * FROM api_requests WHERE id=$1',[request])).rows[0];
  const {migrate}=await import('../dist/database/migrate.js');await migrate(db.pool);await migrate(db.pool);
  assert.deepEqual(await snapshot(),before);const {billing_status,...rest}=(await db.pool.query('SELECT * FROM api_requests WHERE id=$1',[request])).rows[0];
  assert.equal(billing_status,'LEGACY_UNBILLED');assert.deepEqual(rest,old);
  assert.equal((await db.pool.query('SELECT count(*) FROM request_billing')).rows[0].count,'0');
  assert.equal((await db.pool.query('SELECT public.billing_recover(100) AS n')).rows[0].n,0);
  assert.deepEqual(await snapshot(),before);
 } finally {await db.close();}
});
