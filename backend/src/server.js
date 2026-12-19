import { verifyApp, CheckError } from './verify.js'
import { owner, history, context, saveTurn } from './history.js'
import { randomUUID } from 'node:crypto'
import http from 'node:http'
import { pathToFileURL } from 'node:url'
import { Pool } from 'pg'
import { analyzeRequirements, generateWithDeepSeek } from './provider.js'
import { hashIp, reserveAttempt } from './quota.js'
import { MAX_HTML_BYTES } from './stream-json.js'

const BODY_LIMIT = 70 * 1024
const PROMPT_LIMIT = 3000

function json(res, status, value) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)) }
async function readJson(req) {
  const chunks = []; let bytes = 0
  for await (const chunk of req) { bytes += chunk.length; if (bytes > BODY_LIMIT) throw Object.assign(new Error('Request body is too large'), { status: 413 }); chunks.push(chunk) }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw Object.assign(new Error('Invalid JSON body'), { status: 400 }) }
}

export function createServer({ env = process.env, pool = new Pool({ connectionString: env.DATABASE_URL, ssl: env.DATABASE_URL?.includes('render.com') ? { rejectUnauthorized: false } : undefined }), fetchImpl = fetch, generate = generateWithDeepSeek, analyze = analyzeRequirements, verify = verifyApp } = {}) {
  const origins = (env.FRONTEND_ORIGINS || 'http://localhost:5173,http://127.0.0.1:5173').split(',').map(x => x.trim()).filter(Boolean)
  const jobs = new Map()
  const pending = new Set()
  return http.createServer(async (req, res) => {
    const origin = req.headers.origin
    if (origin && origins.includes(origin)) { res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin'); res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization'); res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS') }
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end() }
    const path = new URL(req.url, 'http://localhost').pathname
    if (req.method === 'GET' && path === '/health') {
      try { const result = await pool.query('SELECT used FROM quota_global WHERE id = 1'); const used = Number(result.rows[0]?.used || 0); const limit = Number(env.GLOBAL_LIMIT || 20); return json(res, 200, { ok: true, remaining: Math.max(0, limit - used), limit }) }
      catch { return json(res, 503, { ok: false, message: 'Quota database unavailable' }) }
    }
    const key = owner(req)
    if (req.method === 'POST' && path === '/api/analyze') {
      if (!env.DEEPSEEK_API_KEY) return json(res, 503, { code: 'model_unconfigured', message: '生成服务尚未配置。' })
      let body
      try { body = await readJson(req) } catch (e) { return json(res, e.status || 400, { code: 'invalid_request', message: e.message }) }
      if (typeof body?.prompt !== 'string' || !body.prompt.trim() || body.prompt.trim().length > PROMPT_LIMIT) return json(res, 400, { code: 'invalid_prompt', message: `prompt must contain 1 to ${PROMPT_LIMIT} characters` })
      const rawIp = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').toString().split(',').at(-1).trim()
      let reservation
      try { reservation = await reserveAttempt({ pool, ipHash: hashIp(rawIp, env.RATE_LIMIT_SALT || 'local-development-salt'), globalLimit: Number(env.GLOBAL_LIMIT || 20), ipLimit: Number(env.IP_HOURLY_LIMIT || 6) }) }
      catch { return json(res, 503, { code: 'quota_unavailable', message: '额度服务暂时不可用。' }) }
      if (!reservation.ok) return json(res, 429, { code: reservation.reason === 'global' ? 'quota_exhausted' : 'ip_rate_limited', message: reservation.reason === 'global' ? '体验额度已用完。' : '本小时请求次数已达上限，请稍后重试。', remaining: reservation.remaining })
      const controller = new AbortController()
      res.on('close', () => { if (!res.writableEnded) controller.abort() })
      try {
        const plan = await analyze({ prompt: body.prompt.trim(), apiKey: env.DEEPSEEK_API_KEY, model: env.DEEPSEEK_MODEL || 'deepseek-chat', fetchImpl, signal: controller.signal })
        if (controller.signal.aborted) return
        return json(res, 200, { plan, remaining: reservation.remaining })
      } catch (e) {
        if (controller.signal.aborted) return
        console.error('Requirement analysis failed', e.message)
        return json(res, 502, { code: 'analysis_failed', message: e.message || '需求分析失败，请重试。', remaining: reservation.remaining })
      }
    }
    if (req.method === 'POST' && path === '/api/generate/pause') {
      if (!key) return json(res, 401, {})
      let input
      try { input = await readJson(req) } catch { return json(res, 400, {}) }
      const job = jobs.get(key + '/' + input?.requestId)
      if (!job) return json(res, 404, { state: 'finished' })
      if (job.state === 'running') {
        job.state = 'paused'
        job.controller.abort()
      }
      return json(res, 200, { state: job.state })
    }
    if (req.method === 'GET' && path === '/api/history') {
      if (!key) return json(res, 401, { message: '缺少工作区凭证' })
      try { return json(res, 200, await history(pool, key)) }
      catch { return json(res, 503, { message: '历史会话暂时不可用' }) }
    }
    if (path === '/api/sessions' && ['GET','POST'].includes(req.method)) {
      if (!key) return json(res, 401, { message: '缺少工作区凭证' })
      try {
        if (req.method === 'GET') {
          const result = await pool.query(`SELECT id,title,model,created_at AS "createdAt" FROM app_sessions WHERE owner_hash=$1 AND first_prompt='' ORDER BY created_at DESC`, [key])
          return json(res, 200, result.rows)
        }
        const input = await readJson(req)
        if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(input?.id)) return json(res,400,{})
        const saved = await pool.query(`INSERT INTO app_sessions(id,owner_hash) SELECT $1,$2 WHERE
          (SELECT count(*) FROM app_sessions WHERE owner_hash=$2 AND first_prompt='') < 30
          ON CONFLICT DO NOTHING RETURNING id`, [input.id,key])
        return json(res, saved.rowCount ? 201 : 409, {})
      } catch { return json(res,503,{}) }
    }
    const deleteSession = path.match(/^\/api\/sessions\/([a-f0-9-]{36})$/i)
    if (req.method === 'DELETE' && deleteSession) {
      if (!key) return json(res, 401, { message: '缺少工作区凭证' })
      let client
      try {
        client = await pool.connect()
        await client.query('BEGIN')
        const found = await client.query('SELECT id FROM app_sessions WHERE owner_hash=$1 AND id::text=$2 FOR UPDATE', [key, deleteSession[1]])
        if (!found.rowCount) { await client.query('ROLLBACK'); return json(res, 404, { message: '未找到会话' }) }
        await client.query('UPDATE app_turns SET parent=NULL WHERE owner_hash=$1 AND conversation=$2', [key, deleteSession[1]])
        await client.query('DELETE FROM app_turns WHERE owner_hash=$1 AND conversation=$2', [key, deleteSession[1]])
        await client.query('DELETE FROM app_sessions WHERE owner_hash=$1 AND id::text=$2', [key, deleteSession[1]])
        await client.query('COMMIT')
        return json(res, 200, { deleted: true })
      } catch { await client?.query('ROLLBACK').catch(() => {}); return json(res, 503, { message: '删除会话失败，请重试' }) }
      finally { client?.release() }
    }
    if (req.method === 'POST' && path === '/api/history/rename') {
      if (!key) return json(res, 401, { message: '缺少工作区凭证' })
      try {
        const input = await readJson(req)
        const name = input?.name
        if (typeof name !== 'string' || name.length > 120 || typeof input.conversation !== 'string')
          return json(res, 400, { message: '名称最多 120 个字符' })
        const result = await pool.query(
          `UPDATE app_sessions SET title=COALESCE($1,first_prompt) WHERE owner_hash=$2 AND id::text=$3`,
          [name.trim() || null, key, input.conversation])
        if (!result.rowCount) return json(res, 404, { message: '未找到会话' })
        return json(res, 200, { name: name.trim() })
      } catch (e) { return json(res, e.status || 503, { message: '无法保存名称，请重试' }) }
    }
    if (req.method !== 'POST' || path !== '/api/generate') return json(res, 404, { error: 'not_found' })
    let body
    try { body = await readJson(req) } catch (e) { return json(res, e.status || 400, { code: 'invalid_request', message: e.message }) }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json(res, 400, { code: 'invalid_request', message: 'Request must be a JSON object' })
    if (typeof body.prompt !== 'string' || !body.prompt.trim() || body.prompt.trim().length > PROMPT_LIMIT) return json(res, 400, { code: 'invalid_prompt', message: `prompt must contain 1 to ${PROMPT_LIMIT} characters` })
    if (typeof body.currentHtml !== 'undefined' && (typeof body.currentHtml !== 'string' || Buffer.byteLength(body.currentHtml) > MAX_HTML_BYTES)) return json(res, 400, { code: 'invalid_html', message: 'currentHtml exceeds 30 KB' })
    if (typeof body.previousCriteria !== 'undefined' && (!Array.isArray(body.previousCriteria) || body.previousCriteria.length > 5 || body.previousCriteria.some(x => typeof x !== 'string' || x.length > 250))) return json(res, 400, { code: 'invalid_criteria', message: 'previousCriteria must contain at most 5 short strings' })
    if (typeof body.confirmedFeatures !== 'undefined' && (!Array.isArray(body.confirmedFeatures) || body.confirmedFeatures.length > 8 || body.confirmedFeatures.some(item => typeof item?.title !== 'string' || typeof item?.description !== 'string'))) return json(res, 400, { code: 'invalid_features', message: 'confirmedFeatures must contain at most 8 feature objects' })
    if (typeof body.designPlan !== 'undefined' && (typeof body.designPlan !== 'object' || body.designPlan === null || JSON.stringify(body.designPlan).length > 12000)) return json(res, 400, { code: 'invalid_design', message: 'designPlan is invalid or too large' })
    if (!env.DEEPSEEK_API_KEY) return json(res, 503, { code: 'model_unconfigured', message: 'Generation service is not configured yet.' })
    if (body.model && body.model !== 'deepseek') return json(res,400,{message:'目前仅支持 DeepSeek'})
    // Recover saved responses before reserving another generation.
    if (body.requestKey !== undefined) {
      if (!key || typeof body.requestKey !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.requestKey))
        return json(res, 400, { message: '无效的请求编号' })
      const ticket = key + '/' + body.requestKey
      if (pending.has(ticket)) return json(res, 409, { message: '上一次请求仍在处理，请稍后重试。' })
      pending.add(ticket)
      try {
        const saved = await pool.query("SELECT snapshot FROM app_turns WHERE owner_hash=$1 AND snapshot->>'requestKey'=$2", [key, body.requestKey])
        const version = saved.rows[0]?.snapshot
        if (version) {
          if (version.prompt !== body.prompt.trim() || version.parentId !== body.parentId)
            return json(res, 409, { message: '请求内容已更改，请重新发送。' })
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
          return res.end('event: done\ndata: ' + JSON.stringify({ version, html: version.html }) + '\n\n')
        }
        return await runGeneration()
      } catch {
        if (!res.headersSent) return json(res, 503, { message: '暂时无法查询生成记录，请重试。' })
        res.end()
      } finally { pending.delete(ticket) }
    }
    return runGeneration()
    async function runGeneration() {
      if (body.sessionId) {
        try {
          const found = await pool.query("SELECT id FROM app_sessions WHERE id::text=$1 AND owner_hash=$2 AND first_prompt=''", [body.sessionId,key])
          if (!found.rowCount || body.parentId) return json(res,409,{message:'请重新打开该会话'})
        } catch { return json(res,503,{message:'读取会话失败'}) }
      }
      let parent, thread = ''
      if (body.parentId) {
        try {
          const turns = key ? await history(pool, key) : []
          parent = turns.find(t => t.id === body.parentId)
          if (!parent) return json(res, 404, { message: '找不到所选版本' })
          thread = context(turns, parent)
        } catch { return json(res, 503, { message: '读取会话失败' }) }
      }
      const rawIp = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').toString().split(',').at(-1).trim()
      let reservation
      try { reservation = await reserveAttempt({ pool, ipHash: hashIp(rawIp, env.RATE_LIMIT_SALT || 'local-development-salt'), globalLimit: Number(env.GLOBAL_LIMIT || 20), ipLimit: Number(env.IP_HOURLY_LIMIT || 6) }) }
      catch { return json(res, 503, { code: 'quota_unavailable', message: 'Generation quota service is temporarily unavailable.' }) }
      if (!reservation.ok) return json(res, 429, { code: reservation.reason === 'global' ? 'quota_exhausted' : 'ip_rate_limited', message: reservation.reason === 'global' ? 'Demo generation limit has been reached.' : 'Please wait before trying again.', remaining: reservation.remaining })

      if (res.destroyed) return
      const controller = new AbortController()
      const job = { controller, state: 'running' }
      const jobId = key && key + '/' + randomUUID()
      if (jobId) jobs.set(jobId, job)
      res.on('close', () => {
        if (!res.writableEnded && job.state !== 'saving') controller.abort()
      })
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' })
      const send = (event, data) => { if (!res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`) }
      controller.signal.addEventListener('abort', () => {
        if (job.state === 'paused') send('paused', {})
      }, { once: true })
      const heartbeat = setInterval(() => {
        if (!res.destroyed && !res.writableEnded) res.write(': keep-alive\n\n')
      }, 15000)
      send('status', { requestId: jobId?.split('/')[1], stage: '模板已锁定，架构方案已确认；正在按功能清单生成代码…' })
      try {
        const generationOptions = { prompt: body.prompt.trim(), thread, currentHtml: parent?.html || body.currentHtml || '', previousCriteria: body.previousCriteria || [], confirmedFeatures: Array.isArray(body.confirmedFeatures) ? body.confirmedFeatures : [], designPlan: body.designPlan || null, apiKey: env.DEEPSEEK_API_KEY, model: env.DEEPSEEK_MODEL || 'deepseek-chat', fetchImpl, signal: controller.signal, onEvent: () => {} }
        const configuredRepairs = Number(env.MAX_VERIFY_REPAIRS ?? 2)
        const maxRepairs = Number.isInteger(configuredRepairs) && configuredRepairs >= 0 ? Math.min(2, configuredRepairs) : 2
        let result, verificationError
        for (let attempt = 0; attempt <= maxRepairs; attempt++) {
          if (attempt === 0) {
            result = await generate(generationOptions)
          } else {
            let repairReservation
            try { repairReservation = await reserveAttempt({ pool, ipHash: hashIp(rawIp, env.RATE_LIMIT_SALT || 'local-development-salt'), globalLimit: Number(env.GLOBAL_LIMIT || 20), ipLimit: Number(env.IP_HOURLY_LIMIT || 6) }) }
            catch { send('error', { code: 'quota_unavailable', message: '自测发现问题，但额度服务暂不可用，未保存此版本。' }); return }
            if (!repairReservation.ok) {
              send('error', { code: repairReservation.reason === 'global' ? 'quota_exhausted' : 'ip_rate_limited', message: `自测发现问题，额度不足，自动修复未执行（${verificationError}）。未保存此版本。` })
              return
            }
            reservation = repairReservation
            job.state = 'running'
            send('status', { stage: `自测未通过，DeepSeek 正在根据错误修复（${attempt}/${maxRepairs}）…` })
            result = await generate({ ...generationOptions, currentHtml: result.html, previousCriteria: result.criteria, prompt: `${body.prompt.trim()}\n\n自动验收发现问题：${verificationError}。请在保留已有功能的基础上修复这个问题，输出完整可运行的新版本。` })
          }
          if (controller.signal.aborted) return
          // Claim the result synchronously before awaiting browser verification.
          job.state = 'checking'
          send('status', { stage: attempt === 0 ? '正在执行代码规则审查与浏览器交互验收…' : '正在重新执行规则审查与浏览器验收…', saving: true })
          try {
            result.verification = await verify(result, controller.signal)
            verificationError = undefined
            break
          } catch (e) {
            if (controller.signal.aborted) return
            verificationError = e instanceof CheckError ? e.message : '浏览器启动或运行失败'
            console.error('Preview verification failed', e.name, verificationError)
            if (attempt >= maxRepairs) {
              send('error', { code: 'verification_failed', message: `自动自测未通过（已尝试修复 ${maxRepairs} 次）：${verificationError}。未保存此版本，原版本仍可使用。` })
              return
            }
          }
        }
        if (verificationError || !result?.verification) return
        job.state = 'saving'
        send('status', { stage: '模型已返回，正在保存版本…', saving: true })
        const version = key ? await saveTurn(pool, key, parent, body.prompt.trim(), result, body.sessionId, body.requestKey, body.designPlan ? { ...body.designPlan, confirmedFeatures: generationOptions.confirmedFeatures } : null) : undefined
        send('criteria', { items: result.criteria })
        send('done', { version, html: result.html, remaining: reservation.remaining })
      } catch (e) {
        if (!controller.signal.aborted) send('error', { code: 'generation_failed', message: '生成或保存版本失败，请稍后重试。' })
      } finally {
        clearInterval(heartbeat)
        if (jobId) jobs.delete(jobId)
        if (!res.destroyed) res.end()
      }
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createServer()
  const port = Number(process.env.PORT || 10000)
  server.listen(port, '0.0.0.0', () => console.log(`Atoms Demo API listening on ${port}`))
}
