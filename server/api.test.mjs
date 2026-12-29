import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { Readable } from 'node:stream'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { strFromU8, unzipSync } from 'fflate'
import { setTimeout as delay } from 'node:timers/promises'
import { createApi } from './api.mjs'
import { parseAdpStream } from './adp.mjs'
import { signFile, validSignature } from './projects.mjs'

const message = '请上传一份招标文件。'
const requirements =
  '请按招标文件逐项编写技术方案，材料不足时注明待人工补充。请依次说明项目理解、总体设计、实施计划与风险控制。'
const sample = '采购需求：系统集成与培训。'

function events(...items) {
  return (
    items.map((item) => 'data: ' + JSON.stringify(item) + '\r\n\r\n').join('') + 'data: [DONE]\r\n\r\n'
  )
}

async function listen(t, handler) {
  const server = createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  return 'http://127.0.0.1:' + server.address().port
}

function storageFixture() {
  const objects = new Map()
  const current = {
    id: 'test-bucket',
    async put(key, data) {
      if (objects.has(key)) return false
      objects.set(key, Buffer.from(data))
      return true
    },
    async get(key) {
      return Readable.from([objects.get(key)])
    },
    async delete(key) {
      objects.delete(key)
    },
  }
  return { objects, current, forRecord: () => current, close: async () => {} }
}

async function register(origin, inviteCode) {
  const response = await fetch(origin + '/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: randomUUID(), password: randomUUID(), inviteCode }),
  })
  assert.equal(response.status, 201)
  return response.headers.get('set-cookie').split(';')[0]
}

async function fixture(
  t,
  generate,
  timeoutMs = 3000,
  baseUrl = 'https://files.example',
  databasePath = ':memory:',
) {
  const calls = []
  const key = randomUUID()
  const mock = await listen(t, async (req, res) => {
    let body = ''
    req.setEncoding('utf8')
    for await (const part of req) body += part
    const input = JSON.parse(body)
    calls.push(input)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    if (input.Contents[0].Type === 'text') {
      res.end(
        events({
          Type: 'response.completed',
          Response: {
            ConversationId: input.ConversationId,
            Messages: [
              {
                Type: 'reply',
                Contents: [
                  { Type: 'text', Text: message },
                  {
                    Type: 'file_collection',
                    FileCollection: { SupportedFileTypes: ['DOCUMENT'], MaxFileCount: 1 },
                  },
                ],
              },
            ],
          },
        }),
      )
    } else generate(res, input)
  })
  const stores = storageFixture()
  const codes = [randomUUID(), randomUUID()]
  const api = createApi({
    databasePath,
    inviteHashes: codes.map((code) => createHash('sha256').update(code).digest('hex')).join(','),
    stores,
    appKey: key,
    ...(typeof baseUrl === 'function' ? { getBaseUrl: baseUrl } : { baseUrl }),
    timeoutMs,
    fetchImpl: (url, options) => {
      const host =
        process.env.TENCENT_ADP_CHANNEL === 'cloud' ? 'wss.lke.cloud.tencent.com' : 'adp.tencent.com'
      assert.equal(url, 'https://' + host + '/adp/v2/chat')
      return fetch(mock, options)
    },
  })
  t.after(api.close)
  const origin = await listen(t, api.handle)
  const cookie = await register(origin, codes[0])
  const collect = await fetch(origin + '/api/adp/collect', { method: 'POST', headers: { cookie } })
  const info = await collect.json()
  assert.equal(collect.status, 200)
  assert.deepEqual(info, {
    conversationId: calls[0].ConversationId,
    message,
    supportedFileTypes: ['DOCUMENT'],
    maxFileCount: 1,
  })
  assert.equal(calls[0].AppKey, key)
  assert.equal(calls[0].Contents[0].Text, '我要生成投标技术方案,请告知本次需要提交哪些资料与文件。')
  const url = origin + '/api/projects/' + randomUUID()
  function upload(name = '招标文件.TXT', content = sample) {
    const data = new FormData()
    data.set('file', new File([content], name))
    data.set('name', '测试项目')
    data.set('bidder', '采购单位')
    data.set('conversationId', info.conversationId)
    data.set('requirements', requirements)
    return data
  }
  const post = (body) => fetch(url + '/generate', { method: 'POST', headers: { cookie }, body })
  const status = async () => (await fetch(url, { headers: { cookie } })).json()
  async function finish() {
    for (let i = 0; i < 150; i++) {
      const result = await status()
      if (result.status !== 'running') return result
      await delay(20)
    }
    assert.fail('background job did not finish')
  }
  return {
    url,
    origin,
    post,
    status,
    finish,
    upload,
    calls,
    cookie,
    stores,
    otherUser: () => register(origin, codes[1]),
  }
}

