import { BadRequestException, Controller, Get, Injectable, Module, Query, Req, UseGuards } from '@nestjs/common';
import { DatabaseModule, DatabaseService } from '../database/database.module.js';
import { ApiKeyGuard, ApiKeysModule, type AuthRequest, type Identity } from '../api-keys/api-keys.module.js';
import { SecurityModule, ClientRateGuard } from '../security/security.module.js';
export type RequestStatus = 'completed' | 'incomplete' | 'failed' | 'cancelled' | 'timeout';
function tokens(value: unknown): number | null { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null; }
@Injectable()
export class UsageRepository {
  constructor(private readonly db: DatabaseService) {}
  async start(id: string, identity: Identity, endpoint: string, model: unknown, source?: {id:string; assignment_id:string}) {
    if (source) {
      // One autocommitted statement holds admission locks only through usage insertion.
      await this.db.pool.query('SELECT public.admit_request($1,$2,$3,$4,$5,$6,$7)',
        [id, identity.clientId, identity.apiKeyId, endpoint, model, source.id, source.assignment_id]);
      return;
    }
    await this.db.pool.query(`INSERT INTO api_requests(id,client_id,api_key_id,endpoint,requested_model,status) VALUES($1,$2,$3,$4,$5,'started')`, [id, identity.clientId, identity.apiKeyId, endpoint, model ?? null]);
  }
  async finish(id: string, status: RequestStatus, httpStatus: number, duration: number, usage?: unknown) {
    const u = usage && typeof usage === 'object' ? usage as Record<string, unknown> : {};
    await this.db.pool.query(`UPDATE api_requests SET status=$2,http_status=$3,duration_ms=$4,input_tokens=$5,output_tokens=$6,total_tokens=$7,completed_at=now() WHERE id=$1`, [id, status, httpStatus, duration, tokens(u.input_tokens), tokens(u.output_tokens), tokens(u.total_tokens)]);
  }
  async list(clientId: string, limit: number, offset: number) {
    const result = await this.db.pool.query(`SELECT id,api_key_id,endpoint,requested_model,status,http_status,input_tokens,output_tokens,total_tokens,duration_ms,created_at,completed_at FROM api_requests WHERE client_id=$1 ORDER BY created_at DESC,id DESC LIMIT $2 OFFSET $3`, [clientId, limit, offset]);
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
