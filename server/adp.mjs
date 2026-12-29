import { randomUUID } from 'node:crypto'

// Only send the application key to an official ADP chat endpoint.
const channel = process.env.TENCENT_ADP_CHANNEL || 'standalone'
if (channel !== 'cloud' && channel !== 'standalone') {
  throw new Error('TENCENT_ADP_CHANNEL 只支持 cloud（腾讯云）或 standalone（独立站）。')
}
const endpoint =
  channel === 'cloud'
    ? 'https://wss.lke.cloud.tencent.com/adp/v2/chat'
    : 'https://adp.tencent.com/adp/v2/chat'
export const collectionPrompt = '我要生成投标技术方案,请告知本次需要提交哪些资料与文件。'
const formatError =
  'ADP 460101：文件格式不正确，请确认 FileType 使用 pdf、doc、docx 或 txt 扩展名，而非 MIME 类型。'
const uploadError =
  'AI 仍要求上传文件，请检查是否复用了收集资料时的会话 ID，以及签名下载链接是否公网可达。'

class AdpError extends Error {
  constructor(message, code = 'ADP_ERROR') {
    super(message)
    this.adpCode = String(code)
  }
}

function checkError(event, type) {
  const response = event.Response ?? event.response
  const error = event.Error ?? event.error ?? response?.Error ?? response?.error
  const code =
    error?.Code ??
    error?.code ??
    event.Code ??
    event.code ??
    event.ErrorCode ??
    response?.Code ??
    response?.code
  if (String(code) === '460101') throw new AdpError(formatError, 460101)
  if (
    error ||
    (code && code !== '0') ||
    ['error', 'response.error', 'response.failed'].includes(type) ||
    ['failed', 'fail', 'error'].includes(response?.Status ?? response?.status)
  ) {
    const suffix = /^\d+$/.test(String(code)) ? '（' + code + '）' : ''
    throw new AdpError(
      '腾讯 ADP 调用失败' + suffix + '，请检查应用配置或稍后重试。',
      suffix ? code : 'ADP_ERROR',
    )
  }
}

// ADP emits one JSON value per data line. UTF-8 characters and CRLF can span reads.
async function* readEvents(body) {
  let buffer = ''
  let eventName = ''
  for await (const chunk of body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk
    const lines = buffer.split('\n')
    buffer = lines.pop()
    for (const line of lines) {
      if (!line.trim()) eventName = ''
      if (line.startsWith('event:')) eventName = line.slice(6).trim()
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (data === '[DONE]') return
      if (data) yield { eventName, event: JSON.parse(data) }
    }
  }
  if (buffer.startsWith('data:')) {
    const data = buffer.slice(5).trim()
    if (data && data !== '[DONE]') yield { eventName, event: JSON.parse(data) }
  }
}

export async function parseAdpStream(body) {
  const parts = new Map()
  let collection
  let completeText = ''
  let conversationId
  function readContents(contents) {
    const texts = []
    for (const item of contents ?? []) {
      const type = item.Type ?? item.type
      if (type === 'text') texts.push(item.Text ?? item.text ?? '')
      if (type === 'file_collection')
        collection = item.FileCollection ?? item.fileCollection ?? item.file_collection ?? item
    }
    return texts.join('')
  }

  for await (const { eventName, event } of readEvents(body)) {
    const type = event.Type ?? event.type ?? event.event ?? eventName
    checkError(event, type)
    const response = event.Response ?? event.response ?? event
    conversationId =
      response.ConversationId ?? response.conversationId ?? response.conversation_id ?? conversationId
    const key =
      (event.MessageId ?? event.messageId ?? '') + ':' + (event.ContentIndex ?? event.contentIndex ?? 0)
    if (type === 'text.delta' || type === 'text.replace') {
      const delta = event.Delta ?? event.delta
      const text =
        event.Text?.Delta ??
        event.text?.delta ??
        event.Text ??
        event.text ??
        delta?.Text ??
        delta?.text ??
        delta
      if (typeof text === 'string') {
        parts.set(key, type === 'text.delta' ? (parts.get(key) ?? '') + text : text)
      }
      continue
    }
    if (type === 'content.added' || type === 'content.done') {
      const content = event.Content ?? event.content
      if (content) {
        const text = readContents([content])
        if (text) parts.set(key, text)
      }
    }
    if (type === 'message.done') {
      const message = event.Message ?? event.message
      if ((message?.Type ?? message?.type) === 'reply') {
        const contents = message.Contents ?? message.contents
        contents?.forEach((content, index) => {
          const text = readContents([content])
          if (text) parts.set((message.MessageId ?? event.MessageId ?? '') + ':' + index, text)
        })
      }
    }
    const direct = readContents(response.Contents ?? response.contents)
    if (direct) completeText = direct
    if (type === 'response.completed') {
      const replies = (response.Messages ?? response.messages ?? [])
        .filter((message) => (message.Type ?? message.type ?? 'reply') === 'reply')
        .map((message) => readContents(message.Contents ?? message.contents))
        .join('')
      if (replies) completeText = replies
      break
    }
  }
  return { text: completeText || [...parts.values()].join(''), collection, conversationId }
}

