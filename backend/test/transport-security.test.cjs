// Restored non-financial assertions from final-patch.test.cjs; original file is unchanged.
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
  const discovered=[];
  const server=require('node:https').createServer({key:await fs.readFile(key),cert:await fs.readFile(cert)},async(req,res)=>{
    if(req.method==='GET'){
      let bytes=0;
      for await(const chunk of req)bytes+=chunk.length;
      discovered.push([req.url,req.headers.authorization,bytes]);
      if(req.url==='/redirect/v1/models'){res.writeHead(307,{location:'/must-not-follow'}).end();return;}
      res.setHeader('Content-Length',2);
    }
    res.end('{}');
  });
  await new Promise(r=>server.listen(0,'::',r));
  t.after(()=>new Promise(r=>{server.closeAllConnections();server.close(r);}));
  const port=server.address().port;
  const script=`
    import {UpstreamPolicy} from './dist/sources/upstream-policy.js';
    const base='https://localhost:${port}/v1';
    const bad='https://127.0.0.1:${port}/v1';
    const redirects='https://localhost:${port}/redirect/v1';
    const policy=new UpstreamPolicy({SOURCE_INTERNAL_ENDPOINTS:JSON.stringify([{baseUrl:base,addresses:['127.0.0.1','::1']},
      {baseUrl:redirects,addresses:['127.0.0.1','::1']},{baseUrl:bad,addresses:['127.0.0.1']}])});
    const response=await policy.request(base,'synthetic',new AbortController().signal,{});
    if(response.status!==200)throw Error('HTTPS failed');await response.text();
    const signal=AbortSignal.timeout(5000);
    let declaredContentLength;
    const models=await policy.discoverModels(base,'synthetic',signal,metadata=>{declaredContentLength=metadata.declaredContentLength;});
    if(models.status!==200)throw Error('HTTPS discovery failed');await models.text();
    if(declaredContentLength!==2)throw Error('Discovery Content-Length observation failed');
    let redirectRejected=false;try{await policy.discoverModels(redirects,'synthetic',signal,()=>{});}catch{redirectRejected=true;}
    if(!redirectRejected)throw Error('Discovery followed a redirect');
    let rejected=false;try{await policy.request(bad,'synthetic',new AbortController().signal,{});}catch{rejected=true;}
    if(!rejected)throw Error('Hostname verification bypassed');
  `;
  await run(process.execPath,['--input-type=module','-e',script],{env:{...process.env,NODE_EXTRA_CA_CERTS:cert},windowsHide:true});
  assert.deepEqual(discovered,[['/v1/models','Bearer synthetic',0],['/redirect/v1/models','Bearer synthetic',0]]);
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

