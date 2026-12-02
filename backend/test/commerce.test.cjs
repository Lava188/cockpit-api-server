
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
function assertRedacted(value, ...secrets) {
  const serialized=JSON.stringify(value);
  assert.ok(!/gw_[A-Za-z0-9_-]{43}|synthetic-commerce-|\bBearer\s+\S+|\b[a-f0-9]{64}\b/i.test(serialized),
    'response contains credential-shaped material');
  for(const secret of secrets) assert.ok(!serialized.includes(secret),'response contains a known fixture secret');
  function check(element) {
    if(!element || typeof element!=='object') return;
    for(const [field,entry] of Object.entries(element)) {
      if(field==='credentialRevisionId' || field==='credential_revision_id') {
        assert.ok(typeof entry==='string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(entry),
          'credential revision must contain only UUID metadata');
      } else if(['input_tokens','output_tokens','total_tokens','cached_input_tokens','reasoning_output_tokens'].includes(field)) {
        assert.ok(entry===null || (typeof entry==='number' && Number.isSafeInteger(entry) && entry>=0) ||
          (typeof entry==='string' && /^\d{1,16}$/.test(entry)),'Usage token counts must contain only numeric metadata');
      } else {
        assert.ok(!/credential|fingerprint|nonce|authtag|ciphertext|encrypted|encryptionkey|apikey|secret|password|token|digest|hash|processid/
          .test(field.replaceAll('_','').toLowerCase()),'response contains a sensitive field');
      }
      check(entry);
    }
  }
  check(value);
}

