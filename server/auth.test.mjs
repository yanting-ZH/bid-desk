import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomUUID, createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApi } from './api.mjs'

const codes = [randomUUID(), randomUUID()]
const inviteHashes = codes.map((code) => createHash('sha256').update(code).digest('hex')).join(',')

async function fixture(t, databasePath = ':memory:') {
  let calls = 0
  const api = createApi({
    databasePath,
    inviteHashes,
    appKey: 'test',
    baseUrl: 'https://files.example',
    fetchImpl: async () => {
      calls++
      throw Error('No demo may call ADP')
    },
  })
  const server = createServer(api.handle)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.close()
    server.closeAllConnections()
    await api.close()
    assert.equal(calls, 0)
  })
  return (path, method = 'GET', cookie = '', body, headers = {}) =>
    fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
      method,
      headers: { cookie, 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })
}

test('guests see only the six original examples and cannot start ADP or write', async (t) => {
  const req = await fixture(t)
  const legacy = 'bid_session=' + '1'.repeat(64)
  assert.deepEqual(await (await req('auth/session', 'GET', legacy)).json(), { user: null })
  const list = await (await req('projects', 'GET', legacy)).json()
  assert.equal(list.length, 6)
  assert.deepEqual(
    list.map((x) => x.status),
    ['running', 'draft', 'success', 'success', 'failed', 'draft'],
  )
  assert.equal(list[0].name, '智慧园区综合建设项目')
  assert.equal((await (await req('projects/' + list[4].id)).json()).failure, 'AI生成超时')
  assert.equal((await (await req('projects?status=success')).json()).length, 2)
  const project = 'projects/' + list[2].id
  assert.match((await (await req(project)).json()).resultText, /滨河生态/)
  const word = await req(project + '/document')
  assert.equal(word.status, 200)
  assert.ok((await word.arrayBuffer()).byteLength > 1000)
  for (const [path, method] of [
    ['projects', 'POST'],
    [project, 'DELETE'],
    [project, 'PATCH'],
    ['adp/collect', 'POST'],
    [project + '/generate', 'POST'],
    ['projects/' + randomUUID() + '/generate', 'POST'],
  ]) {
    const res = await req(path, method, legacy, {})
    assert.equal(res.status, 401)
    assert.equal((await res.json()).error, '请先登录')
  }
})

test('registration fails closed and concurrent submissions cannot redeem a code twice', async (t) => {
  const req = await fixture(t)
  const signup = (inviteCode) =>
    req('auth/register', 'POST', '', { username: randomUUID(), password: randomUUID(), inviteCode })
  for (const code of [undefined, '', randomUUID()]) assert.equal((await signup(code)).status, 403)
  const replies = await Promise.all([signup(codes[0]), signup(codes[0])])
  assert.deepEqual(replies.map((reply) => reply.status).sort(), [201, 403])
  for (const path of ['config', 'auth/session', 'projects', 'health']) {
    const data = await (await req(path)).text()
    assert.ok(!data.includes(codes[0]) && !data.includes(inviteHashes.split(',')[0]))
  }
})

