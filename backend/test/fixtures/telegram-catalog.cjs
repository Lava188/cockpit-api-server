const { createHash,randomUUID } = require('node:crypto');

const publicEndpoint = 'https://catalog-source.example.test/v1';

async function sourceFixture(pool, actor, productId, model, synthetic = false) {
  const value = async (sql, args) => (await pool.query(sql, args)).rows[0].result;
  const realm = synthetic ? 'telegram_test_fixture' : 'reviewed';
  await pool.query("INSERT INTO source_provider_policies VALUES ('catalog',$1,'ORGANIZATION',3600,60,$2,true)", [realm,synthetic]);
  await pool.query("INSERT INTO source_adapter_policies VALUES ('catalog',$1,'direct',1,$2,true)", [realm,publicEndpoint]);
  const { SourceCredentials } = await import('../../dist/sources/credentials.js');
  const credentials = new SourceCredentials();
  const time = seconds => new Date(Date.now() + seconds * 1000);
  return async function source(resource, versions, expiry, { type = 'MANUAL', inherit = false, name = 'Private Source ' + resource } = {}) {
    const id = randomUUID();
    const encrypted = credentials.encrypt('synthetic-catalog-' + id, id);
    await pool.query('SELECT source_import_unverified($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',
      [id, name, 'fixture', publicEndpoint, type, ['catalog-upstream'], time(expiry),
        100, encrypted.credential, encrypted.nonce, encrypted.auth_tag, encrypted.key_version, encrypted.fingerprint]);
    await pool.query("SELECT source_associate_identity($1,'catalog',$2,'ORGANIZATION','Account',$3,'direct',1,$4)",
      [id, realm, resource, actor]);
    if (!versions.length) return id;
    const profile = await value(`SELECT source_submit_profile($1,$2,$3,'{}',NULL,NULL,$4,$5,$6,$7) AS result`,
      [id, productId, versions, time(120000), inherit ? [] : [model], inherit ? [] : ['catalog-upstream'], actor]);
    for (const kind of ['IDENTITY', 'INDEPENDENCE', 'PRODUCT_TIER', inherit ? 'RESPONSES_PROTOCOL' : 'MODEL_MAPPINGS', 'AGENT_CAPABILITY',
      'ALLOWANCE_RESET', 'SOURCE_VALIDITY', 'COMMERCIAL_AUTHORIZATION']) {
      await pool.query('SELECT source_submit_evidence($1,$2,$3,$4,$5,$6,$7,$8)',
        [id, profile, kind, synthetic ? 'SYNTHETIC_FIXTURE' : 'OWNER_REVIEW',
          createHash('sha256').update(kind).digest('hex'), time(-2), time(1800), actor]);
    }
    await pool.query("SELECT source_review_profile($1,$2,'APPROVED','REVIEWED',$3)", [id, profile, actor]);
    return id;
  };
}

