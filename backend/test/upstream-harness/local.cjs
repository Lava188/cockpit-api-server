const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { createServer } = require('node:http');
const { channel } = require('node:diagnostics_channel');
const { mkdir, writeFile } = require('node:fs/promises');
const { join, resolve } = require('node:path');
const { createBudget, WORKLOADS, RESULT_DIRECTORY } = require('./controls.cjs');
const { createCorrelationCollector } = require('./evidence.cjs');
const fixtures = require('../fixtures/agent-workloads/workloads.json');

const MOCK_CREDENTIAL = 'synthetic-b1-local-bearer';
const MODEL = 'mock-upstream-v1';
const PUBLIC_MODEL = 'mock-purchased-v1';
const DEFAULT_LIMITS = Object.freeze({ requestCount: 1, maxOutputTokens: 32, maxDurationMs: 3000 });
const FRAME = value => 'data: ' + JSON.stringify(value) + '\n\n';

class ObservationSink extends EventEmitter {
  constructor(correlation, releaseTerminal, start) {
    super();
    this.correlation = correlation;
    this.releaseTerminal = releaseTerminal;
    this.start = start;
    this.headersSent = false;
    this.destroyed = false;
    this.writableEnded = false;
    this.firstEventMs = null;
    this.firstTextMs = null;
    this.semanticMatch = false;
  }

  setHeader() {}
  status() { return this; }
  set() { return this; }
  flushHeaders() { this.headersSent = true; }
  end() { this.writableEnded = true; }
  destroy() { this.destroyed = true; this.emit('close'); }

  observe(response) {
    if (response?.object !== 'response' || response.model !== PUBLIC_MODEL) return;
    this.correlation.observeResponseId(response.id);
    this.semanticMatch = response.output?.[0]?.content?.[0]?.text ===
      fixtures.W01.response.output[0].content[0].text;
  }

  json(response) {
    this.headersSent = true;
    this.observe(response);
    this.end();
  }

  write(frame) {
    const line = frame.split('\n').find(value => value.startsWith('data: '));
    if (!line || line === 'data: [DONE]') return true;
    const event = JSON.parse(line.slice(6));
    this.firstEventMs ??= Math.round(performance.now() - this.start);
    if (event.type === 'response.output_text.delta' && event.delta) {
      this.firstTextMs ??= Math.round(performance.now() - this.start);
      this.releaseTerminal();
    }
    if (event.type === 'response.completed') this.observe(event.response);
    return true;
  }
}

