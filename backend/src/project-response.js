import path from 'node:path'

export const MAX_PROJECT_FILES = 30
export const MAX_PROJECT_BYTES = 150 * 1024
export const MAX_PROJECT_CRITERIA = 8
const SOURCE_PATH = /^src\/(?:[A-Za-z0-9_$.-]+\/)*[A-Za-z0-9_$.-]+\.(?:vue|ts|js|css|json|svg)$/
const ALLOWED_EXTENSIONS = new Set(['.vue', '.ts', '.js', '.css', '.json', '.svg'])
const IMPORT = /\b(?:import|export)\s+(?:[\s\S]*?\s+from\s*)?["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)/g
const STEP_ACTIONS = new Set(['count', 'click', 'fill', 'key', 'expect'])
const KEYS = /^(Arrow(Up|Down|Left|Right)|Enter|Escape|Space|Backspace|[0-9a-z.+*/=-])$/
const FEATURE_DOC_PATH = 'docs/FEATURES.md'
const FENCED_JSON = /^\s*\x60{3}(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n\x60{3}\s*$/i
const SCRIPT_WRAPPER = /^\s*<script(?:\s+(?:setup|lang=["'](?:ts|js)["']))*\s*>([\s\S]*?)<\/script>\s*$/i

function fail(message, validationReason) {
  throw Object.assign(new Error(`项目响应${message}`), { code: 'INVALID_PROJECT_RESPONSE', validationReason })
}

function codeContent(name, source) {
  if (name.endsWith('.vue')) return [...source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)].map(match => match[1]).join('\n')
  if (['.ts', '.js'].includes(path.posix.extname(name))) return source
  return ''
}

function resolveLocalImport(from, specifier, files) {
  const target = path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier))
  if (!target.startsWith('src/') || target.split('/').some(part => part === '..')) fail('包含越界导入')
  const candidates = [target, ...[...ALLOWED_EXTENSIONS].map(extension => target + extension), ...[...ALLOWED_EXTENSIONS].map(extension => target + '/index' + extension)]
  if (!candidates.some(candidate => files[candidate] !== undefined)) fail(`引用的文件未找到：${specifier}`, 'unresolved_import')
}

function validateFiles(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('缺少 files 对象')
  const entries = Object.entries(input).filter(([name]) => name !== FEATURE_DOC_PATH)
  if (!entries.length || entries.length > MAX_PROJECT_FILES) fail(`文件数必须为 1–${MAX_PROJECT_FILES}`)
  const files = Object.create(null)
  let totalBytes = 0
  for (const [name, source] of entries) {
    if (!SOURCE_PATH.test(name) || name.split('/').some(part => part === '.' || part === '..') || name === 'src/main.ts') fail(`包含不允许的文件路径：${name}`, 'invalid_file_path')
    if (typeof source !== 'string' || !source.trim()) fail(`文件为空或格式无效：${name}`)
    totalBytes += Buffer.byteLength(source, 'utf8')
    const script = /\.(?:ts|js)$/.test(name) ? source.match(SCRIPT_WRAPPER) : null
    const normalized = script ? script[1].trim() : source
    if (!normalized) fail('包含空的脚本文件', 'empty_script')
    files[name] = normalized
  }
  if (!files['src/App.vue']) fail('必须包含 src/App.vue')
  if (totalBytes > MAX_PROJECT_BYTES) fail(`源码总大小超过 150 KB`)
  for (const [name, source] of Object.entries(files)) {
    const code = codeContent(name, source)
    IMPORT.lastIndex = 0
    for (const match of code.matchAll(IMPORT)) {
      const specifier = match[1] || match[2]
      if (specifier === 'vue') continue
      if (!specifier.startsWith('.')) fail(`引用了模板以外的依赖：${specifier}`)
      resolveLocalImport(name, specifier, files)
    }
    if (/\b(?:eval|fetch)\s*\(|\bnew\s+Function\s*\(|\b(?:XMLHttpRequest|WebSocket|EventSource)\b/i.test(code)) fail(`包含动态执行或网络请求：${name}`)
    if (/@import\s+(?:url\s*\()?\s*["']?https?:|url\s*\(\s*["']?https?:/i.test(source)) fail(`引用了外部样式或资源：${name}`)
  }
  return { files, totalBytes }
}

function validateSteps(steps) {
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > 12) fail('必须包含 1–12 个浏览器验收步骤')
  return steps.map((step, index) => {
    if (!step || !STEP_ACTIONS.has(step.action)) fail(`第 ${index + 1} 个验收步骤无效`)
    if (step.action === 'key') {
      if (typeof step.value !== 'string' || !KEYS.test(step.value)) fail(`第 ${index + 1} 个验收步骤按键无效`)
      return { action: 'key', value: step.value }
    }
    if (typeof step.selector !== 'string' || !step.selector.trim() || step.selector.length > 150 || step.selector.includes('>>')) fail(`第 ${index + 1} 个验收步骤选择器无效`)
    if (step.action === 'count') {
      if (!Number.isInteger(step.value) || step.value < 1 || step.value > 500) fail(`第 ${index + 1} 个验收步骤数量无效`)
      return { action: step.action, selector: step.selector, value: step.value }
    }
    if (step.action === 'click') return { action: 'click', selector: step.selector }
    if (typeof step.value !== 'string' || step.value.length > 500) fail(`第 ${index + 1} 个验收步骤内容无效`)
    return { action: step.action, selector: step.selector, value: step.value }
  })
}

export function validateProjectResponse(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > 220 * 1024) fail('JSON 超过 220 KB')
  let value
  try { value = JSON.parse(text.match(FENCED_JSON)?.[1] ?? text) } catch { fail('JSON 格式无效或不完整', 'invalid_json') }
  const { files, totalBytes } = validateFiles(value?.files)
  const featureDoc = value.featureDoc ?? value.files[FEATURE_DOC_PATH]
  if (typeof featureDoc !== 'string' || !featureDoc.trim() || featureDoc.length > 20000) fail('缺少有效功能说明')
  if (typeof value.reply !== 'string' || !value.reply.trim() || value.reply.length > 500) fail('缺少简短生成说明')
  if (!Array.isArray(value.criteria) || value.criteria.length < 3 || value.criteria.length > MAX_PROJECT_CRITERIA || value.criteria.some(item => typeof item !== 'string' || !item.trim() || item.length > 250)) fail(`必须包含 3–${MAX_PROJECT_CRITERIA} 条简短验收项`)
  const appName = typeof value.appName === 'string' ? value.appName.trim().slice(0, 50) : ''
  return {
    files,
    featureDoc,
    appName,
    reply: value.reply.trim(),
    criteria: value.criteria.map(item => item.trim()),
    steps: validateSteps(value.steps),
    sourceBytes: totalBytes,
  }
}
