import type { Pool } from 'pg';
const metadata=['id','name','provider','base_url','source_type','assignment_mode','supported_models','status','expires_at','created_at','updated_at'];
const policy:Record<string,Record<string,string[]|'*'>>={
  clients:{SELECT:['id','name','active','created_at','updated_at'],INSERT:'*',UPDATE:['name','active','updated_at']},
  api_keys:{SELECT:['id','client_id','label','active','expires_at','revoked_at','created_at'],INSERT:'*',UPDATE:['label','active','revoked_at']},
  sources:{SELECT:metadata,INSERT:'*',UPDATE:['status','updated_at']},
  source_assignments:{SELECT:'*',INSERT:'*',UPDATE:['ended_at','ended_by']},
  api_requests:{SELECT:'*'},schema_migrations:{},
  admin_users:{SELECT:['id','login','password_hash','display_name','role','active','created_at','updated_at','session_version']},
  admin_sessions:{SELECT:'*',UPDATE:['revoked_at']},admin_audit_logs:{SELECT:'*',INSERT:'*'},
};
export async function validateAdminPrivileges(pool:Pool) {
  const rows=(await pool.query(`SELECT c.relname,a.attname,p.operation,
    has_column_privilege(current_user,c.oid,a.attnum,p.operation) AS allowed,
    has_column_privilege(current_user,c.oid,a.attnum,p.operation||' WITH GRANT OPTION') AS grantable
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
    CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('REFERENCES')) p(operation)
    WHERE n.nspname='public' AND c.relname=ANY($1) AND a.attnum>0 AND NOT a.attisdropped`,[Object.keys(policy)])).rows;
  for (const row of rows) {
    const permitted=policy[row.relname][row.operation];
    if (row.grantable || row.allowed!==(permitted==='*' || (permitted?.includes(row.attname) ?? false))) throw new Error('Admin database role must be restricted; column privileges mismatch');
  }
  const excessive=await pool.query(`SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    CROSS JOIN (VALUES ('DELETE'),('TRUNCATE'),('TRIGGER')) p(operation)
    WHERE n.nspname='public' AND c.relname=ANY($1) AND has_table_privilege(current_user,c.oid,p.operation) LIMIT 1`,[Object.keys(policy)]);
  if (excessive.rowCount) throw new Error('Admin database role must be restricted; excessive table privileges');
  const functions=[['public.issue_admin_session(uuid,uuid,text,timestamptz,text,bigint)',true],
    ['public.admit_request(uuid,uuid,uuid,text,text,uuid,uuid)',false],['public.revoke_admin_sessions_on_disable()',false]] as const;
  for (const [name,allowed] of functions) {
    const result=await pool.query("SELECT has_function_privilege(current_user,$1,'EXECUTE') AS allowed,has_function_privilege(current_user,$1,'EXECUTE WITH GRANT OPTION') AS grantable",[name]);
    if (result.rows[0].grantable || result.rows[0].allowed!==allowed) throw new Error('Admin database role must be restricted; function privileges mismatch');
  }
}
