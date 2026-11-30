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
