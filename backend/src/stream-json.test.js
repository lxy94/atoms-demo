import test from 'node:test'
import assert from 'node:assert/strict'
import { readProviderStream, readProviderText, validateGeneration } from './stream-json.js'

test('reports model output truncated at the provider token limit', async () => {
  const packet = JSON.stringify({ choices: [{ delta: { content: '{"files":' }, finish_reason: 'length' }] })
  const body = new Response('data: ' + packet + '\n\ndata: [DONE]\n\n').body
  await assert.rejects(readProviderText(body), {
    code: 'INVALID_PROJECT_RESPONSE',
    validationReason: 'provider_output_truncated',
  })
})

test('validates a complete generation and counts unicode HTML by UTF-8 bytes', () => {
  const html = '<h1>你好</h1>'
  assert.deepEqual(validateGeneration(JSON.stringify({ criteria: ['创建内容', '可编辑', '可预览'], html })), { criteria: ['创建内容', '可编辑', '可预览'], html })
})

test('rejects malformed, truncated, incomplete, or oversized output', () => {
  for (const text of ['{bad', '{"criteria":["a","b","c"],"html":"x', '{"criteria":["x"],"html":"x"}', '{"criteria":[],"html":"x"}']) {
    assert.throws(() => validateGeneration(text))
  }
  assert.throws(() => validateGeneration(JSON.stringify({ criteria: ['x'], html: 'x'.repeat(30 * 1024 + 1) })))
})

test('streams decoded HTML across provider and UTF-8 chunk boundaries', async () => {
  const expected = '<main>你好\\n🌱</main>'
  const modelText = JSON.stringify({ criteria: ['works', 'keeps state', 'responds'], html: expected })
  const packets = [...modelText].map(content => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`).join('') + 'data: [DONE]\n\n'
  const bytes = new TextEncoder().encode(packets)
  async function* chunks() { for (let i = 0; i < bytes.length; i += 7) yield bytes.slice(i, i + 7) }
  let streamed = ''
  const result = await readProviderStream(chunks(), part => { streamed += part })
  assert.equal(result.html, expected)
  assert.equal(streamed, expected)
})

test('collects structured project JSON across split UTF-8 and SSE boundaries', async () => {
  const modelText = JSON.stringify({ files: { 'src/App.vue': '<template><h1>你好</h1></template>' }, featureDoc: '# 🌱' })
  const packets = [...modelText].map(content => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\r\n\r\n`).join('') + 'data: [DONE]\r\n\r\n'
  const bytes = new TextEncoder().encode(packets)
  async function* chunks() { for (let i = 0; i < bytes.length; i += 3) yield bytes.slice(i, i + 3) }
  assert.equal(await readProviderText(chunks()), modelText)
})
