import { Injectable, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';
import { validateGatewayPrivileges } from '../admin/privileges.js';
import { databaseOptions } from './connection.js';
@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  readonly pool: Pool;
  private closing?: Promise<void>;
  constructor(config: ConfigService) {
    this.pool = new Pool({ ...databaseOptions(config.getOrThrow<string>('DATABASE_URL')), statement_timeout: 10000 });
    this.pool.on('error', () => console.error('Database connection error'));
  }
  async onModuleInit() {
    try {
      await this.pool.query('SELECT 1 FROM schema_migrations LIMIT 1');
      await validateGatewayPrivileges(this.pool);
    } catch {
      await this.onModuleDestroy().catch(()=>{});
      throw new Error('Database initialization failed; check migrations and database access');
    }
  }
  async onModuleDestroy() { await (this.closing ??= this.pool.end()); }
}
@Module({ providers: [DatabaseService], exports: [DatabaseService] })
export class DatabaseModule {}
