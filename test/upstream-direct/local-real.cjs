// B.4 contract shared by the existing B.2/B.3 launchers; no remote authority is granted here.
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { createInterface } = require('node:readline');
const { constants } = require('node:fs');
const { open, lstat, mkdir, readFile, readdir } = require('node:fs/promises');
const { join, dirname } = require('node:path');
const { userInfo } = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { canonical, consumeAuthorization } = require('./authorization.cjs');
const { createBudget, RUN_ID } = require('../upstream-harness/controls.cjs');
const REPO = join(__dirname, '../..');
const PURPOSE = 'shop-tns-b4-local-real-v1';
const hash = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
const requireValue = (condition, code) => { if (!condition) throw new Error(code); };
const profile = () => import('../../dist/gateway/local-real.js');

// Repository execution inputs, not private approvals, ledgers or installed dependencies.
// Package/lock pin the external dependency contract; the local runtime remains trusted.
const implementationRoots = ['src', 'dist', 'migrations', 'deploy', 'test/upstream-direct',
  'test/upstream-gateway', 'test/upstream-harness', 'test/fixtures'];
const implementationRequired = ['test/helpers.cjs', 'test/historical-source-fixture.cjs',
  'package.json', 'package-lock.json', 'tsconfig.json', 'test/upstream-harness/controls.cjs',
  'test/upstream-harness/evidence.cjs', 'test/upstream-direct/authorization.cjs',
  'test/upstream-direct/report.cjs', 'test/upstream-direct/runner.cjs',
  'test/upstream-direct/local-real.cjs', 'test/upstream-direct/delivery.cjs',
  'src/gateway/local-real.ts', 'src/gateway/smoke-execution.ts',
  'test/fixtures/upstream-direct/approval.example.json', 'test/fixtures/upstream-direct/run.example.json',
  'test/fixtures/upstream-direct/review.example.json', 'test/fixtures/upstream-direct/report.schema.json',
  'test/upstream-gateway/runner.cjs', 'test/upstream-gateway/authority-v1.sql',
  'test/upstream-gateway/authority-local-real-v1.sql', 'deploy/least-privilege.sql',
  'migrations/001_initial.sql',
  'migrations/002_sources.sql',
  'migrations/003_request_admission.sql',
  'migrations/004_admin_management.sql',
  'migrations/005_admin_session_safety.sql',
  'migrations/006_product_catalog_credit_engine.sql',
  'migrations/007_financial_integrity_source_policy.sql',
  'migrations/008_gateway_billing_integration.sql',
  'migrations/009_gateway_billing_review_corrections.sql',
  'migrations/010_billing_evidence_readiness.sql',
  'migrations/011_subscription_catalog.sql',
  'migrations/012_subscription_commercial_eligibility.sql',
  'migrations/013_subscription_gateway_foundation.sql',
  'migrations/014_legacy_fulfillment_deactivation.sql',
  'migrations/015_source_identity_compatibility.sql',
  'migrations/016_legacy_identity_review_safety.sql',
  'migrations/017_dynamic_inventory_reservations.sql',
  'migrations/018_expiration_worker_reliability.sql',
  'migrations/019_dedicated_allocation_fulfillment.sql',
  'migrations/020_fulfillment_safety.sql',
  'migrations/021_subscription_execution_admission.sql',
  'migrations/022_execution_admission_safety.sql',
  'migrations/023_subscription_monitoring.sql',
  'migrations/024_subscription_monitoring_safety.sql',
];
async function implementationManifest(root = REPO) {
  const files = new Set(implementationRequired);
  async function directorySafe(directory) {
    let path = root;
    for (const component of ['', ...directory.split('/').filter(Boolean)]) {
      path = join(path, component);
      const info = await lstat(path);
      requireValue(info.isDirectory() && !info.isSymbolicLink(), 'LOCAL_REAL_IMPLEMENTATION_DIRECTORY');
    }
  }
  async function walk(directory) {
    await directorySafe(directory);
    for (const name of (await readdir(join(root, directory))).sort()) {
      const path = directory + '/' + name, stat = await lstat(join(root, path));
      requireValue(!stat.isSymbolicLink(), 'LOCAL_REAL_IMPLEMENTATION_LINK');
      if (stat.isDirectory()) await walk(path);
      else {
        requireValue(stat.isFile() && stat.nlink === 1, 'LOCAL_REAL_IMPLEMENTATION_FILE');
        // Debug maps do not execute. All other files in these roots are bound,
        // including JSON fixtures loaded by runner/report module initialization.
        if (!path.endsWith('.map')) files.add(path);
      }
    }
  }
  await directorySafe('');
  for (const directory of implementationRoots) await walk(directory);
  // A missing build product must fail plan preparation, not silently shrink the set.
  for (const path of files) if (path.startsWith('src/') && path.endsWith('.ts')) {
    files.add('dist/' + path.slice(4, -3) + '.js');
  }
  const manifest = [];
  for (const path of [...files].sort()) {
    await directorySafe(dirname(path));
    const file = await open(join(root, path), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const info = await file.stat();
      requireValue(info.isFile() && info.nlink === 1, 'LOCAL_REAL_IMPLEMENTATION_FILE');
      manifest.push([path, createHash('sha256').update(await file.readFile()).digest('hex')]);
    } finally { await file.close(); }
  }
  return manifest;
}
async function implementationDigest() { return hash(await implementationManifest()); }
async function createPlan(stage, now = Date.now()) {
  requireValue(['B2', 'B3'].includes(stage), 'LOCAL_REAL_STAGE');
  const p = await profile();
  const workloads = [false, true].map(stream => p.localRealBody(stream, stage === 'B2'));
  return { schemaVersion: 1, mode: 'LOCAL_REAL', purpose: PURPOSE, stage, runId: randomUUID(),
    operatorApprovalRef: randomUUID(), endpoint: p.localRealEndpoint, runtimeVersion: p.localRealVersion,
    model: p.localRealModels.upstream, modelDigest: p.localRealDigest, publicModel: p.localRealModels.public,
    adapter: p.localRealAdapter, sourceId: randomUUID(), revisionId: randomUUID(),
    identityPolicy: stage === 'B3' ? 'FRESH_LOCAL_CUSTOMER_KEY' : 'DIRECT_NO_CUSTOMER',
    validFrom: new Date(now).toISOString(), validUntil: new Date(now + 600000).toISOString(),
    limits: { requestCount: 2, maxOutputTokens: 32, maxDurationMs: 30000 }, requestTimeoutMs: 30000,
    contextLength: 2048, maxLoadedModels: 1, concurrency: 1, minimumAvailableKiB: 2097152,
    maximumMemoryPressure: 1, cloud: false, costUpperBound: '0', workloads,
    payloadDigests: workloads.map(hash), implementationSha256: await implementationDigest() };
}
async function validatePlan(plan, stage, now = Date.now()) {
  const sample = await createPlan(stage, now);
  requireValue(exact(plan, Object.keys(sample)), 'LOCAL_REAL_PLAN_SHAPE');
  for (const key of ['runId', 'operatorApprovalRef', 'sourceId', 'revisionId']) {
    requireValue(typeof plan[key] === 'string' && RUN_ID.test(plan[key]), 'LOCAL_REAL_IDENTITY');
  }
  const dates = ['validFrom', 'validUntil'].map(k => Date.parse(plan[k]));
  requireValue(dates.every(Number.isFinite) && plan.validFrom === new Date(dates[0]).toISOString() &&
    plan.validUntil === new Date(dates[1]).toISOString() && dates[0] <= now &&
    now + plan.limits?.maxDurationMs <= dates[1] && dates[1] - dates[0] <= 900000, 'LOCAL_REAL_EXPIRED');
  const variable = ['runId', 'operatorApprovalRef', 'sourceId', 'revisionId', 'validFrom', 'validUntil'];
  requireValue(hash(Object.fromEntries(Object.entries(plan).filter(([k]) => !variable.includes(k)))) ===
    hash(Object.fromEntries(Object.entries(sample).filter(([k]) => !variable.includes(k)))), 'LOCAL_REAL_PLAN_BINDING');
  return hash(plan);
}
async function verifyBundle(bundle, stage, now = Date.now()) {
  requireValue(exact(bundle, ['plan']), 'LOCAL_REAL_PLAN_DOCUMENT');
  return validatePlan(bundle.plan, stage, now);
}
// Receipts exist only in this process, are single use, and cannot be loaded from
// an approval file or environment. A trusted OS operator/runtime is still required.
const confirmations = new WeakMap();
function requireTerminal(input = process.stdin, output = process.stdout) {
  requireValue(input.isTTY === true && output.isTTY === true, 'LOCAL_REAL_INTERACTIVE_TERMINAL_REQUIRED');
}
async function confirmPlan(plan, stage, signal, input = process.stdin, output = process.stdout) {
  requireTerminal(input, output);
  const snapshot = JSON.parse(JSON.stringify(canonical(plan)));
  const digest = await validatePlan(snapshot, stage);
  const expiresAt = Math.min(Date.now() + 60000, Date.parse(snapshot.validUntil) - snapshot.limits.maxDurationMs);
  signal.throwIfAborted();
  requireValue(expiresAt > Date.now(), 'LOCAL_REAL_CONFIRMATION_EXPIRED');
  const challenge = 'APPROVE ' + digest;
  // The entire canonical snapshot includes workload bodies, deadlines, limits,
  // model digest and complete implementation fingerprint. Default is always deny.
  output.write('\nLOCAL_REAL execution plan (local operator intent; no cryptographic identity):\n' +
    JSON.stringify(snapshot, null, 2) + '\nPlan SHA-256: ' + digest +
    '\nConfirmation valid until: ' + new Date(expiresAt).toISOString() +
    '\nType exactly ' + challenge + '\nAnything else, EOF or cancellation denies execution.\n> ');
  await new Promise((resolve, reject) => {
    const rl = createInterface({ input, output, terminal: true, historySize: 0 });
    let settled = false;
    const finish = error => {
      if (settled) return; settled = true;
      clearTimeout(timer); signal.removeEventListener('abort', cancel);
      input.removeListener('error', failed); output.removeListener('error', failed);
      rl.close(); error ? reject(error) : resolve();
    };
    const cancel = () => finish(new Error('LOCAL_REAL_CONFIRMATION_CANCELLED'));
    const failed = () => finish(new Error('LOCAL_REAL_CONFIRMATION_IO'));
    const timer = setTimeout(() => finish(new Error('LOCAL_REAL_CONFIRMATION_EXPIRED')), Math.max(0, expiresAt - Date.now()));
    rl.once('line', line => finish(line === challenge ? undefined : new Error('LOCAL_REAL_CONFIRMATION_DENIED')));
    rl.once('close', () => finish(new Error('LOCAL_REAL_CONFIRMATION_EOF')));
    rl.once('SIGINT', cancel);
    input.once('error', failed); output.once('error', failed);
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
  });
  signal.throwIfAborted();
  requireValue(Date.now() < expiresAt, 'LOCAL_REAL_CONFIRMATION_EXPIRED');
  const receipt = Object.freeze({});
  confirmations.set(receipt, { digest, stage, expiresAt });
  return receipt;
}
async function consumeConfirmed(root, plan, stage, receipt, signal) {
  const confirmation = confirmations.get(receipt);
  confirmations.delete(receipt); // An uncertain or failed handoff also burns the receipt.
  requireValue(confirmation && confirmation.stage === stage && confirmation.digest === hash(plan),
    'LOCAL_REAL_CONFIRMATION_REQUIRED');
  requireValue(Date.now() < confirmation.expiresAt, 'LOCAL_REAL_CONFIRMATION_EXPIRED');
  await validatePlan(plan, stage); // Rehash implementation and the exact current plan.
  signal.throwIfAborted();
  requireValue(Date.now() < confirmation.expiresAt, 'LOCAL_REAL_CONFIRMATION_EXPIRED');
  await consume(root, plan);
  signal.throwIfAborted();
  requireValue(Date.now() < confirmation.expiresAt, 'LOCAL_REAL_CONFIRMATION_EXPIRED');
}
function privateRoot() {
  requireValue(process.platform === 'linux', 'LOCAL_REAL_LINUX_REQUIRED');
  return join(userInfo().homedir, '.shop-tns-b4');
}
async function secureDirectory(path, create = false) {
  if (create) await mkdir(path, { recursive: true, mode: 0o700 });
  // No symlink ancestors or directories writable by other users.
  for (let ancestor = path; ancestor !== '/'; ancestor = dirname(ancestor)) {
    const info = await lstat(ancestor);
    requireValue(info.isDirectory() && !info.isSymbolicLink() && (!(info.mode & 0o022) ||
      (ancestor !== path && info.uid === 0 && (info.mode & 0o1000))) &&
      [0, process.getuid()].includes(info.uid), 'LOCAL_REAL_PRIVATE_DIRECTORY');
  }
  const info = await lstat(path);
  requireValue(info.uid === process.getuid() && (info.mode & 0o777) === 0o700, 'LOCAL_REAL_PRIVATE_DIRECTORY');
}
async function privateDocument(root, name) {
  await secureDirectory(root);
  const f = await open(join(root, name), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await f.stat();
    requireValue(info.isFile() && info.uid === process.getuid() && info.nlink === 1 &&
      (info.mode & 0o777) === 0o600 && info.size < 65536, 'LOCAL_REAL_PRIVATE_FILE');
    return JSON.parse(await f.readFile('utf8'));
  } finally { await f.close(); }
}
async function privateWrite(root, name, value) {
  await secureDirectory(root);
  const f = await open(join(root, name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { await f.writeFile(JSON.stringify(value, null, 2) + '\n'); await f.sync(); } finally { await f.close(); }
  const dir = await open(root, constants.O_RDONLY); try { await dir.sync(); } finally { await dir.close(); }
}
async function consume(root, plan) {
  const ledger = join(root, 'ledger'); await secureDirectory(ledger, true);
  try { await consumeAuthorization(ledger, plan.operatorApprovalRef, plan.runId, hash(plan), plan.validUntil); }
  finally { const dir = await open(ledger, constants.O_RDONLY); try { await dir.sync(); } finally { await dir.close(); } }
}
async function runtimePreflight(signal) {
  const { stdout } = await promisify(execFile)('systemctl', ['show', 'ollama', '--property=Environment', '--value'],
    { timeout: 5000, maxBuffer: 65536 });
  const expected = { OLLAMA_HOST: '127.0.0.1:11434', OLLAMA_NO_CLOUD: '1', OLLAMA_MAX_LOADED_MODELS: '1',
    OLLAMA_NUM_PARALLEL: '1', OLLAMA_CONTEXT_LENGTH: '2048' };
  requireValue(Object.entries(expected).every(([k, v]) => new RegExp('(?:^| )' + k + '=' + v.replaceAll('.', '\\.') + '(?: |$)').test(stdout.trim())),
    'LOCAL_REAL_SERVICE_CONFIGURATION');
  return (await profile()).inspectLocalRuntime(signal);
}
function resourceGuard(controller) {
  const timer = setInterval(async () => {
    try {
      const mem = await readFile('/proc/meminfo', 'utf8'), pressure = await readFile('/proc/pressure/memory', 'utf8');
      const available = Number(mem.match(/MemAvailable:\s+(\d+)/)?.[1]);
      const full = Number(pressure.match(/full avg10=([\d.]+)/)?.[1]);
      if (!Number.isFinite(available) || available < 2097152 || !Number.isFinite(full) || full > 1) {
        controller.abort(new Error('LOCAL_REAL_MEMORY_PRESSURE'));
      }
    } catch { controller.abort(new Error('LOCAL_REAL_RESOURCE_MONITOR')); }
  }, 250);
  return () => clearInterval(timer);
}
async function runDirectLocal(plan, signal) {
  const p = await profile();
  const { SourceCredentials } = await import('../../dist/sources/credentials.js');
  const credentials = new SourceCredentials({ SOURCE_ENCRYPTION_KEYS: JSON.stringify({ b4: randomBytes(32).toString('hex') }),
    SOURCE_ENCRYPTION_VERSION: 'b4', SOURCE_FINGERPRINT_KEY: randomBytes(32).toString('hex') });
  const bearer = randomBytes(32).toString('hex'); // local transport redaction sentinel; no remote credential
  const source = { id: plan.sourceId, base_url: plan.endpoint, ...credentials.encrypt(bearer, plan.sourceId) };
  const adapter = p.createLocalRealAdapter(plan.endpoint, credentials, p.localRealProfile);
  const policy = { request: (_base, credential, abort, body, deadline, observe) =>
    adapter.request(source, credential, abort, body, deadline).then(response => {
      observe({ status: response.status, requestId: null }); return response;
    }) };
  const { attemptDirect } = require('./runner.cjs');
  const budget = createBudget(plan.limits), start = Date.now(), attempts = [];
  const runDeadline = Math.min(start + plan.limits.maxDurationMs, Date.parse(plan.validUntil));
  const runSignal = AbortSignal.any([signal, AbortSignal.timeout(Math.max(0, runDeadline - Date.now()))]);
  try {
    for (const [index, workload] of ['B203', 'B204'].entries()) {
      if (runSignal.aborted || !budget.remainingMs()) break;
      const attempt = await attemptDirect({ policy, base: plan.endpoint,
        plan: { ...plan, maxInputBytes: 64 }, model: plan.model, workload, approvedBody: plan.workloads[index], deliveryEvidence: true,
        key: randomBytes(32), budget, parentSignal: signal, runSignal, runDeadline,
        releaseTerminal: () => {}, credential: bearer });
      const { correlation, ...observation } = attempt;
      attempts.push(observation);
      if (attempt.outcome !== 'completed' || !attempt.modelMatched || !attempt.semanticMatch || attempt.usage.state !== 'valid') break;
    }
  } finally { budget.stop(); }
  return { runId: plan.runId, mode: 'LOCAL_REAL', stage: 'B2', synthetic: false, providerUsage: 'NOT_VERIFIED',
    planSha256: hash(plan), attemptedCount: budget.attempted, attempts,
    verdict: attempts.length === 2 && attempts.every(a => a.outcome === 'completed' && a.modelMatched && a.semanticMatch && a.usage.state === 'valid') ? 'PASS' : 'FAIL' };
}
async function main(command, args, env, stage) {
  requireValue(args.length === 0, 'LOCAL_REAL_NO_ARGUMENTS');
  const root = privateRoot(), name = 'execution-' + stage + '.json';
  if (command === 'local-real-plan') {
    await secureDirectory(root, true);
    const plan = await createPlan(stage);
    await privateWrite(root, name, { plan });
    console.log(JSON.stringify({ status: 'INTERACTIVE_CONFIRMATION_REQUIRED', file: join(root, name), planSha256: hash(plan) })); return 0;
  }
  requireValue(['local-real-preflight', 'local-real-execute'].includes(command), 'LOCAL_REAL_COMMAND');
  if (command === 'local-real-execute') requireTerminal();
  const bundle = await privateDocument(root, name);
  const digest = await verifyBundle(bundle, stage);
  const controller = new AbortController();
  const stop = () => controller.abort(); process.once('SIGINT', stop); process.once('SIGTERM', stop);
  let cleanup = () => {};
  try {
    await runtimePreflight(controller.signal);
    if (command === 'local-real-preflight') {
      console.log(JSON.stringify({ status: 'READY_PENDING_OPERATOR_EXECUTION', mode: 'LOCAL_REAL', planSha256: digest })); return 0;
    }
    const receipt = await confirmPlan(bundle.plan, stage, controller.signal);
    // Detect on-disk changes during the prompt, then repeat service/runtime and
    // resource checks. Never let confirmation authorize a different snapshot.
    const current = await privateDocument(root, name);
    requireValue(await verifyBundle(current, stage) === digest, 'LOCAL_REAL_PLAN_CHANGED');
    await runtimePreflight(controller.signal);
    await consumeConfirmed(root, current.plan, stage, receipt, controller.signal);
    controller.signal.throwIfAborted();
    cleanup = resourceGuard(controller);
    const report = stage === 'B2' ? await runDirectLocal(bundle.plan, controller.signal) :
      await require('../upstream-gateway/runner.cjs').runLocalReal(bundle.plan, controller.signal);
    await privateWrite(root, 'report-' + bundle.plan.runId + '.json', report);
    console.log(JSON.stringify(report)); return report.verdict === 'PASS' ? 0 : 1;
  } finally { cleanup(); process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop); }
}
module.exports = { createPlan, validatePlan, verifyBundle, confirmPlan, consumeConfirmed, implementationDigest, implementationManifest, hash,
  secureDirectory, privateDocument, privateWrite, consume, runtimePreflight, runDirectLocal, main };
