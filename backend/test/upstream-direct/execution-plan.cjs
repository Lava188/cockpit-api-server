// Plan fingerprint and local terminal challenge shared by Cockpit and LOCAL_REAL.
const { createHash } = require('node:crypto');
const { createInterface } = require('node:readline');
const { constants } = require('node:fs');
const { open, lstat, readdir } = require('node:fs/promises');
const { join, dirname } = require('node:path');
const { canonical } = require('./authorization.cjs');
const REPO = join(__dirname, '../..');
const hash = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const requireValue = (condition, code) => { if (!condition) throw new Error(code); };

// Repository execution inputs, not private approvals, ledgers or installed dependencies.
// Package/lock pin the external dependency contract; the local runtime remains trusted.
const implementationRoots = ['src', 'dist', 'migrations', 'deploy', 'test/upstream-direct',
  'test/upstream-gateway', 'test/upstream-harness', 'test/fixtures'];
const implementationRequired = ['test/helpers.cjs', 'test/historical-source-fixture.cjs',
  'package.json', 'package-lock.json', 'tsconfig.json', 'test/upstream-harness/controls.cjs',
  'test/upstream-harness/evidence.cjs', 'test/upstream-direct/authorization.cjs',
  'test/upstream-direct/report.cjs', 'test/upstream-direct/runner.cjs',
  'test/upstream-direct/local-real.cjs', 'test/upstream-direct/delivery.cjs',
  'test/upstream-direct/execution-plan.cjs',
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

function requireTerminal(input = process.stdin, output = process.stdout) {
  requireValue(input.isTTY === true && output.isTTY === true, 'LOCAL_REAL_INTERACTIVE_TERMINAL_REQUIRED');
}
async function confirmDigest(snapshot, digest, label, signal, input = process.stdin, output = process.stdout) {
  requireTerminal(input, output);
  const expiresAt = Math.min(Date.now() + 60000, Date.parse(snapshot.validUntil) - snapshot.limits.maxDurationMs);
  signal.throwIfAborted();
  requireValue(expiresAt > Date.now(), 'LOCAL_REAL_CONFIRMATION_EXPIRED');
  const challenge = 'APPROVE ' + digest;
  // The entire canonical snapshot includes workload bodies, deadlines, limits,
  // model digest and complete implementation fingerprint. Default is always deny.
  output.write('\n' + label + ' execution plan (local operator intent; no cryptographic identity):\n' +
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
  return expiresAt;
}

module.exports = { implementationDigest, implementationManifest, hash, confirmDigest, requireTerminal };
