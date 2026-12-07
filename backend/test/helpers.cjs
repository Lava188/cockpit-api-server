const { mkdtemp, rm, mkdir, readFile } = require('node:fs/promises');
const { join } = require('node:path');
const { randomBytes } = require('node:crypto');
const net = require('node:net');
const {spawn} = require('node:child_process');
const run = (file,args)=>new Promise((resolve,reject)=>{
  const child=spawn(file,args,{windowsHide:true,stdio:'ignore'});
  child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(new Error(`Test PostgreSQL command exited ${code}`)));
});
async function database({ migrateSchema=true, provisionRuntime=true, smoke=false, name, isolatedEnvironment=false }={}) {
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const probe = net.createServer(); await new Promise(r=>probe.listen(0,'127.0.0.1',r));
  const port = probe.address().port; await new Promise(r=>probe.close(r));
  const root = join(__dirname,'../.test-data');
  await mkdir(root,{recursive:true});
  const directory = await mkdtemp(join(root,'gateway-pg-'));
  const password = randomBytes(24).toString('hex');
  const pg = new EmbeddedPostgres({ databaseDir:join(directory,'data'), user:'gateway_test', password, port, persistent:true, authMethod:'scram-sha-256', autoRehydrateSymlinks:true, initdbFlags:['--encoding=UTF8','--locale=C'], postgresFlags:['-h','127.0.0.1'], onLog:()=>{}, onError:()=>{} });
  // pg_ctl drops the Windows administrator token before starting PostgreSQL.
  const ctl = join(__dirname,'../node_modules/@embedded-postgres/windows-x64/native/bin/pg_ctl.exe');
  const start = process.platform==='win32' ? ()=>run(ctl,['start','-D',join(directory,'data'),'-l',join(directory,'postgres.log'),'-o',`-p ${port} -h 127.0.0.1`,'-w'],{windowsHide:true}) : ()=>pg.start();
  const stop = process.platform==='win32' ? ()=>run(ctl,['stop','-D',join(directory,'data'),'-m','fast','-w'],{windowsHide:true}) : ()=>pg.stop();
  // pg_ctl can report shutdown before Windows releases the last file handles.
  const clean=()=>rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});
  try { await pg.initialise(); await start(); } catch(error) { await clean(); throw error; }
  const initial = `postgresql://gateway_test:${password}@127.0.0.1:${port}/postgres`;
  const databaseName = smoke ? 'gateway_smoke_local' : name;
  if (databaseName && !/^[a-z][a-z0-9_]+$/.test(databaseName)) throw new Error('Invalid test database name');
  const url = databaseName ? initial.replace(/\/postgres$/, '/' + databaseName) : initial;
  const { Pool } = await import('pg');
  if (!smoke && !isolatedEnvironment) {
    process.env.SOURCE_ENCRYPTION_KEYS = JSON.stringify({v1:'11'.repeat(32)});
    process.env.SOURCE_ENCRYPTION_VERSION = 'v1';
    process.env.SOURCE_FINGERPRINT_KEY = '22'.repeat(32);
    process.env.SOURCE_INTERNAL_ENDPOINTS = JSON.stringify([{baseUrl:process.env.UPSTREAM_BASE_URL,addresses:['127.0.0.1']}]);
    process.env.DATABASE_URL = url;
    process.env.ADMIN_DATABASE_URL = '';
    process.env.SOURCE_ADMIN_DATABASE_URL = '';
    process.env.SOURCE_PUBLIC_BASE_URLS = '[]';
    // Never let the developer's .env direct URL route CLI tests to a cloud DB.
    process.env.DATABASE_DIRECT_URL = url;
  }
  const pool = new Pool({connectionString:url});
  pool.on('error',()=>{});
  const close = async()=>{ await pool.end(); await stop(); await clean(); };
  let runtimeUrl;
  try {
    if (databaseName) {
      const setup = new Pool({connectionString:initial});
      try { await setup.query('CREATE DATABASE ' + databaseName); } finally { await setup.end(); }
    }
    const { migrate } = await import('../dist/database/migrate.js');
    if (migrateSchema) {
      await migrate(pool);
      if (!smoke) await migrate(pool);
      if (provisionRuntime) {
        const runtimePassword=randomBytes(24).toString('hex');
        await pool.query(`CREATE ROLE gateway_runtime LOGIN NOINHERIT PASSWORD '${runtimePassword}'`);
        await pool.query(await readFile(join(__dirname,'../deploy/least-privilege.sql'),'utf8'));
        const runtime=new URL(url);
        runtime.username='gateway_runtime';
        runtime.password=runtimePassword;
        runtimeUrl=runtime.href;
        if (!smoke && !isolatedEnvironment) process.env.DATABASE_URL=runtimeUrl;
      }
    }
    return {pool, url, runtimeUrl, restart:async()=>{ await stop(); await start(); }, close};
  } catch (error) {
    await close().catch(()=>{});
    throw error;
  }
}
async function provision(app, ownerPool, name='Test client',expiresAt=null) {
  const { ClientsRepository } = await import('../dist/clients/clients.module.js');
  const { ApiKeysRepository } = await import('../dist/api-keys/api-keys.module.js');
  const connection = await ownerPool.connect();
  try {
    const clientId = await new ClientsRepository().create(connection,name);
    const key = await app.get(ApiKeysRepository).create(connection,clientId,expiresAt);
    const {historicalSource}=require('./historical-source-fixture.cjs');
    const existing = await connection.query('SELECT id FROM sources WHERE fingerprint=$1',[require('node:crypto').createHmac('sha256',Buffer.from(process.env.SOURCE_FINGERPRINT_KEY,'hex')).update(process.env.UPSTREAM_API_KEY).digest('hex')]);
    const rawSource = process.env.UPSTREAM_API_KEY + (existing.rowCount ? '-' + clientId : '');
    await historicalSource(ownerPool,{raw:rawSource,clientId});
    await billableFixture(ownerPool,clientId,process.env.ALLOWED_MODELS.split(','));
    return {clientId,...key,headers:{Authorization:`Bearer ${key.raw}`,'Content-Type':'application/json'}};
  } finally { connection.release(); }
}
module.exports = {database, provision};

