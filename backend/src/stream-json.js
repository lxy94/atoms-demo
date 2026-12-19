export const MAX_HTML_BYTES = 30 * 1024

export function validateGeneration(text) {
  let value
  try { value = JSON.parse(text) } catch { throw new Error('Model returned incomplete or invalid JSON') }
  if (!value || !Array.isArray(value.criteria) || value.criteria.length < 3 || value.criteria.length > 5 || value.criteria.some(x => typeof x !== 'string' || !x.trim())) throw new Error('Model response must include 3 to 5 acceptance criteria')
  if (typeof value.html !== 'string' || !value.html.trim()) throw new Error('Model response is missing HTML')
  if (Buffer.byteLength(value.html, 'utf8') > MAX_HTML_BYTES) throw new Error('Generated HTML exceeds 30 KB')
  return { ...(Array.isArray(value.steps) ? { steps: value.steps } : {}), ...(typeof value.appName === 'string' ? { appName: [...value.appName.trim()].slice(0, 12).join('') } : {}), ...(typeof value.reply === 'string' ? { reply: value.reply.slice(0, 500) } : {}), criteria: value.criteria.map(x => x.trim()), html: value.html }
}

export async function readProviderStream(body, onContent = () => {}) {
  const decoder = new TextDecoder()
  let pending = '', content = '', htmlStart = -1, htmlCursor = -1, htmlEnded = false
  const emitHtml = () => {
    if (htmlStart < 0) {
      const match = /"html"\s*:\s*"/.exec(content)
      if (!match) return
      htmlStart = match.index; htmlCursor = match.index + match[0].length
    }
    let plainStart = htmlCursor
    while (htmlCursor < content.length && !htmlEnded) {
      const char = content[htmlCursor]
      if (char === '"') {
        if (htmlCursor > plainStart) onContent(content.slice(plainStart, htmlCursor))
        htmlCursor++; htmlEnded = true; return
      }
      if (char === '\\') {
        if (htmlCursor > plainStart) onContent(content.slice(plainStart, htmlCursor))
        let end = htmlCursor + 2
        if (content[htmlCursor + 1] === 'u') end = htmlCursor + 6
        if (end > content.length) { plainStart = htmlCursor; return }
        const token = content.slice(htmlCursor, end)
        try { onContent(JSON.parse(`"${token}"`)) } catch { throw new Error('Invalid JSON escape in streamed HTML') }
        htmlCursor = end; plainStart = htmlCursor; continue
      }
      htmlCursor++
    }
    if (htmlCursor > plainStart && !htmlEnded) onContent(content.slice(plainStart, htmlCursor))
  }
  for await (const chunk of body) {
    pending += decoder.decode(chunk, { stream: true })
    const lines = pending.split(/\r?\n/); pending = lines.pop() || ''
    for (const line of lines) {
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (data === '[DONE]') continue
      let packet
      try { packet = JSON.parse(data) } catch { continue }
      const delta = packet.choices?.[0]?.delta?.content
      if (typeof delta === 'string') { content += delta; emitHtml() }
    }
  }
  pending += decoder.decode()
  return validateGeneration(content)
}

export async function readProviderText(body, onContent = () => {}) {
  const decoder = new TextDecoder()
  let pending = '', content = '', truncated = false
  const consume = line => {
    if (!line.startsWith('data:')) return
    const data = line.slice(5).trim()
    if (!data || data === '[DONE]') return
    let packet
    try { packet = JSON.parse(data) } catch { return }
    const choice = packet.choices?.[0]
    truncated ||= choice?.finish_reason === 'length'
    const delta = choice?.delta?.content
    if (typeof delta === 'string') {
      content += delta
      if (Buffer.byteLength(content, 'utf8') > 220 * 1024) throw new Error('Model project response exceeds 220 KB')
      onContent(delta)
    }
  }
  for await (const chunk of body) {
    pending += decoder.decode(chunk, { stream: true })
    const lines = pending.split(/\r?\n/)
    pending = lines.pop() || ''
    for (const line of lines) consume(line)
  }
  pending += decoder.decode()
  if (pending) for (const line of pending.split(/\r?\n/)) consume(line)
  if (truncated) throw Object.assign(new Error('模型达到输出长度限制，请保留所有功能并精简源码与文档'), {
    code: 'INVALID_PROJECT_RESPONSE',
    validationReason: 'provider_output_truncated',
  })
  return content
}
