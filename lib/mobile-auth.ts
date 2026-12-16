import { createHmac, timingSafeEqual } from 'crypto'

export type MobileRole = 'driver' | 'passenger'
export type MobileIdentity = { sub: string; role: MobileRole; exp: number }

const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000

function signingKey() {
  const secret = process.env.ADMIN_SECRET
  if (!secret || secret.length < 32) throw new Error('ADMIN_SECRET missing or too short')
  return createHmac('sha256', secret).update('fair-deals-mobile-token-v1').digest()
}

export function createMobileToken(sub: string, role: MobileRole) {
  const payload: MobileIdentity = { sub, role, exp: Date.now() + TOKEN_TTL_MS }
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const signature = createHmac('sha256', signingKey()).update(body).digest('base64url')
  return body + '.' + signature
}

export function readMobileToken(token: string | null | undefined): MobileIdentity | null {
  if (!token) return null
  const [body, signature, extra] = token.split('.')
  if (!body || !signature || extra) return null
  try {
    const expected = createHmac('sha256', signingKey()).update(body).digest()
    const supplied = Buffer.from(signature, 'base64url')
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return null
    const value = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as MobileIdentity
    if (!value || typeof value.sub !== 'string' || !value.sub ||
        (value.role !== 'driver' && value.role !== 'passenger') ||
        typeof value.exp !== 'number' || value.exp <= Date.now()) return null
    return value
  } catch {
    return null
  }
}

export function bearerToken(header: string | null) {
  if (!header?.startsWith('Bearer ')) return null
  return header.slice(7).trim() || null
}
