const assert = require('node:assert/strict');
const { test } = require('node:test');
const { setup, waitFor, upstreamModel } = require('./shop-tns-e2e-fixtures.cjs');
const workloads = require('./fixtures/agent-workloads/workloads.json');

const seed = workloads.W01.response.usage;
const delta = workloads.W02.events[0];
const response = (fields = {}) => ({
  object: 'response', model: upstreamModel, status: 'completed', output: [], usage: seed, ...fields,
});
const terminal = value => ({ type: 'response.' + value.status, response: value });
const frame = value => 'event: ' + value.type + '\ndata: ' + JSON.stringify(value) + '\n\n';
const sendJson = (res, value, status = 200) =>
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));

function frames(text) {
  return text.trimEnd().split('\n\n').map(event => {
    const [type, data] = event.split('\n');
    const value = JSON.parse(data.slice('data: '.length));
    assert.equal(type, 'event: ' + value.type);
    return value;
  });
}

async function readStream(reader, decoder) {
  let text = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return text + decoder.decode();
    text += decoder.decode(value, { stream: true });
  }
}

test('Transparent Gateway contract through the isolated Shop TNS graph', async t => {
  const calls = [];
  const references = new Map();
  let reply;
  const h = await setup(t, { handleResponse: (body, res, sourceId) => {
    calls.push({ body, sourceId });
    return reply(body, res, sourceId);
  } });
  const url = await h.isolated.getUrl();
  const pack = await h.buy('AGENT_CONTRACT');
  const publicModel = pack.offer.modelName;
  const [plan] = pack.offer.plans;
  await h.source(pack.offer, 'agent-continuation-alternative');
  const second = await h.fulfill(await h.checkout(pack.order.customerId, plan, 'agent-second'), pack.offer);
  assert.notEqual(pack.order.sourceId, second.order.sourceId);
  await h.source(pack.offer, 'agent-unallocated-stock');
  const universal = await h.admin('POST', '/customers/' + pack.order.customerId + '/api-keys', { label: 'Synthetic Universal' });
  const setPreference = (selected, autoSwitch) => h.admin('PATCH',
    '/customers/' + pack.order.customerId + '/api-keys/' + universal.id + '/policy',
    { policyType: 'UNIVERSAL', preferredEntitlementId: selected.fulfillment.entitlementId, autoSwitch });

  const commerceTables = [
    'commerce_orders', 'commerce_order_events', 'commerce_payment_facts', 'commerce_payment_events',
    'commerce_fulfillments', 'commerce_delivery_keys', 'source_assignments', 'source_allowance_units',
    'entitlements', 'credit_ledger', 'credit_reservations', 'request_billing',
  ];
  const snapshot = () => Promise.all(commerceTables.map(table => h.sql(
    "SELECT md5(coalesce(string_agg(row, ',' ORDER BY row), '')) AS result " +
    'FROM (SELECT to_jsonb(t)::text AS row FROM public.' + table + ' t) q',
  )));
  const initial = await snapshot();
  assert.equal(await h.stock(plan), 1);

  async function forward(request, { key = pack.key, allocation = pack, status = 200 } = {}) {
    const before = calls.length;
    const result = await h.request(url, 'POST', '/v1/responses', key, { ...request, model: publicModel });
    assert.equal(result.status, status);
    assert.equal(calls.length, before + 1, 'exactly one upstream POST');
    assert.deepEqual(calls[before], {
      sourceId: allocation.order.sourceId, body: { ...request, model: upstreamModel },
    });
    return result;
  }

  async function observe(result, {
    allocation = pack, keyId = allocation.fulfillment.keyId, status = 'completed', quality = 'valid',
    tokens = [12, 3, 15], upstream = result.status,
  } = {}) {
    const id = result.headers.get('x-request-id');
    assert.ok(id);
    const row = await waitFor(async () => {
      const current = await h.outcome(id);
      return current?.persistence_state === 'finalized' && current;
    }, 'finalized Agent workload');
    assert.ok(row.execution_id);
    assert.deepEqual(
      [row.customer_id, row.key_id, row.entitlement_id, row.allocation_id, row.source_id, row.plan_version_id],
      [allocation.order.customerId, keyId, allocation.fulfillment.entitlementId,
        allocation.fulfillment.allocationId, allocation.order.sourceId, allocation.order.planVersionId],
    );
    const expected = tokens?.map(String) ?? [null, null, null];
    assert.deepEqual([row.status, ...[row.input_tokens, row.output_tokens, row.total_tokens].map(value => value === null ? null : String(value))], [status, ...expected]);
    const observed = row.observed_outcome;
    assert.equal(observed.applied_to_request, true);
    assert.deepEqual(
      [observed.status, observed.usage_state, observed.input_tokens, observed.output_tokens, observed.total_tokens],
      [status, quality, ...expected],
    );
    assert.equal(observed.http_status, upstream);
    return row;
  }

  await t.test('W01 JSON preserves instructions and returns the upstream output and exact Usage', async () => {
    const fixture = workloads.W01;
    reply = (_body, res) => sendJson(res, response(fixture.response));
    const result = await forward(fixture.request);
    assert.deepEqual(await result.json(), { ...response(fixture.response), model: publicModel });
    await observe(result);

    const before = calls.length;
    await h.json(h.ordinaryUrl, 'GET', '/v1/models', pack.key, undefined, 503);
    await h.json(h.ordinaryUrl, 'POST', '/v1/responses', pack.key, { model: publicModel, ...fixture.request }, 503);
    await h.json(url, 'POST', '/v1/responses', null, { model: publicModel, ...fixture.request }, 401);
    await h.json(url, 'POST', '/v1/responses', pack.key, { model: 'unowned-model', ...fixture.request }, 403);
    await h.json(url, 'POST', '/v1/responses', pack.key, { model: publicModel, stream: 'true' }, 400);
    const { ConfigService } = await import('@nestjs/config');
    const bound = h.isolated.get(ConfigService).getOrThrow('BODY_LIMIT_BYTES');
    await h.json(url, 'POST', '/v1/responses', pack.key, { model: publicModel, input: 'x'.repeat(bound + 1) }, 413);
    assert.equal(calls.length, before);
  });

  await t.test('W02 SSE first delta arrives while the mock withholds later events and EOF', async () => {
    const fixture = workloads.W02;
    const later = Promise.withResolvers();
    const events = structuredClone(fixture.events);
    events[2].response.model = upstreamModel;
    reply = async (_body, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(frame(events[0]));
      await later.promise;
      res.end(events.slice(1).map(frame).join(''));
    };
    let result, reader, first = '';
    const decoder = new TextDecoder();
    try {
      result = await forward(fixture.request);
      assert.match(result.headers.get('content-type'), /^text\/event-stream/);
      reader = result.body.getReader();
      while (!first.includes('\n\n')) {
        const chunk = await reader.read();
        assert.equal(chunk.done, false);
        first += decoder.decode(chunk.value, { stream: true });
      }
      assert.deepEqual(frames(first), [events[0]]);
    } finally {
      later.resolve();
    }
    const actual = frames(first + await readStream(reader, decoder));
    const expected = structuredClone(events);
    expected[2].response.model = publicModel;
    assert.deepEqual(actual, expected);
    await observe(result, { tokens: [9, 2, 11] });
  });

  for (const id of ['W03', 'W04']) {
    await t.test(id + ' tool schemas, arguments, IDs and client-produced results survive both turns', async () => {
      const fixture = workloads[id];
      const callsReply = response({ id: 'resp_tool_calls', output: fixture.calls });
      reply = (_body, res) => sendJson(res, callsReply);
      const first = await forward(fixture.request);
      const payload = await first.json();
      assert.deepEqual(payload, { ...callsReply, model: publicModel });
      await observe(first);

      const outputs = new Map(payload.output.map(({ call_id, name, arguments: args }) => {
        const { left, right, value } = JSON.parse(args);
        const operation = { add: () => left + right, double: () => 2 * value };
        return [call_id, String(operation[name]())];
      }));
      const orderedOutputs = fixture.outputs.map(({ call_id }) =>
        ({ type: 'function_call_output', call_id, output: outputs.get(call_id) }));
      assert.deepEqual(orderedOutputs, fixture.outputs);
      const expected = response({ id: 'resp_tool_results', output: [{
        type: 'message', role: 'assistant', content: [{
          type: 'output_text', text: fixture.outputs.map(item => item.output).join(', '), annotations: [],
        }],
      }] });
      reply = (_body, res) => sendJson(res, expected);
      const next = await forward({ ...fixture.request, input: [...payload.output, ...orderedOutputs] });
      assert.deepEqual(await next.json(), { ...expected, model: publicModel });
      await observe(next);
    });
  }

  await t.test('W05 client-managed structured history and storage preference survive mapping', async () => {
    const fixture = workloads.W05;
    reply = (_body, res) => sendJson(res, response(fixture.response));
    const result = await forward(fixture.request);
    assert.deepEqual(await result.json(), { ...response(fixture.response), model: publicModel });
    await observe(result);
  });

  await t.test('W06 Source-owned references continue on the same Source and fail after Universal switches', async () => {
    const fixture = workloads.W06;
    reply = (body, res, sourceId) => {
      if (!body.previous_response_id) {
        references.set(fixture.response.id, sourceId);
        return sendJson(res, response(fixture.response));
      }
      if (references.get(body.previous_response_id) === sourceId) {
        return sendJson(res, response(fixture.continuedResponse));
      }
      return sendJson(res, { error: { code: 'previous_response_not_found' } }, fixture.foreignReferenceHttp);
    };
    const first = await forward(fixture.request);
    assert.deepEqual(await first.json(), { ...response(fixture.response), model: publicModel });
    const original = await observe(first);
    const next = await forward(fixture.continuation);
    assert.deepEqual(await next.json(), { ...response(fixture.continuedResponse), model: publicModel });
    await observe(next);

    await setPreference(pack, false);
    const locked = await forward(fixture.continuation, { key: universal.apiKey });
    assert.deepEqual(await locked.json(), { ...response(fixture.continuedResponse), model: publicModel });
    const originalUniversal = await observe(locked, { keyId: universal.id });

    await setPreference(second, true);
    const switched = await forward(fixture.continuation, {
      key: universal.apiKey, allocation: second, status: fixture.foreignReferenceHttp,
    });
    assert.deepEqual(await switched.json(), { error: { message: 'Upstream request failed', type: 'upstream_error' } });
    await observe(switched, {
      allocation: second, keyId: universal.id, status: 'failed', quality: 'missing', tokens: null,
    });
    assert.deepEqual(await h.outcome(original.request_id), original, 'prior attribution remains immutable');
    assert.deepEqual(await h.outcome(originalUniversal.request_id), originalUniversal,
      'prior Universal execution stays attributed to its original Source');
  });

  await t.test('W07 reasoning configuration, output schema and returned structured items survive normalization', async () => {
    const fixture = workloads.W07;
    reply = (_body, res) => sendJson(res, response(fixture.response));
    const result = await forward(fixture.request);
    const payload = await result.json();
    assert.deepEqual(payload, { ...response(fixture.response), model: publicModel });
    assert.deepEqual(JSON.parse(payload.output[1].content[0].text), { name: 'Heliotrope' });
    await observe(result);
  });

  await t.test('W08 transport failures preserve one POST and precise or nullable durable Usage', async cases => {
    const fixture = workloads.W08;
    for (const item of fixture.cases) {
      await cases.test(item.mode, async () => {
        reply = (_body, res) => {
          const fields = { id: 'resp_usage', status: item.status };
          if (item.upstream) return sendJson(res, { error: { message: 'Synthetic upstream rejection' } }, item.upstream);
          if (item.mode === 'network') return res.destroy();
          if (item.mode === 'timeout') return;
          if (item.stream) {
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.write(frame(delta));
            if (item.mode === 'cancel') return;
            if (item.mode === 'interrupted') return res.end();
            return res.end(frame(terminal(response(fields))) +
              frame(terminal(response({ ...fields, usage: { input_tokens: 1, output_tokens: 2, total_tokens: 3 } }))));
          }
          if (item.mode === 'zero') fields.usage = { input_tokens: 0, output_tokens: 0, total_tokens: 0 };
          if (item.mode === 'missing') fields.usage = undefined;
          if (item.mode === 'invalid') fields.usage = { ...seed, total_tokens: 999 };
          return sendJson(res, response(fields));
        };
        const before = calls.length;
        const result = await forward({ ...fixture.request, ...(item.stream ? { stream: true } : {}) }, { status: item.http });
        if (item.mode === 'cancel') {
          const reader = result.body.getReader();
          const first = await reader.read();
          assert.match(new TextDecoder().decode(first.value), /response\.output_text\.delta/);
          await reader.cancel();
        } else if (item.stream) {
          const data = frames(await result.text());
          assert.deepEqual(data.map(value => value.type),
            item.mode === 'conflict' ? [delta.type, 'response.completed', 'response.completed'] : [delta.type]);
        } else {
          const value = await result.json();
          if (result.ok) assert.equal(value.status, item.status);
          else assert.equal(value.error.type, 'upstream_error');
        }
        await observe(result, {
          status: item.status, quality: item.quality, tokens: item.tokens ?? null,
          upstream: item.upstream ?? (['network', 'timeout'].includes(item.mode) ? null : 200),
        });
        assert.equal(calls.length, before + 1, 'no POST replay during observation');
      });
    }
  });

  await t.test('Execution leaves financial records, allocation and unpurchased stock intact', async () => {
    assert.equal(await h.stock(plan), 1);
    assert.deepEqual(await snapshot(), initial);
  });
});
