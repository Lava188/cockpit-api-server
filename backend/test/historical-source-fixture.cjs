// Trusted owner-only synthetic history setup. Never imported by application code.
// This deliberately does not call the deactivated Source administration service.
const {randomUUID}=require('node:crypto');
async function historicalSource(pool,{raw=process.env.UPSTREAM_API_KEY,models=process.env.ALLOWED_MODELS.split(','),clientId=null,expiresAt=null,status='ACTIVE'}={}) {
  const {SourceCredentials}=await import('../dist/sources/credentials.js');
  const {UpstreamPolicy}=await import('../dist/sources/upstream-policy.js');
  const id=randomUUID(), encrypted=new SourceCredentials().encrypt(raw,id);
  await pool.query(`INSERT INTO public.sources(id,name,provider,base_url,source_type,supported_models,credential,nonce,auth_tag,key_version,fingerprint,expires_at,status)
    VALUES($1,'Historical synthetic Source','mock',$2,'MANUAL',$3,$4,$5,$6,$7,$8,$9,$10)`,
    [id,new UpstreamPolicy().approve(process.env.UPSTREAM_BASE_URL),models,encrypted.credential,encrypted.nonce,encrypted.auth_tag,encrypted.key_version,encrypted.fingerprint,expiresAt,status]);
  let assignmentId=null;
  if(clientId) assignmentId=(await pool.query("INSERT INTO public.source_assignments(id,client_id,source_id,created_by) VALUES($1,$2,$3,'owner-only-historical-fixture') RETURNING id",[randomUUID(),clientId,id])).rows[0].id;
  return {id,assignmentId};
}
module.exports={historicalSource};
