import { describe, expect, it } from 'vitest'
import { consumeSseStream } from './api.js'

describe('SSE consumer', () => {
  it('handles split UTF-8 characters and event frames without losing data', async () => {
    const bytes = new TextEncoder().encode('event: delta\ndata: {"text":"你好 🌱"}\n\nevent: done\ndata: {"html":"<h1>完</h1>"}\n\n')
    let offset = 0
    const body = { getReader: () => ({ read: async () => { if (offset >= bytes.length) return { done: true }; const value = bytes.slice(offset, offset += 2); return { value, done: false } }, releaseLock() {} }) }
    const events = []
    await consumeSseStream(body, (type, data) => events.push([type, data]))
    expect(events).toEqual([['delta', { text: '你好 🌱' }], ['done', { html: '<h1>完</h1>' }]])
  })
})
