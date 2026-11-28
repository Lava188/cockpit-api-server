const {randomUUID,createHash}=require('node:crypto');
const {Pool}=require('pg');
const {EventEmitter}=require('node:events');

class JsonSink extends EventEmitter {
  setHeader() {}
  status() { return this; }
  json() { this.writableEnded=true; }
}

process.once('message',async ({url,identity,model,endpoint,stage})=>{
  const pool=new Pool({connectionString:url,statement_timeout:10000});
  try {
    if(stage==='outcome'){
      const {FixtureExecution}=await import('../dist/gateway/fixture-execution.js');
      const {ProviderService}=await import('../dist/provider/provider.module.js');
      const {SourceCredentials}=await import('../dist/sources/credentials.js');
      const {UpstreamPolicy}=await import('../dist/sources/upstream-policy.js');
      const {SubscriptionMonitoring}=await import('../dist/usage/subscription-monitoring.js');
      const policy=new UpstreamPolicy();
      const monitoring=new SubscriptionMonitoring({query:async(sql,parameters)=>{
        if(sql.includes('subscription_finalize_fixture')){
          process.send({requestId:parameters[0]});
          return new Promise(()=>{});
        }
        return pool.query(sql,parameters);
      }});
      const execution=new FixtureExecution(pool,new ProviderService(new SourceCredentials(),policy),policy,monitoring,2000,1048576);
      const ref=await execution.admit(identity,{model,input:'missing'});
      if(!ref) throw Error('Admission unavailable');
      await execution.forward(ref,new JsonSink());
      throw Error('Observation did not reach finalization');
    }
    const ids=[randomUUID(),randomUUID(),randomUUID()];
    const digest=createHash('sha256').update('synthetic interruption').digest('hex');
    const admission=await pool.query(
      'SELECT public.subscription_admit_fixture($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) admitted',
      [...ids,identity.clientId,identity.apiKeyId,model,digest,false,2000,[endpoint],false]);
    if(!admission.rows[0]?.admitted) throw Error('Admission unavailable');
    if(stage!=='admission'){
      const {rows}=await pool.query('SELECT dispatch_id FROM public.subscription_dispatch_fixture($1,$2,$3,$4,$5)',
        [...ids,digest,[endpoint]]);
      if(!rows[0]?.dispatch_id) throw Error('Dispatch unavailable');
    }
    process.send({requestId:ids[0]});
    // Parent terminates this process after the committed checkpoint is confirmed.
    setInterval(()=>{},1000);
  } catch {
    process.send({failed:true},()=>process.exit(1));
  }
});
