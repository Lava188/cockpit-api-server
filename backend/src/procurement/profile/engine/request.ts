import type { OperationName, RenderedRequest } from '../contract.js';
import { inputTypes, own, record, skuPartPattern, type Binding, type Endpoint, type OperationInputs, type ProfileDocument } from './language.js';
import { encodeMinor } from './money.js';
import { capabilitiesOf, type CompiledProfile } from './validate.js';

export function selectEndpoint(profile: CompiledProfile, operation: OperationName, inputs: OperationInputs): Endpoint {
  capabilitiesOf(profile);
  const lookup = profile.operations.lookup;
  const endpoint = operation === 'lookup'
    ? lookup?.[inputs.orderId !== undefined ? 'ORDER_ID' : 'REFERENCE']
    : own(profile.operations, operation) as Endpoint | undefined;
  if (!endpoint) throw new Error('Thao tác chưa được cấu hình.');
  return endpoint;
}

export function validateInputs(endpoint: Endpoint, inputs: OperationInputs) {
  if (!record(inputs)) throw new Error('Đầu vào không hợp lệ.');
  for (const [key, value] of Object.entries(inputs)) {
    if (!Object.hasOwn(endpoint.inputs, key)) throw new Error('Đầu vào chưa được khai báo.');
    const kind = own(inputTypes, key);
    const valid = kind === 'text' ? typeof value === 'string' && value.length > 0 && value.length <= 4096
      : kind === 'quantity' ? Number.isSafeInteger(value) && (value as number) > 0
        : kind === 'boolean' ? typeof value === 'boolean' : typeof value === 'bigint' && value >= 0n;
    if (!valid) throw new Error('Giá trị đầu vào không hợp lệ.');
  }
  for (const [key, mode] of Object.entries(endpoint.inputs)) {
    if (mode === 'required' && own(inputs, key) === undefined) throw new Error('Thiếu đầu vào bắt buộc.');
  }
}

function pathSegment(value: unknown) {
  if (typeof value !== 'string' || value === '.' || value === '..' || /[%/\\\x00-\x1f\x7f]/u.test(value)) {
    throw new Error('Tham số đường dẫn không hợp lệ.');
  }
  return encodeURIComponent(value).replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase());
}

export function quantityCap(profile: ProfileDocument, sku: string): number {
  const cap = profile.quantityCap;
  return cap?.products.includes(sku.split(':', 1)[0]) ? cap.maxQuantity : Number.MAX_SAFE_INTEGER;
}

export function renderRequest(profile: CompiledProfile, operation: OperationName, inputs: OperationInputs): RenderedRequest {
  const endpoint = selectEndpoint(profile, operation, inputs);
  if (operation === 'create' && !capabilitiesOf(profile).create) throw new Error('Cấu hình chưa đủ điều kiện tạo đơn.');
  if (operation !== 'create' && endpoint.request.method !== 'GET') throw new Error('READ_METHOD_NOT_GET');
  validateInputs(endpoint, inputs);
  if (operation === 'create' && inputs.sku !== undefined && inputs.quantity! > quantityCap(profile, inputs.sku)) {
    throw new Error('QUANTITY_LIMIT');
  }
  const request = endpoint.request;
  const sku = request.skuSplit ? inputs.sku?.split(':') : undefined;
  if (sku && (sku.length > 2 || !sku.every(part => skuPartPattern.test(part)))) throw new Error('Mã hàng không hợp lệ.');

  function values(fields: Record<string, Binding> = {}): Array<[string, string | number | boolean | null]> {
    return Object.entries(fields).flatMap(([key, binding]) => {
      const value = binding !== null && typeof binding === 'object'
        ? 'skuPart' in binding ? sku?.[binding.skuPart === 'product' ? 0 : 1] : inputs[binding.input]
        : binding;
      if (value === undefined) return [];
      return [[key, typeof value === 'bigint' ? encodeMinor(value, profile.money) : value]];
    });
  }
  const pairs = (fields?: Record<string, Binding>): Array<[string, string]> =>
    values(fields).map(([key, value]) => [key, String(value)]);
  const headers = pairs(request.headers);
  if (headers.some(([, value]) => !/^[\x20-\x7E]+$/.test(value))) throw new Error('Giá trị tiêu đề không hợp lệ.');
  const path = request.path.replace(/\{([^{}]+)\}/g, (_, key) => pathSegment(own(inputs, key)));
  const body = request.body?.kind === 'json' ? { kind: 'json' as const, value: Object.fromEntries(values(request.body.fields)) }
    : request.body ? { kind: 'form' as const, fields: pairs(request.body.fields) } : null;
  const query = pairs(request.query);
  if (Buffer.byteLength(JSON.stringify([path, query, headers, body])) > 65536) throw new Error('Yêu cầu vượt quá giới hạn.');
  return { operation, method: request.method, path, query, headers, body, auth: { ...profile.auth } };
}
