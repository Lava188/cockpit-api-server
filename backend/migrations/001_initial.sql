CREATE TABLE clients (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE api_keys (
  id uuid PRIMARY KEY,
  client_id uuid NOT NULL REFERENCES clients(id),
  key_hash char(64) NOT NULL UNIQUE,
  active boolean NOT NULL DEFAULT true,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX api_keys_client_idx ON api_keys(client_id);
CREATE TABLE api_requests (
  id uuid PRIMARY KEY,
  client_id uuid NOT NULL REFERENCES clients(id),
  api_key_id uuid NOT NULL REFERENCES api_keys(id),
  endpoint text NOT NULL,
  requested_model text,
  status text NOT NULL CHECK (status IN ('started','completed','incomplete','failed','cancelled','timeout')),
  http_status integer,
  input_tokens bigint CHECK (input_tokens >= 0),
  output_tokens bigint CHECK (output_tokens >= 0),
  total_tokens bigint CHECK (total_tokens >= 0),
  duration_ms integer CHECK (duration_ms >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE INDEX api_requests_client_page_idx ON api_requests(client_id,created_at DESC,id DESC);
