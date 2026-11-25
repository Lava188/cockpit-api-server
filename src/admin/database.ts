import { validateAdminPrivileges } from './privileges.js';
import { Injectable, OnModuleDestroy, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool, type PoolClient } from 'pg';
import { databaseOptions } from '../database/connection.js';
@Injectable()
export class AdminDatabase implements OnModuleInit, OnModuleDestroy {
  private readonly connection?: Pool;
  constructor(config: ConfigService) {
    const url=config.get<string>('ADMIN_DATABASE_URL');
    if (url) {
      this.connection=new Pool({...databaseOptions(url,'ADMIN_DATABASE_URL'),max:5,statement_timeout:10000});
      this.connection.on('error',()=>console.error('Admin database connection error'));
    }
  }
  get pool(): Pool { if (!this.connection) throw new ServiceUnavailableException('Admin API unavailable'); return this.connection; }
  async onModuleInit() {
    if (!this.connection) return;
    // Refuse owner/elevated connections even when a misconfigured URL is supplied.
    const result=await this.connection.query(`SELECT r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls
      OR EXISTS(SELECT 1 FROM pg_auth_members WHERE member=r.oid)
      OR EXISTS(SELECT 1 FROM pg_class WHERE relowner=r.oid)
      OR EXISTS(SELECT 1 FROM pg_namespace WHERE nspowner=r.oid)
      OR EXISTS(SELECT 1 FROM pg_database WHERE datdba=r.oid)
      OR EXISTS(SELECT 1 FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname<>'information_schema' AND has_schema_privilege(current_user,oid,'CREATE'))
      OR has_database_privilege(current_user,current_database(),'CREATE')
      OR has_database_privilege(current_user,current_database(),'TEMP')
      OR has_table_privilege(current_user,'public.admin_audit_logs','UPDATE,DELETE,TRUNCATE')
      OR has_any_column_privilege(current_user,'public.admin_audit_logs','UPDATE')
      OR has_table_privilege(current_user,'public.admin_users','INSERT,UPDATE,DELETE,TRUNCATE')
      OR has_any_column_privilege(current_user,'public.admin_users','INSERT,UPDATE')
      AS unsafe FROM pg_roles r WHERE rolname=current_user`);
    if (result.rows[0]?.unsafe !== false) throw new Error('Admin database role must be restricted; apply explicit grants');
    await validateAdminPrivileges(this.connection);
  }
  async transaction<T>(run: (c: PoolClient)=>Promise<T>): Promise<T> {
    const c=await this.pool.connect();
    try { await c.query('BEGIN'); const result=await run(c); await c.query('COMMIT'); return result; }
    catch(error) { await c.query('ROLLBACK'); throw error; } finally { c.release(); }
  }
  async onModuleDestroy() { await this.connection?.end(); }
}
