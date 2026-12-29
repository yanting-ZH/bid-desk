import { randomUUID } from 'node:crypto'
import { demoProjects, demoDetail } from './demo.mjs'
import { chat, collectionInfo, collectionPrompt, failureMessage } from './adp.mjs'
import { openProjects } from './projects.mjs'
import { pipeline } from 'node:stream/promises'
import { statuses, uuid } from './schema.mjs'
import { configuredFileOrigin, fileOrigin } from './file-origin.mjs'

const maxFileSize = 20 * 1024 * 1024
const mimeTypes = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
}

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(data))
}

async function sendDocument(res, details, markdown) {
  const { toWordStream, documentFilename } = await import('../shared/document.mjs')
  const filename = encodeURIComponent(documentFilename(details.name)).replace(
    /['()*]/g,
    (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase(),
  )
  const stream = toWordStream(details, markdown)
  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  )
  res.setHeader('Content-Disposition', "attachment; filename*=UTF-8''" + filename)
  stream.on('error', () => {
    if (res.destroyed) return
    if (res.headersSent) return res.destroy()
    res.removeHeader('Content-Disposition')
    send(res, 500, { error: 'Word 文档生成失败，请稍后重试。' })
  })
  stream.pipe(res)
  return
}

function extension(name) {
  return name.match(/\.(pdf|docx?|txt)$/i)?.[1].toLowerCase()
}

class InputError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

async function readSubmission(req, previous) {
  const type = req.headers['content-type'] ?? ''
  if (!/^multipart\/form-data;/i.test(type))
    throw new InputError(415, '请使用 multipart/form-data 上传招标文件。')
  const limit = maxFileSize + 256 * 1024
  const tooLarge = new InputError(413, '文件大小不能超过 20 MB。')
  if (Number(req.headers['content-length']) > limit) throw tooLarge
  const chunks = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > limit) throw tooLarge
    chunks.push(chunk)
  }
  let data
  try {
    data = await new Response(Buffer.concat(chunks), { headers: { 'Content-Type': type } }).formData()
  } catch {
    throw new InputError(400, '无法解析上传数据，请重新选择文件。')
  }
  const file = data.get('file')
  const requirements = data.get('requirements') ?? previous?.requirements
  const conversationId = data.get('conversationId')
  if (typeof conversationId !== 'string' || !conversationId)
    throw new InputError(400, '缺少第一阶段会话 ID。')
  if (typeof requirements !== 'string' || Array.from(requirements.replace(/\s/g, '')).length < 50)
    throw new InputError(400, '生成要求至少 50 个字。')
  if (!(file instanceof File) || !file.size || data.getAll('file').length !== 1)
    throw new InputError(400, '请上传一份非空招标文件。')
  if (file.size > maxFileSize) throw tooLarge
  if (!extension(file.name)) throw new InputError(415, '仅支持 PDF、DOC、DOCX 和 TXT 文件。')
  for (const key of data.keys())
    if (![...editable, 'file', 'conversationId'].includes(key))
      throw new InputError(400, '含有不可修改的字段。')
  return {
    file,
    conversationId,
    fields: metadata({ ...Object.fromEntries(data), requirements }, { previous }),
    bytes: new Uint8Array(await file.arrayBuffer()),
  }
}

const editable = ['name', 'bidder', 'owner', 'deadline', 'notes', 'requirements']

function metadata(data, { partial = false, previous } = {}) {
  const fields = {}
  for (const key of editable) {
    if (!(key in data)) continue
    if (typeof data[key] !== 'string' && data[key] !== null)
      throw new InputError(400, '项目字段格式无效。')
    let value = (data[key] ?? '').replace(/\r\n/g, '\n').trim()
    if (key === 'deadline' && value) {
      const date = value.slice(0, 10)
      if (
        !/^\d{4}-\d{2}-\d{2}(?:T\d\d:\d\d)?$/.test(value) ||
        !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0, 10) !== date
      )
        throw new InputError(400, '截标日期须为有效的 YYYY-MM-DD 日期。')
      value = date
    }
    if (['name', 'bidder', 'owner'].includes(key) && value.length > 200)
      throw new InputError(400, '项目基本信息过长。')
    fields[key] = ['notes', 'deadline'].includes(key) && !value ? null : value
  }
  if (!partial) {
    for (const key of ['name', 'bidder']) fields[key] ??= previous?.[key]
  }
  if (fields.name === '' || fields.bidder === '' || (!partial && (!fields.name || !fields.bidder)))
    throw new InputError(400, '项目名称和招标单位不能为空。')
  return fields
}

