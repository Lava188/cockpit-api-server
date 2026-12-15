import { Injectable, Logger, Module, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Bot, BotError, GrammyError, HttpError } from 'grammy';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from 'pg';
import { AdminModule } from '../admin/admin.module.js';
import { ApiKeysModule } from '../api-keys/api-keys.module.js';
import { ShopCatalog } from '../catalog/shop-catalog.js';
import { telegramPilotDatabase } from '../config.js';
import { ClientsModule } from '../clients/clients.module.js';
import { databaseOptions } from '../database/connection.js';
import { SePayModule } from '../sepay/sepay.module.js';
import { SePayCheckoutService } from '../sepay/service.js';
import { SourceConnectionModule } from '../sources/source-connection.module.js';
import { registerSePayMenu } from './sepay-menu.js';
import { TelegramCustomers } from './telegram-customers.js';
import { registerTelegramMenu } from './telegram-menu.js';
import { TelegramPayments } from './telegram-payments.js';
import { TelegramNotifications } from './telegram-notifications.js';
import { TelegramSelfService } from './telegram-self-service.js';
import { telegramPollingHealth as health } from './telegram-health.js';
import { TelegramFulfillment } from './telegram-fulfillment.js';

function telegramError(error: unknown) {
  return error instanceof BotError ? error.error : error;
}

