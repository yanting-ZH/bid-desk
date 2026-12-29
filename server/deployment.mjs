import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { configuredFileOrigin } from './file-origin.mjs'
import { tunnelOrigin } from './tunnel.mjs'

const cosRegions = new Set([
  'ap-shanghai',
  'ap-guangzhou',
  'ap-beijing',
  'ap-chengdu',
  'ap-chongqing',
  'ap-nanjing',
  'ap-shenzhen-fsi',
  'ap-shanghai-fsi',
  'ap-beijing-fsi',
])

export function deployment(data, env = process.env) {
  const production = env.NODE_ENV === 'production'
  const baseUrl = configuredFileOrigin(env)
  const localCodes = join(data, 'invitations.sha256')
  const inviteHashes =
    env.BID_INVITE_HASHES?.trim() ||
    (!production && existsSync(localCodes) ? readFileSync(localCodes, 'utf8').trim() : '')
  const enableTestTunnel = !production && env.BID_ALLOW_TEST_TUNNEL === '1'
  if (!enableTestTunnel && tunnelOrigin(baseUrl)) throw new Error('临时隧道仅适用于虚构测试文件。')
  if (!production) return { baseUrl, inviteHashes, enableTestTunnel }

  const missing = [
    'BID_DOMAIN',
    'BID_DATA_DIR',
    'BID_ICP_NUMBER',
    'BID_INVITE_HASHES',
    'TENCENT_ADP_APP_KEY',
    'S3_BUCKET',
    'S3_ACCESS_KEY_ID',
    'S3_SECRET_ACCESS_KEY',
  ].filter((key) => !env[key]?.trim())
  if (missing.length) throw new Error('缺少正式部署配置 ' + missing.join('、'))
  if (
    !/^(?:[a-z0-9][a-z0-9-]{0,62}\.)+[a-z]{2,63}$/.test(env.BID_DOMAIN) ||
    baseUrl !== 'https://' + env.BID_DOMAIN ||
    env.ADP_PUBLIC_FILE_BASE_URL !== baseUrl
  )
    throw new Error('签名下载地址必须与正式 HTTPS 站点一致。')
  if (env.TENCENT_ADP_CHANNEL !== 'cloud' || env.BID_ADP_MAINLAND_CONFIRMED !== '1')
    throw new Error('请确认腾讯云 ADP 的模型、工作流、插件、日志和文件处理均在中国大陆。')
  if (
    env.OBJECT_STORAGE !== 's3' ||
    !cosRegions.has(env.S3_REGION) ||
    env.S3_ENDPOINT !== 'https://cos.' + env.S3_REGION + '.myqcloud.com' ||
    env.S3_FORCE_PATH_STYLE === 'true' ||
    !/^[a-z0-9][a-z0-9-]+-\d+$/.test(env.S3_BUCKET)
  )
    throw new Error('请使用中国大陆地域腾讯云 COS 私有桶，含 APPID 的桶名和对应地域的 HTTPS 端点。')
  if (!/^[\u4e00-\u9fff]{1,3}ICP备\d{5,12}号-\d{1,5}$/i.test(env.BID_ICP_NUMBER))
    throw new Error('请填写所用网站的完整 ICP 备案号。')
  if (!inviteHashes.split(/[,\s]+/).every((hash) => /^[a-f0-9]{64}$/.test(hash)))
    throw new Error('邀请码摘要格式不正确。')
  return { baseUrl, inviteHashes, enableTestTunnel, icp: env.BID_ICP_NUMBER }
}

export function productionHeaders(res) {
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  )
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
}
