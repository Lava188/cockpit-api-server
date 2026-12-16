import * as http from 'node:http';
import * as https from 'node:https';
import { connect as tcpConnect, isIP } from 'node:net';
import { connect as tlsConnect, type ConnectionOptions, type TLSSocket } from 'node:tls';
import { Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { once } from 'node:events';
import type { Socket } from 'node:net';
import { TransportFailure } from '../contract.js';
import type {
  ProfileTransport, RenderedRequest, TransportFailureKind, TransportResponse, TransportTarget,
} from '../contract.js';
import { canonicalHost, isPublicAddress, resolveAddresses, type AddressResolver } from './destination.js';

const maxRequestBytes = 16 * 1024;
const maxJsonDepth = 32;
const gzipRatio = 100;
const internalFailures = new Set<TransportFailureKind>(['ABORTED', 'TOO_LARGE', 'REDIRECT']);
const forbiddenHeaders = new Set([
  'accept-encoding', 'connection', 'content-length', 'content-type', 'expect', 'host', 'keep-alive',
  'te', 'trailer', 'transfer-encoding', 'upgrade',
]);

export interface SecureTransportOptions {
  resolver?: AddressResolver;
  connect?: (options: ConnectionOptions) => TLSSocket;
  testOnlyLoopbackHttp?: true;
}

function destination(target: TransportTarget, allowLoopback: boolean) {
  if (/[\s\\?#]/.test(target.baseUrl) || !/^https?:\/\/[^/]+/i.test(target.baseUrl)) throw new Error();
  const url = new URL(target.baseUrl);
  if (url.username || url.password || /^https?:\/\/[^/]*@/i.test(target.baseUrl)) throw new Error();
  const host = canonicalHost(url.hostname);
  if (!host || !target.allowedHosts.some(allowed => canonicalHost(allowed) === host)) throw new Error();
  const loopback = allowLoopback && url.protocol === 'http:' && host === '127.0.0.1'
    && /^http:\/\/127\.0\.0\.1:\d+(?:\/|$)/i.test(target.baseUrl) && Boolean(url.port) && url.port !== '0';
  if (!loopback && (url.protocol !== 'https:' || url.port || isIP(host))) throw new Error();
  return { host, prefix: url.pathname.replace(/\/$/, ''), port: loopback ? Number(url.port) : 443, loopback };
}

function render(
  prefix: string, authority: string, request: RenderedRequest, secret: string,
  containsSecret: (value: string) => boolean,
) {
  if ((request.method !== 'GET' && request.method !== 'POST') ||
      !/^\/(?!\/)[!-~]*$/.test(request.path) || /[?#\\]|%(?![0-9a-f]{2})/i.test(request.path) ||
      request.path.split('/').some(part => /^(?:\.|%2e){1,2}$/i.test(part))) throw new Error();
  if (!secret || !/^[!-~]+$/.test(secret)) throw new Error();

  const headers: Record<string, string> = Object.create(null);
  const setHeader = (name: string, value: string) => {
    http.validateHeaderName(name);
    http.validateHeaderValue(name, value);
    const key = name.toLowerCase();
    if (forbiddenHeaders.has(key) || key.startsWith('proxy-') || key in headers) throw new Error();
    headers[key] = value;
  };
  for (const [name, value] of request.headers) {
    if (name.toLowerCase() === 'authorization' || containsSecret(name) || containsSecret(value)) throw new Error();
    setHeader(name, value);
  }
  headers['accept-encoding'] = 'identity, gzip';

  const query = new URLSearchParams(request.query);
  const auth = request.auth;
  const body = request.body;
  let payload: string | undefined;
  let path = prefix + request.path;
  if (containsSecret(authority) || containsSecret(path) || containsSecret(query.toString()) ||
      containsSecret(auth.name)) throw new Error();

  if (auth.kind === 'bearer') setHeader('authorization', 'Bearer ' + secret);
  if (auth.kind === 'header') setHeader(auth.name, secret);
  if (auth.kind === 'query') {
    if (!auth.name || query.has(auth.name)) throw new Error();
    query.set(auth.name, secret);
  }
  if (body?.kind === 'json') {
    const encoded = JSON.stringify(body.value);
    if (encoded === undefined || containsSecret(encoded)) throw new Error();
    payload = encoded;
    if (auth.kind === 'body') {
      const object: unknown = JSON.parse(encoded);
      if (!auth.name || !object || typeof object !== 'object' || Array.isArray(object) ||
          Object.hasOwn(object, auth.name)) throw new Error();
      payload = JSON.stringify({ ...object, [auth.name]: secret });
    }
    headers['content-type'] = 'application/json';
  } else if (body?.kind === 'form') {
    const form = new URLSearchParams(body.fields);
    if (containsSecret(form.toString())) throw new Error();
    if (auth.kind === 'body') {
      if (!auth.name || form.has(auth.name)) throw new Error();
      form.set(auth.name, secret);
    }
    payload = form.toString();
    headers['content-type'] = 'application/x-www-form-urlencoded';
  } else if (auth.kind === 'body') {
    throw new Error();
  }
  if (payload !== undefined) headers['content-length'] = String(Buffer.byteLength(payload));
  if (query.size) path += '?' + query;
  const framingBytes = Buffer.byteLength(request.method + ' ' + path + ' HTTP/1.1\r\nHost: ' +
    authority + '\r\nConnection: close\r\n\r\n');
  const headerBytes = Object.entries(headers).reduce((bytes, [name, value]) => bytes + Buffer.byteLength(name + ': ' + value + '\r\n'), 0);
  if (framingBytes + headerBytes + Buffer.byteLength(payload ?? '') > maxRequestBytes) {
    throw new TransportFailure('TOO_LARGE', false);
  }
  return { path, headers, payload };
}

function secretMatcher(secret: string) {
  const normalizePercent = (value: string) => value.replace(/%[0-9a-f]{2}/gi, match => match.toUpperCase());
  const needles = [...new Set([
    secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret),
    new URLSearchParams([['x', secret]]).toString().slice(2),
  ].map(normalizePercent))];
  return (value: string) => secret.length > 0 && needles.some(needle => normalizePercent(value).includes(needle));
}

function parseBody(bytes: Buffer, status: number, containsSecret: (value: string) => boolean): unknown {
  if (!bytes.length && (status === 204 || status === 304)) return null;
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (containsSecret(text)) throw new Error();
  let depth = 0;
  let quoted = false;
  // Check nesting before parsing so the parser never receives an over-deep object.
  for (let offset = 0; offset < text.length; offset++) {
    const character = text[offset];
    if (character === '"') quoted = !quoted;
    else if (quoted && character === '\\') offset++;
    else if (!quoted) {
      if (character === '[' || character === '{') {
        if (++depth > maxJsonDepth) throw new Error();
      } else if (character === ']' || character === '}') {
        if (--depth < 0) throw new Error();
      }
    }
  }
  const body: unknown = JSON.parse(text);
  const check = (value: unknown): void => {
    if (typeof value === 'string' && containsSecret(value)) throw new Error();
    if (value === null || typeof value !== 'object') return;
    for (const [name, child] of Object.entries(value)) {
      if (containsSecret(name)) throw new Error();
      check(child);
    }
  };
  check(body);
  return body;
}

function retryAfter(value: string | undefined): number | null {
  if (value === undefined) return null;
  const text = value.trim();
  if (/^\d+$/.test(text)) return Math.min(120, Number(text));
  // Date.parse accepts non-date inputs such as negative numbers and comma-separated integers.
  if (!/^[a-z]{3,9},? [\w ,:-]+ (?:GMT|\d{4})$/i.test(text)) return null;
  const date = Date.parse(text);
  return Number.isFinite(date) ? Math.min(120, Math.max(0, Math.ceil((date - Date.now()) / 1000))) : null;
}

async function readResponse(
  response: http.IncomingMessage, limit: number, signal: AbortSignal,
  containsSecret: (value: string) => boolean,
): Promise<TransportResponse> {
  const status = response.statusCode ?? 0;
  if (status >= 300 && status < 400 && status !== 304) throw new TransportFailure('REDIRECT', true);
  const headers: Record<string, string> = Object.create(null);
  for (const [name, value] of Object.entries(response.headers)) {
    if (name === 'set-cookie' || value === undefined) continue;
    const joined = Array.isArray(value) ? value.join(', ') : value;
    if (containsSecret(name) || containsSecret(joined)) throw new Error();
    headers[name] = joined;
  }
  const encoding = (headers['content-encoding'] ?? 'identity').trim().toLowerCase();
  if (encoding !== 'identity' && encoding !== 'gzip') throw new Error();
  if (status === 204 || status === 304) {
    response.resume();
    return { status, headers, body: null, bytes: 0, retryAfterSeconds: retryAfter(headers['retry-after']) };
  }
  // Allow for gzip framing and expansion of incompressible input even for small decoded limits.
  const wireLimit = encoding === 'gzip' ? limit + Math.min(65_536, Math.max(1024, Math.ceil(limit / 16))) : limit;
  const contentLength = headers['content-length'];
  if (contentLength !== undefined && Number(contentLength) > wireLimit) throw new TransportFailure('TOO_LARGE', true);

  const chunks: Buffer[] = [];
  let wireBytes = 0;
  let bytes = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      wireBytes += chunk.length;
      if (wireBytes > wireLimit) return callback(new TransportFailure('TOO_LARGE', true));
      callback(null, chunk);
    },
  });
  const sink = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > limit || (encoding === 'gzip' && bytes > wireBytes * gzipRatio)) {
        return callback(new TransportFailure('TOO_LARGE', true));
      }
      chunks.push(chunk);
      callback();
    },
  });
  // Bound compressed input independently of the decoded byte and expansion limits.
  const stages = encoding === 'gzip' ? [meter, createGunzip()] : [meter];
  await pipeline([response, ...stages, sink], { signal });
  if (encoding === 'gzip' && bytes > wireBytes * gzipRatio) throw new TransportFailure('TOO_LARGE', true);
  return { status, headers, body: parseBody(Buffer.concat(chunks, bytes), status, containsSecret), bytes,
    retryAfterSeconds: retryAfter(headers['retry-after']) };
}

