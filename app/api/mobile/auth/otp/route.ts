import { createHash, randomInt } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { adminDb, fail, serverError } from '@/lib/admin-server'
import { isLocked, registerFail } from '@/lib/admin-crypto'

import { mobileFail, mobileJson, mobileOptions, mobileServerError } from '@/lib/mobile-cors'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const OTP_TTL_MS = 5 * 60 * 1000
const hashCode = (code: string) => createHash('sha256').update(code).digest('hex')

// Free test OTP is deliberately limited to local development and Vercel Preview.
// Production must use a real SMS/WhatsApp provider; it never returns an OTP.
const isDevelopmentOtpAllowed = () =>
  process.env.NODE_ENV !== 'production' || process.env.VERCEL_ENV === 'preview'

export async function OPTIONS() { return mobileOptions() }

export async function POST(req: NextRequest) {
  try {
    if (!isDevelopmentOtpAllowed()) {
      return mobileFail('OTP delivery abhi configure nahi. SMS ya WhatsApp provider connect karna hoga.', 503)
    }

    const body = await req.json().catch(() => ({}))
    const role = body.role
    const countryCode = typeof body.countryCode === 'string' ? body.countryCode.trim() : ''
    const phone = typeof body.phone === 'string' ? body.phone.replace(/\D/g, '') : ''

    if (role !== 'driver' && role !== 'passenger') return mobileFail('Account type theek nahi', 400)
    if (!/^\+\d{1,4}$/.test(countryCode) || phone.length < 6 || phone.length > 15) {
      return mobileFail('Phone number theek nahi', 400)
    }

    const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
    const key = `mobile-otp:${ip}:${role}`
    if (isLocked(key)) return mobileFail('Bohat zyada koshishen. 15 minute baad dobara try karein', 429)

    const table = role === 'driver' ? 'drivers' : 'passengers'
    const otpTable = role === 'driver' ? 'driver_otps' : 'passenger_otps'
    const { data: existing, error: lookupError } = await adminDb()
      .from(table).select('id').eq('country_code', countryCode).eq('phone', phone).maybeSingle()
    if (lookupError) throw lookupError
    const flow = existing ? 'login' : 'signup'

    const fullPhone = countryCode + phone
    const { data: previousOtp, error: previousError } = await adminDb().from(otpTable)
      .select('created_at').eq('phone', fullPhone)
      .order('created_at', { ascending: false }).limit(1).maybeSingle()
    if (previousError) throw previousError
    if (previousOtp && Date.now() - new Date(previousOtp.created_at).getTime() < 60_000) {
      return mobileFail('Naya OTP mangwane se pehle 60 seconds intezar karein', 429)
    }

    const code = randomInt(0, 1000000).toString().padStart(6, '0')
    const { error: deleteError } = await adminDb().from(otpTable).delete().eq('phone', fullPhone)
    if (deleteError) throw deleteError
    const { error: insertError } = await adminDb().from(otpTable).insert({
      phone: fullPhone,
      code_hash: hashCode(code),
      attempts: 0,
      expires_at: new Date(Date.now() + OTP_TTL_MS).toISOString(),
    })
    if (insertError) throw insertError
    registerFail(key) // Best-effort per-instance cap: five OTP requests per 15 minutes.

    return mobileJson({
      ok: true,
      devCode: code,
      flow,
      delivery: 'development',
      expiresInSec: OTP_TTL_MS / 1000,
      notice: 'Yeh sirf testing code hai; phone number ki real verification nahi.',
    })
  } catch (error) {
    return mobileServerError(error)
  }
}
