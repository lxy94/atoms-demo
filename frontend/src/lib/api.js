export async function consumeSseStream(body, onEvent, signal) {
  const reader = body.getReader(), decoder = new TextDecoder()
  let pending = ''
  const parse = block => {
    let event = 'message'; const data = []
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
    }
    if (data.length) { try { onEvent(event, JSON.parse(data.join('\n'))) } catch { /* ignore malformed or comment-only frames */ } }
  }
  const abort = () => reader.cancel(signal?.reason).catch(() => {})
  signal?.addEventListener('abort', abort, { once: true })
  try {
    while (true) {
      const { value, done } = await reader.read()
      pending += decoder.decode(value || new Uint8Array(), { stream: !done })
      const blocks = pending.split(/\r?\n\r?\n/); pending = blocks.pop() || ''
      for (const block of blocks) parse(block)
      if (done) break
    }
    if (pending.trim()) parse(pending)
  } finally { signal?.removeEventListener('abort', abort); reader.releaseLock?.() }
}
