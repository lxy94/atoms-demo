import { verifyApp, CheckError } from './verify.js'
import { owner, history, context, saveTurn, generationFingerprint, generationStatus, claimGenerationRequest, renewGenerationRequest, failGenerationRequest } from './history.js'
import { randomUUID } from 'node:crypto'
import http from 'node:http'
import { isIP } from 'node:net'
import { pathToFileURL } from 'node:url'
import { Pool } from 'pg'
import { analyzeRequirements, DEFAULT_MODEL, generateWithDeepSeek } from './provider.js'
import { buildProject } from './project-builder.js'
import { MAX_PROJECT_CRITERIA } from './project-response.js'
import { hashIp, reserveAttempt } from './quota.js'
import { MAX_HTML_BYTES } from './stream-json.js'

const BODY_LIMIT = 70 * 1024
const PROMPT_LIMIT = 3000
const GENERATION_TIMEOUT_MS = 420_000
const REQUEST_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function json(res, status, value) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)) }
function logEvent(event, fields = {}) {
  console.log(JSON.stringify({ time: new Date().toISOString(), event, ...fields }))
}
function safeErrorCode(error) {
  const message = String(error?.message || '')
  const providerStatus = message.match(/DeepSeek (?:analysis |request )?failed \((\d{3})\)/i)?.[1]
  if (providerStatus) return `provider_http_${providerStatus}`
  if (error?.code === 'INVALID_PROJECT_RESPONSE') return 'invalid_model_response'
  if (error?.reason === 'timeout') return 'project_build_timeout'
  if (/invalid or incomplete JSON|invalid JSON|response format/i.test(message)) return 'invalid_model_response'
  if (/exceeds (?:30|220) KB|超过 150 KB|超过 1 MB/i.test(message)) return 'output_limit'
  if (error?.code === 'PROJECT_CODE_ERROR') return 'project_code_error'
  if (error?.code === 'PROJECT_TOOL_ERROR') return 'project_tool_error'
  if (/timeout|timed out/i.test(message)) return 'timeout'
  if (/database|postgres|query/i.test(message)) return 'database_error'
  return 'internal_error'
}
function modelSourceFiles(files) {
  if (!files || typeof files !== 'object' || Array.isArray(files)) return null
  const source = Object.fromEntries(Object.entries(files).filter(([name]) => name.startsWith('src/') && name !== 'src/main.ts' && name !== 'src/vite-env.d.ts'))
  return Object.keys(source).length ? source : null
}
function normalizeIp(value) { return String(value || '').trim().replace(/^\[|\]$/g, '').toLowerCase().replace(/^::ffff:/, '') }
function clientIp(req) {
  // Render routes public traffic through Cloudflare; CF-Connecting-IP is set by the edge.
  // Fall back to the first X-Forwarded-For entry for local/non-Render deployments.
  return normalizeIp(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for']?.toString().split(',')[0] || req.socket.remoteAddress || 'unknown')
}
function isLoopback(value) {
  const ip = normalizeIp(value)
  return ip === '::1' || ip === '0:0:0:0:0:0:0:1' || /^127(?:\.\d{1,3}){3}$/.test(ip)
}
function isUnlimitedIp(req, env) {
  // Local testing bypass is opt-in and checks the actual socket peer, never a forwarded header.
  if (String(env.UNLIMITED_LOCAL).toLowerCase() === 'true' && isLoopback(req.socket.remoteAddress)) return true
  const allowed = new Set(String(env.UNLIMITED_IPS || '').split(',').map(normalizeIp).filter(ip => isIP(ip)))
  return allowed.has(clientIp(req))
}
async function reserveModelAttempt({ req, env, pool }) {
  if (isUnlimitedIp(req, env)) return { ok: true, remaining: null, unlimited: true }
  const ip = clientIp(req)
  return reserveAttempt({ pool, ipHash: hashIp(ip, env.RATE_LIMIT_SALT || 'local-development-salt'), globalLimit: Number(env.GLOBAL_LIMIT || 20), ipLimit: Number(env.IP_HOURLY_LIMIT || 6) })
}
async function readJson(req) {
  const chunks = []; let bytes = 0
  for await (const chunk of req) { bytes += chunk.length; if (bytes > BODY_LIMIT) throw Object.assign(new Error('Request body is too large'), { status: 413 }); chunks.push(chunk) }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw Object.assign(new Error('Invalid JSON body'), { status: 400 }) }
}

