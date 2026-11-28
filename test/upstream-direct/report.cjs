const { randomBytes } = require('node:crypto');
const { mkdir, readFile, writeFile, unlink } = require('node:fs/promises');
const { join } = require('node:path');
const { RUN_ID } = require('../upstream-harness/controls.cjs');
const { createCorrelationCollector } = require('../upstream-harness/evidence.cjs');
const schema = require('../fixtures/upstream-direct/report.schema.json');

const PROFILE = 'synthetic';
const CONFIDENCE = 'NOT_VERIFIED';
const validRun = value => typeof value === 'string' && RUN_ID.test(value);

// The B.2 schema uses this restricted subset of JSON Schema for local validation.
function validate(schema, value) {
  if (schema.enum) return schema.enum.includes(value);
  if (schema.anyOf) return schema.anyOf.some(branch => validate(branch, value));
  if (schema.type === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === Object.keys(schema.properties).length &&
    schema.required.every(key => Object.hasOwn(value, key) && validate(schema.properties[key], value[key]));
  if (schema.type === 'array') return Array.isArray(value) && value.length <= schema.maxItems &&
    (schema.minItems === undefined || value.length >= schema.minItems) &&
    value.every(item => validate(schema.items, item));
  if (schema.type === 'integer') return Number.isInteger(value) && value >= schema.minimum && value <= schema.maximum;
  if (schema.type === 'string') return typeof value === 'string' && !/[\r\n]/.test(value) &&
    (!schema.pattern || new RegExp(schema.pattern).test(value)) &&
    (!schema.maxLength || value.length <= schema.maxLength) &&
    (schema.format !== 'date-time' || (Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value));
  if (schema.type === 'null') return value === null;
  if (schema.type === 'boolean') return typeof value === 'boolean';
  return false;
}

function validReport(report) {
  if (!validate(schema, report) || report.startedAt > report.endedAt ||
      report.attemptedCount !== report.attempts.length || report.attemptedCount > report.authorizedCount ||
      report.attempts.some((item, index) => item.workload !== ['B203', 'B204'][index])) return false;
  return report.attempts.every(attempt => {
    const { usage, latencyMs } = attempt;
    const counts = [usage.inputTokens, usage.outputTokens, usage.totalTokens];
    return (usage.state === 'valid' ? counts.every(value => value !== null) &&
      BigInt(counts[0]) + BigInt(counts[1]) === BigInt(counts[2]) : counts.every(value => value === null)) &&
      (latencyMs.firstEvent === null || latencyMs.firstEvent <= latencyMs.total) &&
      (latencyMs.firstText === null || (latencyMs.firstEvent !== null &&
        latencyMs.firstEvent <= latencyMs.firstText && latencyMs.firstText <= latencyMs.total));
  });
}

const keyFile = (root, runId) => {
  if (!validRun(runId)) throw new Error('INVALID_RUN_ID');
  return join(root, 'private', runId + '.json');
};

async function createJoinKey(root, runId, expiresAt) {
  await mkdir(join(root, 'private'), { recursive: true, mode: 0o700 });
  const key = randomBytes(32);
  await writeFile(keyFile(root, runId), JSON.stringify({ expiresAt, key: key.toString('hex') }) + '\n',
    { flag: 'wx', mode: 0o600 });
  return key;
}

async function cleanupJoinKey(root, runId) {
  try { await unlink(keyFile(root, runId)); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function compareSynthetic(root, report, records, { at = Date.now(), mode = 'request' } = {}) {
  if (!validReport(report)) throw new Error('INVALID_REPORT');
  const common = { runId: report.runId, synthetic: true, attributionConfidence: CONFIDENCE };
  if (mode === 'window') {
    const w = records;
    const comparable = w?.providerAlias === report.providerAlias && w.scopeAlias === report.scopeAlias &&
      w.modelAlias === report.modelAlias && w.start <= report.startedAt && w.end >= report.endedAt &&
      Number.isFinite(Date.parse(w.start)) && Number.isFinite(Date.parse(w.end)) &&
      w.start < w.end && w.otherActivity === false && w.reset === false && w.reportingComplete === true &&
      w.rounded === false && w.unit === 'TOKENS' &&
      [w.initial, w.final].every(v => typeof v === 'string' && /^(0|[1-9]\d{0,19})$/.test(v)) &&
      BigInt(w.final) >= BigInt(w.initial);
    return { ...common, mode, observation: comparable ? 'WINDOW_OBSERVED' : 'WINDOW_INCONCLUSIVE',
      delta: comparable ? String(BigInt(w.final) - BigInt(w.initial)) : null };
  }
  if (mode !== 'request' || !Array.isArray(records) || records.length > 100) throw new Error('INVALID_EVIDENCE');
  const { expiresAt, key } = JSON.parse(await readFile(keyFile(root, report.runId), 'utf8'));
  if (!Number.isFinite(expiresAt) || at >= expiresAt || typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) {
    throw new Error('JOIN_WINDOW_CLOSED');
  }
  const collector = createCorrelationCollector(PROFILE, Buffer.from(key, 'hex'), 'local-excluded-value');
  const { UsageObservation } = await import('../../dist/protocol/usage.js');
  const aliases = new Map();
  for (const record of records) {
    if (record?.providerAlias !== report.providerAlias || record.scopeAlias !== report.scopeAlias ||
        record.modelAlias !== report.modelAlias || !(record.observedAt >= report.startedAt && record.observedAt <= report.endedAt) ||
        !Number.isFinite(Date.parse(record.observedAt))) continue;
    collector.observeHeaders({ 'x-request-id': record.requestId });
    const { providerRequestAlias } = collector.summary();
    if (!providerRequestAlias) continue;
    const observation = new UsageObservation();
    observation.observe(record.usage);
    aliases.set(providerRequestAlias, aliases.has(providerRequestAlias) ? null : observation.summary(true));
  }
  const requestCounts = new Map();
  for (const attempt of report.attempts) {
    const id = attempt.correlation.providerRequestAlias;
    if (id) requestCounts.set(id, (requestCounts.get(id) ?? 0) + 1);
  }
  return { ...common, mode, matches: report.attempts.map(attempt => {
    const id = attempt.correlation.providerRequestAlias;
    const usage = aliases.get(id);
    const status = !id ? 'MISSING_REQUEST_ID' : requestCounts.get(id) > 1 ? 'AMBIGUOUS_REQUEST_ID' : usage === null ? 'AMBIGUOUS_RECORD' : !usage ? 'NO_MATCH' :
      usage.state !== 'valid' || attempt.usage.state !== 'valid' ? 'MATCHED_USAGE_UNAVAILABLE' :
      ['inputTokens', 'outputTokens', 'totalTokens'].every(field => usage[field] === attempt.usage[field]) ? 'MATCHED_USAGE' : 'MATCHED_USAGE_MISMATCH';
    return { workload: attempt.workload, requestAlias: id, status };
  }) };
}

module.exports = { createJoinKey, cleanupJoinKey, compareSynthetic, validReport };
