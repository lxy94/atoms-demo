const POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; media-src data: blob:; connect-src 'none'; form-action 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'"
const META = `<meta http-equiv="Content-Security-Policy" content="${POLICY}">`

export function securePreviewDocument(html) {
  const source = typeof html === 'string' ? html : ''
  if (/<head\b[^>]*>/i.test(source)) return source.replace(/<head\b[^>]*>/i, match => `${match}${META}`)
  if (/<html\b[^>]*>/i.test(source)) return source.replace(/<html\b[^>]*>/i, match => `${match}<head>${META}</head>`)
  return `<!doctype html><html><head>${META}</head><body>${source}</body></html>`
}
