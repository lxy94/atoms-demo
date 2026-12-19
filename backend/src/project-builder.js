import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { symlink } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { validateProjectResponse } from './project-response.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const MAX_PREVIEW_BYTES = 1024 * 1024
const DEFAULT_TIMEOUT_MS = 90000
// Keep generated app files beside the API project by default; never put user-requested code under Windows' C: temp directory.
const BUILD_TMP = path.resolve(process.env.PROJECT_BUILD_TMPDIR || path.join(HERE, '../.build-tmp'))

function abortError(signal) {
  return signal?.reason instanceof Error ? signal.reason : new DOMException('The operation was aborted', 'AbortError')
}

async function typecheck(root, signal, timeoutMs) {
  const cli = path.resolve(HERE, '../node_modules/vue-tsc/bin/vue-tsc.js')
  return runNodeTool(cli, ['--noEmit', '-p', path.join(root, 'tsconfig.json')], root, signal, timeoutMs)
}

function toolEnvironment() {
  const env = {}
  for (const name of ['PATH', 'Path', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'HOME', 'USERPROFILE']) if (process.env[name]) env[name] = process.env[name]
  return env
}

async function runNodeTool(script, args, cwd, signal, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError(signal))
    const tool = path.basename(script)
    const child = spawn(process.execPath, [script, ...args], { cwd, env: toolEnvironment(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    const collect = chunk => { output = (output + chunk.toString()).slice(-12000) }
    child.stdout.on('data', collect)
    child.stderr.on('data', collect)
    let finished = false
    const fail = error => { if (finished) return; finished = true; clearTimeout(timer); signal?.removeEventListener('abort', stop); child.kill(); error.output = output.trim().slice(-3500); reject(error) }
    const timer = setTimeout(() => fail(Object.assign(new Error('构建工具超时'), { code: 'PROJECT_TOOL_ERROR', reason: 'timeout', tool })), timeoutMs)
    timer.unref()
    const stop = () => fail(abortError(signal))
    signal?.addEventListener('abort', stop, { once: true })
    child.on('error', error => fail(Object.assign(error, { systemCode: error.code, code: 'PROJECT_TOOL_ERROR', reason: 'spawn_failed', tool })))
    child.on('close', (code, exitSignal) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', stop)
      if (code === 0) resolve()
      else {
        const detail = output.trim().slice(-3500)
        const systemCode = detail.match(/\b(?:EPERM|EACCES|ENOENT|ENOSPC|ENOMEM|EAGAIN)\b/)?.[0]
        const serviceStopped = /\bthe service (?:was stopped|is no longer running)\b/i.test(detail)
        const toolError = exitSignal || systemCode || serviceStopped || /spawn .* failed|operation not permitted/i.test(detail)
        reject(Object.assign(new Error(detail || `项目检查退出状态 ${exitSignal || code}`), {
          code: toolError ? 'PROJECT_TOOL_ERROR' : 'PROJECT_CODE_ERROR',
          reason: serviceStopped ? 'build_service_stopped' : 'child_exit',
          tool, exitCode: code, exitSignal, systemCode, output: detail,
        }))
      }
    })
  })
}

async function viteBuild(root, signal, timeoutMs) {
  const runner = path.resolve(HERE, './build-generated.js')
  await runNodeTool(runner, [root], root, signal, timeoutMs)
}

