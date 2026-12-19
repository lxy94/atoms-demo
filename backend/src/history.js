import { createHash, randomUUID } from 'node:crypto'
export function owner(req) {
  const token = req.headers.authorization?.match(/^Bearer ([a-f0-9-]{36})$/i)?.[1]
  return token && createHash('sha256').update(token).digest('hex')
}

export async function history(pool, key) {
  const result = await pool.query('SELECT t.snapshot, s.title AS conversation_name FROM app_turns t JOIN app_sessions s ON s.id=t.conversation AND s.owner_hash=t.owner_hash WHERE t.owner_hash=$1 ORDER BY t.created_at DESC, t.id DESC', [key])
  return result.rows.map(row => ({ ...row.snapshot, conversationName: row.conversation_name }))
}

// Follow only the selected branch. Bound context without spending another model call.
export function context(turns, parent) {
  const byId = new Map(turns.map(t => [t.id, t]))
  const chain = []
  for (let t = parent; t; t = byId.get(t.parentId)) chain.unshift(t)
  const older = chain.slice(0, -3)
  const compact = older.map(t => t.prompt.slice(0, 80) + ' → ' + t.reply.slice(0, 80)).join('\n')
  return JSON.stringify({
    earlier: compact.length > 1200 ? compact.slice(0, 400) + '…' + compact.slice(-799) : compact,
    recent: chain.slice(-3).map(t => [t.prompt.slice(0, 800), t.reply.slice(0, 350)])
  })
}

function stableJson(value) {
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']'
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + stableJson(value[key])).join(',') + '}'
  return JSON.stringify(value) ?? 'null'
}

export function generationFingerprint(body) {
  const payload = {
    prompt: body.prompt.trim(), parentId: body.parentId || null, sessionId: body.sessionId || null,
    currentHtml: body.currentHtml || '', previousCriteria: body.previousCriteria || [],
    confirmedFeatures: body.confirmedFeatures || [], designPlan: body.designPlan || null,
    model: body.model || 'deepseek'
  }
  return createHash('sha256').update(stableJson(payload)).digest('hex')
}

export async function claimGenerationRequest(pool, key, requestKey, fingerprint, claimToken) {
  await pool.query("DELETE FROM app_generation_requests WHERE updated_at < now() - interval '30 days'")
  const claimed = await pool.query(`
    INSERT INTO app_generation_requests(owner_hash,request_key,request_fingerprint,claim_token,status,lease_until,updated_at)
    VALUES($1,$2,$3,$4,'running',now() + interval '90 seconds',now())
    ON CONFLICT(owner_hash,request_key) DO UPDATE SET
      claim_token=EXCLUDED.claim_token,status='running',lease_until=EXCLUDED.lease_until,updated_at=now()
    WHERE app_generation_requests.request_fingerprint=EXCLUDED.request_fingerprint
      AND app_generation_requests.status <> 'completed'
      AND (app_generation_requests.status='failed' OR app_generation_requests.lease_until < now())
    RETURNING request_key`, [key, requestKey, fingerprint, claimToken])
  if (claimed.rowCount) return { claimed: true }
  const existing = await pool.query('SELECT request_fingerprint,status FROM app_generation_requests WHERE owner_hash=$1 AND request_key=$2', [key, requestKey])
  const row = existing.rows[0]
  if (!row) return { claimed: false, reason: 'unavailable' }
  if (row.request_fingerprint !== fingerprint) return { claimed: false, reason: 'payload_mismatch' }
  if (row.status === 'completed') return { claimed: false, reason: 'completed' }
  return { claimed: false, reason: 'in_progress' }
}

export async function renewGenerationRequest(pool, key, requestKey, claimToken) {
  const result = await pool.query(`
    UPDATE app_generation_requests SET lease_until=now() + interval '90 seconds',updated_at=now()
    WHERE owner_hash=$1 AND request_key=$2 AND claim_token=$3 AND status='running'`, [key, requestKey, claimToken])
  return result.rowCount > 0
}

