const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { createServer } = require('node:net');
const { join } = require('node:path');
const { Pool } = require('pg');
const { database } = require('../test/helpers.cjs');
const { acceptanceCatalog, publicEndpoint } = require('../test/fixtures/telegram-catalog.cjs');

const target = 'shop_tns_telegram_test';
const login = 'telegram-acceptance@example.test';
const host = '127.0.0.1';
const port = 3000;
const secret = () => randomBytes(32).toString('hex');

async function assertListenerAvailable() {
  const probe = createServer();
  await new Promise((resolve,reject) => {
    probe.once('error',reject);
    probe.listen(port,host,resolve);
  });
  await new Promise((resolve,reject) => probe.close(error => error ? reject(error) : resolve()));
}

function configureRuntime() {
  // The launcher is a dedicated process. Retain Windows process fundamentals
  // and discard ambient staging, libpq and application settings.
  const platformEnvironment = new Set(['path','pathext','systemroot','windir','comspec','temp','tmp',
    'userprofile','localappdata','appdata','programdata','systemdrive','os','processor_architecture']);
  for (const name of Object.keys(process.env)) {
    if (!platformEnvironment.has(name.toLowerCase())) delete process.env[name];
  }
  Object.assign(process.env, {
    HOST: host, PORT: String(port), GATEWAY_EXECUTION_MODE: 'off',
    API_KEY_HASH_SECRET: secret(),
    SOURCE_ENCRYPTION_KEYS: JSON.stringify({ acceptance: secret() }),
    SOURCE_ENCRYPTION_VERSION: 'acceptance', SOURCE_FINGERPRINT_KEY: secret(),
    SOURCE_PUBLIC_BASE_URLS: JSON.stringify([publicEndpoint]),
    CUSTOMER_GATEWAY_BASE_URL: 'http://127.0.0.1:3000/v1',
    TELEGRAM_BOT_ENVIRONMENT: 'test',
  });
}

async function provision(db, password) {
  const ownerUrl = new URL(db.url);
  const { rows: [server] } = await db.pool.query(`
    SELECT current_database() AS database, current_user AS role, session_user AS session_role,
      host(inet_server_addr()) AS address, inet_server_port() AS port, pg_get_userbyid(datdba) AS owner,
      to_regclass('public.schema_migrations') IS NULL AS fresh
    FROM pg_database WHERE datname=current_database()
  `);
  if (ownerUrl.hostname !== host || ownerUrl.pathname !== '/' + target || ownerUrl.username !== 'gateway_test'
    || server?.database !== target || server.role !== 'gateway_test' || server.session_role !== server.role
    || server.owner !== server.role || server.address !== host || server.port !== Number(ownerUrl.port) || !server.fresh) {
    throw new Error('Unexpected disposable PostgreSQL identity');
  }

  const { migrate } = await import('../dist/database/migrate.js');
  await migrate(db.pool);
  // Only this disposable 20-minute demo uses short reminder thresholds.
  await db.pool.query('INSERT INTO public.telegram_reminder_policy VALUES(1200,600,120)');
  const runtimeUrls = {};
  for (const [role, script] of [['gateway_runtime','least-privilege.sql'],['source_admin','source-admin-privileges.sql']]) {
    const rolePassword = secret();
    // The role names are constants and this value is locally generated hex.
    await db.pool.query(`CREATE ROLE ${role} LOGIN NOINHERIT PASSWORD '${rolePassword}'`);
    await db.pool.query(await readFile(join(__dirname,'../deploy',script),'utf8'));
    const restricted = new URL(ownerUrl);
    restricted.username = role;
    restricted.password = rolePassword;
    runtimeUrls[role] = restricted.href;
  }
  const { bootstrapAdmin } = await import('../dist/admin/auth.js');
  const actor = await bootstrapAdmin(db.pool,login,password);
  const { plan, version } = await acceptanceCatalog(db.pool,actor.id);
  const { validateAdminPrivileges, validateGatewayPrivileges } = await import('../dist/admin/privileges.js');
  const admin = new Pool({ connectionString:runtimeUrls.source_admin });
  const gateway = new Pool({ connectionString:runtimeUrls.gateway_runtime });
  try {
    await Promise.all([validateAdminPrivileges(admin,true,true,true),validateGatewayPrivileges(gateway)]);
    const {rows:[{stock, commercial}]} = await admin.query(
      'SELECT public.telegram_test_stock($1,$2) AS stock,public.commerce_public_stock($1,$2) AS commercial',[plan,[publicEndpoint]]);
    assert.equal(stock.planVersionId,version);
    assert.equal(stock.stockQuantity,1);
    assert.equal(commercial.stockQuantity,0);
  } finally {
    await Promise.all([admin.end(),gateway.end()]);
  }
  process.env.ADMIN_DATABASE_URL = runtimeUrls.source_admin;
  process.env.DATABASE_URL = runtimeUrls.gateway_runtime;
}

