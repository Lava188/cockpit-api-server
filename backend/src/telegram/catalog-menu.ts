import { InlineKeyboard } from 'grammy';
import { shopPageSize, type ShopCatalog } from '../catalog/shop-catalog.js';

export const home = 'tns:home';
export const shop = 'tns:shop';
const maxOffset = 2_147_483_646;
const prefix = 'tns:c:';

type Selection =
  | { screen: 'c'; offset: number }
  | { screen: 'p'; category: string; offset: number }
  | { screen: 't'; category: string; product: string; offset: number }
  | { screen: 'l'; product: string; tier: string; offset: number }
  | { screen: 'd' | 'b'; tier: string; version: string };

export const encode = (id: string) => Buffer.from(id.replaceAll('-', ''), 'hex').toString('base64url');

export function decode(value: string) {
  if (!/^[A-Za-z0-9_-]{22}$/.test(value)) return undefined;
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.length !== 16 || bytes.toString('base64url') !== value) return undefined;
  const hex = bytes.toString('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export function parseCatalogAction(action: string | undefined): Selection | undefined {
  if (action === shop) return { screen: 'c', offset: 0 };
  if (!action?.startsWith(prefix) || Buffer.byteLength(action) > 64) return;
  const [screen, ...parts] = action.slice(prefix.length).split(':');
  const isDetail = screen === 'd' || screen === 'b';
  const offsetText = isDetail ? '0' : parts.pop();
  if (!offsetText || !/^(0|[1-9a-z][0-9a-z]{0,5})$/.test(offsetText)) return;
  const offset = Number.parseInt(offsetText, 36);
  if (offset > maxOffset || offset % shopPageSize !== 0) return;
  const [parent, child] = parts.map(decode);
  if (screen === 'c' && parts.length === 0) return { screen, offset };
  if (screen === 'p' && parts.length === 1 && parent) return { screen, category: parent, offset };
  if (parts.length !== 2 || !parent || !child) return;
  if (screen === 't') return { screen, category: parent, product: child, offset };
  if (screen === 'l') return { screen, product: parent, tier: child, offset };
  if (isDetail) return { screen, tier: parent, version: child };
}

const pageAction = (screen: 'c' | 'p' | 't' | 'l', ids: string[], offset = 0) =>
  prefix + [screen, ...ids.map(encode), offset.toString(36)].join(':');
const detailAction = (screen: 'd' | 'b', tier: string, version: string) =>
  prefix + [screen, encode(tier), encode(version)].join(':');

function shorten(text: string, length: number) {
  const chars = Array.from(text);
  return chars.length > length ? chars.slice(0, length - 1).join('') + '…' : text;
}

export function duration(seconds: number) {
  const parts: string[] = [];
  for (const [size, label] of [[86400, 'ngày'], [3600, 'giờ'], [60, 'phút'], [1, 'giây']] as const) {
    const value = Math.floor(seconds / size);
    if (value) parts.push(`${value} ${label}`);
    seconds %= size;
  }
  return parts.join(' ');
}

const stars = new Intl.NumberFormat('vi-VN');
const priceLabel = (price: string) => '⭐ ' + stars.format(BigInt(price));
const stockLabel = (available: boolean) => available ? '🟢 Còn hàng' : '🔴 Hết hàng';
const paymentPending = 'Thanh toán chưa có trên bot. Bạn có thể xem thông tin gói trong danh mục.';
// Local checkout ceiling follows TDLib's generic currency amount validation.
// The Bot API does not publish a maximum for a one-time XTR invoice.
export const validStars = (price: string) => /^[1-9]\d{0,11}$/.test(price);

function finish(keyboard: InlineKeyboard, back?: string) {
  if (back) keyboard.text('⬅ Quay lại', back);
  return keyboard.text('↩ Về menu chính', home);
}

export function catalogUnavailable() {
  return {
    text: 'Danh mục tạm thời không truy cập được. Vui lòng thử lại sau.',
    keyboard: finish(new InlineKeyboard().text('🔄 Mở lại danh mục', shop).row()),
  };
}

function refresh(text: string) {
  return { text, keyboard: finish(new InlineKeyboard().text('🔄 Mở lại danh mục', shop).row()) };
}

function listPage<T>(rows: T[], offset: number, text: string, label: (row: T) => string,
  select: (row: T) => string, page: (offset: number) => string, back?: string) {
  const keyboard = new InlineKeyboard();
  for (const row of rows.slice(0, shopPageSize)) keyboard.text(label(row), select(row)).row();
  const previous = offset > 0;
  const next = rows.length > shopPageSize && offset + shopPageSize <= maxOffset;
  if (previous) keyboard.text('‹ Trang trước', page(offset - shopPageSize));
  if (next) keyboard.text('Trang sau ›', page(offset + shopPageSize));
  if (previous || next) keyboard.row();
  return { text, keyboard: finish(keyboard, back) };
}

