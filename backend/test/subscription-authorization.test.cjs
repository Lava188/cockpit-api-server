const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,createHash}=require('node:crypto');
const {readFile,readdir}=require('node:fs/promises');
const {database,provision}=require('./helpers.cjs');
const {migrateThrough,assertCurrentMigrationHistory}=require('./migration-checkpoint.cjs');

test('013 populated upgrade and real pending/revoked/legacy rejection under restricted roles',async t=>{
 Object.assign(process.env,{UPSTREAM_BASE_URL:'http://127.0.0.1:1/v1',UPSTREAM_API_KEY:'synthetic-candidate-upstream',
  ALLOWED_MODELS:'candidate-model',API_KEY_HASH_SECRET:'synthetic-candidate-hmac-at-least-32-characters'});
 const db=await database({migrateSchema:false});const pool=db.pool;
 const q=(s,args=[])=>pool.query(s,args),id=async(s,args)=>(await q(s,args)).rows[0].id;
 try {
  await q('CREATE TABLE schema_migrations(version text PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
  for(const file of (await readdir('migrations')).filter(f=>/^(00[1-9]|01[0-2])_/.test(f)).sort()){
   const sql=await readFile('migrations/'+file,'utf8');await q(sql);await q('INSERT INTO schema_migrations(version,checksum) VALUES($1,$2)',[file,createHash('sha256').update(sql).digest('hex')]);
  }
  const {ConfigService}=await import('@nestjs/config');const {ApiKeysRepository}=await import('../dist/api-keys/api-keys.module.js');
  const key=await provision({get:()=>new ApiKeysRepository({pool},new ConfigService(process.env))},pool);
  const actor=await id('SELECT grant_actor AS id FROM entitlements LIMIT 1');
  const category=await id("INSERT INTO categories(code,name) VALUES('CANDIDATE','Candidate') RETURNING id");
  const product=await id("SELECT subscription_create_product($1,'CANDIDATE','Candidate',NULL,'ACTIVE') AS id",[category]);
  const tier=await id("SELECT subscription_create_tier($1,'TIER','Tier',NULL,'{}') AS id",[product]);
  const plan=await id("SELECT subscription_create_plan($1,$2,'PLAN','Plan',3600) AS id",[product,tier]);
  const model=await id("INSERT INTO product_models(product_id,public_model_id,protocol) VALUES($1,'subscription-model','OPENAI_RESPONSES') RETURNING id",[product]);
  const version=await id("SELECT subscription_publish_plan($1,$2,3600,100,'XTR',$3) AS id",[plan,tier,[model]]);
  const grant=ref=>id("SELECT subscription_grant_pending($1,$2,$3,'Synthetic candidate',$4) AS id",[key.clientId,version,ref,actor]);
  const pending=await grant('pending'),revoked=await grant('revoked');
  await q('SELECT catalog_revoke($1,$2,$3,$4)',[key.clientId,revoked,'Synthetic revoke',actor]);
  const tables=['clients','api_keys','products','product_models','plans','plan_versions','plan_version_models','entitlements','credit_ledger','credit_reservations','api_requests','request_billing','billing_evidence','billing_resolutions','admin_audit_logs','schema_migrations'];
  const snapshot=async()=>Object.fromEntries(await Promise.all(tables.map(async name=>[name,(await q('SELECT to_jsonb(t) AS row FROM '+name+' t ORDER BY to_jsonb(t)::text')).rows])));
  const before=await snapshot();
  await migrateThrough(t,pool,13);
  const at013=await snapshot();
  for(const name of tables.filter(n=>n!=='schema_migrations'))assert.deepEqual(at013[name],before[name],name);
  assert.equal(at013.schema_migrations.length,13);
  assert.deepEqual(at013.schema_migrations.slice(0,12),before.schema_migrations);
  await migrateThrough(t,pool,13);
  assert.deepEqual(await snapshot(),at013);
  const {migrate}=await import('../dist/database/migrate.js');await migrate(pool);
  const after=await snapshot();
  for(const name of tables.filter(n=>n!=='schema_migrations')) {
    const expected=name==='plan_versions'
      ? before[name].map(({row})=>({row:{...row,model_access_policy:'EXPLICIT_MODEL_RIGHTS'}})) : before[name];
    assert.deepEqual(after[name],expected,name);
  }
  assertCurrentMigrationHistory(after.schema_migrations.map(entry=>entry.row),at013.schema_migrations.map(entry=>entry.row));
  await migrate(pool);
  assert.deepEqual(await snapshot(),after);
  await q('CREATE ROLE gateway_runtime LOGIN NOINHERIT; CREATE ROLE source_admin LOGIN NOINHERIT; CREATE ROLE candidate_public NOLOGIN');
  for(let i=0;i<2;i++)for(const script of ['least-privilege.sql','source-admin-privileges.sql'])await q(await readFile('deploy/'+script,'utf8'));
  const client=await pool.connect();
  try {
   await client.query('SET ROLE gateway_runtime');
   const {SubscriptionAuthorization}=await import('../dist/catalog/subscription-authorization.js');
   const auth=new SubscriptionAuthorization(client);
   await t.test('actual PostgreSQL candidates are empty for pending, revoked and legacy packages',async()=>{
    for(const requested of ['subscription-model','candidate-model'])assert.deepEqual(await auth.candidates({clientId:key.clientId,apiKeyId:key.id},requested),{executionAuthorized:false,candidates:[]});
    for(const identity of [{clientId:randomUUID(),apiKeyId:key.id},{clientId:key.clientId,apiKeyId:randomUUID()}])assert.equal((await auth.candidates(identity,'subscription-model')).candidates.length,0);
    await assert.rejects(auth.candidates({clientId:'body-customer',apiKeyId:key.id},'subscription-model'));
    await assert.rejects(client.query('SELECT * FROM entitlements'),{code:'42501'});
    await assert.rejects(client.query('SELECT credential FROM sources'),{code:'42501'});
   });
   await client.query('RESET ROLE');
   await t.test('activation, identity rewrite and cross-Customer preference stay forbidden',async()=>{
    await assert.rejects(q("UPDATE entitlements SET status='ACTIVE',starts_at=now(),activated_at=now(),expires_at=now()+interval '1 hour' WHERE id=$1",[pending]));
    await assert.rejects(q('UPDATE entitlements SET plan_version_id=$2 WHERE id=$1',[pending,randomUUID()]));
    const other=await id("INSERT INTO clients(id,name) VALUES($1,'Other candidate customer') RETURNING id",[randomUUID()]);
    await assert.rejects(q('UPDATE api_keys SET client_id=$2,preferred_entitlement_id=$3 WHERE id=$1',[key.id,other,pending]),{code:'23503'});
    assert.equal((await q('SELECT status FROM entitlements WHERE id=$1',[pending])).rows[0].status,'PENDING_ACTIVATION');
   });
   await t.test('candidate ACL, trusted ownership and stale startup fail closed',async()=>{
    const {validateGatewayPrivileges,validateAdminPrivileges}=await import('../dist/admin/privileges.js');
    await client.query('SET ROLE gateway_runtime');await validateGatewayPrivileges(client);await client.query('RESET ROLE');
    await client.query('SET ROLE source_admin');await validateAdminPrivileges(client);
    await assert.rejects(client.query('SELECT * FROM subscription_candidates(NULL,NULL,NULL)'),{code:'42501'});await client.query('RESET ROLE');
    await q("UPDATE schema_migrations SET version='withheld' WHERE version='013_subscription_gateway_foundation.sql'");
    await client.query('SET ROLE gateway_runtime');
    try {
     await assert.rejects(validateGatewayPrivileges(client),{message:'Application privilege validation requires migrations 011 through 031'});
    } finally {
     await client.query('RESET ROLE');
     await q("UPDATE schema_migrations SET version='013_subscription_gateway_foundation.sql' WHERE version='withheld'");
    }
    await q('GRANT EXECUTE ON FUNCTION subscription_candidates(uuid,uuid,text) TO PUBLIC');
    await client.query('SET ROLE gateway_runtime');
    try {await assert.rejects(validateGatewayPrivileges(client),/function privileges/);}
    finally {
     await client.query('RESET ROLE');
     await q('REVOKE EXECUTE ON FUNCTION subscription_candidates(uuid,uuid,text) FROM PUBLIC');
    }
    await client.query('SET ROLE gateway_runtime');await validateGatewayPrivileges(client);await client.query('RESET ROLE');
   });
  } finally {await client.query('RESET ROLE');client.release();}
 } finally {await db.close();}
});

// Execute the actual candidate SELECT over isolated in-memory SQL recordsets.
// No ACTIVE row is inserted and no constraint/trigger is modified.
test('future positive rules over synthetic relational fixtures, not live admission',async t=>{
 const db=await database();
 try {
  const migration=await readFile('migrations/013_subscription_gateway_foundation.sql','utf8');
  let query=migration.split('AS $$')[2].split('$$;')[0]
   .replace(/\bcustomer\b/g,'$1::uuid').replace(/\bkey_id\b/g,'$2::uuid').replace(/\brequested_model\b/g,'$3::text');
  const schema={
   api_keys:'id uuid,client_id uuid,active boolean,revoked_at timestamptz,expires_at timestamptz,policy_type text,auto_switch boolean,preferred_entitlement_id uuid',
   clients:'id uuid,active boolean',
   entitlements:'id uuid,client_id uuid,plan_version_id uuid,commercial_kind text,status text,activated_at timestamptz,starts_at timestamptz,expires_at timestamptz,revoked_at timestamptz,created_at timestamptz',
   plan_versions:'id uuid,commercial_kind text,publication_status text,product_id uuid,service_tier_id uuid',
   plan_version_models:'plan_version_id uuid,product_id uuid,commercial_kind text,product_model_id uuid',
   product_models:'id uuid,product_id uuid,status text,protocol text,public_model_id text',products:'id uuid,status text'
  };
  let n=3;const ctes=Object.entries(schema).map(([name,columns])=>{
   query=query.replaceAll('public.'+name,'fixture_'+name);return 'fixture_'+name+' AS (SELECT * FROM jsonb_to_recordset($'+(++n)+'::jsonb) AS r('+columns+'))';
  });
  query='WITH '+ctes.join(',')+','+query.trim().replace(/^WITH /,'');
  const [customer,key,version,product,tier,model,e1,e2,e3]=Array.from({length:9},()=>randomUUID());
  const now=Date.now(),date=offset=>new Date(now+offset).toISOString();
  const base={
   clients:[{id:customer,active:true}],api_keys:[{id:key,client_id:customer,active:true,policy_type:'UNIVERSAL',auto_switch:true,preferred_entitlement_id:e2}],
   entitlements:[e1,e2,e3].map((id,i)=>({id,client_id:customer,plan_version_id:version,commercial_kind:'SUBSCRIPTION',status:'ACTIVE',activated_at:date(-10000),starts_at:date(-10000),expires_at:date(60000+i*1000),created_at:date(-20000)})),
   plan_versions:[{id:version,commercial_kind:'SUBSCRIPTION',publication_status:'RETIRED',product_id:product,service_tier_id:tier}],
   plan_version_models:[{plan_version_id:version,product_id:product,commercial_kind:'SUBSCRIPTION',product_model_id:model}],
   product_models:[{id:model,product_id:product,status:'ACTIVE',protocol:'OPENAI_RESPONSES',public_model_id:'fixture-model'}],products:[{id:product,status:'ACTIVE'}]
  };
  const run=async mutate=>{const f=structuredClone(base);mutate?.(f);return (await db.pool.query(query,[customer,key,'fixture-model',...Object.keys(schema).map(k=>JSON.stringify(f[k]))])).rows;};
  await t.test('retired purchased version and preferred then expiry order are preserved',async()=>{
   assert.deepEqual((await run()).map(r=>r.entitlement_id),[e2,e1,e3]);
   const sorted=[e1,e2,e3].sort();
   assert.deepEqual((await run(f=>{f.api_keys[0].preferred_entitlement_id=null;f.entitlements.forEach(e=>e.expires_at=date(60000));})).map(r=>r.entitlement_id),sorted);
   assert.deepEqual((await run(f=>{f.api_keys[0].preferred_entitlement_id=null;f.entitlements.forEach(e=>e.expires_at=date(60000));f.entitlements.find(e=>e.id===e3).created_at=date(-30000);})).map(r=>r.entitlement_id),[e3,...[e1,e2].sort()]);
  });
  for(const kind of ['RESTRICTED','UNIVERSAL'])await t.test(kind+' locked policy never falls back',async()=>{
   assert.deepEqual((await run(f=>{f.api_keys[0].policy_type=kind;f.api_keys[0].auto_switch=false;})).map(r=>r.entitlement_id),[e2]);
   assert.equal((await run(f=>{f.api_keys[0].policy_type=kind;f.api_keys[0].auto_switch=false;f.entitlements[1].status='REVOKED';})).length,0);
  });
  const invalid={
   'disabled Customer':f=>f.clients[0].active=false,'wrong Customer':f=>f.clients[0].id=randomUUID(),
   'wrong Key owner':f=>f.api_keys[0].client_id=randomUUID(),'inactive Key':f=>f.api_keys[0].active=false,
   'revoked Key':f=>f.api_keys[0].revoked_at=date(-1),'expired Key':f=>f.api_keys[0].expires_at=date(-1),
   'inconsistent policy':f=>{f.api_keys[0].policy_type='RESTRICTED';f.api_keys[0].auto_switch=true;},
   'cross-Customer preference':f=>f.api_keys[0].preferred_entitlement_id=randomUUID(),
   'missing immutable right':f=>f.plan_version_models=[],
   'wrong immutable version':f=>f.entitlements.forEach(e=>e.plan_version_id=randomUUID()),
   'not yet valid':f=>f.entitlements.forEach(e=>{e.starts_at=date(30000);e.activated_at=e.starts_at;}),
   'expired entitlement':f=>f.entitlements.forEach(e=>e.expires_at=date(-1)),
   'unactivated':f=>f.entitlements.forEach(e=>e.activated_at=null),
   'cross-Customer entitlement':f=>f.entitlements.forEach(e=>e.client_id=randomUUID()),
   'pending':f=>f.entitlements.forEach(e=>e.status='PENDING_ACTIVATION'),
   'revoked':f=>f.entitlements.forEach(e=>e.revoked_at=date(-1)),
   'legacy':f=>f.entitlements.forEach(e=>e.commercial_kind='LEGACY_CREDIT'),
   'disabled requested model':f=>f.product_models[0].status='DISABLED','disabled Product':f=>f.products[0].status='DISABLED'
  };
  for(const [label,mutate] of Object.entries(invalid))await t.test('rejects '+label,async()=>assert.equal((await run(mutate)).length,0));
  await t.test('another unavailable right does not invalidate the requested available model',async()=>{
   const other=randomUUID();assert.equal((await run(f=>{f.product_models.push({...f.product_models[0],id:other,public_model_id:'disabled-other',status:'DISABLED'});f.plan_version_models.push({...f.plan_version_models[0],product_model_id:other});})).length,3);
  });
 }finally{await db.close();}
});
