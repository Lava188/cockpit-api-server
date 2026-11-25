import { assertCoveragePreserved, coveredModels, lockCoverage } from '../catalog/coverage.js';
import { inventoryState } from './inventory.js';
import { ConflictException, Injectable, Module, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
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
  async importSource(input: {name:string; provider:string; baseUrl:string; models:string[]; expiresAt?:string}, raw: string, connection?: PoolClient) {
    if (!input.name?.trim() || input.name.length>200 || !input.provider?.trim() || input.provider.length>200 || !Array.isArray(input.models) || !input.models.length || !input.models.every(m=>typeof m==='string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(m))) throw new Error('Invalid source metadata');
    if (input.expiresAt && (!Number.isFinite(Date.parse(input.expiresAt)) || Date.parse(input.expiresAt)<=Date.now())) throw new Error('Invalid source expiration');
    const id = randomUUID();
    const encrypted = this.credentials.encrypt(raw,id);
    const base = this.policy.approve(input.baseUrl);
    await (connection ?? this.pool).query(`INSERT INTO sources(id,name,provider,base_url,source_type,supported_models,credential,nonce,auth_tag,key_version,fingerprint,expires_at) VALUES($1,$2,$3,$4,'MANUAL',$5,$6,$7,$8,$9,$10,$11)`,[id,input.name,input.provider,base,[...new Set(input.models)],encrypted.credential,encrypted.nonce,encrypted.auth_tag,encrypted.key_version,encrypted.fingerprint,input.expiresAt ?? null]);
    return {id};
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
  private async lockCustomer(connection: PoolClient, clientId: string) {
    const result=await connection.query('SELECT id FROM clients WHERE id=$1 AND active FOR SHARE',[clientId]);
    if (!result.rowCount) throw new Error('Customer unavailable');
  }
  private async lockTarget(connection: PoolClient, clientId: string, sourceId: string, approvedBases: string[]) {
    const source=await connection.query('SELECT id FROM sources WHERE id=$1 FOR UPDATE',[sourceId]);
    if (!source.rowCount) throw new Error('Source unavailable');

    // A separate statement sees committed assignment history after any Source lock wait.
    const history=await connection.query('SELECT 1 FROM public.source_assignments WHERE source_id=$1 AND client_id<>$2 LIMIT 1',[sourceId,clientId]);
    if (history.rowCount) throw new ConflictException('Source reuse conflict');

    const eligible=await connection.query<{checked_at:string}>(`
      SELECT checked_at::text FROM public.sources
      CROSS JOIN (SELECT clock_timestamp() AS checked_at) t
      WHERE id=$1 AND status='ACTIVE' AND base_url=ANY($2::text[])
        AND (expires_at IS NULL OR expires_at>checked_at)
    `,[sourceId,approvedBases]);
    if (!eligible.rowCount) throw new Error('Source unavailable');
    return eligible.rows[0].checked_at;
  }
  private async insert(connection: PoolClient, clientId: string, sourceId: string, priority: number, actor: string, checkedAt: string) {
    if (!Number.isInteger(priority) || priority < -2147483648 || priority>2147483647 || !actor || actor.length>200) throw new Error('Invalid assignment');
    const id=randomUUID();
    const result=await connection.query<{unexpired:boolean}>(`INSERT INTO source_assignments(id,client_id,source_id,priority,created_by,created_at)
      VALUES($1,$2,$3,$4,$5,$6)
      RETURNING (SELECT expires_at IS NULL OR expires_at>clock_timestamp() FROM public.sources WHERE id=$3) AS unexpired`,
    [id,clientId,sourceId,priority,actor,checkedAt]);
    // A concurrent end can also make the partial-unique insert wait.
    if (!result.rows[0].unexpired) throw new Error('Source unavailable');
    return {id};
  }
  assign(clientId:string, sourceId:string, priority=100, actor='developer-cli', connection?: PoolClient) {
    return this.transaction(async c=>{
      await this.lockCustomer(c,clientId);
      const checkedAt=await this.lockTarget(c,clientId,sourceId,this.policy.approvedBaseUrls());
      return this.insert(c,clientId,sourceId,priority,actor,checkedAt);
    },connection);
  }
  async end(id:string, actor='developer-cli', connection?: PoolClient) {
    return this.transaction(async c=>{
      await lockCoverage(c);
      const current=await c.query('SELECT id FROM source_assignments WHERE id=$1 AND ended_at IS NULL FOR UPDATE',[id]);
      if (!current.rowCount) throw new Error('Active assignment unavailable');
      const result=await c.query(`UPDATE source_assignments SET ended_at=greatest(clock_timestamp(),created_at),ended_by=$2
        WHERE id=$1 RETURNING id`,[id,actor]);
      return result.rows[0];
    }, connection);
  }
  replace(id:string, sourceId:string, priority=100, actor='developer-cli', connection?: PoolClient) {
    return this.transaction(async c=>{
      await lockCoverage(c);
      const owner=await c.query<{client_id:string}>('SELECT client_id FROM source_assignments WHERE id=$1 AND ended_at IS NULL',[id]);
      if (!owner.rowCount) throw new Error('Active assignment unavailable');
      const customer=owner.rows[0].client_id;
      await this.lockCustomer(c,customer);
      const old=await c.query('SELECT id FROM source_assignments WHERE id=$1 AND client_id=$2 AND ended_at IS NULL FOR UPDATE',[id,customer]);
      if (!old.rowCount) throw new Error('Active assignment unavailable');

      // Take the target lock before ending the old assignment, including same-Source replacements.
      const approvedBases=this.policy.approvedBaseUrls();
      const checkedAt=await this.lockTarget(c,customer,sourceId,approvedBases);
      const before=await coveredModels(c,customer,checkedAt,approvedBases);
      await c.query('UPDATE source_assignments SET ended_at=greatest($3,created_at),ended_by=$2 WHERE id=$1',[id,actor,checkedAt]);
      const replacement=await this.insert(c,customer,sourceId,priority,actor,checkedAt);
      await assertCoveragePreserved(c,customer,checkedAt,approvedBases,before);
      return replacement;
    }, connection);
  }
  async disable(id:string, connection?: PoolClient) {
    return this.transaction(async c=>{
      await lockCoverage(c);
      const result=await c.query("UPDATE sources SET status='DISABLED',updated_at=clock_timestamp() WHERE id=$1 RETURNING id",[id]);
      if (!result.rowCount) throw new Error('Source unavailable');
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
