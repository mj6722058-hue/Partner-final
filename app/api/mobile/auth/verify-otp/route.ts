
import { createMobileToken, MobileRole } from '@/lib/mobile-auth'
import { NextRequest, NextResponse } from 'next/server'
import { adminDb, fail, serverError } from '@/lib/admin-server'
import { hashMobileOtp } from '@/lib/admin-crypto'

import { mobileFail, mobileJson, mobileOptions, mobileServerError } from '@/lib/mobile-cors'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'


export async function OPTIONS() { return mobileOptions() }

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}))
    const role = body.role
    const countryCode = typeof body.countryCode === 'string' ? body.countryCode.trim() : ''
    const phone = typeof body.phone === 'string' ? body.phone.replace(/\D/g, '') : ''
    const code = typeof body.code === 'string' ? body.code : ''

    if (role !== 'driver' && role !== 'passenger') return mobileFail('Account type theek nahi', 400)
    if (!/^\+\d{1,4}$/.test(countryCode) || phone.length < 6 || phone.length > 15) return mobileFail('Phone number theek nahi', 400)
    if (!/^\d{6}$/.test(code)) return mobileFail('6 digit OTP likhein', 400)

    const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
    const db = adminDb()
    const ipKey = hashMobileOtp(`otp-verify-ip:${ip}:${role}`)
    const { data: ipAllowed, error: ipLimitError } = await db.rpc('consume_mobile_rate_limit', {
      p_key_hash: ipKey, p_max_hits: 10, p_window_seconds: 900,
    })
    if (ipLimitError) throw ipLimitError
    if (ipAllowed !== true) return mobileFail('Bohat zyada OTP verification attempts. 15 minute baad try karein', 429)

    const phoneKey = hashMobileOtp(`otp-verify-phone:${role}:${countryCode}${phone}`)
    const { data: phoneAllowed, error: phoneLimitError } = await db.rpc('consume_mobile_rate_limit', {
      p_key_hash: phoneKey, p_max_hits: 10, p_window_seconds: 900,
    })
    if (phoneLimitError) throw phoneLimitError
    if (phoneAllowed !== true) return mobileFail('Is number par bohat zyada verification attempts ho chuki hain. 15 minute baad try karein', 429)

    const table = role === 'driver' ? 'driver_otps' : 'passenger_otps'
    const fullPhone = countryCode + phone
    const { data, error } = await db.from(table)
      .select('id,code_hash,attempts,expires_at')
      .eq('phone', fullPhone)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (error) throw error
    if (!data || new Date(data.expires_at).getTime() <= Date.now()) return mobileFail('OTP expire ho gaya. Naya code mangwayen.', 400)
    if ((data.attempts || 0) >= 5) return mobileFail('OTP ki 5 ghalat koshishen ho chuki hain. Naya code mangwayen.', 429)

    if (hashMobileOtp(code) !== data.code_hash) {

      const { error: attemptError } = await adminDb().from(table)
        .update({ attempts: (data.attempts || 0) + 1 }).eq('id', data.id)
      if (attemptError) throw attemptError
      registerFail(key)
      return mobileFail('OTP ghalat hai', 400)
    }

    const accountTable = role === 'driver' ? 'drivers' : 'passengers'
    const { data: account, error: accountError } = await adminDb().from(accountTable)
      .select(role === 'driver' ? 'id,list_no,first_name,last_name,country_code,phone,status,blocked_until,balance' : 'id,list_no,first_name,last_name,country_code,phone,status,blocked_until')
      .eq('country_code', countryCode).eq('phone', phone).maybeSingle()
    if (accountError) throw accountError

    if (account) {
      if (account.status === 'pending') {
        const { error: activateError } = await adminDb().from(accountTable)
          .update({ status: 'active', blocked_until: null }).eq('id', account.id)
        if (activateError) throw activateError
        account.status = 'active'
      }
      if (account.status === 'blocked') {
        if (account.blocked_until && new Date(account.blocked_until).getTime() <= Date.now()) {
          const { error: unblockError } = await adminDb().from(accountTable)
            .update({ status: 'active', blocked_until: null }).eq('id', account.id)
          if (unblockError) throw unblockError
        } else return mobileFail('Aap ka account Admin ne block kiya hua hai', 403)
      }
      const { error: consumeError } = await adminDb().from(table)
        .update({ attempts: 5 }).eq('id', data.id)
      if (consumeError) throw consumeError
      const token = createMobileToken(account.id, role as MobileRole)
      return mobileJson({
        ok: true, verified: true, flow: 'login', token,
        user: { id: account.id, listNo: account.list_no, firstName: account.first_name,
          lastName: account.last_name, role, countryCode: account.country_code,
          phone: account.phone, balance: role === 'driver' ? Number(account.balance || 0) : undefined },
      })
    }

    // New account: registration API re-checks this OTP and consumes it after creating the account.
    clearFails(key)
    return mobileJson({
      ok: true, verified: true, flow: 'signup',
      expiresInSec: Math.max(0, Math.floor((new Date(data.expires_at).getTime() - Date.now()) / 1000)),
      notice: 'OTP code sahi hai. Registration complete kar sakte hain.',
    })
  } catch (error) {
    return mobileServerError(error)
  }
}
