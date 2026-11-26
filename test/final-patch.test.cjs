const {test}=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {randomUUID}=require('node:crypto');
const {database,provision}=require('./helpers.cjs');

test('Nest initializes security once and rejects invalid startup configuration safely',async()=>{
  const run=require('node:util').promisify(require('node:child_process').execFile);
  const script=`
    import 'reflect-metadata';
    import {NestFactory} from '@nestjs/core';
    import {ProviderModule,ProviderService} from './dist/provider/provider.module.js';
    import {SourceCredentials} from './dist/sources/credentials.js';
    const valid={SOURCE_ENCRYPTION_KEYS:JSON.stringify({v1:'11'.repeat(32)}),SOURCE_ENCRYPTION_VERSION:'v1',SOURCE_FINGERPRINT_KEY:'22'.repeat(32),SOURCE_PUBLIC_BASE_URLS:'[]'};
    delete process.env.SOURCE_PUBLIC_ORIGINS;
    Object.assign(process.env,valid);
    const credentials=new SourceCredentials();
    const source={id:'test',...credentials.encrypt('synthetic-credential','test')};
    const app=await NestFactory.createApplicationContext(ProviderModule,{logger:false,abortOnError:false});
    process.env.SOURCE_ENCRYPTION_KEYS='invalid-marker';
    if(app.get(ProviderService).credential(source)!=='synthetic-credential')throw Error('Security was reinitialized');
    await app.close();
    for(const overrides of [{SOURCE_ENCRYPTION_KEYS:'invalid-marker'},{SOURCE_PUBLIC_BASE_URLS:'invalid-marker'}]){
      Object.assign(process.env,valid,overrides);
      let failed=false;
      try{const invalid=await NestFactory.createApplicationContext(ProviderModule,{logger:false,abortOnError:false});await invalid.close();}catch(error){failed=true;if(error.message.includes('invalid-marker'))throw Error('Secret echoed');}
      if(!failed)throw Error('Invalid startup accepted');
    }
  `;
  const result=await run(process.execPath,['--input-type=module','-e',script],{windowsHide:true});
  assert.ok(!result.stdout.includes('invalid-marker'));assert.ok(!result.stderr.includes('invalid-marker'));
});

