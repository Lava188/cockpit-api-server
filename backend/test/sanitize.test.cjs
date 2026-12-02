const {test}=require('node:test');
const assert=require('node:assert/strict');

test('known upstream credential is redacted from nested JSON keys as well as values',async()=>{
  const {sanitizeJson}=await import('../dist/provider/sanitize.js');
  const secret='synthetic-secret"with-escape';
  const input={[secret]:{nested:[{['prefix-'+secret]:'echo '+secret}]}};
  const output=JSON.stringify(sanitizeJson(input,secret));
  assert.ok(!output.includes(JSON.stringify(secret).slice(1,-1)));
  assert.ok(output.includes('[REDACTED]'));
});

test('SSE also redacts escaped credential-shaped JSON keys',async()=>{
  const {SseObserver}=await import('../dist/gateway/sse.js');
  const secret='synthetic-secret"with-escape';
  const frame='data: '+JSON.stringify({type:'response.output_text.delta',[secret]:'safe'})+'\n\n';
  const output=new SseObserver(secret).push(Buffer.from(frame)).join('');
  assert.ok(!output.includes(JSON.stringify(secret).slice(1,-1)));
  assert.ok(output.includes('[REDACTED]'));
});
