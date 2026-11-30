const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { mkdir, writeFile } = require('node:fs/promises');
const { resolve, join } = require('node:path');
const { createBudget, readDocument } = require('../upstream-harness/controls.cjs');
const { createCorrelationCollector } = require('../upstream-harness/evidence.cjs');
const { prepare, planDigest, consumeAuthorization, WORKLOADS, ACK, bodyFor } = require('./authorization.cjs');
const { createJoinKey, cleanupJoinKey, compareSynthetic, validReport } = require('./report.cjs');
const baseApproval = require('../fixtures/upstream-direct/approval.example.json');
const basePlan = require('../fixtures/upstream-direct/run.example.json');
const baseReview = require('../fixtures/upstream-direct/review.example.json');
const { deliveryObservation } = require('./delivery.cjs');

const DIRECTORY = resolve(__dirname, '../../.test-data/upstream-direct');
const CREDENTIAL = 'synthetic-b2-only-credential';
const MODEL = 'mock-direct-model-v1';
const PROVIDER_RECORDS = Object.freeze([
  { requestId: 'req_json_demo', usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 } },
  { requestId: 'req_sse_demo', usage: { input_tokens: 8, output_tokens: 4, total_tokens: 12 } },
]);

function configuration(approval) {
  return { TEST_UPSTREAM_BASE_URL: approval.endpoint, TEST_UPSTREAM_MODEL: approval.model };
}

// The mock always uses a synthetic approval and credential.
function syntheticPlan(now = Date.now(), limits = basePlan.limits) {
  const approval = { ...structuredClone(baseApproval), status: 'APPROVED', provider: 'loopback-mock', model: MODEL,
    validFrom: new Date(now - 1000).toISOString(), validUntil: new Date(now + 120000).toISOString() };
  const plan = { ...structuredClone(basePlan), runId: randomUUID(), operatorApprovalRef: randomUUID(), limits: structuredClone(limits) };
  const review = { ...structuredClone(baseReview), status: 'APPROVED', operatorApprovalRef: plan.operatorApprovalRef,
    planSha256: planDigest(approval, plan) };
  return { approval, plan, review, configuration: configuration(approval) };
}

const nullUsage = () => ({ state: 'incomplete', inputTokens: null, outputTokens: null, totalTokens: null });
const frame = value => 'data: ' + JSON.stringify(value) + '\n\n';

function acknowledgement(response) {
  if (!Array.isArray(response?.output)) return false;
  const messages = response.output.filter(item => item?.type === 'message' && item.role === 'assistant');
  const content = messages[0]?.content;
  return messages.length === 1 && Array.isArray(content) && content.length === 1 &&
    content[0]?.type === 'output_text' && content[0]?.text === ACK;
}

async function readStream(response, observer, observeEvent, signal, delivery, maxBytes = Infinity) {
  let received = 0;
  for await (const chunk of response.body) {
    received += chunk.length;
    if (received > maxBytes) throw new Error('RESPONSE_SIZE_LIMIT');
    const receive = delivery?.receive();
    signal.throwIfAborted();
    const frames = observer.push(chunk);
    for (let index = 0; index < frames.length; index++) {
      const line = frames[index].split('\n').find(value => value.startsWith('data: '));
      const event = line && line !== 'data: [DONE]' ? JSON.parse(line.slice(6)) : null;
      observeEvent(event, observer.frameObservations[index], receive);
    }
  }
  signal.throwIfAborted();
  return observer.finish();
}

