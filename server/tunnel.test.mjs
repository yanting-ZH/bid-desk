import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createApi } from './api.mjs'
import { fileOrigin, configuredFileOrigin, controlPath, devController } from './file-origin.mjs'
import { extractOrigin, tunnelOrigin, fileGateway, forwardFiles } from './tunnel.mjs'

const host = '127.0.0.1'
const publicUrl = 'https://abc123.app.lhr.life'

async function listen(t, handle) {
  const server = createServer(handle)
  server.listen(0, host)
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  return server.address().port
}

function controller(t, options) {
  const data = mkdtempSync(join(tmpdir(), 'bid-files-'))
  const tunnel = devController({ data, host, enabled: true, ...options })
  t.after(() => {
    tunnel.close()
    rmdirSync(data)
  })
  return { tunnel, token: readFileSync(controlPath(data, options.port), 'utf8') }
}

test('extracts only tunnel hosts from SSH banners or ngrok JSON', () => {
  assert.equal(
    extractOrigin('Connect to https://abc123.lhr.life', 'localhost.run'),
    'https://abc123.lhr.life',
  )
  assert.equal(
    extractOrigin('https://admin.localhost.run/ then ' + publicUrl, 'localhost.run'),
    publicUrl,
  )
  assert.equal(
    extractOrigin('➜ https://demo.run.pinggy-free.link', 'pinggy'),
    'https://demo.run.pinggy-free.link',
  )
  assert.equal(
    extractOrigin('{"url":"https://demo.ngrok-free.app"}', 'ngrok'),
    'https://demo.ngrok-free.app',
  )
  for (const bad of [
    'http://demo.lhr.life',
    'https://foo.lhr.life.invalid',
    'https://admin.localhost.run',
    publicUrl + '/web',
    'https://user@demo.lhr.life',
    'https://demo.lhr.life:3443',
    null,
    {},
  ])
    assert.equal(tunnelOrigin(bad), undefined)
})

test('a fixed public origin takes precedence and a legacy temporary host is never reloaded', () => {
  assert.equal(
    configuredFileOrigin({
      ADP_PUBLIC_FILE_BASE_URL: ' https://files.example/ ',
      PUBLIC_BASE_URL: 'https://old.example',
    }),
    'https://files.example',
  )
  assert.equal(
    configuredFileOrigin({ PUBLIC_BASE_URL: 'https://legacy.example' }),
    'https://legacy.example',
  )
  assert.equal(configuredFileOrigin({ PUBLIC_BASE_URL: 'https://demo.run.pinggy-free.link' }), undefined)
  for (const bad of [
    'http://localhost',
    'https://localhost',
    'https://127.0.0.1',
    'https://192.168.1.9',
    'https://adp.cloud.tencent.com',
    'https://files.example/?x=1',
  ])
    assert.equal(fileOrigin(bad), undefined)
})

test('only the local script can register, renew and release a temporary origin', async (t) => {
  let api
  const port = await listen(t, (req, res) => api.handle(req, res))
  const { tunnel, token } = controller(t, { port })
  api = createApi({ databasePath: ':memory:', appKey: 'unit-test', baseUrl: '', devTunnel: tunnel })
  t.after(api.close)
  const local = 'http://' + host + ':' + port
  const status = async () => (await fetch(local + '/api/config')).json()
  const id = 'a'.repeat(32)
  const post = async (baseUrl, leaseId = id, headers = {}) =>
    (
      await fetch(local + '/api/dev/tunnel', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, ...headers },
        body: JSON.stringify({ baseUrl, leaseId }),
      })
    ).status
  assert.equal((await status()).nonTextFileSupported, false)
  assert.equal(await post(publicUrl, id, { Authorization: '' }), 403)
  assert.equal(await post(publicUrl, id, { Origin: local }), 403)
  assert.equal(await post('https://untrusted.example'), 400)
  assert.equal(await post(publicUrl), 200)
  assert.equal(await post(publicUrl), 200)
  assert.equal(await post(null, 'b'.repeat(32)), 409)
  assert.equal(await post('https://other.lhr.life'), 400)
  assert.equal(await tunnel.ensure(), publicUrl)
  assert.equal(process.env.ADP_PUBLIC_FILE_BASE_URL, publicUrl)
  const active = await status()
  assert.equal(active.nonTextFileSupported, true)
  assert.equal(active.fileMode, 'script')
  assert.ok(!JSON.stringify(active).includes(publicUrl))
  assert.equal(await post(null), 200)
  assert.equal((await status()).nonTextFileSupported, false)
  await assert.rejects(tunnel.ensure(), /dev:tunnel/)
})

