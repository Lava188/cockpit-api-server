import { Injectable, Logger } from '@nestjs/common';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { GrammyError, type Bot, type Context } from 'grammy';
import { AdminDatabase } from '../admin/database.js';
import { UpstreamPolicy } from '../sources/upstream-policy.js';
import { TelegramCustomers } from './telegram-customers.js';
import { decode, encode, validStars } from './catalog-menu.js';

type Environment = 'test' | 'prod';
type ApiSignal = NonNullable<Parameters<Bot['api']['getMe']>[0]>;
type Observation = {
  origin: 'update' | 'history';
  buyer: string | null;
  payload: string | null;
  amount: string;
  fraction: string;
  currency: string;
  charge: string;
  time: number;
  eligible: boolean;
};
type Result = { state: string; replayed?: boolean };
const payloadPattern = /^tns1_([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/;
const rejected = 'Không thể thanh toán hóa đơn này. Vui lòng mở lại danh mục hoặc dùng /paysupport.';
type Checkout = { id: string; amount: number; title: string; duration: number };

function boundedSignal(signal: AbortSignal, ms: number) {
  return AbortSignal.any([signal, AbortSignal.timeout(ms)]) as unknown as ApiSignal;
}

export function telegramUser(sender: Context['from']) {
  if (!sender || sender.is_bot || !Number.isSafeInteger(sender.id) || sender.id <= 0) return null;
  return String(sender.id);
}

@Injectable()
export class TelegramPayments {
  private readonly logger = new Logger(TelegramPayments.name);

  constructor(private readonly db: AdminDatabase, private readonly customers: TelegramCustomers,
    private readonly policy: UpstreamPolicy) {}

  private async call<T>(sql: string, params: unknown[]) {
    return (await this.db.pool.query<{ result: T }>(sql, params)).rows[0].result;
  }

  private async attach(checkout: string, buyer: string) {
    return this.db.transaction(async c => {
      const customer = await this.customers.resolveOrCreate(buyer, c);
      const { rows } = await c.query<{ result: boolean }>(
        'SELECT public.telegram_attach_payment($1,$2) AS result', [checkout, customer.id]);
      if (!rows[0].result) throw new Error('Telegram payment association unavailable');
    });
  }

  bind(bot: Bot, environment: Environment, enabled: boolean, secret: string, signal: AbortSignal) {
    const botId = String(bot.botInfo.id);
    const enabledInTest = enabled && environment === 'test';
    const sign = (buyer: string, fields: string) =>
      createHmac('sha256', secret).update('checkout:test-v1:' + botId + ':' + buyer + ':' + fields)
        .digest().subarray(0, 12).toString('base64url');
    const confirmation = (buyer: string, version: string) => {
      const fields = encode(version) + ':' + randomBytes(12).toString('base64url');
      return 'tns:x:' + fields + ':' + sign(buyer, fields);
    };
    const observe = (event: string, evidence: Observation) => this.call<Result>(
      'SELECT public.telegram_observe($1,$2,$3,$4) AS result', [environment,botId,event,evidence]);

    const authorize = async (buyer: string, query: NonNullable<Context['preCheckoutQuery']>, deadline: AbortSignal) => {
      const id = payloadPattern.exec(query.invoice_payload)?.[1];
      if (!enabledInTest || !id || query.currency !== 'XTR' || !validStars(String(query.total_amount))) return false;
      return this.db.transaction(async c => {
        deadline.throwIfAborted();
        await c.query("SET LOCAL statement_timeout='2500ms'; SET LOCAL lock_timeout='1500ms'");
        const { rows } = await c.query<{ result: boolean }>(
          'SELECT public.telegram_authorize($1,$2,$3,$4,$5,$6,$7) AS result',
          [botId,buyer,id,query.id,query.total_amount,query.currency,this.policy.approvedPublicHttps()]);
        deadline.throwIfAborted();
        return rows[0].result;
      });
    };

    const notify = async (buyer: string, matched: boolean) => {
      try {
        await bot.api.sendMessage(Number(buyer), matched
          ? 'Đã ghi nhận thanh toán thử bằng Stars. Shop TNS đang xử lý cấp gói. Dùng /recover để tìm mã đơn và cấp lại khóa khi cần.'
          : 'Đã nhận thông tin thanh toán. Shop TNS cần đối soát. Vui lòng dùng /paysupport.',
        {}, boundedSignal(signal, 2000));
      } catch {
        this.logger.warn('Telegram payment notice could not be delivered.');
      }
    };

    return {
      enabled: enabledInTest,
      confirmation,
      confirm: async (buyer: string, callback: string) => {
        const match = /^tns:x:([A-Za-z0-9_-]{22}):([A-Za-z0-9_-]{16}):([A-Za-z0-9_-]{16})$/.exec(callback);
        if (!enabledInTest || !match) return rejected;
        const [, encoded, operation, mac] = match;
        const version = decode(encoded);
        if (!version || !timingSafeEqual(Buffer.from(mac), Buffer.from(sign(buyer, encoded + ':' + operation)))) return rejected;
        const checkout = await this.call<Checkout | null>('SELECT public.telegram_reserve($1,$2,$3,$4,$5) AS result',
          [botId,buyer,version,operation,this.policy.approvedPublicHttps()]);
        if (!checkout) return 'Gói đã thay đổi, đã hết hàng hoặc không thể mua. Vui lòng mở lại danh mục.';
        const dispatch = (id: number | null) => this.call<boolean>('SELECT public.telegram_dispatch($1,$2) AS result', [checkout.id,id]);
        if (!await dispatch(null)) return 'Hóa đơn này đã được xử lý hoặc đã hết hạn. Kiểm tra cuộc trò chuyện hoặc dùng /paysupport.';
        const title = Array.from(checkout.title).slice(0,32).join('');
        let messageId: number;
        try {
          const invoice = await bot.api.sendInvoice(Number(buyer), title, `Thử nghiệm Shop TNS · ${checkout.duration} giây · ${checkout.amount} Stars`,
            'tns1_' + checkout.id, 'XTR', [{ label: title, amount: checkout.amount }],
            { start_parameter: 'shop-tns', protect_content: true }, boundedSignal(signal, 5000));
          messageId = invoice.message_id;
        } catch (error) {
          if (error instanceof GrammyError && error.error_code === 400) {
            this.logger.warn('Telegram rejected the test invoice.');
            return 'Telegram đã từ chối hóa đơn thử. Vui lòng mở lại danh mục hoặc dùng /paysupport.';
          }
          this.logger.warn('Telegram invoice dispatch outcome is uncertain.');
          return 'Chưa xác nhận được việc gửi hóa đơn. Kiểm tra cuộc trò chuyện hoặc dùng /paysupport.';
        }
        await dispatch(messageId).catch(() => this.logger.warn('Telegram sent the invoice but its acknowledgment could not be recorded.'));
        return 'Hóa đơn thử đã được gửi trong cuộc trò chuyện này.';
      },
      precheckout: async (query: NonNullable<Context['preCheckoutQuery']>) => {
        const buyer = telegramUser(query.from);
        const deadline = boundedSignal(signal, 3500) as unknown as AbortSignal;
        const pending = buyer ? authorize(buyer, query, deadline).catch(() => false) : Promise.resolve(false);
        const approved = await Promise.race([pending, new Promise<boolean>(resolve => {
          if (deadline.aborted) resolve(false);
          else deadline.addEventListener('abort', () => resolve(false), { once: true });
        })]);
        try {
          await bot.api.answerPreCheckoutQuery(query.id, approved,
            approved ? {} : { error_message: rejected }, boundedSignal(signal, 2500));
        } catch {
          this.logger.warn('Telegram pre-checkout answer outcome is uncertain.');
          return;
        }
        if (approved) void this.call('SELECT public.telegram_note_approval($1,$2) AS result', [botId,query.id])
          .catch(() => this.logger.warn('Telegram approval acknowledgment could not be recorded.'));
      },
      successful: async (update: NonNullable<Context['update']>) => {
        const message = update.message;
        const payment = message?.successful_payment;
        if (!message || !payment) return;
        const buyer = telegramUser(message.from);
        const result = await observe('update:' + update.update_id, {
          origin: 'update', buyer, payload: payment.invoice_payload, amount: String(payment.total_amount),
          fraction: '0', currency: payment.currency, charge: payment.telegram_payment_charge_id,
          time: message.date, eligible: message.chat.type === 'private' && String(message.chat.id) === buyer
            && !payment.is_recurring && !payment.is_first_recurring,
        });
        // The evidence commit is the polling acknowledgment boundary. Association and notices are retried independently.
        if (!result.replayed && result.state !== 'REPLAY' && buyer
          && message.chat.type === 'private' && String(message.chat.id) === buyer) {
          void notify(buyer, result.state === 'MATCHED');
        }
      },
      maintain: async (scanHistory: boolean) => {
        if (environment !== 'test') return;
        const { rows } = await this.db.pool.query<{ id: string; buyer_id: string }>(
          'SELECT * FROM public.telegram_checkout_maintenance($1)', [botId]);
        for (const row of rows) {
          if (signal.aborted) return;
          await this.attach(row.id,row.buyer_id).catch(() => this.logger.warn('Telegram payment association will retry.'));
        }
        if (!scanHistory || signal.aborted) return;
        const history = await bot.api.getStarTransactions({ limit: 100 }, boundedSignal(signal, 5000));
        for (const entry of history.transactions) {
          if (signal.aborted) return;
          const payer = entry.source;
          if (payer?.type !== 'user' || payer.transaction_type !== 'invoice_payment') continue;
          const buyer = telegramUser(payer.user);
          const result = await observe('history:' + entry.id, {
            origin: 'history', buyer, payload: payer.invoice_payload ?? null,
            amount: String(entry.amount), fraction: String(entry.nanostar_amount ?? 0),
            currency: 'XTR', charge: entry.id, time: entry.date, eligible: payer.subscription_period === undefined,
          });
          if (buyer && result.state === 'MATCHED' && !result.replayed) void notify(buyer,true);
        }
      },
    };
  }
}

export type BoundTelegramPayments = ReturnType<TelegramPayments['bind']>;
