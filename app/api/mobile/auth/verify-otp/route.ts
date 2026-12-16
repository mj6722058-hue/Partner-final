import { createHash } from 'crypto'
import { createMobileToken, MobileRole } from '@/lib/mobile-auth'
import { NextRequest, NextResponse } from 'next/server'
import { adminDb, fail, serverError } from '@/lib/admin-server'
import { isLocked, registerFail } from '@/lib/admin-crypto'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const hashCode = (code: string) => createHash('sha256').update(code).digest('hex')

export async function OPTIONS() { return new NextResponse(null, { status: 204 }) }

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}))
    const role = body.role
    const countryCode = typeof body.countryCode === 'string' ? body.countryCode.trim() : ''
    const phone = typeof body.phone === 'string' ? body.phone.replace(/\D/g, '') : ''
    const code = typeof body.code === 'string' ? body.code : ''

    if (role !== 'driver' && role !== 'passenger') return fail('Account type theek nahi', 400)
    if (!/^\+\d{1,4}$/.test(countryCode) || phone.length < 6 || phone.length > 15) return fail('Phone number theek nahi', 400)
    if (!/^\d{6}$/.test(code)) return fail('6 digit OTP likhein', 400)

    const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
    const key = `mobile-otp-verify:${ip}:${role}`
    if (isLocked(key)) return fail('Bohat zyada ghalat koshishen. 15 minute baad try karein', 429)

    const table = role === 'driver' ? 'driver_otps' : 'passenger_otps'
    const fullPhone = countryCode + phone
    const { data, error } = await adminDb().from(table)
      .select('id,code_hash,attempts,expires_at')
      .eq('phone', fullPhone)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (error) throw error
    if (!data || new Date(data.expires_at).getTime() <= Date.now()) return fail('OTP expire ho gaya. Naya code mangwayen.', 400)
    if ((data.attempts || 0) >= 5) return fail('OTP ki 5 ghalat koshishen ho chuki hain. Naya code mangwayen.', 429)

    if (hashCode(code) !== data.code_hash) {

      const { error: attemptError } = await adminDb().from(table)
        .update({ attempts: (data.attempts || 0) + 1 }).eq('id', data.id)
      if (attemptError) throw attemptError
      registerFail(key)
      return fail('OTP ghalat hai', 400)
    }

    const accountTable = role === 'driver' ? 'drivers' : 'passengers'
    const { data: account, error: accountError } = await adminDb().from(accountTable)
      .select(role === 'driver' ? 'id,list_no,first_name,last_name,country_code,phone,status,blocked_until,balance' : 'id,list_no,first_name,last_name,country_code,phone,status,blocked_until')
      .eq('country_code', countryCode).eq('phone', phone).maybeSingle()
    if (accountError) throw accountError

    if (account) {
      if (account.status === 'pending') return fail('Purana account Admin approval ka intezar kar raha hai', 403)
      if (account.status === 'blocked') {
        if (account.blocked_until && new Date(account.blocked_until).getTime() <= Date.now()) {
          const { error: unblockError } = await adminDb().from(accountTable)
            .update({ status: 'active', blocked_until: null }).eq('id', account.id)
          if (unblockError) throw unblockError
        } else return fail('Aap ka account Admin ne block kiya hua hai', 403)
      }
      await adminDb().from(table).delete().eq('phone', fullPhone)
      const token = createMobileToken(account.id, role as MobileRole)
      return NextResponse.json({
        ok: true, verified: true, flow: 'login', token,
        user: { id: account.id, listNo: account.list_no, firstName: account.first_name,
          lastName: account.last_name, role, countryCode: account.country_code,
          phone: account.phone, balance: role === 'driver' ? Number(account.balance || 0) : undefined },
      })
    }

    // New account: registration API re-checks this OTP and consumes it after creating the account.
    return NextResponse.json({
      ok: true, verified: true, flow: 'signup',
      expiresInSec: Math.max(0, Math.floor((new Date(data.expires_at).getTime() - Date.now()) / 1000)),
      notice: 'OTP code sahi hai. Registration complete kar sakte hain.',
    })
  } catch (error) {
    return serverError(error)
  }
}
