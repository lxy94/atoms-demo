import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'

const service = readFileSync(new URL('./export-server.txt', import.meta.url), 'utf8')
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

export async function saveTurn(pool, key, parent, prompt, result, sessionId, requestKey, workflow = null) {
  const version = {
    requestKey, id: randomUUID(), conversation: parent?.conversation || sessionId || randomUUID(), model: 'deepseek',
    parentId: parent?.id, parentTitle: parent?.title,
    createdAt: new Date().toISOString(), title: result.appName || [...(result.html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1].trim() || prompt)].slice(0, 12).join(''), prompt,
    reply: result.reply || '已生成页面。验收项：' + result.criteria.join('、'),
    criteria: result.criteria.map(text => ({ text, checked: false })),
    html: result.html, service, verification: result.verification,
    ...(workflow ? { workflow } : {})
  }
  const saved = await pool.query(`
    WITH session AS (
      INSERT INTO app_sessions(id,owner_hash,title,first_prompt) VALUES($3,$1,$6,$6)
      ON CONFLICT(id) DO UPDATE SET
        title=CASE WHEN app_sessions.title='' THEN excluded.title ELSE app_sessions.title END,
        first_prompt=CASE WHEN app_sessions.first_prompt='' THEN excluded.first_prompt ELSE app_sessions.first_prompt END
      WHERE app_sessions.owner_hash=$1
      RETURNING id,title
    ), turn AS (
      INSERT INTO app_turns(owner_hash,id,conversation,parent,snapshot)
      SELECT $1,$2,id,$4,$5 FROM session RETURNING id
    ) SELECT title FROM session JOIN turn ON true`,
    [key, version.id, version.conversation, version.parentId || null, version, prompt.split('\n\n')[0]])
  if (!saved.rowCount) throw new Error('Unknown session')
  return { ...version, conversationName: saved.rows[0].title }
}