// Owner-only synthetic commercial fixtures. Runtime always follows mandatory billing.
async function billableFixture(pool,clientId,models) {
  const {randomUUID}=require('node:crypto');
  const actor=(await pool.query("INSERT INTO admin_users(id,login,password_hash,display_name) VALUES($1,'billing-fixture@example.test','unusable-synthetic-hash','Billing fixture') ON CONFLICT(login) DO UPDATE SET display_name=excluded.display_name RETURNING id",[randomUUID()])).rows[0].id;
  const product=(await pool.query("INSERT INTO products(code,name) VALUES('BILLING_FIXTURE','Synthetic billing fixture') ON CONFLICT(code) DO UPDATE SET name=excluded.name RETURNING id")).rows[0].id;
  const rights=[];
  for(const model of models) {
    const m=(await pool.query("INSERT INTO product_models(product_id,public_model_id,protocol) VALUES($1,$2,'OPENAI_RESPONSES') ON CONFLICT(public_model_id) DO UPDATE SET updated_at=product_models.updated_at RETURNING id",[product,model])).rows[0].id;
    let tariff=(await pool.query('SELECT id FROM model_tariffs WHERE product_model_id=$1 ORDER BY version LIMIT 1',[m])).rows[0];
    if(!tariff) tariff=(await pool.query('INSERT INTO model_tariffs(product_model_id,version,input_rate_units,output_rate_units) VALUES($1,1,1000000,1000000) RETURNING id',[m])).rows[0];
    rights.push([m,tariff.id]);
  }
  await mapBillableSources(pool);
  const plan=(await pool.query('INSERT INTO plans(product_id,code,name) VALUES($1,$2,\'Fixture\') RETURNING id',[product,'F'+randomUUID().replaceAll('-','').toUpperCase()])).rows[0].id;
  const version=(await pool.query("SELECT public.catalog_publish_plan($1,1000000000,86400,0,'XTR',$2,$3) AS id",[plan,rights.map(r=>r[0]),rights.map(r=>r[1])])).rows[0].id;
  const {UpstreamPolicy}=await import('../dist/sources/upstream-policy.js');
  return (await pool.query("SELECT public.catalog_grant($1,$2,$3,'Synthetic billable fixture',true,$4,$5) AS id",[clientId,version,randomUUID(),actor,new UpstreamPolicy().approvedBaseUrls()])).rows[0].id;
}
async function mapBillableSources(pool) {
  // Explicit fixture compatibility: public IDs intentionally equal mock upstream IDs.
  await pool.query(`INSERT INTO source_model_mappings(source_id,product_model_id,upstream_model_id)
    SELECT s.id,m.id,m.public_model_id FROM sources s CROSS JOIN product_models m
    WHERE m.public_model_id=ANY(s.supported_models) ON CONFLICT DO NOTHING`);
}
module.exports.billableFixture=billableFixture;
module.exports.mapBillableSources=mapBillableSources;