test('Source model observations bound the fixed GET route, response and time budget',async t=>{
  const {UpstreamPolicy}=await import('../dist/sources/upstream-policy.js');
  const {observeModels}=await import('../dist/sources/model-observation.js');
  const {sourceDiscoveryError}=await import('../dist/sources/import-validation.js');
  const {modelListFixture}=require('./shop-tns-e2e-fixtures.cjs');
  const {gzipSync,deflateSync,brotliCompressSync}=require('node:zlib');
  const ids=['gpt-6.1-sol','gpt-6.2-sol','gpt-6.2-astra','gpt-6.1-terra','gpt-6-astra','gpt-6-sol','gpt-6-luna',
    'gpt-5.6-sol','gpt-5.6-terra','gpt-5.6-luna','gpt-image-2.5','codex-auto-review','gpt-reserve','gpt-image-2'];
  const sample=modelListFixture(ids);
  const limit=2*1024*1024;
  const oversized=modelListFixture(ids,limit+128*1024);
  const compressedOversized=gzipSync(oversized);
  assert.equal(sample.byteLength,899219);
  assert.ok(compressedOversized.byteLength < limit);
  const fixtures={
    sample,
    boundary:modelListFixture(ids,limit),
    gzip:gzipSync(sample),
    deflate:deflateSync(sample),
    br:brotliCompressSync(sample),
    'compressed-length':compressedOversized,
    optional:Buffer.from(JSON.stringify({data:[{id:'Vendor/Native-v1'},{id:'Vendor/Native-v1'}],models:[{id:'ignored'}]})),
    empty:Buffer.from('{"object":"list","data":[]}'),
    wildcard:Buffer.from('{"data":[{"id":"*","type":"model"},{"id":"gpt-6.1-sol","type":"model"}]}'),
    schema:Buffer.from('{"models":[{"id":"ignored"}]}'),
    json:Buffer.from('{"upstream":"synthetic private text"'),
  };
  const calls=[];
  const cancelled=new Map();
  const provider=http.createServer((req,res)=>{
    calls.push([req.method,req.url]);
    const mode=req.url.split('/')[1];
    if (mode==='timeout') { res.writeHead(200,{'content-type':'application/json'}).write('{');return; }
    if (mode==='compressed-timeout') {
      res.writeHead(200,{'content-type':'application/json','content-encoding':'gzip'}).write(fixtures.gzip.subarray(0,20));
      return;
    }
    if (mode==='redirect') { res.writeHead(302,{location:'/must-not-follow'}).end();return; }
    if (mode==='bad-status') { res.writeHead(600).end();return; }
    const status={unauthorized:401,denied:403,rate:429}[mode];
    if (status) {res.writeHead(status,{'content-type':'application/json'}).end('{"private":"synthetic text"}');return;}
    if (Object.hasOwn(fixtures,mode)) {
      const body=fixtures[mode];
      const encoding=mode==='compressed-length' ? 'gzip' : ['gzip','deflate','br'].includes(mode) ? mode : undefined;
      res.writeHead(200,{'content-type':'application/json','content-length':body.byteLength,
        ...(encoding && {'content-encoding':encoding})}).end(body);
      return;
    }
    if (['length','chunked','compressed-chunked'].includes(mode)) {
      cancelled.set(mode,new Promise(resolve=>res.once('close',()=>resolve(res.writableEnded))));
      res.writeHead(200,{'content-type':'application/json',
        ...(mode==='length' && {'content-length':limit+1}),
        ...(mode==='compressed-chunked' && {'content-encoding':'gzip'})});
      // Keep the response open so success depends on early termination.
      if (mode==='length') res.flushHeaders();
      else if (mode==='chunked') {res.write(oversized.subarray(0,limit));res.write(oversized.subarray(limit));}
      else res.write(compressedOversized);
      return;
    }
    res.writeHead(200,{'content-type':'application/json'});
    if (mode==='utf8') {res.end(Buffer.from([0xc0,0x80]));return;}
    const data=mode==='many' ? Array.from({length:501},(_,i)=>({object:'model',id:'m'+i})) : [{object:'model',id:'Invalid\n'}];
    res.end(JSON.stringify({object:'list',data}));
  });
  await new Promise(resolve=>provider.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>{provider.closeAllConnections();provider.close(resolve);}));
  const root='http://127.0.0.1:'+provider.address().port;
  const modes=['timeout','compressed-timeout','redirect','bad-status','length','chunked','compressed-chunked','utf8','many','identifier',
    'unauthorized','denied','rate',...Object.keys(fixtures)];
  const base=mode=>`${root}/${mode}/v1`;
  const policy=new UpstreamPolicy({SOURCE_INTERNAL_ENDPOINTS:JSON.stringify(modes.map(mode=>({baseUrl:base(mode),addresses:['127.0.0.1']})))});
  const observe=(mode,allowMock=true,validation=false)=>observeModels(policy,base(mode),'fixture-upstream-key',allowMock,validation);
  assert.equal((await observe('timeout',false)).outcome,'TRANSPORT_UNAVAILABLE');
  assert.equal((await observe('not-approved')).outcome,'TRANSPORT_UNAVAILABLE');
  assert.equal(calls.length,0);
  const timeouts=[observe('timeout'),observe('compressed-timeout')];
  for (const mode of ['sample','boundary','gzip','deflate','br']) assert.deepEqual(await observe(mode,true,true),{outcome:'SUCCESS',models:ids});
  assert.deepEqual(await observe('optional'),{outcome:'SUCCESS',models:['Vendor/Native-v1']});
  assert.deepEqual(await observe('empty'),{outcome:'SUCCESS',models:[]});
  assert.deepEqual(await observe('wildcard'),{outcome:'SUCCESS',models:['gpt-6.1-sol']});
  for (const mode of ['length','chunked','compressed-chunked','compressed-length'])
    assert.equal(sourceDiscoveryError(await observe(mode)),'source_models_too_large',mode);
  for (const mode of ['length','chunked','compressed-chunked']) assert.equal(await cancelled.get(mode),false,mode);
  for (const mode of ['utf8','json']) assert.equal(sourceDiscoveryError(await observe(mode)),'source_models_malformed_json');
  for (const mode of ['schema','many','identifier']) assert.equal(sourceDiscoveryError(await observe(mode)),'source_models_unsupported_schema');
  assert.equal(sourceDiscoveryError(await observe('unauthorized')),'source_credential_rejected');
  assert.equal(sourceDiscoveryError(await observe('denied')),'source_model_access_denied');
  assert.equal(sourceDiscoveryError(await observe('rate')),'source_models_rate_limited');
  assert.equal((await observe('redirect')).outcome,'TRANSPORT_UNAVAILABLE');
  assert.equal((await observe('bad-status')).outcome,'TRANSPORT_UNAVAILABLE');
  for (const result of await Promise.all(timeouts)) assert.equal(sourceDiscoveryError(result),'source_models_timeout');
  assert.deepEqual(calls.map(([method,url])=>`${method} ${url}`).sort(),modes.map(mode=>`GET /${mode}/v1/models`).sort());
});

test('new HTTPS validation rejects mixed public and private DNS without authorizing the base',async()=>{
  const dns=require('node:dns/promises');
  const lookup=dns.lookup;
  dns.lookup=async()=>[{address:'8.8.8.8',family:4},{address:'10.0.0.1',family:4}];
  require('node:module').syncBuiltinESMExports();
  try {
    const {UpstreamPolicy}=await import('../dist/sources/upstream-policy.js');
    const policy=new UpstreamPolicy({SOURCE_PUBLIC_BASE_URLS:'[]'});
    const base='https://source-fixture.invalid/v1';
    assert.equal(policy.validationBase(base+'/',false),base);
    assert.throws(()=>policy.approve(base));
    await assert.rejects(policy.fetchValidationModels(base,'fixture',AbortSignal.timeout(1000),false,()=>{}),/Unsafe upstream/);
    assert.deepEqual(policy.approvedBaseUrls(),[]);
  } finally {dns.lookup=lookup;require('node:module').syncBuiltinESMExports();}
});
