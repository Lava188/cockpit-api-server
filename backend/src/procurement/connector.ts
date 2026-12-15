import { createHash } from 'node:crypto';

// Supplier connector boundary. Only the fixture HTTP connector exists (tests and QA).
// Real suppliers stay behind UnconfiguredConnector until their contract is reviewed (docs/task-3.7-procurement.md).

export type Environment = 'FIXTURE' | 'SANDBOX' | 'LIVE';

export interface SupplierTarget {
  supplier: string;
  connector: string;
  environment: Environment;
  account: string;
  wallet: string;
  currency: string;
}

export interface SupplierQuote {
  unitMinor: bigint;
  feeMinor: bigint;
  discountMinor: bigint;
  totalMinor: bigint;
  currency: string;
  quoteRef: string;
  observedAt: Date;
  expiresAt: Date;
  // Validity the supplier states for each delivered resource, when it states one (QA-07).
  validitySeconds: number | null;
}

// Task 3.8: read-only supplier catalog. Codes follow the offer SKU shape; supplier free text is bounded.
export interface CatalogTarget {
  supplier: string;
  connector: string;
  environment: Environment;
}
export interface SupplierCatalogItem {
  code: string;
  category: string;
  title: string;
  unitMinor: bigint;
  currency: string;
  minorScale: number;
  minQuantity: number;
  maxQuantity: number;
  available: boolean;
}
export interface SupplierCatalog {
  items: SupplierCatalogItem[];
  observedAt: Date;
}

// available = funds the supplier still lets this wallet spend, after the debits it lists in reflectedReferences.
export interface SupplierBalance {
  availableMinor: bigint;
  currency: string;
  observedAt: Date;
  reflectedReferences: string[];
  semantics: 'AVAILABLE_AFTER_LISTED_DEBITS';
}

export type SupplierOrderStatus = 'ACCEPTED' | 'PENDING' | 'PARTIAL' | 'DELIVERED' | 'REJECTED';

export interface SupplierOrder {
  found: boolean;
  orderId?: string;
  status?: SupplierOrderStatus;
  chargedMinor?: bigint | null;
}

export interface DeliveredResource {
  itemId: string;
  sku: string;
  upstreamAccount: string;
  quotaResource: string;
  validUntil: Date;
  secret: string;
}

// The create carries the quote it was approved against and the exact expected total (R1-08).
// R2-05 connector contract (required of every real connector before review; the fixture models it, nothing
// here describes a real supplier): the supplier must refuse the create without any debit unless quoteRef is
// known, unexpired and bound to the same account, SKU, quantity and currency, the price it would charge now
// equals expectedTotalMinor, and that total is at most maxTotalMinor. A connector that cannot obtain this
// guarantee must not be enabled. A debit above maxTotalMinor reported anyway stops new purchases and sends
// the job to RECONCILE_REVIEW with its hold kept (never settled automatically).
export interface CreateOrder {
  reference: string;
  correlationId: string;
  sku: string;
  quantity: number;
  maxTotalMinor: bigint;
  currency: string;
  quoteRef: string;
  expectedTotalMinor: bigint;
}

// B03 (R5) re-verification of one delivered resource (or an Owner-enrolled MANUAL Source) by its supplier
// reference. Contract required of every real connector before review (nothing here describes a real supplier):
// VALID only when the supplier itself states, for this exact reference, that the resource is still active and
// until when (validUntil) as observed at observedAt; INVALID when the supplier states it is not (revoked, expired,
// unknown reference); any transport error, timeout, malformed or ambiguous answer must throw, which the worker
// records as UNKNOWN. A connector must never report VALID by default. VALID appends renewal evidence capped by the
// realm's maximum evidence age; INVALID/UNKNOWN write no evidence and the Source fails closed for new long sales.
export interface RecheckTarget {
  supplier: string;
  connector: string;
  environment: Environment;
}
export interface ResourceVerification {
  status: 'VALID' | 'INVALID';
  observedAt: Date;
  validUntil: Date | null;
  reason: string | null;
}

