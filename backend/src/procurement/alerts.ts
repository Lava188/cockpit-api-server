import { Body, Controller, Get, Injectable, Param, Patch, Post, Req, UseGuards, type OnApplicationBootstrap,
  type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Api, GrammyError, HttpError } from 'grammy';
import { AdminGuard, AdminTransportGuard, type AdminRequest } from '../admin/auth.js';
import type { PoolClient } from 'pg';
import { AdminDatabase } from '../admin/database.js';
import { auditedMutation, businessError } from '../admin/mutation.js';
import * as v from '../admin/validation.js';
import { ProcurementRefusal } from './errors.js';

// Task 3.9: Admin alerts (Owner items 4 and 6) and the pilot allow-list for Buyer-driven purchase (item 9).

const chatId = (value: unknown) => {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,18}$/.test(value) || BigInt(value) > 9223372036854775807n) return v.invalid();
  return value;
};
const note = (value: unknown) => {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.trim().length > 120 || /[\x00-\x1f\x7f]/.test(value)) return v.invalid();
  return value.trim() || null;
};

function known(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  if (message === 'Alert recipient disabled') return new ProcurementRefusal('ALERT_RECIPIENT_DISABLED');
  if (message === 'Alert chat is fixed' || message === 'Pilot Buyer is fixed') return new ProcurementRefusal('IDENTITY_FIXED');
  return error;
}
function refuse(error: unknown): never {
  const refusal = known(error);
  if (refusal instanceof ProcurementRefusal) throw refusal;
  businessError(error);
}
// Inside an audited mutation the refusal must be thrown from the transaction body so its reason survives.
async function call(c: PoolClient, sql: string, params: unknown[]) {
  try { return (await c.query(sql, params)).rows[0].result; } catch (error) { throw known(error); }
}

@Injectable()
export class ProcurementOperations {
  constructor(private readonly db: AdminDatabase) {}

  async alerts(actor: string) {
    try {
      const { rows } = await this.db.pool.query('SELECT public.procurement_alert_settings($1) AS result', [actor]);
      return { ...rows[0].result, sender: ProcurementAlertSender.status };
    } catch (error) { refuse(error); }
  }

  async addRecipient(actor: string, input: unknown) {
    const body = v.object(input, ['chatId']);
    const chat = chatId(body.chatId);
    return auditedMutation(this.db, actor, 'procurement.alert.recipient_create', 'procurement_alert_recipient', async c => {
      const result = await call(c, 'SELECT public.procurement_alert_recipient_set($1,NULL,$2,true) AS result', [actor, chat]);
      return { id: result.id, result, replayed: result.replayed, metadata: { chatId: chat } };
    });
  }

  async updateRecipient(actor: string, id: string, input: unknown) {
    const recipient = v.uuid(id);
    const body = v.object(input, ['enabled']);
    const enabled = v.boolean(body.enabled);
    return auditedMutation(this.db, actor, 'procurement.alert.recipient_update', 'procurement_alert_recipient', async c => {
      const result = await call(c, 'SELECT public.procurement_alert_recipient_set($1,$2,NULL,$3) AS result', [actor, recipient, enabled]);
      return { id: recipient, result, replayed: result.replayed, metadata: { enabled } };
    });
  }

  async testRecipient(actor: string, id: string) {
    const recipient = v.uuid(id);
    return auditedMutation(this.db, actor, 'procurement.alert.test', 'procurement_alert_recipient', async c => {
      const result = await call(c, 'SELECT public.procurement_alert_test($1,$2) AS result', [actor, recipient]);
      return { id: recipient, result, replayed: result.replayed, metadata: { alertId: result.alertId } };
    });
  }

  async pilots(actor: string) {
    try {
      const { rows } = await this.db.pool.query('SELECT public.procurement_pilot_list($1) AS result', [actor]);
      return { items: rows[0].result };
    } catch (error) { refuse(error); }
  }

