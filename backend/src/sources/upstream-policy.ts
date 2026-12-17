import { lookup } from 'node:dns/promises';
import { isIP, BlockList } from 'node:net';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { LookupFunction } from 'node:net';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';

interface InternalEndpoint { baseUrl: string; addresses: string[]; }
const blocked = new BlockList();
for (const [address, prefix] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.168.0.0',16],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',4],['240.0.0.0',4]] as const) blocked.addSubnet(address,prefix,'ipv4');
// Only global unicast IPv6 is accepted, with special-use ranges excluded.
const globalV6 = new BlockList(); globalV6.addSubnet('2000::',3,'ipv6');
for (const [address,prefix] of [['2001::',23],['2001:db8::',32],['2002::',16]] as const) blocked.addSubnet(address,prefix,'ipv6');
export function publicAddress(address: string): boolean {
  const family = isIP(address);
  return family === 4 ? !blocked.check(address,'ipv4') : family === 6 && globalV6.check(address,'ipv6') && !blocked.check(address,'ipv6');
}

export interface UpstreamResponseMetadata {
  readonly status: number;
  readonly requestId: string | null;
  readonly declaredContentLength?: number | null;
}

export class UpstreamConnectionTimeout extends Error {}
export class UnsupportedModelListEncoding extends Error {}

function modelListDecoder(encoding: string | undefined) {
  switch (encoding?.trim().toLowerCase()) {
    case undefined: case 'identity': return null;
    case 'gzip': return createGunzip();
    case 'deflate': return createInflate();
    case 'br': return createBrotliDecompress();
    default: throw new UnsupportedModelListEncoding();
  }
}

