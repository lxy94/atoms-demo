import vm from 'node:vm'

// Small deterministic source checks that run in the existing Node service
// before launching the isolated Playwright interaction checks.
export function reviewGeneratedHtml(html) {
  if (typeof html !== 'string' || !html.trim()) return ['页面源码为空']
  const issues = []
  if (/<script\b[^>]*\bsrc\s*=\s*["']https?:/i.test(html) || /<link\b[^>]*\bhref\s*=\s*["']https?:/i.test(html)) issues.push('页面引用了外部脚本或样式，离线预览无法加载')
  if (/\b(?:eval\s*\(|new\s+Function\s*\()/i.test(html)) issues.push('页面包含动态执行代码，沙箱策略不允许')
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)]
  for (const [index, match] of scripts.entries()) {
    if (/\bsrc\s*=/i.test(match[1]) || /\btype\s*=\s*["'](?:module|application\/ld\+json|application\/json)/i.test(match[1])) continue
    try { new vm.Script(match[2], { filename: `generated-inline-${index + 1}.js` }) }
    catch (error) { issues.push(`第 ${index + 1} 段脚本语法错误：${String(error.message).slice(0, 150)}`) }
  }
  return issues
}
