CREATE TABLE IF NOT EXISTS app_generation_requests (
  owner_hash text NOT NULL,
  request_key uuid NOT NULL,
  request_fingerprint text NOT NULL,
  claim_token uuid,
  status text NOT NULL CHECK (status IN ('running', 'failed', 'completed')),
  lease_until timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_hash, request_key)
);

CREATE INDEX IF NOT EXISTS generation_requests_updated
  ON app_generation_requests(updated_at);
