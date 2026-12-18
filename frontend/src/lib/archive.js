const service = __EXPORT_SERVER_TEMPLATE__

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
function manifest(name, command, dependencies = {}) {
  return JSON.stringify({ name, private: true, type: 'module', devDependencies: dependencies, scripts: { start: command, dev: command } }, null, 2)
}

export function projectFiles(version) {
  const files = {
    'package.json': manifest('generated-project', 'node backend/server.mjs'),
    'frontend/package.json': manifest('generated-frontend', 'vite --host 127.0.0.1', { vite: '^7.2.2' }),
    'backend/package.json': manifest('generated-backend', 'node server.mjs'),
    'backend/server.mjs': service,
    'README.md': [
      '# 本地运行', '', '使用 Node.js 22，解压后在根目录执行 npm start，无需安装依赖。',
      '访问 http://127.0.0.1:3000，按 Ctrl+C 退出。也可以执行 node backend/server.mjs。',
      '前端独立开发：进入 frontend，执行 npm install 和 npm run dev，使用终端显示的地址。',
      '后端独立运行：进入 backend，执行 npm start，默认监听 3000 端口。',
      '修改 frontend 下的文件后刷新浏览器即可。后端负责静态资源与 /health。',
      '源版本 ' + version.id
    ].join('\n')
  }
  const doc = new DOMParser().parseFromString(version.html, 'text/html')
  let styles = 0
  let scripts = 0
  for (const node of doc.querySelectorAll('style,script:not([src])')) {
    if (!node.textContent.trim()) continue
    if (node.localName === 'style') {
      const file = 'src/style' + (++styles === 1 ? '' : styles) + '.css'
      files['frontend/' + file] = node.textContent
      const link = doc.createElement('link')
      link.rel = 'stylesheet'
      link.href = './' + file
      if (node.media) link.media = node.media
      if (node.id) link.id = node.id
      node.replaceWith(link)
    } else {
      const type = (node.getAttribute('type') || '').trim().toLowerCase()
      if (type && !['module','text/javascript','application/javascript'].includes(type)) continue
      const file = 'src/app' + (++scripts === 1 ? '' : scripts) + '.js'
      files['frontend/' + file] = node.textContent
      node.textContent = ''
      node.removeAttribute('async')
      node.removeAttribute('defer')
      node.setAttribute('src', './' + file)
    }
  }
  files['frontend/index.html'] = '<!doctype html>\n' + doc.documentElement.outerHTML
  return files
}

export function projectZip(version) {
  const files = projectFiles(version)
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
  return new Blob([...local, ...directory, end], { type: 'application/zip' })
}
export function downloadProject(version) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(projectZip(version))
  link.download = 'atoms-' + version.id + '.zip'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}