export interface ProcurementConnector {
  readonly name: string;
  // True only when the supplier contract guarantees that repeating create with the same reference
  // can never charge twice. Otherwise an unproven create is never repeated.
  readonly idempotentCreate: boolean;
  // How long after the original create that guarantee holds. Recorded on the dispatch marker (R1-05).
  readonly idempotencyWindowSeconds: number;
  // Digest of the effective connector configuration and the endpoint the create goes to. A replay is
  // allowed only to the same revision that received the original create.
  readonly revision: string;
  readonly endpoint: string;
  quote(target: SupplierTarget, sku: string, quantity: number, signal: AbortSignal): Promise<SupplierQuote>;
  balance(target: SupplierTarget, signal: AbortSignal): Promise<SupplierBalance>;
  create(target: SupplierTarget, order: CreateOrder, signal: AbortSignal): Promise<SupplierOrder>;
  lookup(target: SupplierTarget, reference: string, signal: AbortSignal): Promise<SupplierOrder>;
  deliveries(target: SupplierTarget, reference: string, signal: AbortSignal):
    Promise<{ resources: DeliveredResource[]; complete: boolean }>;
  verify(target: RecheckTarget, reference: string, signal: AbortSignal): Promise<ResourceVerification>;
  // Read-only listing of what the supplier sells (Task 3.8). Never purchases.
  catalog(target: CatalogTarget, signal: AbortSignal): Promise<SupplierCatalog>;
}

// The supplier may or may not have acted. Callers must look up, never create again.
export class UncertainOutcome extends Error {
  constructor(readonly reason: string) { super('Supplier outcome uncertain: ' + reason); }
}
// The supplier definitively refused without charging.
export class DefinitiveRejection extends Error {
  constructor(readonly reason: string) { super('Supplier rejected: ' + reason); }
}
// Read failures are retried a bounded number of times.
export class ReadFailure extends Error {
  constructor(readonly reason: string, readonly retryable = true) { super('Supplier read failed: ' + reason); }
}

const reference = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
// Supplier free text never leaves the connector: rejection reasons map to a fixed vocabulary (R1-11).
const rejectionReasons = new Set(['OUT_OF_STOCK', 'INSUFFICIENT_FUNDS', 'QUOTE_EXPIRED', 'QUOTE_MISMATCH', 'INVALID_REQUEST']);
export const rejectionCode = (raw: unknown) => typeof raw === 'string' && rejectionReasons.has(raw) ? raw : 'SUPPLIER_REJECTED';
// Supplier statements about a resource map to a fixed vocabulary as well.
const invalidReasons = new Set(['NOT_FOUND', 'REVOKED', 'EXPIRED', 'SUSPENDED']);
export const invalidCode = (raw: unknown) => typeof raw === 'string' && invalidReasons.has(raw) ? raw : 'SUPPLIER_INVALID';
export const connectorRevision = (config: Record<string, unknown>) =>
  createHash('sha256').update(JSON.stringify(config, Object.keys(config).sort())).digest('hex');
const currency = /^[A-Z][A-Z0-9]{2,7}$/;

