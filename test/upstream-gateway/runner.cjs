const { createHash, randomBytes, randomUUID, timingSafeEqual } = require('node:crypto');
const { createServer } = require('node:http');
const { mkdir, readFile, rm, writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { database } = require('../helpers.cjs');
const { canonical } = require('../upstream-direct/authorization.cjs');

const reports = join(__dirname, '../../.test-data/upstream-gateway/reports');
const authoritySha256 = '6e74c850e9c5305073b7ea4683d746f46a915c422b80226e359ccf96ef59b801';
const frame = data => 'data: ' + JSON.stringify(data) + '\n\n';
const tokens = Object.freeze({ input_tokens: 3, output_tokens: 2, total_tokens: 5 });

async function loopbackMock(models, { quality = 'valid', gate, requests }) {
  const bearer = randomBytes(32).toString('hex');
  const expectedAuthorization = Buffer.from('Bearer ' + bearer);
  const server = createServer(async (req, res) => {
    try {
      const authorization = Buffer.from(req.headers.authorization || '');
      const authorized = authorization.length === expectedAuthorization.length &&
        timingSafeEqual(authorization, expectedAuthorization);
      const parts = [];
      for await (const part of req) parts.push(part);
      const body = JSON.parse(Buffer.concat(parts));
      const { smokeBody } = await import('../../dist/gateway/smoke-execution.js');
      const expected = { ...smokeBody(body.stream), model: models.upstream };
      const matched = typeof body.stream === 'boolean' && req.method === 'POST' && req.url === '/v1/responses' &&
        authorized && JSON.stringify(canonical(body)) === JSON.stringify(canonical(expected));
      requests.push({ matched, stream: body.stream === true });
      if (!matched) return res.writeHead(400).end();
      const usage = quality === 'zero' ? { input_tokens: 0, output_tokens: 0, total_tokens: 0 }
        : quality === 'missing' ? undefined : tokens;
      const response = { id: 'resp_' + randomUUID(), object: 'response', status: 'completed', model: models.upstream,
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'SHOP_TNS_TEST_OK' }] }],
        usage, metadata: { redaction_probe: bearer } };
      if (!body.stream) {
        return res.writeHead(200, { 'Content-Type': 'application/json', 'X-Mock-Secret': bearer })
          .end(JSON.stringify(response));
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(frame({ type: 'response.output_text.delta', delta: 'SHOP_TNS_TEST_OK' }));
      if (gate) await gate.promise;
      res.end(frame({ type: 'response.completed', response }));
    } catch {
      res.destroy();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return { bearer, baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
    close: () => { gate?.resolve(); server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); } };
}