async function catalogFixture(pool, actor, synthetic = false) {
  const value = async (sql, args = []) => (await pool.query(sql, args)).rows[0].result;
  const category = name => value('INSERT INTO categories(name) VALUES($1) RETURNING id AS result', [name]);
  const product = (parent, name) => value(
    "SELECT subscription_create_product($1,NULL,$2,'Mô tả gói thử','ACTIVE') AS result", [parent, name]);
  const tier = (parent, name) => value("SELECT subscription_create_tier($1,NULL,$2,NULL,'{}') AS result", [parent, name]);
  let planNumber = 0;
  async function plan(parent, serviceTier, name, seconds, price, models = null) {
    const id = await value('SELECT subscription_create_plan($1,$2,$3,$4,$5) AS result',
      [parent, serviceTier, 'SHOP_TEST_' + ++planNumber, name, seconds]);
    const publish = amount => value("SELECT subscription_publish_plan($1,$2,$3,$4,'XTR',$5) AS result",
      [id, serviceTier, seconds, amount, models]);
    return { id, version: price === null ? undefined : await publish(price), publish };
  }
  const categoryId = await category('Danh mục A');
  const productId = await product(categoryId, 'Sản phẩm A');
  const tierId = await tier(productId, 'Dịch vụ A');
  const model = await value("INSERT INTO product_models(product_id,public_model_id,protocol) VALUES($1,'catalog-model','OPENAI_RESPONSES') RETURNING id AS result", [productId]);
  const eligible = await plan(productId, tierId, 'Gói chính', 86461, '9007199254740993', [model]);
  const noStock = await plan(productId, tierId, 'Gói hết nguồn', 900, 42);
  const otherTier = await tier(productId, 'Dịch vụ B');
  const retired = await plan(productId, otherTier, 'Gói nghỉ', 900, 45);
  const allocatable = await plan(productId, otherTier, 'Gói cấp riêng', 900, 46, [model]);
  const inherited = await plan(productId, otherTier, 'Gói theo nguồn', 1200, 49);
  const otherProduct = await product(categoryId, 'Sản phẩm B');
  const otherProductTier = await tier(otherProduct, 'Dịch vụ riêng');
  await plan(otherProduct, otherProductTier, 'Gói còn công bố', 1800, 50);
  const disabledProduct = await product(categoryId, 'Sản phẩm ẩn');
  await plan(disabledProduct, await tier(disabledProduct, 'Dịch vụ ẩn'), 'Gói ẩn', 900, 43);
  await pool.query("UPDATE products SET status='DISABLED' WHERE id=$1", [disabledProduct]);
  const disabledTier = await tier(productId, 'Dịch vụ ẩn');
  await plan(productId, disabledTier, 'Gói ẩn', 900, 44);
  await pool.query("UPDATE service_tiers SET status='DISABLED' WHERE id=$1", [disabledTier]);
  const disabledPlan = await plan(productId, tierId, 'Gói vô hiệu hóa', 900, 43);
  await pool.query("UPDATE plans SET status='RETIRED' WHERE id=$1", [disabledPlan.id]);
  await plan(productId, tierId, 'Gói miễn phí không bán', 900, 0);
  const draft = await plan(productId, tierId, 'Gói nháp', 901, null);
  await pool.query(`INSERT INTO plan_versions(plan_id,product_id,service_tier_id,version,duration_seconds,
    price_amount,currency,publication_status,commercial_kind,tier_snapshot,model_access_policy)
    SELECT $1,$2,$3,1,901,41,'XTR','DRAFT','SUBSCRIPTION',tier_snapshot,'INHERIT_SOURCE' FROM plan_versions WHERE id=$4`,
  [draft.id, productId, tierId, noStock.version]);
  const legacy = await value("INSERT INTO plans(product_id,code,name) VALUES($1,'LEGACY','Gói Credit') RETURNING id AS result", [productId]);
  const legacyVersion = await value(`INSERT INTO plan_versions(plan_id,product_id,version,credit_units,duration_seconds,
    price_amount,currency,publication_status) VALUES($1,$2,1,100,900,45,'XTR','DRAFT') RETURNING id AS result`, [legacy, productId]);
  const tariff = await value(`INSERT INTO model_tariffs(product_model_id,version,input_rate_units,output_rate_units)
    VALUES($1,1,1,1) RETURNING id AS result`, [model]);
  await pool.query('INSERT INTO plan_version_models(plan_version_id,product_id,product_model_id,tariff_id) VALUES($1,$2,$3,$4)',
    [legacyVersion, productId, model, tariff]);
  await pool.query("UPDATE plan_versions SET publication_status='PUBLISHED',published_at=now() WHERE id=$1", [legacyVersion]);
  const disabledCategory = await category('Danh mục ẩn');
  const disabledCategoryProduct = await product(disabledCategory, 'Sản phẩm ẩn');
  await plan(disabledCategoryProduct, await tier(disabledCategoryProduct, 'Dịch vụ ẩn'), 'Gói ẩn', 900, 40);
  await pool.query("UPDATE categories SET status='DISABLED' WHERE id=$1", [disabledCategory]);
  await category('Danh mục rỗng');
  for (const letter of 'BCDEFG') {
    const next = await product(await category('Danh mục ' + letter), 'Sản phẩm ' + letter);
    await plan(next, await tier(next, 'Dịch vụ'), 'Gói', 3600, 52);
  }

  const source = await sourceFixture(pool, actor, productId, model, synthetic);
  const manual = await source('shared', [eligible.version], 120000);
  const alias = await source('shared', [eligible.version], 120000, { type: 'EXTERNAL_PURCHASED' });
  const short = await source('short', [eligible.version], 86560);
  await source('unreviewed', [], 120000);
  const allocatedSource = await source('allocatable', [allocatable.version], 120000);
  const inheritedSource = await source('inherited', [inherited.version], 120000, { inherit: true });
  return { categoryId, productId, tierId, otherTier, disabledCategory, eligible, retired, allocatable,
    inherited, manual, alias, short, allocatedSource, inheritedSource };
}

async function acceptanceCatalog(pool, actor, allowanceCount = 1, includeShortPlan = false) {
  const value = async (sql, args = []) => (await pool.query(sql, args)).rows[0].result;
  const category = await value("INSERT INTO categories(name) VALUES('Thử nghiệm Telegram Stars') RETURNING id AS result");
  const product = await value("SELECT subscription_create_product($1,NULL,'Shop TNS Test','Chỉ dùng để kiểm tra thanh toán thử.','ACTIVE') AS result",
    [category]);
  const tier = await value("SELECT subscription_create_tier($1,NULL,'Dịch vụ thử nghiệm',NULL,'{}') AS result", [product]);
  const plan = await value("SELECT subscription_create_plan($1,$2,'TELEGRAM_ACCEPTANCE','Gói thử Stars',1200) AS result",
    [product,tier]);
  const version = await value("SELECT subscription_publish_plan($1,$2,1200,1,'XTR',NULL) AS result", [plan,tier]);
  let shortVersion;
  if (includeShortPlan) {
    const shortPlan = await value("SELECT subscription_create_plan($1,$2,'TELEGRAM_SHORT','Gói hết hạn nhanh',4) AS result", [product,tier]);
    shortVersion = await value("SELECT subscription_publish_plan($1,$2,4,1,'XTR',NULL) AS result", [shortPlan,tier]);
  }
  const source = await sourceFixture(pool,actor,product,undefined,true);
  for (let index = 0; index < allowanceCount; index++) {
    await source('telegram-acceptance-' + index,shortVersion ? [version,shortVersion] : [version],7200,
      {inherit:true,name:'Synthetic Telegram test allowance'});
  }
  return { plan,version,shortVersion };
}

module.exports = { acceptanceCatalog,catalogFixture,publicEndpoint };
