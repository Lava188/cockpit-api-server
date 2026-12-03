const assert=require('node:assert/strict');
const {test}=require('node:test');
const {randomUUID}=require('node:crypto');
const {fork}=require('node:child_process');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const {setup,waitFor,upstreamModel,digest,iso}=require('./shop-tns-e2e-fixtures.cjs');

const consistency=`
WITH violations AS (
 SELECT 'duplicate_blocking_claim' AS rule FROM commerce_orders
 WHERE claim_state IN ('RESERVED','QUARANTINED','ALLOCATED') GROUP BY allowance_id HAVING count(*)>1
 UNION ALL
 SELECT 'duplicate_allocation' FROM commerce_fulfillments GROUP BY allowance_id HAVING count(*)>1
 UNION ALL
 SELECT 'fulfilled_order_provenance' FROM commerce_orders o
 LEFT JOIN commerce_fulfillments f ON f.order_id=o.id
 LEFT JOIN commerce_payment_facts p ON p.id=f.payment_id
 WHERE o.status='FULFILLED' AND (f.id IS NULL OR p.id IS NULL OR p.exception IS NOT NULL OR
   (f.customer_id,f.source_id,f.allowance_id,f.plan_version_id,p.order_id,p.claim_generation,p.amount,p.currency)
   IS DISTINCT FROM (o.customer_id,o.source_id,o.allowance_id,o.plan_version_id,o.id,o.claim_generation,o.price_amount,o.currency))
 UNION ALL
 SELECT 'purchased_entitlement_provenance' FROM entitlements e
 LEFT JOIN commerce_fulfillments f ON f.entitlement_id=e.id
 WHERE e.commercial_kind='SUBSCRIPTION' AND e.grant_reference LIKE 'paid:%' AND f.id IS NULL
 UNION ALL
 SELECT 'fulfillment_terms' FROM commerce_fulfillments f
 JOIN commerce_orders o ON o.id=f.order_id JOIN commerce_payment_facts p ON p.id=f.payment_id
 JOIN entitlements e ON e.id=f.entitlement_id
 JOIN source_assignments a ON a.id=f.assignment_id
 WHERE (e.client_id,e.plan_version_id,a.client_id,a.source_id) IS DISTINCT FROM
   (f.customer_id,f.plan_version_id,f.customer_id,f.source_id)
   OR e.starts_at IS DISTINCT FROM p.succeeded_at
   OR e.expires_at IS DISTINCT FROM p.succeeded_at+o.duration_seconds*interval '1 second'
 UNION ALL
 SELECT 'package_key_scope' FROM commerce_delivery_keys d JOIN commerce_fulfillments f ON f.order_id=d.order_id
 JOIN api_keys k ON k.id=d.key_id WHERE (k.client_id,k.preferred_entitlement_id,k.policy_type,k.auto_switch)
   IS DISTINCT FROM (f.customer_id,f.entitlement_id,'RESTRICTED',false)
 UNION ALL
 SELECT 'duplicate_active_package_key' FROM commerce_delivery_keys d JOIN api_keys k ON k.id=d.key_id
 WHERE k.active AND k.revoked_at IS NULL GROUP BY d.order_id HAVING count(*)>1
 UNION ALL
 SELECT 'execution_attribution_or_finance' FROM subscription_executions x
 JOIN api_requests r ON r.id=x.request_id JOIN commerce_fulfillments f ON f.id=x.allocation_id
 LEFT JOIN request_billing b ON b.request_id=x.request_id
 WHERE (r.client_id,r.api_key_id,r.source_id,r.source_assignment_id,r.requested_model) IS DISTINCT FROM
   (x.customer_id,x.key_id,x.source_id,x.assignment_id,x.public_model)
   OR (x.customer_id,x.source_id,x.assignment_id,x.plan_version_id) IS DISTINCT FROM
   (f.customer_id,f.source_id,f.assignment_id,f.plan_version_id)
   OR r.billing_status<>'SUBSCRIPTION_NOT_APPLICABLE' OR b.request_id IS NOT NULL
 UNION ALL
 SELECT 'terminal_or_usage_relationship' FROM subscription_executions x JOIN api_requests r ON r.id=x.request_id
 LEFT JOIN subscription_execution_finalizations z ON z.request_id=r.id
 LEFT JOIN subscription_execution_outcomes e ON e.request_id=z.outcome_request_id
 WHERE (r.status='started') IS DISTINCT FROM (z.request_id IS NULL)
   OR (z.request_id IS NOT NULL AND r.completed_at IS DISTINCT FROM z.finalized_at)
   OR (e.request_id IS NOT NULL AND (e.late OR
       (r.status,r.input_tokens,r.output_tokens,r.total_tokens) IS DISTINCT FROM
       (e.status,e.input_tokens,e.output_tokens,e.total_tokens)))
   OR (z.request_id IS NOT NULL AND (e.request_id IS NULL OR e.usage_state<>'valid') AND
       (r.input_tokens IS NOT NULL OR r.output_tokens IS NOT NULL OR r.total_tokens IS NOT NULL))
)
SELECT coalesce(jsonb_object_agg(rule,n),'{}') AS result FROM
 (SELECT rule,count(*) AS n FROM violations GROUP BY rule) counts`;

