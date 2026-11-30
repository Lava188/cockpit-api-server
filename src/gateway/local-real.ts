// Isolated B.4 adapter. Never imported by AppModule, GatewayModule or ProviderModule.
import { readFile } from 'node:fs/promises';
import { SourceCredentials } from '../sources/credentials.js';
import { UpstreamPolicy } from '../sources/upstream-policy.js';
import { ProviderService, type TransportSource } from '../provider/provider.module.js';
import { readJson } from '../provider/sanitize.js';
import { SseObserver } from './sse.js';

export const localRealEndpoint = 'http://127.0.0.1:11434/v1';
export const localRealVersion = '0.24.0';
export const localRealDigest = '8f68893c685c3ddff2aa3fffce2aa60a30bb2da65ca488b61fff134a4d1730e7';
export const localRealModels = Object.freeze({ public: 'shop-tns-local-qwen3', upstream: 'qwen3:1.7b-q4_K_M' });
export const localRealAdapter = Object.freeze({ id: 'ollama-local-responses', version: '1' });
export const localRealPurpose = 'shop-tns-b4-local-real-v1';
export interface LocalRealProfile {
  mode: 'LOCAL_REAL'; runtimeVersion: string; modelDigest: string; purpose: string;
}
export const localRealProfile: Readonly<LocalRealProfile> = Object.freeze({ mode: 'LOCAL_REAL',
  runtimeVersion: localRealVersion, modelDigest: localRealDigest, purpose: localRealPurpose });
export function localRealBody(stream: boolean, upstream = false) {
  return { model: upstream ? localRealModels.upstream : localRealModels.public,
    input: 'Reply with exactly: SHOP_TNS_TEST_OK', stream, max_output_tokens: 32, store: false,
    reasoning: { effort: 'none' } };
}

// These are GET-only probes, repeated immediately before each inference handoff.
export async function inspectLocalRuntime(signal: AbortSignal) {
  if (process.platform !== 'linux') throw new Error('LOCAL_REAL_LINUX_REQUIRED');
  const memory = await readFile('/proc/meminfo', 'utf8');
  const pressure = await readFile('/proc/pressure/memory', 'utf8');
  const availableKiB = Number(memory.match(/MemAvailable:\s+(\d+)/)?.[1]);
  const fullPressure = Number(pressure.match(/full avg10=([\d.]+)/)?.[1]);
  if (!Number.isFinite(availableKiB) || availableKiB < 2 * 1024 * 1024 ||
      !Number.isFinite(fullPressure) || fullPressure > 1) throw new Error('LOCAL_REAL_MEMORY_PRESSURE');
  const get = async (path: string) => {
    const response = await fetch('http://127.0.0.1:11434/api/' + path,
      { redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) });
    if (!response.ok) throw new Error('LOCAL_REAL_PROBE_FAILED');
    return await readJson(response, signal) as any;
  };
  const version = await get('version'), tags = await get('tags'), ps = await get('ps');
  const installed = tags?.models?.filter((m: Record<string, unknown>) => m.name === localRealModels.upstream);
  if (version?.version !== localRealVersion || installed?.length !== 1 || installed[0].digest !== localRealDigest ||
      installed[0].details?.quantization_level !== 'Q4_K_M' || !Array.isArray(ps?.models) || ps.models.length > 1 ||
      ps.models.some((m: Record<string, unknown>) => m.name !== localRealModels.upstream ||
        m.digest !== localRealDigest || m.context_length !== 2048 || m.size_vram !== 0)) {
    throw new Error('LOCAL_REAL_RUNTIME_IDENTITY_MISMATCH');
  }
  return { version: localRealVersion, modelDigest: localRealDigest, availableKiB, fullPressure };
}

