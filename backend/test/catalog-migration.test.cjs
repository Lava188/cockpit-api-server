const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,randomBytes,createHash}=require('node:crypto');
const {readFile,readdir}=require('node:fs/promises');
const {database}=require('./helpers.cjs');

const priorMigrations=[
  ['001_initial.sql','b0e2fa94cc09122012c79ff05d07408b36bd5d1406ce6e37f5a4a808a8483ee2'],
  ['002_sources.sql','76f1a37b96f175443b2de0e8b26a01de3dd03bcaa26fb392141bdd78bc19c463'],
  ['003_request_admission.sql','bb96f1fe47b13333687696e9190a079b99298a2646918fcb3ed138131069a02a'],
  ['004_admin_management.sql','139ef9b185cf91839459bfa300aabd4decefe0f47a63ddf9b9ecd43007c3967e'],
  ['005_admin_session_safety.sql','cb50076008f1e6f783a80e754a94a756f3061c0cf142045fd1a75472928274c3']
];

test('006 upgrades a Task 1.2 database without modifying the existing business data',async()=>{
  const db=await database({migrateSchema:false});
  const {migrate}=await import('../dist/database/migrate.js');
  const {pool}=db;
  try {
    await pool.query('CREATE TABLE schema_migrations(version text PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
    for (const [name,checksum] of priorMigrations) {
      // Git checkouts can normalize EOLs. The migration runner checks the exact installed text.
      const sql=await readFile('migrations/'+name,'utf8');
      assert.equal(createHash('sha256').update(sql.replaceAll('\r\n','\n')).digest('hex'),checksum);
      await pool.query(sql);
      await pool.query('INSERT INTO schema_migrations(version,checksum) VALUES($1,$2)',[name,createHash('sha256').update(sql).digest('hex')]);
    }
    const [customer,key,source,assignment,usage]=Array.from({length:5},randomUUID);
    await pool.query("INSERT INTO clients(id,name) VALUES($1,'Existing synthetic customer')",[customer]);
    await pool.query('INSERT INTO api_keys(id,client_id,key_hash,label) VALUES($1,$2,$3,$4)',[key,customer,randomBytes(32).toString('hex'),'Legacy fixture']);
    await pool.query(`INSERT INTO sources(id,name,provider,base_url,source_type,supported_models,credential,nonce,auth_tag,key_version,fingerprint)
      VALUES($1,'Legacy source','mock','http://127.0.0.1:1/v1','MANUAL',ARRAY['legacy-model'],$2,$3,$4,'v1',$5)`,
      [source,randomBytes(16),randomBytes(12),randomBytes(16),randomBytes(32).toString('hex')]);
    await pool.query("INSERT INTO source_assignments(id,client_id,source_id,created_by) VALUES($1,$2,$3,'fixture')",[assignment,customer,source]);
    await pool.query(`INSERT INTO api_requests(id,client_id,api_key_id,endpoint,requested_model,status,source_id,source_assignment_id)
      VALUES($1,$2,$3,'/v1/responses','legacy-model','completed',$4,$5)`,[usage,customer,key,source,assignment]);
    const snapshot=async()=>Object.fromEntries(await Promise.all(['clients','api_keys','sources','source_assignments','api_requests'].map(async table=>[
      table,(await pool.query('SELECT * FROM '+table)).rows[0]
    ])));
    const before=await snapshot();
    const migrationRows=(await pool.query('SELECT * FROM schema_migrations ORDER BY version')).rows;
    await migrate(pool);
    await migrate(pool);
    const after=await snapshot();
    const {policy_type,preferred_entitlement_id,auto_switch,...unchangedKey}=after.api_keys;
    assert.deepEqual({policy_type,preferred_entitlement_id,auto_switch},{
      policy_type:'UNIVERSAL',preferred_entitlement_id:null,auto_switch:true
    });
    const {billing_status,...unchangedRequest}=after.api_requests;
    assert.equal(billing_status,'LEGACY_UNBILLED');
    assert.deepEqual({...after,api_keys:unchangedKey,api_requests:unchangedRequest},before);
    const recorded=(await pool.query('SELECT * FROM schema_migrations ORDER BY version')).rows;
    assert.deepEqual(recorded.slice(0,5),migrationRows);
    assert.deepEqual(recorded.map(r=>r.version),(await readdir('migrations')).filter(n=>/^\d+_/.test(n)).sort());
    for (const table of ['entitlements','products','credit_ledger','credit_reservations']) {
      assert.equal((await pool.query('SELECT count(*) FROM '+table)).rows[0].count,'0');
    }
    await assert.rejects(pool.query("UPDATE api_keys SET policy_type='RESTRICTED',auto_switch=false WHERE id=$1",[key]),{code:'23514'});
    await assert.rejects(pool.query('UPDATE api_keys SET preferred_entitlement_id=$2 WHERE id=$1',[key,randomUUID()]),{code:'23503'});
  } finally {
    await db.close();
  }
});

test('exact charge validates bounded integers and rounds only the combined amount',async()=>{
  const {calculateCharge,exactInteger,MICROCREDITS_PER_CREDIT,MAX_CREDIT_UNITS}=await import('../dist/catalog/credit.js');
  const cost=(inputTokens,outputTokens,inputRateUnits,outputRateUnits)=>
    calculateCharge({inputTokens,outputTokens},{inputRateUnits,outputRateUnits});
  assert.equal(MICROCREDITS_PER_CREDIT,1_000_000n);
  assert.equal(cost('1200000','0','1000000','15'),1_200_000n);
  assert.equal(cost('0','1000001','1000000','2'),3n);
  assert.equal(cost('1','1','500000','500000'),1n);
  assert.equal(cost('1','1','500000','500001'),2n);
  assert.equal(cost('0','0',MAX_CREDIT_UNITS,0n),0n);
  assert.equal(cost('9007199254740993','0','1000000','0').toString(),'9007199254740993');
  assert.equal(cost(MAX_CREDIT_UNITS,0n,'1000000','0'),MAX_CREDIT_UNITS);
  assert.throws(()=>cost(MAX_CREDIT_UNITS,1n,'1000000','1'));
  assert.throws(()=>cost(MAX_CREDIT_UNITS,MAX_CREDIT_UNITS,MAX_CREDIT_UNITS,MAX_CREDIT_UNITS));
  for (const invalid of [null,0,1.5,Infinity,NaN,'-1','1.00','1e3','1\n','+2','abc','9223372036854775808']) {
    assert.throws(()=>exactInteger(invalid),{status:400});
  }
});

const migration006=['006_product_catalog_credit_engine.sql','4645fdaced0e74d48c310682fbb1ae0e790967134d46e1adb18c9f04eec18500'];

async function legacyLedger(pool,entries) {
  await pool.query('CREATE TABLE schema_migrations(version text PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
  for (const [name,checksum] of [...priorMigrations,migration006]) {
    const sql=await readFile('migrations/'+name,'utf8');
    assert.equal(createHash('sha256').update(sql.replaceAll('\r\n','\n')).digest('hex'),checksum);
    await pool.query(sql);
    await pool.query('INSERT INTO schema_migrations(version,checksum) VALUES($1,$2)',[name,createHash('sha256').update(sql).digest('hex')]);
  }
  const {bootstrapAdmin}=await import('../dist/admin/auth.js');
  const actor=(await bootstrapAdmin(pool,'history@example.test','Synthetic-historical-fixture')).id;
  const client=randomUUID();
  await pool.query("INSERT INTO clients(id,name) VALUES($1,'Historical fixture')",[client]);
  const product=(await pool.query("INSERT INTO products(code,name) VALUES('HISTORY','Synthetic history') RETURNING id")).rows[0].id;
  const plan=(await pool.query("INSERT INTO plans(product_id,code,name) VALUES($1,'HIST','Historical plan') RETURNING id",[product])).rows[0].id;
  const model=(await pool.query(`INSERT INTO product_models(product_id,public_model_id,protocol)
    VALUES($1,'historical-model','OPENAI_RESPONSES') RETURNING id`,[product])).rows[0].id;
  const tariff=(await pool.query(`INSERT INTO model_tariffs(product_model_id,version,input_rate_units,output_rate_units)
    VALUES($1,1,0,0) RETURNING id`,[model])).rows[0].id;
  const version=(await pool.query("SELECT catalog_publish_plan($1,100,3600,0,'XTR',$2,$3) AS id",[plan,[model],[tariff]])).rows[0].id;
  const entitlement=(await pool.query(`INSERT INTO entitlements(client_id,plan_version_id,status,starts_at,activated_at,expires_at,
    balance_units,grant_reference,grant_reason,grant_actor,grant_immediate)
    VALUES($1,$2,'ACTIVE',now(),now(),now()+interval '1 hour',$3,'legacy','Legacy fixture',$4,false) RETURNING id`,
    [client,version,entries.at(-1).balance,actor])).rows[0].id;
  for (const entry of entries) {
    const isUsage=entry.event==='USAGE_DEBIT';
    await pool.query(`INSERT INTO credit_ledger(entitlement_id,event_type,delta_units,balance_after_units,operation_reference,
      actor_type,actor_id,reason,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,'Legacy evidence',$8)`,
      [entitlement,entry.event,entry.delta,entry.balance,entry.ref,isUsage?'SYSTEM':'ADMIN',isUsage?null:actor,entry.at]);
  }
  return entitlement;
}

test('007 reconstructs provable 006 ledger history without rewriting original facts',async()=>{
  const db=await database({migrateSchema:false});
  const {migrate}=await import('../dist/database/migrate.js');
  try {
    const id=await legacyLedger(db.pool,[
      {event:'GRANT',delta:100,balance:100,ref:'grant',at:'2026-01-01T00:00:00Z'},
      {event:'ADJUSTMENT',delta:20,balance:120,ref:'later-started',at:'2026-01-01T00:02:00Z'},
      {event:'USAGE_DEBIT',delta:-6,balance:114,ref:'earlier-started',at:'2026-01-01T00:01:00Z'}
    ]);
    const before=(await db.pool.query('SELECT * FROM credit_ledger WHERE entitlement_id=$1 ORDER BY id',[id])).rows;
    const prior=(await db.pool.query('SELECT * FROM schema_migrations ORDER BY version')).rows;
    await migrate(db.pool);
    await migrate(db.pool);
    const after=(await db.pool.query('SELECT * FROM credit_ledger WHERE entitlement_id=$1 ORDER BY id',[id])).rows;
    assert.deepEqual(after.map(({entry_no,...row})=>row),before);
    assert.deepEqual((await db.pool.query('SELECT * FROM schema_migrations ORDER BY version')).rows.slice(0,6),prior);
    const sequence=(await db.pool.query('SELECT entry_no,operation_reference FROM credit_ledger WHERE entitlement_id=$1 ORDER BY entry_no',[id])).rows;
    assert.deepEqual(sequence.map(row=>[row.entry_no,row.operation_reference]),[['1','grant'],['2','later-started'],['3','earlier-started']]);
    await assert.rejects(db.pool.query('UPDATE credit_ledger SET entry_no=5 WHERE entitlement_id=$1',[id]),{code:'23514'});
  } finally { await db.close(); }
});

test('authenticated Ledger HTTP pages follow migrated accounting order when historical timestamps disagree',async()=>{
  const db=await database({migrateSchema:false});
  let app;
  try {
    const {pool}=db;
    const id=await legacyLedger(pool,[
      {event:'GRANT',delta:100,balance:100,ref:'grant',at:'2026-01-01T00:00:00Z'},
      {event:'ADJUSTMENT',delta:-20,balance:80,ref:'later-timestamp',at:'2026-01-01T00:02:00Z'},
      {event:'USAGE_DEBIT',delta:-30,balance:50,ref:'earlier-timestamp',at:'2026-01-01T00:01:00Z'}
    ]);
    const {client_id:customer}=(await pool.query('SELECT client_id FROM entitlements WHERE id=$1',[id])).rows[0];
    const otherCustomer=randomUUID();
    await pool.query("INSERT INTO clients(id,name) VALUES($1,'Other historical customer')",[otherCustomer]);
    const {migrate}=await import('../dist/database/migrate.js');
    await migrate(pool);

    const password=randomBytes(24).toString('hex');
    await pool.query(`CREATE ROLE gateway_runtime LOGIN NOINHERIT PASSWORD '${password}';
      CREATE ROLE source_admin LOGIN NOINHERIT PASSWORD '${password}';`);
    for (const script of ['least-privilege.sql','source-admin-privileges.sql']) {
      await pool.query(await readFile('deploy/'+script,'utf8'));
    }
    const roleUrl=role=>{
      const url=new URL(db.url);
      url.username=role;
      url.password=password;
      return url.href;
    };
    Object.assign(process.env,{
      DATABASE_URL:roleUrl('gateway_runtime'),ADMIN_DATABASE_URL:roleUrl('source_admin'),NODE_ENV:'test',
      UPSTREAM_BASE_URL:'http://127.0.0.1:1/v1',UPSTREAM_API_KEY:'synthetic-history-upstream',
      API_KEY_HASH_SECRET:'synthetic-history-hmac-secret-for-tests-only',SOURCE_INTERNAL_ENDPOINTS:'[]',ALLOWED_MODELS:'historical-model'
    });
    const {createApp}=await import('../dist/application.js');
    app=await createApp();
    await app.listen(0,'127.0.0.1');
    const base=await app.getUrl();
    const login=await fetch(base+'/admin/auth/login',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({login:'history@example.test',password:'Synthetic-historical-fixture'})
    });
    assert.equal(login.status,201);
    const {token}=await login.json();
    const headers={Authorization:'Bearer '+token};
    const pathFor=client=>'/admin/customers/'+client+'/entitlements/'+id;
    const path=pathFor(customer);
    const get=async route=>{
      const response=await fetch(base+route,{headers});
      assert.equal(response.status,200);
      return response.json();
    };

    const {data}=await get(path+'/ledger');
    assert.deepEqual(data.map(row=>row.entry_no),['3','2','1']);
    assert.deepEqual(data.map(row=>[row.event_type,row.created_at,row.delta_units,row.balance_after_units]),[
      ['USAGE_DEBIT','2026-01-01T00:01:00.000Z','-30','50'],
      ['ADJUSTMENT','2026-01-01T00:02:00.000Z','-20','80'],
      ['GRANT','2026-01-01T00:00:00.000Z','100','100']
    ]);
    for (const [offset,entryNo,balance] of [[0,'3','50'],[1,'2','80']]) {
      const page=await get(path+'/ledger?limit=1&offset='+offset);
      assert.deepEqual(page.data.map(row=>[row.entry_no,row.balance_after_units]),[[entryNo,balance]]);
    }
    let running=0n;
    for (const row of data.toReversed()) {
      running+=BigInt(row.delta_units);
      assert.equal(row.balance_after_units,String(running));
    }
    assert.equal((await get(path)).balance_units,data[0].balance_after_units);
    assert.equal((await fetch(base+pathFor(otherCustomer)+'/ledger',{headers})).status,404);
    assert.equal((await fetch(base+path+'/ledger')).status,401);
    await assert.rejects(pool.query('UPDATE credit_ledger SET entry_no=4 WHERE id=$1',[data[0].id]),{code:'23514'});
    await assert.rejects(pool.query('DELETE FROM credit_ledger WHERE id=$1',[data[0].id]),{code:'23514'});
    assert.deepEqual((await get(path+'/ledger')).data,data);
  } finally {
    try { await app?.close(); }
    finally { await db.close(); }
  }
});

test('007 fails atomically when legacy balances do not identify the next accounting entry',async()=>{
  const db=await database({migrateSchema:false});
  const {migrate}=await import('../dist/database/migrate.js');
  try {
    const id=await legacyLedger(db.pool,[
      {event:'GRANT',delta:100,balance:100,ref:'grant',at:'2026-01-01T00:00:00Z'},
      {event:'ADJUSTMENT',delta:10,balance:110,ref:'cycle-a',at:'2026-01-01T00:01:00Z'},
      {event:'ADJUSTMENT',delta:-10,balance:100,ref:'cycle-b',at:'2026-01-01T00:02:00Z'},
      {event:'ADJUSTMENT',delta:20,balance:120,ref:'other',at:'2026-01-01T00:03:00Z'}
    ]);
    const before=(await db.pool.query('SELECT * FROM credit_ledger ORDER BY id')).rows;
    await assert.rejects(migrate(db.pool),/Cannot verify historical Credit Ledger order/);
    assert.deepEqual((await db.pool.query('SELECT * FROM credit_ledger ORDER BY id')).rows,before);
    assert.equal((await db.pool.query("SELECT count(*) FROM schema_migrations WHERE version LIKE '007%'")).rows[0].count,'0');
    await assert.rejects(db.pool.query('DELETE FROM credit_ledger WHERE entitlement_id=$1',[id]),{code:'23514'});
  } finally { await db.close(); }
});
