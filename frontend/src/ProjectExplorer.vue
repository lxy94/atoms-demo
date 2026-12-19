<script setup>
import { computed, ref, watch } from 'vue'
import beautify from 'js-beautify/js/lib/beautifier.min.js'
import { ArrowDown, ArrowRight } from '@element-plus/icons-vue'
import { projectFiles, downloadProject } from './lib/archive.js'

const props = defineProps({ version: { type: Object, required: true } })
const files = computed(() => projectFiles(props.version))
const paths = computed(() => Object.keys(files.value).sort())
const selected = ref('frontend/src/App.vue')
const query = ref('')
const formatted = ref(true)
const copied = ref('')
const showTree = ref(true)
const collapsedFolders = ref(new Set())
const visible = computed(() => paths.value.filter(path => path.toLowerCase().includes(query.value.trim().toLowerCase())))
const treeRows = computed(() => {
  const folders = new Map()
  for (const path of visible.value) {
    const segments = path.split('/')
    let children = folders
    segments.forEach((name, depth) => {
      if (!children.has(name)) children.set(name, {
        name, depth, path: segments.slice(0, depth + 1).join('/'), children: new Map()
      })
      children = children.get(name).children
    })
  }
  function flatten(children) {
    const nodes = [...children.values()]
    const ordered = [...nodes.filter(node => node.children.size), ...nodes.filter(node => !node.children.size)]
    return ordered.flatMap(node => {
      const folder = Boolean(node.children.size)
      const open = folder && (Boolean(query.value.trim()) || !collapsedFolders.value.has(node.path))
      return [{ ...node, folder, open }, ...(open ? flatten(node.children) : [])]
    })
  }
  return flatten(folders)
})
function toggleFolder(path) {
  if (collapsedFolders.value.has(path)) collapsedFolders.value.delete(path)
  else collapsedFolders.value.add(path)
}
const raw = computed(() => files.value[selected.value] || '')
const code = computed(() => {
  const extension = selected.value.split('.').pop()
  const format = beautify[extension === 'vue' ? 'html' : ['ts', 'mjs', 'cjs'].includes(extension) ? 'js' : extension]
  if (!formatted.value || !format) return raw.value
  try { return format(raw.value, { indent_size: 2, wrap_line_length: 96, preserve_newlines: true }) }
  catch { return raw.value }
})
const lines = computed(() => code.value.split(/\r?\n/))
const lineTokens = computed(() => lines.value.map(line => {
  if (!line) return [{ text: ' ', type: 'plain' }]
  const extension = selected.value.split('.').pop()?.toLowerCase()
  const tokens = []
  const pattern = /(<!--[\s\S]*?-->|\/\/.*|\/\*.*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`)|(<\/?[A-Za-z][^>]*>)|(\b(?:import|export|from|const|let|var|function|return|if|else|for|while|class|extends|new|this|async|await|try|catch|throw|default|type|interface|as|in|of|true|false|null|undefined|switch|case|break|continue)\b)|(\b\d+(?:\.\d+)?\b)|([.#][\w-]+(?=\s*[,{:]))|([A-Za-z_$][\w$-]*(?=\s*:))|([{}()[\],.;=<>+*|!&?-])/g
  let cursor = 0
  for (const match of line.matchAll(pattern)) {
    const index = match.index
    if (index > cursor) tokens.push({ text: line.slice(cursor, index), type: 'plain' })
    const type = match[1] ? 'comment' : match[2] ? 'string' : match[3] ? 'tag' : match[4] ? 'keyword' : match[5] ? 'number' : match[6] ? 'selector' : match[7] && ['json', 'jsonc'].includes(extension) ? 'property' : match[8] ? 'punctuation' : 'plain'
    tokens.push({ text: match[0], type })
    cursor = index + match[0].length
  }
  if (cursor < line.length) tokens.push({ text: line.slice(cursor), type: 'plain' })
  return tokens
}))
watch(() => props.version.id, () => { selected.value = 'frontend/src/App.vue'; query.value = '' })
watch([selected, formatted], () => { copied.value = '' })
async function copy() {
  try { await navigator.clipboard.writeText(code.value); copied.value = '已复制' }
  catch { copied.value = '请手动复制' }
  setTimeout(() => { copied.value = '' }, 1800)
}
</script>

<template>
  <section class="explorer">
    <aside v-if="showTree">
      <input v-model="query" placeholder="搜索文件" aria-label="搜索文件" type="search">
      <nav class="paths" aria-label="前端源码目录">
        <template v-for="row in treeRows" :key="row.path">
          <button v-if="row.folder" type="button" class="folder" :aria-expanded="row.open"
            :style="{ '--depth': row.depth }" :disabled="Boolean(query.trim())" @click="toggleFolder(row.path)">
            <el-icon class="folder-chevron" aria-hidden="true"><component :is="row.open ? ArrowDown : ArrowRight" /></el-icon>{{ row.name }}
          </button>
          <button v-else type="button" class="file" :class="{ picked: selected === row.path }"
            :aria-current="selected === row.path ? 'true' : undefined" :title="row.path"
            :style="{ '--depth': row.depth }" @click="selected = row.path">
            <span class="file-icon" aria-hidden="true">{{ row.name.endsWith('.vue') ? '◈' : row.name.endsWith('.ts') ? 'TS' : row.name.endsWith('.css') ? '▤' : row.name.endsWith('.md') ? 'M' : row.name.endsWith('.json') ? '{}' : 'JS' }}</span>{{ row.name }}
          </button>
        </template>
        <small v-if="!visible.length">没有匹配的文件</small>
      </nav>
      <button class="export" @click="downloadProject(version)">↓ 导出项目 ZIP</button>
    </aside>
    <section class="editor">
      <header>
        <button class="tree-toggle" aria-label="切换目录树" @click="showTree = !showTree" :aria-expanded="showTree">▤</button>
        <div class="active-tab"><span aria-hidden="true">{{ selected.endsWith('.vue') ? '◈' : selected.endsWith('.ts') ? 'TS' : selected.endsWith('.css') ? '▤' : 'JS' }}</span>{{ selected.split('/').at(-1) }}<i aria-hidden="true">×</i></div>
        <button class="editor-action" @click="formatted = !formatted">{{ formatted ? '原文' : '格式化' }}</button>
        <button class="editor-action" @click="copy">{{ copied || '复制' }}</button>
      </header>
      <div class="source" :key="selected + formatted" tabindex="0" :aria-label="selected + ' 源码编辑区'">
        <div v-for="(tokens, i) in lineTokens" :key="i"><span class="line-number" aria-hidden="true">{{ i+1 }}</span><code><span v-for="(token, j) in tokens" :key="j" :class="'tok-' + token.type">{{ token.text }}</span></code></div>
      </div>
    </section>
  </section>
</template>

<style scoped>
.explorer{position:relative;flex:1;display:flex;min-width:0;min-height:0;border-top:1px solid #ededf1;color:#343642;font-size:13px;container-type:inline-size}
aside,.editor{display:flex;flex-direction:column;min-width:0}
aside{background:#fafafb;width:clamp(150px,24%,240px);padding:10px;border-right:1px solid #e8e8eb;gap:10px}
input,.export{background:white;border:1px solid #e5e5ea;border-radius:8px;padding:8px;min-width:0}
button{font:inherit;cursor:pointer;background:none;color:inherit;border:0;border-radius:6px;padding:6px}
button:hover,.picked{background:#ecefff;color:#3756cd}
.paths{flex:1;overflow:auto}
.paths button{display:block;text-align:left;width:100%;overflow-wrap:anywhere;padding-inline-start:calc(5px + var(--depth, 0) * 11px)}
.paths .folder{font-weight:600}
.paths .folder-chevron{display:inline-flex;width:16px;height:16px;margin-right:5px;vertical-align:middle;color:#838a9b;font-size:12px}
.paths .file-icon{display:inline-block;width:24px;font:600 10px monospace;color:#5573c9}
.export{border:1px solid #e5e5ea;background:white}
.editor{flex:1;background:#fff}
header{display:flex;align-items:center;height:42px;flex:none;padding:4px 8px;gap:6px;border-bottom:1px solid #e8eaf0;background:#f8f9fc}
.tree-toggle,.editor-action{flex:none;color:#6d7485;font-size:11px}
.active-tab{height:33px;max-width:55%;min-width:0;display:flex;align-items:center;gap:8px;padding:0 10px;border:1px solid #e6e8ef;border-bottom-color:#fff;border-radius:8px 8px 0 0;background:#fff;color:#374151;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.active-tab span{color:#6177d6;font:700 10px monospace}.active-tab i{margin-left:auto;color:#979cab;font-style:normal}
.source{overflow:auto;flex:1;padding:10px 0;background:#fff;scrollbar-color:#c8cbd4 transparent}
.source>div{display:flex;width:max-content;min-width:100%;min-height:22px}
.source code{display:block;white-space:pre;min-width:max-content;tab-size:2;color:#344054;font:12px/22px Consolas,'Cascadia Code',monospace;padding-right:24px}
.line-number{width:48px;flex:none;text-align:right;color:#a4a9b5;padding-right:14px;user-select:none;font:11px/22px Consolas,monospace}
.tok-keyword{color:#8b32c5;font-weight:600}.tok-string{color:#18845b}.tok-comment{color:#95a0b3;font-style:italic}.tok-tag{color:#c55b16}.tok-number{color:#b4416c}.tok-selector{color:#3671b9}.tok-property{color:#366fc1}.tok-punctuation{color:#8a5aa8}
@container(max-width:530px){aside{width:120px;padding:5px;font-size:11px}.editor header{font-size:11px;gap:2px}.line-number{width:34px;padding-right:8px}.source code{font-size:11px}.paths .folder-chevron,.file-icon{width:14px}}
</style>
