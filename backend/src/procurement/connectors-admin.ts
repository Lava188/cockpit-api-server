import { Body, Controller, Get, Inject, Injectable, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import type { PoolClient } from 'pg';
import { AdminGuard, AdminTransportGuard, type AdminRequest } from '../admin/auth.js';
import { AdminDatabase } from '../admin/database.js';
import { auditedMutation, businessError } from '../admin/mutation.js';
import * as v from '../admin/validation.js';
import { ProcurementRefusal, procurementReasons, type ProcurementReason } from './errors.js';
import { INTERPRETER_VERSION, PROFILE_SCHEMA_VERSION, type ProfileFieldError, type ProfileValidator } from './profile/contract.js';

// Task 3.10: "Kết nối nguồn" Admin API. Connector profiles and immutable revisions, reviews (read test, approval,
// revocation), account bindings by secret reference, native wallets and VND-funded credit lots.
// Every write is an actor-checked SECURITY DEFINER function inside an audited mutation. Audit metadata never holds
// the profile document; a secret reference is a name, never a secret value.

export const PROFILE_VALIDATOR = 'PROFILE_VALIDATOR';

// Placeholder until the profile engine is wired in: every document is refused, nothing is stored.
export const unwiredProfileValidator: ProfileValidator = {
  validate: () => ({ ok: false, errors: [{ path: '', code: 'ENGINE_NOT_WIRED', message: 'Bộ kiểm tra cấu hình chưa được nối' }] }),
};

// Database refusal codes and their short Vietnamese text for the dashboard.
export const connectorRefusalMessages = {
  PROFILE_INVALID: 'Cấu hình kết nối không hợp lệ',
  CONNECTOR_SUPPLIER_MANUAL: 'Nhà cung cấp mua tay không dùng cấu hình kết nối',
  CONNECTOR_PROFILE_EXISTS: 'Nhà cung cấp đã có cấu hình; hãy thêm phiên bản mới',
  CONNECTOR_REVISION_CONFLICT: 'Cấu hình vừa được người khác đổi; hãy tải lại',
  CONNECTOR_DIGEST_EXISTS: 'Nội dung này đã có ở một phiên bản trước',
  CONNECTOR_DOCUMENT_INVALID: 'Tài liệu cấu hình không hợp lệ',
  CONNECTOR_DOCUMENT_SECRET: 'Tài liệu có vẻ chứa khóa bí mật; chỉ dùng tên tham chiếu',
  CONNECTOR_DIGEST_INVALID: 'Mã băm cấu hình không hợp lệ',
  CONNECTOR_CAPABILITIES_INVALID: 'Danh sách khả năng không hợp lệ',
  CONNECTOR_HOSTS_INVALID: 'Danh sách máy chủ không hợp lệ',
  CONNECTOR_REVIEW_INVALID: 'Yêu cầu duyệt không hợp lệ',
  CONNECTOR_READ_TEST_REQUIRED: 'Cần một lần thử đọc thành công trước khi duyệt',
  CONNECTOR_READ_TEST_STALE: 'Lần thử đọc đã quá 7 ngày; hãy thử lại',
  CONNECTOR_READ_APPROVAL_REQUIRED: 'Cần duyệt quyền đọc trước khi duyệt quyền mua',
  CONNECTOR_CREATE_UNSUPPORTED: 'Phiên bản này không hỗ trợ tạo đơn',
  CONNECTOR_CONFIRM_REQUIRED: 'Cần xác nhận rõ ràng để duyệt quyền mua',
  CONNECTOR_EVIDENCE_REQUIRED: 'Cần mã bằng chứng kiểm thử để duyệt quyền mua',
  CONNECTOR_NOT_APPROVED: 'Phiên bản chưa được duyệt cho phạm vi và môi trường này',
  CONNECTOR_READ_TEST_WORKER_ONLY: 'Chỉ tiến trình mua mới ghi kết quả thử đọc thật',
  CONNECTOR_SECRET_REF_INVALID: 'Tên tham chiếu khóa không hợp lệ',
  CONNECTOR_ACCOUNT_MISMATCH: 'Tài khoản không thuộc nhà cung cấp của cấu hình',
  CONNECTOR_BINDING_ACTIVE: 'Tài khoản đang có kết nối; hãy thu hồi trước',
  CONNECTOR_BINDING_READ_ONLY: 'Kết nối chỉ có quyền đọc, không tạo được đơn mua',
  CONNECTOR_BINDING_REVOKED: 'Kết nối của tài khoản đã bị thu hồi',
  AUTO_WALLET_NOT_VND: 'Ví kế toán phải là VND',
  CREDIT_NATIVE_INVALID: 'Đơn vị coin không hợp lệ',
  CREDIT_NATIVE_FIXED: 'Đơn vị coin của ví đã cố định',
  CREDIT_WALLET_NOT_NATIVE: 'Ví chưa khai báo đơn vị coin',
  CREDIT_TOPUP_INVALID: 'Thông tin nạp không hợp lệ',
  CREDIT_TOPUP_CONFLICT: 'Mã nạp đã ghi với thông tin khác',
  CREDIT_CORRECTION_INVALID: 'Điều chỉnh không hợp lệ',
  CREDIT_NEGATIVE: 'Điều chỉnh làm số dư lô bị âm',
  CREDIT_INSUFFICIENT: 'Không đủ coin đã nạp',
  CREDIT_AMOUNT_INVALID: 'Số coin không hợp lệ',
  CREDIT_WALLET_MISMATCH: 'Ví không thuộc nhà cung cấp của đơn mua tay',
  CREDIT_DEBIT_MISMATCH: 'Đơn mua tay đã trừ coin với số khác',
  CREDIT_VALUATION_CHANGED: 'Giá trị coin vừa thay đổi; hãy thử lại',
  CONNECTOR_TEST_INVALID: 'Yêu cầu thử kết nối không hợp lệ',
  CONNECTOR_TEST_ENVIRONMENT: 'Môi trường thử không khớp với nhà cung cấp',
  CONNECTOR_TEST_UNSUPPORTED: 'Phiên bản này không hỗ trợ kiểu thử này',
  CONNECTOR_TEST_RATE_LIMITED: 'Đã thử quá 10 lần trong một giờ; hãy chờ thêm',
  CREDIT_REQUEST_CONFLICT: 'Mã yêu cầu đã dùng cho nội dung khác',
  SENSITIVE_TEXT: 'Nội dung trông giống khoá bí mật — không lưu',
  CONNECTOR_DENOMINATION_MISMATCH: 'Đơn vị tiền của ví khác với hồ sơ kết nối',
  CONNECTOR_REVISION_REVOKED: 'Phiên bản đã bị thu hồi quyền đọc; cần tạo phiên bản mới',
  CONNECTOR_ALREADY_APPROVED: 'Phiên bản đã được duyệt',
} as const satisfies Partial<Record<ProcurementReason, string>>;
type ConnectorRefusal = keyof typeof connectorRefusalMessages;
const badRequest = new Set<string>(['PROFILE_INVALID', 'CONNECTOR_DOCUMENT_INVALID', 'CONNECTOR_DOCUMENT_SECRET', 'CONNECTOR_DIGEST_INVALID',
  'CONNECTOR_CAPABILITIES_INVALID', 'CONNECTOR_HOSTS_INVALID', 'CONNECTOR_REVIEW_INVALID', 'CONNECTOR_CONFIRM_REQUIRED',
  'CONNECTOR_EVIDENCE_REQUIRED', 'CONNECTOR_SECRET_REF_INVALID', 'CREDIT_NATIVE_INVALID', 'CREDIT_TOPUP_INVALID',
  'CREDIT_CORRECTION_INVALID', 'CREDIT_AMOUNT_INVALID', 'CONNECTOR_TEST_INVALID', 'SENSITIVE_TEXT']);
const statusOf = (code: string) => code === 'CONNECTOR_TEST_RATE_LIMITED' ? 429 : badRequest.has(code) ? 400 : 409;

function refuse(error: unknown): never {
  const message = error instanceof Error ? error.message : '';
  if (Object.hasOwn(connectorRefusalMessages, message) && (procurementReasons as readonly string[]).includes(message)) {
    throw new ProcurementRefusal(message as ConnectorRefusal, statusOf(message));
  }
  businessError(error);
}
async function call(c: PoolClient, sql: string, params: unknown[]) {
  try { return (await c.query(sql, params)).rows[0].result; } catch (error) { refuse(error); }
}

const SECRET_REF = /^[a-z][a-z0-9._-]{2,63}$/;
const REF = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const environments = ['FIXTURE', 'SANDBOX', 'LIVE'];
const testKinds = ['CONNECTION', 'CATALOG_PREVIEW'];
const reviewKinds = ['READ_TEST_PASSED', 'READ_TEST_FAILED', 'APPROVED', 'REVOKED'];
const scopes = ['READ', 'CREATE'];
const MAX_DOCUMENT_BYTES = 65536;

const freeText = (value: unknown, min: number, max: number) => {
  if (typeof value !== 'string') return v.invalid();
  const clean = value.trim();
  if (clean.length < min || clean.length > max || /[\u0000-\u001f\u007f]/.test(clean)) return v.invalid();
  return clean;
};
const optionalText = (value: unknown, max: number) => value === undefined || value === null || value === '' ? null : freeText(value, 1, max);
const positive = (value: unknown) => {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,17}$/.test(value)) return v.invalid();
  return value;
};
const signed = (value: unknown) => {
  if (typeof value !== 'string' || !/^(0|-?[1-9][0-9]{0,17})$/.test(value)) return v.invalid();
  return value;
};
const evidenceObject = (value: unknown) => {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return v.invalid();
  if (Buffer.byteLength(JSON.stringify(value)) > 16384) return v.invalid();
  return value;
};
const documentObject = (value: unknown) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return v.invalid();
  if (Buffer.byteLength(JSON.stringify(value)) > MAX_DOCUMENT_BYTES) return v.invalid();
  return value;
};

