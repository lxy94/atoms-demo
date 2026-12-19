import { describe, expect, it } from 'vitest'
import { projectFiles, projectZip } from './archive.js'

function localZipNames(blob) {
  const bytes = new Uint8Array(blob)
  const view = new DataView(bytes.buffer)
  const decoder = new TextDecoder()
  const names = []
  let offset = 0
  while (offset + 30 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
    const compressedSize = view.getUint32(offset + 18, true)
    const nameLength = view.getUint16(offset + 26, true)
    const extraLength = view.getUint16(offset + 28, true)
    const nameStart = offset + 30
    names.push(decoder.decode(bytes.slice(nameStart, nameStart + nameLength)))
    offset = nameStart + nameLength + extraLength + compressedSize
  }
  return names
}

describe('generated project archive', () => {
  const version = {
    id: 'v-1',
    title: '任务清单',
    featureDoc: '# 任务清单功能说明\n\n可以创建和完成任务。',
    files: {
      'index.html': '<div id="app"></div>',
      'package.json': '{"scripts":{"dev":"vite"}}',
      'src/main.ts': "import App from './App.vue'",
      'src/App.vue': '<template><h1>任务清单</h1></template>',
      'src/components/TaskItem.vue': '<template><li>任务</li></template>',
    },
  }

  it('uses the exact verified project files and includes feature documentation', () => {
    const files = projectFiles(version)
    expect(files['src/App.vue']).toBe(version.files['src/App.vue'])
    expect(files['src/components/TaskItem.vue']).toBe(version.files['src/components/TaskItem.vue'])
    expect(files['package.json']).toBe(version.files['package.json'])
    expect(files['docs/FEATURES.md']).toBe(version.featureDoc)
    expect(files['README.md']).toContain('npm run dev')
  })

  it('preserves nested source directories in the ZIP file list', async () => {
    const blob = projectZip(version)
    const arrayBuffer = await new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result)
      reader.onerror = () => reject(reader.error)
      reader.readAsArrayBuffer(blob)
    })
    const names = localZipNames(arrayBuffer)
    expect(names).toContain('src/components/TaskItem.vue')
    expect(names).toContain('docs/FEATURES.md')
    expect(names).toContain('src/App.vue')
  })
})
