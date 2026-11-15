const { mkdtemp, rm, mkdir } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { randomBytes } = require('node:crypto');
const net = require('node:net');
const {spawn} = require('node:child_process');
const run = (file,args)=>new Promise((resolve,reject)=>{
  const child=spawn(file,args,{windowsHide:true,stdio:'ignore'});
  child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(new Error(`Test PostgreSQL command exited ${code}`)));
});
async function database() {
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
  try { await pg.initialise(); await start(); } catch(error) { await rm(directory,{recursive:true,force:true}); throw error; }
  const url = `postgresql://gateway_test:${password}@127.0.0.1:${port}/postgres`;
  process.env.DATABASE_URL = url;
  // Never let the developer's .env direct URL route CLI tests to a cloud DB.
  process.env.DATABASE_DIRECT_URL = url;
  const { Pool } = await import('pg');
  const pool = new Pool({connectionString:url});
  pool.on('error',()=>{});
  const { migrate } = await import('../dist/database/migrate.js');
  await migrate(pool); await migrate(pool);
  return {pool, url, restart:async()=>{ await stop(); await start(); }, close:async()=>{ await pool.end(); await stop(); await rm(directory,{recursive:true,force:true}); }};
}
async function provision(app,name='Test client',expiresAt=null) {
  const { DatabaseService } = await import('../dist/database/database.module.js');
  const { ClientsRepository } = await import('../dist/clients/clients.module.js');
  const { ApiKeysRepository } = await import('../dist/api-keys/api-keys.module.js');
  const connection = await app.get(DatabaseService).pool.connect();
  try {
    const clientId = await new ClientsRepository().create(connection,name);
    const key = await app.get(ApiKeysRepository).create(connection,clientId,expiresAt);
    return {clientId,...key,headers:{Authorization:`Bearer ${key.raw}`,'Content-Type':'application/json'}};
  } finally { connection.release(); }
}
module.exports = {database, provision};