export class UpstreamPolicy {
  private readonly publicBases: string[];
  private readonly internal: InternalEndpoint[];
  constructor(env: NodeJS.ProcessEnv = process.env) {
    try {
      if (env.SOURCE_PUBLIC_ORIGINS !== undefined) throw new Error();
      if (env.SOURCE_PUBLIC_BASE_URLS === undefined && env.SOURCE_INTERNAL_ENDPOINTS === undefined) throw new Error();
      this.publicBases = JSON.parse(env.SOURCE_PUBLIC_BASE_URLS ?? '[]');
      this.internal = JSON.parse(env.SOURCE_INTERNAL_ENDPOINTS ?? '[]');
      if (!Array.isArray(this.publicBases) || !Array.isArray(this.internal)) throw new Error();
      for (const base of this.publicBases) {
        const url = new URL(base);
        if (url.protocol !== 'https:' || this.normalize(base) !== base) throw new Error();
      }
      for (const entry of this.internal) {
        if (this.normalize(entry.baseUrl) !== entry.baseUrl || !Array.isArray(entry.addresses) || !entry.addresses.length || !entry.addresses.every(a=>typeof a==='string' && isIP(a))) throw new Error();
      }
    } catch { throw new Error('Invalid upstream connection policy'); }
  }
  approvedEndpoints() {
    return [...this.publicBases.map(baseUrl => ({baseUrl, policy:'PUBLIC_HTTPS'})),
      ...this.internal.map(({baseUrl}) => ({baseUrl, policy:'TRUSTED_INTERNAL'}))];
  }
  approvedBaseUrls(): string[] {
    return [...new Set(this.approvedEndpoints().flatMap(({baseUrl}) => {
      try { return [this.approve(baseUrl)]; }
      catch { return []; }
    }))];
  }
  approvedPublicHttps(): string[] {
    return this.publicBases.filter(base=>{
      if (this.internal.some(endpoint=>endpoint.baseUrl===base)) return false;
      try { return this.approve(base)===base; } catch { return false; }
    });
  }
  approvedMockLoopback(): string[] {
    return this.internal.map(endpoint=>endpoint.baseUrl)
      .filter(base=>/^http:\/\/127[.]0[.]0[.]1:\d{1,5}\/[A-Za-z0-9/_-]+$/.test(base));
  }
  normalize(raw: string): string {
    try {
      const url = new URL(raw);
      if (!['https:','http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || /%|\\/.test(url.pathname)) throw new Error();
      return url.href.replace(/\/+$/,'');
    } catch { throw new Error('Unsafe source URL'); }
  }
  approve(raw: string): string {
    const base = this.normalize(raw);
    const url = new URL(base);
    if (this.internal.some(e=>e.baseUrl === base)) return base;
    if (url.protocol !== 'https:' || !this.publicBases.includes(base)) throw new Error('Source origin is not approved');
    const host = url.hostname.replace(/^\[|\]$/g,'');
    if (isIP(host) && !publicAddress(host)) throw new Error('Unsafe upstream destination');
    return base;
  }
  validationBase(raw: string, allowMock: boolean): string {
    if (/[?#\\\p{Cc}]/u.test(raw) || /^https?:\/\/[^/]*@/i.test(raw)) throw new Error('Unsafe source URL');
    const base = this.normalize(raw);
    if (allowMock && this.approvedMockLoopback().includes(base)) return base;
    const url = new URL(base);
    const host = url.hostname.replace(/^\[|\]$/g,'');
    if (url.protocol !== 'https:' || this.internal.some(entry => entry.baseUrl === base) ||
        (isIP(host) && !publicAddress(host))) throw new Error('Unsafe upstream destination');
    return base;
  }
  async destination(base: string, signal?: AbortSignal, publicValidation = false): Promise<{address: string; family: number}> {
    if (publicValidation) this.validationBase(base, false);
    else this.approve(base);
    const host = new URL(base).hostname.replace(/^\[|\]$/g,'');
    signal?.throwIfAborted();
    const resolution = isIP(host) ? Promise.resolve([{address:host,family:isIP(host)}]) : lookup(host,{all:true});
    const addresses = await new Promise<{address:string; family:number}[]>((resolve,reject) => {
      const aborted = () => reject(new Error('Upstream resolution cancelled'));
      signal?.addEventListener('abort', aborted, {once:true});
      resolution.then(resolve,reject).finally(() => signal?.removeEventListener('abort',aborted));
      if (signal?.aborted) aborted();
    });
    signal?.throwIfAborted();
    const internal = this.internal.find(e=>e.baseUrl === base);
    if (!addresses.length || !addresses.every(a=>internal ? internal.addresses.includes(a.address) : publicAddress(a.address))) throw new Error('Unsafe upstream destination');
    return addresses[0];
  }
  async request(base: string, credential: string, signal: AbortSignal, body: object, executionDeadline?: number,
    observe?: (metadata: UpstreamResponseMetadata) => void,
    openaiScope?: Readonly<{project: string; organization: string}>, onFlushed?: () => void, connectTimeoutMs?: number): Promise<Response> {
    if (openaiScope && (base !== 'https://api.openai.com/v1' ||
        !/^proj_[A-Za-z0-9_-]{1,96}$/.test(openaiScope.project) ||
        !/^org[-_][A-Za-z0-9_-]{1,96}$/.test(openaiScope.organization))) {
      throw new Error('Invalid application API scope');
    }
    return this.send(base, credential, signal, 'responses', body, executionDeadline, observe, openaiScope, onFlushed, connectTimeoutMs);
  }
  async discoverModels(base: string, credential: string, signal: AbortSignal,
    observe: (metadata: UpstreamResponseMetadata) => void, onFlushed?: () => void, connectTimeoutMs?: number): Promise<Response> {
    if (new URL(this.approve(base)).protocol !== 'https:') throw new Error('Model discovery requires HTTPS');
    return this.send(base, credential, signal, 'models', undefined, undefined, observe, undefined, onFlushed);
  }
  fetchSourceModels(base: string, credential: string, signal: AbortSignal, allowMock: boolean,
    observe: (metadata: UpstreamResponseMetadata) => void): Promise<Response> {
    const approved = this.approvedPublicHttps().includes(base) ||
      (allowMock && this.approvedMockLoopback().includes(base));
    if (!approved) throw new Error('Model discovery endpoint is not approved');
    return this.send(base, credential, signal, 'models', undefined, undefined, observe, undefined, undefined, 2000, false, true);
  }
  fetchValidationModels(base: string, credential: string, signal: AbortSignal, allowMock: boolean,
    observe: (metadata: UpstreamResponseMetadata) => void): Promise<Response> {
    const normalized = this.validationBase(base, allowMock);
    return this.send(normalized, credential, signal, 'models', undefined, undefined, observe, undefined, undefined, 2000,
      !this.approvedMockLoopback().includes(normalized), true);
  }
  probeSourceResponses(base: string, credential: string, signal: AbortSignal, allowMock: boolean, model: string): Promise<Response> {
    const normalized = this.validationBase(base, allowMock);
    return this.send(normalized, credential, signal, 'responses', {
      model, input:'Reply with OK.', max_output_tokens:sourceProbeOutputTokens, stream:false, store:false,
    }, undefined, undefined, undefined, undefined, 2000, !this.approvedMockLoopback().includes(normalized));
  }
  probeSourceToolCall(base: string, credential: string, signal: AbortSignal, allowMock: boolean, model: string): Promise<Response> {
    const normalized = this.validationBase(base, allowMock);
    return this.send(normalized, credential, signal, 'responses', {
      model, input:'Call the ping tool once.', max_output_tokens:256, stream:true, store:false,
      tools:[{type:'function',name:'ping',description:'Health check.',parameters:{type:'object',properties:{},additionalProperties:false}}],
    }, undefined, undefined, undefined, undefined, 2000, !this.approvedMockLoopback().includes(normalized));
  }
  private async send(base: string, credential: string, signal: AbortSignal, route: 'models' | 'responses',
    body?: object, executionDeadline?: number, observe?: (metadata: UpstreamResponseMetadata) => void,
    openaiScope?: Readonly<{project: string; organization: string}>, onFlushed?: () => void, connectTimeoutMs?: number,
    publicValidation = false, decodeModelList = false): Promise<Response> {
    const connecting=new AbortController();
    const connectTimer=connectTimeoutMs===undefined ? undefined
      : setTimeout(()=>connecting.abort(new UpstreamConnectionTimeout()),connectTimeoutMs);
    const networkSignal=connectTimer ? AbortSignal.any([signal,connecting.signal]) : signal;
    try {
      const destination = await this.destination(base, networkSignal, publicValidation);
      signal.throwIfAborted();
      if(executionDeadline!==undefined && Date.now()>=executionDeadline) throw new Error('Upstream execution deadline expired');
      const url = new URL(`${base}/${route}`);
      return await new Promise<Response>((resolve,reject)=>{
        const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
          method:route === 'models' ? 'GET' : 'POST', signal:networkSignal, agent:false, rejectUnauthorized:true,
          family:destination.family, ...{autoSelectFamily:false},
          lookup: ((_host, options, callback) => {
            if (options.all) callback(null,[destination]);
            else callback(null,destination.address,destination.family);
          }) as LookupFunction,
          headers:{Authorization:`Bearer ${credential}`,
            ...(route === 'models' ? {Accept:'application/json'} :
              {'Content-Type':'application/json',Accept:'application/json, text/event-stream'}),
            ...(decodeModelList && {'Accept-Encoding':'gzip, deflate, br'}),
            ...(openaiScope && {'OpenAI-Project':openaiScope.project,'OpenAI-Organization':openaiScope.organization})},
        }, response=>{
          const status = response.statusCode ?? 502;
          if (status < 200 || status > 599) {
            response.destroy(); reject(new Error('Invalid upstream HTTP status')); return;
          }
          if (observe) {
            // Bound this observation to this request's response callback.
            const ids = response.headersDistinct['x-request-id'];
            const requestId = ids?.length === 1 && ids[0].length <= 100 &&
              /^req_[A-Za-z0-9_-]{1,96}$/.test(ids[0]) && !ids[0].includes(credential) ? ids[0] : null;
            const encoding = response.headers['content-encoding']?.trim().toLowerCase();
            const length = decodeModelList && encoding && encoding !== 'identity' ? undefined : response.headers['content-length'];
            const declaredContentLength = length && /^\d+$/.test(length) && Number.isSafeInteger(Number(length))
              ? Number(length) : null;
            try { observe({ status, requestId, ...(route === 'models' && { declaredContentLength }) }); }
            catch { response.destroy(); reject(new Error('Upstream metadata observer failed')); return; }
          }
          if (status >= 300 && status < 400) { response.destroy(); reject(new Error('Upstream redirect rejected')); return; }
          const headers = new Headers();
          if (response.headers['content-type']) headers.set('content-type',response.headers['content-type']);
          const retryAfter=response.headers['retry-after'];
          if (typeof retryAfter==='string' && /^\d{1,8}$/.test(retryAfter)) headers.set('retry-after',retryAfter);
          let stream: Readable = response;
          if (decodeModelList && status === 200) {
            try {
              const decoder = modelListDecoder(response.headers['content-encoding']);
              if (decoder) {
                void pipeline(response, decoder, {signal}).catch(() => { /* The reader sees the stream failure. */ });
                stream = decoder;
              }
            } catch (error) {
              response.destroy(); reject(error); return;
            }
          }
          const bodyStream = [204,205,304].includes(status) ? null : Readable.toWeb(stream, decodeModelList ? {
            strategy: { highWaterMark: stream.readableHighWaterMark, size: (chunk: Uint8Array) => chunk.byteLength },
          } : undefined) as ReadableStream<Uint8Array>;
          resolve(new Response(bodyStream,{status,headers}));
        });
        if (connectTimer) request.once('socket',socket=>{
          socket.once(url.protocol==='https:' ? 'secureConnect' : 'connect',()=>clearTimeout(connectTimer));
        });
        request.on('error',reject);
        if (onFlushed) request.once('finish', onFlushed);
        request.end(JSON.stringify(body));
      });
    } catch (error) {
      if (connecting.signal.aborted) throw connecting.signal.reason;
      throw error;
    } finally {
      clearTimeout(connectTimer);
    }
  }
}

export const sourceProbeOutputTokens = 32;
