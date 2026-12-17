import { BadRequestException, ConflictException } from '@nestjs/common';
import { AdminDatabase } from '../admin/database.js';
import { auditedMutation } from '../admin/mutation.js';
import { ConnectorRegistry, type SupplierTarget } from '../procurement/connector.js';
import { UpstreamPolicy } from '../sources/upstream-policy.js';
import { sepayUuid } from './config.js';

type Buyer = { channel: 'web' | 'telegram'; reference: string; owner: string; botId?: string };
type Terms = { account: string; bankCode: string; bankName: string; accountName: string; subAccount: string; gatewayUrl: string };
export type AutoBuyView = {
  reference: string; channel: 'web' | 'telegram'; status: string; planName: string; amountVnd: string; expiresAt: string;
  gatewayUrl: string; account: string; bankCode: string; bankName: string; accountName: string; subAccount?: string; reason?: string;
};
type Work = {
  reference: string; state: 'paid' | 'quoting' | 'buying'; actor: string; offerId: string; accountId: string;
  target: (SupplierTarget & { sku: string; pinned?: boolean; emergencyStop?: boolean }) | null;
};

/**
 * Pay-first purchases for plans with an auto-buy rule (migration 057). The database owns every decision; this class
 * only performs the steps that need the outside world: obtaining a supplier quote and ticking the state machine.
 */
export class SePayAutoBuy {
  private registry?: ConnectorRegistry;
  constructor(private readonly db: AdminDatabase, private readonly policy: UpstreamPolicy,
    private readonly env: NodeJS.ProcessEnv = process.env) {}

  private async call<T>(action: string, data: object = {}): Promise<T> {
    const { rows: [row] } = await this.db.pool.query('SELECT public.sepay_autobuy($1,$2::jsonb) AS result',
      [action, JSON.stringify(data)]);
    return row.result as T;
  }

  view(buyer: Buyer) { return this.call<AutoBuyView | null>('view', buyer); }
  offer(buyer: Buyer, terms: Terms) { return this.call<AutoBuyView | null>('offer', { ...buyer, ...terms }); }
  payments() { return this.call('payments'); }

  async tick(): Promise<void> {
    await this.payments();
    for (let n = 0; n < 10; n++) {
      const work = await this.call<Work | null>('work');
      if (!work) return;
      const step = work.state === 'paid' ? await this.quote(work) : {};
      if (!step) continue;
      await this.call('advance', { ...step, reference: work.reference, approvedEndpoints: this.policy.approvedPublicHttps() });
    }
  }

  // A failure here leaves the purchase in 'paid'; it is tried again shortly and times out in the database.
  private async quote(work: Work): Promise<object | null> {
    const target = work.target;
    if (!target) return { error: 'QUOTE_UNAVAILABLE' };
    try {
      if (target.pinned) {
        // Profiled suppliers are only contacted by the procurement worker, which records the quote.
        const { rows: [row] } = await this.db.pool.query('SELECT public.procurement_connector_quote_request($1,$2,$3,1) AS result',
          [work.actor, work.accountId, work.offerId]);
        return { quoteRequest: row.result.requestId };
      }
      this.registry ??= new ConnectorRegistry(this.env);
      const quote = await this.registry.get(target.connector).quote(target, target.sku, 1, AbortSignal.timeout(10000));
      const { rows: [row] } = await this.db.pool.query('SELECT public.procurement_record_quote($1,$2,$3,1,$4,$5,$6,$7,$8,$9,$10,$11) AS result',
        [work.actor, work.offerId, work.accountId, quote.unitMinor.toString(), quote.feeMinor.toString(), quote.discountMinor.toString(),
          quote.totalMinor.toString(), quote.currency, quote.quoteRef, quote.observedAt, quote.expiresAt]);
      return { quoteId: row.result };
    } catch {
      // Still let the database look at the clock and the transfer, so a supplier that stays down ends in a timeout.
      return {};
    }
  }

  async settings(actorId: string) {
    return this.call<object>('settings', { actorId });
  }

  async set(actorId: string, input: Record<string, unknown>) {
    const { planVersionId, offerId, accountId, enabled, maxCostVnd, dailyLimit, maxOpen } = input;
    const whole = (value: unknown, max: number) => Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= max;
    if (![planVersionId, offerId, accountId].every(id => typeof id === 'string' && sepayUuid.test(id)) ||
        typeof enabled !== 'boolean' || !whole(maxCostVnd, 1_000_000_000) || !whole(dailyLimit, 100000) || !whole(maxOpen, 1000)) {
      throw new BadRequestException();
    }
    const fields = { planVersionId: planVersionId as string, offerId, accountId, enabled, maxCostVnd: String(maxCostVnd), dailyLimit, maxOpen };
    return auditedMutation(this.db, actorId, 'sepay.autobuy.set', 'plan_version', async c => {
      const { rows: [row] } = await c.query('SELECT public.sepay_autobuy($1,$2::jsonb) AS result',
        ['set', JSON.stringify({ actorId, ...fields })]);
      if (row.result.status !== 'ok') throw new ConflictException(row.result.reason);
      return { id: fields.planVersionId, result: row.result, metadata: fields };
    });
  }
}
