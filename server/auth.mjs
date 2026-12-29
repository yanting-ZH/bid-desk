import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { isIP } from 'node:net'
import { and, eq, gt, lte, or } from 'drizzle-orm'
import { redeemedInvites, sessions, users } from './schema.mjs'

const derive = promisify(scrypt)
const lifetime = 7 * 24 * 60 * 60
const costs = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }
const dummy = randomBytes(16).toString('hex') + ':' + '0'.repeat(128)

function tokenHash(token) {
  return createHash('sha256').update(token).digest('hex')
}

function sessionKey(req) {
  const token = req.headers.cookie?.match(/(?:^|;\s*)bid_auth=([a-f0-9]{64})(?:;|$)/)?.[1]
  return token && tokenHash(token)
}

function setCookie(req, res, token) {
  const secure =
    process.env.NODE_ENV === 'production' ||
    req.socket.encrypted ||
    req.headers['x-forwarded-proto'] === 'https'
  res.setHeader(
    'Set-Cookie',
    'bid_auth=' +
      token +
      '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' +
      (token ? lifetime : 0) +
      (secure ? '; Secure' : ''),
  )
}

async function credentials(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) return
  const chunks = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > 4096) return
    chunks.push(chunk)
  }
  try {
    const { username, password, inviteCode } = JSON.parse(Buffer.concat(chunks).toString())
    if (typeof username !== 'string' || typeof password !== 'string') return
    return {
      username: username.normalize('NFKC').trim(),
      password,
      inviteCode: typeof inviteCode === 'string' ? inviteCode.trim() : '',
    }
  } catch {
    return
  }
}

export function accounts(db, inviteHashes = '') {
  const invites = new Set(inviteHashes.split(/[,\s]+/).filter(Boolean))
  for (const digest of invites) {
    if (!/^[a-f0-9]{64}$/.test(digest))
      throw new Error('BID_INVITE_HASHES 应填写邀请码的 SHA-256 摘要。')
  }
  const attempts = new Map()
  let pending = 0

  function current(req) {
    const key = sessionKey(req)
    if (!key) return null
    return (
      db
        .select({ id: users.id, username: users.username })
        .from(sessions)
        .innerJoin(users, eq(sessions.user_id, users.id))
        .where(and(eq(sessions.token_hash, key), gt(sessions.expires_at, Date.now())))
        .get() ?? null
    )
  }

  async function handle(req, res, pathname, send) {
    const reply = (status, data) => send(res, status, data)
    const fail = (status, error) => {
      req.resume()
      return reply(status, { error })
    }
    if (pathname === '/api/auth/session' && req.method === 'GET')
      return reply(200, { user: current(req) })
    if (req.method !== 'POST') return fail(405, '请求方法不支持。')
    const old = sessionKey(req)
    if (pathname === '/api/auth/logout') {
      if (old) db.delete(sessions).where(eq(sessions.token_hash, old)).run()
      setCookie(req, res, '')
      return reply(200, { user: null })
    }
    const registering = pathname === '/api/auth/register'
    if (!registering && pathname !== '/api/auth/login') return fail(404, '接口不存在。')
    const input = await credentials(req)
    if (!input || !/^[\p{L}\p{N}_.@-]{2,64}$/u.test(input.username))
      return fail(400, '用户名需为 2–64 个字符，可使用中文、字母、数字或 . _ @ -')
    const { username, password } = input
    if (password.length < 8 || password.length > 128 || !password.trim())
      return fail(400, '请输入 8–128 位密码，不能全为空格。')

    const now = Date.now()
    // Only the isolated Compose service trusts the header rewritten by its Caddy proxy.
    const proxyIP = req.headers['x-real-ip']
    const address =
      process.env.BID_TRUST_CADDY === '1' && typeof proxyIP === 'string' && isIP(proxyIP)
        ? proxyIP
        : req.socket.remoteAddress
    for (const [ip, record] of attempts) if (record.until <= now) attempts.delete(ip)
    const limit = attempts.get(address) ?? { count: 0, until: now + 5 * 60 * 1000 }
    if (limit.count >= 15 || pending >= 4) return fail(429, '尝试次数过多，请稍后再试。')
    limit.count++
    attempts.set(address, limit)
    const codeHash = tokenHash(input.inviteCode)
    const badCode = '邀请码无效或已使用，请联系管理员获取新邀请码。'
    if (registering && (!input.inviteCode || !invites.has(codeHash))) return fail(403, badCode)
    const nameKey = username.toLowerCase()
    const found = db.select().from(users).where(eq(users.username_key, nameKey)).get()
    const [storedSalt, expected] = (found?.password_hash || dummy).split(':')
    const salt = registering ? randomBytes(16).toString('hex') : storedSalt
    let hash
    pending++
    try {
      hash = await derive(password, Buffer.from(salt, 'hex'), 64, costs)
    } finally {
      pending--
    }
    if (!registering && (!timingSafeEqual(hash, Buffer.from(expected, 'hex')) || !found))
      return fail(401, '用户名或密码错误，请重新输入。')

    const user = registering
      ? { id: randomUUID(), username }
      : { id: found.id, username: found.username }
    const token = randomBytes(32).toString('hex')
    const inserted = db.transaction((tx) => {
      if (registering) {
        // Keep the check and redemption inside one transaction, after the asynchronous password hash.
        if (tx.select().from(redeemedInvites).where(eq(redeemedInvites.code_hash, codeHash)).get())
          return 'redeemed'
        const result = tx
          .insert(users)
          .values({
            ...user,
            username_key: nameKey,
            password_hash: salt + ':' + hash.toString('hex'),
            created_at: Date.now(),
          })
          .onConflictDoNothing()
          .run()
        if (!result.changes) return false
        tx.insert(redeemedInvites)
          .values({ code_hash: codeHash, user_id: user.id, used_at: Date.now() })
          .run()
      }
      tx.delete(sessions)
        .where(or(lte(sessions.expires_at, Date.now()), old ? eq(sessions.token_hash, old) : undefined))
        .run()
      tx.insert(sessions)
        .values({
          token_hash: tokenHash(token),
          user_id: user.id,
          expires_at: Date.now() + lifetime * 1000,
        })
        .run()
      return true
    })
    if (inserted === 'redeemed') return fail(403, badCode)
    if (!inserted) return fail(409, '该用户名已注册，请直接登录或更换用户名。')
    // A successful sign-in should not consume the shared address's failure allowance.
    if (!registering) limit.count--
    setCookie(req, res, token)
    return reply(registering ? 201 : 200, { user })
  }

  return { current, handle }
}
