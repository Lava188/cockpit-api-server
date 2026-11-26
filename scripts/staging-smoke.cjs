// Maintenance probe. Use a protected client environment and an approved Gateway URL.
const assert=require('node:assert/strict');
const dns=require('node:dns/promises');

function tailnet(ip) {
  const p=ip.split('.').map(Number);
  return p.length===4 && p[0]===100 && p[1]>=64 && p[1]<=127 ||
    ip.toLowerCase().startsWith('fd7a:115c:a1e0:');
}
async function main() {
  const [rawUrl,...extra]=process.argv.slice(2);
  assert.ok(rawUrl && extra.length===0);
  const key=process.env.GATEWAY_CLIENT_KEY;
  assert.ok(key && !process.env.DATABASE_DIRECT_URL);
  assert.notEqual(process.env.NODE_TLS_REJECT_UNAUTHORIZED,'0');
  const url=new URL(rawUrl);
  assert.ok(!url.username && !url.password && !url.search && !url.hash && url.pathname==='/');
  if (!(url.protocol==='http:' && url.hostname==='127.0.0.1')) {
    assert.equal(url.protocol,'https:');
    assert.equal(url.hostname,'api-gateway-staging.tail35086c.ts.net');
    const addresses=await dns.lookup(url.hostname,{all:true});
    assert.ok(addresses.length && addresses.every(a=>tailnet(a.address)));
  }
  const request=(route,options={})=>fetch(url.origin+route,{
    redirect:'error',signal:AbortSignal.timeout(15000),...options
  });
  const headers={Authorization:'Bearer '+key};
  assert.equal((await request('/health')).status,200);
  assert.equal((await request('/v1/models')).status,401);
  const models=await request('/v1/models',{headers});
  assert.equal(models.status,503);
  assert.deepEqual(await models.json(),{error:{message:'Service unavailable',type:'gateway_error'}});
  const usage=await request('/api/usage?limit=1',{headers});
  assert.equal(usage.status,200);
  const text=await usage.text();
  assert.ok(!text.includes(key) && Array.isArray(JSON.parse(text).data));
  console.log('PASS: maintenance, API key authentication and historical usage');
}
main().catch(()=>{console.error('Maintenance smoke failed; response and credential details withheld.');process.exitCode=1;});