async function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort: () => void = () => {};
  try {
    return await Promise.race([work, new Promise<never>((_resolve, reject) => {
      abort = () => reject(new Error());
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    })]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

export class SecureTransport implements ProfileTransport {
  private readonly resolver: AddressResolver;
  private readonly connect: NonNullable<SecureTransportOptions['connect']>;
  private readonly allowLoopback: boolean;

  constructor(options: SecureTransportOptions = {}) {
    this.allowLoopback = options.testOnlyLoopbackHttp === true;
    if (this.allowLoopback && (process.env.NODE_ENV === 'production' || process.env.PROCUREMENT_ALLOW_TEST_TRANSPORT !== '1')) {
      throw new Error('Supplier test transport is disabled');
    }
    this.resolver = options.resolver ?? resolveAddresses;
    this.connect = options.connect ?? tlsConnect;
  }

  async send(target: TransportTarget, request: RenderedRequest, secret: string, caller: AbortSignal,
    beforeWrite?: () => Promise<void>): Promise<TransportResponse> {
    let stage: TransportFailureKind = 'DESTINATION_REJECTED';
    let sent = false;
    const connectDeadline = new AbortController();
    let connectTimer: NodeJS.Timeout | undefined;
    let signal = caller;
    let agent: http.Agent | undefined;
    let socket: Socket | undefined;
    let gateFailure: TransportFailure | undefined;
    try {
      if (caller.aborted) throw new TransportFailure('ABORTED', false);
      if (![target.connectTimeoutMs, target.totalTimeoutMs, target.maxResponseBytes].every(Number.isSafeInteger) ||
          target.connectTimeoutMs < 1 || target.totalTimeoutMs < 1 || target.maxResponseBytes < 1 ||
          target.connectTimeoutMs > 2_147_483_647 || target.totalTimeoutMs > 2_147_483_647) throw new Error();
      signal = AbortSignal.any([caller, AbortSignal.timeout(target.totalTimeoutMs), connectDeadline.signal]);
      const { host, prefix, port, loopback } = destination(target, this.allowLoopback);
      const containsSecret = secretMatcher(secret);
      stage = 'MALFORMED';
      const { path, headers, payload } = render(prefix, loopback ? host + ':' + port : host, request, secret, containsSecret);
      connectTimer = setTimeout(() => connectDeadline.abort(), target.connectTimeoutMs);
      connectTimer.unref();

      let address = host;
      if (!loopback) {
        stage = 'DNS';
        const addresses = [...await untilAborted(this.resolver(host, signal), signal)];
        if (!addresses.length) throw new Error();
        stage = 'DESTINATION_REJECTED';
        if (addresses.some(candidate => !isPublicAddress(candidate))) throw new Error();
        address = addresses[0];
      }
      if (signal.aborted) throw new Error();
      stage = 'CONNECT';
      const client = loopback ? http : https;
      const connected = loopback ? tcpConnect({ host: address, port }) :
        this.connect({ host: address, port, servername: host, rejectUnauthorized: true });
      socket = connected;
      // Keep socket errors handled while awaiting authorization, before an HTTP request owns the socket.
      connected.on('error', () => {});
      if (!loopback) connected.once('connect', () => { stage = 'TLS'; });
      await once(connected, loopback ? 'connect' : 'secureConnect', { signal });
      clearTimeout(connectTimer);
      stage = 'CONNECT';
      if (signal.aborted || connected.destroyed) throw new Error();
      if (beforeWrite) {
        async function authorize(gate: () => Promise<void>) {
          try { await gate(); }
          catch (cause) {
            const failure = new TransportFailure('ABORTED', false);
            Object.defineProperty(failure, 'cause', { value: cause, configurable: true, writable: true });
            throw failure;
          }
        }
        try { await untilAborted(authorize(beforeWrite), signal); }
        catch (error) {
          if (error instanceof TransportFailure) gateFailure = error;
          throw error;
        }
      }
      if (signal.aborted || connected.destroyed) throw new Error();
      // Hand the already authenticated socket to HTTP without a proxy or a second connection.
      agent = new client.Agent({ keepAlive: false });
      agent.createConnection = () => connected;
      return await new Promise<TransportResponse>((resolve, reject) => {
        const outgoing = client.request({ hostname: host, port, path, method: request.method, headers, agent, signal }, response => {
          sent = true;
          stage = 'MALFORMED';
          readResponse(response, target.maxResponseBytes, signal, containsSecret).then(resolve, reject);
        });
        outgoing.once('error', reject);
        sent = true;
        outgoing.end(payload);
      });
    } catch (error) {
      if (gateFailure) throw gateFailure;
      if (caller.aborted) throw new TransportFailure('ABORTED', sent);
      if (signal.aborted) throw new TransportFailure('TIMEOUT', sent);
      // Only our own sanitized error fields cross this boundary. Never retain causes.
      if (error instanceof TransportFailure && internalFailures.has(error.kind)) {
        throw new TransportFailure(error.kind, sent);
      }
      throw new TransportFailure(stage, sent);
    } finally {
      clearTimeout(connectTimer);
      agent?.destroy();
      socket?.destroy();
    }
  }
}

export const createSecureTransport = (): ProfileTransport => new SecureTransport();
