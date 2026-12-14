import { Injectable, Logger } from '@nestjs/common';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { GrammyError, type Bot, type Context } from 'grammy';
import { AdminDatabase } from '../admin/database.js';
import { UpstreamPolicy } from '../sources/upstream-policy.js';
import { TelegramCustomers } from './telegram-customers.js';
import { scanStarsHistory, type HistoryCursor } from './stars-history.js';
import { decode, encode, validStars } from './catalog-menu.js';

type Environment = 'test' | 'prod';
export type LiveScope = { buyer: string; version: string; maxStars: string; gateway: string; terms: string;
  rollout?: { versions: string[]; maxStars: string; revision: number } | null };
// rollout: TELEGRAM_ROLLOUT_ENABLED (default off). Database caps in telegram_live_rollouts stay authoritative.
type Intake = { test: boolean; live?: LiveScope; healthy: () => boolean; settle?: boolean; rollout?: boolean };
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
type Demand = { state: 'PREPARING' | 'READY' | 'RETRY' | 'UNAVAILABLE'; reason?: string; checkout?: Checkout; replayed?: boolean };
type PreparedEvent = { id: string; token: string; kind: 'SOURCE_READY' | 'PREPARATION_FAILED' | 'TERMS_CHANGED'; buyer: string;
  version: string; price: string | null; rollout?: boolean; checkout: (Checkout & { status: string }) | null };
