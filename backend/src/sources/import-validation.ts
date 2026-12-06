import { HttpException, Logger } from '@nestjs/common';
import { authoritativeJson, outputBoundIssue, safeReportedModel } from '../protocol/responses.js';
import { boundedUpstreamJson } from './upstream-json.js';
import { sourceProbeOutputTokens, type UpstreamPolicy } from './upstream-policy.js';
import { observeModels, type ModelObservation } from './model-observation.js';

export const validationProbeLimits = { timeoutMs: 8000, maxBytes: 64*1024, maxOutputTokens: sourceProbeOutputTokens } as const;
const logger = new Logger('SourceValidation');

const importErrors = {
  source_endpoint_rejected: [400, 'Enter a public HTTPS API Base URL or an approved local fixture URL.'],
  source_connection_failed: [422, 'Could not reach the endpoint securely. Check the Base URL and TLS.'],
  source_credential_rejected: [422, 'The upstream rejected the API key or its permissions.'],
  source_model_access_denied: [422, 'The upstream denied model listing. Check the API key permissions.'],
  source_models_rate_limited: [422, 'The upstream rate-limited model listing. Wait before retrying.'],
  source_models_timeout: [422, 'Model discovery timed out. Check upstream availability and retry.'],
  source_models_too_large: [422, 'The upstream model list exceeds the 2 MiB decoded size limit. Use an endpoint that returns a smaller list.'],
  source_models_malformed_json: [422, 'The upstream returned malformed JSON for model listing. Check the API Base URL or contact the provider.'],
  source_models_unsupported_schema: [422, 'The upstream returned an unsupported model-list response. Check that the API Base URL serves a compatible JSON model list.'],
  source_models_empty: [422, 'The upstream returned an empty model list. Check which models the API key can access.'],
  source_models_failed: [422, 'The upstream refused model listing. Check the API Base URL and upstream availability.'],
  source_validation_model_missing: [422, 'The selected model is no longer reported by the upstream. Discover models again.'],
  source_response_failed: [422, 'The selected model did not return a completed text response through the Responses API.'],
  source_already_imported: [409, 'This API key is already associated with a Source.'],
} as const;

export class SourceImportError extends HttpException {
  readonly publicMessage: string;
  constructor(readonly code: keyof typeof importErrors) {
    const [status,message] = importErrors[code];
    super(message,status);
    this.publicMessage=message;
  }
}

export interface DuplicateSource { id:string; name:string; status:string; canEnable:boolean }
export class DuplicateSourceError extends SourceImportError {
  constructor(readonly source:DuplicateSource) { super('source_already_imported'); }
}

export function sourceDiscoveryError(discovery: ModelObservation): keyof typeof importErrors | undefined {
  switch (discovery.outcome) {
    case 'SUCCESS': return discovery.models.length ? undefined : 'source_models_empty';
    case 'TRANSPORT_UNAVAILABLE': return discovery.timedOut ? 'source_models_timeout' : 'source_connection_failed';
    case 'UPSTREAM_REJECTED':
      switch (discovery.upstreamStatus) {
        case 401: return 'source_credential_rejected';
        case 403: return 'source_model_access_denied';
        case 429: return 'source_models_rate_limited';
        default: return 'source_models_failed';
      }
    case 'INVALID_MODEL_LIST':
      switch (discovery.reason) {
        case 'size': return 'source_models_too_large';
        case 'json': return 'source_models_malformed_json';
        case 'schema': return 'source_models_unsupported_schema';
      }
  }
}

export async function validateSourceCandidate(policy:UpstreamPolicy, endpoint:string, credential:string, allowMock:boolean,
  requested?:string, previous?:string) {
  const discovery=await observeModels(policy,endpoint,credential,allowMock,true);
  if (discovery.outcome === 'UPSTREAM_REJECTED') {
    logger.warn(`Upstream GET /models returned HTTP ${discovery.upstreamStatus}`);
  }
  if (discovery.outcome!=='SUCCESS' || !discovery.models.length)
    throw new SourceImportError(sourceDiscoveryError(discovery) ?? 'source_models_failed');
  if (requested && !discovery.models.includes(requested)) throw new SourceImportError('source_validation_model_missing');
  const testedModel=requested ?? (previous && discovery.models.includes(previous) ? previous : undefined)
    ?? (discovery.models.length===1 ? discovery.models[0] : undefined);
  if (!testedModel) return {status:'MODEL_SELECTION_REQUIRED',models:discovery.models} as const;
  await verifySourceResponse(policy,endpoint,credential,allowMock,testedModel);
  return {status:'VALIDATED',testedModel,models:discovery.models} as const;
}

type TextPart = { type?: unknown; text?: unknown };
type OutputMessage = { type?: unknown; role?: unknown; content?: TextPart[] };

export async function verifySourceResponse(policy: UpstreamPolicy, endpoint: string, credential: string,
  allowMock: boolean, model: string): Promise<void> {
  try {
    const response=await policy.probeSourceResponses(endpoint,credential,AbortSignal.timeout(validationProbeLimits.timeoutMs),allowMock,model);
    if (response.status!==200) {
      await response.body?.cancel().catch(()=>{});
      if (response.status===401 || response.status===403) throw new SourceImportError('source_credential_rejected');
      throw new SourceImportError('source_response_failed');
    }
    const data=await boundedUpstreamJson(response,validationProbeLimits.maxBytes) as {
      id?: unknown; model?: unknown; output?: OutputMessage[]; error?: unknown;
    } | null;
    if (authoritativeJson(data,true).status==='completed' && typeof data?.id==='string' &&
        /^resp_[A-Za-z0-9_-]{1,160}$/.test(data.id) && !data.error &&
        (data.model===undefined || safeReportedModel(data.model,credential)!==null) &&
        !outputBoundIssue(data,sourceProbeOutputTokens) && Array.isArray(data.output) && data.output.some(message=>
          message?.type==='message' && message.role==='assistant' && Array.isArray(message.content) && message.content.some(part=>
            part?.type==='output_text' && typeof part.text==='string' && part.text.trim().length>0))) return;
  } catch (error) {
    if (error instanceof SourceImportError) throw error;
  }
  throw new SourceImportError('source_response_failed');
}
