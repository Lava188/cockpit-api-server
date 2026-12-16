// Task 3.10 shared contract between the profile engine (engine/*), the secure transport (transport/*),
// the database/Admin layer and the profiled connector. Types only: no behaviour lives here.
// Changing anything in this file requires the coordinator's approval (see specs/T310-contract.md).

export const PROFILE_SCHEMA_VERSION = 1;
export const INTERPRETER_VERSION = 'profile-v1';

export type OperationName = 'catalog' | 'balance' | 'quote' | 'create' | 'lookup' | 'deliveries' | 'verify';
export const OPERATIONS: readonly OperationName[] = ['catalog', 'balance', 'quote', 'create', 'lookup', 'deliveries', 'verify'];
// Operations that may spend money or change supplier state. Read-only executors must refuse them.
export const WRITE_OPERATIONS: readonly OperationName[] = ['create'];

// ---------- Validation result (engine -> Admin layer) ----------
export interface ProfileFieldError {
  path: string;      // JSON pointer into the profile document, e.g. "/operations/create/request/body/maxCoins"
  code: string;      // stable machine code, e.g. "UNKNOWN_FIELD", "HOST_NOT_ALLOWED"
  message: string;   // short Vietnamese text for the dashboard; never contains secrets
}

export interface ProfileCapabilities {
  catalog: boolean;
  balance: boolean;
  // NATIVE = supplier issues a bound quote; CATALOG_CEILING = quote is derived from the catalog and the
  // supplier enforces a maximum total on create (e.g. Sky World maxCoins). null = no quote, create impossible.
  quote: 'NATIVE' | 'CATALOG_CEILING' | null;
  create: boolean;
  lookup: 'REFERENCE' | 'ORDER_ID' | null;
  deliveries: boolean;
  verify: boolean;
  createDeduplicates: boolean;          // same client reference can never charge twice
  idempotencyWindowSeconds: number;     // 0 when createDeduplicates is false
  currency: string;                     // native unit, e.g. "COIN" or "VND"
  minorScale: number;                   // native scale, 0..8 (Sky World coin: 6)
}

export type ProfileValidation =
  | { ok: true; profile: unknown; digest: string; capabilities: ProfileCapabilities; hosts: string[] }
  | { ok: false; errors: ProfileFieldError[] };

// Implemented by engine/index.ts as `validateProfile`; the Admin layer receives it by injection.
export interface ProfileValidator {
  validate(document: unknown): ProfileValidation;
}

// ---------- Engine -> transport ----------
export interface ProfileAuth {
  kind: 'bearer' | 'header' | 'query' | 'body';
  name: string;        // header/query/body field name; "Authorization" for bearer
  secretRef: string;   // opaque reference, ^[a-z][a-z0-9._-]{2,63}$ ; the value is resolved only in the worker
}

export interface RenderedRequest {
  operation: OperationName;
  method: 'GET' | 'POST';
  path: string;                              // relative to baseUrl, already percent-encoded, starts with "/"
  query: Array<[string, string]>;            // unencoded pairs; the transport encodes
  headers: Array<[string, string]>;          // fixed non-secret headers only (e.g. If-None-Match, Accept-Language)
  body: { kind: 'json'; value: unknown } | { kind: 'form'; fields: Array<[string, string]> } | null;
  auth: ProfileAuth;
}

export interface TransportTarget {
  baseUrl: string;              // https://host[:443]/prefix
  allowedHosts: string[];       // canonical lower-case exact hosts
  connectTimeoutMs: number;
  totalTimeoutMs: number;
  maxResponseBytes: number;     // decoded bytes, default 1 MiB
}

export interface TransportResponse {
  status: number;
  headers: Record<string, string>;   // lower-case names; set-cookie dropped
  body: unknown;                     // parsed JSON, or null for an empty body (e.g. 304)
  bytes: number;
  retryAfterSeconds: number | null;  // parsed Retry-After, capped at 120
}

export type TransportFailureKind =
  | 'DESTINATION_REJECTED' | 'DNS' | 'CONNECT' | 'TLS' | 'TIMEOUT' | 'TOO_LARGE' | 'REDIRECT' | 'MALFORMED' | 'ABORTED';

export class TransportFailure extends Error {
  // sent = request bytes may have reached the supplier. For create this makes the outcome uncertain.
  constructor(readonly kind: TransportFailureKind, readonly sent: boolean) {
    super('Supplier transport failed: ' + kind);
  }
}

export interface SecretScope {
  supplier: string;
  account: string;
  environment: 'FIXTURE' | 'SANDBOX' | 'LIVE';
  host: string;
  operation: OperationName;
}

export interface SecretResolver {
  // Must refuse unless the deployment's scope registry allows this ref for scope.host, supplier and environment.
  resolve(secretRef: string, scope: SecretScope): Promise<string>;
  // Stable non-secret identity of the credential value currently behind the ref (hex, 32 chars,
  // e.g. first 128 bits of sha256 over a deployment salt + value). Pinned on the dispatch marker so that a
  // replay or reconciliation never runs under a rotated credential (W8 review).
  version?(secretRef: string, scope: SecretScope): Promise<string>;  // W9 makes this required
}

export interface ProfileTransport {
  // beforeWrite runs after DNS, connect and the TLS handshake complete and immediately before the first request
  // byte is written. If it throws, nothing is written and the failure has sent=false (W8 review: final gate).
  send(target: TransportTarget, request: RenderedRequest, secret: string, signal: AbortSignal,
    beforeWrite?: () => Promise<void>): Promise<TransportResponse>;
}
