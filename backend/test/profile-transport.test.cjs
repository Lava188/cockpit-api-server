const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { gzipSync } = require('node:zlib');
const { test, before } = require('node:test');

let SecureTransport, FileSecretResolver, TransportFailure;
const secret = 'fixture+' + randomUUID() + '/=';
const publicIp = '8.8.8.8';
const target = {
  baseUrl: 'https://supplier.example/api', allowedHosts: ['supplier.example'],
  connectTimeoutMs: 500, totalTimeoutMs: 1000, maxResponseBytes: 1024,
};
const request = {
  operation: 'balance', method: 'GET', path: '/balance', query: [], headers: [], body: null,
  auth: { kind: 'bearer', name: 'Authorization', secretRef: 'sky-key' },
};
const signal = () => new AbortController().signal;
const noNetwork = () => { throw new Error('Connection forbidden in this test'); };
before(async () => {
  ({ SecureTransport, FileSecretResolver } = await import('../dist/procurement/profile/transport/index.js'));
  ({ TransportFailure } = await import('../dist/procurement/profile/contract.js'));
});

function failure(kind, sent) {
  return error => {
    assert.ok(error instanceof TransportFailure);
    assert.equal(error.kind, kind);
    assert.equal(error.sent, sent);
    for (const output of [String(error), error.stack, JSON.stringify(error)]) {
      assert.ok(!output.includes(secret));
      assert.ok(!output.includes(encodeURIComponent(secret)));
      assert.ok(!output.includes('https://supplier.example'));
    }
    return true;
  };
}

function loopbackMode(t) {
  const prior = process.env.PROCUREMENT_ALLOW_TEST_TRANSPORT;
  process.env.PROCUREMENT_ALLOW_TEST_TRANSPORT = '1';
  t.after(() => {
    if (prior === undefined) delete process.env.PROCUREMENT_ALLOW_TEST_TRANSPORT;
    else process.env.PROCUREMENT_ALLOW_TEST_TRANSPORT = prior;
  });
}

async function local(t, handler) {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return server.address().port;
}

test('validates complete DNS answers and destination before dialing', async () => {
  const blocked = [
    '0.1.2.3', '10.0.0.1', '100.64.0.1', '127.0.0.2', '169.254.2.1', '169.254.169.254',
    '172.16.0.1', '192.0.0.1', '192.0.2.1', '192.88.99.1', '192.168.1.1', '198.18.0.1',
    '198.51.100.1', '203.0.113.1', '224.0.0.1', '240.0.0.1', '255.255.255.255',
    '::', '::1', '::8.8.8.8', '::ffff:8.8.8.8', '::ffff:7f00:1', 'fc00::1', 'fe80::1', 'ff02::1',
    '64:ff9b::a00:1', '64:ff9b:1::a00:1', '2001:db8::1', '2001::1', '2002:a00:1::1', '3fff::1',
  ];
  for (const address of blocked) {
    const transport = new SecureTransport({ resolver: async () => [publicIp, address], connect: noNetwork });
    await assert.rejects(transport.send(target, request, secret, signal()), failure('DESTINATION_REJECTED', false), address);
  }
  const transport = new SecureTransport({ resolver: noNetwork, connect: noNetwork });
  for (const [baseUrl, allowedHosts] of [
    ['https://8.8.8.8', ['8.8.8.8']], ['https://0x08080808', ['8.8.8.8']], ['https://[2001:4860::8888]', ['[2001:4860::8888]']],
    ['https://bad.supplier.example', ['supplier.example']], ['http://supplier.example', ['supplier.example']],
    ['https://supplier.example:444', ['supplier.example']], ['https://@supplier.example', ['supplier.example']],
    ['https://supplier.example/?debug=1', ['supplier.example']],
  ]) {
    await assert.rejects(transport.send({ ...target, baseUrl, allowedHosts }, request, secret, signal()),
      failure('DESTINATION_REJECTED', false));
  }
});

