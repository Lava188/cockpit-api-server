// Real process crash probe. Receives only synthetic local fixture identity over IPC.
process.on('message',async ({identity,stage,model='public-model'})=>{
 try {
  const {Pool}=require('pg');const pool=new Pool({connectionString:process.env.DATABASE_URL});
  const {ConfigService}=await import('@nestjs/config');
  const {validateConfig}=await import('../dist/config.js');
  const {BillingService}=await import('../dist/billing/billing.js');
  const {UpstreamPolicy}=await import('../dist/sources/upstream-policy.js');
  const billing=new BillingService({pool},new UpstreamPolicy(),new ConfigService(validateConfig(process.env)));
  const a=await billing.admit(identity,{model,input:'hi',...(stage==='stream'?{stream:true}:{})});
  if(stage!=='admission') await billing.claim(a.admission);
  if(stage==='evidence' || stage==='stream') {
   const {ProviderService}=await import('../dist/provider/provider.module.js');
   const {SourceCredentials}=await import('../dist/sources/credentials.js');
   const provider=new ProviderService(new SourceCredentials(),new UpstreamPolicy());
   const response=await provider.request(a.source,provider.credential(a.source),AbortSignal.timeout(1000),a.body);
   if(stage==='stream') await response.body.getReader().read();
   else await billing.observe(a.admission,(await response.json()).usage,'JSON');
  }
  process.send({requestId:a.admission.request_id});
  // Parent kills this process before its financial cleanup can execute.
 } catch {process.send({error:true});}
});