  async addPilot(actor: string, input: unknown) {
    const body = v.object(input, ['botId', 'buyerId', 'note']);
    const bot = chatId(body.botId), buyer = chatId(body.buyerId), label = note(body.note);
    return auditedMutation(this.db, actor, 'procurement.pilot.create', 'procurement_pilot_buyer', async c => {
      const result = await call(c, 'SELECT public.procurement_pilot_set($1,NULL,$2,$3,true,$4) AS result', [actor, bot, buyer, label]);
      return { id: result.id, result, metadata: { botId: bot, buyerId: buyer } };
    });
  }

  async updatePilot(actor: string, id: string, input: unknown) {
    const pilot = v.uuid(id);
    const body = v.object(input, ['enabled', 'note']);
    const enabled = v.boolean(body.enabled);
    const label = body.note === undefined ? null : note(body.note) ?? '';
    return auditedMutation(this.db, actor, enabled ? 'procurement.pilot.enable' : 'procurement.pilot.revoke', 'procurement_pilot_buyer', async c => {
      const result = await call(c, 'SELECT public.procurement_pilot_set($1,$2,NULL,NULL,$3,$4) AS result', [actor, pilot, enabled, label]);
      return { id: pilot, result, metadata: { enabled } };
    });
  }
}

@Controller('admin/procurement')
@UseGuards(AdminTransportGuard, AdminGuard)
export class ProcurementOperationsController {
  constructor(private readonly ops: ProcurementOperations) {}
  @Get('alerts') alerts(@Req() r: AdminRequest) { return this.ops.alerts(r.admin.id); }
  @Post('alerts/recipients') addRecipient(@Req() r: AdminRequest, @Body() b: unknown) { return this.ops.addRecipient(r.admin.id, b); }
  @Patch('alerts/recipients/:id') updateRecipient(@Req() r: AdminRequest, @Param('id') id: string, @Body() b: unknown) {
    return this.ops.updateRecipient(r.admin.id, id, b);
  }
  @Post('alerts/recipients/:id/test') test(@Req() r: AdminRequest, @Param('id') id: string) { return this.ops.testRecipient(r.admin.id, id); }
  @Get('pilot-buyers') pilots(@Req() r: AdminRequest) { return this.ops.pilots(r.admin.id); }
  @Post('pilot-buyers') addPilot(@Req() r: AdminRequest, @Body() b: unknown) { return this.ops.addPilot(r.admin.id, b); }
  @Patch('pilot-buyers/:id') updatePilot(@Req() r: AdminRequest, @Param('id') id: string, @Body() b: unknown) {
    return this.ops.updatePilot(r.admin.id, id, b);
  }
}

