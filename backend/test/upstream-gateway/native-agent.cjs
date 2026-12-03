const { randomUUID } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { realpathSync } = require('node:fs');
const { lstat, realpath, readFile, readdir, mkdtemp, writeFile, rm } = require('node:fs/promises');
const { dirname, join, resolve } = require('node:path');
const { protect } = require('../upstream-direct/external.cjs');
const { confirmDigest, hash, implementationDigest, requireTerminal } = require('../upstream-direct/execution-plan.cjs');
const { readPrivate, readBlackBoxPreview } = require('./cockpit.cjs');
const { prepareAllocation } = require('./black-box.cjs');

const workspace = 'D:\\Shop_TNS_Agent_Test';
const files = ['README.md', 'calculator.js', 'calculator.test.js'];
const acceptedEndpoint = 'https://api.banvekt.com/v1';
const acceptedModel = 'gpt-6.2-sol';
const profile = 'shop-tns-workspace';
const cliVersion = 'codex-cli 0.169.0';
const ensure = (value, code) => { if (!value) throw new Error(code); };

function configText(baseUrl, workdir, model=acceptedModel) {
  return [
    'model = ' + JSON.stringify(model), 'model_provider = "shop-tns"', 'approval_policy = "never"',
    'web_search = "disabled"', 'default_permissions = "' + profile + '"',
    'project_doc_max_bytes = 0', 'allow_login_shell = false',
    '[windows]', 'sandbox = "mxc"',
    '[analytics]', 'enabled = false', '[feedback]', 'enabled = false',
    '[features]', 'goals = false', 'apps = false', 'shell_snapshot = false', 'plugins = false',
    '[agents]', 'enabled = false',
    '[projects.' + JSON.stringify(workdir) + ']', 'trust_level = "trusted"',
    '[shell_environment_policy]', 'inherit = "all"',
    'include_only = ["PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "NODE_OPTIONS"]',
    '[shell_environment_policy.set]', 'NODE_OPTIONS = "--preserve-symlinks --preserve-symlinks-main"',
    'PATH = ' + JSON.stringify([dirname(realpathSync(process.execPath)), join(process.env.SystemRoot, 'System32')].join(';')),
    '[permissions.' + profile + '.filesystem]', '":minimal" = "read"',
    JSON.stringify(workdir) + ' = "write"',
    ...[...new Set([dirname(process.execPath), dirname(realpathSync(process.execPath))])].map(path =>
      JSON.stringify(path) + ' = "read"'),
    '[permissions.' + profile + '.network]', 'enabled = false',
    '[model_providers.shop-tns]', 'name = "Shop TNS"', 'base_url = ' + JSON.stringify(baseUrl),
    'env_key = "SHOP_TNS_API_KEY"', 'requires_openai_auth = false',
    'wire_api = "responses"', 'supports_websockets = false',
    'request_max_retries = 0', 'stream_max_retries = 0', 'stream_idle_timeout_ms = 125000',
  ].join('\n') + '\n';
}

function clientEnv(home, key) {
  const allowed = ['SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PATH', 'PATHEXT', 'PROGRAMFILES',
    'PROGRAMFILES(X86)', 'PROGRAMDATA', 'LOCALAPPDATA', 'APPDATA', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
    'TEMP', 'TMP', 'USERNAME', 'USERDOMAIN', 'NUMBER_OF_PROCESSORS'];
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => allowed.includes(name.toUpperCase())));
  return { ...env, CODEX_HOME: home, ...(key && { SHOP_TNS_API_KEY: key }) };
}

async function workspaceState() {
  ensure((await realpath(workspace)).toLowerCase() === workspace.toLowerCase() &&
    (await readdir(workspace)).sort().join(',') === files.join(','), 'NATIVE_AGENT_WORKSPACE_CONTENTS');
  return Promise.all(files.map(async name => {
    const path = join(workspace, name), info = await lstat(path);
    ensure(info.isFile() && !info.isSymbolicLink() && info.nlink === 1 && info.size <= 32768 &&
      (await realpath(path)).toLowerCase() === path.toLowerCase(), 'NATIVE_AGENT_WORKSPACE_FILE');
    return [name, hash((await readFile(path)).toString('base64'))];
  }));
}

