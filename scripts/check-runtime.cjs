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
      const policy={clients:{SELECT:['id','active']},api_keys:{SELECT:['id','client_id','key_hash','active','expires_at','revoked_at']},
        schema_migrations:{SELECT:['version']},api_requests:{SELECT:['id','client_id','api_key_id','endpoint','requested_model','status','http_status','input_tokens','output_tokens','total_tokens','duration_ms','created_at','completed_at'],
          INSERT:['id','client_id','api_key_id','endpoint','requested_model','status'],UPDATE:['status','http_status','duration_ms','input_tokens','output_tokens','total_tokens','completed_at']}};
      const privileges=(await c.query(`SELECT c.relname,a.attname,p.operation,
        has_column_privilege(current_user,c.oid,a.attnum,p.operation) AS allowed
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
        CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('REFERENCES')) p(operation)
        WHERE n.nspname='public' AND c.relname=ANY($1) AND a.attnum>0 AND NOT a.attisdropped`,[Object.keys(policy)])).rows;
      for(const row of privileges)if(row.allowed!==(policy[row.relname][row.operation]?.includes(row.attname)??false))throw new Error('Column privilege mismatch');
      for(const [table,grants] of Object.entries(policy))for(const [operation,columns] of Object.entries(grants))for(const column of columns)
        if(!privileges.some(r=>r.relname===table&&r.attname===column&&r.operation===operation&&r.allowed))throw new Error('Missing required privilege');
      const excessive=(await c.query(`SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        CROSS JOIN (VALUES ('DELETE'),('TRUNCATE'),('TRIGGER')) p(operation)
        WHERE n.nspname='public' AND c.relname=ANY($1) AND has_table_privilege(current_user,c.oid,p.operation)`,[Object.keys(policy)])).rows[0].n;
      if(excessive)throw new Error('Excess table privilege');
      console.log('Runtime database policy PASS');
    }finally{c.release();}
  }finally{await p.end();}
}
main().catch(()=>{console.error('Runtime database policy FAIL; check restricted credentials, TLS and grants. Details withheld.');process.exitCode=1;});
