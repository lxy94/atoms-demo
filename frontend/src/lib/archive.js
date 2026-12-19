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
export function projectFiles(version) {
  const files = {
    'package.json': JSON.stringify({
      name: 'generated-vue-app', private: true, type: 'module',
      scripts: { dev: 'vite --host 127.0.0.1', build: 'vue-tsc --noEmit && vite build', preview: 'vite preview --host 127.0.0.1', typecheck: 'vue-tsc --noEmit' },
      dependencies: { vue: '^3.5.24' },
      devDependencies: { vite: '^7.2.2', '@vitejs/plugin-vue': '^6.0.1', typescript: '^5.9.3', 'vue-tsc': '^3.1.3' }
    }, null, 2),
    'vite.config.js': "import { defineConfig } from 'vite'\nimport vue from '@vitejs/plugin-vue'\n\nexport default defineConfig({ base: './', plugins: [vue()], build: { modulePreload: { polyfill: false } } })\n",
    'tsconfig.json': JSON.stringify({ compilerOptions: { target: 'ES2022', useDefineForClassFields: true, module: 'ESNext', moduleResolution: 'Bundler', strict: true, jsx: 'preserve', resolveJsonModule: true, isolatedModules: true, esModuleInterop: true, lib: ['ES2022', 'DOM', 'DOM.Iterable'], skipLibCheck: true, noEmit: true, types: ['vite/client'] }, include: ['src/**/*.ts', 'src/**/*.vue'] }, null, 2),
    'src/vite-env.d.ts': '/// <reference types="vite/client" />\n',
    'README.md': featureDocument(version)
  }
  // New versions use the exact project snapshot that was built and verified on the server.
  // The HTML converter below exists only for previously saved HTML-only turns.
  if (version.files && typeof version.files === 'object' && !Array.isArray(version.files)) {
    const canonical = { ...version.files }
    const featureDoc = typeof version.featureDoc === 'string' && version.featureDoc.trim()
      ? version.featureDoc
      : featureDocument(version)
    canonical['docs/FEATURES.md'] = featureDoc
    canonical['README.md'] = canonical['README.md'] || [
      `# ${version.title || 'Generated Vue app'}`,
      '',
      'Vue 3 + TypeScript + Vite frontend generated and verified by Atoms Demo.',
      '',
      '## Local development',
      'Run `npm install`, then `npm run dev`. Run `npm run typecheck` and `npm run build` to verify and build the app.',
      '',
      '## Feature documentation',
      'See [`docs/FEATURES.md`](docs/FEATURES.md) for the requirements, implemented behavior and acceptance criteria.',
    ].join('\n')
    return canonical
  }
  const doc = new DOMParser().parseFromString(version.html, 'text/html')
  let styles = 0
  let scripts = 0
  for (const node of doc.querySelectorAll('style,script:not([src])')) {
    if (!node.textContent.trim()) continue
    if (node.localName === 'style') {
      const file = 'src/style' + (++styles === 1 ? '' : styles) + '.css'
      files[file] = node.textContent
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
      files[file] = node.textContent
      node.textContent = ''
      node.removeAttribute('async')
      node.removeAttribute('defer')
      node.setAttribute('src', './' + file)
    }
  }
  const generatedScripts = [...doc.querySelectorAll('script[src^="./src/"]')]
  const generatedStyles = [...doc.querySelectorAll('link[href^="./src/"]')]
  const imports = generatedStyles.map(link => {
    const path = link.getAttribute('href').replace('./src/', './')
    return 'import ' + JSON.stringify(path)
  })
  const scriptSources = generatedScripts.map((script, index) => {
    const path = script.getAttribute('src').replace('./src/', './')
    imports.push('import script' + index + ' from ' + JSON.stringify(path + '?raw'))
    return '{ source: script' + index + ', type: ' + JSON.stringify(script.type) + ' }'
  })
  for (const element of [...generatedScripts, ...generatedStyles]) element.remove()
  files['src/page.html'] = doc.body.innerHTML
  files['src/App.vue'] = [
    '<script setup lang="ts">',
    "import { onMounted } from 'vue'",
    "import markup from './page.html?raw'",
    ...imports,
    '',
    'const scripts: Array<{ source: string; type: string }> = [' + scriptSources.join(', ') + ']',
    'onMounted(() => {',
    '  for (const { source, type } of scripts) {',
    "    const script = document.createElement('script')",
    '    script.type = type',
    '    script.textContent = source',
    '    document.body.append(script)',
    '  }',
    '})',
    '</script>',
    '',
    '<template>',
    '  <div style="display: contents" v-html="markup"></div>',
    '</template>',
    ''
  ].join('\n')
  files['src/main.ts'] = "import { createApp } from 'vue'\nimport App from './App.vue'\n\ncreateApp(App).mount('#vue-root')\n"
  doc.body.innerHTML = '<div id="vue-root" style="display: contents"></div><script type="module" src="./src/main.ts"></script>'
  files['index.html'] = '<!doctype html>\n' + doc.documentElement.outerHTML
  return files
}

function featureDocument(version) {
  const features = version.workflow?.confirmedFeatures || []
  const decisions = version.workflow?.decisions || []
  const criteria = (version.criteria || []).map(item => typeof item === 'string' ? item : item.text).filter(Boolean)
  return [
    `# ${version.title || '应用功能说明'}`,
    '',
    '## 应用简介',
    version.reply || version.prompt || '由 Atoms Demo 生成的前端应用。',
    '',
    '## 用户需求',
    version.prompt || '未提供',
    '',
    '## 已确认功能',
    ...(features.length ? features.map(item => `- **${item.title}**：${item.description}`) : ['- 本版本未保存结构化功能清单。']),
    '',
    ...(decisions.length ? ['## 技术与设计决策', ...decisions.map(item => `- ${item}`), ''] : []),
    '## 验收项',
    ...(criteria.length ? criteria.map(item => `- ${item}`) : ['- 暂无验收项']),
    '',
    '## 本地运行',
    '需要 Node.js 运行环境。在本目录执行 `npm install`，然后执行 `npm run dev`；执行 `npm run typecheck` 和 `npm run build` 可检查类型并构建。',
    '',
    `版本 ID：${version.id || 'unknown'}`,
  ].join('\n')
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
