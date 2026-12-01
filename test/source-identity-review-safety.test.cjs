const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomUUID, randomBytes, createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createServer } = require('node:http');
const { constants: { signals } } = require('node:os');
const { performance } = require('node:perf_hooks');
const { readFile, mkdtemp, mkdir, copyFile, readdir, rm } = require('node:fs/promises');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { Pool } = require('pg');
const { database } = require('./helpers.cjs');
const { historicalSource } = require('./historical-source-fixture.cjs');

const scopeKinds = ['IDENTITY', 'INDEPENDENCE'];
const kinds = [...scopeKinds, 'PRODUCT_TIER', 'MODEL_MAPPINGS', 'AGENT_CAPABILITY', 'ALLOWANCE_RESET',
  'SOURCE_VALIDITY', 'COMMERCIAL_AUTHORIZATION'];
const scopeReview = { verdict: 'SCOPE_REVIEWED', reason: 'REVIEWED' };
const approval = { verdict: 'APPROVED', reason: 'REVIEWED' };
const reject = reason => ({ verdict: 'REJECTED', reason });
const at = seconds => new Date(Date.now() + seconds * 1000).toISOString();

async function fixture(t, { synthetic = false, upgrade = false } = {}) {
  let posts = 0;
  let app;
  let db;
  const clients = [];
  const provider = createServer((req, res) => { if (req.method === 'POST') posts++; res.end('{}'); });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    try { await app?.close(); }
    finally {
      try { await Promise.all(clients.map(c => c.end())); }
      finally {
        try { await db?.close(); }
        finally { provider.closeAllConnections(); await new Promise(resolve => provider.close(resolve)); }
      }
    }
  });
  const endpoint = 'http://127.0.0.1:' + provider.address().port + '/v1';
  Object.assign(process.env, {
    NODE_ENV: 'test', UPSTREAM_BASE_URL: endpoint, UPSTREAM_API_KEY: 'synthetic-f01-provider',
    API_KEY_HASH_SECRET: 'synthetic-f01-digest-with-sufficient-length', ALLOWED_MODELS: 'f01-upstream',
    RATE_LIMIT_RPM: '10000', ADMIN_LOGIN_LIMIT: '100',
  });
  db = await database({ migrateSchema: !upgrade, provisionRuntime: false });
  const owner = db.pool;
  if (upgrade) await migrateThrough(t, owner, 15);
  const password = randomBytes(24).toString('hex');
  for (const role of ['source_admin', 'gateway_runtime', 'f01_public'])
    await owner.query("CREATE ROLE " + role + " LOGIN NOINHERIT PASSWORD '" + password + "'");
  const provision = async () => {
    for (const script of ['least-privilege.sql', 'source-admin-privileges.sql'])
      await owner.query(await readFile('deploy/' + script, 'utf8'));
  };
  if (!upgrade) await provision();
  const url = role => {
    const value = new URL(db.url);
    value.username = role;
    value.password = password;
    return value.href;
  };
  process.env.ADMIN_DATABASE_URL = url('source_admin');
  process.env.DATABASE_URL = url('gateway_runtime');
  for (const role of ['source_admin', 'gateway_runtime', 'f01_public']) clients.push(new Pool({connectionString:url(role)}));
  const [admin, gateway, publicRole] = clients;
  const { bootstrapAdmin } = await import('../dist/admin/auth.js');
  const login = 'f01@example.test';
  const adminPassword = 'Synthetic-Fixture-F01-Password';
  const actor = (await bootstrapAdmin(owner, login, adminPassword)).id;
  const id = async (query, args) => (await owner.query(query, args)).rows[0].id;
  const category = await id("INSERT INTO categories(code,name) VALUES('F01','Fixture') RETURNING id");
  const product = await id("SELECT subscription_create_product($1,'F01','Fixture',NULL,'ACTIVE') AS id", [category]);
  const tier = await id("SELECT subscription_create_tier($1,'F01','Fixture',NULL,'{}') AS id", [product]);
  const plan = await id("SELECT subscription_create_plan($1,$2,'F01','Fixture',120) AS id", [product,tier]);
  const model = await id("INSERT INTO product_models(product_id,public_model_id,protocol) VALUES($1,'f01-model','OPENAI_RESPONSES') RETURNING id", [product]);
  const version = await id("SELECT subscription_publish_plan($1,$2,120,0,'XTR',$3) AS id", [plan,tier,[model]]);
  const customer = await id("INSERT INTO clients(id,name) VALUES($1,'Fixture customer') RETURNING id", [randomUUID()]);
  const { ApiKeysRepository } = await import('../dist/api-keys/api-keys.module.js');
  const { ConfigService } = await import('@nestjs/config');
  const customerKey = (await new ApiKeysRepository({ pool:owner }, new ConfigService(process.env)).create(owner,customer)).raw;
  for (const [realm, fixtureOnly] of [['legacy', synthetic], ['candidate', synthetic], ['synthetic-control', true]]) {
    await owner.query("INSERT INTO source_provider_policies VALUES ('f01',$1,'ORGANIZATION',3600,60,$2,true)", [realm, fixtureOnly]);
    await owner.query("INSERT INTO source_adapter_policies VALUES ('f01',$1,'direct',1,$2,true)", [realm, endpoint]);
  }
  let token;
  let origin;
  async function http(method, path, body, expected = 200, key = token) {
    const res = await fetch(origin + path, { method,
      headers: { ...(key ? {Authorization:'Bearer '+key} : {}), ...(body===undefined ? {} : {'Content-Type':'application/json'}) },
      body: body===undefined ? undefined : JSON.stringify(body) });
    const result = await res.json();
    assert.equal(res.status, expected, method + ' ' + path);
    return result;
  }
  if (!upgrade) {
    const { createApp } = await import('../dist/application.js');
    app = await createApp();
    await app.listen(0,'127.0.0.1');
    origin = await app.getUrl();
    token = (await http('POST','/admin/auth/login',{login,password:adminPassword},201,null)).token;
  }
  const sourcePath = id => '/admin/sources/' + id;
  const profilePath = (s,p) => sourcePath(s) + '/profiles/' + p;
  const legacy = (name, extras) => historicalSource(owner,{raw:'synthetic-f01-legacy-'+name,expiresAt:at(5000),...extras});
  async function source(name) {
    if (!upgrade) return (await http('POST','/admin/sources',{
      name,provider:'fixture',baseUrl:endpoint,apiKey:'synthetic-f01-new-'+name,models:['f01-upstream'],
      sourceType:'MANUAL',expiresAt:at(5000)
    },201)).id;
    const { SourceCredentials } = await import('../dist/sources/credentials.js');
    const key = randomUUID();
    const e = new SourceCredentials().encrypt('synthetic-f01-new-'+name,key);
    await owner.query('SELECT public.source_import_unverified($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',
      [key,name,'fixture',endpoint,'MANUAL',['f01-upstream'],at(5000),100,e.credential,e.nonce,e.auth_tag,e.key_version,e.fingerprint]);
    return key;
  }
  async function associate(s, realm, resource) {
    const value = {provider:'f01',realm,scopeType:'ORGANIZATION',accountExternalId:'Account-F01',
      resourceExternalId:resource,adapter:'direct',adapterVersion:1};
    if (!upgrade) return http('POST',sourcePath(s)+'/identity',value);
    return (await owner.query('SELECT public.source_associate_identity($1,$2,$3,$4,$5,$6,$7,$8,$9) AS result',
      [s,value.provider,realm,value.scopeType,value.accountExternalId,resource,value.adapter,1,actor])).rows[0].result;
  }
  async function declare(s) {
    const validUntil = at(4500);
    if (!upgrade) return (await http('POST',sourcePath(s)+'/profiles',{
      productId:product,planVersionIds:[version],capabilities:[],validUntil,mappings:[
        {productModelId:model,upstreamModelId:'f01-upstream',protocol:'OPENAI_RESPONSES'}]
    },201)).id;
    return id('SELECT public.source_submit_profile($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS id',
      [s,product,[version],[],null,null,validUntil,[model],['f01-upstream'],actor]);
  }
  async function attest(s,p,categories, { method = synthetic ? 'SYNTHETIC_FIXTURE' : 'OWNER_REVIEW', expires = {} } = {}) {
    for (const kind of categories) {
      const observedAt = at(-2);
      const validUntil = expires[kind] ?? at(1500);
      const digest = createHash('sha256').update('fabricated-f01-review-'+kind).digest('hex');
      if (!upgrade) await http('POST',profilePath(s,p)+'/evidence',{kind,method,digest,observedAt,validUntil},201);
      else await owner.query('SELECT public.source_submit_evidence($1,$2,$3,$4,$5,$6,$7,$8)',
        [s,p,kind,method,digest,observedAt,validUntil,actor]);
    }
  }
  async function review(s,p,decision=scopeReview,expected=200) {
    if (!upgrade) return http('POST',profilePath(s,p)+'/review',decision,expected);
    return owner.query('SELECT public.source_review_profile($1,$2,$3,$4,$5)',[s,p,decision.verdict,decision.reason,actor]);
  }
  async function reviewed(s,categories=scopeKinds,decision=scopeReview,opts) {
    const p = await declare(s);
    await attest(s,p,categories,opts);
    await review(s,p,decision);
    return p;
  }
  const sqlPreview = async (s,connection=admin, bases=[endpoint]) => (await connection.query(
    'SELECT public.source_compatibility($1,$2,$3) AS result',[s,version,bases])).rows[0].result;
  return { owner, admin, gateway, publicRole, endpoint, customer, customerKey, actor, version, provision,
    posts:()=>posts, http, source, legacy, associate, declare, attest, review, reviewed, sqlPreview,
    preview:s=>http('GET',sourcePath(s)+'/compatibility/'+version),
    history:s=>http('GET',sourcePath(s)+'/profiles')
  };
}

