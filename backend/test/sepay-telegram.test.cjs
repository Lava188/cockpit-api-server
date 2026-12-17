const assert = require('node:assert/strict');
const { test } = require('node:test');

const buyer = { id: 9001, is_bot: false, first_name: 'Buyer' };
const anotherBuyer = { ...buyer, id: 9002 };
const botInfo = { id: 12345, is_bot: true, first_name: 'Shop TNS', username: 'SyntheticTnsBot' };
const identity = { botId: '12345', userId: '9001', chatId: '9001' };
const plan = { id: 'bad3727f-0400-4399-abb8-e38b33f4fc6b', name: 'AI Agent <Test>',
  amountVnd: '129000', durationSeconds: 86400, description: 'Một ngày' };
const pending = { reference: 'SE0123456789ABCDEF0123', state: 'AWAITING_PAYMENT', planName: plan.name,
  amountVnd: plan.amountVnd, expiresAt: '2030-01-02T03:04:05Z', bankName: 'Bank & Partners',
  accountName: 'SHOP TNS', accountNumber: '0001234', qrUrl: 'https://vietqr.app/img?acc=0001234&bank=TEST' };
const fulfilled = { ...pending, state: 'FULFILLED', key: 'synthetic-key', gatewayUrl: 'https://gateway.example.test/v1' };
const checkAction = `tns:sepay:check:${pending.reference}`;
const payAction = `tns:sepay:pay:${plan.id}`;

async function setup(t, checkout, plans = [plan]) {
  const { Bot } = await import('grammy');
  const { registerSePayMenu } = await import('../dist/telegram/sepay-menu.js');
  const { registerTelegramMenu } = await import('../dist/telegram/telegram-menu.js');
  const { Logger } = await import('@nestjs/common');
  const bot = new Bot('12345:synthetic', { botInfo });
  const calls = [];
  const failures = new Map();
  bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, ...payload });
    if (failures.get(method)?.(payload)) throw new Error('internal synthetic failure');
    return { ok: true, result: {} };
  });
  const warnings = t.mock.method(Logger.prototype, 'warn', () => {});
  let state = pending;
  let due = [];
  let notices = [];
  const lookupCustomer = t.mock.fn(async () => undefined);
  const service = {
    catalog: t.mock.fn(async () => ({ plans })),
    createTelegram: t.mock.fn(async () => state),
    historyTelegram: t.mock.fn(async () => [{ reference: pending.reference, planName: plan.name, state: state.state }]),
    lookupTelegram: t.mock.fn(async (_reference, request) => {
      if (request.userId !== identity.userId) throw new Error('internal synthetic failure');
      return state;
    }),
    pendingTelegram: t.mock.fn(async () => due),
    markTelegramDelivered: t.mock.fn(async (_botId, reference, owner) => {
      due = due.filter(item => item.reference !== reference || item.chatId !== owner);
    }),
    pendingTelegramNotices: t.mock.fn(async () => notices),
    markTelegramNoticed: t.mock.fn(async (_botId, reference, owner) => {
      notices = notices.filter(item => item.reference !== reference || item.chatId !== owner);
    }),
  };
  const signal = new AbortController().signal;
  const deliver = registerSePayMenu(bot, service, lookupCustomer, 'Shop support', checkout, signal);
  const categories = t.mock.fn(async () => []);
  const legacyConfirm = t.mock.fn(async () => 'Stars checkout');
  const selfService = t.mock.fn(async () => ({ text: 'Historical order list' }));
  registerTelegramMenu(bot, lookupCustomer, { categories }, 'Shop support', signal,
    { enabled: true, available: () => true, confirm: legacyConfirm }, selfService);

  let updateId = 0;
  const privateChat = { type: 'private', id: buyer.id };
  function command(text, { from = buyer, chat = privateChat } = {}) {
    return bot.handleUpdate({ update_id: ++updateId, message: { message_id: updateId, date: 1, chat, from, text,
      entities: [{ type: 'bot_command', offset: 0, length: text.split(' ')[0].length }] } });
  }
  function callback(data, { from = buyer, chat = privateChat, date = 1 } = {}) {
    return bot.handleUpdate({ update_id: ++updateId, callback_query: { id: String(updateId), from, data,
      chat_instance: 'fake-chat-instance', message: { message_id: 1, date, chat } } });
  }
  return { deliver, command, callback, service, warnings, calls, failures, lookupCustomer, categories, legacyConfirm, selfService,
    order: value => { state = value; }, pendingDelivery: value => { due = value; },
    pendingNotices: value => { notices = value; } };
}

const lastCall = (calls, method) => calls.findLast(call => call.method === method);

