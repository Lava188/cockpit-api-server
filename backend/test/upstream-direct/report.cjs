const { randomBytes } = require('node:crypto');
const { mkdir, readFile, writeFile, unlink } = require('node:fs/promises');
const { join } = require('node:path');
const { RUN_ID } = require('../upstream-harness/controls.cjs');
const { createCorrelationCollector } = require('../upstream-harness/evidence.cjs');
const schema = require('../fixtures/upstream-direct/report.schema.json');

const PROFILE = 'synthetic';
const CONFIDENCE = 'NOT_VERIFIED';
const externalSchema = structuredClone(schema);
const ep = externalSchema.properties;
ep.schemaVersion.enum = [3];
ep.synthetic.enum = [false];
ep.stage.enum = ['direct-application-api'];
ep.independentEvidenceAvailability.enum = ['REQUEST_LEVEL', 'WINDOW_ONLY'];
ep.limitations.items.enum = ['RESPONSE_USAGE_ONLY', 'INDEPENDENT_REVIEW_PENDING'];
const attemptSchema = ep.attempts.items;
for (const name of ['dispatchedAt', 'completedAt']) {
  attemptSchema.required.push(name);
  attemptSchema.properties[name] = { type: 'string', format: 'date-time' };
}
attemptSchema.required.push('streamEvents');
const eventCount = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
attemptSchema.properties.streamEvents = { anyOf: [{ type: 'null' }, {
  type: 'object', required: ['data', 'text', 'terminal'],
  properties: { data: eventCount, text: eventCount, terminal: eventCount },
}] };
const iso = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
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
  if (!validate(report?.synthetic === false ? externalSchema : schema, report) || report.startedAt > report.endedAt ||
      report.attemptedCount !== report.attempts.length || report.attemptedCount > report.authorizedCount ||
      report.attempts.some((item, index) => item.workload !== ['B203', 'B204'][index])) return false;
  return report.attempts.every((attempt, index) => {
    if (!report.synthetic && !(report.startedAt <= attempt.dispatchedAt && attempt.dispatchedAt <= attempt.completedAt &&
      attempt.completedAt <= report.endedAt && (index === 0 ||
      report.attempts[index - 1].completedAt <= attempt.dispatchedAt))) return false;
    if (!report.synthetic && (attempt.workload === 'B203' ? attempt.streamEvents !== null :
      !attempt.streamEvents || attempt.streamEvents.data < attempt.streamEvents.text ||
      attempt.streamEvents.data < attempt.streamEvents.terminal)) return false;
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

async function compareEvidence(root, report, records, { at = Date.now(), mode = 'request' } = {}) {
  if (!validReport(report)) throw new Error('INVALID_REPORT');
  const common = { runId: report.runId, synthetic: report.synthetic, attributionConfidence: CONFIDENCE };
  if (mode === 'window') {
    const w = records;
    const accounting = report.synthetic || timingValid(w, report.startedAt, report.endedAt, at, true);
    const comparable = accounting && w?.providerAlias === report.providerAlias && w.scopeAlias === report.scopeAlias &&
      w.modelAlias === report.modelAlias && w.start <= report.startedAt && w.end >= report.endedAt &&
      Number.isFinite(Date.parse(w.start)) && Number.isFinite(Date.parse(w.end)) &&
      w.start < w.end && w.otherActivity === false && w.reset === false && w.reportingComplete === true &&
      w.rounded === false && w.unit === 'TOKENS' &&
      [w.initial, w.final].every(v => typeof v === 'string' && /^(0|[1-9]\d{0,19})$/.test(v)) &&
      BigInt(w.final) >= BigInt(w.initial);
    const delta = comparable ? BigInt(w.final) - BigInt(w.initial) : null;
    const attempts = report.attempts;
    const observed = delta !== null && attempts.length > 0 &&
      attempts.every(({ usage }) => usage.state === 'valid') &&
      attempts.reduce((total, { usage }) => total + BigInt(usage.totalTokens), 0n) === delta;
    return { ...common, mode,
      attributionConfidence: report.synthetic ? CONFIDENCE : observed && delta > 0n ?
        'SUPPORTED_BY_CORRELATED_OBSERVATION' : 'INCONCLUSIVE',
      observation: observed ? 'WINDOW_OBSERVED' : 'WINDOW_INCONCLUSIVE',
      delta: delta === null ? null : String(delta) };
  }
  if (mode !== 'request' || !Array.isArray(records) || records.length > 100) throw new Error('INVALID_EVIDENCE');
  const { expiresAt, key } = JSON.parse(await readFile(keyFile(root, report.runId), 'utf8'));
  if (!Number.isFinite(expiresAt) || at >= expiresAt || typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) {
    throw new Error('JOIN_WINDOW_CLOSED');
  }
  const collector = createCorrelationCollector(report.synthetic ? PROFILE : 'openai', Buffer.from(key, 'hex'), 'local-excluded-value');
  const { UsageObservation } = await import('../../dist/protocol/usage.js');
  const aliases = new Map();
  for (const record of records) {
    if (record?.providerAlias !== report.providerAlias || record.scopeAlias !== report.scopeAlias ||
        record.modelAlias !== report.modelAlias) continue;
    collector.observeHeaders({ 'x-request-id': record.requestId });
    const { providerRequestAlias } = collector.summary();
    if (!providerRequestAlias) continue;
    const attempt = report.attempts.find(item => item.correlation.providerRequestAlias === providerRequestAlias);
    if (!attempt || !(report.synthetic && record.executedAt === undefined ?
      iso(record.observedAt) && record.observedAt >= report.startedAt && record.observedAt <= report.endedAt :
      timingValid(record, attempt.dispatchedAt ?? report.startedAt, attempt.completedAt ?? report.endedAt, at))) continue;
    const observation = new UsageObservation();
    observation.observe(record.usage);
    aliases.set(providerRequestAlias, aliases.has(providerRequestAlias) ? null : observation.summary(true));
  }
  const requestCounts = new Map();
  for (const attempt of report.attempts) {
    const id = attempt.correlation.providerRequestAlias;
    if (id) requestCounts.set(id, (requestCounts.get(id) ?? 0) + 1);
  }
  const matches = report.attempts.map(attempt => {
    const id = attempt.correlation.providerRequestAlias;
    const usage = aliases.get(id);
    const status = !id ? 'MISSING_REQUEST_ID' : requestCounts.get(id) > 1 ? 'AMBIGUOUS_REQUEST_ID' : usage === null ? 'AMBIGUOUS_RECORD' : !usage ? 'NO_MATCH' :
      usage.state !== 'valid' || attempt.usage.state !== 'valid' ? 'MATCHED_USAGE_UNAVAILABLE' :
      ['inputTokens', 'outputTokens', 'totalTokens'].every(field => usage[field] === attempt.usage[field]) ? 'MATCHED_USAGE' : 'MATCHED_USAGE_MISMATCH';
    return { workload: attempt.workload, requestAlias: id, status };
  });
  const verified = report.independentEvidenceAvailability === 'REQUEST_LEVEL' && matches.length > 0 &&
    matches.every(match => match.status === 'MATCHED_USAGE');
  return { ...common, mode, attributionConfidence: report.synthetic ? CONFIDENCE :
    verified ? 'VERIFIED_BY_PROVIDER_EVIDENCE' : 'INCONCLUSIVE', matches };
}

function timingValid(row, start, end, at, window = false) {
  if (!row) return false;
  const execution = window ? row.end : row.executedAt;
  return [execution, row.accountedAt, row.reportedAt, row.collectedAt].every(iso) &&
    (window ? execution >= end : execution >= start && execution <= end) &&
    execution <= row.accountedAt && row.accountedAt <= row.reportedAt && row.reportedAt <= row.collectedAt &&
    Date.parse(row.collectedAt) <= at;
}

function compareSynthetic(root, report, records, options) {
  if (report?.synthetic !== true) throw new Error('SYNTHETIC_REPORT_REQUIRED');
  return compareEvidence(root, report, records, options);
}

module.exports = { createJoinKey, cleanupJoinKey, compareSynthetic, compareEvidence, validReport };