export type ProfileInvalid = { ok: false; reason: 'PROFILE_INVALID'; message: string; errors: ProfileFieldError[] };

@Injectable()
export class ConnectorsAdmin {
  constructor(private readonly db: AdminDatabase, @Inject(PROFILE_VALIDATOR) private readonly validator: ProfileValidator) {}

  private read(sql: string, params: unknown[]) {
    return this.db.pool.query(sql, params).then(r => r.rows[0].result, refuse);
  }

  // The engine is the only source of digest, capabilities and hosts; the database never computes them.
  private validate(document: unknown) {
    let result;
    try { result = this.validator.validate(document); } catch {
      return { invalid: { ok: false, reason: 'PROFILE_INVALID', message: connectorRefusalMessages.PROFILE_INVALID,
        errors: [{ path: '', code: 'VALIDATOR_FAILED', message: 'Bộ kiểm tra cấu hình gặp lỗi' }] } as ProfileInvalid };
    }
    if (!result.ok) {
      return { invalid: { ok: false, reason: 'PROFILE_INVALID', message: connectorRefusalMessages.PROFILE_INVALID,
        errors: result.errors.slice(0, 100).map(e => ({ path: String(e.path).slice(0, 300), code: String(e.code).slice(0, 80),
          message: String(e.message).slice(0, 300) })) } as ProfileInvalid };
    }
    return { valid: result };
  }

