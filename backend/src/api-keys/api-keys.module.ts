import { CanActivate, ExecutionContext, Injectable, Module, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { DatabaseModule, DatabaseService } from '../database/database.module.js';
export interface Identity { clientId: string; apiKeyId: string; }
export type AuthRequest = Request & { identity: Identity };
@Injectable()
export class ApiKeysRepository {
  constructor(private readonly db: DatabaseService, private readonly config: ConfigService) {}
  hash(raw: string) { return createHmac('sha256', this.config.getOrThrow<string>('API_KEY_HASH_SECRET')).update(raw).digest('hex'); }
  generate() {
    const raw = `gw_${randomBytes(32).toString('base64url')}`;
    return { id: randomUUID(), raw, hash: this.hash(raw) };
  }
  async create(connection: PoolClient, clientId: string, expiresAt: Date | null = null) {
    const { id, raw, hash } = this.generate();
    await connection.query('INSERT INTO api_keys(id,client_id,key_hash,expires_at) VALUES($1,$2,$3,$4)', [id, clientId, hash, expiresAt]);
    return { id, raw };
  }
  async authenticate(raw: string): Promise<Identity | null> {
    if (!/^gw_[A-Za-z0-9_-]{43}$/.test(raw)) return null;
    const result = await this.db.pool.query(`SELECT k.id, k.client_id FROM api_keys k JOIN clients c ON c.id=k.client_id
      WHERE k.key_hash=$1 AND k.active AND c.active AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at>now())`, [this.hash(raw)]);
    return result.rows[0] ? { apiKeyId: result.rows[0].id, clientId: result.rows[0].client_id } : null;
  }
}
@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(private readonly keys: ApiKeysRepository) {}
  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<AuthRequest>();
    const match = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '');
    const identity = match ? await this.keys.authenticate(match[1]) : null;
    if (!identity) throw new UnauthorizedException('Invalid API key');
    req.identity = identity;
    return true;
  }
}
@Module({ imports: [DatabaseModule], providers: [ApiKeysRepository, ApiKeyGuard], exports: [ApiKeysRepository, ApiKeyGuard] })
export class ApiKeysModule {}
