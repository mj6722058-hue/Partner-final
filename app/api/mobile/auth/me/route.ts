import { NextRequest, NextResponse } from 'next/server'
import { adminDb, fail, serverError } from '@/lib/admin-server'
import { bearerToken, readMobileToken } from '@/lib/mobile-auth'

import { mobileFail, mobileJson, mobileOptions, mobileServerError } from '@/lib/mobile-cors'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function OPTIONS() { return mobileOptions() }

export async function GET(req: NextRequest) {
  try {
    const identity = readMobileToken(bearerToken(req.headers.get('authorization')))
    if (!identity) return mobileFail('Login session expire ya invalid hai', 401)

    const table = identity.role === 'driver' ? 'drivers' : 'passengers'
    const columns = identity.role === 'driver'
      ? 'id,list_no,first_name,last_name,country_code,phone,status,blocked_until,balance,rating,rating_count'
      : 'id,list_no,first_name,last_name,country_code,phone,status,blocked_until'
    const { data: user, error } = await adminDb().from(table)
      .select(columns).eq('id', identity.sub).maybeSingle()
    if (error) throw error
    if (!user) return mobileFail('Account nahi mila', 401)

    // Admin approval is not required. Activate legacy pending accounts on their next valid session check.
    if (user.status === 'pending') {
      const { error: activateError } = await adminDb().from(table)
        .update({ status: 'active', blocked_until: null }).eq('id', identity.sub)
      if (activateError) throw activateError
      user.status = 'active'
    }

    if (user.status === 'blocked') {
      if (user.blocked_until && new Date(user.blocked_until).getTime() <= Date.now()) {
        const { error: updateError } = await adminDb().from(table)
          .update({ status: 'active', blocked_until: null }).eq('id', identity.sub)
        if (updateError) throw updateError
      } else {
        return mobileFail('Aap ka account Admin ne block kiya hua hai', 403)
      }
    }

    await adminDb().from(table).update({ last_active: new Date().toISOString() }).eq('id', identity.sub)
    return mobileJson({
      ok: true,
      user: {
        id: user.id,
        listNo: user.list_no,
        firstName: user.first_name,
        lastName: user.last_name,
        role: identity.role,
        countryCode: user.country_code,
        phone: user.phone,
        balance: identity.role === 'driver' ? Number((user as any).balance || 0) : undefined,
        rating: identity.role === 'driver' ? Number((user as any).rating || 0) : undefined,
        ratingCount: identity.role === 'driver' ? Number((user as any).rating_count || 0) : undefined,
      },
    })
  } catch (error) {
    return mobileServerError(error)
  }
}