test('SePay Telegram lists each plan with its own price and checks out the selected plan', async t => {
  const second = { ...plan, id: '859ba04c-07d2-4724-9284-be41ea3a0876', name: 'Gói tháng', amountVnd: '455000' };
  const { callback, service, calls, order } = await setup(t, true, [plan, second]);
  order({ ...pending, planName: second.name, amountVnd: second.amountVnd });
  await callback('tns:shop');
  const [firstRow, secondRow] = lastCall(calls, 'sendMessage').reply_markup.inline_keyboard;
  assert.match(firstRow[0].text, /129\.000 VND/);
  assert.match(secondRow[0].text, /455\.000 VND/);
  await callback(secondRow[0].callback_data);
  const details = lastCall(calls, 'sendMessage');
  assert.match(details.text, /Gói tháng[\s\S]*455\.000 VND/);
  await callback(details.reply_markup.inline_keyboard[0][0].callback_data);
  assert.deepEqual(service.createTelegram.mock.calls[0].arguments, [second.id, identity]);
  assert.match(lastCall(calls, 'sendPhoto').caption, /455\.000 VND/);
});

test('SePay replaces Stars purchase callbacks and sends exact private transfer instructions', async t => {
  const { command, callback, service, calls, categories, legacyConfirm, failures, selfService } = await setup(t, true);

  await command('/start');
  assert.equal(lastCall(calls, 'sendMessage').reply_markup.inline_keyboard[0][0].callback_data, 'tns:shop');
  await callback('tns:c:c:0');
  await callback('tns:x:stale');
  assert.match(lastCall(calls, 'answerCallbackQuery').text, /không còn hiệu lực/);
  assert.equal(categories.mock.callCount(), 0);
  assert.equal(legacyConfirm.mock.callCount(), 0);
  await callback('tns:s:o:0');
  assert.deepEqual(selfService.mock.calls[0].arguments, [identity.userId, { kind: 'orders', offset: 0, filter: undefined }]);
  await callback('tns:orders');
  assert.deepEqual(service.historyTelegram.mock.calls[0].arguments, [identity]);
  assert.equal(lastCall(calls, 'sendMessage').reply_markup.inline_keyboard[0][0].callback_data, checkAction);
  await callback(payAction, { chat: { type: 'supergroup', id: -10010 } });
  assert.equal(service.createTelegram.mock.callCount(), 0);

  await callback('tns:shop');
  const choice = lastCall(calls, 'sendMessage').reply_markup.inline_keyboard[0][0];
  assert.deepEqual(service.catalog.mock.calls[0].arguments, ['telegram']);
  assert.match(choice.text, /129\.000 VND/);
  assert.ok(Buffer.byteLength(choice.callback_data) <= 64);
  await callback(choice.callback_data);
  const detail = lastCall(calls, 'sendMessage');
  assert.match(detail.text, /Thời hạn: 1 ngày/);
  assert.equal(detail.reply_markup.inline_keyboard[0][0].callback_data, payAction);
  assert.equal(service.createTelegram.mock.callCount(), 0);

  await callback(payAction);
  assert.deepEqual(service.createTelegram.mock.calls[0].arguments, [plan.id, identity]);
  const photo = lastCall(calls, 'sendPhoto');
  assert.equal(photo.chat_id, buyer.id);
  assert.equal(photo.photo, pending.qrUrl);
  assert.equal(photo.protect_content, true);
  assert.match(photo.caption, /AI Agent &lt;Test&gt;.*\nNgân hàng: Bank &amp; Partners/);
  assert.match(photo.caption, /Chủ tài khoản: SHOP TNS/);
  assert.match(photo.caption, /129\.000 VND/);
  assert.match(photo.caption, /Hạn chuyển khoản:.*giờ Việt Nam/);
  const buttons = photo.reply_markup.inline_keyboard.flat();
  assert.equal(buttons[0].callback_data, checkAction);
  assert.deepEqual(buttons.flatMap(b => b.copy_text?.text ?? []), ['0001234', '129000', pending.reference]);
  assert.equal(lastCall(calls, 'editMessageReplyMarkup').reply_markup.inline_keyboard[0][0].callback_data, checkAction);

  failures.set('sendPhoto', () => true);
  await callback(checkAction);
  const fallback = lastCall(calls, 'sendMessage');
  assert.match(fallback.text, /https:\/\/vietqr\.app\/img\?acc=0001234&amp;bank=TEST/);
  assert.match(fallback.text, new RegExp(pending.reference));
  assert.equal(fallback.link_preview_options.is_disabled, true);
});

