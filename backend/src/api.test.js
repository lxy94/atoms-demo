import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from './server.js'
import { buildProject } from './project-builder.js'
import { verifyApp } from './verify.js'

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
  const server = createServer({ env: { DEEPSEEK_API_KEY: 'test-only', RATE_LIMIT_SALT: 'salt' }, pool,
    verify: async ({ html }) => { verifiedHtml = html; return { count: 1, interactive: true } },
    build: async ({ files }) => { builds++; return { files: { 'src/App.vue': files['src/App.vue'], 'src/main.ts': 'platform main' }, previewHtml: '<!doctype html><script type="module">mount()</script>', buildMs: 2, bundleBytes: 48 } },
    generate: async ({ onEvent }) => { modelCalls++; onEvent('model_delta', { text: 'never stream code fragments' }); return { appName: '嗨', reply: '页面已生成', featureDoc: '# 功能说明', files: { 'src/App.vue': '<template><h1>嗨</h1></template>' }, criteria: ['显示标题', '可以互动', '适配屏幕'], steps: [{ action: 'expect', selector: 'h1', value: '嗨' }] } } })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close())
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/generate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: '生成页面' }) })
  const stream = await response.text()
  assert.equal(response.status, 200)
  assert.doesNotMatch(stream, /event: delta/)
  assert.match(stream, /event: done/)
  assert.equal(modelCalls, 1); assert.equal(state.used, 1); assert.equal(builds, 1)
  assert.match(verifiedHtml, /mount\(\)/)
})

test('runs generated Vue source through the real build and browser acceptance pipeline', async t => {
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
  const server = createServer({
    env: { DEEPSEEK_API_KEY: 'test-only', RATE_LIMIT_SALT: 'salt' }, pool,
    generate: async () => ({
      appName: '计数器验收', reply: '已生成可操作的计数器。', featureDoc: '# 计数器',
      files: { 'src/App.vue': '<script setup lang="ts">\nimport { ref } from "vue"\nconst count = ref(0)\n</script><template><main><button id="add" @click="count++">增加</button><p id="count">{{ count }}</p></main></template>' },
      criteria: ['显示初始计数', '点击后加一', '控件可见'],
      steps: [
        { action: 'expect', selector: '#count', value: '0' },
        { action: 'click', selector: '#add' },
        { action: 'expect', selector: '#count', value: '1' },
      ],
    }),
    build: buildProject,
    verify: verifyApp,
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close())
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/generate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: '生成可点击后加一的计数器' }) })
  const stream = await response.text()
  assert.equal(response.status, 200)
  assert.match(stream, /event: done/)
  assert.match(stream, /增加/)
  assert.equal(state.used, 1)
})