async function setup({ quality, gate, wrapPool, maxAttemptMs = 2000 } = {}) {
  const { Pool } = await import('pg');
  const { ConfigService } = await import('@nestjs/config');
  const { ApiKeysRepository } = await import('../../dist/api-keys/api-keys.module.js');
  const { ClientsRepository } = await import('../../dist/clients/clients.module.js');
  const { SourceCredentials } = await import('../../dist/sources/credentials.js');
  const { smokeModels, smokeAdapter, smokeBody, smokeDigest } = await import('../../dist/gateway/smoke-execution.js');
  const { startSmokeGateway } = await import('../../dist/gateway/smoke-application.js');
  const requests = [];
  const upstream = await loopbackMock(smokeModels, { quality, gate, requests });
  let db, runtime, operator, app;
  const closeGateway = async () => { const current = app; app = undefined; await current?.close(); };
  const close = async () => {
    gate?.resolve();
    try { await closeGateway(); }
    finally {
      try { await Promise.all([runtime?.end(), operator?.end(), upstream.close()]); }
      finally { await db?.close(); }
    }
  };
  try {
    const authority = await readFile(join(__dirname, 'authority-v1.sql'));
    if (createHash('sha256').update(authority).digest('hex') !== authoritySha256) {
      throw new Error('Smoke authority checksum mismatch');
    }
    db = await database({ smoke: true });
    await db.pool.query(authority.toString('utf8'));
    const { rows: [acl] } = await db.pool.query(`
      SELECT NOT has_schema_privilege('gateway_runtime','gateway_smoke','USAGE')
        AND NOT has_table_privilege('b3_runtime','gateway_smoke.runs','SELECT')
        AND NOT has_table_privilege('b3_runtime','gateway_smoke.executions','INSERT,UPDATE,DELETE')
        AND NOT has_table_privilege('b3_operator','gateway_smoke.executions','SELECT,UPDATE')
        AND NOT has_function_privilege('b3_runtime','gateway_smoke.close_expired(uuid)','EXECUTE')
        AND NOT has_function_privilege('b3_operator','gateway_smoke.claim(uuid,uuid,uuid,uuid,text,text)','EXECUTE')
        AND NOT has_schema_privilege('b3_runtime','public','USAGE')
        AND NOT has_schema_privilege('b3_operator','public','USAGE') AS ok`);
    if (!acl.ok) throw new Error('Unexpected smoke role privileges');
    async function connectRole(role) {
      const password = randomBytes(24).toString('hex');
      await db.pool.query(`ALTER ROLE ${role} LOGIN PASSWORD '${password}'`);
      const url = new URL(db.url);
      url.username = role;
      url.password = password;
      const pool = new Pool({ connectionString: url.href, statement_timeout: 2500, connectionTimeoutMillis: 2500 });
      pool.on('error', () => {});
      return pool;
    }
    runtime = await connectRole('b3_runtime');
    operator = await connectRole('b3_operator');
    const authSecret = randomBytes(32).toString('hex');
    const keys = new ApiKeysRepository({ pool: db.pool }, new ConfigService({ API_KEY_HASH_SECRET: authSecret }));
    const addIdentity = async () => {
      const connection = await db.pool.connect();
      try {
        const clientId = await new ClientsRepository().create(connection, 'Local Gateway smoke Customer');
        return { clientId, ...await keys.create(connection, clientId, new Date(Date.now() + 120000)) };
      } finally { connection.release(); }
    };
    const identity = await addIdentity();
    const credentials = new SourceCredentials({
      SOURCE_ENCRYPTION_KEYS: JSON.stringify({ smoke: randomBytes(32).toString('hex') }),
      SOURCE_ENCRYPTION_VERSION: 'smoke', SOURCE_FINGERPRINT_KEY: randomBytes(32).toString('hex'),
    });
    const binding = { runId: randomUUID(), sourceId: randomUUID(), revisionId: randomUUID(), baseUrl: upstream.baseUrl };
    const workloads = [smokeBody(false), smokeBody(true)];
    binding.planDigest = smokeDigest(canonical({ binding, adapter: smokeAdapter, models: smokeModels,
      clientId: identity.clientId, keyId: identity.id, maxAttemptMs, workloads }));
    const envelope = credentials.encrypt(upstream.bearer, binding.sourceId);
    await db.pool.query(`INSERT INTO gateway_smoke.runs
      (run_id,approval_ref,plan_sha256,mode,client_id,api_key_id,source_id,credential_revision_id,adapter_id,
        adapter_version,scope_alias,base_url,public_model,upstream_model,credential,nonce,auth_tag,key_version,
        json_sha256,sse_sha256,output_cap,max_attempt_ms,cost_upper_bound,currency,cost_control_ref,valid_from,valid_until)
      VALUES ($1,$2,$3,'MOCK',$4,$5,$6,$7,$8,$9,'local-mock',$10,$11,$12,$13,$14,$15,$16,$17,$18,
        32,$19,0,'USD','loopback-only',clock_timestamp(),clock_timestamp()+interval '90 seconds')`,
    [binding.runId, 'local-' + binding.runId, binding.planDigest, identity.clientId, identity.id, binding.sourceId,
      binding.revisionId, smokeAdapter.id, smokeAdapter.version, binding.baseUrl, smokeModels.public, smokeModels.upstream,
      envelope.credential, envelope.nonce, envelope.auth_tag, envelope.key_version,
      ...workloads.map(smokeDigest), maxAttemptMs]);
    const start = async readOnly => {
      if (app) throw new Error('Smoke Gateway already running');
      app = await startSmokeGateway({ authUrl: db.runtimeUrl, authSecret, pool: wrapPool?.(runtime) ?? runtime,
        binding: { ...binding }, credentials, readOnly });
      return app.getUrl();
    };
    const request = async (path, { rawKey = identity.raw, body, signal } = {}) => {
      const headers = { ...(rawKey && { Authorization: 'Bearer ' + rawKey }),
        ...(body && { 'Content-Type': 'application/json' }) };
      return fetch((await app.getUrl()) + path, { method: body ? 'POST' : 'GET', headers,
        body: body && JSON.stringify(body), redirect: 'error', signal: signal ?? AbortSignal.timeout(10000) });
    };
    const revoke = () => operator.query('SELECT gateway_smoke.revoke($1)', [binding.runId]);
    const closeExpired = async () => (await operator.query('SELECT gateway_smoke.close_expired($1) AS closed',
      [binding.runId])).rows[0].closed;
    const evidence = async () => (await operator.query('SELECT gateway_smoke.evidence($1) AS entry',
      [binding.runId])).rows.map(row => row.entry);
    return { db, runtime, operator, upstream, binding, identity, addIdentity, workloads, requests,
      start, request, closeGateway, revoke, closeExpired, evidence, close };
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }
}

async function waitUsage(h, id, timeoutMs = 1500) {
  const end = performance.now() + timeoutMs;
  while (performance.now() < end) {
    const response = await h.request('/api/usage', { signal: AbortSignal.timeout(Math.max(1, Math.ceil(end - performance.now()))) });
    if (!response.ok) throw new Error('Smoke Usage unavailable');
    const entry = (await response.json()).data.find(row => row.request_id === id);
    if (entry) return entry;
    await delay(20);
  }
  throw new Error('Smoke Usage commit not confirmed');
}

function verifyOutput(text, h) {
  if (text.includes(h.upstream.bearer) || text.includes(h.identity.raw)) throw new Error('Smoke response exposed a credential');
}

