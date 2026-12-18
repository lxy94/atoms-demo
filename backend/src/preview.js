const POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; media-src data: blob:; connect-src 'none'; form-action 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'"
// Runs inside the opaque sandbox only. Never bridge storage to the host.
function preparePreview() {
  for (const name of ['localStorage', 'sessionStorage']) {
    try {
      if (window[name]) continue
    } catch { /* sandboxed origin */ }
    const values = new Map()
    const storage = {
      get length() { return values.size },
      getItem(key) { return values.get(String(key)) ?? null },
      setItem(key, value) { values.set(String(key), String(value)) },
      removeItem(key) { values.delete(String(key)) },
      key(index) { return [...values.keys()][index] ?? null },
      clear() { values.clear() }
    }
    try { Object.defineProperty(window, name, { value: storage, configurable: true }) } catch {}
  }
  let reported = false
  function report(message) {
    if (reported) return
    reported = true
    document.documentElement.dataset.previewError = 'true'
    const alert = document.createElement('div')
    alert.setAttribute('role', 'alert')
    alert.style.cssText = 'position:fixed;bottom:6px;left:6px;right:6px;z-index:2147483647;padding:10px;background:#fff1e7;color:#8b3015;font:14px system-ui;overflow-wrap:anywhere'
    alert.textContent = '预览脚本错误 · ' + String(message).slice(0, 220)
    alert.onclick = () => alert.remove()
    document.documentElement.append(alert)
  }
  window.addEventListener('error', event => report(event.message + ' · 第 ' + event.lineno + ' 行'))
  window.addEventListener('unhandledrejection', event => report(event.reason))
  document.addEventListener('pointerdown', () => window.focus(), true)
}
const META = `<meta http-equiv="Content-Security-Policy" content="${POLICY}"><script>(${preparePreview.toString()})()</script>`

export function securePreviewDocument(html) {
  const source = typeof html === 'string' ? html : ''
  if (/<head\b[^>]*>/i.test(source)) return source.replace(/<head\b[^>]*>/i, match => `${match}${META}`)
  if (/<html\b[^>]*>/i.test(source)) return source.replace(/<html\b[^>]*>/i, match => `${match}<head>${META}</head>`)
  return `<!doctype html><html><head>${META}</head><body>${source}</body></html>`
}
