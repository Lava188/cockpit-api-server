// Explicit opt-in: uses the configured Neon database, never the local test helper.
// Mock upstream avoids provider costs; authentication and persistence use real Neon.
const assert=require('node:assert/strict');
const http=require('node:http');
const {randomUUID}=require('node:crypto');
require('dotenv/config');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const dotenv=require('dotenv');

async function main(){
  const {Pool}=require('pg');
  const {databaseOptions,migrationOptions}=await import('../dist/database/connection.js');
  const runtime=databaseOptions(process.env.DATABASE_URL);
  const adminPath=join(__dirname,'../.env.admin');
  const adminEnv=require('node:fs').existsSync(adminPath)?dotenv.parse(readFileSync(adminPath)):{};
  const direct=migrationOptions({...process.env,...adminEnv});
  if(!new URL(runtime.connectionString).hostname.endsWith('.neon.tech') || !new URL(direct.connectionString).hostname.endsWith('.neon.tech')) throw new Error('Neon URLs required');
  const admin=new Pool(direct);admin.on('error',()=>{});
  const upstream=http.createServer(async(req,res)=>{
    for await(const chunk of req){}
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify({id:'neon-smoke',object:'response',status:'completed',output:[],usage:{input_tokens:2,output_tokens:3,total_tokens:5}}));
  });
  let app,clientId,key,otherId;
  try {
    const {migrate}=await import('../dist/database/migrate.js');
    // The checked-in SQL is additive. Conflicting existing schemas fail closed.
    await migrate(admin);await migrate(admin);
    console.log('PASS: direct migrations and repeat application');
    await new Promise(r=>upstream.listen(0,'127.0.0.1',r));
    Object.assign(process.env,{UPSTREAM_BASE_URL:`http://127.0.0.1:${upstream.address().port}/v1`,UPSTREAM_API_KEY:'neon-smoke-mock-only',ALLOWED_MODELS:'neon-smoke-model',RATE_LIMIT_RPM:'100'});
    const {createApp}=await import('../dist/application.js');
    const {DatabaseService}=await import('../dist/database/database.module.js');
    const {ClientsRepository}=await import('../dist/clients/clients.module.js');
    const {ApiKeysRepository}=await import('../dist/api-keys/api-keys.module.js');
    app=await createApp();await app.listen(0,'127.0.0.1');
    const connection=await admin.connect();
    try {
      await connection.query('BEGIN');
      clientId=await new ClientsRepository().create(connection,`Neon smoke ${randomUUID()}`);
      otherId=await new ClientsRepository().create(connection,`Neon isolation ${randomUUID()}`);
      key=await app.get(ApiKeysRepository).create(connection,clientId);
      await connection.query('COMMIT');
    }catch(e){await connection.query('ROLLBACK');throw e;}finally{connection.release();}
    const url=await app.getUrl(),headers={Authorization:`Bearer ${key.raw}`,'Content-Type':'application/json'};
    const pooled=await app.get(DatabaseService).pool.connect();
    try {assert.equal(pooled.connection.stream.encrypted,true);assert.equal(pooled.connection.stream.authorized,true);}finally{pooled.release();}
    assert.equal((await fetch(url+'/api/usage')).status,401);
    assert.equal((await fetch(url+'/api/usage',{headers:{Authorization:'Bearer invalid'}})).status,401);
    const response=await fetch(url+'/v1/responses',{method:'POST',headers,body:JSON.stringify({model:'neon-smoke-model',input:'smoke'})});
    assert.equal(response.status,200);await response.json();
    const requestId=response.headers.get('x-request-id');
    const stored=(await admin.query('SELECT * FROM api_requests WHERE id=$1 AND client_id=$2',[requestId,clientId])).rows[0];
    assert.equal(stored.status,'completed');assert.equal(stored.input_tokens,'2');assert.equal(stored.output_tokens,'3');assert.equal(stored.total_tokens,'5');assert.ok(stored.completed_at);
    const hash=(await admin.query('SELECT key_hash FROM api_keys WHERE id=$1',[key.id])).rows[0].key_hash;
    assert.match(hash,/^[a-f0-9]{64}$/);assert.notEqual(hash,key.raw);
    assert.equal((await admin.query('SELECT count(*) FROM api_requests WHERE client_id=$1',[otherId])).rows[0].count,'0');
    for(const state of ["revoked_at=now()","active=false","expires_at=now()-interval '1 minute'"]){
      await admin.query(`UPDATE api_keys SET ${state} WHERE id=$1`,[key.id]);
      assert.equal((await fetch(url+'/api/usage',{headers})).status,401);
      await admin.query('UPDATE api_keys SET revoked_at=NULL,active=true,expires_at=NULL WHERE id=$1',[key.id]);
    }
    await app.close();app=await createApp();await app.listen(0,'127.0.0.1');
    const usage=await fetch((await app.getUrl())+'/api/usage',{headers});assert.equal(usage.status,200);
    assert.ok((await usage.json()).data.some(row=>row.id===requestId && row.total_tokens==='5'));
    console.log('PASS: pooled verified TLS, API key authentication/rejection, exact usage visible over direct connection and after app restart');
  }finally{
    try {
      if(app)await app.close();
      // Delete only fixtures created by this invocation, using their random IDs.
      if(clientId){
        const c=await admin.connect();try{
          await c.query('BEGIN');
          await c.query('DELETE FROM api_requests WHERE client_id=$1',[clientId]);
          await c.query('DELETE FROM api_keys WHERE client_id=$1',[clientId]);
          await c.query('DELETE FROM clients WHERE id=$1 OR id=$2',[clientId,otherId??null]);
          await c.query('COMMIT');
        }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
      }
    }finally{upstream.closeAllConnections();await new Promise(r=>upstream.close(r));await admin.end();}
  }
  console.log('PASS: smoke fixtures removed; existing records untouched');
}
main().catch(()=>{console.error('Neon smoke failed; check direct/runtime URLs, schema compatibility and database access. No credentials are printed.');process.exitCode=1;});
