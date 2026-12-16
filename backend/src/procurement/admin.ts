import { Body, Controller, Get, Injectable, NotFoundException, Param, Post, Query, Req,
  UseGuards } from '@nestjs/common';
import { AdminGuard, AdminTransportGuard, type AdminRequest } from '../admin/auth.js';
import { AdminDatabase } from '../admin/database.js';
import { auditedMutation, businessError } from '../admin/mutation.js';
import * as v from '../admin/validation.js';
import { UpstreamPolicy } from '../sources/upstream-policy.js';
import { ConnectorRegistry, type SupplierTarget } from './connector.js';
import { ProcurementRefusal } from './errors.js';

const minor = (value: unknown, allowZero = false) => {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,17})$/.test(value) || (!allowZero && value === '0')) return v.invalid();
  return value;
};

// Admin procurement: policy approval, controls, quote-backed finite batches and the operational view.
// The Admin API reads quotes through the connector; it never creates supplier orders (the worker does).
@Injectable()
export class ProcurementAdmin {
  private registry?: ConnectorRegistry;
  constructor(private readonly db: AdminDatabase, private readonly policy: UpstreamPolicy) {}

  private connectors() {
    if (!this.registry) {
      try { this.registry = new ConnectorRegistry(process.env); }
      catch { throw new ProcurementRefusal('CONNECTOR_NOT_CONFIGURED', 503); }
    }
    return this.registry;
  }

  async overview(query: unknown) {
    const input = v.object(query ?? {}, ['limit']);
    const limit = v.integer(input.limit, 50, 1, 100);
    try {
      const { rows } = await this.db.pool.query('SELECT public.procurement_overview($1,$2) AS result',
        [limit, this.policy.approvedPublicHttps()]);
      return { ...rows[0].result, heartbeatStaleSeconds: 30, connectors: this.connectorNames() };
    } catch (error) { businessError(error); }
  }

  private connectorNames() {
    try { return this.connectors().configured; } catch { return []; }
  }

  async job(id: string) {
    const { rows } = await this.db.pool.query('SELECT public.procurement_job_detail($1) AS result', [v.uuid(id)])
      .catch(businessError);
    if (!rows[0].result) throw new NotFoundException();
    return rows[0].result;
  }

  async quote(actor: string, input: unknown) {
    const body = v.object(input, ['offerId', 'accountId', 'quantity']);
    const offer = v.uuid(body.offerId), account = v.uuid(body.accountId);
    const quantity = v.integer(body.quantity, 0, 1, 1000);
    const { rows } = await this.db.pool.query('SELECT public.procurement_quote_target($1,$2) AS result', [account, offer])
      .catch(businessError);
    const target = rows[0]?.result as (SupplierTarget & { emergencyStop: boolean; sku: string;
      purchaseMode?: string; minQuantity?: number | null; maxQuantity?: number | null; pinned?: boolean }) | null;
    const sku = target?.sku;
    if (!target || !sku) throw new NotFoundException();
    if (target.emergencyStop) throw new ProcurementRefusal('EMERGENCY_CONNECTION_STOP');
    if (target.purchaseMode === 'MANUAL') throw new ProcurementRefusal('MANUAL_SUPPLIER');
    if (quantity < (target.minQuantity ?? 1) || quantity > (target.maxQuantity ?? 1000))
      throw new ProcurementRefusal('QUANTITY_OUT_OF_RANGE');
    // W6 follow-up: a profiled account is quoted by the procurement worker (the only supplier egress for profiles).
    // The request is queued and polled at GET /admin/procurement/connectors/tests/:requestId; the finished request
    // carries the recorded quote (VND terms, native evidence for a coin wallet) in result.quote.
    if (target.pinned) return this.queueQuote(actor, offer, account, quantity);
    // QA-01: the Backend reads quotes, so it needs PROCUREMENT_CONNECTORS too. A missing entry is reported as such.
    if (!this.connectors().configured.includes(target.connector)) throw new ProcurementRefusal('CONNECTOR_NOT_CONFIGURED', 503);
    let quote;
    try { quote = await this.connectors().get(target.connector).quote(target, sku, quantity, AbortSignal.timeout(10000)); }
    catch { throw new ProcurementRefusal('SUPPLIER_QUOTE_UNAVAILABLE', 503); }
    return auditedMutation(this.db, actor, 'procurement.quote.record', 'procurement_quote', async c => {
      const id = (await c.query('SELECT public.procurement_record_quote($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS result',
        [actor, offer, account, quantity, quote.unitMinor.toString(), quote.feeMinor.toString(), quote.discountMinor.toString(),
          quote.totalMinor.toString(), quote.currency, quote.quoteRef, quote.observedAt, quote.expiresAt])
        .catch(error => {
          if (error.code === '23514' && ['MANUAL_SUPPLIER', 'QUANTITY_OUT_OF_RANGE'].includes(error.message))
            throw new ProcurementRefusal(error.message);
          businessError(error);
        })).rows[0].result;
      const result = { id, offerId: offer, accountId: account, quantity, unitMinor: quote.unitMinor.toString(),
        feeMinor: quote.feeMinor.toString(), discountMinor: quote.discountMinor.toString(), totalMinor: quote.totalMinor.toString(),
        currency: quote.currency, supplierQuoteRef: quote.quoteRef, observedAt: quote.observedAt.toISOString(),
        expiresAt: quote.expiresAt.toISOString(), validitySeconds: quote.validitySeconds };
      return { id, result, metadata: { offerId: offer, accountId: account, quantity, totalMinor: result.totalMinor } };
    });
  }

