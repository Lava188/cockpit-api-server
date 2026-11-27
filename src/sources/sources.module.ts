import { inventoryState } from './inventory.js';
import { Injectable, Module, ServiceUnavailableException } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { DatabaseModule, DatabaseService } from '../database/database.module.js';
import { SourceCredentials } from './credentials.js';
import { UpstreamPolicy } from './upstream-policy.js';

export interface SelectedSource {
  id: string; assignment_id: string; base_url: string; supported_models: string[];
  credential: Buffer; nonce: Buffer; auth_tag: Buffer; key_version: string;
}
const eligible = `a.ended_at IS NULL AND s.status='ACTIVE' AND (s.expires_at IS NULL OR s.expires_at>now())
  AND NOT EXISTS(SELECT 1 FROM public.source_assignments h WHERE h.source_id=s.id AND h.client_id<>a.client_id)`;
export class SourceAdminService {
  constructor(private readonly pool: Pool, private readonly credentials: SourceCredentials, private readonly policy: UpstreamPolicy) {}
  async importSource(input: {name:string; provider:string; baseUrl:string; models:string[]; expiresAt?:string}, raw: string, connection?: PoolClient): Promise<{id:string}> {
    throw new ServiceUnavailableException();
  }
  async list() {
    return (await this.pool.query(`SELECT s.id,s.name,s.provider,s.base_url,s.source_type,s.assignment_mode,s.supported_models,s.status,s.expires_at,s.created_at,s.updated_at, ${inventoryState()} FROM sources s ORDER BY s.created_at,s.id`,[this.policy.approvedBaseUrls()])).rows;
  }
  async assignments(clientId: string) {
    return (await this.pool.query('SELECT id,client_id,source_id,priority,created_at,created_by,ended_at,ended_by FROM source_assignments WHERE client_id=$1 ORDER BY created_at,id',[clientId])).rows;
  }
  private async transaction<T>(action: (connection: PoolClient)=>Promise<T>, existing?: PoolClient): Promise<T> {
    if (existing) return action(existing);
    const connection = await this.pool.connect();
    try { await connection.query('BEGIN'); const result = await action(connection); await connection.query('COMMIT'); return result; }
    catch(error) { await connection.query('ROLLBACK'); throw error; }
    finally { connection.release(); }
  }
  async assign(clientId:string, sourceId:string, priority=100, actor='developer-cli', connection?: PoolClient): Promise<{id:string}> {
    throw new ServiceUnavailableException();
  }
  async end(id:string, actor='developer-cli', connection?: PoolClient): Promise<{id:string}> {
    throw new ServiceUnavailableException();
  }
  async replace(id:string, sourceId:string, priority=100, actor='developer-cli', connection?: PoolClient): Promise<{id:string}> {
    throw new ServiceUnavailableException();
  }
  async disable(id:string, connection?: PoolClient) {
    return this.transaction(async c=>{
      const result=await c.query<{id:string}>('SELECT public.source_disable($1) AS id',[id]);
      return result.rows[0];
    },connection);
  }
}
@Injectable()
export class SourceSelectionService {
  constructor(private readonly db: DatabaseService) {}
  async select(clientId:string, model:string): Promise<SelectedSource> {
    const result = await this.db.pool.query(`SELECT s.*,a.id AS assignment_id FROM source_assignments a JOIN sources s ON s.id=a.source_id WHERE a.client_id=$1 AND ${eligible} AND $2=ANY(s.supported_models) ORDER BY CASE s.source_type WHEN 'MANUAL' THEN 0 ELSE 1 END,a.priority,a.created_at,a.id LIMIT 1`,[clientId,model]);
    if (!result.rowCount) throw new ServiceUnavailableException('No eligible source');
    return result.rows[0];
  }
  async catalog(clientId:string) {
    const result = await this.db.pool.query(`SELECT DISTINCT unnest(s.supported_models) AS model FROM source_assignments a JOIN sources s ON s.id=a.source_id WHERE a.client_id=$1 AND ${eligible} ORDER BY model`,[clientId]);
    return {object:'list',data:result.rows.map(r=>({id:r.model,object:'model',created:0,owned_by:'tns'}))};
  }
}
@Module({imports:[DatabaseModule],providers:[SourceSelectionService],exports:[SourceSelectionService]})
export class SourcesModule {}
