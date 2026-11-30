const { open } = require('node:fs/promises');
const { resolve, join } = require('node:path');

const RESULT_DIRECTORY = '.test-data/upstream-harness';
const MAX_LIMITS = Object.freeze({ requestCount: 4, maxOutputTokens: 256, maxDurationMs: 30000 });
const WORKLOADS = Object.freeze({
  'direct-json': { stage: 'direct', stream: false, fixture: 'W01' },
  'direct-sse': { stage: 'direct', stream: true, fixture: 'W02' },
  'gateway-json': { stage: 'gateway', stream: false, fixture: 'W01' },
  'gateway-sse': { stage: 'gateway', stream: true, fixture: 'W02' },
});
const STOP_CONDITIONS = Object.freeze(['deadline', 'budget', 'response-error', 'uncertain-dispatch']);
const MODEL = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/;
const ALIAS = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const shape = (value, keys) => object(value) && Object.keys(value).length === keys.length &&
  keys.every(key => Object.hasOwn(value, key));
const matches = (value, pattern) => typeof value === 'string' && !/[\r\n]/.test(value) && pattern.test(value);
const bounded = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const timestamp = value => matches(value, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;

class ControlError extends Error {}
function requireControl(condition, code) {
  if (!condition) throw new ControlError(code);
}
const limitKeys = Object.keys(MAX_LIMITS);
function checkLimits(limits, maximum = MAX_LIMITS) {
  requireControl(shape(limits, limitKeys) && limitKeys.every(key =>
    bounded(limits[key], key === 'maxDurationMs' ? 10 : 1, maximum[key])), 'INVALID_LIMITS');
}

async function validatePlan(approval, run, configuration, now = Date.now()) {
  requireControl(object(approval), 'APPROVAL_MISSING');
  requireControl(approval.status === 'APPROVED', 'APPROVAL_NOT_APPROVED');
  requireControl(shape(approval, ['schemaVersion', 'status', 'approvalRef', 'provider', 'adapter', 'integration',
    'authorizationRef', 'endpoint', 'protocol', 'model', 'scopes', 'scopeRef', 'usageEvidence', 'limits', 'cost',
    'retention', 'cleanup', 'validFrom', 'validUntil']) && approval.schemaVersion === 1 &&
    [approval.approvalRef, approval.provider, approval.authorizationRef, approval.scopeRef].every(value => matches(value, ALIAS)) &&
    (approval.adapter === null || (shape(approval.adapter, ['id', 'version']) &&
      matches(approval.adapter.id, ALIAS) && matches(approval.adapter.version, /^[a-zA-Z0-9._-]{1,64}$/))) &&
    approval.integration === 'AUTHORIZED_APPLICATION_API' && approval.protocol === 'OPENAI_RESPONSES' &&
    matches(approval.model, MODEL) && Array.isArray(approval.scopes) && approval.scopes.length >= 1 &&
    approval.scopes.length <= 2 && new Set(approval.scopes).size === approval.scopes.length &&
    approval.scopes.every(scope => ['direct', 'gateway'].includes(scope)) &&
    ['REQUEST_LEVEL', 'WINDOW_ONLY', 'UNAVAILABLE'].includes(approval.usageEvidence) &&
    shape(approval.retention, ['days', 'policyRef']) && bounded(approval.retention.days, 0, 365) &&
    matches(approval.retention.policyRef, ALIAS) && matches(approval.cleanup, ALIAS) &&
    timestamp(approval.validFrom) && timestamp(approval.validUntil) && approval.validFrom < approval.validUntil,
  'APPROVAL_INVALID');
  requireControl(now >= Date.parse(approval.validFrom) && now < Date.parse(approval.validUntil),
    'APPROVAL_OUTSIDE_VALIDITY');
  checkLimits(approval.limits);
  requireControl(shape(approval.cost, ['currency', 'ceiling', 'controlRef']) &&
    matches(approval.cost.currency, /^[A-Z]{3}$/) && matches(approval.cost.ceiling, /^(?:0|[1-9]\d{0,5})(?:\.\d{1,6})?$/) &&
    matches(approval.cost.controlRef, ALIAS), 'COST_CONTROL_REQUIRED');
  requireControl(object(configuration) && typeof configuration.TEST_UPSTREAM_BASE_URL === 'string' &&
    matches(configuration.TEST_UPSTREAM_MODEL, MODEL), 'CONFIGURATION_MISSING');
  requireControl(configuration.TEST_UPSTREAM_BASE_URL === approval.endpoint &&
    configuration.TEST_UPSTREAM_MODEL === approval.model, 'CONFIGURATION_NOT_APPROVED');
  try {
    const { UpstreamPolicy } = await import('../../dist/sources/upstream-policy.js');
    if (typeof approval.endpoint !== 'string' || approval.endpoint.length > 512) throw new Error();
    const hostname = new URL(approval.endpoint).hostname.toLowerCase().replace(/\.$/, '');
    if (hostname === 'localhost' || hostname.endsWith('.localhost')) throw new Error();
    const policy = new UpstreamPolicy({ SOURCE_PUBLIC_BASE_URLS: JSON.stringify([approval.endpoint]) });
    policy.approve(approval.endpoint);
  } catch {
    throw new ControlError('ENDPOINT_REJECTED');
  }
  const workload = object(run) && Object.hasOwn(WORKLOADS, run.workload) && WORKLOADS[run.workload];
  requireControl(shape(run, ['schemaVersion', 'runId', 'approvalRef', 'operatorApprovalRef', 'workload',
    'limits', 'scopeRef', 'measurementMode', 'resultDirectory', 'stopConditions']) && run.schemaVersion === 1 &&
    matches(run.runId, RUN_ID) && run.approvalRef === approval.approvalRef && run.scopeRef === approval.scopeRef &&
    matches(run.operatorApprovalRef, ALIAS) && workload && approval.scopes.includes(workload.stage) &&
    ['NONE', 'RESPONSE_ONLY', 'INDEPENDENT_PROVIDER_EVIDENCE'].includes(run.measurementMode) &&
    (run.measurementMode !== 'INDEPENDENT_PROVIDER_EVIDENCE' || approval.usageEvidence !== 'UNAVAILABLE') &&
    run.resultDirectory === RESULT_DIRECTORY && Array.isArray(run.stopConditions) &&
    run.stopConditions.length === STOP_CONDITIONS.length &&
    STOP_CONDITIONS.every(condition => run.stopConditions.includes(condition)), 'RUN_INVALID');
  checkLimits(run.limits, approval.limits);
  requireControl(now + run.limits.maxDurationMs <= Date.parse(approval.validUntil), 'RUN_OUTSIDE_VALIDITY');
  return Object.freeze({ configuration: 'VALID', externalExecution: 'DISABLED', stage: workload.stage });
}

// Stage B and Stage C share this preflight only. This build has no external sender.
async function externalPreflight(approval, run, configuration, now) {
  try {
    return await validatePlan(approval, run, configuration, now);
  } catch (error) {
    return Object.freeze({ configuration: error instanceof ControlError ? error.message : 'PREFLIGHT_FAILED',
      externalExecution: 'DISABLED' });
  }
}

// Mark each attempt at provider handoff, before the request may have left the process.
function createBudget(limits, clock = performance.now.bind(performance), maximum = MAX_LIMITS) {
  checkLimits(limits, maximum);
  const start = clock(), deadline = start + limits.maxDurationMs;
  const requestLimit = limits.requestCount, outputLimit = limits.maxOutputTokens;
  let attempted = 0, stopped = false;
  return {
    get attempted() { return attempted; },
    remainingMs() { return Math.max(0, Math.floor(deadline - clock())); },
    attempt(outputTokens) {
      requireControl(!stopped, 'RUN_STOPPED');
      requireControl(this.remainingMs() > 0, 'RUN_DEADLINE');
      requireControl(attempted < requestLimit, 'REQUEST_LIMIT');
      requireControl(bounded(outputTokens, 1, outputLimit), 'OUTPUT_LIMIT');
      attempted++;
    },
    stop() { stopped = true; },
  };
}

async function readDocument(path) {
  if (!path) return undefined;
  const file = await open(resolve(path), 'r');
  try {
    if (!(await file.stat()).isFile()) throw new ControlError('INPUT_NOT_A_FILE');
    const buffer = Buffer.alloc(16385);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length === buffer.length) throw new ControlError('INPUT_TOO_LARGE');
    return JSON.parse(buffer.toString('utf8', 0, length).replace(/^\uFEFF/, ''));
  } finally {
    await file.close();
  }
}

async function main(argv, env) {
  const [command, approvalPath, runPath, ...extra] = argv;
  if (command !== 'preflight' || extra.length) {
    return { configuration: 'INVALID_COMMAND', externalExecution: 'DISABLED' };
  }
  try {
    const approval = await readDocument(approvalPath ?? join(__dirname, '../fixtures/upstream-harness/approval.example.json'));
    const run = await readDocument(runPath);
    return externalPreflight(approval, run, {
      TEST_UPSTREAM_BASE_URL: env.TEST_UPSTREAM_BASE_URL,
      TEST_UPSTREAM_MODEL: env.TEST_UPSTREAM_MODEL,
    });
  } catch {
    return { configuration: 'INPUT_INVALID', externalExecution: 'DISABLED' };
  }
}

if (require.main === module) {
  main(process.argv.slice(2), process.env).then(result => {
    console.log(JSON.stringify(result));
    process.exitCode = result.configuration === 'VALID' ? 0 : 1;
  });
}
module.exports = { createBudget, externalPreflight, main, readDocument, RESULT_DIRECTORY, RUN_ID, WORKLOADS, STOP_CONDITIONS };
