<script setup>
import { computed, ref, watch } from 'vue'
import beautify from 'js-beautify/js/lib/beautifier.min.js'
import { projectFiles, downloadProject } from './lib/archive.js'

const props = defineProps({ version: { type: Object, required: true } })
const files = computed(() => projectFiles(props.version))
const paths = computed(() => Object.keys(files.value).filter(p => p.startsWith('frontend/')).sort())
const selected = ref('frontend/index.html')
const query = ref('')
const formatted = ref(true)
const copied = ref('')
const showTree = ref(true)
const visible = computed(() => paths.value.filter(path => path.toLowerCase().includes(query.value.trim().toLowerCase())))
const raw = computed(() => files.value[selected.value] || '')
const code = computed(() => {
  const format = beautify[selected.value.split('.').pop()]
  if (!formatted.value || !format) return raw.value
  try { return format(raw.value, { indent_size: 2, wrap_line_length: 96, preserve_newlines: true }) }
  catch { return raw.value }
})
const lines = computed(() => code.value.split(/\r?\n/))
watch(() => props.version.id, () => { selected.value = 'frontend/index.html'; query.value = '' })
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
      <strong>⌄　frontend</strong>
      <div class="paths">
        <button v-for="path in visible" :key="path" :class="{ picked: selected === path }" @click="selected = path">
          <span>{{ path.endsWith('.js') ? 'JS' : path.endsWith('.css') ? '#' : path.endsWith('.html') ? '&lt;&gt;' : '{}' }}</span>{{ path.slice(9) }}
        </button>
        <small v-if="!visible.length">没有匹配的文件</small>
      </div>
      <button class="export" @click="downloadProject(version)">↓ 导出项目 ZIP</button>
    </aside>
    <section class="editor">
      <header>
        <button @click="showTree = !showTree" :aria-expanded="showTree">文件</button>
        <strong :title="selected">{{ selected.slice(9) }}</strong>
        <button @click="formatted = !formatted">{{ formatted ? '查看原文' : '格式化' }}</button>
        <button @click="copy">{{ copied || '复制' }}</button>
      </header>
      <div class="source" :key="selected + formatted" tabindex="0">
        <div v-for="(line, i) in lines" :key="i"><span aria-hidden="true">{{ i+1 }}</span><code>{{ line || ' ' }}</code></div>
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
.paths button{display:block;text-align:left;width:100%;overflow-wrap:anywhere}
.paths span{display:inline-block;width:24px;font:600 11px monospace;color:#5573c9}
.export{border:1px solid #e5e5ea;background:white}
.editor{flex:1;background:#fff}
header{display:flex;align-items:center;padding:6px;gap:6px;border-bottom:1px solid #eeeeef;background:#fafafb}
header strong{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#3854bc}
.source{overflow:auto;flex:1;padding:10px 0}
.source>div{display:flex}
.source span{width:46px;flex:none;text-align:right;color:#929bb0;padding-right:12px;user-select:none;font:12px/22px monospace}
code{white-space:pre-wrap;overflow-wrap:anywhere;min-width:0;tab-size:2;color:#304776;font:13px/22px Consolas,monospace;padding-right:12px}
@container(max-width:530px){aside{width:120px;padding:5px;font-size:11px}.editor header{font-size:11px;gap:0}.source span{width:30px;padding-right:6px}code{font-size:11px}.paths span{display:none}}
</style>