test('Task G isolated Shop TNS end-to-end acceptance',async t=>{
  const h=await setup(t);
  const {owner,fixture,endpoint,mock,admin,sql,protect,offering,source,stock,checkout,fulfill,authorize,
    buy,createCustomer,discover,customerUsage,invoke,outcome,payments}=h;
  const verify=e=>protect('commerce_verify_payment_fixture($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
    [e.customerId,e.orderId,e.claimGeneration,e.attemptId,e.provider,e.merchantRealm,e.transactionId,
      e.eventId,e.amount,e.currency,e.succeededAt,e.payloadDigest]);
  const order=id=>admin('GET','/orders/'+id);
  const recover=id=>protect('subscription_recover_fixture($1)',[id]);
  const inventoryFacts=['commerce_orders','commerce_payment_facts','commerce_payment_events','commerce_fulfillments',
    'source_assignments','source_allowance_units','entitlements','credit_ledger','credit_reservations','request_billing'];
  async function fingerprint(tables=inventoryFacts) {
    const result={};
    for(const table of tables) result[table]=await sql(`SELECT md5(coalesce(string_agg(row,',' ORDER BY row),'')) AS result
      FROM (SELECT to_jsonb(t)::text AS row FROM public.${table} t) q`);
    return result;
  }
  async function report(scenario,expected,actual,evidence={}) {
    assert.deepEqual(actual,expected);
    const invariants=await sql(consistency);
    assert.deepEqual(invariants,{});
    if(process.env.TNS_SHOP_ACCEPTANCE_TRACE==='1') console.log(JSON.stringify({scenario,expected,actual,invariants,...evidence}));
  }
  async function assertDedicated(pack,id) {
    const row=await outcome(id);
    assert.equal(row.allocation_id,pack.fulfillment.allocationId);
    assert.equal(row.entitlement_id,pack.fulfillment.entitlementId);
    assert.equal(row.source_id,pack.order.sourceId);
    assert.equal(row.customer_id,pack.order.customerId);
    assert.equal(row.key_id,pack.fulfillment.keyId);
    assert.equal(row.plan_version_id,pack.order.planVersionId);
    assert.equal(row.observed_outcome?.applied_to_request,true);
    assert.equal(mock.posts.at(-1).sourceId,pack.order.sourceId);
    assert.equal(mock.posts.at(-1).model,upstreamModel);
    return row;
  }
  function setHold(seconds) {
    return owner.query('INSERT INTO checkout_policies(revision,hold_seconds) SELECT max(revision)+1,$1 FROM checkout_policies',[seconds]);
  }
  async function lockWait(pattern,blocker) {
    return waitFor(()=>sql(`SELECT pid AS result FROM pg_stat_activity
      WHERE query LIKE $1 AND wait_event='advisory' AND $2=ANY(pg_blocking_pids(pid))`,[pattern,blocker]),'PostgreSQL checkout lock');
  }
  async function adminExecution(id) {
    const result=(await admin('GET','/executions?limit=100')).data.find(x=>x.request_id===id);
    assert.ok(result);
    return result;
  }

  await t.test('G01 first purchase traverses Admin provisioning, paid allocation, JSON, SSE and Usage',async()=>{
    const who=await createCustomer('First synthetic customer');
    const offer=await offering('G_FIRST',[300],['tools']);
    const [plan]=offer.plans,s=await source(offer,'first-allowance');
    const before=await fingerprint(),initial=await stock(plan),posts=mock.posts.length;
    assert.equal((await admin('GET','/plans/'+plan.id+'/versions/'+plan.version)).model_rights[0].publicModelId,offer.modelName);
    assert.equal((await admin('GET','/plans/'+plan.id+'/inventory')).stockQuantity,0);
    assert.deepEqual(await fingerprint(),before);
    const reserved=await checkout(who,plan,'first-purchase');
    assert.equal(reserved.outcome,'RESERVED');
    assert.equal(reserved.sourceId,s.id);
    assert.equal(reserved.allowanceId,s.allowanceId);
    assert.equal(reserved.holdSeconds,600);
    assert.equal(Date.parse(reserved.paymentDeadline)-Date.parse(reserved.createdAt),600000);
    assert.equal((await order(reserved.orderId)).claimState,'RESERVED');
    const held=await stock(plan);
    const pack=await fulfill(reserved,offer);
    assert.equal((await order(reserved.orderId)).status,'FULFILLED');
    const entitlement=await admin('GET','/customers/'+who+'/entitlements/'+pack.fulfillment.entitlementId);
    assert.equal(entitlement.status,'ACTIVE');
    const keys=(await admin('GET','/customers/'+who+'/api-keys')).data;
    assert.equal(keys.length,1);
    assert.equal(keys[0].policy_type,'RESTRICTED');
    assert.equal(keys[0].preferred_entitlement_id,pack.fulfillment.entitlementId);
    assert.deepEqual((await discover(pack.key)).data.map(m=>m.id),[offer.modelName]);
    const stable=await fingerprint();
    const ids=[];
    for(const stream of [false,true]){
      const {rid}=await invoke(pack,'valid',{stream});
      assert.equal((await assertDedicated(pack,rid)).observed_outcome.total_tokens,'1550');
      ids.push(rid);
    }
    assert.deepEqual(await fingerprint(),stable);
    const usage=(await customerUsage(pack.key)).data;
    assert.ok(ids.every(id=>usage.some(r=>r.id===id&&r.total_tokens==='1550'&&r.charged_units===null)));
    const payment=await admin('GET','/payments/'+pack.payment.paymentId);
    const other=await createCustomer('Separate synthetic customer');
    const scope='?customerId='+who;
    assert.equal(payment.orderId,reserved.orderId);
    assert.equal(payment.syntheticOnly,true);
    assert.equal(payment.fulfillment,'FULFILLED');
    assert.equal((await order(reserved.orderId)).syntheticOnly,true);
    assert.deepEqual((await admin('GET','/payments'+scope+'&orderId='+reserved.orderId)).data,[payment]);
    assert.deepEqual((await admin('GET','/payments?customerId='+other+'&orderId='+reserved.orderId)).data,[]);
    const allocations=(await admin('GET','/allocations'+scope)).data;
    assert.equal(allocations[0].sourceId,s.id);
    assert.equal(allocations[0].keyId,pack.fulfillment.keyId);
    assert.equal(keys[0].package_key,true);
    assert.equal((await admin('GET','/orders/'+reserved.orderId+'/allocation')).allocationId,pack.fulfillment.allocationId);
    assert.equal((await adminExecution(ids[0])).source_id,s.id);
    assert.ok((await admin('GET','/customers/'+who+'/usage')).data.some(r=>r.id===ids[0]));
    await report('G01',{stock:[1,0,0],posts:2,hold:600},
      {stock:[initial,held,await stock(plan)],posts:mock.posts.length-posts,hold:reserved.holdSeconds},
      {stock:[initial,held,await stock(plan)],order:reserved.orderId,requests:ids,allowance:s.allowanceId});
  });

  await t.test('G02 three independent purchases reserve five compatible allowances down to two',async()=>{
    const who=await createCustomer('Three-package synthetic customer');
    const offer=await offering('G_THREE',[120,180,300]);
    for(let i=0;i<5;i++) await source(offer,'three-unit-'+i);
    const counts=[],orders=[],packs=[];
    const readStock=async()=>Promise.all(offer.plans.map(stock));
    counts.push(await readStock());
    for(const [i,plan] of offer.plans.entries()){
      const reserved=await checkout(who,plan,'three-'+i);
      assert.equal(reserved.outcome,'RESERVED');
      orders.push(reserved);
      counts.push(await readStock());
    }
    for(const reserved of orders) packs.push(await fulfill(reserved,offer));
    const afterFulfillment=await readStock();
    assert.deepEqual(afterFulfillment,[2,2,2]);
    const stable=await fingerprint(),beforePosts=mock.posts.length;
    for(const [i,pack] of packs.entries()){
      const {rid}=await invoke(pack,'valid',{stream:i===1});
      await assertDedicated(pack,rid);
      assert.equal(await sql(`SELECT extract(epoch FROM expires_at-starts_at)::integer AS result
        FROM entitlements WHERE id=$1`,[pack.fulfillment.entitlementId]),offer.plans[i].duration);
      assert.equal((await order(pack.order.orderId)).priceAmount,pack.order.priceAmount);
    }
    counts.push(await readStock());
    assert.deepEqual(await fingerprint(),stable);
    for(const field of [p=>p.order.orderId,p=>p.payment.paymentId,p=>p.fulfillment.entitlementId,p=>p.order.allowanceId,
      p=>p.fulfillment.keyId,p=>p.event.transactionId]) assert.equal(new Set(packs.map(field)).size,3);
    await report('G02',{counts:[[5,5,5],[4,4,4],[3,3,3],[2,2,2],[2,2,2]],posts:3},
      {counts,posts:mock.posts.length-beforePosts},
      {stock:counts,afterFulfillment,orders:orders.map(o=>o.orderId),allowances:orders.map(o=>o.allowanceId)});
  });

  await t.test('G03 aliases share overlapping stock and retain historical allowance ownership',async()=>{
    const who=await createCustomer('Alias buyer'),other=await createCustomer('Other alias buyer');
    const offer=await offering('G_ALIAS',[120,300]);
    const a=await source(offer,'shared-unit'),alias=await source(offer,'shared-unit'),b=await source(offer,'second-unit');
    assert.equal(a.allowanceId,alias.allowanceId);
    assert.notEqual(a.allowanceId,b.allowanceId);
    const read=()=>Promise.all(offer.plans.map(stock));
    const counts=[await read()];
    const reservation=await checkout(who,offer.plans[0],'alias-hold');
    counts.push(await read());
    await h.cancel(reservation);
    counts.push(await read());
    const bought=await checkout(who,offer.plans[1],'alias-purchase');
    await fulfill(bought,offer);
    const second=await checkout(other,offer.plans[0],'alias-other');
    assert.notEqual(bought.allowanceId,second.allowanceId);
    assert.equal((await checkout(other,offer.plans[1],'alias-blocked')).outcome,'OUT_OF_STOCK');
    await h.cancel(second);
    counts.push(await read());
    const publicStock=(await admin('GET','/plans/'+offer.plans[0].id+'/inventory')).stockQuantity;
    await report('G03',{counts:[[2,2],[1,1],[2,2],[1,1]],publicStock:0},{counts,publicStock},
      {stock:counts,physicalUnits:2,aliases:2});
  });

  await t.test('G04 real checkout contenders leave one paid winner and a stable replay',async()=>{
    const [a,b]=await Promise.all([createCustomer('Contender A'),createCustomer('Contender B')]);
    const offer=await offering('G_LAST',[120,300]);
    await source(offer,'last-physical-unit');
    const barrier=await owner.connect(),attempts=[],blocked=[];
    try {
      await barrier.query('BEGIN');
      await barrier.query('SELECT pg_advisory_xact_lock(725190133)');
      let blocker=barrier.processID;
      for(const [index,who] of [a,b].entries()){
        const pending=checkout(who,offer.plans[index],'contended');
        pending.catch(()=>{});
        attempts.push(pending);
        blocker=await lockWait('SELECT public.commerce_checkout_fixture%',blocker);
        blocked.push(blocker);
      }
      await barrier.query('COMMIT');
      const [winner,loser]=await Promise.all(attempts);
      assert.equal(winner.outcome,'RESERVED');
      assert.equal(loser.outcome,'OUT_OF_STOCK');
      assert.equal(loser.orderId,undefined);
      const replay=await checkout(a,offer.plans[0],'contended');
      assert.equal(replay.orderId,winner.orderId);
      assert.equal(replay.paymentDeadline,winner.paymentDeadline);
      await assert.rejects(checkout(a,offer.plans[1],'contended'),{code:'23505'});
      const pack=await fulfill(winner,offer);
      assert.equal(pack.order.customerId,a);
      const {rid}=await invoke(pack);
      await assertDedicated(pack,rid);
      const claims=await sql('SELECT count(*)::integer AS result FROM commerce_orders WHERE allowance_id=$1 AND claim_state=$2',
        [winner.allowanceId,'ALLOCATED']);
      await report('G04',{waiting:2,claims:1,loser:'OUT_OF_STOCK'}, {waiting:blocked.length,claims,loser:loser.outcome},
        {postgresWaitPids:blocked,order:winner.orderId,deadline:winner.paymentDeadline});
    } finally {
      await barrier.query('ROLLBACK');barrier.release();
      await Promise.allSettled(attempts);
    }
  });

  await t.test('G05 worker releases unpaid inventory and quarantines uncertain exposure',async()=>{
    const {ReservationExpirationWorker,fixtureExpirationProcessor}=await import('../dist/commerce/expiration-worker.js');
    const who=await createCustomer('Reservation expiry customer');
    const offer=await offering('G_EXPIRE'),[plan]=offer.plans;
    for(let i=0;i<3;i++) await source(offer,'expiration-'+i);
    const start=await stock(plan);
    await setHold(3);
    const worker=new ReservationExpirationWorker(fixtureExpirationProcessor(fixture),{intervalMs:100,batchSize:25});
    try {
      const clean=await checkout(who,plan,'unpaid');
      const exposed=await checkout(who,plan,'possible-payment');
      const disabled=await checkout(who,plan,'disabled-while-held');
      const evidence=await authorize(exposed);
      await admin('POST','/sources/'+disabled.sourceId+'/disable',{},201);
      assert.equal((await order(clean.orderId)).claimState,'RESERVED');
      assert.equal(clean.holdSeconds,3);
      const held=await stock(plan);
      worker.start();
      await waitFor(async()=>(await order(clean.orderId)).status==='EXPIRED'&&
        (await order(exposed.orderId)).claimState==='QUARANTINED'&&
        (await order(disabled.orderId)).status==='EXPIRED','reservation expiry and payment quarantine');
      const expired=await stock(plan);
      await protect('commerce_reconcile_fixture($1,$2,$3)',[exposed.orderId,exposed.claimGeneration,evidence.attemptId]);
      const released=await stock(plan);
      await protect('commerce_expire_fixture($1)',[100]);
      assert.equal(await stock(plan),released);
      await report('G05',[3,0,1,2],[start,held,expired,released],{stock:[start,held,expired,released],worker:true});
    } finally {await worker.stop();await setHold(600);}
  });

  await t.test('G06 duplicate, invalid and delayed payments preserve a single purchased result',async()=>{
    const who=await createCustomer('Payment customer'),other=await createCustomer('Other payment customer');
    const offer=await offering('G_PAYMENT'),[plan]=offer.plans;
    for(let i=0;i<3;i++) await source(offer,'payment-unit-'+i);
    const reserved=await checkout(who,plan,'verified-twice');
    const first=await authorize(reserved);
    await assert.rejects(verify({...first,customerId:other}),{code:'P0002'});
    await assert.rejects(verify({...first,succeededAt:iso(60)}),{code:'22023'});
    for(const [field,wanted] of [[{amount:'1'},'PRICE_MISMATCH'],[{currency:'USD'},'CURRENCY_MISMATCH']]){
      const rejected=await payments().accept({...first,...field,eventId:randomUUID(),transactionId:randomUUID()});
      assert.equal(rejected.payment.exception,wanted);
      assert.equal(rejected.fulfillment,null);
    }
    await delay(30);
    const results=await Promise.all([payments().accept(first),payments().accept(first)]);
    assert.equal(results[0].payment.paymentId,results[1].payment.paymentId);
    const extra=await payments().accept({...first,eventId:randomUUID(),transactionId:randomUUID()});
    assert.equal(extra.payment.exception,'ADDITIONAL_PAYMENT');
    assert.equal(extra.fulfillment,null);
    const second=await checkout(other,plan,'other-order');
    const secondEvent=await authorize(second);
    await assert.rejects(verify({...secondEvent,transactionId:first.transactionId}),{code:'23505'});
    const contested=await checkout(who,plan,'distinct-transactions');
    const contestedEvent=await authorize(contested);
    const contender={...contestedEvent,transactionId:randomUUID(),eventId:randomUUID()};
    const barrier=await owner.connect(),waiters=[],paymentWaitPids=[];
    try {
      await barrier.query('BEGIN');
      await barrier.query('SELECT pg_advisory_xact_lock(725190133)');
      let blocker=barrier.processID;
      for(const e of [contestedEvent,contender]){
        const pending=verify(e);pending.catch(()=>{});waiters.push(pending);
        blocker=await lockWait('SELECT public.commerce_verify_payment_fixture%',blocker);
        paymentWaitPids.push(blocker);
      }
      await barrier.query('COMMIT');
      const [canonical,additional]=await Promise.all(waiters);
      assert.equal(canonical.automaticFulfillment,true);
      assert.equal(additional.exception,'ADDITIONAL_PAYMENT');
      assert.equal((await payments().accept(contestedEvent)).fulfillment.outcome,'FULFILLED');
      assert.equal((await payments().accept(contender)).fulfillment,null);
      assert.equal(await sql('SELECT count(*)::integer AS result FROM commerce_fulfillments WHERE order_id=$1',[contested.orderId]),1);
    } finally {
      await barrier.query('ROLLBACK');barrier.release();
      await Promise.allSettled(waiters);
    }
    const rows=await sql('SELECT count(*)::integer AS result FROM commerce_fulfillments WHERE order_id=$1',[reserved.orderId]);
    const anchored=await sql(`SELECT e.starts_at=p.succeeded_at AND p.received_at>p.succeeded_at AS result FROM
      commerce_fulfillments f JOIN entitlements e ON e.id=f.entitlement_id
      JOIN commerce_payment_facts p ON p.id=f.payment_id WHERE f.order_id=$1`,[reserved.orderId]);
    const resale=await offering('G_LATE_PAYMENT'),[resalePlan]=resale.plans;
    await source(resale,'released-then-reallocated');
    const released=await checkout(who,resalePlan,'original-released-order');
    const delayed=await authorize(released);
    await h.cancel(released);
    await protect('commerce_reconcile_fixture($1,$2,$3)',[released.orderId,released.claimGeneration,delayed.attemptId]);
    const fresh=await fulfill(await checkout(other,resalePlan,'new-owner'),resale);
    assert.equal(fresh.order.allowanceId,released.allowanceId);
    const allocation=await admin('GET','/orders/'+fresh.order.orderId+'/allocation');
    const late=await payments().accept(delayed);
    assert.equal(late.payment.exception,'CLAIM_RELEASED');
    assert.equal(late.fulfillment,null);
    assert.equal((await admin('GET','/payments/'+late.payment.paymentId)).reason,'CLAIM_RELEASED');
    const scope='?customerId='+delayed.customerId+'&orderId='+delayed.orderId;
    const obligations=(await admin('GET','/fulfillment/obligations'+scope)).data;
    assert.ok(obligations.some(row=>row.paymentId===late.payment.paymentId && row.fulfillment==='REVIEW' && row.syntheticOnly));
    assert.deepEqual(await admin('GET','/orders/'+fresh.order.orderId+'/allocation'),allocation);
    await report('G06',{fulfillments:1,anchored:true,additional:'ADDITIONAL_PAYMENT'},
      {fulfillments:rows,anchored,additional:extra.payment.exception},
      {order:reserved.orderId,canonicalPayment:results[0].payment.paymentId,lateReleased:late.payment.exception,
        newAllocation:allocation.allocationId,paymentWaitPids});
  });

  await t.test('G07 fulfillment failure preserves payment and a restarted processor completes the original obligation',async()=>{
    const who=await createCustomer('Recoverable fulfillment customer');
    const offer=await offering('G_FULFILL'),[plan]=offer.plans;
    await source(offer,'fulfillment-fault');await source(offer,'healthy-fulfillment');
    const blocked=await checkout(who,plan,'fulfillment-fault');
    const healthy=await checkout(who,plan,'healthy-fulfillment');
    const event=await authorize(blocked);
    await owner.query(`CREATE FUNCTION public.fixture_shop_fulfillment_failure() RETURNS trigger LANGUAGE plpgsql AS
      $$BEGIN
        IF NEW.order_id='${blocked.orderId}' AND NEW.event='FULFILLED' THEN RAISE EXCEPTION 'Synthetic fulfillment event failure'; END IF;
        RETURN NEW;
      END$$;
      CREATE TRIGGER fixture_shop_fulfillment_failure BEFORE INSERT ON commerce_order_events
      FOR EACH ROW EXECUTE FUNCTION public.fixture_shop_fulfillment_failure()`);
    let paymentId,retryAt;
    try {
      const before=await fingerprint(['commerce_fulfillments','source_assignments','entitlements','api_keys','commerce_delivery_keys']);
      const failed=await payments().accept(event);
      assert.equal(failed.fulfillment.outcome,'OUTSTANDING');
      paymentId=failed.payment.paymentId;
      assert.deepEqual(await fingerprint(Object.keys(before)),before);
      assert.equal(await sql("SELECT count(*)::integer AS result FROM commerce_order_events WHERE order_id=$1 AND event='FULFILLED'",[blocked.orderId]),0);
      assert.equal((await order(blocked.orderId)).claimState,'QUARANTINED');
      const outstanding=await admin('GET','/payments/'+paymentId);
      assert.equal(outstanding.fulfillment,'OUTSTANDING');
      assert.equal(outstanding.reason,'LOCAL_FULFILLMENT_FAILED');
      const obligations=(await admin('GET','/fulfillment/obligations')).data;
      assert.ok(obligations.some(x=>x.paymentId===paymentId));
      retryAt=await sql('SELECT next_retry_at::text AS result FROM commerce_fulfillment_retries WHERE payment_id=$1',[paymentId]);
      assert.ok(retryAt);
      assert.equal(await payments().recover(1),0);
      await fulfill(healthy,offer);
      assert.equal(await stock(plan),0);
      assert.equal(await sql('SELECT next_retry_at::text AS result FROM commerce_fulfillment_retries WHERE payment_id=$1',[paymentId]),retryAt);
    } finally {
      await owner.query('DROP TRIGGER fixture_shop_fulfillment_failure ON commerce_order_events; DROP FUNCTION public.fixture_shop_fulfillment_failure()');
    }
    await owner.query('UPDATE commerce_fulfillment_retries SET next_retry_at=clock_timestamp() WHERE payment_id=$1',[paymentId]);
    const restarted=payments();
    assert.equal(await restarted.recover(10),1);
    assert.equal(await restarted.recover(10),0);
    const allocation=await admin('GET','/orders/'+blocked.orderId+'/allocation');
    assert.equal((await order(blocked.orderId)).status,'FULFILLED');
    assert.equal(allocation.allowanceId,blocked.allowanceId);
    const count=await sql('SELECT count(*)::integer AS result FROM commerce_payment_facts WHERE order_id=$1',[blocked.orderId]);
    await report('G07',{paymentFacts:1,stock:0,delivery:'FULFILLED'},
      {paymentFacts:count,stock:await stock(plan),delivery:(await order(blocked.orderId)).status},
      {order:blocked.orderId,paymentId,retryAt,failedWrite:'FULFILLED_EVENT',recoveredAllocation:allocation.allocationId});
  });

  await t.test('G08 controlled reissue replaces an uncertain key on the same allocation',async()=>{
    const who=await createCustomer('Controlled key reissue customer');
    const offer=await offering('G_KEYS'),[plan]=offer.plans;
    await source(offer,'key-delivery-unit');
    const reserved=await checkout(who,plan,'uncertain-key');
    const event=await authorize(reserved);
    let original,replacement,deliveries=0;
    const paid=await payments().accept(event,{customerId:who,receive:async(_meta,key)=>{
      original=key;deliveries++;throw Error('Synthetic acknowledgement lost');
    }});
    assert.ok(original);
    const f=paid.fulfillment;
    assert.equal((await order(reserved.orderId)).fulfillment.delivery,'UNCERTAIN');
    const before=await fingerprint(['commerce_fulfillments','entitlements','commerce_payment_facts','source_assignments']);
    const receiver={customerId:who,receive:async(_meta,key)=>{replacement=key;deliveries++;return true;}};
    await payments().accept(event,receiver);
    assert.equal(replacement,undefined);
    const operation=randomUUID();
    const changed=await payments().reissue(receiver,f.entitlementId,1,operation);
    assert.equal(changed.generation,2);
    assert.equal((await payments().reissue(receiver,f.entitlementId,1,operation)).created,false);
    assert.ok(replacement&&replacement!==original);
    await discover(original,401);
    assert.deepEqual((await discover(replacement)).data.map(x=>x.id),[offer.modelName]);
    await admin('PATCH','/customers/'+who+'/api-keys/'+changed.keyId+'/policy',
      {policyType:'UNIVERSAL',autoSwitch:true},409);
    const universal=await admin('POST','/customers/'+who+'/api-keys',{label:'Additional Universal'});
    assert.equal(universal.policy_type,'UNIVERSAL');
    assert.deepEqual((await discover(universal.apiKey)).data.map(x=>x.id),[offer.modelName]);
    assert.deepEqual(await fingerprint(Object.keys(before)),before);
    await report('G08',{deliveries:2,generation:2,stock:0},{deliveries,generation:changed.generation,stock:await stock(plan)},
      {order:reserved.orderId,entitlement:f.entitlementId,allocation:f.allocationId,originalDenied:true});
  });

  await t.test('G09 Restricted and Universal discovery and admission respect purchased key scopes',async()=>{
    const who=await createCustomer('Multiple rights customer');
    const a=await buy('G_RIGHT_A',who);
    const b=await buy('G_RIGHT_B',who,300);
    await source(b.offer,'overlapping-right');
    const c=await fulfill(await checkout(who,b.offer.plans[0],'overlapping-right-purchase'),b.offer);
    const issued=await admin('POST','/customers/'+who+'/api-keys',{label:'Scoped Universal'});
    const route='/customers/'+who+'/api-keys/'+issued.id+'/policy';
    const update=(preferredEntitlementId,autoSwitch)=>admin('PATCH',route,{policyType:'UNIVERSAL',preferredEntitlementId,autoSwitch});
    const ids=async(key)=>(await discover(key)).data.map(m=>m.id);
    const before=await fingerprint(),posts=mock.posts.length;
    assert.deepEqual(await ids(a.key),[a.offer.modelName]);
    await invoke(a,'valid',{model:b.offer.modelName,status:403});
    await update(a.fulfillment.entitlementId,false);
    assert.deepEqual(await ids(issued.apiKey),[a.offer.modelName]);
    await invoke(a,'valid',{key:issued.apiKey,model:b.offer.modelName,status:403});
    await update(null,true);
    assert.deepEqual(await ids(issued.apiKey),[a.offer.modelName,b.offer.modelName].sort());
    const auto=await invoke(b,'valid',{key:issued.apiKey});
    assert.equal(auto.row.entitlement_id,b.fulfillment.entitlementId);
    await update(c.fulfillment.entitlementId,true);
    const preferred=await invoke(c,'valid',{key:issued.apiKey});
    assert.equal(preferred.row.entitlement_id,c.fulfillment.entitlementId);
    assert.deepEqual(await fingerprint(),before);
    await report('G09',{posts:2,selected:[b.fulfillment.entitlementId,c.fulfillment.entitlementId]},
      {posts:mock.posts.length-posts,selected:[auto.row.entitlement_id,preferred.row.entitlement_id]},
      {restrictedDenied:true,lockedDenied:true,models:await ids(issued.apiKey)});
  });

  await t.test('G10 retired sale version keeps purchased model, amount, duration and allocation',async()=>{
    const pack=await buy('G_RETIRE',undefined,300),[plan]=pack.offer.plans;
    const path='/plans/'+plan.id+'/versions/';
    const old=await admin('GET',path+plan.version);
    const original=await order(pack.order.orderId);
    const newModel=await admin('POST','/products/'+pack.offer.product+'/models',
      {publicModelId:'g_retire-new-model',protocol:'OPENAI_RESPONSES'});
    await admin('PATCH','/products/'+pack.offer.product+'/service-tiers/'+pack.offer.tier,
      {requirements:{requiredCapabilities:['new-synthetic-capability']}});
    const replacement=await h.publish(plan.id,pack.offer.tier,plan.duration,newModel.id,'12345');
    await admin('POST',path+plan.version+'/retire',{});
    const retired=await admin('GET',path+plan.version);
    assert.equal(retired.publication_status,'RETIRED');
    assert.notEqual(replacement.id,plan.version);
    assert.notEqual(replacement.price_amount,old.price_amount);
    assert.deepEqual(retired.model_rights,old.model_rights);
    assert.deepEqual(retired.tier_snapshot,old.tier_snapshot);
    assert.equal(retired.duration_seconds,old.duration_seconds);
    assert.equal(retired.price_amount,old.price_amount);
    assert.deepEqual(await order(pack.order.orderId),original);
    const rejected=await checkout(pack.order.customerId,plan,'try-retired-sale');
    assert.ok(['STALE_PLAN_VERSION','CATALOG_NOT_FOR_NEW_SALE'].includes(rejected.outcome));
    assert.equal(rejected.orderId,undefined);
    assert.deepEqual((await discover(pack.key)).data.map(x=>x.id),[pack.offer.modelName]);
    const {rid}=await invoke(pack);
    const execution=await assertDedicated(pack,rid);
    await report('G10',{version:plan.version,model:pack.offer.modelName,allocation:pack.fulfillment.allocationId},
      {version:execution.plan_version_id,model:execution.public_model,allocation:execution.allocation_id},
      {retiredRejected:rejected.outcome,replacement:replacement.id});
  });

  await t.test('G11 database expiry, key revocation and Source disable prevent new admission',async()=>{
    const who=await createCustomer('Expiry and containment customer');
    const fleeting=await buy('G_SHORT',who,4);
    const universal=await admin('POST','/customers/'+who+'/api-keys',{label:'Expiry observer'});
    assert.deepEqual((await discover(fleeting.key)).data.map(m=>m.id),[fleeting.offer.modelName]);
    await owner.query(`SELECT pg_sleep(greatest(0,extract(epoch FROM expires_at-clock_timestamp())))
      FROM entitlements WHERE id=$1`,[fleeting.fulfillment.entitlementId]);
    await discover(fleeting.key,401);
    assert.deepEqual((await discover(universal.apiKey)).data,[]);
    await invoke(fleeting,'valid',{key:universal.apiKey,status:403});
    const disabled=await buy('G_DISABLED',who);
    const alternativeOffer=disabled.offer;
    await source(alternativeOffer,'already-purchased-fallback');
    const alternative=await fulfill(await checkout(who,alternativeOffer.plans[0],'already-purchased-fallback'),alternativeOffer);
    const before=mock.posts.length,release=mock.hold();
    const running=invoke(disabled,'held');
    running.catch(()=>{});
    try {
      await waitFor(()=>mock.posts.length===before+1,'mock POST before Source disable');
      await admin('POST','/sources/'+disabled.order.sourceId+'/disable',{});
      assert.equal(mock.posts.at(-1).sourceId,disabled.order.sourceId);
    } finally {release();}
    const inFlight=await running;
    assert.equal(inFlight.row.status,'completed');
    assert.equal(inFlight.row.allocation_id,disabled.fulfillment.allocationId);
    assert.deepEqual((await discover(disabled.key)).data,[]);
    await invoke(disabled,'valid',{status:403});
    const alt=await invoke(alternative,'valid',{key:universal.apiKey});
    assert.equal(alt.row.allocation_id,alternative.fulfillment.allocationId);
    assert.deepEqual(await outcome(inFlight.rid),inFlight.row);
    await admin('POST','/customers/'+who+'/api-keys/'+alternative.fulfillment.keyId+'/revoke',{});
    await discover(alternative.key,401);
    const profile=await sql('SELECT profile_id AS result FROM commerce_fulfillments WHERE id=$1',[alternative.fulfillment.allocationId]);
    await admin('POST','/sources/'+alternative.order.sourceId+'/profiles/'+profile+'/review',
      {verdict:'REJECTED',reason:'INCORRECT_DECLARATION'},200);
    assert.deepEqual((await discover(universal.apiKey)).data,[]);
    await invoke(alternative,'valid',{key:universal.apiKey,status:403});
    const ownership=await sql('SELECT count(*)::integer AS result FROM commerce_fulfillments WHERE entitlement_id=ANY($1)',
      [[fleeting.fulfillment.entitlementId,disabled.fulfillment.entitlementId,alternative.fulfillment.entitlementId]]);
    await report('G11',{ownership:3,expiredStock:0,disabledStock:0},
      {ownership,expiredStock:await stock(fleeting.offer.plans[0]),disabledStock:await stock(disabled.offer.plans[0])},
      {expiredDenied:true,revokedDenied:true,rejectedProfileDenied:true,fallback:alt.row.allocation_id,inFlightOnOriginalAllocation:true});
  });

  await t.test('G12 real JSON and incremental SSE preserve status and exact or nullable Usage',async()=>{
    const pack=await buy('G_PROTOCOL');
    const stable=await fingerprint(),posts=mock.posts.length;
    const {ConfigService}=await import('@nestjs/config');
    const maxBody=h.ordinary.get(ConfigService).getOrThrow('BODY_LIMIT_BYTES');
    const gatewayUrl=await h.isolated.getUrl();
    await h.json(gatewayUrl,'POST','/v1/responses',pack.key,{model:[],input:'valid'},400);
    await h.json(gatewayUrl,'POST','/v1/responses',pack.key,{model:pack.offer.modelName,input:'x'.repeat(maxBody+1)},413);
    const cases=[
      ['valid',false,'completed','valid','1550'],['valid',true,'completed','valid','1550'],
      ['failed',false,'failed','valid','1550'],['incomplete',false,'incomplete','valid','1550'],
      ['cancel',true,'cancelled','incomplete',null],['timeout',false,'timeout','incomplete',null],
      ['interrupted',true,'incomplete','incomplete',null],['conflict',true,'completed','conflicting',null],
      ['missing',false,'completed','missing',null],['invalid',false,'completed','invalid',null],
      ['zero',false,'completed','valid','0'],
    ];
    const expected=[],actual=[];
    for(const [mode,stream,status,quality,total] of cases){
      const {rid}=await invoke(pack,mode,{stream,status:mode==='timeout'?504:200});
      const evidence=(await assertDedicated(pack,rid)).observed_outcome;
      expected.push([mode,status,quality,total]);
      actual.push([mode,evidence.status,evidence.usage_state,evidence.total_tokens]);
      if(total==='1550') assert.deepEqual([evidence.input_tokens,evidence.output_tokens],['1200','350']);
    }
    assert.deepEqual(await fingerprint(),stable);
    assert.equal(mock.posts.length-posts,cases.length);
    await report('G12',expected,actual,{posts:cases.length,incremental:true,bodyBound:maxBody});
  });

  await t.test('G13 upstream quota response does not retry, allocate a substitute or affect inventory',async()=>{
    const pack=await buy('G_QUOTA'),[plan]=pack.offer.plans;
    await source(pack.offer,'available-but-unpurchased-quota-alternative');
    const before=await fingerprint(),posts=mock.posts.length,initial=await stock(plan);
    const {rid}=await invoke(pack,'quota',{status:429});
    const result=await assertDedicated(pack,rid);
    assert.equal(result.outcome_reason,'UPSTREAM_FAILED');
    assert.equal(result.http_status,429);
    assert.equal(result.total_tokens,null);
    assert.deepEqual(await fingerprint(),before);
    await report('G13',{posts:1,stock:[1,1],status:'failed',tokens:null},
      {posts:mock.posts.length-posts,stock:[initial,await stock(plan)],status:result.status,tokens:result.total_tokens},
      {stock:[initial,await stock(plan)],allocation:result.allocation_id,upstreamHttpStatus:result.http_status});
  });

  const bodyDigest=digest('transaction-scoped synthetic observation');
  async function admit(pack,timeout) {
    const identity=[randomUUID(),randomUUID(),randomUUID()];
    const accepted=await protect('subscription_admit_fixture($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
      [...identity,pack.order.customerId,pack.fulfillment.keyId,pack.offer.modelName,bodyDigest,false,timeout,[endpoint],false]);
    assert.equal(accepted.requestId,identity[0]);
    return identity;
  }
  const dispatch=(ids)=>fixture.query('SELECT * FROM public.subscription_dispatch_fixture($1,$2,$3,$4,$5)',
    [...ids,bodyDigest,[endpoint]]);
  const waitDeadline=id=>owner.query(`SELECT pg_sleep(greatest(0,extract(epoch FROM deadline-clock_timestamp())))
    FROM subscription_executions WHERE request_id=$1`,[id]);

  await t.test('G14 process interruption, contended transport and metadata failures remain tied to the same purchase',async()=>{
    const pack=await buy('G_CRASH');
    const {SubscriptionRecovery}=await import('../dist/usage/subscription-recovery.js');
    const {SubscriptionMonitoring}=await import('../dist/usage/subscription-monitoring.js');
    const {ProviderService}=await import('../dist/provider/provider.module.js');
    const {SourceCredentials}=await import('../dist/sources/credentials.js');
    const {UpstreamPolicy}=await import('../dist/sources/upstream-policy.js');
    const {GatewayTransport}=await import('../dist/gateway/transport.js');
    const {EventEmitter}=require('node:events');
    const stable=await fingerprint(),posts=mock.posts.length,crashed=[];
    for(const stage of ['admission','dispatch','outcome']){
      const child=fork(require.resolve('./subscription-interruption-child.cjs'),{stdio:['ignore','ignore','ignore','ipc']});
      const exit=once(child,'exit');
      try {
        child.send({url:h.connectUrl('commerce_fixture'),identity:{clientId:pack.order.customerId,apiKeyId:pack.fulfillment.keyId},
          model:pack.offer.modelName,endpoint,stage});
        const [message]=await Promise.race([once(child,'message',{signal:AbortSignal.timeout(10000)}),exit]);
        assert.ok(message?.requestId,'Child checkpoint '+stage);
        crashed.push(message.requestId);
      } finally {child.kill('SIGKILL');await exit;}
    }
    for(const id of crashed) await waitDeadline(id);
    const worker=()=>new SubscriptionRecovery(fixture,60000,100);
    await worker().runOnce();
    const reasons=[];
    for(const id of crashed){
      const row=await outcome(id);
      reasons.push(row.outcome_reason);
      assert.equal(row.allocation_id,pack.fulfillment.allocationId);
    }
    assert.equal(mock.posts.length-posts,1);

    const ids=await admit(pack,10000);
    const policy=new UpstreamPolicy(),provider=new ProviderService(new SourceCredentials(),policy);
    const contenders=[],pids=[];
    const barrier=await owner.connect();
    let grants=0;
    class JsonSink extends EventEmitter {
      setHeader(){}
      status(){return this;}
      json(){this.writableEnded=true;}
    }
    try {
      await barrier.query('BEGIN');
      await barrier.query('SELECT pg_advisory_xact_lock(725190133)');
      const transport=new GatewayTransport(provider,{claim:async ref=>{
        const {rows:[row]}=await dispatch(ids);
        if(!row) throw Error('Single-use dispatch denied');
        grants++;
        return {...ref,source:row,deadline:row.deadline.getTime(),publicModel:row.public_model,upstreamModel:row.upstream_model,
          observation:{processId:ids[2],dispatchId:row.dispatch_id}};
      }},new SubscriptionMonitoring(fixture));
      let blocker=barrier.processID;
      for(let i=0;i<2;i++){
        const pending=transport.forward({requestId:ids[0],executionId:ids[1]},
          {model:pack.offer.modelName,input:'valid'},new JsonSink());
        pending.catch(()=>{});contenders.push(pending);
        blocker=await lockWait('SELECT * FROM public.subscription_dispatch_fixture%',blocker);
        pids.push(blocker);
      }
      await barrier.query('COMMIT');
      const settled=await Promise.allSettled(contenders);
      const done=settled.filter(x=>x.status==='fulfilled');
      assert.equal(done.length,1);
      assert.equal(done[0].value.monitoringDelivered,true);
      assert.match(settled.find(x=>x.status==='rejected').reason.message,/Single-use dispatch denied/);
      assert.equal((await outcome(ids[0])).allocation_id,pack.fulfillment.allocationId);
      assert.equal((await outcome(ids[0])).observed_outcome.total_tokens,'1550');
      assert.deepEqual(await sql(`SELECT jsonb_build_array(
        (SELECT count(*) FROM subscription_execution_outcomes WHERE request_id=$1),
        (SELECT count(*) FROM subscription_execution_finalizations WHERE request_id=$1)) AS result`,[ids[0]]),[1,1]);
    } finally {
      await barrier.query('ROLLBACK');barrier.release();
      await Promise.allSettled(contenders);
    }
    const unhealthy=await admit(pack,300),healthy=await admit(pack,300);
    await waitDeadline(healthy[0]);
    await owner.query(`CREATE FUNCTION public.fixture_shop_execution_failure() RETURNS trigger LANGUAGE plpgsql AS
      $$BEGIN IF NEW.id='${unhealthy[0]}' THEN RAISE EXCEPTION 'Synthetic execution write failure'; END IF; RETURN NEW; END$$;
      CREATE TRIGGER fixture_shop_execution_failure BEFORE UPDATE ON api_requests
      FOR EACH ROW EXECUTE FUNCTION public.fixture_shop_execution_failure()`);
    let schedule;
    try {
      await worker().runOnce();
      const blocked=await outcome(unhealthy[0]);
      schedule=blocked.retry_at;
      assert.equal(blocked.recovery_failures,1);
      assert.ok(schedule);
      assert.equal((await outcome(healthy[0])).status,'timeout');
      await worker().runOnce();
      assert.equal((await outcome(unhealthy[0])).retry_at,schedule);
    } finally {
      await owner.query('DROP TRIGGER fixture_shop_execution_failure ON api_requests; DROP FUNCTION public.fixture_shop_execution_failure()');
    }
    await owner.query('UPDATE subscription_execution_retries SET retry_at=clock_timestamp() WHERE request_id=$1',[unhealthy[0]]);
    await worker().runOnce();
    assert.equal((await outcome(unhealthy[0])).status,'timeout');
    assert.deepEqual(await fingerprint(),stable);
    await report('G14',{reasons:['DEADLINE_EXCEEDED_BEFORE_DISPATCH','EXECUTION_OUTCOME_UNKNOWN','TERMINAL_COMPLETED'],
      grants:1,posts:2},{reasons,grants,posts:mock.posts.length-posts},
      {postgresWaitPids:pids,processInterruptions:3,outcome:1,finalizations:1,recoveryPosts:0,retrySchedule:schedule});
  });

  await t.test('G15 Customer isolation and Admin trace expose late evidence without rewriting history',async()=>{
    const ownerA=await createCustomer('Usage customer A');
    const a=await buy('G_TRACE_A',ownerA),b=await buy('G_TRACE_B');
    const extra=await admin('POST','/customers/'+ownerA+'/api-keys',{label:'Second key for the same customer'});
    const stable=await fingerprint();
    const [ra,rb,rc]=[await invoke(a),await invoke(b),await invoke(a,'valid',{key:extra.apiKey})];
    const ids=await admit(a,1000);
    const {rows:[intent]}=await dispatch(ids);
    assert.ok(intent.dispatch_id);
    const initialPosts=mock.posts.length;
    await waitDeadline(ids[0]);
    assert.equal(await recover(ids[0]),true);
    const unknown=await outcome(ids[0]);
    assert.equal(unknown.outcome_reason,'EXECUTION_OUTCOME_UNKNOWN');
    assert.equal(await protect('subscription_record_fixture($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
      [...ids,intent.dispatch_id,'completed','TERMINAL_COMPLETED',200,20,'valid','1200','350','1550']),true);
    const late=await adminExecution(ids[0]);
    const lateUsage=(await admin('GET','/customers/'+ownerA+'/usage')).data.find(x=>x.id===ids[0]);
    assert.deepEqual(lateUsage.observed_outcome,late.observed_outcome);
    assert.equal(late.observed_outcome.late,true);
    assert.equal(late.observed_outcome.applied_to_request,false);
    assert.equal(late.observed_outcome.total_tokens,'1550');
    assert.deepEqual({...await outcome(ids[0]),late_evidence:false,observed_outcome:null},unknown);
    const usageA=(await customerUsage(a.key)).data.map(row=>row.id).sort();
    const usageB=(await customerUsage(b.key)).data.map(row=>row.id);
    assert.deepEqual(usageA,[ra.rid,rc.rid,ids[0]].sort());
    assert.deepEqual(usageB,[rb.rid]);
    const seen=(await admin('GET','/usage?limit=100')).data;
    assert.ok([ra.rid,rb.rid,rc.rid,ids[0]].every(id=>seen.some(row=>row.id===id)));
    const o=await order(a.order.orderId),p=await admin('GET','/payments/'+a.payment.paymentId);
    const f=await admin('GET','/orders/'+a.order.orderId+'/allocation'),x=await adminExecution(ra.rid);
    assert.equal(p.orderId,o.orderId);
    assert.equal(f.allocationId,x.allocation_id);
    assert.equal(f.entitlementId,x.entitlement_id);
    assert.equal(x.customer_id,ownerA);
    assert.equal(x.source_id,o.sourceId);
    assert.equal(x.key_id,a.fulfillment.keyId);
    assert.equal(x.observed_outcome.applied_to_request,true);
    assert.equal(mock.posts.length-initialPosts,0);
    assert.deepEqual(await fingerprint(),stable);
    await report('G15',{usageA:3,usageB:1,lateApplied:false,status:'incomplete',tokens:null},
      {usageA:usageA.length,usageB:usageB.length,lateApplied:late.observed_outcome.applied_to_request,status:late.status,tokens:late.total_tokens},
      {order:o.orderId,payment:a.payment.paymentId,allocation:x.allocation_id,entitlement:x.entitlement_id,
        source:x.source_id,key:x.key_id,request:ra.rid,execution:x.execution_id,lateRequest:ids[0]});
  });

  await t.test('G16 ordinary Gateway remains authenticated maintenance with fulfilled synthetic subscriptions present',async()=>{
    const pack=await buy('G_BOUNDARY');
    const {FixtureExecution}=await import('../dist/gateway/fixture-execution.js');
    const {SubscriptionRecovery}=await import('../dist/usage/subscription-recovery.js');
    const {ModulesContainer}=await import('@nestjs/core');
    const modules=[...h.ordinary.get(ModulesContainer).values()];
    assert.equal(modules.some(module=>module.providers.has(FixtureExecution)||module.providers.has(SubscriptionRecovery)),false);
    const tables=[...inventoryFacts,'api_requests','subscription_executions','subscription_execution_outcomes',
      'subscription_execution_finalizations'];
    const stable=await fingerprint(tables),posts=mock.posts.length;
    const body={model:pack.offer.modelName,input:'valid'};
    const checks=[];
    for(const [method,path,data] of [['GET','/v1/models',undefined],['POST','/v1/responses',body]]){
      for(const [key,status] of [[pack.key,503],[null,401],['invalid-synthetic-key',401]]){
        const result=await h.request(h.ordinaryUrl,method,path,key,data);
        assert.equal(result.status,status);
        await result.json();
        checks.push(result.status);
      }
    }
    assert.ok((await h.json(h.ordinaryUrl,'GET','/api/usage',pack.key,undefined,200)).data);
    assert.equal((await order(pack.order.orderId)).status,'FULFILLED');
    await admin('POST','/customers/'+pack.order.customerId+'/entitlements/'+pack.fulfillment.entitlementId+'/activate',{},503);
    await admin('POST','/customers/'+pack.order.customerId+'/sources/import-and-assign',{},503);
    const scoped=await fixture.connect();
    try {
      await scoped.query('BEGIN');
      await scoped.query("SELECT set_config('tns.customer_id',$1,true)",[pack.order.customerId]);
      await assert.rejects(scoped.query('INSERT INTO entitlements DEFAULT VALUES'),{code:'42501'});
    } finally {await scoped.query('ROLLBACK');scoped.release();}
    assert.deepEqual(await fingerprint(tables),stable);
    await report('G16',{statuses:[503,401,401,503,401,401],posts:0},{statuses:checks,posts:mock.posts.length-posts},
      {successfulSyntheticAllocation:pack.fulfillment.allocationId,ordinaryFixtureProviders:false});
  });
});