test('a workflow preview URL cannot provide signed file downloads', async (t) => {
  const app = await fixture(
    t,
    () => assert.fail('unexpected file request'),
    3000,
    'https://adp.cloud.tencent.com/webim_exp/#/chat/workflow/example',
  )
  const response = await app.post(app.upload())
  assert.equal(response.status, 503)
  assert.match((await response.json()).error, /ADP_PUBLIC_FILE_BASE_URL/)
  assert.equal(app.calls.length, 1)
})

test('UTF-8 across packets, direct contents, replacement and final snapshot', async () => {
  const payload =
    ': ping\r\nevent: text.delta\r\ndata: {"Text":"你"}\r\n\r\n' +
    events(
      { Type: 'text.delta', Text: '好' },
      { Type: 'text.replace', Text: '正式' },
      { type: 'text.delta', delta: '答复' },
      {
        type: 'response.contents',
        response: { contents: [{ type: 'file_collection', file_collection: { max_file_count: 1 } }] },
      },
    )
  const stream = new ReadableStream({
    start(c) {
      for (const byte of Buffer.from(payload)) c.enqueue(Uint8Array.of(byte))
      c.close()
    },
  })
  const parsed = await parseAdpStream(stream)
  assert.equal(parsed.text, '正式答复')
  assert.equal(parsed.collection.max_file_count, 1)
  const snapshot = await parseAdpStream(
    new Response(
      events(
        { Type: 'text.delta', Text: '资料' },
        { type: 'response.contents', response: { contents: [{ type: 'text', text: '资料要求' }] } },
      ),
    ).body,
  )
  assert.equal(snapshot.text, '资料要求')
})

test('only valid project signatures work for ten minutes', () => {
  const key = randomBytes(32)
  const now = Math.floor(Date.now() / 1000)
  const params = (expires) => new URLSearchParams({ expires, signature: signFile('abc', expires, key) })
  assert.ok(validSignature('abc', params(now + 600), key))
  assert.ok(!validSignature('abc', params(now - 1), key))
  assert.ok(!validSignature('abc', params(now + 700), key))
  assert.ok(!validSignature('def', params(now + 300), key))
})

test('202 precedes final stream, same identity, signed download, persistence and deletion', async (t) => {
  let stream
  const app = await fixture(t, (res) => {
    stream = res
    res.write('data: {"Type":"text.delta","Text":"第一章"}\n\n')
  })
  assert.equal((await app.post(app.upload('文件.exe'))).status, 415)
  const invalid = app.upload()
  invalid.set('requirements', '短要求')
  assert.equal((await app.post(invalid)).status, 400)
  const stranger = await fetch(app.url + '/generate', {
    method: 'POST',
    headers: { cookie: await app.otherUser() },
    body: app.upload(),
  })
  assert.equal(stranger.status, 403)
  assert.equal((await app.post(app.upload())).status, 202)
  assert.equal((await app.post(app.upload())).status, 202)
  assert.equal((await app.status()).status, 'running')
  const documentUrl = app.url + '/document'
  const options = { headers: { cookie: app.cookie } }
  const unfinished = await fetch(documentUrl, options)
  assert.equal(unfinished.status, 409)
  assert.deepEqual(await unfinished.json(), { error: '生成未完成，无法导出' })
  assert.equal((await fetch(app.url)).status, 401)
  for (let n = 0; !stream && n < 50; n++) await delay(10)
  assert.equal(app.calls.length, 2)
  const [first, second] = app.calls
  assert.equal(second.VisitorId, first.VisitorId)
  assert.equal(second.ConversationId, first.ConversationId)
  assert.equal(second.Contents[1].Text, requirements)
  const file = second.Contents[0]
  assert.equal(file.FileName, '招标文件.TXT')
  assert.equal(file.FileType, 'txt')
  assert.equal(file.FileSize, String(Buffer.byteLength(sample)))
  const link = new URL(file.FileUrl)
  assert.equal(link.origin, 'https://files.example')
  assert.ok(Math.abs(Number(link.searchParams.get('expires')) - Date.now() / 1000 - 600) < 4)
  const download = app.origin + link.pathname + link.search
  assert.equal((await fetch(download + '1')).status, 403)
  assert.equal((await fetch(download, { method: 'HEAD' })).status, 200)
  assert.equal(await (await fetch(download)).text(), sample)
  stream.end(events({ Type: 'text.delta', Text: ' 项目概述' }))
  const status = await app.finish()
  assert.equal(status.status, 'success')
  assert.equal(status.resultText, '第一章 项目概述')
  assert.ok(Number.isInteger(status.startedAt))
  assert.ok(status.completedAt >= status.startedAt)
  assert.equal((await fetch(documentUrl)).status, 401)
  const document = await fetch(documentUrl, options)
  assert.equal(document.status, 200)
  assert.match(document.headers.get('content-type'), /wordprocessingml.document/)
  assert.match(document.headers.get('content-disposition'), /\.docx/)
  const bytes = new Uint8Array(await document.arrayBuffer())
  const { toMarkdown } = await import('@mdgate/docx')
  assert.match(await toMarkdown(bytes), /第一章 项目概述/)
  assert.equal((await app.post()).status, 200)
  assert.equal(app.calls.length, 2)
  assert.equal((await fetch(app.url, { method: 'DELETE', headers: { cookie: app.cookie } })).status, 200)
  assert.equal((await fetch(download)).status, 403)
})

