import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import {
  ConnectorRegistry, DefinitiveRejection, ReadFailure, UncertainOutcome,
  type DeliveredResource, type Environment, type ProcurementConnector, type RecheckTarget, type ResourceVerification,
  type SupplierBalance, type SupplierOrder, type SupplierQuote, type SupplierTarget,
} from './connector.js';
import type { OperationName } from './profile/contract.js';
import {
  ProfiledConnector, ReviewRequiredOutcome, SupplierCredentialRejected,
  type BeforeAttempt, type ProfilePin, type ProfiledConnectorOptions,
} from './profile/profiled-connector.js';
import { ReadOnlyExecutor } from './profile/read-only.js';
import { createProfileTransport } from './profile/registry.js';
import type { SourceCredentials } from '../sources/credentials.js';

export interface WorkerOptions {
  workerId: string;
  version: string;
  host: string;
  leaseSeconds: number;
  pollMs: number;
  callTimeoutMs: number;
  readRetries: number;
  baseBackoffMs: number;
  maxBackoffMs: number;
  lookupLimit: number;
  heartbeatMs: number;
  graceMs: number;
  // Task 3.10: builds the read-only executor for pinned catalog reads, Source rechecks and connection tests.
  // Defaults to the production transport and file secret resolver.
  readOnly?: (pin: ProfilePin & { beforeAttempt?: BeforeAttempt }) => ReadOnlyExecutor;
}

// Task 3.10: a registry that can also build connectors from a pinned profile revision.
type PinningRegistry = ConnectorRegistry & { forRevision?: (pin: ProfilePin) => ProfiledConnector };

// procurement_job_connector: the job's connector contract (pinned profile revision or the legacy registry).
interface JobPin {
  jobId: string;
  pinned: boolean;
  bindingId?: string;
  revisionId?: string;
  digest?: string;
  credentialVersion?: string | null;
  capabilities?: { currency: string; minorScale: number };
  document?: unknown;
  secretRef?: string;
  environment?: Environment;
  scope?: 'READ' | 'CREATE';
  bindingState?: 'ACTIVE' | 'REVOKED';
  approved?: { read: boolean; create: boolean };
  walletId: string;
  native: { currency: string; scale: number } | null;
}

type ProfiledOrder = SupplierOrder & { deliverySuppressed?: boolean };

interface DispatchQuote {
  ref: string; totalMinor: string; unitMinor: string; feeMinor: string; discountMinor: string; currency: string; expiresAt: string;
  native?: NativeQuote;
  scale?: number;
}

interface NativeQuote { currency: string; scale: number; unitMinor: string; feeMinor: string; discountMinor: string; totalMinor: string }

// The connector a claimed job uses: always the base interface, plus the profiled connector for pinned jobs.
interface JobConnector {
  base: ProcurementConnector;
  profiled: ProfiledConnector | null;
  pin: JobPin;
}

interface ReadPin {
  bindingId: string; revisionId: string; digest: string; document: unknown; secretRef: string; environment: Environment;
  scope: string; accountId: string; account: string; wallet: string;
}

interface ClaimedTest {
  testId: string;
  // W6 follow-up: QUOTE and CATALOG_SYNC are Admin requests the worker runs so the Admin never contacts a supplier.
  kind: 'CONNECTION' | 'CATALOG_PREVIEW' | 'QUOTE' | 'CATALOG_SYNC';
  environment: Environment;
  revisionId: string;
  digest: string;
  document: unknown;
  secretRef: string;
  target: SupplierTarget;
  quantity: number | null;
  sku: string | null;
  offerCurrency: string | null;
  walletId: string | null;
  native: { currency: string; scale: number } | null;
}

// A refused Admin quote or sync request, with a fixed code (W6 follow-up).
class RequestRefused extends Error {
  constructor(readonly code: string) { super(code); }
}

// Vietnamese, short and plain: shown to the Admin for a refused quote or catalog sync request.
const requestMessages: Record<string, string> = {
  SUPPLIER_UNAVAILABLE: 'Không đọc được từ nhà cung cấp',
  EMERGENCY_CONNECTION_STOP: 'Đang dừng khẩn mọi kết nối',
  CONNECTOR_BINDING_REVOKED: 'Kết nối của tài khoản đã bị thu hồi',
  QUOTE_UNUSABLE: 'Báo giá đã hết hạn',
  CURRENCY_MISMATCH: 'Tiền tệ báo giá không khớp',
  CREDIT_INSUFFICIENT: 'Không đủ coin đã nạp để định giá',
  RESULT_REFUSED: 'Kết quả không hợp lệ',
};

// Vietnamese, short and plain: shown to the Admin in the catalog preview.
const previewMessages: Record<string, string> = {
  RATE_LIMITED: 'Nhà cung cấp đang giới hạn yêu cầu — thử lại sau',
  TIMEOUT: 'Nhà cung cấp không trả lời kịp',
  CONNECT: 'Không kết nối được tới nhà cung cấp',
  DNS: 'Không tìm thấy địa chỉ nhà cung cấp',
  INVALID_REQUEST: 'Khoá API bị từ chối hoặc yêu cầu không hợp lệ',
  INVALID_PROFILE: 'Hồ sơ kết nối không hợp lệ',
  PROFILE_DIGEST_MISMATCH: 'Hồ sơ kết nối đã thay đổi',
  SECRET_UNAVAILABLE: 'Không đọc được khoá API đã cấu hình',
  TEST_TRANSPORT_DISABLED: 'Kết nối thử nghiệm đang tắt',
};
const previewMessage = (code: string) => previewMessages[code] ?? 'Không đọc được danh mục từ nhà cung cấp';

