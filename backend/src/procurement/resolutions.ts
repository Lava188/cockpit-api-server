import { Body, Controller, Get, Injectable, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AdminGuard, AdminTransportGuard, type AdminRequest } from '../admin/auth.js';
import { AdminDatabase } from '../admin/database.js';
import { auditedMutation, businessError } from '../admin/mutation.js';
import * as v from '../admin/validation.js';
import { ProcurementRefusal, procurementReasons } from './errors.js';

// Task 3.9 (Owner item 2): Admin resolution of stuck holds ("Đơn cần xử lý"). Money is never released on a
// timeout or "not found"; one of four final, audited, idempotent actions decides what happened.

const actions = ['RELOOKUP', 'GOODS_RECEIVED', 'CHARGED_NO_GOODS', 'NOT_CHARGED'];
const evidenceKinds = ['SUPPLIER_ORDER', 'TRANSACTION', 'BALANCE', 'OTHER'];
const refusals = ['ALREADY_RESOLVED', 'LIVE_WORKER_LEASE', 'RELOOKUP_ACTIVE', 'JOB_NOT_RESOLVABLE', 'HOLD_NOT_HELD',
  'RESOLUTION_REPLAY_MISMATCH', 'CHARGE_EVIDENCE_CONFLICT', 'BALANCE_EVIDENCE_REQUIRED', 'CHARGE_REQUIRED', 'GOODS_NOT_LINKED',
  'GOODS_ALREADY_LINKED', 'SOURCE_VALIDATION_FAILED',
  // W6 follow-up: coin jobs.
  'CREDIT_OVERRUN', 'CREDIT_NOT_HELD', 'CREDIT_REFUND_EXCEEDS', 'CREDIT_REQUEST_CONFLICT', 'CREDIT_AMOUNT_INVALID',
  'CREDIT_SETTLEMENT_MISMATCH', 'CREDIT_WALLET_NOT_NATIVE', 'SENSITIVE_TEXT'];
const creditActions = ['CREDIT_SETTLE', 'CREDIT_RELEASE', 'CREDIT_REFUND'];

const amount = (value: unknown, signed: boolean) => {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !(signed ? /^-?(0|[1-9][0-9]{0,17})$/ : /^(0|[1-9][0-9]{0,17})$/).test(value)) return v.invalid();
  return value;
};
const freeText = (value: unknown, min: number, max: number) => {
  if (typeof value !== 'string') return v.invalid();
  const clean = value.trim();
  if (clean.length < min || clean.length > max) return v.invalid();
  return clean;
};

function known(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  if (refusals.includes(message) && (procurementReasons as readonly string[]).includes(message)) {
    return new ProcurementRefusal(message,
      ['BALANCE_EVIDENCE_REQUIRED', 'CHARGE_REQUIRED', 'CREDIT_AMOUNT_INVALID', 'SENSITIVE_TEXT'].includes(message) ? 400 : 409);
  }
  return error;
}
async function call(c: PoolClient, sql: string, params: unknown[]) {
  try { return (await c.query(sql, params)).rows[0].result; } catch (error) { throw known(error); }
}

@Injectable()
export class ProcurementResolutions {
  constructor(private readonly db: AdminDatabase) {}

