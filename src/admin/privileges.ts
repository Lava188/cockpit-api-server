import type { Pool } from 'pg';

type TablePolicy=Record<string,Record<string,string[]|'*'>>;
const adminPolicy: TablePolicy = {
  clients: {'SELECT':['id','name','active','created_at','updated_at'],'INSERT':'*','UPDATE':['name','active','updated_at']},
  api_keys: {'SELECT':['id','client_id','label','active','expires_at','revoked_at','created_at','policy_type','preferred_entitlement_id','auto_switch'],'INSERT':['id','client_id','key_hash','expires_at'],'UPDATE':['label','active','revoked_at','policy_type','preferred_entitlement_id','auto_switch']},
  sources: {'SELECT':['id','name','provider','base_url','source_type','assignment_mode','supported_models','status','expires_at','created_at','updated_at']},
  source_assignments: {'SELECT':'*'},
  api_requests: {'SELECT':'*'},
  schema_migrations: {'SELECT':['version']},
  admin_users: {'SELECT':['id','login','password_hash','display_name','role','active','created_at','updated_at','session_version']},
  admin_sessions: {'SELECT':'*','UPDATE':['revoked_at']},
  admin_audit_logs: {'SELECT':'*','INSERT':'*'},
  products: {'SELECT':['id','code','name','description','status','created_at','updated_at','category_id'],'UPDATE':['name','description','status','updated_at','category_id']},
  product_models: {'SELECT':'*','INSERT':['product_id','public_model_id','protocol','status'],'UPDATE':['status','updated_at']},
  source_model_mappings: {'SELECT':'*'},
  plans: {'SELECT':['id','product_id','code','name','status','created_at','updated_at','commercial_kind','service_tier_id','duration_seconds'],'UPDATE':['name','status','updated_at']},
  plan_versions: {'SELECT':['id','plan_id','product_id','version','credit_units','duration_seconds','price_amount','currency','publication_status','created_at','published_at','commercial_kind','service_tier_id','tier_snapshot']},
  model_tariffs: {'SELECT':'*'},
  plan_version_models: {'SELECT':['plan_version_id','product_id','product_model_id','tariff_id','commercial_kind']},
  entitlements: {'SELECT':['id','client_id','plan_version_id','status','starts_at','expires_at','activated_at','revoked_at','balance_units','reserved_units','grant_reference','grant_reason','grant_actor','grant_immediate','created_at','commercial_kind']},
  credit_ledger: {'SELECT':'*'},
  credit_reservations: {},
  request_billing: {'SELECT':'*'},
  billing_evidence: {'SELECT':'*'},
  billing_resolutions: {'SELECT':'*'},

  categories: {'SELECT':['id','code','name','description','status','created_at','updated_at'],'INSERT':['code','name','description','status'],'UPDATE':['name','description','status','updated_at']},
  service_tiers: {'SELECT':['id','product_id','code','name','description','status','requirements','created_at','updated_at'],'UPDATE':['name','description','status','requirements','updated_at']},
  catalog_source_coverage: {'SELECT':'*'},
};
// Maintenance runtime can authenticate and read Customer-scoped historical Usage.
const gatewayPolicy: TablePolicy = {
  clients: {'SELECT':['id','active']},
  api_keys: {'SELECT':['id','client_id','key_hash','active','expires_at','revoked_at']},
  api_requests: {'SELECT':['id','client_id','api_key_id','endpoint','requested_model','status','http_status','input_tokens','output_tokens','total_tokens','duration_ms','created_at','completed_at','billing_status']},
  schema_migrations: {'SELECT':['version']},
  request_billing: {'SELECT':['request_id','charged_units']},
};
const functions = [
  ['public.source_disable(uuid)','admin',true],
  ['public.subscription_candidates(uuid,uuid,text)','gateway',true],
  ['public.subscription_interval_eligible(text,text,timestamptz,timestamptz,timestamptz,timestamptz,timestamptz)',null,false],
  ['public.billing_complete_evidence(uuid,uuid)',null,true],
  ['public.billing_observe_batch(uuid,uuid,text,bigint[],bigint[],text,boolean)',null,true],
  ['public.billing_resolve(uuid,uuid,text,text,text,text,bigint,bigint,bigint,bigint,boolean)',null,true],

  ['public.billing_guard_attribution()',null,false],
  ['public.billing_guard_exception()',null,false],
  ['public.billing_admit(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,integer,uuid,integer,text[])',null,true],
  ['public.billing_claim(uuid,uuid)',null,true],
  ['public.billing_observe(uuid,uuid,text,bigint,bigint,text)',null,true],
  ['public.billing_finish(uuid,text,integer,integer,text)',null,true],
  ['public.billing_recover(integer)',null,true],
  ['public.billing_resolve(uuid,uuid,text,text,text,text,bigint,bigint,bigint)',null,true],

  ['public.subscription_valid_requirements(jsonb)','admin',false],
  ['public.subscription_guard_identity()',null,false],
  ['public.subscription_guard_financial_insert()',null,false],
  ['public.subscription_require_category(uuid)','admin',false],
  ['public.subscription_guard_product_category()',null,false],
  ['public.subscription_create_product(uuid,text,text,text,text)','admin',true],
  ['public.subscription_require_tier(uuid,uuid)',null,false],
  ['public.subscription_create_tier(uuid,text,text,text,jsonb)','admin',true],
  ['public.subscription_create_plan(uuid,uuid,text,text,integer)','admin',true],
  ['public.subscription_publish_plan(uuid,uuid,integer,bigint,text,uuid[])','admin',true],
  ['public.subscription_grant_pending(uuid,uuid,text,text,uuid)',null,true],
  ['public.subscription_models_available(uuid,uuid)','admin',false],
  ['public.admit_request(uuid,uuid,uuid,text,text,uuid,uuid)',null,true],
  ['public.issue_admin_session(uuid,uuid,text,timestamptz,text,bigint)','admin',true],
  ['public.revoke_admin_sessions_on_disable()',null,true],
  ['public.catalog_forbid_history_change()',null,false],
  ['public.catalog_guard_plan_version()',null,false],
  ['public.catalog_guard_plan_right()',null,false],
  ['public.catalog_guard_reservation()',null,false],
  ['public.catalog_number_ledger_entry()',null,false],
  ['public.catalog_eligible_sources(uuid,timestamptz,text[])','admin',false],
  ['public.catalog_covered_models(uuid,timestamptz,text[])','admin',false],
  ['public.catalog_set_mapping(uuid,uuid,text,boolean,boolean,text[])',null,true],
  ['public.catalog_publish_plan(uuid,bigint,integer,bigint,text,uuid[],uuid[])',null,true],
  ['public.catalog_retire_version(uuid,uuid)','admin',true],
  ['public.catalog_audit(uuid,text,uuid,jsonb)',null,false],
  ['public.catalog_activate(uuid,uuid,uuid,text[])',null,true],
  ['public.catalog_grant(uuid,uuid,text,text,boolean,uuid,text[])',null,true],
  ['public.catalog_revoke(uuid,uuid,text,uuid)','admin',true],
  ['public.catalog_adjust(uuid,uuid,text,bigint,text,uuid)',null,true],
  ['public.catalog_reserve(uuid,text,uuid,uuid,bigint)',null,true],
  ['public.catalog_finish_reservation(text,text,bigint)',null,true],
] as const;

