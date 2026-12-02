const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { mkdtemp, writeFile, rm } = require('node:fs/promises');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');
const { promisify } = require('node:util');
const { test } = require('node:test');
const { prepareAllocation } = require('./upstream-gateway/black-box.cjs');
const { configText, clientEnv, preflight } = require('./upstream-gateway/native-agent.cjs');

const execute = promisify(execFile);
const endpoint = 'https://native-agent.example.test/v1';
const model = 'gpt-6.2-sol';
const credential = 'synthetic-native-agent-supplier-credential';
const usage = { input_tokens: 12, output_tokens: 3, total_tokens: 15 };
const codex = process.env.SHOP_TNS_TEST_CODEX;
const ttyPython = process.env.SHOP_TNS_TEST_TTY_PYTHON;
const interactive = codex && ttyPython;
const statement = { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Calculator coding test' }] };
const call = { id: 'fc_local', type: 'function_call', name: 'exec_command', call_id: 'call_local',
  arguments: JSON.stringify({ cmd: 'if ($env:SHOP_TNS_API_KEY) { throw "unexpected child credential" }; node --test',
    max_output_tokens: 1000 }), status: 'completed' };
const localCall = { ...call, id: 'fc_resources', name: 'list_mcp_resources',
  call_id: 'call_resources', arguments: '{}' };
const namespaceCall = { ...call, id: 'fc_threads', name: 'list_threads', namespace: 'mcp__codex_tui',
  call_id: 'call_threads', arguments: '{}' };

function sse(body, item) {
  const response = { id: 'resp_' + randomUUID().replaceAll('-', ''), object: 'response', model,
    status: 'completed', output: [item], usage, max_output_tokens: body.max_output_tokens };
  const events = [
    { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: item.type === 'function_call'
      ? { ...item, status: 'in_progress', arguments: '' } : { ...item, status: 'in_progress', content: [] } },
    ...(item.type === 'function_call' ? [
      { type: 'response.function_call_arguments.delta', output_index: 0, item_id: item.id, delta: item.arguments.slice(0, 8) },
      { type: 'response.function_call_arguments.delta', output_index: 0, item_id: item.id, delta: item.arguments.slice(8) },
      { type: 'response.function_call_arguments.done', output_index: 0, item_id: item.id, arguments: item.arguments },
    ] : [{ type: 'response.output_text.delta', output_index: 0, content_index: 0, item_id: item.id, delta: item.content[0].text }]),
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response },
  ];
  return new Response(events.map(event => 'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n').join(''),
    { headers: { 'Content-Type': 'text/event-stream' } });
}

function message(text) {
  return { id: 'msg_' + randomUUID().replaceAll('-', ''), type: 'message', role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }] };
}

async function fixture(t, lifetime = 120000) {
  const actions = [];
  t.after(async () => { for (const action of actions.reverse()) await action(); });
  const allocation = await prepareAllocation({ endpoint, model }, credential, f => actions.push(f), { nativeAgent: true });
  const runId = randomUUID();
  const gateway = await allocation.armNative({ runId, authorizationRef: 'synthetic-local-scope' }, 'e'.repeat(64),
    Date.now() + lifetime, new AbortController().signal);
  const base = await gateway.start();
  const request = (path, { body, key = gateway.identity.raw } = {}) => fetch(base + path, {
    method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + key,
      ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body),
  });
  return { allocation, gateway, request, base, runId };
}

