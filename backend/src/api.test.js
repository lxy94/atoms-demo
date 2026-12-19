import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from './server.js'
import { buildProject } from './project-builder.js'
import { verifyApp } from './verify.js'
import { randomUUID } from 'node:crypto'

test('repairs a malformed model response once and preserves the accepted base source', async t => {
  const prompts = []
  const server = createServer({
    env: { DEEPSEEK_API_KEY: 'test-only', UNLIMITED_LOCAL: 'true', MAX_VERIFY_REPAIRS: '1' },
    pool: {},
    generate: async ({ prompt, currentHtml }) => {
      prompts.push({ prompt, currentHtml })
      if (prompts.length === 1) throw Object.assign(new Error('项目响应缺少 files 对象'), { code: 'INVALID_PROJECT_RESPONSE' })
      return { files: {}, criteria: [], steps: [] }
    },
    build: async () => ({ files: {}, previewHtml: '<p>ready</p>' }),
    verify: async () => ({ count: 1, interactive: true }),
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/generate`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: '增加按钮', currentHtml: '<p>base</p>' }),
  })
  assert.match(await response.text(), /event: done/)
  assert.equal(prompts.length, 2)
  assert.match(prompts[1].prompt, /缺少 files/)
  assert.equal(prompts[1].currentHtml, '<p>base</p>')
})

test('health reports configured quota without leaking secrets', async t => {
  const server = createServer({ env: { GLOBAL_LIMIT: '20' }, pool: { query: async () => ({ rows: [{ used: 3 }] }) }, fetchImpl: async () => { throw new Error('should not call model') } })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close())
  const response = await fetch(`http://127.0.0.1:${server.address().port}/health`)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true, remaining: 17, limit: 20, unlimited: false })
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
  let builds = 0
  let verifiedHtml = ''
  const previousCriteria = Array.from({ length: 8 }, (_, index) => `验收项 ${index + 1}`)
  const server = createServer({ env: { DEEPSEEK_API_KEY: 'test-only', RATE_LIMIT_SALT: 'salt' }, pool,
    verify: async ({ html }) => { verifiedHtml = html; return { count: 1, interactive: true } },
    build: async ({ files }) => { builds++; return { files: { 'src/App.vue': files['src/App.vue'], 'src/main.ts': 'platform main' }, previewHtml: '<!doctype html><script type="module">mount()</script>', buildMs: 2, bundleBytes: 48 } },
    generate: async ({ onEvent, previousCriteria: criteria }) => { assert.deepEqual(criteria, previousCriteria); modelCalls++; onEvent('model_delta', { text: 'never stream code fragments' }); return { appName: '嗨', reply: '页面已生成', featureDoc: '# 功能说明', files: { 'src/App.vue': '<template><h1>嗨</h1></template>' }, criteria: ['显示标题', '可以互动', '适配屏幕'], steps: [{ action: 'expect', selector: 'h1', value: '嗨' }] } } })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close())
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/generate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: '生成页面', previousCriteria }) })
  const stream = await response.text()
  assert.equal(response.status, 200)
  assert.doesNotMatch(stream, /event: delta/)
  assert.match(stream, /event: done/)
  assert.equal(modelCalls, 1); assert.equal(state.used, 1); assert.equal(builds, 1)
  assert.match(verifiedHtml, /mount\(\)/)
})

