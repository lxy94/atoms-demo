<script setup>
import { defineAsyncComponent } from 'vue'
const ProjectExplorer = defineAsyncComponent(() => import('./ProjectExplorer.vue'))
import { downloadProject } from './lib/archive.js'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { ArrowUp, Clock, CopyDocument, Document, Download, Files, MagicStick, Monitor, Refresh, Setting, VideoPlay } from '@element-plus/icons-vue'
import { consumeSseStream, waitForGeneratedVersion } from './lib/api.js'
import { securePreviewDocument } from './lib/preview.js'
import { chronological, conversationEntries, createWorkspaceStore, VERSION_LIMIT } from './lib/workspace.js'

const store = createWorkspaceStore()
const API_BASE = import.meta.env.VITE_API_BASE_URL || (import.meta.env.DEV ? '/api-proxy' : '')
const quota = ref({ remaining: 20, limit: 20, online: false, unlimited: false })
const prompt = ref('')
const busy = ref(false)
const stage = ref('')
const frameKey = ref(0)
const activeTab = ref('preview')
const historyOpen = ref(false)
const sidebarOpen = ref(false)
const creatingSession = ref(false)
const collapsed = ref(false)
const previewCollapsed = ref(false)
const chatWidth = ref(380)
const mobilePanel = ref('session')
const isNarrow = ref(window.innerWidth <= 800)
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
const chatPanel = ref(null)
const workspacePanel = ref(null)
const draggingDivider = ref(false)
function showPanel(history) {
  if (!history) projectPreview.value = null
  collapsed.value = false
  if (isNarrow.value) { mobilePanel.value = 'session'; sidebarOpen.value = false }
  historyOpen.value = history
}
function openSessionVersions() {
  projectPreview.value = null
  historyTab.value = 'session'
  collapsed.value = false
  previewCollapsed.value = false
  historyOpen.value = true
  if (isNarrow.value) mobilePanel.value = 'session'
}
function openProjectVersions() {
  projectPreview.value = products.value[0] || null
  activeTab.value = 'preview'
  historyTab.value = 'projects'
  collapsed.value = false
  previewCollapsed.value = false
  historyOpen.value = true
  sidebarOpen.value = false
  if (isNarrow.value) mobilePanel.value = 'session'
}
function exitProjectPreview() {
  historyTab.value = 'projects'
  collapsed.value = false
  historyOpen.value = true
  if (isNarrow.value) mobilePanel.value = 'session'
}
function handlePromptKeydown(event) {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  if (!busy.value) submitPrompt()
}
async function startNewSession() {
  if (busy.value || creatingSession.value) return
  if (current.value.blank && !prompt.value && !analysisPlan.value) {
    sidebarOpen.value = false
    showPanel(false)
    return
  }
  const previous = current.value.id
  projectPreview.value = null
  drafts.set(previous, prompt.value)
  const session = blankSession()
  versions.value.unshift(session)
  activeId.value = session.id
  prompt.value = ''
  analysisPlan.value = null
  error.value = ''
  pauseNotice.value = ''
  optimizing.value = false
  activeTab.value = 'preview'
  previewCollapsed.value = false
  collapsed.value = false
  historyOpen.value = false
  sidebarOpen.value = false
  mobilePanel.value = 'session'
  criteria.value = []
  if (isNarrow.value) mobilePanel.value = 'session'

  const origin = API_BASE
  if (!origin) return
  creatingSession.value = true
  try {
    const response = await fetch(origin + '/api/sessions', {
      method: 'POST',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: session.id }),
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
  } catch {
    error.value = '新会话初始化失败，请检查网络后再试。'
  } finally {
    creatingSession.value = false
  }
}
function showPreview() {
  activeTab.value = 'preview'
  previewCollapsed.value = false
  collapsed.value = false
  if (isNarrow.value) {
    mobilePanel.value = 'preview'
    sidebarOpen.value = false
    historyOpen.value = false
  }
}
function chooseView(view) {
  if (view === 'session') projectPreview.value = null
  if (isNarrow.value) {
    if (view === 'preview' && displayVersion.value.blank) return
    mobilePanel.value = view
    sidebarOpen.value = false
    historyOpen.value = false
    collapsed.value = false
    previewCollapsed.value = false
    return
  }
  if (view === 'session') {
    const restoreSplit = previewCollapsed.value && !collapsed.value
    previewCollapsed.value = !restoreSplit
    collapsed.value = false
  } else {
    const restoreSplit = collapsed.value && !previewCollapsed.value
    collapsed.value = !restoreSplit
    previewCollapsed.value = false
  }
}
function updateViewport() {
  const narrow = window.innerWidth <= 800
  if (narrow && !isNarrow.value) {
    sidebarOpen.value = false
    collapsed.value = false
    previewCollapsed.value = false
    mobilePanel.value = 'session'
  }
  if (!narrow && isNarrow.value) { collapsed.value = false; previewCollapsed.value = false }
  isNarrow.value = narrow
}
function startResize(event) {
  if (window.innerWidth <= 800 || current.value.blank || previewCollapsed.value || collapsed.value) return
  draggingDivider.value = true
  event.currentTarget.setPointerCapture(event.pointerId)
}
function moveResize(event) {
  if (!draggingDivider.value || !chatPanel.value || !workspacePanel.value) return
  const left = chatPanel.value.getBoundingClientRect().left
  const width = workspacePanel.value.getBoundingClientRect().width
  const fixed = 48 + 16 + 360
  const max = Math.max(300, Math.min(720, width - fixed))
  chatWidth.value = Math.max(300, Math.min(max, event.clientX - left))
}
function stopResize() { draggingDivider.value = false }
function resizeWithKeyboard(delta) {
  const width = workspacePanel.value?.getBoundingClientRect().width || 1200
  const fixed = 48 + 16 + 360
  const max = Math.max(300, Math.min(720, width - fixed))
  chatWidth.value = Math.max(300, Math.min(max, chatWidth.value + delta))
}
function exitPreview(event) {
  if (event.key === 'Escape') expanded.value = false
}
onMounted(() => { window.addEventListener('keydown', exitPreview); window.addEventListener('resize', updateViewport) })
onUnmounted(() => { window.removeEventListener('keydown', exitPreview); window.removeEventListener('resize', updateViewport) })
let activeRequest = null
let analysisController = null
const pausing = ref(false)
const saving = ref(false)
const pauseNotice = ref('')
let quotaSequence = 0
const error = ref('')
const analysisPlan = ref(null)
const submissions = ref([])
const submissionId = ref(null)
watch(prompt, () => {
  if (busy.value) return
  analysisPlan.value = null
  submissionId.value = null
})
const sampleHtml = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>轻量任务板</title><style>*{box-sizing:border-box}body{margin:0;background:#f5f7fb;color:#172033;font:15px Inter,system-ui,sans-serif}.wrap{max-width:720px;margin:60px auto;padding:28px;background:white;border:1px solid #e7ebf2;border-radius:20px;box-shadow:0 20px 70px #25345b12}h1{margin:0 0 8px;font-size:28px}.muted{color:#7e889b}.row{display:flex;gap:10px;margin:24px 0}input{flex:1;min-width:0;padding:13px;border:1px solid #dce2ec;border-radius:10px;font-size:15px}button{border:0;border-radius:10px;padding:12px 17px;background:#635bff;color:white;font-weight:650;cursor:pointer}ul{list-style:none;padding:0;margin:0}li{display:flex;align-items:center;gap:12px;padding:14px 4px;border-bottom:1px solid #edf0f5}.check{width:20px;height:20px;accent-color:#635bff}.done{text-decoration:line-through;color:#929bad}.tag{margin-left:auto;color:#635bff;background:#f0efff;padding:5px 9px;border-radius:99px;font-size:12px}</style><main class="wrap"><h1>轻量任务板</h1><div class="muted">把脑海里的事，整理成今天可以完成的下一步。</div><div class="row" id="form"><input id="task" placeholder="添加一项任务…" autocomplete="off"><button type="button" id="add">添加任务</button></div><ul id="list"><li><input class="check" type="checkbox"><span>梳理本周最重要的三件事</span><span class="tag">今天</span></li><li><input class="check" type="checkbox"><span>为项目准备一个可点击的原型</span><span class="tag">进行中</span></li></ul><p class="muted" id="count">2 项待办 · 点击复选框完成</p></main><script>const f=document.querySelector('#add'),i=document.querySelector('#task'),l=document.querySelector('#list');function bind(){document.querySelectorAll('.check').forEach(c=>c.onchange=()=>{c.nextElementSibling.classList.toggle('done',c.checked);document.querySelector('#count').textContent='任务已更新 · 点击复选框切换状态'})}f.onclick=()=>{if(!i.value.trim())return;const li=document.createElement('li');li.innerHTML='<input class="check" type="checkbox"><span></span><span class="tag">新任务</span>';li.querySelector('span').textContent=i.value.trim();l.prepend(li);i.value='';bind()};bind()<\/script></html>`
const criteria = ref([
  { text: '可以添加新的任务', checked: false },
  { text: '可以勾选任务完成状态', checked: false },
  { text: '布局适配常见屏幕尺寸', checked: false },
])
const versions = ref([{ id: 'sample', title: '轻量任务板', prompt: '示例应用 · 可直接体验', html: sampleHtml, criteria: criteria.value, createdAt: new Date().toISOString(), sample: true }])
const current = computed(() => versions.value.find(v => v.id === activeId.value) || versions.value[0])
const demoHistoryRequested = import.meta.env.DEV && new URLSearchParams(window.location.search).get('demo') === 'history'
const activeId = ref('sample')
// Browsing Project Versions must not switch the active conversation.
const projectPreview = ref(null)
const displayVersion = computed(() => projectPreview.value || current.value)
const currentHtml = computed(() => displayVersion.value?.html || '')
const previewHtml = computed(() => securePreviewDocument(currentHtml.value))


const turns = ref([])
const historyTab = ref('session')
const syncWarning = ref('')
const historyLoading = ref(false)
const historySyncFailed = ref(false)
const blanks = computed(() => versions.value.filter(v => v.blank))
const sessions = computed(() => {
  const groups = new Map()
  for (const turn of turns.value.filter(turn => !demoHistoryRequested || turn.demoOnly)) {
    if (!groups.has(turn.conversation)) groups.set(turn.conversation, [])
    groups.get(turn.conversation).push(turn)
  }
  return [...Array.from(groups.values(), chronological), ...blanks.value.map(v => [v])].sort((a,b) => Date.parse(b.at(-1).createdAt) - Date.parse(a.at(-1).createdAt))
})
const messages = computed(() => current.value.blank ? [] : sessions.value.find(group => group[0].conversation === current.value.conversation) || [])
const chatEntries = computed(() => conversationEntries(messages.value, submissions.value, current.value.conversation || current.value.id))
const sessionVersions = computed(() => messages.value)
const currentTurnId = computed(() => current.value.remoteId || current.value.id)
const currentTurnIndex = computed(() => messages.value.findIndex(turn => turn.id === currentTurnId.value))
const latestTurn = computed(() => messages.value.at(-1))
const isOldVersion = computed(() => currentTurnIndex.value >= 0 && currentTurnIndex.value < messages.value.length - 1)
const chatLog = ref(null)
const nameDialog = ref(null)
const editing = ref(null)
const draftName = ref('')
const renameError = ref('')
const savingName = ref(false)
const sessionMenu = ref({ open: false, x: 0, y: 0, group: null })
function fullName(root) { return root.conversationName || root.prompt || '未命名应用' }
function shortName(root) {
  const chars = [...fullName(root)]
  return chars.slice(0, 10).join('') + (chars.length > 10 ? '…' : '')
}
function editName(root) {
  sessionMenu.value.open = false
  editing.value = root
  draftName.value = root.conversationName || ''
  renameError.value = ''
  nameDialog.value.showModal()
}
function openSessionMenu(event, group) {
  event.preventDefault()
  if (busy.value) return
  sessionMenu.value = { open: true, x: Math.min(event.clientX, window.innerWidth - 170), y: Math.min(event.clientY, window.innerHeight - 100), group }
}
function openSession(group) {
  const root = group[0]
  const latest = root.blank ? root : group.at(-1)
  improve(latest, true)
  if (isNarrow.value) mobilePanel.value = 'session'
}
async function removeSession(group) {
  sessionMenu.value.open = false
  const root = group[0]
  const conversation = root.conversation
  if (!window.confirm(`删除会话“${shortName(root)}”及其中的应用版本？此操作无法撤销。`)) return
  const wasCurrent = current.value?.conversation === conversation
  const origin = API_BASE
  try {
    if (origin) {
      const response = await fetch(`${origin}/api/sessions/${conversation}`, { method: 'DELETE', headers: authHeaders() })
      if (!response.ok) throw new Error()
    }
    const ids = new Set(turns.value.filter(turn => turn.conversation === conversation).map(turn => turn.id))
    turns.value = turns.value.filter(turn => turn.conversation !== conversation)
    submissions.value = submissions.value.filter(item => item.conversation !== conversation)
    versions.value = versions.value.filter(version => version.conversation !== conversation && version.id !== conversation && !ids.has(version.id))
    for (const id of ids) { delete failures.value[id]; drafts.delete(id) }
    delete failures.value[conversation]; drafts.delete(conversation)
    if (wasCurrent || ids.has(activeId.value) || activeId.value === conversation) {
      activeId.value = versions.value.find(version => version.sample)?.id || versions.value[0]?.id
      criteria.value = current.value?.criteria || []
      prompt.value = ''
      optimizing.value = false
    }
  } catch { syncWarning.value = '删除失败，请检查网络后重试。' }
}
async function saveName() {
  if (savingName.value) return
  savingName.value = true
  const root = editing.value
  try {
    if (!API_BASE) {
      root.conversationName = draftName.value.trim()
      nameDialog.value.close()
      return
    }
    const response = await fetch(API_BASE + '/api/history/rename', {
      method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversation: root.conversation, name: draftName.value })
    })
    if (!response.ok) throw new Error()
    root.conversationName = (await response.json()).name
    nameDialog.value.close()
  } catch { renameError.value = '保存失败，请重试。' }
  finally { savingName.value = false }
}
function dayLabel(turn) {
  const day = new Date(turn.createdAt)
  const now = new Date()
  if (day.toDateString() === now.toDateString()) return '今天'
  now.setDate(now.getDate() - 1)
  return day.toDateString() === now.toDateString() ? '昨天' : day.toLocaleDateString('zh-CN')
}
function versionNumber(id) { return messages.value.findIndex(t => t.id === id) + 1 }
function versionNumberFor(version) {
  const branch = versions.value.filter(item => !item.blank && (item.conversation || item.id) === (version.conversation || version.id))
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
  const index = branch.findIndex(item => item.id === version.id || item.remoteId === version.id || item.id === version.remoteId)
  return index < 0 ? branch.length || 1 : index + 1
}
function isOlderTurn(version) {
  const group = sessions.value.find(item => item[0].conversation === version.conversation)
  if (!group) return false
  const index = group.findIndex(turn => turn.id === (version.remoteId || version.id))
  return index >= 0 && index < group.length - 1
}
watch([() => current.value.conversation, () => chatEntries.value.length, submissionId, historyOpen], async () => {
  await nextTick()
  if (chatLog.value) chatLog.value.scrollTop = chatLog.value.scrollHeight
})
function authHeaders() {
  const name = 'atoms-workspace-token'
  if (!localStorage.getItem(name)) localStorage.setItem(name, crypto.randomUUID())
  return { Authorization: 'Bearer ' + localStorage.getItem(name) }
}
async function syncHistory() {
  const origin = API_BASE
  if (!origin || historyLoading.value) return
  historyLoading.value = true
  historySyncFailed.value = false
  try {
    const response = await fetch(origin + '/api/history', { headers: authHeaders() })
    if (!response.ok) throw new Error()
    const saved = await response.json()
    for (const draft of blanks.value) {
      const first = saved.find(t => t.conversation === draft.id && !t.parentId)
      if (!first || busy.value) continue
      if (activeId.value === draft.id) {
        versions.value.unshift(first)
        activeId.value = first.id
        criteria.value = first.criteria
      }
      versions.value = versions.value.filter(v => v.id !== draft.id)
    }
    const known = new Set(turns.value.map(t => t.id))
    turns.value.push(...saved.filter(t => !known.has(t.id)))
    const cached = new Set(versions.value.map(t => t.id))
    versions.value.push(...turns.value.filter(t => !cached.has(t.id)))
    const emptyResponse = await fetch(origin + '/api/sessions', { headers: authHeaders() })
    if (emptyResponse.ok) {
      for (const row of await emptyResponse.json()) {
        const local = versions.value.find(v => v.blank && v.id === row.id)
        if (local) local.conversationName = row.title
        if (!versions.value.some(v => v.id === row.id || v.conversation === row.id))
          versions.value.push(blankSession(row.id, row.title, row.createdAt))
      }
    }
    if (!emptyResponse.ok) historySyncFailed.value = true
  } catch {
    historySyncFailed.value = true
  } finally {
    historyLoading.value = false
  }
}
const model = ref('deepseek')
const combined = computed(() => prompt.value.trim())
const products = computed(() => {
  const latestByConversation = new Map()
  for (const version of versions.value) {
    if (version.blank || (demoHistoryRequested ? !version.demoOnly : false)) continue
    const key = version.conversation || version.id
    const previous = latestByConversation.get(key)
    if (!previous || Date.parse(version.createdAt) >= Date.parse(previous.createdAt)) latestByConversation.set(key, version)
  }
  return [...latestByConversation.values()].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
})
function blankSession(id = crypto.randomUUID(), title = '', createdAt = new Date().toISOString()) {
  return { id, conversation: id, blank: true, title: '', conversationName: title, createdAt,
    model: 'deepseek', prompt: '', html: '', criteria: [] }
}
function load() {
  submissions.value = store.loadSubmissions()
  const data = store.load()
  if (data.versions.length) {
    versions.value = data.versions.map(version => !version.sample && !version.blank && version.prompt && !version.conversation
      ? { ...version, conversation: version.id } : version)
    turns.value = versions.value.filter(version => !version.sample && !version.blank && version.conversation && version.prompt)
    activeId.value = data.activeId || versions.value[0].id
    criteria.value = data.criteria.length ? data.criteria : criteria.value
  }
  if (demoHistoryRequested) {
    const now = Date.now()
    const calculatorHtml = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>简易计算器</title><style>*{box-sizing:border-box}body{margin:0;background:#f5f7fb;color:#172033;font:15px system-ui,sans-serif}.card{max-width:360px;margin:48px auto;padding:24px;background:white;border:1px solid #e5e9f2;border-radius:22px;box-shadow:0 18px 50px #25345b12}h1{font-size:22px;margin:0 0 6px}.hint{color:#8290a5;font-size:13px}.screen{margin:22px 0 14px;padding:18px;background:#f3f4ff;border-radius:14px;text-align:right}.screen small{display:block;color:#71809a;min-height:20px}.screen output{font-size:32px;font-weight:700}.keys{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}.keys button{height:48px;border:0;border-radius:12px;background:#f1f3f8;font-size:18px;cursor:pointer}.keys button.op{background:#eeedff;color:#635bff}.keys button.equal{background:#635bff;color:white}.keys button:active{transform:scale(.97)}</style><main class="card"><h1>简易计算器</h1><div class="hint">清晰输入 · 即时计算</div><div class="screen"><small id="expression">准备就绪</small><output id="result">0</output></div><div class="keys">${['AC','±','%','÷','7','8','9','×','4','5','6','−','1','2','3','+','.','0','⌫','='].map(key => `<button type="button" data-key="${key}" class="${['÷','×','−','+'].includes(key) ? 'op ' : ''}${key === '=' ? 'equal' : ''}">${key}</button>`).join('')}</div></main><script>let shown='0',left=null,op=null,replace=false;const out=document.querySelector('#result'),expr=document.querySelector('#expression');function paint(){out.value=shown}document.querySelector('.keys').onclick=e=>{const k=e.target.dataset.key;if(!k)return;if(k==='AC'){shown='0';left=null;op=null;expr.textContent='准备就绪'}else if(k==='⌫'){shown=shown.length>1?shown.slice(0,-1):'0'}else if(k==='±'){shown=String(-Number(shown))}else if(k==='.'){if(replace){shown='0';replace=false}if(!shown.includes('.'))shown+='.'}else if(['+','−','×','÷'].includes(k)){left=Number(shown);op=k;expr.textContent=shown+' '+k;replace=true}else if(k==='='){if(op){const right=Number(shown),result=op==='+'?left+right:op==='−'?left-right:op==='×'?left*right:left/right;expr.textContent=left+' '+op+' '+right+' =';shown=String(Number(result.toFixed(8)));op=null;replace=true}}else if(k==='%'){shown=String(Number(shown)/100)}else if(/^\\d$/.test(k)){shown=replace||shown==='0'?k:shown+k;replace=false}paint()};<\/script></html>`
    const gameHtml = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>2048小游戏</title><style>*{box-sizing:border-box}body{margin:0;background:#f6f5f1;color:#514b42;font:15px system-ui,sans-serif}.game{max-width:430px;margin:34px auto;padding:22px;background:#fff;border-radius:20px}.top{display:flex;justify-content:space-between;align-items:center}h1{font-size:34px;margin:0}.score{background:#eee9df;padding:8px 14px;border-radius:10px;text-align:center}.score small{display:block;color:#968d7e}.board{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;padding:9px;background:#b9ad9d;border-radius:12px;margin:18px 0}.tile{aspect-ratio:1;border-radius:8px;background:#d9d2c8;display:grid;place-items:center;font-weight:750;font-size:24px}.v2{background:#eee4da}.v4{background:#ede0c8}.v8{background:#f2b179;color:white}.v16{background:#f59563;color:white}.buttons{display:flex;gap:8px}.buttons button{border:0;border-radius:10px;padding:10px 14px;background:#635bff;color:white;cursor:pointer}.note{font-size:12px;color:#898174}</style><main class="game"><div class="top"><div><h1>2048</h1><span class="note">方向键或按钮滑动</span></div><div class="score"><small>分数</small><b id="score">0</b></div></div><div class="board" id="board"></div><div class="buttons"><button data-move="left">←</button><button data-move="up">↑</button><button data-move="down">↓</button><button data-move="right">→</button><button id="restart">重新开始</button></div><p class="note">使用方向键合并相同数字，挑战 2048。</p></main><script>let cells=[2,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],score=0;const board=document.querySelector('#board');function draw(){board.innerHTML=cells.map(v=>'<div class="tile '+(v?'v'+v:'')+'">'+(v||'')+'</div>').join('');document.querySelector('#score').textContent=score}function move(dir){let next=cells.slice();for(let n=0;n<4;n++){let ids=Array.from({length:4},(_,i)=>dir==='left'?n*4+i:dir==='right'?n*4+3-i:dir==='up'?i*4+n:(3-i)*4+n);let a=ids.map(i=>cells[i]).filter(Boolean),b=[];for(let i=0;i<a.length;i++){if(a[i]===a[i+1]){b.push(a[i]*2);score+=a[i]*2;i++}else b.push(a[i])}while(b.length<4)b.push(0);ids.forEach((id,i)=>next[id]=b[i])}if(next.some((v,i)=>v!==cells[i])){cells=next;const empty=cells.findIndex(v=>!v);if(empty>=0)cells[empty]=2}draw()}document.addEventListener('keydown',e=>{const d={ArrowLeft:'left',ArrowRight:'right',ArrowUp:'up',ArrowDown:'down'}[e.key];if(d){e.preventDefault();move(d)}});document.querySelector('.buttons').onclick=e=>{if(e.target.id==='restart'){cells=[2,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0];score=0;draw()}if(e.target.dataset.move)move(e.target.dataset.move)};draw();<\/script></html>`
    const histories = [
      { name: '个人任务看板', html: sampleHtml, prompts: [
        ['帮我做一个简洁好用的个人任务看板，可以添加任务，并勾选完成。', '已搭建个人任务看板，支持添加任务和勾选完成。'],
        ['增加任务数量统计和待办筛选。', '新增总数统计与待办筛选，任务操作保持不变。'],
        ['加入任务优先级标签。', '为任务加入优先级标记，列表信息更清楚。'],
        ['调整为更适合手机的布局。', '优化窄屏卡片宽度和操作间距，保留原有交互。'],
      ], minutes: [42, 30, 18, 6] },
      { name: '简易计算器', html: calculatorHtml, prompts: [
        ['生成一个简洁的计算器页面。', '已创建计算器，支持数字输入、四则运算、清除和退格。'],
        ['优化按键布局和结果显示。', '调整了按键分组、结果区域和窄屏间距。'],
      ], minutes: [24, 12] },
      { name: '2048小游戏', html: gameHtml, prompts: [
        ['生成一个可以用键盘和按钮玩的2048小游戏。', '已生成2048棋盘，支持方向键、屏幕按钮、数字合并和重新开始。'],
      ], minutes: [3] },
    ]
    const demoTurns = []
    for (const session of histories) {
      const conversation = `demo-${crypto.randomUUID()}`
      let parentId
      session.prompts.forEach(([prompt, reply], index) => {
        const id = `demo-${crypto.randomUUID()}`
        const createdAt = new Date(now - session.minutes[index] * 60_000).toISOString()
        demoTurns.push({ id, conversation, conversationName: session.name, title: session.name,
          prompt, reply, html: session.html, model: 'deepseek', sample: false, demoOnly: true,
          ...(parentId ? { parentId } : {}), createdAt,
          criteria: criteria.value.map(item => ({ ...item, checked: false })),
          verification: { count: session.name === '2048小游戏' ? 4 : 3, interactive: true } })
        parentId = id
      })
    }
    turns.value.unshift(...demoTurns.toReversed())
    versions.value.unshift(...demoTurns.toReversed())
    const activeDemo = demoTurns.findLast(turn => turn.conversationName === '个人任务看板')
    activeId.value = activeDemo.id
    criteria.value = activeDemo.criteria
  }
}
function persist() {
  const persistentVersions = versions.value.filter(version => !version.demoOnly)
  const persistentActiveId = persistentVersions.some(version => version.id === activeId.value) ? activeId.value : (persistentVersions.find(version => version.sample)?.id || persistentVersions[0]?.id)
  const cache = persistentVersions.slice(0, VERSION_LIMIT)
  if (persistentActiveId && !cache.some(v => v.id === persistentActiveId)) cache.splice(VERSION_LIMIT - 1, 1, persistentVersions.find(v => v.id === persistentActiveId))
  try { store.save({ versions: cache, activeId: persistentActiveId, criteria: current.value?.demoOnly ? (persistentVersions.find(v => v.id === persistentActiveId)?.criteria || []) : criteria.value }) } catch { error.value = '浏览器存储空间不足，当前会话仍可继续使用。' }
}
watch([versions, activeId, criteria], persist, { deep: true })
watch(submissions, entries => {
  try { store.saveSubmissions(entries) } catch { error.value = '浏览器存储空间不足，部分对话可能无法在刷新后恢复。' }
}, { deep: true })
const drafts = new Map()
const optimizing = ref(false)
const sourceLabel = computed(() => {
  const item = current.value
  const number = versionNumber(item.remoteId || item.id)
  if (item.sample) return '示例版'
  if (number) return 'V' + number
  return '本地版 · ' + formatTime(item.createdAt)
})
function selectVersion(version) {
  projectPreview.value = null
  pauseNotice.value = ''
  optimizing.value = false
  const previous = current.value.id
  const next = version.id
  if (previous !== next && !busy.value) {
    analysisPlan.value = null
    submissionId.value = null
    drafts.set(previous, prompt.value)
    prompt.value = drafts.get(next) || ''
    error.value = ''
  }
  if (version.blank) {
    activeTab.value = 'preview'
    previewCollapsed.value = false
    collapsed.value = false
    mobilePanel.value = 'session'
  } else showPreview()
  activeId.value = version.id
  const selected = versions.value.find(v => v.id === version.id) || version
  if (selected.criteria) criteria.value = selected.criteria
  frameKey.value++
}
function previewProjectVersion(version) {
  projectPreview.value = version
  activeTab.value = 'preview'
  previewCollapsed.value = false
  collapsed.value = !isNarrow.value
  historyOpen.value = false
  sidebarOpen.value = false
  if (isNarrow.value) mobilePanel.value = 'preview'
  frameKey.value++
}
const promptInput = ref(null)
async function improve(version, fromSession = false, confirmedOld = false) {
  if (busy.value) return
  if (!fromSession && !confirmedOld && isOlderTurn(version) && !window.confirm(`这是旧版本 V${versionNumber(version.remoteId || version.id)}。是否基于该版本继续生成？`)) {
    selectVersion(version)
    showPanel(false)
    return
  }
  selectVersion(version)
  optimizing.value = !version.blank && !fromSession
  showPanel(false)
  error.value = ''
  await nextTick()
  if (isNarrow.value) mobilePanel.value = 'session'
  promptInput.value?.focus()
}
function addVersion(version) {
  const list = [version, ...versions.value.filter(v => v.id !== version.id)]
  versions.value = list
  selectVersion(version)
}
function restoreVersion(version) {
  const restored = { ...version, remoteId: version.remoteId || version.id, criteria: version.criteria?.map(item => ({ ...item })), id: crypto.randomUUID(), title: `${version.title} · 恢复`, createdAt: new Date().toISOString() }
  addVersion(restored)
}
async function refreshQuota() {
  const origin = API_BASE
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
const failures = ref({})
const failed = computed(() => failures.value[current.value.id])
const failurePanel = ref(null)
function recordSubmission(source, text, id = crypto.randomUUID()) {
  submissionId.value = id
  const existing = submissions.value.find(item => item.id === id)
  if (existing) existing.reply = ''
  else submissions.value.unshift({
    id, submission: true, conversation: source.conversation || source.id, prompt: text, createdAt: new Date().toISOString(), reply: '',
  })
  return id
}
function recordSubmissionReply(id, reply) {
  const item = submissions.value.find(entry => entry.id === id)
  if (item) item.reply = reply
}
function showFailure(source, payload, message, retryable = true) {
  recordSubmissionReply(payload.requestKey, message)
  failures.value[source.id] = { payload, message, retryable }
  nextTick(() => failurePanel.value?.scrollIntoView({ block: 'nearest' }))
}
function editFailure() {
  delete failures.value[current.value.id]
  promptInput.value?.focus()
}
async function generate(retry = false) {
  const source = current.value
  const text = combined.value
  const origin = API_BASE
  const useSource = !source.blank && (!source.sample || optimizing.value)
  const sourceHtml = useSource && !source.files ? source.html : ''
  const previousCriteria = criteria.value.map(c => c.text)
  const previous = failed.value?.payload
  const reuse = previous && previous.prompt === text && previous.currentHtml === sourceHtml
  if (busy.value || !text || text.length > 3000) return
  if (retry === true && !reuse) return
  if (!reuse && !quota.value.unlimited && quota.value.remaining <= 0) return
  if (!analysisPlan.value && retry !== true) {
    delete failures.value[source.id]
    const id = recordSubmission(source, text)
    if (!origin) { showFailure(source, { requestKey: id, prompt: text, currentHtml: sourceHtml }, '当前没有配置生成服务地址，暂时无法进行需求分析。', false); return }
    busy.value = true
    stage.value = '需求分析师正在拆解功能点…'
    error.value = ''
    analysisController = new AbortController()
    let analysisExpired = false
    const analysisTimeout = setTimeout(() => { analysisExpired = true; analysisController?.abort() }, 60000)
    try {
      const response = await fetch(`${origin}/api/analyze`, { method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: text }), signal: analysisController.signal })
      const data = await response.json().catch(() => ({}))
      if (Number.isFinite(data.remaining)) quota.value.remaining = data.remaining
      if (!response.ok) throw new Error((data.message || '需求分析失败，请重试。') + (data.requestId ? `（请求编号：${data.requestId}）` : ''))
      if (current.value.id !== source.id || combined.value !== text) return
      analysisPlan.value = data.plan
      recordSubmissionReply(id, '需求分析已完成，请确认要实现的功能。')
    } catch (e) {
      if (analysisExpired) error.value = '需求分析超时，请重试。'
      else if (e.name !== 'AbortError') error.value = e.message || '需求分析失败，请重试。'
      recordSubmissionReply(id, error.value || '需求分析已取消。')
    }
    finally { clearTimeout(analysisTimeout); analysisController = null; busy.value = false; stage.value = '' }
    return
  }
  const payload = reuse ? previous : {
    requestKey: submissionId.value || crypto.randomUUID(), prompt: text, model: model.value,
    sessionId: source.blank ? source.id : undefined,
    parentId: source.conversation && !source.blank ? source.remoteId || source.id : undefined,
    currentHtml: sourceHtml, previousCriteria: useSource ? previousCriteria : [],
    confirmedFeatures: analysisPlan.value?.features?.filter(item => item.selected).map(({ id, title, description }) => ({ id, title, description })) || [],
    ...(analysisPlan.value ? { designPlan: { template: analysisPlan.value.template, modules: analysisPlan.value.modules, decisions: analysisPlan.value.decisions, fileTree: analysisPlan.value.fileTree } } : {})
  }
  recordSubmission(source, text, payload.requestKey)
  delete failures.value[source.id]
  if (!origin) {
    showFailure(source, payload, '当前是示例模式，尚未连接生成服务。', false)
    return
  }
  let retryable = true
  let timedOut = false
  const request = new AbortController()
  pauseNotice.value = ''
  activeRequest = request
  const isCurrent = () => activeRequest === request && !request.signal.aborted
  let pendingCriteria
  let savedVersion
  let html
  let failure
  let diagnosticId
  error.value = ''
  busy.value = true
  stage.value = retry === true ? '正在重试并复测…' : '正在按确认的功能方案生成页面…'
  const timeout = setTimeout(() => {
    timedOut = true
    request.abort()
  }, 420000)
  try {
    try {
      const response = await fetch(`${origin}/api/generate`, {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: request.signal
      })
      if (timedOut) throw new Error()
      if (!isCurrent()) return
      if (!response.ok) {
        const body = await response.json().catch(() => ({}))
        retryable = ![400, 401, 403, 404].includes(response.status) && !['quota_exhausted','model_unconfigured'].includes(body.code)
        const requestLabel = body.requestId ? `（请求编号：${body.requestId}）` : ''
        if (response.status === 429) throw new Error((body.code === 'quota_exhausted' ? '体验额度已用完。' : '本小时生成次数已达上限，请稍后重试。') + requestLabel)
        if (body.code !== 'request_in_progress') throw new Error((body.message || '生成服务暂时不可用，请稍后重试。') + requestLabel)
      } else await consumeSseStream(response.body, (type, data) => {
        if (!isCurrent() || html || failure) return
        if (type === 'paused') { acknowledgePause(request); return }
        if (type === 'status') {
          saving.value = Boolean(data.saving)
          stage.value = data.stage || '正在生成…'
          if (data.requestId) {
            request.id = data.requestId
            diagnosticId = data.requestId
            if (pausing.value) sendPause(request)
          }
        }
        // Deltas are fragments of provider JSON, never a preview document.
        if (type === 'criteria' && Array.isArray(data.items)) {
          pendingCriteria = data.items.map(text => ({ text, checked: false }))
        }
        if (type === 'error') {
          failure = data.message || '生成失败。'
          diagnosticId = data.requestId || diagnosticId
          if (data.retryable === false) retryable = false
        }
        if (type === 'done' && typeof data.html === 'string' && data.html.trim()) { html = data.html; savedVersion = data.version }
      }, request.signal)
    } catch (e) {
      if (!(e instanceof TypeError) || !isCurrent()) throw e
    }
    if (!html && !failure && isCurrent()) {
      saving.value = true
      stage.value = '生成连接已断开，正在查询服务端结果…'
      savedVersion = await waitForGeneratedVersion(origin, payload.requestKey, authHeaders(), request.signal)
      html = savedVersion?.html
    }
    if (timedOut) throw new Error('生成超时')
    if (!isCurrent() || current.value.id !== source.id) return
    if (!html) throw new Error((failure || '生成中断，已保留原页面，请重试。') + (diagnosticId ? `（请求编号：${diagnosticId}）` : ''))
    if (savedVersion && !turns.value.some(t => t.id === savedVersion.id)) turns.value.unshift(savedVersion)
    const version = savedVersion || {
      id: crypto.randomUUID(), title: text.slice(0, 34), prompt: text,
      conversation: source.conversation || source.id, conversationName: source.conversationName || text.split('\n\n')[0],
      parentId: source.id, parentTitle: source.title, html,
      criteria: pendingCriteria || previousCriteria.map(text => ({ text, checked: false })),
      createdAt: new Date().toISOString()
    }
    if (!turns.value.some(turn => turn.id === version.id)) turns.value.unshift(version)
    drafts.delete(source.id)
    submissions.value = submissions.value.filter(item => item.id !== payload.requestKey)
    submissionId.value = null
    prompt.value = ''
    analysisPlan.value = null
    addVersion(version)
    optimizing.value = false
    if (source.blank) versions.value = versions.value.filter(v => v.id !== source.id)
  } catch (e) {
    if (activeRequest === request) {
      const message = timedOut ? '等待生成结果超时。' : e instanceof TypeError ? '网络连接中断，请检查网络后重试。' : e.message || '生成失败。'
      showFailure(source, payload, message, retryable)
    }
  } finally {
    clearTimeout(timeout)
    if (activeRequest === request) finishRequest()
  }
}
function submitPrompt() {
  if (analysisPlan.value && !analysisPlan.value.confirmed) {
    const selected = analysisPlan.value.features.filter(item => item.selected)
    if (!selected.length) { error.value = '至少选择一个功能点再继续。'; return }
    analysisPlan.value.confirmed = true
  }
  generate()
}
function finishRequest() {
  activeRequest = null
  pausing.value = false
  saving.value = false
  busy.value = false
  stage.value = ''
  refreshQuota()
}
function acknowledgePause(request) {
  if (activeRequest !== request || saving.value) return
  pauseNotice.value = '已暂停，未保存本次修改。可编辑要求后重新生成。'
  recordSubmissionReply(submissionId.value, pauseNotice.value)
  finishRequest()
  request.abort()
}
async function sendPause(request) {
  try {
    const response = await fetch(API_BASE + '/api/generate/pause', {
      method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: request.id }), signal: AbortSignal.timeout(10000)
    })
    const data = await response.json()
    if (activeRequest !== request) return
    if (data.state === 'paused') return acknowledgePause(request)
    if (['checking', 'saving', 'finished'].includes(data.state)) {
      saving.value = true
      stage.value = '正在接收最终结果…'
      return
    }
    throw new Error()
  } catch {
    if (activeRequest !== request || saving.value) return
    pausing.value = false
    stage.value = '暂停未确认，仍在等待生成结果，可重试。'
  }
}
function pause() {
  if (analysisController) {
    analysisController.abort()
    analysisController = null
    pauseNotice.value = '需求分析已取消；已发出的模型调用仍计入额度。'
    return
  }
  if (!activeRequest || saving.value || pausing.value) return
  pausing.value = true
  if (activeRequest.id) sendPause(activeRequest)
}
function focusPreview(event) {
  if (document.activeElement?.matches('input,textarea,select,[contenteditable]')) return
  event.target.focus({ preventScroll: true })
}
function copyPrompt(text) { navigator.clipboard?.writeText(text) }
function formatTime(value) { return new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' }).format(new Date(value)) }
let quotaTimer
onMounted(() => { load(); if (!demoHistoryRequested) syncHistory(); refreshQuota(); quotaTimer = setInterval(refreshQuota, 45000) })
onUnmounted(() => {
  clearInterval(quotaTimer)
  quotaSequence++
  activeRequest?.abort()
  activeRequest = null
})
</script>

<template>
  <main class="app-shell" data-testid="builder-workspace">
    <dialog ref="nameDialog" class="rename-dialog" @cancel="savingName && $event.preventDefault()">
      <form @submit.prevent="saveName">
        <label>重命名会话<input v-model="draftName" maxlength="120" placeholder="留空使用首条需求" autofocus /></label>
        <p v-if="renameError">{{ renameError }}</p>
        <el-button :disabled="savingName" @click="nameDialog.close()">取消</el-button>
        <el-button native-type="submit" type="primary" :loading="savingName">保存</el-button>
      </form>
    </dialog>
    <header class="topbar">
      <div class="brand"><button class="sidebar-toggle" :aria-label="sidebarOpen ? '收起会话侧栏' : '展开会话侧栏'" @click="sidebarOpen = !sidebarOpen">☰</button><span class="brand-mark"><el-icon><MagicStick /></el-icon></span><span class="brand-name">atoms<span class="brand-dot">.</span></span><span class="brand-divider"></span><span class="workspace-label">Builder workspace</span></div>
      <div v-if="!displayVersion.blank && !projectPreview" class="workspace-view-switch" role="group" aria-label="会话与预览视图"><button :class="{ active: isNarrow ? mobilePanel === 'session' : previewCollapsed }" :aria-pressed="isNarrow ? mobilePanel === 'session' : previewCollapsed" @click="chooseView('session')">会话</button><button :class="{ active: isNarrow ? mobilePanel === 'preview' : collapsed }" :aria-pressed="isNarrow ? mobilePanel === 'preview' : collapsed" @click="chooseView('preview')">预览</button></div>
      <div class="top-actions"><el-tag class="private-tag" effect="plain" round>免登录体验</el-tag><div class="quota-pill" data-testid="quota-indicator"><span class="status-dot" :class="{ online: quota.online }"></span><span>{{ quota.online ? (quota.unlimited ? '当前 IP 白名单 · 不限额' : `剩余 ${quota.remaining}/${quota.limit} 次模型调用`) : '示例模式' }}</span></div><el-button class="icon-button" circle aria-label="设置"><el-icon><Setting /></el-icon></el-button><el-avatar :size="32" class="user-avatar">B</el-avatar></div>
    </header>

    <el-drawer v-model="sidebarOpen" class="atoms-sidebar-drawer" :size="isNarrow ? 'min(86vw, 300px)' : '280px'" direction="ltr" :with-header="false" :modal="true" :append-to-body="true">
      <aside class="session-sidebar">
        <div class="sidebar-brand"><span class="brand-mark"><el-icon><MagicStick /></el-icon></span><strong>Atoms</strong><button aria-label="收起侧栏" @click="sidebarOpen = false">‹</button></div>
        <div class="sidebar-account"><el-avatar :size="24" class="user-avatar">B</el-avatar><span>Builder workspace</span><span>⌄</span></div>
        <button class="sidebar-nav" :class="{ active: current.blank && !historyOpen }" :aria-current="current.blank && !historyOpen ? 'page' : undefined" :disabled="creatingSession" @click="startNewSession"><el-icon><Monitor /></el-icon> 新会话</button>
        <button class="sidebar-nav" :class="{ active: historyOpen && historyTab === 'projects' || Boolean(projectPreview) }" :aria-current="historyOpen && historyTab === 'projects' || projectPreview ? 'page' : undefined" @click="openProjectVersions()"><el-icon><Files /></el-icon> 项目版本</button>
        <div class="sidebar-section-label">最近</div>
        <div class="sidebar-sessions">
          <button v-for="group in sessions" :key="group[0].conversation" class="sidebar-session" :class="{ selected: group[0].conversation === current.conversation }" :title="fullName(group[0])" @click="openSession(group); sidebarOpen = false" @contextmenu="openSessionMenu($event, group)">
            <span class="sidebar-session-icon">◷</span><span>{{ shortName(group[0]) }}</span><small>{{ group[0].blank ? '' : `V${group.length}` }}</small>
          </button>
          <p v-if="historyLoading && !sessions.length" class="sidebar-empty" role="status">正在同步会话…</p>
          <div v-else-if="historySyncFailed" class="sidebar-empty" role="status">
            会话同步失败，当前显示本地记录。
            <el-button text type="primary" @click="syncHistory">重试</el-button>
          </div>
          <p v-else-if="!sessions.length" class="sidebar-empty">此工作区还没有会话</p>
        </div>
      </aside>
    </el-drawer>
    <section ref="workspacePanel" class="workspace" :class="{ collapsed, expanded, 'preview-collapsed': previewCollapsed, 'no-preview': displayVersion.blank, 'mobile-session-mode': mobilePanel === 'session', 'mobile-preview-mode': mobilePanel === 'preview', 'resizing-panes': draggingDivider }" :style="{ '--chat-width': `${chatWidth}px` }">
      <aside class="left-rail">
        <button class="rail-item" :class="{ active: !collapsed && !historyOpen && !projectPreview }" @click="showPanel(false)" aria-label="工作区"><el-icon><Monitor /></el-icon></button><button class="rail-item" aria-label="历史" title="本会话版本" :class="{ active: !collapsed && historyOpen && historyTab === 'session' }" @click="openSessionVersions()"><el-icon><Clock /></el-icon></button><div class="rail-spacer"></div><button v-if="!projectPreview" class="rail-item" aria-label="查看代码" @click="activeTab = 'code'; previewPanel?.scrollIntoView()"><el-icon><Files /></el-icon></button>
      </aside>
      <section v-show="!collapsed && historyOpen" class="chat-column history-panel"><div class="history-heading"><strong>{{ historyTab === 'session' ? '本会话版本' : '项目版本' }}</strong><el-button text @click="showPanel(false)">返回工作区</el-button></div>
        <div class="thread-tabs">
          <button :class="{ chosen: historyTab === 'session' }" @click="openSessionVersions()">本会话版本 {{ sessionVersions.length }}</button>
          <button :class="{ chosen: historyTab === 'projects' }" @click="openProjectVersions()">项目版本 {{ products.length }}</button>
        </div>
        <p v-if="syncWarning">{{ syncWarning }}</p>
        <div v-if="historyTab === 'session'" class="history-list">
          <p v-if="!sessionVersions.length" class="history-empty">当前会话还没有生成应用版本。</p>
          <div v-for="(version, index) in sessionVersions" :key="version.id" class="history-item" :class="{ active: !projectPreview && (current.remoteId || current.id) === version.id }"><button class="version-select" :disabled="busy" @click="selectVersion(version); showPanel(false)"><span class="history-indicator"></span><span class="history-copy"><strong>{{ version.title }} <small class="version-badge">V{{ index + 1 }}</small></strong><small>{{ version.sample ? '示例版本' : formatTime(version.createdAt) }}</small></span></button><el-button v-if="!version.sample && !version.blank" text class="restore-button" :disabled="busy" @click="improve(version, false, true)">继续优化</el-button></div>
        </div>
        <div v-else class="history-list"><p v-if="!products.length" class="history-empty">生成应用后，每个会话的最新版本会显示在这里。</p><div v-for="version in products" :key="version.id" class="history-item" :class="{ active: projectPreview?.id === version.id }"><button class="version-select" :disabled="busy" @click="previewProjectVersion(version)"><span class="history-indicator"></span><span class="history-copy"><strong>{{ version.title }} <small v-if="!version.sample" class="version-badge">V{{ versionNumberFor(version) }}</small></strong><small>{{ version.sample ? '示例版本' : formatTime(version.createdAt) }}</small></span></button></div></div></section>
      <section ref="chatPanel" v-show="!collapsed && !historyOpen" class="chat-column">
        <div class="panel-heading" v-if="optimizing || messages.length"><div v-if="optimizing" class="optimization-heading"><div>继续优化 · {{ sourceLabel }}</div><h1 :title="current.title">{{ current.title }}</h1></div><div v-else-if="messages.length" class="chat-heading">
          <button :title="fullName(messages[0] || current)" @click="editName(messages[0] || current)">{{ shortName(messages[0] || current) }} ✎</button><el-tag v-if="current.demoOnly" class="demo-history-tag" effect="plain" round>本地演示 · 不保存</el-tag>
        </div></div>
        <div class="chat-content" :class="{ chatting: chatEntries.length }">
          <div ref="chatLog" class="thread-scroll">
          <div v-if="chatEntries.length" class="chat-log" role="log" aria-label="会话对话">
            <article v-for="turn in chatEntries" :key="turn.id">
              <p class="user-message">{{ turn.prompt }}</p>
              <div class="agent-line"><span>✦</span> Builder · 工程师</div>
              <template v-if="turn.submission">
                <p class="ai-message">{{ turn.id === submissionId && (busy || failed) ? '已收到需求。' : turn.reply || '已提交，尚未保存应用版本。' }}</p>
              </template>
              <template v-else>
              <p class="ai-message">{{ turn.reply }}</p>
              <details v-if="turn.workflow" class="saved-workflow"><summary>查看已确认功能与架构方案</summary><p>{{ (turn.workflow.confirmedFeatures || []).map(item => item.title).join(' · ') }}</p><p>{{ (turn.workflow.decisions || []).join(' · ') }}</p></details>
              <div class="app-card" :class="{ chosen: (current.remoteId || activeId) === turn.id }">
                <button :disabled="busy" @click="selectVersion(turn)">
                  <strong>{{ turn.title }}</strong><small v-if="turn.id === latestTurn?.id" class="latest-badge">最新版本</small><small v-if="turn.verification">自测通过 · {{ turn.verification.count }} 步</small> · V{{ versionNumber(turn.id) }}
                  <small v-if="turn.parentId">基于 V{{ versionNumber(turn.parentId) }}</small>
                </button>
                <div><el-button text :disabled="busy" @click="selectVersion(turn)">查看预览</el-button>
                  <el-button text type="primary" :disabled="busy" @click="improve(turn)">继续优化</el-button>
                  <el-button text @click="downloadProject(turn)">下载 ZIP</el-button></div>
              </div>
              </template>
            </article>
          </div>
          <section v-if="analysisPlan" class="analysis-plan" aria-label="需求分析与功能确认">
            <div class="analysis-plan-head"><strong>{{ analysisPlan.confirmed ? '功能清单已确认' : '需求分析 · 请确认要实现的功能' }}</strong><span>模板：{{ analysisPlan.template }}</span></div>
            <label v-for="feature in analysisPlan.features" :key="feature.id" class="analysis-feature"><input v-model="feature.selected" :disabled="analysisPlan.confirmed" type="checkbox"><span><strong>{{ feature.title }}</strong><small>{{ feature.description }}</small></span></label>
            <details class="design-preview"><summary>查看架构设计与文件计划</summary><p><b>模块：</b>{{ analysisPlan.modules.join(' · ') }}</p><p><b>技术决策：</b>{{ analysisPlan.decisions.join(' · ') }}</p><pre>{{ analysisPlan.fileTree.join('\n') }}</pre></details>
            <p class="quota-explainer">需求分析消耗 1 次模型额度；确认后生成、修复也会按实际模型调用计入额度。</p>
            <el-button v-if="!analysisPlan.confirmed" type="primary" :disabled="busy || !analysisPlan.features.some(item => item.selected) || (!quota.remaining && !quota.unlimited)" @click="submitPrompt">确认功能并开始构建</el-button>
            <span v-else class="workflow-progress">方案已确认 · 正在依次生成与验收</span>
          </section>
          <div v-if="isOldVersion && !optimizing" class="old-version-choice" role="status">
            <span>正在查看旧版本 V{{ currentTurnIndex + 1 }}。是否基于此版本继续生成？</span>
            <div><el-button size="small" type="primary" @click="improve(current, false, true)">基于此版本生成</el-button><el-button v-if="latestTurn" size="small" text @click="selectVersion(latestTurn)">查看最新版本</el-button></div>
          </div>
          <div v-if="optimizing || (!current.sample && !current.blank && !isOldVersion)" class="edit-source">
            <span>基于「{{ current.title }}」{{ sourceLabel }} 生成新版本</span>
            <el-button text type="primary" :disabled="busy" @click="openSessionVersions()">切换版本</el-button>
          </div>
          <p v-if="pauseNotice" role="status" class="batch-note">{{ pauseNotice }}</p>
          <div v-if="busy" class="generating-status"><span class="loading-orb"></span><span>{{ stage || '正在构建你的应用…' }}</span></div>
          <section v-if="failed && !busy" class="failed-turn" role="alert" ref="failurePanel">
            <div class="failed-heading"><span aria-hidden="true">!</span> {{ failed.message }}</div>
            <p>已保留原页面和输入内容。{{ failed.retryable ? '重新生成可能消耗 1 次额度。' : '' }}</p>
            <div class="retry-actions">
              <button v-if="failed.retryable && failed.payload.prompt === combined" type="button" @click="generate(true)"><el-icon><Refresh /></el-icon>重试</button>
              <button type="button" @click="editFailure">{{ failed.payload.prompt === combined ? '修改要求' : '继续编辑' }}</button>
            </div>
          </section>
          <el-alert v-if="error" :title="error" type="warning" :closable="true" show-icon class="error-alert" @close="error = ''" />
          </div>
          <div class="composer">
          <div class="prompt-label"><span>{{ (current.sample && !optimizing) || current.blank ? '描述你的应用' : '希望如何优化？' }}</span><span class="char-count">{{ combined.length }} / 3000</span></div>
          <el-input ref="promptInput" :disabled="busy" v-model="prompt" @keydown="handlePromptKeydown" data-testid="prompt-input" class="prompt-input" type="textarea" :rows="2" maxlength="3000" resize="none" :placeholder="(current.sample && !optimizing) || current.blank ? '描述想做的应用…' : '例如：保留现有功能，增加深色模式…'" />
          <div class="composer-footer">
            <div class="model-choice"><select v-model="model" aria-label="会话模型" :disabled="busy"><option value="deepseek">DeepSeek</option></select><small title="需求分析、代码生成和自动修复均按实际模型调用计入额度">{{ quota.unlimited ? '白名单不限平台额度 · API 使用仍可能计费' : 'DeepSeek · 各阶段按调用计额' }}</small></div>
            <el-button v-if="busy" class="send-button composer-send stop-button" circle :disabled="pausing || saving" :aria-label="saving ? '正在保存' : '暂停生成'" @click="pause">{{ saving ? '…' : 'Ⅱ' }}</el-button>
            <el-button v-else type="primary" class="send-button composer-send" circle :disabled="!combined || combined.length > 3000 || (!quota.remaining && !quota.unlimited)" :aria-label="analysisPlan && !analysisPlan.confirmed ? '确认功能并开始构建' : analysisPlan?.confirmed ? '开始生成代码' : '开始需求分析'" @click="submitPrompt"><el-icon><ArrowUp /></el-icon></el-button>
          </div>
          </div>
        </div>
      </section>
      <div v-if="sessionMenu.open" class="session-context-backdrop" @click="sessionMenu.open = false" @contextmenu.prevent="sessionMenu.open = false"></div>
      <div v-if="sessionMenu.open" class="session-context-menu" :style="{ left: `${sessionMenu.x}px`, top: `${sessionMenu.y}px` }" role="menu">
        <button role="menuitem" @click="editName(sessionMenu.group[0])">✎ 重命名</button>
        <button role="menuitem" class="danger" @click="removeSession(sessionMenu.group)">⌫ 删除会话</button>
      </div>

      <div v-if="!displayVersion.blank && !projectPreview && !previewCollapsed && !collapsed && !historyOpen" class="pane-resizer" role="separator" aria-orientation="vertical" aria-label="拖动调整会话与预览宽度" :aria-valuenow="chatWidth" aria-valuemin="300" aria-valuemax="720" tabindex="0" @pointerdown="startResize" @pointermove="moveResize" @pointerup="stopResize" @pointercancel="stopResize" @keydown.left.prevent="resizeWithKeyboard(-24)" @keydown.right.prevent="resizeWithKeyboard(24)"><span></span></div>
      <section v-if="!displayVersion.blank" v-show="!previewCollapsed" ref="previewPanel" class="preview-column" data-testid="preview-panel">
        <div class="preview-toolbar"><div v-if="projectPreview" class="project-preview-title"><strong>项目版本 · 只读预览</strong><span>{{ projectPreview.title }} · V{{ versionNumberFor(projectPreview) }}</span><el-button text type="primary" @click="exitProjectPreview">返回项目版本</el-button></div><div v-else class="preview-tabs"><button :class="{ selected: activeTab === 'preview' }" @click="activeTab = 'preview'"><el-icon><VideoPlay /></el-icon> 预览</button><button :class="{ selected: activeTab === 'code' }" @click="activeTab = 'code'"><el-icon><Document /></el-icon> 代码</button></div><div class="preview-actions"><el-button v-if="!projectPreview" text @click="expanded = !expanded">{{ expanded ? '退出全屏' : '全屏' }}</el-button><span v-if="activeTab === 'preview'" class="live-label"><i></i> {{ projectPreview ? 'PROJECT PREVIEW' : 'LIVE PREVIEW' }}</span><el-button text class="toolbar-button" @click="frameKey++"><el-icon><Refresh /></el-icon></el-button><el-button v-if="!projectPreview" text class="toolbar-button" title="下载当前版本前端工程 ZIP" @click="downloadProject(displayVersion)"><el-icon><Download /></el-icon></el-button></div></div>
        <ProjectExplorer v-if="activeTab === 'code' && !displayVersion.blank" :version="displayVersion" />
        <div class="canvas-wrap" v-else-if="!displayVersion.blank">
          <div class="browser-bar"><div class="traffic-lights"><i></i><i></i><i></i></div><div class="address-bar"><el-icon><Monitor /></el-icon><span>preview.atoms.dev</span></div><div class="browser-spacer"></div></div>
          <div v-if="activeTab === 'preview'" v-fit-preview class="iframe-wrap"><iframe tabindex="0" @load="focusPreview" :style="{ zoom: previewScale, width: (100 / previewScale) + '%', height: (100 / previewScale) + '%' }" :key="frameKey" class="app-frame" :srcdoc="previewHtml" sandbox="allow-scripts" title="生成应用预览" /></div>

        </div>
        <div v-else class="empty-canvas" aria-label="空白预览"></div><div v-if="!displayVersion.blank && activeTab === 'preview' && !projectPreview" class="preview-footer"><div class="preview-title"><span class="app-icon"><el-icon><Monitor /></el-icon></span><div><strong>{{ displayVersion?.title || '轻量任务板' }}</strong><small>{{ displayVersion?.sample ? '示例应用 · 可交互' : 'AI 生成 · 版本快照' }}</small></div></div><div class="preview-footer-actions"><span class="viewport-label"><el-icon><Monitor /></el-icon> Desktop</span><el-button text class="toolbar-button" @click="copyPrompt(displayVersion?.prompt || '')"><el-icon><CopyDocument /></el-icon></el-button></div></div>
      </section>
    </section>
    <footer class="statusbar"><span><i class="status-dot online"></i> All systems operational</span><span>Made for builders <b>✳</b></span><span>Vue · Vite · DeepSeek</span></footer>
  </main>
</template>
