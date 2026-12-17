import { Logger } from '@nestjs/common';
import { GrammyError, InlineKeyboard, type Bot, type Context } from 'grammy';
import type { SePayCheckoutService } from '../sepay/service.js';
import { duration, home, shop } from './catalog-menu.js';
import type { TelegramCustomers } from './telegram-customers.js';
import { telegramUser } from './telegram-payments.js';

type Order = Awaited<ReturnType<SePayCheckoutService['lookupTelegram']>>;
type ApiSignal = NonNullable<Parameters<Bot['api']['getMe']>[0]>;

const logger = new Logger('SePayTelegram');
const privateOnly = 'Vui lòng mở cuộc trò chuyện riêng với bot Shop TNS và dùng /start.';
const expiredButton = 'Nút này không còn hiệu lực. Vui lòng dùng /menu hoặc /order MÃ_ĐƠN.';
const referencePattern = /^SE[0-9A-F]{20}$/;
const planAction = /^tns:sepay:(plan|pay):([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
const checkAction = /^tns:sepay:check:(SE[0-9A-F]{20})$/;
const price = new Intl.NumberFormat('vi-VN');
const localTime = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'short',
});

const amountText = (amount: string | number | bigint) => `${price.format(BigInt(amount))} VND`;
type IssueCard = {
  reference: string; state: string; planName?: string; amountVnd: string | number; issue?: string;
  refundedVnd?: string; refundReferences?: string[]; receivedVnd?: string; refundPaidVnd?: string;
};
const digits = (value?: string) => value && /^\d+$/.test(value) ? value : undefined;
// A wrong-amount transfer closes the order; the buyer is refunded and starts a new order.
// The notice is a short card: a headline, one fact per line, then what to do next.
const issueCard = (order: IssueCard, help: string, kind?: 'cancelled' | 'refunded') => {
  const refunded = order.state === 'REFUNDED';
  // A cancellation notice keeps its headline even when the refund already finished.
  const headline = kind === 'cancelled' ? 'cancelled' : refunded ? 'refunded' : 'cancelled';
  const mismatch = order.issue === 'AMOUNT_MISMATCH';
  const received = digits(order.receivedVnd);
  const refundedVnd = digits(order.refundedVnd);
  const paidSoFar = digits(order.refundPaidVnd);
  const references = order.refundReferences?.map(value => html(shorten(value, 64))) ?? [];
  const row = (label: string, value: string) => `• ${label}: ${value}`;
  const title = headline === 'refunded' ? '✅ <b>ĐÃ HOÀN TIỀN</b>'
    : !mismatch && order.state === 'REFUND_PENDING' ? '⏳ <b>ĐANG HOÀN TIỀN</b>'
      : order.state === 'REFUND_PENDING' ? '⏳ <b>ĐƠN ĐÃ HỦY · ĐANG HOÀN TIỀN</b>'
      : '⚠️ <b>ĐƠN ĐÃ HỦY · SAI SỐ TIỀN</b>';
  const status = refunded ? 'Đã hoàn tiền' : order.state === 'REFUND_PENDING' ? 'Đang hoàn tiền' : 'Đã hủy, chờ hoàn tiền';
  const facts = [
    row('Mã đơn', `<code>${html(order.reference)}</code>`),
    order.planName ? row('Gói', html(shorten(order.planName, 80))) : '',
    row('Cần thanh toán', `<b>${amountText(order.amountVnd)}</b>`),
    received ? row('Bạn đã chuyển', `<b>${amountText(received)}</b>`) : '',
    refunded && refundedVnd ? row('Đã hoàn lại', `<b>${amountText(refundedVnd)}</b>`) : '',
    !refunded && paidSoFar ? row('Đã hoàn một phần', `<b>${amountText(paidSoFar)}</b>`) : '',
    references.length ? row('Mã GD hoàn tiền', references.map(value => `<code>${value}</code>`).join(', ')) : '',
    row('Trạng thái', status),
    mismatch ? row('Lý do', 'Số tiền chuyển khoản không khớp') : '',
  ].filter(Boolean);
  const next = refunded
    ? ['Vui lòng kiểm tra tài khoản ngân hàng của bạn.', 'Để mua gói, bấm <b>Tạo đơn mới</b>.']
    // A refund that is not about a wrong amount (for example a late or extra transfer) needs no new order.
    : !mismatch ? ['Shop TNS đang hoàn lại khoản tiền bạn đã chuyển.', '<b>Không chuyển thêm</b> cho mã đơn này.',
      'Shop TNS sẽ báo khi đã hoàn đủ.']
    : [order.state === 'REFUND_PENDING' ? 'Shop TNS đang hoàn lại khoản tiền bạn đã chuyển.'
      : 'Shop TNS sẽ hoàn lại khoản tiền bạn đã chuyển.',
    '<b>Không chuyển thêm</b> cho mã đơn này.',
    'Để mua gói, bấm <b>Tạo đơn mới</b> và chuyển đúng số tiền.'];
  return [title, '', ...facts, '', '👉 <b>Bước tiếp theo</b>', ...next.map(line => `• ${line}`), '', `<i>${html(help)}</i>`].join('\n');
};
const shorten = (text: string, length: number) => Array.from(text).slice(0, length).join('');
const html = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;');
const previewsOff = { link_preview_options: { is_disabled: true } };