// ---------------------------------------------------------------------------
// Message text. Only fixed labels, short ids, supplier/offer names and amounts: never credentials, customer ids,
// notes or supplier response text.
// ---------------------------------------------------------------------------
const labels: Record<string, string> = {
  DAILY_CAP: 'Chạm hạn mức chi tự động trong ngày',
  PERIOD_CAP: 'Chạm trần chi theo chính sách',
  PER_PURCHASE_CAP: 'Vượt trần mỗi lần mua',
  EXPOSURE_CAP: 'Đang giữ quá nhiều tiền',
  BUYER_EXPOSURE_CAP: 'Chạm trần giữ tiền của khách',
  UNSOLD_UNITS_CAP: 'Đã đủ tồn chưa bán',
  BATCH_QUANTITY_CAP: 'Lô quá lớn so với chính sách',
  QUANTITY_OUT_OF_RANGE: 'Số lượng ngoài khoảng nhà cung cấp cho phép',
  INSUFFICIENT_BALANCE: 'Ví nhà cung cấp không đủ số dư',
  AUTO_WALLET_NOT_VND: 'Ví không phải VND nên không được mua tự động',
  CATALOG_PRICE_CHANGED: 'Giá trong danh mục đã đổi, cần duyệt lại giá',
  CATALOG_TERMS_CHANGED: 'Mặt hàng trong danh mục đã đổi',
  CATALOG_UNAVAILABLE: 'Mặt hàng không còn bán',
  QUOTE_ABOVE_APPROVED_PRICE: 'Báo giá cao hơn giá đã duyệt',
  QUOTE_ABOVE_LIMIT: 'Báo giá vượt mức tối đa của đơn',
  QUOTE_AMOUNT_MISSING: 'Báo giá thiếu số tiền',
  QUOTE_UNUSABLE: 'Báo giá không dùng được',
  QUOTE_EXPIRED: 'Báo giá đã hết hạn',
  POLICY_MISSING: 'Chưa có chính sách mua',
  POLICY_REVOKED: 'Chính sách mua đã bị thu hồi',
  POLICY_EXPIRED: 'Chính sách mua hết hiệu lực',
  POLICY_CHANGED: 'Chính sách mua đã đổi',
  OFFER_NOT_AUTHORIZED: 'Gói nguồn chưa được duyệt trong chính sách',
  MANUAL_SUPPLIER: 'Nhà cung cấp chỉ mua thủ công',
  BUYER_DEMAND_DISABLED: 'Chính sách đã tắt mua theo yêu cầu của khách',
  SCOPE_MISMATCH: 'Cấu hình tài khoản, ví và gói không khớp',
  ENVIRONMENT_REALM_MISMATCH: 'Môi trường nhà cung cấp không khớp',
  CREATE_OUTCOME_UNKNOWN: 'Đã gửi đơn nhưng chưa rõ kết quả',
  LOOKUP_CONFLICT: 'Kết quả tra đơn mâu thuẫn',
  ORDER_ID_CONFLICT: 'Mã đơn nhà cung cấp không khớp',
  RECEIPT_CONFLICT: 'Dữ liệu giao hàng mâu thuẫn',
  REJECTED_CHARGE_UNPROVEN: 'Nhà cung cấp từ chối nhưng chưa rõ đã trừ tiền chưa',
  REJECTED_AFTER_CHARGE: 'Nhà cung cấp từ chối sau khi đã trừ tiền',
  SUPPLIER_REJECTED: 'Nhà cung cấp từ chối đơn',
  OUT_OF_STOCK: 'Nhà cung cấp hết hàng',
  INSUFFICIENT_FUNDS: 'Nhà cung cấp báo không đủ tiền',
  DELIVERY_OVERDUE: 'Quá hạn mà chưa nhận đủ hàng',
  CHARGE_ABOVE_APPROVED: 'Số tiền bị trừ vượt mức duyệt',
  SUPPLIER_OVERRUN: 'Số tiền bị trừ vượt mức duyệt',
  RECONCILE_REVIEW: 'Cần đối soát bằng tay',
  CONNECTOR_NOT_IMPLEMENTED: 'Kết nối nhà cung cấp chưa sẵn sàng',
  CONNECTOR_CONTRACT_INVALID: 'Cấu hình kết nối không hợp lệ',
  CONNECTOR_MISMATCH: 'Cấu hình kết nối không khớp',
  WORKER_ERROR: 'Worker gặp lỗi',
  TIMEOUT: 'Nhà cung cấp không phản hồi kịp',
  TRANSPORT: 'Không kết nối được nhà cung cấp',
  MALFORMED_RESPONSE: 'Nhà cung cấp trả dữ liệu không hợp lệ',
  NOT_DELIVERED: 'Nhà cung cấp chưa giao hàng',
  SKU_MISMATCH: 'Hàng giao không đúng mã',
  EXCESS_DELIVERY: 'Nhà cung cấp giao thừa hàng',
  HOLD_AGEING: 'Tiền giữ quá lâu chưa đối soát',
  DEADLINE: 'Đã quá hạn',
  DEADLINE_PASSED: 'Đã quá hạn',
  NOT_FOUND_UNPROVEN: 'Chưa tìm thấy đơn ở nhà cung cấp',
  RELOOKUP_EXHAUSTED: 'Đã tra lại 3 lần vẫn chưa rõ kết quả',
  RELOOKUP_REQUESTED: 'Admin yêu cầu tra lại',
  RELOOKUP_EXPIRED: 'Hết thời gian tra lại',
  CHARGE_CONFLICT: 'Số tiền bị trừ báo về không khớp lần trước',
  QUOTE_ARITHMETIC_MISMATCH: 'Báo giá cộng không khớp (đơn giá, phí, giảm giá, tổng)',
  GOODS_RECEIVED: 'Admin xác nhận đã nhận hàng',
  SUPPLIER_DISPUTE: 'Bị trừ tiền nhưng không nhận hàng, cần đòi lại tiền',
  NOT_CHARGED: 'Admin xác nhận không bị trừ tiền',
  PILOT_NOT_ALLOWED: 'Khách chưa có quyền mua tự động',
  // Task 3.10: profiled connectors and coin wallets.
  CREDENTIAL_REJECTED: 'Khoá API nhà cung cấp bị từ chối — kiểm tra và thay khoá',
  CREDIT_LOW: 'Coin sắp hết — cần nạp thêm',
  CREDIT_HELD: 'Đơn đã đóng nhưng coin vẫn đang giữ — cần chốt trừ hoặc trả coin',
  CREDIT_INSUFFICIENT: 'Không đủ coin để mua',
  CREDIT_OVERRUN: 'Số coin bị trừ vượt mức đã giữ',
  CREDIT_VALUATION_CHANGED: 'Giá trị coin đã đổi, sẽ tính lại',
  CREDIT_NOT_RESERVED: 'Chưa giữ coin cho đơn',
  CONNECTOR_BINDING_READ_ONLY: 'Tài khoản chỉ được đọc, không được mua',
  CONNECTOR_BINDING_REVOKED: 'Liên kết kết nối đã bị thu hồi',
  CONNECTOR_NOT_APPROVED: 'Kết nối chưa được duyệt để mua',
  LOOKUP_UNSUPPORTED: 'Kết nối không hỗ trợ tra đơn',
  REVIEW_REQUIRED: 'Kết quả từ nhà cung cấp cần kiểm tra',
};

