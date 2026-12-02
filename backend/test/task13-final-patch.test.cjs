const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createServer}=require('node:http');
const {readFile}=require('node:fs/promises');
const {randomBytes}=require('node:crypto');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {database}=require('./helpers.cjs');

const run=promisify(execFile);

async function observe(query,reason) {
  const timeout=Date.now()+7000;
  do {
    if (await query()) return;
    await new Promise(resolve=>setTimeout(resolve,10));
  } while (Date.now()<timeout);
  assert.fail(reason);
}

test('Task 1.3 Final Patch financial integrity, policy and lock coordination',async t=>{
  let upstreamCalls=0;
  let app,db;
  const upstream=createServer(async (request,response)=>{
    for await (const _ of request) {}
    upstreamCalls++;
    response.setHeader('Content-Type','application/json');
    response.end('{"id":"synthetic-response","status":"completed","output":[],"usage":{"input_tokens":1,"output_tokens":1,"total_tokens":2}}');
  });
  await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{
    try { await app?.close(); }
    finally {
      try { await db?.close(); }
      finally { upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve)); }
    }
  });
  const origin='http://127.0.0.1:'+upstream.address().port;
  const stableBase=origin+'/stable/v1', removedBase=origin+'/removed/v1';
  const policy=bases=>JSON.stringify(bases.map(baseUrl=>({baseUrl,addresses:['127.0.0.1']})));
  Object.assign(process.env,{
    UPSTREAM_BASE_URL:stableBase,UPSTREAM_API_KEY:'synthetic-final-patch-upstream',ALLOWED_MODELS:'up-model',
    API_KEY_HASH_SECRET:'synthetic-final-patch-hmac-secret-with-enough-bytes',RATE_LIMIT_RPM:'1000',
    ADMIN_LOGIN_LIMIT:'100',NODE_ENV:'test'
  });
  db=await database();
  const {pool}=db;
  const sourceAdminUrl=new URL(db.url);
  sourceAdminUrl.username='source_admin';
  sourceAdminUrl.password=randomBytes(24).toString('hex');
  await pool.query(`CREATE ROLE source_admin LOGIN NOINHERIT PASSWORD '${sourceAdminUrl.password}'`);
  await pool.query(await readFile('deploy/source-admin-privileges.sql','utf8'));
  Object.assign(process.env,{ADMIN_DATABASE_URL:sourceAdminUrl.href,SOURCE_ADMIN_DATABASE_URL:sourceAdminUrl.href,
    SOURCE_INTERNAL_ENDPOINTS:policy([stableBase,removedBase])});
  const {bootstrapAdmin}=await import('../dist/admin/auth.js');
  const login='task13-final@example.test',password='Synthetic-Task-13-Final';
  const actor=(await bootstrapAdmin(pool,login,password)).id;
  const {createApp}=await import('../dist/application.js');
  const {CreditEngine}=await import('../dist/catalog/credit.js');
  const {PackageSelectionService}=await import('../dist/catalog/selection.js');
  const engine=new CreditEngine(pool);

  let base,token;
  async function start() {
    app=await createApp();
    await app.listen(0,'127.0.0.1');
    base=await app.getUrl();
  }
  await start();

  async function request(method,path,body,auth=token) {
    const response=await fetch(base+path,{method,headers:{Authorization:'Bearer '+auth,'Content-Type':'application/json'},
      ...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:response.status,body:await response.json()};
  }
  async function http(method,path,body,expected=method==='POST'?201:200,auth=token) {
    const result=await request(method,path,body,auth);
    assert.equal(result.status,expected,method+' '+path);
    return result.body;
  }
  token=(await http('POST','/admin/auth/login',{login,password})).token;
  const product=await http('POST','/admin/products',{code:'FINAL',name:'Final Patch'});
  const model=await http('POST','/admin/products/'+product.id+'/models',{protocol:'OPENAI_RESPONSES',publicModelId:'final-model'});
  const tariff=await http('POST','/admin/products/'+product.id+'/models/'+model.id+'/tariffs',{
    version:1,inputRateUnits:'0',outputRateUnits:'0'
  });
  const plan=await http('POST','/admin/products/'+product.id+'/plans',{code:'FINAL',name:'Final Patch'});
  const version=await http('POST','/admin/plans/'+plan.id+'/versions',{
    creditUnits:'100',durationSeconds:3600,priceAmount:'1',currency:'XTR',
    modelRights:[{productModelId:model.id,tariffId:tariff.id}]
  });

  const customer=name=>http('POST','/admin/customers',{name});
  const customerPath=client=>'/admin/customers/'+client.id;
  const assignmentPath=(client,assignment)=>customerPath(client)+'/sources'+(assignment?'/'+assignment.id:'');
  const entPath=(client,ent)=>customerPath(client)+'/entitlements'+(ent?'/'+ent.id:'');
  const sourceBody=(name,baseUrl=stableBase)=>({name,baseUrl,provider:'mock',apiKey:'synthetic-final-'+name,models:['up-model']});
  const source=(name,baseUrl)=>http('POST','/admin/sources',sourceBody(name,baseUrl));
  const mappingPath=src=>'/admin/sources/'+src.id+'/model-mappings';
  const map=src=>http('POST',mappingPath(src),{productModelId:model.id,upstreamModelId:'up-model'});
  const assign=(client,src,priority)=>http('POST',assignmentPath(client),{sourceId:src.id,priority});
  const grant=(client,ref,activate=false,expected=201)=>http('POST',entPath(client),{
    planVersionId:version.id,operationReference:ref,reason:'Synthetic financial fixture',activate
  },expected);
  const activate=(client,ent,expected=201)=>http('POST',entPath(client,ent)+'/activate',{},expected);
  const reserve=(ent,ref,units)=>engine.reserveCredit(ent.id,ref,model.id,tariff.id,units);
  const detail=(client,ent)=>http('GET',entPath(client,ent));
  const select=(client,key)=>app.get(PackageSelectionService).select({
    customerId:client.id,apiKeyId:key.id,publicModelId:model.public_model_id,cost:{requiredUnits:1n}
  });
  const adjust=(client,ent,ref,delta)=>http('POST',entPath(client,ent)+'/adjustments',{
    operationReference:ref,deltaUnits:String(delta),reason:'Synthetic adjustment'
  });
  const ledger=(client,ent,query='')=>http('GET',entPath(client,ent)+'/ledger'+query);
  const audit=async(action,id)=>(await pool.query('SELECT count(*)::int AS n FROM admin_audit_logs WHERE action=$1 AND target_id=$2',
    [action,id])).rows[0].n;
  const cli=(...args)=>run(process.execPath,['dist/cli.js',...args],{env:{...process.env},windowsHide:true,timeout:10000});
  const waits=(pattern,count=1)=>observe(async()=>{
    const result=await pool.query(`SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE $1`,[pattern]);
    return result.rows[0].n>=count;
  },'PostgreSQL did not observe lock wait on '+pattern);
  async function barrier(sql,args,check) {
    const blocker=await pool.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query(sql,args);
      await check(blocker);
    } finally { await blocker.query('ROLLBACK');blocker.release(); }
  }
  const sourceLock='SELECT id FROM sources WHERE id=$1 FOR UPDATE';
  const financeCustomer=await customer('Finance');
  const financeSource=await source('Finance-source');
  await map(financeSource);
  await assign(financeCustomer,financeSource);

  await t.test('accounting sequence follows row-lock mutation order, not BEGIN order',async()=>{
    const ent=await grant(financeCustomer,'sequence',true);
    await barrier('SELECT transaction_timestamp()',[],async early=>{
      await adjust(financeCustomer,ent,'late-tx-first-write',20);
      const evidence=await early.query(`SELECT transaction_timestamp()<created_at AS earlier
        FROM credit_ledger WHERE entitlement_id=$1 AND operation_reference='late-tx-first-write'`,[ent.id]);
      assert.equal(evidence.rows[0].earlier,true);
      await early.query('SELECT catalog_adjust($1,$2,$3,$4,$5,$6)',[
        financeCustomer.id,ent.id,'early-tx-second-write',-5,'Synthetic adjustment',actor
      ]);
      await early.query('COMMIT');
    });
    await reserve(ent,'sequence-use',6n);
    await engine.settleReservation('sequence-use',6n);
    await adjust(financeCustomer,ent,'early-tx-second-write',-5);
    await engine.settleReservation('sequence-use',6n);
    const {data}=await ledger(financeCustomer,ent);
    assert.deepEqual(data.map(row=>[row.entry_no,row.event_type,row.operation_reference]),[
      ['4','USAGE_DEBIT','sequence-use'],['3','ADJUSTMENT','early-tx-second-write'],
      ['2','ADJUSTMENT','late-tx-first-write'],['1','GRANT','sequence']
    ]);
    assert.equal((await ledger(financeCustomer,ent,'?limit=1&offset=1')).data[0].entry_no,'3');
    let reconstructed=0n;
    for (const row of data.toReversed()) {
      reconstructed+=BigInt(row.delta_units);
      assert.equal(row.balance_after_units,String(reconstructed));
    }
    assert.equal((await detail(financeCustomer,ent)).balance_units,String(reconstructed));
  });

  await t.test('lifecycle and availability agree in list and detail through holds, debits and adjustments',async()=>{
    const ent=await grant(financeCustomer,'availability');
    const states=async(lifecycle,availability,posted,held)=>{
      const list=(await http('GET',entPath(financeCustomer))).data.find(row=>row.id===ent.id);
      const projection=row=>[row.lifecycle_condition,row.credit_availability,row.balance_units,row.reserved_units];
      assert.deepEqual(projection(list),[lifecycle,availability,String(posted),String(held)]);
      assert.deepEqual(projection(await detail(financeCustomer,ent)),projection(list));
    };
    await states('PENDING_ACTIVATION','INELIGIBLE',0,0);
    await assert.rejects(reserve(ent,'pending-no-credit',1n),{code:'23514'});
    await activate(financeCustomer,ent);
    await states('ACTIVE','AVAILABLE',100,0);
    await reserve(ent,'full-release',100n);
    await states('ACTIVE','FULLY_RESERVED',100,100);
    await assert.rejects(reserve(ent,'fully-held-credit',1n),{code:'23514'});
    await engine.releaseReservation('full-release');
    await states('ACTIVE','AVAILABLE',100,0);
    await reserve(ent,'partial-settle',80n);
    await states('ACTIVE','AVAILABLE',100,80);
    await engine.settleReservation('partial-settle',30n);
    await states('ACTIVE','AVAILABLE',70,0);
    await reserve(ent,'full-settle',70n);
    await engine.settleReservation('full-settle',70n);
    await states('EXHAUSTED','NO_CREDIT',0,0);
    await adjust(financeCustomer,ent,'restore-exhausted',25);
    await states('ACTIVE','AVAILABLE',25,0);
    await pool.query(`UPDATE entitlements SET starts_at=starts_at-interval '2 hours',
      activated_at=activated_at-interval '2 hours',expires_at=expires_at-interval '2 hours' WHERE id=$1`,[ent.id]);
    await states('EXPIRED','INELIGIBLE',25,0);
    await assert.rejects(reserve(ent,'expired-has-balance',1n),{code:'23514'});
    await http('POST',entPath(financeCustomer,ent)+'/revoke',{reason:'Synthetic revoke'});
    await states('REVOKED','INELIGIBLE',25,0);
    await assert.rejects(reserve(ent,'revoked-has-balance',1n),{code:'23514'});
  });

  await pool.query(`CREATE FUNCTION test_final_fail_insert() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'Synthetic final patch failure'; END; $$`);
  for (const [label,table,condition] of [
    ['GRANT ledger','credit_ledger',"NEW.event_type='GRANT'"],
    ['activation Audit','admin_audit_logs',"NEW.action='ENTITLEMENT_ACTIVATE'"]
  ]) {
    await t.test(label+' failure rolls back activation dates, credit and audit',async()=>{
      const ent=await grant(financeCustomer,'rollback-'+table);
      await pool.query(`CREATE TRIGGER test_final_failure BEFORE INSERT ON ${table} FOR EACH ROW
        WHEN (${condition}) EXECUTE FUNCTION test_final_fail_insert()`);
      try {
        await activate(financeCustomer,ent,503);
        const out=await detail(financeCustomer,ent);
        assert.deepEqual([out.status,out.balance_units,out.reserved_units,out.starts_at,out.activated_at,out.expires_at],
          ['PENDING_ACTIVATION','0','0',null,null,null]);
        assert.equal((await ledger(financeCustomer,ent)).data.length,0);
        assert.equal(await audit('ENTITLEMENT_ACTIVATE',ent.id),0);
        assert.deepEqual(await engine.checkConsistency(ent.id),{balance_matches:true,reservations_match:true});
      } finally { await pool.query('DROP TRIGGER test_final_failure ON '+table); }
      assert.equal((await activate(financeCustomer,ent)).balance_units,'100');
      assert.equal((await ledger(financeCustomer,ent)).data[0].entry_no,'1');
    });
  }

  await t.test('USAGE_DEBIT ledger failure keeps a hold and allows one clean retry',async()=>{
    const ent=await grant(financeCustomer,'rollback-settle',true);
    await reserve(ent,'rollback-hold',80n);
    await pool.query(`CREATE TRIGGER test_final_failure BEFORE INSERT ON credit_ledger FOR EACH ROW
      WHEN (NEW.event_type='USAGE_DEBIT') EXECUTE FUNCTION test_final_fail_insert()`);
    try {
      await assert.rejects(engine.settleReservation('rollback-hold',50n),{code:'P0001'});
      const out=await detail(financeCustomer,ent);
      assert.deepEqual([out.balance_units,out.reserved_units,out.available_units],['100','80','20']);
      const reservation=await reserve(ent,'rollback-hold',80n);
      assert.deepEqual([reservation.status,reservation.settled_units,reservation.settled_at,reservation.released_at],
        ['HELD',null,null,null]);
      assert.deepEqual((await ledger(financeCustomer,ent)).data.map(row=>row.event_type),['GRANT']);
      assert.deepEqual(await engine.checkConsistency(ent.id),{balance_matches:true,reservations_match:true});
    } finally { await pool.query('DROP TRIGGER test_final_failure ON credit_ledger'); }
    assert.equal((await engine.settleReservation('rollback-hold',50n)).status,'SETTLED');
    assert.equal((await engine.settleReservation('rollback-hold',50n)).status,'SETTLED');
    const out=await detail(financeCustomer,ent);
    assert.deepEqual([out.balance_units,out.reserved_units],['50','0']);
    assert.deepEqual((await ledger(financeCustomer,ent)).data.map(row=>[row.entry_no,row.event_type]),[['2','USAGE_DEBIT'],['1','GRANT']]);
    assert.deepEqual(await engine.checkConsistency(ent.id),{balance_matches:true,reservations_match:true});
  });

  async function expireWhileWaiting(blocker,source) {
    const {rows}=await blocker.query(`UPDATE sources SET expires_at=clock_timestamp()+interval '100 milliseconds'
      WHERE id=$1 RETURNING expires_at::text`,[source.id]);
    await observe(async()=>{
      const now=await blocker.query('SELECT clock_timestamp()>=$1::timestamptz AS expired',[rows[0].expires_at]);
      return now.rows[0].expired;
    },'database clock did not cross expiry while Source row was locked');
  }

  await t.test('assignment rechecks expiry after waiting for the Source row',async()=>{
    const client=await customer('Expiring assignment');
    const src=await source('will-expire-assign');
    await barrier(sourceLock,[src.id],async blocker=>{
      const pending=request('POST',assignmentPath(client),{sourceId:src.id});
      await waits('SELECT id FROM sources%FOR UPDATE');
      await expireWhileWaiting(blocker,src);
      await blocker.query('COMMIT');
      assert.equal((await pending).status,409);
    });
    assert.equal((await http('GET',assignmentPath(client))).data.length,0);
  });

  await t.test('assignment rechecks expiry after an in-flight end blocks the unique insert',async()=>{
    const client=await customer('Assignment after end');
    const src=await source('expire-at-insert');
    const old=await assign(client,src);
    const {rows}=await pool.query(`UPDATE sources SET expires_at=clock_timestamp()+interval '1 second'
      WHERE id=$1 RETURNING expires_at::text`,[src.id]);
    await barrier(`UPDATE source_assignments SET ended_at=clock_timestamp(),ended_by='fixture' WHERE id=$1`,[old.id],async blocker=>{
      const pending=request('POST',assignmentPath(client),{sourceId:src.id});
      await waits('INSERT INTO source_assignments%');
      await observe(async()=>{
        const result=await blocker.query('SELECT clock_timestamp()>=$1::timestamptz AS expired',[rows[0].expires_at]);
        return result.rows[0].expired;
      },'Source did not expire while the unique insert was blocked');
      await blocker.query('COMMIT');
      assert.equal((await pending).status,409);
    });
    const assignments=(await http('GET',assignmentPath(client))).data;
    assert.equal(assignments.length,1);
    assert.ok(assignments[0].ended_at);
  });

  await t.test('expired replacement rolls back original assignment and success audit',async()=>{
    const client=await customer('Expiring replacement');
    const previous=await source('previous-stays');
    const old=await assign(client,previous);
    const src=await source('will-expire-replace');
    const replacements=async()=>(await pool.query(`SELECT count(*)::int AS n FROM admin_audit_logs
      WHERE action='source.replace' AND metadata->>'previousAssignmentId'=$1`,[old.id])).rows[0].n;
    const audits=await replacements();
    await barrier(sourceLock,[src.id],async blocker=>{
      const pending=request('POST',assignmentPath(client,old)+'/replace',{sourceId:src.id});
      await waits('SELECT id FROM sources%FOR UPDATE');
      await expireWhileWaiting(blocker,src);
      await blocker.query('COMMIT');
      assert.equal((await pending).status,409);
    });
    const assignments=(await http('GET',assignmentPath(client))).data;
    assert.deepEqual(assignments.map(row=>[row.id,row.ended_at]),[[old.id,null]]);
    assert.equal(await replacements(),audits);
  });

  await t.test('natural expiry during a lock wait permits repair of already lost coverage',async()=>{
    const client=await customer('Natural expiry');
    const previous=await source('naturally-expires-old');
    const src=await source('repair-new');
    await map(previous);
    const old=await assign(client,previous);
    const ent=await grant(client,'natural-expiry',true);
    assert.equal(ent.model_rights[0].hasSourceCoverage,true);
    await barrier(sourceLock,[src.id],async blocker=>{
      const pending=request('POST',assignmentPath(client,old)+'/replace',{sourceId:src.id});
      await waits('SELECT id FROM sources%FOR UPDATE');
      await expireWhileWaiting(blocker,previous);
      await blocker.query('COMMIT');
      assert.equal((await pending).status,201);
    });
    assert.equal((await detail(client,ent)).model_rights[0].hasSourceCoverage,false);
  });

  await t.test('HTTP assign commits before waiting activation rechecks coverage',async()=>{
    const client=await customer('Assign then activate');
    const src=await source('assign-before-activate');
    await map(src);
    const ent=await grant(client,'assign-pending');
    await barrier(sourceLock,[src.id],async blocker=>{
      const assigned=request('POST',assignmentPath(client),{sourceId:src.id});
      await waits('SELECT id FROM sources%FOR UPDATE');
      const activated=request('POST',entPath(client,ent)+'/activate',{});
      await waits('SELECT public.catalog_activate%');
      await blocker.query('COMMIT');
      assert.deepEqual((await Promise.all([assigned,activated])).map(r=>r.status),[201,201]);
    });
  });

  await t.test('HTTP import-and-assign and activation coordinate without advisory inversion',async()=>{
    const ent=await grant(financeCustomer,'import-with-activation');
    await pool.query(`CREATE FUNCTION test_wait_import() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN PERFORM pg_advisory_xact_lock(725190141); RETURN NEW; END; $$;
      CREATE TRIGGER test_wait_import BEFORE INSERT ON sources FOR EACH ROW
      WHEN (NEW.name='import-while-activation') EXECUTE FUNCTION test_wait_import()`);
    try {
      await barrier('SELECT pg_advisory_xact_lock(725190141)',[],async blocker=>{
        const imported=request('POST',assignmentPath(financeCustomer)+'/import-and-assign',sourceBody('import-while-activation'));
        await waits('INSERT INTO sources%');
        const activated=request('POST',entPath(financeCustomer,ent)+'/activate',{});
        await waits('SELECT public.catalog_activate%');
        await blocker.query('COMMIT');
        assert.deepEqual((await Promise.all([imported,activated])).map(r=>r.status),[201,201]);
      });
    } finally { await pool.query('DROP TRIGGER test_wait_import ON sources; DROP FUNCTION test_wait_import()'); }
  });

  await t.test('trusted CLI assign competes safely with same-Source HTTP replacement',async()=>{
    const client=await customer('Same Source');
    const src=await source('same-source-replace');
    await map(src);
    const old=await assign(client,src);
    const ent=await grant(client,'same-source-package',true);
    await barrier(sourceLock,[src.id],async blocker=>{
      const duplicate=cli('source-assign',client.id,src.id).then(()=>null,error=>error);
      await waits('SELECT id FROM sources%FOR UPDATE');
      const replaced=request('POST',assignmentPath(client,old)+'/replace',{sourceId:src.id});
      await waits('SELECT id,name,active%FOR NO KEY UPDATE');
      await blocker.query('COMMIT');
      const [failure,success]=await Promise.all([duplicate,replaced]);
      assert.equal(failure?.code,1);
      assert.match(failure.stderr,/Command failed/);
      assert.equal(success.status,201);
      const rows=(await http('GET',assignmentPath(client))).data;
      assert.ok(rows.find(row=>row.id===old.id).ended_at);
      assert.ok(rows.some(row=>row.id===success.body.id && row.source_id===src.id && row.ended_at===null));
    });
    assert.equal((await detail(client,ent)).model_rights[0].hasSourceCoverage,true);
  });

  await t.test('mapping mutation and activation serialize without losing covered models',async()=>{
    const ent=await grant(financeCustomer,'mapping-with-activation');
    await barrier('SELECT pg_advisory_xact_lock(725190133)',[],async blocker=>{
      const edited=request('PATCH',mappingPath(financeSource)+'/'+model.id,{active:false});
      const activated=request('POST',entPath(financeCustomer,ent)+'/activate',{});
      await waits('SELECT public.catalog_set_mapping%');
      await waits('SELECT public.catalog_activate%');
      await blocker.query('COMMIT');
      assert.deepEqual((await Promise.all([edited,activated])).map(r=>r.status),[409,201]);
    });
  });

  await t.test('pending Entitlement denies Gateway while activation waits, then permits billed admission',async()=>{
    const client=await customer('Gateway overlap');
    const src=await source('gateway-overlap');
    await map(src);
    await assign(client,src);
    const pending=await grant(client,'gateway-and-activation');
    const key=await http('POST',customerPath(client)+'/api-keys',{});
    const calls=upstreamCalls;
    await barrier(sourceLock,[src.id],async blocker=>{
      const activated=request('POST',entPath(client,pending)+'/activate',{});
      const admitted=request('POST','/v1/responses',{input:'Synthetic text',model:'up-model'},key.apiKey);
      await waits('SELECT public.catalog_activate%');
      assert.equal((await admitted).status,503);
      await blocker.query('COMMIT');
      assert.equal((await activated).status,201);
      assert.equal((await request('POST','/v1/responses',{model:'up-model',input:'Synthetic text'},key.apiKey)).status,503); // Public model identity is mandatory.
      assert.equal((await request('POST','/v1/responses',{model:model.public_model_id,input:'Synthetic text'},key.apiKey)).status,200);
    });
    assert.equal(upstreamCalls,calls+1);
    assert.deepEqual((await ledger(client,pending)).data.map(row=>row.event_type),['GRANT']);
  });

  for (const action of ['end','disable']) {
    await t.test('security '+action+' remains possible during coverage activation',async()=>{
      const client=await customer('Security '+action);
      const src=await source('security-'+action);
      await map(src);
      const assignment=await assign(client,src);
      const pending=await grant(client,'security-pending-'+action);
      const operation=action==='end' ? assignmentPath(client,assignment)+'/end' : '/admin/sources/'+src.id+'/disable';
      await barrier('SELECT pg_advisory_xact_lock(725190133)',[],async blocker=>{
        const security=request('POST',operation,{});
        await waits('SELECT pg_advisory_xact_lock(725190133)');
        const activated=request('POST',entPath(client,pending)+'/activate',{});
        await waits('SELECT public.catalog_activate%');
        await blocker.query('COMMIT');
        assert.deepEqual((await Promise.all([security,activated])).map(r=>r.status),[201,409]);
      });
      const after=await detail(client,pending);
      assert.equal(after.model_rights[0].hasSourceCoverage,false);
      assert.equal(after.balance_units,'0');
    });
  }

  await t.test('a restarted policy applies to activation, selection, coverage, mappings and HTTP/CLI assignments',async()=>{
    const client=await customer('Removed endpoint');
    const src=await source('policy-original',removedBase);
    const unused=await source('policy-unassigned',removedBase);
    const fallback=await source('policy-fallback',stableBase);
    await map(src);
    await map(unused);
    await map(fallback);
    const old=await assign(client,src,1);
    const active=await grant(client,'policy-active',true);
    const pending=await grant(client,'policy-pending');
    const key=await http('POST',customerPath(client)+'/api-keys',{});
    assert.equal((await select(client,key)).sourceId,src.id);
    const calls=upstreamCalls;
    await app.close();
    app=undefined;
    process.env.SOURCE_INTERNAL_ENDPOINTS=policy([stableBase]);
    await start();

    await activate(client,pending,409);
    const after=await detail(client,pending);
    assert.deepEqual([after.status,after.activated_at,after.expires_at,after.balance_units,after.model_rights[0].hasSourceCoverage],
      ['PENDING_ACTIVATION',null,null,'0',false]);
    assert.equal((await ledger(client,pending)).data.length,0);
    await grant(client,'policy-immediate-fails',true,409);
    assert.ok(!(await http('GET',entPath(client))).data.some(row=>row.grant_reference==='policy-immediate-fails'));
    assert.equal((await select(client,key)).reason,'NO_ELIGIBLE_PACKAGE');
    assert.equal((await detail(client,active)).model_rights[0].hasSourceCoverage,false);
    assert.equal((await activate(client,active)).expires_at,active.expires_at);
    assert.equal((await grant(client,'policy-active',true)).id,active.id);
    assert.equal(await audit('ENTITLEMENT_ACTIVATE',active.id),1);
    assert.equal((await ledger(client,active)).data.length,1);
    assert.equal((await detail(client,active)).balance_units,'100');

    await http('POST',assignmentPath(client),{sourceId:unused.id},409);
    await http('POST',assignmentPath(client,old)+'/replace',{sourceId:unused.id},409);
    await assert.rejects(cli('source-assign',client.id,unused.id),{code:1});
    await assert.rejects(cli('source-replace',old.id,unused.id),{code:1});
    assert.equal((await http('GET','/admin/sources/'+unused.id)).available,false);
    assert.equal(JSON.parse((await cli('source-list')).stdout).find(row=>row.id===unused.id).available,false);
    assert.ok(!(await http('GET','/admin/sources?available=true')).data.some(row=>row.id===unused.id));
    await http('PATCH',mappingPath(src)+'/'+model.id,{active:true},400);

    const approved=await cli('source-assign',client.id,fallback.id,'50');
    const approvedId=JSON.parse(approved.stdout).id;
    assert.equal((await select(client,key)).sourceId,fallback.id);
    assert.equal((await http('PATCH',mappingPath(src)+'/'+model.id,{active:false})).active,false);
    assert.equal((await detail(client,active)).model_rights[0].hasSourceCoverage,true);
    assert.equal((await activate(client,pending)).balance_units,'100');
    await http('POST',assignmentPath(client,{id:approvedId})+'/replace',{sourceId:unused.id},409);
    assert.equal((await select(client,key)).assignmentId,approvedId);
    const replaced=await cli('source-replace',approvedId,fallback.id);
    assert.equal((await select(client,key)).assignmentId,JSON.parse(replaced.stdout).id);
    assert.equal(upstreamCalls,calls);
  });
});
