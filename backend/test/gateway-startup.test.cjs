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
    console.log('LISTENING');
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
    SOURCE_INTERNAL_ENDPOINTS:'[]',SOURCE_PUBLIC_BASE_URLS:'[]',NODE_ENV:'test',TELEGRAM_BOT_ENABLED:'false'};
  const start=(changes={})=>run(process.execPath,['--input-type=module','--eval',startup],{
    env:{...env,...changes},windowsHide:true,timeout:10000
  });
  async function denied(changes={},message=/Database initialization failed/) {
    await assert.rejects(start(changes),error=>{
      assert.equal(error.code,1);
      assert.match(error.stderr,message);
      assert.doesNotMatch(error.stderr,/postgresql:\/\/|SQLSTATE|password=/);
      assert.doesNotMatch(error.stdout,/LISTENING|READY/);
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
    await t.test('015 rejects stale migration state and excess or missing Source identity grants',async()=>{
      const adminEnv={ADMIN_DATABASE_URL:adminUrl.href};
      const version='015_source_identity_compatibility.sql';
      const checksum=(await db.pool.query('SELECT checksum FROM schema_migrations WHERE version=$1',[version])).rows[0].checksum;
      const review='public.source_review_profile(uuid,uuid,text,text,uuid)';
      const failures=[
        ["UPDATE schema_migrations SET version='fixture-015-withheld' WHERE version='"+version+"'", "UPDATE schema_migrations SET version='"+version+"' WHERE version='fixture-015-withheld'",{}],
        ["UPDATE schema_migrations SET checksum='fixture-stale' WHERE version='"+version+"'", "UPDATE schema_migrations SET checksum='"+checksum+"' WHERE version='"+version+"'",{}],
        ['GRANT INSERT ON source_identity_bindings TO source_admin','REVOKE INSERT ON source_identity_bindings FROM source_admin',adminEnv],
        ['GRANT SELECT(kind) ON source_profile_evidence TO PUBLIC','REVOKE SELECT(kind) ON source_profile_evidence FROM PUBLIC',{}],
        ['GRANT EXECUTE ON FUNCTION '+review+' TO gateway_runtime','REVOKE EXECUTE ON FUNCTION '+review+' FROM gateway_runtime',{}],
        ['GRANT EXECUTE ON FUNCTION '+review+' TO PUBLIC','REVOKE EXECUTE ON FUNCTION '+review+' FROM PUBLIC',{}],
        ['REVOKE EXECUTE ON FUNCTION '+review+' FROM source_admin','GRANT EXECUTE ON FUNCTION '+review+' TO source_admin',adminEnv],
        ['GRANT EXECUTE ON FUNCTION '+review+' TO source_admin WITH GRANT OPTION','REVOKE GRANT OPTION FOR EXECUTE ON FUNCTION '+review+' FROM source_admin',adminEnv],
        ['ALTER FUNCTION '+review+' SECURITY INVOKER','ALTER FUNCTION '+review+' SECURITY DEFINER',{}],
        ['ALTER FUNCTION '+review+' SET search_path=public','ALTER FUNCTION '+review+' SET search_path=pg_catalog,pg_temp',{}],
        ['ALTER TABLE sources DISABLE TRIGGER source_track_credentials','ALTER TABLE sources ENABLE TRIGGER source_track_credentials',{}]
      ];
      for(const [change,restore,env] of failures) {
        await db.pool.query(change);
        try {await denied(env,/Database initialization failed|Application database role must be restricted/);}
        finally {await db.pool.query(restore);}
      }
      assert.match((await start(adminEnv)).stdout,/READY/);
    });
    await t.test('017 checkpoint and exact commerce privileges are required at actual startup',async()=>{
      const version='017_dynamic_inventory_reservations.sql';
      const checksum=(await db.pool.query('SELECT checksum FROM schema_migrations WHERE version=$1',[version])).rows[0].checksum;
      const adminEnv={ADMIN_DATABASE_URL:adminUrl.href};
      try {
        await db.pool.query("UPDATE schema_migrations SET version='fixture-017-withheld' WHERE version=$1",[version]);
        await denied(adminEnv);
        await db.pool.query("UPDATE schema_migrations SET version=$1,checksum='fixture-stale' WHERE version='fixture-017-withheld'",[version]);
        await denied(adminEnv);
      } finally {
        await db.pool.query("UPDATE schema_migrations SET version=$1,checksum=$2 WHERE version IN ($1,'fixture-017-withheld')",[version,checksum]);
      }
      const stock='public.commerce_public_stock(uuid,text[])';
      const checkout='public.commerce_checkout_fixture(uuid,uuid,text,text[])';
      const violations=[
        ['GRANT INSERT ON commerce_orders TO source_admin','REVOKE INSERT ON commerce_orders FROM source_admin',adminEnv],
        ['GRANT SELECT(reason) ON commerce_order_events TO PUBLIC','REVOKE SELECT(reason) ON commerce_order_events FROM PUBLIC',{}],
        ['GRANT EXECUTE ON FUNCTION '+checkout+' TO gateway_runtime','REVOKE EXECUTE ON FUNCTION '+checkout+' FROM gateway_runtime',{}],
        ['GRANT EXECUTE ON FUNCTION '+checkout+' TO PUBLIC','REVOKE EXECUTE ON FUNCTION '+checkout+' FROM PUBLIC',{}],
        ['REVOKE EXECUTE ON FUNCTION '+stock+' FROM source_admin','GRANT EXECUTE ON FUNCTION '+stock+' TO source_admin',adminEnv],
        ['ALTER FUNCTION '+checkout+' SET search_path=public','ALTER FUNCTION '+checkout+' SET search_path=pg_catalog,pg_temp',{}],
      ];
      for(const [change,restore,config] of violations) {
        await db.pool.query(change);
        try {await denied(config,/Database initialization failed|Application database role must be restricted/);}
        finally {await db.pool.query(restore);}
      }
      for(const file of ['least-privilege.sql','source-admin-privileges.sql'])
        for(let i=0;i<2;i++) await db.pool.query(await readFile('deploy/'+file,'utf8'));
      assert.match((await start(adminEnv)).stdout,/READY/);
    });
    await t.test('016 checkpoint and checksum are required by Nest startup and both grants scripts',async()=>{
      const version='016_legacy_identity_review_safety.sql';
      const checksum=(await db.pool.query('SELECT checksum FROM schema_migrations WHERE version=$1',[version])).rows[0].checksum;
      const adminEnv={ADMIN_DATABASE_URL:adminUrl.href,GATEWAY_EXECUTION_MODE:'internal',HOST:'127.0.0.1'};
      const scripts=await Promise.all(['least-privilege.sql','source-admin-privileges.sql'].map(name=>readFile('deploy/'+name,'utf8')));
      try {
        await db.pool.query("UPDATE schema_migrations SET version='fixture-016-withheld' WHERE version=$1",[version]);
        await denied(adminEnv);
        const { Pool }=require('pg');
        const restricted=new Pool({connectionString:adminUrl.href});
        try {
          const { validateAdminPrivileges }=await import('../dist/admin/privileges.js');
          await assert.rejects(validateAdminPrivileges(restricted),{message:'Application privilege validation requires migrations 011 through 040'});
        } finally { await restricted.end(); }
        await db.pool.query("UPDATE schema_migrations SET version=$1,checksum='fixture-stale' WHERE version='fixture-016-withheld'",[version]);
        await denied(adminEnv);
        for (const script of scripts) {
          const client=await db.pool.connect();
          try {await assert.rejects(client.query(script),{code:'P0001',message:'Matching Legacy Identity Review migration 016 required'});}
          finally {await client.query('ROLLBACK');client.release();}
        }
      } finally {
        await db.pool.query("UPDATE schema_migrations SET version=$1,checksum=$2 WHERE version IN ($1,'fixture-016-withheld')",[version,checksum]);
      }
      for (const script of scripts) for (let repeat=0;repeat<2;repeat++) await db.pool.query(script);
      assert.match((await start(adminEnv)).stdout,/READY/);
    });
    await t.test('018 checksum and exact retry privileges are enforced at actual startup',async()=>{
      const version='018_expiration_worker_reliability.sql';
      const checksum=(await db.pool.query('SELECT checksum FROM schema_migrations WHERE version=$1',[version])).rows[0].checksum;
      const adminEnv={ADMIN_DATABASE_URL:adminUrl.href};
      try {
        await db.pool.query("UPDATE schema_migrations SET version='fixture-withheld-018' WHERE version=$1",[version]);
        await denied(adminEnv);
        await db.pool.query("UPDATE schema_migrations SET version=$1,checksum='fixture-stale' WHERE version='fixture-withheld-018'",[version]);
        await denied(adminEnv);
      } finally {
        await db.pool.query("UPDATE schema_migrations SET version=$1,checksum=$2 WHERE version IN ($1,'fixture-withheld-018')",[version,checksum]);
      }
      const mutations=[
        ['GRANT INSERT ON commerce_expiration_retries TO source_admin','REVOKE INSERT ON commerce_expiration_retries FROM source_admin',adminEnv],
        ['GRANT SELECT(next_retry_at) ON commerce_expiration_retries TO gateway_runtime','REVOKE SELECT(next_retry_at) ON commerce_expiration_retries FROM gateway_runtime',{}],
        ['GRANT UPDATE(failure_count) ON commerce_expiration_retries TO PUBLIC','REVOKE UPDATE(failure_count) ON commerce_expiration_retries FROM PUBLIC',{}],
        ['GRANT EXECUTE ON FUNCTION public.commerce_expire_fixture(integer) TO source_admin','REVOKE EXECUTE ON FUNCTION public.commerce_expire_fixture(integer) FROM source_admin',adminEnv]
      ];
      for(const [change,restore,config] of mutations) {
        await db.pool.query(change);
        try {await denied(config,/Database initialization failed|Application database role must be restricted/);}
        finally {await db.pool.query(restore);}
      }
      for(const name of ['least-privilege.sql','source-admin-privileges.sql']) {
        const grants=await readFile('deploy/'+name,'utf8');
        await db.pool.query(grants);await db.pool.query(grants);
      }
      assert.match((await start(adminEnv)).stdout,/READY/);
    });
    await t.test('019 payment, allocation, delivery and recovery authority are checked at actual startup',async()=>{
      const version='019_dedicated_allocation_fulfillment.sql';
      const checksum=(await db.pool.query('SELECT checksum FROM schema_migrations WHERE version=$1',[version])).rows[0].checksum;
      const adminEnv={ADMIN_DATABASE_URL:adminUrl.href};
      try {
        await db.pool.query("UPDATE schema_migrations SET version='fixture-withheld-019' WHERE version=$1",[version]);
        await denied(adminEnv);
        await db.pool.query("UPDATE schema_migrations SET version=$1,checksum='fixture-stale' WHERE version='fixture-withheld-019'",[version]);
        await denied(adminEnv);
        for(const file of ['least-privilege.sql','source-admin-privileges.sql']) {
          const client=await db.pool.connect();
          try {await assert.rejects(client.query(await readFile('deploy/'+file,'utf8')),/019/);}
          finally {await client.query('ROLLBACK');client.release();}
        }
      } finally {
        await db.pool.query("UPDATE schema_migrations SET version=$1,checksum=$2 WHERE version IN ($1,'fixture-withheld-019')",[version,checksum]);
      }
      const cases=[
        ['GRANT INSERT ON commerce_payment_facts TO source_admin','REVOKE INSERT ON commerce_payment_facts FROM source_admin',adminEnv],
        ['GRANT SELECT(allowance_id) ON commerce_fulfillments TO gateway_runtime','REVOKE SELECT(allowance_id) ON commerce_fulfillments FROM gateway_runtime',{}],
        ['GRANT UPDATE(authorized_at) ON commerce_delivery_keys TO PUBLIC','REVOKE UPDATE(authorized_at) ON commerce_delivery_keys FROM PUBLIC',{}],
        ['GRANT UPDATE(next_retry_at) ON commerce_fulfillment_retries TO source_admin','REVOKE UPDATE(next_retry_at) ON commerce_fulfillment_retries FROM source_admin',adminEnv],
        ['GRANT EXECUTE ON FUNCTION public.commerce_fulfill_fixture(uuid,uuid,text,text[]) TO PUBLIC',
          'REVOKE EXECUTE ON FUNCTION public.commerce_fulfill_fixture(uuid,uuid,text,text[]) FROM PUBLIC',{}],
        ['REVOKE EXECUTE ON FUNCTION public.commerce_fulfillment_read(text,uuid,integer,integer) FROM source_admin',
          'GRANT EXECUTE ON FUNCTION public.commerce_fulfillment_read(text,uuid,integer,integer) TO source_admin',adminEnv],
      ];
      for(const [change,restore,config] of cases) {
        await db.pool.query(change);
        try {await denied(config,/Database initialization failed|Application database role must be restricted/);}
        finally {await db.pool.query(restore);}
      }
      assert.match((await start(adminEnv)).stdout,/READY/);
    });
    await t.test('020 deadline and candidate containment authority are checked at actual startup',async()=>{
      const version='020_fulfillment_safety.sql';
      const checksum=(await db.pool.query('SELECT checksum FROM schema_migrations WHERE version=$1',[version])).rows[0].checksum;
      const adminEnv={ADMIN_DATABASE_URL:adminUrl.href};
      try {
        await db.pool.query("UPDATE schema_migrations SET version='fixture-withheld-020' WHERE version=$1",[version]);
        await denied(adminEnv);
        await db.pool.query("UPDATE schema_migrations SET version=$1,checksum='fixture-stale' WHERE version='fixture-withheld-020'",[version]);
        await denied(adminEnv);
        for(const file of ['least-privilege.sql','source-admin-privileges.sql']) {
          const client=await db.pool.connect();
          try {await assert.rejects(client.query(await readFile('deploy/'+file,'utf8')),/020/);}
          finally {await client.query('ROLLBACK');client.release();}
        }
      } finally {
        await db.pool.query("UPDATE schema_migrations SET version=$1,checksum=$2 WHERE version IN ($1,'fixture-withheld-020')",[version,checksum]);
      }
      const helper='public.commerce_classify_elapsed_fixture(uuid,uuid)';
      const cases=[
        ['GRANT EXECUTE ON FUNCTION '+helper+' TO source_admin','REVOKE EXECUTE ON FUNCTION '+helper+' FROM source_admin',adminEnv],
        ['GRANT EXECUTE ON FUNCTION '+helper+' TO PUBLIC','REVOKE EXECUTE ON FUNCTION '+helper+' FROM PUBLIC',{}],
        ['ALTER FUNCTION '+helper+' SET search_path=public','ALTER FUNCTION '+helper+' SET search_path=pg_catalog,pg_temp',{}],
        ['ALTER TABLE commerce_fulfillments DISABLE TRIGGER commerce_fulfillment_deadline',
          'ALTER TABLE commerce_fulfillments ENABLE TRIGGER commerce_fulfillment_deadline',{}],
        ['GRANT UPDATE(next_retry_at) ON commerce_fulfillment_retries TO source_admin',
          'REVOKE UPDATE(next_retry_at) ON commerce_fulfillment_retries FROM source_admin',adminEnv],
      ];
      for(const [change,restore,config] of cases) {
        await db.pool.query(change);
        try {await denied(config,/Database initialization failed|Application database role must be restricted/);}
        finally {await db.pool.query(restore);}
      }
      assert.match((await start(adminEnv)).stdout,/READY/);
    });
    await t.test('021 execution intent and credential authority are checked at actual startup',async()=>{
      const version='021_subscription_execution_admission.sql';
      const checksum=(await db.pool.query('SELECT checksum FROM schema_migrations WHERE version=$1',[version])).rows[0].checksum;
      const adminEnv={ADMIN_DATABASE_URL:adminUrl.href};
      try {
        await db.pool.query("UPDATE schema_migrations SET version='fixture-withheld-021' WHERE version=$1",[version]);
        await denied(adminEnv);
        await db.pool.query("UPDATE schema_migrations SET version=$1,checksum='fixture-stale' WHERE version='fixture-withheld-021'",[version]);
        await denied(adminEnv);
        for(const file of ['least-privilege.sql','source-admin-privileges.sql']) {
          const client=await db.pool.connect();
          try {await assert.rejects(client.query(await readFile('deploy/'+file,'utf8')),/021/);}
          finally {await client.query('ROLLBACK');client.release();}
        }
      } finally {
        await db.pool.query("UPDATE schema_migrations SET version=$1,checksum=$2 WHERE version IN ($1,'fixture-withheld-021')",[version,checksum]);
      }
      const helper='public.subscription_dispatch_fixture(uuid,uuid,uuid,text,text[])';
      const cases=[
        ['GRANT EXECUTE ON FUNCTION '+helper+' TO source_admin','REVOKE EXECUTE ON FUNCTION '+helper+' FROM source_admin',adminEnv],
        ['GRANT EXECUTE ON FUNCTION '+helper+' TO PUBLIC','REVOKE EXECUTE ON FUNCTION '+helper+' FROM PUBLIC',{}],
        ['ALTER FUNCTION '+helper+' SET search_path=public','ALTER FUNCTION '+helper+' SET search_path=pg_catalog,pg_temp',{}],
        ['ALTER TABLE subscription_executions DISABLE TRIGGER subscription_execution_guard',
          'ALTER TABLE subscription_executions ENABLE TRIGGER subscription_execution_guard',{}],
        ['GRANT UPDATE(dispatch_id) ON subscription_executions TO source_admin',
          'REVOKE UPDATE(dispatch_id) ON subscription_executions FROM source_admin',adminEnv],
      ];
      for(const [change,restore,config] of cases) {
        await db.pool.query(change);
        try {await denied(config,/Database initialization failed|Application database role must be restricted/);}
        finally {await db.pool.query(restore);}
      }
      assert.match((await start(adminEnv)).stdout,/READY/);
    });
    await t.test('022 admission correction and checksum are checked at actual startup',async()=>{
      const version='022_execution_admission_safety.sql';
      const checksum=(await db.pool.query('SELECT checksum FROM schema_migrations WHERE version=$1',[version])).rows[0].checksum;
      const adminEnv={ADMIN_DATABASE_URL:adminUrl.href};
      try {
        await db.pool.query("UPDATE schema_migrations SET version='fixture-withheld-022' WHERE version=$1",[version]);
        await denied(adminEnv);
        await db.pool.query("UPDATE schema_migrations SET version=$1,checksum='fixture-stale' WHERE version='fixture-withheld-022'",[version]);
        await denied(adminEnv);
        for(const file of ['least-privilege.sql','source-admin-privileges.sql']) {
          const client=await db.pool.connect();
          try {await assert.rejects(client.query(await readFile('deploy/'+file,'utf8')),/022/);}
          finally {await client.query('ROLLBACK');client.release();}
        }
      } finally {
        await db.pool.query("UPDATE schema_migrations SET version=$1,checksum=$2 WHERE version IN ($1,'fixture-withheld-022')",[version,checksum]);
      }
      const admission='public.subscription_admit_fixture(uuid,uuid,uuid,uuid,uuid,text,text,boolean,integer,text[],boolean)';
      await db.pool.query('GRANT EXECUTE ON FUNCTION '+admission+' TO PUBLIC');
      try {await denied(adminEnv,/Database initialization failed|Application database role must be restricted/);}
      finally {await db.pool.query('REVOKE EXECUTE ON FUNCTION '+admission+' FROM PUBLIC');}
      assert.match((await start(adminEnv)).stdout,/READY/);
    });
    await t.test('023 monitoring checkpoint, read grants and isolated mutation boundary are enforced',async()=>{
      const version='023_subscription_monitoring.sql';
      const checksum=(await db.pool.query('SELECT checksum FROM schema_migrations WHERE version=$1',[version])).rows[0].checksum;
      const adminEnv={ADMIN_DATABASE_URL:adminUrl.href};
      await db.pool.query("UPDATE schema_migrations SET checksum='fixture-stale' WHERE version=$1",[version]);
      try {
        await denied(adminEnv);
        for(const file of ['least-privilege.sql','source-admin-privileges.sql']){
          const client=await db.pool.connect();
          try {await assert.rejects(client.query(await readFile('deploy/'+file,'utf8')),/023/);}
          finally {await client.query('ROLLBACK');client.release();}
        }
      } finally {
        await db.pool.query('UPDATE schema_migrations SET checksum=$2 WHERE version=$1',[version,checksum]);
      }
      const recovery='public.subscription_recover_fixture(uuid)';
      await db.pool.query('GRANT EXECUTE ON FUNCTION '+recovery+' TO gateway_runtime');
      try {await denied(adminEnv);}
      finally {await db.pool.query('REVOKE EXECUTE ON FUNCTION '+recovery+' FROM gateway_runtime');}
      await db.pool.query('GRANT SELECT (execution_id) ON public.subscription_execution_usage TO gateway_runtime');
      try {await denied(adminEnv);}
      finally {await db.pool.query('REVOKE SELECT (execution_id) ON public.subscription_execution_usage FROM gateway_runtime');}
      assert.match((await start(adminEnv)).stdout,/READY/);
    });
    await t.test('024 requires the exact migration and keeps observed evidence Admin-only',async()=>{
      const version='024_subscription_monitoring_safety.sql';
      const checksum=(await db.pool.query('SELECT checksum FROM schema_migrations WHERE version=$1',[version])).rows[0].checksum;
      const adminEnv={ADMIN_DATABASE_URL:adminUrl.href};
      try {
        await db.pool.query("UPDATE schema_migrations SET version='fixture-withheld-024' WHERE version=$1",[version]);
        await denied(adminEnv);
        await db.pool.query("UPDATE schema_migrations SET version=$1,checksum='fixture-stale' WHERE version='fixture-withheld-024'",[version]);
        await denied(adminEnv);
        for(const file of ['least-privilege.sql','source-admin-privileges.sql']){
          const client=await db.pool.connect();
          try {await assert.rejects(client.query(await readFile('deploy/'+file,'utf8')),/024/);}
          finally {await client.query('ROLLBACK');client.release();}
        }
      } finally {
        await db.pool.query("UPDATE schema_migrations SET version=$1,checksum=$2 WHERE version IN ($1,'fixture-withheld-024')",[version,checksum]);
      }
      await db.pool.query('GRANT SELECT (observed_outcome) ON public.subscription_execution_usage TO gateway_runtime');
      try {await denied(adminEnv);}
      finally {await db.pool.query('REVOKE SELECT (observed_outcome) ON public.subscription_execution_usage FROM gateway_runtime');}
      assert.match((await start(adminEnv)).stdout,/READY/);
    });
  } finally { await db.close(); }
});
