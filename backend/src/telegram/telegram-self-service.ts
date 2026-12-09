import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { InlineKeyboard } from 'grammy';
import { AdminDatabase } from '../admin/database.js';
import { UpstreamPolicy } from '../sources/upstream-policy.js';
import { decode, duration, encode, home, shop } from './catalog-menu.js';
import type { BoundTelegramFulfillment } from './telegram-fulfillment.js';

const pageSize = 4;
const pages = ['packages', 'orders'] as const;
type Page = typeof pages[number];
const filters = ['ACTIVE', 'EXPIRED', 'REVOKED', 'PENDING_ACTIVATION'] as const;
type Filter = typeof filters[number];
type Action =
  | { kind: Page; offset: number; filter?: Filter }
  | { kind: 'package'; id: string }
  | { kind: 'order' | 'support' | 'warn'; reference: string }
  | { kind: 'recover'; argument: string }
  | { kind: 'confirm'; reference: string; generation: number; expires: number; mac: string }
  | { kind: 'guide' | 'general' | 'preferences' }
  | { kind: 'preference'; enabled: boolean };

type Package = {
  packageId: string; reference?: string; product: string; tier?: string; plan: string; duration?: number;
  startsAt?: string; expiresAt?: string; state: string; test: boolean; internal: boolean; historicalLabels: boolean;
  key?: { masked: string; state: string; issuedAt: string; generation?: number };
  sourceAvailable: boolean | null; access?: string;
} & Recovery;
type Order = {
  reference: string; packageId?: string; product: string; tier?: string; plan: string; duration: number;
  amount: string; currency: string; createdAt: string; paidAt?: string; historicalLabels: boolean;
  state: string; payment: string; fulfillment: string; delivery?: string;
} & Recovery;
type Recovery = { recovery?: string; generation?: number };

const time = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'medium',
});
const date = (value?: string) => value ? time.format(new Date(value)) : 'Chưa có';
const clean = (value: string, max = 100) => Array.from(value.replace(/[\p{Cc}\p{Cf}]/gu, ' ')).slice(0,max).join('');
const number = new Intl.NumberFormat('vi-VN');
const listAction = (kind: Page, offset = 0, filter?: Filter) =>
  'tns:s:' + (kind === 'packages' ? 'p' : 'o') + ':' + offset.toString(36) + (filter ? ':' + filters.indexOf(filter) : '');
const referencePattern = /^[0-9A-F]{20}$/;
const packageAction = (id: string) => 'tns:s:d:' + encode(id);
const orderAction = (reference: string) => 'tns:s:r:' + reference;
const supportAction = (reference: string) => 'tns:s:h:' + reference;
const warnAction = (reference: string) => 'tns:s:w:' + reference;

const lifecycle: Record<string,string> = {
  ACTIVE: 'Đang trong thời hạn', EXPIRED: 'Đã hết hạn', REVOKED: 'Đã thu hồi',
  PENDING_ACTIVATION: 'Chờ kích hoạt', DISABLED: 'Đã vô hiệu hóa',
};
const payment: Record<string,string> = {
  UNPAID: 'Chưa thanh toán', VERIFYING: 'Đang xác minh giao dịch',
  REFUNDED: 'Đã hoàn Stars', REFUND_REVIEW: 'Đang xử lý hoàn Stars',
  RECONCILIATION: 'Cần đối soát', VERIFIED: 'Đã thanh toán', ASSOCIATING: 'Đã ghi nhận, đang xử lý',
};
const fulfillmentState: Record<string,string> = {
  NONE: 'Chưa bắt đầu', PENDING: 'Đang cấp gói', FULFILLED: 'Đã cấp gói', ATTENTION: 'Cần hỗ trợ',
};
const delivery: Record<string,string> = {
  PENDING: 'Đang chuẩn bị gửi', SENDING: 'Đang gửi', TELEGRAM_ACCEPTED: 'Telegram đã nhận tin gửi',
  FAILED: 'Cần nhận lại API Key', UNCERTAIN: 'Chưa xác nhận gửi được, có thể cần nhận lại API Key',
  RECOVERY_REQUIRED: 'Cần nhận lại API Key',
};
const access: Record<string,string> = {
  REQUEST_CHECK_REQUIRED: 'Cần kiểm tra tại thời điểm gửi yêu cầu', GATEWAY_OFF: 'Gateway đang tắt',
  KEY_UNAVAILABLE: 'Chưa có khóa khả dụng', KEY_REVOKED: 'Khóa đã thu hồi', KEY_EXPIRED: 'Khóa đã hết hạn',
  KEY_DISABLED: 'Khóa đã bị vô hiệu hóa', SUBSCRIPTION_INACTIVE: 'Gói không còn hiệu lực',
  SUBSCRIPTION_NOT_STARTED: 'Gói chưa bắt đầu', ALLOCATION_UNAVAILABLE: 'Chưa có nguồn khả dụng',
  ASSIGNMENT_ENDED: 'Nguồn đã ngừng cấp cho gói', SOURCE_INACTIVE: 'Nguồn không hoạt động',
  NO_APPROVED_ENDPOINT: 'Gateway chưa có điểm kết nối được duyệt', EXECUTION_SCOPE: 'Ngoài phạm vi thực thi',
};

