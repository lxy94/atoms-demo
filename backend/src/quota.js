import { createHmac } from 'node:crypto'

export function hashIp(ip, salt) { return createHmac('sha256', salt).update(ip || 'unknown').digest('hex') }

export async function reserveAttempt({ pool, ipHash, now = new Date(), globalLimit = 20, ipLimit = 3 }) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const global = await client.query('SELECT used FROM quota_global WHERE id = 1 FOR UPDATE')
    if (!global.rows.length) throw new Error('Quota table is not initialized')
    const used = Number(global.rows[0].used)
    if (used >= globalLimit) { await client.query('ROLLBACK'); return { ok: false, reason: 'global', remaining: 0 } }
    const count = await client.query('SELECT COUNT(*)::int AS count FROM quota_attempts WHERE ip_hash = $1 AND created_at > $2', [ipHash, new Date(now.getTime() - 60 * 60 * 1000)])
    if (Number(count.rows[0].count) >= ipLimit) { await client.query('ROLLBACK'); return { ok: false, reason: 'ip', remaining: globalLimit - used } }
    await client.query('UPDATE quota_global SET used = used + 1 WHERE id = 1')
    await client.query('INSERT INTO quota_attempts(ip_hash, created_at) VALUES ($1, $2)', [ipHash, now])
    await client.query('DELETE FROM quota_attempts WHERE created_at <= $1', [new Date(now.getTime() - 60 * 60 * 1000)])
    await client.query('COMMIT')
    return { ok: true, remaining: globalLimit - used - 1 }
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error }
  finally { client.release() }
}
