import 'reflect-metadata';
import { validateAdminPrivileges } from './admin/privileges.js';
import { bootstrapAdmin } from './admin/auth.js';
import { config as loadDotEnv } from 'dotenv';
import { environmentFile } from './environment.js';
import { Pool } from 'pg';
import { ConfigService } from '@nestjs/config';
import { validateConfig } from './config.js';
import { migrate } from './database/migrate.js';
import { migrateLocal } from './database/migrate-local.js';
import { ClientsRepository } from './clients/clients.module.js';
import { ApiKeysRepository } from './api-keys/api-keys.module.js';
import { DatabaseService } from './database/database.module.js';
import { SourceAdminService } from './sources/sources.module.js';
import { UpstreamPolicy } from './sources/upstream-policy.js';
import { databaseOptions } from './database/connection.js';
import { migrationOptions } from './database/connection.js';
class CommandUnavailable extends Error {}
async function main() {
  const [command, argument, expiration] = process.argv.slice(2);
  if (command === 'migrate-local') {
    if (argument !== 'shop_tns_staging' && argument !== 'shop_tns_telegram_test') throw new Error('Unexpected database');
    await migrateLocal(process.env, argument);
    console.log('Local migrations applied to ' + argument);
    return;
  }
  loadDotEnv({ path: environmentFile(), quiet: true });
  if (command==='billing-recover') throw new Error('Command unavailable');
  if (['source-import','source-assign','source-replace','source-end'].includes(command)) throw new CommandUnavailable();
  const config = new ConfigService(validateConfig(process.env));
  // Provisioning and revocation are administrative operations as well as DDL.
  // Never fall back to Neon runtime credentials for these commands.
  const administrativeUrl = process.env.SOURCE_ADMIN_DATABASE_URL;
  if (command?.startsWith('source-') && !administrativeUrl) throw new Error('Configure source administrative database');
  const pool = new Pool(command?.startsWith('source-') ? databaseOptions(administrativeUrl!, 'SOURCE_ADMIN_DATABASE_URL') : migrationOptions(process.env));
  try {
    if (command?.startsWith('source-')) {
      await validateAdminPrivileges(pool);
      const admin = new SourceAdminService(pool, new UpstreamPolicy());
      const args = process.argv.slice(3);
      let result: unknown;
      switch (command) {
        case 'source-list': result = await admin.list(); break;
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
      const result = await pool.query('UPDATE api_keys SET active=false,revoked_at=COALESCE(revoked_at,now()) WHERE id=$1', [argument]);
      console.log(`Revoked ${result.rowCount} key(s)`); return;
    }
    throw new Error('Unsupported command');
  } finally { await pool.end(); }
}
main().catch(error => { console.error(error instanceof CommandUnavailable ? 'Command unavailable' : 'Command failed; check arguments, configuration and database.'); process.exitCode = 1; });