test('Task C inventory, reservation and expiration on real restricted PostgreSQL',async t=>{
  let app,db,posts=0;
  const pools=[];
  let mockExecution=null;
  const upstream=createServer((req,res)=>{
    if(req.method==='POST')posts++;
    if(mockExecution){void mockExecution(req,res).catch(()=>res.destroy());return;}
    res.end('{}');
  });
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
  async function catalog(code,durations=[120,300],requirements={}) {
    const product=await value("SELECT subscription_create_product($1,$2,'Fixture',NULL,'ACTIVE') AS result",[category,code]);
    const tier=await value("SELECT subscription_create_tier($1,$2,'Fixture',NULL,$3) AS result",[product,code,requirements]);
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
  async function declare(s,cat,validity=minutes(4800),plans=cat.plans,capabilities=[]) {
    return value("SELECT public.source_submit_profile($1,$2,$3,$7,NULL,NULL,$4,$5,ARRAY['commerce-upstream'],$6) AS result",
      [s,cat.product,plans.map(plan=>plan.version),validity,[cat.model],actor,capabilities]);
  }
  async function review(s,p,realm='fixture',kindList=categories,decision='APPROVED',validUntil=minutes(1800)) {
    const method=realm==='fixture'?'SYNTHETIC_FIXTURE':'OWNER_REVIEW';
    for(const kind of kindList) await owner.query('SELECT public.source_submit_evidence($1,$2,$3,$4,$5,$6,$7,$8)',
      [s,p,kind,method,createHash('sha256').update('synthetic-commerce:'+kind).digest('hex'),minutes(-4),validUntil,actor]);
    await owner.query("SELECT public.source_review_profile($1,$2,$3,'REVIEWED',$4)",[s,p,decision,actor]);
  }
  async function source(cat,resource,options={}) {
    const {realm='fixture',type='MANUAL',expiry=minutes(5000),priority=100,verify=true,validity,
      evidenceExpiry,plans,capabilities,identityResource=resource}=options;
    const s=randomUUID(),encrypted=credentials.encrypt('synthetic-commerce-'+s,s);
    await owner.query('SELECT public.source_import_unverified($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',
      [s,'Fixture Source','fixture',endpoint,type,['commerce-upstream'],expiry,priority,encrypted.credential,encrypted.nonce,
        encrypted.auth_tag,encrypted.key_version,encrypted.fingerprint]);
    const association=await bind(s,identityResource,realm);
    if(verify) await review(s,await declare(s,cat,validity,plans,capabilities),realm,categories,'APPROVED',evidenceExpiry);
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
    await assert.rejects(cancel(winner,otherCustomer),{code:'P0002'});
    await cancel(winner);
    assert.equal((await readOrder(winner.orderId)).claimState,'RELEASED');
    const invalidScope={operation_key:"'cross-scope-claim'",internal_grant:'true',status:"'FULFILLED'",
      price_amount:'0',reason:"'INTERNAL_GRANT'"};
    const scopeValues=names.map((name,index)=>invalidScope[name]??values[index]);
    await assert.rejects(owner.query('INSERT INTO commerce_orders('+names.join(',')+') SELECT '+scopeValues.join(',')+
      ' FROM commerce_orders WHERE id=$1',[winner.orderId]),{code:'23514',constraint:'commerce_orders_fulfillment_scope_check'});
    assert.equal((await owner.query("SELECT 1 FROM commerce_orders WHERE allowance_id=$1 AND operation_key='cross-scope-claim'",
      [first.allowanceId])).rowCount,0);
    values[names.indexOf('allowance_id')]='gen_random_uuid()';
    await assert.rejects(owner.query('INSERT INTO commerce_orders('+names.join(',')+') SELECT '+values.join(',')+' FROM commerce_orders WHERE id=$1',[winner.orderId]),{code:'23503'});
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
    const protectedTables=['commerce_orders','commerce_order_events','commerce_payment_facts','commerce_payment_events',
      'commerce_fulfillments','commerce_fulfillment_retries','subscription_executions'];
    const ledger=await snapshot(protectedTables);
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
    await http('POST','/admin/orders',{customerId:customer,planVersionId:large.version,operationReference:'maintenance-denied'},503);
    await http('POST','/v1/responses',{model:'commerce-upstream',input:'fixture'},503,consumer);
    await http('GET','/v1/models',undefined,503,consumer);
    await http('POST','/admin/customers/'+customer+'/entitlements',{planVersionId:large.version},503);
    const safe=await http('GET','/admin/orders?limit=3&offset=1');
    assert.ok(safe.data.length<=3);
    assert.equal(safe.limit,3);
    assert.equal(safe.offset,1);
    assertRedacted(safe,token,consumer);
    assert.deepEqual(await snapshot(moneyTables),financial);
    assert.deepEqual(await snapshot(protectedTables),ledger);
    assert.equal(posts,0);
  });

  const verifyPayment='SELECT public.commerce_verify_payment_fixture($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS result';
  const fulfillPayment='SELECT public.commerce_fulfill_fixture($1,$2,$3,$4) AS result';
  const paymentFunctions=[
    'commerce_verify_payment_fixture(uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,timestamptz,text)',
    'commerce_fulfill_fixture(uuid,uuid,text,text[])','commerce_fulfillment_status_fixture(uuid)',
    'commerce_lease_fulfillment_fixture(integer,uuid)','commerce_reissue_key_fixture(uuid,uuid,integer,uuid,uuid,text)',
    'commerce_note_fulfillment_failure_fixture(uuid,uuid)',
    'commerce_classify_elapsed_fixture(uuid,uuid)',
    'commerce_delivery_fixture(uuid,uuid,uuid,integer,boolean)','commerce_candidates_fixture(uuid,uuid,text)',
  ];
  const {FixtureFulfillment}=await import('../dist/commerce/fixture-fulfillment.js');
  const issuer=new ApiKeysRepository({pool:owner},new ConfigService(process.env));
  const fulfillment=new FixtureFulfillment(fixture,issuer,()=>endpoints);
  const digest=createHash('sha256').update('synthetic verification fixture').digest('hex');
  async function authorize(order) {
    const attemptId=randomUUID();
    assert.equal(await expose(order,attemptId),true);
    const succeededAt=await value(`SELECT occurred_at::text AS result FROM commerce_order_events
      WHERE order_id=$1 AND event='EXPOSURE_AUTHORIZED'`,[order.orderId]);
    return {customerId:order.customerId,orderId:order.orderId,claimGeneration:order.claimGeneration,attemptId,
      provider:'synthetic',merchantRealm:'local',transactionId:randomUUID(),eventId:randomUUID(),
      amount:order.priceAmount,currency:order.currency,succeededAt,payloadDigest:digest};
  }
  const paymentArgs=e=>[e.customerId,e.orderId,e.claimGeneration,e.attemptId,e.provider,e.merchantRealm,
    e.transactionId,e.eventId,e.amount,e.currency,e.succeededAt,e.payloadDigest];
  const verify=(e,pool=fixture)=>value(verifyPayment,paymentArgs(e),pool);
  const finish=(paymentId,pool=fixture)=>{
    const key=issuer.generate();
    return value(fulfillPayment,[paymentId,key.id,key.hash,endpoints],pool);
  };
  const fixtureCandidates=(who,key,model)=>fixture.query('SELECT * FROM commerce_candidates_fixture($1,$2,$3)',[who,key,model]);
  const historicalMoney=moneyTables.filter(name=>!['entitlements','api_keys','source_assignments'].includes(name));
  await owner.query('GRANT EXECUTE ON FUNCTION '+paymentFunctions.map(fn=>'public.'+fn).join(',')+' TO commerce_fixture');

  await t.test('Task D paid purchase consumes the same allowance and delivers a single restricted fixture key',async()=>{
    await hold(600);
    const before=await snapshot(historicalMoney);
    const testCat=await catalog('D_PAID',[120]),[plan]=testCat.plans;
    for(let index=0;index<5;index++) await source(testCat,'paid-unit-'+index);
    await source(testCat,'paid-unit-0',{priority:500});
    const traceStock=[(await stock(plan)).stockQuantity];
    const order=await reserve(plan,'d-purchase',customer);
    traceStock.push((await stock(plan)).stockQuantity);
    const evidence=await authorize(order);
    let received;
    const receiver={customerId:customer,async receive(meta,raw){
      assert.match(raw,/^gw_[A-Za-z0-9_-]{43}$/);
      assert.equal((await readOrder(order.orderId)).status,'FULFILLED');
      assert.equal(await value('SELECT key_hash AS result FROM api_keys WHERE id=$1',[meta.keyId]),issuer.hash(raw));
      received={id:meta.keyId,raw};
      return true;
    }};
    const accepted=await fulfillment.accept(evidence,receiver);
    assert.equal(accepted.fulfillment.outcome,'FULFILLED');
    const first=accepted.fulfillment;
    assert.equal(first.keyId,received?.id);
    assert.doesNotMatch(JSON.stringify(accepted),/gw_[A-Za-z0-9_-]{43}|key_hash/);
    traceStock.push((await stock(plan)).stockQuantity);
    const meta=await readOrder(order.orderId);
    assert.equal(meta.claimGeneration,order.claimGeneration);
    assert.equal(meta.claimState,'ALLOCATED');
    assert.equal(meta.allowanceId,order.allowanceId);
    assert.equal(meta.fulfillment.delivery,'ACKNOWLEDGED');
    assert.equal(meta.outstandingPaymentCount,0);
    const record=(await owner.query(`SELECT e.*,k.expires_at key_expires,k.policy_type,k.auto_switch,k.preferred_entitlement_id,
      e.starts_at=p.succeeded_at AS anchored,e.expires_at=p.succeeded_at+interval '120 seconds' AS full_interval,
      e.activated_at=f.fulfilled_at AND e.activated_at>p.succeeded_at AS actual_activation
      FROM commerce_fulfillments f JOIN commerce_payment_facts p ON p.id=f.payment_id
      JOIN entitlements e ON e.id=f.entitlement_id JOIN api_keys k ON k.id=f.initial_key_id WHERE f.order_id=$1`,[order.orderId])).rows[0];
    assert.equal(record.status,'ACTIVE');
    assert.equal(record.client_id,customer);
    assert.equal(record.grant_actor,null);
    assert.equal(record.balance_units,'0');
    assert.equal(record.reserved_units,'0');
    assert.ok(record.anchored && record.full_interval && record.actual_activation);
    assert.equal(record.policy_type,'RESTRICTED');
    assert.equal(record.auto_switch,false);
    assert.equal(record.preferred_entitlement_id,first.entitlementId);
    assert.deepEqual(record.key_expires,record.expires_at);
    assert.equal((await fixtureCandidates(customer,first.keyId,'d_paid-model')).rows[0]?.entitlement_id,first.entitlementId);
    assert.equal((await gateway.query('SELECT * FROM subscription_candidates($1,$2,$3)',
      [customer,first.keyId,'d_paid-model'])).rowCount,0);
    await http('GET','/v1/models',undefined,503,received.raw);
    await http('POST','/v1/responses',{model:'d_paid-model',input:'fixture'},503,received.raw);
    assert.equal((await http('GET','/admin/customers/'+customer+'/entitlements/'+first.entitlementId)).source_allocation_status,'ALLOCATED');
    await assert.rejects(admin.query("UPDATE api_keys SET policy_type='UNIVERSAL' WHERE id=$1",[first.keyId]),{code:'23514'});
    const replay=await fulfillment.accept(evidence,{customerId:customer,receive:async()=>assert.fail('Replay disclosed a key')});
    assert.equal(replay.payment.paymentId,accepted.payment.paymentId);
    assert.equal(replay.fulfillment.keyId,first.keyId);
    assert.equal(replay.fulfillment.created,false);
    traceStock.push((await stock(plan)).stockQuantity);
    assert.deepEqual(traceStock,[5,4,4,4]);

    const secondOrder=await reserve(plan,'d-independent',customer);
    assert.notEqual(secondOrder.allowanceId,order.allowanceId);
    const secondEvidence=await authorize(secondOrder);
    await assert.rejects(verify({...secondEvidence,transactionId:evidence.transactionId}),{code:'23505'});
    const second=(await fulfillment.accept(secondEvidence)).fulfillment;
    assert.equal(second.outcome,'FULFILLED');
    assert.equal(second.delivery,'REQUIRED');
    assert.notEqual(second.entitlementId,first.entitlementId);
    assert.equal((await fixtureCandidates(customer,first.keyId,'d_paid-model')).rowCount,1);
    const universal=await issuer.create(owner,customer);
    await admin.query('UPDATE api_keys SET preferred_entitlement_id=$1 WHERE id=$2',[second.entitlementId,universal.id]);
    assert.deepEqual((await fixtureCandidates(customer,universal.id,'d_paid-model')).rows.map(r=>r.entitlement_id),
      [second.entitlementId,first.entitlementId]);
    const thirdOrder=await reserve(plan,'d-independent-third',customer);
    const third=(await fulfillment.accept(await authorize(thirdOrder))).fulfillment;
    assert.equal(third.outcome,'FULFILLED');
    assert.equal(new Set([order,secondOrder,thirdOrder].map(item=>item.allowanceId)).size,3);
    assert.equal(new Set([first,second,third].map(item=>item.entitlementId)).size,3);
    assert.equal(new Set([first,second,third].map(item=>item.keyId)).size,3);

    const additional=await fulfillment.accept({...evidence,transactionId:randomUUID(),eventId:randomUUID()});
    assert.equal(additional.payment.exception,'ADDITIONAL_PAYMENT');
    assert.equal(additional.fulfillment,null);
    const digestConflict={...evidence,payloadDigest:'0'.repeat(64)};
    await assert.rejects(verify(digestConflict),{code:'23505'});
    assert.equal((await verify({...evidence,eventId:randomUUID()})).paymentId,accepted.payment.paymentId);
    await assert.rejects(owner.query('UPDATE commerce_payment_facts SET amount=amount+1 WHERE id=$1',[accepted.payment.paymentId]),{code:'23514'});

    const operation=randomUUID(),replacement=await fulfillment.reissue(receiver,first.entitlementId,1,operation);
    assert.equal(replacement.generation,2);
    assert.equal(replacement.keyId,received.id);
    assert.equal((await owner.query('SELECT active,revoked_at FROM api_keys WHERE id=$1',[first.keyId])).rows[0].active,false);
    const replayReissue=await fulfillment.reissue(receiver,first.entitlementId,1,operation);
    assert.equal(replayReissue.created,false);
    assert.equal(replayReissue.keyId,replacement.keyId);
    await assert.rejects(fulfillment.reissue(receiver,first.entitlementId,1,randomUUID()),{code:'23514'});
    await assert.rejects(fulfillment.reissue({customerId:otherCustomer,receive:receiver.receive},first.entitlementId,2,randomUUID()),{code:'P0002'});
    assert.equal(await value(`SELECT k.expires_at=e.expires_at AS result FROM api_keys k
      JOIN entitlements e ON e.id=k.preferred_entitlement_id WHERE k.id=$1`,[replacement.keyId]),true);
    await owner.query('SELECT public.source_disable($1)',[order.sourceId]);
    await admin.query("SELECT public.catalog_revoke($1,$2,'Fixture containment',$3)",[customer,first.entitlementId,actor]);
    assert.equal((await fixtureCandidates(customer,replacement.keyId,'d_paid-model')).rowCount,0);
    assert.equal((await readOrder(order.orderId)).claimState,'ALLOCATED');
    await source(testCat,'paid-unit-0',{priority:600});
    assert.equal((await stock(plan)).stockQuantity,2);
    assert.equal((await http('GET','/admin/orders/'+order.orderId+'/allocation')).keyId,replacement.keyId);
    const reads=[await http('GET','/admin/payments/'+accepted.payment.paymentId),
      await http('GET','/admin/fulfillment/obligations?limit=100'),await http('GET','/admin/allocations')];
    assert.ok(reads[1].data.some(row=>row.paymentId===additional.payment.paymentId));
    assertRedacted(reads,token,consumer);
    assert.deepEqual(await snapshot(historicalMoney),before);
    assert.equal(posts,0);
    trace({evidence:'paid-business',stock:traceStock,claim:'ALLOCATED',independentAllowances:3,
      replayKeptOne:true,reissueGeneration:replacement.generation,revocationKeptStock:true});
  });

  await t.test('Task D keeps rejected and exceptional verified payments separate from fulfillment authority',async()=>{
    const cat=await catalog('D_PAYMENT',[120]),[plan]=cat.plans;
    await source(cat,'payment-unit');
    const order=await reserve(plan,'d-verify');
    await assert.rejects(verify({customerId:customer,orderId:order.orderId,claimGeneration:order.claimGeneration,
      attemptId:randomUUID(),provider:'synthetic',merchantRealm:'local',transactionId:randomUUID(),eventId:randomUUID(),
      amount:order.priceAmount,currency:'XTR',succeededAt:minutes(-1),payloadDigest:digest}),{code:'P0002'});
    const e=await authorize(order);
    for(const variant of [{orderId:randomUUID()},{claimGeneration:randomUUID()},{attemptId:randomUUID()},{customerId:otherCustomer}]) {
      await assert.rejects(verify({...e,...variant}),{code:'P0002'});
    }
    await assert.rejects(verify({...e,succeededAt:minutes(60)}),{code:'22023'});
    const wrong=[
      [{amount:(BigInt(e.amount)-1n).toString()},'PRICE_MISMATCH'],
      [{amount:(BigInt(e.amount)+1n).toString()},'PRICE_MISMATCH'],
      [{currency:'USD'},'CURRENCY_MISMATCH'],
      [{succeededAt:minutes(-60)},'PAYMENT_BEFORE_AUTHORIZATION'],
    ];
    for(const [change,reason] of wrong) {
      const p=await fulfillment.accept({...e,...change,eventId:randomUUID(),transactionId:randomUUID()});
      assert.equal(p.payment.exception,reason);
      assert.equal(p.fulfillment,null);
      await assert.rejects(finish(p.payment.paymentId),{code:'23514'});
    }
    await cancel(order);
    await assert.rejects(reconcile(order,e.attemptId),{code:'23514'});
    assert.equal((await readOrder(order.orderId)).claimState,'QUARANTINED');
    for(const role of [admin,gateway,publicRole]) {
      await assert.rejects(verify(e,role),{code:'42501'});
      await assert.rejects(finish(randomUUID(),role),{code:'42501'});
      await assert.rejects(role.query('SELECT commerce_reissue_key_fixture(NULL,NULL,NULL,NULL,NULL,NULL)'),{code:'42501'});
    }
    for(const role of [fixture,admin,gateway,publicRole]) {
      for(const table of ['commerce_payment_facts','commerce_payment_events','commerce_fulfillments','commerce_delivery_keys','commerce_fulfillment_retries']) {
        await assert.rejects(role.query('SELECT * FROM '+table),{code:'42501'});
        await assert.rejects(role.query('INSERT INTO '+table+' DEFAULT VALUES'),{code:'42501'});
      }
      await assert.rejects(role.query('INSERT INTO entitlements DEFAULT VALUES'),{code:'42501'});
    }
    await http('GET','/admin/payments',undefined,401,null);
    await http('GET','/admin/allocations?limit=101',undefined,400);
    await http('POST','/admin/payments',{paid:true},404);
  });

  const due=paymentId=>owner.query("UPDATE commerce_fulfillment_retries SET next_retry_at=clock_timestamp()-interval '1 second' WHERE payment_id=$1",[paymentId]);
  async function denyInsert(table, orderId) {
    await owner.query(`CREATE FUNCTION task_d_injected_failure() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_NARGS=0 OR to_jsonb(NEW)->>'order_id'=TG_ARGV[0] THEN
          RAISE EXCEPTION 'Synthetic insert failure';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER task_d_injected_failure BEFORE INSERT ON public.${table}
      FOR EACH ROW EXECUTE FUNCTION task_d_injected_failure(${orderId?`'${orderId}'`:''})`);
    return ()=>owner.query('DROP TRIGGER task_d_injected_failure ON public.'+table+'; DROP FUNCTION task_d_injected_failure()');
  }

  await t.test('Task D survives fulfillment write failures, missing retry metadata and concurrent recovery',async()=>{
    const testCat=await catalog('D_RECOVERY',[300]),[plan]=testCat.plans;
    const failures=['source_assignments','entitlements','api_keys','commerce_fulfillments','commerce_delivery_keys'];
    for(let i=0;i<=failures.length;i++) await source(testCat,'recovery-unit-'+i);
    const ids=[];
    let persistentOrderId;
    for(const table of failures) {
      const order=await reserve(plan,'d-fail-'+table);
      persistentOrderId??=order.orderId;
      const evidence=await authorize(order);
      const before=await snapshot(['source_assignments','entitlements','api_keys','commerce_fulfillments','commerce_delivery_keys',...historicalMoney]);
      const restore=await denyInsert(table);
      try {
        const failed=await fulfillment.accept(evidence);
        ids.push(failed.payment.paymentId);
        assert.equal(failed.fulfillment.outcome,'OUTSTANDING');
        assert.deepEqual(await snapshot(Object.keys(before)),before);
        assert.equal((await readOrder(order.orderId)).status,'PAID_PENDING_FULFILLMENT');
        const outstanding=await http('GET','/admin/payments/'+failed.payment.paymentId);
        assert.equal(outstanding.fulfillment,'OUTSTANDING');
        assert.equal(outstanding.reason,'LOCAL_FULFILLMENT_FAILED');
        assert.equal(await value(`SELECT next_retry_at BETWEEN now()+interval '20 seconds' AND now()+interval '30 seconds' AS result
          FROM commerce_fulfillment_retries WHERE payment_id=$1`,[failed.payment.paymentId]),true);
        assert.equal(await fulfillment.recover(1),0);
      } finally {await restore();}
      await assert.rejects(owner.query(`UPDATE commerce_orders SET status='FULFILLED',reason='SYNTHETIC_FULFILLED'
        WHERE id=$1`,[order.orderId]),{code:'23514'});
    }
    await owner.query(`CREATE FUNCTION task_d_wrong_owner() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN NEW.customer_id:=TG_ARGV[0]::uuid; RETURN NEW; END $$;
      CREATE TRIGGER task_d_wrong_owner BEFORE INSERT ON commerce_fulfillments
      FOR EACH ROW EXECUTE FUNCTION task_d_wrong_owner('${otherCustomer}')`);
    try {
      await assert.rejects(finish(ids[0]),{code:'23503'});
      assert.equal((await readOrder(persistentOrderId)).claimState,'QUARANTINED');
    } finally {
      await owner.query('DROP TRIGGER task_d_wrong_owner ON commerce_fulfillments; DROP FUNCTION task_d_wrong_owner()');
    }
    const last=await reserve(plan,'d-metadata-fail');
    const lastEvidence=await authorize(last);
    const unlog=await denyInsert('commerce_fulfillment_retries');
    let lastPay;
    try {
      const result=await fulfillment.accept(lastEvidence);
      lastPay=result.payment.paymentId;
      assert.equal(result.fulfillment.outcome,'OUTSTANDING');
      assert.equal((await http('GET','/admin/payments/'+lastPay)).fulfillment,'OUTSTANDING');
      assert.equal(await value('SELECT 1 AS result FROM commerce_fulfillment_retries WHERE payment_id=$1',[lastPay]),undefined);
    } finally { await unlog(); }
    await due(ids[0]);
    const restore=await denyInsert('commerce_fulfillments',persistentOrderId);
    const restarted=new FixtureFulfillment(fixture,issuer,()=>endpoints);
    let processors;
    try {
      assert.equal(await fulfillment.recover(1),0);
      assert.equal(await value(`SELECT attempt_count AS result FROM commerce_fulfillment_retries WHERE payment_id=$1`,[ids[0]]),2);
      processors=await Promise.all([fulfillment.recover(1),restarted.recover(1)]);
      assert.equal(processors.reduce((a,b)=>a+b,0),1);
      assert.equal((await readOrder(last.orderId)).status,'FULFILLED');
      assert.equal((await readOrder(persistentOrderId)).claimState,'QUARANTINED');
    } finally { await restore(); }
    for(const id of ids) await due(id);
    assert.equal(await restarted.recover(10),5);
    assert.equal(await fulfillment.recover(10),0);
    const rows=(await owner.query('SELECT payment_id FROM commerce_fulfillments WHERE payment_id=ANY($1)',[[...ids,lastPay]])).rows;
    assert.equal(rows.length,6);
    assert.equal((await stock(plan)).stockQuantity,0);
    await assert.rejects(owner.query(`INSERT INTO entitlements(client_id,plan_version_id,status,starts_at,expires_at,activated_at,
      grant_reference,grant_reason,grant_immediate,commercial_kind)
      VALUES($1,$2,'ACTIVE',now(),now()+interval '300 seconds',now(),'paid:forged','Fixture',true,'SUBSCRIPTION')`,
      [customer,plan.version]),{code:'23514'});
    trace({evidence:'paid-recovery',isolatedFaults:failures,missingMetadataVisible:true,recovered:rows.length,concurrent:processors});
  });

  function loseCommitFor(pattern,commitBeforeLoss=true) {
    let discarded=false;
    let lost=false;
    const service=new FixtureFulfillment({connect:async()=>{
      const client=await fixture.connect();
      let shouldLose=false;
      return {
        query:async(sql,params)=>{
          if(sql.includes(pattern)) shouldLose=true;
          if (shouldLose && !lost && sql==='COMMIT' && !commitBeforeLoss) {
            lost=true;
            throw new Error('Synthetic unconfirmed COMMIT');
          }
          const result=await client.query(sql,params);
          if(shouldLose && !lost && sql==='COMMIT') {
            lost=true;
            throw new Error('Synthetic lost COMMIT acknowledgement');
          }
          return result;
        },
        release:destroy=>{discarded||=destroy;client.release(destroy);},
      };
    }},issuer,()=>endpoints);
    return {service,lost:()=>lost&&discarded};
  }

  await t.test('Task D separates COMMIT ambiguity and lost delivery from commercial replay',async()=>{
    const testCat=await catalog('D_AMBIGUOUS',[300]),[plan]=testCat.plans;
    for(let i=0;i<5;i++) await source(testCat,'ambiguous-unit-'+i);
    const order=await reserve(plan,'d-ambiguous-record');
    const evidence=await authorize(order);
    const first=loseCommitFor('commerce_verify_payment_fixture');
    await assert.rejects(first.service.accept(evidence),/COMMIT acknowledgement/);
    assert.equal(first.lost(),true);
    assert.equal((await readOrder(order.orderId)).status,'PAID_PENDING_FULFILLMENT');
    assert.equal((await fulfillment.accept(evidence)).fulfillment.outcome,'FULFILLED');

    const second=await reserve(plan,'d-ambiguous-fulfill');
    const secondEvidence=await authorize(second);
    const finished=loseCommitFor('commerce_fulfill_fixture');
    let disclosures=0;
    const receiver={customerId:customer,receive:async()=>{disclosures++;return true;}};
    const uncertain=await finished.service.accept(secondEvidence,receiver);
    assert.equal(finished.lost(),true);
    assert.equal(uncertain.fulfillment.created,false);
    assert.equal(uncertain.fulfillment.outcome,'FULFILLED');
    assert.equal(disclosures,0);
    assert.equal((await fulfillment.accept(secondEvidence,receiver)).fulfillment.keyId,uncertain.fulfillment.keyId);
    assert.equal(disclosures,0);
    assert.equal((await readOrder(second.orderId)).fulfillment.delivery,'REQUIRED');

    const third=await reserve(plan,'d-delivery-lost');
    const thirdEvidence=await authorize(third);
    const notAcknowledged={customerId:customer,receive:async()=>{disclosures++;throw new Error('Synthetic disclosure interruption');}};
    const delivered=(await fulfillment.accept(thirdEvidence,notAcknowledged)).fulfillment;
    assert.equal(disclosures,1);
    assert.equal((await readOrder(third.orderId)).fulfillment.delivery,'UNCERTAIN');
    assert.equal((await fulfillment.accept(thirdEvidence,receiver)).fulfillment.keyId,delivered.keyId);
    assert.equal(disclosures,1);
    const restore=await denyInsert('commerce_delivery_keys');
    try {
      await assert.rejects(fulfillment.reissue(receiver,delivered.entitlementId,1,randomUUID()),{code:'P0001'});
      assert.equal(await value('SELECT active AS result FROM api_keys WHERE id=$1',[delivered.keyId]),true);
    } finally {await restore();}
    const operation=randomUUID(), lostReissue=loseCommitFor('commerce_reissue_key_fixture');
    await assert.rejects(lostReissue.service.reissue(receiver,delivered.entitlementId,1,operation),/COMMIT acknowledgement/);
    assert.equal(lostReissue.lost(),true);
    const replay=await fulfillment.reissue(receiver,delivered.entitlementId,1,operation);
    assert.equal(replay.generation,2);
    assert.equal(replay.created,false);
    assert.equal(disclosures,1);
    assert.equal((await stock(plan)).stockQuantity,2);

    const fourth=await reserve(plan,'d-ambiguous-delivery-authority');
    const deliveryLost=loseCommitFor('commerce_delivery_fixture');
    const result=await deliveryLost.service.accept(await authorize(fourth),receiver);
    assert.equal(result.fulfillment.outcome,'FULFILLED');
    assert.equal(deliveryLost.lost(),true);
    assert.equal(disclosures,1);
    assert.equal((await readOrder(fourth.orderId)).fulfillment.delivery,'UNCERTAIN');
    const fifth=await reserve(plan,'d-unconfirmed-outstanding');
    const missing=loseCommitFor('commerce_fulfill_fixture',false);
    const outstanding=await missing.service.accept(await authorize(fifth),receiver);
    assert.equal(missing.lost(),true);
    assert.equal(outstanding.fulfillment.reason,'FULFILLMENT_OUTCOME_UNCONFIRMED');
    assert.equal(disclosures,1);
    assert.equal((await http('GET','/admin/payments/'+outstanding.payment.paymentId)).reason,'FULFILLMENT_OUTCOME_UNCONFIRMED');
    await due(outstanding.payment.paymentId);
    assert.equal(await fulfillment.recover(1),1);
    assert.equal((await readOrder(fifth.orderId)).status,'FULFILLED');
    trace({evidence:'paid-commit-and-delivery',paymentLostReply:true,fulfillmentLostReply:true,
      disclosureAuthorityLostReply:true,reissueLostReply:true,unconfirmedFulfillmentRecovered:true,duplicateDisclosure:false});
  });

  await t.test('Task D payment deadline, release and duplicate fulfillment races preserve claim ownership',async()=>{
    await hold(2);
    const testCat=await catalog('D_RACE',[300]),[plan]=testCat.plans;
    await source(testCat,'race-unit-1');
    await source(testCat,'race-unit-2');
    const order=await reserve(plan,'d-race-original');
    const e=await authorize(order);
    await deadline(order);
    const [expiring,paying]=await race([
      ['SELECT public.commerce_expire_fixture%',()=>expire(100)],
      ['SELECT public.commerce_verify_payment_fixture%',()=>verify(e)],
    ]);
    assert.ok(expiring>=1);
    assert.equal(paying.automaticFulfillment,true);
    assert.equal((await readOrder(order.orderId)).claimState,'QUARANTINED');
    await assert.rejects(reconcile(order,e.attemptId),{code:'23514'});
    const [first,second]=await race([
      ['SELECT public.commerce_fulfill_fixture%',()=>finish(paying.paymentId)],
      ['SELECT public.commerce_fulfill_fixture%',()=>finish(paying.paymentId)],
    ]);
    assert.equal(first.created,true);
    assert.equal(second.created,false);
    assert.equal(second.keyId,first.keyId);
    assert.equal((await readOrder(order.orderId)).claimState,'ALLOCATED');
    const oldBuyer=await addCustomer();
    const old=await reserve(plan,'d-race-release',oldBuyer);
    const oldEvidence=await authorize(old);
    const deadlineExact=await value('SELECT payment_deadline::text AS result FROM commerce_orders WHERE id=$1',[old.orderId]);
    await deadline(old);
    const exact=await verify({...oldEvidence,succeededAt:deadlineExact});
    assert.equal(exact.exception,'PAYMENT_AFTER_DEADLINE');
    await cancel(old);
    await assert.rejects(reconcile(old,oldEvidence.attemptId),{code:'23514'});

    await source(testCat,'race-unit-3');
    const released=await reserve(plan,'d-race-reconcile',oldBuyer);
    const contradictory=await authorize(released);
    assert.equal((await cancel(released)).claimState,'QUARANTINED');
    const [release,newOrder,later]=await race([
      ['SELECT public.commerce_reconcile_fixture%',()=>reconcile(released,contradictory.attemptId)],
      ['SELECT public.commerce_checkout_fixture%',()=>reserve(plan,'d-race-reowned',customer)],
      ['SELECT public.commerce_verify_payment_fixture%',()=>verify(contradictory)],
    ]);
    assert.equal(release.claimState,'RELEASED');
    assert.equal(later.exception,'CLAIM_RELEASED');
    assert.equal(newOrder.allowanceId,released.allowanceId);
    assert.notEqual(newOrder.claimGeneration,released.claimGeneration);
    await assert.rejects(finish(later.paymentId),{code:'23514'});
    assert.equal((await readOrder(newOrder.orderId)).claimState,'RESERVED');
    assert.equal((await http('GET','/admin/payments/'+later.paymentId)).reason,'CLAIM_RELEASED');
    const newEvidence=await authorize(newOrder);
    const [recorded,cancelled]=await race([
      ['SELECT public.commerce_verify_payment_fixture%',()=>verify(newEvidence)],
      ['SELECT public.commerce_cancel_fixture%',()=>cancel(newOrder)],
    ]);
    assert.ok(recorded.automaticFulfillment);
    assert.equal(cancelled.status,'PAID_PENDING_FULFILLMENT');
    await expire(100);
    assert.equal((await readOrder(order.orderId)).claimState,'ALLOCATED');
    assert.equal((await readOrder(newOrder.orderId)).claimState,'QUARANTINED');
    assert.equal((await finish(recorded.paymentId)).outcome,'FULFILLED');
    trace({evidence:'paid-race',delayedValid:true,deadlineExceptional:true,releaseWon:true,newGenerationProtected:true,
      duplicateFulfillment:false});
  });

  await t.test('Task D requires complete purchased rights and current compatibility after locking',async()=>{
    await hold(600);
    const setup=async (label,requiredCapabilities=[])=>{
      const catalogState=await catalog('D_'+label,[120],{requiredCapabilities}),[plan]=catalogState.plans;
      const s=await source(catalogState,'d-compat-'+label,{capabilities:requiredCapabilities});
      const order=await reserve(plan,'d-compat-'+label,await addCustomer());
      const evidence=await authorize(order);
      const payment=await verify(evidence);
      return {catalogState,plan,s,order,payment};
    };
    const retired=await setup('RETIRED');
    await value('SELECT catalog_retire_version($1,$2) AS result',[retired.plan.id,retired.plan.version]);
    const newer=await retired.catalogState.publish(retired.plan.id,120,'205');
    assert.notEqual(newer,retired.plan.version);
    await owner.query("UPDATE plans SET status='RETIRED' WHERE id=$1",[retired.plan.id]);
    await owner.query("UPDATE service_tiers SET status='DISABLED' WHERE id=$1",[retired.catalogState.tier]);
    const oldReceipt=await finish(retired.payment.paymentId);
    assert.equal(oldReceipt.outcome,'FULFILLED');
    assert.equal(await value('SELECT plan_version_id AS result FROM entitlements WHERE id=$1',[oldReceipt.entitlementId]),retired.plan.version);

    const cases=[
      ['PRODUCT','COMPATIBILITY_LOST',fixture=>owner.query("UPDATE products SET status='DISABLED' WHERE id=$1",[fixture.catalogState.product])],
      ['MODEL','COMPATIBILITY_LOST',fixture=>owner.query("UPDATE product_models SET status='DISABLED' WHERE id=$1",[fixture.catalogState.model])],
      ['PROFILE','COMPATIBILITY_LOST',fixture=>declare(fixture.s.id,fixture.catalogState),'SELECT public.source_submit_profile%'],
      ['CREDENTIAL','COMPATIBILITY_LOST',item=>{
        const change=credentials.encrypt('synthetic-rotated-'+randomUUID(),item.s.id);
        return owner.query('UPDATE sources SET credential=$2,nonce=$3,auth_tag=$4,key_version=$5,fingerprint=$6 WHERE id=$1',
          [item.s.id,change.credential,change.nonce,change.auth_tag,change.key_version,change.fingerprint]);
      }],
      ['VALIDITY','COMPATIBILITY_LOST',fixture=>owner.query("UPDATE sources SET expires_at=clock_timestamp()+interval '30 seconds' WHERE id=$1",[fixture.s.id])],
      ['DISPUTE','ALLOWANCE_DISPUTED',fixture=>bind(fixture.s.id,'d-conflicting-scope'),'SELECT public.source_associate_identity%'],
      ['ENDPOINT','COMPATIBILITY_LOST',async()=>{}],
    ];
    for(const [code,reason,change,pattern] of cases) {
      const item=await setup(code);
      let result;
      if(pattern) {
        [,result]=await race([[pattern,()=>change(item)],
          ['SELECT public.commerce_fulfill_fixture%',()=>finish(item.payment.paymentId)]]);
      } else {
        await change(item);
        result=code==='ENDPOINT'
          ? await value(fulfillPayment,[item.payment.paymentId,randomUUID(),digest,[]],fixture)
          : await finish(item.payment.paymentId);
      }
      assert.equal(result.outcome,'REVIEW');
      assert.equal(result.reason,reason);
      const payment=await http('GET','/admin/payments/'+item.payment.paymentId);
      assert.equal(payment.reason,reason);
      assert.equal(payment.nextRetryAt,null);
      assert.equal((await readOrder(item.order.orderId)).claimState,'QUARANTINED');
    }
    const required=await setup('CAPABILITY',['agent.tools']);
    await review(required.s.id,await declare(required.s.id,required.catalogState));
    const preview=await value('SELECT public.source_compatibility($1,$2,$3) AS result',
      [required.s.id,required.plan.version,endpoints]);
    assert.deepEqual(preview.capabilityReasons,['REQUIRED_CAPABILITY_MISSING']);
    assert.equal((await finish(required.payment.paymentId)).reason,'COMPATIBILITY_LOST');

    const disabled=await setup('SOURCE');
    const [sourceId,exception]=await race([
      ['SELECT public.source_disable%',()=>value('SELECT public.source_disable($1) AS result',[disabled.s.id],admin)],
      ['SELECT public.commerce_fulfill_fixture%',()=>finish(disabled.payment.paymentId)],
    ]);
    assert.equal(sourceId,disabled.s.id);
    assert.equal(exception.reason,'SOURCE_DISABLED');
    const disabledCustomer=await setup('CUSTOMER');
    const lock=await owner.connect();
    let pending;
    try {
      await lock.query('BEGIN');
      await lock.query('UPDATE clients SET active=false WHERE id=$1',[disabledCustomer.order.customerId]);
      pending=finish(disabledCustomer.payment.paymentId);
      pending.catch(()=>{});
      await waitBlocked('SELECT public.commerce_fulfill_fixture%',lock.processID,'transactionid');
      await lock.query('COMMIT');
      assert.equal((await pending).reason,'CUSTOMER_DISABLED');
    } finally {
      await lock.query('ROLLBACK');lock.release();
      if(pending) await Promise.allSettled([pending]);
    }

    const receiver={customerId:retired.order.customerId,receive:async()=>assert.fail('Revoked package disclosed a key')};
    const entitlementLock=await admin.connect();
    let competingReissue;
    try {
      await entitlementLock.query('BEGIN');
      await entitlementLock.query("SELECT public.catalog_revoke($1,$2,'Fixture race',$3)",
        [retired.order.customerId,oldReceipt.entitlementId,actor]);
      competingReissue=fulfillment.reissue(receiver,oldReceipt.entitlementId,1,randomUUID());
      competingReissue.catch(()=>{});
      await waitBlocked('SELECT public.commerce_reissue_key_fixture%',entitlementLock.processID,'transactionid');
      await entitlementLock.query('COMMIT');
      await assert.rejects(competingReissue,{code:'23514'});
    } finally {
      await entitlementLock.query('ROLLBACK');entitlementLock.release();
      if(competingReissue) await Promise.allSettled([competingReissue]);
    }
    assert.equal(await fulfillment.recover(10),0);
    trace({evidence:'paid-compatibility',retiredRightsPreserved:true,exceptions:[...cases.map(c=>c[0]),'CAPABILITY'],
      sourceDisableWon:true,customerDisableWon:true,revocationWon:true});
  });

    async function historicalAttempt(order,key,ageSeconds) {
      // New synthetic history with actual FK and deadline arithmetic. Existing snapshots stay immutable.
      const aged=(await owner.query(`WITH template AS (SELECT * FROM commerce_orders WHERE id=$1),
        timing AS (SELECT clock_timestamp()-make_interval(secs=>$3) AS created)
        INSERT INTO commerce_orders(customer_id,operation_key,plan_id,plan_version_id,product_id,tier_id,duration_seconds,
          price_amount,currency,policy_revision,hold_seconds,safety_margin_seconds,source_id,allowance_id,profile_id,
          credential_revision_id,created_at,payment_deadline,synthetic,exposure,attempt_id)
        SELECT customer_id,$2,plan_id,plan_version_id,product_id,tier_id,duration_seconds,price_amount,currency,
          policy_revision,hold_seconds,safety_margin_seconds,source_id,allowance_id,profile_id,credential_revision_id,
          timing.created,timing.created+make_interval(secs=>hold_seconds),true,'POSSIBLE',gen_random_uuid()
        FROM template CROSS JOIN timing RETURNING id,claim_generation,attempt_id,created_at::text`,[order.orderId,key,ageSeconds])).rows[0];
      await owner.query(`INSERT INTO commerce_order_events(order_id,claim_generation,event,reason,occurred_at)
        SELECT id,claim_generation,d.event,d.reason,created_at FROM commerce_orders CROSS JOIN
          (VALUES ('RESERVED','SYNTHETIC_CHECKOUT'),('EXPOSURE_AUTHORIZED','SYNTHETIC_EXPOSURE')) d(event,reason)
        WHERE id=$1`,[aged.id]);
      return {customerId:order.customerId,orderId:aged.id,claimGeneration:aged.claim_generation,attemptId:aged.attempt_id,
        provider:'synthetic',merchantRealm:'local',transactionId:randomUUID(),eventId:randomUUID(),
        amount:order.priceAmount,currency:order.currency,succeededAt:aged.created_at,payloadDigest:digest};
    }
  await t.test('Task D only fulfills committed facts and never restarts elapsed purchased validity',async()=>{
    const testCat=await catalog('D_VALIDITY_TIME',[120]),[plan]=testCat.plans;
    await source(testCat,'d-validity-old');
    const original=await reserve(plan,'d-validity-snapshot');
    assert.equal((await cancel(original)).status,'CANCELLED');
    const oldEvidence=await historicalAttempt(original,'d-validity-aged',121);
    const session=await fixture.connect();
    try {
      await session.query('BEGIN');
      const uncommitted=await verify(oldEvidence,session);
      await assert.rejects(finish(uncommitted.paymentId,session),{code:'23514'});
    } finally {await session.query('ROLLBACK');session.release();}
    const accepted=await fulfillment.accept(oldEvidence);
    assert.equal(accepted.payment.automaticFulfillment,true);
    assert.equal(accepted.fulfillment.reason,'SUBSCRIPTION_INTERVAL_ELAPSED');
    assert.equal((await readOrder(oldEvidence.orderId)).claimState,'QUARANTINED');

    await source(testCat,'d-validity-active-expiry');
    const forExpiry=await reserve(plan,'d-validity-expiry-template');
    await cancel(forExpiry);
    const atExpiry=await historicalAttempt(forExpiry,'d-validity-expiry',115);
    const live=(await fulfillment.accept(atExpiry)).fulfillment;
    assert.equal(live.outcome,'FULFILLED');
    assert.equal((await fixtureCandidates(customer,live.keyId,'d_validity_time-model')).rowCount,1);
    const stockDuring=(await stock(plan)).stockQuantity;
    await owner.query('SELECT pg_sleep(greatest(0,extract(epoch FROM expires_at-clock_timestamp()))) FROM entitlements WHERE id=$1',
      [live.entitlementId]);
    assert.equal((await fixtureCandidates(customer,live.keyId,'d_validity_time-model')).rowCount,0);
    assert.equal((await stock(plan)).stockQuantity,stockDuring);
    assert.equal((await readOrder(atExpiry.orderId)).claimState,'ALLOCATED');

    await source(testCat,'d-validity-lock-wait');
    const waitTemplate=await reserve(plan,'d-validity-wait-template');
    await cancel(waitTemplate);
    const forWait=await historicalAttempt(waitTemplate,'d-validity-wait',114);
    const beforeWait=await verify(forWait);
    const customerLock=await owner.connect();
    let waiting;
    try {
      await customerLock.query('BEGIN');
      await customerLock.query('SELECT id FROM clients WHERE id=$1 FOR UPDATE',[customer]);
      waiting=finish(beforeWait.paymentId);
      waiting.catch(()=>{});
      await waitBlocked('SELECT public.commerce_fulfill_fixture%',customerLock.processID,'transactionid');
      await customerLock.query(`SELECT pg_sleep(greatest(0,extract(epoch FROM succeeded_at+interval '120 seconds'-clock_timestamp())))
        FROM commerce_payment_facts WHERE id=$1`,[beforeWait.paymentId]);
      await customerLock.query('COMMIT');
      assert.equal((await waiting).reason,'SUBSCRIPTION_INTERVAL_ELAPSED');
    } finally {
      await customerLock.query('ROLLBACK');customerLock.release();
      if(waiting) await Promise.allSettled([waiting]);
    }

    await value('SELECT catalog_retire_version($1,$2) AS result',[plan.id,plan.version]);
    const freePlan={...plan,version:await testCat.publish(plan.id,120,'0')};
    await source(testCat,'d-no-free',{plans:[freePlan]});
    const free=await reserve(freePlan,'d-no-free');
    const noFree=await fulfillment.accept(await authorize(free));
    assert.equal(noFree.payment.exception,'FREE_PURCHASE_UNAVAILABLE');
    assert.equal(noFree.fulfillment,null);
    assert.equal(await fulfillment.recover(10),0);
  });
  await t.test('F01 finalization boundaries and historical replay',async()=>{
    const suite=await catalog('FP_TIME',[120]),[plan]=suite.plans;
    const prepare=async label=>{
      await source(suite,label);
      const o=await reserve(plan,label);
      await cancel(o);
      return historicalAttempt(o,label+'-aged',115);
    };
    const untilExpiry=(p,db=owner)=>db.query(`SELECT pg_sleep(greatest(0,extract(epoch FROM succeeded_at+
      interval '120 seconds'-clock_timestamp()))) FROM commerce_payment_facts WHERE id=$1`,[p]);
    await hold(600);
    for(const mode of ['write','commit','history']){
      const e=await prepare('fp-'+mode);
      const p=await verify(e);
      const before=await readOrder(e.orderId);
      const tables=['entitlements','api_keys','source_assignments','commerce_fulfillments','commerce_delivery_keys',
        'commerce_payment_facts','commerce_payment_events','commerce_order_events'];
      const initial=await snapshot(tables);
      const stockBefore=(await stock(plan)).stockQuantity;
      let result;
      if(mode==='write'){
        const gate=await owner.connect();
        let pending;
        let disclosures=0;
        await owner.query(`CREATE FUNCTION fp_pause_key() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN PERFORM pg_advisory_xact_lock(725190149); RETURN NEW; END $$;
          CREATE TRIGGER fp_pause_key BEFORE INSERT ON api_keys FOR EACH ROW EXECUTE FUNCTION fp_pause_key()`);
        try {
          await gate.query('BEGIN');
          await gate.query('SELECT pg_advisory_xact_lock(725190149)');
          pending=fulfillment.accept(e,{customerId:customer,receive:async()=>{disclosures++;return false;}});
          pending.catch(()=>{});
          await waitBlocked('SELECT public.commerce_fulfill_fixture%',gate.processID);
          assert.equal(await value(`SELECT clock_timestamp()<succeeded_at+interval '120 seconds' AS result
            FROM commerce_payment_facts WHERE id=$1`,[p.paymentId]),true);
          await untilExpiry(p.paymentId);
          await gate.query('COMMIT');
          result=(await pending).fulfillment;
          assert.equal(disclosures,0);
        } finally {
          await gate.query('ROLLBACK');gate.release();
          if(pending) await Promise.allSettled([pending]);
          await owner.query('DROP TRIGGER fp_pause_key ON api_keys; DROP FUNCTION fp_pause_key()');
        }
      }else if(mode==='commit'){
        const tx=await fixture.connect();
        try {
          await tx.query('BEGIN');
          await tx.query('SET CONSTRAINTS public.commerce_fulfillment_deadline IMMEDIATE');
          result=await finish(p.paymentId,tx);
          assert.equal(result.outcome,'FULFILLED');
          await untilExpiry(p.paymentId);
          await assert.rejects(tx.query('COMMIT'),{code:'P0020'});
        } finally {await tx.query('ROLLBACK');tx.release();}
      }else{
        result=await finish(p.paymentId);
        await untilExpiry(p.paymentId);
        const replay=await finish(p.paymentId);
        assert.equal(replay.keyId,result.keyId);
        assert.equal(replay.allocationId,result.allocationId);
        assert.equal(replay.created,false);
        assert.equal((await fixtureCandidates(customer,replay.keyId,'fp_time-model')).rowCount,0);
      }
      const state=await readOrder(e.orderId);
      const historical=mode==='history';
      assert.equal(state.claimState,historical?'ALLOCATED':'QUARANTINED');
      assert.equal(state.claimGeneration,before.claimGeneration);
      if(!historical){
        assert.deepEqual(await snapshot(tables),initial);
        if(mode==='commit'){
          assert.equal(await fulfillment.recover(1),0);
          assert.equal((await http('GET','/admin/payments/'+p.paymentId)).reason,'SUBSCRIPTION_INTERVAL_ELAPSED');
        }
        if(mode==='write'){
          assert.equal(result.reason,'SUBSCRIPTION_INTERVAL_ELAPSED');
          assert.equal((await http('GET','/admin/payments/'+p.paymentId)).reason,result.reason);
          assert.equal(await fulfillment.recover(1),0);
        }
      }
      assert.equal((await stock(plan)).stockQuantity,stockBefore);
      const timing=(await owner.query(`SELECT p.succeeded_at::text,
        (p.succeeded_at+interval '120 seconds')::text AS expiry,f.fulfilled_at::text,
        ent.activated_at::text,clock_timestamp()::text AS observed
        FROM commerce_payment_facts p LEFT JOIN commerce_fulfillments f ON f.payment_id=p.id
        LEFT JOIN entitlements ent ON ent.id=f.entitlement_id WHERE p.id=$1`,[p.paymentId])).rows[0];
      trace({evidence:'finalization',mode,status:state.status,claim:state.claimState,timing,stock:stockBefore});
    }
  });

  await t.test('F02 rejected current profile excludes only its allocated candidate',async()=>{
    const suite=await catalog('FP_VERDICT',[300]),[plan]=suite.plans;
    const entries=[];
    for(const reason of ['INSUFFICIENT_EVIDENCE','INCORRECT_DECLARATION','CONFLICT','CONTROL']){
      await source(suite,'fp-'+reason);
      const o=await reserve(plan,'fp-'+reason);
      const paid=await fulfillment.accept(await authorize(o));
      assert.equal(paid.fulfillment.outcome,'FULFILLED');
      const profile=await value('SELECT current_profile_id AS result FROM source_readiness WHERE source_id=$1',[o.sourceId]);
      entries.push({reason,o,profile,f:paid.fulfillment});
    }
    const universal=await issuer.create(owner,customer);
    for(const {reason,o,profile,f} of entries.slice(0,3)){
      const list=key=>fixtureCandidates(customer,key,'fp_verdict-model');
      assert.equal((await list(f.keyId)).rowCount,1);
      await admin.query('UPDATE api_keys SET preferred_entitlement_id=$1 WHERE id=$2',[f.entitlementId,universal.id]);
      const ordered=(await list(universal.id)).rows.map(r=>r.entitlement_id);
      assert.equal(ordered[0],f.entitlementId);
      const stockBefore=(await stock(plan)).stockQuantity;
      const initial=await snapshot(['commerce_orders','commerce_fulfillments','commerce_payment_facts','entitlements','api_keys','source_assignments']);
      await admin.query("SELECT public.source_review_profile($1,$2,'REJECTED',$3,$4)",[o.sourceId,profile,reason,actor]);
      const count=(await list(f.keyId)).rowCount;
      const expected=0;
      assert.equal(count,expected);
      const candidates=(await list(universal.id)).rows.map(r=>r.entitlement_id);
      assert.deepEqual(candidates,ordered.filter(id=>id!==f.entitlementId));
      assert.ok(candidates.includes(entries[3].f.entitlementId));
      await admin.query('UPDATE api_keys SET auto_switch=false WHERE id=$1',[universal.id]);
      assert.equal((await list(universal.id)).rowCount,expected);
      await admin.query('UPDATE api_keys SET auto_switch=true WHERE id=$1',[universal.id]);
      assert.deepEqual(await snapshot(Object.keys(initial)),initial);
      const state=(await owner.query(`SELECT s.status,r.current_profile_id,r.credential_revision_id,u.review_required,
        (SELECT array_agg(verdict ORDER BY verdict) FROM source_profile_reviews WHERE profile_id=$2) verdicts
        FROM sources s JOIN source_readiness r ON r.source_id=s.id
        JOIN source_allowance_units u ON u.id=$3 WHERE s.id=$1`,[o.sourceId,profile,o.allowanceId])).rows[0];
      assert.equal(state.status,'ACTIVE');
      assert.equal(state.current_profile_id,profile);
      assert.equal(state.review_required,reason==='CONFLICT');
      assert.equal((await stock(plan)).stockQuantity,stockBefore);
      trace({evidence:'verdict',reason,before:1,after:count,stock:stockBefore,order:o.orderId,allocation:f.allocationId,
        entitlement:f.entitlementId,source:o.sourceId,allowance:o.allowanceId,state,candidates});
    }
    assert.equal(posts,0);
  });
  const {FixtureExecution}=await import('../dist/gateway/fixture-execution.js');
  const {ProviderService}=await import('../dist/provider/provider.module.js');
  const {UpstreamPolicy}=await import('../dist/sources/upstream-policy.js');
  const {EventEmitter}=require('node:events');
  const admissionSql='SELECT public.subscription_admit_fixture($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS result';
  const dispatchSql='SELECT * FROM public.subscription_dispatch_fixture($1,$2,$3,$4,$5)';
  const policy=new UpstreamPolicy();
  const provider=new ProviderService(credentials,policy);
  const recordings=[];
  const monitor={record:async outcome=>recordings.push(outcome)};
  const execution=new FixtureExecution(fixture,provider,policy,monitor,10000,1048576);
  await owner.query(`GRANT EXECUTE ON FUNCTION
    public.subscription_admit_fixture(uuid,uuid,uuid,uuid,uuid,text,text,boolean,integer,text[],boolean),
    public.subscription_dispatch_fixture(uuid,uuid,uuid,text,text[]) TO commerce_fixture`);
  class ExecutionSink extends EventEmitter {
    headers={}; frames=[]; destroyed=false; writableEnded=false; headersSent=false;
    setHeader(name,value){this.headers[name]=value;}
    status(code){this.code=code;return this;}
    set(headers){Object.assign(this.headers,headers);return this;}
    flushHeaders(){this.headersSent=true;}
    write(frame){this.frames.push(frame);return true;}
    json(body){this.body=body;this.end();}
    end(){this.writableEnded=true;}
    destroy(){this.destroyed=true;this.emit('close');}
  }
  const bound=(ref)=>owner.query('SELECT * FROM subscription_executions WHERE request_id=$1',[ref.requestId]).then(r=>r.rows[0]);

  await t.test('Task E three purchased packages use their dedicated allowances through real transport',async()=>{
    const testCat=await catalog('E_ADMISSION',[300]),[plan]=testCat.plans;
    for(let i=0;i<5;i++) await source(testCat,'execution-unit-'+i);
    const packages=[];
    for(let i=0;i<3;i++){
      const o=await reserve(plan,'e-purchase-'+i);
      let raw;
      const paid=await fulfillment.accept(await authorize(o),{customerId:customer,receive:async(_meta,key)=>{raw=key;return true;}});
      const identity=await new ApiKeysRepository({pool:gateway},new ConfigService(process.env)).authenticate(raw);
      assert.equal(identity.apiKeyId,paid.fulfillment.keyId);
      packages.push({o,identity,f:paid.fulfillment});
    }
    assert.equal((await stock(plan)).stockQuantity,2);
    const received=[];
    mockExecution=async(req,res)=>{
      let bytes='';
      for await(const chunk of req) bytes+=chunk;
      const request=JSON.parse(bytes);
      const matched=packages.find(p=>req.headers.authorization==='Bearer synthetic-commerce-'+p.o.sourceId);
      received.push({model:request.model,bodyMatches:request.input==='fixture',sourceId:matched?.o.sourceId});
      const response={object:'response',id:'resp_synthetic',status:'completed',model:'commerce-upstream',output:[],
        usage:{input_tokens:2,output_tokens:3,total_tokens:5}};
      if(request.stream===true){
        res.writeHead(200,{'content-type':'text/event-stream'});
        res.write('data: '+JSON.stringify({type:'response.output_text.delta',delta:'Fixture output'})+'\n\n');
        res.end('data: '+JSON.stringify({type:'response.completed',response})+'\n\n');
      }else res.end(JSON.stringify(response));
    };
    try {
      const before=await snapshot(historicalMoney.filter(table=>table!=='api_requests'));
      const refs=[];
      for(const [index,item] of packages.entries()){
        const body={model:'e_admission-model',input:'fixture',stream:index===1};
        const ref=await execution.admit(item.identity,body);
        assert.ok(ref);
        refs.push(ref);
        body.input='changed after admission';
        const sink=new ExecutionSink();
        const observed=await execution.forward(ref,sink);
        assert.equal(observed.outcome.status,'completed');
        assert.equal(observed.outcome.usage.totalTokens,'5');
        assert.equal((await bound(ref)).allocation_id,item.f.allocationId);
        assert.equal((await bound(ref)).source_id,item.o.sourceId);
        assert.equal(received.at(-1).sourceId,item.o.sourceId);
        assert.equal(received.at(-1).model,'commerce-upstream');
        assert.equal(received.at(-1).bodyMatches,true);
        assert.equal(index===1?sink.frames.length===2:sink.body.model==='e_admission-model',true);
        await assert.rejects(execution.forward(ref,new ExecutionSink()),/ownership unavailable/);
      }
      assert.equal(received.length,3);
      assert.equal(recordings.length,3);
      assert.deepEqual(await snapshot(Object.keys(before)),before);
      assert.equal((await stock(plan)).stockQuantity,2);
      const list=await http('GET','/admin/executions?limit=3');
      assert.equal(list.data.length,3);
      assert.ok(list.data.every(row=>row.intent_committed && row.synthetic));
      assertRedacted(list,token,consumer);
      assert.ok(!/fixture/.test(JSON.stringify(list)),'execution list exposes fixture-only data');
      const state=(await owner.query(`SELECT status,billing_status,completed_at,total_tokens FROM api_requests WHERE id=ANY($1)`,
        [refs.map(r=>r.requestId)])).rows;
      assert.ok(state.every(row=>row.status==='started'&&row.billing_status==='SUBSCRIPTION_NOT_APPLICABLE'&&
        row.completed_at===null&&row.total_tokens===null));
      const usage=await gateway.query(`SELECT billing_status FROM api_requests WHERE client_id=$1 AND billing_status='SUBSCRIPTION_NOT_APPLICABLE'`,[customer]);
      assert.equal(usage.rowCount,3);
      trace({evidence:'execution-business',dedicated:received.map(x=>x.sourceId),posts:received.length,stock:2,
        financeUnchanged:true,nonfinancial:true,jsonAndSse:true});
    } finally {mockExecution=null;}
  });

  await t.test('Task E dispatch is fenced by scope, database changes, deadline and uncertain COMMIT',async()=>{
    const testCat=await catalog('E_DISPATCH',[300]),[plan]=testCat.plans;
    const accounts=[];
    for(let i=0;i<2;i++){
      await source(testCat,'dispatch-unit-'+i);
      const o=await reserve(plan,'e-dispatch-'+i);
      accounts.push({o,f:(await fulfillment.accept(await authorize(o))).fulfillment});
    }
    const universal=await issuer.create(owner,customer);
    const identity={clientId:customer,apiKeyId:universal.id};
    const request={model:'e_dispatch-model',input:'synthetic fixture'};
    const originalPosts=posts;
    await admin.query('UPDATE api_keys SET preferred_entitlement_id=$1 WHERE id=$2',[accounts[0].f.entitlementId,universal.id]);
    const target=await execution.admit(identity,request);
    assert.equal((await bound(target)).allocation_id,accounts[0].f.allocationId);
    const profile=await value('SELECT current_profile_id AS result FROM source_readiness WHERE source_id=$1',[accounts[0].o.sourceId]);
    await admin.query("SELECT public.source_review_profile($1,$2,'REJECTED','INCORRECT_DECLARATION',$3)",
      [accounts[0].o.sourceId,profile,actor]);
    await assert.rejects(execution.forward(target,new ExecutionSink()),/Dispatch unavailable/);
    assert.equal((await bound(target)).dispatch_id,null);
    await admin.query('UPDATE api_keys SET auto_switch=false WHERE id=$1',[universal.id]);
    assert.equal(await execution.admit(identity,request),null);
    assert.equal(await execution.admit({clientId:otherCustomer,apiKeyId:universal.id},request),null);
    await admin.query('UPDATE api_keys SET auto_switch=true WHERE id=$1',[universal.id]);
    const next=await execution.admit(identity,request);
    const row=await bound(next);
    assert.equal(row.allocation_id,accounts[1].f.allocationId);
    assert.equal((await fixture.query(dispatchSql,[next.requestId,next.executionId,randomUUID(),row.body_digest,endpoints])).rowCount,0);
    assert.equal((await fixture.query(dispatchSql,[next.requestId,next.executionId,row.process_id,'0'.repeat(64),endpoints])).rowCount,0);
    const params=[next.requestId,next.executionId,row.process_id,row.body_digest,endpoints];
    const outcomes=await race([
      ['SELECT * FROM public.subscription_dispatch_fixture%',()=>fixture.query(dispatchSql,params)],
      ['SELECT * FROM public.subscription_dispatch_fixture%',()=>fixture.query(dispatchSql,params)],
    ]);
    assert.deepEqual(outcomes.map(result=>result.rowCount),[1,0]);
    await assert.rejects(execution.forward(next,new ExecutionSink()),/Dispatch unavailable/);

    const short=new FixtureExecution(fixture,provider,policy,monitor,20,1048576);
    const expired=await short.admit(identity,request);
    await owner.query('SELECT pg_sleep(0.04)');
    await assert.rejects(short.forward(expired,new ExecutionSink()),/Dispatch unavailable/);

    const discard=[];
    const ambiguousPool={connect:async()=>{
      const db=await fixture.connect();let dispatched=false;
      return {query:async(sql,args)=>{
        const result=await db.query(sql,args);
        if(sql===dispatchSql) dispatched=true;
        if(dispatched&&sql==='COMMIT') throw new Error('Synthetic acknowledgement loss');
        return result;
      },release:destroy=>{discard.push(destroy);db.release(destroy);}};
    }};
    const uncertain=new FixtureExecution(ambiguousPool,provider,policy,monitor,10000,1048576);
    const ref=await uncertain.admit(identity,request);
    await assert.rejects(uncertain.forward(ref,new ExecutionSink()),/outcome unconfirmed/);
    assert.ok((await bound(ref)).dispatch_id);
    assert.equal(discard.at(-1),true);
    await assert.rejects(uncertain.forward(ref,new ExecutionSink()),/ownership unavailable/);


    const count=()=>value('SELECT count(*)::integer AS result FROM api_requests');
    for(const table of ['api_requests','subscription_executions']){
      const restore=await denyInsert(table);
      const before=await count();
      try {
        await assert.rejects(execution.admit(identity,request),/database operation failed/);
        assert.equal(await count(),before);
      } finally {await restore();}
    }
    const admissionsLost={connect:async()=>{
      const db=await fixture.connect();
      let admitting=false;
      return {query:async(sql,args)=>{
        const result=await db.query(sql,args);
        if(sql.includes('subscription_admit_fixture')&&!args.at(-1)) admitting=true;
        if(admitting&&sql==='COMMIT') throw new Error('Synthetic admission acknowledgement loss');
        return result;
      },release:destroy=>db.release(destroy)};
    }};
    const recovered=new FixtureExecution(admissionsLost,provider,policy,monitor,10000,1048576);
    const before=await count();
    const recoveredRef=await recovered.admit(identity,request);
    const persisted=await bound(recoveredRef);
    assert.equal(await count(),before+1);
    const replayArgs=[persisted.request_id,persisted.execution_id,persisted.process_id,customer,universal.id,
      request.model,persisted.body_digest,false,10000,endpoints,false];
    assert.equal((await value(admissionSql,replayArgs,fixture)).executionId,persisted.execution_id);
    const conflict=[...replayArgs];
    conflict[6]='0'.repeat(64);
    await assert.rejects(fixture.query(admissionSql,conflict),{code:'23505'});
    assert.equal(await count(),before+1);

    const uncommitted=fixture.connect();
    const tx=await uncommitted;
    const pendingIds=[randomUUID(),randomUUID(),randomUUID()];
    try{
      await tx.query('BEGIN');
      const pending=await value(admissionSql,[...pendingIds,...replayArgs.slice(3)],tx);
      assert.ok(pending);
      assert.equal((await tx.query(dispatchSql,[...pendingIds,persisted.body_digest,endpoints])).rowCount,0);
    }finally{await tx.query('ROLLBACK');tx.release();}
    assert.equal(await count(),before+1);

    const shortWait=new FixtureExecution(fixture,provider,policy,monitor,500,1048576);
    const waited=await shortWait.admit(identity,request);
    const keyLock=await owner.connect();
    let pendingDispatch;
    try{
      await keyLock.query('BEGIN');
      await keyLock.query('SELECT id FROM api_keys WHERE id=$1 FOR UPDATE',[universal.id]);
      pendingDispatch=shortWait.forward(waited,new ExecutionSink());
      pendingDispatch.catch(()=>{});
      await waitBlocked('SELECT * FROM public.subscription_dispatch_fixture%',keyLock.processID,'transactionid');
      await keyLock.query("SELECT pg_sleep(greatest(0,extract(epoch FROM deadline-clock_timestamp()))) FROM subscription_executions WHERE request_id=$1",
        [waited.requestId]);
      await keyLock.query('COMMIT');
      await assert.rejects(pendingDispatch,/Dispatch unavailable/);
    }finally{await keyLock.query('ROLLBACK');keyLock.release();if(pendingDispatch)await Promise.allSettled([pendingDispatch]);}
    assert.equal((await bound(waited)).dispatch_id,null);

    const revoked=await execution.admit(identity,request);
    await admin.query("SELECT public.catalog_revoke($1,$2,'Fixture revocation',$3)",[customer,accounts[1].f.entitlementId,actor]);
    await assert.rejects(execution.forward(revoked,new ExecutionSink()),/Dispatch unavailable/);
    assert.equal(await execution.admit(identity,request),null);

    for(const role of [admin,gateway,publicRole]){
      await assert.rejects(role.query(dispatchSql,params),{code:'42501'});
      await assert.rejects(role.query(admissionSql,Array(11).fill(null)),{code:'42501'});
      await assert.rejects(role.query('SELECT * FROM subscription_executions'),{code:'42501'});
    }
    await http('GET','/admin/executions',undefined,401,null);
    await http('GET','/admin/executions?limit=101',undefined,400);
    await http('GET','/v1/models',undefined,503,consumer);
    await http('POST','/v1/responses',{model:'e_dispatch-model',input:'fixture'},503,consumer);
    assert.equal(posts,originalPosts);
    trace({evidence:'execution-fences',refusedAfterReview:true,universalFallback:true,claims:outcomes.map(r=>r.rowCount),
      lostCommitConsumed:true,posts:posts-originalPosts});
  });

  await t.test('Task E admission and dispatch reject current operational and identity changes',async()=>{
    const testCat=await catalog('E_CONTAINMENT',[300]),[plan]=testCat.plans;
    const who=await addCustomer();
    await source(testCat,'e-containment');
    const order=await reserve(plan,'e-containment',who);
    const paid=await fulfillment.accept(await authorize(order));
    const id={clientId:who,apiKeyId:paid.fulfillment.keyId};
    const request={model:'e_containment-model',input:'synthetic'};
    assert.equal(await execution.admit(id,{...request,model:'model-outside-rights'}),null);
    const updatedBy=[
      ['products',testCat.product],['product_models',testCat.model]
    ];
    const originalPosts=posts;
    for(const [table,key] of updatedBy){
      const ref=await execution.admit(id,request);
      await owner.query('UPDATE '+table+" SET status='DISABLED' WHERE id=$1",[key]);
      try{
        await assert.rejects(execution.forward(ref,new ExecutionSink()),/Dispatch unavailable/);
        assert.equal(await execution.admit(id,request),null);
      }finally{await owner.query('UPDATE '+table+" SET status='ACTIVE' WHERE id=$1",[key]);}
    }
    const realEndpointList=policy.approvedBaseUrls();
    const emptyPolicy={approvedBaseUrls:()=>[]};
    const wrongEndpoint=new FixtureExecution(fixture,provider,emptyPolicy,monitor,10000,1048576);
    assert.equal(await wrongEndpoint.admit(id,request),null);
    assert.deepEqual(realEndpointList,endpoints);
    const beforeDisable=await execution.admit(id,request);
    const customerLock=await owner.connect();
    let waiting;
    try{
      await customerLock.query('BEGIN');
      await customerLock.query('UPDATE clients SET active=false WHERE id=$1',[who]);
      waiting=execution.admit(id,request);
      waiting.catch(()=>{});
      await waitBlocked('SELECT public.subscription_admit_fixture%',customerLock.processID,'transactionid');
      await customerLock.query('COMMIT');
      assert.equal(await waiting,null);
      await assert.rejects(execution.forward(beforeDisable,new ExecutionSink()),/Dispatch unavailable/);
    }finally{
      await customerLock.query('ROLLBACK');
      customerLock.release();
      if(waiting) await Promise.allSettled([waiting]);
      await owner.query('UPDATE clients SET active=true WHERE id=$1',[who]);
    }
    const [disabled,denied]=await race([
      ['SELECT public.source_disable%',()=>admin.query('SELECT public.source_disable($1)',[order.sourceId])],
      ['SELECT public.subscription_admit_fixture%',()=>execution.admit(id,request)],
    ]);
    assert.equal(disabled.rowCount,1);
    assert.equal(denied,null);
    assert.equal(posts,originalPosts);
    trace({evidence:'execution-containment',customerDisableWon:true,sourceDisableWon:true,
      modelAndProductDenied:true,endpointDenied:true,posts:posts-originalPosts});
  });

  await t.test('F01 admission sees committed activation and ranks candidates after the commerce lock',async()=>{
    const testCat=await catalog('FP_ADMIT',[120,300]),[short,long]=testCat.plans;
    for(const existing of [false,true]){
      const who=await addCustomer();
      const key=await issuer.create(owner,who);
      await source(testCat,'fp-new-'+existing);
      let previous;
      if(existing){
        await source(testCat,'fp-existing');
        const first=await reserve(long,'fp-existing',who);
        previous=(await fulfillment.accept(await authorize(first))).fulfillment;
        assert.equal(previous.outcome,'FULFILLED');
      }
      const o=await reserve(short,'fp-new-'+existing,who);
      const pay=await verify(await authorize(o));
      const stockBefore=(await stock(short)).stockQuantity;
      const req=randomUUID(),args=[req,randomUUID(),randomUUID(),who,key.id,'fp_admit-model',
        digest,false,10000,endpoints,false];
      const tx=await fixture.connect();
      let pending;
      try{
        await tx.query('BEGIN');
        await tx.query('SELECT pg_advisory_xact_lock(725190133)');
        assert.equal((await fixtureCandidates(who,key.id,'fp_admit-model')).rowCount,existing?1:0);
        pending=value(admissionSql,args,fixture);
        pending.catch(()=>{});
        const pid=await waitBlocked('SELECT public.subscription_admit_fixture%',tx.processID);
        const start=await value('SELECT query_start::text AS result FROM pg_stat_activity WHERE pid=$1',[pid]);
        const created=await finish(pay.paymentId,tx);
        assert.equal(created.outcome,'FULFILLED');
        assert.equal((await fixtureCandidates(who,key.id,'fp_admit-model')).rowCount,existing?1:0);
        const locked=await value('SELECT clock_timestamp()::text AS result',[],tx);
        const activation=created.fulfilledAt;
        assert.equal(await value('SELECT $1::timestamptz<$2::timestamptz AS result',[start,activation]),true);
        await tx.query('COMMIT');
        const result=await pending;
        const current=(await fixtureCandidates(who,key.id,'fp_admit-model')).rows.map(row=>row.entitlement_id);
        assert.equal(current[0],created.entitlementId);
        const persisted=(await owner.query('SELECT allocation_id,admitted_at::text FROM subscription_executions WHERE request_id=$1',[req])).rows[0];
        const wanted=created.allocationId;
        assert.equal(result?.requestId,wanted?req:undefined);
        assert.equal(persisted?.allocation_id,wanted);
        if(persisted) assert.equal(await value('SELECT $1::timestamptz>=$2::timestamptz AS result',[persisted.admitted_at,locked]),true);
        const requestCount=await value('SELECT count(*)::integer AS result FROM api_requests WHERE id=$1',[req]);
        assert.equal(requestCount,wanted?1:0);
        assert.equal(await value('SELECT preferred_entitlement_id AS result FROM api_keys WHERE id=$1',[key.id]),null);
        assert.equal((await stock(short)).stockQuantity,stockBefore);
        trace({evidence:'admission-time-f01',scenario:existing?'ordering':'newly-activated',start,activation,
          beforeCommit:locked,observedAt:await value('SELECT clock_timestamp()::text AS result'),
          admittedAt:persisted?.admitted_at??null,candidateCount:current.length,selected:persisted?.allocation_id??null,
          newlyActivated:created.allocationId,previous:previous?.allocationId??null,requestCount});
      }finally{await tx.query('ROLLBACK');tx.release();if(pending)await Promise.allSettled([pending]);}
    }
  });

  await t.test('F01 admission rejects a purchased interval that expires during a lock wait',async()=>{
    const testCat=await catalog('FP_ADMIT_EXPIRY',[120]),[plan]=testCat.plans;
    const who=await addCustomer();
    await source(testCat,'fp-expiry');
    await source(testCat,'fp-expiry-fallback');
    const fallbackOrder=await reserve(plan,'fp-expiry-fallback',who);
    const fallback=(await fulfillment.accept(await authorize(fallbackOrder))).fulfillment;
    assert.equal(fallback.outcome,'FULFILLED');
    const o=await reserve(plan,'fp-expiry-template',who);
    await cancel(o);
    const aged=await historicalAttempt(o,'fp-expiry-aged',115);
    const pay=await verify(aged);
    const paid=await finish(pay.paymentId);
    assert.equal(paid.outcome,'FULFILLED');
    const universal=await issuer.create(owner,who);
    await admin.query('UPDATE api_keys SET preferred_entitlement_id=$1 WHERE id=$2',[paid.entitlementId,universal.id]);
    const locked=await issuer.create(owner,who);
    await admin.query('UPDATE api_keys SET preferred_entitlement_id=$1,auto_switch=false WHERE id=$2',
      [paid.entitlementId,locked.id]);
    const barrier=await owner.connect();
    const runs=[];
    try{
      await barrier.query('BEGIN');
      await barrier.query('SELECT pg_advisory_xact_lock(725190133)');
      assert.equal((await fixtureCandidates(who,paid.keyId,'fp_admit_expiry-model')).rowCount,1);
      let blocker=barrier.processID;
      for(const key of [paid.keyId,locked.id,universal.id]){
        const req=randomUUID();
        const pending=value(admissionSql,[req,randomUUID(),randomUUID(),who,key,'fp_admit_expiry-model',
          digest,false,10000,endpoints,false],fixture);
        pending.catch(()=>{});runs.push({req,pending});
        blocker=await waitBlocked('SELECT public.subscription_admit_fixture%',blocker);
      }
      const expiry=await value('SELECT expires_at::text AS result FROM entitlements WHERE id=$1',[paid.entitlementId],barrier);
      await barrier.query('SELECT pg_sleep(greatest(0,extract(epoch FROM $1::timestamptz-clock_timestamp())))',[expiry]);
      await barrier.query('COMMIT');
      assert.equal(await runs[0].pending,null);
      assert.equal(await runs[1].pending,null);
      assert.ok(await runs[2].pending);
      const selected=await value('SELECT allocation_id AS result FROM subscription_executions WHERE request_id=$1',[runs[2].req]);
      assert.equal(selected,fallback.allocationId);
      assert.equal(await value('SELECT count(*)::integer AS result FROM api_requests WHERE id=$1',[runs[0].req]),0);
      trace({evidence:'admission-time-f01',scenario:'expiry',expiry,restrictedDenied:true,lockedUniversalDenied:true,fallback:selected,
        observedAt:await value('SELECT clock_timestamp()::text AS result')});
    }finally{
      await barrier.query('ROLLBACK');barrier.release();
      await Promise.allSettled(runs.map(x=>x.pending));
    }
  });

  await owner.query(`GRANT EXECUTE ON FUNCTION
      public.subscription_record_fixture(uuid,uuid,uuid,uuid,text,text,integer,integer,text,bigint,bigint,bigint),
      public.subscription_finalize_fixture(uuid,uuid,uuid),public.subscription_models_fixture(uuid,uuid,text[]),
      public.subscription_recovery_candidates_fixture(integer),public.subscription_recover_fixture(uuid),
      public.subscription_retry_fixture(uuid) TO commerce_fixture`);

  await t.test('Task F isolated HTTP records dedicated JSON and SSE Usage and recovers metadata',async()=>{
    const {createFixtureGateway}=await import('../dist/gateway/fixture-application.js');
    const {SubscriptionRecovery}=await import('../dist/usage/subscription-recovery.js');
    const {SubscriptionMonitoring}=await import('../dist/usage/subscription-monitoring.js');
    const cat=await catalog('F_USAGE',[300]),[plan]=cat.plans;
    const secondary=await catalog('F_OTHER',[300]);
    const alternative=await catalog('F_ALT',[300]);
    const firstCustomer=await addCustomer(),secondCustomer=await addCustomer();
    const entries=[];
    for(let i=0;i<5;i++){
      const who=i===3?secondCustomer:firstCustomer;
      const selected=i===3?secondary:i===4?alternative:cat;
      await source(selected,'usage-unit-'+i);
      const order=await reserve(selected.plans[0],'f-usage-'+i,who);
      let raw;
      const {fulfillment:f}=await fulfillment.accept(await authorize(order),
        {customerId:who,receive:async(_meta,key)=>{raw=key;return true;}});
      assert.ok(raw);
      entries.push({who,order,f,raw});
    }
    const before=await snapshot([...new Set([...historicalMoney.filter(table=>table!=='api_requests'),
      'commerce_fulfillments','source_assignments','commerce_orders'])]);
    const seen=[];
    let holdResponse;
    mockExecution=async(req,res)=>{
      let bytes='';
      for await(const chunk of req) bytes+=chunk;
      const body=JSON.parse(bytes);
      seen.push(entries.find(item=>req.headers.authorization==='Bearer synthetic-commerce-'+item.order.sourceId)?.order.sourceId);
      assert.equal(body.model,'commerce-upstream');
      if(body.input==='transport-fault'){res.destroy();return;}
      if(body.input==='withhold') await holdResponse;
      const status=['failed','incomplete'].includes(body.input)?body.input:'completed';
      const result={object:'response',id:'resp_synthetic',status,model:body.model,output:[]};
      if(body.input!=='missing') result.usage=body.input==='zero'?
        {input_tokens:0,output_tokens:0,total_tokens:0}:{input_tokens:1200,output_tokens:350,total_tokens:1550};
      if(body.input==='boundary') result.usage={input_tokens:Number.MAX_SAFE_INTEGER,output_tokens:Number.MAX_SAFE_INTEGER};
      if(body.input==='invalid') result.usage.total_tokens=1551;
      if(!body.stream){res.end(JSON.stringify(result));return;}
      const terminal=()=>res.write('data: '+JSON.stringify({type:'response.completed',response:result})+'\n\n');
      res.writeHead(200,{'content-type':'text/event-stream'});
      res.write('data: '+JSON.stringify({type:'response.output_text.delta',delta:'Fixture output'})+'\n\n');
      await new Promise(resolve=>setTimeout(resolve,30));
      terminal();
      if(body.input==='conflicting'){
        result.usage={input_tokens:1,output_tokens:2,total_tokens:3};
        terminal();
      }
      if(body.input==='duplicate') terminal();
      res.end();
    };
    let expectedFailure=false,finalizationErrors=0;
    const isolatedPool=new Proxy(fixture,{get(target,property){
      if(property==='query') return async(sql,parameters)=>{
        try {return await target.query(sql,parameters);}
        catch(error){
          if(expectedFailure&&sql.includes('subscription_finalize_fixture')) finalizationErrors++;
          throw error;
        }
      };
      const value=Reflect.get(target,property);
      return typeof value==='function'?value.bind(target):value;
    }});
    const isolated=await createFixtureGateway(isolatedPool,{pollMs:60000});
    const recovery=new SubscriptionRecovery(fixture,60000,100);
    const model='f_usage-model';
    const key=entries[0].raw;
    const get=async(id)=>value('SELECT to_jsonb(u) AS result FROM subscription_execution_usage u WHERE request_id=$1',[id]);
    const until=async(predicate)=>{
      for(let i=0;i<250;i++){
        const state=await predicate();
        if(state) return state;
        await new Promise(resolve=>setTimeout(resolve,20));
      }
      assert.fail('Execution metadata did not reach the expected state');
    };
    try {
      await isolated.listen(0,'127.0.0.1');
      const instance=await isolated.getUrl();
      const request=(path,raw,body)=>fetch(instance+path,{method:body?'POST':'GET',
        headers:{...(raw?{Authorization:'Bearer '+raw}:{}),'Content-Type':'application/json'},
        body:body?JSON.stringify(body):undefined});
      const response=async(entry,input,stream=false)=>{
        const r=await request('/v1/responses',entry.raw,{model:entry.who===firstCustomer?model:'f_other-model',input,stream});
        assert.equal(r.status,200);
        const requestId=r.headers.get('x-request-id');
        assert.ok(requestId);
        if(stream){
          const reader=r.body.getReader();
          const first=await reader.read();
          assert.match(Buffer.from(first.value).toString(),/response.output_text.delta/);
          while(!(await reader.read()).done) {}
        }else assert.equal((await r.json()).model,entry.who===firstCustomer?model:'f_other-model');
        return requestId;
      };
      assert.equal((await request('/v1/models')).status,401);
      assert.equal((await request('/v1/responses',key,{model:[],input:'fixture'})).status,400);
      const discover=async(raw)=>(await (await request('/v1/models',raw)).json()).data.map(m=>m.id);
      assert.deepEqual(await discover(key),[model]);
      assert.deepEqual(await discover(entries[3].raw),['f_other-model']);
      const universal=await issuer.create(owner,firstCustomer);
      await admin.query("UPDATE api_keys SET preferred_entitlement_id=$1,auto_switch=false WHERE id=$2",
        [entries[0].f.entitlementId,universal.id]);
      assert.deepEqual(await discover(universal.raw),[model]);
      await admin.query('UPDATE api_keys SET auto_switch=true WHERE id=$1',[universal.id]);
      assert.deepEqual(await discover(universal.raw),['f_alt-model',model]);
      assert.equal(seen.length,0);
      const ids=[];
      for(const [i,sample,stream,quality,tokens] of [
        [0,'valid',false,'valid',[1200,350,1550]],[1,'missing',true,'missing',[null,null,null]],
        [2,'zero',false,'valid',[0,0,0]],[0,'conflicting',true,'conflicting',[null,null,null]],
        [0,'invalid',false,'invalid',[null,null,null]],[0,'duplicate',true,'valid',[1200,350,1550]],
        [0,'failed',false,'valid',[1200,350,1550]],[0,'incomplete',false,'valid',[1200,350,1550]],
        [3,'valid',false,'valid',[1200,350,1550]],
      ]){
        const id=await response(entries[i],sample,stream);
        ids.push(id);
        const u=await until(async()=>{const row=await get(id);return row?.persistence_state==='finalized'&&row;});
        assert.equal(u.status,['failed','incomplete'].includes(sample)?sample:'completed');
        assert.equal(u.allocation_id,entries[i].f.allocationId);
        assert.equal(u.source_id,entries[i].order.sourceId);
        assert.equal(seen.at(-1),u.source_id);
        assert.equal(u.usage_state,quality);
        assert.deepEqual([u.input_tokens,u.output_tokens,u.total_tokens],tokens);
      }
      const customerUsage=(await (await request('/api/usage?limit=50',key)).json()).data;
      assert.ok(ids.slice(0,-1).every(id=>customerUsage.some(row=>row.id===id)));
      assert.ok(!customerUsage.some(row=>row.id===ids.at(-1)));
      const row=customerUsage.find(row=>row.id===ids[0]);
      assert.deepEqual([row.subscription_id,row.charged_units,row.billing_pending,row.total_tokens],
        [entries[0].f.entitlementId,null,false,'1550']);
      assert.doesNotMatch(JSON.stringify(row),/execution_id|process_id|digest|credential/);
      const adminUsage=await http('GET','/admin/usage?model='+model);
      assert.ok(adminUsage.data.some(row=>row.id===ids[0]&&row.source_id===entries[0].order.sourceId));
      const boundary=await response(entries[0],'boundary');
      await until(async()=> (await get(boundary))?.persistence_state==='finalized');
      const boundaryAdmin=await http('GET','/admin/executions?limit=1');
      assert.equal(boundaryAdmin.data[0].request_id,boundary);
      assert.equal(boundaryAdmin.data[0].total_tokens,'18014398509481982');
      const fault=await request('/v1/responses',key,{model,input:'transport-fault'});
      assert.equal(fault.status,502);
      const faultId=fault.headers.get('x-request-id');
      await fault.arrayBuffer();
      await until(async()=> (await get(faultId))?.persistence_state==='finalized');
      const faultOutcome=await get(faultId);
      assert.deepEqual([faultOutcome.status,faultOutcome.http_status,faultOutcome.usage_state],['failed',null,'incomplete']);
      assert.deepEqual(await snapshot(Object.keys(before)),before);
      assert.equal((await stock(plan)).stockQuantity,0);

      await owner.query(`CREATE FUNCTION public.fixture_fail_execution_update() RETURNS trigger LANGUAGE plpgsql AS
        $$BEGIN IF NEW.status<>'started' THEN RAISE EXCEPTION 'Fixture metadata fault'; END IF; RETURN NEW; END$$;
        CREATE TRIGGER fixture_fail_execution_update BEFORE UPDATE ON public.api_requests
          FOR EACH ROW EXECUTE FUNCTION public.fixture_fail_execution_update()`);
      let pending;
      expectedFailure=true;
      try {
        pending=await response(entries[0],'valid');
        await until(()=>finalizationErrors===2);
        assert.equal((await get(pending)).persistence_state,'recorded');
        assert.equal((await get(pending)).status,'started');
      } finally {
        expectedFailure=false;
        await owner.query('DROP TRIGGER fixture_fail_execution_update ON public.api_requests; DROP FUNCTION public.fixture_fail_execution_update()');
      }
      const postCount=posts;
      const replayed=await Promise.all([recovery.runOnce(),new SubscriptionRecovery(fixture,60000,100).runOnce()]);
      assert.ok(replayed.reduce((a,b)=>a+b)>=1);
      assert.equal(posts,postCount);
      const finalized=await get(pending);
      assert.equal(finalized.status,'completed');
      assert.equal(finalized.total_tokens,1550);
      const existing=await bound({requestId:pending});
      const observer=new SubscriptionMonitoring(fixture);
      const evidence=(await owner.query('SELECT * FROM subscription_execution_outcomes WHERE request_id=$1',[pending])).rows[0];
      const observation={requestId:pending,executionId:existing.execution_id,status:evidence.status,reason:evidence.reason,
        durationMs:evidence.duration_ms,httpStatus:evidence.http_status,
        usage:{state:evidence.usage_state,inputTokens:evidence.input_tokens,outputTokens:evidence.output_tokens,totalTokens:evidence.total_tokens}};
      const authority={processId:existing.process_id,dispatchId:existing.dispatch_id,upstreamHttpStatus:evidence.http_status};
      await observer.record(observation,authority);
      let lostAcknowledgement=false;
      const ambiguous=new SubscriptionMonitoring({query:async(sql,params)=>{
        const result=await fixture.query(sql,params);
        if(sql.includes('subscription_finalize_fixture')&&!lostAcknowledgement){
          lostAcknowledgement=true;
          throw Error('Synthetic lost database acknowledgement');
        }
        return result;
      }});
      await ambiguous.record(observation,authority);
      assert.equal(lostAcknowledgement,true);
      await assert.rejects(observer.record({...observation,durationMs:observation.durationMs+1},authority),/Conflicting outcome/);
      assert.deepEqual(await get(pending),finalized);
      assert.equal(posts,postCount);
      trace({evidence:'subscription-monitoring-http',sources:entries.slice(0,3).map(x=>x.order.sourceId),isolatedUsage:true,
        outcomes:ids.length,recovered:pending,additionalRecoveryPosts:posts-postCount,financialStateUnchanged:true});

      const {fork}=require('node:child_process');
      const {once}=require('node:events');
      const stages=['admission','dispatch','outcome'];
      const interrupted=[];
      const interruptionPosts=posts;
      for(const stage of stages){
        const child=fork(require.resolve('./subscription-interruption-child.cjs'),{stdio:['ignore','ignore','ignore','ipc']});
        const exited=once(child,'exit');
        try {
          child.send({url:url('commerce_fixture'),identity:{clientId:firstCustomer,apiKeyId:entries[0].f.keyId},
            model,endpoint,stage});
          const [event]=await Promise.race([once(child,'message',{signal:AbortSignal.timeout(10000)}),exited]);
          assert.ok(event?.requestId,'Child must confirm committed '+stage);
          interrupted.push(event.requestId);
        }finally{
          child.kill('SIGKILL');
          await exited;
        }
      }
      await owner.query(`SELECT pg_sleep(greatest(0,extract(epoch FROM max(deadline)-clock_timestamp())))
        FROM subscription_executions WHERE request_id=ANY($1)`,[interrupted]);
      const restarted=new SubscriptionRecovery(fixture,60000,25);
      assert.ok(await restarted.runOnce()>=3);
      const reasons=await Promise.all(interrupted.map(async id=>(await get(id)).outcome_reason));
      assert.deepEqual(reasons,['DEADLINE_EXCEEDED_BEFORE_DISPATCH','EXECUTION_OUTCOME_UNKNOWN','TERMINAL_COMPLETED']);
      assert.equal(posts,interruptionPosts+1);
      trace({evidence:'subscription-monitoring-process-interruption',stages,reasons,posts:posts-interruptionPosts});

      const candidates=[];
      for(let i=0;i<5;i++){
        const rid=randomUUID();
        assert.ok(await value(admissionSql,[rid,randomUUID(),randomUUID(),firstCustomer,entries[0].f.keyId,
          model,digest,false,10,endpoints,false],fixture));
        candidates.push(rid);
      }
      await owner.query(`CREATE FUNCTION public.fixture_fail_one_execution() RETURNS trigger LANGUAGE plpgsql AS
        $$BEGIN IF NEW.id='${candidates[0]}' THEN RAISE EXCEPTION 'Fixture execution fault'; END IF; RETURN NEW; END$$;
        CREATE TRIGGER fixture_fail_one_execution BEFORE UPDATE ON public.api_requests
          FOR EACH ROW EXECUTE FUNCTION public.fixture_fail_one_execution()`);
      const batchOne=new SubscriptionRecovery(fixture,60000,1);
      const recoveryPosts=posts;
      try {
        await until(async()=>{
          await batchOne.runOnce();
          return (await get(candidates[0])).recovery_failures===1;
        });
        const firstRetry=await get(candidates[0]);
        const replacement=new SubscriptionRecovery(fixture,60000,1);
        await until(async()=>{
          await replacement.runOnce();
          return (await Promise.all(candidates.slice(1).map(get))).every(row=>row.status==='timeout');
        });
        assert.equal((await get(candidates[0])).retry_at,firstRetry.retry_at);
        assert.equal((await get(candidates[0])).status,'started');
        trace({evidence:'subscription-monitoring-retry',batch:1,healthy:4,retryAt:firstRetry.retry_at});
      } finally {
        await owner.query('DROP TRIGGER fixture_fail_one_execution ON public.api_requests; DROP FUNCTION public.fixture_fail_one_execution()');
      }
      await owner.query('UPDATE subscription_execution_retries SET retry_at=clock_timestamp() WHERE request_id=$1',[candidates[0]]);
      await until(async()=>{
        await batchOne.runOnce();
        return (await get(candidates[0])).status==='timeout';
      });
      assert.equal((await get(candidates[0])).recovery_failures,null);
      assert.equal(await value('SELECT public.subscription_recover_fixture($1) AS result',[candidates[0]],fixture),false);
      assert.equal(posts,recoveryPosts);

      const racingIds=[randomUUID(),randomUUID(),randomUUID()];
      assert.ok(await value(admissionSql,[...racingIds,firstCustomer,entries[0].f.keyId,
        model,digest,false,2000,endpoints,false],fixture));
      const dispatchConnection=await fixture.connect();
      let dispatchId;
      try {
        await dispatchConnection.query('BEGIN');
        const result=await dispatchConnection.query(dispatchSql,[...racingIds,digest,endpoints]);
        dispatchId=result.rows[0]?.dispatch_id;
        assert.ok(dispatchId);
        await owner.query(`SELECT pg_sleep(greatest(0,extract(epoch FROM deadline-clock_timestamp())))
          FROM subscription_executions WHERE request_id=$1`,[racingIds[0]]);
        assert.equal(await value('SELECT public.subscription_recover_fixture($1) AS result',[racingIds[0]],fixture),false);
        assert.equal((await get(racingIds[0])).status,'started');
        await dispatchConnection.query('COMMIT');
      }finally{
        await dispatchConnection.query('ROLLBACK');
        dispatchConnection.release();
      }
      assert.equal(await value('SELECT public.subscription_recover_fixture($1) AS result',[racingIds[0]],fixture),true);
      const unknown=await get(racingIds[0]);
      assert.equal(unknown.outcome_reason,'EXECUTION_OUTCOME_UNKNOWN');
      assert.equal(unknown.intent_committed,true);
      await assert.rejects(observer.record({requestId:racingIds[0],executionId:racingIds[1],status:'failed',
        reason:'TRANSPORT_FAILED',httpStatus:null,durationMs:50,
        usage:{state:'incomplete',inputTokens:null,outputTokens:null,totalTokens:null}},
      {processId:racingIds[2],dispatchId,upstreamHttpStatus:null}),/not confirmed/);
      const late=await get(racingIds[0]);
      assert.equal(late.late_evidence,true);
      assert.deepEqual({...late,late_evidence:false,observed_outcome:null},unknown);
      assert.equal((await fixture.query(dispatchSql,[...racingIds,digest,endpoints])).rowCount,0);
      assert.equal(posts,recoveryPosts);
      trace({evidence:'subscription-monitoring-dispatch-race',skipLocked:true,lateOutcomeRetained:true,terminalStatus:late.status});

      const realMonitoring=new SubscriptionMonitoring(fixture);
      const short=new FixtureExecution(fixture,provider,policy,realMonitoring,500,1048576);
      const identity={clientId:firstCustomer,apiKeyId:entries[0].f.keyId};
      let release;
      holdResponse=new Promise(resolve=>{release=resolve;});
      try {
        const timed=await short.admit(identity,{model,input:'withhold'});
        const result=await short.forward(timed,new ExecutionSink());
        assert.equal(result.monitoringDelivered,true);
        const metadata=await get(timed.requestId);
        assert.deepEqual([metadata.status,metadata.http_status,metadata.total_tokens],['timeout',null,null]);
      }finally{release();}
      const cancellable=new FixtureExecution(fixture,provider,policy,realMonitoring,10000,1048576);
      const cancelled=await cancellable.admit(identity,{model,input:'valid'});
      const beforeCancellation=posts;
      await assert.rejects(cancellable.forward(cancelled,new ExecutionSink(),AbortSignal.abort()));
      const closed=await get(cancelled.requestId);
      assert.deepEqual([closed.status,closed.outcome_reason,closed.intent_committed],['cancelled','CANCELLED_BEFORE_DISPATCH',false]);
      assert.equal(posts,beforeCancellation);

      const disabled=entries[2];
      holdResponse=new Promise(resolve=>{release=resolve;});
      const alreadySent=seen.length;
      const inFlight=response(disabled,'withhold');
      inFlight.catch(()=>{});
      try {
        await until(()=>seen.length>alreadySent);
        await admin.query('SELECT public.source_disable($1)',[disabled.order.sourceId]);
        assert.deepEqual(await discover(disabled.raw),[]);
      } finally {release();}
      const completedAfterDisable=await inFlight;
      const preserved=await until(async()=>{
        const result=await get(completedAfterDisable);
        return result?.persistence_state==='finalized'&&result;
      });
      assert.equal(preserved.status,'completed');
      assert.equal(preserved.source_id,disabled.order.sourceId);
    }finally{
      mockExecution=null;
      await isolated.close();
    }
  });
  const recordSql='SELECT public.subscription_record_fixture($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS result';
  const finalizeSql='SELECT public.subscription_finalize_fixture($1,$2,$3) AS result';
  const recoverSql='SELECT public.subscription_recover_fixture($1) AS result';
  const discoverSql='SELECT public.subscription_models_fixture($1,$2,$3) AS model';
  const outcomeState=(id)=>value('SELECT to_jsonb(u) AS result FROM subscription_execution_usage u WHERE request_id=$1',[id]);
  async function purchasePatch(code,who=undefined,cat=undefined,label=code) {
    who??=await addCustomer();
    cat??=await catalog(code,[120]);
    await source(cat,label);
    const order=await reserve(cat.plans[0],label,who);
    let raw;
    const result=await fulfillment.accept(await authorize(order),{customerId:who,receive:async(_meta,key)=>{raw=key;return true;}});
    assert.equal(result.fulfillment.outcome,'FULFILLED');
    return {who,cat,order,raw,f:result.fulfillment,model:code.toLowerCase()+'-model'};
  }
  async function patchAdmit(f,timeout=10000) {
    const ids=[randomUUID(),randomUUID(),randomUUID()];
    assert.ok(await value(admissionSql,[...ids,f.who,f.f.keyId,f.model,digest,false,timeout,endpoints,false],fixture));
    return ids;
  }
  async function patchDispatch(ids) {
    const r=await fixture.query(dispatchSql,[...ids,digest,endpoints]);
    assert.equal(r.rowCount,1);
    return r.rows[0].dispatch_id;
  }
  const patchRecord=(ids,intent,counts=['1200','350','1550'],state='valid')=>value(recordSql,
    [...ids,intent,'completed','TERMINAL_COMPLETED',200,2500,state,...counts],fixture);
  const elapsed=(id)=>owner.query(`SELECT pg_sleep(greatest(0,extract(epoch FROM deadline-clock_timestamp())))
    FROM subscription_executions WHERE request_id=$1`,[id]);
  const observationCount=(rid)=>value(`SELECT jsonb_build_array(
    (SELECT count(*) FROM subscription_execution_outcomes WHERE request_id=$1),
    (SELECT count(*) FROM subscription_execution_finalizations WHERE request_id=$1)) AS result`,[rid]);

  await t.test('Final Patch F01 Admin reads expose unapplied, applied and late normalized outcomes',async()=>{
    const f=await purchasePatch('FP_OUTCOME');
    const initialPosts=posts;
    const [awaiting,recorded,finalized,late,unknown,zero,missing]=await Promise.all([
      patchAdmit(f),patchAdmit(f),patchAdmit(f),patchAdmit(f,2000),patchAdmit(f,2000),patchAdmit(f),patchAdmit(f),
    ]);
    const rawCounts=['9007199254740991','9007199254740991','18014398509481982'];
    for(const [ids,counts,state] of [
      [recorded,rawCounts,'valid'],[finalized,['1200','350','1550'],'valid'],
      [zero,['0','0','0'],'valid'],[missing,[null,null,null],'missing'],
    ]){
      const did=await patchDispatch(ids);
      assert.equal(await patchRecord(ids,did,counts,state),true);
      if(ids!==recorded) assert.equal(await value(finalizeSql,ids,fixture),true);
    }
    const did=await patchDispatch(late);
    await elapsed(late[0]);
    await elapsed(unknown[0]);
    for(const ids of [late,unknown]) assert.equal(await value(recoverSql,[ids[0]],fixture),true);
    const prior=await outcomeState(late[0]);
    assert.equal(prior.outcome_reason,'EXECUTION_OUTCOME_UNKNOWN');
    assert.equal(await patchRecord(late,did),true);
    assert.equal(await patchRecord(late,did),true);
    await assert.rejects(patchRecord(late,did,['0','0','0']),{code:'23505'});
    assert.equal(await value(finalizeSql,late,fixture),false);
    assert.deepEqual(await observationCount(late[0]),[1,1]);
    assert.deepEqual({...await outcomeState(late[0]),late_evidence:false,observed_outcome:null},prior);
    const legacy=randomUUID();
    await owner.query(`INSERT INTO api_requests(id,client_id,api_key_id,endpoint,requested_model,status)
      VALUES($1,$2,$3,'/v1/responses',$4,'completed')`,[legacy,f.who,f.f.keyId,f.model]);
    await http('GET','/admin/executions',undefined,401,null);
    await http('GET','/admin/executions?limit=0',undefined,400);
    const [executions,usage,customerUsage]=await Promise.all([
      http('GET','/admin/executions?limit=100'),
      http('GET','/admin/usage?customerId='+f.who),
      http('GET','/admin/customers/'+f.who+'/usage'),
    ]);
    const expected=[
      [awaiting,'started',null,null],
      [recorded,'started',rawCounts,false],
      [finalized,'completed',['1200','350','1550'],true],
      [late,'incomplete',['1200','350','1550'],false],
      [unknown,'timeout',null,null],
      [zero,'completed',['0','0','0'],true],
      [missing,'completed',[null,null,null],true],
    ];
    for(const [ids,status,counts,applied] of expected){
      const rows=[executions,usage,customerUsage].map(page=>page.data.find(r=>(r.request_id??r.id)===ids[0]));
      assert.ok(rows.every(Boolean));
      assert.ok(rows.every(r=>r.status===status));
      const observed=rows[0].observed_outcome;
      assert.ok(rows.every(r=>JSON.stringify(r.observed_outcome)===JSON.stringify(observed)));
      if(counts===null){assert.equal(observed,null);continue;}
      assert.deepEqual([observed.input_tokens,observed.output_tokens,observed.total_tokens],counts);
      assert.equal(observed.status,'completed');
      assert.equal(observed.reason,'TERMINAL_COMPLETED');
      assert.equal(observed.applied_to_request,applied);
      assert.equal(observed.late,ids===late);
      assert.equal(observed.evidence_version,1);
      assert.equal(observed.http_status,200);
      assert.equal(observed.duration_ms,2500);
      assert.ok(Number.isFinite(Date.parse(observed.recorded_at)));
      assert.doesNotMatch(JSON.stringify(observed),/credential|process_id|digest|upstream_model/);
    }
    assert.equal(usage.data.find(r=>r.id===legacy).observed_outcome,null);
    assert.equal(customerUsage.data.find(r=>r.id===legacy).observed_outcome,null);
    const customerPage=await http('GET','/api/usage?limit=100',undefined,200,f.raw);
    assert.ok(customerPage.data.some(r=>r.id===late[0]&&r.status==='incomplete'&&r.total_tokens===null));
    assert.ok(customerPage.data.every(r=>!Object.hasOwn(r,'observed_outcome')));
    await assert.rejects(gateway.query('SELECT observed_outcome FROM subscription_execution_usage LIMIT 1'),{code:'42501'});
    await assert.rejects(admin.query('SELECT * FROM subscription_execution_outcomes LIMIT 1'),{code:'42501'});
    assert.equal(posts,initialPosts);
    trace({evidence:'fp-f01-after',endpoints:3,observed:executions.data.find(r=>r.request_id===late[0]).observed_outcome,
      finalized:prior.status,boundary:rawCounts,customerProjectionUnchanged:true,posts:posts-initialPosts});
  });

  await t.test('Final Patch F02-A two database-backed processing attempts perform one transport POST and one finalization',async()=>{
    const {GatewayTransport}=await import('../dist/gateway/transport.js');
    const {SubscriptionMonitoring}=await import('../dist/usage/subscription-monitoring.js');
    const {SubscriptionRecovery}=await import('../dist/usage/subscription-recovery.js');
    const f=await purchasePatch('FP_TRANSPORT');
    const reference=await execution.admit({clientId:f.who,apiKeyId:f.f.keyId},{model:f.model,input:'fixture'});
    assert.ok(reference);
    const x=await bound(reference);
    const initialPosts=posts;
    let grants=0,attempts=0;
    const transport=new GatewayTransport(provider,{claim:async ref=>{
      attempts++;
      const {rows:[envelope]}=await fixture.query(dispatchSql,
        [ref.requestId,ref.executionId,x.process_id,x.body_digest,endpoints]);
      if(!envelope) throw Error('Contested dispatch denied');
      grants++;
      return {...ref,deadline:envelope.deadline.getTime(),publicModel:envelope.public_model,
        upstreamModel:envelope.upstream_model,source:envelope,
        observation:{processId:x.process_id,dispatchId:envelope.dispatch_id}};
    }},new SubscriptionMonitoring(fixture));
    const barrier=await owner.connect(),pending=[];
    try {
      await barrier.query('BEGIN');
      await barrier.query('SELECT pg_advisory_xact_lock(725190133)');
      mockExecution=async(req,res)=>{
        let body='';
        for await(const chunk of req) body+=chunk;
        assert.equal(JSON.parse(body).model,'commerce-upstream');
        res.end(JSON.stringify({object:'response',id:'resp_synthetic',status:'completed',model:'commerce-upstream',output:[],
          usage:{input_tokens:1200,output_tokens:350,total_tokens:1550}}));
      };
      let blocker=barrier.processID;
      for(let i=0;i<2;i++){
        const run=transport.forward(reference,{model:f.model,input:'fixture'},new ExecutionSink());
        run.catch(()=>{});pending.push(run);
        blocker=await waitBlocked('SELECT * FROM public.subscription_dispatch_fixture%',blocker);
      }
      await barrier.query('COMMIT');
      const results=await Promise.allSettled(pending);
      const winners=results.filter(r=>r.status==='fulfilled');
      assert.equal(attempts,2);
      assert.equal(winners.length,1);
      assert.equal(winners[0].value.monitoringDelivered,true);
      assert.match(results.find(r=>r.status==='rejected').reason.message,/Contested dispatch denied/);
      assert.equal(grants,1);
      assert.equal(posts,initialPosts+1);
      assert.deepEqual(await observationCount(reference.requestId),[1,1]);
      const resolved=await outcomeState(reference.requestId);
      assert.equal(resolved.status,'completed');
      assert.equal(resolved.observed_outcome.total_tokens,'1550');
      const after=await bound(reference);
      assert.deepEqual({...after,dispatch_id:null,dispatched_at:null},x);
      await new SubscriptionRecovery(fixture,60000,100).runOnce();
      assert.deepEqual(await outcomeState(reference.requestId),resolved);
      assert.equal(posts,initialPosts+1);
      trace({evidence:'fp-transport-race',attempts,committedGrants:grants,posts:1,outcomes:1,finalizations:1,recoveryPosts:0});
    } finally {
      await barrier.query('ROLLBACK');
      barrier.release();
      await Promise.allSettled(pending);
      mockExecution=null;
    }
  });

  for(const recoveryFirst of [false,true]) await t.test(
    'Final Patch F02-B '+(recoveryFirst?'recovery wins and live finalize replays':'live finalize wins while Worker skips the row'),async()=>{
    const {SubscriptionRecovery}=await import('../dist/usage/subscription-recovery.js');
    const f=await purchasePatch(recoveryFirst?'FP_RECOVERY_FIRST':'FP_LIVE_FIRST');
    const ids=await patchAdmit(f);
    const did=await patchDispatch(ids);
    assert.equal(await patchRecord(ids,did),true);
    const tx=await fixture.connect();
    let other;
    try {
      await tx.query('BEGIN');
      const winner=await value(recoveryFirst?recoverSql:finalizeSql,recoveryFirst?[ids[0]]:ids,tx);
      assert.equal(winner,true);
      const stamp=await value('SELECT completed_at::text AS result FROM api_requests WHERE id=$1',[ids[0]],owner);
      assert.equal(stamp,null);
      assert.equal((await outcomeState(ids[0])).status,'started');
      if(recoveryFirst){
        other=value(finalizeSql,ids,fixture);
        other.catch(()=>{});
        await waitBlocked('SELECT public.subscription_finalize_fixture%',tx.processID,'transactionid');
      }else{
        const worker=new SubscriptionRecovery(fixture,60000,100);
        await worker.runOnce();
        assert.equal(await value(recoverSql,[ids[0]],fixture),false);
        assert.equal((await outcomeState(ids[0])).status,'started');
      }
      await tx.query('COMMIT');
      const applied=await outcomeState(ids[0]);
      if(other) assert.equal(await other,true);
      assert.ok(applied.completed_at);
      assert.equal(applied.observed_outcome.total_tokens,'1550');
      assert.equal(applied.observed_outcome.applied_to_request,true);
      assert.equal(await value(finalizeSql,ids,fixture),true);
      assert.equal(await value(recoverSql,[ids[0]],fixture),false);
      assert.deepEqual(await observationCount(ids[0]),[1,1]);
      assert.deepEqual(await outcomeState(ids[0]),applied);
      trace({evidence:'fp-finalization-race',winner:recoveryFirst?'recovery':'live',timestamp:applied.completed_at,
        skipLocked:!recoveryFirst,transactionWait:recoveryFirst,total:applied.observed_outcome.total_tokens});
    } finally {
      await tx.query('ROLLBACK');
      tx.release();
      if(other) await Promise.allSettled([other]);
    }
  });

  await t.test('Final Patch F02-C recovery closure and durable pre-dispatch evidence each fence application dispatch',async()=>{
    const {FixtureExecution}=await import('../dist/gateway/fixture-execution.js');
    const {SubscriptionMonitoring}=await import('../dist/usage/subscription-monitoring.js');
    const f=await purchasePatch('FP_CLOSE_FIRST');
    const initialPosts=posts;
    for(const preEvidence of [false,true]){
      const handler=new FixtureExecution(fixture,provider,policy,new SubscriptionMonitoring(fixture),preEvidence?10000:300,1048576);
      const ref=await handler.admit({clientId:f.who,apiKeyId:f.f.keyId},{model:f.model,input:'fixture'});
      assert.ok(ref);
      const attribution=await bound(ref);
      if(preEvidence){
        assert.equal(await value(recordSql,[ref.requestId,ref.executionId,attribution.process_id,null,
          'cancelled','CANCELLED_BEFORE_DISPATCH',null,null,'incomplete',null,null,null],fixture),true);
        assert.equal((await outcomeState(ref.requestId)).status,'started');
        await assert.rejects(handler.forward(ref,new ExecutionSink()),/Dispatch unavailable/);
        assert.equal(await value(recoverSql,[ref.requestId],fixture),true);
      }else{
        await elapsed(ref.requestId);
        assert.equal(await value(recoverSql,[ref.requestId],fixture),true);
        const before=await outcomeState(ref.requestId);
        await assert.rejects(handler.forward(ref,new ExecutionSink()),/Dispatch unavailable/);
        assert.deepEqual({...await outcomeState(ref.requestId),observed_outcome:null,late_evidence:false},before);
      }
      const row=await outcomeState(ref.requestId);
      assert.equal(row.outcome_reason,preEvidence?'CANCELLED_BEFORE_DISPATCH':'DEADLINE_EXCEEDED_BEFORE_DISPATCH');
      assert.equal(row.intent_committed,false);
      assert.deepEqual(await bound(ref),attribution);
      assert.deepEqual(await observationCount(ref.requestId),[1,1]);
      assert.equal(await value(recoverSql,[ref.requestId],fixture),false);
    }
    assert.equal(posts,initialPosts);
    trace({evidence:'fp-closure-first',deadlineClosureFenced:true,durablePreDispatchFenced:true,posts:0});
  });

  const discovery=(who,key)=>fixture.query(discoverSql,[who,key,endpoints]).then(r=>r.rows.map(x=>x.model));
  const discoveryFacts=['api_requests','subscription_executions','subscription_execution_outcomes',
    'subscription_execution_finalizations','commerce_orders','commerce_payment_facts','commerce_payment_events',
    'commerce_fulfillments','source_assignments','source_allowance_units','credit_ledger','request_billing'];
  await t.test('Final Patch F02-D discovery sees a committed fulfillment after waiting on the commerce lock',async()=>{
    const who=await addCustomer(),universal=await issuer.create(owner,who);
    const cat=await catalog('FP_DISCOVER_ACTIVATE',[120]),[plan]=cat.plans;
    await source(cat,'fp-discover-activate');
    const o=await reserve(plan,'fp-discover-activate',who);
    const pay=await verify(await authorize(o));
    assert.deepEqual(await discovery(who,universal.id),[]);
    const before=await snapshot(['api_requests','subscription_executions','credit_ledger','request_billing']);
    const initialPosts=posts;
    const tx=await fixture.connect();
    let pending;
    try {
      await tx.query('BEGIN');
      await tx.query('SELECT pg_advisory_xact_lock(725190133)');
      pending=discovery(who,universal.id);
      pending.catch(()=>{});
      const pid=await waitBlocked('SELECT public.subscription_models_fixture%',tx.processID);
      const start=await value('SELECT query_start::text AS result FROM pg_stat_activity WHERE pid=$1',[pid]);
      const paid=await finish(pay.paymentId,tx);
      assert.equal(paid.outcome,'FULFILLED');
      assert.equal(await value('SELECT $1::timestamptz < $2::timestamptz AS result',[start,paid.fulfilledAt]),true);
      await tx.query('COMMIT');
      assert.deepEqual(await pending,['fp_discover_activate-model']);
      const committed=await snapshot(discoveryFacts);
      assert.deepEqual(await discovery(who,universal.id),['fp_discover_activate-model']);
      assert.deepEqual(await snapshot(discoveryFacts),committed);
      assert.deepEqual(await snapshot(Object.keys(before)),before);
      assert.equal(posts,initialPosts);
      trace({evidence:'fp-discovery-activation',statementStarted:start,fulfilledAt:paid.fulfilledAt,models:1,posts:0});
    } finally {
      await tx.query('ROLLBACK');tx.release();
      if(pending) await Promise.allSettled([pending]);
    }
  });

  for(const rowWait of [false,true]) await t.test(
    'Final Patch F02-D discovery excludes an expired interval after '+(rowWait?'waiting on a Source row':'waiting on commerce'),async()=>{
    const name=rowWait?'FP_DISCOVER_ROW':'FP_DISCOVER_EXPIRY';
    const who=await addCustomer(),universal=await issuer.create(owner,who);
    const healthy=await purchasePatch('FP_DISCOVER_HEALTH_'+(rowWait?'ROW':'COMMERCE'),who);
    const cat=await catalog(name,[120]),[plan]=cat.plans;
    await source(cat,name);
    const o=await reserve(plan,name,who);
    await cancel(o);
    const aging=await verify(await historicalAttempt(o,name+'-aged',114));
    const paid=await finish(aging.paymentId);
    assert.equal(paid.outcome,'FULFILLED');
    const model=name.toLowerCase()+'-model';
    assert.deepEqual(await discovery(who,paid.keyId),[model]);
    const before=await snapshot(discoveryFacts),initialPosts=posts;
    const tx=await owner.connect();
    let pending;
    try {
      await tx.query('BEGIN');
      if(rowWait) await tx.query('SELECT id FROM sources WHERE id=$1 FOR UPDATE',[o.sourceId]);
      else await tx.query('SELECT pg_advisory_xact_lock(725190133)');
      pending=discovery(who,universal.id);
      pending.catch(()=>{});
      const pid=await waitBlocked('SELECT public.subscription_models_fixture%',tx.processID,rowWait?'transactionid':'advisory');
      const expiry=await value('SELECT expires_at::text AS result FROM entitlements WHERE id=$1',[paid.entitlementId],tx);
      const started=await value('SELECT query_start::text AS result FROM pg_stat_activity WHERE pid=$1',[pid]);
      assert.equal(await value('SELECT $1::timestamptz < $2::timestamptz AS result',[started,expiry]),true);
      await tx.query('SELECT pg_sleep(greatest(0,extract(epoch FROM $1::timestamptz-clock_timestamp())))',[expiry]);
      await tx.query('COMMIT');
      assert.deepEqual(await pending,[healthy.model]);
      assert.deepEqual(await snapshot(discoveryFacts),before);
      assert.equal(posts,initialPosts);
      trace({evidence:'fp-discovery-expiry',rowWait,started,expiry,result:[healthy.model],posts:0});
    } finally {
      await tx.query('ROLLBACK');tx.release();
      if(pending) await Promise.allSettled([pending]);
    }
  });

  await t.test('Final Patch F02-D discovery sees committed Source disable and keeps scoped distinct public models',async()=>{
    const who=await addCustomer(),universal=await issuer.create(owner,who),locked=await issuer.create(owner,who);
    const gone=await purchasePatch('FP_DISCOVER_GONE',who);
    const keep=await purchasePatch('FP_DISCOVER_KEEP',who);
    const overlapping=await purchasePatch('FP_DISCOVER_KEEP',who,keep.cat,'fp-discover-overlap');
    await admin.query('UPDATE api_keys SET preferred_entitlement_id=$1,auto_switch=false WHERE id=$2',[gone.f.entitlementId,locked.id]);
    const combined=[gone.model,keep.model].sort();
    assert.deepEqual(await discovery(who,universal.id),combined);
    assert.deepEqual(await discovery(who,locked.id),[gone.model]);
    assert.deepEqual(await discovery(who,overlapping.f.keyId),[keep.model]);
    const before=await snapshot(discoveryFacts),initialPosts=posts;
    const [changed,listed]=await race([
      ['SELECT public.source_disable%',()=>admin.query('SELECT public.source_disable($1)',[gone.order.sourceId])],
      ['SELECT public.subscription_models_fixture%',()=>discovery(who,universal.id)],
    ]);
    assert.equal(changed.rowCount,1);
    assert.deepEqual(listed,[keep.model]);
    assert.deepEqual(await discovery(who,locked.id),[]);
    assert.deepEqual(await discovery(who,gone.f.keyId),[]);
    assert.deepEqual(await discovery(who,keep.f.keyId),[keep.model]);
    assert.deepEqual(await snapshot(discoveryFacts),before);
    assert.equal(posts,initialPosts);
    trace({evidence:'fp-discovery-disable',before:combined,after:listed,distinct:true,restrictedAndLocked:true,posts:0});
  });
});
