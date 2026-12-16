import { setTimeout as delay } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import {
  DefinitiveRejection, ReadFailure, UncertainOutcome, rejectionCode,
  type CatalogTarget, type CreateOrder, type Environment, type ProcurementConnector,
  type RecheckTarget, type SupplierTarget,
} from '../connector.js';
import { TransportFailure, type OperationName, type ProfileTransport, type SecretResolver } from './contract.js';
import { canonicalDigest, deriveCatalogQuote, mapResponse, renderRequest, validateProfile,
  type OperationInputs, type OperationResult } from './engine/index.js';
import { selectEndpoint } from './engine/request.js';

export interface ProfilePin {
  name: string;
  revisionId: string;
  document: unknown;
  digest: string;
  secretRef: string;
  environment: Environment;
}

export interface ProfiledConnectorOptions extends ProfilePin {
  transport: ProfileTransport;
  secrets: SecretResolver;
  clock?: () => Date;
  sleep?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  beforeAttempt?: BeforeAttempt;
  testOnlyLoopbackHttp?: true;
}

export type BeforeAttempt = (operation: OperationName, attempt: number, signal: AbortSignal) => Promise<void> | void;

export interface DeliveryOrder {
  orderId: string;
  quantity: number;
  sku: string;
  upstreamAccount: string;
  deliverySuppressed: boolean;
}

export class SupplierCredentialRejected extends DefinitiveRejection {
  readonly credentialRejected = true;
  constructor() { super('INVALID_REQUEST'); }
}

export class ReviewRequiredOutcome extends UncertainOutcome {
  readonly reviewRequired = true;
}

const readOnlyOperations = new Set<OperationName>(['catalog', 'balance', 'lookup', 'deliveries', 'verify']);
const retryableTransport = new Set(['TIMEOUT', 'CONNECT', 'DNS']);
type Success<K extends OperationName> = Extract<OperationResult<K>, { kind: 'success' }>;
type CallTarget = CatalogTarget & { account?: string; wallet?: string };
type AttemptOptions = {
  beforeAttempt?: BeforeAttempt;
  onStatus?: (status: number) => void;
  onLookupBody?: (body: unknown) => void;
};

export function assertProfileDigest(document: unknown, digest: string) {
  let actual;
  try { actual = canonicalDigest(document); }
  catch { throw new ReadFailure('INVALID_PROFILE', false); }
  if (actual !== digest) throw new ReadFailure('PROFILE_DIGEST_MISMATCH', false);
}

function validatePin(options: ProfiledConnectorOptions) {
  if (options.testOnlyLoopbackHttp) {
    if (options.environment !== 'FIXTURE' || process.env.NODE_ENV === 'production'
      || process.env.PROCUREMENT_ALLOW_TEST_TRANSPORT !== '1') {
      throw new ReadFailure('TEST_TRANSPORT_DISABLED', false);
    }
    // The engine keeps its production HTTPS rules. Validate the test copy with a
    // reserved HTTPS surrogate, then use the original loopback transport target.
    const copy = structuredClone(options.document) as { transport?: { baseUrl?: string; allowedHosts?: string[] } };
    const target = copy?.transport;
    const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})(\/[A-Za-z0-9._~/-]*)?$/.exec(target?.baseUrl ?? '');
    if (!match || Number(match[1]) > 65535 || target?.allowedHosts?.length !== 1 || target.allowedHosts[0] !== '127.0.0.1') {
      throw new ReadFailure('INVALID_PROFILE', false);
    }
    const original = { ...target, baseUrl: target.baseUrl!, allowedHosts: ['127.0.0.1'] };
    target.baseUrl = 'https://fixture.invalid' + (match[2] ?? '');
    target.allowedHosts = ['fixture.invalid'];
    const validation = validateProfile(copy);
    if (!validation.ok) throw new ReadFailure('INVALID_PROFILE', false);
    assertProfileDigest(options.document, options.digest);
    return { ...validation, transport: { ...validation.profile.transport, ...original } };
  }
  const validation = validateProfile(options.document);
  if (!validation.ok) throw new ReadFailure('INVALID_PROFILE', false);
  if (validation.digest !== options.digest) throw new ReadFailure('PROFILE_DIGEST_MISMATCH', false);
  return { ...validation, transport: validation.profile.transport };
}