async function migrateThrough(t, pool, latest) {
  // Run the unchanged migrator in a test-only directory containing the original migration prefix.
  const dir = await mkdtemp(join('.test-data','f01-migrations-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const runner = join(dir,'dist','database','migrate.js');
  await mkdir(join(dir,'dist','database'),{recursive:true});
  await mkdir(join(dir,'migrations'));
  await copyFile('dist/database/migrate.js',runner);
  for (const name of (await readdir('migrations')).filter(name => /^\d{3}_/.test(name) && Number(name.slice(0,3))<=latest))
    await copyFile(join('migrations',name),join(dir,'migrations',name));
  const { migrate } = await import(pathToFileURL(runner).href);
  await migrate(pool);
}

async function pair(f) {
  const l = (await f.legacy('L',{status:'DISABLED'})).id;
  const u = (await f.associate(l,'legacy','U1')).allowanceId;
  const p1 = await f.reviewed(l);
  const c = await f.source('C');
  const u2 = (await f.associate(c,'candidate','U2')).allowanceId;
  await f.reviewed(c,kinds,approval);
  assert.notEqual(u,u2);
  return {l,u,p1,c,u2};
}

function gated(result) {
  assert.ok(result.inventoryReasons.includes('LEGACY_IDENTITY_REVIEW_REQUIRED'),JSON.stringify(result.inventoryReasons));
  assert.equal(result.preliminaryCandidate,false);
  assert.equal(result.preliminaryPublicInventoryEligible,false);
}
function passes(result,synthetic=false) {
  assert.equal(result.preliminaryCandidate,true,JSON.stringify(result.inventoryReasons));
  assert.equal(result.preliminaryPublicInventoryEligible,!synthetic);
  assert.equal(result.syntheticOnly,synthetic);
  assert.ok(!result.inventoryReasons.includes('LEGACY_IDENTITY_REVIEW_REQUIRED'));
}


const run = promisify(execFile);
const childTimeoutMs = 45000;
const childErrorCodes = new Set(['ERR_ASSERTION','ERR_TEST_FAILURE','ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
  'ENOENT','EACCES','EPERM','EINVAL','EAGAIN','EMFILE','ENFILE','ENOMEM','ECONNREFUSED','ECONNRESET',
  '42501','40P01','55P03','57014','57P01','53300','23505']);

function safeChildOutput(text, name) {
  const lines = (text ?? '').split(/\r?\n/).filter(line=>line.trim());
  const safe = [];
  for (const line of lines) {
    const value = line.trim();
    const frame = /(?:^|[/\\])(source-identity-review-safety\.test\.cjs|helpers\.cjs):(\d{1,5}):(\d{1,5})\)?$/.exec(value);
    const code = /^code: ['"]?([A-Z0-9_]+)['"]?$/.exec(value);
    if ((code && childErrorCodes.has(code[1])) ||
        /^(?:TAP version 13|1\.\.\d{1,5}|# (?:tests|suites|pass|fail|cancelled|skipped|todo) \d{1,5}|(?:# )?duration_ms: \d{1,10}(?:\.\d{1,9})?)$/.test(value) ||
        /^(?:failureType: '(?:testCodeFailure|hookFailed|testTimeoutFailure|subtestsFailed|uncaughtException|unhandledRejection)'|name: '(?:AssertionError|Error|TypeError)'|operator: '(?:strictEqual|notStrictEqual|deepStrictEqual|match|==|fail|rejects)')$/.test(value)) {
      safe.push(value);
    } else if (frame) {
      safe.push(`${frame[1]}:${frame[2]}:${frame[3]}`);
    } else if (value === `# Subtest: F01: ${name}` || value === `ok 1 - F01: ${name}` ||
               value === `not ok 1 - F01: ${name}`) {
      safe.push(value);
    } else if (/^(?:error: ['"]?)?Missing advisory wait for SELECT public\.source_(?:compatibility|submit_profile|associate_identity)%['"]?$/.test(value) ||
               /^(?:error: ['"]?)?Test PostgreSQL command exited (?:\d{1,5}|null)['"]?$/.test(value)) {
      safe.push(value);
    }
  }
  const bounded = safe.length > 32 ? [...safe.slice(0,4), ...safe.slice(-28)] : safe;
  return `${bounded.join('\n') || '(no allowlisted output)'}\n[${lines.length-safe.length} lines withheld; ${safe.length-bounded.length} safe lines omitted]`;
}

function childFailure(reason, child, error, started, output, name) {
  const code = child.exitCode ?? error?.code;
  const signal = child.signalCode ?? error?.signal;
  const killed = child.killed || error?.killed === true;
  const elapsedMs = Math.round(performance.now()-started);
  const timeoutEvidence = error?.killed === true && error.code === null && error.signal === 'SIGTERM' &&
    elapsedMs >= childTimeoutMs ? 'consistent-with-execFile-timeout' : 'not-established';
  return [reason,
    `exitCode=${typeof code==='number' ? code : 'none'} ` +
    `errorCode=${childErrorCodes.has(code) ? code : code != null && typeof code!=='number' ? 'other' : 'none'} ` +
    `signal=${Object.hasOwn(signals,signal) ? signal : signal ? 'other' : 'none'} ` +
    `timeoutEvidence=${timeoutEvidence} timeoutMs=${childTimeoutMs} killed=${killed} elapsedMs=${elapsedMs}`,
    `stdout (sanitized):\n${safeChildOutput(output.stdout,name)}`,
    `stderr (sanitized):\n${safeChildOutput(output.stderr,name)}`].join('\n');
}

// Nest's configuration is loaded at module initialization. Each fixture runs
// in its own process so its restricted database URLs cannot leak to another.
function register(name, scenario) {
  if (process.env.F01_CASE) {
    if (process.env.F01_CASE===name) test('F01: '+name,scenario);
    return;
  }
  test('F01: '+name, async ()=>{
    const env={...process.env,F01_CASE:name};
    delete env.NODE_TEST_CONTEXT;
    const started = performance.now();
    const execution = run(process.execPath,['--test','--test-reporter=tap',__filename],{
      env,windowsHide:true,timeout:childTimeoutMs});
    const { child } = execution;
    let result;
    try { result = await execution; }
    catch (error) {
      assert.fail(childFailure('F01 subprocess failed',child,error,started,error,name));
    }
    if (!/^# pass 1\r?$/m.test(result.stdout)) {
      assert.fail(childFailure('F01 expected one passing child test',child,null,started,result,name));
    }
    if (process.env.F01_LOG_REPRO==='1') process.stdout.write(safeChildOutput(result.stdout,name)+'\n');
  });
}

for (const example of ['supersession','rejection','review conflict','association conflict']) {
  register(example, async t => {
    const synthetic = example==='supersession' || example==='review conflict';
    const f = await fixture(t,{synthetic});
    const {l,u,p1,c,u2} = await pair(f);
    passes(await f.preview(c),synthetic);
    assert.ok((await f.preview(l)).operationalReasons.includes('SOURCE_INACTIVE'));
    const conflict = example.endsWith('conflict');
    let alias;
    if (conflict) {
      alias = await f.source('U1-alias');
      await f.associate(alias,'legacy','U1');
      await f.reviewed(alias,kinds,approval);
      passes(await f.preview(alias),synthetic);
    }
    let p2;
    let afterAssociation;
    if (example!=='association conflict') {
      p2 = await f.declare(l);
      if (example==='rejection') await f.review(l,p2,reject('INCORRECT_DECLARATION'));
      if (example==='review conflict') await f.review(l,p2,reject('CONFLICT'));
    } else {
      const [association,preview] = await queued(f,[
        ['SELECT public.source_associate_identity%',()=>f.associate(l,'legacy','U1-disputed')],
        ['SELECT public.source_compatibility%',()=>f.preview(c)]
      ]);
      assert.equal(association.outcome,'IDENTITY_CONFLICT');
      afterAssociation=preview;
    }
    const result = await f.preview(c);
    const history = await f.history(l);
    const units = (await f.owner.query('SELECT id,review_required FROM source_allowance_units WHERE id=ANY($1) ORDER BY id',[[u,u2]])).rows;
    const prior = history.data.find(p=>p.id===p1);
    assert.equal(prior.reviews[0].verdict,'SCOPE_REVIEWED');
    assert.equal(prior.evidence.length,2);
    assert.ok(prior.evidence.every(e=>Date.parse(e.valid_until)>Date.parse(result.evaluatedAt)));
    assert.equal(history.identity.currentProfileId,p2??p1);
    assert.equal(units.find(unit=>unit.id===u).review_required,conflict);
    assert.equal(units.find(unit=>unit.id===u2).review_required,false);
    const aliasResult = alias ? await f.preview(alias) : null;
    if (aliasResult) {
      assert.equal(aliasResult.operationallyEligible,false);
      assert.ok(aliasResult.operationalReasons.includes('ALLOWANCE_REVIEW_REQUIRED'));
    }
    if (process.env.F01_LOG_REPRO==='1') console.log(JSON.stringify({example,synthetic,previewHttp:200,
      mutationHttp:example==='supersession'?[201]:example==='association conflict'?[200]:[201,200],
      sourceId:l,currentProfile:history.identity.currentProfileId,priorProfile:p1,priorEvidenceFresh:true,
      currentReview:history.data.find(p=>p.id===history.identity.currentProfileId).reviews.map(r=>r.verdict),
      units,inventoryReasons:result.inventoryReasons,operationalReasons:result.operationalReasons,
      preliminaryCandidate:result.preliminaryCandidate,preliminaryPublicInventoryEligible:result.preliminaryPublicInventoryEligible,
      aliasReasons:aliasResult?.operationalReasons,expectedInventoryReason:'LEGACY_IDENTITY_REVIEW_REQUIRED'}));
    gated(result);
    if (afterAssociation) gated(afterAssociation);
    const direct = await f.sqlPreview(c);
    for (const key of ['inventoryReasons','operationalReasons','capabilityCompatible','newSaleCatalogEligible',
      'preliminaryCandidate','preliminaryPublicInventoryEligible']) assert.deepEqual(direct[key],result[key],key);
    if (!conflict) {
      assert.equal(history.data.find(p=>p.id===p2).evidence.length,0);
      const current = example==='rejection' ? await f.declare(l) : p2;
      await f.attest(l,current,scopeKinds);
      await f.review(l,current,approval,409);
      await f.review(l,current);
      passes(await f.preview(c),synthetic);
    } else {
      assert.equal((await f.associate(l,'legacy','U1')).outcome,'EXISTING');
      await f.declare(l);
      const newAlias = await f.source('fresh-U1-alias');
      assert.equal((await f.associate(newAlias,'legacy','U1')).allowanceId,u);
      assert.ok((await f.preview(newAlias)).operationalReasons.includes('ALLOWANCE_REVIEW_REQUIRED'));
      gated(await f.preview(c));
    }
    assert.equal(f.posts(),0);
  });
}

async function waitForBlock(f, statement, blocker) {
  const deadline = Date.now() + 6500;
  while (Date.now() < deadline) {
    const result = await f.owner.query(
      "SELECT pid FROM pg_stat_activity WHERE query LIKE $1 AND wait_event='advisory' AND $2=ANY(pg_blocking_pids(pid))",
      [statement,blocker]);
    if (result.rowCount) return result.rows[0].pid;
    await new Promise(resolve=>setTimeout(resolve,15));
  }
  assert.fail('Missing advisory wait for '+statement);
}

async function queued(f, operations, beforeRelease=async()=>{}) {
  const connection = await f.owner.connect();
  const pending = [];
  try {
    await connection.query('BEGIN');
    await connection.query('SELECT pg_advisory_xact_lock(725190133)');
    let blocker = connection.processID;
    for (const [statement, run] of operations) {
      const work = run();
      work.catch(()=>{});
      pending.push(work);
      blocker = await waitForBlock(f,statement,blocker);
    }
    await beforeRelease();
    await connection.query('COMMIT');
    return await Promise.all(pending);
  } finally {
    let rollbackError;
    try { await connection.query('ROLLBACK'); }
    catch (error) { rollbackError = error; throw error; }
    finally {
      connection.release(rollbackError);
      await Promise.allSettled(pending);
    }
  }
}

register('freshness and trusted policy', async t => {
  const f = await fixture(t);
  const { l,p1,c } = await pair(f);
  const removeEndpoint = await f.sqlPreview(c,f.admin,[]);
  assert.ok(removeEndpoint.operationalReasons.includes('ENDPOINT_NOT_APPROVED'));
  // Dropping runtime approval does not withdraw the trusted historical adapter.
  assert.ok(!removeEndpoint.inventoryReasons.includes('LEGACY_IDENTITY_REVIEW_REQUIRED'));
  for (const [table, filter] of [['source_provider_policies',''],['source_adapter_policies'," AND adapter='direct'"]]) {
    await f.owner.query("UPDATE "+table+" SET enabled=false WHERE provider='f01' AND realm='legacy'"+filter);
    gated(await f.preview(c));
    await f.owner.query("UPDATE "+table+" SET enabled=true WHERE provider='f01' AND realm='legacy'"+filter);
    passes(await f.preview(c));
  }
  await f.owner.query("UPDATE source_provider_policies SET synthetic=true WHERE provider='f01' AND realm='legacy'");
  gated(await f.preview(c)); // Current OWNER_REVIEW no longer matches the trusted method.
  await f.reviewed(l,scopeKinds,scopeReview,{method:'SYNTHETIC_FIXTURE'});
  gated(await f.preview(c)); // Fresh synthetic scope cannot clear a public candidate.
  await f.owner.query("UPDATE source_provider_policies SET synthetic=false WHERE provider='f01' AND realm='legacy'");
  gated(await f.preview(c)); // A method mismatch cannot fall back to the old OWNER_REVIEW.
  assert.ok((await f.history(l)).data.some(profile=>profile.id===p1));
  const unbound = (await f.legacy('unbound')).id;
  gated(await f.preview(c));
  await f.associate(unbound,'legacy','U-unbound');
  assert.equal((await f.history(unbound)).identity.currentProfileId,null);
  gated(await f.preview(c));
  await f.reviewed(unbound);
  await f.reviewed(l);
  passes(await f.preview(c));

  const active = (await f.legacy('legacy-approved')).id;
  await f.associate(active,'legacy','U-active');
  await f.reviewed(active,kinds,approval);
  passes(await f.preview(c));
  const { SourceCredentials } = await import('../dist/sources/credentials.js');
  const encrypted = new SourceCredentials().encrypt('synthetic-f01-rotated',l);
  await f.owner.query('UPDATE sources SET credential=$2,nonce=$3,auth_tag=$4,key_version=$5,fingerprint=$6 WHERE id=$1',
    [l,encrypted.credential,encrypted.nonce,encrypted.auth_tag,encrypted.key_version,encrypted.fingerprint]);
  gated(await f.preview(c));
  await f.reviewed(l);
  passes(await f.preview(c));
  for (const kind of scopeKinds) {
    const expires = at(3);
    await f.reviewed(l,scopeKinds,scopeReview,{expires:{[kind]:expires}});
    passes(await f.preview(c));
    const [result] = await queued(f,[['SELECT public.source_compatibility%',()=>f.preview(c)]], ()=>
      f.owner.query('SELECT pg_sleep(greatest(0,extract(epoch FROM ($1::timestamptz-clock_timestamp()))))',[expires]));
    gated(result);
    assert.ok(Date.parse(result.evaluatedAt)>=Date.parse(expires));
  }
  const fixtureOnly = await f.source('fixture-control');
  await f.associate(fixtureOnly,'synthetic-control','U-fixture');
  await f.reviewed(fixtureOnly,kinds,approval,{method:'SYNTHETIC_FIXTURE'});
  await f.reviewed(l);
  passes(await f.preview(fixtureOnly),true);
  assert.equal(f.posts(),0);
});

register('populated monitoring migration 023 to 024',async t=>{
  const {f,query,endpoint,digest,keyId}=await paidExecutionUpgradeFixture(t);
  await migrateThrough(t,f.owner,23);
  async function admit({dispatch=false,timeout=10000}={}) {
    const ids=[randomUUID(),randomUUID(),randomUUID()];
    const result=await query('SELECT public.subscription_admit_fixture($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS result',
      [...ids,f.customer,keyId,'f01-model',digest,false,timeout,endpoint,false]);
    assert.equal(result.requestId,ids[0]);
    const did=dispatch?await query('SELECT dispatch_id AS result FROM public.subscription_dispatch_fixture($1,$2,$3,$4,$5)',
      [...ids,digest,endpoint]):null;
    if(dispatch) assert.ok(did);
    return {ids,did};
  }
  const store=({ids,did})=>query('SELECT public.subscription_record_fixture($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS result',
    [...ids,did,'completed','TERMINAL_COMPLETED',200,61,'valid','1200','350','1550']);
  const awaiting=await admit(),dispatched=await admit({dispatch:true});
  const pending=await admit({dispatch:true}),complete=await admit({dispatch:true});
  const unknown=await admit({dispatch:true,timeout:1000}),late=await admit({dispatch:true,timeout:1000});
  assert.equal(await store(pending),true);
  assert.equal(await store(complete),true);
  assert.equal(await query('SELECT public.subscription_finalize_fixture($1,$2,$3) AS result',complete.ids),true);
  await f.owner.query(`SELECT pg_sleep(greatest(0,extract(epoch FROM max(deadline)-clock_timestamp())))
    FROM subscription_executions WHERE request_id=ANY($1)`,[[unknown.ids[0],late.ids[0]]]);
  for(const entry of [unknown,late]) assert.equal(
    await query('SELECT public.subscription_recover_fixture($1) AS result',[entry.ids[0]]),true);
  assert.equal(await store(late),true);
  assert.equal(await query('SELECT public.subscription_retry_fixture($1) AS result',[pending.ids[0]]),true);
  const tables=(await f.owner.query("SELECT tablename FROM pg_tables WHERE schemaname='public'")).rows.map(r=>r.tablename);
  const before=await snapshot(f.owner,tables);
  assert.equal(before.subscription_executions.length,6);
  assert.equal(before.subscription_execution_outcomes.length,3);
  assert.equal(before.subscription_execution_finalizations.length,3);
  assert.equal(before.subscription_execution_retries.length,1);
  const {migrate}=await import('../dist/database/migrate.js');
  await migrateThrough(t,f.owner,24);
  const after=await snapshot(f.owner,tables);
  assert.equal(after.schema_migrations.length,24);
  assert.deepEqual({...after,schema_migrations:after.schema_migrations.slice(0,23)},before);
  await migrate(f.owner);
  await migrate(f.owner);
  await f.provision(); await f.provision();
  for(const [entry,status,applied] of [
    [awaiting,'started',null],[dispatched,'started',null],[pending,'started',false],
    [complete,'completed',true],[unknown,'incomplete',null],[late,'incomplete',false],
  ]){
    const {rows:[row]}=await f.admin.query(
      'SELECT status,observed_outcome FROM public.subscription_execution_usage WHERE request_id=$1',[entry.ids[0]]);
    assert.equal(row.status,status);
    assert.equal(row.observed_outcome?.applied_to_request??null,applied);
  }
  assert.equal(f.posts(),0);
});

register('concurrency and release boundary', async t => {
  const f = await fixture(t);
  const { l,c } = await pair(f);
  const preview = ['SELECT public.source_compatibility%',()=>f.preview(c)];
  const mutate = ['SELECT public.source_submit_profile%',()=>f.declare(l)];
  const [first,p2] = await queued(f,[preview,mutate]);
  passes(first);
  gated(await f.preview(c));
  await f.attest(l,p2,scopeKinds); await f.review(l,p2);
  const [p3,afterMutation] = await queued(f,[mutate,preview]);
  gated(afterMutation);
  await f.attest(l,p3,scopeKinds); await f.review(l,p3);
  const conflict = ['SELECT public.source_associate_identity%',()=>f.associate(l,'legacy','U-conflict')];
  const [validBeforeConflict,updated] = await queued(f,[preview,conflict]);
  passes(validBeforeConflict);
  assert.equal(updated.outcome,'IDENTITY_CONFLICT');
  gated(await f.preview(c));

  for (const role of [f.gateway,f.publicRole]) {
    await assert.rejects(role.query('SELECT public.source_compatibility(NULL,NULL,NULL)'),{code:'42501'});
    await assert.rejects(role.query('SELECT public.source_review_profile(NULL,NULL,NULL,NULL,NULL)'),{code:'42501'});
  }
  for (const role of [f.admin,f.gateway,f.publicRole]) {
    for (const query of [
      'UPDATE source_readiness SET current_profile_id=NULL','INSERT INTO source_profile_evidence(id) VALUES(NULL)',
      'UPDATE source_allowance_units SET review_required=false','INSERT INTO source_assignments(id) VALUES(NULL)',
      'SELECT credential FROM sources',
    ]) await assert.rejects(role.query(query),{code:'42501'});
  }
  const tables=['source_assignments','entitlements','credit_ledger','credit_reservations','api_requests','request_billing'];
  const before = await snapshot(f.owner,tables);
  await f.http('POST','/v1/responses',{model:'f01-model',input:'synthetic'},503,f.customerKey);
  await f.http('GET','/v1/models',undefined,503,f.customerKey);
  await f.http('POST','/admin/customers/'+f.customer+'/entitlements',{planVersionId:f.version},503);
  assert.deepEqual(await snapshot(f.owner,tables),before);
  assert.equal(f.posts(),0);
});

async function snapshot(pool,tables) {
  const data = {};
  for (const table of tables)
    data[table]=(await pool.query('SELECT to_jsonb(t) AS row FROM public.'+table+' t ORDER BY to_jsonb(t)::text')).rows;
  return data;
}

register('populated migration 015 to 016', async t => {
  const f = await fixture(t,{upgrade:true});
  const {l,c} = await pair(f);
  const owned = await f.legacy('owned',{clientId:f.customer});
  await f.owner.query("UPDATE source_assignments SET ended_at=clock_timestamp(),ended_by='fixture' WHERE id=$1",[owned.assignmentId]);
  await f.associate(owned.id,'legacy','U-owned'); await f.reviewed(owned.id);
  const ownedAlias = await f.source('owned-alias');
  await f.associate(ownedAlias,'legacy','U-owned'); await f.reviewed(ownedAlias,kinds,approval);
  assert.ok((await f.sqlPreview(ownedAlias,f.owner)).inventoryReasons.includes('HISTORICAL_OWNER'));
  passes(await f.sqlPreview(c,f.owner)); // A known owner alone does not block unrelated inventory.

  const synthetic = await f.source('synthetic');
  await f.associate(synthetic,'synthetic-control','U-synthetic');
  await f.reviewed(synthetic,kinds,approval,{method:'SYNTHETIC_FIXTURE'});
  passes(await f.sqlPreview(synthetic,f.owner),true);
  await f.declare(l);
  const rejected = (await f.legacy('rejected')).id;
  await f.associate(rejected,'legacy','U-rejected'); await f.reviewed(rejected);
  await f.review(rejected,await f.declare(rejected),reject('INCORRECT_DECLARATION'));
  const disputed = (await f.legacy('disputed')).id;
  await f.associate(disputed,'legacy','U-disputed'); await f.reviewed(disputed);
  await f.associate(disputed,'legacy','U-conflicting');
  await f.owner.query("SELECT subscription_grant_pending($1,$2,'fixture-f01','Fixture history',$3)",[f.customer,f.version,f.actor]);
  const revoked=(await f.owner.query("SELECT subscription_grant_pending($1,$2,'fixture-f01-revoked','Fixture history',$3) AS id",
    [f.customer,f.version,f.actor])).rows[0].id;
  await f.owner.query("SELECT catalog_revoke($1,$2,'Fixture history',$3)",[f.customer,revoked,f.actor]);
  const billable = await f.legacy('financial',{clientId:f.customer});
  await f.associate(billable.id,'legacy','U-financial'); await f.reviewed(billable.id);
  const { billableFixture } = require('./helpers.cjs');
  const billableEnt=await billableFixture(f.owner,f.customer,['f01-upstream']);
  const charge=(await f.owner.query(`SELECT k.id AS key_id,r.product_model_id,r.tariff_id FROM entitlements e
    JOIN api_keys k ON k.client_id=e.client_id JOIN plan_version_models r ON r.plan_version_id=e.plan_version_id
    WHERE e.id=$1`,[billableEnt])).rows[0];
  const usage=(await f.owner.query("SELECT * FROM public.billing_admit($1,$2,$3,$4,$5,$6,$7,$8,50,16,1000,$9,10000,$10)",
    [randomUUID(),f.customer,charge.key_id,billableEnt,charge.product_model_id,charge.tariff_id,billable.id,billable.assignmentId,randomUUID(),[f.endpoint]])).rows[0];
  await f.owner.query("SELECT public.billing_claim($1,$2)",[usage.request_id,usage.execution_id]);
  await f.owner.query("SELECT public.billing_observe($1,$2,'JSON',3,2,'synthetic')",[usage.request_id,usage.execution_id]);
  await f.owner.query("SELECT public.billing_finish($1,'completed',200,1,NULL)",[usage.request_id]);

  const tables=(await f.owner.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows.map(x=>x.tablename);
  const before = await snapshot(f.owner,tables);
  assert.equal(before.schema_migrations.length,15);
  assert.ok(before.credit_ledger.length>0);
  assert.ok(before.source_allowance_units.some(x=>x.row.review_required));
  passes(await f.sqlPreview(c,f.owner));
  await migrateThrough(t,f.owner,16);
  const after = await snapshot(f.owner,tables);
  assert.equal(after.schema_migrations.length,16);
  assert.deepEqual({...after,schema_migrations:after.schema_migrations.filter(row=>!row.row.version.startsWith('016_'))},before);
  gated(await f.sqlPreview(c,f.owner));
  await migrateThrough(t,f.owner,17);
  const latest = await snapshot(f.owner,tables);
  assert.equal(latest.schema_migrations.length,17);
  assert.deepEqual({...latest,schema_migrations:latest.schema_migrations.filter(row=>!row.row.version.startsWith('017_'))},after);
  assert.equal((await f.owner.query('SELECT 1 FROM public.commerce_orders')).rowCount,0);
  const syntheticSources=[synthetic];
  for(let i=1;i<=3;i++) {
    const extra=await f.source('order-upgrade-'+i);
    await f.associate(extra,'synthetic-control','order-upgrade-'+i);
    await f.reviewed(extra,kinds,approval,{method:'SYNTHETIC_FIXTURE'});
    syntheticSources.push(extra);
  }
  // Owner-only reconstruction of historical 017 states, with actual FKs,
  // deadline arithmetic and events. The present legacy conflict remains intact.
  async function seedOrder(index,key,overdue=false,exposed=false) {
    const result=await f.owner.query(`WITH timing AS (SELECT clock_timestamp()-make_interval(secs=>$5) AS created)
      INSERT INTO commerce_orders(customer_id,operation_key,plan_id,plan_version_id,product_id,tier_id,duration_seconds,
        price_amount,currency,policy_revision,hold_seconds,safety_margin_seconds,source_id,allowance_id,profile_id,
        credential_revision_id,created_at,payment_deadline,synthetic,exposure,attempt_id)
      SELECT $1,$2,v.plan_id,v.id,v.product_id,v.service_tier_id,v.duration_seconds,v.price_amount,v.currency,
        1,600,60,r.source_id,b.allowance_id,r.current_profile_id,r.credential_revision_id,
        timing.created,timing.created+interval '600 seconds',true,
        CASE WHEN $6::uuid IS NULL THEN 'NEVER' ELSE 'POSSIBLE' END,$6
      FROM plan_versions v CROSS JOIN timing CROSS JOIN source_readiness r
      JOIN source_identity_bindings b ON b.source_id=r.source_id WHERE v.id=$3 AND r.source_id=$4
      RETURNING id,claim_generation,allowance_id`,[f.customer,key,f.version,syntheticSources[index],overdue?601:0,exposed?randomUUID():null]);
    const order=result.rows[0];
    await f.owner.query(`INSERT INTO commerce_order_events(order_id,claim_generation,event,reason,occurred_at)
      SELECT id,claim_generation,'RESERVED','SYNTHETIC_CHECKOUT',created_at FROM commerce_orders WHERE id=$1`,[order.id]);
    if(exposed) await f.owner.query(`INSERT INTO commerce_order_events(order_id,claim_generation,event,reason,occurred_at)
      SELECT id,claim_generation,'EXPOSURE_AUTHORIZED','SYNTHETIC_EXPOSURE',created_at FROM commerce_orders WHERE id=$1`,[order.id]);
    return order;
  }
  const expired=await seedOrder(0,'upgrade-expired',true);
  const quarantined=await seedOrder(2,'upgrade-quarantined',true,true);
  assert.equal((await f.owner.query('SELECT public.commerce_expire_fixture(100) AS count')).rows[0].count,2);
  const waiting=await seedOrder(0,'upgrade-future');
  assert.equal(expired.allowance_id,waiting.allowance_id);
  assert.notEqual(expired.claim_generation,waiting.claim_generation);
  const cancelled=await seedOrder(1,'upgrade-cancelled');
  await f.owner.query('SELECT public.commerce_cancel_fixture($1,$2,$3)',[f.customer,cancelled.id,cancelled.claim_generation]);
  const unpaid=await seedOrder(1,'upgrade-overdue-never',true);
  const exposed=await seedOrder(3,'upgrade-overdue-possible',true,true);
  const allTables=[...tables,'checkout_policies','commerce_orders','commerce_order_events'];
  const stored=await snapshot(f.owner,allTables);
  assert.deepEqual(stored.commerce_orders.map(x=>x.row.status).sort(),
    ['CANCELLED','EXPIRED','PAYMENT_RECONCILIATION','PENDING_PAYMENT','PENDING_PAYMENT','PENDING_PAYMENT']);
  const { migrate } = await import('../dist/database/migrate.js');
  await migrateThrough(t,f.owner,18);
  const upgraded=await snapshot(f.owner,allTables);
  assert.equal(upgraded.schema_migrations.length,18);
  assert.deepEqual({...upgraded,schema_migrations:upgraded.schema_migrations.filter(x=>!x.row.version.startsWith('018_'))},stored);
  assert.equal((await f.owner.query('SELECT 1 FROM public.commerce_expiration_retries')).rowCount,0);
  await f.owner.query(`INSERT INTO commerce_expiration_retries(order_id,claim_generation,failure_count,first_failed_at,
    last_failed_at,next_retry_at,last_error_code) VALUES($1,$2,1,now()-interval '60 seconds',now()-interval '60 seconds',
    now()-interval '30 seconds','TRANSITION_REJECTED')`,[unpaid.id,unpaid.claim_generation]);
  const upgradedTables=[...allTables,'commerce_expiration_retries'];
  const before19=await snapshot(f.owner,upgradedTables);
  await migrateThrough(t,f.owner,19);
  const after19=await snapshot(f.owner,upgradedTables);
  assert.equal(after19.schema_migrations.length,19);
  assert.deepEqual({...after19,schema_migrations:after19.schema_migrations.slice(0,18)},before19);
  for(const table of ['commerce_payment_facts','commerce_payment_events','commerce_fulfillments','commerce_delivery_keys','commerce_fulfillment_retries']) {
    assert.equal((await f.owner.query('SELECT 1 FROM public.'+table)).rowCount,0);
  }
  await migrateThrough(t,f.owner,20);
  const after20=await snapshot(f.owner,upgradedTables);
  assert.equal(after20.schema_migrations.length,20);
  assert.deepEqual({...after20,schema_migrations:after20.schema_migrations.slice(0,19)},after19);
  await migrateThrough(t,f.owner,21);
  const after21=await snapshot(f.owner,upgradedTables);
  assert.equal(after21.schema_migrations.length,21);
  assert.deepEqual({...after21,schema_migrations:after21.schema_migrations.slice(0,20)},after20);
  assert.equal((await f.owner.query('SELECT 1 FROM public.subscription_executions')).rowCount,0);
  await migrateThrough(t,f.owner,22);
  const migrated22=await snapshot(f.owner,upgradedTables);
  assert.equal(migrated22.schema_migrations.length,22);
  assert.deepEqual({...migrated22,schema_migrations:migrated22.schema_migrations.slice(0,21)},after21);
  await migrateThrough(t,f.owner,23);
  const after23=await snapshot(f.owner,upgradedTables);
  assert.equal(after23.schema_migrations.length,23);
  assert.deepEqual({...after23,schema_migrations:after23.schema_migrations.slice(0,22)},migrated22);
  await migrateThrough(t,f.owner,24);
  const after24=await snapshot(f.owner,upgradedTables);
  assert.equal(after24.schema_migrations.length,24);
  assert.deepEqual({...after24,schema_migrations:after24.schema_migrations.slice(0,23)},after23);
  await migrateThrough(t,f.owner,24);
  assert.deepEqual(await snapshot(f.owner,upgradedTables),after24);
  await migrate(f.owner);
  const current=await snapshot(f.owner,upgradedTables);
  await migrate(f.owner);
  await f.provision(); await f.provision();
  assert.deepEqual(await snapshot(f.owner,upgradedTables),current);
  assert.equal((await f.owner.query('SELECT public.commerce_expire_fixture(100) AS count')).rows[0].count,2);
  const statuses=Object.fromEntries((await f.owner.query('SELECT id,status FROM commerce_orders')).rows.map(o=>[o.id,o.status]));
  assert.equal(statuses[waiting.id],'PENDING_PAYMENT');
  assert.equal(statuses[unpaid.id],'EXPIRED');
  assert.equal(statuses[exposed.id],'PAYMENT_RECONCILIATION');
  assert.equal(statuses[quarantined.id],'PAYMENT_RECONCILIATION');
  gated(await f.sqlPreview(c));
  assert.equal(f.posts(),0);
});


async function paidExecutionUpgradeFixture(t) {
  const f=await fixture(t,{synthetic:true,upgrade:true});
  await migrateThrough(t,f.owner,22);
  const query=async(sql,args)=>(await f.owner.query(sql,args)).rows[0]?.result;
  const paidPlan=await query(`SELECT public.subscription_create_plan(product_id,service_tier_id,'F01_F_PAID','Fixture',120) AS result
    FROM plan_versions WHERE id=$1`,[f.version]);
  const paidVersion=await query(`SELECT public.subscription_publish_plan($2,v.service_tier_id,120,1,'XTR',
    ARRAY[r.product_model_id]) AS result
    FROM plan_versions v JOIN plan_version_models r ON r.plan_version_id=v.id WHERE v.id=$1`,[f.version,paidPlan]);
  const dedicated=await f.source('upgrade-monitoring');
  await f.associate(dedicated,'synthetic-control','upgrade-monitoring');
  const profile=await query(`SELECT public.source_submit_profile($1,v.product_id,ARRAY[v.id],ARRAY[]::text[],NULL,NULL,$3,
    ARRAY[r.product_model_id],ARRAY['f01-upstream'], $4) AS result
    FROM plan_versions v JOIN plan_version_models r ON r.plan_version_id=v.id WHERE v.id=$2`,
  [dedicated,paidVersion,at(4500),f.actor]);
  await f.attest(dedicated,profile,kinds,{method:'SYNTHETIC_FIXTURE'});
  await f.review(dedicated,profile,approval);
  const endpoint=[f.endpoint];
  const order=await query('SELECT public.commerce_checkout_fixture($1,$2,$3,$4) AS result',
    [f.customer,paidVersion,'upgrade-monitoring-paid',endpoint]);
  assert.equal(order.outcome,'RESERVED',JSON.stringify(await query(
    'SELECT public.commerce_compatibility_at($1,$2,$3,clock_timestamp(),600) AS result',[dedicated,paidVersion,endpoint])));
  const attemptId=randomUUID();
  assert.equal(await query('SELECT public.commerce_expose_fixture($1,$2,$3,$4,$5) AS result',
    [f.customer,order.orderId,order.claimGeneration,attemptId,endpoint]),true);
  const succeededAt=await query(`SELECT occurred_at::text AS result FROM commerce_order_events
    WHERE order_id=$1 AND event='EXPOSURE_AUTHORIZED'`,[order.orderId]);
  const {FixtureFulfillment}=await import('../dist/commerce/fixture-fulfillment.js');
  const {ApiKeysRepository}=await import('../dist/api-keys/api-keys.module.js');
  const {ConfigService}=await import('@nestjs/config');
  const issuer=new ApiKeysRepository({pool:f.owner},new ConfigService(process.env));
  const digest=createHash('sha256').update('synthetic upgrade fixture').digest('hex');
  const payment=await new FixtureFulfillment(f.owner,issuer,()=>endpoint).accept({
    customerId:f.customer,orderId:order.orderId,claimGeneration:order.claimGeneration,attemptId,
    provider:'synthetic',merchantRealm:'local',transactionId:randomUUID(),eventId:randomUUID(),
    amount:order.priceAmount,currency:order.currency,succeededAt,payloadDigest:digest,
  });
  assert.ok(payment.fulfillment?.keyId);
  return {f,query,endpoint,digest,keyId:payment.fulfillment.keyId};
}

register('populated execution migration 022 to 023',async t=>{
  const {f,query,endpoint,digest,keyId}=await paidExecutionUpgradeFixture(t);
  const ids=[];
  for(const dispatched of [false,true]){
    const identity=[randomUUID(),randomUUID(),randomUUID()];
    ids.push(identity[0]);
    const admission=await query('SELECT public.subscription_admit_fixture($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS result',
      [...identity,f.customer,keyId,'f01-model',digest,false,10000,endpoint,false]);
    assert.equal(admission.requestId,identity[0]);
    if(dispatched) assert.ok(await query('SELECT dispatch_id AS result FROM public.subscription_dispatch_fixture($1,$2,$3,$4,$5)',
      [...identity,digest,endpoint]));
  }
  const upgradeTables=(await f.owner.query("SELECT tablename FROM pg_tables WHERE schemaname='public'")).rows.map(r=>r.tablename);
  const after22=await snapshot(f.owner,upgradeTables);
  assert.equal(after22.subscription_executions.length,2);
  assert.equal(after22.subscription_executions.filter(x=>x.row.dispatch_id!==null).length,1);
  const {migrate}=await import('../dist/database/migrate.js');
  await migrateThrough(t,f.owner,23);
  const after23=await snapshot(f.owner,upgradeTables);
  assert.equal(after23.schema_migrations.length,23);
  assert.deepEqual({...after23,schema_migrations:after23.schema_migrations.slice(0,22)},after22);
  assert.equal((await f.owner.query('SELECT 1 FROM public.subscription_execution_outcomes')).rowCount,0);
  const unfinished=await f.owner.query('SELECT status,usage_state,persistence_state FROM public.subscription_execution_usage WHERE request_id=ANY($1)',[ids]);
  assert.deepEqual(unfinished.rows,ids.map(()=>({status:'started',usage_state:null,persistence_state:'awaiting_outcome'})));
  await migrateThrough(t,f.owner,24);
  const after24=await snapshot(f.owner,upgradeTables);
  assert.equal(after24.schema_migrations.length,24);
  assert.deepEqual({...after24,schema_migrations:after24.schema_migrations.slice(0,23)},after23);
  await migrate(f.owner);
  await f.provision(); await f.provision();
  assert.deepEqual((await f.admin.query('SELECT status,usage_state,persistence_state FROM public.subscription_execution_usage WHERE request_id=ANY($1)',[ids])).rows,unfinished.rows);
  assert.equal(f.posts(),0);
});
