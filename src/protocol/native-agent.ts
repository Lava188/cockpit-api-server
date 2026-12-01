import { BadRequestException } from '@nestjs/common';

export const nativeAgentLimits = Object.freeze({
  maxPosts: 16, maxDiscoveryGets: 0, requestBytes: 256 * 1024, responseBytes: 2 * 1024 * 1024,
  outputCap: 4096, requestTimeoutMs: 120000, maxDurationMs: 900000, concurrency: 1,
});
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const only = (value: Record<string, unknown>, fields: string[]) => Object.keys(value).every(key => fields.includes(key));
const optionalString = (value: unknown) => value == null || typeof value === 'string';
const textParts = (value: unknown, types: string[]) => Array.isArray(value) && value.every(part =>
  object(part) && only(part, ['type', 'text', 'annotations', 'logprobs']) && types.includes(part.type as string) &&
  typeof part.text === 'string' && (part.annotations === undefined || Array.isArray(part.annotations)) &&
  (part.logprobs === undefined || Array.isArray(part.logprobs)));
const toolIdentifier = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);
const optionalToolIdentifier = (value: unknown) => value == null || toolIdentifier(value);
const callIdentifier = (value: unknown) => typeof value === 'string' && /^[\x21-\x7e]{1,128}$/.test(value);
const schemaTypes = ['array', 'boolean', 'integer', 'null', 'number', 'object', 'string'];
const uniqueStrings = (value: unknown): value is string[] => Array.isArray(value) &&
  value.every(entry => typeof entry === 'string') && new Set(value).size === value.length;

// Check schema structure without resolving references or evaluating patterns.
function validSchema(value: unknown): boolean {
  if (typeof value === 'boolean') return true;
  if (!object(value)) return false;
  const { type, required, enum: choices, items } = value;
  if (type !== undefined && !(typeof type === 'string' ? schemaTypes.includes(type)
    : uniqueStrings(type) && type.length > 0 && type.every(entry => schemaTypes.includes(entry)))) return false;
  if ((required !== undefined && !uniqueStrings(required)) ||
      (choices !== undefined && (!Array.isArray(choices) || !choices.length)) ||
      (items !== undefined && !(Array.isArray(items) ? items.every(validSchema) : validSchema(items)))) return false;
  if (['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas'].some(key =>
    value[key] !== undefined && (!object(value[key]) || !Object.values(value[key]).every(validSchema)))) return false;
  if (['allOf', 'anyOf', 'oneOf', 'prefixItems'].some(key => {
    const schemas = value[key];
    return schemas !== undefined && (!Array.isArray(schemas) || !schemas.length || !schemas.every(validSchema));
  })) return false;
  if (['additionalProperties', 'additionalItems', 'contains', 'propertyNames', 'not', 'if', 'then', 'else',
    'unevaluatedProperties', 'unevaluatedItems'].some(key => value[key] !== undefined && !validSchema(value[key]))) return false;
  if (['description', 'title', '$schema', '$id', '$ref', '$anchor', '$dynamicRef', '$dynamicAnchor', 'format', 'pattern']
    .some(key => value[key] !== undefined && typeof value[key] !== 'string')) return false;
  return ['minItems', 'maxItems', 'minLength', 'maxLength', 'minProperties', 'maxProperties', 'minContains', 'maxContains']
    .every(key => value[key] === undefined || (Number.isSafeInteger(value[key]) && Number(value[key]) >= 0));
}

function boundedJson(value: unknown, depth = 0): boolean {
  if (depth > 64) return false;
  if (Array.isArray(value)) return value.every(entry => boundedJson(entry, depth + 1));
  if (object(value)) return Object.values(value).every(entry => boundedJson(entry, depth + 1));
  return typeof value !== 'number' || Number.isFinite(value);
}

