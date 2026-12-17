import {
  BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnApplicationBootstrap,
  OnModuleDestroy, OnModuleInit, ServiceUnavailableException, UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { Api } from 'grammy';
import { AdminDatabase } from '../admin/database.js';
import { auditedMutation } from '../admin/mutation.js';
import { ApiKeysRepository } from '../api-keys/api-keys.module.js';
import { UpstreamPolicy } from '../sources/upstream-policy.js';
import { SePayAutoBuy } from './autobuy.js';
import { sepayUuid } from './config.js';
import { normalizeSePayPayment, sepayReference, verifySePayWebhook } from './webhook.js';

type Channel = 'web' | 'telegram';
export type TelegramBuyer = { botId: string; userId: string; chatId: string };
type Order = {
  reference: string; channel: Channel; status: string; planName: string; amountVnd: string | number; expiresAt: string;
  gatewayUrl: string; keyEnvelope?: string; bankName?: string; bankCode?: string; account?: string;
  accountName?: string; subAccount?: string; owner?: string; reason?: string; subscriptionExpiresAt?: string;
  refundedVnd?: string; refundReferences?: string[]; notice?: 'cancelled' | 'refunded'; receivedVnd?: string;
  refundCycle?: number; refundPaidVnd?: string;
};
type PublicOrder = {
  reference: string; state: string; planName: string; amountVnd: string; expiresAt: string;
  gatewayUrl?: string; bankName?: string; accountName?: string; accountNumber?: string;
  qrUrl?: string; key?: string; support?: string; issue?: 'AMOUNT_MISMATCH';
  refundedVnd?: string; refundReferences?: string[]; receivedVnd?: string; refundPaidVnd?: string;
};
type Catalog = { plans: { id: string; name: string; description: string; durationSeconds: number; amountVnd: string; requestFirst?: true }[] };
type PlanPrice = { planVersionId: string; priceVnd: number; enabled: boolean };
type PublishedPlan = { planVersionId: string; name: string; version: number; durationSeconds: number };
type TransferAlert = {
  account: string; transactionId: string; reference?: string; amountVnd: string;
  stage: 'review' | 'refund_due'; reason?: string;
};
type Due = { fulfill: Pick<Order, 'reference'>[]; delivery: Order[]; review: TransferAlert[] };
const states: Record<string, string> = {
  awaiting_source: 'AWAITING_SOURCE', preparing: 'PREPARING', source_request_expired: 'SOURCE_REQUEST_EXPIRED',
  pending: 'AWAITING_PAYMENT', expired: 'EXPIRED', paid: 'PAID', fulfilled: 'FULFILLED',
  review: 'REVIEW', refund_pending: 'REFUND_PENDING', refunded: 'REFUNDED',
};
const recipientId = /^[1-9]\d{0,15}$/;
const issueStates = new Set(['REVIEW', 'REFUND_PENDING', 'REFUNDED']);

export function sepayWebToken(secret: Buffer, requestId: string) {
  return createHmac('sha256', secret).update(`shop-tns/web-order/${requestId.toLowerCase()}`).digest('base64url');
}

@Injectable()
export class SePayCheckoutService implements OnApplicationBootstrap, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SePayCheckoutService.name);
  private timer?: NodeJS.Timeout;
  private work?: Promise<void>;
  private alerts?: Api;
  private requestsAvailable = false;
  private pricesAvailable?: boolean;
  private autoBuy?: SePayAutoBuy;

  constructor(private readonly db: AdminDatabase, private readonly config: ConfigService,
    private readonly keys: ApiKeysRepository, private readonly policy: UpstreamPolicy) {}

  async onModuleInit() {
    if (!this.enabled) return;
    const { rows: [grants] } = await this.db.pool.query<{ enabled: boolean; requests: boolean; prices: boolean }>(`SELECT COALESCE(
      has_function_privilege(to_regprocedure('public.sepay_checkout(text,jsonb)'), 'EXECUTE'), false) AS enabled,
      COALESCE(has_function_privilege(to_regprocedure('public.sepay_source_request(text,jsonb)'), 'EXECUTE'), false) AS requests,
      COALESCE(has_function_privilege(to_regprocedure('public.sepay_plan_price_list()'), 'EXECUTE'), false) AS prices`);
    if (!grants?.enabled) throw new Error('Apply SePay migration and the SePay runtime grants before enabling settlement');
    if (this.sourceRequests && !grants.requests) throw new Error('Apply migration 053 before enabling SePay source requests');
    this.requestsAvailable = grants.requests;
    this.pricesAvailable = grants.prices;
    const { rows: [autoBuy] } = await this.db.pool.query<{ ok: boolean }>(
      `SELECT COALESCE(has_function_privilege(to_regprocedure('public.sepay_autobuy(text,jsonb)'), 'EXECUTE'), false) AS ok`);
    // Not tied to the source-request switch: orders already paid for must still finish or reach the Admin.
    if (grants.requests && autoBuy?.ok) this.autoBuy = new SePayAutoBuy(this.db, this.policy);
  }

  onApplicationBootstrap() {
    if (!this.enabled) return;
    if (this.config.get('SEPAY_ALERT_CHAT_ID')) {
      this.alerts = new Api(this.setting('TELEGRAM_BOT_TOKEN'), {
        timeoutSeconds: 5, sensitiveLogs: false,
        environment: this.config.get<'prod' | 'test'>('TELEGRAM_BOT_ENVIRONMENT'),
      });
    }
    this.timer = setInterval(() => this.scheduleMaintenance(), 5000);
    this.timer.unref();
    this.scheduleMaintenance();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.work;
  }

  get enabled() { return this.config.get<boolean>('SEPAY_ENABLED') === true; }

  get sourceRequests() { return this.config.get<boolean>('SEPAY_SOURCE_REQUESTS_ENABLED') === true; }

  intake(channel: Channel) {
    return this.enabled && this.config.get<boolean>(channel === 'web'
      ? 'SEPAY_WEB_CHECKOUT_ENABLED' : 'SEPAY_TELEGRAM_CHECKOUT_ENABLED') === true;
  }

  private requireEnabled() {
    if (!this.enabled) throw new NotFoundException();
  }

  private setting(name: string) { return this.config.getOrThrow<string>(name); }
  private get secret() { return Buffer.from(this.setting('SEPAY_CHECKOUT_SECRET'), 'hex'); }
  private get encryptionKey() { return createHmac('sha256', this.secret).update('shop-tns/sepay-envelope-v1').digest(); }
  private digest(value: string) { return createHash('sha256').update(value).digest('hex'); }

  private async call<T>(action: string, data: Record<string, unknown> = {}): Promise<T> {
    if (this.pricesAvailable && this.requestsAvailable && (action === 'create' || action === 'lookup')) {
      return this.callWithQuote<T>(action, data);
    }
    const functionName = this.requestsAvailable && ['create', 'lookup', 'history', 'queue'].includes(action)
      ? 'sepay_source_request' : 'sepay_checkout';
    const { rows: [row] } = await this.db.pool.query<{ result: T }>(
      `SELECT public.${functionName}($1,$2::jsonb) AS result`, [action, JSON.stringify(data)]);
    return row.result;
  }

  async catalog(channel: Channel): Promise<Catalog> {
    if (!this.intake(channel)) return { plans: [] };
    const prices = [...(await this.planPrices()).values()].filter(price => price.enabled);
    if (!prices.length) return { plans: [] };
    const { rows } = await this.db.pool.query<{ result: Catalog }>(`
      SELECT public.sepay_checkout('catalog',jsonb_build_object('planVersionId',p.id,'amountVnd',p.price)) AS result
      FROM unnest($1::uuid[],$2::bigint[]) WITH ORDINALITY AS p(id,price,position)
      ORDER BY p.position`, [prices.map(price => price.planVersionId), prices.map(price => price.priceVnd)]);
    return { plans: rows.flatMap(({ result }) => result.plans.map(plan => ({
      ...plan, amountVnd: String(plan.amountVnd), ...(this.sourceRequests ? { requestFirst: true as const } : {}),
    }))) };
  }

  private async planPrices() {
    const rows = this.pricesAvailable
      ? (await this.db.pool.query<PlanPrice>('SELECT * FROM public.sepay_plan_price_list()')).rows : [];
    const prices = new Map(rows.map(row => [row.planVersionId, row]));
    if (this.enabled) {
      const planVersionId = this.setting('SEPAY_PLAN_VERSION_ID').toLowerCase();
      if (!prices.has(planVersionId)) {
        prices.set(planVersionId, { planVersionId, priceVnd: Number(this.setting('SEPAY_PRICE_VND')), enabled: true });
      }
    }
    return prices;
  }

  private async requirePriceSettings() {
    if (this.pricesAvailable === undefined) {
      const { rows: [grants] } = await this.db.pool.query<{ prices: boolean }>(`
        SELECT COALESCE(has_function_privilege(to_regprocedure('public.sepay_plan_price_list()'), 'EXECUTE'), false) AS prices`);
      this.pricesAvailable = grants.prices;
    }
    if (!this.pricesAvailable) throw new ServiceUnavailableException();
  }

  async adminPlanPrices() {
    await this.requirePriceSettings();
    const { rows } = await this.db.pool.query<PublishedPlan>(`
      SELECT v.id AS "planVersionId", p.name, v.version, v.duration_seconds AS "durationSeconds"
      FROM public.plan_versions v JOIN public.plans p ON p.id=v.plan_id
      WHERE v.publication_status='PUBLISHED' ORDER BY p.name,p.id,v.version DESC`);
    const prices = await this.planPrices();
    return { webEnabled: this.intake('web'), plans: rows.map(plan => ({
      ...plan, priceVnd: prices.get(plan.planVersionId)?.priceVnd ?? null,
      enabled: prices.get(plan.planVersionId)?.enabled ?? false,
    })) };
  }

  async setPlanPrice(actor: string, planVersionId: string, body: Record<string, unknown>) {
    const { priceVnd, enabled } = body;
    if (!sepayUuid.test(planVersionId) || typeof priceVnd !== 'number' || !Number.isInteger(priceVnd)
      || priceVnd < 1000 || priceVnd > 100000000 || typeof enabled !== 'boolean') throw new BadRequestException();
    await this.requirePriceSettings();
    return auditedMutation(this.db, actor, 'sepay.plan_price.set', 'plan_version', async c => {
      await c.query('SELECT public.sepay_plan_price_set($1,$2,$3,$4)', [actor, planVersionId, priceVnd, enabled]);
      return { id: planVersionId, result: { planVersionId, priceVnd, enabled }, metadata: { priceVnd, enabled } };
    });
  }

  private encrypt(key: string, orderReference: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.encryptionKey, iv);
    cipher.setAAD(Buffer.from(`shop-tns/sepay-key/${orderReference}`));
    return Buffer.concat([iv, cipher.update(key, 'utf8'), cipher.final(), cipher.getAuthTag()]).toString('base64url');
  }

  private decrypt(envelope: string, orderReference: string) {
    const bytes = Buffer.from(envelope, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', this.encryptionKey, bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from(`shop-tns/sepay-key/${orderReference}`));
    decipher.setAuthTag(bytes.subarray(-16));
    return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString('utf8');
  }

  private expose(order: Order | null): PublicOrder {
    if (order?.status === 'conflict' || order?.status === 'unavailable') throw new ConflictException();
    if (!order?.reference || order.status === 'not_found') throw new NotFoundException();
    const state = states[order.status];
    if (!state) throw new ServiceUnavailableException();
    const support = this.config.get<string>(order.channel === 'web' ? 'SEPAY_WEB_SUPPORT_CONTACT' : 'TELEGRAM_BOT_SUPPORT_CONTACT') || undefined;
    if (state === 'AWAITING_SOURCE' || state === 'SOURCE_REQUEST_EXPIRED' || state === 'PREPARING') {
      return { reference: order.reference, state, planName: order.planName, amountVnd: String(order.amountVnd),
        expiresAt: order.expiresAt, support };
    }
    const bankCode = order.bankCode ?? this.setting('SEPAY_BANK_CODE');
    // Webhooks report the main account, but a bank such as BIDV only reports credits paid into the virtual account.
    const account = order.account
      ? order.subAccount || order.account
      : this.config.get<string>('SEPAY_SUB_ACCOUNT') || this.setting('SEPAY_BANK_ACCOUNT');
    const accountName = order.accountName ?? this.setting('SEPAY_ACCOUNT_NAME');
    const bankName = order.bankName ?? this.setting('SEPAY_BANK_NAME');
    const qr = new URL('https://vietqr.app/img');
    qr.search = new URLSearchParams({ acc: account, bank: bankCode, amount: String(order.amountVnd), des: order.reference }).toString();
    return {
      reference: order.reference, state, planName: order.planName, amountVnd: String(order.amountVnd),
      expiresAt: order.expiresAt, gatewayUrl: order.gatewayUrl, bankName, accountName, accountNumber: account,
      qrUrl: state === 'AWAITING_PAYMENT' ? qr.href : undefined,
      key: state === 'FULFILLED' && order.keyEnvelope ? this.decrypt(order.keyEnvelope, order.reference) : undefined,
      support,
      issue: issueStates.has(state) && order.reason === 'AMOUNT_MISMATCH' ? 'AMOUNT_MISMATCH' : undefined,
      ...this.refundDetails(order, state),
      receivedVnd: this.received(order, state),
    };
  }

  /** What the buyer transferred, shown only once the order is closed for a wrong amount or refunded. */
  private received(order: Order, state: string) {
    if (!issueStates.has(state) || !/^\d+$/.test(order.receivedVnd ?? '')) return undefined;
    return order.receivedVnd;
  }

  /** Completed refunds show the refunded total; refunds in progress show what has been paid out so far. */
  private refundDetails(order: Order, state: string) {
    const references = Array.isArray(order.refundReferences)
      ? order.refundReferences.filter((value): value is string => typeof value === 'string') : [];
    if (state === 'REFUNDED' && /^\d+$/.test(order.refundedVnd ?? '')) {
      return { refundedVnd: order.refundedVnd, refundReferences: references };
    }
    if (state === 'REFUND_PENDING' && /^\d+$/.test(order.refundPaidVnd ?? '')) {
      return { refundPaidVnd: order.refundPaidVnd, refundReferences: references };
    }
    return {};
  }

  private identity(buyer: TelegramBuyer) {
    if (![buyer.botId, buyer.userId, buyer.chatId].every(value => recipientId.test(value)) || buyer.userId !== buyer.chatId) {
      throw new UnauthorizedException();
    }
    return { owner: buyer.userId, botId: buyer.botId, chatId: buyer.chatId };
  }

  private async create(channel: Channel, planId: string, reference: string, identity: { owner: string; botId?: string; chatId?: string }) {
    if (!this.intake(channel)) throw new ServiceUnavailableException();
    if (!sepayUuid.test(planId)) throw new NotFoundException();
    const price = (await this.planPrices()).get(planId.toLowerCase());
    if (!price?.enabled) {
      if (channel === 'web' && this.pricesAvailable) {
        const replay = await this.callWithQuote<Order | null>('lookup', {
          channel, reference, ...identity, replayPlanVersionId: planId,
        });
        // A pay-first checkout opened before sales closed keeps answering with its own state.
        const waiting = replay?.status === 'awaiting_source'
          ? await this.autoBuy?.view({ channel, reference: replay.reference, owner: identity.owner, botId: identity.botId }) : null;
        return this.expose((waiting as Order | null) ?? replay);
      }
      throw new NotFoundException();
    }
    return this.expose(await this.payFirst(channel, identity, await this.call<Order | null>('create', {
      channel, ...identity, reference, ...this.terms(), planVersionId: price.planVersionId, amountVnd: price.priceVnd,
      ...(this.sourceRequests ? { mayOpen: true } : {}),
    })));
  }

  /** A request that found no stock may have, or may now get, a pay-first checkout for its plan. */
  private async payFirst(channel: Channel, identity: { owner: string; botId?: string }, order: Order | null) {
    if (!this.autoBuy || order?.status !== 'awaiting_source') return order;
    const buyer = { channel, reference: order.reference, owner: identity.owner, botId: identity.botId };
    const view = this.sourceRequests && this.intake(channel)
      ? await this.autoBuy.offer(buyer, {
        account: this.setting('SEPAY_BANK_ACCOUNT'), bankCode: this.setting('SEPAY_BANK_CODE'), bankName: this.setting('SEPAY_BANK_NAME'),
        accountName: this.setting('SEPAY_ACCOUNT_NAME'), subAccount: this.config.get<string>('SEPAY_SUB_ACCOUNT') ?? '',
        gatewayUrl: this.setting('CUSTOMER_GATEWAY_BASE_URL'),
      })
      : await this.autoBuy.view(buyer);
    return (view as Order | null) ?? order;
  }

  private terms() {
    return {
      gatewayUrl: this.setting('CUSTOMER_GATEWAY_BASE_URL'), approvedEndpoints: this.policy.approvedPublicHttps(),
      checkoutSeconds: 900, account: this.setting('SEPAY_BANK_ACCOUNT'), bankCode: this.setting('SEPAY_BANK_CODE'),
      bankName: this.setting('SEPAY_BANK_NAME'), accountName: this.setting('SEPAY_ACCOUNT_NAME'),
      subAccount: this.config.get<string>('SEPAY_SUB_ACCOUNT') ?? '',
    };
  }

  async createWeb(planId: string, requestId: string) {
    if (!this.intake('web')) throw new ServiceUnavailableException();
    if (!sepayUuid.test(requestId)) throw new BadRequestException();
    const webToken = sepayWebToken(this.secret, requestId);
    const owner = this.digest(webToken);
    const reference = 'SE' + owner.slice(0, 20).toUpperCase();
    return { ...await this.create('web', planId, reference, { owner }), webToken };
  }

  async createTelegram(planId: string, buyer: TelegramBuyer) {
    const reference = 'SE' + randomBytes(10).toString('hex').toUpperCase();
    return this.create('telegram', planId, reference, this.identity(buyer));
  }

  private async lookup(channel: Channel, reference: string, identity: { owner: string; botId?: string; chatId?: string }) {
    this.requireEnabled();
    if (!sepayReference.test(reference)) throw new NotFoundException();
    const waiting = await this.autoBuy?.view({ channel, reference, owner: identity.owner, botId: identity.botId });
    if (waiting) return this.expose(waiting as Order);
    const mayOpen = this.sourceRequests && this.intake(channel);
    const fallbackQuote = this.pricesAvailable ? {} : {
      planVersionId: this.setting('SEPAY_PLAN_VERSION_ID'), amountVnd: this.setting('SEPAY_PRICE_VND'),
    };
    const terms = mayOpen ? { ...this.terms(), ...fallbackQuote, mayOpen } : {};
    const order = await this.call<Order | null>('lookup', { channel, reference, ...identity, ...terms });
    return this.expose(await this.payFirst(channel, identity, order));
  }

  private async callWithQuote<T>(action: string, data: Record<string, unknown>) {
    const { rows: [row] } = await this.db.pool.query<{ result: T }>(
      'SELECT public.sepay_source_request_with_quote($1,$2::jsonb) AS result', [action, JSON.stringify(data)]);
    return row.result;
  }

  lookupWeb(reference: string, authorization?: string) {
    const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(authorization ?? '');
    if (!match) throw new UnauthorizedException();
    return this.lookup('web', reference, { owner: this.digest(match[1]) });
  }

  lookupTelegram(reference: string, buyer: TelegramBuyer) {
    return this.lookup('telegram', reference, this.identity(buyer));
  }

  async historyTelegram(buyer: TelegramBuyer) {
    this.requireEnabled();
    const orders = await this.call<Order[]>('history', { channel: 'telegram', ...this.identity(buyer) });
    return orders.map(order => ({
      reference: order.reference, planName: order.planName, state: states[order.status],
      subscriptionExpiresAt: order.subscriptionExpiresAt,
      issue: issueStates.has(states[order.status]) && order.reason === 'AMOUNT_MISMATCH' ? 'AMOUNT_MISMATCH' as const : undefined,
    }));
  }

  async webhook(raw: unknown, timestamp: unknown, signature: unknown) {
    this.requireEnabled();
    const payload = verifySePayWebhook(raw, timestamp, signature, this.setting('SEPAY_WEBHOOK_SECRET'));
    const payment = normalizeSePayPayment(payload);
    if (payment && payment.account === this.setting('SEPAY_BANK_ACCOUNT') &&
      payment.gateway.toLowerCase() === this.setting('SEPAY_WEBHOOK_GATEWAY').toLowerCase() &&
      (!this.config.get<string>('SEPAY_SUB_ACCOUNT') || payment.subAccount === this.config.get<string>('SEPAY_SUB_ACCOUNT'))) {
      await this.call('record', { ...payment, approvedEndpoints: this.policy.approvedPublicHttps() });
      // Claims a pay-first transfer before the review alert can see it. The maintenance loop repeats this.
      await this.autoBuy?.payments().catch(() => this.logger.warn('SePay auto-buy matching will retry.'));
      this.scheduleMaintenance();
    }
    return { success: true };
  }

  async pendingTelegram(botId: string) {
    if (!this.enabled || !recipientId.test(botId)) return [];
    const { delivery } = await this.call<Due>('due', { botId, limit: 8 });
    return delivery.flatMap(order => order.owner && order.keyEnvelope && order.status === 'fulfilled' ? [{
      chatId: order.owner, reference: order.reference, key: this.decrypt(order.keyEnvelope, order.reference),
      gatewayUrl: order.gatewayUrl, planName: order.planName,
    }] : []);
  }

  /** Buyer notices not sent yet: an order closed by a wrong-amount transfer, or a completed refund. */
  async pendingTelegramNotices(botId: string) {
    if (!this.enabled || !recipientId.test(botId)) return [];
    const orders = await this.call<Order[]>('notices', { botId, limit: 8 });
    return orders.flatMap(order => {
      const state = states[order.status];
      const refunded = order.notice === 'refunded' && state === 'REFUNDED';
      const cancelled = order.notice === 'cancelled' && order.reason === 'AMOUNT_MISMATCH' && issueStates.has(state);
      if (!order.owner || !(refunded || cancelled)) return [];
      return [{
        chatId: order.owner, reference: order.reference, planName: order.planName, amountVnd: String(order.amountVnd),
        state, notice: refunded ? 'refunded' as const : 'cancelled' as const, refundCycle: order.refundCycle,
        issue: order.reason === 'AMOUNT_MISMATCH' ? 'AMOUNT_MISMATCH' as const : undefined,
        ...this.refundDetails(order, state),
        receivedVnd: this.received(order, state),
      }];
    });
  }

  async markTelegramNoticed(botId: string, reference: string, owner: string, notice: 'cancelled' | 'refunded' = 'cancelled',
    refundCycle?: number) {
    if (!this.enabled || ![botId, owner].every(value => recipientId.test(value)) || !sepayReference.test(reference)) return;
    await this.call('noticed', { channel: 'telegram', botId, owner, reference, notice, refundCycle });
  }

  async markTelegramDelivered(botId: string, reference: string, owner: string) {
    if (!this.enabled || ![botId, owner].every(value => recipientId.test(value)) || !sepayReference.test(reference)) return;
    await this.call('delivered', { channel: 'telegram', botId, owner, reference });
  }

  private scheduleMaintenance() {
    if (this.work) return;
    this.work = this.maintain().catch(() => this.logger.warn('SePay maintenance will retry.'))
      .finally(() => { this.work = undefined; });
  }

  private async maintain() {
    await this.autoBuy?.tick().catch(() => this.logger.warn('SePay auto-buy will retry.'));
    const due = await this.call<Due>('due', { limit: 16 });
    for (const { reference } of due.fulfill) {
      try { await this.fulfill(reference); }
      catch { this.logger.warn(`SePay fulfillment pending for ${reference}.`); }
    }
    if (!this.alerts) return;
    for (const { account, transactionId, reference, amountVnd, stage, reason } of due.review) {
      const heading = stage === 'refund_due' ? 'SePay: đến mốc xử lý hoàn' : 'SePay: cần kiểm tra';
      try {
        await this.alerts.sendMessage(this.setting('SEPAY_ALERT_CHAT_ID'),
          `${heading}\nĐơn: ${reference ?? 'chưa khớp'}\nGiao dịch: ${transactionId}\nSố tiền: ${amountVnd} VND${reason ? `\nLý do: ${reason}` : ''}`);
        await this.call('alerted', { account, transactionId, stage });
      } catch {
        this.logger.warn('SePay admin alert will retry.');
        break;
      }
    }
  }

  private async fulfill(reference: string) {
    const key = this.keys.generate();
    return this.call('fulfill', {
      reference, keyId: key.id, keyHash: key.hash, keyEnvelope: this.encrypt(key.raw, reference),
      approvedEndpoints: this.policy.approvedPublicHttps(),
    });
  }

  async autoBuySettings(actorId: string) {
    if (!this.autoBuy) return { available: false, plans: [], recent: [] };
    return this.autoBuy.settings(actorId);
  }

  setAutoBuy(actorId: string, input: Record<string, unknown>) {
    if (!this.autoBuy) throw new ServiceUnavailableException();
    return this.autoBuy.set(actorId, input);
  }

  /** Each lane is paged separately; offsets come from the dashboard's table pagination. */
  async review(actorId: string, query: Record<string, unknown> = {}) {
    this.requireEnabled();
    const page: Record<string, unknown> = { actorId, limit: 50 };
    for (const key of ['attentionOffset', 'refundingOffset', 'refundedOffset', 'sourceOffset']) {
      const value = query[key];
      if (value === undefined) continue;
      if (typeof value !== 'string' || !/^\d{1,7}$/.test(value)) throw new BadRequestException();
      page[key] = Number(value);
    }
    const search = query.refundSearch;
    if (search !== undefined) {
      if (typeof search !== 'string' || search.length > 128 || /[\p{Cc}\p{Cf}]/u.test(search)) throw new BadRequestException();
      if (search.trim()) page.refundSearch = search.trim();
    }
    const review = await this.call<Record<string, unknown>>('review', page);
    if (!this.requestsAvailable) return review;
    return { ...review, sourceRequests: await this.call('queue', page) };
  }

  /** The current owner of one payout reference; a voided one may be recorded on the right transfer by naming its revision. */
  async payoutLookup(actorId: string, query: Record<string, unknown>) {
    this.requireEnabled();
    const { account, reference } = query;
    if (typeof account !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(account) || typeof reference !== 'string'
      || !reference.trim() || reference.trim().length > 128 || /[\p{Cc}\p{Cf}]/u.test(reference)) throw new BadRequestException();
    const result = await this.call<{ status: string }>('payout_lookup', { actorId, account, bankReference: reference.trim() });
    return result.status === 'ok' ? result : { status: 'not_found' };
  }

  private async adminResult(action: string, data: Record<string, unknown>) {
    const result = await this.call<{ status: string; claimed?: boolean }>(action, data);
    if (result.status === 'not_found') throw new NotFoundException();
    if (result.status === 'unavailable' || result.status === 'conflict') throw new ConflictException();
    return result;
  }

  private transferDetails(details: Record<string, unknown>) {
    const { account, transactionId } = details;
    if (typeof account !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(account) ||
      typeof transactionId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(transactionId)) {
      throw new BadRequestException();
    }
    return { account, transactionId };
  }

  async action(reference: string, operation: string, actorId: string, details: Record<string, unknown>) {
    this.requireEnabled();
    if (!sepayReference.test(reference) || !sepayUuid.test(actorId)) throw new BadRequestException();
    const approvedEndpoints = this.policy.approvedPublicHttps();
    if (operation === 'assign') {
      const assigned = await this.adminResult('assign', { ...this.transferDetails(details), reference, actorId, approvedEndpoints });
      this.scheduleMaintenance();
      return assigned;
    }
    if (operation === 'retry') {
      const sourceId = details.sourceId;
      if (sourceId !== undefined && (typeof sourceId !== 'string' || !sepayUuid.test(sourceId))) throw new BadRequestException();
      const prepared = await this.adminResult('retry', { reference, actorId, sourceId, approvedEndpoints });
      this.scheduleMaintenance();
      return prepared;
    }
    throw new BadRequestException();
  }

  async refund(operation: string, actorId: string, details: Record<string, unknown>) {
    this.requireEnabled();
    if (!sepayUuid.test(actorId)) throw new BadRequestException();
    const transfer = this.transferDetails(details);
    if (operation === 'refund-claim') {
      const result = await this.adminResult('refund_claim', { ...transfer, actorId });
      if (result.claimed !== true) throw new ConflictException();
      return result;
    }
    if (operation === 'conflict-ack') {
      const conflictDigest = details.conflictDigest;
      if (typeof conflictDigest !== 'string' || !/^[a-f0-9]{64}$/.test(conflictDigest)) throw new BadRequestException();
      return this.adminResult('conflict_ack', { ...transfer, actorId, conflictDigest });
    }
    if (operation === 'refund-handover') {
      // The takeover names the claim it replaces, so a stale view cannot take over twice.
      const expectedClaimedAt = details.expectedClaimedAt;
      if (typeof expectedClaimedAt !== 'string' || expectedClaimedAt.length > 64 || Number.isNaN(Date.parse(expectedClaimedAt))) {
        throw new BadRequestException();
      }
      return this.adminResult('refund_handover', { ...transfer, actorId, expectedClaimedAt });
    }
    const bankReference = typeof details.providerReference === 'string' ? details.providerReference.trim() : '';
    // The operator types the amount the bank actually paid out; only the whole transfer completes a refund.
    const refundedVnd = typeof details.refundedVnd === 'string' ? details.refundedVnd.trim() : '';
    const validReference = bankReference && bankReference.length <= 128 && !/[\p{Cc}\p{Cf}]/u.test(bankReference);
    // A correction (and reusing a voided reference) names the payout revision it replaces,
    // so a stale drawer cannot overwrite or reclaim a newer one.
    const expectedRevision = details.expectedRevision;
    // Revisions are PostgreSQL integers.
    const validRevision = Number.isSafeInteger(expectedRevision) && (expectedRevision as number) >= 0
      && (expectedRevision as number) <= 2147483647;
    if (expectedRevision !== undefined && !validRevision) throw new BadRequestException();
    if (operation === 'refund-confirm' && validReference && /^[1-9]\d{0,15}$/.test(refundedVnd)) {
      return this.adminResult('refund_confirm', {
        ...transfer, actorId, bankReference, refundedVnd, ...(validRevision ? { expectedRevision } : {}),
      });
    }
    // A correction re-states an already recorded payout; 0 means the reference was not a payout.
    if (operation === 'refund-correct' && validReference && /^(0|[1-9]\d{0,15})$/.test(refundedVnd)
      && validRevision) {
      return this.adminResult('refund_correct', { ...transfer, actorId, bankReference, refundedVnd, expectedRevision });
    }
    throw new BadRequestException();
  }
}
