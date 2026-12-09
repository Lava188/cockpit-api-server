import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { GrammyError, type Bot } from 'grammy';
import { AdminDatabase } from '../admin/database.js';
import { ApiKeysRepository } from '../api-keys/api-keys.module.js';
import { UpstreamPolicy } from '../sources/upstream-policy.js';

type Issuance = { created?: boolean; orderId: string };
type Purchase = {
  buyer: string; reference: string; product: string; tier: string; plan: string;
  startsAt: string; expiresAt: string;
};
type ApiSignal = NonNullable<Parameters<Bot['api']['getMe']>[0]>;
type DeliveryState = 'TELEGRAM_ACCEPTED' | 'FAILED' | 'UNCERTAIN';
const vietnamTime = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'medium',
});

// Telegram receives plain text. Remove controls from Catalog labels and bound their length.
function label(value: string) {
  return Array.from(value.replace(/[\p{Cc}\p{Cf}]/gu, ' ')).slice(0, 150).join('');
}

@Injectable()
export class TelegramFulfillment {
  private readonly logger = new Logger(TelegramFulfillment.name);

  constructor(private readonly db: AdminDatabase, private readonly keys: ApiKeysRepository,
    private readonly policy: UpstreamPolicy, private readonly config: ConfigService) {}

  private async call<T>(sql: string, values: unknown[]) {
    // The explicit COMMIT includes deferred Commerce checks. Only its success authorizes using plaintext.
    return this.db.transaction(async client => (await client.query<{ result: T }>(sql, values)).rows[0]?.result);
  }