function minor(value: unknown, field: string, allowNegative = false): bigint {
  if (typeof value !== 'string' || !(allowNegative ? /^-?(0|[1-9][0-9]{0,17})$/ : /^(0|[1-9][0-9]{0,17})$/).test(value)) {
    throw new ReadFailure('INVALID_' + field, false);
  }
  return BigInt(value);
}
function date(value: unknown, field: string) {
  const parsed = typeof value === 'string' ? new Date(value) : new Date(NaN);
  if (Number.isNaN(parsed.getTime())) throw new ReadFailure('INVALID_' + field, false);
  return parsed;
}
function text(value: unknown, pattern: RegExp, field: string) {
  if (typeof value !== 'string' || !pattern.test(value)) throw new ReadFailure('INVALID_' + field, false);
  return value;
}
const catalogText = /^[^\u0000-\u001f\u007f]{1,160}$/u;
const category = /^[^\u0000-\u001f\u007f]{1,80}$/u;
function quantity(value: unknown, field: string, fallback: number) {
  if (value === undefined || value === null) return fallback;
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > 1000) throw new ReadFailure('INVALID_' + field, false);
  return value as number;
}
// Review M6: only a real boolean (or nothing, meaning available) is accepted; "false" as text is malformed.
function availability(value: unknown) {
  if (value === undefined || value === null) return true;
  if (typeof value !== 'boolean') throw new ReadFailure('INVALID_AVAILABLE', false);
  return value;
}
export function catalogItems(raw: unknown): SupplierCatalogItem[] {
  if (!Array.isArray(raw) || raw.length > 2000) throw new ReadFailure('INVALID_CATALOG', false);
  const seen = new Set<string>();
  return raw.map((item: any) => {
    const code = text(item?.code, reference, 'CODE');
    if (seen.has(code)) throw new ReadFailure('DUPLICATE_CODE', false);
    seen.add(code);
    const scale = item.minorScale;
    if (!Number.isInteger(scale) || scale < 0 || scale > 8) throw new ReadFailure('INVALID_SCALE', false);
    const min = quantity(item.minQuantity, 'MIN_QUANTITY', 1), max = quantity(item.maxQuantity, 'MAX_QUANTITY', 1000);
    if (max < min) throw new ReadFailure('INVALID_QUANTITY_RANGE', false);
    return {
      code, category: text(typeof item.category === 'string' ? item.category.trim() : undefined, category, 'CATEGORY'),
      title: text(typeof item.title === 'string' ? item.title.trim() : undefined, catalogText, 'TITLE'),
      unitMinor: minor(item.unitMinor, 'UNIT'), currency: text(item.currency, currency, 'CURRENCY'), minorScale: scale,
      minQuantity: min, maxQuantity: max, available: availability(item.available),
    };
  });
}
const statuses: SupplierOrderStatus[] = ['ACCEPTED', 'PENDING', 'PARTIAL', 'DELIVERED', 'REJECTED'];
function order(body: any): SupplierOrder {
  if (!body || body.found === false) return { found: false };
  const status = body.status as SupplierOrderStatus;
  if (!statuses.includes(status)) throw new ReadFailure('INVALID_STATUS', false);
  return {
    found: true, orderId: text(body.orderId, reference, 'ORDER'), status,
    chargedMinor: body.chargedMinor === null || body.chargedMinor === undefined ? null : minor(body.chargedMinor, 'CHARGE'),
  };
}

function loopback(raw: string) {
  const url = new URL(raw);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    || url.username || url.password) throw new Error('Fixture connector must use a loopback http URL');
  return url.href.replace(/\/$/, '');
}