test('460101 and upload-only replies fail; retry reuses the stored input', async (t) => {
  let count = 0
  const app = await fixture(t, (res) => {
    count++
    if (count === 1) res.end(events({ Type: 'error', Error: { Code: 460101 } }))
    if (count === 2) res.end(events({ Type: 'text.delta', Text: '请上传文件。' }))
    if (count === 3) res.end(events({ Type: 'text.delta', Text: '技术方案' }))
  })
  await app.post(app.upload())
  assert.match((await app.finish()).failure, /460101/)
  assert.equal((await app.post()).status, 202)
  assert.match((await app.finish()).failure, /会话 ID/)
  await app.post()
  assert.equal((await app.finish()).resultText, '技术方案')
  assert.equal(new Set(app.calls.map((call) => call.ConversationId)).size, 1)
})

test('deadline covers a stalled stream and discards unfinished text', async (t) => {
  const app = await fixture(t, (res) => res.write('data: {"Type":"text.delta","Text":"半篇"}\n\n'), 250)
  await app.post(app.upload())
  const result = await app.finish()
  assert.equal(result.status, 'failed')
  assert.equal(result.resultText, null)
  assert.match(result.failure, /超时.*公网/)
})

test('a failed tunnel leaves the local API available and the next submission can reconnect', async (t) => {
  let attempts = 0
  const app = await fixture(
    t,
    (res) => res.end(events({ Type: 'text.delta', Text: '重新连接后生成的技术方案' })),
    3000,
    async () => {
      if (++attempts === 1) throw new Error('Tunnel disconnected')
      return 'https://reconnected.example'
    },
  )
  assert.equal(attempts, 0)
  assert.equal((await app.post(app.upload('bad.exe'))).status, 415)
  assert.equal(attempts, 0)
  assert.equal((await app.post(app.upload())).status, 202)
  const offline = await app.finish()
  assert.equal(offline.status, 'failed')
  assert.match(offline.failure, /文件链接无法访问/)
  assert.equal((await fetch(app.origin + '/api/projects')).status, 200)
  assert.equal((await app.post()).status, 202)
  assert.equal((await app.finish()).status, 'success')
  assert.equal(new URL(app.calls[1].Contents[0].FileUrl).origin, 'https://reconnected.example')
})

