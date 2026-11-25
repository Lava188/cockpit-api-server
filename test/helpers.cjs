const { mkdtemp, rm, mkdir, readFile } = require('node:fs/promises');
const { join } = require('node:path');
const { randomBytes } = require('node:crypto');
const net = require('node:net');
const {spawn} = require('node:child_process');
const run = (file,args)=>new Promise((resolve,reject)=>{
  const child=spawn(file,args,{windowsHide:true,stdio:'ignore'});
  child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(new Error(`Test PostgreSQL command exited ${code}`)));
});
async function database({ migrateSchema=true, provisionRuntime=true }={}) {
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
  const url = `postgresql://gateway_test:${password}@127.0.0.1:${port}/postgres`;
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
  const { Pool } = await import('pg');
  const pool = new Pool({connectionString:url});
  pool.on('error',()=>{});
  const { migrate } = await import('../dist/database/migrate.js');
  if (migrateSchema) {
    await migrate(pool);
    await migrate(pool);
    if (provisionRuntime) {
      const runtimePassword=randomBytes(24).toString('hex');
      await pool.query(`CREATE ROLE gateway_runtime LOGIN NOINHERIT PASSWORD '${runtimePassword}'`);
      await pool.query(await readFile(join(__dirname,'../deploy/least-privilege.sql'),'utf8'));
      const runtime=new URL(url);
      runtime.username='gateway_runtime';
      runtime.password=runtimePassword;
      process.env.DATABASE_URL=runtime.href;
    }
  }
  return {pool, url, restart:async()=>{ await stop(); await start(); }, close:async()=>{ await pool.end(); await stop(); await clean(); }};
}
async function provision(app, ownerPool, name='Test client',expiresAt=null) {
  const { ClientsRepository } = await import('../dist/clients/clients.module.js');
  const { ApiKeysRepository } = await import('../dist/api-keys/api-keys.module.js');
  const connection = await ownerPool.connect();
  try {
    const clientId = await new ClientsRepository().create(connection,name);
    const key = await app.get(ApiKeysRepository).create(connection,clientId,expiresAt);
    const { SourceAdminService } = await import('../dist/sources/sources.module.js');
    const { SourceCredentials } = await import('../dist/sources/credentials.js');
    const { UpstreamPolicy } = await import('../dist/sources/upstream-policy.js');
    const admin = new SourceAdminService(ownerPool,new SourceCredentials(),new UpstreamPolicy());
    const existing = await connection.query('SELECT id FROM sources WHERE fingerprint=$1',[require('node:crypto').createHmac('sha256',Buffer.from(process.env.SOURCE_FINGERPRINT_KEY,'hex')).update(process.env.UPSTREAM_API_KEY).digest('hex')]);
    const rawSource = process.env.UPSTREAM_API_KEY + (existing.rowCount ? '-' + clientId : '');
    const source = await admin.importSource({name:'Fixture',provider:'mock',baseUrl:process.env.UPSTREAM_BASE_URL,models:process.env.ALLOWED_MODELS.split(',')},rawSource);
    await admin.assign(clientId,source.id);
    return {clientId,...key,headers:{Authorization:`Bearer ${key.raw}`,'Content-Type':'application/json'}};
  } finally { connection.release(); }
}
module.exports = {database, provision};