  private queueQuote(actor: string, offer: string, account: string, quantity: number) {
    return auditedMutation(this.db, actor, 'procurement.quote.request', 'procurement_account', async c => {
      const queued = (await c.query('SELECT public.procurement_connector_quote_request($1,$2,$3,$4) AS result',
        [actor, account, offer, quantity]).catch(queueRefusal)).rows[0].result as { requestId: string; state: string };
      const result = { pending: true as const, kind: 'QUOTE' as const, requestId: queued.requestId, state: queued.state,
        pollPath: `/admin/procurement/connectors/tests/${queued.requestId}` };
      return { id: account, result, metadata: { requestId: queued.requestId, offerId: offer, accountId: account, quantity } };
    });
  }

  createBatch(actor: string, input: unknown) {
    const body = v.object(input, ['quoteId', 'quantity', 'maxTotalMinor', 'currency', 'expiresAt']);
    const quote = v.uuid(body.quoteId), quantity = v.integer(body.quantity, 0, 1, 1000);
    const maxTotal = minor(body.maxTotalMinor), currency = v.text(body.currency, 8), expires = v.date(body.expiresAt, true);
    if (!/^[A-Z][A-Z0-9]{2,7}$/.test(currency)) return v.invalid();
    return auditedMutation(this.db, actor, 'procurement.batch.create', 'procurement_intent', async c => {
      const result = (await c.query('SELECT public.procurement_create_batch($1,$2,$3,$4,$5,$6) AS result',
        [actor, quote, quantity, maxTotal, currency, expires])).rows[0].result;
      if (result.state !== 'PREPARING') throw new ProcurementRefusal(result.reason);
      return { id: result.intentId, result, replayed: result.replayed === true,
        metadata: { quoteId: quote, quantity, maxTotalMinor: maxTotal, currency, jobId: result.jobId, reference: result.reference } };
    });
  }

  cancel(actor: string, job: string) {
    const id = v.uuid(job);
    return auditedMutation(this.db, actor, 'procurement.job.cancel', 'procurement_job', async c => {
      const cancelled = (await c.query('SELECT public.procurement_cancel_job($1,$2) AS result', [actor, id])).rows[0].result;
      if (!cancelled) throw new ProcurementRefusal('NOT_CANCELLABLE');
      return { id, result: { id, state: 'CANCELLED' } };
    });
  }

