// Read-only preflight for the systemd service; no admin credentials required.
require('dotenv/config');
const {Pool}=require('pg');
async function main(){
  if(process.env.DATABASE_DIRECT_URL)throw new Error('Administrative URL in runtime environment');
  const {databaseOptions}=await import('../dist/database/connection.js');
  const p=new Pool({...databaseOptions(process.env.DATABASE_URL),max:1,statement_timeout:10000});p.on('error',()=>{});
  try{
    const c=await p.connect();try{
      if(!c.connection.stream.encrypted||!c.connection.stream.authorized)throw new Error('Verified TLS required');
      const result=(await c.query(`SELECT rolname='gateway_runtime' AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit)
        AND NOT EXISTS(SELECT 1 FROM pg_auth_members WHERE member=r.oid)
        AND NOT pg_has_role(current_user,'neon_superuser','MEMBER')
        AND NOT EXISTS(SELECT 1 FROM pg_class WHERE relowner=r.oid)
        AND NOT EXISTS(SELECT 1 FROM pg_namespace WHERE nspowner=r.oid)
        AND NOT EXISTS(SELECT 1 FROM pg_database WHERE datdba=r.oid)
        AND NOT has_database_privilege(current_user,current_database(),'CREATE')
        AND NOT has_database_privilege(current_user,current_database(),'TEMP')
        AND NOT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname<>'information_schema' AND has_schema_privilege(current_user,oid,'CREATE'))
        AS restricted FROM pg_roles r WHERE rolname=current_user`)).rows[0];
      if(result?.restricted!==true)throw new Error('Runtime role policy failed');
      const {validateGatewayPrivileges}=await import('../dist/admin/privileges.js');
      await validateGatewayPrivileges(c);
      console.log('Runtime database policy PASS');
    }finally{c.release();}
  }finally{await p.end();}
}
main().catch(()=>{console.error('Runtime database policy FAIL; check restricted credentials, TLS and grants. Details withheld.');process.exitCode=1;});
