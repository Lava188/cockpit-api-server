/** Explicit terminal Responses status, plus the documented synchronous legacy response envelope. */
export function authoritativeJson(value:unknown, httpOk:boolean) {
  if(!value || typeof value!=='object' || Array.isArray(value)) return {status:'incomplete',usage:undefined} as const;
  const data=value as Record<string,unknown>;
  if(data.object!==undefined && data.object!=='response') return {status:'incomplete',usage:undefined} as const;
  if(data.status==='completed' || data.status==='failed' || data.status==='incomplete') return {status:data.status,usage:data.usage} as const;
  if(data.status===undefined && httpOk && typeof data.id==='string' && data.id.startsWith('resp_') && Array.isArray(data.output)) {
    return {status:'completed',usage:data.usage} as const;
  }
  return {status:'incomplete',usage:undefined} as const;
}
export function validatedUsage(value:unknown): {inputTokens:string;outputTokens:string}|undefined {
  if(!value || typeof value!=='object' || Array.isArray(value)) return;
  const u=value as Record<string,unknown>;
  const valid=(v:unknown):v is number=>typeof v==='number' && Number.isSafeInteger(v) && v>=0;
  if(!valid(u.input_tokens) || !valid(u.output_tokens)) return;
  if(u.total_tokens!==undefined && (!valid(u.total_tokens) || BigInt(u.total_tokens)!==BigInt(u.input_tokens)+BigInt(u.output_tokens))) return;
  return {inputTokens:String(u.input_tokens),outputTokens:String(u.output_tokens)};
}
export function publicModelMetadata(value:unknown, model:string):unknown {
  if(!value || typeof value!=='object' || Array.isArray(value)) return value;
  const result={...value as Record<string,unknown>};
  if('model' in result) result.model=model;
  if(result.response && typeof result.response==='object' && !Array.isArray(result.response)) {
    const response={...result.response as Record<string,unknown>};
    if('model' in response) response.model=model;
    result.response=response;
  }
  return result;
}

export type ResponseTerminalStatus = 'completed' | 'failed' | 'incomplete';
export type SseTerminalClassification =
  | {kind:'terminal';status:ResponseTerminalStatus;usage:unknown}
  | {kind:'error'} | {kind:'invalid'} | {kind:'other'};
const responseTerminalTypes = new Map<string,ResponseTerminalStatus>([
  ['response.completed','completed'],['response.failed','failed'],['response.incomplete','incomplete'],
]);
const record = (value:unknown):value is Record<string,unknown> => !!value && typeof value==='object' && !Array.isArray(value);
export function safeReportedModel(value:unknown, credential:string):string|null {
  return typeof value==='string' && /^[A-Za-z0-9][A-Za-z0-9._:/+@-]{0,199}$/.test(value) &&
    !value.includes(credential) && !/^(?:gw_|sk-|ghp_|github_pat_|eyJ)/.test(value) ? value : null;
}
export function outputBoundIssue(value:unknown, cap:number):string|null {
  if(!record(value)) return null;
  if(record(value.error) && value.error.param==='max_output_tokens') return 'OUTPUT_CAP_REJECTED';
  if(value.max_output_tokens!=null && value.max_output_tokens!==cap) return 'OUTPUT_CAP_MISMATCH';
  if(record(value.usage) && typeof value.usage.output_tokens==='number' && value.usage.output_tokens>cap) {
    return 'OUTPUT_CAP_EXCEEDED';
  }
  return null;
}
export function safeResponsesError(value: unknown) {
  const error = record(value) ? value : {};
  if (error.code === 'model_not_found') return {code: 'model_not_found', type: 'upstream_error', message: 'Model unavailable from the assigned Source'};
  if (error.code === 'insufficient_quota') return {code: 'insufficient_quota', type: 'insufficient_quota', message: 'Supplier quota exhausted'};
  if (error.code === 'rate_limit_exceeded') return {code: 'rate_limit_exceeded', type: 'rate_limit_error', message: 'Supplier rate limit reached'};
  if (typeof error.param === 'string' && ['max_output_tokens', 'instructions', 'tools', 'tool_choice',
    'parallel_tool_calls', 'reasoning', 'text', 'include', 'store', 'prompt_cache_key', 'client_metadata'].includes(error.param)) {
    return {code: 'unsupported_parameter', type: 'invalid_request_error', message: 'Supplier rejected ' + error.param};
  }
  return {message: 'Upstream request failed', type: 'upstream_error'};
}
/** Strict Responses SSE authority. Optional envelope metadata may be absent, never contradictory.
 * Generic errors are operational failure signals, not authoritative response Usage.
 */
export function classifySseTerminal(value:unknown, eventName?:string):SseTerminalClassification {
  const type=record(value) ? value.type : undefined;
  const jsonStatus=typeof type==='string' ? responseTerminalTypes.get(type) : undefined;
  const headerStatus=eventName ? responseTerminalTypes.get(eventName) : undefined;
  if(jsonStatus || headerStatus) {
    if(!record(value) || (type!==undefined && eventName!==undefined && type!==eventName)) return {kind:'invalid'};
    const status=jsonStatus ?? headerStatus!;
    const response=value.response;
    if(!record(response) || (response.status!==undefined && response.status!==status)
      || (response.object!==undefined && response.object!=='response')) return {kind:'invalid'};
    return {kind:'terminal',status,usage:response.usage};
  }
  return type==='error' || eventName==='error' ? {kind:'error'} : {kind:'other'};
}