test('account identity survives a new session, logout revokes prior tokens and other accounts see nothing', async (t) => {
  const req = await fixture(t)
  const credentials = { username: '用户A', password: randomUUID(), inviteCode: codes[0] }
  const auth = (action, data = credentials, cookie = '') => req('auth/' + action, 'POST', cookie, data)
  assert.equal((await auth('register', { ...credentials, password: 'short' })).status, 400)
  assert.equal(
    (await req('auth/register', 'POST', '', credentials, { Origin: 'https://other.example' })).status,
    403,
  )
  const registered = await auth('register')
  assert.equal(registered.status, 201)
  const raw = registered.headers.get('set-cookie')
  assert.match(raw, /HttpOnly/)
  assert.match(raw, /SameSite=Lax/)
  const first = raw.split(';')[0]
  const { user } = await registered.json()
  assert.deepEqual(Object.keys(user).sort(), ['id', 'username'])
  assert.equal(
    (await auth('register', { ...credentials, username: ' 用户a ', inviteCode: codes[1] })).status,
    409,
  )
  assert.equal((await auth('login', { ...credentials, password: randomUUID() })).status, 401)
  assert.deepEqual(await (await req('projects', 'GET', first)).json(), [])
  assert.equal((await req('projects/XM-2026-003', 'GET', first)).status, 404)
  const draft = { name: '账号 A 的项目', bidder: '采购单位' }
  const { id } = await (await req('projects', 'POST', first, draft)).json()
  assert.ok(id)
  assert.equal((await auth('logout', {}, first)).status, 200)
  assert.equal((await req('projects/' + id, 'GET', first)).status, 401)
  const other = await auth('register', { ...credentials, username: '用户B', inviteCode: codes[1] })
  const second = other.headers.get('set-cookie').split(';')[0]
  assert.deepEqual(await (await req('projects', 'GET', second)).json(), [])
  assert.equal((await req('projects/' + id, 'GET', second)).status, 404)
  assert.equal(
    (await req('projects', 'POST', second, draft, { 'X-Workbench-User': user.id })).status,
    401,
  )
  const login = await auth('login', credentials, second)
  assert.equal(login.status, 200)
  const third = login.headers.get('set-cookie').split(';')[0]
  assert.notEqual(first, third)
  assert.deepEqual(await (await req('auth/session', 'GET', second)).json(), { user: null })
  assert.deepEqual(await (await req('auth/session', 'GET', third)).json(), { user })
  assert.deepEqual(
    (await (await req('projects', 'GET', third)).json()).map((p) => p.id),
    [id],
  )
})

test('accounts and private projects survive restart without adopting anonymous records', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'bid-account-'))
  const path = join(directory, 'auth.sqlite')
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const credentials = { username: '归属验证', password: randomUUID(), inviteCode: codes[0] }
  const oldToken = 'a'.repeat(64)
  const originalId = randomUUID()
  let cookie, projectId
  await t.test('register, create a project and close the service', async (child) => {
    const req = await fixture(child, path)
    const response = await req('auth/register', 'POST', 'bid_session=' + oldToken, credentials)
    cookie = response.headers.get('set-cookie').split(';')[0]
    const created = await req('projects', 'POST', cookie, { name: '自建项目', bidder: '测试单位' })
    projectId = (await created.json()).id
    assert.ok(projectId)
  })
  const db = new DatabaseSync(path)
  try {
    const digest = (value) => createHash('sha256').update(value).digest('hex')
    const token = cookie.split('=')[1]
    assert.equal(db.prepare('SELECT token_hash FROM sessions').get().token_hash, digest(token))
    const stored = db.prepare('SELECT password_hash FROM users').get().password_hash
    assert.match(stored, /^[0-9a-f]{32}:[0-9a-f]{128}$/)
    assert.ok(!stored.includes(credentials.password))
    db.prepare(
      "INSERT INTO projects(id, owner_user_id, name, bidder, status) VALUES(?,?,?,?,'draft')",
    ).run(originalId, digest(oldToken), '旧项目', '原单位')
    db.prepare('UPDATE sessions SET expires_at=0').run()
  } finally {
    db.close()
  }
  await t.test(
    'expired session is rejected and signing in restores only the account project',
    async (child) => {
      const req = await fixture(child, path)
      assert.equal(
        (await req('auth/register', 'POST', '', { ...credentials, username: '再次注册' })).status,
        403,
      )
      assert.equal((await req('projects/' + projectId, 'GET', cookie)).status, 401)
      const login = await req('auth/login', 'POST', 'bid_session=' + oldToken, credentials)
      assert.equal(login.status, 200)
      const renewed = login.headers.get('set-cookie').split(';')[0]
      const list = await (await req('projects', 'GET', renewed)).json()
      assert.deepEqual(
        list.map((p) => p.id),
        [projectId],
      )
      assert.equal((await req('projects/' + originalId, 'GET', renewed)).status, 404)
      assert.equal((await req('projects/' + originalId, 'GET', 'bid_session=' + oldToken)).status, 401)
    },
  )
})