async function readBuiltAssets(root, html) {
  const dist = path.join(root, 'dist')
  const assetFiles = await readdir(path.join(dist, 'assets')).catch(() => [])
  const scripts = assetFiles.filter(name => name.endsWith('.js'))
  const styles = assetFiles.filter(name => name.endsWith('.css'))
  if (scripts.length !== 1) throw Object.assign(new Error('构建产物缺少唯一的前端入口脚本'), { code: 'PROJECT_TOOL_ERROR', reason: 'missing_preview_entry', tool: 'build-generated.js' })
  if (/\b(?:src|href)=["']https?:/i.test(html)) throw Object.assign(new Error('构建产物仍引用外部资源'), { code: 'PROJECT_CODE_ERROR' })
  const js = await readFile(path.join(dist, 'assets', scripts[0]), 'utf8')
  const css = (await Promise.all(styles.map(name => readFile(path.join(dist, 'assets', name), 'utf8')))).join('\n')
  let result = html
    .replace(/<link\b[^>]*rel=["']modulepreload["'][^>]*>/gi, '')
    .replace(/<link\b[^>]*rel=["']stylesheet["'][^>]*>/gi, '')
    .replace(/<script\b([^>]*?)src=["'][^"']+\.js["']([^>]*)><\/script>/i, () => '<script type="module">' + js.replaceAll('</script', '<\\/script') + '</script>')
  if (/<\/head>/i.test(result)) result = result.replace(/<\/head>/i, () => `<style>${css.replaceAll('</style', '<\\/style')}</style></head>`)
  else result = `<style>${css.replaceAll('</style', '<\\/style')}</style>${result}`
  const markup = result.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '<script></script>')
  if (/\b(?:src|href)=["'](?:https?:|\.\/assets\/)/i.test(markup)) throw Object.assign(new Error('预览 HTML 仍引用外部资源'), { code: 'PROJECT_CODE_ERROR' })
  return result
}

export async function buildProject({ files, appName = '', signal, timeoutMs = DEFAULT_TIMEOUT_MS, buildImpl = viteBuild, typecheckImpl = typecheck } = {}) {
  const startedAt = Date.now()
  const validated = validateProjectResponse(JSON.stringify({ files, featureDoc: '功能说明', reply: '检查', criteria: ['检查页面', '操作控件', '保留功能'], steps: [{ action: 'expect', selector: 'body', value: 'x' }] }))
  let root
  try {
    signal?.throwIfAborted()
    await mkdir(BUILD_TMP, { recursive: true })
    root = await mkdtemp(path.join(BUILD_TMP, 'atoms-generated-'))
    await mkdir(path.join(root, 'src'), { recursive: true })
    await symlink(path.resolve(HERE, '../node_modules'), path.join(root, 'node_modules'), 'junction')
    const scaffold = {
      'index.html': `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${String(appName || 'Generated App').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</title></head><body><div id="app"></div><script type="module" src="/src/main.ts"></script></body></html>`,
      'package.json': JSON.stringify({ private: true, type: 'module', scripts: { dev: 'vite', typecheck: 'vue-tsc --noEmit', build: 'vue-tsc --noEmit && vite build' }, dependencies: { vue: '3.5.24' }, devDependencies: { '@vitejs/plugin-vue': '6.0.1', typescript: '5.9.3', 'vue-tsc': '3.1.3', vite: '7.2.2' } }, null, 2),
      'tsconfig.json': JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', strict: true, jsx: 'preserve', resolveJsonModule: true, isolatedModules: true, esModuleInterop: true, lib: ['ES2022', 'DOM', 'DOM.Iterable'], skipLibCheck: true, noEmit: true, types: ['vite/client'] }, include: ['src/**/*.ts', 'src/**/*.vue'] }, null, 2),
      'vite.config.ts': "import { defineConfig } from 'vite'\nimport vue from '@vitejs/plugin-vue'\nexport default defineConfig({ base: './', plugins: [vue()], build: { modulePreload: { polyfill: false }, assetsInlineLimit: 600000, rollupOptions: { output: { inlineDynamicImports: true } } } })\n",
      'src/main.ts': "import { createApp } from 'vue'\nimport App from './App.vue'\nimport './style.css'\ncreateApp(App).mount('#app')\n",
      'src/style.css': ':root{font-family:Inter,system-ui,-apple-system,"Segoe UI",sans-serif;color:#1d2433;background:#f4f6fa;font-synthesis:none;text-rendering:optimizeLegibility}*{box-sizing:border-box}body{margin:0;min-width:320px;min-height:100vh}button,input,textarea,select{font:inherit}button{cursor:pointer}\n',
    }
    for (const [name, content] of Object.entries(scaffold)) {
      const target = path.join(root, ...name.split('/'))
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, content, 'utf8')
    }
    const storedFiles = { ...scaffold, ...validated.files }
    for (const [name, content] of Object.entries(validated.files)) {
      const target = path.resolve(root, ...name.split('/'))
      if (!target.startsWith(root + path.sep)) throw new Error('项目响应包含越界文件路径')
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, content, 'utf8')
    }
    signal?.throwIfAborted()
    const deadline = Date.now() + timeoutMs
    const remaining = () => Math.max(1, deadline - Date.now())
    await typecheckImpl(root, signal, remaining())
    signal?.throwIfAborted()
    await buildImpl(root, signal, remaining())
    signal?.throwIfAborted()
    const html = await readFile(path.join(root, 'dist', 'index.html'), 'utf8')
    const previewHtml = await readBuiltAssets(root, html)
    const bundleBytes = Buffer.byteLength(previewHtml, 'utf8')
    if (bundleBytes > MAX_PREVIEW_BYTES) throw Object.assign(new Error('构建预览超过 1 MB'), { code: 'PROJECT_CODE_ERROR' })
    return { files: storedFiles, previewHtml, buildMs: Date.now() - startedAt, bundleBytes }
  } catch (error) {
    if (signal?.aborted) throw abortError(signal)
    if (error?.code === 'PROJECT_CODE_ERROR') throw Object.assign(error, { code: 'PROJECT_CODE_ERROR' })
    if (error?.code === 'PROJECT_TOOL_ERROR' || error?.code === 'PROJECT_BUILD_ERROR') throw error
    if (/timeout/i.test(String(error?.message))) throw Object.assign(error, { code: 'PROJECT_TOOL_ERROR' })
    throw Object.assign(new Error(`Vue 工程构建环境失败：${String(error?.message || error).slice(0, 1500)}`), {
      code: 'PROJECT_TOOL_ERROR',
      systemCode: error?.code,
      operation: error?.syscall,
    })
  } finally {
    if (root) await rm(root, { recursive: true, force: true }).catch(() => {})
  }
}