function validateTool(tool: unknown, path: string, nested = false): void {
  const type = object(tool) && (tool.type === 'function' || tool.type === 'namespace') ? tool.type : undefined;
  const reject = (field: string, reason: string): never => {
    const param = field ? path + '.' + field : path;
    throw new NativeAgentCompatibilityError(param + ': ' + reason, param, type);
  };
  if (!object(tool)) return reject('', 'expected a tool object');
  if (!type || (nested && type !== 'function')) return reject('type', 'unsupported tool type for this session');
  if (!toolIdentifier(tool.name)) reject('name', 'expected 1ÃƒÂ¢Ã¢â€šÂ¬Ã¢â‚¬Å“64 letters, digits, underscores or hyphens');
  if (!optionalString(tool.description)) reject('description', 'expected a string');
  if (type === 'namespace') {
    if (!only(tool, ['type', 'name', 'description', 'tools'])) reject('', 'unsupported namespace field');
    if (typeof tool.description !== 'string') reject('description', 'expected a namespace description');
    if (!Array.isArray(tool.tools) || !tool.tools.length) return reject('tools', 'expected nonempty local function tools');
    tool.tools.forEach((member, index) => validateTool(member, path + '.tools[' + index + ']', true));
    return;
  }
  if (!only(tool, ['type', 'name', 'description', 'strict', 'parameters'])) reject('', 'unsupported function tool field');
  if (tool.strict !== undefined && typeof tool.strict !== 'boolean') reject('strict', 'expected a boolean');
  if (!object(tool.parameters) || (tool.parameters.type !== undefined && tool.parameters.type !== 'object') ||
      !validSchema(tool.parameters)) reject('parameters', 'expected a structurally valid JSON Schema for an object');
}
function validInput(item: unknown, operational: boolean) {
  if (!object(item) || !optionalString(item.id) || !optionalString(item.status)) return false;
  switch (operational && item.type===undefined ? 'message' : item.type) {
    case 'message':
      return only(item, ['type', 'id', 'status', 'role', 'content', 'phase']) &&
        ['user', 'developer', 'system', 'assistant'].includes(item.role as string) && optionalString(item.phase) &&
        (operational && typeof item.content==='string' || textParts(item.content, ['input_text', 'output_text']));
    case 'function_call':
      return only(item, ['type', 'id', 'status', 'call_id', 'name', 'namespace', 'arguments', 'encrypted_content']) &&
        callIdentifier(item.call_id) && toolIdentifier(item.name) && optionalToolIdentifier(item.namespace) &&
        optionalString(item.encrypted_content) && typeof item.arguments === 'string';
    case 'function_call_output':
      return only(item, ['type', 'id', 'status', 'call_id', 'name', 'namespace', 'output']) &&
        callIdentifier(item.call_id) && optionalToolIdentifier(item.name) && optionalToolIdentifier(item.namespace) &&
        (typeof item.output === 'string' || textParts(item.output, ['input_text']));
    case 'reasoning':
      return only(item, ['type', 'id', 'status', 'summary', 'content', 'encrypted_content']) &&
        textParts(item.summary, ['summary_text']) && optionalString(item.encrypted_content) &&
        (item.content == null || textParts(item.content, ['reasoning_text']));
    default:
      return false;
  }
}

export class NativeAgentCompatibilityError extends BadRequestException {
  constructor(readonly detail: string, readonly param?: string, readonly toolType?: 'function' | 'namespace') { super(detail); }
}

export class NativeAgentLimitError extends Error {
  constructor(readonly status: 400 | 403 | 413, message: string, readonly param?: string) { super(message); }
}