test('a stopped script loses its lease even if it cannot unregister', async (t) => {
  let tunnel
  const port = await listen(t, (req, res) => tunnel.register(req, res))
  const dev = controller(t, { port, leaseMs: 60 })
  tunnel = dev.tunnel
  const registered = await fetch('http://' + host + ':' + port, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + dev.token },
    body: JSON.stringify({ baseUrl: publicUrl, leaseId: 'f'.repeat(32) }),
  })
  assert.equal(registered.status, 200)
  await delay(130)
  assert.equal(tunnel.current(), undefined)
})

test('automatic connections are shared and recreated only after disconnect', async (t) => {
  let attempt = 0,
    shutdown
  const { tunnel } = controller(t, {
    port: 3000,
    automatic: true,
    connect: async () => {
      attempt++
      shutdown = new AbortController()
      return { url: publicUrl, signal: shutdown.signal, close: () => shutdown.abort() }
    },
  })
  assert.equal(tunnel.mode(), 'none')
  assert.deepEqual(await Promise.all([tunnel.ensure(), tunnel.ensure()]), [publicUrl, publicUrl])
  assert.equal(attempt, 1)
  assert.equal(tunnel.mode(), 'automatic')
  shutdown.abort()
  assert.equal(tunnel.current(), undefined)
  await tunnel.ensure()
  assert.equal(attempt, 2)
})

test('production and non-loopback servers cannot enable dev registration', async (t) => {
  assert.equal(devController({ enabled: true, host: '0.0.0.0' }), undefined)
  const previous = process.env.NODE_ENV
  try {
    process.env.NODE_ENV = 'production'
    assert.equal(devController({ enabled: true, host }), undefined)
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = previous
  }
  const api = createApi({
    databasePath: ':memory:',
    appKey: 'unit-test',
    baseUrl: 'https://files.example',
  })
  t.after(api.close)
  const port = await listen(t, api.handle)
  const base = 'http://' + host + ':' + port
  assert.equal((await fetch(base + '/api/dev/tunnel', { method: 'POST' })).status, 404)
  const state = await (await fetch(base + '/api/config')).json()
  assert.equal(state.fileMode, 'configured')
  assert.equal(state.nonTextFileSupported, true)
  assert.equal(state.devTunnelEnabled, false)
})

test('gateway is closed until verified and only proxies file GET/HEAD, without cookies or credentials', async (t) => {
  const calls = []
  const upstream = await listen(t, (req, res) => {
    calls.push({
      url: req.url,
      method: req.method,
      auth: req.headers.authorization,
      cookie: req.headers.cookie,
    })
    res.writeHead(403, { 'Set-Cookie': 'secret', 'Content-Type': 'text/plain' }).end('denied')
  })
  const gateway = await fileGateway(forwardFiles(upstream))
  t.after(gateway.close)
  const origin = 'http://' + host + ':' + gateway.port
  const path = '/api/projects/' + randomUUID() + '/file?expires=1234567890&signature=' + '0'.repeat(64)
  assert.equal((await fetch(origin + path)).status, 403)
  await gateway.verify(origin)
  for (const blocked of [
    '/',
    '/api/config',
    '/api/projects',
    '/api/dev/tunnel',
    '/.env',
    path.replace('/file?', '/original?'),
  ])
    assert.equal((await fetch(origin + blocked)).status, 404)
  assert.equal((await fetch(origin + path, { method: 'POST' })).status, 404)
  for (const method of ['GET', 'HEAD']) {
    const reply = await fetch(origin + path, {
      method,
      headers: { Authorization: 'Bearer x', Cookie: 'test=secret' },
    })
    assert.equal(reply.status, 403)
    assert.equal(reply.headers.get('set-cookie'), null)
    assert.equal(await reply.text(), method === 'GET' ? 'denied' : '')
  }
  assert.deepEqual(
    calls,
    ['GET', 'HEAD'].map((method) => ({ method, url: path, auth: undefined, cookie: undefined })),
  )
})
