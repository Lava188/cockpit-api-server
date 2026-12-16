import {
  catalogItems, type DeliveredResource, type ResourceVerification, type SupplierBalance, type SupplierCatalog,
  type SupplierOrder, type SupplierOrderStatus, type SupplierQuote,
} from '../../connector.js';
import type { OperationName, TransportResponse } from '../contract.js';
import { array, boolean, date, evaluate, filterItems, integer, readPath, Row, string, type Evaluation } from './evaluate.js';
import { inspectJson, sha256 } from './json.js';
import { orderStatuses, record, referencePattern, skuPartPattern, type Endpoint, type OperationInputs } from './language.js';
import { checkedMinor, decimalToMinor } from './money.js';
import { quantityCap, selectEndpoint, validateInputs } from './request.js';
import { capabilitiesOf, type CompiledProfile } from './validate.js';

export { canonicalDigest } from './json.js';
export { renderRequest } from './request.js';
export { validateProfile } from './validate.js';
export type { ProfileValidation, RenderedRequest } from '../contract.js';
export type { OperationInputs } from './language.js';
export type { CompiledProfile } from './validate.js';

export interface MappingContext {
  now: Date;
  inputs?: OperationInputs;
}

export interface SupplierDeliveries {
  resources: DeliveredResource[];
  complete: boolean;
}

interface OperationValues {
  catalog: SupplierCatalog;
  balance: SupplierBalance;
  quote: SupplierQuote;
  create: SupplierOrder;
  lookup: SupplierOrder;
  deliveries: SupplierDeliveries;
  verify: ResourceVerification;
}

type SuccessfulOperation<K extends OperationName> = { kind: 'success'; operation: K; value: OperationValues[K] }
  & (K extends 'create' | 'lookup' ? { deliverySuppressed?: boolean } : object);

export type OperationResult<T extends OperationName = OperationName> =
  | { [K in T]: SuccessfulOperation<K> }[T]
  | { kind: 'definitiveRejection'; reason: string; credentialRejected?: true }
  | { kind: 'uncertain'; reason: string; reviewRequired?: true }
  | { kind: 'readFailure'; reason: string; retryable: boolean };

function mappingFailure(operation: OperationName, reason: string, retryable = false) {
  return operation === 'create' || operation === 'lookup'
    ? { kind: 'uncertain' as const, reason }
    : { kind: 'readFailure' as const, reason, retryable };
}

function rateLimit(operation: OperationName): OperationResult {
  return operation === 'create' ? { kind: 'uncertain', reason: 'RATE_LIMITED' }
    : { kind: 'readFailure', reason: 'RATE_LIMITED', retryable: true };
}

function identifier(value: unknown): string {
  const id = string(value);
  if (!referencePattern.test(id)) throw new Error('INVALID_REFERENCE');
  return id;
}

function rf(value: string): boolean {
  return /^rf$/i.test(value.trim());
}

class ReviewEvidence extends Error {}

function forbidKeys(endpoint: Endpoint, item: unknown) {
  if (record(item) && endpoint.forbidKeys?.some(key => Object.hasOwn(item, key))) {
    throw new ReviewEvidence('UNEXPECTED_MONEY_FIELD');
  }
}

function checkEcho(endpoint: Endpoint, scope: Evaluation) {
  const { echo } = endpoint;
  if (!echo) return;
  const { reference, sku, quantity } = scope.inputs;
  const parts = sku?.split(':');
  if (parts && (parts.length > 2 || !parts.every(part => skuPartPattern.test(part)))) throw new ReviewEvidence('ORDER_ECHO_MISMATCH');
  const fields = [
    [echo.reference, reference, reference !== undefined],
    [echo.product, parts?.[0], sku !== undefined],
    [echo.variant, parts?.[1], sku !== undefined],
    [echo.quantity, quantity, quantity !== undefined],
  ] as const;
  for (const [path, expected, hasContext] of fields) {
    if (!path) continue;
    if (!hasContext && !echo.requireContext) continue;
    if (!hasContext || readPath(path, scope) !== expected) throw new ReviewEvidence('ORDER_ECHO_MISMATCH');
  }
}