async function readFields(req, partial = false) {
  if (!req.headers['content-type']?.startsWith('application/json'))
    throw new InputError(415, '请发送 JSON 项目信息。')
  const chunks = []
  let size = 0
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    size += part.length
    if (size > 256 * 1024) throw new InputError(413, '项目资料过长。')
    chunks.push(part)
  }
  let source
  try {
    source = JSON.parse(Buffer.concat(chunks).toString())
  } catch {
    throw new InputError(400, 'JSON 无效。')
  }
  if (
    !source ||
    typeof source !== 'object' ||
    !Object.keys(source).length ||
    Object.keys(source).some((key) => !editable.includes(key))
  )
    throw new InputError(400, '含有不可修改的字段。')
  return metadata(source, { partial })
}

function summary(row) {
  return {
    id: row.id,
    name: row.name,
    bidder: row.bidder,
    deadline: row.deadline || '',
    owner: row.owner,
    status: row.status,
    fileName: row.file_name || '',
    fileSize: row.file_size,
    fileType: row.file_type,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    lastRunAt: row.last_run_at,
    startedAt: row.last_run_at,
    completedAt: row.completed_at,
  }
}

function detail(row) {
  return {
    ...summary(row),
    notes: row.notes,
    requirements: row.requirements,
    resultText: row.result_text,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    failure: row.error_message,
    adpConversationId: row.adp_conversation_id,
  }
}