async function attemptDirect({ policy, base, plan, model, workload, key, budget, parentSignal, runSignal, runDeadline, releaseTerminal, credential, providerScope, approvedBody, deliveryEvidence = false, protocolDiagnostics = false, acceptance }) {
  const { readJson } = await import('../../dist/provider/sanitize.js');
  const { authoritativeJson, outputBoundIssue, safeReportedModel } = await import('../../dist/protocol/responses.js');
  const { UsageObservation } = await import('../../dist/protocol/usage.js');
  const { SseObserver } = await import('../../dist/gateway/sse.js');
  const stream = workload === 'B204';
  const request = approvedBody ?? bodyFor(model, stream, plan.limits);
  if (Buffer.byteLength(request.input) > plan.maxInputBytes) throw new Error('INPUT_LIMIT');
  if (acceptance && Buffer.byteLength(JSON.stringify(request)) > acceptance.requestBytes) throw new Error('REQUEST_BODY_LIMIT');
  const collector = createCorrelationCollector(providerScope ? 'openai' : 'synthetic', key, credential);
  const requestDuration = Math.min(plan.requestTimeoutMs, budget.remainingMs());
  const attemptDeadline = Date.now() + requestDuration;
  const timer = AbortSignal.timeout(requestDuration);
  const transportAbort = new AbortController();
  const signal = AbortSignal.any([timer, transportAbort.signal, runSignal]);
  signal.throwIfAborted();
  if (Date.now() >= runDeadline) throw new Error('RUN_DEADLINE');
  budget.attempt(request.max_output_tokens);
  const dispatchedAt = new Date().toISOString();
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  const delivery = deliveryEvidence && stream ? deliveryObservation(start) : null;
  const usage = new UsageObservation();
  const streamEvents = { data: 0, text: 0, terminal: 0 };
  let httpStatus = null, outcome = 'failed', firstEvent = null, firstText = null;
  let modelMatched = false, semanticMatch = false, lifecycleComplete = false;
  let phase = 'TRANSPORT', incompleteReason = null, reportedModel = null, outputIssue = null, requestFlushed = false;
  function observeMetadata(value) {
    if (!acceptance || !value) return;
    reportedModel = safeReportedModel(value.model, credential);
    outputIssue ??= outputBoundIssue(value, request.max_output_tokens);
  }
  function observeResponse(response) {
    if (response?.object !== 'response') return;
    collector.observeResponseId(response.id);
    modelMatched = response.model === model;
    semanticMatch = acknowledgement(response);
    const reason = response.incomplete_details?.reason;
    if (reason === 'max_output_tokens' || reason === 'content_filter') incompleteReason = reason;
  }
  try {
    const deadline = Math.min(runDeadline, Date.now() + budget.remainingMs(), acceptance ? attemptDeadline : Infinity);
    const response = await policy.request(base, credential, signal, request, deadline, observation => {
      httpStatus = observation.status;
      collector.observeHeaders({ 'x-request-id': observation.requestId });
    }, providerScope, acceptance ? () => { requestFlushed = true; } : undefined);
    if (!stream || !response.ok) {
      phase = 'JSON_CONTENT_TYPE';
      if (response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        throw new Error('INVALID_JSON_CONTENT_TYPE');
      }
      phase = 'JSON_PARSE';
      const raw = await readJson(response, signal, acceptance?.responseBytes);
      signal.throwIfAborted();
      observeMetadata(raw);
      phase = 'JSON_ENVELOPE';
      const terminal = authoritativeJson(raw, response.ok);
      if (!acceptance || raw?.object === 'response') usage.observe(terminal.usage);
      lifecycleComplete = true;
      outcome = response.ok ? terminal.status : 'failed';
      if (response.ok) observeResponse(raw);
    } else {
      phase = 'SSE_CONTENT_TYPE';
      if (!response.body || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'text/event-stream') {
        throw new Error('INVALID_STREAM');
      }
      phase = 'SSE_FRAMING';
      let status, deltaText = '', sequence = -1;
      const observer = new SseObserver(credential, undefined, true, !!acceptance);
      const clean = await readStream(response, observer, (event, frameResult, receive) => {
        if (event) {
          streamEvents.data++;
          firstEvent ??= elapsed();
        }
        if (event?.sequence_number !== undefined) {
          phase = 'SSE_SEQUENCE';
          if (!Number.isSafeInteger(event.sequence_number) || event.sequence_number <= sequence) throw new Error('INVALID_SEQUENCE');
          sequence = event.sequence_number;
          phase = 'SSE_FRAMING';
        }
        if (event?.type === 'response.output_text.delta' && typeof event.delta === 'string' && event.delta) {
          if (status) throw new Error('DELTA_AFTER_TERMINAL');
          streamEvents.text++;
          firstText ??= elapsed();
          delivery?.text(receive);
          releaseTerminal();
          deltaText = (deltaText + event.delta.slice(0, ACK.length + 1)).slice(0, ACK.length + 1);
        }
        if (frameResult.terminal) {
          observeMetadata(frameResult.responseMetadata);
          streamEvents.terminal++;
          delivery?.terminal(receive);
          status = frameResult.outcome;
          usage.observe(frameResult.usage);
          if (status === 'completed' || (protocolDiagnostics && status === 'incomplete')) observeResponse(event?.response);
        }
      }, signal, delivery, acceptance?.responseBytes);
      lifecycleComplete = clean && status !== undefined;
      outcome = lifecycleComplete ? status : 'incomplete';
      if (clean && status === undefined) phase = 'SSE_TERMINAL';
      semanticMatch &&= deltaText === ACK;
    }
  } catch (error) {
    if (acceptance && (error.message === 'RESPONSE_SIZE_LIMIT' || error.message === 'Upstream body exceeds limit')) {
      phase = 'RESPONSE_SIZE_LIMIT';
    }
    outcome = parentSignal.aborted ? 'cancelled' : timer.aborted || runSignal.aborted || budget.remainingMs() === 0 ? 'timeout' :
      firstEvent !== null ? 'incomplete' : 'failed';
    lifecycleComplete = false;
  } finally {
    transportAbort.abort();
  }
  const usageSummary = usage.summary(lifecycleComplete);
  const protocol = { incompleteReason, streamEvents: stream ? streamEvents : null,
    failureAt: outputIssue ?? (!lifecycleComplete ? phase : httpStatus >= 400 ? 'HTTP_STATUS' : outcome !== 'completed' ? 'RESPONSE_STATUS' :
      !modelMatched ? 'RESPONSE_MODEL' : !semanticMatch ? 'ACKNOWLEDGEMENT' : usageSummary.state !== 'valid' ? 'USAGE' : null) };
  return { workload, httpStatus, outcome, modelMatched, semanticMatch,
    ...(protocolDiagnostics && { protocol }),
    ...(acceptance && { reportedModel, requestFlushed: requestFlushed || httpStatus !== null, dispatchedAt, completedAt: new Date().toISOString() }),
    ...(providerScope && { dispatchedAt, completedAt: new Date().toISOString(), streamEvents: stream ? streamEvents : null }),
    latencyMs: { firstEvent, firstText, total: elapsed() }, usage: usageSummary,
    ...(delivery && { delivery: delivery.summary(lifecycleComplete && outcome === 'completed' &&
      modelMatched && semanticMatch && usageSummary.state === 'valid') }),
    correlation: collector.summary() };
}

