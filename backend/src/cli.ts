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
  if (command === 'pilot-roles' || command === 'pilot-admin' || command === 'pilot-scope' || command === 'rollout-scope') {
    await prepareLocalPilot(process.env, async owner => {
      if (command === 'rollout-scope') {
        // Owner-only, insert-only revision of the controlled multi-Buyer rollout (Task 3.7). Defaults to disabled.
        const env = process.env;
        const versions = (env.TELEGRAM_ROLLOUT_PLAN_VERSION_IDS ?? '').split(',').map(v => v.trim()).filter(Boolean);
        const count = (name: string, min: number, max: number) => {
          const raw = env[name];
          if (!raw || !/^[1-9][0-9]{0,11}$/.test(raw) || Number(raw) < min || Number(raw) > max) throw new Error('Invalid ' + name);
          return Number(raw);
        };
        if (!versions.length || versions.length > 32 || versions.some(v => !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v)))
          throw new Error('Invalid TELEGRAM_ROLLOUT_PLAN_VERSION_IDS');
        const enabled = env.TELEGRAM_ROLLOUT_SCOPE_ENABLED === 'true';
        const { rows } = await owner.query(`
          INSERT INTO public.telegram_live_rollouts(bot_id,revision,plan_version_ids,max_stars,max_open_checkouts,
            max_buyer_open_checkouts,max_total_checkouts,enabled)
          SELECT p.bot_id,coalesce((SELECT max(revision) FROM public.telegram_live_rollouts r WHERE r.bot_id=p.bot_id),0)+1,
            $1::uuid[],$2,$3,$4,$5,$6
          FROM public.telegram_live_pilot p
          WHERE NOT EXISTS (SELECT 1 FROM unnest($1::uuid[]) v LEFT JOIN public.plan_versions pv ON pv.id=v
            WHERE pv.id IS NULL OR pv.currency<>'XTR' OR pv.price_amount NOT BETWEEN 1 AND $2)
          RETURNING revision`,
        [versions, count('TELEGRAM_ROLLOUT_MAX_STARS', 1, 999999999999), count('TELEGRAM_ROLLOUT_MAX_OPEN_CHECKOUTS', 1, 100),
          count('TELEGRAM_ROLLOUT_MAX_BUYER_OPEN_CHECKOUTS', 1, 5), count('TELEGRAM_ROLLOUT_MAX_TOTAL_CHECKOUTS', 1, 100000), enabled]);
        if (rows.length !== 1) throw new Error('Pilot scope or rollout Plan Versions unavailable');
        console.log(`Rollout revision ${rows[0].revision} recorded (${enabled ? 'enabled' : 'disabled'}). `
          + 'The Backend also requires TELEGRAM_ROLLOUT_ENABLED=true.');
      } else if (command === 'pilot-roles') {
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
    if (command === 'procurement-worker-role') {
      // Owner: create (if missing) the restricted procurement_worker login with a password from stdin, then apply its grants.
      if (process.stdin.isTTY) throw new Error('Supply the worker password through stdin');
      let raw='';
      for await (const chunk of process.stdin) { raw+=chunk; if (Buffer.byteLength(raw)>1026) throw new Error('Password input too large'); }
      const password = raw.replace(/\r?\n$/, '');
      if (password.length < 16) throw new Error('Worker password too short');
      const connection = await pool.connect();
      try {
        const exists = (await connection.query("SELECT 1 FROM pg_roles WHERE rolname='procurement_worker'")).rowCount;
        const escaped = (await connection.query('SELECT quote_literal($1) AS value', [password])).rows[0].value;
        await connection.query(`${exists ? 'ALTER' : 'CREATE'} ROLE procurement_worker LOGIN NOINHERIT PASSWORD ${escaped}`);
        await connection.query(await readFile(new URL('../deploy/procurement-worker-privileges.sql', import.meta.url), 'utf8'));
      } finally { connection.release(); }
      console.log('Procurement worker role configured');
      return;
    }
    if (command === 'procurement-register') {
      // Owner: register supplier, real wallets, accounts and offers from JSON on stdin. Contains no secrets.
      if (process.stdin.isTTY) throw new Error('Supply registry JSON through stdin');
      let raw='';
      for await (const chunk of process.stdin) { raw+=chunk; if (Buffer.byteLength(raw)>65536) throw new Error('Registry input too large'); }
      console.log(JSON.stringify(await registerProcurement(pool, JSON.parse(raw))));
      return;
    }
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

type Registry = {
  supplier: { code: string; name: string; connector: string; environment: string };
  wallets: { ref: string; currency: string; minorScale: number }[];
  accounts: { ref: string; wallet: string; label: string }[];
  offers: { sku: string; title: string; currency: string; minorScale: number; productId: string; planVersionIds: string[];
    provider: string; realm: string; adapter: string; adapterVersion: number; baseUrl: string; models?: string[];
    mappedModelIds?: string[]; mappedUpstreamIds?: string[]; capabilities?: string[]; usageAllowanceRef?: string | null;
    resetPolicyRef?: string | null }[];
  // B03 (R5), optional: a new immutable re-verification settings revision, and MANUAL Sources to re-verify through
  // this registry's supplier connector (FIXTURE/SANDBOX only; LIVE is refused).
  recheck?: { enabled: boolean; leadSeconds: number; leadPercent: number; minIntervalSeconds: number; retrySeconds: number;
    // R7 (R6-01): shortest pause after any recheck outcome; positive, default 60 s. 0, negative or null is refused.
    minPauseSeconds?: number | null };
  recheckSources?: { sourceId: string; reference: string }[];
};
async function registerProcurement(pool: Pool, input: Registry) {
  if (!input?.supplier || !Array.isArray(input.wallets) || !Array.isArray(input.accounts) || !Array.isArray(input.offers)) {
    throw new Error('Invalid registry');
  }
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const s = input.supplier;
    const supplier = (await c.query(`INSERT INTO public.procurement_suppliers(code,name,connector,environment) VALUES($1,$2,$3,$4)
      ON CONFLICT (code) DO UPDATE SET name=excluded.name RETURNING id,environment,connector`, [s.code, s.name, s.connector, s.environment])).rows[0];
    if (supplier.environment !== s.environment || supplier.connector !== s.connector) throw new Error('Supplier identity is immutable');
    const wallets: Record<string, string> = {};
    for (const w of input.wallets) {
      wallets[w.ref] = (await c.query(`INSERT INTO public.procurement_wallets(supplier_id,external_ref,currency,minor_scale) VALUES($1,$2,$3,$4)
        ON CONFLICT (supplier_id,external_ref) DO UPDATE SET currency=public.procurement_wallets.currency RETURNING id`,
      [supplier.id, w.ref, w.currency, w.minorScale])).rows[0].id;
    }
    const accounts: Record<string, string> = {};
    for (const a of input.accounts) {
      if (!wallets[a.wallet]) throw new Error('Account wallet must be declared in the same registry');
      accounts[a.ref] = (await c.query(`INSERT INTO public.procurement_accounts(supplier_id,wallet_id,external_ref,label) VALUES($1,$2,$3,$4)
        ON CONFLICT (supplier_id,external_ref) DO UPDATE SET label=excluded.label RETURNING id,wallet_id`,
      [supplier.id, wallets[a.wallet], a.ref, a.label])).rows[0].id;
    }
    const offers: Record<string, string> = {};
    for (const o of input.offers) {
      offers[o.sku] = (await c.query(`INSERT INTO public.procurement_offers(supplier_id,sku,title,currency,minor_scale,product_id,
        plan_version_ids,provider,realm,adapter,adapter_version,base_url,models,mapped_model_ids,mapped_upstream_ids,capabilities,
        usage_allowance_ref,reset_policy_ref) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
        ON CONFLICT (supplier_id,sku) DO UPDATE SET title=excluded.title RETURNING id`,
      [supplier.id, o.sku, o.title, o.currency, o.minorScale, o.productId, o.planVersionIds, o.provider, o.realm, o.adapter,
        o.adapterVersion, o.baseUrl, o.models ?? [], o.mappedModelIds ?? [], o.mappedUpstreamIds ?? [], o.capabilities ?? [],
        o.usageAllowanceRef ?? null, o.resetPolicyRef ?? null])).rows[0].id;
    }
    let recheckRevision: number | null = null;
    if (input.recheck !== undefined) {
      const r = input.recheck;
      recheckRevision = (await c.query('SELECT public.source_recheck_configure($1,$2,$3,$4,$5,$6) AS revision',
        [r.enabled === true, r.leadSeconds, r.leadPercent, r.minIntervalSeconds, r.retrySeconds,
          r.minPauseSeconds === undefined ? 60 : r.minPauseSeconds])).rows[0].revision;
    }
    const rechecks: string[] = [];
    for (const target of input.recheckSources ?? []) {
      rechecks.push((await c.query('SELECT public.source_recheck_enroll($1,$2,$3) AS id', [target.sourceId, s.code, target.reference])).rows[0].id);
    }
    await c.query('COMMIT');
    return { supplierId: supplier.id, wallets, accounts, offers, recheckRevision, rechecks };
  } catch (error) { await c.query('ROLLBACK'); throw error; } finally { c.release(); }
}
