import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { Pool } from 'pg'

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required to run migrations')
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_URL.includes('render.com') ? { rejectUnauthorized: false } : undefined })
try {
  const sql = await readFile(fileURLToPath(new URL('../migrations/001_quota.sql', import.meta.url)), 'utf8')
  await pool.query(sql)
  await pool.query(await readFile(new URL('../migrations/002_history.sql', import.meta.url), 'utf8'))
  await pool.query('ALTER TABLE app_turns ADD COLUMN IF NOT EXISTS conversation_name text')
  await pool.query(await readFile(new URL('../migrations/003_sessions.sql', import.meta.url), 'utf8'))
  await pool.query("CREATE UNIQUE INDEX IF NOT EXISTS turn_request ON app_turns (owner_hash, (snapshot->>'requestKey'))")
  await pool.query(await readFile(new URL('../migrations/004_generation_requests.sql', import.meta.url), 'utf8'))
  console.log('Database migrations completed')
} finally { await pool.end() }
