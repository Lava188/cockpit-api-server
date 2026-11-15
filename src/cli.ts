import 'reflect-metadata';
import 'dotenv/config';
import { Pool } from 'pg';
import { ConfigService } from '@nestjs/config';
import { validateConfig } from './config.js';
import { migrate } from './database/migrate.js';
import { ClientsRepository } from './clients/clients.module.js';
import { ApiKeysRepository } from './api-keys/api-keys.module.js';
import { DatabaseService } from './database/database.module.js';
import { migrationOptions } from './database/connection.js';
async function main() {
  const config = new ConfigService(validateConfig(process.env));
  const [command, argument, expiration] = process.argv.slice(2);
  // Provisioning and revocation are administrative operations as well as DDL.
  // Never fall back to Neon runtime credentials for these commands.
  const pool = new Pool(migrationOptions(process.env));
  try {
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