const lowerFirst = (value: string) => value.charAt(0).toLowerCase() + value.slice(1);

export function alertLabel(code: string): string {
  if (labels[code]) return labels[code];
  if (code.endsWith('_REVIEW')) return 'Cần đối soát: ' + lowerFirst(alertLabel(code.slice(0, -'_REVIEW'.length)));
  for (const [prefix, context] of [['PRE_DISPATCH_', 'Lỗi khi lấy báo giá hoặc số dư'], ['LOOKUP_', 'Lỗi khi tra đơn'],
    ['DELIVERIES_', 'Lỗi khi nhận hàng'], ['VERIFY_', 'Lỗi khi kiểm tra nguồn'], ['IMPORT_REFUSED_', 'Không nhập được nguồn']] as const) {
    if (code.startsWith(prefix)) {
      const inner = code.slice(prefix.length);
      return context + (labels[inner] ? ': ' + lowerFirst(labels[inner]) : inner ? ' (' + inner + ')' : '');
    }
  }
  if (/^HTTP_\d{3}$/.test(code)) return 'Nhà cung cấp báo lỗi ' + code.slice(5);
  return 'Cần kiểm tra (' + code + ')';
}

type Payload = Record<string, unknown>;
const text = (value: unknown, max = 80) => typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, max) : '';

export function formatMinor(raw: unknown, currency: unknown, scale: unknown): string {
  if (typeof raw !== 'string' || !/^-?\d{1,20}$/.test(raw)) return '';
  const digits = Number.isInteger(scale) ? scale as number : 0;
  const negative = raw.startsWith('-');
  const abs = (negative ? raw.slice(1) : raw).padStart(digits + 1, '0');
  const whole = abs.slice(0, abs.length - digits).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const fraction = digits ? ',' + abs.slice(abs.length - digits) : '';
  const unit = currency === 'VND' ? '₫' : text(currency, 8);
  return (negative ? '-' : '') + whole + fraction + ' ' + unit;
}

