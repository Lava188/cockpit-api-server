
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {randomBytes,randomUUID,createHash}=require('node:crypto');
const {createServer}=require('node:http');
const {readFile}=require('node:fs/promises');
const {Pool}=require('pg');
const {database}=require('./helpers.cjs');
const {historicalSource}=require('./historical-source-fixture.cjs');

const minutes=seconds=>new Date(Date.now()+seconds*1000).toISOString();
const categories=['IDENTITY','INDEPENDENCE','PRODUCT_TIER','MODEL_MAPPINGS',
  'AGENT_CAPABILITY','ALLOWANCE_RESET','SOURCE_VALIDITY','COMMERCIAL_AUTHORIZATION'];
const exposureSql='SELECT public.commerce_expose_fixture($1,$2,$3,$4,$5) AS result';
const cancelSql='SELECT public.commerce_cancel_fixture($1,$2,$3) AS result';
const checkoutSql='SELECT public.commerce_checkout_fixture($1,$2,$3,$4) AS result';
const expireSql='SELECT public.commerce_expire_fixture($1) AS result';
const reconcileSql='SELECT public.commerce_reconcile_fixture($1,$2,$3) AS result';
const trace=(record)=>{
  if(process.env.TNS_COMMERCE_TEST_TRACE==='1') console.log(JSON.stringify(record));
};