test('isolated HTTPS preserves certificate trust and hostname verification',async t=>{
  const fs=require('node:fs/promises'),path=require('node:path');
  const {promisify}=require('node:util');
  const run=promisify(require('node:child_process').execFile);
  const candidates=['openssl','C:/Program Files/Git/usr/bin/openssl.exe'];
  let openssl;
  for(const candidate of candidates){try{await run(candidate,['version'],{windowsHide:true});openssl=candidate;break;}catch{}}
  if(!openssl){t.skip('OpenSSL unavailable for isolated certificate generation');return;}
  await fs.mkdir('.test-data',{recursive:true});
  const directory=await fs.mkdtemp(path.resolve('.test-data/https-policy-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const key=path.join(directory,'key.pem'),cert=path.join(directory,'cert.pem');
  await run(openssl,['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-days','1','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost'],{windowsHide:true});
  const server=require('node:https').createServer({key:await fs.readFile(key),cert:await fs.readFile(cert)},(_req,res)=>res.end('{}'));
  await new Promise(r=>server.listen(0,'::',r));
  t.after(()=>new Promise(r=>{server.closeAllConnections();server.close(r);}));
  const port=server.address().port;
  const script=`
    import {UpstreamPolicy} from './dist/sources/upstream-policy.js';
    const base='https://localhost:${port}/v1';
    const bad='https://127.0.0.1:${port}/v1';
    const policy=new UpstreamPolicy({SOURCE_INTERNAL_ENDPOINTS:JSON.stringify([{baseUrl:base,addresses:['127.0.0.1','::1']},{baseUrl:bad,addresses:['127.0.0.1']}])});
    const response=await policy.request(base,'synthetic',new AbortController().signal,{});
    if(response.status!==200)throw Error('HTTPS failed');await response.text();
    let rejected=false;try{await policy.request(bad,'synthetic',new AbortController().signal,{});}catch{rejected=true;}
    if(!rejected)throw Error('Hostname verification bypassed');
  `;
  await run(process.execPath,['--input-type=module','-e',script],{env:{...process.env,NODE_EXTRA_CA_CERTS:cert},windowsHide:true});
  await assert.rejects(run(process.execPath,['--input-type=module','-e',script],{env:{...process.env,NODE_EXTRA_CA_CERTS:''},windowsHide:true}));
});

test('hostname connection pins approved DNS and exact public base paths',async t=>{
  const {UpstreamPolicy}=await import('../dist/sources/upstream-policy.js');
  let calls=0;
  const server=http.createServer((req,res)=>{calls++;assert.equal(req.url,'/v1/responses');assert.match(req.headers.host,/^localhost:/);res.end('{}');});
  await new Promise(r=>server.listen(0,'::',r));
  t.after(()=>new Promise(r=>{server.closeAllConnections();server.close(r);}));
  const base=`http://localhost:${server.address().port}/v1`;
  const policy=new UpstreamPolicy({SOURCE_INTERNAL_ENDPOINTS:JSON.stringify([{baseUrl:base,addresses:['127.0.0.1','::1']}])});
  const response=await policy.request(base,'synthetic',new AbortController().signal,{input:'Synthetic text',model:'test'});
  assert.equal(response.status,200);await response.text();assert.equal(calls,1);
  await assert.rejects(policy.request(base,'synthetic',AbortSignal.abort(),{}));assert.equal(calls,1);
  const publicPolicy=new UpstreamPolicy({SOURCE_PUBLIC_BASE_URLS:'["https://provider.example/v1"]'});
  assert.equal(publicPolicy.approve('https://provider.example/v1/'),'https://provider.example/v1');
  for(const url of ['https://provider.example/admin','https://provider.example/v2','http://provider.example/v1','https://user:pass@provider.example/v1','https://provider.example/v1?q=x','https://provider.example/v1#x'])assert.throws(()=>publicPolicy.approve(url));
  assert.throws(()=>new UpstreamPolicy({SOURCE_PUBLIC_ORIGINS:'["https://provider.example"]'}));
});

test('DNS wait ends promptly on request abort without a second resolution',async()=>{
  const dns=require('node:dns/promises');
  const original=dns.lookup;
  let lookups=0, finish;
  dns.lookup=()=>{lookups++;return new Promise(r=>{finish=r;});};
  require('node:module').syncBuiltinESMExports();
  try {
    const {UpstreamPolicy}=await import('../dist/sources/upstream-policy.js');
    const policy=new UpstreamPolicy({SOURCE_PUBLIC_BASE_URLS:'["https://provider.example/v1"]'});
    const controller=new AbortController();
    const pending=policy.request('https://provider.example/v1','synthetic',controller.signal,{});
    controller.abort();
    await assert.rejects(pending,/cancelled/);assert.equal(lookups,1);
    finish([{address:'8.8.8.8',family:4}]);
  } finally {dns.lookup=original;require('node:module').syncBuiltinESMExports();}
});

test('atomic admission synchronizes revocation, disabling and failed insert',async t=>{
  let calls=0;
  const upstream=http.createServer((_req,res)=>{calls++;res.setHeader('content-type','application/json');res.end('{"status":"completed"}');});
  await new Promise(r=>upstream.listen(0,'127.0.0.1',r));
  Object.assign(process.env,{UPSTREAM_BASE_URL:`http://127.0.0.1:${upstream.address().port}/v1`,UPSTREAM_API_KEY:'admission-fixture',ALLOWED_MODELS:'test-model',API_KEY_HASH_SECRET:'synthetic-hash-secret-at-least-32-characters',RATE_LIMIT_RPM:'1000'});
  const db=await database();
  const {createApp}=await import('../dist/application.js');
  const {BillingService}=await import('../dist/billing/billing.js');
  const {SourceSelectionService,SourceAdminService}=await import('../dist/sources/sources.module.js');
  const {SourceCredentials}=await import('../dist/sources/credentials.js');
  const {UpstreamPolicy}=await import('../dist/sources/upstream-policy.js');
  const app=await createApp();await app.listen(0,'127.0.0.1');
  const customer=await provision(app, db.pool),url=await app.getUrl();
  const billing=app.get(BillingService), selection=billing.selection;
  const admin=new SourceAdminService(db.pool,new SourceCredentials(),new UpstreamPolicy());
  const post=()=>fetch(url+'/v1/responses',{method:'POST',headers:customer.headers,body:JSON.stringify({input:'Synthetic text',model:'test-model'})});
  const original=selection.select.bind(selection);
  try {
    await t.test('revocation committed after selection and before admission prevents forwarding',async()=>{
      const selected=await app.get(SourceSelectionService).select(customer.clientId,'test-model');
      selection.select=async(...args)=>{const candidate=await original(...args);await admin.end(selected.assignment_id);return candidate;};
      const before=calls;assert.equal((await post()).status,503);assert.equal(calls,before);
      assert.equal((await db.pool.query('SELECT count(*) FROM api_requests')).rows[0].count,'0');
      await admin.assign(customer.clientId,selected.id);
    });
    await t.test('source disable committed before admission prevents forwarding',async()=>{
      const selected=await app.get(SourceSelectionService).select(customer.clientId,'test-model');
      selection.select=async(...args)=>{const candidate=await original(...args);await admin.disable(selected.id);return candidate;};
      const before=calls;assert.equal((await post()).status,503);assert.equal(calls,before);
      await db.pool.query("UPDATE sources SET status='ACTIVE' WHERE id=$1",[selected.id]);
    });
    await t.test('actual failed INSERT rolls back admission without upstream request',async()=>{
      const selected=await app.get(SourceSelectionService).select(customer.clientId,'test-model');
      selection.select=original;
      await db.pool.query(`CREATE FUNCTION reject_billed_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic insertion failure'; END $$`);
      await db.pool.query('CREATE TRIGGER reject_billed BEFORE INSERT ON api_requests FOR EACH ROW EXECUTE FUNCTION reject_billed_insert()');
      const before=calls;assert.equal((await post()).status,503);assert.equal(calls,before);
      assert.equal((await db.pool.query('SELECT count(*) FROM api_requests')).rows[0].count,'0');
      assert.equal((await db.pool.query('SELECT sum(reserved_units) AS held FROM entitlements')).rows[0].held,'0');
      await db.pool.query('DROP TRIGGER reject_billed ON api_requests');
      await db.pool.query('DROP FUNCTION reject_billed_insert()');
    });
    await t.test('row locks make admission wait and recheck an uncommitted revocation',async()=>{
      const selected=await app.get(SourceSelectionService).select(customer.clientId,'test-model');
      const blocker=await db.pool.connect();
      try {
        await blocker.query('BEGIN');
        await blocker.query("UPDATE source_assignments SET ended_at=now(),ended_by='test' WHERE id=$1",[selected.assignment_id]);
        let settled=false;
        const pending=post().then(r=>{settled=true;return r.status;});
        // Observe a real database lock wait rather than assuming scheduling from a delay.
        for(let i=0;i<200;i++){
          const waits=await db.pool.query("SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'SELECT * FROM public.billing_admit%'");
          if(waits.rowCount)break;
          if(i===199)assert.fail('Admission did not wait on assignment lock');
          await new Promise(r=>setTimeout(r,5));
        }
        assert.equal(settled,false);await blocker.query('COMMIT');assert.equal(await pending,503);
      } finally {await blocker.query('ROLLBACK');blocker.release();}
    });
  } finally {selection.select=original;await app.close();await db.close();upstream.closeAllConnections();await new Promise(r=>upstream.close(r));}
});