function validateResponses(value: Record<string, unknown>, model: string, operational: boolean) {
  if (!boundedJson(value)) throw new NativeAgentCompatibilityError('Native Agent JSON exceeds supported depth or numeric range');
  if (Object.hasOwn(value, 'previous_response_id') || Object.hasOwn(value, 'conversation') || (value.store !== false && !(operational && value.store === undefined))) {
    throw new NativeAgentCompatibilityError('Native Agent requires client-managed history and store=false');
  }
  if (!only(value, ['model', 'input', 'instructions', 'tools', 'tool_choice', 'parallel_tool_calls', 'reasoning',
    'text', 'include', 'stream', 'store', 'prompt_cache_key', 'client_metadata', 'max_output_tokens'])) {
    throw new NativeAgentCompatibilityError('Unsupported Native Agent Responses field');
  }
  const cap = value.max_output_tokens === undefined && !operational ? nativeAgentLimits.outputCap : value.max_output_tokens;
  if ((operational && Object.hasOwn(value,'max_output_tokens') || cap !== undefined) &&
      (!Number.isSafeInteger(cap) || Number(cap) < 1 || (!operational && Number(cap) > nativeAgentLimits.outputCap))) {
    if (operational) throw new NativeAgentCompatibilityError('max_output_tokens must be a positive integer','max_output_tokens');
    throw new NativeAgentLimitError(400, 'max_output_tokens must be an integer from 1 to 4096', 'max_output_tokens');
  }
  if (!(operational && typeof value.input === 'string')) {
    if (!Array.isArray(value.input) || !value.input.length) {
      throw new NativeAgentCompatibilityError('Expected nonempty Responses input', 'input');
    }
    const invalidItem = value.input.findIndex(item => !validInput(item,operational));
    if (invalidItem !== -1) {
      const param = 'input[' + invalidItem + ']';
      throw new NativeAgentCompatibilityError(param + ': unsupported history item structure', param);
    }
  }
  if (value.model !== model || (operational ? value.stream !== undefined && typeof value.stream !== 'boolean' : value.stream !== true) ||
    !optionalString(value.instructions) || !optionalString(value.prompt_cache_key) ||
    (value.tool_choice !== undefined && value.tool_choice !== 'auto') ||
    (value.parallel_tool_calls !== undefined && typeof value.parallel_tool_calls !== 'boolean')) {
    throw new NativeAgentCompatibilityError('Unsupported Native Agent model or streaming options');
  }
  if (value.tools !== undefined) {
    if (!Array.isArray(value.tools)) throw new NativeAgentCompatibilityError('Expected a tools array', 'tools');
    value.tools.forEach((tool, index) => validateTool(tool, 'tools[' + index + ']'));
  }
  if (value.text !== undefined && (!object(value.text) || !only(value.text, ['verbosity', 'format']) ||
    !optionalString(value.text.verbosity))) {
    throw new NativeAgentCompatibilityError('Unsupported Native Agent text options', 'text');
  }
  const format = (value.text as Record<string, unknown> | undefined)?.format;
  if (format !== undefined && (!object(format) || format.type !== 'text' || !only(format, ['type']))) {
    throw new NativeAgentCompatibilityError(operational ? 'Only plain text output is supported' :
      'Native Agent session supports plain text output format', 'text.format');
  }
  if ((value.reasoning !== undefined && (!object(value.reasoning) || !only(value.reasoning, ['effort', 'summary']) ||
    !optionalString(value.reasoning.effort) || !optionalString(value.reasoning.summary))) ||
    (value.include !== undefined && (!Array.isArray(value.include) ||
      value.include.some(entry => entry !== 'reasoning.encrypted_content'))) ||
    (value.client_metadata !== undefined && (!object(value.client_metadata) || !only(value.client_metadata,
      ['root_turn_id', 'x-codex-window-id', 'session_id', 'thread_id', 'x-codex-installation-id', 'x-codex-turn-metadata', 'turn_id']) ||
      Object.values(value.client_metadata).some(entry => typeof entry !== 'string' || entry.length > 8192)))) {
    throw new NativeAgentCompatibilityError('Unsupported Native Agent reasoning or client metadata');
  }
  return cap;
}

export function nativeAgentBody(value: Record<string, unknown>, model: string) {
  const cap=validateResponses(value,model,false);
  return { ...value, stream:true as const, max_output_tokens:Number(cap) };
}

export function operationalResponsesBody(value: Record<string, unknown>) {
  if (typeof value.model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(value.model)) {
    throw new NativeAgentCompatibilityError('Invalid model identifier','model');
  }
  validateResponses(value,value.model,true);
  return {...value,store:false};
}