test('pins checked addresses, uses canonical SNI with verification, and resolves on every attempt', async t => {
  const originalProxy = process.env.HTTPS_PROXY;
  const originalNoProxy = process.env.NO_PROXY;
  process.env.HTTPS_PROXY = 'http://127.0.0.1:1';
  process.env.NO_PROXY = '';
  t.after(() => {
    if (originalProxy === undefined) delete process.env.HTTPS_PROXY;
    else process.env.HTTPS_PROXY = originalProxy;
    if (originalNoProxy === undefined) delete process.env.NO_PROXY;
    else process.env.NO_PROXY = originalNoProxy;
  });
  const globalConnection = t.mock.method(https.globalAgent, 'createConnection', noNetwork);
  const port = await local(t, (req, res) => {
    assert.equal(req.headers.host, 'xn--bcher-kva.example');
    res.end('{"ok":true}');
  });
  let lookups = 0;
  let connections = 0;
  const transport = new SecureTransport({
    resolver: async host => {
      assert.equal(host, 'xn--bcher-kva.example');
      return ++lookups === 3 ? ['192.168.0.1'] : ['2606:4700:4700::1111', publicIp];
    },
    connect: options => {
      connections++;
      assert.deepEqual(options, { host: '2606:4700:4700::1111', port: 443,
        servername: 'xn--bcher-kva.example', rejectUnauthorized: true });
      // The injected socket exercises the HTTPS client path without external DNS or a supplier connection.
      const socket = net.connect(port, '127.0.0.1');
      socket.once('connect', () => socket.emit('secureConnect'));
      return socket;
    },
  });
  const idnaTarget = { ...target, baseUrl: 'https://BÜCHER.example.:443/api', allowedHosts: ['bücher.example。'] };
  assert.deepEqual((await transport.send(idnaTarget, request, secret, signal())).body, { ok: true });
  assert.equal((await transport.send(idnaTarget, request, secret, signal())).status, 200);
  await assert.rejects(transport.send(idnaTarget, request, secret, signal()), failure('DESTINATION_REJECTED', false));
  assert.equal(lookups, 3);
  assert.equal(connections, 2);
  assert.equal(globalConnection.mock.callCount(), 0);
});

test('sanitizes DNS, pre-connect, TLS, post-write, timeout, and abort failures', async t => {
  const leaked = () => new Error('https://supplier.example/api?access=' + encodeURIComponent(secret) + ' ' + secret);
  const queryRequest = { ...request, auth: { ...request.auth, kind: 'query', name: 'access' } };
  for (const [resolver, connect, kind] of [
    [async () => { throw leaked(); }, noNetwork, 'DNS'],
    [async () => { throw new TransportFailure(secret, false); }, noNetwork, 'DNS'],
    [async () => [], noNetwork, 'DNS'],
    [async () => [publicIp], () => { throw leaked(); }, 'CONNECT'],
    [async () => [publicIp], () => {
      const socket = new net.Socket();
      process.nextTick(() => socket.destroy(leaked()));
      return socket;
    }, 'CONNECT'],
    [async () => [publicIp], () => {
      const socket = new net.Socket();
      process.nextTick(() => { socket.emit('connect'); socket.destroy(leaked()); });
      return socket;
    }, 'TLS'],
  ]) {
    const transport = new SecureTransport({ resolver, connect });
    await assert.rejects(transport.send(target, queryRequest, secret, signal()), failure(kind, false));
  }

  const hanging = new SecureTransport({ resolver: () => new Promise(() => {}), connect: noNetwork });
  const keepAlive = setInterval(() => {}, 1000);
  t.after(() => clearInterval(keepAlive));
  await assert.rejects(hanging.send({ ...target, connectTimeoutMs: 20 }, queryRequest, secret, signal()), failure('TIMEOUT', false));
  const beforeConnect = new AbortController();
  const pending = hanging.send(target, queryRequest, secret, beforeConnect.signal);
  beforeConnect.abort(leaked());
  await assert.rejects(pending, failure('ABORTED', false));
  await assert.rejects(hanging.send(target, queryRequest, secret, beforeConnect.signal), failure('ABORTED', false));

  loopbackMode(t);
  let received;
  const port = await local(t, (req, res) => {
    if (req.url.startsWith('/api/drop?')) res.destroy();
    received?.();
  });
  const loop = { ...target, baseUrl: 'http://127.0.0.1:' + port + '/api', allowedHosts: ['127.0.0.1'] };
  const transport = new SecureTransport({ testOnlyLoopbackHttp: true, resolver: noNetwork });
  await assert.rejects(transport.send(loop, { ...queryRequest, path: '/drop' }, secret, signal()), failure('CONNECT', true));
  await assert.rejects(transport.send({ ...loop, totalTimeoutMs: 50 }, queryRequest, secret, signal()), failure('TIMEOUT', true));
  const afterWrite = new AbortController();
  received = () => afterWrite.abort(leaked());
  await assert.rejects(transport.send(loop, queryRequest, secret, afterWrite.signal), failure('ABORTED', true));
});

