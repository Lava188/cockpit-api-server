import { BadRequestException, Controller, Get, Injectable, Module, Query, Req, UseGuards } from '@nestjs/common';
import { DatabaseModule, DatabaseService } from '../database/database.module.js';
import { ApiKeyGuard, ApiKeysModule, type AuthRequest } from '../api-keys/api-keys.module.js';
import { SecurityModule, ClientRateGuard } from '../security/security.module.js';
export type RequestStatus = 'completed' | 'incomplete' | 'failed' | 'cancelled' | 'timeout';
@Injectable()
export class UsageRepository {
  constructor(private readonly db: DatabaseService) {}
  async list(clientId: string, limit: number, offset: number) {
    const result = await this.db.pool.query(`SELECT id,api_key_id,endpoint,requested_model,status,http_status,input_tokens,output_tokens,total_tokens,duration_ms,created_at,completed_at,billing_status, (SELECT charged_units::text FROM public.request_billing WHERE request_id=api_requests.id) AS charged_units, billing_status IN ('RESERVED','RECONCILIATION_REQUIRED') AS billing_pending FROM api_requests WHERE client_id=$1 ORDER BY created_at DESC,id DESC LIMIT $2 OFFSET $3`, [clientId, limit, offset]);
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