export async function failGenerationRequest(pool, key, requestKey, claimToken) {
  await pool.query(`
    UPDATE app_generation_requests SET status='failed',claim_token=NULL,lease_until=now(),updated_at=now()
    WHERE owner_hash=$1 AND request_key=$2 AND claim_token=$3 AND status='running'`, [key, requestKey, claimToken])
}

export async function generationStatus(pool, key, requestKey) {
  const result = await pool.query(`
    SELECT r.status, r.lease_until > now() AS active, t.snapshot
    FROM app_generation_requests r
    LEFT JOIN app_turns t ON t.owner_hash=r.owner_hash
      AND t.snapshot->>'requestKey'=r.request_key::text
      AND r.status='completed'
    WHERE r.owner_hash=$1 AND r.request_key=$2`, [key, requestKey])
  const row = result.rows[0]
  if (!row) return null
  if (row.status === 'completed' && row.snapshot) return { state: 'completed', version: row.snapshot }
  return { state: row.status === 'running' && row.active ? 'running' : 'failed' }
}

export async function saveTurn(pool, key, parent, prompt, result, sessionId, requestKey, workflow = null, fingerprint = null, claimToken = null) {
  const version = {
    requestKey, id: randomUUID(), conversation: parent?.conversation || sessionId || randomUUID(), model: 'deepseek',
    parentId: parent?.id, parentTitle: parent?.title,
    createdAt: new Date().toISOString(), title: result.appName || [...(result.html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1].trim() || prompt)].slice(0, 12).join(''), prompt,
    reply: result.reply || '已生成应用。验收项：' + result.criteria.join('、'),
    criteria: result.criteria.map(text => ({ text, checked: false })),
    html: result.previewHtml || result.html, previewHtml: result.previewHtml || result.html,
    ...(result.files ? { files: result.files } : {}),
    ...(result.featureDoc ? { featureDoc: result.featureDoc } : {}),
    ...(result.steps ? { steps: result.steps } : {}),
    ...(result.build ? { build: result.build } : {}),
    verification: result.verification,
    ...(fingerprint ? { requestFingerprint: fingerprint } : {}),
    ...(workflow ? { workflow } : {})
  }
  const saved = await pool.query(`
    WITH claim AS MATERIALIZED (
      SELECT 1 FROM app_generation_requests
      WHERE owner_hash=$1 AND request_key=$7::uuid AND request_fingerprint=$9
        AND claim_token=$8::uuid AND status='running'
      FOR UPDATE
    ),
    session AS (
      INSERT INTO app_sessions(id,owner_hash,title,first_prompt)
      SELECT $3,$1,$6,$6 WHERE $7::uuid IS NULL OR EXISTS (SELECT 1 FROM claim)
      ON CONFLICT(id) DO UPDATE SET
        title=CASE WHEN app_sessions.title='' THEN excluded.title ELSE app_sessions.title END,
        first_prompt=CASE WHEN app_sessions.first_prompt='' THEN excluded.first_prompt ELSE app_sessions.first_prompt END
      WHERE app_sessions.owner_hash=$1
      RETURNING id,title
    ), turn AS (
      INSERT INTO app_turns(owner_hash,id,conversation,parent,snapshot)
      SELECT $1,$2,id,$4,$5 FROM session
      WHERE $7::uuid IS NULL OR EXISTS (SELECT 1 FROM claim)
      RETURNING id
    ), request_done AS (
      UPDATE app_generation_requests SET status='completed',claim_token=NULL,lease_until=now(),updated_at=now()
      WHERE $7::uuid IS NOT NULL AND owner_hash=$1 AND request_key=$7::uuid
        AND request_fingerprint=$9 AND claim_token=$8::uuid AND status='running'
        AND EXISTS (SELECT 1 FROM turn)
      RETURNING request_key
    ) SELECT session.title FROM session JOIN turn ON true
      WHERE $7::uuid IS NULL OR EXISTS (SELECT 1 FROM request_done)`,
    [key, version.id, version.conversation, version.parentId || null, version, prompt.split('\n\n')[0], requestKey || null, claimToken, fingerprint])
  if (!saved.rowCount) throw new Error('Unknown session')
  return { ...version, conversationName: saved.rows[0].title }
}
