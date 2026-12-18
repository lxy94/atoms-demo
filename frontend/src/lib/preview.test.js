import { describe, expect, it } from 'vitest'
import { securePreviewDocument } from './preview.js'

describe('sandbox preview policy', () => {
  it('keeps inline prototype behavior while blocking network access', () => {
    const html = securePreviewDocument('<html><head><style>body{color:red}</style></head><body><script>ok()</script></body></html>')
    expect(html).toMatch(/script-src 'unsafe-inline'/)
    expect(html).toMatch(/connect-src 'none'/)
    expect(html).toContain('<style>body{color:red}</style>')
    expect(html).toContain('<script>ok()</script>')
  })
  it('wraps fragments in a full document', () => {
    expect(securePreviewDocument('<h1>demo</h1>')).toContain('<body><h1>demo</h1></body>')
  })
})
