import { spawn } from 'node:child_process'
import { closeSync, mkdirSync, openSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

const home = 'http://127.0.0.1:3000/'

async function ready() {
  try {
    const response = await fetch(home, { signal: AbortSignal.timeout(1200), redirect: 'error' })
    return response.ok && (await response.text()).includes('<title>AI投标方案生成工作台</title>')
  } catch {
    return false
  }
}

// Reuse a running workbench. A duplicate server must never reopen the active project database.
async function start() {
  if (await ready()) return
  mkdirSync('.data', { recursive: true })
  const log = openSync('.data/launcher.log', 'a')
  const child = spawn(
    process.execPath,
    ['--env-file-if-exists=.env', 'server/index.mjs', '--tunnel', '--port', '3000'],
    {
      detached: true,
      windowsHide: true,
      stdio: ['ignore', log, log],
    },
  )
  closeSync(log)
  child.unref()
  for (let i = 0; i < 120; i++) {
    await delay(250)
    if (await ready()) return
    if (child.exitCode !== null) break
  }
  throw new Error('工作台启动失败，请检查 3000 端口是否被占用。启动日志位于 .data/launcher.log。')
}

try {
  await start()
  console.log('工作台已就绪', home)
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
