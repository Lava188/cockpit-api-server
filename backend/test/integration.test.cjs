const {test} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {database,provision} = require('./helpers.cjs');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const run=promisify(execFile);
const {join}=require('node:path');
const pause = ms => new Promise(r=>setTimeout(r,ms));
test('gateway integration with real PostgreSQL', async t => {
  let mode='json', calls=0, disconnected=false;
  const secret='upstream-integration-secret';
  const upstream=http.createServer(async(req,res)=>{
    calls++;
    for await(const c of req) {};
    res.on('close',()=>{disconnected=true;});
    if(mode==='http-error'){res.writeHead(401,{'x-provider-secret':secret});res.end(secret);return;}
    if(mode.startsWith('http-status-')){res.writeHead(Number(mode.slice(12)),{'x-provider-secret':secret});res.end(secret);return;}
    if(mode==='network-error'){req.socket.destroy();return;}
    if(mode==='redirect'){res.writeHead(307,{Location:'http://127.0.0.1:1/do-not-follow'});res.end();return;}
    if(mode==='echo-secret-key'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({status:'completed',[secret]:{[secret]:secret}}));return;}
    if(mode==='delay'){await pause(600);if(!res.destroyed)res.end('{}');return;}
    if(mode==='disconnect'){res.writeHead(200,{'Content-Type':'text/event-stream'});res.write('data: {"type":"response.created"}\n\n');return;}
    if(mode==='incomplete'){res.writeHead(200,{'Content-Type':'text/event-stream'});res.end('data: {"type":"response.output_text.delta","delta":"partial"}\n\n');return;}
    if(mode==='sse-error'){res.writeHead(200,{'Content-Type':'text/event-stream'});res.write('data: {"type":"response.failed","response":{"error":{"message":"'+secret.slice(0,8));res.end(secret.slice(8)+' other sensitive provider details"}}}\n\n');return;}
    if(mode==='echo-secret'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({id:'response',output_text:secret,error:{message:secret}}));return;}
    if(mode==='bad-json'){res.end('not JSON '+secret);return;}
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify({id:'resp_test',object:'response',status:'completed',output:[],usage:{input_tokens:7,output_tokens:5,total_tokens:12}}));
  });
  await new Promise(r=>upstream.listen(0,'127.0.0.1',r));
  Object.assign(process.env,{UPSTREAM_BASE_URL:`http://127.0.0.1:${upstream.address().port}/v1`,UPSTREAM_API_KEY:secret,API_KEY_HASH_SECRET:'integration-only-hash-secret-32-characters',ALLOWED_MODELS:'test-model',RATE_LIMIT_RPM:'100',REQUEST_TIMEOUT_MS:'300'});
  const db=await database();
  const {createApp}=await import('../dist/application.js');
  let app=await createApp();await app.listen(0,'127.0.0.1');let url=await app.getUrl();
  const a=await provision(app, db.pool,'Alice'),b=await provision(app, db.pool,'Bob');
  const post=(body={input:'Synthetic text',model:'test-model',input:'private prompt'},headers=a.headers)=>fetch(`${url}/v1/responses`,{method:'POST',headers,body:JSON.stringify(body)});
  try {
    await t.test('missing and invalid API keys return 401',async()=>{
      assert.equal((await fetch(`${url}/v1/models`)).status,401);
      assert.equal((await post(undefined,{'Content-Type':'application/json',Authorization:'Bearer invalid'})).status,401);
      assert.equal((await fetch(`${url}/api/usage`)).status,401);
    });
    await t.test('valid key forwards JSON and persists exact usage without prompt',async()=>{
      const res=await post();assert.equal(res.status,200);assert.equal((await res.json()).id,'resp_test');
      const row=(await db.pool.query('SELECT * FROM api_requests WHERE id=$1',[res.headers.get('x-request-id')])).rows[0];
      assert.equal(row.client_id,a.clientId);assert.equal(row.api_key_id,a.id);assert.equal(row.status,'completed');assert.equal(row.input_tokens,'7');assert.equal(row.output_tokens,'5');assert.equal(row.total_tokens,'12');assert.ok(row.completed_at);assert.ok(row.duration_ms>=0);assert.ok(!JSON.stringify(row).includes('private prompt'));
      const stored=(await db.pool.query('SELECT key_hash FROM api_keys WHERE id=$1',[a.id])).rows[0];assert.match(stored.key_hash,/^[a-f0-9]{64}$/);assert.notEqual(stored.key_hash,a.raw);
    });
    await t.test('revoked, expired, inactive keys and inactive clients are denied',async()=>{
      const revoked=await provision(app, db.pool,'revoked');await db.pool.query('UPDATE api_keys SET revoked_at=now() WHERE id=$1',[revoked.id]);assert.equal((await post(undefined,revoked.headers)).status,401);
      const expired=await provision(app, db.pool,'expired',new Date(Date.now()-1000));assert.equal((await post(undefined,expired.headers)).status,401);
      await db.pool.query('UPDATE api_keys SET active=false WHERE id=$1',[b.id]);assert.equal((await post(undefined,b.headers)).status,401);await db.pool.query('UPDATE api_keys SET active=true WHERE id=$1',[b.id]);
      await db.pool.query('UPDATE clients SET active=false WHERE id=$1',[b.clientId]);assert.equal((await post(undefined,b.headers)).status,401);await db.pool.query('UPDATE clients SET active=true WHERE id=$1',[b.clientId]);
    });
    await t.test('CLI migration is repeatable, bootstrap prints one key, and revoke denies it',async()=>{
      const options={cwd:join(__dirname,'..'),env:process.env,windowsHide:true};
      const migration=await run(process.execPath,['dist/cli.js','migrate'],options);assert.match(migration.stdout,/Migrations applied/);
      const result=await run(process.execPath,['dist/cli.js','bootstrap','CLI test client'],options);
      const issued=JSON.parse(result.stdout.trim().split('\n').at(-1));assert.match(issued.apiKey,/^gw_[A-Za-z0-9_-]{43}$/);assert.equal(result.stdout.split(issued.apiKey).length-1,1);assert.ok(!result.stdout.includes(secret));
      const headers={Authorization:`Bearer ${issued.apiKey}`};assert.equal((await fetch(`${url}/api/usage`,{headers})).status,200);
      await run(process.execPath,['dist/cli.js','revoke',issued.apiKeyId],options);assert.equal((await fetch(`${url}/api/usage`,{headers})).status,401);
    });
    await t.test('usage is isolated to the authenticated client and bounded',async()=>{
      const own=await fetch(`${url}/api/usage?limit=1`,{headers:a.headers});assert.equal((await own.json()).data.length,1);
      const other=await fetch(`${url}/api/usage?client_id=${a.clientId}`,{headers:b.headers});assert.deepEqual((await other.json()).data,[]);
      assert.equal((await fetch(`${url}/api/usage?limit=101`,{headers:a.headers})).status,400);
    });
    await t.test('upstream HTTP errors are sanitized and never retried',async()=>{
      mode='http-error';const before=calls;const res=await post();assert.equal(res.status,502);assert.ok(!(await res.text()).includes(secret));assert.equal(res.headers.get('x-provider-secret'),null);assert.equal(calls,before+1);mode='json';
    });
    await t.test('upstream forbidden, throttled, server, network and redirect failures are bounded and sanitized',async()=>{
      try {
        for(const [m,status] of [['http-status-403',502],['http-status-429',429],['http-status-500',502],['network-error',502],['redirect',502]]){
          mode=m;const before=calls;const res=await post();assert.equal(res.status,status);assert.ok(!(await res.text()).includes(secret));assert.equal(res.headers.get('x-provider-secret'),null);assert.equal(calls,before+1);
          const row=(await db.pool.query('SELECT status,total_tokens FROM api_requests WHERE id=$1',[res.headers.get('x-request-id')])).rows[0];
          assert.equal(row.status,'failed');assert.equal(row.total_tokens,null);
        }
      }finally{mode='json';}
    });
    await t.test('administrative and environment paths have no public HTTP handlers',async()=>{
      const before=calls;
      for(const path of ['/admin','/admin/bootstrap','/bootstrap','/migrate','/revoke','/api/keys','/.env']){
        for(const method of ['GET','POST']){
          for(const headers of [{},a.headers]){
            const res=await fetch(url+path,{method,headers});assert.equal(res.status,404);assert.ok(!(await res.text()).includes(secret));
          }
        }
      }
      assert.equal(calls,before);
    });
    await t.test('usage start persistence failure prevents upstream call',async()=>{
      const {BillingService:UsageRepository}=await import('../dist/billing/billing.js');
      const repository=app.get(UsageRepository),original=repository.admit,before=calls;
      repository.admit=async()=>{throw new Error('synthetic sensitive database error');};
      try {const res=await post();assert.equal(res.status,503);assert.ok(!(await res.text()).includes('synthetic sensitive'));assert.equal(calls,before);}
      finally{repository.admit=original;}
    });
    await t.test('incomplete streams keep token counts unknown',async()=>{
      mode='incomplete';const res=await post({input:'Synthetic text',model:'test-model',stream:true});await res.text();const row=(await db.pool.query('SELECT * FROM api_requests WHERE id=$1',[res.headers.get('x-request-id')])).rows[0];assert.equal(row.status,'incomplete');assert.equal(row.total_tokens,null);mode='json';
    });
    await t.test('client disconnect cancels upstream and finalizes usage',async()=>{
      mode='disconnect';disconnected=false;const controller=new AbortController();const res=await fetch(`${url}/v1/responses`,{method:'POST',headers:a.headers,body:JSON.stringify({input:'Synthetic text',model:'test-model',stream:true}),signal:controller.signal});
      await res.body.getReader().read();controller.abort();
      for(let i=0;i<100;i++){const row=(await db.pool.query('SELECT status FROM api_requests WHERE id=$1',[res.headers.get('x-request-id')])).rows[0];if(disconnected&&row.status==='cancelled')break;await pause(10);}
      assert.equal(disconnected,true);assert.equal((await db.pool.query('SELECT status FROM api_requests WHERE id=$1',[res.headers.get('x-request-id')])).rows[0].status,'cancelled');mode='json';
    });
    await t.test('timeout cancels upstream',async()=>{mode='delay';const res=await post();assert.equal(res.status,504);await res.text();mode='json';});
    await t.test('deadline also cancels a stalled stream after headers',async()=>{
      mode='disconnect';const res=await post({input:'Synthetic text',model:'test-model',stream:true});assert.equal(res.status,200);await assert.rejects(res.text());
      const row=(await db.pool.query('SELECT status,total_tokens FROM api_requests WHERE id=$1',[res.headers.get('x-request-id')])).rows[0];assert.equal(row.status,'timeout');assert.equal(row.total_tokens,null);mode='json';
    });
    await t.test('invalid models, oversized bodies, malformed JSON and arbitrary routes are rejected',async()=>{
      const before=calls;
      assert.equal((await post({input:'Synthetic text',model:'not-allowed',input:'Hi'})).status,503);
      assert.equal((await post({input:'Synthetic text',model:'test-model',stream:'true'})).status,400);
      assert.equal((await post({input:'Synthetic text',model:'test-model',input:'x'.repeat(1048576)})).status,413);
      assert.equal((await fetch(`${url}/v1/responses`,{method:'POST',headers:a.headers,body:'{bad json'})).status,400);
      assert.equal((await fetch(`${url}/v1/chat/completions`,{method:'POST',headers:a.headers,body:'{}'})).status,404);
      const health=await fetch(`${url}/health`,{headers:{Origin:'https://untrusted.example'}});assert.equal(health.status,200);assert.equal(health.headers.get('access-control-allow-origin'),null);
      assert.equal(calls,before);
    });
    await t.test('secrets are absent from JSON, SSE errors and application logs',async()=>{
      const logs=[];const originalError=console.error,originalLog=console.log,originalWarn=console.warn;
      console.error=(...args)=>logs.push(args.join(' '));console.log=console.error;console.warn=console.error;
      try {
        for(const m of ['http-error','sse-error','echo-secret','echo-secret-key','bad-json']){
          mode=m;const res=await post({input:'Synthetic text',model:'test-model',stream:m==='sse-error'});const text=await res.text();assert.ok(!text.includes(secret));assert.ok(!text.includes('other sensitive provider details'));assert.ok(!JSON.stringify([...res.headers]).includes(secret));
        }
        assert.ok(!logs.join('\n').includes(secret));
      } finally {console.error=originalError;console.log=originalLog;console.warn=originalWarn;mode='json';}
    });
    await t.test('data and authentication survive application and PostgreSQL restart',async()=>{
      const before=(await db.pool.query('SELECT count(*) FROM api_requests')).rows[0].count;await app.close();await db.restart();app=await createApp();await app.listen(0,'127.0.0.1');url=await app.getUrl();
      const res=await fetch(`${url}/api/usage`,{headers:a.headers});assert.equal(res.status,200);assert.ok((await res.json()).data.length>0);assert.equal((await db.pool.query('SELECT count(*) FROM api_requests')).rows[0].count,before);
    });
  } finally {await app.close();await db.close();upstream.closeAllConnections();await new Promise(r=>upstream.close(r));}
});
