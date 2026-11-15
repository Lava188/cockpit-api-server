const {test}=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {database,provision}=require('./helpers.cjs');
test('per-client rate limit spans endpoints and API keys',async()=>{
  const upstream=http.createServer((_req,res)=>{res.setHeader('Content-Type','application/json');res.end('{"object":"list","data":[]}');});
  await new Promise(r=>upstream.listen(0,'127.0.0.1',r));
  Object.assign(process.env,{UPSTREAM_BASE_URL:`http://127.0.0.1:${upstream.address().port}/v1`,UPSTREAM_API_KEY:'rate-test-secret',API_KEY_HASH_SECRET:'rate-only-hash-secret-32-characters',ALLOWED_MODELS:'test-model',RATE_LIMIT_RPM:'2'});
  const db=await database();const {createApp}=await import('../dist/application.js');const app=await createApp();await app.listen(0,'127.0.0.1');const url=await app.getUrl();
  try{
    const a=await provision(app,'Alice'),b=await provision(app,'Bob');
    const {ApiKeysRepository}=await import('../dist/api-keys/api-keys.module.js');const {DatabaseService}=await import('../dist/database/database.module.js');
    const conn=await app.get(DatabaseService).pool.connect();let key;try{key=await app.get(ApiKeysRepository).create(conn,a.clientId);}finally{conn.release();}
    assert.equal((await fetch(`${url}/v1/models`,{headers:a.headers})).status,200);
    assert.equal((await fetch(`${url}/api/usage`,{headers:{Authorization:`Bearer ${key.raw}`}})).status,200);
    const limited=await fetch(`${url}/v1/models`,{headers:a.headers});assert.equal(limited.status,429);assert.ok(Number(limited.headers.get('retry-after'))>0);
    assert.equal((await fetch(`${url}/v1/models`,{headers:b.headers})).status,200);
  }finally{await app.close();await db.close();upstream.closeAllConnections();await new Promise(r=>upstream.close(r));}
});