export function createServer({ env = process.env, pool = new Pool({ connectionString: env.DATABASE_URL, ssl: env.DATABASE_URL?.includes('render.com') ? { rejectUnauthorized: false } : undefined }), fetchImpl = fetch, generate = generateWithDeepSeek, analyze = analyzeRequirements, build = buildProject, verify = verifyApp } = {}) {
  const origins = (env.FRONTEND_ORIGINS || 'http://localhost:5173,http://127.0.0.1:5173').split(',').map(x => x.trim()).filter(Boolean)
  const jobs = new Map()
  const pending = new Set()
  return http.createServer(async (req, res) => {
    const origin = req.headers.origin
    if (origin && origins.includes(origin)) { res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin'); res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization'); res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS') }
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end() }
    const path = new URL(req.url, 'http://localhost').pathname
    if (req.method === 'GET' && path === '/health') {
      try { const result = await pool.query('SELECT used FROM quota_global WHERE id = 1'); const used = Number(result.rows[0]?.used || 0); const limit = Number(env.GLOBAL_LIMIT || 20); return json(res, 200, { ok: true, remaining: Math.max(0, limit - used), limit, unlimited: isUnlimitedIp(req, env) }) }
      catch { return json(res, 503, { ok: false, message: 'Quota database unavailable' }) }
    }
    const key = owner(req)
    if (req.method === 'POST' && path === '/api/analyze') {
      const requestId = randomUUID()
      const startedAt = Date.now()
      if (!env.DEEPSEEK_API_KEY) {
        logEvent('analysis.rejected', { requestId, reason: 'model_unconfigured' })
        return json(res, 503, { code: 'model_unconfigured', message: '生成服务尚未配置。', requestId })
      }
      let body
      try { body = await readJson(req) } catch (e) { return json(res, e.status || 400, { code: 'invalid_request', message: e.message }) }
      if (typeof body?.prompt !== 'string' || !body.prompt.trim() || body.prompt.trim().length > PROMPT_LIMIT) return json(res, 400, { code: 'invalid_prompt', message: `prompt must contain 1 to ${PROMPT_LIMIT} characters` })
      let reservation
      try { reservation = await reserveModelAttempt({ req, env, pool }) }
      catch {
        logEvent('analysis.rejected', { requestId, reason: 'quota_unavailable' })
        return json(res, 503, { code: 'quota_unavailable', message: '额度服务暂时不可用。', requestId })
      }
      if (!reservation.ok) {
        logEvent('analysis.rejected', { requestId, reason: reservation.reason })
        return json(res, 429, { code: reservation.reason === 'global' ? 'quota_exhausted' : 'ip_rate_limited', message: reservation.reason === 'global' ? '体验额度已用完。' : '本小时请求次数已达上限，请稍后重试。', remaining: reservation.remaining, requestId })
      }
      if (res.destroyed) {
        logEvent('analysis.cancelled_before_model', { requestId, reason: 'client_disconnected_after_reservation', quotaAllowed: true, quotaCharged: !reservation.unlimited })
        return
      }
      const controller = new AbortController()
      res.on('close', () => {
        if (!res.writableEnded) {
          controller.abort()
          logEvent('analysis.client_disconnected', { requestId, durationMs: Date.now() - startedAt, quotaAllowed: true, quotaCharged: !reservation.unlimited })
        }
      })
      logEvent('analysis.model_started', { requestId, model: env.DEEPSEEK_MODEL || DEFAULT_MODEL, quotaAllowed: true, quotaCharged: !reservation.unlimited })
      try {
        const plan = await analyze({ prompt: body.prompt.trim(), apiKey: env.DEEPSEEK_API_KEY, model: env.DEEPSEEK_MODEL || DEFAULT_MODEL, fetchImpl, signal: controller.signal })
        if (controller.signal.aborted) return
        logEvent('analysis.completed', { requestId, durationMs: Date.now() - startedAt, featureCount: plan.features?.length || 0 })
        return json(res, 200, { plan, remaining: reservation.remaining, requestId })
      } catch (e) {
        if (controller.signal.aborted) return
        logEvent('analysis.failed', { requestId, durationMs: Date.now() - startedAt, error: e.name || 'Error', errorCode: safeErrorCode(e) })
        return json(res, 502, { code: 'analysis_failed', message: e.message || '需求分析失败，请重试。', remaining: reservation.remaining, requestId })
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
        job.pausedAtStage = 'model_generation'
        job.controller.abort()
      }
      return json(res, 200, { state: job.state })
    }
    const statusPrefix = '/api/generate/status/'
    if (req.method === 'GET' && path.startsWith(statusPrefix)) {
      if (!key) return json(res, 401, { message: '缺少工作区凭证' })
      const requestKey = path.slice(statusPrefix.length)
      if (!REQUEST_KEY.test(requestKey)) return json(res, 400, { message: '无效的请求编号' })
      try {
        const status = await generationStatus(pool, key, requestKey)
        return status ? json(res, 200, status) : json(res, 404, { message: '未找到生成请求' })
      } catch { return json(res, 503, { message: '生成状态暂时不可用' }) }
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
    if (typeof body.previousCriteria !== 'undefined' && (!Array.isArray(body.previousCriteria) || body.previousCriteria.length > MAX_PROJECT_CRITERIA || body.previousCriteria.some(x => typeof x !== 'string' || x.length > 250))) return json(res, 400, { code: 'invalid_criteria', message: `previousCriteria must contain at most ${MAX_PROJECT_CRITERIA} short strings` })
    if (typeof body.confirmedFeatures !== 'undefined' && (!Array.isArray(body.confirmedFeatures) || body.confirmedFeatures.length > 8 || body.confirmedFeatures.some(item => typeof item?.title !== 'string' || typeof item?.description !== 'string'))) return json(res, 400, { code: 'invalid_features', message: 'confirmedFeatures must contain at most 8 feature objects' })
    if (typeof body.designPlan !== 'undefined' && (typeof body.designPlan !== 'object' || body.designPlan === null || JSON.stringify(body.designPlan).length > 12000)) return json(res, 400, { code: 'invalid_design', message: 'designPlan is invalid or too large' })
    if (!env.DEEPSEEK_API_KEY) return json(res, 503, { code: 'model_unconfigured', message: 'Generation service is not configured yet.' })
    if (body.model && body.model !== 'deepseek') return json(res,400,{message:'目前仅支持 DeepSeek'})
    const requestId = randomUUID()
    let claimToken, leaseTimer, requestController
    let requestLeaseLost = false, requestSaving = false
    // Recover saved responses before reserving another generation.
    if (body.requestKey !== undefined) {
      if (!key || typeof body.requestKey !== 'string' || !REQUEST_KEY.test(body.requestKey))
        return json(res, 400, { message: '无效的请求编号' })
      const ticket = key + '/' + body.requestKey
      if (pending.has(ticket)) return json(res, 409, { code: 'request_in_progress', message: '上一次请求仍在处理，请稍后重试。' })
      pending.add(ticket)
      const fingerprint = generationFingerprint(body)
      try {
        const saved = await pool.query("SELECT snapshot FROM app_turns WHERE owner_hash=$1 AND snapshot->>'requestKey'=$2", [key, body.requestKey])
        const version = saved.rows[0]?.snapshot
        if (version) {
          const matches = version.requestFingerprint
            ? version.requestFingerprint === fingerprint
            : version.prompt === body.prompt.trim() && version.parentId === body.parentId
          if (!matches)
            return json(res, 409, { message: '请求内容已更改，请重新发送。' })
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
          return res.end('event: done\ndata: ' + JSON.stringify({ version, html: version.html }) + '\n\n')
        }
        claimToken = randomUUID()
        const claim = await claimGenerationRequest(pool, key, body.requestKey, fingerprint, claimToken)
        if (!claim.claimed) {
          if (claim.reason === 'completed') {
            const recovered = await pool.query("SELECT snapshot FROM app_turns WHERE owner_hash=$1 AND snapshot->>'requestKey'=$2", [key, body.requestKey])
            const completed = recovered.rows[0]?.snapshot
            if (completed && completed.requestFingerprint === fingerprint) {
              res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
              return res.end('event: done\ndata: ' + JSON.stringify({ version: completed, html: completed.html }) + '\n\n')
            }
            logEvent('generation.idempotency_inconsistent', { requestId, reason: 'completed_snapshot_missing' })
            return json(res, 503, { code: 'idempotency_unavailable', message: '已完成请求的结果暂时无法读取，请刷新历史记录。', requestId })
          }
          const code = claim.reason === 'payload_mismatch' ? 'request_key_conflict' : 'request_in_progress'
          logEvent('generation.duplicate_request', { requestId, reason: claim.reason })
          return json(res, 409, { code, message: claim.reason === 'payload_mismatch' ? '请求编号已用于其他内容，请修改后重新发送。' : '相同请求仍在处理中，请稍后重试。', requestId })
        }
        logEvent('generation.request_claimed', { requestId })
        let renewalFailures = 0
        leaseTimer = setInterval(() => {
          if (requestSaving) return
          renewGenerationRequest(pool, key, body.requestKey, claimToken).then(renewed => {
            if (requestSaving) return
            if (!renewed) {
              requestLeaseLost = true
              logEvent('generation.request_lease_lost', { requestId })
              if (requestController && !requestController.signal.aborted) {
                if (!res.headersSent) json(res, 409, { code: 'request_lease_lost', message: '请求租约已失效，请重新发送。', requestId })
                else if (!res.writableEnded) res.write(`event: error\ndata: ${JSON.stringify({ code: 'request_lease_lost', message: '请求租约已失效，请重试。', retryable: true, requestId })}\n\n`)
              }
              requestController?.abort()
            } else renewalFailures = 0
          }).catch(error => {
            if (requestSaving) return
            renewalFailures++
            logEvent('generation.request_lease_renewal_failed', { requestId, errorCode: safeErrorCode(error) })
            if (renewalFailures >= 2) {
              requestLeaseLost = true
              if (requestController && !requestController.signal.aborted) {
                if (!res.headersSent) json(res, 503, { code: 'request_lease_unavailable', message: '暂时无法确认请求状态，请重试。', requestId })
                else if (!res.writableEnded) res.write(`event: error\ndata: ${JSON.stringify({ code: 'request_lease_unavailable', message: '暂时无法确认请求状态，请重试。', retryable: true, requestId })}\n\n`)
              }
              requestController?.abort()
            }
          })
        }, 25000)
        leaseTimer.unref()
        return await runGeneration()
      } catch {
        if (!res.headersSent) return json(res, 503, { message: '暂时无法查询生成记录，请重试。' })
        res.end()
      } finally {
        clearInterval(leaseTimer)
        if (claimToken) await failGenerationRequest(pool, key, body.requestKey, claimToken).catch(error => logEvent('generation.request_release_failed', { requestId, errorCode: safeErrorCode(error) }))
        pending.delete(ticket)
      }
    }
    return runGeneration()
    async function runGeneration() {
      const requestStartedAt = Date.now()
      if (requestLeaseLost) return json(res, 409, { code: 'request_lease_lost', message: '请求租约已失效，请重新发送。', requestId })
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
      let reservation
      try { reservation = await reserveModelAttempt({ req, env, pool }) }
      catch {
        logEvent('generation.rejected', { requestId, reason: 'quota_unavailable' })
        return json(res, 503, { code: 'quota_unavailable', message: 'Generation quota service is temporarily unavailable.', requestId })
      }
      if (!reservation.ok) {
        logEvent('generation.rejected', { requestId, reason: reservation.reason })
        return json(res, 429, { code: reservation.reason === 'global' ? 'quota_exhausted' : 'ip_rate_limited', message: reservation.reason === 'global' ? 'Demo generation limit has been reached.' : 'Please wait before trying again.', remaining: reservation.remaining, requestId })
      }

      if (requestLeaseLost) {
        logEvent('generation.cancelled_before_model', { requestId, reason: 'request_lease_lost_after_reservation', quotaAllowed: true, quotaCharged: !reservation.unlimited })
        return json(res, 409, { code: 'request_lease_lost', message: '请求状态无法确认，请重新发送。', requestId })
      }

      if (res.destroyed) {
        logEvent('generation.cancelled_before_model', { requestId, reason: 'client_disconnected_after_reservation', quotaAllowed: true, quotaCharged: !reservation.unlimited })
        return
      }
      const controller = new AbortController()
      requestController = controller
      if (requestLeaseLost) controller.abort()
      const job = { controller, state: 'running', attempt: 0, quotaCharged: !reservation.unlimited }
      const jobId = key && key + '/' + requestId
      if (jobId) jobs.set(jobId, job)
      res.on('close', () => {
        if (res.writableEnded || controller.signal.aborted) return
        const canRecover = Boolean(claimToken) && job.attempt > 0
        if (!canRecover && job.state !== 'saving') controller.abort()
        logEvent('generation.client_disconnected', { requestId, stage: job.state, attempt: job.attempt, durationMs: Date.now() - requestStartedAt, quotaAllowed: true, quotaCharged: job.quotaCharged, continuing: canRecover })
      })
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' })
      const send = (event, data) => { if (!res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(event === 'error' ? { ...data, requestId } : data)}\n\n`) }
      controller.signal.addEventListener('abort', () => {
        if (job.state === 'paused') {
          logEvent('generation.paused', { requestId, stage: job.pausedAtStage, attempt: job.attempt, quotaAllowed: true, quotaCharged: job.quotaCharged })
          send('paused', {})
        }
      }, { once: true })
      const heartbeat = setInterval(() => {
        if (!res.destroyed && !res.writableEnded) res.write(': keep-alive\n\n')
      }, 15000)
      const deadline = setTimeout(() => {
        logEvent('generation.timed_out', { requestId, stage: job.state, attempt: job.attempt })
        send('error', { code: 'generation_timeout', message: '生成任务超时，未保存新版本。' })
        controller.abort()
      }, GENERATION_TIMEOUT_MS)
      deadline.unref()
      send('status', { requestId, stage: '模板已锁定，架构方案已确认；正在生成 Vue + TypeScript 工程…' })
      logEvent('generation.started', { requestId, model: env.DEEPSEEK_MODEL || DEFAULT_MODEL, hasParent: Boolean(parent), featureCount: Array.isArray(body.confirmedFeatures) ? body.confirmedFeatures.length : 0, quotaAllowed: true, quotaCharged: job.quotaCharged })
      let failureStage = 'model_generation'
      try {
        const generationOptions = { prompt: body.prompt.trim(), thread, currentFiles: modelSourceFiles(parent?.files), currentHtml: parent?.files ? '' : (parent?.html || body.currentHtml || ''), previousCriteria: body.previousCriteria || [], confirmedFeatures: Array.isArray(body.confirmedFeatures) ? body.confirmedFeatures : [], designPlan: body.designPlan || null, apiKey: env.DEEPSEEK_API_KEY, model: env.DEEPSEEK_MODEL || DEFAULT_MODEL, fetchImpl, signal: controller.signal, onEvent: () => {} }
        const configuredRepairs = Number(env.MAX_VERIFY_REPAIRS ?? 2)
        const maxRepairs = Number.isInteger(configuredRepairs) && configuredRepairs >= 0 ? Math.min(2, configuredRepairs) : 2
        let result, verificationError
        for (let attempt = 0; attempt <= maxRepairs; attempt++) {
          failureStage = 'model_generation'
          let modelStartedAt
          if (attempt === 0) {
            if (controller.signal.aborted) return
            modelStartedAt = Date.now()
            job.attempt = attempt + 1
            logEvent('generation.model_started', { requestId, attempt: attempt + 1, repair: false, quotaAllowed: true, quotaCharged: job.quotaCharged })
            try { result = await generate(generationOptions) }
            catch (error) {
              if (error?.code !== 'INVALID_PROJECT_RESPONSE') throw error
              verificationError = error.message.slice(0, 400)
              logEvent('generation.model_response_invalid', { requestId, attempt: attempt + 1, errorCode: safeErrorCode(error), reason: error.validationReason })
              if (attempt === maxRepairs) {
                send('error', { code: 'invalid_model_response', message: 'DeepSeek 返回的项目格式不完整，未保存新版本。' })
                return
              }
              continue
            }
          } else {
            let repairReservation
            try { repairReservation = await reserveModelAttempt({ req, env, pool }) }
            catch {
              logEvent('generation.repair_skipped', { requestId, attempt: attempt + 1, reason: 'quota_unavailable' })
              send('error', { code: 'quota_unavailable', message: '自测发现问题，但额度服务暂不可用，未保存此版本。' }); return
            }
            if (!repairReservation.ok) {
              logEvent('generation.repair_skipped', { requestId, attempt: attempt + 1, reason: repairReservation.reason })
              const globalExhausted = repairReservation.reason === 'global'
              const limitMessage = globalExhausted ? '总调用额度已用完' : '当前网络已达每小时调用上限'
              send('error', { code: globalExhausted ? 'quota_exhausted' : 'ip_rate_limited', message: `自测发现问题，${limitMessage}，自动修复未执行（${verificationError}）。未保存此版本。` })
              return
            }
            if (controller.signal.aborted) return
            reservation = repairReservation
            job.state = 'running'
            job.attempt = attempt + 1
            job.quotaCharged = !repairReservation.unlimited
            send('status', { stage: `自测未通过，DeepSeek 正在根据错误修复（${attempt}/${maxRepairs}）…` })
            modelStartedAt = Date.now()
            logEvent('generation.model_started', { requestId, attempt: attempt + 1, repair: true, quotaAllowed: true, quotaCharged: job.quotaCharged })
            try {
              result = await generate({ ...generationOptions, ...(result ? { currentFiles: modelSourceFiles(result.files), currentHtml: '', previousCriteria: result.criteria } : {}), prompt: `${body.prompt.trim()}\n\n自动检查发现问题：${verificationError}。请修正错误并保留既有功能，输出完整可运行的新版本。` })
            } catch (error) {
              if (error?.code !== 'INVALID_PROJECT_RESPONSE') throw error
              verificationError = error.message.slice(0, 400)
              logEvent('generation.model_response_invalid', { requestId, attempt: attempt + 1, errorCode: safeErrorCode(error), reason: error.validationReason })
              if (attempt === maxRepairs) {
                send('error', { code: 'invalid_model_response', message: 'DeepSeek 修复后仍未返回完整项目，未保存新版本。' })
                return
              }
              continue
            }
          }
          logEvent('generation.model_completed', { requestId, attempt: attempt + 1, durationMs: Date.now() - modelStartedAt, sourceBytes: result.sourceBytes || 0, fileCount: Object.keys(result.files || {}).length })
          if (controller.signal.aborted) return
          let candidateError
          job.state = 'building'
          failureStage = 'project_build'
          send('status', { stage: attempt === 0 ? '正在安装受控模板并检查 TypeScript 与生产构建…' : '正在重新构建修复后的 Vue 工程…', saving: true })
          const buildStartedAt = Date.now()
          try {
            const built = await build({ files: result.files, appName: result.appName, signal: controller.signal })
            result = { ...result, ...built, html: built.previewHtml, previewHtml: built.previewHtml, build: { ms: built.buildMs, bytes: built.bundleBytes } }
            logEvent('generation.project_built', { requestId, attempt: attempt + 1, durationMs: Date.now() - buildStartedAt, bundleBytes: built.bundleBytes, fileCount: Object.keys(built.files || {}).length })
          } catch (e) {
            if (controller.signal.aborted) return
            if (!['PROJECT_CODE_ERROR', 'PROJECT_BUILD_ERROR'].includes(e?.code)) {
              logEvent('generation.build_unavailable', {
                requestId,
                durationMs: Date.now() - buildStartedAt,
                error: e?.name || 'Error',
                errorCode: safeErrorCode(e),
                tool: e?.tool,
                reason: e?.reason,
                exitCode: e?.exitCode,
                exitSignal: e?.exitSignal,
                systemCode: e?.systemCode,
                operation: e?.operation,
              })
              send('error', { code: 'build_unavailable', retryable: true, message: e?.reason === 'timeout' ? 'Vue 工程构建超时，未保存新版本。' : 'Vue 工程构建环境暂不可用，未保存新版本。' })
              return
            }
            candidateError = String(e.message || 'Vue 工程构建失败').slice(0, 1200)
            logEvent('generation.project_build_failed', { requestId, attempt: attempt + 1, durationMs: Date.now() - buildStartedAt, errorCode: safeErrorCode(e), detail: candidateError })
          }
          if (!candidateError) {
            job.state = 'checking'
            failureStage = 'browser_acceptance'
            send('status', { stage: attempt === 0 ? '工程构建通过，正在运行规则审查与浏览器交互验收…' : '修复后构建通过，正在重新执行浏览器验收…', saving: true })
            const verificationStartedAt = Date.now()
            logEvent('generation.verification_started', { requestId, attempt: attempt + 1 })
            try {
              result.verification = await verify({ ...result, html: result.previewHtml, previewHtml: result.previewHtml }, controller.signal)
              verificationError = undefined
              logEvent('generation.verification_passed', { requestId, attempt: attempt + 1, durationMs: Date.now() - verificationStartedAt, stepCount: result.verification.count })
              break
            } catch (e) {
              if (controller.signal.aborted) return
              if (!(e instanceof CheckError)) {
                logEvent('generation.verification_unavailable', { requestId, durationMs: Date.now() - verificationStartedAt, error: e?.name || 'Error', errorCode: safeErrorCode(e) })
                send('error', { code: 'verification_unavailable', retryable: true, message: '自动验收环境暂不可用，本次没有保存新版本，也没有继续调用模型修复。请稍后重试。' })
                return
              }
              candidateError = e.message
              logEvent('generation.verification_failed', {
                requestId, attempt: attempt + 1, durationMs: Date.now() - verificationStartedAt,
                step: e.cause?.step, action: e.cause?.action, reason: e.cause?.reason || 'application_check',
              })
            }
          }
          verificationError = candidateError
          if (attempt >= maxRepairs) {
            send('error', { code: 'verification_failed', message: `自动自测未通过（已尝试修复 ${maxRepairs} 次）：${verificationError}。未保存此版本，原版本仍可使用。` })
            return
          }
        }
        if (verificationError || !result?.verification) return
        job.state = 'saving'
        requestSaving = true
        clearTimeout(deadline)
        clearInterval(leaseTimer)
        failureStage = 'database_save'
        send('status', { stage: '模型已返回，正在保存版本…', saving: true })
        const saveStartedAt = Date.now()
        const version = key ? await saveTurn(pool, key, parent, body.prompt.trim(), result, body.sessionId, body.requestKey, body.designPlan ? { ...body.designPlan, confirmedFeatures: generationOptions.confirmedFeatures } : null, body.requestKey ? generationFingerprint(body) : null, body.requestKey ? claimToken : null) : undefined
        logEvent('generation.saved', { requestId, versionId: version?.id, durationMs: Date.now() - saveStartedAt, totalDurationMs: Date.now() - requestStartedAt })
        send('criteria', { items: result.criteria })
        send('done', { version, html: result.previewHtml, remaining: reservation.remaining })
      } catch (e) {
        if (!controller.signal.aborted) {
          logEvent('generation.failed', { requestId, stage: failureStage, durationMs: Date.now() - requestStartedAt, error: e?.name || 'Error', errorCode: safeErrorCode(e) })
          if (failureStage === 'model_generation') {
            send('error', { code: 'model_generation_failed', message: 'DeepSeek 生成中断，未保存新版本。' })
          } else if (failureStage === 'database_save') {
            send('error', { code: 'version_save_failed', message: '应用通过验收，但数据库保存失败。请稍后重试。' })
          } else {
            send('error', { code: 'generation_failed', message: '生成应用失败，请稍后重试。' })
          }
        }
      } finally {
        clearTimeout(deadline)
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