@Injectable()
export class TelegramPolling implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(TelegramPolling.name);
  private readonly abort = new AbortController();
  private worker?: Promise<void>;

  constructor(private readonly config: ConfigService, private readonly customers: TelegramCustomers,
    private readonly catalog: ShopCatalog, private readonly payments: TelegramPayments,
    private readonly fulfillment: TelegramFulfillment, private readonly selfService: TelegramSelfService,
    private readonly notifications: TelegramNotifications, private readonly sepay: SePayCheckoutService) {}

  onApplicationBootstrap() {
    if (!this.config.get<boolean>('TELEGRAM_BOT_ENABLED') || this.worker) return;
    health.state = 'STARTING';
    this.worker = this.poll().catch(error => {
      if (this.abort.signal.aborted) return;
      const cause = telegramError(error);
      if (cause instanceof GrammyError && cause.error_code === 409) {
        this.logger.error('Telegram polling stopped due to a competing poller or webhook. Check bot configuration and restart the Backend.');
      } else if (cause instanceof GrammyError && [401, 404].includes(cause.error_code)) {
        this.logger.error('Telegram polling stopped after Telegram rejected the bot credentials. Check the private token and restart the Backend.');
      } else {
        this.logger.error('Telegram polling stopped. Check Telegram connectivity and database permissions, then restart the Backend.');
      }
    }).finally(() => {
      health.state = 'STOPPED';
      health.controlledLive = false;
    });
  }

  async onModuleDestroy() {
    this.abort.abort();
    await this.worker;
  }

  private async retry<T>(operation: () => Promise<T>): Promise<T> {
    const signal = this.abort.signal;
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      try {
        return await operation();
      } catch (error) {
        signal.throwIfAborted();
        const cause = telegramError(error);
        const retryable = cause instanceof HttpError ||
          cause instanceof GrammyError && (cause.error_code === 429 || cause.error_code >= 500);
        const wait = Math.max(1000 * 2 ** attempt,
          cause instanceof GrammyError ? (cause.parameters.retry_after ?? 0) * 1000 : 0);
        if (!retryable || attempt >= 4 || wait > 30000) throw error;
        this.logger.warn(`Telegram API temporarily unavailable. Retrying in ${wait} ms.`);
        await delay(wait, undefined, { signal });
      }
    }
  }

  private async poll() {
    const signal = this.abort.signal;
    const token = this.config.getOrThrow<string>('TELEGRAM_BOT_TOKEN');
    const environment = this.config.get<'prod' | 'test'>('TELEGRAM_BOT_ENVIRONMENT') ?? 'prod';
    const bot = new Bot(token, {
      client: { sensitiveLogs: false, timeoutSeconds: 35, environment },
    });
    // grammY types the legacy polyfill, while its Node transport also accepts the native signal.
    const apiSignal = signal as unknown as NonNullable<Parameters<typeof bot.api.getMe>[0]>;
    bot.botInfo = await this.retry(() => bot.api.getMe(apiSignal));
    signal.throwIfAborted();

    // Keep the session lock off the shared pool so Admin can shut down independently.
    const lock = new Client({
      ...databaseOptions(this.config.getOrThrow<string>('ADMIN_DATABASE_URL'), 'ADMIN_DATABASE_URL'),
      statement_timeout: 10000,
    });
    lock.on('error', () => {
      if (signal.aborted) return;
      this.logger.error('Telegram polling lost its database lock connection. Restart the Backend to resume.');
      this.abort.abort();
    });
    try {
      await lock.connect();
      signal.throwIfAborted();
      const { rows } = await lock.query<{ acquired: boolean }>(
        'SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS acquired',
        [`shop-tns:telegram-poll:${environment === 'test' ? 'test:' : ''}${bot.botInfo.id}`]);
      if (!rows[0].acquired) {
        this.logger.warn('Telegram polling skipped because another Backend holds the bot lock.');
        return;
      }
      const webhook = await this.retry(() => bot.api.getWebhookInfo(apiSignal));
      if (webhook.url) {
        this.logger.warn('Telegram polling skipped because a webhook is configured. Review the existing webhook and restart the Backend after resolving it.');
        return;
      }
      const scope = environment === 'prod' && telegramPilotDatabase(this.config.get('ADMIN_DATABASE_URL'))
        ? await this.payments.liveScope(String(bot.botInfo.id)) : null;
      const sepayCheckout = this.config.get<boolean>('SEPAY_TELEGRAM_CHECKOUT_ENABLED') === true;
      const fulfillment = this.fulfillment.bind(bot, signal,scope?.gateway);
      const live = !sepayCheckout && this.config.get<boolean>('TELEGRAM_CONTROLLED_LIVE_ENABLED') && scope
        && fulfillment.gatewayUrl === scope.gateway ? scope : undefined;
      const payments = this.payments.bind(bot, environment, {
        test: !sepayCheckout && this.config.get<boolean>('TELEGRAM_TEST_PAYMENTS_ENABLED') === true,
        live, settle: !!scope, healthy: () => health.state === 'HEALTHY',
        rollout: this.config.get<boolean>('TELEGRAM_ROLLOUT_ENABLED') === true,
      }, token, signal);
      health.controlledLive = !!live;
      const settle = environment === 'test' || !!scope;
      const support = this.config.get<string>('TELEGRAM_BOT_SUPPORT_CONTACT') ?? '';
      const lookupCustomer = (userId: string) => this.customers.lookup(userId);
      const deliverSePay = this.config.get<boolean>('SEPAY_ENABLED') === true
        ? registerSePayMenu(bot, this.sepay, lookupCustomer, support, sepayCheckout, signal, sepayCheckout || !settle) : undefined;
      registerTelegramMenu(bot, lookupCustomer, this.catalog, support, apiSignal, sepayCheckout ? undefined : payments,
        this.selfService.bind(String(bot.botInfo.id), environment, token, fulfillment,scope?.terms));
      console.info('Telegram long polling started.');
      let navigation = Promise.resolve();
      let queued = 0;
      let maintenance: Promise<void> | undefined;
      let fulfillmentWork: Promise<void> | undefined;
      let notificationWork: Promise<void> | undefined;
      let preparedWork: Promise<void> | undefined;
      let sepayWork: Promise<void> | undefined;
      let scanAfter = 0;
      const maintain = () => {
        if (maintenance || !settle) return;
        const scan = Date.now() >= scanAfter;
        if (scan) scanAfter = Date.now() + 60_000;
        maintenance = payments.maintain(scan)
          .catch(() => this.logger.warn('Telegram checkout maintenance will retry.'))
          .finally(() => { maintenance = undefined; });
      };
      const fulfill = () => {
        if (fulfillmentWork || !settle) return;
        fulfillmentWork = fulfillment.maintain()
          .catch(() => this.logger.warn('Telegram fulfillment maintenance will retry.'))
          .finally(() => { fulfillmentWork = undefined; });
      };
      const notify = () => {
        if (notificationWork || !settle) return;
        notificationWork = this.notifications.dispatch(bot,signal)
          .catch(() => this.logger.warn('Telegram notification maintenance will retry.'))
          .finally(() => { notificationWork = undefined; });
      };
      // Checkouts prepared by the separate procurement worker; the Bot only sends their invoices.
      const prepared = () => {
        if (preparedWork || sepayCheckout || !payments.enabled) return;
        preparedWork = payments.prepared()
          .catch(() => this.logger.warn('Telegram prepared checkout delivery will retry.'))
          .finally(() => { preparedWork = undefined; });
      };
      const deliver = () => {
        if (sepayWork || !deliverSePay) return;
        sepayWork = deliverSePay()
          .catch(() => this.logger.warn('SePay Telegram delivery maintenance will retry.'))
          .finally(() => { sepayWork = undefined; });
      };
      const tick = () => { maintain(); fulfill(); notify(); prepared(); deliver(); };
      tick();
      const timer = setInterval(tick,5000);
      let offset: number | undefined;
      const answered = new Set<string>();
      try {
        while (!signal.aborted) {
          let updates;
          try {
            updates = await this.retry(() => bot.api.getUpdates({
              offset, limit: 25, timeout: 25, allowed_updates: ['message', 'callback_query', 'pre_checkout_query'],
            }, apiSignal));
          } catch (error) {
            signal.throwIfAborted();
            const cause = telegramError(error);
            if (!(cause instanceof HttpError) &&
              !(cause instanceof GrammyError && (cause.error_code === 429 || cause.error_code >= 500))) throw error;
            health.state = 'PROVIDER_UNAVAILABLE';
            await delay(Math.max(15,cause instanceof GrammyError ? cause.parameters.retry_after ?? 0 : 0)*1000,
              undefined,{ signal });
            continue;
          }
          health.lastPollAt = new Date().toISOString();
          const financial = updates.filter(update => update.message?.successful_payment || update.message?.refunded_payment);
          // If the batch contains unsettled evidence, reject new approvals immediately.
          // The current offset is retried intact until all evidence commits.
          const ready = health.state !== 'EVIDENCE_BLOCKED' && financial.length === 0;
          const blocked = health.state === 'EVIDENCE_BLOCKED';
          if (ready) health.state = 'HEALTHY';
          else if (financial.length) health.state = 'EVIDENCE_BLOCKED';
          const answers = Promise.all(updates.flatMap(update => {
            const query = update.pre_checkout_query;
            if (!query || answered.has(query.id)) return [];
            answered.add(query.id);
            return [payments.precheckout(query,ready)];
          }));
          try {
            for (const update of financial) {
              if (update.message?.successful_payment) await payments.successful(update);
              else await payments.refunded(update);
              health.lastEvidenceAt = new Date().toISOString();
            }
          } catch {
            if (!blocked) {
              this.logger.warn('Telegram evidence storage blocked. Payment intake is paused and the current batch remains unacknowledged.');
            }
            health.state = 'EVIDENCE_BLOCKED';
            await answers;
            await delay(2000,undefined,{ signal });
            continue;
          }
          await answers;
          health.state = 'HEALTHY';
          answered.clear();
          for (const update of updates) {
            if (update.pre_checkout_query || update.message?.successful_payment || update.message?.refunded_payment) continue;
            // Navigation is best-effort. Buyers can repeat an action after restart, with the
            // same confirmation carrying its durable operation identity.
            if (queued >= 100) continue;
            queued++;
            navigation = navigation.then(async () => {
              if (signal.aborted) return;
              try {
                await bot.handleUpdate(update);
              } catch {
                this.logger.warn('Telegram navigation could not be processed.');
              }
            }).finally(() => { queued--; });
          }
          const last = updates.at(-1);
          offset = last ? last.update_id + 1 : undefined;
        }
      } finally {
        clearInterval(timer);
        await Promise.all([navigation, maintenance, fulfillmentWork, notificationWork, preparedWork, sepayWork]);
      }
    } finally {
      await lock.end();
    }
  }
}

@Module({
  imports: [AdminModule, ApiKeysModule, ClientsModule, SourceConnectionModule, SePayModule],
  providers: [TelegramCustomers, ShopCatalog, TelegramPayments, TelegramFulfillment, TelegramSelfService, TelegramNotifications, TelegramPolling],
})
export class TelegramModule {}
