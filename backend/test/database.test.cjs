const {test}=require('node:test');
const assert=require('node:assert/strict');
const {database}=require('./helpers.cjs');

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
