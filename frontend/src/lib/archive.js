import service from '../../../backend/src/export-server.txt?raw'

// ZIP store method: little-endian headers, UTF-8 filenames, no compression.
function fields(...values) {
  const bytes = new Uint8Array(values.reduce((n, v) => n + (Array.isArray(v) ? 4 : 2), 0))
  const view = new DataView(bytes.buffer)
  let offset = 0
  for (const value of values) {
    if (Array.isArray(value)) { view.setUint32(offset, value[0], true); offset += 4 }
    else { view.setUint16(offset, value, true); offset += 2 }
  }
  return bytes
}
function crc32(bytes) {
  let crc = -1
  for (const byte of bytes) {
    crc ^= byte
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  return ~crc
}
export function downloadProject(version) {
  const files = {
    'frontend/index.html': version.html,
    'backend/server.mjs': version.service || service,
    'README.txt': 'Node.js 22 · 在解压目录执行 node backend/server.mjs，访问 http://127.0.0.1:3000 。后端提供静态页面和 /health。\n版本 ' + version.id
  }
  const encoder = new TextEncoder()
  const local = [], directory = []
  let offset = 0
  for (const [filename, source] of Object.entries(files)) {
    const name = encoder.encode(filename), data = encoder.encode(source)
    const common = [20, 2048, 0, 0, 33, [crc32(data)], [data.length], [data.length], name.length, 0]
    const header = fields([0x04034b50], ...common)
    local.push(header, name, data)
    directory.push(fields([0x02014b50], 20, ...common, 0, 0, 0, [0], [offset]), name)
    offset += header.length + name.length + data.length
  }
  const count = directory.length / 2
  const end = fields([0x06054b50], 0, 0, count, count, [directory.reduce((n, part) => n + part.length, 0)], [offset], 0)
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([...local, ...directory, end], { type: 'application/zip' }))
  link.download = 'atoms-' + version.id + '.zip'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}
