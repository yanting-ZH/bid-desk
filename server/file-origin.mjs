import { randomBytes, timingSafeEqual } from 'node:crypto'
import { writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { linkLifetime } from './file-signature.mjs'
import { tunnelOrigin, startTunnel } from './tunnel.mjs'

export function fileOrigin(value) {
  if (typeof value !== 'string') return
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.href !== url.origin + '/') return
  const host = url.hostname.replace(/\.$/, '')
  if (
    !host.includes('.') ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    ['adp.cloud.tencent.com', 'wss.lke.cloud.tencent.com', 'adp.tencent.com'].includes(host) ||
    /^(?:0|10|127|169\.254|192\.168|172\.(?:1[6-9]|2\d|3[01]))\./.test(host)
  )
    return
  return url.origin
}

export function configuredFileOrigin(env = process.env) {
  // Older builds wrote temporary Pinggy hosts to PUBLIC_BASE_URL. Never revive an expired one.
  if (env.ADP_PUBLIC_FILE_BASE_URL?.trim()) return fileOrigin(env.ADP_PUBLIC_FILE_BASE_URL.trim())
  const legacy = env.PUBLIC_BASE_URL?.trim()
  return tunnelOrigin(legacy, 'pinggy') ? undefined : fileOrigin(legacy)
}

export function controlPath(data, port) {
  return join(data, 'tunnel-control-' + port + '.key')
}

export function devController({
  data,
  port,
  host,
  enabled,
  automatic,
  handle,
  connect = startTunnel,
  leaseMs = 45000,
}) {
  if (!enabled || process.env.NODE_ENV === 'production' || host !== '127.0.0.1') return
  const key = randomBytes(32).toString('hex')
  const file = controlPath(data, port)
  writeFileSync(file, key, { mode: 0o600 })
  let managed, opening, lease, timer, idle
  const original = process.env.ADP_PUBLIC_FILE_BASE_URL
  const shutdown = new AbortController()
  function publish() {
    const current = lease?.url || managed?.url || original
    if (current) process.env.ADP_PUBLIC_FILE_BASE_URL = current
    else delete process.env.ADP_PUBLIC_FILE_BASE_URL
  }
  function release() {
    clearTimeout(timer)
    lease = undefined
    publish()
  }
  function current() {
    return lease?.url || managed?.url
  }
  function reuse() {
    // The last link issued by an automatic tunnel must stay reachable for its full lifetime.
    clearTimeout(idle)
    idle = setTimeout(() => managed?.close(), (linkLifetime + 5) * 1000)
    idle.unref()
    return managed.url
  }
  async function ensure() {
    if (lease) return lease.url
    if (managed) return reuse()
    if (!automatic) throw new Error('请运行 npm run dev:tunnel')
    if (!opening) {
      opening = connect({ data, handle, signal: shutdown.signal })
        .then((connection) => {
          connection.signal.throwIfAborted()
          managed = connection
          publish()
          connection.signal.addEventListener(
            'abort',
            () => {
              if (managed === connection) {
                clearTimeout(idle)
                managed = undefined
              }
              publish()
            },
            { once: true },
          )
          return reuse()
        })
        .finally(() => {
          opening = undefined
        })
    }
    return opening
  }
  async function register(req, res) {
    const reply = (status, error) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      res.end(JSON.stringify(error ? { error } : { ok: true }))
    }
    const token = Buffer.from(req.headers.authorization || '')
    const expected = Buffer.from('Bearer ' + key)
    if (
      req.method !== 'POST' ||
      req.socket.remoteAddress !== '127.0.0.1' ||
      !['127.0.0.1:' + port, 'localhost:' + port].includes(req.headers.host) ||
      req.headers.origin ||
      req.headers['sec-fetch-site'] ||
      token.length !== expected.length ||
      !timingSafeEqual(token, expected)
    )
      return reply(403, '仅限本机隧道脚本。')
    let payload = ''
    for await (const part of req.iterator({ destroyOnReturn: false })) {
      if (payload.length + part.length > 1024) return reply(413, '请求过大。')
      payload += part.toString()
    }
    let message
    try {
      message = JSON.parse(payload)
    } catch {
      return reply(400, 'JSON 无效。')
    }
    const { leaseId, baseUrl } = message ?? {}
    if (typeof leaseId !== 'string' || !/^[a-f0-9]{32}$/.test(leaseId))
      return reply(400, '缺少隧道标识。')
    if (lease && lease.id !== leaseId) return reply(409, '已有隧道运行中。')
    if (baseUrl === null) {
      release()
      return reply(200)
    }
    const url = tunnelOrigin(baseUrl)
    if (!url || (lease && lease.url !== url)) return reply(400, '无效的临时 HTTPS 域名。')
    if (managed || opening) return reply(409, '已存在按需启动的下载隧道。')
    lease = { url, id: leaseId }
    clearTimeout(timer)
    timer = setTimeout(release, leaseMs)
    timer.unref()
    publish()
    reply(200)
  }
  function close() {
    if (shutdown.signal.aborted) return
    shutdown.abort()
    managed?.close()
    release()
    rmSync(file, { force: true })
    process.removeListener('exit', close)
  }
  process.once('exit', close)
  return {
    register,
    ensure,
    current,
    automatic,
    close,
    mode: () => (lease ? 'script' : managed ? 'automatic' : 'none'),
  }
}