  list(actor: string) { return this.read('SELECT public.procurement_connector_list($1) AS result', [actor]); }

  detail(actor: string, id: string) {
    return this.read('SELECT public.procurement_connector_detail($1,$2) AS result', [actor, v.uuid(id)]);
  }

  async create(actor: string, input: unknown) {
    const body = v.object(input, ['supplierId', 'document']);
    const supplierId = v.uuid(body.supplierId);
    const document = documentObject(body.document);
    const { invalid, valid } = this.validate(document);
    if (invalid) return invalid;
    return auditedMutation(this.db, actor, 'procurement.connector.profile.create', 'procurement_connector_profile', async c => {
      const result = await call(c, 'SELECT public.procurement_connector_profile_create($1,$2,$3,$4,$5,$6,$7,$8) AS result',
        [actor, supplierId, JSON.stringify(document), valid!.digest, PROFILE_SCHEMA_VERSION, INTERPRETER_VERSION,
          JSON.stringify(valid!.capabilities), valid!.hosts]);
      return { id: result.profileId, result: { ok: true, ...result }, replayed: result.replayed,
        metadata: { supplierId, revision: result.revision.revision, digest: result.revision.digest, hosts: result.revision.hosts } };
    });
  }

  async addRevision(actor: string, id: string, input: unknown) {
    const profileId = v.uuid(id);
    const body = v.object(input, ['expectedLatestRevision', 'document']);
    if (typeof body.expectedLatestRevision !== 'number') return v.invalid();
    const expected = v.integer(body.expectedLatestRevision, 0, 1, 100000);
    const document = documentObject(body.document);
    const { invalid, valid } = this.validate(document);
    if (invalid) return invalid;
    return auditedMutation(this.db, actor, 'procurement.connector.revision.add', 'procurement_connector_profile', async c => {
      const result = await call(c, 'SELECT public.procurement_connector_revision_add($1,$2,$3,$4,$5,$6,$7,$8,$9) AS result',
        [actor, profileId, expected, JSON.stringify(document), valid!.digest, PROFILE_SCHEMA_VERSION, INTERPRETER_VERSION,
          JSON.stringify(valid!.capabilities), valid!.hosts]);
      return { id: profileId, result: { ok: true, ...result }, replayed: result.replayed,
        metadata: { expectedLatestRevision: expected, revision: result.revision.revision, digest: result.revision.digest } };
    });
  }