async function runLocal(root, { mode = 'normal', artifacts = syntheticPlan(), signal = new AbortController().signal } = {}) {
  assert.ok(['normal', 'missing', 'conflict', 'redirect', 'timeout', 'wrong-model', 'missing-id'].includes(mode));
  const { approval, plan, review, configuration: config } = structuredClone(artifacts);
  // Explicit local-only fixture identity. No caller-supplied endpoint or bearer reaches transport.
  if (approval.provider !== 'loopback-mock' || approval.model !== MODEL) throw new Error('SYNTHETIC_IDENTITY_REQUIRED');
  const preflight = await prepare(approval, plan, review, config);
  if (preflight.configuration !== 'VALID') throw new Error(preflight.configuration);
  signal.throwIfAborted();
  await consumeAuthorization(join(root, 'ledger'), plan.operatorApprovalRef, plan.runId, review.planSha256, approval.validUntil);
  const key = await createJoinKey(root, plan.runId, Date.now() + plan.joinRetentionMs);
  const { UpstreamPolicy } = await import('../../dist/sources/upstream-policy.js');
  let requests = 0;
  const terminalGate = Promise.withResolvers();
  const server = createServer(async (req, res) => {
    try {
      requests++;
      if (req.method !== 'POST' || req.url !== '/v1/responses') { res.writeHead(404).end(); return; }
      if (req.headers.authorization !== 'Bearer ' + CREDENTIAL) { res.writeHead(401).end(); return; }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const request = JSON.parse(Buffer.concat(chunks));
      const stream = requests === 2;
      assert.deepEqual(request, bodyFor(approval.model, stream, plan.limits));
      if (mode === 'timeout') return;
      if (mode === 'redirect') { res.writeHead(302, { location: '/must-not-follow' }).end(); return; }
      const record = PROVIDER_RECORDS[Number(stream)];
      const headers = { 'content-type': stream ? 'text/event-stream' : 'application/json',
        'set-cookie': 'synthetic=' + CREDENTIAL, 'x-ignored': CREDENTIAL };
      if (mode !== 'missing-id') headers['x-request-id'] = record.requestId;
      const response = { object: 'response', id: 'resp_demo_' + requests, status: 'completed',
        model: mode === 'wrong-model' ? 'wrong' : approval.model, error: null,
        output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: ACK }] }],
        usage: mode === 'missing' ? undefined : record.usage };
      res.writeHead(200, headers);
      if (!stream) { res.end(JSON.stringify(response)); return; }
      res.write(frame({ type: 'response.created', sequence_number: 0 }));
      res.write(frame({ type: 'response.output_text.delta', sequence_number: 1, delta: ACK.slice(0, 8) }));
      await terminalGate.promise;
      if (res.destroyed) return;
      res.write(frame({ type: 'response.output_text.delta', sequence_number: 2, delta: ACK.slice(8) }));
      res.write(frame({ type: 'response.completed', sequence_number: 3, response }));
      if (mode === 'conflict') res.write(frame({ type: 'response.completed', sequence_number: 4,
        response: { ...response, usage: { input_tokens: 3, output_tokens: 1, total_tokens: 4 } } }));
      res.end();
    } catch { res.destroy(); }
  });
  try {
    await new Promise((done, fail) => {
      server.once('error', fail);
      server.listen(0, '127.0.0.1', done);
    });
    const base = 'http://127.0.0.1:' + server.address().port + '/v1';
    const policy = new UpstreamPolicy({ SOURCE_INTERNAL_ENDPOINTS: JSON.stringify([{ baseUrl: base, addresses: ['127.0.0.1'] }]) });
    const report = await runDirect(root, { approval, plan, policy, base, signal, synthetic: true,
      credential: CREDENTIAL, joinKey: key, releaseTerminal: terminalGate.resolve, started: Date.now() });
    return { report, requests };
  } finally {
    terminalGate.resolve();
    server.closeAllConnections();
    await new Promise(done => server.close(done));
  }
}