async function runLocal({ workload = 'gateway-json', mode = 'valid', limits = DEFAULT_LIMITS } = {}) {
  assert.ok(['gateway-json', 'gateway-sse'].includes(workload));
  assert.ok(['valid', 'zero', 'missing', 'redirect', 'timeout'].includes(mode));
  const { stream, fixture } = WORKLOADS[workload];
  const { GatewayTransport } = await import('../../dist/gateway/transport.js');
  const { ProviderService } = await import('../../dist/provider/provider.module.js');
  const { UpstreamPolicy } = await import('../../dist/sources/upstream-policy.js');
  const { SourceCredentials } = await import('../../dist/sources/credentials.js');

  const responseGate = Promise.withResolvers();
  const requestId = randomUUID(), executionId = randomUUID(), runId = randomUUID();
  const correlation = createCorrelationCollector('synthetic', randomBytes(32), MOCK_CREDENTIAL);
  const responseId = 'resp_' + randomUUID();
  let mockRequests = 0, observedResponses = 0, upstreamHttpStatus = null, observedAt = null;
  const server = createServer(async (req, res) => {
    try {
      mockRequests++;
      if (req.method !== 'POST' || req.url !== '/v1/responses') { res.writeHead(404).end(); return; }
      if (req.headers.authorization !== 'Bearer ' + MOCK_CREDENTIAL) { res.writeHead(401).end(); return; }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      assert.equal(body.model, MODEL);
      assert.equal(body.input, fixtures[fixture].request.input);
      assert.equal(body.max_output_tokens, limits.maxOutputTokens);
      if (mode === 'timeout') return;
      if (mode === 'redirect') { res.writeHead(302, { location: '/never-follow' }).end(); return; }
      const data = { ...fixtures.W01.response, object: 'response', id: responseId, model: MODEL,
        ignored: MOCK_CREDENTIAL };
      if (mode === 'zero') data.usage = { input_tokens: 0, output_tokens: 0, total_tokens: 0 };
      if (mode === 'missing') delete data.usage;
      const headers = { 'content-type': stream ? 'text/event-stream' : 'application/json',
        'x-request-id': 'req_' + randomUUID(), 'set-cookie': 'discard=' + MOCK_CREDENTIAL,
        'x-ignored': MOCK_CREDENTIAL };
      res.writeHead(200, headers);
      if (!stream) { res.end(JSON.stringify(data)); return; }
      res.write(FRAME(fixtures.W02.events[0]));
      await responseGate.promise;
      if (!res.destroyed) res.end(FRAME(fixtures.W02.events[1]) + FRAME({ ...fixtures.W02.events[2], response: data }));
    } catch {
      res.destroy();
    }
  });
  await new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', done);
  });
  const host = '127.0.0.1:' + server.address().port;
  const baseUrl = 'http://' + host + '/v1';
  const observation = channel('http.client.response.finish');
  const inspect = ({ request, response }) => {
    if (request.method !== 'POST' || request.path !== '/v1/responses' || request.getHeader('host') !== host) return;
    observedResponses++;
    upstreamHttpStatus = response.statusCode;
    observedAt = new Date().toISOString();
    correlation.observeHeaders(response.headersDistinct);
  };
  observation.subscribe(inspect);
  try {
    const configuredPolicy = new UpstreamPolicy({
      SOURCE_INTERNAL_ENDPOINTS: JSON.stringify([{ baseUrl, addresses: ['127.0.0.1'] }]),
    });
    const credentials = new SourceCredentials({
      SOURCE_ENCRYPTION_KEYS: JSON.stringify({ mock: randomBytes(32).toString('hex') }),
      SOURCE_ENCRYPTION_VERSION: 'mock', SOURCE_FINGERPRINT_KEY: randomBytes(32).toString('hex'),
    });
    const sourceId = randomUUID();
    const source = { id: sourceId, assignment_id: randomUUID(), base_url: baseUrl,
      supported_models: [MODEL], ...credentials.encrypt(MOCK_CREDENTIAL, sourceId) };
    const budget = createBudget(limits);
    const provider = new ProviderService(credentials, configuredPolicy);
    const protectedRequest = provider.request.bind(provider);
    provider.request = (selected, credential, signal, body, deadline) => {
      budget.attempt(body.max_output_tokens);
      return protectedRequest(selected, credential, signal, body, deadline);
    };
    const startedAt = new Date().toISOString(), started = performance.now();
    let authorized = false;
    const transport = new GatewayTransport(provider, { async claim(reference) {
      assert.equal(authorized, false);
      assert.deepEqual(reference, { requestId, executionId });
      authorized = true;
      return { ...reference, source, publicModel: PUBLIC_MODEL, upstreamModel: MODEL,
        deadline: Date.now() + budget.remainingMs() };
    } }, { async record() {} });
    const sink = new ObservationSink(correlation, responseGate.resolve, started);
    const { outcome } = await transport.forward({ requestId, executionId }, {
      ...fixtures[fixture].request, stream, model: PUBLIC_MODEL, max_output_tokens: limits.maxOutputTokens,
    }, sink);
    budget.stop();
    assert.equal(budget.attempted, mockRequests, 'loopback evidence and handoff count must agree');
    const report = {
      schemaVersion: 1, synthetic: true, runId, stage: 'local-transport-component', workload,
      providerAlias: 'loopback-mock', approvedModel: PUBLIC_MODEL, upstreamModel: MODEL, testScope: 'synthetic-only',
      startedAt, endedAt: new Date().toISOString(), attemptedRequests: budget.attempted, observedResponses,
      httpStatus: outcome.httpStatus, upstreamHttpStatus, outcome: outcome.status,
      latencyMs: { firstEvent: sink.firstEventMs, firstText: sink.firstTextMs, total: Math.round(performance.now() - started) },
      usage: outcome.usage,
      correlation: { ...correlation.summary(), gatewayRequestId: requestId, executionId, sourceAlias: 'mock-source',
        scopeAlias: 'mock-project', observedAt },
      lifecycle: { planned: true, dispatchAuthorized: authorized, outcomeObserved: true,
        usageReported: outcome.usage.state === 'valid', providerEvidenceVerified: false },
      providerEvidence: 'NOT_VERIFIED', limitations: ['SYNTHETIC_ONLY', 'NO_DATABASE_AUTHORITY', 'NO_PROVIDER_USAGE_EXPORT'],
    };
    return { report, semanticMatch: sink.semanticMatch };
  } finally {
    observation.unsubscribe(inspect);
    responseGate.resolve();
    server.closeAllConnections();
    await new Promise(done => server.close(done));
  }
}

async function main() {
  if (process.argv.length !== 2) throw new Error();
  const directory = resolve(__dirname, '../..', RESULT_DIRECTORY);
  await mkdir(directory, { recursive: true });
  for (const [workload, mode] of [['gateway-json', 'zero'], ['gateway-sse', 'missing']]) {
    const { report, semanticMatch } = await runLocal({ workload, mode });
    assert.equal(report.outcome, 'completed');
    assert.equal(semanticMatch, true);
    await writeFile(join(directory, report.runId + '.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify({ runId: report.runId, workload, outcome: report.outcome,
      usage: report.usage.state, reportDirectory: RESULT_DIRECTORY }));
  }
}

if (require.main === module) main().catch(() => {
  console.error('LOCAL_HARNESS_FAILED');
  process.exitCode = 1;
});
module.exports = { runLocal, MOCK_CREDENTIAL };
