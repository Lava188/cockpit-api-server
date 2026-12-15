import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import {
  ConnectorRegistry, DefinitiveRejection, ReadFailure, UncertainOutcome,
  type ProcurementConnector, type RecheckTarget, type ResourceVerification, type SupplierOrder, type SupplierTarget,
} from './connector.js';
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
}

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
  dispatchQuote?: Record<string, string> | null;
  target: SupplierTarget & { emergencyStop: boolean };
  offer: { id: string; sku: string; currency: string };
  replay?: boolean;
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

  constructor(private readonly pool: Pool, private readonly registry: ConnectorRegistry,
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
        const retryable = !(error instanceof ReadFailure) || error.retryable;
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

  async process(job: ClaimedJob) {
    const connector = this.registry.get(job.target.connector);
    this.log('claimed', { job: job.jobId, action: job.action, state: job.state, fencing: job.fencing });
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

  private async dispatch(connector: ProcurementConnector, job: ClaimedJob): Promise<'DONE' | 'RECONCILE'> {
    const target = job.target;
    let quoteInfo: Record<string, string>;
    // R2-07: Buyer terms and newly valid stock are rechecked before any supplier read, so a failing quote or
    // balance read never keeps a Buyer waiting while stock exists. prepare_dispatch repeats it atomically.
    const precheck = await this.q<{ ok: boolean; reason?: string; final?: boolean }>(
      'SELECT public.procurement_prepare_dispatch($1,$2,$3,$4,NULL,NULL) AS result',
      [job.jobId, this.options.workerId, job.fencing, this.approved()]);
    if (!precheck.ok) { await this.refused(job, precheck); return 'DONE'; }
    try {
      const quote = await this.read(job, 'quote', s => connector.quote(target, job.offer.sku, job.quantity, s));
      await this.observe(job, 'QUOTE', { quoteRef: quote.quoteRef, totalMinor: quote.totalMinor, currency: quote.currency,
        observedAt: quote.observedAt, expiresAt: quote.expiresAt });
      if (quote.currency !== job.currency || quote.expiresAt.getTime() <= Date.now()) {
        await this.release(job, this.retryDelay(job), 'QUOTE_UNUSABLE');
        return 'DONE';
      }
      quoteInfo = { ref: quote.quoteRef, totalMinor: quote.totalMinor.toString(), unitMinor: quote.unitMinor.toString(),
        feeMinor: quote.feeMinor.toString(), discountMinor: quote.discountMinor.toString(), currency: quote.currency,
        expiresAt: quote.expiresAt.toISOString() };
      const balance = await this.read(job, 'balance', s => connector.balance(target, s));
      await this.observe(job, 'BALANCE', { availableMinor: balance.availableMinor, observedAt: balance.observedAt,
        reflected: balance.reflectedReferences.length });
      const recorded = await this.q('SELECT public.procurement_record_balance($1,$2,$3,$4,$5,$6,$7) AS result',
        [job.jobId, this.options.workerId, job.fencing, balance.availableMinor.toString(), balance.currency,
          balance.observedAt, balance.reflectedReferences]);
      if (!recorded) return 'DONE';
    } catch (error) {
      await this.observe(job, 'ERROR', { phase: 'pre-dispatch', reason: reasonOf(error) }).catch(() => undefined);
      await this.release(job, this.retryDelay(job), 'PRE_DISPATCH_' + reasonOf(error));
      return 'DONE';
    }
    const connectorInfo = { name: connector.name, revision: connector.revision, endpoint: connector.endpoint,
      idempotent: connector.idempotentCreate, windowSeconds: String(connector.idempotencyWindowSeconds) };
    if (this.stopping || !await this.extend(job)) {
      if (this.stopping) await this.release(job, 0, 'WORKER_STOPPING');
      return 'DONE';
    }
    // Buyer terms, stock, policy, stop flags, caps, quote expiry and balance are rechecked under the canonical
    // locks right before the side effect. The marker records the quote and connector contract (R1-01/05/08).
    const prepared = await this.q<{ ok: boolean; reason?: string; final?: boolean }>(
      'SELECT public.procurement_prepare_dispatch($1,$2,$3,$4,$5,$6) AS result',
      [job.jobId, this.options.workerId, job.fencing, this.approved(), JSON.stringify(quoteInfo), JSON.stringify(connectorInfo)]);
    if (!prepared.ok) { await this.refused(job, prepared); return 'DONE'; }
    job.dispatchQuote = quoteInfo;
    return this.create(connector, job);
  }

  // Side-effect zone. A crash here leaves DISPATCH_PREPARED, which is only ever looked up afterwards.
  private async create(connector: ProcurementConnector, job: ClaimedJob): Promise<'DONE' | 'RECONCILE'> {
    let outcome: 'ACCEPTED' | 'REJECTED_FINAL' | 'UNKNOWN' = 'UNKNOWN';
    let order: SupplierOrder | null = null;
    const quote = job.dispatchQuote;
    // R2-06: the gate rechecks every send condition for this kind of send right before the side effect.
    try { await this.gate(job, job.replay ? 'replay' : 'create'); }
    catch (error) {
      // Nothing was sent. A first dispatch returns to BUDGET_HELD; a blocked replay keeps its marker and
      // only looks up afterwards.
      if (!job.replay) await this.q('SELECT public.procurement_record_dispatch($1,$2,$3,$4,NULL,NULL,NULL) AS result',
        [job.jobId, this.options.workerId, job.fencing, 'NOT_SENT']);
      await this.release(job, this.retryDelay(job), reasonOf(error));
      return 'DONE';
    }
    if (!quote) throw new Error('Dispatch quote missing');
    try {
      order = await connector.create(job.target, {
        reference: job.reference, correlationId: job.correlationId, sku: job.offer.sku, quantity: job.quantity,
        maxTotalMinor: BigInt(job.maxTotalMinor), currency: job.currency,
        quoteRef: quote.ref, expectedTotalMinor: BigInt(quote.totalMinor),
      }, this.signal());
      outcome = order.found ? 'ACCEPTED' : 'UNKNOWN';
    } catch (error) {
      outcome = error instanceof DefinitiveRejection ? 'REJECTED_FINAL' : 'UNKNOWN';
      if (!(error instanceof DefinitiveRejection) && !(error instanceof UncertainOutcome)) this.log('create_error', { job: job.jobId });
    }
    await this.observe(job, 'CREATE', { outcome, orderId: order?.orderId ?? null, status: order?.status ?? null,
      chargedMinor: order?.chargedMinor ?? null, quoteRef: quote.ref, expectedTotalMinor: quote.totalMinor }).catch(() => undefined);
    const recorded = await this.q<{ ok: boolean; state?: string }>(
      'SELECT public.procurement_record_dispatch($1,$2,$3,$4,$5,$6,$7) AS result',
      [job.jobId, this.options.workerId, job.fencing, outcome, order?.orderId ?? null, order?.status ?? null,
        order?.chargedMinor?.toString() ?? null]);
    this.log('dispatched', { job: job.jobId, outcome, recorded: recorded.ok });
    return recorded.ok && outcome !== 'REJECTED_FINAL' ? 'RECONCILE' : 'DONE';
  }

  private async reconcile(connector: ProcurementConnector, job: ClaimedJob) {
    for (let round = 0; round < 3; round++) {
      let order: SupplierOrder;
      try {
        order = await this.read(job, 'lookup', s => connector.lookup(job.target, job.reference, s));
      } catch (error) {
        await this.observe(job, 'ERROR', { phase: 'lookup', reason: reasonOf(error) }).catch(() => undefined);
        await this.release(job, this.retryDelay(job), 'LOOKUP_' + reasonOf(error));
        return;
      }
      await this.observe(job, 'LOOKUP', { found: order.found, orderId: order.orderId ?? null, status: order.status ?? null,
        chargedMinor: order.chargedMinor ?? null });
      const decision = await this.q<{ action: string; reason?: string }>(
        'SELECT public.procurement_record_lookup($1,$2,$3,$4,$5,$6,$7,$8,$9) AS result',
        [job.jobId, this.options.workerId, job.fencing, order.found, order.orderId ?? null, order.status ?? null,
          order.chargedMinor?.toString() ?? null, connector.revision, this.options.lookupLimit]);
      job.lookupAttempts++;
      if (decision.action === 'REPLAY') {
        // The marker's own quote and connector revision are replayed; nothing is re-priced.
        if (this.stopping) { await this.release(job, 0, 'WORKER_STOPPING'); return; }
        job.replay = true;
        if ((await this.create(connector, job)) === 'DONE') return;
        continue;
      }
      if (decision.action === 'STOP') { this.log('reconcile_stopped', { job: job.jobId, reason: decision.reason }); return; }
      if (decision.action === 'WAIT') { await this.release(job, this.retryDelay(job), decision.reason ?? null); return; }
      if (decision.action !== 'FETCH') return;
      await this.fetch(connector, job, order);
      return;
    }
    await this.release(job, this.retryDelay(job), null);
  }

  private async fetch(connector: ProcurementConnector, job: ClaimedJob, order: SupplierOrder) {
    let delivered;
    try {
      delivered = await this.read(job, 'deliveries', s => connector.deliveries(job.target, job.reference, s));
    } catch (error) {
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
  async recheck(): Promise<boolean> {
    const claim = await this.q<ClaimedRecheck | null>('SELECT public.procurement_recheck_claim($1,$2) AS result',
      [this.options.workerId, this.options.leaseSeconds]);
    if (!claim) return false;
    const connector = this.registry.get(claim.target.connector);
    let verdict: 'VALID' | 'INVALID' | 'UNKNOWN' = 'UNKNOWN';
    let result: ResourceVerification | null = null;
    let reason: string | null = null;
    try {
      for (let attempt = 0; ; attempt++) {
        const blocked = await this.q<string | null>('SELECT public.procurement_recheck_gate($1,$2,$3) AS result',
          [claim.sourceId, this.options.workerId, claim.fencing]);
        if (blocked) throw new GateClosed(blocked);
        try { result = await connector.verify(claim.target, claim.reference, this.signal()); break; }
        catch (error) {
          const retryable = !(error instanceof ReadFailure) || error.retryable;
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
        worked = job || recheck;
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

function reasonOf(error: unknown) {
  if (error instanceof GateClosed) return error.reason;
  if (error instanceof ReadFailure || error instanceof UncertainOutcome || error instanceof DefinitiveRejection) return error.reason;
  if (error instanceof Error && error.name === 'TimeoutError') return 'TIMEOUT';
  if (error instanceof Error && error.name === 'AbortError') return 'ABORTED';
  return 'ERROR';
}