export function renderAlert(alert: { id: string; kind: string; reason: string; payload: Payload }): string {
  const p = alert.payload ?? {};
  const tag = '#' + alert.id.slice(0, 8);
  const money = (field: string) => formatMinor(p[field], p.currency, p.minorScale);
  const label = alertLabel(alert.reason);
  const job = text(p.reference) + (p.supplier ? ' · ' + text(p.supplier) : '');
  switch (alert.kind) {
    case 'TEST':
      return `✅ Shop TNS: đây là tin nhắn thử cảnh báo mua nguồn. ${tag}`;
    case 'REVIEW':
      return [`🔎 Đơn cần xử lý: ${job}`, label + '.', money('heldMinor') ? 'Đang giữ: ' + money('heldMinor') + '.' : '',
        'Mở Kho nguồn → Mua nguồn để đối soát với nhà cung cấp.', tag].filter(Boolean).join('\n');
    case 'AGEING':
      return [`⏰ Đơn ${job} đang giữ ${money('heldMinor') || 'tiền'} quá 2 giờ chưa xong.`,
        'Kiểm tra trực tiếp tại nhà cung cấp.', tag].join('\n');
    case 'ADMISSION': {
      const approved = money('approvedUnitMinor');
      return [`⚠️ Không mua tự động được: ${text(p.offer)}${p.supplier ? ' · ' + text(p.supplier) : ''}`, label + '.',
        approved && alert.reason === 'CATALOG_PRICE_CHANGED' ? 'Giá đã duyệt: ' + approved + '.' : '',
        'Khách được báo chưa chuẩn bị được nguồn. Hệ thống không tự chuyển sang nhà cung cấp khác.', tag].filter(Boolean).join('\n');
    }
    case 'SOURCE':
      return [`⚠️ Nguồn ${text(p.source)} kiểm tra lại không đạt.`, label + '.', 'Mở Kho nguồn để xem chi tiết.', tag].join('\n');
    case 'DIGEST': {
      const items = Array.isArray(p.items) ? p.items as Payload[] : [];
      const lines = items.map(item => `• ${text(item.reference)} · ${text(item.supplier, 40)} · `
        + formatMinor(item.heldMinor, item.currency, item.minorScale) + ` · ${Math.floor(Number(item.ageMinutes) / 60) || 0} giờ`);
      const totals = Array.isArray(p.totals) ? (p.totals as Payload[]).map(t => formatMinor(t.heldMinor, t.currency, t.minorScale)) : [];
      const count = Number(p.count) || items.length;
      // Task 3.10: coin wallets. Top-up cash and consumed cost are reported apart; funding is never a purchase cost.
      const credit = Array.isArray(p.credit) ? (p.credit as Payload[]).map(w => `• Coin ${text(w.supplier, 40)} · nạp `
        + formatMinor(w.topupCashVnd, 'VND', 0) + ' · đã dùng ' + formatMinor(w.consumedCostVnd, 'VND', 0) + ' · còn '
        + formatMinor(w.remainingNativeMinor, w.nativeCurrency, w.nativeScale) + ' (' + formatMinor(w.remainingVnd, 'VND', 0) + ')') : [];
      return [`📋 Tổng hợp tiền đang giữ ngày ${text(p.day, 10)}: ${count} đơn`, ...lines,
        count > items.length ? `… và ${count - items.length} đơn khác` : '', 'Tổng đang giữ: ' + (totals.join(' + ') || '—'),
        ...credit, tag].filter(Boolean).join('\n');
    }
    default: {
      if (alert.reason === 'AUTO_IMPORT_READY') {
        return [`📦 Key mua về đã vào kho: ${job}`, 'Key gọi thử được.',
          'Shop nguồn đã bật tự duyệt thì bạn sẽ nhận thêm tin kết quả. Chưa bật thì mở Kho nguồn để duyệt.', tag].join('\n');
      }
      if (alert.reason === 'AUTO_APPROVE_READY') {
        return [`✅ Key mua về đã tự duyệt: ${job}`, 'Key trả lời được và gọi công cụ được. Đã duyệt; shop sẽ bán nếu key còn đủ hạn cho gói.', tag].join('\n');
      }
      if (alert.reason === 'AUTO_APPROVE_FAILED') {
        return [`⚠️ Key mua về chưa tự duyệt được: ${job}`, 'Key đang ở trong kho nhưng chưa bán được.',
          'Mở Kho nguồn để kiểm tra và duyệt tay.', tag].join('\n');
      }
      if (alert.reason === 'AUTO_BUY_FAILED') {
        return [`🚨 Khách đã chuyển tiền nhưng chưa giao được key: ${text(p.reference)}`, 'Lý do: ' + text(p.why),
          'Mở Đơn hàng → SePay cần xử lý để hoàn tiền cho khách.',
          ['PURCHASE_NEEDS_CHECK', 'TIMEOUT', 'ADMIN_TOOK_OVER', 'TRANSFER_CONFLICT'].includes(String(p.why)) ? 'Kiểm tra bên nhà cung cấp trước: có thể đã mua được key.' : '', tag].filter(Boolean).join('\n');
      }
      if (alert.reason === 'AUTO_IMPORT_FAILED') {
        return [`⚠️ Key mua về chưa vào kho được: ${job}`, 'Đã thử nhưng key không qua kiểm tra hoặc trùng key đã có. Key vẫn được lưu mã hoá theo đơn.',
          'Kiểm tra với nhà cung cấp.', tag].join('\n');
      }
      if (alert.reason === 'CREDIT_LOW') {
        const lots = formatMinor(p.lotsNativeMinor, p.nativeCurrency, p.nativeScale);
        const supplier = formatMinor(p.supplierNativeMinor, p.nativeCurrency, p.nativeScale);
        const needed = formatMinor(p.neededNativeMinor, p.nativeCurrency, p.nativeScale);
        return [`🪙 ${label}${p.supplier ? ': ' + text(p.supplier) : ''}`, lots ? 'Coin đã nạp còn: ' + lots + '.' : '',
          supplier ? 'Số dư tại nhà cung cấp: ' + supplier + '.' : '', needed ? 'Cần cho đơn tiếp theo: ' + needed + '.' : '',
          'Mở Kho nguồn → Mua nguồn để nạp thêm coin.', tag].filter(Boolean).join('\n');
      }
      if (alert.reason === 'CREDENTIAL_REJECTED') {
        return [`🔑 ${label}${p.supplier ? ': ' + text(p.supplier) : ''}`,
          'Đã dừng mọi đơn mua mới. Thay khoá rồi bật lại mua trong Kho nguồn.', job ? 'Đơn: ' + job : '', tag]
          .filter(Boolean).join('\n');
      }
      const prices = alert.reason === 'QUOTE_ABOVE_APPROVED_PRICE'
        ? `Báo giá: ${money('quoteUnitMinor') || '—'}/đơn vị · giá duyệt: ${money('approvedUnitMinor') || '—'}/đơn vị.` : '';
      return [`⚠️ Đã dừng đơn mua ${job}`, label + '.', prices,
        money('heldMinor') ? 'Đang giữ: ' + money('heldMinor') + '.' : '',
        'Hệ thống không tự chuyển sang nhà cung cấp khác. Mở Kho nguồn → Mua nguồn để xem.', tag].filter(Boolean).join('\n');
    }
  }
}

