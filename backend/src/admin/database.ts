import { validateAdminPrivileges } from './privileges.js';
import { Injectable, OnModuleDestroy, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool, type PoolClient } from 'pg';
import { databaseOptions } from '../database/connection.js';
@Injectable()
export class AdminDatabase implements OnModuleInit, OnModuleDestroy {
  private readonly connection?: Pool;
  constructor(private readonly config: ConfigService) {
    const url=config.get<string>('ADMIN_DATABASE_URL');
    if (url) {
      this.connection=new Pool({...databaseOptions(url,'ADMIN_DATABASE_URL'),max:5,statement_timeout:10000});
      this.connection.on('error',()=>console.error('Admin database connection error'));
    }
  }
  get pool(): Pool { if (!this.connection) throw new ServiceUnavailableException('Admin API unavailable'); return this.connection; }
  async onModuleInit() {
    if (!this.connection) return;
    await validateAdminPrivileges(this.connection, this.config.get<boolean>('TELEGRAM_BOT_ENABLED') === true,
      this.config.get('TELEGRAM_BOT_ENVIRONMENT') === 'test', this.config.get<boolean>('TELEGRAM_BOT_ENABLED') === true);
  }
  async transaction<T>(run: (c: PoolClient)=>Promise<T>): Promise<T> {
    const c=await this.pool.connect();
    try { await c.query('BEGIN'); const result=await run(c); await c.query('COMMIT'); return result; }
    catch(error) { await c.query('ROLLBACK'); throw error; } finally { c.release(); }
  }
  async onModuleDestroy() { await this.connection?.end(); }
}