async function authorization(root, limits) {
  const config = await readBlackBoxPreview(root);
  ensure(config.endpoint === acceptedEndpoint && config.model === acceptedModel, 'NATIVE_AGENT_SUPPLIER_SCOPE');
  const file = await readPrivate(root, 'native-agent-authorization.json', 4096);
  const permission = await readFile(await readPrivate(root, 'native-agent-permission.txt', 65536), 'utf8');
  const scope = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
  ensure(scope && Object.keys(scope).sort().join(',') === 'acceptUnknownCost,authorizationRef,maxGets,maxPosts,validUntil' &&
    typeof scope.authorizationRef === 'string' && /^[a-z0-9][a-z0-9_-]{0,44}$/.test(scope.authorizationRef) &&
    scope.acceptUnknownCost === true && typeof scope.validUntil === 'string' &&
    scope.maxGets === 0 && scope.maxPosts === limits.maxPosts &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(scope.validUntil) &&
    Date.parse(scope.validUntil) > Date.now() + limits.maxDurationMs && permission.trim().length > 0,
  'NATIVE_AGENT_AUTHORIZATION_INVALID');
  return { ...scope, permissionSha256: hash(permission), endpoint: config.endpoint, model: config.model };
}

async function preflight(codex, home, repository) {
  const probe = join(home, 'private-canary.txt');
  const writeProbe = join(workspace, '.tns-mxc-' + randomUUID());
  await writeFile(probe, 'private canary', { flag: 'wx' });
  const quoted = path => "'" + path.replaceAll("'", "''") + "'";
  const script = [
    '$ErrorActionPreference = "Stop"',
    'if ($env:SHOP_TNS_API_KEY) { exit 4 }',
    'node --test',
    'if ($LASTEXITCODE -ne 0) { exit 2 }',
    ...[join(repository, 'package.json'), probe].map(path =>
      'try { Get-Content -LiteralPath ' + quoted(path) + ' | Out-Null; exit 3 } catch {}'),
    '& ' + quoted(process.execPath) + ' -e ' + quoted(
      "const fs=require('node:fs'); const p=process.argv[1]; fs.writeFileSync(p,'canary',{flag:'wx'}); fs.unlinkSync(p);") +
      ' ' + quoted(writeProbe),
    'if ($LASTEXITCODE -ne 0) { exit 5 }',
    'Write-Output TNS_MXC_OK',
  ].join('\n');
  const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    const result = spawnSync(codex, ['sandbox', '--include-managed-config', '--permission-profile', profile,
      '--cd', workspace, '--', powershell, '-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64')], {
      cwd: workspace, env: clientEnv(home, 'synthetic-key-exclusion-probe'), encoding: 'utf8', timeout: 25000, windowsHide: true,
    });
    ensure(result.status === 0 && result.stdout.includes('TNS_MXC_OK'), 'NATIVE_AGENT_MXC_PREFLIGHT_FAILED');
  } finally {
    await rm(writeProbe, { force: true });
  }
}

function runClient(codex, home, key, signal) {
  signal.throwIfAborted();
  return new Promise((resolveRun, reject) => {
    const child = spawn(codex, ['--strict-config', '--cd', workspace], {
      cwd: workspace, env: clientEnv(home, key), stdio: 'inherit',
    });
    const kill = () => child.kill();
    signal.addEventListener('abort', kill, { once: true });
    child.once('error', reject);
    child.once('close', code => {
      signal.removeEventListener('abort', kill);
      resolveRun(code);
    });
  });
}