function normalized(profile: CompiledProfile, operation: OperationName, endpoint: Endpoint, scope: Evaluation): OperationResult {
  const { inputs, money, now } = scope;
  const { currency, minorScale } = money;
  const get = (key: string, environment = scope) => evaluate(endpoint.mapping[key], environment);
  const row = (item: unknown, index = 0): Evaluation => ({ ...scope, row: item instanceof Row ? item : new Row(item), index });
  switch (operation) {
    case 'catalog': {
      const items = array(get('items')).map((item, index) => {
        const environment = row(item, index);
        forbidKeys(endpoint, environment.row?.item);
        forbidKeys(endpoint, environment.row?.parent);
        const code = string(get('code', environment));
        return {
          code, title: get('title', environment), category: get('category', environment),
          minQuantity: integer(get('minQuantity', environment), 1),
          maxQuantity: Math.min(integer(get('maxQuantity', environment), 1), quantityCap(profile, code)),
          available: boolean(get('available', environment)), unitMinor: checkedMinor(get('unitMinor', environment)).toString(),
          currency, minorScale,
        };
      });
      return { kind: 'success', operation, value: { items: catalogItems(items), observedAt: now } };
    }
    case 'balance': {
      const reflectedReferences = array(get('reflectedReferences')).map(identifier);
      if (new Set(reflectedReferences).size !== reflectedReferences.length) throw new Error('DUPLICATE_REFERENCE');
      return { kind: 'success', operation, value: {
        availableMinor: checkedMinor(get('availableMinor')), currency, observedAt: now,
        reflectedReferences, semantics: 'AVAILABLE_AFTER_LISTED_DEBITS',
      } };
    }
    case 'quote': {
      const unitMinor = checkedMinor(get('unitMinor'));
      const feeMinor = checkedMinor(get('feeMinor'));
      const discountMinor = checkedMinor(get('discountMinor'));
      const totalMinor = checkedMinor(get('totalMinor'));
      const expiresAt = date(get('expiresAt'));
      const validity = get('validitySeconds');
      if (expiresAt <= now || totalMinor !== unitMinor * BigInt(integer(inputs.quantity, 1)) + feeMinor - discountMinor) {
        throw new Error('INVALID_QUOTE');
      }
      return { kind: 'success', operation, value: {
        unitMinor, feeMinor, discountMinor, totalMinor, currency, observedAt: now, expiresAt,
        quoteRef: identifier(get('quoteRef')), validitySeconds: validity === null ? null : integer(validity, 1),
      } };
    }
    case 'create': case 'lookup': {
      let environment = scope;
      if (endpoint.selection) {
        const selection = endpoint.selection;
        const items = array(evaluate(selection.items, scope));
        const total = integer(evaluate(selection.total, scope));
        const pageSize = integer(evaluate(selection.pageSize, scope), 1);
        if (items.length !== total || items.length > pageSize) return mappingFailure(operation, 'INCOMPLETE_REFERENCE_PAGE');
        for (const item of items) forbidKeys(endpoint, item);
        const matches = filterItems(items, selection.field, inputs[selection.input], scope);
        if (!matches.length) {
          return { kind: 'success', operation, value: { found: false } };
        }
        if (matches.length !== 1) throw new Error('AMBIGUOUS_REFERENCE');
        environment = row(matches[0]);
      } else forbidKeys(endpoint, scope.root);
      checkEcho(endpoint, environment);
      const orderId = identifier(get('orderId', environment));
      if (operation === 'lookup' && inputs.orderId !== undefined && inputs.orderId !== orderId) throw new ReviewEvidence('WRONG_ORDER');
      const status = get('status', environment) as SupplierOrderStatus;
      if (!orderStatuses.includes(status)) throw new Error('UNKNOWN_STATUS');
      const content = endpoint.mapping.refundContent && get('refundContent', environment);
      const deliverySuppressed = content === undefined || content === null || content === '' ? undefined : rf(string(content));
      let chargedMinor = checkedMinor(get('chargedMinor', environment));
      if (endpoint.mapping.refundAmount) {
        try {
          const refund = get('refundAmount', environment);
          const zeroAllowed = deliverySuppressed !== true && endpoint.zeroRefundStatuses?.includes(status);
          chargedMinor = checkedMinor(chargedMinor - (refund === undefined && zeroAllowed ? 0n : decimalToMinor(refund, money)));
        } catch { throw new ReviewEvidence('INVALID_REFUND'); }
      }
      if ((deliverySuppressed || status === 'REJECTED') && chargedMinor !== 0n) throw new ReviewEvidence('INVALID_REFUND');
      const value = { found: true, orderId, status, chargedMinor };
      return deliverySuppressed === undefined ? { kind: 'success', operation, value }
        : { kind: 'success', operation, value, deliverySuppressed };
    }
    case 'deliveries': {
      const quantity = integer(inputs[endpoint.quantityInput!], 1);
      if (endpoint.refundFlagInput && boolean(inputs[endpoint.refundFlagInput])) {
        return { kind: 'success', operation, value: { resources: [], complete: false } };
      }
      const resources = array(get('items')).map((item, index): DeliveredResource => {
        const environment = row(item, index);
        const secret = string(get('secret', environment));
        if (rf(secret)) throw new Error('INVALID_RESOURCE');
        return {
          itemId: identifier(get('itemId', environment)), sku: identifier(get('sku', environment)),
          upstreamAccount: identifier(get('upstreamAccount', environment)), quotaResource: string(get('quotaResource', environment)),
          validUntil: date(get('validUntil', environment)), secret,
        };
      });
      if (resources.length > quantity || new Set(resources.map(resource => resource.itemId)).size !== resources.length
        || new Set(resources.map(resource => resource.secret)).size !== resources.length) throw new Error('DUPLICATE_RESOURCE');
      return { kind: 'success', operation, value: { resources, complete: resources.length === quantity } };
    }
    case 'verify': {
      const items = array(get('items'));
      if (items.length !== 1) throw new Error('AMBIGUOUS_RESOURCE');
      const environment = row(items[0]);
      const active = boolean(get('active', environment));
      const validUntil = date(get('validUntil', environment));
      const valid = active && validUntil > now;
      return { kind: 'success', operation, value: {
        status: valid ? 'VALID' : 'INVALID', observedAt: now, validUntil: valid ? validUntil : null,
        reason: valid ? null : active ? 'EXPIRED' : 'SUPPLIER_INVALID',
      } };
    }
  }
}

