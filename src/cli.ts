import 'reflect-metadata';
import { bootstrapAdmin } from './admin/auth.js';
import 'dotenv/config';
import { Pool } from 'pg';
import { ConfigService } from '@nestjs/config';
import { validateConfig } from './config.js';
import { migrate } from './database/migrate.js';
import { ClientsRepository } from './clients/clients.module.js';
import { ApiKeysRepository } from './api-keys/api-keys.module.js';
import { DatabaseService } from './database/database.module.js';
import { SourceAdminService } from './sources/sources.module.js';
import { SourceCredentials } from './sources/credentials.js';
import { UpstreamPolicy } from './sources/upstream-policy.js';
import { databaseOptions } from './database/connection.js';
import { migrationOptions } from './database/connection.js';
async function main() {
  const config = new ConfigService(validateConfig(process.env));
  const [command, argument, expiration] = process.argv.slice(2);
  // Provisioning and revocation are administrative operations as well as DDL.
  // Never fall back to Neon runtime credentials for these commands.
  const administrativeUrl = process.env.SOURCE_ADMIN_DATABASE_URL;
  if (command?.startsWith('source-') && !administrativeUrl) throw new Error('Configure source administrative database');
  const pool = new Pool(command==='billing-recover' ? {...databaseOptions(config.getOrThrow<string>('DATABASE_URL')),statement_timeout:10000,lock_timeout:1000} : command?.startsWith('source-') ? databaseOptions(administrativeUrl!, 'SOURCE_ADMIN_DATABASE_URL') : migrationOptions(process.env));
  try {
    if(command==='billing-recover') {
      const {validateGatewayPrivileges}=await import('./admin/privileges.js');
      await validateGatewayPrivileges(pool);
      const batch=Number(argument ?? 25);
      if(!Number.isInteger(batch) || batch<1 || batch>100) throw new Error('Invalid batch');
      console.log(JSON.stringify((await pool.query('SELECT public.billing_recover($1) AS recovered',[batch])).rows[0]));return;
    }
    if (command?.startsWith('source-')) {
      const admin = new SourceAdminService(pool, new SourceCredentials(), new UpstreamPolicy());
      const args = process.argv.slice(3);
      let result: unknown;
      switch (command) {
        case 'source-import': {
          if (process.stdin.isTTY) throw new Error('Supply credential through stdin');
          let raw = '';
          for await (const chunk of process.stdin) {
            raw += chunk;
            if (raw.length > 8194) throw new Error('Credential input too large');
          }
          result = await admin.importSource(JSON.parse(args[0]), raw.replace(/\r?\n$/, ''));
          break;
        }
        case 'source-list': result = await admin.list(); break;
        case 'source-assign': result = await admin.assign(args[0],args[1],Number(args[2] ?? 100)); break;
        case 'source-end': result = await admin.end(args[0]); break;
        case 'source-replace': result = await admin.replace(args[0],args[1],Number(args[2] ?? 100)); break;
        case 'source-disable': result = await admin.disable(args[0]); break;
        case 'source-assignments': result = await admin.assignments(args[0]); break;
        default: throw new Error('Unsupported command');
      }
      console.log(JSON.stringify(result)); return;
    }
    if (command === 'admin-bootstrap') {
      if (process.argv.length !== 4 || process.stdin.isTTY) throw new Error('Supply login as argument and password through stdin');
      let raw='';
      for await (const chunk of process.stdin) { raw+=chunk; if (Buffer.byteLength(raw)>1026) throw new Error('Password input too large'); }
      console.log(JSON.stringify(await bootstrapAdmin(pool,argument,raw.replace(/\r?\n$/, ''))));
      return;
    }
    if (command === 'migrate') { await migrate(pool); console.log('Migrations applied'); return; }
    if (command === 'bootstrap') {
      if (!argument) throw new Error('Client name required');
      const expires = expiration ? new Date(expiration) : null;
      if (expires && (!Number.isFinite(expires.getTime()) || expires.getTime() <= Date.now())) throw new Error('Expiration must be in the future');
      const connection = await pool.connect();
      try {
        await connection.query('BEGIN');
        const clientId = await new ClientsRepository().create(connection, argument);
        const keys = new ApiKeysRepository({ pool } as DatabaseService, config);
        const key = await keys.create(connection, clientId, expires);
        await connection.query('COMMIT');
        console.log(JSON.stringify({ clientId, apiKeyId: key.id, apiKey: key.raw }));
      } catch (error) { await connection.query('ROLLBACK'); throw error; } finally { connection.release(); }
      return;
    }
    if (command === 'revoke' && argument && /^[0-9a-f-]{36}$/i.test(argument)) {
      const result = await pool.query('UPDATE api_keys SET active=false,revoked_at=now() WHERE id=$1', [argument]);
      console.log(`Revoked ${result.rowCount} key(s)`); return;
    }
    throw new Error('Unsupported command');
  } finally { await pool.end(); }
}
main().catch(() => { console.error('Command failed; check arguments, configuration and database.'); process.exitCode = 1; });