// ---------------------------------------------------------------------------
// Delivery: the Backend scans and sends with its own bot. A Telegram failure never changes a purchase.
// ---------------------------------------------------------------------------
export type SendResult = { ok: true; messageId: number } | { ok: false; retrySeconds?: number; error: string; final: boolean };
export type AlertTransport = (chatId: string, message: string) => Promise<SendResult>;

export function grammyTransport(token: string, environment?: 'prod' | 'test'): AlertTransport {
  const api = new Api(token, { timeoutSeconds: 10, sensitiveLogs: false, environment } as never);
  return async (chat, message) => {
    try {
      const sent = await api.sendMessage(chat, message, { link_preview_options: { is_disabled: true } });
      return { ok: true, messageId: sent.message_id };
    } catch (error) {
      if (error instanceof GrammyError) {
        if (error.error_code === 429) return { ok: false, retrySeconds: Number(error.parameters?.retry_after) || 30, error: 'RATE_LIMIT', final: false };
        if (error.error_code === 401 || error.error_code === 404) return { ok: false, retrySeconds: 300, error: 'BOT_UNAVAILABLE', final: false };
        if (error.error_code === 400 || error.error_code === 403) return { ok: false, error: 'CHAT_UNAVAILABLE', final: true };
        return { ok: false, error: 'HTTP_' + error.error_code, final: false };
      }
      return { ok: false, error: error instanceof HttpError ? 'TRANSPORT' : 'ERROR', final: false };
    }
  };
}