  bind(bot: Bot, signal: AbortSignal, liveGateway?: string) {
    const botId = String(bot.botInfo.id);
    const test = this.config.get('TELEGRAM_BOT_ENVIRONMENT') === 'test'
      && this.config.get('GATEWAY_EXECUTION_MODE') === 'off';
    const enabled = test || !!liveGateway;
    const configuredGateway = this.config.get<string>('CUSTOMER_GATEWAY_BASE_URL');
    const gatewayUrl = configuredGateway && (test || configuredGateway === liveGateway)
      && !this.policy.approvedPublicHttps().some(endpoint => test
        ? endpoint === configuredGateway : new URL(endpoint).origin === new URL(configuredGateway).origin)
      ? configuredGateway : undefined;
    const support = this.config.get<string>('TELEGRAM_BOT_SUPPORT_CONTACT');

    const deliver = async (order: string, key: { id: string; raw: string }) => {
      if (!gatewayUrl || signal.aborted) return;
      const purchase = await this.call<Purchase | null>(
        'SELECT public.telegram_begin_delivery($1,$2,$3) AS result', [botId, order, key.id]);
      if (!purchase) return;

      let outcome: DeliveryState = 'UNCERTAIN';
      let messageId: number | null = null;
      try {
        const message = await bot.api.sendMessage(Number(purchase.buyer), [
          test ? '🧪 Shop TNS · Gói thử nghiệm' : 'Shop TNS · Gói đã mua',
          `Đơn hàng: ${purchase.reference}`,
          `Sản phẩm: ${label(purchase.product)}`,
          `Hạng dịch vụ: ${label(purchase.tier)}`,
          `Gói: ${label(purchase.plan)}`,
          `Bắt đầu: ${vietnamTime.format(new Date(purchase.startsAt))} (giờ Việt Nam)`,
          `Hết hạn: ${vietnamTime.format(new Date(purchase.expiresAt))} (giờ Việt Nam)`,
          test ? 'Trạng thái: Đã cấp gói thử. Gateway đang tắt. Gói thử không chạy suy luận AI.'
            : this.config.get('GATEWAY_EXECUTION_MODE') === 'commercial'
              ? 'Đã cấp gói. Xem Gói của tôi để kiểm tra trạng thái truy cập.'
              : 'Đã cấp gói. Gateway hiện chưa mở truy cập thương mại.',
          '',
          `Gateway Base URL: ${gatewayUrl}`,
          `Restricted TNS API Key${test ? ' (chỉ thử nghiệm)' : ''}: ${key.raw}`,
          'Giữ bí mật khóa. Không chia sẻ hoặc dán khóa vào nhóm chat.',
          'Hướng dẫn: /help',
          `Cấp lại khóa: /recover ${purchase.reference}`,
          support ? `Hỗ trợ: ${support} · /paysupport` : 'Hỗ trợ: /paysupport',
        ].join('\n'), { protect_content: true, link_preview_options: { is_disabled: true } },
        AbortSignal.any([signal, AbortSignal.timeout(8000)]) as unknown as ApiSignal);
        if (Number.isSafeInteger(message.message_id) && message.message_id > 0) {
          outcome = 'TELEGRAM_ACCEPTED';
          messageId = message.message_id;
        }
      } catch (error) {
        if (error instanceof GrammyError && error.error_code >= 400 && error.error_code < 500
          && error.error_code !== 408) outcome = 'FAILED';
      }
      try {
        await this.call('SELECT public.telegram_finish_delivery($1,$2,$3,$4,$5) AS result',
          [botId, order, key.id, outcome, messageId]);
      } catch {
        this.logger.warn('Telegram credential delivery acknowledgment could not be recorded.');
      }
      return outcome;
    };

    return {
      gatewayUrl,
      confirmRecovery: async (buyer: string, reference: string, generation: number, nonce: string) => {
        const unavailable = 'Xác nhận đã hết hiệu lực hoặc khóa chưa thể cấp lại. Mở lại chi tiết đơn hoặc dùng /paysupport.';
        if (!enabled || !gatewayUrl || !/^[0-9A-F]{20}$/.test(reference)) return unavailable;
        const operation = createHash('sha256')
          .update(`telegram-confirm:${botId}:${buyer}:${reference}:${generation}:${nonce}`).digest('hex').slice(0,32);
        const key = this.keys.generate();
        if (!test && this.config.get('GATEWAY_EXECUTION_MODE') !== 'commercial') return unavailable;
        const result = await this.call<Issuance | null>(test
          ? 'SELECT public.telegram_confirm_recovery($1,$2,$3,$4,$5,$6,$7) AS result'
          : 'SELECT public.telegram_confirm_recovery($1,$2,$3,$4,$5,$6,$7,$8) AS result',
          [botId,buyer,reference,generation,operation,key.id,key.hash,...(test ? [] : [this.policy.approvedPublicHttps()])]);
        if (!result?.created) return unavailable;
        const outcome = await deliver(result.orderId,key);
        return outcome === 'TELEGRAM_ACCEPTED' ? undefined
          : 'Chưa xác nhận được việc gửi khóa mới. Kiểm tra cuộc trò chuyện hoặc dùng /paysupport.';
      },
      recoveryReferences: async (buyer: string) => enabled
        ? (await this.call<string[]>('SELECT public.telegram_paid_references($1,$2) AS result',[botId,buyer])) ?? []
        : [],
      maintain: async () => {
        if (!enabled || signal.aborted) return;
        const { rows } = await this.db.pool.query<{ order_id: string; lease_token: string }>(
          'SELECT * FROM public.telegram_lease_fulfillment($1)', [botId]);
        for (const { order_id: order, lease_token: lease } of rows) {
          if (signal.aborted) return;
          const key = this.keys.generate();
          let result: Issuance | null | undefined;
          try {
            result = await this.call<Issuance | null>(
              'SELECT public.telegram_fulfill($1,$2,$3,$4,$5,$6) AS result',
              [botId, order, lease, key.id, key.hash, this.policy.approvedPublicHttps()]);
          } catch {
            // The lease token and work state fence rollback retry and an unknown COMMIT outcome.
            await this.call('SELECT public.telegram_fulfillment_retry($1,$2,$3) AS result', [botId, order, lease])
              .catch(() => this.logger.warn('Telegram fulfillment retry could not be scheduled.'));
            continue;
          }
          if (result?.created) await deliver(order, key)
            .catch(() => this.logger.warn('Telegram credential delivery could not start.'));
        }
        await this.call('SELECT public.telegram_expire_deliveries($1) AS result', [botId]);
      },
    };
  }
}

export type BoundTelegramFulfillment = ReturnType<TelegramFulfillment['bind']>;
