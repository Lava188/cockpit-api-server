const { createHash, createPublicKey, verify } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { lstat, unlink } = require('node:fs/promises');
const { join } = require('node:path');
const { prepare, planDigest, canonical, consumeAuthorization } = require('./authorization.cjs');
const { readDocument, RUN_ID } = require('../upstream-harness/controls.cjs');
const { createJoinKey, cleanupJoinKey, compareEvidence } = require('./report.cjs');

const ENDPOINT = 'https://api.openai.com/v1';
const ENABLE = 'TEST_UPSTREAM_EXECUTION';
const ACL_SCRIPT = join(__dirname, 'private-store.ps1');

function protect(mode) {
  if (process.platform !== 'win32') throw new Error('WINDOWS_PRIVATE_STORE_REQUIRED');
  const ps = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-File', ACL_SCRIPT, '-Mode', mode], {
    encoding: 'utf8', timeout: 15000, windowsHide: true,
    env: { SystemRoot: process.env.SystemRoot, USERPROFILE: process.env.USERPROFILE },
  });
  if (result.status !== 0 || !result.stdout.trim()) throw new Error('PRIVATE_STORE_REJECTED');
  return result.stdout.trim();
}

function key(value) {
  const result = createPublicKey(value);
  if (result.asymmetricKeyType !== 'ed25519') throw new Error('INVALID_TRUST_KEY');
  return result;
}

function signatureValid(publicKey, payload, signature) {
  return typeof signature === 'string' && /^[A-Za-z0-9+/]{86}==$/.test(signature) &&
    verify(null, Buffer.from(JSON.stringify(canonical(payload))), publicKey, Buffer.from(signature, 'base64'));
}

function executionPayload(bundle) {
  return { purpose: 'shop-tns-b2-direct-execute-v1', planSha256: planDigest(bundle.approval, bundle.plan),
    review: bundle.review, project: bundle.project, organization: bundle.organization,
    costUpperBound: bundle.costUpperBound };
}

const money = value => {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,5})(?:\.\d{1,6})?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole + fraction.padEnd(6, '0'));
};

async function verifyExecution(bundle, trusted, env, now = Date.now()) {
  if (env[ENABLE] !== 'OPERATOR_APPROVED') throw new Error('EXTERNAL_EXECUTION_DISABLED');
  const { approval, plan, review } = bundle;
  const result = await prepare(approval, plan, review, {
    TEST_UPSTREAM_BASE_URL: env.TEST_UPSTREAM_BASE_URL, TEST_UPSTREAM_MODEL: env.TEST_UPSTREAM_MODEL,
  }, now);
  if (result.configuration !== 'VALID') throw new Error(result.configuration);
  if (approval.provider !== 'openai' || approval.adapter !== null || approval.scopes.length !== 1 ||
      approval.endpoint !== ENDPOINT || !/^proj_[A-Za-z0-9_-]{1,96}$/.test(bundle.project) ||
      !/^org[-_][A-Za-z0-9_-]{1,96}$/.test(bundle.organization) ||
      plan.limits.maxOutputTokens < 16 || !/[1-9]/.test(approval.cost.ceiling) ||
      plan.measurementMode !== 'INDEPENDENT_PROVIDER_EVIDENCE') throw new Error('PROVIDER_SCOPE_NOT_APPROVED');
  const bound = money(bundle.costUpperBound);
  if (bound === null || bound <= 0n || bound > money(approval.cost.ceiling) ||
      plan.joinRetentionMs < plan.limits.maxDurationMs) throw new Error('VERIFIED_BOUND_REQUIRED');
  const owner = key(trusted.owner), reviewer = key(trusted.reviewer);
  if (owner.equals(reviewer)) throw new Error('INDEPENDENT_REVIEW_REQUIRED');
  const payload = executionPayload(bundle);
  if (!signatureValid(owner, payload, bundle.ownerSignature) ||
      !signatureValid(reviewer, payload, bundle.reviewerSignature)) throw new Error('AUTHORIZATION_SIGNATURE_REQUIRED');
  return payload.planSha256;
}

async function privateDocument(root, name) {
  const path = join(root, name);
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) throw new Error('PRIVATE_FILE_REJECTED');
  return readDocument(path);
}

async function execute(run, args, env, signal, resolveRoot = () => protect('Verify')) {
  if (env[ENABLE] !== 'OPERATOR_APPROVED' || args.length !== 0) throw new Error('EXTERNAL_EXECUTION_DISABLED');
  const root = resolveRoot();
  const bundle = await privateDocument(root, 'execution.json');
  const digest = await verifyExecution(bundle, await privateDocument(root, 'trust.json'), env);
  const { approval, plan, project, organization } = bundle;
  const credential = env.TEST_UPSTREAM_API_KEY;
  if (typeof credential !== 'string' || !/^sk-[A-Za-z0-9_-]{16,512}$/.test(credential) ||
      credential.startsWith('sk-admin-')) throw new Error('APPLICATION_CREDENTIAL_REQUIRED');
  const { UpstreamPolicy } = await import('../../dist/sources/upstream-policy.js');
  const policy = new UpstreamPolicy({ SOURCE_PUBLIC_BASE_URLS: JSON.stringify([ENDPOINT]) });
  signal.throwIfAborted();
  await consumeAuthorization(join(root, 'ledger'), plan.operatorApprovalRef, plan.runId, digest, approval.validUntil);
  const started = Date.now();
  if (started + plan.limits.maxDurationMs > Date.parse(approval.validUntil)) throw new Error('RUN_OUTSIDE_VALIDITY');
  const joinKey = await createJoinKey(root, plan.runId, started + plan.joinRetentionMs);
  return run(root, { approval, plan, policy, base: ENDPOINT, credential, joinKey, signal, synthetic: false,
    providerScope: { project, organization }, started });
}

async function compare(runId, resolveRoot = () => protect('Verify')) {
  if (!RUN_ID.test(runId)) throw new Error('INVALID_RUN_ID');
  const root = resolveRoot();
  const report = await privateDocument(root, 'reports/' + runId + '.json');
  const evidence = await privateDocument(root, 'evidence-' + runId + '.json');
  const trusted = await privateDocument(root, 'trust.json');
  if (report.synthetic !== false || report.runId !== runId || evidence.payload?.runId !== runId ||
      evidence.payload.reportSha256 !== createHash('sha256').update(JSON.stringify(canonical(report))).digest('hex') ||
      !signatureValid(key(trusted.reviewer), { ...evidence.payload, purpose: 'shop-tns-b2-provider-evidence-v1' }, evidence.signature)) {
    throw new Error('REVIEWED_EVIDENCE_REQUIRED');
  }
  return compareEvidence(root, report, evidence.payload.records, { mode: evidence.payload.mode });
}

async function cleanup(runId, resolveRoot = () => protect('Verify')) {
  if (!RUN_ID.test(runId)) throw new Error('INVALID_RUN_ID');
  const root = resolveRoot();
  await cleanupJoinKey(root, runId);
  try { await unlink(join(root, 'evidence-' + runId + '.json')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

module.exports = { execute, compare, cleanup, verifyExecution, executionPayload, protect };
