const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createMockServer, USAGE} = require('../deploy/mock-upstream.cjs');

async function fixture(t) {
  const server = createMockServer({intervalMs: 60});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  return {url: `http://127.0.0.1:${server.address().port}`, server};
}
function request(url, body) {
  return fetch(url + '/v1/responses', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
}
test('staging mock returns deterministic JSON usage without reflecting sensitive input', async t => {
  const {url, server} = await fixture(t);
  assert.equal(server.address().address, '127.0.0.1');
  const models = await fetch(url + '/v1/models');
  assert.equal(models.status, 200);
  assert.deepEqual(await models.json(), {object: 'list', data: [{object: 'model', id: 'staging-mock'}]});
  const response = await request(url, {model: 'staging-mock', input: 'synthetic-private-marker'});
  assert.equal(response.status, 200);
  const text = await response.text();
  assert.ok(!text.includes('synthetic-private-marker'));
  const json = JSON.parse(text);
  assert.equal(json.status, 'completed');
  assert.deepEqual(json.usage, USAGE);
  assert.equal(json.output[0].content[0].text, 'mock ok');
});
test('staging mock emits incremental SSE in order and completes with deterministic usage', async t => {
  const {url} = await fixture(t);
  const response = await request(url, {model: 'staging-mock', stream: true});
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const reader = response.body.getReader();
  const first = await reader.read();
  let text = Buffer.from(first.value).toString();
  assert.match(text, /response.output_text.delta/);
  assert.ok(!text.includes('response.completed'), 'first event must be delivered before completion');
  let chunks = 1;
  while (true) { const part = await reader.read(); if (part.done) break; chunks++; text += Buffer.from(part.value).toString(); }
  const events = text.trim().split('\n\n').map(frame => JSON.parse(frame.split('\n').find(l => l.startsWith('data: ')).slice(6)));
  assert.ok(chunks >= 2);
  assert.deepEqual(events.map(e => e.type), ['response.output_text.delta', 'response.output_text.delta', 'response.completed']);
  assert.equal(events.slice(0, 2).map(e => e.delta).join(''), 'mock ok');
  assert.deepEqual(events[2].response.usage, USAGE);
});
test('staging mock rejects invalid, oversized and unknown requests', async t => {
  const {url} = await fixture(t);
  assert.equal((await request(url, {model: 'other'})).status, 400);
  assert.equal((await request(url, {model: 'staging-mock', stream: 'yes'})).status, 400);
  assert.equal((await request(url, {model: 'staging-mock', input: 'x'.repeat(65536)})).status, 413);
  assert.equal((await fetch(url + '/v1/responses', {method: 'POST', body: '{'})).status, 400);
  assert.equal((await fetch(url + '/unknown')).status, 404);
});
test('staging mock remains healthy after a client cancels SSE', async t => {
  const {url} = await fixture(t);
  const response = await request(url, {model: 'staging-mock', stream: true});
  const reader = response.body.getReader();
  await reader.read(); await reader.cancel();
  assert.equal((await fetch(url + '/health')).status, 200);
});

test('operator smoke verifies Gateway mock usage across a NestJS restart without admin credentials', async t => {
  const {database, provision} = require('./helpers.cjs');
  const {promisify} = require('node:util');
  const {execFile} = require('node:child_process');
  const fs = require('node:fs/promises');
  const path = require('node:path');
  const {randomUUID} = require('node:crypto');
  const {url: upstream} = await fixture(t);
  Object.assign(process.env, {
    UPSTREAM_BASE_URL: upstream + '/v1', UPSTREAM_API_KEY: 'staging-mock-placeholder',
    API_KEY_HASH_SECRET: 'synthetic-test-hash-secret-with-at-least-32-characters', ALLOWED_MODELS: 'staging-mock', RATE_LIMIT_RPM: '60'
  });
  const db = await database();
  let app;
  t.after(async () => { if (app) await app.close(); await db.close(); });
  const {createApp} = await import('../dist/application.js');
  app = await createApp(); await app.listen(0, '127.0.0.1');
  const address = new URL(await app.getUrl()); const port = Number(address.port);
  const key = await provision(app, db.pool);
  const state = path.resolve('.test-data', 'mock-operator-' + randomUUID() + '.json');
  t.after(() => fs.rm(state, {force: true}));
  const run = promisify(execFile);
  const options = {windowsHide: true, env: {...process.env, GATEWAY_CLIENT_KEY: key.raw, DATABASE_DIRECT_URL: ''}};
  const before = await run(process.execPath, ['scripts/staging-smoke.cjs', address.origin, 'before', state], options);
  assert.match(before.stdout, /PASS: health/);
  await app.close(); app = await createApp(); await app.listen(port, '127.0.0.1');
  const after = await run(process.execPath, ['scripts/staging-smoke.cjs', address.origin, 'after', state], options);
  assert.match(after.stdout, /PASS: both mock usage records/);
});
