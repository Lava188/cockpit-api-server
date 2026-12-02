const {test}=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {randomBytes,randomUUID}=require('node:crypto');
const {readFile}=require('node:fs/promises');
const {spawn}=require('node:child_process');
const {database,billableFixture,mapBillableSources}=require('./helpers.cjs');
const {Pool}=require('pg');

test('Task 1.2 protected administration on restricted database pools',async t=>{
  const seen=[];let releaseStream;
  async function mock(label) {
    const server=http.createServer(async(req,res)=>{
      let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);
      seen.push({label,key:req.headers.authorization,model:body.model,path:req.url});
      if(body.stream){res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: {"type":"response.created"}\n\n');await new Promise(r=>{releaseStream=r;});res.end('data: {"type":"response.completed","response":{"usage":{"input_tokens":2,"output_tokens":1,"total_tokens":3}}}\n\n');}
      else {res.setHeader('content-type','application/json');res.end(JSON.stringify({status:'completed',output_text:'synthetic response',usage:{input_tokens:2,output_tokens:1,total_tokens:3}}));}
    });
    await new Promise(r=>server.listen(0,'127.0.0.1',r));return {server,base:`http://127.0.0.1:${server.address().port}/v1`};
  }
  const codex=await mock('codex'),anti=await mock('antigravity');
  Object.assign(process.env,{UPSTREAM_BASE_URL:codex.base,UPSTREAM_API_KEY:'synthetic-legacy-unused',ALLOWED_MODELS:'codex-mock,antigravity-mock',API_KEY_HASH_SECRET:'synthetic-admin-test-hash-secret-32-characters',RATE_LIMIT_RPM:'10000',ADMIN_LOGIN_LIMIT:'10',ADMIN_SESSION_TTL_SECONDS:'3600',NODE_ENV:'test'});
  delete process.env.ADMIN_TRUST_PROXY;
  const db=await database({provisionRuntime:false});let app,adminPool,runtimePool;
  const password='Synthetic-password-for-test-only';let adminId,token,customer,key,key2,sourceA,sourceB,assignmentA,assignmentB,replacement;
  const poolPassword=randomBytes(24).toString('hex');
  const roleUrl=role=>{const u=new URL(db.url);u.username=role;u.password=poolPassword;return u.href;};
  const cli=(args,input)=>new Promise(resolve=>{const child=spawn(process.execPath,['dist/cli.js',...args],{env:{...process.env,DATABASE_DIRECT_URL:db.url},stdio:['pipe','pipe','pipe']});let stdout='',stderr='';child.stdout.on('data',b=>stdout+=b);child.stderr.on('data',b=>stderr+=b);child.on('close',code=>resolve({code,stdout,stderr}));child.stdin.end(input);});
  let url;
  async function request(path,method='GET',body,auth=token,expected=200) {
    const res=await fetch(url+path,{method,headers:{'Content-Type':'application/json',...(auth?{Authorization:'Bearer '+auth}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const value=await res.json();assert.equal(res.status,expected,`${method} ${path}: ${JSON.stringify(value)}`);assert.equal(res.headers.get('cache-control'),'no-store');return value;
  }
  const importBody=(name,apiKey,model='codex-mock',baseUrl=codex.base)=>({name,provider:'mock',baseUrl,apiKey,models:[model]});
  const count=async table=>Number((await db.pool.query(`SELECT count(*) FROM ${table}`)).rows[0].count);
  try {
    await db.pool.query(`CREATE ROLE gateway_runtime LOGIN NOINHERIT PASSWORD '${poolPassword}'`);
    await db.pool.query(`CREATE ROLE source_admin LOGIN NOINHERIT PASSWORD '${poolPassword}'`);
    await db.pool.query(await readFile('deploy/least-privilege.sql','utf8'));
    await db.pool.query(await readFile('deploy/source-admin-privileges.sql','utf8'));
    adminPool=new Pool({connectionString:roleUrl('source_admin')});runtimePool=new Pool({connectionString:roleUrl('gateway_runtime')});
    Object.assign(process.env,{DATABASE_URL:roleUrl('gateway_runtime'),ADMIN_DATABASE_URL:roleUrl('source_admin'),SOURCE_INTERNAL_ENDPOINTS:JSON.stringify([codex,anti].map(x=>({baseUrl:x.base,addresses:['127.0.0.1']})))});
    await t.test('bootstrap CLI accepts stdin only and serializes concurrent initial accounts',async()=>{
      const attempts=await Promise.all([cli(['admin-bootstrap','Operator@Example.test'],password+'\n'),cli(['admin-bootstrap','second@example.test'],password+'\n')]);
      assert.deepEqual(attempts.map(x=>x.code).sort(),[0,1]);
      const row=(await db.pool.query('SELECT * FROM admin_users')).rows[0];adminId=row.id;
      assert.match(row.password_hash,/^\$argon2id\$v=19\$m=65536,t=3,p=1\$/);
      assert.notEqual(row.password_hash,password);
      assert.equal((await cli(['admin-bootstrap','third@example.test'],password)).code,1);
      assert.equal((await cli(['admin-bootstrap','fourth@example.test',password],password)).code,1);
      for(const r of attempts){assert.ok(!r.stdout.includes(password));assert.ok(!r.stderr.includes(password));assert.ok(!r.stdout.includes('argon2'));}
    });
    const {createApp}=await import('../dist/application.js');app=await createApp();await app.listen(0,'127.0.0.1');url=await app.getUrl();
    const login=(await db.pool.query('SELECT login FROM admin_users')).rows[0].login;
    await t.test('login, generic failures, opaque session storage and protected endpoints',async()=>{
      const unknown=await request('/admin/auth/login','POST',{login:'unknown@example.test',password},null,401);
      const wrong=await request('/admin/auth/login','POST',{login,password:'wrong-but-long-password'},null,401);assert.deepEqual(unknown,wrong);
      const session=await request('/admin/auth/login','POST',{login:login.toUpperCase(),password},null,201);token=session.token;assert.match(token,/^adm_[A-Za-z0-9_-]{43}$/);
      const row=(await db.pool.query('SELECT * FROM admin_sessions')).rows[0];assert.notEqual(row.token_hash,token);assert.equal(row.token_hash.length,64);
      assert.equal((await request('/admin/auth/me')).id,adminId);
      const id=randomUUID(),customerPath='/admin/customers/'+id;
      const routes=[['GET','/admin/auth/me'],['POST','/admin/auth/logout'],['POST','/admin/customers'],['GET','/admin/customers'],['GET',customerPath],['PATCH',customerPath],
        ['POST',customerPath+'/api-keys'],['GET',customerPath+'/api-keys'],['POST',customerPath+'/api-keys/'+id+'/revoke'],
        ['POST','/admin/sources'],['GET','/admin/sources'],['GET','/admin/sources/approved-endpoints'],['GET','/admin/sources/'+id],['POST','/admin/sources/'+id+'/disable'],
        ['GET',customerPath+'/sources'],['POST',customerPath+'/sources'],['POST',customerPath+'/sources/import-and-assign'],['POST',customerPath+'/sources/'+id+'/replace'],['POST',customerPath+'/sources/'+id+'/end'],
        ['GET','/admin/usage'],['GET',customerPath+'/usage'],['GET','/admin/audit-logs']];
      for(const [method,path] of routes)await request(path,method,method==='GET'?undefined:{},null,401);
      await request('/admin/customers','GET',undefined,'invalid',401);
      await request('/v1/models','GET',undefined,token,401);
    });
    await t.test('customer create/read/search/pagination/update and strict validation',async()=>{
      customer=await request('/admin/customers','POST',{name:'Multi product customer'},token,201);
      const other=await request('/admin/customers','POST',{name:'Other customer'},token,201);
      assert.equal((await request('/admin/customers/'+customer.id)).name,customer.name);
      const result=await request('/admin/customers?search=Multi&limit=1&offset=0');assert.equal(result.data.length,1);assert.equal(result.data[0].id,customer.id);
      await request('/admin/customers/'+customer.id,'PATCH',{name:'Renamed customer'});
      for(const path of ['/admin/customers/not-a-uuid','/admin/customers?limit=101','/admin/customers?active=no','/admin/customers?actor=forged'])await request(path,'GET',undefined,token,400);
      for(const body of [{name:'bad',role:'ADMIN'},{name:''},{name:'bad',actor:'forged'}])await request('/admin/customers','POST',body,token,400);
      await request('/admin/customers','POST',{name:'x'.repeat(33000)},token,413);
      customer.other=other.id;
    });
    await t.test('multiple customer keys, one-time plaintext and ownership enforcement',async()=>{
      key=await request(`/admin/customers/${customer.id}/api-keys`,'POST',{label:'Universal technical key'},token,201);
      key2=await request(`/admin/customers/${customer.id}/api-keys`,'POST',{expiresAt:new Date(Date.now()+3600000).toISOString()},token,201);
      assert.match(key.apiKey,/^gw_/);assert.notEqual(key.apiKey,key2.apiKey);
      const listing=await request(`/admin/customers/${customer.id}/api-keys`);assert.equal(listing.data.length,2);assert.ok(!JSON.stringify(listing).includes(key.apiKey));assert.ok(!JSON.stringify(listing).includes('key_hash'));
      await request('/admin/customers','GET',undefined,key.apiKey,401);
      await request(`/admin/customers/${customer.other}/api-keys/${key.id}/revoke`,'POST',{},token,404);
      await request(`/admin/customers/${customer.id}/api-keys`,'POST',{expiresAt:'yesterday'},token,400);
    });
    await t.test('source import, safe approved choices, encryption, duplicate and URL controls',async()=>{
      const before=seen.length;
      sourceA=await request('/admin/sources','POST',importBody('Codex Source','synthetic-codex-source-a'),token,201);
      sourceB=await request('/admin/sources','POST',importBody('Antigravity Source','synthetic-antigravity-source','antigravity-mock',anti.base),token,201);
      assert.equal(seen.length,before);
      await request('/admin/sources','POST',importBody('Duplicate','synthetic-codex-source-a'),token,409);
      await request('/admin/sources','POST',importBody('Unsafe','synthetic-unsafe','codex-mock','http://unapproved.invalid/v1'),token,400);
      await request('/admin/sources','POST',{...importBody('Forged','synthetic-forged'),source_type:'EXTERNAL_PURCHASED'},token,400);
      const choices=await request('/admin/sources/approved-endpoints');assert.equal(choices.data.length,2);assert.ok(!JSON.stringify(choices).includes('addresses'));
      const detail=await request('/admin/sources/'+sourceA.id);assert.equal(detail.source_type,'MANUAL');assert.equal(detail.assignment_mode,'DEDICATED');assert.equal(detail.available,true);
      for(const field of ['credential','nonce','auth_tag','fingerprint','key_version','apiKey'])assert.ok(!(field in detail));
      const row=(await db.pool.query('SELECT * FROM sources WHERE id=$1',[sourceA.id])).rows[0];assert.ok(!row.credential.includes(Buffer.from('synthetic-codex-source-a')));
      const {SourceCredentials}=await import('../dist/sources/credentials.js');assert.equal(new SourceCredentials().decrypt(row),'synthetic-codex-source-a');
      const result=await request('/admin/sources?name=Codex&provider=mock&sourceType=MANUAL&model=codex-mock&status=ACTIVE&available=true&assigned=false&limit=1');assert.equal(result.data[0].id,sourceA.id);
    });
    await t.test('two dedicated sources, same customer key, correct endpoint/credential and usage attribution',async()=>{
      assignmentA=await request(`/admin/customers/${customer.id}/sources`,'POST',{sourceId:sourceA.id,priority:50},token,201);
      assignmentB=await request(`/admin/customers/${customer.id}/sources`,'POST',{sourceId:sourceB.id},token,201);
      await billableFixture(db.pool,customer.id,['codex-mock','antigravity-mock']);
      for(const [model,source,assignment,label,secret] of [['codex-mock',sourceA,assignmentA,'codex','synthetic-codex-source-a'],['antigravity-mock',sourceB,assignmentB,'antigravity','synthetic-antigravity-source']]){
        const res=await fetch(url+'/v1/responses',{method:'POST',headers:{Authorization:'Bearer '+key.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model,input:'Synthetic text'})});assert.equal(res.status,200);await res.text();
        assert.deepEqual(seen.at(-1),{label,key:'Bearer '+secret,model,path:'/v1/responses'});
        const usage=(await request('/admin/usage?sourceId='+source.id)).data[0];assert.equal(usage.client_id,customer.id);assert.equal(usage.api_key_id,key.id);assert.equal(usage.source_assignment_id,assignment.id);assert.equal(usage.total_tokens,'3');
      }
      const usage=await request(`/admin/customers/${customer.id}/usage?apiKeyId=${key.id}&status=completed`);assert.equal(usage.data.length,2);
      const own=await request('/api/usage','GET',undefined,key.apiKey);assert.equal(own.data.length,2);
      const otherKey=await request(`/admin/customers/${customer.other}/api-keys`,'POST',{},token,201);
      assert.equal((await request('/api/usage','GET',undefined,otherKey.apiKey)).data.length,0);
    });
    await t.test('assignment conflicts, ownership and replacement rollback preserve original state',async()=>{
      const auditCount=await count('admin_audit_logs');
      await request(`/admin/customers/${customer.id}/sources/${assignmentA.id}/replace`,'POST',{sourceId:sourceB.id},token,409);
      await request(`/admin/customers/${customer.other}/sources/${assignmentA.id}/replace`,'POST',{sourceId:sourceB.id},token,404);
      await request(`/admin/customers/${customer.other}/sources/${assignmentA.id}/end`,'POST',{},token,404);
      assert.equal(await count('admin_audit_logs'),auditCount);
      assert.equal((await db.pool.query('SELECT ended_at FROM source_assignments WHERE id=$1',[assignmentA.id])).rows[0].ended_at,null);
      replacement=await request('/admin/sources','POST',importBody('Codex Replacement','synthetic-codex-replacement'),token,201);
      await mapBillableSources(db.pool);
      const next=await request(`/admin/customers/${customer.id}/sources/${assignmentA.id}/replace`,'POST',{sourceId:replacement.id},token,201);assignmentA=next;
      await request('/v1/responses','POST',{input:'Synthetic text',model:'codex-mock'},key.apiKey,200);
      assert.equal(seen.at(-1).key,'Bearer synthetic-codex-replacement');
      const rows=(await request(`/admin/customers/${customer.id}/sources`)).data;assert.equal(rows.find(x=>x.id===assignmentB.id).ended_at,null);
      const exclusive=await request('/admin/sources','POST',importBody('Concurrent','synthetic-concurrent'),token,201);
      const results=await Promise.all([customer.id,customer.other].map(id=>fetch(url+`/admin/customers/${id}/sources`,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({sourceId:exclusive.id})})));
      assert.deepEqual(results.map(x=>x.status).sort(),[201,409]);
      assert.equal((await db.pool.query('SELECT count(*) FROM source_assignments WHERE source_id=$1 AND ended_at IS NULL',[exclusive.id])).rows[0].count,'1');
    });
    await t.test('direct import and assignment, atomic audit failure and failed assignment rollback',async()=>{
      const direct=await request(`/admin/customers/${customer.id}/sources/import-and-assign`,'POST',importBody('Direct','synthetic-direct','direct-model'),token,201);
      assert.ok(direct.sourceId);assert.ok(direct.assignmentId);
      const beforeSources=await count('sources'),beforeAudit=await count('admin_audit_logs');
      // Force an assignment failure after source INSERT to prove transaction rollback.
      await db.pool.query(`CREATE FUNCTION test_reject_assignment() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic failure'; END $$`);
      await db.pool.query('CREATE TRIGGER test_reject BEFORE INSERT ON source_assignments FOR EACH ROW EXECUTE FUNCTION test_reject_assignment()');
      await request(`/admin/customers/${customer.id}/sources/import-and-assign`,'POST',importBody('Rollback','synthetic-rollback'),token,503);
      assert.equal(await count('sources'),beforeSources);assert.equal(await count('admin_audit_logs'),beforeAudit);
      await db.pool.query('DROP TRIGGER test_reject ON source_assignments');await db.pool.query('DROP FUNCTION test_reject_assignment()');
      await db.pool.query('REVOKE INSERT ON admin_audit_logs FROM source_admin');
      const beforeCustomers=await count('clients');
      await request('/admin/customers','POST',{name:'Must roll back'},token,503);
      const beforeKeys=await count('api_keys');
      await request(`/admin/customers/${customer.id}/api-keys`,'POST',{},token,503);
      assert.equal(await count('api_keys'),beforeKeys);
      await request(`/admin/customers/${customer.id}/sources/import-and-assign`,'POST',importBody('Audit Rollback','synthetic-audit-rollback'),token,503);
      assert.equal(await count('clients'),beforeCustomers);assert.equal(await count('sources'),beforeSources);assert.equal(await count('admin_audit_logs'),beforeAudit);
      await db.pool.query('GRANT INSERT ON admin_audit_logs TO source_admin');
      await request(`/admin/customers/${customer.id}/sources/${direct.assignmentId}/end`,'POST',{},token,201);
      assert.equal((await db.pool.query('SELECT ended_by FROM source_assignments WHERE id=$1',[direct.assignmentId])).rows[0].ended_by,'admin:'+adminId);
    });
    await t.test('already admitted SSE keeps original attribution while replacing source',async()=>{
      const res=await fetch(url+'/v1/responses',{method:'POST',headers:{Authorization:'Bearer '+key.apiKey,'Content-Type':'application/json'},body:JSON.stringify({input:'Synthetic text',model:'antigravity-mock',stream:true})});assert.equal(res.status,200);const reader=res.body.getReader();await reader.read();
      const next=await request(`/admin/customers/${customer.id}/sources/import-and-assign`,'POST',importBody('SSE next','synthetic-stream-next','antigravity-mock',anti.base),token,201);
      await request(`/admin/customers/${customer.id}/sources/${next.assignmentId}/end`,'POST',{},token,201);
      await mapBillableSources(db.pool);
      await request(`/admin/customers/${customer.id}/sources/${assignmentB.id}/replace`,'POST',{sourceId:next.sourceId},token,201);
      releaseStream();while(!(await reader.read()).done){}
      const row=(await db.pool.query('SELECT * FROM api_requests WHERE id=$1',[res.headers.get('x-request-id')])).rows[0];assert.equal(row.source_id,sourceB.id);assert.equal(row.source_assignment_id,assignmentB.id);assert.equal(row.status,'completed');
      assert.equal((await db.pool.query('SELECT ended_at FROM source_assignments WHERE id=$1',[assignmentA.id])).rows[0].ended_at,null);
    });
    await t.test('source disable and assignment end prevent new requests without changing customer key',async()=>{
      await request('/admin/sources/'+replacement.id+'/disable','POST',{},token,201);
      await assert.rejects(runtimePool.query("SELECT public.admit_request($1,$2,$3,'/v1/responses','codex-mock',$4,$5)",[randomUUID(),customer.id,key.id,replacement.id,assignmentA.id]));
      // Other test sources can support codex-mock; end all matching assignments.
      const rows=(await request(`/admin/customers/${customer.id}/sources`)).data;
      for(const row of rows)if(!row.ended_at && row.supported_models.includes('codex-mock'))await request(`/admin/customers/${customer.id}/sources/${row.id}/end`,'POST',{},token,201);
      const before=seen.length;await request('/v1/responses','POST',{input:'Synthetic text',model:'codex-mock'},key.apiKey,503);assert.equal(seen.length,before);
      assert.equal((await request('/v1/models','GET',undefined,key.apiKey)).object,'list');
    });
    await t.test('customer disable, expired/revoked keys and atomic admission revalidation',async()=>{
      await request(`/admin/customers/${customer.id}/api-keys/${key2.id}/revoke`,'POST',{},token,201);
      await request('/v1/models','GET',undefined,key2.apiKey,401);
      const expired=await request(`/admin/customers/${customer.id}/api-keys`,'POST',{},token,201);
      await db.pool.query("UPDATE api_keys SET expires_at=now()-interval '1 second' WHERE id=$1",[expired.id]);await request('/v1/models','GET',undefined,expired.apiKey,401);
      const usable=await request(`/admin/customers/${customer.id}/sources/import-and-assign`,'POST',importBody('Admission','synthetic-admission','admission-model'),token,201);
      const admit=()=>db.pool.query("SELECT public.admit_request($1,$2,$3,'/v1/responses','admission-model',$4,$5)",[randomUUID(),customer.id,key.id,usable.sourceId,usable.assignmentId]);
      await admit();
      await request('/admin/customers/'+customer.id,'PATCH',{active:false});
      await request('/v1/models','GET',undefined,key.apiKey,401);await request(`/admin/customers/${customer.id}/api-keys`,'POST',{},token,409);await assert.rejects(admit());
      await request('/admin/customers/'+customer.id,'PATCH',{active:true});
      await db.pool.query("UPDATE api_keys SET expires_at=now()-interval '1 second' WHERE id=$1",[key.id]);await assert.rejects(admit());
      await db.pool.query('UPDATE api_keys SET expires_at=NULL WHERE id=$1',[key.id]);
      await request(`/admin/customers/${customer.id}/api-keys/${key.id}/revoke`,'POST',{},token,201);await assert.rejects(admit());
    });
    await t.test('audit identity, safe metadata, filtering and append-only effective privileges',async()=>{
      const audit=await request('/admin/audit-logs?adminId='+adminId);assert.ok(audit.data.length>=15);
      assert.ok(audit.data.every(x=>x.admin_id===adminId));
      const serialized=JSON.stringify(audit);for(const secret of [password,token,key.apiKey,'synthetic-codex-source-a','password_hash','fingerprint','Authorization','credential'])assert.ok(!serialized.includes(secret));
      const filtered=await request('/admin/audit-logs?action=customer.create&targetType=customer&targetId='+customer.id);assert.equal(filtered.data.length,1);
      const actions=(await db.pool.query('SELECT DISTINCT action FROM admin_audit_logs')).rows.map(x=>x.action);
      for(const action of ['customer.create','customer.update','api_key.issue','api_key.revoke','source.import','source.disable','source.assign','source.import_and_assign','source.replace','source.end'])assert.ok(actions.includes(action));
      for(const sql of ['UPDATE admin_audit_logs SET action=action WHERE false','DELETE FROM admin_audit_logs WHERE false','TRUNCATE admin_audit_logs','CREATE TABLE public.forbidden(id int)','CREATE TEMP TABLE forbidden(id int)','CREATE SCHEMA forbidden',"UPDATE admin_users SET active=false WHERE false",'DELETE FROM admin_sessions WHERE false',"SELECT public.admit_request(NULL,NULL,NULL,NULL,NULL,NULL,NULL)"] )await assert.rejects(adminPool.query(sql),e=>e.code==='42501');
      for(const sql of ['SELECT * FROM admin_users','SELECT * FROM admin_sessions','SELECT * FROM admin_audit_logs','INSERT INTO sources(id) VALUES(NULL)','UPDATE source_assignments SET ended_at=now() WHERE false','UPDATE admin_users SET active=false WHERE false','DELETE FROM admin_audit_logs WHERE false'])await assert.rejects(runtimePool.query(sql),e=>e.code==='42501');
    });
    await t.test('usage filter validation and null token counts remain intact',async()=>{
      await db.pool.query("UPDATE api_requests SET input_tokens=NULL,output_tokens=NULL,total_tokens=NULL WHERE id=(SELECT id FROM api_requests LIMIT 1)");
      const result=await request('/admin/usage?limit=100');assert.ok(result.data.some(x=>x.total_tokens===null));
      for(const path of ['/admin/usage?status=unknown','/admin/usage?from=invalid','/admin/usage?from=2026-02-31T00:00:00Z','/admin/usage?from=2026-11-25T24:00:00Z','/admin/usage?from=2026-11-25T00:00:00Z&to=2026-01-01T00:00:00Z','/admin/usage?sourceId=bad','/admin/audit-logs?limit=0','/admin/sources?status=bad','/admin/sources?available=1'])await request(path,'GET',undefined,token,400);
    });
    await t.test('session expiry, revocation, disabled admin, logout and login throttling',async()=>{
      const loginSession=async()=>(await request('/admin/auth/login','POST',{login,password},null,201)).token;
      await db.pool.query('UPDATE admin_users SET active=false WHERE id=$1',[adminId]);await request('/admin/auth/me','GET',undefined,token,401);await request('/admin/auth/login','POST',{login,password},null,401);
      await db.pool.query('UPDATE admin_users SET active=true WHERE id=$1',[adminId]);
      await request('/admin/auth/me','GET',undefined,token,401);
      token=await loginSession();
      const expired=await loginSession();await db.pool.query("UPDATE admin_sessions SET created_at=now()-interval '2 hours',expires_at=now()-interval '1 hour' WHERE token_hash=encode(sha256($1::bytea),'hex')",[Buffer.from(expired)]);await request('/admin/auth/me','GET',undefined,expired,401);
      const revoked=await loginSession();await db.pool.query("UPDATE admin_sessions SET revoked_at=now() WHERE token_hash=encode(sha256($1::bytea),'hex')",[Buffer.from(revoked)]);await request('/admin/auth/me','GET',undefined,revoked,401);
      await request('/admin/auth/logout','POST',{} ,token,201);await request('/admin/auth/me','GET',undefined,token,401);
      for(let i=0;i<10;i++)await request('/admin/auth/login','POST',{login:'throttled@example.test',password},null,401);
      await request('/admin/auth/login','POST',{login:'THROTTLED@example.test',password},null,429);
      // The independent IP budget rejects further distinct identifiers.
      let throttled=false;for(let i=0;i<30;i++) {const res=await fetch(url+'/admin/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({login:`spray${i}@example.test`,password})});if(res.status===429){throttled=true;break;}assert.equal(res.status,401);}assert.ok(throttled);
    });
    await t.test('production transport rejects spoofed HTTPS and owner pool fails closed',async()=>{
      const {AdminTransportGuard}=await import('../dist/admin/auth.js');
      const guard=new AdminTransportGuard({get:()=> 'production'});
      assert.throws(()=>guard.canActivate({switchToHttp:()=>({getRequest:()=>({secure:false,headers:{'x-forwarded-proto':'https'}})})}),e=>e.getStatus()===403);
      assert.equal(guard.canActivate({switchToHttp:()=>({getRequest:()=>({secure:true})})}),true);
      const {AdminDatabase}=await import('../dist/admin/database.js');const unsafe=new AdminDatabase({get:()=>db.url});
      try{await assert.rejects(unsafe.onModuleInit(),/restricted/);}finally{await unsafe.onModuleDestroy();}
    });
  } finally {if(releaseStream)releaseStream();if(app)await app.close();if(adminPool)await adminPool.end();if(runtimePool)await runtimePool.end();await db.close();await Promise.all([codex,anti].map(x=>new Promise(r=>x.server.close(r))));}
});

test('Admin configuration and validation enforce bounded secure inputs',async()=>{
  const {validateConfig}=await import('../dist/config.js');
  const v=await import('../dist/admin/validation.js');
  const base={DATABASE_URL:'postgresql://synthetic@127.0.0.1/test',API_KEY_HASH_SECRET:'synthetic-test-hash-secret-at-least-32-characters'};
  assert.equal(validateConfig(base).ADMIN_SESSION_TTL_SECONDS,28800);
  assert.equal(validateConfig({...base,ADMIN_TRUST_PROXY:'127.0.0.1/32,::1/128'}).ADMIN_TRUST_PROXY,'127.0.0.1/32,::1/128');
  for(const override of [{ADMIN_SESSION_TTL_SECONDS:0},{ADMIN_SESSION_TTL_SECONDS:604801},{ADMIN_LOGIN_LIMIT:0},{ADMIN_LOGIN_LIMIT:101},...['true','false','1','0.0.0.0/0','::/0','invalid','127.0.0.1/33','::1/129',''].map(ADMIN_TRUST_PROXY=>({ADMIN_TRUST_PROXY}))])assert.throws(()=>validateConfig({...base,...override}));
  for(const date of ['2026-02-31T00:00:00Z','2026-02-29T00:00:00Z','2026-11-25T24:00:00Z','2026-11-25','2026-11-25T00:00:00','bad'])assert.throws(()=>v.date(date));
  assert.equal(v.date('2028-02-29T07:00:00+07:00'),'2028-02-29T00:00:00.000Z');
  for(const input of [{priority:'100'},{priority:0.5},{priority:2147483648}])assert.throws(()=>v.source({name:'Test',provider:'mock',baseUrl:'https://mock.invalid/v1',apiKey:'synthetic',models:['mock'],...input},true));
  for(const q of [{limit:['1']},{limit:'1.5'},{offset:'100001'}])assert.throws(()=>v.page(q));
  const {AdminDatabase}=await import('../dist/admin/database.js');
  const disabled=new AdminDatabase({get:()=>undefined});assert.throws(()=>disabled.pool,e=>e.getStatus()===503);await disabled.onModuleInit();await disabled.onModuleDestroy();
});
