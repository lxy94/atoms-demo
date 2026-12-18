CREATE TABLE IF NOT EXISTS app_sessions (
  id uuid PRIMARY KEY,
  owner_hash text NOT NULL,
  title text NOT NULL DEFAULT '',
  first_prompt text NOT NULL DEFAULT '',
  model text NOT NULL DEFAULT 'deepseek',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sessions_owner ON app_sessions(owner_hash);
INSERT INTO app_sessions(id,owner_hash,title,first_prompt,created_at)
SELECT conversation,owner_hash,COALESCE(conversation_name,snapshot->>'prompt'),snapshot->>'prompt',created_at
FROM app_turns WHERE parent IS NULL ON CONFLICT DO NOTHING;
CREATE UNIQUE INDEX IF NOT EXISTS one_root_per_session ON app_turns(conversation) WHERE parent IS NULL;
