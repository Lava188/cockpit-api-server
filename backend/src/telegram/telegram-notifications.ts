import { Injectable } from '@nestjs/common';
import { GrammyError, type Bot } from 'grammy';
import { AdminDatabase } from '../admin/database.js';

const descriptions = {
  PAYMENT: 'Đã ghi nhận thanh toán thử bằng Stars. Bạn có thể theo dõi tiến độ trong Đơn hàng của tôi.',
  RECONCILIATION: 'Thông tin thanh toán cần được đối soát. Vui lòng không thanh toán lại cho đơn này.',
  FULFILLMENT_ATTENTION: 'Đơn đã thanh toán và cần hỗ trợ cấp gói. Vui lòng không thanh toán lại.',
  RECOVERY_REQUIRED: 'Gói đã được cấp. Nếu bạn chưa nhận được API Key, mở chi tiết đơn để kiểm tra và cấp lại khi đủ điều kiện.',
  REMINDER: 'Gói thử nghiệm sắp hết hạn. Mở Gói của tôi để xem thời điểm hết hạn.',
  EXPIRED: 'Gói thử nghiệm đã hết hạn. Bạn có thể xem lại gói trong /menu.',
};
const commercialDescriptions: Partial<Record<keyof typeof descriptions,string>> = {
  PAYMENT: 'Đã ghi nhận thanh toán bằng Stars. Bạn có thể theo dõi tiến độ trong Đơn hàng của tôi.',
  REMINDER: 'Gói của bạn sắp hết hạn. Mở Gói của tôi để xem thời điểm hết hạn.',
  EXPIRED: 'Gói của bạn đã hết hạn. Bạn có thể xem lại gói trong /menu.',
};
type Notice = { test?: boolean; id: string; kind: keyof typeof descriptions; attempt: number; buyer: string; reference: string };
type ApiSignal = NonNullable<Parameters<Bot['api']['getMe']>[0]>;

@Injectable()
export class TelegramNotifications {
  constructor(private readonly db: AdminDatabase) {}

  async dispatch(bot: Bot, signal: AbortSignal) {
    const botId = String(bot.botInfo.id);
    for (let count=0; count<5 && !signal.aborted; count++) {
      const { rows } = await this.db.pool.query<{ result: Notice | null }>(
        'SELECT public.telegram_claim_notification($1) AS result',[botId]);
      const notice = rows[0].result;
      if (!notice) return;

      let outcome = 'UNCERTAIN';
      let message: number | null = null;
      let retry = 0;
      try {
        const description = (notice.test === false ? commercialDescriptions[notice.kind] : undefined)
          ?? descriptions[notice.kind];
        const result = await bot.api.sendMessage(Number(notice.buyer),
          [description, 'Mã đơn: ' + notice.reference, 'Menu: /menu · Hỗ trợ: /paysupport'].join('\n'),
          { protect_content: true, link_preview_options: { is_disabled: true } },
          AbortSignal.any([signal,AbortSignal.timeout(5000)]) as unknown as ApiSignal);
        if (Number.isSafeInteger(result.message_id) && result.message_id>0) {
          outcome = 'ACCEPTED';
          message = result.message_id;
        }
      } catch (error) {
        if (error instanceof GrammyError && error.error_code === 429) {
          outcome = 'RATE_LIMITED';
          retry = Math.min(3601,Math.max(0,error.parameters.retry_after ?? 0));
        } else if (error instanceof GrammyError && error.error_code>=400 && error.error_code<500 && error.error_code!==408) {
          outcome = 'FAILED';
        }
      }
      await this.db.pool.query('SELECT public.telegram_finish_notification($1,$2,$3,$4,$5,$6)',
        [botId,notice.id,notice.attempt,outcome,message,retry]);
      if (outcome === 'RATE_LIMITED') return;
    }
  }
}