  async review(actor: string, id: string, input: unknown) {
    const revisionId = v.uuid(id);
    const body = v.object(input, ['kind', 'environment', 'scope', 'evidence', 'confirm', 'evidenceRef']);
    const kind = v.enumeration(body.kind, reviewKinds);
    const environment = v.enumeration(body.environment, environments);
    const scope = body.scope === undefined || body.scope === null ? null : v.enumeration(body.scope, scopes);
    const evidence = evidenceObject(body.evidence);
    const confirm = body.confirm === undefined ? false : v.boolean(body.confirm);
    const evidenceRef = optionalText(body.evidenceRef, 300);
    return auditedMutation(this.db, actor, 'procurement.connector.review.' + kind.toLowerCase(), 'procurement_connector_revision', async c => {
      const result = await call(c, 'SELECT public.procurement_connector_review_record($1,$2,$3,$4,$5,$6,$7,$8) AS result',
        [actor, revisionId, kind, environment, scope, JSON.stringify(evidence), confirm, evidenceRef]);
      return { id: revisionId, result, replayed: result.replayed,
        metadata: { kind, environment, ...(scope && { scope }), // W8 #16: the reference text stays in the review row; the audit keeps only its length.
          ...(evidenceRef && { evidenceRefLength: evidenceRef.length }),
          ...(result.revokedBindings && { revokedBindings: result.revokedBindings }) } };
    });
  }

  async activateBinding(actor: string, input: unknown) {
    const body = v.object(input, ['accountId', 'revisionId', 'secretRef', 'scope']);
    const accountId = v.uuid(body.accountId);
    const revisionId = v.uuid(body.revisionId);
    if (typeof body.secretRef !== 'string' || !SECRET_REF.test(body.secretRef)) return v.invalid();
    const secretRef = body.secretRef;
    const scope = v.enumeration(body.scope, scopes);
    return auditedMutation(this.db, actor, 'procurement.connector.binding.activate', 'procurement_account_binding', async c => {
      const result = await call(c, 'SELECT public.procurement_connector_binding_activate($1,$2,$3,$4,$5) AS result',
        [actor, accountId, revisionId, secretRef, scope]);
      // The secret reference is a name in the runtime secret store, never the secret itself.
      return { id: result.id, result, replayed: result.replayed, metadata: { accountId, revisionId, scope, secretRef } };
    });
  }

  async revokeBinding(actor: string, id: string, input: unknown) {
    const bindingId = v.uuid(id);
    const body = v.object(input, ['reason']);
    const reason = freeText(body.reason, 3, 300);
    return auditedMutation(this.db, actor, 'procurement.connector.binding.revoke', 'procurement_account_binding', async c => {
      const result = await call(c, 'SELECT public.procurement_connector_binding_revoke($1,$2,$3) AS result', [actor, bindingId, reason]);
      return { id: bindingId, result, replayed: result.replayed, metadata: { accountId: result.accountId } };
    });
  }

