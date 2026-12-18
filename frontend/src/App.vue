<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { ArrowDown, ArrowUp, CircleCheck, Clock, CopyDocument, Document, Download, Files, MagicStick, Monitor, Refresh, Setting, VideoPlay } from '@element-plus/icons-vue'
import { consumeSseStream } from './lib/api.js'
import { securePreviewDocument } from './lib/preview.js'
import { createWorkspaceStore, VERSION_LIMIT } from './lib/workspace.js'

const store = createWorkspaceStore()
const quota = ref({ remaining: 20, limit: 20, online: false })
const prompt = ref('')
const busy = ref(false)
const stage = ref('')
const frameKey = ref(0)
const activeTab = ref('preview')
const criteriaOpen = ref(false)
const historyOpen = ref(false)
const collapsed = ref(false)
const expanded = ref(false)
const previewScale = ref(1)
const vFitPreview = {
  mounted(el) {
    if (!window.ResizeObserver) return
    el.observer = new ResizeObserver(([entry]) => {
      const height = entry.contentRect.height
      previewScale.value = Math.min(1, Math.max(0.65, height / 680))
    })
    el.observer.observe(el)
  },
  unmounted(el) { el.observer?.disconnect() }
}
const previewPanel = ref(null)
function showPanel(history) {
  collapsed.value = false
  historyOpen.value = history
}
function showPreview() {
  activeTab.value = 'preview'
  if (window.innerWidth <= 800) previewPanel.value?.scrollIntoView()
}
function exitPreview(event) {
  if (event.key === 'Escape') expanded.value = false
}
onMounted(() => window.addEventListener('keydown', exitPreview))
onUnmounted(() => window.removeEventListener('keydown', exitPreview))
let activeRequest = null
let quotaSequence = 0
const error = ref('')
const sampleHtml = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>轻量任务板</title><style>*{box-sizing:border-box}body{margin:0;background:#f5f7fb;color:#172033;font:15px Inter,system-ui,sans-serif}.wrap{max-width:720px;margin:60px auto;padding:28px;background:white;border:1px solid #e7ebf2;border-radius:20px;box-shadow:0 20px 70px #25345b12}h1{margin:0 0 8px;font-size:28px}.muted{color:#7e889b}.row{display:flex;gap:10px;margin:24px 0}input{flex:1;min-width:0;padding:13px;border:1px solid #dce2ec;border-radius:10px;font-size:15px}button{border:0;border-radius:10px;padding:12px 17px;background:#635bff;color:white;font-weight:650;cursor:pointer}ul{list-style:none;padding:0;margin:0}li{display:flex;align-items:center;gap:12px;padding:14px 4px;border-bottom:1px solid #edf0f5}.check{width:20px;height:20px;accent-color:#635bff}.done{text-decoration:line-through;color:#929bad}.tag{margin-left:auto;color:#635bff;background:#f0efff;padding:5px 9px;border-radius:99px;font-size:12px}</style><main class="wrap"><h1>轻量任务板</h1><div class="muted">把脑海里的事，整理成今天可以完成的下一步。</div><div class="row" id="form"><input id="task" placeholder="添加一项任务…" autocomplete="off"><button type="button" id="add">添加任务</button></div><ul id="list"><li><input class="check" type="checkbox"><span>梳理本周最重要的三件事</span><span class="tag">今天</span></li><li><input class="check" type="checkbox"><span>为项目准备一个可点击的原型</span><span class="tag">进行中</span></li></ul><p class="muted" id="count">2 项待办 · 点击复选框完成</p></main><script>const f=document.querySelector('#add'),i=document.querySelector('#task'),l=document.querySelector('#list');function bind(){document.querySelectorAll('.check').forEach(c=>c.onchange=()=>{c.nextElementSibling.classList.toggle('done',c.checked);document.querySelector('#count').textContent='任务已更新 · 点击复选框切换状态'})}f.onclick=()=>{if(!i.value.trim())return;const li=document.createElement('li');li.innerHTML='<input class="check" type="checkbox"><span></span><span class="tag">新任务</span>';li.querySelector('span').textContent=i.value.trim();l.prepend(li);i.value='';bind()};bind()<\/script></html>`
const criteria = ref([
  { text: '可以添加新的任务', checked: false },
  { text: '可以勾选任务完成状态', checked: false },
  { text: '布局适配常见屏幕尺寸', checked: false },
])
const versions = ref([{ id: 'sample', title: '轻量任务板', prompt: '示例应用 · 可直接体验', html: sampleHtml, criteria: criteria.value, createdAt: new Date().toISOString(), sample: true }])
const current = computed(() => versions.value.find(v => v.id === activeId.value) || versions.value[0])
const activeId = ref('sample')
const currentHtml = computed(() => current.value?.html || sampleHtml)
const previewHtml = computed(() => securePreviewDocument(currentHtml.value))
const completed = computed(() => criteria.value.filter(c => c.checked).length)

function load() {
  const data = store.load()
  if (data.versions.length) {
    versions.value = data.versions
    activeId.value = data.activeId || versions.value[0].id
    criteria.value = data.criteria.length ? data.criteria : criteria.value
  }
}
function persist() {
  try { store.save({ versions: versions.value, activeId: activeId.value, criteria: criteria.value }) } catch { error.value = '浏览器存储空间不足，当前会话仍可继续使用。' }
}
watch([versions, activeId, criteria], persist, { deep: true })
function selectVersion(version) { showPreview(); activeId.value = version.id; if (version.criteria) criteria.value = version.criteria; frameKey.value++; }
const promptInput = ref(null)
async function improve(version) {
  if (busy.value) return
  selectVersion(version)
  showPanel(false)
  error.value = ''
  await nextTick()
  promptInput.value?.focus()
}
function addVersion(version, sourceId) {
  const list = [version, ...versions.value]
  if (list.length > VERSION_LIMIT) {
    // Retain the source even when editing the oldest saved version.
    list.splice(list.at(-1).id === sourceId ? -2 : -1, 1)
  }
  versions.value = list
  selectVersion(version)
}
function restoreVersion(version) {
  const restored = { ...version, criteria: version.criteria?.map(item => ({ ...item })), id: crypto.randomUUID(), title: `${version.title} · 恢复`, createdAt: new Date().toISOString() }
  addVersion(restored, version.id)
}
async function refreshQuota() {
  const origin = import.meta.env.VITE_API_BASE_URL
  if (!origin) return
  const sequence = ++quotaSequence
  try {
    const response = await fetch(`${origin}/health`)
    if (!response.ok) throw new Error('Health check failed')
    const data = await response.json()
    if (sequence === quotaSequence) quota.value = { ...data, online: true }
  } catch {
    if (sequence === quotaSequence) quota.value.online = false
  }
}
async function generate() {
  const text = prompt.value.trim()
  if (!text || busy.value || quota.value.remaining <= 0) return
  const origin = import.meta.env.VITE_API_BASE_URL
  if (!origin) { error.value = '生成服务尚未配置。你仍可体验右侧示例应用。'; return }
  const source = current.value
  const previousCriteria = criteria.value.map(c => c.text)
  const request = new AbortController()
  activeRequest = request
  const isCurrent = () => activeRequest === request && !request.signal.aborted
  let pendingCriteria
  let html
  let failure
  error.value = ''
  busy.value = true
  stage.value = '正在连接生成服务…'
  try {
    const response = await fetch(`${origin}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: text, currentHtml: source.html, previousCriteria }),
      signal: request.signal
    })
    if (!isCurrent()) return
    if (!response.ok) {
      const body = await response.json().catch(() => ({}))
      throw new Error(body.message || `请求失败 (${response.status})`)
    }
    await consumeSseStream(response.body, (type, data) => {
      if (!isCurrent() || html || failure) return
      if (type === 'status') stage.value = data.stage || '正在生成…'
      // Deltas are fragments of provider JSON, never a preview document.
      if (type === 'criteria' && Array.isArray(data.items)) {
        pendingCriteria = data.items.map(text => ({ text, checked: false }))
      }
      if (type === 'error') failure = data.message || '生成失败。'
      if (type === 'done' && typeof data.html === 'string' && data.html.trim()) html = data.html
    }, request.signal)
    if (!isCurrent() || current.value.id !== source.id) return
    if (!html) throw new Error(failure || '生成中断，已保留原页面，请重试。')
    const version = {
      id: crypto.randomUUID(), title: text.slice(0, 34), prompt: text,
      parentId: source.id, parentTitle: source.title, html,
      criteria: pendingCriteria || previousCriteria.map(text => ({ text, checked: false })),
      createdAt: new Date().toISOString()
    }
    addVersion(version, source.id)
    if (prompt.value.trim() === text) prompt.value = ''
  } catch (e) {
    if (isCurrent()) error.value = e.message || '生成失败，请稍后重试。'
  } finally {
    if (isCurrent()) finishRequest()
  }
}
function finishRequest() {
  activeRequest = null
  busy.value = false
  stage.value = ''
  refreshQuota()
}
function stop() {
  const request = activeRequest
  if (!request) return
  finishRequest()
  request.abort()
}
function copyPrompt(text) { navigator.clipboard?.writeText(text) }
function downloadHtml() { const blob = new Blob([current.value?.html || ''], { type: 'text/html' }); const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = 'atoms-demo.html'; a.click(); URL.revokeObjectURL(url) }
function formatTime(value) { return new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' }).format(new Date(value)) }
let quotaTimer
onMounted(() => { load(); refreshQuota(); quotaTimer = setInterval(refreshQuota, 45000) })
onUnmounted(() => {
  clearInterval(quotaTimer)
  quotaSequence++
  activeRequest?.abort()
  activeRequest = null
})
</script>

<template>
  <main class="app-shell" data-testid="builder-workspace">
    <header class="topbar">
      <div class="brand"><span class="brand-mark"><el-icon><MagicStick /></el-icon></span><span class="brand-name">atoms<span class="brand-dot">.</span></span><span class="brand-divider"></span><span class="workspace-label">Builder workspace</span></div>
      <div class="top-actions"><el-tag class="private-tag" effect="plain" round>免登录体验</el-tag><div class="quota-pill" data-testid="quota-indicator"><span class="status-dot" :class="{ online: quota.online }"></span><span>{{ quota.online ? `剩余 ${quota.remaining}/${quota.limit} 次生成` : '示例模式' }}</span></div><el-button class="icon-button" circle aria-label="设置"><el-icon><Setting /></el-icon></el-button><el-avatar :size="32" class="user-avatar">B</el-avatar></div>
    </header>

    <section class="workspace" :class="{ collapsed, expanded }">
      <aside class="left-rail">
        <button class="rail-item" :class="{ active: !collapsed && !historyOpen }" @click="showPanel(false)" aria-label="工作区"><el-icon><Monitor /></el-icon></button><button class="rail-item" aria-label="历史" title="版本历史" :class="{ active: !collapsed && historyOpen }" @click="showPanel(true)"><el-icon><Clock /></el-icon></button><div class="rail-spacer"></div><button class="rail-item" aria-label="查看代码" @click="activeTab = 'code'; previewPanel?.scrollIntoView()"><el-icon><Files /></el-icon></button>
      </aside>
      <section v-show="!collapsed && historyOpen" class="chat-column history-panel"><div class="history-heading"><strong>版本历史 · {{ versions.length }}</strong><el-button text @click="showPanel(false)">返回工作区</el-button></div><div class="history-list"><div v-for="version in versions" :key="version.id" class="history-item" :class="{ active: activeId === version.id }" ><button class="version-select" :disabled="busy" @click="selectVersion(version)"><span class="history-indicator"></span><span class="history-copy"><strong>{{ version.title }}</strong><small>{{ version.sample ? '示例版本' : formatTime(version.createdAt) }}</small><small v-if="version.parentTitle" class="source-title">基于 {{ version.parentTitle }}</small></span></button>
          <el-button text type="primary" :disabled="busy" @click="improve(version)">继续优化</el-button>
          <el-button :disabled="busy" v-if="!version.sample" text class="restore-button" @click.stop="restoreVersion(version)">恢复</el-button></div></div></section>
      <section v-show="!collapsed && !historyOpen" class="chat-column">
        <div class="panel-heading"><div><div class="eyebrow">YOUR CREATIVE SPACE</div><h1>把想法变成应用</h1><p>描述你想做什么，AI 会为你搭建一个可交互的网页。</p></div><el-button text class="more-button" @click="collapsed = true">收起</el-button></div>
        <div class="chat-content">
          <div class="welcome-card"><div class="welcome-icon"><el-icon><MagicStick /></el-icon></div><div><strong>你好，Builder</strong><p>从一个小想法开始，看看它如何变成真实的产品。</p></div></div>
          <div v-if="!current.sample || versions.length > 1" class="edit-source">
            <span>基于「{{ current.title }}」生成新版本</span>
            <el-button text type="primary" :disabled="busy" @click="showPanel(true)">切换版本</el-button>
          </div>
          <div class="prompt-label"><span>{{ current.sample ? '描述你的应用' : '希望如何优化？' }}</span><span class="char-count">{{ prompt.length }} / 3000</span></div>
          <el-input ref="promptInput" v-model="prompt" data-testid="prompt-input" class="prompt-input" type="textarea" :rows="5" maxlength="3000" resize="none" :placeholder="current.sample ? '描述想做的应用…' : '例如：保留现有功能，增加深色模式…'" />
          <div class="prompt-tools"><span class="hint"><el-icon><CircleCheck /></el-icon> 清晰描述，效果更好</span><el-button v-if="busy" class="send-button stop-button" @click="stop">停止生成</el-button><el-button v-else type="primary" class="send-button" :disabled="!prompt.trim() || !quota.remaining" @click="generate"><el-icon><MagicStick /></el-icon> 开始生成</el-button></div>
          <div v-if="busy" class="generating-status"><span class="loading-orb"></span><span>{{ stage || '正在构建你的应用…' }}</span></div>
          <el-alert v-if="error" :title="error" type="warning" :closable="true" show-icon class="error-alert" @close="error = ''" />
          <div class="suggestion-title">灵感起点 <span>点击体验示例，免费且无需 API</span></div>
          <button class="suggestion-card" @click="prompt = '帮我设计一个清爽好用的个人任务管理应用，可以添加任务、完成任务并按状态查看。'">
            <span class="suggestion-icon"><el-icon><CircleCheck /></el-icon></span><span class="suggestion-copy"><strong>个人任务管理器</strong><small>添加任务 · 状态追踪 · 简洁清爽</small></span><el-icon class="suggestion-arrow"><ArrowUp /></el-icon>
          </button>
          <div class="privacy-note"><el-icon><Setting /></el-icon> 工作区仅保存在当前浏览器 · 全局 20 次，每 IP 每小时 3 次 · 单次最多 6,000 tokens</div>
        </div>
      </section>

      <section ref="previewPanel" class="preview-column" data-testid="preview-panel">
        <div class="preview-toolbar"><div class="preview-tabs"><button :class="{ selected: activeTab === 'preview' }" @click="activeTab = 'preview'"><el-icon><VideoPlay /></el-icon> 预览</button><button :class="{ selected: activeTab === 'code' }" @click="activeTab = 'code'"><el-icon><Document /></el-icon> 代码</button></div><div class="preview-actions"><el-button v-if="collapsed && !expanded" text @click="collapsed = false">展开</el-button><el-button text @click="expanded = !expanded">{{ expanded ? '退出全屏' : '全屏' }}</el-button><span class="live-label"><i></i> LIVE PREVIEW</span><el-button text class="toolbar-button" @click="frameKey++"><el-icon><Refresh /></el-icon></el-button><el-button text class="toolbar-button" @click="downloadHtml"><el-icon><Download /></el-icon></el-button></div></div>
        <div class="canvas-wrap">
          <div class="browser-bar"><div class="traffic-lights"><i></i><i></i><i></i></div><div class="address-bar"><el-icon><Monitor /></el-icon><span>preview.atoms.dev</span></div><div class="browser-spacer"></div></div>
          <div v-if="activeTab === 'preview'" v-fit-preview class="iframe-wrap"><iframe :style="{ zoom: previewScale, width: (100 / previewScale) + '%', height: (100 / previewScale) + '%' }" :key="frameKey" class="app-frame" :srcdoc="previewHtml" sandbox="allow-scripts" title="生成应用预览" /></div>
          <pre v-else class="code-view">{{ currentHtml }}</pre>
        </div>
        <div class="preview-footer"><div class="preview-title"><span class="app-icon"><el-icon><Monitor /></el-icon></span><div><strong>{{ current?.title || '轻量任务板' }}</strong><small>{{ current?.sample ? '示例应用 · 可交互' : 'AI 生成 · 本地保存' }}</small></div></div><div class="preview-footer-actions"><span class="viewport-label"><el-icon><Monitor /></el-icon> Desktop</span><el-button text class="toolbar-button" @click="copyPrompt(current?.prompt || '')"><el-icon><CopyDocument /></el-icon></el-button></div></div>
        <section class="criteria-section"><div class="criteria-head" @click="criteriaOpen = !criteriaOpen"><div><strong>验收清单</strong><span class="criteria-count">{{ completed }}/{{ criteria.length }} 完成</span></div><el-button text class="collapse-button" aria-label="切换验收清单" :aria-expanded="criteriaOpen"><el-icon><component :is="criteriaOpen ? ArrowUp : ArrowDown" /></el-icon></el-button></div><div v-if="criteriaOpen" class="criteria-list"><label v-for="(item, i) in criteria" :key="i" class="criteria-item"><el-checkbox v-model="item.checked" /><span :class="{ checked: item.checked }">{{ item.text }}</span></label></div></section>
        
      </section>
    </section>
    <footer class="statusbar"><span><i class="status-dot online"></i> All systems operational</span><span>Made for builders <b>✳</b></span><span>Vue · Vite · DeepSeek</span></footer>
  </main>
</template>
