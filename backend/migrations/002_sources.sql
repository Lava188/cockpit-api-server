CREATE TABLE sources (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  provider text NOT NULL CHECK (length(provider) BETWEEN 1 AND 200),
  base_url text NOT NULL,
  source_type text NOT NULL CHECK (source_type IN ('MANUAL','EXTERNAL_PURCHASED')),
  assignment_mode text NOT NULL DEFAULT 'DEDICATED' CHECK (assignment_mode='DEDICATED'),
  supported_models text[] NOT NULL CHECK (cardinality(supported_models)>0 AND array_position(supported_models,NULL) IS NULL),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED','EXHAUSTED','EXPIRED','INVALID')),
  credential bytea NOT NULL,
  nonce bytea NOT NULL CHECK (octet_length(nonce)=12),
  auth_tag bytea NOT NULL CHECK (octet_length(auth_tag)=16),
  key_version text NOT NULL,
  fingerprint char(64) NOT NULL UNIQUE,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE source_assignments (
  id uuid PRIMARY KEY,
  client_id uuid NOT NULL REFERENCES clients(id),
  source_id uuid NOT NULL REFERENCES sources(id),
  priority integer NOT NULL DEFAULT 100,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by text NOT NULL,
  ended_at timestamptz CHECK (ended_at>=created_at),
  ended_by text,
  CHECK ((ended_at IS NULL)=(ended_by IS NULL)),
  UNIQUE(id,source_id,client_id)
);
CREATE UNIQUE INDEX source_assignments_active_source ON source_assignments(source_id) WHERE ended_at IS NULL;
CREATE INDEX source_assignments_client ON source_assignments(client_id) WHERE ended_at IS NULL;
ALTER TABLE api_requests ADD COLUMN source_id uuid REFERENCES sources(id), ADD COLUMN source_assignment_id uuid;
ALTER TABLE api_requests ADD CONSTRAINT request_source_pair CHECK ((source_id IS NULL)=(source_assignment_id IS NULL));
ALTER TABLE api_requests ADD CONSTRAINT request_assignment FOREIGN KEY(source_assignment_id,source_id,client_id) REFERENCES source_assignments(id,source_id,client_id);
CREATE INDEX api_requests_source ON api_requests(source_id,created_at);
