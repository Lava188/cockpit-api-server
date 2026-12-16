import { isIP } from 'node:net';
import { OPERATIONS, type OperationName, type ProfileCapabilities, type ProfileFieldError, type ProfileValidation } from '../contract.js';
import { canonicalDigest, inspectJson, pointer, type JsonIssue } from './json.js';
import {
  inputTypes, mappingFields, namePattern, orderStatuses, outcomeReasons, own, pathPattern, record, skuPartPattern,
  type Endpoint, type ProfileDocument,
} from './language.js';

declare const compiled: unique symbol;
export type CompiledProfile = Readonly<ProfileDocument> & { readonly [compiled]: true };
export type EngineValidation = Exclude<ProfileValidation, { ok: true }>
  | { ok: true; profile: CompiledProfile; digest: string; capabilities: ProfileCapabilities; hosts: string[] };

const approved = new WeakMap<CompiledProfile, ProfileCapabilities>();
export function capabilitiesOf(profile: CompiledProfile) {
  const capabilities = approved.get(profile);
  if (!capabilities) throw new Error('Cấu hình kết nối chưa được kiểm tra.');
  return capabilities;
}

const jsonMessages: Record<JsonIssue, string> = {
  DEPTH_LIMIT: 'JSON vượt quá độ sâu cho phép.',
  STRING_LIMIT: 'Chuỗi vượt quá độ dài cho phép.',
  INVALID_JSON: 'Giá trị không phải JSON hợp lệ.',
  SIZE_LIMIT: 'Tài liệu vượt quá 64 KiB.',
};

const hostnamePattern = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const host = (value: unknown): value is string => typeof value === 'string' && hostnamePattern.test(value)
  && isIP(value) === 0 && !/\.(localhost|local|internal)$/.test(value);
const keys = Object.keys;
const scalar = (value: unknown) => value === null || ['number', 'boolean', 'string'].includes(typeof value);
const int = (value: unknown, min: number, max: number) =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
const matches = (value: unknown, regex: RegExp) => typeof value === 'string' && regex.test(value);
const text = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
const codePattern = /^[A-Za-z0-9_.-]{1,128}$/;
const forbiddenAuthHeaders = /^(?:(accept-language|if-none-match|host|connection|content-length|content-type|transfer-encoding|upgrade|te|trailer|expect|cookie|set-cookie|keep-alive|forwarded|via)$|proxy-|sec-|x-forwarded-)/i;

function baseUrl(value: unknown): URL | undefined {
  if (!matches(value, /^https:\/\/[a-z0-9.-]+(?::443)?(?:\/[A-Za-z0-9._~-]+)*\/?$/)) return;
  if ((value as string).split('/').some(part => part === '.' || part === '..')) return;
  try { return new URL(value as string); } catch { return; }
}

function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) freeze(item);
    Object.freeze(value);
  }
  return value;
}