  async declareNative(actor: string, id: string, input: unknown) {
    const walletId = v.uuid(id);
    const body = v.object(input, ['currency', 'scale']);
    if (typeof body.currency !== 'string' || !/^[A-Z][A-Z0-9]{2,7}$/.test(body.currency) || body.currency === 'VND') return v.invalid();
    if (typeof body.scale !== 'number') return v.invalid();
    const currency = body.currency;
    const scale = v.integer(body.scale, 0, 0, 8);
    return auditedMutation(this.db, actor, 'procurement.wallet.native.declare', 'procurement_wallet', async c => {
      const result = await call(c, 'SELECT public.procurement_native_wallet_declare($1,$2,$3,$4) AS result', [actor, walletId, currency, scale]);
      return { id: walletId, result, replayed: result.replayed, metadata: { currency, scale } };
    });
  }

  credit(actor: string, id: string) {
    return this.read('SELECT public.procurement_credit_summary($1,$2) AS result', [actor, v.uuid(id)]);
  }

  async topup(actor: string, id: string, input: unknown) {
    const walletId = v.uuid(id);
    const body = v.object(input, ['topupRef', 'vndPaid', 'nativeCreditedMinor', 'creditedAt', 'evidenceRef', 'note']);
    if (typeof body.topupRef !== 'string' || !REF.test(body.topupRef)) return v.invalid();
    const fields = { topupRef: body.topupRef, vndPaid: positive(body.vndPaid), nativeCreditedMinor: positive(body.nativeCreditedMinor),
      creditedAt: v.date(body.creditedAt), evidenceRef: freeText(body.evidenceRef, 1, 300), note: optionalText(body.note, 500) };
    return auditedMutation(this.db, actor, 'procurement.credit.topup', 'procurement_credit_lot', async c => {
      const result = await call(c, 'SELECT public.procurement_credit_topup($1,$2,$3) AS result', [actor, walletId, JSON.stringify(fields)]);
      return { id: result.id, result, replayed: result.replayed,
        metadata: { walletId, topupRef: fields.topupRef, vndPaid: fields.vndPaid, nativeCreditedMinor: fields.nativeCreditedMinor,
          evidenceRefLength: fields.evidenceRef.length } };
    });
  }

  async correct(actor: string, id: string, input: unknown) {
    const lotId = v.uuid(id);
    // W6 follow-up: requestId (UUID) makes a correction idempotent: the same body replays the same entry.
    const body = v.object(input, ['requestId', 'nativeDeltaMinor', 'vndDelta', 'reason']);
    const requestId = v.uuid(body.requestId);
    const nativeDelta = signed(body.nativeDeltaMinor);
    const vndDelta = signed(body.vndDelta);
    if (nativeDelta === '0' && vndDelta === '0') return v.invalid();
    const reason = freeText(body.reason, 3, 300);
    return auditedMutation(this.db, actor, 'procurement.credit.correction', 'procurement_credit_lot', async c => {
      const result = await call(c, 'SELECT public.procurement_credit_correction($1,$2,$3,$4,$5,$6) AS result',
        [actor, lotId, requestId, nativeDelta, vndDelta, reason]);
      return { id: lotId, result, replayed: result.replayed === true,
        metadata: { entryId: String(result.id), requestId, nativeDeltaMinor: nativeDelta, vndDelta } };
    });
  }

  // W6: the Admin only queues a connection test or catalog preview; the procurement worker runs it with the
  // read-only executor (the worker stays the only supplier egress). Frozen contract for the dashboard.
  async requestTest(actor: string, id: string, input: unknown) {
    const revisionId = v.uuid(id);
    const body = v.object(input, ['kind', 'environment', 'accountId', 'secretRef']);
    const kind = v.enumeration(body.kind, testKinds);
    const environment = v.enumeration(body.environment, environments);
    const accountId = body.accountId === undefined || body.accountId === null ? null : v.uuid(body.accountId);
    let secretRef: string | null = null;
    if (body.secretRef !== undefined && body.secretRef !== null) {
      if (typeof body.secretRef !== 'string' || !SECRET_REF.test(body.secretRef)) return v.invalid();
      secretRef = body.secretRef;
    }
    if (!accountId && !secretRef) return v.invalid();
    return auditedMutation(this.db, actor, 'procurement.connector.test.request', 'procurement_connector_revision', async c => {
      const result = await call(c, 'SELECT public.procurement_connector_test_request($1,$2,$3,$4,$5,$6) AS result',
        [actor, revisionId, kind, environment, accountId, secretRef]);
      return { id: revisionId, result: { testId: result.testId, state: result.state },
        metadata: { testId: result.testId, kind, environment, accountId, secretRef } };
    });
  }

