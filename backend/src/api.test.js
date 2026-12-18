import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from './server.js'

test('health reports configured quota without leaking secrets', async t => {
  const server = createServer({ env: { GLOBAL_LIMIT: '20' }, pool: { query: async () => ({ rows: [{ used: 3 }] }) }, fetchImpl: async () => { throw new Error('should not call model') } })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close())
  const response = await fetch(`http://127.0.0.1:${server.address().port}/health`)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true, remaining: 17, limit: 20 })
})

test('rejects invalid prompts before reserving quota or calling model', async t => {
  let calls = 0
  const server = createServer({ env: {}, pool: { query: async () => { calls++; throw new Error('quota should not be touched') } }, fetchImpl: async () => { throw new Error('model should not be called') } })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close())
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/generate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: ' ' }) })
  assert.equal(response.status, 400); assert.equal(calls, 0)
})

test('streams validated fake generation output and reserves exactly one slot', async t => {
  const state = { used: 0, attempts: [] }
  const pool = {
    async connect() {
      return { async query(sql, args = []) {
        if (sql.includes('SELECT used')) return { rows: [{ used: state.used }] }
        if (sql.includes('COUNT(*)')) return { rows: [{ count: state.attempts.length }] }
        if (sql.startsWith('UPDATE quota_global')) state.used++
        if (sql.startsWith('INSERT INTO quota_attempts')) state.attempts.push(args[0])
        return { rows: [] }
      }, release() {} }
    },
  }
  let modelCalls = 0
  const server = createServer({ env: { DEEPSEEK_API_KEY: 'test-only', RATE_LIMIT_SALT: 'salt' }, pool, verify: async () => ({count: 1}), generate: async ({ onEvent }) => { modelCalls++; onEvent('model_delta', { text: '<h1>嗨</h1>' }); return { criteria: ['显示标题', '可以互动', '适配屏幕'], html: '<h1>嗨</h1>' } } })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close())
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/generate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: '生成页面' }) })
  const stream = await response.text()
  assert.equal(response.status, 200)
  assert.doesNotMatch(stream, /event: delta/)
  assert.match(stream, /event: done/)
  assert.equal(modelCalls, 1); assert.equal(state.used, 1)
})
