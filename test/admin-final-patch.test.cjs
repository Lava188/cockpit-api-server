const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,randomBytes,createHash}=require('node:crypto');
const {readFile}=require('node:fs/promises');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {Pool}=require('pg');
const {database}=require('./helpers.cjs');
const hashToken=token=>createHash('sha256').update(token).digest('hex');
async function until(check,message) {
  for(let i=0;i<500;i++){const value=await check();if(value)return value;await new Promise(r=>setTimeout(r,10));}
  assert.fail(message);
}

test('Task 1.2 Final Patch: historical ownership, durable session revocation and effective ACLs',async t=>{
  Object.assign(process.env,{UPSTREAM_BASE_URL:'http://127.0.0.1:1/v1',UPSTREAM_API_KEY:'synthetic-unused',ALLOWED_MODELS:'model-a',API_KEY_HASH_SECRET:'synthetic-finalpatch-hash-secret-at-least-32-characters',RATE_LIMIT_RPM:'1000',ADMIN_LOGIN_LIMIT:'100',NODE_ENV:'test'});
  delete process.env.ADMIN_TRUST_PROXY;
  const db=await database({provisionRuntime:false});let app,adminPool,runtimePool;const password='Synthetic-finalpatch-password';
  const login='finalpatch@example.test';const rolePassword=randomBytes(24).toString('hex');
  const urlFor=role=>{const u=new URL(db.url);u.username=role;u.password=rolePassword;return u.href;};
  const scripts=await Promise.all(['deploy/least-privilege.sql','deploy/source-admin-privileges.sql'].map(p=>readFile(p,'utf8')));
  const grants=async()=>{for(const sql of scripts)await db.pool.query(sql);};
  let adminId,token,url,sourceAdmin,a,b,sourceA,assignmentA;
  async function http(path,method='GET',body,expected=200,auth=token) {
    const response=await fetch(url+path,{method,headers:{'Content-Type':'application/json',...(auth?{Authorization:'Bearer '+auth}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const result=await response.json();assert.equal(response.status,expected,JSON.stringify(result));return result;
  }
  const loginHttp=async(expected=201)=>http('/admin/auth/login','POST',{login,password},expected,null);
  const fresh=async name=>sourceAdmin.importSource({name,provider:'mock',baseUrl:process.env.UPSTREAM_BASE_URL,models:['model-a']},'synthetic-'+name);
  const unreversed=async()=>Number((await db.pool.query('SELECT count(*) FROM admin_sessions WHERE admin_id=$1 AND revoked_at IS NULL',[adminId])).rows[0].count);
  const disable=()=>db.pool.query('UPDATE admin_users SET active=false WHERE id=$1',[adminId]);
  const enable=()=>db.pool.query('UPDATE admin_users SET active=true WHERE id=$1',[adminId]);
  const assertRejected=token=>http('/admin/auth/me','GET',undefined,401,token);
  try {
    await db.pool.query(`CREATE ROLE gateway_runtime LOGIN NOINHERIT PASSWORD '${rolePassword}'`);
    await db.pool.query(`CREATE ROLE source_admin LOGIN NOINHERIT PASSWORD '${rolePassword}'`);
    await grants();await grants();
    adminPool=new Pool({connectionString:urlFor('source_admin')});runtimePool=new Pool({connectionString:urlFor('gateway_runtime')});
    Object.assign(process.env,{DATABASE_URL:urlFor('gateway_runtime'),ADMIN_DATABASE_URL:urlFor('source_admin'),SOURCE_ADMIN_DATABASE_URL:urlFor('source_admin')});
    const {bootstrapAdmin}=await import('../dist/admin/auth.js');adminId=(await bootstrapAdmin(db.pool,login,password)).id;
    const {createApp}=await import('../dist/application.js');app=await createApp();await app.listen(0,'127.0.0.1');url=await app.getUrl();token=(await loginHttp()).token;
    const {SourceAdminService}=await import('../dist/sources/sources.module.js');
    const {SourceCredentials}=await import('../dist/sources/credentials.js');
    const {UpstreamPolicy}=await import('../dist/sources/upstream-policy.js');
    sourceAdmin=new SourceAdminService(adminPool,new SourceCredentials(),new UpstreamPolicy());
    a=randomUUID();b=randomUUID();await db.pool.query("INSERT INTO clients(id,name) VALUES($1,'A'),($2,'B')",[a,b]);

    await t.test('fresh Source assigns and ended history permits only the same Customer',async()=>{
      sourceA=await fresh('historical-a');assignmentA=await sourceAdmin.assign(a,sourceA.id);
      await sourceAdmin.end(assignmentA.id);
      const before=(await db.pool.query('SELECT count(*) FROM source_assignments')).rows[0].count;
      const error=await http(`/admin/customers/${b}/sources`,'POST',{sourceId:sourceA.id},409);
      assert.equal(error.error.message,'Resource conflict');assert.ok(!JSON.stringify(error).includes(a));
      assert.equal((await db.pool.query('SELECT count(*) FROM source_assignments')).rows[0].count,before);
      assignmentA=await sourceAdmin.assign(a,sourceA.id);
      assert.equal((await db.pool.query('SELECT count(*) FROM source_assignments WHERE source_id=$1',[sourceA.id])).rows[0].count,'2');
    });
    await t.test('cross-Customer replacement rolls back the original assignment and audit',async()=>{
      const ownB=await fresh('historical-b');const assignedB=await sourceAdmin.assign(b,ownB.id);
      await sourceAdmin.end(assignmentA.id);
      const before=(await db.pool.query('SELECT count(*) FROM admin_audit_logs')).rows[0].count;
      await http(`/admin/customers/${b}/sources/${assignedB.id}/replace`,'POST',{sourceId:sourceA.id},409);
      assert.equal((await db.pool.query('SELECT ended_at FROM source_assignments WHERE id=$1',[assignedB.id])).rows[0].ended_at,null);
      assert.equal((await db.pool.query('SELECT count(*) FROM admin_audit_logs')).rows[0].count,before);
      // The common service also protects the trusted Developer CLI.
      const env={...process.env,DATABASE_DIRECT_URL:db.url};
      await assert.rejects(promisify(execFile)(process.execPath,['dist/cli.js','source-assign',b,sourceA.id],{env}),e=>e.code===1 && !e.stderr.includes(a));
      await assert.rejects(promisify(execFile)(process.execPath,['dist/cli.js','source-replace',assignedB.id,sourceA.id],{env}),e=>e.code===1);
      assert.equal((await db.pool.query('SELECT ended_at FROM source_assignments WHERE id=$1',[assignedB.id])).rows[0].ended_at,null);
    });
    await t.test('concurrent historical reassignment keeps the owner and rejects another Customer',async()=>{
      const blocker=await db.pool.connect();let pending;
      try {
        await blocker.query('BEGIN');await blocker.query('SELECT id FROM sources WHERE id=$1 FOR UPDATE',[sourceA.id]);
        pending=Promise.allSettled([sourceAdmin.assign(b,sourceA.id),sourceAdmin.assign(a,sourceA.id)]);
        await until(async()=>Number((await db.pool.query("SELECT count(*) FROM pg_stat_activity WHERE query LIKE 'SELECT id FROM sources%' AND wait_event_type='Lock'")).rows[0].count)===2,'Both assignment attempts must wait on the Source lock');
        await blocker.query('COMMIT');const results=await pending;
        assert.equal(results[0].status,'rejected');assert.equal(results[0].reason.getStatus(),409);assert.equal(results[1].status,'fulfilled');
        assignmentA=results[1].value;
        assert.equal((await db.pool.query('SELECT client_id FROM source_assignments WHERE source_id=$1 AND ended_at IS NULL',[sourceA.id])).rows[0].client_id,a);
      } finally {await blocker.query('ROLLBACK');blocker.release();if(pending)await pending;}
    });
    await t.test('assignment waiter sees ownership history committed during the Source lock wait',async()=>{
      const freshSource=await fresh('waiter-history'),blocker=await db.pool.connect();let pending;
      try {
        await blocker.query('BEGIN');const pid=(await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
        await blocker.query('SELECT id FROM sources WHERE id=$1 FOR UPDATE',[freshSource.id]);
        await blocker.query("INSERT INTO source_assignments(id,client_id,source_id,created_by,ended_at,ended_by) VALUES($1,$2,$3,'legacy-fixture',now(),'legacy-fixture')",[randomUUID(),a,freshSource.id]);
        pending=Promise.allSettled([sourceAdmin.assign(b,freshSource.id)]);
        await until(async()=>(await db.pool.query("SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid)) AND query LIKE 'SELECT id FROM sources%'",[pid])).rowCount,'The new Customer assignment must wait for the uncommitted historical owner');
        await blocker.query('COMMIT');const [result]=await pending;assert.equal(result.status,'rejected');assert.equal(result.reason.getStatus(),409);
        await sourceAdmin.assign(a,freshSource.id);
      } finally {await blocker.query('ROLLBACK');blocker.release();if(pending)await pending;}
    });
    await t.test('CLI and HTTP Inventory derive never/current/previous states consistently',async()=>{
      const never=await fresh('never-assigned'),used=await fresh('previously-assigned');const assignment=await sourceAdmin.assign(a,used.id);await sourceAdmin.end(assignment.id);
      const cli=JSON.parse((await promisify(execFile)(process.execPath,['dist/cli.js','source-list'],{env:{...process.env,DATABASE_DIRECT_URL:db.url}})).stdout);
      const httpRows=(await http('/admin/sources')).data;
      for(const [id,state,available,assigned] of [[never.id,'NEVER_ASSIGNED',true,false],[sourceA.id,'CURRENTLY_ASSIGNED',false,true],[used.id,'PREVIOUSLY_ASSIGNED',false,false]]){
        for(const rows of [cli,httpRows]){const row=rows.find(x=>x.id===id);assert.equal(row.allocation_state,state);assert.equal(row.available,available);assert.equal(row.assigned,assigned);assert.equal(row.ever_assigned,state!=='NEVER_ASSIGNED');assert.equal(row.history_conflict,false);}
      }
      const available=(await http('/admin/sources?available=true')).data;
      assert.ok(available.some(x=>x.id===never.id));assert.ok(!available.some(x=>x.id===used.id));
      assert.ok(!(await http('/admin/sources/'+used.id)).available);
      await sourceAdmin.assign(a,used.id); // Previously assigned does not forbid the same owner.
    });
    await t.test('legacy multi-Customer history fails closed for assign, routing and admission',async()=>{
      const legacy=await fresh('legacy-mixed');const old=await sourceAdmin.assign(a,legacy.id);await sourceAdmin.end(old.id);
      const active=randomUUID();await db.pool.query("INSERT INTO source_assignments(id,client_id,source_id,created_by) VALUES($1,$2,$3,'legacy-fixture')",[active,b,legacy.id]);
      const detail=await http('/admin/sources/'+legacy.id);assert.equal(detail.history_conflict,true);assert.equal(detail.available,false);
      const {SourceSelectionService}=await import('../dist/sources/sources.module.js');const selection=new SourceSelectionService({pool:runtimePool});
      assert.notEqual((await selection.select(b,'model-a')).id,legacy.id);
      // Unique model ensures catalog/selection cannot silently use a different fixture.
      await db.pool.query("UPDATE sources SET supported_models=ARRAY['legacy-model'] WHERE id=$1",[legacy.id]);
      await assert.rejects(selection.select(b,'legacy-model'),e=>e.getStatus()===503);assert.ok(!(await selection.catalog(b)).data.some(m=>m.id==='legacy-model'));
      const keyId=randomUUID();await db.pool.query('INSERT INTO api_keys(id,client_id,key_hash) VALUES($1,$2,$3)',[keyId,b,randomBytes(32).toString('hex')]);
      await assert.rejects(runtimePool.query("SELECT public.admit_request($1,$2,$3,'/v1/responses','legacy-model',$4,$5)",[randomUUID(),b,keyId,legacy.id,active]),/permission denied/);
      await sourceAdmin.end(active);
      for(const customer of [a,b])await assert.rejects(sourceAdmin.assign(customer,legacy.id),e=>e.getStatus()===409);
    });
    await t.test('disabling revokes multiple sessions permanently and re-enable requires new login',async()=>{
      const sessions=[token,(await loginHttp()).token,(await loginHttp()).token];
      for(const session of sessions)assert.equal((await http('/admin/auth/me','GET',undefined,200,session)).id,adminId);
      await disable();assert.equal(await unreversed(),0);
      const version=(await db.pool.query('SELECT session_version FROM admin_users WHERE id=$1',[adminId])).rows[0].session_version;assert.equal(version,'1');
      const revoked=(await db.pool.query('SELECT token_hash,revoked_at FROM admin_sessions WHERE admin_id=$1',[adminId])).rows;
      for(const session of sessions){await assertRejected(session);assert.ok(revoked.find(x=>x.token_hash===hashToken(session)).revoked_at);}
      await enable();for(const session of sessions)await assertRejected(session);
      token=(await loginHttp()).token;assert.equal((await http('/admin/auth/me')).id,adminId);
    });
    await t.test('login waits behind uncommitted disable then creates no stale session',async()=>{
      const blocker=await db.pool.connect();let pending;
      const before=await db.pool.query('SELECT count(*) FROM admin_sessions WHERE admin_id=$1',[adminId]);
      try {
        await blocker.query('BEGIN');const pid=(await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
        await blocker.query('UPDATE admin_users SET active=false WHERE id=$1',[adminId]);
        pending=loginHttp(401);
        await until(async()=>(await db.pool.query("SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid)) AND query LIKE 'SELECT public.issue_admin_session%'",[pid])).rowCount,'Issuance must wait for the Admin disable lock');
        await blocker.query('COMMIT');await pending;
        assert.equal(await unreversed(),0);assert.equal((await db.pool.query('SELECT count(*) FROM admin_sessions WHERE admin_id=$1',[adminId])).rows[0].count,before.rows[0].count);
      }finally{await blocker.query('ROLLBACK');blocker.release();if(pending)await pending;}
      await enable();token=(await loginHttp()).token;
    });
    await t.test('disable waits behind issuance and revokes the just-issued session at commit',async()=>{
      const blocker=await db.pool.connect(),disabler=await db.pool.connect();let pending,disabling;
      try {
        await db.pool.query(`CREATE FUNCTION public.test_session_barrier() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(725190099); RETURN NEW; END $$`);
        await db.pool.query('CREATE TRIGGER test_session_barrier BEFORE INSERT ON admin_sessions FOR EACH ROW EXECUTE FUNCTION public.test_session_barrier()');
        await blocker.query('BEGIN');await blocker.query('SELECT pg_advisory_xact_lock(725190099)');const blockPid=(await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
        pending=loginHttp();
        const issuer=await until(async()=>(await db.pool.query("SELECT pid FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid)) AND query LIKE 'SELECT public.issue_admin_session%'",[blockPid])).rows[0],'Issuance must reach the barrier with its Admin row lock');
        const disablePid=(await disabler.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
        disabling=disabler.query('UPDATE admin_users SET active=false WHERE id=$1',[adminId]);
        await until(async()=>(await db.pool.query('SELECT $1=ANY(pg_blocking_pids($2)) AS blocked',[issuer.pid,disablePid])).rows[0].blocked,'Disable must wait for the issuing transaction');
        await blocker.query('COMMIT');const session=await pending;await disabling;
        assert.equal(await unreversed(),0);await enable();await assertRejected(session.token);
        assert.ok((await db.pool.query('SELECT revoked_at FROM admin_sessions WHERE token_hash=$1',[hashToken(session.token)])).rows[0].revoked_at);
      } finally {await blocker.query('ROLLBACK');blocker.release();if(pending)await pending;if(disabling)await disabling;disabler.release();await db.pool.query('DROP TRIGGER IF EXISTS test_session_barrier ON admin_sessions');await db.pool.query('DROP FUNCTION IF EXISTS public.test_session_barrier()');}
      token=(await loginHttp()).token;
    });
    await t.test('verification before a disable/re-enable cycle cannot issue a fresh stale session',async()=>{
      const {AdminDatabase}=await import('../dist/admin/database.js');const pool=app.get(AdminDatabase).pool;
      const query=pool.query;let ready,release;
      const verified=new Promise(r=>ready=r),gate=new Promise(r=>release=r);
      pool.query=async function(sql,...args){if(typeof sql==='string' && sql.startsWith('SELECT public.issue_admin_session')){ready();await gate;}return query.call(this,sql,...args);};
      let pending;
      try{pending=loginHttp(401);await verified;await disable();await enable();release();await pending;assert.equal(await unreversed(),0);}
      finally{release();pool.query=query;if(pending)await pending;}
      token=(await loginHttp()).token;await http('/admin/auth/me');
    });
    await t.test('grants remove excessive table, column and PUBLIC access and are repeatable',async()=>{
      await db.pool.query('CREATE ROLE unrelated_role NOLOGIN');await db.pool.query('CREATE SCHEMA unrelated_schema');await db.pool.query('CREATE TABLE unrelated_schema.unrelated_table(id int)');
      await db.pool.query('GRANT USAGE ON SCHEMA unrelated_schema TO unrelated_role');await db.pool.query('GRANT SELECT ON unrelated_schema.unrelated_table TO unrelated_role');
      const unrelated=async()=> (await db.pool.query("SELECT n.nspacl::text AS schema_acl,c.relacl::text AS table_acl FROM pg_namespace n JOIN pg_class c ON c.relnamespace=n.oid WHERE n.nspname='unrelated_schema' AND c.relname='unrelated_table'")).rows[0];const original=await unrelated();
      await db.pool.query('GRANT SELECT ON sources TO source_admin');await db.pool.query('GRANT SELECT(credential,nonce,auth_tag,fingerprint,key_version) ON sources TO source_admin');await db.pool.query('GRANT SELECT(key_hash) ON api_keys TO source_admin');
      await db.pool.query('GRANT UPDATE(action) ON admin_audit_logs TO source_admin');await db.pool.query('GRANT UPDATE(status) ON api_requests TO source_admin');
      await db.pool.query('GRANT UPDATE(status) ON sources TO gateway_runtime');await db.pool.query('GRANT SELECT(password_hash) ON admin_users TO gateway_runtime');
      await db.pool.query('GRANT INSERT ON admin_sessions TO source_admin');await db.pool.query('GRANT SELECT(nonce) ON sources TO PUBLIC');await db.pool.query('GRANT UPDATE(role) ON admin_users TO PUBLIC');
      const {AdminDatabase}=await import('../dist/admin/database.js');const unsafe=new AdminDatabase({get:()=>urlFor('source_admin')});
      try{await assert.rejects(unsafe.onModuleInit(),/restricted/);}finally{await unsafe.onModuleDestroy();}
      await grants();await grants();assert.deepEqual(await unrelated(),original);
      const checked=new AdminDatabase({get:()=>urlFor('source_admin')});try{await checked.onModuleInit();}finally{await checked.onModuleDestroy();}
      // A lone excessive read grant must also fail startup, without audit/user write grants.
      await db.pool.query('GRANT SELECT(credential) ON sources TO source_admin');
      const reader=new AdminDatabase({get:()=>urlFor('source_admin')});try{await assert.rejects(reader.onModuleInit(),/column privileges mismatch/);}finally{await reader.onModuleDestroy();}
      await grants();
      for(const column of ['credential','nonce','auth_tag','fingerprint','key_version'])await assert.rejects(adminPool.query(`SELECT ${column} FROM sources LIMIT 1`),e=>e.code==='42501');
      for(const sql of ['SELECT key_hash FROM api_keys LIMIT 1','UPDATE api_requests SET status=status WHERE false','UPDATE admin_audit_logs SET action=action WHERE false','DELETE FROM admin_audit_logs WHERE false','UPDATE admin_users SET role=role WHERE false','INSERT INTO admin_sessions(id) VALUES(NULL)',"SELECT public.admit_request(NULL,NULL,NULL,NULL,NULL,NULL,NULL)",'CREATE TABLE public.forbidden(id int)'])await assert.rejects(adminPool.query(sql),e=>e.code==='42501');
      for(const sql of ['UPDATE sources SET status=status WHERE false','UPDATE source_assignments SET ended_at=now() WHERE false','SELECT password_hash FROM admin_users','SELECT token_hash FROM admin_sessions','SELECT metadata FROM admin_audit_logs',"SELECT public.issue_admin_session(NULL,NULL,NULL,NULL,NULL,NULL)",'CREATE TEMP TABLE forbidden(id int)'])await assert.rejects(runtimePool.query(sql),e=>e.code==='42501');
      assert.ok((await runtimePool.query('SELECT credential,nonce,auth_tag,key_version FROM sources LIMIT 1')).rows[0]);
      assert.ok((await adminPool.query('SELECT password_hash FROM admin_users LIMIT 1')).rows[0]);
      // Redundant direct column grants are removed even when no table grant exists.
      const acl=(await db.pool.query("SELECT attacl::text AS acl FROM pg_attribute WHERE attrelid='public.sources'::regclass AND attname='credential'")).rows[0].acl;assert.ok(!acl || !acl.includes('source_admin=r'));
    });
    await t.test('privilege setup removes or explicitly rejects excess access from another grantor',async()=>{
      await db.pool.query('CREATE ROLE patch_grantor NOLOGIN');
      await db.pool.query('GRANT UPDATE(status) ON sources TO patch_grantor WITH GRANT OPTION');
      const c=await db.pool.connect();let setupError;
      try {
        await c.query('BEGIN');await c.query('SET LOCAL ROLE patch_grantor');await c.query('GRANT UPDATE(status) ON public.sources TO gateway_runtime');await c.query('COMMIT');
        try{await c.query(scripts[0]);}catch(error){setupError=error;await c.query('ROLLBACK');}
        if(setupError){assert.match(setupError.message,/Unexpected application privileges/);}
        else{await assert.rejects(runtimePool.query('UPDATE sources SET status=status WHERE false'),e=>e.code==='42501');}
        // Cleanup belongs to this test fixture, not to the privilege script.
        await c.query('BEGIN');await c.query('SET LOCAL ROLE patch_grantor');await c.query('REVOKE UPDATE(status) ON public.sources FROM gateway_runtime');await c.query('COMMIT');
      }finally{await c.query('ROLLBACK');c.release();}
      await db.pool.query('REVOKE UPDATE(status) ON sources FROM patch_grantor');await db.pool.query('DROP ROLE patch_grantor');
      await grants();await assert.rejects(runtimePool.query('UPDATE sources SET status=status WHERE false'),e=>e.code==='42501');
    });
    await t.test('unexpected CREATE in unrelated schemas is rejected without modifying those schemas',async()=>{
      await db.pool.query('GRANT CREATE ON SCHEMA unrelated_schema TO source_admin');
      const {AdminDatabase}=await import('../dist/admin/database.js');const unsafe=new AdminDatabase({get:()=>urlFor('source_admin')});try{await assert.rejects(unsafe.onModuleInit(),/restricted/);}finally{await unsafe.onModuleDestroy();}
      const c=await db.pool.connect();try{await assert.rejects(c.query(scripts[1]),/Unexpected schema creation/);}finally{await c.query('ROLLBACK');c.release();}
      assert.equal((await db.pool.query("SELECT has_schema_privilege('source_admin','unrelated_schema','CREATE') AS allowed")).rows[0].allowed,true);
      await db.pool.query('REVOKE CREATE ON SCHEMA unrelated_schema FROM source_admin');await grants();
    });
    await t.test('new elevated functions have hardened search paths and no PUBLIC execution',async()=>{
      await db.pool.query('CREATE ROLE patch_untrusted NOLOGIN');
      for(const name of ['public.issue_admin_session(uuid,uuid,text,timestamptz,text,bigint)','public.revoke_admin_sessions_on_disable()','public.admit_request(uuid,uuid,uuid,text,text,uuid,uuid)']){
        assert.equal((await db.pool.query("SELECT has_function_privilege('patch_untrusted',$1,'EXECUTE') AS allowed",[name])).rows[0].allowed,false);
        const proc=(await db.pool.query('SELECT prosecdef,proconfig FROM pg_proc WHERE oid=$1::regprocedure',[name])).rows[0];assert.equal(proc.prosecdef,true);assert.ok(proc.proconfig.some(v=>v==='search_path=pg_catalog, pg_temp' || v==='search_path=pg_catalog,pg_temp'));
      }
    });
  }finally{if(app)await app.close();if(adminPool)await adminPool.end();if(runtimePool)await runtimePool.end();await db.close();}
});
