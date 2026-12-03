// Synthetic, loopback-only provider. No credentials, database or outbound calls.
const http = require('node:http');
const {randomUUID} = require('node:crypto');
const USAGE = Object.freeze({input_tokens: 2, output_tokens: 3, total_tokens: 5});

function createMockServer({intervalMs = 250} = {}) {
  const server = http.createServer(async (req, res) => {
    const json = (status, body) => {
      res.writeHead(status, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
      res.end(JSON.stringify(body));
    };
    try {
      if (req.method === 'GET' && req.url === '/health') return json(200, {status: 'ok', provider: 'synthetic-mock'});
      if (req.method === 'GET' && req.url === '/v1/models') {
        return json(200, {object: 'list', data: [{object: 'model', id: 'staging-mock'}]});
      }
      if (req.method !== 'POST' || req.url !== '/v1/responses') return json(404, {error: 'Not found'});
      const chunks = []; let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 65536) return json(413, {error: 'Request too large'});
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!body || typeof body !== 'object' || Array.isArray(body) || body.model !== 'staging-mock' ||
          (body.stream !== undefined && typeof body.stream !== 'boolean')) return json(400, {error: 'Invalid mock request'});
      // Never reflect input, headers or credentials into the response or logs.
      const response = {
        id: 'resp_mock_' + randomUUID(), object: 'response', status: 'completed', model: 'staging-mock',
        output: [{type: 'message', role: 'assistant', content: [{type: 'output_text', text: 'mock ok'}]}],
        usage: {...USAGE}
      };
      if (body.stream !== true) return json(200, response);
      res.writeHead(200, {'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform'});
      res.flushHeaders();
      const events = [
        {type: 'response.output_text.delta', delta: 'mock '},
        {type: 'response.output_text.delta', delta: 'ok'},
        {type: 'response.completed', response}
      ];
      const timer = setInterval(() => {
        if (res.destroyed) { clearInterval(timer); return; }
        const event = events.shift();
        res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
        if (!events.length) { clearInterval(timer); res.end(); }
      }, intervalMs);
      res.once('close', () => clearInterval(timer));
    } catch {
      if (!res.headersSent && !res.destroyed) json(400, {error: 'Invalid mock request'});
      else res.destroy();
    }
  });
  server.requestTimeout = 10000;
  server.headersTimeout = 5000;
  server.maxConnections = 32;
  return server;
}

module.exports = {createMockServer, USAGE};
if (require.main === module) {
  const server = createMockServer();
  server.on('error', () => { console.error('Staging mock failed; details withheld.'); process.exitCode = 1; });
  server.listen(62510, '127.0.0.1');
  const stop = () => {
    server.close();
    server.closeAllConnections();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
