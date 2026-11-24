// Runtime-client-only smoke: no dotenv auto-load, DB URL or administrative CLI.
// node --env-file=PROTECTED_CLIENT_ENV scripts/staging-smoke.cjs URL before|after STATE_FILE
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const dns = require('node:dns/promises');
function tailnet(ip) {
  const p = ip.split('.').map(Number);
  return p.length === 4 && p[0] === 100 && p[1] >= 64 && p[1] <= 127 ||
    ip.toLowerCase().startsWith('fd7a:115c:a1e0:');
}
async function main() {
  const [rawUrl, phase, stateFile] = process.argv.slice(2);
  assert.ok(rawUrl && ['before', 'after'].includes(phase) && stateFile);
  assert.ok(process.env.GATEWAY_CLIENT_KEY && !process.env.DATABASE_DIRECT_URL);
  assert.notEqual(process.env.NODE_TLS_REJECT_UNAUTHORIZED, '0');
  const url = new URL(rawUrl);
  assert.ok(!url.username && !url.password && !url.search && !url.hash && url.pathname === '/');
  if (!(url.protocol === 'http:' && url.hostname === '127.0.0.1')) {
    assert.equal(url.protocol, 'https:');
    assert.equal(url.hostname, 'api-gateway-staging.tail35086c.ts.net');
    const addresses = await dns.lookup(url.hostname, {all: true});
    assert.ok(addresses.length && addresses.every(a => tailnet(a.address)));
  }
  const base = url.origin;
  const headers = {Authorization: 'Bearer ' + process.env.GATEWAY_CLIENT_KEY, 'Content-Type': 'application/json'};
  const get = (route, extra = {}) => fetch(base + route, {redirect: 'error', signal: AbortSignal.timeout(15000), ...extra});
  assert.equal((await get('/health')).status, 200);
  async function verifyUsage(ids) {
    const result = await get('/api/usage?limit=100', {headers});
    assert.equal(result.status, 200);
    const text = await result.text(); assert.ok(!text.includes(process.env.GATEWAY_CLIENT_KEY));
    const rows = JSON.parse(text).data;
    for (const id of ids) {
      const matches = rows.filter(r => r.id === id);
      assert.equal(matches.length, 1);
      const row = matches[0];
      assert.equal(row.status, 'completed'); assert.equal(row.requested_model, 'staging-mock');
      for (const [k, v] of Object.entries({input_tokens: 2, output_tokens: 3, total_tokens: 5})) assert.equal(Number(row[k]), v);
    }
  }
  if (phase === 'after') {
    const state = JSON.parse(await fs.readFile(stateFile, 'utf8'));
    assert.equal(state.origin, base);
    assert.ok(state.ids.length === 2 && state.ids.every(id => /^[0-9a-f-]{36}$/.test(id)));
    await verifyUsage(state.ids);
    console.log('PASS: both mock usage records remain available after operator restart');
    return;
  }
  assert.equal((await get('/api/usage')).status, 401);
  assert.equal((await get('/api/usage', {headers: {Authorization: 'Bearer invalid'}})).status, 401);
  const ids = [];
  for (const stream of [false, true]) {
    const response = await get('/v1/responses', {method: 'POST', headers, body: JSON.stringify({model: 'staging-mock', input: 'synthetic staging smoke', stream})});
    assert.equal(response.status, 200);
    const id = response.headers.get('x-request-id'); assert.match(id || '', /^[0-9a-f-]{36}$/); ids.push(id);
    if (!stream) {
      const json = await response.json(); assert.equal(json.status, 'completed');
      assert.deepEqual(json.usage, {input_tokens: 2, output_tokens: 3, total_tokens: 5});
    } else {
      assert.match(response.headers.get('content-type'), /text\/event-stream/);
      const decoder = new TextDecoder(); let buffer = '', deltas = 0, firstDelta, completed;
      for await (const bytes of response.body) {
        buffer += decoder.decode(bytes, {stream: true});
        let separator;
        while ((separator = /\r?\n\r?\n/.exec(buffer))) {
          const frame = buffer.slice(0, separator.index); buffer = buffer.slice(separator.index + separator[0].length);
          const raw = frame.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n');
          if (!raw || raw === '[DONE]') continue;
          const event = JSON.parse(raw);
          if (event.type === 'response.output_text.delta') { deltas++; firstDelta ??= performance.now(); }
          if (event.type === 'response.completed') {
            completed = performance.now();
            assert.deepEqual(event.response.usage, {input_tokens: 2, output_tokens: 3, total_tokens: 5});
          }
        }
      }
      assert.ok(deltas === 2 && completed - firstDelta >= 100, 'SSE must arrive incrementally');
    }
  }
  await verifyUsage(ids);
  await fs.mkdir(path.dirname(path.resolve(stateFile)), {recursive: true});
  await fs.writeFile(stateFile, JSON.stringify({origin: base, ids}) + '\n', {mode: 0o600, flag: 'wx'});
  console.log('PASS: health, missing/invalid keys, JSON, incremental SSE and persisted mock usage');
}
main().catch(() => { console.error('Staging mock smoke FAIL; details withheld. Check configuration and the failed gate locally.'); process.exitCode = 1; });