test('saves a streamed model project with a generated feature document after browser acceptance', async t => {
  const state = { used: 0, attempts: [], snapshot: null }
  const pool = {
    async query(sql, args) {
      if (sql.includes('INSERT INTO app_generation_requests')) return { rowCount: 1 }
      if (sql.includes('WITH claim AS MATERIALIZED')) {
        state.snapshot = args[4]
        return { rowCount: 1, rows: [{ title: '计数器验收' }] }
      }
      return { rows: [] }
    },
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
  const modelOutput = JSON.stringify({
    appName: '计数器验收', reply: '已生成可操作的计数器。',
    files: {
      'docs/FEATURES.md': '# 计数器\n点击按钮加一。',
      'src/App.vue': '<script setup lang="ts">\nimport { ref } from "vue"\nconst count = ref(0)\n</script><template><main><button id="add" @click="count++">增加</button><p id="count">{{ count }}</p></main></template>',
    },
    criteria: ['显示初始计数', '点击后加一', '控件可见'],
    steps: [
      { action: 'count', selector: 'button', value: 1 },
      { action: 'expect', selector: '#count', value: '0' },
      { action: 'click', selector: '#add' },
      { action: 'expect', selector: '#count', value: '1' },
    ],
  })
  const server = createServer({
    env: { DEEPSEEK_API_KEY: 'test-only', RATE_LIMIT_SALT: 'salt' }, pool,
    fetchImpl: async (_url, { body }) => {
      const request = JSON.parse(body)
      assert.equal(request.model, 'deepseek-flash')
      assert.equal(request.max_tokens, 16_384)
      assert.deepEqual(request.thinking, { type: 'disabled' })
      const packets = [modelOutput.slice(0, 50), modelOutput.slice(50)]
        .map(content => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`)
      return new Response(packets.join('') + 'data: [DONE]\n\n')
    },
    build: buildProject,
    verify: verifyApp,
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close())
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${randomUUID()}` },
    body: JSON.stringify({ requestKey: randomUUID(), prompt: '生成可点击后加一的计数器' }),
  })
  const stream = await response.text()
  assert.equal(response.status, 200)
  assert.match(stream, /event: done/)
  assert.match(stream, /增加/)
  assert.equal(state.used, 1)
  assert.equal(state.snapshot.featureDoc, '# 计数器\n点击按钮加一。')
  assert.equal(state.snapshot.files['docs/FEATURES.md'], undefined)
  assert.deepEqual(state.snapshot.verification, { count: 4, interactive: true })
})

test('saves a claimed generation after the stream disconnects and recovers it without a second model call', async t => {
  const requestKey = randomUUID()
  const headers = { 'content-type': 'application/json', authorization: `Bearer ${randomUUID()}` }
  const payload = JSON.stringify({ requestKey, prompt: '生成可交互应用' })
  const checking = Promise.withResolvers()
  const proceed = Promise.withResolvers()
  const disconnected = Promise.withResolvers()
  const saved = Promise.withResolvers()
  let claim, snapshot, calls = 0, signal
  const pool = {
    async query(sql, args) {
      if (sql.includes('INSERT INTO app_generation_requests')) {
        claim = { key: args[0], status: 'running' }
        return { rowCount: 1 }
      }
      if (sql.includes('WITH claim AS MATERIALIZED')) {
        snapshot = args[4]
        claim.status = 'completed'
        saved.resolve()
        return { rowCount: 1, rows: [{ title: '可交互应用' }] }
      }
      if (sql.includes('SELECT r.status')) {
        return { rows: claim?.key === args[0] ? [{ status: claim.status, active: true, snapshot }] : [] }
      }
      if (sql.includes('SELECT snapshot FROM app_turns')) return { rows: snapshot ? [{ snapshot }] : [] }
      return { rows: [] }
    },
  }
  const server = createServer({
    env: { DEEPSEEK_API_KEY: 'test-only', UNLIMITED_LOCAL: 'true' },
    pool,
    generate: async () => { calls++; return { appName: '可交互应用', files: {}, criteria: [], steps: [] } },
    build: async () => ({ files: {}, previewHtml: '<p>ready</p>' }),
    verify: async (_, activeSignal) => {
      signal = activeSignal
      checking.resolve()
      await proceed.promise
      return { count: 1, interactive: true }
    },
  })
  server.on('request', (req, res) => {
    if (req.url === '/api/generate') res.once('close', disconnected.resolve)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { proceed.resolve(); server.close() })
  const origin = `http://127.0.0.1:${server.address().port}`
  const connection = new AbortController()
  const first = await fetch(origin + '/api/generate', { method: 'POST', headers, body: payload, signal: connection.signal })
  assert.equal(first.status, 200)
  await checking.promise
  connection.abort()
  await disconnected.promise
  assert.equal(signal.aborted, false)
  const statusUrl = origin + '/api/generate/status/' + requestKey
  const status = await fetch(statusUrl, { headers })
  assert.deepEqual(await status.json(), { state: 'running' })
  const other = await fetch(statusUrl, { headers: { authorization: `Bearer ${randomUUID()}` } })
  assert.equal(other.status, 404)
  proceed.resolve()
  await saved.promise
  const completed = await fetch(statusUrl, { headers })
  const result = await completed.json()
  assert.equal(result.state, 'completed')
  assert.equal(result.version.html, '<p>ready</p>')
  const replay = await fetch(origin + '/api/generate', { method: 'POST', headers, body: payload })
  assert.match(await replay.text(), /event: done/)
  assert.equal(calls, 1)
})