function abortable<T>(signal: AbortSignal, run: () => Promise<T> | T): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new ReadFailure('ABORTED', false)); return; }
    const abort = () => reject(new ReadFailure('ABORTED', false));
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve().then(() => {
      if (signal.aborted) throw new ReadFailure('ABORTED', false);
      return run();
    }).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

/** Shared execution pipeline. ReadOnlyExecutor keeps its instance private. */
export class ProfileOperations {
  readonly #options: ProfiledConnectorOptions;
  readonly #readOnly: boolean;
  readonly #transportTarget: ReturnType<typeof validatePin>['transport'];
  readonly profile: ReturnType<typeof validatePin>['profile'];
  readonly capabilities: ReturnType<typeof validatePin>['capabilities'];
  readonly endpoint: string;
  readonly clock: () => Date;

  constructor(options: ProfiledConnectorOptions, readOnly = false) {
    const pin = validatePin(options);
    this.#options = { ...options };
    this.#readOnly = readOnly;
    this.#transportTarget = pin.transport;
    this.profile = pin.profile;
    this.capabilities = pin.capabilities;
    this.endpoint = new URL(pin.transport.baseUrl).href.replace(/\/$/, '');
    this.clock = options.clock ?? (() => new Date());
  }

  async run<K extends OperationName>(operation: K, target: CallTarget, inputs: OperationInputs, caller: AbortSignal,
    { beforeAttempt = this.#options.beforeAttempt, onStatus, onLookupBody }: AttemptOptions = {}): Promise<Success<K>> {
    if (this.#readOnly && !readOnlyOperations.has(operation)) throw new ReadFailure('READ_ONLY_OPERATION', false);
    const create = operation === 'create';
    const invalid = (reason: string) => create ? new DefinitiveRejection('INVALID_REQUEST') : new ReadFailure(reason, false);
    const { name, environment, secretRef, secrets, transport, sleep = delayWithSignal } = this.#options;
    if (target.environment !== environment || target.connector !== name) throw invalid('PROFILE_TARGET_MISMATCH');
    const signal = AbortSignal.any([caller, AbortSignal.timeout(30_000)]);
    const deadline = performance.now() + 30_000;
    let request;
    let mappedInputs;
    try {
      const endpoint = selectEndpoint(this.profile, operation, inputs);
      const supplied = { account: target.account, wallet: target.wallet, ...inputs };
      mappedInputs = Object.fromEntries(Object.entries(supplied).filter(([key, value]) =>
        value !== undefined && Object.hasOwn(endpoint.inputs, key))) as OperationInputs;
      request = renderRequest(this.profile, operation, mappedInputs);
      request.auth.secretRef = secretRef;
    } catch { throw invalid('INVALID_REQUEST'); }

    for (let attempt = 1; ; attempt++) {
      if (signal.aborted) throw invalid('ABORTED');
      let secret;
      try {
        secret = await abortable(signal, () => secrets.resolve(secretRef, {
          supplier: target.supplier, account: target.account ?? '', environment,
          host: new URL(this.endpoint).hostname, operation,
        }));
      } catch { throw invalid(signal.aborted ? 'ABORTED' : 'SECRET_UNAVAILABLE'); }
      await abortable(signal, () => beforeAttempt?.(operation, attempt, signal));

      let failure: ReadFailure | UncertainOutcome;
      let retryable = false;
      let retryAfter = 0;
      let response;
      try {
        const remaining = Math.max(1, Math.floor(deadline - performance.now()));
        response = await abortable(signal, () => transport.send({
          ...this.#transportTarget, allowedHosts: [...this.#transportTarget.allowedHosts],
          totalTimeoutMs: Math.min(this.#transportTarget.totalTimeoutMs, remaining),
          connectTimeoutMs: Math.min(this.#transportTarget.connectTimeoutMs, remaining),
        }, request, secret, signal));
      } catch (error) {
        const kind = error instanceof TransportFailure ? error.kind : signal.aborted ? 'ABORTED' : 'TRANSPORT';
        if (create) {
          if (error instanceof TransportFailure && !error.sent && (kind === 'DESTINATION_REJECTED' || kind === 'DNS')) {
            throw new DefinitiveRejection('INVALID_REQUEST');
          }
          throw new UncertainOutcome(kind);
        }
        retryable = retryableTransport.has(kind);
        failure = new ReadFailure(kind, retryable);
      }
      if (response) {
        onStatus?.(response.status);
        const result = mapResponse(this.profile, operation, response, { now: this.clock(), inputs: mappedInputs });
        switch (result.kind) {
          case 'success':
            if (operation === 'lookup') onLookupBody?.(response.body);
            return result;
          case 'definitiveRejection':
            throw result.credentialRejected ? new SupplierCredentialRejected()
              : new DefinitiveRejection(rejectionCode(result.reason));
          case 'uncertain':
            if (result.reviewRequired) throw new ReviewRequiredOutcome(result.reason);
            retryable = response.status >= 500 && response.status <= 599;
            failure = new UncertainOutcome(result.reason);
            break;
          case 'readFailure':
            retryable = result.retryable;
            failure = new ReadFailure(result.reason, retryable);
            break;
        }
        retryAfter = Math.min(10, Math.max(0, response.retryAfterSeconds ?? 0)) * 1000;
      }
      const backoff = Math.max(retryAfter, 200 * 2 ** (attempt - 1) * (1 + Math.random() / 2));
      if (create || attempt === 3 || !retryable || performance.now() + backoff >= deadline) throw failure!;
      await abortable(signal, () => sleep(backoff, signal));
    }
  }

  lookup(target: CallTarget, key: { reference: string } | { orderId: string }, signal: AbortSignal,
    options?: AttemptOptions) {
    const mode = 'orderId' in key ? 'ORDER_ID' : 'REFERENCE';
    if (!this.profile.operations.lookup?.[mode]) throw new ReadFailure('LOOKUP_UNSUPPORTED', false);
    return this.run('lookup', target, key, signal, options);
  }
}

const delayWithSignal = (ms: number, signal: AbortSignal) => delay(ms, undefined, { signal });

export class ProfiledConnector implements ProcurementConnector {
  readonly #operations: ProfileOperations;
  readonly name: string;
  readonly revisionId: string;
  readonly revision: string;
  readonly endpoint: string;
  readonly idempotentCreate: boolean;
  readonly idempotencyWindowSeconds: number;

  constructor(options: ProfiledConnectorOptions) {
    this.#operations = new ProfileOperations(options);
    this.name = options.name;
    this.revisionId = options.revisionId;
    this.revision = options.digest;
    this.endpoint = this.#operations.endpoint;
    this.idempotentCreate = this.#operations.capabilities.createDeduplicates;
    this.idempotencyWindowSeconds = this.#operations.capabilities.idempotencyWindowSeconds;
  }

  async catalog(target: CatalogTarget, signal: AbortSignal, beforeAttempt?: BeforeAttempt) {
    return (await this.#operations.run('catalog', target, {}, signal, { beforeAttempt })).value;
  }

  async balance(target: SupplierTarget, signal: AbortSignal, beforeAttempt?: BeforeAttempt) {
    return (await this.#operations.run('balance', target, {}, signal, { beforeAttempt })).value;
  }

  async quote(target: SupplierTarget, sku: string, quantity: number, signal: AbortSignal, beforeAttempt?: BeforeAttempt) {
    const { capabilities, profile, clock } = this.#operations;
    if (capabilities.quote === 'NATIVE') {
      return (await this.#operations.run('quote', target, { sku, quantity }, signal, { beforeAttempt })).value;
    }
    if (capabilities.quote !== 'CATALOG_CEILING') throw new ReadFailure('QUOTE_UNSUPPORTED', false);
    const catalog = await this.catalog(target, signal, beforeAttempt);
    const item = catalog.items.find(row => row.code === sku);
    if (!item?.available || !Number.isSafeInteger(quantity) || quantity < item.minQuantity || quantity > item.maxQuantity) {
      throw new ReadFailure('SKU_NOT_AVAILABLE', false);
    }
    try { return deriveCatalogQuote(profile, catalog, sku, quantity, clock()); }
    catch { throw new ReadFailure('INVALID_QUOTE', false); }
  }

  async create(target: SupplierTarget, order: CreateOrder, signal: AbortSignal, beforeAttempt?: BeforeAttempt) {
    if (order.currency !== this.#operations.capabilities.currency) throw new DefinitiveRejection('QUOTE_MISMATCH');
    const result = await this.#operations.run('create', target, order, signal, { beforeAttempt });
    return result.deliverySuppressed === undefined ? result.value : { ...result.value, deliverySuppressed: result.deliverySuppressed };
  }

  // Recover an ambiguous create by client reference when supported. Once a
  // supplier order ID is persisted, prefer lookupByOrderId if that mode exists.
  async lookup(target: SupplierTarget, reference: string, signal: AbortSignal, beforeAttempt?: BeforeAttempt) {
    const result = await this.#operations.lookup(target, { reference }, signal, { beforeAttempt });
    return result.deliverySuppressed === undefined ? result.value : { ...result.value, deliverySuppressed: result.deliverySuppressed };
  }

  async lookupByOrderId(target: SupplierTarget, orderId: string, signal: AbortSignal, beforeAttempt?: BeforeAttempt) {
    const result = await this.#operations.lookup(target, { orderId }, signal, { beforeAttempt });
    return result.deliverySuppressed === undefined ? result.value : { ...result.value, deliverySuppressed: result.deliverySuppressed };
  }

  async deliveriesForOrder(target: SupplierTarget, order: DeliveryOrder, signal: AbortSignal, beforeAttempt?: BeforeAttempt) {
    return (await this.#operations.run('deliveries', target, order, signal, { beforeAttempt })).value;
  }

  async deliveries(target: SupplierTarget, reference: string, signal: AbortSignal, beforeAttempt?: BeforeAttempt) {
    const budget = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
    let body: unknown;
    const result = await this.#operations.lookup(target, { reference }, budget, {
      beforeAttempt, onLookupBody: value => { body = value; },
    });
    const { orderId, status } = result.value;
    if (!orderId || status === 'REJECTED' || result.deliverySuppressed === true) return { resources: [], complete: false };
    // Sky's compatibility route recovers the order context from the same
    // response that passed the engine's exact REFERENCE match.
    type OrderRow = { id?: unknown; requestId?: unknown; productId?: unknown; variantId?: unknown; quantity?: number };
    const rows = (body as { orders?: OrderRow[] } | undefined)?.orders;
    const row = Array.isArray(rows) ? rows.find(item => item?.id === orderId && item?.requestId === reference) : undefined;
    const skuPart = /^[A-Za-z0-9][A-Za-z0-9._-]{0,126}$/;
    if (this.#operations.profile.operations.deliveries?.request.path !== '/pool-keys'
      || !row || typeof row.productId !== 'string' || !skuPart.test(row.productId)
      || (row.variantId !== undefined && (typeof row.variantId !== 'string' || !skuPart.test(row.variantId)))
      || typeof row.quantity !== 'number' || !Number.isSafeInteger(row.quantity) || row.quantity < 1
      || result.deliverySuppressed !== false) {
      if (status === 'PENDING') return { resources: [], complete: false };
      throw new ReadFailure('DELIVERY_CONTEXT_UNAVAILABLE', false);
    }
    const sku = row.variantId === undefined ? row.productId : row.productId + ':' + row.variantId;
    return this.deliveriesForOrder(target, { orderId, quantity: row.quantity, sku,
      upstreamAccount: target.account, deliverySuppressed: false }, budget, beforeAttempt);
  }

  async verify(target: RecheckTarget, reference: string, signal: AbortSignal, beforeAttempt?: BeforeAttempt) {
    return (await this.#operations.run('verify', target, { resourceRef: reference }, signal, { beforeAttempt })).value;
  }
}
