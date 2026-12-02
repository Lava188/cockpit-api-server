const assert=require('node:assert/strict');
const {test}=require('node:test');
const {createServer}=require('node:http');
const {randomUUID,randomBytes}=require('node:crypto');
const {readFile}=require('node:fs/promises');
const {execFile,spawn}=require('node:child_process');
const {promisify}=require('node:util');
const {Pool}=require('pg');
const {database,provision}=require('./helpers.cjs');
const {historicalSource}=require('./historical-source-fixture.cjs');
const run=promisify(execFile);
const startup=`import {createApp} from './dist/application.js';
const app=await createApp();try{await app.listen(0,'127.0.0.1');console.log('READY');}
catch{console.error('STARTUP DENIED');process.exitCode=1;}finally{await app.close();}`;

async function rows(pool,tables) {
  return Object.fromEntries(await Promise.all(tables.map(async table=>[table,
    (await pool.query('SELECT to_jsonb(t) AS row FROM public.'+table+' t ORDER BY to_jsonb(t)::text')).rows
  ])));
}

test('legacy deactivation across actual HTTP, service, restricted SQL and CLI boundaries',async t=>{
  let posts=0,app,db,admin,gateway;
  const upstream=createServer((req,res)=>{if(req.method==='POST')posts++;res.end('{}');});
  t.after(async()=>{try{await app?.close();await Promise.all([admin?.end(),gateway?.end()]);await db?.close();}
    finally{upstream.closeAllConnections();await new Promise(r=>upstream.close(r));}});
  await new Promise(r=>upstream.listen(0,'127.0.0.1',r));
  Object.assign(process.env,{NODE_ENV:'test',UPSTREAM_BASE_URL:'http://127.0.0.1:'+upstream.address().port+'/v1',
    UPSTREAM_API_KEY:'synthetic-transition-upstream',API_KEY_HASH_SECRET:'synthetic-transition-hmac-at-least-32-characters',
    ALLOWED_MODELS:'transition-model',RATE_LIMIT_RPM:'10000',ADMIN_LOGIN_LIMIT:'100'});
  db=await database({provisionRuntime:false});
  const pool=db.pool;
  const {bootstrapAdmin}=await import('../dist/admin/auth.js');
  const actor=(await bootstrapAdmin(pool,'transition@example.test','Synthetic-transition-password')).id;
  const {ConfigService}=await import('@nestjs/config');
  const {ApiKeysRepository}=await import('../dist/api-keys/api-keys.module.js');
  const keys=new ApiKeysRepository({pool},new ConfigService(process.env));
  const customer=await provision({get:()=>keys},pool,'Transition history');
  const other=await provision({get:()=>keys},pool,'Other history');
  const source=(await pool.query('SELECT source_id,id FROM source_assignments WHERE client_id=$1',[customer.clientId])).rows[0];
  const expired=await historicalSource(pool,{raw:'synthetic-expired-transition',expiresAt:'2020-01-01T00:00:00Z',status:'INVALID'});
  const password=randomBytes(24).toString('hex');
  await pool.query(`CREATE ROLE gateway_runtime LOGIN NOINHERIT PASSWORD '${password}';
    CREATE ROLE source_admin LOGIN NOINHERIT PASSWORD '${password}';CREATE ROLE transition_public LOGIN NOINHERIT PASSWORD '${password}'`);
  for(let i=0;i<2;i++) for(const script of ['least-privilege.sql','source-admin-privileges.sql']) await pool.query(await readFile('deploy/'+script,'utf8'));
  const url=role=>{const u=new URL(db.url);u.username=role;u.password=password;return u.href;};
  Object.assign(process.env,{DATABASE_URL:url('gateway_runtime'),ADMIN_DATABASE_URL:url('source_admin'),SOURCE_ADMIN_DATABASE_URL:url('source_admin')});
  admin=new Pool({connectionString:url('source_admin')});gateway=new Pool({connectionString:url('gateway_runtime')});
  const {createApp}=await import('../dist/application.js');app=await createApp();await app.listen(0,'127.0.0.1');
  const base=await app.getUrl();let token;
  async function http(method,path,body,key=token) {
    const r=await fetch(base+path,{method,headers:{...(key?{Authorization:'Bearer '+key}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:r.status,body:await r.json()};
  }
  token=(await http('POST','/admin/auth/login',{login:'transition@example.test',password:'Synthetic-transition-password'})).body.token;
  assert.ok(token);
  const customerPath='/admin/customers/'+customer.clientId;
  const disabled=[['POST',customerPath+'/entitlements'],['POST',customerPath+'/sources'],
    ['POST',customerPath+'/sources/import-and-assign'],['POST',customerPath+'/sources/'+source.id+'/replace'],
    ['POST',customerPath+'/sources/'+source.id+'/end'],['POST','/admin/sources/'+source.source_id+'/model-mappings'],
    ['PATCH','/admin/sources/'+source.source_id+'/model-mappings/'+randomUUID()]];
  const tables=['sources','source_assignments','source_model_mappings','entitlements','api_keys','api_requests','credit_ledger','credit_reservations','request_billing','billing_evidence','billing_resolutions','admin_audit_logs'];

  await t.test('seven deactivated routes and controlled import authenticate and preserve snapshots on rejection',async()=>{
    const before=await rows(pool,tables);
    for(const [method,path] of disabled) {
      for(const key of [null,'invalid-session',customer.raw]) assert.equal((await http(method,path,{unexpected:'no DTO processing'},key)).status,401,path);
      for(const body of [{}, {unexpected:true}]) assert.equal((await http(method,path,body)).status,503,path);
    }
    for(const key of [null,'invalid-session',customer.raw])
      assert.equal((await http('POST','/admin/sources',{unexpected:true},key)).status,401);
    for(const body of [{},{unexpected:true}])
      assert.equal((await http('POST','/admin/sources',body)).status,400);
    assert.deepEqual(await rows(pool,tables),before);
  });

  await t.test('direct service invocation rejects before validation, encryption, policy or transaction',async()=>{
    const fail=new Proxy({}, {get(){throw new Error('Forbidden dependency accessed');}});
    const {EntitlementManagement}=await import('../dist/catalog/entitlements.js');
    const {CatalogManagement}=await import('../dist/catalog/catalog.js');
    const {AdminManagement}=await import('../dist/admin/management.js');
    const {SourceAdminService}=await import('../dist/sources/sources.module.js');
    for(const [service,methods] of [
      [new EntitlementManagement(fail,fail),['grant']],
      [new CatalogManagement(fail,fail),['createMapping','updateMapping','mapping']],
      [new AdminManagement(fail,fail,fail,fail,fail),['assign','importAndAssign','replace','end']],
      [new SourceAdminService(fail,fail),['assign','replace','end']]
    ]) for(const method of methods) await assert.rejects(async()=>service[method](null,null,null,null),e=>e.getStatus()===503,method);
    assert.throws(()=>new AdminManagement(fail,fail,fail,fail,fail).importSource(null,{}),e=>e.getStatus()===400);
    assert.equal(SourceAdminService.prototype.importSource,undefined);
  });

  await t.test('restricted SQL and PUBLIC cannot invoke old mutations, direct DML or credential reads',async()=>{
    const publicPool=new Pool({connectionString:url('transition_public')});
    try {
      for(const connection of [admin,gateway,publicPool]) for(const query of [
        'SELECT public.subscription_grant_pending(NULL,NULL,NULL,NULL,NULL)',
        'SELECT public.catalog_set_mapping(NULL,NULL,NULL,NULL,NULL,NULL)',
        'INSERT INTO sources(id) VALUES(NULL)','UPDATE sources SET status=status WHERE false',
        'UPDATE sources SET updated_at=updated_at WHERE false','DELETE FROM sources WHERE false','TRUNCATE sources',
        'INSERT INTO source_assignments(id) VALUES(NULL)','UPDATE source_assignments SET ended_at=ended_at WHERE false',
        'UPDATE source_assignments SET ended_by=ended_by WHERE false','DELETE FROM source_assignments WHERE false',
        'SELECT credential,nonce,auth_tag,key_version,fingerprint FROM sources',
        'SELECT public.catalog_activate(NULL,NULL,NULL,NULL)','SELECT public.billing_recover(1)',
        'SELECT public.admit_request(NULL,NULL,NULL,NULL,NULL,NULL,NULL)'
      ]) await assert.rejects(connection.query(query),{code:'42501'},query);
      for(const connection of [gateway,publicPool]) await assert.rejects(connection.query('SELECT public.source_disable($1)',[source.source_id]),{code:'42501'});
    } finally {await publicPool.end();}
  });

  const cli=(command,arg=source.source_id,changes={})=>run(process.execPath,['dist/cli.js',command,arg],{env:{...process.env,...changes},timeout:8000});
  await t.test('disabled CLI exits with stdin held open and before any DB connection',async()=>{
    for(const command of ['source-import','source-assign','source-replace','source-end','billing-recover']) {
      // A blackhole TCP endpoint detects any attempted PostgreSQL connection.
      let connections=0;const net=require('node:net');const trap=net.createServer(s=>{connections++;s.destroy();});
      await new Promise(r=>trap.listen(0,'127.0.0.1',r));
      try {
        const trapUrl='postgresql://synthetic:synthetic@127.0.0.1:'+trap.address().port+'/postgres';
        const child=spawn(process.execPath,['dist/cli.js',command,'invalid'],{env:{...process.env,DATABASE_URL:trapUrl,SOURCE_ADMIN_DATABASE_URL:trapUrl,DATABASE_DIRECT_URL:trapUrl},stdio:['pipe','pipe','pipe']});
        let output='';child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>output+=b);
        const timer=setTimeout(()=>child.kill(),5000);
        const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});
        clearTimeout(timer);child.stdin.destroy();
        assert.equal(code,1,command);assert.equal(connections,0);assert.match(output,/Command failed|Command unavailable/);assert.doesNotMatch(output,/postgresql|synthetic/);
      } finally {await new Promise(r=>trap.close(r));}
    }
  });

  await t.test('retained CLI reads and containment validate the restricted connection without owner fallback',async()=>{
    assert.ok(JSON.parse((await cli('source-list')).stdout).some(s=>s.id===source.source_id));
    assert.ok(JSON.parse((await cli('source-assignments',customer.clientId)).stdout).some(s=>s.id===source.id));
    for(const changes of [{SOURCE_ADMIN_DATABASE_URL:''},{SOURCE_ADMIN_DATABASE_URL:db.url},{SOURCE_ADMIN_DATABASE_URL:url('gateway_runtime')}]) {
      await assert.rejects(cli('source-list','',changes),e=>e.code===1);
    }
    const auditBefore=(await rows(pool,['admin_audit_logs']));
    assert.deepEqual(JSON.parse((await cli('source-disable',expired.id)).stdout),{id:expired.id});
    assert.deepEqual(await rows(pool,['admin_audit_logs']),auditBefore); // Trusted CLI containment has no authenticated human actor.
  });

  const disablePath='/admin/sources/'+source.source_id+'/disable';
  await t.test('HTTP disable rolls back on Audit failure and safely handles unknown identities',async()=>{
    await pool.query(`CREATE FUNCTION public.reject_disable_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.action='source.disable' THEN RAISE EXCEPTION 'Synthetic audit failure'; END IF;RETURN NEW;END $$;
      CREATE TRIGGER reject_disable_audit BEFORE INSERT ON admin_audit_logs FOR EACH ROW EXECUTE FUNCTION public.reject_disable_audit()`);
    const before=await rows(pool,tables);
    try {assert.equal((await http('POST',disablePath,{})).status,503);assert.deepEqual(await rows(pool,tables),before);}
    finally {await pool.query('DROP TRIGGER reject_disable_audit ON admin_audit_logs');}
    assert.equal((await http('POST','/admin/sources/'+randomUUID()+'/disable',{})).status,404);
  });

  await t.test('concurrent HTTP disables wait on the real coverage lock and only change status/timestamp plus Audit',async()=>{
    const before=await rows(pool,tables),original=(await pool.query('SELECT * FROM sources WHERE id=$1',[source.source_id])).rows[0];
    const blocker=await pool.connect();const pending=[];
    try {
      await blocker.query('BEGIN');await blocker.query('SELECT pg_advisory_xact_lock(725190133)');
      pending.push(http('POST',disablePath,{}),http('POST',disablePath,{}));
      const deadline=Date.now()+7000;
      for(;;) {
        const found=await pool.query(`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
          AND query LIKE 'SELECT public.source_disable%' AND wait_event_type='Lock'
          AND cardinality(pg_blocking_pids(pid))>0`);
        if(found.rowCount===2)break;
        assert.ok(Date.now()<deadline,'Both disable calls must reach a PostgreSQL lock barrier');
        await new Promise(r=>setTimeout(r,10));
      }
      assert.deepEqual(await rows(pool,tables),before);
      await blocker.query('COMMIT');
      for(const result of await Promise.all(pending)) {assert.equal(result.status,201);assert.deepEqual(result.body,{id:source.source_id});}
    } finally {await blocker.query('ROLLBACK');blocker.release();await Promise.allSettled(pending);}
    const after=(await pool.query('SELECT * FROM sources WHERE id=$1',[source.source_id])).rows[0];
    assert.equal(after.status,'DISABLED');assert.ok(after.updated_at>=original.updated_at);
    assert.deepEqual({...after,status:original.status,updated_at:original.updated_at},original);
    for(const table of tables.filter(x=>!['sources','admin_audit_logs'].includes(x))) assert.deepEqual((await rows(pool,[table]))[table],before[table],table);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM admin_audit_logs WHERE action='source.disable'")).rows[0].n,2);
    const again=await admin.query('SELECT public.source_disable($1) AS id',[source.source_id]);assert.equal(again.rows[0].id,source.source_id);
    assert.deepEqual((await pool.query('SELECT * FROM sources WHERE id=$1',[source.source_id])).rows[0],after);
  });

  await t.test('historical GET metadata stays scoped and never returns credentials',async()=>{
    for(const path of ['/admin/sources','/admin/sources/'+source.source_id,customerPath+'/sources','/admin/sources/'+source.source_id+'/model-mappings','/admin/sources/approved-endpoints']) {
      const result=await http('GET',path);assert.equal(result.status,200,path);
      assert.doesNotMatch(JSON.stringify(result.body),/synthetic-transition-upstream|"credential"|"nonce"|"auth_tag"|"fingerprint"|"key_version"/);
    }
    const own=(await http('GET',customerPath+'/sources')).body.data;
    const theirs=(await http('GET','/admin/customers/'+other.clientId+'/sources')).body.data;
    assert.ok(own.some(a=>a.id===source.id));assert.ok(!theirs.some(a=>a.id===source.id));
  });

  await t.test('normal JSON/SSE/discovery remain unavailable with zero execution and financial writes',async()=>{
    const protectedTables=[...tables,'subscription_executions'];
    const before=await rows(pool,protectedTables);
    for(const stream of [false,true])assert.equal((await http('POST','/v1/responses',{model:'transition-model',input:'synthetic',stream},customer.raw)).status,503);
    assert.equal((await http('GET','/v1/models',undefined,customer.raw)).status,503);
    assert.equal((await http('GET','/v1/models',undefined,'invalid')).status,401);
    assert.equal(posts,0);assert.deepEqual(await rows(pool,protectedTables),before);
    const names=(await pool.query("SELECT tablename FROM pg_tables WHERE schemaname='public'")).rows.map(r=>r.tablename);
    for(const name of ['orders','allowance_units','inventory_claims','verified_payments','dedicated_allocations'])assert.ok(!names.includes(name));
  });

  await t.test('Customer disable, API Key revoke, logout and revoked sessions retain containment',async()=>{
    assert.equal((await http('PATCH','/admin/customers/'+other.clientId,{active:false})).status,200);
    assert.equal((await http('GET','/api/usage',undefined,other.raw)).status,401);
    assert.equal((await http('POST',customerPath+'/api-keys/'+customer.id+'/revoke',{})).status,201);
    assert.equal((await http('GET','/api/usage',undefined,customer.raw)).status,401);
    assert.equal((await http('POST','/admin/auth/logout',{})).status,201);
    for(const [method,path] of [...disabled,['POST',disablePath]])assert.equal((await http(method,path,{})).status,401);
  });
});
