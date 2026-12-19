import test from 'node:test'
import assert from 'node:assert/strict'
import { buildProject } from './project-builder.js'

test('builds the saved Vue source into one self-contained preview bundle', async () => {
  const result = await buildProject({ files: {
    'src/App.vue': '<script setup lang="ts">\nimport { ref } from "vue"\nconst count = ref(0)\n</script><template><main><button id="add" @click="count++">增加</button><p id="count">{{ count }}</p></main></template>',
    'src/style.css': 'body { font-family: sans-serif } button { color: rebeccapurple }',
  } })
  assert.match(result.previewHtml, /增加/)
  assert.match(result.previewHtml, /type="module"/)
  assert.match(result.previewHtml, /application\/javascript|const /)
  const markup = result.previewHtml.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '<script></script>')
  assert.doesNotMatch(markup, /\b(?:src|href)=["'](?:\.\/)?assets\//)
  assert.ok(result.files['src/main.ts'])
  assert.ok(result.buildMs >= 0)
})

test('rejects generated file maps before any build work', async () => {
  await assert.rejects(buildProject({ files: { '../escape.ts': 'bad' } }), /不允许|src\/App/)
})