test('Native Agent request admission, replay, source affinity, bounds, SSE tools and durable Usage', async t => {
  const { UpstreamPolicy } = await import('../dist/sources/upstream-policy.js');
  const hits = [];
  const fillerEnd = 16 - (codex ? 3 : 0) - (interactive ? 5 : 0);
  let interactiveItems;
  let release;
  const slow = new Promise(resolve => { release = resolve; });
  const provider = t.mock.method(UpstreamPolicy.prototype, 'request', async (base, secret, _signal, body, deadline, _obs, _scope, onFlushed) => {
    assert.equal(base, endpoint);
    assert.equal(secret, credential);
    assert.equal(body.model, model);
    assert.ok(deadline > Date.now() && deadline <= Date.now() + 120000);
    assert.ok(body.max_output_tokens > 0 && body.max_output_tokens <= 4096);
    onFlushed();
    hits.push(body);
    if (body.instructions === 'slow') await slow;
    if (body.instructions === 'quota') return Response.json({ error: { code: 'insufficient_quota', message: credential } }, { status: 429 });
    if (body.instructions === 'response limit') return new Response('a'.repeat(2 * 1024 * 1024 + 1),
      { headers: { 'Content-Type': 'text/event-stream' } });
    if (interactiveItems) {
      const item = interactiveItems.shift();
      assert.ok(item, 'unexpected interactive POST');
      return sse(body, item);
    }
    const execStart = fillerEnd + 1;
    if (codex && hits.length >= execStart && hits.length <= execStart + 2) {
      return sse(body, hits.length === execStart ? call : message(hits.length === execStart + 1 ? 'LOCAL_FIRST_OK' : 'LOCAL_FOLLOWUP_OK'));
    }
    return sse(body, hits.length === 1 ? call : message('Finished'));
  });
  const { allocation, gateway, request, runId, base } = await fixture(t);
  const post = (body, key) => request('/v1/responses', { body, key });
  const { facts, owner } = allocation;
  const body = { model, input: [statement], stream: true, store: false,
    tools: [{ type: 'function', name: 'exec_command', parameters: { type: 'object' }, strict: false }],
    instructions: 'slow', tool_choice: 'auto', parallel_tool_calls: false, reasoning: { summary: 'auto' },
    include: ['reasoning.encrypted_content'], text: { verbosity: 'low' }, prompt_cache_key: 'local-cached-session' };
  assert.equal((await allocation.ordinaryRequest('/v1/responses', body)).status, 503);
  assert.equal((await allocation.ordinaryRequest('/v1/models')).status, 503);
  assert.equal((await request('/v1/models')).status, 404);
  assert.equal((await post(body, 'invalid')).status, 401);
  const { rows: [key] } = await owner.query('SELECT expires_at FROM api_keys WHERE id=$1', [facts.keyId]);
  await owner.query("UPDATE api_keys SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [facts.keyId]);
  assert.equal((await post(body)).status, 401);
  await owner.query('UPDATE api_keys SET expires_at=$2 WHERE id=$1', [facts.keyId, key.expires_at]);
  for (const options of [{ previous_response_id: 'resp_other' }, { store: true }, { max_output_tokens: 4097 },
    { source_id: facts.sourceId }, { tools: [{ type: 'web_search' }] }, { stream: false }]) {
    const rejected = await post({ ...body, ...options });
    assert.equal(rejected.status, 400);
  }
  assert.equal((await post({ ...body, instructions: 'x'.repeat(262144) })).status, 413);
  const functionTool = body.tools[0];
  const malformed = [
    [{ ...functionTool, name: 'invalid name\r\nprivate' }, 'tools[0].name'],
    [{ ...functionTool, name: 'a'.repeat(65) }, 'tools[0].name'],
    [{ ...functionTool, strict: 'false' }, 'tools[0].strict'],
    [{ ...functionTool, parameters: { type: 'object', properties: { private: { items: 42 } } } }, 'tools[0].parameters'],
    [{ ...functionTool, parameters: { type: 'object', required: ['a', 'a'] } }, 'tools[0].parameters'],
    [{ type: 'namespace', name: 'editor', description: '', tools: [{ type: 'mcp', server_url: 'https://private.invalid' }] },
      'tools[0].tools[0].type'],
    [{ type: 'custom', name: 'private' }, 'tools[0].type'],
  ];
  for (const [tool, param] of malformed) {
    const rejected = await post({ ...body, tools: [tool] });
    assert.equal(rejected.status, 400);
    const error = await rejected.json();
    assert.equal(error.error.code, 'native_agent_protocol_rejected');
    assert.equal(error.error.param, param);
    assert.doesNotMatch(JSON.stringify(error), /private|server_url/);
  }
  let deep = {};
  for (let level = 0; level < 65; level++) deep = { nested: deep };
  assert.equal((await post({ ...body, tools: [{ ...functionTool, parameters: deep }] })).status, 400);
  const outputLimit = await post({ ...body, max_output_tokens: 4097 });
  assert.equal((await outputLimit.json()).error.code, 'native_agent_session_limit');
  const unsupportedFormat = await post({ ...body, tools: [], text: { format: {
    type: 'json_schema', name: 'local_schema', strict: true,
    schema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'], additionalProperties: false },
  } } });
  assert.equal(unsupportedFormat.status, 400);
  assert.equal((await unsupportedFormat.json()).error.param, 'text.format');

  const { rows: [revision] } = await owner.query('INSERT INTO source_credential_revisions(source_id) VALUES($1) RETURNING id', [facts.sourceId]);
  await owner.query('UPDATE source_readiness SET credential_revision_id=$1 WHERE source_id=$2', [revision.id, facts.sourceId]);
  assert.equal((await post(body)).status, 403);
  await owner.query('UPDATE source_readiness SET credential_revision_id=$1 WHERE source_id=$2', [facts.revisionId, facts.sourceId]);
  assert.equal(provider.mock.callCount(), 0);
  assert.deepEqual((await (await request('/api/usage')).json()).data, []);

  const first = post(body);
  try {
    for (let attempt = 0; attempt < 100 && !hits.length; attempt++) await new Promise(r => setTimeout(r, 20));
    assert.equal(hits.length, 1);
    const concurrent = await post({ ...body, instructions: 'concurrent' });
    assert.equal(concurrent.status, 403);
    assert.equal((await concurrent.json()).error.code, 'native_agent_session_limit');
  } finally { release(); }
  const streamed = await (await first).text();
  assert.match(streamed, /response.output_item.added/);
  assert.match(streamed, /response.function_call_arguments.delta/);
  assert.match(streamed, /response.function_call_arguments.done/);
  assert.match(streamed, /response.output_item.done/);
  assert.match(streamed, /response.completed/);
  assert.match(streamed, /"call_id":"call_local"/);
  assert.deepEqual(hits[0], { ...body, max_output_tokens: 4096 });
  assert.equal((await post(body)).status, 403);
  const result = { type: 'function_call_output', call_id: call.call_id, output: 'Calculator tests passed' };
  const next = await post({ ...body, input: [statement, call, result], max_output_tokens: 200 });
  assert.match(await next.text(), /Finished/);
  assert.deepEqual(hits[1].input, [statement, call, result]);
  const overflow = await post({ ...body, instructions: 'response limit' });
  await assert.rejects(overflow.text());
  const quota = await post({ ...body, instructions: 'quota' });
  assert.equal(quota.status, 429);
  assert.equal((await quota.json()).error.code, 'insufficient_quota');
  for (let i = 4; i < fillerEnd; i++) {
    const response = await post({ ...body, instructions: 'turn ' + i });
    assert.equal(response.status, 200);
    await response.text();
  }
  if (codex) await t.test('Installed Codex executes node --test, returns tool output and resumes locally', async child => {
    await installedCodex(child, base, gateway.identity.raw, hits);
  });
  if (interactive) await t.test('Windows interactive Codex preserves local function tools and namespace history', async child => {
    interactiveItems = [localCall, namespaceCall, call, message('F01_FIRST_OK'), message('F01_FOLLOWUP_OK')];
    await installedInteractive(child, base, gateway.identity.raw, hits, request);
  });
  assert.equal(hits.length, 16);
  const exhausted = await post({ ...body, instructions: 'exhausted' });
  assert.equal(exhausted.status, 403);
  assert.equal((await exhausted.json()).error.code, 'native_agent_session_limit');
  const { data } = await (await request('/api/usage')).json();
  assert.equal(data.length, 16);
  assert.equal(data[2].protocol_issue, 'RESPONSE_SIZE_LIMIT');
  assert.equal(data[3].upstream_http_status, 429);
  assert.equal(data[3].total_tokens, null);
  for (const row of [data[0], data[1], data[15]]) {
    assert.deepEqual([row.run_id, row.customer_id, row.key_id, row.entitlement_id, row.allocation_id, row.source_id,
      row.credential_revision_id, row.public_model, row.requested_model, row.reported_model, row.protocol, row.total_tokens],
    [runId, facts.customerId, facts.keyId, facts.entitlementId, facts.allocationId, facts.sourceId,
      facts.revisionId, model, model, model, 'SSE', '15']);
    assert.equal(row.request_flushed, true);
  }
  await gateway.revoke();
  assert.equal((await post(body)).status, 401);
  assert.deepEqual(await gateway.evidence(), data);
});

async function installedCodex(t, base, key, hits) {
  const firstSlot = hits.length;
  const root = await mkdtemp(join(tmpdir(), 'tns-native-contract-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const home = root, workspace = 'D:\\Shop_TNS_Agent_Test';
  await writeFile(join(home, 'config.toml'), configText(base + '/v1', workspace));
  const flags = ['--strict-config', '--skip-git-repo-check', '--json'];
  const options = { cwd: workspace, env: clientEnv(home, key), windowsHide: true, timeout: 45000 };
  const report = async args => {
    const run = execute(codex, args, options);
    run.child.stdin.end();
    const { stdout } = await run;
    return stdout.split(/\r?\n/).filter(line => line.startsWith('{')).map(line => JSON.parse(line));
  };
  const first = await report(['exec', ...flags, 'Execute the local calculator test.']);
  assert.ok(first.some(event => event.item?.type === 'command_execution' && event.item?.exit_code === 0));
  assert.ok(first.some(event => event.item?.text === 'LOCAL_FIRST_OK'));
  const continuation = hits[firstSlot + 1].input.find(item => item.type === 'function_call_output');
  assert.equal(continuation.call_id, call.call_id);
  assert.match(JSON.stringify(continuation.output), /add returns the sum/);
  const id = first.find(event => event.type === 'thread.started').thread_id;
  const second = await report(['exec', 'resume', ...flags, id, 'Explain that test result.']);
  assert.ok(second.some(event => event.item?.text === 'LOCAL_FOLLOWUP_OK'));
  assert.equal(hits.length, firstSlot + 3);
  assert.match(JSON.stringify(hits[firstSlot + 2].input), /add returns the sum/);
  assert.match(JSON.stringify(hits[firstSlot + 2].input), /Explain that test result/);
  assert.equal(hits[firstSlot + 2].previous_response_id, undefined);
}

async function installedInteractive(t, base, key, hits, request) {
  const firstSlot = hits.length;
  const home = await mkdtemp(join(tmpdir(), 'tns-native-interactive-'));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }));
  const workspace = 'D:\\Shop_TNS_Agent_Test';
  await writeFile(join(home, 'config.toml'), configText(base + '/v1', workspace));
  assert.equal((await execute(codex, ['--version'], { env: clientEnv(home) })).stdout.trim(), 'codex-cli 0.169.0');
  await preflight(codex, home, resolve(__dirname, '..'));
  const launcher = resolve(__dirname, 'upstream-gateway/native-agent.cjs');
  const launch = 'require(process.argv[1]).runClient(process.argv[2], process.env.CODEX_HOME,' +
    'process.env.SHOP_TNS_API_KEY, AbortSignal.timeout(45000)).then(code => { process.exitCode = code ?? 1; })';
  const args = [join(__dirname, 'upstream-gateway/native-agent-tty.py'), process.execPath, '-e', launch, launcher, codex];
  const { stdout } = await execute(ttyPython, args, { cwd: workspace, windowsHide: true, timeout: 55000,
    env: { ...clientEnv(home, key), ...(process.env.PYTHONPATH && { PYTHONPATH: process.env.PYTHONPATH }) } })
    .catch(error => {
      const summary = /RuntimeError: (Interactive Codex missing marker [^\r\n]{1,180})/.exec(error.stderr);
      throw new Error((summary?.[1] ?? 'Interactive terminal driver failed') +
        '; admitted interactive POSTs: ' + (hits.length - firstSlot));
    });
  assert.match(stdout, /F01_FIRST_OK[\s\S]*F01_FOLLOWUP_OK/);
  const turns = hits.slice(firstSlot);
  assert.equal(turns.length, 5);
  assert.ok(turns[0].tools.some(tool => tool.type === 'function' && tool.name === localCall.name));
  const namespace = turns[0].tools.find(tool => tool.type === 'namespace' && tool.name === namespaceCall.namespace);
  assert.ok(namespace?.tools.some(tool => tool.type === 'function' && tool.name === namespaceCall.name));
  const historyShapes = [];
  for (const [index, item] of [localCall, namespaceCall, call].entries()) {
    for (const request of turns.slice(index + 1)) {
      const history = request.input.find(entry => entry.type === 'function_call' && entry.call_id === item.call_id);
      const result = request.input.find(entry => entry.type === 'function_call_output' && entry.call_id === item.call_id);
      assert.equal(history?.name, item.name);
      assert.equal(history?.namespace, item.namespace);
      assert.equal(history?.arguments === item.arguments, true);
      assert.ok(result && ['string', 'object'].includes(typeof result.output));
      if (item === call) assert.ok(JSON.stringify(result.output).includes('add returns the sum'));
      if (request === turns[index + 1]) {
        historyShapes.push({ tool: item.name, callFields: Object.keys(history).sort(),
          outputFields: Object.keys(result).sort(), outputShape: Array.isArray(result.output) ? 'array' : typeof result.output });
      }
    }
  }
  for (const body of turns) {
    assert.equal(body.store, false);
    assert.equal(body.previous_response_id, undefined);
    assert.equal(body.conversation, undefined);
    assert.ok(JSON.stringify(body.tools) === JSON.stringify(turns[0].tools));
  }
  const { data } = await (await request('/api/usage')).json();
  assert.equal(data.length, firstSlot + turns.length);
  assert.ok(data.slice(firstSlot).every(row => row.request_flushed && row.usage_state === 'valid'));
  t.diagnostic(JSON.stringify({ interactiveCodingPosts: turns.length, historyShapes }));
}