export function validateProfile(document: unknown): EngineValidation {
  const errors: ProfileFieldError[] = [];
  const error = (path: string, code: string, message: string) => { errors.push({ path, code, message }); };
  inspectJson(document, 65536, (path, code) => error(path, code, jsonMessages[code]));
  if (errors.length) return { ok: false, errors };

  function check(valid: unknown, path: string, message = 'Giá trị không hợp lệ.') {
    if (!valid) error(path, 'INVALID_FIELD', message);
  }
  function shape(value: unknown, path: string, required: readonly string[], optional: readonly string[] = []) {
    if (!record(value)) {
      check(false, path, 'Cần một đối tượng JSON.');
      return false;
    }
    for (const key of keys(value)) {
      if (!required.includes(key) && !optional.includes(key)) {
        error(pointer(path, key), 'UNKNOWN_FIELD', 'Trường không được hỗ trợ.');
      }
    }
    for (const key of required) {
      if (!Object.hasOwn(value, key)) error(pointer(path, key), 'REQUIRED_FIELD', 'Thiếu trường bắt buộc.');
    }
    return true;
  }
  function object(value: unknown, path: string, required: readonly string[], use: (value: Record<string, unknown>) => void,
    optional: readonly string[] = []) {
    if (shape(value, path, required, optional)) use(value as Record<string, unknown>);
  }
  function field(object: Record<string, unknown>, path: string, key: string, predicate: (value: unknown) => unknown) {
    if (Object.hasOwn(object, key)) check(predicate(object[key]), pointer(path, key));
  }
  function validateExpression(value: unknown, path: string, input: (value: unknown, path: string) => void, row: boolean) {
    const op = own(value, 'op');
    const operands: Record<string, readonly string[]> = {
      literal: ['value'], path: ['path'], parentPath: ['path'], childPath: ['path'], input: ['name'], now: [], index: [],
      decimalToMinor: ['value'], unixSecondsToDate: ['value'], isoToDate: ['value'], firstLine: ['value'],
      exists: ['value'], map: ['value', 'table'], concat: ['parts'], equals: ['left', 'right'],
      subtractMinor: ['left', 'right'], flatten: ['items', 'children'], filterEquals: ['items', 'field', 'input'],
      sku: ['product'],
    };
    const fields = typeof op === 'string' ? own(operands, op) as readonly string[] | undefined : undefined;
    if (!fields) { check(false, pointer(path, 'op'), 'Phép ánh xạ không được hỗ trợ.'); return; }
    object(value, path, ['op', ...fields], expr => {
      const child = (key: string) => {
        if (Object.hasOwn(expr, key)) validateExpression(expr[key], pointer(path, key), input, row);
      };
      switch (op) {
        case 'literal': field(expr, path, 'value', value => scalar(value) || (Array.isArray(value) && !value.length)); break;
        case 'path': field(expr, path, 'path', value => matches(value, pathPattern) && (row || !(value as string).startsWith('@'))); break;
        case 'parentPath': case 'childPath': field(expr, path, 'path', value => row && matches(value, /^@\./) && matches(value, pathPattern)); break;
        case 'input': input(expr.name, pointer(path, 'name')); break;
        case 'index': check(row, path); break;
        case 'map':
          child('value');
          if (!record(expr.table) || !keys(expr.table).length) { check(false, pointer(path, 'table')); break; }
          for (const [key, value] of Object.entries(expr.table)) {
            check(text(key) && scalar(value), pointer(pointer(path, 'table'), key));
          }
          break;
        case 'concat':
          if (!Array.isArray(expr.parts) || !int(expr.parts.length, 1, 16)) { check(false, pointer(path, 'parts')); break; }
          expr.parts.forEach((part, i) => validateExpression(part, pointer(pointer(path, 'parts'), i), input, row));
          break;
        case 'equals': case 'subtractMinor': child('left'); child('right'); break;
        case 'flatten':
          child('items');
          field(expr, path, 'children', value => matches(value, /^@\./) && matches(value, pathPattern));
          break;
        case 'filterEquals':
          child('items');
          field(expr, path, 'field', value => matches(value, /^@\./) && matches(value, pathPattern));
          input(expr.input, pointer(path, 'input'));
          break;
        case 'sku': child('product'); child('variant'); break;
        case 'now': break;
        default: child('value');
      }
    }, op === 'sku' ? ['variant'] : []);
  }

  const outcomeKeys = (row: { status: unknown; code: unknown }) => JSON.stringify([row.status, row.code]);
  const requireInputType = (value: unknown, kind: string) =>
    typeof value === 'string' && own(inputTypes, value) === kind;

  function endpoint(value: unknown, path: string, operation: OperationName, auth: unknown, mode?: string) {
    const order = operation === 'create' || operation === 'lookup';
    const optional = order ? ['echo', 'forbidKeys', 'zeroRefundStatuses'] : operation === 'catalog' ? ['forbidKeys'] : [];
    if (operation === 'create') optional.push('documentedOutcomes');
    if (operation === 'deliveries') optional.push('refundFlagInput');
    const required = ['inputs', 'request', 'codePath', 'outcomes', 'mapping'];
    if (operation === 'lookup' && mode === 'REFERENCE') required.push('selection');
    if (operation === 'deliveries') required.push('quantityInput');
    object(value, path, required, ep => {
      const inputsPath = pointer(path, 'inputs');
      object(ep.inputs, inputsPath, [], inputs => {
        for (const key of keys(inputs)) field(inputs, inputsPath, key, value => value === 'required' || value === 'optional');
      }, keys(inputTypes));
      const input = (value: unknown, path: string) =>
        check(typeof value === 'string' && ['required', 'optional'].includes(own(ep.inputs, value) as string),
          path, 'Đầu vào chưa được khai báo.');
      if (mode) {
        const key = mode === 'REFERENCE' ? 'reference' : 'orderId';
        check(own(ep.inputs, key) === 'required', pointer(inputsPath, key));
      }
      field(ep, path, 'codePath', value => matches(value, /^\$/) && matches(value, pathPattern) && !(value as string).includes('[*]'));
      const requestPath = pointer(path, 'request');
      object(ep.request, requestPath, ['method', 'path'], req => {
        if (operation === 'create') field(req, requestPath, 'method', value => value === 'POST');
        else if (req.method !== 'GET') error(pointer(requestPath, 'method'), 'READ_METHOD_NOT_GET', 'Thao tác đọc chỉ hỗ trợ GET.');
        field(req, requestPath, 'path', value => matches(value, /^\/(?:[A-Za-z0-9._~-]+|\{[A-Za-z][A-Za-z0-9]*\})(?:\/(?:[A-Za-z0-9._~-]+|\{[A-Za-z][A-Za-z0-9]*\}))*\/?$|^\/$/)
          && !(value as string).split('/').some(segment => segment === '.' || segment === '..'));
        if (typeof req.path === 'string') {
          for (const [, key] of req.path.matchAll(/\{([^{}]+)\}/g)) {
            input(key, pointer(requestPath, 'path'));
            check(own(ep.inputs, key) === 'required' && requireInputType(key, 'text'), pointer(requestPath, 'path'));
          }
        }
        field(req, requestPath, 'skuSplit', value => value === 'colon' && own(ep.inputs, 'sku') === 'required');
        const bindings = (value: unknown, path: string, kind: string) => {
          if (!record(value)) { check(false, path); return; }
          for (const [key, binding] of Object.entries(value)) {
            const at = pointer(path, key);
            check(kind === 'header' ? ['Accept-Language', 'If-None-Match'].includes(key) : namePattern.test(key), at);
            if (own(auth, 'kind') === (kind === 'body-json' ? 'body' : kind) && key.toLowerCase() === String(own(auth, 'name')).toLowerCase()) {
              error(at, 'AUTH_FIELD_COLLISION', 'Trường này dành cho xác thực.');
            }
            if (scalar(binding)) {
              if (kind !== 'body-json') check(binding !== null && (kind !== 'header' || matches(binding, /^[\x20-\x7E]+$/)), at);
              continue;
            }
            if (record(binding) && Object.hasOwn(binding, 'skuPart')) {
              object(binding, at, ['skuPart'], fieldValue => {
                check(req.skuSplit === 'colon' && ['product', 'variant'].includes(fieldValue.skuPart as string), at);
              });
            } else {
              object(binding, at, ['input'], fieldValue => {
                input(fieldValue.input, pointer(at, 'input'));
                if (kind === 'header') check(requireInputType(fieldValue.input, 'text'), at);
              });
            }
          }
        };
        if (Object.hasOwn(req, 'headers')) bindings(req.headers, pointer(requestPath, 'headers'), 'header');
        if (Object.hasOwn(req, 'query')) bindings(req.query, pointer(requestPath, 'query'), 'query');
        if (Object.hasOwn(req, 'body')) {
          const bodyPath = pointer(requestPath, 'body');
          check(req.method === 'POST', bodyPath);
          object(req.body, bodyPath, ['kind', 'fields'], body => {
            field(body, bodyPath, 'kind', value => value === 'json' || value === 'form');
            bindings(body.fields, pointer(bodyPath, 'fields'), body.kind === 'json' ? 'body-json' : 'body');
          });
        }
        if (own(auth, 'kind') === 'body') check(req.method === 'POST' && record(req.body), pointer(requestPath, 'body'));
      }, ['query', 'headers', 'body', 'skuSplit']);
      const outcomesPath = pointer(path, 'outcomes');
      const seen = new Set<string>();
      let success = false;
      if (!Array.isArray(ep.outcomes) || !ep.outcomes.length) check(false, outcomesPath);
      else ep.outcomes.forEach((rule, i) => {
        const at = pointer(outcomesPath, i);
        object(rule, at, ['status', 'code', 'kind'], row => {
          field(row, at, 'status', v => int(v, 200, 599));
          field(row, at, 'code', v => v === null || matches(v, codePattern));
          field(row, at, 'kind', v => ['success', 'definitiveRejection', 'uncertain', 'readFailure', 'absent'].includes(v as string));
          if (row.kind === 'success') {
            success = true;
            check(int(row.status, 200, 299), pointer(at, 'status'));
          } else if (row.kind === 'absent') {
            check(operation === 'lookup' && mode === 'ORDER_ID' && row.status === 404 && row.code !== null, at);
          } else {
            check(outcomeReasons.includes(row.reason as never), pointer(at, 'reason'));
          }
          if (row.kind === 'definitiveRejection') check(int(row.status, 400, 499) && row.status !== 429 && row.code !== null, at);
          if (row.kind === 'readFailure') check(typeof row.retryable === 'boolean' && operation !== 'create', pointer(at, 'retryable'));
          else check(!Object.hasOwn(row, 'retryable'), pointer(at, 'retryable'));
          if (Object.hasOwn(row, 'reason')) check(!['success', 'absent'].includes(row.kind as string), pointer(at, 'reason'));
          field(row, at, 'credentialRejected', v => v === true && row.kind === 'definitiveRejection' && row.status === 401);
          field(row, at, 'reviewRequired', v => v === true && row.kind === 'uncertain');
          if (row.status === 429 || int(row.status, 500, 599)) check(['uncertain', 'readFailure'].includes(row.kind as string), at);
          const key = outcomeKeys(row as {status: unknown; code: unknown});
          check(!seen.has(key), at, 'Quy tắc phản hồi bị trùng.');
          seen.add(key);
        }, ['reason', 'retryable', 'credentialRejected', 'reviewRequired']);
      });
      check(success, outcomesPath, 'Thiếu quy tắc phản hồi thành công.');
      if (Object.hasOwn(ep, 'documentedOutcomes')) {
        const at = pointer(path, 'documentedOutcomes');
        const declared = new Set<string>();
        if (!Array.isArray(ep.documentedOutcomes) || !ep.documentedOutcomes.length) check(false, at);
        else ep.documentedOutcomes.forEach((row, i) => object(row, pointer(at, i), ['status', 'code'], row => {
          field(row, pointer(at, i), 'status', v => int(v, 200, 599));
          field(row, pointer(at, i), 'code', v => v === null || matches(v, codePattern));
          const key = outcomeKeys(row as {status: unknown; code: unknown});
          check(!declared.has(key), pointer(at, i), 'Mã phản hồi bị trùng.');
          declared.add(key);
        }));
      }
      const fields = mappingFields[operation];
      const orderFields = order ? ['refundContent', 'refundAmount'] : [];
      const mappingPath = pointer(path, 'mapping');
      object(ep.mapping, mappingPath, fields, mapping => {
        for (const key of [...fields, ...orderFields]) {
          if (Object.hasOwn(mapping, key)) validateExpression(mapping[key], pointer(mappingPath, key), input,
            ['catalog', 'deliveries', 'verify'].includes(operation) && key !== 'items' || mode === 'REFERENCE');
        }
        if (order) {
          check(!Object.hasOwn(mapping, 'refundAmount') || Object.hasOwn(mapping, 'refundContent'), mappingPath);
          check(!Object.hasOwn(ep, 'zeroRefundStatuses') || Object.hasOwn(mapping, 'refundAmount'), mappingPath);
          const status = mapping.status;
          const at = pointer(mappingPath, 'status');
          check(own(status, 'op') === 'map', at, 'Cần bảng ánh xạ trạng thái.');
          const table = own(status, 'table');
          if (record(table)) for (const [key, value] of Object.entries(table)) {
            check(orderStatuses.includes(value as never), pointer(pointer(at, 'table'), key));
          }
        }
        if (operation === 'verify') {
          const active = mapping.active;
          const at = pointer(mappingPath, 'active');
          check(own(active, 'op') === 'map', at, 'Cần bảng ánh xạ trạng thái.');
          const table = own(active, 'table');
          if (record(table)) for (const [key, value] of Object.entries(table)) {
            check(typeof value === 'boolean', pointer(pointer(at, 'table'), key));
          }
        }
      }, orderFields);
      field(ep, path, 'forbidKeys', v => Array.isArray(v) && v.length > 0 && v.length <= 16
        && new Set(v).size === v.length && v.every(key => matches(key, namePattern)));
      field(ep, path, 'zeroRefundStatuses', v => Array.isArray(v) && v.length > 0
        && new Set(v).size === v.length && v.every(status => orderStatuses.includes(status)));
      if (Object.hasOwn(ep, 'echo')) {
        const at = pointer(path, 'echo');
        const bindings = { reference: 'reference', product: 'sku', variant: 'sku', quantity: 'quantity' };
        object(ep.echo, at, [], echo => {
          check(keys(echo).some(key => Object.hasOwn(bindings, key)), at);
          field(echo, at, 'requireContext', value => value === true);
          for (const [key, source] of Object.entries(bindings)) {
            field(echo, at, key, value => matches(value, mode === 'REFERENCE' ? /^@\./ : /^\$\./)
              && matches(value, pathPattern) && !(value as string).includes('[*]'));
            if (Object.hasOwn(echo, key)) input(source, pointer(at, key));
          }
        }, [...keys(bindings), 'requireContext']);
      }
      if (Object.hasOwn(ep, 'selection')) {
        const at = pointer(path, 'selection');
        object(ep.selection, at, ['items', 'field', 'input', 'total', 'pageSize'], selection => {
          validateExpression(selection.items, pointer(at, 'items'), input, false);
          validateExpression(selection.total, pointer(at, 'total'), input, false);
          validateExpression(selection.pageSize, pointer(at, 'pageSize'), input, false);
          field(selection, at, 'field', v => matches(v, /^@\./) && matches(v, pathPattern));
          field(selection, at, 'input', v => v === 'reference');
        });
      }
      if (operation === 'deliveries') {
        field(ep, path, 'quantityInput', v => v === 'quantity' && own(ep.inputs, 'quantity') === 'required');
        field(ep, path, 'refundFlagInput', v => v === 'deliverySuppressed' && own(ep.inputs, 'deliverySuppressed') === 'required');
      }
    }, optional);
  }

  object(document, '', ['schemaVersion', 'name', 'transport', 'auth', 'money', 'quote', 'idempotency', 'operations'], profile => {
    field(profile, '', 'schemaVersion', v => v === 1);
    field(profile, '', 'name', v => matches(v, /^[^\x00-\x1F\x7F]{1,100}$/u) && text(v));
    object(profile.transport, '/transport', ['baseUrl', 'allowedHosts', 'connectTimeoutMs', 'totalTimeoutMs', 'maxResponseBytes'], transport => {
      const url = baseUrl(transport.baseUrl);
      if (Object.hasOwn(transport, 'baseUrl')) check(url && host(url.hostname), '/transport/baseUrl', 'Cần địa chỉ HTTPS hợp lệ.');
      const hosts = transport.allowedHosts;
      if (!Array.isArray(hosts) || !hosts.length) check(false, '/transport/allowedHosts');
      else {
        const seen = new Set();
        hosts.forEach((value, i) => {
          check(host(value) && !seen.has(value), pointer('/transport/allowedHosts', i));
          seen.add(value);
        });
        if (url && !hosts.includes(url.hostname)) error('/transport/baseUrl', 'HOST_NOT_ALLOWED', 'Máy chủ chưa được cho phép.');
      }
      field(transport, '/transport', 'connectTimeoutMs', v => int(v, 1, Number(transport.totalTimeoutMs)));
      field(transport, '/transport', 'totalTimeoutMs', v => int(v, 1, 30000));
      field(transport, '/transport', 'maxResponseBytes', v => int(v, 1, 1048576));
    });
    object(profile.auth, '/auth', ['kind', 'name', 'secretRef'], auth => {
      field(auth, '/auth', 'kind', v => ['bearer', 'header', 'query', 'body'].includes(v as string));
      field(auth, '/auth', 'name', v => auth.kind === 'bearer' ? v === 'Authorization'
        : matches(v, namePattern) && (auth.kind !== 'header' || !matches(v, forbiddenAuthHeaders)));
      field(auth, '/auth', 'secretRef', v => matches(v, /^[a-z][a-z0-9._-]{2,63}$/));
    });
    object(profile.money, '/money', ['currency', 'minorScale', 'numberFormat'], money => {
      field(money, '/money', 'currency', v => matches(v, /^[A-Z][A-Z0-9]{2,7}$/));
      field(money, '/money', 'minorScale', v => int(v, 0, 8));
      field(money, '/money', 'numberFormat', v => v === 'json-number' || v === 'decimal-string');
    });
    object(profile.quote, '/quote', ['kind', 'quoteTtlSeconds'], quote => {
      field(quote, '/quote', 'kind', v => v === null || v === 'NATIVE' || v === 'CATALOG_CEILING');
      field(quote, '/quote', 'quoteTtlSeconds', v => quote.kind === null ? v === 0 : int(v, 1, 120));
      if (quote.kind === 'NATIVE') check(own(profile.operations, 'quote'), '/operations/quote');
      if (quote.kind === 'CATALOG_CEILING') check(own(profile.operations, 'catalog'), '/operations/catalog');
    });
    object(profile.idempotency, '/idempotency', ['createDeduplicates', 'windowSeconds'], idempotency => {
      field(idempotency, '/idempotency', 'createDeduplicates', v => typeof v === 'boolean');
      field(idempotency, '/idempotency', 'windowSeconds', v => idempotency.createDeduplicates === true ? int(v, 1, 2592000) : v === 0);
    });
    if (Object.hasOwn(profile, 'quantityCap')) {
      object(profile.quantityCap, '/quantityCap', ['products', 'maxQuantity'], cap => {
        field(cap, '/quantityCap', 'products', v => Array.isArray(v) && v.length > 0
          && new Set(v).size === v.length && v.every(product => matches(product, skuPartPattern)));
        field(cap, '/quantityCap', 'maxQuantity', v => int(v, 1, Number.MAX_SAFE_INTEGER));
      });
    }
    object(profile.operations, '/operations', [], operations => {
      for (const name of OPERATIONS) {
        if (!Object.hasOwn(operations, name)) continue;
        const at = pointer('/operations', name);
        if (name === 'lookup') {
          object(operations.lookup, at, [], lookup => {
            check(keys(lookup).length, at);
            for (const mode of ['ORDER_ID', 'REFERENCE']) {
              if (Object.hasOwn(lookup, mode)) endpoint(lookup[mode], pointer(at, mode), name, profile.auth, mode);
            }
          }, ['ORDER_ID', 'REFERENCE']);
        } else endpoint(operations[name], at, name, profile.auth);
      }
    }, OPERATIONS);
  }, ['quantityCap']);

  if (errors.length) return { ok: false, errors };
  const profile = freeze(structuredClone(document)) as CompiledProfile;
  const { operations, quote, money, idempotency } = profile;
  const create = operations.create;
  const lookup = operations.lookup?.REFERENCE ? 'REFERENCE' : operations.lookup?.ORDER_ID ? 'ORDER_ID' : null;
  const quoteBindings = quote.kind === 'NATIVE' ? ['maxTotalMinor', 'expectedTotalMinor', 'quoteRef'] : ['maxTotalMinor'];
  const coverage = create?.documentedOutcomes;
  const bindings = create && [
    ...Object.values(create.request.query ?? {}),
    ...Object.values(create.request.body?.fields ?? {}),
  ];
  const sends = (key: string) => bindings?.some(value => own(value, 'input') === key);
  const canCreate = !!(quote.kind && lookup && create && coverage?.length
    && ['reference', 'quantity', ...quoteBindings].every(key => own(create.inputs, key) === 'required' && sends(key))
    && create.inputs.sku === 'required' && (sends('sku') || bindings?.some(value => own(value, 'skuPart') === 'product'))
    && coverage.every(row => create.outcomes.some(outcome => outcomeKeys(row) === outcomeKeys(outcome))));
  const capabilities: ProfileCapabilities = {
    catalog: !!operations.catalog, balance: !!operations.balance, quote: quote.kind, create: canCreate, lookup,
    deliveries: !!operations.deliveries, verify: !!operations.verify,
    createDeduplicates: canCreate && idempotency.createDeduplicates,
    idempotencyWindowSeconds: canCreate ? idempotency.windowSeconds : 0,
    currency: money.currency, minorScale: money.minorScale,
  };
  approved.set(profile, Object.freeze(capabilities));
  return { ok: true, profile, digest: canonicalDigest(document), capabilities, hosts: [...profile.transport.allowedHosts] };
}
