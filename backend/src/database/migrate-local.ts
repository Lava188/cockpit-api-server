import { Pool } from 'pg';
import { databaseOptions } from './connection.js';
import { migrate } from './migrate.js';

const roles = {
  DATABASE_URL: 'gateway_runtime',
  ADMIN_DATABASE_URL: 'source_admin',
  DATABASE_DIRECT_URL: 'shop_tns_owner',
} as const;
type Variable = keyof typeof roles;
type LocalDatabase = 'shop_tns_staging' | 'shop_tns_telegram_test';

export function localMigrationOptions(env: NodeJS.ProcessEnv, key: Variable, database: LocalDatabase) {
  const raw = env[key];
  if (!raw) throw new Error('Missing local database configuration');
  const url = new URL(raw);
  if (url.hostname !== '127.0.0.1' || (url.port || '5432') !== '5432'
    || url.pathname !== '/' + database || decodeURIComponent(url.username) !== roles[key]
    || url.search || url.hash) throw new Error('Unexpected local database URL');
  return { ...databaseOptions(raw,key), max: 1, connectionTimeoutMillis: 5000, statement_timeout: 5000 };
}

export async function migrateLocal(env: NodeJS.ProcessEnv, database: LocalDatabase) {
  if (!['shop_tns_staging','shop_tns_telegram_test'].includes(database)) throw new Error('Unknown local database');
  const keys = Object.keys(roles) as Variable[];
  // Validate every URL before creating a connection. This command never loads an env file.
  const options = keys.map(key => localMigrationOptions(env,key,database));
  const pools = options.map(option => new Pool(option));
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
    if (database === 'shop_tns_staging') {
      const { rows: [checkpoint] } = await owner.query('SELECT version FROM public.schema_migrations ORDER BY version DESC LIMIT 1');
      if (!['041_telegram_customer_identity.sql','042_telegram_stars_checkout.sql',
        '043_telegram_fulfillment.sql','044_telegram_self_service.sql','045_telegram_package_source_status.sql'].includes(checkpoint?.version)) {
        throw new Error('Unexpected staging migration checkpoint');
      }
    }
    await migrate(owner);
  } finally {
    await Promise.all(pools.map(pool => pool.end()));
  }
}