export function parseSelfService(action?: string): Action | undefined {
  if (action === 'tns:packages') return { kind: 'packages', offset: 0 };
  if (action === 'tns:orders') return { kind: 'orders', offset: 0 };
  if (action === 'tns:guide') return { kind: 'guide' };
  if (action === 'tns:support') return { kind: 'general' };
  if (!action?.startsWith('tns:s:') || Buffer.byteLength(action)>64) return;
  const [code, value, extra, expiry, mac, ...rest] = action.slice(6).split(':');
  if ((code === 'p' || code === 'o') && value && /^(0|[1-9a-z][0-9a-z]{0,5})$/.test(value) && expiry === undefined) {
    const offset = Number.parseInt(value,36);
    if (offset%pageSize || extra !== undefined && (code !== 'p' || !/^[0-3]$/.test(extra))) return;
    return { kind: code === 'p' ? 'packages' : 'orders', offset, filter: extra === undefined ? undefined : filters[Number(extra)] };
  }
  if (code === 'n' && value === undefined) return { kind: 'preferences' };
  if (code === 'n' && (value === '0' || value === '1') && extra === undefined)
    return { kind: 'preference', enabled: value === '1' };
  if (code === 'd' && value && extra === undefined) {
    const id = decode(value);
    if (id) return { kind: 'package', id };
  }
  if (!value || !referencePattern.test(value)) return;
  if (code === 'k' && extra && /^[1-5]$/.test(extra) && expiry && /^[0-9a-z]{1,8}$/.test(expiry)
    && mac && /^[A-Za-z0-9_-]{14}$/.test(mac) && !rest.length)
    return { kind: 'confirm', reference: value, generation: Number(extra), expires: Number.parseInt(expiry,36), mac };
  if (extra === undefined) {
    if (code === 'r') return { kind: 'order', reference: value };
    if (code === 'h') return { kind: 'support', reference: value };
    if (code === 'w') return { kind: 'warn', reference: value };
  }
}

function screen(text: string, keyboard = new InlineKeyboard(), back?: string) {
  if (back) keyboard.text('⬅ Quay lại', back);
  return { text, keyboard: keyboard.text('↩ Về menu chính', home) };
}

function terms(row: Order | Package) {
  return [
    'Sản phẩm: ' + clean(row.product),
    'Cấp dịch vụ: ' + (row.tier ? clean(row.tier) : 'Không có trong hồ sơ'),
    'Gói: ' + clean(row.plan),
    'Thời hạn: ' + (row.duration ? duration(row.duration) : 'Không có trong hồ sơ'),
  ];
}

