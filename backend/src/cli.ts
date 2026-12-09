import 'reflect-metadata';
import { validateAdminPrivileges } from './admin/privileges.js';
import { bootstrapAdmin } from './admin/auth.js';
import { config as loadDotEnv } from 'dotenv';
import { environmentFile } from './environment.js';
import { Pool } from 'pg';
import { readFile } from 'node:fs/promises';
import { ConfigService } from '@nestjs/config';
import { validateConfig } from './config.js';
import { migrate } from './database/migrate.js';
import { inspectLocal, isLocalDatabase, migrateLocal, prepareLocalPilot } from './database/migrate-local.js';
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
  if (command === 'migrate-local' || command === 'inspect-local') {
    if (!argument || !isLocalDatabase(argument)) throw new Error('Unexpected database');
    if (command === 'inspect-local') console.log(JSON.stringify(await inspectLocal(process.env,argument)));
    else {
      await migrateLocal(process.env, argument);
      console.log('Local migrations applied to ' + argument);
    }
    return;
  }
  if (command === 'pilot-roles' || command === 'pilot-admin' || command === 'pilot-scope') {
    await prepareLocalPilot(process.env, async owner => {
      if (command === 'pilot-roles') {
        for (const file of ['least-privilege.sql','source-admin-privileges.sql']) {
          await owner.query(await readFile(new URL('../deploy/'+file,import.meta.url),'utf8'));
        }
        console.log('Pilot database roles configured');
      } else if (command === 'pilot-admin') {
        if (!argument || process.stdin.isTTY) throw new Error('Supply login and password through stdin');
        let password = '';
        for await (const chunk of process.stdin) {
          password += chunk;
          if (Buffer.byteLength(password)>1026) throw new Error('Password input too large');
        }
        await bootstrapAdmin(owner,argument,password.replace(/\r?\n$/,''));
        console.log('Pilot administrator configured');
      } else {
        const validated = validateConfig(process.env);
        const gateway = validated.CUSTOMER_GATEWAY_BASE_URL;
        const { TELEGRAM_PILOT_BOT_ID: bot, TELEGRAM_PILOT_BUYER_ID: buyer,
          TELEGRAM_PILOT_PLAN_VERSION_ID: version, TELEGRAM_PILOT_MAX_STARS: max,
          TELEGRAM_PILOT_TERMS_URL: terms } = process.env;
        const termsUrl = terms && URL.parse(terms);
        const positive = (input: string | undefined) => !!input && /^[1-9][0-9]{0,15}$/.test(input)
          && Number.isSafeInteger(Number(input));
        if (!positive(bot) || !positive(buyer) || !positive(max) || Number(max)>999999999999 ||
          !version || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(version) ||
          typeof gateway !== 'string' || !termsUrl || termsUrl.protocol!=='https:' ||
          termsUrl.username || termsUrl.password || termsUrl.href.length>512) throw new Error('Invalid pilot scope');
        const endpoints = new UpstreamPolicy().approvedPublicHttps();
        if (!endpoints.length || endpoints.some(endpoint => new URL(endpoint).origin === new URL(gateway).origin))
          throw new Error('Customer Gateway must be distinct from the approved upstream origins');
        const {rowCount} = await owner.query(`
          INSERT INTO public.telegram_live_pilot(bot_id,buyer_id,plan_version_id,max_stars,gateway_base_url,terms_url)
          SELECT $1,$2,p.id,$4,$5,$6 FROM public.plan_versions p
          CROSS JOIN LATERAL public.commerce_public_stock(p.plan_id,$7) stock
          WHERE p.id=$3 AND p.currency='XTR' AND p.price_amount BETWEEN 1 AND $4
            AND stock->>'planVersionId'=p.id::text AND (stock->>'stockQuantity')::bigint>0
        `,[bot,buyer,version,max,gateway,termsUrl.href,endpoints]);
        if (rowCount!==1) throw new Error('Published Pilot Plan Version or eligible stock unavailable');
        console.log('Immutable single-purchase scope configured. Checkout activation is separate.');
      }
    });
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
