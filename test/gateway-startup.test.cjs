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
      ['billing evidence SELECT','GRANT SELECT ON billing_evidence TO gateway_runtime','REVOKE SELECT ON billing_evidence FROM gateway_runtime'],
      ['billing resolution SELECT','GRANT SELECT ON billing_resolutions TO gateway_runtime','REVOKE SELECT ON billing_resolutions FROM gateway_runtime'],
      ['unneeded billing column SELECT','GRANT SELECT(entitlement_id) ON request_billing TO gateway_runtime','REVOKE SELECT(entitlement_id) ON request_billing FROM gateway_runtime'],
      ['old unbilled admission EXECUTE','GRANT EXECUTE ON FUNCTION public.admit_request(uuid,uuid,uuid,text,text,uuid,uuid) TO gateway_runtime','REVOKE EXECUTE ON FUNCTION public.admit_request(uuid,uuid,uuid,text,text,uuid,uuid) FROM gateway_runtime'],
      ['direct unbilled request INSERT','GRANT INSERT(id) ON api_requests TO gateway_runtime','REVOKE INSERT(id) ON api_requests FROM gateway_runtime'],
      ['Credit Ledger table SELECT','GRANT SELECT ON credit_ledger TO gateway_runtime','REVOKE SELECT ON credit_ledger FROM gateway_runtime'],
      ['API Key column SELECT','GRANT SELECT(label) ON api_keys TO gateway_runtime','REVOKE SELECT(label) ON api_keys FROM gateway_runtime'],
      ['Subscription Category SELECT','GRANT SELECT(id) ON categories TO gateway_runtime','REVOKE SELECT(id) ON categories FROM gateway_runtime'],
      ['Subscription grant EXECUTE','GRANT EXECUTE ON FUNCTION public.subscription_grant_pending(uuid,uuid,text,text,uuid) TO gateway_runtime','REVOKE EXECUTE ON FUNCTION public.subscription_grant_pending(uuid,uuid,text,text,uuid) FROM gateway_runtime'],
      ['Subscription availability EXECUTE','GRANT EXECUTE ON FUNCTION public.subscription_models_available(uuid,uuid) TO gateway_runtime','REVOKE EXECUTE ON FUNCTION public.subscription_models_available(uuid,uuid) FROM gateway_runtime'],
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
    await t.test('startup refuses the missing 011 migration record even when objects exist',async()=>{
      await db.pool.query("UPDATE schema_migrations SET version='fixture-withheld' WHERE version='011_subscription_catalog.sql'");
      try { await denied(); }
      finally { await db.pool.query("UPDATE schema_migrations SET version='011_subscription_catalog.sql' WHERE version='fixture-withheld'"); }
      assert.match((await start()).stdout,/READY/);
    });
    await t.test('configured Admin pool keeps its independent mandatory validation',async()=>{
      await db.pool.query(`CREATE ROLE source_admin LOGIN NOINHERIT PASSWORD '${adminUrl.password}'`);
      await db.pool.query(await readFile('deploy/source-admin-privileges.sql','utf8'));
      assert.match((await start({ADMIN_DATABASE_URL:adminUrl.href})).stdout,/READY/);
      await denied({ADMIN_DATABASE_URL:db.url},/Application database role must be restricted/);
    });
    await t.test('startup refuses the missing 012 migration record even when objects exist',async()=>{
      await db.pool.query("UPDATE schema_migrations SET version='fixture-withheld' WHERE version='012_subscription_commercial_eligibility.sql'");
      try { await denied(); }
      finally { await db.pool.query("UPDATE schema_migrations SET version='012_subscription_commercial_eligibility.sql' WHERE version='fixture-withheld'"); }
      assert.match((await start()).stdout,/READY/);
    });
    await t.test('startup requires 013 and its exact read-only candidate ACL',async()=>{
      await db.pool.query("UPDATE schema_migrations SET version='fixture-withheld' WHERE version='013_subscription_gateway_foundation.sql'");
      try { await denied(); }
      finally { await db.pool.query("UPDATE schema_migrations SET version='013_subscription_gateway_foundation.sql' WHERE version='fixture-withheld'"); }
      await db.pool.query('REVOKE EXECUTE ON FUNCTION public.subscription_candidates(uuid,uuid,text) FROM gateway_runtime');
      try { await denied(); }
      finally { await db.pool.query('GRANT EXECUTE ON FUNCTION public.subscription_candidates(uuid,uuid,text) TO gateway_runtime'); }
      await db.pool.query('GRANT EXECUTE ON FUNCTION public.subscription_candidates(uuid,uuid,text) TO PUBLIC');
      try { await denied(); }
      finally { await db.pool.query('REVOKE EXECUTE ON FUNCTION public.subscription_candidates(uuid,uuid,text) FROM PUBLIC'); }
      assert.match((await start()).stdout,/READY/);
    });
    await t.test('014 startup rejects stale mutation ACLs, missing disable authority and missing checkpoint',async()=>{
      const sourceAdmin={ADMIN_DATABASE_URL:adminUrl.href};
      const violations=[
        ['GRANT EXECUTE ON FUNCTION public.subscription_grant_pending(uuid,uuid,text,text,uuid) TO source_admin','REVOKE ALL ON FUNCTION public.subscription_grant_pending(uuid,uuid,text,text,uuid) FROM source_admin',sourceAdmin],
        ['GRANT EXECUTE ON FUNCTION public.catalog_set_mapping(uuid,uuid,text,boolean,boolean,text[]) TO source_admin','REVOKE ALL ON FUNCTION public.catalog_set_mapping(uuid,uuid,text,boolean,boolean,text[]) FROM source_admin',sourceAdmin],
        ['GRANT INSERT ON sources TO source_admin','REVOKE INSERT ON sources FROM source_admin',sourceAdmin],
        ['GRANT INSERT ON source_assignments TO source_admin','REVOKE INSERT ON source_assignments FROM source_admin',sourceAdmin],
        ['GRANT UPDATE(status,updated_at) ON sources TO source_admin','REVOKE UPDATE(status,updated_at) ON sources FROM source_admin',sourceAdmin],
        ['GRANT UPDATE(ended_at,ended_by) ON source_assignments TO source_admin','REVOKE UPDATE(ended_at,ended_by) ON source_assignments FROM source_admin',sourceAdmin],
        ['GRANT INSERT ON sources TO gateway_runtime','REVOKE INSERT ON sources FROM gateway_runtime',{}],
        ['GRANT UPDATE(status) ON sources TO PUBLIC','REVOKE UPDATE(status) ON sources FROM PUBLIC',{}],
        ['GRANT EXECUTE ON FUNCTION public.source_disable(uuid) TO PUBLIC','REVOKE EXECUTE ON FUNCTION public.source_disable(uuid) FROM PUBLIC',{}],
        ['GRANT EXECUTE ON FUNCTION public.source_disable(uuid) TO gateway_runtime','REVOKE EXECUTE ON FUNCTION public.source_disable(uuid) FROM gateway_runtime',{}],
        ['REVOKE EXECUTE ON FUNCTION public.source_disable(uuid) FROM source_admin','GRANT EXECUTE ON FUNCTION public.source_disable(uuid) TO source_admin',sourceAdmin],
        ["ALTER FUNCTION public.source_disable(uuid) SET search_path=public",'ALTER FUNCTION public.source_disable(uuid) SET search_path=pg_catalog,pg_temp',{}],
        ['ALTER FUNCTION public.source_disable(uuid) SECURITY INVOKER','ALTER FUNCTION public.source_disable(uuid) SECURITY DEFINER',{}]
      ];
      for(const [change,restore,environment] of violations) {
        await db.pool.query(change);
        try {await denied(environment,/Database initialization failed|Application database role must be restricted/);}
        finally {await db.pool.query(restore);}
      }
      await db.pool.query("UPDATE schema_migrations SET version='fixture-withheld' WHERE version='014_legacy_fulfillment_deactivation.sql'");
      try {
        await denied();
        await denied(sourceAdmin,/Database initialization failed|requires migrations/);
        // Admin validation independently checks the checkpoint, not only Gateway startup.
        const {Pool}=require('pg');const p=new Pool({connectionString:adminUrl.href});
        try {const {validateAdminPrivileges}=await import('../dist/admin/privileges.js');await assert.rejects(validateAdminPrivileges(p),/requires migrations/);}
        finally {await p.end();}
      } finally {await db.pool.query("UPDATE schema_migrations SET version='014_legacy_fulfillment_deactivation.sql' WHERE version='fixture-withheld'");}
      assert.match((await start(sourceAdmin)).stdout,/READY/);
    });
    await t.test('Admin startup rejects grant option and PUBLIC leakage on new Subscription objects',async()=>{
      const signature='public.subscription_grant_pending(uuid,uuid,text,text,uuid)';
      await db.pool.query('GRANT EXECUTE ON FUNCTION '+signature+' TO source_admin WITH GRANT OPTION');
      try { await denied({ADMIN_DATABASE_URL:adminUrl.href},/function privileges mismatch/); }
      finally { await db.pool.query('REVOKE ALL ON FUNCTION '+signature+' FROM source_admin'); }
      await db.pool.query('GRANT SELECT(requirements) ON service_tiers TO PUBLIC');
      try { await denied({ADMIN_DATABASE_URL:adminUrl.href}); }
      finally { await db.pool.query('REVOKE SELECT(requirements) ON service_tiers FROM PUBLIC'); }
      assert.match((await start({ADMIN_DATABASE_URL:adminUrl.href})).stdout,/READY/);
    });
  } finally { await db.close(); }
});