function orderStatus(row: Order) {
  return [
    'Đơn hàng: ' + ({ PENDING_PAYMENT: row.payment === 'UNPAID' ? 'Đang chờ thanh toán' : 'Đang xử lý giao dịch', PAYMENT_RECONCILIATION: 'Cần đối soát',
      PAID_PENDING_FULFILLMENT: 'Đã thanh toán', FULFILLED: 'Đã cấp gói', EXPIRED: 'Đã hết hạn',
      CANCELLED: 'Đã hủy' }[row.state] ?? 'Đang xử lý'),
    'Thanh toán: ' + (payment[row.payment] ?? 'Chưa xác định'),
    'Cấp gói: ' + (fulfillmentState[row.fulfillment] ?? 'Chưa xác định'),
    'Gửi khóa: ' + (row.delivery ? delivery[row.delivery] ?? 'Chưa xác định' : 'Chưa bắt đầu'),
    row.payment === 'RECONCILIATION' || row.payment !== 'UNPAID' && row.fulfillment !== 'FULFILLED'
      ? 'Vui lòng không thanh toán lại cho đơn này. Dùng /paysupport nếu cần kiểm tra.' : '',
  ].filter(Boolean);
}

@Injectable()
export class TelegramSelfService {
  constructor(private readonly db: AdminDatabase, private readonly config: ConfigService,
    private readonly policy: UpstreamPolicy) {}

