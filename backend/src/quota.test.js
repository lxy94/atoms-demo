import test from 'node:test'
import assert from 'node:assert/strict'
import { hashIp, reserveAttempt } from './quota.js'

function memoryPool() {
  const state = { used: 0, attempts: [] }
  let queue = Promise.resolve()
  return {
    state,
    async connect() {
      let unlock, snapshot
      return {
        async query(sql, args = []) {
          if (sql === 'BEGIN') { const before = queue; queue = new Promise(resolve => { unlock = resolve }); await before; snapshot = { used: state.used, attempts: [...state.attempts] }; return { rows: [] } }
          if (sql.includes('SELECT used')) return { rows: [{ used: state.used }] }
          if (sql.includes('COUNT(*)')) return { rows: [{ count: state.attempts.filter(x => x.ip === args[0] && x.createdAt > args[1]).length }] }
          if (sql.startsWith('UPDATE quota_global')) state.used++
          else if (sql.startsWith('INSERT INTO quota_attempts')) state.attempts.push({ ip: args[0], createdAt: args[1] })
          else if (sql.startsWith('DELETE FROM quota_attempts')) state.attempts = state.attempts.filter(x => x.createdAt > args[0])
          else if (sql === 'ROLLBACK') { state.used = snapshot.used; state.attempts = snapshot.attempts; unlock?.() }
          else if (sql === 'COMMIT') unlock?.()
          return { rows: [] }
        }, release() { unlock?.() },
      }
    },
  }
}

test('global lifetime cap is atomic under concurrent reservations', async () => {
  const pool = memoryPool()
  const results = await Promise.all(Array.from({ length: 25 }, (_, i) => reserveAttempt({ pool, ipHash: `ip${i}`, now: new Date('2026-01-01T00:00:00Z') })))
  assert.equal(results.filter(x => x.ok).length, 20)
  assert.equal(pool.state.used, 20)
})

test('per-IP rolling-hour cap expires at one hour and hashes consistently', async () => {
  const pool = memoryPool(), ipHash = hashIp('203.0.113.9', 'test-salt'), now = new Date('2026-01-01T01:00:00Z')
  assert.equal(hashIp('203.0.113.9', 'test-salt'), ipHash)
  for (let i = 0; i < 3; i++) assert.equal((await reserveAttempt({ pool, ipHash, ipLimit: 3, now: new Date(now.getTime() - 10 * 60 * 1000) })).ok, true)
  assert.equal((await reserveAttempt({ pool, ipHash, ipLimit: 3, now })).reason, 'ip')
  assert.equal((await reserveAttempt({ pool, ipHash, ipLimit: 3, now: new Date(now.getTime() + 60 * 60 * 1000) })).ok, true)
})

test('database errors reject reservation instead of allowing an unmetered model call', async () => {
  await assert.rejects(reserveAttempt({ pool: { connect: async () => { throw new Error('offline') } }, ipHash: 'x' }))
})
