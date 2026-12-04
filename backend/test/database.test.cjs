const {test}=require('node:test');
const assert=require('node:assert/strict');
const {database}=require('./helpers.cjs');

test('Task 2.6 upgrades populated migration 035 Catalog without rewriting terms',async t=>{
  const db=await database({migrateSchema:false});
  t.after(()=>db.close());
  const {migrate}=await import('../dist/database/migrate.js');
  const {createHash}=require('node:crypto');
  const {readdir,readFile}=require('node:fs/promises');
  const {pool}=db;
  await pool.query('CREATE TABLE schema_migrations(version text PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
  const files=(await readdir('migrations')).filter(file=>/^[0-9]{3}_.*\.sql$/.test(file)).sort();
  for(const file of files.filter(file=>file.slice(0,3)<='035')) {
    const sql=await readFile('migrations/'+file,'utf8');
    await pool.query(sql);
    await pool.query('INSERT INTO schema_migrations(version,checksum) VALUES($1,$2)',
      [file,createHash('sha256').update(sql).digest('hex')]);
  }
  const row=async (sql,args)=> (await pool.query(sql,args)).rows[0];
  const category=await row("INSERT INTO categories(code,name) VALUES('OLD_CATEGORY','Original category') RETURNING *");
  const product=await row("SELECT subscription_create_product($1,'OLD_PRODUCT','Original product',NULL,'ACTIVE') AS id",[category.id]);
  const tier=await row("SELECT subscription_create_tier($1,'OLD_TIER','Original tier',NULL,'{}') AS id",[product.id]);
  const plan=await row("SELECT subscription_create_plan($1,$2,'OLD_PLAN','Original package',300) AS id",[product.id,tier.id]);
  const model=await row("INSERT INTO product_models(product_id,public_model_id,protocol) VALUES($1,'historic-model','OPENAI_RESPONSES') RETURNING id",[product.id]);
  const version=await row("SELECT subscription_publish_plan($1,$2,300,100,'XTR',ARRAY[$3::uuid]) AS id",[plan.id,tier.id,model.id]);
  const evidence=async()=>Promise.all([
    row('SELECT * FROM categories WHERE id=$1',[category.id]),
    row('SELECT * FROM products WHERE id=$1',[product.id]),
    row('SELECT * FROM service_tiers WHERE id=$1',[tier.id]),
    row('SELECT * FROM plans WHERE id=$1',[plan.id]),
    row('SELECT * FROM plan_versions WHERE id=$1',[version.id]),
    row('SELECT * FROM plan_version_models WHERE plan_version_id=$1',[version.id]),
  ]);
  const before=await evidence();
  await migrate(pool);
  await migrate(pool);
  assert.deepEqual(await evidence(),before);
  assert.equal(before[4].tier_snapshot.code,'OLD_TIER');
  assert.equal(before[5].product_model_id,model.id);
  assert.equal((await row("INSERT INTO categories(name) VALUES('Code-free category') RETURNING code")).code,null);
  await assert.rejects(pool.query("INSERT INTO products(category_id,name) VALUES(gen_random_uuid(),'Missing category')"),
    error=>error.code==='23503');
});

test('environment discovery preserves root checkout files and standalone release paths',async t=>{
  const {environmentDirectory,environmentFile}=await import('../dist/environment.js');
  const {mkdtemp,mkdir,rm}=require('node:fs/promises');
  const {join,resolve}=require('node:path');
  const {tmpdir}=require('node:os');
  const fixture=await mkdtemp(join(tmpdir(),'shop-tns-paths-'));
  t.after(()=>rm(fixture,{recursive:true,force:true}));
  await mkdir(join(fixture,'.git'));
  await mkdir(join(fixture,'backend'));
  assert.equal(environmentDirectory(join(fixture,'backend')),fixture);
  assert.equal(environmentDirectory(join(fixture,'release')),join(fixture,'release'));
  assert.equal(environmentFile(),resolve(__dirname,'../../.env'));
  assert.equal(environmentFile('.env.admin'),resolve(__dirname,'../../.env.admin'));
});

test('Neon connections enforce verified TLS and select direct migrations',async()=>{
  const {databaseOptions,migrationOptions}=await import('../dist/database/connection.js');
  const {Client}=require('pg');
  const runtime='postgresql://user:private-password@ep-example-pooler.region.aws.neon.tech/db?sslmode=require&channel_binding=require';
  const direct=runtime.replace('-pooler','');
  const options=databaseOptions(runtime);
  const client=new Client(options);
  assert.equal(new URL(options.connectionString).searchParams.get('sslmode'),'verify-full');
  assert.notEqual(client.connectionParameters.ssl,false);
  assert.notEqual(client.connectionParameters.ssl.rejectUnauthorized,false);
  assert.equal(client.connectionParameters.ssl.checkServerIdentity,undefined);
  assert.equal(options.enableChannelBinding,true);
  assert.equal(new URL(migrationOptions({DATABASE_URL:runtime,DATABASE_DIRECT_URL:direct}).connectionString).hostname,'ep-example.region.aws.neon.tech');
  assert.throws(()=>migrationOptions({DATABASE_URL:runtime}),/DATABASE_DIRECT_URL/);
  assert.throws(()=>migrationOptions({DATABASE_URL:runtime,DATABASE_DIRECT_URL:runtime}),/unpooled/);
  for(const query of ['sslmode=disable','sslmode=no-verify','sslmode=verify-ca','ssl=false','sslmode=require&uselibpqcompat=true','host=another.example','sslrootcert=private-password']){
    assert.throws(()=>databaseOptions(runtime.split('?')[0]+'?'+query),e=>!e.message.includes('private-password'));
  }
  const local='postgresql://user:password@127.0.0.1/db';
  assert.equal(migrationOptions({DATABASE_URL:local}).connectionString,local);
});

test('migrations preserve existing data and refuse checksum or schema conflicts atomically',async()=>{
  const db=await database();
  const {migrate}=await import('../dist/database/migrate.js');
  const {Pool}=require('pg');
  try {
    await db.pool.query('CREATE TABLE unrelated_data (value text)');
    await db.pool.query("INSERT INTO unrelated_data VALUES ('keep me')");
    await db.pool.query("INSERT INTO clients(id,name) VALUES ('00000000-0000-4000-8000-000000000001','Existing client')");
    await Promise.all([migrate(db.pool),migrate(db.pool)]);
    assert.equal((await db.pool.query('SELECT name FROM clients')).rows[0].name,'Existing client');
    assert.equal((await db.pool.query('SELECT value FROM unrelated_data')).rows[0].value,'keep me');
    await db.pool.query("UPDATE schema_migrations SET checksum='modified'");
    await assert.rejects(migrate(db.pool),/checksum mismatch/);
    assert.equal((await db.pool.query('SELECT count(*) FROM clients')).rows[0].count,'1');
    await db.pool.query('CREATE SCHEMA legacy');
    await db.pool.query('CREATE TABLE legacy.clients (value text)');
    await db.pool.query("INSERT INTO legacy.clients VALUES ('preserve legacy data')");
    const legacy=new Pool({connectionString:db.url,options:'-c search_path=legacy'});
    try {
      await assert.rejects(migrate(legacy));
      assert.equal((await legacy.query('SELECT value FROM clients')).rows[0].value,'preserve legacy data');
      assert.equal((await legacy.query("SELECT to_regclass('legacy.schema_migrations') AS ledger")).rows[0].ledger,null);
      assert.equal((await legacy.query("SELECT to_regclass('legacy.api_keys') AS keys")).rows[0].keys,null);
    } finally {await legacy.end();}
  } finally {await db.close();}
});

test('database initialization hides driver error details',async()=>{
  const {DatabaseService}=await import('../dist/database/database.module.js');
  const db=new DatabaseService({getOrThrow:()=> 'postgresql://user:private-password@127.0.0.1/db'});
  db.pool.query=async()=>{throw new Error('driver detail private-password');};
  try {await assert.rejects(db.onModuleInit(),e=>e.message==='Database initialization failed; check migrations and database access');}
  finally {await db.onModuleDestroy();}
});
