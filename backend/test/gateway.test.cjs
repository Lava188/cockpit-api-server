const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { database, provision } = require('./helpers.cjs');

test('milestone 1: JSON and incremental ordered SSE', async () => {
  const frames = [
    'event: response.created\ndata: {"type":"response.created"}\n\n',
    'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Hi"}\n\n',
    'event: response.completed\ndata: {"type":"response.completed","response":{"usage":{"input_tokens":2,"output_tokens":1,"total_tokens":3}}}\n\n',
  ];
  let release;
  const barrier = new Promise(r => { release = r; });
  const upstream = http.createServer(async (req, res) => {
    let raw = ''; for await (const c of req) raw += c;
    assert.equal(req.headers.authorization, 'Bearer upstream-test-secret');
    if (JSON.parse(raw || '{}').stream) {
      res.writeHead(200, {'Content-Type':'text/event-stream'}); res.write(frames[0]);
      await barrier; res.end(frames.slice(1).join(''));
    } else { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(req.url.endsWith('models') ? { object:'list', data:[{id:'test-model'}] } : {id:'resp_1', output:[], usage:{input_tokens:2,output_tokens:1,total_tokens:3}})); }
  });
  await new Promise(r => upstream.listen(0, '127.0.0.1', r));
  Object.assign(process.env, { UPSTREAM_BASE_URL:`http://127.0.0.1:${upstream.address().port}/v1`, UPSTREAM_API_KEY:'upstream-test-secret', API_KEY_HASH_SECRET:'test-only-hash-secret-at-least-32-characters', ALLOWED_MODELS:'test-model' });
  const db = await database();
  const { createApp } = await import('../dist/application.js');
  const app = await createApp(); await app.listen(0, '127.0.0.1');
  const url = await app.getUrl();
  const {headers} = await provision(app, db.pool);
  try {
    const catalog = await fetch(`${url}/v1/models`,{headers}); assert.equal(catalog.status,200); assert.equal((await catalog.json()).data[0].id,'test-model');
    const json = await fetch(`${url}/v1/responses`, {method:'POST', headers,body:JSON.stringify({model:'test-model', input:'Hi'})});
    assert.equal((await json.json()).id,'resp_1');
    const stream = await fetch(`${url}/v1/responses`, {method:'POST', headers,body:JSON.stringify({model:'test-model',input:'Hi',stream:true})});
    const reader = stream.body.getReader();
    const first = await reader.read(); assert.equal(Buffer.from(first.value).toString(),frames[0]);
    release(); let text = Buffer.from(first.value).toString();
    while (true) { const c=await reader.read(); if(c.done) break; text+=Buffer.from(c.value).toString(); }
    assert.equal(text,frames.join(''));
    const rows=(await db.pool.query("SELECT * FROM api_requests WHERE endpoint='/v1/responses' ORDER BY created_at")).rows;
    assert.equal(rows.length,2);
    for(const row of rows){assert.equal(row.status,'completed');assert.equal(row.input_tokens,'2');assert.equal(row.output_tokens,'1');assert.equal(row.total_tokens,'3');}
  } finally { release(); await app.close(); await db.close(); upstream.closeAllConnections(); await new Promise(r=>upstream.close(r)); }
});
