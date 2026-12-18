CREATE TABLE IF NOT EXISTS quota_global (
  id integer PRIMARY KEY CHECK (id = 1),
  used integer NOT NULL DEFAULT 0 CHECK (used >= 0)
);
INSERT INTO quota_global (id, used) VALUES (1, 0) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS quota_attempts (
  id bigserial PRIMARY KEY,
  ip_hash char(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS quota_attempts_ip_time_idx ON quota_attempts (ip_hash, created_at DESC);
CREATE INDEX IF NOT EXISTS quota_attempts_created_idx ON quota_attempts (created_at);
