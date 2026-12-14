import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { Pool } from 'pg';
import { databaseOptions } from './connection.js';
import { migrate } from './migrate.js';

const roles = {
  DATABASE_URL: 'gateway_runtime',
  ADMIN_DATABASE_URL: 'source_admin',
  DATABASE_DIRECT_URL: 'shop_tns_owner',
} as const;
type Variable = keyof typeof roles;
const databases = ['shop_tns_staging','shop_tns_telegram_test','shop_tns_telegram_pilot'] as const;
type LocalDatabase = typeof databases[number];
export const isLocalDatabase = (database: string): database is LocalDatabase =>
  databases.some(candidate => candidate === database);

export function localMigrationOptions(env: NodeJS.ProcessEnv, key: Variable, database: LocalDatabase) {
  const raw = env[key];
  if (!raw) throw new Error('Missing local database configuration');
  const url = new URL(raw);
  if (url.hostname !== '127.0.0.1' || (url.port || '5432') !== '5432'
    || url.pathname !== '/' + database || decodeURIComponent(url.username) !== roles[key]
    || url.search || url.hash) throw new Error('Unexpected local database URL');
  return { ...databaseOptions(raw,key), max: 1, connectionTimeoutMillis: 5000, statement_timeout: 5000 };
}

async function localTarget(env: NodeJS.ProcessEnv, database: LocalDatabase,
  work: (owner: Pool, report: { database: string; port: number; roles: string[]; checkpoint: string | null }) => Promise<unknown>) {
  if (!isLocalDatabase(database)) throw new Error('Unknown local database');
  const keys = Object.keys(roles) as Variable[];
  const pools = keys.map(key => localMigrationOptions(env,key,database)).map(options => new Pool(options));
  try {
    for (const [i, key] of keys.entries()) {
      const { rows: [server] } = await pools[i].query(`
        SELECT current_database() AS database, current_user AS role, session_user AS session_role,
          inet_server_port() AS port, pg_get_userbyid(datdba) AS owner
        FROM pg_database WHERE datname=current_database()
      `);
      if (server?.database !== database || server.role !== roles[key] || server.session_role !== roles[key]
        || server.owner !== roles.DATABASE_DIRECT_URL || server.port !== 5432) {
        throw new Error('Unexpected local database server identity');
      }
    }
    const owner = pools[keys.indexOf('DATABASE_DIRECT_URL')];
    const { rows: [schema] } = await owner.query("SELECT to_regclass('public.schema_migrations') AS history");
    const applied = schema.history
      ? (await owner.query<{version: string; checksum: string}>('SELECT version,checksum FROM public.schema_migrations ORDER BY version')).rows
      : [];
    const directory = new URL('../../migrations/', import.meta.url);
    const files = (await readdir(directory)).filter(file => /^\d+_[a-z0-9_]+\.sql$/.test(file)).sort();
    for (const [index, record] of applied.entries()) {
      if (record.version !== files[index] ||
        record.checksum !== createHash('sha256').update(await readFile(new URL(record.version,directory))).digest('hex')) {
        throw new Error('Local migration history or checksum mismatch');
      }
    }
    const checkpoint = applied.at(-1)?.version ?? null;
    if (database === 'shop_tns_staging' && (!checkpoint || Number(checkpoint.slice(0,3))<41)) {
      throw new Error('Unexpected staging migration checkpoint');
    }
    return await work(owner,{ database, port: 5432, roles: Object.values(roles), checkpoint });
  } finally {
    await Promise.all(pools.map(pool => pool.end()));
  }
}

export function inspectLocal(env: NodeJS.ProcessEnv, database: LocalDatabase) {
  return localTarget(env,database,async (_owner,report) => ({ ...report, host: '127.0.0.1' }));
}

export function migrateLocal(env: NodeJS.ProcessEnv, database: LocalDatabase) {
  return localTarget(env,database,async owner => { await migrate(owner); });
}

export function prepareLocalPilot(env: NodeJS.ProcessEnv,
  work: (owner: Pool) => Promise<unknown>) {
  return localTarget(env,'shop_tns_telegram_pilot',async (owner,report) => {
    // Task 3.7 adds 048 (procurement, controlled rollout); the pilot stays valid at 047 or 048.
    if (!['047_telegram_settlement_safety.sql','048_procurement_core.sql'].includes(String(report.checkpoint)))
      throw new Error('Pilot migration 047 or 048 required');
    return work(owner);
  });
}
