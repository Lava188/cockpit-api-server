// Explicit opt-in: two small, billable requests to the configured REAL upstream.
// CLI credential output stays in memory. No prompts, responses or secrets are saved.
const assert = require('node:assert/strict');
const {spawn, execFile} = require('node:child_process');
const {promisify} = require('node:util');
const net = require('node:net');
const {join} = require('node:path');
const {mkdir, writeFile} = require('node:fs/promises');
const {existsSync, readFileSync} = require('node:fs');
const {createHmac} = require('node:crypto');
const {lookup} = require('node:dns/promises');
require('dotenv/config');
const run = promisify(execFile);
const root = join(__dirname, '..');
const adminPath = join(root, '.env.admin');
const adminEnv = existsSync(adminPath) ? require('dotenv').parse(readFileSync(adminPath)) : {};
const pause = ms => new Promise(r => setTimeout(r, ms));
const report = {verifiedAt: new Date().toISOString(), timezone: 'Asia/Saigon', checks: [], requests: []};
const pass = (check, details = {}) => {report.checks.push({check, status: 'PASS', ...details}); console.log('PASS: ' + check);};
let stage = 'configuration', child, capturedLogs = '', issued, pool;
const stagingUrl = process.env.STAGING_GATEWAY_URL;

async function requireTailnet(url) {
  assert.equal(url.protocol,'https:');assert.ok(url.hostname.endsWith('.ts.net'));
  assert.ok(!url.username&&!url.password&&!url.search&&!url.hash&&(!url.port||url.port==='443'));
  const addresses=await lookup(url.hostname,{all:true});
  assert.ok(addresses.length>0&&addresses.every(({address})=>{
    const parts=address.split('.').map(Number);
    return (parts.length===4&&parts[0]===100&&parts[1]>=64&&parts[1]<=127)||address.toLowerCase().startsWith('fd7a:115c:a1e0:');
  }));
}

async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const current = child;
  await new Promise(resolve => {current.once('exit', resolve); current.kill();});
  child = undefined;
}
async function start() {
  if(stagingUrl){
    const endpoint=new URL(stagingUrl);await requireTailnet(endpoint);assert.ok(['','/'].includes(endpoint.pathname));
    for(let i=0;i<150;i++){
      try{if((await fetch(endpoint.origin+'/health',{signal:AbortSignal.timeout(1000)})).ok)return endpoint.origin;}catch{}
      await pause(200);
    }
    throw new Error('Private HTTPS startup timed out');
  }
  const probe = net.createServer();
  await new Promise(r => probe.listen(0, '127.0.0.1', r));
  const port = probe.address().port;
  await new Promise(r => probe.close(r));
  const runtimeEnv = {...process.env, HOST: '127.0.0.1', PORT: String(port)};
  delete runtimeEnv.DATABASE_DIRECT_URL;
  child = spawn(process.execPath, ['dist/main.js'], {cwd: root, windowsHide: true,
    env: runtimeEnv, stdio: ['ignore', 'pipe', 'pipe']});
  child.on('error', () => {});
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => {
    capturedLogs += data.toString();
    if (capturedLogs.length > 65536) child?.kill();
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 150; i++) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error('Gateway startup failed');
    try {if ((await fetch(url + '/health', {signal: AbortSignal.timeout(500)})).ok) return url;} catch {}
    await pause(200);
  }
  throw new Error('Gateway startup timed out');
}
const cli = (...args) => run(process.execPath, ['dist/cli.js', ...args], {cwd: root, env: {...process.env,...adminEnv}, windowsHide: true, timeout: 30000, maxBuffer: 65536});

