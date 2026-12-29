import { createServer } from 'node:http'
import { once } from 'node:events'
import { createReadStream, mkdirSync, readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { createApi } from './api.mjs'
import { devController } from './file-origin.mjs'
import { deployment, productionHeaders } from './deployment.mjs'

const { values } = parseArgs({
  options: {
    dev: { type: 'boolean' },
    tunnel: { type: 'boolean' },
    host: { type: 'string' },
    port: { type: 'string' },
    strictPort: { type: 'boolean' },
  },
})
const port = Number(values.port || process.env.PORT || 3000)
const host = values.tunnel ? '127.0.0.1' : values.host || process.env.HOST || '127.0.0.1'
const root = join(import.meta.dirname, '..')
const data = process.env.BID_DATA_DIR || join(root, '.data')
const { baseUrl, inviteHashes, enableTestTunnel, icp } = deployment(data)
if (icp && (values.dev || values.tunnel)) throw new Error('正式环境禁止开发服务器或临时隧道。')
const homepage = icp
  ? readFileSync(join(root, 'dist', 'index.html'), 'utf8').replace(
      '</body>',
      '<div class="site-filing"><a rel="noopener noreferrer" target="_blank" href="https://beian.miit.gov.cn/">' +
        icp +
        '</a></div></body>',
    )
  : undefined
mkdirSync(data, { recursive: true, mode: 0o700 })

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
}
function serveApp(req, res) {
  const pathname = req.url.split('?')[0]
  const name = pathname === '/' ? 'index.html' : pathname.slice(1)
  if (name !== 'index.html' && !/^assets\/[\w.-]+\.(?:js|css|mjs)$/.test(name)) {
    res.writeHead(404).end()
    return
  }
  if (name === 'index.html' && homepage) {
    res.writeHead(200, { 'Content-Type': types['.html'], 'Cache-Control': 'no-cache' })
    res.end(homepage)
    return
  }
  const stream = createReadStream(join(root, 'dist', name))
  stream.on('error', () => {
    if (res.headersSent) res.destroy()
    else res.writeHead(404).end('Build the frontend with npm run build.')
  })
  res.setHeader('Content-Type', types[extname(name)])
  stream.pipe(res)
}

let vite
let api
const server = createServer((req, res) => {
  if (icp) productionHeaders(res)
  if (!api) return res.writeHead(503).end()
  if (req.url.startsWith('/api/')) return api.handle(req, res)
  if (vite) return vite.middlewares(req, res)
  serveApp(req, res)
})
// Bind before opening SQLite or changing a running instance's tunnel URL.
server.listen(port, host)
await once(server, 'listening')
const devTunnel = devController({
  data,
  port: server.address().port,
  host,
  enabled: enableTestTunnel && !baseUrl && (values.dev || values.tunnel),
  automatic: !!values.tunnel,
  handle: (req, res) => api.handle(req, res),
})
const service = createApi({
  databasePath: join(data, 'projects.sqlite'),
  inviteHashes,
  baseUrl,
  devTunnel,
})
try {
  await service.ready
  api = service
} catch (error) {
  devTunnel?.close()
  await service.close()
  server.close()
  throw error
}
if (values.dev) {
  vite = await (
    await import('vite')
  ).createServer({
    server: {
      middlewareMode: true,
      hmr: { server },
      fs: {
        deny: [
          '.env',
          '.env.*',
          '*.{crt,pem}',
          '**/.git/**',
          '**/.data/**',
          '**/tunnel-control-*.key',
          '**/tunnel-ed25519*',
          '**/server/**',
          '**/*.sqlite*',
        ],
      },
    },
  })
}
server.on('close', () => {
  devTunnel?.close()
  api.close()
})
console.log('AI投标方案生成工作台 http://' + host + ':' + server.address().port)
