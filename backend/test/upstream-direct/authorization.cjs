const { createHash } = require('node:crypto');
const { mkdir, open } = require('node:fs/promises');
const { join } = require('node:path');
const { externalPreflight, RESULT_DIRECTORY, RUN_ID, STOP_CONDITIONS } = require('../upstream-harness/controls.cjs');

const ALIAS = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const WORKLOADS = Object.freeze(['B203', 'B204']);
const ACK = 'SHOP_TNS_TEST_OK';
const INPUT = 'Reply with exactly: ' + ACK;
const MAX_INPUT_BYTES = 64;
const bodyFor = (model, stream, limits) =>
  ({ model, input: INPUT, stream, max_output_tokens: limits.maxOutputTokens, store: false });
const validAlias = value => typeof value === 'string' && !/[\r\n]/.test(value) && ALIAS.test(value);
const integerWithin = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
const fail = code => { throw new Error(code); };
const exactFields = (value, names) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}

function planDigest(approval, plan) {
  const requests = WORKLOADS.map(workload => ({ workload,
    body: bodyFor(approval.model, workload === 'B204', plan.limits), expectation: ACK }));
  return createHash('sha256').update(JSON.stringify(canonical({ approval, plan, requests }))).digest('hex');
}

async function prepare(approval, plan, review, configuration, now = Date.now()) {
  const preliminary = await externalPreflight(approval, {
    schemaVersion: 1, runId: plan?.runId, approvalRef: plan?.approvalRef, scopeRef: plan?.scopeRef,
    operatorApprovalRef: plan?.operatorApprovalRef, workload: 'direct-json', limits: plan?.limits,
    measurementMode: plan?.measurementMode, resultDirectory: RESULT_DIRECTORY, stopConditions: [...STOP_CONDITIONS],
  }, configuration, now);
  if (preliminary.configuration !== 'VALID') return preliminary;
  if (!exactFields(plan, ['schemaVersion', 'runId', 'approvalRef', 'operatorApprovalRef', 'scopeRef',
    'workloads', 'limits', 'maxInputBytes', 'requestTimeoutMs', 'joinRetentionMs', 'measurementMode']) ||
      plan.schemaVersion !== 2 || !Array.isArray(plan.workloads) ||
      plan.workloads.length !== WORKLOADS.length ||
      !plan.workloads.every((id, index) => id === WORKLOADS[index]) ||
      plan.limits.requestCount !== WORKLOADS.length ||
      !integerWithin(plan.maxInputBytes, Buffer.byteLength(INPUT), MAX_INPUT_BYTES) ||
      !integerWithin(plan.requestTimeoutMs, 10, plan.limits.maxDurationMs) ||
      !integerWithin(plan.joinRetentionMs, 1, approval.retention.days * 86400000)) {
    return { configuration: 'DIRECT_PLAN_INVALID', externalExecution: 'DISABLED' };
  }
  if (!exactFields(review, ['schemaVersion', 'status', 'approvalRef', 'operatorApprovalRef', 'reviewerRef',
    'providerDocumentationRef', 'planSha256', 'costEvidence']) || review.schemaVersion !== 1 || review.status !== 'APPROVED' ||
      review.approvalRef !== approval.approvalRef || review.operatorApprovalRef !== plan.operatorApprovalRef ||
      !validAlias(review.reviewerRef) || !validAlias(review.providerDocumentationRef)) {
    return { configuration: 'RUN_REVIEW_REQUIRED', externalExecution: 'DISABLED' };
  }
  const cost = review.costEvidence;
  if (!exactFields(cost, ['mechanism', 'controlRef', 'scopeRef', 'enforcementRef', 'worstCaseRef',
    'delayedEnforcementRef']) || cost.mechanism !== 'PROVIDER_ENFORCED_BOUND' ||
      cost.controlRef !== approval.cost.controlRef || cost.scopeRef !== approval.scopeRef ||
      !validAlias(cost.enforcementRef) || !validAlias(cost.worstCaseRef) ||
      !validAlias(cost.delayedEnforcementRef)) {
    return { configuration: 'INDEPENDENT_COST_CONTROL_REQUIRED', externalExecution: 'DISABLED' };
  }
  if (review.planSha256 !== planDigest(approval, plan)) {
    return { configuration: 'PLAN_BINDING_MISMATCH', externalExecution: 'DISABLED' };
  }
  return { configuration: 'VALID', externalExecution: 'DISABLED', stage: 'direct' };
}

async function consumeAuthorization(directory, operatorApprovalRef, runId, digest, validUntil) {
  if (!validAlias(operatorApprovalRef) || typeof runId !== 'string' || !RUN_ID.test(runId) ||
      !/^[a-f0-9]{64}$/.test(digest) || !Number.isFinite(Date.parse(validUntil))) fail('INVALID_AUTHORIZATION');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const data = JSON.stringify({ runId, digest, validUntil }) + '\n';
  // A failed write leaves its marker in place. No partial/uncertain claim can be resumed.
  for (const name of ['approval-' + operatorApprovalRef, 'run-' + runId]) {
    let marker;
    try {
      marker = await open(join(directory, name + '.json'), 'wx', 0o600);
      await marker.writeFile(data);
      await marker.sync();
    } catch (error) {
      if (error.code === 'EEXIST') fail('AUTHORIZATION_CONSUMED');
      fail('AUTHORIZATION_LEDGER_UNAVAILABLE');
    } finally {
      await marker?.close();
    }
  }
}

module.exports = { prepare, canonical, planDigest, consumeAuthorization, WORKLOADS, ACK, bodyFor };
