import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { controlPath } from '../server/file-origin.mjs'
import { forwardFiles, startTunnel } from '../server/tunnel.mjs'

const port = Number(process.env.PORT || 3000)
const local = 'http://127.0.0.1:' + port
const data = resolve(process.env.BID_DATA_DIR || '.data')
const stop = new AbortController()
for (const event of ['SIGINT', 'SIGTERM']) process.once(event, () => stop.abort())

async function config() {
  const response = await fetch(local + '/api/config', {
    redirect: 'error',
    signal: AbortSignal.timeout(3000),
  })
  if (response.status === 503) return
  const info = await response.json().catch(() => null)
  if (
    !response.ok ||
    typeof info?.nonTextFileSupported !== 'boolean' ||
    typeof info.fileMode !== 'string'
  )
    throw new Error('端口 ' + port + ' 上的服务不支持隧道注册，请先重启新版工作台。')
  return info
}

function startDev() {
  console.log('正在启动本地工作台…')
  mkdirSync(data, { recursive: true, mode: 0o700 })
  const log = openSync(join(data, 'dev.log'), 'a', 0o600)
  const args = process.env.npm_execpath
    ? [process.env.npm_execpath, 'run', 'dev', '--']
    : ['--env-file-if-exists=.env', 'server/index.mjs', '--dev']
  // Keep the local workbench available after the operator closes the public tunnel.
  const child = spawn(process.execPath, [...args, '--host', '127.0.0.1', '--port', String(port)], {
    detached: true,
    windowsHide: true,
    stdio: ['ignore', log, log],
  })
  closeSync(log)
  child.unref()
  return child
}

async function ensureServer() {
  let child
  for (let i = 0; i < 100; i++) {
    stop.signal.throwIfAborted()
    try {
      const info = await config()
      if (info) return info
    } catch (error) {
      if (error.cause?.code !== 'ECONNREFUSED') throw error
      if (i === 0) child = startDev()
    }
    if (child?.exitCode != null) break
    await delay(300, undefined, { signal: stop.signal })
  }
  throw new Error('工作台启动失败，请检查端口和 ' + join(data, 'dev.log') + '。')
}

function registration() {
  const key = readFileSync(controlPath(data, port), 'utf8').trim()
  const leaseId = randomBytes(16).toString('hex')
  return async (baseUrl) => {
    const response = await fetch(local + '/api/dev/tunnel', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseUrl, leaseId }),
    })
    const result = await response.json()
    if (!response.ok || !result.ok) throw new Error(result.error || '工作台未接受隧道地址。')
  }
}

function ready() {
  console.log('上传功能已就绪，可以从 http://localhost:' + port + ' 继续操作')
  console.log('查看已有项目请沿用原浏览器地址，例如 ' + local + '/')
}

async function main() {
  const {
    values: { provider, check },
  } = parseArgs({
    options: {
      provider: { type: 'string', default: 'auto' },
      check: { type: 'boolean', default: false },
    },
  })
  if (process.env.NODE_ENV === 'production') throw new Error('生产环境请设置 ADP_PUBLIC_FILE_BASE_URL。')
  if (process.env.BID_ALLOW_TEST_TUNNEL !== '1')
    throw new Error('为保证资料留在中国大陆，临时隧道默认关闭。仅在完全虚构的测试环境使用。')
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 无效。')
  const info = await ensureServer()
  if (!info.adpConfigured) throw new Error('请在服务端配置 TENCENT_ADP_APP_KEY 并重启工作台。')
  if (info.nonTextFileSupported) {
    console.log(
      info.fileMode === 'configured' ? '已配置固定 HTTPS 域名。' : '工作台已有活动隧道，请保留原连接。',
    )
    ready()
    return
  }
  if (!info.devTunnelEnabled) throw new Error('当前服务未启用开发隧道，请用 npm run dev 启动本机服务。')
  const register = registration()
  console.log('正在建立文件下载隧道并校验公网 HTTPS…')
  const tunnel = await startTunnel({ data, handle: forwardFiles(port), provider, signal: stop.signal })
  let registered = false
  try {
    await register(tunnel.url)
    registered = true
    const active = await config()
    tunnel.signal.throwIfAborted()
    if (!active?.nonTextFileSupported || active.fileMode !== 'script')
      throw new Error('工作台未启用文件下载。')
    console.log('ADP_PUBLIC_FILE_BASE_URL=' + tunnel.url)
    console.log('GET /api/config 已确认 nonTextFileSupported: true')
    ready()
    if (check) return
    console.log('生成期间请保持此窗口运行。使用完毕后按 Ctrl+C 关闭隧道。')
    while (!tunnel.signal.aborted) {
      await delay(12000, undefined, { signal: tunnel.signal })
      await register(tunnel.url)
    }
    throw new Error('隧道已断开。')
  } catch (error) {
    if (tunnel.signal.aborted && !stop.signal.aborted)
      throw new Error('隧道已断开，请重新运行 npm run dev:tunnel。')
    throw error
  } finally {
    tunnel.close()
    if (registered)
      await register(null).catch(() => console.warn('无法联系后端，临时地址将在 45 秒内自动失效。'))
    console.log('文件隧道已关闭，本地工作台保留运行。')
  }
}

try {
  await main()
} catch (error) {
  if (!stop.signal.aborted) {
    console.error(error.message)
    process.exitCode = 1
  }
}