export const defaultWorkerOptions = (env: NodeJS.ProcessEnv = process.env): Omit<WorkerOptions, 'workerId' | 'host' | 'version'> => {
  const int = (name: string, fallback: number, min: number, max: number) => {
    const raw = env[name];
    if (raw === undefined || raw === '') return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < min || value > max) throw new Error('Invalid ' + name);
    return value;
  };
  return {
    leaseSeconds: int('PROCUREMENT_LEASE_SECONDS', 60, 5, 600),
    pollMs: int('PROCUREMENT_POLL_MS', 2000, 50, 60000),
    callTimeoutMs: int('PROCUREMENT_CALL_TIMEOUT_MS', 10000, 100, 120000),
    readRetries: int('PROCUREMENT_READ_RETRIES', 3, 0, 10),
    baseBackoffMs: int('PROCUREMENT_BACKOFF_MS', 1000, 10, 600000),
    maxBackoffMs: int('PROCUREMENT_MAX_BACKOFF_MS', 300000, 100, 3600000),
    lookupLimit: int('PROCUREMENT_LOOKUP_LIMIT', 30, 1, 10000),
    heartbeatMs: int('PROCUREMENT_HEARTBEAT_MS', 5000, 100, 60000),
    graceMs: int('PROCUREMENT_GRACE_MS', 20000, 100, 600000),
  };
};

interface ClaimedJob {
  jobId: string;
  fencing: string;
  action: 'DISPATCH' | 'RECONCILE';
  state: string;
  reference: string;
  correlationId: string;
  quantity: number;
  maxTotalMinor: string;
  currency: string;
  lookupAttempts: number;
  dispatchQuote?: DispatchQuote | null;
  target: SupplierTarget & { emergencyStop: boolean };
  offer: { id: string; sku: string; currency: string };
  replay?: boolean;
  credentialVersion?: string | null;
  credentialRotated?: boolean;
  supplierOrderId?: string | null;
  // Task 3.10: refund-suppression flag of the latest order read (profiled connectors).
  deliverySuppressed?: boolean;
}

// B03 (R5): one claimed Source re-verification.
interface ClaimedRecheck {
  sourceId: string;
  attemptId: string;
  fencing: string;
  profileId: string;
  reference: string;
  sourceType: string;
  target: RecheckTarget;
}

// 'create' is the first send after a fresh dispatch marker, 'replay' repeats it after a not-found lookup (R2-06).
type CallKind = 'quote' | 'balance' | 'create' | 'replay' | 'lookup' | 'deliveries';
// The database refused the next connector call: lease lost, emergency stop or, for a create, any send
// condition that no longer holds (stop-new, deadline, quote, policy, Buyer, caps, idempotency window).
class GateClosed extends Error {
  constructor(readonly reason: string) { super('Connector call blocked: ' + reason); }
}

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>(resolve => {
  if (signal?.aborted) return resolve();
  const timer = setTimeout(done, ms);
  function done() { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); }
  signal?.addEventListener('abort', done, { once: true });
});

// Full jitter exponential backoff.
export function backoff(attempt: number, base: number, max: number, random = Math.random) {
  const ceiling = Math.min(max, base * 2 ** Math.min(attempt, 30));
  return Math.max(base, Math.floor(random() * ceiling));
}

export class ProcurementWorker {
  private stopping = false;
  private readonly stopSignal = new AbortController();
  private readonly hardStop = new AbortController();
  private lastBeat = 0;
  private current: Promise<void> | null = null;

  constructor(private readonly pool: Pool, private readonly registry: PinningRegistry,
    private readonly credentials: SourceCredentials, private readonly approved: () => string[],
    private readonly options: WorkerOptions, private readonly log: (event: string, data?: Record<string, unknown>) => void = () => {}) {}

  private async q<T = any>(sql: string, params: unknown[]): Promise<T> {
    return (await this.pool.query<{ result: T }>(sql, params)).rows[0]?.result as T;
  }

  private signal() {
    return AbortSignal.any([this.hardStop.signal, AbortSignal.timeout(this.options.callTimeoutMs)]);
  }

  async heartbeat(state: 'RUNNING' | 'STOPPING' | 'STOPPED') {
    await this.pool.query('SELECT public.procurement_heartbeat($1,$2,$3,$4,$5)',
      [this.options.workerId, process.pid, this.options.host.slice(0, 255), this.options.version, state]);
    this.lastBeat = Date.now();
  }

  // R1-09: every connector call, including each read retry, passes the database gate first.
  private async gate(job: ClaimedJob, kind: CallKind) {
    const blocked = await this.q<string | null>('SELECT public.procurement_gate($1,$2,$3,$4) AS result',
      [job.jobId, this.options.workerId, job.fencing, kind]);
    if (blocked) throw new GateClosed(blocked);
  }

