// Explicit administrative setup for this project's DEVELOPMENT database.
// Keeps passwords/connection strings out of stdout, command arguments and reports.
const fs=require('node:fs/promises');
const {join}=require('node:path');
const {randomBytes}=require('node:crypto');
const dotenv=require('dotenv');
const {Pool}=require('pg');
const root=join(__dirname,'..');
const environmentRoot=join(root,'..');
let stage='local configuration';
async function main(){
  const envPath=join(environmentRoot,'.env'),adminPath=join(environmentRoot,'.env.admin');
  const original=await fs.readFile(envPath,'utf8'),env=dotenv.parse(original);
  let adminText;try{adminText=await fs.readFile(adminPath,'utf8');}catch(e){if(e.code!=='ENOENT')throw e;}
  const adminEnv=adminText ? dotenv.parse(adminText) : {};
  const direct=adminEnv.DATABASE_DIRECT_URL || env.DATABASE_DIRECT_URL;
  if(!direct)throw new Error('Administrative direct URL required');
  const {migrationOptions,databaseOptions}=await import('../dist/database/connection.js');
  const options=migrationOptions({...env,DATABASE_DIRECT_URL:direct});
  const runtime=new URL(env.DATABASE_URL),owner=new URL(direct);
  if(runtime.hostname.replace(/-pooler(?=\.)/,'')!==owner.hostname || runtime.pathname!==owner.pathname)throw new Error('Database mismatch');
  if(!owner.hostname.endsWith('.neon.tech'))throw new Error('This setup is for the configured Neon development database');
  const admin=new Pool(options);admin.on('error',()=>{});
  try{
    stage='role inventory';
    const exists=(await admin.query("SELECT 1 FROM pg_roles WHERE rolname='gateway_runtime'")).rowCount;
    if(exists){
      if(decodeURIComponent(runtime.username)!=='gateway_runtime')throw new Error('Existing role requires manual review');
      console.log('Runtime role already configured; run npm run verify:privileges. No credentials rotated.');return;
    }
    const password=randomBytes(48).toString('base64url');
    // Save existing admin access separately before changing local runtime config.
    if(!adminText)await fs.writeFile(adminPath,'# Administrative CLI only; never load into the application service.\nDATABASE_DIRECT_URL='+JSON.stringify(direct)+'\n',{mode:0o600,flag:'wx'});
    const c=await admin.connect();
    try{
      await c.query('BEGIN');
      await c.query("SET LOCAL lock_timeout='15s'");
      const logging=(await c.query(`SELECT current_setting('log_statement') AS statements,
        current_setting('log_min_duration_statement') AS duration,
        current_setting('log_min_duration_sample') AS sample,
        current_setting('log_parameter_max_length_on_error') AS error_parameters`)).rows[0];
      if(logging.statements!=='none'||logging.duration!=='-1'||logging.sample!=='-1'||logging.error_parameters!=='0')throw new Error('Review database logging before password setup');
      stage='create restricted SQL role';
      // Neon requires plaintext during role setup. Bind it rather than placing
      // it in statement text, command arguments or local logs.
      await c.query("SELECT set_config('gateway.setup_password',$1,true)",[password]);
      await c.query(`DO $$ BEGIN EXECUTE format('CREATE ROLE gateway_runtime LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L',current_setting('gateway.setup_password')); END $$`);
      await c.query("SELECT set_config('gateway.setup_password','',true)");
      stage='apply minimum grants';
      await c.query(await fs.readFile(join(root,'deploy','least-privilege.sql'),'utf8'));
      await c.query('COMMIT');
    }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
    runtime.username='gateway_runtime';runtime.password=password;
    runtime.searchParams.set('sslmode','verify-full');
    stage='verify new runtime login';
    const restricted=new Pool(databaseOptions(runtime.toString()));restricted.on('error',()=>{});
    try{
      const result=(await restricted.query(`SELECT has_database_privilege(current_user,current_database(),'CREATE') AS db_create,
        has_database_privilege(current_user,current_database(),'TEMP') AS temp,
        has_schema_privilege(current_user,'public','CREATE') AS schema_create,
        pg_has_role(current_user,'neon_superuser','MEMBER') AS neon_admin`)).rows[0];
      if(Object.values(result).some(Boolean))throw new Error('Runtime privilege verification failed');
      await restricted.query('SELECT 1 FROM public.schema_migrations LIMIT 1');
      const {validateGatewayPrivileges}=await import('../dist/admin/privileges.js');
      await validateGatewayPrivileges(restricted);
    }finally{await restricted.end();}
    if(await fs.readFile(envPath,'utf8')!==original)throw new Error('Local env changed during setup; manual review required');
    const updated=original.replace(/^\s*DATABASE_URL\s*=.*$/m,'DATABASE_URL='+JSON.stringify(runtime.toString()))
      .replace(/^\s*DATABASE_DIRECT_URL\s*=.*(?:\r?\n|$)/m,'');
    await fs.writeFile(envPath,updated,{mode:0o600});
    console.log('Configured restricted runtime login and verified TLS. Owner access retained only in .env.admin. No data deleted.');
  }finally{await admin.end();}
}
main().catch(e=>{console.error('Runtime setup failed at '+stage+'; SQLSTATE '+(/^[A-Z0-9]{5}$/.test(e.code??'')?e.code:'not available')+'. Raw errors and credentials withheld.');process.exitCode=1;});
