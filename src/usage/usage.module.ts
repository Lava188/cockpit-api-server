import { BadRequestException, Controller, Get, Injectable, Module, Query, Req, UseGuards } from '@nestjs/common';
import { DatabaseModule, DatabaseService } from '../database/database.module.js';
import { ApiKeyGuard, ApiKeysModule, type AuthRequest } from '../api-keys/api-keys.module.js';
import { SecurityModule, ClientRateGuard } from '../security/security.module.js';
export type RequestStatus = 'completed' | 'incomplete' | 'failed' | 'cancelled' | 'timeout';
@Injectable()
export class UsageRepository {
  constructor(private readonly db: DatabaseService) {}
  async list(clientId: string, limit: number, offset: number) {
    const result = await this.db.pool.query(`SELECT r.id,r.api_key_id,r.endpoint,r.requested_model,r.status,r.http_status,
      r.input_tokens,r.output_tokens,r.total_tokens,r.duration_ms,r.created_at,r.completed_at,r.billing_status,
      e.entitlement_id AS subscription_id,e.outcome_reason,e.usage_state,e.persistence_state,
      (SELECT charged_units::text FROM public.request_billing WHERE request_id=r.id) AS charged_units,
      r.billing_status IN ('RESERVED','RECONCILIATION_REQUIRED') AS billing_pending
      FROM public.api_requests r LEFT JOIN public.subscription_execution_usage e
        ON (e.request_id,e.customer_id)=(r.id,r.client_id)
      WHERE r.client_id=$1 ORDER BY r.created_at DESC,r.id DESC LIMIT $2 OFFSET $3`, [clientId, limit, offset]);
    return { data: result.rows, limit, offset };
  }
}
@Controller('api')
@UseGuards(ApiKeyGuard, ClientRateGuard)
class UsageController {
  constructor(private readonly usage: UsageRepository) {}
  @Get('usage') list(@Req() req: AuthRequest, @Query('limit') rawLimit = '50', @Query('offset') rawOffset = '0') {
    if (typeof rawLimit !== 'string' || typeof rawOffset !== 'string' || !/^\d+$/.test(rawLimit) || !/^\d+$/.test(rawOffset)) throw new BadRequestException('Invalid pagination');
    const limit = Number(rawLimit), offset = Number(rawOffset);
    if (limit < 1 || limit > 100 || offset > 100000) throw new BadRequestException('Invalid pagination');
    return this.usage.list(req.identity.clientId, limit, offset);
  }
}
@Module({ imports: [DatabaseModule, ApiKeysModule, SecurityModule], providers: [UsageRepository], controllers: [UsageController], exports: [UsageRepository] })
export class UsageModule {}
