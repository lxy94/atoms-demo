import { describe, expect, it, vi } from 'vitest'
import { consumeSseStream, waitForGeneratedVersion } from './api.js'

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

it('recovers the saved version by polling the original request and stops after success', async () => {
  const headers = { Authorization: 'Bearer test-only' }
  const version = { id: 'version-id', html: '<main>Ready</main>' }
  const fetchStatus = vi.fn()
    .mockResolvedValueOnce({ ok: false, status: 503 })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ state: 'running' }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ state: 'completed', version }) })
  vi.useFakeTimers()
  vi.stubGlobal('fetch', fetchStatus)
  try {
    const result = waitForGeneratedVersion('https://api.example', 'request-id', headers, new AbortController().signal)
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(result).resolves.toEqual(version)
    expect(fetchStatus).toHaveBeenCalledTimes(3)
    for (const [url, options] of fetchStatus.mock.calls) {
      expect(url).toBe('https://api.example/api/generate/status/request-id')
      expect(options.headers).toEqual(headers)
      expect(options.method).toBeUndefined()
    }
  } finally {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})
