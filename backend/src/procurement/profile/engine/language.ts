import type { OperationName, ProfileAuth, TransportTarget } from '../contract.js';

export const inputTypes = {
  reference: 'text', sku: 'text', variant: 'text', quantity: 'quantity',
  maxTotalMinor: 'money', expectedTotalMinor: 'money', orderId: 'text', resourceRef: 'text',
  quoteRef: 'text', currency: 'text', correlationId: 'text', account: 'text', wallet: 'text',
  etag: 'text', upstreamAccount: 'text', deliverySuppressed: 'boolean',
} as const;

type ValueType<T> = T extends 'text' ? string : T extends 'quantity' ? number : T extends 'boolean' ? boolean : bigint;
export type OperationInputs = { [K in keyof typeof inputTypes]?: ValueType<(typeof inputTypes)[K]> };
export type InputName = keyof OperationInputs;
export type Scalar = string | number | boolean | null;
export type LookupMode = 'ORDER_ID' | 'REFERENCE';

export type Binding = Scalar | { input: InputName }
  | { skuPart: 'product' | 'variant' };

export type Expression =
  | { op: 'literal'; value: Scalar | [] }
  | { op: 'path' | 'parentPath' | 'childPath'; path: string }
  | { op: 'input'; name: InputName }
  | { op: 'now' | 'index' }
  | { op: 'decimalToMinor' | 'unixSecondsToDate' | 'isoToDate' | 'firstLine' | 'exists'; value: Expression }
  | { op: 'map'; value: Expression; table: Record<string, Scalar> }
  | { op: 'concat'; parts: Expression[] }
  | { op: 'equals' | 'subtractMinor'; left: Expression; right: Expression }
  | { op: 'flatten'; items: Expression; children: string }
  | { op: 'filterEquals'; items: Expression; field: string; input: InputName }
  | { op: 'sku'; product: Expression; variant?: Expression };

export const mappingFields = {
  catalog: ['items', 'code', 'title', 'category', 'unitMinor', 'minQuantity', 'maxQuantity', 'available'],
  balance: ['availableMinor', 'reflectedReferences'],
  quote: ['unitMinor', 'feeMinor', 'discountMinor', 'totalMinor', 'quoteRef', 'expiresAt', 'validitySeconds'],
  create: ['orderId', 'status', 'chargedMinor'],
  lookup: ['orderId', 'status', 'chargedMinor'],
  deliveries: ['items', 'itemId', 'sku', 'upstreamAccount', 'quotaResource', 'validUntil', 'secret'],
  verify: ['items', 'active', 'validUntil'],
} as const satisfies Record<OperationName, readonly string[]>;

export type OutcomeKind = 'success' | 'definitiveRejection' | 'uncertain' | 'readFailure' | 'absent';
export interface Outcome {
  status: number;
  code: string | null;
  kind: OutcomeKind;
  reason?: string;
  retryable?: boolean;
  credentialRejected?: boolean;
  reviewRequired?: boolean;
}

export interface Endpoint {
  inputs: Partial<Record<InputName, 'required' | 'optional'>>;
  request: {
    method: 'GET' | 'POST';
    path: string;
    skuSplit?: "colon";
    headers?: Record<string, Binding>;
    query?: Record<string, Binding>;
    body?: { kind: 'json' | 'form'; fields: Record<string, Binding> };
  };
  codePath: string;
  outcomes: Outcome[];
  documentedOutcomes?: Pick<Outcome, "status" | "code">[];
  mapping: Record<string, Expression>;
  selection?: { items: Expression; field: string; input: InputName; total: Expression; pageSize: Expression };
  echo?: Partial<Record<'reference' | 'product' | 'variant' | 'quantity', string>> & { requireContext?: true };
  forbidKeys?: string[];
  zeroRefundStatuses?: (typeof orderStatuses)[number][];
  refundFlagInput?: InputName;
  quantityInput?: InputName;
}

export interface ProfileDocument {
  schemaVersion: 1;
  name: string;
  transport: TransportTarget;
  auth: ProfileAuth;
  money: { currency: string; minorScale: number; numberFormat: 'json-number' | 'decimal-string' };
  quote: { kind: 'NATIVE' | 'CATALOG_CEILING' | null; quoteTtlSeconds: number };
  idempotency: { createDeduplicates: boolean; windowSeconds: number };
  quantityCap?: { products: string[]; maxQuantity: number };
  operations: Partial<Record<Exclude<OperationName, 'lookup'>, Endpoint>> & {
    lookup?: Partial<Record<LookupMode, Endpoint>>;
  };
}

export const pathPattern = /^[$@](?:\.[A-Za-z_][A-Za-z0-9_-]*(?:\[\*\])?)*$/;
export const namePattern = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
export const referencePattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
export const skuPartPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,126}$/;
export const orderStatuses = ['ACCEPTED', 'PENDING', 'PARTIAL', 'DELIVERED', 'REJECTED'] as const;
export const outcomeReasons = [
  'QUOTE_MISMATCH', 'QUOTE_EXPIRED', 'INSUFFICIENT_FUNDS', 'OUT_OF_STOCK', 'INVALID_REQUEST',
  'SUPPLIER_REJECTED', 'SUPPLIER_UNAVAILABLE', 'RATE_LIMITED', 'REFERENCE_CONFLICT', 'NOT_FOUND',
] as const;

export function own(object: unknown, key: string): unknown {
  if (object === null || typeof object !== 'object' || !Object.hasOwn(object, key)) return undefined;
  return (object as Record<string, unknown>)[key];
}

export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}
