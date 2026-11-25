CREATE TABLE admin_users (
  id uuid PRIMARY KEY,
  login text NOT NULL UNIQUE CHECK (login=lower(btrim(login)) AND length(login) BETWEEN 3 AND 200),
  password_hash text NOT NULL,
  display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 200),
  role text NOT NULL DEFAULT 'ADMIN' CHECK (length(role) BETWEEN 1 AND 50),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE admin_sessions (
  id uuid PRIMARY KEY,
  admin_id uuid NOT NULL REFERENCES admin_users(id),
  token_hash char(64) NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL CHECK (expires_at>created_at),
  revoked_at timestamptz CHECK (revoked_at>=created_at)
);
CREATE INDEX admin_sessions_user ON admin_sessions(admin_id,expires_at);
CREATE TABLE admin_audit_logs (
  id uuid PRIMARY KEY,
  admin_id uuid NOT NULL REFERENCES admin_users(id),
  action text NOT NULL,
  target_type text NOT NULL,
  target_id uuid NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata)='object'),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX admin_audit_page ON admin_audit_logs(created_at DESC,id DESC);
CREATE INDEX admin_audit_target ON admin_audit_logs(target_type,target_id,created_at DESC);
CREATE INDEX admin_audit_actor ON admin_audit_logs(admin_id,created_at DESC);
ALTER TABLE clients ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE api_keys ADD COLUMN label text CHECK (length(label) BETWEEN 1 AND 200);
CREATE INDEX api_requests_admin_page ON api_requests(created_at DESC,id DESC);
-- No PUBLIC access to authentication or audit data, including default grants.
REVOKE ALL ON admin_users,admin_sessions,admin_audit_logs FROM PUBLIC;