// Confirmation buttons expire. The operation key carries its own issue time under the HMAC.
export const confirmationMaxAgeSeconds = 15 * 60;
const outOfStock = 'Gói này tạm hết nguồn sẵn có và hiện chưa thể chuẩn bị thêm. Vui lòng thử lại sau hoặc dùng /paysupport.';
const changed = 'Gói đã thay đổi hoặc không còn nằm trong phạm vi mua. Vui lòng mở lại danh mục.';
const preparing = 'Đang chuẩn bị nguồn cho gói này. Bot sẽ gửi hóa đơn trong cuộc trò chuyện khi nguồn sẵn sàng; bạn không cần bấm lại.';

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

  liveScope(bot: string) {
    return this.call<LiveScope | null>('SELECT public.telegram_live_scope($1) AS result',[bot]);
  }

  bind(bot: Bot, environment: Environment, intake: boolean | Intake, secret: string, signal: AbortSignal) {
    const botId = String(bot.botInfo.id);
    let historyAfter = 0;
    const settings = typeof intake === 'boolean' ? { test: intake, healthy: () => true } : intake;
    const test = settings.test && environment === 'test';
    const live = environment === 'prod' ? settings.live : undefined;
    const settle = environment==='prod' && settings.settle === true;
    const rollout = live && settings.rollout === true && live.rollout ? live.rollout : undefined;
    const pilot = (buyer: string, version?: string, amount?: string) => !!live && buyer === live.buyer
      && (version === undefined || version === live.version)
      && (amount === undefined || validStars(amount) && BigInt(amount) <= BigInt(live.maxStars));
    const rolled = (version?: string, amount?: string) => !!rollout
      && (version === undefined || rollout.versions.includes(version))
      && (amount === undefined || validStars(amount) && BigInt(amount) <= BigInt(rollout.maxStars));
    const available = (buyer: string, version?: string, amount?: string) => settings.healthy()
      && (test || pilot(buyer, version, amount) || rolled(version, amount));
    const sign = (buyer: string, fields: string) =>
      createHmac('sha256', secret).update('checkout:' + environment + ':' + (live?.terms ?? 'test-v1') + ':' + botId + ':' + buyer + ':' + fields)
        .digest().subarray(0, 12).toString('base64url');
    const confirmation = (buyer: string, version: string, now = Date.now()) => {
      const operation = Buffer.alloc(12);
      operation.writeUInt32BE(Math.floor(now / 1000));
      randomBytes(8).copy(operation, 4);
      const fields = encode(version) + ':' + operation.toString('base64url');
      return 'tns:x:' + fields + ':' + sign(buyer, fields);
    };
    const fresh = (operation: string) => {
      const issued = Buffer.from(operation, 'base64url').readUInt32BE(0);
      const age = Date.now() / 1000 - issued;
      return age >= -60 && age <= confirmationMaxAgeSeconds;
    };
    const reserveSql = live ? 'SELECT public.telegram_reserve($1,$2,$3,$4,$5,$6,$7,$8) AS result'
      : 'SELECT public.telegram_reserve($1,$2,$3,$4,$5) AS result';
    const scopeArgs = () => live ? [environment, live.gateway, !!rollout] : [];
    const reserve = (buyer: string, version: string, operation: string) => this.call<Checkout | null>(reserveSql,
      [botId,buyer,version,operation,this.policy.approvedPublicHttps(),...scopeArgs()]);
    const demand = (buyer: string, version: string, operation: string) => this.call<Demand>(
      'SELECT public.procurement_buyer_demand($1,$2,$3,$4,$5,$6,$7,$8) AS result',
      [botId,buyer,version,operation,this.policy.approvedPublicHttps(),environment,live?.gateway ?? null,!!rollout]);
    const sendCheckoutInvoice = async (buyer: string, version: string, checkout: Checkout) => {
      const dispatch = (id: number | null) => this.call<boolean>('SELECT public.telegram_dispatch($1,$2) AS result', [checkout.id,id]);
      if (!available(buyer,version,String(checkout.amount)) || !await dispatch(null)) return { state: 'HANDLED' as const,
        text: 'Hóa đơn này đã được xử lý hoặc đã hết hạn. Kiểm tra cuộc trò chuyện hoặc dùng /paysupport.' };
      const title = Array.from(checkout.title).slice(0,32).join('');
      let messageId: number;
      try {
        const invoice = await bot.api.sendInvoice(Number(buyer), title, `${test ? 'Thử nghiệm Shop TNS' : 'Shop TNS'} · ${checkout.duration} giây · ${checkout.amount} Stars`,
          'tns1_' + checkout.id, 'XTR', [{ label: title, amount: checkout.amount }],
          { start_parameter: 'shop-tns', protect_content: true, ...(live ? { provider_token: '' } : {}) }, boundedSignal(signal, 5000));
        messageId = invoice.message_id;
      } catch (error) {
        if (error instanceof GrammyError && (error.error_code === 400 || !!live && [401,403,404,429].includes(error.error_code))) {
          if (live) await this.call('SELECT public.telegram_live_invoice_rejected($1,$2) AS result',[botId,checkout.id])
            .catch(() => this.logger.warn('Telegram invoice rejection could not be recorded.'));
          this.logger.warn('Telegram rejected the invoice.');
          return { state: 'REJECTED' as const, text: test ? 'Telegram đã từ chối hóa đơn thử. Dùng /paysupport nếu cần hỗ trợ.'
            : 'Telegram đã từ chối hóa đơn. Dùng /paysupport nếu cần hỗ trợ.' };
        }
        this.logger.warn('Telegram invoice dispatch outcome is uncertain.');
        return { state: 'UNCERTAIN' as const, text: 'Chưa xác nhận được việc gửi hóa đơn. Kiểm tra cuộc trò chuyện hoặc dùng /paysupport.' };
      }
      await dispatch(messageId).catch(() => this.logger.warn('Telegram sent the invoice but its acknowledgment could not be recorded.'));
      return { state: 'SENT' as const, text: 'Hóa đơn đã được gửi trong cuộc trò chuyện này.' };
    };
    const observe = (event: string, evidence: Observation) => {
      const sql = 'SELECT public.telegram_observe($1,$2,$3,$4) AS result';
      const params = [environment,botId,event,evidence];
      if (!settle) return this.call<Result>(sql,params);
      return this.db.transaction(async c => {
        await c.query("SET LOCAL statement_timeout='2000ms'; SET LOCAL lock_timeout='1500ms'");
        const { rows } = await c.query<{ result: Result }>(sql,params);
        if (rows[0].result.state === 'MATCHED') await c.query('SELECT public.telegram_apply_refund_evidence($1)',[botId]);
        return rows[0].result;
      });
    };
    const recordRefund = (event: string, charge: string, buyer: string | null, payload: string | null,
      amount: number, currency: string, time: number) => this.call(
      'SELECT public.telegram_observe_refund($1,$2,$3,$4,$5,$6,$7,$8) AS result',
      [botId,event,charge,buyer,payload,amount,currency,time]);
    const resolveRefund = async () => {
      const refund = await this.call<{ order: string; buyer: string; charge: string } | null>(
        'SELECT public.telegram_claim_refund($1) AS result',[botId]);
      if (!refund) return;
      let outcome = 'UNCERTAIN';
      try {
        if (await bot.api.refundStarPayment(Number(refund.buyer),refund.charge,boundedSignal(signal,6000))) {
          outcome = 'CONFIRMED';
        }
      } catch (error) {
        // A previously refunded charge can also generate a rejection. History and
        // service messages can still establish a confirmed outcome.
        if (error instanceof GrammyError && [400,401,403,429].includes(error.error_code)) outcome = 'REJECTED';
      }
      await this.call('SELECT public.telegram_finish_refund($1,$2,$3) AS result',[botId,refund.order,outcome]);
    };

    const authorize = async (buyer: string, query: NonNullable<Context['preCheckoutQuery']>, deadline: AbortSignal) => {
      const id = payloadPattern.exec(query.invoice_payload)?.[1];
      if (!available(buyer,undefined,String(query.total_amount)) || !id || query.currency !== 'XTR' || !validStars(String(query.total_amount))) return false;
      return this.db.transaction(async c => {
        deadline.throwIfAborted();
        await c.query("SET LOCAL statement_timeout='2500ms'; SET LOCAL lock_timeout='1500ms'");
        const { rows } = await c.query<{ result: boolean }>(
          // R1-10: the application rollout flag reaches SQL explicitly; rollout checkouts fail closed when it is off.
          live ? 'SELECT public.telegram_authorize($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS result'
            : 'SELECT public.telegram_authorize($1,$2,$3,$4,$5,$6,$7) AS result',
          [botId,buyer,id,query.id,query.total_amount,query.currency,this.policy.approvedPublicHttps(),
            ...(live ? [environment,live.gateway,!!rollout] : [])]);
        deadline.throwIfAborted();
        return rows[0].result;
      });
    };

    return {
      get enabled() { return (test || !!live) && settings.healthy(); },
      available,
      terms: live?.terms,
      confirmation,
      confirm: async (buyer: string, callback: string) => {
        const match = /^tns:x:([A-Za-z0-9_-]{22}):([A-Za-z0-9_-]{16}):([A-Za-z0-9_-]{16})$/.exec(callback);
        if (!available(buyer) || !match) return rejected;
        const [, encoded, operation, mac] = match;
        const version = decode(encoded);
        if (!version || !available(buyer,version) || !timingSafeEqual(Buffer.from(mac), Buffer.from(sign(buyer, encoded + ':' + operation)))) return rejected;
        if (!fresh(operation)) return 'Nút xác nhận này đã hết hạn. Vui lòng mở lại danh mục để xem giá và điều khoản hiện tại.';
        // Ready stock first (MANUAL, then EXTERNAL_PURCHASED). A lost claim re-reads a bounded number of times
        // before the preparation branch, which itself re-checks stock under the Commerce lock.
        let checkout = await reserve(buyer,version,operation);
        for (let attempt = 0; !checkout && attempt < 2; attempt++) {
          const outcome = await demand(buyer,version,operation).catch(() => ({ state: 'UNAVAILABLE', reason: 'PROCUREMENT_UNAVAILABLE' }) as Demand);
          if (outcome.state === 'PREPARING') return preparing;
          if (outcome.state === 'READY' && outcome.checkout) { checkout = outcome.checkout; break; }
          if (outcome.state === 'UNAVAILABLE') return ['SCOPE','TERMS_CHANGED','OPERATION_USED'].includes(outcome.reason ?? '') ? changed : outOfStock;
          checkout = await reserve(buyer,version,operation);
        }
        if (!checkout) return outOfStock;
        return (await sendCheckoutInvoice(buyer,version,checkout)).text;
      },
      // Continue checkouts prepared by the procurement worker. Never buys; only invoices a reserved checkout.
      prepared: async () => {
        for (let count = 0; count < 10 && !signal.aborted; count++) {
          const event = await this.call<PreparedEvent | null>('SELECT public.procurement_claim_event($1) AS result',[botId]);
          if (!event) return;
          let outcome = 'SENT';
          try {
            if (event.kind === 'SOURCE_READY' && event.checkout) {
              // A rollout preparation is only invoiced while the rollout flag is on and the version is in scope;
              // the pilot condition alone never admits it (R1-10).
              const terms = event.checkout.status === 'PENDING_PAYMENT' && event.price === String(event.checkout.amount)
                && (event.rollout ? settings.healthy() && rolled(event.version,String(event.checkout.amount))
                  : available(event.buyer,event.version,String(event.checkout.amount)));
              if (!terms) {
                await bot.api.sendMessage(Number(event.buyer), changed, undefined, boundedSignal(signal,5000));
                outcome = 'SKIPPED';
              } else {
                await bot.api.sendMessage(Number(event.buyer), 'Nguồn cho gói bạn chọn đã sẵn sàng. Hóa đơn được gửi ngay sau tin nhắn này.',
                  undefined, boundedSignal(signal,5000));
                const sent = await sendCheckoutInvoice(event.buyer,event.version,event.checkout);
                outcome = sent.state === 'SENT' ? 'SENT' : sent.state === 'HANDLED' ? 'ALREADY_HANDLED'
                  : sent.state === 'UNCERTAIN' ? 'UNCERTAIN' : 'FAILED';
              }
            } else {
              await bot.api.sendMessage(Number(event.buyer), event.kind === 'TERMS_CHANGED' ? changed
                : 'Chưa chuẩn bị được nguồn cho gói bạn chọn và bạn không bị tính phí. Vui lòng thử lại sau hoặc dùng /paysupport.',
              undefined, boundedSignal(signal,5000));
            }
          } catch {
            // Delivery of the notice is uncertain; the claim expires and is retried a bounded number of times.
            continue;
          }
          await this.call('SELECT public.procurement_finish_event($1,$2,$3,$4) AS result',[botId,event.id,event.token,outcome]);
        }
      },
      preparable: (version: string) => this.call<boolean>('SELECT public.procurement_buyer_preparable($1,$2,$3) AS result',
        [botId,version,environment]),
      precheckout: async (query: NonNullable<Context['preCheckoutQuery']>, ready = true) => {
        const buyer = telegramUser(query.from);
        const deadline = boundedSignal(signal, 3500) as unknown as AbortSignal;
        const pending = ready && buyer ? authorize(buyer, query, deadline).catch(() => false) : Promise.resolve(false);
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
        await observe('update:' + update.update_id, {
          origin: 'update', buyer, payload: payment.invoice_payload, amount: String(payment.total_amount),
          fraction: '0', currency: payment.currency, charge: payment.telegram_payment_charge_id,
          time: message.date, eligible: message.chat.type === 'private' && String(message.chat.id) === buyer
            && !payment.is_recurring && !payment.is_first_recurring,
        });
        // The evidence commit is the polling acknowledgment boundary. The database records any notice with the evidence.
      },
      refunded: async (update: NonNullable<Context['update']>) => {
        const message = update.message;
        const refund = message?.refunded_payment;
        if (!settle || !message || !refund) return;
        const buyer = message.chat.type === 'private' ? String(message.chat.id) : null;
        await recordRefund('update:' + update.update_id,refund.telegram_payment_charge_id,buyer,
          refund.invoice_payload,refund.total_amount,refund.currency,message.date);
      },
      maintain: async (scanHistory: boolean) => {
        if (environment !== 'test' && !settle) return;
        const { rows } = await this.db.pool.query<{ id: string; buyer_id: string }>(
          'SELECT * FROM public.telegram_checkout_maintenance($1)', [botId]);
        for (const row of rows) {
          if (signal.aborted) return;
          await this.attach(row.id,row.buyer_id).catch(() => this.logger.warn('Telegram payment association will retry.'));
        }
        if (settle && !signal.aborted) await resolveRefund();
        if (!scanHistory || signal.aborted || Date.now() < historyAfter) return;
        const load = async (offset: number, limit: number) =>
          (await bot.api.getStarTransactions({ offset,limit },boundedSignal(signal,5000))).transactions;
        const processHistory = async (entries: Awaited<ReturnType<typeof load>>) => {
          for (const entry of entries) {
            signal.throwIfAborted();
            const payer = entry.source;
            if (payer?.type === 'user' && payer.transaction_type === 'invoice_payment') {
              await observe('history:' + entry.id, {
                origin: 'history', buyer: telegramUser(payer.user), payload: payer.invoice_payload ?? null,
                amount: String(entry.amount), fraction: String(entry.nanostar_amount ?? 0),
                currency: 'XTR', charge: entry.id, time: entry.date, eligible: payer.subscription_period === undefined,
              });
            }
            const receiver = entry.receiver;
            if (settle && !payer && receiver?.type === 'user' && receiver.transaction_type === 'invoice_payment'
              && !entry.nanostar_amount && !receiver.subscription_period) {
              await recordRefund('history:' + entry.id,entry.id,telegramUser(receiver.user),
                receiver.invoice_payload ?? null,Math.abs(entry.amount),'XTR',entry.date);
            }
          }
        };
        if (!settle) {
          await processHistory(await load(0,100));
          return;
        }
        let cursor = (await this.call<HistoryCursor | null>('SELECT public.telegram_history_cursor($1) AS result',[botId]))
          ?? { offset: 0, anchor: null };
        const checkpoint = async (next: HistoryCursor, state: string) => {
          await this.call('SELECT public.telegram_history_checkpoint($1,$2,$3,$4) AS result',
            [botId,next.offset,next.anchor,state]);
          cursor = next;
        };
        try {
          await scanStarsHistory(cursor,load,processHistory,next => checkpoint(next,next.state));
        } catch (error) {
          if (error instanceof GrammyError && error.error_code === 429) {
            historyAfter = Date.now()+Math.max(60,error.parameters.retry_after ?? 0)*1000;
          }
          await checkpoint(cursor,'PROVIDER_UNAVAILABLE').catch(() => undefined);
          throw error;
        }
      },
    };
  }
}

export type BoundTelegramPayments = ReturnType<TelegramPayments['bind']>;