  approvePolicy(actor: string, input: unknown) {
    const body = v.object(input, ['accountId', 'environment', 'offerIds', 'currency', 'maxPerPurchaseMinor', 'maxPeriodTotalMinor',
      'periodTimezone', 'maxExposureMinor', 'maxBuyerExposureMinor', 'maxUnsoldUnits', 'maxConcurrency', 'maxBatchQuantity',
      'buyerDemandEnabled', 'balanceMaxAgeSeconds', 'validFrom', 'validUntil']);
    const account = v.uuid(body.accountId);
    if (!Array.isArray(body.offerIds) || !body.offerIds.length || body.offerIds.length > 32) return v.invalid();
    const fields = {
      environment: v.enumeration(body.environment, ['FIXTURE', 'SANDBOX', 'LIVE']),
      offerIds: body.offerIds.map(v.uuid), currency: v.text(body.currency, 8),
      maxPerPurchaseMinor: minor(body.maxPerPurchaseMinor), maxPeriodTotalMinor: minor(body.maxPeriodTotalMinor),
      periodTimezone: v.text(body.periodTimezone, 64), maxExposureMinor: minor(body.maxExposureMinor),
      maxBuyerExposureMinor: minor(body.maxBuyerExposureMinor, true), maxUnsoldUnits: v.integer(body.maxUnsoldUnits, 0, 1, 100000),
      maxConcurrency: v.integer(body.maxConcurrency, 0, 1, 16), maxBatchQuantity: v.integer(body.maxBatchQuantity, 0, 1, 1000),
      buyerDemandEnabled: v.boolean(body.buyerDemandEnabled), balanceMaxAgeSeconds: v.integer(body.balanceMaxAgeSeconds, 0, 5, 3600),
      validFrom: body.validFrom === undefined ? undefined : v.date(body.validFrom), validUntil: v.date(body.validUntil, true),
    };
    return auditedMutation(this.db, actor, 'procurement.policy.approve', 'procurement_policy', async c => {
      try {
        const result = (await c.query('SELECT public.procurement_approve_policy($1,$2,$3) AS result', [actor, account, fields])).rows[0].result;
        return { id: result.id, result, metadata: { accountId: account, revision: result.revision, ...fields } };
      } catch (error) {
        // Task 3.9 (Owner item 7): automatic purchase is approved for VND wallets only.
        if (error instanceof Error && error.message === 'Automatic purchase requires a VND wallet') throw new ProcurementRefusal('AUTO_WALLET_NOT_VND');
        throw error;
      }
    });
  }

  revokePolicy(actor: string, policy: string) {
    const id = v.uuid(policy);
    return auditedMutation(this.db, actor, 'procurement.policy.revoke', 'procurement_policy', async c => {
      const revoked = (await c.query('SELECT public.procurement_revoke_policy($1,$2) AS result', [actor, id])).rows[0].result;
      return { id, result: { id, revoked }, replayed: !revoked };
    });
  }

  setControls(actor: string, input: unknown) {
    const body = v.object(input, ['stopNewPurchases', 'emergencyConnectionStop', 'reason']);
    const reason = v.text(body.reason, 200);
    if (/[\u0000-\u001f\u007f]/.test(reason)) return v.invalid();
    return auditedMutation(this.db, actor, 'procurement.controls.set', 'procurement_controls', async c => {
      const result = (await c.query('SELECT public.procurement_set_controls($1,$2,$3,$4) AS result',
        [actor, v.boolean(body.stopNewPurchases), v.boolean(body.emergencyConnectionStop), reason])).rows[0].result;
      return { id: '00000000-0000-0000-0000-000000000000', result, metadata: { ...result, reason } };
    });
  }
}

@Controller('admin/procurement')
@UseGuards(AdminTransportGuard, AdminGuard)
export class ProcurementController {
  constructor(private readonly procurement: ProcurementAdmin) {}
  @Get('overview') overview(@Query() q: unknown) { return this.procurement.overview(q); }
  @Get('jobs/:jobId') job(@Param('jobId') id: string) { return this.procurement.job(id); }
  @Post('jobs/:jobId/cancel') cancel(@Req() r: AdminRequest, @Param('jobId') id: string) { return this.procurement.cancel(r.admin.id, id); }
  @Post('quotes') quote(@Req() r: AdminRequest, @Body() b: unknown) { return this.procurement.quote(r.admin.id, b); }
  @Post('batches') batch(@Req() r: AdminRequest, @Body() b: unknown) { return this.procurement.createBatch(r.admin.id, b); }
  @Post('policies') policy(@Req() r: AdminRequest, @Body() b: unknown) { return this.procurement.approvePolicy(r.admin.id, b); }
  @Post('policies/:policyId/revoke') revoke(@Req() r: AdminRequest, @Param('policyId') id: string) { return this.procurement.revokePolicy(r.admin.id, id); }
  @Post('controls') controls(@Req() r: AdminRequest, @Body() b: unknown) { return this.procurement.setControls(r.admin.id, b); }
}

// W6 follow-up: refusals of a queued supplier request (quote, catalog sync) keep their fixed code.
const queueCodes = new Set(['EMERGENCY_CONNECTION_STOP', 'MANUAL_SUPPLIER', 'QUANTITY_OUT_OF_RANGE', 'CONNECTOR_NOT_APPROVED',
  'CONNECTOR_BINDING_REVOKED', 'CONNECTOR_TEST_RATE_LIMITED']);
export function queueRefusal(error: unknown): never {
  const message = error instanceof Error ? error.message : '';
  if (queueCodes.has(message)) throw new ProcurementRefusal(message, message === 'CONNECTOR_TEST_RATE_LIMITED' ? 429 : 409);
  return businessError(error) as never;
}
