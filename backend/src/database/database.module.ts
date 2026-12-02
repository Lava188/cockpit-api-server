import { Injectable, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';
import { validateGatewayPrivileges } from '../admin/privileges.js';
import { databaseOptions } from './connection.js';
@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  readonly pool: Pool;
  private closing?: Promise<void>;
  private drainGateway?: () => Promise<void>;
  constructor(config: ConfigService) {
    this.pool = new Pool({ ...databaseOptions(config.getOrThrow<string>('DATABASE_URL')), statement_timeout: 10000 });
    this.pool.on('error', () => console.error('Database connection error'));
  }
  async onModuleInit() {
    try {
      await validateGatewayPrivileges(this.pool);
    } catch {
      await this.onModuleDestroy().catch(()=>{});
      throw new Error('Database initialization failed; check migrations and database access');
    }
  }
  setGatewayDrain(drain: () => Promise<void>) { this.drainGateway=drain; }
  async onModuleDestroy() {
    await (this.closing ??= (async()=>{
      try { await this.drainGateway?.(); } finally { await this.pool.end(); }
    })());
  }
}
@Module({ providers: [DatabaseService], exports: [DatabaseService] })
export class DatabaseModule {}
