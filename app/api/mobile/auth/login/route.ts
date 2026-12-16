import { NextRequest, NextResponse } from 'next/server'
import { DUMMY_HASH, clearFails, isLocked, registerFail, verifyPassword } from '@/lib/admin-crypto'
import { adminDb, fail, serverError } from '@/lib/admin-server'
import { createMobileToken, MobileRole } from '@/lib/mobile-auth'

import { mobileFail, mobileJson, mobileOptions, mobileServerError } from '@/lib/mobile-cors'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function OPTIONS() { return mobileOptions() }

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}))
    const role = body.role as MobileRole
    const countryCode = typeof body.countryCode === 'string' ? body.countryCode.trim() : ''
    const phone = typeof body.phone === 'string' ? body.phone.replace(/\D/g, '') : ''
    const password = typeof body.password === 'string' ? body.password : ''

    if (role !== 'driver' && role !== 'passenger') return mobileFail('Account type theek nahi', 400)
    if (!/^\+\d{1,4}$/.test(countryCode) || phone.length < 6 || phone.length > 15) return mobileFail('Phone number theek nahi', 400)
    if (password.length < 1 || password.length > 100) return mobileFail('Password likhein', 400)

    const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
    const lockKey = `mobile-login:${ip}:${role}:${countryCode}${phone}`
    if (isLocked(lockKey)) return mobileFail('Bohat zyada ghalat koshishen. 15 minute baad dobara try karein', 429)

    const table = role === 'driver' ? 'drivers' : 'passengers'
    const columns = role === 'driver'
      ? 'id,list_no,first_name,last_name,country_code,phone,password_hash,status,blocked_until,balance'
      : 'id,list_no,first_name,last_name,country_code,phone,password_hash,status,blocked_until'
    const { data: user, error } = await adminDb()
      .from(table)
      .select(columns)
      .eq('country_code', countryCode)
      .eq('phone', phone)
      .maybeSingle()
    if (error) throw error

    if (!user || !verifyPassword(password, user.password_hash || DUMMY_HASH)) {
      registerFail(lockKey)
      return mobileFail('Phone ya password ghalat hai', 401)
    }
    clearFails(lockKey)

    // Admin approval is not required. Activate legacy pending accounts after valid credentials.
    if (user.status === 'pending') {
      const { error: activateError } = await adminDb().from(table)
        .update({ status: 'active', blocked_until: null }).eq('id', user.id)
      if (activateError) throw activateError
      user.status = 'active'
    }

    if (user.status === 'blocked') {
      if (user.blocked_until && new Date(user.blocked_until).getTime() <= Date.now()) {
        const { error: updateError } = await adminDb().from(table)
          .update({ status: 'active', blocked_until: null }).eq('id', user.id)
        if (updateError) throw updateError
      } else {
        return mobileFail('Aap ka account Admin ne temporarily block kiya hua hai', 403)
      }
    }

    const token = createMobileToken(user.id, role)
    return mobileJson({
      ok: true,
      token,
      user: {
        id: user.id,
        listNo: user.list_no,
        firstName: user.first_name,
        lastName: user.last_name,
        role,
        countryCode: user.country_code,
        phone: user.phone,
        balance: role === 'driver' ? Number((user as any).balance || 0) : undefined,
      },
    })
  } catch (error) {
    return mobileServerError(error)
  }
}
