import { Injectable, Logger, Module, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Bot, BotError, GrammyError, HttpError } from 'grammy';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from 'pg';
import { AdminModule } from '../admin/admin.module.js';
import { ApiKeysModule } from '../api-keys/api-keys.module.js';
import { ShopCatalog } from '../catalog/shop-catalog.js';
import { ClientsModule } from '../clients/clients.module.js';
import { databaseOptions } from '../database/connection.js';
import { SourceConnectionModule } from '../sources/source-connection.module.js';
import { TelegramCustomers } from './telegram-customers.js';
import { registerTelegramMenu } from './telegram-menu.js';
import { TelegramPayments } from './telegram-payments.js';
import { TelegramNotifications } from './telegram-notifications.js';
import { TelegramSelfService } from './telegram-self-service.js';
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
    private readonly notifications: TelegramNotifications) {}

  onApplicationBootstrap() {
    if (!this.config.get<boolean>('TELEGRAM_BOT_ENABLED') || this.worker) return;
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
      const payments = this.payments.bind(bot, environment,
        this.config.get<boolean>('TELEGRAM_TEST_PAYMENTS_ENABLED') === true, token, signal);
      const fulfillment = this.fulfillment.bind(bot, signal);
      registerTelegramMenu(bot, userId => this.customers.lookup(userId), this.catalog,
        this.config.get<string>('TELEGRAM_BOT_SUPPORT_CONTACT') ?? '', apiSignal, payments,
        this.selfService.bind(String(bot.botInfo.id), environment, token, fulfillment));
      console.info('Telegram long polling started.');
      let navigation = Promise.resolve();
      let queued = 0;
      let maintenance: Promise<void> | undefined;
      let fulfillmentWork: Promise<void> | undefined;
      let notificationWork: Promise<void> | undefined;
      let scanAfter = 0;
      const maintain = () => {
        if (maintenance || environment !== 'test') return;
        const scan = Date.now() >= scanAfter;
        if (scan) scanAfter = Date.now() + 60_000;
        maintenance = payments.maintain(scan)
          .catch(() => this.logger.warn('Telegram checkout maintenance will retry.'))
          .finally(() => { maintenance = undefined; });
      };
      const fulfill = () => {
        if (fulfillmentWork || environment !== 'test') return;
        fulfillmentWork = fulfillment.maintain()
          .catch(() => this.logger.warn('Telegram fulfillment maintenance will retry.'))
          .finally(() => { fulfillmentWork = undefined; });
      };
      const notify = () => {
        if (notificationWork || environment !== 'test') return;
        notificationWork = this.notifications.dispatch(bot,signal)
          .catch(() => this.logger.warn('Telegram notification maintenance will retry.'))
          .finally(() => { notificationWork = undefined; });
      };
      const tick = () => { maintain(); fulfill(); notify(); };
      tick();
      const timer = setInterval(tick,5000);
      let offset: number | undefined;
      try {
        while (!signal.aborted) {
          const updates = await this.retry(() => bot.api.getUpdates({
            offset, limit: 25, timeout: 25, allowed_updates: ['message', 'callback_query', 'pre_checkout_query'],
          }, apiSignal));
          // Pre-checkout answers run as soon as the batch arrives. Menu edits, invoice sends
          // and post-payment association cannot hold up the payment protocol.
          const answers = Promise.all(updates.flatMap(update => update.pre_checkout_query
            ? [payments.precheckout(update.pre_checkout_query)] : []));
          const financial = updates.filter(update => update.message?.successful_payment);
          try {
            for (const update of financial) {
              for (;;) {
                signal.throwIfAborted();
                try {
                  await payments.successful(update);
                  break;
                } catch {
                  this.logger.warn('Telegram payment evidence could not be committed. The update remains unacknowledged.');
                  await delay(2000, undefined, { signal });
                }
              }
            }
          } finally {
            await answers;
          }
          for (const update of updates) {
            if (update.pre_checkout_query || update.message?.successful_payment) continue;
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
        await Promise.all([navigation, maintenance, fulfillmentWork, notificationWork]);
      }
    } finally {
      await lock.end();
    }
  }
}

@Module({
  imports: [AdminModule, ApiKeysModule, ClientsModule, SourceConnectionModule],
  providers: [TelegramCustomers, ShopCatalog, TelegramPayments, TelegramFulfillment, TelegramSelfService, TelegramNotifications, TelegramPolling],
})
export class TelegramModule {}