export async function chat({ appKey, visitorId, conversationId, contents, signal, fetchImpl = fetch }) {
  const result = await fetchImpl(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    redirect: 'error',
    signal,
    body: JSON.stringify({
      AppKey: appKey,
      RequestId: randomUUID(),
      VisitorId: visitorId,
      UserId: visitorId,
      ConversationId: conversationId,
      Incremental: true,
      Stream: 'enable',
      Contents: contents,
    }),
  })
  if (!result.ok || result.headers.get('content-type')?.includes('application/json')) {
    const error = await result.json().catch(() => ({}))
    checkError(error, 'error')
  }
  if (!result.body) throw new AdpError('腾讯 ADP 返回空响应，请重试。')
  return parseAdpStream(result.body)
}

export function collectionInfo(reply, requestedId) {
  const info = reply.collection
  if (!reply.text.trim() && !info) throw new AdpError('未收到 AI 的资料要求，请重试。')
  const types = info?.SupportedFileTypes ??
    info?.supportedFileTypes ??
    info?.supported_file_types ?? ['DOCUMENT']
  const count = Number(info?.MaxFileCount ?? info?.maxFileCount ?? info?.max_file_count ?? 1)
  if (
    !Array.isArray(types) ||
    !types.every((type) => typeof type === 'string') ||
    !Number.isInteger(count) ||
    count < 0
  ) {
    throw new AdpError('AI 返回的文件要求格式异常，请重新获取。')
  }
  return {
    conversationId: reply.conversationId || requestedId,
    message: reply.text,
    supportedFileTypes: types,
    maxFileCount: count,
  }
}

export function generationContents(project, url) {
  const file = {
    FileUrl: url,
    FileType: project.file_type,
    FileSize: String(project.file_size),
    FileName: project.file_name,
  }
  return [
    // The v2 Content schema also reads the same metadata under File.
    { Type: 'file', ...file, File: file },
    { Type: 'text', Text: project.requirements },
  ]
}

export function proposalText(reply) {
  const text = reply.text.trim()
  if (reply.collection || (text.length < 150 && /请.{0,10}上传.{0,30}(?:文件|文档|资料)/s.test(text))) {
    throw new AdpError(uploadError, 'FILE_REQUIRED')
  }
  if (!text) throw new AdpError('AI 未返回正文，请检查签名下载链接是否公网可达。')
  return reply.text
}

export function failureMessage(error, signal, generating) {
  if (
    signal.aborted ||
    error?.name === 'TimeoutError' ||
    ['UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(error?.cause?.code)
  ) {
    return generating
      ? '生成超时，AI 可能仍在下载文件，请检查签名链接是否公网可达后重试。'
      : '获取资料要求超时，请重试。'
  }
  if (error instanceof AdpError) return error.message
  return '与腾讯 ADP 的连接中断或响应异常，请稍后重试。'
}