async function download(req, res, projects, file) {
  if (!file?.file_type) return send(res, 404, { error: '文件不存在。' })
  let stream
  try {
    stream = await projects.readFile(file)
  } catch {
    return send(res, 503, { error: '原文件暂时无法读取，请稍后重试。' })
  }
  res.writeHead(200, {
    'Content-Type': mimeTypes[file.file_type],
    'Content-Length': file.file_size,
    'Content-Disposition':
      "attachment; filename*=UTF-8''" +
      encodeURIComponent(file.file_name).replace(
        /['()*]/g,
        (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase(),
      ),
  })
  if (req.method === 'HEAD') {
    stream.destroy()
    res.end()
    return
  }
  await pipeline(stream, res)
}

export function createApi({
  databasePath,
  inviteHashes = process.env.BID_INVITE_HASHES,
  stores,
  appKey = process.env.TENCENT_ADP_APP_KEY?.trim(),
  baseUrl = configuredFileOrigin(),
  devTunnel,
  getBaseUrl,
  timeoutMs = Number(process.env.ADP_TIMEOUT_MS || 300000),
  fetchImpl = fetch,
}) {
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2147483647)
    throw new Error('ADP_TIMEOUT_MS 必须为有效的正整数毫秒数。')
  const fixedOrigin = fileOrigin(baseUrl)
  const resolveOrigin = getBaseUrl ?? (!fixedOrigin ? devTunnel?.ensure : undefined)
  const projects = openProjects({
    databasePath,
    inviteHashes,
    appKey,
    timeoutMs,
    fetchImpl,
    getBaseUrl: resolveOrigin,
    stores,
  })

  async function collect(res, visitorId) {
    const conversationId = randomUUID()
    const signal = AbortSignal.timeout(timeoutMs)
    let info
    try {
      const response = await chat({
        appKey,
        visitorId,
        conversationId,
        signal,
        fetchImpl,
        contents: [{ Type: 'text', Text: collectionPrompt }],
      })
      info = collectionInfo(response, conversationId)
    } catch (error) {
      return send(res, signal.aborted ? 504 : 502, { error: failureMessage(error, signal, false) })
    }
    projects.remember(visitorId, info)
    send(res, 200, info)
  }

  async function handle(req, res) {
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    await projects.ready
    const { pathname, searchParams } = new URL(req.url, 'http://localhost')
    if (pathname === '/api/health' && req.method === 'GET') return send(res, 200, { ok: true })
    if (pathname === '/api/config' && req.method === 'GET') {
      return send(res, 200, {
        nonTextFileSupported: !!(appKey && (fixedOrigin || devTunnel?.current())),
        adpConfigured: !!appKey,
        devTunnelEnabled: !!devTunnel && !fixedOrigin,
        fileMode: fixedOrigin ? 'configured' : (devTunnel?.mode() ?? 'none'),
      })
    }
    if (pathname === '/api/dev/tunnel') {
      if (!devTunnel || fixedOrigin) return send(res, 404, { error: '接口不存在。' })
      return devTunnel.register(req, res)
    }
    const match = pathname.match(
      /^\/api\/projects\/([0-9a-f-]{36})(?:\/(generate|file|original|document))?$/,
    )
    const id = match?.[1],
      action = match?.[2]
    if (action === 'file' && ['GET', 'HEAD'].includes(req.method)) {
      const file = projects.signedFile(id, searchParams)
      if (!file) return send(res, 403, { error: '签名无效或下载链接已过期。' })
      return download(req, res, projects, file)
    }
    if (
      req.headers['sec-fetch-site'] === 'cross-site' ||
      (req.method !== 'GET' &&
        req.headers.origin &&
        URL.parse(req.headers.origin)?.host !== req.headers.host)
    )
      return send(res, 403, { error: '请从工作台发起请求。' })
    const accounts = projects.accounts
    if (pathname.startsWith('/api/auth/')) return accounts.handle(req, res, pathname, send)
    const visitorId = accounts.current(req)?.id
    const notFound = () => send(res, 404, { error: '项目不存在。' })
    const loginRequired = () => {
      req.resume()
      return send(res, 401, { error: '请先登录' })
    }
    // A tab left open across account changes must never operate as the new account.
    const expected = req.headers['x-workbench-user']
    if (expected && expected !== (visitorId ?? 'guest')) return loginRequired()
    if (pathname === '/api/projects' && req.method === 'GET') {
      const status = searchParams.get('status')
      if (status !== null && (!statuses.includes(status) || searchParams.getAll('status').length !== 1))
        return send(res, 400, { error: '筛选状态无效。' })
      const rows = visitorId
        ? projects.list(visitorId, status).map(summary)
        : demoProjects.filter((project) => !status || project.status === status)
      return send(res, 200, rows)
    }
    if (!visitorId) {
      const demo = pathname.match(/^\/api\/projects\/(XM-2026-00[1-6])(?:\/(document))?$/)
      if (req.method === 'GET' && demo) {
        const row = demoDetail(demo[1])
        if (!row) return notFound()
        if (!demo[2]) return send(res, 200, row)
        if (!row.resultText) return send(res, 409, { error: '生成未完成，无法导出' })
        return sendDocument(res, row, row.resultText)
      }
      return loginRequired()
    }
    const noKey = () => send(res, 503, { error: '服务端尚未配置腾讯 ADP 应用密钥。' })
    const isUpload = req.headers['content-type']?.startsWith('multipart/form-data;')
    if (pathname === '/api/adp/collect' && req.method === 'POST')
      return appKey ? collect(res, visitorId) : noKey()

    async function upload(projectId, existing) {
      const submission = await readSubmission(req, existing)
      const info = projects.collection(submission.conversationId, visitorId)
      if (!info) throw new InputError(403, '会话无效或已过期，请重新获取资料要求。')
      const allowed = info.supportedFileTypes.map((t) => t.toUpperCase())
      if (
        info.maxFileCount < 1 ||
        !allowed.some((t) =>
          ['DOCUMENT', 'FILE', 'ALL', extension(submission.file.name).toUpperCase()].includes(t),
        )
      )
        throw new InputError(400, '该文件不符合 AI 返回的收集要求。')
      try {
        if (!(await projects.attach(projectId, visitorId, submission, existing)))
          throw new InputError(409, '项目或会话已被使用。')
      } catch (error) {
        if (error instanceof InputError) throw error
        if (error.errstr === 'constraint failed') throw new InputError(409, '项目或会话已被使用。')
        throw new InputError(503, '文件保存失败，请检查对象存储后重试。')
      }
    }
    if (pathname === '/api/projects') {
      if (req.method === 'POST') {
        const projectId = randomUUID()
        if (isUpload) await upload(projectId)
        else if (!projects.draft(projectId, visitorId, await readFields(req)))
          return send(res, 409, { error: '项目已存在。' })
        return send(res, 201, detail(projects.find(projectId, visitorId)))
      }
      return send(res, 405, { error: '请求方法不支持。' })
    }
    if (!id || !uuid.test(id)) return notFound()
    const project = projects.find(id, visitorId)
    if (action === 'generate' && req.method === 'POST') {
      // Keep the original single-request upload/generate route for existing clients.
      if (!project && (!isUpload || projects.reserved(id))) {
        req.resume()
        return notFound()
      }
      if (!appKey) return noKey()
      if (!fixedOrigin && !getBaseUrl && !devTunnel?.current() && !devTunnel?.automatic)
        return send(res, 503, {
          error:
            '尚未连接境内文件服务，请先配置 ADP_PUBLIC_FILE_BASE_URL。真实招标文件请勿经临时隧道传输。',
        })
      if (!project || project.status === 'draft') {
        if (!isUpload) return send(res, 409, { error: '请先上传招标文件。' })
        await upload(id, project)
      } else req.resume()
      if (
        !project ||
        ['draft', 'ready'].includes(project.status) ||
        (project.status === 'failed' && !isUpload)
      ) {
        if (projects.start(id, visitorId, fixedOrigin)) return send(res, 202, { id, status: 'running' })
      }
      const current = projects.find(id, visitorId)
      if (!current) return notFound()
      return send(res, current.status === 'running' ? 202 : 200, { id, status: current.status })
    }
    if (!project) return notFound()
    if (action === 'original' && ['GET', 'HEAD'].includes(req.method))
      return download(req, res, projects, project)
    if (action === 'document' && req.method === 'GET') {
      if (project.status !== 'success') return send(res, 409, { error: '生成未完成，无法导出' })
      const markdown = project.result_text
      if (!markdown?.trim()) return send(res, 409, { error: '没有可导出的内容' })
      const details = summary(project)
      return sendDocument(res, details, markdown)
    }
    if (action) return notFound()
    if (req.method === 'GET') return send(res, 200, detail(project))
    if (req.method === 'PATCH') {
      const fields = await readFields(req, true)
      if (
        'requirements' in fields &&
        (project.status === 'success' ||
          (project.status !== 'draft' && Array.from(fields.requirements.replace(/\s/g, '')).length < 50))
      )
        return send(res, 400, { error: '生成要求无效或项目已完成。' })
      if (!projects.update(id, visitorId, fields)) return send(res, 409, { error: '项目正在处理中。' })
      return send(res, 200, detail(projects.find(id, visitorId)))
    }
    if (req.method === 'DELETE') {
      if (!(await projects.remove(id, visitorId))) return send(res, 409, { error: '项目正在处理中。' })
      return send(res, 200, { id })
    }
    send(res, 405, { error: '请求方法不支持。' })
  }
  return {
    ready: projects.ready,
    close: projects.close,
    handle(req, res) {
      handle(req, res).catch((error) => {
        req.resume()
        if (res.headersSent || res.destroyed) return
        if (error instanceof InputError) return send(res, error.status, { error: error.message })
        send(res, 500, { error: '项目服务异常，请稍后重试。' })
      })
    },
  }
}
