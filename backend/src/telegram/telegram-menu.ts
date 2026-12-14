import { Bot, GrammyError, InlineKeyboard, type Context } from 'grammy';
import { Logger } from '@nestjs/common';
import type { ShopCatalog } from '../catalog/shop-catalog.js';
import type { TelegramCustomers } from './telegram-customers.js';
import { telegramUser, type BoundTelegramPayments } from './telegram-payments.js';
import { parseSelfService, type BoundTelegramSelfService } from './telegram-self-service.js';
import { catalogScreen, catalogUnavailable, home, parseCatalogAction, shop } from './catalog-menu.js';

const logger = new Logger('TelegramMenu');
const guidance = 'Dùng /start để bắt đầu hoặc /menu để mở Shop TNS. Khi có gói đang dùng được, nhập Gateway Base URL và Restricted TNS API Key vào cấu hình OpenAI Responses của AI Agent tương thích. Giữ bí mật khóa. Gói thử nghiệm không chạy suy luận AI. Hỗ trợ: /paysupport.';
const privateOnly = 'Vui lòng mở cuộc trò chuyện riêng với bot Shop TNS và dùng /start.';
const back = new InlineKeyboard().text('↩ Về menu chính', home);
const main = new InlineKeyboard()
  .text('🛒 Mua gói AI Agent', shop).row()
  .text('📦 Gói của tôi', 'tns:packages').row()
  .text('🧾 Đơn hàng của tôi', 'tns:orders').row()
  .text('📘 Hướng dẫn sử dụng', 'tns:guide').row()
  .text('💬 Hỗ trợ khách hàng', 'tns:support');

function privateUser(ctx: Context) {
  const sender = telegramUser(ctx.from);
  if (ctx.chat?.type === 'private' && String(ctx.chat.id) === sender) return sender;
}