test('Paused SePay intake keeps status and legacy catalog, with private identity checks', async t => {
  const { command, callback, service, order, calls, lookupCustomer, categories, legacyConfirm } = await setup(t, false);
  const group = { chat: { type: 'supergroup', id: -10010 } };
  await callback(checkAction, group);
  await callback(checkAction, { from: anotherBuyer });
  await callback(checkAction, { date: 0 });
  await command(`/order ${pending.reference}`, group);
  await callback(payAction);
  assert.equal(service.lookupTelegram.mock.callCount(), 0);
  assert.equal(lookupCustomer.mock.callCount(), 0);
  assert.equal(service.createTelegram.mock.callCount(), 0);

  await callback('tns:shop');
  await callback('tns:x:legacy');
  assert.equal(categories.mock.callCount(), 1);
  assert.equal(legacyConfirm.mock.callCount(), 1);
  assert.equal(service.catalog.mock.callCount(), 0);

  order({ ...pending, state: 'PAID' });
  await callback(checkAction);
  assert.deepEqual(service.lookupTelegram.mock.calls[0].arguments, [pending.reference, identity]);
  assert.match(lastCall(calls, 'sendMessage').text, /Đã xác nhận thanh toán/);
  assert.equal(service.markTelegramDelivered.mock.callCount(), 0);

  order({ ...pending, state: 'EXPIRED' });
  await command(`/order ${pending.reference.toLowerCase()}`);
  assert.deepEqual(service.lookupTelegram.mock.calls[1].arguments, [pending.reference, identity]);
  assert.match(lastCall(calls, 'sendMessage').text, /đã hết hạn.*\/paysupport/);

  order(fulfilled);
  await callback(checkAction, { from: anotherBuyer, chat: { type: 'private', id: anotherBuyer.id } });
  const failure = lastCall(calls, 'sendMessage');
  assert.match(failure.text, /Chưa xem được đơn hàng/);
  assert.doesNotMatch(failure.text, /internal synthetic failure|synthetic-key/);
  await callback(checkAction);
  const key = lastCall(calls, 'sendMessage');
  assert.equal(key.chat_id, buyer.id);
  assert.equal(key.protect_content, true);
  assert.match(key.text, /Restricted TNS API Key: synthetic-key/);
  assert.deepEqual(service.markTelegramDelivered.mock.calls[0].arguments, [identity.botId, pending.reference, identity.userId]);
});

test('Scheduled delivery retries the same key, acknowledges only success, and skips nonprivate chats', async t => {
  const { deliver, pendingDelivery, service, warnings, calls, failures } = await setup(t, false);
  pendingDelivery([{ ...fulfilled, chatId: '-10010' }, { ...fulfilled, chatId: identity.chatId }]);
  failures.set('sendMessage', () => true);
  await deliver();
  const first = lastCall(calls, 'sendMessage');
  assert.equal(first.chat_id, buyer.id);
  assert.equal(service.markTelegramDelivered.mock.callCount(), 0);
  assert.doesNotMatch(warnings.mock.calls[0].arguments[0], /synthetic-key|internal synthetic failure/);

  failures.clear();
  await deliver();
  await deliver();
  const attempts = calls.filter(call => call.method === 'sendMessage');
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[1], first);
  assert.equal(attempts[1].protect_content, true);
  assert.deepEqual(service.pendingTelegram.mock.calls.map(call => call.arguments), Array.from({ length: 3 }, () => [identity.botId]));
  assert.deepEqual(service.markTelegramDelivered.mock.calls[0].arguments, [identity.botId, pending.reference, identity.userId]);
  assert.equal(service.createTelegram.mock.callCount(), 0);
});

