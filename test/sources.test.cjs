const {test}=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {randomUUID}=require('node:crypto');
const {database,provision,billableFixture,mapBillableSources}=require('./helpers.cjs');
const {execFile,spawn}=require('node:child_process');
const {promisify}=require('node:util');

test('source inventory, dedicated assignment, routing and security',async t=>{
  let calls=0, release;
  const seen=[];
  const server=http.createServer(async(req,res)=>{
    calls++; seen.push(req.headers.authorization);
    let text=''; for await(const c of req) text+=c;
    const body=JSON.parse(text);
    if(body.stream){
      res.writeHead(200,{'content-type':'text/event-stream'});
      res.write('data: {"type":"response.created"}\n\n');
      await new Promise(r=>{release=r;});
      res.end('data: {"type":"response.completed","response":{"usage":{"input_tokens":1,"output_tokens":2,"total_tokens":3}}}\n\n');
    }else{res.setHeader('content-type','application/json');res.end(JSON.stringify({status:'completed',output_text:req.headers.authorization.slice(7),usage:{input_tokens:1,output_tokens:2,total_tokens:3}}));}
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const base=`http://127.0.0.1:${server.address().port}/v1`;
  Object.assign(process.env,{UPSTREAM_BASE_URL:base,UPSTREAM_API_KEY:'fixture-source-secret',ALLOWED_MODELS:'model-a',API_KEY_HASH_SECRET:'synthetic-hash-secret-at-least-32-characters',RATE_LIMIT_RPM:'1000'});
  const db=await database();
  const {SourceAdminService,SourceSelectionService}=await import('../dist/sources/sources.module.js');
  const {SourceCredentials}=await import('../dist/sources/credentials.js');
  const {UpstreamPolicy,publicAddress}=await import('../dist/sources/upstream-policy.js');
  const {createApp}=await import('../dist/application.js');
  const credentials=new SourceCredentials(),policy=new UpstreamPolicy();
  const admin=new SourceAdminService(db.pool,credentials,policy);
  const selection=new SourceSelectionService({pool:db.pool});
  const app=await createApp();await app.listen(0,'127.0.0.1');const url=await app.getUrl();
  const a=await provision(app, db.pool,'A'),b=await provision(app, db.pool,'B');
  await db.pool.query("UPDATE source_assignments SET ended_at=now(),ended_by='test'");
  const add=async(name,models=['model-a'])=>{const source=await admin.importSource({name,provider:'mock',baseUrl:base,models},'secret-'+name);await mapBillableSources(db.pool);return source;};
  const one=await add('one'),two=await add('two',['model-b']),three=await add('three');
  let first;
  const post=(key,model='model-a',stream=false)=>fetch(url+'/v1/responses',{method:'POST',headers:key.headers,body:JSON.stringify({model,stream,input:'Synthetic text'})});
  try {
    await t.test('authenticated encryption, unique fingerprint and invalid keys',async()=>{
      const row=(await db.pool.query('SELECT * FROM sources WHERE id=$1',[one.id])).rows[0];
      assert.equal(credentials.decrypt(row),'secret-one');assert.ok(!row.credential.includes(Buffer.from('secret-one')));
      assert.equal(row.nonce.length,12);assert.equal(row.auth_tag.length,16);
      await assert.rejects(add('one'),e=>e.code==='23505');
      assert.throws(()=>new SourceCredentials({}),/configuration/);
      assert.throws(()=>new SourceCredentials({...process.env,SOURCE_FINGERPRINT_KEY:'11'.repeat(32)}),/configuration/);
      assert.throws(()=>new SourceCredentials({...process.env,SOURCE_ENCRYPTION_KEYS:JSON.stringify({v1:'33'.repeat(32)})}).decrypt(row),/unavailable/);
      assert.throws(()=>credentials.decrypt({...row,id:randomUUID()}),/unavailable/);
    });
    await t.test('multiple sources per customer and concurrent source exclusivity',async()=>{
      const race=await add('race');
      const results=await Promise.allSettled([admin.assign(a.clientId,race.id),admin.assign(b.clientId,race.id)]);
      assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
      const winner=(await db.pool.query('SELECT * FROM source_assignments WHERE source_id=$1 AND ended_at IS NULL',[race.id])).rows[0];
      await admin.end(winner.id);
      const loser=winner.client_id===a.clientId?b.clientId:a.clientId;
      await assert.rejects(admin.assign(loser,race.id),e=>e.getStatus()===409);
      first=await admin.assign(a.clientId,one.id);
      await admin.assign(a.clientId,two.id);await admin.assign(b.clientId,three.id);
      assert.equal((await admin.assignments(a.clientId)).filter(r=>!r.ended_at).length,2);
    });
    await t.test('customer and model routing, JSON redaction and exact attribution',async()=>{
      await billableFixture(db.pool,a.clientId,['model-a','model-b']);
      for(const [key,model,id,secret] of [[a,'model-a',one.id,'secret-one'],[a,'model-b',two.id,'secret-two'],[b,'model-a',three.id,'secret-three']]){
        const response=await post(key,model);assert.equal(response.status,200);
        assert.ok(!(await response.text()).includes(secret));assert.equal(seen.at(-1),'Bearer '+secret);
        const row=(await db.pool.query('SELECT * FROM api_requests WHERE id=$1',[response.headers.get('x-request-id')])).rows[0];
        assert.equal(row.client_id,key.clientId);assert.equal(row.api_key_id,key.id);assert.equal(row.source_id,id);assert.ok(row.source_assignment_id);assert.ok(!JSON.stringify(row).includes(secret));
      }
      const before=calls;assert.equal((await post(b,'model-b')).status,503);assert.equal(calls,before);
      const catalog=await (await fetch(url+'/v1/models',{headers:a.headers})).json();assert.deepEqual(catalog.data.map(m=>m.id),['model-a','model-b']);
    });
    await t.test('manual preference, numeric priority and stable ordering',async()=>{
      const external=await add('external');await db.pool.query("UPDATE sources SET source_type='EXTERNAL_PURCHASED' WHERE id=$1",[external.id]);await admin.assign(a.clientId,external.id,-100);
      assert.equal((await selection.select(a.clientId,'model-a')).id,one.id);
      const preferred=await add('preferred');const assignment=await admin.assign(a.clientId,preferred.id,-1);
      assert.equal((await selection.select(a.clientId,'model-a')).id,preferred.id);
      assert.equal((await selection.select(a.clientId,'model-a')).assignment_id,assignment.id);
      await admin.end(assignment.id);
    });
    await t.test('eligibility excludes every unavailable status and expiration',async()=>{
      for(const status of ['DISABLED','EXHAUSTED','EXPIRED','INVALID']){
        await db.pool.query('UPDATE sources SET status=$2 WHERE id=$1',[one.id,status]);assert.notEqual((await selection.select(a.clientId,'model-a')).id,one.id);
      }
      await db.pool.query("UPDATE sources SET status='ACTIVE',expires_at=now()-interval '1 second' WHERE id=$1",[one.id]);assert.notEqual((await selection.select(a.clientId,'model-a')).id,one.id);
      await db.pool.query('UPDATE sources SET expires_at=NULL WHERE id=$1',[one.id]);
    });
    await t.test('replacement affects one assignment and rollback preserves old assignment',async()=>{
      await assert.rejects(admin.replace(first.id,three.id));
      assert.ok((await admin.assignments(a.clientId)).some(r=>r.id===first.id&&!r.ended_at));
      const replacement=await add('replacement');await admin.replace(first.id,replacement.id);
      const rows=await admin.assignments(a.clientId);assert.ok(rows.find(r=>r.id===first.id).ended_at);assert.ok(rows.some(r=>r.source_id===two.id&&!r.ended_at));
      await assert.rejects(admin.assign(b.clientId,one.id),e=>e.getStatus()===409);
    });
    await t.test('in-flight SSE keeps original assignment after reassignment',async()=>{
      const selected=await selection.select(a.clientId,'model-b');
      const response=await post(a,'model-b',true);const reader=response.body.getReader();await reader.read();
      const replacement=await add('stream-replacement',['model-b']);
      await admin.replace(selected.assignment_id,replacement.id);
      await assert.rejects(admin.assign(b.clientId,two.id),e=>e.getStatus()===409);release();
      while(!(await reader.read()).done){}
      const row=(await db.pool.query('SELECT * FROM api_requests WHERE id=$1',[response.headers.get('x-request-id')])).rows[0];
      assert.equal(row.source_id,two.id);assert.equal(row.source_assignment_id,selected.assignment_id);assert.equal(row.status,'completed');
      await assert.rejects(db.pool.query('UPDATE api_requests SET source_id=$2 WHERE id=$1',[row.id,three.id]),e=>e.code==='23503');
    });
    await t.test('missing assignments never use global fallback',async()=>{
      for(const row of await admin.assignments(a.clientId))if(!row.ended_at)await admin.end(row.id);
      const before=calls;assert.equal((await post(a)).status,503);assert.equal(calls,before);
    });
    await t.test('deployment policies reject unsafe destinations and allow exact internal endpoint',async()=>{
      assert.equal((await policy.destination(base)).address,'127.0.0.1');
      assert.throws(()=>policy.approve(base+'/other'));assert.throws(()=>policy.approve('https://unapproved.example/v1'));
      const publicPolicy=new UpstreamPolicy({SOURCE_PUBLIC_BASE_URLS:'["https://127.0.0.1/v1","https://localhost/v1"]'});
      assert.throws(()=>publicPolicy.approve('https://127.0.0.1/v1'));
      await assert.rejects(publicPolicy.destination('https://localhost/v1'));
      for(const ip of ['10.0.0.1','169.254.169.254','::1','::ffff:127.0.0.1','fc00::1','100.64.0.1'])assert.equal(publicAddress(ip),false);
      assert.equal(publicAddress('8.8.8.8'),true);
      assert.throws(()=>policy.approve('http://user:pass@127.0.0.1/v1'));
    });
    await t.test('restricted admin CLI imports stdin and emits metadata only',async()=>{
      await db.pool.query('CREATE ROLE source_admin LOGIN');
      await db.pool.query(require('node:fs').readFileSync('deploy/source-admin-privileges.sql','utf8'));
      const adminUrl=new URL(db.url);adminUrl.username='source_admin';adminUrl.password='';
      // Test login password is synthetic and limited to this temporary cluster.
      await db.pool.query("ALTER ROLE source_admin PASSWORD 'synthetic-admin-password'");adminUrl.password='synthetic-admin-password';
      const env={...process.env,SOURCE_ADMIN_DATABASE_URL:adminUrl.href};
      const metadata=JSON.stringify({name:'cli',provider:'mock',baseUrl:base,models:['model-a']});
      const output=await new Promise((resolve,reject)=>{
        const child=spawn(process.execPath,['dist/cli.js','source-import',metadata],{env,windowsHide:true});let out='',err='';
        child.stdout.on('data',c=>out+=c);child.stderr.on('data',c=>err+=c);child.on('error',reject);
        child.on('exit',code=>code===0?resolve(out+err):reject(new Error('CLI failed')));child.stdin.end('secret-cli\n');
      });
      assert.ok(!output.includes('secret-cli'));assert.ok(JSON.parse(output).id);
      const listing=await promisify(execFile)(process.execPath,['dist/cli.js','source-list'],{env,windowsHide:true});assert.ok(!listing.stdout.includes('secret-cli'));assert.ok(!listing.stdout.includes('credential'));
    });
  } finally {release?.();await app.close();await db.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
});