async function runDirect(root, { approval, plan, policy, base, signal, synthetic, credential, joinKey,
  releaseTerminal = () => {}, providerScope, started }) {
  const startedAt = new Date(started).toISOString();
  const budget = createBudget(plan.limits);
  const runDeadline = started + plan.limits.maxDurationMs;
  const runSignal = AbortSignal.any([signal, AbortSignal.timeout(Math.max(0,
    Math.min(plan.limits.maxDurationMs, runDeadline - Date.now())))]);
  const attempts = [];
  for (const workload of WORKLOADS) {
    if (!budget.remainingMs() || runSignal.aborted || Date.now() >= runDeadline) break;
    let observation;
    try { observation = await attemptDirect({ policy, base, plan, model: approval.model, workload,
      key: joinKey, budget, parentSignal: signal, runSignal, runDeadline, releaseTerminal, credential, providerScope }); }
    catch (error) { if (runSignal.aborted || error.message === 'RUN_DEADLINE') break; throw error; }
    attempts.push(observation);
    if (observation.outcome !== 'completed' || !observation.modelMatched || !observation.semanticMatch ||
        ['invalid', 'conflicting', 'incomplete'].includes(observation.usage.state)) break;
  }
  budget.stop();
  const report = { schemaVersion: synthetic ? 2 : 3, synthetic,
    stage: synthetic ? 'direct-loopback' : 'direct-application-api', runId: plan.runId,
    approvalRef: approval.approvalRef, operatorApprovalRef: plan.operatorApprovalRef,
    providerAlias: approval.provider, modelAlias: approval.model, scopeAlias: approval.scopeRef,
    startedAt, endedAt: new Date().toISOString(), authorizedCount: plan.limits.requestCount, attemptedCount: budget.attempted,
    independentEvidenceAvailability: synthetic ? 'SYNTHETIC_RECORDS_ONLY' : approval.usageEvidence,
    attributionConfidence: 'NOT_VERIFIED',
    limitations: synthetic ? ['SYNTHETIC_ONLY', 'NO_PROVIDER_ACCOUNT_EVIDENCE'] :
      ['RESPONSE_USAGE_ONLY', 'INDEPENDENT_REVIEW_PENDING'], attempts };
  if (!validReport(report)) throw new Error('INVALID_REPORT');
  const publicDirectory = join(root, 'reports');
  await mkdir(publicDirectory, { recursive: true });
  await writeFile(join(publicDirectory, report.runId + '.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  return report;
}

function syntheticRecords(report) {
  return PROVIDER_RECORDS.map(entry => ({ ...entry, providerAlias: 'loopback-mock',
    scopeAlias: report.scopeAlias, modelAlias: MODEL, observedAt: report.endedAt }));
}

async function main([command, ...args], env) {
  if (command?.startsWith('local-real-')) return require('./local-real.cjs').main(command, args, env, 'B2');
  const external = require('./external.cjs');
  if (command === 'execute') {
    const cancellation = new AbortController();
    const stop = () => cancellation.abort();
    process.once('SIGINT', stop);
    try {
      const report = await external.execute(runDirect, args, env, cancellation.signal);
      console.log(JSON.stringify({ runId: report.runId, attempted: report.attemptedCount,
        attributionConfidence: report.attributionConfidence }));
      return report.attempts.length === 2 && report.attempts.every(item =>
        item.outcome === 'completed' && item.modelMatched && item.semanticMatch &&
        ['valid', 'missing'].includes(item.usage.state)) ? 0 : 1;
    } finally { process.removeListener('SIGINT', stop); }
  }
  if (command === 'compare-reviewed' && args.length === 1) {
    console.log(JSON.stringify(await external.compare(args[0])));
    return 0;
  }
  if (command === 'cleanup-private' && args.length === 1) {
    await external.cleanup(args[0]);
    console.log(JSON.stringify({ status: 'PRIVATE_JOIN_MATERIAL_REMOVED' }));
    return 0;
  }
  if (command === 'fingerprint' && args.length === 2) {
    const [approval, plan] = await Promise.all(args.map(readDocument));
    console.log(JSON.stringify({ planSha256: planDigest(approval, plan), externalExecution: 'DISABLED' }));
    return 0;
  }
  if (command === 'preflight' && (args.length === 0 || args.length === 3)) {
    const [approval, plan, review] = args.length ? await Promise.all(args.map(readDocument)) :
      [baseApproval, basePlan, baseReview];
    const result = await prepare(approval, plan, review,
      { TEST_UPSTREAM_BASE_URL: env.TEST_UPSTREAM_BASE_URL, TEST_UPSTREAM_MODEL: env.TEST_UPSTREAM_MODEL });
    console.log(JSON.stringify(result));
    return result.configuration === 'VALID' ? 0 : 1;
  }
  if (command === 'local' && args.length === 0) {
    const { report } = await runLocal(DIRECTORY);
    assert.equal(report.attemptedCount, 2);
    assert.ok(report.attempts.every(a => a.outcome === 'completed' && a.semanticMatch && a.modelMatched));
    const joinEvidence = await compareSynthetic(DIRECTORY, report, syntheticRecords(report));
    assert.ok(joinEvidence.matches.every(match => match.status === 'MATCHED_USAGE'));
    const evidenceFile = join(DIRECTORY, 'reports', report.runId + '-join.json');
    await writeFile(evidenceFile, JSON.stringify(joinEvidence, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify({ runId: report.runId, attempted: report.attemptedCount,
      attributionConfidence: report.attributionConfidence, reportDirectory: '.test-data/upstream-direct/reports' }));
    return 0;
  }
  if (command === 'cleanup-mock-join' && args.length === 1) {
    await cleanupJoinKey(DIRECTORY, args[0]);
    console.log(JSON.stringify({ status: 'MOCK_JOIN_MATERIAL_REMOVED' }));
    return 0;
  }
  console.log(JSON.stringify({ configuration: 'INVALID_COMMAND', externalExecution: 'DISABLED' }));
  return 1;
}

if (require.main === module) main(process.argv.slice(2), process.env).then(code => {
  process.exitCode = code;
}).catch(error => {
  const message = error?.message;
  console.error(typeof message === 'string' && /^[A-Z_]{1,64}$/.test(message) ?
    message : 'DIRECT_HARNESS_FAILED');
  process.exitCode = 1;
});
module.exports = { runLocal, syntheticPlan, syntheticRecords, runDirect, attemptDirect };