export function mapResponse<T extends OperationName>(
  profile: CompiledProfile, operation: T, response: TransportResponse, context: MappingContext,
): OperationResult<T>;
export function mapResponse(
  profile: CompiledProfile, operation: OperationName, response: TransportResponse, context: MappingContext,
): OperationResult {
  try {
    const inputs = context.inputs ?? {};
    const endpoint = selectEndpoint(profile, operation, inputs);
    validateInputs(endpoint, inputs);
    const max = profile.transport.maxResponseBytes;
    if (integer(response.bytes) > max) return mappingFailure(operation, 'RESPONSE_LIMIT');
    inspectJson(response.body, max, () => { throw new Error('INVALID_RESPONSE'); });
    // The code is absent in successful Sky World responses. Explicit null is malformed.
    const scope = { root: response.body, inputs, now: date(context.now), money: profile.money };
    const rawCode = response.body === null ? undefined : readPath(endpoint.codePath, scope);
    const code = rawCode === undefined ? null : string(rawCode);
    const outcome = endpoint.outcomes.find(rule => rule.status === response.status && rule.code === code);
    if (!outcome) {
      if (response.status === 429) return rateLimit(operation);
      if (response.status >= 500 && response.status <= 599) return mappingFailure(operation, 'SUPPLIER_UNAVAILABLE', true);
      return mappingFailure(operation, 'UNKNOWN_OUTCOME');
    }
    const reason = outcome.reason!;
    switch (outcome.kind) {
      case 'success': return normalized(profile, operation, endpoint, scope);
      case 'absent': return { kind: 'success', operation: 'lookup', value: { found: false } };
      case 'definitiveRejection': return outcome.credentialRejected
        ? { kind: 'definitiveRejection', reason, credentialRejected: true } : { kind: 'definitiveRejection', reason };
      case 'uncertain': return outcome.reviewRequired ? { kind: 'uncertain', reason, reviewRequired: true }
        : mappingFailure(operation, reason, response.status >= 500 || response.status === 429);
      case 'readFailure': return { kind: 'readFailure', reason, retryable: outcome.retryable! };
    }
  } catch (error) {
    if (error instanceof ReviewEvidence) {
      return operation === 'create' || operation === 'lookup'
        ? { kind: 'uncertain', reason: error.message, reviewRequired: true }
        : { kind: 'readFailure', reason: error.message, retryable: false };
    }
    return response.status === 429 ? rateLimit(operation) : mappingFailure(operation, 'MALFORMED_RESPONSE');
  }
}

export function deriveCatalogQuote(
  profile: CompiledProfile, catalog: SupplierCatalog, sku: string, quantity: number, now: Date,
): SupplierQuote {
  capabilitiesOf(profile);
  if (profile.quote.kind !== 'CATALOG_CEILING') throw new Error('Cấu hình không hỗ trợ báo giá từ danh mục.');
  const { currency, minorScale } = profile.money;
  const observedAt = date(catalog.observedAt);
  const current = date(now);
  const expiresAt = date(new Date(observedAt.getTime() + profile.quote.quoteTtlSeconds * 1000));
  if (observedAt > current || expiresAt <= current) throw new Error('Danh mục đã hết hạn hoặc có thời điểm không hợp lệ.');
  const items = array(catalog.items).filter((item): item is SupplierCatalog['items'][number] =>
    (item as SupplierCatalog['items'][number]).code === sku);
  const item = items[0];
  if (items.length !== 1 || item.available !== true || item.currency !== currency || item.minorScale !== minorScale
    || integer(quantity, integer(item.minQuantity, 1)) > integer(item.maxQuantity, 1)) {
    throw new Error('Mặt hàng không có sẵn cho số lượng yêu cầu.');
  }
  const unitMinor = checkedMinor(item.unitMinor);
  const totalMinor = checkedMinor(unitMinor * BigInt(quantity));
  return {
    unitMinor, totalMinor, feeMinor: 0n, discountMinor: 0n, currency, observedAt, expiresAt, validitySeconds: null,
    quoteRef: 'catalog:' + sha256([identifier(sku), quantity, unitMinor, observedAt.toISOString()].join('|')),
  };
}
