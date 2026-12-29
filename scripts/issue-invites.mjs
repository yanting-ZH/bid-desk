import { createHash, randomBytes } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { parseArgs } from 'node:util'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { production: { type: 'boolean' } },
})
const count = Number(positionals[0] ?? 10)
if (positionals.length > 1 || !Number.isInteger(count) || count < 1 || count > 100)
  throw new Error('一次可创建 1 到 100 个邀请码。')
const target = values.production ? 'production' : 'local'
const folder = resolve(process.env.BID_DATA_DIR || '.data')
mkdirSync(folder, { recursive: true, mode: 0o700 })
const codes = Array.from({ length: count }, () => randomBytes(16).toString('base64url'))
const digest = (code) => createHash('sha256').update(code).digest('hex')
const passwords = join(folder, target + '-invites-' + Date.now() + '.txt')
writeFileSync(passwords, codes.join('\n') + '\n', { mode: 0o600, flag: 'wx' })
const hashes = join(folder, values.production ? 'production-invitations.sha256' : 'invitations.sha256')
appendFileSync(hashes, codes.map(digest).join('\n') + '\n', { mode: 0o600 })
console.log('已生成 ' + count + ' 个一次性邀请码，明文仅保存在本机文件 ' + passwords)
if (values.production) {
  const output = join(folder, 'production-invites.env')
  const all = readFileSync(hashes, 'utf8').trim().split(/\s+/)
  writeFileSync(output, 'BID_INVITE_HASHES=' + all.join(',') + '\n', { mode: 0o600 })
  console.log('部署时仅将该文件中的摘要写入服务器配置 ' + output)
} else console.log('本机重启工作台后生效。')
