// Shared setup for procurement tests: disposable embedded PostgreSQL, restricted roles, catalog, supplier registry.
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { Pool } = require('pg');
const { database } = require('../helpers.cjs');
const { publicEndpoint } = require('./telegram-catalog.cjs');
const { createSupplier } = require('./procurement-supplier.cjs');

const realm = 'telegram_test_fixture';

async function procurementEnvironment(t, { name = 'shop_tns_telegram_test', synthetic = true, pilotAll = true } = {}) {
  Object.assign(process.env, { NODE_ENV: 'test', UPSTREAM_BASE_URL: 'http://127.0.0.1:1/v1', UPSTREAM_API_KEY: 'synthetic-test' });
  const db = await database({ name });
  process.env.SOURCE_PUBLIC_BASE_URLS = JSON.stringify([publicEndpoint]);
  process.env.SOURCE_INTERNAL_ENDPOINTS = '[]';
  const pools = [];
  const supplier = createSupplier({ wallets: { 'wallet-1': { availableMinor: '100000', currency: 'VND' } } });
  const supplierPort = await supplier.listen(0);
  const cleanup = async () => {
    await supplier.close();
    await Promise.all(pools.map(pool => pool.end().catch(() => undefined)));
    await db.close();
  };
  t.after(cleanup);
  const roleUrls = {};
  async function runtime(role, file) {
    const password = randomBytes(24).toString('hex');
    await db.pool.query(`CREATE ROLE ${role} LOGIN NOINHERIT PASSWORD '${password}'`);
    await db.pool.query(await readFile('deploy/' + file, 'utf8'));
    const url = new URL(db.url);
    url.username = role;
    url.password = password;
    roleUrls[role] = url.href;
    const pool = new Pool({ connectionString: url.href });
    pool.on('error', () => {});
    pools.push(pool);
    return pool;
  }
  const admin = await runtime('source_admin', 'source-admin-privileges.sql');
  const worker = await runtime('procurement_worker', 'procurement-worker-privileges.sql');
  const owner = db.pool;
  const value = async (pool, sql, args = []) => (await pool.query(sql, args)).rows[0]?.result;
  // Task 3.9: Buyer-driven purchase needs pilot membership. Tests written before 3.9 use many Buyer ids, so by
  // default every Buyer counts as allow-listed in this disposable database; pilot tests pass pilotAll: false.
  if (pilotAll) await owner.query(`CREATE OR REPLACE FUNCTION public.procurement_pilot_allowed(bot bigint, buyer bigint)
    RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT bot>0 AND buyer>0 $$`);
  const { bootstrapAdmin } = await import('../../dist/admin/auth.js');
  const actor = (await bootstrapAdmin(owner, 'procurement@example.test', 'Synthetic-procurement-password')).id;

  // Catalog: one inheriting package, 1200 s term, price 1 XTR.
  const category = await value(owner, "INSERT INTO categories(name) VALUES('Procurement') RETURNING id AS result");
  const product = await value(owner, "SELECT subscription_create_product($1,NULL,'Procurement product','Test','ACTIVE') AS result", [category]);
  const tier = await value(owner, "SELECT subscription_create_tier($1,NULL,'Tier',NULL,'{}') AS result", [product]);
  const plan = await value(owner, "SELECT subscription_create_plan($1,$2,'PROCUREMENT_PLAN','Gói chuẩn bị',1200) AS result", [product, tier]);
  const version = await value(owner, "SELECT subscription_publish_plan($1,$2,1200,1,'XTR',NULL) AS result", [plan, tier]);
  await owner.query('INSERT INTO source_provider_policies VALUES ($1,$2,$3,3600,60,$4,true)', ['catalog', realm, 'ORGANIZATION', synthetic]);
  await owner.query("INSERT INTO source_adapter_policies VALUES ('catalog',$1,'direct',1,$2,true)", [realm, publicEndpoint]);
  const { SourceCredentials } = await import('../../dist/sources/credentials.js');
  const credentials = new SourceCredentials();
  const at = seconds => new Date(Date.now() + seconds * 1000);
  // Manual or pre-purchased stock through the canonical path.
  // evidenceSeconds: lifetime of every evidence record (max evidence age 3600 s in this realm).
  async function stock(resource, type = 'MANUAL', expiry = 7200, evidenceSeconds = 3000) {
    const id = randomUUID();
    const encrypted = credentials.encrypt('stock-' + id, id);
    await owner.query('SELECT source_import_unverified($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',
      [id, 'Stock ' + resource, 'fixture', publicEndpoint, type, ['catalog-upstream'], at(expiry), 100,
        encrypted.credential, encrypted.nonce, encrypted.auth_tag, encrypted.key_version, encrypted.fingerprint]);
    await owner.query("SELECT source_associate_identity($1,'catalog',$2,'ORGANIZATION','Account',$3,'direct',1,$4)", [id, realm, resource, actor]);
    const profile = await value(owner, "SELECT source_submit_profile($1,$2,$3,'{}',NULL,NULL,$4,'{}','{}',$5) AS result",
      [id, product, [version], at(expiry), actor]);
    for (const kind of ['IDENTITY', 'INDEPENDENCE', 'PRODUCT_TIER', 'RESPONSES_PROTOCOL', 'AGENT_CAPABILITY', 'ALLOWANCE_RESET', 'SOURCE_VALIDITY', 'COMMERCIAL_AUTHORIZATION']) {
      await owner.query('SELECT source_submit_evidence($1,$2,$3,$4,$5,$6,$7,$8)', [id, profile, kind,
        synthetic ? 'SYNTHETIC_FIXTURE' : 'OWNER_REVIEW', createHash('sha256').update(kind).digest('hex'), at(-2), at(evidenceSeconds), actor]);
    }
    await owner.query("SELECT source_review_profile($1,$2,'APPROVED','REVIEWED',$3)", [id, profile, actor]);
    return id;
  }

  // Supplier registry is owner data (CLI procurement-register in production).
  const supplierId = await value(owner, "INSERT INTO procurement_suppliers(code,name,connector,environment) VALUES('fixture','Fixture supplier','fixture',$1) RETURNING id AS result", [synthetic ? 'FIXTURE' : 'LIVE']);
  const walletId = await value(owner, "INSERT INTO procurement_wallets(supplier_id,external_ref,currency,minor_scale) VALUES($1,'wallet-1','VND',0) RETURNING id AS result", [supplierId]);
  const account = await value(owner, "INSERT INTO procurement_accounts(supplier_id,wallet_id,external_ref,label) VALUES($1,$2,'acct-a','Account A') RETURNING id AS result", [supplierId, walletId]);
  const accountB = await value(owner, "INSERT INTO procurement_accounts(supplier_id,wallet_id,external_ref,label) VALUES($1,$2,'acct-b','Account B shares wallet-1') RETURNING id AS result", [supplierId, walletId]);
  const offer = await value(owner, `INSERT INTO procurement_offers(supplier_id,sku,title,currency,minor_scale,product_id,plan_version_ids,
    provider,realm,adapter,adapter_version,base_url,models) VALUES($1,'SKU-1','Fixture seat','VND',0,$2,$3,'catalog',$4,'direct',1,$5,$6)
    RETURNING id AS result`, [supplierId, product, [version], realm, publicEndpoint, ['catalog-upstream']]);
  const policyFields = (extra = {}) => ({
    environment: synthetic ? 'FIXTURE' : 'LIVE', offerIds: [offer], currency: 'VND', maxPerPurchaseMinor: '20000', maxPeriodTotalMinor: '50000',
    periodTimezone: 'Asia/Ho_Chi_Minh', maxExposureMinor: '30000', maxBuyerExposureMinor: '1000', maxUnsoldUnits: 20,
    maxConcurrency: 4, maxBatchQuantity: 20, buyerDemandEnabled: true, balanceMaxAgeSeconds: 600,
    validUntil: at(86400).toISOString(), ...extra,
  });
  const approve = (fields = {}, accountKey = account) =>
    value(admin, 'SELECT procurement_approve_policy($1,$2,$3) AS result', [actor, accountKey, policyFields(fields)]);

  const { ConnectorRegistry } = await import('../../dist/procurement/connector.js');
  const { ProcurementWorker } = await import('../../dist/procurement/worker.js');
  const connectors = (idempotentCreate = false, idempotencyWindowSeconds, baseUrl = `http://127.0.0.1:${supplierPort}`) => new ConnectorRegistry({
    PROCUREMENT_CONNECTORS: JSON.stringify({ fixture: { kind: 'fixture-http', baseUrl, idempotentCreate,
      ...(idempotencyWindowSeconds === undefined ? {} : { idempotencyWindowSeconds }) } }),
  });
  const workerOptions = (id, extra = {}) => ({ workerId: id, version: 'test', host: 'test', leaseSeconds: 5, pollMs: 50,
    callTimeoutMs: 2000, readRetries: 1, baseBackoffMs: 10, maxBackoffMs: 20, lookupLimit: 5, heartbeatMs: 10, graceMs: 500, ...extra });
  // hook(sql, params) runs before each worker query: tests use it to change state at an exact point of the
  // worker's sequence (for example between the REPLAY decision and the create gate).
  const newWorker = (id = 'w-' + randomUUID().slice(0, 8), { idempotentCreate = false, idempotencyWindowSeconds, baseUrl, hook, ...extra } = {}) =>
    new ProcurementWorker(hook ? { query: async (sql, params) => { await hook(sql, params); return worker.query(sql, params); } } : worker,
      connectors(idempotentCreate, idempotencyWindowSeconds, baseUrl), credentials, () => [publicEndpoint], workerOptions(id, extra));
  // Drain due work; ignores backoff by forcing next_attempt_at.
  async function drain(w, rounds = 20) {
    for (let i = 0; i < rounds; i++) {
      await owner.query("UPDATE procurement_jobs SET next_attempt_at=clock_timestamp() WHERE lease_owner IS NULL AND next_attempt_at>clock_timestamp()");
      if (!await w.tick()) return;
    }
  }
  const stockCount = async () => (await value(admin, 'SELECT telegram_test_stock($1,$2) AS result', [plan, [publicEndpoint]])).stockQuantity;
  return { db, owner, admin, worker, value, actor, plan, version, product, supplier, supplierPort, supplierId, walletId, account,
    accountB, offer, approve, policyFields, stock, newWorker, drain, stockCount, credentials, roleUrls, at, publicEndpoint };
}

module.exports = { procurementEnvironment, realm };
