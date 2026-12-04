const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {test}=require('node:test');
const {setup,waitFor,iso}=require('./shop-tns-e2e-fixtures.cjs');

test('Source allocation history shows inherited internal grants and independent access state',async t=>{
  process.env.HOST='127.0.0.1';
  process.env.GATEWAY_EXECUTION_MODE='off';
  const endpoint='https://allocation-fixture.invalid/v1';
  const model='fixture-inherited-model';
  const {admin,request,ordinaryUrl,owner,createCustomer}=await setup(t,{
    cockpit:{technical:true,endpoint,model},
  });
  const customer=await createCustomer('Allocation fixture customer');
  const category=await admin('POST','/categories',{name:'Fixture Category',code:'ALLOC_CATEGORY'});
  const product=await admin('POST','/products',{name:'Fixture Product',code:'ALLOC_PRODUCT',categoryId:category.id});
  const tier=await admin('POST','/products/'+product.id+'/service-tiers',{name:'Fixture Tier',code:'ALLOC_TIER'});
  async function publish(duration) {
    const plan=await admin('POST','/products/'+product.id+'/plans',
      {name:'Fixture Plan',code:'ALLOC_PLAN_'+duration,serviceTierId:tier.id,durationSeconds:duration});
    return admin('POST','/plans/'+plan.id+'/versions',
      {serviceTierId:tier.id,priceAmount:'0',currency:'XTR',durationSeconds:duration});
  }
  async function prepareSource() {
    const credential='synthetic-test-'+randomUUID();
    const source=await admin('POST','/sources',{name:'Allocation fixture Source',provider:'fixture',baseUrl:endpoint,
      apiKey:credential,sourceType:'MANUAL',expiresAt:iso(1800)});
    const path='/sources/'+source.id;
    const {identity}=await admin('GET',path+'/profiles');
    // Record the local validation fixture directly. The HTTPS placeholder receives no requests.
    await owner.query(`INSERT INTO public.source_model_observations
      (source_id,revision,attempt,started_at,observed_at,outcome,success_at,models,validated_revision,tested_model,validated_at)
      VALUES($1,$2,$3,now(),now(),'SUCCESS',now(),ARRAY[$4]::text[],$2,$4,now())`,
    [source.id,identity.credentialRevisionId,randomUUID(),model]);
    return {id:source.id,path,revision:identity.credentialRevisionId,credential};
  }
  async function grant(source,version) {
    return admin('POST','/customers/'+customer+'/internal-subscription-grants',{
      planVersionId:version.id,sourceId:source.id,operationReference:'fixture-'+version.id,reason:'Allocation read fixture',
      authorization:{purpose:'OWNER_INTEGRATION_ACCEPTANCE',baseUrl:endpoint,credentialRevisionId:source.revision,
        upstreamModelId:model,expiresAt:iso(900),maxPosts:2,requestBytes:4096,maxOutputTokens:256,
        ownerAuthorization:{basis:'OWNER_CONTROLLED_UPSTREAM',reference:'local-read-fixture',capabilities:['responses'],
          permitsInternalGateway:true,permitsModelDiscovery:true}},
    });
  }
  const source=await prepareSource(), other=await prepareSource();
  const page=(target,suffix='')=>admin('GET',target.path+'/allocations'+suffix);
  assert.deepEqual(await page(source,'?limit=1'),{data:[],total:0,limit:1,offset:0,gatewayExecutionOff:true});
  assert.equal((await admin('GET',source.path)).allocation_state,'NEVER_ASSIGNED');
  assert.equal((await request(ordinaryUrl,'GET','/admin'+source.path+'/allocations')).status,401);
  await admin('GET',source.path+'/allocations?limit=101',undefined,400);
  await admin('GET','/sources/'+randomUUID()+'/allocations',undefined,404);

  const version=await publish(420);
  const issued=await grant(source,version);
  const result=await page(source,'?limit=1');
  const [record]=result.data;
  assert.equal(result.total,1);
  assert.deepEqual([record.allocationId,record.subscriptionId,record.orderId,record.keyId,record.planVersionId],
    [issued.allocationId,issued.entitlementId,issued.orderId,issued.keyId,version.id]);
  assert.deepEqual([record.internalGrant,record.allocationState,record.subscriptionLifecycle,record.keyLifecycle,
    record.assignmentEndedAt,record.accessBlocker],[true,'FULFILLED','ACTIVE','ACTIVE',null,null]);
  assert.equal(record.customerId,customer);
  assert.equal(record.productName,'Fixture Product');
  assert.equal(record.serviceTierName,'Fixture Tier');
  assert.equal(Date.parse(record.expiresAt)-Date.parse(record.startsAt),420000);
  assert.equal(record.fulfilledAt,record.startsAt);
  assert.ok(!JSON.stringify(result).includes(issued.apiKey));
  assert.ok(!JSON.stringify(result).includes(source.credential));
  assert.ok(!('credentialRevisionId' in record) && !('keyHash' in record));
  assert.deepEqual(await page(source,'?limit=1&offset=1'),{data:[],total:1,limit:1,offset:1,gatewayExecutionOff:true});
  assert.equal((await page(other)).total,0);

  const customerPath='/customers/'+customer;
  await admin('POST',customerPath+'/api-keys/'+issued.keyId+'/revoke',{});
  const keyRevoked=(await page(source)).data[0];
  assert.equal(keyRevoked.subscriptionLifecycle,'ACTIVE');
  assert.equal(keyRevoked.keyLifecycle,'REVOKED');
  assert.equal(keyRevoked.accessBlocker,'PACKAGE_KEY_INACTIVE');
  await admin('POST',customerPath+'/entitlements/'+issued.entitlementId+'/revoke',{reason:'Fixture completed'});
  const revoked=(await page(source)).data[0];
  assert.equal(revoked.subscriptionLifecycle,'REVOKED');
  assert.equal(revoked.accessBlocker,'SUBSCRIPTION_INACTIVE');
  assert.equal(revoked.allocationId,issued.allocationId);
  assert.equal(revoked.assignmentEndedAt,null);
  const detail=await admin('GET',source.path);
  assert.equal(detail.allocation_state,'CURRENTLY_ASSIGNED');
  assert.equal(detail.customer_id,customer);
  assert.equal(detail.inventory.allowanceId,null);
  assert.equal(detail.inventory.claim,null);
  await admin('POST',source.path+'/disable',{});
  const lifecycle=await admin('GET',source.path+'/lifecycle');
  assert.equal(lifecycle.enableBlocker,'INTERNAL_HISTORY');
  assert.equal(lifecycle.deleteBlocker,'INTERNAL_HISTORY');
  assert.equal(lifecycle.canRestoreAllocated,false);
  await admin('POST',source.path+'/restore-allocated',{version:lifecycle.version},409);
  await admin('DELETE',source.path,{version:lifecycle.version},409);
  assert.equal((await page(source)).data[0].allocationId,issued.allocationId);

  const short=await grant(other,await publish(1));
  const expired=await waitFor(async()=>{
    const [row]=(await page(other)).data;
    return row.subscriptionLifecycle==='EXPIRED' && row;
  },'expired Source allocation');
  assert.equal(expired.allocationId,short.allocationId);
  assert.equal(expired.keyLifecycle,'EXPIRED');
  assert.equal(expired.assignmentEndedAt,null);
  assert.equal((await admin('GET',other.path)).allocation_state,'CURRENTLY_ASSIGNED');

  const {rows:[privileges]}=await owner.query(`SELECT
    has_function_privilege('source_admin',p.oid,'EXECUTE') AS admin,
    has_function_privilege('source_admin',p.oid,'EXECUTE WITH GRANT OPTION') AS grantable,
    has_function_privilege('gateway_runtime',p.oid,'EXECUTE') AS gateway,
    EXISTS (SELECT 1 FROM aclexplode(p.proacl) WHERE grantee=0) AS public
    FROM pg_proc p WHERE p.oid='public.commerce_source_allocations(uuid,integer,integer)'::regprocedure`);
  assert.deepEqual(privileges,{admin:true,grantable:false,gateway:false,public:false});
});