  async queue(actor: string, query: unknown) {
    const q = v.object(query, ['limit', 'cursor']);
    const limit = q.limit === undefined ? 25 : Number(q.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return v.invalid();
    let after: [string, string] | [null, null] = [null, null];
    if (q.cursor !== undefined) {
      const raw = typeof q.cursor === 'string' ? Buffer.from(q.cursor, 'base64url').toString() : '';
      const [at, id] = raw.split('|');
      if (!at || Number.isNaN(Date.parse(at))) return v.invalid();
      after = [at, v.uuid(id)];
    }
    try {
      const { rows: [row] } = await this.db.pool.query('SELECT public.procurement_resolution_queue($1,$2,$3,$4) AS result',
        [actor, limit, ...after]);
      const { items, more, totals } = row.result;
      const last = items[items.length - 1];
      return { items, totals, nextCursor: more && last
        // The database timestamp is kept verbatim (microseconds), so no row is skipped between pages.
        ? Buffer.from(`${last.holdCreatedAt}|${last.jobId}`).toString('base64url') : null };
    } catch (error) { businessError(error); }
  }

  async detail(actor: string, id: string) {
    const job = v.uuid(id);
    try {
      const { rows: [row] } = await this.db.pool.query(
        'SELECT public.procurement_resolution_detail($1,$2) AS result, public.procurement_resolution_credit($1,$2) AS coin', [actor, job]);
      // W6 follow-up: coin wallet jobs carry their coin reservation ("coin đang giữ") and the credit actions that apply.
      return row.result && typeof row.result === 'object' ? { ...row.result, coin: row.coin } : row.result;
    } catch (error) { businessError(error); }
  }

  async resolve(actor: string, id: string, input: unknown) {
    const job = v.uuid(id);
    const body = v.object(input, ['requestId', 'action', 'note', 'evidence', 'chargeMinor', 'nativeChargeMinor', 'confirmNoCharge']);
    const requestId = v.uuid(body.requestId);
    const action = v.enumeration(body.action, actions);
    const evidence = v.object(body.evidence, ['kind', 'ref', 'beforeMinor', 'afterMinor']);
    const fields = {
      action, note: freeText(body.note, 3, 1000),
      evidence: { kind: v.enumeration(evidence.kind, evidenceKinds), ref: freeText(evidence.ref, 1, 300),
        beforeMinor: amount(evidence.beforeMinor, true), afterMinor: amount(evidence.afterMinor, true) },
      chargeMinor: amount(body.chargeMinor, false),
      // W6 follow-up: the supplier debit in native minor units, for a coin wallet job.
      nativeChargeMinor: amount(body.nativeChargeMinor, false),
      confirmNoCharge: body.confirmNoCharge === undefined ? false : v.boolean(body.confirmNoCharge),
    };
    if (/[\x00-\x1f\x7f]/.test(fields.evidence.ref)) return v.invalid();
    return auditedMutation(this.db, actor, 'procurement.resolution.' + action.toLowerCase(), 'procurement_job', async c => {
      const result = await call(c, 'SELECT public.procurement_resolve($1,$2,$3,$4) AS result',
        [actor, job, requestId, JSON.stringify(fields)]);
      // Notes and evidence references stay in the immutable resolution record, not in the audit metadata.
      return { id: job, result, replayed: result.replayed, metadata: { resolutionId: result.id, action, outcome: result.outcome, evidenceRefLength: fields.evidence.ref.length,
        ...(fields.chargeMinor !== null && { chargeMinor: fields.chargeMinor }),
        ...(fields.nativeChargeMinor !== null && { nativeChargeMinor: fields.nativeChargeMinor }) } };
    });
  }

  // W6 follow-up: explicit coin actions on one job, idempotent by requestId. CREDIT_SETTLE / CREDIT_RELEASE decide
  // a coin reservation a closed job still holds; CREDIT_REFUND re-credits refunded native units at the settled rate.
  async creditAction(actor: string, id: string, input: unknown) {
    const job = v.uuid(id);
    const body = v.object(input, ['requestId', 'action', 'nativeMinor', 'note']);
    const requestId = v.uuid(body.requestId);
    const action = v.enumeration(body.action, creditActions);
    const nativeMinor = amount(body.nativeMinor, false);
    if ((action === 'CREDIT_RELEASE') !== (nativeMinor === null) || nativeMinor === '0') return v.invalid();
    const fields = { action, note: freeText(body.note, 3, 300), ...(nativeMinor !== null && { nativeMinor }) };
    if (/[\x00-\x1f\x7f]/.test(fields.note)) return v.invalid();
    return auditedMutation(this.db, actor, 'procurement.credit.' + action.toLowerCase().replace('credit_', ''), 'procurement_job',
      async c => {
        const result = await call(c, 'SELECT public.procurement_credit_resolve($1,$2,$3,$4) AS result',
          [actor, job, requestId, JSON.stringify(fields)]);
        return { id: job, result, replayed: result.replayed === true,
          metadata: { requestId, action, ...(nativeMinor !== null && { nativeMinor }) } };
      });
  }
}

@Controller('admin/procurement')
@UseGuards(AdminTransportGuard, AdminGuard)
export class ProcurementResolutionsController {
  constructor(private readonly resolutions: ProcurementResolutions) {}
  @Get('resolutions') queue(@Req() r: AdminRequest, @Query() q: unknown) { return this.resolutions.queue(r.admin.id, q); }
  @Get('jobs/:id/resolutions') detail(@Req() r: AdminRequest, @Param('id') id: string) {
    return this.resolutions.detail(r.admin.id, id);
  }
  @Post('jobs/:id/resolutions') resolve(@Req() r: AdminRequest, @Param('id') id: string, @Body() b: unknown) {
    return this.resolutions.resolve(r.admin.id, id, b);
  }
  @Post('jobs/:id/credit-actions') creditAction(@Req() r: AdminRequest, @Param('id') id: string, @Body() b: unknown) {
    return this.resolutions.creditAction(r.admin.id, id, b);
  }
}
