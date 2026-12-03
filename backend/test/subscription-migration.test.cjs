const assert=require('node:assert/strict');
const {test}=require('node:test');
const {createHash,randomUUID}=require('node:crypto');
const {readFile,readdir}=require('node:fs/promises');
const {database,provision}=require('./helpers.cjs');
const {migrateThrough,assertCurrentMigrationHistory}=require('./migration-checkpoint.cjs');

test('011 preserves populated 010 commercial and financial history with no automatic conversion',async()=>{
  Object.assign(process.env,{
    UPSTREAM_BASE_URL:'http://127.0.0.1:1/v1',UPSTREAM_API_KEY:'synthetic-subscription-upgrade',
    API_KEY_HASH_SECRET:'synthetic-upgrade-hmac-of-sufficient-length',ALLOWED_MODELS:'historical-upgrade-model'
  });
  const db=await database({migrateSchema:false});
  const {pool}=db;
  const sql=(query,args)=>pool.query(query,args);
  try {
    await sql('CREATE TABLE schema_migrations(version text PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
    const prior=(await readdir('migrations')).filter(name=>/^(00[1-9]|010)_/.test(name)).sort();
    assert.equal(prior.length,10);
    for(const name of prior) {
      const data=await readFile('migrations/'+name,'utf8');
      await sql(data);
      await sql('INSERT INTO schema_migrations(version,checksum) VALUES($1,$2)',[name,createHash('sha256').update(data).digest('hex')]);
    }

    const {ConfigService}=await import('@nestjs/config');
    const {ApiKeysRepository}=await import('../dist/api-keys/api-keys.module.js');
    const fixture={get:()=>new ApiKeysRepository({pool},new ConfigService(process.env))};
    const key=await provision(fixture,pool,'Historical 010 customer');
    const legacy=(await sql(`SELECT a.id AS assignment,a.source_id,e.id AS ent,e.grant_actor,r.*
      FROM source_assignments a JOIN entitlements e ON e.client_id=a.client_id
      JOIN plan_version_models r ON r.plan_version_id=e.plan_version_id WHERE a.client_id=$1`,[key.clientId])).rows[0];
    await sql("UPDATE api_keys SET policy_type='RESTRICTED',auto_switch=false,preferred_entitlement_id=$2 WHERE id=$1",[key.id,legacy.ent]);

    const admit=async timeout=>(await sql('SELECT * FROM public.billing_admit($1,$2,$3,$4,$5,$6,$7,$8,50,16,1000,$9,$10,$11)',[
      randomUUID(),key.clientId,key.id,legacy.ent,legacy.product_model_id,legacy.tariff_id,
      legacy.source_id,legacy.assignment,randomUUID(),timeout,[process.env.UPSTREAM_BASE_URL]
    ])).rows[0];
    const settled=await admit(10000);
    await sql('SELECT public.billing_claim($1,$2)',[settled.request_id,settled.execution_id]);
    await sql("SELECT public.billing_observe($1,$2,'JSON',3,2,'synthetic evidence')",[settled.request_id,settled.execution_id]);
    await sql("SELECT public.billing_finish($1,'completed',200,1,NULL)",[settled.request_id]);
    const held=await admit(10000);
    await sql('SELECT public.billing_claim($1,$2)',[held.request_id,held.execution_id]);
    await sql("SELECT public.billing_finish($1,'incomplete',200,1,NULL)",[held.request_id]);
    const waived=await admit(500);
    await sql('SELECT public.billing_claim($1,$2)',[waived.request_id,waived.execution_id]);
    await sql("SELECT public.billing_finish($1,'incomplete',200,1,NULL)",[waived.request_id]);
    await sql('SELECT pg_sleep(greatest(0,extract(epoch FROM (execution_deadline-clock_timestamp())))) FROM request_billing WHERE request_id=$1',[waived.request_id]);
    await sql("SELECT public.billing_resolve($1,$2,'upgrade-waiver','WAIVE_UNRESOLVED_CHARGE','Synthetic historic decision','verified',NULL,NULL,NULL)",
      [waived.request_id,legacy.grant_actor]);

    const order={
      api_keys:'id',products:'id',plans:'id',plan_versions:'id',plan_version_models:'plan_version_id,product_model_id',
      entitlements:'id',credit_ledger:'entitlement_id,entry_no',credit_reservations:'id',billing_evidence:'id',
      billing_resolutions:'request_id',api_requests:'id',request_billing:'request_id',admin_audit_logs:'id',
      source_assignments:'id',sources:'id',clients:'id',model_tariffs:'id'
    };
    const before={};
    for(const [table,sort] of Object.entries(order)) before[table]=(await sql('SELECT * FROM public.'+table+' ORDER BY '+sort)).rows;
    assert.ok(Object.values(before).every(rows=>rows.length>0));
    assert.equal(before.api_requests.find(row=>row.id===settled.request_id).billing_status,'SETTLED');
    assert.equal(before.api_requests.find(row=>row.id===held.request_id).billing_status,'RECONCILIATION_REQUIRED');
    assert.equal(before.credit_reservations.find(row=>row.request_reference===held.request_id).status,'HELD');
    const originalMigrations=(await sql('SELECT * FROM schema_migrations ORDER BY version')).rows;

    const {migrate}=await import('../dist/database/migrate.js');
    await migrate(pool);
    const appliedOnce=(await sql('SELECT * FROM schema_migrations ORDER BY version')).rows;
    await migrate(pool);
    assert.deepEqual((await sql('SELECT * FROM schema_migrations ORDER BY version')).rows,appliedOnce);
    assert.deepEqual(appliedOnce.slice(0,10),originalMigrations);
    const newMigration='011_subscription_catalog.sql';
    assert.equal(appliedOnce[10].version,newMigration);
    assert.equal(appliedOnce[10].checksum,createHash('sha256').update(await readFile('migrations/'+newMigration,'utf8')).digest('hex'));
    for(const [table,sort] of Object.entries(order)) {
      const columns=Object.keys(before[table][0]).join(',');
      assert.deepEqual((await sql('SELECT '+columns+' FROM public.'+table+' ORDER BY '+sort)).rows,before[table],table);
    }
    for(const table of ['plans','plan_versions','plan_version_models','entitlements']) {
      assert.deepEqual((await sql('SELECT DISTINCT commercial_kind FROM '+table)).rows,[{commercial_kind:'LEGACY_CREDIT'}]);
    }
    assert.equal((await sql('SELECT preferred_entitlement_id FROM api_keys WHERE id=$1',[key.id])).rows[0].preferred_entitlement_id,legacy.ent);
    assert.equal((await sql('SELECT count(*)::int AS n FROM products WHERE category_id IS NOT NULL')).rows[0].n,0);
    assert.equal((await sql('SELECT count(*)::int AS n FROM categories')).rows[0].n,0);
    assert.equal((await sql('SELECT count(*)::int AS n FROM service_tiers')).rows[0].n,0);
  } finally { await db.close(); }
});

test('012 upgrades populated 011 without changing purchased history or migration records',async t=>{
  const db=await database({migrateSchema:false});
  const {pool}=db;
  const sql=(query,args)=>pool.query(query,args);
  const id=async(query,args)=>(await sql(query,args)).rows[0].id;
  try {
    await sql('CREATE TABLE schema_migrations(version text PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
    const files=(await readdir('migrations')).filter(name=>/^(00[1-9]|01[01])_/.test(name)).sort();
    assert.equal(files.length,11);
    for(const name of files) {
      const data=await readFile('migrations/'+name,'utf8');
      await sql(data);
      await sql('INSERT INTO schema_migrations(version,checksum) VALUES($1,$2)',[name,createHash('sha256').update(data).digest('hex')]);
    }
    const customer=await id("INSERT INTO clients(id,name) VALUES($1,'Synthetic 011 customer') RETURNING id",[randomUUID()]);
    const actor=await id("INSERT INTO admin_users(id,login,password_hash,display_name) VALUES($1,'upgrade@example.test','unusable-synthetic-hash','Upgrade fixture') RETURNING id",[randomUUID()]);
    const category=await id("INSERT INTO categories(code,name) VALUES('UPGRADE_CATEGORY','Upgrade category') RETURNING id");
    const product=await id("SELECT public.subscription_create_product($1,'UPGRADE_PRODUCT','Upgrade product',NULL,'ACTIVE') AS id",[category]);
    const tier=await id("SELECT public.subscription_create_tier($1,'UPGRADE_TIER','Upgrade tier',NULL,'{}') AS id",[product]);
    const plan=await id("SELECT public.subscription_create_plan($1,$2,'UPGRADE_PLAN','Upgrade plan',86400) AS id",[product,tier]);
    const model=await id("INSERT INTO product_models(product_id,public_model_id,protocol) VALUES($1,'upgrade-model','OPENAI_RESPONSES') RETURNING id",[product]);
    const version=await id("SELECT public.subscription_publish_plan($1,$2,86400,100,'XTR',$3) AS id",[plan,tier,[model]]);
    const grant=reference=>id('SELECT public.subscription_grant_pending($1,$2,$3,$4,$5) AS id',
      [customer,version,reference,'Synthetic upgrade grant',actor]);
    const purchased=await grant('before-012');
    await sql("UPDATE product_models SET status='DISABLED' WHERE id=$1",[model]);
    const snapshot=async()=>Promise.all([
      'SELECT * FROM plan_versions ORDER BY id',
      'SELECT * FROM plan_version_models ORDER BY plan_version_id,product_model_id',
      'SELECT * FROM product_models ORDER BY id',
      'SELECT * FROM entitlements ORDER BY id',
      'SELECT * FROM admin_audit_logs ORDER BY id'
    ].map(async query=>(await sql(query)).rows));
    const history=await snapshot();
    assert.ok(history.every(rows=>rows.length===1));
    const originalMigrations=(await sql('SELECT * FROM schema_migrations ORDER BY version')).rows;

    const {migrate}=await import('../dist/database/migrate.js');
    await migrateThrough(t,pool,12);
    const at012=(await sql('SELECT * FROM schema_migrations ORDER BY version')).rows;
    assert.equal(at012.length,12);
    assert.deepEqual(at012.slice(0,11),originalMigrations);
    const latest='012_subscription_commercial_eligibility.sql';
    assert.equal(at012[11].version,latest);
    assert.equal(at012[11].checksum,createHash('sha256').update(await readFile('migrations/'+latest)).digest('hex'));
    await migrateThrough(t,pool,12);
    assert.deepEqual((await sql('SELECT * FROM schema_migrations ORDER BY version')).rows,at012);
    assert.equal(await grant('before-012'),purchased);
    await assert.rejects(grant('after-012-disabled'),{code:'23514'});
    assert.deepEqual(await snapshot(),history);

    await migrate(pool);
    const after=(await sql('SELECT * FROM schema_migrations ORDER BY version')).rows;
    assertCurrentMigrationHistory(after,at012);
    await migrate(pool);
    assert.deepEqual((await sql('SELECT * FROM schema_migrations ORDER BY version')).rows,after);
    assert.equal(await grant('before-012'),purchased);
    await assert.rejects(grant('after-012-disabled'),{code:'23514'});
    const finalSnapshot=await snapshot();
    assert.deepEqual(finalSnapshot,[history[0].map(row=>({...row,model_access_policy:'EXPLICIT_MODEL_RIGHTS'})),...history.slice(1)]);
    await sql("UPDATE product_models SET status='ACTIVE' WHERE id=$1",[model]);
    assert.notEqual(await grant('after-012-active'),purchased);
  } finally { await db.close(); }
});


test('028 preserves 027 purchased rights, rejects empty explicit rights and grants only policy reads',async t=>{
  const db=await database({migrateSchema:false});
  t.after(()=>db.close());
  const sql=(query,args)=>db.pool.query(query,args);
  const id=async(query,args)=>(await sql(query,args)).rows[0].id;
  await migrateThrough(t,db.pool,27);
  const category=await id("INSERT INTO categories(code,name) VALUES('NATIVE_UPGRADE','Upgrade') RETURNING id");
  const product=await id("SELECT public.subscription_create_product($1,'NATIVE_UPGRADE','Upgrade',NULL,'ACTIVE') AS id",[category]);
  const tier=await id("SELECT public.subscription_create_tier($1,'STANDARD','Standard',NULL,'{}') AS id",[product]);
  const plan=await id("SELECT public.subscription_create_plan($1,$2,'PLAN','Plan',86400) AS id",[product,tier]);
  const model=await id("INSERT INTO product_models(product_id,public_model_id,protocol) VALUES($1,'migration-explicit','OPENAI_RESPONSES') RETURNING id",[product]);
  const publish=rights=>id("SELECT public.subscription_publish_plan($1,$2,86400,9007199254740993,'XTR',$3) AS id",[plan,tier,rights]);
  const old=await publish([model]);
  const customer=await id("INSERT INTO clients(id,name) VALUES(gen_random_uuid(),'Migration Customer') RETURNING id");
  const actor=await id("INSERT INTO admin_users(id,login,password_hash,display_name) VALUES(gen_random_uuid(),'migration028@example.test','unused','Owner') RETURNING id");
  const entitlement=await id("SELECT public.subscription_grant_pending($1,$2,'migration-028','Purchased explicit terms',$3) AS id",[customer,old,actor]);
  const purchased=async ()=>(await sql("SELECT * FROM entitlements WHERE id=$1",[entitlement])).rows[0];
  const priorPurchase=await purchased();
  const priorMigrations=(await sql('SELECT * FROM schema_migrations ORDER BY version')).rows;
  await sql('CREATE ROLE source_admin NOINHERIT; CREATE ROLE gateway_runtime NOINHERIT');
  const {migrate}=await import('../dist/database/migrate.js');
  await migrate(db.pool);
  await migrate(db.pool);
  assertCurrentMigrationHistory((await sql('SELECT * FROM schema_migrations ORDER BY version')).rows,priorMigrations);
  const roles=(await sql(`SELECT
    has_column_privilege('source_admin','public.plan_versions','model_access_policy','SELECT') AS admin_read,
    has_column_privilege('source_admin','public.plan_versions','model_access_policy','UPDATE') AS admin_write,
    has_column_privilege('gateway_runtime','public.plan_versions','model_access_policy','SELECT') AS gateway_read`)).rows[0];
  assert.deepEqual(roles,{admin_read:true,admin_write:false,gateway_read:false});
  await assert.rejects(publish([]),{code:'22023'});
  const native=await publish(null);
  const versions=(await sql(`SELECT id,model_access_policy,publication_status,price_amount,duration_seconds,
    (SELECT count(*)::int FROM plan_version_models WHERE plan_version_id=v.id) AS rights
    FROM plan_versions v WHERE plan_id=$1 ORDER BY version`,[plan])).rows;
  assert.deepEqual(versions,[
    {id:old,model_access_policy:'EXPLICIT_MODEL_RIGHTS',publication_status:'RETIRED',price_amount:'9007199254740993',duration_seconds:86400,rights:1},
    {id:native,model_access_policy:'INHERIT_SOURCE',publication_status:'PUBLISHED',price_amount:'9007199254740993',duration_seconds:86400,rights:0},
  ]);
  assert.deepEqual(await purchased(),priorPurchase);
  await assert.rejects(sql("UPDATE plan_versions SET model_access_policy='INHERIT_SOURCE' WHERE id=$1",[old]),{code:'23514'});
  await assert.rejects(sql("UPDATE plan_versions SET model_access_policy='EXPLICIT_MODEL_RIGHTS' WHERE id=$1",[native]),{code:'23514'});
});