export function registerTelegramMenu(bot: Bot, lookupCustomer: TelegramCustomers['lookup'], catalog: ShopCatalog, support: string,
  signal: NonNullable<Parameters<Bot['api']['getMe']>[0]>, payments?: BoundTelegramPayments,
  selfService?: BoundTelegramSelfService) {
  const messages = new Map([
    ['tns:packages', 'Bạn chưa có gói nào trên bot này.'],
    ['tns:orders', 'Bạn chưa có đơn hàng nào trên bot này.'],
    ['tns:guide', guidance],
    ['tns:support', support ? `Liên hệ hỗ trợ: ${support}` : 'Shop TNS chưa cấu hình thông tin liên hệ hỗ trợ trên bot.'],
  ]);
  const welcome =
    '👋 Chào mừng đến với Shop TNS!\n\n' +
    'Cửa hàng cung cấp các gói AI Agent linh hoạt theo nhu cầu sử dụng.\n\n' +
    'Bạn muốn làm gì hôm nay?';
  const fallbackMessages = new Set<string>();

  async function editScreen(ctx: Context, text: string, keyboard: InlineKeyboard) {
    const options = { reply_markup: keyboard, link_preview_options: { is_disabled: true } };
    try {
      await ctx.editMessageText(text, options, signal);
    } catch (error) {
      if (!(error instanceof GrammyError)) throw error;
      if (error.error_code === 403) return;
      if (error.error_code !== 400) throw error;
      if (/message is not modified/i.test(error.description)) return;
      if (!/message to edit not found|message can(not|'t) be edited/i.test(error.description)) {
        logger.warn('Telegram rejected a menu message edit.');
        return;
      }
      const message = ctx.callbackQuery?.message;
      if (!message) return;
      const key = `${message.chat.id}:${message.message_id}`;
      if (fallbackMessages.has(key)) return;
      if (fallbackMessages.size >= 256) fallbackMessages.delete(fallbackMessages.values().next().value!);
      fallbackMessages.add(key);
      try {
        await ctx.reply(text, options, signal);
      } catch (replyError) {
        fallbackMessages.delete(key);
        throw replyError;
      }
    }
  }

  async function canNavigate(ctx: Context, userId: string) {
    let customer;
    try {
      customer = await lookupCustomer(userId);
    } catch {
      logger.warn('Telegram customer status could not be read.');
      await ctx.reply('Shop TNS tạm thời không truy cập được. Vui lòng thử lại sau.', { reply_markup: back }, signal);
      return false;
    }
    if (!customer || customer.active) return true;
    await ctx.reply('Tài khoản Shop TNS của bạn đã bị vô hiệu hóa. ' +
      (support ? `Vui lòng liên hệ ${support} để được hỗ trợ.` : 'Vui lòng liên hệ với cửa hàng để được hỗ trợ.'),
    undefined, signal);
    return false;
  }

  async function open(ctx: Context, command: 'start' | 'menu' | 'help') {
    const userId = privateUser(ctx);
    if (!userId) {
      await ctx.reply(privateOnly, undefined, signal);
      return;
    }
    if (!await canNavigate(ctx, userId)) return;
    if (command === 'help') {
      const screen = await selfService?.(userId,{ kind: 'guide' });
      await ctx.reply(screen?.text ?? guidance, { reply_markup: screen?.keyboard ?? back }, signal);
    }
    else await ctx.reply(welcome, { reply_markup: main }, signal);
  }
  bot.command('start', ctx => open(ctx, 'start'));
  bot.command('menu', ctx => open(ctx, 'menu'));
  bot.command('help', ctx => open(ctx, 'help'));
  bot.command('paysupport', async ctx => {
    const userId = privateUser(ctx);
    const screen = userId ? await selfService?.(userId,{ kind: 'general' }) : undefined;
    await ctx.reply(userId ? screen?.text ?? messages.get('tns:support')! : privateOnly,
      { reply_markup: screen?.keyboard ?? back },signal);
  });
  if (selfService) {
    bot.command('recover', async ctx => {
      const userId = privateUser(ctx);
      if (!userId) {
        await ctx.reply(privateOnly, undefined, signal);
        return;
      }
      if (!await canNavigate(ctx, userId)) return;
      const screen = await selfService(userId,{ kind: 'recover', argument: ctx.match }).catch(() => {
        logger.warn('Telegram credential recovery prompt could not be loaded.');
        return { text: 'Chưa thể mở xác nhận cấp lại. Vui lòng thử lại hoặc dùng /paysupport.', keyboard: back };
      });
      await ctx.reply(screen.text, { reply_markup: screen.keyboard, protect_content: true }, signal);
    });
  }

  bot.on('callback_query', async ctx => {
    const userId = privateUser(ctx);
    const query = ctx.callbackQuery;
    const action = query.data;
    const text = action && messages.get(action);
    const selection = parseCatalogAction(action);
    const self = selfService && parseSelfService(action);
    const checkout = payments?.enabled && action?.startsWith('tns:x:');
    const valid = query.message && query.message.date !== 0 && (action === home || text || selection || checkout || self);
    try {
      await ctx.answerCallbackQuery({ text: !userId ? privateOnly : valid ? undefined :
        'Nút này không còn hiệu lực. Vui lòng dùng /menu.' }, signal);
    } catch (error) {
      // Telegram expires callback acknowledgments after a short window.
      if (!(error instanceof GrammyError && error.error_code === 400)) throw error;
    }
    if (!userId || !valid || !await canNavigate(ctx, userId)) return;
    if (checkout && action) {
      const result = await payments.confirm(userId, action).catch(() => {
        logger.warn('Telegram checkout could not be completed.');
        return 'Chưa xác nhận được yêu cầu. Vui lòng thử lại hoặc dùng /paysupport.';
      });
      await editScreen(ctx, result, new InlineKeyboard().text('🛒 Mở lại danh mục', shop).row().text('↩ Về menu chính', home));
    } else if (selection) {
      const screen = await catalogScreen(catalog, selection, payments?.available(userId)
        ? { confirm: version => payments.confirmation(userId, version), support, terms: payments.terms,
          available: (version, amount) => payments.available(userId,version,amount),
          preparable: version => payments.preparable(version) } : undefined).catch(() => {
        logger.warn('Telegram catalog could not be read.');
        return catalogUnavailable();
      });
      await editScreen(ctx, screen.text, screen.keyboard);
    } else if (self) {
      const screen = await selfService(userId,self).catch(() => {
        logger.warn('Telegram self-service action could not be completed.');
        return { text: 'Chưa xác nhận được yêu cầu. Kiểm tra cuộc trò chuyện, mở lại menu hoặc dùng /paysupport.', keyboard: back };
      });
      await editScreen(ctx,screen.text,screen.keyboard);
    } else if (text) {
      await ctx.reply(text, { reply_markup: back }, signal);
    } else {
      await editScreen(ctx, welcome, main);
    }
  });
}
