const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFile}=require('node:fs/promises');
const {randomBytes,randomUUID}=require('node:crypto');
const {join}=require('node:path');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {database,billableFixture}=require('./helpers.cjs');
test('restricted runtime supports repositories while administrative CLI uses the direct owner',async()=>{
  process.env.UPSTREAM_BASE_URL='http://127.0.0.1:1/v1';
  const db=await database({provisionRuntime:false}),password=randomBytes(32).toString('hex');
  const {Pool}=require('pg');
  let runtime;
  try{
    await db.pool.query(`CREATE ROLE gateway_runtime LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${password}'`);
    await db.pool.query(await readFile(join(__dirname,'../deploy/least-privilege.sql'),'utf8'));
    const url=new URL(db.url);url.username='gateway_runtime';url.password=password;
    runtime=new Pool({connectionString:url.href});
    const env={...process.env,DATABASE_URL:url.href,DATABASE_DIRECT_URL:db.url,UPSTREAM_BASE_URL:'http://127.0.0.1:1/v1',UPSTREAM_API_KEY:'synthetic-upstream',API_KEY_HASH_SECRET:'synthetic-hash-secret-at-least-32-characters',ALLOWED_MODELS:'test-model'};
    const options={cwd:join(__dirname,'..'),env,windowsHide:true};
    const provisioned=await promisify(execFile)(process.execPath,['dist/cli.js','bootstrap','Restricted runtime test'],options);
    const key=JSON.parse(provisioned.stdout.trim());
    const {ApiKeysRepository}=await import('../dist/api-keys/api-keys.module.js');
    const {UsageRepository}=await import('../dist/usage/usage.module.js');
    const keys=new ApiKeysRepository({pool:runtime},{getOrThrow:()=>env.API_KEY_HASH_SECRET});
    const identity=await keys.authenticate(key.apiKey);assert.ok(identity);
    await runtime.query('SELECT 1 FROM schema_migrations LIMIT 1');
    await runtime.query('SELECT credential,nonce,auth_tag,key_version FROM sources LIMIT 1');
    await runtime.query('SELECT id,client_id,source_id FROM source_assignments LIMIT 1');
    const usage=new UsageRepository({pool:runtime}),id=randomUUID();
    const {SourceAdminService}=await import('../dist/sources/sources.module.js');
    const {SourceCredentials}=await import('../dist/sources/credentials.js');
    const {UpstreamPolicy}=await import('../dist/sources/upstream-policy.js');
    const admin=new SourceAdminService(db.pool,new SourceCredentials(),new UpstreamPolicy({SOURCE_INTERNAL_ENDPOINTS:JSON.stringify([{baseUrl:'http://127.0.0.1:1/v1',addresses:['127.0.0.1']}])}));
    const source=await admin.importSource({name:'Runtime admission',provider:'mock',baseUrl:'http://127.0.0.1:1/v1',models:['test-model']},'synthetic-admission-secret');
    const assignment=await admin.assign(identity.clientId,source.id);
    await billableFixture(db.pool,identity.clientId,['test-model']);
    const {BillingService}=await import('../dist/billing/billing.js');
    const {ConfigService}=await import('@nestjs/config');
    const {validateConfig}=await import('../dist/config.js');
    const billing=new BillingService({pool:runtime},new UpstreamPolicy(),new ConfigService(validateConfig(env)));
    const admitted=await billing.admit(identity,{model:'test-model',input:'Synthetic text'});
    const requestId=admitted.admission.request_id;
    await billing.claim(admitted.admission);
    await billing.observe(admitted.admission,{input_tokens:2,output_tokens:1,total_tokens:3},'JSON');
    await db.pool.query('CREATE ROLE admission_untrusted NOLOGIN');
    assert.equal((await db.pool.query("SELECT has_function_privilege('admission_untrusted','public.admit_request(uuid,uuid,uuid,text,text,uuid,uuid)','EXECUTE') AS allowed")).rows[0].allowed,false);
    await billing.finish(admitted.admission,'completed',200,1);
    assert.equal((await usage.list(identity.clientId,10,0)).data[0].total_tokens,'3');
    for(const sql of ['CREATE SCHEMA forbidden','CREATE TABLE public.forbidden(id int)','CREATE TEMP TABLE forbidden(id int)','UPDATE clients SET active=active WHERE false','UPDATE api_keys SET active=active WHERE false','DELETE FROM api_requests WHERE false','ALTER TABLE clients ADD COLUMN forbidden int','DROP TABLE api_requests','UPDATE sources SET status=status WHERE false','DELETE FROM sources WHERE false','INSERT INTO sources(id) VALUES(NULL)','UPDATE source_assignments SET ended_at=now() WHERE false','DELETE FROM source_assignments WHERE false']){
      await assert.rejects(runtime.query(sql),e=>e.code==='42501');
    }
    await promisify(execFile)(process.execPath,['dist/cli.js','revoke',key.apiKeyId],options);
    assert.equal(await keys.authenticate(key.apiKey),null);
    assert.equal((await db.pool.query('SELECT count(*) FROM api_requests WHERE id=$1',[requestId])).rows[0].count,'1');
  }finally{if(runtime)await runtime.end();await db.close();}
});