test('Word export streams the stored project, native headings, table and separate review page', async (t) => {
  const markdown = [
    '# 第一章',
    '## 实施计划',
    '### 进度安排',
    '需要**人工复核**。',
    '| 节点 | 交付物 |\n| --- | --- |\n| 验收 | 报告 |',
  ].join('\n\n')
  const app = await fixture(t, (res) => res.end(events({ Type: 'text.delta', Text: markdown })))
  const data = app.upload('采购清单.docx')
  data.set('name', '测试/甲:乙?*|<>"\\(二)\'期')
  data.set('bidder', '青禾采购中心')
  data.set('owner', '林晨')
  data.set('deadline', '2027-01-15T17:00')
  assert.equal((await app.post(data)).status, 202)
  assert.equal((await app.finish()).status, 'success')
  const response = await fetch(app.url + '/document', { headers: { cookie: app.cookie } })
  assert.equal(response.status, 200)
  assert.equal(
    response.headers.get('content-type'),
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  )
  const disposition = response.headers.get('content-disposition')
  assert.match(disposition, /^attachment; filename\*=UTF-8''[^'()*]+$/)
  assert.equal(decodeURIComponent(disposition.split("''")[1]), "测试甲乙(二)'期-投标技术方案.docx")
  assert.equal(response.headers.get('transfer-encoding'), 'chunked')
  const archive = unzipSync(new Uint8Array(await response.arrayBuffer()))
  assert.ok(archive['[Content_Types].xml'])
  const xml = strFromU8(archive['word/document.xml'])
  const pages = xml.split('<w:br w:type="page"/>')
  assert.equal(pages.length, 3)
  const [cover, body, warning] = pages
  for (const field of [
    '招标单位',
    '青禾采购中心',
    '负责人',
    '林晨',
    '截标时间',
    '2027-01-15',
    '上传文件',
    '采购清单.docx',
    '生成时间',
  ])
    assert.ok(cover.includes(field))
  assert.match(cover, /\d{4}-\d{2}-\d{2} \d{2}:\d{2}/)
  assert.ok(!cover.includes('T17:00'))
  assert.equal(cover.match(/<w:tr>/g).length, 5)
  assert.match(cover, /<w:jc w:val="center"/)
  const paragraphs = body.match(/<w:p>.*?<\/w:p>/gs)
  for (const [i, size] of [40, 36, 32].entries()) {
    const heading = paragraphs.find((p) => p.includes('w:val="Heading' + (i + 1) + '"'))
    assert.ok(heading.includes('<w:sz w:val="' + size + '"/>'))
    assert.ok(heading.includes('<w:b/>'))
  }
  const paragraph = paragraphs.find((p) => p.includes('人工复核'))
  assert.match(paragraph, /w:line="360" w:lineRule="auto"/)
  assert.match(paragraph, /<w:sz w:val="24"/)
  assert.match(paragraph, /<w:b\/>.*人工复核/)
  assert.match(body, /<w:tblBorders>.*验收.*报告/s)
  assert.match(warning, /w:color="C63737"/)
  assert.match(
    warning,
    /重要提示.*待人工补充.*6\. 调整格式和排版符合招标要求.*禁止直接提交未经审核的AI生成内容。/s,
  )
})

test('Word export rejects missing content separately from unfinished or failed projects', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'bid-test-'))
  const path = join(folder, 'test.sqlite')
  const app = await fixture(
    t,
    (res) => res.end(events({ Type: 'text.delta', Text: '技术方案' })),
    3000,
    undefined,
    path,
  )
  await app.post(app.upload())
  await app.finish()
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const sqlite = new DatabaseSync(path)
  try {
    for (const [status, body] of [
      ['success', '  \n'],
      ['success', null],
      ['draft', null],
      ['failed', 'partial'],
    ]) {
      sqlite.prepare('UPDATE projects SET status=?,result_text=?').run(status, body)
      const response = await fetch(app.url + '/document', { headers: { cookie: app.cookie } })
      assert.equal(response.status, 409)
      assert.deepEqual(await response.json(), {
        error: status === 'success' ? '没有可导出的内容' : '生成未完成，无法导出',
      })
    }
  } finally {
    sqlite.close()
  }
})