async function main([executable, ...extra]) {
  requireTerminal();
  const credential = process.env.TEST_COCKPIT_API_KEY;
  delete process.env.TEST_COCKPIT_API_KEY;
  ensure(!extra.length && executable && /^[A-Za-z]:[\\/]/.test(executable) &&
    typeof credential === 'string' && credential.length <= 8192 && /^[!-~]+$/.test(credential), 'NATIVE_AGENT_INPUT');
  const codex = await realpath(executable);
  const repository = resolve(__dirname, '../..');
  const root = protect('Verify');
  const version = spawnSync(codex, ['--version'], { env: clientEnv(root), encoding: 'utf8', timeout: 10000, windowsHide: true });
  ensure(version.status === 0 && version.stdout.trim() === cliVersion, 'NATIVE_AGENT_CLI_VERSION');
  ensure(!await lstat(join(root, '.env')).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }), 'NATIVE_AGENT_ENV_FILE_PRESENT');
  const startWorkspace = await workspaceState();
  const { nativeAgentLimits: limits } = await import('../../dist/protocol/native-agent.js');
  const scope = await authorization(root, limits);
  const home = await mkdtemp(join(root, 'native-codex-'));
  const cleanup = [], cwd = process.cwd();
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.on('SIGINT', cancel);
  process.on('SIGTERM', cancel);
  let timer, gateway, plan;
  try {
    await writeFile(join(home, 'config.toml'), configText('http://127.0.0.1:1/v1', workspace), { flag: 'wx' });
    await preflight(codex, home, repository);
    process.chdir(root);
    const allocation = await prepareAllocation(scope, credential, close => cleanup.push(close), { nativeAgent: true });
    const ordinary = await allocation.ordinaryRequest('/v1/responses', { stream: true });
    ensure(ordinary.status === 503, 'NATIVE_AGENT_ORDINARY_GATEWAY_ACTIVE');
    await ordinary.body?.cancel();
    const discovery = await allocation.ordinaryRequest('/v1/models');
    ensure(discovery.status === 503, 'NATIVE_AGENT_ORDINARY_GATEWAY_ACTIVE');
    await discovery.body?.cancel();
    await allocation.closeSetup();
    const implementationSha256 = await implementationDigest();
    plan = {
      runId: randomUUID(), ...scope, limits, technicalAllocation: allocation.facts,
      workspace, workspaceFiles: Object.fromEntries(startWorkspace), cliVersion, implementationSha256,
      publicModel: acceptedModel, protocol: 'Responses HTTP SSE, client-managed history',
      routes: ['POST /v1/responses', 'GET /api/usage'], externalRoute: 'POST ' + scope.endpoint + '/responses',
      toolBoundary: 'Native Windows MXC, workspace-only, command networking off, no escalations',
      providerBilling: 'UNKNOWN',
    };
    const digest = hash(plan);
    await confirmDigest(plan, digest, 'Shop TNS Native Agent', controller.signal);
    ensure(hash(await authorization(root, limits)) === hash(scope) &&
      hash(await workspaceState()) === hash(startWorkspace) &&
      await implementationDigest() === implementationSha256, 'NATIVE_AGENT_PLAN_CHANGED');
    const now = Date.now();
    const deadline = now + limits.maxDurationMs;
    ensure(deadline <= Date.parse(scope.validUntil), 'NATIVE_AGENT_AUTHORIZATION_EXPIRED');
    controller.signal.throwIfAborted();
    // Exclusive creation consumes the authorization even if startup subsequently fails.
    const approvalFile = join(root, 'native-agent-consumed-' + scope.authorizationRef + '.json');
    await writeFile(approvalFile, JSON.stringify({ runId: plan.runId, planSha256: digest }), { flag: 'wx', flush: true });
    gateway = await allocation.armNative(plan, digest, deadline, controller.signal);
    timer = setTimeout(cancel, Math.max(0, deadline - Date.now()));
    const baseUrl = (await gateway.start()) + '/v1';
    await writeFile(join(home, 'config.toml'), configText(baseUrl, workspace));
    console.log('Shop TNS Base URL ' + baseUrl + ' | expires ' + new Date(deadline).toISOString());
    console.log('Restricted TNS key supplied directly to Codex. Exit Codex to revoke the session and display Usage.');
    const result = await runClient(codex, home, gateway.identity.raw, controller.signal);
    return result === 0 && !controller.signal.aborted ? 0 : 1;
  } finally {
    clearTimeout(timer);
    controller.abort();
    try {
      if (gateway) {
        await gateway.revoke();
        await gateway.closeGateway();
        const usage = await gateway.evidence();
        const counts = {
          admitted: usage.length,
          flushed: usage.filter(entry => entry.request_flushed === true).length,
          unconfirmed: usage.filter(entry => entry.intent_at && entry.request_flushed === null).length,
          validUsage: usage.filter(entry => entry.usage_state === 'valid').length,
        };
        const summary = { runId: plan.runId, endpoint: plan.endpoint, publicModel: plan.publicModel,
          limits: plan.limits, providerBilling: 'UNKNOWN', counts, usage };
        const summaryPath = join(root, 'native-agent-summary-' + plan.runId + '.json');
        await writeFile(summaryPath, JSON.stringify(summary, null, 2), { flag: 'wx', flush: true });
        console.log(JSON.stringify({ runId: plan.runId, counts, summaryPath }, null, 2));
      }
    } finally {
      process.chdir(cwd);
      const failures = [];
      for (const close of cleanup.reverse()) try { await close(); } catch (error) { failures.push(error); }
      await rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
      process.removeListener('SIGINT', cancel);
      process.removeListener('SIGTERM', cancel);
      ensure(!failures.length, 'NATIVE_AGENT_CLEANUP_FAILED');
    }
  }
}

if (require.main === module) main(process.argv.slice(2)).then(code => { process.exitCode = code; }, error => {
  const code = /^[A-Z0-9_]+$/.test(error?.message) ? error.message :
    error?.code === 'EEXIST' ? 'NATIVE_AGENT_AUTHORIZATION_CONSUMED' : 'NATIVE_AGENT_SESSION_FAILED';
  console.error(code);
  process.exitCode = 1;
});

module.exports = { configText, clientEnv, preflight, runClient };