test('revocation during connection setup aborts after TLS with zero request bytes', async t => {
  const opened = Promise.withResolvers();
  let bytes = 0;
  let pendingSocket;
  const server = net.createServer(socket => {
    socket.on('data', data => { bytes += data.length; });
    opened.resolve(socket);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const transport = new SecureTransport({ resolver: async () => [publicIp], connect: () => {
    pendingSocket = net.connect(server.address().port, '127.0.0.1');
    return pendingSocket;
  } });
  const revoked = new Error('binding revoked');
  let gateError;
  let calls = 0;
  const pending = transport.send(target, request, secret, signal(), async () => {
    calls++;
    if (gateError) throw gateError;
  });
  const peer = await opened.promise;
  const closed = once(peer, 'close');
  assert.equal(calls, 0);
  gateError = revoked;
  pendingSocket.emit('secureConnect');
  await assert.rejects(pending, error => failure('ABORTED', false)(error) && error.cause === revoked);
  await closed;
  assert.equal(calls, 1);
  assert.equal(bytes, 0);
});

test('refuses redirects, bounds encoded and decoded responses, and sanitizes echoes', async t => {
  loopbackMode(t);
  let hits = 0;
  const port = await local(t, (req, res) => {
    hits++;
    const response = (status, headers, body) => { res.writeHead(status, headers); res.end(body); };
    switch (req.url.split('?')[0]) {
      case '/api/redirect': return response(302, { location: req.url }, '{}');
      case '/api/static': return response(200, { 'content-length': '2000' }, 'x'.repeat(2000));
      case '/api/stream':
        res.writeHead(200);
        res.write('x'.repeat(800));
        return res.end('x'.repeat(400));
      case '/api/gzip': {
        const compressed = gzipSync(JSON.stringify({ ok: true }));
        return response(200, { 'content-encoding': 'gzip', 'content-length': compressed.length }, compressed);
      }
      case '/api/bomb': return response(200, { 'content-encoding': 'gzip' }, gzipSync(JSON.stringify('x'.repeat(50_000))));
      case '/api/br': return response(200, { 'content-encoding': 'br' }, '{}');
      case '/api/bad-gzip': return response(200, { 'content-encoding': 'gzip' }, 'broken');
      case '/api/deep': return res.end('['.repeat(33) + '1' + ']'.repeat(33));
      case '/api/depth32': return res.end('['.repeat(32) + '1' + ']'.repeat(32));
      case '/api/bad': return res.end(secret);
      case '/api/echo': return res.end(JSON.stringify({ url: 'http://127.0.0.1:' + port + req.url }));
      case '/api/echo-header': return response(200, { 'x-echo': secret }, '{}');
      case '/api/echo-key': return res.end(JSON.stringify({ [secret]: true }));
      case '/api/cached': return response(304, { 'set-cookie': secret, 'retry-after': '200' });
      case '/api/empty': return response(204, { 'retry-after': new Date(Date.now() + 45_000).toUTCString() });
      default: return response(200, { 'retry-after': '-1' }, '{}');
    }
  });
  const transport = new SecureTransport({ testOnlyLoopbackHttp: true, resolver: noNetwork });
  const loop = { ...target, baseUrl: 'http://127.0.0.1:' + port + '/api', allowedHosts: ['127.0.0.1'] };
  const send = (route, maxResponseBytes = 1024) => transport.send({ ...loop, maxResponseBytes },
    { ...request, path: '/' + route, auth: { ...request.auth, kind: 'query', name: 'access' } }, secret, signal());
  await assert.rejects(send('redirect'), failure('REDIRECT', true));
  assert.equal(hits, 1);
  for (const route of ['static', 'stream']) await assert.rejects(send(route), failure('TOO_LARGE', true));
  await assert.rejects(send('bomb', 64_000), failure('TOO_LARGE', true));
  for (const route of ['br', 'bad-gzip', 'deep', 'bad', 'echo', 'echo-header', 'echo-key']) {
    await assert.rejects(send(route), failure('MALFORMED', true));
  }
  assert.deepEqual((await send('gzip', 11)).body, { ok: true });
  assert.equal((await send('depth32')).status, 200);
  const cached = await send('cached');
  assert.equal(cached.status, 304);
  assert.equal(cached.body, null);
  assert.equal(cached.bytes, 0);
  assert.equal(cached.headers['set-cookie'], undefined);
  assert.equal(cached.retryAfterSeconds, 120);
  const empty = await send('empty');
  assert.equal(empty.body, null);
  assert.ok(empty.retryAfterSeconds >= 43 && empty.retryAfterSeconds <= 45);
  assert.equal((await send('other')).retryAfterSeconds, null);
});

test('places each credential exactly once and enforces the rendered request budget', async t => {
  loopbackMode(t);
  const captures = [];
  const port = await local(t, async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    captures.push({ headers: req.headers, url: req.url, body });
    res.end('{}');
  });
  const transport = new SecureTransport({ testOnlyLoopbackHttp: true, resolver: noNetwork });
  const loop = { ...target, baseUrl: 'http://127.0.0.1:' + port + '/api', allowedHosts: ['127.0.0.1'] };
  const send = req => transport.send(loop, { ...request, ...req }, secret, signal());
  await send({});
  await send({ auth: { ...request.auth, kind: 'header', name: 'X-Key' } });
  await send({ auth: { ...request.auth, kind: 'query', name: 'access' }, query: [['query', 'two words']] });
  const auth = { ...request.auth, kind: 'body', name: 'access' };
  await send({ method: 'POST', auth, body: { kind: 'json', value: { quantity: 1 } } });
  await send({ method: 'POST', auth, body: { kind: 'form', fields: [['quantity', '1']] } });
  assert.equal(captures[0].headers.authorization, 'Bearer ' + secret);
  assert.equal(captures[1].headers['x-key'], secret);
  assert.equal(new URL(captures[2].url, loop.baseUrl).searchParams.get('access'), secret);
  assert.equal(new URL(captures[2].url, loop.baseUrl).searchParams.get('query'), 'two words');
  assert.equal(JSON.parse(captures[3].body).access, secret);
  assert.equal(captures[3].headers['content-type'], 'application/json');
  assert.equal(new URLSearchParams(captures[4].body).get('access'), secret);
  assert.equal(captures[4].headers['content-type'], 'application/x-www-form-urlencoded');
  for (const capture of captures) {
    assert.equal(capture.headers['accept-encoding'], 'identity, gzip');
    assert.equal(JSON.stringify(capture).split(secret).length + JSON.stringify(capture).split(encodeURIComponent(secret)).length, 3);
  }
  await assert.rejects(send({ method: 'POST', body: { kind: 'json', value: 'x'.repeat(16 * 1024) } }), failure('TOO_LARGE', false));
  await assert.rejects(send({ query: [['q', 'x'.repeat(16 * 1024)]] }), failure('TOO_LARGE', false));
  await assert.rejects(send({ headers: [['host', 'another.example']] }), failure('MALFORMED', false));
  await assert.rejects(send({ path: '//another.example' }), failure('MALFORMED', false));
  await assert.rejects(send({ path: '/%2e%2e/balance' }), failure('MALFORMED', false));
  await assert.rejects(send({ method: 'POST', auth, body: { kind: 'json', value: { access: secret } } }), failure('MALFORMED', false));
  assert.equal(captures.length, 5);
});

test('loopback override requires opt-in and refuses production', t => {
  const previous = { NODE_ENV: process.env.NODE_ENV, PROCUREMENT_ALLOW_TEST_TRANSPORT: process.env.PROCUREMENT_ALLOW_TEST_TRANSPORT };
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.NODE_ENV = 'test';
  delete process.env.PROCUREMENT_ALLOW_TEST_TRANSPORT;
  assert.throws(() => new SecureTransport({ testOnlyLoopbackHttp: true }), /disabled/);
  process.env.PROCUREMENT_ALLOW_TEST_TRANSPORT = '1';
  process.env.NODE_ENV = 'production';
  assert.throws(() => new SecureTransport({ testOnlyLoopbackHttp: true }), /disabled/);
  assert.doesNotThrow(() => new SecureTransport());
  process.env.NODE_ENV = 'test';
  assert.doesNotThrow(() => new SecureTransport({ testOnlyLoopbackHttp: true }));
});

test('file resolver checks ref, path, permissions, symlinks and value bounds, then observes rotation', async t => {
  const directory = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'supplier-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const scope = { supplier: 'sky', account: 'fixture', environment: 'FIXTURE', host: 'fixture.example', operation: 'balance' };
  const keyPath = path.join(directory, 'sky-key');
  const registryPath = path.join(directory, 'scopes.json');
  const salt = randomUUID();
  const registry = { salt, 'sky-key': { hosts: [scope.host], suppliers: [scope.supplier], environments: [scope.environment] } };
  const checks = (ref, dir = directory) => new FileSecretResolver(dir).resolve(ref, scope);
  const file = async (value, mode = 0o600) => {
    await fs.rm(keyPath, { force: true });
    await fs.writeFile(keyPath, value, { mode });
  };
  await file(' \n' + secret + '\r\n');
  await assert.rejects(checks('sky-key'), /SECRET_SCOPE_DENIED/);
  await fs.writeFile(registryPath, JSON.stringify(registry), { mode: 0o600 });
  await assert.rejects(checks('../sky-key'), /INVALID_REF/);
  await assert.rejects(checks('sky-key', 'relative'), /sky-key: INVALID_DIRECTORY/);
  await fs.chmod(directory, 0o750);
  await assert.rejects(checks('sky-key'), /sky-key: INVALID_DIRECTORY/);
  await fs.chmod(directory, 0o700);
  const alias = path.join(directory, 'alias');
  await fs.symlink(directory, alias);
  await assert.rejects(checks('sky-key', alias), /sky-key: INVALID_DIRECTORY/);
  await file(secret, 0o640);
  await assert.rejects(checks('sky-key'), /sky-key: INVALID_FILE/);
  await fs.rename(keyPath, path.join(directory, 'other-key'));
  await fs.symlink('other-key', keyPath);
  await assert.rejects(checks('sky-key'), /sky-key: INVALID_FILE/);
  for (const invalid of ['short', 'a'.repeat(513), 'a'.repeat(4097), 'abcdefgh ij', 'abcdefgh\0', 'abcdefghé']) {
    await file(invalid);
    await assert.rejects(checks('sky-key'), error => {
      assert.match(String(error), /sky-key: INVALID_VALUE/);
      for (const output of [String(error), error.stack, JSON.stringify(error)]) assert.ok(!output.includes(invalid));
      return true;
    });
  }
  await file('a'.repeat(512));
  assert.equal((await checks('sky-key')).length, 512);

  await file(' \n' + secret + '\r\n');
  const resolver = new FileSecretResolver(directory);
  assert.equal(await resolver.resolve('sky-key', scope), secret);
  const version = await resolver.version('sky-key', scope);
  assert.equal(version, createHash('sha256').update(salt).update(secret).digest('hex').slice(0, 32));
  for (const read of [resolver.resolve.bind(resolver), resolver.version.bind(resolver)]) {
    await assert.rejects(read('missing', scope), /SECRET_SCOPE_DENIED/);
    for (const mismatch of [{ supplier: 'other' }, { environment: 'LIVE' }, { host: 'other.example' }]) {
      await assert.rejects(read('sky-key', { ...scope, ...mismatch }), /SECRET_SCOPE_DENIED/);
    }
    await assert.rejects(read('scopes.json', scope), /INVALID_REF/);
  }
  await file('rotated-fixture-value');
  assert.equal(await resolver.resolve('sky-key', scope), 'rotated-fixture-value');
  assert.notEqual(await resolver.version('sky-key', scope), version);
  await fs.chmod(registryPath, 0o640);
  await assert.rejects(resolver.resolve('sky-key', scope), /SECRET_SCOPE_DENIED/);
  await fs.chmod(registryPath, 0o600);
  await fs.writeFile(registryPath, JSON.stringify({ ...registry, salt: 'short' }));
  await assert.rejects(resolver.version('sky-key', scope), /SECRET_SCOPE_DENIED/);
  await fs.writeFile(registryPath, JSON.stringify({ salt }));
  await assert.rejects(resolver.resolve('sky-key', scope), /SECRET_SCOPE_DENIED/);
  await fs.writeFile(registryPath, JSON.stringify(registry));
  await file(secret);
  await fs.chmod(keyPath, 0o400);
  assert.equal(await checks('sky-key'), secret);
});