  getTest(actor: string, id: string) {
    return this.read('SELECT public.procurement_connector_test_get($1,$2) AS result', [actor, v.uuid(id)]);
  }

  // W6: low-coin alert threshold in native minor units of the coin wallets (0 = off).
  async setCreditLow(actor: string, input: unknown) {
    const body = v.object(input, ['thresholdNativeMinor']);
    const threshold = body.thresholdNativeMinor === '0' ? '0' : positive(body.thresholdNativeMinor);
    return auditedMutation(this.db, actor, 'procurement.credit.low.set', 'procurement_spend_settings', async c => {
      const result = await call(c, 'SELECT public.procurement_credit_low_set($1,$2) AS result', [actor, threshold]);
      return { id: '00000000-0000-0000-0000-000000000000', result, metadata: { thresholdNativeMinor: threshold } };
    });
  }
}

@Controller('admin/procurement/connectors')
@UseGuards(AdminTransportGuard, AdminGuard)
export class ConnectorsAdminController {
  constructor(private readonly connectors: ConnectorsAdmin) {}
  private static unprocessable<T>(res: Response, result: T) {
    if (result && typeof result === 'object' && (result as { ok?: unknown }).ok === false) res.status(422);
    return result;
  }
  @Get() list(@Req() r: AdminRequest) { return this.connectors.list(r.admin.id); }
  @Get('tests/:testId') test(@Req() r: AdminRequest, @Param('testId') id: string) { return this.connectors.getTest(r.admin.id, id); }
  @Post('revisions/:id/tests') requestTest(@Req() r: AdminRequest, @Param('id') id: string, @Body() b: unknown) {
    return this.connectors.requestTest(r.admin.id, id, b);
  }
  @Post('credit/low') creditLow(@Req() r: AdminRequest, @Body() b: unknown) { return this.connectors.setCreditLow(r.admin.id, b); }
  @Get('wallets/:walletId/credit') credit(@Req() r: AdminRequest, @Param('walletId') id: string) { return this.connectors.credit(r.admin.id, id); }
  @Get(':profileId') detail(@Req() r: AdminRequest, @Param('profileId') id: string) { return this.connectors.detail(r.admin.id, id); }
  @Post() async create(@Req() r: AdminRequest, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return ConnectorsAdminController.unprocessable(res, await this.connectors.create(r.admin.id, b));
  }
  @Post('bindings') activate(@Req() r: AdminRequest, @Body() b: unknown) { return this.connectors.activateBinding(r.admin.id, b); }
  @Post('bindings/:id/revoke') revoke(@Req() r: AdminRequest, @Param('id') id: string, @Body() b: unknown) {
    return this.connectors.revokeBinding(r.admin.id, id, b);
  }
  @Post('revisions/:id/reviews') review(@Req() r: AdminRequest, @Param('id') id: string, @Body() b: unknown) {
    return this.connectors.review(r.admin.id, id, b);
  }
  @Post('wallets/:walletId/native') native(@Req() r: AdminRequest, @Param('walletId') id: string, @Body() b: unknown) {
    return this.connectors.declareNative(r.admin.id, id, b);
  }
  @Post('wallets/:walletId/credit/topups') topup(@Req() r: AdminRequest, @Param('walletId') id: string, @Body() b: unknown) {
    return this.connectors.topup(r.admin.id, id, b);
  }
  @Post('credit/lots/:lotId/corrections') correct(@Req() r: AdminRequest, @Param('lotId') id: string, @Body() b: unknown) {
    return this.connectors.correct(r.admin.id, id, b);
  }
  @Post(':profileId/revisions') async revision(@Req() r: AdminRequest, @Param('profileId') id: string, @Body() b: unknown,
    @Res({ passthrough: true }) res: Response) {
    return ConnectorsAdminController.unprocessable(res, await this.connectors.addRevision(r.admin.id, id, b));
  }
}