test('A wrong-amount order tells the buyer once, hides payment and offers a new order', async t => {
  const { deliver, pendingNotices, service, calls, callback, order } = await setup(t, true);
  const notice = { reference: pending.reference, planName: 'Gói <Pro>', amountVnd: '129000', state: 'REVIEW',
    issue: 'AMOUNT_MISMATCH', receivedVnd: '100000' };
  pendingNotices([{ ...notice, chatId: '-10010' }, { ...notice, chatId: identity.chatId }]);
  await deliver();
  await deliver();
  const sent = calls.filter(call => call.method === 'sendMessage');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chat_id, buyer.id);
  assert.equal(sent[0].parse_mode, 'HTML');
  assert.match(sent[0].text, /ĐƠN ĐÃ HỦY/);
  assert.match(sent[0].text, /Cần thanh toán: <b>129\.000 VND<\/b>/);
  assert.match(sent[0].text, /Bạn đã chuyển: <b>100\.000 VND<\/b>/);
  assert.match(sent[0].text, /Lý do: Số tiền chuyển khoản không khớp/);
  assert.match(sent[0].text, /Gói: Gói &lt;Pro&gt;/);
  assert.match(sent[0].text, /Không chuyển thêm/);
  assert.deepEqual(service.markTelegramNoticed.mock.calls.map(call => call.arguments),
    [[identity.botId, pending.reference, identity.userId, undefined, undefined]]);

  order({ ...pending, state: 'REFUND_PENDING', issue: 'AMOUNT_MISMATCH', qrUrl: undefined, refundPaidVnd: '50000', refundReferences: ['HOAN-P'] });
  await callback(checkAction);
  const reply = lastCall(calls, 'sendMessage');
  assert.equal(reply.parse_mode, 'HTML');
  assert.match(reply.text, /ĐANG HOÀN TIỀN/);
  assert.match(reply.text, /Đã hoàn một phần: <b>50\.000 VND<\/b>/);
  assert.match(reply.text, /<code>HOAN-P<\/code>/);
  assert.equal(calls.some(call => call.method === 'sendPhoto'), false);
  assert.ok(reply.reply_markup.inline_keyboard.flat().some(button => button.text === 'Tạo đơn mới'));

  // A refund that is not about a wrong amount still shows its progress, without wrong-amount wording.
  order({ ...pending, state: 'REFUND_PENDING', issue: undefined, qrUrl: undefined, receivedVnd: '129000',
    refundPaidVnd: '29000', refundReferences: ['HOAN-L'] });
  await callback(checkAction);
  const neutral = lastCall(calls, 'sendMessage');
  assert.equal(neutral.parse_mode, 'HTML');
  assert.match(neutral.text, /^⏳ <b>ĐANG HOÀN TIỀN<\/b>/);
  assert.match(neutral.text, /Bạn đã chuyển: <b>129\.000 VND<\/b>/);
  assert.match(neutral.text, /Đã hoàn một phần: <b>29\.000 VND<\/b>/);
  assert.match(neutral.text, /<code>HOAN-L<\/code>/);
  assert.doesNotMatch(neutral.text, /ĐÃ HỦY|không khớp|chuyển đúng số tiền/);
});

test('A confirmed refund tells the buyer once with the amount and bank reference', async t => {
  const { deliver, pendingNotices, service, calls, callback, order } = await setup(t, true);
  pendingNotices([{ reference: pending.reference, planName: plan.name, amountVnd: '129000', state: 'REFUNDED',
    notice: 'refunded', issue: 'AMOUNT_MISMATCH', refundedVnd: '150000', refundReferences: ['HOAN-01'], chatId: identity.chatId,
    refundCycle: 2 }]);
  await deliver();
  await deliver();
  const sent = calls.filter(call => call.method === 'sendMessage');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].parse_mode, 'HTML');
  assert.match(sent[0].text, /ĐÃ HOÀN TIỀN/);
  assert.match(sent[0].text, /Đã hoàn lại: <b>150\.000 VND<\/b>/);
  assert.match(sent[0].text, /Mã GD hoàn tiền: <code>HOAN-01<\/code>/);
  assert.deepEqual(service.markTelegramNoticed.mock.calls.map(call => call.arguments),
    [[identity.botId, pending.reference, identity.userId, 'refunded', 2]]);

  order({ ...pending, state: 'REFUNDED', qrUrl: undefined, refundedVnd: '129000', refundReferences: ['HOAN-02'] });
  await callback(checkAction);
  const reply = lastCall(calls, 'sendMessage');
  assert.match(reply.text, /Mã GD hoàn tiền: <code>HOAN-02<\/code>/);
  assert.ok(reply.reply_markup.inline_keyboard.flat().some(button => button.text === 'Tạo đơn mới'));
});

test('A failed notice acknowledgment does not stop other notices, and a late cancellation keeps its headline', async t => {
  const { deliver, pendingNotices, service, calls } = await setup(t, true);
  const base = { planName: plan.name, amountVnd: '129000', issue: 'AMOUNT_MISMATCH', chatId: identity.chatId };
  pendingNotices([
    // Refunded before the cancellation was acknowledged: the cancellation still reads as a cancellation.
    { ...base, reference: pending.reference, state: 'REFUNDED', notice: 'cancelled', refundedVnd: '129000', refundReferences: ['HOAN-09'] },
    { ...base, reference: 'SE' + 'B'.repeat(20), state: 'REVIEW', notice: 'cancelled', receivedVnd: '100000' },
  ]);
  service.markTelegramNoticed.mock.mockImplementationOnce(async () => { throw new Error('database unavailable'); });
  await deliver();
  const sent = calls.filter(call => call.method === 'sendMessage');
  assert.equal(sent.length, 2);
  assert.match(sent[0].text, /ĐƠN ĐÃ HỦY · SAI SỐ TIỀN/);
  assert.doesNotMatch(sent[0].text, /✅/);
  assert.match(sent[0].text, /Trạng thái: Đã hoàn tiền/);
  assert.equal(service.markTelegramNoticed.mock.callCount(), 2);
});