test('Task C inventory, reservation and expiration on real restricted PostgreSQL',async t=>{
  let app,db,posts=0;
  const pools=[];
  const upstream=createServer((req,res)=>{if(req.method==='POST')posts++;res.end('{}');});
  await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{
    try {await app?.close();}
    finally {
      try {await Promise.all(pools.map(pool=>pool.end()));await db?.close();}
      finally {upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve));}
    }
  });
  const endpoint='http://127.0.0.1:'+upstream.address().port+'/v1';
  const endpoints=[endpoint];
  Object.assign(process.env,{NODE_ENV:'test',UPSTREAM_BASE_URL:endpoint,UPSTREAM_API_KEY:'synthetic-commerce-provider',
    API_KEY_HASH_SECRET:'synthetic-commerce-auth-of-sufficient-length',ALLOWED_MODELS:'commerce-upstream',
    RATE_LIMIT_RPM:'10000',ADMIN_LOGIN_LIMIT:'100'});
  db=await database({provisionRuntime:false});
  const owner=db.pool;
  const value=async(sql,args=[],pool=owner)=>(await pool.query(sql,args)).rows[0]?.result;
  const password=randomBytes(24).toString('hex');
  for(const role of ['source_admin','gateway_runtime','commerce_fixture','commerce_public'])
    await owner.query("CREATE ROLE "+role+" LOGIN NOINHERIT PASSWORD '"+password+"'");
  for(let n=0;n<2;n++) for(const script of ['least-privilege.sql','source-admin-privileges.sql'])
    await owner.query(await readFile('deploy/'+script,'utf8'));
  await owner.query(`GRANT USAGE ON SCHEMA public TO commerce_fixture; GRANT EXECUTE ON FUNCTION
    public.commerce_fixture_stock(uuid,text[]), public.commerce_checkout_fixture(uuid,uuid,text,text[]),
    public.commerce_expire_fixture(integer),public.commerce_cancel_fixture(uuid,uuid,uuid),
    public.commerce_expose_fixture(uuid,uuid,uuid,uuid,text[]),public.commerce_reconcile_fixture(uuid,uuid,uuid)
    TO commerce_fixture`);
  const url=role=>{const u=new URL(db.url);u.username=role;u.password=password;return u.href;};
  const [admin,gateway,fixture,publicRole]=['source_admin','gateway_runtime','commerce_fixture','commerce_public'].map(role=>{
    const pool=new Pool({connectionString:url(role),statement_timeout:10000});pools.push(pool);return pool;
  });
  Object.assign(process.env,{ADMIN_DATABASE_URL:url('source_admin'),DATABASE_URL:url('gateway_runtime')});
  const {bootstrapAdmin}=await import('../dist/admin/auth.js');
  const actor=(await bootstrapAdmin(owner,'commerce@example.test','Synthetic-commerce-password')).id;
  const submit=async sql=>await value(sql);
  const addCustomer=()=>value("INSERT INTO clients(id,name) VALUES(gen_random_uuid(),'Commerce fixture') RETURNING id AS result");
  const customer=await addCustomer(),otherCustomer=await addCustomer();
  const {ApiKeysRepository}=await import('../dist/api-keys/api-keys.module.js');
  const {ConfigService}=await import('@nestjs/config');
  const consumer=(await new ApiKeysRepository({pool:owner},new ConfigService(process.env)).create(owner,customer)).raw;
  const {createApp}=await import('../dist/application.js');
  app=await createApp();await app.listen(0,'127.0.0.1');
  const origin=await app.getUrl();
  let token;
  async function http(method,route,body,status=200,key=token) {
    const response=await fetch(origin+route,{method,headers:{...(key?{Authorization:'Bearer '+key}:{}),
      ...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});
    const data=await response.json();
    assert.equal(response.status,status,method+' '+route);
    return data;
  }
  token=(await http('POST','/admin/auth/login',{login:'commerce@example.test',password:'Synthetic-commerce-password'},201,null)).token;
  assert.ok(token);
  const category=await submit("INSERT INTO categories(code,name) VALUES('COMMERCE','Fixture') RETURNING id AS result");
  const price='9007199254740993';
  async function catalog(code,durations=[120,300]) {
    const product=await value("SELECT subscription_create_product($1,$2,'Fixture',NULL,'ACTIVE') AS result",[category,code]);
    const tier=await value("SELECT subscription_create_tier($1,$2,'Fixture',NULL,'{}') AS result",[product,code]);
    const model=await value("INSERT INTO product_models(product_id,public_model_id,protocol) VALUES($1,$2,'OPENAI_RESPONSES') RETURNING id AS result",[product,code.toLowerCase()+'-model']);
    const plans=[];
    const publish=(id,duration,amount=price)=>value("SELECT subscription_publish_plan($1,$2,$3,$4,'XTR',$5) AS result",[id,tier,duration,amount,[model]]);
    for(const duration of durations) {
      const id=await value("SELECT subscription_create_plan($1,$2,$3,'Fixture',$4) AS result",[product,tier,code+'_'+duration,duration]);
      plans.push({id,duration,version:await publish(id,duration)});
    }
    return {product,tier,model,plans,publish};
  }
  await owner.query("INSERT INTO source_provider_policies VALUES ('commerce','fixture','ORGANIZATION',3600,0,true,true),('commerce','public-fixture','ORGANIZATION',3600,60,false,true)");
  await owner.query("INSERT INTO source_adapter_policies VALUES ('commerce','fixture','direct',1,$1,true),('commerce','public-fixture','direct',1,$1,true)",[endpoint]);
  const {SourceCredentials}=await import('../dist/sources/credentials.js');
  const credentials=new SourceCredentials();
  async function bind(s,resource,realm='fixture') {
    return value("SELECT public.source_associate_identity($1,'commerce',$2,'ORGANIZATION','Account',$3,'direct',1,$4) AS result",[s,realm,resource,actor]);
  }
  async function declare(s,cat,validity=minutes(4800),plans=cat.plans) {
    return value("SELECT public.source_submit_profile($1,$2,$3,'{}',NULL,NULL,$4,$5,ARRAY['commerce-upstream'],$6) AS result",
      [s,cat.product,plans.map(plan=>plan.version),validity,[cat.model],actor]);
  }
  async function review(s,p,realm='fixture',kindList=categories,decision='APPROVED',validUntil=minutes(1800)) {
    const method=realm==='fixture'?'SYNTHETIC_FIXTURE':'OWNER_REVIEW';
    for(const kind of kindList) await owner.query('SELECT public.source_submit_evidence($1,$2,$3,$4,$5,$6,$7,$8)',
      [s,p,kind,method,createHash('sha256').update('synthetic-commerce:'+kind).digest('hex'),minutes(-4),validUntil,actor]);
    await owner.query("SELECT public.source_review_profile($1,$2,$3,'REVIEWED',$4)",[s,p,decision,actor]);
  }
  async function source(cat,resource,options={}) {
    const {realm='fixture',type='MANUAL',expiry=minutes(5000),priority=100,verify=true,validity,
      evidenceExpiry,plans,identityResource=resource}=options;
    const s=randomUUID(),encrypted=credentials.encrypt('synthetic-commerce-'+s,s);
    await owner.query('SELECT public.source_import_unverified($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',
      [s,'Fixture Source','fixture',endpoint,type,['commerce-upstream'],expiry,priority,encrypted.credential,encrypted.nonce,
        encrypted.auth_tag,encrypted.key_version,encrypted.fingerprint]);
    const association=await bind(s,identityResource,realm);
    if(verify) await review(s,await declare(s,cat,validity,plans),realm,categories,'APPROVED',evidenceExpiry);
    return {id:s,allowanceId:association.allowanceId};
  }
  const stock=(plan)=>value('SELECT public.commerce_fixture_stock($1,$2) AS result',[plan.id,endpoints],fixture);
  const reserve=(plan,key,who=customer,connection=fixture)=>value(checkoutSql,[who,plan.version,key,endpoints],connection);
  const cancel=(order,who=order.customerId,connection=fixture)=>value(cancelSql,[who,order.orderId,order.claimGeneration],connection);
  const expose=(order,attempt,who=order.customerId,connection=fixture)=>value(exposureSql,[who,order.orderId,order.claimGeneration,attempt,endpoints],connection);
  const expire=(limit=25,connection=fixture)=>value(expireSql,[limit],connection);
  const reconcile=(order,attempt)=>value(reconcileSql,[order.orderId,order.claimGeneration,attempt],fixture);
  const readOrder=id=>http('GET','/admin/orders/'+id);
  const orderCount=()=>value('SELECT count(*)::integer AS result FROM commerce_orders');
  const hold=seconds=>owner.query('INSERT INTO checkout_policies(revision,hold_seconds) SELECT max(revision)+1,$1 FROM checkout_policies',[seconds]);
  const deadline=order=>owner.query('SELECT pg_sleep(greatest(0,extract(epoch FROM (payment_deadline-clock_timestamp())))) FROM commerce_orders WHERE id=$1',[order.orderId]);
  async function snapshot(tables) {
    const result={};
    for(const table of tables) result[table]=(await owner.query('SELECT to_jsonb(t) row FROM public.'+table+' t ORDER BY to_jsonb(t)::text')).rows;
    return result;
  }
  async function waitBlocked(pattern,pid,event='advisory') {
    const end=Date.now()+6500;
    while(Date.now()<end) {
      const found=await value("SELECT pid AS result FROM pg_stat_activity WHERE query LIKE $1 AND wait_event=$2 AND $3=ANY(pg_blocking_pids(pid))",
        [pattern,event,pid]);
      if(found) {
        trace({evidence:'postgres-blocking',event,query:pattern,blockedPid:found,blockerPid:pid});
        return found;
      }
      await new Promise(resolve=>setTimeout(resolve,15));
    }
    assert.fail('No PostgreSQL wait for '+pattern);
  }
  async function race(operations) {
    const barrier=await owner.connect(),pending=[];
    try {
      await barrier.query('BEGIN');
      await barrier.query('SELECT pg_advisory_xact_lock(725190133)');
      let pid=barrier.processID;
      for(const [query,run] of operations) {
        const work=run();work.catch(()=>{});pending.push(work);
        pid=await waitBlocked(query,pid);
      }
      await barrier.query('COMMIT');
      return await Promise.all(pending);
    } finally {await barrier.query('ROLLBACK');barrier.release();await Promise.allSettled(pending);}
  }

  const cat=await catalog('SHOP');
  const [small,large]=cat.plans;
  const moneyTables=['entitlements','api_keys','source_assignments','api_requests','credit_ledger','credit_reservations','request_billing','billing_evidence','billing_resolutions'];
  await t.test('stock is read-only, counts independent aliases and separates synthetic and public stock',async()=>{
    const before=await orderCount();
    assert.equal((await stock(small)).stockQuantity,0);
    const a=await source(cat,'shared'),alias=await source(cat,'shared');
    assert.equal(a.allowanceId,alias.allowanceId);
    assert.equal((await stock(small)).stockQuantity,1);
    await owner.query('SELECT public.source_disable($1)',[alias.id]);
    assert.equal((await stock(small)).stockQuantity,1);
    await source(cat,'independent');
    assert.equal((await stock(small)).stockQuantity,2);
    assert.equal((await stock(large)).stockQuantity,2);
    await source(cat,'unverified',{verify:false});
    await source(cat,'insufficient',{expiry:minutes(200)});
    const expired=await source(cat,'expired');
    await owner.query("UPDATE sources SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[expired.id]);
    const stale=await source(cat,'stale',{evidenceExpiry:minutes(2)});
    await owner.query("SELECT pg_sleep(greatest(0,extract(epoch FROM (min(valid_until)-clock_timestamp())))) FROM source_profile_evidence e JOIN source_readiness r ON r.current_profile_id=e.profile_id WHERE r.source_id=$1",[stale.id]);
    const disputed=await source(cat,'disputed');
    assert.equal((await bind(disputed.id,'different')).outcome,'IDENTITY_CONFLICT');
    assert.equal((await stock(small)).stockQuantity,2);
    assert.equal((await http('GET','/admin/plans/'+small.id+'/inventory')).stockQuantity,0);
    const live=await source(cat,'public-independent',{realm:'public-fixture'});
    const quote=await http('GET','/admin/plans/'+small.id+'/inventory');
    assert.equal(quote.stockQuantity,1);
    assert.equal(quote.stockScope,'PUBLIC');
    assert.equal(quote.checkoutPolicyRevision,1);
    assert.equal(quote.holdSeconds,600);
    assert.equal(quote.purchaseEnabled,false);
    assert.equal(quote.unavailableReason,'COMMERCE_MAINTENANCE');
    assert.equal(quote.planVersionId,small.version);
    assert.ok(Date.parse(quote.evaluatedAt));
    const legacy=await historicalSource(owner,{raw:'synthetic-commerce-historical-owner',status:'DISABLED',clientId:customer});
    assert.equal((await http('GET','/admin/plans/'+small.id+'/inventory')).stockQuantity,0);
    const joined=await bind(legacy.id,'public-independent','public-fixture');
    assert.equal(joined.allowanceId,live.allowanceId);
    await review(legacy.id,await declare(legacy.id,cat),'public-fixture',['IDENTITY','INDEPENDENCE'],'SCOPE_REVIEWED');
    assert.equal((await http('GET','/admin/plans/'+small.id+'/inventory')).stockQuantity,0);
    assert.equal((await stock(small)).stockQuantity,2);
    await http('GET','/admin/products');
    await http('GET','/admin/plans/'+small.id);
    await http('GET','/admin/orders?limit=1&offset=0');
    assert.equal(await orderCount(),before);
  });

  await t.test('atomic checkout, overlap, replay, exact commercial snapshot and rollback',async()=>{
    const before=await snapshot(moneyTables);
    const ordersBefore=await orderCount();
    await owner.query("CREATE FUNCTION test_reject_order_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Fixture Audit failure'; END $$; CREATE TRIGGER test_reject_order BEFORE INSERT ON commerce_order_events FOR EACH ROW EXECUTE FUNCTION test_reject_order_audit()");
    try {await assert.rejects(reserve(small,'will-roll-back'),{code:'P0001'});}
    finally {await owner.query('DROP TRIGGER test_reject_order ON commerce_order_events; DROP FUNCTION test_reject_order_audit()');}
    assert.equal(await orderCount(),ordersBefore);
    assert.equal((await stock(small)).stockQuantity,2);
    const [a,b]=await race([
      ['SELECT public.commerce_checkout_fixture%',()=>reserve(small,'same')],
      ['SELECT public.commerce_checkout_fixture%',()=>reserve(small,'same')]
    ]);
    assert.equal(a.outcome,'RESERVED');
    assert.equal(b.outcome,'REPLAY');
    assert.equal(b.orderId,a.orderId);
    assert.equal(b.claimGeneration,a.claimGeneration);
    assert.equal(b.paymentDeadline,a.paymentDeadline);
    assert.equal(a.priceAmount,price);
    assert.equal(a.currency,'XTR');
    assert.equal(Date.parse(a.paymentDeadline)-Date.parse(a.createdAt),600000);
    assert.equal((await stock(small)).stockQuantity,1);
    assert.equal((await stock(large)).stockQuantity,1);
    assert.equal(await orderCount(),ordersBefore+1);
    assert.equal(await expire(),0);
    await assert.rejects(reserve(large,'same'),{code:'23505'});
    assert.deepEqual(await readOrder(a.orderId),Object.fromEntries(Object.entries(a).filter(([k])=>k!=='outcome')));
    assert.equal((await http('GET','/admin/inventory/reservations')).data.length,1);
    for(const sql of ["price_amount=1","currency='USD'","duration_seconds=2","plan_version_id=gen_random_uuid()"])
      await assert.rejects(owner.query('UPDATE commerce_orders SET '+sql+' WHERE id=$1',[a.orderId]),{code:'23514'});
    await assert.rejects(owner.query('UPDATE plan_version_models SET product_model_id=gen_random_uuid() WHERE plan_version_id=$1',[a.planVersionId]),{code:'23514'});
    const latest=await cat.publish(small.id,small.duration,'35');
    assert.notEqual(latest,small.version);
    assert.equal((await reserve(small,'stale')).outcome,'STALE_PLAN_VERSION');
    assert.equal((await reserve(small,'same')).priceAmount,price);
    assert.equal((await cancel(a)).status,'CANCELLED');
    assert.equal((await reserve(small,'same')).status,'CANCELLED');
    // Simulate a client losing the checkout response after PostgreSQL commits.
    await fixture.query(checkoutSql,[customer,large.version,'lost-response',endpoints]);
    const replay=await reserve(large,'lost-response');
    const durable=await value("SELECT id AS result FROM commerce_orders WHERE customer_id=$1 AND operation_key='lost-response'",[customer]);
    assert.equal(replay.outcome,'REPLAY');
    assert.equal(replay.orderId,durable);
    assert.equal((await stock(large)).stockQuantity,1);
    await cancel(replay);
    assert.deepEqual(await snapshot(moneyTables),before);
  });

  await t.test('candidate ordering is stable to the microsecond and skips ineligible priority',async()=>{
    const item=await catalog('ORDERED',[120]),[plan]=item.plans;
    const baseDate=minutes(4000).slice(0,19);
    const precise=n=>baseDate+'.'+String(n).padStart(6,'0')+'Z';
    const external=await source(item,'external',{type:'EXTERNAL_PURCHASED',validity:precise(1),priority:0});
    const later=await source(item,'later',{validity:precise(400),priority:0});
    const lowPriority=await source(item,'lower-priority',{validity:precise(399),priority:20});
    const tie1=await source(item,'shared-tie',{validity:precise(399),priority:10});
    const tie2=await source(item,'shared-tie',{validity:precise(399),priority:10});
    await source(item,'disabled-top',{validity:precise(2),priority:0,verify:false});
    const first=await reserve(plan,'sorted-1');
    assert.equal(first.sourceId,[tie1.id,tie2.id].sort()[0]);
    assert.equal(first.allowanceId,tie1.allowanceId);
    const second=await reserve(plan,'sorted-2');
    assert.equal(second.sourceId,lowPriority.id);
    const third=await reserve(plan,'sorted-3');
    assert.equal(third.sourceId,later.id);
    const fourth=await reserve(plan,'sorted-4');
    assert.equal(fourth.sourceId,external.id);
    assert.equal((await reserve(plan,'sorted-5')).outcome,'OUT_OF_STOCK');
    for(const order of [first,second,third,fourth]) await cancel(order);
    const commercial=await catalog('PUBLICONLY',[120]),[publicPlan]=commercial.plans;
    await source(commercial,'only-public',{realm:'public-fixture'});
    assert.equal((await http('GET','/admin/plans/'+publicPlan.id+'/inventory')).stockQuantity,1);
    assert.equal((await reserve(publicPlan,'fixture-denied')).outcome,'OUT_OF_STOCK');
  });

  await t.test('concurrent different buyers and plans cannot acquire separate aliases of the last unit',async()=>{
    const item=await catalog('LAST'),[a,b]=item.plans;
    const first=await source(item,'last-unit'),alias=await source(item,'last-unit');
    assert.equal(first.allowanceId,alias.allowanceId);
    const [winner,loser]=await race([
      ['SELECT public.commerce_checkout_fixture%',()=>reserve(a,'last-a')],
      ['SELECT public.commerce_checkout_fixture%',()=>reserve(b,'last-b',otherCustomer)],
    ]);
    assert.equal(winner.outcome,'RESERVED');
    assert.equal(loser.outcome,'OUT_OF_STOCK');
    assert.equal((await stock(a)).stockQuantity,0);
    assert.equal((await stock(b)).stockQuantity,0);
    const {rows:columns}=await owner.query("SELECT attname FROM pg_attribute WHERE attrelid='public.commerce_orders'::regclass AND attnum>0 AND attgenerated='' AND NOT attisdropped ORDER BY attnum");
    const names=columns.map(row=>row.attname);
    const values=names.map(name=>({id:'gen_random_uuid()',operation_key:"'duplicate-claim'",claim_generation:'gen_random_uuid()'}[name]??name));
    await assert.rejects(owner.query('INSERT INTO commerce_orders('+names.join(',')+') SELECT '+values.join(',')+' FROM commerce_orders WHERE id=$1',[winner.orderId]),{constraint:'commerce_blocking_allowance'});
    values[names.indexOf('synthetic')]='false';
    await assert.rejects(owner.query('INSERT INTO commerce_orders('+names.join(',')+') SELECT '+values.join(',')+' FROM commerce_orders WHERE id=$1',[winner.orderId]),{code:'23514'});
    values[names.indexOf('synthetic')]='synthetic';
    values[names.indexOf('allowance_id')]='gen_random_uuid()';
    await assert.rejects(owner.query('INSERT INTO commerce_orders('+names.join(',')+') SELECT '+values.join(',')+' FROM commerce_orders WHERE id=$1',[winner.orderId]),{code:'23503'});
    await assert.rejects(cancel(winner,otherCustomer),{code:'P0002'});
    await cancel(winner);
  });

  await t.test('policy revisions and automatic worker release each safely unpaid generation exactly once',async()=>{
    const {DEFAULT_EXPIRATION_POLL_MS,ReservationExpirationWorker,fixtureExpirationProcessor}=await import('../dist/commerce/expiration-worker.js');
    assert.equal(DEFAULT_EXPIRATION_POLL_MS,5000);
    assert.throws(()=>new ReservationExpirationWorker(async()=>0,{intervalMs:50}),RangeError);
    const item=await catalog('WORKER',[120]),[plan]=item.plans;
    await source(item,'worker-a');await source(item,'worker-b');await source(item,'worker-c');
    const long=await reserve(plan,'default-window');
    assert.equal(long.holdSeconds,600);
    await hold(2);
    assert.equal((await readOrder(long.orderId)).paymentDeadline,long.paymentDeadline);
    const preview=await http('GET','/admin/sources/'+long.sourceId+'/compatibility/'+plan.version);
    assert.equal(preview.checkoutWindowSeconds,2);
    assert.equal(Date.parse(preview.requiredValidUntil)-Date.parse(preview.evaluatedAt),122000);
    await cancel(long);
    const orders=[];
    for(let i=0;i<3;i++) orders.push(await reserve(plan,'worker-'+i));
    assert.ok(orders.every(order=>Date.parse(order.paymentDeadline)-Date.parse(order.createdAt)===2000));
    assert.equal((await stock(plan)).holdSeconds,2);
    const processTick=fixtureExpirationProcessor(fixture);
    let priorCycle,rejectPrior;
    const priorFinished=new Promise((resolve,reject)=>{priorCycle=resolve;rejectPrior=reject;});
    const prior=new ReservationExpirationWorker(async limit=>{
      try {
        const count=await processTick(limit);
        priorCycle(count);
        return count;
      } catch (error) {rejectPrior(error);throw error;}
    },{intervalMs:100,batchSize:1});
    prior.start();
    try {assert.equal(await priorFinished,0);}
    finally {await prior.stop();}
    await deadline(orders.at(-1));
    assert.equal((await stock(plan)).stockQuantity,0); // An overdue hold still blocks.
    await owner.query("CREATE FUNCTION test_reject_expiry_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Fixture Audit failure'; END $$; CREATE TRIGGER test_reject_expiry BEFORE INSERT ON commerce_order_events FOR EACH ROW EXECUTE FUNCTION test_reject_expiry_audit()");
    try {
      assert.equal(await processTick(1),0);
      assert.equal((await readOrder(orders[0].orderId)).claimState,'RESERVED');
      assert.equal((await stock(plan)).stockQuantity,0);
      assert.equal(await value("SELECT count(*)::int AS result FROM commerce_order_events WHERE order_id=$1 AND event='EXPIRED'",[orders[0].orderId]),0);
      assert.equal(await value('SELECT failure_count AS result FROM commerce_expiration_retries WHERE order_id=$1 AND claim_generation=$2',[orders[0].orderId,orders[0].claimGeneration]),1);
    } finally {await owner.query('DROP TRIGGER test_reject_expiry ON commerce_order_events; DROP FUNCTION test_reject_expiry_audit()');}
    let attempts=0,inFlight=0,overlap=0;
    const progress=[];
    const worker=new ReservationExpirationWorker(async limit=>{
      attempts++;
      if(attempts===1) throw new Error('Fixture transient failure');
      inFlight++;
      overlap=Math.max(overlap,inFlight);
      try {progress.push(await processTick(limit));return progress.at(-1);}
      finally {inFlight--;}
    },{intervalMs:100,batchSize:1});
    const peer=new ReservationExpirationWorker(processTick,{intervalMs:100,batchSize:1});
    worker.start();worker.start();
    try {
      const end=Date.now()+5000;
      while((await stock(plan)).stockQuantity<2 && Date.now()<end) await new Promise(resolve=>setTimeout(resolve,30));
      assert.equal((await stock(plan)).stockQuantity,2);
      assert.equal((await readOrder(orders[0].orderId)).claimState,'RESERVED');
      await owner.query("UPDATE commerce_expiration_retries SET next_retry_at=clock_timestamp()+interval '250 milliseconds' WHERE order_id=$1",[orders[0].orderId]);
      while((await stock(plan)).stockQuantity!==3 && Date.now()<end) await new Promise(resolve=>setTimeout(resolve,30));
      assert.equal((await stock(plan)).stockQuantity,3);
      peer.start();
      assert.equal(await expire(),0);
      for(const row of orders) {
        const after=await readOrder(row.orderId);
        assert.equal(after.status,'EXPIRED');
        assert.equal(after.claimState,'RELEASED');
        assert.ok(Date.parse(after.paymentClosedAt)>=Date.parse(after.paymentDeadline));
        assert.equal(await expose(row,randomUUID()),false);
        assert.equal((await reserve(plan,'worker-'+orders.indexOf(row))).status,'EXPIRED');
      }
    } finally {await Promise.all([worker.stop(),peer.stop()]);}
    assert.equal(overlap,1);
    assert.equal(progress.filter(n=>n===1).length,3);
    const stopped=attempts;
    await new Promise(resolve=>setTimeout(resolve,170));
    assert.equal(attempts,stopped);
    const again=await reserve(plan,'new-generation');
    assert.ok(orders.every(o=>o.claimGeneration!==again.claimGeneration));
    await assert.rejects(cancel({...again,claimGeneration:orders[0].claimGeneration}),{code:'P0002'});
    assert.equal((await readOrder(again.orderId)).status,'PENDING_PAYMENT');
    await cancel(again);

    const overdue=await reserve(plan,'concurrent-worker');
    await deadline(overdue);
    const ticks=await race([['SELECT public.commerce_expire_fixture%',()=>expire(1)],['SELECT public.commerce_expire_fixture%',()=>expire(1)]]);
    assert.deepEqual(ticks,[1,0]);
    assert.equal((await readOrder(overdue.orderId)).status,'EXPIRED');
    trace({evidence:'worker-cycle',defaultPollMs:DEFAULT_EXPIRATION_POLL_MS,fixturePollMs:100,
      processedBeforeDeadline:0,expiryBatchSize:1,completedBatches:progress,concurrentProcessors:ticks,
      maxInFlight:overlap,restoredStock:3,stopped:true});
  });

  await t.test('payment exposure fences expiration and cancellation; reconciliation is generation-specific',async()=>{
    await hold(3);
    const item=await catalog('PAYFENCE',[120]),[plan]=item.plans;
    await source(item,'exposure-unit');
    const a=await reserve(plan,'exposed-before-deadline');
    const attempt=randomUUID();
    const exposureTransaction=await fixture.connect();
    let waitingExpiry;
    try {
      await exposureTransaction.query('BEGIN');
      assert.equal(await expose(a,attempt,customer,exposureTransaction),true);
      assert.equal(await expose(a,attempt,customer,exposureTransaction),true);
      assert.equal(await expose(a,randomUUID(),customer,exposureTransaction),false);
      await deadline(a);
      waitingExpiry=expire();
      waitingExpiry.catch(()=>{});
      await waitBlocked('SELECT public.commerce_expire_fixture%',exposureTransaction.processID);
      await exposureTransaction.query('COMMIT');
      assert.equal(await waitingExpiry,1);
    } finally {await exposureTransaction.query('ROLLBACK');exposureTransaction.release();await Promise.allSettled(waitingExpiry?[waitingExpiry]:[]);}
    assert.equal((await readOrder(a.orderId)).status,'PAYMENT_RECONCILIATION');
    assert.equal((await readOrder(a.orderId)).claimState,'QUARANTINED');
    assert.equal(await expose(a,attempt),false);
    assert.equal((await stock(plan)).stockQuantity,0);
    await assert.rejects(reconcile(a,randomUUID()),{code:'23514'});
    assert.equal((await reconcile(a,attempt)).status,'EXPIRED');
    assert.equal((await reconcile(a,attempt)).status,'EXPIRED');
    assert.equal((await stock(plan)).stockQuantity,1);

    const b=await reserve(plan,'cancel-exposed'),bAttempt=randomUUID();
    const [possible,closed]=await race([
      ['SELECT public.commerce_expose_fixture%',()=>expose(b,bAttempt)],
      ['SELECT public.commerce_cancel_fixture%',()=>cancel(b)]
    ]);
    assert.equal(possible,true);
    assert.equal(closed.status,'PAYMENT_RECONCILIATION');
    assert.equal((await reconcile(b,bAttempt)).status,'CANCELLED');
    const c=await reserve(plan,'cancel-first');
    const [released,failed]=await race([
      ['SELECT public.commerce_cancel_fixture%',()=>cancel(c)],
      ['SELECT public.commerce_expose_fixture%',()=>expose(c,randomUUID())]
    ]);
    assert.equal(released.claimState,'RELEASED');
    assert.equal(failed,false);
    const d=await reserve(plan,'expiration-first');
    await deadline(d);
    const [expired,denied]=await race([
      ['SELECT public.commerce_expire_fixture%',()=>expire()],
      ['SELECT public.commerce_expose_fixture%',()=>expose(d,randomUUID())]
    ]);
    assert.equal(expired,1);
    assert.equal(denied,false);
    assert.equal((await readOrder(d.orderId)).status,'EXPIRED');
    const e=await reserve(plan,'cancel-versus-expire');
    await deadline(e);
    const [expiration,cancellation]=await race([
      ['SELECT public.commerce_expire_fixture%',()=>expire()],
      ['SELECT public.commerce_cancel_fixture%',()=>cancel(e)]
    ]);
    assert.equal(expiration,1);
    assert.equal(cancellation.status,'EXPIRED');
    const f=await reserve(plan,'cancel-before-expire');
    await deadline(f);
    const [cancelFirst,emptyBatch]=await race([
      ['SELECT public.commerce_cancel_fixture%',()=>cancel(f)],
      ['SELECT public.commerce_expire_fixture%',()=>expire()]
    ]);
    assert.equal(cancelFirst.status,'CANCELLED');
    assert.equal(emptyBatch,0);
    assert.equal(posts,0);
  });

  await t.test('checkout and progression revalidate Source, catalog, Customer and evidence after real lock waits',async()=>{
    const item=await catalog('FENCES'),[a,b]=item.plans;
    const s=await source(item,'disable-first');
    assert.equal((await stock(a)).stockQuantity,1);
    const disableSql='SELECT public.source_disable($1) AS result';
    const [,blocked]=await race([
      ['SELECT public.source_disable%',()=>value(disableSql,[s.id],admin)],
      ['SELECT public.commerce_checkout_fixture%',()=>reserve(a,'after-disable')]
    ]);
    assert.equal(blocked.outcome,'OUT_OF_STOCK');
    const selected=await source(item,'reserve-first');
    const [held]=await race([
      ['SELECT public.commerce_checkout_fixture%',()=>reserve(a,'before-disable')],
      ['SELECT public.source_disable%',()=>value(disableSql,[selected.id],admin)]
    ]);
    assert.equal(held.sourceId,selected.id);
    assert.equal((await readOrder(held.orderId)).reviewRequired,true);
    assert.equal((await readOrder(held.orderId)).claimState,'RESERVED');
    assert.equal(await expose(held,randomUUID()),false);
    await deadline(held);
    assert.equal(await expire(),1);
    assert.equal((await stock(a)).stockQuantity,0);

    const contested=await source(item,'contested');
    const [,afterProfile]=await race([
      ['SELECT public.source_submit_profile%',()=>declare(contested.id,item)],
      ['SELECT public.commerce_checkout_fixture%',()=>reserve(a,'after-new-revision')]
    ]);
    assert.equal(afterProfile.outcome,'OUT_OF_STOCK');
    await review(contested.id,await declare(contested.id,item));
    const [,afterDispute]=await race([
      ['SELECT public.source_associate_identity%',()=>bind(contested.id,'disputed-different')],
      ['SELECT public.commerce_checkout_fixture%',()=>reserve(a,'after-scope-conflict')]
    ]);
    assert.equal(afterDispute.outcome,'OUT_OF_STOCK');
    const revisedAfterHold=await source(item,'revision-after-hold');
    const [beforeRevision]=await race([
      ['SELECT public.commerce_checkout_fixture%',()=>reserve(a,'before-revision')],
      ['SELECT public.source_submit_profile%',()=>declare(revisedAfterHold.id,item)]
    ]);
    assert.equal(beforeRevision.sourceId,revisedAfterHold.id);
    assert.equal(await expose(beforeRevision,randomUUID()),false);
    assert.equal((await readOrder(beforeRevision.orderId)).claimState,'RESERVED');
    await cancel(beforeRevision);
    const disputedAfterHold=await source(item,'identity-after-hold');
    const [beforeDispute,dispute]=await race([
      ['SELECT public.commerce_checkout_fixture%',()=>reserve(a,'before-dispute')],
      ['SELECT public.source_associate_identity%',()=>bind(disputedAfterHold.id,'later-conflict')]
    ]);
    assert.equal(beforeDispute.sourceId,disputedAfterHold.id);
    assert.equal(dispute.outcome,'IDENTITY_CONFLICT');
    assert.equal(await expose(beforeDispute,randomUUID()),false);
    assert.equal((await readOrder(beforeDispute.orderId)).claimState,'RESERVED');
    await cancel(beforeDispute);
    await source(item,'healthy');
    const retirement=await owner.connect();
    let waitingCheckout;
    try {
      await retirement.query('BEGIN');
      await retirement.query('SELECT public.catalog_retire_version($1,$2)',[b.id,b.version]);
      waitingCheckout=reserve(b,'after-retirement');
      waitingCheckout.catch(()=>{});
      await waitBlocked('SELECT public.commerce_checkout_fixture%',retirement.processID,'transactionid');
      await retirement.query('COMMIT');
      assert.equal((await waitingCheckout).outcome,'STALE_PLAN_VERSION');
    } finally {await retirement.query('ROLLBACK');retirement.release();await Promise.allSettled(waitingCheckout?[waitingCheckout]:[]);}

    const other=await addCustomer();
    const blocker=await owner.connect();
    let pending;
    try {
      await blocker.query('BEGIN');
      await blocker.query('UPDATE clients SET active=false WHERE id=$1',[other]);
      pending=reserve(a,'after-buyer-disable',other);
      pending.catch(()=>{});
      await waitBlocked('SELECT public.commerce_checkout_fixture%',blocker.processID,'transactionid');
      await blocker.query('COMMIT');
      await assert.rejects(pending,{code:'23514'});
    } finally {await blocker.query('ROLLBACK');blocker.release();await Promise.allSettled(pending?[pending]:[]);}
    const checkout=await fixture.connect();
    let fresh,disablingCustomer;
    try {
      await checkout.query('BEGIN');
      fresh=await reserve(a,'before-buyer-disable',otherCustomer,checkout);
      assert.equal(fresh.outcome,'RESERVED');
      disablingCustomer=owner.query('UPDATE clients SET active=false WHERE id=$1',[otherCustomer]);
      disablingCustomer.catch(()=>{});
      await waitBlocked('UPDATE clients SET active=false%',checkout.processID,'transactionid');
      await checkout.query('COMMIT');
      await disablingCustomer;
    } finally {await checkout.query('ROLLBACK');checkout.release();await Promise.allSettled(disablingCustomer?[disablingCustomer]:[]);}
    assert.equal(await expose(fresh,randomUUID()),false);
    await assert.rejects(reserve(a,'before-buyer-disable',otherCustomer),{code:'23514'});
    await cancel(fresh);

    const saleCheckout=await fixture.connect();
    let existing,retiringPlan;
    try {
      await saleCheckout.query('BEGIN');
      existing=await reserve(a,'before-plan-retirement',customer,saleCheckout);
      assert.equal(existing.outcome,'RESERVED');
      retiringPlan=owner.query('SELECT public.catalog_retire_version($1,$2)',[a.id,a.version]);
      retiringPlan.catch(()=>{});
      await waitBlocked('SELECT public.catalog_retire_version%',saleCheckout.processID,'transactionid');
      await saleCheckout.query('COMMIT');
      await retiringPlan;
    } finally {await saleCheckout.query('ROLLBACK');saleCheckout.release();await Promise.allSettled(retiringPlan?[retiringPlan]:[]);}
    assert.equal((await readOrder(existing.orderId)).priceAmount,price);
    assert.equal(await expose(existing,randomUUID()),false);
    await cancel(existing);

    const short=await catalog('POSTLOCK',[120]),[plan]=short.plans;
    const evidenceUntil=minutes(2.5);
    await source(short,'fresh-until-barrier',{evidenceExpiry:evidenceUntil});
    assert.equal((await stock(plan)).stockQuantity,1);
    const barrier=await owner.connect();
    let late;
    try {
      await barrier.query('BEGIN');
      await barrier.query('SELECT pg_advisory_xact_lock(725190133)');
      late=reserve(plan,'evidence-expired-after-wait');
      late.catch(()=>{});
      await waitBlocked('SELECT public.commerce_checkout_fixture%',barrier.processID);
      await barrier.query('SELECT pg_sleep(greatest(0,extract(epoch FROM ($1::timestamptz-clock_timestamp()))))',[evidenceUntil]);
      await barrier.query('COMMIT');
      assert.equal((await late).outcome,'OUT_OF_STOCK');
    } finally {await barrier.query('ROLLBACK');barrier.release();await Promise.allSettled(late?[late]:[]);}
  });


  const retryOf=order=>value(
    "SELECT to_jsonb(r)||jsonb_build_object('delay',extract(epoch FROM (next_retry_at-last_failed_at))) AS result FROM commerce_expiration_retries r WHERE order_id=$1 AND claim_generation=$2",
    [order.orderId,order.claimGeneration]);
  const eventCount=(order,event)=>value('SELECT count(*)::int AS result FROM commerce_order_events WHERE order_id=$1 AND claim_generation=$2 AND event=$3',
    [order.orderId,order.claimGeneration,event]);
  const makeRetryDue=(order,delay=0)=>owner.query(
    'UPDATE commerce_expiration_retries SET next_retry_at=clock_timestamp()+make_interval(secs=>$3) WHERE order_id=$1 AND claim_generation=$2',
    [order.orderId,order.claimGeneration,delay]);
  async function selectiveFailure(order,event='EXPIRED',state='P0001') {
    // UUID, event and SQLSTATE are bounded constants from this disposable fixture.
    assert.match(order.orderId,/^[a-f0-9-]{36}$/);
    assert.ok(['EXPIRED','PAYMENT_RECONCILIATION'].includes(event));
    assert.ok(['P0001','57014'].includes(state));
    await owner.query("CREATE FUNCTION test_selective_order_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.order_id='"+order.orderId+
      "'::uuid AND NEW.event='"+event+"' THEN RAISE EXCEPTION 'fixture internal error text' USING ERRCODE='"+state+
      "'; END IF; RETURN NEW; END $$; CREATE TRIGGER test_selective_order_failure BEFORE INSERT ON commerce_order_events FOR EACH ROW EXECUTE FUNCTION test_selective_order_failure()");
    return ()=>owner.query('DROP TRIGGER test_selective_order_failure ON commerce_order_events; DROP FUNCTION test_selective_order_failure()');
  }
  async function overdueOrders(code,count) {
    const group=await catalog(code,[120]),[plan]=group.plans;
    for(let i=0;i<count;i++) await source(group,code+'-'+i);
    assert.equal((await stock(plan)).stockQuantity,count);
    const orders=[];
    for(let i=0;i<count;i++) {
      const order=await reserve(plan,code+'-'+i);
      assert.equal(order.outcome,'RESERVED');
      orders.push(order);
    }
    return {plan,orders};
  }
  async function eventually(check) {
    const stop=Date.now()+6000;
    while(Date.now()<stop) {
      if(await check()) return;
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    assert.fail('Worker did not reach expected durable state');
  }

  await t.test('F01 bounded batch isolates only the middle Order and keeps provenance atomic',async()=>{
    await hold(2);
    const beforeFinancial=await snapshot(moneyTables);
    const {plan,orders}=await overdueOrders('F01MID',3);
    const [first,bad,last]=orders;
    assert.equal((await stock(plan)).stockQuantity,0);
    const frozen=await readOrder(bad.orderId);
    const initialOrders=await orderCount();
    const cleanup=await selectiveFailure(bad);
    const {fixtureExpirationProcessor}=await import('../dist/commerce/expiration-worker.js');
    const observations=[];
    try {
      await deadline(last);
      assert.equal(await fixtureExpirationProcessor(fixture,s=>observations.push(s))(3),2);
      assert.deepEqual(observations,[{processed:2,orderFailures:1,metadataFailures:0,backoffDeferred:false}]);
      assert.equal((await readOrder(first.orderId)).status,'EXPIRED');
      assert.equal((await readOrder(last.orderId)).status,'EXPIRED');
      assert.deepEqual(await readOrder(bad.orderId),frozen);
      assert.equal(await eventCount(bad,'EXPIRED'),0);
      assert.equal(await orderCount(),initialOrders);
      const r=await retryOf(bad);
      assert.equal(r.claim_generation,bad.claimGeneration);
      assert.equal(r.failure_count,1);
      assert.equal(Number(r.delay),30);
      assert.equal(r.first_failed_at,r.last_failed_at);
      assert.ok(Date.parse(r.last_failed_at)>=Date.parse(bad.paymentDeadline));
      assert.equal(r.last_error_code,'TRANSITION_REJECTED');
      assert.doesNotMatch(JSON.stringify(r),/fixture internal error text/);
      assert.equal((await stock(plan)).stockQuantity,2);
      assert.equal(await expose(bad,randomUUID()),false);
      assert.deepEqual(await snapshot(moneyTables),beforeFinancial);
      trace({evidence:'expiry-middle-order',counts:observations[0],stock:2,retry:r,blockingClaim:frozen.claimState});
    } finally {await cleanup();await cancel(bad);}
  });

  await t.test('F01 scheduled batch-one and restart restore stock 5 to 0 to 4 to 5',async()=>{
    const {plan,orders}=await overdueOrders('F01FIVE',5);
    const [bad]=orders;
    assert.equal((await stock(plan)).stockQuantity,0);
    const {fixtureExpirationProcessor,ReservationExpirationWorker}=await import('../dist/commerce/expiration-worker.js');
    const observations=[];
    const processTick=fixtureExpirationProcessor(fixture,s=>observations.push(s));
    const worker=()=>new ReservationExpirationWorker(processTick,{intervalMs:100,batchSize:1});
    let active=worker(),cleanup=await selectiveFailure(bad);
    try {
      await deadline(orders.at(-1));
      active.start();
      await eventually(async()=>(await stock(plan)).stockQuantity===4);
      await active.stop();
      assert.equal((await readOrder(bad.orderId)).claimState,'RESERVED');
      for(const healthy of orders.slice(1)) {
        assert.equal((await readOrder(healthy.orderId)).status,'EXPIRED');
        assert.equal(await eventCount(healthy,'EXPIRED'),1);
      }
      const first=await retryOf(bad);
      assert.equal(first.failure_count,1);
      assert.equal(await eventCount(bad,'EXPIRED'),0);
      const beforeRestart=observations.length;
      active=worker();active.start();
      await eventually(()=>observations.length>=beforeRestart+2);
      await active.stop();
      assert.equal((await stock(plan)).stockQuantity,4);
      assert.deepEqual(await retryOf(bad),first);
      assert.ok(observations.slice(beforeRestart).every(s=>s.processed===0 && s.orderFailures===0 && s.backoffDeferred));

      const delays=[30];
      for(const [index,delay] of [60,120,240,300,300].entries()) {
        await makeRetryDue(bad);
        if(index===0) {
          const counts=await race([
            ['SELECT public.commerce_expire_fixture%',()=>processTick(1)],
            ['SELECT public.commerce_expire_fixture%',()=>processTick(1)]
          ]);
          assert.deepEqual(counts,[0,0]); // Only one retry is eligible before the new backoff.
        } else assert.equal(await processTick(1),0);
        const current=await retryOf(bad);
        assert.equal(current.failure_count,index+2);
        assert.equal(current.first_failed_at,first.first_failed_at);
        assert.equal(Number(current.delay),delay);
        delays.push(Number(current.delay));
      }
      await owner.query('UPDATE commerce_expiration_retries SET failure_count=1000000 WHERE order_id=$1',[bad.orderId]);
      await makeRetryDue(bad);
      assert.equal(await processTick(1),0);
      assert.equal((await retryOf(bad)).failure_count,1000000);
      assert.equal(Number((await retryOf(bad)).delay),300);
      assert.equal(await eventCount(bad,'EXPIRED'),0);
      assert.equal((await readOrder(bad.orderId)).paymentDeadline,bad.paymentDeadline);

      await cleanup();cleanup=undefined;
      // The owner advances only the persisted retry schedule of this fixture.
      // The worker still has to wait for PostgreSQL to reach it.
      await makeRetryDue(bad,0.3);
      active=worker();active.start();
      await eventually(async()=>(await stock(plan)).stockQuantity===5);
      await active.stop();
      const final=await retryOf(bad);
      assert.ok(final.resolved_at);
      assert.equal((await readOrder(bad.orderId)).paymentDeadline,bad.paymentDeadline);
      assert.equal(await processTick(1),0);
      assert.equal((await stock(plan)).stockQuantity,5);
      for(const [i,order] of orders.entries()) {
        const replay=await reserve(plan,'F01FIVE-'+i);
        assert.equal(replay.orderId,order.orderId);
        assert.equal(replay.claimGeneration,order.claimGeneration);
        assert.equal(replay.status,'EXPIRED');
        assert.equal(await eventCount(order,'EXPIRED'),1);
      }
      assert.equal((await stock(plan)).stockQuantity,5);
      trace({evidence:'starvation-recovery',stock:[5,0,4,4,5,5],batchSize:1,delays,
        restartPreservedRetry:true,resolvedAt:final.resolved_at,observations});
    } finally {await active.stop();await cleanup?.();}
  });

  await t.test('F01 possible exposure and old retry generations remain fenced',async()=>{
    const {plan,orders}=await overdueOrders('F01EXPOSE',1),[exposed]=orders;
    const attempt=randomUUID();
    assert.equal(await expose(exposed,attempt),true);
    const cleanup=await selectiveFailure(exposed,'PAYMENT_RECONCILIATION');
    try {
      await deadline(exposed);
      assert.equal(await expire(1),0);
      const failed=await readOrder(exposed.orderId);
      assert.equal(failed.claimState,'RESERVED');
      assert.equal(failed.paymentExposure,'POSSIBLE');
      assert.equal(failed.paymentClosedAt,null);
      assert.equal(await eventCount(exposed,'PAYMENT_RECONCILIATION'),0);
      assert.equal((await stock(plan)).stockQuantity,0);
      assert.equal(await expose(exposed,attempt),false);
      assert.ok(await retryOf(exposed));
      await assert.rejects(reconcile(exposed,attempt),{code:'23514'});
    } finally {await cleanup();}
    const blocker=await owner.connect();
    let waiting;
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT pg_advisory_xact_lock(725190133)');
      waiting=expire(1);
      waiting.catch(()=>{});
      await waitBlocked('SELECT public.commerce_expire_fixture%',blocker.processID);
      await blocker.query("UPDATE commerce_expiration_retries SET next_retry_at=clock_timestamp()+interval '300 milliseconds' WHERE order_id=$1",[exposed.orderId]);
      await blocker.query('SELECT pg_sleep(greatest(0,extract(epoch FROM (next_retry_at-clock_timestamp())))) FROM commerce_expiration_retries WHERE order_id=$1',[exposed.orderId]);
      await blocker.query('COMMIT');
      assert.equal(await waiting,1);
    } finally {await blocker.query('ROLLBACK');blocker.release();await Promise.allSettled(waiting?[waiting]:[]);}
    assert.equal((await readOrder(exposed.orderId)).claimState,'QUARANTINED');
    assert.equal(await eventCount(exposed,'PAYMENT_RECONCILIATION'),1);
    assert.equal((await stock(plan)).stockQuantity,0);
    await assert.rejects(reconcile(exposed,randomUUID()),{code:'23514'});
    assert.equal((await reconcile(exposed,attempt)).status,'EXPIRED');
    assert.equal((await stock(plan)).stockQuantity,1);

    const failing=await reserve(plan,'cancel-in-backoff');
    const stopFailure=await selectiveFailure(failing);
    try {await deadline(failing);assert.equal(await expire(1),0);}
    finally {await stopFailure();}
    const [closed,idle]=await race([
      ['SELECT public.commerce_cancel_fixture%',()=>cancel(failing)],
      ['SELECT public.commerce_expire_fixture%',()=>expire(1)]
    ]);
    assert.equal(closed.status,'CANCELLED');
    assert.equal(idle,0);
    const next=await reserve(plan,'after-cancel-retry');
    assert.equal(next.allowanceId,failing.allowanceId);
    assert.notEqual(next.claimGeneration,failing.claimGeneration);
    await makeRetryDue(failing);
    assert.equal(await expire(1),0);
    assert.equal((await readOrder(next.orderId)).claimState,'RESERVED');
    assert.equal(await eventCount(failing,'EXPIRED'),0);
    await cancel(next);
    trace({evidence:'expiry-payment-fence',failed:'RESERVED',recovered:'QUARANTINED',stock:[0,0,1],oldGenerationIgnored:true});
  });

  await t.test('F01 metadata write failure, outer cancellation and ambiguous commit preserve authority',async()=>{
    const {fixtureExpirationProcessor}=await import('../dist/commerce/expiration-worker.js');
    const observations=[];
    const processTick=fixtureExpirationProcessor(fixture,s=>observations.push(s));
    const {plan,orders}=await overdueOrders('F01ABORT',2),[bad,healthy]=orders;
    await deadline(healthy);
    const cleanup=await selectiveFailure(bad);
    try {
      await owner.query("CREATE FUNCTION test_retry_write_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic retry row rejected'; END $$; CREATE TRIGGER test_retry_write_failure BEFORE INSERT ON commerce_expiration_retries FOR EACH ROW EXECUTE FUNCTION test_retry_write_failure()");
      try {
        assert.equal(await processTick(2),1);
        assert.deepEqual(observations.at(-1),{processed:1,orderFailures:1,metadataFailures:1,backoffDeferred:false});
        assert.equal(await retryOf(bad),undefined);
        assert.equal((await readOrder(bad.orderId)).claimState,'RESERVED');
        assert.equal(await eventCount(bad,'EXPIRED'),0);
        assert.equal((await stock(plan)).stockQuantity,1);
      } finally {await owner.query('DROP TRIGGER test_retry_write_failure ON commerce_expiration_retries; DROP FUNCTION test_retry_write_failure()');}
    } finally {await cleanup();}

    const later=await reserve(plan,'after-healthy-release');
    await deadline(later);
    const failOuter=await selectiveFailure(later,'EXPIRED','57014');
    try {
      const observed=observations.length;
      await assert.rejects(processTick(2),{code:'57014'});
      assert.equal(observations.length,observed);
      assert.equal((await readOrder(bad.orderId)).claimState,'RESERVED');
      assert.equal((await readOrder(later.orderId)).claimState,'RESERVED');
      assert.equal(await eventCount(bad,'EXPIRED'),0);
      assert.equal(await retryOf(later),undefined);
    } finally {await failOuter();}

    const lock=await owner.connect();
    try {
      await lock.query('BEGIN');
      await lock.query('SELECT id FROM commerce_orders WHERE id=$1 FOR UPDATE',[bad.orderId]);
      assert.equal(await processTick(1),1); // SKIP LOCKED can reach the later Order.
      assert.equal((await readOrder(later.orderId)).status,'EXPIRED');
      assert.equal((await readOrder(bad.orderId)).status,'PENDING_PAYMENT');
    } finally {await lock.query('ROLLBACK');lock.release();}

    let discarded=false;
    const lost=fixtureExpirationProcessor({connect:async()=>{
      const client=await fixture.connect();
      return {
        query:async(sql,params)=>{
          const result=await client.query(sql,params);
          if(sql==='COMMIT') throw new Error('synthetic lost commit response');
          return result;
        },
        release:destroy=>{discarded=destroy;client.release(destroy);},
      };
    }},()=>assert.fail('Ambiguous commit must not be reported as success'));
    await assert.rejects(lost(1),/lost commit response/);
    assert.equal(discarded,true);
    assert.equal((await readOrder(bad.orderId)).status,'EXPIRED');
    assert.equal(await processTick(1),0);
    assert.equal(await eventCount(bad,'EXPIRED'),1);
    assert.equal((await stock(plan)).stockQuantity,2);
    for(const role of [fixture,admin,gateway,publicRole]) {
      await assert.rejects(role.query('SELECT * FROM commerce_expiration_retries'),{code:'42501'});
      await assert.rejects(role.query('UPDATE commerce_expiration_retries SET failure_count=1'),{code:'42501'});
    }
    trace({evidence:'expiry-failure-containment',metadataFailureIsolated:true,outerRollback:true,skipLocked:true,
      committedDespiteLostReply:true,discardedConnection:discarded,duplicateEvents:0});
  });
  await t.test('restricted SQL and authenticated Admin reads preserve maintenance and financial boundaries',async()=>{
    const financial=await snapshot(moneyTables);
    const ledger=await snapshot(['commerce_orders','commerce_order_events']);
    for(const role of [admin,gateway,publicRole]) {
      for(const [sql,args] of [[checkoutSql,[customer,large.version,'denied',endpoints]],[expireSql,[10]],
        [exposureSql,[null,null,null,null,null]],[cancelSql,[null,null,null]],[reconcileSql,[null,null,null]],
        ['SELECT public.commerce_fixture_stock($1,$2)',[large.id,endpoints]],
        ['SELECT public.commerce_compatibility_at(NULL,NULL,NULL,NULL,NULL,NULL,NULL)',[]]]) {
        await assert.rejects(role.query(sql,args),{code:'42501'});
      }
      for(const sql of ['INSERT INTO commerce_orders(id) VALUES(NULL)','UPDATE commerce_orders SET status=status',
        'UPDATE commerce_order_events SET reason=reason','INSERT INTO checkout_policies(revision,hold_seconds) VALUES(100,1)',
        'SELECT credential,fingerprint FROM sources','INSERT INTO source_assignments(id) VALUES(NULL)']) {
        await assert.rejects(role.query(sql),{code:'42501'});
      }
    }
    for(const role of [gateway,publicRole]) {
      await assert.rejects(role.query('SELECT public.commerce_public_stock($1,$2)',[large.id,endpoints]),{code:'42501'});
      await assert.rejects(role.query('SELECT public.commerce_orders_read(NULL,1,0,false)'),{code:'42501'});
    }
    for(const key of [null,'invalid-token',consumer]) {
      await http('GET','/admin/orders',undefined,401,key);
      await http('GET','/admin/plans/'+large.id+'/inventory',undefined,401,key);
      await http('GET','/admin/inventory/reservations',undefined,401,key);
    }
    await http('GET','/admin/orders/'+randomUUID(),undefined,404);
    await http('GET','/admin/plans/'+large.id+'/inventory?synthetic=true',undefined,400);
    await http('GET','/admin/orders?limit=101',undefined,400);
    await http('POST','/admin/orders',{paid:false,safeToRelease:true},404);
    await http('POST','/v1/responses',{model:'commerce-upstream',input:'fixture'},503,consumer);
    await http('GET','/v1/models',undefined,503,consumer);
    await http('POST','/admin/customers/'+customer+'/entitlements',{planVersionId:large.version},503);
    const safe=await http('GET','/admin/orders?limit=3&offset=1');
    assert.ok(safe.data.length<=3);
    assert.equal(safe.limit,3);
    assert.equal(safe.offset,1);
    assert.doesNotMatch(JSON.stringify(safe),/fingerprint|nonce|auth_tag|credential|synthetic-commerce-/);
    assert.deepEqual(await snapshot(moneyTables),financial);
    assert.deepEqual(await snapshot(['commerce_orders','commerce_order_events']),ledger);
    assert.equal(posts,0);
  });
});
