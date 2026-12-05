import { Bot, GrammyError, InlineKeyboard, type Context } from 'grammy';
import type { TelegramCustomers } from './telegram-customers.js';

const home = 'tns:home';
const guidance = 'Dùng /start để bắt đầu hoặc /menu để mở menu chính. Shop TNS cung cấp các gói AI Agent dành cho công việc và lập trình.';
const privateOnly = 'Vui lòng mở cuộc trò chuyện riêng với bot Shop TNS và dùng /start.';
const back = new InlineKeyboard().text('↩ Về menu chính', home);
const main = new InlineKeyboard()
  .text('🛒 Mua gói AI Agent', 'tns:shop').row()
  .text('📦 Gói của tôi', 'tns:packages').row()
  .text('🧾 Đơn hàng của tôi', 'tns:orders').row()
  .text('📘 Hướng dẫn sử dụng', 'tns:guide').row()
  .text('💬 Hỗ trợ khách hàng', 'tns:support');

function privateUser(ctx: Context) {
  const sender = ctx.from;
  if (ctx.chat?.type !== 'private' || !sender || sender.is_bot ||
      !Number.isSafeInteger(sender.id) || sender.id <= 0) return undefined;
  return String(sender.id);
}

export function registerTelegramMenu(bot: Bot, lookupCustomer: TelegramCustomers['lookup'], support: string,
  signal: NonNullable<Parameters<Bot['api']['getMe']>[0]>) {
  const messages = new Map([
    ['tns:shop', 'Danh mục gói AI Agent sẽ có trong phiên bản tiếp theo.'],
    ['tns:packages', 'Tính năng xem gói của bạn chưa có trên bot.'],
    ['tns:orders', 'Tính năng xem đơn hàng của bạn chưa có trên bot.'],
    ['tns:guide', guidance],
    ['tns:support', support ? `Liên hệ hỗ trợ: ${support}` : 'Shop TNS chưa cấu hình thông tin liên hệ hỗ trợ trên bot.'],
  ]);
  const showMenu = (ctx: Context) => ctx.reply(
    '👋 Chào mừng đến với Shop TNS!\n\n' +
    'Cửa hàng cung cấp các gói AI Agent linh hoạt theo nhu cầu sử dụng.\n\n' +
    'Bạn muốn làm gì hôm nay?', { reply_markup: main }, signal);

  async function canNavigate(ctx: Context, userId: string) {
    const customer = await lookupCustomer(userId);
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
    if (command === 'help') await ctx.reply(guidance, { reply_markup: back }, signal);
    else await showMenu(ctx);
  }
  bot.command('start', ctx => open(ctx, 'start'));
  bot.command('menu', ctx => open(ctx, 'menu'));
  bot.command('help', ctx => open(ctx, 'help'));

  bot.on('callback_query', async ctx => {
    const userId = privateUser(ctx);
    const query = ctx.callbackQuery;
    const action = query.data;
    const text = action && messages.get(action);
    const valid = query.message && query.message.date !== 0 && (action === home || text);
    try {
      await ctx.answerCallbackQuery({ text: !userId ? privateOnly : valid ? undefined :
        'Nút này không còn hiệu lực. Vui lòng dùng /menu.' }, signal);
    } catch (error) {
      // Telegram expires callback acknowledgments after a short window.
      if (!(error instanceof GrammyError && error.error_code === 400)) throw error;
    }
    if (!userId || !valid || !await canNavigate(ctx, userId)) return;
    if (text) await ctx.reply(text, { reply_markup: back }, signal);
    else await showMenu(ctx);
  });
}
