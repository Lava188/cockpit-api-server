const assert=require('node:assert/strict');
const {test}=require('node:test');
const {createServer}=require('node:http');
const {randomUUID,randomBytes}=require('node:crypto');
const {readFile,readdir}=require('node:fs/promises');
const {createHash}=require('node:crypto');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {Pool}=require('pg');
const {database,provision}=require('./helpers.cjs');
const {migrateThrough,assertCurrentMigrationHistory}=require('./migration-checkpoint.cjs');
const run=promisify(execFile);

const finance={
  entitlements:'id',credit_ledger:'entitlement_id,entry_no',credit_reservations:'id',
  api_requests:'id',request_billing:'request_id',billing_evidence:'id',billing_resolutions:'request_id',
  admin_audit_logs:'id',plan_versions:'id',plan_version_models:'plan_version_id,product_model_id',model_tariffs:'id',schema_migrations:'version'
};
async function snapshot(pool) {
  return Object.fromEntries(await Promise.all(Object.entries(finance).map(async ([table,order])=>[
    table,(await pool.query('SELECT * FROM public.'+table+' ORDER BY '+order)).rows
  ])));
}

test('populated 013 to 014 to 015 preserves all business rows and stored migration history',async t=>{
  let posts=0;
  const mock=createServer((req,res)=>{if(req.method==='POST')posts++;res.end('{}');});
  let app,db,runtime,admin;
  t.after(async()=>{
    try { await app?.close(); }
    finally {
      try { await Promise.all([runtime?.end(),admin?.end()]); }
      finally {
        try { await db?.close(); }
        finally { mock.closeAllConnections();await new Promise(resolve=>mock.close(resolve)); }
      }
    }
  });
  await new Promise(resolve=>mock.listen(0,'127.0.0.1',resolve));
  const upstream='http://127.0.0.1:'+mock.address().port+'/v1';
  Object.assign(process.env,{UPSTREAM_BASE_URL:upstream,UPSTREAM_API_KEY:'synthetic-maintenance-upstream',
    API_KEY_HASH_SECRET:'synthetic-maintenance-hmac-at-least-32-characters',ALLOWED_MODELS:'staging-mock',
    NODE_ENV:'test',RATE_LIMIT_RPM:'10',BILLING_RECOVERY_INTERVAL_MS:'1000'});
  db=await database({migrateSchema:false});
  await db.pool.query('CREATE TABLE schema_migrations(version text PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
  const oldFiles=(await readdir('migrations')).filter(f=>/^(00[1-9]|01[0-3])_/.test(f)).sort();
  assert.equal(oldFiles.length,13);
  for(const file of oldFiles) {
    const bytes=await readFile('migrations/'+file);
    await db.pool.query(bytes.toString());
    await db.pool.query('INSERT INTO schema_migrations(version,checksum) VALUES($1,$2)',[file,createHash('sha256').update(bytes).digest('hex')]);
  }
  const {pool}=db;
  const sql=(query,args)=>pool.query(query,args);
  const {ConfigService}=await import('@nestjs/config');
  const {ApiKeysRepository}=await import('../dist/api-keys/api-keys.module.js');
  const keys=new ApiKeysRepository({pool},new ConfigService(process.env));
  const fixture={get:()=>keys};
  const {bootstrapAdmin}=await import('../dist/admin/auth.js');
  const login='maintenance@example.test',adminPassword='Synthetic-maintenance-admin';
  const actor=(await bootstrapAdmin(pool,login,adminPassword)).id;
  const a=await provision(fixture,pool,'Historical customer');
  const b=await provision(fixture,pool,'Other customer');
  const r=(await sql(`SELECT a.id AS assignment,s.id AS source,e.id AS ent,p.*
    FROM source_assignments a JOIN sources s ON s.id=a.source_id JOIN entitlements e ON e.client_id=a.client_id
    JOIN plan_version_models p ON p.plan_version_id=e.plan_version_id WHERE a.client_id=$1`,[a.clientId])).rows[0];
  const admit=async timeout=>(await sql('SELECT * FROM public.billing_admit($1,$2,$3,$4,$5,$6,$7,$8,50,16,1000,$9,$10,$11)',[
    randomUUID(),a.clientId,a.id,r.ent,r.product_model_id,r.tariff_id,r.source,r.assignment,randomUUID(),timeout,[upstream]
  ])).rows[0];
  const settled=await admit(10000);
  await sql('SELECT public.billing_claim($1,$2)',[settled.request_id,settled.execution_id]);
  await sql("SELECT public.billing_observe($1,$2,'JSON',3,2,'synthetic')",[settled.request_id,settled.execution_id]);
  await sql("SELECT public.billing_finish($1,'completed',200,1,NULL)",[settled.request_id]);
  const interrupted=await admit(10000);
  await sql('SELECT public.billing_claim($1,$2)',[interrupted.request_id,interrupted.execution_id]);
  await sql("SELECT public.billing_finish($1,'incomplete',200,1,NULL)",[interrupted.request_id]);
  const waived=await admit(500);
  await sql('SELECT public.billing_claim($1,$2)',[waived.request_id,waived.execution_id]);
  await sql("SELECT public.billing_finish($1,'incomplete',200,1,NULL)",[waived.request_id]);
  await sql('SELECT pg_sleep(greatest(0,extract(epoch FROM (execution_deadline-clock_timestamp())))) FROM request_billing WHERE request_id=$1',[waived.request_id]);
  await sql("SELECT public.billing_resolve($1,$2,'historical-fixture-waiver','WAIVE_UNRESOLVED_CHARGE','Synthetic prior decision','historical-fixture',NULL,NULL,NULL)",[waived.request_id,actor]);
  const expired=await admit(10);
  // Representative Subscription and Source history before 014, created by trusted owner.
  const id=async(q,args)=>(await sql(q,args)).rows[0].id;
  const category=await id("INSERT INTO categories(code,name) VALUES('UPGRADE_014','Upgrade') RETURNING id");
  const product=await id("SELECT subscription_create_product($1,'UPGRADE_014','Upgrade',NULL,'ACTIVE') AS id",[category]);
  const tier=await id("SELECT subscription_create_tier($1,'UPGRADE_014','Upgrade',NULL,'{}') AS id",[product]);
  const plan=await id("SELECT subscription_create_plan($1,$2,'UPGRADE_014','Upgrade',86400) AS id",[product,tier]);
  const model=await id("INSERT INTO product_models(product_id,public_model_id,protocol) VALUES($1,'upgrade-014','OPENAI_RESPONSES') RETURNING id",[product]);
  const publish=()=>id("SELECT subscription_publish_plan($1,$2,86400,100,'XTR',$3) AS id",[plan,tier,[model]]);
  const retired=await publish(),published=await publish();
  const pending=await id("SELECT subscription_grant_pending($1,$2,'pending-014','Synthetic history',$3) AS id",[a.clientId,published,actor]);
  const revoked=await id("SELECT subscription_grant_pending($1,$2,'revoked-014','Synthetic history',$3) AS id",[a.clientId,published,actor]);
  await sql("SELECT catalog_revoke($1,$2,'Synthetic history',$3)",[a.clientId,revoked,actor]);
  await sql("UPDATE api_keys SET preferred_entitlement_id=$2 WHERE id=$1",[a.id,pending]);
  const {historicalSource}=require('./historical-source-fixture.cjs');
  const ended=await historicalSource(pool,{raw:'synthetic-ended-upgrade-014',clientId:a.clientId});
  await sql("UPDATE source_assignments SET ended_at=clock_timestamp(),ended_by='historical-owner' WHERE id=$1",[ended.assignmentId]);
  const tables=(await sql("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows.map(r=>r.tablename);
  const snapshotAll=async()=>Object.fromEntries(await Promise.all(tables.map(async table=>[table,
    (await sql('SELECT to_jsonb(t) AS row FROM public.'+table+' t ORDER BY to_jsonb(t)::text')).rows])));
  const before=await snapshotAll();
  assert.ok(['billing_evidence','billing_resolutions','credit_ledger','credit_reservations','request_billing','api_requests','source_model_mappings','admin_audit_logs'].every(table=>before[table].length>0));
  // Install the accepted 013 role scripts on this actual populated old schema.
  await sql('CREATE ROLE gateway_runtime NOLOGIN NOINHERIT;CREATE ROLE source_admin NOLOGIN NOINHERIT');
  await sql(await readFile('test/fixtures/013-application-privileges.sql','utf8'));
  // Include stale PUBLIC column rights: migration must clear them as well as table grants.
  await sql('GRANT UPDATE(status) ON sources TO PUBLIC; GRANT INSERT(id) ON source_assignments TO PUBLIC');
  const migration14='014_legacy_fulfillment_deactivation.sql';
  const bytes=await readFile('migrations/'+migration14);
  await sql(bytes.toString());
  await sql('INSERT INTO schema_migrations(version,checksum) VALUES($1,$2)',[migration14,createHash('sha256').update(bytes).digest('hex')]);
  // Assert revocation before 015 or either deployment grants script can hide a 014 defect.
  await sql('CREATE ROLE upgrade_public NOLOGIN NOINHERIT');
  const restricted=await pool.connect();
  try {
    for(const role of ['source_admin','gateway_runtime','upgrade_public']) {
      await restricted.query('SET ROLE '+role);
      for(const statement of [
        'INSERT INTO sources(id) VALUES (NULL)',
        'UPDATE sources SET status=status WHERE false',
        'INSERT INTO source_assignments(id) VALUES (NULL)',
        'UPDATE source_assignments SET ended_at=ended_at WHERE false',
        'SELECT public.subscription_grant_pending(NULL,NULL,NULL,NULL,NULL)',
        'SELECT public.catalog_set_mapping(NULL,NULL,NULL,NULL,NULL,NULL)'
      ]) await assert.rejects(restricted.query(statement),{code:'42501'});
      await restricted.query('RESET ROLE');
    }
  } finally {restricted.release();}
  const at014=await snapshotAll();
  for(const table of tables.filter(t=>t!=='schema_migrations'))assert.deepEqual(at014[table],before[table],table);
  assert.deepEqual(at014.schema_migrations.filter(r=>r.row.version!==migration14),before.schema_migrations);
  const migration15='015_source_identity_compatibility.sql';
  const bytes15=await readFile('migrations/'+migration15);
  await sql(bytes15.toString());
  await sql('INSERT INTO schema_migrations(version,checksum) VALUES($1,$2)',[migration15,createHash('sha256').update(bytes15).digest('hex')]);
  const {migrate}=await import('../dist/database/migrate.js');
  await migrateThrough(t,pool,24);
  const at024=await snapshotAll();
  for(const table of tables.filter(t=>t!=='schema_migrations'))assert.deepEqual(at024[table],at014[table],table);
  assert.equal(at024.schema_migrations.length,24);
  assert.deepEqual(at024.schema_migrations.filter(r=>!/^(01[5-9]|02[0-4])_/.test(r.row.version)),at014.schema_migrations);
  await migrateThrough(t,pool,24);
  assert.deepEqual(await snapshotAll(),at024);
  await migrate(pool);
  const after=await snapshotAll();
  assertCurrentMigrationHistory(after.schema_migrations.map(entry=>entry.row),at024.schema_migrations.map(entry=>entry.row));
  for(const table of tables.filter(t=>t!=='schema_migrations')) {
    const expected=table==='plan_versions'
      ? at024[table].map(({row})=>({row:{...row,model_access_policy:'EXPLICIT_MODEL_RIGHTS'}})) : at024[table];
    assert.deepEqual(after[table],expected,table);
  }
  assert.equal(Number((await sql('SELECT count(*) FROM source_readiness WHERE legacy AND current_profile_id IS NULL')).rows[0].count),before.sources.length);
  for(const table of ['source_upstream_accounts','source_allowance_units','source_identity_bindings','source_capability_profiles',
    'source_profile_evidence','source_profile_reviews','source_provider_policies','source_adapter_policies'])
    assert.equal((await sql('SELECT 1 FROM '+table)).rowCount,0,table);
  await migrate(pool);assert.deepEqual(await snapshotAll(),after);
  for(const script of ['least-privilege.sql','source-admin-privileges.sql'])for(let i=0;i<2;i++)await sql(await readFile('deploy/'+script,'utf8'));
  const {validateAdminPrivileges,validateGatewayPrivileges}=await import('../dist/admin/privileges.js');
  const c=await pool.connect();
  try {
    for(const [role,validate] of [['gateway_runtime',validateGatewayPrivileges],['source_admin',validateAdminPrivileges]]) {
      await c.query('SET ROLE '+role);await validate(c);await c.query('RESET ROLE');
    }
  } finally {c.release();}
  assert.deepEqual(await snapshotAll(),after);
  assert.equal((await sql('SELECT publication_status FROM plan_versions WHERE id=$1',[retired])).rows[0].publication_status,'RETIRED');
});