export function validateLocalTerminal(value: any, model = localRealModels.upstream) {
  const text = Array.isArray(value?.output) ? value.output.filter((o: any) => o?.type === 'message')
    .flatMap((o: any) => Array.isArray(o.content) ? o.content : []).filter((c: any) => c?.type === 'output_text')
    .map((c: any) => c.text).join('') : '';
  if (value?.object !== 'response' || typeof value.id !== 'string' || !/^resp_[A-Za-z0-9_-]+$/.test(value.id) ||
      value.model !== model || value.status !== 'completed' || text.trim() !== 'SHOP_TNS_TEST_OK' ||
      (Number.isSafeInteger(value.usage?.output_tokens) && value.usage.output_tokens > 32)) {
    throw new Error('LOCAL_REAL_WORKLOAD_FAILED');
  }
  return text;
}

export function createLocalRealAdapter(base: string, credentials: SourceCredentials, profile: LocalRealProfile) {
  if (base !== localRealEndpoint || Object.keys(profile).length !== 4 ||
      Object.entries(localRealProfile).some(([k, v]) => profile[k as keyof LocalRealProfile] !== v)) {
    throw new Error('LOCAL_REAL_BINDING_REJECTED');
  }
  const policy = new UpstreamPolicy({ SOURCE_INTERNAL_ENDPOINTS: JSON.stringify([
    { baseUrl: localRealEndpoint, addresses: ['127.0.0.1'] },
  ]) });
  const provider = new ProviderService(credentials, policy);
  let posts = 0;
  return {
    credential: (source: TransportSource) => provider.credential(source),
    async request(source: TransportSource, credential: string, signal: AbortSignal, body: object, deadline?: number) {
      const candidate = body as Record<string, unknown>;
      const canonical = (v: any): any => v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])])) : v;
      if (source.base_url !== base || typeof candidate.stream !== 'boolean' ||
          JSON.stringify(canonical(body)) !== JSON.stringify(canonical(localRealBody(candidate.stream, true))) ||
          posts >= 2 || posts !== Number(candidate.stream) || !deadline || deadline <= Date.now() || deadline > Date.now() + 30000) {
        throw new Error('LOCAL_REAL_PAYLOAD_REJECTED');
      }
      await inspectLocalRuntime(signal);
      signal.throwIfAborted();
      // Count at handoff, including uncertain sends. Never retry or fall back.
      posts++;
      const response = await provider.request(source, credential, signal, body, deadline);
      if (!response.ok) return response;
      if (!candidate.stream) {
        if (!response.headers.get('content-type')?.startsWith('application/json')) throw new Error('LOCAL_REAL_MIME');
        const data = await readJson(response, signal);
        validateLocalTerminal(data);
        return new Response(JSON.stringify(data), { status: response.status, headers: response.headers });
      }
      if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) throw new Error('LOCAL_REAL_MIME');
      const reader = response.body.getReader(), observer = new SseObserver('', undefined, true);
      let text = '', terminal = false;
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            signal.throwIfAborted();
            const chunk = await reader.read();
            if (chunk.done) {
              if (!observer.finish() || !terminal) throw new Error('LOCAL_REAL_INCOMPLETE_STREAM');
              controller.close(); return;
            }
            for (const frame of observer.push(chunk.value)) {
              const data = frame.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n');
              if (!data) continue;
              const event = JSON.parse(data);
              if (terminal) throw new Error('LOCAL_REAL_EVENT_AFTER_TERMINAL');
              if (event.type === 'response.output_text.delta') {
                if (typeof event.delta !== 'string') throw new Error('LOCAL_REAL_INVALID_DELTA');
                text += event.delta;
                if (text.length > 128) throw new Error('LOCAL_REAL_TEXT_LIMIT');
              }
              if (['response.completed', 'response.failed', 'response.incomplete', 'error'].includes(event.type)) {
                if (text.trim() !== 'SHOP_TNS_TEST_OK') throw new Error('LOCAL_REAL_WORKLOAD_FAILED');
                validateLocalTerminal(event.response);
                terminal = true;
              }
            }
            controller.enqueue(chunk.value);
          } catch (error) { await reader.cancel().catch(() => {}); controller.error(error); }
        },
        cancel: reason => reader.cancel(reason),
      });
      return new Response(stream, { status: response.status, headers: response.headers });
    },
  };
}