type Queryable=Pick<Pool,'query'>;
export function validateAdminPrivileges(pool: Queryable) {
  return validatePrivileges(pool,'admin',adminPolicy);
}
export async function validateGatewayPrivileges(pool: Queryable) {
  await validatePrivileges(pool,'gateway',gatewayPolicy);
}

async function validatePrivileges(pool: Queryable, role: 'admin' | 'gateway', policy: TablePolicy) {
  const migrations=await pool.query(`SELECT version FROM public.schema_migrations
    WHERE version IN ('011_subscription_catalog.sql','012_subscription_commercial_eligibility.sql',
      '013_subscription_gateway_foundation.sql','014_legacy_fulfillment_deactivation.sql')`);
  if (migrations.rowCount!==4) throw new Error('Application privilege validation requires migrations 011, 012, 013 and 014');
  const tables=Object.keys(adminPolicy);
  const flags=await pool.query(`
    SELECT r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls
      OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member=r.oid)
      OR EXISTS (SELECT 1 FROM pg_class WHERE relowner=r.oid)
      OR EXISTS (SELECT 1 FROM pg_proc WHERE proowner=r.oid)
      OR EXISTS (SELECT 1 FROM pg_namespace WHERE nspowner=r.oid)
      OR EXISTS (SELECT 1 FROM pg_database WHERE datdba=r.oid)
      OR has_database_privilege(current_user,current_database(),'CREATE,TEMP')
      OR EXISTS (SELECT 1 FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname<>'information_schema'
        AND has_schema_privilege(current_user,oid,'CREATE')) AS unsafe
    FROM pg_roles r WHERE rolname=current_user
  `);
  if (flags.rows[0]?.unsafe!==false) throw new Error('Application database role must be restricted; apply explicit grants');

  const rows=(await pool.query(`
    SELECT c.relname,a.attname,p.operation,
      has_column_privilege(current_user,c.oid,a.attnum,p.operation) AS allowed,
      has_column_privilege(current_user,c.oid,a.attnum,p.operation||' WITH GRANT OPTION') AS grantable,
      EXISTS (SELECT 1 FROM aclexplode(a.attacl) WHERE grantee=0) AS public_acl
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
    CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('REFERENCES')) p(operation)
    WHERE n.nspname='public' AND c.relname=ANY($1) AND a.attnum>0 AND NOT a.attisdropped
  `,[tables])).rows;
  if (new Set(rows.map(row=>row.relname)).size!==tables.length) throw new Error('Application privilege validation requires migration 011');
  for (const row of rows) {
    const permitted=policy[row.relname]?.[row.operation];
    if (row.public_acl || row.grantable || row.allowed!==(permitted==='*' || (permitted?.includes(row.attname) ?? false))) {
      throw new Error('Application database role must be restricted; column privileges mismatch');
    }
  }

  const classes=await pool.query(`
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND CASE WHEN c.relkind='S'
      THEN has_sequence_privilege(current_user,c.oid,'SELECT,USAGE,UPDATE')
      ELSE c.relname=ANY($1) AND (
        has_table_privilege(current_user,c.oid,'DELETE,TRUNCATE,TRIGGER')
        OR CASE WHEN current_setting('server_version_num')::integer>=170000
          THEN has_table_privilege(current_user,c.oid,'MAINTAIN') ELSE false END
        OR EXISTS (SELECT 1 FROM aclexplode(c.relacl) WHERE grantee=0)
      )
    END LIMIT 1
  `,[tables]);
  if (classes.rowCount) throw new Error('Application database role must be restricted; excessive table or sequence privileges');

  const result=await pool.query(`
    WITH expected AS (SELECT * FROM unnest($1::text[],$2::boolean[],$3::boolean[]) AS f(signature,allowed,definer))
    SELECT 1 FROM expected e LEFT JOIN pg_proc p ON p.oid=to_regprocedure(e.signature)
    WHERE p.oid IS NULL OR has_function_privilege(current_user,p.oid,'EXECUTE')<>e.allowed
      OR has_function_privilege(current_user,p.oid,'EXECUTE WITH GRANT OPTION')
      OR EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) WHERE grantee=0)
      OR p.prosecdef<>e.definer
      OR p.proowner<>(SELECT relowner FROM pg_class WHERE oid='public.schema_migrations'::regclass)
      OR NOT EXISTS (SELECT 1 FROM unnest(p.proconfig) s WHERE replace(s,' ','')='search_path=pg_catalog,pg_temp')
    LIMIT 1
  `,[functions.map(([signature])=>signature),functions.map(([,grant])=>grant===role),functions.map(([,,definer])=>definer)]);
  if (result.rowCount) throw new Error('Application database role must be restricted; function privileges mismatch');
}
