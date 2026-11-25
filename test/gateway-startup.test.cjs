const {test}=require('node:test');
const assert=require('node:assert/strict');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {readFile}=require('node:fs/promises');
const {randomBytes}=require('node:crypto');
const {database}=require('./helpers.cjs');

const run=promisify(execFile);
const startup=`
  import {createApp} from './dist/application.js';
  import {DatabaseService} from './dist/database/database.module.js';
  import {AdminDatabase} from './dist/admin/database.js';
  const app=await createApp();
  try {
    await app.listen(0,'127.0.0.1');
    const response=await fetch((await app.getUrl())+'/health');
    console.log(response.ok ? 'READY' : 'HEALTH FAILED');
    await app.close();
  } catch(error) {
    await Promise.all([app.get(DatabaseService).onModuleDestroy(),app.get(AdminDatabase).onModuleDestroy()]);
    console.error(error.message);
    process.exitCode=1;
  }
`;

test('real NestJS startup enforces Gateway ACLs with or without the Admin pool',async t=>{
  const db=await database();
  const runtimeUrl=process.env.DATABASE_URL;
  const adminUrl=new URL(db.url);
  adminUrl.username='source_admin';
  adminUrl.password=randomBytes(24).toString('hex');
  const env={...process.env,ADMIN_DATABASE_URL:'',DATABASE_DIRECT_URL:'',UPSTREAM_BASE_URL:'http://127.0.0.1:1/v1',
    UPSTREAM_API_KEY:'synthetic-startup-upstream',API_KEY_HASH_SECRET:'synthetic-startup-hash-of-sufficient-length',
    SOURCE_INTERNAL_ENDPOINTS:'[]',SOURCE_PUBLIC_BASE_URLS:'[]',NODE_ENV:'test'};
  const start=(changes={})=>run(process.execPath,['--input-type=module','--eval',startup],{
    env:{...env,...changes},windowsHide:true,timeout:10000
  });
  async function denied(changes={},message=/Database initialization failed/) {
    await assert.rejects(start(changes),error=>{
      assert.equal(error.code,1);
      assert.match(error.stderr,message);
      assert.doesNotMatch(error.stderr,/postgresql:\/\/|SQLSTATE|password=/);
      assert.doesNotMatch(error.stdout,/READY/);
      return true;
    });
  }

  try {
    await t.test('restricted runtime starts with no Admin connection',async()=>{
      assert.match((await start()).stdout,/READY/);
    });
    await t.test('owner and elevated runtime are both denied by actual startup',async()=>{
      await denied({DATABASE_URL:db.url});
      await db.pool.query('ALTER ROLE gateway_runtime CREATEDB');
      try { await denied({DATABASE_URL:runtimeUrl}); }
      finally { await db.pool.query('ALTER ROLE gateway_runtime NOCREATEDB'); }
    });
    const violations=[
      ['Credit Ledger table SELECT','GRANT SELECT ON credit_ledger TO gateway_runtime','REVOKE SELECT ON credit_ledger FROM gateway_runtime'],
      ['API Key column SELECT','GRANT SELECT(policy_type) ON api_keys TO gateway_runtime','REVOKE SELECT(policy_type) ON api_keys FROM gateway_runtime'],
      ['financial function EXECUTE',
        'GRANT EXECUTE ON FUNCTION public.catalog_finish_reservation(text,text,bigint) TO gateway_runtime',
        'REVOKE EXECUTE ON FUNCTION public.catalog_finish_reservation(text,text,bigint) FROM gateway_runtime']
    ];
    for (const [label,grant,revoke] of violations) {
      await t.test('rejects '+label+' then starts when ACL is restored',async()=>{
        await db.pool.query(grant);
        try { await denied(); }
        finally { await db.pool.query(revoke); }
        assert.match((await start()).stdout,/READY/);
      });
    }
    await t.test('configured Admin pool keeps its independent mandatory validation',async()=>{
      await db.pool.query(`CREATE ROLE source_admin LOGIN NOINHERIT PASSWORD '${adminUrl.password}'`);
      await db.pool.query(await readFile('deploy/source-admin-privileges.sql','utf8'));
      assert.match((await start({ADMIN_DATABASE_URL:adminUrl.href})).stdout,/READY/);
      await denied({ADMIN_DATABASE_URL:db.url},/Application database role must be restricted/);
    });
  } finally { await db.close(); }
});