test('owner isolation covers listing, updates, draft attachment, generation, originals and deletion', async (t) => {
  const app = await fixture(t, (res) => res.end(events({ Type: 'text.delta', Text: '测试技术方案' })))
  const root = app.origin + '/api/projects'
  const alice = app.cookie
  const bob = await app.otherUser()
  const first = await fetch(root, { headers: { cookie: bob } })
  assert.deepEqual(await first.json(), [])
  const request = (cookie, url, method = 'GET', data) =>
    fetch(url, {
      method,
      headers: { cookie, ...(data ? { 'content-type': 'application/json' } : {}) },
      body: data && JSON.stringify(data),
    })
  const draft = {
    name: '项目甲',
    bidder: '单位甲',
    deadline: '2028-02-29',
    notes: '第一行\n第二行',
    owner: '林晨',
  }
  assert.equal((await request(alice, root, 'POST', { ...draft, owner_user_id: bob })).status, 400)
  assert.equal((await request(alice, root, 'POST', { ...draft, deadline: '2027-02-29' })).status, 400)
  const added = await request(alice, root, 'POST', draft)
  assert.equal(added.status, 201)
  const p = await added.json()
  assert.equal(p.status, 'draft')
  assert.equal(p.notes, draft.notes)
  assert.match(p.id, /^[0-9a-f-]{36}$/)
  const url = root + '/' + p.id
  assert.equal((await request(bob, url, 'PATCH', { owner: '跨用户写入' })).status, 404)
  assert.equal((await request(bob, url, 'DELETE')).status, 404)
  assert.equal((await request(alice, url, 'PATCH', { status: 'success' })).status, 400)
  assert.equal((await (await request(alice, url, 'PATCH', { notes: '修改后' })).json()).notes, '修改后')
  assert.equal((await request(alice, root + '?status=nope')).status, 400)
  const another = await (await request(alice, root, 'POST', { ...draft, name: '项目乙' })).json()
  assert.deepEqual(
    (await (await request(alice, root + '?status=draft')).json()).map((x) => x.id),
    [another.id, p.id],
  )
  const body = app.upload('招标文件.PDF')
  body.delete('name')
  body.delete('bidder')
  assert.equal(
    (await fetch(url + '/generate', { method: 'POST', body, headers: { cookie: alice } })).status,
    202,
  )
  const key = 'projects/' + p.id + '/tender-file.pdf'
  assert.deepEqual([...app.stores.objects.keys()], [key])
  assert.equal(app.stores.objects.get(key).toString(), sample)
  for (let i = 0; i < 30 && app.calls.length < 2; i++) await delay(20)
  const result = await (await request(alice, url)).json()
  assert.equal(result.name, draft.name)
  assert.equal(result.fileType, 'pdf')
  assert.equal(result.fileSize, Buffer.byteLength(sample))
  assert.equal(result.notes, '修改后')
  assert.equal(result.adpConversationId, app.calls[0].ConversationId)
  assert.equal(result.status, 'success')
  assert.ok(result.lastRunAt <= result.completedAt)
  assert.ok(!JSON.stringify(result).includes('file_secret'))
  const filtered = await (await request(alice, root + '?status=success')).json()
  assert.deepEqual(
    filtered.map((x) => x.id),
    [p.id],
  )
  assert.equal(filtered[0].resultText, undefined)
  assert.deepEqual(await (await request(bob, root + '?owner_user_id=' + alice)).json(), [])
  for (const suffix of ['', '/document', '/original'])
    assert.equal((await request(bob, url + suffix)).status, 404)
  assert.equal((await request(bob, url + '/generate', 'POST')).status, 404)
  assert.equal(
    (await fetch(url + '/generate', { method: 'POST', headers: { cookie: bob }, body: app.upload() }))
      .status,
    404,
  )
  assert.equal((await request(bob, url, 'DELETE')).status, 404)
  assert.equal(await (await request(alice, url + '/original')).text(), sample)
  const signed = new URL(app.calls[1].Contents[0].FileUrl)
  assert.equal((await fetch(root + '/' + another.id + '/file' + signed.search)).status, 403)
  assert.equal((await request(alice, url, 'DELETE')).status, 200)
  assert.equal(app.stores.objects.size, 0)
  assert.equal((await fetch(url + '/file' + signed.search)).status, 403)
})

test('ready uploads remain private, cannot change owners or reuse a conversation, and failed writes roll back', async (t) => {
  const app = await fixture(t, (res) => res.end(events({ Type: 'error', Error: { Code: 460101 } })))
  const root = app.origin + '/api/projects'
  const headers = { cookie: app.cookie }
  const upload = () => fetch(root, { method: 'POST', headers, body: app.upload() })
  const put = app.stores.current.put
  app.stores.current.put = async () => {
    throw new Error('OFFLINE')
  }
  assert.equal((await upload()).status, 503)
  assert.deepEqual(await (await fetch(root, { headers })).json(), [])
  app.stores.current.put = put
  const response = await upload()
  assert.equal(response.status, 201)
  const record = await response.json()
  assert.equal(record.status, 'ready')
  assert.equal(record.lastRunAt, null)
  assert.equal((await upload()).status, 409)
  assert.equal(app.stores.objects.size, 1)
  const url = root + '/' + record.id
  assert.equal((await fetch(url + '/generate', { method: 'POST', headers })).status, 202)
  let result
  for (let i = 0; i < 30; i++) {
    result = await (await fetch(url, { headers })).json()
    if (result.status === 'failed') break
    await delay(20)
  }
  assert.equal(result.errorCode, '460101')
  assert.match(result.errorMessage, /文件格式/)
  assert.equal((await fetch(url + '/document', { headers })).status, 409)
})
