const fs=require('node:fs/promises');
const {join}=require('node:path');
const {randomUUID}=require('node:crypto');
const dotenv=require('dotenv');
const {Pool}=require('pg');
const root=join(__dirname,'..');
const environmentRoot=join(root,'..');
async function main(){
  const env=dotenv.parse(await fs.readFile(join(environmentRoot,'.env'),'utf8'));
  const adminEnv=dotenv.parse(await fs.readFile(join(environmentRoot,'.env.admin'),'utf8'));
  const {databaseOptions,migrationOptions}=await import('../dist/database/connection.js');
  const runtime=new Pool(databaseOptions(env.DATABASE_URL)),admin=new Pool(migrationOptions({...env,...adminEnv}));
  runtime.on('error',()=>{});admin.on('error',()=>{});
  const checks=[],probe='gateway_privilege_probe_'+randomUUID().replaceAll('-','');
  const check=(name,ok)=>{checks.push({check:name,status:ok?'PASS':'FAIL'});if(!ok)throw new Error('Privilege check failed');console.log('PASS: '+name);};
  let created=false;
  try{
    const c=await runtime.connect();try{
      check('Runtime login has verified TLS',c.connection.stream.encrypted===true&&c.connection.stream.authorized===true);
      const flags=(await c.query(`SELECT r.rolname='gateway_runtime' AS expected_login,
        NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls OR r.rolinherit) AS restricted_flags,
        NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member=r.oid) AS no_memberships,
        NOT pg_has_role(current_user,'neon_superuser','MEMBER') AS no_neon_superuser,
        NOT EXISTS (SELECT 1 FROM pg_class WHERE relowner=r.oid) AND NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspowner=r.oid)
          AND NOT EXISTS (SELECT 1 FROM pg_database WHERE datdba=r.oid) AS no_ownership,
        NOT has_database_privilege(current_user,current_database(),'CREATE') AS no_database_create,
        NOT has_database_privilege(current_user,current_database(),'TEMP') AS no_temp,
        NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname<>'information_schema'
          AND has_schema_privilege(current_user,oid,'CREATE')) AS no_schema_create
        FROM pg_roles r WHERE rolname=current_user`)).rows[0];
      for(const [name,ok] of Object.entries(flags))check(name,ok);
      const {validateGatewayPrivileges}=await import('../dist/admin/privileges.js');
      await validateGatewayPrivileges(c);
      check('Effective project ACLs match the runtime role',true);
      await c.query('SELECT 1 FROM clients LIMIT 1');await c.query('SELECT id,key_hash FROM api_keys LIMIT 1');await c.query('SELECT 1 FROM schema_migrations LIMIT 1');
      check('Authentication and startup reads permitted',true);
    }finally{c.release();}
    await admin.query(`CREATE TABLE public.${probe} (id integer)`);created=true;
    for(const [name,sql] of [
      ['CREATE SCHEMA denied',`CREATE SCHEMA ${probe}`],
      ['CREATE TABLE denied',`CREATE TABLE public.${probe}_new (id integer)`],
      ['CREATE TEMP TABLE denied',`CREATE TEMP TABLE ${probe}_temp (id integer)`],
      ['ALTER TABLE denied',`ALTER TABLE public.${probe} ADD COLUMN forbidden text`],
      ['DROP TABLE denied',`DROP TABLE public.${probe}`],
      ['Client modification denied','UPDATE clients SET active=active WHERE false'],
      ['API key modification denied','UPDATE api_keys SET active=active WHERE false'],
      ['Legacy unbilled admission denied','SELECT public.admit_request(NULL,NULL,NULL,NULL,NULL,NULL,NULL)'],
      ['Legacy billing admission denied','SELECT public.billing_admit(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)'],
      ['Legacy billing claim denied','SELECT public.billing_claim(NULL,NULL)'],
      ['Legacy recovery denied','SELECT public.billing_recover(1)'],
      ['Source credential SELECT denied','SELECT credential FROM sources'],
      ['Direct request INSERT denied','INSERT INTO api_requests(id) VALUES(NULL)'],
      ['Direct request UPDATE denied','UPDATE api_requests SET billing_status=billing_status WHERE false'],
      ['Direct financial UPDATE denied','UPDATE entitlements SET balance_units=balance_units WHERE false'],
      ['Evidence SELECT denied','SELECT * FROM billing_evidence'],
      ['Resolution SELECT denied','SELECT * FROM billing_resolutions'],
      ['Billing attribution SELECT denied','SELECT entitlement_id FROM request_billing'],
      ['Conflict resolution denied','SELECT public.billing_resolve(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)'],
      ['Manual reconciliation denied','SELECT public.billing_resolve(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)'],
      ['Usage DELETE denied','DELETE FROM api_requests WHERE false'],
      ['Migration ledger modification denied','UPDATE schema_migrations SET version=version WHERE false'],
      ['SET ROLE neon_superuser denied','SET ROLE neon_superuser'],
      ['SET ROLE pg_database_owner denied','SET ROLE pg_database_owner']
    ]){
      const c=await runtime.connect();let denied=false;
      try{await c.query('BEGIN');await c.query("SET LOCAL lock_timeout='2s'");try{await c.query(sql);}catch(e){
        // Neon pooler rejects privileged role changes before PostgreSQL does.
        denied=e.code==='42501'||(sql.startsWith('SET ROLE ')&&e.code==='XX000'&&e.message==='It is not allowed to change role to '+sql.slice(9));
      }}
      finally{await c.query('ROLLBACK');c.release();}
      check(name,denied);
    }
    const destructive=(await runtime.query(`SELECT has_table_privilege(current_user,'api_requests','TRUNCATE') AS truncate,
      has_table_privilege(current_user,'api_requests','TRIGGER') AS trigger,
      has_table_privilege(current_user,'api_requests','REFERENCES') AS references,
      has_column_privilege(current_user,'api_requests','id','UPDATE') AS update_id,
      has_column_privilege(current_user,'api_requests','created_at','INSERT') AS insert_timestamp`)).rows[0];
    check('No unnecessary table/column privileges',Object.values(destructive).every(v=>!v));
    const sequences=(await runtime.query(`SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE c.relkind='S' AND n.nspname='public' AND (has_sequence_privilege(current_user,c.oid,'USAGE') OR has_sequence_privilege(current_user,c.oid,'UPDATE'))`)).rows[0].n;
    check('No sequence privileges granted',sequences===0);
  }finally{
    if(created)await admin.query(`DROP TABLE public.${probe}`);
    await runtime.end();await admin.end();
    await fs.mkdir(join(root,'.test-data'),{recursive:true});
    await fs.writeFile(join(root,'.test-data','runtime-privileges-latest.json'),JSON.stringify({verifiedAt:new Date().toISOString(),checks},null,2)+'\n');
  }
}
main().catch(()=>{console.error('Runtime privilege verification failed; raw connection details withheld.');process.exitCode=1;});