@Injectable()
export class ProcurementAlertSender implements OnApplicationBootstrap, OnModuleDestroy {
  static status: { state: 'OFF' | 'RUNNING' | 'BOT_UNAVAILABLE'; reason?: string } = { state: 'OFF' };
  private timer?: NodeJS.Timeout;
  private work: Promise<void> = Promise.resolve();
  private transport?: AlertTransport;
  private stopped = false;
  private pauseUntil = 0;

  constructor(private readonly db: AdminDatabase, private readonly config: ConfigService) {}

  // Sends with the shop's own bot (token from TELEGRAM_BOT_TOKEN or TELEGRAM_BOT_TOKEN_FILE). The Admin must have
  // pressed Start in that bot once. PROCUREMENT_ALERTS=off disables delivery; alerts stay queued.
  onApplicationBootstrap() {
    const token = this.config.get<string>('TELEGRAM_BOT_TOKEN');
    const mode = process.env.PROCUREMENT_ALERTS;
    const wanted = mode === 'on' || (mode !== 'off' && process.env.NODE_ENV !== 'test' && this.config.get('TELEGRAM_BOT_ENABLED') === true);
    if (!wanted || !token || !this.db.pool) return;
    this.start(grammyTransport(token, this.config.get('TELEGRAM_BOT_ENVIRONMENT') === 'test' ? 'test' : undefined));
  }

  start(transport: AlertTransport, intervalMs = 5000) {
    this.transport = transport;
    ProcurementAlertSender.status = { state: 'RUNNING' };
    this.timer = setInterval(() => { this.work = this.work.then(() => this.cycle()).catch(() => undefined); }, intervalMs);
    this.timer.unref();
  }

  async onModuleDestroy() {
    this.stopped = true;
    clearInterval(this.timer);
    await this.work;
  }

  // One pass: schedule ageing/digest, then deliver due alerts one per second at most.
  async cycle(maxMessages = 10, gapMs = 1100) {
    if (!this.transport || this.stopped) return;
    try {
      const { rows } = await this.db.pool.query(`SELECT has_function_privilege(to_regprocedure('public.procurement_alert_claim()'),'EXECUTE') AS ok`);
      if (!rows[0]?.ok) { ProcurementAlertSender.status = { state: 'OFF', reason: 'SCHEMA' }; return; }
      await this.db.pool.query('SELECT public.procurement_alert_scan() AS result');
      for (let sent = 0; sent < maxMessages && !this.stopped && Date.now() >= this.pauseUntil; sent++) {
        const claim = (await this.db.pool.query('SELECT public.procurement_alert_claim() AS result')).rows[0]?.result;
        if (!claim) return;
        const result = await this.transport(claim.chatId, renderAlert(claim));
        if (result.ok) {
          ProcurementAlertSender.status = { state: 'RUNNING' };
          await this.finish(claim, 'SENT', result.messageId, null, null);
        } else {
          if (result.error === 'BOT_UNAVAILABLE') ProcurementAlertSender.status = { state: 'BOT_UNAVAILABLE' };
          const retry = result.retrySeconds ?? Math.min(3600, 30 * 2 ** Math.min(claim.attempt, 7));
          if (result.error === 'RATE_LIMIT' || result.error === 'BOT_UNAVAILABLE') this.pauseUntil = Date.now() + retry * 1000;
          await this.finish(claim, result.final ? 'FAILED' : 'RETRY', null, retry, result.error);
        }
        if (gapMs) await new Promise(resolve => setTimeout(resolve, gapMs));
      }
    } catch { /* The next cycle retries; a database or Telegram failure never touches a purchase. */ }
  }

  private finish(claim: { id: string; token: string }, outcome: string, messageId: number | null, retry: number | null, error: string | null) {
    return this.db.pool.query('SELECT public.procurement_alert_finish($1,$2,$3,$4,$5,$6) AS result',
      [claim.id, claim.token, outcome, messageId, retry, error]);
  }
}