async function runMock({ quality, wrapPool } = {}) {
  const gate = Promise.withResolvers();
  const h = await setup({ gate, quality, wrapPool, maxAttemptMs: 5000 });
  try {
    await h.start();
    const models = await h.request('/v1/models');
    if (!models.ok || (await models.json()).data.map(({ id }) => id).join() !== h.workloads[0].model) {
      throw new Error('Smoke model discovery mismatch');
    }
    const report = { runId: h.binding.runId, mode: 'MOCK', providerUsage: 'NOT_VERIFIED', attempts: [] };
    for (const body of h.workloads) {
      const started = performance.now();
      const response = await h.request('/v1/responses', { body });
      const id = response.headers.get('x-request-id');
      if (!response.ok || !id || response.headers.has('x-mock-secret')) throw new Error('Smoke HTTP response invalid');
      let terminal, firstEventMs = null, firstTextMs = null;
      if (body.stream) {
        if (!response.headers.get('content-type')?.startsWith('text/event-stream')) throw new Error('Smoke MIME mismatch');
        let pending = '', text = '';
        const decoder = new TextDecoder();
        for await (const chunk of response.body) {
          pending += decoder.decode(chunk, { stream: true });
          let boundary;
          while ((boundary = pending.indexOf('\n\n')) >= 0) {
            const block = pending.slice(0, boundary);
            pending = pending.slice(boundary + 2);
            verifyOutput(block, h);
            const line = block.split('\n').find(value => value.startsWith('data: '));
            if (!line) continue;
            const event = JSON.parse(line.slice(6));
            if (terminal) throw new Error('Smoke event after terminal');
            firstEventMs ??= Math.round(performance.now() - started);
            if (event.type === 'response.output_text.delta') {
              text += event.delta;
              firstTextMs ??= Math.round(performance.now() - started);
              gate.resolve();
            } else if (event.type === 'response.completed' && firstTextMs !== null) {
              terminal = event.response;
            }
          }
        }
        if (pending || decoder.decode() || text !== 'SHOP_TNS_TEST_OK') throw new Error('Smoke SSE text or EOF mismatch');
      } else {
        if (!response.headers.get('content-type')?.startsWith('application/json')) throw new Error('Smoke MIME mismatch');
        const reply = await response.text();
        verifyOutput(reply, h);
        terminal = JSON.parse(reply);
      }
      if (terminal?.status !== 'completed' || terminal.model !== body.model ||
        terminal.output?.[0]?.content?.[0]?.text !== 'SHOP_TNS_TEST_OK') throw new Error('Smoke terminal mismatch');
      const totalMs = Math.round(performance.now() - started);
      const usage = await waitUsage(h, id);
      if (usage.status !== 'completed' || usage.usage_state !== 'valid' || usage.source_id !== h.binding.sourceId ||
        usage.credential_revision_id !== h.binding.revisionId || usage.public_model !== body.model ||
        ['input_tokens', 'output_tokens', 'total_tokens'].some(key => usage[key] !== String(terminal.usage?.[key]))) {
        throw new Error('Smoke normalized Usage mismatch');
      }
      report.attempts.push({ workload: body.stream ? 'SSE' : 'JSON', firstEventMs, firstTextMs, totalMs, usage });
    }
    await h.revoke();
    await h.closeGateway();
    await h.db.restart();
    await h.start(true);
    const readback = await h.request('/api/usage');
    const entries = (await readback.json()).data;
    const operatorEvidence = await h.evidence();
    if (!readback.ok || JSON.stringify(entries) !== JSON.stringify(report.attempts.map(item => item.usage)) ||
      operatorEvidence.length !== 2 || (await h.request('/v1/responses', { body: h.workloads[0] })).status !== 503 ||
      h.requests.length !== 2 || !h.requests.every(request => request.matched)) throw new Error('Smoke restart or POST count mismatch');
    return { ...report, verdict: 'PASS', observedPosts: h.requests.length, readbackAfterRestart: true };
  } finally {
    await h.close();
  }
}

function reportPath(id) {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id ?? '')) throw new Error('Invalid smoke run ID');
  return join(reports, id + '.json');
}

async function main([command, id, ...extra]) {
  if (command === 'execute' || command === 'preflight') throw new Error('EXTERNAL_EXECUTION_DISABLED');
  if (command === 'mock' && id === undefined) {
    const report = await runMock();
    await mkdir(reports, { recursive: true });
    await writeFile(reportPath(report.runId), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify(report));
  } else if (command === 'evidence' && extra.length === 0) {
    console.log(JSON.stringify(JSON.parse(await readFile(reportPath(id), 'utf8'))));
  } else if (command === 'cleanup' && extra.length === 0) {
    await rm(reportPath(id), { force: true });
  } else throw new Error('Expected mock, evidence <run UUID>, or cleanup <run UUID>');
}

if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error(error.message === 'EXTERNAL_EXECUTION_DISABLED' ? error.message : 'B.3 local operation failed');
  process.exitCode = 1;
});
module.exports = { setup, runMock, waitUsage };