function verifiedChat(ctx: Context) {
  const userId = telegramUser(ctx.from);
  return userId && ctx.chat?.type === 'private' && String(ctx.chat.id) === userId ? userId : undefined;
}

function checkButton(reference: string) {
  return new InlineKeyboard().text('Kiểm tra đơn hàng', `tns:sepay:check:${reference}`).row();
}

export function registerSePayMenu(bot: Bot, service: Pick<SePayCheckoutService,
  'catalog' | 'createTelegram' | 'lookupTelegram' | 'historyTelegram' | 'pendingTelegram' | 'markTelegramDelivered' |
  'pendingTelegramNotices' | 'markTelegramNoticed'>,
  lookupCustomer: TelegramCustomers['lookup'], support: string, checkout: boolean, signal: AbortSignal, historyEnabled = checkout) {
  const botId = String(bot.botInfo.id);
  const apiSignal = signal as unknown as ApiSignal;
  const boundedSignal = (ms: number) => AbortSignal.any([signal, AbortSignal.timeout(ms)]) as unknown as ApiSignal;
  const help = support ? `Hỗ trợ thanh toán: ${support} · /paysupport.` : 'Hỗ trợ thanh toán: /paysupport.';
  const unavailable = `Chưa thể xử lý yêu cầu. Vui lòng thử lại sau. ${help}`;
  const identity = (userId: string) => ({ botId, userId, chatId: userId });
  const orderKeyboard = (reference: string) => checkButton(reference).text('Về menu', home);
  const reorderKeyboard = (reference: string) => {
    const keyboard = checkButton(reference);
    if (checkout) keyboard.text('Tạo đơn mới', shop);
    return keyboard.text('Về menu', home);
  };

  async function acknowledge(ctx: Context, text?: string) {
    try {
      await ctx.answerCallbackQuery(text ? { text } : undefined, apiSignal);
    } catch (error) {
      // A callback can be handled after Telegram's acknowledgment window.
      if (!(error instanceof GrammyError && error.error_code === 400)) throw error;
    }
  }

  async function canNavigate(ctx: Context, userId: string) {
    const customer = await lookupCustomer(userId);
    if (!customer || customer.active) return true;
    await ctx.reply(`Tài khoản Shop TNS của bạn đã bị vô hiệu hóa. ${help}`, undefined, apiSignal);
    return false;
  }

  async function sendKey(chatId: number, order: { reference: string; planName: string; key: string; gatewayUrl: string }) {
    await bot.api.sendMessage(chatId, [
      `Gói ${shorten(order.planName, 160)} đã sẵn sàng.`,
      `Mã đơn: ${order.reference}`,
      `Gateway Base URL: ${order.gatewayUrl}`,
      `Restricted TNS API Key: ${order.key}`,
      'Giữ bí mật khóa API.',
    ].join('\n'), { ...previewsOff, protect_content: true }, boundedSignal(5000));
    try {
      await service.markTelegramDelivered(botId, order.reference, String(chatId));
    } catch {
      logger.warn('SePay Telegram delivery acknowledgment will retry.');
    }
  }

  async function showPayment(ctx: Context, order: Order) {
    const { bankName, accountName, accountNumber, qrUrl } = order;
    if (!bankName || !accountName || !accountNumber || !qrUrl) {
      await ctx.reply(`Mã đơn: ${order.reference}\n${unavailable}`, { reply_markup: orderKeyboard(order.reference) }, apiSignal);
      return;
    }
    const amount = String(order.amountVnd);
    const keyboard = checkButton(order.reference)
      .copyText('Sao chép STK', accountNumber)
      .copyText('Sao chép số tiền', amount).row()
      .copyText('Sao chép nội dung chuyển khoản', order.reference).row()
      .text('Về menu', home);
    const expiry = localTime.format(new Date(order.expiresAt));
    const caption = [
      `Thanh toán gói ${html(shorten(order.planName, 120))} qua SePay`,
      `Ngân hàng: ${html(bankName)}`,
      `Chủ tài khoản: ${html(accountName)}`,
      `Số tài khoản: <code>${html(accountNumber)}</code>`,
      `Số tiền: <b>${amountText(amount)}</b>`,
      `Nội dung chuyển khoản: <code>${order.reference}</code>`,
      `Hạn chuyển khoản: ${expiry} (giờ Việt Nam)`,
      'Vui lòng chuyển đúng số tiền và giữ nguyên nội dung chuyển khoản.',
      `Xem lại đơn bằng /order ${order.reference}.`,
    ].join('\n');
    const options = { parse_mode: 'HTML' as const, reply_markup: keyboard, protect_content: true };
    try {
      await ctx.replyWithPhoto(qrUrl, { ...options, caption }, boundedSignal(10000));
    } catch {
      signal.throwIfAborted();
      await ctx.reply(caption + `\n<a href="${html(qrUrl)}">Mở mã QR</a>`, { ...options, ...previewsOff }, apiSignal);
    }
  }

  async function showOrder(ctx: Context, userId: string, order: Order) {
    if (order.state === 'AWAITING_PAYMENT') return showPayment(ctx, order);
    if (order.state === 'FULFILLED' && order.key && order.gatewayUrl) {
      return sendKey(Number(userId), { ...order, key: order.key, gatewayUrl: order.gatewayUrl });
    }
    // Any refund in progress or done is shown as a card, whatever caused it.
    if (order.state === 'REFUNDED' || order.state === 'REFUND_PENDING' || order.issue === 'AMOUNT_MISMATCH') {
      await ctx.reply(issueCard(order, help),
        { parse_mode: 'HTML', reply_markup: reorderKeyboard(order.reference) }, apiSignal);
      return;
    }
    const statuses: Record<string, string> = {
      AWAITING_SOURCE: 'Shop TNS đã nhận yêu cầu. Bấm kiểm tra lại để thanh toán khi có nguồn đủ thời hạn.',
      SOURCE_REQUEST_EXPIRED: 'Yêu cầu đã hết hạn. Bạn có thể chọn lại gói trong danh mục.',
      PREPARING: 'Shop TNS đã nhận được tiền và đang chuẩn bị key cho bạn, thường mất vài phút. Bot sẽ gửi key khi xong. Nếu không chuẩn bị được, shop sẽ hoàn tiền.',
      PAID: 'Đã xác nhận thanh toán. Bot sẽ gửi thông tin truy cập khi gói sẵn sàng.',
      FULFILLED: `Gói đã được cấp. ${help}`,
      EXPIRED: `Đơn đã hết hạn. Vui lòng không chuyển khoản. ${help}`,
      REVIEW: `Đơn đang được đối soát. ${help}`,
      REFUND_PENDING: `Đơn đang chờ hoàn tiền. ${help}`,
      REFUNDED: `Đơn đã được hoàn tiền. ${help}`,
    };
    await ctx.reply(`Mã đơn: ${order.reference}\n${statuses[order.state] ?? unavailable}`,
      { reply_markup: orderKeyboard(order.reference) }, apiSignal);
  }

  async function status(ctx: Context, userId: string, reference: string) {
    try {
      if (!await canNavigate(ctx, userId)) return;
      const order = await service.lookupTelegram(reference, identity(userId));
      await showOrder(ctx, userId, order);
    } catch {
      await ctx.reply(`Chưa xem được đơn hàng. Vui lòng kiểm tra mã đơn hoặc thử lại sau. ${help}`, undefined, apiSignal);
    }
  }

  bot.command('order', async ctx => {
    const userId = verifiedChat(ctx);
    if (!userId) {
      await ctx.reply(privateOnly, undefined, apiSignal);
      return;
    }
    const reference = ctx.match.trim().toUpperCase();
    if (!referencePattern.test(reference)) {
      await ctx.reply(`Dùng /order MÃ_ĐƠN để xem đơn SePay. ${help}`, undefined, apiSignal);
      return;
    }
    await status(ctx, userId, reference);
  });

  const triggers: (string | RegExp)[] = [/^tns:sepay:/];
  if (checkout) triggers.push(shop, /^tns:(?:c|x):/);
  if (historyEnabled) triggers.push('tns:orders', 'tns:packages');
  bot.callbackQuery(triggers, async ctx => {
    const userId = verifiedChat(ctx);
    if (!userId) return acknowledge(ctx, privateOnly);
    const { data, message } = ctx.callbackQuery;
    const reference = checkAction.exec(data)?.[1];
    const plan = planAction.exec(data);
    const history = historyEnabled && (data === 'tns:orders' || data === 'tns:packages');
    if (!message || message.date === 0 || !(reference || history || checkout && (data === shop || plan))) {
      return acknowledge(ctx, expiredButton);
    }
    await acknowledge(ctx);
    if (reference) return status(ctx, userId, reference);
    try {
      if (!await canNavigate(ctx, userId)) return;
      if (history) {
        const packages = data === 'tns:packages';
        const orders = (await service.historyTelegram(identity(userId))).filter(order => !packages ||
          order.state === 'FULFILLED' && order.subscriptionExpiresAt && Date.parse(order.subscriptionExpiresAt) > Date.now());
        const labels: Record<string, string> = {
          AWAITING_SOURCE: 'Chờ nguồn', SOURCE_REQUEST_EXPIRED: 'Yêu cầu hết hạn',
          AWAITING_PAYMENT: 'Chờ thanh toán', PREPARING: 'Đang chuẩn bị key', PAID: 'Đã thanh toán', FULFILLED: 'Đã giao gói',
          EXPIRED: 'Đã hết hạn', REVIEW: 'Đang đối soát', REFUND_PENDING: 'Chờ hoàn', REFUNDED: 'Đã hoàn',
        };
        const keyboard = new InlineKeyboard();
        for (const order of orders) {
          const label = order.issue === 'AMOUNT_MISMATCH' && order.state !== 'REFUNDED' ? 'Đã hủy, chờ hoàn'
            : labels[order.state] ?? 'Xem đơn';
          keyboard.text(`${shorten(order.planName, 32)} · ${label}`,
            `tns:sepay:check:${order.reference}`).row();
        }
        const title = packages ? 'Gói của tôi' : 'Đơn hàng của tôi';
        const empty = packages ? 'Bạn chưa có gói SePay đang hoạt động.' : 'Bạn chưa có đơn SePay nào trên bot này.';
        await ctx.reply(orders.length ? title : empty, { reply_markup: keyboard.text('Về menu', home) }, apiSignal);
        return;
      }
      if (plan?.[1] === 'pay') {
        const order = await service.createTelegram(plan[2], identity(userId));
        await showOrder(ctx, userId, order);
        await ctx.editMessageReplyMarkup({ reply_markup: orderKeyboard(order.reference) }, apiSignal).catch(() => {});
        return;
      }
      const { plans } = await service.catalog('telegram');
      if (plan) {
        const selected = plans.find(item => item.id === plan[2]);
        const keyboard = new InlineKeyboard();
        if (selected) keyboard.text(selected.requestFirst ? 'Yêu cầu gói' : 'Thanh toán qua SePay', `tns:sepay:pay:${selected.id}`).row();
        keyboard.text('Danh mục gói', shop).text('Về menu', home);
        const text = selected ? [shorten(selected.name, 160),
          `Thời hạn: ${duration(selected.durationSeconds)}`, `Giá: ${amountText(selected.amountVnd)}`,
          shorten(selected.description ?? '', 500)].filter(Boolean).join('\n')
          : 'Gói này hiện không còn mở bán. Vui lòng chọn lại trong danh mục.';
        await ctx.reply(text, { reply_markup: keyboard }, apiSignal);
        return;
      }
      const keyboard = new InlineKeyboard();
      for (const item of plans) {
        keyboard.text(`${shorten(item.name, 40)} · ${amountText(item.amountVnd)}`, `tns:sepay:plan:${item.id}`).row();
      }
      await ctx.reply(plans.length ? (plans.some(item => item.requestFirst) ? 'Chọn gói AI Agent bạn muốn yêu cầu.' : 'Chọn một gói AI Agent để thanh toán qua SePay.')
        : `Hiện chưa có gói mở bán qua SePay. ${help}`, { reply_markup: keyboard.text('Về menu', home) }, apiSignal);
    } catch {
      await ctx.reply(unavailable, undefined, apiSignal);
    }
  });

  return async () => {
    for (const order of await service.pendingTelegram(botId)) {
      signal.throwIfAborted();
      const chatId = Number(order.chatId);
      // Pending delivery is already bot-scoped by the service. Telegram group IDs are negative.
      if (!Number.isSafeInteger(chatId) || chatId <= 0 || String(chatId) !== String(order.chatId)) continue;
      try {
        const customer = await lookupCustomer(String(chatId));
        if (customer && !customer.active) continue;
        await sendKey(chatId, order);
      } catch {
        if (!signal.aborted) logger.warn('SePay Telegram key delivery will retry.');
      }
    }
    for (const notice of await service.pendingTelegramNotices(botId)) {
      signal.throwIfAborted();
      const chatId = Number(notice.chatId);
      if (!Number.isSafeInteger(chatId) || chatId <= 0 || String(chatId) !== String(notice.chatId)) continue;
      try {
        await bot.api.sendMessage(chatId, issueCard(notice, help, notice.notice),
          { parse_mode: 'HTML', reply_markup: reorderKeyboard(notice.reference) }, boundedSignal(5000));
      } catch {
        if (!signal.aborted) logger.warn('SePay Telegram payment notice will retry.');
        continue;
      }
      try {
        await service.markTelegramNoticed(botId, notice.reference, String(chatId), notice.notice, notice.refundCycle);
      } catch {
        logger.warn('SePay Telegram notice acknowledgment will retry.');
      }
    }
  };
}