  bind(bot: string, environment: 'test' | 'prod', token: string, fulfillment: BoundTelegramFulfillment, termsUrl?: string) {
    const mode = this.config.get<string>('GATEWAY_EXECUTION_MODE') ?? 'off';
    const publicEndpoints = this.policy.approvedPublicHttps();
    const approved = mode === 'internal' ? [...publicEndpoints,...this.policy.approvedMockLoopback()]
      : mode === 'commercial' ? publicEndpoints : [];
    const support = this.config.get<string>('TELEGRAM_BOT_SUPPORT_CONTACT');
    const contact = support ? 'Liên hệ hỗ trợ: ' + support : 'Shop TNS chưa cấu hình thông tin liên hệ hỗ trợ trên bot.';
    const gateway = fulfillment.gatewayUrl;
    const gatewayLine = gateway ? 'Gateway Base URL được cấu hình: ' + gateway : 'Gateway Base URL chưa được cung cấp.';
    const gatewayMode = mode === 'off' ? 'Gateway: Đang tắt.' : mode === 'internal'
      ? 'Gateway: Chế độ nội bộ.' : 'Gateway: Chế độ thương mại.';
    const guide = [
      'Hướng dẫn · Codex CLI dùng OpenAI Responses qua HTTP/SSE',
      'Shop TNS đã kiểm tra cấu hình này trong phạm vi nội bộ. Ví dụ dưới đây cần một gói được phép chạy suy luận và model do Shop TNS xác nhận.',
      gatewayLine, gatewayMode,
      'Trong cấu hình Codex CLI, chọn model_provider = "shop-tns" và đặt model theo tên được cấp. Trong [model_providers.shop-tns], đặt name = "Shop TNS", base_url theo địa chỉ được cấp, env_key = "SHOP_TNS_API_KEY" và wire_api = "responses".',
      'Đặt Restricted TNS API Key vào biến môi trường SHOP_TNS_API_KEY. Giữ khóa ngoài tệp cấu hình, ảnh chụp màn hình và nhóm chat.',
      'Để kiểm tra kết nối, dùng GET /v1/models trên Gateway với Bearer key. Kiểm tra model được phép, sau đó thử một yêu cầu ngắn trong Codex.',
      '401: kiểm tra khóa. 403: kiểm tra quyền gói hoặc model. 503: kiểm tra chế độ Gateway và liên hệ hỗ trợ nếu lỗi tiếp diễn.',
      ...(environment === 'test' ? ['Gói thử nghiệm không chạy suy luận AI.'] : []),
    ].join('\n\n');
    const read = async <T>(sql: string, params: unknown[]) =>
      (await this.db.pool.query<{ result: T }>(sql,params)).rows[0].result;
    const orders = (buyer: string, reference?: string, offset = 0) => read<Order[]>(
      'SELECT public.telegram_customer_orders($1,$2,$3,$4,$5) AS result',[bot,buyer,environment,reference ?? null,offset]);
    const packages = (buyer: string, offset: number, filter?: Filter, id?: string) => read<Package[]>(
      'SELECT public.telegram_customer_packages($1,$2,$3,$4,$5,$6,$7,$8) AS result',
      [bot,buyer,environment,id ?? null,filter ?? null,offset,mode,approved]);
    const preference = (buyer: string, setting?: boolean) => read<boolean|null>(
      'SELECT public.telegram_reminder_preference($1,$2,$3,$4) AS result',[bot,buyer,environment,setting ?? null]);
    const signature = (buyer: string, reference: string, generation: number, expires: number) =>
      createHmac('sha256',token).update(JSON.stringify(['recovery',environment,bot,buyer,reference,generation,expires]))
        .digest().subarray(0,10).toString('base64url');
    const unavailable = () => screen('Không tìm thấy mục này hoặc mục đã thay đổi. Vui lòng mở lại danh sách.',
      new InlineKeyboard().text('Đơn hàng của tôi','tns:orders').text('Gói của tôi','tns:packages').row());
    const recoveryButton = (keyboard: InlineKeyboard, row: Recovery & { reference?: string }) => {
      if (gateway && row.reference && row.recovery === 'AVAILABLE') keyboard.text('Cấp lại API Key',warnAction(row.reference)).row();
    };
    const recoveryInfo = (row: Recovery) => row.recovery === 'LIMIT'
      ? 'Đã đạt giới hạn năm lần cấp lại. Dùng /paysupport để được hỗ trợ.'
      : row.recovery === 'WAIT' ? 'Vui lòng đợi ít nhất một phút sau lần gửi khóa gần nhất, rồi mở lại chi tiết.'
      : row.recovery === 'AVAILABLE' && !gateway ? 'Chưa thể cấp lại khóa vì thiếu cấu hình Gateway. Dùng /paysupport.'
      : undefined;

    return async (buyer: string, input: Action) => {
      let action: Exclude<Action,{ kind: 'recover' }>;
      if (input.kind === 'recover') {
        const reference = input.argument.trim().toUpperCase();
        if (!reference) {
          const references = await fulfillment.recoveryReferences(buyer);
          return screen([references.length ? 'Chọn đơn để mở xác nhận cấp lại khóa.' : 'Chưa có mã đơn hàng đã thanh toán.',
            ...references.map(ref => `/recover ${ref}`), 'Hỗ trợ: /paysupport'].join('\n'),
          new InlineKeyboard().text('Đơn hàng của tôi','tns:orders').row());
        }
        if (!referencePattern.test(reference)) return unavailable();
        action = { kind: 'warn', reference };
      } else {
        action = input;
      }
      switch (action.kind) {
        case 'guide':
          return screen(guide,new InlineKeyboard().text('Hỗ trợ khách hàng','tns:support').row());
        case 'general':
          return screen([contact,'Hỗ trợ thanh toán: /paysupport.',...(termsUrl ? ['Điều khoản dịch vụ: '+termsUrl] : []),
            'Khi cần hỗ trợ, gửi mã đơn và mô tả vấn đề. Không gửi API Key hoặc mật khẩu.'].join('\n'),
          new InlineKeyboard().text('Đơn hàng của tôi','tns:orders').row());
        case 'preferences':
        case 'preference': {
          const enabled = await preference(buyer,action.kind === 'preference' ? action.enabled : undefined);
          return screen(enabled === null ? 'Chưa có tùy chọn nhắc hết hạn cho tài khoản này.'
            : 'Nhắc trước khi hết hạn: ' + (enabled ? 'Đang bật.' : 'Đang tắt.'),
          enabled === null ? undefined : new InlineKeyboard().text(enabled ? 'Tắt nhắc trước hạn' : 'Bật nhắc trước hạn',
            'tns:s:n:' + (enabled ? '0' : '1')).row(), 'tns:packages');
        }
        case 'packages':
        case 'orders': {
          const rows = action.kind === 'packages' ? await packages(buyer,action.offset,action.filter) : await orders(buyer,undefined,action.offset);
          const isPackages = action.kind === 'packages';
          const title = isPackages ? 'Gói của tôi' : 'Đơn hàng của tôi';
          const keyboard = new InlineKeyboard();
          if (isPackages) {
            for (const filter of filters) keyboard.text(lifecycle[filter],listAction('packages',0,filter));
            keyboard.row();
            if (action.filter) keyboard.text('Tất cả gói',listAction('packages')).row();
          }
          const entries = rows.slice(0,pageSize).map(row => {
            if (isPackages) {
              const item = row as Package;
              keyboard.text(clean(item.plan,32) + (item.reference ? ' · ' + item.reference : ''),packageAction(item.packageId)).row();
              return [clean(item.product) + ' · ' + (item.tier ? clean(item.tier) : 'Chưa có cấp dịch vụ') + ' · ' + clean(item.plan),
                (item.duration ? duration(item.duration) + ' · ' : '') + (lifecycle[item.state] ?? 'Chưa xác định'),
                date(item.startsAt) + ' → ' + date(item.expiresAt), remaining(item),
                item.reference ? 'Mã đơn: ' + item.reference : '', item.test ? 'Gói thử nghiệm' : ''].filter(Boolean).join('\n');
            }
            const item = row as Order;
            keyboard.text(clean(item.plan,32) + ' · ' + item.reference,orderAction(item.reference)).row();
            return [item.reference + ' · ' + amount(item) + ' · ' + duration(item.duration),
              [item.product,item.tier,item.plan].flatMap(value => value ? [clean(value)] : []).join(' · '),
              'Tạo lúc: ' + date(item.createdAt), ...orderStatus(item)].join('\n');
          });
          if (action.offset) keyboard.text('‹ Trang trước',listAction(action.kind,action.offset-pageSize,action.filter));
          if (rows.length>pageSize) keyboard.text('Trang sau ›',listAction(action.kind,action.offset+pageSize,action.filter));
          if (action.offset || rows.length>pageSize) keyboard.row();
          if (isPackages && (environment === 'test' || fulfillment.gatewayUrl)) keyboard.text('Tùy chọn nhắc hết hạn','tns:s:n').row();
          if (!rows.length) keyboard.text('Mở danh mục',shop).row();
          return screen([title, action.filter ? lifecycle[action.filter] : '',
            ...(entries.length ? entries : [action.offset || action.filter ? 'Trang này không có mục phù hợp.'
              : isPackages ? 'Bạn chưa có gói nào trên bot này.' : 'Bạn chưa có đơn hàng nào trên bot này.'])].filter(Boolean).join('\n\n'),keyboard);
        }
        case 'package': {
          const [row] = await packages(buyer,0,undefined,action.id);
          if (!row) return unavailable();
          const keyboard = new InlineKeyboard();
          if (row.reference) keyboard.text('Xem đơn hàng',orderAction(row.reference)).row();
          recoveryButton(keyboard,row);
          keyboard.text('Hướng dẫn sử dụng','tns:guide').text('Mua gói khác',shop).row();
          return screen([...terms(row),'Trạng thái gói: ' + (lifecycle[row.state] ?? 'Chưa xác định'),
            'Tài khoản: Đang hoạt động. Giờ hiển thị theo Việt Nam.','Bắt đầu: ' + date(row.startsAt),'Hết hạn: ' + date(row.expiresAt),remaining(row),
            row.test ? 'Gói thử nghiệm · Chưa hỗ trợ suy luận AI.' : row.internal ? 'Gói cấp nội bộ.' : '',
            'Nguồn cấp cho gói: ' + (row.sourceAvailable === null ? 'Chưa xác định được' : row.sourceAvailable ? 'Đang hoạt động' : 'Chưa khả dụng'),gatewayMode,
            'Truy cập: ' + (access[row.access ?? ''] ?? 'Cần kiểm tra điều kiện truy cập'),
            row.key ? 'Khóa giới hạn: …' + row.key.masked + ' · ' + (lifecycle[row.key.state] ?? 'Chưa xác định')
              + (row.key.generation ? ' · Lần cấp ' + row.key.generation : '') + ' · ' + date(row.key.issuedAt) : 'Chưa có khóa giới hạn trong hồ sơ.',
            gatewayLine,row.reference ? 'Mã đơn: ' + row.reference : '',
            row.historicalLabels ? 'Tên sản phẩm và gói lấy từ hồ sơ danh mục hiện có.' : '',recoveryInfo(row)].filter(Boolean).join('\n'),keyboard,'tns:packages');
        }
        case 'order':
        case 'support':
        case 'warn': {
          const [row] = await orders(buyer,action.reference);
          if (!row) return unavailable();
          if (action.kind === 'support') return screen(['Hỗ trợ đơn ' + row.reference,...orderStatus(row),contact,
            'Gửi mã đơn, thời điểm và mô tả vấn đề. Không gửi API Key hoặc mật khẩu.'].join('\n'),undefined,orderAction(row.reference));
          if (action.kind === 'warn') {
            if (!gateway || row.recovery !== 'AVAILABLE' || !row.generation)
              return screen(recoveryInfo(row) ?? 'Đơn này chưa đủ điều kiện cấp lại khóa. Dùng /paysupport.',
                undefined,orderAction(row.reference));
            const expires = Math.floor(Date.now()/1000)+300;
            const data = ['tns:s:k',row.reference,row.generation,expires.toString(36),
              signature(buyer,row.reference,row.generation,expires)].join(':');
            return screen('Cấp lại API Key cho đơn ' + row.reference +
              '? Khóa cũ sẽ bị thu hồi ngay và công cụ đang dùng khóa cũ sẽ cần cấu hình lại. Thời hạn gói giữ nguyên.',
            new InlineKeyboard().text('Xác nhận cấp lại',data).row(),orderAction(row.reference));
          }
          const keyboard = new InlineKeyboard();
          if (row.packageId) keyboard.text('Xem gói',packageAction(row.packageId)).row();
          recoveryButton(keyboard,row);
          keyboard.text('Hỗ trợ đơn hàng',supportAction(row.reference)).row();
          return screen(['Mã đơn: ' + row.reference,...terms(row),'Giá: ' + amount(row),
            'Tạo lúc (giờ Việt Nam): ' + date(row.createdAt),'Thanh toán thành công lúc: ' + date(row.paidAt),...orderStatus(row),
            'Đơn thử nghiệm.',row.historicalLabels ? 'Tên sản phẩm và gói của đơn cũ lấy từ hồ sơ danh mục hiện có.' : '',
            recoveryInfo(row)].filter(Boolean).join('\n'),keyboard,'tns:orders');
        }
        case 'confirm': {
          if (action.expires<Math.floor(Date.now()/1000) || !timingSafeEqual(Buffer.from(action.mac),
            Buffer.from(signature(buyer,action.reference,action.generation,action.expires)))) return unavailable();
          const message = await fulfillment.confirmRecovery(buyer,action.reference,action.generation,action.mac);
          return screen(message ?? 'Telegram đã nhận tin gửi khóa mới. Kiểm tra cuộc trò chuyện riêng này.',
            new InlineKeyboard().text('Hỗ trợ đơn hàng',supportAction(action.reference)).row(),orderAction(action.reference));
        }
      }
    };
  }
}

function remaining(row: Package) {
  if (!row.expiresAt || row.state !== 'ACTIVE') return '';
  return 'Còn lại: ' + (duration(Math.max(0,Math.floor((new Date(row.expiresAt).getTime()-Date.now())/1000))) || 'dưới 1 giây');
}

function amount(row: Order) {
  return number.format(BigInt(row.amount)) + (row.currency === 'XTR' ? ' Stars (XTR)' : ' ' + row.currency);
}

export type BoundTelegramSelfService = ReturnType<TelegramSelfService['bind']>;