async function verify(app, password) {
  const origin = await app.getUrl();
  assert.equal((await fetch(origin+'/health')).status,200);
  assert.equal((await fetch(origin+'/ready')).status,503);
  const response = await fetch(origin+'/admin/auth/login',{
    method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({login,password}),
  });
  assert.equal(response.status,201);
  const {token} = await response.json();
  const checkouts = await fetch(origin+'/admin/telegram-commerce/checkouts',{headers:{authorization:'Bearer '+token}});
  assert.equal(checkouts.status,200);
  assert.deepEqual((await checkouts.json()).data,[]);
  const notifications = await fetch(origin+'/admin/telegram-commerce/notifications',{headers:{authorization:'Bearer '+token}});
  assert.equal(notifications.status,200);
  assert.deepEqual((await notifications.json()).data,[]);
  console.log('Isolated PostgreSQL migrations, ACLs, Admin login, XTR package, stock and Gateway Off verified. Telegram was disabled.');
}

async function main() {
  const mode = process.argv[2];
  if (mode && mode !== '--verify' || process.argv.length > 3) throw new Error('Unexpected launcher arguments');
  const verifyOnly = mode === '--verify';
  const password = verifyOnly ? secret() : process.env.SHOP_TNS_TEST_ADMIN_PASSWORD;
  const token = verifyOnly ? undefined : process.env.SHOP_TNS_TEST_BOT_TOKEN;
  configureRuntime();
  if (!password || password.length<12 || Buffer.byteLength(password)>1024) {
    console.error('Supply a test Admin password of at least 12 characters.');
    process.exitCode=1;
    return;
  }
  if (!verifyOnly && !/^\d+:[A-Za-z0-9_-]{30,}$/.test(token ?? '')) {
    console.error('Supply the BotFather token for a separate Telegram test bot.');
    process.exitCode=1;
    return;
  }
  if (!verifyOnly) {
    await assertListenerAvailable().catch(() => { throw new Error('Port 3000 is in use'); });
  }
  const shutdown = new AbortController();
  const stop = () => shutdown.abort();
  process.once('SIGINT',stop);
  process.once('SIGTERM',stop);
  let db, app;
  try {
    db = await database({ name:target,migrateSchema:false,isolatedEnvironment:true });
    await provision(db,password);
    if (shutdown.signal.aborted) return;
    Object.assign(process.env, {
      TELEGRAM_BOT_ENABLED: !verifyOnly ? 'true' : 'false',
      TELEGRAM_TEST_PAYMENTS_ENABLED: !verifyOnly ? 'true' : 'false',
      TELEGRAM_BOT_SUPPORT_CONTACT: 'Shop TNS test support (Owner)',
      ...(token ? { TELEGRAM_BOT_TOKEN: token } : {}),
    });
    const { createApp } = await import('../dist/application.js');
    app = await createApp({ shutdownHooks:false });
    await app.listen(verifyOnly ? 0 : port,host);
    if (verifyOnly) return await verify(app,password);
    console.log('Admin login: ' + login);
    console.log('Telegram acceptance Backend: http://127.0.0.1:3000 (Gateway Off). Wait for Telegram long polling started.');
    console.log('Use Gói thử Stars (1 XTR, 20 minutes). Finish Admin verification before pressing Ctrl+C to discard this test session.');
    await new Promise(resolve => {
      if (shutdown.signal.aborted) resolve();
      else shutdown.signal.addEventListener('abort',resolve,{ once:true });
    });
  } finally {
    try { await app?.close(); } finally {
      await db?.close();
      process.removeListener('SIGINT',stop);
      process.removeListener('SIGTERM',stop);
    }
  }
}

main().catch(error => {
  const safe = ['Port 3000 is in use','Unexpected disposable PostgreSQL identity','Unexpected launcher arguments'];
  console.error(safe.includes(error.message) ? error.message
    : 'Telegram acceptance launcher failed. Check the local Backend build and disposable PostgreSQL prerequisites.');
  process.exitCode=1;
});
