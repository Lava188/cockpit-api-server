const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {createHash} = require('node:crypto');
const {verifyRelease} = require('../scripts/verify-release.cjs');
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gateway-release-test-'));
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  const content = {'package.json': createHash('sha256').update('{}').digest('hex')};
  await fs.writeFile(path.join(root, 'package.json'), '{}');
  await fs.writeFile(path.join(root, 'release-manifest.json'), JSON.stringify({content}));
  return {root, content};
}
test('release verifier accepts matching content and rejects tampering', async t => {
  const {root} = await fixture(t);
  assert.equal(verifyRelease(root), 1);
  await fs.writeFile(path.join(root, 'package.json'), '{"tampered":true}');
  assert.throws(() => verifyRelease(root), /hash mismatch/);
});
test('release verifier rejects unexpected secret files and missing members', async t => {
  const {root} = await fixture(t);
  await fs.writeFile(path.join(root, '.env'), 'synthetic-only');
  assert.throws(() => verifyRelease(root), /Unexpected/);
  await fs.unlink(path.join(root, '.env'));
  await fs.unlink(path.join(root, 'package.json'));
  assert.throws(() => verifyRelease(root), /Missing/);
});
test('release verifier rejects traversal and credential paths in manifest', async t => {
  const {root, content} = await fixture(t);
  for (const name of ['../outside', '/absolute', 'C:/outside', 'deploy/runtime.env', 'node_modules/x', '.env.admin']) {
    await fs.writeFile(path.join(root, 'release-manifest.json'), JSON.stringify({content: {...content, [name]: '0'.repeat(64)}}));
    assert.throws(() => verifyRelease(root), /Unsafe/);
  }
});

test('staging preflight rejects public binding, admin environment and insecure TLS', () => {
  const {spawnSync} = require('node:child_process');
  const env = {...process.env, HOST: '127.0.0.1', PORT: '3000', DATABASE_DIRECT_URL: '', NODE_TLS_REJECT_UNAUTHORIZED: '1',
    UPSTREAM_BASE_URL: 'http://127.0.0.1:62510/v1', ALLOWED_MODELS: 'staging-mock', UPSTREAM_API_KEY: 'staging-mock-placeholder'};
  const run = overrides => spawnSync(process.execPath, ['deploy/check-staging.cjs'], {env: {...env, ...overrides}, encoding: 'utf8', windowsHide: true});
  assert.equal(run({}).status, 0);
  for (const overrides of [{HOST: '0.0.0.0'}, {PORT: '3001'}, {DATABASE_DIRECT_URL: 'synthetic-admin-marker'},
    {NODE_TLS_REJECT_UNAUTHORIZED: '0'}, {ALLOWED_MODELS: 'real-model'}, {UPSTREAM_API_KEY: 'synthetic-provider-marker'}]) {
    const result = run(overrides);
    assert.equal(result.status, 1);
    assert.ok(!result.stderr.includes('synthetic-admin-marker'));
    assert.ok(!result.stderr.includes('synthetic-provider-marker'));
  }
});