  // Bounded retries for reads only. Create is never retried here.
  private async read<T>(job: ClaimedJob, what: Exclude<CallKind, 'create' | 'replay'>, call: (signal: AbortSignal) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      await this.gate(job, what);
      try { return await call(this.signal()); }
      catch (error) {
        const retryable = error instanceof ReadFailure ? error.retryable
          : !(error instanceof GateClosed || error instanceof DefinitiveRejection || error instanceof ReviewRequiredOutcome);
        if (!retryable || attempt >= this.options.readRetries || this.hardStop.signal.aborted) throw error;
        this.log('read_retry', { job: job.jobId, what, attempt });
        await sleep(backoff(attempt, this.options.baseBackoffMs, this.options.maxBackoffMs), this.hardStop.signal);
      }
    }
  }

  private observe(job: ClaimedJob, kind: string, payload: Record<string, unknown>) {
    return this.pool.query('SELECT public.procurement_observe($1,$2,$3,$4,$5)',
      [job.jobId, this.options.workerId, job.fencing, kind, JSON.stringify(payload, (_k, v) => typeof v === 'bigint' ? v.toString() : v)]);
  }

  private release(job: ClaimedJob, delayMs: number, reason: string | null) {
    return this.q<boolean>('SELECT public.procurement_release($1,$2,$3,$4,$5) AS result',
      [job.jobId, this.options.workerId, job.fencing, Math.ceil(delayMs / 1000), reason]);
  }

  private extend(job: ClaimedJob) {
    return this.q<boolean>('SELECT public.procurement_extend($1,$2,$3,$4) AS result',
      [job.jobId, this.options.workerId, job.fencing, this.options.leaseSeconds]);
  }

  private retryDelay(job: ClaimedJob) {
    return backoff(job.lookupAttempts, this.options.baseBackoffMs, this.options.maxBackoffMs);
  }

  async claim(): Promise<ClaimedJob | null> {
    return this.q<ClaimedJob | null>('SELECT public.procurement_claim($1,$2) AS result',
      [this.options.workerId, this.options.leaseSeconds]);
  }

  // Task 3.10: a pinned job uses exactly its pinned profile revision; an unpinned job uses the legacy registry.
  private async connectorFor(job: ClaimedJob): Promise<JobConnector> {
    const pin = await this.q<JobPin>('SELECT public.procurement_job_connector($1) AS result', [job.jobId]);
    if (!pin.pinned) return { base: this.registry.get(job.target.connector), profiled: null, pin };
    if (!this.registry.forRevision) throw new ReadFailure('PROFILE_REGISTRY_MISSING', false);
    const profiled = this.registry.forRevision({ name: job.target.connector, revisionId: pin.revisionId!, document: pin.document,
      digest: pin.digest!, secretRef: pin.secretRef!, environment: pin.environment! });
    return { base: profiled, profiled, pin };
  }

  // Every attempt of a profiled call, including the profile's own retries, passes the database gate. For a create
  // this is the last check before the request leaves: binding ACTIVE, scope CREATE, CREATE approval still in force.
  private hook(job: ClaimedJob, connector?: ProfiledConnector | null): BeforeAttempt {
    return async (operation: OperationName) => {
      if (connector && job.credentialVersion) await this.checkCredential(connector, job);
      await this.gate(job, gateKind(operation, job));
    };
  }

  private async checkCredential(connector: ProfiledConnector, job: ClaimedJob) {
    const current = await connector.credentialVersion(job.target).catch(() => null);
    if (!current || current !== job.credentialVersion) {
      job.credentialRotated = true;
      throw new GateClosed('CREDENTIAL_ROTATED');
    }
  }

  private readOnlyFor(pin: ProfilePin, beforeAttempt?: BeforeAttempt): ReadOnlyExecutor {
    if (this.options.readOnly) return this.options.readOnly({ ...pin, beforeAttempt });
    const options: ProfiledConnectorOptions = { ...createProfileTransport(process.env), ...pin, beforeAttempt };
    return new ReadOnlyExecutor(options);
  }

  // The supplier refused the account credential: emergency alert and stop of new purchases (Admin replaces the key).
  private async credentialRejected(job: ClaimedJob) {
    this.log('credential_rejected', { job: job.jobId });
    await this.q('SELECT public.procurement_credential_rejected($1,$2,$3) AS result', [job.jobId, this.options.workerId, job.fencing]);
  }

  // A possibly-sent job goes to RECONCILE_REVIEW with its holds; anything else just waits.
  private async review(job: ClaimedJob, why: string) {
    const reason = /^[A-Z0-9_]{1,80}$/.test(why) ? why : 'REVIEW_REQUIRED';
    this.log('review', { job: job.jobId, reason });
    const moved = await this.q<boolean>('SELECT public.procurement_job_review($1,$2,$3,$4) AS result',
      [job.jobId, this.options.workerId, job.fencing, reason]);
    if (!moved) await this.release(job, this.retryDelay(job), reason);
  }

  async process(job: ClaimedJob) {
    this.log('claimed', { job: job.jobId, action: job.action, state: job.state, fencing: job.fencing });
    let connector: JobConnector;
    try { connector = await this.connectorFor(job); }
    catch (error) {
      // The pinned revision cannot be loaded, so nothing is sent. An unsent dispatch stops (PRE_DISPATCH_*); a
      // possibly-sent job looks again later and reaches review through its deadline.
      const reason = reasonOf(error);
      this.log('connector_unavailable', { job: job.jobId, reason });
      await this.release(job, this.retryDelay(job), (job.action === 'DISPATCH' ? 'PRE_DISPATCH_' : 'CONNECTOR_') + reason);
      return;
    }
    job.credentialVersion = connector.pin.credentialVersion;
    if (job.action === 'DISPATCH') {
      const outcome = await this.dispatch(connector, job);
      if (outcome !== 'RECONCILE') return;
    }
    await this.reconcile(connector, job);
  }

  // Ends the dispatch attempt after a refused prepare_dispatch (precheck or full).
  private async refused(job: ClaimedJob, prepared: { ok: boolean; reason?: string; final?: boolean }) {
    this.log('dispatch_blocked', { job: job.jobId, reason: prepared.reason });
    if (!prepared.final && prepared.reason !== 'LEASE_LOST') await this.release(job, this.retryDelay(job), prepared.reason ?? null);
  }

  // Task 3.10: a native (coin) quote becomes a VND quote at the FIFO cost of the coin it would spend. The VND
  // total is exact; the unit is its floor per item and the rounding remainder is a fee, so
  // unit × quantity + fee − discount = total holds and the existing VND checks apply unchanged. The native
  // breakdown travels along as evidence and is what the create sends. Null when the lots cannot cover it.
  private async nativeQuote(job: ClaimedJob, walletId: string, scale: number, quote: SupplierQuote): Promise<DispatchQuote | null> {
    const valued = await this.q<{ ok: boolean; vndMinor?: string; availableNativeMinor?: string }>(
      'SELECT public.procurement_credit_value($1,$2) AS result', [walletId, quote.totalMinor.toString()]);
    if (!valued.ok) {
      this.log('credit_insufficient', { job: job.jobId, needed: quote.totalMinor.toString(), available: valued.availableNativeMinor });
      await this.q('SELECT public.procurement_credit_short($1,$2,$3,$4) AS result',
        [job.jobId, this.options.workerId, job.fencing, quote.totalMinor.toString()]);
      return null;
    }
    const total = BigInt(valued.vndMinor!);
    const quantity = BigInt(job.quantity);
    const unit = total / quantity;
    return { ref: quote.quoteRef, totalMinor: total.toString(), unitMinor: unit.toString(), feeMinor: (total - unit * quantity).toString(),
      discountMinor: '0', currency: job.currency, expiresAt: quote.expiresAt.toISOString(),
      native: { currency: quote.currency, scale, unitMinor: quote.unitMinor.toString(),
        feeMinor: quote.feeMinor.toString(), discountMinor: quote.discountMinor.toString(), totalMinor: quote.totalMinor.toString() } };
  }

  private async dispatch(c: JobConnector, job: ClaimedJob): Promise<'DONE' | 'RECONCILE'> {
    const target = job.target;
    const { base, profiled, pin } = c;
    const native = pin.native;
    const denomination = pin.capabilities;
    const hook = this.hook(job, profiled);
    let quoteInfo: DispatchQuote;
    // R2-07: Buyer terms and newly valid stock are rechecked before any supplier read, so a failing quote or
    // balance read never keeps a Buyer waiting while stock exists. prepare_dispatch repeats it atomically.
    // Task 3.10: it also cancels a pinned job whose binding was revoked, narrowed to READ or lost its approval.
    const precheck = await this.q<{ ok: boolean; reason?: string; final?: boolean }>(
      'SELECT public.procurement_prepare_dispatch($1,$2,$3,$4,NULL,NULL) AS result',
      [job.jobId, this.options.workerId, job.fencing, this.approved()]);
    if (!precheck.ok) { await this.refused(job, precheck); return 'DONE'; }
    if (native && !denomination) {
      await this.release(job, this.retryDelay(job), 'PRE_DISPATCH_CONNECTOR_DENOMINATION_MISMATCH');
      return 'DONE';
    }
    try {
      if (profiled) job.credentialVersion = await profiled.credentialVersion(target);
      const quote: SupplierQuote = await this.read(job, 'quote', s => profiled
        ? profiled.quote(target, job.offer.sku, job.quantity, s, hook) : base.quote(target, job.offer.sku, job.quantity, s));
      await this.observe(job, 'QUOTE', { quoteRef: quote.quoteRef, totalMinor: quote.totalMinor, currency: quote.currency,
        scale: denomination?.minorScale, observedAt: quote.observedAt, expiresAt: quote.expiresAt });
      if (quote.currency !== (denomination?.currency ?? job.currency) || quote.expiresAt.getTime() <= Date.now()
        || (native && quote.totalMinor <= 0n)) {
        await this.release(job, this.retryDelay(job), 'QUOTE_UNUSABLE');
        return 'DONE';
      }
      if (native && denomination) {
        const valued = await this.nativeQuote(job, pin.walletId, denomination.minorScale, quote);
        if (!valued) return 'DONE';
        quoteInfo = valued;
      } else {
        quoteInfo = { ref: quote.quoteRef, totalMinor: quote.totalMinor.toString(), unitMinor: quote.unitMinor.toString(),
          feeMinor: quote.feeMinor.toString(), discountMinor: quote.discountMinor.toString(), currency: quote.currency,
          expiresAt: quote.expiresAt.toISOString() };
      }
      quoteInfo.scale = denomination?.minorScale;
      const balance: SupplierBalance = await this.read(job, 'balance', s => profiled ? profiled.balance(target, s, hook) : base.balance(target, s));
      if (balance.currency !== (denomination?.currency ?? job.currency)) throw new ReadFailure('BALANCE_DENOMINATION_MISMATCH', false);
      await this.observe(job, 'BALANCE', { availableMinor: balance.availableMinor, currency: balance.currency,
        scale: denomination?.minorScale, observedAt: balance.observedAt, reflected: balance.reflectedReferences.length });
      // A coin wallet's supplier balance is native evidence only; the VND balance and spendable never count it.
      const recorded = native
        ? await this.q('SELECT public.procurement_record_native_balance($1,$2,$3,$4,$5,$6) AS result',
          [job.jobId, this.options.workerId, job.fencing, balance.availableMinor.toString(), balance.currency, balance.observedAt])
        : await this.q('SELECT public.procurement_record_balance($1,$2,$3,$4,$5,$6,$7) AS result',
          [job.jobId, this.options.workerId, job.fencing, balance.availableMinor.toString(), balance.currency,
            balance.observedAt, balance.reflectedReferences]);
      if (!recorded) return 'DONE';
    } catch (error) {
      if (error instanceof SupplierCredentialRejected) { await this.credentialRejected(job); return 'DONE'; }
      await this.observe(job, 'ERROR', { phase: 'pre-dispatch', reason: reasonOf(error) }).catch(() => undefined);
      await this.release(job, this.retryDelay(job), 'PRE_DISPATCH_' + reasonOf(error));
      return 'DONE';
    }
    const connectorInfo = { name: base.name, revision: base.revision, endpoint: base.endpoint,
      credentialVersion: job.credentialVersion, idempotent: base.idempotentCreate, windowSeconds: String(base.idempotencyWindowSeconds) };
    if (this.stopping || !await this.extend(job)) {
      if (this.stopping) await this.release(job, 0, 'WORKER_STOPPING');
      return 'DONE';
    }
    // Buyer terms, stock, policy, stop flags, caps, quote expiry and balance are rechecked under the canonical
    // locks right before the side effect. The marker records the quote and connector contract (R1-01/05/08).
    // Task 3.10: for a coin wallet it also revalues and reserves the coin lots FIFO.
    const prepared = await this.q<{ ok: boolean; reason?: string; final?: boolean }>(
      'SELECT public.procurement_prepare_dispatch($1,$2,$3,$4,$5,$6) AS result',
      [job.jobId, this.options.workerId, job.fencing, this.approved(), JSON.stringify(quoteInfo), JSON.stringify(connectorInfo)]);
    if (!prepared.ok) { await this.refused(job, prepared); return 'DONE'; }
    job.dispatchQuote = quoteInfo;
    return this.create(c, job);
  }

  // Nothing reached the supplier. A first dispatch returns to BUDGET_HELD (its coin reservation is released); a
  // blocked replay keeps its marker and only looks up afterwards.
  private async notSent(job: ClaimedJob, reason: string): Promise<'DONE'> {
    if (!job.replay) await this.q('SELECT public.procurement_record_dispatch($1,$2,$3,$4,NULL,NULL,NULL) AS result',
      [job.jobId, this.options.workerId, job.fencing, 'NOT_SENT']);
    await this.release(job, this.retryDelay(job), reason);
    return 'DONE';
  }

  // Side-effect zone. A crash here leaves DISPATCH_PREPARED, which is only ever looked up afterwards.
  private async create(c: JobConnector, job: ClaimedJob): Promise<'DONE' | 'RECONCILE'> {
    let outcome: 'ACCEPTED' | 'REJECTED_FINAL' | 'UNKNOWN' = 'UNKNOWN';
    let order: ProfiledOrder | null = null;
    const quote = job.dispatchQuote;
    // R2-06: the gate rechecks every send condition for this kind of send right before the side effect.
    try {
      if (c.profiled) await this.checkCredential(c.profiled, job);
      await this.gate(job, job.replay ? 'replay' : 'create');
    } catch (error) {
      if (job.replay && reasonOf(error) === 'CREDENTIAL_ROTATED') {
        await this.review(job, 'CREDENTIAL_ROTATED');
        return 'DONE';
      }
      return this.notSent(job, reasonOf(error));
    }
    if (!quote) throw new Error('Dispatch quote missing');
    // A coin job sends the native amount in the native currency: the ceiling is the native quote total.
    const native = quote.native;
    if (c.pin.capabilities && ((native?.currency ?? quote.currency) !== c.pin.capabilities.currency
      || (native?.scale ?? quote.scale) !== c.pin.capabilities.minorScale)) {
      await this.review(job, 'CONNECTOR_DENOMINATION_MISMATCH');
      return 'DONE';
    }
    const approvedQuoteTotal = BigInt(native?.totalMinor ?? quote.totalMinor);
    const request = {
      reference: job.reference, correlationId: job.correlationId, sku: job.offer.sku, quantity: job.quantity,
      maxTotalMinor: c.profiled || native ? approvedQuoteTotal : BigInt(job.maxTotalMinor),
      currency: native?.currency ?? quote.currency, quoteRef: quote.ref, expectedTotalMinor: approvedQuoteTotal,
    };
    let credential = false;
    let review: string | null = null;
    try {
      order = c.profiled ? await c.profiled.create(job.target, request, this.signal(), this.hook(job, c.profiled), { replay: job.replay === true })
        : await c.base.create(job.target, request, this.signal());
      outcome = order.found ? 'ACCEPTED' : 'UNKNOWN';
    } catch (error) {
      // W9 wraps errors from a replay's final gate as inconclusive. Preserve the worker's credential decision.
      if (job.replay && job.credentialRotated) {
        await this.review(job, 'CREDENTIAL_ROTATED');
        return 'DONE';
      }
      // The profile runs the hook before the request leaves and never retries a create: a closed gate means
      // nothing was sent.
      if (error instanceof GateClosed) {
        this.log('create_blocked', { job: job.jobId, reason: error.reason });
        return this.notSent(job, error.reason);
      }
      outcome = error instanceof DefinitiveRejection && (!c.profiled || !job.replay) ? 'REJECTED_FINAL' : 'UNKNOWN';
      credential = error instanceof SupplierCredentialRejected;
      if (error instanceof ReviewRequiredOutcome) review = error.reason;
      if (!(error instanceof DefinitiveRejection) && !(error instanceof UncertainOutcome)) this.log('create_error', { job: job.jobId });
    }
    if (order?.orderId) job.supplierOrderId = order.orderId;
    if (order?.deliverySuppressed !== undefined) job.deliverySuppressed = order.deliverySuppressed;
    const charged = order?.found ? order.chargedMinor?.toString() ?? null : null;
    await this.observe(job, 'CREATE', { outcome, orderId: order?.orderId ?? null, status: order?.status ?? null,
      chargedMinor: native ? undefined : charged, nativeChargedMinor: native ? charged : undefined,
      quoteRef: quote.ref, expectedTotalMinor: quote.totalMinor }).catch(() => undefined);
    const recorded = await this.q<{ ok: boolean; state?: string }>(
      'SELECT public.procurement_record_dispatch($1,$2,$3,$4,$5,$6,$7) AS result',
      [job.jobId, this.options.workerId, job.fencing, outcome, order?.orderId ?? null, order?.status ?? null, charged]);
    this.log('dispatched', { job: job.jobId, outcome, recorded: recorded.ok });
    if (credential) await this.credentialRejected(job);
    if (recorded.ok && review) { await this.review(job, review); return 'DONE'; }
    return recorded.ok && recorded.state !== 'RECONCILE_REVIEW' && outcome !== 'REJECTED_FINAL' ? 'RECONCILE' : 'DONE';
  }

  // Task 3.10: with a persisted supplier order id and a profile that declares ORDER_ID, look the order up by id;
  // otherwise by our reference. Null when the profile declares neither (the job goes to review).
  private lookupOrder(c: JobConnector, job: ClaimedJob): Promise<ProfiledOrder> | null {
    const profiled = c.profiled;
    if (!profiled) return this.read(job, 'lookup', s => c.base.lookup(job.target, job.reference, s));
    const modes = lookupModes(c.pin.document);
    const hook = this.hook(job, profiled);
    const orderId = job.supplierOrderId;
    // W9: the pinned SKU and quantity (and our reference) let the profile check the order's echoed evidence.
    const context = { sku: job.offer.sku, quantity: job.quantity };
    if (orderId && modes.ORDER_ID) return this.read(job, 'lookup', s => profiled.lookupByOrderId(job.target, orderId, s, hook,
      { ...context, reference: job.reference }));
    if (modes.REFERENCE) return this.read(job, 'lookup', s => profiled.lookup(job.target, job.reference, s, hook, context));
    return null;
  }

  private async reconcile(c: JobConnector, job: ClaimedJob) {
    const native = c.pin.native;
    for (let round = 0; round < 3; round++) {
      let order: ProfiledOrder;
      try {
        if (c.profiled) await this.checkCredential(c.profiled, job);
        const pending = this.lookupOrder(c, job);
        if (!pending) { await this.review(job, 'LOOKUP_UNSUPPORTED'); return; }
        order = await pending;
      } catch (error) {
        if (job.credentialRotated) {
          await this.review(job, 'CREDENTIAL_ROTATED');
          return;
        }
        if (error instanceof ReviewRequiredOutcome) { await this.review(job, error.reason); return; }
        if (error instanceof SupplierCredentialRejected) await this.credentialRejected(job);
        await this.observe(job, 'ERROR', { phase: 'lookup', reason: reasonOf(error) }).catch(() => undefined);
        await this.release(job, this.retryDelay(job), 'LOOKUP_' + reasonOf(error));
        return;
      }
      const charged = order.found ? order.chargedMinor?.toString() ?? null : null;
      await this.observe(job, 'LOOKUP', { found: order.found, orderId: order.orderId ?? null, status: order.status ?? null,
        chargedMinor: native ? undefined : charged, nativeChargedMinor: native ? charged : undefined });
      const decision = await this.q<{ action: string; reason?: string }>(
        'SELECT public.procurement_record_lookup($1,$2,$3,$4,$5,$6,$7,$8,$9) AS result',
        [job.jobId, this.options.workerId, job.fencing, order.found, order.orderId ?? null, order.status ?? null,
          charged, c.base.revision, this.options.lookupLimit]);
      job.lookupAttempts++;
      if (decision.action === 'REPLAY') {
        // The marker's own quote and connector revision are replayed; nothing is re-priced.
        if (this.stopping) { await this.release(job, 0, 'WORKER_STOPPING'); return; }
        job.replay = true;
        if ((await this.create(c, job)) === 'DONE') return;
        continue;
      }
      if (decision.action === 'STOP') { this.log('reconcile_stopped', { job: job.jobId, reason: decision.reason }); return; }
      if (decision.action === 'WAIT') { await this.release(job, this.retryDelay(job), decision.reason ?? null); return; }
      if (decision.action !== 'FETCH') return;
      if (order.orderId) job.supplierOrderId = order.orderId;
      if (order.deliverySuppressed !== undefined) job.deliverySuppressed = order.deliverySuppressed;
      await this.fetch(c, job, order);
      return;
    }
    await this.release(job, this.retryDelay(job), null);
  }

  private async fetch(c: JobConnector, job: ClaimedJob, order: ProfiledOrder) {
    let delivered: { resources: DeliveredResource[]; complete: boolean };
    const profiled = c.profiled;
    const hook = this.hook(job, profiled);
    const orderId = order.orderId ?? job.supplierOrderId;
    try {
      // Task 3.10: a profiled supplier delivers by the persisted order id, with the refund-suppression flag of
      // the latest order read.
      delivered = await this.read(job, 'deliveries', s => profiled && orderId
        ? profiled.deliveriesForOrder(job.target, { orderId, quantity: job.quantity, sku: job.offer.sku,
          upstreamAccount: job.target.account, deliverySuppressed: (order.deliverySuppressed ?? job.deliverySuppressed) === true }, s, hook)
        : profiled ? profiled.deliveries(job.target, job.reference, s, hook, { sku: job.offer.sku, quantity: job.quantity })
          : c.base.deliveries(job.target, job.reference, s));
    } catch (error) {
      if (job.credentialRotated) {
        await this.review(job, 'CREDENTIAL_ROTATED');
        return;
      }
      if (error instanceof SupplierCredentialRejected) await this.credentialRejected(job);
      await this.release(job, this.retryDelay(job), 'DELIVERIES_' + reasonOf(error));
      return;
    }
    // Receipts are stored before import, encrypted, deduplicated on (job, supplier item); a different
    // payload for the same item is a conflict (R1-07).
    let stored = 0;
    for (const resource of delivered.resources) {
      const sourceId = randomUUID();
      const encrypted = this.credentials.encrypt(resource.secret, sourceId);
      if (await this.q<boolean>('SELECT public.procurement_store_delivery($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) AS result',
        [job.jobId, this.options.workerId, job.fencing, job.reference, job.target.account, resource.itemId, sourceId, resource.sku,
          resource.upstreamAccount, resource.quotaResource, resource.validUntil, encrypted.credential, encrypted.nonce,
          encrypted.auth_tag, encrypted.key_version, encrypted.fingerprint])) stored++;
    }
    await this.observe(job, 'DELIVERY', { count: delivered.resources.length, complete: delivered.complete, stored,
      conflicts: delivered.resources.length - stored });
    const complete = delivered.complete && (order.status === 'DELIVERED' || order.status === 'PARTIAL');
    const imported = await this.q<{ ok: boolean; reason?: string; remaining?: number; ready?: number; awaitingCharge?: boolean }>(
      'SELECT public.procurement_import($1,$2,$3,$4,$5) AS result',
      [job.jobId, this.options.workerId, job.fencing, this.approved(), complete]);
    this.log('imported', { job: job.jobId, ...imported, complete });
    if (!imported.ok || imported.awaitingCharge) {
      // Conflicting receipts or a missing charge: keep the hold and look again later (bounded).
      await this.release(job, this.retryDelay(job), imported.reason ?? (imported.awaitingCharge ? 'AWAITING_CHARGE' : null));
      return;
    }
    if (complete) return;
    await this.release(job, Math.min(this.options.pollMs * 2, this.options.maxBackoffMs), 'AWAITING_DELIVERY');
  }

  // B03 (R5): re-verify one due Source. Every connector call (and read retry) passes procurement_recheck_gate,
  // so emergencyConnectionStop means zero calls. The outcome is recorded once per lease; a worker killed before
  // recording leaves no result and the Source is claimed again after the lease expires.
  // R7 (R6-01): procurement_recheck_record and _release always schedule the Source at least min_pause_seconds
  // (> 0) ahead, so returning true here never lets run() claim the same Source again at once.
  // Task 3.10: a profiled supplier is read through its READ-capable binding with the read-only executor; with no
  // such binding the recheck records UNKNOWN (fail closed).
  async recheck(): Promise<boolean> {
    const claim = await this.q<ClaimedRecheck | null>('SELECT public.procurement_recheck_claim($1,$2) AS result',
      [this.options.workerId, this.options.leaseSeconds]);
    if (!claim) return false;
    const gate = async () => {
      const blocked = await this.q<string | null>('SELECT public.procurement_recheck_gate($1,$2,$3) AS result',
        [claim.sourceId, this.options.workerId, claim.fencing]);
      if (blocked) throw new GateClosed(blocked);
    };
    let verdict: 'VALID' | 'INVALID' | 'UNKNOWN' = 'UNKNOWN';
    let result: ResourceVerification | null = null;
    let reason: string | null = null;
    try {
      const read = await this.q<{ pinned: boolean; pin?: ReadPin | null }>('SELECT public.procurement_recheck_pin($1) AS result',
        [claim.target.supplier]);
      let verify: (signal: AbortSignal) => Promise<ResourceVerification>;
      if (read?.pinned) {
        const pin = read.pin;
        if (!pin) throw new ReadFailure('CONNECTOR_NOT_APPROVED', false);
        const executor = this.readOnlyFor({ name: claim.target.connector, revisionId: pin.revisionId, document: pin.document,
          digest: pin.digest, secretRef: pin.secretRef, environment: pin.environment }, gate);
        const target = { ...claim.target, account: pin.account, wallet: pin.wallet };
        verify = signal => executor.verify(target, claim.reference, signal);
      } else {
        const connector = this.registry.get(claim.target.connector);
        verify = signal => connector.verify(claim.target, claim.reference, signal);
      }
      for (let attempt = 0; ; attempt++) {
        await gate();
        try { result = await verify(this.signal()); break; }
        catch (error) {
          const retryable = error instanceof ReadFailure ? error.retryable : !(error instanceof GateClosed || error instanceof DefinitiveRejection);
          if (!retryable || attempt >= this.options.readRetries || this.hardStop.signal.aborted) throw error;
          this.log('recheck_retry', { source: claim.sourceId, attempt });
          await sleep(backoff(attempt, this.options.baseBackoffMs, this.options.maxBackoffMs), this.hardStop.signal);
        }
      }
      verdict = result.status;
      reason = result.reason;
    } catch (error) {
      if (error instanceof GateClosed) {
        this.log('recheck_blocked', { source: claim.sourceId, reason: error.reason });
        if (error.reason !== 'LEASE_LOST') await this.q('SELECT public.procurement_recheck_release($1,$2,$3,$4) AS result',
          [claim.sourceId, this.options.workerId, claim.fencing, 0]);
        return true;
      }
      reason = 'VERIFY_' + reasonOf(error);
    }
    const recorded = await this.q<{ ok: boolean; outcome?: string; reason?: string; renewedUntil?: string }>(
      'SELECT public.procurement_recheck_record($1,$2,$3,$4,$5,$6,$7) AS result',
      [claim.sourceId, this.options.workerId, claim.fencing, verdict, reason, result?.observedAt ?? null, result?.validUntil ?? null]);
    this.log('rechecked', { source: claim.sourceId, verdict, ...recorded });
    return true;
  }

  // Task 3.10: run one Admin-requested connection test or catalog preview with the read-only executor. The
  // result is sanitized (status classes, reason codes, counts, catalog rows) and never carries a secret.
  async connectorTest(): Promise<boolean> {
    const claim = await this.q<ClaimedTest | null>('SELECT public.procurement_connector_test_claim($1,$2) AS result',
      [this.options.workerId, this.options.leaseSeconds]);
    if (!claim) return false;
    const signal = AbortSignal.any([this.hardStop.signal, AbortSignal.timeout(90_000)]);
    if (claim.kind === 'QUOTE' || claim.kind === 'CATALOG_SYNC') return this.connectorRequest(claim, signal);
    let passed = false;
    let summary: Record<string, unknown> | null = null;
    let preview: { rows: unknown[]; errors: { code: string; message: string }[] } | null = null;
    const failed = (code: string) => {
      if (claim.kind === 'CONNECTION') summary = { operations: [{ operation: 'balance', ok: false, httpClass: null, reason: code,
        itemCount: null, durationMs: 0 }] };
      else preview = { rows: [], errors: [{ code, message: previewMessage(code) }] };
    };
    try {
      const executor = this.readOnlyFor({ name: claim.target.connector, revisionId: claim.revisionId, document: claim.document,
        digest: claim.digest, secretRef: claim.secretRef, environment: claim.environment }, this.testHook(claim));
      if (claim.kind === 'CONNECTION') {
        const operations = await executor.testConnection(claim.target, signal);
        summary = { operations: operations.map(o => ({ operation: o.operation, ok: o.ok, httpClass: o.httpStatusClass,
          reason: o.reason, itemCount: o.itemCount, durationMs: o.durationMs })) };
        passed = operations.every(o => o.ok);
      } else {
        const result = await executor.previewCatalog(claim.target, signal);
        preview = {
          rows: result.rows.map(row => ({ code: row.code, title: row.title, category: row.category, unitMinor: row.unitMinor.toString(),
            currency: row.currency, minorScale: row.minorScale, minQuantity: row.minQuantity, maxQuantity: row.maxQuantity,
            available: row.available })),
          errors: result.errors.map(e => ({ code: e.code, message: previewMessage(e.code) })),
        };
        passed = result.errors.length === 0;
      }
    } catch (error) {
      passed = false;
      failed(reasonOf(error));
    }
    const finish = () => this.q<boolean>('SELECT public.procurement_connector_test_finish($1,$2,$3,$4,$5) AS result',
      [claim.testId, this.options.workerId, passed, summary === null ? null : JSON.stringify(summary),
        preview === null ? null : JSON.stringify(preview)]);
    try { await finish(); }
    catch (error) {
      // A result the database refuses (size or a secret-like string from the supplier) is replaced by a failure.
      this.log('connector_test_result_refused', { test: claim.testId, reason: reasonOf(error) });
      passed = false;
      summary = null;
      preview = null;
      failed('RESULT_REFUSED');
      await finish();
    }
    this.log('connector_tested', { test: claim.testId, kind: claim.kind, passed });
    return true;
  }

  private testHook(claim: ClaimedTest): BeforeAttempt {
    return async () => {
      const block = await this.q<string | null>('SELECT public.procurement_connector_request_gate($1,$2) AS result',
        [claim.testId, this.options.workerId]);
      if (block) throw new ReadFailure(block, false);
    };
  }

  // W6 follow-up: an Admin quote or catalog sync of a profiled supplier. The quote uses the pinned revision of the
  // account's binding; a native quote is valued in VND with the coin lots (FIFO) and recorded as an ordinary
  // procurement quote. The sync reads the catalog with the read-only executor and the database commits it against
  // the snapshot start. Every attempt passes the emergency stop gate.
  private async connectorRequest(claim: ClaimedTest, signal: AbortSignal): Promise<boolean> {
    const pin: ProfilePin = { name: claim.target.connector, revisionId: claim.revisionId, document: claim.document,
      digest: claim.digest, secretRef: claim.secretRef, environment: claim.environment };
    const beforeAttempt = this.testHook(claim);
    let ok = false;
    let payload: Record<string, unknown>;
    try {
      if (claim.kind === 'QUOTE') {
        if (!this.registry.forRevision) throw new ReadFailure('PROFILE_REGISTRY_MISSING', false);
        const connector = this.registry.forRevision(pin);
        const quote = await connector.quote(claim.target, claim.sku!, claim.quantity!, signal, beforeAttempt);
        payload = { quote: await this.requestQuote(claim, quote) };
        ok = true;
      } else {
        const listing = await this.readOnlyFor(pin, beforeAttempt).catalog(claim.target, signal);
        payload = { items: listing.items.map(item => ({ ...item, unitMinor: item.unitMinor.toString() })) };
        ok = true;
      }
    } catch (error) {
      const reason = reasonOf(error);
      const code = error instanceof RequestRefused ? error.code
        : ['EMERGENCY_CONNECTION_STOP', 'CONNECTOR_BINDING_REVOKED'].includes(reason) ? reason : 'SUPPLIER_UNAVAILABLE';
      this.log('connector_request_failed', { test: claim.testId, kind: claim.kind, reason: reasonOf(error) });
      payload = { errors: [{ code, message: requestMessages[code] ?? requestMessages.SUPPLIER_UNAVAILABLE }] };
    }
    const finish = (good: boolean, body: Record<string, unknown>) => this.q<boolean>(
      'SELECT public.procurement_connector_request_finish($1,$2,$3,$4) AS result',
      [claim.testId, this.options.workerId, good, JSON.stringify(body)]);
    try { await finish(ok, payload); }
    catch (error) {
      this.log('connector_request_result_refused', { test: claim.testId, reason: reasonOf(error) });
      await finish(false, { errors: [{ code: 'RESULT_REFUSED', message: requestMessages.RESULT_REFUSED }] });
    }
    this.log('connector_requested', { test: claim.testId, kind: claim.kind, ok });
    return true;
  }

  // The supplier quote as an Admin quote: VND terms (valued from coin when native) plus the native evidence.
  private async requestQuote(claim: ClaimedTest, quote: SupplierQuote) {
    const common = { ref: quote.quoteRef, observedAt: quote.observedAt.toISOString(), expiresAt: quote.expiresAt.toISOString(),
      validitySeconds: quote.validitySeconds };
    if (quote.expiresAt.getTime() <= Date.now()) throw new RequestRefused('QUOTE_UNUSABLE');
    if (!claim.native) {
      if (quote.currency !== claim.offerCurrency) throw new RequestRefused('CURRENCY_MISMATCH');
      return { ...common, unitMinor: quote.unitMinor.toString(), feeMinor: quote.feeMinor.toString(),
        discountMinor: quote.discountMinor.toString(), totalMinor: quote.totalMinor.toString(), currency: quote.currency, native: null };
    }
    if (quote.currency !== claim.native.currency || quote.totalMinor <= 0n) throw new RequestRefused('CURRENCY_MISMATCH');
    const valued = await this.q<{ ok: boolean; vndMinor?: string }>('SELECT public.procurement_credit_value($1,$2) AS result',
      [claim.walletId, quote.totalMinor.toString()]);
    if (!valued.ok) throw new RequestRefused('CREDIT_INSUFFICIENT');
    const total = BigInt(valued.vndMinor!);
    const quantity = BigInt(claim.quantity!);
    const unit = total / quantity;
    return { ...common, unitMinor: unit.toString(), feeMinor: (total - unit * quantity).toString(), discountMinor: '0',
      totalMinor: total.toString(), currency: claim.offerCurrency,
      native: { currency: quote.currency, scale: claim.native.scale, unitMinor: quote.unitMinor.toString(),
        feeMinor: quote.feeMinor.toString(), discountMinor: quote.discountMinor.toString(), totalMinor: quote.totalMinor.toString() } };
  }

  async tick() {
    if (Date.now() - this.lastBeat >= this.options.heartbeatMs) await this.heartbeat('RUNNING');
    await this.q('SELECT public.procurement_maintain_intents() AS result', []);
    const job = await this.claim();
    if (!job) return false;
    try { await this.process(job); }
    catch (error) {
      this.log('job_error', { job: job.jobId, reason: reasonOf(error) });
      await this.release(job, this.retryDelay(job), 'WORKER_ERROR').catch(() => undefined);
    }
    return true;
  }

  async run() {
    await this.heartbeat('RUNNING');
    while (!this.stopping) {
      let worked = false;
      this.current = (async () => {
        const job = await this.tick();
        const recheck = this.stopping ? false : await this.recheck();
        const tested = this.stopping ? false : await this.connectorTest();
        worked = job || recheck || tested;
      })();
      try { await this.current; }
      catch (error) { this.log('tick_error', { reason: reasonOf(error) }); }
      finally { this.current = null; }
      if (!worked && !this.stopping) await sleep(Math.floor(this.options.pollMs * (0.5 + Math.random())), this.stopSignal.signal);
    }
    await this.heartbeat('STOPPED').catch(() => undefined);
  }

  // SIGTERM: stop claiming, let the current job finish within grace, then abort supplier calls.
  async stop() {
    if (this.stopping) return;
    this.stopping = true;
    this.stopSignal.abort();
    await this.heartbeat('STOPPING').catch(() => undefined);
    const current = this.current;
    if (current) {
      const timer = setTimeout(() => this.hardStop.abort(), this.options.graceMs);
      await current.catch(() => undefined);
      clearTimeout(timer);
    }
  }
}

function gateKind(operation: OperationName, job: ClaimedJob): CallKind {
  switch (operation) {
    case 'catalog': case 'quote': return 'quote';
    case 'balance': return 'balance';
    case 'create': return job.replay ? 'replay' : 'create';
    case 'deliveries': return 'deliveries';
    default: return 'lookup';
  }
}

function lookupModes(document: unknown) {
  const lookup = (document as { operations?: { lookup?: Record<string, unknown> } } | null)?.operations?.lookup ?? {};
  return { ORDER_ID: Boolean(lookup.ORDER_ID), REFERENCE: Boolean(lookup.REFERENCE) };
}

function reasonOf(error: unknown) {
  if (error instanceof GateClosed) return error.reason;
  if (error instanceof ReadFailure || error instanceof UncertainOutcome || error instanceof DefinitiveRejection) return error.reason;
  if (error instanceof Error && error.name === 'TimeoutError') return 'TIMEOUT';
  if (error instanceof Error && error.name === 'AbortError') return 'ABORTED';
  return 'ERROR';
}
