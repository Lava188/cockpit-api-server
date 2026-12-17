import { UnsupportedModelListEncoding, UpstreamConnectionTimeout, type UpstreamPolicy } from './upstream-policy.js';
import { boundedUpstreamJson, UpstreamJsonError } from './upstream-json.js';

export const discoveryLimits = { maxBytes: 2 * 1024 * 1024, maxModels: 500, timeoutMs: 5000 } as const;
const { maxBytes, maxModels } = discoveryLimits;
const modelId = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}(?![\s\S])/;

export type ModelObservation = { outcome: 'SUCCESS'; models: string[] } |
  { outcome: 'UPSTREAM_REJECTED'; models: null; upstreamStatus: number } |
  { outcome: 'INVALID_MODEL_LIST'; models: null; reason: 'size' | 'json' | 'schema' } |
  { outcome: 'TRANSPORT_UNAVAILABLE'; models: null; timedOut?: boolean };

export async function observeModels(policy: UpstreamPolicy, baseUrl: string, credential: string,
  allowMock: boolean, validation = false): Promise<ModelObservation> {
  const signal = AbortSignal.timeout(discoveryLimits.timeoutMs);
  const invalid = (reason: 'size' | 'json' | 'schema') => ({ outcome: 'INVALID_MODEL_LIST', models: null, reason } as const);
  let declaredLength: number | null | undefined;
  let response: Response;
  try {
    const observe = (metadata: { declaredContentLength?: number | null }) => { declaredLength = metadata.declaredContentLength; };
    response = validation ? await policy.fetchValidationModels(baseUrl, credential, signal, allowMock, observe)
      : await policy.fetchSourceModels(baseUrl, credential, signal, allowMock, observe);
  } catch (error) {
    if (error instanceof UnsupportedModelListEncoding) return invalid('schema');
    return { outcome: 'TRANSPORT_UNAVAILABLE', models: null, timedOut: signal.aborted || error instanceof UpstreamConnectionTimeout };
  }
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => {});
    return { outcome: 'UPSTREAM_REJECTED', models: null, upstreamStatus: response.status };
  }
  if ((declaredLength ?? 0) > maxBytes) {
    await response.body?.cancel().catch(() => {});
    return invalid('size');
  }
  try {
    const parsed = await boundedUpstreamJson(response, maxBytes) as {object?: unknown; data?: unknown} | null;
    if (!Array.isArray(parsed?.data) || parsed.data.length > maxModels ||
        (parsed.object !== undefined && parsed.object !== 'list')) return invalid('schema');
    const models = new Set<string>();
    for (const row of parsed.data) {
      // Some relays list a catch-all "*" row. It is not a model a request can name.
      if (row?.id === '*') continue;
      if (typeof row?.id !== 'string' || (row.object !== undefined && row.object !== 'model') ||
          !modelId.test(row.id) || row.id.includes(credential)) return invalid('schema');
      models.add(row.id);
    }
    return { outcome: 'SUCCESS', models: [...models] };
  } catch (error) {
    if (error instanceof UpstreamJsonError) return invalid(error.reason === 'content_type' ? 'schema' : error.reason);
    return { outcome: 'TRANSPORT_UNAVAILABLE', models: null, timedOut: signal.aborted };
  }
}
