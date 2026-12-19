import test from 'node:test'
import assert from 'node:assert/strict'
import { validateProjectResponse } from './project-response.js'

const valid = {
  files: {
    'src/App.vue': '<script setup lang="ts">import { ref } from \'vue\'; const count = ref(0)</script><template><button id="add" @click="count++">{{ count }}</button><p id="value">{{ count }}</p></template>',
    'src/style.css': 'button { color: rebeccapurple }',
  },
  featureDoc: '# 计数器\n\n点击按钮增加数字。',
  reply: '创建了可以交互的计数器。',
  criteria: ['显示初始值', '点击后增加', '窄屏可用'],
  steps: [
    { action: 'expect', selector: '#value', value: '0' },
    { action: 'click', selector: '#add' },
    { action: 'expect', selector: '#value', value: '1' },
  ],
}

test('validates structured Vue source and returns a normalized project', () => {
  const { sourceBytes, appName, ...normalized } = validateProjectResponse(JSON.stringify(valid))
  assert.equal(sourceBytes, Buffer.byteLength(Object.values(valid.files).join(''), 'utf8'))
  assert.equal(appName, '')
  assert.deepEqual({ ...normalized, files: { ...normalized.files } }, valid)
})

test('normalizes a planned feature document as metadata without allowing other files outside src', () => {
  const files = { ...valid.files, 'docs/FEATURES.md': valid.featureDoc }
  const result = validateProjectResponse(JSON.stringify({ ...valid, files, featureDoc: undefined }))
  assert.equal(result.featureDoc, valid.featureDoc)
  assert.deepEqual({ ...result.files }, valid.files)
  assert.throws(() => validateProjectResponse(JSON.stringify({
    ...valid, files: { ...files, 'docs/other.md': 'unexpected' },
  })), /不允许的文件路径/)
})

test('normalizes model formatting around JSON and standalone scripts before checking imports', () => {
  const fence = '\x60'.repeat(3)
  const files = { ...valid.files, 'src/lib/score.ts': '<script setup lang="ts">\nexport const score = 4\n</script>' }
  const result = validateProjectResponse(fence + 'json\n' + JSON.stringify({ ...valid, files }) + '\n' + fence)
  assert.equal(result.files['src/lib/score.ts'], 'export const score = 4')
  assert.equal(result.files['src/App.vue'], valid.files['src/App.vue'])
  files['src/lib/score.ts'] = '<script lang="ts">import value from "unapproved"</script>'
  assert.throws(() => validateProjectResponse(JSON.stringify({ ...valid, files })), /依赖/)
})

test('rejects incomplete, malformed, and non-interactive model responses', () => {
  for (const text of ['{', JSON.stringify({ ...valid, files: {} }), JSON.stringify({ ...valid, steps: [] }), JSON.stringify({ ...valid, criteria: ['only one'] })]) {
    assert.throws(() => validateProjectResponse(text))
  }
})

test('rejects traversal paths, unsupported extensions, and entrypoint overrides', () => {
  for (const file of ['src/../../secret.ts', 'src/.env', 'src/main.ts', 'src/App.jsx']) {
    assert.throws(() => validateProjectResponse(JSON.stringify({ ...valid, files: { ...valid.files, [file]: 'bad' } })))
  }
})

test('rejects unresolved relative imports and non-template package imports', () => {
  const missing = { ...valid, files: { ...valid.files, 'src/App.vue': '<script setup>import X from "./missing"</script><template><X /></template>' } }
  const external = { ...valid, files: { ...valid.files, 'src/App.vue': '<script setup>import x from "lodash"</script><template><div /></template>' } }
  assert.throws(() => validateProjectResponse(JSON.stringify(missing)), /未找到/)
  assert.throws(() => validateProjectResponse(JSON.stringify(external)), /依赖/)
})

test('ignores ordinary text in templates but rejects code network requests', () => {
  const labelOnly = { ...valid, files: { 'src/App.vue': '<template><p>Use fetch("/api") in your own browser console</p></template>' } }
  const network = { ...valid, files: { 'src/App.vue': '<script setup>fetch("https://example.test")</script><template><p>App</p></template>' } }
  assert.doesNotThrow(() => validateProjectResponse(JSON.stringify(labelOnly)))
  assert.throws(() => validateProjectResponse(JSON.stringify(network)), /网络请求/)
})

test('enforces source count, total bytes, and safe acceptance actions', () => {
  const manyFiles = Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`src/parts/P${i}.ts`, 'export {}']))
  assert.throws(() => validateProjectResponse(JSON.stringify({ ...valid, files: { ...valid.files, ...manyFiles } })), /文件数/)
  assert.throws(() => validateProjectResponse(JSON.stringify({ ...valid, files: { 'src/App.vue': 'x'.repeat(150 * 1024 + 1) } })), /150 KB/)
  assert.throws(() => validateProjectResponse(JSON.stringify({ ...valid, steps: [{ action: 'run', selector: 'button' }] })), /步骤/)
})
