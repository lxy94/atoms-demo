import { securePreviewDocument } from './preview.js'
import { reviewGeneratedHtml } from './review.js'
import { chromium } from 'playwright'

export class CheckError extends Error {}
let running = false
const waiting = []
function aborted(signal) {
  return signal?.reason instanceof Error ? signal.reason : new DOMException('The operation was aborted', 'AbortError')
}
function releaseLock() {
  let released = false
  return () => {
    if (released) return
    released = true
    while (waiting.length) {
      const next = waiting.shift()
      next.signal?.removeEventListener('abort', next.onAbort)
      if (next.signal?.aborted) { next.reject(aborted(next.signal)); continue }
      next.resolve(releaseLock())
      return
    }
    running = false
  }
}
function acquire(signal) {
  if (signal?.aborted) return Promise.reject(aborted(signal))
  if (!running) { running = true; return Promise.resolve(releaseLock()) }
  return new Promise((resolve, reject) => {
    const entry = { signal, resolve, reject, onAbort: null }
    entry.onAbort = () => {
      const index = waiting.indexOf(entry)
      if (index < 0) return
      waiting.splice(index, 1)
      reject(aborted(signal))
    }
    signal?.addEventListener('abort', entry.onAbort, { once: true })
    waiting.push(entry)
  })
}

export async function verifyApp({ html, steps }, signal) {
  const reviewIssues = reviewGeneratedHtml(html)
  if (reviewIssues.length) throw new CheckError('代码审查未通过：' + reviewIssues.join('；'))
  if (!Array.isArray(steps) || !steps.length || steps.length > 12)
    throw new CheckError('缺少有效的交互验收步骤')
  const release = await acquire(signal)
  let browser, timer
  const close = () => browser?.close().catch(() => {})
  try {
    signal?.throwIfAborted()
    browser = await chromium.launch({
      ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}),
      timeout: 15000
    })
    signal?.throwIfAborted()
    signal?.addEventListener('abort', close, { once: true })
    timer = setTimeout(close, 18000)
    timer.unref()
    const page = await browser.newPage({ acceptDownloads: false, serviceWorkers: 'block', offline: true })
    page.setDefaultTimeout(2000)
    await page.route('**/*', route => route.abort())
    let problem
    page.on('pageerror', e => { problem = e.name })
    page.on('dialog', dialog => { problem = 'dialog'; dialog.dismiss().catch(() => {}) })
    const source = securePreviewDocument(html).replaceAll('&', '&amp;').replaceAll('"', '&quot;')
    await page.setContent('<iframe sandbox="allow-scripts" width="900" height="700" srcdoc="' + source + '"></iframe>')
    const frame = page.frameLocator('iframe')
    await frame.locator('body').waitFor({ state: 'visible' })
    async function checkPage() {
      if (problem || await frame.locator('html[data-preview-error]').count())
        throw new CheckError('页面脚本异常，请检查初始化逻辑')
      const overlap = await frame.locator('.tile[data-value]').evaluateAll(nodes => {
        const boxes = nodes.map(n => n.getBoundingClientRect()).filter(b => b.width && b.height)
        return boxes.slice(0, 100).some((a, i) => boxes.slice(0,i).some(b =>
          Math.min(a.right,b.right) - Math.max(a.left,b.left) > a.width * 0.4 &&
          Math.min(a.bottom,b.bottom) - Math.max(a.top,b.top) > a.height * 0.4))
      })
      if (overlap) throw new CheckError('棋盘数字块重叠')
    }
    await page.waitForTimeout(250)
    await checkPage()
    let acted = false, checked = false
    for (const [index, step] of steps.entries()) {
      signal?.throwIfAborted()
      try {
        if (step.action === 'key') {
          if (!/^(Arrow(Up|Down|Left|Right)|Enter|Escape|Space|Backspace|[0-9a-z.+*/=-])$/.test(step.value)) throw Error()
          await frame.locator('body').evaluate(body => body.ownerDocument.defaultView.focus())
          await page.keyboard.press(step.value)
          acted = true
          checked = false
          continue
        }
        if (typeof step.selector !== 'string' || !step.selector || step.selector.length > 150 || step.selector.includes('>>')) throw Error()
        const el = frame.locator('css=' + step.selector)
        if (step.action === 'count') {
          if (!Number.isInteger(step.value) || step.value < 1) throw Error()
          await page.waitForTimeout(250)
          if (await el.count() !== step.value) throw Error()
          for (const item of await el.all()) if (!await item.isVisible()) throw Error()
          await checkPage()
          checked = true
          continue
        }
        await el.waitFor({ state: 'visible' })
        if (step.action === 'click' || step.action === 'fill') {
          if (step.action === 'click') await el.click()
          else await el.fill(step.value)
          acted = true
          checked = false
        } else if (step.action === 'expect' && typeof step.value === 'string' && step.value.trim()) {
          const deadline = Date.now() + 1500
          while (true) {
            const value = await el.evaluate(node => /^(INPUT|TEXTAREA|SELECT)$/.test(node.tagName) ? node.value : node.innerText)
            if (value?.trim() === step.value.trim()) break
            if (Date.now() > deadline) throw Error()
            await page.waitForTimeout(80)
          }
          checked = true
        } else throw Error()
      } catch (error) {
        if (error instanceof CheckError) throw error
        throw new CheckError(problem ? '页面脚本异常：' + problem : '第 ' + (index + 1) + ' 步未达到预期')
      }
    }
    await page.waitForTimeout(250)
    await checkPage()
    if (!checked || (!acted && await frame.locator('button,input,textarea,select,[role=button]').count()))
      throw new CheckError('缺少操作后的结果验证')
    return { count: steps.length, interactive: acted }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', close)
    await close()
    release()
  }
}
