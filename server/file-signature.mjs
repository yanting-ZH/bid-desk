import { createHmac, timingSafeEqual } from 'node:crypto'

export const linkLifetime = 600

export function signFile(id, expires, key) {
  return createHmac('sha256', key)
    .update(id + '\n' + expires)
    .digest('hex')
}

export function validSignature(id, params, key) {
  const expires = params.get('expires')
  const signature = params.get('signature')
  const now = Math.floor(Date.now() / 1000)
  if (
    params.getAll('expires').length !== 1 ||
    params.getAll('signature').length !== 1 ||
    !/^\d{10}$/.test(expires) ||
    Number(expires) <= now ||
    Number(expires) > now + linkLifetime ||
    !/^[a-f0-9]{64}$/.test(signature)
  )
    return false
  return timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(signFile(id, expires, key), 'hex'))
}