export async function catalogScreen(catalog: ShopCatalog, action: Selection,
  checkout?: { confirm: (version: string) => string; support: string; terms?: string;
    available?: (version: string, amount: string) => boolean;
    // Out of ready stock but an approved procurement policy can prepare a source (Task 3.7).
    preparable?: (version: string) => Promise<boolean> }) {
  switch (action.screen) {
    case 'c': {
      const rows = await catalog.categories(action.offset);
      return listPage(rows, action.offset, '🛒 Danh mục AI Agent\n\n' + (rows.length
        ? 'Vui lòng chọn AI Agent mà bạn muốn sử dụng.' : 'Trang này chưa có danh mục gói đã công bố.'),
      row => shorten(row.name, 60), row => pageAction('p', [row.id]), offset => pageAction('c', [], offset));
    }
    case 'p': {
      const ids = [action.category];
      const rows = await catalog.products(action.category, action.offset);
      return listPage(rows, action.offset, rows.length ? 'Chọn sản phẩm AI Agent.'
        : 'Trang này chưa có sản phẩm với gói đã công bố.',
      row => shorten(row.name, 60), row => pageAction('t', [row.categoryId, row.id]),
      offset => pageAction('p', ids, offset), shop);
    }
    case 't': {
      const ids = [action.category, action.product];
      const rows = await catalog.tiers(action.category, action.product, action.offset);
      return listPage(rows, action.offset, rows.length ? shorten(rows[0].productName,150) + '\n\nChọn cấp dịch vụ.'
        : 'Trang này chưa có cấp dịch vụ với gói đã công bố.',
      row => shorten(row.name, 60), row => pageAction('l', [row.productId, row.id]),
      offset => pageAction('t', ids, offset), pageAction('p', [action.category]));
    }
    case 'l': {
      const ids = [action.product, action.tier];
      const rows = await catalog.packages(action.product, action.tier, action.offset);
      const first = rows[0];
      return listPage(rows, action.offset, first
        ? `${first.productName} · ${first.tierName}\n\nChọn gói theo thời hạn, giá và tình trạng nguồn.`
        : 'Trang này chưa có gói đã công bố.',
      row => `${shorten(row.name, 32)} · ${duration(row.durationSeconds)} · ${priceLabel(row.price)} · ${stockLabel(row.available)}`,
      row => detailAction('d', row.tierId, row.versionId), offset => pageAction('l', ids, offset),
      first ? pageAction('t', [first.categoryId, first.productId]) : shop);
    }
    case 'd':
    case 'b': {
      const row = await catalog.package(action.tier, action.version);
      if (!row) return refresh('Gói này đã thay đổi hoặc không còn được công bố. Vui lòng chọn lại trong danh mục.');
      const keyboard = new InlineKeyboard();
      const payable = checkout && (checkout.available?.(row.versionId,row.price) ?? true);
      const preparable = !row.available && payable && validStars(row.price)
        && await checkout.preparable?.(row.versionId).catch(() => false) === true;
      if ((row.available || preparable) && action.screen === 'd') keyboard.text(
        preparable ? '🛒 Mua gói này (chuẩn bị nguồn)' : '🛒 Mua gói này', detailAction('b', row.tierId, row.versionId)).row();
      if (payable && action.screen === 'b') {
        if ((row.available || preparable) && validStars(row.price)) {
          keyboard.text(checkout.terms ? 'Chấp nhận điều khoản và thanh toán' : 'Xác nhận thanh toán thử', checkout.confirm(row.versionId)).row();
        } else {
          keyboard.text('🔄 Mở lại danh mục', shop).row();
        }
      }
      const details = [
        row.productName,
        `Cấp dịch vụ: ${row.tierName}\nGói: ${row.name}\nThời hạn: ${duration(row.durationSeconds)}\n` +
          `Giá: ${priceLabel(row.price)} Stars (XTR)\nTình trạng: ${preparable ? '🟡 Hết nguồn sẵn có · có thể chuẩn bị' : stockLabel(row.available)}`,
        row.description ? shorten(row.description, 480) : undefined,
        'Mỗi gói sử dụng một nguồn riêng. ' + (row.modelAccess === 'INHERIT_SOURCE'
          ? 'Quyền truy cập model theo nguồn tương thích được cấp cho gói.'
          : 'Quyền truy cập model theo cấu hình của phiên bản gói.'),
        'Thời hạn sẽ bắt đầu khi thanh toán thành công được xác minh. Khi tính năng mua và giao gói hoạt động, ' +
          'bạn sẽ nhận Restricted TNS API Key và Gateway Base URL để cấu hình công cụ tương thích.',
        preparable ? 'Sau khi bạn xác nhận, hệ thống sẽ chuẩn bị nguồn riêng. Hóa đơn chỉ được gửi khi nguồn đã sẵn sàng; '
          + 'bạn chưa bị tính phí cho đến khi thanh toán hóa đơn.' : undefined,
        action.screen === 'b' && payable
          ? (checkout.terms ? 'Điều khoản dịch vụ: ' + checkout.terms
            : validStars(row.price) ? 'Điều khoản thử nghiệm (test-v1). Chỉ dùng Stars thử nghiệm. Gói và khóa API thử nghiệm không dùng để chạy suy luận AI.'
            : 'Giá của gói nằm ngoài giới hạn hóa đơn thử.') + '\nHỗ trợ thanh toán: /paysupport · ' + checkout.support
          : action.screen === 'b' ? paymentPending : 'Tình trạng nguồn có thể thay đổi.',
      ];
      return {
        text: details.filter(Boolean).join('\n\n'),
        keyboard: finish(keyboard, action.screen === 'b' ? detailAction('d', row.tierId, row.versionId)
          : pageAction('l', [row.productId, row.tierId])),
      };
    }
  }
}
