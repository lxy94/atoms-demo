CREATE TABLE IF NOT EXISTS app_turns (
  owner_hash text NOT NULL,
  id uuid PRIMARY KEY,
  conversation uuid NOT NULL,
  parent uuid REFERENCES app_turns(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  snapshot jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS turns_by_owner ON app_turns(owner_hash, created_at DESC);