async function main() {
  if(stagingUrl){assert.equal(process.env.ALLOW_STAGING_RESTART,'yes');assert.equal(process.platform,'linux');}
  const {validateConfig} = await import('../dist/config.js');
  validateConfig(process.env);
  const {databaseOptions, migrationOptions} = await import('../dist/database/connection.js');
  const runtime = new URL(process.env.DATABASE_URL);
  const direct = new URL(migrationOptions({...process.env,...adminEnv}).connectionString);
  assert.ok(runtime.hostname.endsWith('.neon.tech') && runtime.hostname.split('.')[0].endsWith('-pooler'));
  assert.equal(runtime.hostname.replace(/-pooler(?=\.)/, ''), direct.hostname);
  assert.equal(runtime.pathname, direct.pathname);
  const upstream = new URL(process.env.UPSTREAM_BASE_URL);
  if(!['localhost','127.0.0.1','[::1]'].includes(upstream.hostname))await requireTailnet(upstream);
  assert.equal(upstream.pathname.replace(/\/$/, ''), '/v1');
  pass('Neon pooled runtime/direct migration configuration and loopback or private Tailscale upstream');
  const {Pool} = require('pg');
  pool = new Pool(databaseOptions(process.env.DATABASE_URL));pool.on('error', () => {});
  stage = 'Neon TLS and key inventory';
  const connection = await pool.connect();
  try {assert.equal(connection.connection.stream.encrypted, true);assert.equal(connection.connection.stream.authorized, true);}
  finally {connection.release();}
  const inventory = (await pool.query(`SELECT (SELECT count(*) FROM clients) AS clients,
    (SELECT count(*) FROM api_keys) AS keys,
    (SELECT count(*) FROM api_keys k JOIN clients c ON c.id=k.client_id WHERE k.active AND c.active
      AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at>now())) AS usable_keys`)).rows[0];
  pass('Verified Neon TLS and existing key inventory', {inventory});
  stage = 'real upstream availability';
  const catalog = await fetch(upstream.href.replace(/\/$/, '') + '/models', {
    headers: {Authorization: `Bearer ${process.env.UPSTREAM_API_KEY}`}, signal: AbortSignal.timeout(10000)});
  assert.equal(catalog.status, 200);
  const available = (await catalog.json()).data.map(x => x.id);
  const model = process.env.ALLOWED_MODELS.split(',').map(x => x.trim()).find(x => available.includes(x));
  assert.ok(model);
  pass('Real upstream reachable and allowlisted model available');
  stage = 'bootstrap CLI';
  // Stored hashes cannot recover a raw key. Reuse a supplied usable local key,
  // otherwise issue an expiring test credential through the EXISTING CLI.
  let raw = process.env.GATEWAY_CLIENT_KEY;
  let identity;
  if (/^gw_[A-Za-z0-9_-]{43}$/.test(raw ?? '')) {
    const hash = createHmac('sha256', process.env.API_KEY_HASH_SECRET).update(raw).digest('hex');
    identity = (await pool.query(`SELECT k.id,k.client_id FROM api_keys k JOIN clients c ON c.id=k.client_id
      WHERE k.key_hash=$1 AND k.active AND c.active AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at>now())`, [hash])).rows[0];
  }
  if (!identity) {
    const output = await cli('bootstrap', 'Task 0.2 real E2E ' + new Date().toISOString(), new Date(Date.now() + 86400000).toISOString());
    issued = JSON.parse(output.stdout.trim().split('\n').at(-1));
    raw = issued.apiKey;
    assert.match(raw, /^gw_[A-Za-z0-9_-]{43}$/);
    identity = {id: issued.apiKeyId, client_id: issued.clientId};
    pass('Existing bootstrap CLI issued expiring test key without displaying it');
  } else pass('Reused supplied usable gateway key');
  const hash = (await pool.query('SELECT key_hash FROM api_keys WHERE id=$1', [identity.id])).rows[0].key_hash;
  assert.equal(hash, createHmac('sha256', process.env.API_KEY_HASH_SECRET).update(raw).digest('hex'));
  pass('Only matching HMAC-SHA256 key hash stored');
  stage = 'local gateway startup';
  let url = await start();
  const headers = {Authorization: `Bearer ${raw}`, 'Content-Type': 'application/json'};
  const secrets = [raw, process.env.UPSTREAM_API_KEY, process.env.API_KEY_HASH_SECRET, process.env.DATABASE_URL, process.env.DATABASE_DIRECT_URL,
    decodeURIComponent(runtime.password), decodeURIComponent(direct.password)].filter(Boolean);
  function assertNoSecrets(text) {for (const value of secrets) assert.ok(!text.includes(value) && !text.includes(JSON.stringify(value).slice(1, -1)));}
  async function verifyRow(id, usage) {
    assert.ok(usage && ['input_tokens','output_tokens','total_tokens'].every(k => Number.isSafeInteger(usage[k]) && usage[k] >= 0));
    const row = (await pool.query('SELECT * FROM api_requests WHERE id=$1 AND client_id=$2 AND api_key_id=$3', [id, identity.client_id, identity.id])).rows[0];
    assert.equal(row.status, 'completed');assert.equal(row.http_status, 200);assert.ok(row.completed_at);
    for (const field of ['input_tokens','output_tokens','total_tokens']) assert.equal(row[field], String(usage[field]));
    return {id, status: row.status, inputTokens: row.input_tokens, outputTokens: row.output_tokens, totalTokens: row.total_tokens};
  }
  stage = 'real non-streaming request';
  const requestBody = {model, input: 'Reply with exactly OK.', max_output_tokens: 64, store: false};
  const jsonResponse = await fetch(url + '/v1/responses', {method: 'POST', headers, body: JSON.stringify({...requestBody, stream: false}), signal: AbortSignal.timeout(135000)});
  assert.equal(jsonResponse.status, 200);
  const jsonText = await jsonResponse.text();assertNoSecrets(jsonText);assertNoSecrets(JSON.stringify([...jsonResponse.headers]));
  const json = JSON.parse(jsonText);
  assert.equal(json.status, 'completed');
  assert.ok(Array.isArray(json.output) && json.output.length > 0);
  report.requests.push({mode: 'json', ...await verifyRow(jsonResponse.headers.get('x-request-id'), json.usage)});
  pass('Real JSON response completed and exact token usage persisted to Neon');
  stage = 'real streaming SSE request';
  const started = performance.now();
  const response = await fetch(url + '/v1/responses', {method: 'POST', headers, body: JSON.stringify({...requestBody, stream: true}), signal: AbortSignal.timeout(135000)});
  assert.equal(response.status, 200);assert.ok(response.headers.get('content-type').includes('text/event-stream'));
  const decoder = new TextDecoder();let buffer = '', text = '', chunks = 0, frames = 0, deltas = 0, completed, firstEventMs;
  for await (const chunk of response.body) {
    chunks++;const value = decoder.decode(chunk, {stream: true});buffer += value;text += value;
    assert.ok(text.length < 2 * 1024 * 1024);
    let match;
    while ((match = /\r?\n\r?\n/.exec(buffer))) {
      const frame = buffer.slice(0, match.index);buffer = buffer.slice(match.index + match[0].length);
      const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
      if (!data || data === '[DONE]') continue;
      const event = JSON.parse(data);frames++;firstEventMs ??= Math.round(performance.now() - started);
      assert.ok(!['response.failed','response.incomplete','error'].includes(event.type));
      if (event.type === 'response.output_text.delta') {assert.ok(!completed);deltas++;}
      if (event.type === 'response.completed') completed = event.response;
    }
  }
  assertNoSecrets(text);assertNoSecrets(JSON.stringify([...response.headers]));
  assert.equal(completed?.status, 'completed');assert.ok(deltas > 0);assert.ok(chunks > 1);
  report.requests.push({mode: 'sse', ...await verifyRow(response.headers.get('x-request-id'), completed.usage), chunks, frames, deltas, firstEventMs, completedMs: Math.round(performance.now() - started)});
  pass('Real incremental SSE completed and exact token usage persisted to Neon');
  stage = 'restart persistence';
  if(stagingUrl){
    assert.equal(process.env.ALLOW_STAGING_RESTART,'yes');
    assert.equal(process.platform,'linux');
    await run('/usr/bin/systemctl',['restart','cockpit-api-gateway'],{env:{PATH:process.env.PATH},timeout:60000});
  }else await stop();
  url = await start();
  const usageResponse = await fetch(url + '/api/usage?limit=100', {headers, signal: AbortSignal.timeout(15000)});
  assert.equal(usageResponse.status, 200);
  const usageText = await usageResponse.text();assertNoSecrets(usageText);
  const rows = JSON.parse(usageText).data;
  for (const request of report.requests) assert.ok(rows.some(row => row.id === request.id && row.status === 'completed' && row.total_tokens === request.totalTokens));
  pass('Both real requests remain available through authenticated usage after process restart');
  stage = 'log redaction';
  assertNoSecrets(capturedLogs);
  pass('Known credentials absent from gateway responses, usage and captured process logs');
}

(async () => {
  try {await main();}
  catch {report.checks.push({check: stage, status: 'FAIL'});console.error('FAIL: ' + stage + ' (raw errors and payloads withheld)');process.exitCode = 1;}
  finally {
    try {
      if (issued) {await cli('revoke', issued.apiKeyId);pass('Only newly issued test key revoked; real usage evidence retained');}
    } catch {report.checks.push({check: 'test key revocation', status: 'FAIL'});console.error('FAIL: test key revocation; key has 24-hour expiry');process.exitCode = 1;}
    await stop();if (pool) await pool.end();
    await mkdir(join(root, '.test-data'), {recursive: true});
    await writeFile(join(root, '.test-data', 'real-e2e-latest.json'), JSON.stringify(report, null, 2) + '\n');
    console.log('Sanitized evidence: .test-data/real-e2e-latest.json');
  }
})();