// Test/QA fixture: a local HTTP server with a command ledger (test/fixtures/procurement-supplier.cjs).
export class FixtureHttpConnector implements ProcurementConnector {
  readonly name: string;
  readonly idempotentCreate: boolean;
  readonly idempotencyWindowSeconds: number;
  readonly revision: string;
  readonly endpoint: string;
  private readonly base: string;
  constructor(name: string, baseUrl: string, idempotentCreate: boolean, idempotencyWindowSeconds = idempotentCreate ? 3600 : 0) {
    if (!Number.isInteger(idempotencyWindowSeconds) || idempotencyWindowSeconds < 0 || idempotencyWindowSeconds > 604800) {
      throw new Error('Invalid idempotency window');
    }
    this.name = name;
    this.base = loopback(baseUrl);
    this.endpoint = this.base;
    this.idempotentCreate = idempotentCreate;
    this.idempotencyWindowSeconds = idempotentCreate ? idempotencyWindowSeconds : 0;
    this.revision = connectorRevision({ kind: 'fixture-http', name, baseUrl: this.base, idempotentCreate,
      idempotencyWindowSeconds: this.idempotencyWindowSeconds });
  }
  private guard(target: { environment: Environment }) {
    if (target.environment !== 'FIXTURE') throw new ReadFailure('FIXTURE_CONNECTOR_REQUIRES_FIXTURE_ENVIRONMENT', false);
  }
  private async request(method: string, path: string, body: unknown, signal: AbortSignal) {
    const response = await fetch(this.base + path, {
      method, signal, redirect: 'error',
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let parsed: any = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
    return { status: response.status, body: parsed };
  }
  private async read(method: string, path: string, body: unknown, signal: AbortSignal) {
    let result;
    try { result = await this.request(method, path, body, signal); }
    catch { throw new ReadFailure('TRANSPORT'); }
    if (result.status >= 500 || result.status === 429) throw new ReadFailure('HTTP_' + result.status);
    return result;
  }
  async quote(target: SupplierTarget, sku: string, quantity: number, signal: AbortSignal): Promise<SupplierQuote> {
    this.guard(target);
    const { status, body } = await this.read('POST', '/quote', { account: target.account, sku, quantity }, signal);
    if (status !== 200) throw new ReadFailure('QUOTE_' + status, false);
    return {
      unitMinor: minor(body.unitMinor, 'UNIT'), feeMinor: minor(body.feeMinor, 'FEE'),
      discountMinor: minor(body.discountMinor, 'DISCOUNT'), totalMinor: minor(body.totalMinor, 'TOTAL'),
      currency: text(body.currency, currency, 'CURRENCY'), quoteRef: text(body.quoteRef, reference, 'QUOTE_REF'),
      observedAt: date(body.observedAt, 'OBSERVED'), expiresAt: date(body.expiresAt, 'EXPIRES'),
      validitySeconds: Number.isInteger(body.validitySeconds) && body.validitySeconds > 0 && body.validitySeconds <= 31622400
        ? body.validitySeconds : null,
    };
  }
  async balance(target: SupplierTarget, signal: AbortSignal): Promise<SupplierBalance> {
    this.guard(target);
    const { status, body } = await this.read('GET', '/balance?wallet=' + encodeURIComponent(target.wallet), undefined, signal);
    if (status !== 200 || !Array.isArray(body.reflectedReferences)) throw new ReadFailure('BALANCE_' + status, false);
    return {
      availableMinor: minor(body.availableMinor, 'AVAILABLE', true), currency: text(body.currency, currency, 'CURRENCY'),
      observedAt: date(body.observedAt, 'OBSERVED'),
      reflectedReferences: body.reflectedReferences.map((value: unknown) => text(value, reference, 'REFLECTED')),
      semantics: 'AVAILABLE_AFTER_LISTED_DEBITS',
    };
  }
  async create(target: SupplierTarget, input: CreateOrder, signal: AbortSignal): Promise<SupplierOrder> {
    this.guard(target);
    let result;
    try {
      result = await this.request('POST', '/orders', {
        reference: input.reference, correlationId: input.correlationId, account: target.account, wallet: target.wallet,
        sku: input.sku, quantity: input.quantity, maxTotalMinor: input.maxTotalMinor.toString(), currency: input.currency,
        quoteRef: input.quoteRef, expectedTotalMinor: input.expectedTotalMinor.toString(),
      }, signal);
    } catch { throw new UncertainOutcome('TRANSPORT'); }
    if (result.status === 422 && result.body?.rejected === true) throw new DefinitiveRejection(rejectionCode(result.body.reason));
    if (result.status !== 200 && result.status !== 201 && result.status !== 409) throw new UncertainOutcome('HTTP_' + result.status);
    try { return order(result.body); } catch { throw new UncertainOutcome('MALFORMED_RESPONSE'); }
  }
  async lookup(target: SupplierTarget, ref: string, signal: AbortSignal): Promise<SupplierOrder> {
    this.guard(target);
    const { status, body } = await this.read('GET', '/orders/' + encodeURIComponent(ref), undefined, signal);
    if (status === 404) return { found: false };
    if (status !== 200) throw new ReadFailure('LOOKUP_' + status, false);
    return order(body);
  }
  async deliveries(target: SupplierTarget, ref: string, signal: AbortSignal) {
    this.guard(target);
    const { status, body } = await this.read('GET', '/orders/' + encodeURIComponent(ref) + '/items', undefined, signal);
    if (status !== 200 || !Array.isArray(body.items)) throw new ReadFailure('DELIVERIES_' + status, false);
    const resources: DeliveredResource[] = body.items.map((item: any) => ({
      itemId: text(item.itemId, reference, 'ITEM'), sku: text(item.sku, /^.{1,128}$/s, 'SKU'),
      upstreamAccount: text(item.upstreamAccount, reference, 'ACCOUNT'), quotaResource: text(item.quotaResource, reference, 'QUOTA'),
      validUntil: date(item.validUntil, 'VALID_UNTIL'), secret: text(item.secret, /^[\x21-\x7e]{1,8192}$/, 'SECRET'),
    }));
    return { resources, complete: body.complete === true };
  }
  async verify(target: RecheckTarget, ref: string, signal: AbortSignal): Promise<ResourceVerification> {
    this.guard(target);
    const { status, body } = await this.read('GET', '/items/' + encodeURIComponent(text(ref, reference, 'REFERENCE')) + '/verify',
      undefined, signal);
    if (status === 404) return { status: 'INVALID', observedAt: new Date(), validUntil: null, reason: 'NOT_FOUND' };
    if (status !== 200 || !body || (body.status !== 'VALID' && body.status !== 'INVALID')) throw new ReadFailure('VERIFY_' + status, false);
    if (body.status === 'INVALID') return { status: 'INVALID', observedAt: date(body.observedAt, 'OBSERVED'), validUntil: null,
      reason: invalidCode(body.reason) };
    return { status: 'VALID', observedAt: date(body.observedAt, 'OBSERVED'), validUntil: date(body.validUntil, 'VALID_UNTIL'), reason: null };
  }
  async catalog(target: CatalogTarget, signal: AbortSignal): Promise<SupplierCatalog> {
    this.guard(target);
    const { status, body } = await this.read('GET', '/catalog', undefined, signal);
    if (status !== 200 || !body) throw new ReadFailure('CATALOG_' + status, false);
    return { items: catalogItems(body.items), observedAt: date(body.observedAt, 'OBSERVED') };
  }
}

// Placeholder for a real supplier. Every call fails closed until a reviewed implementation exists.
export class UnconfiguredConnector implements ProcurementConnector {
  readonly idempotentCreate = false;
  readonly idempotencyWindowSeconds = 0;
  readonly revision: string;
  readonly endpoint = 'unconfigured';
  constructor(readonly name: string) { this.revision = connectorRevision({ kind: 'unconfigured', name }); }
  private fail(): never { throw new ReadFailure('CONNECTOR_NOT_IMPLEMENTED', false); }
  quote(): Promise<SupplierQuote> { this.fail(); }
  balance(): Promise<SupplierBalance> { this.fail(); }
  create(): Promise<SupplierOrder> { throw new DefinitiveRejection('CONNECTOR_NOT_IMPLEMENTED'); }
  lookup(): Promise<SupplierOrder> { this.fail(); }
  deliveries(): Promise<{ resources: DeliveredResource[]; complete: boolean }> { this.fail(); }
  verify(): Promise<ResourceVerification> { this.fail(); }
  catalog(): Promise<SupplierCatalog> { this.fail(); }
}

// PROCUREMENT_CONNECTORS='{"fixture":{"kind":"fixture-http","baseUrl":"http://127.0.0.1:3171","idempotentCreate":false}}'
export class ConnectorRegistry {
  private readonly connectors = new Map<string, ProcurementConnector>();
  constructor(env: NodeJS.ProcessEnv = process.env) {
    let config: Record<string, any> = {};
    try { config = JSON.parse(env.PROCUREMENT_CONNECTORS || '{}'); }
    catch { throw new Error('Invalid PROCUREMENT_CONNECTORS'); }
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Invalid PROCUREMENT_CONNECTORS');
    for (const [name, entry] of Object.entries(config)) {
      if (!/^[a-z][a-z0-9_-]{0,39}$/.test(name) || !entry || typeof entry !== 'object') throw new Error('Invalid PROCUREMENT_CONNECTORS');
      if (entry.kind === 'fixture-http') {
        const window = entry.idempotencyWindowSeconds === undefined ? undefined : Number(entry.idempotencyWindowSeconds);
        this.connectors.set(name, new FixtureHttpConnector(name, String(entry.baseUrl), entry.idempotentCreate === true, window));
      } else throw new Error('Unsupported procurement connector kind');
    }
  }
  get(name: string): ProcurementConnector {
    return this.connectors.get(name) ?? new UnconfiguredConnector(name);
  }
  get configured() { return [...this.connectors.keys()]; }
}
