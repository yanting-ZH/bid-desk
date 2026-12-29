import { spawn, execFileSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { signFile, validSignature } from './file-signature.mjs'

const providers = {
  'localhost.run': /^[a-z0-9-]+\.(?:(?:app\.)?lhr\.(?:life|rocks)|localhost\.run)$/,
  pinggy: /^(?:[a-z0-9-]+\.)+pinggy(?:-free)?\.link$/,
  ngrok: /^[a-z0-9-]+\.(?:ngrok\.io|ngrok\.app|ngrok-free\.app|ngrok-free\.dev|ngrok\.dev)$/,
}

export function tunnelOrigin(value, provider) {
  if (typeof value !== 'string') return
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.href !== url.origin + '/' || url.port) return
  if (['admin.localhost.run', 'www.localhost.run', 'docs.localhost.run'].includes(url.hostname)) return
  if (provider && !Object.hasOwn(providers, provider)) return
  const patterns = provider ? [providers[provider]] : Object.values(providers)
  if (patterns.some((pattern) => pattern.test(url.hostname))) return url.origin
}

export function extractOrigin(line, provider) {
  const plain = line.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
  for (const value of plain.match(/https:\/\/[a-z0-9.-]+(?=[\s"',/]|$)/gi) ?? []) {
    const origin = tunnelOrigin(value, provider)
    if (origin) return origin
  }
}

// Never forward a browser Cookie, Authorization header, Host or arbitrary URL to the workbench.
export function forwardFiles(port) {
  return (req, res) => {
    const upstream = request(
      { hostname: '127.0.0.1', port, path: req.url, method: req.method, agent: false },
      (reply) => {
        const headers = {}
        for (const key of [
          'content-type',
          'content-disposition',
          'content-length',
          'cache-control',
          'x-content-type-options',
        ])
          if (reply.headers[key]) headers[key] = reply.headers[key]
        res.writeHead(reply.statusCode, headers)
        reply.on('error', () => res.destroy())
        reply.pipe(res)
      },
    )
    upstream.setTimeout(30000, () => upstream.destroy())
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502)
      res.end()
    })
    res.on('close', () => upstream.destroy())
    upstream.end()
  }
}

export async function fileGateway(handle) {
  const id = randomUUID(),
    secret = randomBytes(32)
  const proof = randomBytes(32).toString('hex')
  const expires = Math.floor(Date.now() / 1000) + 120
  const path = '/api/projects/' + id + '/file'
  const probe = path + '?expires=' + expires + '&signature=' + signFile(id, expires, secret)
  let verified = false
  const server = createServer((req, res) => {
    if (
      !['GET', 'HEAD'].includes(req.method) ||
      !/^\/api\/projects\/[0-9a-f-]{36}\/file\?[^#\s]+$/.test(req.url)
    ) {
      res.writeHead(404).end()
      return
    }
    if (
      !verified &&
      req.url.startsWith(path + '?') &&
      validSignature(id, new URL(req.url, 'http://local').searchParams, secret)
    ) {
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' })
      res.end(proof)
      return
    }
    if (!verified) return res.writeHead(403).end()
    handle(req, res)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    port: server.address().port,
    async verify(origin, signal = new AbortController().signal) {
      let reason = ''
      for (let i = 0; i < 3; i++) {
        signal.throwIfAborted()
        try {
          const response = await fetch(origin + probe, {
            redirect: 'error',
            signal: AbortSignal.any([signal, AbortSignal.timeout(7000)]),
          })
          if (response.status === 200 && (await response.text()) === proof) {
            verified = true
            return
          }
          reason = 'HTTP ' + response.status + ' ' + (response.headers.get('content-type') || '')
          await response.body?.cancel().catch(() => {})
        } catch (error) {
          signal.throwIfAborted()
          reason = error.cause?.code || error.name
        }
        if (i < 2) await delay(1000, undefined, { signal })
      }
      throw new Error('公网签名下载校验失败（' + reason + '）。')
    },
    close() {
      server.close()
      server.closeAllConnections()
    },
  }
}

function launch(provider, port, data) {
  // Keep the API key, storage credentials and SSH agent out of all tunnel processes.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/^(TENCENT_|S3_|AWS_|R2_|SSH_|ADP_|BID_|VITE_)/i.test(key),
    ),
  )
  const options = { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
  const target = '127.0.0.1:' + port
  if (provider === 'ngrok')
    return spawn('ngrok', ['http', 'http://' + target, '--log=stdout', '--log-format=json'], options)
  mkdirSync(data, { recursive: true, mode: 0o700 })
  const args = [
    '-T',
    '-F',
    'none',
    '-o',
    'BatchMode=yes',
    '-o',
    'IdentityAgent=none',
    '-o',
    'IdentitiesOnly=yes',
    '-o',
    'StrictHostKeyChecking=accept-new',
    '-o',
    'UserKnownHostsFile="' + join(data, 'tunnel-known-hosts').replaceAll('\\', '/') + '"',
    '-o',
    'ExitOnForwardFailure=yes',
    '-o',
    'ServerAliveInterval=20',
    '-o',
    'ServerAliveCountMax=3',
    '-o',
    'ConnectTimeout=12',
  ]
  if (provider === 'localhost.run') {
    args.push('-o', 'IdentityFile=none', '-R', '80:' + target, 'nokey@localhost.run')
  } else {
    const key = join(data, 'tunnel-ed25519')
    if (!existsSync(key))
      execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key, '-C', 'bid-desk'], {
        env,
        windowsHide: true,
        stdio: 'ignore',
      })
    args.push('-p', '443', '-i', key, '-R', '0:' + target, 'tunnel@free.pinggy.io')
  }
  return spawn('ssh', args, options)
}

async function connect(provider, handle, data, signal) {
  const gateway = await fileGateway(handle)
  const lifetime = new AbortController()
  let child
  function close() {
    if (lifetime.signal.aborted) return
    lifetime.abort()
    signal?.removeEventListener('abort', close)
    process.removeListener('exit', close)
    child?.kill()
    gateway.close()
  }
  try {
    signal?.throwIfAborted()
    process.once('exit', close)
    signal?.addEventListener('abort', close, { once: true })
    child = launch(provider, gateway.port, data)
    const url = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('等待 HTTPS 域名超时。')), 22000)
      const failed = () => {
        clearTimeout(timer)
        reject(new Error('隧道进程已退出。'))
        close()
      }
      child.once('error', failed)
      child.once('exit', failed)
      for (const input of [child.stdout, child.stderr]) {
        createInterface({ input }).on('line', (line) => {
          const origin = extractOrigin(line, provider)
          if (origin) {
            clearTimeout(timer)
            resolve(origin)
          }
        })
      }
    })
    await gateway.verify(url, lifetime.signal)
    lifetime.signal.throwIfAborted()
    return { url, provider, signal: lifetime.signal, close }
  } catch (error) {
    close()
    throw error
  }
}

export async function startTunnel({ handle, data, provider = 'auto', signal }) {
  const choices = provider === 'auto' ? ['localhost.run', 'pinggy'] : [provider]
  for (const choice of choices) {
    if (!Object.hasOwn(providers, choice)) throw new Error('未知的隧道服务。')
    signal?.throwIfAborted()
    try {
      return await connect(choice, handle, data, signal)
    } catch (error) {
      signal?.throwIfAborted()
      console.warn(choice + ' 未能建立可用的文件隧道。', error.message)
    }
  }
  throw new Error('未能通过公网 HTTPS 下载验证，请检查网络和隧道服务。')
}
